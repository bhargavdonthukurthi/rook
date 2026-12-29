use axum::{
    Json,
    extract::{Path, Query, State},
    http::HeaderMap,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};

use crate::{
    audit::{
        AuditCategory, AuditContext, AuditEvent, AuditOutcome, persist_audit_event,
        record_audit_persist_failure,
    },
    auth::OrgContext,
    db::documents::{PRE_ISSUE_STATUSES, ensure_document_reference, find_by_id, pdf_matches_reference},
    db::portal::{CreateShareLinkPayload, email_share_link, email_share_link_or_create},
    email::{
        self, CreateEmailTemplatePayload, DuplicateEmailTemplatePayload,
        EmailTemplatePreviewPayload, EmailTemplateUpdatePayload, SaveEmailSettingsPayload,
        SendEmailInput, SetEmailTemplateDefaultPayload, UpdateEmailTemplatePayload,
        add_document_follow_up, archive_email_template_instance, create_email_template_instance,
        delete_email_template_instance, duplicate_email_template_instance, get_org_email_settings,
        handle_email_webhook, has_document_sent_email, list_document_deliveries,
        list_document_follow_ups, list_email_template_instances, list_email_template_versions,
        list_email_templates, preview_email_template, restore_archived_email_template_instance,
        restore_email_template, restore_email_template_version, save_org_email_settings,
        send_test_email, set_email_template_default, update_email_template,
        update_email_template_instance,
    },
    error::AppError,
    routes::documents::document_module,
    state::AppState,
};

#[derive(Deserialize)]
pub struct SendDocumentEmailPayload {
    pub recipient_email: String,
    #[serde(default)]
    pub cc: Vec<String>,
    #[serde(default)]
    pub bcc: Vec<String>,
    pub subject: String,
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub preheader: String,
    #[serde(default)]
    pub template_id: Option<String>,
    #[serde(default)]
    pub expected_template_version: Option<i64>,
    #[serde(default = "default_true")]
    pub include_portal_link: bool,
    #[serde(default)]
    pub attach_pdf: Option<bool>,
    #[serde(default)]
    pub allow_payment: bool,
    #[serde(default)]
    pub existing_portal_url: Option<String>,
    #[serde(default)]
    pub expected_sender_version: Option<u64>,
    #[serde(default)]
    pub expected_link_settings: Option<JsonValue>,
    #[serde(default)]
    pub planned_link: Option<String>,
    #[serde(default)]
    pub expected_document_version: Option<String>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize, Serialize)]
pub struct AddFollowUpPayload {
    #[serde(default = "default_channel")]
    pub channel: String,
    pub note: String,
    #[serde(default)]
    pub next_follow_up_at: Option<String>,
    #[serde(default)]
    pub expected_next_follow_up_at: Option<String>,
    #[serde(default)]
    pub expected_follow_up_revision: Option<i64>,
}

fn default_channel() -> String {
    "note".to_string()
}

#[derive(Debug, Deserialize)]
pub struct TestEmailPayload {
    pub recipient_email: String,
}

fn attachment_snapshot_json(
    storage_key: &Option<String>,
    filename: &Option<String>,
) -> Option<String> {
    if storage_key.is_none() && filename.is_none() {
        return None;
    }
    Some(
        json!({
            "storage_key_present": storage_key.is_some(),
            "filename": filename.clone().unwrap_or_default(),
        })
        .to_string(),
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
    if payload.document_id.is_some() && payload.statement_client_id.is_some() {
        return Err(AppError::UnprocessableEntity(
            "Choose one preview entity.".into(),
        ));
    }
    if payload.document_id.is_some() || payload.statement_client_id.is_some() {
        ctx.require_edit()?;
        let (document, entity_type, document_id) = if let Some(id) = payload.document_id {
            let document = find_by_id(&conn, ctx.org_id, id)
                .await?
                .ok_or(AppError::ResourceNotFound)?;
            let kind = document
                .get("kind")
                .and_then(JsonValue::as_str)
                .unwrap_or("invoice");
            ctx.require_module(&conn, document_module(kind)).await?;
            (document, "document", id)
        } else {
            ctx.require_module(&conn, "invoices").await?;
            let id = payload
                .statement_client_id
                .ok_or(AppError::ResourceNotFound)?;
            let client = crate::db::verify_child(&conn, ctx.org_id, "clients", id).await?;
            (email::document::statement_context(&client), "statement", id)
        };
        let kind = document
            .get("kind")
            .and_then(JsonValue::as_str)
            .unwrap_or("invoice");
        let recipient = payload
            .recipient_email
            .as_deref()
            .filter(|email| !email.trim().is_empty())
            .map(email::validate_email_address)
            .transpose()?;
        let mut link = if payload.include_portal_link {
            email_share_link(
                &conn,
                &state.config,
                ctx.org_id,
                entity_type,
                document_id,
                recipient.as_deref(),
                payload.existing_portal_url.as_deref(),
            )
            .await?
        } else {
            None
        };
        let mut planned_link = None;
        if payload.include_portal_link && link.is_none() {
            if payload
                .existing_portal_url
                .as_deref()
                .is_some_and(|url| !url.trim().is_empty())
            {
                return Err(AppError::Conflict(
                    "The supplied link is no longer active.".into(),
                ));
            }
            let (reserved, sealed) = crate::db::portal::preview_email_link_plan(
                &state.config,
                ctx.org_id,
                ctx.user_id,
                entity_type,
                document_id,
                payload.allow_payment && kind == "invoice",
            )?;
            link = Some(reserved);
            planned_link = Some(sealed);
        }
        if link.as_ref().is_some_and(|link| link.url.is_none()) {
            return Err(AppError::Conflict(
                "This share link is unavailable. Create a replacement from Share before sending."
                    .into(),
            ));
        }
        let prepared = email::document::render_document_email(
            &conn,
            &state.config,
            ctx.org_id,
            &document,
            &template_key,
            &payload,
            link.as_ref(),
        )
        .await?;
        let link_state = if !payload.include_portal_link {
            "excluded"
        } else if planned_link.is_some() {
            "planned"
        } else {
            "existing"
        };
        return Ok(Json(json!({
            "subject": prepared.rendered.subject, "preheader": prepared.rendered.preheader,
            "html_body": prepared.rendered.html_body, "text_body": prepared.rendered.text_body,
            "sender": prepared.sender, "attachments": prepared.attachments,
            "template_version": prepared.template_version, "effective_template": prepared.selection,
            "template_name": prepared.template_name, "editor_content": prepared.editor_content,
            "planned_link": planned_link,
            "link": {"state": link_state, "settings": link.as_ref().map(|link| &link.settings)},
            "document_version": document.get("updated_at"),
            "reference_assigned": document.get("reference").and_then(JsonValue::as_str).is_some_and(|reference| !reference.trim().is_empty()),
        })));
    }
    ctx.require_role(&["owner", "admin"])?;
    preview_email_template(&conn, &state.config, ctx.org_id, &template_key, payload)
        .await
        .map(Json)
}

pub async fn list_email_template_instances_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    list_email_template_instances(&conn, ctx.org_id)
        .await
        .map(Json)
}

pub async fn create_email_template_instance_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    audit_ctx: AuditContext,
    Json(payload): Json<CreateEmailTemplatePayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let res = create_email_template_instance(&conn, ctx.org_id, ctx.user_id, payload).await?;
    let ev = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "org.email_template.created",
        AuditCategory::Organization,
        "email_template_instances",
        Some(res["id"].as_i64().unwrap_or(0)),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }
    Ok(Json(res))
}

pub async fn update_email_template_instance_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    audit_ctx: AuditContext,
    Path((_org_id, template_id)): Path<(i64, i64)>,
    Json(payload): Json<UpdateEmailTemplatePayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let res = update_email_template_instance(&conn, ctx.org_id, ctx.user_id, template_id, payload)
        .await?;
    let ev = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "org.email_template.updated",
        AuditCategory::Organization,
        "email_template_instances",
        Some(template_id),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }
    Ok(Json(res))
}

pub async fn duplicate_email_template_instance_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    audit_ctx: AuditContext,
    Path((_org_id, template_id)): Path<(i64, i64)>,
    Json(payload): Json<DuplicateEmailTemplatePayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let res =
        duplicate_email_template_instance(&conn, ctx.org_id, ctx.user_id, template_id, payload)
            .await?;
    let ev = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "org.email_template.duplicated",
        AuditCategory::Organization,
        "email_template_instances",
        res["id"].as_i64(),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }
    Ok(Json(res))
}

pub async fn archive_email_template_instance_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    audit_ctx: AuditContext,
    Path((_org_id, template_id)): Path<(i64, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let res = archive_email_template_instance(&conn, ctx.org_id, ctx.user_id, template_id).await?;
    let ev = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "org.email_template.archived",
        AuditCategory::Organization,
        "email_template_instances",
        Some(template_id),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }
    Ok(Json(res))
}

pub async fn restore_archived_email_template_instance_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    audit_ctx: AuditContext,
    Path((_org_id, template_id)): Path<(i64, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let res = restore_archived_email_template_instance(&conn, ctx.org_id, ctx.user_id, template_id)
        .await?;
    let ev = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "org.email_template.restored",
        AuditCategory::Organization,
        "email_template_instances",
        Some(template_id),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }
    Ok(Json(res))
}

pub async fn delete_email_template_instance_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    audit_ctx: AuditContext,
    Path((_org_id, template_id)): Path<(i64, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let res = delete_email_template_instance(&conn, ctx.org_id, template_id).await?;
    let ev = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "org.email_template.deleted",
        AuditCategory::Organization,
        "email_template_instances",
        Some(template_id),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }
    Ok(Json(res))
}

pub async fn set_email_template_default_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    audit_ctx: AuditContext,
    Path((_org_id, template_id)): Path<(i64, i64)>,
    Json(payload): Json<SetEmailTemplateDefaultPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    if payload.template_id != template_id {
        return Err(AppError::UnprocessableEntity(
            "Template ID in the body must match the URL".to_string(),
        ));
    }
    let res = set_email_template_default(&conn, ctx.org_id, ctx.user_id, template_id).await?;
    let ev = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "org.email_template.default_set",
        AuditCategory::Organization,
        "email_template_instances",
        Some(template_id),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }
    Ok(Json(res))
}

pub async fn list_email_template_versions_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, template_id)): Path<(i64, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    list_email_template_versions(&conn, ctx.org_id, template_id)
        .await
        .map(Json)
}

pub async fn restore_email_template_version_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    audit_ctx: AuditContext,
    Path((_org_id, template_id, version_id)): Path<(i64, i64, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let res =
        restore_email_template_version(&conn, ctx.org_id, ctx.user_id, template_id, version_id)
            .await?;
    let ev = AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "org.email_template.version_restored",
        AuditCategory::Organization,
        "email_template_versions",
        Some(version_id),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }
    Ok(Json(res))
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
    let has_sent_email = has_document_sent_email(&conn, ctx.org_id, document_id).await?;
    let follow_ups = list_document_follow_ups(&conn, ctx.org_id, document_id).await?;
    let quote_responses = crate::db::portal::list_quote_responses(&conn, ctx.org_id, document_id)
        .await
        .unwrap_or_default();

    Ok(Json(json!({
        "deliveries": deliveries,
        "has_sent_email": has_sent_email,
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
    if kind == "quote"
        && doc.get("issued_at").and_then(JsonValue::as_str).is_none_or(|value| value.trim().is_empty())
    {
        return Err(AppError::Conflict("Issue the quotation before sending it to a customer.".to_string()));
    }
    if kind == "invoice" && PRE_ISSUE_STATUSES.contains(&doc.get("status").and_then(JsonValue::as_str).unwrap_or("draft")) {
        return Err(AppError::Conflict("Issue the invoice before sending it to a customer.".to_string()));
    }
    if kind == "credit_note" && doc.get("status").and_then(JsonValue::as_str) != Some("approved") {
        return Err(AppError::Conflict("Issue the credit note before sending it to a customer.".to_string()));
    }

    let recipient = email::validate_email_address(&payload.recipient_email)?;
    let copies = email::validate_email_copies(&recipient, &payload.cc, &payload.bcc)?;

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let locked_document = find_by_id(&tx, ctx.org_id, document_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if let Some(expected) = payload.expected_document_version.as_deref() {
        if locked_document
            .get("updated_at")
            .and_then(JsonValue::as_str)
            != Some(expected)
        {
            return Err(AppError::Conflict(
                "The document changed. Reopen the email before sending.".into(),
            ));
        }
    }
    ensure_document_reference(&tx, ctx.org_id, document_id, Some(ctx.user_id)).await?;
    let doc = find_by_id(&tx, ctx.org_id, document_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if doc.get("archived_at").is_some_and(|value| !value.is_null()) {
        return Err(AppError::Conflict("Restore the document before sending it to a customer.".to_string()));
    }
    let current_status = doc.get("status").and_then(JsonValue::as_str).unwrap_or("draft");
    if (kind == "quote" && (doc.get("issued_at").and_then(JsonValue::as_str).is_none_or(|value| value.trim().is_empty()) || matches!(current_status, "withdrawn" | "superseded") || doc.get("is_latest_revision").and_then(JsonValue::as_i64) == Some(0)))
        || (kind == "invoice" && (PRE_ISSUE_STATUSES.contains(&current_status) || current_status == "void"))
        || (kind == "credit_note" && current_status != "approved")
    {
        return Err(AppError::Conflict("This document is not available to send. Refresh its status and try again.".to_string()));
    }
    let issued_quote_key = if matches!(kind, "quote" | "invoice" | "credit_note") {
        doc.get("issued_pdf_storage_key").and_then(JsonValue::as_str).filter(|key| !key.trim().is_empty())
    } else {
        None
    };
    if matches!(kind, "quote" | "invoice" | "credit_note")
        && issued_quote_key.is_none()
        && doc.get("storage_key").and_then(JsonValue::as_str).is_none_or(|key| key.trim().is_empty())
    {
        return Err(AppError::Conflict("A saved PDF is required before sending this document.".to_string()));
    }
    if payload.attach_pdf.unwrap_or(true) && issued_quote_key.is_none() && doc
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
    let storage_key = if payload.attach_pdf.unwrap_or(true) {
        doc.get("issued_pdf_storage_key")
            .and_then(|v| if matches!(kind, "quote" | "invoice" | "credit_note") { v.as_str() } else { None })
            .filter(|key| !key.trim().is_empty())
            .or_else(|| doc.get("storage_key").and_then(JsonValue::as_str))
            .map(str::to_string)
    } else {
        None
    };
    if payload.attach_pdf == Some(true) && storage_key.is_none() {
        return Err(AppError::Conflict(
            "Generate the document PDF before sending it as an attachment.".into(),
        ));
    }
    let attachment_filename = storage_key.as_ref().map(|_| format!("{reference}.pdf"));

    let options = EmailTemplatePreviewPayload {
        recipient_email: Some(recipient.clone()),
        subject_template: Some(payload.subject.clone()),
        preheader_template: Some(payload.preheader.clone()),
        message_template: Some(payload.message.clone()),
        expected_template_version: payload.expected_template_version,
        ..Default::default()
    };
    // Resolve content and sender before creating or attaching a link.
    let requested_template = payload.template_id.as_deref().unwrap_or("default");
    let initial = email::document::render_document_email(
        &conn,
        &state.config,
        ctx.org_id,
        &doc,
        requested_template,
        &options,
        None,
    )
    .await?;
    let sender_version = initial.sender["config_version"]
        .as_u64()
        .unwrap_or_default();
    if payload
        .expected_sender_version
        .is_some_and(|expected| expected != sender_version)
    {
        return Err(AppError::Conflict(
            "Sender configuration changed. Reopen the email before sending.".into(),
        ));
    }
    let link = if payload.include_portal_link {
        let existing = email_share_link(
            &conn,
            &state.config,
            ctx.org_id,
            "document",
            document_id,
            Some(&recipient),
            payload.existing_portal_url.as_deref(),
        )
        .await?;
        if let Some(expected) = payload.expected_link_settings.as_ref() {
            if existing.as_ref().map(|link| &link.settings) != Some(expected) {
                return Err(AppError::Conflict(
                    "Share-link settings changed. Reopen the email before sending.".into(),
                ));
            }
        }
        Some(
            email_share_link_or_create(
                &conn,
                &state.config,
                ctx.org_id,
                ctx.user_id,
                CreateShareLinkPayload {
                    entity_type: "document".into(),
                    entity_id: document_id,
                    allow_payment: payload.allow_payment && kind == "invoice",
                    expires_in_days: Some(30),
                    ..Default::default()
                },
                &recipient,
                payload.existing_portal_url.as_deref(),
                payload.planned_link.as_deref(),
                payload.expected_link_settings.as_ref(),
            )
            .await?,
        )
    } else {
        None
    };
    if let Some(expected) = payload.expected_link_settings.as_ref() {
        if payload.include_portal_link && link.as_ref().map(|link| &link.settings) != Some(expected)
        {
            return Err(AppError::Conflict(
                "Share-link settings changed. Reopen the email before sending.".into(),
            ));
        }
    }
    let prepared = email::document::render_document_email(
        &conn,
        &state.config,
        ctx.org_id,
        &doc,
        requested_template,
        &options,
        link.as_ref(),
    )
    .await?;
    if prepared.template_id != initial.template_id
        || prepared.template_version != initial.template_version
        || prepared.sender != initial.sender
    {
        return Err(AppError::Conflict(
            "Email configuration changed. Reopen the email before sending.".into(),
        ));
    }
    let portal_url = link.as_ref().and_then(|link| link.url.clone());
    let rendered = prepared.rendered;
    let delivery = email::send_org_email_with_copies_at_settings_version(
        &conn,
        &state.config,
        &state.storage,
        SendEmailInput {
            org_id: ctx.org_id,
            user_id: Some(ctx.user_id),
            entity_type: "document".to_string(),
            entity_id: document_id,
            draft_id: None,
            recipient_email: recipient,
            subject: rendered.subject,
            text_body: rendered.text_body,
            html_body: Some(rendered.html_body),
            attachment_storage_key: storage_key.clone(),
            attachment_filename: attachment_filename.clone(),
            idempotency_key: headers
                .get("idempotency-key")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string),
            sender_purpose: Some(if kind == "quote" {
                crate::email::renderer::EmailPurpose::Quotation
            } else {
                crate::email::renderer::EmailPurpose::Billing
            }),
            template_id: prepared.template_id,
            template_version: prepared.template_version,
            template_key: Some(prepared.template_key),
            rendered_snapshot: None,
            attachment_refs_json: attachment_snapshot_json(&storage_key, &attachment_filename),
        },
        sender_version,
        copies,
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
    headers: HeaderMap,
    Json(payload): Json<AddFollowUpPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    let doc = find_by_id(&conn, ctx.org_id, document_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    let kind = doc.get("kind").and_then(|v| v.as_str()).unwrap_or("invoice");
    ctx.require_module(&conn, document_module(kind)).await?;
    ctx.require_role(&["owner", "admin", "member"])?;
    let key = super::idempotency::write_key(&headers, ctx.user_id,
        format!("/organizations/{}/documents/{document_id}/follow-ups", ctx.org_id), &payload)?;
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    if let Some(row) = super::idempotency::replay(&tx, ctx.org_id, key.as_ref()).await? {
        tx.commit().await?;
        return Ok(Json(row));
    }
    if let Some(next) = payload.next_follow_up_at.as_deref() {
        if kind != "quote" {
            return Err(AppError::UnprocessableEntity("A next follow-up date is available for quotations only.".into()));
        }
        let next = next.trim();
        if !next.is_empty() && chrono::NaiveDate::parse_from_str(next, "%Y-%m-%d").is_err() {
            return Err(AppError::UnprocessableEntity("Enter a valid next follow-up date.".into()));
        }
        let expected = payload.expected_next_follow_up_at.as_deref()
            .ok_or_else(|| AppError::UnprocessableEntity("Reload the quotation before changing its follow-up date.".into()))?;
        let expected_revision = payload.expected_follow_up_revision
            .filter(|revision| *revision >= 0)
            .ok_or_else(|| AppError::UnprocessableEntity("Reload the quotation before changing its follow-up date.".into()))?;
        let changed = tx.execute(
            "UPDATE documents SET follow_up_revision = follow_up_revision + CASE WHEN COALESCE(next_follow_up_at, '') = ? AND ? != '' THEN 1 ELSE 0 END, next_follow_up_at = NULLIF(?, ''), updated_at = datetime('now') WHERE org_id = ? AND id = ? AND kind = 'quote' AND archived_at IS NULL AND COALESCE(next_follow_up_at, '') = ? AND follow_up_revision = ?",
            [libsql::Value::Text(next.to_string()), libsql::Value::Text(next.to_string()), libsql::Value::Text(next.to_string()), libsql::Value::Integer(ctx.org_id), libsql::Value::Integer(document_id), libsql::Value::Text(expected.to_string()), libsql::Value::Integer(expected_revision)],
        ).await?;
        if changed != 1 {
            return Err(AppError::Conflict("The follow-up date changed or the quotation was archived. Reload it before recording this activity.".into()));
        }
        tx.execute(
            "UPDATE notification_drafts SET status = 'expired', decided_at = datetime('now') WHERE org_id = ? AND kind = 'quote_follow_up' AND entity_id = ? AND status = 'pending' AND send_state IS NULL",
            [ctx.org_id, document_id],
        ).await?;
    }
    let row = add_document_follow_up(&tx, ctx.org_id, Some(ctx.user_id), document_id,
        &payload.channel, &payload.note).await?;
    super::idempotency::remember(&tx, ctx.org_id, key.as_ref(), &row).await?;
    tx.commit().await?;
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

    let client = crate::db::verify_child(&conn, ctx.org_id, "clients", client_id).await?;
    let document = email::document::statement_context(&client);
    let recipient = email::validate_email_address(&payload.recipient_email)?;
    let copies = email::validate_email_copies(&recipient, &payload.cc, &payload.bcc)?;
    let options = EmailTemplatePreviewPayload {
        subject_template: Some(payload.subject.clone()),
        preheader_template: Some(payload.preheader.clone()),
        message_template: Some(payload.message.clone()),
        expected_template_version: payload.expected_template_version,
        ..Default::default()
    };
    let requested = payload.template_id.as_deref().unwrap_or("default");
    let initial = email::document::render_document_email(
        &conn,
        &state.config,
        ctx.org_id,
        &document,
        requested,
        &options,
        None,
    )
    .await?;
    let sender_version = initial.sender["config_version"]
        .as_u64()
        .unwrap_or_default();
    if payload
        .expected_sender_version
        .is_some_and(|expected| expected != sender_version)
    {
        return Err(AppError::Conflict(
            "Sender configuration changed. Reopen the email.".into(),
        ));
    }
    let link = if payload.include_portal_link {
        Some(
            email_share_link_or_create(
                &conn,
                &state.config,
                ctx.org_id,
                ctx.user_id,
                CreateShareLinkPayload {
                    entity_type: "statement".into(),
                    entity_id: client_id,
                    expires_in_days: Some(30),
                    ..Default::default()
                },
                &recipient,
                payload.existing_portal_url.as_deref(),
                payload.planned_link.as_deref(),
                payload.expected_link_settings.as_ref(),
            )
            .await?,
        )
    } else {
        None
    };
    if let Some(expected) = payload.expected_link_settings.as_ref() {
        if link.as_ref().map(|link| &link.settings) != Some(expected) {
            return Err(AppError::Conflict(
                "Share-link settings changed. Reopen the email.".into(),
            ));
        }
    }
    let prepared = email::document::render_document_email(
        &conn,
        &state.config,
        ctx.org_id,
        &document,
        requested,
        &options,
        link.as_ref(),
    )
    .await?;
    if initial.template_id != prepared.template_id
        || initial.template_version != prepared.template_version
        || initial.sender != prepared.sender
    {
        return Err(AppError::Conflict(
            "Email configuration changed. Reopen the email.".into(),
        ));
    }
    let portal_url = link.and_then(|link| link.url);
    let delivery = email::send_org_email_with_copies_at_settings_version(
        &conn,
        &state.config,
        &state.storage,
        SendEmailInput {
            org_id: ctx.org_id,
            user_id: Some(ctx.user_id),
            entity_type: "statement".into(),
            entity_id: client_id,
            draft_id: None,
            recipient_email: recipient,
            subject: prepared.rendered.subject,
            text_body: prepared.rendered.text_body,
            html_body: Some(prepared.rendered.html_body),
            attachment_storage_key: None,
            attachment_filename: None,
            idempotency_key: headers
                .get("idempotency-key")
                .and_then(|value| value.to_str().ok())
                .map(str::to_string),
            sender_purpose: Some(crate::email::renderer::EmailPurpose::Billing),
            template_id: prepared.template_id,
            template_version: prepared.template_version,
            template_key: Some(prepared.template_key),
            rendered_snapshot: None,
            attachment_refs_json: None,
        },
        sender_version,
        copies,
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
