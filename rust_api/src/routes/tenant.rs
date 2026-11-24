use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::Value as JsonValue;

use crate::auth::{CurrentUser, OrgContext};
use crate::db::apikeys::{self, ApiKeyPayload};
use crate::db::automation;
use crate::db::tenant;
use crate::error::AppError;
use crate::state::AppState;

#[derive(Debug, Deserialize, Default)]
pub struct ExportOrgQuery {
    #[serde(default)]
    pub include_files: bool,
}

pub async fn export_organization(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<ExportOrgQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner"])?;

    let export = tenant::export_org(
        &conn,
        ctx.org_id,
        params.include_files,
        Some(ctx.user_id),
    )
    .await?;
    let json_bytes = serde_json::to_vec_pretty(&export).unwrap_or_default();

    let filename = format!("rook-org-{}-export.json", ctx.org_id);
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    headers.insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_str(&format!("attachment; filename=\"{}\"", filename))
            .unwrap_or_else(|_| HeaderValue::from_static("attachment; filename=\"export.json\"")),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));

    Ok((headers, json_bytes).into_response())
}

#[derive(Debug, Deserialize, Default)]
pub struct DeleteOrgQuery {
    #[serde(default)]
    pub confirm: String,
}

pub async fn delete_organization(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<DeleteOrgQuery>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner"])?;
    let res =
        tenant::request_deletion(&conn, ctx.org_id, ctx.user_id, &params.confirm, 30).await?;
    Ok(Json(res))
}

pub async fn list_deleted_organizations(
    State(state): State<AppState>,
    user: CurrentUser,
) -> Result<Json<Vec<JsonValue>>, AppError> {
    let conn = state.conn()?;
    let res =
        tenant::list_pending_deletion(&conn, user.user_id, user.is_super_admin, 30).await?;
    Ok(Json(res))
}

pub async fn restore_deleted_organization(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(deleted_org_id): Path<i64>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    let res =
        tenant::restore_org(&conn, user.user_id, user.is_super_admin, deleted_org_id).await?;
    Ok(Json(res))
}

// ----------------------------------------------------------------------- API keys

pub async fn list_api_key_scopes(ctx: OrgContext) -> Result<Json<Vec<JsonValue>>, AppError> {
    ctx.require_role(&["owner", "admin"])?;
    Ok(Json(apikeys::scope_catalogue()))
}

pub async fn list_api_keys(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<JsonValue>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let keys = apikeys::list_api_keys(&conn, ctx.org_id).await?;
    Ok(Json(keys))
}

pub async fn create_api_key(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<ApiKeyPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let key = apikeys::create_api_key(&conn, ctx.org_id, ctx.user_id, payload).await?;
    Ok(Json(key))
}

pub async fn revoke_api_key(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, key_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    apikeys::revoke_api_key(&conn, ctx.org_id, key_id, Some(ctx.user_id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

// ----------------------------------------------------------------------- Agent Tools

pub async fn agent_tools(ctx: OrgContext) -> Result<Json<JsonValue>, AppError> {
    ctx.require_role(&["owner", "admin", "member", "viewer", "cashier"])?;
    // Return standard agent tools schema
    Ok(Json(serde_json::json!({
        "tools": [
            {
                "name": "get_dashboard",
                "description": "Read dashboard totals",
                "method": "GET",
                "path": "/api/v1/organizations/{org_id}/dashboard",
                "scope": "dashboard:read"
            },
            {
                "name": "list_clients",
                "description": "List clients",
                "method": "GET",
                "path": "/api/v1/organizations/{org_id}/clients",
                "scope": "clients:read"
            },
            {
                "name": "create_client",
                "description": "Create a client",
                "method": "POST",
                "path": "/api/v1/organizations/{org_id}/clients",
                "scope": "clients:write"
            },
            {
                "name": "list_documents",
                "description": "List quotes and invoices",
                "method": "GET",
                "path": "/api/v1/organizations/{org_id}/documents",
                "scope": "documents:read"
            },
            {
                "name": "create_document",
                "description": "Create a draft quote or invoice",
                "method": "POST",
                "path": "/api/v1/organizations/{org_id}/documents",
                "scope": "documents:draft"
            }
        ],
        "definitions": {}
    })))
}

// ---------------------------------------------------------------- Automation Drafts

#[derive(Debug, Deserialize, Default)]
pub struct DraftsQuery {
    pub status: Option<String>,
    pub limit: Option<usize>,
}

pub async fn list_notification_drafts(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<DraftsQuery>,
) -> Result<Json<Vec<JsonValue>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    let drafts = automation::list_drafts(
        &conn,
        ctx.org_id,
        params.status.as_deref().or(Some("pending")),
        params.limit.unwrap_or(100),
    )
    .await?;
    Ok(Json(drafts))
}

pub async fn approve_notification_draft(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, draft_id)): Path<(i64, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let draft =
        automation::decide_draft(&conn, ctx.org_id, ctx.user_id, draft_id, "approved").await?;
    Ok(Json(draft))
}

pub async fn dismiss_notification_draft(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, draft_id)): Path<(i64, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let draft =
        automation::decide_draft(&conn, ctx.org_id, ctx.user_id, draft_id, "dismissed").await?;
    Ok(Json(draft))
}
