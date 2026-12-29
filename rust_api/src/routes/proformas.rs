use axum::{body::Body, extract::{Multipart, Path, Query, State}, http::{header, HeaderMap, HeaderValue, StatusCode}, response::Response, Json};
use sha2::{Digest, Sha256};
use libsql::Value as SqlValue;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use crate::{auth::OrgContext, db::{documents::{find_by_id, normalize_currency, PRE_ISSUE_STATUSES}, emit_event, row_to_json}, error::AppError, state::AppState};

#[derive(Debug, Deserialize, Serialize)]
pub struct CreateProformaDraft {
    pub expected_content_revision: i64,
}

#[derive(Debug, Default, Deserialize)]
pub struct ListQuery { pub archived: Option<bool> }

pub async fn list(
    State(state): State<AppState>, ctx: OrgContext,
    Path((_org_id, invoice_id)): Path<(i64, i64)>, Query(query): Query<ListQuery>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "invoices").await?;
    ctx.require_read()?;
    let invoice = find_by_id(&conn, ctx.org_id, invoice_id).await?.ok_or(AppError::ResourceNotFound)?;
    if invoice.get("kind").and_then(Value::as_str) != Some("invoice") { return Err(AppError::ResourceNotFound); }
    let mut rows = conn.query("SELECT id, source_invoice_id, reference, currency, total_minor, source_revision, created_at, archived_at, issued_at, converted_invoice_id FROM proforma_drafts WHERE org_id = ? AND source_invoice_id = ? AND (archived_at IS NOT NULL) = ? ORDER BY id DESC LIMIT 100", [ctx.org_id, invoice_id, query.archived.unwrap_or(false) as i64]).await?;
    let mut data = Vec::new();
    while let Some(row) = rows.next().await? { data.push(row_to_json(&row)?); }
    Ok(Json(json!({"data": data})))
}

pub async fn get(
    State(state): State<AppState>, ctx: OrgContext,
    Path((_org_id, proforma_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "invoices").await?;
    ctx.require_read()?;
    let mut rows = conn.query("SELECT * FROM proforma_drafts WHERE org_id = ? AND id = ?", [ctx.org_id, proforma_id]).await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let mut data = row_to_json(&row)?;
    if let Some(object) = data.as_object_mut() {
        object.remove("issued_pdf_storage_key");
        object.remove("issued_pdf_sha256");
    }
    Ok(Json(data))
}

pub async fn create(
    State(state): State<AppState>, ctx: OrgContext,
    Path((_org_id, invoice_id)): Path<(i64, i64)>, headers: HeaderMap,
    Json(payload): Json<CreateProformaDraft>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "invoices").await?;
    ctx.require_edit()?;
    if payload.expected_content_revision <= 0 { return Err(AppError::UnprocessableEntity("Reload the invoice draft before creating a proforma.".into())); }
    let key = super::idempotency::write_key(&headers, ctx.user_id, format!("/organizations/{}/invoices/{invoice_id}/proforma-drafts", ctx.org_id), &payload)?;
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    if let Some(response) = super::idempotency::replay(&tx, ctx.org_id, key.as_ref()).await? {
        tx.commit().await?;
        return Ok(Json(response));
    }
    let mut source = find_by_id(&tx, ctx.org_id, invoice_id).await?.ok_or(AppError::ResourceNotFound)?;
    if source.get("kind").and_then(Value::as_str) != Some("invoice") || source.get("archived_at").is_some_and(|value| !value.is_null()) || !PRE_ISSUE_STATUSES.contains(&source.get("status").and_then(Value::as_str).unwrap_or("")) {
        return Err(AppError::Conflict("Restore an unissued invoice draft before creating a proforma.".into()));
    }
    if source.get("content_revision").and_then(Value::as_i64) != Some(payload.expected_content_revision) {
        return Err(AppError::Conflict("The invoice draft changed. Reload it before creating a proforma.".into()));
    }
    let mut validity = tx.query("SELECT json_valid(meta_json), json_valid(items_json) FROM documents WHERE org_id = ? AND id = ?", [ctx.org_id, invoice_id]).await?;
    let valid = validity.next().await?.ok_or(AppError::ResourceNotFound)?;
    let valid_json = valid.get::<i64>(0)? != 0 && valid.get::<i64>(1)? != 0;
    while validity.next().await?.is_some() {}
    drop(validity);
    if !valid_json { return Err(AppError::Conflict("The invoice draft contains invalid saved data. Review it before creating a proforma.".into())); }
    if source.get("recipient").and_then(Value::as_str).is_none_or(|v| v.trim().is_empty()) {
        return Err(AppError::UnprocessableEntity("Add the customer name to the invoice draft first.".into()));
    }
    let issue_date = source.get("issue_date").and_then(Value::as_str).unwrap_or("");
    if chrono::NaiveDate::parse_from_str(issue_date, "%Y-%m-%d").is_err() {
        return Err(AppError::UnprocessableEntity("Add a valid issue date to the invoice draft first.".into()));
    }
    let currency = source.get("currency").and_then(Value::as_str).and_then(|value| normalize_currency(Some(value))).ok_or_else(|| AppError::UnprocessableEntity("Choose a valid invoice currency first.".into()))?;
    if let Some(meta_currency) = source.get("meta_json").and_then(Value::as_object).and_then(|meta| meta.get("currency")).and_then(Value::as_str).filter(|value| !value.trim().is_empty())
        && normalize_currency(Some(meta_currency)).as_deref() != Some(currency.as_str())
    {
        return Err(AppError::Conflict("The invoice has conflicting currency settings. Review it before creating a proforma.".into()));
    }
    let total = source.get("total_minor").and_then(Value::as_i64).filter(|v| (0..=9_007_199_254_740_991).contains(v)).ok_or_else(|| AppError::UnprocessableEntity("The invoice draft needs a valid non-negative total.".into()))?;
    let mut nums = tx.query("SELECT next_proforma_number FROM orgs WHERE id = ?", [ctx.org_id]).await?;
    let number = nums.next().await?.ok_or(AppError::ResourceNotFound)?.get::<i64>(0)?;
    while nums.next().await?.is_some() {}
    drop(nums);
    if !(1..i64::MAX).contains(&number) { return Err(AppError::Conflict("Proforma numbering requires review.".into())); }
    let reference = format!("PF-{number:06}");
    let numbered = tx.execute("UPDATE orgs SET next_proforma_number = ? WHERE id = ? AND next_proforma_number = ?", [SqlValue::Integer(number + 1), SqlValue::Integer(ctx.org_id), SqlValue::Integer(number)]).await?;
    if numbered != 1 { return Err(AppError::Conflict("Proforma numbering changed. Reload and try again.".into())); }
    if let Some(map) = source.as_object_mut() {
        map.insert("reference".into(), json!(reference.clone()));
        map.insert("storage_key".into(), Value::Null);
        map.insert("issued_pdf_storage_key".into(), Value::Null);
        map.insert("pdf_reference".into(), Value::Null);
    }
    let snapshot = serde_json::to_string(&source).map_err(|_| AppError::Internal("Could not save the proforma snapshot.".into()))?;
    tx.execute("INSERT INTO proforma_drafts (org_id, source_invoice_id, client_id, reference, currency, total_minor, source_revision, snapshot_json, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [SqlValue::Integer(ctx.org_id), SqlValue::Integer(invoice_id), source.get("client_id").and_then(Value::as_i64).map(SqlValue::Integer).unwrap_or(SqlValue::Null), SqlValue::Text(reference.clone()), SqlValue::Text(currency), SqlValue::Integer(total), SqlValue::Integer(payload.expected_content_revision), SqlValue::Text(snapshot), SqlValue::Integer(ctx.user_id)]).await?;
    let id = tx.last_insert_rowid();
    emit_event(&tx, ctx.org_id, "proforma.draft_created", "proforma_drafts", id, Some(&json!({"source_invoice_id": invoice_id, "reference": reference})), Some(ctx.user_id)).await?;
    let mut rows = tx.query("SELECT id, source_invoice_id, reference, currency, total_minor, source_revision, created_at FROM proforma_drafts WHERE org_id = ? AND id = ?", [ctx.org_id, id]).await?;
    let response = row_to_json(&rows.next().await?.ok_or(AppError::ResourceNotFound)?)?;
    while rows.next().await?.is_some() {}
    drop(rows);
    super::idempotency::remember(&tx, ctx.org_id, key.as_ref(), &response).await?;
    tx.commit().await?;
    Ok(Json(response))
}

async fn set_archive(state: AppState, ctx: OrgContext, id: i64, archive: bool) -> Result<StatusCode, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "invoices").await?;
    ctx.require_manage()?;
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    let changed = tx.execute("UPDATE proforma_drafts SET archived_at = CASE WHEN ? THEN datetime('now') ELSE NULL END WHERE org_id = ? AND id = ? AND (archived_at IS NOT NULL) != ?", [archive as i64, ctx.org_id, id, archive as i64]).await?;
    if changed != 1 { return Err(AppError::Conflict("The proforma draft is missing or already in that state.".into())); }
    emit_event(&tx, ctx.org_id, if archive { "proforma.archived" } else { "proforma.restored" }, "proforma_drafts", id, None, Some(ctx.user_id)).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
pub async fn archive(State(state): State<AppState>, ctx: OrgContext, Path((_org, id)): Path<(i64, i64)>) -> Result<StatusCode, AppError> { set_archive(state, ctx, id, true).await }
pub async fn restore(State(state): State<AppState>, ctx: OrgContext, Path((_org, id)): Path<(i64, i64)>) -> Result<StatusCode, AppError> { set_archive(state, ctx, id, false).await }

/// Connect the unchanged source draft without creating or issuing a second invoice.
pub async fn convert(State(state): State<AppState>, ctx: OrgContext, Path((_org, id)): Path<(i64, i64)>) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "invoices").await?;
    ctx.require_edit()?;
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    let mut rows = tx.query("SELECT source_invoice_id, source_revision, issued_at, archived_at, converted_invoice_id FROM proforma_drafts WHERE org_id = ? AND id = ?", [ctx.org_id, id]).await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let source_id = row.get::<i64>(0)?;
    let source_revision = row.get::<i64>(1)?;
    let issued_at = row.get::<Option<String>>(2)?;
    let archived_at = row.get::<Option<String>>(3)?;
    let converted = row.get::<Option<i64>>(4)?;
    while rows.next().await?.is_some() {}
    drop(rows);
    if let Some(invoice_id) = converted {
        tx.commit().await?;
        return Ok(Json(json!({"invoice_id": invoice_id})));
    }
    if issued_at.is_none() || archived_at.is_some() {
        return Err(AppError::Conflict("Issue and restore the proforma before linking its invoice.".into()));
    }
    let invoice = find_by_id(&tx, ctx.org_id, source_id).await?.ok_or(AppError::ResourceNotFound)?;
    if invoice.get("kind").and_then(Value::as_str) != Some("invoice")
        || invoice.get("archived_at").is_some_and(|value| !value.is_null())
        || !PRE_ISSUE_STATUSES.contains(&invoice.get("status").and_then(Value::as_str).unwrap_or(""))
        || invoice.get("content_revision").and_then(Value::as_i64) != Some(source_revision)
    {
        return Err(AppError::Conflict("The source invoice changed, was issued, or was archived since this proforma was saved. Review it manually; it cannot be linked as an unchanged invoice.".into()));
    }
    let mut linked = tx.query("SELECT id FROM proforma_drafts WHERE org_id = ? AND converted_invoice_id = ? LIMIT 1", [ctx.org_id, source_id]).await?;
    let already_linked = linked.next().await?.is_some();
    while linked.next().await?.is_some() {}
    drop(linked);
    if already_linked { return Err(AppError::Conflict("This invoice is already linked to another proforma.".into())); }
    let updated = tx.execute("UPDATE proforma_drafts SET converted_invoice_id = ? WHERE org_id = ? AND id = ? AND converted_invoice_id IS NULL AND issued_at IS NOT NULL AND archived_at IS NULL", [source_id, ctx.org_id, id]).await?;
    if updated != 1 { return Err(AppError::Conflict("The proforma changed. Reload and try again.".into())); }
    emit_event(&tx, ctx.org_id, "proforma.invoice_linked", "proforma_drafts", id, Some(&json!({"invoice_id": source_id})), Some(ctx.user_id)).await?;
    tx.commit().await?;
    Ok(Json(json!({"invoice_id": source_id})))
}
pub async fn delete(State(state): State<AppState>, ctx: OrgContext, Path((_org, id)): Path<(i64, i64)>) -> Result<StatusCode, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "invoices").await?;
    ctx.require_manage()?;
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    let mut source_rows = tx.query("SELECT source_invoice_id, client_id, issued_at FROM proforma_drafts WHERE org_id = ? AND id = ? AND archived_at IS NOT NULL", [ctx.org_id, id]).await?;
    let source = source_rows.next().await?.ok_or_else(|| AppError::Conflict("Archive the proforma draft before deleting it.".into()))?;
    let source_id = source.get::<i64>(0)?;
    let client_id = source.get::<Option<i64>>(1)?;
    let issued_at = source.get::<Option<String>>(2)?;
    if issued_at.as_deref().is_some_and(|value| !value.trim().is_empty()) {
        return Err(AppError::Conflict("Issued proformas cannot be permanently deleted. Keep this record archived.".into()));
    }
    while source_rows.next().await?.is_some() {}
    drop(source_rows);
    let client_held = if let Some(client_id) = client_id {
        crate::db::governance::has_active_legal_hold_tx(&tx, ctx.org_id, "client", Some(client_id)).await?
    } else { false };
    if client_held || crate::db::governance::has_active_legal_hold_tx(&tx, ctx.org_id, "proforma_drafts", Some(id)).await?
        || crate::db::governance::has_active_legal_hold_tx(&tx, ctx.org_id, "documents", Some(source_id)).await? {
        return Err(AppError::Conflict("This proforma is under a legal hold.".into()));
    }
    if crate::db::references::has_references(&tx, ctx.org_id, id, &["proforma_id"], &["proforma_drafts"]).await? {
        return Err(AppError::Conflict("This proforma has linked records and cannot be deleted.".into()));
    }
    let changed = tx.execute("DELETE FROM proforma_drafts WHERE org_id = ? AND id = ? AND archived_at IS NOT NULL AND issued_at IS NULL", [ctx.org_id, id]).await?;
    if changed != 1 { return Err(AppError::Conflict("Archive the proforma draft before deleting it.".into())); }
    emit_event(&tx, ctx.org_id, "proforma.deleted", "proforma_drafts", id, None, Some(ctx.user_id)).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Default, Deserialize)]
pub struct ArchiveQuery { pub q: Option<String>, pub limit: Option<i64>, pub offset: Option<i64> }
pub async fn archived(State(state): State<AppState>, ctx: OrgContext, Query(query): Query<ArchiveQuery>) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "invoices").await?;
    ctx.require_manage()?;
    let limit = query.limit.unwrap_or(50).clamp(1, 100);
    let offset = query.offset.unwrap_or(0).max(0);
    let search = query.q.unwrap_or_default().trim().to_lowercase();
    if search.chars().count() > 200 { return Err(AppError::UnprocessableEntity("Search must be 200 characters or fewer.".into())); }
    let mut rows = conn.query("SELECT id, source_invoice_id, reference, currency, total_minor, source_revision, created_at, archived_at, issued_at FROM proforma_drafts WHERE org_id = ? AND archived_at IS NOT NULL AND instr(lower(reference), ?) > 0 ORDER BY id DESC LIMIT ? OFFSET ?", [SqlValue::Integer(ctx.org_id), SqlValue::Text(search), SqlValue::Integer(limit + 1), SqlValue::Integer(offset)]).await?;
    let mut data = Vec::new();
    while let Some(row) = rows.next().await? { data.push(row_to_json(&row)?); }
    let has_more = data.len() > limit as usize;
    data.truncate(limit as usize);
    Ok(Json(json!({ "data": data, "has_more": has_more })))
}

/// Freeze a generated PDF and issue the proforma without changing the source invoice.
pub async fn issue(
    State(state): State<AppState>, ctx: OrgContext,
    Path((_org_id, id)): Path<(i64, i64)>, mut multipart: Multipart,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "invoices").await?;
    ctx.require_manage()?;
    if !state.storage.configured() {
        return Err(AppError::ServiceUnavailable("PDF storage is unavailable. The proforma remains a draft.".into()));
    }
    let mut expected_reference: Option<String> = None;
    let mut content: Option<Vec<u8>> = None;
    while let Some(field) = multipart.next_field().await.map_err(|error| AppError::BadRequest(error.to_string()))? {
        match field.name() {
            Some("reference") => expected_reference = Some(field.text().await.map_err(|error| AppError::BadRequest(error.to_string()))?),
            Some("file") => {
                if content.is_some() { return Err(AppError::UnprocessableEntity("Upload one PDF.".into())); }
                content = Some(field.bytes().await.map_err(|error| AppError::BadRequest(error.to_string()))?.to_vec());
            }
            _ => return Err(AppError::UnprocessableEntity("Unexpected upload field.".into())),
        }
    }
    let bytes = content.filter(|value| value.starts_with(b"%PDF-") && value.len() <= 9 * 1024 * 1024)
        .ok_or_else(|| AppError::UnprocessableEntity("Upload a valid PDF smaller than 9 MB.".into()))?;
    let reference = expected_reference.filter(|value| !value.trim().is_empty())
        .ok_or_else(|| AppError::UnprocessableEntity("Reload the proforma before issuing it.".into()))?;
    let sha = format!("{:x}", Sha256::digest(&bytes));
    let mut prior = conn.query("SELECT reference, archived_at, issued_at, issued_pdf_sha256, issued_pdf_storage_key FROM proforma_drafts WHERE org_id = ? AND id = ?", [ctx.org_id, id]).await?;
    let row = prior.next().await?.ok_or(AppError::ResourceNotFound)?;
    let current_reference = row.get::<String>(0)?;
    let archived = row.get::<Option<String>>(1)?.is_some();
    let issued = row.get::<Option<String>>(2)?.is_some();
    let existing_sha = row.get::<Option<String>>(3)?;
    let existing_key = row.get::<Option<String>>(4)?;
    while prior.next().await?.is_some() {}
    drop(prior);
    if current_reference != reference || archived {
        return Err(AppError::Conflict("The proforma changed or was archived. Reload it before issuing.".into()));
    }
    if issued {
        if existing_sha.as_deref() == Some(sha.as_str()) {
            let key = existing_key.as_deref().filter(|key| key.starts_with(&format!("{}/proformas/", ctx.org_id)) && !key.split('/').any(|part| part == "." || part == ".."))
                .ok_or_else(|| AppError::Conflict("The issued proforma PDF is unavailable.".into()))?;
            let (stored, _) = state.storage.download(key).await?;
            if format!("{:x}", Sha256::digest(&stored)) != sha {
                return Err(AppError::Conflict("The saved proforma PDF failed its integrity check.".into()));
            }
            return Ok(Json(json!({ "id": id, "issued": true })));
        }
        return Err(AppError::Conflict("This proforma was already issued. Open its saved PDF instead.".into()));
    }
    // A unique object name prevents concurrent attempts from overwriting the winning PDF.
    let storage_key = crate::storage::object_key(ctx.org_id, "proformas", &format!("{}-{}", reference, uuid::Uuid::new_v4()), "pdf");
    // Record each potential object before uploading so uncertain failures remain traceable.
    let tracked = conn.execute(
        "INSERT INTO proforma_pdf_uploads (org_id, proforma_id, client_id, object_key) SELECT d.org_id, d.id, d.client_id, ? FROM proforma_drafts d JOIN orgs o ON o.id = d.org_id WHERE d.org_id = ? AND d.id = ? AND d.reference = ? AND d.archived_at IS NULL AND d.issued_at IS NULL AND o.status = 'active' AND o.deletion_requested_at IS NULL AND o.purge_started_at IS NULL",
        [SqlValue::Text(storage_key.clone()), SqlValue::Integer(ctx.org_id), SqlValue::Integer(id), SqlValue::Text(reference.clone())],
    ).await?;
    if tracked != 1 { return Err(AppError::Conflict("The proforma or organization changed. Reload before issuing.".into())); }
    match state.storage.upload_if_absent(&storage_key, bytes, "application/pdf").await? {
        crate::storage::UploadIfAbsentOutcome::Created => (),
        crate::storage::UploadIfAbsentOutcome::AlreadyExists => {
            conn.execute("UPDATE proforma_pdf_uploads SET state = 'collision' WHERE org_id = ? AND object_key = ?", [SqlValue::Integer(ctx.org_id), SqlValue::Text(storage_key.clone())]).await?;
            return Err(AppError::Conflict("The PDF upload collided. Retry this action.".into()));
        }
    }
    // Confirm that the object is readable and unchanged before recording issuance.
    let (stored, _) = state.storage.download(&storage_key).await?;
    if format!("{:x}", Sha256::digest(&stored)) != sha {
        return Err(AppError::Conflict("The uploaded proforma PDF failed its integrity check. It remains a draft.".into()));
    }
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    let changed = tx.execute(
        "UPDATE proforma_drafts SET issued_at = datetime('now'), issued_pdf_storage_key = ?, issued_pdf_sha256 = ? WHERE org_id = ? AND id = ? AND reference = ? AND archived_at IS NULL AND issued_at IS NULL AND EXISTS (SELECT 1 FROM orgs o WHERE o.id = proforma_drafts.org_id AND o.status = 'active' AND o.deletion_requested_at IS NULL AND o.purge_started_at IS NULL)",
        [SqlValue::Text(storage_key.clone()), SqlValue::Text(sha), SqlValue::Integer(ctx.org_id), SqlValue::Integer(id), SqlValue::Text(reference.clone())],
    ).await?;
    if changed != 1 {
        return Err(AppError::Conflict("The proforma was issued or archived by another action. Reload it before continuing.".into()));
    }
    let attached = tx.execute("UPDATE proforma_pdf_uploads SET state = 'attached' WHERE org_id = ? AND proforma_id = ? AND object_key = ? AND state = 'pending'", [SqlValue::Integer(ctx.org_id), SqlValue::Integer(id), SqlValue::Text(storage_key)]).await?;
    if attached != 1 { return Err(AppError::Conflict("The uploaded proforma PDF could not be attached. Reload before retrying.".into())); }
    emit_event(&tx, ctx.org_id, "proforma.issued", "proforma_drafts", id, Some(&json!({"reference": reference})), Some(ctx.user_id)).await?;
    tx.commit().await?;
    Ok(Json(json!({ "id": id, "issued": true })))
}

pub async fn pdf(
    State(state): State<AppState>, ctx: OrgContext,
    Path((_org_id, id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "invoices").await?;
    ctx.require_read()?;
    let mut rows = conn.query("SELECT reference, issued_at, issued_pdf_storage_key, issued_pdf_sha256 FROM proforma_drafts WHERE org_id = ? AND id = ?", [ctx.org_id, id]).await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let reference = row.get::<String>(0)?;
    let issued = row.get::<Option<String>>(1)?.is_some();
    let key = row.get::<Option<String>>(2)?.unwrap_or_default();
    let expected_sha = row.get::<Option<String>>(3)?.unwrap_or_default();
    while rows.next().await?.is_some() {}
    drop(rows);
    if !issued || key.is_empty() || expected_sha.is_empty() || !key.starts_with(&format!("{}/proformas/", ctx.org_id)) || key.split('/').any(|part| part == "." || part == "..") {
        return Err(AppError::Conflict("The issued proforma PDF is unavailable.".into()));
    }
    let (bytes, _) = state.storage.download(&key).await?;
    if format!("{:x}", Sha256::digest(&bytes)) != expected_sha {
        return Err(AppError::Conflict("The saved proforma PDF failed its integrity check.".into()));
    }
    let disposition = HeaderValue::from_str(&format!("attachment; filename=\"{reference}.pdf\""))
        .unwrap_or_else(|_| HeaderValue::from_static("attachment"));
    Response::builder().status(StatusCode::OK).header(header::CONTENT_TYPE, "application/pdf")
        .header(header::CONTENT_DISPOSITION, disposition).body(Body::from(bytes))
        .map_err(|error| AppError::Internal(error.to_string()))
}
