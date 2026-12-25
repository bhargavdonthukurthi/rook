use super::*;
use std::str::FromStr;

/// Resolves today's YYYY-MM-DD in the given IANA timezone name, falling back to UTC if missing/invalid.
/// Returns `(date_yyyy_mm_dd, effective_timezone, is_valid)`.
pub fn org_today_for_tz(raw_tz: Option<&str>) -> (String, String, bool) {
    let trimmed = raw_tz.map(str::trim).unwrap_or("");
    if !trimmed.is_empty()
        && let Ok(tz) = chrono_tz::Tz::from_str(trimmed)
    {
        let date = Utc::now().with_timezone(&tz).format("%Y-%m-%d").to_string();
        return (date, trimmed.to_string(), true);
    }
    if !trimmed.is_empty() {
        tracing::warn!(
            timezone = trimmed,
            "Invalid organization timezone configured; falling back to UTC"
        );
    }
    (
        Utc::now().format("%Y-%m-%d").to_string(),
        "UTC".to_string(),
        false,
    )
}

pub async fn org_today_with_tz(
    db: &Connection,
    org_id: i64,
) -> Result<(String, String, bool), AppError> {
    let mut raw_tz: Option<String> = None;
    if let Ok(stmt) = db.prepare("SELECT timezone FROM orgs WHERE id = ?").await
        && let Ok(mut rows) = stmt.query([LibsqlValue::Integer(org_id)]).await
        && let Ok(Some(r)) = rows.next().await
    {
        raw_tz = r.get::<Option<String>>(0).ok().flatten();
    }
    Ok(org_today_for_tz(raw_tz.as_deref()))
}

pub async fn org_today_naive(db: &Connection, org_id: i64) -> Result<NaiveDate, AppError> {
    let (date_str, _, _) = org_today_with_tz(db, org_id).await?;
    NaiveDate::parse_from_str(&date_str, "%Y-%m-%d").or_else(|_| Ok(Utc::now().date_naive()))
}

pub async fn org_today(db: &Connection, org_id: i64) -> Result<String, AppError> {
    let (date_str, _, _) = org_today_with_tz(db, org_id).await?;
    Ok(date_str)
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
        while rows.next().await?.is_some() {}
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
    if prefix.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Reference prefix cannot be empty".to_string(),
        ));
    }
    let prefix_len = prefix.chars().count() as i64;
    let substr_idx = prefix_len + 1;

    let stmt = db
        .prepare(
            "SELECT MAX(CAST(SUBSTR(reference_no, ?) AS INTEGER)) AS n \
         FROM account_reference_reservations WHERE org_id = ? \
         AND SUBSTR(reference_no, 1, ?) = ? AND SUBSTR(reference_no, ?) <> '' \
         AND SUBSTR(reference_no, ?) NOT GLOB '*[^0-9]*'",
        )
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(substr_idx),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(prefix_len),
            LibsqlValue::Text(prefix.to_string()),
            LibsqlValue::Integer(substr_idx),
            LibsqlValue::Integer(substr_idx),
        ])
        .await?;

    let max_n = if let Some(r) = rows.next().await? {
        let val = r.get::<Option<i64>>(0)?.unwrap_or(0).max(0);
        while rows.next().await?.is_some() {}
        val
    } else {
        0
    };

    let next = max_n
        .checked_add(1)
        .ok_or_else(|| AppError::Conflict("Account reference sequence is exhausted".to_string()))?;
    Ok(format!("{}{:06}", prefix, next))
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
    let prefix_res = if let Some(r) = rows.next().await?
        && let Some(p) = r.get::<Option<String>>(0)?
        && !p.is_empty()
    {
        Some(p)
    } else {
        None
    };
    while rows.next().await?.is_some() {}
    if let Some(p) = prefix_res {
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
    let found = if let Some(r) = rows.next().await? {
        let id: i64 = r.get(0)?;
        let name: String = r.get(1)?;
        Some(json!({ "client_id": id, "name": name }))
    } else {
        None
    };
    while rows.next().await?.is_some() {}
    if let Some(f) = found {
        return Ok(f);
    }

    let ins_sql = "INSERT INTO clients (org_id, name, status, meta_json) VALUES (?, 'Walk-in customer', 'Active', ?)";
    db.execute(
        ins_sql,
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(json!({ "walk_in": true }).to_string()),
        ],
    )
    .await?;

    let client_id = db.last_insert_rowid();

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

pub async fn lookup_idempotency_key(
    db: &Connection,
    org_id: i64,
    principal: &str,
    idem_key: &str,
    request_hash: &str,
) -> Result<Option<Value>, AppError> {
    let stmt = db
        .prepare(
            "SELECT request_hash, response_json FROM idempotency_keys \
             WHERE org_id = ? AND principal = ? AND idem_key = ?",
        )
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(principal.to_string()),
            LibsqlValue::Text(idem_key.to_string()),
        ])
        .await?;
    let found = match rows.next().await? {
        Some(r) => Some((r.get::<String>(0)?, r.get::<Option<String>>(1)?)),
        None => None,
    };
    while rows.next().await?.is_some() {}

    let Some((stored_hash, resp_str)) = found else {
        return Ok(None);
    };
    if stored_hash != request_hash {
        return Err(AppError::UnprocessableEntity(
            "This Idempotency-Key was already used with a different request".to_string(),
        ));
    }
    match resp_str {
        Some(s) if !s.trim().is_empty() => {
            let parsed = serde_json::from_str::<Value>(&s).map_err(|e| {
                AppError::Internal(format!("Corrupt stored idempotency response: {}", e))
            })?;
            Ok(Some(parsed))
        }
        _ => Ok(None),
    }
}
