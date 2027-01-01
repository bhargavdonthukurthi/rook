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
            "SELECT * FROM tax_rates WHERE org_id = ? AND archived_at IS NULL ORDER BY is_default DESC, name",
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
    if !payload.percent.is_finite() || !(0.0..=100.0).contains(&payload.percent) {
        return Err(AppError::UnprocessableEntity("Tax rate must be between 0 and 100 percent.".into()));
    }
    if !crate::db::documents::supported_percent_precision(payload.percent) {
        return Err(AppError::UnprocessableEntity("Tax rate can have at most 3 decimal places.".into()));
    }
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    if let Some(id) = tax_rate_id {
        let mut rows = tx
            .query(
                "SELECT 1 FROM tax_rates WHERE org_id = ? AND id = ? AND archived_at IS NULL",
                [org_id, id],
            )
            .await?;
        if rows.next().await?.is_none() {
            return Err(AppError::CustomNotFound(
                "Tax rate not found or archived".into(),
            ));
        }
    }
    if payload.is_default {
        tx.execute(
            "UPDATE tax_rates SET is_default = 0 WHERE org_id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    }

    let is_default_int = if payload.is_default { 1 } else { 0 };

    let target_id = match tax_rate_id {
        Some(id) => {
            // Check existence
            let mut check = tx
                .query(
                    "SELECT id FROM tax_rates WHERE org_id = ? AND id = ?",
                    [LibsqlValue::Integer(org_id), LibsqlValue::Integer(id)],
                )
                .await?;
            if check.next().await?.is_none() {
                return Err(AppError::CustomNotFound("Tax rate not found".to_string()));
            }

            tx.execute(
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
                &tx,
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
            tx.execute(
                "INSERT INTO tax_rates (org_id, name, percent, is_default) VALUES (?, ?, ?, ?)",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Text(payload.name.clone()),
                    LibsqlValue::Real(payload.percent),
                    LibsqlValue::Integer(is_default_int),
                ],
            )
            .await?;

            let new_id = tx.last_insert_rowid();

            let event_payload = json!({ "percent": payload.percent });
            emit_event(
                &tx,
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

    let mut rows = tx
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

    let result = row_to_json(&row)?;
    drop(rows);
    tx.commit().await?;
    Ok(result)
}

pub async fn delete_tax_rate(
    conn: &Connection,
    org_id: i64,
    tax_rate_id: i64,
    user_id: Option<i64>,
) -> Result<(), AppError> {
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut rows = tx
        .query(
            "SELECT archived_at FROM tax_rates WHERE org_id = ? AND id = ?",
            [org_id, tax_rate_id],
        )
        .await?;
    let row = rows.next().await?.ok_or(AppError::NotFound)?;
    if row.get::<Option<String>>(0)?.is_none() {
        return Err(AppError::Conflict(
            "Archive this tax rate before deleting it.".into(),
        ));
    }
    drop(rows);
    if crate::db::references::has_references(&tx, org_id, tax_rate_id, &["tax_rate_id"], &[])
        .await?
    {
        return Err(AppError::Conflict(
            "This tax rate has linked records and must be retained.".into(),
        ));
    }
    tx.execute(
        "DELETE FROM tax_rates WHERE org_id = ? AND id = ?",
        [org_id, tax_rate_id],
    )
    .await?;
    emit_event(
        &tx,
        org_id,
        "tax_rate.deleted",
        "tax_rates",
        tax_rate_id,
        None,
        user_id,
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn list_archived_tax_rates(
    conn: &Connection,
    org_id: i64,
) -> Result<Vec<JsonValue>, AppError> {
    let mut rows = conn
        .query(
            "SELECT * FROM tax_rates WHERE org_id = ? AND archived_at IS NOT NULL ORDER BY name",
            [org_id],
        )
        .await?;
    let mut result = Vec::new();
    while let Some(row) = rows.next().await? {
        result.push(row_to_json(&row)?);
    }
    Ok(result)
}

pub async fn set_tax_archived(
    conn: &Connection,
    org_id: i64,
    tax_rate_id: i64,
    user_id: i64,
    archived: bool,
) -> Result<(), AppError> {
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut existing = tx
        .query(
            "SELECT 1 FROM tax_rates WHERE org_id = ? AND id = ?",
            [org_id, tax_rate_id],
        )
        .await?;
    if existing.next().await?.is_none() {
        return Err(AppError::NotFound);
    }
    drop(existing);
    let changed = tx.execute(if archived {
        "UPDATE tax_rates SET archived_at = datetime('now'), is_default = 0 WHERE org_id = ? AND id = ? AND archived_at IS NULL"
    } else {
        "UPDATE tax_rates SET archived_at = NULL WHERE org_id = ? AND id = ? AND archived_at IS NOT NULL"
    }, [org_id, tax_rate_id]).await?;
    if changed == 0 {
        return Err(AppError::Conflict(
            "Tax rate not found or already in the requested state.".into(),
        ));
    }
    emit_event(
        &tx,
        org_id,
        if archived {
            "tax_rate.archived"
        } else {
            "tax_rate.restored"
        },
        "tax_rates",
        tax_rate_id,
        None,
        Some(user_id),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}
