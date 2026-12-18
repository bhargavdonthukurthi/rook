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
}

#[derive(Debug, Deserialize)]
pub struct EmailTemplateUpdatePayload {
    pub subject_template: String,
    pub preheader_template: String,
    pub message_template: String,
}

#[derive(Debug, Deserialize)]
pub struct EmailTemplatePreviewPayload {
    #[serde(default)]
    pub variables: renderer::EmailTemplateVariables,
    #[serde(default)]
    pub subject_template: Option<String>,
    #[serde(default)]
    pub preheader_template: Option<String>,
    #[serde(default)]
    pub message_template: Option<String>,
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

fn seal_secret(config: &Config, secret: &str) -> Result<String, AppError> {
    let fernets = primary_credential_fernets(config)?;
    Ok(fernets[0].encrypt(secret.as_bytes()))
}

fn open_secret(config: &Config, token: &str) -> Option<String> {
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
    config: &Config,
    org_id: i64,
    template_key: &str,
    payload: EmailTemplatePreviewPayload,
) -> Result<JsonValue, AppError> {
    let Some(template) = renderer::EmailTemplateId::parse_key(template_key) else {
        return Err(AppError::UnprocessableEntity(
            "Unknown email template".to_string(),
        ));
    };
    let mut subject_override = payload.subject_template;
    let mut preheader_override = payload.preheader_template;
    let mut message_override = payload.message_template;
    let mut rows = conn
        .query(
            "SELECT subject_template, preheader_template, message_template FROM email_templates WHERE org_id = ? AND scope_type = 'organization' AND template_key = ? LIMIT 1",
            [LibsqlValue::Integer(org_id), LibsqlValue::Text(template_key.to_string())],
        )
        .await?;
    if let Some(row) = rows.next().await?
        && (subject_override.is_none()
            && preheader_override.is_none()
            && message_override.is_none())
    {
        subject_override = Some(row.get::<String>(0)?);
        preheader_override = Some(row.get::<String>(1)?);
        message_override = Some(row.get::<String>(2)?);
    }
    let mut org_rows = conn
        .query(
            "SELECT name, email FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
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
    let rendered = renderer::render_email(
        template,
        &payload.variables,
        &renderer::EmailBrand {
            organization_name: org_name.clone(),
            from_name: org_name,
            support_email,
            website_url: config.validated_public_app_url().ok(),
            logo_url: None,
            brand_color: None,
        },
        Some(&renderer::EmailTemplateOverrides {
            subject: subject_override,
            preheader: preheader_override,
            message: message_override,
        }),
    );
    Ok(json!({
        "subject": rendered.subject,
        "preheader": rendered.preheader,
        "text_body": rendered.text_body,
        "html_body": rendered.html_body,
    }))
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

pub async fn send_org_email(
    conn: &Connection,
    config: &Config,
    storage: &ObjectStorage,
    input: SendEmailInput,
) -> Result<JsonValue, AppError> {
    let limiters = email_rate_limiters(config)?;
    check_email_rate_limit(
        &limiters.org_outbound,
        &format!("email-org:{}", input.org_id),
        "Organization outbound email rate limit exceeded. Please retry shortly.",
    )?;
    let recipient = validate_email_address(&input.recipient_email)?;
    let _ = reject_header_injection(&input.subject, "Subject")?;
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
    let reply_to = if !settings.reply_to.is_empty() {
        Some(settings.reply_to.clone())
    } else {
        org_email.clone()
    };

    let fallback_render = if input.html_body.is_some() {
        None
    } else {
        Some(renderer::render_email(
            renderer::EmailTemplateId::GenericDocument,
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
}
