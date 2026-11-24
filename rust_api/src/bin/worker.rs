use std::sync::Arc;
use tokio::sync::watch;
use tracing::{error, info};
use tracing_subscriber::{EnvFilter, layer::SubscriberExt, util::SubscriberInitExt};

use rust_api::config::Config;
use rust_api::db;
use rust_api::storage::ObjectStorage;
use rust_api::worker;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let config = Config::from_env();

    let env_filter =
        EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new(&config.rust_log));

    tracing_subscriber::registry()
        .with(env_filter)
        .with(tracing_subscriber::fmt::layer().json())
        .init();

    info!("Starting Rook automation worker daemon...");

    let db = db::init_db(&config).await?;
    let conn = db.connect()?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    let conn = Arc::new(conn);

    let storage = ObjectStorage::new(config.oci_par_url.clone());
    let backup_key = config.backup_encryption_key.as_deref();
    let backup_interval_hours = config.backup_interval_hours();
    let backup_retention_days = config.backup_retention_days();

    let holder = worker::holder_id();
    let poll_interval = std::time::Duration::from_secs(config.worker_poll_seconds());
    let lease_ttl = config.worker_lease_seconds();

    let (stop_tx, stop_rx) = watch::channel(false);

    tokio::spawn(async move {
        match tokio::signal::ctrl_c().await {
            Ok(()) => {
                info!("Shutdown signal received (Ctrl+C), stopping worker daemon...");
                let _ = stop_tx.send(true);
            }
            Err(err) => {
                error!("Failed to listen for shutdown signal: {:?}", err);
            }
        }
    });

    worker::run_forever_with_storage(
        &conn,
        Some(&storage),
        backup_key,
        backup_interval_hours,
        backup_retention_days,
        &holder,
        poll_interval,
        lease_ttl,
        stop_rx,
    )
    .await?;

    Ok(())
}
