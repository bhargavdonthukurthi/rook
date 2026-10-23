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
