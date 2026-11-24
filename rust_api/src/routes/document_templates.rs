use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::Value as JsonValue;

use crate::auth::OrgContext;
use crate::db::document_templates::{
    self, DocumentTemplateCreatePayload, DocumentTemplateDefaultPayload,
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
