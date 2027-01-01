use axum::{
    Json,
    body::Bytes,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
};
use serde::Deserialize;
use serde_json::{Value as JsonValue, json};

use crate::{
    auth::OrgContext,
    client_ip::ClientIp,
    db::documents::find_by_id,
    db::portal::{
        CreateShareLinkPayload, QuoteRespondPayload, UpdateShareLinkPayload,
        create_share_link_with_policy, create_stripe_checkout_session, get_public_portal,
        get_public_portal_logo, get_public_portal_pdf, get_public_portal_receipt,
        handle_stripe_webhook, list_all_org_share_links, list_share_links, request_portal_otp,
        respond_to_public_quote, retrieve_share_link_url, revoke_share_link,
        update_share_link_settings, verify_portal_otp,
    },
    error::AppError,
    routes::documents::document_module,
    state::AppState,
};

#[derive(Deserialize, Default)]
pub struct ShareLinksQuery {
    pub entity_type: Option<String>,
    pub entity_id: Option<i64>,
}

pub async fn list_org_share_links(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(q): Query<ShareLinksQuery>,
) -> Result<Json<Vec<JsonValue>>, AppError> {
    let conn = state.conn()?;
    match (q.entity_type.as_deref(), q.entity_id) {
        (Some(entity_type), Some(entity_id)) => {
            ctx.require_role(&["owner", "admin", "member", "viewer"])?;
            if entity_type == "document" {
                let doc = find_by_id(&conn, ctx.org_id, entity_id)
                    .await?
                    .ok_or(AppError::ResourceNotFound)?;
                let kind = doc
                    .get("kind")
                    .and_then(|v| v.as_str())
                    .unwrap_or("invoice");
                ctx.require_module(&conn, document_module(kind)).await?;
            } else {
                ctx.require_module(&conn, "clients").await?;
            }
            let rows = list_share_links(&conn, ctx.org_id, entity_type, entity_id).await?;
            Ok(Json(rows))
        }
        _ => {
            ctx.require_role(&["owner", "admin"])?;
            let rows = list_all_org_share_links(&conn, ctx.org_id).await?;
            Ok(Json(rows))
        }
    }
}

pub async fn create_org_share_link(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<CreateShareLinkPayload>,
) -> Result<
    (
        StatusCode,
        [(header::HeaderName, String); 1],
        Json<JsonValue>,
    ),
    AppError,
> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    if payload.entity_type == "document" {
        let doc = find_by_id(&conn, ctx.org_id, payload.entity_id)
            .await?
            .ok_or(AppError::ResourceNotFound)?;
        let kind = doc
            .get("kind")
            .and_then(|v| v.as_str())
            .unwrap_or("invoice");
        ctx.require_module(&conn, document_module(kind)).await?;
    } else {
        ctx.require_module(&conn, "clients").await?;
    }
    let app_url = state
        .config
        .validated_public_app_url()
        .map_err(AppError::UnprocessableEntity)?;
    let can_replace = ctx.can_manage();
    let created = create_share_link_with_policy(
        &conn,
        &state.config,
        ctx.org_id,
        ctx.user_id,
        payload,
        can_replace,
    )
    .await?;
    let full_url = format!("{}{}", app_url, created.portal_path);
    Ok((
        StatusCode::CREATED,
        [(header::CACHE_CONTROL, "no-store".to_string())],
        Json(json!({
            "id": created.id,
            "entity_type": created.entity_type,
            "entity_id": created.entity_id,
            "allow_payment": created.allow_payment,
            "expires_at": created.expires_at,
            "portal_path": created.portal_path,
            "portal_url": full_url
        })),
    ))
}

pub async fn retrieve_org_share_link_url(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, link_id)): Path<(i64, i64)>,
) -> Result<axum::response::Response, AppError> {
    use axum::response::IntoResponse;
    let conn = state.conn()?;
    // Matches share-creation permission (never ordinary viewer/read).
    ctx.require_role(&["owner", "admin", "member"])?;
    let (entity_type, entity_id, result) =
        retrieve_share_link_url(&conn, &state.config, ctx.org_id, link_id).await?;
    if entity_type == "document" {
        let doc = find_by_id(&conn, ctx.org_id, entity_id)
            .await?
            .ok_or(AppError::ResourceNotFound)?;
        let kind = doc
            .get("kind")
            .and_then(|v| v.as_str())
            .unwrap_or("invoice");
        ctx.require_module(&conn, document_module(kind)).await?;
    } else {
        ctx.require_module(&conn, "clients").await?;
    }
    Ok((
        StatusCode::OK,
        [(header::CACHE_CONTROL, "no-store".to_string())],
        Json(result),
    )
        .into_response())
}

pub async fn revoke_org_share_link(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, link_id)): Path<(i64, i64)>,
) -> Result<StatusCode, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    revoke_share_link(&conn, ctx.org_id, ctx.user_id, link_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn update_org_share_link(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, link_id)): Path<(i64, i64)>,
    Json(payload): Json<UpdateShareLinkPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    let updated =
        update_share_link_settings(&tx, ctx.org_id, ctx.user_id, link_id, payload).await?;
    tx.commit().await?;
    Ok(Json(updated))
}

fn otp_session_header(headers: &HeaderMap) -> Option<&str> {
    headers
        .get("x-portal-otp-session")
        .and_then(|v| v.to_str().ok())
}

pub async fn get_public_portal_view(
    State(state): State<AppState>,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> Result<axum::response::Response, AppError> {
    use axum::response::IntoResponse;
    let conn = state.conn()?;
    let data =
        get_public_portal(&conn, &state.config, &token, otp_session_header(&headers)).await?;
    Ok((
        StatusCode::OK,
        [(header::CACHE_CONTROL, "no-store".to_string())],
        Json(data),
    )
        .into_response())
}

pub async fn get_public_portal_logo_handler(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> Result<axum::response::Response, AppError> {
    use axum::response::IntoResponse;
    let conn = state.conn()?;
    let (bytes, mime) = get_public_portal_logo(&conn, &state.storage, &token).await?;
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "public, max-age=300"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        bytes,
    )
        .into_response())
}

pub async fn respond_public_quote(
    State(state): State<AppState>,
    Path(token): Path<String>,
    headers: HeaderMap,
    ClientIp(client_ip): ClientIp,
    Json(payload): Json<QuoteRespondPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    let ip = client_ip.map(|ip| ip.to_string());
    let res = respond_to_public_quote(
        &conn,
        &state.config,
        &state.storage,
        &token,
        payload,
        ip.as_deref(),
        otp_session_header(&headers),
    )
    .await?;
    Ok(Json(res))
}

#[derive(Deserialize)]
pub struct PortalOtpRequestPayload {
    pub email: String,
}

#[derive(Deserialize)]
pub struct PortalOtpVerifyPayload {
    pub email: String,
    pub code: String,
}

pub async fn request_public_portal_otp(
    State(state): State<AppState>,
    Path(token): Path<String>,
    Json(payload): Json<PortalOtpRequestPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    let res =
        request_portal_otp(&conn, &state.config, &state.storage, &token, &payload.email).await?;
    Ok(Json(res))
}

pub async fn verify_public_portal_otp(
    State(state): State<AppState>,
    Path(token): Path<String>,
    Json(payload): Json<PortalOtpVerifyPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    let res = verify_portal_otp(&conn, &token, &payload.email, &payload.code).await?;
    Ok(Json(res))
}

pub async fn get_public_portal_receipt_handler(
    State(state): State<AppState>,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> Result<axum::response::Response, AppError> {
    use axum::response::IntoResponse;
    let conn = state.conn()?;
    let res = get_public_portal_receipt(&conn, &token, otp_session_header(&headers)).await?;
    Ok((
        StatusCode::OK,
        [(header::CACHE_CONTROL, "no-store".to_string())],
        Json(res),
    )
        .into_response())
}

#[derive(Deserialize, Default)]
pub struct PublicPortalPdfQuery {
    pub expected_document_id: Option<i64>,
}

pub async fn get_public_portal_pdf_handler(
    State(state): State<AppState>,
    Path(token): Path<String>,
    Query(query): Query<PublicPortalPdfQuery>,
    headers: HeaderMap,
) -> Result<axum::response::Response, AppError> {
    use axum::response::IntoResponse;
    let conn = state.conn()?;
    let (bytes, filename) = get_public_portal_pdf(
        &conn,
        &state.storage,
        &token,
        otp_session_header(&headers),
        query.expected_document_id,
    )
    .await?;
    let disp = format!("attachment; filename=\"{}\"", filename.replace('"', ""));
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/pdf".to_string()),
            (header::CONTENT_DISPOSITION, disp),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
        bytes,
    )
        .into_response())
}

pub async fn pay_public_invoice(
    State(state): State<AppState>,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    let res =
        create_stripe_checkout_session(&conn, &state.config, &token, otp_session_header(&headers))
            .await?;
    Ok(Json(res))
}

pub async fn stripe_webhook(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    let sig = headers
        .get("stripe-signature")
        .and_then(|v| v.to_str().ok());
    let res = handle_stripe_webhook(&conn, &state.config, sig, &body).await?;
    Ok(Json(res))
}
