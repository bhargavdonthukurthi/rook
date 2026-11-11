use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{auth::CurrentUser, db::timesheets, error::AppError, state::AppState};

#[derive(Deserialize)]
pub struct TimesheetQuery {
    employee_id: Option<i64>,
    project_id: Option<i64>,
    start_date: Option<String>,
    end_date: Option<String>,
    status: Option<String>,
}

#[derive(Deserialize, Serialize, Clone)]
pub struct TimesheetPayload {
    pub employee_id: i64,
    pub project_id: Option<i64>,
    pub work_date: String,
    pub start_time: Option<String>,
    pub end_time: Option<String>,
    pub break_minutes: Option<i64>,
    pub total_hours: Option<f64>,
    pub regular_hours: Option<f64>,
    pub overtime_hours: Option<f64>,
    pub is_billable: Option<i64>,
    pub billing_category: Option<String>,
    pub notes: Option<String>,
    pub location: Option<String>,
    pub status: Option<String>,
    #[serde(default)]
    pub meta_json: Value,
}

pub async fn list_timesheets(
    State(state): State<AppState>,
    _user: CurrentUser,
    Path(org_id): Path<i64>,
    Query(query): Query<TimesheetQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let list = timesheets::list_by_org(
        &state.db,
        org_id,
        query.employee_id,
        query.project_id,
        query.start_date,
        query.end_date,
        query.status,
    )
    .await?;
    Ok(Json(list))
}

pub async fn create_timesheet(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(org_id): Path<i64>,
    Json(payload): Json<TimesheetPayload>,
) -> Result<Json<Value>, AppError> {
    let res = timesheets::save_timesheet(&state.db, org_id, payload, None, user._user_id).await?;
    Ok(Json(res))
}

pub async fn update_timesheet(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, timesheet_id)): Path<(i64, i64)>,
    Json(payload): Json<TimesheetPayload>,
) -> Result<Json<Value>, AppError> {
    let res = timesheets::save_timesheet(
        &state.db,
        org_id,
        payload,
        Some(timesheet_id),
        user._user_id,
    )
    .await?;
    Ok(Json(res))
}

pub async fn delete_timesheet(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, timesheet_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    timesheets::delete_timesheet(&state.db, org_id, timesheet_id, user._user_id).await?;
    Ok(Json(serde_json::json!({ "status": "deleted" })))
}
