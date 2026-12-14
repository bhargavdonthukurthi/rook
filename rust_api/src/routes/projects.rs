use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    auth::OrgContext, db::projects::list_by_org_paginated, error::AppError, state::AppState,
};

#[derive(Deserialize)]
pub struct ProjectQuery {
    client_id: Option<i64>,
    limit: Option<i64>,
    offset: Option<i64>,
}

pub async fn search_projects(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(mut query): Query<crate::db::record_search::RecordSearch>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "projects").await?;
    query.search_client_name = ctx.is_module_enabled(&conn, "clients").await?;
    Ok(Json(
        crate::db::record_search::page(&conn, ctx.org_id, "projects", query).await?,
    ))
}

pub async fn list_projects(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<ProjectQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "projects").await?;
    let projects = list_by_org_paginated(
        &conn,
        ctx.org_id,
        query.client_id,
        query.limit,
        query.offset,
    )
    .await?;
    Ok(Json(projects))
}

#[derive(Deserialize, serde::Serialize, Clone)]
pub struct ProjectPayload {
    pub client_id: Option<i64>,
    pub name: String,
    pub tagline: Option<String>,
    pub contract_value: Option<f64>,
    pub status: Option<String>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    #[serde(default)]
    pub meta_json: Value,
}

pub async fn get_project(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "projects").await?;
    let project = crate::db::projects::find_by_id(&conn, ctx.org_id, project_id).await?;
    match project {
        Some(data) => Ok(Json(data)),
        None => Err(AppError::ResourceNotFound),
    }
}

pub async fn create_project(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<ProjectPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    let project =
        crate::db::projects::save_project(&conn, ctx.org_id, payload, None, ctx.user_id).await?;
    Ok(Json(project))
}

pub async fn update_project(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
    Json(payload): Json<ProjectPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    let project = crate::db::projects::save_project(
        &conn,
        ctx.org_id,
        payload,
        Some(project_id),
        ctx.user_id,
    )
    .await?;
    Ok(Json(project))
}

pub async fn delete_project(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_manage()?;
    crate::db::projects::delete_project(&conn, ctx.org_id, project_id, ctx.user_id).await?;
    Ok(Json(serde_json::json!({ "status": "deleted" })))
}

pub async fn archive_project(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_manage()?;
    Ok(Json(
        crate::db::projects::set_project_archived(&conn, ctx.org_id, project_id, ctx.user_id, true)
            .await?,
    ))
}

pub async fn restore_project(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_manage()?;
    Ok(Json(
        crate::db::projects::set_project_archived(
            &conn,
            ctx.org_id,
            project_id,
            ctx.user_id,
            false,
        )
        .await?,
    ))
}

pub async fn get_portfolio_profitability_summary(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "projects").await?;
    let summary = crate::db::projects::portfolio_profitability_summary(&conn, ctx.org_id).await?;
    Ok(Json(summary))
}

pub async fn get_project_profitability(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "projects").await?;
    crate::db::verify_child(&conn, ctx.org_id, "projects", project_id).await?;
    let res = crate::db::projects::project_profitability(&conn, ctx.org_id, project_id).await?;
    Ok(Json(res))
}
