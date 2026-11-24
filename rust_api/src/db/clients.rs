use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use crate::routes::clients::ClientPayload;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

pub async fn list_by_org(db: &Connection, org_id: i64) -> Result<Vec<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM clients WHERE org_id = ? ORDER BY created_at DESC, id DESC")
        .await?;
    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;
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

        let stmt = db
            .prepare(
                "UPDATE clients SET name=?, contact_name=?, email=?, phone=?, address=?, industry=?, \
                 website=?, notes=?, status=?, meta_json=?, updated_at=datetime('now') \
                 WHERE org_id = ? AND id = ? RETURNING id",
            )
            .await?;
        stmt.query(args).await?;
        final_id = id;
    } else {
        // INSERT
        let mut insert_args = vec![LibsqlValue::Integer(org_id)];
        insert_args.extend(args);

        let stmt = db
            .prepare(
                "INSERT INTO clients (org_id, name, contact_name, email, phone, address, industry, website, notes, status, meta_json) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
            )
            .await?;
        let mut rows = stmt.query(insert_args).await?;

        if let Some(row) = rows.next().await? {
            let row_json = row_to_json(&row)?;
            final_id = row_json
                .get("id")
                .and_then(|v| v.as_i64())
                .ok_or_else(|| AppError::Internal("Insert failed to return ID".to_string()))?;
        } else {
            return Err(AppError::Internal("Insert failed to return ID".to_string()));
        }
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
    // Verify client exists and belongs to org_id (matching FastAPI verify_child)
    if find_by_id(db, org_id, client_id).await?.is_none() {
        return Err(AppError::ResourceNotFound);
    }

    let stmt = db
        .prepare("DELETE FROM clients WHERE org_id = ? AND id = ?")
        .await?;
    stmt.query([
        LibsqlValue::Integer(org_id),
        LibsqlValue::Integer(client_id),
    ])
    .await?;

    // Domain event
    emit_event(
        db,
        org_id,
        "client.deleted",
        "clients",
        client_id,
        None,
        Some(user_id),
    )
    .await?;

    Ok(())
}
