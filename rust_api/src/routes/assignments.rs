use crate::auth::OrgContext;
use crate::db::assignments::{
    ProjectAssignmentPayload, archive_project_assignment as db_archive_assignment,
    list_project_assignments as db_list_assignments, save_project_assignment as db_save_assignment,
};
use crate::error::AppError;
use crate::state::AppState;
use axum::{
    Json,
    extract::{Path, State},
};
use serde_json::{Value, json};

pub async fn list_project_assignments(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_module(&conn, "employees").await?;
    let items = db_list_assignments(&conn, ctx.org_id, project_id, ctx.can_see_cost()).await?;
    Ok(Json(items))
}

pub async fn create_project_assignment(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
    Json(payload): Json<ProjectAssignmentPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_module(&conn, "employees").await?;
    ctx.require_edit()?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let item = db_save_assignment(
        &tx,
        ctx.org_id,
        ctx.user_id,
        project_id,
        None,
        payload,
        ctx.can_see_cost(),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(item))
}

pub async fn update_project_assignment(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id, assignment_id)): Path<(i64, i64, i64)>,
    Json(payload): Json<ProjectAssignmentPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_module(&conn, "employees").await?;
    ctx.require_edit()?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let item = db_save_assignment(
        &tx,
        ctx.org_id,
        ctx.user_id,
        project_id,
        Some(assignment_id),
        payload,
        ctx.can_see_cost(),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(item))
}

pub async fn delete_project_assignment(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id, assignment_id)): Path<(i64, i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_module(&conn, "employees").await?;
    ctx.require_edit()?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    db_archive_assignment(&tx, ctx.org_id, ctx.user_id, project_id, assignment_id).await?;
    tx.commit().await?;
    Ok(Json(json!({ "status": "ok" })))
}
