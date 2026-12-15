use axum::{
    Json,
    extract::{Path, State},
};
use serde_json::Value;

use crate::{
    auth::OrgContext,
    db::budgets::{
        ProjectBudgetHeaderPayload, ProjectBudgetLinePayload,
        delete_project_budget_line as db_delete_budget_line,
        get_project_budget_bundle as db_get_budget_bundle,
        save_project_budget_line as db_save_budget_line,
        update_project_budget_header as db_update_budget_header,
    },
    error::AppError,
    state::AppState,
};

pub async fn get_project_budget(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    if !ctx.can_see_cost() {
        return Err(AppError::Forbidden);
    }
    let res = db_get_budget_bundle(&conn, ctx.org_id, project_id).await?;
    Ok(Json(res))
}

pub async fn update_project_budget(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
    Json(payload): Json<ProjectBudgetHeaderPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    if !ctx.can_see_cost() {
        return Err(AppError::Forbidden);
    }
    let res = db_update_budget_header(&conn, ctx.org_id, project_id, ctx.user_id, payload).await?;
    Ok(Json(res))
}

pub async fn create_project_budget_line(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
    Json(payload): Json<ProjectBudgetLinePayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    if !ctx.can_see_cost() {
        return Err(AppError::Forbidden);
    }
    let res =
        db_save_budget_line(&conn, ctx.org_id, project_id, ctx.user_id, payload, None).await?;
    Ok(Json(res))
}

pub async fn update_project_budget_line(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id, line_id)): Path<(i64, i64, i64)>,
    Json(payload): Json<ProjectBudgetLinePayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    if !ctx.can_see_cost() {
        return Err(AppError::Forbidden);
    }
    let res = db_save_budget_line(
        &conn,
        ctx.org_id,
        project_id,
        ctx.user_id,
        payload,
        Some(line_id),
    )
    .await?;
    Ok(Json(res))
}

pub async fn delete_project_budget_line(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id, line_id)): Path<(i64, i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_manage()?;
    if !ctx.can_see_cost() {
        return Err(AppError::Forbidden);
    }
    let res = db_delete_budget_line(&conn, ctx.org_id, project_id, line_id, ctx.user_id).await?;
    Ok(Json(res))
}
