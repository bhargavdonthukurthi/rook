use axum::{
    Json,
    body::Body,
    extract::{Multipart, Path, State},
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

#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct LetterPayload {
    pub employee_id: Option<i64>,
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
}

pub async fn list_letters(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<JsonValue>>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_read() {
        return Err(AppError::Forbidden);
    }
    ctx.require_module(&conn, "letters").await?;

    let mut rows = conn
        .query(
            "SELECT * FROM letters WHERE org_id = ? ORDER BY created_at DESC, id DESC",
            [LibsqlValue::Integer(ctx.org_id)],
        )
        .await?;

    let mut letters = Vec::new();
    while let Some(r) = rows.next().await? {
        letters.push(row_to_json(&r)?);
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

    let mut uow = UnitOfWork::new(&conn, ctx.org_id);
    uow.add(
        r#"INSERT INTO letters (
            org_id, employee_id, candidate_name, letter_type, issue_date, subject,
            signatory_name, signatory_title, details, meta_json, storage_key, created_by_user_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"#,
        vec![
            LibsqlValue::Integer(ctx.org_id),
            payload
                .employee_id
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
            "SELECT storage_key FROM letters WHERE id = ? AND org_id = ?",
            [
                LibsqlValue::Integer(letter_id),
                LibsqlValue::Integer(ctx.org_id),
            ],
        )
        .await?;

    let old_storage_key = if let Some(r) = rows.next().await? {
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

    uow.add(
        r#"UPDATE letters SET
            employee_id = ?, candidate_name = ?, letter_type = ?, issue_date = ?,
            subject = ?, signatory_name = ?, signatory_title = ?, details = ?,
            meta_json = ?, storage_key = ?, updated_at = datetime('now')
        WHERE id = ? AND org_id = ?"#,
        vec![
            payload
                .employee_id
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

    let mut uow = UnitOfWork::new(&conn, ctx.org_id);
    uow.add(
        "DELETE FROM letters WHERE id = ? AND org_id = ?",
        vec![
            LibsqlValue::Integer(letter_id),
            LibsqlValue::Integer(ctx.org_id),
        ],
    );
    uow.event("letter.deleted", "letters", letter_id, json!({}));
    uow.commit().await?;

    if !storage_key.is_empty() && state.storage.configured() {
        let _ = state.storage.delete(&storage_key).await;
    }

    Ok(StatusCode::NO_CONTENT)
}
