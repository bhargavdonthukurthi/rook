use base64::{Engine as _, engine::general_purpose};
use fernet::Fernet;
use lettre::message::{Attachment, Mailbox, MultiPart, SinglePart, header::ContentType};
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use libsql::{Connection, Value as LibsqlValue};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};
use sha2::{Digest, Sha256};

use crate::config::Config;
use crate::db::events::emit_event_full;
use crate::db::row::row_to_json;
use crate::error::AppError;
use crate::storage::ObjectStorage;

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct OrgEmailSettings {
    #[serde(default = "default_mode")]
    pub mode: String, // "platform" | "smtp"
    #[serde(default)]
    pub from_name: String,
    #[serde(default)]
    pub from_email: String,
    #[serde(default)]
    pub reply_to: String,
    #[serde(default)]
    pub smtp_host: String,
    #[serde(default = "default_smtp_port")]
    pub smtp_port: u16,
    #[serde(default)]
    pub smtp_username: String,
    #[serde(default)]
    pub smtp_use_tls: bool,
    #[serde(default, skip_serializing)]
    pub smtp_password: Option<String>,
    #[serde(default)]
    pub smtp_password_enc: Option<String>,
}

fn default_mode() -> String {
    "platform".to_string()
}

fn default_smtp_port() -> u16 {
    587
}

#[derive(Debug, Deserialize)]
pub struct SaveEmailSettingsPayload {
    pub mode: Option<String>,
    pub from_name: Option<String>,
    pub from_email: Option<String>,
    pub reply_to: Option<String>,
    pub smtp_host: Option<String>,
    pub smtp_port: Option<u16>,
    pub smtp_username: Option<String>,
    pub smtp_use_tls: Option<bool>,
    pub smtp_password: Option<String>,
    pub clear_smtp_password: Option<bool>,
}

pub struct SendEmailInput {
    pub org_id: i64,
    pub user_id: Option<i64>,
    pub entity_type: String,
    pub entity_id: i64,
    pub draft_id: Option<i64>,
    pub recipient_email: String,
    pub subject: String,
    pub text_body: String,
    pub html_body: Option<String>,
    pub attachment_storage_key: Option<String>,
    pub attachment_filename: Option<String>,
    pub idempotency_key: Option<String>,
}

fn smtp_fernet(config: &Config) -> Fernet {
    if let Ok(raw) = std::env::var("PII_ENCRYPTION_KEY").or_else(|_| std::env::var("ROOK_PII_KEYS"))
        && let Some(first) = raw.split(',').map(str::trim).find(|s| !s.is_empty())
        && let Some(f) = Fernet::new(first)
    {
        return f;
    }
    if let Some(ref backup_key) = config.backup_encryption_key
        && let Some(f) = Fernet::new(backup_key)
    {
        return f;
    }
    let digest = Sha256::digest(config.jwt_secret.as_bytes());
    let key = general_purpose::URL_SAFE.encode(digest);
    Fernet::new(&key).expect("derived 32-byte key must build valid Fernet")
}

fn seal_secret(config: &Config, secret: &str) -> String {
    smtp_fernet(config).encrypt(secret.as_bytes())
}

fn open_secret(config: &Config, token: &str) -> Option<String> {
    let bytes = smtp_fernet(config).decrypt(token).ok()?;
    String::from_utf8(bytes).ok()
}

pub fn validate_email_address(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || !trimmed.contains('@') || trimmed.starts_with('@') {
        return Err(AppError::UnprocessableEntity(
            "Valid recipient email address is required".to_string(),
        ));
    }
    let parts: Vec<&str> = trimmed.split('@').collect();
    if parts.len() != 2
        || !parts[1].contains('.')
        || parts[1].starts_with('.')
        || parts[1].ends_with('.')
    {
        return Err(AppError::UnprocessableEntity(
            "Valid recipient email address is required".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

async fn load_raw_email_settings(
    conn: &Connection,
    org_id: i64,
) -> Result<(OrgEmailSettings, String, Option<String>), AppError> {
    let mut rows = conn
        .query(
            "SELECT name, email, email_settings_json FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let r = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let org_name = r
        .get_value(0)?
        .as_text()
        .map(|s| s.to_string())
        .unwrap_or_default();
    let org_email = r
        .get_value(1)?
        .as_text()
        .map(|s| s.to_string())
        .filter(|s| !s.trim().is_empty());
    let raw_json = r
        .get_value(2)?
        .as_text()
        .map(|s| s.to_string())
        .unwrap_or_else(|| "{}".to_string());
    let mut parsed: OrgEmailSettings = serde_json::from_str(&raw_json).unwrap_or_default();
    if parsed.mode != "smtp" {
        parsed.mode = "platform".to_string();
    }
    if parsed.smtp_port == 0 {
        parsed.smtp_port = 587;
    }
    Ok((parsed, org_name, org_email))
}

pub async fn get_org_email_settings(conn: &Connection, org_id: i64) -> Result<JsonValue, AppError> {
    let (settings, org_name, org_email) = load_raw_email_settings(conn, org_id).await?;
    let has_password = settings
        .smtp_password_enc
        .as_deref()
        .is_some_and(|s| !s.is_empty());
    Ok(json!({
        "mode": settings.mode,
        "from_name": if settings.from_name.is_empty() { org_name } else { settings.from_name },
        "from_email": settings.from_email,
        "reply_to": if settings.reply_to.is_empty() { org_email.unwrap_or_default() } else { settings.reply_to },
        "smtp_host": settings.smtp_host,
        "smtp_port": settings.smtp_port,
        "smtp_username": settings.smtp_username,
        "smtp_use_tls": settings.smtp_use_tls,
        "has_smtp_password": has_password
    }))
}

pub async fn save_org_email_settings(
    conn: &Connection,
    config: &Config,
    org_id: i64,
    user_id: i64,
    payload: SaveEmailSettingsPayload,
) -> Result<JsonValue, AppError> {
    let (mut current, _, _) = load_raw_email_settings(conn, org_id).await?;
    if let Some(mode) = payload.mode {
        if mode != "platform" && mode != "smtp" {
            return Err(AppError::UnprocessableEntity(
                "mode must be 'platform' or 'smtp'".to_string(),
            ));
        }
        current.mode = mode;
    }
    if let Some(v) = payload.from_name {
        current.from_name = v.trim().to_string();
    }
    if let Some(v) = payload.from_email {
        let trimmed = v.trim();
        if !trimmed.is_empty() {
            validate_email_address(trimmed)?;
        }
        current.from_email = trimmed.to_string();
    }
    if let Some(v) = payload.reply_to {
        let trimmed = v.trim();
        if !trimmed.is_empty() {
            validate_email_address(trimmed)?;
        }
        current.reply_to = trimmed.to_string();
    }
    if let Some(v) = payload.smtp_host {
        current.smtp_host = v.trim().to_string();
    }
    if let Some(p) = payload.smtp_port {
        if p == 0 {
            return Err(AppError::UnprocessableEntity(
                "SMTP port must be greater than 0".to_string(),
            ));
        }
        current.smtp_port = p;
    }
    if let Some(v) = payload.smtp_username {
        current.smtp_username = v.trim().to_string();
    }
    if let Some(tls) = payload.smtp_use_tls {
        current.smtp_use_tls = tls;
    }
    if payload.clear_smtp_password.unwrap_or(false) {
        current.smtp_password_enc = None;
    } else if let Some(pw) = payload.smtp_password
        && !pw.is_empty()
    {
        current.smtp_password_enc = Some(seal_secret(config, &pw));
    }

    if current.mode == "smtp" && current.smtp_host.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "SMTP host is required when custom SMTP mode is active".to_string(),
        ));
    }

    let serialized = serde_json::to_string(&json!({
        "mode": current.mode,
        "from_name": current.from_name,
        "from_email": current.from_email,
        "reply_to": current.reply_to,
        "smtp_host": current.smtp_host,
        "smtp_port": current.smtp_port,
        "smtp_username": current.smtp_username,
        "smtp_use_tls": current.smtp_use_tls,
        "smtp_password_enc": current.smtp_password_enc,
    }))
    .unwrap_or_else(|_| "{}".to_string());

    conn.execute(
        "UPDATE orgs SET email_settings_json = ?, updated_at = datetime('now') WHERE id = ?",
        [LibsqlValue::Text(serialized), LibsqlValue::Integer(org_id)],
    )
    .await?;

    emit_event_full(
        conn,
        Some(org_id),
        "org.email_settings_changed",
        Some("orgs"),
        Some(org_id),
        Some(&json!({ "mode": current.mode })),
        Some(user_id),
    )
    .await?;

    get_org_email_settings(conn, org_id).await
}

async fn insert_delivery_row(
    conn: &Connection,
    input: &SendEmailInput,
    provider: &str,
    provider_message_id: Option<&str>,
    status: &str,
    error_message: Option<&str>,
) -> Result<JsonValue, AppError> {
    let sent_at = if status == "sent" {
        Some(chrono::Utc::now().to_rfc3339())
    } else {
        None
    };

    conn.execute(
        "INSERT INTO email_deliveries (
            org_id, entity_type, entity_id, draft_id, recipient_email, subject,
            provider, provider_message_id, status, error_message, sent_at, created_by_user_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            LibsqlValue::Integer(input.org_id),
            LibsqlValue::Text(input.entity_type.clone()),
            LibsqlValue::Integer(input.entity_id),
            input
                .draft_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(input.recipient_email.clone()),
            LibsqlValue::Text(input.subject.clone()),
            LibsqlValue::Text(provider.to_string()),
            provider_message_id
                .map(|s| LibsqlValue::Text(s.to_string()))
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(status.to_string()),
            error_message
                .map(|s| LibsqlValue::Text(s.to_string()))
                .unwrap_or(LibsqlValue::Null),
            sent_at.map(LibsqlValue::Text).unwrap_or(LibsqlValue::Null),
            input
                .user_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
        ],
    )
    .await?;

    let id = conn.last_insert_rowid();
    let mut rows = conn
        .query(
            "SELECT * FROM email_deliveries WHERE id = ?",
            [LibsqlValue::Integer(id)],
        )
        .await?;
    let row = rows
        .next()
        .await?
        .ok_or_else(|| AppError::Internal("Inserted delivery row missing".to_string()))?;
    row_to_json(&row)
}

async fn send_via_smtp(
    settings: &OrgEmailSettings,
    config: &Config,
    from_addr: &str,
    from_name: &str,
    reply_to: Option<&str>,
    recipient: &str,
    subject: &str,
    text_body: &str,
    attachment: Option<(String, Vec<u8>)>,
) -> Result<String, AppError> {
    let from_mb: Mailbox = format!("{} <{}>", from_name.replace(['<', '>'], ""), from_addr)
        .parse()
        .map_err(|_| AppError::UnprocessableEntity("Invalid sender email".to_string()))?;
    let to_mb: Mailbox = recipient
        .parse()
        .map_err(|_| AppError::UnprocessableEntity("Invalid recipient email".to_string()))?;

    let mut builder = Message::builder().from(from_mb).to(to_mb).subject(subject);

    if let Some(rt) = reply_to
        && !rt.trim().is_empty()
        && let Ok(rt_mb) = rt.trim().parse::<Mailbox>()
    {
        builder = builder.reply_to(rt_mb);
    }

    let message = if let Some((filename, bytes)) = attachment {
        let ct = ContentType::parse("application/pdf").unwrap_or(ContentType::TEXT_PLAIN);
        builder
            .multipart(
                MultiPart::mixed()
                    .singlepart(SinglePart::plain(text_body.to_string()))
                    .singlepart(Attachment::new(filename).body(bytes, ct)),
            )
            .map_err(|e| AppError::Internal(format!("SMTP MIME build failed: {}", e)))?
    } else {
        builder
            .body(text_body.to_string())
            .map_err(|e| AppError::Internal(format!("SMTP message build failed: {}", e)))?
    };

    let transport = if settings.smtp_use_tls {
        let mut t = AsyncSmtpTransport::<Tokio1Executor>::relay(&settings.smtp_host)
            .map_err(|e| AppError::ServiceUnavailable(format!("SMTP connection error: {}", e)))?
            .port(settings.smtp_port);
        if !settings.smtp_username.is_empty()
            && let Some(ref enc) = settings.smtp_password_enc
            && let Some(pw) = open_secret(config, enc)
        {
            t = t.credentials(Credentials::new(settings.smtp_username.clone(), pw));
        }
        t.build()
    } else {
        let mut t = AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&settings.smtp_host)
            .port(settings.smtp_port);
        if !settings.smtp_username.is_empty()
            && let Some(ref enc) = settings.smtp_password_enc
            && let Some(pw) = open_secret(config, enc)
        {
            t = t.credentials(Credentials::new(settings.smtp_username.clone(), pw));
        }
        t.build()
    };

    transport
        .send(message)
        .await
        .map_err(|e| AppError::ServiceUnavailable(format!("SMTP send failed: {}", e)))?;

    Ok(format!("smtp-{}", uuid::Uuid::new_v4()))
}

#[allow(clippy::too_many_arguments)]
async fn send_via_resend(
    base_url: &str,
    api_key: &str,
    from: &str,
    reply_to: Option<&str>,
    to: &str,
    subject: &str,
    text: &str,
    html: Option<&str>,
    attachment: Option<(String, Vec<u8>)>,
    idempotency_key: Option<&str>,
) -> Result<String, AppError> {
    let mut payload = json!({
        "from": from,
        "to": [to],
        "subject": subject,
        "text": text
    });
    if let Some(h) = html {
        payload["html"] = json!(h);
    }
    if let Some(rt) = reply_to
        && !rt.trim().is_empty()
    {
        payload["reply_to"] = json!(rt.trim());
    }
    if let Some((filename, bytes)) = attachment {
        payload["attachments"] = json!([{
            "filename": filename,
            "content": general_purpose::STANDARD.encode(bytes)
        }]);
    }

    let client = Client::new();
    let url = format!("{}/emails", base_url.trim_end_matches('/'));
    let mut req = client
        .post(&url)
        .header("Authorization", format!("Bearer {}", api_key))
        .header("Content-Type", "application/json");
    if let Some(idem) = idempotency_key {
        req = req.header("Idempotency-Key", idem);
    }
    let resp = req
        .body(serde_json::to_vec(&payload).unwrap_or_default())
        .send()
        .await
        .map_err(|e| AppError::ServiceUnavailable(format!("Resend network error: {}", e)))?;

    let status = resp.status();
    let body_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let code = status.as_u16();
        let detail = if code == 401 || code == 403 {
            format!("Resend authentication failed ({status}): verify RESEND_API_KEY")
        } else if code == 400 || code == 422 {
            format!("Resend rejected sender or payload ({status}): {body_text}")
        } else {
            format!("Resend rejected email ({status}): {body_text}")
        };
        return Err(AppError::ServiceUnavailable(detail));
    }
    let parsed: JsonValue = serde_json::from_str(&body_text).unwrap_or(json!({}));
    Ok(parsed
        .get("id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("resend-{}", uuid::Uuid::new_v4())))
}

#[allow(clippy::too_many_arguments)]
async fn send_via_postmark(
    base_url: &str,
    token: &str,
    from: &str,
    reply_to: Option<&str>,
    to: &str,
    subject: &str,
    text: &str,
    html: Option<&str>,
    attachment: Option<(String, Vec<u8>)>,
) -> Result<String, AppError> {
    let mut payload = json!({
        "From": from,
        "To": to,
        "Subject": subject,
        "TextBody": text,
        "MessageStream": "outbound"
    });
    if let Some(h) = html {
        payload["HtmlBody"] = json!(h);
    }
    if let Some(rt) = reply_to
        && !rt.trim().is_empty()
    {
        payload["ReplyTo"] = json!(rt.trim());
    }
    if let Some((filename, bytes)) = attachment {
        payload["Attachments"] = json!([{
            "Name": filename,
            "Content": general_purpose::STANDARD.encode(bytes),
            "ContentType": "application/pdf"
        }]);
    }

    let client = Client::new();
    let url = format!("{}/email", base_url.trim_end_matches('/'));
    let resp = client
        .post(&url)
        .header("X-Postmark-Server-Token", token)
        .header("Accept", "application/json")
        .header("Content-Type", "application/json")
        .body(serde_json::to_vec(&payload).unwrap_or_default())
        .send()
        .await
        .map_err(|e| AppError::ServiceUnavailable(format!("Postmark network error: {}", e)))?;

    let status = resp.status();
    let body_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let code = status.as_u16();
        let detail = if code == 401 || code == 403 {
            format!("Postmark authentication failed ({status}): verify POSTMARK_SERVER_TOKEN")
        } else if code == 422 {
            format!("Postmark rejected sender or payload ({status}): {body_text}")
        } else {
            format!("Postmark rejected email ({status}): {body_text}")
        };
        return Err(AppError::ServiceUnavailable(detail));
    }
    let parsed: JsonValue = serde_json::from_str(&body_text).unwrap_or(json!({}));
    Ok(parsed
        .get("MessageID")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("postmark-{}", uuid::Uuid::new_v4())))
}

pub async fn send_org_email(
    conn: &Connection,
    config: &Config,
    storage: &ObjectStorage,
    input: SendEmailInput,
) -> Result<JsonValue, AppError> {
    let recipient = validate_email_address(&input.recipient_email)?;
    let (settings, org_name, org_email) = load_raw_email_settings(conn, input.org_id).await?;
    let idempotency_key = input
        .idempotency_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|k| {
            let truncated: String = k.chars().take(200).collect();
            format!("solohq-org-{}-{}", input.org_id, truncated)
        })
        .or_else(|| {
            input
                .draft_id
                .map(|d| format!("solohq-org-{}-draft-{d}", input.org_id))
        })
        .unwrap_or_else(|| {
            format!(
                "solohq-org-{}-{}-{}-{}",
                input.org_id,
                input.entity_type,
                input.entity_id,
                uuid::Uuid::new_v4()
            )
        });
    let from_name = if settings.from_name.is_empty() {
        if org_name.is_empty() {
            "SoloHQ".to_string()
        } else {
            org_name.clone()
        }
    } else {
        settings.from_name.clone()
    };
    let from_addr = if !settings.from_email.is_empty() {
        settings.from_email.clone()
    } else if let Some(cfg_from) = config.email_from_address() {
        cfg_from
    } else if let Some(ref oe) = org_email {
        oe.clone()
    } else {
        "no-reply@solohq.local".to_string()
    };
    let reply_to = if !settings.reply_to.is_empty() {
        Some(settings.reply_to.clone())
    } else {
        org_email
    };
    let formatted_from = format!("{} <{}>", from_name.replace(['<', '>'], ""), from_addr);

    let mut attachment: Option<(String, Vec<u8>)> = None;
    if let Some(ref key) = input.attachment_storage_key
        && !key.trim().is_empty()
        && storage.configured()
        && let Ok((bytes, _ct)) = storage.download(key).await
    {
        let fname = input
            .attachment_filename
            .clone()
            .unwrap_or_else(|| "document.pdf".to_string());
        attachment = Some((fname, bytes));
    }

    let (provider_name, send_result) = if settings.mode == "smtp" && !settings.smtp_host.is_empty()
    {
        (
            "smtp",
            send_via_smtp(
                &settings,
                config,
                &from_addr,
                &from_name,
                reply_to.as_deref(),
                &recipient,
                &input.subject,
                &input.text_body,
                attachment,
            )
            .await,
        )
    } else if let Some(resend_key) = config.resend_api_key() {
        (
            "resend",
            send_via_resend(
                &config.resend_api_base_url(),
                &resend_key,
                &formatted_from,
                reply_to.as_deref(),
                &recipient,
                &input.subject,
                &input.text_body,
                input.html_body.as_deref(),
                attachment,
                Some(&idempotency_key),
            )
            .await,
        )
    } else if let Some(postmark_tok) = config.postmark_server_token() {
        (
            "postmark",
            send_via_postmark(
                &config.postmark_api_base_url(),
                &postmark_tok,
                &formatted_from,
                reply_to.as_deref(),
                &recipient,
                &input.subject,
                &input.text_body,
                input.html_body.as_deref(),
                attachment,
            )
            .await,
        )
    } else if config.is_dev_or_test_env() {
        ("dev_sandbox", Ok(format!("dev-{}", uuid::Uuid::new_v4())))
    } else {
        (
            "unconfigured",
            Err(AppError::ServiceUnavailable(
                "No outbound email provider configured (set custom SMTP in Org Settings or RESEND_API_KEY / POSTMARK_SERVER_TOKEN)".to_string(),
            )),
        )
    };

    let clean_input = SendEmailInput {
        recipient_email: recipient,
        ..input
    };

    match send_result {
        Ok(msg_id) => {
            let delivery = insert_delivery_row(
                conn,
                &clean_input,
                provider_name,
                Some(&msg_id),
                "sent",
                None,
            )
            .await?;

            if clean_input.entity_type == "document" {
                let _ = add_document_follow_up(
                    conn,
                    clean_input.org_id,
                    clean_input.user_id,
                    clean_input.entity_id,
                    "email",
                    &format!(
                        "Sent email '{}' to {}",
                        clean_input.subject, clean_input.recipient_email
                    ),
                )
                .await;
            }

            let _ = emit_event_full(
                conn,
                Some(clean_input.org_id),
                "email.sent",
                Some(&clean_input.entity_type),
                Some(clean_input.entity_id),
                Some(&json!({
                    "provider": provider_name,
                    "recipient": clean_input.recipient_email,
                    "subject": clean_input.subject,
                    "provider_message_id": msg_id
                })),
                clean_input.user_id,
            )
            .await;

            Ok(delivery)
        }
        Err(err) => {
            let msg = err.to_string();
            let _ = insert_delivery_row(
                conn,
                &clean_input,
                provider_name,
                None,
                "failed",
                Some(&msg),
            )
            .await;
            let _ = emit_event_full(
                conn,
                Some(clean_input.org_id),
                "email.failed",
                Some(&clean_input.entity_type),
                Some(clean_input.entity_id),
                Some(&json!({
                    "provider": provider_name,
                    "recipient": clean_input.recipient_email,
                    "error": msg
                })),
                clean_input.user_id,
            )
            .await;
            Err(err)
        }
    }
}

pub async fn list_document_deliveries(
    conn: &Connection,
    org_id: i64,
    document_id: i64,
) -> Result<Vec<JsonValue>, AppError> {
    let mut rows = conn
        .query(
            "SELECT * FROM email_deliveries WHERE org_id = ? AND entity_type = 'document' AND entity_id = ? ORDER BY id DESC LIMIT 100",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(document_id)],
        )
        .await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

pub async fn list_document_follow_ups(
    conn: &Connection,
    org_id: i64,
    document_id: i64,
) -> Result<Vec<JsonValue>, AppError> {
    let mut rows = conn
        .query(
            "SELECT f.*, COALESCE(NULLIF(u.display_name, ''), u.username, 'System') AS actor_name \
             FROM document_follow_ups f \
             LEFT JOIN users u ON u.id = f.created_by_user_id \
             WHERE f.org_id = ? AND f.document_id = ? ORDER BY f.id DESC LIMIT 100",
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

pub async fn add_document_follow_up(
    conn: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    document_id: i64,
    channel: &str,
    note: &str,
) -> Result<JsonValue, AppError> {
    let ch = channel.trim();
    if ch.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Follow-up channel is required".to_string(),
        ));
    }
    let trimmed_note = note.trim();
    if trimmed_note.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Follow-up note cannot be empty".to_string(),
        ));
    }

    conn.execute(
        "INSERT INTO document_follow_ups (org_id, document_id, channel, note, created_by_user_id) VALUES (?, ?, ?, ?, ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(document_id),
            LibsqlValue::Text(ch.to_string()),
            LibsqlValue::Text(trimmed_note.to_string()),
            user_id.map(LibsqlValue::Integer).unwrap_or(LibsqlValue::Null),
        ],
    )
    .await?;
    let id = conn.last_insert_rowid();

    let _ = emit_event_full(
        conn,
        Some(org_id),
        "document.follow_up_logged",
        Some("documents"),
        Some(document_id),
        Some(&json!({ "channel": ch })),
        user_id,
    )
    .await;

    let mut rows = conn
        .query(
            "SELECT f.*, COALESCE(NULLIF(u.display_name, ''), u.username, 'System') AS actor_name \
             FROM document_follow_ups f LEFT JOIN users u ON u.id = f.created_by_user_id WHERE f.id = ?",
            [LibsqlValue::Integer(id)],
        )
        .await?;
    let r = rows
        .next()
        .await?
        .ok_or_else(|| AppError::Internal("Follow-up row missing".to_string()))?;
    row_to_json(&r)
}

/// Decides whether an inbound email-provider webhook may be processed.
///
/// With a configured secret the caller must present the same value (constant-time compare).
/// Without one the endpoint fails closed, except in dev/test where it stays open so local
/// provider simulations keep working.
pub fn authorize_email_webhook(
    configured_secret: Option<&str>,
    dev_or_test: bool,
    presented: Option<&str>,
) -> Result<(), AppError> {
    match configured_secret {
        Some(secret) => {
            let presented = presented.unwrap_or("");
            let equal = presented.len() == secret.len()
                && presented
                    .bytes()
                    .zip(secret.bytes())
                    .fold(0u8, |acc, (a, b)| acc | (a ^ b))
                    == 0;
            if equal {
                Ok(())
            } else {
                Err(AppError::Unauthorized(
                    "Invalid email webhook token".to_string(),
                ))
            }
        }
        None if dev_or_test => Ok(()),
        None => Err(AppError::ServiceUnavailable(
            "Email webhook is not configured".to_string(),
        )),
    }
}

pub async fn handle_email_webhook(
    conn: &Connection,
    provider: &str,
    payload: &JsonValue,
) -> Result<bool, AppError> {
    let (msg_id, next_status) = if provider == "resend" {
        let evt_type = payload.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let data = payload.get("data").unwrap_or(payload);
        let id = data.get("email_id").and_then(|v| v.as_str()).unwrap_or("");
        let st = match evt_type {
            "email.delivered" => "delivered",
            "email.bounced" | "email.complained" => "bounced",
            "email.delivery_delayed" => "sent",
            _ => "",
        };
        (id, st)
    } else if provider == "postmark" {
        let rec_type = payload
            .get("RecordType")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let id = payload
            .get("MessageID")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let st = match rec_type {
            "Delivery" => "delivered",
            "Bounce" | "SpamComplaint" => "bounced",
            _ => "",
        };
        (id, st)
    } else {
        ("", "")
    };

    if msg_id.is_empty() || next_status.is_empty() {
        return Ok(false);
    }

    let updated = conn
        .execute(
            "UPDATE email_deliveries SET status = ?, delivered_at = CASE WHEN ? = 'delivered' THEN COALESCE(delivered_at, datetime('now')) ELSE delivered_at END WHERE provider_message_id = ?",
            [
                LibsqlValue::Text(next_status.to_string()),
                LibsqlValue::Text(next_status.to_string()),
                LibsqlValue::Text(msg_id.to_string()),
            ],
        )
        .await?;

    Ok(updated > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn email_webhook_requires_matching_token_when_secret_is_configured() {
        assert!(authorize_email_webhook(Some("s3cret"), false, Some("s3cret")).is_ok());
        assert!(authorize_email_webhook(Some("s3cret"), true, Some("s3cret")).is_ok());
        for presented in [
            None,
            Some(""),
            Some("wrong"),
            Some("s3cret-extra"),
            Some("s3cre"),
        ] {
            assert!(matches!(
                authorize_email_webhook(Some("s3cret"), true, presented),
                Err(AppError::Unauthorized(_))
            ));
        }
    }

    #[test]
    fn email_webhook_fails_closed_without_secret_outside_dev() {
        assert!(matches!(
            authorize_email_webhook(None, false, None),
            Err(AppError::ServiceUnavailable(_))
        ));
        assert!(matches!(
            authorize_email_webhook(None, false, Some("anything")),
            Err(AppError::ServiceUnavailable(_))
        ));
        assert!(authorize_email_webhook(None, true, None).is_ok());
    }

    #[test]
    fn seal_and_open_smtp_password_roundtrips() {
        let cfg = Config {
            database_url: String::new(),
            database_token: String::new(),
            local_db_path: None,
            port: 8081,
            rust_log: "info".to_string(),
            jwt_secret: "unit-test-secret".to_string(),
            jwt_issuer: "rook".to_string(),
            jwt_audience: "rook".to_string(),
            oci_par_url: None,
            backup_encryption_key: None,
        };
        let sealed = seal_secret(&cfg, "my-smtp-secret");
        assert_ne!(sealed, "my-smtp-secret");
        assert_eq!(
            open_secret(&cfg, &sealed).as_deref(),
            Some("my-smtp-secret")
        );
    }
}
