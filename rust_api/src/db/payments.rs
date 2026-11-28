use crate::db::documents::{
    DocumentPayload, currency_exponent, find_by_id, from_minor, save_document_with_opts, to_minor,
};
use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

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

pub fn derive_invoice_state(
    total_minor: i64,
    retention_minor: i64,
    paid_minor: i64,
    current_status: &str,
) -> (i64, String) {
    let balance = (total_minor - retention_minor - paid_minor).max(0);
    let status = if paid_minor <= 0
        && (current_status == "paid"
            || current_status == "paid_retention"
            || current_status == "partially_paid")
    {
        "approved".to_string()
    } else if paid_minor > 0 && balance == 0 {
        if retention_minor > 0 && paid_minor < total_minor {
            "paid_retention".to_string()
        } else {
            "paid".to_string()
        }
    } else if paid_minor > 0 {
        "partially_paid".to_string()
    } else {
        current_status.to_string()
    };
    (balance, status)
}

pub async fn get_paid_minor(
    db: &Connection,
    org_id: i64,
    invoice_id: i64,
) -> Result<i64, AppError> {
    let check = db.prepare("SELECT 1 FROM invoice_payments LIMIT 1").await;
    if check.is_err() {
        return Ok(0);
    }

    let stmt = db
        .prepare(
            "SELECT COALESCE(SUM(amount_minor), 0) AS paid FROM invoice_payments WHERE org_id = ? AND invoice_id = ?",
        )
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(invoice_id),
        ])
        .await?;
    if let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        Ok(r.get("paid").and_then(|v| v.as_i64()).unwrap_or(0))
    } else {
        Ok(0)
    }
}

async fn get_payment_columns(db: &Connection) -> Result<HashSet<String>, AppError> {
    let mut set = HashSet::new();
    let stmt = db.prepare("PRAGMA table_info(invoice_payments)").await?;
    let mut rows = stmt.query(()).await?;
    while let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        if let Some(name) = r.get("name").and_then(|v| v.as_str()) {
            set.insert(name.to_string());
        }
    }
    Ok(set)
}

pub async fn list_payments(
    db: &Connection,
    org_id: i64,
    invoice_id: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    if let Some(iid) = invoice_id {
        let inv = find_by_id(db, org_id, iid).await?;
        if inv.is_none() {
            return Err(AppError::ResourceNotFound);
        }
        let stmt = db
            .prepare("SELECT * FROM invoice_payments WHERE org_id = ? AND invoice_id = ? ORDER BY payment_date DESC, id DESC")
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
        let sql = r#"
            SELECT p.id, p.org_id, p.invoice_id, p.amount, p.amount_minor, p.payment_date, p.method, p.notes,
                d.currency, d.reference AS invoice_ref, d.recipient AS client_name
            FROM invoice_payments p
            JOIN documents d ON d.id = p.invoice_id
            WHERE p.org_id = ?
            ORDER BY p.payment_date DESC, p.id DESC
        "#;
        let stmt = db.prepare(sql).await?;
        let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;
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
) -> Result<Value, AppError> {
    if payload.amount <= 0.0 {
        return Err(AppError::UnprocessableEntity(
            "amount must be greater than 0".to_string(),
        ));
    }

    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;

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

    let currency = invoice
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("₹")
        .to_string();
    let exp = currency_exponent(Some(&currency));
    let amount_minor = to_minor(payload.amount, exp);

    let paid = get_paid_minor(&tx, org_id, invoice_id).await?;
    let total_minor = invoice
        .get("total_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let retention_minor = invoice
        .get("retention_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);

    let max_allowed = (total_minor - retention_minor - paid).max(0);
    if amount_minor > max_allowed {
        return Err(AppError::UnprocessableEntity(
            "Payment amount exceeds the outstanding invoice amount".to_string(),
        ));
    }

    let current_status = invoice
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("draft");
    let (balance_minor, new_status) = derive_invoice_state(
        total_minor,
        retention_minor,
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
                LibsqlValue::Text(payload.payment_date.clone()),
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
                LibsqlValue::Text(payload.payment_date.clone()),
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
                LibsqlValue::Text(payload.payment_date.clone()),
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

    tx.commit().await?;

    let p_stmt = db
        .prepare("SELECT * FROM invoice_payments WHERE org_id = ? AND id = ?")
        .await?;
    let mut p_rows = p_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(payment_id),
        ])
        .await?;
    let p_row = p_rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    row_to_json(&p_row)
}

pub async fn delete_payment(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payment_id: i64,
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

    let invoice_id = payment
        .get("invoice_id")
        .and_then(|v| v.as_i64())
        .ok_or(AppError::ResourceNotFound)?;

    let invoice = match find_by_id(&tx, org_id, invoice_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };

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
    let (balance_minor, new_status) =
        derive_invoice_state(total_minor, retention_minor, paid_after, current_status);
    let balance_due = from_minor(balance_minor, exp);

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

    emit_event(
        &tx,
        org_id,
        "payment.deleted",
        "documents",
        invoice_id,
        Some(&json!({
            "amount": payment.get("amount").and_then(|v| v.as_f64()).unwrap_or(0.0),
            "amount_minor": payment_amount_minor,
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

    tx.commit().await?;

    Ok(())
}

pub async fn release_retention(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    invoice_id: i64,
    payload: DocumentPayload,
) -> Result<Value, AppError> {
    if payload.kind != "invoice" || payload.retention_percent != 0.0 {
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

    let saved_invoice = save_document_with_opts(&tx, org_id, payload, None, user_id, true).await?;

    let updated_rows = tx
        .execute(
            "UPDATE documents SET retention_status='released', updated_at=datetime('now') WHERE id=? AND org_id=? AND COALESCE(retention_status, 'held') != 'released'",
            [
                LibsqlValue::Integer(invoice_id),
                LibsqlValue::Integer(org_id),
            ],
        )
        .await?;
    if updated_rows != 1 {
        return Err(AppError::Conflict(
            "Retention has already been released".to_string(),
        ));
    }

    emit_event(
        &tx,
        org_id,
        "retention.released",
        "documents",
        invoice_id,
        Some(&json!({ "retention_amount": retention_amt })),
        Some(user_id),
    )
    .await?;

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
    let sql = r#"
        SELECT
            SUM(CASE WHEN status NOT IN ('paid', 'draft', 'void') THEN COALESCE(balance_due, 0) ELSE 0 END) as total_outstanding,
            SUM(CASE WHEN status NOT IN ('paid', 'draft', 'void') AND due_date IS NOT NULL AND date(substr(due_date, 1, 19)) < date('now') THEN COALESCE(balance_due, 0) ELSE 0 END) as overdue,
            SUM(CASE WHEN status NOT IN ('paid', 'draft', 'void') AND due_date IS NOT NULL AND date(substr(due_date, 1, 19)) = date('now') THEN COALESCE(balance_due, 0) ELSE 0 END) as due_today,
            SUM(CASE WHEN status NOT IN ('paid', 'draft', 'void') AND due_date IS NOT NULL AND date(substr(due_date, 1, 19)) > date('now') AND date(substr(due_date, 1, 19)) <= date('now', '+30 days') THEN COALESCE(balance_due, 0) ELSE 0 END) as due_within_30_days,
            SUM(CASE WHEN status = 'paid' AND issue_date IS NOT NULL AND updated_at IS NOT NULL AND CAST((julianday(substr(updated_at, 1, 19)) - julianday(substr(issue_date, 1, 19))) AS INTEGER) >= 0 THEN CAST((julianday(substr(updated_at, 1, 19)) - julianday(substr(issue_date, 1, 19))) AS INTEGER) ELSE 0 END) as total_days,
            SUM(CASE WHEN status = 'paid' AND issue_date IS NOT NULL AND updated_at IS NOT NULL AND CAST((julianday(substr(updated_at, 1, 19)) - julianday(substr(issue_date, 1, 19))) AS INTEGER) >= 0 THEN 1 ELSE 0 END) as paid_count
        FROM documents
        WHERE org_id = ? AND kind = 'invoice'
    "#;
    let stmt = db.prepare(sql).await?;
    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;
    if let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        let paid_count = r.get("paid_count").and_then(|v| v.as_i64()).unwrap_or(0);
        let total_days = r.get("total_days").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let avg_days = if paid_count > 0 {
            total_days / paid_count as f64
        } else {
            0.0
        };

        Ok(json!({
            "total_outstanding": r.get("total_outstanding").and_then(|v| v.as_f64()).unwrap_or(0.0),
            "due_today": r.get("due_today").and_then(|v| v.as_f64()).unwrap_or(0.0),
            "due_within_30_days": r.get("due_within_30_days").and_then(|v| v.as_f64()).unwrap_or(0.0),
            "overdue": r.get("overdue").and_then(|v| v.as_f64()).unwrap_or(0.0),
            "avg_days_to_pay": avg_days,
        }))
    } else {
        Ok(json!({
            "total_outstanding": 0.0,
            "due_today": 0.0,
            "due_within_30_days": 0.0,
            "overdue": 0.0,
            "avg_days_to_pay": 0.0,
        }))
    }
}
