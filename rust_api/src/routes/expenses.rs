use axum::{
    Json,
    extract::{Path, State},
};
use serde_json::Value;

use crate::{auth::CurrentUser, db::expenses::list_by_project, error::AppError, state::AppState};

pub async fn list_expenses(
    State(state): State<AppState>,
    _user: CurrentUser,
    Path((_org_id, project_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    let expenses = list_by_project(&state.db, project_id).await?;
    Ok(Json(expenses))
}

#[derive(serde::Deserialize, serde::Serialize, Clone)]
pub struct ExpensePayload {
    pub r#type: Option<String>,
    #[serde(default)]
    pub description: String,
    pub amount: Option<f64>,
    pub date_logged: String,
    #[serde(default)]
    pub meta_json: Value,
}

pub async fn create_expense(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, project_id)): Path<(i64, i64)>,
    Json(payload): Json<ExpensePayload>,
) -> Result<Json<Value>, AppError> {
    let expense = crate::db::expenses::save_expense(
        &state.db,
        org_id,
        project_id,
        payload,
        None,
        user._user_id,
    )
    .await?;
    Ok(Json(expense))
}

pub async fn update_expense(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, project_id, expense_id)): Path<(i64, i64, i64)>,
    Json(payload): Json<ExpensePayload>,
) -> Result<Json<Value>, AppError> {
    let expense = crate::db::expenses::save_expense(
        &state.db,
        org_id,
        project_id,
        payload,
        Some(expense_id),
        user._user_id,
    )
    .await?;
    Ok(Json(expense))
}

pub async fn delete_expense(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, project_id, expense_id)): Path<(i64, i64, i64)>,
) -> Result<Json<Value>, AppError> {
    crate::db::expenses::delete_expense(&state.db, org_id, project_id, expense_id, user._user_id)
        .await?;
    Ok(Json(serde_json::json!({ "status": "deleted" })))
}
