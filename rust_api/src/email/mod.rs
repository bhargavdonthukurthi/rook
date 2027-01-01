use base64::{Engine as _, engine::general_purpose};
use fernet::Fernet;
use lettre::message::{Attachment, Mailbox, MultiPart, SinglePart, header::ContentType};
use lettre::transport::smtp::authentication::Credentials;
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use libsql::{Connection, Value as LibsqlValue};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};
use sha2::{Digest, Sha256};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use crate::config::Config;
use crate::db::events::emit_event_full;
use crate::db::row::row_to_json;
use crate::error::AppError;
use crate::rate_limit::RateLimiter;
use crate::storage::ObjectStorage;

pub mod document;
pub mod renderer;

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct OrgEmailSettings {
    #[serde(default = "default_mode")]
    pub mode: String, // "platform" | "resend" | "smtp"
    #[serde(default)]
    pub from_name: String,
    #[serde(default)]
    pub from_email: String,
    #[serde(default)]
    pub reply_to: String,
    #[serde(default)]
    pub purpose_senders: Option<JsonValue>,
    #[serde(default)]
    pub resend_api_key_enc: Option<String>,
    #[serde(default)]
    pub smtp_host: String,
    #[serde(default = "default_smtp_port")]
    pub smtp_port: u16,
    #[serde(default)]
    pub smtp_username: String,
    #[serde(default)]
    pub smtp_use_tls: bool,
    #[serde(default)]
    pub smtp_encryption: Option<String>, // "starttls" | "smtps" | "none"
    #[serde(default, skip_serializing)]
    pub smtp_password: Option<String>,
    #[serde(default)]
    pub smtp_password_enc: Option<String>,
    #[serde(default)]
    pub config_version: u64,
    #[serde(default)]
    pub last_test_sent_at: Option<String>,
    #[serde(default)]
    pub last_test_error: Option<String>,
    #[serde(default)]
    pub last_test_fingerprint: Option<String>,
}

fn default_mode() -> String {
    "platform".to_string()
}

fn default_smtp_port() -> u16 {
    587
}

fn resolved_smtp_encryption(settings: &OrgEmailSettings) -> &'static str {
    match settings.smtp_encryption.as_deref() {
        Some("smtps") => "smtps",
        Some("none") => "none",
        Some("starttls") => "starttls",
        _ => {
            if settings.smtp_use_tls {
                if settings.smtp_port == 465 {
                    "smtps"
                } else {
                    "starttls"
                }
            } else {
                "none"
            }
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct SaveEmailSettingsPayload {
    pub mode: Option<String>,
    pub from_name: Option<String>,
    pub from_email: Option<String>,
    pub reply_to: Option<String>,
    pub purpose_senders: Option<JsonValue>,
    pub resend_api_key: Option<String>,
    pub clear_resend_api_key: Option<bool>,
    pub smtp_host: Option<String>,
    pub smtp_port: Option<u16>,
    pub smtp_username: Option<String>,
    pub smtp_use_tls: Option<bool>,
    pub smtp_encryption: Option<String>,
    pub smtp_password: Option<String>,
    pub clear_smtp_password: Option<bool>,
    pub reset_to_platform: Option<bool>,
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
    pub sender_purpose: Option<renderer::EmailPurpose>,
    pub template_id: Option<i64>,
    pub template_version: Option<i64>,
    pub template_key: Option<String>,
    pub rendered_snapshot: Option<(String, String, String)>,
    pub attachment_refs_json: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct EmailTemplateUpdatePayload {
    pub subject_template: String,
    pub preheader_template: String,
    pub message_template: String,
}

#[derive(Deserialize, Default)]
pub struct EmailTemplatePreviewPayload {
    #[serde(default)]
    pub variables: renderer::EmailTemplateVariables,
    #[serde(default)]
    pub subject_template: Option<String>,
    #[serde(default)]
    pub preheader_template: Option<String>,
    #[serde(default)]
    pub message_template: Option<String>,
    #[serde(default)]
    pub document_id: Option<i64>,
    #[serde(default)]
    pub statement_client_id: Option<i64>,
    #[serde(default)]
    pub recipient_email: Option<String>,
    #[serde(default)]
    pub include_portal_link: bool,
    #[serde(default)]
    pub allow_payment: bool,
    #[serde(default)]
    pub existing_portal_url: Option<String>,
    #[serde(default)]
    pub expected_template_version: Option<i64>,
    #[serde(default)]
    pub cta_label: Option<String>,
    #[serde(default)]
    pub closing_content: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateEmailTemplatePayload {
    pub name: String,
    pub description: Option<String>,
    pub purpose: String,
    #[serde(default)]
    pub compatible_document_types: Vec<String>,
    pub subject: String,
    pub preheader: String,
    pub message: String,
    #[serde(default)]
    pub cta_label: String,
    #[serde(default)]
    pub closing_content: String,
    #[serde(default)]
    pub variable_refs: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateEmailTemplatePayload {
    pub name: Option<String>,
    pub description: Option<String>,
    pub subject: Option<String>,
    pub preheader: Option<String>,
    pub message: Option<String>,
    pub cta_label: Option<String>,
    pub closing_content: Option<String>,
    pub variable_refs: Option<Vec<String>>,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct DuplicateEmailTemplatePayload {
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct SetEmailTemplateDefaultPayload {
    pub template_id: i64,
}

fn primary_credential_fernets(config: &Config) -> Result<Vec<Fernet>, AppError> {
    let mut keys = Vec::new();
    if let Ok(raw) = std::env::var("PII_ENCRYPTION_KEY").or_else(|_| std::env::var("ROOK_PII_KEYS"))
    {
        let trimmed_raw = raw.trim();
        if !trimmed_raw.is_empty() {
            for part in trimmed_raw
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let f = Fernet::new(part).ok_or_else(|| {
                    AppError::ServiceUnavailable(
                        "Invalid PII_ENCRYPTION_KEY configuration for email credential encryption"
                            .to_string(),
                    )
                })?;
                keys.push(f);
            }
        }
    }
    if !keys.is_empty() {
        return Ok(keys);
    }
    if !config.is_dev_or_test_env() {
        return Err(AppError::ServiceUnavailable(
            "PII_ENCRYPTION_KEY must be configured in production to store email credentials"
                .to_string(),
        ));
    }
    let digest = Sha256::digest(config.jwt_secret.as_bytes());
    let key = general_purpose::URL_SAFE.encode(digest);
    Ok(vec![
        Fernet::new(&key).expect("derived 32-byte key must build valid Fernet"),
    ])
}

fn legacy_backup_fernet(config: &Config) -> Option<Fernet> {
    config
        .backup_encryption_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(Fernet::new)
}

pub(crate) fn seal_secret(config: &Config, secret: &str) -> Result<String, AppError> {
    let fernets = primary_credential_fernets(config)?;
    Ok(fernets[0].encrypt(secret.as_bytes()))
}

pub(crate) fn open_secret(config: &Config, token: &str) -> Option<String> {
    if let Ok(fernets) = primary_credential_fernets(config) {
        for f in fernets {
            if let Ok(bytes) = f.decrypt(token)
                && let Ok(text) = String::from_utf8(bytes)
            {
                return Some(text);
            }
        }
    }
    // Controlled legacy decryption path for credentials previously sealed with BACKUP_ENCRYPTION_KEY
    if let Some(backup_f) = legacy_backup_fernet(config)
        && let Ok(bytes) = backup_f.decrypt(token)
        && let Ok(text) = String::from_utf8(bytes)
    {
        return Some(text);
    }
    None
}

fn seal_snapshot(config: &Config, snapshot: &str) -> Option<String> {
    primary_credential_fernets(config).ok().and_then(|fernets| {
        fernets
            .first()
            .map(|fernet| fernet.encrypt(snapshot.as_bytes()))
    })
}

fn redact_snapshot(snapshot: &str) -> String {
    let mut cleaned = snapshot.to_string();
    for key in [
        "token",
        "code",
        "otp",
        "password_reset",
        "payment_token",
        "session",
    ] {
        let patterns = [format!("?{key}="), format!("&{key}="), format!("{key}=")];
        for pattern in patterns {
            const REDACTED: &str = "[REDACTED]";
            let mut search_from = 0;
            while let Some(offset) = cleaned[search_from..].find(&pattern) {
                let value_start = search_from + offset + pattern.len();
                let value_end = cleaned[value_start..]
                    .find(|ch: char| ch.is_whitespace() || ch == '&' || ch == '"' || ch == '<')
                    .map(|offset| value_start + offset)
                    .unwrap_or(cleaned.len());
                cleaned.replace_range(value_start..value_end, REDACTED);
                search_from = value_start + REDACTED.len();
            }
        }
    }
    cleaned
}

fn sanitize_provider_error(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let mut redacted_tokens = Vec::new();
    let mut prev_auth = false;
    for word in cleaned.split_whitespace() {
        let lower = word.to_ascii_lowercase();
        let has_url_creds = (lower.starts_with("http://")
            || lower.starts_with("https://")
            || lower.starts_with("smtp://")
            || lower.starts_with("smtps://"))
            && word.contains('@')
            && word
                .split("://")
                .nth(1)
                .is_some_and(|rest| rest.split('@').next().is_some_and(|u| u.contains(':')));
        if prev_auth
            || has_url_creds
            || word.starts_with("re_")
            || word.starts_with("pm_")
            || lower.starts_with("x-postmark-server-token")
            || lower.starts_with("authorization:")
        {
            redacted_tokens.push("[REDACTED]");
        } else {
            redacted_tokens.push(word);
        }
        prev_auth = lower == "bearer" || lower == "basic";
    }
    let joined = redacted_tokens.join(" ");
    let truncated: String = joined.chars().take(400).collect();
    if truncated.is_empty() {
        "Email provider request failed".to_string()
    } else {
        truncated
    }
}

fn short_error_ref() -> String {
    uuid::Uuid::new_v4().to_string()[..8].to_string()
}

struct EmailRateLimiters {
    org_outbound: RateLimiter,
    org_test: RateLimiter,
    platform_global: RateLimiter,
}

fn email_rate_limiters(config: &Config) -> Result<&'static EmailRateLimiters, AppError> {
    let org_limit = config
        .email_org_rate_limit_per_min()
        .map_err(AppError::ServiceUnavailable)?;
    let test_limit = config
        .email_test_rate_limit_per_min()
        .map_err(AppError::ServiceUnavailable)?;
    let platform_limit = config
        .email_platform_rate_limit_per_min()
        .map_err(AppError::ServiceUnavailable)?;
    static LIMITERS: OnceLock<EmailRateLimiters> = OnceLock::new();
    Ok(LIMITERS.get_or_init(|| EmailRateLimiters {
        org_outbound: RateLimiter::new(org_limit, Duration::from_secs(60), false),
        org_test: RateLimiter::new(test_limit, Duration::from_secs(60), false),
        platform_global: RateLimiter::new(platform_limit, Duration::from_secs(60), false),
    }))
}

fn check_email_rate_limit(limiter: &RateLimiter, key: &str, message: &str) -> Result<(), AppError> {
    if let Err(retry_after) = limiter.check(key, Instant::now()) {
        return Err(AppError::TooManyRequests {
            detail: message.to_string(),
            retry_after,
        });
    }
    Ok(())
}

fn reject_header_injection(raw: &str, field: &str) -> Result<String, AppError> {
    if raw.chars().any(|c| c == '\r' || c == '\n' || c == '\0') {
        return Err(AppError::UnprocessableEntity(format!(
            "{field} contains invalid control characters"
        )));
    }
    Ok(raw.trim().to_string())
}

pub fn validate_email_address(raw: &str) -> Result<String, AppError> {
    let trimmed = reject_header_injection(raw, "Email address")?;
    if trimmed.is_empty()
        || trimmed.contains(char::is_whitespace)
        || trimmed.contains('<')
        || trimmed.contains('>')
        || !trimmed.contains('@')
        || trimmed.starts_with('@')
    {
        return Err(AppError::UnprocessableEntity(
            "Valid email address is required".to_string(),
        ));
    }
    let parts: Vec<&str> = trimmed.split('@').collect();
    if parts.len() != 2
        || parts[0].is_empty()
        || !parts[1].contains('.')
        || parts[1].starts_with('.')
        || parts[1].ends_with('.')
    {
        return Err(AppError::UnprocessableEntity(
            "Valid email address is required".to_string(),
        ));
    }
    Ok(trimmed)
}

/// Copy recipients stay in the provider envelope; never put Bcc in rendered content.
#[derive(Default)]
pub struct EmailCopies {
    pub cc: Vec<String>,
    pub bcc: Vec<String>,
}

pub fn validate_email_copies(
    to: &str,
    cc: &[String],
    bcc: &[String],
) -> Result<EmailCopies, AppError> {
    if cc.len() + bcc.len() > 49 {
        return Err(AppError::UnprocessableEntity(
            "Use at most 50 recipients including To, Cc and Bcc.".into(),
        ));
    }
    let to = validate_email_address(to)?;
    let mut seen = std::collections::HashSet::from([to.to_ascii_lowercase()]);
    let mut copies = EmailCopies::default();
    // A duplicate explicitly marked Bcc must not appear in Cc.
    for (label, addresses, target) in [("Bcc", bcc, &mut copies.bcc), ("Cc", cc, &mut copies.cc)] {
        for address in addresses {
            let address = validate_email_address(address).map_err(|_| {
                AppError::UnprocessableEntity(format!("Enter valid email addresses in {label}."))
            })?;
            address.parse::<Mailbox>().map_err(|_| {
                AppError::UnprocessableEntity(format!("Enter valid email addresses in {label}."))
            })?;
            if seen.insert(address.to_ascii_lowercase()) {
                target.push(address);
            }
        }
    }
    Ok(copies)
}

fn allow_private_smtp_hosts(config: &Config) -> bool {
    config.is_dev_or_test_env()
        && matches!(
            std::env::var("ALLOW_PRIVATE_SMTP_HOSTS")
                .unwrap_or_default()
                .trim()
                .to_ascii_lowercase()
                .as_str(),
            "true" | "1"
        )
}

fn is_disallowed_ipv4(v4: std::net::Ipv4Addr) -> bool {
    let octets = v4.octets();
    v4.is_loopback()
        || v4.is_private()
        || v4.is_link_local()
        || v4.is_multicast()
        || v4.is_unspecified()
        || v4.is_broadcast()
        || v4.is_documentation()
        || octets[0] == 0
        || (octets[0] == 100 && (octets[1] & 0b1100_0000) == 0b0100_0000) // CGNAT 100.64.0.0/10
        || (octets[0] == 192 && octets[1] == 0 && octets[2] == 0) // IETF protocol 192.0.0.0/24
        || (octets[0] == 198 && (octets[1] == 18 || octets[1] == 19)) // Benchmarking 198.18.0.0/15
        || octets[0] >= 240 // Reserved 240.0.0.0/4
}

fn is_disallowed_smtp_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => is_disallowed_ipv4(v4),
        std::net::IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_disallowed_ipv4(mapped);
            }
            let segs = v6.segments();
            // NAT64 well-known prefix 64:ff9b::/96 -> embedded IPv4 in last 32 bits
            if segs[0] == 0x0064
                && segs[1] == 0xff9b
                && segs[2] == 0
                && segs[3] == 0
                && segs[4] == 0
                && segs[5] == 0
            {
                let embedded = std::net::Ipv4Addr::new(
                    (segs[6] >> 8) as u8,
                    (segs[6] & 0xff) as u8,
                    (segs[7] >> 8) as u8,
                    (segs[7] & 0xff) as u8,
                );
                if is_disallowed_ipv4(embedded) {
                    return true;
                }
            }
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || v6.is_unique_local()
                || v6.is_unicast_link_local()
                || (segs[0] & 0xffc0) == 0xfec0 // Deprecated site-local fec0::/10
                || (segs[0] == 0x2001 && segs[1] == 0x0db8) // Documentation 2001:db8::/32
        }
    }
}

fn validate_smtp_host_syntax(host: &str, config: &Config) -> Result<(), AppError> {
    let clean = reject_header_injection(host, "SMTP host")?;
    if clean.is_empty() || clean.contains(char::is_whitespace) || clean.contains('/') {
        return Err(AppError::UnprocessableEntity(
            "Valid SMTP hostname is required".to_string(),
        ));
    }
    if allow_private_smtp_hosts(config) {
        return Ok(());
    }
    let lower = clean.to_ascii_lowercase();
    if lower == "localhost"
        || lower.ends_with(".localhost")
        || lower.ends_with(".local")
        || lower.ends_with(".internal")
        || lower == "metadata.google.internal"
    {
        return Err(AppError::UnprocessableEntity(
            "Custom SMTP host cannot target localhost or internal addresses".to_string(),
        ));
    }
    if let Ok(ip) = clean.parse::<std::net::IpAddr>()
        && is_disallowed_smtp_ip(ip)
    {
        return Err(AppError::UnprocessableEntity(
            "Custom SMTP host cannot target private, loopback, or link-local IP addresses"
                .to_string(),
        ));
    }
    Ok(())
}

async fn validate_smtp_host_ssrf(
    host: &str,
    port: u16,
    config: &Config,
) -> Result<String, AppError> {
    validate_smtp_host_syntax(host, config)?;
    if allow_private_smtp_hosts(config) {
        return Ok(host.to_string());
    }
    let addrs = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| AppError::ServiceUnavailable(format!("SMTP DNS resolution failed: {e}")))?;
    let mut first_valid: Option<String> = None;
    for addr in addrs {
        if is_disallowed_smtp_ip(addr.ip()) {
            return Err(AppError::UnprocessableEntity(
                "Custom SMTP host resolved to a restricted private or loopback IP address"
                    .to_string(),
            ));
        }
        if first_valid.is_none() {
            first_valid = Some(addr.ip().to_string());
        }
    }
    first_valid.ok_or_else(|| {
        AppError::ServiceUnavailable("SMTP host resolved to no addresses".to_string())
    })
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
    if parsed.mode != "smtp" && parsed.mode != "resend" {
        parsed.mode = "platform".to_string();
    }
    if parsed.smtp_port == 0 {
        parsed.smtp_port = 587;
    }
    Ok((parsed, org_name, org_email))
}

#[derive(Debug, Clone)]
enum ResolvedEmailProvider {
    PlatformResend { api_key: String, from_addr: String },
    PlatformPostmark { token: String, from_addr: String },
    PlatformDevSandbox { from_addr: String },
    CustomResend { api_key: String, from_addr: String },
    CustomSmtp { from_addr: String },
}

impl ResolvedEmailProvider {
    fn provider_name(&self) -> &'static str {
        match self {
            Self::PlatformResend { .. } | Self::CustomResend { .. } => "resend",
            Self::PlatformPostmark { .. } => "postmark",
            Self::PlatformDevSandbox { .. } => "dev_sandbox",
            Self::CustomSmtp { .. } => "smtp",
        }
    }

    fn sender_addr(&self) -> &str {
        match self {
            Self::PlatformResend { from_addr, .. }
            | Self::PlatformPostmark { from_addr, .. }
            | Self::PlatformDevSandbox { from_addr }
            | Self::CustomResend { from_addr, .. }
            | Self::CustomSmtp { from_addr } => from_addr,
        }
    }

    fn for_purpose(
        mut self,
        settings: &OrgEmailSettings,
        purpose: Option<renderer::EmailPurpose>,
    ) -> Result<Self, AppError> {
        let Some(purpose) = purpose else {
            return Ok(self);
        };
        let purpose_key = match purpose {
            renderer::EmailPurpose::Quotation => "quotation",
            renderer::EmailPurpose::Billing => "billing",
            renderer::EmailPurpose::AccountSecurity => "account_security",
            renderer::EmailPurpose::Payroll => "payroll",
            renderer::EmailPurpose::General => "general",
        };
        let purpose_config = settings
            .purpose_senders
            .as_ref()
            .and_then(JsonValue::as_object)
            .and_then(|map| map.get(purpose_key))
            .and_then(JsonValue::as_object);
        let Some(configured_from) = purpose_config
            .and_then(|entry| entry.get("from_email"))
            .and_then(JsonValue::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
        else {
            return Ok(self);
        };
        let configured_from = validate_email_address(configured_from)?;
        match &mut self {
            Self::PlatformResend { from_addr, .. }
            | Self::PlatformPostmark { from_addr, .. }
            | Self::PlatformDevSandbox { from_addr } => {
                *from_addr = configured_from;
            }
            Self::CustomResend { .. } | Self::CustomSmtp { .. } => {}
        }
        Ok(self)
    }

    fn verification_fingerprint(&self, settings: &OrgEmailSettings) -> String {
        match self {
            Self::PlatformResend { from_addr, .. } => format!("platform:resend:{from_addr}"),
            Self::PlatformPostmark { from_addr, .. } => format!("platform:postmark:{from_addr}"),
            Self::PlatformDevSandbox { from_addr } => format!("platform:dev_sandbox:{from_addr}"),
            Self::CustomResend { from_addr, .. } => format!("resend:{from_addr}"),
            Self::CustomSmtp { from_addr } => format!(
                "smtp:{}:{}:{}:{}",
                settings.smtp_host,
                settings.smtp_port,
                resolved_smtp_encryption(settings),
                from_addr
            ),
        }
    }
}

fn purpose_reply_to(
    settings: &OrgEmailSettings,
    purpose: Option<renderer::EmailPurpose>,
) -> Option<String> {
    let purpose = purpose?;
    let key = match purpose {
        renderer::EmailPurpose::Quotation => "quotation",
        renderer::EmailPurpose::Billing => "billing",
        renderer::EmailPurpose::AccountSecurity => "account_security",
        renderer::EmailPurpose::Payroll => "payroll",
        renderer::EmailPurpose::General => "general",
    };
    settings
        .purpose_senders
        .as_ref()
        .and_then(JsonValue::as_object)
        .and_then(|map| map.get(key))
        .and_then(JsonValue::as_object)
        .and_then(|entry| entry.get("reply_to"))
        .and_then(JsonValue::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

pub(crate) fn resolved_sender_json(
    settings: &OrgEmailSettings,
    config: &Config,
    org_name: &str,
    org_email: Option<&str>,
    purpose: renderer::EmailPurpose,
) -> Result<JsonValue, AppError> {
    let resolved = resolve_email_provider(settings, config, org_email)?
        .for_purpose(settings, Some(purpose))?;
    let platform = matches!(
        &resolved,
        ResolvedEmailProvider::PlatformResend { .. }
            | ResolvedEmailProvider::PlatformPostmark { .. }
            | ResolvedEmailProvider::PlatformDevSandbox { .. }
    );
    let fallback_reply = if settings.reply_to.is_empty() {
        org_email.map(str::to_string)
    } else {
        Some(settings.reply_to.clone())
    };
    let reply = if platform {
        purpose_reply_to(settings, Some(purpose)).or(fallback_reply)
    } else {
        fallback_reply
    };
    let from_name = if settings.from_name.is_empty() {
        if org_name.is_empty() {
            "SoloHQ"
        } else {
            org_name
        }
    } else {
        &settings.from_name
    };
    let from_name =
        reject_header_injection(from_name, "Sender display name")?.replace(['<', '>'], "");
    Ok(json!({
        "from_name": from_name,
        "from_email": resolved.sender_addr(), "reply_to": reply,
        "config_version": settings.config_version,
    }))
}

fn resolve_email_provider(
    settings: &OrgEmailSettings,
    config: &Config,
    org_email: Option<&str>,
) -> Result<ResolvedEmailProvider, AppError> {
    match settings.mode.as_str() {
        "resend" => {
            if settings.from_email.trim().is_empty() {
                return Err(AppError::UnprocessableEntity(
                    "Custom Resend requires a verified sender email address in Email Settings"
                        .to_string(),
                ));
            }
            let from_addr = validate_email_address(&settings.from_email)?;
            let enc = settings.resend_api_key_enc.as_deref().ok_or_else(|| {
                AppError::UnprocessableEntity(
                    "Custom Resend API key is not configured in Email Settings".to_string(),
                )
            })?;
            let api_key = open_secret(config, enc)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    AppError::UnprocessableEntity(
                        "Custom Resend API key could not be decrypted; please re-enter it in Email Settings"
                            .to_string(),
                    )
                })?;
            Ok(ResolvedEmailProvider::CustomResend { api_key, from_addr })
        }
        "smtp" => {
            if settings.smtp_host.trim().is_empty() {
                return Err(AppError::UnprocessableEntity(
                    "Custom SMTP host is not configured in Email Settings".to_string(),
                ));
            }
            if settings.smtp_port == 0 {
                return Err(AppError::UnprocessableEntity(
                    "Custom SMTP port must be greater than 0".to_string(),
                ));
            }
            if !config.is_dev_or_test_env() && resolved_smtp_encryption(settings) == "none" {
                return Err(AppError::UnprocessableEntity(
                    "Unencrypted SMTP ('none') is not allowed in production; update SMTP encryption to STARTTLS or SMTPS"
                        .to_string(),
                ));
            }
            let raw_from = if !settings.from_email.trim().is_empty() {
                settings.from_email.as_str()
            } else if let Some(oe) = org_email {
                oe
            } else {
                return Err(AppError::UnprocessableEntity(
                    "Custom SMTP requires a sender email address in Email Settings".to_string(),
                ));
            };
            let from_addr = validate_email_address(raw_from)?;
            Ok(ResolvedEmailProvider::CustomSmtp { from_addr })
        }
        _ => {
            if config.resend_api_key().is_none()
                && config.postmark_server_token().is_none()
                && !config.is_dev_or_test_env()
            {
                return Err(AppError::ServiceUnavailable(
                    "No outbound email provider configured (set custom Resend/SMTP in Org Settings or RESEND_API_KEY / POSTMARK_SERVER_TOKEN)"
                        .to_string(),
                ));
            }

            let from_addr = if let Some(cfg_from) = config.email_from_address() {
                validate_email_address(&cfg_from)?
            } else if config.is_dev_or_test_env() {
                org_email
                    .map(str::to_string)
                    .unwrap_or_else(|| "no-reply@solohq.local".to_string())
            } else {
                return Err(AppError::ServiceUnavailable(
                    "Platform sender EMAIL_FROM_ADDRESS is not configured".to_string(),
                ));
            };

            if let Some(resend_key) = config.resend_api_key() {
                Ok(ResolvedEmailProvider::PlatformResend {
                    api_key: resend_key,
                    from_addr,
                })
            } else if let Some(postmark_tok) = config.postmark_server_token() {
                Ok(ResolvedEmailProvider::PlatformPostmark {
                    token: postmark_tok,
                    from_addr,
                })
            } else {
                Ok(ResolvedEmailProvider::PlatformDevSandbox { from_addr })
            }
        }
    }
}

pub async fn get_org_email_settings(
    conn: &Connection,
    config: &Config,
    org_id: i64,
) -> Result<JsonValue, AppError> {
    let (settings, org_name, org_email) = load_raw_email_settings(conn, org_id).await?;
    let has_password = settings
        .smtp_password_enc
        .as_deref()
        .is_some_and(|s| !s.is_empty());
    let has_resend_key = settings
        .resend_api_key_enc
        .as_deref()
        .is_some_and(|s| !s.is_empty());
    let platform_from_email = config.email_from_address().unwrap_or_default();
    let platform_configured = (config.resend_api_key().is_some()
        || config.postmark_server_token().is_some())
        && !platform_from_email.is_empty()
        || config.is_dev_or_test_env();
    let resolved = resolve_email_provider(&settings, config, org_email.as_deref());
    let provider_configured = resolved.is_ok();
    let current_fingerprint = resolved
        .as_ref()
        .ok()
        .map(|p| p.verification_fingerprint(&settings));
    let provider_verified = provider_configured
        && settings.last_test_sent_at.is_some()
        && settings.last_test_fingerprint.as_deref() == current_fingerprint.as_deref();
    let smtp_encryption = resolved_smtp_encryption(&settings);

    Ok(json!({
        "mode": settings.mode,
        "from_name": if settings.from_name.is_empty() { org_name } else { settings.from_name },
        "from_email": settings.from_email,
        "reply_to": if settings.reply_to.is_empty() { org_email.unwrap_or_default() } else { settings.reply_to },
        "purpose_senders": settings.purpose_senders.unwrap_or_else(|| json!({})),
        "has_resend_api_key": has_resend_key,
        "smtp_host": settings.smtp_host,
        "smtp_port": settings.smtp_port,
        "smtp_username": settings.smtp_username,
        "smtp_use_tls": settings.smtp_use_tls,
        "smtp_encryption": smtp_encryption,
        "has_smtp_password": has_password,
        "platform_from_email": platform_from_email,
        "platform_configured": platform_configured,
        "provider_configured": provider_configured,
        "provider_verified": provider_verified,
        "config_version": settings.config_version,
        "last_test_sent_at": settings.last_test_sent_at,
        "last_test_error": settings.last_test_error,
        "last_test_fingerprint": settings.last_test_fingerprint,
    }))
}

fn serialize_email_settings_json(settings: &OrgEmailSettings) -> String {
    serde_json::to_string(&json!({
        "mode": settings.mode,
        "from_name": settings.from_name,
        "from_email": settings.from_email,
        "reply_to": settings.reply_to,
        "purpose_senders": settings.purpose_senders,
        "resend_api_key_enc": settings.resend_api_key_enc,
        "smtp_host": settings.smtp_host,
        "smtp_port": settings.smtp_port,
        "smtp_username": settings.smtp_username,
        "smtp_use_tls": settings.smtp_use_tls,
        "smtp_encryption": resolved_smtp_encryption(settings),
        "smtp_password_enc": settings.smtp_password_enc,
        "config_version": settings.config_version,
        "last_test_sent_at": settings.last_test_sent_at,
        "last_test_error": settings.last_test_error,
        "last_test_fingerprint": settings.last_test_fingerprint,
    }))
    .unwrap_or_else(|_| "{}".to_string())
}

async fn persist_email_settings_json(
    conn: &Connection,
    org_id: i64,
    settings: &OrgEmailSettings,
) -> Result<(), AppError> {
    let serialized = serialize_email_settings_json(settings);

    conn.execute(
        "UPDATE orgs SET email_settings_json = ?, updated_at = datetime('now') WHERE id = ?",
        [LibsqlValue::Text(serialized), LibsqlValue::Integer(org_id)],
    )
    .await?;
    Ok(())
}

async fn persist_test_outcome_if_version_matches(
    conn: &Connection,
    org_id: i64,
    expected_version: u64,
    settings: &OrgEmailSettings,
) -> Result<bool, AppError> {
    let serialized = serialize_email_settings_json(settings);
    let updated = conn
        .execute(
            "UPDATE orgs
             SET email_settings_json = ?, updated_at = datetime('now')
             WHERE id = ?
               AND COALESCE(CAST(json_extract(email_settings_json, '$.config_version') AS INTEGER), 0) = ?",
            [
                LibsqlValue::Text(serialized),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(expected_version as i64),
            ],
        )
        .await?;
    Ok(updated > 0)
}

pub async fn save_org_email_settings(
    conn: &Connection,
    config: &Config,
    org_id: i64,
    user_id: i64,
    payload: SaveEmailSettingsPayload,
) -> Result<JsonValue, AppError> {
    let (mut current, _, _) = load_raw_email_settings(conn, org_id).await?;
    let mut delivery_config_changed = false;
    if payload.reset_to_platform.unwrap_or(false) {
        current.mode = "platform".to_string();
        current.from_email.clear();
        current.purpose_senders = None;
        current.resend_api_key_enc = None;
        current.smtp_host.clear();
        current.smtp_port = 587;
        current.smtp_username.clear();
        current.smtp_use_tls = true;
        current.smtp_encryption = Some("starttls".to_string());
        current.smtp_password_enc = None;
        delivery_config_changed = true;
    } else {
        if let Some(mode) = payload.mode {
            if mode != "platform" && mode != "resend" && mode != "smtp" {
                return Err(AppError::UnprocessableEntity(
                    "mode must be 'platform', 'resend', or 'smtp'".to_string(),
                ));
            }
            if current.mode != mode {
                delivery_config_changed = true;
            }
            current.mode = mode;
        }
        if let Some(v) = payload.from_name {
            current.from_name = reject_header_injection(&v, "Sender display name")?;
        }
        if let Some(v) = payload.from_email {
            let trimmed = v.trim();
            let next_from = if !trimmed.is_empty() {
                validate_email_address(trimmed)?
            } else {
                String::new()
            };
            if current.from_email != next_from {
                delivery_config_changed = true;
            }
            current.from_email = next_from;
        }
        if let Some(v) = payload.reply_to {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                current.reply_to = validate_email_address(trimmed)?;
            } else {
                current.reply_to.clear();
            }
        }
        if let Some(purpose_senders) = payload.purpose_senders {
            if !purpose_senders.is_object() {
                return Err(AppError::UnprocessableEntity(
                    "purpose_senders must be an object".to_string(),
                ));
            }
            let map = purpose_senders.as_object().unwrap();
            for (purpose, value) in map {
                if !matches!(
                    purpose.as_str(),
                    "quotation" | "billing" | "account_security" | "payroll" | "general"
                ) {
                    return Err(AppError::UnprocessableEntity(
                        "purpose_senders contains an unsupported purpose".to_string(),
                    ));
                }
                if let Some(entry) = value.as_object() {
                    if let Some(from_email) = entry.get("from_email").and_then(JsonValue::as_str)
                        && !from_email.trim().is_empty()
                    {
                        validate_email_address(from_email)?;
                    }
                    if let Some(reply_to) = entry.get("reply_to").and_then(JsonValue::as_str)
                        && !reply_to.trim().is_empty()
                    {
                        validate_email_address(reply_to)?;
                    }
                } else {
                    return Err(AppError::UnprocessableEntity(
                        "Each purpose sender must contain a purpose configuration object"
                            .to_string(),
                    ));
                }
            }
            current.purpose_senders = Some(purpose_senders);
            delivery_config_changed = true;
        }
        if payload.clear_resend_api_key.unwrap_or(false) {
            if current.resend_api_key_enc.is_some() {
                delivery_config_changed = true;
            }
            current.resend_api_key_enc = None;
        } else if let Some(key) = payload.resend_api_key {
            let trimmed = reject_header_injection(&key, "Resend API key")?;
            if !trimmed.is_empty() {
                current.resend_api_key_enc = Some(seal_secret(config, &trimmed)?);
                delivery_config_changed = true;
            }
        }
        if let Some(v) = payload.smtp_host {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                validate_smtp_host_syntax(trimmed, config)?;
            }
            if current.smtp_host != trimmed {
                delivery_config_changed = true;
            }
            current.smtp_host = trimmed.to_string();
        }
        if let Some(p) = payload.smtp_port {
            if p == 0 {
                return Err(AppError::UnprocessableEntity(
                    "SMTP port must be greater than 0".to_string(),
                ));
            }
            if current.smtp_port != p {
                delivery_config_changed = true;
            }
            current.smtp_port = p;
        }
        if let Some(v) = payload.smtp_username {
            let next_user = reject_header_injection(&v, "SMTP username")?;
            if current.smtp_username != next_user {
                delivery_config_changed = true;
            }
            current.smtp_username = next_user;
        }
        if let Some(enc) = payload.smtp_encryption {
            let clean = enc.trim().to_ascii_lowercase();
            if !matches!(clean.as_str(), "starttls" | "smtps" | "none") {
                return Err(AppError::UnprocessableEntity(
                    "smtp_encryption must be 'starttls', 'smtps', or 'none'".to_string(),
                ));
            }
            if current.smtp_encryption.as_deref() != Some(clean.as_str()) {
                delivery_config_changed = true;
            }
            current.smtp_use_tls = clean != "none";
            current.smtp_encryption = Some(clean);
        } else if let Some(tls) = payload.smtp_use_tls {
            let next_enc = if tls {
                if current.smtp_port == 465 {
                    "smtps".to_string()
                } else {
                    "starttls".to_string()
                }
            } else {
                "none".to_string()
            };
            if current.smtp_use_tls != tls || current.smtp_encryption.as_deref() != Some(&next_enc)
            {
                delivery_config_changed = true;
            }
            current.smtp_use_tls = tls;
            current.smtp_encryption = Some(next_enc);
        }
        if payload.clear_smtp_password.unwrap_or(false) {
            if current.smtp_password_enc.is_some() {
                delivery_config_changed = true;
            }
            current.smtp_password_enc = None;
        } else if let Some(pw) = payload.smtp_password
            && !pw.is_empty()
        {
            current.smtp_password_enc = Some(seal_secret(config, &pw)?);
            delivery_config_changed = true;
        }
    }

    if delivery_config_changed {
        current.config_version = current.config_version.saturating_add(1);
        current.last_test_sent_at = None;
        current.last_test_error = None;
        current.last_test_fingerprint = None;
    }

    if current.mode == "resend" {
        if current.from_email.is_empty() {
            return Err(AppError::UnprocessableEntity(
                "Sender email address is required for Custom Resend mode".to_string(),
            ));
        }
        if current
            .resend_api_key_enc
            .as_deref()
            .is_none_or(|s| s.is_empty())
        {
            return Err(AppError::UnprocessableEntity(
                "Resend API key is required for Custom Resend mode".to_string(),
            ));
        }
    }
    if current.mode == "smtp" {
        if current.smtp_host.is_empty() {
            return Err(AppError::UnprocessableEntity(
                "SMTP host is required when custom SMTP mode is active".to_string(),
            ));
        }
        validate_smtp_host_syntax(&current.smtp_host, config)?;
        if !config.is_dev_or_test_env() && resolved_smtp_encryption(&current) == "none" {
            return Err(AppError::UnprocessableEntity(
                "Unencrypted SMTP ('none') is not allowed in production; use STARTTLS or SMTPS"
                    .to_string(),
            ));
        }
        if current.from_email.is_empty() {
            return Err(AppError::UnprocessableEntity(
                "Sender email address is required when custom SMTP mode is active".to_string(),
            ));
        }
    }

    persist_email_settings_json(conn, org_id, &current).await?;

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

    get_org_email_settings(conn, config, org_id).await
}

async fn insert_delivery_row(
    conn: &Connection,
    config: &Config,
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
            provider, provider_message_id, status, error_message, sent_at, created_by_user_id,
            template_id, template_version, rendered_subject, rendered_html_enc,
            rendered_text_enc, sender_identity, attachment_refs_json, snapshot_redaction_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
            input
                .template_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            input
                .template_version
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            input
                .rendered_snapshot
                .as_ref()
                .map(|(subject, _, _)| LibsqlValue::Text(subject.clone()))
                .unwrap_or(LibsqlValue::Null),
            input
                .rendered_snapshot
                .as_ref()
                .and_then(|(_, html, _)| {
                    seal_snapshot(config, &redact_snapshot(html)).map(LibsqlValue::Text)
                })
                .unwrap_or(LibsqlValue::Null),
            input
                .rendered_snapshot
                .as_ref()
                .and_then(|(_, _, text)| {
                    seal_snapshot(config, &redact_snapshot(text)).map(LibsqlValue::Text)
                })
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(
                input
                    .sender_purpose
                    .map(|purpose| match purpose {
                        renderer::EmailPurpose::Quotation => "quotation",
                        renderer::EmailPurpose::Billing => "billing",
                        renderer::EmailPurpose::AccountSecurity => "account_security",
                        renderer::EmailPurpose::Payroll => "payroll",
                        renderer::EmailPurpose::General => "general",
                    })
                    .unwrap_or("general")
                    .to_string(),
            ),
            input
                .attachment_refs_json
                .as_ref()
                .map(|json| LibsqlValue::Text(json.clone()))
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(json!({"secure_urls":"redacted","otp":"excluded"}).to_string()),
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
    let delivery = row_to_json(&row)?;
    while rows.next().await?.is_some() {}
    Ok(delivery)
}

async fn send_via_smtp(
    settings: &OrgEmailSettings,
    config: &Config,
    from_addr: &str,
    from_name: &str,
    reply_to: Option<&str>,
    recipient: &str,
    copies: &EmailCopies,
    subject: &str,
    text_body: &str,
    html_body: Option<&str>,
    attachment: Option<(String, Vec<u8>)>,
) -> Result<String, AppError> {
    let from_mb: Mailbox = format!("{} <{}>", from_name.replace(['<', '>'], ""), from_addr)
        .parse()
        .map_err(|_| AppError::UnprocessableEntity("Invalid sender email".to_string()))?;
    let to_mb: Mailbox = recipient
        .parse()
        .map_err(|_| AppError::UnprocessableEntity("Invalid recipient email".to_string()))?;

    let mut builder = Message::builder().from(from_mb).to(to_mb).subject(subject);
    for address in &copies.cc {
        builder = builder.cc(address
            .parse::<Mailbox>()
            .map_err(|_| AppError::UnprocessableEntity("Invalid Cc address".into()))?);
    }
    // Lettre includes Bcc in the SMTP envelope and strips its MIME header by default.
    for address in &copies.bcc {
        builder = builder.bcc(
            address
                .parse::<Mailbox>()
                .map_err(|_| AppError::UnprocessableEntity("Invalid Bcc address".into()))?,
        );
    }

    if let Some(rt) = reply_to
        && !rt.trim().is_empty()
        && let Ok(rt_mb) = rt.trim().parse::<Mailbox>()
    {
        builder = builder.reply_to(rt_mb);
    }

    let text_part = SinglePart::plain(text_body.to_string());
    let html_part = html_body
        .map(str::trim)
        .filter(|html| !html.is_empty())
        .map(|html| SinglePart::html(html.to_string()));
    let message = match (attachment, html_part) {
        (Some((filename, bytes)), Some(html)) => {
            let ct = ContentType::parse("application/pdf").unwrap_or(ContentType::TEXT_PLAIN);
            builder
                .multipart(
                    MultiPart::mixed()
                        .multipart(
                            MultiPart::alternative()
                                .singlepart(text_part)
                                .singlepart(html),
                        )
                        .singlepart(Attachment::new(filename).body(bytes, ct)),
                )
                .map_err(|e| AppError::Internal(format!("SMTP MIME build failed: {}", e)))?
        }
        (Some((filename, bytes)), None) => {
            let ct = ContentType::parse("application/pdf").unwrap_or(ContentType::TEXT_PLAIN);
            builder
                .multipart(
                    MultiPart::mixed()
                        .singlepart(text_part)
                        .singlepart(Attachment::new(filename).body(bytes, ct)),
                )
                .map_err(|e| AppError::Internal(format!("SMTP MIME build failed: {}", e)))?
        }
        (None, Some(html)) => builder
            .multipart(
                MultiPart::alternative()
                    .singlepart(text_part)
                    .singlepart(html),
            )
            .map_err(|e| AppError::Internal(format!("SMTP MIME build failed: {}", e)))?,
        (None, None) => builder
            .body(text_body.to_string())
            .map_err(|e| AppError::Internal(format!("SMTP message build failed: {}", e)))?,
    };

    let connect_target =
        validate_smtp_host_ssrf(&settings.smtp_host, settings.smtp_port, config).await?;
    let encryption = resolved_smtp_encryption(settings);
    if !config.is_dev_or_test_env() && encryption == "none" {
        return Err(AppError::UnprocessableEntity(
            "Unencrypted SMTP ('none') is not allowed in production; update SMTP encryption to STARTTLS or SMTPS"
                .to_string(),
        ));
    }
    let tls_mode = match encryption {
        "smtps" => Tls::Wrapper(TlsParameters::new(settings.smtp_host.clone()).map_err(|e| {
            let err_ref = short_error_ref();
            tracing::warn!(error_ref = %err_ref, detail = %sanitize_provider_error(&e.to_string()), "smtp tls config error");
            AppError::ServiceUnavailable(format!(
                "SMTP TLS configuration error (ref {err_ref})"
            ))
        })?),
        "starttls" => {
            Tls::Required(TlsParameters::new(settings.smtp_host.clone()).map_err(|e| {
                let err_ref = short_error_ref();
                tracing::warn!(error_ref = %err_ref, detail = %sanitize_provider_error(&e.to_string()), "smtp starttls config error");
                AppError::ServiceUnavailable(format!(
                    "SMTP STARTTLS configuration error (ref {err_ref})"
                ))
            })?)
        }
        _ => Tls::None,
    };
    let mut t = AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&connect_target)
        .port(settings.smtp_port)
        .tls(tls_mode);
    if !settings.smtp_username.is_empty()
        && let Some(ref enc) = settings.smtp_password_enc
        && let Some(pw) = open_secret(config, enc)
    {
        t = t.credentials(Credentials::new(settings.smtp_username.clone(), pw));
    }
    let transport = t.build();

    transport.send(message).await.map_err(|e| {
        let err_ref = short_error_ref();
        let safe_log = sanitize_provider_error(&e.to_string());
        tracing::warn!(error_ref = %err_ref, detail = %safe_log, "smtp delivery failed");
        let category = if e.is_timeout() {
            "SMTP connection timed out"
        } else if e.is_tls() {
            "SMTP TLS/STARTTLS handshake or certificate verification failed"
        } else if e.is_permanent() {
            "SMTP server rejected authentication or message configuration"
        } else if e.is_transient() {
            "SMTP server temporarily unavailable"
        } else {
            "SMTP connection or delivery failed"
        };
        AppError::ServiceUnavailable(format!("{category} (ref {err_ref})"))
    })?;

    Ok(format!("smtp-{}", uuid::Uuid::new_v4()))
}

#[allow(clippy::too_many_arguments)]
async fn send_via_resend(
    base_url: &str,
    api_key: &str,
    from: &str,
    reply_to: Option<&str>,
    to: &str,
    copies: &EmailCopies,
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
    if !copies.cc.is_empty() {
        payload["cc"] = json!(copies.cc);
    }
    if !copies.bcc.is_empty() {
        payload["bcc"] = json!(copies.bcc);
    }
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
        .map_err(|e| {
            let err_ref = short_error_ref();
            tracing::warn!(error_ref = %err_ref, detail = %sanitize_provider_error(&e.to_string()), "resend network error");
            AppError::ServiceUnavailable(format!("Unable to reach Resend API (ref {err_ref})"))
        })?;

    let status = resp.status();
    let body_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let code = status.as_u16();
        let err_ref = short_error_ref();
        tracing::warn!(
            error_ref = %err_ref,
            status = code,
            detail = %sanitize_provider_error(&body_text),
            "resend delivery rejected"
        );
        let detail = if code == 401 || code == 403 {
            format!(
                "Resend authentication failed ({code}, ref {err_ref}): verify your Resend API key"
            )
        } else if code == 400 || code == 422 {
            format!(
                "Resend rejected sender or recipient configuration ({code}, ref {err_ref}): verify sender domain and email addresses"
            )
        } else if code == 429 {
            format!("Resend rate limit exceeded ({code}, ref {err_ref}): please retry shortly")
        } else {
            format!("Resend service error ({code}, ref {err_ref}): please retry shortly")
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
    copies: &EmailCopies,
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
    if !copies.cc.is_empty() {
        payload["Cc"] = json!(copies.cc.join(","));
    }
    if !copies.bcc.is_empty() {
        payload["Bcc"] = json!(copies.bcc.join(","));
    }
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
        .map_err(|e| {
            let err_ref = short_error_ref();
            tracing::warn!(error_ref = %err_ref, detail = %sanitize_provider_error(&e.to_string()), "postmark network error");
            AppError::ServiceUnavailable(format!("Unable to reach Postmark API (ref {err_ref})"))
        })?;

    let status = resp.status();
    let body_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let code = status.as_u16();
        let err_ref = short_error_ref();
        tracing::warn!(
            error_ref = %err_ref,
            status = code,
            detail = %sanitize_provider_error(&body_text),
            "postmark delivery rejected"
        );
        let detail = if code == 401 || code == 403 {
            format!(
                "Postmark authentication failed ({code}, ref {err_ref}): verify POSTMARK_SERVER_TOKEN"
            )
        } else if code == 422 {
            format!(
                "Postmark rejected sender or recipient configuration ({code}, ref {err_ref}): verify sender signature and email addresses"
            )
        } else if code == 429 {
            format!("Postmark rate limit exceeded ({code}, ref {err_ref}): please retry shortly")
        } else {
            format!("Postmark service error ({code}, ref {err_ref}): please retry shortly")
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

#[allow(clippy::too_many_arguments)]
async fn dispatch_resolved_email(
    provider: &ResolvedEmailProvider,
    settings: &OrgEmailSettings,
    config: &Config,
    from_name: &str,
    reply_to: Option<&str>,
    recipient: &str,
    copies: &EmailCopies,
    subject: &str,
    text_body: &str,
    html_body: Option<&str>,
    attachment: Option<(String, Vec<u8>)>,
    idempotency_key: Option<&str>,
) -> Result<String, AppError> {
    let clean_from_name = reject_header_injection(from_name, "Sender display name")?;
    let clean_subject = reject_header_injection(subject, "Subject")?;
    let formatted_from = format!(
        "{} <{}>",
        clean_from_name.replace(['<', '>'], ""),
        provider.sender_addr()
    );

    match provider {
        ResolvedEmailProvider::CustomSmtp { from_addr } => {
            send_via_smtp(
                settings,
                config,
                from_addr,
                &clean_from_name,
                reply_to,
                recipient,
                copies,
                &clean_subject,
                text_body,
                html_body,
                attachment,
            )
            .await
        }
        ResolvedEmailProvider::PlatformResend { api_key, .. }
        | ResolvedEmailProvider::CustomResend { api_key, .. } => {
            send_via_resend(
                &config.resend_api_base_url(),
                api_key,
                &formatted_from,
                reply_to,
                recipient,
                copies,
                &clean_subject,
                text_body,
                html_body,
                attachment,
                idempotency_key,
            )
            .await
        }
        ResolvedEmailProvider::PlatformPostmark { token, .. } => {
            send_via_postmark(
                &config.postmark_api_base_url(),
                token,
                &formatted_from,
                reply_to,
                recipient,
                copies,
                &clean_subject,
                text_body,
                html_body,
                attachment,
            )
            .await
        }
        ResolvedEmailProvider::PlatformDevSandbox { .. } => {
            Ok(format!("dev-{}", uuid::Uuid::new_v4()))
        }
    }
}

fn centrally_controlled_template_key(key: &str) -> bool {
    matches!(
        key,
        "portal_otp" | "email_verification" | "password_reset" | "password_changed" | "new_sign_in"
    )
}

pub async fn list_email_templates(conn: &Connection, org_id: i64) -> Result<JsonValue, AppError> {
    let supported = [
        (
            renderer::EmailTemplateId::QuotationIssued,
            "customer",
            "quotation",
        ),
        (
            renderer::EmailTemplateId::RevisedQuotation,
            "customer",
            "quotation",
        ),
        (
            renderer::EmailTemplateId::InvoiceIssued,
            "customer",
            "billing",
        ),
        (renderer::EmailTemplateId::CreditNote, "customer", "billing"),
        (
            renderer::EmailTemplateId::CustomerStatement,
            "customer",
            "billing",
        ),
        (
            renderer::EmailTemplateId::OverduePayment,
            "customer",
            "billing",
        ),
        (
            renderer::EmailTemplateId::QuoteApprovalNotification,
            "portal",
            "quotation",
        ),
        (
            renderer::EmailTemplateId::QuoteRejectionNotification,
            "portal",
            "quotation",
        ),
        (
            renderer::EmailTemplateId::QuoteChangesNotification,
            "portal",
            "quotation",
        ),
        (
            renderer::EmailTemplateId::PortalOtp,
            "portal",
            "account_security",
        ),
        (
            renderer::EmailTemplateId::GenericDocument,
            "customer",
            "general",
        ),
        (
            renderer::EmailTemplateId::NotificationDraft,
            "customer",
            "general",
        ),
        (
            renderer::EmailTemplateId::ProviderTest,
            "account",
            "general",
        ),
    ];
    let mut templates = Vec::new();
    for (template, category, purpose) in supported {
        let key = template.key();
        let (subject, preheader, message) = renderer::system_template_defaults(template);
        let mut override_row: Option<(String, String, String, i64)> = None;
        let mut rows = conn
            .query(
                "SELECT subject_template, preheader_template, message_template, version \
                 FROM email_templates WHERE org_id = ? AND scope_type = 'organization' AND template_key = ? LIMIT 1",
                [LibsqlValue::Integer(org_id), LibsqlValue::Text(key.to_string())],
            )
            .await?;
        if let Some(row) = rows.next().await? {
            override_row = Some((
                row.get::<String>(0)?,
                row.get::<String>(1)?,
                row.get::<String>(2)?,
                row.get::<i64>(3)?,
            ));
        }
        let has_override = override_row.is_some();
        let (subject, preheader, message, version) = if let Some((s, p, m, v)) = override_row {
            (s, p, m, v)
        } else {
            (subject, preheader, message, 1)
        };
        templates.push(json!({
            "template_key": key,
            "category": category,
            "purpose": purpose,
            "supported": true,
            "centrally_controlled": centrally_controlled_template_key(key),
            "has_override": has_override,
            "version": version,
            "subject_template": subject,
            "preheader_template": preheader,
            "message_template": message,
        }));
    }

    for (key, category, purpose, label) in [
        (
            "email_verification",
            "account",
            "account_security",
            "Email verification",
        ),
        (
            "password_reset",
            "account",
            "account_security",
            "Password reset",
        ),
        (
            "password_changed",
            "account",
            "account_security",
            "Password changed",
        ),
        (
            "team_invitation",
            "account",
            "account_security",
            "Team invitation",
        ),
        ("new_sign_in", "account", "account_security", "New sign-in"),
        (
            "trial_ending",
            "account",
            "account_security",
            "Trial ending",
        ),
        (
            "subscription_paid",
            "account",
            "account_security",
            "Subscription paid",
        ),
        (
            "payment_failed",
            "account",
            "account_security",
            "Payment failed",
        ),
        (
            "subscription_cancelled",
            "account",
            "account_security",
            "Subscription cancelled",
        ),
        ("payslip_ready", "payroll", "payroll", "Payslip ready"),
        (
            "quotation_follow_up",
            "portal",
            "quotation",
            "Quotation follow-up",
        ),
        (
            "quotation_expiry",
            "portal",
            "quotation",
            "Quotation expiry reminder",
        ),
        (
            "payment_due_soon",
            "customer",
            "billing",
            "Payment due soon",
        ),
        (
            "payment_due_today",
            "customer",
            "billing",
            "Payment due today",
        ),
        ("payment_receipt", "customer", "billing", "Payment receipt"),
        (
            "payment_certificate",
            "customer",
            "billing",
            "Payment certificate",
        ),
        (
            "quote_approval_receipt",
            "portal",
            "quotation",
            "Approval receipt",
        ),
        (
            "internal_approval_request",
            "portal",
            "quotation",
            "Internal approval request",
        ),
        (
            "internal_approval_outcome",
            "portal",
            "quotation",
            "Internal approval outcome",
        ),
        (
            "customer_approval_confirmation",
            "portal",
            "quotation",
            "Customer approval confirmation",
        ),
        (
            "customer_rejection_confirmation",
            "portal",
            "quotation",
            "Customer rejection confirmation",
        ),
        (
            "customer_changes_confirmation",
            "portal",
            "quotation",
            "Changes-requested confirmation",
        ),
    ] {
        templates.push(json!({
            "template_key": key,
            "category": category,
            "purpose": purpose,
            "supported": false,
            "centrally_controlled": true,
            "has_override": false,
            "version": 0,
            "subject_template": "",
            "preheader_template": "",
            "message_template": "",
            "label": label,
        }));
    }
    Ok(JsonValue::Array(templates))
}

pub async fn update_email_template(
    conn: &Connection,
    org_id: i64,
    template_key: &str,
    payload: EmailTemplateUpdatePayload,
) -> Result<JsonValue, AppError> {
    let template_key = template_key.trim();
    if renderer::EmailTemplateId::parse_key(template_key).is_none() {
        return Err(AppError::UnprocessableEntity(
            "Unknown email template".to_string(),
        ));
    }
    if centrally_controlled_template_key(template_key) {
        return Err(AppError::Forbidden);
    }
    let subject = reject_header_injection(&payload.subject_template, "Email subject")?;
    let preheader = reject_header_injection(&payload.preheader_template, "Email preheader")?;
    let message = reject_header_injection(&payload.message_template, "Email message")?;
    if subject.is_empty() || preheader.is_empty() || message.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Subject, preheader, and message are required".to_string(),
        ));
    }
    let category = if template_key.contains("invoice")
        || template_key.contains("credit")
        || template_key.contains("statement")
        || template_key.contains("payment")
    {
        "customer"
    } else if template_key.contains("quote") || template_key == "portal_otp" {
        "portal"
    } else {
        "customer"
    };
    let purpose = if template_key.contains("invoice")
        || template_key.contains("credit")
        || template_key.contains("statement")
        || template_key.contains("payment")
    {
        "billing"
    } else if template_key.contains("quote") || template_key == "portal_otp" {
        "quotation"
    } else {
        "general"
    };

    let mut rows = conn
        .query(
            "SELECT version FROM email_templates WHERE org_id = ? AND scope_type = 'organization' AND template_key = ? LIMIT 1",
            [LibsqlValue::Integer(org_id), LibsqlValue::Text(template_key.to_string())],
        )
        .await?;
    let version = if let Some(row) = rows.next().await? {
        row.get::<i64>(0)?.saturating_add(1)
    } else {
        1
    };
    conn.execute(
        "INSERT INTO email_templates \
         (org_id, scope_type, template_key, category, purpose, supported, subject_template, preheader_template, message_template, version, updated_at) \
         VALUES (?, 'organization', ?, ?, ?, 1, ?, ?, ?, ?, datetime('now')) \
         ON CONFLICT(org_id, template_key) DO UPDATE SET \
           category=excluded.category, purpose=excluded.purpose, supported=excluded.supported, \
           subject_template=excluded.subject_template, preheader_template=excluded.preheader_template, \
           message_template=excluded.message_template, version=excluded.version, updated_at=excluded.updated_at",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(template_key.to_string()),
            LibsqlValue::Text(category.to_string()),
            LibsqlValue::Text(purpose.to_string()),
            LibsqlValue::Text(subject),
            LibsqlValue::Text(preheader),
            LibsqlValue::Text(message),
            LibsqlValue::Integer(version),
        ],
    )
    .await?;
    Ok(json!({
        "template_key": template_key,
        "category": category,
        "purpose": purpose,
        "supported": true,
        "centrally_controlled": false,
        "has_override": true,
        "version": version,
    }))
}

fn validate_template_purpose(purpose: &str) -> Result<&'static str, AppError> {
    match purpose {
        "quotation" => Ok("quotation"),
        "billing" => Ok("billing"),
        "account_security" => Ok("account_security"),
        "payroll" => Ok("payroll"),
        "general" => Ok("general"),
        _ => Err(AppError::UnprocessableEntity(
            "Unsupported email template purpose".to_string(),
        )),
    }
}

async fn get_template_instance(
    conn: &Connection,
    org_id: i64,
    template_id: i64,
) -> Result<JsonValue, AppError> {
    let mut rows = conn
        .query(
            "SELECT i.*, v.version_number, v.subject, v.preheader, v.message, v.cta_label, \
                    v.closing_content, v.variable_refs_json, \
                    CASE \
                      WHEN i.org_id = 0 THEN \
                        EXISTS (SELECT 1 FROM email_template_defaults od \
                                WHERE od.org_id = ? AND od.purpose = i.purpose AND od.template_id = i.id) \
                        OR (NOT EXISTS (SELECT 1 FROM email_template_defaults od \
                                        WHERE od.org_id = ? AND od.purpose = i.purpose) \
                            AND d.template_id IS NOT NULL) \
                      ELSE d.template_id IS NOT NULL \
                    END AS is_default \
             FROM email_template_instances i \
             LEFT JOIN email_template_versions v ON v.id = i.current_version_id \
             LEFT JOIN email_template_defaults d ON d.org_id = i.org_id AND d.purpose = i.purpose AND d.template_id = i.id \
             WHERE i.org_id = ? AND i.id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(template_id),
            ],
        )
        .await?;
    let Some(row) = rows.next().await? else {
        return Err(AppError::ResourceNotFound);
    };
    let instance = row_to_json(&row)?;
    while rows.next().await?.is_some() {}
    Ok(instance)
}

pub async fn list_email_template_instances(
    conn: &Connection,
    org_id: i64,
) -> Result<JsonValue, AppError> {
    let mut rows = conn
        .query(
            "SELECT i.*, v.version_number, v.subject, v.preheader, v.message, v.cta_label, \
                    v.closing_content, v.variable_refs_json, \
                    CASE \
                      WHEN i.org_id = 0 THEN \
                        EXISTS (SELECT 1 FROM email_template_defaults od \
                                WHERE od.org_id = ? AND od.purpose = i.purpose AND od.template_id = i.id) \
                        OR (NOT EXISTS (SELECT 1 FROM email_template_defaults od \
                                        WHERE od.org_id = ? AND od.purpose = i.purpose) \
                            AND d.template_id IS NOT NULL) \
                      ELSE d.template_id IS NOT NULL \
                    END AS is_default \
             FROM email_template_instances i \
             LEFT JOIN email_template_versions v ON v.id = i.current_version_id \
             LEFT JOIN email_template_defaults d ON d.org_id = i.org_id AND d.purpose = i.purpose AND d.template_id = i.id \
             WHERE i.org_id IN (?, 0) AND i.status != 'deleted' \
             ORDER BY i.is_system DESC, i.purpose, i.name",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(org_id),
            ],
        )
        .await?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().await? {
        out.push(row_to_json(&row)?);
    }
    Ok(JsonValue::Array(out))
}

pub async fn create_email_template_instance(
    conn: &Connection,
    org_id: i64,
    user_id: i64,
    payload: CreateEmailTemplatePayload,
) -> Result<JsonValue, AppError> {
    let purpose = validate_template_purpose(payload.purpose.trim())?.to_string();
    let name = reject_header_injection(&payload.name, "Template name")?;
    let description = reject_header_injection(
        payload.description.as_deref().unwrap_or_default(),
        "Template description",
    )?;
    if name.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Template name is required".to_string(),
        ));
    }
    let subject = reject_header_injection(&payload.subject, "Email subject")?;
    let preheader = reject_header_injection(&payload.preheader, "Email preheader")?;
    let message = reject_header_injection(&payload.message, "Email message")?;
    if subject.is_empty() || preheader.is_empty() || message.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Subject, preheader, and message are required".to_string(),
        ));
    }
    if let Err(detail) =
        renderer::validate_variable_refs_for_purpose(&payload.variable_refs, &purpose)
    {
        return Err(AppError::UnprocessableEntity(detail.to_string()));
    }
    let compatible = serde_json::to_string(&payload.compatible_document_types)
        .unwrap_or_else(|_| "[]".to_string());
    let variable_refs =
        serde_json::to_string(&payload.variable_refs).unwrap_or_else(|_| "[]".to_string());
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    tx.execute(
        "INSERT INTO email_template_instances \
         (org_id,name,description,purpose,category,compatible_document_types_json,is_system,status,created_by_user_id,updated_by_user_id) \
         VALUES (?, ?, ?, ?, 'customer', ?, 0, 'active', ?, ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(name),
            LibsqlValue::Text(description),
            LibsqlValue::Text(purpose.clone()),
            LibsqlValue::Text(compatible),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Integer(user_id),
        ],
    )
    .await
    .map_err(|err| {
        if err.to_string().to_lowercase().contains("unique") {
            AppError::Conflict("A template with this name already exists".to_string())
        } else {
            AppError::Database(err)
        }
    })?;
    let template_id = tx.last_insert_rowid();
    tx.execute(
        "INSERT INTO email_template_versions \
         (org_id,template_id,version_number,subject,preheader,message,cta_label,closing_content,variable_refs_json,created_by_user_id) \
         VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(template_id),
            LibsqlValue::Text(subject),
            LibsqlValue::Text(preheader),
            LibsqlValue::Text(message),
            LibsqlValue::Text(payload.cta_label),
            LibsqlValue::Text(payload.closing_content),
            LibsqlValue::Text(variable_refs),
            LibsqlValue::Integer(user_id),
        ],
    )
    .await?;
    let version_id = tx.last_insert_rowid();
    tx.execute(
        "UPDATE email_template_instances SET current_version_id = ? WHERE id = ? AND org_id = ?",
        [
            LibsqlValue::Integer(version_id),
            LibsqlValue::Integer(template_id),
            LibsqlValue::Integer(org_id),
        ],
    )
    .await?;
    tx.commit().await?;
    get_template_instance(conn, org_id, template_id).await
}

pub async fn update_email_template_instance(
    conn: &Connection,
    org_id: i64,
    user_id: i64,
    template_id: i64,
    payload: UpdateEmailTemplatePayload,
) -> Result<JsonValue, AppError> {
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut rows = tx
        .query(
            "SELECT id, is_system, status, current_version_id, name, description, purpose \
             FROM email_template_instances WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(template_id),
            ],
        )
        .await?;
    let Some(row) = rows.next().await? else {
        return Err(AppError::ResourceNotFound);
    };
    let is_system = row.get::<i64>(1).unwrap_or(0) == 1;
    let status = row.get::<String>(2).unwrap_or_default();
    let current_version_id = row.get::<i64>(3).unwrap_or(0);
    let existing_name = row.get::<String>(4).unwrap_or_default();
    let existing_description = row.get::<String>(5).unwrap_or_default();
    let purpose = row
        .get::<String>(6)
        .unwrap_or_else(|_| "general".to_string());
    while rows.next().await?.is_some() {}
    if is_system {
        return Err(AppError::Forbidden);
    }
    if status == "deleted" {
        return Err(AppError::Conflict(
            "Deleted templates cannot be edited".to_string(),
        ));
    }
    let mut version_rows = tx
        .query(
            "SELECT version_number, subject, preheader, message, cta_label, closing_content, variable_refs_json \
             FROM email_template_versions WHERE id = ? AND org_id = ?",
            [LibsqlValue::Integer(current_version_id), LibsqlValue::Integer(org_id)],
        )
        .await?;
    let Some(version_row) = version_rows.next().await? else {
        return Err(AppError::Conflict(
            "Template has no current version".to_string(),
        ));
    };
    let current_version = version_row.get::<i64>(0).unwrap_or(1);
    let existing_subject = version_row.get::<String>(1).unwrap_or_default();
    let existing_preheader = version_row.get::<String>(2).unwrap_or_default();
    let existing_message = version_row.get::<String>(3).unwrap_or_default();
    let existing_cta = version_row.get::<String>(4).unwrap_or_default();
    let existing_closing = version_row.get::<String>(5).unwrap_or_default();
    let existing_variable_refs = version_row
        .get::<String>(6)
        .unwrap_or_else(|_| "[]".to_string());
    while version_rows.next().await?.is_some() {}
    if let Some(expected) = payload.expected_version
        && expected != current_version
    {
        return Err(AppError::Conflict(
            "Template changed concurrently; reload and retry".to_string(),
        ));
    }
    let subject = payload
        .subject
        .map(|v| reject_header_injection(&v, "Email subject"))
        .transpose()?
        .unwrap_or(existing_subject);
    let preheader = payload
        .preheader
        .map(|v| reject_header_injection(&v, "Email preheader"))
        .transpose()?
        .unwrap_or(existing_preheader);
    let message = payload
        .message
        .map(|v| reject_header_injection(&v, "Email message"))
        .transpose()?
        .unwrap_or(existing_message);
    let cta = payload.cta_label.unwrap_or(existing_cta);
    let closing = payload.closing_content.unwrap_or(existing_closing);
    if let Some(ref refs) = payload.variable_refs
        && let Err(detail) = renderer::validate_variable_refs_for_purpose(refs, &purpose)
    {
        return Err(AppError::UnprocessableEntity(detail.to_string()));
    }
    let variable_refs = payload
        .variable_refs
        .map(|values| serde_json::to_string(&values).unwrap_or_else(|_| "[]".to_string()))
        .unwrap_or(existing_variable_refs);
    if subject.is_empty() || preheader.is_empty() || message.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Subject, preheader, and message are required".to_string(),
        ));
    }
    let name = payload
        .name
        .map(|v| reject_header_injection(&v, "Template name"))
        .transpose()?
        .unwrap_or(existing_name);
    let description = payload
        .description
        .map(|v| reject_header_injection(&v, "Template description"))
        .transpose()?
        .unwrap_or(existing_description);
    let next_version = current_version.saturating_add(1);
    tx.execute(
        "UPDATE email_template_instances SET name = ?, description = ?, updated_by_user_id = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Text(name),
            LibsqlValue::Text(description),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(template_id),
        ],
    )
    .await?;
    tx.execute(
        "INSERT INTO email_template_versions \
         (org_id,template_id,version_number,subject,preheader,message,cta_label,closing_content,variable_refs_json,created_by_user_id) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(template_id),
            LibsqlValue::Integer(next_version),
            LibsqlValue::Text(subject),
            LibsqlValue::Text(preheader),
            LibsqlValue::Text(message),
            LibsqlValue::Text(cta),
            LibsqlValue::Text(closing),
            LibsqlValue::Text(variable_refs),
            LibsqlValue::Integer(user_id),
        ],
    )
    .await?;
    let version_id = tx.last_insert_rowid();
    tx.execute(
        "UPDATE email_template_instances SET current_version_id = ? WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(version_id),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(template_id),
        ],
    )
    .await?;
    tx.commit().await?;
    get_template_instance(conn, org_id, template_id).await
}

pub async fn duplicate_email_template_instance(
    conn: &Connection,
    org_id: i64,
    user_id: i64,
    template_id: i64,
    payload: DuplicateEmailTemplatePayload,
) -> Result<JsonValue, AppError> {
    let source = get_template_instance(conn, org_id, template_id).await?;
    if source["is_system"].as_i64() == Some(1) {
        return Err(AppError::Forbidden);
    }
    let purpose = source["purpose"].as_str().unwrap_or("general").to_string();
    let category = source["category"]
        .as_str()
        .unwrap_or("customer")
        .to_string();
    let compatible = source["compatible_document_types_json"]
        .as_str()
        .unwrap_or("[]");
    let current_version_id = source["current_version_id"].as_i64().unwrap_or(0);
    let mut rows = conn
        .query(
            "SELECT subject, preheader, message, cta_label, closing_content, variable_refs_json \
             FROM email_template_versions WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(current_version_id),
            ],
        )
        .await?;
    let Some(row) = rows.next().await? else {
        return Err(AppError::Conflict(
            "Source template has no version".to_string(),
        ));
    };
    let version = (
        row.get::<String>(0).unwrap_or_default(),
        row.get::<String>(1).unwrap_or_default(),
        row.get::<String>(2).unwrap_or_default(),
        row.get::<String>(3).unwrap_or_default(),
        row.get::<String>(4).unwrap_or_default(),
        row.get::<String>(5).unwrap_or_else(|_| "[]".to_string()),
    );
    while rows.next().await?.is_some() {}
    let name = reject_header_injection(&payload.name, "Template name")?;
    if name.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Template name is required".to_string(),
        ));
    }
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    tx.execute(
        "INSERT INTO email_template_instances \
         (org_id,name,description,purpose,category,compatible_document_types_json,is_system,status,created_by_user_id,updated_by_user_id) \
         VALUES (?, ?, 'Duplicated template', ?, ?, ?, 0, 'active', ?, ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(name),
            LibsqlValue::Text(purpose),
            LibsqlValue::Text(category),
            LibsqlValue::Text(compatible.to_string()),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Integer(user_id),
        ],
    )
    .await
    .map_err(|err| {
        if err.to_string().to_lowercase().contains("unique") {
            AppError::Conflict("A template with this name already exists".to_string())
        } else {
            AppError::Database(err)
        }
    })?;
    let duplicate_id = tx.last_insert_rowid();
    tx.execute(
        "INSERT INTO email_template_versions \
         (org_id,template_id,version_number,subject,preheader,message,cta_label,closing_content,variable_refs_json,created_by_user_id) \
         VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(duplicate_id),
            LibsqlValue::Text(version.0),
            LibsqlValue::Text(version.1),
            LibsqlValue::Text(version.2),
            LibsqlValue::Text(version.3),
            LibsqlValue::Text(version.4),
            LibsqlValue::Text(version.5),
            LibsqlValue::Integer(user_id),
        ],
    )
    .await?;
    let version_id = tx.last_insert_rowid();
    tx.execute(
        "UPDATE email_template_instances SET current_version_id = ? WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(version_id),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(duplicate_id),
        ],
    )
    .await?;
    tx.commit().await?;
    get_template_instance(conn, org_id, duplicate_id).await
}

async fn revert_template_default_to_system(
    tx: &libsql::Transaction,
    org_id: i64,
    purpose: &str,
) -> Result<(), AppError> {
    tx.execute(
        "DELETE FROM email_template_defaults WHERE org_id = ? AND purpose = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(purpose.to_string()),
        ],
    )
    .await?;
    tx.execute(
        "INSERT OR IGNORE INTO email_template_defaults (org_id,purpose,template_id) \
         SELECT ?, ?, id FROM email_template_instances \
         WHERE org_id = 0 AND purpose = ? AND is_system = 1 AND status = 'active' ORDER BY id LIMIT 1",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(purpose.to_string()),
            LibsqlValue::Text(purpose.to_string()),
        ],
    )
    .await?;
    Ok(())
}

pub async fn archive_email_template_instance(
    conn: &Connection,
    org_id: i64,
    user_id: i64,
    template_id: i64,
) -> Result<JsonValue, AppError> {
    let instance = get_template_instance(conn, org_id, template_id).await?;
    if instance["is_system"].as_i64() == Some(1) {
        return Err(AppError::Forbidden);
    }
    let purpose = instance["purpose"]
        .as_str()
        .unwrap_or("general")
        .to_string();
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    tx.execute(
        "UPDATE email_template_instances SET status = 'archived', updated_by_user_id = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(user_id),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(template_id),
        ],
    )
    .await?;
    let mut default_rows = tx
        .query(
            "SELECT 1 FROM email_template_defaults WHERE org_id = ? AND purpose = ? AND template_id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(purpose.clone()),
                LibsqlValue::Integer(template_id),
            ],
        )
        .await?;
    let was_default = default_rows.next().await?.is_some();
    while default_rows.next().await?.is_some() {}
    drop(default_rows);
    if was_default {
        revert_template_default_to_system(&tx, org_id, &purpose).await?;
    }
    tx.commit().await?;
    get_template_instance(conn, org_id, template_id).await
}

pub async fn restore_archived_email_template_instance(
    conn: &Connection,
    org_id: i64,
    user_id: i64,
    template_id: i64,
) -> Result<JsonValue, AppError> {
    let instance = get_template_instance(conn, org_id, template_id).await?;
    if instance["is_system"].as_i64() == Some(1) {
        return Err(AppError::Forbidden);
    }
    conn.execute(
        "UPDATE email_template_instances SET status = 'active', updated_by_user_id = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(user_id),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(template_id),
        ],
    )
    .await?;
    get_template_instance(conn, org_id, template_id).await
}

pub async fn delete_email_template_instance(
    conn: &Connection,
    org_id: i64,
    template_id: i64,
) -> Result<JsonValue, AppError> {
    let instance = get_template_instance(conn, org_id, template_id).await?;
    if instance["is_system"].as_i64() == Some(1) {
        return Err(AppError::Forbidden);
    }
    if instance["status"].as_str() != Some("archived") {
        return Err(AppError::Conflict(
            "Only archived templates can be deleted".to_string(),
        ));
    }
    let mut refs = conn
        .query(
            "SELECT 1 FROM email_deliveries WHERE org_id = ? AND template_id = ? LIMIT 1",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(template_id),
            ],
        )
        .await?;
    let has_history = refs.next().await?.is_some();
    while refs.next().await?.is_some() {}
    drop(refs);
    if has_history {
        return Err(AppError::Conflict(
            "Template has historical communications and cannot be deleted; keep it archived"
                .to_string(),
        ));
    }
    conn.execute(
        "DELETE FROM email_template_versions WHERE org_id = ? AND template_id = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(template_id),
        ],
    )
    .await?;
    conn.execute(
        "DELETE FROM email_template_instances WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(template_id),
        ],
    )
    .await?;
    Ok(json!({"template_id": template_id, "deleted": true}))
}

pub async fn set_email_template_default(
    conn: &Connection,
    org_id: i64,
    user_id: i64,
    template_id: i64,
) -> Result<JsonValue, AppError> {
    let instance = get_template_instance(conn, org_id, template_id).await?;
    if instance["status"].as_str() != Some("active") {
        return Err(AppError::Conflict(
            "Archived templates cannot be organization defaults".to_string(),
        ));
    }
    let purpose = instance["purpose"]
        .as_str()
        .unwrap_or("general")
        .to_string();
    conn.execute(
        "INSERT INTO email_template_defaults (org_id,purpose,template_id,updated_by_user_id) \
         VALUES (?, ?, ?, ?) \
         ON CONFLICT(org_id,purpose) DO UPDATE SET template_id=excluded.template_id, \
         updated_by_user_id=excluded.updated_by_user_id, updated_at=datetime('now')",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(purpose.clone()),
            LibsqlValue::Integer(template_id),
            LibsqlValue::Integer(user_id),
        ],
    )
    .await?;
    Ok(json!({"purpose": purpose, "template_id": template_id, "is_default": true}))
}

pub async fn list_email_template_versions(
    conn: &Connection,
    org_id: i64,
    template_id: i64,
) -> Result<JsonValue, AppError> {
    get_template_instance(conn, org_id, template_id).await?;
    let mut rows = conn
        .query(
            "SELECT id, version_number, subject, preheader, message, cta_label, closing_content, \
                    variable_refs_json, created_by_user_id, created_at \
             FROM email_template_versions WHERE org_id = ? AND template_id = ? \
             ORDER BY version_number DESC",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(template_id),
            ],
        )
        .await?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().await? {
        out.push(row_to_json(&row)?);
    }
    Ok(JsonValue::Array(out))
}

pub async fn restore_email_template_version(
    conn: &Connection,
    org_id: i64,
    user_id: i64,
    template_id: i64,
    version_id: i64,
) -> Result<JsonValue, AppError> {
    let instance = get_template_instance(conn, org_id, template_id).await?;
    if instance["is_system"].as_i64() == Some(1) {
        return Err(AppError::Forbidden);
    }
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut rows = tx
        .query(
            "SELECT version_number, subject, preheader, message, cta_label, closing_content, variable_refs_json \
             FROM email_template_versions WHERE org_id = ? AND template_id = ? AND id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(template_id),
                LibsqlValue::Integer(version_id),
            ],
        )
        .await?;
    let Some(row) = rows.next().await? else {
        return Err(AppError::ResourceNotFound);
    };
    let version = (
        row.get::<String>(1).unwrap_or_default(),
        row.get::<String>(2).unwrap_or_default(),
        row.get::<String>(3).unwrap_or_default(),
        row.get::<String>(4).unwrap_or_default(),
        row.get::<String>(5).unwrap_or_default(),
        row.get::<String>(6).unwrap_or_else(|_| "[]".to_string()),
    );
    while rows.next().await?.is_some() {}
    drop(rows);
    let mut current_rows = tx
        .query(
            "SELECT COALESCE(MAX(version_number),0) FROM email_template_versions \
             WHERE org_id = ? AND template_id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(template_id),
            ],
        )
        .await?;
    let next_version = current_rows
        .next()
        .await?
        .and_then(|r| r.get::<i64>(0).ok())
        .unwrap_or(0)
        .saturating_add(1);
    drop(current_rows);
    tx.execute(
        "INSERT INTO email_template_versions \
         (org_id,template_id,version_number,subject,preheader,message,cta_label,closing_content,variable_refs_json,created_by_user_id) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(template_id),
            LibsqlValue::Integer(next_version),
            LibsqlValue::Text(version.0),
            LibsqlValue::Text(version.1),
            LibsqlValue::Text(version.2),
            LibsqlValue::Text(version.3),
            LibsqlValue::Text(version.4),
            LibsqlValue::Text(version.5),
            LibsqlValue::Integer(user_id),
        ],
    )
    .await?;
    let new_version_id = tx.last_insert_rowid();
    tx.execute(
        "UPDATE email_template_instances SET current_version_id = ?, updated_by_user_id = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(new_version_id),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(template_id),
        ],
    )
    .await?;
    tx.commit().await?;
    get_template_instance(conn, org_id, template_id).await
}

pub async fn restore_email_template(
    conn: &Connection,
    org_id: i64,
    template_key: &str,
) -> Result<JsonValue, AppError> {
    if centrally_controlled_template_key(template_key) {
        return Err(AppError::Forbidden);
    }
    if renderer::EmailTemplateId::parse_key(template_key).is_none() {
        return Err(AppError::UnprocessableEntity(
            "Unknown email template".to_string(),
        ));
    }
    conn.execute(
        "DELETE FROM email_templates WHERE org_id = ? AND scope_type = 'organization' AND template_key = ?",
        [LibsqlValue::Integer(org_id), LibsqlValue::Text(template_key.to_string())],
    )
    .await?;
    Ok(json!({"template_key": template_key, "restored": true}))
}

pub async fn preview_email_template(
    conn: &Connection,
    _config: &Config,
    org_id: i64,
    template_key: &str,
    payload: EmailTemplatePreviewPayload,
) -> Result<JsonValue, AppError> {
    let mut subject = None;
    let mut preheader = None;
    let mut message = None;
    let mut cta = None;
    let mut closing = None;
    let mut version = None;
    let mut purpose = "general".to_string();
    let template = if let Some(raw_id) = template_key.strip_prefix("instance:") {
        let id = raw_id.parse::<i64>().map_err(|_| {
            AppError::UnprocessableEntity("Invalid email template instance id".into())
        })?;
        let mut rows = conn.query(
            "SELECT i.system_template_key, i.current_version_id, i.is_system, v.subject, v.preheader, v.message, v.cta_label, v.closing_content, i.purpose \
             FROM email_template_instances i JOIN email_template_versions v ON v.id = i.current_version_id AND v.org_id = i.org_id AND v.template_id = i.id \
             WHERE i.org_id IN (?, 0) AND i.id = ? AND i.status = 'active'",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(id)],
        ).await?;
        let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
        let key = row
            .get::<Option<String>>(0)?
            .unwrap_or_else(|| "generic_document".into());
        version = Some(row.get::<i64>(1)?);
        purpose = row.get::<String>(8)?;
        if row.get::<i64>(2)? == 0 {
            subject = Some(row.get::<String>(3)?);
            preheader = Some(row.get::<String>(4)?);
            message = Some(row.get::<String>(5)?);
            cta = Some(row.get::<String>(6)?);
            closing = Some(row.get::<String>(7)?);
        }
        while rows.next().await?.is_some() {}
        renderer::EmailTemplateId::parse_key(&key)
            .ok_or_else(|| AppError::UnprocessableEntity("Unknown email template".into()))?
    } else {
        renderer::EmailTemplateId::parse_key(template_key)
            .ok_or_else(|| AppError::UnprocessableEntity("Unknown email template".into()))?
    };
    if payload.expected_template_version.is_some() && payload.expected_template_version != version {
        return Err(AppError::Conflict(
            "The template changed. Load its current version before previewing.".into(),
        ));
    }
    if subject.is_none() {
        let mut rows = conn.query("SELECT subject_template, preheader_template, message_template FROM email_templates WHERE org_id = ? AND scope_type = 'organization' AND template_key = ? LIMIT 1", [LibsqlValue::Integer(org_id), LibsqlValue::Text(template.key().into())]).await?;
        if let Some(row) = rows.next().await? {
            subject = Some(row.get(0)?);
            preheader = Some(row.get(1)?);
            message = Some(row.get(2)?);
        }
        while rows.next().await?.is_some() {}
    }
    let protected = centrally_controlled_template_key(template.key());
    let overrides = if protected {
        None
    } else {
        Some(renderer::EmailTemplateOverrides {
            subject: payload.subject_template.or(subject),
            preheader: payload.preheader_template.or(preheader),
            message: payload.message_template.or(message),
        })
    };
    let cta = if protected {
        None
    } else {
        payload.cta_label.or(cta)
    };
    let closing = if protected {
        None
    } else {
        payload.closing_content.or(closing)
    };
    // Library editing is explicitly sample-context rendering, separate from document previews.
    if template_key.starts_with("instance:") && !protected {
        for text in overrides
            .as_ref()
            .into_iter()
            .flat_map(|value| [&value.subject, &value.preheader, &value.message])
            .chain([&cta, &closing])
            .flatten()
        {
            document::validate_text(text, &purpose)?;
        }
    }
    let (_, org_name, org_email) = load_raw_email_settings(conn, org_id).await?;
    let rendered = renderer::render_email_with_content(
        template,
        &payload.variables,
        &renderer::EmailBrand {
            organization_name: org_name.clone(),
            from_name: org_name,
            support_email: org_email,
            ..Default::default()
        },
        overrides.as_ref(),
        cta.as_deref(),
        closing.as_deref(),
    );
    Ok(
        json!({"subject": rendered.subject, "preheader": rendered.preheader, "text_body": rendered.text_body, "html_body": rendered.html_body, "template_version": version}),
    )
}

pub async fn send_test_email(
    conn: &Connection,
    config: &Config,
    org_id: i64,
    user_id: i64,
    recipient_email: &str,
) -> Result<JsonValue, AppError> {
    let limiters = email_rate_limiters(config)?;
    check_email_rate_limit(
        &limiters.org_test,
        &format!("email-test:org:{org_id}"),
        "Too many test email requests. Please wait before trying again.",
    )?;
    let recipient = validate_email_address(recipient_email)?;
    let (mut settings, org_name, org_email) = load_raw_email_settings(conn, org_id).await?;
    let expected_version = settings.config_version;
    let from_name = if settings.from_name.is_empty() {
        if org_name.is_empty() {
            "SoloHQ".to_string()
        } else {
            org_name.clone()
        }
    } else {
        settings.from_name.clone()
    };
    let reply_to = if !settings.reply_to.is_empty() {
        Some(settings.reply_to.clone())
    } else {
        org_email.clone()
    };
    let resolved = match resolve_email_provider(&settings, config, org_email.as_deref()) {
        Ok(p) => match p.for_purpose(&settings, Some(renderer::EmailPurpose::General)) {
            Ok(resolved) => resolved,
            Err(err) => return Err(err),
        },
        Err(err) => {
            settings.last_test_sent_at = None;
            settings.last_test_fingerprint = None;
            settings.last_test_error = Some(sanitize_provider_error(&err.to_string()));
            let _ =
                persist_test_outcome_if_version_matches(conn, org_id, expected_version, &settings)
                    .await;
            return Err(err);
        }
    };
    let fingerprint = resolved.verification_fingerprint(&settings);
    if matches!(
        resolved,
        ResolvedEmailProvider::PlatformResend { .. }
            | ResolvedEmailProvider::PlatformPostmark { .. }
    ) {
        check_email_rate_limit(
            &limiters.platform_global,
            "email-platform:global",
            "Platform outbound email capacity limit reached. Please retry shortly.",
        )?;
    }
    let provider_name = resolved.provider_name();
    let idem = format!("solohq-org-{org_id}-test-{}", uuid::Uuid::new_v4());
    let rendered = renderer::render_email(
        renderer::EmailTemplateId::ProviderTest,
        &renderer::EmailTemplateVariables {
            contact_name: None,
            organization_name: Some(if org_name.is_empty() {
                "SoloHQ".to_string()
            } else {
                org_name.clone()
            }),
            product_name: Some("SoloHQ".to_string()),
            ..Default::default()
        },
        &renderer::EmailBrand {
            organization_name: org_name.clone(),
            from_name: from_name.clone(),
            support_email: org_email.clone(),
            website_url: None,
            logo_url: None,
            brand_color: None,
        },
        None,
    );
    let resolved_reply_to = if matches!(
        resolved,
        ResolvedEmailProvider::PlatformResend { .. }
            | ResolvedEmailProvider::PlatformPostmark { .. }
            | ResolvedEmailProvider::PlatformDevSandbox { .. }
    ) {
        purpose_reply_to(&settings, Some(renderer::EmailPurpose::General)).or(reply_to.clone())
    } else {
        reply_to.clone()
    };
    let result = dispatch_resolved_email(
        &resolved,
        &settings,
        config,
        &from_name,
        resolved_reply_to.as_deref(),
        &recipient,
        &EmailCopies::default(),
        &rendered.subject,
        &rendered.text_body,
        Some(&rendered.html_body),
        None,
        Some(&idem),
    )
    .await;

    match result {
        Ok(msg_id) => {
            let now = chrono::Utc::now().to_rfc3339();
            settings.last_test_sent_at = Some(now.clone());
            settings.last_test_fingerprint = Some(fingerprint);
            settings.last_test_error = None;
            let _ =
                persist_test_outcome_if_version_matches(conn, org_id, expected_version, &settings)
                    .await?;
            let _ = emit_event_full(
                conn,
                Some(org_id),
                "org.email_test_sent",
                Some("orgs"),
                Some(org_id),
                Some(&json!({ "mode": settings.mode, "provider": provider_name })),
                Some(user_id),
            )
            .await;
            Ok(json!({
                "ok": true,
                "provider": provider_name,
                "from_email": resolved.sender_addr(),
                "sent_at": now,
                "provider_message_id": msg_id,
            }))
        }
        Err(err) => {
            settings.last_test_sent_at = None;
            settings.last_test_fingerprint = None;
            settings.last_test_error = Some(sanitize_provider_error(&err.to_string()));
            let _ =
                persist_test_outcome_if_version_matches(conn, org_id, expected_version, &settings)
                    .await;
            Err(err)
        }
    }
}

pub async fn send_platform_security_email(
    config: &Config,
    recipient_email: &str,
    subject: &str,
    text_body: &str,
    html_body: &str,
    idempotency_key: &str,
) -> Result<String, AppError> {
    let limiters = email_rate_limiters(config)?;
    let recipient = validate_email_address(recipient_email)?;
    let settings = OrgEmailSettings {
        mode: "platform".to_string(),
        from_name: "SoloHQ".to_string(),
        ..Default::default()
    };
    let resolved = resolve_email_provider(&settings, config, None)?;
    if matches!(
        resolved,
        ResolvedEmailProvider::PlatformResend { .. }
            | ResolvedEmailProvider::PlatformPostmark { .. }
    ) {
        check_email_rate_limit(
            &limiters.platform_global,
            "email-platform:global",
            "Platform outbound email capacity limit reached. Please retry shortly.",
        )?;
    }
    dispatch_resolved_email(
        &resolved,
        &settings,
        config,
        "SoloHQ",
        None,
        &recipient,
        &EmailCopies::default(),
        subject,
        text_body,
        Some(html_body),
        None,
        Some(idempotency_key),
    )
    .await
}

pub async fn send_org_email(
    conn: &Connection,
    config: &Config,
    storage: &ObjectStorage,
    input: SendEmailInput,
) -> Result<JsonValue, AppError> {
    send_org_email_inner(conn, config, storage, input, None, EmailCopies::default(), None).await
}

pub async fn send_org_email_at_settings_version(
    conn: &Connection,
    config: &Config,
    storage: &ObjectStorage,
    input: SendEmailInput,
    expected_version: u64,
) -> Result<JsonValue, AppError> {
    send_org_email_inner(
        conn,
        config,
        storage,
        input,
        Some(expected_version),
        EmailCopies::default(),
        None,
    )
    .await
}

pub async fn send_org_email_with_copies_at_settings_version(
    conn: &Connection,
    config: &Config,
    storage: &ObjectStorage,
    input: SendEmailInput,
    expected_version: u64,
    copies: EmailCopies,
) -> Result<JsonValue, AppError> {
    send_org_email_inner(conn, config, storage, input, Some(expected_version), copies, None).await
}

/// Send only if the actual attached bytes still match the retained document hash.
pub async fn send_org_email_with_verified_attachment(
    conn: &Connection, config: &Config, storage: &ObjectStorage,
    input: SendEmailInput, expected_sha256: &str,
) -> Result<JsonValue, AppError> {
    send_org_email_inner(conn, config, storage, input, None, EmailCopies::default(), Some(expected_sha256)).await
}

async fn send_org_email_inner(
    conn: &Connection,
    config: &Config,
    storage: &ObjectStorage,
    input: SendEmailInput,
    expected_settings_version: Option<u64>,
    copies: EmailCopies,
    expected_attachment_sha256: Option<&str>,
) -> Result<JsonValue, AppError> {
    let limiters = email_rate_limiters(config)?;
    check_email_rate_limit(
        &limiters.org_outbound,
        &format!("email-org:{}", input.org_id),
        "Organization outbound email rate limit exceeded. Please retry shortly.",
    )?;
    let recipient = validate_email_address(&input.recipient_email)?;
    let copies = validate_email_copies(&recipient, &copies.cc, &copies.bcc)?;
    let _ = reject_header_injection(&input.subject, "Subject")?;
    let (settings, org_name, org_email) = load_raw_email_settings(conn, input.org_id).await?;
    if expected_settings_version.is_some_and(|expected| expected != settings.config_version) {
        return Err(AppError::Conflict(
            "Sender configuration changed. Reopen the email before sending.".into(),
        ));
    }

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
    let reply_to = if !settings.reply_to.is_empty() {
        Some(settings.reply_to.clone())
    } else {
        org_email.clone()
    };

    let fallback_template = input
        .template_key
        .as_deref()
        .and_then(renderer::EmailTemplateId::parse_key)
        .unwrap_or(renderer::EmailTemplateId::GenericDocument);
    let fallback_render = if input.html_body.is_some() {
        None
    } else {
        Some(renderer::render_email(
            fallback_template,
            &renderer::EmailTemplateVariables {
                contact_name: None,
                organization_name: Some(org_name.clone()),
                product_name: Some("SoloHQ".to_string()),
                message: Some(input.text_body.clone()),
                ..Default::default()
            },
            &renderer::EmailBrand {
                organization_name: org_name.clone(),
                from_name: from_name.clone(),
                support_email: org_email.clone(),
                website_url: None,
                logo_url: None,
                brand_color: None,
            },
            Some(&renderer::EmailTemplateOverrides {
                subject: Some(input.subject.clone()),
                preheader: None,
                message: Some(input.text_body.clone()),
            }),
        ))
    };
    let render_subject = fallback_render
        .as_ref()
        .map(|rendered| rendered.subject.as_str())
        .unwrap_or(input.subject.as_str());
    let render_text = fallback_render
        .as_ref()
        .map(|rendered| rendered.text_body.as_str())
        .unwrap_or(input.text_body.as_str());
    let render_html = fallback_render
        .as_ref()
        .map(|rendered| rendered.html_body.as_str())
        .or(input.html_body.as_deref());

    let mut attachment: Option<(String, Vec<u8>)> = None;
    if let Some(key) = input
        .attachment_storage_key
        .as_deref()
        .filter(|key| !key.trim().is_empty())
    {
        if !storage.configured() {
            return Err(AppError::ServiceUnavailable(
                "The document PDF is unavailable. No email was sent.".into(),
            ));
        }
        let (bytes, _) = storage.download(key).await.map_err(|_| {
            AppError::ServiceUnavailable(
                "The document PDF could not be loaded. No email was sent.".into(),
            )
        })?;
        if expected_attachment_sha256.is_some_and(|expected| format!("{:x}", Sha256::digest(&bytes)) != expected) {
            return Err(AppError::Conflict("The saved PDF failed its integrity check. No email was sent.".into()));
        }
        attachment = Some((
            input
                .attachment_filename
                .clone()
                .unwrap_or_else(|| "document.pdf".into()),
            bytes,
        ));
    }
    if expected_attachment_sha256.is_some() && attachment.is_none() {
        return Err(AppError::Conflict("The saved PDF is unavailable. No email was sent.".into()));
    }

    let (provider_name, send_result) =
        match resolve_email_provider(&settings, config, org_email.as_deref()) {
            Ok(resolved) => {
                let resolved = match resolved.for_purpose(&settings, input.sender_purpose) {
                    Ok(resolved) => resolved,
                    Err(err) => return Err(err),
                };
                let resolved_reply_to = if matches!(
                    resolved,
                    ResolvedEmailProvider::PlatformResend { .. }
                        | ResolvedEmailProvider::PlatformPostmark { .. }
                        | ResolvedEmailProvider::PlatformDevSandbox { .. }
                ) {
                    purpose_reply_to(&settings, input.sender_purpose).or(reply_to.clone())
                } else {
                    reply_to.clone()
                };
                if matches!(
                    resolved,
                    ResolvedEmailProvider::PlatformResend { .. }
                        | ResolvedEmailProvider::PlatformPostmark { .. }
                ) && let Err(limit_err) = check_email_rate_limit(
                    &limiters.platform_global,
                    "email-platform:global",
                    "Platform outbound email capacity limit reached. Please retry shortly.",
                ) {
                    (resolved.provider_name(), Err(limit_err))
                } else {
                    let pname = resolved.provider_name();
                    let res = dispatch_resolved_email(
                        &resolved,
                        &settings,
                        config,
                        &from_name,
                        resolved_reply_to.as_deref(),
                        &recipient,
                        &copies,
                        render_subject,
                        render_text,
                        render_html,
                        attachment,
                        Some(&idempotency_key),
                    )
                    .await;
                    (pname, res)
                }
            }
            Err(err) => (settings.mode.as_str(), Err(err)),
        };

    let mut resolved_template_id = input.template_id;
    let mut resolved_template_version = input.template_version;
    if resolved_template_id.is_none()
        && let Some(key) = input.template_key.as_deref()
    {
        let mut template_rows = match conn
            .query(
                "SELECT id, current_version_id FROM email_template_instances \
                 WHERE org_id IN (?, 0) AND system_template_key = ? AND status = 'active' \
                 ORDER BY CASE WHEN org_id = ? THEN 0 ELSE 1 END LIMIT 1",
                [
                    LibsqlValue::Integer(input.org_id),
                    LibsqlValue::Text(key.to_string()),
                    LibsqlValue::Integer(input.org_id),
                ],
            )
            .await
        {
            Ok(rows) => rows,
            Err(_) => {
                return Err(AppError::Internal(
                    "Unable to resolve email template for delivery".to_string(),
                ));
            }
        };
        if let Some(row) = template_rows.next().await.unwrap_or(None) {
            resolved_template_id = row.get::<i64>(0).ok();
            resolved_template_version = row.get::<i64>(1).ok();
        }
        while template_rows.next().await?.is_some() {}
    } else if resolved_template_id.is_some() && resolved_template_version.is_none() {
        let mut version_rows = conn
            .query(
                "SELECT current_version_id FROM email_template_instances \
                 WHERE org_id = ? AND id = ? AND status = 'active'",
                [
                    LibsqlValue::Integer(input.org_id),
                    LibsqlValue::Integer(resolved_template_id.unwrap_or(0)),
                ],
            )
            .await?;
        if let Some(row) = version_rows.next().await? {
            resolved_template_version = row.get::<i64>(0).ok();
        }
        while version_rows.next().await?.is_some() {}
    }

    let sensitive_template = input.template_key.as_deref().is_some_and(|key| {
        matches!(
            key,
            "portal_otp"
                | "email_verification"
                | "password_reset"
                | "password_changed"
                | "new_sign_in"
        )
    });
    let rendered_snapshot = if sensitive_template {
        None
    } else {
        Some((
            render_subject.to_string(),
            render_html.unwrap_or("").to_string(),
            render_text.to_string(),
        ))
    };
    let clean_input = SendEmailInput {
        recipient_email: recipient,
        template_id: resolved_template_id,
        template_version: resolved_template_version,
        rendered_snapshot,
        ..input
    };

    match send_result {
        Ok(msg_id) => {
            let delivery = insert_delivery_row(
                conn,
                config,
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
                    "cc_count": copies.cc.len(), "bcc_count": copies.bcc.len(),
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
                config,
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
                    "cc_count": copies.cc.len(), "bcc_count": copies.bcc.len(),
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

/// Checks whether at least one confirmed successful send exists for the document
/// across all persisted delivery rows (not capped by `list_document_deliveries`'s LIMIT).
pub async fn has_document_sent_email(
    conn: &Connection,
    org_id: i64,
    document_id: i64,
) -> Result<bool, AppError> {
    let mut rows = conn
        .query(
            "SELECT EXISTS(SELECT 1 FROM email_deliveries WHERE org_id = ? AND entity_type = 'document' AND entity_id = ? AND LOWER(status) IN ('sent', 'delivered', 'opened'))",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(document_id)],
        )
        .await?;
    let found = rows
        .next()
        .await?
        .and_then(|r| r.get::<i64>(0).ok())
        .unwrap_or(0)
        != 0;
    Ok(found)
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

    if let Err(error) = conn.execute(
        "INSERT INTO document_follow_ups (org_id, document_id, channel, note, created_by_user_id) VALUES (?, ?, ?, ?, ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(document_id),
            LibsqlValue::Text(ch.to_string()),
            LibsqlValue::Text(trimmed_note.to_string()),
            user_id.map(LibsqlValue::Integer).unwrap_or(LibsqlValue::Null),
        ],
    )
    .await
    {
        return Err(AppError::Database(error));
    }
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
    fn smtp_mime_alternative_and_pdf_attachment_are_buildable() {
        let from = "Billing <billing@example.com>".parse::<Mailbox>().unwrap();
        let to = "Customer <customer@example.com>"
            .parse::<Mailbox>()
            .unwrap();
        let message = Message::builder()
            .from(from)
            .to(to)
            .subject("UTF-8: Invoice INV-1")
            .multipart(
                MultiPart::mixed()
                    .multipart(
                        MultiPart::alternative()
                            .singlepart(SinglePart::plain("Plain invoice text".to_string()))
                            .singlepart(SinglePart::html("<p>HTML invoice text</p>".to_string())),
                    )
                    .singlepart(Attachment::new("INV-1.pdf".to_string()).body(
                        b"%PDF-1.4 test".to_vec(),
                        ContentType::parse("application/pdf").unwrap(),
                    )),
            )
            .unwrap();
        let formatted = message.formatted();
        let raw = String::from_utf8_lossy(&formatted);
        assert!(raw.contains("multipart/alternative"));
        assert!(raw.contains("multipart/mixed"));
        assert!(raw.contains("Plain invoice text"));
        assert!(raw.contains("HTML invoice text"));
        assert!(raw.contains("INV-1.pdf"));
    }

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

    static TEST_ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn seal_and_open_smtp_password_roundtrips() {
        let _guard = TEST_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let prev_pii = std::env::var("PII_ENCRYPTION_KEY").ok();
        unsafe {
            std::env::set_var("PII_ENCRYPTION_KEY", Fernet::generate_key());
        }
        let cfg = test_config();
        let sealed = seal_secret(&cfg, "my-smtp-secret").unwrap();
        assert_ne!(sealed, "my-smtp-secret");
        assert_eq!(
            open_secret(&cfg, &sealed).as_deref(),
            Some("my-smtp-secret")
        );
        unsafe {
            match prev_pii {
                Some(v) => std::env::set_var("PII_ENCRYPTION_KEY", v),
                None => std::env::remove_var("PII_ENCRYPTION_KEY"),
            }
        }
    }

    fn test_config() -> Config {
        Config {
            database_url: String::new(),
            database_token: String::new(),
            local_db_path: None,
            port: 8081,
            rust_log: "info".to_string(),
            jwt_secret: "unit-test-secret".to_string(),
            jwt_issuer: "rook".to_string(),
            jwt_audience: "rook".to_string(),
            oci_par_url: None,
            backup_encryption_key: Some(Fernet::generate_key()),
        }
    }

    #[test]
    fn header_injection_and_ssrf_hosts_are_rejected() {
        let cfg = test_config();
        assert!(reject_header_injection("Acme\r\nBcc: evil@attacker.test", "from_name").is_err());
        assert!(reject_header_injection("a@b.com\n", "from_email").is_err());
        assert!(reject_header_injection("a@b.com\0", "reply_to").is_err());
        assert!(reject_header_injection("Acme Billing LLC", "from_name").is_ok());

        for bad_host in [
            "localhost",
            "127.0.0.1",
            "169.254.169.254",
            "10.0.0.5",
            "192.168.1.1",
            "::1",
            "metadata.google.internal",
            "smtp.internal",
        ] {
            assert!(
                validate_smtp_host_syntax(bad_host, &cfg).is_err(),
                "expected {} to be rejected",
                bad_host
            );
        }
        assert!(validate_smtp_host_syntax("smtp.office365.com", &cfg).is_ok());
    }

    #[test]
    fn resolve_email_provider_respects_explicit_mode_without_silent_fallback() {
        let _guard = TEST_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let prev_pii = std::env::var("PII_ENCRYPTION_KEY").ok();
        unsafe {
            std::env::set_var("PII_ENCRYPTION_KEY", Fernet::generate_key());
        }
        let cfg = test_config();

        // Custom Resend with missing key fails without falling back to platform
        let missing_resend = OrgEmailSettings {
            mode: "resend".to_string(),
            from_email: "billing@tenant.test".to_string(),
            ..Default::default()
        };
        assert!(matches!(
            resolve_email_provider(&missing_resend, &cfg, None),
            Err(AppError::UnprocessableEntity(_))
        ));

        // Custom Resend with encrypted key succeeds even without platform env vars
        let valid_resend = OrgEmailSettings {
            mode: "resend".to_string(),
            from_email: "billing@tenant.test".to_string(),
            resend_api_key_enc: Some(seal_secret(&cfg, "re_tenant_1234567890").unwrap()),
            ..Default::default()
        };
        match resolve_email_provider(&valid_resend, &cfg, None).unwrap() {
            ResolvedEmailProvider::CustomResend { api_key, from_addr } => {
                assert_eq!(api_key, "re_tenant_1234567890");
                assert_eq!(from_addr, "billing@tenant.test");
            }
            other => panic!(
                "expected CustomResend, got {:?}",
                std::mem::discriminant(&other)
            ),
        }

        // Custom SMTP with missing host fails without falling back to platform
        let missing_smtp = OrgEmailSettings {
            mode: "smtp".to_string(),
            from_email: "billing@tenant.test".to_string(),
            ..Default::default()
        };
        assert!(matches!(
            resolve_email_provider(&missing_smtp, &cfg, None),
            Err(AppError::UnprocessableEntity(_))
        ));

        // Custom SMTP with host + from_email succeeds
        let valid_smtp = OrgEmailSettings {
            mode: "smtp".to_string(),
            from_email: "billing@tenant.test".to_string(),
            smtp_host: "smtp.office365.com".to_string(),
            smtp_port: 587,
            smtp_use_tls: true,
            smtp_encryption: Some("starttls".to_string()),
            ..Default::default()
        };
        assert!(matches!(
            resolve_email_provider(&valid_smtp, &cfg, None),
            Ok(ResolvedEmailProvider::CustomSmtp { .. })
        ));
        unsafe {
            match prev_pii {
                Some(v) => std::env::set_var("PII_ENCRYPTION_KEY", v),
                None => std::env::remove_var("PII_ENCRYPTION_KEY"),
            }
        }
    }

    #[test]
    fn ipv4_mapped_ipv6_and_reserved_smtp_ips_are_blocked() {
        for addr in [
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
            "::ffff:10.0.0.1",
            "100.64.0.1",
            "198.18.0.1",
            "240.0.0.1",
            "64:ff9b::127.0.0.1",
            "2001:db8::1",
            "fec0::1",
        ] {
            let parsed: std::net::IpAddr = addr.parse().unwrap();
            assert!(
                is_disallowed_smtp_ip(parsed),
                "expected {} to be blocked",
                addr
            );
        }
        assert!(!is_disallowed_smtp_ip("1.1.1.1".parse().unwrap()));
        assert!(!is_disallowed_smtp_ip(
            "2606:4700:4700::1111".parse().unwrap()
        ));
    }

    #[test]
    fn seal_secret_fails_closed_in_production_and_sanitizes_errors() {
        let _guard = TEST_ENV_LOCK.lock().unwrap();
        let prev_env = std::env::var("ENVIRONMENT").ok();
        let prev_pii = std::env::var("PII_ENCRYPTION_KEY").ok();
        unsafe {
            std::env::set_var("ENVIRONMENT", "production");
            std::env::remove_var("PII_ENCRYPTION_KEY");
        }
        let mut cfg = test_config();
        cfg.backup_encryption_key = None;
        assert!(matches!(
            seal_secret(&cfg, "secret-value"),
            Err(AppError::ServiceUnavailable(_))
        ));

        // Plaintext SMTP ("none") is also rejected in production
        let none_smtp = OrgEmailSettings {
            mode: "smtp".to_string(),
            from_email: "billing@tenant.test".to_string(),
            smtp_host: "smtp.office365.com".to_string(),
            smtp_port: 25,
            smtp_use_tls: false,
            smtp_encryption: Some("none".to_string()),
            ..Default::default()
        };
        assert!(matches!(
            resolve_email_provider(&none_smtp, &cfg, None),
            Err(AppError::UnprocessableEntity(_))
        ));

        // Sanitizer strips control chars and redacts tokens and URL credentials
        let sanitized = sanitize_provider_error(
            "Upstream\r\nerror with Bearer super_secret_jwt and re_1234567890 and https://user:pass@relay.example.com/hook",
        );
        assert!(!sanitized.contains('\r'));
        assert!(!sanitized.contains('\n'));
        assert!(!sanitized.contains("super_secret_jwt"));
        assert!(!sanitized.contains("re_1234567890"));
        assert!(!sanitized.contains("user:pass"));

        // Key separation: backup key alone cannot seal new credentials in production,
        // but open_secret retains legacy decryption compatibility for old backup-sealed secrets.
        let backup_only_cfg = Config {
            backup_encryption_key: Some(Fernet::generate_key()),
            ..test_config()
        };
        assert!(matches!(
            seal_secret(&backup_only_cfg, "new-secret"),
            Err(AppError::ServiceUnavailable(_))
        ));
        let legacy_cipher = Fernet::new(backup_only_cfg.backup_encryption_key.as_ref().unwrap())
            .unwrap()
            .encrypt(b"legacy-smtp-pw");
        assert_eq!(
            open_secret(&backup_only_cfg, &legacy_cipher).as_deref(),
            Some("legacy-smtp-pw")
        );

        // Rate limit config validation rejects 0, negative, non-integer, and excessive values
        assert!(
            Config::parse_email_rate_limit("NONEXISTENT_TEST_LIMIT", 10, 10_000).unwrap() == 10
        );
        unsafe {
            std::env::set_var("EMAIL_ORG_RATE_LIMIT_PER_MIN", "0");
        }
        assert!(cfg.email_org_rate_limit_per_min().is_err());
        unsafe {
            std::env::set_var("EMAIL_ORG_RATE_LIMIT_PER_MIN", "-5");
        }
        assert!(cfg.email_org_rate_limit_per_min().is_err());
        unsafe {
            std::env::set_var("EMAIL_ORG_RATE_LIMIT_PER_MIN", "abc");
        }
        assert!(cfg.email_org_rate_limit_per_min().is_err());
        unsafe {
            std::env::set_var("EMAIL_ORG_RATE_LIMIT_PER_MIN", "999999");
        }
        assert!(cfg.email_org_rate_limit_per_min().is_err());
        unsafe {
            std::env::remove_var("EMAIL_ORG_RATE_LIMIT_PER_MIN");
        }

        unsafe {
            match prev_env {
                Some(v) => std::env::set_var("ENVIRONMENT", v),
                None => std::env::remove_var("ENVIRONMENT"),
            }
            match prev_pii {
                Some(v) => std::env::set_var("PII_ENCRYPTION_KEY", v),
                None => std::env::remove_var("PII_ENCRYPTION_KEY"),
            }
        }
    }

    #[test]
    fn historical_snapshot_redacts_authentication_secrets() {
        let snapshot = concat!(
            "<a href=\"https://app.example.test/portal/abc?token=secret-token-123&code=987654\">Open</a> ",
            "otp=112233 reset_password=true payment_token=secret-payment",
        );
        let redacted = redact_snapshot(snapshot);
        assert!(!redacted.contains("secret-token-123"));
        assert!(!redacted.contains("987654"));
        assert!(!redacted.contains("112233"));
        assert!(!redacted.contains("secret-payment"));
        assert!(redacted.contains("[REDACTED]"));
        assert!(redacted.contains("https://app.example.test/portal/abc"));
    }

    #[test]
    fn template_variable_validation_rejects_unknown_and_unsafe_refs() {
        assert!(
            renderer::validate_variable_refs(&[
                "document_reference".to_string(),
                "amount".to_string(),
                "action_url".to_string(),
            ])
            .is_ok()
        );
        for refs in [
            vec!["unknown_variable".to_string()],
            vec!["document.reference".to_string()],
            vec!["action_url<script>".to_string()],
        ] {
            assert!(renderer::validate_variable_refs(&refs).is_err());
        }
        assert!(
            renderer::validate_variable_refs_for_purpose(
                &["otp_code".to_string()],
                "account_security"
            )
            .is_ok()
        );
        assert!(
            renderer::validate_variable_refs_for_purpose(&["otp_code".to_string()], "quotation")
                .is_err()
        );
    }

    #[test]
    fn protected_security_templates_reject_tenant_overrides() {
        for key in [
            "portal_otp",
            "email_verification",
            "password_reset",
            "password_changed",
            "new_sign_in",
        ] {
            assert!(centrally_controlled_template_key(key));
        }
        assert!(!centrally_controlled_template_key("invoice_issued"));
        assert!(!centrally_controlled_template_key("quotation_issued"));
    }
}
