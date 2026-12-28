use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Value, json};

use crate::db::customer_accounts::{
    POS_META_KEYS, check_date, client_entries, compute_statement, days_between, org_settings,
    org_today, row_to_entry,
};
use crate::error::AppError;

pub const SORTS: &[&str] = &["date_desc", "date_asc", "amount_desc", "amount_asc"];
pub const STATUSES: &[&str] = &["paid", "partly_paid", "unpaid", "void"];
/// Server-derived allowlist of free-text `POS_META_KEYS` eligible for `GET /sales?q=...`.
/// Numeric/boolean flags (`bill_discount_*`, `is_interstate`) and nested objects (`tax`) are excluded.
pub const SEARCHABLE_POS_TEXT_KEYS: &[&str] =
    &["outlet", "salesperson", "vehicle", "payment_reference"];

fn like_pattern(needle: &str) -> String {
    let escaped = needle
        .trim()
        .to_lowercase()
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

#[allow(clippy::too_many_arguments)]
pub async fn list_sales(
    db: &Connection,
    org_id: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
    client_id: Option<i64>,
    status: Option<&str>,
    payment_method: Option<&str>,
    overdue: bool,
    q: Option<&str>,
    sort: &str,
    include_void: bool,
    limit: i64,
    offset: i64,
) -> Result<Value, AppError> {
    if let Some(df) = date_from {
        check_date(df)?;
    }
    if let Some(dt) = date_to {
        check_date(dt)?;
    }
    if let (Some(df), Some(dt)) = (date_from, date_to)
        && df > dt
    {
        return Err(AppError::UnprocessableEntity(
            "from cannot be after to".to_string(),
        ));
    }
    if !SORTS.contains(&sort) {
        return Err(AppError::UnprocessableEntity(format!(
            "sort must be one of: {}",
            SORTS.join(", ")
        )));
    }
    if let Some(st) = status
        && !STATUSES.contains(&st)
    {
        return Err(AppError::UnprocessableEntity(format!(
            "status must be one of: {}",
            STATUSES.join(", ")
        )));
    }

    let by_settlement = matches!(status, Some("paid" | "partly_paid" | "unpaid")) || overdue;

    let mut where_clauses = vec![
        "e.org_id = ?".to_string(),
        "e.entry_type = 'SALE'".to_string(),
    ];
    let mut params = vec![LibsqlValue::Integer(org_id)];

    if status == Some("void") {
        where_clauses.push("e.status = 'void'".to_string());
    } else if by_settlement || !include_void {
        where_clauses.push("e.status = 'active'".to_string());
    }

    if let Some(df) = date_from {
        where_clauses.push("SUBSTR(e.entry_date, 1, 10) >= ?".to_string());
        params.push(LibsqlValue::Text(df.to_string()));
    }
    if let Some(dt) = date_to {
        where_clauses.push("SUBSTR(e.entry_date, 1, 10) <= ?".to_string());
        params.push(LibsqlValue::Text(dt.to_string()));
    }
    if let Some(cid) = client_id {
        where_clauses.push("e.client_id = ?".to_string());
        params.push(LibsqlValue::Integer(cid));
    }
    if let Some(needle) = q
        && !needle.trim().is_empty()
    {
        let pat = like_pattern(needle);
        let mut search_parts = vec![
            "LOWER(c.name) LIKE ? ESCAPE '\\'".to_string(),
            "LOWER(e.reference_no) LIKE ? ESCAPE '\\'".to_string(),
            "LOWER(e.note) LIKE ? ESCAPE '\\'".to_string(),
            "LOWER(c.phone) LIKE ? ESCAPE '\\'".to_string(),
            "LOWER(c.contact_name) LIKE ? ESCAPE '\\'".to_string(),
        ];
        params.push(LibsqlValue::Text(pat.clone()));
        params.push(LibsqlValue::Text(pat.clone()));
        params.push(LibsqlValue::Text(pat.clone()));
        params.push(LibsqlValue::Text(pat.clone()));
        params.push(LibsqlValue::Text(pat.clone()));

        let safe_meta = "CASE WHEN json_valid(e.meta_json) THEN e.meta_json ELSE '{}' END";
        for key in SEARCHABLE_POS_TEXT_KEYS {
            search_parts.push(format!(
                "CASE WHEN json_type({safe_meta}) = 'object' \
                 AND json_type({safe_meta}, '$.{key}') = 'text' \
                 THEN LOWER(json_extract({safe_meta}, '$.{key}')) \
                 ELSE NULL END LIKE ? ESCAPE '\\'"
            ));
            params.push(LibsqlValue::Text(pat.clone()));
        }

        let safe_item = "CASE WHEN je.type = 'object' THEN je.value ELSE '{}' END";
        search_parts.push(format!(
            "EXISTS ( \
                SELECT 1 FROM json_each( \
                    CASE WHEN json_type( \
                        CASE WHEN json_valid(e.items_json) THEN e.items_json ELSE '{{}}' END \
                    ) = 'array' THEN e.items_json ELSE '[]' END \
                ) je \
                WHERE ( \
                    CASE WHEN json_type({safe_item}, '$.description') = 'text' \
                         THEN LOWER(json_extract({safe_item}, '$.description')) \
                         ELSE NULL END LIKE ? ESCAPE '\\' \
                    OR CASE WHEN json_type({safe_item}, '$.sku') = 'text' \
                            THEN LOWER(json_extract({safe_item}, '$.sku')) \
                            ELSE NULL END LIKE ? ESCAPE '\\' \
                ) \
            )"
        ));
        params.push(LibsqlValue::Text(pat.clone()));
        params.push(LibsqlValue::Text(pat));

        where_clauses.push(format!("({})", search_parts.join(" OR ")));
    }

    let link_sql = "p.org_id = e.org_id AND p.entry_type = 'PAYMENT' AND p.related_entry_id = e.id AND p.client_id = e.client_id AND p.currency = e.currency AND p.status = e.status";
    let is_cash_expr = format!(
        "EXISTS (SELECT 1 FROM account_entries p WHERE {})",
        link_sql
    );
    let cash_method_expr = format!(
        "(SELECT p.method FROM account_entries p WHERE {} ORDER BY p.id LIMIT 1)",
        link_sql
    );

    if let Some(pm) = payment_method
        && !pm.trim().is_empty()
    {
        where_clauses.push(format!("LOWER({}) = ?", cash_method_expr));
        params.push(LibsqlValue::Text(pm.trim().to_lowercase()));
    }

    let condition = where_clauses.join(" AND ");
    let today = org_today(db, org_id).await?;

    let sql = format!(
        r#"
        SELECT e.*, c.name AS client_name, {} AS is_cash, {} AS cash_method
        FROM account_entries e
        JOIN clients c ON c.id = e.client_id AND c.org_id = e.org_id
        WHERE {}
        "#,
        is_cash_expr, cash_method_expr, condition
    );

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(params).await?;

    let mut raw_sales = Vec::new();
    let mut client_ids: std::collections::HashSet<i64> = std::collections::HashSet::new();

    while let Some(r) = rows.next().await? {
        let r_json = crate::db::row_to_json(&r)?;
        let mut row_obj = row_to_entry(&r_json);
        let cname = r_json
            .get("client_name")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let is_cash = r_json.get("is_cash").and_then(|v| v.as_i64()).unwrap_or(0);
        let cash_m = r_json.get("cash_method").cloned();

        row_obj["client_name"] = json!(cname);
        row_obj["is_cash"] = json!(is_cash == 1);
        row_obj["cash_method"] = cash_m.unwrap_or(Value::Null);

        let cid = row_obj["client_id"].as_i64().unwrap_or(0);
        client_ids.insert(cid);
        raw_sales.push(row_obj);
    }

    // Settlement map per client
    let mut settlement_by_sale: std::collections::HashMap<i64, (i64, i64, bool)> =
        std::collections::HashMap::new();
    for cid in client_ids {
        let entries = client_entries(db, org_id, cid).await?;
        let comp = compute_statement(&entries, &today);
        for e in comp.entries {
            if e.get("entry_type").and_then(|v| v.as_str()) == Some("SALE") {
                let sid = e["id"].as_i64().unwrap_or(0);
                let settled = e["settled_minor"].as_i64().unwrap_or(0);
                let rem = e["remaining_minor"].as_i64().unwrap_or(0);
                let is_ov = e["overdue"].as_bool().unwrap_or(false);
                settlement_by_sale.insert(sid, (settled, rem, is_ov));
            }
        }
    }

    let mut items = Vec::new();
    for s in raw_sales {
        let sid = s["id"].as_i64().unwrap_or(0);
        let amount = s["amount_minor"].as_i64().unwrap_or(0);
        let is_void = s["status"].as_str() != Some("active");

        let (settled, rem, is_ov) = if is_void {
            (0, 0, false)
        } else {
            *settlement_by_sale.get(&sid).unwrap_or(&(0, amount, false))
        };

        let sale_status = if is_void {
            "void"
        } else if settled >= amount {
            "paid"
        } else if settled > 0 {
            "partly_paid"
        } else {
            "unpaid"
        };

        if let Some(wanted_st) = status
            && sale_status != wanted_st
        {
            continue;
        }
        if overdue && !is_ov {
            continue;
        }

        let is_cash = s["is_cash"].as_bool().unwrap_or(false);
        let cash_m = s["cash_method"].as_str().map(|m| m.to_string());

        let lines_val = s.get("lines").cloned().unwrap_or(json!([]));
        let lines_arr = lines_val.as_array().cloned().unwrap_or_default();
        let line_count = lines_arr.len();
        let items_summary = if line_count == 0 {
            String::new()
        } else if line_count <= 2 {
            lines_arr
                .iter()
                .map(|l| l.get("description").and_then(|v| v.as_str()).unwrap_or(""))
                .collect::<Vec<_>>()
                .join(", ")
        } else {
            let first_two = lines_arr
                .iter()
                .take(2)
                .map(|l| l.get("description").and_then(|v| v.as_str()).unwrap_or(""))
                .collect::<Vec<_>>()
                .join(", ");
            format!("{} +{} more", first_two, line_count - 2)
        };

        let mut row = json!({
            "id": sid,
            "reference_no": s["reference_no"],
            "client_id": s["client_id"],
            "client_name": s["client_name"],
            "entry_date": s["entry_date"],
            "due_date": s.get("due_date").cloned().unwrap_or(Value::Null),
            "amount_minor": amount,
            "currency": s["currency"],
            "settled_minor": settled,
            "remaining_minor": rem,
            "status": sale_status,
            "overdue": is_ov,
            "is_cash_sale": is_cash,
            "method": if is_cash { cash_m.map(Value::String).unwrap_or(Value::Null) } else { Value::Null },
            "line_count": line_count,
            "items_summary": items_summary,
            "note": s["note"],
            "created_by_user_id": s.get("created_by_user_id").cloned().unwrap_or(Value::Null),
        });

        if let Some(tm) = s.get("tax_minor").and_then(|v| v.as_i64())
            && (tm > 0 || s.get("subtotal_minor").is_some())
        {
            row["tax_minor"] = json!(tm);
            row["subtotal_minor"] = s["subtotal_minor"].clone();
        }
        if let Value::Object(ref mut map) = row {
            for &pos_k in POS_META_KEYS {
                if let Some(v) = s.get(pos_k) {
                    map.insert(pos_k.to_string(), v.clone());
                }
            }
        }

        items.push(row);
    }

    match sort {
        "date_asc" => items.sort_by(|a, b| {
            let da = a["entry_date"].as_str().unwrap_or("");
            let db = b["entry_date"].as_str().unwrap_or("");
            let ia = a["id"].as_i64().unwrap_or(0);
            let ib = b["id"].as_i64().unwrap_or(0);
            da.cmp(db).then_with(|| ia.cmp(&ib))
        }),
        "amount_desc" => items.sort_by(|a, b| {
            let aa = a["amount_minor"].as_i64().unwrap_or(0);
            let ab = b["amount_minor"].as_i64().unwrap_or(0);
            let da = a["entry_date"].as_str().unwrap_or("");
            let db = b["entry_date"].as_str().unwrap_or("");
            let ia = a["id"].as_i64().unwrap_or(0);
            let ib = b["id"].as_i64().unwrap_or(0);
            ab.cmp(&aa)
                .then_with(|| db.cmp(da))
                .then_with(|| ib.cmp(&ia))
        }),
        "amount_asc" => items.sort_by(|a, b| {
            let aa = a["amount_minor"].as_i64().unwrap_or(0);
            let ab = b["amount_minor"].as_i64().unwrap_or(0);
            let da = a["entry_date"].as_str().unwrap_or("");
            let db = b["entry_date"].as_str().unwrap_or("");
            let ia = a["id"].as_i64().unwrap_or(0);
            let ib = b["id"].as_i64().unwrap_or(0);
            aa.cmp(&ab)
                .then_with(|| db.cmp(da))
                .then_with(|| ib.cmp(&ia))
        }),
        _ => items.sort_by(|a, b| {
            let da = a["entry_date"].as_str().unwrap_or("");
            let db = b["entry_date"].as_str().unwrap_or("");
            let ia = a["id"].as_i64().unwrap_or(0);
            let ib = b["id"].as_i64().unwrap_or(0);
            db.cmp(da).then_with(|| ib.cmp(&ia))
        }),
    }

    let total = items.len();
    let safe_limit = (limit.clamp(1, 200)) as usize;
    let safe_offset = (offset.max(0)) as usize;
    let start = safe_offset.min(total);
    let end = start.saturating_add(safe_limit).min(total);
    let paged: Vec<Value> = items[start..end].to_vec();

    Ok(json!({
        "data": paged,
        "total": total,
        "limit": safe_limit as i64,
        "offset": safe_offset as i64,
    }))
}

pub async fn get_sale(db: &Connection, org_id: i64, entry_id: i64) -> Result<Value, AppError> {
    let link_sql = "p.org_id = e.org_id AND p.entry_type = 'PAYMENT' AND p.related_entry_id = e.id AND p.client_id = e.client_id AND p.currency = e.currency AND p.status = e.status";
    let is_cash_expr = format!(
        "EXISTS (SELECT 1 FROM account_entries p WHERE {})",
        link_sql
    );
    let cash_method_expr = format!(
        "(SELECT p.method FROM account_entries p WHERE {} ORDER BY p.id LIMIT 1)",
        link_sql
    );

    let sql = format!(
        r#"
        SELECT e.*, c.name AS client_name, {} AS is_cash, {} AS cash_method
        FROM account_entries e
        JOIN clients c ON c.id = e.client_id AND c.org_id = e.org_id
        WHERE e.org_id = ? AND e.id = ? AND e.entry_type = 'SALE'
        "#,
        is_cash_expr, cash_method_expr
    );

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(entry_id)])
        .await?;
    let r = match rows.next().await? {
        Some(row) => row,
        None => return Err(AppError::ResourceNotFound),
    };

    let r_json = crate::db::row_to_json(&r)?;
    let client_name = r_json
        .get("client_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let is_cash = r_json.get("is_cash").and_then(|v| v.as_i64()).unwrap_or(0);
    let cash_m = r_json.get("cash_method").cloned();

    let entry = row_to_entry(&r_json);
    let client_id = entry["client_id"].as_i64().unwrap_or(0);

    let today = org_today(db, org_id).await?;
    let history = client_entries(db, org_id, client_id).await?;
    let comp = compute_statement(&history, &today);

    let sale = match comp.entries.iter().find(|e| e["id"] == json!(entry_id)) {
        Some(s) => s.clone(),
        None => return Err(AppError::ResourceNotFound),
    };

    let amount = sale["amount_minor"].as_i64().unwrap_or(0);
    let is_void = sale["status"].as_str() != Some("active");
    let settled = if is_void {
        0
    } else {
        sale["settled_minor"].as_i64().unwrap_or(0)
    };
    let rem = if is_void {
        0
    } else {
        sale["remaining_minor"].as_i64().unwrap_or(amount)
    };
    let overdue = if is_void {
        false
    } else {
        sale["overdue"].as_bool().unwrap_or(false)
    };

    let sale_status = if is_void {
        "void"
    } else if settled >= amount {
        "paid"
    } else if settled > 0 {
        "partly_paid"
    } else {
        "unpaid"
    };

    let lines_val = sale.get("lines").cloned().unwrap_or(json!([]));
    let lines_arr = lines_val.as_array().cloned().unwrap_or_default();
    let line_count = lines_arr.len();
    let items_summary = if line_count == 0 {
        String::new()
    } else if line_count <= 2 {
        lines_arr
            .iter()
            .map(|l| l.get("description").and_then(|v| v.as_str()).unwrap_or(""))
            .collect::<Vec<_>>()
            .join(", ")
    } else {
        let first_two = lines_arr
            .iter()
            .take(2)
            .map(|l| l.get("description").and_then(|v| v.as_str()).unwrap_or(""))
            .collect::<Vec<_>>()
            .join(", ");
        format!("{} +{} more", first_two, line_count - 2)
    };

    let mut settled_by = Vec::new();
    for e in &comp.entries {
        if e.get("entry_type").and_then(|v| v.as_str()) == Some("PAYMENT")
            && e.get("status").and_then(|v| v.as_str()) == Some("active")
            && let Some(arr) = e.get("settles").and_then(|v| v.as_array())
        {
            for s in arr {
                if s.get("entry_id") == Some(&json!(entry_id)) {
                    settled_by.push(json!({
                        "id": e["id"],
                        "reference_no": e["reference_no"],
                        "entry_date": e["entry_date"],
                        "method": e["method"],
                        "amount_minor": s["amount_minor"],
                        "payment_amount_minor": e["amount_minor"],
                        "is_linked": e.get("related_entry_id") == Some(&json!(entry_id)),
                    }));
                }
            }
        }
    }

    let linked_payment = comp
        .entries
        .iter()
        .find(|e| {
            e.get("entry_type").and_then(|v| v.as_str()) == Some("PAYMENT")
                && e.get("related_entry_id") == Some(&json!(entry_id))
                && e.get("status") == sale.get("status")
                && e.get("currency") == sale.get("currency")
        })
        .map(|p| {
            json!({
                "id": p["id"],
                "reference_no": p["reference_no"],
                "entry_date": p["entry_date"],
                "method": p["method"],
                "amount_minor": p["amount_minor"],
                "status": p["status"],
            })
        });

    let void_info = if is_void {
        Some(json!({
            "reason": sale.get("void_reason").unwrap_or(&Value::Null),
            "voided_at": sale.get("voided_at").unwrap_or(&Value::Null),
        }))
    } else {
        None
    };

    let mut out = json!({
        "id": entry_id,
        "reference_no": entry["reference_no"],
        "client_id": client_id,
        "client_name": client_name,
        "entry_date": entry["entry_date"],
        "due_date": entry.get("due_date").cloned().unwrap_or(Value::Null),
        "amount_minor": amount,
        "currency": entry["currency"],
        "settled_minor": settled,
        "remaining_minor": rem,
        "status": sale_status,
        "overdue": overdue,
        "is_cash_sale": is_cash == 1,
        "method": if is_cash == 1 { cash_m.unwrap_or(Value::Null) } else { Value::Null },
        "line_count": line_count,
        "items_summary": items_summary,
        "note": entry["note"],
        "created_by_user_id": entry.get("created_by_user_id").cloned().unwrap_or(Value::Null),
        "lines": lines_arr,
        "settled_by": settled_by,
        "linked_payment": linked_payment,
        "void": void_info,
        "created_at": entry["created_at"],
    });

    if let Some(tm) = entry.get("tax_minor").and_then(|v| v.as_i64())
        && (tm > 0 || entry.get("subtotal_minor").is_some())
    {
        out["tax_minor"] = json!(tm);
        out["subtotal_minor"] = entry["subtotal_minor"].clone();
        out["tax_rate"] = entry["tax_rate"].clone();
        out["prices_include_tax"] = entry["prices_include_tax"].clone();
        out["tax_breakdown"] = entry["tax_breakdown"].clone();

        let org_tax = db.prepare(
                "SELECT account_sales_tax_enabled, account_sales_tax_label, tax_id, account_sales_prices_include_tax, account_sales_tax_rate FROM orgs WHERE id = ?"
            ).await?;
        let mut ot_rows = org_tax.query([LibsqlValue::Integer(org_id)]).await?;
        if let Some(otr) = ot_rows.next().await? {
            out["tax"] = json!({
                "enabled": otr.get::<Option<i64>>(0)?.unwrap_or(0) == 1,
                "label": otr.get::<Option<String>>(1)?.unwrap_or_else(|| "Tax".to_string()),
                "registration_number": otr.get::<Option<String>>(2)?.unwrap_or_default(),
                "prices_include_tax": otr.get::<Option<i64>>(3)?.unwrap_or(0) == 1,
                "default_rate": otr.get::<Option<f64>>(4)?,
            });
        }
    }

    if let Value::Object(ref mut map) = out {
        for &pos_k in POS_META_KEYS {
            if let Some(v) = entry.get(pos_k) {
                map.insert(pos_k.to_string(), v.clone());
            }
        }
    }

    Ok(out)
}

pub async fn get_sales_summary(
    db: &Connection,
    org_id: i64,
    can_see_cost: bool,
    date_from: Option<&str>,
    date_to: Option<&str>,
) -> Result<Value, AppError> {
    let (currency, _) = org_settings(db, org_id).await?;
    let today = org_today(db, org_id).await?;

    let last = date_to.unwrap_or(&today);
    check_date(last)?;
    let month_prefix: String = last.chars().take(7).collect();
    let default_first = format!("{}-01", month_prefix);
    let first = date_from.unwrap_or(&default_first);

    check_date(first)?;
    check_date(last)?;
    if first > last {
        return Err(AppError::UnprocessableEntity(
            "from cannot be after to".to_string(),
        ));
    }
    if days_between(last, first) + 1 > 366 {
        return Err(AppError::UnprocessableEntity(
            "The date range cannot be longer than 366 days".to_string(),
        ));
    }

    let link_sql = "p.org_id = e.org_id AND p.entry_type = 'PAYMENT' AND p.related_entry_id = e.id AND p.client_id = e.client_id AND p.currency = e.currency AND p.status = e.status";
    let is_cash_expr = format!(
        "EXISTS (SELECT 1 FROM account_entries p WHERE {})",
        link_sql
    );

    let in_range = "e.org_id = ? AND e.entry_type = 'SALE' AND SUBSTR(e.entry_date, 1, 10) >= ? AND SUBSTR(e.entry_date, 1, 10) <= ?";

    let groups_sql = format!(
        r#"
        SELECT e.status AS status, CASE WHEN e.currency = ? THEN 1 ELSE 0 END AS own, COUNT(*) AS n,
               COALESCE(SUM(e.amount_minor), 0) AS total,
               COALESCE(SUM(CASE WHEN {} THEN e.amount_minor ELSE 0 END), 0) AS cash_total
        FROM account_entries e
        WHERE {}
        GROUP BY e.status, own
        "#,
        is_cash_expr, in_range
    );

    let g_stmt = db.prepare(&groups_sql).await?;
    let mut g_rows = g_stmt
        .query([
            LibsqlValue::Text(currency.clone()),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(first.to_string()),
            LibsqlValue::Text(last.to_string()),
        ])
        .await?;

    let mut count = 0i64;
    let mut total = 0i64;
    let mut cash_total = 0i64;
    let mut voided = 0i64;
    let mut other = 0i64;

    while let Some(r) = g_rows.next().await? {
        let st: String = r.get(0)?;
        let own: i64 = r.get(1)?;
        let n: i64 = r.get(2)?;
        let tot: i64 = r.get(3)?;
        let ctot: i64 = r.get(4)?;

        if st == "active" && own == 1 {
            count = n;
            total = tot;
            cash_total = ctot;
        } else if st == "active" {
            other += n;
        } else if own == 1 {
            voided += n;
        }
    }

    if count > 20_000 {
        return Err(AppError::UnprocessableEntity(
            "Too many sales in this range; choose a shorter date range".to_string(),
        ));
    }

    let own_active = format!("{} AND e.status = 'active' AND e.currency = ?", in_range);

    let day_sql = format!(
        "SELECT SUBSTR(e.entry_date, 1, 10) AS day, COUNT(*) AS n, COALESCE(SUM(e.amount_minor), 0) AS total FROM account_entries e WHERE {} GROUP BY day",
        own_active
    );
    let d_stmt = db.prepare(&day_sql).await?;
    let mut d_rows = d_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(first.to_string()),
            LibsqlValue::Text(last.to_string()),
            LibsqlValue::Text(currency.clone()),
        ])
        .await?;

    let mut per_day: std::collections::HashMap<String, (i64, i64)> =
        std::collections::HashMap::new();
    while let Some(r) = d_rows.next().await? {
        let d: String = r.get(0)?;
        let n: i64 = r.get(1)?;
        let tot: i64 = r.get(2)?;
        per_day.insert(d, (n, tot));
    }

    let mut by_day = Vec::new();
    let days_count = days_between(last, first) + 1;
    for i in 0..days_count {
        let d = crate::db::customer_accounts::add_days(first, i);
        let slot = per_day.get(&d).cloned().unwrap_or((0, 0));
        by_day.push(json!({
            "date": d,
            "count": slot.0,
            "total_minor": slot.1,
        }));
    }

    let method_sql = format!(
        r#"
        SELECT p.method AS method, COUNT(*) AS n, COALESCE(SUM(p.amount_minor), 0) AS total
        FROM account_entries p
        JOIN account_entries e ON e.org_id = p.org_id AND e.id = p.related_entry_id AND e.client_id = p.client_id
             AND e.entry_type = 'SALE' AND e.currency = p.currency AND e.status = p.status
        WHERE {} AND p.entry_type = 'PAYMENT' AND p.status = 'active'
        GROUP BY p.method
        ORDER BY total DESC, p.method
        "#,
        own_active
    );
    let m_stmt = db.prepare(&method_sql).await?;
    let mut m_rows = m_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(first.to_string()),
            LibsqlValue::Text(last.to_string()),
            LibsqlValue::Text(currency.clone()),
        ])
        .await?;

    let mut by_method = Vec::new();
    while let Some(r) = m_rows.next().await? {
        let method: Option<String> = r.get(0)?;
        let n: i64 = r.get(1)?;
        let tot: i64 = r.get(2)?;
        by_method.push(json!({
            "method": method.unwrap_or_default(),
            "count": n,
            "total_minor": tot,
        }));
    }

    let cust_sql = format!(
        r#"
        SELECT e.client_id AS client_id, c.name AS name, COUNT(*) AS n, COALESCE(SUM(e.amount_minor), 0) AS total
        FROM account_entries e
        JOIN clients c ON c.id = e.client_id AND c.org_id = e.org_id
        WHERE {}
        GROUP BY e.client_id, c.name
        ORDER BY total DESC, LOWER(c.name), e.client_id
        LIMIT 5
        "#,
        own_active
    );
    let c_stmt = db.prepare(&cust_sql).await?;
    let mut c_rows = c_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(first.to_string()),
            LibsqlValue::Text(last.to_string()),
            LibsqlValue::Text(currency.clone()),
        ])
        .await?;

    let mut top_customers = Vec::new();
    while let Some(r) = c_rows.next().await? {
        let cid: i64 = r.get(0)?;
        let name: Option<String> = r.get(1)?;
        let n: i64 = r.get(2)?;
        let tot: i64 = r.get(3)?;
        top_customers.push(json!({
            "client_id": cid,
            "name": name.unwrap_or_default(),
            "sales_count": n,
            "sales_total_minor": tot,
        }));
    }

    // Detailed scan of sales for lines, items, settlement, tax, and margin
    let scan_sql = format!(
        "SELECT id, client_id, amount_minor, items_json, tax_minor, meta_json FROM account_entries e WHERE {}",
        own_active
    );
    let s_stmt = db.prepare(&scan_sql).await?;
    let mut s_rows = s_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(first.to_string()),
            LibsqlValue::Text(last.to_string()),
            LibsqlValue::Text(currency.clone()),
        ])
        .await?;

    let mut scan_entries = Vec::new();
    let mut scan_client_ids: std::collections::HashSet<i64> = std::collections::HashSet::new();

    while let Some(r) = s_rows.next().await? {
        let id: i64 = r.get(0)?;
        let cid: i64 = r.get(1)?;
        let amt: i64 = r.get(2)?;
        let items_json: Option<String> = r.get(3)?;
        let tax_m: Option<i64> = r.get(4)?;
        let meta_json: Option<String> = r.get(5)?;

        scan_client_ids.insert(cid);
        scan_entries.push((id, cid, amt, items_json, tax_m.unwrap_or(0), meta_json));
    }

    let mut settlement_by_sale: std::collections::HashMap<i64, (i64, i64)> =
        std::collections::HashMap::new();
    for cid in scan_client_ids {
        let hist = client_entries(db, org_id, cid).await?;
        let comp = compute_statement(&hist, &today);
        for e in comp.entries {
            if e.get("entry_type").and_then(|v| v.as_str()) == Some("SALE") {
                let sid = e["id"].as_i64().unwrap_or(0);
                let set = e["settled_minor"].as_i64().unwrap_or(0);
                let rem = e["remaining_minor"].as_i64().unwrap_or(0);
                settlement_by_sale.insert(sid, (set, rem));
            }
        }
    }

    let mut paid_total = 0i64;
    let mut credit_total = 0i64;
    let mut tax_total_minor = 0i64;
    let mut tax_groups: std::collections::BTreeMap<i64, (i64, i64)> =
        std::collections::BTreeMap::new();

    struct SoldItem {
        item_id: Option<i64>,
        description: String,
        quantity: f64,
        amount: i64,
    }
    let mut sold_items: Vec<SoldItem> = Vec::new();

    for (sid, _, amt, items_str, tax_m, meta_str) in &scan_entries {
        let (s_paid, s_rem) = settlement_by_sale.get(sid).cloned().unwrap_or((0, *amt));
        paid_total += s_paid;
        credit_total += s_rem;
        tax_total_minor += *tax_m;

        let meta: Value =
            serde_json::from_str(meta_str.as_deref().unwrap_or("{}")).unwrap_or(json!({}));
        let inclusive = meta
            .get("tax")
            .and_then(|t| t.get("inclusive"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        let lines = crate::db::customer_accounts::parse_lines(
            &items_str
                .as_ref()
                .map(|s| Value::String(s.clone()))
                .unwrap_or(Value::Null),
        );
        for l in lines {
            let desc = l
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let qty = l.get("quantity").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let l_amt = l.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
            let l_taxable = l
                .get("taxable_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(l_amt);
            let l_tax = l.get("tax_minor").and_then(|v| v.as_i64()).unwrap_or(0);
            let l_rate =
                (l.get("tax_rate").and_then(|v| v.as_f64()).unwrap_or(0.0) * 1000.0).round() as i64;

            if l_tax > 0 || l_rate > 0 {
                let slot = tax_groups.entry(l_rate).or_insert((0, 0));
                slot.0 += if inclusive {
                    l_taxable - l_tax
                } else {
                    l_taxable
                };
                slot.1 += l_tax;
            }

            let pre_tax = l_taxable - if inclusive { l_tax } else { 0 };
            sold_items.push(SoldItem {
                item_id: l.get("item_id").and_then(|v| v.as_i64()),
                description: desc,
                quantity: qty,
                amount: pre_tax,
            });
        }
    }

    let mut item_info: std::collections::HashMap<i64, (String, Option<i64>)> =
        std::collections::HashMap::new();
    let needed_ids: Vec<i64> = sold_items.iter().filter_map(|s| s.item_id).collect();
    for chunk in needed_ids.chunks(400) {
        let marks = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(", ");
        let sql = format!(
            "SELECT id, name, cost_price_minor FROM items WHERE org_id = ? AND id IN ({})",
            marks
        );
        let stmt = db.prepare(&sql).await?;
        let mut params = vec![LibsqlValue::Integer(org_id)];
        for id in chunk {
            params.push(LibsqlValue::Integer(*id));
        }
        let mut rows = stmt.query(params).await?;
        while let Some(r) = rows.next().await? {
            let id: i64 = r.get(0)?;
            let name: String = r.get(1)?;
            let cost: Option<i64> = r.get(2)?;
            item_info.insert(id, (name, cost));
        }
    }

    struct GroupedItem {
        item_id: Option<i64>,
        name: String,
        quantity: f64,
        revenue_minor: i64,
    }
    let mut grouped_items: std::collections::HashMap<String, GroupedItem> =
        std::collections::HashMap::new();
    let mut known_revenue = 0i64;
    let mut known_cogs = 0i64;

    for s in sold_items {
        let (name, cost) = if let Some(iid) = s.item_id {
            if let Some((n, c)) = item_info.get(&iid) {
                (n.clone(), *c)
            } else {
                (s.description.clone(), None)
            }
        } else {
            (s.description.clone(), None)
        };

        let key = if let Some(iid) = s.item_id {
            format!("i:{}", iid)
        } else {
            format!("d:{}", s.description.to_lowercase())
        };

        let g = grouped_items.entry(key).or_insert(GroupedItem {
            item_id: s.item_id,
            name,
            quantity: 0.0,
            revenue_minor: 0,
        });
        g.quantity += s.quantity;
        g.revenue_minor += s.amount;

        if let Some(c) = cost {
            known_revenue += s.amount;
            let cogs = ((s.quantity * (c as f64)) + 0.5).floor() as i64;
            known_cogs += cogs;
        }
    }

    let mut by_rev: Vec<&GroupedItem> = grouped_items.values().collect();
    by_rev.sort_by(|a, b| {
        b.revenue_minor
            .cmp(&a.revenue_minor)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    let top_by_rev: Vec<Value> = by_rev
        .iter()
        .take(5)
        .map(|g| {
            json!({
                "item_id": g.item_id,
                "name": g.name,
                "quantity": g.quantity,
                "revenue_minor": g.revenue_minor,
            })
        })
        .collect();

    let mut by_qty: Vec<&GroupedItem> = grouped_items.values().collect();
    by_qty.sort_by(|a, b| {
        b.quantity
            .partial_cmp(&a.quantity)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    let top_by_qty: Vec<Value> = by_qty
        .iter()
        .take(5)
        .map(|g| {
            json!({
                "item_id": g.item_id,
                "name": g.name,
                "quantity": g.quantity,
                "revenue_minor": g.revenue_minor,
            })
        })
        .collect();

    // today totals
    let today_sql = "SELECT COUNT(*) AS n, COALESCE(SUM(amount_minor), 0) AS total FROM account_entries WHERE org_id = ? AND entry_type = 'SALE' AND status = 'active' AND currency = ? AND SUBSTR(entry_date, 1, 10) = ?".to_string();
    let td_stmt = db.prepare(&today_sql).await?;
    let mut td_rows = td_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(currency.clone()),
            LibsqlValue::Text(today.clone()),
        ])
        .await?;
    let (td_count, td_total) = if let Some(r) = td_rows.next().await? {
        (
            r.get::<Option<i64>>(0)?.unwrap_or(0),
            r.get::<Option<i64>>(1)?.unwrap_or(0),
        )
    } else {
        (0, 0)
    };

    // month to date
    let month_prefix: String = today.chars().take(7).collect();
    let month_start = format!("{}-01", month_prefix);
    let mtd_sql = "SELECT COUNT(*) AS n, COALESCE(SUM(amount_minor), 0) AS total FROM account_entries WHERE org_id = ? AND entry_type = 'SALE' AND status = 'active' AND currency = ? AND SUBSTR(entry_date, 1, 10) >= ? AND SUBSTR(entry_date, 1, 10) <= ?".to_string();
    let mtd_stmt = db.prepare(&mtd_sql).await?;
    let mut mtd_rows = mtd_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(currency.clone()),
            LibsqlValue::Text(month_start.clone()),
            LibsqlValue::Text(today.clone()),
        ])
        .await?;
    let (mtd_count, mtd_total) = if let Some(r) = mtd_rows.next().await? {
        (
            r.get::<Option<i64>>(0)?.unwrap_or(0),
            r.get::<Option<i64>>(1)?.unwrap_or(0),
        )
    } else {
        (0, 0)
    };

    let coverage_pct = if total - tax_total_minor > 0 {
        ((known_revenue as f64 * 100.0 / (total - tax_total_minor) as f64) * 10.0).round() / 10.0
    } else {
        0.0
    };

    let margin_obj = if can_see_cost {
        json!({
            "known_cost_revenue_minor": known_revenue,
            "known_cost_cogs_minor": known_cogs,
            "margin_minor": known_revenue - known_cogs,
            "coverage_percent": coverage_pct,
        })
    } else {
        Value::Null
    };

    let by_tax_rate: Vec<Value> = tax_groups
        .iter()
        .map(|(r_key, (taxable, tax_amt))| {
            json!({
                "rate": (*r_key as f64) / 1000.0,
                "taxable_minor": taxable,
                "tax_minor": tax_amt,
            })
        })
        .collect();

    Ok(json!({
        "currency": currency,
        "as_of": today,
        "date_from": first,
        "date_to": last,
        "sales_count": count,
        "sales_total_minor": total,
        "average_sale_minor": if count > 0 { (total + count / 2) / count } else { 0 },
        "paid_minor": paid_total,
        "credit_minor": credit_total,
        "cash_sales_total_minor": cash_total,
        "credit_sales_total_minor": total - cash_total,
        "voided_count": voided,
        "other_currency_count": other,
        "by_day": by_day,
        "by_method": by_method,
        "top_items": {
            "by_revenue": top_by_rev,
            "by_quantity": top_by_qty,
        },
        "top_customers": top_customers,
        "margin": margin_obj,
        "tax_total_minor": tax_total_minor,
        "by_tax_rate": by_tax_rate,
        "today": {
            "date": today,
            "sales_count": td_count,
            "sales_total_minor": td_total,
        },
        "month_to_date": {
            "date_from": month_start,
            "date_to": today,
            "sales_count": mtd_count,
            "sales_total_minor": mtd_total,
        },
    }))
}
