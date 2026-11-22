use axum::{Json, extract::State};
use serde_json::Value;

use crate::{auth::OrgContext, db::employees::list_by_org, error::AppError, state::AppState};

pub async fn list_employees(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<Value>>, AppError> {
    ctx.require_module(&state.db, "employees").await?;
    let employees = list_by_org(&state.db, ctx.org_id).await?;
    Ok(Json(employees))
}
