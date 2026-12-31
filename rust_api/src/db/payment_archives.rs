use crate::{
    db::{emit_event, references::has_references, row_to_json},
    error::AppError,
};
use libsql::Connection;
use serde_json::{Value, json};

pub async fn list(db: &Connection, org: i64) -> Result<Vec<Value>, AppError> {
    let mut rows = db.query("SELECT p.*, d.reference AS invoice_ref, d.currency AS invoice_currency, d.archived_at AS invoice_archived_at FROM invoice_payments p JOIN documents d ON d.org_id = p.org_id AND d.id = p.invoice_id WHERE p.org_id = ? AND p.archived_at IS NOT NULL ORDER BY p.archived_at DESC, p.id DESC", [org]).await?;
    let mut payments = Vec::new();
    while let Some(row) = rows.next().await? {
        payments.push(row_to_json(&row)?);
    }
    drop(rows);
    let mut result = Vec::new();
    for payment in payments {
        let id = payment
            .get("id")
            .and_then(Value::as_i64)
            .ok_or_else(|| AppError::Internal("Payment missing id".into()))?;
        let group_id = payment.get("payment_group_id").and_then(Value::as_str).filter(|value| !value.trim().is_empty());
        let unapplied = payment.get("unapplied_minor").and_then(Value::as_i64).unwrap_or(0) != 0;
        let (group_size, unarchived_count) = if let Some(group) = group_id {
            let mut group_rows = db.query(
                "SELECT COUNT(*), COALESCE(SUM(CASE WHEN archived_at IS NULL THEN 1 ELSE 0 END), 0) FROM invoice_payments WHERE org_id = ? AND payment_group_id = ?",
                [libsql::Value::Integer(org), libsql::Value::Text(group.to_string())],
            ).await?;
            match group_rows.next().await? {
                Some(row) => (row.get::<i64>(0)?, row.get::<i64>(1)?),
                None => (0, 0),
            }
        } else { (0, 0) };
        let currency = payment
            .get("invoice_currency")
            .and_then(Value::as_str)
            .unwrap_or("₹");
        let amount_minor = payment
            .get("amount_minor")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let invoice_archived = payment
            .get("invoice_archived_at")
            .is_some_and(|value| !value.is_null());
        let invoice_id = payment.get("invoice_id").and_then(Value::as_i64).ok_or(AppError::ResourceNotFound)?;
        let surplus = crate::db::documents::has_credit_note_surplus(db, org, invoice_id).await?;
        let linked = has_references(
            db,
            org,
            id,
            &["payment_id"],
            &["payment_allocations", "payment_reversals"],
        )
        .await?;
        let mut imported = db.query("SELECT 1 FROM customer_credit_receipts WHERE org_id = ? AND legacy_payment_id = ? AND reversed_at IS NOT NULL", [org, id]).await?;
        let legacy_reversed = imported.next().await?.is_some();
        while imported.next().await?.is_some() {} drop(imported);
        let reason = if amount_minor <= 0 {
            Some("This payment has no applied amount and needs manual review.")
        } else if surplus {
            Some("Resolve the credit-note surplus before reversing this payment.")
        } else if unapplied && !legacy_reversed {
            Some("Payments with an unapplied balance need manual review.")
        } else if group_id.is_some() && unarchived_count > 0 {
            Some("Archive every entry in the split payment before reversing the group.")
        } else if linked {
            Some("Linked payment history is protected.")
        } else if invoice_archived {
            Some("Restore the invoice before reversing this payment.")
        } else {
            None
        };
        result.push(json!({"id": id, "invoice_ref": payment["invoice_ref"], "payment_date": payment["payment_date"], "amount_minor": amount_minor, "currency": currency, "can_reverse": reason.is_none(), "reverse_reason": reason, "group_size": group_size}));
    }
    Ok(result)
}
pub async fn reversals(db: &Connection, org: i64) -> Result<Vec<Value>, AppError> {
    let mut rows = db.query("SELECT r.id, r.payment_id, r.invoice_id, r.reversed_at, r.amount_minor, d.reference AS invoice_ref, r.currency FROM payment_reversals r JOIN documents d ON d.org_id = r.org_id AND d.id = r.invoice_id WHERE r.org_id = ? ORDER BY r.reversed_at DESC, r.id DESC", [org]).await?;
    let mut result = Vec::new();
    while let Some(row) = rows.next().await? {
        result.push(row_to_json(&row)?);
    }
    Ok(result)
}
pub async fn set(
    db: &Connection,
    org: i64,
    user: i64,
    id: i64,
    archive: bool,
) -> Result<(), AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut rows = tx
        .query(
            "SELECT archived_at FROM invoice_payments WHERE org_id = ? AND id = ?",
            [org, id],
        )
        .await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let current = row.get::<Option<String>>(0)?.is_some();
    drop(rows);
    if current == archive {
        return Err(AppError::Conflict(
            "Payment is already in the requested state.".into(),
        ));
    }
    let sql = if archive {
        "UPDATE invoice_payments SET archived_at = datetime('now') WHERE org_id = ? AND id = ?"
    } else {
        "UPDATE invoice_payments SET archived_at = NULL WHERE org_id = ? AND id = ?"
    };
    tx.execute(sql, [org, id]).await?;
    emit_event(
        &tx,
        org,
        if archive {
            "payment.archived"
        } else {
            "payment.restored"
        },
        "invoice_payments",
        id,
        None,
        Some(user),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}
