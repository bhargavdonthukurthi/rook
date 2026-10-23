use axum::{
    Json,
    extract::{Path, State},
};
use serde_json::Value;

use crate::{db::milestones::list_by_project, error::AppError, state::AppState};

pub async fn list_milestones(
    State(state): State<AppState>,
    Path((_org_id, project_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    let milestones = list_by_project(&state.db, project_id).await?;
    Ok(Json(milestones))
}
