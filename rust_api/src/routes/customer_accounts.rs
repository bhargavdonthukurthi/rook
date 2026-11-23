use axum::{
    Json,
    extract::{Path, Query, State},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    auth::OrgContext,
    db::customer_accounts::{self, *},
    error::AppError,
    state::AppState,
};

#[derive(Deserialize)]
pub struct ListAccountsQuery {
    pub q: Option<String>,
    #[serde(default)]
    pub only_owing: bool,
    #[serde(default)]
    pub overdue: bool,
    #[serde(default)]
    pub include_walk_in: bool,
    #[serde(default = "default_page_limit")]
    pub limit: i64,
    #[serde(default)]
    pub offset: i64,
    #[serde(default)]
    pub over_limit: bool,
}

fn default_page_limit() -> i64 {
    50
}

#[derive(Deserialize)]
pub struct OverviewQuery {
    #[serde(default = "default_overview_days")]
    pub days: i64,
}

fn default_overview_days() -> i64 {
    30
}

#[derive(Deserialize)]
pub struct PaymentsQuery {
    #[serde(default = "default_page_limit")]
    pub limit: i64,
    #[serde(default)]
    pub offset: i64,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub method: Option<String>,
    pub q: Option<String>,
}

#[derive(Deserialize)]
pub struct StatementQuery {
    pub from: Option<String>,
    pub to: Option<String>,
}

#[derive(Deserialize)]
pub struct SettlementPreviewQuery {
    pub amount_minor: i64,
    pub entry_date: Option<String>,
}

#[derive(Deserialize)]
pub struct CreditCheckQuery {
    #[serde(default)]
    pub amount_minor: i64,
}

pub async fn list_customer_accounts(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<ListAccountsQuery>,
) -> Result<Response, AppError> {
    ctx.require_read()?;
    let res = customer_accounts::list_customer_accounts(
        &state.db,
        ctx.org_id,
        query.q.as_deref(),
        query.only_owing,
        query.overdue,
        query.include_walk_in,
        query.limit,
        query.offset,
        query.over_limit,
    )
    .await?;
    Ok(Json(res).into_response())
}

pub async fn get_customer_accounts_overview(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<OverviewQuery>,
) -> Result<Response, AppError> {
    ctx.require_read()?;
    let res = customer_accounts::get_customer_accounts_overview(&state.db, ctx.org_id, query.days)
        .await?;
    Ok(Json(res).into_response())
}

pub async fn list_account_payments(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<PaymentsQuery>,
) -> Result<Response, AppError> {
    ctx.require_read()?;
    let res = customer_accounts::list_account_payments(
        &state.db,
        ctx.org_id,
        query.limit,
        query.offset,
        query.date_from.as_deref(),
        query.date_to.as_deref(),
        query.method.as_deref(),
        query.q.as_deref(),
    )
    .await?;
    Ok(Json(res).into_response())
}

pub async fn get_walk_in_client(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Response, AppError> {
    ctx.require_counter()?;
    let res = customer_accounts::get_walk_in_client(&state.db, ctx.org_id).await?;
    Ok(Json(res).into_response())
}

pub async fn import_customers(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<Value>,
) -> Result<Response, AppError> {
    ctx.require_edit()?;
    let res =
        customer_accounts::import_customers(&state.db, ctx.org_id, Some(ctx.user_id), payload)
            .await?;
    Ok(Json(res).into_response())
}

pub async fn get_customer_statement(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Query(query): Query<StatementQuery>,
) -> Result<Response, AppError> {
    ctx.require_read()?;
    let res = customer_accounts::get_customer_statement(
        &state.db,
        ctx.org_id,
        client_id,
        query.from.as_deref(),
        query.to.as_deref(),
    )
    .await?;
    Ok(Json(res).into_response())
}

pub async fn record_sale(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Json(payload): Json<AccountSalePayload>,
) -> Result<Response, AppError> {
    ctx.require_counter()?;
    crate::db::day_close::ensure_day_open(&state.db, ctx.org_id, Some(&payload.entry_date)).await?;
    let res = customer_accounts::record_sale(
        &state.db,
        ctx.org_id,
        Some(ctx.user_id),
        client_id,
        payload,
        Some(&ctx.role),
    )
    .await?;
    Ok(Json(res).into_response())
}

pub async fn record_customer_payment(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Json(payload): Json<AccountPaymentPayload>,
) -> Result<Response, AppError> {
    ctx.require_counter()?;
    crate::db::day_close::ensure_day_open(&state.db, ctx.org_id, Some(&payload.entry_date)).await?;
    let res = customer_accounts::record_payment(
        &state.db,
        ctx.org_id,
        Some(ctx.user_id),
        client_id,
        payload,
        Some(&ctx.role),
    )
    .await?;
    Ok(Json(res).into_response())
}

pub async fn preview_settlement(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Query(query): Query<SettlementPreviewQuery>,
) -> Result<Response, AppError> {
    ctx.require_read()?;
    let res = customer_accounts::preview_payment_settlement(
        &state.db,
        ctx.org_id,
        client_id,
        query.amount_minor,
        query.entry_date,
    )
    .await?;
    Ok(Json(res).into_response())
}

pub async fn get_credit_check(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Query(query): Query<CreditCheckQuery>,
) -> Result<Response, AppError> {
    ctx.require_read()?;
    let res =
        customer_accounts::get_credit_check(&state.db, ctx.org_id, client_id, query.amount_minor)
            .await?;
    Ok(Json(res).into_response())
}

pub async fn set_credit_terms(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Json(payload): Json<CreditTermsPayload>,
) -> Result<Response, AppError> {
    ctx.require_admin()?;
    let res =
        customer_accounts::set_credit_terms(&state.db, ctx.org_id, client_id, payload).await?;
    Ok(Json(res).into_response())
}

pub async fn record_return(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Json(payload): Json<AccountReturnPayload>,
) -> Result<Response, AppError> {
    ctx.require_counter()?;
    crate::db::day_close::ensure_day_open(&state.db, ctx.org_id, Some(&payload.entry_date)).await?;
    let res = customer_accounts::record_return(
        &state.db,
        ctx.org_id,
        Some(ctx.user_id),
        client_id,
        payload,
        Some(&ctx.role),
    )
    .await?;
    Ok(Json(res).into_response())
}

pub async fn set_opening_balance(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Json(payload): Json<AccountOpeningPayload>,
) -> Result<Response, AppError> {
    ctx.require_edit()?;
    let res = customer_accounts::set_opening_balance(
        &state.db,
        ctx.org_id,
        Some(ctx.user_id),
        client_id,
        payload,
    )
    .await?;
    Ok(Json(res).into_response())
}

pub async fn record_account_adjustment(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Json(payload): Json<AccountAdjustmentPayload>,
) -> Result<Response, AppError> {
    ctx.require_admin()?;
    crate::db::day_close::ensure_day_open(&state.db, ctx.org_id, Some(&payload.entry_date)).await?;
    let res = customer_accounts::record_account_adjustment(
        &state.db,
        ctx.org_id,
        Some(ctx.user_id),
        client_id,
        payload,
    )
    .await?;
    Ok(Json(res).into_response())
}

pub async fn record_refund(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Json(payload): Json<AccountRefundPayload>,
) -> Result<Response, AppError> {
    ctx.require_admin()?;
    crate::db::day_close::ensure_day_open(&state.db, ctx.org_id, Some(&payload.entry_date)).await?;
    let res = customer_accounts::record_refund(
        &state.db,
        ctx.org_id,
        Some(ctx.user_id),
        client_id,
        payload,
    )
    .await?;
    Ok(Json(res).into_response())
}

pub async fn void_account_entry(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, entry_id)): Path<(i64, i64)>,
    Json(payload): Json<AccountVoidPayload>,
) -> Result<Response, AppError> {
    ctx.require_admin()?;
    let mut rows = state
        .db
        .query(
            "SELECT entry_date FROM account_entries WHERE org_id = ? AND id = ?",
            [
                libsql::Value::Integer(ctx.org_id),
                libsql::Value::Integer(entry_id),
            ],
        )
        .await?;
    if let Some(r) = rows.next().await? {
        let ed = r.get_value(0)?.as_text().map(|s| s.to_string());
        crate::db::day_close::ensure_day_open(&state.db, ctx.org_id, ed.as_deref()).await?;
    }
    let res = customer_accounts::void_account_entry(
        &state.db,
        ctx.org_id,
        Some(ctx.user_id),
        entry_id,
        payload,
    )
    .await?;
    Ok(Json(res).into_response())
}
