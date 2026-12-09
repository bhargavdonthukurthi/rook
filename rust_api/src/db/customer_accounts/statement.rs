use super::*;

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

pub(super) fn settle_currency_group(group: &[Value], today: &str) -> (Vec<Value>, Value) {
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

pub fn format_account_code(client_id: i64) -> String {
    (100_000 + client_id).to_string()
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
        "account_code": format_account_code(client_id),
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
