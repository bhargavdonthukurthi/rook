use axum::{
    Json,
    body::Body,
    extract::{Multipart, Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use libsql::Value as LibsqlValue;
use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};
use sha2::{Digest, Sha256};

use crate::{
    auth::OrgContext,
    db::{row::row_to_json, uow::UnitOfWork},
    error::AppError,
    state::AppState,
    storage::object_key,
};

const MAX_BODY_HTML_BYTES: usize = 64 * 1024;

#[derive(Deserialize)]
pub struct DraftInput {
    title: String,
    document: JsonValue,
    revision: Option<i64>,
}

#[derive(Deserialize, Default)]
pub struct DraftListQuery {
    archived: Option<bool>,
    limit: Option<i64>,
    offset: Option<i64>,
    q: Option<String>,
}

fn draft_data(input: &DraftInput) -> Result<String, AppError> {
    if input.title.chars().count() > 200 || !input.document.is_object() {
        return Err(AppError::UnprocessableEntity(
            "Invalid document draft".into(),
        ));
    }
    let data = serde_json::to_string(&input.document)
        .map_err(|_| AppError::BadRequest("Invalid draft".into()))?;
    if data.len() > 1024 * 1024 {
        return Err(AppError::PayloadTooLarge(
            "Document draft is larger than 1 MB".into(),
        ));
    }
    Ok(data)
}

fn draft_hash(title: &str, data: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(title.as_bytes());
    hasher.update([0]);
    hasher.update(data.as_bytes());
    format!("{:x}", hasher.finalize())
}

#[cfg(test)]
mod draft_tests {
    use super::*;

    #[test]
    fn validates_draft_content_and_size() {
        let draft = DraftInput {
            title: "Offer".into(),
            document: json!({"body": "Hello"}),
            revision: None,
        };
        assert!(draft_data(&draft).is_ok());
        let invalid = DraftInput {
            document: json!([]),
            ..draft
        };
        assert!(draft_data(&invalid).is_err());
        let oversized = DraftInput {
            title: "Offer".into(),
            document: json!({"body": "x".repeat(1024 * 1024)}),
            revision: None,
        };
        assert!(draft_data(&oversized).is_err());
    }
}

pub async fn list_drafts(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<DraftListQuery>,
) -> Result<Json<Vec<JsonValue>>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_read() {
        return Err(AppError::Forbidden);
    }
    ctx.require_module(&conn, "letters").await?;
    let search = query.q.unwrap_or_default().trim().replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
    let mut rows = conn.query("SELECT id, title, revision, created_by, updated_at FROM letter_drafts WHERE org_id = ? AND finalized_letter_id IS NULL AND (archived_at IS NOT NULL) = ? AND (created_by = ? OR ? = 1) AND title LIKE ? ESCAPE '\\' ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?", (ctx.org_id, i64::from(query.archived.unwrap_or(false)), ctx.user_id, i64::from(ctx.can_manage()), format!("%{search}%"), query.limit.unwrap_or(100).clamp(1, 101), query.offset.unwrap_or(0).max(0))).await?;
    let mut result = Vec::new();
    while let Some(row) = rows.next().await? {
        result.push(row_to_json(&row)?);
    }
    Ok(Json(result))
}

pub async fn create_draft(
    State(state): State<AppState>,
    ctx: OrgContext,
    headers: HeaderMap,
    Json(input): Json<DraftInput>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_edit() {
        return Err(AppError::Forbidden);
    }
    ctx.require_module(&conn, "letters").await?;
    let data = draft_data(&input)?;
    let request_key = headers.get("idempotency-key").map(|value| value.to_str().map(str::trim).map_err(|_| AppError::BadRequest("Invalid request key".into()))).transpose()?;
    if request_key.is_some_and(|key| key.is_empty() || key.len() > 200) { return Err(AppError::BadRequest("Invalid request key".into())); }
    if let Some(key) = request_key {
        let title = input.title.trim().to_owned();
        let hash = draft_hash(&title, &data);
        conn.execute("INSERT OR IGNORE INTO letter_drafts(org_id, title, document_json, created_by, request_key, request_hash) VALUES (?, ?, ?, ?, ?, ?)", (ctx.org_id, title, data, ctx.user_id, key.to_owned(), hash.clone())).await?;
        let mut rows = conn.query("SELECT id, revision, request_hash, archived_at, finalized_letter_id FROM letter_drafts WHERE org_id = ? AND created_by = ? AND request_key = ?", (ctx.org_id, ctx.user_id, key.to_owned())).await?;
        let row = rows.next().await?.ok_or_else(|| AppError::Internal("Draft was not created".into()))?;
        let id: i64 = row.get(0)?;
        let revision: i64 = row.get(1)?;
        let stored_hash: Option<String> = row.get(2)?;
        let archived: Option<String> = row.get(3)?;
        let finalized: Option<i64> = row.get(4)?;
        while rows.next().await?.is_some() {}
        if stored_hash.as_deref() != Some(hash.as_str()) || archived.is_some() || finalized.is_some() {
            return Err(AppError::Conflict("The earlier draft changed or is unavailable. Save a new draft to keep these edits.".into()));
        }
        return Ok(Json(json!({"id": id, "revision": revision})));
    }
    let mut rows = conn.query("INSERT INTO letter_drafts(org_id, title, document_json, created_by) VALUES (?, ?, ?, ?) RETURNING id, revision", (ctx.org_id, input.title.trim().to_owned(), data, ctx.user_id)).await?;
    let row = rows
        .next()
        .await?
        .ok_or_else(|| AppError::Internal("Draft was not created".into()))?;
    let result = row_to_json(&row)?;
    while rows.next().await?.is_some() {}
    Ok(Json(result))
}

pub async fn get_draft(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, id)): Path<(i64, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_read() {
        return Err(AppError::Forbidden);
    }
    ctx.require_module(&conn, "letters").await?;
    let mut rows = conn.query("SELECT id, title, document_json, revision, created_by, updated_at FROM letter_drafts WHERE org_id = ? AND id = ? AND finalized_letter_id IS NULL AND archived_at IS NULL AND (created_by = ? OR ? = 1)", (ctx.org_id, id, ctx.user_id, i64::from(ctx.can_manage()))).await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let result = row_to_json(&row)?;
    while rows.next().await?.is_some() {}
    Ok(Json(result))
}

pub async fn update_draft(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, id)): Path<(i64, i64)>,
    Json(input): Json<DraftInput>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_edit() {
        return Err(AppError::Forbidden);
    }
    ctx.require_module(&conn, "letters").await?;
    let data = draft_data(&input)?;
    let hash = draft_hash(input.title.trim(), &data);
    let revision = input
        .revision
        .ok_or_else(|| AppError::UnprocessableEntity("Draft revision is required".into()))?;
    let args = vec![LibsqlValue::Text(input.title.trim().to_owned()), LibsqlValue::Text(data), LibsqlValue::Text(hash), LibsqlValue::Integer(ctx.org_id), LibsqlValue::Integer(id), LibsqlValue::Integer(revision), LibsqlValue::Integer(ctx.user_id), LibsqlValue::Integer(i64::from(ctx.can_manage()))];
    let changed = conn.execute("UPDATE letter_drafts SET title = ?, document_json = ?, request_hash = ?, revision = revision + 1, updated_at = datetime('now') WHERE org_id = ? AND id = ? AND revision = ? AND finalized_letter_id IS NULL AND archived_at IS NULL AND (created_by = ? OR ? = 1)", args).await?;
    if changed == 0 {
        return Err(AppError::Conflict("Draft changed or is unavailable".into()));
    }
    Ok(Json(json!({ "id": id, "revision": revision + 1 })))
}

#[derive(Deserialize)]
pub struct CompleteDraftInput {
    letter_id: i64,
    revision: i64,
}

pub async fn complete_draft(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, id)): Path<(i64, i64)>,
    Json(input): Json<CompleteDraftInput>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_edit() {
        return Err(AppError::Forbidden);
    }
    ctx.require_module(&conn, "letters").await?;
    let values = vec![
        input.letter_id,
        ctx.org_id,
        id,
        input.revision,
        input.letter_id,
        ctx.user_id,
        i64::from(ctx.can_manage()),
        input.letter_id,
        ctx.org_id,
        ctx.user_id,
        i64::from(ctx.can_manage()),
    ]
    .into_iter()
    .map(LibsqlValue::Integer)
    .collect::<Vec<_>>();
    let changed = conn.execute("UPDATE letter_drafts SET finalized_letter_id = ? WHERE org_id = ? AND id = ? AND revision = ? AND archived_at IS NULL AND (finalized_letter_id IS NULL OR finalized_letter_id = ?) AND (created_by = ? OR ? = 1) AND EXISTS (SELECT 1 FROM letters WHERE letters.id = ? AND letters.org_id = ? AND (letters.created_by_user_id = ? OR ? = 1))", values).await?;
    if changed == 0 {
        return Err(AppError::Conflict("Draft changed or is unavailable".into()));
    }
    Ok(Json(json!({ "id": id, "letter_id": input.letter_id })))
}

async fn set_draft_archived(
    state: AppState,
    ctx: OrgContext,
    id: i64,
    archived: bool,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_manage() {
        return Err(AppError::Forbidden);
    }
    ctx.require_module(&conn, "letters").await?;
    let sql = if archived {
        "UPDATE letter_drafts SET archived_at = datetime('now') WHERE org_id = ? AND id = ? AND archived_at IS NULL AND finalized_letter_id IS NULL"
    } else {
        "UPDATE letter_drafts SET archived_at = NULL WHERE org_id = ? AND id = ? AND archived_at IS NOT NULL AND finalized_letter_id IS NULL"
    };
    if conn.execute(sql, (ctx.org_id, id)).await? == 0 {
        return Err(AppError::ResourceNotFound);
    }
    Ok(Json(json!({"id": id, "archived": archived})))
}
pub async fn archive_draft(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, id)): Path<(i64, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    set_draft_archived(state, ctx, id, true).await
}
pub async fn restore_draft(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, id)): Path<(i64, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    set_draft_archived(state, ctx, id, false).await
}
pub async fn delete_draft(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, id)): Path<(i64, i64)>,
) -> Result<StatusCode, AppError> {
    let conn = state.conn()?;
    if !ctx.can_manage() {
        return Err(AppError::Forbidden);
    }
    ctx.require_module(&conn, "letters").await?;
    let changed = conn.execute("DELETE FROM letter_drafts WHERE org_id = ? AND id = ? AND archived_at IS NOT NULL AND finalized_letter_id IS NULL", (ctx.org_id, id)).await?;
    if changed == 0 {
        return Err(AppError::BadRequest(
            "Archive this draft before deleting it, or check that it exists.".into(),
        ));
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct LetterPayload {
    pub employee_id: Option<i64>,
    pub client_id: Option<i64>,
    #[serde(default)]
    pub candidate_name: String,
    pub letter_type: String,
    pub issue_date: String,
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub signatory_name: String,
    #[serde(default)]
    pub signatory_title: String,
    #[serde(default)]
    pub details: String,
    #[serde(default)]
    pub meta_json: Option<JsonValue>,
    #[serde(default)]
    pub body_html: Option<String>,
    #[serde(default)]
    pub template_id: Option<String>,
    #[serde(default)]
    pub template_version: Option<i64>,
    #[serde(default)]
    pub template_name: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct LetterListQuery {
    pub employee_id: Option<i64>,
    pub client_id: Option<i64>,
    pub letter_type: Option<String>,
    pub q: Option<String>,
    pub archived: Option<bool>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

fn validate_letter_payload(payload: &LetterPayload) -> Result<(), AppError> {
    if payload.employee_id.is_some() && payload.client_id.is_some() {
        return Err(AppError::UnprocessableEntity(
            "A letter can belong to an employee or a customer, not both".to_string(),
        ));
    }
    if let Some(ref html) = payload.body_html
        && html.len() > MAX_BODY_HTML_BYTES
    {
        return Err(AppError::UnprocessableEntity(
            "body_html must be at most 64 KB".to_string(),
        ));
    }
    Ok(())
}

async fn find_letter_request(
    conn: &libsql::Connection,
    ctx: &OrgContext,
    key: &str,
    hash: &str,
) -> Result<Option<JsonValue>, AppError> {
    let mut rows = conn.query("SELECT request_hash AS saved_request_hash, * FROM letters WHERE org_id = ? AND created_by_user_id = ? AND request_key = ?", (ctx.org_id, ctx.user_id, key.to_owned())).await?;
    let found = if let Some(row) = rows.next().await? {
        let saved_hash: Option<String> = row.get(0)?;
        if saved_hash.as_deref() != Some(hash) {
            return Err(AppError::Conflict(
                "This request key was used for a different document".into(),
            ));
        }
        let mut result = row_to_json(&row)?;
        if let Some(object) = result.as_object_mut() {
            object.remove("saved_request_hash");
            object.remove("request_key");
            object.remove("request_hash");
        }
        Some(result)
    } else {
        None
    };
    while rows.next().await?.is_some() {}
    Ok(found)
}

pub async fn list_letters(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<LetterListQuery>,
) -> Result<Json<Vec<JsonValue>>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_read() {
        return Err(AppError::Forbidden);
    }
    ctx.require_module(&conn, "letters").await?;

    let mut clauses = vec!["org_id = ?".to_string()];
    let mut args = vec![LibsqlValue::Integer(ctx.org_id)];

    if let Some(archived) = query.archived {
        clauses.push(
            if archived {
                "archived_at IS NOT NULL"
            } else {
                "archived_at IS NULL"
            }
            .to_string(),
        );
    }

    if let Some(emp_id) = query.employee_id {
        clauses.push("employee_id = ?".to_string());
        args.push(LibsqlValue::Integer(emp_id));
    }
    if let Some(cid) = query.client_id {
        clauses.push("client_id = ?".to_string());
        args.push(LibsqlValue::Integer(cid));
    }
    if let Some(ref lt) = query.letter_type {
        let trimmed = lt.trim();
        if !trimmed.is_empty() {
            clauses.push("letter_type = ?".to_string());
            args.push(LibsqlValue::Text(trimmed.to_string()));
        }
    }
    if let Some(ref search) = query.q {
        let trimmed = search.trim();
        if !trimmed.is_empty() {
            let pattern = format!(
                "%{}%",
                trimmed
                    .replace('\\', "\\\\")
                    .replace('%', "\\%")
                    .replace('_', "\\_")
            );
            clauses.push(
                "(subject LIKE ? ESCAPE '\\' OR candidate_name LIKE ? ESCAPE '\\')".to_string(),
            );
            args.push(LibsqlValue::Text(pattern.clone()));
            args.push(LibsqlValue::Text(pattern));
        }
    }

    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    let offset = query.offset.unwrap_or(0).max(0);
    args.push(LibsqlValue::Integer(limit));
    args.push(LibsqlValue::Integer(offset));

    let sql = format!(
        r#"SELECT id, org_id, employee_id, client_id, candidate_name, letter_type, issue_date,
                  subject, signatory_name, signatory_title, details, meta_json, storage_key,
                  (length(COALESCE(body_html, '')) > 0) AS has_body,
                  template_id, template_version, template_name, created_by_user_id, created_at, updated_at, archived_at
           FROM letters WHERE {} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?"#,
        clauses.join(" AND ")
    );
    let mut rows = conn.query(&sql, args).await?;

    let mut letters = Vec::new();
    while let Some(r) = rows.next().await? {
        let mut obj = row_to_json(&r)?;
        if let Some(map) = obj.as_object_mut() {
            let hb = map
                .get("has_body")
                .and_then(|v| v.as_i64())
                .map(|n| n != 0)
                .unwrap_or(false);
            map.insert("has_body".to_string(), json!(hb));
        }
        letters.push(obj);
    }

    Ok(Json(letters))
}

pub async fn create_letter_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_edit() {
        return Err(AppError::Forbidden);
    }
    ctx.require_module(&conn, "letters").await?;

    let mut metadata_str: Option<String> = None;
    let mut file_data: Option<Vec<u8>> = None;
    let mut content_type = "application/pdf".to_string();

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?
    {
        let name = field.name().unwrap_or("").to_string();
        if name == "metadata" {
            let text = field
                .text()
                .await
                .map_err(|e| AppError::BadRequest(e.to_string()))?;
            metadata_str = Some(text);
        } else if name == "file" || field.file_name().is_some() {
            if let Some(ct) = field.content_type() {
                content_type = ct.to_string();
            }
            let bytes = field
                .bytes()
                .await
                .map_err(|e| AppError::BadRequest(e.to_string()))?;
            if !bytes.is_empty() {
                file_data = Some(bytes.to_vec());
            }
        }
    }

    let meta_raw = metadata_str
        .ok_or_else(|| AppError::UnprocessableEntity("Missing metadata field".to_string()))?;
    let payload: LetterPayload = serde_json::from_str(&meta_raw)
        .map_err(|_| AppError::UnprocessableEntity("Invalid letter metadata".to_string()))?;
    validate_letter_payload(&payload)?;
    let request_key = headers
        .get("idempotency-key")
        .map(|value| {
            value
                .to_str()
                .map(str::trim)
                .map_err(|_| AppError::BadRequest("Invalid request key".into()))
        })
        .transpose()?;
    if request_key.is_some_and(|key| key.is_empty() || key.len() > 200) {
        return Err(AppError::BadRequest("Invalid request key".into()));
    }
    let content = match file_data {
        Some(c) if !c.is_empty() => c,
        _ => {
            return Err(AppError::UnprocessableEntity(
                "Letter PDF is empty".to_string(),
            ));
        }
    };
    let mut hasher = Sha256::new();
    hasher.update(meta_raw.as_bytes());
    hasher.update(&content);
    let request_hash = format!("{:x}", hasher.finalize());
    if let Some(request_key) = request_key
        && let Some(existing) = find_letter_request(&conn, &ctx, request_key, &request_hash).await?
    {
        return Ok(Json(existing));
    }
    if payload
        .meta_json
        .as_ref()
        .and_then(|meta| meta.pointer("/composer/template_snapshot"))
        .is_some()
        && !state.storage.configured()
    {
        return Err(AppError::ServiceUnavailable(
            "Document storage is unavailable. Your draft can still be saved.".into(),
        ));
    }

    let key = if state.storage.configured() {
        let candidate_part = if payload.candidate_name.is_empty() {
            "unassigned"
        } else {
            &payload.candidate_name
        };
        let k = object_key(
            ctx.org_id,
            "letters",
            &format!("{}_{}", payload.letter_type, candidate_part),
            "pdf",
        );
        state
            .storage
            .upload(&k, content.clone(), &content_type)
            .await?;
        Some(k)
    } else {
        None
    };

    let meta_json_str = payload
        .meta_json
        .as_ref()
        .map(|m| serde_json::to_string(m).unwrap_or_else(|_| "{}".to_string()))
        .unwrap_or_else(|| "{}".to_string());

    let body_html_str = payload.body_html.clone().unwrap_or_default();
    let template_id_val = payload
        .template_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| LibsqlValue::Text(s.to_string()))
        .unwrap_or(LibsqlValue::Null);
    let template_name_val = payload
        .template_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| LibsqlValue::Text(s.to_string()))
        .unwrap_or(LibsqlValue::Null);

    let mut uow = UnitOfWork::new(&conn, ctx.org_id);
    uow.add(
        r#"INSERT INTO letters (
            org_id, employee_id, client_id, candidate_name, letter_type, issue_date, subject,
            signatory_name, signatory_title, details, meta_json, body_html,
            template_id, template_version, template_name, storage_key, created_by_user_id, request_key, request_hash
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"#,
        vec![
            LibsqlValue::Integer(ctx.org_id),
            payload
                .employee_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            payload
                .client_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(payload.candidate_name.clone()),
            LibsqlValue::Text(payload.letter_type.clone()),
            LibsqlValue::Text(payload.issue_date.clone()),
            LibsqlValue::Text(payload.subject.clone()),
            LibsqlValue::Text(payload.signatory_name.clone()),
            LibsqlValue::Text(payload.signatory_title.clone()),
            LibsqlValue::Text(payload.details.clone()),
            LibsqlValue::Text(meta_json_str),
            LibsqlValue::Text(body_html_str),
            template_id_val,
            payload
                .template_version
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            template_name_val,
            key.as_ref()
                .map(|k| LibsqlValue::Text(k.clone()))
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(ctx.user_id),
            request_key.map(|key| LibsqlValue::Text(key.to_owned())).unwrap_or(LibsqlValue::Null),
            request_key.map(|_| LibsqlValue::Text(request_hash.clone())).unwrap_or(LibsqlValue::Null),
        ],
    );

    uow.event(
        "letter.created",
        "letters",
        0,
        json!({ "letter_type": payload.letter_type }),
    );

    let letter_id = match uow.commit().await {
        Ok(id) => id,
        Err(error) => {
            if let Some(uploaded_key) = key.as_ref()
                && state.storage.delete(uploaded_key).await.is_err()
            {
                tracing::warn!("Could not remove a PDF after its document failed to save");
            }
            if let Some(request_key) = request_key
                && let Some(existing) =
                    find_letter_request(&conn, &ctx, request_key, &request_hash).await?
            {
                return Ok(Json(existing));
            }
            return Err(error);
        }
    };

    // If employee_id is set, also create an attachment record
    if let Some(emp_id) = payload.employee_id {
        let filename = format!("{}.pdf", payload.letter_type);
        let _ = conn
            .execute(
                r#"INSERT INTO attachments (
                org_id, entity_type, entity_id, filename, content_type, size_bytes, storage_key
            ) VALUES (?, 'employee', ?, ?, ?, ?, ?)"#,
                [
                    LibsqlValue::Integer(ctx.org_id),
                    LibsqlValue::Integer(emp_id),
                    LibsqlValue::Text(filename),
                    LibsqlValue::Text("application/pdf".to_string()),
                    LibsqlValue::Integer(content.len() as i64),
                    key.as_ref()
                        .map(|k| LibsqlValue::Text(k.clone()))
                        .unwrap_or(LibsqlValue::Null),
                ],
            )
            .await;
    }

    let mut rows = conn
        .query(
            "SELECT * FROM letters WHERE id = ? AND org_id = ?",
            [
                LibsqlValue::Integer(letter_id),
                LibsqlValue::Integer(ctx.org_id),
            ],
        )
        .await?;

    let letter = if let Some(r) = rows.next().await? {
        row_to_json(&r)?
    } else {
        return Err(AppError::ResourceNotFound);
    };

    Ok(Json(letter))
}

pub async fn get_letter_pdf(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, letter_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    if !ctx.can_read() {
        return Err(AppError::Forbidden);
    }
    ctx.require_module(&conn, "letters").await?;

    let mut rows = conn
        .query(
            "SELECT storage_key FROM letters WHERE id = ? AND org_id = ?",
            [
                LibsqlValue::Integer(letter_id),
                LibsqlValue::Integer(ctx.org_id),
            ],
        )
        .await?;

    let storage_key = if let Some(r) = rows.next().await? {
        r.get_value(0)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default()
    } else {
        return Err(AppError::ResourceNotFound);
    };

    if storage_key.is_empty() {
        return Err(AppError::CustomNotFound("Letter PDF not found".to_string()));
    }

    let (bytes, content_type) = state.storage.download(&storage_key).await?;

    let filename = format!("letter_{}.pdf", letter_id);

    let response = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_str(&format!("attachment; filename=\"{}\"", filename))
                .unwrap_or_else(|_| HeaderValue::from_static("attachment")),
        )
        .body(Body::from(bytes))
        .map_err(|e| AppError::Internal(e.to_string()))?;

    Ok(response)
}

pub async fn get_letter(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, letter_id)): Path<(i64, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_read() {
        return Err(AppError::Forbidden);
    }
    ctx.require_module(&conn, "letters").await?;

    let mut rows = conn
        .query(
            "SELECT * FROM letters WHERE id = ? AND org_id = ?",
            [
                LibsqlValue::Integer(letter_id),
                LibsqlValue::Integer(ctx.org_id),
            ],
        )
        .await?;

    if let Some(r) = rows.next().await? {
        let letter = row_to_json(&r)?;
        Ok(Json(letter))
    } else {
        Err(AppError::ResourceNotFound)
    }
}

pub async fn update_letter(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, letter_id)): Path<(i64, i64)>,
    mut multipart: Multipart,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_manage() {
        return Err(AppError::Forbidden);
    }
    ctx.require_module(&conn, "letters").await?;

    let mut rows = conn
        .query(
            "SELECT storage_key, archived_at, meta_json FROM letters WHERE id = ? AND org_id = ?",
            [
                LibsqlValue::Integer(letter_id),
                LibsqlValue::Integer(ctx.org_id),
            ],
        )
        .await?;

    let old_storage_key = if let Some(r) = rows.next().await? {
        if r.get::<Option<String>>(1)?.is_some() {
            return Err(AppError::Conflict(
                "Restore this letter before editing it.".into(),
            ));
        }
        let meta: Option<String> = r.get(2)?;
        if meta
            .as_deref()
            .and_then(|text| serde_json::from_str::<JsonValue>(text).ok())
            .and_then(|value| value.pointer("/composer/template_snapshot").cloned())
            .is_some()
        {
            return Err(AppError::Conflict(
                "This document is finalized. Save a new copy to make changes.".into(),
            ));
        }
        r.get_value(0)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default()
    } else {
        return Err(AppError::ResourceNotFound);
    };

    let mut metadata_str: Option<String> = None;
    let mut file_data: Option<Vec<u8>> = None;
    let mut content_type = "application/pdf".to_string();

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?
    {
        let name = field.name().unwrap_or("").to_string();
        if name == "metadata" {
            let text = field
                .text()
                .await
                .map_err(|e| AppError::BadRequest(e.to_string()))?;
            metadata_str = Some(text);
        } else if name == "file" || field.file_name().is_some() {
            if let Some(ct) = field.content_type() {
                content_type = ct.to_string();
            }
            let bytes = field
                .bytes()
                .await
                .map_err(|e| AppError::BadRequest(e.to_string()))?;
            if !bytes.is_empty() {
                file_data = Some(bytes.to_vec());
            }
        }
    }

    let meta_raw = metadata_str
        .ok_or_else(|| AppError::UnprocessableEntity("Missing metadata field".to_string()))?;
    let payload: LetterPayload = serde_json::from_str(&meta_raw)
        .map_err(|_| AppError::UnprocessableEntity("Invalid letter metadata".to_string()))?;
    validate_letter_payload(&payload)?;

    let mut new_key: Option<String> = None;
    if let Some(content) = file_data {
        if content.is_empty() {
            return Err(AppError::UnprocessableEntity(
                "Letter PDF is empty".to_string(),
            ));
        }
        if state.storage.configured() {
            let candidate_part = if payload.candidate_name.is_empty() {
                "unassigned"
            } else {
                &payload.candidate_name
            };
            let k = object_key(
                ctx.org_id,
                "letters",
                &format!("{}_{}", payload.letter_type, candidate_part),
                "pdf",
            );
            state.storage.upload(&k, content, &content_type).await?;
            new_key = Some(k);
        }
    }

    let meta_json_str = payload
        .meta_json
        .as_ref()
        .map(|m| serde_json::to_string(m).unwrap_or_else(|_| "{}".to_string()))
        .unwrap_or_else(|| "{}".to_string());

    let mut uow = UnitOfWork::new(&conn, ctx.org_id);
    let key_val = if let Some(ref k) = new_key {
        LibsqlValue::Text(k.clone())
    } else if !old_storage_key.is_empty() {
        LibsqlValue::Text(old_storage_key.clone())
    } else {
        LibsqlValue::Null
    };

    let body_html_str = payload.body_html.clone().unwrap_or_default();
    let template_id_val = payload
        .template_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| LibsqlValue::Text(s.to_string()))
        .unwrap_or(LibsqlValue::Null);
    let template_name_val = payload
        .template_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| LibsqlValue::Text(s.to_string()))
        .unwrap_or(LibsqlValue::Null);

    uow.add(
        r#"UPDATE letters SET
            employee_id = ?, client_id = ?, candidate_name = ?, letter_type = ?, issue_date = ?,
            subject = ?, signatory_name = ?, signatory_title = ?, details = ?,
            meta_json = ?, body_html = ?, template_id = ?, template_version = ?, template_name = ?,
            storage_key = ?, updated_at = datetime('now')
        WHERE id = ? AND org_id = ?"#,
        vec![
            payload
                .employee_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            payload
                .client_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(payload.candidate_name.clone()),
            LibsqlValue::Text(payload.letter_type.clone()),
            LibsqlValue::Text(payload.issue_date.clone()),
            LibsqlValue::Text(payload.subject.clone()),
            LibsqlValue::Text(payload.signatory_name.clone()),
            LibsqlValue::Text(payload.signatory_title.clone()),
            LibsqlValue::Text(payload.details.clone()),
            LibsqlValue::Text(meta_json_str),
            LibsqlValue::Text(body_html_str),
            template_id_val,
            payload
                .template_version
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            template_name_val,
            key_val,
            LibsqlValue::Integer(letter_id),
            LibsqlValue::Integer(ctx.org_id),
        ],
    );

    uow.event(
        "letter.updated",
        "letters",
        letter_id,
        json!({ "letter_type": payload.letter_type }),
    );

    uow.commit().await?;

    if let Some(ref nk) = new_key {
        if !old_storage_key.is_empty() && old_storage_key != *nk && state.storage.configured() {
            let mut att_rows = conn
                .query(
                    "SELECT 1 FROM attachments WHERE org_id = ? AND storage_key = ? LIMIT 1",
                    [
                        LibsqlValue::Integer(ctx.org_id),
                        LibsqlValue::Text(old_storage_key.clone()),
                    ],
                )
                .await?;
            if att_rows.next().await?.is_none() {
                let _ = state.storage.delete(&old_storage_key).await;
            }
        }
    }

    let mut rows = conn
        .query(
            "SELECT * FROM letters WHERE id = ? AND org_id = ?",
            [
                LibsqlValue::Integer(letter_id),
                LibsqlValue::Integer(ctx.org_id),
            ],
        )
        .await?;

    if let Some(r) = rows.next().await? {
        let letter = row_to_json(&r)?;
        Ok(Json(letter))
    } else {
        Err(AppError::ResourceNotFound)
    }
}

pub async fn delete_letter(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, letter_id)): Path<(i64, i64)>,
) -> Result<impl IntoResponse, AppError> {
    let conn = state.conn()?;
    if !ctx.can_manage() {
        return Err(AppError::Forbidden);
    }
    ctx.require_module(&conn, "letters").await?;

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut rows = tx
        .query(
            "SELECT storage_key, archived_at FROM letters WHERE id = ? AND org_id = ?",
            [
                LibsqlValue::Integer(letter_id),
                LibsqlValue::Integer(ctx.org_id),
            ],
        )
        .await?;

    let storage_key = if let Some(r) = rows.next().await? {
        if r.get::<Option<String>>(1)?.is_none() {
            return Err(AppError::BadRequest(
                "Archive this letter before deleting it.".into(),
            ));
        }
        r.get_value(0)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default()
    } else {
        return Err(AppError::ResourceNotFound);
    };

    drop(rows);
    if crate::db::references::has_references(&tx, ctx.org_id, letter_id, &["letter_id"], &[])
        .await?
    {
        return Err(AppError::Conflict(
            "This letter has linked records and must be retained.".into(),
        ));
    }
    let mut uow = UnitOfWork::new(&tx, ctx.org_id);
    uow.add(
        "DELETE FROM letters WHERE id = ? AND org_id = ?",
        vec![
            LibsqlValue::Integer(letter_id),
            LibsqlValue::Integer(ctx.org_id),
        ],
    );
    uow.event("letter.deleted", "letters", letter_id, json!({}));
    uow.commit_in_transaction().await?;
    tx.commit().await?;

    if !storage_key.is_empty() && state.storage.configured() {
        let _ = state.storage.delete(&storage_key).await;
    }

    Ok(StatusCode::NO_CONTENT)
}

async fn set_letter_archived(
    state: AppState,
    ctx: OrgContext,
    letter_id: i64,
    archived: bool,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_manage() {
        return Err(AppError::Forbidden);
    }
    ctx.require_module(&conn, "letters").await?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let changed = tx.execute(if archived { "UPDATE letters SET archived_at = datetime('now') WHERE org_id = ? AND id = ? AND archived_at IS NULL" } else { "UPDATE letters SET archived_at = NULL WHERE org_id = ? AND id = ? AND archived_at IS NOT NULL" }, [ctx.org_id, letter_id]).await?;
    if changed != 1 {
        return Err(AppError::Conflict(
            "Letter not found or already in the requested state.".into(),
        ));
    }
    crate::db::emit_event(
        &tx,
        ctx.org_id,
        if archived {
            "letter.archived"
        } else {
            "letter.restored"
        },
        "letters",
        letter_id,
        None,
        Some(ctx.user_id),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id": letter_id, "archived": archived})))
}

pub async fn archive_letter(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, letter_id)): Path<(i64, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    set_letter_archived(state, ctx, letter_id, true).await
}
pub async fn restore_letter(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, letter_id)): Path<(i64, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    set_letter_archived(state, ctx, letter_id, false).await
}
