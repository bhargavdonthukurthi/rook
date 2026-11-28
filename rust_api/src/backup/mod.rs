use chrono::{DateTime, Duration, Utc};
use fernet::Fernet;
use flate2::{Compression, read::GzDecoder, write::GzEncoder};
use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Value as JsonValue, json};
use std::collections::HashMap;
use std::io::{Read, Write};

use crate::db::row::row_to_json;
use crate::error::AppError;
use crate::storage::ObjectStorage;

pub const FORMAT: &str = "rook-backup-v1";
pub const SKIP_TABLES: &[&str] = &[
    "schema_migrations",
    "worker_leases",
    "idempotency_keys",
    "auth_otps",
    "oauth_codes",
];

pub fn stamp(moment: DateTime<Utc>) -> String {
    moment.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

pub fn db_time(moment: DateTime<Utc>) -> String {
    moment.format("%Y-%m-%d %H:%M:%S").to_string()
}

pub async fn list_tables(conn: &Connection) -> Result<Vec<String>, AppError> {
    let mut rows = conn
        .query(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
            (),
        )
        .await?;

    let mut names = Vec::new();
    while let Some(r) = rows.next().await? {
        if let Ok(v) = r.get_value(0) {
            if let Some(name) = v.as_text() {
                if !SKIP_TABLES.contains(&name.as_str()) {
                    names.push(name.to_string());
                }
            }
        }
    }
    Ok(names)
}

pub async fn dump_database(conn: &Connection, now: DateTime<Utc>) -> Result<JsonValue, AppError> {
    let names = list_tables(conn).await?;

    // Query max migration version
    let mut v_rows = conn
        .query(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            (),
        )
        .await?;
    let version = if let Some(r) = v_rows.next().await? {
        r.get_value(0)
            .ok()
            .and_then(|v| v.as_integer().copied())
            .unwrap_or(0)
    } else {
        0
    };

    let mut tables = HashMap::new();
    let mut row_counts = HashMap::new();

    for name in &names {
        let q = format!("SELECT * FROM {}", name);
        let mut rows = conn.query(&q, ()).await?;
        let mut table_rows = Vec::new();
        while let Some(r) = rows.next().await? {
            table_rows.push(row_to_json(&r)?);
        }
        row_counts.insert(name.clone(), table_rows.len());
        tables.insert(name.clone(), table_rows);
    }

    Ok(json!({
        "format": FORMAT,
        "created_at": stamp(now),
        "schema_version": version,
        "tables": tables,
        "row_counts": row_counts
    }))
}

pub fn seal(dump: &JsonValue, key: &str) -> Result<Vec<u8>, AppError> {
    let json_bytes = serde_json::to_vec(dump)
        .map_err(|e| AppError::Internal(format!("Backup serialization error: {}", e)))?;

    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(&json_bytes)
        .map_err(|e| AppError::Internal(format!("Gzip compression error: {}", e)))?;
    let compressed = encoder
        .finish()
        .map_err(|e| AppError::Internal(format!("Gzip finish error: {}", e)))?;

    let fernet = Fernet::new(key)
        .ok_or_else(|| AppError::Internal("Invalid Fernet backup encryption key".to_string()))?;

    let encrypted_str = fernet.encrypt(&compressed);
    Ok(encrypted_str.into_bytes())
}

pub fn unseal(blob: &[u8], key: &str) -> Result<JsonValue, AppError> {
    let fernet = Fernet::new(key)
        .ok_or_else(|| AppError::Internal("Invalid Fernet backup encryption key".to_string()))?;

    let token = std::str::from_utf8(blob)
        .map_err(|e| AppError::Internal(format!("Invalid backup token UTF-8: {}", e)))?;

    let decrypted = fernet
        .decrypt(token)
        .map_err(|e| AppError::Internal(format!("Fernet decryption failed: {:?}", e)))?;

    let mut decoder = GzDecoder::new(&decrypted[..]);
    let mut decompressed = Vec::new();
    decoder
        .read_to_end(&mut decompressed)
        .map_err(|e| AppError::Internal(format!("Gzip decompression failed: {}", e)))?;

    let dump: JsonValue = serde_json::from_slice(&decompressed)
        .map_err(|e| AppError::Internal(format!("Backup JSON deserialization error: {}", e)))?;

    if dump.get("format").and_then(|v| v.as_str()) != Some(FORMAT) {
        return Err(AppError::BadRequest(format!("Not a {} file", FORMAT)));
    }

    Ok(dump)
}

pub fn backup_enabled(backup_key: Option<&str>, storage: &ObjectStorage) -> bool {
    backup_key.map(|k| !k.trim().is_empty()).unwrap_or(false) && storage.configured()
}

pub async fn backup_due(
    conn: &Connection,
    now: DateTime<Utc>,
    interval_hours: i64,
) -> Result<bool, AppError> {
    let mut rows = conn
        .query(
            "SELECT created_at FROM backup_runs WHERE status = 'ok' ORDER BY id DESC LIMIT 1",
            (),
        )
        .await?;

    if let Some(r) = rows.next().await? {
        let created_at_str = r
            .get_value(0)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        if let Ok(taken) =
            chrono::NaiveDateTime::parse_from_str(&created_at_str, "%Y-%m-%d %H:%M:%S")
        {
            let taken_utc = DateTime::<Utc>::from_naive_utc_and_offset(taken, Utc);
            Ok(now - taken_utc >= Duration::hours(interval_hours))
        } else {
            Ok(true)
        }
    } else {
        Ok(true)
    }
}

pub async fn run_backup(
    conn: &Connection,
    storage: &ObjectStorage,
    backup_key: &str,
    now: DateTime<Utc>,
    retention_days: i64,
) -> Result<JsonValue, AppError> {
    let key = format!(
        "backups/{}/{}/rook-{}.json.gz.enc",
        now.format("%Y"),
        now.format("%m"),
        now.format("%Y%m%dT%H%M%SZ")
    );

    let dump = match dump_database(conn, now).await {
        Ok(d) => d,
        Err(err) => {
            let _ = conn
                .execute(
                    "INSERT INTO backup_runs (object_key, status, error, created_at) VALUES (?, 'failed', ?, ?)",
                    [
                        LibsqlValue::Text(key),
                        LibsqlValue::Text(format!("{:?}", err)),
                        LibsqlValue::Text(db_time(now)),
                    ],
                )
                .await;
            return Err(err);
        }
    };

    let blob = match seal(&dump, backup_key) {
        Ok(b) => b,
        Err(err) => {
            let _ = conn
                .execute(
                    "INSERT INTO backup_runs (object_key, status, error, created_at) VALUES (?, 'failed', ?, ?)",
                    [
                        LibsqlValue::Text(key),
                        LibsqlValue::Text(format!("{:?}", err)),
                        LibsqlValue::Text(db_time(now)),
                    ],
                )
                .await;
            return Err(err);
        }
    };

    if let Err(err) = storage
        .upload(&key, blob.clone(), "application/octet-stream")
        .await
    {
        let _ = conn
            .execute(
                "INSERT INTO backup_runs (object_key, status, error, created_at) VALUES (?, 'failed', ?, ?)",
                [
                    LibsqlValue::Text(key),
                    LibsqlValue::Text(format!("{:?}", err)),
                    LibsqlValue::Text(db_time(now)),
                ],
            )
            .await;
        return Err(err);
    }

    let row_counts_str =
        serde_json::to_string(&dump["row_counts"]).unwrap_or_else(|_| "{}".to_string());
    conn.execute(
        "INSERT INTO backup_runs (object_key, size_bytes, row_counts_json, status, created_at) VALUES (?, ?, ?, 'ok', ?)",
        [
            LibsqlValue::Text(key.clone()),
            LibsqlValue::Integer(blob.len() as i64),
            LibsqlValue::Text(row_counts_str),
            LibsqlValue::Text(db_time(now)),
        ],
    )
    .await?;

    let pruned = prune_backups(conn, storage, now, retention_days).await?;

    Ok(json!({
        "object_key": key,
        "size_bytes": blob.len(),
        "row_counts": dump["row_counts"],
        "pruned": pruned
    }))
}

pub async fn prune_backups(
    conn: &Connection,
    storage: &ObjectStorage,
    now: DateTime<Utc>,
    retention_days: i64,
) -> Result<usize, AppError> {
    let cutoff = db_time(now - Duration::days(retention_days));
    let mut rows = conn
        .query(
            "SELECT id, object_key FROM backup_runs WHERE deleted_at IS NULL AND status = 'ok' AND created_at < ?",
            [LibsqlValue::Text(cutoff)],
        )
        .await?;

    let mut to_delete = Vec::new();
    while let Some(r) = rows.next().await? {
        let id = r.get_value(0)?.as_integer().copied().unwrap_or(0);
        let key = r
            .get_value(1)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        to_delete.push((id, key));
    }

    let mut count = 0;
    for (id, key) in to_delete {
        if !key.is_empty() && storage.configured() {
            if let Err(err) = storage.delete(&key).await {
                tracing::warn!(
                    backup_id = id,
                    object_key = %key,
                    error = %err,
                    "Failed to delete expired backup object; deferring deleted_at"
                );
                continue;
            }
        }
        if conn
            .execute(
                "UPDATE backup_runs SET deleted_at = datetime('now') WHERE id = ?",
                [LibsqlValue::Integer(id)],
            )
            .await
            .is_ok()
        {
            count += 1;
        }
    }

    Ok(count)
}
