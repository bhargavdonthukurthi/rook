use super::customer_accounts::org_today;
use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub const MOVEMENT_REASONS: &[&str] = &[
    "opening",
    "purchase",
    "sale",
    "return",
    "adjustment",
    "void_restore",
];
pub const POSITIVE_ONLY_REASONS: &[&str] = &["opening", "purchase", "return"];

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct StockMovementPayload {
    pub item_id: i64,
    pub quantity_milli: i64,
    pub reason: String,
    #[serde(default)]
    pub unit_cost_minor: Option<i64>,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub movement_date: Option<String>,
}

#[allow(clippy::too_many_arguments)]
pub async fn list_stock_movements(
    db: &Connection,
    org_id: i64,
    can_see_cost: bool,
    item_id: Option<i64>,
    reason: Option<&str>,
    date_from: Option<&str>,
    date_to: Option<&str>,
    limit: i64,
    offset: i64,
) -> Result<Value, AppError> {
    if let Some(r) = reason
        && !MOVEMENT_REASONS.contains(&r)
    {
        return Err(AppError::UnprocessableEntity(format!(
            "reason must be one of {}",
            MOVEMENT_REASONS.join(", ")
        )));
    }

    let mut where_clauses = vec!["m.org_id = ?".to_string()];
    let mut params = vec![LibsqlValue::Integer(org_id)];

    if let Some(id) = item_id {
        where_clauses.push("m.item_id = ?".to_string());
        params.push(LibsqlValue::Integer(id));
    }
    if let Some(r) = reason {
        where_clauses.push("m.reason = ?".to_string());
        params.push(LibsqlValue::Text(r.to_string()));
    }
    if let Some(df) = date_from {
        where_clauses.push("m.movement_date >= ?".to_string());
        params.push(LibsqlValue::Text(df.to_string()));
    }
    if let Some(dt) = date_to {
        where_clauses.push("m.movement_date <= ?".to_string());
        params.push(LibsqlValue::Text(dt.to_string()));
    }

    let condition = where_clauses.join(" AND ");
    let count_sql = format!(
        "SELECT COUNT(*) AS n FROM stock_movements m WHERE {}",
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
        SELECT m.id, m.item_id, i.name AS item_name, m.quantity_milli, m.reason,
               m.reference_type, m.reference_id, m.unit_cost_minor, m.note,
               m.movement_date, m.created_by_user_id, m.created_at
        FROM stock_movements m
        JOIN items i ON i.id = m.item_id AND i.org_id = m.org_id
        WHERE {}
        ORDER BY m.movement_date DESC, m.id DESC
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
        let mut r = row_to_json(&row)?;
        if !can_see_cost && let Value::Object(ref mut map) = r {
            map.insert("unit_cost_minor".to_string(), Value::Null);
        }
        out.push(r);
    }

    Ok(json!({
        "data": out,
        "total": total,
        "limit": limit,
        "offset": offset,
    }))
}

pub async fn record_stock_movement(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    role: &str,
    payload: StockMovementPayload,
) -> Result<Value, AppError> {
    if payload.quantity_milli == 0 {
        return Err(AppError::UnprocessableEntity(
            "quantity_milli cannot be zero".to_string(),
        ));
    }

    if POSITIVE_ONLY_REASONS.contains(&payload.reason.as_str()) && payload.quantity_milli < 0 {
        return Err(AppError::UnprocessableEntity(format!(
            "a {} must add stock (a positive quantity); use an adjustment to take stock out",
            payload.reason
        )));
    }

    if payload.reason == "adjustment" && role != "owner" && role != "admin" {
        return Err(AppError::CustomForbidden(
            "Only an owner or admin can record a stock adjustment".to_string(),
        ));
    }

    let check_item = db
        .prepare("SELECT track_stock FROM items WHERE org_id = ? AND id = ?")
        .await?;
    let mut item_rows = check_item
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(payload.item_id),
        ])
        .await?;
    let item = match item_rows.next().await? {
        Some(r) => row_to_json(&r)?,
        None => return Err(AppError::ResourceNotFound),
    };

    let track_stock = item
        .get("track_stock")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    if track_stock == 0 {
        return Err(AppError::UnprocessableEntity(
            "This item does not track stock; turn on stock tracking for it first".to_string(),
        ));
    }

    let today = org_today(db, org_id).await?;
    if role == "cashier"
        && let Some(ref d) = payload.movement_date
        && d != &today
    {
        return Err(AppError::CustomForbidden(
            "A cashier can only record entries dated today".to_string(),
        ));
    }
    let movement_date = payload.movement_date.unwrap_or(today);
    let unit_cost_minor = if role == "cashier" || role == "viewer" {
        None
    } else {
        payload.unit_cost_minor
    };

    let ins_sql = r#"
        INSERT INTO stock_movements (
            org_id, item_id, quantity_milli, reason, reference_type, reference_id,
            unit_cost_minor, note, movement_date, created_by_user_id
        ) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)
    "#;
    db.execute(
        ins_sql,
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(payload.item_id),
            LibsqlValue::Integer(payload.quantity_milli),
            LibsqlValue::Text(payload.reason.clone()),
            unit_cost_minor
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(payload.note),
            LibsqlValue::Text(movement_date),
            LibsqlValue::Integer(user_id),
        ],
    )
    .await?;

    let mov_id = db.last_insert_rowid();

    emit_event(
        db,
        org_id,
        "stock.adjusted",
        "stock_movements",
        mov_id,
        Some(&json!({
            "item_id": payload.item_id,
            "quantity_milli": payload.quantity_milli,
            "reason": payload.reason
        })),
        Some(user_id),
    )
    .await?;

    let get_sql = r#"
        SELECT m.id, m.item_id, i.name AS item_name, m.quantity_milli, m.reason,
               m.reference_type, m.reference_id, m.unit_cost_minor, m.note,
               m.movement_date, m.created_by_user_id, m.created_at
        FROM stock_movements m
        JOIN items i ON i.id = m.item_id AND i.org_id = m.org_id
        WHERE m.org_id = ? AND m.id = ?
    "#;
    let get_stmt = db.prepare(get_sql).await?;
    let mut get_rows = get_stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(mov_id)])
        .await?;
    let r = get_rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    row_to_json(&r)
}

pub async fn stock_summary(
    db: &Connection,
    org_id: i64,
    can_see_cost: bool,
) -> Result<Value, AppError> {
    let sql = r#"
        WITH s AS (
            SELECT i.cost_price_minor AS cost, i.reorder_level_milli AS reorder,
                   i.archived_at IS NOT NULL AS archived,
                   COALESCE(SUM(m.quantity_milli), 0) AS on_hand
            FROM items i
            LEFT JOIN stock_movements m ON m.org_id = i.org_id AND m.item_id = i.id
            WHERE i.org_id = ? AND i.track_stock = 1
            GROUP BY i.id
        )
        SELECT
            COALESCE(SUM(CASE WHEN archived = 0 THEN 1 ELSE 0 END), 0) AS tracked_items,
            COALESCE(SUM(CASE WHEN archived = 0 AND reorder IS NOT NULL AND on_hand <= reorder THEN 1 ELSE 0 END), 0) AS low_stock_count,
            COALESCE(SUM(CASE WHEN archived = 0 AND on_hand < 0 THEN 1 ELSE 0 END), 0) AS negative_count,
            COALESCE(SUM(CASE WHEN cost IS NOT NULL AND on_hand > 0 THEN (on_hand * cost + 500) / 1000 ELSE 0 END), 0) AS stock_value_minor,
            COALESCE(SUM(CASE WHEN archived = 1 AND cost IS NOT NULL AND on_hand > 0 THEN (on_hand * cost + 500) / 1000 ELSE 0 END), 0) AS archived_stock_value_minor,
            COALESCE(SUM(CASE WHEN archived = 1 AND on_hand > 0 THEN 1 ELSE 0 END), 0) AS archived_items_with_stock
        FROM s
    "#;
    let stmt = db.prepare(sql).await?;
    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;
    let row = if let Some(r) = rows.next().await? {
        row_to_json(&r)?
    } else {
        json!({})
    };

    let mut res = json!({
        "tracked_items": row.get("tracked_items").and_then(|v| v.as_i64()).unwrap_or(0),
        "low_stock_count": row.get("low_stock_count").and_then(|v| v.as_i64()).unwrap_or(0),
        "negative_count": row.get("negative_count").and_then(|v| v.as_i64()).unwrap_or(0),
        "stock_value_minor": row.get("stock_value_minor").and_then(|v| v.as_i64()).unwrap_or(0),
        "archived_stock_value_minor": row.get("archived_stock_value_minor").and_then(|v| v.as_i64()).unwrap_or(0),
        "archived_items_with_stock": row.get("archived_items_with_stock").and_then(|v| v.as_i64()).unwrap_or(0),
    });

    if !can_see_cost && let Value::Object(ref mut map) = res {
        map.insert("stock_value_minor".to_string(), Value::Null);
        map.insert("archived_stock_value_minor".to_string(), Value::Null);
    }

    Ok(res)
}

/// Returns whether the `inventory` module is enabled for the organization.
pub async fn inventory_enabled(db: &Connection, org_id: i64) -> Result<bool, AppError> {
    crate::auth::is_module_enabled_for_org(db, org_id, "inventory").await
}

#[allow(dead_code)]
pub async fn stage_sale_deduction(
    db: &Connection,
    org_id: i64,
    entry_id: i64,
    lines: &[Value],
    movement_date: &str,
    user_id: Option<i64>,
) -> Result<(), AppError> {
    stage_stock_delta(
        db,
        org_id,
        entry_id,
        lines,
        movement_date,
        user_id,
        -1,
        "sale",
        "stock.deducted",
    )
    .await
}

/// Stages a sale stock deduction directly on an active transaction connection (`&tx`).
pub async fn stage_sale_deduction_tx(
    tx_conn: &Connection,
    org_id: i64,
    entry_id: i64,
    lines: &[Value],
    movement_date: &str,
    user_id: Option<i64>,
) -> Result<(), AppError> {
    stage_stock_delta_inner(
        tx_conn,
        org_id,
        entry_id,
        lines,
        movement_date,
        user_id,
        -1,
        "sale",
        "stock.deducted",
    )
    .await
}

pub async fn stage_return_restock(
    db: &Connection,
    org_id: i64,
    entry_id: i64,
    lines: &[Value],
    movement_date: &str,
    user_id: Option<i64>,
) -> Result<(), AppError> {
    stage_stock_delta(
        db,
        org_id,
        entry_id,
        lines,
        movement_date,
        user_id,
        1,
        "return",
        "stock.restored",
    )
    .await
}

/// Stages a return stock restock directly on an active transaction connection (`&tx`).
pub async fn stage_return_restock_tx(
    tx_conn: &Connection,
    org_id: i64,
    entry_id: i64,
    lines: &[Value],
    movement_date: &str,
    user_id: Option<i64>,
) -> Result<(), AppError> {
    stage_stock_delta_inner(
        tx_conn,
        org_id,
        entry_id,
        lines,
        movement_date,
        user_id,
        1,
        "return",
        "stock.restored",
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn stage_stock_delta(
    db: &Connection,
    org_id: i64,
    entry_id: i64,
    lines: &[Value],
    movement_date: &str,
    user_id: Option<i64>,
    sign: i64,
    reason: &str,
    event_type: &str,
) -> Result<(), AppError> {
    let tx = db.transaction().await?;
    let res = stage_stock_delta_inner(
        &tx,
        org_id,
        entry_id,
        lines,
        movement_date,
        user_id,
        sign,
        reason,
        event_type,
    )
    .await;
    match res {
        Ok(()) => {
            tx.commit().await?;
            Ok(())
        }
        Err(e) => {
            let _ = tx.rollback().await;
            Err(e)
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn stage_stock_delta_inner(
    conn: &Connection,
    org_id: i64,
    entry_id: i64,
    lines: &[Value],
    movement_date: &str,
    user_id: Option<i64>,
    sign: i64,
    reason: &str,
    event_type: &str,
) -> Result<(), AppError> {
    let mut moved: std::collections::HashMap<i64, i64> = std::collections::HashMap::new();

    for line in lines {
        let item_id = line
            .get("item_id")
            .or_else(|| line.get("itemId"))
            .and_then(|v| v.as_i64());
        if let Some(id) = item_id {
            let stmt = conn
                .prepare("SELECT track_stock FROM items WHERE org_id = ? AND id = ?")
                .await?;
            let mut rows = stmt
                .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(id)])
                .await?;
            if let Some(r) = rows.next().await? {
                let track = r.get::<i64>(0).unwrap_or(0);
                if track == 1 {
                    let qty = line.get("quantity").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    let qty_milli = (qty * 1000.0).round() as i64;
                    if qty_milli != 0 {
                        *moved.entry(id).or_insert(0) += qty_milli;
                    }
                }
            }
            while rows.next().await?.is_some() {}
        }
    }

    if moved.is_empty() {
        return Ok(());
    }

    let ins_sql = r#"
        INSERT INTO stock_movements (
            org_id, item_id, quantity_milli, reason, reference_type, reference_id,
            unit_cost_minor, note, movement_date, created_by_user_id
        ) VALUES (?, ?, ?, ?, 'account_entry', ?, NULL, '', ?, ?)
    "#;

    let mut event_items = Vec::new();
    for (item_id, qty_milli) in &moved {
        let actual_delta = sign * qty_milli;
        conn.execute(
            ins_sql,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(*item_id),
                LibsqlValue::Integer(actual_delta),
                LibsqlValue::Text(reason.to_string()),
                LibsqlValue::Integer(entry_id),
                LibsqlValue::Text(movement_date.to_string()),
                user_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
            ],
        )
        .await?;

        event_items.push(json!({
            "item_id": item_id,
            "quantity_milli": actual_delta,
        }));
    }

    emit_event(
        conn,
        org_id,
        event_type,
        "stock_movements",
        entry_id,
        Some(&json!({
            "reference_type": "account_entry",
            "reference_id": entry_id,
            "items": event_items,
        })),
        user_id,
    )
    .await?;

    Ok(())
}

pub async fn stage_void_restore(
    db: &Connection,
    org_id: i64,
    entry_id: i64,
    movement_date: &str,
    user_id: Option<i64>,
) -> Result<(), AppError> {
    let tx = db.transaction().await?;
    match stage_void_restore_inner(&tx, org_id, entry_id, movement_date, user_id).await {
        Ok(()) => {
            tx.commit().await?;
            Ok(())
        }
        Err(e) => {
            let _ = tx.rollback().await;
            Err(e)
        }
    }
}

/// Stages a void stock reversal directly on an active transaction connection (`&tx`).
pub async fn stage_void_restore_tx(
    tx_conn: &Connection,
    org_id: i64,
    entry_id: i64,
    movement_date: &str,
    user_id: Option<i64>,
) -> Result<(), AppError> {
    stage_void_restore_inner(tx_conn, org_id, entry_id, movement_date, user_id).await
}

async fn stage_void_restore_inner(
    conn: &Connection,
    org_id: i64,
    entry_id: i64,
    movement_date: &str,
    user_id: Option<i64>,
) -> Result<(), AppError> {
    let stmt = conn
        .prepare(
            "SELECT item_id, quantity_milli FROM stock_movements WHERE org_id = ? AND reference_type = 'account_entry' AND reference_id = ?",
        )
        .await?;
    let mut rows = stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(entry_id)])
        .await?;

    let mut net_by_item: std::collections::HashMap<i64, i64> = std::collections::HashMap::new();
    while let Some(row) = rows.next().await? {
        let item_id: i64 = row.get(0)?;
        let qty: i64 = row.get(1)?;
        *net_by_item.entry(item_id).or_insert(0) += qty;
    }

    let to_reverse: Vec<(i64, i64)> = net_by_item
        .into_iter()
        .filter(|(_, net)| *net != 0)
        .collect();
    if to_reverse.is_empty() {
        return Ok(());
    }

    let ins_sql = r#"
        INSERT INTO stock_movements (
            org_id, item_id, quantity_milli, reason, reference_type, reference_id,
            unit_cost_minor, note, movement_date, created_by_user_id
        ) VALUES (?, ?, ?, 'void_restore', 'account_entry', ?, NULL, '', ?, ?)
    "#;

    let mut event_items = Vec::new();
    for (item_id, net_qty) in &to_reverse {
        let restore_qty = -net_qty;
        conn.execute(
            ins_sql,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(*item_id),
                LibsqlValue::Integer(restore_qty),
                LibsqlValue::Integer(entry_id),
                LibsqlValue::Text(movement_date.to_string()),
                user_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
            ],
        )
        .await?;

        event_items.push(json!({
            "item_id": item_id,
            "quantity_milli": restore_qty,
        }));
    }

    emit_event(
        conn,
        org_id,
        "stock.restored",
        "stock_movements",
        entry_id,
        Some(&json!({
            "reference_type": "account_entry",
            "reference_id": entry_id,
            "items": event_items,
        })),
        user_id,
    )
    .await?;

    Ok(())
}
