use crate::auth::OrgContext;
use crate::db::suppliers::{
    PurchaseBillPayload, PurchaseEntryUpdatePayload, SupplierPayload, SupplierPaymentPayload,
    SupplierUpdatePayload, create_supplier, delete_supplier, get_supplier_statement,
    import_suppliers, list_supplier_attachments, list_suppliers, record_purchase_bill,
    record_supplier_payment, update_purchase_entry, update_supplier, void_purchase_entry,
};
use crate::error::AppError;
use crate::state::AppState;
use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Deserialize)]
pub struct SupplierListQuery {
    #[serde(default)]
    pub search: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct ArchivedSuppliersQuery {
    pub q: Option<String>,
    pub offset: Option<i64>,
}

pub async fn archived(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<ArchivedSuppliersQuery>,
) -> Result<Json<Value>, AppError> {
    ctx.require_read()?;
    let conn = state.conn()?;
    ctx.require_module(&conn, "suppliers").await?;
    let search = query
        .q
        .unwrap_or_default()
        .trim()
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    let pattern = format!("%{search}%");
    let mut rows = conn.query(
        "SELECT id, name FROM suppliers WHERE org_id = ? AND archived_at IS NOT NULL AND name LIKE ? ESCAPE '\\' ORDER BY name COLLATE NOCASE, id LIMIT 101 OFFSET ?",
        (ctx.org_id, pattern, query.offset.unwrap_or(0).max(0)),
    ).await?;
    let mut data = Vec::new();
    while let Some(row) = rows.next().await? {
        data.push(serde_json::json!({"id": row.get::<i64>(0)?, "name": row.get::<String>(1)?}));
    }
    Ok(Json(serde_json::json!(data)))
}

pub async fn list(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Query(query): Query<SupplierListQuery>,
) -> Result<Json<Value>, AppError> {
    org_ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "suppliers").await?;
    let data = list_suppliers(
        &conn,
        org_ctx.org_id,
        query.search.as_deref(),
        query.category.as_deref(),
    )
    .await?;
    Ok(Json(data))
}

pub async fn create(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Json(payload): Json<SupplierPayload>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    org_ctx.require_role(&["owner", "admin", "member"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "suppliers").await?;
    let created = create_supplier(&conn, org_ctx.org_id, payload, Some(org_ctx.user_id)).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

pub async fn detail(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Path((_org_id, supplier_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    org_ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "suppliers").await?;
    let data = get_supplier_statement(&conn, org_ctx.org_id, supplier_id).await?;
    Ok(Json(data))
}

pub async fn update(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Path((_org_id, supplier_id)): Path<(i64, i64)>,
    Json(payload): Json<SupplierUpdatePayload>,
) -> Result<Json<Value>, AppError> {
    org_ctx.require_role(&["owner", "admin", "member"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "suppliers").await?;
    let updated = update_supplier(
        &conn,
        org_ctx.org_id,
        supplier_id,
        payload,
        Some(org_ctx.user_id),
    )
    .await?;
    Ok(Json(updated))
}

pub async fn remove(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Path((_org_id, supplier_id)): Path<(i64, i64)>,
) -> Result<StatusCode, AppError> {
    org_ctx.require_role(&["owner", "admin"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "suppliers").await?;
    delete_supplier(&conn, org_ctx.org_id, supplier_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn archive_supplier(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, supplier_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    ctx.require_role(&["owner", "admin"])?;
    let conn = state.conn()?;
    ctx.require_module(&conn, "suppliers").await?;
    Ok(Json(
        crate::db::suppliers::set_supplier_archived(
            &conn,
            ctx.org_id,
            supplier_id,
            ctx.user_id,
            true,
        )
        .await?,
    ))
}
pub async fn restore_supplier(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, supplier_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    ctx.require_role(&["owner", "admin"])?;
    let conn = state.conn()?;
    ctx.require_module(&conn, "suppliers").await?;
    Ok(Json(
        crate::db::suppliers::set_supplier_archived(
            &conn,
            ctx.org_id,
            supplier_id,
            ctx.user_id,
            false,
        )
        .await?,
    ))
}

pub async fn create_bill(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Path((_org_id, supplier_id)): Path<(i64, i64)>,
    Json(payload): Json<PurchaseBillPayload>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    org_ctx.require_role(&["owner", "admin", "member"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "suppliers").await?;
    let stmt = record_purchase_bill(
        &conn,
        org_ctx.org_id,
        supplier_id,
        payload,
        Some(org_ctx.user_id),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(stmt)))
}

pub async fn create_payment(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Path((_org_id, supplier_id)): Path<(i64, i64)>,
    Json(payload): Json<SupplierPaymentPayload>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    org_ctx.require_role(&["owner", "admin", "member"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "suppliers").await?;
    let stmt = record_supplier_payment(
        &conn,
        org_ctx.org_id,
        supplier_id,
        payload,
        Some(org_ctx.user_id),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(stmt)))
}

pub async fn update_entry(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Path((_org_id, supplier_id, entry_id)): Path<(i64, i64, i64)>,
    Json(payload): Json<PurchaseEntryUpdatePayload>,
) -> Result<Json<Value>, AppError> {
    org_ctx.require_role(&["owner", "admin", "member"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "suppliers").await?;
    let stmt = update_purchase_entry(
        &conn,
        org_ctx.org_id,
        supplier_id,
        entry_id,
        payload,
        Some(org_ctx.user_id),
    )
    .await?;
    Ok(Json(stmt))
}

pub async fn void_entry(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Path((_org_id, supplier_id, entry_id)): Path<(i64, i64, i64)>,
) -> Result<Json<Value>, AppError> {
    org_ctx.require_role(&["owner", "admin"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "suppliers").await?;
    let stmt = void_purchase_entry(
        &conn,
        org_ctx.org_id,
        supplier_id,
        entry_id,
        Some(org_ctx.user_id),
    )
    .await?;
    Ok(Json(stmt))
}

pub async fn list_attachments(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Path((_org_id, supplier_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    org_ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "suppliers").await?;
    let rows = list_supplier_attachments(&conn, org_ctx.org_id, supplier_id).await?;
    Ok(Json(rows))
}

pub async fn import_suppliers_handler(
    State(state): State<AppState>,
    org_ctx: OrgContext,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    org_ctx.require_role(&["owner", "admin", "member"])?;
    let conn = state.db.connect()?;
    org_ctx.require_module(&conn, "suppliers").await?;
    let res = import_suppliers(&conn, org_ctx.org_id, Some(org_ctx.user_id), payload).await?;
    Ok(Json(res))
}
