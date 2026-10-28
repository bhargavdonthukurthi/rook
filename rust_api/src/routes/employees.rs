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
