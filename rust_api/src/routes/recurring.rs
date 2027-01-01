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
    http::{HeaderMap, StatusCode},
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Deserialize)]
pub struct GeneratePayload {
    pub expected_run_date: String,
    pub expected_revision: i64,
}

#[derive(Debug, Deserialize)]
pub struct TogglePayload {
    pub active: bool,
    pub expected_revision: i64,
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
    headers: HeaderMap,
    Json(payload): Json<CreateRecurringPayload>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    org_ctx.require_role(&["owner", "admin", "member"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "invoices").await?;
    let key = super::idempotency::write_key(&headers, org_ctx.user_id, format!("/organizations/{}/recurring-invoices", org_ctx.org_id), &payload)?;
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    if let Some(data) = super::idempotency::replay(&tx, org_ctx.org_id, key.as_ref()).await? {
        tx.commit().await?;
        return Ok((StatusCode::CREATED, Json(data)));
    }
    let data = create_recurring(&tx, org_ctx.org_id, org_ctx.user_id, payload).await?;
    super::idempotency::remember(&tx, org_ctx.org_id, key.as_ref(), &data).await?;
    tx.commit().await?;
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
    // Keep customer/project validation, the revision check, and the response
    // read in the same write transaction as the schedule update.
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    let data = update_recurring(&tx, org_ctx.org_id, id, payload).await?;
    tx.commit().await?;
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
    let data = toggle_recurring(&conn, org_ctx.org_id, id, payload.active, payload.expected_revision).await?;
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
    let data = generate_invoice_now(&conn, org_ctx.org_id, org_ctx.user_id, id, payload.expected_run_date.trim(), payload.expected_revision).await?;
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
