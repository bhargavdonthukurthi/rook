use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    auth::OrgContext,
    db::project_repair::{
        RepairConvertedPayload, apply_repair_converted_projects, list_affected_contract_invoices,
        preview_repair_converted_projects,
    },
    db::projects::{
        AuthorizeProjectPayload, ProjectDocumentPayload, authorize_project as db_authorize_project,
        create_project_document as db_create_project_document,
        delete_project_document as db_delete_project_document, list_by_org_paginated,
        list_project_documents as db_list_project_documents,
    },
    error::AppError,
    state::AppState,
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
    Query(raw_pairs): Query<Vec<(String, String)>>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "projects").await?;
    query.search_client_name = ctx.is_module_enabled(&conn, "clients").await?;
    query.raw_cf_params = raw_pairs
        .into_iter()
        .filter(|(k, _)| k.starts_with("cf.") || k.starts_with("cf_"))
        .collect();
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
    #[serde(default)]
    pub scope_text: Option<String>,
    #[serde(default)]
    pub currency: Option<String>,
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
        Some(mut data) => {
            if !ctx.can_see_cost()
                && let Some(obj) = data.as_object_mut()
            {
                obj.remove("budget");
            }
            Ok(Json(data))
        }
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
    let summary =
        crate::db::projects::portfolio_profitability_summary(&conn, ctx.org_id, ctx.can_see_cost())
            .await?;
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
    let res = crate::db::projects::project_profitability(
        &conn,
        ctx.org_id,
        project_id,
        ctx.can_see_cost(),
    )
    .await?;
    Ok(Json(res))
}

pub async fn authorize_project(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
    Json(payload): Json<AuthorizeProjectPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    let res = db_authorize_project(&conn, ctx.org_id, project_id, ctx.user_id, payload).await?;
    Ok(Json(res))
}

pub async fn list_project_documents(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "projects").await?;
    let docs = db_list_project_documents(&conn, ctx.org_id, project_id).await?;
    Ok(Json(docs))
}

pub async fn create_project_document(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
    Json(payload): Json<ProjectDocumentPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    let doc =
        db_create_project_document(&conn, ctx.org_id, project_id, ctx.user_id, payload).await?;
    Ok(Json(doc))
}

pub async fn delete_project_document(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id, doc_id)): Path<(i64, i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_manage()?;
    db_delete_project_document(&conn, ctx.org_id, project_id, doc_id, ctx.user_id).await?;
    Ok(Json(serde_json::json!({ "status": "ok" })))
}

pub async fn preview_repair_converted(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_manage()?;
    let res = preview_repair_converted_projects(&conn, ctx.org_id).await?;
    Ok(Json(res))
}

pub async fn apply_repair_converted(
    State(state): State<AppState>,
    ctx: OrgContext,
    body: Option<Json<RepairConvertedPayload>>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_manage()?;
    let payload = body.map(|Json(p)| p).unwrap_or_default();
    let res = apply_repair_converted_projects(&conn, ctx.org_id, ctx.user_id, payload).await?;
    Ok(Json(res))
}

pub async fn get_affected_contract_invoices(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_module(&conn, "invoices").await?;
    let res = list_affected_contract_invoices(&conn, ctx.org_id).await?;
    Ok(Json(res))
}
