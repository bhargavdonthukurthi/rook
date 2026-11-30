use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Debug, Deserialize)]
pub struct OpenShiftPayload {
    #[serde(default)]
    pub opening_float_minor: i64,
    #[serde(default)]
    pub outlet: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CloseShiftPayload {
    pub closing_cash_minor: i64,
    #[serde(default)]
    pub note: Option<String>,
}

async fn cash_activity_since(
    db: &Connection,
    org_id: i64,
    opened_at: &str,
) -> Result<(i64, i64), AppError> {
    let stmt = db
        .prepare(
            r#"SELECT
                COALESCE(SUM(CASE WHEN entry_type = 'PAYMENT' THEN amount_minor ELSE 0 END), 0) AS cash_in,
                COALESCE(SUM(CASE WHEN entry_type = 'REFUND' THEN amount_minor ELSE 0 END), 0) AS cash_out
               FROM account_entries
               WHERE org_id = ? AND voided_at IS NULL AND LOWER(COALESCE(method, '')) = 'cash' AND created_at >= ?"#,
        )
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(opened_at.to_string()),
        ])
        .await?;
    let (cash_in, cash_out) = if let Some(row) = rows.next().await? {
        (
            row.get::<i64>(0).unwrap_or(0),
            row.get::<i64>(1).unwrap_or(0),
        )
    } else {
        (0, 0)
    };
    while rows.next().await?.is_some() {}
    Ok((cash_in, cash_out))
}

pub async fn list_shifts(
    db: &Connection,
    org_id: i64,
    user_id: i64,
) -> Result<Value, AppError> {
    let active_stmt = db
        .prepare(
            "SELECT * FROM pos_shifts WHERE org_id = ? AND user_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1",
        )
        .await?;
    let mut active_rows = active_stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(user_id)])
        .await?;
    let mut active_shift: Option<Value> = None;
    if let Some(row) = active_rows.next().await? {
        let mut s = row_to_json(&row)?;
        let opened_at = s["opened_at"].as_str().unwrap_or("").to_string();
        let opening = s["opening_float_minor"].as_i64().unwrap_or(0);
        let (cash_in, cash_out) = cash_activity_since(db, org_id, &opened_at).await?;
        s["cash_sales_minor"] = json!(cash_in);
        s["cash_refunds_minor"] = json!(cash_out);
        s["expected_cash_minor"] = json!(opening + cash_in - cash_out);
        active_shift = Some(s);
    }
    while active_rows.next().await?.is_some() {}

    let hist_stmt = db
        .prepare(
            "SELECT * FROM pos_shifts WHERE org_id = ? ORDER BY id DESC LIMIT 25",
        )
        .await?;
    let mut hist_rows = hist_stmt.query([LibsqlValue::Integer(org_id)]).await?;
    let mut history = Vec::new();
    while let Some(row) = hist_rows.next().await? {
        history.push(row_to_json(&row)?);
    }

    Ok(json!({
        "active_shift": active_shift,
        "history": history,
    }))
}

pub async fn open_shift(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payload: OpenShiftPayload,
) -> Result<Value, AppError> {
    if payload.opening_float_minor < 0 {
        return Err(AppError::UnprocessableEntity(
            "opening_float_minor cannot be negative".to_string(),
        ));
    }
    let chk = db
        .prepare("SELECT id FROM pos_shifts WHERE org_id = ? AND user_id = ? AND status = 'open' LIMIT 1")
        .await?;
    let mut rows = chk
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(user_id)])
        .await?;
    let exists = rows.next().await?.is_some();
    while rows.next().await?.is_some() {}
    if exists {
        return Err(AppError::Conflict(
            "An open shift already exists for this cashier".to_string(),
        ));
    }

    let outlet = payload.outlet.as_deref().unwrap_or("").trim().to_string();
    let note = payload.note.as_deref().unwrap_or("").trim().to_string();
    db.execute(
        r#"INSERT INTO pos_shifts (org_id, user_id, outlet, status, opening_float_minor, note)
           VALUES (?, ?, ?, 'open', ?, ?)"#,
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text(outlet),
            LibsqlValue::Integer(payload.opening_float_minor),
            LibsqlValue::Text(note),
        ],
    )
    .await?;
    let sid = db.last_insert_rowid();
    let _ = emit_event(
        db,
        org_id,
        "pos.shift_opened",
        "pos_shifts",
        sid,
        Some(&json!({ "opening_float_minor": payload.opening_float_minor })),
        Some(user_id),
    )
    .await;

    list_shifts(db, org_id, user_id).await
}

pub async fn close_shift(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    shift_id: i64,
    payload: CloseShiftPayload,
) -> Result<Value, AppError> {
    if payload.closing_cash_minor < 0 {
        return Err(AppError::UnprocessableEntity(
            "closing_cash_minor cannot be negative".to_string(),
        ));
    }
    let stmt = db
        .prepare("SELECT * FROM pos_shifts WHERE org_id = ? AND id = ?")
        .await?;
    let mut rows = stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(shift_id)])
        .await?;
    let row = rows.next().await?.ok_or(AppError::NotFound)?;
    let shift = row_to_json(&row)?;
    while rows.next().await?.is_some() {}

    if shift["status"].as_str() != Some("open") {
        return Err(AppError::Conflict("Shift is already closed".to_string()));
    }

    let opened_at = shift["opened_at"].as_str().unwrap_or("");
    let opening = shift["opening_float_minor"].as_i64().unwrap_or(0);
    let (cash_in, cash_out) = cash_activity_since(db, org_id, opened_at).await?;
    let expected = opening + cash_in - cash_out;
    let variance = payload.closing_cash_minor - expected;
    let note = payload
        .note
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| shift["note"].as_str().unwrap_or("").to_string());

    db.execute(
        r#"UPDATE pos_shifts
           SET status = 'closed', closing_cash_minor = ?, expected_cash_minor = ?, variance_minor = ?, note = ?, closed_at = datetime('now')
           WHERE org_id = ? AND id = ?"#,
        [
            LibsqlValue::Integer(payload.closing_cash_minor),
            LibsqlValue::Integer(expected),
            LibsqlValue::Integer(variance),
            LibsqlValue::Text(note),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(shift_id),
        ],
    )
    .await?;

    let _ = emit_event(
        db,
        org_id,
        "pos.shift_closed",
        "pos_shifts",
        shift_id,
        Some(&json!({
            "expected_cash_minor": expected,
            "closing_cash_minor": payload.closing_cash_minor,
            "variance_minor": variance,
        })),
        Some(user_id),
    )
    .await;

    list_shifts(db, org_id, user_id).await
}
