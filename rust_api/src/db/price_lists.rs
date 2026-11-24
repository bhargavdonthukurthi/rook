use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[allow(dead_code)]
pub const PAGE_DEFAULT: i64 = 50;
#[allow(dead_code)]
pub const PAGE_MAX: i64 = 200;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct PriceListPayload {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub meta_json: Value,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct PriceListItemEntry {
    pub item_id: i64,
    pub price_minor: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct PriceListItemsPayload {
    pub items: Vec<PriceListItemEntry>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct CustomerPriceListPayload {
    pub price_list_id: Option<i64>,
}

pub fn shape_price_list(row: &Value) -> Value {
    let meta = match row.get("meta_json") {
        Some(Value::Object(m)) => Value::Object(m.clone()),
        Some(Value::String(s)) => serde_json::from_str::<Value>(s).unwrap_or_else(|_| json!({})),
        _ => json!({}),
    };

    json!({
        "id": row.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
        "org_id": row.get("org_id").and_then(|v| v.as_i64()).unwrap_or(0),
        "name": row.get("name").and_then(|v| v.as_str()).unwrap_or(""),
        "description": row.get("description").and_then(|v| v.as_str()).unwrap_or(""),
        "archived_at": row.get("archived_at"),
        "meta_json": meta,
        "created_at": row.get("created_at").and_then(|v| v.as_str()).unwrap_or(""),
        "updated_at": row.get("updated_at").and_then(|v| v.as_str()).unwrap_or(""),
        "items_count": row.get("items_count").and_then(|v| v.as_i64()).unwrap_or(0),
    })
}

pub async fn list_price_lists(
    db: &Connection,
    org_id: i64,
    q: Option<&str>,
    include_archived: bool,
    limit: i64,
    offset: i64,
) -> Result<Value, AppError> {
    let mut where_clauses = vec!["pl.org_id = ?".to_string()];
    let mut params = vec![LibsqlValue::Integer(org_id)];

    if !include_archived {
        where_clauses.push("pl.archived_at IS NULL".to_string());
    }

    if let Some(search) = q {
        let pattern = format!(
            "%{}%",
            search
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        );
        where_clauses
            .push("(pl.name LIKE ? ESCAPE '\\' OR pl.description LIKE ? ESCAPE '\\')".to_string());
        params.push(LibsqlValue::Text(pattern.clone()));
        params.push(LibsqlValue::Text(pattern));
    }

    let condition = where_clauses.join(" AND ");
    let count_sql = format!(
        "SELECT COUNT(*) AS n FROM price_lists pl WHERE {}",
        condition
    );
    let count_stmt = db.prepare(&count_sql).await?;
    let mut count_rows = count_stmt.query(params.clone()).await?;
    let total = if let Some(row) = count_rows.next().await? {
        let r = row_to_json(&row)?;
        r.get("n").and_then(|v| v.as_i64()).unwrap_or(0)
    } else {
        0
    };

    let sql = format!(
        r#"
        SELECT pl.*,
               (SELECT COUNT(*) FROM price_list_items pli WHERE pli.org_id = pl.org_id AND pli.price_list_id = pl.id) AS items_count
        FROM price_lists pl
        WHERE {}
        ORDER BY pl.name COLLATE NOCASE ASC, pl.id ASC
        LIMIT ? OFFSET ?
        "#,
        condition
    );

    let mut query_params = params;
    query_params.push(LibsqlValue::Integer(limit));
    query_params.push(LibsqlValue::Integer(offset));

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(query_params).await?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        out.push(shape_price_list(&r));
    }

    Ok(json!({
        "data": out,
        "total": total,
        "limit": limit,
        "offset": offset,
    }))
}

pub async fn get_price_list(
    db: &Connection,
    org_id: i64,
    price_list_id: i64,
) -> Result<Value, AppError> {
    let sql = r#"
        SELECT pl.*,
               (SELECT COUNT(*) FROM price_list_items pli WHERE pli.org_id = pl.org_id AND pli.price_list_id = pl.id) AS items_count
        FROM price_lists pl
        WHERE pl.org_id = ? AND pl.id = ?
    "#;
    let stmt = db.prepare(sql).await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(price_list_id),
        ])
        .await?;
    if let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        Ok(shape_price_list(&r))
    } else {
        Err(AppError::ResourceNotFound)
    }
}

pub async fn create_price_list(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payload: PriceListPayload,
) -> Result<Value, AppError> {
    let check = db
        .prepare("SELECT id FROM price_lists WHERE org_id = ? AND name = ? COLLATE NOCASE AND archived_at IS NULL")
        .await?;
    let mut check_rows = check
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(payload.name.clone()),
        ])
        .await?;
    if check_rows.next().await?.is_some() {
        return Err(AppError::Conflict(format!(
            "Price list '{}' already exists",
            payload.name
        )));
    }

    let meta_str = serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());
    let ins_sql = r#"
        INSERT INTO price_lists (org_id, name, description, meta_json)
        VALUES (?, ?, ?, ?)
    "#;
    let stmt = db.prepare(ins_sql).await?;
    stmt.query([
        LibsqlValue::Integer(org_id),
        LibsqlValue::Text(payload.name.clone()),
        LibsqlValue::Text(payload.description),
        LibsqlValue::Text(meta_str),
    ])
    .await?;

    let id_stmt = db.prepare("SELECT last_insert_rowid() AS id").await?;
    let mut id_rows = id_stmt.query(()).await?;
    let row = id_rows.next().await?.ok_or_else(|| {
        AppError::Internal("Failed to retrieve price_lists insert id".to_string())
    })?;
    let pl_id = row.get::<i64>(0)?;

    emit_event(
        db,
        org_id,
        "price_list.created",
        "price_lists",
        pl_id,
        Some(&json!({ "name": payload.name })),
        Some(user_id),
    )
    .await?;

    get_price_list(db, org_id, pl_id).await
}

pub async fn update_price_list(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    price_list_id: i64,
    payload: PriceListPayload,
) -> Result<Value, AppError> {
    let _ = get_price_list(db, org_id, price_list_id).await?;

    let check = db
        .prepare("SELECT id FROM price_lists WHERE org_id = ? AND name = ? COLLATE NOCASE AND archived_at IS NULL AND id != ?")
        .await?;
    let mut check_rows = check
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(payload.name.clone()),
            LibsqlValue::Integer(price_list_id),
        ])
        .await?;
    if check_rows.next().await?.is_some() {
        return Err(AppError::Conflict(format!(
            "Price list '{}' already exists",
            payload.name
        )));
    }

    let meta_str = serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());
    let upd_sql = "UPDATE price_lists SET name = ?, description = ?, meta_json = ?, updated_at = datetime('now') WHERE id = ? AND org_id = ?";
    let stmt = db.prepare(upd_sql).await?;
    stmt.query([
        LibsqlValue::Text(payload.name.clone()),
        LibsqlValue::Text(payload.description),
        LibsqlValue::Text(meta_str),
        LibsqlValue::Integer(price_list_id),
        LibsqlValue::Integer(org_id),
    ])
    .await?;

    emit_event(
        db,
        org_id,
        "price_list.updated",
        "price_lists",
        price_list_id,
        Some(&json!({ "name": payload.name })),
        Some(user_id),
    )
    .await?;

    get_price_list(db, org_id, price_list_id).await
}

pub async fn archive_price_list(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    price_list_id: i64,
) -> Result<Value, AppError> {
    let _ = get_price_list(db, org_id, price_list_id).await?;

    let sql = "UPDATE price_lists SET archived_at = COALESCE(archived_at, datetime('now')), updated_at = datetime('now') WHERE id = ? AND org_id = ?";
    let stmt = db.prepare(sql).await?;
    stmt.query([
        LibsqlValue::Integer(price_list_id),
        LibsqlValue::Integer(org_id),
    ])
    .await?;

    emit_event(
        db,
        org_id,
        "price_list.archived",
        "price_lists",
        price_list_id,
        None,
        Some(user_id),
    )
    .await?;

    get_price_list(db, org_id, price_list_id).await
}

pub async fn restore_price_list(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    price_list_id: i64,
) -> Result<Value, AppError> {
    let pl = get_price_list(db, org_id, price_list_id).await?;
    let name = pl.get("name").and_then(|v| v.as_str()).unwrap_or("");

    let check = db
        .prepare("SELECT id FROM price_lists WHERE org_id = ? AND name = ? COLLATE NOCASE AND archived_at IS NULL AND id != ?")
        .await?;
    let mut check_rows = check
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(name.to_string()),
            LibsqlValue::Integer(price_list_id),
        ])
        .await?;
    if check_rows.next().await?.is_some() {
        return Err(AppError::Conflict(format!(
            "An active price list named '{}' already exists; rename this one before restoring",
            name
        )));
    }

    let sql = "UPDATE price_lists SET archived_at = NULL, updated_at = datetime('now') WHERE id = ? AND org_id = ?";
    let stmt = db.prepare(sql).await?;
    stmt.query([
        LibsqlValue::Integer(price_list_id),
        LibsqlValue::Integer(org_id),
    ])
    .await?;

    emit_event(
        db,
        org_id,
        "price_list.restored",
        "price_lists",
        price_list_id,
        None,
        Some(user_id),
    )
    .await?;

    get_price_list(db, org_id, price_list_id).await
}

pub async fn delete_price_list(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    price_list_id: i64,
) -> Result<(), AppError> {
    let _ = get_price_list(db, org_id, price_list_id).await?;

    let clear_clients = db
        .prepare("UPDATE clients SET price_list_id = NULL WHERE org_id = ? AND price_list_id = ?")
        .await?;
    clear_clients
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(price_list_id),
        ])
        .await?;

    let del_items = db
        .prepare("DELETE FROM price_list_items WHERE org_id = ? AND price_list_id = ?")
        .await?;
    del_items
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(price_list_id),
        ])
        .await?;

    let del_pl = db
        .prepare("DELETE FROM price_lists WHERE org_id = ? AND id = ?")
        .await?;
    del_pl
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(price_list_id),
        ])
        .await?;

    emit_event(
        db,
        org_id,
        "price_list.deleted",
        "price_lists",
        price_list_id,
        None,
        Some(user_id),
    )
    .await?;

    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub async fn list_price_list_items(
    db: &Connection,
    org_id: i64,
    price_list_id: i64,
    q: Option<&str>,
    category: Option<&str>,
    only_overridden: bool,
    archived: bool,
    limit: i64,
    offset: i64,
) -> Result<Value, AppError> {
    let _ = get_price_list(db, org_id, price_list_id).await?;

    let mut where_clauses = vec!["i.org_id = ?".to_string()];
    let mut params = vec![LibsqlValue::Integer(org_id)];

    if archived {
        where_clauses.push("i.archived_at IS NOT NULL".to_string());
    } else {
        where_clauses.push("i.archived_at IS NULL".to_string());
    }

    if let Some(cat) = category {
        where_clauses.push("i.category = ?".to_string());
        params.push(LibsqlValue::Text(cat.to_string()));
    }

    if let Some(search) = q {
        let pattern = format!(
            "%{}%",
            search
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        );
        where_clauses.push("(i.name LIKE ? ESCAPE '\\' OR i.sku LIKE ? ESCAPE '\\' OR i.barcode LIKE ? ESCAPE '\\')".to_string());
        params.push(LibsqlValue::Text(pattern.clone()));
        params.push(LibsqlValue::Text(pattern.clone()));
        params.push(LibsqlValue::Text(pattern));
    }

    if only_overridden {
        where_clauses.push("pli.price_minor IS NOT NULL".to_string());
    }

    let condition = where_clauses.join(" AND ");
    let count_sql = format!(
        r#"
        SELECT COUNT(*) AS n
        FROM items i
        LEFT JOIN price_list_items pli ON pli.org_id = i.org_id AND pli.price_list_id = ? AND pli.item_id = i.id
        WHERE {}
        "#,
        condition
    );
    let mut count_params = vec![LibsqlValue::Integer(price_list_id)];
    count_params.extend(params.clone());

    let count_stmt = db.prepare(&count_sql).await?;
    let mut count_rows = count_stmt.query(count_params).await?;
    let total = if let Some(row) = count_rows.next().await? {
        let r = row_to_json(&row)?;
        r.get("n").and_then(|v| v.as_i64()).unwrap_or(0)
    } else {
        0
    };

    let sql = format!(
        r#"
        SELECT i.id AS item_id, i.name, i.sku, i.barcode, i.unit, i.category,
               i.price_minor AS base_price_minor, pli.price_minor AS override_price_minor,
               COALESCE(pli.price_minor, i.price_minor) AS effective_price_minor,
               (pli.price_minor IS NOT NULL) AS is_overridden
        FROM items i
        LEFT JOIN price_list_items pli ON pli.org_id = i.org_id AND pli.price_list_id = ? AND pli.item_id = i.id
        WHERE {}
        ORDER BY i.name COLLATE NOCASE ASC, i.id ASC
        LIMIT ? OFFSET ?
        "#,
        condition
    );

    let mut query_params = vec![LibsqlValue::Integer(price_list_id)];
    query_params.extend(params);
    query_params.push(LibsqlValue::Integer(limit));
    query_params.push(LibsqlValue::Integer(offset));

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(query_params).await?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        out.push(r);
    }

    Ok(json!({
        "data": out,
        "total": total,
        "limit": limit,
        "offset": offset,
    }))
}

pub async fn update_price_list_items(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    price_list_id: i64,
    payload: PriceListItemsPayload,
) -> Result<Value, AppError> {
    let _ = get_price_list(db, org_id, price_list_id).await?;

    for item in &payload.items {
        if let Some(price) = item.price_minor {
            let upsert_sql = r#"
                INSERT INTO price_list_items (org_id, price_list_id, item_id, price_minor, updated_at)
                VALUES (?, ?, ?, ?, datetime('now'))
                ON CONFLICT (org_id, price_list_id, item_id)
                DO UPDATE SET price_minor = excluded.price_minor, updated_at = datetime('now')
            "#;
            let stmt = db.prepare(upsert_sql).await?;
            stmt.query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(price_list_id),
                LibsqlValue::Integer(item.item_id),
                LibsqlValue::Integer(price),
            ])
            .await?;
        } else {
            let del_sql = "DELETE FROM price_list_items WHERE org_id = ? AND price_list_id = ? AND item_id = ?";
            let stmt = db.prepare(del_sql).await?;
            stmt.query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(price_list_id),
                LibsqlValue::Integer(item.item_id),
            ])
            .await?;
        }
    }

    emit_event(
        db,
        org_id,
        "price_list_items.updated",
        "price_lists",
        price_list_id,
        Some(&json!({ "count": payload.items.len() })),
        Some(user_id),
    )
    .await?;

    Ok(json!({ "status": "ok", "updated": payload.items.len() }))
}

pub async fn list_assignments(
    db: &Connection,
    org_id: i64,
    client_id: Option<i64>,
    price_list_id: Option<i64>,
    q: Option<&str>,
    limit: i64,
    offset: i64,
) -> Result<Value, AppError> {
    let mut where_clauses = vec![
        "c.org_id = ?".to_string(),
        "c.price_list_id IS NOT NULL".to_string(),
    ];
    let mut params = vec![LibsqlValue::Integer(org_id)];

    if let Some(cid) = client_id {
        where_clauses.push("c.id = ?".to_string());
        params.push(LibsqlValue::Integer(cid));
    }

    if let Some(plid) = price_list_id {
        where_clauses.push("c.price_list_id = ?".to_string());
        params.push(LibsqlValue::Integer(plid));
    }

    if let Some(search) = q {
        let pattern = format!(
            "%{}%",
            search
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        );
        where_clauses.push("(c.name LIKE ? ESCAPE '\\' OR pl.name LIKE ? ESCAPE '\\')".to_string());
        params.push(LibsqlValue::Text(pattern.clone()));
        params.push(LibsqlValue::Text(pattern));
    }

    let condition = where_clauses.join(" AND ");
    let count_sql = format!(
        "SELECT COUNT(*) AS n FROM clients c JOIN price_lists pl ON pl.id = c.price_list_id AND pl.org_id = c.org_id WHERE {}",
        condition
    );
    let count_stmt = db.prepare(&count_sql).await?;
    let mut count_rows = count_stmt.query(params.clone()).await?;
    let total = if let Some(row) = count_rows.next().await? {
        let r = row_to_json(&row)?;
        r.get("n").and_then(|v| v.as_i64()).unwrap_or(0)
    } else {
        0
    };

    let sql = format!(
        r#"
        SELECT c.id AS client_id, c.name AS client_name, pl.id AS price_list_id, pl.name AS price_list_name
        FROM clients c
        JOIN price_lists pl ON pl.id = c.price_list_id AND pl.org_id = c.org_id
        WHERE {}
        ORDER BY c.name COLLATE NOCASE ASC
        LIMIT ? OFFSET ?
        "#,
        condition
    );

    let mut query_params = params;
    query_params.push(LibsqlValue::Integer(limit));
    query_params.push(LibsqlValue::Integer(offset));

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(query_params).await?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        out.push(r);
    }

    Ok(json!({
        "data": out,
        "total": total,
        "limit": limit,
        "offset": offset,
    }))
}

pub async fn assign_customer_price_list(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    client_id: i64,
    price_list_id: Option<i64>,
) -> Result<Value, AppError> {
    let check_client = db
        .prepare("SELECT 1 FROM clients WHERE org_id = ? AND id = ?")
        .await?;
    let mut cl_rows = check_client
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;
    if cl_rows.next().await?.is_none() {
        return Err(AppError::ResourceNotFound);
    }

    if let Some(plid) = price_list_id {
        let _ = get_price_list(db, org_id, plid).await?;
    }

    let sql = "UPDATE clients SET price_list_id = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?";
    let stmt = db.prepare(sql).await?;
    stmt.query([
        price_list_id
            .map(LibsqlValue::Integer)
            .unwrap_or(LibsqlValue::Null),
        LibsqlValue::Integer(org_id),
        LibsqlValue::Integer(client_id),
    ])
    .await?;

    emit_event(
        db,
        org_id,
        "customer.price_list_assigned",
        "clients",
        client_id,
        Some(&json!({ "price_list_id": price_list_id })),
        Some(user_id),
    )
    .await?;

    Ok(json!({
        "client_id": client_id,
        "price_list_id": price_list_id,
    }))
}
