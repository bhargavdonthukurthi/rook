use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    auth::OrgContext,
    db::contracts::{
        ContractItemPayload, ContractPayload, delete_contract as db_delete_contract,
        delete_contract_item as db_delete_contract_item, get_contract as db_get_contract,
        list_contract_items as db_list_contract_items, list_contracts as db_list_contracts,
        save_contract as db_save_contract, save_contract_item as db_save_contract_item,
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
    ctx.require_module(&state.db, "projects").await?;
    let contracts = db_list_contracts(
        &state.db,
        ctx.org_id,
        query.project_id,
        query.status.as_deref(),
    )
    .await?;
    Ok(Json(contracts))
}

pub async fn create_contract(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<ContractPayload>,
) -> Result<Json<Value>, AppError> {
    ctx.require_module(&state.db, "projects").await?;
    ctx.require_edit()?;
    let contract = db_save_contract(&state.db, ctx.org_id, ctx.user_id, payload, None).await?;
    Ok(Json(contract))
}

pub async fn get_contract(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    ctx.require_module(&state.db, "projects").await?;
    let contract = db_get_contract(&state.db, ctx.org_id, contract_id).await?;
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
    ctx.require_module(&state.db, "projects").await?;
    ctx.require_edit()?;
    let contract = db_save_contract(
        &state.db,
        ctx.org_id,
        ctx.user_id,
        payload,
        Some(contract_id),
    )
    .await?;
    Ok(Json(contract))
}

pub async fn delete_contract(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    ctx.require_module(&state.db, "projects").await?;
    ctx.require_manage()?;
    db_delete_contract(&state.db, ctx.org_id, ctx.user_id, contract_id).await?;
    Ok(Json(json!({ "status": "ok" })))
}

pub async fn list_contract_items(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    ctx.require_module(&state.db, "projects").await?;
    let items = db_list_contract_items(&state.db, ctx.org_id, contract_id).await?;
    Ok(Json(items))
}

pub async fn create_contract_item(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id)): Path<(i64, i64)>,
    Json(payload): Json<ContractItemPayload>,
) -> Result<Json<Value>, AppError> {
    ctx.require_module(&state.db, "projects").await?;
    ctx.require_edit()?;
    let item = db_save_contract_item(
        &state.db,
        ctx.org_id,
        ctx.user_id,
        contract_id,
        payload,
        None,
    )
    .await?;
    Ok(Json(item))
}

pub async fn update_contract_item(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, contract_id, item_id)): Path<(i64, i64, i64)>,
    Json(payload): Json<ContractItemPayload>,
) -> Result<Json<Value>, AppError> {
    ctx.require_module(&state.db, "projects").await?;
    ctx.require_edit()?;
    let item = db_save_contract_item(
        &state.db,
        ctx.org_id,
        ctx.user_id,
        contract_id,
        payload,
        Some(item_id),
    )
    .await?;
    Ok(Json(item))
}

pub async fn delete_contract_item(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, _contract_id, item_id)): Path<(i64, i64, i64)>,
) -> Result<Json<Value>, AppError> {
    ctx.require_module(&state.db, "projects").await?;
    ctx.require_manage()?;
    db_delete_contract_item(&state.db, ctx.org_id, ctx.user_id, item_id).await?;
    Ok(Json(json!({ "status": "ok" })))
}
