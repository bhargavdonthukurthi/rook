//! Routes for saved document templates and the per-customer default templates (backend/app/routes_document_templates.py).
//! Human-only: `ro_` API keys are refused by `CurrentUser`. Reads are open to every member (`READ_ROLES`: every member needs the
//! default template to start a document), writes need owner/admin (`MANAGE_ROLES`, the frontend's `editTemplates` permission).
//! Each handler authorizes first, then validates the body, then acts: the order FastAPI's dependencies and validation run in.

use std::collections::HashMap;

use axum::{
    Json,
    body::Bytes,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use serde_json::Value;

use crate::{
    auth::CurrentUser,
    db::{document_templates as templates, rows::verify_child},
    error::AppError,
    org_context::{MANAGE_ROLES, READ_ROLES, authorize},
    state::AppState,
    template_payloads::{
        parse_client_default, parse_create, parse_default, parse_kind_path, parse_restore,
        parse_update, parse_version_param,
    },
    validation::Presence,
};

pub async fn list_document_templates(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(org_id): Path<i64>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    authorize(&state, &user, org_id, READ_ROLES, &[], &headers).await?;
    Ok(Json(templates::list_templates(&state.db, org_id).await?))
}

pub async fn create_document_template(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(org_id): Path<i64>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AppError> {
    let ctx = authorize(&state, &user, org_id, MANAGE_ROLES, &[], &headers).await?;
    let payload = parse_create(&body)?;
    Ok(Json(
        templates::create_template(&state.db, &ctx, &payload).await?,
    ))
}

pub async fn get_document_template_usage(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(org_id): Path<i64>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    authorize(&state, &user, org_id, READ_ROLES, &[], &headers).await?;
    Ok(Json(templates::usage_counts(&state.db, org_id).await?))
}

pub async fn set_document_template_default(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, kind)): Path<(i64, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AppError> {
    let ctx = authorize(&state, &user, org_id, MANAGE_ROLES, &[], &headers).await?;
    let kind = parse_kind_path(&kind)?;
    let payload = parse_default(&body)?;
    // `category` given and not null is a label; given as null it means "uncategorised" (and must be the template's own).
    let category_given = payload.category.is_present();
    let category = match payload.category {
        Presence::Set(category) => Some(category),
        _ => None,
    };
    Ok(Json(
        templates::set_default(
            &state.db,
            &ctx,
            &kind,
            payload.template_id.as_deref(),
            category.as_deref(),
            category_given,
        )
        .await?,
    ))
}

pub async fn get_document_template(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, template_id)): Path<(i64, String)>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    authorize(&state, &user, org_id, READ_ROLES, &[], &headers).await?;
    Ok(Json(
        templates::get_template(&state.db, org_id, &template_id).await?,
    ))
}

pub async fn update_document_template(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, template_id)): Path<(i64, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AppError> {
    let ctx = authorize(&state, &user, org_id, MANAGE_ROLES, &[], &headers).await?;
    let payload = parse_update(&body)?;
    Ok(Json(
        templates::update_template(&state.db, &ctx, &template_id, &payload).await?,
    ))
}

/// Permanent: the template and its version history go. `?version=N` makes the delete refuse (409) if the template has moved on.
pub async fn delete_document_template(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, template_id)): Path<(i64, String)>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Result<StatusCode, AppError> {
    let ctx = authorize(&state, &user, org_id, MANAGE_ROLES, &[], &headers).await?;
    let version = match query.get("version") {
        Some(raw) => Some(parse_version_param("query", raw)?),
        None => None,
    };
    templates::delete_template(&state.db, &ctx, &template_id, version).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn list_document_template_versions(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, template_id)): Path<(i64, String)>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    authorize(&state, &user, org_id, READ_ROLES, &[], &headers).await?;
    Ok(Json(
        templates::list_versions(&state.db, org_id, &template_id).await?,
    ))
}

pub async fn get_document_template_version(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, template_id, version)): Path<(i64, String, String)>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    authorize(&state, &user, org_id, READ_ROLES, &[], &headers).await?;
    let version = parse_version_param("path", &version)?;
    Ok(Json(
        templates::get_version(&state.db, org_id, &template_id, version).await?,
    ))
}

pub async fn restore_document_template_version(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, template_id, version)): Path<(i64, String, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AppError> {
    let ctx = authorize(&state, &user, org_id, MANAGE_ROLES, &[], &headers).await?;
    let version = parse_version_param("path", &version)?;
    let payload = parse_restore(&body)?;
    Ok(Json(
        templates::restore_version(&state.db, &ctx, &template_id, version, payload.version).await?,
    ))
}

// ---------------------------------------------------------------- per-customer defaults (module: clients)

/// As `GET /clients/{id}/overview`: the cashier is not in `READ_ROLES`.
pub async fn get_client_template_defaults(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, client_id)): Path<(i64, i64)>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    authorize(&state, &user, org_id, READ_ROLES, &["clients"], &headers).await?;
    verify_child(&state.db, org_id, "clients", client_id).await?;
    Ok(Json(
        templates::get_client_defaults(&state.db, org_id, client_id).await?,
    ))
}

/// Choosing a customer's templates is document configuration: owner/admin.
pub async fn set_client_template_default(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, client_id)): Path<(i64, i64)>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AppError> {
    let ctx = authorize(&state, &user, org_id, MANAGE_ROLES, &["clients"], &headers).await?;
    let payload = parse_client_default(&body)?;
    verify_child(&state.db, org_id, "clients", client_id).await?;
    Ok(Json(
        templates::set_client_default(&state.db, &ctx, client_id, &payload).await?,
    ))
}
