use axum::{
    Json,
    extract::{Path, State},
};
use serde_json::Value;

use crate::{auth::CurrentUser, db::employees::list_by_org, error::AppError, state::AppState};

pub async fn list_employees(
    State(state): State<AppState>,
    _user: CurrentUser,
    Path(org_id): Path<i64>,
) -> Result<Json<Vec<Value>>, AppError> {
    let employees = list_by_org(&state.db, org_id).await?;
    Ok(Json(employees))
}

#[derive(serde::Deserialize, serde::Serialize, Clone)]
pub struct EmployeePayload {
    pub name: Option<String>,
    pub first_name: Option<String>,
    pub last_name: Option<String>,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub role: Option<String>,
    pub department: Option<String>,
    pub joining_date: Option<String>,
    pub status: Option<String>,
    #[serde(default)]
    pub meta_json: Value,
}

pub async fn get_employee(
    State(state): State<AppState>,
    _user: CurrentUser,
    Path((org_id, employee_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let employee = crate::db::employees::find_by_id(&state.db, org_id, employee_id).await?;
    match employee {
        Some(data) => Ok(Json(data)),
        None => Err(AppError::NotFound),
    }
}

pub async fn create_employee(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(org_id): Path<i64>,
    Json(payload): Json<EmployeePayload>,
) -> Result<Json<Value>, AppError> {
    let employee =
        crate::db::employees::save_employee(&state.db, org_id, payload, None, user._user_id)
            .await?;
    Ok(Json(employee))
}

pub async fn update_employee(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, employee_id)): Path<(i64, i64)>,
    Json(payload): Json<EmployeePayload>,
) -> Result<Json<Value>, AppError> {
    let employee = crate::db::employees::save_employee(
        &state.db,
        org_id,
        payload,
        Some(employee_id),
        user._user_id,
    )
    .await?;
    Ok(Json(employee))
}

pub async fn delete_employee(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, employee_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    crate::db::employees::delete_employee(&state.db, org_id, employee_id, user._user_id).await?;
    Ok(Json(serde_json::json!({ "status": "deleted" })))
}
