use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    auth::OrgContext,
    db::retail_items::{
        ItemImportPayload, ItemPayload, ItemPricePayload, PAGE_DEFAULT,
        archive_item as db_archive_item,
        delete_item as db_delete_item, get_item_with_pricing as db_get_item_with_pricing,
        import_items as db_import_items, list_item_categories as db_list_categories,
        list_items_with_pricing as db_list_items_with_pricing, restore_item as db_restore_item,
        suggest_item_sku as db_suggest_sku, update_item as db_update_item,
        update_item_price as db_update_item_price,
    },
    error::AppError,
    state::AppState,
};

#[derive(Deserialize)]
pub struct ItemListQuery {
    pub q: Option<String>,
    #[serde(default)]
    pub match_words: bool,
    pub sku: Option<String>,
    pub barcode: Option<String>,
    pub category: Option<String>,
    #[serde(default)]
    pub archived: bool,
    pub track_stock: Option<bool>,
    pub stock: Option<String>,
    pub item_type: Option<String>,
    pub price_list_id: Option<i64>,
    pub client_id: Option<i64>,
    #[serde(default = "default_page_limit")]
    pub limit: i64,
    #[serde(default)]
    pub offset: i64,
}

#[derive(Deserialize)]
pub struct ItemDetailQuery {
    pub price_list_id: Option<i64>,
    pub client_id: Option<i64>,
}

fn default_page_limit() -> i64 {
    PAGE_DEFAULT
}

#[derive(Deserialize)]
pub struct SkuQuery {
    pub category: Option<String>,
}

pub async fn list_items(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<ItemListQuery>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    let inventory_enabled = ctx.is_module_enabled(&conn, "inventory").await?;

    let mut res = db_list_items_with_pricing(
        &conn,
        ctx.org_id,
        inventory_enabled,
        query.q.as_deref(),
        query.match_words,
        query.sku.as_deref(),
        query.barcode.as_deref(),
        query.category.as_deref(),
        query.archived,
        query.track_stock,
        query.stock.as_deref(),
        query.item_type.as_deref(),
        query.price_list_id,
        query.client_id,
        query.limit.clamp(1, 200),
        query.offset.max(0),
    )
    .await?;

    if !ctx.can_see_cost()
        && let Some(arr) = res.get_mut("data").and_then(|v| v.as_array_mut())
    {
        for item in arr {
            if let Value::Object(map) = item {
                map.insert("cost_price_minor".to_string(), Value::Null);
            }
        }
    }

    Ok(Json(res))
}

pub async fn list_categories(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<String>>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    let cats = db_list_categories(&conn, ctx.org_id).await?;
    Ok(Json(cats))
}

pub async fn suggest_sku(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<SkuQuery>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "price_book").await?;
    let sku = db_suggest_sku(&conn, ctx.org_id, query.category.as_deref()).await?;
    Ok(Json(json!({ "sku": sku })))
}

pub async fn get_item(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, item_id)): Path<(i64, i64)>,
    Query(query): Query<ItemDetailQuery>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    let inventory_enabled = ctx.is_module_enabled(&conn, "inventory").await?;
    let mut item = db_get_item_with_pricing(
        &conn,
        ctx.org_id,
        item_id,
        inventory_enabled,
        query.price_list_id,
        query.client_id,
    )
    .await?;

    if !ctx.can_see_cost()
        && let Value::Object(ref mut map) = item
    {
        map.insert("cost_price_minor".to_string(), Value::Null);
    }

    Ok(Json(item))
}

pub async fn create_item(
    State(state): State<AppState>,
    ctx: OrgContext,
    headers: HeaderMap,
    Json(payload): Json<ItemPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    ctx.require_edit()?;
    let inventory_enabled = ctx.is_module_enabled(&conn, "inventory").await?;
    if payload.cost_price_minor.is_some() && !ctx.can_see_cost() {
        return Err(AppError::Forbidden);
    }
    let key = crate::routes::idempotency::write_key(&headers, ctx.user_id, format!("/organizations/{}/items", ctx.org_id), &payload)?;
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    if let Some(mut previous) = crate::routes::idempotency::replay(&tx, ctx.org_id, key.as_ref()).await? {
        if !ctx.can_see_cost() && let Value::Object(map) = &mut previous {
            map.insert("cost_price_minor".to_string(), Value::Null);
        }
        tx.commit().await?;
        return Ok(Json(previous));
    }
    let mut item = crate::db::retail_items::create_item_in_transaction(&tx, ctx.org_id, ctx.user_id, payload, inventory_enabled).await?;
    if !ctx.can_see_cost() && let Value::Object(map) = &mut item {
        map.insert("cost_price_minor".to_string(), Value::Null);
    }
    crate::routes::idempotency::remember(&tx, ctx.org_id, key.as_ref(), &item).await?;
    tx.commit().await?;
    Ok(Json(item))
}

pub async fn import_items(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<ItemImportPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    ctx.require_edit()?;
    let inventory_enabled = ctx.is_module_enabled(&conn, "inventory").await?;
    let res = db_import_items(
        &conn,
        ctx.org_id,
        Some(ctx.user_id),
        payload,
        inventory_enabled,
    )
    .await?;
    Ok(Json(res))
}

pub async fn update_item(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, item_id)): Path<(i64, i64)>,
    Json(payload): Json<ItemPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    ctx.require_edit()?;
    let inventory_enabled = ctx.is_module_enabled(&conn, "inventory").await?;
    let item = db_update_item(
        &conn,
        ctx.org_id,
        ctx.user_id,
        item_id,
        payload,
        inventory_enabled,
    )
    .await?;
    Ok(Json(item))
}

pub async fn update_item_price(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, item_id)): Path<(i64, i64)>,
    Json(payload): Json<ItemPricePayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    ctx.require_edit()?;
    let inventory_enabled = ctx.is_module_enabled(&conn, "inventory").await?;
    let mut item = db_update_item_price(
        &conn,
        ctx.org_id,
        ctx.user_id,
        item_id,
        payload,
        inventory_enabled,
    )
    .await?;
    if !ctx.can_see_cost()
        && let Value::Object(ref mut map) = item
    {
        map.insert("cost_price_minor".to_string(), Value::Null);
    }
    Ok(Json(item))
}

pub async fn archive_item(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, item_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    ctx.require_manage()?;
    let inventory_enabled = ctx.is_module_enabled(&conn, "inventory").await?;
    let item = db_archive_item(&conn, ctx.org_id, ctx.user_id, item_id, inventory_enabled).await?;
    Ok(Json(item))
}

pub async fn restore_item(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, item_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    ctx.require_manage()?;
    let inventory_enabled = ctx.is_module_enabled(&conn, "inventory").await?;
    let item = db_restore_item(&conn, ctx.org_id, ctx.user_id, item_id, inventory_enabled).await?;
    Ok(Json(item))
}

pub async fn delete_item(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, item_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "price_book").await?;
    ctx.require_manage()?;
    db_delete_item(&conn, ctx.org_id, ctx.user_id, item_id).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}
