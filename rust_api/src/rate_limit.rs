use axum::{
    Json,
    body::Body,
    extract::{ConnectInfo, State},
    http::{HeaderValue, Request, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use crate::client_ip::{ResolvedClientIp, extract_client_ip};

const MAX_RATE_LIMIT_BUCKETS: usize = 16_384;

#[derive(Debug, Clone)]
struct WindowEntry {
    count: u32,
    window_start: Instant,
}

#[derive(Clone)]
pub struct RateLimiter {
    max_requests: u32,
    window: Duration,
    skip_untracked_dev: bool,
    entries: Arc<Mutex<HashMap<String, WindowEntry>>>,
}

impl RateLimiter {
    pub fn new(max_requests: u32, window: Duration, skip_untracked_dev: bool) -> Self {
        Self {
            max_requests: max_requests.max(1),
            window,
            skip_untracked_dev,
            entries: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn check(&self, key: &str, now: Instant) -> Result<(), u64> {
        let Ok(mut guard) = self.entries.lock() else {
            return Ok(());
        };
        if guard.len() >= MAX_RATE_LIMIT_BUCKETS && !guard.contains_key(key) {
            guard.retain(|_, entry| now.duration_since(entry.window_start) < self.window);
            if guard.len() >= MAX_RATE_LIMIT_BUCKETS {
                return Err(1);
            }
        }
        let entry = guard.entry(key.to_string()).or_insert(WindowEntry {
            count: 0,
            window_start: now,
        });
        let elapsed = now.duration_since(entry.window_start);
        if elapsed >= self.window {
            entry.count = 1;
            entry.window_start = now;
            return Ok(());
        }
        if entry.count >= self.max_requests {
            let remaining = self.window.saturating_sub(elapsed).as_secs().max(1);
            return Err(remaining);
        }
        entry.count += 1;
        Ok(())
    }
}

pub async fn rate_limit_middleware(
    State(limiter): State<RateLimiter>,
    request: Request<Body>,
    next: Next,
) -> Response {
    let peer = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|info| info.0);
    if peer.is_none() && limiter.skip_untracked_dev {
        return next.run(request).await;
    }

    let resolved_ip = request
        .extensions()
        .get::<ResolvedClientIp>()
        .map(|r| r.0)
        .unwrap_or_else(|| extract_client_ip(request.headers(), peer));

    let key = if let Some(ip) = resolved_ip {
        format!("ip:{ip}")
    } else if let Some(addr) = peer {
        format!("peer:{}", addr.ip())
    } else if let Some(auth_hdr) = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let digest = Sha256::digest(auth_hdr.as_bytes());
        let hex_prefix: String = digest.iter().take(8).map(|b| format!("{b:02x}")).collect();
        format!("auth:{hex_prefix}")
    } else {
        // Bounded shared fallback bucket for unresolved unauthenticated requests;
        // never generate random per-request keys.
        "unattributed:anon".to_string()
    };

    if let Err(retry_after) = limiter.check(&key, Instant::now()) {
        let mut resp = (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "detail": "Too many requests. Please try again shortly." })),
        )
            .into_response();
        if let Ok(val) = HeaderValue::from_str(&retry_after.to_string()) {
            resp.headers_mut().insert(header::RETRY_AFTER, val);
        }
        return resp;
    }

    next.run(request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Router, routing::get};
    use std::net::Ipv4Addr;
    use tower::ServiceExt;

    #[test]
    fn rate_limiter_blocks_after_limit_and_resets_after_window() {
        let limiter = RateLimiter::new(2, Duration::from_secs(60), false);
        let t0 = Instant::now();
        assert!(limiter.check("203.0.113.5", t0).is_ok());
        assert!(
            limiter
                .check("203.0.113.5", t0 + Duration::from_secs(1))
                .is_ok()
        );
        let blocked = limiter.check("203.0.113.5", t0 + Duration::from_secs(2));
        assert!(blocked.is_err());
        assert!(
            limiter
                .check("203.0.113.5", t0 + Duration::from_secs(61))
                .is_ok()
        );
    }

    #[tokio::test]
    async fn middleware_returns_429_with_retry_after_header() {
        let limiter = RateLimiter::new(1, Duration::from_secs(30), false);
        let app = Router::new()
            .route("/test", get(|| async { StatusCode::OK }))
            .layer(axum::middleware::from_fn_with_state(
                limiter,
                rate_limit_middleware,
            ));

        let make_req = || {
            let mut req = Request::builder().uri("/test").body(Body::empty()).unwrap();
            req.extensions_mut().insert(ConnectInfo(SocketAddr::from((
                Ipv4Addr::new(198, 51, 100, 9),
                1234,
            ))));
            req
        };

        let first = app.clone().oneshot(make_req()).await.unwrap();
        assert_eq!(first.status(), StatusCode::OK);

        let second = app.oneshot(make_req()).await.unwrap();
        assert_eq!(second.status(), StatusCode::TOO_MANY_REQUESTS);
        assert!(second.headers().contains_key(header::RETRY_AFTER));
    }
}
