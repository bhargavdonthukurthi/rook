use axum::{
    extract::{ConnectInfo, FromRequestParts},
    http::{HeaderMap, request::Parts},
};
use std::{
    convert::Infallible,
    net::{IpAddr, SocketAddr},
};

const CF_CONNECTING_IP: &str = "cf-connecting-ip";
const X_FORWARDED_FOR: &str = "x-forwarded-for";

/// Extracts the client IP for logging, audit trails, and rate limiting.
///
/// Order of precedence:
/// 1. `CF-Connecting-IP` (set by Cloudflare Tunnel / Cloudflare edge)
/// 2. First valid IP in `X-Forwarded-For`
/// 3. Direct TCP peer address (`ConnectInfo<SocketAddr>`)
///
/// Deliberately ignores `X-Real-IP` (previously injected by Nginx).
pub fn extract_client_ip(headers: &HeaderMap, peer: Option<SocketAddr>) -> Option<IpAddr> {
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
        headers.insert(
            "cf-connecting-ip",
            HeaderValue::from_static("203.0.113.10"),
        );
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
}
