use axum::{
    Json,
    body::Body,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::Value as JsonValue;
use tokio_stream::wrappers::ReceiverStream;

use crate::audit::AuditContext;
use crate::auth::{CurrentUser, OrgContext};
use crate::db::apikeys::{self, ApiKeyPayload};
use crate::db::automation;
use crate::db::tenant;
use crate::error::AppError;
use crate::state::AppState;

#[derive(Debug, Deserialize, Default)]
pub struct ExportOrgQuery {
    #[serde(default)]
    pub include_files: bool,
}

pub async fn export_organization(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<ExportOrgQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;

    let export =
        tenant::export_org(&conn, ctx.org_id, params.include_files, Some(ctx.user_id)).await?;
    let json_bytes = serde_json::to_vec_pretty(&export).unwrap_or_default();

    let filename = format!("rook-org-{}-export.json", ctx.org_id);
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    headers.insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_str(&format!("attachment; filename=\"{}\"", filename))
            .unwrap_or_else(|_| HeaderValue::from_static("attachment; filename=\"export.json\"")),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));

    Ok((headers, json_bytes).into_response())
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize, Default)]
pub struct ExportBundleQuery {
    pub datasets: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    #[serde(default = "default_true")]
    pub include_files: bool,
}

pub async fn export_organization_bundle(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<ExportBundleQuery>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;

    let mut check_rows = conn
        .query(
            "SELECT 1 FROM orgs WHERE id = ? LIMIT 1",
            [libsql::Value::Integer(ctx.org_id)],
        )
        .await?;
    if check_rows.next().await?.is_none() {
        return Err(AppError::NotFound);
    }

    let datasets: Vec<String> = params
        .datasets
        .as_deref()
        .unwrap_or("all")
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    let (tx, rx) = tokio::sync::mpsc::channel(16);
    let bg_state = state.clone();
    let org_id = ctx.org_id;
    let user_id = ctx.user_id;
    let date_from = params.date_from.filter(|s| !s.trim().is_empty());
    let date_to = params.date_to.filter(|s| !s.trim().is_empty());
    let include_files = params.include_files;

    tokio::spawn(async move {
        if let Err(err) = tenant::stream_org_bundle_zip(
            bg_state,
            org_id,
            user_id,
            datasets,
            date_from,
            date_to,
            include_files,
            tx,
        )
        .await
        {
            tracing::error!(org_id, error = ?err, "Streaming org ZIP bundle failed");
        }
    });

    let filename = format!("rook-org-{}-bundle.zip", ctx.org_id);
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/zip"),
    );
    headers.insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_str(&format!("attachment; filename=\"{}\"", filename))
            .unwrap_or_else(|_| HeaderValue::from_static("attachment; filename=\"bundle.zip\"")),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));

    let stream = ReceiverStream::new(rx);
    Ok((headers, Body::from_stream(stream)).into_response())
}

#[derive(Debug, Deserialize, Default)]
pub struct DeleteOrgQuery {
    #[serde(default)]
    pub confirm: String,
}

pub async fn delete_organization(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Query(params): Query<DeleteOrgQuery>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner"])?;
    let actx = audit_ctx.with_org_context(&ctx, None);
    let res = tenant::request_deletion_with_audit(
        &conn,
        ctx.org_id,
        ctx.user_id,
        &params.confirm,
        30,
        Some(&actx),
    )
    .await?;
    Ok(Json(res))
}

pub async fn list_deleted_organizations(
    State(state): State<AppState>,
    user: CurrentUser,
) -> Result<Json<Vec<JsonValue>>, AppError> {
    let conn = state.conn()?;
    let res = tenant::list_pending_deletion(&conn, user.user_id, user.is_super_admin, 30).await?;
    Ok(Json(res))
}

pub async fn restore_deleted_organization(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    user: CurrentUser,
    Path(deleted_org_id): Path<i64>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    let actx = audit_ctx.with_user(user.user_id, user.session_family_id.clone());
    let res = tenant::restore_org_with_audit(
        &conn,
        user.user_id,
        user.is_super_admin,
        deleted_org_id,
        Some(&actx),
    )
    .await?;
    Ok(Json(res))
}

// ----------------------------------------------------------------------- API keys

pub async fn list_api_key_scopes(ctx: OrgContext) -> Result<Json<Vec<JsonValue>>, AppError> {
    ctx.require_role(&["owner", "admin"])?;
    Ok(Json(apikeys::scope_catalogue()))
}

pub async fn list_api_keys(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<JsonValue>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let keys = apikeys::list_api_keys(&conn, ctx.org_id).await?;
    Ok(Json(keys))
}

pub async fn create_api_key(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<ApiKeyPayload>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let key = apikeys::create_api_key(&conn, ctx.org_id, ctx.user_id, payload).await?;
    Ok(Json(key))
}

pub async fn revoke_api_key(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, key_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    apikeys::revoke_api_key(&conn, ctx.org_id, key_id, Some(ctx.user_id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

// ----------------------------------------------------------------------- Agent Tools

pub async fn agent_tools(ctx: OrgContext) -> Result<Json<JsonValue>, AppError> {
    ctx.require_role(&["owner", "admin", "member", "viewer", "cashier"])?;
    // Return standard agent tools schema
    Ok(Json(serde_json::json!({
        "tools": [
            {
                "name": "get_dashboard",
                "description": "Read dashboard totals",
                "method": "GET",
                "path": "/api/v1/organizations/{org_id}/dashboard",
                "scope": "dashboard:read"
            },
            {
                "name": "list_clients",
                "description": "List clients",
                "method": "GET",
                "path": "/api/v1/organizations/{org_id}/clients",
                "scope": "clients:read"
            },
            {
                "name": "create_client",
                "description": "Create a client",
                "method": "POST",
                "path": "/api/v1/organizations/{org_id}/clients",
                "scope": "clients:write"
            },
            {
                "name": "list_documents",
                "description": "List quotes and invoices",
                "method": "GET",
                "path": "/api/v1/organizations/{org_id}/documents",
                "scope": "documents:read"
            }
        ],
        "definitions": {}
    })))
}

// ---------------------------------------------------------------- Automation Drafts

#[derive(Debug, Deserialize, Default)]
pub struct DraftsQuery {
    pub status: Option<String>,
    pub limit: Option<usize>,
}

pub async fn list_notification_drafts(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<DraftsQuery>,
) -> Result<Json<Vec<JsonValue>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    let drafts = automation::list_drafts(
        &conn,
        ctx.org_id,
        params.status.as_deref().or(Some("pending")),
        params.limit.unwrap_or(100),
    )
    .await?;
    Ok(Json(drafts))
}

#[derive(Debug, Deserialize, Default)]
pub struct ApproveDraftPayload {
    #[serde(default)]
    pub send_email: bool,
}

pub async fn approve_notification_draft(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, draft_id)): Path<(i64, i64)>,
    body: Option<Json<ApproveDraftPayload>>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let send_email = body.is_some_and(|b| b.0.send_email);
    let existing = automation::get_draft(&conn, ctx.org_id, draft_id).await?;
    let status = existing
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if status != "pending" {
        return Err(AppError::Conflict(
            "Draft has already been decided".to_string(),
        ));
    }

    let delivery = if send_email {
        let channel = existing
            .get("channel")
            .and_then(|v| v.as_str())
            .unwrap_or("email");
        if channel != "email" {
            return Err(AppError::UnprocessableEntity(
                "Cannot send customer email for an internal notification. Approve without sending."
                    .to_string(),
            ));
        }
        let recipient = existing
            .get("current_recipient")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                existing
                    .get("recipient")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or("")
            .to_string();
        if recipient.is_empty() || !recipient.contains('@') {
            return Err(AppError::UnprocessableEntity(
                "Cannot send email: no valid recipient email is set on this reminder. Update the customer email or approve without sending."
                    .to_string(),
            ));
        }

        let entity_type = existing
            .get("entity_type")
            .and_then(|v| v.as_str())
            .unwrap_or("documents")
            .to_string();
        let mapped_entity = if entity_type == "documents" {
            "document".to_string()
        } else {
            entity_type
        };
        let entity_id = existing
            .get("entity_id")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let title = existing
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("Notification")
            .to_string();
        let text_body = existing
            .get("body")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        // Claim the pending draft before contacting the provider. A crash or
        // uncertain provider response leaves a durable lock for human review.
        let claimed = conn.execute(
            "UPDATE notification_drafts SET send_state = 'sending', send_attempted_at = datetime('now') WHERE org_id = ? AND id = ? AND status = 'pending' AND send_state IS NULL AND (kind != 'invoice_reminder' OR EXISTS (SELECT 1 FROM documents d WHERE d.org_id = notification_drafts.org_id AND d.id = notification_drafts.entity_id AND d.kind = 'invoice' AND d.archived_at IS NULL AND d.status IN ('approved', 'overdue', 'partially_paid', 'paid_retention') AND COALESCE(d.balance_due_minor, 0) > 0 AND CASE WHEN json_valid(notification_drafts.meta_json) THEN (json_extract(notification_drafts.meta_json, '$.balance_minor') = d.balance_due_minor AND json_extract(notification_drafts.meta_json, '$.currency') = COALESCE(d.currency, '') AND json_extract(notification_drafts.meta_json, '$.reference') = COALESCE(d.reference, '') AND json_extract(notification_drafts.meta_json, '$.due_date') = COALESCE(d.due_date, '')) ELSE 0 END))",
            [ctx.org_id, draft_id],
        ).await?;
        if claimed != 1 {
            return Err(AppError::Conflict("The reminder was decided, its invoice details changed, or a delivery attempt needs review. Review the invoice and use the email composer if this draft is outdated.".into()));
        }
        let result = crate::email::send_org_email(
                &conn,
                &state.config,
                &state.storage,
                crate::email::SendEmailInput {
                    org_id: ctx.org_id,
                    user_id: Some(ctx.user_id),
                    entity_type: mapped_entity,
                    entity_id,
                    draft_id: Some(draft_id),
                    recipient_email: recipient,
                    subject: title,
                    text_body,
                    html_body: None,
                    attachment_storage_key: None,
                    attachment_filename: None,
                    idempotency_key: None,
                    sender_purpose: Some(crate::email::renderer::EmailPurpose::General),
                    template_id: None,
                    template_version: None,
                    template_key: Some("notification_draft".to_string()),
                    rendered_snapshot: None,
                    attachment_refs_json: None,
                },
            ).await;
        match result {
            Ok(delivery) => Some(delivery),
            Err(_) => {
                // A provider error can occur after acceptance. Never retry blindly.
                let _ = conn.execute("UPDATE notification_drafts SET send_state = 'uncertain' WHERE org_id = ? AND id = ? AND send_state = 'sending'", [ctx.org_id, draft_id]).await;
                return Err(AppError::Conflict("Email delivery is uncertain. Check the provider and resolve this reminder before retrying.".into()));
            }
        }
    } else {
        None
    };

    let mut draft = if send_email {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        let changed = tx.execute("UPDATE notification_drafts SET send_state = 'sent' WHERE org_id = ? AND id = ? AND status = 'pending' AND send_state = 'sending'", [ctx.org_id, draft_id]).await?;
        if changed != 1 { return Err(AppError::Conflict("The reminder delivery state changed. Review it before taking another action.".into())); }
        let decided = automation::decide_draft_after_send(&tx, ctx.org_id, ctx.user_id, draft_id).await?;
        tx.commit().await?;
        decided
    } else {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        let decided = automation::decide_draft(&tx, ctx.org_id, ctx.user_id, draft_id, "approved").await?;
        tx.commit().await?;
        decided
    };
    if let Some(delivery_json) = delivery
        && let Some(obj) = draft.as_object_mut()
    {
        obj.insert("email_delivery".to_string(), delivery_json);
    }

    Ok(Json(draft))
}

#[derive(Debug, Deserialize)]
pub struct ResolveNotificationSendPayload {
    /// Owner assertion after checking provider activity: `sent` or `not_sent`.
    pub outcome: String,
}

pub async fn resolve_notification_send(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, draft_id)): Path<(i64, i64)>,
    Json(payload): Json<ResolveNotificationSendPayload>,
) -> Result<Json<JsonValue>, AppError> {
    ctx.require_manage()?;
    if !matches!(payload.outcome.as_str(), "sent" | "not_sent") {
        return Err(AppError::UnprocessableEntity("Choose whether the provider sent the email.".into()));
    }
    let conn = state.conn()?;
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    let new_state = if payload.outcome == "sent" { Some("sent") } else { None };
    let changed = tx.execute(
        "UPDATE notification_drafts SET send_state = ? WHERE org_id = ? AND id = ? AND status = 'pending' AND (send_state = 'uncertain' OR (send_state = 'sending' AND send_attempted_at <= datetime('now', '-5 minutes')))",
        [new_state.map(|value| libsql::Value::Text(value.to_string())).unwrap_or(libsql::Value::Null), libsql::Value::Integer(ctx.org_id), libsql::Value::Integer(draft_id)],
    ).await?;
    if changed != 1 {
        return Err(AppError::Conflict("The delivery is still in progress or was already resolved. Refresh the draft.".into()));
    }
    let draft = if payload.outcome == "sent" {
        automation::decide_draft_after_send(&tx, ctx.org_id, ctx.user_id, draft_id).await?
    } else {
        automation::get_draft(&tx, ctx.org_id, draft_id).await?
    };
    crate::db::emit_event(&tx, ctx.org_id, "notification.delivery_resolved", "notification_drafts", draft_id, Some(&serde_json::json!({"outcome": payload.outcome})), Some(ctx.user_id)).await?;
    tx.commit().await?;
    Ok(Json(draft))
}

pub async fn dismiss_notification_draft(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, draft_id)): Path<(i64, i64)>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    let draft = automation::decide_draft(&tx, ctx.org_id, ctx.user_id, draft_id, "dismissed").await?;
    tx.commit().await?;
    Ok(Json(draft))
}
