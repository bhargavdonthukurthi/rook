use axum::{
    Json,
    extract::{Query, State},
};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    auth::OrgContext,
    db::retail_stock::{
        StockMovementPayload, list_stock_movements as db_list_movements,
        record_stock_movement as db_record_movement, stock_summary as db_stock_summary,
    },
    error::AppError,
    state::AppState,
};

#[derive(Deserialize)]
pub struct StockMovementQuery {
    pub item_id: Option<i64>,
    pub reason: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    #[serde(default = "default_limit")]
    pub limit: i64,
    #[serde(default)]
    pub offset: i64,
}

fn default_limit() -> i64 {
    50
}

pub async fn list_stock_movements(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<StockMovementQuery>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "inventory").await?;
    let res = db_list_movements(
        &conn,
        ctx.org_id,
        ctx.can_see_cost(),
        query.item_id,
        query.reason.as_deref(),
        query.date_from.as_deref(),
        query.date_to.as_deref(),
        query.limit.clamp(1, 200),
        query.offset.max(0),
    )
    .await?;
    Ok(Json(res))
}

pub async fn record_stock_movement(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<StockMovementPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "inventory").await?;
    ctx.require_counter()?;
    let mut res = db_record_movement(&conn, ctx.org_id, ctx.user_id, &ctx.role, payload).await?;
    if !ctx.can_see_cost()
        && let Value::Object(ref mut map) = res
    {
        map.insert("unit_cost_minor".to_string(), Value::Null);
    }
    Ok(Json(res))
}

pub async fn stock_summary(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "inventory").await?;
    let res = db_stock_summary(&conn, ctx.org_id, ctx.can_see_cost()).await?;
    Ok(Json(res))
}
