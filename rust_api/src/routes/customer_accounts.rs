use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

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
    pub sort: Option<String>,
}

fn default_page_limit() -> i64 {
    50
}

#[derive(Deserialize)]
pub struct OverviewQuery {
    #[serde(default = "default_overview_days")]
    pub days: i64,
    pub scope: Option<String>,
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
    let conn = state.conn()?;
    ctx.require_retail_read()?;
    ctx.require_customer_accounts(&conn).await?;
    let res = customer_accounts::list_customer_accounts(
        &conn,
        ctx.org_id,
        query.q.as_deref(),
        query.only_owing,
        query.overdue,
        query.include_walk_in,
        query.limit.clamp(1, 200),
        query.offset.max(0),
        query.over_limit,
        query.sort.as_deref(),
    )
    .await?;
    Ok(Json(res).into_response())
}

pub async fn get_customer_accounts_overview(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<OverviewQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_retail_read()?;
    ctx.require_customer_accounts(&conn).await?;
    let scope = query
        .scope
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("report");
    let operational = match scope {
        "operational" => true,
        "report" => false,
        other => {
            return Err(AppError::UnprocessableEntity(format!(
                "Invalid overview scope '{other}'. Expected 'operational' or 'report'."
            )));
        }
    };
    let res = customer_accounts::get_customer_accounts_overview_scoped(
        &conn,
        ctx.org_id,
        query.days,
        operational,
    )
    .await?;
    Ok(Json(res).into_response())
}

pub async fn list_account_payments(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<PaymentsQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_retail_read()?;
    ctx.require_customer_accounts(&conn).await?;
    let res = customer_accounts::list_account_payments(
        &conn,
        ctx.org_id,
        query.limit.clamp(1, 200),
        query.offset.max(0),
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
    let conn = state.conn()?;
    ctx.require_counter()?;
    ctx.require_sale_entry(&conn).await?;
    let res = customer_accounts::get_walk_in_client(&conn, ctx.org_id).await?;
    Ok(Json(res).into_response())
}

pub async fn import_customers(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<Value>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_edit()?;
    ctx.require_customer_accounts(&conn).await?;
    let res =
        customer_accounts::import_customers(&conn, ctx.org_id, Some(ctx.user_id), payload).await?;
    Ok(Json(res).into_response())
}

pub async fn get_customer_statement(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Query(query): Query<StatementQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_retail_read()?;
    ctx.require_customer_accounts(&conn).await?;
    let res = customer_accounts::get_customer_statement(
        &conn,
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
    headers: HeaderMap,
    Json(payload): Json<AccountSalePayload>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_counter()?;
    ctx.require_sale_entry(&conn).await?;

    let endpoint = format!(
        "/api/v1/organizations/{}/customer-accounts/{}/sales",
        ctx.org_id, client_id
    );
    let principal = format!("user:{}", ctx.user_id);

    let idempotency = match headers.get("idempotency-key") {
        Some(raw) => {
            let key = raw
                .to_str()
                .map_err(|_| {
                    AppError::UnprocessableEntity(
                        "Idempotency-Key must be 1-200 characters".to_string(),
                    )
                })?
                .trim()
                .to_string();
            if key.is_empty() || key.len() > 200 {
                return Err(AppError::UnprocessableEntity(
                    "Idempotency-Key must be 1-200 characters".to_string(),
                ));
            }
            let body_json = serde_json::to_string(&payload).map_err(|e| {
                AppError::Internal(format!("Failed to serialize sale payload: {}", e))
            })?;
            let mut hasher = Sha256::new();
            hasher.update(format!("POST\n{}\n{}", endpoint, body_json).as_bytes());
            let request_hash = format!("{:x}", hasher.finalize());

            if let Some(replay) = customer_accounts::lookup_idempotency_key(
                &conn,
                ctx.org_id,
                &principal,
                &key,
                &request_hash,
            )
            .await?
            {
                return Ok((
                    StatusCode::OK,
                    [("idempotent-replay", HeaderValue::from_static("true"))],
                    Json(replay),
                )
                    .into_response());
            }

            Some(customer_accounts::SaleIdempotencyRecord {
                principal,
                idem_key: key,
                path: endpoint,
                request_hash,
            })
        }
        None => None,
    };

    crate::db::day_close::ensure_day_open(&conn, ctx.org_id, Some(&payload.entry_date)).await?;
    let res = match customer_accounts::record_sale_with_idempotency(
        &conn,
        ctx.org_id,
        Some(ctx.user_id),
        client_id,
        payload,
        Some(&ctx.role),
        idempotency.as_ref(),
    )
    .await
    {
        Ok(res) => res,
        Err(AppError::Database(err)) => {
            if let Some(ref idem) = idempotency
                && err.to_string().contains("UNIQUE constraint failed")
                && let Some(replay) = customer_accounts::lookup_idempotency_key(
                    &conn,
                    ctx.org_id,
                    &idem.principal,
                    &idem.idem_key,
                    &idem.request_hash,
                )
                .await?
            {
                return Ok((
                    StatusCode::OK,
                    [("idempotent-replay", HeaderValue::from_static("true"))],
                    Json(replay),
                )
                    .into_response());
            }
            return Err(AppError::Database(err));
        }
        Err(e) => return Err(e),
    };
    Ok(Json(res).into_response())
}

pub async fn record_customer_payment(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Json(payload): Json<AccountPaymentPayload>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_counter()?;
    ctx.require_customer_accounts(&conn).await?;
    crate::db::day_close::ensure_day_open(&conn, ctx.org_id, Some(&payload.entry_date)).await?;
    let res = customer_accounts::record_payment(
        &conn,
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
    let conn = state.conn()?;
    ctx.require_retail_read()?;
    ctx.require_customer_accounts(&conn).await?;
    let res = customer_accounts::preview_payment_settlement(
        &conn,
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
    let conn = state.conn()?;
    ctx.require_retail_read()?;
    ctx.require_sale_entry(&conn).await?;
    let res = customer_accounts::get_credit_check(&conn, ctx.org_id, client_id, query.amount_minor)
        .await?;
    Ok(Json(res).into_response())
}

pub async fn set_credit_terms(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Json(payload): Json<CreditTermsPayload>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_admin()?;
    ctx.require_customer_accounts(&conn).await?;
    let res = customer_accounts::set_credit_terms(&conn, ctx.org_id, client_id, payload).await?;
    Ok(Json(res).into_response())
}

pub async fn record_return(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Json(payload): Json<AccountReturnPayload>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_counter()?;
    ctx.require_customer_accounts(&conn).await?;
    crate::db::day_close::ensure_day_open(&conn, ctx.org_id, Some(&payload.entry_date)).await?;
    let res = customer_accounts::record_return(
        &conn,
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
    let conn = state.conn()?;
    ctx.require_edit()?;
    ctx.require_customer_accounts(&conn).await?;
    let res = customer_accounts::set_opening_balance(
        &conn,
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
    let conn = state.conn()?;
    ctx.require_admin()?;
    ctx.require_customer_accounts(&conn).await?;
    crate::db::day_close::ensure_day_open(&conn, ctx.org_id, Some(&payload.entry_date)).await?;
    let res = customer_accounts::record_account_adjustment(
        &conn,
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
    let conn = state.conn()?;
    ctx.require_admin()?;
    ctx.require_customer_accounts(&conn).await?;
    crate::db::day_close::ensure_day_open(&conn, ctx.org_id, Some(&payload.entry_date)).await?;
    let res =
        customer_accounts::record_refund(&conn, ctx.org_id, Some(ctx.user_id), client_id, payload)
            .await?;
    Ok(Json(res).into_response())
}

pub async fn void_account_entry(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, entry_id)): Path<(i64, i64)>,
    Json(payload): Json<AccountVoidPayload>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_admin()?;
    ctx.require_customer_accounts(&conn).await?;
    let mut rows = conn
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
        crate::db::day_close::ensure_day_open(&conn, ctx.org_id, ed.as_deref()).await?;
    }
    let res = customer_accounts::void_account_entry(
        &conn,
        ctx.org_id,
        Some(ctx.user_id),
        entry_id,
        payload,
    )
    .await?;
    Ok(Json(res).into_response())
}
