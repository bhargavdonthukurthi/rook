use crate::{
    db::{emit_event, references::has_references, row_to_json},
    error::AppError,
};
use libsql::Connection;
use serde_json::{Value, json};

fn info(kind: &str) -> Result<(&'static str, &'static str), AppError> {
    match kind {
        "documents" => Ok(("employee_documents", "title")),
        "attachments" => Ok(("attachments", "filename")),
        _ => Err(AppError::NotFound),
    }
}
async fn protected(
    db: &Connection,
    org: i64,
    kind: &str,
    id: i64,
    record: &Value,
) -> Result<Option<&'static str>, AppError> {
    if kind == "documents" {
        if let Some(attachment_id) = record.get("attachment_id").and_then(Value::as_i64) {
            let mut rows = db
                .query(
                    "SELECT archived_at FROM attachments WHERE org_id = ? AND id = ?",
                    [org, attachment_id],
                )
                .await?;
            let Some(attachment) = rows.next().await? else {
                return Ok(Some(
                    "The linked file is unavailable; this document is retained.",
                ));
            };
            if attachment.get::<Option<String>>(0)?.is_none() {
                return Ok(Some(
                    "Archive the linked file before deleting this document.",
                ));
            }
        }
        Ok(
            if has_references(db, org, id, &["employee_document_id"], &[]).await? {
                Some("Linked records must be retained.")
            } else {
                None
            },
        )
    } else {
        Ok(
            if has_references(db, org, id, &["attachment_id"], &[]).await? {
                Some("Delete linked archived documents before deleting this file.")
            } else {
                None
            },
        )
    }
}
pub async fn list(db: &Connection, org: i64, kind: &str) -> Result<Vec<Value>, AppError> {
    let (table, name_field) = info(kind)?;
    let mut rows = db.query(&format!("SELECT * FROM {table} WHERE org_id = ? AND archived_at IS NOT NULL ORDER BY archived_at DESC, id DESC"), [org]).await?;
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
        let reason = protected(db, org, kind, id, &record).await?;
        let pending = kind == "attachments"
            && record
                .get("deletion_started_at")
                .is_some_and(|value| !value.is_null());
        let employee_id = if kind == "documents" {
            record.get("employee_id").and_then(Value::as_i64)
        } else if record.get("owner_type").and_then(Value::as_str) == Some("employee") {
            record.get("owner_id").and_then(Value::as_i64)
        } else {
            None
        };
        let file_name = record
            .get(name_field)
            .and_then(Value::as_str)
            .unwrap_or("File");
        let name = if let Some(employee_id) = employee_id {
            let mut people = db
                .query(
                    "SELECT name FROM employees WHERE org_id = ? AND id = ?",
                    [org, employee_id],
                )
                .await?;
            if let Some(person) = people.next().await? {
                format!("{} · {}", person.get::<String>(0)?, file_name)
            } else {
                file_name.to_string()
            }
        } else {
            file_name.to_string()
        };
        result.push(json!({ "id": id, "name": name, "can_delete": reason.is_none(), "delete_reason": reason, "deletion_pending": pending }));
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
            &format!("SELECT * FROM {table} WHERE org_id = ? AND id = ?"),
            [org, id],
        )
        .await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let record = row_to_json(&row)?;
    drop(rows);
    let current = record.get("archived_at").is_some_and(|v| !v.is_null());
    if kind == "attachments"
        && record
            .get("deletion_started_at")
            .is_some_and(|value| !value.is_null())
    {
        return Err(AppError::Conflict(
            "File deletion is in progress. Retry deletion to finish.".into(),
        ));
    }
    if current == archive {
        return Err(AppError::Conflict(
            "Record is already in the requested state.".into(),
        ));
    }
    if kind == "documents" && !archive {
        if let Some(attachment_id) = record.get("attachment_id").and_then(Value::as_i64) {
            let mut linked = tx
                .query(
                    "SELECT archived_at FROM attachments WHERE org_id = ? AND id = ?",
                    [org, attachment_id],
                )
                .await?;
            let file = linked
                .next()
                .await?
                .ok_or(AppError::Conflict("The linked file is unavailable.".into()))?;
            if file.get::<Option<String>>(0)?.is_some() {
                return Err(AppError::Conflict(
                    "Restore the linked file before restoring this document.".into(),
                ));
            }
        }
    }
    if kind == "attachments" && archive {
        let mut linked = tx.query("SELECT 1 FROM employee_documents WHERE org_id = ? AND attachment_id = ? AND archived_at IS NULL LIMIT 1", [org, id]).await?;
        if linked.next().await?.is_some() {
            return Err(AppError::Conflict(
                "Archive the linked employee document before archiving its file.".into(),
            ));
        }
    }
    let sql = if archive {
        format!("UPDATE {table} SET archived_at = datetime('now') WHERE org_id = ? AND id = ?")
    } else {
        format!("UPDATE {table} SET archived_at = NULL WHERE org_id = ? AND id = ?")
    };
    tx.execute(&sql, [org, id]).await?;
    emit_event(
        &tx,
        org,
        if archive {
            "employee_file.archived"
        } else {
            "employee_file.restored"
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
pub async fn delete(
    db: &Connection,
    org: i64,
    user: Option<i64>,
    kind: &str,
    id: i64,
    employee_id: Option<i64>,
) -> Result<(), AppError> {
    let (table, _) = info(kind)?;
    if kind == "attachments" {
        return Err(AppError::Conflict(
            "File deletion requires storage cleanup.".into(),
        ));
    }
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
    if let Some(employee_id) = employee_id {
        if record.get("employee_id").and_then(Value::as_i64) != Some(employee_id) {
            return Err(AppError::ResourceNotFound);
        }
    }
    if record.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::Conflict(
            "Archive this record before deleting it.".into(),
        ));
    }
    if let Some(reason) = protected(&tx, org, kind, id, &record).await? {
        return Err(AppError::Conflict(reason.into()));
    }
    tx.execute(
        &format!("DELETE FROM {table} WHERE org_id = ? AND id = ?"),
        [org, id],
    )
    .await?;
    if kind == "documents" {
        let owner = record
            .get("employee_id")
            .and_then(Value::as_i64)
            .ok_or_else(|| AppError::Internal("Document missing employee".into()))?;
        emit_event(
            &tx,
            org,
            "employee.document_deleted",
            "employees",
            owner,
            Some(&json!({"document_id": id})),
            user,
        )
        .await?;
    } else {
        emit_event(&tx, org, "attachment.deleted", table, id, None, user).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Mark deletion before touching object storage; if cleanup fails the archived row can be retried.
pub async fn delete_attachment(
    db: &Connection,
    storage: &crate::storage::ObjectStorage,
    org: i64,
    user: i64,
    id: i64,
) -> Result<(), AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut rows = tx
        .query(
            "SELECT * FROM attachments WHERE org_id = ? AND id = ?",
            [org, id],
        )
        .await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let record = row_to_json(&row)?;
    drop(rows);
    if record.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::Conflict(
            "Archive this file before deleting it.".into(),
        ));
    }
    if crate::db::governance::has_active_legal_hold_tx(&tx, org, "attachments", Some(id)).await? {
        return Err(AppError::Conflict(
            "This attachment is under an active legal hold and cannot be deleted.".into(),
        ));
    }
    if let Some(reason) = protected(&tx, org, "attachments", id, &record).await? {
        return Err(AppError::Conflict(reason.into()));
    }
    let key = record
        .get("storage_key")
        .and_then(Value::as_str)
        .filter(|key| !key.is_empty())
        .map(str::to_string);
    if key.is_some() && !storage.configured() {
        return Err(AppError::Conflict(
            "File storage is unavailable; try again when it is configured.".into(),
        ));
    }
    tx.execute("UPDATE attachments SET deletion_started_at = COALESCE(deletion_started_at, datetime('now')) WHERE org_id = ? AND id = ?", [org, id]).await?;
    tx.commit().await?;
    if let Some(key) = key {
        storage.delete(&key).await?;
    }
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let removed = tx.execute("DELETE FROM attachments WHERE org_id = ? AND id = ? AND archived_at IS NOT NULL AND deletion_started_at IS NOT NULL", [org, id]).await?;
    if removed == 0 {
        return Err(AppError::ResourceNotFound);
    }
    emit_event(
        &tx,
        org,
        "attachment.deleted",
        "attachments",
        id,
        None,
        Some(user),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}
