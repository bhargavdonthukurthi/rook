use super::*;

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

    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;

    let prefix = prefix_for(&tx, org_id, "RETURN").await?;
    let return_ref = next_reference(&tx, org_id, &prefix).await?;

    let ins_sql = r#"
        INSERT INTO account_entries (
            org_id, client_id, entry_type, direction, amount_minor, currency,
            entry_date, due_date, reference_no, method, note, items_json,
            tax_minor, meta_json, created_by_user_id
        ) VALUES (?, ?, 'RETURN', 'CREDIT', ?, ?, ?, NULL, ?, '', ?, ?, 0, NULL, ?)
    "#;
    tx.execute(
        ins_sql,
        [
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
        ],
    )
    .await?;

    let return_id = tx.last_insert_rowid();

    emit_event(
        &tx,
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

    retail_stock::stage_return_restock_tx(
        &tx,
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
        let ref_ref = next_reference(&tx, org_id, ref_prefix).await?;
        let ref_method = payload.refund_method.unwrap_or_else(|| "cash".to_string());

        let ins_ref = r#"
            INSERT INTO account_entries (
                org_id, client_id, entry_type, direction, amount_minor, currency,
                entry_date, due_date, reference_no, method, note, items_json,
                related_entry_id, created_by_user_id
            ) VALUES (?, ?, 'REFUND', 'DEBIT', ?, ?, ?, NULL, ?, ?, 'Refund for return', '[]', ?, ?)
        "#;
        tx.execute(
            ins_ref,
            [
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
            ],
        )
        .await?;

        let rid = tx.last_insert_rowid();
        refund_id = Some(rid);

        tx.execute(
            "UPDATE account_entries SET related_entry_id = ? WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Integer(rid),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(return_id),
            ],
        )
        .await?;

        emit_event(
            &tx,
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

    tx.commit().await?;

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
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let result =
        set_opening_balance_in_transaction(&tx, org_id, user_id, client_id, payload).await?;
    tx.commit().await?;
    Ok(result)
}

async fn set_opening_balance_in_transaction(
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
    while c_rows.next().await?.is_some() {}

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
    while ex_rows.next().await?.is_some() {}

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
    db.execute(
        ins_sql,
        [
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
        ],
    )
    .await?;

    let oid = db.last_insert_rowid();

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
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let result =
        record_account_adjustment_in_transaction(&tx, org_id, user_id, client_id, payload).await?;
    tx.commit().await?;
    Ok(result)
}

async fn record_account_adjustment_in_transaction(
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
    while c_rows.next().await?.is_some() {}

    check_date(&payload.entry_date)?;
    let dir = payload.direction.trim().to_uppercase();
    if dir != "DEBIT" && dir != "CREDIT" {
        return Err(AppError::UnprocessableEntity(
            "direction must be DEBIT or CREDIT".to_string(),
        ));
    }
    if payload.amount_minor <= 0 {
        return Err(AppError::UnprocessableEntity(
            "amount_minor must be greater than 0".to_string(),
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
    db.execute(
        ins_sql,
        [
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
        ],
    )
    .await?;

    let aid = db.last_insert_rowid();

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
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let result = record_refund_in_transaction(&tx, org_id, user_id, client_id, payload).await?;
    tx.commit().await?;
    Ok(result)
}

async fn record_refund_in_transaction(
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
    while c_rows.next().await?.is_some() {}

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
        while r_rows.next().await?.is_some() {}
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
    db.execute(
        ins_sql,
        [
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
        ],
    )
    .await?;

    let rfid = db.last_insert_rowid();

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
    let today = org_today(db, org_id).await?;
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;

    let check_sql = "SELECT id, client_id, entry_type, direction, amount_minor, reference_no, status, related_entry_id FROM account_entries WHERE org_id = ? AND id = ?";
    let row = {
        let stmt = tx.prepare(check_sql).await?;
        let mut rows = stmt
            .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(entry_id)])
            .await?;
        match rows.next().await? {
            Some(r) => row_to_json(&r)?,
            None => return Err(AppError::ResourceNotFound),
        }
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
            let rel_row = {
                let rel_check = tx
                    .prepare(
                        "SELECT id, status, related_entry_id FROM account_entries WHERE org_id = ? AND id = ? AND entry_type = ?",
                    )
                    .await?;
                let mut rel_rows = rel_check
                    .query([
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(rel_id),
                        LibsqlValue::Text(cascade_type.to_string()),
                    ])
                    .await?;
                rel_rows.next().await?
            };
            if let Some(rel_r) = rel_row {
                let rel_st: String = rel_r.get(1)?;
                let back_link: Option<i64> = rel_r.get(2)?;
                if rel_st == "active" && back_link == Some(entry_id) {
                    tx.execute(
                        "UPDATE account_entries SET status = 'void', void_reason = ?, voided_at = datetime('now'), updated_at = datetime('now') WHERE org_id = ? AND id = ? AND status = 'active'",
                        [
                            LibsqlValue::Text(payload.reason.trim().to_string()),
                            LibsqlValue::Integer(org_id),
                            LibsqlValue::Integer(rel_id),
                        ],
                    )
                    .await?;
                    also_voided = Some(rel_id);
                }
            }
        }
    }

    if entry_type == "SALE" || entry_type == "RETURN" {
        retail_stock::stage_void_restore_tx(&tx, org_id, entry_id, &today, user_id).await?;
    }

    let voided = tx
        .execute(
            "UPDATE account_entries SET status = 'void', void_reason = ?, voided_at = datetime('now'), updated_at = datetime('now') WHERE org_id = ? AND id = ? AND status = 'active'",
            [
                LibsqlValue::Text(payload.reason.trim().to_string()),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(entry_id),
            ],
        )
        .await?;
    if voided != 1 {
        return Err(AppError::Conflict("This entry is already void".to_string()));
    }

    emit_event(
        &tx,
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

    tx.commit().await?;

    let all_entries = client_entries(db, org_id, client_id).await?;
    let comp = compute_statement(&all_entries, &today);
    let view = comp
        .entries
        .iter()
        .find(|e| e["id"] == json!(entry_id))
        .map(entry_view);
    view.ok_or(AppError::ResourceNotFound)
}
