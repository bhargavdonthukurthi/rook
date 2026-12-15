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
    db::price_lists::{
        CustomerPriceListPayload, PAGE_DEFAULT, PriceListItemsPayload, PriceListPayload,
        archive_price_list as db_archive_price_list,
        assign_customer_price_list as db_assign_customer_pl,
        create_price_list as db_create_price_list, delete_price_list as db_delete_price_list,
        get_price_list as db_get_price_list, list_assignments as db_list_assignments,
        list_price_list_items as db_list_pl_items, list_price_lists as db_list_price_lists,
        restore_price_list as db_restore_price_list, update_price_list as db_update_price_list,
        update_price_list_items as db_update_pl_items,
    },
    error::AppError,
    state::AppState,
};

#[derive(Deserialize)]
pub struct PriceListQuery {
    pub q: Option<String>,
    #[serde(default)]
    pub include_archived: bool,
    #[serde(default)]
    pub archived_only: bool,
    #[serde(default = "default_page_limit")]
    pub limit: i64,
    #[serde(default)]
    pub offset: i64,
}

#[derive(Deserialize)]
pub struct PriceListItemQuery {
    pub q: Option<String>,
    pub category: Option<String>,
    #[serde(default)]
    pub only_overridden: bool,
    #[serde(default)]
    pub archived: bool,
    #[serde(default = "default_page_limit")]
    pub limit: i64,
    #[serde(default)]
    pub offset: i64,
}

#[derive(Deserialize)]
pub struct AssignmentQuery {
    pub client_id: Option<i64>,
    pub price_list_id: Option<i64>,
    pub q: Option<String>,
    #[serde(default = "default_page_limit")]
    pub limit: i64,
    #[serde(default)]
    pub offset: i64,
}

fn default_page_limit() -> i64 {
    PAGE_DEFAULT
}

pub async fn list_price_lists(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<PriceListQuery>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    let res = db_list_price_lists(
        &conn,
        ctx.org_id,
        query.q.as_deref(),
        query.include_archived,
        query.archived_only,
        query.limit.clamp(1, 200),
        query.offset.max(0),
    )
    .await?;
    Ok(Json(res))
}

pub async fn create_price_list(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<PriceListPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    ctx.require_manage()?;
    let res = db_create_price_list(&conn, ctx.org_id, ctx.user_id, payload).await?;
    Ok(Json(res))
}

pub async fn get_price_list(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, price_list_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    let res = db_get_price_list(&conn, ctx.org_id, price_list_id).await?;
    Ok(Json(res))
}

pub async fn update_price_list(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, price_list_id)): Path<(i64, i64)>,
    Json(payload): Json<PriceListPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    ctx.require_manage()?;
    let res = db_update_price_list(&conn, ctx.org_id, ctx.user_id, price_list_id, payload).await?;
    Ok(Json(res))
}

pub async fn archive_price_list(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, price_list_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    ctx.require_manage()?;
    let res = db_archive_price_list(&conn, ctx.org_id, ctx.user_id, price_list_id).await?;
    Ok(Json(res))
}

pub async fn restore_price_list(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, price_list_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    ctx.require_manage()?;
    let res = db_restore_price_list(&conn, ctx.org_id, ctx.user_id, price_list_id).await?;
    Ok(Json(res))
}

pub async fn delete_price_list(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, price_list_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    ctx.require_manage()?;
    db_delete_price_list(&conn, ctx.org_id, ctx.user_id, price_list_id).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn list_price_list_items(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, price_list_id)): Path<(i64, i64)>,
    Query(query): Query<PriceListItemQuery>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    let res = db_list_pl_items(
        &conn,
        ctx.org_id,
        price_list_id,
        query.q.as_deref(),
        query.category.as_deref(),
        query.only_overridden,
        query.archived,
        query.limit.clamp(1, 200),
        query.offset.max(0),
    )
    .await?;
    Ok(Json(res))
}

pub async fn update_price_list_items(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, price_list_id)): Path<(i64, i64)>,
    Json(payload): Json<PriceListItemsPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    ctx.require_edit()?;
    let res = db_update_pl_items(&conn, ctx.org_id, ctx.user_id, price_list_id, payload).await?;
    Ok(Json(res))
}

pub async fn list_assignments(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<AssignmentQuery>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    let res = db_list_assignments(
        &conn,
        ctx.org_id,
        query.client_id,
        query.price_list_id,
        query.q.as_deref(),
        query.limit.clamp(1, 200),
        query.offset.max(0),
    )
    .await?;
    Ok(Json(res))
}

pub async fn assign_customer_price_list(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Json(payload): Json<CustomerPriceListPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    ctx.require_edit()?;
    let res = db_assign_customer_pl(
        &conn,
        ctx.org_id,
        ctx.user_id,
        client_id,
        payload.price_list_id,
    )
    .await?;
    Ok(Json(res))
}
