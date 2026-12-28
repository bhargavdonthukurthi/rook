use axum::{
    Json,
    extract::{Path, Query, State},
    http::HeaderMap,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    auth::OrgContext,
    db::clients::{import_clients, list_by_org_paginated, save_client},
    error::AppError,
    state::AppState,
};

#[derive(Deserialize)]
pub struct ClientListQuery {
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    #[serde(default)]
    pub q: Option<String>,
}

// Pydantic matching schema
#[derive(Deserialize, Serialize, Clone)]
pub struct ClientPayload {
    pub name: String,
    #[serde(default)]
    pub contact_name: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub industry: String,
    #[serde(default)]
    pub website: String,
    #[serde(default)]
    pub tax_id: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default)]
    pub meta_json: Value,
}

fn default_status() -> String {
    "Active".to_string()
}

pub async fn search_clients(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<crate::db::record_search::RecordSearch>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    // Retail customer selectors (Sales, Goods Ledger, Customer Accounts) share /clients/search.
    // Keep back-office reads (quotes, employees, suppliers) on require_read().
    ctx.require_retail_read()?;
    ctx.require_module(&conn, "clients").await?;
    Ok(Json(
        crate::db::record_search::page(&conn, ctx.org_id, "clients", query).await?,
    ))
}

pub async fn list_clients(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<ClientListQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "clients").await?;
    let clients = list_by_org_paginated(
        &conn,
        ctx.org_id,
        query.q.as_deref(),
        query.limit,
        query.offset,
    )
    .await?;
    Ok(Json(clients))
}

pub async fn create_client(
    State(state): State<AppState>,
    ctx: OrgContext,
    headers: HeaderMap,
    Json(payload): Json<ClientPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "clients").await?;
    ctx.require_edit()?;
    let key = crate::routes::idempotency::write_key(&headers, ctx.user_id, format!("/organizations/{}/clients", ctx.org_id), &payload)?;
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    if let Some(previous) = crate::routes::idempotency::replay(&tx, ctx.org_id, key.as_ref()).await? {
        tx.commit().await?;
        return Ok(Json(previous));
    }
    let client = save_client(&tx, ctx.org_id, payload, None, ctx.user_id).await?;
    crate::routes::idempotency::remember(&tx, ctx.org_id, key.as_ref(), &client).await?;
    tx.commit().await?;
    Ok(Json(client))
}

pub async fn update_client(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Json(payload): Json<ClientPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "clients").await?;
    ctx.require_edit()?;
    let client = save_client(&conn, ctx.org_id, payload, Some(client_id), ctx.user_id).await?;
    Ok(Json(client))
}

pub async fn delete_client(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "clients").await?;
    ctx.require_manage()?;
    crate::db::clients::delete_client(&conn, ctx.org_id, client_id, ctx.user_id).await?;
    Ok(Json(serde_json::json!({ "status": "deleted" })))
}

pub async fn archive_client(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "clients").await?;
    ctx.require_manage()?;
    Ok(Json(
        crate::db::clients::set_client_archived(&conn, ctx.org_id, client_id, ctx.user_id, true)
            .await?,
    ))
}
pub async fn restore_client(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "clients").await?;
    ctx.require_manage()?;
    Ok(Json(
        crate::db::clients::set_client_archived(&conn, ctx.org_id, client_id, ctx.user_id, false)
            .await?,
    ))
}

pub async fn get_client_overview(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "clients").await?;
    let client = crate::db::verify_child(&conn, ctx.org_id, "clients", client_id).await?;
    let mut documents = Vec::new();
    for (kind, module_id) in [("quote", "quotes"), ("invoice", "invoices")] {
        if ctx.has_module(&conn, module_id).await {
            let docs = crate::db::documents::list_by_org_and_kind(
                &conn,
                ctx.org_id,
                kind,
                Some(client_id),
            )
            .await?;
            documents.extend(docs);
        }
    }
    let projects = if ctx.has_module(&conn, "projects").await {
        crate::db::projects::list_by_org(&conn, ctx.org_id, Some(client_id)).await?
    } else {
        Vec::new()
    };
    Ok(Json(serde_json::json!({
        "client": client,
        "projects": projects,
        "documents": documents,
    })))
}

pub async fn import_clients_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "clients").await?;
    ctx.require_edit()?;
    let res = import_clients(&conn, ctx.org_id, Some(ctx.user_id), payload).await?;
    Ok(Json(res))
}
