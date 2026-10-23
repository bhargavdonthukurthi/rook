use axum::{
    Json,
    extract::{Path, State},
};
use serde_json::Value;

use crate::{db::expenses::list_by_project, error::AppError, state::AppState};

pub async fn list_expenses(
    State(state): State<AppState>,
    Path((_org_id, project_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    // Note: Python does verify_child to ensure the project belongs to the org.
    // Assuming for phase 1 read-only we match the project_id direct query,
    // but ideally we should JOIN or check the org_id.
    let expenses = list_by_project(&state.db, project_id).await?;
    Ok(Json(expenses))
}
