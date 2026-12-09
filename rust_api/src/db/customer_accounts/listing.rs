use super::*;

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
    let safe_limit = limit.max(1);
    let safe_offset = offset.max(0);
    let mut query_params = params;
    query_params.push(LibsqlValue::Integer(safe_limit));
    query_params.push(LibsqlValue::Integer(safe_offset));

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(query_params).await?;
    let mut list = Vec::new();

    let today = org_today(db, org_id).await?;
    let mut settles_by_client: std::collections::HashMap<
        i64,
        std::collections::HashMap<i64, Value>,
    > = std::collections::HashMap::new();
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

        // Compute FIFO settlement once per client on this page rather than per payment row.
        if let std::collections::hash_map::Entry::Vacant(slot) = settles_by_client.entry(client_id)
        {
            let c_entries = client_entries(db, org_id, client_id).await?;
            let comp = compute_statement(&c_entries, &today);
            let mut by_id = std::collections::HashMap::new();
            for e in comp.entries {
                if let Some(eid) = e.get("id").and_then(|v| v.as_i64())
                    && let Some(s) = e.get("settles")
                {
                    by_id.insert(eid, s.clone());
                }
            }
            slot.insert(by_id);
        }
        let settles = settles_by_client
            .get(&client_id)
            .and_then(|m| m.get(&id))
            .cloned()
            .unwrap_or(json!([]));

        list.push(json!({
            "id": id,
            "client_id": client_id,
            "client_name": client_name,
            "amount_minor": amount_minor,
            "currency": cur.unwrap_or_else(|| currency.clone()),
            "entry_date": entry_date.chars().take(10).collect::<String>(),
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

pub(super) fn row_to_summary_entry(row: &Value) -> Value {
    let entry_date = row.get("entry_date").and_then(|v| v.as_str()).unwrap_or("");
    let entry_day: String = entry_date.chars().take(10).collect();
    json!({
        "id": row.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
        "client_id": row.get("client_id").and_then(|v| v.as_i64()).unwrap_or(0),
        "entry_type": row.get("entry_type").and_then(|v| v.as_str()).unwrap_or(""),
        "direction": row.get("direction").and_then(|v| v.as_str()).unwrap_or(""),
        "amount_minor": row.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0),
        "currency": row.get("currency").and_then(|v| v.as_str()).unwrap_or(""),
        "entry_date": entry_day,
        "due_date": row.get("due_date").and_then(|v| v.as_str()),
        "reference_no": row.get("reference_no").and_then(|v| v.as_str()).unwrap_or(""),
        "related_entry_id": row.get("related_entry_id").and_then(|v| v.as_i64()),
        "status": row.get("status").and_then(|v| v.as_str()).unwrap_or("active"),
    })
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
    let clients_fut = async {
        let clients_sql = "SELECT id, name, phone, contact_name, meta_json, credit_days, credit_limit_minor FROM clients WHERE org_id = ?";
        let c_stmt = db.prepare(clients_sql).await?;
        let mut c_rows = c_stmt.query([LibsqlValue::Integer(org_id)]).await?;

        let mut clients = Vec::new();
        while let Some(r) = c_rows.next().await? {
            clients.push(row_to_json(&r)?);
        }
        Ok::<Vec<Value>, AppError>(clients)
    };

    let entries_fut = async {
        let entries_sql = "SELECT id, client_id, entry_type, direction, amount_minor, currency, entry_date, due_date, reference_no, related_entry_id, status FROM account_entries WHERE org_id = ? AND status = 'active'";
        let e_stmt = db.prepare(entries_sql).await?;
        let mut e_rows = e_stmt.query([LibsqlValue::Integer(org_id)]).await?;

        let mut by_client: std::collections::HashMap<i64, Vec<Value>> =
            std::collections::HashMap::new();
        while let Some(r) = e_rows.next().await? {
            let entry = row_to_summary_entry(&row_to_json(&r)?);
            let cid = entry.get("client_id").and_then(|v| v.as_i64()).unwrap_or(0);
            by_client.entry(cid).or_default().push(entry);
        }
        Ok::<std::collections::HashMap<i64, Vec<Value>>, AppError>(by_client)
    };

    let ((currency, _), today, clients, by_client) = tokio::try_join!(
        org_settings(db, org_id),
        org_today(db, org_id),
        clients_fut,
        entries_fut,
    )?;

    let mut accounts = Vec::new();
    let mut total_owed_minor = 0i64;
    let mut customers_owing = 0i64;
    let mut total_overdue_minor = 0i64;
    let mut overdue_accounts_count = 0i64;
    let mut customers_over_limit = 0i64;

    for client in &clients {
        let cid = client["id"].as_i64().unwrap_or(0);
        let name = client.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let phone = client.get("phone").and_then(|v| v.as_str()).unwrap_or("");
        let contact = client
            .get("contact_name")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let meta = parse_json_value(client.get("meta_json"), json!({}));
        let is_walk_in = meta
            .get("walk_in")
            .and_then(|v| v.as_bool().or_else(|| v.as_i64().map(|n| n != 0)))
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
        if overdue_amt > 0 {
            overdue_accounts_count += 1;
        }
        if is_over {
            customers_over_limit += 1;
        }

        let account_code = format_account_code(cid);
        let search_text = format!("{} {} {} {}", account_code, name, phone, contact).to_lowercase();
        accounts.push(json!({
            "client_id": cid,
            "account_code": account_code,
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
            let bal = a["balance_minor"].as_i64().unwrap_or(0);
            let ov = a["overdue_minor"].as_i64().unwrap_or(0);
            if !include_walk_in && a["_walk_in"].as_bool().unwrap_or(false) && bal == 0 && ov == 0 {
                return false;
            }
            if only_owing && bal <= 0 {
                return false;
            }
            if overdue && ov <= 0 {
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
    let safe_limit = limit.max(1) as usize;
    let safe_offset = offset.max(0) as usize;
    let start = safe_offset.min(total);
    let end = start.saturating_add(safe_limit).min(total);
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
            "overdue_accounts_count": overdue_accounts_count,
            "customers_over_limit": customers_over_limit,
        }
    }))
}

pub async fn get_customer_accounts_overview(
    db: &Connection,
    org_id: i64,
    days: i64,
) -> Result<Value, AppError> {
    let ((currency, _), as_of) = tokio::try_join!(org_settings(db, org_id), org_today(db, org_id))?;

    let start_date = add_days(&as_of, -(days - 1));
    let next_day = add_days(&as_of, 1);

    let as_of_ym: String = as_of.chars().take(7).collect();
    let month_start = format!("{}-01", as_of_ym);
    let next_ym: String = add_days(&month_start, 31).chars().take(7).collect();
    let next_month_start = format!("{}-01", next_ym);

    let accounts_fut =
        list_customer_accounts(db, org_id, None, false, false, true, 10000, 0, false);

    let trend_fut = async {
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
        Ok::<std::collections::BTreeMap<String, (i64, i64)>, AppError>(trend_by_day)
    };

    let month_fut = async {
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
        Ok::<(i64, i64, i64, i64), AppError>((
            month_sales,
            month_sales_count,
            month_received,
            month_pay_count,
        ))
    };

    let recent_fut = async {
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
                "entry_date": edate.chars().take(10).collect::<String>(),
                "reference_no": ref_no.unwrap_or_default(),
                "status": st.unwrap_or_else(|| "active".to_string()),
            }));
        }
        Ok::<Vec<Value>, AppError>(recent)
    };

    let (
        list_res,
        trend_by_day,
        (month_sales, month_sales_count, month_received, month_pay_count),
        recent,
    ) = tokio::try_join!(accounts_fut, trend_fut, month_fut, recent_fut)?;

    let summary = list_res["summary"].clone();
    let accounts = list_res["data"].as_array().cloned().unwrap_or_default();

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

    Ok(json!({
        "currency": currency,
        "as_of": as_of,
        "totals": {
            "owed_minor": summary["total_owed_minor"],
            "overdue_minor": summary["overdue_minor"],
            "overdue_accounts_count": summary["overdue_accounts_count"],
            "customers_owing": summary["customers_owing"],
            "customers_over_limit": summary["customers_over_limit"],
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
