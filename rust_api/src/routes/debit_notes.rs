use crate::{
    audit::{AuditCategory, AuditContext, AuditEvent, persist_audit_event},
    auth::OrgContext,
    db::{
        documents::{
            DocumentPayload, MAX_MINOR, currency_exponent, find_by_id, from_minor,
            normalize_currency, reference_in_use, save_document_with_opts,
        },
        row_to_json,
    },
    error::AppError,
    state::AppState,
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::HeaderMap,
};
use libsql::Value as SqlValue;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize)]
pub struct CreateDebitNote {
    description: String,
    amount_minor: i64,
    tax_percent: f64,
    prices_include_tax: bool,
}
#[derive(Default, Deserialize)]
pub struct ListQuery {
    offset: Option<i64>,
}

pub async fn list(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, invoice_id)): Path<(i64, i64)>,
    Query(query): Query<ListQuery>,
) -> Result<Json<Value>, AppError> {
    let db = state.conn()?;
    ctx.require_module(&db, "invoices").await?;
    ctx.require_read()?;
    let invoice = find_by_id(&db, ctx.org_id, invoice_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if invoice.get("kind").and_then(Value::as_str) != Some("invoice") {
        return Err(AppError::ResourceNotFound);
    }
    let mut rows = db.query("SELECT id, reference, status, issue_date, currency, total_minor, balance_due_minor, archived_at FROM documents WHERE org_id = ? AND debit_note_source_id = ? ORDER BY id DESC LIMIT 51 OFFSET ?", [ctx.org_id, invoice_id, query.offset.unwrap_or(0).max(0)]).await?;
    let mut data = Vec::new();
    while let Some(row) = rows.next().await? {
        data.push(row_to_json(&row)?);
    }
    let has_more = data.len() > 50;
    data.truncate(50);
    Ok(Json(json!({"data":data,"has_more":has_more})))
}

/// A debit note is a separately numbered additional receivable, not an edit to the original invoice.
pub async fn create(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Path((_org, invoice_id)): Path<(i64, i64)>,
    headers: HeaderMap,
    Json(payload): Json<CreateDebitNote>,
) -> Result<Json<Value>, AppError> {
    let db = state.conn()?;
    ctx.require_module(&db, "invoices").await?;
    ctx.require_edit()?;
    let key = super::idempotency::write_key(
        &headers,
        ctx.user_id,
        format!(
            "/organizations/{}/invoices/{invoice_id}/debit-notes",
            ctx.org_id
        ),
        &payload,
    )?
    .ok_or_else(|| AppError::UnprocessableEntity("An Idempotency-Key is required.".into()))?;
    if payload.description.trim().is_empty()
        || payload.description.len() > 1000
        || payload.amount_minor <= 0
        || payload.amount_minor > MAX_MINOR
        || !payload.tax_percent.is_finite()
        || !(0.0..=100.0).contains(&payload.tax_percent)
        || (payload.tax_percent * 1000.0 - (payload.tax_percent * 1000.0).round()).abs() >= 1e-7
    {
        return Err(AppError::UnprocessableEntity(
            "Enter a description, positive amount and valid tax percentage.".into(),
        ));
    }
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    if let Some(result) = super::idempotency::replay(&tx, ctx.org_id, Some(&key)).await? {
        tx.commit().await?;
        return Ok(Json(result));
    }
    let original = find_by_id(&tx, ctx.org_id, invoice_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    let status = original.get("status").and_then(Value::as_str).unwrap_or("");
    if original.get("kind").and_then(Value::as_str) != Some("invoice")
        || original
            .get("debit_note_source_id")
            .and_then(Value::as_i64)
            .is_some()
        || original.get("archived_at").is_some_and(|v| !v.is_null())
        || !matches!(
            status,
            "approved" | "overdue" | "partially_paid" | "paid" | "paid_retention"
        )
    {
        return Err(AppError::Conflict(
            "Choose an active issued invoice for the debit note.".into(),
        ));
    }
    let currency = normalize_currency(original.get("currency").and_then(Value::as_str))
        .ok_or_else(|| AppError::Conflict("Invoice currency requires review.".into()))?;
    let mut rows = tx
        .query(
            "SELECT next_debit_note_number FROM orgs WHERE id = ?",
            [ctx.org_id],
        )
        .await?;
    let mut number = rows
        .next()
        .await?
        .ok_or(AppError::ResourceNotFound)?
        .get::<i64>(0)?;
    while rows.next().await?.is_some() {}
    drop(rows);
    if number < 1 {
        return Err(AppError::Conflict(
            "Debit note numbering requires review.".into(),
        ));
    }
    let mut reference = String::new();
    for _ in 0..1000 {
        let candidate = format!("DN-{number:06}");
        number = number
            .checked_add(1)
            .ok_or_else(|| AppError::Conflict("Debit note numbering requires review.".into()))?;
        if !reference_in_use(&tx, ctx.org_id, "invoice", &candidate).await? {
            reference = candidate;
            break;
        }
    }
    if reference.is_empty() {
        return Err(AppError::Conflict(
            "Debit note numbering requires review.".into(),
        ));
    }
    tx.execute(
        "UPDATE orgs SET next_debit_note_number = ? WHERE id = ?",
        [number, ctx.org_id],
    )
    .await?;
    let source_ref = original
        .get("reference")
        .and_then(Value::as_str)
        .unwrap_or("");
    let mut meta = serde_json::Map::new();
    if let Some(tax) = original
        .get("meta_json")
        .and_then(Value::as_object)
        .and_then(|m| m.get("client_tax_id"))
    {
        meta.insert("client_tax_id".into(), tax.clone());
    }
    meta.insert("document_type".into(), json!("debit_note"));
    meta.insert("document_title".into(), json!("DEBIT NOTE"));
    meta.insert("source_invoice_id".into(), json!(invoice_id));
    meta.insert("source_invoice_reference".into(), json!(source_ref));
    let text = |field: &str| {
        original
            .get(field)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    let payload = DocumentPayload {
        kind: "invoice".into(),
        client_id: original.get("client_id").and_then(Value::as_i64),
        project_id: original.get("project_id").and_then(Value::as_i64),
        reference: Some(reference),
        recipient: original
            .get("recipient")
            .and_then(Value::as_str)
            .map(str::to_string),
        client_email: text("client_email"),
        client_address: text("client_address"),
        issue_date: Some(crate::db::customer_accounts::org_today(&tx, ctx.org_id).await?),
        currency: Some(currency.clone()),
        notes: format!("Additional charge for invoice {source_ref}"),
        project: text("project"),
        payment_terms: text("payment_terms"),
        bank_details: text("bank_details"),
        tax_percent: payload.tax_percent,
        prices_include_tax: payload.prices_include_tax,
        items_json: json!([{ "description": payload.description.trim(), "quantity": 1, "unitPrice": from_minor(payload.amount_minor, currency_exponent(Some(&currency))) }]),
        meta_json: Value::Object(meta),
        ..Default::default()
    };
    let created = save_document_with_opts(
        &tx,
        ctx.org_id,
        payload,
        None,
        ctx.user_id,
        ctx.can_manage(),
    )
    .await?;
    let id = created
        .get("id")
        .and_then(Value::as_i64)
        .ok_or_else(|| AppError::Internal("Debit note was not saved.".into()))?;
    tx.execute(
        "UPDATE documents SET debit_note_source_id = ? WHERE org_id = ? AND id = ?",
        [invoice_id, ctx.org_id, id],
    )
    .await?;
    let audit = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "debit_note.created",
        AuditCategory::Financial,
        "documents",
        Some(id),
    )
    .with_metadata(json!({"source_invoice_id":invoice_id}));
    persist_audit_event(&tx, &audit).await?;
    let result = json!({"id":id});
    super::idempotency::remember(&tx, ctx.org_id, Some(&key), &result).await?;
    tx.commit().await?;
    Ok(Json(result))
}
