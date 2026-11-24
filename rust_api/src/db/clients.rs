use crate::db::atomic::{AtomicBatch, EntityRef};
use crate::db::rows::{int, text, verify_child};
use crate::error::AppError;
use crate::org_context::OrgCtx;
use crate::routes::clients::ClientPayload;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

// Named columns (not `SELECT *`): a later `ALTER TABLE clients ADD COLUMN` (tax_id is migration 42) can never shift a position.
const CLIENT_COLUMNS: &str = "id, org_id, name, contact_name, email, phone, address, industry, website, notes, status, created_at, updated_at, meta_json, tax_id";

fn nullable_text(row: &libsql::Row, index: i32) -> Result<Value, AppError> {
    Ok(match row.get_value(index)? {
        LibsqlValue::Text(value) => Value::String(value),
        _ => Value::Null,
    })
}

fn required_text(row: &libsql::Row, index: i32) -> Result<Value, AppError> {
    Ok(Value::String(match row.get_value(index)? {
        LibsqlValue::Text(value) => value,
        _ => String::new(),
    }))
}

fn required_integer(row: &libsql::Row, index: i32) -> Result<Value, AppError> {
    Ok(match row.get_value(index)? {
        LibsqlValue::Integer(value) => Value::from(value),
        _ => Value::Null,
    })
}

/// One `CLIENT_COLUMNS` row as the API returns it (the keys of the FastAPI client row, with `meta_json` parsed and `tax_id` always a string).
fn client_from_row(row: &libsql::Row) -> Result<Value, AppError> {
    let mut map = serde_json::Map::new();
    map.insert("id".to_string(), required_integer(row, 0)?);
    map.insert("org_id".to_string(), required_integer(row, 1)?);
    map.insert("name".to_string(), required_text(row, 2)?);
    map.insert("contact_name".to_string(), nullable_text(row, 3)?);
    map.insert("email".to_string(), nullable_text(row, 4)?);
    map.insert("phone".to_string(), nullable_text(row, 5)?);
    map.insert("address".to_string(), nullable_text(row, 6)?);
    map.insert("industry".to_string(), nullable_text(row, 7)?);
    map.insert("website".to_string(), nullable_text(row, 8)?);
    map.insert("notes".to_string(), nullable_text(row, 9)?);
    map.insert("status".to_string(), required_text(row, 10)?);
    map.insert("created_at".to_string(), required_text(row, 11)?);
    map.insert("updated_at".to_string(), required_text(row, 12)?);

    let meta_json_str = match row.get_value(13)? {
        LibsqlValue::Text(value) => value,
        _ => "{}".to_string(),
    };
    let meta_json: Value = serde_json::from_str(&meta_json_str).unwrap_or(serde_json::json!({}));
    map.insert("meta_json".to_string(), meta_json);

    map.insert("tax_id".to_string(), required_text(row, 14)?);
    Ok(Value::Object(map))
}

pub async fn list_by_org(db: &Connection, org_id: i64) -> Result<Vec<Value>, AppError> {
    let sql = format!(
        "SELECT {} FROM clients WHERE org_id = ? ORDER BY created_at DESC, id DESC",
        CLIENT_COLUMNS
    );
    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;
    let mut clients = Vec::new();

    while let Some(row) = rows.next().await? {
        clients.push(client_from_row(&row)?);
    }

    Ok(clients)
}

async fn find_by_id(db: &Connection, org_id: i64, client_id: i64) -> Result<Option<Value>, AppError> {
    let sql = format!(
        "SELECT {} FROM clients WHERE org_id = ? AND id = ?",
        CLIENT_COLUMNS
    );
    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(client_id)])
        .await?;
    match rows.next().await? {
        Some(row) => Ok(Some(client_from_row(&row)?)),
        None => Ok(None),
    }
}

/// Creates or updates a client with its event in one transaction. `tax_id` (migration 42): an update that does not send the key keeps
/// what is stored (an older client that sends the whole record back must not wipe it); a send, even "", replaces it.
pub async fn save_client(
    db: &Connection,
    ctx: &OrgCtx,
    payload: ClientPayload,
    client_id: Option<i64>,
) -> Result<Value, AppError> {
    let org_id = ctx.org_id;
    if let Some(id) = client_id {
        // FastAPI: `verify_child` first, so another organization's client (or a missing one) is a 404.
        verify_child(db, org_id, "clients", id).await?;
    }
    let meta_json_str = if payload.meta_json.is_null() {
        "{}".to_string()
    } else {
        serde_json::to_string(&payload.meta_json).unwrap_or("{}".to_string())
    };
    let tax_id_arg = match &payload.tax_id {
        Some(tax_id) => text(tax_id),
        None => LibsqlValue::Null,
    };

    let mut args = vec![
        text(&payload.name),
        text(&payload.contact_name),
        text(&payload.email),
        text(&payload.phone),
        text(&payload.address),
        text(&payload.industry),
        text(&payload.website),
        text(&payload.notes),
        text(&payload.status),
        text(&meta_json_str),
    ];

    let mut batch = AtomicBatch::new();
    if let Some(id) = client_id {
        // UPDATE
        args.push(tax_id_arg);
        args.push(int(org_id));
        args.push(int(id));
        batch.add(
            "UPDATE clients SET name=?, contact_name=?, email=?, phone=?, address=?, industry=?, website=?, notes=?, status=?, meta_json=?, \
             tax_id=COALESCE(?, tax_id), updated_at=datetime('now') WHERE org_id = ? AND id = ?",
            args,
        );
        // Domain Event emission (matching `uow.event("client.updated")`)
        batch.event(
            "client.updated",
            Some("clients"),
            EntityRef::Fixed(id),
            serde_json::json!({}),
            false,
        );
    } else {
        // INSERT: a missing tax_id is the column default, an empty string.
        let tax_id_insert = match &payload.tax_id {
            Some(tax_id) => text(tax_id),
            None => text(""),
        };
        let mut insert_args = vec![int(org_id)];
        insert_args.extend(args);
        insert_args.push(tax_id_insert);
        batch.add(
            "INSERT INTO clients (org_id, name, contact_name, email, phone, address, industry, website, notes, status, meta_json, tax_id) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            insert_args,
        );
        // Domain Event emission (matching `uow.event("client.created")`)
        batch.event(
            "client.created",
            Some("clients"),
            EntityRef::InsertedBy(0),
            serde_json::json!({}),
            false,
        );
    }
    let done = batch.commit(db, org_id, &ctx.actor).await?;
    let final_id = match client_id {
        Some(id) => id,
        None => match done.last_insert_ids.first() {
            Some(id) if *id > 0 => *id,
            _ => {
                return Err(AppError::Internal(
                    "Insert failed to return ID".to_string(),
                ));
            }
        },
    };

    // Finally, refetch to return the exact shape
    match find_by_id(db, org_id, final_id).await? {
        Some(client) => Ok(client),
        None => Err(AppError::Internal(
            "Failed to read back saved client".to_string(),
        )),
    }
}

pub async fn delete_client(db: &Connection, ctx: &OrgCtx, client_id: i64) -> Result<(), AppError> {
    let org_id = ctx.org_id;
    // FastAPI: `verify_child` first, so another organization's client (or a missing one) is a 404.
    verify_child(db, org_id, "clients", client_id).await?;
    let mut batch = AtomicBatch::new();
    // The customer's default templates go with it (migration 41's client_template_defaults).
    batch.add(
        "DELETE FROM client_template_defaults WHERE org_id = ? AND client_id = ?",
        vec![int(org_id), int(client_id)],
    );
    // UoW steps
    batch.add(
        "DELETE FROM clients WHERE org_id = ? AND id = ?",
        vec![int(org_id), int(client_id)],
    );
    // Domain event
    batch.event(
        "client.deleted",
        Some("clients"),
        EntityRef::Fixed(client_id),
        serde_json::json!({}),
        false,
    );
    batch.commit(db, org_id, &ctx.actor).await?;
    Ok(())
}
