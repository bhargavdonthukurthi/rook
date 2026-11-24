//! Saved letters: the Rust twin of `domain.list_letters / create_letter / update_letter / delete_letter` (+ the employee's copy of the
//! PDF, `domain.add_attachment`). Every query carries `org_id`. The letter's PDF object is NOT written or removed here: the Rust
//! service has no object-storage client (`TODO(storage)`), see `routes/letters.rs`.

use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Map, Value, json};

use crate::{
    db::{
        atomic::{AtomicBatch, EntityRef},
        rows::{int, opt_int, opt_text, query_rows, text, verify_child},
    },
    error::AppError,
    letter_payload::LetterPayload,
    org_context::OrgCtx,
    pyjson::dumps_compact,
};

/// The list leaves out the body (up to 64 KB a row): `has_body` says whether there is one.
pub const LETTER_LIST_COLUMNS: &str = "id, org_id, employee_id, client_id, candidate_name, letter_type, issue_date, subject, signatory_name, \
     signatory_title, details, meta_json, storage_key, created_by_user_id, created_at, updated_at, template_id, template_version, \
     template_name, (body_html <> '') AS has_body";

pub const LETTER_NOT_FOUND: &str = "Letter not found";

#[derive(Debug, Default, Clone)]
pub struct ListFilters {
    pub employee_id: Option<i64>,
    pub client_id: Option<i64>,
    pub letter_type: Option<String>,
    pub q: Option<String>,
    pub limit: Option<i64>,
    pub offset: i64,
}

/// `_letter_like`: lower-case, with `\`, `%` and `_` escaped (the query says `ESCAPE '\'`), wrapped in `%`.
pub fn like_pattern(value: &str) -> String {
    let escaped = value
        .to_lowercase()
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{}%", escaped)
}

/// The list SQL and its arguments. Newest first; every filter is optional and they combine with AND; `q` matches the subject or the
/// recipient's name, ignoring case. `offset` applies only together with `limit`, like Python.
pub fn list_query(org_id: i64, filters: &ListFilters) -> (String, Vec<LibsqlValue>) {
    let mut sql = format!(
        "SELECT {} FROM letters WHERE org_id = ?",
        LETTER_LIST_COLUMNS
    );
    let mut args: Vec<LibsqlValue> = vec![int(org_id)];
    if let Some(employee_id) = filters.employee_id {
        sql.push_str(" AND employee_id = ?");
        args.push(int(employee_id));
    }
    if let Some(client_id) = filters.client_id {
        sql.push_str(" AND client_id = ?");
        args.push(int(client_id));
    }
    if let Some(letter_type) = &filters.letter_type {
        if !letter_type.is_empty() {
            sql.push_str(" AND letter_type = ?");
            args.push(text(letter_type));
        }
    }
    if let Some(q) = &filters.q {
        let trimmed = q.trim();
        if !trimmed.is_empty() {
            let pattern = like_pattern(trimmed);
            sql.push_str(
                " AND (LOWER(subject) LIKE ? ESCAPE '\\' OR LOWER(candidate_name) LIKE ? ESCAPE '\\')",
            );
            args.push(text(&pattern));
            args.push(text(&pattern));
        }
    }
    sql.push_str(" ORDER BY created_at DESC, id DESC");
    if let Some(limit) = filters.limit {
        sql.push_str(" LIMIT ? OFFSET ?");
        args.push(int(limit));
        args.push(int(filters.offset));
    }
    (sql, args)
}

/// A bare list (no total): with `limit` set, a page shorter than `limit` is the last one.
pub async fn list_letters(
    db: &Connection,
    org_id: i64,
    filters: &ListFilters,
) -> Result<Vec<Value>, AppError> {
    let (sql, args) = list_query(org_id, filters);
    let rows = query_rows(db, &sql, args).await?;
    Ok(rows.into_iter().map(Value::Object).collect())
}

pub async fn get_letter(db: &Connection, org_id: i64, letter_id: i64) -> Result<Value, AppError> {
    Ok(Value::Object(
        verify_child(db, org_id, "letters", letter_id).await?,
    ))
}

/// `_letter_recipient`: the employee / customer must belong to this organization (404 otherwise); returns the name to store: the
/// typed one, or the record's own name when none was typed.
async fn letter_recipient(
    db: &Connection,
    org_id: i64,
    payload: &LetterPayload,
) -> Result<String, AppError> {
    let name = payload.candidate_name.clone();
    let record = if let Some(employee_id) = payload.employee_id {
        verify_child(db, org_id, "employees", employee_id).await?
    } else if let Some(client_id) = payload.client_id {
        verify_child(db, org_id, "clients", client_id).await?
    } else {
        return Ok(name);
    };
    if name.trim().is_empty() {
        Ok(record
            .get("name")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .to_string())
    } else {
        Ok(name)
    }
}

/// `_letter_event_payload`: the letter type, the template id only when there is one, plus `extra`.
pub fn letter_event_payload(payload: &LetterPayload, extra: Vec<(&str, Value)>) -> Value {
    let mut event = Map::new();
    event.insert("letter_type".to_string(), json!(payload.letter_type));
    for (key, value) in extra {
        event.insert(key.to_string(), value);
    }
    if let Some(template_id) = &payload.template_id {
        event.insert("template_id".to_string(), json!(template_id));
    }
    Value::Object(event)
}

pub async fn create_letter(
    db: &Connection,
    ctx: &OrgCtx,
    payload: &LetterPayload,
    storage_key: Option<&str>,
) -> Result<Value, AppError> {
    let org_id = ctx.org_id;
    let candidate_name = letter_recipient(db, org_id, payload).await?;
    let mut batch = AtomicBatch::new();
    batch.add(
        "INSERT INTO letters (org_id, employee_id, client_id, candidate_name, letter_type, issue_date, subject, \
         signatory_name, signatory_title, details, meta_json, body_html, template_id, template_version, template_name, \
         storage_key, created_by_user_id) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        vec![
            int(org_id),
            opt_int(payload.employee_id),
            opt_int(payload.client_id),
            text(&candidate_name),
            text(&payload.letter_type),
            text(&payload.issue_date),
            text(&payload.subject),
            text(&payload.signatory_name),
            text(&payload.signatory_title),
            text(&payload.details),
            text(&dumps_compact(&payload.meta_json)),
            text(&payload.body_html),
            opt_text(payload.template_id.as_deref()),
            opt_int(payload.template_version),
            opt_text(payload.template_name.as_deref()),
            opt_text(storage_key),
            int(ctx.actor.user_id),
        ],
    );
    batch.event(
        "letter.created",
        Some("letters"),
        EntityRef::InsertedBy(0),
        letter_event_payload(payload, Vec::new()),
        false,
    );
    let done = batch.commit(db, org_id, &ctx.actor).await?;
    let letter_id = match done.last_insert_ids.first() {
        Some(id) if *id > 0 => *id,
        _ => return Err(AppError::Internal("Insert did not return an id".to_string())),
    };
    get_letter(db, org_id, letter_id).await
}

/// Replaces everything a person can edit on a saved letter (last write wins; the table has no version counter). `storage_key` is the
/// re-generated PDF's key, or `None` to keep the current one.
pub async fn update_letter(
    db: &Connection,
    ctx: &OrgCtx,
    letter_id: i64,
    payload: &LetterPayload,
    storage_key: Option<&str>,
) -> Result<Value, AppError> {
    let org_id = ctx.org_id;
    verify_child(db, org_id, "letters", letter_id).await?;
    let candidate_name = letter_recipient(db, org_id, payload).await?;
    let mut batch = AtomicBatch::new();
    batch.add_required(
        "UPDATE letters SET employee_id = ?, client_id = ?, candidate_name = ?, letter_type = ?, issue_date = ?, subject = ?, \
         signatory_name = ?, signatory_title = ?, details = ?, meta_json = ?, body_html = ?, template_id = ?, template_version = ?, \
         template_name = ?, storage_key = COALESCE(?, storage_key), updated_at = datetime('now') WHERE id = ? AND org_id = ?",
        vec![
            opt_int(payload.employee_id),
            opt_int(payload.client_id),
            text(&candidate_name),
            text(&payload.letter_type),
            text(&payload.issue_date),
            text(&payload.subject),
            text(&payload.signatory_name),
            text(&payload.signatory_title),
            text(&payload.details),
            text(&dumps_compact(&payload.meta_json)),
            text(&payload.body_html),
            opt_text(payload.template_id.as_deref()),
            opt_int(payload.template_version),
            opt_text(payload.template_name.as_deref()),
            opt_text(storage_key),
            int(letter_id),
            int(org_id),
        ],
    );
    // Guarded: a letter deleted since the check above leaves no event behind.
    batch.event(
        "letter.updated",
        Some("letters"),
        EntityRef::Fixed(letter_id),
        letter_event_payload(payload, vec![("pdf_replaced", json!(storage_key.is_some()))]),
        true,
    );
    let done = batch.commit(db, org_id, &ctx.actor).await?;
    if done.aborted_at.is_some() {
        return Err(AppError::not_found(LETTER_NOT_FOUND));
    }
    get_letter(db, org_id, letter_id).await
}

/// Deletes the row and returns it so the caller can remove the stored PDF (not possible from Rust yet: `TODO(storage)`).
pub async fn delete_letter(
    db: &Connection,
    ctx: &OrgCtx,
    letter_id: i64,
) -> Result<Map<String, Value>, AppError> {
    let org_id = ctx.org_id;
    let letter = verify_child(db, org_id, "letters", letter_id).await?;
    let mut batch = AtomicBatch::new();
    batch.add(
        "DELETE FROM letters WHERE id=? AND org_id=?",
        vec![int(letter_id), int(org_id)],
    );
    batch.event(
        "letter.deleted",
        Some("letters"),
        EntityRef::Fixed(letter_id),
        json!({}),
        false,
    );
    batch.commit(db, org_id, &ctx.actor).await?;
    Ok(letter)
}

/// The employee's own copy of a saved letter's PDF (`domain.add_attachment` for an employee, with the bytes kept in the row because
/// no object storage is configured). The `employee_documents` row is best effort, as in Python.
pub async fn add_employee_attachment(
    db: &Connection,
    ctx: &OrgCtx,
    employee_id: i64,
    filename: &str,
    mime_type: &str,
    content: Vec<u8>,
) -> Result<(), AppError> {
    let org_id = ctx.org_id;
    let size_bytes = content.len() as i64;
    let mut batch = AtomicBatch::new();
    batch.add(
        "INSERT INTO attachments (org_id, owner_type, owner_id, filename, mime_type, size_bytes, bytes, storage_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        vec![
            int(org_id),
            text("employee"),
            int(employee_id),
            text(filename),
            text(mime_type),
            int(size_bytes),
            LibsqlValue::Blob(content),
            LibsqlValue::Null,
        ],
    );
    batch.event(
        "attachment.created",
        Some("attachments"),
        EntityRef::InsertedBy(0),
        json!({"owner_type": "employee", "owner_id": employee_id, "size_bytes": size_bytes}),
        false,
    );
    let done = batch.commit(db, org_id, &ctx.actor).await?;
    let attachment_id = done.last_insert_ids.first().copied().unwrap_or(0);
    let meta = json!({
        "source": "attachment",
        "filename": filename,
        "mime_type": mime_type,
        "size_bytes": size_bytes,
    });
    let file_url = format!(
        "/api/v1/organizations/{}/attachments/{}/content",
        org_id, attachment_id
    );
    let title = if filename.is_empty() { "Attachment" } else { filename };
    let _ = db
        .execute(
            "INSERT INTO employee_documents (org_id, employee_id, document_type, title, document_number_masked, \
             status, file_url, attachment_id, notes, meta_json, created_at, updated_at) \
             VALUES (?, ?, 'ATTACHMENT', ?, '', 'VERIFIED', ?, ?, ?, ?, datetime('now'), datetime('now'))",
            vec![
                int(org_id),
                int(employee_id),
                text(title),
                text(&file_url),
                int(attachment_id),
                text(&format!("Attachment ({} bytes)", size_bytes)),
                text(&dumps_compact(&meta)),
            ],
        )
        .await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload(letter_type: &str, template_id: Option<&str>) -> LetterPayload {
        crate::letter_payload::parse_letter_metadata(
            &json!({
                "letter_type": letter_type, "issue_date": "2026-01-01", "candidate_name": "A",
                "template_id": template_id,
            })
            .to_string(),
        )
        .unwrap()
    }

    #[test]
    fn the_like_pattern_is_lower_cased_and_escapes_wildcards() {
        assert_eq!(like_pattern("Formal Warn"), "%formal warn%");
        assert_eq!(like_pattern("100%"), "%100\\%%");
        assert_eq!(like_pattern("snake_case"), "%snake\\_case%");
        assert_eq!(like_pattern("a\\b"), "%a\\\\b%");
    }

    #[test]
    fn the_list_query_is_org_scoped_newest_first_without_the_body() {
        let (sql, args) = list_query(7, &ListFilters::default());
        assert!(sql.starts_with("SELECT id, org_id, employee_id, client_id, candidate_name"));
        assert!(sql.contains("(body_html <> '') AS has_body"));
        assert!(!sql.contains("body_html,"));
        assert!(sql.contains("WHERE org_id = ?"));
        assert!(sql.ends_with("ORDER BY created_at DESC, id DESC"));
        assert_eq!(args.len(), 1);
    }

    #[test]
    fn every_filter_adds_one_and_clause_and_its_arguments() {
        let filters = ListFilters {
            employee_id: Some(1),
            client_id: Some(2),
            letter_type: Some("offer".to_string()),
            q: Some("  Asha ".to_string()),
            limit: Some(20),
            offset: 40,
        };
        let (sql, args) = list_query(7, &filters);
        assert!(sql.contains(" AND employee_id = ?"));
        assert!(sql.contains(" AND client_id = ?"));
        assert!(sql.contains(" AND letter_type = ?"));
        assert!(sql.contains("LOWER(subject) LIKE ? ESCAPE '\\' OR LOWER(candidate_name) LIKE ? ESCAPE '\\'"));
        assert!(sql.ends_with("LIMIT ? OFFSET ?"));
        // org + employee + client + type + two like patterns + limit + offset
        assert_eq!(args.len(), 8);
        assert_eq!(sql.matches('?').count(), 8);
    }

    #[test]
    fn blank_filters_are_ignored_and_offset_needs_a_limit() {
        let filters = ListFilters {
            letter_type: Some(String::new()),
            q: Some("   ".to_string()),
            offset: 30,
            ..ListFilters::default()
        };
        let (sql, args) = list_query(7, &filters);
        assert!(!sql.contains("letter_type = ?"));
        assert!(!sql.contains("LIKE"));
        assert!(!sql.contains("OFFSET"));
        assert_eq!(args.len(), 1);
    }

    #[test]
    fn the_create_event_names_the_template_only_when_there_is_one() {
        assert_eq!(
            letter_event_payload(&payload("offer", None), Vec::new()),
            json!({"letter_type": "offer"})
        );
        assert_eq!(
            letter_event_payload(&payload("experience", Some("tpl-1")), Vec::new()),
            json!({"letter_type": "experience", "template_id": "tpl-1"})
        );
    }

    #[test]
    fn the_update_event_says_whether_the_pdf_was_replaced() {
        assert_eq!(
            letter_event_payload(
                &payload("warning", Some("tpl-2")),
                vec![("pdf_replaced", json!(false))]
            ),
            json!({"letter_type": "warning", "pdf_replaced": false, "template_id": "tpl-2"})
        );
    }
}
