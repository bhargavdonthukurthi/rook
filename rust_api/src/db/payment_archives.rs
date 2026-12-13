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
        let grouped = payment
            .get("payment_group_id")
            .and_then(Value::as_str)
            .is_some_and(|value| !value.is_empty())
            || payment
                .get("unapplied_minor")
                .and_then(Value::as_i64)
                .unwrap_or(0)
                != 0;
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
        let linked = has_references(
            db,
            org,
            id,
            &["payment_id"],
            &["payment_allocations", "payment_reversals"],
        )
        .await?;
        let reason = if grouped {
            Some("Grouped payments cannot be reversed individually.")
        } else if linked {
            Some("Linked payment history is protected.")
        } else if invoice_archived {
            Some("Restore the invoice before reversing this payment.")
        } else {
            None
        };
        result.push(json!({"id": id, "invoice_ref": payment["invoice_ref"], "payment_date": payment["payment_date"], "amount_minor": amount_minor, "currency": currency, "can_reverse": reason.is_none(), "reverse_reason": reason}));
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
