use crate::db::{emit_event, references::ReferenceCatalog, row_to_json};
use crate::error::AppError;
use libsql::Connection;
use serde_json::{Value, json};

fn table(kind: &str) -> Result<(&'static str, &'static str), AppError> {
    match kind {
        "milestones" => Ok(("project_milestones", "title")),
        "expenses" => Ok(("project_expenses", "description")),
        _ => Err(AppError::NotFound),
    }
}

async fn protected(
    db: &Connection,
    org_id: i64,
    kind: &str,
    id: i64,
    record: &Value,
    catalog: &ReferenceCatalog,
) -> Result<bool, AppError> {
    Ok(kind == "expenses"
        || record.get("invoice_id").is_some_and(|v| !v.is_null())
        || crate::db::references::has_invoice_source(db, org_id, "milestone", id).await?
        || catalog
            .has_references(db, org_id, id, &["milestone_id"], &[])
            .await?)
}

pub async fn archived(
    db: &Connection,
    org_id: i64,
    kind: &str,
    query: crate::db::references::ArchiveQuery,
) -> Result<Vec<Value>, AppError> {
    let (table, name) = table(kind)?;
    let mut sql = format!(
        "SELECT r.*, p.name AS project_name FROM {table} r JOIN projects p ON p.id = r.project_id WHERE p.org_id = ? AND r.archived_at IS NOT NULL"
    );
    let mut args = vec![libsql::Value::Integer(org_id)];
    if let Some(q) = query
        .q
        .map(|q| q.trim().to_string())
        .filter(|q| !q.is_empty())
    {
        let pattern = format!(
            "%{}%",
            q.replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        );
        sql.push_str(&format!(
            " AND (r.{name} LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\')"
        ));
        args.push(libsql::Value::Text(pattern.clone()));
        args.push(libsql::Value::Text(pattern));
    }
    sql.push_str(" ORDER BY r.archived_at DESC, r.id DESC");
    crate::db::append_pagination(&mut sql, &mut args, query.limit, query.offset);
    let mut rows = db.query(&sql, args).await?;
    let mut records = Vec::new();
    while let Some(row) = rows.next().await? {
        records.push(row_to_json(&row)?);
    }
    drop(rows);
    let mut result = Vec::new();
    let ids: Vec<i64> = records
        .iter()
        .map(|r| {
            r.get("id")
                .and_then(Value::as_i64)
                .ok_or_else(|| AppError::Internal("Record missing id".into()))
        })
        .collect::<Result<_, _>>()?;
    let (referenced, sources) = if kind == "milestones" {
        let catalog = ReferenceCatalog::load(db).await?;
        (
            catalog
                .referenced_ids(db, org_id, &ids, &["milestone_id"])
                .await?,
            crate::db::references::invoice_source_ids(db, org_id, "milestone", &ids).await?,
        )
    } else {
        Default::default()
    };
    for record in records {
        let id = record
            .get("id")
            .and_then(Value::as_i64)
            .ok_or_else(|| AppError::Internal("Record missing id".into()))?;
        let protected = kind == "expenses"
            || record.get("invoice_id").is_some_and(|v| !v.is_null())
            || referenced.contains(&id)
            || sources.contains(&id);
        result.push(json!({ "id": id, "project_id": record["project_id"], "name": record.get(name).and_then(Value::as_str).unwrap_or(""), "project_name": record["project_name"], "can_delete": !protected }));
    }
    Ok(result)
}

pub async fn set_archived(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    kind: &str,
    id: i64,
    archive: bool,
) -> Result<(), AppError> {
    let (table, _) = table(kind)?;
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let sql = format!(
        "SELECT r.archived_at FROM {table} r JOIN projects p ON p.id = r.project_id WHERE r.id = ? AND p.org_id = ?"
    );
    let mut rows = tx.query(&sql, [id, org_id]).await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let current = row.get::<Option<String>>(0)?.is_some();
    drop(rows);
    if current == archive {
        return Err(AppError::Conflict(
            "Record is already in the requested state.".into(),
        ));
    }
    let sql = if archive {
        format!("UPDATE {table} SET archived_at = datetime('now') WHERE id = ?")
    } else {
        format!("UPDATE {table} SET archived_at = NULL WHERE id = ?")
    };
    tx.execute(&sql, [id]).await?;
    emit_event(
        &tx,
        org_id,
        if archive {
            "project_record.archived"
        } else {
            "project_record.restored"
        },
        table,
        id,
        Some(&json!({})),
        Some(user_id),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn delete(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    kind: &str,
    id: i64,
) -> Result<(), AppError> {
    let (table, _) = table(kind)?;
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let sql = format!(
        "SELECT r.* FROM {table} r JOIN projects p ON p.id = r.project_id WHERE r.id = ? AND p.org_id = ?"
    );
    let mut rows = tx.query(&sql, [id, org_id]).await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let record = row_to_json(&row)?;
    drop(rows);
    if record.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::Conflict(
            "Archive this record before deleting it.".into(),
        ));
    }
    let catalog = ReferenceCatalog::load(&tx).await?;
    if protected(&tx, org_id, kind, id, &record, &catalog).await? {
        return Err(AppError::Conflict(
            "This record has protected financial history and must be retained.".into(),
        ));
    }
    tx.execute(&format!("DELETE FROM {table} WHERE id = ?"), [id])
        .await?;
    emit_event(
        &tx,
        org_id,
        "project_record.deleted",
        table,
        id,
        None,
        Some(user_id),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}
