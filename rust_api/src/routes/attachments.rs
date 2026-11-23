use axum::{
    Json,
    body::Body,
    extract::{Multipart, Path, State},
    http::{StatusCode, header},
    response::Response,
};
use libsql::Value as LibsqlValue;
use serde_json::{Value as JsonValue, json};

use crate::{
    auth::OrgContext,
    db::{emit_event, row_to_json, verify_child},
    error::AppError,
    state::AppState,
    storage::object_key,
};

pub const MAX_ATTACHMENT_BYTES: usize = 5 * 1024 * 1024; // 5 MB

pub async fn upload_attachment(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
    mut multipart: Multipart,
) -> Result<Json<JsonValue>, AppError> {
    ctx.require_module(&state.db, "employees").await?;
    ctx.require_edit()?;
    verify_child(&state.db, ctx.org_id, "employees", employee_id).await?;

    let mut filename = "attachment".to_string();
    let mut mime_type = "application/octet-stream".to_string();
    let mut file_bytes: Option<Vec<u8>> = None;

    if let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?
    {
        if let Some(ct) = field.content_type() {
            mime_type = ct.to_string();
        }
        if let Some(fname) = field.file_name() {
            filename = fname.to_string();
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = field
            .chunk()
            .await
            .map_err(|e| AppError::BadRequest(e.to_string()))?
        {
            bytes.extend_from_slice(&chunk);
            if bytes.len() > MAX_ATTACHMENT_BYTES {
                return Err(AppError::PayloadTooLarge(
                    "Attachments are limited to 5 MB".to_string(),
                ));
            }
        }
        file_bytes = Some(bytes);
    }

    let content = file_bytes.ok_or_else(|| AppError::BadRequest("No file uploaded".to_string()))?;

    let size_bytes = content.len() as i64;
    let (storage_key, stored_bytes) = if state.storage.configured() {
        let suffix = filename.rsplit('.').next().unwrap_or("bin");
        let key = object_key(
            ctx.org_id,
            "attachments",
            &format!("emp_{}_{}", employee_id, filename),
            suffix,
        );
        state
            .storage
            .upload(&key, content.clone(), &mime_type)
            .await?;
        (Some(key), None)
    } else {
        (None, Some(content))
    };

    let ins_sql = r#"
        INSERT INTO attachments (
            org_id, owner_type, owner_id, entity_type, entity_id,
            filename, mime_type, content_type, size_bytes, bytes, data, storage_key
        ) VALUES (?, 'employee', ?, 'employee', ?, ?, ?, ?, ?, ?, ?, ?)
    "#;
    let ins_stmt = state.db.prepare(ins_sql).await?;
    ins_stmt
        .query([
            LibsqlValue::Integer(ctx.org_id),
            LibsqlValue::Integer(employee_id),
            LibsqlValue::Integer(employee_id),
            LibsqlValue::Text(filename.clone()),
            LibsqlValue::Text(mime_type.clone()),
            LibsqlValue::Text(mime_type.clone()),
            LibsqlValue::Integer(size_bytes),
            stored_bytes
                .as_ref()
                .map(|b| LibsqlValue::Blob(b.clone()))
                .unwrap_or(LibsqlValue::Null),
            stored_bytes
                .as_ref()
                .map(|b| LibsqlValue::Blob(b.clone()))
                .unwrap_or(LibsqlValue::Null),
            storage_key
                .as_ref()
                .map(|k| LibsqlValue::Text(k.clone()))
                .unwrap_or(LibsqlValue::Null),
        ])
        .await?;

    let last_id_stmt = state.db.prepare("SELECT last_insert_rowid()").await?;
    let mut last_id_rows = last_id_stmt.query(()).await?;
    let att_id = match last_id_rows.next().await? {
        Some(r) => r.get_value(0)?.as_integer().copied().unwrap_or(0),
        None => 0,
    };

    // Also insert into employee_documents
    let doc_meta = json!({
        "source": "attachment",
        "filename": filename,
        "mime_type": mime_type,
        "size_bytes": size_bytes
    });
    let emp_doc_sql = r#"
        INSERT INTO employee_documents (
            org_id, employee_id, document_type, title, document_number_masked,
            status, file_url, attachment_id, notes, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'ATTACHMENT', ?, '', 'VERIFIED', ?, ?, ?, ?, datetime('now'), datetime('now'))
    "#;
    if let Ok(stmt) = state.db.prepare(emp_doc_sql).await {
        let file_url = format!(
            "/api/v1/organizations/{}/attachments/{}/content",
            ctx.org_id, att_id
        );
        let notes = format!("Attachment ({} bytes)", size_bytes);
        let _ = stmt
            .query([
                LibsqlValue::Integer(ctx.org_id),
                LibsqlValue::Integer(employee_id),
                LibsqlValue::Text(filename.clone()),
                LibsqlValue::Text(file_url),
                LibsqlValue::Integer(att_id),
                LibsqlValue::Text(notes),
                LibsqlValue::Text(doc_meta.to_string()),
            ])
            .await;
    }

    emit_event(
        &state.db,
        ctx.org_id,
        "attachment.created",
        "attachments",
        att_id,
        Some(&json!({
            "owner_type": "employee",
            "owner_id": employee_id,
            "size_bytes": size_bytes
        })),
        Some(ctx.user_id),
    )
    .await?;

    let get_stmt = state
        .db
        .prepare("SELECT id, owner_type, owner_id, filename, mime_type, size_bytes, created_at FROM attachments WHERE id = ? AND org_id = ?")
        .await?;
    let mut get_rows = get_stmt
        .query([
            LibsqlValue::Integer(att_id),
            LibsqlValue::Integer(ctx.org_id),
        ])
        .await?;
    let row = get_rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let result = row_to_json(&row)?;
    Ok(Json(result))
}

pub async fn get_attachment_content(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, attachment_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    ctx.require_module(&state.db, "employees").await?;
    let row = verify_child(&state.db, ctx.org_id, "attachments", attachment_id).await?;

    let filename = row
        .get("filename")
        .and_then(|v| v.as_str())
        .unwrap_or("attachment");
    let mime_type = row
        .get("mime_type")
        .or_else(|| row.get("content_type"))
        .and_then(|v| v.as_str())
        .unwrap_or("application/octet-stream")
        .to_string();

    let storage_key = row.get("storage_key").and_then(|v| v.as_str());

    if let Some(key) = storage_key {
        if state.storage.configured() {
            let (data, mime) = state.storage.download(key).await?;
            let final_mime = if mime.is_empty() { mime_type } else { mime };
            let response = Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, final_mime)
                .header(
                    header::CONTENT_DISPOSITION,
                    format!("attachment; filename=\"{}\"", filename),
                )
                .body(Body::from(data))
                .map_err(|e| AppError::Internal(e.to_string()))?;
            return Ok(response);
        }
    }

    let stmt = state
        .db
        .prepare("SELECT bytes, data FROM attachments WHERE id = ? AND org_id = ?")
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(attachment_id),
            LibsqlValue::Integer(ctx.org_id),
        ])
        .await?;
    let row_blob = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let bytes = match row_blob.get_value(0) {
        Ok(LibsqlValue::Blob(b)) if !b.is_empty() => b.clone(),
        _ => match row_blob.get_value(1) {
            Ok(LibsqlValue::Blob(b)) => b.clone(),
            _ => Vec::new(),
        },
    };

    let response = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime_type)
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{}\"", filename),
        )
        .body(Body::from(bytes))
        .map_err(|e| AppError::Internal(e.to_string()))?;

    Ok(response)
}

pub async fn delete_attachment(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, attachment_id)): Path<(i64, i64)>,
) -> Result<StatusCode, AppError> {
    ctx.require_module(&state.db, "employees").await?;
    ctx.require_manage()?;

    let row = verify_child(&state.db, ctx.org_id, "attachments", attachment_id).await?;
    let storage_key = row.get("storage_key").and_then(|v| v.as_str());

    if let Some(key) = storage_key {
        if state.storage.configured() {
            let _ = state.storage.delete(key).await;
        }
    }

    let del_att = state
        .db
        .prepare("DELETE FROM attachments WHERE id = ? AND org_id = ?")
        .await?;
    del_att
        .query([
            LibsqlValue::Integer(attachment_id),
            LibsqlValue::Integer(ctx.org_id),
        ])
        .await?;

    let del_doc = state
        .db
        .prepare("DELETE FROM employee_documents WHERE org_id = ? AND attachment_id = ?")
        .await?;
    let _ = del_doc
        .query([
            LibsqlValue::Integer(ctx.org_id),
            LibsqlValue::Integer(attachment_id),
        ])
        .await;

    emit_event(
        &state.db,
        ctx.org_id,
        "attachment.deleted",
        "attachments",
        attachment_id,
        None,
        Some(ctx.user_id),
    )
    .await?;

    Ok(StatusCode::NO_CONTENT)
}
