use axum::{Json, extract::State};
use serde_json::Value;

use crate::{auth::OrgContext, db::organizations::find_by_id, error::AppError, state::AppState};

pub async fn get_organization(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    let org = find_by_id(&state.db, ctx.org_id).await?;

    match org {
        Some(data) => Ok(Json(data)),
        None => Err(AppError::NotFound),
    }
}
