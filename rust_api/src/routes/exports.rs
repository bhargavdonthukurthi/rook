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
    conn: &libsql::Connection,
    ctx: &OrgContext,
    res: ExportResult,
) -> Result<Response, AppError> {
    let event_payload = json!({
        "kind": res.kind,
        "rows": res.rows_count,
        "filters": res.applied_filters
    });

    emit_event_full(
        conn,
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
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_modules(&conn, &["customer_accounts", "clients"])
        .await?;

    let has_price_book = ctx.has_module(&conn, "price_book").await;
    let res = exports::export_customers(
        &conn,
        ctx.org_id,
        params.q.as_deref(),
        params.only_owing,
        params.overdue,
        params.include_walk_in,
        has_price_book,
    )
    .await?;

    deliver_export(&conn, &ctx, res).await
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
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_modules(&conn, &["customer_accounts", "clients"])
        .await?;

    let res = exports::export_account_payments(
        &conn,
        ctx.org_id,
        params.date_from.as_deref(),
        params.date_to.as_deref(),
        params.method.as_deref(),
        params.q.as_deref(),
    )
    .await?;

    deliver_export(&conn, &ctx, res).await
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
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_modules(&conn, &["customer_accounts", "clients"])
        .await?;

    let res = exports::export_customer_statement(
        &conn,
        ctx.org_id,
        client_id,
        params.date_from.as_deref(),
        params.date_to.as_deref(),
    )
    .await?;

    deliver_export(&conn, &ctx, res).await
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
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_modules(&conn, &["sales", "customer_accounts"])
        .await?;

    let res = exports::export_sales_daybook(
        &conn,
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

    deliver_export(&conn, &ctx, res).await
}

pub async fn export_sales_tally(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<SalesExportQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_modules(&conn, &["sales", "customer_accounts"])
        .await?;

    let res = exports::export_sales_tally(
        &conn,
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

    deliver_export(&conn, &ctx, res).await
}

pub async fn export_sales(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<SalesExportQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_modules(&conn, &["sales", "customer_accounts"])
        .await?;

    let res = exports::export_sales(
        &conn,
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

    deliver_export(&conn, &ctx, res).await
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
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_modules(&conn, &["price_book"]).await?;

    let show_cost = can_see_cost(&ctx.role);
    let inventory_enabled = ctx.has_module(&conn, "inventory").await;

    let res = exports::export_items(
        &conn,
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

    deliver_export(&conn, &ctx, res).await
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
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_modules(&conn, &["inventory", "price_book"])
        .await?;

    let show_cost = can_see_cost(&ctx.role);

    let res = exports::export_stock(
        &conn,
        ctx.org_id,
        show_cost,
        params.q.as_deref(),
        params.category.as_deref(),
        params.stock.as_deref(),
    )
    .await?;

    deliver_export(&conn, &ctx, res).await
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
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_modules(&conn, &["price_book"]).await?;

    let res = exports::export_price_list(
        &conn,
        ctx.org_id,
        price_list_id,
        params.q.as_deref(),
        params.category.as_deref(),
        params.only_overridden,
        params.archived,
    )
    .await?;

    deliver_export(&conn, &ctx, res).await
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
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_modules(&conn, &["goods_ledger", "clients"])
        .await?;

    let res = exports::export_goods(
        &conn,
        ctx.org_id,
        params.client_id,
        params.status.as_deref(),
        params.q.as_deref(),
    )
    .await?;

    deliver_export(&conn, &ctx, res).await
}

#[derive(Debug, Deserialize, Default)]
pub struct DateRangeExportQuery {
    pub status: Option<String>,
    pub archived: Option<bool>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub supplier_id: Option<i64>,
    pub client_name: Option<String>,
    pub q: Option<String>,
    pub today: Option<String>,
    pub po_number: Option<String>,
    pub currency: Option<String>,
    pub total_min_minor: Option<i64>,
    pub total_max_minor: Option<i64>,
    pub balance_min_minor: Option<i64>,
    pub balance_max_minor: Option<i64>,
    pub due_from: Option<String>,
    pub due_to: Option<String>,
    pub overdue_min_days: Option<i64>,
    pub retention_status: Option<String>,
}

pub async fn export_invoices(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<DateRangeExportQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_module(&conn, "invoices").await?;
    let res = exports::export_documents_filtered(
        &conn,
        ctx.org_id,
        "invoice",
        &exports::DocumentExportFilters {
            status: params.status.as_deref(),
            date_from: params.date_from.as_deref(),
            date_to: params.date_to.as_deref(),
            archived: Some(params.archived.unwrap_or(false)),
            client_name: params.client_name.as_deref(),
            search: params.q.as_deref(),
            today: params.today.as_deref(),
            po_number: params.po_number.as_deref(),
            currency: params.currency.as_deref(),
            total_min_minor: params.total_min_minor,
            total_max_minor: params.total_max_minor,
            balance_min_minor: params.balance_min_minor,
            balance_max_minor: params.balance_max_minor,
            due_from: params.due_from.as_deref(),
            due_to: params.due_to.as_deref(),
            overdue_min_days: params.overdue_min_days,
            retention_status: params.retention_status.as_deref(),
        },
    )
    .await?;
    deliver_export(&conn, &ctx, res).await
}

pub async fn export_quotes(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<DateRangeExportQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_module(&conn, "quotes").await?;
    let res = exports::export_documents_filtered(
        &conn,
        ctx.org_id,
        "quote",
        &exports::DocumentExportFilters {
            status: params.status.as_deref(),
            date_from: params.date_from.as_deref(),
            date_to: params.date_to.as_deref(),
            archived: Some(params.archived.unwrap_or(false)),
            client_name: params.client_name.as_deref(),
            search: params.q.as_deref(),
            today: params.today.as_deref(),
            po_number: params.po_number.as_deref(),
            currency: params.currency.as_deref(),
            total_min_minor: params.total_min_minor,
            total_max_minor: params.total_max_minor,
            balance_min_minor: params.balance_min_minor,
            balance_max_minor: params.balance_max_minor,
            due_from: params.due_from.as_deref(),
            due_to: params.due_to.as_deref(),
            overdue_min_days: params.overdue_min_days,
            retention_status: params.retention_status.as_deref(),
        },
    )
    .await?;
    deliver_export(&conn, &ctx, res).await
}

pub async fn export_credit_notes(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<DateRangeExportQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_module(&conn, "invoices").await?;
    let res = exports::export_documents_filtered(
        &conn,
        ctx.org_id,
        "credit_note",
        &exports::DocumentExportFilters {
            status: params.status.as_deref(),
            date_from: params.date_from.as_deref(),
            date_to: params.date_to.as_deref(),
            archived: Some(params.archived.unwrap_or(false)),
            client_name: params.client_name.as_deref(),
            search: params.q.as_deref(),
            today: params.today.as_deref(),
            po_number: params.po_number.as_deref(),
            currency: params.currency.as_deref(),
            total_min_minor: params.total_min_minor,
            total_max_minor: params.total_max_minor,
            balance_min_minor: params.balance_min_minor,
            balance_max_minor: params.balance_max_minor,
            due_from: params.due_from.as_deref(),
            due_to: params.due_to.as_deref(),
            overdue_min_days: params.overdue_min_days,
            retention_status: params.retention_status.as_deref(),
        },
    )
    .await?;
    deliver_export(&conn, &ctx, res).await
}

pub async fn export_invoice_payments(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<DateRangeExportQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_invoice_payments(&conn).await?;
    let res = exports::export_invoice_payments(
        &conn,
        ctx.org_id,
        params.date_from.as_deref(),
        params.date_to.as_deref(),
    )
    .await?;
    deliver_export(&conn, &ctx, res).await
}

pub async fn export_purchases(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<DateRangeExportQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_module(&conn, "suppliers").await?;
    let res = exports::export_purchases(
        &conn,
        ctx.org_id,
        params.supplier_id,
        params.date_from.as_deref(),
        params.date_to.as_deref(),
    )
    .await?;
    deliver_export(&conn, &ctx, res).await
}

pub async fn export_accounting_xero(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<DateRangeExportQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_module(&conn, "invoices").await?;
    let res = exports::export_xero_invoices(
        &conn,
        ctx.org_id,
        params.date_from.as_deref(),
        params.date_to.as_deref(),
    )
    .await?;
    deliver_export(&conn, &ctx, res).await
}

pub async fn export_accounting_quickbooks(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<DateRangeExportQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_module(&conn, "invoices").await?;
    let res = exports::export_quickbooks_invoices(
        &conn,
        ctx.org_id,
        params.date_from.as_deref(),
        params.date_to.as_deref(),
    )
    .await?;
    deliver_export(&conn, &ctx, res).await
}

pub async fn export_accounting_tally_b2b(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<DateRangeExportQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_module(&conn, "invoices").await?;
    let res = exports::export_b2b_tally(
        &conn,
        ctx.org_id,
        params.date_from.as_deref(),
        params.date_to.as_deref(),
    )
    .await?;
    deliver_export(&conn, &ctx, res).await
}

#[derive(Debug, Deserialize, Default)]
pub struct SearchExportQuery {
    pub q: Option<String>,
    pub search: Option<String>,
}

pub async fn export_suppliers(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<SearchExportQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_module(&conn, "suppliers").await?;
    let term = params.search.as_deref().or(params.q.as_deref());
    let res = exports::export_suppliers(&conn, ctx.org_id, term).await?;
    deliver_export(&conn, &ctx, res).await
}

pub async fn export_clients(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<SearchExportQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_module(&conn, "clients").await?;
    let term = params.q.as_deref().or(params.search.as_deref());
    let res = exports::export_clients(&conn, ctx.org_id, term).await?;
    deliver_export(&conn, &ctx, res).await
}

pub async fn export_employees(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_module(&conn, "employees").await?;
    let reveal_sensitive = matches!(ctx.role.as_str(), "owner" | "admin");
    let pii_vault = crate::db::pii::PiiVault::default();
    let res = exports::export_employees(&conn, ctx.org_id, &pii_vault, reveal_sensitive).await?;
    deliver_export(&conn, &ctx, res).await
}

pub async fn export_projects(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_module(&conn, "projects").await?;
    let res = exports::export_projects(&conn, ctx.org_id).await?;
    deliver_export(&conn, &ctx, res).await
}

#[derive(Debug, Deserialize, Default)]
pub struct TimesheetsExportQuery {
    pub employee_id: Option<i64>,
    pub project_id: Option<i64>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub status: Option<String>,
}

pub async fn export_timesheets(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<TimesheetsExportQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_export()?;
    ctx.require_timesheets(&conn).await?;
    let from = params.date_from.as_deref().or(params.start_date.as_deref());
    let to = params.date_to.as_deref().or(params.end_date.as_deref());
    let include_cost = matches!(ctx.role.as_str(), "owner" | "admin");
    let res = exports::export_timesheets(
        &conn,
        ctx.org_id,
        params.employee_id,
        params.project_id,
        from,
        to,
        params.status.as_deref(),
        include_cost,
    )
    .await?;
    deliver_export(&conn, &ctx, res).await
}

#[derive(Debug, Deserialize, Default)]
pub struct PayrollExportQuery {
    pub format: Option<String>,
}

pub async fn export_payroll_run(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, run_id)): Path<(i64, i64)>,
    Query(params): Query<PayrollExportQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    let fmt = params.format.as_deref().unwrap_or("csv");
    if fmt.eq_ignore_ascii_case("wps") {
        ctx.require_role(&["owner", "admin"])?;
    } else {
        ctx.require_export()?;
    }
    ctx.require_payroll(&conn).await?;
    let reveal_bank = matches!(ctx.role.as_str(), "owner" | "admin");
    let pii_vault = crate::db::pii::PiiVault::default();
    let res = exports::export_payroll_run(&conn, ctx.org_id, run_id, fmt, &pii_vault, reveal_bank)
        .await?;
    deliver_export(&conn, &ctx, res).await
}

#[derive(Debug, Deserialize, Default)]
pub struct EventsExportQuery {
    pub event_type: Option<String>,
    pub since: Option<String>,
    pub until: Option<String>,
}

pub async fn export_events(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<EventsExportQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let res = exports::export_events(
        &conn,
        ctx.org_id,
        params.event_type.as_deref(),
        params.since.as_deref(),
        params.until.as_deref(),
    )
    .await?;
    deliver_export(&conn, &ctx, res).await
}
