use std::io;

use rust_api::{
    backup::{restore_legacy_backup, restore_stream_backup},
    migrations::migrate,
};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.len() != 3 || args[2] != "--confirm-empty-target" {
        return Err(io::Error::other(
            "Usage: restore_backup <v1|v2> <backup-file> --confirm-empty-target; set ROOK_RESTORE_DATABASE_URL, ROOK_RESTORE_AUTH_TOKEN for remote targets, and BACKUP_ENCRYPTION_KEY",
        )
        .into());
    }
    if args[0] != "v1" && args[0] != "v2" {
        return Err(io::Error::other("Backup version must be v1 or v2").into());
    }
    let url = std::env::var("ROOK_RESTORE_DATABASE_URL")
        .map_err(|_| io::Error::other("ROOK_RESTORE_DATABASE_URL is required"))?;
    let key = std::env::var("BACKUP_ENCRYPTION_KEY")
        .map_err(|_| io::Error::other("BACKUP_ENCRYPTION_KEY is required"))?;
    let db = if let Some(path) = url.strip_prefix("file:") {
        if path.is_empty() {
            return Err(io::Error::other("Restore target path is empty").into());
        }
        libsql::Builder::new_local(path).build().await?
    } else if url.starts_with("libsql://") || url.starts_with("https://") {
        let token = std::env::var("ROOK_RESTORE_AUTH_TOKEN")
            .map_err(|_| io::Error::other("ROOK_RESTORE_AUTH_TOKEN is required"))?;
        libsql::Builder::new_remote(url, token).build().await?
    } else {
        return Err(
            io::Error::other("Restore target must be file:, libsql://, or https://").into(),
        );
    };
    let conn = db.connect()?;
    let mut existing = conn
        .query(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1",
            (),
        )
        .await?;
    if existing.next().await?.is_some() {
        return Err(io::Error::other("Restore target must be a blank database").into());
    }
    drop(existing);
    migrate(&conn).await?;
    if args[0] == "v2" {
        let file = std::fs::File::open(&args[1])?;
        let counts = restore_stream_backup(&conn, file, &key).await?;
        println!("Restored {} tables.", counts.len());
    } else {
        let blob = std::fs::read(&args[1])?;
        restore_legacy_backup(&conn, &blob, &key).await?;
        println!("Restored legacy backup.");
    }
    Ok(())
}
