use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use crate::routes::clients::ClientPayload;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

pub async fn list_by_org(db: &Connection, org_id: i64) -> Result<Vec<Value>, AppError> {
    list_by_org_paginated(db, org_id, None, None).await
}

pub async fn list_by_org_paginated(
    db: &Connection,
    org_id: i64,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    let mut sql =
        "SELECT * FROM clients WHERE org_id = ? ORDER BY created_at DESC, id DESC".to_string();
    let mut args = vec![LibsqlValue::Integer(org_id)];
    crate::db::append_pagination(&mut sql, &mut args, limit, offset);
    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(args).await?;
    let mut clients = Vec::new();

    while let Some(row) = rows.next().await? {
        clients.push(row_to_json(&row)?);
    }

    Ok(clients)
}

pub async fn find_by_id(
    db: &Connection,
    org_id: i64,
    client_id: i64,
) -> Result<Option<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM clients WHERE org_id = ? AND id = ?")
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;

    if let Some(row) = rows.next().await? {
        Ok(Some(row_to_json(&row)?))
    } else {
        Ok(None)
    }
}

pub async fn save_client(
    db: &Connection,
    org_id: i64,
    payload: ClientPayload,
    client_id: Option<i64>,
    user_id: i64,
) -> Result<Value, AppError> {
    if let Some(id) = client_id {
        let existing = find_by_id(db, org_id, id)
            .await?
            .ok_or(AppError::ResourceNotFound)?;
        if existing
            .get("archived_at")
            .is_some_and(|value| !value.is_null())
        {
            return Err(AppError::Conflict(
                "Restore this client before editing it.".into(),
            ));
        }
    }
    let meta_json_str =
        serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());

    let mut args = vec![
        LibsqlValue::Text(payload.name.clone()),
        LibsqlValue::Text(payload.contact_name.clone()),
        LibsqlValue::Text(payload.email.clone()),
        LibsqlValue::Text(payload.phone.clone()),
        LibsqlValue::Text(payload.address.clone()),
        LibsqlValue::Text(payload.industry.clone()),
        LibsqlValue::Text(payload.website.clone()),
        LibsqlValue::Text(payload.notes.clone()),
        LibsqlValue::Text(payload.status.clone()),
        LibsqlValue::Text(meta_json_str),
    ];

    let final_id;

    if let Some(id) = client_id {
        // Verify client exists and belongs to org_id (matching FastAPI verify_child)
        if find_by_id(db, org_id, id).await?.is_none() {
            return Err(AppError::ResourceNotFound);
        }

        // UPDATE
        args.push(LibsqlValue::Integer(org_id));
        args.push(LibsqlValue::Integer(id));

        db.execute(
            "UPDATE clients SET name=?, contact_name=?, email=?, phone=?, address=?, industry=?, \
             website=?, notes=?, status=?, meta_json=?, updated_at=datetime('now') \
             WHERE org_id = ? AND id = ?",
            args,
        )
        .await?;
        final_id = id;
    } else {
        // INSERT
        let mut insert_args = vec![LibsqlValue::Integer(org_id)];
        insert_args.extend(args);

        db.execute(
            "INSERT INTO clients (org_id, name, contact_name, email, phone, address, industry, website, notes, status, meta_json) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            insert_args,
        )
        .await?;
        final_id = db.last_insert_rowid();
    }

    // Domain Event emission (matching migration 6 schema)
    let event_type = if client_id.is_none() {
        "client.created"
    } else {
        "client.updated"
    };

    let event_payload = serde_json::json!({
        "name": payload.name,
        "email": payload.email,
        "status": payload.status,
    });

    emit_event(
        db,
        org_id,
        event_type,
        "clients",
        final_id,
        Some(&event_payload),
        Some(user_id),
    )
    .await?;

    // Refetch to return full mapped shape
    match find_by_id(db, org_id, final_id).await? {
        Some(client) => Ok(client),
        None => Err(AppError::Internal(
            "Failed to read back saved client".to_string(),
        )),
    }
}

pub async fn delete_client(
    db: &Connection,
    org_id: i64,
    client_id: i64,
    user_id: i64,
) -> Result<(), AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let client = find_by_id(&tx, org_id, client_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if client.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::BadRequest(
            "Archive this client before deleting it.".into(),
        ));
    }
    let mut walk_in = tx.query("SELECT 1 FROM clients WHERE org_id = ? AND id = ? AND json_valid(meta_json) AND json_extract(meta_json, '$.walk_in') = 1", [org_id, client_id]).await?;
    if walk_in.next().await?.is_some() {
        return Err(AppError::Conflict(
            "The walk-in customer cannot be deleted.".into(),
        ));
    }
    drop(walk_in);
    if crate::db::references::has_references(
        &tx,
        org_id,
        client_id,
        &["client_id"],
        &["customer_account_summary", "customer_account_dirty"],
    )
    .await?
    {
        return Err(AppError::Conflict("This client has linked records and cannot be deleted. Keep it archived to preserve its history.".into()));
    }
    tx.execute(
        "DELETE FROM clients WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ],
    )
    .await?;

    // Domain event
    emit_event(
        &tx,
        org_id,
        "client.deleted",
        "clients",
        client_id,
        None,
        Some(user_id),
    )
    .await?;
    tx.commit().await?;

    Ok(())
}

pub async fn set_client_archived(
    db: &Connection,
    org_id: i64,
    client_id: i64,
    user_id: i64,
    archived: bool,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut system_rows = tx.query("SELECT 1 FROM clients WHERE org_id = ? AND id = ? AND json_valid(meta_json) AND json_extract(meta_json, '$.walk_in') = 1", [org_id, client_id]).await?;
    if system_rows.next().await?.is_some() {
        return Err(AppError::Conflict(
            "The walk-in customer cannot be archived.".into(),
        ));
    }
    drop(system_rows);
    let changed = tx.execute(if archived { "UPDATE clients SET archived_at = datetime('now'), updated_at = datetime('now') WHERE org_id = ? AND id = ? AND archived_at IS NULL" } else { "UPDATE clients SET archived_at = NULL, updated_at = datetime('now') WHERE org_id = ? AND id = ? AND archived_at IS NOT NULL" }, [org_id, client_id]).await?;
    if changed != 1 {
        return Err(AppError::Conflict(
            "Client not found or already in the requested state.".into(),
        ));
    }
    emit_event(
        &tx,
        org_id,
        if archived {
            "client.archived"
        } else {
            "client.restored"
        },
        "clients",
        client_id,
        None,
        Some(user_id),
    )
    .await?;
    tx.commit().await?;
    find_by_id(db, org_id, client_id)
        .await?
        .ok_or(AppError::ResourceNotFound)
}
