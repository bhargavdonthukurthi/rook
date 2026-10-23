use dotenvy::dotenv;
use std::env;

#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub database_token: String,
    pub port: u16,
    pub rust_log: String,
    pub jwt_secret: String, // Needed for porting JWT verification
}

impl Config {
    pub fn from_env() -> Self {
        // Load .env file if it exists, ignore errors if it doesn't
        let _ = dotenv();

        let database_url = env::var("TURSO_DATABASE_URL").expect("TURSO_DATABASE_URL must be set");
        let database_token = env::var("TURSO_AUTH_TOKEN").expect("TURSO_AUTH_TOKEN must be set");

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
            port,
            rust_log,
            jwt_secret,
        }
    }
}
