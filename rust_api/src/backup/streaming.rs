use std::collections::{BTreeMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};

use age::x25519;
use base64::{Engine, engine::general_purpose};
use bech32::ToBase32;
use chrono::{DateTime, Utc};
use flate2::{Compression, read::GzDecoder, write::GzEncoder};
use hkdf::Hkdf;
use libsql::{Connection, Value as DbValue};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use zeroize::Zeroizing;

use super::{FORMAT, MIGRATION_SYSTEM_TABLES, list_tables, stamp, unseal};
use crate::error::AppError;

pub const STREAM_FORMAT: &str = "rook-backup-v2";

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", content = "value")]
enum Cell {
    Null,
    Integer(i64),
    Real(u64),
    Text(String),
    Blob(String),
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type")]
enum Record {
    Header {
        format: String,
        created_at: String,
        schema_version: i64,
        tables: Vec<String>,
    },
    Table {
        name: String,
        columns: Vec<String>,
    },
    Row {
        values: Vec<Cell>,
    },
    EndTable {
        count: u64,
    },
    End {
        row_counts: BTreeMap<String, u64>,
    },
}

fn failure(context: &str, error: impl std::fmt::Display) -> AppError {
    AppError::Internal(format!("{context}: {error}"))
}

fn identity(key: &str) -> Result<x25519::Identity, AppError> {
    let raw = Zeroizing::new(
        general_purpose::URL_SAFE
            .decode(key)
            .map_err(|_| AppError::Internal("Invalid Fernet backup encryption key".to_string()))?,
    );
    if raw.len() != 32 {
        return Err(AppError::Internal(
            "Invalid Fernet backup encryption key".to_string(),
        ));
    }
    let mut derived = Zeroizing::new([0u8; 32]);
    Hkdf::<Sha256>::new(Some(b"rook-backup-v2"), &raw)
        .expand(b"age-x25519-identity", derived.as_mut())
        .map_err(|_| AppError::Internal("Backup key derivation failed".to_string()))?;
    let encoded = Zeroizing::new(
        bech32::encode(
            "age-secret-key-",
            derived.to_base32(),
            bech32::Variant::Bech32,
        )
        .map_err(|error| failure("Backup identity encoding failed", error))?
        .to_uppercase(),
    );
    encoded
        .parse()
        .map_err(|error| failure("Backup identity is invalid", error))
}

fn quoted(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

async fn schema_version(conn: &Connection) -> Result<i64, AppError> {
    let mut rows = conn
        .query(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            (),
        )
        .await?;
    let version = rows
        .next()
        .await?
        .ok_or_else(|| AppError::Internal("Missing schema version".to_string()))?
        .get::<i64>(0)?;
    while rows.next().await?.is_some() {}
    Ok(version)
}

async fn columns(conn: &Connection, table: &str) -> Result<Vec<String>, AppError> {
    let mut rows = conn
        .query(
            "SELECT name FROM pragma_table_xinfo(?) WHERE hidden = 0 ORDER BY cid",
            [DbValue::Text(table.to_string())],
        )
        .await?;
    let mut columns = Vec::new();
    while let Some(row) = rows.next().await? {
        columns.push(row.get::<String>(0)?);
    }
    if columns.is_empty() {
        return Err(AppError::Internal(format!(
            "Backup table has no writable columns: {table}"
        )));
    }
    Ok(columns)
}

fn write_record(writer: &mut impl Write, record: &Record) -> Result<(), AppError> {
    serde_json::to_writer(&mut *writer, record)
        .map_err(|error| failure("Backup serialization failed", error))?;
    writer
        .write_all(b"\n")
        .map_err(|error| failure("Backup write failed", error))
}

fn to_cell(value: DbValue) -> Cell {
    match value {
        DbValue::Null => Cell::Null,
        DbValue::Integer(value) => Cell::Integer(value),
        DbValue::Real(value) => Cell::Real(value.to_bits()),
        DbValue::Text(value) => Cell::Text(value),
        DbValue::Blob(value) => Cell::Blob(general_purpose::STANDARD.encode(value)),
    }
}

fn from_cell(cell: Cell) -> Result<DbValue, AppError> {
    Ok(match cell {
        Cell::Null => DbValue::Null,
        Cell::Integer(value) => DbValue::Integer(value),
        Cell::Real(bits) => DbValue::Real(f64::from_bits(bits)),
        Cell::Text(value) => DbValue::Text(value),
        Cell::Blob(value) => DbValue::Blob(
            general_purpose::STANDARD
                .decode(value)
                .map_err(|error| failure("Invalid backup blob", error))?,
        ),
    })
}

fn migration_seeded_row(name: &str, fields: &[String], values: &[DbValue]) -> bool {
    if MIGRATION_SYSTEM_TABLES.contains(&name)
        && fields
            .iter()
            .position(|field| field == "org_id")
            .is_some_and(|index| matches!(values.get(index), Some(DbValue::Integer(0))))
    {
        return true;
    }
    match name {
        "subscription_plans" => fields
            .iter()
            .position(|f| f == "id")
            .is_some_and(|i| matches!(values.get(i), Some(DbValue::Integer(v)) if *v <= 5)),
        "subscription_plan_versions" => fields
            .iter()
            .position(|f| f == "plan_id")
            .is_some_and(|i| matches!(values.get(i), Some(DbValue::Integer(v)) if *v <= 5)),
        "plan_entitlements" => fields
            .iter()
            .position(|f| f == "plan_version_id")
            .is_some_and(|i| matches!(values.get(i), Some(DbValue::Integer(v)) if *v <= 5)),
        _ => false,
    }
}

pub async fn write_stream_backup(
    conn: &Connection,
    output: impl Write,
    key: &str,
    now: DateTime<Utc>,
) -> Result<BTreeMap<String, u64>, AppError> {
    let tx = conn.transaction().await?;
    let version = schema_version(&tx).await?;
    let names = list_tables(&tx).await?;
    let id = identity(key)?;
    let recipient = id.to_public();
    let encryptor =
        age::Encryptor::with_recipients(std::iter::once(&recipient as &dyn age::Recipient))
            .map_err(|error| failure("Backup encryption initialization failed", error))?;
    let encrypted = encryptor
        .wrap_output(output)
        .map_err(|error| failure("Backup encryption initialization failed", error))?;
    let mut writer = GzEncoder::new(encrypted, Compression::default());
    write_record(
        &mut writer,
        &Record::Header {
            format: STREAM_FORMAT.to_string(),
            created_at: stamp(now),
            schema_version: version,
            tables: names.clone(),
        },
    )?;
    let mut counts = BTreeMap::new();
    for name in names {
        let fields = columns(&tx, &name).await?;
        let rowid = ["rowid", "_rowid_", "oid"]
            .into_iter()
            .find(|candidate| {
                !fields
                    .iter()
                    .any(|field| field.eq_ignore_ascii_case(candidate))
            })
            .ok_or_else(|| {
                AppError::Internal(format!("Backup cannot identify rowid for table {name}"))
            })?;
        let field_list = fields
            .iter()
            .map(|name| quoted(name))
            .collect::<Vec<_>>()
            .join(", ");
        write_record(
            &mut writer,
            &Record::Table {
                name: name.clone(),
                columns: fields,
            },
        )?;
        let mut last_id = None;
        let mut count = 0u64;
        loop {
            let query = format!(
                "SELECT {rowid}, {field_list} FROM {} {} ORDER BY {rowid} LIMIT 200",
                quoted(&name),
                if last_id.is_some() {
                    format!("WHERE {rowid} > ?")
                } else {
                    String::new()
                }
            );
            let params: Vec<DbValue> = last_id.into_iter().map(DbValue::Integer).collect();
            let mut rows = tx.query(&query, params).await?;
            let mut page_size = 0;
            while let Some(row) = rows.next().await? {
                last_id = Some(row.get::<i64>(0)?);
                let mut values = Vec::new();
                for index in 1..row.column_count() {
                    values.push(to_cell(row.get_value(index)?));
                }
                write_record(&mut writer, &Record::Row { values })?;
                count += 1;
                page_size += 1;
            }
            tokio::task::yield_now().await;
            if page_size < 200 {
                break;
            }
        }
        write_record(&mut writer, &Record::EndTable { count })?;
        counts.insert(name, count);
    }
    write_record(
        &mut writer,
        &Record::End {
            row_counts: counts.clone(),
        },
    )?;
    let encrypted = writer
        .finish()
        .map_err(|error| failure("Backup compression failed", error))?;
    encrypted
        .finish()
        .map_err(|error| failure("Backup encryption failed", error))?;
    tx.commit().await?;
    Ok(counts)
}

async fn empty_target(conn: &Connection) -> Result<HashSet<String>, AppError> {
    let mut tables = conn
        .query(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations' ORDER BY name",
            (),
        )
        .await?;
    let mut all = Vec::new();
    while let Some(row) = tables.next().await? {
        all.push(row.get::<String>(0)?);
    }
    drop(tables);
    for name in &all {
        let predicate = if MIGRATION_SYSTEM_TABLES.contains(&name.as_str()) {
            " WHERE org_id != 0"
        } else {
            match name.as_str() {
                "subscription_plans" => " WHERE id > 5",
                "subscription_plan_versions" => " WHERE plan_id > 5",
                "plan_entitlements" => " WHERE plan_version_id > 5",
                _ => "",
            }
        };
        let mut rows = conn
            .query(
                &format!("SELECT 1 FROM {}{} LIMIT 1", quoted(name), predicate),
                (),
            )
            .await?;
        if rows.next().await?.is_some() {
            while rows.next().await?.is_some() {}
            return Err(AppError::BadRequest(format!(
                "Restore target table is not empty: {name}"
            )));
        }
    }
    Ok(list_tables(conn).await?.into_iter().collect())
}

async fn validate_table(
    conn: &Connection,
    allowed: &HashSet<String>,
    name: &str,
    fields: &[String],
) -> Result<(), AppError> {
    if !allowed.contains(name) || fields.is_empty() {
        return Err(AppError::BadRequest("Unknown backup table".to_string()));
    }
    let available = columns(conn, name).await?;
    let mut seen = HashSet::new();
    if fields
        .iter()
        .any(|field| !available.contains(field) || !seen.insert(field))
    {
        return Err(AppError::BadRequest(format!(
            "Invalid backup columns for table {name}"
        )));
    }
    Ok(())
}

async fn insert_row(
    conn: &Connection,
    name: &str,
    fields: &[String],
    values: Vec<DbValue>,
) -> Result<(), AppError> {
    if values.len() != fields.len() {
        return Err(AppError::BadRequest(
            "Invalid backup row length".to_string(),
        ));
    }
    let field_list = fields
        .iter()
        .map(|field| quoted(field))
        .collect::<Vec<_>>()
        .join(", ");
    let placeholders = vec!["?"; fields.len()].join(", ");
    conn.execute(
        &format!(
            "INSERT INTO {} ({field_list}) VALUES ({placeholders})",
            quoted(name)
        ),
        values,
    )
    .await?;
    Ok(())
}

pub async fn restore_stream_backup(
    conn: &Connection,
    input: impl Read,
    key: &str,
) -> Result<BTreeMap<String, u64>, AppError> {
    let id = identity(key)?;
    let decryptor =
        age::Decryptor::new(input).map_err(|error| failure("Invalid streaming backup", error))?;
    let decrypted = decryptor
        .decrypt(std::iter::once(&id as &dyn age::Identity))
        .map_err(|error| failure("Backup decryption failed", error))?;
    let mut reader = BufReader::new(GzDecoder::new(decrypted));
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    tx.execute("PRAGMA defer_foreign_keys = ON", ()).await?;
    let allowed = empty_target(&tx).await?;
    let target_version = schema_version(&tx).await?;
    let mut line = String::new();
    let mut expected = None;
    let mut current: Option<(String, Vec<String>, u64)> = None;
    let mut counts = BTreeMap::new();
    let mut ended = false;
    loop {
        line.clear();
        if reader
            .read_line(&mut line)
            .map_err(|error| failure("Backup read failed", error))?
            == 0
        {
            break;
        }
        let record: Record =
            serde_json::from_str(&line).map_err(|error| failure("Invalid backup record", error))?;
        match record {
            Record::Header {
                format,
                schema_version,
                tables,
                ..
            } if expected.is_none()
                && format == STREAM_FORMAT
                && schema_version <= target_version =>
            {
                let names: HashSet<_> = tables.into_iter().collect();
                if !names.is_subset(&allowed) {
                    return Err(AppError::BadRequest(
                        "Backup contains unknown tables".to_string(),
                    ));
                }
                expected = Some(names);
            }
            Record::Table {
                name,
                columns: fields,
            } if expected.as_ref().is_some_and(|names| names.contains(&name))
                && current.is_none()
                && !counts.contains_key(&name)
                && !ended =>
            {
                validate_table(&tx, &allowed, &name, &fields).await?;
                current = Some((name, fields, 0));
            }
            Record::Row { values } if !ended => {
                let (name, fields, count) = current.as_mut().ok_or_else(|| {
                    AppError::BadRequest("Backup row is outside a table".to_string())
                })?;
                let values = values
                    .into_iter()
                    .map(from_cell)
                    .collect::<Result<Vec<_>, _>>()?;
                if !migration_seeded_row(name, fields, &values) {
                    insert_row(&tx, name, fields, values).await?;
                }
                *count += 1;
            }
            Record::EndTable { count } if !ended => {
                let (name, _, actual) = current.take().ok_or_else(|| {
                    AppError::BadRequest("Unexpected backup table end".to_string())
                })?;
                if count != actual {
                    return Err(AppError::BadRequest(
                        "Backup row count mismatch".to_string(),
                    ));
                }
                counts.insert(name, count);
            }
            Record::End { row_counts } if !ended && current.is_none() => {
                if row_counts != counts
                    || expected.as_ref().is_none_or(|names| {
                        names.len() != counts.len()
                            || !counts.keys().all(|name| names.contains(name))
                    })
                {
                    return Err(AppError::BadRequest("Backup manifest mismatch".to_string()));
                }
                ended = true;
            }
            _ => {
                return Err(AppError::BadRequest(
                    "Invalid backup record order".to_string(),
                ));
            }
        }
    }
    if !ended {
        return Err(AppError::BadRequest(
            "Incomplete streaming backup".to_string(),
        ));
    }
    let mut decrypted = reader.into_inner().into_inner();
    let mut extra = [0u8; 1];
    if decrypted
        .read(&mut extra)
        .map_err(|error| failure("Backup authentication failed", error))?
        != 0
    {
        return Err(AppError::BadRequest("Trailing backup data".to_string()));
    }
    tx.commit().await?;
    Ok(counts)
}

pub async fn restore_legacy_backup(
    conn: &Connection,
    blob: &[u8],
    key: &str,
) -> Result<(), AppError> {
    let dump = unseal(blob, key)?;
    if dump["format"].as_str() != Some(FORMAT) {
        return Err(AppError::BadRequest("Invalid legacy backup".to_string()));
    }
    let tables = dump["tables"]
        .as_object()
        .ok_or_else(|| AppError::BadRequest("Missing backup tables".to_string()))?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    tx.execute("PRAGMA defer_foreign_keys = ON", ()).await?;
    let allowed = empty_target(&tx).await?;
    let source_version = dump["schema_version"]
        .as_i64()
        .ok_or_else(|| AppError::BadRequest("Missing backup schema version".to_string()))?;
    if source_version > schema_version(&tx).await? {
        return Err(AppError::BadRequest(
            "Backup schema is newer than target".to_string(),
        ));
    }
    for (name, rows) in tables {
        let entries = rows
            .as_array()
            .ok_or_else(|| AppError::BadRequest("Invalid legacy backup table".to_string()))?;
        let mut types = tx
            .query(
                "SELECT name, type FROM pragma_table_xinfo(?) WHERE hidden = 0",
                [DbValue::Text(name.clone())],
            )
            .await?;
        let mut blob_fields = HashSet::new();
        while let Some(row) = types.next().await? {
            if row.get::<String>(1)?.eq_ignore_ascii_case("BLOB") {
                blob_fields.insert(row.get::<String>(0)?);
            }
        }
        for entry in entries {
            let object = entry
                .as_object()
                .ok_or_else(|| AppError::BadRequest("Invalid legacy backup row".to_string()))?;
            let fields: Vec<String> = object.keys().cloned().collect();
            validate_table(&tx, &allowed, name, &fields).await?;
            let mut values = Vec::new();
            for (field, value) in object {
                let val = if blob_fields.contains(field) {
                    match value {
                        serde_json::Value::Null => DbValue::Null,
                        serde_json::Value::String(text) => DbValue::Blob(text.as_bytes().to_vec()),
                        serde_json::Value::Array(bytes) => DbValue::Blob(
                            bytes
                                .iter()
                                .map(|byte| {
                                    byte.as_u64()
                                        .and_then(|value| u8::try_from(value).ok())
                                        .ok_or_else(|| {
                                            AppError::BadRequest(
                                                "Invalid legacy backup blob".to_string(),
                                            )
                                        })
                                })
                                .collect::<Result<Vec<_>, _>>()?,
                        ),
                        _ => {
                            return Err(AppError::BadRequest(
                                "Invalid legacy backup blob".to_string(),
                            ));
                        }
                    }
                } else {
                    match value {
                        serde_json::Value::Null => DbValue::Null,
                        serde_json::Value::Bool(value) => DbValue::Integer(i64::from(*value)),
                        serde_json::Value::Number(number) => {
                            if let Some(value) = number.as_i64() {
                                DbValue::Integer(value)
                            } else {
                                DbValue::Real(number.as_f64().ok_or_else(|| {
                                    AppError::BadRequest("Invalid legacy backup number".to_string())
                                })?)
                            }
                        }
                        serde_json::Value::String(value) => DbValue::Text(value.clone()),
                        other => DbValue::Text(serde_json::to_string(other).map_err(|error| {
                            failure("Legacy backup value serialization failed", error)
                        })?),
                    }
                };
                values.push(val);
            }
            if !migration_seeded_row(name, &fields, &values) {
                insert_row(&tx, name, &fields, values).await?;
            }
        }
    }
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod compatibility_tests {
    use super::*;

    #[test]
    fn decrypts_payload_written_by_age_0_11_with_derived_backup_key() {
        // Generated by age 0.11.5 using the existing Rook v2 key derivation.
        let ciphertext = general_purpose::STANDARD.decode(concat!(
            "YWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IFgyNTUxOSBpVnpGTStRV1M0TVpwRWNuVElwYlBVMGI4d2x2b0szQzlrR3o4dHFxZVQw",
            "CmlqWnpSNlI2NEpHbXVWWlpteFIwWE9CSHc1blNtb3dTdVBodmxMcWJkOWcKLT4gYm8iQ2MtZ3JlYXNlICU8O3IzIHpWKi4gdGtAISB9V0EK",
            "Y3pkQ0F6VzFYcy9lclZvS1JtWQotLS0gNGFzd25JeDI4QmxOcWdlZGlqVTIwbUhQTFNpLzdOVHRqT2QxZXBrRitBNAptMlVlcGVx4KEBZLM7",
            "WMclNjUyEQXK3i2xgJmdSs+kHvZhYwe7ljVjMsEDENnvtdQqNPPq6JU="
        )).unwrap();
        let id = identity("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=").unwrap();
        let decryptor = age::Decryptor::new(&ciphertext[..]).unwrap();
        let mut reader = decryptor
            .decrypt(std::iter::once(&id as &dyn age::Identity))
            .unwrap();
        let mut plaintext = Vec::new();
        reader.read_to_end(&mut plaintext).unwrap();
        assert_eq!(plaintext, b"old age backup payload");
    }
}
