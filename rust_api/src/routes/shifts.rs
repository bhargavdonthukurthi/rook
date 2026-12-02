use crate::auth::OrgContext;
use crate::db::shifts::{
    CloseShiftPayload, OpenShiftPayload, close_shift, list_shifts, open_shift,
};
use crate::error::AppError;
use crate::state::AppState;
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde_json::Value;

pub async fn list(
    State(state): State<AppState>,
    org_ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    org_ctx.require_role(&["owner", "admin", "member", "cashier"])?;
    let conn = state.db.connect()?;
    let data = list_shifts(&conn, org_ctx.org_id, org_ctx.user_id).await?;
    Ok(Json(data))
}

pub async fn open(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Json(payload): Json<OpenShiftPayload>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    org_ctx.require_role(&["owner", "admin", "member", "cashier"])?;
    let conn = state.db.connect()?;
    let data = open_shift(&conn, org_ctx.org_id, org_ctx.user_id, payload).await?;
    Ok((StatusCode::CREATED, Json(data)))
}

pub async fn close(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Path((_org_id, shift_id)): Path<(i64, i64)>,
    Json(payload): Json<CloseShiftPayload>,
) -> Result<Json<Value>, AppError> {
    org_ctx.require_role(&["owner", "admin", "member", "cashier"])?;
    let conn = state.db.connect()?;
    let data = close_shift(&conn, org_ctx.org_id, org_ctx.user_id, shift_id, payload).await?;
    Ok(Json(data))
}
