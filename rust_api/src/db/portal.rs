use std::collections::BTreeMap;

use base64::{Engine as _, engine::general_purpose};
use libsql::{Connection, Value as LibsqlValue};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use rand::RngCore;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};
use sha2::{Digest, Sha256};

use subtle::ConstantTimeEq;

use crate::config::Config;
use crate::db::documents::{
    PRE_ISSUE_STATUSES, currency_exponent, ensure_document_reference, find_by_id, from_minor, get_credited_minor,
};
use crate::db::events::emit_event_full;
use crate::db::payments::get_paid_minor;
use crate::db::row::row_to_json;
use crate::email::{
    SendEmailInput,
    renderer::{EmailBrand, EmailTemplateId, EmailTemplateVariables, render_email},
    send_org_email, validate_email_address,
};
use crate::error::AppError;
use crate::storage::{ObjectStorage, detect_raster_image_mime};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortalPermissions {
    #[serde(default = "default_true")]
    pub can_accept: bool,
    #[serde(default = "default_true")]
    pub can_decline: bool,
    #[serde(default = "default_true")]
    pub can_request_changes: bool,
    #[serde(default = "default_true")]
    pub can_download_pdf: bool,
}

fn default_true() -> bool {
    true
}

impl Default for PortalPermissions {
    fn default() -> Self {
        Self {
            can_accept: true,
            can_decline: true,
            can_request_changes: true,
            can_download_pdf: true,
        }
    }
}

#[derive(Debug, Default, Deserialize)]
pub struct CreateShareLinkPayload {
    pub entity_type: String, // "document" | "statement"
    pub entity_id: i64,
    #[serde(default)]
    pub allow_payment: bool,
    pub expires_in_days: Option<i64>,
    #[serde(default)]
    pub permissions: Option<PortalPermissions>,
    #[serde(default)]
    pub require_otp: bool,
    #[serde(default)]
    pub allowed_email: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateShareLinkPayload {
    pub allow_payment: Option<bool>,
    pub expires_in_days: Option<i64>,
    pub permissions: Option<PortalPermissions>,
    pub require_otp: Option<bool>,
    pub allowed_email: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct QuoteRespondPayload {
    pub decision: String, // "accepted" | "rejected" | "declined" | "changes_requested"
    pub responder_name: String,
    #[serde(default)]
    pub responder_email: String,
    #[serde(default)]
    pub reason: String,
    /// Mandatory pinned document version being decided; prevents applying a decision to a newer revision.
    pub expected_document_id: i64,
    /// Mandatory client-supplied idempotency key persisted atomically with the response.
    pub idempotency_key: String,
}

#[derive(Debug, Serialize)]
pub struct CreatedShareLink {
    pub id: i64,
    pub entity_type: String,
    pub entity_id: i64,
    pub allow_payment: bool,
    pub expires_at: Option<String>,
    pub token: String,
    pub portal_path: String,
}

pub fn hash_share_token(token: &str) -> String {
    let digest = Sha256::digest(token.trim().as_bytes());
    let mut out = String::with_capacity(64);
    for b in digest {
        out.push_str(&format!("{:02x}", b));
    }
    out
}

pub async fn create_share_link(
    conn: &Connection,
    org_id: i64,
    user_id: i64,
    payload: CreateShareLinkPayload,
) -> Result<CreatedShareLink, AppError> {
    create_share_link_inner(conn, None, org_id, user_id, payload, true).await
}

pub async fn create_share_link_with_config(
    conn: &Connection,
    config: &Config,
    org_id: i64,
    user_id: i64,
    payload: CreateShareLinkPayload,
) -> Result<CreatedShareLink, AppError> {
    create_share_link_inner(conn, Some(config), org_id, user_id, payload, true).await
}

/// Same as `create_share_link_with_config`, but checks active-link existence and
/// `can_replace_existing` atomically inside the `IMMEDIATE` transaction so concurrent
/// requests cannot bypass replacement permissions.
pub async fn create_share_link_with_policy(
    conn: &Connection,
    config: &Config,
    org_id: i64,
    user_id: i64,
    payload: CreateShareLinkPayload,
    can_replace_existing: bool,
) -> Result<CreatedShareLink, AppError> {
    create_share_link_inner(
        conn,
        Some(config),
        org_id,
        user_id,
        payload,
        can_replace_existing,
    )
    .await
}

async fn create_share_link_inner(
    conn: &Connection,
    config: Option<&Config>,
    org_id: i64,
    user_id: i64,
    payload: CreateShareLinkPayload,
    can_replace_existing: bool,
) -> Result<CreatedShareLink, AppError> {
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let created = insert_share_link(
        &tx,
        config,
        org_id,
        user_id,
        payload,
        None,
        can_replace_existing,
    )
    .await?;
    tx.commit().await?;
    Ok(created)
}

async fn insert_share_link(
    conn: &Connection,
    config: Option<&Config>,
    org_id: i64,
    user_id: i64,
    payload: CreateShareLinkPayload,
    reserved: Option<(&str, &str)>,
    can_replace_existing: bool,
) -> Result<CreatedShareLink, AppError> {
    let et = payload.entity_type.trim();
    if et != "document" && et != "statement" {
        return Err(AppError::UnprocessableEntity(
            "entity_type must be 'document' or 'statement'".to_string(),
        ));
    }
    if payload.entity_id <= 0 {
        return Err(AppError::UnprocessableEntity(
            "Valid entity_id is required".to_string(),
        ));
    }

    let mut quote_family_id: Option<i64> = None;
    if et == "document" {
        let doc = find_by_id(conn, org_id, payload.entity_id).await?.ok_or(AppError::ResourceNotFound)?;
        if doc.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::Conflict("Restore the document before sharing it with a customer.".to_string()));
        }
        let kind = doc.get("kind").and_then(JsonValue::as_str).unwrap_or("");
        if kind == "quote" && doc.get("quote_pricing_valid").and_then(JsonValue::as_i64) != Some(1) {
            return Err(AppError::UnprocessableEntity("Review the saved quotation pricing mode before sharing.".into()));
        }
        if (kind == "quote" && doc.get("issued_at").and_then(JsonValue::as_str).is_none_or(|value| value.trim().is_empty()))
            || (kind == "invoice" && PRE_ISSUE_STATUSES.contains(&doc.get("status").and_then(JsonValue::as_str).unwrap_or("draft")))
            || (kind == "credit_note" && doc.get("status").and_then(JsonValue::as_str) != Some("approved"))
        {
            return Err(AppError::Conflict("Issue the document before sharing it with a customer.".to_string()));
        }
        ensure_document_reference(conn, org_id, payload.entity_id, Some(user_id)).await?;
        let mut q_rows = conn
            .query(
                "SELECT kind, quote_family_id FROM documents WHERE org_id = ? AND id = ? LIMIT 1",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(payload.entity_id),
                ],
            )
            .await?;
        if let Some(qr) = q_rows.next().await? {
            let kind = qr.get::<String>(0).unwrap_or_default();
            if kind == "quote" {
                quote_family_id = Some(
                    qr.get::<Option<i64>>(1)
                        .ok()
                        .flatten()
                        .filter(|&id| id > 0)
                        .unwrap_or(payload.entity_id),
                );
            }
        }
        while q_rows.next().await?.is_some() {}
    } else {
        let mut c_rows = conn
            .query(
                "SELECT id FROM clients WHERE org_id = ? AND id = ?",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(payload.entity_id),
                ],
            )
            .await?;
        if c_rows.next().await?.is_none() {
            return Err(AppError::ResourceNotFound);
        }
        while c_rows.next().await?.is_some() {}
    }

    let mut raw = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut raw);
    let token = reserved
        .map(|(token, _)| token.to_string())
        .unwrap_or_else(|| general_purpose::URL_SAFE_NO_PAD.encode(raw));
    let token_hash = hash_share_token(&token);
    let token_enc = config
        .map(|config| crate::email::seal_secret(config, &token))
        .transpose()?;

    let days = payload.expires_in_days.unwrap_or(30).clamp(1, 365);
    let expires_at = reserved
        .map(|(_, expires)| expires.to_string())
        .unwrap_or_else(|| (chrono::Utc::now() + chrono::Duration::days(days)).to_rfc3339());
    let perms = payload.permissions.unwrap_or_default();
    let perms_json = serde_json::to_string(&perms).unwrap_or_else(|_| "{}".to_string());
    let clean_allowed_email = payload
        .allowed_email
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(validate_email_address)
        .transpose()?;

    // Enforce at most 1 active portal link per document / quotation family:
    // Check active-link existence and replacement permission atomically inside this
    // IMMEDIATE transaction before revoking any prior active link.
    if et == "document" {
        let has_active = if let Some(fam_id) = quote_family_id {
            let mut rows = conn
                .query(
                    "SELECT 1 FROM document_share_links \
                     WHERE org_id = ? AND entity_type = 'document' AND revoked_at IS NULL \
                       AND (expires_at IS NULL OR datetime(expires_at) > datetime('now')) \
                       AND (entity_id = ? OR quote_family_id = ? \
                            OR entity_id IN (SELECT id FROM documents WHERE org_id = ? AND kind = 'quote' AND COALESCE(quote_family_id, id) = ?)) \
                     LIMIT 1",
                    [
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(payload.entity_id),
                        LibsqlValue::Integer(fam_id),
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(fam_id),
                    ],
                )
                .await?;
            let found = rows.next().await?.is_some();
            while rows.next().await?.is_some() {}
            found
        } else {
            let mut rows = conn
                .query(
                    "SELECT 1 FROM document_share_links \
                     WHERE org_id = ? AND entity_type = 'document' AND entity_id = ? \
                       AND revoked_at IS NULL \
                       AND (expires_at IS NULL OR datetime(expires_at) > datetime('now')) LIMIT 1",
                    [
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(payload.entity_id),
                    ],
                )
                .await?;
            let found = rows.next().await?.is_some();
            while rows.next().await?.is_some() {}
            found
        };
        if has_active && !can_replace_existing {
            return Err(AppError::Forbidden);
        }

        if let Some(fam_id) = quote_family_id {
            conn.execute(
                "UPDATE document_share_links SET revoked_at = datetime('now') \
                 WHERE org_id = ? AND entity_type = 'document' AND revoked_at IS NULL \
                   AND (entity_id = ? OR quote_family_id = ? \
                        OR entity_id IN (SELECT id FROM documents WHERE org_id = ? AND kind = 'quote' AND COALESCE(quote_family_id, id) = ?))",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(payload.entity_id),
                    LibsqlValue::Integer(fam_id),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(fam_id),
                ],
            )
            .await?;
        } else {
            conn.execute(
                "UPDATE document_share_links SET revoked_at = datetime('now') \
                 WHERE org_id = ? AND entity_type = 'document' AND entity_id = ? AND revoked_at IS NULL",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(payload.entity_id),
                ],
            )
            .await?;
        }
    }

    conn.execute(
        "INSERT INTO document_share_links \
         (org_id, token_hash, entity_type, entity_id, allow_payment, expires_at, created_by_user_id, \
          quote_family_id, portal_permissions_json, require_otp, allowed_email, token_enc) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(token_hash),
            LibsqlValue::Text(et.to_string()),
            LibsqlValue::Integer(payload.entity_id),
            LibsqlValue::Integer(if payload.allow_payment { 1 } else { 0 }),
            LibsqlValue::Text(expires_at.clone()),
            LibsqlValue::Integer(user_id),
            quote_family_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(perms_json),
            LibsqlValue::Integer(if payload.require_otp { 1 } else { 0 }),
            clean_allowed_email
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
            token_enc.map(LibsqlValue::Text).unwrap_or(LibsqlValue::Null),
        ],
    )
    .await?;

    let id = conn.last_insert_rowid();
    let _ = emit_event_full(
        conn,
        Some(org_id),
        "portal.link_created",
        Some(et),
        Some(payload.entity_id),
        Some(&json!({ "link_id": id, "allow_payment": payload.allow_payment })),
        Some(user_id),
    )
    .await;

    let created = CreatedShareLink {
        id,
        entity_type: et.to_string(),
        entity_id: payload.entity_id,
        allow_payment: payload.allow_payment,
        expires_at: Some(expires_at),
        portal_path: format!("/portal/{}", token),
        token,
    };
    Ok(created)
}

pub struct EmailShareLink {
    pub id: i64,
    pub url: Option<String>,
    pub settings: JsonValue,
}

/// Read-only lookup for an authorized email composer. Existing access settings are
/// authoritative; sending never rotates a live token or changes its permissions.
pub async fn email_share_link(
    conn: &Connection,
    config: &Config,
    org_id: i64,
    entity_type: &str,
    entity_id: i64,
    recipient: Option<&str>,
    existing_url: Option<&str>,
) -> Result<Option<EmailShareLink>, AppError> {
    let family_id = if entity_type == "document" {
        let document = find_by_id(conn, org_id, entity_id)
            .await?
            .ok_or(AppError::ResourceNotFound)?;
        if document.get("kind").and_then(JsonValue::as_str) == Some("quote") {
            document
                .get("quote_family_id")
                .and_then(JsonValue::as_i64)
                .filter(|id| *id > 0)
                .unwrap_or(entity_id)
        } else {
            -1
        }
    } else if entity_type == "statement" {
        crate::db::verify_child(conn, org_id, "clients", entity_id).await?;
        entity_id
    } else {
        return Err(AppError::UnprocessableEntity(
            "Unsupported share-link entity".into(),
        ));
    };
    let mut rows = conn.query(
        "SELECT id, token_hash, token_enc, require_otp, allowed_email, allow_payment, expires_at, portal_permissions_json \
         FROM document_share_links WHERE org_id = ? AND entity_type = ? \
         AND (entity_id = ? \
              OR (entity_type = 'document' AND quote_family_id = ?) \
              OR (entity_type = 'document' AND entity_id IN (SELECT id FROM documents WHERE org_id = ? AND kind = 'quote' AND COALESCE(quote_family_id, id) = ?))) \
         AND revoked_at IS NULL AND (expires_at IS NULL OR julianday(expires_at) > julianday('now')) ORDER BY id DESC",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(entity_type.into()),
            LibsqlValue::Integer(entity_id),
            LibsqlValue::Integer(family_id),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(family_id),
        ],
    ).await?;
    let Some(row) = rows.next().await? else {
        return Ok(None);
    };
    let id = row.get::<i64>(0)?;
    let expected_hash = row.get::<String>(1)?;
    let encrypted = row.get::<Option<String>>(2)?;
    let require_otp = match row.get::<i64>(3).ok() {
        Some(0) => false,
        Some(1) => true,
        _ => return Err(AppError::Conflict("Share-link access settings need review before sending.".into())),
    };
    let allowed_email = row.get::<Option<String>>(4)?;
    let allow_payment = row.get::<i64>(5)? != 0;
    let expires_at = row.get::<Option<String>>(6)?;
    let permissions: JsonValue = serde_json::from_str(&row.get::<String>(7)?).map_err(|_| {
        AppError::Conflict("Share-link permissions are invalid. Review the link in Share.".into())
    })?;
    if !permissions.is_object() || serde_json::from_value::<PortalPermissions>(permissions.clone()).is_err() {
        return Err(AppError::Conflict("Share-link permissions are invalid. Review the link in Share.".into()));
    }
    let mut duplicate = false;
    while rows.next().await?.is_some() {
        duplicate = true;
    }
    if duplicate {
        return Err(AppError::Conflict(
            "Multiple active links exist. Review them in Share before sending.".into(),
        ));
    }
    if require_otp && let (Some(allowed), Some(recipient)) = (allowed_email.as_deref(), recipient) {
        if !validate_email_address(allowed)?
            .eq_ignore_ascii_case(&validate_email_address(recipient)?)
        {
            return Err(AppError::UnprocessableEntity(
                "The recipient does not match the private link's allowed email.".into(),
            ));
        }
    }
    let app_url = config
        .validated_public_app_url()
        .map_err(AppError::UnprocessableEntity)?;
    let token = if let Some(url) = existing_url.filter(|url| !url.trim().is_empty()) {
        let prefix = format!("{app_url}/portal/");
        Some(
            url.trim()
                .strip_prefix(&prefix)
                .filter(|token| {
                    !token.is_empty()
                        && token.len() <= 256
                        && token.bytes().all(|byte| {
                            byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'
                        })
                })
                .ok_or_else(|| {
                    AppError::UnprocessableEntity(
                        "Use the original portal URL for this application.".into(),
                    )
                })?
                .to_string(),
        )
    } else if let Some(encrypted) = encrypted {
        Some(
            crate::email::open_secret(config, &encrypted).ok_or_else(|| {
                AppError::ServiceUnavailable(
                    "The stored share link cannot be opened with the configured encryption keys."
                        .into(),
                )
            })?,
        )
    } else {
        None
    };
    if let Some(token) = token.as_deref() {
        if !bool::from(
            hash_share_token(token)
                .as_bytes()
                .ct_eq(expected_hash.as_bytes()),
        ) {
            return Err(AppError::UnprocessableEntity(
                "The supplied URL does not match the active share link.".into(),
            ));
        }
    }
    Ok(Some(EmailShareLink {
        id,
        url: token.map(|token| format!("{app_url}/portal/{token}")),
        settings: json!({"id": id, "require_otp": require_otp, "allowed_email": allowed_email, "allow_payment": allow_payment, "expires_at": expires_at, "permissions": permissions}),
    }))
}

pub fn preview_email_link_plan(
    config: &Config,
    org_id: i64,
    user_id: i64,
    entity_type: &str,
    entity_id: i64,
    allow_payment: bool,
) -> Result<(EmailShareLink, String), AppError> {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    let token = general_purpose::URL_SAFE_NO_PAD.encode(bytes);
    let expires = (chrono::Utc::now() + chrono::Duration::days(30)).to_rfc3339();
    let plan = json!({"org_id": org_id, "user_id": user_id, "entity_type": entity_type, "entity_id": entity_id,
        "token": token, "allow_payment": allow_payment, "expires_at": expires,
        "valid_until": chrono::Utc::now().timestamp() + 900});
    let sealed = crate::email::seal_secret(config, &plan.to_string())?;
    let app_url = config
        .validated_public_app_url()
        .map_err(AppError::UnprocessableEntity)?;
    Ok((
        EmailShareLink {
            id: 0,
            url: Some(format!("{app_url}/portal/{token}")),
            settings: json!({
                "id": 0, "require_otp": false, "allowed_email": null, "allow_payment": allow_payment,
                "expires_at": expires, "permissions": PortalPermissions::default(),
            }),
        },
        sealed,
    ))
}

/// The immediate transaction serializes lookup and creation across concurrent sends.
pub async fn email_share_link_or_create(
    conn: &Connection,
    config: &Config,
    org_id: i64,
    user_id: i64,
    payload: CreateShareLinkPayload,
    recipient: &str,
    existing_url: Option<&str>,
    planned_link: Option<&str>,
    expected_settings: Option<&JsonValue>,
) -> Result<EmailShareLink, AppError> {
    let plan = planned_link
        .map(|sealed| {
            let raw = crate::email::open_secret(config, sealed).ok_or_else(|| {
                AppError::Conflict(
                    "The link preview expired or is no longer valid. Refresh it before sending."
                        .into(),
                )
            })?;
            let value: JsonValue = serde_json::from_str(&raw).map_err(|_| {
                AppError::Conflict("Invalid link preview. Refresh before sending.".into())
            })?;
            if value["org_id"].as_i64() != Some(org_id)
                || value["user_id"].as_i64() != Some(user_id)
                || value["entity_id"].as_i64() != Some(payload.entity_id)
                || value["entity_type"].as_str() != Some(payload.entity_type.as_str())
                || value["allow_payment"].as_bool() != Some(payload.allow_payment)
                || value["valid_until"].as_i64().unwrap_or(0) <= chrono::Utc::now().timestamp()
                || value["token"].as_str().is_none()
                || value["expires_at"].as_str().is_none()
            {
                return Err(AppError::Conflict(
                    "The link preview changed or expired. Refresh before sending.".into(),
                ));
            }
            Ok(value)
        })
        .transpose()?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    if let Some(link) = email_share_link(
        &tx,
        config,
        org_id,
        &payload.entity_type,
        payload.entity_id,
        Some(recipient),
        existing_url,
    )
    .await?
    {
        if expected_settings.is_some_and(|expected| expected != &link.settings) {
            return Err(AppError::Conflict(
                "Share-link settings changed. Reopen the email before sending.".into(),
            ));
        }
        if let Some(plan) = plan.as_ref() {
            let expected = format!(
                "{}/portal/{}",
                config
                    .validated_public_app_url()
                    .map_err(AppError::UnprocessableEntity)?,
                plan["token"].as_str().unwrap_or_default()
            );
            if link.url.as_deref() != Some(expected.as_str()) {
                return Err(AppError::Conflict(
                    "An active link changed after preview. Refresh before sending.".into(),
                ));
            }
        }
        let url = link.url.as_deref().ok_or_else(|| {
            AppError::Conflict(
                "This share link is unavailable. Create a replacement from Share before sending."
                    .into(),
            )
        })?;
        let prefix = format!(
            "{}/portal/",
            config
                .validated_public_app_url()
                .map_err(AppError::UnprocessableEntity)?
        );
        let token = url
            .strip_prefix(&prefix)
            .ok_or_else(|| AppError::Conflict("Invalid portal URL".into()))?;
        let encrypted = crate::email::seal_secret(config, token)?;
        tx.execute(
            "UPDATE document_share_links SET token_enc = ? WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Text(encrypted),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(link.id),
            ],
        )
        .await?;
        tx.commit().await?;
        return Ok(link);
    }
    if expected_settings.is_some() {
        return Err(AppError::Conflict(
            "The previewed share link is no longer active. Refresh before sending.".into(),
        ));
    }
    if existing_url.is_some_and(|url| !url.trim().is_empty()) {
        return Err(AppError::Conflict(
            "The supplied link is no longer active. Review sharing before sending.".into(),
        ));
    }
    let entity_type = payload.entity_type.clone();
    let entity_id = payload.entity_id;
    let reserved = plan
        .as_ref()
        .and_then(|plan| Some((plan["token"].as_str()?, plan["expires_at"].as_str()?)));
    insert_share_link(&tx, Some(config), org_id, user_id, payload, reserved, false).await?;
    let link = email_share_link(
        &tx,
        config,
        org_id,
        &entity_type,
        entity_id,
        Some(recipient),
        None,
    )
    .await?
    .ok_or(AppError::ResourceNotFound)?;
    tx.commit().await?;
    Ok(link)
}

pub async fn list_share_links(
    conn: &Connection,
    org_id: i64,
    entity_type: &str,
    entity_id: i64,
) -> Result<Vec<JsonValue>, AppError> {
    let mut quote_family_id: Option<i64> = None;
    if entity_type == "document" {
        let mut q_rows = conn
            .query(
                "SELECT quote_family_id FROM documents WHERE org_id = ? AND id = ? AND kind = 'quote' LIMIT 1",
                [LibsqlValue::Integer(org_id), LibsqlValue::Integer(entity_id)],
            )
            .await?;
        if let Some(qr) = q_rows.next().await? {
            quote_family_id = Some(
                qr.get::<Option<i64>>(0)
                    .ok()
                    .flatten()
                    .filter(|&id| id > 0)
                    .unwrap_or(entity_id),
            );
        }
        while q_rows.next().await?.is_some() {}
    }
    let mut rows = if let Some(fam_id) = quote_family_id {
        conn.query(
            "SELECT id, org_id, entity_type, entity_id, allow_payment, expires_at, revoked_at, last_viewed_at, created_at, \
             quote_family_id, portal_permissions_json, CAST(portal_permissions_json AS TEXT) AS portal_permissions_raw, \
             require_otp, allowed_email, CASE WHEN typeof(require_otp) = 'integer' AND require_otp IN (0, 1) THEN 1 ELSE 0 END AS otp_settings_valid \
             FROM document_share_links \
             WHERE org_id = ? AND entity_type = ? \
               AND (entity_id = ? OR quote_family_id = ? \
                    OR entity_id IN (SELECT id FROM documents WHERE org_id = ? AND kind = 'quote' AND COALESCE(quote_family_id, id) = ?)) \
             ORDER BY id DESC LIMIT 50",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(entity_type.to_string()),
                LibsqlValue::Integer(entity_id),
                LibsqlValue::Integer(fam_id),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(fam_id),
            ],
        )
        .await?
    } else {
        conn.query(
            "SELECT id, org_id, entity_type, entity_id, allow_payment, expires_at, revoked_at, last_viewed_at, created_at, \
             quote_family_id, portal_permissions_json, CAST(portal_permissions_json AS TEXT) AS portal_permissions_raw, \
             require_otp, allowed_email, CASE WHEN typeof(require_otp) = 'integer' AND require_otp IN (0, 1) THEN 1 ELSE 0 END AS otp_settings_valid \
             FROM document_share_links WHERE org_id = ? AND entity_type = ? AND entity_id = ? ORDER BY id DESC LIMIT 50",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(entity_type.to_string()),
                LibsqlValue::Integer(entity_id),
            ],
        )
        .await?
    };
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }

    // Attach authoritative published-version context for quotation share links so
    // SharePortalDialog explains what customers currently see, any newer unpublished
    // draft/pending_approval revision, and why the portal is unavailable when blocked.
    if entity_type == "document" {
        let mut fam_id = quote_family_id;
        let mut is_quote = fam_id.is_some();
        if !is_quote {
            let mut k_rows = conn
                .query(
                    "SELECT kind, quote_family_id FROM documents WHERE org_id = ? AND id = ? LIMIT 1",
                    [LibsqlValue::Integer(org_id), LibsqlValue::Integer(entity_id)],
                )
                .await?;
            if let Some(kr) = k_rows.next().await? {
                if kr.get::<String>(0).ok().as_deref() == Some("quote") {
                    is_quote = true;
                    fam_id = kr
                        .get::<Option<i64>>(1)
                        .ok()
                        .flatten()
                        .filter(|&id| id > 0)
                        .or(Some(entity_id));
                }
            }
            while k_rows.next().await?.is_some() {}
        }
        if is_quote && let Some(family_id) = fam_id {
            let ctx = build_quote_published_context(conn, org_id, family_id).await?;
            for item in &mut out {
                if let Some(obj) = item.as_object_mut() {
                    obj.insert("published_context".to_string(), ctx.clone());
                }
            }
        }
    }

    Ok(out)
}

async fn build_quote_published_context(
    conn: &Connection,
    org_id: i64,
    fam_id: i64,
) -> Result<JsonValue, AppError> {
    let mut rows = conn
        .query(
            "SELECT id, reference, revision_number, status, archived_at \
             FROM documents \
             WHERE org_id = ? AND COALESCE(quote_family_id, id) = ? AND kind = 'quote' \
             ORDER BY revision_number DESC, id DESC",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(fam_id)],
        )
        .await?;
    let mut all = Vec::new();
    while let Some(r) = rows.next().await? {
        let id = r.get::<i64>(0).unwrap_or(0);
        let reference = r.get::<String>(1).unwrap_or_default();
        let revision_number = r.get::<i64>(2).unwrap_or(1).max(1);
        let status = r.get::<String>(3).unwrap_or_default();
        let archived = r
            .get_value(4)
            .ok()
            .and_then(|v| v.as_text().map(|s| !s.trim().is_empty()))
            .unwrap_or(false);
        all.push((id, reference, revision_number, status, archived));
    }

    let resolved = resolve_customer_visible_quote(conn, org_id, fam_id).await;
    let published = match &resolved {
        Ok(pub_id) => all.iter().find(|row| row.0 == *pub_id),
        Err(_) => None,
    };
    let pub_rev_num = published.map(|p| p.2).unwrap_or(0);
    let newer = all
        .iter()
        .find(|row| row.2 > pub_rev_num && matches!(row.3.as_str(), "draft" | "pending_approval"));
    let latest = all.first();

    let unavailable_reason = if published.is_some() {
        None
    } else if let Some((_, _, _, st, arch)) = latest {
        if *arch {
            Some("archived".to_string())
        } else if st == "withdrawn" {
            Some("withdrawn".to_string())
        } else if st == "superseded" {
            Some("superseded".to_string())
        } else if st == "pending_approval" {
            Some("pending_approval".to_string())
        } else {
            Some("not_issued".to_string())
        }
    } else {
        Some("not_issued".to_string())
    };

    Ok(json!({
        "available": published.is_some(),
        "published_document_id": published.map(|p| p.0),
        "published_reference": published.map(|p| p.1.clone()),
        "published_revision_number": published.map(|p| p.2),
        "published_status": published.map(|p| p.3.clone()),
        "has_newer_draft": newer.is_some_and(|n| n.3 == "draft"),
        "has_newer_pending_approval": newer.is_some_and(|n| n.3 == "pending_approval"),
        "newer_revision_number": newer.map(|n| n.2),
        "unavailable_reason": unavailable_reason,
    }))
}

pub async fn list_all_org_share_links(
    conn: &Connection,
    org_id: i64,
) -> Result<Vec<JsonValue>, AppError> {
    let mut rows = conn
        .query(
            r#"SELECT l.id, l.org_id, l.entity_type, l.entity_id, l.allow_payment,
                      l.expires_at, l.revoked_at, l.last_viewed_at, l.created_at,
                      CASE
                          WHEN l.entity_type = 'document' THEN COALESCE((SELECT d.reference FROM documents d WHERE d.org_id = l.org_id AND d.id = l.entity_id), '')
                          ELSE COALESCE((SELECT c.name FROM clients c WHERE c.org_id = l.org_id AND c.id = l.entity_id), '')
                      END AS entity_label
               FROM document_share_links l
               WHERE l.org_id = ?
               ORDER BY l.id DESC
               LIMIT 200"#,
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

pub async fn list_quote_responses(
    conn: &Connection,
    org_id: i64,
    document_id: i64,
) -> Result<Vec<JsonValue>, AppError> {
    let mut rows = conn
        .query(
            "SELECT id, decision, responder_name, responder_email, reason, responded_at \
             FROM quote_responses WHERE org_id = ? AND document_id = ? ORDER BY id DESC LIMIT 20",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(document_id),
            ],
        )
        .await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

#[derive(Debug, Serialize)]
pub struct RetrievedShareLinkUrl {
    pub id: i64,
    pub recoverable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub portal_url: Option<String>,
}

/// Retrieves an active portal link URL using its encrypted token (`token_enc`).
/// Distinguishes missing legacy tokens (`token_enc IS NULL`) from decryption failures
/// (returns an operational error — never mislabels corruption/key mismatch as legacy).
pub async fn retrieve_share_link_url(
    conn: &Connection,
    config: &Config,
    org_id: i64,
    link_id: i64,
) -> Result<(String, i64, RetrievedShareLinkUrl), AppError> {
    let mut rows = conn
        .query(
            "SELECT entity_type, entity_id, token_enc, revoked_at, \
                    (expires_at IS NULL OR julianday(expires_at) > julianday('now')) AS expiry_active \
             FROM document_share_links WHERE org_id = ? AND id = ? LIMIT 1",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(link_id)],
        )
        .await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let entity_type: String = row.get(0)?;
    let entity_id: i64 = row.get(1)?;
    let token_enc: Option<String> = row.get(2).ok().flatten();
    let revoked_at: Option<String> = row.get(3).ok().flatten();
    let expiry_active = row.get::<i64>(4).unwrap_or(0) == 1;
    while rows.next().await?.is_some() {}

    if revoked_at.is_some_and(|s| !s.trim().is_empty()) {
        return Err(AppError::Conflict(
            "This portal link has been revoked.".to_string(),
        ));
    }
    if !expiry_active {
        return Err(AppError::Conflict(
            "This portal link has expired or its expiry needs review.".to_string(),
        ));
    }

    let Some(enc) = token_enc.filter(|s| !s.trim().is_empty()) else {
        return Ok((
            entity_type,
            entity_id,
            RetrievedShareLinkUrl {
                id: link_id,
                recoverable: false,
                reason: Some("legacy_unencrypted".to_string()),
                portal_url: None,
            },
        ));
    };

    // Decryption failure is an operational error — never mislabel as legacy or trigger replacement.
    let token = crate::email::open_secret(config, &enc).ok_or_else(|| {
        AppError::ServiceUnavailable(
            "Portal link could not be decrypted. Check encryption key configuration.".to_string(),
        )
    })?;
    let app_url = config
        .validated_public_app_url()
        .map_err(AppError::UnprocessableEntity)?;
    Ok((
        entity_type,
        entity_id,
        RetrievedShareLinkUrl {
            id: link_id,
            recoverable: true,
            reason: None,
            portal_url: Some(format!("{}/portal/{}", app_url, token)),
        },
    ))
}

/// Centralized server-authoritative customer-visible quotation version selector.
/// 1. Checks the latest revision for terminal blocking states (`archived_at`, `withdrawn`,
///    `superseded`) BEFORE filtering candidates — even when `issued_at IS NULL`.
/// 2. Skips unpublished working revisions (`draft`, `pending_approval`, or unissued rows
///    without prior customer-response evidence) so previously published versions stay live.
/// 3. Never resurrects an older revision behind a blocked published version.
async fn resolve_customer_visible_quote(
    conn: &Connection,
    org_id: i64,
    fam_id: i64,
) -> Result<i64, AppError> {
    let mut q_rows = conn
        .query(
            "SELECT d.id, d.status, d.archived_at, d.issued_at, \
                    EXISTS(SELECT 1 FROM quote_responses qr WHERE qr.org_id = d.org_id AND qr.document_id = d.id) AS has_response \
             FROM documents d \
             WHERE d.org_id = ? AND COALESCE(d.quote_family_id, d.id) = ? AND d.kind = 'quote' \
             ORDER BY d.revision_number DESC, d.id DESC",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(fam_id)],
        )
        .await?;

    let mut candidates = Vec::new();
    while let Some(qr) = q_rows.next().await? {
        let rev_id = qr.get::<i64>(0).unwrap_or(0);
        let rev_status = qr.get::<String>(1).unwrap_or_default();
        let rev_archived = qr
            .get_value(2)
            .ok()
            .and_then(|v| v.as_text().map(|s| !s.trim().is_empty()))
            .unwrap_or(false);
        let has_issued_at = qr
            .get_value(3)
            .ok()
            .and_then(|v| v.as_text().map(|s| !s.trim().is_empty()))
            .unwrap_or(false);
        let has_response = qr.get::<i64>(4).unwrap_or(0) != 0;
        candidates.push((
            rev_id,
            rev_status,
            rev_archived,
            has_issued_at,
            has_response,
        ));
    }

    let Some(latest) = candidates.first() else {
        return Err(AppError::CustomNotFound(
            "This quotation has not been issued yet.".to_string(),
        ));
    };

    // Terminal blocking states on the latest revision block portal access before filtering candidates.
    if latest.2 || matches!(latest.1.as_str(), "withdrawn" | "superseded") {
        return Err(AppError::CustomNotFound(
            "This quotation is no longer available.".to_string(),
        ));
    }

    for (rev_id, rev_status, rev_archived, has_issued_at, has_response) in candidates {
        // Unpublished working revisions never become customer-visible.
        if matches!(rev_status.as_str(), "draft" | "pending_approval") {
            continue;
        }
        // Only treat a row as published if it was authoritatively issued or already received a customer response.
        if !has_issued_at && !has_response {
            continue;
        }
        // Do not resurrect older versions behind a blocked published revision.
        if rev_archived || matches!(rev_status.as_str(), "withdrawn" | "superseded") {
            return Err(AppError::CustomNotFound(
                "This quotation is no longer available.".to_string(),
            ));
        }
        return Ok(rev_id);
    }

    Err(AppError::CustomNotFound(
        "This quotation has not been issued yet.".to_string(),
    ))
}

/// Selectively sanitizes `meta_json` for unauthenticated public portal responses.
/// Preserves document rendering/layout keys and public `{ label, value }` custom fields only.
fn sanitize_public_meta_json(meta: &JsonValue) -> JsonValue {
    let Some(obj) = meta.as_object() else {
        return json!({});
    };
    const ALLOWED_KEYS: &[&str] = &[
        "document_title",
        "po_number",
        "quote_pricing_mode",
        "show_subtotal",
        "show_total",
        "hidden_columns",
        "salutation",
        "subject",
        "bank_details",
        "tax_id",
        "client_display_name",
        "terms",
        "print_custom_fields",
    ];
    let mut out = serde_json::Map::new();
    for &key in ALLOWED_KEYS {
        if let Some(val) = obj.get(key) {
            out.insert(key.to_string(), val.clone());
        }
    }
    // Publish only the label and authoritative amount, never arbitrary metadata
    // supplied alongside an adjustment. Keep malformed shapes visibly invalid.
    if let Some(adjustments) = obj.get("post_tax_adjustments").filter(|value| !value.is_null()) {
        let public = match adjustments.as_array() {
            Some(entries) => JsonValue::Array(entries.iter().map(|entry| {
                match (entry.get("label").and_then(JsonValue::as_str), entry.get("amount_minor").and_then(JsonValue::as_i64)) {
                    (Some(label), Some(amount)) if !label.trim().is_empty() => json!({"label": label, "amount_minor": amount}),
                    _ => JsonValue::Null,
                }
            }).collect()),
            None => JsonValue::Bool(false),
        };
        out.insert("post_tax_adjustments".to_string(), public);
    }
    let sanitize_table = |val: &JsonValue| -> Option<JsonValue> {
        let m = val.as_object()?;
        const TABLE_KEYS: &[&str] = &[
            "isCustomTable",
            "columns",
            "headers",
            "rows",
            "merges",
            "amountColumnIndex",
            "quantityColumnIndex",
            "rateColumnIndex",
            "columnWidths",
            "rowHeights",
            "showSubtotal",
            "showTotal",
            "boxedTotal",
            "fontSize",
            "cellPadding",
            "centerMergedCells",
            "hideHeaders",
            "title",
        ];
        let mut clean = serde_json::Map::new();
        for &tk in TABLE_KEYS {
            if let Some(tv) = m.get(tk) {
                clean.insert(tk.to_string(), tv.clone());
            }
        }
        if clean.is_empty() {
            None
        } else {
            Some(JsonValue::Object(clean))
        }
    };
    if let Some(table) = obj.get("custom_table").and_then(sanitize_table) {
        out.insert("custom_table".to_string(), table);
    }
    if let Some(arr) = obj.get("additional_tables").and_then(|v| v.as_array()) {
        let cleaned: Vec<JsonValue> = arr.iter().filter_map(sanitize_table).collect();
        if !cleaned.is_empty() {
            out.insert("additional_tables".to_string(), JsonValue::Array(cleaned));
        }
    }
    if let Some(cf) = obj.get("custom_fields") {
        // Selectively keep only explicitly public `{ label, value }` string pairs.
        // Skip entries marked private/internal or with leading underscore labels.
        if let Some(arr) = cf.as_array() {
            let public_pairs: Vec<JsonValue> = arr
                .iter()
                .filter_map(|item| {
                    let m = item.as_object()?;
                    if m.get("private").and_then(|v| v.as_bool()) == Some(true)
                        || m.get("internal").and_then(|v| v.as_bool()) == Some(true)
                    {
                        return None;
                    }
                    let label = m.get("label")?.as_str()?.trim();
                    let value = m.get("value")?.as_str()?.trim();
                    if label.is_empty() || label.starts_with('_') || value.is_empty() {
                        return None;
                    }
                    Some(json!({ "label": label, "value": value }))
                })
                .collect();
            if !public_pairs.is_empty() {
                out.insert("custom_fields".to_string(), JsonValue::Array(public_pairs));
            }
        }
    }
    JsonValue::Object(out)
}

pub async fn revoke_share_link(
    conn: &Connection,
    org_id: i64,
    user_id: i64,
    link_id: i64,
) -> Result<(), AppError> {
    let changed = conn
        .execute(
            "UPDATE document_share_links SET revoked_at = datetime('now') WHERE org_id = ? AND id = ? AND revoked_at IS NULL",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(link_id)],
        )
        .await?;
    if changed == 0 {
        return Err(AppError::ResourceNotFound);
    }
    let _ = emit_event_full(
        conn,
        Some(org_id),
        "portal.link_revoked",
        Some("document_share_links"),
        Some(link_id),
        None,
        Some(user_id),
    )
    .await;
    Ok(())
}

pub async fn update_share_link_settings(
    conn: &Connection,
    org_id: i64,
    user_id: i64,
    link_id: i64,
    payload: UpdateShareLinkPayload,
) -> Result<JsonValue, AppError> {
    let mut rows = conn
        .query(
            "SELECT id, allow_payment, expires_at, portal_permissions_json, require_otp, allowed_email \
             FROM document_share_links WHERE org_id = ? AND id = ? AND revoked_at IS NULL LIMIT 1",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(link_id)],
        )
        .await?;
    let r = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let mut allow_payment = r.get::<i64>(1).unwrap_or(0) != 0;
    let mut expires_at = r.get::<Option<String>>(2).ok().flatten();
    let mut perms_json = r
        .get::<Option<String>>(3)
        .ok()
        .flatten()
        .unwrap_or_else(|| "{}".to_string());
    let mut require_otp = match r.get::<i64>(4).ok() {
        Some(0) => false,
        Some(1) => true,
        _ => payload.require_otp.ok_or_else(|| AppError::Conflict(
            "Review the link's verification setting before saving.".into(),
        ))?,
    };
    let mut allowed_email = r.get::<Option<String>>(5).ok().flatten();
    while rows.next().await?.is_some() {}

    if let Some(ap) = payload.allow_payment {
        allow_payment = ap;
    }
    if let Some(days) = payload.expires_in_days {
        let clamped = days.clamp(1, 365);
        expires_at = Some((chrono::Utc::now() + chrono::Duration::days(clamped)).to_rfc3339());
    }
    if let Some(perms) = payload.permissions {
        perms_json = serde_json::to_string(&perms).unwrap_or_else(|_| "{}".to_string());
    }
    if let Some(req_otp) = payload.require_otp {
        require_otp = req_otp;
    }
    let allowed_email_changed = payload.allowed_email.is_some();
    let require_otp_enabled = payload.require_otp == Some(true);
    if let Some(ae) = payload.allowed_email {
        let trimmed = ae.trim();
        allowed_email = if trimmed.is_empty() {
            None
        } else {
            Some(validate_email_address(trimmed)?)
        };
    }

    conn.execute(
        "UPDATE document_share_links \
         SET allow_payment = ?, expires_at = ?, portal_permissions_json = ?, require_otp = ?, allowed_email = ? \
         WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(if allow_payment { 1 } else { 0 }),
            expires_at.map(LibsqlValue::Text).unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(perms_json),
            LibsqlValue::Integer(if require_otp { 1 } else { 0 }),
            allowed_email.map(LibsqlValue::Text).unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(link_id),
        ],
    )
    .await?;

    if allowed_email_changed || require_otp_enabled {
        conn.execute(
            "UPDATE portal_otp_challenges SET session_token_hash = NULL, expires_at = datetime('now') WHERE share_link_id = ?",
            [LibsqlValue::Integer(link_id)],
        )
        .await?;
    }

    let _ = emit_event_full(
        conn,
        Some(org_id),
        "portal.link_updated",
        Some("document_share_links"),
        Some(link_id),
        Some(&json!({ "require_otp": require_otp, "allow_payment": allow_payment })),
        Some(user_id),
    )
    .await;

    let mut out_rows = conn
        .query(
            "SELECT id, org_id, entity_type, entity_id, allow_payment, expires_at, revoked_at, last_viewed_at, created_at, \
             quote_family_id, portal_permissions_json, require_otp, allowed_email \
             FROM document_share_links WHERE org_id = ? AND id = ? LIMIT 1",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(link_id)],
        )
        .await?;
    let out_row = out_rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let result = row_to_json(&out_row)?;
    while out_rows.next().await?.is_some() {}
    Ok(result)
}

struct ShareTarget {
    link_id: i64,
    org_id: i64,
    entity_type: String,
    entity_id: i64,
    quote_family_id: Option<i64>,
    allow_payment: bool,
    expires_at: Option<String>,
    permissions: PortalPermissions,
    require_otp: bool,
    allowed_email: Option<String>,
}

async fn resolve_active_link(conn: &Connection, raw_token: &str) -> Result<ShareTarget, AppError> {
    let token = raw_token.trim();
    if token.len() < 16 {
        return Err(AppError::CustomNotFound(
            "Share link is invalid or expired".to_string(),
        ));
    }
    let token_hash = hash_share_token(token);
    let mut rows = conn
        .query(
            "SELECT l.id, l.org_id, l.entity_type, l.entity_id, l.allow_payment, l.expires_at, l.revoked_at, \
                    l.quote_family_id, l.portal_permissions_json, l.require_otp, l.allowed_email \
             FROM document_share_links l \
             JOIN orgs o ON o.id = l.org_id AND o.status = 'active' \
             WHERE l.token_hash = ?
               AND (l.expires_at IS NULL OR julianday(l.expires_at) > julianday('now')) LIMIT 1",
            [LibsqlValue::Text(token_hash)],
        )
        .await?;
    let r = rows
        .next()
        .await?
        .ok_or_else(|| AppError::CustomNotFound("Share link is invalid or expired".to_string()))?;

    let revoked = r.get_value(6)?.as_text().is_some_and(|s| !s.is_empty());
    if revoked {
        return Err(AppError::CustomNotFound(
            "Share link has been revoked".to_string(),
        ));
    }
    if let Some(exp) = r.get_value(5)?.as_text()
        && let Ok(dt) = chrono::DateTime::parse_from_rfc3339(exp)
        && dt < chrono::Utc::now()
    {
        return Err(AppError::CustomNotFound(
            "Share link has expired".to_string(),
        ));
    }

    let org_id = r.get_value(1)?.as_integer().copied().unwrap_or(0);
    let entity_type = r
        .get_value(2)?
        .as_text()
        .map(|s| s.to_string())
        .unwrap_or_default();
    let mut entity_id = r.get_value(3)?.as_integer().copied().unwrap_or(0);
    let quote_family_id = r.get_value(7)?.as_integer().copied().filter(|&id| id > 0);
    // Corrupt security settings must not silently become permissive defaults.
    // Missing keys in a valid object still follow PortalPermissions defaults.
    let perms_raw = r.get_value(8)?.as_text().map(str::to_string)
        .ok_or_else(|| AppError::CustomNotFound("Share link is unavailable".into()))?;
    let permissions_value: JsonValue = serde_json::from_str(&perms_raw)
        .map_err(|_| AppError::CustomNotFound("Share link is unavailable".into()))?;
    if !permissions_value.is_object() {
        return Err(AppError::CustomNotFound("Share link is unavailable".into()));
    }
    let permissions: PortalPermissions = serde_json::from_value(permissions_value)
        .map_err(|_| AppError::CustomNotFound("Share link is unavailable".into()))?;
    let require_otp = match r.get_value(9)?.as_integer().copied() {
        Some(0) => false,
        Some(1) => true,
        _ => return Err(AppError::CustomNotFound("Share link is unavailable".into())),
    };
    let allowed_email = r
        .get_value(10)?
        .as_text()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let link_id = r.get_value(0)?.as_integer().copied().unwrap_or(0);
    let allow_payment = r.get_value(4)?.as_integer().copied().unwrap_or(0) != 0;
    let expires_at = r
        .get_value(5)?
        .as_text()
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty());
    drop(r);
    while rows.next().await?.is_some() {}

    // Persistent quotation portal link: centralized customer-visible version resolution.
    let mut resolved_family_id = quote_family_id;
    if entity_type == "document" && resolved_family_id.is_none() {
        let mut q_rows = conn
            .query(
                "SELECT kind, quote_family_id FROM documents WHERE org_id = ? AND id = ? LIMIT 1",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(entity_id),
                ],
            )
            .await?;
        if let Some(qr) = q_rows.next().await?
            && qr.get::<String>(0).ok().as_deref() == Some("quote")
        {
            resolved_family_id = Some(
                qr.get::<Option<i64>>(1)
                    .ok()
                    .flatten()
                    .filter(|&id| id > 0)
                    .unwrap_or(entity_id),
            );
        }
        while q_rows.next().await?.is_some() {}
    }
    if entity_type == "document"
        && let Some(fam_id) = resolved_family_id
    {
        entity_id = resolve_customer_visible_quote(conn, org_id, fam_id).await?;
    }

    Ok(ShareTarget {
        link_id,
        org_id,
        entity_type,
        entity_id,
        quote_family_id: resolved_family_id,
        allow_payment,
        expires_at,
        permissions,
        require_otp,
        allowed_email,
    })
}

async fn verified_portal_otp_email(
    conn: &Connection,
    link_id: i64,
    otp_session_token: Option<&str>,
) -> Result<Option<String>, AppError> {
    let Some(raw) = otp_session_token.map(str::trim).filter(|s| s.len() >= 16) else {
        return Ok(None);
    };
    let hash = hash_share_token(raw);
    let mut rows = conn
        .query(
            "SELECT c.expires_at, c.email FROM portal_otp_challenges c \
             JOIN document_share_links l ON l.id = c.share_link_id \
             WHERE c.share_link_id = ? AND c.session_token_hash = ? AND c.verified_at IS NOT NULL \
               AND l.revoked_at IS NULL AND (l.expires_at IS NULL OR julianday(l.expires_at) > julianday('now')) \
               AND (l.allowed_email IS NULL OR LOWER(TRIM(l.allowed_email)) = LOWER(TRIM(c.email))) \
             ORDER BY c.id DESC LIMIT 1",
            [LibsqlValue::Integer(link_id), LibsqlValue::Text(hash)],
        )
        .await?;
    let Some(r) = rows.next().await? else {
        return Ok(None);
    };
    let email = r.get::<String>(1).unwrap_or_default();
    let expiry_valid = r.get::<String>(0).ok()
        .and_then(|expiry| chrono::DateTime::parse_from_rfc3339(&expiry).ok())
        .is_some_and(|expiry| expiry > chrono::Utc::now());
    if !expiry_valid || validate_email_address(&email).is_err() {
        return Ok(None);
    }
    Ok(Some(email))
}

async fn is_portal_otp_verified(
    conn: &Connection,
    link_id: i64,
    otp_session_token: Option<&str>,
) -> Result<bool, AppError> {
    Ok(verified_portal_otp_email(conn, link_id, otp_session_token)
        .await?
        .is_some())
}

async fn public_org_profile(
    conn: &Connection,
    org_id: i64,
    raw_token: &str,
) -> Result<JsonValue, AppError> {
    let mut rows = conn
        .query(
            "SELECT name, name_arabic, logo_url, brand_color, tax_id, registration_number, address, phone, email, website, bank_details, currency \
             FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let r = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let mut obj = match row_to_json(&r)? {
        JsonValue::Object(map) => map,
        other => return Ok(other),
    };
    let has_logo = obj
        .remove("logo_url")
        .and_then(|v| v.as_str().map(|s| !s.trim().is_empty()))
        .unwrap_or(false);
    obj.insert("has_logo".to_string(), JsonValue::Bool(has_logo));
    let portal_logo_path = if has_logo {
        let encoded_token = utf8_percent_encode(raw_token.trim(), NON_ALPHANUMERIC).to_string();
        JsonValue::String(format!("/api/v1/public/portal/{}/logo", encoded_token))
    } else {
        JsonValue::Null
    };
    obj.insert("portal_logo_path".to_string(), portal_logo_path);
    Ok(JsonValue::Object(obj))
}

#[derive(Default)]
struct CurrencyBucket {
    invoiced_minor: i64,
    credited_minor: i64,
    paid_minor: i64,
    retention_held_minor: i64,
    balance_due_minor: i64,
    open_count: i64,
    overdue_count: i64,
}

fn accumulate_statement_currency_totals(
    buckets: &mut BTreeMap<String, CurrencyBucket>,
    doc: &JsonValue,
    today: &str,
) -> Result<(), AppError> {
    let unavailable = || AppError::UnprocessableEntity(
        "This statement is unavailable. Please contact the sender.".into(),
    );
    let kind = doc.get("kind").and_then(JsonValue::as_str).unwrap_or("");
    if kind != "invoice" && kind != "credit_note" { return Ok(()); }
    let currency = doc.get("currency").and_then(JsonValue::as_str)
        .and_then(|value| crate::db::documents::normalize_currency(Some(value)))
        .ok_or_else(unavailable)?;
    let entry = buckets.entry(currency).or_default();
    let total = doc.get("total_minor").and_then(JsonValue::as_i64).ok_or_else(unavailable)?;
    if kind == "credit_note" {
        entry.credited_minor = entry.credited_minor.checked_add(total).ok_or_else(unavailable)?;
        return Ok(());
    }
    let paid = doc.get("paid_minor").and_then(JsonValue::as_i64).ok_or_else(unavailable)?;
    let balance = doc.get("balance_due_minor").and_then(JsonValue::as_i64).ok_or_else(unavailable)?;
    let retention = doc.get("retention_amount_minor").and_then(JsonValue::as_i64).unwrap_or(0);
    let retention_status = doc.get("retention_status").and_then(JsonValue::as_str).unwrap_or("held");
    let status = doc.get("status").and_then(JsonValue::as_str).unwrap_or("");
    let due_date = doc.get("due_date").and_then(JsonValue::as_str).unwrap_or("");
    entry.invoiced_minor = entry.invoiced_minor.checked_add(total).ok_or_else(unavailable)?;
    entry.paid_minor = entry.paid_minor.checked_add(paid).ok_or_else(unavailable)?;
    entry.balance_due_minor = entry.balance_due_minor.checked_add(balance).ok_or_else(unavailable)?;
    if retention > 0 && retention_status != "released" {
        entry.retention_held_minor = entry.retention_held_minor.checked_add(retention).ok_or_else(unavailable)?;
    }
    if balance > 0 {
        entry.open_count = entry.open_count.checked_add(1).ok_or_else(unavailable)?;
        if status == "overdue" || (!due_date.is_empty() && due_date < today) {
            entry.overdue_count = entry.overdue_count.checked_add(1).ok_or_else(unavailable)?;
        }
    }
    Ok(())
}

fn finish_statement_currency_totals(buckets: BTreeMap<String, CurrencyBucket>) -> Vec<JsonValue> {
    buckets
        .into_iter()
        .map(|(currency, b)| {
            json!({
                "currency": currency,
                "invoiced_minor": b.invoiced_minor,
                "credited_minor": b.credited_minor,
                "paid_minor": b.paid_minor,
                "retention_held_minor": b.retention_held_minor,
                "balance_due_minor": b.balance_due_minor,
                "open_count": b.open_count,
                "overdue_count": b.overdue_count,
            })
        })
        .collect()
}

// Only server-owned, well-formed company snapshots may replace the current
// organization profile. Null means an older document with no saved snapshot.
fn saved_company_snapshot<'a>(document: &'a JsonValue, org_id: i64) -> Result<Option<&'a serde_json::Map<String, JsonValue>>, AppError> {
    match document.get("company_snapshot_json") {
        None | Some(JsonValue::Null) => Ok(None),
        Some(value) => {
            let snapshot = value.as_object().ok_or_else(|| AppError::UnprocessableEntity("This document is unavailable. Please contact the sender.".into()))?;
            if snapshot.get("snapshot_version").and_then(JsonValue::as_i64) != Some(1)
                || snapshot.get("id").and_then(JsonValue::as_i64) != Some(org_id)
                || snapshot.get("name").and_then(JsonValue::as_str).is_none_or(|name| name.trim().is_empty()) {
                return Err(AppError::UnprocessableEntity("This document is unavailable. Please contact the sender.".into()));
            }
            Ok(Some(snapshot))
        }
    }
}

pub async fn get_public_portal_logo(
    conn: &Connection,
    storage: &ObjectStorage,
    raw_token: &str,
) -> Result<(Vec<u8>, &'static str), AppError> {
    let target = resolve_active_link(conn, raw_token).await?;
    let saved_logo = if target.entity_type == "document" {
        let mut rows = conn.query(
            "SELECT company_snapshot_json FROM documents WHERE org_id = ? AND id = ?",
            [LibsqlValue::Integer(target.org_id), LibsqlValue::Integer(target.entity_id)],
        ).await?;
        let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
        let document = row_to_json(&row)?;
        while rows.next().await?.is_some() {}
        saved_company_snapshot(&document, target.org_id)?.map(|snapshot| {
            snapshot.get("logo_url").and_then(JsonValue::as_str).unwrap_or("").trim().to_string()
        })
    } else { None };
    let raw_logo = match saved_logo {
        Some(logo) => logo,
        None => {
            let mut rows = conn.query("SELECT logo_url FROM orgs WHERE id = ?", [LibsqlValue::Integer(target.org_id)]).await?;
            let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
            let logo = row.get_value(0)?.as_text().map(|s| s.trim().to_string()).unwrap_or_default();
            while rows.next().await?.is_some() {}
            logo
        }
    };
    if raw_logo.is_empty() {
        return Err(AppError::ResourceNotFound);
    }

    let key = storage
        .key_from_url(&raw_logo)
        .or_else(|| {
            if !raw_logo.contains("://") && !raw_logo.starts_with('/') {
                Some(raw_logo.clone())
            } else {
                None
            }
        })
        .ok_or(AppError::ResourceNotFound)?;

    let (bytes, _) = storage.download(&key).await?;
    let (mime, _) = detect_raster_image_mime(&bytes).ok_or(AppError::ResourceNotFound)?;
    Ok((bytes, mime))
}

pub async fn get_public_portal(
    conn: &Connection,
    config: &Config,
    raw_token: &str,
    otp_session_token: Option<&str>,
) -> Result<JsonValue, AppError> {
    let target = resolve_active_link(conn, raw_token).await?;
    let _ = conn
        .execute(
            "UPDATE document_share_links SET last_viewed_at = datetime('now') WHERE id = ?",
            [LibsqlValue::Integer(target.link_id)],
        )
        .await;

    let mut organization = public_org_profile(conn, target.org_id, raw_token).await?;
    let otp_verified = if target.require_otp {
        is_portal_otp_verified(conn, target.link_id, otp_session_token).await?
    } else {
        true
    };
    if target.require_otp && !otp_verified {
        // A private link must not expose settlement details before verification.
        if let Some(profile) = organization.as_object_mut() { profile.remove("bank_details"); }
        let masked_hint = target.allowed_email.as_deref().map(|e| {
            if let Some((local, dom)) = e.split_once('@') {
                let head: String = local.chars().take(2).collect();
                format!("{head}***@{dom}")
            } else {
                "***".to_string()
            }
        });
        return Ok(json!({
            "entity_type": target.entity_type,
            "otp_required": true,
            "otp_verified": false,
            "allowed_email_hint": masked_hint,
            "expires_at": target.expires_at,
            "organization": organization,
            "portal_permissions": target.permissions,
        }));
    }

    // Document payment details come from its saved snapshot, not today's
    // organization profile. Statements intentionally use the current profile.
    if target.entity_type == "document" {
        if let Some(profile) = organization.as_object_mut() { profile.remove("bank_details"); }
    }
    let stripe_enabled = config.stripe_secret_key().is_some();

    if target.entity_type == "document" {
        let mut doc_rows = conn
            .query(
                &format!("SELECT id, client_id, kind, (debit_note_source_id IS NOT NULL) AS is_debit_note, credited_document_id, reference, recipient, client_email, client_address, status, \
                 issue_date, due_date, project, notes, tax_percent, prices_include_tax, tax_summary_json, payment_link_url, \
                 items_json, currency, subtotal_minor, discount_amount_minor, tax_amount_minor, shipping_charges_minor, \
                 adjustment_minor, round_off_minor, total_minor, balance_due_minor, retention_percent, \
                 retention_amount_minor, retention_status, payment_terms, bank_details, meta_json, company_snapshot_json, \
                 quote_family_id, revision_number, quote_expires_at, issued_at, issued_pdf_storage_key, storage_key, pdf_reference, \
                 ({}) AS quote_pricing_valid FROM documents WHERE org_id = ? AND id = ?", crate::db::documents::QUOTE_PRICING_VALID_SQL),
                [LibsqlValue::Integer(target.org_id), LibsqlValue::Integer(target.entity_id)],
            )
            .await?;
        let row = doc_rows.next().await?.ok_or(AppError::ResourceNotFound)?;
        let mut doc = row_to_json(&row)?;
        let doc_kind = doc
            .get("kind")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if doc_kind == "quote" && doc.get("quote_pricing_valid").and_then(JsonValue::as_i64) != Some(1) {
            return Err(AppError::UnprocessableEntity("This quotation is unavailable. Please contact the sender.".into()));
        }
        if doc_kind == "quote"
            && doc.get("issued_at").and_then(JsonValue::as_str).is_none_or(|value| value.trim().is_empty())
        {
            return Err(AppError::CustomNotFound(
                "This quotation revision is not available in the portal.".to_string(),
            ));
        }
        if doc_kind == "invoice" && PRE_ISSUE_STATUSES.contains(&doc.get("status").and_then(JsonValue::as_str).unwrap_or("draft")) {
            return Err(AppError::CustomNotFound("This invoice is not available in the portal.".to_string()));
        }
        if doc_kind == "credit_note" && doc.get("status").and_then(JsonValue::as_str) != Some("approved") {
            return Err(AppError::CustomNotFound("This credit note is not available in the portal.".to_string()));
        }
        let company_snapshot = saved_company_snapshot(&doc, target.org_id)?.cloned();
        // Document payment details come from the saved document, never the
        // organization's current profile (including for legacy documents).
        if let Some(profile) = organization.as_object_mut() {
            profile.remove("bank_details");
        }
        if let (Some(profile), Some(snapshot)) = (organization.as_object_mut(), company_snapshot.as_ref()) {
            for key in ["name", "name_arabic", "address", "email", "phone", "website", "tax_id", "registration_number", "brand_color", "currency"] {
                profile.insert(key.into(), snapshot.get(key).cloned().unwrap_or(JsonValue::Null));
            }
            let has_logo = snapshot.get("logo_url").and_then(JsonValue::as_str).is_some_and(|value| !value.trim().is_empty());
            profile.insert("has_logo".into(), JsonValue::Bool(has_logo));
            let path = if has_logo {
                let encoded = utf8_percent_encode(raw_token.trim(), NON_ALPHANUMERIC).to_string();
                JsonValue::String(format!("/api/v1/public/portal/{encoded}/logo"))
            } else { JsonValue::Null };
            profile.insert("portal_logo_path".into(), path);
        }
        let has_issued_pdf = doc
            .get("issued_pdf_storage_key")
            .and_then(|v| v.as_str())
            .is_some_and(|s| !s.trim().is_empty());
        let has_saved_pdf = has_issued_pdf
            || (doc.get("reference").and_then(JsonValue::as_str)
                .is_some_and(|reference| doc.get("pdf_reference").and_then(JsonValue::as_str) == Some(reference))
                && doc.get("storage_key").and_then(JsonValue::as_str)
                    .is_some_and(|s| !s.trim().is_empty()));
        // Read the document snapshot before filtering internal metadata; the tax ID
        // is returned separately only after the portal access checks above.
        let client_tax_id = doc.get("meta_json")
            .and_then(|metadata| metadata.get("client_tax_id"))
            .and_then(JsonValue::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| JsonValue::String(value.to_string()))
            .unwrap_or(JsonValue::Null);

        if let JsonValue::Object(ref mut map) = doc {
            map.remove("quote_pricing_valid");
            map.remove("company_snapshot_json");
            map.remove("issued_pdf_storage_key");
            map.remove("storage_key");
            map.remove("pdf_reference");
            if let Some(metadata) = map.get_mut("meta_json").and_then(JsonValue::as_object_mut) {
                // Alternate editor data is not part of the issued document or customer-facing price.
                metadata.remove("rook_editor_alternate_content");
            }
            map.insert(
                "has_issued_pdf".to_string(),
                JsonValue::Bool(has_issued_pdf),
            );
            map.insert("has_saved_pdf".to_string(), JsonValue::Bool(has_saved_pdf));
            if let Some(meta) = map.get("meta_json").cloned() {
                map.insert("meta_json".to_string(), sanitize_public_meta_json(&meta));
            }
        }

        let mut payments = Vec::new();
        let mut paid_minor = 0_i64;
        let mut credited_minor = 0_i64;
        if doc_kind == "invoice" {
            paid_minor = get_paid_minor(conn, target.org_id, target.entity_id).await?;
            credited_minor = get_credited_minor(conn, target.org_id, target.entity_id).await?;
            let mut pay_rows = conn
                .query(
                    "SELECT id, amount_minor, payment_date, method, notes FROM invoice_payments WHERE org_id = ?1 AND invoice_id = ?2 \
                     UNION ALL SELECT -id, amount_minor, substr(created_at, 1, 10), 'Customer credit', '' FROM customer_credit_applications WHERE org_id = ?1 AND invoice_id = ?2 AND reversed_at IS NULL ORDER BY payment_date DESC, id DESC LIMIT 50",
                    [LibsqlValue::Integer(target.org_id), LibsqlValue::Integer(target.entity_id)],
                )
                .await?;
            while let Some(pr) = pay_rows.next().await? {
                payments.push(row_to_json(&pr)?);
            }
        }

        let mut responses = Vec::new();
        if let Some(fam_id) = target.quote_family_id {
            let mut resp_rows = conn
                .query(
                    "SELECT qr.decision, qr.responder_name, qr.responder_email, qr.reason, \
                            qr.revision_number, qr.approval_round, qr.receipt_number, qr.otp_verified, qr.responded_at \
                     FROM quote_responses qr \
                     JOIN documents d ON d.id = qr.document_id AND d.org_id = qr.org_id \
                     WHERE qr.org_id = ? AND d.quote_family_id = ? \
                     ORDER BY qr.id DESC LIMIT 25",
                    [LibsqlValue::Integer(target.org_id), LibsqlValue::Integer(fam_id)],
                )
                .await?;
            while let Some(rr) = resp_rows.next().await? {
                responses.push(row_to_json(&rr)?);
            }
        } else {
            let mut resp_rows = conn
                .query(
                    "SELECT decision, responder_name, responder_email, reason, \
                            revision_number, approval_round, receipt_number, otp_verified, responded_at \
                     FROM quote_responses WHERE org_id = ? AND document_id = ? ORDER BY id DESC LIMIT 10",
                    [LibsqlValue::Integer(target.org_id), LibsqlValue::Integer(target.entity_id)],
                )
                .await?;
            while let Some(rr) = resp_rows.next().await? {
                responses.push(row_to_json(&rr)?);
            }
        }

        return Ok(json!({
            "entity_type": "document",
            "otp_required": target.require_otp,
            "otp_verified": otp_verified,
            "portal_permissions": target.permissions,
            "allow_payment": target.allow_payment,
            "expires_at": target.expires_at,
            "stripe_enabled": stripe_enabled,
            "organization": organization,
            "document": doc,
            "company_snapshot_available": company_snapshot.is_some(),
            "client_tax_id": client_tax_id,
            "paid_minor": paid_minor,
            "credited_minor": credited_minor,
            "payments": payments,
            "quote_responses": responses
        }));
    }

    // Statement portal view
    let mut c_rows = conn
        .query(
            "SELECT id, name, contact_name, email, phone, address, tax_id FROM clients WHERE org_id = ? AND id = ?",
            [LibsqlValue::Integer(target.org_id), LibsqlValue::Integer(target.entity_id)],
        )
        .await?;
    let client_row = c_rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let client = row_to_json(&client_row)?;

    let mut inv_rows = conn
        .query(
            "SELECT d.id, d.kind, d.reference, d.status, d.issue_date, d.due_date, d.project, CASE WHEN NULLIF(TRIM(d.currency), '') IS NOT NULL THEN d.currency WHEN json_valid(d.meta_json) THEN json_extract(d.meta_json, '$.currency') ELSE NULL END AS currency, \
             d.total_minor, d.balance_due_minor, d.retention_amount_minor, d.retention_status, \
             COALESCE((SELECT SUM(p.amount_minor) FROM invoice_payments p WHERE p.org_id = d.org_id AND p.invoice_id = d.id), 0) + COALESCE((SELECT SUM(a.amount_minor) FROM customer_credit_applications a WHERE a.org_id = d.org_id AND a.invoice_id = d.id AND a.reversed_at IS NULL), 0) AS paid_minor \
             FROM documents d WHERE d.org_id = ? AND d.client_id = ? AND ( \
               (d.kind = 'invoice' AND d.status IN ('approved', 'overdue', 'partially_paid', 'paid', 'paid_retention')) \
               OR (d.kind = 'credit_note' AND d.status = 'approved')) \
             ORDER BY d.issue_date DESC, d.id DESC",
            [LibsqlValue::Integer(target.org_id), LibsqlValue::Integer(target.entity_id)],
        )
        .await?;
    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let mut buckets = BTreeMap::new();
    let mut documents = Vec::new();
    let mut documents_truncated = false;
    while let Some(ir) = inv_rows.next().await? {
        let mut document = row_to_json(&ir)?;
        let currency = document.get("currency").and_then(JsonValue::as_str)
            .and_then(|value| crate::db::documents::normalize_currency(Some(value)))
            .ok_or_else(|| AppError::UnprocessableEntity("This statement is unavailable. Please contact the sender.".into()))?;
        if let Some(object) = document.as_object_mut() { object.insert("currency".into(), JsonValue::String(currency)); }
        accumulate_statement_currency_totals(&mut buckets, &document, &today)?;
        if documents.len() < 200 {
            documents.push(document);
        } else {
            documents_truncated = true;
        }
    }
    // The browser uses integer minor units as JavaScript numbers. Do not send
    // totals it cannot represent exactly even when they still fit in i64.
    const MAX_SAFE_MINOR: u64 = 9_007_199_254_740_991;
    if buckets.values().any(|bucket| [
        bucket.invoiced_minor, bucket.credited_minor, bucket.paid_minor,
        bucket.retention_held_minor, bucket.balance_due_minor,
        bucket.open_count, bucket.overdue_count,
    ].iter().any(|value| value.unsigned_abs() > MAX_SAFE_MINOR)) {
        return Err(AppError::UnprocessableEntity(
            "This statement is unavailable. Please contact the sender.".into(),
        ));
    }
    let currency_totals = finish_statement_currency_totals(buckets);

    let mut stmt_pay_rows = conn
        .query(
            "SELECT ip.id, ip.invoice_id, d.reference AS invoice_reference, ip.amount_minor, \
             ip.payment_date, ip.method, ip.notes, CASE WHEN NULLIF(TRIM(d.currency), '') IS NOT NULL THEN d.currency WHEN json_valid(d.meta_json) THEN json_extract(d.meta_json, '$.currency') ELSE NULL END AS currency \
             FROM invoice_payments ip \
             JOIN documents d ON d.id = ip.invoice_id AND d.org_id = ip.org_id \
             WHERE ip.org_id = ?1 AND d.client_id = ?2 AND d.kind = 'invoice' AND d.status IN ('approved', 'overdue', 'partially_paid', 'paid', 'paid_retention') \
             UNION ALL SELECT -a.id, a.invoice_id, d.reference, a.amount_minor, substr(a.created_at, 1, 10), 'Customer credit', '', CASE WHEN NULLIF(TRIM(d.currency), '') IS NOT NULL THEN d.currency WHEN json_valid(d.meta_json) THEN json_extract(d.meta_json, '$.currency') ELSE NULL END \
             FROM customer_credit_applications a JOIN documents d ON d.id = a.invoice_id AND d.org_id = a.org_id \
             WHERE a.org_id = ?1 AND d.client_id = ?2 AND d.kind = 'invoice' AND d.status IN ('approved', 'overdue', 'partially_paid', 'paid', 'paid_retention') AND a.reversed_at IS NULL \
             ORDER BY payment_date DESC, id DESC LIMIT 101",
            [
                LibsqlValue::Integer(target.org_id),
                LibsqlValue::Integer(target.entity_id),
            ],
        )
        .await?;
    let mut statement_payments = Vec::new();
    while let Some(pr) = stmt_pay_rows.next().await? {
        let mut payment = row_to_json(&pr)?;
        let currency = payment.get("currency").and_then(JsonValue::as_str)
            .and_then(|value| crate::db::documents::normalize_currency(Some(value)))
            .ok_or_else(|| AppError::UnprocessableEntity("This statement is unavailable. Please contact the sender.".into()))?;
        if let Some(object) = payment.as_object_mut() { object.insert("currency".into(), JsonValue::String(currency)); }
        statement_payments.push(payment);
    }

    let payments_truncated = statement_payments.len() > 100;
    statement_payments.truncate(100);
    let mut advance_rows = conn.query("SELECT r.currency, SUM(r.amount_minor - COALESCE((SELECT SUM(a.amount_minor) FROM customer_credit_applications a WHERE a.org_id = r.org_id AND a.credit_id = r.id AND a.reversed_at IS NULL), 0) - COALESCE((SELECT SUM(f.amount_minor) FROM customer_credit_refunds f WHERE f.org_id = r.org_id AND f.credit_id = r.id AND f.reversed_at IS NULL), 0)) AS available_minor FROM customer_credit_receipts r WHERE r.org_id = ? AND r.client_id = ? AND r.reversed_at IS NULL GROUP BY r.currency HAVING available_minor > 0 ORDER BY r.currency", [target.org_id, target.entity_id]).await?;
    let mut advance_totals = Vec::new();
    while let Some(row) = advance_rows.next().await? { advance_totals.push(row_to_json(&row)?); }

    Ok(json!({
        "entity_type": "statement",
        "otp_required": target.require_otp,
        "otp_verified": otp_verified,
        "portal_permissions": target.permissions,
        "allow_payment": target.allow_payment,
        "expires_at": target.expires_at,
        "stripe_enabled": stripe_enabled,
        "organization": organization,
        "client": client,
        "documents": documents,
        "documents_truncated": documents_truncated,
        "payments": statement_payments,
        "payments_truncated": payments_truncated,
        "currency_totals": currency_totals,
        "advance_totals": advance_totals
    }))
}

fn is_quote_expired(raw: &str) -> Option<bool> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let now = chrono::Utc::now();
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt < now);
    }
    if let Ok(ndt) = chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S")
        .or_else(|_| chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%dT%H:%M:%S"))
    {
        return Some(ndt < now.naive_utc());
    }
    if let Ok(date) = chrono::NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        return Some(date < now.date_naive());
    }
    None
}

pub async fn respond_to_public_quote(
    conn: &Connection,
    config: &Config,
    storage: &ObjectStorage,
    raw_token: &str,
    payload: QuoteRespondPayload,
    responder_ip: Option<&str>,
    otp_session_token: Option<&str>,
) -> Result<JsonValue, AppError> {
    let target = resolve_active_link(conn, raw_token).await?;
    if target.entity_type != "document" {
        return Err(AppError::UnprocessableEntity(
            "Quote response is only supported for shared quote documents".to_string(),
        ));
    }

    let verified_email = if target.require_otp {
        let Some(email) =
            verified_portal_otp_email(conn, target.link_id, otp_session_token).await?
        else {
            return Err(AppError::Unauthorized(
                "Email verification is required before responding to this quotation.".to_string(),
            ));
        };
        Some(email)
    } else {
        None
    };
    let otp_verified = verified_email.is_some();
    let recorded_responder_email = match &verified_email {
        Some(v_email) => {
            let trimmed = payload.responder_email.trim();
            if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case(v_email) {
                return Err(AppError::UnprocessableEntity(
                    "Responder email must match the verified email address.".to_string(),
                ));
            }
            v_email.clone()
        }
        None => payload.responder_email.trim().to_string(),
    };

    let raw_decision = payload.decision.trim().to_ascii_lowercase();
    let decision = match raw_decision.as_str() {
        "accepted" => "accepted",
        "rejected" | "declined" => "rejected",
        "changes_requested" => "changes_requested",
        _ => {
            return Err(AppError::UnprocessableEntity(
                "decision must be 'accepted', 'rejected', or 'changes_requested'".to_string(),
            ));
        }
    };

    match decision {
        "accepted" if !target.permissions.can_accept => {
            return Err(AppError::Forbidden);
        }
        "rejected" if !target.permissions.can_decline => {
            return Err(AppError::Forbidden);
        }
        "changes_requested" if !target.permissions.can_request_changes => {
            return Err(AppError::Forbidden);
        }
        _ => {}
    }

    let name = payload.responder_name.trim();
    if name.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Responder name is required".to_string(),
        ));
    }
    if decision == "changes_requested" && payload.reason.trim().is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Please describe the requested changes before submitting.".to_string(),
        ));
    }

    let idempotency_key = payload.idempotency_key.trim().to_string();
    if idempotency_key.is_empty() || idempotency_key.len() > 128 {
        return Err(AppError::UnprocessableEntity(
            "A valid idempotency_key is required.".to_string(),
        ));
    }
    if payload.expected_document_id <= 0 {
        return Err(AppError::UnprocessableEntity(
            "Please refresh the quotation portal to respond to the current version.".to_string(),
        ));
    }

    let request_hash = {
        use sha2::{Digest, Sha256};
        let mut hasher = Sha256::new();
        hasher.update(decision.as_bytes());
        hasher.update(b"\n");
        hasher.update(payload.expected_document_id.to_string().as_bytes());
        hasher.update(b"\n");
        hasher.update(name.as_bytes());
        hasher.update(b"\n");
        hasher.update(recorded_responder_email.to_ascii_lowercase().as_bytes());
        hasher.update(b"\n");
        hasher.update(payload.reason.trim().as_bytes());
        format!("{:x}", hasher.finalize())
    };

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;

    // Check durable idempotency record BEFORE checking current quote status so valid
    // retries return the stored receipt even after the quote status changed.
    let mut idem_rows = tx
        .query(
            "SELECT request_hash, response_receipt_json FROM quote_response_idempotency \
             WHERE org_id = ? AND share_link_id = ? AND idempotency_key = ? LIMIT 1",
            [
                LibsqlValue::Integer(target.org_id),
                LibsqlValue::Integer(target.link_id),
                LibsqlValue::Text(idempotency_key.clone()),
            ],
        )
        .await?;
    if let Some(ir) = idem_rows.next().await? {
        let existing_hash: String = ir.get(0)?;
        let existing_receipt_json: String = ir.get(1)?;
        while idem_rows.next().await?.is_some() {}
        if existing_hash != request_hash {
            return Err(AppError::Conflict(
                "Idempotency key was already used for a different response.".to_string(),
            ));
        }
        let receipt: JsonValue = serde_json::from_str(&existing_receipt_json)
            .map_err(|e| AppError::Internal(e.to_string()))?;
        return Ok(receipt);
    }
    drop(idem_rows);

    // Re-resolve the customer-visible published version INSIDE the IMMEDIATE transaction
    // before checking expected_document_id so concurrent publications cannot race past the check.
    let current_doc_id = if let Some(fam_id) = target.quote_family_id {
        resolve_customer_visible_quote(&tx, target.org_id, fam_id).await?
    } else {
        target.entity_id
    };
    if payload.expected_document_id != current_doc_id {
        return Err(AppError::Conflict(
            "A newer quotation version has been published. Please review it before responding."
                .to_string(),
        ));
    }

    let mut doc_rows = tx
        .query(
            &format!("SELECT id, kind, status, reference, revision_number, quote_family_id, quote_expires_at, issued_at, due_date, ({}) AS quote_pricing_valid \
             FROM documents WHERE org_id = ? AND id = ?", crate::db::documents::QUOTE_PRICING_VALID_SQL),
            [
                LibsqlValue::Integer(target.org_id),
                LibsqlValue::Integer(current_doc_id),
            ],
        )
        .await?;
    let r = doc_rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let kind = r
        .get_value(1)?
        .as_text()
        .map(|s| s.to_string())
        .unwrap_or_default();
    let status = r
        .get_value(2)?
        .as_text()
        .map(|s| s.to_string())
        .unwrap_or_default();
    let mut reference = r
        .get_value(3)?
        .as_text()
        .map(|s| s.to_string())
        .unwrap_or_default();
    let revision_number = r.get_value(4)?.as_integer().copied().unwrap_or(1).max(1);
    let quote_family_id = r
        .get_value(5)?
        .as_integer()
        .copied()
        .filter(|&id| id > 0)
        .unwrap_or(target.entity_id);
    let quote_expires_at = r
        .get_value(6)?
        .as_text()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let issued_at = r.get_value(7)?.as_text().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let due_date = r.get_value(8)?.as_text().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    if kind != "quote" {
        return Err(AppError::UnprocessableEntity(
            "Customer accept/reject is only available for quotes".to_string(),
        ));
    }
    if r.get::<i64>(9)? != 1 {
        return Err(AppError::UnprocessableEntity("This quotation is unavailable. Please contact the sender.".into()));
    }
    if issued_at.is_none() {
        return Err(AppError::Conflict("This quotation has not been issued yet.".to_string()));
    }
    if let Some(exp) = quote_expires_at.as_deref().or(due_date.as_deref()) {
        match is_quote_expired(exp) {
            Some(true) => return Err(AppError::Conflict("This quotation has expired. Please request a revised quotation.".into())),
            None => return Err(AppError::Conflict("This quotation's validity date needs review. Please contact the sender.".into())),
            Some(false) => (),
        }
    }
    if !matches!(status.as_str(), "open" | "changes_requested") {
        return Err(AppError::Conflict(format!(
            "Quotation cannot accept a customer response in status '{}'",
            status
        )));
    }

    while doc_rows.next().await?.is_some() {}
    if reference.is_empty() {
        reference = ensure_document_reference(&tx, target.org_id, target.entity_id, None).await?;
    }

    let mut round_rows = tx
        .query(
            "SELECT COUNT(*) FROM quote_responses qr \
             JOIN documents d ON d.id = qr.document_id AND d.org_id = qr.org_id \
             WHERE qr.org_id = ? AND COALESCE(d.quote_family_id, d.id) = ?",
            [
                LibsqlValue::Integer(target.org_id),
                LibsqlValue::Integer(quote_family_id),
            ],
        )
        .await?;
    let approval_round = if let Some(rr) = round_rows.next().await? {
        rr.get::<i64>(0).unwrap_or(0) + 1
    } else {
        1
    };
    let receipt_number = format!(
        "ACK-{}-R{}-{:03}",
        reference.replace(' ', ""),
        revision_number,
        approval_round
    );

    let new_doc_status = match decision {
        "accepted" => "approved",
        "changes_requested" => "changes_requested",
        _ => "rejected",
    };

    tx.execute(
        "INSERT INTO quote_responses \
         (org_id, document_id, decision, responder_name, responder_email, reason, responder_ip, \
          revision_number, approval_round, receipt_number, otp_verified) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            LibsqlValue::Integer(target.org_id),
            LibsqlValue::Integer(target.entity_id),
            LibsqlValue::Text(decision.to_string()),
            LibsqlValue::Text(name.to_string()),
            LibsqlValue::Text(recorded_responder_email),
            LibsqlValue::Text(payload.reason.trim().to_string()),
            responder_ip
                .map(|s| LibsqlValue::Text(s.to_string()))
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(revision_number),
            LibsqlValue::Integer(approval_round),
            LibsqlValue::Text(receipt_number.clone()),
            LibsqlValue::Integer(if otp_verified { 1 } else { 0 }),
        ],
    )
    .await?;

    tx.execute(
        "UPDATE documents SET status = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Text(new_doc_status.to_string()),
            LibsqlValue::Integer(target.org_id),
            LibsqlValue::Integer(target.entity_id),
        ],
    )
    .await?;

    let _ = tx
        .execute(
            "INSERT INTO quote_status_transitions \
             (org_id, document_id, from_status, to_status, transition_kind, actor_name, reason) \
             VALUES (?, ?, ?, ?, 'customer_portal', ?, ?)",
            [
                LibsqlValue::Integer(target.org_id),
                LibsqlValue::Integer(target.entity_id),
                LibsqlValue::Text(status.to_string()),
                LibsqlValue::Text(new_doc_status.to_string()),
                LibsqlValue::Text(name.to_string()),
                LibsqlValue::Text(receipt_number.clone()),
            ],
        )
        .await;

    let follow_note = if payload.reason.trim().is_empty() {
        format!(
            "Customer {} quote {} (Rev {}, Round {}) via portal ({})",
            decision, reference, revision_number, approval_round, name
        )
    } else {
        format!(
            "Customer {} quote {} (Rev {}, Round {}) via portal ({}): {}",
            decision,
            reference,
            revision_number,
            approval_round,
            name,
            payload.reason.trim()
        )
    };
    tx.execute(
        "INSERT INTO document_follow_ups (org_id, document_id, channel, note) VALUES (?, ?, 'portal', ?)",
        [
            LibsqlValue::Integer(target.org_id),
            LibsqlValue::Integer(target.entity_id),
            LibsqlValue::Text(follow_note.clone()),
        ],
    )
    .await?;

    emit_event_full(
        &tx,
        Some(target.org_id),
        "quote.customer_responded",
        Some("documents"),
        Some(target.entity_id),
        Some(&json!({
            "decision": decision,
            "new_status": new_doc_status,
            "revision_number": revision_number,
            "approval_round": approval_round,
            "receipt_number": receipt_number,
            "otp_verified": otp_verified,
            "responder_name": name,
            "responder_email": payload.responder_email.trim(),
            "reason": payload.reason.trim()
        })),
        None,
    )
    .await?;

    let receipt_payload = json!({
        "decision": decision,
        "status": new_doc_status,
        "responder_name": name,
        "document_id": target.entity_id,
        "revision_number": revision_number,
        "approval_round": approval_round,
        "receipt_number": receipt_number,
        "otp_verified": otp_verified,
    });
    let receipt_json =
        serde_json::to_string(&receipt_payload).map_err(|e| AppError::Internal(e.to_string()))?;
    tx.execute(
        "INSERT INTO quote_response_idempotency \
         (org_id, share_link_id, idempotency_key, request_hash, document_id, response_receipt_json) \
         VALUES (?, ?, ?, ?, ?, ?)",
        [
            LibsqlValue::Integer(target.org_id),
            LibsqlValue::Integer(target.link_id),
            LibsqlValue::Text(idempotency_key),
            LibsqlValue::Text(request_hash),
            LibsqlValue::Integer(target.entity_id),
            LibsqlValue::Text(receipt_json),
        ],
    )
    .await?;

    tx.commit().await?;

    // Best-effort notification to the organization's email address
    if let Ok(mut org_rows) = conn
        .query(
            "SELECT name, email FROM orgs WHERE id = ? LIMIT 1",
            [LibsqlValue::Integer(target.org_id)],
        )
        .await
        && let Ok(Some(orow)) = org_rows.next().await
        && let Ok(Some(org_email)) = orow.get::<Option<String>>(1)
    {
        let clean_org_email = org_email.trim();
        if !clean_org_email.is_empty() && validate_email_address(clean_org_email).is_ok() {
            let workspace_url = config.validated_public_app_url().ok().map(|app_url| {
                format!(
                    "{}/org/{}/quotes/{}",
                    app_url, target.org_id, target.entity_id
                )
            });
            let org_name = orow
                .get::<Option<String>>(0)
                .ok()
                .flatten()
                .unwrap_or_else(|| "SoloHQ".to_string());
            let template = if decision == "accepted" {
                EmailTemplateId::QuoteApprovalNotification
            } else if decision == "rejected" {
                EmailTemplateId::QuoteRejectionNotification
            } else {
                EmailTemplateId::QuoteChangesNotification
            };
            let rendered = render_email(
                template,
                &EmailTemplateVariables {
                    contact_name: Some(name.to_string()),
                    organization_name: Some(org_name.clone()),
                    product_name: Some("SoloHQ".to_string()),
                    document_type: Some("Quotation".to_string()),
                    document_reference: Some(reference.clone()),
                    revision_number: Some(revision_number),
                    reason: if decision == "changes_requested" || decision == "rejected" {
                        Some(payload.reason.trim().to_string())
                    } else {
                        None
                    },
                    receipt_number: Some(receipt_number.clone()),
                    message: Some(follow_note.clone()),
                    action_url: workspace_url,
                    action_label: Some("View quotation".to_string()),
                    ..Default::default()
                },
                &EmailBrand {
                    organization_name: org_name,
                    from_name: "SoloHQ".to_string(),
                    support_email: Some(clean_org_email.to_string()),
                    website_url: None,
                    logo_url: None,
                    brand_color: None,
                },
                None,
            );
            let _ = send_org_email(
                conn,
                config,
                storage,
                SendEmailInput {
                    org_id: target.org_id,
                    user_id: None,
                    entity_type: "document".to_string(),
                    entity_id: target.entity_id,
                    draft_id: None,
                    recipient_email: clean_org_email.to_string(),
                    subject: rendered.subject,
                    text_body: rendered.text_body,
                    html_body: Some(rendered.html_body),
                    attachment_storage_key: None,
                    attachment_filename: None,
                    idempotency_key: Some(format!("quote-resp-{}", receipt_number)),
                    sender_purpose: Some(crate::email::renderer::EmailPurpose::Quotation),
                    template_id: None,
                    template_version: None,
                    template_key: None,
                    rendered_snapshot: None,
                    attachment_refs_json: None,
                },
            )
            .await;
        }
    }

    Ok(receipt_payload)
}

pub async fn request_portal_otp(
    conn: &Connection,
    config: &Config,
    storage: &ObjectStorage,
    raw_token: &str,
    email: &str,
) -> Result<JsonValue, AppError> {
    let target = resolve_active_link(conn, raw_token).await?;
    let clean_email = validate_email_address(email)?.to_ascii_lowercase();
    if let Some(ref allowed) = target.allowed_email
        && !allowed.eq_ignore_ascii_case(&clean_email)
    {
        return Err(AppError::Forbidden);
    }

    let mut recent_rows = conn
        .query(
            "SELECT COUNT(*) FROM portal_otp_challenges \
             WHERE share_link_id = ? AND email = ? AND created_at > datetime('now', '-10 minutes')",
            [
                LibsqlValue::Integer(target.link_id),
                LibsqlValue::Text(clean_email.clone()),
            ],
        )
        .await?;
    if let Some(rr) = recent_rows.next().await?
        && rr.get::<i64>(0).unwrap_or(0) >= 3
    {
        return Err(AppError::TooManyRequests {
            detail: "Too many verification code requests. Please wait before trying again."
                .to_string(),
            retry_after: 120,
        });
    }

    let code_num = (rand::thread_rng().next_u32() % 900_000) + 100_000;
    let code = format!("{code_num:06}");
    let code_hash = hash_share_token(&format!("{}:{}:{}", target.link_id, clean_email, code));
    let expires_at = (chrono::Utc::now() + chrono::Duration::minutes(10)).to_rfc3339();

    conn.execute(
        "INSERT INTO portal_otp_challenges (org_id, share_link_id, email, code_hash, expires_at) \
         VALUES (?, ?, ?, ?, ?)",
        [
            LibsqlValue::Integer(target.org_id),
            LibsqlValue::Integer(target.link_id),
            LibsqlValue::Text(clean_email.clone()),
            LibsqlValue::Text(code_hash),
            LibsqlValue::Text(expires_at.clone()),
        ],
    )
    .await?;

    let challenge_id = conn.last_insert_rowid();
    let mut org_rows = conn
        .query(
            "SELECT name, email FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(target.org_id)],
        )
        .await?;
    let (org_name, support_email) = if let Some(row) = org_rows.next().await? {
        (
            row.get::<Option<String>>(0)?
                .unwrap_or_else(|| "SoloHQ".to_string()),
            row.get::<Option<String>>(1)?
                .filter(|v| !v.trim().is_empty()),
        )
    } else {
        ("SoloHQ".to_string(), None)
    };
    let rendered = render_email(
        EmailTemplateId::PortalOtp,
        &EmailTemplateVariables {
            contact_name: None,
            organization_name: Some(org_name.clone()),
            product_name: Some("SoloHQ".to_string()),
            otp_code: Some(code.clone()),
            expiry_description: Some("10 minutes".to_string()),
            ..Default::default()
        },
        &EmailBrand {
            organization_name: org_name,
            from_name: "SoloHQ".to_string(),
            support_email,
            website_url: None,
            logo_url: None,
            brand_color: None,
        },
        None,
    );
    send_org_email(
        conn,
        config,
        storage,
        SendEmailInput {
            org_id: target.org_id,
            user_id: None,
            entity_type: target.entity_type.clone(),
            entity_id: target.entity_id,
            draft_id: None,
            recipient_email: clean_email.clone(),
            subject: rendered.subject,
            text_body: rendered.text_body,
            html_body: Some(rendered.html_body),
            attachment_storage_key: None,
            attachment_filename: None,
            idempotency_key: Some(format!("portal-otp-{}", challenge_id)),
            sender_purpose: Some(crate::email::renderer::EmailPurpose::Quotation),
            template_id: None,
            template_version: None,
            template_key: None,
            rendered_snapshot: None,
            attachment_refs_json: None,
        },
    )
    .await?;

    Ok(json!({
        "ok": true,
        "expires_at": expires_at,
    }))
}

pub async fn verify_portal_otp(
    conn: &Connection,
    raw_token: &str,
    email: &str,
    code: &str,
) -> Result<JsonValue, AppError> {
    let target = resolve_active_link(conn, raw_token).await?;
    let clean_email = validate_email_address(email)?.to_ascii_lowercase();
    if target.allowed_email.as_deref().is_some_and(|allowed| !allowed.eq_ignore_ascii_case(&clean_email)) {
        return Err(AppError::Forbidden);
    }
    let clean_code = code.trim();
    if clean_code.len() != 6 || !clean_code.chars().all(|c| c.is_ascii_digit()) {
        return Err(AppError::UnprocessableEntity(
            "A 6-digit verification code is required".to_string(),
        ));
    }

    let mut rows = conn
        .query(
            "SELECT id, code_hash, expires_at, attempts FROM portal_otp_challenges \
             WHERE share_link_id = ? AND email = ? AND verified_at IS NULL \
             ORDER BY id DESC LIMIT 1",
            [
                LibsqlValue::Integer(target.link_id),
                LibsqlValue::Text(clean_email.clone()),
            ],
        )
        .await?;
    let r = rows.next().await?.ok_or_else(|| {
        AppError::Unauthorized("No active verification code found. Request a new code.".into())
    })?;
    let cid = r.get::<i64>(0).unwrap_or(0);
    let stored_hash = r.get::<String>(1).unwrap_or_default();
    let exp_str = r.get::<String>(2).unwrap_or_default();
    let attempts = r.get::<i64>(3).ok().filter(|value| *value >= 0)
        .ok_or_else(|| AppError::Unauthorized("Verification code is unavailable. Request a new code.".into()))?;

    if attempts >= 5 {
        return Err(AppError::TooManyRequests {
            detail: "Maximum verification attempts exceeded. Request a new code.".to_string(),
            retry_after: 300,
        });
    }
    if chrono::DateTime::parse_from_rfc3339(&exp_str)
        .ok().is_none_or(|expiry| expiry <= chrono::Utc::now())
    {
        return Err(AppError::Unauthorized(
            "Verification code has expired. Request a new code.".to_string(),
        ));
    }

    let updated = conn
        .execute(
            "UPDATE portal_otp_challenges \
             SET attempts = attempts + 1 \
             WHERE id = ? AND verified_at IS NULL AND attempts < 5
               AND julianday(expires_at) > julianday('now')",
            [LibsqlValue::Integer(cid)],
        )
        .await?;
    if updated == 0 {
        return Err(AppError::Unauthorized(
            "Verification code expired or is no longer available. Request a new code.".into(),
        ));
    }

    let presented_hash = hash_share_token(&format!(
        "{}:{}:{}",
        target.link_id, clean_email, clean_code
    ));
    if !bool::from(stored_hash.as_bytes().ct_eq(presented_hash.as_bytes())) {
        return Err(AppError::Unauthorized(
            "Invalid verification code.".to_string(),
        ));
    }

    let mut raw_sess = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut raw_sess);
    let session_token = general_purpose::URL_SAFE_NO_PAD.encode(raw_sess);
    let session_hash = hash_share_token(&session_token);
    let sess_expires = (chrono::Utc::now() + chrono::Duration::hours(24)).to_rfc3339();

    let verified = conn.execute(
        "UPDATE portal_otp_challenges \
         SET verified_at = datetime('now'), session_token_hash = ?, expires_at = ? \
         WHERE id = ? AND verified_at IS NULL AND julianday(expires_at) > julianday('now') \
           AND EXISTS (SELECT 1 FROM document_share_links l WHERE l.id = portal_otp_challenges.share_link_id \
             AND l.revoked_at IS NULL AND (l.expires_at IS NULL OR julianday(l.expires_at) > julianday('now')) \
             AND (l.allowed_email IS NULL OR LOWER(TRIM(l.allowed_email)) = LOWER(TRIM(portal_otp_challenges.email))))",
        [
            LibsqlValue::Text(session_hash),
            LibsqlValue::Text(sess_expires.clone()),
            LibsqlValue::Integer(cid),
        ],
    )
    .await?;
    if verified != 1 {
        return Err(AppError::Unauthorized("Verification code expired or is no longer available. Request a new code.".into()));
    }

    Ok(json!({
        "verified": true,
        "otp_session_token": session_token,
        "expires_at": sess_expires,
    }))
}

pub async fn get_public_portal_receipt(
    conn: &Connection,
    raw_token: &str,
    otp_session_token: Option<&str>,
) -> Result<JsonValue, AppError> {
    let target = resolve_active_link(conn, raw_token).await?;
    if target.require_otp
        && !is_portal_otp_verified(conn, target.link_id, otp_session_token).await?
    {
        return Err(AppError::Unauthorized(
            "Email verification is required to view this receipt.".to_string(),
        ));
    }
    if target.entity_type != "document" {
        return Err(AppError::ResourceNotFound);
    }

    let organization = public_org_profile(conn, target.org_id, raw_token).await?;
    let fam_id = target.quote_family_id.unwrap_or(target.entity_id);
    let mut rows = conn
        .query(
            "SELECT qr.receipt_number, qr.decision, qr.responder_name, qr.responder_email, qr.reason, \
                    qr.revision_number, qr.approval_round, qr.otp_verified, qr.responded_at, \
                    d.reference, d.total_minor, d.currency, d.recipient \
             FROM quote_responses qr \
             JOIN documents d ON d.id = qr.document_id AND d.org_id = qr.org_id \
             WHERE qr.org_id = ? AND COALESCE(d.quote_family_id, d.id) = ? \
             ORDER BY qr.id DESC LIMIT 1",
            [LibsqlValue::Integer(target.org_id), LibsqlValue::Integer(fam_id)],
        )
        .await?;
    let r = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let mut receipt = row_to_json(&r)?;
    if let JsonValue::Object(ref mut map) = receipt {
        map.insert("organization".to_string(), organization);
    }
    Ok(receipt)
}

pub async fn get_public_portal_pdf(
    conn: &Connection,
    storage: &ObjectStorage,
    raw_token: &str,
    otp_session_token: Option<&str>,
    expected_document_id: Option<i64>,
) -> Result<(Vec<u8>, String), AppError> {
    let target = resolve_active_link(conn, raw_token).await?;
    if target.require_otp
        && !is_portal_otp_verified(conn, target.link_id, otp_session_token).await?
    {
        return Err(AppError::Unauthorized(
            "Email verification is required to download this PDF.".to_string(),
        ));
    }
    if !target.permissions.can_download_pdf {
        return Err(AppError::Forbidden);
    }
    if target.entity_type != "document" {
        return Err(AppError::ResourceNotFound);
    }
    let doc = find_by_id(conn, target.org_id, target.entity_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    let doc_kind = doc
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("invoice");

    // Mandatory version pinning for quotation PDFs (optional for non-quote document types).
    if doc_kind == "quote" {
        let Some(expected_id) = expected_document_id else {
            return Err(AppError::UnprocessableEntity(
                "expected_document_id is required to download a quotation PDF.".to_string(),
            ));
        };
        if expected_id != target.entity_id {
            return Err(AppError::Conflict(
                "A newer quotation version has been published. Please review it before downloading."
                    .to_string(),
            ));
        }
    }

    if doc_kind == "quote" && doc.get("issued_at").and_then(JsonValue::as_str).is_none_or(|value| value.trim().is_empty()) {
        return Err(AppError::ResourceNotFound);
    }
    if doc_kind == "invoice" && PRE_ISSUE_STATUSES.contains(&doc.get("status").and_then(JsonValue::as_str).unwrap_or("draft")) {
        return Err(AppError::ResourceNotFound);
    }
    if doc_kind == "credit_note" && doc.get("status").and_then(JsonValue::as_str) != Some("approved") {
        return Err(AppError::ResourceNotFound);
    }

    // Document-specific artifact rules:
    // - Quotations require their immutable issued artifact (`issued_pdf_storage_key`).
    // - Invoices / credit notes prefer `issued_pdf_storage_key` and allow matching saved `storage_key`.
    let key = if doc_kind == "quote" {
        doc.get("issued_pdf_storage_key")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or(AppError::ResourceNotFound)?
    } else {
        doc.get("issued_pdf_storage_key")
            .and_then(|v| v.as_str())
            .or_else(|| {
                let reference = doc.get("reference").and_then(JsonValue::as_str)?;
                if doc.get("pdf_reference").and_then(JsonValue::as_str) == Some(reference) { doc.get("storage_key").and_then(JsonValue::as_str) } else { None }
            })
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or(AppError::ResourceNotFound)?
    };
    if !storage.configured() {
        return Err(AppError::ServiceUnavailable(
            "Object storage is not configured".to_string(),
        ));
    }
    let (bytes, _) = storage.download(key).await?;
    let reference = doc
        .get("reference")
        .and_then(|v| v.as_str())
        .unwrap_or("document");
    let rev = doc
        .get("revision_number")
        .and_then(|v| v.as_i64())
        .unwrap_or(1);
    let filename = if doc_kind == "quote" && rev > 1 {
        format!("{reference}-rev{}.pdf", rev - 1)
    } else {
        format!("{reference}.pdf")
    };
    Ok((bytes, filename))
}

pub async fn create_stripe_checkout_session(
    conn: &Connection,
    config: &Config,
    raw_token: &str,
    otp_session_token: Option<&str>,
) -> Result<JsonValue, AppError> {
    let secret = config.stripe_secret_key().ok_or_else(|| {
        AppError::ServiceUnavailable("Online Stripe card payments are not configured".to_string())
    })?;

    let target = resolve_active_link(conn, raw_token).await?;
    if target.entity_type != "document" || !target.allow_payment {
        return Err(AppError::Forbidden);
    }
    if target.require_otp
        && !is_portal_otp_verified(conn, target.link_id, otp_session_token).await?
    {
        return Err(AppError::Unauthorized(
            "Email verification is required before paying this invoice.".to_string(),
        ));
    }

    let doc = find_by_id(conn, target.org_id, target.entity_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    let kind = doc.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    let status = doc.get("status").and_then(|v| v.as_str()).unwrap_or("");
    let balance_minor = doc
        .get("balance_due_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let currency = doc
        .get("currency")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("AED")
        .to_ascii_lowercase();
    let reference = doc
        .get("reference")
        .and_then(|v| v.as_str())
        .unwrap_or("Invoice");

    if kind != "invoice" || !crate::db::documents::PAYABLE_STATUSES.contains(&status)
        || doc.get("archived_at").is_some_and(|value| !value.is_null()) || balance_minor <= 0
    {
        return Err(AppError::UnprocessableEntity(
            "This invoice does not have an open payable balance".to_string(),
        ));
    }
    // Provider-specific currency scales may differ from ISO ledger units.
    // Keep these currencies blocked until checkout semantics are verified.
    if crate::db::documents::currency_requires_external_scale_review(&currency) {
        return Err(AppError::UnprocessableEntity("Online checkout is unavailable for this currency until its payment scale is reviewed.".into()));
    }

    let unit_amount = balance_minor;

    let app_url = config
        .validated_public_app_url()
        .map_err(AppError::UnprocessableEntity)?;
    let portal_url = format!("{}/portal/{}", app_url, raw_token);
    let params = [
        ("mode", "payment".to_string()),
        ("success_url", format!("{}?paid=1", portal_url)),
        ("cancel_url", format!("{}?cancelled=1", portal_url)),
        ("line_items[0][price_data][currency]", currency.clone()),
        (
            "line_items[0][price_data][unit_amount]",
            unit_amount.to_string(),
        ),
        (
            "line_items[0][price_data][product_data][name]",
            format!("Invoice {}", reference),
        ),
        ("line_items[0][quantity]", "1".to_string()),
        ("metadata[org_id]", target.org_id.to_string()),
        ("metadata[invoice_id]", target.entity_id.to_string()),
        ("metadata[amount_minor]", balance_minor.to_string()),
    ];

    let client = Client::new();
    let resp = client
        .post("https://api.stripe.com/v1/checkout/sessions")
        .bearer_auth(&secret)
        .form(&params)
        .send()
        .await
        .map_err(|e| AppError::ServiceUnavailable(format!("Stripe request failed: {}", e)))?;

    let st = resp.status();
    let txt = resp.text().await.unwrap_or_default();
    if !st.is_success() {
        return Err(AppError::ServiceUnavailable(format!(
            "Stripe rejected checkout creation ({}): {}",
            st, txt
        )));
    }
    let parsed: JsonValue = serde_json::from_str(&txt)
        .map_err(|_| AppError::Internal("Invalid Stripe JSON response".to_string()))?;
    let session_id = parsed
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| AppError::Internal("Stripe checkout session id missing".to_string()))?
        .to_string();
    let checkout_url = parsed
        .get("url")
        .and_then(|v| v.as_str())
        .ok_or_else(|| AppError::Internal("Stripe checkout url missing".to_string()))?
        .to_string();

    conn.execute(
        "INSERT INTO online_payment_sessions (org_id, invoice_id, provider, external_session_id, checkout_url, status, amount_minor, currency)
         VALUES (?, ?, 'stripe', ?, ?, 'pending', ?, ?)",
        [
            LibsqlValue::Integer(target.org_id),
            LibsqlValue::Integer(target.entity_id),
            LibsqlValue::Text(session_id.clone()),
            LibsqlValue::Text(checkout_url.clone()),
            LibsqlValue::Integer(balance_minor),
            LibsqlValue::Text(currency.to_ascii_uppercase()),
        ],
    )
    .await?;

    Ok(json!({
        "session_id": session_id,
        "checkout_url": checkout_url,
        "amount_minor": balance_minor,
        "currency": currency.to_ascii_uppercase()
    }))
}

fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut k_pad = [0u8; 64];
    if key.len() > 64 {
        let hashed = Sha256::digest(key);
        k_pad[..32].copy_from_slice(&hashed);
    } else {
        k_pad[..key.len()].copy_from_slice(key);
    }
    let mut i_pad = [0x36u8; 64];
    let mut o_pad = [0x5cu8; 64];
    for i in 0..64 {
        i_pad[i] ^= k_pad[i];
        o_pad[i] ^= k_pad[i];
    }
    let mut inner = Sha256::new();
    inner.update(i_pad);
    inner.update(msg);
    let inner_digest = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(o_pad);
    outer.update(inner_digest);
    let outer_digest = outer.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&outer_digest);
    out
}

pub fn compute_stripe_hmac_hex(secret: &str, ts: &str, raw_body: &[u8]) -> String {
    let mut signed = Vec::with_capacity(ts.len() + 1 + raw_body.len());
    signed.extend_from_slice(ts.as_bytes());
    signed.push(b'.');
    signed.extend_from_slice(raw_body);
    let mac = hmac_sha256(secret.as_bytes(), &signed);
    mac.iter().map(|b| format!("{:02x}", b)).collect()
}

pub fn verify_stripe_signature(secret: &str, sig_header: &str, raw_body: &[u8]) -> bool {
    let mut timestamp = None;
    let mut sigs: Vec<&str> = Vec::new();
    for part in sig_header.split(',') {
        let mut kv = part.trim().splitn(2, '=');
        if let (Some(k), Some(v)) = (kv.next(), kv.next()) {
            if k == "t" {
                timestamp = Some(v);
            } else if k == "v1" {
                sigs.push(v);
            }
        }
    }
    let Some(ts) = timestamp else {
        return false;
    };
    let mut signed_payload = Vec::with_capacity(ts.len() + 1 + raw_body.len());
    signed_payload.extend_from_slice(ts.as_bytes());
    signed_payload.push(b'.');
    signed_payload.extend_from_slice(raw_body);

    let expected = hmac_sha256(secret.as_bytes(), &signed_payload);
    let expected_hex: String = expected.iter().map(|b| format!("{:02x}", b)).collect();

    sigs.iter().any(|s| {
        s.len() == expected_hex.len()
            && s.bytes()
                .zip(expected_hex.bytes())
                .fold(0u8, |acc, (a, b)| acc | (a ^ b))
                == 0
    })
}

/// Maximum age (and clock skew) accepted for a signed Stripe webhook, matching Stripe's
/// recommended default tolerance. Older signatures are treated as replays.
pub const STRIPE_WEBHOOK_TOLERANCE_SECS: i64 = 300;

fn stripe_header_timestamp(sig_header: &str) -> Option<i64> {
    sig_header.split(',').find_map(|part| {
        let (k, v) = part.trim().split_once('=')?;
        if k == "t" {
            v.parse::<i64>().ok()
        } else {
            None
        }
    })
}

/// Decides whether an inbound Stripe webhook may be processed.
///
/// With a configured secret the `Stripe-Signature` header must verify and its timestamp must be
/// within `STRIPE_WEBHOOK_TOLERANCE_SECS` of `now_unix`. Without a secret the endpoint fails
/// closed, except in dev/test where unsigned local simulations stay possible.
pub fn authorize_stripe_webhook(
    configured_secret: Option<&str>,
    dev_or_test: bool,
    sig_header: Option<&str>,
    raw_body: &[u8],
    now_unix: i64,
) -> Result<(), AppError> {
    match configured_secret {
        Some(secret) => {
            let sig = sig_header.unwrap_or("");
            if !verify_stripe_signature(secret, sig, raw_body) {
                return Err(AppError::Unauthorized(
                    "Invalid Stripe signature".to_string(),
                ));
            }
            match stripe_header_timestamp(sig) {
                Some(ts) if (now_unix - ts).abs() <= STRIPE_WEBHOOK_TOLERANCE_SECS => Ok(()),
                _ => Err(AppError::Unauthorized(
                    "Stripe signature timestamp outside tolerance".to_string(),
                )),
            }
        }
        None if dev_or_test => Ok(()),
        None => Err(AppError::ServiceUnavailable(
            "Stripe webhook is not configured".to_string(),
        )),
    }
}

/// What a signed Stripe checkout event means for the matching `online_payment_sessions` row.
#[derive(Debug, PartialEq, Eq)]
pub enum StripeSessionDecision {
    /// Money has been captured: record the payment and complete the session.
    Settle,
    /// The session finished but the funds are not confirmed yet (delayed payment methods);
    /// a later `checkout.session.async_payment_succeeded` event settles it.
    AwaitingPayment,
}

/// Decides whether a checkout event may settle an invoice.
///
/// Settles only when Stripe reports `payment_status == "paid"` and the amount and currency Stripe
/// charged match what this session was created for. A missing `payment_status` counts as unpaid.
pub fn evaluate_stripe_session_event(
    obj: &JsonValue,
    expected_amount_minor: i64,
    expected_currency: &str,
) -> Result<StripeSessionDecision, AppError> {
    if obj.get("payment_status").and_then(|v| v.as_str()) != Some("paid") {
        return Ok(StripeSessionDecision::AwaitingPayment);
    }
    let amount_matches =
        obj.get("amount_total").and_then(|v| v.as_i64()) == Some(expected_amount_minor);
    let currency_matches = obj
        .get("currency")
        .and_then(|v| v.as_str())
        .is_some_and(|c| c.eq_ignore_ascii_case(expected_currency));
    if !amount_matches || !currency_matches {
        return Err(AppError::UnprocessableEntity(
            "Stripe amount or currency does not match the checkout session".to_string(),
        ));
    }
    Ok(StripeSessionDecision::Settle)
}

pub async fn handle_stripe_webhook(
    conn: &Connection,
    config: &Config,
    sig_header: Option<&str>,
    raw_body: &[u8],
) -> Result<JsonValue, AppError> {
    authorize_stripe_webhook(
        config.stripe_webhook_secret().as_deref(),
        config.is_dev_or_test_env(),
        sig_header,
        raw_body,
        chrono::Utc::now().timestamp(),
    )?;

    let event: JsonValue = serde_json::from_slice(raw_body)
        .map_err(|_| AppError::UnprocessableEntity("Invalid JSON webhook body".to_string()))?;
    let event_type = event.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if !matches!(
        event_type,
        "checkout.session.completed" | "checkout.session.async_payment_succeeded"
    ) {
        return Ok(json!({ "ignored": true, "event_type": event_type }));
    }

    let obj = event.pointer("/data/object").ok_or_else(|| {
        AppError::UnprocessableEntity("Missing checkout session object".to_string())
    })?;
    let session_id = obj.get("id").and_then(|v| v.as_str()).unwrap_or("");
    if session_id.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Missing session id".to_string(),
        ));
    }

    let mut s_rows = conn
        .query(
            "SELECT id, org_id, invoice_id, status, amount_minor, currency FROM online_payment_sessions WHERE external_session_id = ? LIMIT 1",
            [LibsqlValue::Text(session_id.to_string())],
        )
        .await?;
    let sr = match s_rows.next().await? {
        Some(r) => r,
        None => return Ok(json!({ "ignored": true, "reason": "unknown_session" })),
    };

    let sess_id = sr.get_value(0)?.as_integer().copied().unwrap_or(0);
    let org_id = sr.get_value(1)?.as_integer().copied().unwrap_or(0);
    let invoice_id = sr.get_value(2)?.as_integer().copied().unwrap_or(0);
    let sess_status = sr
        .get_value(3)?
        .as_text()
        .map(|s| s.to_string())
        .unwrap_or_default();
    let amount_minor = sr.get_value(4)?.as_integer().copied().unwrap_or(0);
    let currency = sr
        .get_value(5)?
        .as_text()
        .map(|s| s.to_string())
        .unwrap_or_else(|| "AED".to_string());
    while s_rows.next().await?.is_some() {}
    drop(s_rows);

    if sess_status == "completed" {
        return Ok(json!({ "idempotent": true, "session_id": session_id }));
    }

    if evaluate_stripe_session_event(obj, amount_minor, &currency)?
        == StripeSessionDecision::AwaitingPayment
    {
        return Ok(json!({
            "ignored": true,
            "reason": "awaiting_payment",
            "session_id": session_id
        }));
    }

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;

    // Re-check under the write lock: a concurrent delivery of the same event may have completed
    // this session between the unlocked read above and acquiring the transaction.
    let mut recheck = tx
        .query(
            "SELECT status FROM online_payment_sessions WHERE id = ?",
            [LibsqlValue::Integer(sess_id)],
        )
        .await?;
    let already_completed = match recheck.next().await? {
        Some(r) => r.get_value(0)?.as_text().map(|s| s == "completed") == Some(true),
        None => false,
    };
    while recheck.next().await?.is_some() {}
    drop(recheck);
    if already_completed {
        return Ok(json!({ "idempotent": true, "session_id": session_id }));
    }
    let inv = find_by_id(&tx, org_id, invoice_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    let invoice_currency = inv.get("currency").and_then(JsonValue::as_str).and_then(|value| crate::db::documents::normalize_currency(Some(value)));
    if invoice_currency.as_deref() != crate::db::documents::normalize_currency(Some(&currency)).as_deref() || amount_minor <= 0 {
        return Err(AppError::Conflict("The online payment currency or amount needs manual review.".into()));
    }
    let total_minor = inv.get("total_minor").and_then(JsonValue::as_i64).ok_or_else(|| AppError::Conflict("Invoice total requires review.".into()))?;
    let retention_minor = inv.get("retention_amount_minor").and_then(JsonValue::as_i64).unwrap_or(0);
    let cur_status = inv.get("status").and_then(JsonValue::as_str).unwrap_or("");
    let paid_before = get_paid_minor(&tx, org_id, invoice_id).await?;
    let credited_minor = get_credited_minor(&tx, org_id, invoice_id).await?;
    let exp = currency_exponent(Some(&currency));
    let available = total_minor.checked_sub(retention_minor).and_then(|value| value.checked_sub(credited_minor)).and_then(|value| value.checked_sub(paid_before)).ok_or_else(|| AppError::Conflict("Invoice balance requires review.".into()))?.max(0);
    let payable = crate::db::documents::PAYABLE_STATUSES.contains(&cur_status)
        && inv.get("archived_at").is_none_or(JsonValue::is_null);
    let applied_minor = if payable { amount_minor.min(available) } else { 0 };
    let unapplied_minor = amount_minor - applied_minor;
    let actual_amount = from_minor(applied_minor, exp);
    let payment_date = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let group = if unapplied_minor > 0 { Some(format!("stripe:{session_id}")) } else { None };

    // Preserve the full charge even when another payment, credit or status change
    // reduced the invoice balance while the customer was in checkout.
    tx.execute(
        "INSERT INTO invoice_payments (org_id, invoice_id, amount, amount_minor, payment_date, method, notes, meta_json, unapplied_minor, payment_group_id) VALUES (?, ?, ?, ?, ?, 'Stripe Card', ?, ?, ?, ?)",
        [LibsqlValue::Integer(org_id), LibsqlValue::Integer(invoice_id), LibsqlValue::Real(actual_amount), LibsqlValue::Integer(applied_minor), LibsqlValue::Text(payment_date.clone()), LibsqlValue::Text(format!("Stripe Checkout {}", session_id)), LibsqlValue::Text(json!({ "stripe_session_id": session_id }).to_string()), LibsqlValue::Integer(unapplied_minor), group.clone().map(LibsqlValue::Text).unwrap_or(LibsqlValue::Null)],
    ).await?;
    let payment_id = tx.last_insert_rowid();
    if group.is_some() && applied_minor > 0 {
        tx.execute("INSERT INTO payment_allocations (org_id, payment_id, invoice_id, amount_minor) VALUES (?, ?, ?, ?)", [org_id, payment_id, invoice_id, applied_minor]).await?;
    }
    if applied_minor > 0 {
        let (bal_m, new_status) = crate::db::documents::derive_invoice_state_with_credit(
            total_minor, retention_minor, credited_minor, paid_before + applied_minor, cur_status,
        );
        let bal_real = from_minor(bal_m, exp);
        tx.execute(
            "UPDATE documents SET balance_due = ?, balance_due_minor = ?, status = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
            [LibsqlValue::Real(bal_real), LibsqlValue::Integer(bal_m), LibsqlValue::Text(new_status), LibsqlValue::Integer(org_id), LibsqlValue::Integer(invoice_id)],
        ).await?;
    }
    emit_event_full(
        &tx, Some(org_id), "payment.recorded", Some("invoice_payments"), Some(invoice_id),
        Some(&json!({ "invoice_id": invoice_id, "payment_id": payment_id, "amount_minor": applied_minor, "unapplied_minor": unapplied_minor, "method": "Stripe Card", "stripe_session_id": session_id })), None,
    ).await?;

    tx.execute(
        "UPDATE online_payment_sessions SET status = 'completed', completed_at = datetime('now') WHERE id = ?",
        [LibsqlValue::Integer(sess_id)],
    )
    .await?;

    tx.commit().await?;

    Ok(json!({
        "processed": true,
        "invoice_id": invoice_id,
        "applied_minor": applied_minor,
        "unapplied_minor": unapplied_minor
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stripe_webhook_requires_valid_signature_when_secret_is_configured() {
        let secret = "whsec_test_123";
        let payload = br#"{"id":"evt_1","type":"checkout.session.completed"}"#;
        let now = 1_700_000_000_i64;
        let ts = now.to_string();
        let header = format!(
            "t={},v1={}",
            ts,
            compute_stripe_hmac_hex(secret, &ts, payload)
        );

        assert!(authorize_stripe_webhook(Some(secret), false, Some(&header), payload, now).is_ok());
        for sig in [None, Some(""), Some("t=1700000000,v1=deadbeef")] {
            assert!(matches!(
                authorize_stripe_webhook(Some(secret), true, sig, payload, now),
                Err(AppError::Unauthorized(_))
            ));
        }
    }

    #[test]
    fn stripe_webhook_rejects_stale_or_future_timestamps() {
        let secret = "whsec_test_123";
        let payload = br#"{"id":"evt_1","type":"checkout.session.completed"}"#;
        let signed_at = 1_700_000_000_i64;
        let ts = signed_at.to_string();
        let header = format!(
            "t={},v1={}",
            ts,
            compute_stripe_hmac_hex(secret, &ts, payload)
        );
        let ok = |now: i64| {
            authorize_stripe_webhook(Some(secret), false, Some(&header), payload, now).is_ok()
        };

        assert!(ok(signed_at));
        assert!(ok(signed_at + STRIPE_WEBHOOK_TOLERANCE_SECS));
        assert!(ok(signed_at - STRIPE_WEBHOOK_TOLERANCE_SECS));
        assert!(!ok(signed_at + STRIPE_WEBHOOK_TOLERANCE_SECS + 1));
        assert!(!ok(signed_at - STRIPE_WEBHOOK_TOLERANCE_SECS - 1));
    }

    #[test]
    fn stripe_session_event_settles_only_when_paid_and_amounts_match() {
        let paid = |status: &str, amount: i64, currency: &str| {
            json!({
                "id": "cs_1",
                "payment_status": status,
                "amount_total": amount,
                "currency": currency
            })
        };
        assert_eq!(
            evaluate_stripe_session_event(&paid("paid", 105_000, "aed"), 105_000, "AED").unwrap(),
            StripeSessionDecision::Settle
        );
        // Delayed payment methods finish the session before the funds arrive
        assert_eq!(
            evaluate_stripe_session_event(&paid("unpaid", 105_000, "aed"), 105_000, "AED").unwrap(),
            StripeSessionDecision::AwaitingPayment
        );
        // A missing payment_status counts as unpaid
        assert_eq!(
            evaluate_stripe_session_event(&json!({ "id": "cs_1" }), 105_000, "AED").unwrap(),
            StripeSessionDecision::AwaitingPayment
        );
        for bad in [
            paid("paid", 104_999, "aed"),
            paid("paid", 105_000, "usd"),
            json!({ "id": "cs_1", "payment_status": "paid" }),
        ] {
            assert!(matches!(
                evaluate_stripe_session_event(&bad, 105_000, "AED"),
                Err(AppError::UnprocessableEntity(_))
            ));
        }
    }

    #[test]
    fn stripe_webhook_fails_closed_without_secret_outside_dev() {
        let payload = br#"{"type":"checkout.session.completed"}"#;
        assert!(matches!(
            authorize_stripe_webhook(None, false, None, payload, 0),
            Err(AppError::ServiceUnavailable(_))
        ));
        assert!(authorize_stripe_webhook(None, true, None, payload, 0).is_ok());
    }

    #[test]
    fn stripe_signature_hmac_sha256_verifies_and_rejects_tamper() {
        let secret = "whsec_test_123";
        let payload = br#"{"id":"evt_1","type":"checkout.session.completed"}"#;
        let ts = "1700000000";
        let mut msg = Vec::new();
        msg.extend_from_slice(ts.as_bytes());
        msg.push(b'.');
        msg.extend_from_slice(payload);
        let mac = hmac_sha256(secret.as_bytes(), &msg);
        let hex: String = mac.iter().map(|b| format!("{:02x}", b)).collect();
        let header = format!("t={},v1={}", ts, hex);

        assert!(verify_stripe_signature(secret, &header, payload));
        assert!(!verify_stripe_signature(
            secret,
            &header,
            br#"{"tampered":true}"#
        ));
        assert!(!verify_stripe_signature("wrong_secret", &header, payload));
    }
}
