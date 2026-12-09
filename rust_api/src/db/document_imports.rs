use crate::ai_extract::{GeminiExtractorConfig, canonical_media_mime, extract_with_gemini};
use crate::db::{events::emit_event_full, row::row_to_json_map};
use crate::error::AppError;
use crate::state::{AppState, DocumentImportEvent};
use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Map, Value, json};
use tokio::sync::broadcast;

pub const MAX_IMPORT_UPLOAD_BYTES: usize = 10 * 1024 * 1024;

pub fn sanitize_filename(raw: &str) -> String {
    let trimmed = raw.rsplit(['/', '\\']).next().unwrap_or("upload").trim();
    let cleaned: String = trimmed
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "upload".to_string()
    } else {
        cleaned.chars().take(120).collect()
    }
}

pub fn is_supported_import_file(filename: &str, mime_type: &str) -> bool {
    let ext = filename
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    let allowed_ext = matches!(
        ext.as_str(),
        "pdf" | "xlsx" | "csv" | "png" | "jpg" | "jpeg" | "webp"
    );
    if allowed_ext {
        return true;
    }
    let mime = mime_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    matches!(
        mime.as_str(),
        "application/pdf"
            | "text/csv"
            | "application/csv"
            | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            | "image/png"
            | "image/jpeg"
            | "image/webp"
    )
}

fn parse_csv_line(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut chars = line.chars().peekable();
    let mut in_quotes = false;

    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    current.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                current.push(c);
            }
        } else if c == '"' {
            in_quotes = true;
        } else if c == ',' {
            fields.push(current.trim().to_string());
            current.clear();
        } else {
            current.push(c);
        }
    }
    fields.push(current.trim().to_string());
    fields
}

fn normalize_header(raw: &str) -> String {
    raw.trim()
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub(crate) fn detect_amount_column(headers: &[String]) -> Option<usize> {
    headers.iter().position(|h| {
        matches!(
            normalize_header(h).as_str(),
            "amount" | "total" | "total amount" | "net amount" | "net total" | "line total"
        )
    })
}

/// Deterministic starter extractor for import jobs.
/// CSV files are parsed immediately into a draft-compatible `custom_table`; PDFs, XLSX, and
/// images are staged with metadata ready for client-side parsing or a downstream AI extractor.
pub fn extract_deterministic_payload(
    source_name: &str,
    document_kind: &str,
    bytes: &[u8],
) -> Result<Value, String> {
    let ext = source_name
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();

    if ext == "csv" {
        let text = std::str::from_utf8(bytes)
            .map_err(|_| "CSV file must be valid UTF-8 text.".to_string())?;
        let mut parsed_rows: Vec<Vec<String>> = text
            .lines()
            .map(|l| l.trim_end_matches('\r'))
            .filter(|l| !l.trim().is_empty())
            .map(parse_csv_line)
            .collect();
        if parsed_rows.len() < 2 {
            return Err("CSV import requires a header row and at least one data row.".to_string());
        }
        let width = parsed_rows.iter().map(|r| r.len()).max().unwrap_or(0);
        if width == 0 {
            return Err("CSV import contains no columns.".to_string());
        }
        for row in &mut parsed_rows {
            row.resize(width, String::new());
        }
        let headers = parsed_rows.remove(0);
        let amount_col = detect_amount_column(&headers);
        let label = source_name
            .rsplit_once('.')
            .map(|(stem, _)| stem)
            .unwrap_or(source_name)
            .to_string();

        return Ok(json!({
            "kind": document_kind,
            "source_name": source_name,
            "extraction_status": "parsed_csv",
            "items": [],
            "custom_table": {
                "label": label,
                "headers": headers,
                "rows": parsed_rows,
                "amount_column_index": amount_col,
                "quantity_column_index": Value::Null,
                "rate_column_index": Value::Null,
                "show_subtotal": true,
                "show_total": true,
                "hide_headers": false
            }
        }));
    }

    Ok(json!({
        "kind": document_kind,
        "source_name": source_name,
        "byte_length": bytes.len(),
        "extraction_status": "awaiting_extractor",
        "items": [],
        "custom_table": Value::Null
    }))
}

fn format_job_row(mut map: Map<String, Value>) -> Value {
    let parsed = map.remove("parsed_payload_json").unwrap_or(Value::Null);
    map.insert("parsed_payload".to_string(), parsed);
    Value::Object(map)
}

pub async fn create_job(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    job_id: &str,
    source_name: &str,
    mime_type: &str,
    file_size_bytes: i64,
    storage_key: &str,
    document_kind: &str,
) -> Result<Value, AppError> {
    db.execute(
        "INSERT INTO document_import_jobs (
            id, org_id, user_id, source_name, mime_type, file_size_bytes,
            storage_key, status, document_kind
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?)",
        vec![
            LibsqlValue::Text(job_id.to_string()),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text(source_name.to_string()),
            LibsqlValue::Text(mime_type.to_string()),
            LibsqlValue::Integer(file_size_bytes),
            LibsqlValue::Text(storage_key.to_string()),
            LibsqlValue::Text(document_kind.to_string()),
        ],
    )
    .await?;

    emit_event_full(
        db,
        Some(org_id),
        "document_import.queued",
        Some("document_import_jobs"),
        None,
        Some(&json!({
            "job_id": job_id,
            "source_name": source_name,
            "document_kind": document_kind
        })),
        Some(user_id),
    )
    .await?;

    find_job(db, org_id, job_id)
        .await?
        .ok_or(AppError::Internal(
            "Failed to load created import job".to_string(),
        ))
}

pub async fn find_job(
    db: &Connection,
    org_id: i64,
    job_id: &str,
) -> Result<Option<Value>, AppError> {
    let mut rows = db
        .query(
            "SELECT id, org_id, user_id, source_name, mime_type, file_size_bytes, storage_key,
                    status, document_kind, parsed_payload_json, error_message,
                    committed_document_id, created_at, updated_at
             FROM document_import_jobs
             WHERE id = ? AND org_id = ?",
            vec![
                LibsqlValue::Text(job_id.to_string()),
                LibsqlValue::Integer(org_id),
            ],
        )
        .await?;
    let Some(row) = rows.next().await? else {
        return Ok(None);
    };
    Ok(Some(format_job_row(row_to_json_map(&row)?)))
}

pub async fn list_jobs(db: &Connection, org_id: i64) -> Result<Vec<Value>, AppError> {
    let mut rows = db
        .query(
            "SELECT id, org_id, user_id, source_name, mime_type, file_size_bytes, storage_key,
                    status, document_kind, parsed_payload_json, error_message,
                    committed_document_id, created_at, updated_at
             FROM document_import_jobs
             WHERE org_id = ?
             ORDER BY created_at DESC, id DESC
             LIMIT 50",
            vec![LibsqlValue::Integer(org_id)],
        )
        .await?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().await? {
        out.push(format_job_row(row_to_json_map(&row)?));
    }
    Ok(out)
}

pub async fn mark_processing(db: &Connection, org_id: i64, job_id: &str) -> Result<(), AppError> {
    db.execute(
        "UPDATE document_import_jobs
         SET status = 'processing', updated_at = datetime('now')
         WHERE id = ? AND org_id = ? AND status = 'queued'",
        vec![
            LibsqlValue::Text(job_id.to_string()),
            LibsqlValue::Integer(org_id),
        ],
    )
    .await?;
    Ok(())
}

/// A job still `queued`/`processing` after this long has lost its in-process task (restart,
/// crash). Extraction itself finishes in seconds to a couple of minutes.
pub const STALE_IMPORT_JOB_MINUTES: i64 = 10;
/// How often the API sweeps for stale jobs (the first sweep runs at startup).
pub const STALE_IMPORT_SWEEP_SECONDS: u64 = 120;
pub const STALE_IMPORT_ERROR: &str =
    "The import was interrupted before it finished. Upload the file again.";

/// Marks jobs left `queued`/`processing` for longer than `older_than_minutes` as failed and
/// returns them as `(org_id, job_id, source_name, document_kind)`.
pub async fn fail_stale_jobs(
    db: &Connection,
    older_than_minutes: i64,
) -> Result<Vec<(i64, String, String, String)>, AppError> {
    let mut rows = db
        .query(
            "UPDATE document_import_jobs
             SET status = 'failed', error_message = ?, updated_at = datetime('now')
             WHERE status IN ('queued', 'processing') AND updated_at < datetime('now', ?)
             RETURNING org_id, id, source_name, document_kind",
            vec![
                LibsqlValue::Text(STALE_IMPORT_ERROR.to_string()),
                LibsqlValue::Text(format!("-{} minutes", older_than_minutes.max(0))),
            ],
        )
        .await?;
    let mut failed = Vec::new();
    while let Some(row) = rows.next().await? {
        failed.push((
            row.get_value(0)?.as_integer().copied().unwrap_or(0),
            row.get_value(1)?.as_text().cloned().unwrap_or_default(),
            row.get_value(2)?.as_text().cloned().unwrap_or_default(),
            row.get_value(3)?.as_text().cloned().unwrap_or_default(),
        ));
    }
    Ok(failed)
}

/// Fails stale jobs and tells connected clients, so a restart never leaves an import spinning.
pub async fn sweep_stale_jobs(state: &AppState) -> Result<usize, AppError> {
    let conn = state.conn()?;
    let failed = fail_stale_jobs(&conn, STALE_IMPORT_JOB_MINUTES).await?;
    for (org_id, job_id, source_name, document_kind) in &failed {
        tracing::warn!(org_id, job_id = %job_id, "Failing stale document import job");
        emit_status(
            Some(&state.import_events),
            *org_id,
            job_id,
            "failed",
            document_kind,
            source_name,
            Some(STALE_IMPORT_ERROR.to_string()),
        );
    }
    Ok(failed.len())
}

/// Runs `sweep_stale_jobs` now and then every `STALE_IMPORT_SWEEP_SECONDS` for the life of the
/// process. Several API instances may run it; the UPDATE only touches rows that are already stale.
pub fn spawn_stale_job_sweeper(state: AppState) {
    tokio::spawn(async move {
        let mut tick =
            tokio::time::interval(std::time::Duration::from_secs(STALE_IMPORT_SWEEP_SECONDS));
        loop {
            tick.tick().await;
            if let Err(err) = sweep_stale_jobs(&state).await {
                tracing::warn!(error = %err, "Stale import job sweep failed");
            }
        }
    });
}

pub async fn mark_ready(
    db: &Connection,
    org_id: i64,
    job_id: &str,
    parsed_payload: &Value,
) -> Result<(), AppError> {
    let serialized = serde_json::to_string(parsed_payload).map_err(|e| {
        AppError::Internal(format!("Failed to serialize parsed import payload: {}", e))
    })?;
    db.execute(
        "UPDATE document_import_jobs
         SET status = 'ready', parsed_payload_json = ?, error_message = NULL, updated_at = datetime('now')
         WHERE id = ? AND org_id = ?",
        vec![
            LibsqlValue::Text(serialized),
            LibsqlValue::Text(job_id.to_string()),
            LibsqlValue::Integer(org_id),
        ],
    )
    .await?;
    Ok(())
}

pub async fn mark_failed(
    db: &Connection,
    org_id: i64,
    job_id: &str,
    error_message: &str,
) -> Result<(), AppError> {
    db.execute(
        "UPDATE document_import_jobs
         SET status = 'failed', error_message = ?, updated_at = datetime('now')
         WHERE id = ? AND org_id = ?",
        vec![
            LibsqlValue::Text(error_message.to_string()),
            LibsqlValue::Text(job_id.to_string()),
            LibsqlValue::Integer(org_id),
        ],
    )
    .await?;
    Ok(())
}

pub async fn mark_committed(
    db: &Connection,
    org_id: i64,
    job_id: &str,
    document_id: i64,
) -> Result<Value, AppError> {
    db.execute(
        "UPDATE document_import_jobs
         SET status = 'committed', committed_document_id = ?, updated_at = datetime('now')
         WHERE id = ? AND org_id = ?",
        vec![
            LibsqlValue::Integer(document_id),
            LibsqlValue::Text(job_id.to_string()),
            LibsqlValue::Integer(org_id),
        ],
    )
    .await?;

    find_job(db, org_id, job_id)
        .await?
        .ok_or(AppError::ResourceNotFound)
}

fn emit_status(
    events: Option<&broadcast::Sender<DocumentImportEvent>>,
    org_id: i64,
    job_id: &str,
    status: &str,
    document_kind: &str,
    source_name: &str,
    error_message: Option<String>,
) {
    if let Some(tx) = events {
        let _ = tx.send(DocumentImportEvent {
            org_id,
            job_id: job_id.to_string(),
            status: status.to_string(),
            document_kind: document_kind.to_string(),
            source_name: source_name.to_string(),
            error_message,
            committed_document_id: None,
        });
    }
}

/// Immediately dispatches extraction in an in-process Tokio task without waiting
/// for background worker polling. Uses deterministic CSV parsing when `.csv`, Gemini AI
/// PDF/Vision extraction when configured for `.pdf`/images, and staging metadata otherwise.
pub async fn process_job_bytes(
    state: &AppState,
    org_id: i64,
    job_id: &str,
    source_name: &str,
    mime_type: &str,
    document_kind: &str,
    bytes: Vec<u8>,
) {
    let Ok(conn) = state.conn() else {
        emit_status(
            Some(&state.import_events),
            org_id,
            job_id,
            "failed",
            document_kind,
            source_name,
            Some("Database connection unavailable during extraction.".to_string()),
        );
        return;
    };
    let gemini_cfg = GeminiExtractorConfig::from_config(&state.config);
    process_job_bytes_with_events(
        &conn,
        gemini_cfg.as_ref(),
        Some(&state.import_events),
        org_id,
        job_id,
        source_name,
        mime_type,
        document_kind,
        bytes,
    )
    .await;
}

pub async fn process_job_bytes_with_extractor(
    conn: &Connection,
    gemini_cfg: Option<&GeminiExtractorConfig>,
    org_id: i64,
    job_id: &str,
    source_name: &str,
    mime_type: &str,
    document_kind: &str,
    bytes: Vec<u8>,
) {
    process_job_bytes_with_events(
        conn,
        gemini_cfg,
        None,
        org_id,
        job_id,
        source_name,
        mime_type,
        document_kind,
        bytes,
    )
    .await;
}

pub async fn process_job_bytes_with_events(
    conn: &Connection,
    gemini_cfg: Option<&GeminiExtractorConfig>,
    events: Option<&broadcast::Sender<DocumentImportEvent>>,
    org_id: i64,
    job_id: &str,
    source_name: &str,
    mime_type: &str,
    document_kind: &str,
    bytes: Vec<u8>,
) {
    let _ = mark_processing(conn, org_id, job_id).await;
    emit_status(
        events,
        org_id,
        job_id,
        "processing",
        document_kind,
        source_name,
        None,
    );

    let ext = source_name
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();

    let result = if ext != "csv"
        && canonical_media_mime(source_name, mime_type).is_some()
        && let Some(cfg) = gemini_cfg
    {
        extract_with_gemini(cfg, source_name, mime_type, document_kind, &bytes).await
    } else {
        extract_deterministic_payload(source_name, document_kind, &bytes)
    };

    match result {
        Ok(payload) => {
            if mark_ready(conn, org_id, job_id, &payload).await.is_ok() {
                emit_status(
                    events,
                    org_id,
                    job_id,
                    "ready",
                    document_kind,
                    source_name,
                    None,
                );
            }
        }
        Err(msg) => {
            let _ = mark_failed(conn, org_id, job_id, &msg).await;
            emit_status(
                events,
                org_id,
                job_id,
                "failed",
                document_kind,
                source_name,
                Some(msg),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supported_file_types_and_filename_sanitization() {
        assert!(is_supported_import_file("invoice.pdf", "application/pdf"));
        assert!(is_supported_import_file(
            "boq.xlsx",
            "application/octet-stream"
        ));
        assert!(is_supported_import_file("items.csv", "text/csv"));
        assert!(is_supported_import_file("scan.PNG", "image/png"));
        assert!(!is_supported_import_file(
            "malware.exe",
            "application/x-msdownload"
        ));
        assert_eq!(
            sanitize_filename("../../my boq (final).csv"),
            "my_boq__final_.csv"
        );
    }

    #[test]
    fn extract_deterministic_payload_parses_csv_with_quotes() {
        let csv = b"SN,Scope,Amount\n1,\"Supply, install & test\",1250.50\n2,Testing,500\n";
        let payload = extract_deterministic_payload("pc03.csv", "invoice", csv).unwrap();
        assert_eq!(payload["kind"], "invoice");
        assert_eq!(payload["extraction_status"], "parsed_csv");
        assert_eq!(payload["custom_table"]["amount_column_index"], 2);
        assert_eq!(
            payload["custom_table"]["rows"][0][1],
            "Supply, install & test"
        );
    }

    #[test]
    fn extract_deterministic_payload_stages_pdf_for_extractor() {
        let payload = extract_deterministic_payload("villa.pdf", "quote", b"%PDF-1.7").unwrap();
        assert_eq!(payload["kind"], "quote");
        assert_eq!(payload["extraction_status"], "awaiting_extractor");
        assert_eq!(payload["byte_length"], 8);
    }
}
