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

    let mut client_ids = std::collections::BTreeSet::new();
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

        client_ids.insert(client_id);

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
            "settles": [],
        }));
    }

    let today = org_today(db, org_id).await?;
    let client_ids: Vec<i64> = client_ids.into_iter().collect();
    let mut settles_by_id = std::collections::HashMap::new();
    for batch in client_ids.chunks(200) {
        let placeholders = vec!["?"; batch.len()].join(", ");
        let sql = format!(
            "SELECT * FROM account_entries WHERE org_id = ? AND client_id IN ({placeholders}) ORDER BY client_id, entry_date, id"
        );
        let mut batch_params = vec![LibsqlValue::Integer(org_id)];
        batch_params.extend(batch.iter().copied().map(LibsqlValue::Integer));
        let mut entry_rows = db.query(&sql, batch_params).await?;
        let mut by_client: std::collections::HashMap<i64, Vec<Value>> =
            std::collections::HashMap::new();
        while let Some(row) = entry_rows.next().await? {
            let entry = row_to_entry(&row_to_json(&row)?);
            let client_id = entry["client_id"].as_i64().ok_or_else(|| {
                AppError::Internal("Account entry is missing its client ID".to_string())
            })?;
            by_client.entry(client_id).or_default().push(entry);
        }
        for entries in by_client.values() {
            for entry in compute_statement(entries, &today).entries {
                if let Some(id) = entry.get("id").and_then(Value::as_i64)
                    && let Some(settles) = entry.get("settles")
                {
                    settles_by_id.insert(id, settles.clone());
                }
            }
        }
    }
    for payment in &mut list {
        if let Some(settles) = payment["id"]
            .as_i64()
            .and_then(|id| settles_by_id.remove(&id))
        {
            payment["settles"] = settles;
        }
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

async fn refresh_account_summary(
    db: &Connection,
    org_id: i64,
    client_id: i64,
    currency: &str,
    today: &str,
) -> Result<(), AppError> {
    let mut clients = db
        .query(
            "SELECT id, name, phone, contact_name, meta_json, credit_days, credit_limit_minor FROM clients WHERE org_id = ? AND id = ?",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(client_id)],
        )
        .await?;
    let client = match clients.next().await? {
        Some(row) => row_to_json(&row)?,
        None => {
            db.execute(
                "DELETE FROM customer_account_dirty WHERE org_id = ? AND client_id = ?",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(client_id),
                ],
            )
            .await?;
            return Ok(());
        }
    };
    while clients.next().await?.is_some() {}
    drop(clients);

    let mut rows = db
        .query(
            "SELECT id, client_id, entry_type, direction, amount_minor, currency, entry_date, due_date, reference_no, related_entry_id, status FROM account_entries WHERE org_id = ? AND client_id = ? AND status = 'active'",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(client_id)],
        )
        .await?;
    let mut entries = Vec::new();
    while let Some(row) = rows.next().await? {
        entries.push(row_to_summary_entry(&row_to_json(&row)?));
    }
    drop(rows);
    let statement = compute_statement(&entries, today);
    let next_due = statement
        .entries
        .iter()
        .filter(|entry| {
            entry["currency"].as_str() == Some(currency)
                && entry["remaining_minor"].as_i64().unwrap_or(0) > 0
        })
        .filter_map(|entry| entry["due_date"].as_str())
        .filter(|due| !due.is_empty() && *due >= today)
        .min()
        .map(str::to_string);
    let totals = statement
        .currencies
        .get(currency)
        .cloned()
        .unwrap_or(json!({
            "balance_minor": 0, "overdue_minor": 0, "oldest_overdue_days": 0,
            "last_payment_date": Value::Null, "last_entry_date": Value::Null
        }));
    let balance = totals["balance_minor"].as_i64().unwrap_or(0);
    let overdue = totals["overdue_minor"].as_i64().unwrap_or(0);
    let name = client["name"].as_str().unwrap_or("");
    let phone = client["phone"].as_str().unwrap_or("");
    let contact = client["contact_name"].as_str().unwrap_or("");
    let meta = parse_json_value(client.get("meta_json"), json!({}));
    let walk_in = meta
        .get("walk_in")
        .and_then(|v| v.as_bool().or_else(|| v.as_i64().map(|n| n != 0)))
        .unwrap_or(false);
    let credit_limit = client["credit_limit_minor"].as_i64();
    let over_limit = credit_limit.map(|limit| balance > limit).unwrap_or(false);
    let code = format_account_code(client_id);
    let search = format!("{code} {name} {phone} {contact}").to_lowercase();
    let data = json!({
        "client_id": client_id,
        "account_code": code,
        "name": name,
        "phone": phone,
        "balance_minor": balance,
        "overdue_minor": overdue,
        "oldest_overdue_days": totals["oldest_overdue_days"].as_i64().unwrap_or(0),
        "last_payment_date": totals["last_payment_date"].as_str(),
        "last_entry_date": totals["last_entry_date"].as_str(),
        "credit_days": client["credit_days"].as_i64(),
        "credit_limit_minor": credit_limit,
        "credit_used_minor": balance.max(0),
        "credit_available_minor": credit_limit.map(|limit| limit - balance),
        "over_limit": over_limit,
    });
    let serialized = serde_json::to_string(&data).map_err(|error| {
        AppError::Internal(format!("Account summary serialization failed: {error}"))
    })?;
    db.execute(
        "INSERT INTO customer_account_summary (org_id, client_id, computed_date, next_due_date, balance_minor, overdue_minor, over_limit, walk_in, search_text, name_lower, data_json) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) \
         ON CONFLICT(org_id, client_id) DO UPDATE SET computed_date = excluded.computed_date, next_due_date = excluded.next_due_date, balance_minor = excluded.balance_minor, overdue_minor = excluded.overdue_minor, over_limit = excluded.over_limit, walk_in = excluded.walk_in, search_text = excluded.search_text, name_lower = excluded.name_lower, data_json = excluded.data_json",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
            LibsqlValue::Text(today.to_string()),
            next_due.map(LibsqlValue::Text).unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(balance),
            LibsqlValue::Integer(overdue),
            LibsqlValue::Integer(i64::from(over_limit)),
            LibsqlValue::Integer(i64::from(walk_in)),
            LibsqlValue::Text(search),
            LibsqlValue::Text(name.to_lowercase()),
            LibsqlValue::Text(serialized),
        ],
    )
    .await?;
    db.execute(
        "DELETE FROM customer_account_dirty WHERE org_id = ? AND client_id = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ],
    )
    .await?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn refresh_dirty_summaries(
    tx: &libsql::Transaction,
    org_id: i64,
    currency: &str,
    today: &str,
) -> Result<(), AppError> {
    loop {
        let mut rows = tx
            .query(
                "SELECT client_id FROM customer_account_dirty WHERE org_id = ? \
                 UNION SELECT client_id FROM customer_account_summary \
                 WHERE org_id = ? AND (computed_date > ? OR (computed_date < ? AND (overdue_minor > 0 OR next_due_date < ?))) LIMIT 200",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Text(today.to_string()),
                    LibsqlValue::Text(today.to_string()),
                    LibsqlValue::Text(today.to_string()),
                ],
            )
            .await?;
        let mut pending = Vec::new();
        while let Some(row) = rows.next().await? {
            pending.push(row.get::<i64>(0)?);
        }
        drop(rows);
        if pending.is_empty() {
            break;
        }
        for id in pending {
            refresh_account_summary(tx, org_id, id, currency, today).await?;
        }
    }
    Ok(())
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
    sort: Option<&str>,
) -> Result<Value, AppError> {
    let order_by = match sort.map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("balance_desc") => "balance_minor DESC, name_lower ASC, client_id ASC",
        Some("balance_asc") => "balance_minor ASC, name_lower ASC, client_id ASC",
        Some("name_asc") => "name_lower ASC, client_id ASC",
        Some("name_desc") => "name_lower DESC, name_lower ASC, client_id ASC",
        Some("overdue_desc") => "overdue_minor DESC, name_lower ASC, client_id ASC",
        Some("overdue_asc") => "overdue_minor ASC, name_lower ASC, client_id ASC",
        Some("last_payment_desc") => {
            "CASE WHEN json_type(CASE WHEN json_valid(data_json) THEN data_json ELSE '{}' END, '$.last_payment_date') = 'text' THEN 0 ELSE 1 END ASC, \
             CASE WHEN json_type(CASE WHEN json_valid(data_json) THEN data_json ELSE '{}' END, '$.last_payment_date') = 'text' THEN json_extract(CASE WHEN json_valid(data_json) THEN data_json ELSE '{}' END, '$.last_payment_date') ELSE NULL END DESC, \
             name_lower ASC, client_id ASC"
        }
        Some("last_payment_asc") => {
            "CASE WHEN json_type(CASE WHEN json_valid(data_json) THEN data_json ELSE '{}' END, '$.last_payment_date') = 'text' THEN 0 ELSE 1 END ASC, \
             CASE WHEN json_type(CASE WHEN json_valid(data_json) THEN data_json ELSE '{}' END, '$.last_payment_date') = 'text' THEN json_extract(CASE WHEN json_valid(data_json) THEN data_json ELSE '{}' END, '$.last_payment_date') ELSE NULL END ASC, \
             name_lower ASC, client_id ASC"
        }
        Some(_) => {
            return Err(AppError::UnprocessableEntity(
                "sort must be one of: name_asc, name_desc, balance_asc, balance_desc, overdue_asc, overdue_desc, last_payment_asc, last_payment_desc".to_string(),
            ));
        }
    };
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let (currency, _) = org_settings(&tx, org_id).await?;
    let today = org_today(&tx, org_id).await?;

    refresh_dirty_summaries(&tx, org_id, &currency, &today).await?;

    let mut summary_rows = tx
        .query(
            "SELECT COALESCE(SUM(MAX(balance_minor, 0)), 0), COUNT(*) FILTER (WHERE balance_minor > 0), \
             COALESCE(SUM(overdue_minor), 0), COUNT(*) FILTER (WHERE overdue_minor > 0), COUNT(*) FILTER (WHERE over_limit = 1) \
             FROM customer_account_summary WHERE org_id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let summary = summary_rows.next().await?.ok_or_else(|| {
        AppError::Internal("Customer account summary query returned no row".to_string())
    })?;
    let summary = json!({
        "total_owed_minor": summary.get::<i64>(0)?,
        "customers_owing": summary.get::<i64>(1)?,
        "overdue_minor": summary.get::<i64>(2)?,
        "overdue_accounts_count": summary.get::<i64>(3)?,
        "customers_over_limit": summary.get::<i64>(4)?,
    });
    while summary_rows.next().await?.is_some() {}
    drop(summary_rows);

    let condition = "org_id = ? AND (? = 1 OR walk_in = 0 OR balance_minor != 0 OR overdue_minor != 0) \
                     AND (? = 0 OR balance_minor > 0) AND (? = 0 OR overdue_minor > 0) \
                     AND (? = 0 OR over_limit = 1) AND (? = '' OR INSTR(search_text, ?) > 0)";
    let search = q.unwrap_or("").trim().to_lowercase();
    let params = vec![
        LibsqlValue::Integer(org_id),
        LibsqlValue::Integer(i64::from(include_walk_in)),
        LibsqlValue::Integer(i64::from(only_owing)),
        LibsqlValue::Integer(i64::from(overdue)),
        LibsqlValue::Integer(i64::from(over_limit)),
        LibsqlValue::Text(search.clone()),
        LibsqlValue::Text(search),
    ];
    let mut count_rows = tx
        .query(
            &format!("SELECT COUNT(*) FROM customer_account_summary WHERE {condition}"),
            params.clone(),
        )
        .await?;
    let total = count_rows
        .next()
        .await?
        .ok_or_else(|| {
            AppError::Internal("Customer account count query returned no row".to_string())
        })?
        .get::<i64>(0)?;
    while count_rows.next().await?.is_some() {}
    drop(count_rows);
    let mut page_params = params;
    page_params.push(LibsqlValue::Integer(limit.max(1)));
    page_params.push(LibsqlValue::Integer(offset.max(0)));
    let mut rows = tx
        .query(
            &format!("SELECT data_json FROM customer_account_summary WHERE {condition} ORDER BY {order_by} LIMIT ? OFFSET ?"),
            page_params,
        )
        .await?;
    let mut page = Vec::new();
    while let Some(row) = rows.next().await? {
        let data = row.get::<String>(0)?;
        page.push(serde_json::from_str::<Value>(&data).map_err(|error| {
            AppError::Internal(format!("Invalid cached account summary: {error}"))
        })?);
    }
    drop(rows);
    tx.commit().await?;
    Ok(
        json!({ "data": page, "total": total, "limit": limit, "offset": offset, "summary": summary }),
    )
}

#[cfg(test)]
#[allow(clippy::too_many_arguments, dead_code)]
async fn list_customer_accounts_reference(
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
    get_customer_accounts_overview_scoped(db, org_id, days, false).await
}

pub async fn get_customer_accounts_overview_scoped(
    db: &Connection,
    org_id: i64,
    days: i64,
    operational: bool,
) -> Result<Value, AppError> {
    if operational {
        // Operational home: maintain dirty summaries & date rollover, run only LIMIT 1
        // existence probes for overdue/over-limit alerts and LIMIT 8 recent entries.
        // No org-wide SUM/COUNT totals, no trend/month aggregation, no full debtor ranking.
        let tx = db
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        let (currency, _) = org_settings(&tx, org_id).await?;
        let as_of = org_today(&tx, org_id).await?;
        refresh_dirty_summaries(&tx, org_id, &currency, &as_of).await?;

        let mut ov_rows = tx
            .query(
                "SELECT 1 FROM customer_account_summary WHERE org_id = ? AND overdue_minor > 0 LIMIT 1",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        let has_overdue = ov_rows.next().await?.is_some();
        drop(ov_rows);

        let mut ol_rows = tx
            .query(
                "SELECT 1 FROM customer_account_summary WHERE org_id = ? AND over_limit = 1 LIMIT 1",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        let has_over_limit = ol_rows.next().await?.is_some();
        drop(ol_rows);

        let recent_sql = r#"
            SELECT e.id, e.client_id, c.name AS client_name, e.entry_type, e.direction,
                   e.amount_minor, e.entry_date, e.reference_no, e.status
            FROM account_entries e
            JOIN clients c ON c.id = e.client_id AND c.org_id = e.org_id
            WHERE e.org_id = ?
            ORDER BY e.entry_date DESC, e.id DESC
            LIMIT 8
        "#;
        let rec_stmt = tx.prepare(recent_sql).await?;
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
        drop(rec_rows);
        tx.commit().await?;

        return Ok(json!({
            "scope": "operational",
            "currency": currency,
            "as_of": as_of,
            "has_overdue": has_overdue,
            "has_over_limit": has_over_limit,
            "totals": Value::Null,
            "trend": [],
            "top_debtors": [],
            "recent": recent,
        }));
    }

    let ((currency, _), as_of) = tokio::try_join!(org_settings(db, org_id), org_today(db, org_id))?;

    let start_date = add_days(&as_of, -(days - 1));
    let next_day = add_days(&as_of, 1);

    let as_of_ym: String = as_of.chars().take(7).collect();
    let month_start = format!("{}-01", as_of_ym);
    let next_ym: String = add_days(&month_start, 31).chars().take(7).collect();
    let next_month_start = format!("{}-01", next_ym);

    let list_res =
        list_customer_accounts(db, org_id, None, false, false, true, 5, 0, false, None).await?;

    let trend_fut = async {
        if operational {
            return Ok::<std::collections::BTreeMap<String, (i64, i64)>, AppError>(
                std::collections::BTreeMap::new(),
            );
        }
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
        if operational {
            return Ok::<(i64, i64, i64, i64), AppError>((0, 0, 0, 0));
        }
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

    let (trend_by_day, (month_sales, month_sales_count, month_received, month_pay_count), recent) =
        tokio::try_join!(trend_fut, month_fut, recent_fut)?;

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
        "scope": if operational { "operational" } else { "report" },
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

#[cfg(test)]
mod summary_cache_tests {
    use super::*;

    async fn assert_matches_reference(conn: &Connection) {
        for (q, owing, overdue, walk_in, over_limit, limit, offset) in [
            (None, false, false, false, false, 50, 0),
            (None, false, false, true, false, 1, 1),
            (None, true, false, true, false, 20, 0),
            (None, false, true, true, false, 20, 0),
            (None, false, false, true, true, 20, 0),
            (Some("ÉCOLE"), false, false, true, false, 20, 0),
            (Some("100002"), false, false, true, false, 20, 0),
        ] {
            let expected = list_customer_accounts_reference(
                conn, 1, q, owing, overdue, walk_in, limit, offset, over_limit,
            )
            .await
            .unwrap();
            let actual = list_customer_accounts(
                conn, 1, q, owing, overdue, walk_in, limit, offset, over_limit, None,
            )
            .await
            .unwrap();
            assert_eq!(actual, expected);
        }
    }

    #[tokio::test]
    async fn cached_pages_match_fifo_summaries_and_refresh_on_changes() {
        let db = libsql::Builder::new_local(":memory:")
            .build()
            .await
            .unwrap();
        let conn = db.connect().unwrap();
        crate::migrations::migrate(&conn).await.unwrap();
        conn.execute(
            "INSERT INTO orgs (id, slug, name, currency) VALUES (1, 'one', 'One', 'USD'), (2, 'two', 'Two', 'USD')",
            (),
        ).await.unwrap();
        conn.execute(
            "INSERT INTO clients (id, org_id, name, meta_json, credit_limit_minor) VALUES \
             (1, 1, 'École', '{}', 200), (2, 1, 'Beta', '{}', 1000), \
             (3, 1, 'Walk in', '{\"walk_in\":true}', NULL), (4, 2, 'Other', '{}', NULL)",
            (),
        )
        .await
        .unwrap();
        conn.execute(
            "INSERT INTO account_entries (id, org_id, client_id, entry_type, direction, amount_minor, currency, entry_date, due_date, related_entry_id, status) VALUES \
             (1, 1, 1, 'SALE', 'DEBIT', 500, 'USD', '2020-01-01', '2020-01-10', NULL, 'active'), \
             (2, 1, 1, 'PAYMENT', 'CREDIT', 100, 'USD', '2020-01-02', NULL, 1, 'active'), \
             (3, 1, 1, 'RETURN', 'CREDIT', 50, 'USD', '2020-01-03', NULL, NULL, 'active'), \
             (4, 1, 2, 'SALE', 'DEBIT', 150, 'USD', '2020-01-01', '2099-01-01', NULL, 'active'), \
             (5, 1, 2, 'SALE', 'DEBIT', 999, 'EUR', '2020-01-01', '2020-01-01', NULL, 'active'), \
             (6, 2, 4, 'SALE', 'DEBIT', 900, 'USD', '2020-01-01', '2020-01-01', NULL, 'active')",
            (),
        ).await.unwrap();
        assert_matches_reference(&conn).await;
        conn.execute(
            "UPDATE account_entries SET amount_minor = 400 WHERE id = 2",
            (),
        )
        .await
        .unwrap();
        conn.execute(
            "UPDATE clients SET name = 'Changed', credit_limit_minor = 5 WHERE id = 2",
            (),
        )
        .await
        .unwrap();
        assert_matches_reference(&conn).await;
        conn.execute(
            "UPDATE customer_account_summary SET computed_date = '2000-01-01' WHERE org_id = 1",
            (),
        )
        .await
        .unwrap();
        assert_matches_reference(&conn).await;
        conn.execute("UPDATE orgs SET currency = 'EUR' WHERE id = 1", ())
            .await
            .unwrap();
        assert_matches_reference(&conn).await;
        conn.execute("DELETE FROM clients WHERE id = 2", ())
            .await
            .unwrap();
        assert_matches_reference(&conn).await;

        conn.execute(
            "CREATE TRIGGER forbid_unchanged_summary_refresh BEFORE UPDATE ON customer_account_summary \
             WHEN OLD.org_id = 1 BEGIN SELECT RAISE(FAIL, 'unexpected refresh'); END",
            (),
        )
        .await
        .unwrap();
        conn.execute(
            "INSERT INTO account_entries (org_id, client_id, entry_type, direction, amount_minor, currency, entry_date) \
             VALUES (2, 4, 'SALE', 'DEBIT', 100, 'USD', '2020-01-01')",
            (),
        )
        .await
        .unwrap();
        assert_matches_reference(&conn).await;
        let mut plan = conn
            .query(
                "EXPLAIN QUERY PLAN SELECT data_json FROM customer_account_summary WHERE org_id = 1 ORDER BY balance_minor DESC, name_lower, client_id LIMIT 5",
                (),
            )
            .await
            .unwrap();
        let mut details = Vec::new();
        while let Some(row) = plan.next().await.unwrap() {
            details.push(row.get::<String>(3).unwrap());
        }
        assert!(
            details
                .iter()
                .any(|line| line.contains("idx_customer_summary_order")),
            "{details:?}"
        );
    }
}
