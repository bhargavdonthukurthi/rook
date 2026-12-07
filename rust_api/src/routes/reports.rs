use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, header},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value as JsonValue, json};

use crate::auth::OrgContext;
use crate::db::day_close::{self, DayClosePayload, DayReopenPayload};
use crate::db::events::emit_event_full;
use crate::db::reports::{self, aging_csv, sales_by_csv, stock_valuation_csv, tax_summary_csv};
use crate::error::AppError;
use crate::export::safe_filename;
use crate::state::AppState;

fn can_see_cost(role: &str) -> bool {
    matches!(role, "owner" | "admin" | "member")
}

#[derive(Debug, Deserialize, Default)]
pub struct AgingQuery {
    pub as_of: Option<String>,
    pub q: Option<String>,
    pub min_balance: Option<i64>,
    pub bucket: Option<String>,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
    pub format: Option<String>,
}

pub async fn report_aging(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<AgingQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_modules(&conn, &["sales", "customer_accounts"])
        .await?;

    let res = reports::aging(
        &conn,
        ctx.org_id,
        params.as_of.as_deref(),
        params.q.as_deref(),
        params.min_balance,
        params.bucket.as_deref(),
        if params.format.as_deref() == Some("csv") {
            None
        } else {
            Some(params.limit.unwrap_or(50))
        },
        params.offset.unwrap_or(0),
    )
    .await?;

    if params.format.as_deref() == Some("csv") {
        let csv_bytes = aging_csv(&res);
        let mut applied_filters = Vec::new();
        if params.as_of.is_some() {
            applied_filters.push("as_of");
        }
        if params.q.is_some() {
            applied_filters.push("q");
        }
        if params.min_balance.is_some() {
            applied_filters.push("min_balance");
        }
        if params.bucket.is_some() {
            applied_filters.push("bucket");
        }

        let event_payload = json!({
            "kind": "report_aging",
            "rows": res.get("data").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0),
            "filters": applied_filters
        });

        emit_event_full(
            &conn,
            Some(ctx.org_id),
            "data.exported",
            Some("orgs"),
            Some(ctx.org_id),
            Some(&event_payload),
            Some(ctx.user_id),
        )
        .await?;

        let as_of_day = res.get("as_of").and_then(|s| s.as_str()).unwrap_or("today");
        let filename = safe_filename(&format!("customer-aging-{}.csv", as_of_day));

        let mut headers = HeaderMap::new();
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/csv; charset=utf-8"),
        );
        headers.insert(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_str(&format!("attachment; filename=\"{}\"", filename))
                .unwrap_or_else(|_| {
                    HeaderValue::from_static("attachment; filename=\"export.csv\"")
                }),
        );
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));

        return Ok((headers, csv_bytes).into_response());
    }

    Ok(Json(res).into_response())
}

#[derive(Debug, Deserialize, Default)]
pub struct SalesByQuery {
    pub group_by: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
    pub format: Option<String>,
}

pub async fn report_sales_by(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<SalesByQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_modules(&conn, &["sales", "customer_accounts"])
        .await?;

    let group_by = params.group_by.as_deref().unwrap_or("item");
    let see_cost = can_see_cost(&ctx.role);

    let res = reports::sales_by(
        &conn,
        ctx.org_id,
        group_by,
        params.date_from.as_deref(),
        params.date_to.as_deref(),
        if params.format.as_deref() == Some("csv") {
            None
        } else {
            Some(params.limit.unwrap_or(50))
        },
        params.offset.unwrap_or(0),
        see_cost,
    )
    .await?;

    if params.format.as_deref() == Some("csv") {
        let csv_bytes = sales_by_csv(&res, see_cost);
        let mut applied_filters = Vec::new();
        applied_filters.push("group_by");
        if params.date_from.is_some() {
            applied_filters.push("date_from");
        }
        if params.date_to.is_some() {
            applied_filters.push("date_to");
        }

        let event_payload = json!({
            "kind": "report_sales_by",
            "rows": res.get("data").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0),
            "filters": applied_filters
        });

        emit_event_full(
            &conn,
            Some(ctx.org_id),
            "data.exported",
            Some("orgs"),
            Some(ctx.org_id),
            Some(&event_payload),
            Some(ctx.user_id),
        )
        .await?;

        let df = res.get("date_from").and_then(|s| s.as_str()).unwrap_or("");
        let dt = res.get("date_to").and_then(|s| s.as_str()).unwrap_or("");
        let filename = safe_filename(&format!("sales-by-{}-{}-to-{}.csv", group_by, df, dt));

        let mut headers = HeaderMap::new();
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/csv; charset=utf-8"),
        );
        headers.insert(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_str(&format!("attachment; filename=\"{}\"", filename))
                .unwrap_or_else(|_| {
                    HeaderValue::from_static("attachment; filename=\"export.csv\"")
                }),
        );
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));

        return Ok((headers, csv_bytes).into_response());
    }

    Ok(Json(res).into_response())
}

#[derive(Debug, Deserialize, Default)]
pub struct StockValuationQuery {
    pub group_by: Option<String>,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
    pub format: Option<String>,
}

pub async fn report_profit_margin(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<SalesByQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    ctx.require_modules(&conn, &["sales", "customer_accounts"])
        .await?;

    let is_csv = params.format.as_deref() == Some("csv");
    let res = reports::profit_margin(
        &conn,
        ctx.org_id,
        params.date_from.as_deref(),
        params.date_to.as_deref(),
        if is_csv {
            None
        } else {
            Some(params.limit.unwrap_or(50))
        },
        params.offset.unwrap_or(0),
    )
    .await?;

    if is_csv {
        let csv_bytes = sales_by_csv(&res, true);
        let filename = safe_filename(&format!(
            "profit-margin-{}.csv",
            res.get("to").and_then(|s| s.as_str()).unwrap_or("period")
        ));
        let mut headers = HeaderMap::new();
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/csv; charset=utf-8"),
        );
        headers.insert(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_str(&format!("attachment; filename=\"{}\"", filename))
                .unwrap_or_else(|_| HeaderValue::from_static("attachment")),
        );
        return Ok((headers, csv_bytes).into_response());
    }

    Ok(Json(res).into_response())
}

pub async fn report_stock_valuation(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<StockValuationQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_modules(&conn, &["sales", "customer_accounts", "inventory"])
        .await?;

    let group_by = params.group_by.as_deref().unwrap_or("item");
    let see_cost = can_see_cost(&ctx.role);

    let res = reports::stock_valuation(
        &conn,
        ctx.org_id,
        group_by,
        see_cost,
        if params.format.as_deref() == Some("csv") {
            None
        } else {
            Some(params.limit.unwrap_or(50))
        },
        params.offset.unwrap_or(0),
    )
    .await?;

    if params.format.as_deref() == Some("csv") {
        let csv_bytes = stock_valuation_csv(&res, see_cost);
        let event_payload = json!({
            "kind": "report_stock_valuation",
            "rows": res.get("data").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0),
            "filters": ["group_by"]
        });

        emit_event_full(
            &conn,
            Some(ctx.org_id),
            "data.exported",
            Some("orgs"),
            Some(ctx.org_id),
            Some(&event_payload),
            Some(ctx.user_id),
        )
        .await?;

        let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
        let filename = safe_filename(&format!("stock-valuation-{}.csv", today));

        let mut headers = HeaderMap::new();
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/csv; charset=utf-8"),
        );
        headers.insert(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_str(&format!("attachment; filename=\"{}\"", filename))
                .unwrap_or_else(|_| {
                    HeaderValue::from_static("attachment; filename=\"export.csv\"")
                }),
        );
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));

        return Ok((headers, csv_bytes).into_response());
    }

    Ok(Json(res).into_response())
}

#[derive(Debug, Deserialize, Default)]
pub struct TaxSummaryQuery {
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub format: Option<String>,
}

pub async fn report_tax_summary(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<TaxSummaryQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    let has_retail_tax =
        ctx.has_module(&conn, "sales").await && ctx.has_module(&conn, "customer_accounts").await;
    let has_b2b_tax = ctx.has_module(&conn, "invoices").await;
    if !has_retail_tax && !has_b2b_tax {
        ctx.require_modules(&conn, &["sales", "customer_accounts"])
            .await?;
    }

    let res = reports::tax_summary(
        &conn,
        ctx.org_id,
        params.date_from.as_deref(),
        params.date_to.as_deref(),
    )
    .await?;

    if params.format.as_deref() == Some("csv") {
        let csv_bytes = tax_summary_csv(&res);
        let mut applied_filters = Vec::new();
        if params.date_from.is_some() {
            applied_filters.push("date_from");
        }
        if params.date_to.is_some() {
            applied_filters.push("date_to");
        }

        let event_payload = json!({
            "kind": "report_tax_summary",
            "rows": res.get("by_rate").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0),
            "filters": applied_filters
        });

        emit_event_full(
            &conn,
            Some(ctx.org_id),
            "data.exported",
            Some("orgs"),
            Some(ctx.org_id),
            Some(&event_payload),
            Some(ctx.user_id),
        )
        .await?;

        let df = res.get("date_from").and_then(|s| s.as_str()).unwrap_or("");
        let dt = res.get("date_to").and_then(|s| s.as_str()).unwrap_or("");
        let filename = safe_filename(&format!("tax-summary-{}-to-{}.csv", df, dt));

        let mut headers = HeaderMap::new();
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/csv; charset=utf-8"),
        );
        headers.insert(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_str(&format!("attachment; filename=\"{}\"", filename))
                .unwrap_or_else(|_| {
                    HeaderValue::from_static("attachment; filename=\"export.csv\"")
                }),
        );
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));

        return Ok((headers, csv_bytes).into_response());
    }

    Ok(Json(res).into_response())
}

// ---------------------------------------------------------------------- Daily close

#[derive(Debug, Deserialize, Default)]
pub struct DailyCloseHistoryQuery {
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

pub async fn list_daily_closes(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<DailyCloseHistoryQuery>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_modules(&conn, &["sales", "customer_accounts"])
        .await?;

    let res = day_close::list_closes(
        &conn,
        ctx.org_id,
        params.date_from.as_deref(),
        params.date_to.as_deref(),
        params.limit.unwrap_or(50),
        params.offset.unwrap_or(0),
    )
    .await?;

    Ok(Json(res))
}

#[derive(Debug, Deserialize, Default)]
pub struct DailyCloseQuery {
    pub date: Option<String>,
}

pub async fn get_daily_close(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<DailyCloseQuery>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer", "cashier"])?;
    ctx.require_modules(&conn, &["sales", "customer_accounts"])
        .await?;

    let res =
        day_close::get_daily_close(&conn, ctx.org_id, params.date.as_deref(), Some(&ctx.role))
            .await?;

    Ok(Json(res))
}

pub async fn post_daily_close(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<DayClosePayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_modules(&conn, &["sales", "customer_accounts"])
        .await?;

    let res = day_close::close_day(&conn, ctx.org_id, Some(ctx.user_id), payload).await?;
    Ok(Json(res))
}

pub async fn post_reopen_day(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, close_date)): Path<(i64, String)>,
    Json(payload): Json<DayReopenPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_modules(&conn, &["sales", "customer_accounts"])
        .await?;

    let res =
        day_close::reopen_day(&conn, ctx.org_id, Some(ctx.user_id), &close_date, payload).await?;

    Ok(Json(res))
}
