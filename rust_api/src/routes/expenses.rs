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
