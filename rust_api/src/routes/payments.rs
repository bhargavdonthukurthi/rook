use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::Value;

use crate::{
    auth::OrgContext,
    db::documents::DocumentPayload,
    db::payments::{
        AllocatePaymentPayload, PaymentPayload, add_payment as db_add_payment,
        allocate_multi_invoice_payment, delete_payment as db_delete_payment,
        get_invoice_summary as db_get_summary, list_payment_allocations,
        list_payments as db_list_payments, release_retention as db_release_retention,
    },
    error::AppError,
    state::AppState,
};

pub async fn list_invoice_payments(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, invoice_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_invoice_payments(&conn).await?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    let payments = db_list_payments(&conn, ctx.org_id, Some(invoice_id)).await?;
    Ok(Json(payments))
}

pub async fn record_payment(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, invoice_id)): Path<(i64, i64)>,
    Json(payload): Json<PaymentPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_invoice_payments(&conn).await?;
    ctx.require_edit()?;
    let payment = db_add_payment(&conn, ctx.org_id, ctx.user_id, invoice_id, payload).await?;
    Ok(Json(payment))
}

pub async fn remove_payment(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, payment_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_invoice_payments(&conn).await?;
    ctx.require_manage()?;
    db_delete_payment(&conn, ctx.org_id, ctx.user_id, payment_id).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn list_all_payments(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_invoice_payments(&conn).await?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    let payments = db_list_payments(&conn, ctx.org_id, None).await?;
    Ok(Json(payments))
}

pub async fn retention_release(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, invoice_id)): Path<(i64, i64)>,
    Json(payload): Json<DocumentPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_progressive_billing(&conn).await?;
    ctx.require_edit()?;
    let res = db_release_retention(&conn, ctx.org_id, ctx.user_id, invoice_id, payload).await?;
    Ok(Json(res))
}

pub async fn invoice_summary(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "invoices").await?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    let summary = db_get_summary(&conn, ctx.org_id).await?;
    Ok(Json(summary))
}

pub async fn allocate_payment(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<AllocatePaymentPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_invoice_payments(&conn).await?;
    ctx.require_edit()?;
    let res = allocate_multi_invoice_payment(&conn, ctx.org_id, ctx.user_id, payload).await?;
    Ok(Json(res))
}

pub async fn get_payment_allocations(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, payment_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_invoice_payments(&conn).await?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    let res = list_payment_allocations(&conn, ctx.org_id, payment_id).await?;
    Ok(Json(res))
}
