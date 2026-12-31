use crate::{
    audit::{AuditCategory, AuditContext, AuditEvent, persist_audit_event},
    auth::OrgContext,
    db::{
        documents::{
            MAX_MINOR, PAYABLE_STATUSES, currency_exponent, derive_invoice_state_with_credit,
            find_by_id, from_minor, get_credited_minor, get_paid_minor, normalize_currency,
        },
        emit_event, row_to_json,
    },
    error::AppError,
    state::AppState,
};
use axum::{
    Json,
    body::Body,
    extract::{Path, Query, State},
    http::{HeaderMap, header},
    response::Response,
};
use libsql::{Connection, Value as SqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize)]
pub struct CreditQuery {
    client_id: i64,
    offset: Option<i64>,
}
#[derive(Default, Deserialize)]
pub struct ApplicationQuery {
    offset: Option<i64>,
}
#[derive(Default, Deserialize)]
pub struct CashQuery {
    date_from: Option<String>,
    date_to: Option<String>,
}

pub async fn cash_entries(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<CashQuery>,
) -> Result<Json<Value>, AppError> {
    let db = state.conn()?;
    ctx.require_invoice_payments(&db).await?;
    ctx.require_read()?;
    for date in [&query.date_from, &query.date_to].into_iter().flatten() {
        if date.len() != 10
            || chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").is_err()
            || date.starts_with("0000-")
        {
            return Err(AppError::UnprocessableEntity(
                "Enter a valid date range.".into(),
            ));
        }
    }
    if query
        .date_from
        .as_ref()
        .zip(query.date_to.as_ref())
        .is_some_and(|(from, to)| from > to)
    {
        return Err(AppError::UnprocessableEntity(
            "The start date must be before the end date.".into(),
        ));
    }
    let from = query
        .date_from
        .map(SqlValue::Text)
        .unwrap_or(SqlValue::Null);
    let to = query.date_to.map(SqlValue::Text).unwrap_or(SqlValue::Null);
    let sql = "SELECT 'receipt' AS entry_type, r.id, r.client_id, c.name AS client_name, r.received_date AS entry_date, r.currency, r.amount_minor, r.method, r.notes FROM customer_credit_receipts r JOIN clients c ON c.org_id = r.org_id AND c.id = r.client_id WHERE r.org_id = ?1 AND r.reversed_at IS NULL AND r.source_kind IN ('cash','legacy') AND (?2 IS NULL OR r.received_date >= ?2) AND (?3 IS NULL OR r.received_date <= ?3) UNION ALL SELECT 'refund', f.id, r.client_id, c.name, f.refund_date, r.currency, -f.amount_minor, f.method, f.notes FROM customer_credit_refunds f JOIN customer_credit_receipts r ON r.org_id = f.org_id AND r.id = f.credit_id JOIN clients c ON c.org_id = r.org_id AND c.id = r.client_id WHERE f.org_id = ?1 AND f.reversed_at IS NULL AND (?2 IS NULL OR f.refund_date >= ?2) AND (?3 IS NULL OR f.refund_date <= ?3) ORDER BY entry_date DESC, id DESC LIMIT 100001";
    let mut rows = db
        .query(sql, [SqlValue::Integer(ctx.org_id), from, to])
        .await?;
    let mut data = Vec::new();
    while let Some(row) = rows.next().await? {
        if data.len() >= 100000 {
            return Err(AppError::UnprocessableEntity(
                "Too many customer credit entries. Narrow the date range.".into(),
            ));
        }
        data.push(row_to_json(&row)?);
    }
    Ok(Json(json!({"data":data})))
}
#[derive(Deserialize, Serialize)]
pub struct CreateCredit {
    client_id: i64,
    currency: String,
    amount_minor: i64,
    received_date: String,
    method: String,
    #[serde(default)]
    notes: String,
}
#[derive(Deserialize, Serialize)]
pub struct ApplyCredit {
    invoice_id: i64,
    amount_minor: i64,
}

fn key<T: Serialize>(
    headers: &HeaderMap,
    ctx: &OrgContext,
    path: String,
    payload: &T,
) -> Result<super::idempotency::WriteKey, AppError> {
    super::idempotency::write_key(headers, ctx.user_id, path, payload)?
        .ok_or_else(|| AppError::UnprocessableEntity("An Idempotency-Key is required.".into()))
}
async fn credit(db: &Connection, org: i64, id: i64) -> Result<Value, AppError> {
    let mut rows = db.query("SELECT r.*, r.amount_minor - COALESCE((SELECT SUM(a.amount_minor) FROM customer_credit_applications a WHERE a.org_id = r.org_id AND a.credit_id = r.id AND a.reversed_at IS NULL), 0) - COALESCE((SELECT SUM(f.amount_minor) FROM customer_credit_refunds f WHERE f.org_id = r.org_id AND f.credit_id = r.id AND f.reversed_at IS NULL), 0) AS available_minor FROM customer_credit_receipts r WHERE r.org_id = ? AND r.id = ?", [org, id]).await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let result = row_to_json(&row)?;
    while rows.next().await?.is_some() {}
    Ok(result)
}
async fn ensure_no_hold(
    db: &libsql::Transaction,
    org: i64,
    client: i64,
    credit_id: i64,
    invoice: Option<i64>,
) -> Result<(), AppError> {
    for (entity, id) in [
        ("client", Some(client)),
        ("clients", Some(client)),
        ("customer_credit_receipts", Some(credit_id)),
        ("documents", invoice),
    ] {
        if id.is_some()
            && crate::db::governance::has_active_legal_hold_tx(db, org, entity, id).await?
        {
            return Err(AppError::Conflict(
                "This record is under a legal hold.".into(),
            ));
        }
    }
    Ok(())
}
async fn update_invoice(
    db: &Connection,
    org: i64,
    invoice: &Value,
    user: i64,
) -> Result<(), AppError> {
    let id = invoice
        .get("id")
        .and_then(Value::as_i64)
        .ok_or(AppError::ResourceNotFound)?;
    let status = invoice
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("draft");
    let total = invoice
        .get("total_minor")
        .and_then(Value::as_i64)
        .ok_or_else(|| AppError::Conflict("Invoice total requires review.".into()))?;
    let retention = invoice
        .get("retention_amount_minor")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let paid = get_paid_minor(db, org, id).await?;
    let credited = get_credited_minor(db, org, id).await?;
    let (balance, next) =
        derive_invoice_state_with_credit(total, retention, credited, paid, status);
    let currency = invoice
        .get("currency")
        .and_then(Value::as_str)
        .and_then(|v| normalize_currency(Some(v)))
        .ok_or_else(|| AppError::Conflict("Invoice currency requires review.".into()))?;
    db.execute("UPDATE documents SET balance_due_minor = ?, balance_due = ?, status = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?", [SqlValue::Integer(balance), SqlValue::Real(from_minor(balance, currency_exponent(Some(&currency)))), SqlValue::Text(next.clone()), SqlValue::Integer(org), SqlValue::Integer(id)]).await?;
    if next != status {
        emit_event(
            db,
            org,
            "document.status_changed",
            "documents",
            id,
            Some(&json!({"from":status,"to":next})),
            Some(user),
        )
        .await?;
    }
    Ok(())
}

pub async fn list(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<CreditQuery>,
) -> Result<Json<Value>, AppError> {
    let db = state.conn()?;
    ctx.require_invoice_payments(&db).await?;
    ctx.require_read()?;
    if query.client_id <= 0 {
        return Err(AppError::UnprocessableEntity("Select a customer.".into()));
    }
    crate::db::clients::find_by_id(&db, ctx.org_id, query.client_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    let mut rows = db.query("SELECT r.*, r.amount_minor - COALESCE((SELECT SUM(a.amount_minor) FROM customer_credit_applications a WHERE a.org_id = r.org_id AND a.credit_id = r.id AND a.reversed_at IS NULL), 0) - COALESCE((SELECT SUM(f.amount_minor) FROM customer_credit_refunds f WHERE f.org_id = r.org_id AND f.credit_id = r.id AND f.reversed_at IS NULL), 0) AS available_minor FROM customer_credit_receipts r WHERE r.org_id = ? AND r.client_id = ? ORDER BY r.id DESC LIMIT 51 OFFSET ?", [ctx.org_id, query.client_id, query.offset.unwrap_or(0).max(0)]).await?;
    let mut data = Vec::new();
    while let Some(row) = rows.next().await? {
        data.push(row_to_json(&row)?);
    }
    let has_more = data.len() > 50;
    data.truncate(50);
    Ok(Json(json!({"data": data, "has_more": has_more})))
}

pub async fn summary(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    let db = state.conn()?;
    ctx.require_invoice_payments(&db).await?;
    ctx.require_read()?;
    let today = crate::db::customer_accounts::org_today(&db, ctx.org_id).await?;
    let month: String = today.chars().take(7).collect();
    let mut rows = db.query("SELECT currency, COALESCE(SUM(amount_minor), 0) AS total_minor, COALESCE(SUM(CASE WHEN substr(entry_date, 1, 7) = ?1 THEN amount_minor ELSE 0 END), 0) AS this_month_minor FROM (SELECT currency, amount_minor, received_date AS entry_date FROM customer_credit_receipts WHERE org_id = ?2 AND reversed_at IS NULL AND source_kind IN ('cash','legacy') UNION ALL SELECT r.currency, -f.amount_minor, f.refund_date FROM customer_credit_refunds f JOIN customer_credit_receipts r ON r.org_id = f.org_id AND r.id = f.credit_id WHERE f.org_id = ?2 AND f.reversed_at IS NULL) GROUP BY currency ORDER BY currency", [SqlValue::Text(month), SqlValue::Integer(ctx.org_id)]).await?;
    let mut data = Vec::new();
    while let Some(row) = rows.next().await? {
        data.push(row_to_json(&row)?);
    }
    Ok(Json(json!({"data":data})))
}

pub async fn export(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<CreditQuery>,
) -> Result<Response, AppError> {
    let db = state.conn()?;
    ctx.require_invoice_payments(&db).await?;
    ctx.require_export()?;
    crate::db::clients::find_by_id(&db, ctx.org_id, query.client_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    let sql = "SELECT CASE r.source_kind WHEN 'credit_note' THEN 'credit_note_credit' WHEN 'legacy' THEN 'legacy_receipt' ELSE 'receipt' END AS entry_type, r.id AS receipt_id, NULL AS application_id, r.received_date AS entry_date, r.currency, r.amount_minor, r.method, '' AS invoice_reference, r.reversed_at FROM customer_credit_receipts r WHERE r.org_id = ?1 AND r.client_id = ?2 UNION ALL SELECT 'application', r.id, a.id, substr(a.created_at,1,10), r.currency, a.amount_minor, '', COALESCE(d.reference,''), a.reversed_at FROM customer_credit_applications a JOIN customer_credit_receipts r ON r.org_id = a.org_id AND r.id = a.credit_id JOIN documents d ON d.org_id = a.org_id AND d.id = a.invoice_id WHERE r.org_id = ?1 AND r.client_id = ?2 UNION ALL SELECT 'refund', r.id, f.id, f.refund_date, r.currency, -f.amount_minor, f.method, '', f.reversed_at FROM customer_credit_refunds f JOIN customer_credit_receipts r ON r.org_id = f.org_id AND r.id = f.credit_id WHERE r.org_id = ?1 AND r.client_id = ?2 ORDER BY entry_date DESC, receipt_id DESC LIMIT 100001";
    let mut rows = db.query(sql, [ctx.org_id, query.client_id]).await?;
    let mut data = Vec::new();
    while let Some(row) = rows.next().await? {
        if data.len() >= 100000 {
            return Err(AppError::UnprocessableEntity(
                "This export has more than 100,000 rows; narrow the filters and try again".into(),
            ));
        }
        let entry = row_to_json(&row)?;
        let currency = entry.get("currency").and_then(Value::as_str).unwrap_or("");
        let text = |key: &str| {
            entry
                .get(key)
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string()
        };
        let receipt_id = entry
            .get("receipt_id")
            .and_then(Value::as_i64)
            .unwrap_or_default()
            .to_string();
        let application_id = entry
            .get("application_id")
            .and_then(Value::as_i64)
            .map(|v| v.to_string())
            .unwrap_or_default();
        let amount = crate::export::minor_to_decimal(
            entry
                .get("amount_minor")
                .and_then(Value::as_i64)
                .unwrap_or_default(),
            Some(currency),
        );
        data.push(
            vec![
                text("entry_type"),
                receipt_id,
                application_id,
                text("entry_date"),
                currency.to_string(),
                amount,
                text("method"),
                text("invoice_reference"),
                if entry.get("reversed_at").is_some_and(|v| !v.is_null()) {
                    "reversed".into()
                } else {
                    "active".into()
                },
            ]
            .into_iter()
            .enumerate()
            .map(|(i, v)| crate::export::sanitize_cell(&v, matches!(i, 1 | 2 | 5)))
            .collect(),
        );
    }
    let bytes = crate::export::build_csv(
        &[
            "Type",
            "Receipt ID",
            "Application ID",
            "Date",
            "Currency",
            "Amount",
            "Method",
            "Invoice",
            "Status",
        ],
        &data,
    );
    Response::builder()
        .header(header::CONTENT_TYPE, "text/csv; charset=utf-8")
        .header(
            header::CONTENT_DISPOSITION,
            "attachment; filename=customer-advances.csv",
        )
        .body(Body::from(bytes))
        .map_err(|error| AppError::Internal(error.to_string()))
}

pub async fn applications(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, credit_id)): Path<(i64, i64)>,
    Query(query): Query<ApplicationQuery>,
) -> Result<Json<Value>, AppError> {
    let db = state.conn()?;
    ctx.require_invoice_payments(&db).await?;
    ctx.require_read()?;
    credit(&db, ctx.org_id, credit_id).await?;
    let mut rows = db.query("SELECT a.id, a.invoice_id, a.amount_minor, a.created_at, a.reversed_at, d.reference FROM customer_credit_applications a JOIN documents d ON d.org_id = a.org_id AND d.id = a.invoice_id WHERE a.org_id = ? AND a.credit_id = ? ORDER BY a.id DESC LIMIT 51 OFFSET ?", [ctx.org_id, credit_id, query.offset.unwrap_or(0).max(0)]).await?;
    let mut data = Vec::new();
    while let Some(row) = rows.next().await? {
        data.push(row_to_json(&row)?);
    }
    let has_more = data.len() > 50;
    data.truncate(50);
    Ok(Json(json!({"data": data,"has_more":has_more})))
}

pub async fn invoice_applications(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, invoice_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let db = state.conn()?;
    ctx.require_invoice_payments(&db).await?;
    ctx.require_read()?;
    let invoice = find_by_id(&db, ctx.org_id, invoice_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if invoice.get("kind").and_then(Value::as_str) != Some("invoice") {
        return Err(AppError::ResourceNotFound);
    }
    let mut rows = db.query("SELECT a.id, a.credit_id, a.invoice_id, a.amount_minor, a.created_at, a.reversed_at, r.currency, r.received_date FROM customer_credit_applications a JOIN customer_credit_receipts r ON r.org_id = a.org_id AND r.id = a.credit_id WHERE a.org_id = ? AND a.invoice_id = ? ORDER BY a.id DESC LIMIT 200", [ctx.org_id, invoice_id]).await?;
    let mut data = Vec::new();
    while let Some(row) = rows.next().await? {
        data.push(row_to_json(&row)?);
    }
    Ok(Json(json!({"data":data})))
}

pub async fn create(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    headers: HeaderMap,
    Json(payload): Json<CreateCredit>,
) -> Result<Json<Value>, AppError> {
    let db = state.conn()?;
    ctx.require_invoice_payments(&db).await?;
    ctx.require_edit()?;
    let key = key(
        &headers,
        &ctx,
        format!("/organizations/{}/customer-credits", ctx.org_id),
        &payload,
    )?;
    let currency = normalize_currency(Some(&payload.currency))
        .ok_or_else(|| AppError::UnprocessableEntity("Choose a valid currency.".into()))?;
    if payload.amount_minor <= 0 || payload.amount_minor > MAX_MINOR {
        return Err(AppError::UnprocessableEntity(
            "Enter a valid credit amount.".into(),
        ));
    }
    if chrono::NaiveDate::parse_from_str(&payload.received_date, "%Y-%m-%d").is_err()
        || payload.received_date.len() != 10
        || payload.received_date.starts_with("0000-")
    {
        return Err(AppError::UnprocessableEntity(
            "Enter a valid receipt date.".into(),
        ));
    }
    if payload.method.trim().is_empty() || payload.method.len() > 120 || payload.notes.len() > 2000
    {
        return Err(AppError::UnprocessableEntity(
            "Enter a payment method and notes within the allowed length.".into(),
        ));
    }
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    if let Some(result) = super::idempotency::replay(&tx, ctx.org_id, Some(&key)).await? {
        tx.commit().await?;
        return Ok(Json(result));
    }
    if payload.received_date > crate::db::customer_accounts::org_today(&tx, ctx.org_id).await? {
        return Err(AppError::UnprocessableEntity(
            "The receipt date cannot be in the future.".into(),
        ));
    }
    let client = crate::db::clients::find_by_id(&tx, ctx.org_id, payload.client_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if client.get("archived_at").is_some_and(|v| !v.is_null()) {
        return Err(AppError::Conflict(
            "Restore the customer before recording an advance.".into(),
        ));
    }
    tx.execute("INSERT INTO customer_credit_receipts (org_id, client_id, currency, amount_minor, received_date, method, notes, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [SqlValue::Integer(ctx.org_id), SqlValue::Integer(payload.client_id), SqlValue::Text(currency), SqlValue::Integer(payload.amount_minor), SqlValue::Text(payload.received_date), SqlValue::Text(payload.method.trim().into()), SqlValue::Text(payload.notes), SqlValue::Integer(ctx.user_id)]).await?;
    let id = tx.last_insert_rowid();
    let audit = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "customer_credit.received",
        AuditCategory::Financial,
        "customer_credit_receipts",
        Some(id),
    )
    .with_metadata(json!({"client_id":payload.client_id,"amount_minor":payload.amount_minor}));
    persist_audit_event(&tx, &audit).await?;
    let result = credit(&tx, ctx.org_id, id).await?;
    super::idempotency::remember(&tx, ctx.org_id, Some(&key), &result).await?;
    tx.commit().await?;
    Ok(Json(result))
}

pub async fn apply(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Path((_org, credit_id)): Path<(i64, i64)>,
    headers: HeaderMap,
    Json(payload): Json<ApplyCredit>,
) -> Result<Json<Value>, AppError> {
    let db = state.conn()?;
    ctx.require_invoice_payments(&db).await?;
    ctx.require_edit()?;
    let key = key(
        &headers,
        &ctx,
        format!(
            "/organizations/{}/customer-credits/{credit_id}/applications",
            ctx.org_id
        ),
        &payload,
    )?;
    if payload.amount_minor <= 0 || payload.amount_minor > MAX_MINOR {
        return Err(AppError::UnprocessableEntity(
            "Enter a valid credit amount.".into(),
        ));
    }
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    if let Some(result) = super::idempotency::replay(&tx, ctx.org_id, Some(&key)).await? {
        tx.commit().await?;
        return Ok(Json(result));
    }
    let receipt = credit(&tx, ctx.org_id, credit_id).await?;
    if receipt.get("reversed_at").is_some_and(|v| !v.is_null()) {
        return Err(AppError::Conflict("This advance has been reversed.".into()));
    }
    if receipt
        .get("available_minor")
        .and_then(Value::as_i64)
        .unwrap_or(0)
        < payload.amount_minor
    {
        return Err(AppError::Conflict(
            "The available credit changed. Reload and try again.".into(),
        ));
    }
    let invoice = find_by_id(&tx, ctx.org_id, payload.invoice_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if invoice.get("kind").and_then(Value::as_str) != Some("invoice")
        || invoice.get("archived_at").is_some_and(|v| !v.is_null())
        || !PAYABLE_STATUSES.contains(&invoice.get("status").and_then(Value::as_str).unwrap_or(""))
    {
        return Err(AppError::Conflict(
            "Select an active issued invoice with an outstanding balance.".into(),
        ));
    }
    if invoice.get("client_id").and_then(Value::as_i64)
        != receipt.get("client_id").and_then(Value::as_i64)
        || normalize_currency(invoice.get("currency").and_then(Value::as_str))
            != normalize_currency(receipt.get("currency").and_then(Value::as_str))
    {
        return Err(AppError::Conflict(
            "The invoice must have the same customer and currency as the advance.".into(),
        ));
    }
    let total = invoice
        .get("total_minor")
        .and_then(Value::as_i64)
        .ok_or_else(|| AppError::Conflict("Invoice total requires review.".into()))?;
    let retention = invoice
        .get("retention_amount_minor")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let paid = get_paid_minor(&tx, ctx.org_id, payload.invoice_id).await?;
    let credited = get_credited_minor(&tx, ctx.org_id, payload.invoice_id).await?;
    let outstanding = total
        .saturating_sub(retention)
        .saturating_sub(paid)
        .saturating_sub(credited)
        .max(0);
    if payload.amount_minor > outstanding {
        return Err(AppError::Conflict(
            "The invoice outstanding balance changed. Reload and try again.".into(),
        ));
    }
    tx.execute("INSERT INTO customer_credit_applications (org_id, credit_id, invoice_id, amount_minor, created_by_user_id) VALUES (?, ?, ?, ?, ?)", [ctx.org_id, credit_id, payload.invoice_id, payload.amount_minor, ctx.user_id]).await?;
    let application_id = tx.last_insert_rowid();
    update_invoice(&tx, ctx.org_id, &invoice, ctx.user_id).await?;
    let audit = AuditEvent::from_context(&audit_ctx.with_org_context(&ctx, None), "customer_credit.applied", AuditCategory::Financial, "documents", Some(payload.invoice_id)).with_metadata(json!({"credit_id":credit_id,"application_id":application_id,"amount_minor":payload.amount_minor}));
    persist_audit_event(&tx, &audit).await?;
    let result = json!({"application_id":application_id,"invoice_id":payload.invoice_id});
    super::idempotency::remember(&tx, ctx.org_id, Some(&key), &result).await?;
    tx.commit().await?;
    Ok(Json(result))
}

pub async fn reverse_application(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Path((_org, credit_id, application_id)): Path<(i64, i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let db = state.conn()?;
    ctx.require_invoice_payments(&db).await?;
    ctx.require_manage()?;
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let receipt = credit(&tx, ctx.org_id, credit_id).await?;
    let mut rows = tx.query("SELECT invoice_id, reversed_at FROM customer_credit_applications WHERE org_id = ? AND credit_id = ? AND id = ?", [ctx.org_id, credit_id, application_id]).await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let invoice_id = row.get::<i64>(0)?;
    let reversed = row.get::<Option<String>>(1)?.is_some();
    while rows.next().await?.is_some() {}
    drop(rows);
    if reversed {
        tx.commit().await?;
        return Ok(Json(json!({"reversed":true})));
    }
    let invoice = find_by_id(&tx, ctx.org_id, invoice_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if crate::db::documents::has_credit_note_surplus(&tx, ctx.org_id, invoice_id).await? {
        return Err(AppError::Conflict("Void the credit note and resolve its customer credit before reversing this application.".into()));
    }
    if invoice.get("archived_at").is_some_and(|v| !v.is_null())
        || matches!(
            invoice.get("status").and_then(Value::as_str),
            Some("void" | "draft")
        )
    {
        return Err(AppError::Conflict(
            "Restore the active invoice before reversing this application.".into(),
        ));
    }
    let mut claims = tx.query("SELECT 1 FROM retention_release_claims WHERE org_id = ? AND source_invoice_id = ? AND state = 'active' LIMIT 1", [ctx.org_id, invoice_id]).await?;
    if claims.next().await?.is_some() {
        return Err(AppError::Conflict(
            "Review the active retention release before reversing this application.".into(),
        ));
    }
    while claims.next().await?.is_some() {}
    drop(claims);
    ensure_no_hold(
        &tx,
        ctx.org_id,
        receipt
            .get("client_id")
            .and_then(Value::as_i64)
            .ok_or(AppError::ResourceNotFound)?,
        credit_id,
        Some(invoice_id),
    )
    .await?;
    tx.execute("UPDATE customer_credit_applications SET reversed_at = datetime('now'), reversed_by_user_id = ? WHERE org_id = ? AND id = ? AND credit_id = ? AND reversed_at IS NULL", [ctx.user_id, ctx.org_id, application_id, credit_id]).await?;
    update_invoice(&tx, ctx.org_id, &invoice, ctx.user_id).await?;
    let audit = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "customer_credit.application_reversed",
        AuditCategory::Financial,
        "documents",
        Some(invoice_id),
    )
    .with_metadata(json!({"credit_id":credit_id,"application_id":application_id}));
    persist_audit_event(&tx, &audit).await?;
    tx.commit().await?;
    Ok(Json(json!({"reversed":true})))
}

pub async fn reverse_receipt(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Path((_org, credit_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let db = state.conn()?;
    ctx.require_invoice_payments(&db).await?;
    ctx.require_manage()?;
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let receipt = credit(&tx, ctx.org_id, credit_id).await?;
    if receipt.get("reversed_at").is_some_and(|v| !v.is_null()) {
        tx.commit().await?;
        return Ok(Json(json!({"reversed":true})));
    }
    if receipt.get("source_kind").and_then(Value::as_str) == Some("credit_note") {
        return Err(AppError::Conflict(
            "Void the originating credit note instead of reversing this credit directly.".into(),
        ));
    }
    ensure_no_hold(
        &tx,
        ctx.org_id,
        receipt
            .get("client_id")
            .and_then(Value::as_i64)
            .ok_or(AppError::ResourceNotFound)?,
        credit_id,
        None,
    )
    .await?;
    if receipt.get("amount_minor").and_then(Value::as_i64)
        != receipt.get("available_minor").and_then(Value::as_i64)
    {
        return Err(AppError::Conflict(
            "Reverse all applications before reversing the advance receipt.".into(),
        ));
    }
    tx.execute("UPDATE customer_credit_receipts SET reversed_at = datetime('now'), reversed_by_user_id = ? WHERE org_id = ? AND id = ? AND reversed_at IS NULL", [ctx.user_id, ctx.org_id, credit_id]).await?;
    let audit = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "customer_credit.receipt_reversed",
        AuditCategory::Financial,
        "customer_credit_receipts",
        Some(credit_id),
    );
    persist_audit_event(&tx, &audit).await?;
    tx.commit().await?;
    Ok(Json(json!({"reversed":true})))
}

#[derive(Deserialize, Serialize)]
pub struct RefundPayload {
    amount_minor: i64,
    refund_date: String,
    method: String,
    #[serde(default)]
    notes: String,
}
#[derive(Deserialize, Serialize)]
pub struct ImportLegacyPayload {
    expected_unapplied_minor: i64,
    #[serde(default)]
    selected_client_id: Option<i64>,
    #[serde(default)]
    confirm_selected_client: bool,
}

pub async fn refunds(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, credit_id)): Path<(i64, i64)>,
    Query(query): Query<ApplicationQuery>,
) -> Result<Json<Value>, AppError> {
    let db = state.conn()?;
    ctx.require_invoice_payments(&db).await?;
    ctx.require_read()?;
    credit(&db, ctx.org_id, credit_id).await?;
    let mut rows = db.query("SELECT id, amount_minor, refund_date, method, notes, created_at, reversed_at FROM customer_credit_refunds WHERE org_id = ? AND credit_id = ? ORDER BY id DESC LIMIT 51 OFFSET ?", [ctx.org_id, credit_id, query.offset.unwrap_or(0).max(0)]).await?;
    let mut data = Vec::new();
    while let Some(row) = rows.next().await? {
        data.push(row_to_json(&row)?);
    }
    let has_more = data.len() > 50;
    data.truncate(50);
    Ok(Json(json!({"data":data,"has_more":has_more})))
}

pub async fn refund(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Path((_org, credit_id)): Path<(i64, i64)>,
    headers: HeaderMap,
    Json(payload): Json<RefundPayload>,
) -> Result<Json<Value>, AppError> {
    let db = state.conn()?;
    ctx.require_invoice_payments(&db).await?;
    ctx.require_manage()?;
    let key = key(
        &headers,
        &ctx,
        format!(
            "/organizations/{}/customer-credits/{credit_id}/refunds",
            ctx.org_id
        ),
        &payload,
    )?;
    if payload.amount_minor <= 0
        || payload.amount_minor > MAX_MINOR
        || chrono::NaiveDate::parse_from_str(&payload.refund_date, "%Y-%m-%d").is_err()
        || payload.refund_date.len() != 10
        || payload.refund_date.starts_with("0000-")
        || payload.method.trim().is_empty()
        || payload.method.len() > 120
        || payload.notes.len() > 2000
    {
        return Err(AppError::UnprocessableEntity(
            "Enter a valid refund amount, date and method.".into(),
        ));
    }
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    if let Some(result) = super::idempotency::replay(&tx, ctx.org_id, Some(&key)).await? {
        tx.commit().await?;
        return Ok(Json(result));
    }
    if payload.refund_date > crate::db::customer_accounts::org_today(&tx, ctx.org_id).await? {
        return Err(AppError::UnprocessableEntity(
            "The refund date cannot be in the future.".into(),
        ));
    }
    let receipt = credit(&tx, ctx.org_id, credit_id).await?;
    if receipt.get("reversed_at").is_some_and(|v| !v.is_null()) {
        return Err(AppError::Conflict(
            "This customer credit has been reversed.".into(),
        ));
    }
    if receipt
        .get("received_date")
        .and_then(Value::as_str)
        .is_none_or(|date| payload.refund_date.as_str() < date)
    {
        return Err(AppError::UnprocessableEntity(
            "The refund date cannot precede the credit date.".into(),
        ));
    }
    if payload.amount_minor
        > receipt
            .get("available_minor")
            .and_then(Value::as_i64)
            .unwrap_or(0)
    {
        return Err(AppError::Conflict(
            "The available credit changed. Reload and try again.".into(),
        ));
    }
    ensure_no_hold(
        &tx,
        ctx.org_id,
        receipt
            .get("client_id")
            .and_then(Value::as_i64)
            .ok_or(AppError::ResourceNotFound)?,
        credit_id,
        None,
    )
    .await?;
    tx.execute("INSERT INTO customer_credit_refunds (org_id, credit_id, amount_minor, refund_date, method, notes, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?, ?)", [SqlValue::Integer(ctx.org_id), SqlValue::Integer(credit_id), SqlValue::Integer(payload.amount_minor), SqlValue::Text(payload.refund_date), SqlValue::Text(payload.method.trim().into()), SqlValue::Text(payload.notes), SqlValue::Integer(ctx.user_id)]).await?;
    let id = tx.last_insert_rowid();
    let audit = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "customer_credit.refunded",
        AuditCategory::Financial,
        "customer_credit_receipts",
        Some(credit_id),
    )
    .with_metadata(json!({"refund_id":id,"amount_minor":payload.amount_minor}));
    persist_audit_event(&tx, &audit).await?;
    let result = json!({"id":id});
    super::idempotency::remember(&tx, ctx.org_id, Some(&key), &result).await?;
    tx.commit().await?;
    Ok(Json(result))
}

pub async fn reverse_refund(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Path((_org, credit_id, refund_id)): Path<(i64, i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let db = state.conn()?;
    ctx.require_invoice_payments(&db).await?;
    ctx.require_manage()?;
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let receipt = credit(&tx, ctx.org_id, credit_id).await?;
    let mut rows = tx.query("SELECT reversed_at FROM customer_credit_refunds WHERE org_id = ? AND credit_id = ? AND id = ?", [ctx.org_id, credit_id, refund_id]).await?;
    let reversed = rows
        .next()
        .await?
        .ok_or(AppError::ResourceNotFound)?
        .get::<Option<String>>(0)?
        .is_some();
    while rows.next().await?.is_some() {}
    drop(rows);
    if reversed {
        tx.commit().await?;
        return Ok(Json(json!({"reversed":true})));
    }
    if receipt.get("reversed_at").is_some_and(|v| !v.is_null()) {
        return Err(AppError::Conflict(
            "This customer credit has been reversed.".into(),
        ));
    }
    ensure_no_hold(
        &tx,
        ctx.org_id,
        receipt
            .get("client_id")
            .and_then(Value::as_i64)
            .ok_or(AppError::ResourceNotFound)?,
        credit_id,
        None,
    )
    .await?;
    tx.execute("UPDATE customer_credit_refunds SET reversed_at = datetime('now'), reversed_by_user_id = ? WHERE org_id = ? AND credit_id = ? AND id = ? AND reversed_at IS NULL", [ctx.user_id, ctx.org_id, credit_id, refund_id]).await?;
    let audit = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "customer_credit.refund_reversed",
        AuditCategory::Financial,
        "customer_credit_receipts",
        Some(credit_id),
    )
    .with_metadata(json!({"refund_id":refund_id}));
    persist_audit_event(&tx, &audit).await?;
    tx.commit().await?;
    Ok(Json(json!({"reversed":true})))
}

/// Link a historical unapplied split-payment balance without changing the payment itself.
pub async fn import_legacy(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Path((_org, payment_id)): Path<(i64, i64)>,
    headers: HeaderMap,
    Json(payload): Json<ImportLegacyPayload>,
) -> Result<Json<Value>, AppError> {
    let db = state.conn()?;
    ctx.require_invoice_payments(&db).await?;
    ctx.require_manage()?;
    let key = key(
        &headers,
        &ctx,
        format!(
            "/organizations/{}/payments/{payment_id}/import-credit",
            ctx.org_id
        ),
        &payload,
    )?;
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    if let Some(result) = super::idempotency::replay(&tx, ctx.org_id, Some(&key)).await? {
        tx.commit().await?;
        return Ok(Json(result));
    }
    let mut prior = tx.query("SELECT id, reversed_at, client_id, currency, amount_minor FROM customer_credit_receipts WHERE org_id = ? AND legacy_payment_id = ?", [ctx.org_id, payment_id]).await?;
    let previous = if let Some(row) = prior.next().await? {
        Some(row_to_json(&row)?)
    } else {
        None
    };
    while prior.next().await?.is_some() {}
    drop(prior);
    if let Some(previous) = &previous
        && previous.get("reversed_at").is_none_or(Value::is_null)
    {
        if previous.get("amount_minor").and_then(Value::as_i64) != Some(payload.expected_unapplied_minor)
            || payload.selected_client_id.is_some_and(|selected| previous.get("client_id").and_then(Value::as_i64) != Some(selected))
        {
            return Err(AppError::Conflict("This payment is already linked to different customer credit. Review its history.".into()));
        }
        let id = previous
            .get("id")
            .and_then(Value::as_i64)
            .ok_or(AppError::ResourceNotFound)?;
        let result = json!({"credit_id":id});
        super::idempotency::remember(&tx, ctx.org_id, Some(&key), &result).await?;
        tx.commit().await?;
        return Ok(Json(result));
    }
    let mut rows = tx.query("SELECT p.unapplied_minor, p.payment_group_id, p.payment_date, p.method, p.archived_at, d.client_id, d.currency FROM invoice_payments p JOIN documents d ON d.org_id = p.org_id AND d.id = p.invoice_id WHERE p.org_id = ? AND p.id = ? AND d.kind = 'invoice'", [ctx.org_id, payment_id]).await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let amount = row.get::<i64>(0)?;
    let group = row
        .get::<Option<String>>(1)?
        .filter(|v| !v.trim().is_empty())
        .ok_or_else(|| AppError::Conflict("This legacy payment needs manual review.".into()))?;
    let date = row.get::<String>(2)?;
    let method = row.get::<String>(3)?;
    let archived = row.get::<Option<String>>(4)?.is_some();
    let original_client = row.get::<Option<i64>>(5)?;
    let client = match original_client {
        Some(id) if payload.selected_client_id.is_none_or(|selected| selected == id) => id,
        None if group.starts_with("stripe:") && payload.confirm_selected_client => payload.selected_client_id.filter(|id| *id > 0).ok_or_else(|| AppError::Conflict("Select and confirm the customer for this online payment surplus.".into()))?,
        _ => return Err(AppError::Conflict("A saved customer is required to import this credit.".into())),
    };
    let currency = normalize_currency(row.get::<Option<String>>(6)?.as_deref())
        .ok_or_else(|| AppError::Conflict("Payment currency requires review.".into()))?;
    while rows.next().await?.is_some() {}
    drop(rows);
    if archived
        || amount <= 0
        || amount > MAX_MINOR
        || amount != payload.expected_unapplied_minor
        || date.len() != 10
        || chrono::NaiveDate::parse_from_str(&date, "%Y-%m-%d").is_err()
    {
        return Err(AppError::Conflict(
            "The payment changed or needs review. Reload it before importing.".into(),
        ));
    }
    let customer = crate::db::clients::find_by_id(&tx, ctx.org_id, client)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if customer.get("archived_at").is_some_and(|v| !v.is_null()) {
        return Err(AppError::Conflict(
            "Restore the customer before importing credit.".into(),
        ));
    }
    let stripe_session = group.strip_prefix("stripe:").map(str::to_string);
    let mut grouped = tx.query("SELECT p.unapplied_minor, p.archived_at, d.client_id, d.currency, d.kind, p.id, p.invoice_id, p.amount_minor, p.payment_date, p.method FROM invoice_payments p JOIN documents d ON d.org_id = p.org_id AND d.id = p.invoice_id WHERE p.org_id = ? AND p.payment_group_id = ?", [SqlValue::Integer(ctx.org_id), SqlValue::Text(group)]).await?;
    let mut balances = 0;
    let mut count = 0;
    let mut entries = Vec::new();
    while let Some(row) = grouped.next().await? {
        count += 1;
        if row.get::<i64>(0)? != 0 {
            balances += 1;
        }
        let entry_amount = row.get::<i64>(7)?;
        if row.get::<Option<String>>(1)?.is_some()
            || row.get::<Option<i64>>(2)? != original_client
            || normalize_currency(row.get::<Option<String>>(3)?.as_deref()).as_deref()
                != Some(currency.as_str())
            || row.get::<String>(4)? != "invoice"
            || entry_amount < 0
            || (entry_amount == 0 && (stripe_session.is_none() || method != "Stripe Card"))
            || row.get::<String>(8)? != date
            || row.get::<String>(9)? != method
        {
            return Err(AppError::Conflict(
                "This split payment has mixed or archived records and needs manual review.".into(),
            ));
        }
        entries.push((row.get::<i64>(5)?, row.get::<i64>(6)?, entry_amount));
    }
    drop(grouped);
    if count == 0 || balances != 1 {
        return Err(AppError::Conflict(
            "This split payment has unexpected balances and needs manual review.".into(),
        ));
    }
    if let Some(session_id) = &stripe_session {
        if count != 1 || method != "Stripe Card" { return Err(AppError::Conflict("This online payment needs manual review.".into())); }
        let (_, invoice_id, applied) = entries[0];
        let mut session = tx.query("SELECT amount_minor, currency, status FROM online_payment_sessions WHERE org_id = ? AND invoice_id = ? AND external_session_id = ?", [SqlValue::Integer(ctx.org_id), SqlValue::Integer(invoice_id), SqlValue::Text(session_id.clone())]).await?;
        let matching = if let Some(row) = session.next().await? {
            row.get::<i64>(0)? == applied.checked_add(amount).unwrap_or(-1)
                && normalize_currency(Some(&row.get::<String>(1)?)).as_deref() == Some(currency.as_str())
                && row.get::<String>(2)? == "completed"
        } else { false };
        while session.next().await?.is_some() {} drop(session);
        if !matching { return Err(AppError::Conflict("This online payment needs manual review.".into())); }
    }
    for (entry_id, invoice_id, entry_amount) in entries {
        for (entity, id) in [("invoice_payments", entry_id), ("documents", invoice_id), ("client", client), ("clients", client)] {
            if crate::db::governance::has_active_legal_hold_tx(&tx, ctx.org_id, entity, Some(id)).await? {
                return Err(AppError::Conflict("This record is under a legal hold.".into()));
            }
        }
        let mut checks = tx.query("SELECT COUNT(*), COALESCE(SUM(CASE WHEN invoice_id = ?3 AND amount_minor = ?4 THEN 1 ELSE 0 END), 0) FROM payment_allocations WHERE org_id = ?1 AND payment_id = ?2", [ctx.org_id, entry_id, invoice_id, entry_amount]).await?;
        let row = checks.next().await?.ok_or(AppError::ResourceNotFound)?;
        let expected_allocations = if entry_amount == 0 && stripe_session.is_some() { 0 } else { 1 };
        if row.get::<i64>(0)? != expected_allocations || row.get::<i64>(1)? != expected_allocations {
            return Err(AppError::Conflict(
                "This split payment has unexpected allocations and needs manual review.".into(),
            ));
        }
        while checks.next().await?.is_some() {}
    }
    let id = if let Some(previous) = previous {
        if previous.get("client_id").and_then(Value::as_i64) != Some(client)
            || previous.get("currency").and_then(Value::as_str) != Some(currency.as_str())
            || previous.get("amount_minor").and_then(Value::as_i64) != Some(amount)
        {
            return Err(AppError::Conflict(
                "The legacy payment changed and needs manual review.".into(),
            ));
        }
        let id = previous
            .get("id")
            .and_then(Value::as_i64)
            .ok_or(AppError::ResourceNotFound)?;
        tx.execute("UPDATE customer_credit_receipts SET reversed_at = NULL, reversed_by_user_id = NULL WHERE org_id = ? AND id = ? AND reversed_at IS NOT NULL", [ctx.org_id,id]).await?;
        id
    } else {
        let note = if stripe_session.is_some() { "Transferred from an online payment surplus" } else { "Imported from a legacy split payment" };
        tx.execute("INSERT INTO customer_credit_receipts (org_id, client_id, currency, amount_minor, received_date, method, notes, created_by_user_id, source_kind, legacy_payment_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'legacy', ?)", [SqlValue::Integer(ctx.org_id), SqlValue::Integer(client), SqlValue::Text(currency), SqlValue::Integer(amount), SqlValue::Text(date), SqlValue::Text(method), SqlValue::Text(note.into()), SqlValue::Integer(ctx.user_id), SqlValue::Integer(payment_id)]).await?;
        tx.last_insert_rowid()
    };
    ensure_no_hold(&tx, ctx.org_id, client, id, None).await?;
    let audit = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "customer_credit.legacy_imported",
        AuditCategory::Financial,
        "customer_credit_receipts",
        Some(id),
    )
    .with_metadata(json!({"payment_id":payment_id,"amount_minor":amount,"client_id":client,"explicit_customer":original_client.is_none()}));
    persist_audit_event(&tx, &audit).await?;
    let result = json!({"credit_id":id});
    super::idempotency::remember(&tx, ctx.org_id, Some(&key), &result).await?;
    tx.commit().await?;
    Ok(Json(result))
}
