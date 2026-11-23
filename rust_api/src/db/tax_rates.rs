use crate::db::events::emit_event;
use crate::db::row::row_to_json;
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaxRatePayload {
    pub name: String,
    pub percent: f64,
    #[serde(default)]
    pub is_default: bool,
}

pub async fn list_tax_rates(conn: &Connection, org_id: i64) -> Result<Vec<JsonValue>, AppError> {
    let mut rows = conn
        .query(
            "SELECT * FROM tax_rates WHERE org_id = ? ORDER BY is_default DESC, name",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;

    let mut result = Vec::new();
    while let Some(row) = rows.next().await? {
        result.push(row_to_json(&row)?);
    }
    Ok(result)
}

pub async fn save_tax_rate(
    conn: &Connection,
    org_id: i64,
    payload: TaxRatePayload,
    tax_rate_id: Option<i64>,
    user_id: Option<i64>,
) -> Result<JsonValue, AppError> {
    if payload.is_default {
        conn.execute(
            "UPDATE tax_rates SET is_default = 0 WHERE org_id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    }

    let is_default_int = if payload.is_default { 1 } else { 0 };

    let target_id = match tax_rate_id {
        Some(id) => {
            // Check existence
            let mut check = conn
                .query(
                    "SELECT id FROM tax_rates WHERE org_id = ? AND id = ?",
                    [LibsqlValue::Integer(org_id), LibsqlValue::Integer(id)],
                )
                .await?;
            if check.next().await?.is_none() {
                return Err(AppError::CustomNotFound("Tax rate not found".to_string()));
            }

            conn.execute(
                "UPDATE tax_rates SET name = ?, percent = ?, is_default = ? WHERE org_id = ? AND id = ?",
                [
                    LibsqlValue::Text(payload.name.clone()),
                    LibsqlValue::Real(payload.percent),
                    LibsqlValue::Integer(is_default_int),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(id),
                ],
            )
            .await?;

            let event_payload = json!({ "percent": payload.percent });
            emit_event(
                conn,
                org_id,
                "tax_rate.updated",
                "tax_rates",
                id,
                Some(&event_payload),
                user_id,
            )
            .await?;

            id
        }
        None => {
            let stmt = conn
                .prepare(
                    "INSERT INTO tax_rates (org_id, name, percent, is_default) VALUES (?, ?, ?, ?)",
                )
                .await?;

            stmt.query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(payload.name.clone()),
                LibsqlValue::Real(payload.percent),
                LibsqlValue::Integer(is_default_int),
            ])
            .await?;

            let new_id = conn.last_insert_rowid();

            let event_payload = json!({ "percent": payload.percent });
            emit_event(
                conn,
                org_id,
                "tax_rate.created",
                "tax_rates",
                new_id,
                Some(&event_payload),
                user_id,
            )
            .await?;

            new_id
        }
    };

    let mut rows = conn
        .query(
            "SELECT * FROM tax_rates WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(target_id),
            ],
        )
        .await?;

    let row = rows
        .next()
        .await?
        .ok_or_else(|| AppError::CustomNotFound("Tax rate not found".to_string()))?;

    row_to_json(&row)
}

pub async fn delete_tax_rate(
    conn: &Connection,
    org_id: i64,
    tax_rate_id: i64,
    user_id: Option<i64>,
) -> Result<(), AppError> {
    let mut check = conn
        .query(
            "SELECT id FROM tax_rates WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(tax_rate_id),
            ],
        )
        .await?;

    if check.next().await?.is_none() {
        return Err(AppError::CustomNotFound("Tax rate not found".to_string()));
    }

    conn.execute(
        "DELETE FROM tax_rates WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(tax_rate_id),
        ],
    )
    .await?;

    emit_event(
        conn,
        org_id,
        "tax_rate.deleted",
        "tax_rates",
        tax_rate_id,
        None,
        user_id,
    )
    .await?;

    Ok(())
}
