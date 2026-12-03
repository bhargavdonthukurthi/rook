use crate::{
    auth::OrgContext,
    db::{
        document_imports::{
            MAX_IMPORT_UPLOAD_BYTES, create_job, find_job, is_supported_import_file, list_jobs,
            mark_committed, process_job_bytes, sanitize_filename,
        },
        documents::save_document_with_modules,
    },
    error::AppError,
    routes::documents::{document_module, value_to_payload},
    state::AppState,
};
use axum::{
    Json,
    body::Bytes,
    extract::{Multipart, Path, Query, State},
    http::StatusCode,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};

#[derive(Debug, Deserialize)]
pub struct CreateImportQuery {
    #[serde(default)]
    pub kind: Option<String>,
}

fn validate_kind(raw: &str) -> Result<String, AppError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "invoice" => Ok("invoice".to_string()),
        "quote" => Ok("quote".to_string()),
        _ => Err(AppError::UnprocessableEntity(
            "document_kind must be 'invoice' or 'quote'".to_string(),
        )),
    }
}

pub async fn list_import_jobs(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_read() {
        return Err(AppError::Forbidden);
    }
    let jobs = list_jobs(&conn, ctx.org_id).await?;
    Ok(Json(jobs))
}

pub async fn create_import_job(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<CreateImportQuery>,
    mut multipart: Multipart,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let conn = state.conn()?;
    if !ctx.can_edit() {
        return Err(AppError::Forbidden);
    }

    let mut document_kind = query
        .kind
        .as_deref()
        .map(validate_kind)
        .transpose()?
        .unwrap_or_else(|| "invoice".to_string());
    let mut source_name: Option<String> = None;
    let mut mime_type = "application/octet-stream".to_string();
    let mut file_bytes: Option<Vec<u8>> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?
    {
        let field_name = field.name().unwrap_or("").to_string();
        if field_name == "document_kind" || field_name == "kind" {
            let val = field
                .text()
                .await
                .map_err(|e| AppError::BadRequest(e.to_string()))?;
            if !val.trim().is_empty() {
                document_kind = validate_kind(&val)?;
            }
            continue;
        }
        if field_name == "file" || file_bytes.is_none() {
            if let Some(name) = field.file_name() {
                source_name = Some(sanitize_filename(name));
            }
            if let Some(ct) = field.content_type() {
                mime_type = ct.to_string();
            }
            let bytes = field
                .bytes()
                .await
                .map_err(|e| AppError::BadRequest(e.to_string()))?;
            if bytes.len() > MAX_IMPORT_UPLOAD_BYTES {
                return Err(AppError::PayloadTooLarge(
                    "Uploaded file exceeds 10 MB limit".to_string(),
                ));
            }
            if !bytes.is_empty() {
                file_bytes = Some(bytes.to_vec());
            }
        }
    }

    let bytes = match file_bytes {
        Some(b) if !b.is_empty() => b,
        _ => {
            return Err(AppError::UnprocessableEntity(
                "Missing or empty 'file' upload field".to_string(),
            ));
        }
    };
    let file_name = source_name.unwrap_or_else(|| "upload".to_string());
    if !is_supported_import_file(&file_name, &mime_type) {
        return Err(AppError::UnprocessableEntity(
            "Unsupported file type. Upload a PDF, XLSX, CSV, PNG, JPEG, or WEBP file."
                .to_string(),
        ));
    }

    ctx.require_module(&conn, document_module(&document_kind))
        .await?;

    let job_id = uuid::Uuid::new_v4().to_string();
    let storage_key = format!("orgs/{}/imports/{}/{}", ctx.org_id, job_id, file_name);
    state
        .storage
        .upload(&storage_key, bytes.clone(), &mime_type)
        .await?;

    let file_size_bytes = i64::try_from(bytes.len())
        .map_err(|_| AppError::PayloadTooLarge("File too large".to_string()))?;

    let job = create_job(
        &conn,
        ctx.org_id,
        ctx.user_id,
        &job_id,
        &file_name,
        &mime_type,
        file_size_bytes,
        &storage_key,
        &document_kind,
    )
    .await?;

    let bg_state = state.clone();
    let bg_job_id = job_id.clone();
    let bg_name = file_name.clone();
    let bg_mime = mime_type.clone();
    let bg_kind = document_kind.clone();
    let org_id = ctx.org_id;
    tokio::spawn(async move {
        process_job_bytes(
            &bg_state,
            org_id,
            &bg_job_id,
            &bg_name,
            &bg_mime,
            &bg_kind,
            bytes,
        )
        .await;
    });

    Ok((StatusCode::ACCEPTED, Json(job)))
}

pub async fn get_import_job(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, job_id)): Path<(i64, String)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_read() {
        return Err(AppError::Forbidden);
    }
    let job = find_job(&conn, ctx.org_id, &job_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    Ok(Json(job))
}

pub async fn commit_import_job(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, job_id)): Path<(i64, String)>,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let conn = state.conn()?;
    if !ctx.can_edit() {
        return Err(AppError::Forbidden);
    }

    let job = find_job(&conn, ctx.org_id, &job_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;

    let status = job
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("queued");
    match status {
        "committed" => {
            return Err(AppError::Conflict(
                "Import job has already been committed to a draft".to_string(),
            ));
        }
        "failed" => {
            return Err(AppError::UnprocessableEntity(
                "Cannot commit a failed import job".to_string(),
            ));
        }
        "queued" | "processing" => {
            return Err(AppError::Conflict(
                "Import job is still processing; poll status until 'ready'".to_string(),
            ));
        }
        "ready" => {}
        other => {
            return Err(AppError::Internal(format!(
                "Unexpected import job status: {}",
                other
            )));
        }
    }

    let overrides: Map<String, Value> = if body.is_empty() {
        Map::new()
    } else {
        serde_json::from_slice::<Map<String, Value>>(&body)
            .map_err(|e| AppError::UnprocessableEntity(format!("Invalid commit JSON: {}", e)))?
    };

    let mut merged = match job.get("parsed_payload") {
        Some(Value::Object(m)) => m.clone(),
        _ => Map::new(),
    };
    for (k, v) in overrides {
        merged.insert(k, v);
    }
    if !merged.contains_key("kind") {
        let fallback_kind = job
            .get("document_kind")
            .and_then(|v| v.as_str())
            .unwrap_or("invoice");
        merged.insert("kind".to_string(), Value::String(fallback_kind.to_string()));
    }
    // Safety invariant: imported workflows may only create drafts, never auto-issue.
    merged.insert("status".to_string(), Value::String("draft".to_string()));

    let payload = value_to_payload(Value::Object(merged))?;
    ctx.require_module(&conn, document_module(&payload.kind))
        .await?;

    let created_doc = save_document_with_modules(
        &conn,
        ctx.org_id,
        payload,
        None,
        ctx.user_id,
        ctx.can_manage(),
        Some(&ctx.enabled_modules),
    )
    .await?;

    let doc_id = created_doc
        .get("id")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| AppError::Internal("Committed document missing id".to_string()))?;

    let updated_job = mark_committed(&conn, ctx.org_id, &job_id, doc_id).await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "job": updated_job,
            "document": created_doc
        })),
    ))
}
