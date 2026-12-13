use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    auth::OrgContext,
    db::employee_financials::{
        approve_reimbursement, delete_advance, delete_loan, delete_reimbursement, disburse_advance,
        disburse_loan, get_advance, get_employee_financial_summary, get_loan, get_reimbursement,
        list_advances, list_employee_ledger, list_loans, list_reimbursements, pay_reimbursement,
        reject_reimbursement, repay_advance, repay_loan, save_advance, save_loan,
        save_reimbursement, submit_reimbursement,
    },
    error::AppError,
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct AdvanceFilterQuery {
    pub employee_id: Option<i64>,
    pub status: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct LoanFilterQuery {
    pub employee_id: Option<i64>,
    pub status: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ReimbursementFilterQuery {
    pub employee_id: Option<i64>,
    pub status: Option<String>,
    pub project_id: Option<i64>,
}

pub async fn list_archived_financial_records_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, kind)): Path<(i64, String)>,
) -> Result<Json<Vec<Value>>, AppError> {
    ctx.require_role(&["owner"])?;
    let conn = state.conn()?;
    ctx.require_module(&conn, "employees").await?;
    Ok(Json(
        crate::db::employee_financials::list_archived_financial_records(&conn, ctx.org_id, &kind)
            .await?,
    ))
}
pub async fn archive_financial_record_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, kind, id)): Path<(i64, String, i64)>,
) -> Result<Json<Value>, AppError> {
    ctx.require_role(&["owner", "admin"])?;
    let conn = state.conn()?;
    ctx.require_module(&conn, "employees").await?;
    Ok(Json(
        crate::db::employee_financials::set_financial_record_archived(
            &conn,
            ctx.org_id,
            ctx.user_id,
            &kind,
            id,
            true,
        )
        .await?,
    ))
}
pub async fn restore_financial_record_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, kind, id)): Path<(i64, String, i64)>,
) -> Result<Json<Value>, AppError> {
    ctx.require_role(&["owner", "admin"])?;
    let conn = state.conn()?;
    ctx.require_module(&conn, "employees").await?;
    Ok(Json(
        crate::db::employee_financials::set_financial_record_archived(
            &conn,
            ctx.org_id,
            ctx.user_id,
            &kind,
            id,
            false,
        )
        .await?,
    ))
}

// -------------------------------------------------------------------------
// Advances
// -------------------------------------------------------------------------

pub async fn list_advances_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<AdvanceFilterQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "employees").await?;
    let advances = list_advances(
        &conn,
        ctx.org_id,
        query.employee_id,
        query.status.as_deref(),
    )
    .await?;
    Ok(Json(advances))
}

pub async fn create_advance_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    ctx.require_module(&conn, "employees").await?;
    let adv = save_advance(
        &conn,
        ctx.org_id,
        employee_id,
        None,
        &payload,
        Some(ctx.user_id),
    )
    .await?;
    Ok(Json(adv))
}

pub async fn get_advance_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, advance_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "employees").await?;
    let adv = get_advance(&conn, ctx.org_id, advance_id).await?;
    Ok(Json(adv))
}

pub async fn update_advance_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, advance_id)): Path<(i64, i64)>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    let existing = get_advance(&conn, ctx.org_id, advance_id).await?;
    let employee_id = existing
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let adv = save_advance(
        &conn,
        ctx.org_id,
        employee_id,
        Some(advance_id),
        &payload,
        Some(ctx.user_id),
    )
    .await?;
    Ok(Json(adv))
}

pub async fn disburse_advance_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, advance_id)): Path<(i64, i64)>,
    payload: Option<Json<Value>>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    let disbursed_date = payload
        .as_ref()
        .and_then(|p| p.get("disbursed_date"))
        .and_then(|v| v.as_str());
    let adv = disburse_advance(
        &conn,
        ctx.org_id,
        advance_id,
        disbursed_date,
        Some(ctx.user_id),
    )
    .await?;
    Ok(Json(adv))
}

pub async fn repay_advance_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, advance_id)): Path<(i64, i64)>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    let adv = repay_advance(&conn, ctx.org_id, advance_id, &payload, Some(ctx.user_id)).await?;
    Ok(Json(adv))
}

pub async fn delete_advance_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, advance_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    delete_advance(&conn, ctx.org_id, advance_id).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

// -------------------------------------------------------------------------
// Loans
// -------------------------------------------------------------------------

pub async fn list_loans_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<LoanFilterQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "employees").await?;
    let loans = list_loans(
        &conn,
        ctx.org_id,
        query.employee_id,
        query.status.as_deref(),
    )
    .await?;
    Ok(Json(loans))
}

pub async fn create_loan_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    let loan = save_loan(
        &conn,
        ctx.org_id,
        employee_id,
        None,
        &payload,
        Some(ctx.user_id),
    )
    .await?;
    Ok(Json(loan))
}

pub async fn get_loan_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, loan_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "employees").await?;
    let loan = get_loan(&conn, ctx.org_id, loan_id).await?;
    Ok(Json(loan))
}

pub async fn update_loan_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, loan_id)): Path<(i64, i64)>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    let existing = get_loan(&conn, ctx.org_id, loan_id).await?;
    let employee_id = existing
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let loan = save_loan(
        &conn,
        ctx.org_id,
        employee_id,
        Some(loan_id),
        &payload,
        Some(ctx.user_id),
    )
    .await?;
    Ok(Json(loan))
}

pub async fn disburse_loan_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, loan_id)): Path<(i64, i64)>,
    payload: Option<Json<Value>>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    let disbursed_date = payload
        .as_ref()
        .and_then(|p| p.get("disbursed_date"))
        .and_then(|v| v.as_str());
    let loan = disburse_loan(
        &conn,
        ctx.org_id,
        loan_id,
        disbursed_date,
        Some(ctx.user_id),
    )
    .await?;
    Ok(Json(loan))
}

pub async fn repay_loan_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, loan_id)): Path<(i64, i64)>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    let loan = repay_loan(&conn, ctx.org_id, loan_id, &payload, Some(ctx.user_id)).await?;
    Ok(Json(loan))
}

pub async fn delete_loan_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, loan_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    delete_loan(&conn, ctx.org_id, loan_id).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

// -------------------------------------------------------------------------
// Reimbursements
// -------------------------------------------------------------------------

pub async fn list_reimbursements_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<ReimbursementFilterQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "employees").await?;
    let reims = list_reimbursements(
        &conn,
        ctx.org_id,
        query.employee_id,
        query.status.as_deref(),
        query.project_id,
    )
    .await?;
    Ok(Json(reims))
}

pub async fn create_reimbursement_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    ctx.require_module(&conn, "employees").await?;
    let claim = save_reimbursement(&conn, ctx.org_id, employee_id, None, &payload).await?;
    Ok(Json(claim))
}

pub async fn get_reimbursement_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, claim_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "employees").await?;
    let claim = get_reimbursement(&conn, ctx.org_id, claim_id).await?;
    Ok(Json(claim))
}

pub async fn update_reimbursement_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, claim_id)): Path<(i64, i64)>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    ctx.require_module(&conn, "employees").await?;
    let existing = get_reimbursement(&conn, ctx.org_id, claim_id).await?;
    let employee_id = existing
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let claim =
        save_reimbursement(&conn, ctx.org_id, employee_id, Some(claim_id), &payload).await?;
    Ok(Json(claim))
}

pub async fn submit_reimbursement_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, claim_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    ctx.require_module(&conn, "employees").await?;
    let claim = submit_reimbursement(&conn, ctx.org_id, claim_id).await?;
    Ok(Json(claim))
}

pub async fn approve_reimbursement_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, claim_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    let claim = approve_reimbursement(&conn, ctx.org_id, claim_id, Some(ctx.user_id)).await?;
    Ok(Json(claim))
}

pub async fn reject_reimbursement_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, claim_id)): Path<(i64, i64)>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    let reason = payload.get("reason").and_then(|v| v.as_str());
    let claim = reject_reimbursement(&conn, ctx.org_id, claim_id, reason).await?;
    Ok(Json(claim))
}

pub async fn pay_reimbursement_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, claim_id)): Path<(i64, i64)>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    let claim = pay_reimbursement(&conn, ctx.org_id, claim_id, &payload, Some(ctx.user_id)).await?;
    Ok(Json(claim))
}

pub async fn delete_reimbursement_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, claim_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    delete_reimbursement(&conn, ctx.org_id, claim_id).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

// -------------------------------------------------------------------------
// Ledger & Financial Summary
// -------------------------------------------------------------------------

pub async fn get_employee_financial_summary_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "employees").await?;
    let summary = get_employee_financial_summary(&conn, ctx.org_id, employee_id).await?;
    Ok(Json(summary))
}

pub async fn get_employee_ledger_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "employees").await?;
    let ledger = list_employee_ledger(&conn, ctx.org_id, employee_id).await?;
    Ok(Json(ledger))
}
