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
        env::var("PUBLIC_APP_URL")
            .ok()
            .map(|v| v.trim().trim_end_matches('/').to_string())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "http://localhost:3000".to_string())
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

    /// Shared secret the email provider presents on delivery webhooks
    /// (`x-webhook-token` header or `?token=` query parameter).
    pub fn email_webhook_secret(&self) -> Option<String> {
        env::var("EMAIL_WEBHOOK_SECRET")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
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
        if self.auth_cookie_samesite() == CookieSameSite::None && !self.auth_cookie_secure() {
            return Err("AUTH_COOKIE_SAMESITE=none requires AUTH_COOKIE_SECURE=true".to_string());
        }
        if self.is_dev_or_test_env() {
            return Ok(());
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
        Ok(())
    }

    pub fn from_env() -> Self {
        // Load .env file if it exists, ignore errors if it doesn't
        let _ = dotenv();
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
