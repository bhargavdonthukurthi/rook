use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

#[derive(Debug, Default, Deserialize)]
pub struct PaymentsListQuery {
    pub date_from: Option<String>,
    pub date_to: Option<String>,
}

use crate::{
    audit::AuditContext,
    auth::OrgContext,
    db::documents::DocumentPayload,
    db::payments::{
        AllocatePaymentPayload, PaymentIdempotency, PaymentPayload, add_payment as db_add_payment,
        allocate_multi_invoice_payment, get_invoice_summary as db_get_summary,
        list_payment_allocations, list_payments as db_list_payments,
        release_retention as db_release_retention,
        reverse_payment_with_audit as db_reverse_payment,
    },
    error::AppError,
    state::AppState,
};

fn payment_idempotency<T: Serialize>(
    headers: &HeaderMap,
    user_id: i64,
    path: String,
    payload: &T,
) -> Result<Option<PaymentIdempotency>, AppError> {
    let Some(raw) = headers.get("idempotency-key") else { return Ok(None) };
    let key = raw.to_str().map_err(|_| AppError::UnprocessableEntity(
        "Idempotency-Key must be 1-200 characters".into(),
    ))?.trim();
    if key.is_empty() || key.len() > 200 {
        return Err(AppError::UnprocessableEntity("Idempotency-Key must be 1-200 characters".into()));
    }
    let body = serde_json::to_string(payload)
        .map_err(|e| AppError::Internal(format!("Failed to serialize payment: {e}")))?;
    let mut hasher = Sha256::new();
    hasher.update(format!("POST\n{path}\n{body}").as_bytes());
    Ok(Some(PaymentIdempotency {
        principal: format!("user:{user_id}"),
        key: key.to_string(),
        path,
        request_hash: format!("{:x}", hasher.finalize()),
    }))
}

pub async fn list_invoice_payments(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, invoice_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_invoice_payments(&conn).await?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    let payments = db_list_payments(&conn, ctx.org_id, Some(invoice_id), None, None).await?;
    Ok(Json(payments))
}

pub async fn record_payment(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, invoice_id)): Path<(i64, i64)>,
    headers: HeaderMap,
    Json(payload): Json<PaymentPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_invoice_payments(&conn).await?;
    ctx.require_edit()?;
    let idem = payment_idempotency(&headers, ctx.user_id,
        format!("/organizations/{}/invoices/{invoice_id}/payments", ctx.org_id), &payload)?;
    let payment = db_add_payment(&conn, ctx.org_id, ctx.user_id, invoice_id, payload, idem.as_ref()).await?;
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
    crate::db::verify_child(&conn, ctx.org_id, "invoice_payments", payment_id).await?;
    Err(AppError::Conflict(
        "Payments cannot be permanently deleted. Archive and reverse an eligible payment instead."
            .into(),
    ))
}

pub async fn list_all_payments(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<PaymentsListQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_invoice_payments(&conn).await?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    let payments = db_list_payments(
        &conn,
        ctx.org_id,
        None,
        query.date_from.as_deref(),
        query.date_to.as_deref(),
    )
    .await?;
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
    headers: HeaderMap,
    Json(payload): Json<AllocatePaymentPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_invoice_payments(&conn).await?;
    ctx.require_edit()?;
    let idem = payment_idempotency(&headers, ctx.user_id,
        format!("/organizations/{}/payments/allocate", ctx.org_id), &payload)?;
    let res = allocate_multi_invoice_payment(&conn, ctx.org_id, ctx.user_id, payload, idem.as_ref()).await?;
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

pub async fn archived(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<Value>>, AppError> {
    ctx.require_role(&["owner"])?;
    let conn = state.conn()?;
    ctx.require_invoice_payments(&conn).await?;
    Ok(Json(
        crate::db::payment_archives::list(&conn, ctx.org_id).await?,
    ))
}
pub async fn reversals(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<Value>>, AppError> {
    ctx.require_role(&["owner"])?;
    let conn = state.conn()?;
    ctx.require_invoice_payments(&conn).await?;
    Ok(Json(
        crate::db::payment_archives::reversals(&conn, ctx.org_id).await?,
    ))
}
async fn set_archive(
    state: AppState,
    ctx: OrgContext,
    id: i64,
    archive: bool,
) -> Result<StatusCode, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    ctx.require_invoice_payments(&conn).await?;
    crate::db::payment_archives::set(&conn, ctx.org_id, ctx.user_id, id, archive).await?;
    Ok(StatusCode::NO_CONTENT)
}
pub async fn archive(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, id)): Path<(i64, i64)>,
) -> Result<StatusCode, AppError> {
    set_archive(state, ctx, id, true).await
}
pub async fn restore(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, id)): Path<(i64, i64)>,
) -> Result<StatusCode, AppError> {
    set_archive(state, ctx, id, false).await
}
pub async fn reverse(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Path((_org, id)): Path<(i64, i64)>,
) -> Result<StatusCode, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    ctx.require_invoice_payments(&conn).await?;
    let actx = audit_ctx.with_org_context(&ctx, None);
    db_reverse_payment(&conn, ctx.org_id, ctx.user_id, id, Some(&actx)).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Explicit group action: every allocation is reversed together or none are.
pub async fn reverse_group(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Path((_org, id)): Path<(i64, i64)>,
) -> Result<StatusCode, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    ctx.require_invoice_payments(&conn).await?;
    let actx = audit_ctx.with_org_context(&ctx, None);
    crate::db::payments::reverse_payment_group_with_audit(&conn, ctx.org_id, ctx.user_id, id, &actx).await?;
    Ok(StatusCode::NO_CONTENT)
}
