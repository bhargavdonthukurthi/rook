use crate::{
    db::{emit_event, references::has_references, row_to_json},
    error::AppError,
};
use libsql::Connection;
use serde_json::Value;

fn info(kind: &str) -> Result<(&'static str, &'static str), AppError> {
    match kind {
        "contracts" => Ok(("contracts", "title")),
        "items" => Ok(("contract_items", "description")),
        "changes" => Ok(("contract_change_orders", "title")),
        _ => Err(AppError::NotFound),
    }
}

async fn protected(
    db: &Connection,
    org: i64,
    kind: &str,
    id: i64,
    record: &Value,
) -> Result<bool, AppError> {
    Ok(match kind {
        "contracts" => has_references(db, org, id, &["contract_id"], &[]).await?,
        "items" => {
            record
                .get("billed_amount_minor")
                .and_then(Value::as_i64)
                .unwrap_or(0)
                != 0
                || crate::db::references::has_invoice_source(db, org, "sov_item", id).await?
                || has_references(db, org, id, &["contract_item_id"], &[]).await?
        }
        "changes" => {
            record.get("status").and_then(Value::as_str) != Some("DRAFT")
                || has_references(db, org, id, &["change_order_id"], &[]).await?
        }
        _ => return Err(AppError::NotFound),
    })
}

pub async fn list(db: &Connection, org: i64, kind: &str) -> Result<Vec<Value>, AppError> {
    let (table, name) = info(kind)?;
    let sql = format!(
        "SELECT * FROM {table} WHERE org_id = ? AND archived_at IS NOT NULL ORDER BY archived_at DESC, id DESC"
    );
    let mut rows = db.query(&sql, [org]).await?;
    let mut records = Vec::new();
    while let Some(row) = rows.next().await? {
        records.push(row_to_json(&row)?);
    }
    drop(rows);
    let mut result = Vec::new();
    for record in records {
        let id = record
            .get("id")
            .and_then(Value::as_i64)
            .ok_or_else(|| AppError::Internal("Record missing id".into()))?;
        let display = record.get(name).and_then(Value::as_str).unwrap_or("");
        result.push(serde_json::json!({"id": id, "name": display, "can_delete": !protected(db, org, kind, id, &record).await?}));
    }
    Ok(result)
}

pub async fn set(
    db: &Connection,
    org: i64,
    user: i64,
    kind: &str,
    id: i64,
    archive: bool,
) -> Result<(), AppError> {
    let (table, _) = info(kind)?;
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut rows = tx
        .query(
            &format!("SELECT archived_at FROM {table} WHERE org_id = ? AND id = ?"),
            [org, id],
        )
        .await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let current = row.get::<Option<String>>(0)?.is_some();
    drop(rows);
    if current == archive {
        return Err(AppError::Conflict(
            "Record is already in the requested state.".into(),
        ));
    }
    let sql = if archive {
        format!("UPDATE {table} SET archived_at = datetime('now') WHERE org_id = ? AND id = ?")
    } else {
        format!("UPDATE {table} SET archived_at = NULL WHERE org_id = ? AND id = ?")
    };
    tx.execute(&sql, [org, id]).await?;
    let event = match (kind, archive) {
        ("contracts", true) => "contract.archived",
        ("contracts", false) => "contract.restored",
        ("items", true) => "contract_item.archived",
        ("items", false) => "contract_item.restored",
        ("changes", true) => "change_order.archived",
        _ => "change_order.restored",
    };
    emit_event(&tx, org, event, table, id, None, Some(user)).await?;
    tx.commit().await?;
    Ok(())
}

pub async fn delete(
    db: &Connection,
    org: i64,
    user: i64,
    kind: &str,
    id: i64,
) -> Result<(), AppError> {
    let (table, _) = info(kind)?;
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut rows = tx
        .query(
            &format!("SELECT * FROM {table} WHERE org_id = ? AND id = ?"),
            [org, id],
        )
        .await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let record = row_to_json(&row)?;
    drop(rows);
    if record.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::Conflict(
            "Archive this record before deleting it.".into(),
        ));
    }
    let is_protected = protected(&tx, org, kind, id, &record).await?;
    if is_protected {
        return Err(AppError::Conflict(
            "This record has linked or billed history and must be retained.".into(),
        ));
    }
    tx.execute(
        &format!("DELETE FROM {table} WHERE org_id = ? AND id = ?"),
        [org, id],
    )
    .await?;
    let event = match kind {
        "contracts" => "contract.deleted",
        "items" => "contract_item.deleted",
        _ => "change_order.deleted",
    };
    emit_event(&tx, org, event, table, id, None, Some(user)).await?;
    tx.commit().await?;
    Ok(())
}

pub async fn require_active(
    db: &Connection,
    org: i64,
    kind: &str,
    id: i64,
) -> Result<(), AppError> {
    let (table, _) = info(kind)?;
    let mut rows = db
        .query(
            &format!("SELECT archived_at FROM {table} WHERE org_id = ? AND id = ?"),
            [org, id],
        )
        .await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    if row.get::<Option<String>>(0)?.is_some() {
        return Err(AppError::Conflict(
            "Restore this record before changing or using it.".into(),
        ));
    }
    Ok(())
}
