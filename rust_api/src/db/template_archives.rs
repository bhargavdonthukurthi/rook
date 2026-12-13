use crate::{
    db::{events::emit_event_full, row_to_json},
    error::AppError,
};
use libsql::{Connection, Value as SqlValue};
use serde_json::{Value, json};

async fn used(db: &Connection, org: i64, id: &str) -> Result<bool, AppError> {
    let params = || [SqlValue::Integer(org), SqlValue::Text(id.to_string())];
    for sql in [
        "SELECT 1 FROM client_template_defaults WHERE org_id = ? AND template_id = ? LIMIT 1",
        "SELECT 1 FROM letters WHERE org_id = ? AND template_id = ? LIMIT 1",
        "SELECT 1 FROM documents WHERE org_id = ? AND CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.template_ref') END = ? LIMIT 1",
    ] {
        let mut rows = db.query(sql, params()).await?;
        if rows.next().await?.is_some() {
            return Ok(true);
        }
    }
    Ok(false)
}
pub async fn list(db: &Connection, org: i64) -> Result<Vec<Value>, AppError> {
    let mut rows = db.query("SELECT id, name, kind FROM document_templates WHERE org_id = ? AND archived_at IS NOT NULL ORDER BY name COLLATE NOCASE, id", [org]).await?;
    let mut records = Vec::new();
    while let Some(row) = rows.next().await? {
        records.push(row_to_json(&row)?);
    }
    drop(rows);
    let mut result = Vec::new();
    for record in records {
        let id = record
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| AppError::Internal("Template missing id".into()))?;
        result.push(json!({"id": id, "name": record["name"], "kind": record["kind"], "can_delete": !used(db, org, id).await?}));
    }
    Ok(result)
}
pub async fn set(
    db: &Connection,
    org: i64,
    user: i64,
    id: &str,
    archive: bool,
    expected_version: Option<i64>,
) -> Result<(), AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut rows = tx
        .query(
            "SELECT archived_at, version FROM document_templates WHERE org_id = ? AND id = ?",
            [SqlValue::Integer(org), SqlValue::Text(id.to_string())],
        )
        .await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let current = row.get::<Option<String>>(0)?.is_some();
    let version = row.get::<i64>(1)?;
    drop(rows);
    if expected_version.is_some_and(|expected| expected != version) {
        return Err(AppError::Conflict(
            "The template changed. Reload it before archiving.".into(),
        ));
    }
    if current == archive {
        return Err(AppError::Conflict(
            "Template is already in the requested state.".into(),
        ));
    }
    if archive {
        let mut defaults = tx.query("SELECT 1 FROM client_template_defaults WHERE org_id = ? AND template_id = ? LIMIT 1", [SqlValue::Integer(org), SqlValue::Text(id.to_string())]).await?;
        if defaults.next().await?.is_some() {
            return Err(AppError::Conflict(
                "Change any client defaults using this template before archiving it.".into(),
            ));
        }
    }
    let sql = if archive {
        "UPDATE document_templates SET archived_at = datetime('now'), is_default = 0, updated_at = datetime('now') WHERE org_id = ? AND id = ?"
    } else {
        "UPDATE document_templates SET archived_at = NULL, updated_at = datetime('now') WHERE org_id = ? AND id = ?"
    };
    tx.execute(
        sql,
        [SqlValue::Integer(org), SqlValue::Text(id.to_string())],
    )
    .await?;
    emit_event_full(
        &tx,
        Some(org),
        if archive {
            "document_template.archived"
        } else {
            "document_template.restored"
        },
        Some("document_templates"),
        None,
        Some(&json!({"template_id": id})),
        Some(user),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}
pub async fn delete(
    db: &Connection,
    org: i64,
    user: Option<i64>,
    id: &str,
) -> Result<(), AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut rows = tx
        .query(
            "SELECT archived_at FROM document_templates WHERE org_id = ? AND id = ?",
            [SqlValue::Integer(org), SqlValue::Text(id.to_string())],
        )
        .await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    if row.get::<Option<String>>(0)?.is_none() {
        return Err(AppError::Conflict(
            "Archive this template before deleting it.".into(),
        ));
    }
    drop(rows);
    if used(&tx, org, id).await? {
        return Err(AppError::Conflict(
            "This template is linked to saved records and must be retained.".into(),
        ));
    }
    tx.execute(
        "DELETE FROM document_template_versions WHERE org_id = ? AND template_id = ?",
        [SqlValue::Integer(org), SqlValue::Text(id.to_string())],
    )
    .await?;
    tx.execute(
        "DELETE FROM document_templates WHERE org_id = ? AND id = ?",
        [SqlValue::Integer(org), SqlValue::Text(id.to_string())],
    )
    .await?;
    emit_event_full(
        &tx,
        Some(org),
        "document_template.deleted",
        Some("document_templates"),
        None,
        Some(&json!({"template_id": id})),
        user,
    )
    .await?;
    tx.commit().await?;
    Ok(())
}
