#![allow(clippy::too_many_arguments)]
#![allow(clippy::collapsible_if)]
#![allow(clippy::type_complexity)]
#![allow(dead_code)]

mod auth;
mod backup;
mod capabilities;
mod config;
mod db;
mod error;
mod export;
mod migrations;
mod modules;
mod routes;
mod state;
mod storage;
mod worker;

use axum::http::HeaderName;
use std::net::SocketAddr;
use std::sync::Arc;
use tower_http::{
    cors::CorsLayer,
    request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer},
    trace::TraceLayer,
};
use tracing::{Level, info};
use tracing_subscriber::{EnvFilter, layer::SubscriberExt, util::SubscriberInitExt};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    // 1. Load config
    let config = config::Config::from_env();

    // 2. Init structured JSON logging
    let env_filter =
        EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new(&config.rust_log));

    tracing_subscriber::registry()
        .with(env_filter)
        .with(tracing_subscriber::fmt::layer().json())
        .init();

    info!("Starting Rust API service on port {}", config.port);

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
    let state = state::AppState {
        db: Arc::new(db),
        config: Arc::new(config),
        storage,
    };

    // 4. Build router
    let x_request_id = HeaderName::from_static("x-request-id");

    let app = routes::create_router(state)
        // Ensure request ID is generated/propagated for tracing
        .layer(SetRequestIdLayer::new(
            x_request_id.clone(),
            MakeRequestUuid,
        ))
        .layer(PropagateRequestIdLayer::new(x_request_id))
        .layer(
            TraceLayer::new_for_http()
                .make_span_with(tower_http::trace::DefaultMakeSpan::new().level(Level::INFO))
                .on_response(tower_http::trace::DefaultOnResponse::new().level(Level::INFO)),
        )
        .layer(CorsLayer::permissive()); // Adjust CORS for production

    // 5. Serve with graceful shutdown
    let addr = SocketAddr::from(([0, 0, 0, 0], port));

    // Using tokio::net::TcpListener for axum 0.7+
    let listener = tokio::net::TcpListener::bind(addr).await.unwrap();

    axum::serve(listener, app)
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
