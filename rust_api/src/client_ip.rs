use axum::{
    extract::{ConnectInfo, FromRequestParts},
    http::{HeaderMap, request::Parts},
};
use std::{
    convert::Infallible,
    net::{IpAddr, SocketAddr},
    sync::OnceLock,
};

const CF_CONNECTING_IP: &str = "cf-connecting-ip";
const X_FORWARDED_FOR: &str = "x-forwarded-for";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IpCidr {
    network: IpAddr,
    prefix: u8,
}

impl IpCidr {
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

pub fn configure_trusted_proxies(cidrs: &[String]) {
    let parsed = cidrs.iter().filter_map(|c| IpCidr::parse(c)).collect();
    let _ = TRUSTED_PROXIES.set(parsed);
}

fn is_trusted_proxy_ip(ip: IpAddr, extra: &[IpCidr]) -> bool {
    ip.is_loopback() || extra.iter().any(|cidr| cidr.contains(ip))
}

/// Extracts the client IP for logging, audit trails, and rate limiting.
///
/// Forwarding headers (`CF-Connecting-IP`, `X-Forwarded-For`) are only trusted
/// when the direct TCP peer is a trusted proxy (loopback or `TRUSTED_PROXY_CIDRS`).
/// Deliberately ignores `X-Real-IP`.
pub fn extract_client_ip(headers: &HeaderMap, peer: Option<SocketAddr>) -> Option<IpAddr> {
    let extra = TRUSTED_PROXIES.get().map(Vec::as_slice).unwrap_or(&[]);
    extract_client_ip_with_trusted(headers, peer, extra)
}

pub fn extract_client_ip_with_trusted(
    headers: &HeaderMap,
    peer: Option<SocketAddr>,
    trusted_proxies: &[IpCidr],
) -> Option<IpAddr> {
    let trusted_peer = peer.is_some_and(|addr| is_trusted_proxy_ip(addr.ip(), trusted_proxies));
    if trusted_peer {
        if let Some(cf_ip) = headers
            .get(CF_CONNECTING_IP)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .and_then(|s| s.parse::<IpAddr>().ok())
        {
            return Some(cf_ip);
        }

        if let Some(xff_ip) = headers
            .get(X_FORWARDED_FOR)
            .and_then(|v| v.to_str().ok())
            .and_then(|raw| raw.split(',').next())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .and_then(|s| s.parse::<IpAddr>().ok())
        {
            return Some(xff_ip);
        }
    }

    peer.map(|addr| addr.ip())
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
    fn falls_back_to_first_x_forwarded_for_then_peer() {
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static(" 198.51.100.7 , 10.0.0.2 "),
        );
        let peer = Some(SocketAddr::from((Ipv4Addr::LOCALHOST, 54321)));

        assert_eq!(
            extract_client_ip(&headers, peer),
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
