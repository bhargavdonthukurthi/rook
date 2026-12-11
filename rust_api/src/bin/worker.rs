use std::sync::Arc;
use tokio::sync::watch;
use tracing::{error, info};
use tracing_subscriber::{EnvFilter, layer::SubscriberExt, util::SubscriberInitExt};

use rust_api::config::Config;
use rust_api::db;
use rust_api::storage::ObjectStorage;
use rust_api::worker;

async fn enable_local_backup_wal(
    conn: &libsql::Connection,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut rows = conn.query("PRAGMA journal_mode = WAL", ()).await?;
    let mode = rows
        .next()
        .await?
        .ok_or("SQLite did not report its journal mode")?
        .get::<String>(0)?;
    while rows.next().await?.is_some() {}
    if !mode.eq_ignore_ascii_case("wal") {
        return Err("Streaming local backups require SQLite WAL mode".into());
    }
    Ok(())
}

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
    if config.database_url.starts_with("file:")
        && config.backup_encryption_key.is_some()
        && config.oci_par_url.is_some()
    {
        enable_local_backup_wal(&conn).await?;
    }
    let conn = Arc::new(conn);
    let lease_conn = db.connect()?;
    lease_conn.busy_timeout(std::time::Duration::from_secs(5))?;
    let lease_conn = Arc::new(lease_conn);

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

    worker::run_forever_with_lease_renewal(
        &conn,
        lease_conn,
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

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn local_backup_enables_wal() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let db = libsql::Builder::new_local(file.path().to_str().unwrap())
            .build()
            .await
            .unwrap();
        let conn = db.connect().unwrap();
        enable_local_backup_wal(&conn).await.unwrap();
        let mut rows = conn.query("PRAGMA journal_mode", ()).await.unwrap();
        assert_eq!(
            rows.next()
                .await
                .unwrap()
                .unwrap()
                .get::<String>(0)
                .unwrap(),
            "wal"
        );
    }
}
