use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    audit::AuditContext,
    auth::OrgContext,
    db::payroll::{
        approve_payroll_run_with_audit as approve_payroll_run, calculate_payroll_run_with_access,
        cancel_payroll_run, delete_pay_group, delete_pay_rate_rule, delete_payroll_run,
        get_pay_group, get_payroll_run, get_payroll_runs_summary, get_payslip, list_pay_groups,
        list_pay_rate_rules, list_payroll_runs_paginated, list_payslips, pay_payroll_run,
        reverse_payroll_payment, save_pay_group, save_pay_rate_rule, save_payroll_run,
        update_payslip,
    },
    error::AppError,
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct PayrollRunFilterQuery {
    pub status: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct PayslipFilterQuery {
    pub run_id: Option<i64>,
    pub employee_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct PayRateRuleFilterQuery {
    pub rule_type: Option<String>,
    pub is_active: Option<bool>,
}

// -------------------------------------------------------------------------
// Payroll Capabilities
// -------------------------------------------------------------------------

pub async fn get_payroll_capabilities_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_payroll(&conn).await?;
    Ok(Json(json!({ "employee_scope": true })))
}

// -------------------------------------------------------------------------
// Payroll Runs
// -------------------------------------------------------------------------

#[derive(Debug, Deserialize, Default)]
pub struct PayrollSummaryQuery {
    pub year: Option<i32>,
}

pub async fn get_payroll_runs_summary_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<PayrollSummaryQuery>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_payroll(&conn).await?;
    if let Some(y) = query.year
        && !(2000..=2100).contains(&y)
    {
        return Err(AppError::UnprocessableEntity(
            "Year must be between 2000 and 2100.".to_string(),
        ));
    }
    let summary = get_payroll_runs_summary(&conn, ctx.org_id, query.year).await?;
    Ok(Json(summary))
}

pub async fn list_payroll_runs_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<PayrollRunFilterQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_payroll(&conn).await?;
    let runs = list_payroll_runs_paginated(
        &conn,
        ctx.org_id,
        query.status.as_deref(),
        query.limit,
        query.offset,
    )
    .await?;
    Ok(Json(runs))
}

pub async fn create_payroll_run_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_payroll(&conn).await?;
    let run = save_payroll_run(&conn, ctx.org_id, &payload, None, Some(ctx.user_id)).await?;
    Ok(Json(run))
}

pub async fn get_payroll_run_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, run_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_payroll(&conn).await?;
    let run = get_payroll_run(&conn, ctx.org_id, run_id).await?;
    Ok(Json(run))
}

pub async fn update_payroll_run_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, run_id)): Path<(i64, i64)>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_payroll(&conn).await?;
    let run =
        save_payroll_run(&conn, ctx.org_id, &payload, Some(run_id), Some(ctx.user_id)).await?;
    Ok(Json(run))
}

pub async fn delete_payroll_run_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, run_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_payroll(&conn).await?;
    delete_payroll_run(&conn, ctx.org_id, run_id, Some(ctx.user_id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn calculate_payroll_run_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, run_id)): Path<(i64, i64)>,
    payload: Option<Json<Value>>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_payroll(&conn).await?;
    let p_ref = payload.as_ref().map(|p| &p.0);
    let can_view_compensation = matches!(ctx.role.as_str(), "owner" | "admin");
    let run = calculate_payroll_run_with_access(
        &conn,
        ctx.org_id,
        run_id,
        p_ref,
        Some(ctx.user_id),
        can_view_compensation,
    )
    .await?;
    Ok(Json(run))
}

pub async fn get_payroll_run_readiness_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, run_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_payroll(&conn).await?;
    let readiness = crate::db::payroll::get_payroll_run_readiness(&conn, ctx.org_id, run_id).await?;
    Ok(Json(readiness))
}

pub async fn approve_payroll_run_handler(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Path((_org_id, run_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_payroll(&conn).await?;
    let actx = audit_ctx.with_org_context(&ctx, None);
    let run =
        approve_payroll_run(&conn, ctx.org_id, run_id, Some(ctx.user_id), Some(&actx)).await?;
    Ok(Json(run))
}

pub async fn pay_payroll_run_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, run_id)): Path<(i64, i64)>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_payroll(&conn).await?;
    let run = pay_payroll_run(&conn, ctx.org_id, run_id, &payload, Some(ctx.user_id)).await?;
    Ok(Json(run))
}

pub async fn archive_payroll_run_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, run_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    ctx.require_role(&["owner", "admin"])?;
    let conn = state.conn()?;
    ctx.require_payroll(&conn).await?;
    Ok(Json(
        crate::db::payroll::set_payroll_run_archived(&conn, ctx.org_id, run_id, ctx.user_id, true)
            .await?,
    ))
}
pub async fn restore_payroll_run_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, run_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    ctx.require_role(&["owner", "admin"])?;
    let conn = state.conn()?;
    ctx.require_payroll(&conn).await?;
    Ok(Json(
        crate::db::payroll::set_payroll_run_archived(&conn, ctx.org_id, run_id, ctx.user_id, false)
            .await?,
    ))
}

pub async fn cancel_payroll_run_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, run_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_payroll(&conn).await?;
    let run = cancel_payroll_run(&conn, ctx.org_id, run_id, Some(ctx.user_id)).await?;
    Ok(Json(run))
}

pub async fn reverse_payroll_payment_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, run_id)): Path<(i64, i64)>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner"])?;
    ctx.require_payroll(&conn).await?;
    Ok(Json(
        reverse_payroll_payment(&conn, ctx.org_id, run_id, &payload, ctx.user_id).await?,
    ))
}

// -------------------------------------------------------------------------
// Payslips
// -------------------------------------------------------------------------

pub async fn list_payslips_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<PayslipFilterQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_payroll(&conn).await?;
    let payslips = list_payslips(&conn, ctx.org_id, query.run_id, query.employee_id).await?;
    Ok(Json(payslips))
}

pub async fn get_payslip_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, payslip_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_payroll(&conn).await?;
    let payslip = get_payslip(&conn, ctx.org_id, payslip_id).await?;
    Ok(Json(payslip))
}

pub async fn update_payslip_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, payslip_id)): Path<(i64, i64)>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_payroll(&conn).await?;
    let payslip =
        update_payslip(&conn, ctx.org_id, payslip_id, &payload, Some(ctx.user_id)).await?;
    Ok(Json(payslip))
}

// -------------------------------------------------------------------------
// Pay Groups
// -------------------------------------------------------------------------

pub async fn list_pay_groups_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_payroll(&conn).await?;
    let groups = list_pay_groups(&conn, ctx.org_id).await?;
    Ok(Json(groups))
}

pub async fn create_pay_group_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_payroll(&conn).await?;
    let group = save_pay_group(&conn, ctx.org_id, &payload, None).await?;
    Ok(Json(group))
}

pub async fn get_pay_group_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, group_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_payroll(&conn).await?;
    let group = get_pay_group(&conn, ctx.org_id, group_id).await?;
    Ok(Json(group))
}

pub async fn update_pay_group_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, group_id)): Path<(i64, i64)>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_payroll(&conn).await?;
    let group = save_pay_group(&conn, ctx.org_id, &payload, Some(group_id)).await?;
    Ok(Json(group))
}

pub async fn delete_pay_group_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, group_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_payroll(&conn).await?;
    delete_pay_group(&conn, ctx.org_id, group_id).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

// -------------------------------------------------------------------------
// Pay Rate Rules
// -------------------------------------------------------------------------

pub async fn list_pay_rate_rules_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<PayRateRuleFilterQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_payroll(&conn).await?;
    let rules = list_pay_rate_rules(
        &conn,
        ctx.org_id,
        None,
        None,
        query.rule_type.as_deref(),
        query.is_active,
    )
    .await?;
    Ok(Json(rules))
}

pub async fn create_pay_rate_rule_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_payroll(&conn).await?;
    let rule = save_pay_rate_rule(&conn, ctx.org_id, &payload, None).await?;
    Ok(Json(rule))
}

pub async fn delete_pay_rate_rule_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, rule_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_payroll(&conn).await?;
    delete_pay_rate_rule(&conn, ctx.org_id, rule_id).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}
