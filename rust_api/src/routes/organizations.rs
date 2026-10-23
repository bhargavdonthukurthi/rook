use axum::{
    Json,
    extract::{Path, State},
};
use serde_json::Value;

use crate::{auth::CurrentUser, db::organizations::find_by_id, error::AppError, state::AppState};

// We simply require `user: CurrentUser` in the signature.
// This invokes the JWT extraction via `FromRequestParts` which rejects if token is bad.
pub async fn get_organization(
    State(state): State<AppState>,
    _user: CurrentUser,
    Path(org_id): Path<i64>,
) -> Result<Json<Value>, AppError> {
    // In Phase 3 we should verify user role within the org via the database,
    // exactly like Python's `require_org` / `get_cached_membership`.
    // For now, we are verifying they have a valid JWT.

    // DB logic is separated from the handler
    let org = find_by_id(&state.db, org_id).await?;

    match org {
        Some(data) => Ok(Json(data)),
        None => Err(AppError::NotFound),
    }
}
