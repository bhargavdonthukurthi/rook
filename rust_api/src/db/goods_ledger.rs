use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use chrono::Utc;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct GoodsReceiptPayload {
    pub client_id: i64,
    pub description: String,
    pub quantity_milli: i64,
    #[serde(default)]
    pub unit: String,
    #[serde(default)]
    pub entry_date: Option<String>,
    #[serde(default)]
    pub ticket_ref: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub meta_json: Value,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct GoodsReleasePayload {
    pub quantity_milli: i64,
    #[serde(default)]
    pub entry_date: Option<String>,
    #[serde(default)]
    pub ticket_ref: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub meta_json: Value,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct GoodsUpdatePayload {
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub unit: Option<String>,
    #[serde(default)]
    pub ticket_ref: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
}

pub async fn get_holding(db: &Connection, org_id: i64, entry_id: i64) -> Result<Value, AppError> {
    let sql = r#"
        SELECT g.id, g.client_id, COALESCE(c.name, '') AS client_name, g.description, g.quantity_milli, g.unit, g.entry_date,
               g.ticket_ref, g.note, g.created_at,
               COALESCE((SELECT SUM(o.quantity_milli) FROM goods_ledger_entries o WHERE o.org_id = g.org_id AND o.parent_entry_id = g.id AND o.direction = 'OUT'), 0) AS released_milli
        FROM goods_ledger_entries g
        LEFT JOIN clients c ON c.id = g.client_id AND c.org_id = g.org_id
        WHERE g.id = ? AND g.org_id = ? AND g.direction = 'IN'
    "#;
    let stmt = db.prepare(sql).await?;
    let mut rows = stmt
        .query([LibsqlValue::Integer(entry_id), LibsqlValue::Integer(org_id)])
        .await?;
    let row = match rows.next().await? {
        Some(r) => row_to_json(&r)?,
        None => return Err(AppError::NotFound),
    };

    let rel_sql = "SELECT id, parent_entry_id, quantity_milli, entry_date, note, created_at FROM goods_ledger_entries WHERE org_id = ? AND direction = 'OUT' AND parent_entry_id = ? ORDER BY entry_date ASC, id ASC";
    let rel_stmt = db.prepare(rel_sql).await?;
    let mut rel_rows = rel_stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(entry_id)])
        .await?;
    let mut releases = Vec::new();
    while let Some(r) = rel_rows.next().await? {
        let rel_json = row_to_json(&r)?;
        releases.push(json!({
            "id": rel_json.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
            "parent_entry_id": rel_json.get("parent_entry_id").and_then(|v| v.as_i64()).unwrap_or(0),
            "quantity_milli": rel_json.get("quantity_milli").and_then(|v| v.as_i64()).unwrap_or(0),
            "entry_date": rel_json.get("entry_date").and_then(|v| v.as_str()).unwrap_or(""),
            "note": rel_json.get("note").and_then(|v| v.as_str()).unwrap_or(""),
            "created_at": rel_json.get("created_at").and_then(|v| v.as_str()).unwrap_or(""),
        }));
    }

    let quantity = row
        .get("quantity_milli")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let released = row
        .get("released_milli")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let held = quantity - released;
    let status = if held <= 0 {
        "released"
    } else if released > 0 {
        "partially_released"
    } else {
        "held"
    };

    Ok(json!({
        "id": row.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
        "client_id": row.get("client_id").and_then(|v| v.as_i64()).unwrap_or(0),
        "client_name": row.get("client_name").and_then(|v| v.as_str()).unwrap_or(""),
        "direction": "IN",
        "description": row.get("description").and_then(|v| v.as_str()).unwrap_or(""),
        "quantity_milli": quantity,
        "unit": row.get("unit").and_then(|v| v.as_str()).unwrap_or(""),
        "entry_date": row.get("entry_date").and_then(|v| v.as_str()).unwrap_or(""),
        "ticket_ref": row.get("ticket_ref").and_then(|v| v.as_str()).unwrap_or(""),
        "note": row.get("note").and_then(|v| v.as_str()).unwrap_or(""),
        "released_milli": released,
        "held_milli": held,
        "status": status,
        "releases": releases,
        "created_at": row.get("created_at").and_then(|v| v.as_str()).unwrap_or(""),
    }))
}

pub async fn list_goods_ledger(
    db: &Connection,
    org_id: i64,
    client_id: Option<i64>,
    status: Option<&str>,
    q: Option<&str>,
    limit: i64,
    offset: i64,
) -> Result<Value, AppError> {
    let st = status.unwrap_or("held");
    if !["held", "released", "all"].contains(&st) {
        return Err(AppError::UnprocessableEntity(
            "status must be one of held, released, all".to_string(),
        ));
    }

    let mut where_clauses = vec!["g.org_id = ?".to_string(), "g.direction = 'IN'".to_string()];
    let mut params = vec![LibsqlValue::Integer(org_id)];

    if let Some(cid) = client_id {
        where_clauses.push("g.client_id = ?".to_string());
        params.push(LibsqlValue::Integer(cid));
    }

    let released_subquery = "COALESCE((SELECT SUM(o.quantity_milli) FROM goods_ledger_entries o WHERE o.org_id = g.org_id AND o.parent_entry_id = g.id AND o.direction = 'OUT'), 0)";
    if st == "held" {
        where_clauses.push(format!("g.quantity_milli - {} > 0", released_subquery));
    } else if st == "released" {
        where_clauses.push(format!("g.quantity_milli - {} <= 0", released_subquery));
    }

    if let Some(term) = q {
        let trimmed = term.trim();
        if !trimmed.is_empty() {
            let escaped = trimmed
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_");
            let pat = format!("%{}%", escaped.to_lowercase());
            where_clauses.push(
                "(LOWER(g.description) LIKE ? ESCAPE '\\' OR LOWER(g.ticket_ref) LIKE ? ESCAPE '\\' OR LOWER(g.note) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(c.name, '')) LIKE ? ESCAPE '\\')".to_string()
            );
            params.push(LibsqlValue::Text(pat.clone()));
            params.push(LibsqlValue::Text(pat.clone()));
            params.push(LibsqlValue::Text(pat.clone()));
            params.push(LibsqlValue::Text(pat));
        }
    }

    let condition = where_clauses.join(" AND ");
    let count_sql = format!(
        "SELECT COUNT(*) AS n FROM goods_ledger_entries g LEFT JOIN clients c ON c.id = g.client_id AND c.org_id = g.org_id WHERE {}",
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
        SELECT g.id, g.client_id, COALESCE(c.name, '') AS client_name, g.description, g.quantity_milli, g.unit, g.entry_date,
               g.ticket_ref, g.note, g.created_at,
               {released_subquery} AS released_milli
        FROM goods_ledger_entries g
        LEFT JOIN clients c ON c.id = g.client_id AND c.org_id = g.org_id
        WHERE {condition}
        ORDER BY g.entry_date DESC, g.id DESC
        LIMIT ? OFFSET ?
        "#,
    );

    let mut query_params = params;
    query_params.push(LibsqlValue::Integer(limit));
    query_params.push(LibsqlValue::Integer(offset));

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(query_params).await?;
    let mut parent_rows = Vec::new();
    let mut entry_ids = Vec::new();
    while let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        if let Some(id) = r.get("id").and_then(|v| v.as_i64()) {
            entry_ids.push(id);
        }
        parent_rows.push(r);
    }

    let mut releases_by_parent: BTreeMap<i64, Vec<Value>> = BTreeMap::new();
    if !entry_ids.is_empty() {
        let placeholders = vec!["?"; entry_ids.len()].join(",");
        let rel_sql = format!(
            "SELECT id, parent_entry_id, quantity_milli, entry_date, note, created_at \
             FROM goods_ledger_entries \
             WHERE org_id = ? AND direction = 'OUT' AND parent_entry_id IN ({placeholders}) \
             ORDER BY entry_date ASC, id ASC"
        );
        let mut rel_params = vec![LibsqlValue::Integer(org_id)];
        for id in &entry_ids {
            rel_params.push(LibsqlValue::Integer(*id));
        }
        let rel_stmt = db.prepare(&rel_sql).await?;
        let mut rel_rows = rel_stmt.query(rel_params).await?;
        while let Some(r) = rel_rows.next().await? {
            let rel_json = row_to_json(&r)?;
            let parent_id = rel_json
                .get("parent_entry_id")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            releases_by_parent.entry(parent_id).or_default().push(json!({
                "id": rel_json.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
                "parent_entry_id": parent_id,
                "quantity_milli": rel_json.get("quantity_milli").and_then(|v| v.as_i64()).unwrap_or(0),
                "entry_date": rel_json.get("entry_date").and_then(|v| v.as_str()).unwrap_or(""),
                "note": rel_json.get("note").and_then(|v| v.as_str()).unwrap_or(""),
                "created_at": rel_json.get("created_at").and_then(|v| v.as_str()).unwrap_or(""),
            }));
        }
    }

    let mut data = Vec::with_capacity(parent_rows.len());
    for row in parent_rows {
        let id = row.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let quantity = row
            .get("quantity_milli")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let released = row
            .get("released_milli")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let held = quantity - released;
        let row_status = if held <= 0 {
            "released"
        } else if released > 0 {
            "partially_released"
        } else {
            "held"
        };
        let releases = releases_by_parent.remove(&id).unwrap_or_default();
        data.push(json!({
            "id": id,
            "client_id": row.get("client_id").and_then(|v| v.as_i64()).unwrap_or(0),
            "client_name": row.get("client_name").and_then(|v| v.as_str()).unwrap_or(""),
            "direction": "IN",
            "description": row.get("description").and_then(|v| v.as_str()).unwrap_or(""),
            "quantity_milli": quantity,
            "unit": row.get("unit").and_then(|v| v.as_str()).unwrap_or(""),
            "entry_date": row.get("entry_date").and_then(|v| v.as_str()).unwrap_or(""),
            "ticket_ref": row.get("ticket_ref").and_then(|v| v.as_str()).unwrap_or(""),
            "note": row.get("note").and_then(|v| v.as_str()).unwrap_or(""),
            "released_milli": released,
            "held_milli": held,
            "status": row_status,
            "releases": releases,
            "created_at": row.get("created_at").and_then(|v| v.as_str()).unwrap_or(""),
        }));
    }

    Ok(json!({
        "data": data,
        "total": total,
        "limit": limit,
        "offset": offset,
    }))
}

pub async fn goods_ledger_summary(db: &Connection, org_id: i64) -> Result<Value, AppError> {
    let sql = r#"
        SELECT g.id, g.client_id, COALESCE(c.name, '') AS client_name, g.description, g.quantity_milli, g.unit,
               COALESCE((SELECT SUM(o.quantity_milli) FROM goods_ledger_entries o WHERE o.org_id = g.org_id AND o.parent_entry_id = g.id AND o.direction = 'OUT'), 0) AS released_milli
        FROM goods_ledger_entries g
        LEFT JOIN clients c ON c.id = g.client_id AND c.org_id = g.org_id
        WHERE g.org_id = ? AND g.direction = 'IN'
        ORDER BY g.entry_date ASC, g.id ASC
    "#;
    let stmt = db.prepare(sql).await?;
    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;

    struct ClientSummary {
        client_id: i64,
        client_name: String,
        open_holdings: i64,
        held_lines: BTreeMap<(String, String), (String, String, i64)>,
    }

    let mut clients: BTreeMap<i64, ClientSummary> = BTreeMap::new();

    while let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        let qty = r
            .get("quantity_milli")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let rel = r
            .get("released_milli")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let held = qty - rel;
        if held <= 0 {
            continue;
        }

        let cid = r.get("client_id").and_then(|v| v.as_i64()).unwrap_or(0);
        let cname = r
            .get("client_name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let desc = r
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let unit = r
            .get("unit")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        let client = clients.entry(cid).or_insert_with(|| ClientSummary {
            client_id: cid,
            client_name: cname,
            open_holdings: 0,
            held_lines: BTreeMap::new(),
        });

        client.open_holdings += 1;
        let key = (desc.trim().to_lowercase(), unit.trim().to_lowercase());
        let line = client
            .held_lines
            .entry(key)
            .or_insert_with(|| (desc.clone(), unit.clone(), 0));
        line.2 += held;
    }

    let mut data = Vec::new();
    let mut total_open = 0;
    for (_, c) in clients {
        total_open += c.open_holdings;
        let lines: Vec<Value> = c
            .held_lines
            .into_values()
            .map(|(d, u, h)| {
                json!({
                    "description": d,
                    "unit": u,
                    "held_milli": h,
                })
            })
            .collect();

        data.push(json!({
            "client_id": c.client_id,
            "client_name": c.client_name,
            "open_holdings": c.open_holdings,
            "held_lines": lines,
        }));
    }

    data.sort_by(|a, b| {
        let aname = a
            .get("client_name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase();
        let bname = b
            .get("client_name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase();
        aname.cmp(&bname)
    });

    Ok(json!({
        "data": data,
        "total_open_holdings": total_open,
    }))
}

pub async fn record_goods_receipt(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payload: GoodsReceiptPayload,
) -> Result<Value, AppError> {
    if payload.quantity_milli <= 0 {
        return Err(AppError::UnprocessableEntity(
            "quantity_milli must be greater than zero".to_string(),
        ));
    }
    if payload.description.trim().is_empty() {
        return Err(AppError::UnprocessableEntity(
            "description must not be empty".to_string(),
        ));
    }

    let cl_check = db
        .prepare("SELECT 1 FROM clients WHERE org_id = ? AND id = ?")
        .await?;
    let mut cl_rows = cl_check
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(payload.client_id),
        ])
        .await?;
    if cl_rows.next().await?.is_none() {
        return Err(AppError::NotFound);
    }

    let entry_date = payload
        .entry_date
        .unwrap_or_else(|| Utc::now().format("%Y-%m-%d").to_string());
    let meta_str = serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());

    let ins_sql = r#"
        INSERT INTO goods_ledger_entries (
            org_id, client_id, direction, parent_entry_id, description,
            quantity_milli, unit, entry_date, ticket_ref, note,
            created_by_user_id, meta_json
        ) VALUES (?, ?, 'IN', NULL, ?, ?, ?, ?, ?, ?, ?, ?)
    "#;
    db.execute(
        ins_sql,
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(payload.client_id),
            LibsqlValue::Text(payload.description.trim().to_string()),
            LibsqlValue::Integer(payload.quantity_milli),
            LibsqlValue::Text(payload.unit.trim().to_string()),
            LibsqlValue::Text(entry_date),
            LibsqlValue::Text(payload.ticket_ref.trim().to_string()),
            LibsqlValue::Text(payload.note.trim().to_string()),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text(meta_str),
        ],
    )
    .await?;

    let entry_id = db.last_insert_rowid();

    emit_event(
        db,
        org_id,
        "goods.received",
        "goods_ledger_entries",
        entry_id,
        Some(&json!({
            "client_id": payload.client_id,
            "quantity_milli": payload.quantity_milli,
            "description": payload.description.trim(),
            "unit": payload.unit.trim(),
            "ticket_ref": payload.ticket_ref.trim(),
        })),
        Some(user_id),
    )
    .await?;

    get_holding(db, org_id, entry_id).await
}

pub async fn record_goods_release(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    parent_entry_id: i64,
    payload: GoodsReleasePayload,
) -> Result<Value, AppError> {
    if payload.quantity_milli <= 0 {
        return Err(AppError::UnprocessableEntity(
            "quantity_milli must be greater than zero".to_string(),
        ));
    }

    let holding = get_holding(db, org_id, parent_entry_id).await?;
    let held = holding
        .get("held_milli")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    if held < payload.quantity_milli {
        return Err(AppError::Conflict(format!(
            "Cannot release {}: only {} is still held",
            payload.quantity_milli,
            held.max(0)
        )));
    }

    let client_id = holding
        .get("client_id")
        .and_then(|v| v.as_i64())
        .ok_or(AppError::NotFound)?;
    let unit = holding
        .get("unit")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let entry_date = payload
        .entry_date
        .unwrap_or_else(|| Utc::now().format("%Y-%m-%d").to_string());
    let meta_str = serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());

    let ins_sql = r#"
        INSERT INTO goods_ledger_entries (
            org_id, client_id, direction, parent_entry_id, description,
            quantity_milli, unit, entry_date, ticket_ref, note,
            created_by_user_id, meta_json
        ) VALUES (?, ?, 'OUT', ?, '', ?, ?, ?, '', ?, ?, ?)
    "#;
    db.execute(
        ins_sql,
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
            LibsqlValue::Integer(parent_entry_id),
            LibsqlValue::Integer(payload.quantity_milli),
            LibsqlValue::Text(unit),
            LibsqlValue::Text(entry_date),
            LibsqlValue::Text(payload.note.trim().to_string()),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text(meta_str),
        ],
    )
    .await?;

    let release_id = db.last_insert_rowid();

    emit_event(
        db,
        org_id,
        "goods.released",
        "goods_ledger_entries",
        release_id,
        Some(&json!({
            "parent_entry_id": parent_entry_id,
            "quantity_milli": payload.quantity_milli,
            "client_id": client_id
        })),
        Some(user_id),
    )
    .await?;

    get_holding(db, org_id, parent_entry_id).await
}

pub async fn update_goods_entry(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    goods_entry_id: i64,
    payload: GoodsUpdatePayload,
) -> Result<Value, AppError> {
    let holding = get_holding(db, org_id, goods_entry_id).await?;
    let releases = holding.get("releases").and_then(|v| v.as_array());
    let has_releases = releases.map(|r| !r.is_empty()).unwrap_or(false);

    let mut sets = Vec::new();
    let mut params = Vec::new();

    if let Some(desc) = payload.description {
        if has_releases {
            return Err(AppError::Conflict(
                "Description and unit cannot change once goods have been released".to_string(),
            ));
        }
        sets.push("description = ?");
        params.push(LibsqlValue::Text(desc.trim().to_string()));
    }
    if let Some(unit) = payload.unit {
        if has_releases {
            return Err(AppError::Conflict(
                "Description and unit cannot change once goods have been released".to_string(),
            ));
        }
        sets.push("unit = ?");
        params.push(LibsqlValue::Text(unit.trim().to_string()));
    }
    if let Some(ticket_ref) = payload.ticket_ref {
        sets.push("ticket_ref = ?");
        params.push(LibsqlValue::Text(ticket_ref.trim().to_string()));
    }
    if let Some(note) = payload.note {
        sets.push("note = ?");
        params.push(LibsqlValue::Text(note.trim().to_string()));
    }

    if sets.is_empty() {
        return Ok(holding);
    }

    sets.push("updated_at = datetime('now')");
    let sql = format!(
        "UPDATE goods_ledger_entries SET {} WHERE id = ? AND org_id = ? AND direction = 'IN'",
        sets.join(", ")
    );
    params.push(LibsqlValue::Integer(goods_entry_id));
    params.push(LibsqlValue::Integer(org_id));

    db.execute(&sql, params).await?;

    emit_event(
        db,
        org_id,
        "goods.updated",
        "goods_ledger_entries",
        goods_entry_id,
        None,
        Some(user_id),
    )
    .await?;

    get_holding(db, org_id, goods_entry_id).await
}

pub async fn delete_goods_entry(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    goods_entry_id: i64,
) -> Result<(), AppError> {
    let find_sql = "SELECT id, client_id, parent_entry_id, direction, description, quantity_milli FROM goods_ledger_entries WHERE org_id = ? AND id = ?";
    let find_stmt = db.prepare(find_sql).await?;
    let mut rows = find_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(goods_entry_id),
        ])
        .await?;
    let entry = match rows.next().await? {
        Some(r) => row_to_json(&r)?,
        None => return Err(AppError::ResourceNotFound),
    };

    let direction = entry
        .get("direction")
        .and_then(|v| v.as_str())
        .unwrap_or("IN");
    let client_id = entry.get("client_id").and_then(|v| v.as_i64()).unwrap_or(0);

    if direction == "OUT" {
        db.execute(
            "DELETE FROM goods_ledger_entries WHERE org_id = ? AND id = ? AND direction = 'OUT'",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(goods_entry_id),
            ],
        )
        .await?;

        emit_event(
            db,
            org_id,
            "goods.deleted",
            "goods_ledger_entries",
            goods_entry_id,
            Some(&json!({
                "client_id": client_id,
                "direction": "OUT",
                "parent_entry_id": entry.get("parent_entry_id"),
                "quantity_milli": entry.get("quantity_milli"),
            })),
            Some(user_id),
        )
        .await?;

        return Ok(());
    }

    let rel_stmt = db
        .prepare("SELECT 1 FROM goods_ledger_entries WHERE org_id = ? AND direction = 'OUT' AND parent_entry_id = ? LIMIT 1")
        .await?;
    let mut rel_rows = rel_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(goods_entry_id),
        ])
        .await?;
    if rel_rows.next().await?.is_some() {
        return Err(AppError::Conflict(
            "Cannot delete a holding with releases against it".to_string(),
        ));
    }

    db.execute(
        "DELETE FROM goods_ledger_entries WHERE org_id = ? AND id = ? AND direction = 'IN'",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(goods_entry_id),
        ],
    )
    .await?;

    emit_event(
        db,
        org_id,
        "goods.deleted",
        "goods_ledger_entries",
        goods_entry_id,
        Some(&json!({
            "client_id": client_id,
            "direction": "IN",
            "description": entry.get("description"),
        })),
        Some(user_id),
    )
    .await?;

    Ok(())
}
