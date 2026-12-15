use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[allow(dead_code)]
pub const PAGE_DEFAULT: i64 = 50;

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
    #[serde(default)]
    pub item_id: Option<i64>,
    #[serde(default)]
    pub sku: Option<String>,
    pub price_minor: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct PriceListItemsPayload {
    #[serde(alias = "items")]
    pub rows: Vec<PriceListItemEntry>,
    #[serde(default)]
    pub dry_run: bool,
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
        "item_count": row.get("item_count").and_then(|v| v.as_i64()).unwrap_or(0),
        "assigned_customer_count": row.get("assigned_customer_count").and_then(|v| v.as_i64()).unwrap_or(0),
        "meta_json": meta,
        "created_at": row.get("created_at").and_then(|v| v.as_str()).unwrap_or(""),
        "updated_at": row.get("updated_at").and_then(|v| v.as_str()).unwrap_or(""),
    })
}

pub async fn list_price_lists(
    db: &Connection,
    org_id: i64,
    q: Option<&str>,
    include_archived: bool,
    archived_only: bool,
    limit: i64,
    offset: i64,
) -> Result<Value, AppError> {
    let mut where_clauses = vec!["pl.org_id = ?".to_string()];
    let mut params = vec![LibsqlValue::Integer(org_id)];

    if archived_only {
        where_clauses.push("pl.archived_at IS NOT NULL".to_string());
    } else if !include_archived {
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
               (SELECT COUNT(*) FROM price_list_items pli WHERE pli.org_id = pl.org_id AND pli.price_list_id = pl.id) AS item_count,
               (SELECT COUNT(*) FROM clients c WHERE c.org_id = pl.org_id AND c.price_list_id = pl.id) AS assigned_customer_count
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
               (SELECT COUNT(*) FROM price_list_items pli WHERE pli.org_id = pl.org_id AND pli.price_list_id = pl.id) AS item_count,
               (SELECT COUNT(*) FROM clients c WHERE c.org_id = pl.org_id AND c.price_list_id = pl.id) AS assigned_customer_count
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
    db.execute(
        ins_sql,
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(payload.name.clone()),
            LibsqlValue::Text(payload.description),
            LibsqlValue::Text(meta_str),
        ],
    )
    .await?;

    let pl_id = {
        let mut id_rows = db.query("SELECT last_insert_rowid() AS id", ()).await?;
        let row = id_rows.next().await?.ok_or_else(|| {
            AppError::Internal("Failed to retrieve price_lists insert id".to_string())
        })?;
        row.get::<i64>(0)?
    };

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
    let list = get_price_list(db, org_id, price_list_id).await?;
    if list
        .get("archived_at")
        .is_some_and(|value| !value.is_null())
    {
        return Err(AppError::Conflict(
            "Restore this price list before editing it.".into(),
        ));
    }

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
    db.execute(
        upd_sql,
        [
            LibsqlValue::Text(payload.name.clone()),
            LibsqlValue::Text(payload.description),
            LibsqlValue::Text(meta_str),
            LibsqlValue::Integer(price_list_id),
            LibsqlValue::Integer(org_id),
        ],
    )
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
    db.execute(
        sql,
        [
            LibsqlValue::Integer(price_list_id),
            LibsqlValue::Integer(org_id),
        ],
    )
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
    db.execute(
        sql,
        [
            LibsqlValue::Integer(price_list_id),
            LibsqlValue::Integer(org_id),
        ],
    )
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
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let list = get_price_list(&tx, org_id, price_list_id).await?;
    if list.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::BadRequest(
            "Archive this price list before deleting it.".into(),
        ));
    }

    for table in ["clients", "price_list_items"] {
        let mut rows = tx
            .query(
                &format!("SELECT 1 FROM {table} WHERE org_id = ? AND price_list_id = ? LIMIT 1"),
                [org_id, price_list_id],
            )
            .await?;
        if rows.next().await?.is_some() {
            return Err(AppError::Conflict("This price list has linked records and cannot be deleted. Keep it archived to preserve its history.".into()));
        }
    }

    tx.execute(
        "DELETE FROM price_lists WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(price_list_id),
        ],
    )
    .await?;

    emit_event(
        &tx,
        org_id,
        "price_list.deleted",
        "price_lists",
        price_list_id,
        None,
        Some(user_id),
    )
    .await?;
    tx.commit().await?;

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
        SELECT i.id AS item_id, i.name, i.sku, i.barcode, i.unit, i.category, i.archived_at,
               i.price_minor AS base_price_minor, pli.price_minor AS price_minor,
               COALESCE(pli.price_minor, i.price_minor) AS effective_price_minor,
               CASE WHEN pli.price_minor IS NOT NULL THEN 'list' ELSE 'base' END AS source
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
        out.push(json!({
            "item_id": r.get("item_id").and_then(|v| v.as_i64()).unwrap_or(0),
            "name": r.get("name").and_then(|v| v.as_str()).unwrap_or(""),
            "sku": r.get("sku"),
            "barcode": r.get("barcode"),
            "unit": r.get("unit").and_then(|v| v.as_str()).unwrap_or("each"),
            "category": r.get("category").and_then(|v| v.as_str()).unwrap_or(""),
            "archived_at": r.get("archived_at"),
            "base_price_minor": r.get("base_price_minor").and_then(|v| v.as_i64()).unwrap_or(0),
            "price_minor": r.get("price_minor"),
            "effective_price_minor": r.get("effective_price_minor").and_then(|v| v.as_i64()).unwrap_or(0),
            "source": r.get("source").and_then(|v| v.as_str()).unwrap_or("base"),
        }));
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

    if payload.rows.is_empty() || payload.rows.len() > 500 {
        return Err(AppError::UnprocessableEntity(
            "Price list updates accept 1 to 500 rows per request".to_string(),
        ));
    }

    let mut by_id: std::collections::HashMap<i64, bool> = std::collections::HashMap::new();
    let mut by_sku: std::collections::HashMap<String, (i64, bool)> =
        std::collections::HashMap::new();
    let item_stmt = db
        .prepare(
            "SELECT id, sku, archived_at IS NOT NULL AS is_archived FROM items WHERE org_id = ?",
        )
        .await?;
    let mut item_rows = item_stmt.query([LibsqlValue::Integer(org_id)]).await?;
    while let Some(r) = item_rows.next().await? {
        let id: i64 = r.get(0)?;
        let sku: Option<String> = r.get(1)?;
        let is_archived: i64 = r.get(2)?;
        let archived_flag = is_archived != 0;
        by_id.insert(id, archived_flag);
        if let Some(s) = sku {
            let trimmed = s.trim().to_ascii_lowercase();
            if !trimmed.is_empty() {
                by_sku.insert(trimmed, (id, archived_flag));
            }
        }
    }

    let mut current_prices: std::collections::HashMap<i64, i64> = std::collections::HashMap::new();
    let pli_stmt = db
        .prepare("SELECT item_id, price_minor FROM price_list_items WHERE org_id = ? AND price_list_id = ?")
        .await?;
    let mut pli_rows = pli_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(price_list_id),
        ])
        .await?;
    while let Some(r) = pli_rows.next().await? {
        let id: i64 = r.get(0)?;
        let p: i64 = r.get(1)?;
        current_prices.insert(id, p);
    }

    let mut created = 0i64;
    let mut updated = 0i64;
    let mut removed = 0i64;
    let mut unchanged = 0i64;
    let mut errors: Vec<Value> = Vec::new();
    let mut results: Vec<Value> = Vec::new();
    let mut ops: Vec<(i64, Option<i64>)> = Vec::new();

    for (idx, row) in payload.rows.iter().enumerate() {
        let trimmed_sku = row.sku.as_deref().map(str::trim).filter(|s| !s.is_empty());

        let (resolved_id, archived_flag) = match (row.item_id, trimmed_sku) {
            (Some(_), Some(_)) | (None, None) => {
                errors.push(json!({
                    "index": idx,
                    "field": "item_id",
                    "message": "Provide either item_id or sku, not both",
                }));
                results.push(json!({
                    "index": idx,
                    "action": "error",
                    "item_id": Value::Null,
                }));
                continue;
            }
            (Some(id), None) => match by_id.get(&id) {
                Some(&arch) => (id, arch),
                None => {
                    errors.push(json!({
                        "index": idx,
                        "field": "item_id",
                        "message": "Unknown item",
                    }));
                    results.push(json!({
                        "index": idx,
                        "action": "error",
                        "item_id": Value::Null,
                    }));
                    continue;
                }
            },
            (None, Some(s)) => match by_sku.get(&s.to_ascii_lowercase()) {
                Some(&(id, arch)) => (id, arch),
                None => {
                    errors.push(json!({
                        "index": idx,
                        "field": "sku",
                        "message": "Unknown SKU",
                    }));
                    results.push(json!({
                        "index": idx,
                        "action": "error",
                        "item_id": Value::Null,
                    }));
                    continue;
                }
            },
        };

        if let Some(p) = row.price_minor {
            if p < 0 {
                errors.push(json!({
                    "index": idx,
                    "field": "price_minor",
                    "message": "Price cannot be negative",
                }));
                results.push(json!({
                    "index": idx,
                    "action": "error",
                    "item_id": resolved_id,
                }));
                continue;
            }
            if archived_flag {
                errors.push(json!({
                    "index": idx,
                    "field": "item_id",
                    "message": "Item is archived",
                }));
                results.push(json!({
                    "index": idx,
                    "action": "error",
                    "item_id": resolved_id,
                }));
                continue;
            }
            let action = match current_prices.get(&resolved_id).copied() {
                Some(prev) if prev == p => {
                    unchanged += 1;
                    "unchanged"
                }
                Some(_) => {
                    updated += 1;
                    current_prices.insert(resolved_id, p);
                    ops.push((resolved_id, Some(p)));
                    "update"
                }
                None => {
                    created += 1;
                    current_prices.insert(resolved_id, p);
                    ops.push((resolved_id, Some(p)));
                    "create"
                }
            };
            results.push(json!({
                "index": idx,
                "action": action,
                "item_id": resolved_id,
            }));
        } else {
            let action = if current_prices.remove(&resolved_id).is_some() {
                removed += 1;
                ops.push((resolved_id, None));
                "remove"
            } else {
                unchanged += 1;
                "unchanged"
            };
            results.push(json!({
                "index": idx,
                "action": action,
                "item_id": resolved_id,
            }));
        }
    }

    let report = json!({
        "dry_run": payload.dry_run,
        "created": created,
        "updated": updated,
        "removed": removed,
        "unchanged": unchanged,
        "errors": errors,
        "results": results,
    });

    if !payload.dry_run && !errors.is_empty() {
        return Err(AppError::UnprocessableDetail(report));
    }

    if !payload.dry_run && !ops.is_empty() {
        let tx = db
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        for (item_id, price_opt) in &ops {
            if let Some(price) = price_opt {
                tx.execute(
                    r#"
                        INSERT INTO price_list_items (org_id, price_list_id, item_id, price_minor, updated_at)
                        VALUES (?, ?, ?, ?, datetime('now'))
                        ON CONFLICT (org_id, price_list_id, item_id)
                        DO UPDATE SET price_minor = excluded.price_minor, updated_at = datetime('now')
                    "#,
                    [
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(price_list_id),
                        LibsqlValue::Integer(*item_id),
                        LibsqlValue::Integer(*price),
                    ],
                )
                .await?;
            } else {
                tx.execute(
                    "DELETE FROM price_list_items WHERE org_id = ? AND price_list_id = ? AND item_id = ?",
                    [
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(price_list_id),
                        LibsqlValue::Integer(*item_id),
                    ],
                )
                .await?;
            }
        }
        emit_event(
            &tx,
            org_id,
            "price_list_items.updated",
            "price_lists",
            price_list_id,
            Some(&json!({ "count": ops.len() })),
            Some(user_id),
        )
        .await?;
        tx.commit().await?;
    }

    Ok(report)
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
        SELECT c.id AS client_id, c.name AS client_name, pl.id AS price_list_id, pl.name AS price_list_name,
               (pl.archived_at IS NOT NULL) AS price_list_archived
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
        out.push(json!({
            "client_id": r.get("client_id").and_then(|v| v.as_i64()).unwrap_or(0),
            "client_name": r.get("client_name").and_then(|v| v.as_str()).unwrap_or(""),
            "price_list_id": r.get("price_list_id"),
            "price_list_name": r.get("price_list_name"),
            "price_list_archived": r.get("price_list_archived").and_then(|v| v.as_i64()).unwrap_or(0) != 0,
        }));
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
        .prepare("SELECT name FROM clients WHERE org_id = ? AND id = ?")
        .await?;
    let mut cl_rows = check_client
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;
    let client_name = match cl_rows.next().await? {
        Some(r) => r.get::<Option<String>>(0)?.unwrap_or_default(),
        None => return Err(AppError::ResourceNotFound),
    };

    let (price_list_name, price_list_archived) = if let Some(plid) = price_list_id {
        let pl = get_price_list(db, org_id, plid).await?;
        let name = pl
            .get("name")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let archived = !pl.get("archived_at").map(|v| v.is_null()).unwrap_or(true);
        (name, archived)
    } else {
        (None, false)
    };

    let sql = "UPDATE clients SET price_list_id = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?";
    db.execute(
        sql,
        [
            price_list_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ],
    )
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
        "client_name": client_name,
        "price_list_id": price_list_id,
        "price_list_name": price_list_name,
        "price_list_archived": price_list_archived,
    }))
}
