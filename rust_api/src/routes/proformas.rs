use axum::{body::Body, extract::{Multipart, Path, Query, State}, http::{header, HeaderMap, HeaderValue, StatusCode}, response::Response, Json};
use sha2::{Digest, Sha256};
use libsql::Value as SqlValue;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use crate::{auth::OrgContext, db::{documents::{find_by_id, normalize_currency, save_document_with_opts, DocumentPayload, PRE_ISSUE_STATUSES}, emit_event, row_to_json}, error::AppError, state::AppState};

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
    let mut rows = conn.query("SELECT p.id, p.source_invoice_id, p.reference, p.currency, p.total_minor, p.source_revision, p.created_at, p.archived_at, p.issued_at, p.converted_invoice_id, (SELECT a.state FROM proforma_email_attempts a WHERE a.org_id = p.org_id AND a.proforma_id = p.id ORDER BY a.id DESC LIMIT 1) AS email_status, (SELECT a.created_at FROM proforma_email_attempts a WHERE a.org_id = p.org_id AND a.proforma_id = p.id ORDER BY a.id DESC LIMIT 1) AS email_attempted_at FROM proforma_drafts p WHERE p.org_id = ? AND (p.source_invoice_id = ? OR p.converted_invoice_id = ?) AND (p.archived_at IS NOT NULL) = ? ORDER BY p.id DESC LIMIT 100", [ctx.org_id, invoice_id, invoice_id, query.archived.unwrap_or(false) as i64]).await?;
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
    if source.get("debit_note_source_id").and_then(Value::as_i64).is_some() { return Err(AppError::Conflict("A debit note cannot be used to create a proforma.".into())); }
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

/// Link the unchanged source, or create a separate draft from the frozen snapshot.
pub async fn convert(State(state): State<AppState>, ctx: OrgContext, Path((_org, id)): Path<(i64, i64)>) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "invoices").await?;
    ctx.require_edit()?;
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    let mut rows = tx.query("SELECT source_invoice_id, source_revision, issued_at, archived_at, converted_invoice_id, snapshot_json, total_minor, currency FROM proforma_drafts WHERE org_id = ? AND id = ?", [ctx.org_id, id]).await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let source_id = row.get::<i64>(0)?;
    let source_revision = row.get::<i64>(1)?;
    let issued_at = row.get::<Option<String>>(2)?;
    let archived_at = row.get::<Option<String>>(3)?;
    let converted = row.get::<Option<i64>>(4)?;
    let snapshot_json = row.get::<String>(5)?;
    let expected_total = row.get::<i64>(6)?;
    let currency = row.get::<String>(7)?;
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
    let source_unchanged = invoice.get("kind").and_then(Value::as_str) == Some("invoice")
        && invoice.get("archived_at").is_none_or(Value::is_null)
        && PRE_ISSUE_STATUSES.contains(&invoice.get("status").and_then(Value::as_str).unwrap_or(""))
        && invoice.get("content_revision").and_then(Value::as_i64) == Some(source_revision);
    let mut linked = tx.query("SELECT id FROM proforma_drafts WHERE org_id = ? AND converted_invoice_id = ? LIMIT 1", [ctx.org_id, source_id]).await?;
    let already_linked = linked.next().await?.is_some();
    while linked.next().await?.is_some() {}
    drop(linked);
    let invoice_id = if source_unchanged && !already_linked { source_id } else {
        let snapshot: Value = serde_json::from_str(&snapshot_json).map_err(|_| AppError::Conflict("The saved proforma snapshot is invalid. Review it before converting.".into()))?;
        let mut meta = snapshot.get("meta_json").and_then(Value::as_object).cloned().ok_or_else(|| AppError::Conflict("The saved proforma metadata is invalid.".into()))?;
        let retention_release = meta.get("is_retention_release").is_some_and(|value| value.as_bool() == Some(true) || value.as_i64() == Some(1)) || meta.get("retention_release_for_invoice_id").and_then(Value::as_i64).is_some();
        if retention_release && invoice.get("status").and_then(Value::as_str) != Some("void") {
            return Err(AppError::Conflict("A retention release cannot be copied while its original invoice is active. Review the original release before creating another.".into()));
        }
        for key in ["source_quote_id", "source_quote_revision", "source_quote_reference", "source_rates_quote_id"] { meta.remove(key); }
        let s = |key: &str| snapshot.get(key).and_then(Value::as_str).unwrap_or("").to_string();
        let n = |key: &str| snapshot.get(key).and_then(Value::as_f64).unwrap_or(0.0);
        let b = |key: &str| snapshot.get(key).and_then(Value::as_bool).unwrap_or_else(|| snapshot.get(key).and_then(Value::as_i64).unwrap_or(0) != 0);
        let optional = |key: &str| snapshot.get(key).and_then(Value::as_str).filter(|v| !v.is_empty()).map(str::to_string);
        let payload = DocumentPayload {
            kind: "invoice".into(), client_id: snapshot.get("client_id").and_then(Value::as_i64),
            project_id: snapshot.get("project_id").and_then(Value::as_i64), contract_id: snapshot.get("contract_id").and_then(Value::as_i64),
            recipient: optional("recipient"), client_email: s("client_email"), client_address: s("client_address"),
            issue_date: optional("issue_date"), due_date: optional("due_date"), notes: s("notes"), tax_percent: n("tax_percent"),
            items_json: snapshot.get("items_json").cloned().unwrap_or(Value::Null), project: s("project"), payment_terms: s("payment_terms"),
            bank_details: s("bank_details"), pdf_layout: s("pdf_layout"), retention_percent: n("retention_percent"),
            retention_release_date: optional("retention_release_date"), retention_status: optional("retention_status").unwrap_or_else(|| "held".into()),
            discount_value: n("discount_value"), discount_is_percent: b("discount_is_percent"), shipping_charges: n("shipping_charges"),
            adjustment: n("adjustment"), round_off: n("round_off"), currency: Some(currency.clone()), prices_include_tax: b("prices_include_tax"),
            meta_json: Value::Object(meta), ..Default::default()
        };
        let created = save_document_with_opts(&tx, ctx.org_id, payload, None, ctx.user_id, ctx.require_manage().is_ok()).await?;
        if created.get("total_minor").and_then(Value::as_i64) != Some(expected_total)
            || created.get("currency").and_then(Value::as_str) != Some(currency.as_str()) {
            return Err(AppError::Conflict("The saved proforma no longer calculates to the same total. Review the source document before converting.".into()));
        }
        for field in ["subtotal_minor", "discount_amount_minor", "tax_amount_minor", "shipping_charges_minor", "adjustment_minor", "round_off_minor", "retention_amount_minor", "balance_due_minor"] {
            if let Some(expected) = snapshot.get(field).and_then(Value::as_i64)
                && created.get(field).and_then(Value::as_i64) != Some(expected) {
                return Err(AppError::Conflict("The saved proforma financial breakdown changed. Review the source document before converting.".into()));
            }
        }
        created.get("id").and_then(Value::as_i64).ok_or_else(|| AppError::Internal("Created invoice is missing its ID.".into()))?
    };
    let updated = tx.execute("UPDATE proforma_drafts SET converted_invoice_id = ? WHERE org_id = ? AND id = ? AND converted_invoice_id IS NULL AND issued_at IS NOT NULL AND archived_at IS NULL", [invoice_id, ctx.org_id, id]).await?;
    if updated != 1 { return Err(AppError::Conflict("The proforma changed. Reload and try again.".into())); }
    emit_event(&tx, ctx.org_id, "proforma.invoice_linked", "proforma_drafts", id, Some(&json!({"invoice_id": invoice_id, "source_invoice_id": source_id, "created_draft": invoice_id != source_id})), Some(ctx.user_id)).await?;
    tx.commit().await?;
    Ok(Json(json!({"invoice_id": invoice_id})))
}

#[derive(Debug, Deserialize, Serialize)]
pub struct SendProformaEmail {
    recipient_email: String,
    subject: String,
    message: String,
    #[serde(default)]
    acknowledge_uncertain: bool,
}

pub async fn email_history(State(state): State<AppState>, ctx: OrgContext, Path((_org, id)): Path<(i64, i64)>) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "invoices").await?;
    ctx.require_edit()?;
    let mut exists = conn.query("SELECT 1 FROM proforma_drafts WHERE org_id = ? AND id = ?", [ctx.org_id, id]).await?;
    if exists.next().await?.is_none() { return Err(AppError::ResourceNotFound); }
    while exists.next().await?.is_some() {}
    drop(exists);
    let mut rows = conn.query("SELECT id, recipient_email, subject, status, created_at FROM email_deliveries WHERE org_id = ? AND entity_type = 'proforma_drafts' AND entity_id = ? ORDER BY id DESC LIMIT 20", [ctx.org_id, id]).await?;
    let mut deliveries = Vec::new();
    while let Some(row) = rows.next().await? { deliveries.push(row_to_json(&row)?); }
    Ok(Json(json!({"data": deliveries})))
}

/// Reserve before dispatch; an ambiguous outcome is never automatically resent.
pub async fn send_email(State(state): State<AppState>, ctx: OrgContext, Path((_org, id)): Path<(i64, i64)>, headers: HeaderMap, Json(payload): Json<SendProformaEmail>) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "invoices").await?;
    ctx.require_edit()?;
    let recipient = crate::email::validate_email_address(&payload.recipient_email)?;
    let subject = payload.subject.trim();
    let message = payload.message.trim();
    if subject.is_empty() || subject.len() > 200 || subject.contains('\r') || subject.contains('\n') || message.len() > 20_000 {
        return Err(AppError::UnprocessableEntity("Enter a subject of at most 200 characters and a message of at most 20,000 characters.".into()));
    }
    if !state.storage.configured() { return Err(AppError::ServiceUnavailable("PDF storage is unavailable. No email was sent.".into())); }
    let key = headers.get("idempotency-key").and_then(|value| value.to_str().ok()).map(str::trim)
        .filter(|value| (16..=128).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
        .ok_or_else(|| AppError::UnprocessableEntity("A valid Idempotency-Key is required.".into()))?;
    let hash = format!("{:x}", Sha256::digest(serde_json::to_vec(&payload).map_err(|_| AppError::Internal("Could not prepare email.".into()))?));
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    let mut prior = tx.query("SELECT proforma_id, request_hash, state FROM proforma_email_attempts WHERE org_id = ? AND request_key = ?", [SqlValue::Integer(ctx.org_id), SqlValue::Text(key.to_string())]).await?;
    if let Some(row) = prior.next().await? {
        let same = row.get::<i64>(0)? == id && row.get::<String>(1)? == hash;
        let status = row.get::<String>(2)?;
        while prior.next().await?.is_some() {}
        drop(prior);
        if !same { return Err(AppError::Conflict("This email request key was already used for different content.".into())); }
        if status == "sent" { tx.commit().await?; return Ok(Json(json!({"sent": true}))); }
        return Err(AppError::Conflict("This email may have been sent. Check delivery activity before starting a new attempt.".into()));
    }
    drop(prior);
    let mut rows = tx.query("SELECT reference, issued_pdf_storage_key, issued_pdf_sha256 FROM proforma_drafts WHERE org_id = ? AND id = ? AND issued_at IS NOT NULL AND archived_at IS NULL", [ctx.org_id, id]).await?;
    let row = rows.next().await?.ok_or_else(|| AppError::Conflict("Issue and restore this proforma before emailing it.".into()))?;
    let reference = row.get::<String>(0)?;
    let storage_key = row.get::<Option<String>>(1)?.unwrap_or_default();
    let sha = row.get::<Option<String>>(2)?.unwrap_or_default();
    while rows.next().await?.is_some() {}
    drop(rows);
    if !storage_key.starts_with(&format!("{}/proformas/", ctx.org_id)) || storage_key.split('/').any(|part| part == "." || part == "..") || sha.len() != 64 {
        return Err(AppError::Conflict("The issued proforma PDF is unavailable.".into()));
    }
    let mut attempts = tx.query("SELECT state, (datetime(created_at) > datetime('now', '-5 minutes')) FROM proforma_email_attempts WHERE org_id = ? AND proforma_id = ? ORDER BY id DESC LIMIT 1", [ctx.org_id, id]).await?;
    if let Some(row) = attempts.next().await? {
        let last_state = row.get::<String>(0)?;
        let recent = row.get::<i64>(1)? != 0;
        if last_state == "pending" && recent { return Err(AppError::Conflict("An email attempt is still in progress. Check its status before trying again.".into())); }
        if last_state != "sent" && !payload.acknowledge_uncertain { return Err(AppError::Conflict("A previous email may have been sent. Check delivery activity and confirm before starting a new attempt.".into())); }
    }
    while attempts.next().await?.is_some() {}
    drop(attempts);
    let inserted = tx.execute("INSERT INTO proforma_email_attempts (org_id, proforma_id, created_by_user_id, request_key, request_hash, state) SELECT ?, ?, ?, ?, ?, 'pending' WHERE EXISTS (SELECT 1 FROM orgs WHERE id = ? AND status = 'active' AND deletion_requested_at IS NULL AND purge_started_at IS NULL)", [SqlValue::Integer(ctx.org_id), SqlValue::Integer(id), SqlValue::Integer(ctx.user_id), SqlValue::Text(key.to_string()), SqlValue::Text(hash), SqlValue::Integer(ctx.org_id)]).await?;
    if inserted != 1 { return Err(AppError::Conflict("The organization is unavailable for sending.".into())); }
    let attempt_id = tx.last_insert_rowid();
    emit_event(&tx, ctx.org_id, "proforma.email_attempted", "proforma_drafts", id, Some(&json!({"attempt_id": attempt_id})), Some(ctx.user_id)).await?;
    tx.commit().await?;
    let result = crate::email::send_org_email_with_verified_attachment(&conn, &state.config, &state.storage, crate::email::SendEmailInput {
        org_id: ctx.org_id, user_id: Some(ctx.user_id), entity_type: "proforma_drafts".into(), entity_id: id, draft_id: None,
        recipient_email: recipient, subject: subject.to_string(), text_body: message.to_string(), html_body: None,
        attachment_storage_key: Some(storage_key), attachment_filename: Some(format!("{reference}.pdf")),
        idempotency_key: Some(format!("proforma-{key}")), sender_purpose: Some(crate::email::renderer::EmailPurpose::Billing),
        template_id: None, template_version: None, template_key: None, rendered_snapshot: None, attachment_refs_json: None,
    }, &sha).await;
    let status = if result.is_ok() { "sent" } else { "uncertain" };
    let updated = conn.execute("UPDATE proforma_email_attempts SET state = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ? AND state = 'pending'", [SqlValue::Text(status.into()), SqlValue::Integer(ctx.org_id), SqlValue::Integer(attempt_id)]).await?;
    if updated != 1 { return Err(AppError::Conflict("The email outcome is uncertain. Check delivery activity and your mail provider before sending again.".into())); }
    match result {
        Ok(_) => Ok(Json(json!({"sent": true}))),
        Err(_) => Err(AppError::Conflict("The email outcome is uncertain. Check delivery activity and your mail provider before sending again.".into())),
    }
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
