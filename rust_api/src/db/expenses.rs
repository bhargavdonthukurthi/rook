use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[allow(dead_code)]
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ExpensePayload {
    pub r#type: Option<String>,
    pub description: Option<String>,
    pub amount: f64,
    pub date_logged: Option<String>,
    #[serde(default)]
    pub meta_json: Value,
}

pub async fn list_by_project(db: &Connection, project_id: i64) -> Result<Vec<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM project_expenses WHERE project_id = ? ORDER BY date_logged DESC, id DESC")
        .await?;
    let mut rows = stmt.query([LibsqlValue::Integer(project_id)]).await?;
    let mut expenses = Vec::new();

    while let Some(row) = rows.next().await? {
        expenses.push(row_to_json(&row)?);
    }

    Ok(expenses)
}

#[allow(dead_code)]
pub async fn find_by_id(
    db: &Connection,
    org_id: i64,
    expense_id: i64,
) -> Result<Option<Value>, AppError> {
    let stmt = db
        .prepare(
            "SELECT e.* FROM project_expenses e \
             JOIN projects p ON p.id = e.project_id \
             WHERE e.id = ? AND p.org_id = ?",
        )
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(expense_id),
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
pub async fn save_expense(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    payload: ExpensePayload,
    expense_id: Option<i64>,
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
    let expense_type = payload.r#type.unwrap_or_else(|| "Labor".to_string());
    let description = payload.description.unwrap_or_default();
    let date_logged = payload.date_logged.unwrap_or_default();

    let final_id;

    if let Some(id) = expense_id {
        if find_by_id(db, org_id, id).await?.is_none() {
            return Err(AppError::ResourceNotFound);
        }

        let stmt = db
            .prepare(
                "UPDATE project_expenses SET type=?, description=?, amount=?, amount_minor=?, \
                 date_logged=?, meta_json=? WHERE id=? AND project_id=? RETURNING id",
            )
            .await?;
        let mut rows = stmt
            .query([
                LibsqlValue::Text(expense_type.clone()),
                LibsqlValue::Text(description.clone()),
                LibsqlValue::Real(payload.amount),
                LibsqlValue::Integer(amount_minor),
                LibsqlValue::Text(date_logged),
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
                "INSERT INTO project_expenses (project_id, type, description, amount, amount_minor, date_logged, meta_json) \
                 VALUES (?, ?, ?, ?, ?, datetime('now'), ?) RETURNING id",
            )
            .await?;
        let mut rows = stmt
            .query([
                LibsqlValue::Integer(project_id),
                LibsqlValue::Text(expense_type.clone()),
                LibsqlValue::Text(description.clone()),
                LibsqlValue::Real(payload.amount),
                LibsqlValue::Integer(amount_minor),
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

    let event_type = if expense_id.is_none() {
        "expense.created"
    } else {
        "expense.updated"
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
        "project_expenses",
        final_id,
        Some(&event_payload),
        Some(user_id),
    )
    .await?;

    match find_by_id(db, org_id, final_id).await? {
        Some(exp) => Ok(exp),
        None => Err(AppError::Internal(
            "Failed to read back saved expense".to_string(),
        )),
    }
}

#[allow(dead_code)]
pub async fn delete_expense(
    db: &Connection,
    org_id: i64,
    expense_id: i64,
    user_id: i64,
) -> Result<(), AppError> {
    if find_by_id(db, org_id, expense_id).await?.is_none() {
        return Err(AppError::ResourceNotFound);
    }

    let stmt = db
        .prepare(
            "DELETE FROM project_expenses WHERE id = ? \
             AND project_id IN (SELECT id FROM projects WHERE org_id = ?)",
        )
        .await?;
    stmt.query([
        LibsqlValue::Integer(expense_id),
        LibsqlValue::Integer(org_id),
    ])
    .await?;

    emit_event(
        db,
        org_id,
        "expense.deleted",
        "project_expenses",
        expense_id,
        None,
        Some(user_id),
    )
    .await?;

    Ok(())
}
