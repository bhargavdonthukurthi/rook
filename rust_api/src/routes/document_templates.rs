use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::Value as JsonValue;

use crate::auth::OrgContext;
use crate::db::document_templates::{
    self, ClientTemplateDefaultPayload, DocumentTemplateCreatePayload,
    DocumentTemplateDefaultPayload, DocumentTemplateRestorePayload,
    DocumentTemplateUpdatePayload,
};
use crate::error::AppError;
use crate::state::AppState;

pub async fn list_document_templates(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer", "cashier"])?;
    let templates = document_templates::list_templates(&conn, ctx.org_id).await?;
    Ok(Json(templates))
}

pub async fn create_document_template(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<DocumentTemplateCreatePayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let template =
        document_templates::create_template(&conn, ctx.org_id, Some(ctx.user_id), payload)
            .await?;
    Ok(Json(template))
}

pub async fn set_document_template_default(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, kind)): Path<(i64, String)>,
    Json(payload): Json<DocumentTemplateDefaultPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let res = document_templates::set_default(
        &conn,
        ctx.org_id,
        Some(ctx.user_id),
        &kind,
        payload.template_id.as_deref(),
    )
    .await?;
    Ok(Json(res))
}

pub async fn get_document_template(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, template_id)): Path<(i64, String)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer", "cashier"])?;
    let template = document_templates::get_template(&conn, ctx.org_id, &template_id).await?;
    Ok(Json(template))
}

pub async fn update_document_template(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, template_id)): Path<(i64, String)>,
    Json(payload): Json<DocumentTemplateUpdatePayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let template = document_templates::update_template(
        &conn,
        ctx.org_id,
        Some(ctx.user_id),
        &template_id,
        payload,
    )
    .await?;
    Ok(Json(template))
}

pub async fn delete_document_template(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, template_id)): Path<(i64, String)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    document_templates::delete_template(&conn, ctx.org_id, Some(ctx.user_id), &template_id)
        .await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn get_document_template_usage(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer", "cashier"])?;
    let usage = document_templates::usage_counts(&conn, ctx.org_id).await?;
    Ok(Json(usage))
}

pub async fn list_document_template_versions(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, template_id)): Path<(i64, String)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer", "cashier"])?;
    let versions = document_templates::list_versions(&conn, ctx.org_id, &template_id).await?;
    Ok(Json(versions))
}

pub async fn get_document_template_version(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, template_id, version)): Path<(i64, String, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer", "cashier"])?;
    let ver = document_templates::get_version(&conn, ctx.org_id, &template_id, version).await?;
    Ok(Json(ver))
}

pub async fn restore_document_template_version(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, template_id, version)): Path<(i64, String, i64)>,
    Json(payload): Json<DocumentTemplateRestorePayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let restored = document_templates::restore_version(
        &conn,
        ctx.org_id,
        Some(ctx.user_id),
        &template_id,
        version,
        payload.version,
    )
    .await?;
    Ok(Json(restored))
}

pub async fn get_client_template_defaults(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    let defaults = document_templates::get_client_defaults(&conn, ctx.org_id, client_id).await?;
    Ok(Json(defaults))
}

pub async fn set_client_template_default(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Json(payload): Json<ClientTemplateDefaultPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let defaults = document_templates::set_client_default(
        &conn,
        ctx.org_id,
        Some(ctx.user_id),
        client_id,
        &payload.kind,
        payload.template_id.as_deref(),
    )
    .await?;
    Ok(Json(defaults))
}
