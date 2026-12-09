use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    auth::OrgContext,
    db::documents::DocumentPayload,
    db::payment_applications::{
        PaymentApplicationPayload, PaymentApplicationStatusPayload,
        convert_payment_application_to_invoice as db_convert_pay_app,
        get_next_payment_application_baseline as db_get_baseline,
        get_payment_application as db_get_pay_app,
        list_payment_applications_paginated as db_list_pay_apps,
        save_payment_application as db_save_pay_app,
        update_payment_application as db_update_pay_app,
        update_payment_application_status as db_update_status,
    },
    error::AppError,
    state::AppState,
};

#[derive(Deserialize)]
pub struct PaymentApplicationQuery {
    pub project_id: Option<i64>,
    pub contract_id: Option<i64>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

pub async fn list_payment_applications(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<PaymentApplicationQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_payment_applications(&conn).await?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    let items = db_list_pay_apps(
        &conn,
        ctx.org_id,
        query.project_id,
        query.contract_id,
        query.limit,
        query.offset,
    )
    .await?;
    Ok(Json(items))
}

pub async fn get_payment_application(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, app_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_payment_applications(&conn).await?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    let app = db_get_pay_app(&conn, ctx.org_id, app_id).await?;
    match app {
        Some(data) => Ok(Json(data)),
        None => Err(AppError::CustomNotFound(
            "Payment application not found".to_string(),
        )),
    }
}

pub async fn get_payment_application_baseline(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_payment_applications(&conn).await?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    let baseline = db_get_baseline(&conn, ctx.org_id, contract_id).await?;
    Ok(Json(baseline))
}

pub async fn create_payment_application(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<PaymentApplicationPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_payment_applications(&conn).await?;
    ctx.require_edit()?;
    let app = db_save_pay_app(&conn, ctx.org_id, ctx.user_id, payload).await?;
    Ok(Json(app))
}

pub async fn update_payment_application(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, app_id)): Path<(i64, i64)>,
    Json(payload): Json<PaymentApplicationPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_payment_applications(&conn).await?;
    ctx.require_edit()?;
    let app = db_update_pay_app(&conn, ctx.org_id, ctx.user_id, app_id, payload).await?;
    Ok(Json(app))
}

pub async fn update_payment_application_status(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, app_id)): Path<(i64, i64)>,
    Json(payload): Json<PaymentApplicationStatusPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_payment_applications(&conn).await?;
    ctx.require_edit()?;
    let app = db_update_status(&conn, ctx.org_id, ctx.user_id, app_id, &payload.status).await?;
    Ok(Json(app))
}

pub async fn convert_payment_application_to_invoice(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, app_id)): Path<(i64, i64)>,
    Json(payload): Json<DocumentPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_payment_applications(&conn).await?;
    ctx.require_edit()?;
    let res = db_convert_pay_app(&conn, ctx.org_id, ctx.user_id, app_id, payload).await?;
    Ok(Json(res))
}
