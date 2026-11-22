use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[allow(dead_code)]
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct MilestonePayload {
    pub title: String,
    #[serde(default)]
    pub billing_percentage: f64,
    #[serde(default)]
    pub amount: f64,
    #[serde(default)]
    pub status: Option<String>,
    pub invoice_id: Option<i64>,
    #[serde(default)]
    pub meta_json: Value,
}

pub async fn list_by_project(db: &Connection, project_id: i64) -> Result<Vec<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM project_milestones WHERE project_id = ? ORDER BY id")
        .await?;
    let mut rows = stmt.query([LibsqlValue::Integer(project_id)]).await?;
    let mut milestones = Vec::new();

    while let Some(row) = rows.next().await? {
        milestones.push(row_to_json(&row)?);
    }

    Ok(milestones)
}

#[allow(dead_code)]
pub async fn find_by_id(
    db: &Connection,
    org_id: i64,
    milestone_id: i64,
) -> Result<Option<Value>, AppError> {
    let stmt = db
        .prepare(
            "SELECT m.* FROM project_milestones m \
             JOIN projects p ON p.id = m.project_id \
             WHERE m.id = ? AND p.org_id = ?",
        )
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(milestone_id),
            LibsqlValue::Integer(org_id),
        ])
        .await?;

    if let Some(row) = rows.next().await? {
        Ok(Some(row_to_json(&row)?))
    } else {
        Ok(None)
    }
}

#[allow(dead_code)]
pub async fn save_milestone(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    payload: MilestonePayload,
    milestone_id: Option<i64>,
    user_id: i64,
) -> Result<Value, AppError> {
    // Verify project belongs to org_id
    if crate::db::projects::find_by_id(db, org_id, project_id)
        .await?
        .is_none()
    {
        return Err(AppError::ResourceNotFound);
    }

    let meta_json_str =
        serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());
    let amount_minor: i64 = (payload.amount * 100.0).round() as i64;
    let status = payload.status.unwrap_or_else(|| "Pending".to_string());
    let invoice_id_val = match payload.invoice_id {
        Some(id) => LibsqlValue::Integer(id),
        None => LibsqlValue::Null,
    };

    let final_id;

    if let Some(id) = milestone_id {
        if find_by_id(db, org_id, id).await?.is_none() {
            return Err(AppError::ResourceNotFound);
        }

        let stmt = db
            .prepare(
                "UPDATE project_milestones SET title=?, billing_percentage=?, amount=?, amount_minor=?, \
                 status=?, invoice_id=?, meta_json=? WHERE id=? AND project_id=? RETURNING id",
            )
            .await?;
        let mut rows = stmt
            .query([
                LibsqlValue::Text(payload.title.clone()),
                LibsqlValue::Real(payload.billing_percentage),
                LibsqlValue::Real(payload.amount),
                LibsqlValue::Integer(amount_minor),
                LibsqlValue::Text(status),
                invoice_id_val,
                LibsqlValue::Text(meta_json_str),
                LibsqlValue::Integer(id),
                LibsqlValue::Integer(project_id),
            ])
            .await?;

        if let Some(row) = rows.next().await? {
            let row_json = row_to_json(&row)?;
            final_id = row_json.get("id").and_then(|v| v.as_i64()).unwrap_or(id);
        } else {
            final_id = id;
        }
    } else {
        let stmt = db
            .prepare(
                "INSERT INTO project_milestones (project_id, title, billing_percentage, amount, amount_minor, status, invoice_id, meta_json) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
            )
            .await?;
        let mut rows = stmt
            .query([
                LibsqlValue::Integer(project_id),
                LibsqlValue::Text(payload.title.clone()),
                LibsqlValue::Real(payload.billing_percentage),
                LibsqlValue::Real(payload.amount),
                LibsqlValue::Integer(amount_minor),
                LibsqlValue::Text(status),
                invoice_id_val,
                LibsqlValue::Text(meta_json_str),
            ])
            .await?;

        if let Some(row) = rows.next().await? {
            let row_json = row_to_json(&row)?;
            final_id = row_json
                .get("id")
                .and_then(|v| v.as_i64())
                .ok_or_else(|| AppError::Internal("Insert failed to return ID".to_string()))?;
        } else {
            return Err(AppError::Internal("Insert failed to return ID".to_string()));
        }
    }

    let event_type = if milestone_id.is_none() {
        "milestone.created"
    } else {
        "milestone.updated"
    };

    let event_payload = serde_json::json!({
        "project_id": project_id,
        "amount": payload.amount,
        "amount_minor": amount_minor,
    });

    emit_event(
        db,
        org_id,
        event_type,
        "project_milestones",
        final_id,
        Some(&event_payload),
        Some(user_id),
    )
    .await?;

    match find_by_id(db, org_id, final_id).await? {
        Some(m) => Ok(m),
        None => Err(AppError::Internal(
            "Failed to read back saved milestone".to_string(),
        )),
    }
}

#[allow(dead_code)]
pub async fn delete_milestone(
    db: &Connection,
    org_id: i64,
    milestone_id: i64,
    user_id: i64,
) -> Result<(), AppError> {
    if find_by_id(db, org_id, milestone_id).await?.is_none() {
        return Err(AppError::ResourceNotFound);
    }

    let stmt = db
        .prepare(
            "DELETE FROM project_milestones WHERE id = ? \
             AND project_id IN (SELECT id FROM projects WHERE org_id = ?)",
        )
        .await?;
    stmt.query([
        LibsqlValue::Integer(milestone_id),
        LibsqlValue::Integer(org_id),
    ])
    .await?;

    emit_event(
        db,
        org_id,
        "milestone.deleted",
        "project_milestones",
        milestone_id,
        None,
        Some(user_id),
    )
    .await?;

    Ok(())
}
