use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Map, Value as JsonValue, json};
use std::collections::{BTreeMap, HashMap, HashSet};

use crate::db::customer_accounts;
use crate::error::AppError;
use crate::export::{build_csv, milli_to_decimal, minor_to_decimal, sanitize_cell};

pub const BUCKETS: [&str; 5] = [
    "not_due",
    "days_1_30",
    "days_31_60",
    "days_61_90",
    "over_90",
];

pub fn bucket_of(days_past_due: i64) -> &'static str {
    if days_past_due <= 0 {
        "not_due"
    } else if days_past_due <= 30 {
        "days_1_30"
    } else if days_past_due <= 60 {
        "days_31_60"
    } else if days_past_due <= 90 {
        "days_61_90"
    } else {
        "over_90"
    }
}

pub fn days_between(date1_str: &str, date2_str: &str) -> i64 {
    let d1 = chrono::NaiveDate::parse_from_str(date1_str, "%Y-%m-%d");
    let d2 = chrono::NaiveDate::parse_from_str(date2_str, "%Y-%m-%d");
    match (d1, d2) {
        (Ok(a), Ok(b)) => (a - b).num_days(),
        _ => 0,
    }
}

pub async fn org_currency_and_today(
    conn: &Connection,
    org_id: i64,
) -> Result<(String, String), AppError> {
    let mut rows = conn
        .query(
            "SELECT currency FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let cur = if let Some(r) = rows.next().await? {
        r.get_value(0)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_else(|| "USD".to_string())
    } else {
        "USD".to_string()
    };
    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    Ok((cur, today))
}

pub async fn aging(
    conn: &Connection,
    org_id: i64,
    as_of: Option<&str>,
    q: Option<&str>,
    min_balance: Option<i64>,
    bucket: Option<&str>,
    limit: Option<usize>,
    offset: usize,
) -> Result<JsonValue, AppError> {
    if let Some(b) = bucket {
        if !BUCKETS.contains(&b) {
            return Err(AppError::UnprocessableEntity(format!(
                "bucket must be one of: {}",
                BUCKETS.join(", ")
            )));
        }
    }

    let (currency, today) = org_currency_and_today(conn, org_id).await?;
    let day = as_of.unwrap_or(&today);

    let needle = q.map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty());
    let mut client_sql =
        "SELECT id, name, phone, contact_name FROM clients WHERE org_id = ?".to_string();
    let mut client_args = vec![LibsqlValue::Integer(org_id)];
    if let Some(ref n) = needle {
        client_sql.push_str(
            " AND INSTR(LOWER(COALESCE(name, '') || ' ' || COALESCE(phone, '') || ' ' || COALESCE(contact_name, '')), ?) > 0",
        );
        client_args.push(LibsqlValue::Text(n.clone()));
    }

    let mut client_rows = conn.query(&client_sql, client_args).await?;

    let mut clients = Vec::new();
    while let Some(r) = client_rows.next().await? {
        clients.push(crate::db::row::row_to_json(&r)?);
    }
    drop(client_rows);

    let mut by_client: HashMap<i64, Vec<JsonValue>> = HashMap::new();
    if !clients.is_empty() {
        let mut entry_sql = "SELECT id, client_id, entry_type, direction, amount_minor, currency, entry_date, due_date, reference_no, status, related_entry_id \
             FROM account_entries WHERE org_id = ? AND status = 'active'"
            .to_string();
        let mut entry_args = vec![LibsqlValue::Integer(org_id)];
        if as_of.is_some() {
            entry_sql.push_str(" AND substr(entry_date, 1, 10) <= ?");
            entry_args.push(LibsqlValue::Text(day.to_string()));
        }
        if needle.is_some() && clients.len() <= 500 {
            let placeholders = vec!["?"; clients.len()].join(", ");
            entry_sql.push_str(&format!(" AND client_id IN ({placeholders})"));
            for client in &clients {
                let cid = client.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                entry_args.push(LibsqlValue::Integer(cid));
            }
        }

        let mut entry_rows = conn.query(&entry_sql, entry_args).await?;
        while let Some(r) = entry_rows.next().await? {
            let entry = crate::db::row::row_to_json(&r)?;
            let cid = entry.get("client_id").and_then(|v| v.as_i64()).unwrap_or(0);
            by_client.entry(cid).or_default().push(entry);
        }
        drop(entry_rows);
    }

    let mut out: Vec<JsonValue> = Vec::new();
    let mut other_currency = 0_i64;

    for client in &clients {
        let cid = client.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let entries = match by_client.get(&cid) {
            Some(e) if !e.is_empty() => e,
            _ => continue,
        };

        let computed = customer_accounts::compute_statement(entries, day);
        let computed_entries = computed.entries;

        let mut buckets_map: HashMap<&'static str, i64> = BUCKETS.iter().map(|&b| (b, 0)).collect();
        let mut oldest = 0_i64;

        for entry in &computed_entries {
            let direction = entry
                .get("direction")
                .and_then(|s| s.as_str())
                .unwrap_or("");
            let status = entry.get("status").and_then(|s| s.as_str()).unwrap_or("");
            let remaining = entry
                .get("remaining_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);

            if direction != "DEBIT" || status != "active" || remaining <= 0 {
                continue;
            }

            let entry_cur = entry.get("currency").and_then(|s| s.as_str()).unwrap_or("");
            if !entry_cur.is_empty() && entry_cur != currency {
                other_currency += 1;
                continue;
            }

            let due = entry
                .get("due_date")
                .and_then(|s| s.as_str())
                .unwrap_or_else(|| {
                    entry
                        .get("entry_date")
                        .and_then(|s| s.as_str())
                        .unwrap_or("")
                });
            let due_clean = if due.len() >= 10 { &due[..10] } else { due };

            let late = days_between(day, due_clean);
            let b = bucket_of(late);
            *buckets_map.get_mut(b).unwrap() += remaining;
            if late > oldest {
                oldest = late;
            }
        }

        let total: i64 = buckets_map.values().sum();
        if total <= 0 {
            continue;
        }

        let c_name = client.get("name").and_then(|s| s.as_str()).unwrap_or("");
        let c_phone = client.get("phone").and_then(|s| s.as_str()).unwrap_or("");
        let c_contact = client
            .get("contact_name")
            .and_then(|s| s.as_str())
            .unwrap_or("");
        let search_text = format!("{} {} {}", c_name, c_phone, c_contact).to_lowercase();

        let mut b_json = Map::new();
        for b in BUCKETS {
            b_json.insert(b.to_string(), json!(buckets_map[b]));
        }

        out.push(json!({
            "client_id": cid,
            "name": c_name,
            "phone": c_phone,
            "buckets": b_json,
            "total_minor": total,
            "oldest_days_past_due": if oldest > 0 { json!(oldest) } else { json!(null) },
            "_search": search_text
        }));
    }

    if let Some(needle) = q {
        let n = needle.trim().to_lowercase();
        if !n.is_empty() {
            out.retain(|r| {
                r.get("_search")
                    .and_then(|s| s.as_str())
                    .unwrap_or("")
                    .contains(&n)
            });
        }
    }

    if let Some(min_bal) = min_balance {
        out.retain(|r| r.get("total_minor").and_then(|v| v.as_i64()).unwrap_or(0) >= min_bal);
    }

    if let Some(b) = bucket {
        out.retain(|r| {
            r.get("buckets")
                .and_then(|obj| obj.get(b))
                .and_then(|v| v.as_i64())
                .unwrap_or(0)
                > 0
        });
    }

    out.sort_by(|a, b| {
        let tot_a = a.get("total_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let tot_b = b.get("total_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        match tot_b.cmp(&tot_a) {
            std::cmp::Ordering::Equal => {
                let name_a = a
                    .get("name")
                    .and_then(|s| s.as_str())
                    .unwrap_or("")
                    .to_lowercase();
                let name_b = b
                    .get("name")
                    .and_then(|s| s.as_str())
                    .unwrap_or("")
                    .to_lowercase();
                name_a.cmp(&name_b)
            }
            other => other,
        }
    });

    let mut totals_map = Map::new();
    for b in BUCKETS {
        totals_map.insert(b.to_string(), json!(0));
    }
    let mut total_minor_all = 0_i64;

    for r in &out {
        let r_tot = r.get("total_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        total_minor_all += r_tot;
        if let Some(b_obj) = r.get("buckets").and_then(|v| v.as_object()) {
            for b in BUCKETS {
                let val = b_obj.get(b).and_then(|v| v.as_i64()).unwrap_or(0);
                let cur = totals_map.get(b).and_then(|v| v.as_i64()).unwrap_or(0);
                totals_map.insert(b.to_string(), json!(cur + val));
            }
        }
    }
    totals_map.insert("total_minor".to_string(), json!(total_minor_all));
    totals_map.insert("customers".to_string(), json!(out.len()));

    let total_count = out.len();
    let page: Vec<JsonValue> = match limit {
        Some(lim) => out.into_iter().skip(offset).take(lim).collect(),
        None => out,
    };

    let cleaned_data: Vec<JsonValue> = page
        .into_iter()
        .map(|mut r| {
            if let Some(obj) = r.as_object_mut() {
                obj.remove("_search");
            }
            r
        })
        .collect();

    Ok(json!({
        "currency": currency,
        "as_of": day,
        "other_currency_count": other_currency,
        "data": cleaned_data,
        "total": total_count,
        "limit": limit.unwrap_or(total_count),
        "offset": offset,
        "totals": totals_map
    }))
}

// ----------------------------------------------------------------------------- sales by

#[derive(Default, Clone)]
struct GroupAccumulator {
    key: String,
    label: String,
    sale_ids: HashSet<i64>,
    quantity: f64,
    revenue: i64,
    tax: i64,
    known_revenue: i64,
    cogs: i64,
    has_cost: bool,
}

pub async fn sales_by(
    conn: &Connection,
    org_id: i64,
    group_by: &str,
    date_from: Option<&str>,
    date_to: Option<&str>,
    limit: Option<usize>,
    offset: usize,
    see_cost: bool,
) -> Result<JsonValue, AppError> {
    if !["item", "customer", "category", "day", "method"].contains(&group_by) {
        return Err(AppError::UnprocessableEntity(
            "group_by must be one of: item, customer, category, day, method".to_string(),
        ));
    }

    let (currency, today) = org_currency_and_today(conn, org_id).await?;
    let start_of_month = format!("{}-01", &today[..7]);
    let first = date_from.unwrap_or(&start_of_month);
    let last = date_to.unwrap_or(&today);

    let mut scan_rows = conn
        .query(
            "SELECT e.id, e.client_id, e.entry_type, e.direction, e.amount_minor, e.currency, e.entry_date, \
             e.items_json, e.tax_minor, e.meta_json, c.name AS client_name, \
             (SELECT p.method FROM account_entries p WHERE p.org_id = e.org_id AND p.entry_type = 'PAYMENT' AND p.related_entry_id = e.id AND p.client_id = e.client_id AND p.currency = e.currency AND p.status = e.status ORDER BY p.id LIMIT 1) AS cash_method, \
             EXISTS (SELECT 1 FROM account_entries p WHERE p.org_id = e.org_id AND p.entry_type = 'PAYMENT' AND p.related_entry_id = e.id AND p.client_id = e.client_id AND p.currency = e.currency AND p.status = e.status) AS is_cash_sale \
             FROM account_entries e \
             LEFT JOIN clients c ON c.id = e.client_id \
             WHERE e.org_id = ? AND e.entry_type = 'SALE' AND e.status = 'active' AND e.currency = ? \
             AND e.entry_date >= ? AND e.entry_date <= ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(currency.clone()),
                LibsqlValue::Text(first.to_string()),
                LibsqlValue::Text(last.to_string()),
            ],
        )
        .await?;

    let mut items_map: HashMap<i64, (String, Option<String>, Option<i64>)> = HashMap::new();
    let mut item_db_rows = conn
        .query(
            "SELECT id, name, category, cost_price_minor FROM items WHERE org_id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    while let Some(r) = item_db_rows.next().await? {
        let iid = r.get_value(0)?.as_integer().copied().unwrap_or(0);
        let iname = r
            .get_value(1)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let icat = r.get_value(2)?.as_text().map(|s| s.to_string());
        let icost = r.get_value(3)?.as_integer().copied();
        items_map.insert(iid, (iname, icat, icost));
    }

    let mut groups: HashMap<String, GroupAccumulator> = HashMap::new();
    let mut total_acc = GroupAccumulator {
        key: "total".to_string(),
        label: "Total".to_string(),
        ..Default::default()
    };

    while let Some(r) = scan_rows.next().await? {
        let row_json = crate::db::row::row_to_json(&r)?;
        let sale_id = row_json.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let amount_minor = row_json
            .get("amount_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let tax_minor = row_json
            .get("tax_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let pre_tax_sale = amount_minor - tax_minor;

        let entry_date = row_json
            .get("entry_date")
            .and_then(|s| s.as_str())
            .unwrap_or("");
        let entry_day = if entry_date.len() >= 10 {
            &entry_date[..10]
        } else {
            entry_date
        };
        let client_id = row_json
            .get("client_id")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let client_name = row_json
            .get("client_name")
            .and_then(|s| s.as_str())
            .unwrap_or("");
        let cash_method = row_json
            .get("cash_method")
            .and_then(|s| s.as_str())
            .unwrap_or("");
        let is_cash = row_json
            .get("is_cash_sale")
            .and_then(|v| v.as_bool().or_else(|| v.as_i64().map(|n| n != 0)))
            .unwrap_or(false);

        let lines = row_json
            .get("items_json")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let mut parts = Vec::new();
        for line in &lines {
            let item_id = line
                .get("itemId")
                .or_else(|| line.get("item_id"))
                .and_then(|v| v.as_i64());
            let qty = line.get("quantity").and_then(|v| v.as_f64()).unwrap_or(1.0);
            let l_amount = line
                .get("amountMinor")
                .or_else(|| line.get("amount_minor"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let l_tax = line
                .get("taxMinor")
                .or_else(|| line.get("tax_minor"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let l_pre_tax = l_amount - l_tax;

            let (item_name, item_cat, item_cost) = if let Some(iid) = item_id {
                items_map
                    .get(&iid)
                    .cloned()
                    .unwrap_or(("".to_string(), None, None))
            } else {
                ("".to_string(), None, None)
            };

            let known_cost = item_cost.is_some();
            let cogs = if let Some(c) = item_cost {
                ((qty * (c as f64)).round()) as i64
            } else {
                0
            };

            parts.push((
                item_id,
                item_name,
                item_cat,
                qty,
                l_pre_tax,
                l_tax,
                known_cost,
                cogs,
                line.get("description")
                    .and_then(|s| s.as_str())
                    .unwrap_or("")
                    .to_string(),
            ));
        }

        let sale_known_rev: i64 = parts.iter().map(|p| if p.6 { p.4 } else { 0 }).sum();
        let sale_cogs: i64 = parts.iter().map(|p| p.7).sum();
        let sale_has_cost = parts.iter().any(|p| p.6);

        total_acc.sale_ids.insert(sale_id);
        total_acc.revenue += pre_tax_sale;
        total_acc.tax += tax_minor;
        total_acc.known_revenue += sale_known_rev;
        total_acc.cogs += sale_cogs;
        total_acc.has_cost = total_acc.has_cost || sale_has_cost;

        if group_by == "item" || group_by == "category" {
            if parts.is_empty() {
                let key = if group_by == "category" { "" } else { "none" }.to_string();
                let label = if group_by == "category" {
                    "Uncategorised"
                } else {
                    "Sales without items"
                }
                .to_string();
                let grp = groups
                    .entry(key.clone())
                    .or_insert_with(|| GroupAccumulator {
                        key,
                        label,
                        ..Default::default()
                    });
                grp.sale_ids.insert(sale_id);
                grp.revenue += pre_tax_sale;
                grp.tax += tax_minor;
            } else {
                for p in parts {
                    let (iid, iname, icat, qty, l_rev, l_tax, known, cogs, l_desc) = p;
                    let (key, label) = if group_by == "item" {
                        if let Some(id) = iid {
                            (
                                id.to_string(),
                                if !iname.is_empty() { iname } else { l_desc },
                            )
                        } else {
                            (
                                format!("d:{}", l_desc.to_lowercase()),
                                if !l_desc.is_empty() {
                                    l_desc
                                } else {
                                    "Sales without items".to_string()
                                },
                            )
                        }
                    } else {
                        let cat = icat.unwrap_or_default();
                        (
                            cat.clone(),
                            if !cat.is_empty() {
                                cat
                            } else {
                                "Uncategorised".to_string()
                            },
                        )
                    };

                    let grp = groups
                        .entry(key.clone())
                        .or_insert_with(|| GroupAccumulator {
                            key,
                            label,
                            ..Default::default()
                        });
                    grp.sale_ids.insert(sale_id);
                    grp.revenue += l_rev;
                    grp.tax += l_tax;
                    grp.quantity += qty;
                    if known {
                        grp.known_revenue += l_rev;
                        grp.cogs += cogs;
                        grp.has_cost = true;
                    }
                }
            }
        } else {
            let (key, label) = if group_by == "customer" {
                (client_id.to_string(), client_name.to_string())
            } else if group_by == "day" {
                (entry_day.to_string(), entry_day.to_string())
            } else {
                let m = if is_cash || !cash_method.is_empty() {
                    if !cash_method.is_empty() {
                        cash_method.to_string()
                    } else {
                        "cash".to_string()
                    }
                } else {
                    "credit".to_string()
                };
                let lbl = match m.as_str() {
                    "cash" => "Cash",
                    "upi" => "UPI",
                    "card" => "Card",
                    "bank" => "Bank transfer",
                    "credit" => "On credit",
                    _ => &m,
                }
                .to_string();
                (m, lbl)
            };

            let grp = groups
                .entry(key.clone())
                .or_insert_with(|| GroupAccumulator {
                    key,
                    label,
                    ..Default::default()
                });
            grp.sale_ids.insert(sale_id);
            grp.revenue += pre_tax_sale;
            grp.tax += tax_minor;
            grp.known_revenue += sale_known_rev;
            grp.cogs += sale_cogs;
            grp.has_cost = grp.has_cost || sale_has_cost;
        }
    }

    if group_by == "day" {
        if let (Ok(start_d), Ok(end_d)) = (
            chrono::NaiveDate::parse_from_str(first, "%Y-%m-%d"),
            chrono::NaiveDate::parse_from_str(last, "%Y-%m-%d"),
        ) {
            let mut curr = start_d;
            while curr <= end_d {
                let d_str = curr.format("%Y-%m-%d").to_string();
                groups
                    .entry(d_str.clone())
                    .or_insert_with(|| GroupAccumulator {
                        key: d_str.clone(),
                        label: d_str,
                        ..Default::default()
                    });
                curr += chrono::Duration::days(1);
            }
        }
    }

    let mut group_list: Vec<GroupAccumulator> = groups.into_values().collect();
    if group_by == "day" {
        group_list.sort_by(|a, b| a.key.cmp(&b.key));
    } else if group_by == "method" {
        let order = ["cash", "upi", "card", "bank", "credit"];
        group_list.sort_by_key(|g| {
            order
                .iter()
                .position(|&x| x == g.key)
                .unwrap_or(order.len())
        });
    } else {
        group_list.sort_by(|a, b| match b.revenue.cmp(&a.revenue) {
            std::cmp::Ordering::Equal => a.label.to_lowercase().cmp(&b.label.to_lowercase()),
            other => other,
        });
    }

    let total_rev = total_acc.revenue;
    let format_row = |g: &GroupAccumulator| -> JsonValue {
        let show_cost = see_cost && g.has_cost;
        let share = if total_rev > 0 {
            ((g.revenue as f64) / (total_rev as f64) * 1000.0).round() / 10.0
        } else {
            0.0
        };

        json!({
            "key": g.key,
            "label": g.label,
            "count": g.sale_ids.len(),
            "quantity": if group_by == "item" { json!(g.quantity) } else { json!(null) },
            "revenue_minor": g.revenue,
            "tax_minor": g.tax,
            "total_minor": g.revenue + g.tax,
            "known_cost_revenue_minor": if show_cost { json!(g.known_revenue) } else { json!(null) },
            "cost_minor": if show_cost { json!(g.cogs) } else { json!(null) },
            "margin_minor": if show_cost { json!(g.known_revenue - g.cogs) } else { json!(null) },
            "share_percent": share
        })
    };

    let rows: Vec<JsonValue> = group_list.iter().map(format_row).collect();
    let paged = limit.is_some() && group_by != "day" && group_by != "method";
    let shown = if paged {
        let lim = limit.unwrap_or(50);
        rows.iter().skip(offset).take(lim).cloned().collect()
    } else {
        rows.clone()
    };

    let mut tot_row = format_row(&total_acc);
    if let Some(obj) = tot_row.as_object_mut() {
        obj.insert("key".to_string(), json!("total"));
        obj.insert("label".to_string(), json!("Total"));
        obj.insert(
            "share_percent".to_string(),
            json!(if total_rev > 0 { 100.0 } else { 0.0 }),
        );
    }

    let mut other_rows = conn
        .query(
            "SELECT COUNT(*) FROM account_entries WHERE org_id = ? AND entry_type = 'SALE' AND status = 'active' AND currency <> ? AND entry_date >= ? AND entry_date <= ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(currency.clone()),
                LibsqlValue::Text(first.to_string()),
                LibsqlValue::Text(last.to_string()),
            ],
        )
        .await?;
    let other_currency_count = other_rows
        .next()
        .await?
        .and_then(|r| r.get_value(0).ok().and_then(|v| v.as_integer().copied()))
        .unwrap_or(0);

    Ok(json!({
        "currency": currency,
        "group_by": group_by,
        "date_from": first,
        "date_to": last,
        "other_currency_count": other_currency_count,
        "data": shown,
        "total": rows.len(),
        "limit": limit.unwrap_or(rows.len()),
        "offset": if paged { offset } else { 0 },
        "totals": tot_row
    }))
}

// ---------------------------------------------------------------------- stock valuation

pub async fn stock_valuation(
    conn: &Connection,
    org_id: i64,
    group_by: &str,
    see_cost: bool,
    limit: Option<usize>,
    offset: usize,
) -> Result<JsonValue, AppError> {
    if group_by != "item" && group_by != "category" {
        return Err(AppError::UnprocessableEntity(
            "group_by must be one of: item, category".to_string(),
        ));
    }

    let (currency, _) = org_currency_and_today(conn, org_id).await?;

    let mut rows = conn
        .query(
            "SELECT i.id AS id, i.name AS name, i.sku AS sku, i.category AS category, i.unit AS unit, \
             i.cost_price_minor AS cost, i.archived_at IS NOT NULL AS archived, \
             COALESCE(SUM(m.quantity_milli), 0) AS on_hand \
             FROM items i \
             LEFT JOIN stock_movements m ON m.org_id = i.org_id AND m.item_id = i.id \
             WHERE i.org_id = ? AND i.track_stock = 1 GROUP BY i.id",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;

    let mut items = Vec::new();
    let mut tracked_items = 0_i64;
    let mut stock_value_minor: i128 = 0;
    let mut archived_stock_val: i128 = 0;
    let mut archived_items_with_stock = 0_i64;
    let mut items_without_cost = 0_i64;
    let mut negative_count = 0_i64;

    while let Some(r) = rows.next().await? {
        let iid = r.get_value(0)?.as_integer().copied().unwrap_or(0);
        let name = r
            .get_value(1)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let sku = r.get_value(2)?.as_text().map(|s| s.to_string());
        let cat = r
            .get_value(3)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let unit = r
            .get_value(4)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let cost = r.get_value(5)?.as_integer().copied();
        let archived = r.get_value(6)?.as_integer().copied().unwrap_or(0) != 0;
        let on_hand = r.get_value(7)?.as_integer().copied().unwrap_or(0);

        if archived && on_hand <= 0 {
            continue;
        }

        let val: Option<i64> = if let Some(c) = cost {
            if on_hand > 0 {
                let raw = (on_hand as i128 * c as i128 + 500) / 1000;
                Some(i64::try_from(raw).unwrap_or(if raw >= 0 { i64::MAX } else { i64::MIN }))
            } else {
                Some(0)
            }
        } else {
            None
        };

        if archived {
            archived_items_with_stock += 1;
            archived_stock_val += val.unwrap_or(0) as i128;
        } else {
            tracked_items += 1;
            if on_hand < 0 {
                negative_count += 1;
            }
        }
        stock_value_minor += val.unwrap_or(0) as i128;

        if cost.is_none() && (on_hand > 0 || !archived) {
            items_without_cost += 1;
        }

        items.push(json!({
            "item_id": iid,
            "name": name,
            "sku": sku,
            "category": cat,
            "unit": unit,
            "archived": archived,
            "on_hand_milli": on_hand,
            "unit_cost_minor": if see_cost { json!(cost) } else { json!(null) },
            "value_minor": if see_cost { json!(val) } else { json!(null) }
        }));
    }

    let stock_value_minor_i64 = i64::try_from(stock_value_minor).unwrap_or(i64::MAX);
    let archived_stock_val_i64 = i64::try_from(archived_stock_val).unwrap_or(i64::MAX);

    let totals = json!({
        "tracked_items": tracked_items,
        "stock_value_minor": if see_cost { json!(stock_value_minor_i64) } else { json!(null) },
        "archived_stock_value_minor": if see_cost { json!(archived_stock_val_i64) } else { json!(null) },
        "archived_items_with_stock": archived_items_with_stock,
        "items_without_cost": items_without_cost,
        "negative_count": negative_count
    });

    let data = if group_by == "item" {
        items.sort_by(|a, b| {
            let val_a = a.get("value_minor").and_then(|v| v.as_i64()).unwrap_or(0);
            let val_b = b.get("value_minor").and_then(|v| v.as_i64()).unwrap_or(0);
            match val_b.cmp(&val_a) {
                std::cmp::Ordering::Equal => {
                    let name_a = a
                        .get("name")
                        .and_then(|s| s.as_str())
                        .unwrap_or("")
                        .to_lowercase();
                    let name_b = b
                        .get("name")
                        .and_then(|s| s.as_str())
                        .unwrap_or("")
                        .to_lowercase();
                    name_a.cmp(&name_b)
                }
                other => other,
            }
        });
        items
    } else {
        let mut buckets: HashMap<String, (i64, i64, i128)> = HashMap::new();
        for item in &items {
            let cat = item
                .get("category")
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let archived = item
                .get("archived")
                .and_then(|b| b.as_bool())
                .unwrap_or(false);
            let val = item
                .get("value_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0) as i128;

            let entry = buckets.entry(cat).or_insert((0, 0, 0));
            entry.0 += 1; // item_count
            if archived {
                entry.1 += 1; // archived_item_count
            }
            entry.2 += val; // value_minor
        }

        let mut cat_list = Vec::new();
        for (cat, (cnt, arch_cnt, val)) in buckets {
            let label = if cat.is_empty() {
                "Uncategorised"
            } else {
                &cat
            };
            let val_i64 = i64::try_from(val).unwrap_or(i64::MAX);
            cat_list.push(json!({
                "key": cat,
                "label": label,
                "item_count": cnt,
                "archived_item_count": arch_cnt,
                "value_minor": if see_cost { json!(val_i64) } else { json!(null) }
            }));
        }

        cat_list.sort_by(|a, b| {
            let val_a = a.get("value_minor").and_then(|v| v.as_i64()).unwrap_or(0);
            let val_b = b.get("value_minor").and_then(|v| v.as_i64()).unwrap_or(0);
            match val_b.cmp(&val_a) {
                std::cmp::Ordering::Equal => {
                    let name_a = a
                        .get("label")
                        .and_then(|s| s.as_str())
                        .unwrap_or("")
                        .to_lowercase();
                    let name_b = b
                        .get("label")
                        .and_then(|s| s.as_str())
                        .unwrap_or("")
                        .to_lowercase();
                    name_a.cmp(&name_b)
                }
                other => other,
            }
        });
        cat_list
    };

    let total_len = data.len();
    let page: Vec<JsonValue> = match limit {
        Some(lim) => data.into_iter().skip(offset).take(lim).collect(),
        None => data,
    };

    Ok(json!({
        "currency": currency,
        "other_currency_count": 0,
        "group_by": group_by,
        "data": page,
        "total": total_len,
        "limit": limit.unwrap_or(total_len),
        "offset": offset,
        "totals": totals
    }))
}

// ------------------------------------------------------------------------ tax summary

#[derive(Default, Clone)]
struct TaxSlot {
    sales_taxable: i64,
    sales_tax: i64,
    returns_taxable: i64,
    returns_tax: i64,
}

impl TaxSlot {
    fn to_json(&self) -> JsonValue {
        json!({
            "sales_taxable_minor": self.sales_taxable,
            "sales_tax_minor": self.sales_tax,
            "returns_taxable_minor": self.returns_taxable,
            "returns_tax_minor": self.returns_tax,
            "net_taxable_minor": self.sales_taxable - self.returns_taxable,
            "net_tax_minor": self.sales_tax - self.returns_tax
        })
    }
}

pub async fn tax_summary(
    conn: &Connection,
    org_id: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
) -> Result<JsonValue, AppError> {
    let (currency, today) = org_currency_and_today(conn, org_id).await?;
    let start_of_month = format!("{}-01", &today[..7]);
    let first = date_from.unwrap_or(&start_of_month);
    let last = date_to.unwrap_or(&today);

    let mut org_tax_rows = conn
        .query(
            "SELECT account_sales_tax_enabled, account_sales_tax_label, tax_id, account_sales_prices_include_tax, account_sales_tax_rate, meta_json FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let (tax_enabled, tax_label, reg_number, prices_include_tax, default_rate, country) =
        if let Some(r) = org_tax_rows.next().await? {
            let country = r
                .get_value(5)?
                .as_text()
                .and_then(|s| serde_json::from_str::<JsonValue>(s).ok())
                .and_then(|v| {
                    v.get("country")
                        .and_then(|c| c.as_str())
                        .map(|s| s.trim().to_string())
                })
                .filter(|s| !s.is_empty());
            (
                r.get_value(0)?.as_integer().copied().unwrap_or(0) != 0,
                r.get_value(1)?
                    .as_text()
                    .map(|s| s.to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "Tax".to_string()),
                r.get_value(2)?
                    .as_text()
                    .map(|s| s.to_string())
                    .filter(|s| !s.is_empty()),
                r.get_value(3)?.as_integer().copied().unwrap_or(0) != 0,
                match r.get_value(4)? {
                    LibsqlValue::Real(f) => Some(f),
                    LibsqlValue::Integer(i) => Some(i as f64),
                    _ => None,
                },
                country,
            )
        } else {
            (false, "Tax".to_string(), None, false, None, None)
        };

    let is_uae = crate::export::is_uae_tax_regime(country.as_deref(), &currency);
    let tax_regime = if is_uae {
        "uae"
    } else if country
        .as_deref()
        .is_some_and(|c| c.eq_ignore_ascii_case("india") || c.eq_ignore_ascii_case("in"))
        || currency.eq_ignore_ascii_case("INR")
    {
        "india"
    } else {
        "standard"
    };

    let mut other_tax_rows = conn
        .query(
            "SELECT COUNT(*) FROM account_entries WHERE org_id = ? AND entry_type IN ('SALE', 'RETURN') AND status = 'active' AND currency <> ? AND entry_date >= ? AND entry_date <= ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(currency.clone()),
                LibsqlValue::Text(first.to_string()),
                LibsqlValue::Text(last.to_string()),
            ],
        )
        .await?;
    let mut other_currency_count = other_tax_rows
        .next()
        .await?
        .and_then(|r| r.get_value(0).ok().and_then(|v| v.as_integer().copied()))
        .unwrap_or(0);

    if let Ok(mut doc_other) = conn
        .query(
            "SELECT COUNT(*) FROM documents WHERE org_id = ? AND kind IN ('invoice', 'credit_note') \
             AND status NOT IN ('draft', 'open', 'pending_approval', 'void') \
             AND COALESCE(NULLIF(currency, ''), ?) <> ? \
             AND COALESCE(substr(issue_date, 1, 10), substr(created_at, 1, 10)) >= ? \
             AND COALESCE(substr(issue_date, 1, 10), substr(created_at, 1, 10)) <= ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(currency.clone()),
                LibsqlValue::Text(currency.clone()),
                LibsqlValue::Text(first.to_string()),
                LibsqlValue::Text(last.to_string()),
            ],
        )
        .await
        && let Some(r) = doc_other.next().await?
    {
        other_currency_count += r.get_value(0)?.as_integer().copied().unwrap_or(0);
    }

    if let Ok(mut pur_other) = conn
        .query(
            "SELECT COUNT(*) FROM purchase_entries WHERE org_id = ? AND entry_type = 'BILL' \
             AND currency <> ? AND entry_date >= ? AND entry_date <= ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(currency.clone()),
                LibsqlValue::Text(first.to_string()),
                LibsqlValue::Text(last.to_string()),
            ],
        )
        .await
        && let Some(r) = pur_other.next().await?
    {
        other_currency_count += r.get_value(0)?.as_integer().copied().unwrap_or(0);
    }

    let mut scan_rows = conn
        .query(
            "SELECT e.id, e.client_id, e.entry_type, e.direction, e.amount_minor, e.currency, e.entry_date, \
             e.items_json, e.tax_minor, e.meta_json \
             FROM account_entries e \
             WHERE e.org_id = ? AND e.entry_type IN ('SALE', 'RETURN') AND e.status = 'active' AND e.currency = ? \
             AND e.entry_date >= ? AND e.entry_date <= ? AND (e.tax_minor <> 0 OR e.meta_json LIKE '%\"tax\"%')",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(currency.clone()),
                LibsqlValue::Text(first.to_string()),
                LibsqlValue::Text(last.to_string()),
            ],
        )
        .await?;

    let mut by_rate: BTreeMap<String, TaxSlot> = BTreeMap::new();
    let mut by_month: BTreeMap<String, TaxSlot> = BTreeMap::new();
    let mut totals = TaxSlot::default();
    let mut sales_count = 0_i64;
    let mut returns_count = 0_i64;

    let mut std_out_base_minor = 0_i64;
    let mut std_out_vat_minor = 0_i64;
    let mut zero_rated_base_minor = 0_i64;
    let mut exempt_base_minor = 0_i64;
    let mut reverse_charge_base_minor = 0_i64;
    let mut input_base_minor = 0_i64;
    let mut input_vat_minor = 0_i64;
    let mut b2b_invoices_count = 0_i64;
    let mut b2b_credit_notes_count = 0_i64;
    let mut input_purchases_count = 0_i64;

    while let Some(r) = scan_rows.next().await? {
        let row_json = crate::db::row::row_to_json(&r)?;
        let entry_type = row_json
            .get("entry_type")
            .and_then(|s| s.as_str())
            .unwrap_or("");
        let is_sale = entry_type == "SALE";
        if is_sale {
            sales_count += 1;
        } else {
            returns_count += 1;
        }

        let entry_date = row_json
            .get("entry_date")
            .and_then(|s| s.as_str())
            .unwrap_or("");
        let month = if entry_date.len() >= 7 {
            &entry_date[..7]
        } else {
            entry_date
        };
        let month_slot = by_month.entry(month.to_string()).or_default();

        let tax_meta = row_json.get("meta_json").and_then(|m| m.get("tax"));
        let tax_breakdown = tax_meta
            .and_then(|t| t.get("breakdown"))
            .and_then(|b| b.as_array())
            .cloned()
            .or_else(|| {
                let inclusive = tax_meta
                    .and_then(|t| t.get("inclusive"))
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let lines = row_json
                    .get("items_json")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let taxed_lines: Vec<JsonValue> = lines
                    .into_iter()
                    .filter(|l| l.get("taxMinor").is_some() || l.get("tax_minor").is_some())
                    .collect();
                if !taxed_lines.is_empty() {
                    let mut groups: BTreeMap<i64, (i64, i64)> = BTreeMap::new();
                    for l in taxed_lines {
                        let l_amt = l
                            .get("amountMinor")
                            .or_else(|| l.get("amount_minor"))
                            .and_then(|v| v.as_i64())
                            .unwrap_or(0);
                        let l_taxable = l
                            .get("taxableMinor")
                            .or_else(|| l.get("taxable_minor"))
                            .and_then(|v| v.as_i64())
                            .unwrap_or(l_amt);
                        let l_tax = l
                            .get("taxMinor")
                            .or_else(|| l.get("tax_minor"))
                            .and_then(|v| v.as_i64())
                            .unwrap_or(0);
                        let l_rate = l
                            .get("taxRate")
                            .or_else(|| l.get("tax_rate"))
                            .and_then(|v| v.as_f64())
                            .unwrap_or(0.0);
                        let r_key = (l_rate * 1000.0).round() as i64;
                        let slot = groups.entry(r_key).or_insert((0, 0));
                        slot.0 += if inclusive {
                            l_taxable - l_tax
                        } else {
                            l_taxable
                        };
                        slot.1 += l_tax;
                    }
                    Some(
                        groups
                            .into_iter()
                            .map(|(r_key, (taxable, tax_amt))| {
                                serde_json::json!({
                                    "rate": (r_key as f64) / 1000.0,
                                    "taxable_minor": taxable,
                                    "tax_minor": tax_amt,
                                })
                            })
                            .collect(),
                    )
                } else if let Some(rate) = tax_meta
                    .and_then(|t| t.get("rate"))
                    .and_then(|v| v.as_f64())
                {
                    let amount = row_json
                        .get("amount_minor")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0);
                    let tax = row_json
                        .get("tax_minor")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0);
                    Some(vec![serde_json::json!({
                        "rate": rate,
                        "taxable_minor": amount - tax,
                        "tax_minor": tax,
                    })])
                } else {
                    None
                }
            });

        if let Some(parts) = tax_breakdown {
            for part in parts {
                let rate_f = part.get("rate").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let rate_key = format!("{:.2}", rate_f);
                let taxable = part
                    .get("taxable_minor")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                let tax = part.get("tax_minor").and_then(|v| v.as_i64()).unwrap_or(0);

                let rate_slot = by_rate.entry(rate_key).or_default();

                if is_sale {
                    rate_slot.sales_taxable += taxable;
                    rate_slot.sales_tax += tax;
                    month_slot.sales_taxable += taxable;
                    month_slot.sales_tax += tax;
                    totals.sales_taxable += taxable;
                    totals.sales_tax += tax;
                    if rate_f > 0.0 || tax > 0 {
                        std_out_base_minor += taxable;
                        std_out_vat_minor += tax;
                    } else {
                        zero_rated_base_minor += taxable;
                    }
                } else {
                    rate_slot.returns_taxable += taxable;
                    rate_slot.returns_tax += tax;
                    month_slot.returns_taxable += taxable;
                    month_slot.returns_tax += tax;
                    totals.returns_taxable += taxable;
                    totals.returns_tax += tax;
                    if rate_f > 0.0 || tax > 0 {
                        std_out_base_minor -= taxable;
                        std_out_vat_minor -= tax;
                    } else {
                        zero_rated_base_minor -= taxable;
                    }
                }
            }
        } else {
            let amount = row_json
                .get("amount_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let tax = row_json
                .get("tax_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let taxable = amount - tax;

            if is_sale {
                month_slot.sales_taxable += taxable;
                month_slot.sales_tax += tax;
                totals.sales_taxable += taxable;
                totals.sales_tax += tax;
                if tax > 0 {
                    std_out_base_minor += taxable;
                    std_out_vat_minor += tax;
                } else {
                    zero_rated_base_minor += taxable;
                }
            } else {
                month_slot.returns_taxable += taxable;
                month_slot.returns_tax += tax;
                totals.returns_taxable += taxable;
                totals.returns_tax += tax;
                if tax > 0 {
                    std_out_base_minor -= taxable;
                    std_out_vat_minor -= tax;
                } else {
                    zero_rated_base_minor -= taxable;
                }
            }
        }
    }

    // Include B2B Invoices & Credit Notes in Output VAT and VAT 201 buckets
    if let Ok(mut b2b_rows) = conn
        .query(
            "SELECT kind, COALESCE(substr(issue_date, 1, 10), substr(created_at, 1, 10)) AS doc_date, \
             subtotal_minor, discount_amount_minor, tax_percent, tax_amount_minor, tax_summary_json \
             FROM documents \
             WHERE org_id = ? AND kind IN ('invoice', 'credit_note') \
             AND status NOT IN ('draft', 'open', 'pending_approval', 'void') \
             AND COALESCE(NULLIF(currency, ''), ?) = ? \
             AND COALESCE(substr(issue_date, 1, 10), substr(created_at, 1, 10)) >= ? \
             AND COALESCE(substr(issue_date, 1, 10), substr(created_at, 1, 10)) <= ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(currency.clone()),
                LibsqlValue::Text(currency.clone()),
                LibsqlValue::Text(first.to_string()),
                LibsqlValue::Text(last.to_string()),
            ],
        )
        .await
    {
        while let Some(r) = b2b_rows.next().await? {
            let row_json = crate::db::row::row_to_json(&r)?;
            let kind = row_json.get("kind").and_then(|v| v.as_str()).unwrap_or("invoice");
            let is_inv = kind == "invoice";
            if is_inv {
                b2b_invoices_count += 1;
                sales_count += 1;
            } else {
                b2b_credit_notes_count += 1;
                returns_count += 1;
            }
            let doc_date = row_json.get("doc_date").and_then(|v| v.as_str()).unwrap_or("");
            let month = if doc_date.len() >= 7 { &doc_date[..7] } else { doc_date };
            let month_slot = by_month.entry(month.to_string()).or_default();

            let parsed_summary = row_json
                .get("tax_summary_json")
                .and_then(|v| match v {
                    JsonValue::String(s) => serde_json::from_str::<JsonValue>(s).ok(),
                    JsonValue::Object(_) => Some(v.clone()),
                    _ => None,
                });
            let categories = parsed_summary
                .as_ref()
                .and_then(|s| s.get("categories"))
                .and_then(|c| c.as_array())
                .cloned()
                .filter(|a| !a.is_empty());

            let sign = if is_inv { 1_i64 } else { -1_i64 };
            let buckets = categories.unwrap_or_else(|| {
                let net_m = row_json.get("subtotal_minor").and_then(|v| v.as_i64()).unwrap_or(0)
                    - row_json.get("discount_amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
                let tax_m = row_json.get("tax_amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
                let rate = row_json.get("tax_percent").and_then(|v| v.as_f64()).unwrap_or(0.0);
                if net_m == 0 && tax_m == 0 {
                    vec![]
                } else {
                    vec![json!({
                        "category": "standard",
                        "rate": rate,
                        "taxable_minor": net_m,
                        "tax_minor": tax_m,
                    })]
                }
            });

            for cat_obj in buckets {
                let cat = cat_obj
                    .get("category")
                    .and_then(|v| v.as_str())
                    .unwrap_or("standard");
                let rate_f = cat_obj.get("rate").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let taxable = cat_obj.get("taxable_minor").and_then(|v| v.as_i64()).unwrap_or(0);
                let tax = cat_obj.get("tax_minor").and_then(|v| v.as_i64()).unwrap_or(0);
                let rate_key = format!("{:.2}", rate_f);
                let rate_slot = by_rate.entry(rate_key).or_default();

                if is_inv {
                    rate_slot.sales_taxable += taxable;
                    rate_slot.sales_tax += tax;
                    month_slot.sales_taxable += taxable;
                    month_slot.sales_tax += tax;
                    totals.sales_taxable += taxable;
                    totals.sales_tax += tax;
                } else {
                    rate_slot.returns_taxable += taxable;
                    rate_slot.returns_tax += tax;
                    month_slot.returns_taxable += taxable;
                    month_slot.returns_tax += tax;
                    totals.returns_taxable += taxable;
                    totals.returns_tax += tax;
                }

                match cat {
                    "zero_rated" => zero_rated_base_minor += sign * taxable,
                    "exempt" => exempt_base_minor += sign * taxable,
                    "reverse_charge" => reverse_charge_base_minor += sign * taxable,
                    _ => {
                        if rate_f > 0.0 || tax > 0 {
                            std_out_base_minor += sign * taxable;
                            std_out_vat_minor += sign * tax;
                        } else {
                            zero_rated_base_minor += sign * taxable;
                        }
                    }
                }
            }
        }
    }

    // Include Supplier Input Purchases for Recoverable Input VAT
    if let Ok(mut pur_rows) = conn
        .query(
            "SELECT amount_minor, COALESCE(tax_minor, 0) AS tax_minor \
             FROM purchase_entries WHERE org_id = ? AND entry_type = 'BILL' \
             AND currency = ? AND entry_date >= ? AND entry_date <= ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(currency.clone()),
                LibsqlValue::Text(first.to_string()),
                LibsqlValue::Text(last.to_string()),
            ],
        )
        .await
    {
        while let Some(r) = pur_rows.next().await? {
            input_purchases_count += 1;
            let amt = r.get_value(0)?.as_integer().copied().unwrap_or(0);
            let tx = r.get_value(1)?.as_integer().copied().unwrap_or(0);
            input_base_minor += (amt - tx).max(0);
            input_vat_minor += tx;
        }
    }

    let mut by_rate_arr = Vec::new();
    for (rate_str, slot) in by_rate {
        let rate_val: f64 = rate_str.parse().unwrap_or(0.0);
        let mut obj = slot.to_json();
        obj.as_object_mut()
            .unwrap()
            .insert("rate".to_string(), json!(rate_val));
        by_rate_arr.push(obj);
    }

    let mut by_month_arr = Vec::new();
    for (month_str, slot) in by_month {
        let mut obj = slot.to_json();
        obj.as_object_mut()
            .unwrap()
            .insert("month".to_string(), json!(month_str));
        by_month_arr.push(obj);
    }

    let net_output_vat_minor = std_out_vat_minor;
    let net_vat_payable_minor = net_output_vat_minor - input_vat_minor;
    let vat_201 = if is_uae {
        json!({
            "standard_rated_supplies_minor": std_out_base_minor,
            "standard_rated_vat_minor": std_out_vat_minor,
            "zero_rated_supplies_minor": zero_rated_base_minor,
            "exempt_supplies_minor": exempt_base_minor,
            "reverse_charge_supplies_minor": reverse_charge_base_minor,
            "total_output_vat_minor": net_output_vat_minor,
            "recoverable_input_base_minor": input_base_minor,
            "recoverable_input_vat_minor": input_vat_minor,
            "net_vat_payable_minor": net_vat_payable_minor,
        })
    } else {
        JsonValue::Null
    };

    Ok(json!({
        "currency": currency,
        "as_of": today,
        "date_from": first,
        "date_to": last,
        "other_currency_count": other_currency_count,
        "tax_regime": tax_regime,
        "tax": {
            "enabled": tax_enabled,
            "label": tax_label,
            "registration_number": reg_number,
            "prices_include_tax": prices_include_tax,
            "default_rate": default_rate
        },
        "sales_count": sales_count,
        "returns_count": returns_count,
        "b2b_invoices_count": b2b_invoices_count,
        "b2b_credit_notes_count": b2b_credit_notes_count,
        "input_purchases_count": input_purchases_count,
        "vat_201": vat_201,
        "totals": totals.to_json(),
        "by_rate": by_rate_arr,
        "by_month": by_month_arr
    }))
}

// ------------------------------------------------------------------------ CSV Exports

pub fn aging_csv(result: &JsonValue) -> Vec<u8> {
    let cur = result.get("currency").and_then(|s| s.as_str());
    let header = [
        "Customer",
        "Phone",
        "Not yet due",
        "1-30 days",
        "31-60 days",
        "61-90 days",
        "Over 90 days",
        "Total owed",
        "Days late (oldest)",
    ];

    let mut rows = Vec::new();
    if let Some(data) = result.get("data").and_then(|v| v.as_array()) {
        for r in data {
            let name = r.get("name").and_then(|s| s.as_str()).unwrap_or("");
            let phone = r.get("phone").and_then(|s| s.as_str()).unwrap_or("");
            let b_obj = r.get("buckets").and_then(|v| v.as_object());

            let mut row = vec![sanitize_cell(name, false), sanitize_cell(phone, false)];

            for b in BUCKETS {
                let val = b_obj
                    .and_then(|o| o.get(b))
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                row.push(sanitize_cell(&minor_to_decimal(val, cur), true));
            }

            let tot = r.get("total_minor").and_then(|v| v.as_i64()).unwrap_or(0);
            row.push(sanitize_cell(&minor_to_decimal(tot, cur), true));

            let oldest = r
                .get("oldest_days_past_due")
                .and_then(|v| v.as_i64())
                .map(|v| v.to_string())
                .unwrap_or_default();
            row.push(sanitize_cell(&oldest, true));

            rows.push(row);
        }
    }

    if let Some(t) = result.get("totals").and_then(|v| v.as_object()) {
        let mut tot_row = vec![sanitize_cell("Total", false), String::new()];
        for b in BUCKETS {
            let val = t.get(b).and_then(|v| v.as_i64()).unwrap_or(0);
            tot_row.push(sanitize_cell(&minor_to_decimal(val, cur), true));
        }
        let tot = t.get("total_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        tot_row.push(sanitize_cell(&minor_to_decimal(tot, cur), true));
        tot_row.push(String::new());
        rows.push(tot_row);
    }

    build_csv(&header, &rows)
}

pub async fn profit_margin(
    conn: &Connection,
    org_id: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
    limit: Option<usize>,
    offset: usize,
) -> Result<JsonValue, AppError> {
    let mut res = sales_by(
        conn, org_id, "item", date_from, date_to, limit, offset, true,
    )
    .await?;
    if let JsonValue::Object(ref mut map) = res
        && let Some(JsonValue::Object(totals)) = map.get_mut("totals")
    {
        let profit = totals
            .get("margin_minor")
            .cloned()
            .unwrap_or(JsonValue::Null);
        totals.insert("profit_minor".to_string(), profit);
    }
    Ok(res)
}

pub fn sales_by_csv(result: &JsonValue, see_cost: bool) -> Vec<u8> {
    let cur = result.get("currency").and_then(|s| s.as_str());
    let grp = result
        .get("group_by")
        .and_then(|s| s.as_str())
        .unwrap_or("item");
    let is_item = grp == "item";

    let label_header = match grp {
        "item" => "Item",
        "customer" => "Customer",
        "category" => "Category",
        "day" => "Day",
        _ => "Paid by",
    };

    let mut header = vec![label_header, "Sales"];
    if is_item {
        header.push("Quantity");
    }
    header.push("Amount before tax");
    header.push("Tax");
    header.push("Total");
    if see_cost {
        header.push("Cost");
        header.push("Margin");
    }
    header.push("Share %");

    let mut rows = Vec::new();
    let format_line = |r: &JsonValue| -> Vec<String> {
        let mut line = Vec::new();
        line.push(sanitize_cell(
            r.get("label").and_then(|s| s.as_str()).unwrap_or(""),
            false,
        ));
        line.push(sanitize_cell(
            &r.get("count")
                .and_then(|v| v.as_i64())
                .unwrap_or(0)
                .to_string(),
            true,
        ));

        if is_item {
            let qty = r
                .get("quantity")
                .and_then(|v| v.as_f64())
                .map(|f| format!("{:.2}", f))
                .unwrap_or_default();
            line.push(sanitize_cell(&qty, true));
        }

        let rev = r.get("revenue_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let tax = r.get("tax_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let tot = r.get("total_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        line.push(sanitize_cell(&minor_to_decimal(rev, cur), true));
        line.push(sanitize_cell(&minor_to_decimal(tax, cur), true));
        line.push(sanitize_cell(&minor_to_decimal(tot, cur), true));

        if see_cost {
            let cost = r
                .get("cost_minor")
                .and_then(|v| v.as_i64())
                .map(|c| minor_to_decimal(c, cur))
                .unwrap_or_default();
            let margin = r
                .get("margin_minor")
                .and_then(|v| v.as_i64())
                .map(|m| minor_to_decimal(m, cur))
                .unwrap_or_default();
            line.push(sanitize_cell(&cost, true));
            line.push(sanitize_cell(&margin, true));
        }

        let share = r
            .get("share_percent")
            .and_then(|v| v.as_f64())
            .map(|f| format!("{:.1}", f))
            .unwrap_or_default();
        line.push(sanitize_cell(&share, true));
        line
    };

    if let Some(data) = result.get("data").and_then(|v| v.as_array()) {
        for r in data {
            rows.push(format_line(r));
        }
    }
    if let Some(tot) = result.get("totals") {
        rows.push(format_line(tot));
    }

    build_csv(&header, &rows)
}

pub fn stock_valuation_csv(result: &JsonValue, see_cost: bool) -> Vec<u8> {
    let cur = result.get("currency").and_then(|s| s.as_str());
    let grp = result
        .get("group_by")
        .and_then(|s| s.as_str())
        .unwrap_or("item");

    let header = if grp == "item" {
        let mut h = vec!["Item", "SKU", "Category", "Unit", "Archived", "On hand"];
        if see_cost {
            h.push("Unit cost");
            h.push("Value");
        }
        h
    } else {
        let mut h = vec!["Category", "Items"];
        if see_cost {
            h.push("Value");
        }
        h
    };

    let mut rows = Vec::new();
    if let Some(data) = result.get("data").and_then(|v| v.as_array()) {
        for r in data {
            let mut line = Vec::new();
            if grp == "item" {
                line.push(sanitize_cell(
                    r.get("name").and_then(|s| s.as_str()).unwrap_or(""),
                    false,
                ));
                line.push(sanitize_cell(
                    r.get("sku").and_then(|s| s.as_str()).unwrap_or(""),
                    false,
                ));
                line.push(sanitize_cell(
                    r.get("category").and_then(|s| s.as_str()).unwrap_or(""),
                    false,
                ));
                line.push(sanitize_cell(
                    r.get("unit").and_then(|s| s.as_str()).unwrap_or(""),
                    false,
                ));
                line.push(sanitize_cell(
                    if r.get("archived").and_then(|b| b.as_bool()).unwrap_or(false) {
                        "Yes"
                    } else {
                        "No"
                    },
                    false,
                ));

                let on_hand = r.get("on_hand_milli").and_then(|v| v.as_i64()).unwrap_or(0);
                line.push(sanitize_cell(&milli_to_decimal(on_hand), true));

                if see_cost {
                    let cost = r
                        .get("unit_cost_minor")
                        .and_then(|v| v.as_i64())
                        .map(|c| minor_to_decimal(c, cur))
                        .unwrap_or_default();
                    let val = r
                        .get("value_minor")
                        .and_then(|v| v.as_i64())
                        .map(|c| minor_to_decimal(c, cur))
                        .unwrap_or_default();
                    line.push(sanitize_cell(&cost, true));
                    line.push(sanitize_cell(&val, true));
                }
            } else {
                line.push(sanitize_cell(
                    r.get("label").and_then(|s| s.as_str()).unwrap_or(""),
                    false,
                ));
                line.push(sanitize_cell(
                    &r.get("item_count")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0)
                        .to_string(),
                    true,
                ));
                if see_cost {
                    let val = r
                        .get("value_minor")
                        .and_then(|v| v.as_i64())
                        .map(|c| minor_to_decimal(c, cur))
                        .unwrap_or_default();
                    line.push(sanitize_cell(&val, true));
                }
            }
            rows.push(line);
        }
    }

    if see_cost {
        if let Some(tot) = result.get("totals").and_then(|v| v.as_object()) {
            let val = tot
                .get("stock_value_minor")
                .and_then(|v| v.as_i64())
                .map(|c| minor_to_decimal(c, cur))
                .unwrap_or_default();
            let mut tot_line = vec![sanitize_cell("Total", false)];
            while tot_line.len() < header.len() - 1 {
                tot_line.push(String::new());
            }
            tot_line.push(sanitize_cell(&val, true));
            rows.push(tot_line);
        }
    }

    build_csv(&header, &rows)
}

pub fn tax_summary_csv(result: &JsonValue) -> Vec<u8> {
    let cur = result.get("currency").and_then(|s| s.as_str());
    let header = [
        "Section",
        "Rate or month",
        "Sales before tax",
        "Tax charged",
        "Returns before tax",
        "Tax credited",
        "Net before tax",
        "Tax net",
    ];

    let mut rows = Vec::new();
    let format_line = |section: &str, key: &str, slot: &JsonValue| -> Vec<String> {
        let s_taxable = slot
            .get("sales_taxable_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let s_tax = slot
            .get("sales_tax_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let r_taxable = slot
            .get("returns_taxable_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let r_tax = slot
            .get("returns_tax_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let n_taxable = slot
            .get("net_taxable_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let n_tax = slot
            .get("net_tax_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);

        vec![
            sanitize_cell(section, false),
            sanitize_cell(key, false),
            sanitize_cell(&minor_to_decimal(s_taxable, cur), true),
            sanitize_cell(&minor_to_decimal(s_tax, cur), true),
            sanitize_cell(&minor_to_decimal(r_taxable, cur), true),
            sanitize_cell(&minor_to_decimal(r_tax, cur), true),
            sanitize_cell(&minor_to_decimal(n_taxable, cur), true),
            sanitize_cell(&minor_to_decimal(n_tax, cur), true),
        ]
    };

    if let Some(by_rate) = result.get("by_rate").and_then(|v| v.as_array()) {
        for r in by_rate {
            let rate = r
                .get("rate")
                .and_then(|v| v.as_f64())
                .map(|f| format!("{:.2}", f))
                .unwrap_or_default();
            rows.push(format_line("By rate", &rate, r));
        }
    }

    if let Some(by_month) = result.get("by_month").and_then(|v| v.as_array()) {
        for m in by_month {
            let month = m.get("month").and_then(|s| s.as_str()).unwrap_or("");
            rows.push(format_line("By month", month, m));
        }
    }

    if let Some(tot) = result.get("totals") {
        rows.push(format_line("Total", "", tot));
    }

    build_csv(&header, &rows)
}
