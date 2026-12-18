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
    db::documents::{
        currency_exponent, ensure_document_reference, find_by_id, pdf_matches_reference,
    },
    db::portal::{CreateShareLinkPayload, create_share_link},
    email::{
        self, EmailTemplatePreviewPayload, EmailTemplateUpdatePayload, SaveEmailSettingsPayload, SendEmailInput, add_document_follow_up,
        get_org_email_settings, handle_email_webhook, list_document_deliveries,
        list_document_follow_ups, list_email_templates, preview_email_template,
        restore_email_template, save_org_email_settings, send_org_email, send_test_email,
        update_email_template,
        renderer::{
            EmailBrand, EmailTemplateId, EmailTemplateOverrides, EmailTemplateVariables,
            render_email,
        },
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
    #[serde(default)]
    pub preheader: String,
    #[serde(default)]
    pub template_id: Option<String>,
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

fn clean_optional_email(value: String) -> Option<String> {
    let trimmed = value.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

fn org_currency(doc: &JsonValue) -> String {
    doc.get("currency")
        .and_then(JsonValue::as_str)
        .map(str::trim)
        .filter(|currency| !currency.is_empty())
        .unwrap_or("AED")
        .to_string()
}

fn format_minor_for_email(minor: i64, currency: &str) -> String {
    let exponent = currency_exponent(Some(currency));
    if exponent == 0 {
        return minor.to_string();
    }
    let scale = 10_i64.pow(exponent as u32);
    let abs_minor = minor.abs();
    let whole = abs_minor / scale;
    let fraction = abs_minor % scale;
    format!(
        "{}{}.{:0width$}",
        if minor < 0 { "-" } else { "" },
        whole,
        fraction,
        width = exponent as usize,
    )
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

pub async fn list_email_templates_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    Ok(Json(list_email_templates(&conn, ctx.org_id).await?))
}

pub async fn update_email_template_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    audit_ctx: AuditContext,
    Path((_org_id, template_key)): Path<(i64, String)>,
    Json(payload): Json<EmailTemplateUpdatePayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let res = update_email_template(&conn, ctx.org_id, &template_key, payload).await?;
    let ev = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "org.email_template.updated",
        AuditCategory::Organization,
        "email_templates",
        None,
    )
    .with_metadata(json!({"template_key": template_key}));
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }
    Ok(Json(res))
}

pub async fn restore_email_template_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    audit_ctx: AuditContext,
    Path((_org_id, template_key)): Path<(i64, String)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let res = restore_email_template(&conn, ctx.org_id, &template_key).await?;
    let ev = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "org.email_template.restored",
        AuditCategory::Organization,
        "email_templates",
        None,
    )
    .with_metadata(json!({"template_key": template_key}));
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }
    Ok(Json(res))
}

pub async fn preview_email_template_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, template_key)): Path<(i64, String)>,
    Json(payload): Json<EmailTemplatePreviewPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    preview_email_template(&conn, &state.config, ctx.org_id, &template_key, payload).await
        .map(Json)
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
        let app_url = state
            .config
            .validated_public_app_url()
            .map_err(AppError::UnprocessableEntity)?;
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
        let full_url = format!("{}{}", app_url, created.portal_path);
        body = format!("{}\n\nView online: {}", body, full_url);
        portal_url = Some(full_url);
    }

    let template = payload
        .template_id
        .as_deref()
        .and_then(EmailTemplateId::parse_key)
        .unwrap_or(if kind == "quote" {
            if doc
                .get("revision_number")
                .and_then(JsonValue::as_i64)
                .unwrap_or(1)
                > 1
            {
                EmailTemplateId::RevisedQuotation
            } else {
                EmailTemplateId::QuotationIssued
            }
        } else if kind == "credit_note" {
            EmailTemplateId::CreditNote
        } else {
            EmailTemplateId::InvoiceIssued
        });
    let mut org_rows = conn
        .query(
            "SELECT name, email, currency FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(ctx.org_id)],
        )
        .await?;
    let (org_name, support_email, org_currency) =
        if let Some(row) = org_rows.next().await? {
            (
                row.get::<Option<String>>(0)?
                    .unwrap_or_else(|| "SoloHQ".to_string()),
                row.get::<Option<String>>(1)?.filter(|v| !v.trim().is_empty()),
                row.get::<Option<String>>(2)?.unwrap_or_else(|| "AED".to_string()),
            )
        } else {
            ("SoloHQ".to_string(), None, org_currency(&doc))
        };
    let amount = doc
        .get("total_minor")
        .and_then(JsonValue::as_i64)
        .map(|minor| format_minor_for_email(minor, &org_currency));
    let date = doc
        .get("issue_date")
        .or_else(|| doc.get("document_date"))
        .and_then(JsonValue::as_str)
        .map(str::to_string);
    let contact_name = doc
        .get("recipient")
        .or_else(|| doc.get("client_name"))
        .and_then(JsonValue::as_str)
        .map(str::to_string);
    let rendered = render_email(
        template,
        &EmailTemplateVariables {
            contact_name,
            organization_name: Some(org_name.clone()),
            product_name: Some("SoloHQ".to_string()),
            document_type: Some(kind.replace('_', " ")),
            document_reference: Some(reference.to_string()),
            revision_number: doc.get("revision_number").and_then(JsonValue::as_i64),
            amount,
            currency: doc
                .get("currency")
                .and_then(JsonValue::as_str)
                .map(str::to_string)
                .or(Some(org_currency)),
            date,
            due_date: doc
                .get("due_date")
                .and_then(JsonValue::as_str)
                .map(str::to_string),
            reason: None,
            receipt_number: None,
            otp_code: None,
            expiry_description: None,
            message: Some(body.clone()),
            action_url: portal_url.clone(),
            action_label: Some(if kind == "invoice" {
                "View invoice".to_string()
            } else {
                "Open document".to_string()
            }),
        },
        &EmailBrand {
            organization_name: org_name.clone(),
            from_name: org_name,
            support_email,
            website_url: None,
            logo_url: None,
            brand_color: None,
        },
        Some(&EmailTemplateOverrides {
            subject: Some(payload.subject.clone()),
            preheader: clean_optional_email(payload.preheader.clone()),
            message: Some(body.clone()),
        }),
    );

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
            subject: rendered.subject,
            text_body: rendered.text_body,
            html_body: Some(rendered.html_body),
            attachment_storage_key: storage_key,
            attachment_filename: Some(format!("{}.pdf", reference)),
            idempotency_key: headers
                .get("idempotency-key")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string),
            sender_purpose: Some(if kind == "quote" {
                crate::email::renderer::EmailPurpose::Quotation
            } else {
                crate::email::renderer::EmailPurpose::Billing
            }),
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
        let app_url = state
            .config
            .validated_public_app_url()
            .map_err(AppError::UnprocessableEntity)?;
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
        let full_url = format!("{}{}", app_url, created.portal_path);
        body = format!("{}\n\nView statement online: {}", body, full_url);
        portal_url = Some(full_url);
    }

    let mut org_rows = conn
        .query(
            "SELECT name, email FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(ctx.org_id)],
        )
        .await?;
    let (org_name, support_email) =
        if let Some(row) = org_rows.next().await? {
            (
                row.get::<Option<String>>(0)?
                    .unwrap_or_else(|| "SoloHQ".to_string()),
                row.get::<Option<String>>(1)?.filter(|v| !v.trim().is_empty()),
            )
        } else {
            ("SoloHQ".to_string(), None)
        };
    let rendered = render_email(
        EmailTemplateId::CustomerStatement,
        &EmailTemplateVariables {
            contact_name: Some(client_name.clone()),
            organization_name: Some(org_name.clone()),
            product_name: Some("SoloHQ".to_string()),
            document_type: Some("Customer statement".to_string()),
            document_reference: Some(client_name.clone()),
            message: Some(body.clone()),
            action_url: portal_url.clone(),
            action_label: Some("View statement".to_string()),
            ..Default::default()
        },
        &EmailBrand {
            organization_name: org_name.clone(),
            from_name: org_name,
            support_email,
            website_url: None,
            logo_url: None,
            brand_color: None,
        },
        Some(&EmailTemplateOverrides {
            subject: Some(payload.subject.clone()),
            preheader: clean_optional_email(payload.preheader.clone()),
            message: Some(body.clone()),
        }),
    );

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
            subject: rendered.subject,
            text_body: rendered.text_body,
            html_body: Some(rendered.html_body),
            attachment_storage_key: None,
            attachment_filename: None,
            idempotency_key: headers
                .get("idempotency-key")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string),
            sender_purpose: Some(crate::email::renderer::EmailPurpose::Billing),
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
