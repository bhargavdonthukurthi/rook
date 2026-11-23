use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, header},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::json;

use crate::auth::OrgContext;
use crate::db::events::emit_event_full;
use crate::db::exports::{self, ExportResult};
use crate::error::AppError;
use crate::state::AppState;

fn can_see_cost(role: &str) -> bool {
    matches!(role, "owner" | "admin" | "member")
}

async fn deliver_export(
    state: &AppState,
    ctx: &OrgContext,
    res: ExportResult,
) -> Result<Response, AppError> {
    let event_payload = json!({
        "kind": res.kind,
        "rows": res.rows_count,
        "filters": res.applied_filters
    });

    emit_event_full(
        &state.db,
        Some(ctx.org_id),
        "data.exported",
        Some("orgs"),
        Some(ctx.org_id),
        Some(&event_payload),
        Some(ctx.user_id),
    )
    .await?;

    let mut headers = HeaderMap::new();
    let content_type = if res.is_xml {
        "application/xml; charset=utf-8"
    } else {
        "text/csv; charset=utf-8"
    };

    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    headers.insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_str(&format!("attachment; filename=\"{}\"", res.filename))
            .unwrap_or_else(|_| HeaderValue::from_static("attachment; filename=\"export\"")),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));

    Ok((headers, res.content).into_response())
}

#[derive(Debug, Deserialize, Default)]
pub struct CustomersExportQuery {
    pub q: Option<String>,
    #[serde(default)]
    pub only_owing: bool,
    #[serde(default)]
    pub overdue: bool,
    #[serde(default)]
    pub include_walk_in: bool,
}

pub async fn export_customers(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<CustomersExportQuery>,
) -> Result<Response, AppError> {
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_modules(&state.db, &["customer_accounts", "clients"])
        .await?;

    let has_price_book = ctx.has_module(&state.db, "price_book").await;
    let res = exports::export_customers(
        &state.db,
        ctx.org_id,
        params.q.as_deref(),
        params.only_owing,
        params.overdue,
        params.include_walk_in,
        has_price_book,
    )
    .await?;

    deliver_export(&state, &ctx, res).await
}

#[derive(Debug, Deserialize, Default)]
pub struct PaymentsExportQuery {
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub method: Option<String>,
    pub q: Option<String>,
}

pub async fn export_account_payments(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<PaymentsExportQuery>,
) -> Result<Response, AppError> {
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_modules(&state.db, &["customer_accounts", "clients"])
        .await?;

    let res = exports::export_account_payments(
        &state.db,
        ctx.org_id,
        params.date_from.as_deref(),
        params.date_to.as_deref(),
        params.method.as_deref(),
        params.q.as_deref(),
    )
    .await?;

    deliver_export(&state, &ctx, res).await
}

#[derive(Debug, Deserialize, Default)]
pub struct StatementExportQuery {
    #[serde(alias = "from")]
    pub date_from: Option<String>,
    #[serde(alias = "to")]
    pub date_to: Option<String>,
}

pub async fn export_customer_statement(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Query(params): Query<StatementExportQuery>,
) -> Result<Response, AppError> {
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_modules(&state.db, &["customer_accounts", "clients"])
        .await?;

    let res = exports::export_customer_statement(
        &state.db,
        ctx.org_id,
        client_id,
        params.date_from.as_deref(),
        params.date_to.as_deref(),
    )
    .await?;

    deliver_export(&state, &ctx, res).await
}

#[derive(Debug, Deserialize, Default)]
pub struct SalesExportQuery {
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub client_id: Option<i64>,
    pub status: Option<String>,
    pub payment_method: Option<String>,
    #[serde(default)]
    pub overdue: bool,
    #[serde(default)]
    pub include_void: bool,
    pub q: Option<String>,
    pub sort: Option<String>,
}

pub async fn export_sales_daybook(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<SalesExportQuery>,
) -> Result<Response, AppError> {
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_modules(&state.db, &["sales", "customer_accounts"])
        .await?;

    let res = exports::export_sales_daybook(
        &state.db,
        ctx.org_id,
        params.date_from.as_deref(),
        params.date_to.as_deref(),
        params.client_id,
        params.status.as_deref(),
        params.payment_method.as_deref(),
        params.overdue,
        params.include_void,
        params.q.as_deref(),
        params.sort.as_deref(),
    )
    .await?;

    deliver_export(&state, &ctx, res).await
}

pub async fn export_sales_tally(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<SalesExportQuery>,
) -> Result<Response, AppError> {
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_modules(&state.db, &["sales", "customer_accounts"])
        .await?;

    let res = exports::export_sales_tally(
        &state.db,
        ctx.org_id,
        params.date_from.as_deref(),
        params.date_to.as_deref(),
        params.client_id,
        params.status.as_deref(),
        params.payment_method.as_deref(),
        params.overdue,
        params.include_void,
        params.q.as_deref(),
        params.sort.as_deref(),
    )
    .await?;

    deliver_export(&state, &ctx, res).await
}

pub async fn export_sales(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<SalesExportQuery>,
) -> Result<Response, AppError> {
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_modules(&state.db, &["sales", "customer_accounts"])
        .await?;

    let res = exports::export_sales(
        &state.db,
        ctx.org_id,
        params.date_from.as_deref(),
        params.date_to.as_deref(),
        params.client_id,
        params.status.as_deref(),
        params.payment_method.as_deref(),
        params.overdue,
        params.include_void,
        params.q.as_deref(),
        params.sort.as_deref(),
    )
    .await?;

    deliver_export(&state, &ctx, res).await
}

#[derive(Debug, Deserialize, Default)]
pub struct ItemsExportQuery {
    pub q: Option<String>,
    pub sku: Option<String>,
    pub barcode: Option<String>,
    pub category: Option<String>,
    #[serde(default)]
    pub archived: bool,
    pub track_stock: Option<bool>,
    pub stock: Option<String>,
}

pub async fn export_items(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<ItemsExportQuery>,
) -> Result<Response, AppError> {
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_modules(&state.db, &["price_book"]).await?;

    let show_cost = can_see_cost(&ctx.role);
    let inventory_enabled = ctx.has_module(&state.db, "inventory").await;

    let res = exports::export_items(
        &state.db,
        ctx.org_id,
        show_cost,
        inventory_enabled,
        params.q.as_deref(),
        params.sku.as_deref(),
        params.barcode.as_deref(),
        params.category.as_deref(),
        params.archived,
        params.track_stock,
        params.stock.as_deref(),
    )
    .await?;

    deliver_export(&state, &ctx, res).await
}

#[derive(Debug, Deserialize, Default)]
pub struct StockExportQuery {
    pub q: Option<String>,
    pub category: Option<String>,
    pub stock: Option<String>,
}

pub async fn export_stock(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<StockExportQuery>,
) -> Result<Response, AppError> {
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_modules(&state.db, &["inventory", "price_book"])
        .await?;

    let show_cost = can_see_cost(&ctx.role);

    let res = exports::export_stock(
        &state.db,
        ctx.org_id,
        show_cost,
        params.q.as_deref(),
        params.category.as_deref(),
        params.stock.as_deref(),
    )
    .await?;

    deliver_export(&state, &ctx, res).await
}

#[derive(Debug, Deserialize, Default)]
pub struct PriceListExportQuery {
    pub q: Option<String>,
    pub category: Option<String>,
    #[serde(default)]
    pub only_overridden: bool,
    #[serde(default)]
    pub archived: bool,
}

pub async fn export_price_list_prices(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, price_list_id)): Path<(i64, i64)>,
    Query(params): Query<PriceListExportQuery>,
) -> Result<Response, AppError> {
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_modules(&state.db, &["price_book"]).await?;

    let res = exports::export_price_list(
        &state.db,
        ctx.org_id,
        price_list_id,
        params.q.as_deref(),
        params.category.as_deref(),
        params.only_overridden,
        params.archived,
    )
    .await?;

    deliver_export(&state, &ctx, res).await
}

#[derive(Debug, Deserialize, Default)]
pub struct GoodsExportQuery {
    pub client_id: Option<i64>,
    pub status: Option<String>,
    pub q: Option<String>,
}

pub async fn export_goods_held(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<GoodsExportQuery>,
) -> Result<Response, AppError> {
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_modules(&state.db, &["goods_ledger", "clients"])
        .await?;

    let res = exports::export_goods(
        &state.db,
        ctx.org_id,
        params.client_id,
        params.status.as_deref(),
        params.q.as_deref(),
    )
    .await?;

    deliver_export(&state, &ctx, res).await
}
