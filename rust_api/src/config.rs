use dotenvy::dotenv;
use std::env;

#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub database_token: String,
    pub local_db_path: Option<String>,
    pub port: u16,
    pub rust_log: String,
    pub jwt_secret: String, // Needed for porting JWT verification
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

        let jwt_secret =
            env::var("JWT_SECRET").unwrap_or_else(|_| "development_secret".to_string());

        Self {
            database_url,
            database_token,
            local_db_path,
            port,
            rust_log,
            jwt_secret,
        }
    }
}
