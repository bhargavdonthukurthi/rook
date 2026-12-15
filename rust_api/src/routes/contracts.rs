use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    auth::OrgContext,
    db::contracts::{
        ChangeOrderPayload, ChangeOrderStatusPayload, ContractItemPayload, ContractPayload,
        GenerateContractInvoicePayload, TradeRatePayload,
        delete_change_order as db_delete_change_order, delete_contract as db_delete_contract,
        delete_contract_item as db_delete_contract_item, delete_trade_rate as db_delete_trade_rate,
        generate_contract_invoice as db_generate_contract_invoice, get_contract as db_get_contract,
        get_unbilled_work as db_get_unbilled_work, list_change_orders as db_list_change_orders,
        list_contract_items as db_list_contract_items, list_contracts as db_list_contracts,
        list_trade_rates as db_list_trade_rates, save_change_order as db_save_change_order,
        save_contract as db_save_contract, save_contract_item as db_save_contract_item,
        save_trade_rate as db_save_trade_rate,
        update_change_order_status as db_update_change_order_status,
    },
    error::AppError,
    state::AppState,
};

#[derive(Deserialize)]
pub struct ContractQuery {
    pub project_id: Option<i64>,
    pub status: Option<String>,
}

pub async fn list_contracts(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<ContractQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "projects").await?;
    let contracts =
        db_list_contracts(&conn, ctx.org_id, query.project_id, query.status.as_deref()).await?;
    Ok(Json(contracts))
}

pub async fn create_contract(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<ContractPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let contract = db_save_contract(&tx, ctx.org_id, ctx.user_id, payload, None).await?;
    tx.commit().await?;
    Ok(Json(contract))
}

pub async fn get_contract(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "projects").await?;
    let contract = db_get_contract(&conn, ctx.org_id, contract_id).await?;
    match contract {
        Some(data) => Ok(Json(data)),
        None => Err(AppError::CustomNotFound("Contract not found".to_string())),
    }
}

pub async fn update_contract(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id)): Path<(i64, i64)>,
    Json(payload): Json<ContractPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let contract =
        db_save_contract(&tx, ctx.org_id, ctx.user_id, payload, Some(contract_id)).await?;
    tx.commit().await?;
    Ok(Json(contract))
}

pub async fn delete_contract(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_manage()?;
    db_delete_contract(&conn, ctx.org_id, ctx.user_id, contract_id).await?;
    Ok(Json(json!({ "status": "ok" })))
}

pub async fn list_contract_items(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "projects").await?;
    let items = db_list_contract_items(&conn, ctx.org_id, contract_id).await?;
    Ok(Json(items))
}

pub async fn create_contract_item(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id)): Path<(i64, i64)>,
    Json(payload): Json<ContractItemPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let item =
        db_save_contract_item(&tx, ctx.org_id, ctx.user_id, contract_id, payload, None).await?;
    tx.commit().await?;
    Ok(Json(item))
}

pub async fn update_contract_item(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id, item_id)): Path<(i64, i64, i64)>,
    Json(payload): Json<ContractItemPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let item = db_save_contract_item(
        &tx,
        ctx.org_id,
        ctx.user_id,
        contract_id,
        payload,
        Some(item_id),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(item))
}

pub async fn delete_contract_item(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, _contract_id, item_id)): Path<(i64, i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_manage()?;
    db_delete_contract_item(&conn, ctx.org_id, ctx.user_id, item_id).await?;
    Ok(Json(json!({ "status": "ok" })))
}

pub async fn list_change_orders(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "projects").await?;
    let orders = db_list_change_orders(&conn, ctx.org_id, contract_id, ctx.can_see_cost()).await?;
    Ok(Json(orders))
}

pub async fn create_change_order(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id)): Path<(i64, i64)>,
    Json(payload): Json<ChangeOrderPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    if !ctx.can_see_cost() && payload.budget_delta_minor != 0 {
        return Err(AppError::Forbidden);
    }
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let order = db_save_change_order(
        &tx,
        ctx.org_id,
        ctx.user_id,
        contract_id,
        payload,
        None,
        ctx.can_see_cost(),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(order))
}

pub async fn update_change_order(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id, change_order_id)): Path<(i64, i64, i64)>,
    Json(payload): Json<ChangeOrderPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    if !ctx.can_see_cost() && payload.budget_delta_minor != 0 {
        return Err(AppError::Forbidden);
    }
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let order = db_save_change_order(
        &tx,
        ctx.org_id,
        ctx.user_id,
        contract_id,
        payload,
        Some(change_order_id),
        ctx.can_see_cost(),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(order))
}

pub async fn update_change_order_status(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, _contract_id, change_order_id)): Path<(i64, i64, i64)>,
    Json(payload): Json<ChangeOrderStatusPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_manage()?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let order = db_update_change_order_status(
        &tx,
        ctx.org_id,
        ctx.user_id,
        change_order_id,
        &payload.status,
        ctx.can_see_cost(),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(order))
}

pub async fn delete_change_order(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, _contract_id, change_order_id)): Path<(i64, i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_manage()?;
    db_delete_change_order(&conn, ctx.org_id, ctx.user_id, change_order_id).await?;
    Ok(Json(json!({ "status": "ok" })))
}

pub async fn get_contract_unbilled_work(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "projects").await?;
    let unbilled = db_get_unbilled_work(&conn, ctx.org_id, contract_id).await?;
    Ok(Json(unbilled))
}

pub async fn generate_contract_invoice(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id)): Path<(i64, i64)>,
    Json(mut payload): Json<GenerateContractInvoicePayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_module(&conn, "invoices").await?;
    ctx.require_edit()?;
    payload.contract_id = Some(contract_id);
    let invoice = db_generate_contract_invoice(&conn, ctx.org_id, ctx.user_id, payload).await?;
    Ok(Json(invoice))
}

pub async fn list_trade_rates(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "projects").await?;
    let rates = db_list_trade_rates(&conn, ctx.org_id, contract_id).await?;
    Ok(Json(rates))
}

pub async fn create_trade_rate(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id)): Path<(i64, i64)>,
    Json(payload): Json<TradeRatePayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    let rate =
        db_save_trade_rate(&conn, ctx.org_id, ctx.user_id, contract_id, payload, None).await?;
    Ok(Json(rate))
}

pub async fn update_trade_rate(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id, rate_id)): Path<(i64, i64, i64)>,
    Json(payload): Json<TradeRatePayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    let rate = db_save_trade_rate(
        &conn,
        ctx.org_id,
        ctx.user_id,
        contract_id,
        payload,
        Some(rate_id),
    )
    .await?;
    Ok(Json(rate))
}

pub async fn delete_trade_rate(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id, rate_id)): Path<(i64, i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_manage()?;
    db_delete_trade_rate(&conn, ctx.org_id, ctx.user_id, contract_id, rate_id).await?;
    Ok(Json(json!({ "status": "ok" })))
}
