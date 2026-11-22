use axum::{
    Json,
    extract::{Path, State},
};
use serde_json::Value;

use crate::{auth::OrgContext, db::milestones::list_by_project, error::AppError, state::AppState};

pub async fn list_milestones(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    ctx.require_any_module(&state.db, &["projects", "expenses"])
        .await?;

    // Verify project belongs to ctx.org_id (matching FastAPI verify_child)
    if crate::db::projects::find_by_id(&state.db, ctx.org_id, project_id)
        .await?
        .is_none()
    {
        return Err(AppError::ResourceNotFound);
    }

    let milestones = list_by_project(&state.db, project_id).await?;
    Ok(Json(milestones))
}
