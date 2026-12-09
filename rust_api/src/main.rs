#![allow(clippy::too_many_arguments)]
#![allow(clippy::collapsible_if)]
#![allow(clippy::type_complexity)]
#![allow(dead_code)]

mod ai_extract;
mod auth;
mod backup;
mod capabilities;
mod client_ip;
mod config;
mod db;
mod email;
mod error;
mod export;
mod migrations;
mod modules;
mod routes;
mod state;
mod storage;
mod worker;

use axum::extract::ConnectInfo;
use axum::http::{
    HeaderName, HeaderValue, Method, Request, header, request::Parts as RequestParts,
};
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer},
    trace::TraceLayer,
};
use tracing::{Level, info};
use tracing_subscriber::{EnvFilter, layer::SubscriberExt, util::SubscriberInitExt};

const DEFAULT_ALLOWED_ORIGINS: &[&str] = &[
    "https://nikithtechservice.com",
    "https://www.nikithtechservice.com",
    "https://rook-web.pages.dev",
];

fn is_allowed_origin(origin: &str, configured: &[String], is_dev_or_test: bool) -> bool {
    if configured.iter().any(|o| o.eq_ignore_ascii_case(origin))
        || DEFAULT_ALLOWED_ORIGINS
            .iter()
            .any(|o| o.eq_ignore_ascii_case(origin))
    {
        return true;
    }

    // Match subdomains like https://app.nikithtechservice.com or https://preview.rook-web.pages.dev
    if let Some(host_with_port) = origin.strip_prefix("https://") {
        let host = host_with_port
            .split(':')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        if host == "nikithtechservice.com"
            || host.ends_with(".nikithtechservice.com")
            || host == "pages.dev"
            || host.ends_with(".pages.dev")
        {
            return true;
        }
    }

    is_dev_or_test
        && (origin == "http://localhost"
            || origin.starts_with("http://localhost:")
            || origin == "http://127.0.0.1"
            || origin.starts_with("http://127.0.0.1:"))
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
                    .map(|s| is_allowed_origin(s, &configured, is_dev_or_test))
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
    let env_filter =
        EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new(&config.rust_log));

    tracing_subscriber::registry()
        .with(env_filter)
        .with(tracing_subscriber::fmt::layer().json())
        .init();

    if !config.is_dev_or_test_env() {
        auth::enable_org_context_cache();
    }
    let bind_host = config.bind_host();
    info!("Starting Rust API service on {}:{}", bind_host, config.port);

    // 3. Connect to Turso DB (embedded replica or direct remote)
    let db = db::init_db(&config).await?;
    let conn = db.connect()?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;

    // 3b. Run database migrations
    info!("Running database schema migrations...");
    migrations::migrate(&conn).await?;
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
                    let peer = request
                        .extensions()
                        .get::<ConnectInfo<SocketAddr>>()
                        .map(|info| info.0);
                    let resolved_ip = client_ip::extract_client_ip(request.headers(), peer)
                        .map(|ip| ip.to_string());
                    tracing::info_span!(
                        "http_request",
                        method = %request.method(),
                        uri = %request.uri(),
                        client_ip = resolved_ip.as_deref().unwrap_or("-"),
                    )
                })
                .on_response(tower_http::trace::DefaultOnResponse::new().level(Level::INFO)),
        )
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
