use axum::{
    Json,
    extract::{Path, State},
};
use serde_json::Value;

use crate::{auth::CurrentUser, db::milestones::list_by_project, error::AppError, state::AppState};

pub async fn list_milestones(
    State(state): State<AppState>,
    _user: CurrentUser,
    Path((_org_id, project_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    let milestones = list_by_project(&state.db, project_id).await?;
    Ok(Json(milestones))
}

#[derive(serde::Deserialize, serde::Serialize, Clone)]
pub struct MilestonePayload {
    #[serde(default)]
    pub title: String,
    pub billing_percentage: Option<f64>,
    pub amount: Option<f64>,
    pub status: Option<String>,
    pub invoice_id: Option<i64>,
    #[serde(default)]
    pub meta_json: Value,
}

pub async fn create_milestone(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, project_id)): Path<(i64, i64)>,
    Json(payload): Json<MilestonePayload>,
) -> Result<Json<Value>, AppError> {
    let milestone = crate::db::milestones::save_milestone(
        &state.db,
        org_id,
        project_id,
        payload,
        None,
        user._user_id,
    )
    .await?;
    Ok(Json(milestone))
}

pub async fn update_milestone(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, project_id, milestone_id)): Path<(i64, i64, i64)>,
    Json(payload): Json<MilestonePayload>,
) -> Result<Json<Value>, AppError> {
    let milestone = crate::db::milestones::save_milestone(
        &state.db,
        org_id,
        project_id,
        payload,
        Some(milestone_id),
        user._user_id,
    )
    .await?;
    Ok(Json(milestone))
}

pub async fn delete_milestone(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, project_id, milestone_id)): Path<(i64, i64, i64)>,
) -> Result<Json<Value>, AppError> {
    crate::db::milestones::delete_milestone(
        &state.db,
        org_id,
        project_id,
        milestone_id,
        user._user_id,
    )
    .await?;
    Ok(Json(serde_json::json!({ "status": "deleted" })))
}
