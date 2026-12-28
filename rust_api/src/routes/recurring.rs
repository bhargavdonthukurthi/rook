use crate::auth::OrgContext;
use crate::db::recurring::{
    CreateRecurringPayload, create_recurring, delete_recurring, generate_invoice_now,
    list_recurring, set_recurring_archived, toggle_recurring, update_recurring,
};
use crate::error::AppError;
use crate::state::AppState;
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Deserialize)]
pub struct GeneratePayload {
    pub expected_run_date: String,
}

#[derive(Debug, Deserialize)]
pub struct TogglePayload {
    pub active: bool,
}

pub async fn list(
    State(state): State<AppState>,
    org_ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    org_ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "invoices").await?;
    let data = list_recurring(&conn, org_ctx.org_id).await?;
    Ok(Json(data))
}

pub async fn create(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Json(payload): Json<CreateRecurringPayload>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    org_ctx.require_role(&["owner", "admin", "member"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "invoices").await?;
    let data = create_recurring(&conn, org_ctx.org_id, org_ctx.user_id, payload).await?;
    Ok((StatusCode::CREATED, Json(data)))
}

pub async fn update(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Path((_org_id, id)): Path<(i64, i64)>,
    Json(payload): Json<CreateRecurringPayload>,
) -> Result<Json<Value>, AppError> {
    org_ctx.require_role(&["owner", "admin", "member"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "invoices").await?;
    let data = update_recurring(&conn, org_ctx.org_id, id, payload).await?;
    Ok(Json(data))
}

pub async fn toggle(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Path((_org_id, id)): Path<(i64, i64)>,
    Json(payload): Json<TogglePayload>,
) -> Result<Json<Value>, AppError> {
    org_ctx.require_role(&["owner", "admin", "member"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "invoices").await?;
    let data = toggle_recurring(&conn, org_ctx.org_id, id, payload.active).await?;
    Ok(Json(data))
}

pub async fn remove(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Path((_org_id, id)): Path<(i64, i64)>,
) -> Result<StatusCode, AppError> {
    org_ctx.require_role(&["owner", "admin"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "invoices").await?;
    delete_recurring(&conn, org_ctx.org_id, org_ctx.user_id, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn generate(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Path((_org_id, id)): Path<(i64, i64)>,
    Json(payload): Json<GeneratePayload>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    org_ctx.require_role(&["owner", "admin", "member"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "invoices").await?;
    let data = generate_invoice_now(&conn, org_ctx.org_id, org_ctx.user_id, id, payload.expected_run_date.trim()).await?;
    Ok((StatusCode::CREATED, Json(data)))
}

async fn set_archive(
    state: AppState,
    org_ctx: OrgContext,
    id: i64,
    archived: bool,
) -> Result<StatusCode, AppError> {
    org_ctx.require_role(&["owner", "admin"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "invoices").await?;
    set_recurring_archived(&conn, org_ctx.org_id, org_ctx.user_id, id, archived).await?;
    Ok(StatusCode::NO_CONTENT)
}
pub async fn archive(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Path((_org_id, id)): Path<(i64, i64)>,
) -> Result<StatusCode, AppError> {
    set_archive(state, org_ctx, id, true).await
}
pub async fn restore(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Path((_org_id, id)): Path<(i64, i64)>,
) -> Result<StatusCode, AppError> {
    set_archive(state, org_ctx, id, false).await
}
