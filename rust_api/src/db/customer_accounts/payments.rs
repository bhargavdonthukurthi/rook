use super::*;

pub async fn record_payment(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    client_id: i64,
    payload: AccountPaymentPayload,
    role: Option<&str>,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let result =
        record_payment_in_transaction(&tx, org_id, user_id, client_id, payload, role).await?;
    tx.commit().await?;
    Ok(result)
}

async fn record_payment_in_transaction(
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
    while c_rows.next().await?.is_some() {}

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
        let exists = {
            let chk = db
                .prepare("SELECT 1 FROM account_reference_reservations WHERE org_id = ? AND reference_no = ?")
                .await?;
            let mut rows = chk
                .query([
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Text(r.trim().to_string()),
                ])
                .await?;
            let found = rows.next().await?.is_some();
            while rows.next().await?.is_some() {}
            found
        };
        if exists {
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
    db.execute(
        ins_sql,
        [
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
        ],
    )
    .await?;

    let pid = db.last_insert_rowid();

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
