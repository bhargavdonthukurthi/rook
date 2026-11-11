use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::Deserialize;
use serde_json::Value;

use crate::{auth::CurrentUser, db::projects::list_by_org, error::AppError, state::AppState};

#[derive(Deserialize)]
pub struct ProjectQuery {
    client_id: Option<i64>,
}

pub async fn list_projects(
    State(state): State<AppState>,
    _user: CurrentUser,
    Path(org_id): Path<i64>,
    Query(query): Query<ProjectQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let projects = list_by_org(&state.db, org_id, query.client_id).await?;
    Ok(Json(projects))
}

#[derive(Deserialize, serde::Serialize, Clone)]
pub struct ProjectPayload {
    pub client_id: Option<i64>,
    pub name: String,
    pub tagline: Option<String>,
    pub contract_value: Option<f64>,
    pub status: Option<String>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    #[serde(default)]
    pub meta_json: Value,
}

pub async fn get_project(
    State(state): State<AppState>,
    _user: CurrentUser,
    Path((org_id, project_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let project = crate::db::projects::find_by_id(&state.db, org_id, project_id).await?;
    match project {
        Some(data) => Ok(Json(data)),
        None => Err(AppError::NotFound),
    }
}

pub async fn create_project(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(org_id): Path<i64>,
    Json(payload): Json<ProjectPayload>,
) -> Result<Json<Value>, AppError> {
    let project =
        crate::db::projects::save_project(&state.db, org_id, payload, None, user._user_id).await?;
    Ok(Json(project))
}

pub async fn update_project(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, project_id)): Path<(i64, i64)>,
    Json(payload): Json<ProjectPayload>,
) -> Result<Json<Value>, AppError> {
    let project = crate::db::projects::save_project(
        &state.db,
        org_id,
        payload,
        Some(project_id),
        user._user_id,
    )
    .await?;
    Ok(Json(project))
}

pub async fn delete_project(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, project_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    crate::db::projects::delete_project(&state.db, org_id, project_id, user._user_id).await?;
    Ok(Json(serde_json::json!({ "status": "deleted" })))
}

pub async fn get_portfolio_profitability_summary(
    State(state): State<AppState>,
    _user: CurrentUser,
    Path(org_id): Path<i64>,
) -> Result<Json<Value>, AppError> {
    let summary = crate::db::projects::portfolio_profitability_summary(&state.db, org_id).await?;
    Ok(Json(summary))
}
