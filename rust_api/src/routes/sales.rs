use axum::{
    Json,
    extract::{Path, Query, State},
    response::{IntoResponse, Response},
};
use serde::Deserialize;

use crate::{auth::OrgContext, db::sales as db_sales, error::AppError, state::AppState};

#[derive(Deserialize)]
pub struct ListSalesQuery {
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
    #[serde(default = "default_sort")]
    pub sort: String,
    #[serde(default = "default_page_limit")]
    pub limit: i64,
    #[serde(default)]
    pub offset: i64,
}

fn default_sort() -> String {
    "date_desc".to_string()
}

fn default_page_limit() -> i64 {
    50
}

#[derive(Deserialize)]
pub struct SalesSummaryQuery {
    pub date_from: Option<String>,
    pub date_to: Option<String>,
}

pub async fn list_sales(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<ListSalesQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_retail_read()?;
    ctx.require_sales_register(&conn).await?;
    let res = db_sales::list_sales(
        &conn,
        ctx.org_id,
        query.date_from.as_deref(),
        query.date_to.as_deref(),
        query.client_id,
        query.status.as_deref(),
        query.payment_method.as_deref(),
        query.overdue,
        query.q.as_deref(),
        &query.sort,
        query.include_void,
        query.limit.clamp(1, 200),
        query.offset.max(0),
    )
    .await?;
    Ok(Json(res).into_response())
}

pub async fn get_sales_summary(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<SalesSummaryQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_retail_read()?;
    ctx.require_sales_register(&conn).await?;
    let res = db_sales::get_sales_summary(
        &conn,
        ctx.org_id,
        ctx.can_see_cost(),
        query.date_from.as_deref(),
        query.date_to.as_deref(),
    )
    .await?;
    Ok(Json(res).into_response())
}

pub async fn get_sale(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, entry_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_retail_read()?;
    ctx.require_sales_register(&conn).await?;
    let res = db_sales::get_sale(&conn, ctx.org_id, entry_id).await?;
    Ok(Json(res).into_response())
}
