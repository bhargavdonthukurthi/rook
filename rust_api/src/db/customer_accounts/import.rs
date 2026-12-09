use super::*;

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
    if rows.is_empty() || rows.len() > 500 {
        return Err(AppError::UnprocessableEntity(
            "Customer import accepts 1 to 500 rows per request".to_string(),
        ));
    }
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
    let mut terms_set = 0i64;
    let mut errors: Vec<Value> = Vec::new();
    let warnings: Vec<Value> = Vec::new();
    let mut results: Vec<Value> = Vec::new();

    // Pre-validate every row before opening a write transaction so dry runs & invalid batches never partially mutate.
    struct ValidatedCustomerRow {
        idx: usize,
        name: String,
        phone: String,
        email: String,
        address: String,
        op_bal: Option<i64>,
        op_date: String,
        due_date: Option<String>,
        credit_days: Option<i64>,
        credit_limit: Option<i64>,
    }

    let mut validated: Vec<Option<ValidatedCustomerRow>> = Vec::with_capacity(rows.len());
    for (idx, r) in rows.iter().enumerate() {
        let name = r
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if name.is_empty() {
            errors.push(json!({
                "index": idx,
                "field": "name",
                "message": "Customer name is required",
            }));
            results.push(json!({
                "index": idx,
                "action": "error",
                "client_id": Value::Null,
                "balance_added": false,
            }));
            validated.push(None);
            continue;
        }

        let op_bal = r.get("opening_balance_minor").and_then(|v| v.as_i64());
        if let Some(b) = op_bal
            && b < 0
        {
            errors.push(json!({
                "index": idx,
                "field": "opening_balance_minor",
                "message": "Opening balance cannot be negative",
            }));
            results.push(json!({
                "index": idx,
                "action": "error",
                "client_id": Value::Null,
                "balance_added": false,
            }));
            validated.push(None);
            continue;
        }

        let credit_days = r.get("credit_days").and_then(|v| v.as_i64());
        if let Some(cd) = credit_days
            && !(0..=3650).contains(&cd)
        {
            errors.push(json!({
                "index": idx,
                "field": "credit_days",
                "message": "credit_days must be 0-3650",
            }));
            results.push(json!({
                "index": idx,
                "action": "error",
                "client_id": Value::Null,
                "balance_added": false,
            }));
            validated.push(None);
            continue;
        }

        let credit_limit = r.get("credit_limit_minor").and_then(|v| v.as_i64());
        if let Some(cl) = credit_limit
            && cl < 0
        {
            errors.push(json!({
                "index": idx,
                "field": "credit_limit_minor",
                "message": "credit_limit_minor cannot be negative",
            }));
            results.push(json!({
                "index": idx,
                "action": "error",
                "client_id": Value::Null,
                "balance_added": false,
            }));
            validated.push(None);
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
        let op_date = r
            .get("opening_date")
            .and_then(|v| v.as_str())
            .unwrap_or(&today)
            .to_string();
        let due_date = r
            .get("due_date")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        validated.push(Some(ValidatedCustomerRow {
            idx,
            name,
            phone,
            email,
            address,
            op_bal,
            op_date,
            due_date,
            credit_days,
            credit_limit,
        }));
    }

    if !dry_run && !errors.is_empty() {
        return Err(AppError::UnprocessableDetail(json!({
            "dry_run": false,
            "created": 0,
            "updated": 0,
            "skipped": 0,
            "balances": 0,
            "balance_total_minor": 0,
            "terms_set": 0,
            "errors": errors,
            "warnings": warnings,
            "results": results,
        })));
    }

    let mut tx_opt = if !dry_run {
        Some(
            db.transaction_with_behavior(libsql::TransactionBehavior::Immediate)
                .await?,
        )
    } else {
        None
    };

    for item in validated.into_iter().flatten() {
        let existing: Option<i64> = {
            let conn = tx_opt.as_deref().unwrap_or(db);
            let find_stmt = conn
                .prepare("SELECT id FROM clients WHERE org_id = ? AND LOWER(name) = ?")
                .await?;
            let mut find_rows = find_stmt
                .query([
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Text(item.name.to_lowercase()),
                ])
                .await?;
            match find_rows.next().await? {
                Some(ex) => Some(ex.get(0)?),
                None => None,
            }
        };

        let is_existing = existing.is_some();
        if let Some(cid) = existing {
            if duplicates == "skip" {
                skipped += 1;
                results.push(json!({
                    "index": item.idx,
                    "action": "skip",
                    "client_id": cid,
                    "balance_added": false,
                }));
                continue;
            }
            if let Some(ref tx) = tx_opt {
                let up_sql = "UPDATE clients SET phone = CASE WHEN phone = '' THEN ? ELSE phone END, email = CASE WHEN email = '' THEN ? ELSE email END, address = CASE WHEN address = '' THEN ? ELSE address END, credit_days = COALESCE(?, credit_days), credit_limit_minor = COALESCE(?, credit_limit_minor), updated_at = datetime('now') WHERE org_id = ? AND id = ?";
                tx.execute(
                    up_sql,
                    [
                        LibsqlValue::Text(item.phone),
                        LibsqlValue::Text(item.email),
                        LibsqlValue::Text(item.address),
                        item.credit_days
                            .map(LibsqlValue::Integer)
                            .unwrap_or(LibsqlValue::Null),
                        item.credit_limit
                            .map(LibsqlValue::Integer)
                            .unwrap_or(LibsqlValue::Null),
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(cid),
                    ],
                )
                .await?;
            }
            updated += 1;
            if item.credit_days.is_some() || item.credit_limit.is_some() {
                terms_set += 1;
            }
            let mut balance_added = false;
            if let Some(bal) = item.op_bal
                && bal > 0
            {
                balances += 1;
                balance_total += bal;
                balance_added = true;
                if let Some(ref tx) = tx_opt {
                    let ref_no = next_reference(tx, org_id, "OB-").await?;
                    let due = item.due_date.unwrap_or_else(|| {
                        add_days(&item.op_date, item.credit_days.unwrap_or(default_days))
                    });
                    tx.execute(
                        r#"
                            INSERT INTO account_entries (
                                org_id, client_id, entry_type, direction, amount_minor, currency,
                                entry_date, due_date, reference_no, method, note, items_json,
                                created_by_user_id
                            ) VALUES (?, ?, 'OPENING', 'DEBIT', ?, ?, ?, ?, ?, '', '', '[]', ?)
                        "#,
                        [
                            LibsqlValue::Integer(org_id),
                            LibsqlValue::Integer(cid),
                            LibsqlValue::Integer(bal),
                            LibsqlValue::Text(currency.clone()),
                            LibsqlValue::Text(item.op_date),
                            LibsqlValue::Text(due),
                            LibsqlValue::Text(ref_no),
                            user_id
                                .map(LibsqlValue::Integer)
                                .unwrap_or(LibsqlValue::Null),
                        ],
                    )
                    .await?;
                }
            }
            results.push(json!({
                "index": item.idx,
                "action": if is_existing { "update" } else { "create" },
                "client_id": cid,
                "balance_added": balance_added,
            }));
        } else {
            let cid: Option<i64> = if let Some(ref tx) = tx_opt {
                let ins_sql = "INSERT INTO clients (org_id, name, phone, email, address, status, credit_days, credit_limit_minor, meta_json) VALUES (?, ?, ?, ?, ?, 'Active', ?, ?, '{}')";
                tx.execute(
                    ins_sql,
                    [
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Text(item.name.clone()),
                        LibsqlValue::Text(item.phone),
                        LibsqlValue::Text(item.email),
                        LibsqlValue::Text(item.address),
                        item.credit_days
                            .map(LibsqlValue::Integer)
                            .unwrap_or(LibsqlValue::Null),
                        item.credit_limit
                            .map(LibsqlValue::Integer)
                            .unwrap_or(LibsqlValue::Null),
                    ],
                )
                .await?;
                Some(tx.last_insert_rowid())
            } else {
                None
            };
            created += 1;
            if item.credit_days.is_some() || item.credit_limit.is_some() {
                terms_set += 1;
            }
            let mut balance_added = false;
            if let Some(bal) = item.op_bal
                && bal > 0
            {
                balances += 1;
                balance_total += bal;
                balance_added = true;
                if let (Some(tx), Some(real_cid)) = (&tx_opt, cid) {
                    let ref_no = next_reference(tx, org_id, "OB-").await?;
                    let due = item.due_date.unwrap_or_else(|| {
                        add_days(&item.op_date, item.credit_days.unwrap_or(default_days))
                    });
                    tx.execute(
                        r#"
                            INSERT INTO account_entries (
                                org_id, client_id, entry_type, direction, amount_minor, currency,
                                entry_date, due_date, reference_no, method, note, items_json,
                                created_by_user_id
                            ) VALUES (?, ?, 'OPENING', 'DEBIT', ?, ?, ?, ?, ?, '', '', '[]', ?)
                        "#,
                        [
                            LibsqlValue::Integer(org_id),
                            LibsqlValue::Integer(real_cid),
                            LibsqlValue::Integer(bal),
                            LibsqlValue::Text(currency.clone()),
                            LibsqlValue::Text(item.op_date),
                            LibsqlValue::Text(due),
                            LibsqlValue::Text(ref_no),
                            user_id
                                .map(LibsqlValue::Integer)
                                .unwrap_or(LibsqlValue::Null),
                        ],
                    )
                    .await?;
                }
            }
            results.push(json!({
                "index": item.idx,
                "action": "create",
                "client_id": cid,
                "balance_added": balance_added,
            }));
        }
    }

    if let Some(tx) = tx_opt.take() {
        tx.commit().await?;
    }

    Ok(json!({
        "dry_run": dry_run,
        "created": created,
        "updated": updated,
        "skipped": skipped,
        "balances": balances,
        "balance_total_minor": balance_total,
        "terms_set": terms_set,
        "errors": errors,
        "warnings": warnings,
        "results": results,
    }))
}
