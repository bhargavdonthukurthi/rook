use crate::db::documents::{
    DocumentPayload, currency_exponent, derive_invoice_state_with_credit, find_by_id, from_minor,
    get_credited_minor, save_document_with_opts, to_minor, PAYABLE_STATUSES,
};
use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

/// A payment request key and its fingerprint, scoped to the authenticated principal.
#[derive(Debug, Clone)]
pub struct PaymentIdempotency {
    pub principal: String,
    pub key: String,
    pub path: String,
    pub request_hash: String,
}

async fn replay_payment(
    tx: &Connection,
    org_id: i64,
    idempotency: Option<&PaymentIdempotency>,
) -> Result<Option<Value>, AppError> {
    match idempotency {
        Some(key) => crate::db::customer_accounts::lookup_idempotency_key(
            tx, org_id, &key.principal, &key.key, &key.request_hash,
        ).await,
        None => Ok(None),
    }
}

async fn remember_payment(
    tx: &Connection,
    org_id: i64,
    idempotency: Option<&PaymentIdempotency>,
    response: &Value,
) -> Result<(), AppError> {
    if let Some(key) = idempotency {
        tx.execute(
            "INSERT INTO idempotency_keys (org_id, principal, idem_key, method, path, request_hash, status_code, response_json) VALUES (?, ?, ?, 'POST', ?, ?, 200, ?)",
            [LibsqlValue::Integer(org_id), LibsqlValue::Text(key.principal.clone()),
             LibsqlValue::Text(key.key.clone()), LibsqlValue::Text(key.path.clone()),
             LibsqlValue::Text(key.request_hash.clone()), LibsqlValue::Text(response.to_string())],
        ).await?;
    }
    Ok(())
}

fn default_payment_method() -> String {
    "Bank Transfer".to_string()
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct PaymentPayload {
    pub amount: f64,
    pub payment_date: String,
    #[serde(default = "default_payment_method")]
    pub method: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub meta_json: Value,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AllocatePaymentTarget {
    pub invoice_id: i64,
    pub amount: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AllocatePaymentPayload {
    #[serde(default)]
    pub client_id: Option<i64>,
    pub total_amount: f64,
    pub payment_date: String,
    #[serde(default = "default_payment_method")]
    pub method: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub allocations: Vec<AllocatePaymentTarget>,
    #[serde(default)]
    pub meta_json: Value,
}

pub fn derive_invoice_state(
    total_minor: i64,
    retention_minor: i64,
    paid_minor: i64,
    current_status: &str,
) -> (i64, String) {
    derive_invoice_state_with_credit(total_minor, retention_minor, 0, paid_minor, current_status)
}

pub async fn get_paid_minor(
    db: &Connection,
    org_id: i64,
    invoice_id: i64,
) -> Result<i64, AppError> {
    crate::db::documents::get_paid_minor(db, org_id, invoice_id).await
}

async fn get_payment_columns(db: &Connection) -> Result<HashSet<String>, AppError> {
    crate::db::table_columns(db, "invoice_payments").await
}

fn parse_payment_date(raw: &str, name: &str) -> Result<String, AppError> {
    use chrono::Datelike;
    let trimmed = raw.trim();
    let bytes = trimmed.as_bytes();
    let format_ok = bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit());
    let parsed = if format_ok {
        chrono::NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").ok()
    } else {
        None
    };
    let Some(date) = parsed else {
        return Err(AppError::UnprocessableEntity(format!(
            "{name} must be a valid YYYY-MM-DD date."
        )));
    };
    if !(1..=9999).contains(&date.year()) {
        return Err(AppError::UnprocessableEntity(format!(
            "{name} must be between 0001-01-01 and 9999-12-31."
        )));
    }
    Ok(trimmed.to_string())
}

pub async fn list_payments(
    db: &Connection,
    org_id: i64,
    invoice_id: Option<i64>,
    date_from: Option<&str>,
    date_to: Option<&str>,
) -> Result<Vec<Value>, AppError> {
    let from = date_from
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| parse_payment_date(s, "date_from"))
        .transpose()?;
    let to = date_to
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| parse_payment_date(s, "date_to"))
        .transpose()?;
    if let (Some(f), Some(t)) = (&from, &to)
        && f > t
    {
        return Err(AppError::UnprocessableEntity(
            "date_from cannot be after date_to.".to_string(),
        ));
    }

    if let Some(iid) = invoice_id {
        let inv = find_by_id(db, org_id, iid).await?;
        if inv.is_none() {
            return Err(AppError::ResourceNotFound);
        }
        let stmt = db
            .prepare("SELECT p.*, (SELECT d.client_id FROM documents d WHERE d.org_id = p.org_id AND d.id = p.invoice_id) AS client_id, (SELECT r.id FROM customer_credit_receipts r WHERE r.org_id = p.org_id AND r.legacy_payment_id = p.id AND r.reversed_at IS NULL) AS legacy_credit_id FROM invoice_payments p WHERE p.org_id = ? AND p.invoice_id = ? AND p.archived_at IS NULL ORDER BY p.payment_date DESC, p.id DESC")
            .await?;
        let mut rows = stmt
            .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(iid)])
            .await?;
        let mut out = Vec::new();
        while let Some(row) = rows.next().await? {
            out.push(row_to_json(&row)?);
        }
        Ok(out)
    } else {
        let cols = get_payment_columns(db).await?;
        let extra_cols = if cols.contains("unapplied_minor") && cols.contains("payment_group_id") {
            ", p.unapplied_minor, p.payment_group_id, (SELECT r.id FROM customer_credit_receipts r WHERE r.org_id = p.org_id AND r.legacy_payment_id = p.id AND r.reversed_at IS NULL) AS legacy_credit_id"
        } else {
            ""
        };
        let mut where_clauses = vec![
            "p.org_id = ?".to_string(),
            "p.archived_at IS NULL".to_string(),
        ];
        let mut args = vec![LibsqlValue::Integer(org_id)];
        if let Some(f) = from {
            where_clauses.push("SUBSTR(p.payment_date, 1, 10) >= ?".to_string());
            args.push(LibsqlValue::Text(f));
        }
        if let Some(t) = to {
            where_clauses.push("SUBSTR(p.payment_date, 1, 10) <= ?".to_string());
            args.push(LibsqlValue::Text(t));
        }
        let sql = format!(
            "SELECT p.id, p.org_id, p.invoice_id, p.amount, p.amount_minor, p.payment_date, p.method, p.notes{extra_cols}, \
                d.currency, d.client_id, d.reference AS invoice_ref, d.recipient AS client_name \
            FROM invoice_payments p \
            JOIN documents d ON d.id = p.invoice_id AND d.org_id = p.org_id \
            WHERE {} \
            ORDER BY p.payment_date DESC, p.id DESC",
            where_clauses.join(" AND ")
        );
        let stmt = db.prepare(&sql).await?;
        let mut rows = stmt.query(args).await?;
        let mut out = Vec::new();
        while let Some(row) = rows.next().await? {
            out.push(row_to_json(&row)?);
        }
        Ok(out)
    }
}

pub async fn add_payment(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    invoice_id: i64,
    payload: PaymentPayload,
    idempotency: Option<&PaymentIdempotency>,
) -> Result<Value, AppError> {
    if !payload.amount.is_finite() || payload.amount <= 0.0 {
        return Err(AppError::UnprocessableEntity(
            "amount must be greater than 0".to_string(),
        ));
    }

    let payment_date = parse_payment_date(&payload.payment_date, "payment_date")?;
    if payload.method.trim().is_empty() || payload.method.len() > 120 {
        return Err(AppError::UnprocessableEntity("Enter a payment method of at most 120 characters.".into()));
    }
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;

    if let Some(response) = replay_payment(&tx, org_id, idempotency).await? {
        return Ok(response);
    }

    let invoice = match find_by_id(&tx, org_id, invoice_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };

    let kind = invoice.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    if kind != "invoice" {
        return Err(AppError::UnprocessableEntity(
            "Payments are only available for invoices".to_string(),
        ));
    }

    let current_status = invoice
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("draft");
    if !PAYABLE_STATUSES.contains(&current_status)
        || invoice.get("archived_at").is_some_and(|value| !value.is_null())
    {
        return Err(AppError::UnprocessableEntity(
            "Payments can only be recorded on an active issued invoice with an outstanding balance".to_string(),
        ));
    }

    let currency = invoice
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("₹")
        .to_string();
    let exp = currency_exponent(Some(&currency));
    let amount_minor = to_minor(payload.amount, exp);
    if amount_minor <= 0 {
        return Err(AppError::UnprocessableEntity(
            "Payment amount must be at least one minor currency unit".to_string(),
        ));
    }

    let paid = get_paid_minor(&tx, org_id, invoice_id).await?;
    let credited_minor = get_credited_minor(&tx, org_id, invoice_id).await?;
    let total_minor = invoice
        .get("total_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let retention_minor = invoice
        .get("retention_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);

    let max_allowed = (total_minor - retention_minor - credited_minor - paid).max(0);
    if amount_minor > max_allowed {
        return Err(AppError::UnprocessableEntity(
            "Payment amount exceeds the outstanding invoice amount".to_string(),
        ));
    }

    let (balance_minor, new_status) = derive_invoice_state_with_credit(
        total_minor,
        retention_minor,
        credited_minor,
        paid + amount_minor,
        current_status,
    );
    let balance_due = from_minor(balance_minor, exp);
    let actual_amount = from_minor(amount_minor, exp);

    let columns = get_payment_columns(&tx).await?;
    let meta_str = serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());

    let (ins_sql, args) = if columns.contains("meta_json") && columns.contains("amount_minor") {
        (
            "INSERT INTO invoice_payments (org_id, invoice_id, amount, amount_minor, payment_date, method, notes, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            vec![
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(invoice_id),
                LibsqlValue::Real(actual_amount),
                LibsqlValue::Integer(amount_minor),
                LibsqlValue::Text(payment_date.clone()),
                LibsqlValue::Text(payload.method.clone()),
                LibsqlValue::Text(payload.notes.clone()),
                LibsqlValue::Text(meta_str),
            ],
        )
    } else if columns.contains("amount_minor") {
        (
            "INSERT INTO invoice_payments (org_id, invoice_id, amount, amount_minor, payment_date, method, notes) VALUES (?, ?, ?, ?, ?, ?, ?)",
            vec![
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(invoice_id),
                LibsqlValue::Real(actual_amount),
                LibsqlValue::Integer(amount_minor),
                LibsqlValue::Text(payment_date.clone()),
                LibsqlValue::Text(payload.method.clone()),
                LibsqlValue::Text(payload.notes.clone()),
            ],
        )
    } else {
        (
            "INSERT INTO invoice_payments (org_id, invoice_id, amount, payment_date, method, notes) VALUES (?, ?, ?, ?, ?, ?)",
            vec![
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(invoice_id),
                LibsqlValue::Real(actual_amount),
                LibsqlValue::Text(payment_date.clone()),
                LibsqlValue::Text(payload.method.clone()),
                LibsqlValue::Text(payload.notes.clone()),
            ],
        )
    };

    tx.execute(ins_sql, args).await?;
    let payment_id = tx.last_insert_rowid();

    // Update document balance_due and status atomically
    tx.execute(
        "UPDATE documents SET balance_due = ?, balance_due_minor = ?, status = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Real(balance_due),
            LibsqlValue::Integer(balance_minor),
            LibsqlValue::Text(new_status.clone()),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(invoice_id),
        ],
    )
    .await?;

    emit_event(
        &tx,
        org_id,
        "payment.recorded",
        "documents",
        invoice_id,
        Some(&json!({
            "amount": actual_amount,
            "amount_minor": amount_minor,
            "currency": currency,
            "method": payload.method
        })),
        Some(user_id),
    )
    .await?;

    if new_status != current_status {
        emit_event(
            &tx,
            org_id,
            "document.status_changed",
            "documents",
            invoice_id,
            Some(&json!({
                "from": current_status,
                "to": new_status
            })),
            Some(user_id),
        )
        .await?;
    }

    let p_stmt = tx
        .prepare("SELECT * FROM invoice_payments WHERE org_id = ? AND id = ?")
        .await?;
    let mut p_rows = p_stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(payment_id)])
        .await?;
    let response = match p_rows.next().await? {
        Some(row) => row_to_json(&row)?,
        None => return Err(AppError::ResourceNotFound),
    };
    while p_rows.next().await?.is_some() {}
    drop(p_rows);
    drop(p_stmt);
    remember_payment(&tx, org_id, idempotency, &response).await?;
    tx.commit().await?;
    Ok(response)
}

pub async fn reverse_payment(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payment_id: i64,
) -> Result<(), AppError> {
    reverse_payment_with_audit(db, org_id, user_id, payment_id, None).await
}

pub async fn reverse_payment_with_audit(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payment_id: i64,
    audit_ctx: Option<&crate::audit::AuditContext>,
) -> Result<(), AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;

    let payment = {
        let p_stmt = tx
            .prepare("SELECT * FROM invoice_payments WHERE org_id = ? AND id = ?")
            .await?;
        let mut p_rows = p_stmt
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(payment_id),
            ])
            .await?;
        match p_rows.next().await? {
            Some(r) => row_to_json(&r)?,
            None => return Err(AppError::ResourceNotFound),
        }
    };

    if payment.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::Conflict(
            "Archive this payment before reversing it.".into(),
        ));
    }
    if payment
        .get("payment_group_id")
        .and_then(Value::as_str)
        .is_some_and(|id| !id.is_empty())
        || payment
            .get("unapplied_minor")
            .and_then(Value::as_i64)
            .unwrap_or(0)
            != 0
    {
        return Err(AppError::Conflict(
            "Grouped payments cannot be reversed individually.".into(),
        ));
    }
    if crate::db::references::has_references(
        &tx,
        org_id,
        payment_id,
        &["payment_id"],
        &["payment_allocations", "payment_reversals"],
    )
    .await?
    {
        return Err(AppError::Conflict(
            "This payment is linked to protected records and cannot be reversed here.".into(),
        ));
    }
    let mut allocation_rows = tx
        .query(
            "SELECT * FROM payment_allocations WHERE org_id = ? AND payment_id = ? ORDER BY id",
            [org_id, payment_id],
        )
        .await?;
    let mut allocations = Vec::new();
    while let Some(row) = allocation_rows.next().await? {
        allocations.push(row_to_json(&row)?);
    }
    drop(allocation_rows);

    let invoice_id = payment
        .get("invoice_id")
        .and_then(|v| v.as_i64())
        .ok_or(AppError::ResourceNotFound)?;

    if crate::db::documents::has_credit_note_surplus(&tx, org_id, invoice_id).await? {
        return Err(AppError::Conflict("Void the credit note and resolve its customer credit before reversing this payment.".into()));
    }

    let invoice = match find_by_id(&tx, org_id, invoice_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };

    if invoice
        .get("archived_at")
        .is_some_and(|value| !value.is_null())
    {
        return Err(AppError::Conflict(
            "Restore the invoice before reversing its payment.".into(),
        ));
    }

    let currency = invoice
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("₹")
        .to_string();
    let exp = currency_exponent(Some(&currency));

    let total_minor = invoice
        .get("total_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let retention_minor = invoice
        .get("retention_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let current_status = invoice
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("draft");

    let curr_paid = get_paid_minor(&tx, org_id, invoice_id).await?;
    let credited_minor = get_credited_minor(&tx, org_id, invoice_id).await?;
    let payment_amount_minor = payment
        .get("amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or_else(|| {
            let amt = payment
                .get("amount")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            to_minor(amt, exp)
        });

    let paid_after = (curr_paid - payment_amount_minor).max(0);
    let (balance_minor, new_status) = derive_invoice_state_with_credit(
        total_minor,
        retention_minor,
        credited_minor,
        paid_after,
        current_status,
    );
    let balance_due = from_minor(balance_minor, exp);

    tx.execute(
        "INSERT INTO payment_reversals (org_id, payment_id, invoice_id, amount_minor, currency, payment_json, allocations_json, reversed_by_user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [LibsqlValue::Integer(org_id), LibsqlValue::Integer(payment_id), LibsqlValue::Integer(invoice_id), LibsqlValue::Integer(payment_amount_minor), LibsqlValue::Text(currency.clone()), LibsqlValue::Text(payment.to_string()), LibsqlValue::Text(Value::Array(allocations).to_string()), LibsqlValue::Integer(user_id)],
    ).await?;
    tx.execute(
        "DELETE FROM payment_allocations WHERE org_id = ? AND payment_id = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(payment_id),
        ],
    )
    .await?;

    let deleted = tx
        .execute(
            "DELETE FROM invoice_payments WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(payment_id),
            ],
        )
        .await?;
    if deleted != 1 {
        return Err(AppError::ResourceNotFound);
    }

    tx.execute(
        "UPDATE documents SET balance_due = ?, balance_due_minor = ?, status = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Real(balance_due),
            LibsqlValue::Integer(balance_minor),
            LibsqlValue::Text(new_status.clone()),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(invoice_id),
        ],
    )
    .await?;

    if let Some(actx) = audit_ctx {
        let ev = crate::audit::AuditEvent::from_context(
            actx,
            "payment.reversed",
            crate::audit::AuditCategory::Financial,
            "documents",
            Some(invoice_id),
        )
        .with_metadata(json!({
            "payment_id": payment_id,
            "amount_minor": payment_amount_minor,
        }));
        crate::audit::persist_audit_event(&tx, &ev).await?;
    } else {
        emit_event(
            &tx,
            org_id,
            "payment.reversed",
            "documents",
            invoice_id,
            Some(&json!({
                "amount": payment.get("amount").and_then(|v| v.as_f64()).unwrap_or(0.0),
                "amount_minor": payment_amount_minor,
            })),
            Some(user_id),
        )
        .await?;
    }

    if new_status != current_status {
        emit_event(
            &tx,
            org_id,
            "document.status_changed",
            "documents",
            invoice_id,
            Some(&json!({
                "from": current_status,
                "to": new_status
            })),
            Some(user_id),
        )
        .await?;
    }

    tx.commit().await?;

    Ok(())
}

pub async fn release_retention(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    invoice_id: i64,
    mut payload: DocumentPayload,
) -> Result<Value, AppError> {
    let meta_ret_pct = payload
        .meta_json
        .as_object()
        .and_then(|m| m.get("retention_percent"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    if payload.kind != "invoice" || payload.retention_percent != 0.0 || meta_ret_pct != 0.0 {
        return Err(AppError::UnprocessableEntity(
            "Retention release must be a zero-retention invoice".to_string(),
        ));
    }

    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;

    let original = match find_by_id(&tx, org_id, invoice_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };

    let original_status = original.get("status").and_then(Value::as_str).unwrap_or("draft");
    if original.get("kind").and_then(Value::as_str) != Some("invoice")
        || original.get("archived_at").is_some_and(|value| !value.is_null())
        || !matches!(original_status, "paid" | "paid_retention")
    {
        return Err(AppError::Conflict("Retention can only be released from an active settled invoice.".into()));
    }
    let original_client = original.get("client_id").and_then(Value::as_i64);
    if payload.client_id.is_some() && payload.client_id != original_client {
        return Err(AppError::UnprocessableEntity("The retention invoice must use the original customer.".into()));
    }
    payload.client_id = original_client;
    let original_currency = original.get("currency").and_then(Value::as_str).unwrap_or("AED");
    if payload.currency.as_deref().is_some_and(|currency| !currency.trim().eq_ignore_ascii_case(original_currency.trim())) {
        return Err(AppError::UnprocessableEntity("The retention invoice must use the original currency.".into()));
    }
    payload.currency = Some(original_currency.to_string());
    payload.recipient = original.get("recipient").and_then(Value::as_str).map(str::to_owned);
    payload.client_email = original.get("client_email").and_then(Value::as_str).unwrap_or("").to_string();
    payload.client_address = original.get("client_address").and_then(Value::as_str).unwrap_or("").to_string();

    if payload.contract_id.is_none() {
        payload.contract_id = original.get("contract_id").and_then(|v| v.as_i64());
    }
    if payload.project_id.is_none() {
        payload.project_id = original.get("project_id").and_then(|v| v.as_i64());
    }

    let orig_tax_minor = original
        .get("tax_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let orig_tax_pct = original
        .get("tax_percent")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let line_has_tax = match &payload.items_json {
        Value::Array(items) => items.iter().any(|item| {
            item.get("taxRate")
                .or_else(|| item.get("tax_rate"))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0)
                > 0.0
        }),
        Value::String(s) => serde_json::from_str::<Vec<Value>>(s)
            .ok()
            .is_some_and(|items| {
                items.iter().any(|item| {
                    item.get("taxRate")
                        .or_else(|| item.get("tax_rate"))
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0)
                        > 0.0
                })
            }),
        _ => false,
    };
    if (orig_tax_minor > 0 || orig_tax_pct > 0.0) && (payload.tax_percent > 0.0 || line_has_tax) {
        return Err(AppError::UnprocessableEntity(
            "Original invoice already charged VAT on the full certified value; retention release must have 0% VAT to avoid charging VAT twice."
                .to_string(),
        ));
    }

    // Strip stale retention settings from meta_json and mark explicitly as retention release
    // so downstream saves never re-deduct retention via meta_json fallback.
    let mut meta = match payload.meta_json {
        Value::Object(m) => m,
        _ => serde_json::Map::new(),
    };
    meta.remove("retention_percent");
    meta.remove("retention_status");
    meta.remove("retention_release_date");
    if let Some(original_meta) = original.get("meta_json").and_then(Value::as_object) {
        for key in ["client_tax_id", "client_display_name", "salutation"] {
            if let Some(value) = original_meta.get(key) {
                meta.insert(key.to_string(), value.clone());
            } else {
                meta.remove(key);
            }
        }
    }
    meta.insert("is_retention_release".to_string(), json!(true));
    meta.insert(
        "retention_release_for_invoice_id".to_string(),
        json!(invoice_id),
    );
    payload.meta_json = Value::Object(meta);

    let kind = original.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    let retention_amt = original
        .get("retention_amount")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let retention_status = original
        .get("retention_status")
        .and_then(|v| v.as_str())
        .unwrap_or("held");
    if kind != "invoice" || retention_amt <= 0.0 {
        return Err(AppError::UnprocessableEntity(
            "Invoice has no retention to release".to_string(),
        ));
    }
    if retention_status == "released" {
        return Err(AppError::Conflict(
            "Retention has already been released".to_string(),
        ));
    }

    let exp = currency_exponent(Some(original_currency));
    let original_total = original.get("total_minor").and_then(Value::as_i64).unwrap_or_else(|| to_minor(original.get("total").and_then(Value::as_f64).unwrap_or(0.0), exp));
    let retained = original.get("retention_amount_minor").and_then(Value::as_i64).unwrap_or_else(|| to_minor(retention_amt, exp));
    let paid = get_paid_minor(&tx, org_id, invoice_id).await?;
    let credited = get_credited_minor(&tx, org_id, invoice_id).await?;
    let remaining = original_total.saturating_sub(paid).saturating_sub(credited).max(0);
    if remaining <= 0 || remaining > retained {
        return Err(AppError::Conflict("There is no eligible retained balance to release.".into()));
    }
    let saved_invoice = save_document_with_opts(&tx, org_id, payload, None, user_id, true).await?;
    if saved_invoice.get("total_minor").and_then(Value::as_i64) != Some(remaining) {
        return Err(AppError::UnprocessableEntity("The retention invoice total must equal the remaining retained balance.".into()));
    }

    emit_event(
        &tx, org_id, "retention.release_draft_created", "documents", invoice_id,
        Some(&json!({ "release_invoice_id": saved_invoice.get("id"), "retention_amount": retention_amt })), Some(user_id),
    ).await?;

    tx.commit().await?;

    let updated_orig = find_by_id(db, org_id, invoice_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;

    Ok(json!({
        "invoice": saved_invoice,
        "original_invoice": updated_orig
    }))
}

pub async fn get_invoice_summary(db: &Connection, org_id: i64) -> Result<Value, AppError> {
    // Currency is part of the grouping: minor units from different currencies
    // must never be added together or presented as an organization-wide total.
    let sql = r#"
        SELECT COALESCE(NULLIF(TRIM(d.currency), ''), NULLIF(TRIM(o.currency), ''), 'UNKNOWN') AS currency,
            COALESCE(SUM(CASE WHEN d.status NOT IN ('paid', 'draft', 'open', 'pending_approval', 'void') AND COALESCE(d.balance_due_minor, 0) > 0 THEN d.balance_due_minor ELSE 0 END), 0) AS total_outstanding_minor,
            COALESCE(SUM(CASE WHEN d.status NOT IN ('paid', 'draft', 'open', 'pending_approval', 'void') AND COALESCE(d.balance_due_minor, 0) > 0 AND d.due_date IS NOT NULL AND date(substr(d.due_date, 1, 10)) < date(?1) THEN d.balance_due_minor ELSE 0 END), 0) AS overdue_minor,
            COALESCE(SUM(CASE WHEN d.status NOT IN ('paid', 'draft', 'open', 'pending_approval', 'void') AND COALESCE(d.balance_due_minor, 0) > 0 AND date(substr(d.due_date, 1, 10)) = date(?1) THEN d.balance_due_minor ELSE 0 END), 0) AS due_today_minor,
            COALESCE(SUM(CASE WHEN d.status NOT IN ('paid', 'draft', 'open', 'pending_approval', 'void') AND COALESCE(d.balance_due_minor, 0) > 0 AND date(substr(d.due_date, 1, 10)) > date(?1) AND date(substr(d.due_date, 1, 10)) <= date(?1, '+30 days') THEN d.balance_due_minor ELSE 0 END), 0) AS due_within_30_days_minor,
            COALESCE(SUM(CASE WHEN d.status = 'paid' AND julianday(substr(d.updated_at, 1, 19)) >= julianday(substr(d.issue_date, 1, 19)) THEN CAST(julianday(substr(d.updated_at, 1, 19)) - julianday(substr(d.issue_date, 1, 19)) AS INTEGER) ELSE 0 END), 0) AS total_days,
            COALESCE(SUM(CASE WHEN d.status = 'paid' AND julianday(substr(d.updated_at, 1, 19)) >= julianday(substr(d.issue_date, 1, 19)) THEN 1 ELSE 0 END), 0) AS paid_count
        FROM documents d JOIN orgs o ON o.id = d.org_id
        WHERE d.org_id = ?2 AND d.kind = 'invoice' AND d.archived_at IS NULL
        GROUP BY COALESCE(NULLIF(TRIM(d.currency), ''), NULLIF(TRIM(o.currency), ''), 'UNKNOWN')
        ORDER BY currency
    "#;
    let today = crate::db::customer_accounts::org_today(db, org_id).await?;
    let mut rows = db.query(sql, [LibsqlValue::Text(today), LibsqlValue::Integer(org_id)]).await?;
    let mut groups = Vec::new();
    while let Some(row) = rows.next().await? {
        let currency = row.get::<String>(0)?;
        let paid_count = row.get::<i64>(6)?;
        let total_days = row.get::<i64>(5)?;
        groups.push(json!({
            "currency": currency,
            "total_outstanding_minor": row.get::<i64>(1)?,
            "overdue_minor": row.get::<i64>(2)?,
            "due_today_minor": row.get::<i64>(3)?,
            "due_within_30_days_minor": row.get::<i64>(4)?,
            "avg_days_to_pay": if paid_count > 0 { total_days as f64 / paid_count as f64 } else { 0.0 },
        }));
    }
    Ok(json!({ "groups": groups }))
}

pub async fn allocate_multi_invoice_payment(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payload: AllocatePaymentPayload,
    idempotency: Option<&PaymentIdempotency>,
) -> Result<Value, AppError> {
    if !payload.total_amount.is_finite() || payload.total_amount <= 0.0 {
        return Err(AppError::UnprocessableEntity(
            "total_amount must be greater than 0".to_string(),
        ));
    }
    if payload.allocations.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Select at least one invoice to allocate this payment".to_string(),
        ));
    }
    let client_id = payload.client_id.filter(|id| *id > 0).ok_or_else(|| {
        AppError::UnprocessableEntity("Select a saved customer for a split payment".to_string())
    })?;

    let mut seen_invoices = HashSet::new();
    for target in &payload.allocations {
        if !target.amount.is_finite() || target.amount <= 0.0 {
            return Err(AppError::UnprocessableEntity(
                "Each invoice allocation amount must be greater than 0".to_string(),
            ));
        }
        if !seen_invoices.insert(target.invoice_id) {
            return Err(AppError::UnprocessableEntity(
                "Duplicate invoice_id in payment allocations".to_string(),
            ));
        }
    }

    let payment_date = parse_payment_date(&payload.payment_date, "payment_date")?;
    if payload.method.trim().is_empty() || payload.method.len() > 120 {
        return Err(AppError::UnprocessableEntity("Enter a payment method of at most 120 characters.".into()));
    }
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;

    if let Some(response) = replay_payment(&tx, org_id, idempotency).await? {
        return Ok(response);
    }

    if crate::db::clients::find_by_id(&tx, org_id, client_id)
        .await?
        .is_none()
    {
        return Err(AppError::ResourceNotFound);
    }

    let columns = get_payment_columns(&tx).await?;
    let mut common_currency: Option<String> = None;
    let mut prepared: Vec<(i64, Value, i64, i64, i64, i64, i64)> = Vec::new();

    for target in &payload.allocations {
        let invoice = match find_by_id(&tx, org_id, target.invoice_id).await? {
            Some(doc) => doc,
            None => return Err(AppError::ResourceNotFound),
        };
        let kind = invoice.get("kind").and_then(|v| v.as_str()).unwrap_or("");
        if kind != "invoice" {
            return Err(AppError::UnprocessableEntity(
                "Payments can only be allocated to invoices".to_string(),
            ));
        }
        let status = invoice
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("draft");
        if !PAYABLE_STATUSES.contains(&status)
            || invoice.get("archived_at").is_some_and(|value| !value.is_null())
        {
            return Err(AppError::UnprocessableEntity(
                "Payments can only be allocated to active issued invoices with outstanding balances".to_string(),
            ));
        }
        if invoice.get("client_id").and_then(|v| v.as_i64()) != Some(client_id) {
            return Err(AppError::UnprocessableEntity(
                "All allocated invoices must belong to the selected client".to_string(),
            ));
        }
        let inv_currency = invoice
            .get("currency")
            .and_then(|v| v.as_str())
            .unwrap_or("AED")
            .to_string();
        if let Some(ref existing_cur) = common_currency {
            if existing_cur != &inv_currency {
                return Err(AppError::UnprocessableEntity(
                    "All allocated invoices in one payment must share the same currency"
                        .to_string(),
                ));
            }
        } else {
            common_currency = Some(inv_currency.clone());
        }

        let exp = currency_exponent(Some(&inv_currency));
        let alloc_minor = to_minor(target.amount, exp);
        if alloc_minor <= 0 {
            return Err(AppError::UnprocessableEntity(
                "Each allocation must be at least one minor currency unit".to_string(),
            ));
        }
        let paid = get_paid_minor(&tx, org_id, target.invoice_id).await?;
        let credited_minor = get_credited_minor(&tx, org_id, target.invoice_id).await?;
        let total_minor = invoice
            .get("total_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let retention_minor = invoice
            .get("retention_amount_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let max_allowed = (total_minor - retention_minor - credited_minor - paid).max(0);
        if alloc_minor > max_allowed {
            let inv_ref = invoice
                .get("reference")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            return Err(AppError::UnprocessableEntity(format!(
                "Allocation for {} exceeds its outstanding balance",
                inv_ref
            )));
        }

        prepared.push((
            target.invoice_id,
            invoice,
            alloc_minor,
            paid,
            credited_minor,
            total_minor,
            retention_minor,
        ));
    }

    let currency = common_currency.unwrap_or_else(|| "AED".to_string());
    let exp = currency_exponent(Some(&currency));
    let total_received_minor = to_minor(payload.total_amount, exp);
    let allocated_total_minor = prepared.iter().try_fold(0_i64, |sum, item| sum.checked_add(item.2))
        .ok_or_else(|| AppError::UnprocessableEntity("Allocated total is too large".to_string()))?;
    if allocated_total_minor > total_received_minor {
        return Err(AppError::UnprocessableEntity(
            "Allocated sum cannot exceed total payment amount".to_string(),
        ));
    }
    let unapplied_minor = total_received_minor - allocated_total_minor;
    if unapplied_minor != 0 {
        return Err(AppError::UnprocessableEntity(
            "Allocate the entire payment here; record any additional amount as a customer advance.".to_string(),
        ));
    }
    let group_id = format!("PAY-{}", uuid::Uuid::new_v4());
    let meta_str = serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());

    let mut created_payments = Vec::new();
    let mut allocation_rows = Vec::new();

    for (
        idx,
        (invoice_id, invoice, alloc_minor, paid, credited_minor, total_minor, retention_minor),
    ) in prepared.into_iter().enumerate()
    {
        let current_status = invoice
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("draft");
        let (balance_minor, new_status) = derive_invoice_state_with_credit(
            total_minor,
            retention_minor,
            credited_minor,
            paid + alloc_minor,
            current_status,
        );
        let balance_due = from_minor(balance_minor, exp);
        let actual_amount = from_minor(alloc_minor, exp);
        let row_unapplied = if idx == 0 { unapplied_minor } else { 0 };

        if columns.contains("unapplied_minor") && columns.contains("payment_group_id") {
            tx.execute(
                "INSERT INTO invoice_payments (org_id, invoice_id, amount, amount_minor, payment_date, method, notes, meta_json, unapplied_minor, payment_group_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(invoice_id),
                    LibsqlValue::Real(actual_amount),
                    LibsqlValue::Integer(alloc_minor),
                    LibsqlValue::Text(payment_date.clone()),
                    LibsqlValue::Text(payload.method.clone()),
                    LibsqlValue::Text(payload.notes.clone()),
                    LibsqlValue::Text(meta_str.clone()),
                    LibsqlValue::Integer(row_unapplied),
                    LibsqlValue::Text(group_id.clone()),
                ],
            )
            .await?;
        } else {
            tx.execute(
                "INSERT INTO invoice_payments (org_id, invoice_id, amount, amount_minor, payment_date, method, notes, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(invoice_id),
                    LibsqlValue::Real(actual_amount),
                    LibsqlValue::Integer(alloc_minor),
                    LibsqlValue::Text(payment_date.clone()),
                    LibsqlValue::Text(payload.method.clone()),
                    LibsqlValue::Text(payload.notes.clone()),
                    LibsqlValue::Text(meta_str.clone()),
                ],
            )
            .await?;
        }
        let payment_id = tx.last_insert_rowid();

        tx
            .execute(
                "INSERT INTO payment_allocations (org_id, payment_id, invoice_id, amount_minor) VALUES (?, ?, ?, ?)",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(payment_id),
                    LibsqlValue::Integer(invoice_id),
                    LibsqlValue::Integer(alloc_minor),
                ],
            )
            .await?;

        tx.execute(
            "UPDATE documents SET balance_due = ?, balance_due_minor = ?, status = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Real(balance_due),
                LibsqlValue::Integer(balance_minor),
                LibsqlValue::Text(new_status.clone()),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(invoice_id),
            ],
        )
        .await?;

        emit_event(
            &tx,
            org_id,
            "payment.recorded",
            "documents",
            invoice_id,
            Some(&json!({
                "amount": actual_amount,
                "amount_minor": alloc_minor,
                "currency": currency,
                "method": payload.method,
                "payment_group_id": group_id,
            })),
            Some(user_id),
        )
        .await?;

        if new_status != current_status {
            emit_event(
                &tx,
                org_id,
                "document.status_changed",
                "documents",
                invoice_id,
                Some(&json!({ "from": current_status, "to": new_status })),
                Some(user_id),
            )
            .await?;
        }

        created_payments.push(json!({
            "payment_id": payment_id,
            "invoice_id": invoice_id,
            "invoice_ref": invoice.get("reference"),
            "amount": actual_amount,
            "amount_minor": alloc_minor,
            "new_status": new_status,
            "balance_due_minor": balance_minor,
        }));
        allocation_rows.push(json!({
            "payment_id": payment_id,
            "invoice_id": invoice_id,
            "amount_minor": alloc_minor,
        }));
    }

    let response = json!({
        "payment_group_id": group_id,
        "currency": currency,
        "total_minor": total_received_minor,
        "allocated_minor": allocated_total_minor,
        "unapplied_minor": unapplied_minor,
        "payments": created_payments,
        "allocations": allocation_rows,
    });
    remember_payment(&tx, org_id, idempotency, &response).await?;
    tx.commit().await?;
    Ok(response)
}

pub async fn list_payment_allocations(
    db: &Connection,
    org_id: i64,
    payment_id: i64,
) -> Result<Value, AppError> {
    let mut rows = db
        .query(
            "SELECT * FROM invoice_payments WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(payment_id),
            ],
        )
        .await?;
    let payment = match rows.next().await? {
        Some(r) => row_to_json(&r)?,
        None => return Err(AppError::ResourceNotFound),
    };
    let group_id = payment
        .get("payment_group_id")
        .and_then(|v| v.as_str())
        .map(String::from);

    let mut alloc_list = Vec::new();
    if let Some(ref gid) = group_id {
        let mut g_rows = db
            .query(
                "SELECT p.id AS payment_id, p.invoice_id, p.amount_minor, p.unapplied_minor, \
                 d.reference AS invoice_ref, d.currency, d.total_minor, d.balance_due_minor \
                 FROM invoice_payments p JOIN documents d ON d.id = p.invoice_id \
                 WHERE p.org_id = ? AND p.payment_group_id = ? ORDER BY p.id ASC",
                [LibsqlValue::Integer(org_id), LibsqlValue::Text(gid.clone())],
            )
            .await?;
        while let Some(r) = g_rows.next().await? {
            alloc_list.push(row_to_json(&r)?);
        }
    } else {
        let mut a_rows = db
            .query(
                "SELECT a.payment_id, a.invoice_id, a.amount_minor, d.reference AS invoice_ref, d.currency \
                 FROM payment_allocations a JOIN documents d ON d.id = a.invoice_id \
                 WHERE a.org_id = ? AND a.payment_id = ? ORDER BY a.id ASC",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(payment_id),
                ],
            )
            .await?;
        while let Some(r) = a_rows.next().await? {
            alloc_list.push(row_to_json(&r)?);
        }
    }

    Ok(json!({
        "payment": payment,
        "payment_group_id": group_id,
        "allocations": alloc_list,
    }))
}

/// Reverse every allocation from a split payment in one transaction. The caller
/// must explicitly choose the group action after archiving all its entries.
pub async fn reverse_payment_group_with_audit(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payment_id: i64,
    audit_ctx: &crate::audit::AuditContext,
) -> Result<(), AppError> {
    let tx = db.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    let mut selected = tx.query(
        "SELECT payment_group_id FROM invoice_payments WHERE org_id = ? AND id = ? AND archived_at IS NOT NULL",
        [org_id, payment_id],
    ).await?;
    let group_id = match selected.next().await? {
        Some(row) => row.get::<Option<String>>(0)?.filter(|id| !id.trim().is_empty()),
        None => None,
    }.ok_or_else(|| AppError::Conflict("Select an archived split payment to reverse.".into()))?;
    drop(selected);

    let mut rows = tx.query(
        "SELECT * FROM invoice_payments WHERE org_id = ? AND payment_group_id = ? ORDER BY id",
        [LibsqlValue::Integer(org_id), LibsqlValue::Text(group_id.clone())],
    ).await?;
    let mut payments = Vec::new();
    while let Some(row) = rows.next().await? {
        payments.push(row_to_json(&row)?);
    }
    drop(rows);
    if payments.is_empty() {
        return Err(AppError::ResourceNotFound);
    }

    // Validate the entire group before changing any row, including protected
    // external references and the invoices that will be recalculated.
    let catalog = crate::db::references::ReferenceCatalog::load(&tx).await?;
    let mut prepared = Vec::new();
    for payment in payments {
        let id = payment.get("id").and_then(Value::as_i64).ok_or(AppError::ResourceNotFound)?;
        let invoice_id = payment.get("invoice_id").and_then(Value::as_i64).ok_or(AppError::ResourceNotFound)?;
        if crate::db::documents::has_credit_note_surplus(&tx, org_id, invoice_id).await? {
            return Err(AppError::Conflict("Void the credit note and resolve its customer credit before reversing this payment.".into()));
        }
        if payment.get("archived_at").is_none_or(Value::is_null) {
            return Err(AppError::Conflict("Archive every entry in this split payment before reversing the group.".into()));
        }
        if payment.get("unapplied_minor").and_then(Value::as_i64).unwrap_or(0) != 0 {
            let mut linked = tx.query("SELECT 1 FROM customer_credit_receipts WHERE org_id = ? AND legacy_payment_id = ? AND reversed_at IS NOT NULL", [org_id, id]).await?;
            if linked.next().await?.is_none() { return Err(AppError::Conflict("Transfer and reverse the unapplied credit before reversing this split payment.".into())); }
            while linked.next().await?.is_some() {} drop(linked);
        }
        if catalog.has_references(&tx, org_id, id, &["payment_id"], &["payment_allocations", "payment_reversals"]).await? {
            return Err(AppError::Conflict("This split payment has protected linked records.".into()));
        }
        let invoice = find_by_id(&tx, org_id, invoice_id).await?.ok_or(AppError::ResourceNotFound)?;
        if invoice.get("kind").and_then(Value::as_str) != Some("invoice")
            || invoice.get("archived_at").is_some_and(|v| !v.is_null())
            || invoice.get("status").and_then(Value::as_str) == Some("void")
        {
            return Err(AppError::Conflict("Restore each active invoice before reversing this split payment.".into()));
        }
        let currency = invoice.get("currency").and_then(Value::as_str).unwrap_or("AED").to_string();
        let amount = payment.get("amount_minor").and_then(Value::as_i64).unwrap_or(0);
        if amount <= 0 {
            return Err(AppError::Conflict("This split payment has an invalid amount and needs manual review.".into()));
        }
        let mut allocations = tx.query(
            "SELECT * FROM payment_allocations WHERE org_id = ? AND payment_id = ? ORDER BY id",
            [org_id, id],
        ).await?;
        let mut allocation_history = Vec::new();
        while let Some(row) = allocations.next().await? {
            allocation_history.push(row_to_json(&row)?);
        }
        drop(allocations);
        if allocation_history.len() != 1
            || allocation_history[0].get("invoice_id").and_then(Value::as_i64) != Some(invoice_id)
            || allocation_history[0].get("amount_minor").and_then(Value::as_i64) != Some(amount)
        {
            return Err(AppError::Conflict("This split payment has unexpected allocations and needs manual review.".into()));
        }
        prepared.push((id, invoice_id, amount, currency, payment, allocation_history));
    }

    for (id, invoice_id, amount, currency, payment, allocations) in prepared {
        tx.execute(
            "INSERT INTO payment_reversals (org_id, payment_id, invoice_id, amount_minor, currency, payment_json, allocations_json, reversed_by_user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(id), LibsqlValue::Integer(invoice_id), LibsqlValue::Integer(amount), LibsqlValue::Text(currency), LibsqlValue::Text(payment.to_string()), LibsqlValue::Text(Value::Array(allocations).to_string()), LibsqlValue::Integer(user_id)],
        ).await?;
        tx.execute("DELETE FROM payment_allocations WHERE org_id = ? AND payment_id = ?", [org_id, id]).await?;
        if tx.execute("DELETE FROM invoice_payments WHERE org_id = ? AND id = ?", [org_id, id]).await? != 1 {
            return Err(AppError::ResourceNotFound);
        }
        crate::db::documents::sync_credited_invoice_balance(&tx, org_id, invoice_id, user_id).await?;
        let event = crate::audit::AuditEvent::from_context(audit_ctx, "payment.reversed", crate::audit::AuditCategory::Financial, "documents", Some(invoice_id))
            .with_metadata(json!({ "payment_id": id, "payment_group_id": group_id.clone(), "amount_minor": amount }));
        crate::audit::persist_audit_event(&tx, &event).await?;
    }
    tx.commit().await?;
    Ok(())
}
