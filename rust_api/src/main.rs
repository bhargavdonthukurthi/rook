mod auth;
mod config;
mod db;
mod error;
mod letter_payload;
mod multipart;
mod org_context;
mod pyjson;
mod routes;
mod state;
mod template_payloads;
mod template_validation;
mod validation;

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

    // 3. Connect to Turso DB
    let db =
        libsql::Builder::new_remote(config.database_url.clone(), config.database_token.clone())
            .build()
            .await?
            .connect()?;

    // 3b. Schema for the document-template and composed-letter endpoints (migrations 39-43): applied only for versions that
    // `schema_migrations` does not list yet, with the same SQL as the Python service, so both can share one database. A failure is
    // logged loudly but does not stop the service: the endpoints that do not need the new tables keep working.
    match db::migrations::run(&db).await {
        Ok(applied) if applied.is_empty() => info!("schema migrations 39-43 already applied"),
        Ok(applied) => info!("applied schema migrations {:?}", applied),
        Err(err) => tracing::error!("schema migrations 39-43 were not applied: {}", err),
    }

    let port = config.port;

    let state = state::AppState {
        db: Arc::new(db),
        config: Arc::new(config),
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
