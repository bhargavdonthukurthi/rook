use dotenvy::dotenv;
use std::env;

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

    pub fn from_env() -> Self {
        // Load .env file if it exists, ignore errors if it doesn't
        let _ = dotenv();
        Self::from_env_vars()
    }

    pub fn from_env_vars() -> Self {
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
