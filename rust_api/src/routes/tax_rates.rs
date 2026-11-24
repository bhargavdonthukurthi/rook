use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::Value as JsonValue;

use crate::auth::OrgContext;
use crate::db::tax_rates::{self, TaxRatePayload};
use crate::error::AppError;
use crate::state::AppState;

pub async fn list_tax_rates(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<JsonValue>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer", "cashier"])?;
    let rates = tax_rates::list_tax_rates(&conn, ctx.org_id).await?;
    Ok(Json(rates))
}

pub async fn create_tax_rate(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<TaxRatePayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    let rate =
        tax_rates::save_tax_rate(&conn, ctx.org_id, payload, None, Some(ctx.user_id)).await?;
    Ok(Json(rate))
}

pub async fn update_tax_rate(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, tax_rate_id)): Path<(i64, i64)>,
    Json(payload): Json<TaxRatePayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    let rate = tax_rates::save_tax_rate(
        &conn,
        ctx.org_id,
        payload,
        Some(tax_rate_id),
        Some(ctx.user_id),
    )
    .await?;
    Ok(Json(rate))
}

pub async fn delete_tax_rate(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, tax_rate_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    tax_rates::delete_tax_rate(&conn, ctx.org_id, tax_rate_id, Some(ctx.user_id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}
