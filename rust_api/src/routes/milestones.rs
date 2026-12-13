use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde_json::Value;

use crate::{
    auth::OrgContext,
    db::milestones::{
        MilestonePayload, delete_milestone as db_delete_milestone, list_by_project, save_milestone,
    },
    error::AppError,
    state::AppState,
};

pub async fn list_milestones(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "projects").await?;

    // Verify project belongs to ctx.org_id (matching FastAPI verify_child)
    if crate::db::projects::find_by_id(&conn, ctx.org_id, project_id)
        .await?
        .is_none()
    {
        return Err(AppError::ResourceNotFound);
    }

    let milestones = list_by_project(&conn, project_id).await?;
    Ok(Json(milestones))
}

pub async fn create_milestone(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
    Json(payload): Json<MilestonePayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let milestone = save_milestone(&tx, ctx.org_id, project_id, payload, None, ctx.user_id).await?;
    tx.commit().await?;
    Ok(Json(milestone))
}

pub async fn update_milestone(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id, milestone_id)): Path<(i64, i64, i64)>,
    Json(payload): Json<MilestonePayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let milestone = save_milestone(
        &tx,
        ctx.org_id,
        project_id,
        payload,
        Some(milestone_id),
        ctx.user_id,
    )
    .await?;
    tx.commit().await?;
    Ok(Json(milestone))
}

pub async fn delete_milestone(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, _project_id, milestone_id)): Path<(i64, i64, i64)>,
) -> Result<StatusCode, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_manage()?;
    db_delete_milestone(&conn, ctx.org_id, milestone_id, ctx.user_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn delete_milestone_by_id(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, milestone_id)): Path<(i64, i64)>,
) -> Result<StatusCode, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_manage()?;
    db_delete_milestone(&conn, ctx.org_id, milestone_id, ctx.user_id).await?;
    Ok(StatusCode::NO_CONTENT)
}
