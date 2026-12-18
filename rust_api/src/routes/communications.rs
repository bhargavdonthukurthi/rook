use axum::{
    Json,
    extract::{Path, Query, State},
    http::HeaderMap,
};
use libsql::Value as LibsqlValue;
use serde::Deserialize;
use serde_json::{Value as JsonValue, json};

use crate::{
    audit::{
        AuditCategory, AuditContext, AuditEvent, AuditOutcome, persist_audit_event,
        record_audit_persist_failure,
    },
    auth::OrgContext,
    db::documents::{ensure_document_reference, find_by_id, pdf_matches_reference},
    db::portal::{CreateShareLinkPayload, create_share_link},
    email::{
        self, SaveEmailSettingsPayload, SendEmailInput, add_document_follow_up,
        get_org_email_settings, handle_email_webhook, list_document_deliveries,
        list_document_follow_ups, save_org_email_settings, send_org_email, send_test_email,
    },
    error::AppError,
    routes::documents::document_module,
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct SendDocumentEmailPayload {
    pub recipient_email: String,
    pub subject: String,
    #[serde(default)]
    pub message: String,
    #[serde(default = "default_true")]
    pub include_portal_link: bool,
    #[serde(default)]
    pub allow_payment: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize)]
pub struct AddFollowUpPayload {
    #[serde(default = "default_channel")]
    pub channel: String,
    pub note: String,
}

fn default_channel() -> String {
    "note".to_string()
}

#[derive(Debug, Deserialize)]
pub struct TestEmailPayload {
    pub recipient_email: String,
}

pub async fn get_email_settings(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let res = get_org_email_settings(&conn, &state.config, ctx.org_id).await?;
    Ok(Json(res))
}

pub async fn update_email_settings(
    State(state): State<AppState>,
    ctx: OrgContext,
    audit_ctx: AuditContext,
    Json(payload): Json<SaveEmailSettingsPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let res =
        save_org_email_settings(&conn, &state.config, ctx.org_id, ctx.user_id, payload).await?;
    let ev = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "org.email_settings.updated",
        AuditCategory::Organization,
        "orgs",
        Some(ctx.org_id),
    )
    .with_metadata(json!({
        "mode": res["mode"],
        "has_resend_api_key": res["has_resend_api_key"],
        "has_smtp_password": res["has_smtp_password"],
    }));
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }
    Ok(Json(res))
}

pub async fn test_email_settings(
    State(state): State<AppState>,
    ctx: OrgContext,
    audit_ctx: AuditContext,
    Json(payload): Json<TestEmailPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let res = send_test_email(
        &conn,
        &state.config,
        ctx.org_id,
        ctx.user_id,
        &payload.recipient_email,
    )
    .await;
    let outcome = if res.is_ok() {
        AuditOutcome::Success
    } else {
        AuditOutcome::Failure
    };
    let ev = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "org.email_settings.tested",
        AuditCategory::Organization,
        "orgs",
        Some(ctx.org_id),
    )
    .with_outcome(outcome);
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }
    Ok(Json(res?))
}

pub async fn get_document_timeline(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, document_id)): Path<(i64, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    let doc = find_by_id(&conn, ctx.org_id, document_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    let kind = doc
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("invoice");
    ctx.require_module(&conn, document_module(kind)).await?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;

    let deliveries = list_document_deliveries(&conn, ctx.org_id, document_id).await?;
    let follow_ups = list_document_follow_ups(&conn, ctx.org_id, document_id).await?;
    let quote_responses = crate::db::portal::list_quote_responses(&conn, ctx.org_id, document_id)
        .await
        .unwrap_or_default();

    Ok(Json(json!({
        "deliveries": deliveries,
        "follow_ups": follow_ups,
        "quote_responses": quote_responses
    })))
}

pub async fn send_document_email(
    State(state): State<AppState>,
    ctx: OrgContext,
    headers: axum::http::HeaderMap,
    Path((_org_id, document_id)): Path<(i64, i64)>,
    Json(payload): Json<SendDocumentEmailPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    let doc = find_by_id(&conn, ctx.org_id, document_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    let kind = doc
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("invoice");
    ctx.require_module(&conn, document_module(kind)).await?;
    ctx.require_role(&["owner", "admin", "member"])?;

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    ensure_document_reference(&tx, ctx.org_id, document_id, Some(ctx.user_id)).await?;
    let doc = find_by_id(&tx, ctx.org_id, document_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if doc
        .get("storage_key")
        .and_then(JsonValue::as_str)
        .is_some_and(|key| !key.is_empty())
        && !pdf_matches_reference(&doc)
    {
        return Err(AppError::Conflict(
            "The document reference changed. Regenerate the PDF before emailing it".to_string(),
        ));
    }
    tx.commit().await?;
    let kind = doc
        .get("kind")
        .and_then(JsonValue::as_str)
        .unwrap_or("invoice");
    let reference = doc
        .get("reference")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("Document");
    let storage_key = doc
        .get("storage_key")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let mut body = payload.message.trim().to_string();
    if body.is_empty() {
        body = format!(
            "Please find {} {} attached/linked.",
            kind.replace('_', " "),
            reference
        );
    }

    let mut portal_url: Option<String> = None;
    if payload.include_portal_link {
        let created = create_share_link(
            &conn,
            ctx.org_id,
            ctx.user_id,
            CreateShareLinkPayload {
                entity_type: "document".to_string(),
                entity_id: document_id,
                allow_payment: payload.allow_payment && kind == "invoice",
                expires_in_days: Some(30),
                ..Default::default()
            },
        )
        .await?;
        let full_url = format!("{}{}", state.config.public_app_url(), created.portal_path);
        body = format!("{}\n\nView online: {}", body, full_url);
        portal_url = Some(full_url);
    }

    let delivery = send_org_email(
        &conn,
        &state.config,
        &state.storage,
        SendEmailInput {
            org_id: ctx.org_id,
            user_id: Some(ctx.user_id),
            entity_type: "document".to_string(),
            entity_id: document_id,
            draft_id: None,
            recipient_email: payload.recipient_email,
            subject: payload.subject,
            text_body: body,
            html_body: None,
            attachment_storage_key: storage_key,
            attachment_filename: Some(format!("{}.pdf", reference)),
            idempotency_key: headers
                .get("idempotency-key")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string),
        },
    )
    .await?;

    Ok(Json(json!({
        "delivery": delivery,
        "portal_url": portal_url
    })))
}

pub async fn add_follow_up(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, document_id)): Path<(i64, i64)>,
    Json(payload): Json<AddFollowUpPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    let doc = find_by_id(&conn, ctx.org_id, document_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    let kind = doc
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("invoice");
    ctx.require_module(&conn, document_module(kind)).await?;
    ctx.require_role(&["owner", "admin", "member"])?;

    let row = add_document_follow_up(
        &conn,
        ctx.org_id,
        Some(ctx.user_id),
        document_id,
        &payload.channel,
        &payload.note,
    )
    .await?;

    Ok(Json(row))
}

pub async fn send_client_statement_email(
    State(state): State<AppState>,
    ctx: OrgContext,
    headers: axum::http::HeaderMap,
    Path((_org_id, client_id)): Path<(i64, i64)>,
    Json(payload): Json<SendDocumentEmailPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "invoices").await?;
    ctx.require_role(&["owner", "admin", "member"])?;

    let mut c_rows = conn
        .query(
            "SELECT name FROM clients WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Integer(ctx.org_id),
                LibsqlValue::Integer(client_id),
            ],
        )
        .await?;
    let c_row = c_rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let client_name = c_row
        .get_value(0)?
        .as_text()
        .map(|s| s.to_string())
        .unwrap_or_else(|| "Client".to_string());

    let mut body = payload.message.trim().to_string();
    if body.is_empty() {
        body = format!(
            "Please review your latest Statement of Account for {}.",
            client_name
        );
    }

    let mut portal_url: Option<String> = None;
    if payload.include_portal_link {
        let created = create_share_link(
            &conn,
            ctx.org_id,
            ctx.user_id,
            CreateShareLinkPayload {
                entity_type: "statement".to_string(),
                entity_id: client_id,
                allow_payment: false,
                expires_in_days: Some(30),
                ..Default::default()
            },
        )
        .await?;
        let full_url = format!("{}{}", state.config.public_app_url(), created.portal_path);
        body = format!("{}\n\nView statement online: {}", body, full_url);
        portal_url = Some(full_url);
    }

    let delivery = email::send_org_email(
        &conn,
        &state.config,
        &state.storage,
        SendEmailInput {
            org_id: ctx.org_id,
            user_id: Some(ctx.user_id),
            entity_type: "statement".to_string(),
            entity_id: client_id,
            draft_id: None,
            recipient_email: payload.recipient_email,
            subject: payload.subject,
            text_body: body,
            html_body: None,
            attachment_storage_key: None,
            attachment_filename: None,
            idempotency_key: headers
                .get("idempotency-key")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string),
        },
    )
    .await?;

    Ok(Json(json!({
        "delivery": delivery,
        "portal_url": portal_url
    })))
}

#[derive(Debug, Deserialize)]
pub struct EmailWebhookQuery {
    pub token: Option<String>,
}

pub async fn email_webhook(
    State(state): State<AppState>,
    Path(provider): Path<String>,
    Query(query): Query<EmailWebhookQuery>,
    headers: HeaderMap,
    Json(payload): Json<JsonValue>,
) -> Result<Json<JsonValue>, AppError> {
    let header_token = headers
        .get("x-webhook-token")
        .and_then(|v| v.to_str().ok())
        .map(str::trim);
    let presented = if state.config.is_dev_or_test_env() {
        header_token.or(query.token.as_deref())
    } else {
        header_token
    };
    email::authorize_email_webhook(
        state.config.email_webhook_secret().as_deref(),
        state.config.is_dev_or_test_env(),
        presented,
    )?;
    let conn = state.conn()?;
    let updated = handle_email_webhook(&conn, &provider, &payload).await?;
    Ok(Json(json!({ "updated": updated })))
}
