use axum::{
    Json,
    body::Body,
    extract::{Multipart, Path, Query, State},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use libsql::Value as LibsqlValue;
use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};

use crate::{
    auth::OrgContext,
    db::{row::row_to_json, uow::UnitOfWork},
    error::AppError,
    state::AppState,
    storage::object_key,
};

const MAX_BODY_HTML_BYTES: usize = 64 * 1024;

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

    let content = match file_data {
        Some(c) if !c.is_empty() => c,
        _ => {
            return Err(AppError::UnprocessableEntity(
                "Letter PDF is empty".to_string(),
            ));
        }
    };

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
            template_id, template_version, template_name, storage_key, created_by_user_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"#,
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
        ],
    );

    uow.event(
        "letter.created",
        "letters",
        0,
        json!({ "letter_type": payload.letter_type }),
    );

    let letter_id = uow.commit().await?;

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
            "SELECT storage_key, archived_at FROM letters WHERE id = ? AND org_id = ?",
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
