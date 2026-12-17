use axum::{
    body::Body,
    extract::{ConnectInfo, FromRequestParts},
    http::{HeaderMap, Request, request::Parts},
    middleware::Next,
    response::Response,
};
use std::{
    convert::Infallible,
    net::{IpAddr, SocketAddr},
    sync::OnceLock,
};

const CF_CONNECTING_IP: &str = "cf-connecting-ip";
const X_FORWARDED_FOR: &str = "x-forwarded-for";
const ORIGIN_PROXY_SECRET_HEADER: &str = "x-origin-proxy-secret";
const MAX_CF_IP_LEN: usize = 64;
const MAX_XFF_LEN: usize = 1024;
const MAX_XFF_HOPS: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IpCidr {
    network: IpAddr,
    prefix: u8,
}

impl IpCidr {
    pub fn network(&self) -> IpAddr {
        self.network
    }

    pub fn prefix(&self) -> u8 {
        self.prefix
    }
    pub fn parse(raw: &str) -> Option<Self> {
        let trimmed = raw.trim();
        if let Some((ip_str, prefix_str)) = trimmed.split_once('/') {
            let network = ip_str.trim().parse::<IpAddr>().ok()?;
            let prefix = prefix_str.trim().parse::<u8>().ok()?;
            let max_prefix = match network {
                IpAddr::V4(_) => 32,
                IpAddr::V6(_) => 128,
            };
            if prefix > max_prefix {
                return None;
            }
            Some(Self { network, prefix })
        } else {
            let network = trimmed.parse::<IpAddr>().ok()?;
            let prefix = match network {
                IpAddr::V4(_) => 32,
                IpAddr::V6(_) => 128,
            };
            Some(Self { network, prefix })
        }
    }

    pub fn contains(&self, ip: IpAddr) -> bool {
        match (self.network, ip) {
            (IpAddr::V4(net), IpAddr::V4(addr)) => {
                if self.prefix == 0 {
                    return true;
                }
                let mask = u32::MAX
                    .checked_shl(32 - u32::from(self.prefix))
                    .unwrap_or(0);
                (u32::from(net) & mask) == (u32::from(addr) & mask)
            }
            (IpAddr::V6(net), IpAddr::V6(addr)) => {
                if self.prefix == 0 {
                    return true;
                }
                let mask = u128::MAX
                    .checked_shl(128 - u32::from(self.prefix))
                    .unwrap_or(0);
                (u128::from(net) & mask) == (u128::from(addr) & mask)
            }
            _ => false,
        }
    }
}

static TRUSTED_PROXIES: OnceLock<Vec<IpCidr>> = OnceLock::new();
static INGRESS_PROXY_SECRET: OnceLock<Option<String>> = OnceLock::new();

pub fn configure_trusted_proxies(cidrs: &[String]) {
    let parsed = cidrs.iter().filter_map(|c| IpCidr::parse(c)).collect();
    let _ = TRUSTED_PROXIES.set(parsed);
}

pub fn configure_ingress_proxy_secret(secret: Option<String>) {
    let cleaned = secret
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let _ = INGRESS_PROXY_SECRET.set(cleaned);
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn is_trusted_proxy_ip(ip: IpAddr, extra: &[IpCidr]) -> bool {
    ip.is_loopback() || extra.iter().any(|cidr| cidr.contains(ip))
}

fn trust_cf_connecting_ip_env() -> bool {
    !matches!(
        std::env::var("TRUST_CF_CONNECTING_IP")
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase()
            .as_str(),
        "false" | "0" | "no"
    )
}

/// Extracts the client IP for logging, audit trails, and rate limiting.
///
/// Forwarding headers (`CF-Connecting-IP`, `X-Forwarded-For`) are only trusted
/// when the direct TCP peer is a trusted proxy (loopback or `TRUSTED_PROXY_CIDRS`)
/// and, when `INGRESS_PROXY_SECRET` is configured, `X-Origin-Proxy-Secret` matches.
/// Deliberately ignores `X-Real-IP`.
pub fn extract_client_ip(headers: &HeaderMap, peer: Option<SocketAddr>) -> Option<IpAddr> {
    let extra = TRUSTED_PROXIES.get().map(Vec::as_slice).unwrap_or(&[]);
    let secret = INGRESS_PROXY_SECRET.get().and_then(|s| s.as_deref());
    extract_client_ip_with_auth(headers, peer, extra, trust_cf_connecting_ip_env(), secret)
}

pub fn extract_client_ip_with_trusted(
    headers: &HeaderMap,
    peer: Option<SocketAddr>,
    trusted_proxies: &[IpCidr],
) -> Option<IpAddr> {
    extract_client_ip_with_auth(headers, peer, trusted_proxies, true, None)
}

pub fn extract_client_ip_with_options(
    headers: &HeaderMap,
    peer: Option<SocketAddr>,
    trusted_proxies: &[IpCidr],
    trust_cf_connecting_ip: bool,
) -> Option<IpAddr> {
    extract_client_ip_with_auth(headers, peer, trusted_proxies, trust_cf_connecting_ip, None)
}

pub fn extract_client_ip_with_auth(
    headers: &HeaderMap,
    peer: Option<SocketAddr>,
    trusted_proxies: &[IpCidr],
    trust_cf_connecting_ip: bool,
    ingress_proxy_secret: Option<&str>,
) -> Option<IpAddr> {
    let trusted_peer = peer.is_some_and(|addr| is_trusted_proxy_ip(addr.ip(), trusted_proxies));
    let secret_ok = match ingress_proxy_secret {
        Some(expected) if !expected.is_empty() => {
            let mut hdrs = headers.get_all(ORIGIN_PROXY_SECRET_HEADER).iter();
            match (hdrs.next(), hdrs.next()) {
                (Some(val), None) => val
                    .to_str()
                    .ok()
                    .is_some_and(|s| ct_eq(s.trim().as_bytes(), expected.as_bytes())),
                _ => false,
            }
        }
        _ => true,
    };

    if trusted_peer && secret_ok {
        if trust_cf_connecting_ip {
            let mut cf_headers = headers.get_all(CF_CONNECTING_IP).iter();
            if let Some(first_cf) = cf_headers.next() {
                // Reject ambiguous duplicate CF-Connecting-IP headers.
                if cf_headers.next().is_none()
                    && let Some(cf_ip) = first_cf
                        .to_str()
                        .ok()
                        .map(str::trim)
                        .filter(|s| !s.is_empty() && s.len() <= MAX_CF_IP_LEN)
                        .and_then(|s| s.parse::<IpAddr>().ok())
                {
                    return Some(cf_ip);
                }
            }
        }

        let mut xff_headers = headers.get_all(X_FORWARDED_FOR).iter();
        if let Some(first_xff) = xff_headers.next()
            // Reject ambiguous duplicate X-Forwarded-For headers.
            && xff_headers.next().is_none()
            && let Some(raw_xff) = first_xff
                .to_str()
                .ok()
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= MAX_XFF_LEN)
        {
            let parts: Vec<&str> = raw_xff.split(',').map(str::trim).collect();
            if !parts.is_empty() && parts.len() <= MAX_XFF_HOPS {
                let mut parsed = Vec::with_capacity(parts.len());
                let mut all_valid = true;
                for part in parts {
                    if let Ok(ip) = part.parse::<IpAddr>() {
                        parsed.push(ip);
                    } else {
                        all_valid = false;
                        break;
                    }
                }
                if all_valid && !parsed.is_empty() {
                    // Walk right-to-left from the trust boundary so a client cannot spoof
                    // the leftmost X-Forwarded-For entry when a trusted proxy appends.
                    for ip in parsed.iter().rev() {
                        if !is_trusted_proxy_ip(*ip, trusted_proxies) {
                            return Some(*ip);
                        }
                    }
                    return Some(parsed[0]);
                }
            }
        }
    }

    peer.map(|addr| addr.ip())
}

/// Typed request extension populated once per request by `client_ip_middleware`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ResolvedClientIp(pub Option<IpAddr>);

/// Resolves the trusted client IP once per request and stores it in request extensions.
pub async fn client_ip_middleware(mut request: Request<Body>, next: Next) -> Response {
    let peer = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|info| info.0);
    let resolved = extract_client_ip(request.headers(), peer);
    request.extensions_mut().insert(ResolvedClientIp(resolved));
    next.run(request).await
}

/// Axum request extractor for the resolved client IP address.
#[derive(Debug, Clone, Copy)]
pub struct ClientIp(pub Option<IpAddr>);

impl<S> FromRequestParts<S> for ClientIp
where
    S: Send + Sync,
{
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        if let Some(resolved) = parts.extensions.get::<ResolvedClientIp>() {
            return Ok(Self(resolved.0));
        }
        let peer = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|info| info.0);
        Ok(Self(extract_client_ip(&parts.headers, peer)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;
    use std::net::Ipv4Addr;

    #[test]
    fn prefers_cf_connecting_ip_over_forwarded_and_peer() {
        let mut headers = HeaderMap::new();
        headers.insert("cf-connecting-ip", HeaderValue::from_static("203.0.113.10"));
        headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static("198.51.100.1, 10.0.0.1"),
        );
        headers.insert("x-real-ip", HeaderValue::from_static("192.0.2.99"));
        let peer = Some(SocketAddr::from((Ipv4Addr::LOCALHOST, 54321)));

        assert_eq!(
            extract_client_ip(&headers, peer),
            Some("203.0.113.10".parse().unwrap())
        );
    }

    #[test]
    fn falls_back_to_rightmost_untrusted_x_forwarded_for_then_peer() {
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static(" 198.51.100.7 , 10.0.0.2 "),
        );
        let peer = Some(SocketAddr::from((Ipv4Addr::LOCALHOST, 54321)));
        let trusted = vec![IpCidr::parse("10.0.0.0/8").unwrap()];

        assert_eq!(
            extract_client_ip_with_trusted(&headers, peer, &trusted),
            Some("198.51.100.7".parse().unwrap())
        );
    }

    #[test]
    fn ignores_x_real_ip_and_falls_back_to_peer_socket() {
        let mut headers = HeaderMap::new();
        headers.insert("x-real-ip", HeaderValue::from_static("192.0.2.99"));
        let peer = Some(SocketAddr::from((Ipv4Addr::new(10, 0, 0, 5), 12345)));

        assert_eq!(
            extract_client_ip(&headers, peer),
            Some(IpAddr::V4(Ipv4Addr::new(10, 0, 0, 5)))
        );
    }

    #[test]
    fn invalid_cf_header_falls_through_to_xff_or_peer() {
        let mut headers = HeaderMap::new();
        headers.insert("cf-connecting-ip", HeaderValue::from_static("not-an-ip"));
        let peer = Some(SocketAddr::from((Ipv4Addr::LOCALHOST, 4000)));

        assert_eq!(
            extract_client_ip(&headers, peer),
            Some(IpAddr::V4(Ipv4Addr::LOCALHOST))
        );
    }

    #[test]
    fn ignores_spoofed_forwarding_headers_from_untrusted_peer() {
        let mut headers = HeaderMap::new();
        headers.insert("cf-connecting-ip", HeaderValue::from_static("203.0.113.10"));
        headers.insert("x-forwarded-for", HeaderValue::from_static("198.51.100.7"));
        let untrusted_peer = Some(SocketAddr::from((Ipv4Addr::new(192, 0, 2, 44), 44321)));

        assert_eq!(
            extract_client_ip_with_trusted(&headers, untrusted_peer, &[]),
            Some(IpAddr::V4(Ipv4Addr::new(192, 0, 2, 44)))
        );
    }

    #[test]
    fn honors_forwarding_headers_from_configured_trusted_cidr() {
        let mut headers = HeaderMap::new();
        headers.insert("cf-connecting-ip", HeaderValue::from_static("203.0.113.10"));
        let proxy_peer = Some(SocketAddr::from((Ipv4Addr::new(172, 18, 0, 4), 44321)));
        let trusted = vec![IpCidr::parse("172.16.0.0/12").unwrap()];

        assert_eq!(
            extract_client_ip_with_trusted(&headers, proxy_peer, &trusted),
            Some("203.0.113.10".parse().unwrap())
        );
    }
}
