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
    db::goods_ledger::{
        GoodsReceiptPayload, GoodsReleasePayload, GoodsUpdatePayload,
        delete_goods_entry as db_delete_goods, goods_ledger_summary as db_goods_summary,
        list_goods_ledger as db_list_goods, record_goods_receipt as db_record_receipt,
        record_goods_release as db_record_release, update_goods_entry as db_update_goods,
    },
    error::AppError,
    state::AppState,
};

#[derive(Deserialize)]
pub struct GoodsQuery {
    pub client_id: Option<i64>,
    pub status: Option<String>,
    pub q: Option<String>,
    pub older_than_days: Option<i64>,
    #[serde(default = "default_limit")]
    pub limit: i64,
    #[serde(default)]
    pub offset: i64,
}

fn default_limit() -> i64 {
    50
}

pub async fn list_goods_ledger(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<GoodsQuery>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "goods_ledger").await?;
    let res = db_list_goods(
        &conn,
        ctx.org_id,
        query.client_id,
        query.status.as_deref(),
        query.q.as_deref(),
        query.older_than_days,
        query.limit.clamp(1, 200),
        query.offset.max(0),
    )
    .await?;
    Ok(Json(res))
}

pub async fn goods_ledger_summary(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "goods_ledger").await?;
    let res = db_goods_summary(&conn, ctx.org_id).await?;
    Ok(Json(res))
}

pub async fn record_goods_receipt(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<GoodsReceiptPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "goods_ledger").await?;
    ctx.require_counter()?;
    let res = db_record_receipt(&conn, ctx.org_id, ctx.user_id, payload).await?;
    Ok(Json(res))
}

pub async fn record_goods_release(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, parent_entry_id)): Path<(i64, i64)>,
    Json(payload): Json<GoodsReleasePayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "goods_ledger").await?;
    ctx.require_counter()?;
    let res = db_record_release(&conn, ctx.org_id, ctx.user_id, parent_entry_id, payload).await?;
    Ok(Json(res))
}

pub async fn update_goods_entry(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, goods_entry_id)): Path<(i64, i64)>,
    Json(payload): Json<GoodsUpdatePayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "goods_ledger").await?;
    ctx.require_counter()?;
    let res = db_update_goods(&conn, ctx.org_id, ctx.user_id, goods_entry_id, payload).await?;
    Ok(Json(res))
}

pub async fn delete_goods_entry(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, goods_entry_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "goods_ledger").await?;
    ctx.require_manage()?;
    db_delete_goods(&conn, ctx.org_id, ctx.user_id, goods_entry_id).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn list_archived_goods_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<Value>>, AppError> {
    ctx.require_role(&["owner"])?;
    let conn = state.conn()?;
    ctx.require_module(&conn, "goods_ledger").await?;
    Ok(Json(
        crate::db::goods_ledger::list_archived_goods(&conn, ctx.org_id).await?,
    ))
}
pub async fn archive_goods_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, entry_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    ctx.require_module(&conn, "goods_ledger").await?;
    Ok(Json(
        crate::db::goods_ledger::set_goods_entry_archived(
            &conn,
            ctx.org_id,
            ctx.user_id,
            entry_id,
            true,
        )
        .await?,
    ))
}
pub async fn restore_goods_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, entry_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    ctx.require_module(&conn, "goods_ledger").await?;
    Ok(Json(
        crate::db::goods_ledger::set_goods_entry_archived(
            &conn,
            ctx.org_id,
            ctx.user_id,
            entry_id,
            false,
        )
        .await?,
    ))
}
