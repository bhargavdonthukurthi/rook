use axum::{
    Json,
    extract::{Path, State},
};
use serde_json::Value;

use crate::{db::organizations::find_by_id, error::AppError, state::AppState};

// TODO: Add auth middleware matching Python's JWT logic.
// Python uses symmetric JWT with `settings.jwt_secret`.
// Token is passed in Authorization: Bearer <token>.
// Dependency injection checks `is_super_admin` or specific org roles.
// For now, this route is unprotected to verify DB integration.

pub async fn get_organization(
    State(state): State<AppState>,
    Path(org_id): Path<i64>,
) -> Result<Json<Value>, AppError> {
    // DB logic is separated from the handler
    let org = find_by_id(&state.db, org_id).await?;

    match org {
        Some(data) => Ok(Json(data)),
        None => Err(AppError::NotFound),
    }
}
