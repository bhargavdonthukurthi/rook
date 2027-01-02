#![allow(clippy::too_many_arguments)]
#![allow(clippy::collapsible_if)]
#![allow(clippy::type_complexity)]
#![allow(dead_code)]

mod admin_auth;
mod ai_extract;
mod audit;
mod auth;
mod backup;
mod billing_gateway;
mod capabilities;
mod client_ip;
mod config;
mod db;
mod email;
mod entitlements;
mod error;
mod export;
mod migrations;
mod modules;
mod rate_limit;
mod routes;
mod state;
mod storage;
mod worker;

use axum::extract::MatchedPath;
use axum::http::{
    HeaderName, HeaderValue, Method, Request, header, request::Parts as RequestParts,
};
use std::borrow::Cow;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tower_http::{
    compression::CompressionLayer,
    cors::{AllowOrigin, CorsLayer},
    request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer},
    trace::TraceLayer,
};
use tracing::{Level, info};

fn sanitize_trace_path(path: &str) -> Cow<'_, str> {
    if let Some(rest) = path.strip_prefix("/api/v1/public/portal/") {
        if let Some(slash) = rest.find('/') {
            return Cow::Owned(format!("/api/v1/public/portal/{{token}}{}", &rest[slash..]));
        }
        return Cow::Borrowed("/api/v1/public/portal/{token}");
    }
    if let Some(rest) = path.strip_prefix("/api/v1/auth/invites/") {
        if let Some(slash) = rest.find('/') {
            return Cow::Owned(format!("/api/v1/auth/invites/{{token}}{}", &rest[slash..]));
        }
        return Cow::Borrowed("/api/v1/auth/invites/{token}");
    }
    Cow::Borrowed(path)
}

fn build_cors_layer(config: &config::Config) -> CorsLayer {
    let configured = config.cors_origins();
    let is_dev_or_test = config.is_dev_or_test_env();
    let allow_methods = [
        Method::GET,
        Method::POST,
        Method::PUT,
        Method::PATCH,
        Method::DELETE,
        Method::OPTIONS,
    ];
    let allow_headers = [
        header::AUTHORIZATION,
        header::CONTENT_TYPE,
        header::ACCEPT,
        header::ORIGIN,
        HeaderName::from_static("idempotency-key"),
        HeaderName::from_static("x-request-id"),
        HeaderName::from_static("x-requested-with"),
    ];
    let expose_headers = [HeaderName::from_static("x-request-id")];

    let max_age = Duration::from_secs(86400);

    if configured.iter().any(|o| o == "*") {
        return CorsLayer::new()
            .allow_origin(AllowOrigin::any())
            .allow_methods(allow_methods)
            .allow_headers(allow_headers)
            .expose_headers(expose_headers)
            .max_age(max_age);
    }

    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(
            move |origin: &HeaderValue, _parts: &RequestParts| {
                origin
                    .to_str()
                    .map(|s| auth::is_allowed_origin(s, &configured, is_dev_or_test))
                    .unwrap_or(false)
            },
        ))
        .allow_credentials(true)
        .allow_methods(allow_methods)
        .allow_headers(allow_headers)
        .expose_headers(expose_headers)
        .max_age(max_age)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    // 1. Load & validate config
    let config = config::Config::from_env();
    config
        .validate_api_startup()
        .map_err(|msg| std::io::Error::new(std::io::ErrorKind::InvalidInput, msg))?;

    // 2. Init structured JSON logging
    rust_api::observability::init_logging(&config.rust_log, "rook-api");
    config.log_startup_diagnostics();

    if !config.is_dev_or_test_env() {
        auth::enable_org_context_cache();
    }
    client_ip::configure_trusted_proxies(&config.trusted_proxy_cidrs());
    client_ip::configure_ingress_proxy_secret(config.ingress_proxy_secret());
    let bind_host = config.bind_host();
    info!("Starting Rust API service on {}:{}", bind_host, config.port);

    // 3. Connect to Turso DB (embedded replica or direct remote)
    let db = db::init_db(&config).await?;
    let conn = db.connect()?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;

    // 3b. Run database migrations
    info!("Running database schema migrations...");
    migrations::migrate(&conn).await?;
    db::enable_schema_column_cache();
    info!("Database schema migrations applied successfully.");

    let port = config.port;

    let storage = Arc::new(storage::ObjectStorage::new(config.oci_par_url.clone()));
    let state = state::AppState::new(Arc::new(db), Arc::new(config), storage);

    // 4. Build router
    let x_request_id = HeaderName::from_static("x-request-id");

    let cors_layer = build_cors_layer(state.config.as_ref());

    // Fail import jobs a previous process left half-done (restart or crash) and keep sweeping.
    db::document_imports::spawn_stale_job_sweeper(state.clone());

    let app = routes::create_router(state)
        // Ensure request ID is generated/propagated for tracing
        .layer(SetRequestIdLayer::new(
            x_request_id.clone(),
            MakeRequestUuid,
        ))
        .layer(PropagateRequestIdLayer::new(x_request_id))
        .layer(
            TraceLayer::new_for_http()
                .make_span_with(|request: &Request<_>| {
                    let path = request
                        .extensions()
                        .get::<MatchedPath>()
                        .map(|m| Cow::Borrowed(m.as_str()))
                        .unwrap_or_else(|| sanitize_trace_path(request.uri().path()));
                    let request_id = request
                        .headers()
                        .get("x-request-id")
                        .and_then(|value| value.to_str().ok())
                        .and_then(|value| uuid::Uuid::parse_str(value).ok())
                        .map(|value| value.to_string())
                        .unwrap_or_else(|| "-".to_string());
                    tracing::info_span!(
                        "http_request",
                        method = %request.method(),
                        path = %path,
                        request_id = %request_id,
                    )
                })
                .on_response(tower_http::trace::DefaultOnResponse::new().level(Level::INFO)),
        )
        .layer(CompressionLayer::new())
        .layer(cors_layer);

    // 5. Serve with graceful shutdown
    let addr = SocketAddr::new(bind_host, port);

    // Using tokio::net::TcpListener for axum 0.7+
    let listener = tokio::net::TcpListener::bind(addr).await.unwrap();

    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await?;

    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        tokio::signal::ctrl_c()
            .await
            .expect("failed to install Ctrl+C handler");
    };

    #[cfg(unix)]
    let terminate = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("failed to install signal handler")
            .recv()
            .await;
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {
            info!("Received Ctrl-C, shutting down");
        },
        _ = terminate => {
            info!("Received SIGTERM, shutting down");
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cors_rejects_arbitrary_pages_dev_and_allows_custom_same_site_domains() {
        assert!(auth::is_allowed_origin(
            "https://nikithtechservice.com",
            &[],
            false
        ));
        assert!(auth::is_allowed_origin(
            "https://app.nikithtechservice.com",
            &[],
            false
        ));
        assert!(!auth::is_allowed_origin(
            "https://rook-web.pages.dev",
            &[],
            false
        ));
        assert!(!auth::is_allowed_origin(
            "https://feat-123.rook-web.pages.dev",
            &[],
            false
        ));
        assert!(!auth::is_allowed_origin(
            "https://evil.pages.dev",
            &[],
            false
        ));
        assert!(!auth::is_allowed_origin("null", &[], true));
    }

    #[test]
    fn sanitize_trace_path_redacts_portal_and_invite_tokens() {
        assert_eq!(
            sanitize_trace_path("/api/v1/public/portal/secret-tok-123"),
            "/api/v1/public/portal/{token}"
        );
        assert_eq!(
            sanitize_trace_path("/api/v1/public/portal/secret-tok-123/pay"),
            "/api/v1/public/portal/{token}/pay"
        );
        assert_eq!(
            sanitize_trace_path("/api/v1/auth/invites/inv-abc/accept"),
            "/api/v1/auth/invites/{token}/accept"
        );
        assert_eq!(
            sanitize_trace_path("/api/v1/auth/login"),
            "/api/v1/auth/login"
        );
    }
}
