use crate::{
    db::{emit_event, references::has_references, row_to_json},
    error::AppError,
};
use libsql::Connection;
use serde_json::{Value, json};

fn table(kind: &str) -> Result<&'static str, AppError> {
    match kind {
        "groups" => Ok("pay_groups"),
        "rules" => Ok("pay_rate_rules"),
        _ => Err(AppError::NotFound),
    }
}
pub async fn list(db: &Connection, org: i64, kind: &str) -> Result<Vec<Value>, AppError> {
    let table = table(kind)?;
    let mut rows = db.query(&format!("SELECT * FROM {table} WHERE org_id = ? AND archived_at IS NOT NULL ORDER BY id DESC"), [org]).await?;
    let mut records = Vec::new();
    while let Some(row) = rows.next().await? {
        records.push(row_to_json(&row)?);
    }
    drop(rows);
    let mut result = Vec::new();
    for row in records {
        let id = row
            .get("id")
            .and_then(Value::as_i64)
            .ok_or_else(|| AppError::Internal("Record missing id".into()))?;
        let name = if kind == "groups" {
            row.get("name")
                .and_then(Value::as_str)
                .unwrap_or("Pay group")
                .to_string()
        } else {
            format!(
                "{} rule #{}",
                row.get("rule_type")
                    .and_then(Value::as_str)
                    .unwrap_or("Pay rate"),
                id
            )
        };
        let can_delete =
            kind == "groups" && !has_references(db, org, id, &["pay_group_id"], &[]).await?;
        result.push(json!({ "id": id, "name": name, "can_delete": can_delete }));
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
    let table = table(kind)?;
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
    let sql = if archive && kind == "rules" {
        // Keep the rule effective for historical work dates and end it for future work.
        format!(
            "UPDATE {table} SET archived_at = datetime('now'), effective_to = CASE WHEN effective_to IS NULL OR effective_to > date('now') THEN date('now') ELSE effective_to END WHERE org_id = ? AND id = ?"
        )
    } else if archive {
        format!("UPDATE {table} SET archived_at = datetime('now') WHERE org_id = ? AND id = ?")
    } else {
        format!("UPDATE {table} SET archived_at = NULL WHERE org_id = ? AND id = ?")
    };
    tx.execute(&sql, [org, id]).await?;
    emit_event(
        &tx,
        org,
        if archive {
            "payroll_setup.archived"
        } else {
            "payroll_setup.restored"
        },
        table,
        id,
        None,
        Some(user),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}
pub async fn delete(db: &Connection, org: i64, kind: &str, id: i64) -> Result<(), AppError> {
    let table = table(kind)?;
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
    if row.get::<Option<String>>(0)?.is_none() {
        return Err(AppError::Conflict(
            "Archive this record before deleting it.".into(),
        ));
    }
    drop(rows);
    if kind == "rules" || has_references(&tx, org, id, &["pay_group_id"], &[]).await? {
        return Err(AppError::Conflict(
            "This payroll configuration has protected history and must be retained.".into(),
        ));
    }
    tx.execute(
        &format!("DELETE FROM {table} WHERE org_id = ? AND id = ?"),
        [org, id],
    )
    .await?;
    emit_event(&tx, org, "pay_group.deleted", table, id, None, None).await?;
    tx.commit().await?;
    Ok(())
}
