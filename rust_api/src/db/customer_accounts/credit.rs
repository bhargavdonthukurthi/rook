use super::*;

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
    let over_by = limit_minor.map(|l| (balance + amount_minor - l).max(0));

    Ok(json!({
        "limit_minor": limit_minor,
        "balance_minor": balance,
        "balance_after_minor": balance + amount_minor,
        "over_by_minor": over_by,
        "policy": policy,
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
        db.execute(
            "UPDATE clients SET credit_days = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
            [
                days_opt
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(client_id),
            ],
        )
        .await?;
    }
    if let Some(limit_opt) = payload.credit_limit_minor {
        db.execute(
            "UPDATE clients SET credit_limit_minor = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
            [
                limit_opt
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(client_id),
            ],
        )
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
