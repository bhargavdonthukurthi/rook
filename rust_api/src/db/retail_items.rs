use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[allow(dead_code)]
pub const PAGE_DEFAULT: i64 = 50;
#[allow(dead_code)]
pub const PAGE_MAX: i64 = 200;
pub const SKU_DEFAULT_PREFIX: &str = "ITM";
pub const SKU_PREFIX_LETTERS: usize = 3;
#[allow(dead_code)]
pub const SKU_DIGITS: usize = 4;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ItemPayload {
    pub name: String,
    #[serde(default)]
    pub sku: Option<String>,
    #[serde(default)]
    pub barcode: Option<String>,
    #[serde(default = "default_unit")]
    pub unit: String,
    #[serde(default)]
    pub category: String,
    pub price_minor: i64,
    #[serde(default)]
    pub cost_price_minor: Option<i64>,
    #[serde(default)]
    pub tax_rate: Option<f64>,
    #[serde(default)]
    pub track_stock: bool,
    #[serde(default)]
    pub reorder_level_milli: Option<i64>,
    #[serde(default)]
    pub meta_json: Value,
}

fn default_unit() -> String {
    "each".to_string()
}

pub fn sku_prefix(category: Option<&str>) -> String {
    let mut letters = String::new();
    if let Some(cat) = category {
        for ch in cat.chars() {
            if ch.is_ascii_alphabetic() {
                letters.push(ch.to_ascii_uppercase());
                if letters.len() == SKU_PREFIX_LETTERS {
                    break;
                }
            }
        }
    }
    if letters.is_empty() {
        SKU_DEFAULT_PREFIX.to_string()
    } else {
        letters
    }
}

pub fn shape_item(row: &Value) -> Value {
    let track_stock = match row.get("track_stock") {
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0) != 0,
        _ => false,
    };

    let meta = match row.get("meta_json") {
        Some(Value::Object(m)) => Value::Object(m.clone()),
        Some(Value::String(s)) => serde_json::from_str::<Value>(s).unwrap_or_else(|_| json!({})),
        _ => json!({}),
    };

    let raw_stock = row.get("stock_on_hand_milli").and_then(|v| v.as_i64());
    let stock_on_hand = if track_stock && raw_stock.is_some() {
        json!(raw_stock)
    } else {
        Value::Null
    };

    json!({
        "id": row.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
        "name": row.get("name").and_then(|v| v.as_str()).unwrap_or(""),
        "sku": row.get("sku"),
        "barcode": row.get("barcode"),
        "unit": row.get("unit").and_then(|v| v.as_str()).unwrap_or("each"),
        "category": row.get("category").and_then(|v| v.as_str()).unwrap_or(""),
        "price_minor": row.get("price_minor").and_then(|v| v.as_i64()).unwrap_or(0),
        "cost_price_minor": row.get("cost_price_minor"),
        "tax_rate": row.get("tax_rate").and_then(|v| v.as_f64()),
        "track_stock": track_stock,
        "reorder_level_milli": row.get("reorder_level_milli"),
        "archived_at": row.get("archived_at"),
        "stock_on_hand_milli": stock_on_hand,
        "meta_json": meta,
        "created_at": row.get("created_at").and_then(|v| v.as_str()).unwrap_or(""),
        "updated_at": row.get("updated_at").and_then(|v| v.as_str()).unwrap_or(""),
    })
}

#[allow(clippy::too_many_arguments)]
pub async fn list_items(
    db: &Connection,
    org_id: i64,
    inventory_enabled: bool,
    q: Option<&str>,
    sku: Option<&str>,
    barcode: Option<&str>,
    category: Option<&str>,
    archived: bool,
    track_stock: Option<bool>,
    stock: Option<&str>,
    limit: i64,
    offset: i64,
) -> Result<Value, AppError> {
    if stock.is_some() && !inventory_enabled {
        return Err(AppError::UnprocessableEntity(
            "stock filtering requires the inventory module".to_string(),
        ));
    }

    let stock_col = if inventory_enabled {
        "(SELECT COALESCE(SUM(sm.quantity_milli), 0) FROM stock_movements sm WHERE sm.org_id = i.org_id AND sm.item_id = i.id) AS stock_on_hand_milli"
    } else {
        "NULL AS stock_on_hand_milli"
    };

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

    if let Some(s) = sku {
        where_clauses.push("i.sku = ? COLLATE NOCASE".to_string());
        params.push(LibsqlValue::Text(s.to_string()));
    }

    if let Some(b) = barcode {
        where_clauses.push("i.barcode = ?".to_string());
        params.push(LibsqlValue::Text(b.to_string()));
    }

    if let Some(ts) = track_stock {
        where_clauses.push("i.track_stock = ?".to_string());
        params.push(LibsqlValue::Integer(if ts { 1 } else { 0 }));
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

    if let Some(st) = stock {
        if st == "low" {
            where_clauses.push("i.track_stock = 1 AND i.reorder_level_milli IS NOT NULL AND (SELECT COALESCE(SUM(sm.quantity_milli), 0) FROM stock_movements sm WHERE sm.org_id = i.org_id AND sm.item_id = i.id) <= i.reorder_level_milli".to_string());
        } else if st == "negative" {
            where_clauses.push("i.track_stock = 1 AND (SELECT COALESCE(SUM(sm.quantity_milli), 0) FROM stock_movements sm WHERE sm.org_id = i.org_id AND sm.item_id = i.id) < 0".to_string());
        }
    }

    let clause = where_clauses.join(" AND ");
    let count_sql = format!("SELECT COUNT(*) AS n FROM items i WHERE {}", clause);
    let count_stmt = db.prepare(&count_sql).await?;
    let mut count_rows = count_stmt.query(params.clone()).await?;
    let total = if let Some(row) = count_rows.next().await? {
        let r = row_to_json(&row)?;
        r.get("n").and_then(|v| v.as_i64()).unwrap_or(0)
    } else {
        0
    };

    let sql = format!(
        "SELECT i.*, {} FROM items i WHERE {} ORDER BY i.name COLLATE NOCASE ASC, i.id ASC LIMIT ? OFFSET ?",
        stock_col, clause
    );
    let mut query_params = params;
    query_params.push(LibsqlValue::Integer(limit));
    query_params.push(LibsqlValue::Integer(offset));

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(query_params).await?;
    let mut items = Vec::new();
    while let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        items.push(shape_item(&r));
    }

    Ok(json!({
        "data": items,
        "total": total,
        "limit": limit,
        "offset": offset,
    }))
}

pub async fn list_item_categories(db: &Connection, org_id: i64) -> Result<Vec<String>, AppError> {
    let sql = "SELECT DISTINCT category FROM items WHERE org_id = ? AND category <> '' ORDER BY category COLLATE NOCASE ASC, category ASC";
    let stmt = db.prepare(sql).await?;
    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;
    let mut cats = Vec::new();
    while let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        if let Some(c) = r.get("category").and_then(|v| v.as_str()) {
            cats.push(c.to_string());
        }
    }
    Ok(cats)
}

pub async fn suggest_item_sku(
    db: &Connection,
    org_id: i64,
    category: Option<&str>,
) -> Result<String, AppError> {
    let prefix = sku_prefix(category);
    let sql = "SELECT sku FROM items WHERE org_id = ? AND sku LIKE ? ESCAPE '\\'";
    let pattern = format!("{}-%", prefix);
    let stmt = db.prepare(sql).await?;
    let mut rows = stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Text(pattern)])
        .await?;

    let mut highest = 0i64;
    while let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        if let Some(sku) = r.get("sku").and_then(|v| v.as_str())
            && let Some(num_str) = sku.strip_prefix(&format!("{}-", prefix))
            && let Ok(num) = num_str.parse::<i64>()
        {
            highest = highest.max(num);
        }
    }

    loop {
        highest += 1;
        let candidate = format!("{}-{:04}", prefix, highest);
        let check_stmt = db
            .prepare("SELECT id FROM items WHERE org_id = ? AND sku = ? COLLATE NOCASE")
            .await?;
        let mut check_rows = check_stmt
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(candidate.clone()),
            ])
            .await?;
        if check_rows.next().await?.is_none() {
            return Ok(candidate);
        }
    }
}

pub async fn get_item(
    db: &Connection,
    org_id: i64,
    item_id: i64,
    inventory_enabled: bool,
) -> Result<Value, AppError> {
    let stock_col = if inventory_enabled {
        "(SELECT COALESCE(SUM(sm.quantity_milli), 0) FROM stock_movements sm WHERE sm.org_id = i.org_id AND sm.item_id = i.id) AS stock_on_hand_milli"
    } else {
        "NULL AS stock_on_hand_milli"
    };

    let sql = format!(
        "SELECT i.*, {} FROM items i WHERE i.org_id = ? AND i.id = ?",
        stock_col
    );
    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(item_id)])
        .await?;
    if let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        Ok(shape_item(&r))
    } else {
        Err(AppError::ResourceNotFound)
    }
}

pub async fn create_item(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payload: ItemPayload,
    inventory_enabled: bool,
) -> Result<Value, AppError> {
    if let Some(ref s) = payload.sku {
        let check = db
            .prepare("SELECT id FROM items WHERE org_id = ? AND sku = ? COLLATE NOCASE")
            .await?;
        let mut rows = check
            .query([LibsqlValue::Integer(org_id), LibsqlValue::Text(s.clone())])
            .await?;
        if rows.next().await?.is_some() {
            return Err(AppError::Conflict(format!(
                "SKU '{}' is already used by another item",
                s
            )));
        }
    }

    if let Some(ref b) = payload.barcode {
        let check = db
            .prepare("SELECT id FROM items WHERE org_id = ? AND barcode = ?")
            .await?;
        let mut rows = check
            .query([LibsqlValue::Integer(org_id), LibsqlValue::Text(b.clone())])
            .await?;
        if rows.next().await?.is_some() {
            return Err(AppError::Conflict(format!(
                "Barcode '{}' is already used by another item",
                b
            )));
        }
    }

    let meta_str = serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());
    let ins_sql = r#"
        INSERT INTO items (
            org_id, name, sku, barcode, unit, category, price_minor, cost_price_minor,
            tax_rate, track_stock, reorder_level_milli, meta_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    "#;
    let stmt = db.prepare(ins_sql).await?;
    stmt.query([
        LibsqlValue::Integer(org_id),
        LibsqlValue::Text(payload.name.clone()),
        payload
            .sku
            .clone()
            .map(LibsqlValue::Text)
            .unwrap_or(LibsqlValue::Null),
        payload
            .barcode
            .map(LibsqlValue::Text)
            .unwrap_or(LibsqlValue::Null),
        LibsqlValue::Text(payload.unit),
        LibsqlValue::Text(payload.category),
        LibsqlValue::Integer(payload.price_minor),
        payload
            .cost_price_minor
            .map(LibsqlValue::Integer)
            .unwrap_or(LibsqlValue::Null),
        payload
            .tax_rate
            .map(LibsqlValue::Real)
            .unwrap_or(LibsqlValue::Null),
        LibsqlValue::Integer(if payload.track_stock { 1 } else { 0 }),
        payload
            .reorder_level_milli
            .map(LibsqlValue::Integer)
            .unwrap_or(LibsqlValue::Null),
        LibsqlValue::Text(meta_str),
    ])
    .await?;

    let id_stmt = db.prepare("SELECT last_insert_rowid() AS id").await?;
    let mut id_rows = id_stmt.query(()).await?;
    let row = id_rows
        .next()
        .await?
        .ok_or_else(|| AppError::Internal("Failed to retrieve items insert id".to_string()))?;
    let item_id = row.get::<i64>(0)?;

    emit_event(
        db,
        org_id,
        "item.created",
        "items",
        item_id,
        Some(&json!({
            "name": payload.name,
            "sku": payload.sku,
            "price_minor": payload.price_minor
        })),
        Some(user_id),
    )
    .await?;

    get_item(db, org_id, item_id, inventory_enabled).await
}

pub async fn update_item(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    item_id: i64,
    payload: ItemPayload,
    inventory_enabled: bool,
) -> Result<Value, AppError> {
    let _ = get_item(db, org_id, item_id, false).await?;

    if let Some(ref s) = payload.sku {
        let check = db
            .prepare("SELECT id FROM items WHERE org_id = ? AND sku = ? COLLATE NOCASE AND id != ?")
            .await?;
        let mut rows = check
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(s.clone()),
                LibsqlValue::Integer(item_id),
            ])
            .await?;
        if rows.next().await?.is_some() {
            return Err(AppError::Conflict(format!(
                "SKU '{}' is already used by another item",
                s
            )));
        }
    }

    if let Some(ref b) = payload.barcode {
        let check = db
            .prepare("SELECT id FROM items WHERE org_id = ? AND barcode = ? AND id != ?")
            .await?;
        let mut rows = check
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(b.clone()),
                LibsqlValue::Integer(item_id),
            ])
            .await?;
        if rows.next().await?.is_some() {
            return Err(AppError::Conflict(format!(
                "Barcode '{}' is already used by another item",
                b
            )));
        }
    }

    let meta_str = serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());
    let upd_sql = r#"
        UPDATE items SET
            name = ?, sku = ?, barcode = ?, unit = ?, category = ?, price_minor = ?,
            cost_price_minor = ?, tax_rate = ?, track_stock = ?, reorder_level_milli = ?,
            meta_json = ?, updated_at = datetime('now')
        WHERE id = ? AND org_id = ?
    "#;
    let stmt = db.prepare(upd_sql).await?;
    stmt.query([
        LibsqlValue::Text(payload.name.clone()),
        payload
            .sku
            .clone()
            .map(LibsqlValue::Text)
            .unwrap_or(LibsqlValue::Null),
        payload
            .barcode
            .map(LibsqlValue::Text)
            .unwrap_or(LibsqlValue::Null),
        LibsqlValue::Text(payload.unit),
        LibsqlValue::Text(payload.category),
        LibsqlValue::Integer(payload.price_minor),
        payload
            .cost_price_minor
            .map(LibsqlValue::Integer)
            .unwrap_or(LibsqlValue::Null),
        payload
            .tax_rate
            .map(LibsqlValue::Real)
            .unwrap_or(LibsqlValue::Null),
        LibsqlValue::Integer(if payload.track_stock { 1 } else { 0 }),
        payload
            .reorder_level_milli
            .map(LibsqlValue::Integer)
            .unwrap_or(LibsqlValue::Null),
        LibsqlValue::Text(meta_str),
        LibsqlValue::Integer(item_id),
        LibsqlValue::Integer(org_id),
    ])
    .await?;

    emit_event(
        db,
        org_id,
        "item.updated",
        "items",
        item_id,
        Some(&json!({
            "name": payload.name,
            "sku": payload.sku,
            "price_minor": payload.price_minor
        })),
        Some(user_id),
    )
    .await?;

    get_item(db, org_id, item_id, inventory_enabled).await
}

pub async fn archive_item(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    item_id: i64,
    inventory_enabled: bool,
) -> Result<Value, AppError> {
    let _ = get_item(db, org_id, item_id, false).await?;

    let sql = "UPDATE items SET archived_at = COALESCE(archived_at, datetime('now')), updated_at = datetime('now') WHERE id = ? AND org_id = ?";
    let stmt = db.prepare(sql).await?;
    stmt.query([LibsqlValue::Integer(item_id), LibsqlValue::Integer(org_id)])
        .await?;

    emit_event(
        db,
        org_id,
        "item.archived",
        "items",
        item_id,
        None,
        Some(user_id),
    )
    .await?;

    get_item(db, org_id, item_id, inventory_enabled).await
}

pub async fn restore_item(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    item_id: i64,
    inventory_enabled: bool,
) -> Result<Value, AppError> {
    let _ = get_item(db, org_id, item_id, false).await?;

    let sql = "UPDATE items SET archived_at = NULL, updated_at = datetime('now') WHERE id = ? AND org_id = ?";
    let stmt = db.prepare(sql).await?;
    stmt.query([LibsqlValue::Integer(item_id), LibsqlValue::Integer(org_id)])
        .await?;

    emit_event(
        db,
        org_id,
        "item.restored",
        "items",
        item_id,
        None,
        Some(user_id),
    )
    .await?;

    get_item(db, org_id, item_id, inventory_enabled).await
}

pub async fn delete_item(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    item_id: i64,
) -> Result<(), AppError> {
    let _ = get_item(db, org_id, item_id, false).await?;

    // Check movements
    let sm_check = db
        .prepare("SELECT 1 FROM stock_movements WHERE org_id = ? AND item_id = ? LIMIT 1")
        .await?;
    let mut sm_rows = sm_check
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(item_id)])
        .await?;
    if sm_rows.next().await?.is_some() {
        return Err(AppError::Conflict(
            "This item has stock movements and cannot be deleted; archive it instead".to_string(),
        ));
    }

    // Check sales / invoices
    let patterns = [
        format!("%\"itemId\": {}%", item_id),
        format!("%\"itemId\":{}%", item_id),
    ];
    for p in &patterns {
        let ae_check = db
            .prepare("SELECT 1 FROM account_entries WHERE org_id = ? AND items_json LIKE ? LIMIT 1")
            .await?;
        let mut ae_rows = ae_check
            .query([LibsqlValue::Integer(org_id), LibsqlValue::Text(p.clone())])
            .await?;
        if ae_rows.next().await?.is_some() {
            return Err(AppError::Conflict(
                "This item is used on sales or invoices and cannot be deleted; archive it instead"
                    .to_string(),
            ));
        }

        let doc_check = db
            .prepare("SELECT 1 FROM documents WHERE org_id = ? AND items_json LIKE ? LIMIT 1")
            .await?;
        let mut doc_rows = doc_check
            .query([LibsqlValue::Integer(org_id), LibsqlValue::Text(p.clone())])
            .await?;
        if doc_rows.next().await?.is_some() {
            return Err(AppError::Conflict(
                "This item is used on sales or invoices and cannot be deleted; archive it instead"
                    .to_string(),
            ));
        }
    }

    let del_pli = db
        .prepare("DELETE FROM price_list_items WHERE org_id = ? AND item_id = ?")
        .await?;
    del_pli
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(item_id)])
        .await?;

    let del_item = db
        .prepare("DELETE FROM items WHERE org_id = ? AND id = ?")
        .await?;
    del_item
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(item_id)])
        .await?;

    emit_event(
        db,
        org_id,
        "item.deleted",
        "items",
        item_id,
        None,
        Some(user_id),
    )
    .await?;

    Ok(())
}
