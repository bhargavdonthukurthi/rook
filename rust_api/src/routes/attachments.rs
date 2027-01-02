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

async fn read_upload_multipart(
    mut multipart: Multipart,
) -> Result<(String, String, Vec<u8>), AppError> {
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
    Ok((filename, mime_type, content))
}

async fn store_attachment_row(
    state: &AppState,
    conn: &libsql::Connection,
    ctx: &OrgContext,
    owner_type: &str,
    owner_id: i64,
    key_prefix: &str,
    filename: String,
    mime_type: String,
    content: Vec<u8>,
) -> Result<(i64, i64), AppError> {
    let size_bytes = content.len() as i64;
    crate::entitlements::enforce_quota(
        conn,
        ctx.org_id,
        crate::entitlements::QuotaResource::StorageBytes(size_bytes),
    )
    .await?;
    let (storage_key, stored_bytes) = if state.storage.configured() {
        let suffix = filename.rsplit('.').next().unwrap_or("bin");
        let key = object_key(
            ctx.org_id,
            "attachments",
            &format!("{}_{}_{}", key_prefix, owner_id, filename),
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
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    "#;
    conn.execute(
        ins_sql,
        [
            LibsqlValue::Integer(ctx.org_id),
            LibsqlValue::Text(owner_type.to_string()),
            LibsqlValue::Integer(owner_id),
            LibsqlValue::Text(owner_type.to_string()),
            LibsqlValue::Integer(owner_id),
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
        ],
    )
    .await?;

    let att_id = {
        let mut last_id_rows = conn.query("SELECT last_insert_rowid()", ()).await?;
        match last_id_rows.next().await? {
            Some(r) => r.get_value(0)?.as_integer().copied().unwrap_or(0),
            None => 0,
        }
    };

    emit_event(
        conn,
        ctx.org_id,
        "attachment.created",
        "attachments",
        att_id,
        Some(&json!({
            "owner_type": owner_type,
            "owner_id": owner_id,
            "size_bytes": size_bytes
        })),
        Some(ctx.user_id),
    )
    .await?;

    Ok((att_id, size_bytes))
}

pub async fn upload_attachment(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
    multipart: Multipart,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "employees").await?;
    ctx.require_edit()?;
    verify_child(&conn, ctx.org_id, "employees", employee_id).await?;

    let (filename, mime_type, content) = read_upload_multipart(multipart).await?;
    let (att_id, size_bytes) = store_attachment_row(
        &state,
        &conn,
        &ctx,
        "employee",
        employee_id,
        "emp",
        filename.clone(),
        mime_type.clone(),
        content,
    )
    .await?;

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
        ) SELECT ?, ?, 'ATTACHMENT', ?, '', 'VERIFIED', ?, ?, ?, ?, datetime('now'), datetime('now')
        WHERE EXISTS (SELECT 1 FROM attachments WHERE org_id = ? AND id = ? AND archived_at IS NULL AND deletion_started_at IS NULL)
    "#;
    let file_url = format!(
        "/api/v1/organizations/{}/attachments/{}/content",
        ctx.org_id, att_id
    );
    let notes = format!("Attachment ({} bytes)", size_bytes);
    let _ = conn
        .execute(
            emp_doc_sql,
            [
                LibsqlValue::Integer(ctx.org_id),
                LibsqlValue::Integer(employee_id),
                LibsqlValue::Text(filename.clone()),
                LibsqlValue::Text(file_url),
                LibsqlValue::Integer(att_id),
                LibsqlValue::Text(notes),
                LibsqlValue::Text(doc_meta.to_string()),
                LibsqlValue::Integer(ctx.org_id),
                LibsqlValue::Integer(att_id),
            ],
        )
        .await;

    let result = {
        let mut get_rows = conn
            .query(
                "SELECT id, owner_type, owner_id, filename, mime_type, size_bytes, created_at FROM attachments WHERE id = ? AND org_id = ?",
                [
                    LibsqlValue::Integer(att_id),
                    LibsqlValue::Integer(ctx.org_id),
                ],
            )
            .await?;
        let row = get_rows.next().await?.ok_or(AppError::ResourceNotFound)?;
        row_to_json(&row)?
    };
    Ok(Json(result))
}

pub async fn upload_supplier_attachment(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, supplier_id)): Path<(i64, i64)>,
    multipart: Multipart,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "suppliers").await?;
    ctx.require_edit()?;
    crate::db::verify_child(&conn, ctx.org_id, "suppliers", supplier_id).await?;

    let (filename, mime_type, content) = read_upload_multipart(multipart).await?;
    let (att_id, _) = store_attachment_row(
        &state,
        &conn,
        &ctx,
        "supplier",
        supplier_id,
        "sup",
        filename,
        mime_type,
        content,
    )
    .await?;

    let mut get_rows = conn
        .query(
            "SELECT id, owner_type, owner_id, filename, mime_type, size_bytes, created_at FROM attachments WHERE id = ? AND org_id = ?",
            [
                LibsqlValue::Integer(att_id),
                LibsqlValue::Integer(ctx.org_id),
            ],
        )
        .await?;
    let row = get_rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    Ok(Json(row_to_json(&row)?))
}

pub async fn list_project_attachments(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<JsonValue>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "projects").await?;
    verify_child(&conn, ctx.org_id, "projects", project_id).await?;
    let mut rows = conn
        .query(
            "SELECT id, owner_type, owner_id, filename, mime_type, size_bytes, created_at
             FROM attachments
             WHERE org_id = ? AND owner_type = 'project' AND owner_id = ?
               AND archived_at IS NULL AND deletion_started_at IS NULL
             ORDER BY created_at DESC, id DESC",
            [
                LibsqlValue::Integer(ctx.org_id),
                LibsqlValue::Integer(project_id),
            ],
        )
        .await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(Json(out))
}

pub async fn upload_project_attachment(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
    multipart: Multipart,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    verify_child(&conn, ctx.org_id, "projects", project_id).await?;

    let (filename, mime_type, content) = read_upload_multipart(multipart).await?;
    let (att_id, _) = store_attachment_row(
        &state, &conn, &ctx, "project", project_id, "proj", filename, mime_type, content,
    )
    .await?;

    let mut get_rows = conn
        .query(
            "SELECT id, owner_type, owner_id, filename, mime_type, size_bytes, created_at FROM attachments WHERE id = ? AND org_id = ?",
            [
                LibsqlValue::Integer(att_id),
                LibsqlValue::Integer(ctx.org_id),
            ],
        )
        .await?;
    let row = get_rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    Ok(Json(row_to_json(&row)?))
}

fn sanitize_attachment_filename(raw: &str) -> String {
    let normalized = raw.replace('\\', "/");
    let base = normalized.rsplit('/').next().unwrap_or("attachment");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '"' | '\\' | '/' | ';') {
                '-'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if trimmed.is_empty() {
        "attachment".to_string()
    } else {
        trimmed.to_string()
    }
}

async fn require_attachment_module_any(
    conn: &libsql::Connection,
    ctx: &OrgContext,
) -> Result<(), AppError> {
    if ctx.has_module(conn, "employees").await
        || ctx.has_module(conn, "suppliers").await
        || ctx.has_module(conn, "projects").await
    {
        Ok(())
    } else {
        ctx.require_module(conn, "employees").await
    }
}

async fn require_attachment_owner_module(
    conn: &libsql::Connection,
    ctx: &OrgContext,
    row: &JsonValue,
) -> Result<(), AppError> {
    let owner_type = row
        .get("owner_type")
        .or_else(|| row.get("entity_type"))
        .and_then(|v| v.as_str())
        .unwrap_or("employee");
    let module = match owner_type {
        "supplier" => "suppliers",
        "project" => "projects",
        _ => "employees",
    };
    ctx.require_module(conn, module).await
}

pub async fn get_attachment_content(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, attachment_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    require_attachment_module_any(&conn, &ctx).await?;
    let row = verify_child(&conn, ctx.org_id, "attachments", attachment_id).await?;
    require_attachment_owner_module(&conn, &ctx, &row).await?;

    let filename = sanitize_attachment_filename(
        row.get("filename")
            .and_then(|v| v.as_str())
            .unwrap_or("attachment"),
    );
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

    let bytes = {
        let mut rows = conn
            .query(
                "SELECT bytes, data FROM attachments WHERE id = ? AND org_id = ?",
                [
                    LibsqlValue::Integer(attachment_id),
                    LibsqlValue::Integer(ctx.org_id),
                ],
            )
            .await?;
        let row_blob = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
        match row_blob.get_value(0) {
            Ok(LibsqlValue::Blob(b)) if !b.is_empty() => b.clone(),
            _ => match row_blob.get_value(1) {
                Ok(LibsqlValue::Blob(b)) => b.clone(),
                _ => Vec::new(),
            },
        }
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
    let conn = state.conn()?;
    require_attachment_module_any(&conn, &ctx).await?;
    ctx.require_manage()?;
    let row = verify_child(&conn, ctx.org_id, "attachments", attachment_id).await?;
    require_attachment_owner_module(&conn, &ctx, &row).await?;
    if matches!(
        row.get("owner_type").and_then(|v| v.as_str()),
        Some("supplier" | "project")
    ) {
        let storage_key = row
            .get("storage_key")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        if crate::db::governance::has_active_legal_hold_tx(
            &tx,
            ctx.org_id,
            "attachments",
            Some(attachment_id),
        )
        .await?
        {
            return Err(AppError::Conflict(
                "This attachment is under an active legal hold and cannot be deleted.".into(),
            ));
        }
        if let Some(ref key) = storage_key {
            crate::db::governance::enqueue_storage_deletion_intent_tx(
                &tx,
                ctx.org_id,
                key,
                "attachment_deleted",
            )
            .await?;
        }
        tx.execute(
            "DELETE FROM attachments WHERE id = ? AND org_id = ?",
            [
                LibsqlValue::Integer(attachment_id),
                LibsqlValue::Integer(ctx.org_id),
            ],
        )
        .await?;
        emit_event(
            &tx,
            ctx.org_id,
            "attachment.deleted",
            "attachments",
            attachment_id,
            None,
            Some(ctx.user_id),
        )
        .await?;
        tx.commit().await?;
        if state.storage.configured() && storage_key.is_some() {
            let _ = crate::db::governance::reconcile_storage_deletion_intents(
                &conn,
                &state.storage,
                10,
            )
            .await;
        }
        return Ok(StatusCode::NO_CONTENT);
    }

    crate::db::employee_file_archives::delete_attachment(
        &conn,
        &state.storage,
        ctx.org_id,
        ctx.user_id,
        attachment_id,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::sanitize_attachment_filename;

    #[test]
    fn sanitizes_header_injection_and_traversal_from_filenames() {
        assert_eq!(
            sanitize_attachment_filename("../../evil\"\r\nX-Inject: 1; report.pdf"),
            "evil---X-Inject: 1- report.pdf"
        );
        assert_eq!(
            sanitize_attachment_filename("dir\\subdir\\statement.pdf"),
            "statement.pdf"
        );
        assert_eq!(sanitize_attachment_filename("..."), "attachment");
    }
}
