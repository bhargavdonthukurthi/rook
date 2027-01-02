use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub const PAGE_DEFAULT: i64 = 50;
pub const SKU_DEFAULT_PREFIX: &str = "ITM";
pub const SKU_PREFIX_LETTERS: usize = 3;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ItemImportRow {
    pub name: String,
    #[serde(default)]
    pub sku: Option<String>,
    #[serde(default)]
    pub barcode: Option<String>,
    #[serde(default = "default_unit")]
    pub unit: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub price_minor: i64,
    #[serde(default)]
    pub cost_price_minor: Option<i64>,
    #[serde(default)]
    pub tax_rate: Option<f64>,
    #[serde(default)]
    pub track_stock: Option<bool>,
    #[serde(default)]
    pub reorder_level_milli: Option<i64>,
    #[serde(default)]
    pub opening_stock: Option<f64>,
    #[serde(default)]
    pub meta_json: Value,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ItemImportPayload {
    pub rows: Vec<Value>,
    #[serde(default)]
    pub dry_run: bool,
    #[serde(default = "default_on_duplicate")]
    pub on_duplicate: String,
}

fn default_on_duplicate() -> String {
    "update".to_string()
}

pub const OPENING_STOCK_NOTE: &str = "Opening stock balance from import";

pub async fn import_items(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    payload: ItemImportPayload,
    inventory_enabled: bool,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let result =
        import_items_in_transaction(&tx, org_id, user_id, payload, inventory_enabled).await?;
    tx.commit().await?;
    Ok(result)
}

async fn import_items_in_transaction(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    payload: ItemImportPayload,
    inventory_enabled: bool,
) -> Result<Value, AppError> {
    let mut errors: Vec<Value> = Vec::new();
    let mut parsed_rows: Vec<Option<ItemImportRow>> = Vec::new();

    // Legacy imports may supply major-unit prices. Resolve their currency from
    // this organization's current price book, under the same write transaction.
    let needs_major_conversion = payload.rows.iter().any(|raw| {
        (raw.get("price_minor").is_none() && raw.get("selling_price").is_some_and(|value| !value.is_null()))
            || (raw.get("cost_price_minor").is_none_or(Value::is_null) && raw.get("cost_price").is_some_and(|value| !value.is_null()))
    });
    let exponent = if needs_major_conversion {
        let mut rows = db.query("SELECT currency FROM orgs WHERE id = ?", [org_id]).await?;
        let currency = match rows.next().await? {
            Some(row) => row.get::<String>(0).ok(),
            None => None,
        };
        while rows.next().await?.is_some() {}
        let currency = crate::db::documents::normalize_currency(currency.as_deref()).ok_or_else(|| {
            AppError::UnprocessableEntity("Set a valid organization currency before importing major-unit prices.".into())
        })?;
        crate::db::documents::currency_exponent(Some(&currency))
    } else { 2 };

    for (index, raw) in payload.rows.iter().enumerate() {
        if let Ok(mut row) = serde_json::from_value::<ItemImportRow>(raw.clone()) {
            if row.name.trim().is_empty() {
                errors.push(json!({
                    "index": index,
                    "field": "name",
                    "message": "Item name is required and cannot be empty"
                }));
                parsed_rows.push(None);
                continue;
            }
            let convert_major = |field: &str| -> Result<Option<i64>, ()> {
                match raw.get(field) {
                    None | Some(Value::Null) => Ok(None),
                    Some(value) => {
                        let amount = value.as_f64().filter(|number| {
                            number.is_finite() && *number >= 0.0
                                && *number * 10f64.powi(exponent) <= crate::db::documents::MAX_MINOR as f64
                        }).ok_or(())?;
                        Ok(Some(crate::db::documents::to_minor(amount, exponent)))
                    }
                }
            };
            if raw.get("price_minor").is_none() {
                match convert_major("selling_price") {
                    Ok(Some(price)) => row.price_minor = price,
                    Ok(None) => {},
                    Err(()) => {
                        errors.push(json!({"index": index, "field": "selling_price", "message": "Enter a valid non-negative selling price within the supported limit."}));
                        parsed_rows.push(None);
                        continue;
                    }
                }
            }
            if raw.get("cost_price_minor").is_none_or(Value::is_null) {
                match convert_major("cost_price") {
                    Ok(Some(cost)) => row.cost_price_minor = Some(cost),
                    Ok(None) => {},
                    Err(()) => {
                        errors.push(json!({"index": index, "field": "cost_price", "message": "Enter a valid non-negative cost price within the supported limit."}));
                        parsed_rows.push(None);
                        continue;
                    }
                }
            }
            if !(0..=crate::db::documents::MAX_MINOR).contains(&row.price_minor)
                || row.cost_price_minor.is_some_and(|cost| !(0..=crate::db::documents::MAX_MINOR).contains(&cost)) {
                errors.push(json!({"index": index, "field": "price_minor", "message": "Item prices must be non-negative and within the supported limit."}));
                parsed_rows.push(None);
                continue;
            }
            parsed_rows.push(Some(row));
        } else {
            errors.push(json!({
                "index": index,
                "field": "row",
                "message": "Invalid row format: name is required"
            }));
            parsed_rows.push(None);
        }
    }

    // Query existing items
    let mut existing_by_sku: std::collections::HashMap<String, (i64, String, Option<String>)> =
        std::collections::HashMap::new();
    let mut existing_by_name: std::collections::HashMap<
        String,
        (i64, Option<String>, Option<String>),
    > = std::collections::HashMap::new();
    let mut barcode_owner: std::collections::HashMap<String, i64> =
        std::collections::HashMap::new();

    let mut item_rows = db
        .query(
            "SELECT id, sku, barcode, name, archived_at FROM items WHERE org_id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;

    while let Some(r) = item_rows.next().await? {
        let json_r = row_to_json(&r)?;
        let id = json_r.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let sku_opt = json_r
            .get("sku")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let barcode_opt = json_r
            .get("barcode")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let name_val = json_r.get("name").and_then(|v| v.as_str()).unwrap_or("");

        if let Some(ref s) = sku_opt {
            existing_by_sku.insert(s.to_lowercase(), (id, s.clone(), barcode_opt.clone()));
        }
        existing_by_name
            .entry(name_val.to_lowercase())
            .or_insert_with(|| (id, sku_opt.clone(), barcode_opt.clone()));

        if let Some(ref b) = barcode_opt {
            barcode_owner.insert(b.clone(), id);
        }
    }

    let mut seen_sku: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut seen_barcode: std::collections::HashMap<String, usize> =
        std::collections::HashMap::new();
    let mut seen_name: std::collections::HashMap<String, usize> = std::collections::HashMap::new();

    // Plan: (action, matched_id)
    let mut plan: Vec<(&'static str, Option<i64>)> = Vec::new();

    for (index, item_opt) in parsed_rows.iter().enumerate() {
        let item = match item_opt {
            Some(i) => i,
            None => {
                plan.push(("error", None));
                continue;
            }
        };

        let before = errors.len();
        let matched_item = if let Some(ref s) = item.sku {
            let folded = s.trim().to_lowercase();
            if let Some(prev) = seen_sku.get(&folded) {
                errors.push(json!({
                    "index": index,
                    "field": "sku",
                    "message": format!("Duplicate SKU in this file (also row {})", prev)
                }));
            } else {
                seen_sku.insert(folded.clone(), index);
            }
            existing_by_sku.get(&folded).map(|(id, _, _)| *id)
        } else {
            let folded = item.name.trim().to_lowercase();
            if let Some(prev) = seen_name.get(&folded) {
                errors.push(json!({
                    "index": index,
                    "field": "name",
                    "message": format!("Duplicate name without a SKU in this file (also row {})", prev)
                }));
            } else {
                seen_name.insert(folded.clone(), index);
            }
            existing_by_name.get(&folded).map(|(id, _, _)| *id)
        };

        if let Some(ref b) = item.barcode {
            let trimmed = b.trim();
            if !trimmed.is_empty() {
                if let Some(prev) = seen_barcode.get(trimmed) {
                    errors.push(json!({
                        "index": index,
                        "field": "barcode",
                        "message": format!("Duplicate barcode in this file (also row {})", prev)
                    }));
                } else {
                    seen_barcode.insert(trimmed.to_string(), index);
                }

                let skipped = matched_item.is_some() && payload.on_duplicate == "skip";
                if !skipped {
                    if let Some(&owner) = barcode_owner.get(trimmed) {
                        if matched_item.is_none() || Some(owner) != matched_item {
                            errors.push(json!({
                                "index": index,
                                "field": "barcode",
                                "message": "Barcode is already used by another item"
                            }));
                        }
                    }
                }
            }
        }

        if errors.len() > before {
            plan.push(("error", matched_item));
        } else if let Some(mid) = matched_item {
            if payload.on_duplicate == "skip" {
                plan.push(("skip", Some(mid)));
            } else {
                plan.push(("update", Some(mid)));
            }
        } else {
            plan.push(("create", None));
        }
    }

    let mut counts = json!({
        "create": 0,
        "update": 0,
        "skip": 0,
    });
    for &(action, _) in &plan {
        match action {
            "create" => counts["create"] = json!(counts["create"].as_i64().unwrap_or(0) + 1),
            "update" => counts["update"] = json!(counts["update"].as_i64().unwrap_or(0) + 1),
            "skip" => counts["skip"] = json!(counts["skip"].as_i64().unwrap_or(0) + 1),
            _ => {}
        }
    }

    // Opening stock checks
    let mut warnings: Vec<Value> = Vec::new();
    let mut opening: std::collections::HashMap<usize, i64> = std::collections::HashMap::new();

    let mut items_with_movements: std::collections::HashSet<i64> = std::collections::HashSet::new();
    if inventory_enabled {
        let mut sm_rows = db
            .query(
                "SELECT DISTINCT item_id FROM stock_movements WHERE org_id = ?",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        while let Some(r) = sm_rows.next().await? {
            let iid = r.get_value(0)?.as_integer().copied().unwrap_or(0);
            items_with_movements.insert(iid);
        }
    }

    for (index, item_opt) in parsed_rows.iter().enumerate() {
        if let Some(item) = item_opt
            && let Some(stock) = item.opening_stock
        {
            let (action, matched_opt) = plan[index];
            if action == "error" {
                continue;
            }
            let milli = (stock * 1000.0).round() as i64;
            if milli == 0 {
                continue;
            }

            if !inventory_enabled {
                warnings.push(json!({
                    "index": index,
                    "field": "opening_stock",
                    "message": "Opening stock was ignored: the inventory module is off"
                }));
            } else if action == "skip" {
                warnings.push(json!({
                    "index": index,
                    "field": "opening_stock",
                    "message": "Opening stock was ignored: this item already exists and was skipped"
                }));
            } else if item.track_stock == Some(false) {
                warnings.push(json!({
                    "index": index,
                    "field": "opening_stock",
                    "message": "Opening stock was ignored: this row says the item does not track stock"
                }));
            } else if action == "update"
                && let Some(mid) = matched_opt
                && items_with_movements.contains(&mid)
            {
                warnings.push(json!({
                    "index": index,
                    "field": "opening_stock",
                    "message": "Opening stock was ignored: this item already has stock movements"
                }));
            } else {
                opening.insert(index, milli);
            }
        }
    }

    let results: Vec<Value> = plan
        .iter()
        .enumerate()
        .map(|(i, &(action, match_id))| {
            json!({
                "index": i,
                "action": action,
                "item_id": match_id
            })
        })
        .collect();

    let mut report = json!({
        "dry_run": payload.dry_run,
        "created": counts["create"],
        "updated": counts["update"],
        "skipped": counts["skip"],
        "errors": errors,
        "results": results,
    });

    if !warnings.is_empty() || !opening.is_empty() {
        if let Some(m) = report.as_object_mut() {
            m.insert("opening_stock_set".to_string(), json!(opening.len()));
            m.insert("warnings".to_string(), json!(warnings));
        }
    }

    if payload.dry_run {
        return Ok(report);
    }

    if !errors.is_empty() {
        if let Some(m) = report.as_object_mut() {
            m.insert("dry_run".to_string(), json!(false));
        }
        return Err(AppError::UnprocessableEntity(report.to_string()));
    }

    // Execute writes
    let mut final_results = results;

    for (index, item_opt) in parsed_rows.into_iter().enumerate() {
        let (action, match_id) = plan[index];
        let item = item_opt.unwrap();
        let track = if opening.contains_key(&index) {
            true
        } else {
            item.track_stock.unwrap_or(false)
        };

        let meta_str = serde_json::to_string(&item.meta_json).unwrap_or_else(|_| "{}".to_string());

        if action == "create" {
            let final_sku = if let Some(ref s) = item.sku {
                s.clone()
            } else {
                suggest_item_sku(db, org_id, Some(&item.category)).await?
            };

            db.execute(
                r#"INSERT INTO items (
                    org_id, name, sku, barcode, unit, category, price_minor, cost_price_minor,
                    tax_rate, track_stock, reorder_level_milli, meta_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"#,
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Text(item.name.trim().to_string()),
                    LibsqlValue::Text(final_sku.clone()),
                    item.barcode
                        .map(LibsqlValue::Text)
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Text(item.unit),
                    LibsqlValue::Text(item.category),
                    LibsqlValue::Integer(item.price_minor),
                    item.cost_price_minor
                        .map(LibsqlValue::Integer)
                        .unwrap_or(LibsqlValue::Null),
                    item.tax_rate
                        .map(LibsqlValue::Real)
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Integer(if track { 1 } else { 0 }),
                    item.reorder_level_milli
                        .map(LibsqlValue::Integer)
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Text(meta_str),
                ],
            )
            .await?;

            let new_id = db.last_insert_rowid();
            final_results[index]["item_id"] = json!(new_id);
            emit_event(
                db,
                org_id,
                "item.created",
                "items",
                new_id,
                Some(&json!({ "sku": final_sku })),
                user_id,
            )
            .await?;

            if let Some(&milli) = opening.get(&index) {
                let cost_val = item
                    .cost_price_minor
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null);

                db.execute(
                    r#"INSERT INTO stock_movements (
                        org_id, item_id, quantity_milli, reason, reference_type, reference_id,
                        unit_cost_minor, note, movement_date, created_by_user_id
                    ) VALUES (?, ?, ?, 'opening', NULL, NULL, ?, ?, datetime('now'), ?)"#,
                    [
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(new_id),
                        LibsqlValue::Integer(milli),
                        cost_val,
                        LibsqlValue::Text(OPENING_STOCK_NOTE.to_string()),
                        user_id
                            .map(LibsqlValue::Integer)
                            .unwrap_or(LibsqlValue::Null),
                    ],
                )
                .await?;
            }
        } else if action == "update"
            && let Some(mid) = match_id
        {
            db.execute(
                r#"UPDATE items SET
                    name = ?, price_minor = ?, unit = ?, category = ?,
                    cost_price_minor = COALESCE(?, cost_price_minor),
                    barcode = COALESCE(?, barcode),
                    tax_rate = COALESCE(?, tax_rate),
                    track_stock = ?,
                    reorder_level_milli = COALESCE(?, reorder_level_milli),
                    updated_at = datetime('now')
                WHERE org_id = ? AND id = ?"#,
                [
                    LibsqlValue::Text(item.name.trim().to_string()),
                    LibsqlValue::Integer(item.price_minor),
                    LibsqlValue::Text(item.unit),
                    LibsqlValue::Text(item.category),
                    item.cost_price_minor
                        .map(LibsqlValue::Integer)
                        .unwrap_or(LibsqlValue::Null),
                    item.barcode
                        .map(LibsqlValue::Text)
                        .unwrap_or(LibsqlValue::Null),
                    item.tax_rate
                        .map(LibsqlValue::Real)
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Integer(if track { 1 } else { 0 }),
                    item.reorder_level_milli
                        .map(LibsqlValue::Integer)
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(mid),
                ],
            )
            .await?;

            if let Some(&milli) = opening.get(&index) {
                let cost_val = item
                    .cost_price_minor
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null);

                db.execute(
                    r#"INSERT INTO stock_movements (
                        org_id, item_id, quantity_milli, reason, reference_type, reference_id,
                        unit_cost_minor, note, movement_date, created_by_user_id
                    ) VALUES (?, ?, ?, 'opening', NULL, NULL, ?, ?, datetime('now'), ?)"#,
                    [
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(mid),
                        LibsqlValue::Integer(milli),
                        cost_val,
                        LibsqlValue::Text(OPENING_STOCK_NOTE.to_string()),
                        user_id
                            .map(LibsqlValue::Integer)
                            .unwrap_or(LibsqlValue::Null),
                    ],
                )
                .await?;
            }
        }
    }

    emit_event(
        db,
        org_id,
        "items.imported",
        "items",
        0,
        Some(&json!({
            "created": counts["create"],
            "updated": counts["update"],
            "skipped": counts["skip"],
            "rows": plan.len(),
            "on_duplicate": payload.on_duplicate
        })),
        user_id,
    )
    .await?;

    if let Some(m) = report.as_object_mut() {
        m.insert("dry_run".to_string(), json!(false));
        m.insert("results".to_string(), json!(final_results));
    }

    Ok(report)
}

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

async fn resolve_pricing_context(
    db: &Connection,
    org_id: i64,
    price_list_id: Option<i64>,
    client_id: Option<i64>,
) -> Result<(bool, Option<i64>), AppError> {
    if price_list_id.is_some() && client_id.is_some() {
        return Err(AppError::UnprocessableEntity(
            "Pass either price_list_id or client_id, not both".to_string(),
        ));
    }
    if let Some(plid) = price_list_id {
        let mut rows = db
            .query(
                "SELECT id FROM price_lists WHERE org_id = ? AND id = ?",
                [LibsqlValue::Integer(org_id), LibsqlValue::Integer(plid)],
            )
            .await?;
        if rows.next().await?.is_none() {
            return Err(AppError::ResourceNotFound);
        }
        return Ok((true, Some(plid)));
    }
    if let Some(cid) = client_id {
        let mut rows = db
            .query(
                "SELECT price_list_id FROM clients WHERE org_id = ? AND id = ?",
                [LibsqlValue::Integer(org_id), LibsqlValue::Integer(cid)],
            )
            .await?;
        let Some(row) = rows.next().await? else {
            return Err(AppError::ResourceNotFound);
        };
        let plid: Option<i64> = row.get(0)?;
        return Ok((true, plid));
    }
    Ok((false, None))
}

fn shape_item_with_pricing(
    row: &Value,
    include_pricing: bool,
    resolved_price_list_id: Option<i64>,
) -> Value {
    let mut obj = shape_item(row);
    if include_pricing && let Some(map) = obj.as_object_mut() {
        let base_price = map.get("price_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let eff_price = row
            .get("effective_price_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(base_price);
        let src = row
            .get("price_source")
            .and_then(|v| v.as_str())
            .unwrap_or("base");
        map.insert("effective_price_minor".to_string(), json!(eff_price));
        map.insert("price_source".to_string(), json!(src));
        map.insert(
            "price_list_id".to_string(),
            resolved_price_list_id
                .map(|id| json!(id))
                .unwrap_or(Value::Null),
        );
    }
    obj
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
    list_items_with_pricing(
        db,
        org_id,
        inventory_enabled,
        q,
        false,
        sku,
        barcode,
        category,
        archived,
        track_stock,
        stock,
        None,
        None,
        None,
        limit,
        offset,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn list_items_with_pricing(
    db: &Connection,
    org_id: i64,
    inventory_enabled: bool,
    q: Option<&str>,
    match_words: bool,
    sku: Option<&str>,
    barcode: Option<&str>,
    category: Option<&str>,
    archived: bool,
    track_stock: Option<bool>,
    stock: Option<&str>,
    item_type: Option<&str>,
    price_list_id: Option<i64>,
    client_id: Option<i64>,
    limit: i64,
    offset: i64,
) -> Result<Value, AppError> {
    if stock.is_some() && !inventory_enabled {
        return Err(AppError::UnprocessableEntity(
            "stock filtering requires the inventory module".to_string(),
        ));
    }

    let (include_pricing, resolved_pl_id) =
        resolve_pricing_context(db, org_id, price_list_id, client_id).await?;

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

    match item_type.map(str::trim) {
        Some("service") => {
            where_clauses.push("json_extract(i.meta_json, '$.item_type') = 'service'".to_string());
        }
        Some("product") => {
            where_clauses.push(
                "COALESCE(json_extract(i.meta_json, '$.item_type'), 'product') != 'service'"
                    .to_string(),
            );
        }
        _ => {}
    }

    if let Some(search) = q {
        let terms: Vec<&str> = if match_words {
            let terms: Vec<&str> = search.split_whitespace().collect();
            if terms.len() > 8 || search.len() > 256 {
                return Err(AppError::BadRequest("Search supports up to eight words and 256 bytes.".into()));
            }
            terms
        } else {
            vec![search]
        };
        for term in terms {
            let pattern = format!(
                "%{}%",
                term
                    .replace('\\', "\\\\")
                    .replace('%', "\\%")
                    .replace('_', "\\_")
            );
            let safe_meta = "CASE WHEN json_valid(i.meta_json) THEN i.meta_json ELSE '{}' END";
            where_clauses.push(format!(
                "(i.name LIKE ? ESCAPE '\\' OR i.sku LIKE ? ESCAPE '\\' OR i.barcode LIKE ? ESCAPE '\\' OR \
                 (CASE WHEN json_type({safe_meta}) = 'object' \
                   AND json_type({safe_meta}, '$.hsn_code') = 'text' \
                   THEN json_extract({safe_meta}, '$.hsn_code') \
                   ELSE NULL END) LIKE ? ESCAPE '\\')"
            ));
            params.push(LibsqlValue::Text(pattern.clone()));
            params.push(LibsqlValue::Text(pattern.clone()));
            params.push(LibsqlValue::Text(pattern.clone()));
            params.push(LibsqlValue::Text(pattern));
        }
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

    let (price_select, price_join) = if let Some(pl_id) = resolved_pl_id {
        (
            ", COALESCE(pli.price_minor, i.price_minor) AS effective_price_minor, CASE WHEN pli.price_minor IS NOT NULL THEN 'list' ELSE 'base' END AS price_source",
            format!(
                "LEFT JOIN price_list_items pli ON pli.org_id = i.org_id AND pli.price_list_id = {} AND pli.item_id = i.id",
                pl_id
            ),
        )
    } else {
        ("", String::new())
    };

    let sql = format!(
        "SELECT i.*, {}{} FROM items i {} WHERE {} ORDER BY i.name COLLATE NOCASE ASC, i.id ASC LIMIT ? OFFSET ?",
        stock_col, price_select, price_join, clause
    );
    let mut query_params = params;
    query_params.push(LibsqlValue::Integer(limit));
    query_params.push(LibsqlValue::Integer(offset));

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(query_params).await?;
    let mut items = Vec::new();
    while let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        items.push(shape_item_with_pricing(&r, include_pricing, resolved_pl_id));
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
    let marker = format!("{prefix}-");
    let sql = r#"SELECT sku FROM items WHERE org_id = ? AND sku LIKE ? ESCAPE '\'
        UNION ALL
        SELECT CASE WHEN json_valid(payload_json) THEN
            CASE WHEN json_type(payload_json, '$.sku') = 'text'
                 THEN json_extract(payload_json, '$.sku') END END
        FROM events WHERE org_id = ? AND entity_type = 'items'
            AND event_type IN ('item.created', 'item.updated')
        UNION ALL
        SELECT CASE WHEN json_valid(payload_json) THEN
            CASE WHEN json_type(payload_json, '$.previous_sku') = 'text'
                 THEN json_extract(payload_json, '$.previous_sku') END END
        FROM events WHERE org_id = ? AND entity_type = 'items' AND event_type = 'item.updated'"#;
    let pattern = format!("{}-%", prefix);
    let stmt = db.prepare(sql).await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(pattern),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(org_id),
        ])
        .await?;

    let mut highest = 0i64;
    while let Some(row) = rows.next().await? {
        if let Some(sku) = row.get::<Option<String>>(0)?
            && let Some(suffix) = sku.get(marker.len()..)
            && sku
                .get(..marker.len())
                .is_some_and(|p| p.eq_ignore_ascii_case(&marker))
            && !suffix.is_empty()
            && suffix.bytes().all(|byte| byte.is_ascii_digit())
        {
            let num = suffix
                .parse::<i64>()
                .map_err(|_| AppError::Conflict("SKU sequence is exhausted".to_string()))?;
            highest = highest.max(num);
        }
    }

    loop {
        highest = highest
            .checked_add(1)
            .ok_or_else(|| AppError::Conflict("SKU sequence is exhausted".to_string()))?;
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
    get_item_with_pricing(db, org_id, item_id, inventory_enabled, None, None).await
}

pub async fn get_item_with_pricing(
    db: &Connection,
    org_id: i64,
    item_id: i64,
    inventory_enabled: bool,
    price_list_id: Option<i64>,
    client_id: Option<i64>,
) -> Result<Value, AppError> {
    let (include_pricing, resolved_pl_id) =
        resolve_pricing_context(db, org_id, price_list_id, client_id).await?;

    let stock_col = if inventory_enabled {
        "(SELECT COALESCE(SUM(sm.quantity_milli), 0) FROM stock_movements sm WHERE sm.org_id = i.org_id AND sm.item_id = i.id) AS stock_on_hand_milli"
    } else {
        "NULL AS stock_on_hand_milli"
    };

    let (price_select, price_join) = if let Some(pl_id) = resolved_pl_id {
        (
            ", COALESCE(pli.price_minor, i.price_minor) AS effective_price_minor, CASE WHEN pli.price_minor IS NOT NULL THEN 'list' ELSE 'base' END AS price_source",
            format!(
                "LEFT JOIN price_list_items pli ON pli.org_id = i.org_id AND pli.price_list_id = {} AND pli.item_id = i.id",
                pl_id
            ),
        )
    } else {
        ("", String::new())
    };

    let sql = format!(
        "SELECT i.*, {}{} FROM items i {} WHERE i.org_id = ? AND i.id = ?",
        stock_col, price_select, price_join
    );
    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(item_id)])
        .await?;
    if let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        Ok(shape_item_with_pricing(&r, include_pricing, resolved_pl_id))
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
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let result =
        create_item_in_transaction(&tx, org_id, user_id, payload, inventory_enabled).await?;
    tx.commit().await?;
    Ok(result)
}

pub(crate) async fn create_item_in_transaction(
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

    let is_service = payload.meta_json.get("item_type").and_then(|v| v.as_str()) == Some("service");
    let eff_track_stock = if is_service {
        false
    } else {
        payload.track_stock
    };
    let eff_reorder = if is_service {
        None
    } else {
        payload.reorder_level_milli
    };
    let meta_str = serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());
    let ins_sql = r#"
        INSERT INTO items (
            org_id, name, sku, barcode, unit, category, price_minor, cost_price_minor,
            tax_rate, track_stock, reorder_level_milli, meta_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    "#;
    db.execute(
        ins_sql,
        [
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
            LibsqlValue::Integer(if eff_track_stock { 1 } else { 0 }),
            eff_reorder
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(meta_str),
        ],
    )
    .await?;

    let item_id = db.last_insert_rowid();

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
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let result =
        update_item_in_transaction(&tx, org_id, user_id, item_id, payload, inventory_enabled)
            .await?;
    tx.commit().await?;
    Ok(result)
}

async fn update_item_in_transaction(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    item_id: i64,
    payload: ItemPayload,
    inventory_enabled: bool,
) -> Result<Value, AppError> {
    let existing = get_item(db, org_id, item_id, false).await?;
    if existing
        .get("archived_at")
        .is_some_and(|value| !value.is_null())
    {
        return Err(AppError::Conflict(
            "Restore this item before editing it.".into(),
        ));
    }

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

    let is_service = payload.meta_json.get("item_type").and_then(|v| v.as_str()) == Some("service");
    let eff_track_stock = if is_service {
        false
    } else {
        payload.track_stock
    };
    let eff_reorder = if is_service {
        None
    } else {
        payload.reorder_level_milli
    };
    let meta_str = serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());
    let upd_sql = r#"
        UPDATE items SET
            name = ?, sku = ?, barcode = ?, unit = ?, category = ?, price_minor = ?,
            cost_price_minor = ?, tax_rate = ?, track_stock = ?, reorder_level_milli = ?,
            meta_json = ?, updated_at = datetime('now')
        WHERE id = ? AND org_id = ?
    "#;
    db.execute(
        upd_sql,
        [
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
            LibsqlValue::Integer(if eff_track_stock { 1 } else { 0 }),
            eff_reorder
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(meta_str),
            LibsqlValue::Integer(item_id),
            LibsqlValue::Integer(org_id),
        ],
    )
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
            "previous_sku": existing.get("sku"),
            "price_minor": payload.price_minor
        })),
        Some(user_id),
    )
    .await?;

    get_item(db, org_id, item_id, inventory_enabled).await
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ItemPricePayload {
    pub price_minor: i64,
}

pub async fn update_item_price(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    item_id: i64,
    payload: ItemPricePayload,
    inventory_enabled: bool,
) -> Result<Value, AppError> {
    if payload.price_minor < 0 || payload.price_minor > 10_000_000_000_000 {
        return Err(AppError::UnprocessableEntity(
            "price_minor must be between 0 and 10000000000000".to_string(),
        ));
    }
    let _ = get_item(db, org_id, item_id, false).await?;

    db.execute(
        "UPDATE items SET price_minor = ?, updated_at = datetime('now') WHERE id = ? AND org_id = ?",
        [
            LibsqlValue::Integer(payload.price_minor),
            LibsqlValue::Integer(item_id),
            LibsqlValue::Integer(org_id),
        ],
    )
    .await?;

    emit_event(
        db,
        org_id,
        "item.price_updated",
        "items",
        item_id,
        Some(&json!({ "price_minor": payload.price_minor })),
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
    db.execute(
        sql,
        [LibsqlValue::Integer(item_id), LibsqlValue::Integer(org_id)],
    )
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
    db.execute(
        sql,
        [LibsqlValue::Integer(item_id), LibsqlValue::Integer(org_id)],
    )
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
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let item = get_item(&tx, org_id, item_id, false).await?;
    if item.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::BadRequest(
            "Archive this item before deleting it.".into(),
        ));
    }

    // Check movements
    let sm_check = tx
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
    drop(sm_rows);
    drop(sm_check);

    // Parse historical JSON rather than matching a numeric prefix in its text.
    // Invalid JSON or an unrecognized reference value is retained conservatively.
    for table in ["account_entries", "documents"] {
        let sql = format!(
            r#"SELECT 1 FROM {table} AS t
            WHERE t.org_id = ? AND (
                NOT json_valid(t.items_json) OR t.items_json IS NULL OR EXISTS (
                    SELECT 1 FROM json_tree(CASE WHEN json_valid(t.items_json) THEN t.items_json ELSE '[]' END) AS j
                    WHERE j.key IN ('itemId', 'item_id') AND (
                        (j.type = 'integer' AND j.atom = ?) OR
                        (j.type = 'text' AND (trim(j.atom) = '' OR j.atom GLOB '*[^0-9]*' OR CAST(j.atom AS INTEGER) = ?)) OR
                        j.type NOT IN ('integer', 'text')
                    )
                )
            ) LIMIT 1"#
        );
        let mut refs = tx.query(&sql, [org_id, item_id, item_id]).await?;
        if refs.next().await?.is_some() {
            return Err(AppError::Conflict("This item is used by, or may be referenced in, saved records and cannot be deleted.".into()));
        }
    }

    let mut price_rows = tx
        .query(
            "SELECT 1 FROM price_list_items WHERE org_id = ? AND item_id = ? LIMIT 1",
            [org_id, item_id],
        )
        .await?;
    if price_rows.next().await?.is_some() {
        return Err(AppError::Conflict("This item is used in a price list and cannot be deleted. Keep it archived to preserve its history.".into()));
    }
    drop(price_rows);

    tx.execute(
        "DELETE FROM items WHERE org_id = ? AND id = ?",
        [LibsqlValue::Integer(org_id), LibsqlValue::Integer(item_id)],
    )
    .await?;

    emit_event(
        &tx,
        org_id,
        "item.deleted",
        "items",
        item_id,
        None,
        Some(user_id),
    )
    .await?;
    tx.commit().await?;

    Ok(())
}
