use chrono::{NaiveDate, Utc};
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::db::{emit_event, retail_stock, row_to_json};
use crate::error::AppError;

pub const MAX_MINOR: i64 = 10_000_000_000_000;
pub const MAX_DAYS: i64 = 3650;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AccountSaleLine {
    pub description: String,
    pub quantity: f64,
    pub unit_price_minor: i64,
    #[serde(default)]
    pub item_id: Option<i64>,
    #[serde(default)]
    pub tax_rate: Option<f64>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AccountSalePayload {
    pub entry_date: String,
    #[serde(default)]
    pub lines: Option<Vec<AccountSaleLine>>,
    #[serde(default)]
    pub amount_minor: Option<i64>,
    #[serde(default)]
    pub tax_rate: Option<f64>,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub reference_no: Option<String>,
    #[serde(default)]
    pub paid_now_minor: Option<i64>,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub override_credit_limit: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AccountPaymentPayload {
    pub entry_date: String,
    pub amount_minor: i64,
    pub method: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub reference_no: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AccountReturnPayload {
    pub entry_date: String,
    #[serde(default)]
    pub lines: Option<Vec<AccountSaleLine>>,
    #[serde(default)]
    pub amount_minor: Option<i64>,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub refund_now: bool,
    #[serde(default)]
    pub refund_method: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AccountOpeningPayload {
    pub entry_date: String,
    pub amount_minor: i64,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AccountAdjustmentPayload {
    pub entry_date: String,
    pub direction: String, // DEBIT or CREDIT
    pub amount_minor: i64,
    pub note: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AccountRefundPayload {
    pub entry_date: String,
    pub amount_minor: i64,
    pub method: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub related_entry_id: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AccountVoidPayload {
    pub reason: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct CreditTermsPayload {
    pub credit_days: Option<Option<i64>>,
    pub credit_limit_minor: Option<Option<i64>>,
}

pub fn check_date(d: &str) -> Result<String, AppError> {
    let trimmed = d.trim();
    if NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").is_err() {
        return Err(AppError::UnprocessableEntity(
            "must be a date in YYYY-MM-DD format".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

pub fn add_days(day_str: &str, days: i64) -> String {
    if let Ok(d) = NaiveDate::parse_from_str(day_str, "%Y-%m-%d") {
        (d + chrono::Duration::days(days))
            .format("%Y-%m-%d")
            .to_string()
    } else {
        day_str.to_string()
    }
}

pub fn days_between(later: &str, earlier: &str) -> i64 {
    if let (Ok(l), Ok(e)) = (
        NaiveDate::parse_from_str(later, "%Y-%m-%d"),
        NaiveDate::parse_from_str(earlier, "%Y-%m-%d"),
    ) {
        (l - e).num_days()
    } else {
        0
    }
}

pub fn parse_lines(raw: &Value) -> Vec<Value> {
    let items_str = match raw {
        Value::String(s) => s.as_str(),
        _ => return Vec::new(),
    };
    if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(items_str) {
        let mut out = Vec::new();
        for item in arr {
            if let Value::Object(obj) = item {
                let desc = obj
                    .get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let qty = obj.get("quantity").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let unit_price = obj
                    .get("unitPriceMinor")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                let amt = obj.get("amountMinor").and_then(|v| v.as_i64()).unwrap_or(0);
                let item_id = obj.get("itemId").and_then(|v| v.as_i64());

                let mut line = json!({
                    "description": desc,
                    "quantity": qty,
                    "unit_price_minor": unit_price,
                    "amount_minor": amt,
                    "item_id": item_id,
                });
                if let Some(tm) = obj.get("taxMinor").and_then(|v| v.as_i64()) {
                    let tr = obj.get("taxRate").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    line["tax_minor"] = json!(tm);
                    line["tax_rate"] = json!(tr);
                }
                out.push(line);
            }
        }
        out
    } else {
        Vec::new()
    }
}

pub fn row_to_entry(row: &Value) -> Value {
    let id = row.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
    let client_id = row.get("client_id").and_then(|v| v.as_i64()).unwrap_or(0);
    let entry_type = row.get("entry_type").and_then(|v| v.as_str()).unwrap_or("");
    let direction = row.get("direction").and_then(|v| v.as_str()).unwrap_or("");
    let amount_minor = row
        .get("amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let currency = row.get("currency").and_then(|v| v.as_str()).unwrap_or("");
    let entry_date = row.get("entry_date").and_then(|v| v.as_str()).unwrap_or("");
    let entry_day = &entry_date[..entry_date.len().min(10)];
    let due_date = row.get("due_date").and_then(|v| v.as_str());
    let reference_no = row
        .get("reference_no")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let method = row.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let note = row.get("note").and_then(|v| v.as_str()).unwrap_or("");
    let related_entry_id = row.get("related_entry_id").and_then(|v| v.as_i64());
    let status = row
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("active");
    let void_reason = row
        .get("void_reason")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let voided_at = row.get("voided_at").and_then(|v| v.as_str());
    let created_at = row.get("created_at").and_then(|v| v.as_str());
    let created_by_user_id = row.get("created_by_user_id").and_then(|v| v.as_i64());
    let lines = parse_lines(row.get("items_json").unwrap_or(&Value::Null));

    let tax_minor = row.get("tax_minor").and_then(|v| v.as_i64()).unwrap_or(0);
    let meta_json_str = row
        .get("meta_json")
        .and_then(|v| v.as_str())
        .unwrap_or("{}");
    let meta: Value = serde_json::from_str(meta_json_str).unwrap_or(json!({}));
    let tax_meta = meta.get("tax");

    let mut entry = json!({
        "id": id,
        "client_id": client_id,
        "entry_type": entry_type,
        "direction": direction,
        "amount_minor": amount_minor,
        "currency": currency,
        "entry_date": entry_day,
        "due_date": due_date,
        "reference_no": reference_no,
        "method": method,
        "note": note,
        "lines": lines,
        "related_entry_id": related_entry_id,
        "status": status,
        "void_reason": void_reason,
        "voided_at": voided_at,
        "created_at": created_at,
        "created_by_user_id": created_by_user_id,
    });

    if tax_meta.is_some() || tax_minor > 0 {
        let inclusive = tax_meta
            .and_then(|t| t.get("inclusive"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let rate = tax_meta
            .and_then(|t| t.get("rate"))
            .and_then(|v| v.as_f64());
        let subtotal = amount_minor - tax_minor;

        let mut breakdown = Vec::new();
        let mut groups: std::collections::BTreeMap<i64, (i64, i64)> =
            std::collections::BTreeMap::new();
        let taxed_lines: Vec<&Value> = entry["lines"]
            .as_array()
            .map(|a| a.iter().filter(|l| l.get("tax_minor").is_some()).collect())
            .unwrap_or_default();
        if !taxed_lines.is_empty() {
            for l in taxed_lines {
                let l_amt = l.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
                let l_tax = l.get("tax_minor").and_then(|v| v.as_i64()).unwrap_or(0);
                let l_rate = (l.get("tax_rate").and_then(|v| v.as_f64()).unwrap_or(0.0) * 1000.0)
                    .round() as i64;
                let slot = groups.entry(l_rate).or_insert((0, 0));
                slot.0 += if inclusive { l_amt - l_tax } else { l_amt };
                slot.1 += l_tax;
            }
        } else if let Some(r) = rate {
            let r_key = (r * 1000.0).round() as i64;
            groups.insert(r_key, (amount_minor - tax_minor, tax_minor));
        }

        for (r_key, (taxable, tax_amt)) in groups {
            breakdown.push(json!({
                "rate": (r_key as f64) / 1000.0,
                "taxable_minor": taxable,
                "tax_minor": tax_amt,
            }));
        }

        entry["tax_minor"] = json!(tax_minor);
        entry["subtotal_minor"] = json!(subtotal);
        entry["tax_rate"] = json!(rate);
        entry["prices_include_tax"] = json!(inclusive);
        entry["tax_breakdown"] = json!(breakdown);

        if let Some(arr) = entry.get_mut("lines").and_then(|v| v.as_array_mut()) {
            for l in arr {
                if let Some(tm) = l.get("tax_minor").and_then(|v| v.as_i64()) {
                    let l_amt = l.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
                    l["total_minor"] = json!(l_amt + if inclusive { 0 } else { tm });
                }
            }
        }
    }

    entry
}

pub struct StatementResult {
    pub entries: Vec<Value>,
    pub currencies: Map<String, Value>,
}

pub fn compute_statement(raw_entries: &[Value], today: &str) -> StatementResult {
    let mut ordered: Vec<Value> = raw_entries.to_vec();
    ordered.sort_by(|a, b| {
        let da = a.get("entry_date").and_then(|v| v.as_str()).unwrap_or("");
        let db = b.get("entry_date").and_then(|v| v.as_str()).unwrap_or("");
        let ia = a.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let ib = b.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        da.cmp(db).then_with(|| ia.cmp(&ib))
    });

    let mut groups: std::collections::HashMap<String, Vec<Value>> =
        std::collections::HashMap::new();
    for e in &ordered {
        let c = e
            .get("currency")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        groups.entry(c).or_default().push(e.clone());
    }

    let mut derived_map: std::collections::HashMap<i64, Value> = std::collections::HashMap::new();
    let mut currencies_map = Map::new();

    for (currency, group) in groups {
        let (outs, totals) = settle_currency_group(&group, today);
        currencies_map.insert(currency, totals);
        for out in outs {
            let id = out.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
            derived_map.insert(id, out);
        }
    }

    let entries_out: Vec<Value> = ordered
        .iter()
        .map(|e| {
            let id = e.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
            derived_map.get(&id).cloned().unwrap_or_else(|| e.clone())
        })
        .collect();

    StatementResult {
        entries: entries_out,
        currencies: currencies_map,
    }
}

fn settle_currency_group(group: &[Value], today: &str) -> (Vec<Value>, Value) {
    let mut direct_by_credit: std::collections::HashMap<i64, Vec<(i64, i64)>> =
        std::collections::HashMap::new();
    let mut direct_by_debit: std::collections::HashMap<i64, i64> = std::collections::HashMap::new();

    let mut capacity: std::collections::HashMap<String, std::collections::HashMap<i64, i64>> =
        std::collections::HashMap::new();
    for e in group {
        let st = e.get("status").and_then(|v| v.as_str()).unwrap_or("active");
        if st != "active" {
            continue;
        }
        let etype = e.get("entry_type").and_then(|v| v.as_str()).unwrap_or("");
        let id = e.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let amt = e.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        if etype == "SALE" {
            capacity
                .entry("PAYMENT".to_string())
                .or_default()
                .insert(id, amt);
        } else if etype == "RETURN" {
            capacity
                .entry("REFUND".to_string())
                .or_default()
                .insert(id, amt);
        }
    }

    let mut used: std::collections::HashMap<(String, i64), i64> = std::collections::HashMap::new();
    for e in group {
        let st = e.get("status").and_then(|v| v.as_str()).unwrap_or("active");
        if st != "active" {
            continue;
        }
        let etype = e.get("entry_type").and_then(|v| v.as_str()).unwrap_or("");
        let rel_id = e.get("related_entry_id").and_then(|v| v.as_i64());
        if let Some(target) = rel_id
            && let Some(cap_map) = capacity.get(etype)
            && let Some(&max_cap) = cap_map.get(&target)
        {
            let entry_id = e.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
            let amt = e.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
            let already = *used.get(&(etype.to_string(), target)).unwrap_or(&0);
            let applied = amt.min(max_cap - already);
            if applied > 0 {
                used.insert((etype.to_string(), target), already + applied);
                if etype == "PAYMENT" {
                    direct_by_credit
                        .entry(entry_id)
                        .or_default()
                        .push((target, applied));
                    *direct_by_debit.entry(target).or_insert(0) += applied;
                } else {
                    direct_by_credit
                        .entry(target)
                        .or_default()
                        .push((entry_id, applied));
                    *direct_by_debit.entry(entry_id).or_insert(0) += applied;
                }
            }
        }
    }

    let mut outs = Vec::new();
    struct DebitInterval {
        entry_idx: usize,
        id: i64,
        start: i64,
        end: i64,
        direct: i64,
    }
    struct CreditInterval {
        entry_idx: usize,
        id: i64,
        start: i64,
        end: i64,
    }

    let mut debits: Vec<DebitInterval> = Vec::new();
    let mut credits: Vec<CreditInterval> = Vec::new();

    let mut pool_owed = 0i64;
    let mut pool_received = 0i64;
    let mut owed = 0i64;
    let mut received = 0i64;
    let mut running = 0i64;

    let mut total_sales_minor = 0i64;
    let mut total_received_minor = 0i64;
    let mut total_returns_minor = 0i64;
    let mut total_refunds_minor = 0i64;
    let mut total_opening_minor = 0i64;
    let mut last_payment_date: Option<String> = None;
    let mut last_entry_date: Option<String> = None;

    for (idx, entry) in group.iter().enumerate() {
        let mut out = entry.clone();
        let entry_type = out
            .get("entry_type")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let dir = if entry_type == "ADJUSTMENT" {
            out.get("direction")
                .and_then(|v| v.as_str())
                .unwrap_or("DEBIT")
                .to_uppercase()
        } else {
            match entry_type.as_str() {
                "SALE" | "OPENING" | "REFUND" => "DEBIT".to_string(),
                _ => "CREDIT".to_string(),
            }
        };
        out["direction"] = json!(dir);
        out["settles"] = json!([]);
        out["settled_minor"] = json!(0);
        out["remaining_minor"] = json!(0);
        out["settlement"] = Value::Null;
        out["overdue"] = json!(false);

        let id = out.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let status = out
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("active")
            .to_string();
        let amount = out
            .get("amount_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let entry_date = out
            .get("entry_date")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let lines = out.get("lines").cloned().unwrap_or(json!([]));

        if status != "active" {
            out["running_balance_minor"] = json!(running);
            if let Some(arr) = lines.as_array() {
                let open_lines: Vec<Value> = arr
                    .iter()
                    .map(|l| {
                        let mut cl = l.clone();
                        cl["covered_minor"] = json!(0);
                        cl["coverage"] = json!("open");
                        cl
                    })
                    .collect();
                out["lines"] = json!(open_lines);
            }
            outs.push(out);
            continue;
        }

        if dir == "DEBIT" {
            let direct = *direct_by_debit.get(&id).unwrap_or(&0);
            let d_start = pool_owed;
            let d_end = pool_owed + amount - direct;
            debits.push(DebitInterval {
                entry_idx: idx,
                id,
                start: d_start,
                end: d_end,
                direct,
            });
            pool_owed += amount - direct;
            owed += amount;
            running += amount;
        } else {
            let direct_applied: i64 = direct_by_credit
                .get(&id)
                .map(|v| v.iter().map(|(_, a)| *a).sum())
                .unwrap_or(0);
            let c_start = pool_received;
            let c_end = pool_received + amount - direct_applied;
            credits.push(CreditInterval {
                entry_idx: idx,
                id,
                start: c_start,
                end: c_end,
            });
            pool_received += amount - direct_applied;
            received += amount;
            running -= amount;

            if let Some(arr) = lines.as_array() {
                let cov_lines: Vec<Value> = arr
                    .iter()
                    .map(|l| {
                        let mut cl = l.clone();
                        let amt = cl
                            .get("total_minor")
                            .or_else(|| cl.get("amount_minor"))
                            .and_then(|v| v.as_i64())
                            .unwrap_or(0);
                        cl["covered_minor"] = json!(amt);
                        cl["coverage"] = json!("covered");
                        cl
                    })
                    .collect();
                out["lines"] = json!(cov_lines);
            }
        }

        out["running_balance_minor"] = json!(running);

        match entry_type.as_str() {
            "SALE" => total_sales_minor += amount,
            "PAYMENT" => {
                total_received_minor += amount;
                last_payment_date = Some(entry_date.clone());
            }
            "RETURN" => total_returns_minor += amount,
            "REFUND" => total_refunds_minor += amount,
            "OPENING" => total_opening_minor += amount,
            _ => {}
        }
        last_entry_date = Some(entry_date);
        outs.push(out);
    }

    let mut overdue_minor = 0i64;
    let mut overdue_count = 0i64;
    let mut oldest_overdue_days = 0i64;

    for d in &debits {
        let out = &mut outs[d.entry_idx];
        let amount = out
            .get("amount_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let pool_share = (d.end.min(pool_received) - d.start).max(0);
        let settled = d.direct + pool_share;
        let remaining = amount - settled;
        out["settled_minor"] = json!(settled);
        out["remaining_minor"] = json!(remaining);
        out["settlement"] = json!(if remaining == 0 {
            "settled"
        } else if settled == 0 {
            "open"
        } else {
            "partly_settled"
        });

        let due = out
            .get("due_date")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let is_overdue = remaining > 0 && !due.is_empty() && due.as_str() < today;
        out["overdue"] = json!(is_overdue);

        if is_overdue {
            overdue_minor += remaining;
            overdue_count += 1;
            let diff = days_between(today, &due);
            if diff > oldest_overdue_days {
                oldest_overdue_days = diff;
            }
        }

        // Line coverage
        let mut rem_cov = settled.max(0);
        if let Some(arr) = out.get("lines").and_then(|v| v.as_array()) {
            let mut covered_lines = Vec::new();
            for l in arr {
                let mut cl = l.clone();
                let line_amt = cl
                    .get("total_minor")
                    .or_else(|| cl.get("amount_minor"))
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                let covered = line_amt.min(rem_cov);
                rem_cov -= covered;
                let cov_status = if covered == line_amt {
                    "covered"
                } else if covered == 0 {
                    "open"
                } else {
                    "partial"
                };
                cl["covered_minor"] = json!(covered);
                cl["coverage"] = json!(cov_status);
                covered_lines.push(cl);
            }
            out["lines"] = json!(covered_lines);
        }
    }

    let mut first = 0usize;
    let mut debit_lookup: std::collections::HashMap<i64, (String, String)> =
        std::collections::HashMap::new();
    for d in &debits {
        let e = &outs[d.entry_idx];
        let ref_no = e
            .get("reference_no")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let edate = e
            .get("entry_date")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        debit_lookup.insert(d.id, (ref_no, edate));
    }

    for c in &credits {
        let mut settles_list: Vec<Value> = Vec::new();
        if let Some(directs) = direct_by_credit.get(&c.id) {
            for (direct_debit_id, direct_amount) in directs {
                if let Some((r_no, e_date)) = debit_lookup.get(direct_debit_id) {
                    settles_list.push(json!({
                        "entry_id": direct_debit_id,
                        "reference_no": r_no,
                        "entry_date": e_date,
                        "amount_minor": direct_amount,
                    }));
                }
            }
        }

        while first < debits.len() && debits[first].end <= c.start {
            first += 1;
        }

        let mut k = first;
        while k < debits.len() && debits[k].start < c.end {
            let d = &debits[k];
            let overlap = (c.end.min(d.end) - c.start.max(d.start)).max(0);
            if overlap > 0 {
                if let Some(existing) = settles_list
                    .iter_mut()
                    .find(|s| s["entry_id"] == json!(d.id))
                {
                    let cur = existing["amount_minor"].as_i64().unwrap_or(0);
                    existing["amount_minor"] = json!(cur + overlap);
                } else if let Some((r_no, e_date)) = debit_lookup.get(&d.id) {
                    settles_list.push(json!({
                        "entry_id": d.id,
                        "reference_no": r_no,
                        "entry_date": e_date,
                        "amount_minor": overlap,
                    }));
                }
            }
            k += 1;
        }

        outs[c.entry_idx]["settles"] = json!(settles_list);
    }

    let balance = owed - received;
    let totals = json!({
        "total_sales_minor": total_sales_minor,
        "total_received_minor": total_received_minor,
        "total_returns_minor": total_returns_minor,
        "total_refunds_minor": total_refunds_minor,
        "total_opening_minor": total_opening_minor,
        "total_debit_minor": owed,
        "total_credit_minor": received,
        "balance_minor": balance,
        "balance_due_minor": balance.max(0),
        "credit_balance_minor": (-balance).max(0),
        "settled_total_minor": owed.min(received),
        "overdue_minor": overdue_minor,
        "overdue_count": overdue_count,
        "oldest_overdue_days": oldest_overdue_days,
        "last_payment_date": last_payment_date,
        "last_entry_date": last_entry_date,
    });

    (outs, totals)
}

pub fn entry_view(computed: &Value) -> Value {
    let mut map = Map::new();
    let keys = [
        "id",
        "client_id",
        "entry_type",
        "direction",
        "amount_minor",
        "currency",
        "entry_date",
        "due_date",
        "reference_no",
        "method",
        "note",
        "lines",
        "related_entry_id",
        "status",
        "void_reason",
        "voided_at",
        "created_at",
        "created_by_user_id",
        "running_balance_minor",
        "settled_minor",
        "remaining_minor",
        "settlement",
        "overdue",
        "settles",
    ];
    for &k in &keys {
        if let Some(v) = computed.get(k) {
            map.insert(k.to_string(), v.clone());
        } else {
            map.insert(k.to_string(), Value::Null);
        }
    }

    for &tax_k in &[
        "tax_minor",
        "subtotal_minor",
        "tax_rate",
        "prices_include_tax",
        "tax_breakdown",
    ] {
        if let Some(v) = computed.get(tax_k) {
            map.insert(tax_k.to_string(), v.clone());
        }
    }

    if let Some(lines_val) = map.get_mut("lines")
        && let Some(arr) = lines_val.as_array_mut()
    {
        for l in arr {
            if let Some(q) = l.get("quantity").and_then(|v| v.as_f64()) {
                l["quantity"] = json!(q);
            }
        }
    }

    Value::Object(map)
}

pub async fn org_today(db: &Connection, org_id: i64) -> Result<String, AppError> {
    if let Ok(stmt) = db.prepare("SELECT timezone FROM orgs WHERE id = ?").await
        && let Ok(mut rows) = stmt.query([LibsqlValue::Integer(org_id)]).await
        && let Ok(Some(r)) = rows.next().await
    {
        let _tz = r
            .get::<Option<String>>(0)
            .ok()
            .flatten()
            .unwrap_or_else(|| "UTC".to_string());
    }
    Ok(Utc::now().format("%Y-%m-%d").to_string())
}

pub async fn org_settings(db: &Connection, org_id: i64) -> Result<(String, i64), AppError> {
    let stmt = db
        .prepare("SELECT currency, default_due_days FROM orgs WHERE id = ?")
        .await?;
    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;
    if let Some(r) = rows.next().await? {
        let cur = r
            .get::<Option<String>>(0)?
            .unwrap_or_else(|| "USD".to_string());
        let days = r.get::<Option<i64>>(1)?.unwrap_or(0);
        Ok((cur, days))
    } else {
        Err(AppError::ResourceNotFound)
    }
}

pub async fn client_entries(
    db: &Connection,
    org_id: i64,
    client_id: i64,
) -> Result<Vec<Value>, AppError> {
    let stmt = db.prepare("SELECT * FROM account_entries WHERE org_id = ? AND client_id = ? ORDER BY entry_date, id").await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_entry(&row_to_json(&r)?));
    }
    Ok(out)
}

pub async fn next_reference(
    db: &Connection,
    org_id: i64,
    prefix: &str,
) -> Result<String, AppError> {
    let low = prefix;
    let high = format!(
        "{}{}",
        &prefix[..prefix.len() - 1],
        ((prefix.chars().last().unwrap() as u8) + 1) as char
    );
    let substr_idx = (prefix.len() + 1) as i64;

    let stmt = db.prepare(
        "SELECT MAX(CAST(SUBSTR(reference_no, ?) AS INTEGER)) AS n FROM account_entries WHERE org_id = ? AND reference_no >= ? AND reference_no < ?"
    ).await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(substr_idx),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(low.to_string()),
            LibsqlValue::Text(high),
        ])
        .await?;

    let max_n = if let Some(r) = rows.next().await? {
        r.get::<Option<i64>>(0)?.unwrap_or(0).max(0)
    } else {
        0
    };

    Ok(format!("{}{:06}", prefix, max_n + 1))
}

pub async fn prefix_for(db: &Connection, org_id: i64, kind: &str) -> Result<String, AppError> {
    let col = match kind {
        "SALE" => "account_sale_prefix",
        "PAYMENT" => "account_receipt_prefix",
        "RETURN" => "account_return_prefix",
        _ => return Ok("S-".to_string()),
    };
    let stmt = db
        .prepare(&format!("SELECT {} FROM orgs WHERE id = ?", col))
        .await?;
    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;
    if let Some(r) = rows.next().await?
        && let Some(p) = r.get::<Option<String>>(0)?
        && !p.is_empty()
    {
        return Ok(p);
    }
    Ok(match kind {
        "SALE" => "S-".to_string(),
        "PAYMENT" => "R-".to_string(),
        "RETURN" => "RT-".to_string(),
        _ => "S-".to_string(),
    })
}

pub async fn get_walk_in_client(db: &Connection, org_id: i64) -> Result<Value, AppError> {
    let find_sql = "SELECT id, name FROM clients WHERE org_id = ? AND json_extract(meta_json, '$.walk_in') = 1 ORDER BY id LIMIT 1";
    let stmt = db.prepare(find_sql).await?;
    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;
    if let Some(r) = rows.next().await? {
        let id: i64 = r.get(0)?;
        let name: String = r.get(1)?;
        return Ok(json!({ "client_id": id, "name": name }));
    }

    let ins_sql = "INSERT INTO clients (org_id, name, status, meta_json) VALUES (?, 'Walk-in customer', 'Active', ?)";
    let ins_stmt = db.prepare(ins_sql).await?;
    ins_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(json!({ "walk_in": true }).to_string()),
        ])
        .await?;

    let id_stmt = db.prepare("SELECT last_insert_rowid() AS id").await?;
    let mut id_rows = id_stmt.query(()).await?;
    let row = id_rows
        .next()
        .await?
        .ok_or_else(|| AppError::Internal("No insert id".to_string()))?;
    let client_id = row.get::<i64>(0)?;

    emit_event(
        db,
        org_id,
        "client.created",
        "clients",
        client_id,
        Some(&json!({ "walk_in": true })),
        None,
    )
    .await?;

    Ok(json!({ "client_id": client_id, "name": "Walk-in customer" }))
}

pub async fn record_sale(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    client_id: i64,
    payload: AccountSalePayload,
    role: Option<&str>,
) -> Result<Value, AppError> {
    let client_stmt = db
        .prepare("SELECT * FROM clients WHERE org_id = ? AND id = ?")
        .await?;
    let mut c_rows = client_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;
    let client = match c_rows.next().await? {
        Some(r) => row_to_json(&r)?,
        None => return Err(AppError::ResourceNotFound),
    };

    check_date(&payload.entry_date)?;
    let today = org_today(db, org_id).await?;
    if role == Some("cashier") && payload.entry_date != today {
        return Err(AppError::CustomForbidden(
            "A cashier can only record entries dated today".to_string(),
        ));
    }

    let (currency, default_days) = org_settings(db, org_id).await?;

    let mut stored_lines = Vec::new();
    let mut raw_amount = 0i64;

    if let Some(ref lines) = payload.lines {
        if lines.is_empty() && payload.amount_minor.is_none() {
            return Err(AppError::UnprocessableEntity(
                "send at least one line, or amount_minor greater than 0".to_string(),
            ));
        }
        for l in lines {
            if l.description.trim().is_empty() {
                return Err(AppError::UnprocessableEntity(
                    "description is required".to_string(),
                ));
            }
            if let Some(item_id) = l.item_id {
                let stmt = db
                    .prepare("SELECT id FROM items WHERE org_id = ? AND id = ?")
                    .await?;
                let mut rows = stmt
                    .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(item_id)])
                    .await?;
                if rows.next().await?.is_none() {
                    return Err(AppError::ResourceNotFound);
                }
            }
            let line_amt = ((l.quantity * (l.unit_price_minor as f64)) + 0.5).floor() as i64;
            if line_amt > MAX_MINOR {
                return Err(AppError::UnprocessableEntity(
                    "A line amount is too large".to_string(),
                ));
            }
            let mut line_obj = json!({
                "description": l.description.trim(),
                "quantity": l.quantity,
                "unitPriceMinor": l.unit_price_minor,
                "amountMinor": line_amt,
            });
            if let Some(item_id) = l.item_id {
                line_obj["itemId"] = json!(item_id);
            }
            stored_lines.push(line_obj);
            raw_amount += line_amt;
        }
    } else if let Some(amt) = payload.amount_minor {
        if amt <= 0 {
            return Err(AppError::UnprocessableEntity(
                "The amount must be greater than 0".to_string(),
            ));
        }
        raw_amount = amt;
    } else {
        return Err(AppError::UnprocessableEntity(
            "send at least one line, or amount_minor greater than 0".to_string(),
        ));
    }

    if raw_amount <= 0 {
        return Err(AppError::UnprocessableEntity(
            "The amount must be greater than 0".to_string(),
        ));
    }
    if raw_amount > MAX_MINOR {
        return Err(AppError::UnprocessableEntity(
            "The total amount is too large".to_string(),
        ));
    }

    // Pricing & Tax
    let org_tax_stmt = db.prepare(
        "SELECT account_sales_tax_enabled, account_sales_prices_include_tax, account_sales_tax_rate, account_sales_tax_label FROM orgs WHERE id = ?"
    ).await?;
    let mut tax_rows = org_tax_stmt.query([LibsqlValue::Integer(org_id)]).await?;
    let tax_row = tax_rows.next().await?;
    let tax_enabled = tax_row
        .as_ref()
        .and_then(|r| r.get::<Option<i64>>(0).ok().flatten())
        .unwrap_or(0)
        == 1;
    let inclusive = tax_row
        .as_ref()
        .and_then(|r| r.get::<Option<i64>>(1).ok().flatten())
        .unwrap_or(0)
        == 1;
    let org_tax_rate = tax_row
        .as_ref()
        .and_then(|r| r.get::<Option<f64>>(2).ok().flatten());

    let mut tax_minor = 0i64;
    let mut tax_meta: Option<Value> = None;
    let mut amount = raw_amount;

    if tax_enabled {
        if stored_lines.is_empty() {
            let rate = payload.tax_rate.or(org_tax_rate).unwrap_or(0.0);
            if rate > 0.0 {
                let milli = (rate * 1000.0).round() as i64;
                tax_minor = if !inclusive {
                    ((raw_amount as f64) * rate / 100.0).round() as i64
                } else {
                    let divisor = 100_000 + milli;
                    let pre_tax = (2 * raw_amount * 100_000 + divisor) / (2 * divisor);
                    raw_amount - pre_tax
                };
                if !inclusive {
                    amount += tax_minor;
                }
                tax_meta = Some(json!({ "tax": { "inclusive": inclusive, "rate": rate } }));
            }
        } else {
            let mut total_tax = 0i64;
            for line in &mut stored_lines {
                let l_amt = line["amountMinor"].as_i64().unwrap_or(0);
                let item_tax_rate = if let Some(iid) = line.get("itemId").and_then(|v| v.as_i64()) {
                    let ir_stmt = db
                        .prepare("SELECT tax_rate FROM items WHERE org_id = ? AND id = ?")
                        .await?;
                    let mut ir_rows = ir_stmt
                        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(iid)])
                        .await?;
                    ir_rows
                        .next()
                        .await?
                        .and_then(|r| r.get::<Option<f64>>(0).ok().flatten())
                } else {
                    None
                };
                let rate = payload
                    .tax_rate
                    .or(item_tax_rate)
                    .or(org_tax_rate)
                    .unwrap_or(0.0);
                let l_tax = if rate <= 0.0 {
                    0
                } else if !inclusive {
                    ((l_amt as f64) * rate / 100.0).round() as i64
                } else {
                    let milli = (rate * 1000.0).round() as i64;
                    let divisor = 100_000 + milli;
                    let pre_tax = (2 * l_amt * 100_000 + divisor) / (2 * divisor);
                    l_amt - pre_tax
                };
                line["taxRate"] = json!(rate);
                line["taxMinor"] = json!(l_tax);
                total_tax += l_tax;
            }
            tax_minor = total_tax;
            if !inclusive {
                amount += tax_minor;
            }
            tax_meta = Some(json!({ "tax": { "inclusive": inclusive } }));
        }
    }

    let paid_now = payload.paid_now_minor.unwrap_or(0);
    if paid_now > amount {
        return Err(AppError::UnprocessableEntity(
            "paid_now_minor cannot be more than the sale total".to_string(),
        ));
    }

    let client_credit_days = client.get("credit_days").and_then(|v| v.as_i64());
    let due_date = if let Some(ref d) = payload.due_date {
        check_date(d)?;
        if d < &payload.entry_date {
            return Err(AppError::UnprocessableEntity(
                "due_date cannot be before entry_date".to_string(),
            ));
        }
        Some(d.clone())
    } else {
        Some(add_days(
            &payload.entry_date,
            client_credit_days.unwrap_or(default_days),
        ))
    };

    // Credit limit check
    let credit_amount = amount - paid_now;
    let limit_minor = client.get("credit_limit_minor").and_then(|v| v.as_i64());
    let mut credit_warning: Option<Value> = None;
    let mut override_payload: Option<Value> = None;

    if let Some(limit) = limit_minor
        && credit_amount > 0
    {
        let policy_stmt = db
            .prepare("SELECT credit_limit_policy FROM orgs WHERE id = ?")
            .await?;
        let mut pol_rows = policy_stmt.query([LibsqlValue::Integer(org_id)]).await?;
        let policy = pol_rows
            .next()
            .await?
            .and_then(|r| r.get::<Option<String>>(0).ok().flatten())
            .unwrap_or_else(|| "off".to_string());
        if policy != "off" {
            let existing = client_entries(db, org_id, client_id).await?;
            let comp = compute_statement(&existing, &today);
            let balance = comp
                .currencies
                .get(&currency)
                .and_then(|c| c.get("balance_minor"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let over = (balance + credit_amount - limit).max(0);
            if over > 0 {
                let detail = json!({
                    "limit_minor": limit,
                    "balance_after_minor": balance + credit_amount,
                    "over_by_minor": over,
                });
                if policy == "warn" {
                    credit_warning = Some(detail);
                } else if policy == "block" {
                    if payload.override_credit_limit
                        && (role == Some("owner") || role == Some("admin"))
                    {
                        override_payload = Some(detail);
                    } else {
                        return Err(AppError::Conflict(
                            "This sale would take the customer over their credit limit".to_string(),
                        ));
                    }
                }
            }
        }
    }

    let sale_ref = if let Some(ref r) = payload.reference_no {
        let chk = db
            .prepare("SELECT 1 FROM account_entries WHERE org_id = ? AND reference_no = ?")
            .await?;
        let mut rows = chk
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(r.trim().to_string()),
            ])
            .await?;
        if rows.next().await?.is_some() {
            return Err(AppError::Conflict(format!(
                "Reference number {} is already in use",
                r.trim()
            )));
        }
        r.trim().to_string()
    } else {
        let prefix = prefix_for(db, org_id, "SALE").await?;
        next_reference(db, org_id, &prefix).await?
    };

    let ins_sql = r#"
        INSERT INTO account_entries (
            org_id, client_id, entry_type, direction, amount_minor, currency,
            entry_date, due_date, reference_no, method, note, items_json,
            tax_minor, meta_json, created_by_user_id
        ) VALUES (?, ?, 'SALE', 'DEBIT', ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?)
    "#;
    let stmt = db.prepare(ins_sql).await?;
    stmt.query([
        LibsqlValue::Integer(org_id),
        LibsqlValue::Integer(client_id),
        LibsqlValue::Integer(amount),
        LibsqlValue::Text(currency.clone()),
        LibsqlValue::Text(payload.entry_date.clone()),
        due_date
            .clone()
            .map(LibsqlValue::Text)
            .unwrap_or(LibsqlValue::Null),
        LibsqlValue::Text(sale_ref.clone()),
        LibsqlValue::Text(payload.note.trim().to_string()),
        LibsqlValue::Text(json!(stored_lines).to_string()),
        LibsqlValue::Integer(tax_minor),
        tax_meta
            .map(|m| LibsqlValue::Text(m.to_string()))
            .unwrap_or(LibsqlValue::Null),
        user_id
            .map(LibsqlValue::Integer)
            .unwrap_or(LibsqlValue::Null),
    ])
    .await?;

    let id_stmt = db.prepare("SELECT last_insert_rowid() AS id").await?;
    let mut id_rows = id_stmt.query(()).await?;
    let sale_id = id_rows
        .next()
        .await?
        .ok_or_else(|| AppError::Internal("No insert id".to_string()))?
        .get::<i64>(0)?;

    let mut event_payload = json!({
        "client_id": client_id,
        "entry_type": "SALE",
        "amount_minor": amount,
        "reference_no": sale_ref,
        "currency": currency,
        "paid_now_minor": paid_now,
        "due_date": due_date,
    });
    if tax_minor > 0 {
        event_payload["tax_minor"] = json!(tax_minor);
    }
    if let Some(ov) = override_payload {
        event_payload["credit_limit_override"] = ov;
    }
    emit_event(
        db,
        org_id,
        "account.sale_recorded",
        "account_entries",
        sale_id,
        Some(&event_payload),
        user_id,
    )
    .await?;

    // Stock deduction
    retail_stock::stage_sale_deduction(
        db,
        org_id,
        sale_id,
        &stored_lines,
        &payload.entry_date,
        user_id,
    )
    .await?;

    let mut payment_id: Option<i64> = None;
    if paid_now > 0 {
        let pay_prefix = prefix_for(db, org_id, "PAYMENT").await?;
        let pay_ref = next_reference(db, org_id, &pay_prefix).await?;
        let method = payload.method.unwrap_or_else(|| "cash".to_string());

        let ins_pay = r#"
            INSERT INTO account_entries (
                org_id, client_id, entry_type, direction, amount_minor, currency,
                entry_date, due_date, reference_no, method, note, items_json,
                related_entry_id, created_by_user_id
            ) VALUES (?, ?, 'PAYMENT', 'CREDIT', ?, ?, ?, NULL, ?, ?, 'Cash sale', '[]', ?, ?)
        "#;
        let p_stmt = db.prepare(ins_pay).await?;
        p_stmt
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(client_id),
                LibsqlValue::Integer(paid_now),
                LibsqlValue::Text(currency.clone()),
                LibsqlValue::Text(payload.entry_date.clone()),
                LibsqlValue::Text(pay_ref.clone()),
                LibsqlValue::Text(method.clone()),
                LibsqlValue::Integer(sale_id),
                user_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
            ])
            .await?;

        let pid_stmt = db.prepare("SELECT last_insert_rowid() AS id").await?;
        let pid_row = pid_stmt
            .query(())
            .await?
            .next()
            .await?
            .ok_or_else(|| AppError::Internal("No pay id".to_string()))?;
        let pid: i64 = pid_row.get(0)?;
        payment_id = Some(pid);

        // Link back from sale to payment
        let link_stmt = db
            .prepare("UPDATE account_entries SET related_entry_id = ? WHERE org_id = ? AND id = ?")
            .await?;
        link_stmt
            .query([
                LibsqlValue::Integer(pid),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(sale_id),
            ])
            .await?;

        emit_event(
            db,
            org_id,
            "account.payment_recorded",
            "account_entries",
            pid,
            Some(&json!({
                "client_id": client_id,
                "entry_type": "PAYMENT",
                "amount_minor": paid_now,
                "reference_no": pay_ref,
                "currency": currency,
                "method": method,
                "sale_reference_no": sale_ref,
            })),
            user_id,
        )
        .await?;
    }

    let all_entries = client_entries(db, org_id, client_id).await?;
    let comp = compute_statement(&all_entries, &today);
    let sale_view = comp
        .entries
        .iter()
        .find(|e| e["id"] == json!(sale_id))
        .map(entry_view);
    let pay_view = payment_id.and_then(|pid| {
        comp.entries
            .iter()
            .find(|e| e["id"] == json!(pid))
            .map(entry_view)
    });

    let mut res = json!({
        "sale": sale_view,
        "payment": pay_view,
    });
    if let Some(cw) = credit_warning {
        res["credit_warning"] = cw;
    }

    Ok(res)
}

pub async fn record_payment(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    client_id: i64,
    payload: AccountPaymentPayload,
    role: Option<&str>,
) -> Result<Value, AppError> {
    let client_stmt = db
        .prepare("SELECT 1 FROM clients WHERE org_id = ? AND id = ?")
        .await?;
    let mut c_rows = client_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;
    if c_rows.next().await?.is_none() {
        return Err(AppError::ResourceNotFound);
    }

    check_date(&payload.entry_date)?;
    let today = org_today(db, org_id).await?;
    if role == Some("cashier") && payload.entry_date != today {
        return Err(AppError::CustomForbidden(
            "A cashier can only record entries dated today".to_string(),
        ));
    }
    if payload.amount_minor <= 0 {
        return Err(AppError::UnprocessableEntity(
            "amount_minor must be greater than zero".to_string(),
        ));
    }

    let (currency, _) = org_settings(db, org_id).await?;
    let pay_ref = if let Some(ref r) = payload.reference_no {
        let chk = db
            .prepare("SELECT 1 FROM account_entries WHERE org_id = ? AND reference_no = ?")
            .await?;
        let mut rows = chk
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(r.trim().to_string()),
            ])
            .await?;
        if rows.next().await?.is_some() {
            return Err(AppError::Conflict(format!(
                "Reference number {} is already in use",
                r.trim()
            )));
        }
        r.trim().to_string()
    } else {
        let prefix = prefix_for(db, org_id, "PAYMENT").await?;
        next_reference(db, org_id, &prefix).await?
    };

    let ins_sql = r#"
        INSERT INTO account_entries (
            org_id, client_id, entry_type, direction, amount_minor, currency,
            entry_date, due_date, reference_no, method, note, items_json,
            created_by_user_id
        ) VALUES (?, ?, 'PAYMENT', 'CREDIT', ?, ?, ?, NULL, ?, ?, ?, '[]', ?)
    "#;
    let stmt = db.prepare(ins_sql).await?;
    stmt.query([
        LibsqlValue::Integer(org_id),
        LibsqlValue::Integer(client_id),
        LibsqlValue::Integer(payload.amount_minor),
        LibsqlValue::Text(currency.clone()),
        LibsqlValue::Text(payload.entry_date.clone()),
        LibsqlValue::Text(pay_ref.clone()),
        LibsqlValue::Text(payload.method.clone()),
        LibsqlValue::Text(payload.note.trim().to_string()),
        user_id
            .map(LibsqlValue::Integer)
            .unwrap_or(LibsqlValue::Null),
    ])
    .await?;

    let id_stmt = db.prepare("SELECT last_insert_rowid() AS id").await?;
    let pid = id_stmt
        .query(())
        .await?
        .next()
        .await?
        .ok_or_else(|| AppError::Internal("No pay id".to_string()))?
        .get::<i64>(0)?;

    emit_event(
        db,
        org_id,
        "account.payment_recorded",
        "account_entries",
        pid,
        Some(&json!({
            "client_id": client_id,
            "entry_type": "PAYMENT",
            "amount_minor": payload.amount_minor,
            "reference_no": pay_ref,
            "currency": currency,
            "method": payload.method,
        })),
        user_id,
    )
    .await?;

    let all_entries = client_entries(db, org_id, client_id).await?;
    let comp = compute_statement(&all_entries, &today);
    let view = comp
        .entries
        .iter()
        .find(|e| e["id"] == json!(pid))
        .map(entry_view);
    view.ok_or(AppError::ResourceNotFound)
}

pub async fn preview_payment_settlement(
    db: &Connection,
    org_id: i64,
    client_id: i64,
    amount_minor: i64,
    entry_date: Option<String>,
) -> Result<Value, AppError> {
    let client_stmt = db
        .prepare("SELECT 1 FROM clients WHERE org_id = ? AND id = ?")
        .await?;
    let mut c_rows = client_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;
    if c_rows.next().await?.is_none() {
        return Err(AppError::ResourceNotFound);
    }
    let (currency, _) = org_settings(db, org_id).await?;
    let today = org_today(db, org_id).await?;
    let day = entry_date.unwrap_or_else(|| today.clone());

    let mut entries = client_entries(db, org_id, client_id).await?;
    let next_id = entries
        .iter()
        .map(|e| e["id"].as_i64().unwrap_or(0))
        .max()
        .unwrap_or(0)
        + 1;
    entries.push(json!({
        "id": next_id,
        "entry_type": "PAYMENT",
        "direction": "CREDIT",
        "amount_minor": amount_minor,
        "entry_date": day,
        "status": "active",
        "currency": currency,
        "lines": [],
        "reference_no": "",
    }));

    let comp = compute_statement(&entries, &today);
    let hypothetical = comp
        .entries
        .iter()
        .find(|e| e["id"] == json!(next_id))
        .cloned()
        .unwrap_or(json!({}));
    let mut settles = Vec::new();
    let mut total_settled = 0i64;
    if let Some(arr) = hypothetical.get("settles").and_then(|v| v.as_array()) {
        for s in arr {
            let s_amt = s["amount_minor"].as_i64().unwrap_or(0);
            total_settled += s_amt;
            let debit_id = s["entry_id"].as_i64().unwrap_or(0);
            let rem_after = comp
                .entries
                .iter()
                .find(|e| e["id"] == json!(debit_id))
                .and_then(|e| e.get("remaining_minor"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let mut item = s.clone();
            item["remaining_after_minor"] = json!(rem_after);
            settles.push(item);
        }
    }

    Ok(json!({
        "amount_minor": amount_minor,
        "settles": settles,
        "credit_left_minor": amount_minor - total_settled,
    }))
}

pub async fn get_credit_check(
    db: &Connection,
    org_id: i64,
    client_id: i64,
    amount_minor: i64,
) -> Result<Value, AppError> {
    let client_stmt = db
        .prepare("SELECT credit_limit_minor FROM clients WHERE org_id = ? AND id = ?")
        .await?;
    let mut c_rows = client_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;
    let limit_minor = match c_rows.next().await? {
        Some(r) => r.get::<Option<i64>>(0)?,
        None => return Err(AppError::ResourceNotFound),
    };

    let pol_stmt = db
        .prepare("SELECT credit_limit_policy FROM orgs WHERE id = ?")
        .await?;
    let mut pol_rows = pol_stmt.query([LibsqlValue::Integer(org_id)]).await?;
    let policy = pol_rows
        .next()
        .await?
        .and_then(|r| r.get::<Option<String>>(0).ok().flatten())
        .unwrap_or_else(|| "off".to_string());

    let (currency, _) = org_settings(db, org_id).await?;
    let today = org_today(db, org_id).await?;
    let entries = client_entries(db, org_id, client_id).await?;
    let comp = compute_statement(&entries, &today);
    let balance = comp
        .currencies
        .get(&currency)
        .and_then(|c| c.get("balance_minor"))
        .and_then(|v| v.as_i64())
        .unwrap_or(0);

    let allowed = match (limit_minor, policy.as_str()) {
        (Some(limit), "block") => balance + amount_minor <= limit,
        _ => true,
    };
    let over_by = limit_minor
        .map(|l| (balance + amount_minor - l).max(0))
        .unwrap_or(0);

    Ok(json!({
        "credit_limit_minor": limit_minor,
        "credit_limit_policy": policy,
        "current_balance_minor": balance,
        "balance_after_minor": balance + amount_minor,
        "over_by_minor": over_by,
        "allowed": allowed,
    }))
}

pub async fn set_credit_terms(
    db: &Connection,
    org_id: i64,
    client_id: i64,
    payload: CreditTermsPayload,
) -> Result<Value, AppError> {
    let client_stmt = db
        .prepare("SELECT meta_json FROM clients WHERE org_id = ? AND id = ?")
        .await?;
    let mut c_rows = client_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;
    let meta_str = match c_rows.next().await? {
        Some(r) => r
            .get::<Option<String>>(0)?
            .unwrap_or_else(|| "{}".to_string()),
        None => return Err(AppError::ResourceNotFound),
    };
    let meta: Value = serde_json::from_str(&meta_str).unwrap_or(json!({}));
    if meta
        .get("walk_in")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        return Err(AppError::UnprocessableEntity(
            "The walk-in customer has no credit terms".to_string(),
        ));
    }

    if payload.credit_days.is_none() && payload.credit_limit_minor.is_none() {
        return Err(AppError::UnprocessableEntity(
            "send credit_days, credit_limit_minor or both".to_string(),
        ));
    }

    if let Some(Some(days)) = payload.credit_days
        && !(0..=MAX_DAYS).contains(&days)
    {
        return Err(AppError::UnprocessableEntity(
            "credit_days must be between 0 and 3650".to_string(),
        ));
    }
    if let Some(Some(limit)) = payload.credit_limit_minor
        && (!(0..=MAX_MINOR).contains(&limit))
    {
        return Err(AppError::UnprocessableEntity(
            "credit_limit_minor must be non-negative and within limits".to_string(),
        ));
    }

    if let Some(days_opt) = payload.credit_days {
        let stmt = db.prepare("UPDATE clients SET credit_days = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?").await?;
        stmt.query([
            days_opt
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;
    }
    if let Some(limit_opt) = payload.credit_limit_minor {
        let stmt = db.prepare("UPDATE clients SET credit_limit_minor = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?").await?;
        stmt.query([
            limit_opt
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;
    }

    emit_event(
        db,
        org_id,
        "account.credit_terms_set",
        "clients",
        client_id,
        Some(&json!({
            "client_id": client_id,
            "credit_days": payload.credit_days,
            "credit_limit_minor": payload.credit_limit_minor,
        })),
        None,
    )
    .await?;

    let final_stmt = db
        .prepare("SELECT credit_days, credit_limit_minor FROM clients WHERE org_id = ? AND id = ?")
        .await?;
    let mut f_rows = final_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;
    let (days, limit) = if let Some(r) = f_rows.next().await? {
        (r.get::<Option<i64>>(0)?, r.get::<Option<i64>>(1)?)
    } else {
        (None, None)
    };

    let (currency, _) = org_settings(db, org_id).await?;
    let today = org_today(db, org_id).await?;
    let entries = client_entries(db, org_id, client_id).await?;
    let comp = compute_statement(&entries, &today);
    let balance = comp
        .currencies
        .get(&currency)
        .and_then(|c| c.get("balance_minor"))
        .and_then(|v| v.as_i64())
        .unwrap_or(0);

    let credit_used = balance.max(0);
    let credit_avail = limit.map(|l| l - balance);
    let over = limit.map(|l| balance > l).unwrap_or(false);

    Ok(json!({
        "client_id": client_id,
        "credit_days": days,
        "credit_limit_minor": limit,
        "credit_used_minor": credit_used,
        "credit_available_minor": credit_avail,
        "over_limit": over,
    }))
}

pub async fn record_return(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    client_id: i64,
    payload: AccountReturnPayload,
    role: Option<&str>,
) -> Result<Value, AppError> {
    let client_stmt = db
        .prepare("SELECT 1 FROM clients WHERE org_id = ? AND id = ?")
        .await?;
    let mut c_rows = client_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;
    if c_rows.next().await?.is_none() {
        return Err(AppError::ResourceNotFound);
    }

    check_date(&payload.entry_date)?;
    let today = org_today(db, org_id).await?;
    if role == Some("cashier") {
        if payload.entry_date != today {
            return Err(AppError::CustomForbidden(
                "A cashier can only record entries dated today".to_string(),
            ));
        }
        if payload.refund_now {
            return Err(AppError::CustomForbidden(
                "Only an owner or admin can refund money with a return".to_string(),
            ));
        }
        if payload.lines.is_none() {
            return Err(AppError::CustomForbidden("A cashier can only record a return by lines; ask an owner or admin to record it by amount".to_string()));
        }
    }

    let (currency, _) = org_settings(db, org_id).await?;

    let mut stored_lines = Vec::new();
    let mut raw_amount = 0i64;

    if let Some(ref lines) = payload.lines {
        for l in lines {
            let line_amt = ((l.quantity * (l.unit_price_minor as f64)) + 0.5).floor() as i64;
            let mut line_obj = json!({
                "description": l.description.trim(),
                "quantity": l.quantity,
                "unitPriceMinor": l.unit_price_minor,
                "amountMinor": line_amt,
            });
            if let Some(item_id) = l.item_id {
                line_obj["itemId"] = json!(item_id);
            }
            stored_lines.push(line_obj);
            raw_amount += line_amt;
        }
    } else if let Some(amt) = payload.amount_minor {
        raw_amount = amt;
    }

    if raw_amount <= 0 {
        return Err(AppError::UnprocessableEntity(
            "The amount must be greater than 0".to_string(),
        ));
    }

    let prefix = prefix_for(db, org_id, "RETURN").await?;
    let return_ref = next_reference(db, org_id, &prefix).await?;

    let ins_sql = r#"
        INSERT INTO account_entries (
            org_id, client_id, entry_type, direction, amount_minor, currency,
            entry_date, due_date, reference_no, method, note, items_json,
            tax_minor, meta_json, created_by_user_id
        ) VALUES (?, ?, 'RETURN', 'CREDIT', ?, ?, ?, NULL, ?, '', ?, ?, 0, NULL, ?)
    "#;
    let stmt = db.prepare(ins_sql).await?;
    stmt.query([
        LibsqlValue::Integer(org_id),
        LibsqlValue::Integer(client_id),
        LibsqlValue::Integer(raw_amount),
        LibsqlValue::Text(currency.clone()),
        LibsqlValue::Text(payload.entry_date.clone()),
        LibsqlValue::Text(return_ref.clone()),
        LibsqlValue::Text(payload.note.trim().to_string()),
        LibsqlValue::Text(json!(stored_lines).to_string()),
        user_id
            .map(LibsqlValue::Integer)
            .unwrap_or(LibsqlValue::Null),
    ])
    .await?;

    let id_stmt = db.prepare("SELECT last_insert_rowid() AS id").await?;
    let return_id = id_stmt
        .query(())
        .await?
        .next()
        .await?
        .ok_or_else(|| AppError::Internal("No ret id".to_string()))?
        .get::<i64>(0)?;

    emit_event(
        db,
        org_id,
        "account.return_recorded",
        "account_entries",
        return_id,
        Some(&json!({
            "client_id": client_id,
            "entry_type": "RETURN",
            "amount_minor": raw_amount,
            "reference_no": return_ref,
            "currency": currency,
            "refund_now": payload.refund_now,
        })),
        user_id,
    )
    .await?;

    retail_stock::stage_return_restock(
        db,
        org_id,
        return_id,
        &stored_lines,
        &payload.entry_date,
        user_id,
    )
    .await?;

    let mut refund_id: Option<i64> = None;
    if payload.refund_now {
        let ref_prefix = "RF-";
        let ref_ref = next_reference(db, org_id, ref_prefix).await?;
        let ref_method = payload.refund_method.unwrap_or_else(|| "cash".to_string());

        let ins_ref = r#"
            INSERT INTO account_entries (
                org_id, client_id, entry_type, direction, amount_minor, currency,
                entry_date, due_date, reference_no, method, note, items_json,
                related_entry_id, created_by_user_id
            ) VALUES (?, ?, 'REFUND', 'DEBIT', ?, ?, ?, NULL, ?, ?, 'Refund for return', '[]', ?, ?)
        "#;
        let r_stmt = db.prepare(ins_ref).await?;
        r_stmt
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(client_id),
                LibsqlValue::Integer(raw_amount),
                LibsqlValue::Text(currency.clone()),
                LibsqlValue::Text(payload.entry_date.clone()),
                LibsqlValue::Text(ref_ref.clone()),
                LibsqlValue::Text(ref_method.clone()),
                LibsqlValue::Integer(return_id),
                user_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
            ])
            .await?;

        let rid_stmt = db.prepare("SELECT last_insert_rowid() AS id").await?;
        let rid = rid_stmt
            .query(())
            .await?
            .next()
            .await?
            .ok_or_else(|| AppError::Internal("No ref id".to_string()))?
            .get::<i64>(0)?;
        refund_id = Some(rid);

        let link_stmt = db
            .prepare("UPDATE account_entries SET related_entry_id = ? WHERE org_id = ? AND id = ?")
            .await?;
        link_stmt
            .query([
                LibsqlValue::Integer(rid),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(return_id),
            ])
            .await?;

        emit_event(
            db,
            org_id,
            "account.refund_recorded",
            "account_entries",
            rid,
            Some(&json!({
                "client_id": client_id,
                "entry_type": "REFUND",
                "amount_minor": raw_amount,
                "reference_no": ref_ref,
                "currency": currency,
                "method": ref_method,
                "return_reference_no": return_ref,
            })),
            user_id,
        )
        .await?;
    }

    let all_entries = client_entries(db, org_id, client_id).await?;
    let comp = compute_statement(&all_entries, &today);
    let ret_view = comp
        .entries
        .iter()
        .find(|e| e["id"] == json!(return_id))
        .map(entry_view);
    let ref_view = refund_id.and_then(|rid| {
        comp.entries
            .iter()
            .find(|e| e["id"] == json!(rid))
            .map(entry_view)
    });

    Ok(json!({
        "return": ret_view,
        "refund": ref_view,
    }))
}

pub async fn set_opening_balance(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    client_id: i64,
    payload: AccountOpeningPayload,
) -> Result<Value, AppError> {
    let client_stmt = db
        .prepare("SELECT credit_days FROM clients WHERE org_id = ? AND id = ?")
        .await?;
    let mut c_rows = client_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;
    let client_days = match c_rows.next().await? {
        Some(r) => r.get::<Option<i64>>(0)?,
        None => return Err(AppError::ResourceNotFound),
    };

    let check_existing = db.prepare(
        "SELECT 1 FROM account_entries WHERE org_id = ? AND client_id = ? AND entry_type = 'OPENING' AND status = 'active'"
    ).await?;
    let mut ex_rows = check_existing
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;
    if ex_rows.next().await?.is_some() {
        return Err(AppError::Conflict(
            "This customer already has an opening balance; void it first to enter a new one"
                .to_string(),
        ));
    }

    check_date(&payload.entry_date)?;
    let (currency, default_days) = org_settings(db, org_id).await?;
    let due_date = if let Some(ref d) = payload.due_date {
        check_date(d)?;
        if d < &payload.entry_date {
            return Err(AppError::UnprocessableEntity(
                "due_date cannot be before entry_date".to_string(),
            ));
        }
        d.clone()
    } else {
        add_days(&payload.entry_date, client_days.unwrap_or(default_days))
    };

    let ref_no = next_reference(db, org_id, "OB-").await?;
    let ins_sql = r#"
        INSERT INTO account_entries (
            org_id, client_id, entry_type, direction, amount_minor, currency,
            entry_date, due_date, reference_no, method, note, items_json,
            created_by_user_id
        ) VALUES (?, ?, 'OPENING', 'DEBIT', ?, ?, ?, ?, ?, '', ?, '[]', ?)
    "#;
    let stmt = db.prepare(ins_sql).await?;
    stmt.query([
        LibsqlValue::Integer(org_id),
        LibsqlValue::Integer(client_id),
        LibsqlValue::Integer(payload.amount_minor),
        LibsqlValue::Text(currency.clone()),
        LibsqlValue::Text(payload.entry_date.clone()),
        LibsqlValue::Text(due_date.clone()),
        LibsqlValue::Text(ref_no.clone()),
        LibsqlValue::Text(payload.note.trim().to_string()),
        user_id
            .map(LibsqlValue::Integer)
            .unwrap_or(LibsqlValue::Null),
    ])
    .await?;

    let id_stmt = db.prepare("SELECT last_insert_rowid() AS id").await?;
    let oid = id_stmt
        .query(())
        .await?
        .next()
        .await?
        .ok_or_else(|| AppError::Internal("No open id".to_string()))?
        .get::<i64>(0)?;

    emit_event(
        db,
        org_id,
        "account.opening_balance_set",
        "account_entries",
        oid,
        Some(&json!({
            "client_id": client_id,
            "entry_type": "OPENING",
            "amount_minor": payload.amount_minor,
            "reference_no": ref_no,
            "currency": currency,
            "due_date": due_date,
        })),
        user_id,
    )
    .await?;

    let today = org_today(db, org_id).await?;
    let all_entries = client_entries(db, org_id, client_id).await?;
    let comp = compute_statement(&all_entries, &today);
    let view = comp
        .entries
        .iter()
        .find(|e| e["id"] == json!(oid))
        .map(entry_view);
    view.ok_or(AppError::ResourceNotFound)
}

pub async fn record_account_adjustment(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    client_id: i64,
    payload: AccountAdjustmentPayload,
) -> Result<Value, AppError> {
    let client_stmt = db
        .prepare("SELECT 1 FROM clients WHERE org_id = ? AND id = ?")
        .await?;
    let mut c_rows = client_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;
    if c_rows.next().await?.is_none() {
        return Err(AppError::ResourceNotFound);
    }

    check_date(&payload.entry_date)?;
    let dir = payload.direction.trim().to_uppercase();
    if dir != "DEBIT" && dir != "CREDIT" {
        return Err(AppError::UnprocessableEntity(
            "direction must be DEBIT or CREDIT".to_string(),
        ));
    }
    if payload.note.trim().is_empty() {
        return Err(AppError::UnprocessableEntity(
            "note is required".to_string(),
        ));
    }

    let (currency, _) = org_settings(db, org_id).await?;
    let ref_no = next_reference(db, org_id, "AD-").await?;

    let ins_sql = r#"
        INSERT INTO account_entries (
            org_id, client_id, entry_type, direction, amount_minor, currency,
            entry_date, due_date, reference_no, method, note, items_json,
            created_by_user_id
        ) VALUES (?, ?, 'ADJUSTMENT', ?, ?, ?, ?, NULL, ?, '', ?, '[]', ?)
    "#;
    let stmt = db.prepare(ins_sql).await?;
    stmt.query([
        LibsqlValue::Integer(org_id),
        LibsqlValue::Integer(client_id),
        LibsqlValue::Text(dir.clone()),
        LibsqlValue::Integer(payload.amount_minor),
        LibsqlValue::Text(currency.clone()),
        LibsqlValue::Text(payload.entry_date.clone()),
        LibsqlValue::Text(ref_no.clone()),
        LibsqlValue::Text(payload.note.trim().to_string()),
        user_id
            .map(LibsqlValue::Integer)
            .unwrap_or(LibsqlValue::Null),
    ])
    .await?;

    let id_stmt = db.prepare("SELECT last_insert_rowid() AS id").await?;
    let aid = id_stmt
        .query(())
        .await?
        .next()
        .await?
        .ok_or_else(|| AppError::Internal("No adj id".to_string()))?
        .get::<i64>(0)?;

    emit_event(
        db,
        org_id,
        "account.adjusted",
        "account_entries",
        aid,
        Some(&json!({
            "client_id": client_id,
            "entry_type": "ADJUSTMENT",
            "amount_minor": payload.amount_minor,
            "reference_no": ref_no,
            "currency": currency,
            "direction": dir,
        })),
        user_id,
    )
    .await?;

    let today = org_today(db, org_id).await?;
    let all_entries = client_entries(db, org_id, client_id).await?;
    let comp = compute_statement(&all_entries, &today);
    let view = comp
        .entries
        .iter()
        .find(|e| e["id"] == json!(aid))
        .map(entry_view);
    view.ok_or(AppError::ResourceNotFound)
}

pub async fn record_refund(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    client_id: i64,
    payload: AccountRefundPayload,
) -> Result<Value, AppError> {
    let client_stmt = db
        .prepare("SELECT 1 FROM clients WHERE org_id = ? AND id = ?")
        .await?;
    let mut c_rows = client_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;
    if c_rows.next().await?.is_none() {
        return Err(AppError::ResourceNotFound);
    }

    check_date(&payload.entry_date)?;
    if let Some(rel_id) = payload.related_entry_id {
        let chk = db
            .prepare("SELECT client_id FROM account_entries WHERE org_id = ? AND id = ?")
            .await?;
        let mut r_rows = chk
            .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(rel_id)])
            .await?;
        if let Some(r) = r_rows.next().await? {
            let cid: i64 = r.get(0)?;
            if cid != client_id {
                return Err(AppError::UnprocessableEntity(
                    "related_entry_id belongs to another customer".to_string(),
                ));
            }
        } else {
            return Err(AppError::ResourceNotFound);
        }
    }

    let (currency, _) = org_settings(db, org_id).await?;
    let ref_no = next_reference(db, org_id, "RF-").await?;

    let ins_sql = r#"
        INSERT INTO account_entries (
            org_id, client_id, entry_type, direction, amount_minor, currency,
            entry_date, due_date, reference_no, method, note, items_json,
            related_entry_id, created_by_user_id
        ) VALUES (?, ?, 'REFUND', 'DEBIT', ?, ?, ?, NULL, ?, ?, ?, '[]', ?, ?)
    "#;
    let stmt = db.prepare(ins_sql).await?;
    stmt.query([
        LibsqlValue::Integer(org_id),
        LibsqlValue::Integer(client_id),
        LibsqlValue::Integer(payload.amount_minor),
        LibsqlValue::Text(currency.clone()),
        LibsqlValue::Text(payload.entry_date.clone()),
        LibsqlValue::Text(ref_no.clone()),
        LibsqlValue::Text(payload.method.clone()),
        LibsqlValue::Text(payload.note.trim().to_string()),
        payload
            .related_entry_id
            .map(LibsqlValue::Integer)
            .unwrap_or(LibsqlValue::Null),
        user_id
            .map(LibsqlValue::Integer)
            .unwrap_or(LibsqlValue::Null),
    ])
    .await?;

    let id_stmt = db.prepare("SELECT last_insert_rowid() AS id").await?;
    let rfid = id_stmt
        .query(())
        .await?
        .next()
        .await?
        .ok_or_else(|| AppError::Internal("No ref id".to_string()))?
        .get::<i64>(0)?;

    emit_event(
        db,
        org_id,
        "account.refund_recorded",
        "account_entries",
        rfid,
        Some(&json!({
            "client_id": client_id,
            "entry_type": "REFUND",
            "amount_minor": payload.amount_minor,
            "reference_no": ref_no,
            "currency": currency,
            "method": payload.method,
            "related_entry_id": payload.related_entry_id,
        })),
        user_id,
    )
    .await?;

    let today = org_today(db, org_id).await?;
    let all_entries = client_entries(db, org_id, client_id).await?;
    let comp = compute_statement(&all_entries, &today);
    let view = comp
        .entries
        .iter()
        .find(|e| e["id"] == json!(rfid))
        .map(entry_view);
    view.ok_or(AppError::ResourceNotFound)
}

pub async fn void_account_entry(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    entry_id: i64,
    payload: AccountVoidPayload,
) -> Result<Value, AppError> {
    let check_sql = "SELECT id, client_id, entry_type, direction, amount_minor, reference_no, status, related_entry_id FROM account_entries WHERE org_id = ? AND id = ?";
    let stmt = db.prepare(check_sql).await?;
    let mut rows = stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(entry_id)])
        .await?;
    let row = match rows.next().await? {
        Some(r) => row_to_json(&r)?,
        None => return Err(AppError::ResourceNotFound),
    };

    let st = row
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("active");
    if st != "active" {
        return Err(AppError::Conflict("This entry is already void".to_string()));
    }

    let client_id = row.get("client_id").and_then(|v| v.as_i64()).unwrap_or(0);
    let entry_type = row.get("entry_type").and_then(|v| v.as_str()).unwrap_or("");
    let amount_minor = row
        .get("amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let reference_no = row
        .get("reference_no")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let related_id = row.get("related_entry_id").and_then(|v| v.as_i64());

    let mut also_voided: Option<i64> = None;
    if let Some(rel_id) = related_id {
        let cascade_type = match entry_type {
            "SALE" => "PAYMENT",
            "RETURN" => "REFUND",
            _ => "",
        };
        if !cascade_type.is_empty() {
            let rel_check = db.prepare(
                "SELECT id, status, related_entry_id FROM account_entries WHERE org_id = ? AND id = ? AND entry_type = ?"
            ).await?;
            let mut rel_rows = rel_check
                .query([
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(rel_id),
                    LibsqlValue::Text(cascade_type.to_string()),
                ])
                .await?;
            if let Some(rel_r) = rel_rows.next().await? {
                let rel_st: String = rel_r.get(1)?;
                let back_link: Option<i64> = rel_r.get(2)?;
                if rel_st == "active" && back_link == Some(entry_id) {
                    let void_linked = db.prepare(
                        "UPDATE account_entries SET status = 'void', void_reason = ?, voided_at = datetime('now'), updated_at = datetime('now') WHERE org_id = ? AND id = ?"
                    ).await?;
                    void_linked
                        .query([
                            LibsqlValue::Text(payload.reason.trim().to_string()),
                            LibsqlValue::Integer(org_id),
                            LibsqlValue::Integer(rel_id),
                        ])
                        .await?;
                    also_voided = Some(rel_id);
                }
            }
        }
    }

    let today = org_today(db, org_id).await?;
    if entry_type == "SALE" || entry_type == "RETURN" {
        retail_stock::stage_void_restore(db, org_id, entry_id, &today, user_id).await?;
    }

    let void_stmt = db.prepare(
        "UPDATE account_entries SET status = 'void', void_reason = ?, voided_at = datetime('now'), updated_at = datetime('now') WHERE org_id = ? AND id = ? AND status = 'active'"
    ).await?;
    let res = void_stmt
        .query([
            LibsqlValue::Text(payload.reason.trim().to_string()),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(entry_id),
        ])
        .await?;
    drop(res);

    emit_event(
        db,
        org_id,
        "account.entry_voided",
        "account_entries",
        entry_id,
        Some(&json!({
            "client_id": client_id,
            "entry_type": entry_type,
            "amount_minor": amount_minor,
            "reference_no": reference_no,
            "reason": payload.reason.trim(),
            "also_voided_entry_id": also_voided,
        })),
        user_id,
    )
    .await?;

    let all_entries = client_entries(db, org_id, client_id).await?;
    let comp = compute_statement(&all_entries, &today);
    let view = comp
        .entries
        .iter()
        .find(|e| e["id"] == json!(entry_id))
        .map(entry_view);
    view.ok_or(AppError::ResourceNotFound)
}

pub async fn get_customer_statement(
    db: &Connection,
    org_id: i64,
    client_id: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
) -> Result<Value, AppError> {
    let client_stmt = db.prepare("SELECT id, name, phone, email, credit_days, credit_limit_minor, meta_json FROM clients WHERE org_id = ? AND id = ?").await?;
    let mut c_rows = client_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;
    let client = match c_rows.next().await? {
        Some(r) => row_to_json(&r)?,
        None => return Err(AppError::ResourceNotFound),
    };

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

    let (currency, _) = org_settings(db, org_id).await?;
    let today = org_today(db, org_id).await?;
    let entries = client_entries(db, org_id, client_id).await?;
    let full = compute_statement(&entries, &today);

    let own: Vec<&Value> = full
        .entries
        .iter()
        .filter(|e| {
            e.get("currency").and_then(|v| v.as_str()) == Some(&currency)
                && e.get("status").and_then(|v| v.as_str()) == Some("active")
        })
        .collect();

    let mut opening = 0i64;
    let mut closing = 0i64;
    for e in &own {
        let edate = e.get("entry_date").and_then(|v| v.as_str()).unwrap_or("");
        let bal = e
            .get("running_balance_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        if let Some(df) = date_from
            && edate < df
        {
            opening = bal;
        }
        if let Some(dt) = date_to {
            if edate <= dt {
                closing = bal;
            }
        } else {
            closing = bal;
        }
    }

    let in_range: Vec<Value> = full
        .entries
        .iter()
        .filter(|e| {
            let edate = e.get("entry_date").and_then(|v| v.as_str()).unwrap_or("");
            if let Some(df) = date_from
                && edate < df
            {
                return false;
            }
            if let Some(dt) = date_to
                && edate > dt
            {
                return false;
            }
            true
        })
        .map(entry_view)
        .collect();

    let up_to: Vec<Value> = entries
        .iter()
        .filter(|e| {
            if let Some(dt) = date_to {
                let edate = e.get("entry_date").and_then(|v| v.as_str()).unwrap_or("");
                edate <= dt
            } else {
                true
            }
        })
        .cloned()
        .collect();

    let summary_totals = compute_statement(&up_to, &today)
        .currencies
        .get(&currency)
        .cloned()
        .unwrap_or(json!({}));
    let mut balances_by_cur = Map::new();
    for (c, totals) in &full.currencies {
        balances_by_cur.insert(
            c.clone(),
            json!(
                totals
                    .get("balance_minor")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0)
            ),
        );
    }

    let current_balance = full
        .currencies
        .get(&currency)
        .and_then(|t| t.get("balance_minor"))
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let credit_days = client.get("credit_days").and_then(|v| v.as_i64());
    let credit_limit = client.get("credit_limit_minor").and_then(|v| v.as_i64());
    let credit_used = current_balance.max(0);
    let credit_avail = credit_limit.map(|l| l - current_balance);
    let over_limit = credit_limit.map(|l| current_balance > l).unwrap_or(false);

    let client_obj = json!({
        "id": client["id"],
        "name": client["name"],
        "phone": client.get("phone").unwrap_or(&Value::Null),
        "email": client.get("email").unwrap_or(&Value::Null),
        "credit_days": credit_days,
        "credit_limit_minor": credit_limit,
        "credit_used_minor": credit_used,
        "credit_available_minor": credit_avail,
        "over_limit": over_limit,
    });

    Ok(json!({
        "client": client_obj,
        "currency": currency,
        "from": date_from,
        "to": date_to,
        "opening_balance_minor": opening,
        "closing_balance_minor": closing,
        "entries": in_range,
        "summary": summary_totals,
        "balances_by_currency": balances_by_cur,
    }))
}

#[allow(clippy::too_many_arguments)]
pub async fn list_account_payments(
    db: &Connection,
    org_id: i64,
    limit: i64,
    offset: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
    method: Option<&str>,
    q: Option<&str>,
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

    let (currency, _) = org_settings(db, org_id).await?;
    let mut where_clauses = vec![
        "e.org_id = ?".to_string(),
        "e.entry_type = 'PAYMENT'".to_string(),
        "e.status = 'active'".to_string(),
    ];
    let mut params = vec![LibsqlValue::Integer(org_id)];

    if let Some(df) = date_from {
        where_clauses.push("e.entry_date >= ?".to_string());
        params.push(LibsqlValue::Text(df.to_string()));
    }
    if let Some(dt) = date_to {
        where_clauses.push("e.entry_date <= ?".to_string());
        params.push(LibsqlValue::Text(dt.to_string()));
    }
    if let Some(m) = method
        && !m.trim().is_empty()
    {
        where_clauses.push("LOWER(e.method) = ?".to_string());
        params.push(LibsqlValue::Text(m.trim().to_lowercase()));
    }
    if let Some(needle) = q
        && !needle.trim().is_empty()
    {
        let pat = format!("%{}%", needle.trim().to_lowercase());
        where_clauses.push("(LOWER(c.name) LIKE ? OR LOWER(e.reference_no) LIKE ?)".to_string());
        params.push(LibsqlValue::Text(pat.clone()));
        params.push(LibsqlValue::Text(pat));
    }

    let condition = where_clauses.join(" AND ");
    let count_sql = format!(
        "SELECT COUNT(*) AS n FROM account_entries e JOIN clients c ON c.id = e.client_id AND c.org_id = e.org_id WHERE {}",
        condition
    );
    let count_stmt = db.prepare(&count_sql).await?;
    let mut count_rows = count_stmt.query(params.clone()).await?;
    let total = if let Some(r) = count_rows.next().await? {
        r.get::<Option<i64>>(0)?.unwrap_or(0)
    } else {
        0
    };

    let sql = format!(
        r#"
        SELECT e.id, e.client_id, c.name AS client_name, e.amount_minor, e.currency,
               e.entry_date, e.method, e.reference_no, e.note, e.related_entry_id
        FROM account_entries e
        JOIN clients c ON c.id = e.client_id AND c.org_id = e.org_id
        WHERE {}
        ORDER BY e.entry_date DESC, e.id DESC
        LIMIT ? OFFSET ?
        "#,
        condition
    );
    let mut query_params = params;
    query_params.push(LibsqlValue::Integer(limit));
    query_params.push(LibsqlValue::Integer(offset));

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(query_params).await?;
    let mut list = Vec::new();

    let today = org_today(db, org_id).await?;
    while let Some(r) = rows.next().await? {
        let id: i64 = r.get(0)?;
        let client_id: i64 = r.get(1)?;
        let client_name: String = r.get(2)?;
        let amount_minor: i64 = r.get(3)?;
        let cur: Option<String> = r.get(4)?;
        let entry_date: String = r.get(5)?;
        let m: Option<String> = r.get(6)?;
        let ref_no: Option<String> = r.get(7)?;
        let note: Option<String> = r.get(8)?;
        let related_id: Option<i64> = r.get(9)?;

        // Settles computation for this client's full active history
        let c_entries = client_entries(db, org_id, client_id).await?;
        let comp = compute_statement(&c_entries, &today);
        let settles = comp
            .entries
            .iter()
            .find(|e| e["id"] == json!(id))
            .and_then(|e| e.get("settles"))
            .cloned()
            .unwrap_or(json!([]));

        list.push(json!({
            "id": id,
            "client_id": client_id,
            "client_name": client_name,
            "amount_minor": amount_minor,
            "currency": cur.unwrap_or_else(|| currency.clone()),
            "entry_date": &entry_date[..entry_date.len().min(10)],
            "method": m.unwrap_or_default(),
            "reference_no": ref_no.unwrap_or_default(),
            "note": note.unwrap_or_default(),
            "related_entry_id": related_id,
            "settles": settles,
        }));
    }

    Ok(json!({
        "data": list,
        "total": total,
        "limit": limit,
        "offset": offset,
    }))
}

#[allow(clippy::too_many_arguments)]
pub async fn list_customer_accounts(
    db: &Connection,
    org_id: i64,
    q: Option<&str>,
    only_owing: bool,
    overdue: bool,
    include_walk_in: bool,
    limit: i64,
    offset: i64,
    over_limit: bool,
) -> Result<Value, AppError> {
    let (currency, _) = org_settings(db, org_id).await?;
    let today = org_today(db, org_id).await?;

    let clients_sql = "SELECT id, name, phone, contact_name, meta_json, credit_days, credit_limit_minor FROM clients WHERE org_id = ?";
    let c_stmt = db.prepare(clients_sql).await?;
    let mut c_rows = c_stmt.query([LibsqlValue::Integer(org_id)]).await?;

    let mut clients = Vec::new();
    while let Some(r) = c_rows.next().await? {
        clients.push(row_to_json(&r)?);
    }

    let entries_sql = "SELECT * FROM account_entries WHERE org_id = ? AND status = 'active'";
    let e_stmt = db.prepare(entries_sql).await?;
    let mut e_rows = e_stmt.query([LibsqlValue::Integer(org_id)]).await?;

    let mut by_client: std::collections::HashMap<i64, Vec<Value>> =
        std::collections::HashMap::new();
    while let Some(r) = e_rows.next().await? {
        let entry = row_to_entry(&row_to_json(&r)?);
        let cid = entry.get("client_id").and_then(|v| v.as_i64()).unwrap_or(0);
        by_client.entry(cid).or_default().push(entry);
    }

    let mut accounts = Vec::new();
    let mut total_owed_minor = 0i64;
    let mut customers_owing = 0i64;
    let mut total_overdue_minor = 0i64;
    let mut customers_over_limit = 0i64;

    for client in &clients {
        let cid = client["id"].as_i64().unwrap_or(0);
        let name = client.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let phone = client.get("phone").and_then(|v| v.as_str()).unwrap_or("");
        let contact = client
            .get("contact_name")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let meta_str = client
            .get("meta_json")
            .and_then(|v| v.as_str())
            .unwrap_or("{}");
        let meta: Value = serde_json::from_str(meta_str).unwrap_or(json!({}));
        let is_walk_in = meta
            .get("walk_in")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        let entries = by_client.get(&cid).cloned().unwrap_or_default();
        let comp = compute_statement(&entries, &today);
        let totals = comp.currencies.get(&currency).cloned().unwrap_or(json!({
            "balance_minor": 0, "overdue_minor": 0, "oldest_overdue_days": 0, "last_payment_date": Value::Null, "last_entry_date": Value::Null
        }));

        let balance = totals
            .get("balance_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let overdue_amt = totals
            .get("overdue_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let oldest_days = totals
            .get("oldest_overdue_days")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let last_pay = totals.get("last_payment_date").and_then(|v| v.as_str());
        let last_entry = totals.get("last_entry_date").and_then(|v| v.as_str());

        let credit_days = client.get("credit_days").and_then(|v| v.as_i64());
        let credit_limit = client.get("credit_limit_minor").and_then(|v| v.as_i64());
        let is_over = credit_limit.map(|l| balance > l).unwrap_or(false);

        if balance > 0 {
            total_owed_minor += balance;
            customers_owing += 1;
        }
        total_overdue_minor += overdue_amt;
        if is_over {
            customers_over_limit += 1;
        }

        let search_text = format!("{} {} {}", name, phone, contact).to_lowercase();
        accounts.push(json!({
            "client_id": cid,
            "name": name,
            "phone": phone,
            "balance_minor": balance,
            "overdue_minor": overdue_amt,
            "oldest_overdue_days": oldest_days,
            "last_payment_date": last_pay,
            "last_entry_date": last_entry,
            "credit_days": credit_days,
            "credit_limit_minor": credit_limit,
            "credit_used_minor": balance.max(0),
            "credit_available_minor": credit_limit.map(|l| l - balance),
            "over_limit": is_over,
            "_walk_in": is_walk_in,
            "_search": search_text,
        }));
    }

    let mut filtered: Vec<Value> = accounts
        .into_iter()
        .filter(|a| {
            if !include_walk_in && a["_walk_in"].as_bool().unwrap_or(false) {
                return false;
            }
            if only_owing && a["balance_minor"].as_i64().unwrap_or(0) <= 0 {
                return false;
            }
            if overdue && a["overdue_minor"].as_i64().unwrap_or(0) <= 0 {
                return false;
            }
            if over_limit && !a["over_limit"].as_bool().unwrap_or(false) {
                return false;
            }
            if let Some(needle) = q {
                let n = needle.trim().to_lowercase();
                if !n.is_empty() {
                    let st = a["_search"].as_str().unwrap_or("");
                    if !st.contains(&n) {
                        return false;
                    }
                }
            }
            true
        })
        .collect();

    filtered.sort_by(|a, b| {
        let ba = a["balance_minor"].as_i64().unwrap_or(0);
        let bb = b["balance_minor"].as_i64().unwrap_or(0);
        let na = a["name"].as_str().unwrap_or("").to_lowercase();
        let nb = b["name"].as_str().unwrap_or("").to_lowercase();
        let ca = a["client_id"].as_i64().unwrap_or(0);
        let cb = b["client_id"].as_i64().unwrap_or(0);
        bb.cmp(&ba)
            .then_with(|| na.cmp(&nb))
            .then_with(|| ca.cmp(&cb))
    });

    let total = filtered.len();
    let start = (offset as usize).min(total);
    let end = ((offset + limit) as usize).min(total);
    let page: Vec<Value> = filtered[start..end]
        .iter()
        .map(|a| {
            let mut map = a.as_object().cloned().unwrap_or_default();
            map.remove("_walk_in");
            map.remove("_search");
            Value::Object(map)
        })
        .collect();

    Ok(json!({
        "data": page,
        "total": total,
        "limit": limit,
        "offset": offset,
        "summary": {
            "total_owed_minor": total_owed_minor,
            "customers_owing": customers_owing,
            "overdue_minor": total_overdue_minor,
            "customers_over_limit": customers_over_limit,
        }
    }))
}

pub async fn get_customer_accounts_overview(
    db: &Connection,
    org_id: i64,
    days: i64,
) -> Result<Value, AppError> {
    let (currency, _) = org_settings(db, org_id).await?;
    let as_of = org_today(db, org_id).await?;

    let list_res =
        list_customer_accounts(db, org_id, None, false, false, true, 10000, 0, false).await?;
    let summary = list_res["summary"].clone();
    let accounts = list_res["data"].as_array().cloned().unwrap_or_default();

    let start_date = add_days(&as_of, -(days - 1));
    let next_day = add_days(&as_of, 1);

    let trend_sql = r#"
        SELECT SUBSTR(entry_date, 1, 10) AS day, entry_type, SUM(amount_minor) AS total
        FROM account_entries
        WHERE org_id = ? AND status = 'active' AND currency = ? AND entry_type IN ('SALE', 'PAYMENT')
          AND entry_date >= ? AND entry_date < ?
        GROUP BY day, entry_type
    "#;
    let t_stmt = db.prepare(trend_sql).await?;
    let mut t_rows = t_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(currency.clone()),
            LibsqlValue::Text(start_date.clone()),
            LibsqlValue::Text(next_day),
        ])
        .await?;

    let mut trend_by_day: std::collections::BTreeMap<String, (i64, i64)> =
        std::collections::BTreeMap::new();
    for i in 0..days {
        let d = add_days(&start_date, i);
        trend_by_day.insert(d, (0, 0));
    }

    while let Some(r) = t_rows.next().await? {
        let day: String = r.get(0)?;
        let etype: String = r.get(1)?;
        let total: i64 = r.get(2)?;
        if let Some(slot) = trend_by_day.get_mut(&day) {
            if etype == "SALE" {
                slot.0 += total;
            } else {
                slot.1 += total;
            }
        }
    }

    let trend: Vec<Value> = trend_by_day
        .iter()
        .map(|(d, (s, r))| {
            json!({
                "date": d,
                "sales_minor": s,
                "received_minor": r,
            })
        })
        .collect();

    let today_slot = trend_by_day.get(&as_of).cloned().unwrap_or((0, 0));

    let month_start = format!("{}-01", &as_of[..7]);
    let next_month_start = format!("{}-01", &add_days(&month_start, 31)[..7]);

    let month_sql = r#"
        SELECT entry_type, SUM(amount_minor) AS total, COUNT(*) AS n
        FROM account_entries
        WHERE org_id = ? AND status = 'active' AND currency = ? AND entry_type IN ('SALE', 'PAYMENT')
          AND entry_date >= ? AND entry_date < ?
        GROUP BY entry_type
    "#;
    let m_stmt = db.prepare(month_sql).await?;
    let mut m_rows = m_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(currency.clone()),
            LibsqlValue::Text(month_start),
            LibsqlValue::Text(next_month_start),
        ])
        .await?;

    let mut month_sales = 0i64;
    let mut month_sales_count = 0i64;
    let mut month_received = 0i64;
    let mut month_pay_count = 0i64;

    while let Some(r) = m_rows.next().await? {
        let etype: String = r.get(0)?;
        let tot: i64 = r.get(1)?;
        let cnt: i64 = r.get(2)?;
        if etype == "SALE" {
            month_sales = tot;
            month_sales_count = cnt;
        } else {
            month_received = tot;
            month_pay_count = cnt;
        }
    }

    let mut debtors: Vec<&Value> = accounts
        .iter()
        .filter(|a| a["balance_minor"].as_i64().unwrap_or(0) > 0)
        .collect();
    debtors.sort_by(|a, b| {
        let ba = a["balance_minor"].as_i64().unwrap_or(0);
        let bb = b["balance_minor"].as_i64().unwrap_or(0);
        let na = a["name"].as_str().unwrap_or("").to_lowercase();
        let nb = b["name"].as_str().unwrap_or("").to_lowercase();
        bb.cmp(&ba).then_with(|| na.cmp(&nb))
    });

    let top_debtors: Vec<Value> = debtors.iter().take(5).map(|a| {
        let ov = a["overdue_minor"].as_i64().unwrap_or(0);
        json!({
            "client_id": a["client_id"],
            "name": a["name"],
            "balance_minor": a["balance_minor"],
            "overdue_minor": ov,
            "oldest_overdue_days": if ov > 0 { a["oldest_overdue_days"].clone() } else { Value::Null },
        })
    }).collect();

    let recent_sql = r#"
        SELECT e.id, e.client_id, c.name AS client_name, e.entry_type, e.direction,
               e.amount_minor, e.entry_date, e.reference_no, e.status
        FROM account_entries e
        JOIN clients c ON c.id = e.client_id AND c.org_id = e.org_id
        WHERE e.org_id = ?
        ORDER BY e.entry_date DESC, e.id DESC
        LIMIT 8
    "#;
    let rec_stmt = db.prepare(recent_sql).await?;
    let mut rec_rows = rec_stmt.query([LibsqlValue::Integer(org_id)]).await?;
    let mut recent = Vec::new();
    while let Some(r) = rec_rows.next().await? {
        let id: i64 = r.get(0)?;
        let cid: i64 = r.get(1)?;
        let cname: String = r.get(2)?;
        let etype: String = r.get(3)?;
        let dir: String = r.get(4)?;
        let amt: i64 = r.get(5)?;
        let edate: String = r.get(6)?;
        let ref_no: Option<String> = r.get(7)?;
        let st: Option<String> = r.get(8)?;

        recent.push(json!({
            "id": id,
            "client_id": cid,
            "client_name": cname,
            "entry_type": etype,
            "direction": dir,
            "amount_minor": amt,
            "entry_date": &edate[..edate.len().min(10)],
            "reference_no": ref_no.unwrap_or_default(),
            "status": st.unwrap_or_else(|| "active".to_string()),
        }));
    }

    Ok(json!({
        "currency": currency,
        "as_of": as_of,
        "totals": {
            "owed_minor": summary["total_owed_minor"],
            "overdue_minor": summary["overdue_minor"],
            "customers_owing": summary["customers_owing"],
            "sales_today_minor": today_slot.0,
            "sales_month_minor": month_sales,
            "sales_count_month": month_sales_count,
            "received_today_minor": today_slot.1,
            "received_month_minor": month_received,
            "payments_count_month": month_pay_count,
        },
        "trend": trend,
        "top_debtors": top_debtors,
        "recent": recent,
    }))
}

pub async fn import_customers(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    payload: Value,
) -> Result<Value, AppError> {
    let dry_run = payload
        .get("dry_run")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let rows = payload
        .get("rows")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let duplicates = payload
        .get("duplicates")
        .and_then(|v| v.as_str())
        .unwrap_or("update");

    let (currency, default_days) = org_settings(db, org_id).await?;
    let today = org_today(db, org_id).await?;

    let mut created = 0i64;
    let mut updated = 0i64;
    let mut skipped = 0i64;
    let mut balances = 0i64;
    let mut balance_total = 0i64;
    let mut results = Vec::new();

    for r in &rows {
        let name = r
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if name.is_empty() {
            results.push(json!({ "error": "name is required" }));
            skipped += 1;
            continue;
        }

        let phone = r
            .get("phone")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let email = r
            .get("email")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let address = r
            .get("address")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let op_bal = r.get("opening_balance_minor").and_then(|v| v.as_i64());
        let op_date = r
            .get("opening_date")
            .and_then(|v| v.as_str())
            .unwrap_or(&today)
            .to_string();
        let due_date = r
            .get("due_date")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let credit_days = r.get("credit_days").and_then(|v| v.as_i64());
        let credit_limit = r.get("credit_limit_minor").and_then(|v| v.as_i64());

        let find_stmt = db
            .prepare("SELECT id, name FROM clients WHERE org_id = ? AND LOWER(name) = ?")
            .await?;
        let mut find_rows = find_stmt
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(name.to_lowercase()),
            ])
            .await?;
        let existing = find_rows.next().await?;
        let is_existing = existing.is_some();

        let client_id = if let Some(ex) = existing {
            let cid: i64 = ex.get(0)?;
            if duplicates == "skip" {
                skipped += 1;
                results.push(json!({ "action": "skip", "client_id": cid, "name": name }));
                continue;
            }
            if !dry_run {
                let up_sql = "UPDATE clients SET phone = CASE WHEN phone = '' THEN ? ELSE phone END, email = CASE WHEN email = '' THEN ? ELSE email END, address = CASE WHEN address = '' THEN ? ELSE address END, updated_at = datetime('now') WHERE org_id = ? AND id = ?";
                let u_stmt = db.prepare(up_sql).await?;
                u_stmt
                    .query([
                        LibsqlValue::Text(phone),
                        LibsqlValue::Text(email),
                        LibsqlValue::Text(address),
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(cid),
                    ])
                    .await?;
            }
            updated += 1;
            cid
        } else {
            let cid = if !dry_run {
                let ins_sql = "INSERT INTO clients (org_id, name, phone, email, address, status, credit_days, credit_limit_minor, meta_json) VALUES (?, ?, ?, ?, ?, 'Active', ?, ?, '{}')";
                let i_stmt = db.prepare(ins_sql).await?;
                i_stmt
                    .query([
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Text(name.clone()),
                        LibsqlValue::Text(phone),
                        LibsqlValue::Text(email),
                        LibsqlValue::Text(address),
                        credit_days
                            .map(LibsqlValue::Integer)
                            .unwrap_or(LibsqlValue::Null),
                        credit_limit
                            .map(LibsqlValue::Integer)
                            .unwrap_or(LibsqlValue::Null),
                    ])
                    .await?;
                let id_stmt = db.prepare("SELECT last_insert_rowid() AS id").await?;
                id_stmt
                    .query(())
                    .await?
                    .next()
                    .await?
                    .ok_or_else(|| AppError::Internal("No insert id".to_string()))?
                    .get::<i64>(0)?
            } else {
                0
            };
            created += 1;
            cid
        };

        if let Some(bal) = op_bal
            && bal > 0
        {
            balances += 1;
            balance_total += bal;
            if !dry_run {
                let ref_no = next_reference(db, org_id, "OB-").await?;
                let due = due_date
                    .unwrap_or_else(|| add_days(&op_date, credit_days.unwrap_or(default_days)));
                let ins_op = r#"
                        INSERT INTO account_entries (
                            org_id, client_id, entry_type, direction, amount_minor, currency,
                            entry_date, due_date, reference_no, method, note, items_json,
                            created_by_user_id
                        ) VALUES (?, ?, 'OPENING', 'DEBIT', ?, ?, ?, ?, ?, '', '', '[]', ?)
                    "#;
                let op_stmt = db.prepare(ins_op).await?;
                op_stmt
                    .query([
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(client_id),
                        LibsqlValue::Integer(bal),
                        LibsqlValue::Text(currency.clone()),
                        LibsqlValue::Text(op_date),
                        LibsqlValue::Text(due),
                        LibsqlValue::Text(ref_no),
                        user_id
                            .map(LibsqlValue::Integer)
                            .unwrap_or(LibsqlValue::Null),
                    ])
                    .await?;
            }
        }

        results.push(json!({
            "action": if is_existing { "update" } else { "create" },
            "client_id": client_id,
            "name": name,
        }));
    }

    Ok(json!({
        "dry_run": dry_run,
        "summary": {
            "created": created,
            "updated": updated,
            "skipped": skipped,
            "balances": balances,
            "balance_total_minor": balance_total,
            "rows": rows.len(),
            "duplicates": duplicates,
        },
        "results": results,
    }))
}
