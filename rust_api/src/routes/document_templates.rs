use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::Value as JsonValue;

use crate::auth::OrgContext;
use crate::db::document_templates::{
    self, ClientTemplateDefaultPayload, DocumentTemplateCreatePayload,
    DocumentTemplateDefaultPayload, DocumentTemplateRestorePayload, DocumentTemplateUpdatePayload,
};
use crate::error::AppError;
use crate::state::AppState;

const DOC_TEMPLATE_MODULES: &[&str] = &[
    "quotes",
    "invoices",
    "letters",
    "sales",
    "customer_accounts",
    "payments",
];
const RECEIPT_TEMPLATE_MODULES: &[&str] = &["sales", "customer_accounts", "payments"];

async fn require_template_kind_module(
    ctx: &OrgContext,
    conn: &libsql::Connection,
    kind: &str,
) -> Result<(), AppError> {
    match kind {
        "quote" => ctx.require_module(conn, "quotes").await,
        "invoice" => ctx.require_module(conn, "invoices").await,
        "receipt" => ctx.require_any_module(conn, RECEIPT_TEMPLATE_MODULES).await,
        "letter" => {
            ctx.require_any_module(conn, &["quotes", "invoices", "letters"])
                .await
        }
        _ => Err(AppError::UnprocessableEntity(
            "kind must be quote, invoice, letter, or receipt".to_string(),
        )),
    }
}

fn schema_has_progressive_items(schema: &JsonValue) -> bool {
    let Some(rows) = schema.get("rows").and_then(|v| v.as_array()) else {
        return false;
    };
    rows.iter().any(|row| {
        row.get("columns")
            .and_then(|v| v.as_array())
            .map(|cols| {
                cols.iter().any(|col| {
                    let Some(block) = col.get("block") else {
                        return false;
                    };
                    if block.get("type").and_then(|t| t.as_str()) != Some("waterfall_totals") {
                        return false;
                    }
                    block
                        .get("items")
                        .and_then(|v| v.as_array())
                        .map(|items| {
                            items.iter().any(|it| {
                                let visible =
                                    it.get("visible").and_then(|v| v.as_bool()).unwrap_or(true);
                                let kind = it.get("kind").and_then(|k| k.as_str()).unwrap_or("");
                                visible
                                    && matches!(
                                        kind,
                                        "retention" | "advance_recovery" | "previously_certified"
                                    )
                            })
                        })
                        .unwrap_or(false)
                })
            })
            .unwrap_or(false)
    })
}

async fn require_schema_capabilities(
    ctx: &OrgContext,
    conn: &libsql::Connection,
    schema: &JsonValue,
) -> Result<(), AppError> {
    let schema_kind = schema.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    match schema_kind {
        "ipc_payment_app" => ctx.require_payment_applications(conn).await?,
        "purchase_order" => {
            ctx.require_any_module(conn, &["projects", "inventory", "price_book"])
                .await?
        }
        "delivery_note" => {
            ctx.require_any_module(conn, &["projects", "sales", "inventory", "goods_ledger"])
                .await?
        }
        "subcontract_agreement" | "completion_certificate" => {
            ctx.require_module(conn, "projects").await?
        }
        "offer_letter" => ctx.require_module(conn, "employees").await?,
        "sales_receipt" | "payment_receipt" => {
            ctx.require_any_module(conn, RECEIPT_TEMPLATE_MODULES)
                .await?
        }
        _ => {}
    }
    if schema_has_progressive_items(schema) {
        ctx.require_capability(conn, &["projects"], &[], &["milestone_billing"])
            .await?;
    }
    Ok(())
}

pub async fn list_document_templates(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer", "cashier"])?;
    ctx.require_any_module(&conn, DOC_TEMPLATE_MODULES).await?;
    let templates = document_templates::list_templates(&conn, ctx.org_id).await?;
    Ok(Json(templates))
}

pub async fn create_document_template(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<DocumentTemplateCreatePayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    require_template_kind_module(&ctx, &conn, &payload.kind).await?;
    require_schema_capabilities(&ctx, &conn, &payload.schema_).await?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let template =
        document_templates::create_template(&tx, ctx.org_id, Some(ctx.user_id), payload).await?;
    tx.commit().await?;
    Ok(Json(template))
}

pub async fn set_document_template_default(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, kind)): Path<(i64, String)>,
    Json(payload): Json<DocumentTemplateDefaultPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    require_template_kind_module(&ctx, &conn, &kind).await?;
    if let Some(tid) = payload.template_id.as_deref() {
        let existing = document_templates::get_template(&conn, ctx.org_id, tid).await?;
        if let Some(schema) = existing.get("schema") {
            require_schema_capabilities(&ctx, &conn, schema).await?;
        }
    }
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let res = document_templates::set_default(
        &tx,
        ctx.org_id,
        Some(ctx.user_id),
        &kind,
        payload.template_id.as_deref(),
        payload.category.as_deref(),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(res))
}

pub async fn get_document_template(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, template_id)): Path<(i64, String)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer", "cashier"])?;
    ctx.require_any_module(&conn, DOC_TEMPLATE_MODULES).await?;
    let template = document_templates::get_template(&conn, ctx.org_id, &template_id).await?;
    Ok(Json(template))
}

pub async fn update_document_template(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, template_id)): Path<(i64, String)>,
    Json(payload): Json<DocumentTemplateUpdatePayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let current = document_templates::get_template(&conn, ctx.org_id, &template_id).await?;
    let kind = current.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    require_template_kind_module(&ctx, &conn, kind).await?;
    if let Some(ref new_schema) = payload.schema_ {
        let cur_schema = current.get("schema").cloned().unwrap_or(JsonValue::Null);
        let cur_kind = cur_schema
            .get("kind")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let new_kind = new_schema
            .get("kind")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let cur_prog = schema_has_progressive_items(&cur_schema);
        let new_prog = schema_has_progressive_items(new_schema);
        if new_kind != cur_kind || (new_prog && !cur_prog) {
            require_schema_capabilities(&ctx, &conn, new_schema).await?;
        }
    }
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let template = document_templates::update_template(
        &tx,
        ctx.org_id,
        Some(ctx.user_id),
        &template_id,
        payload,
    )
    .await?;
    tx.commit().await?;
    Ok(Json(template))
}

pub async fn delete_document_template(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, template_id)): Path<(i64, String)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_any_module(&conn, DOC_TEMPLATE_MODULES).await?;
    document_templates::delete_template(&conn, ctx.org_id, Some(ctx.user_id), &template_id).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn get_document_template_usage(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer", "cashier"])?;
    ctx.require_any_module(&conn, DOC_TEMPLATE_MODULES).await?;
    let usage = document_templates::usage_counts(&conn, ctx.org_id).await?;
    Ok(Json(usage))
}

pub async fn list_document_template_versions(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, template_id)): Path<(i64, String)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer", "cashier"])?;
    ctx.require_any_module(&conn, DOC_TEMPLATE_MODULES).await?;
    let versions = document_templates::list_versions(&conn, ctx.org_id, &template_id).await?;
    Ok(Json(versions))
}

pub async fn get_document_template_version(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, template_id, version)): Path<(i64, String, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer", "cashier"])?;
    ctx.require_any_module(&conn, DOC_TEMPLATE_MODULES).await?;
    let ver = document_templates::get_version(&conn, ctx.org_id, &template_id, version).await?;
    Ok(Json(ver))
}

pub async fn restore_document_template_version(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, template_id, version)): Path<(i64, String, i64)>,
    Json(payload): Json<DocumentTemplateRestorePayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let current = document_templates::get_template(&conn, ctx.org_id, &template_id).await?;
    let kind = current.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    require_template_kind_module(&ctx, &conn, kind).await?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let restored = document_templates::restore_version(
        &tx,
        ctx.org_id,
        Some(ctx.user_id),
        &template_id,
        version,
        payload.version,
    )
    .await?;
    tx.commit().await?;
    Ok(Json(restored))
}

pub async fn get_client_template_defaults(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "clients").await?;
    ctx.require_any_module(&conn, DOC_TEMPLATE_MODULES).await?;
    let defaults = document_templates::get_client_defaults(&conn, ctx.org_id, client_id).await?;
    Ok(Json(defaults))
}

pub async fn set_client_template_default(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Json(payload): Json<ClientTemplateDefaultPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "clients").await?;
    require_template_kind_module(&ctx, &conn, &payload.kind).await?;
    if let Some(tid) = payload.template_id.as_deref() {
        let existing = document_templates::get_template(&conn, ctx.org_id, tid).await?;
        if let Some(schema) = existing.get("schema") {
            require_schema_capabilities(&ctx, &conn, schema).await?;
        }
    }
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let defaults = document_templates::set_client_default(
        &tx,
        ctx.org_id,
        Some(ctx.user_id),
        client_id,
        &payload.kind,
        payload.template_id.as_deref(),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(defaults))
}

#[derive(Deserialize)]
pub struct ArchiveTemplateQuery {
    pub version: Option<i64>,
}

pub async fn list_archived_document_templates(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<JsonValue>>, AppError> {
    ctx.require_role(&["owner"])?;
    let conn = state.conn()?;
    ctx.require_any_module(&conn, DOC_TEMPLATE_MODULES).await?;
    Ok(Json(
        crate::db::template_archives::list(&conn, ctx.org_id).await?,
    ))
}
async fn set_template_archived(
    state: AppState,
    ctx: OrgContext,
    id: String,
    archive: bool,
    version: Option<i64>,
) -> Result<StatusCode, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    ctx.require_any_module(&conn, DOC_TEMPLATE_MODULES).await?;
    crate::db::template_archives::set(&conn, ctx.org_id, ctx.user_id, &id, archive, version)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
pub async fn archive_document_template(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, id)): Path<(i64, String)>,
    axum::extract::Query(query): axum::extract::Query<ArchiveTemplateQuery>,
) -> Result<StatusCode, AppError> {
    set_template_archived(state, ctx, id, true, query.version).await
}
pub async fn restore_document_template(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, id)): Path<(i64, String)>,
) -> Result<StatusCode, AppError> {
    set_template_archived(state, ctx, id, false, None).await
}
