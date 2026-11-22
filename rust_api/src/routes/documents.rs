use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    auth::OrgContext,
    db::documents::{
        DocumentPayload, convert_quote_to_invoice as db_convert_quote,
        document_transitions as db_document_transitions, find_by_id, find_by_id_with_client,
        list_by_org_and_kind, save_document_with_opts, set_document_status,
    },
    error::AppError,
    state::AppState,
};

#[derive(Deserialize)]
pub struct DocumentQueryWithKind {
    pub kind: Option<String>,
    pub client_id: Option<i64>,
}

#[derive(Deserialize)]
pub struct StatusPayload {
    pub status: String,
}

fn document_module(kind: &str) -> &'static str {
    if kind == "quote" {
        "quotes"
    } else {
        "invoices"
    }
}

fn value_to_payload(mut val: Value) -> Result<DocumentPayload, AppError> {
    let mut meta = match val.get("meta_json").cloned() {
        Some(Value::Object(m)) => m,
        _ => serde_json::Map::new(),
    };

    let extra_keys = [
        "discount_value",
        "discount_is_percent",
        "retention_percent",
        "retention_status",
        "retention_release_date",
        "shipping_charges",
        "adjustment",
        "round_off",
        "expected_updated_at",
        "currency",
        "project",
        "payment_terms",
        "bank_details",
        "pdf_layout",
        "quote_pricing_mode",
        "source_rates_quote_id",
    ];
    for key in extra_keys {
        if let Some(v) = val.get(key) {
            if !meta.contains_key(key) {
                meta.insert(key.to_string(), v.clone());
            }
        } else if let Some(v) = meta.get(key)
            && let Some(obj) = val.as_object_mut()
            && !obj.contains_key(key)
        {
            obj.insert(key.to_string(), v.clone());
        }
    }

    if let Some(obj) = val.as_object_mut() {
        obj.insert("meta_json".to_string(), Value::Object(meta));
        if let Some(items) = obj.remove("items").or_else(|| obj.remove("lines"))
            && !obj.contains_key("items_json")
        {
            obj.insert("items_json".to_string(), items);
        }
    }

    serde_json::from_value(val).map_err(|e| AppError::UnprocessableEntity(e.to_string()))
}

pub async fn list_documents(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<DocumentQueryWithKind>,
) -> Result<Json<Vec<Value>>, AppError> {
    if !ctx.can_read() {
        return Err(AppError::Forbidden);
    }

    let kind = match query.kind {
        Some(ref k) if k == "quote" || k == "invoice" => k.as_str(),
        _ => {
            return Err(AppError::UnprocessableEntity(
                "kind must be quote or invoice".to_string(),
            ));
        }
    };

    ctx.require_module(&state.db, document_module(kind)).await?;

    let documents = list_by_org_and_kind(&state.db, ctx.org_id, kind, query.client_id).await?;
    Ok(Json(documents))
}

pub async fn get_document(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, document_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    if !ctx.can_read() {
        return Err(AppError::Forbidden);
    }

    let document = match find_by_id_with_client(&state.db, ctx.org_id, document_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };

    let kind = document
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("invoice");
    ctx.require_module(&state.db, document_module(kind)).await?;

    Ok(Json(document))
}

pub async fn create_document(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(raw): Json<Value>,
) -> Result<Json<Value>, AppError> {
    if !ctx.can_edit() {
        return Err(AppError::Forbidden);
    }

    let payload = value_to_payload(raw)?;

    if payload.kind != "quote" && payload.kind != "invoice" {
        return Err(AppError::UnprocessableEntity(
            "kind must be quote or invoice".to_string(),
        ));
    }

    ctx.require_module(&state.db, document_module(&payload.kind))
        .await?;

    let doc = save_document_with_opts(
        &state.db,
        ctx.org_id,
        payload,
        None,
        ctx.user_id,
        ctx.can_manage(),
    )
    .await?;

    Ok(Json(doc))
}

pub async fn update_document(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, document_id)): Path<(i64, i64)>,
    Json(raw): Json<Value>,
) -> Result<Json<Value>, AppError> {
    if !ctx.can_edit() {
        return Err(AppError::Forbidden);
    }

    let previous = match find_by_id(&state.db, ctx.org_id, document_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };

    let kind = previous
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("invoice");
    ctx.require_module(&state.db, document_module(kind)).await?;

    let payload = value_to_payload(raw)?;

    let doc = save_document_with_opts(
        &state.db,
        ctx.org_id,
        payload,
        Some(document_id),
        ctx.user_id,
        ctx.can_manage(),
    )
    .await?;

    Ok(Json(doc))
}

pub async fn update_document_status(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, document_id)): Path<(i64, i64)>,
    Json(payload): Json<StatusPayload>,
) -> Result<Json<Value>, AppError> {
    if !ctx.can_manage() {
        return Err(AppError::Forbidden);
    }

    let document = match find_by_id(&state.db, ctx.org_id, document_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };

    let kind = document
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("invoice");
    ctx.require_module(&state.db, document_module(kind)).await?;

    let doc = set_document_status(
        &state.db,
        ctx.org_id,
        document_id,
        &payload.status,
        ctx.user_id,
        ctx.can_manage(),
    )
    .await?;

    Ok(Json(doc))
}

pub async fn get_document_transitions(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, document_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    if !ctx.can_read() {
        return Err(AppError::Forbidden);
    }

    let document = match find_by_id(&state.db, ctx.org_id, document_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };

    let kind = document
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("invoice");
    ctx.require_module(&state.db, document_module(kind)).await?;

    let transitions =
        db_document_transitions(&state.db, ctx.org_id, document_id, ctx.can_manage()).await?;

    Ok(Json(transitions))
}

pub async fn convert_quote_to_invoice(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, quote_id)): Path<(i64, i64)>,
    Json(raw): Json<Value>,
) -> Result<Json<Value>, AppError> {
    if !ctx.can_manage() {
        return Err(AppError::Forbidden);
    }

    ctx.require_module(&state.db, "quotes").await?;
    ctx.require_module(&state.db, "invoices").await?;

    let payload = value_to_payload(raw)?;

    let res = db_convert_quote(&state.db, ctx.org_id, ctx.user_id, quote_id, payload).await?;

    Ok(Json(res))
}
