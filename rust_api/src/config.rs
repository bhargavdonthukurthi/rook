use dotenvy::dotenv;
use std::env;
use std::net::{IpAddr, Ipv4Addr};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CookieSameSite {
    Lax,
    Strict,
    None,
}

impl CookieSameSite {
    pub fn as_str(self) -> &'static str {
        match self {
            CookieSameSite::Lax => "Lax",
            CookieSameSite::Strict => "Strict",
            CookieSameSite::None => "None",
        }
    }
}

#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub database_token: String,
    pub local_db_path: Option<String>,
    pub port: u16,
    pub rust_log: String,
    pub jwt_secret: String,
    pub jwt_issuer: String,
    pub jwt_audience: String,
    pub oci_par_url: Option<String>,
    pub backup_encryption_key: Option<String>,
}

impl Config {
    pub fn access_token_minutes(&self) -> i64 {
        env::var("ACCESS_TOKEN_MINUTES")
            .ok()
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(15)
    }

    pub fn refresh_token_days(&self) -> i64 {
        env::var("REFRESH_TOKEN_DAYS")
            .ok()
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(30)
    }

    pub fn auth_cookie_secure(&self) -> bool {
        match env::var("AUTH_COOKIE_SECURE") {
            Ok(v) => match v.trim().to_ascii_lowercase().as_str() {
                "1" | "true" | "yes" => true,
                "0" | "false" | "no" => false,
                _ => !self.is_dev_or_test_env(),
            },
            Err(_) => !self.is_dev_or_test_env(),
        }
    }

    pub fn auth_cookie_samesite(&self) -> CookieSameSite {
        match env::var("AUTH_COOKIE_SAMESITE")
            .ok()
            .map(|v| v.trim().to_ascii_lowercase())
            .as_deref()
        {
            Some("strict") => CookieSameSite::Strict,
            Some("none") => CookieSameSite::None,
            _ => CookieSameSite::Lax,
        }
    }

    pub fn auth_cookie_name(&self) -> &'static str {
        if self.auth_cookie_secure() {
            "__Secure-solohq_refresh"
        } else {
            "solohq_refresh"
        }
    }

    pub fn worker_poll_seconds(&self) -> u64 {
        env::var("WORKER_POLL_SECONDS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(300)
    }

    pub fn worker_lease_seconds(&self) -> i64 {
        env::var("WORKER_LEASE_SECONDS")
            .ok()
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(900)
    }

    pub fn backup_interval_hours(&self) -> i64 {
        env::var("BACKUP_INTERVAL_HOURS")
            .ok()
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(24)
    }

    pub fn backup_retention_days(&self) -> i64 {
        env::var("BACKUP_RETENTION_DAYS")
            .ok()
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(30)
    }

    pub fn bind_host(&self) -> IpAddr {
        env::var("HOST")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .map(|v| {
                v.parse::<IpAddr>()
                    .expect("HOST must be a valid IPv4 or IPv6 address")
            })
            .unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST))
    }

    fn environment_from_env() -> String {
        env::var("ENVIRONMENT")
            .ok()
            .or_else(|| env::var("APP_ENV").ok())
            .or_else(|| env::var("ROOK_ENV").ok())
            .map(|v| v.trim().to_ascii_lowercase())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "production".to_string())
    }

    pub fn is_dev_or_test_env(&self) -> bool {
        Self::is_local_env(&Self::environment_from_env())
    }

    fn is_local_env(env_name: &str) -> bool {
        matches!(env_name, "development" | "dev" | "local" | "test")
    }

    pub fn firebase_project_id(&self) -> Option<String> {
        env::var("FIREBASE_PROJECT_ID")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    }

    pub fn firebase_jwks_url(&self) -> String {
        env::var("FIREBASE_JWKS_URL")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| {
                "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"
                    .to_string()
            })
    }

    pub fn gemini_api_key(&self) -> Option<String> {
        env::var("GEMINI_API_KEY")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    }

    pub fn gemini_model(&self) -> String {
        env::var("GEMINI_MODEL")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "gemini-2.5-flash".to_string())
    }

    pub fn public_app_url(&self) -> String {
        if let Some(explicit) = env::var("PUBLIC_APP_URL")
            .ok()
            .map(|v| v.trim().trim_end_matches('/').to_string())
            .filter(|v| !v.is_empty())
        {
            return explicit;
        }
        if !self.is_dev_or_test_env()
            && let Some(origin) = self
                .cors_origins()
                .into_iter()
                .find(|o| o.starts_with("https://") && !o.contains("localhost"))
        {
            return origin.trim_end_matches('/').to_string();
        }
        "http://localhost:3000".to_string()
    }

    pub fn validated_public_app_url(&self) -> Result<String, String> {
        let raw = self.public_app_url();
        let trimmed = raw.trim().trim_end_matches('/');
        if trimmed.is_empty() {
            return Err("PUBLIC_APP_URL is not configured".to_string());
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower.contains("://localhost")
            || lower.contains("://127.0.0.1")
            || lower.contains("://0.0.0.0")
            || lower.contains(".localhost")
        {
            if self.is_dev_or_test_env() {
                return Ok(trimmed.to_string());
            }
            return Err(
                "PUBLIC_APP_URL must not use localhost or loopback in production".to_string(),
            );
        }
        if !lower.starts_with("https://") && !self.is_dev_or_test_env() {
            return Err("PUBLIC_APP_URL must use HTTPS in production".to_string());
        }
        if !lower.starts_with("http://") && !lower.starts_with("https://") {
            return Err("PUBLIC_APP_URL must be an absolute HTTP(S) URL".to_string());
        }
        Ok(trimmed.to_string())
    }

    pub fn resend_api_key(&self) -> Option<String> {
        env::var("RESEND_API_KEY")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    }

    pub fn postmark_server_token(&self) -> Option<String> {
        env::var("POSTMARK_SERVER_TOKEN")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    }

    pub fn email_from_address(&self) -> Option<String> {
        env::var("EMAIL_FROM_ADDRESS")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    }

    pub fn stripe_secret_key(&self) -> Option<String> {
        env::var("STRIPE_SECRET_KEY")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    }

    pub fn stripe_webhook_secret(&self) -> Option<String> {
        env::var("STRIPE_WEBHOOK_SECRET")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    }

    pub fn turnstile_secret_key(&self) -> Option<String> {
        env::var("TURNSTILE_SECRET_KEY")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    }

    /// Shared secret the email provider presents on delivery webhooks
    /// (`x-webhook-token` header or `?token=` query parameter).
    pub fn email_webhook_secret(&self) -> Option<String> {
        env::var("EMAIL_WEBHOOK_SECRET")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    }

    pub fn resend_api_base_url(&self) -> String {
        env::var("RESEND_API_BASE_URL")
            .ok()
            .map(|v| v.trim().trim_end_matches('/').to_string())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "https://api.resend.com".to_string())
    }

    pub fn postmark_api_base_url(&self) -> String {
        env::var("POSTMARK_API_BASE_URL")
            .ok()
            .map(|v| v.trim().trim_end_matches('/').to_string())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "https://api.postmarkapp.com".to_string())
    }

    pub fn parse_email_rate_limit(
        var_name: &str,
        default: u32,
        max_reasonable: u32,
    ) -> Result<u32, String> {
        match env::var(var_name) {
            Ok(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Ok(default);
                }
                let parsed: i64 = trimmed.parse().map_err(|_| {
                    format!("{var_name} must be a positive integer between 1 and {max_reasonable}")
                })?;
                if parsed <= 0 || parsed > i64::from(max_reasonable) {
                    return Err(format!(
                        "{var_name} must be between 1 and {max_reasonable} (got {parsed})"
                    ));
                }
                Ok(parsed as u32)
            }
            Err(_) => Ok(default),
        }
    }

    pub fn email_org_rate_limit_per_min(&self) -> Result<u32, String> {
        Self::parse_email_rate_limit("EMAIL_ORG_RATE_LIMIT_PER_MIN", 10, 10_000)
    }

    pub fn email_test_rate_limit_per_min(&self) -> Result<u32, String> {
        Self::parse_email_rate_limit("EMAIL_TEST_RATE_LIMIT_PER_MIN", 3, 1_000)
    }

    pub fn email_platform_rate_limit_per_min(&self) -> Result<u32, String> {
        Self::parse_email_rate_limit("EMAIL_PLATFORM_RATE_LIMIT_PER_MIN", 30, 10_000)
    }

    pub fn trust_cf_connecting_ip(&self) -> bool {
        !matches!(
            env::var("TRUST_CF_CONNECTING_IP")
                .unwrap_or_default()
                .trim()
                .to_ascii_lowercase()
                .as_str(),
            "false" | "0" | "no"
        )
    }

    pub fn gemini_api_base_url(&self) -> String {
        env::var("GEMINI_API_BASE_URL")
            .ok()
            .map(|v| v.trim().trim_end_matches('/').to_string())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "https://generativelanguage.googleapis.com/v1beta".to_string())
    }

    pub fn cors_origins(&self) -> Vec<String> {
        env::var("CORS_ORIGINS")
            .ok()
            .or_else(|| env::var("ALLOWED_ORIGINS").ok())
            .unwrap_or_default()
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect()
    }

    pub fn trusted_proxy_cidrs(&self) -> Vec<String> {
        env::var("TRUSTED_PROXY_CIDRS")
            .unwrap_or_default()
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect()
    }

    pub fn ingress_proxy_secret(&self) -> Option<String> {
        env::var("INGRESS_PROXY_SECRET")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    }

    pub fn auth_rate_limit_per_min(&self) -> u32 {
        env::var("AUTH_RATE_LIMIT_PER_MIN")
            .ok()
            .and_then(|v| v.parse::<u32>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(20)
    }

    pub fn public_rate_limit_per_min(&self) -> u32 {
        env::var("PUBLIC_RATE_LIMIT_PER_MIN")
            .ok()
            .and_then(|v| v.parse::<u32>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(60)
    }

    /// Validates security-critical settings before starting the HTTP server.
    pub fn validate_api_startup(&self) -> Result<(), String> {
        for name in ["AUTH_RATE_LIMIT_PER_MIN", "PUBLIC_RATE_LIMIT_PER_MIN"] {
            if let Ok(raw) = env::var(name) {
                let trimmed = raw.trim();
                if !trimmed.is_empty() && trimmed.parse::<u32>().map(|v| v > 0) != Ok(true) {
                    return Err(format!("{name} must be a positive integer"));
                }
            }
        }
        for name in ["AUTH_COOKIE_SECURE", "LEGACY_JWT_ALLOW_NO_SID"] {
            if let Ok(raw) = env::var(name) {
                let trimmed = raw.trim().to_ascii_lowercase();
                if !trimmed.is_empty() && !matches!(trimmed.as_str(), "true" | "false" | "1" | "0")
                {
                    return Err(format!("{name} must be a boolean (true/false/1/0)"));
                }
            }
        }
        if let Some(backup_key) = self.backup_encryption_key.as_deref()
            && fernet::Fernet::new(backup_key.trim()).is_none()
        {
            return Err("BACKUP_ENCRYPTION_KEY must be a valid Fernet key".to_string());
        }
        if let Ok(audit_key) = env::var("AUDIT_SIGNING_KEY") {
            let trimmed = audit_key.trim();
            if !trimmed.is_empty() && trimmed.len() < 32 {
                return Err(
                    "AUDIT_SIGNING_KEY must be at least 32 characters when configured".to_string(),
                );
            }
        }
        if let Some(proxy_secret) = self.ingress_proxy_secret()
            && proxy_secret.len() < 16
        {
            return Err(
                "INGRESS_PROXY_SECRET must be at least 16 characters when configured".to_string(),
            );
        }
        let cidrs = self.trusted_proxy_cidrs();
        let mut parsed_cidrs = Vec::with_capacity(cidrs.len());
        for raw in &cidrs {
            let parsed = crate::client_ip::IpCidr::parse(raw)
                .ok_or_else(|| format!("Invalid CIDR in TRUSTED_PROXY_CIDRS: {raw}"))?;
            parsed_cidrs.push(parsed);
        }

        if self.auth_cookie_samesite() == CookieSameSite::None && !self.auth_cookie_secure() {
            return Err("AUTH_COOKIE_SAMESITE=none requires AUTH_COOKIE_SECURE=true".to_string());
        }
        self.email_org_rate_limit_per_min()?;
        self.email_test_rate_limit_per_min()?;
        self.email_platform_rate_limit_per_min()?;
        if self.is_dev_or_test_env() {
            return Ok(());
        }
        for cidr in &parsed_cidrs {
            let too_broad = match cidr.network() {
                IpAddr::V4(_) => cidr.prefix() < 24,
                IpAddr::V6(_) => cidr.prefix() < 64,
            };
            if too_broad {
                return Err(
                    "TRUSTED_PROXY_CIDRS must be narrowly scoped (>= /24 IPv4, >= /64 IPv6) outside development/test"
                        .to_string(),
                );
            }
        }
        if matches!(
            env::var("TRUST_CF_CONNECTING_IP")
                .unwrap_or_default()
                .trim()
                .to_ascii_lowercase()
                .as_str(),
            "true" | "1"
        ) && parsed_cidrs.is_empty()
        {
            return Err(
                "TRUST_CF_CONNECTING_IP=true requires explicit TRUSTED_PROXY_CIDRS outside development/test"
                    .to_string(),
            );
        }
        if !self.auth_cookie_secure() {
            return Err("AUTH_COOKIE_SECURE must be enabled outside development/test".to_string());
        }
        if self.cors_origins().iter().any(|o| o == "*") {
            return Err("CORS_ORIGINS=* is not permitted outside development/test".to_string());
        }
        let secret = self.jwt_secret.trim();
        if secret.is_empty()
            || secret == "development_secret"
            || secret == "development_secret_key_12345"
            || secret.len() < 16
        {
            return Err(
                "JWT_SECRET must be a strong secret (at least 16 characters, non-default) outside development/test"
                    .to_string(),
            );
        }
        if self.firebase_project_id().is_none() {
            return Err("FIREBASE_PROJECT_ID must be set outside development/test".to_string());
        }
        let pii_keys = env::var("PII_ENCRYPTION_KEY")
            .or_else(|_| env::var("ROOK_PII_KEYS"))
            .unwrap_or_default();
        let raw_entries: Vec<&str> = pii_keys
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        if raw_entries.is_empty() || raw_entries.iter().any(|k| fernet::Fernet::new(k).is_none()) {
            return Err(
                "PII_ENCRYPTION_KEY must contain only valid Fernet keys outside development/test"
                    .to_string(),
            );
        }
        Ok(())
    }

    /// Logs sanitized, secret-free startup diagnostics for optional integrations.
    pub fn log_startup_diagnostics(&self) {
        let email_provider = if self.resend_api_key().is_some() {
            "resend"
        } else if self.postmark_server_token().is_some() {
            "postmark"
        } else {
            "none"
        };
        let pii_key_count = env::var("PII_ENCRYPTION_KEY")
            .or_else(|_| env::var("ROOK_PII_KEYS"))
            .unwrap_or_default()
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .count();
        let audit_signing_configured = env::var("AUDIT_SIGNING_KEY")
            .ok()
            .is_some_and(|v| !v.trim().is_empty());
        let axiom_configured = env::var("AXIOM_TOKEN")
            .ok()
            .is_some_and(|v| !v.trim().is_empty());
        let legacy_jwt_allow_no_sid = !matches!(
            env::var("LEGACY_JWT_ALLOW_NO_SID")
                .unwrap_or_default()
                .trim()
                .to_ascii_lowercase()
                .as_str(),
            "false" | "0"
        );

        tracing::info!(
            environment = %Self::environment_from_env(),
            email_provider = %email_provider,
            email_from_configured = self.email_from_address().is_some(),
            oci_storage_configured = self.oci_par_url.is_some(),
            backup_key_configured = self.backup_encryption_key.is_some(),
            audit_signing_configured = audit_signing_configured,
            pii_key_count = pii_key_count,
            axiom_configured = axiom_configured,
            legacy_jwt_allow_no_sid = legacy_jwt_allow_no_sid,
            "startup_integration_diagnostics"
        );
    }

    pub fn from_env() -> Self {
        // Load .env file from CWD or rust_api/.env if launched from repository root.
        if dotenv().is_err() {
            let _ = dotenvy::from_filename("rust_api/.env");
        }
        Self::from_env_vars()
    }

    pub fn from_env_vars() -> Self {
        let _is_local = Self::is_local_env(&Self::environment_from_env());
        let database_url = env::var("TURSO_URL")
            .ok()
            .map(|u| u.trim().to_string())
            .filter(|u| !u.is_empty())
            .or_else(|| {
                env::var("TURSO_DATABASE_URL")
                    .ok()
                    .map(|u| u.trim().to_string())
                    .filter(|u| !u.is_empty())
            })
            .expect("TURSO_URL or TURSO_DATABASE_URL must be set");

        let database_token = env::var("TURSO_AUTH_TOKEN")
            .ok()
            .map(|t| t.trim().to_string())
            .unwrap_or_default();

        let local_db_path = env::var("LOCAL_DB_PATH")
            .ok()
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty());

        let port = env::var("PORT")
            .unwrap_or_else(|_| "8081".to_string())
            .parse::<u16>()
            .expect("PORT must be a valid u16 integer");

        let rust_log = env::var("RUST_LOG")
            .unwrap_or_else(|_| "info,rust_api=debug,tower_http=debug".to_string());

        let jwt_secret = env::var("JWT_SECRET").expect(
            "JWT_SECRET must be set to a cryptographically random value of at least 32 bytes",
        );
        if jwt_secret.len() < 32 {
            panic!("JWT_SECRET must be at least 32 bytes (256 bits)");
        }

        let jwt_issuer = env::var("JWT_ISSUER").unwrap_or_else(|_| "solohq-api".to_string());
        let jwt_audience = env::var("JWT_AUDIENCE").unwrap_or_else(|_| "solohq-web".to_string());

        let oci_par_url = env::var("OCI_PAR_URL")
            .ok()
            .map(|u| u.trim().to_string())
            .filter(|u| !u.is_empty())
            .or_else(|| {
                env::var("ROOK_OCI_PAR_URL")
                    .ok()
                    .map(|u| u.trim().to_string())
                    .filter(|u| !u.is_empty())
            });

        let backup_encryption_key = env::var("BACKUP_ENCRYPTION_KEY")
            .ok()
            .map(|k| k.trim().to_string())
            .filter(|k| !k.is_empty());

        Self {
            database_url,
            database_token,
            local_db_path,
            port,
            rust_log,
            jwt_secret,
            jwt_issuer,
            jwt_audience,
            oci_par_url,
            backup_encryption_key,
        }
    }
}
