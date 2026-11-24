use dotenvy::dotenv;
use std::env;

#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub database_token: String,
    pub port: u16,
    pub rust_log: String,
    pub jwt_secret: String, // Needed for porting JWT verification
    // Python `Settings.module_enforcement`: "log" (default) only logs a request to a disabled module, "enforce" answers 403.
    pub module_enforcement: String,
    // Python `Settings.oci_par_url`: the object-storage pre-authenticated request URL ("" = storage not configured).
    pub oci_par_url: String,
    // Python `Settings.max_attachment_bytes`.
    pub max_attachment_bytes: usize,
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

        let module_enforcement =
            env::var("MODULE_ENFORCEMENT").unwrap_or_else(|_| "log".to_string());

        let oci_par_url = env::var("OCI_PAR_URL").unwrap_or_default();

        let max_attachment_bytes = env::var("MAX_ATTACHMENT_BYTES")
            .ok()
            .and_then(|value| value.trim().parse::<usize>().ok())
            .unwrap_or(5 * 1024 * 1024);

        Self {
            database_url,
            database_token,
            port,
            rust_log,
            jwt_secret,
            module_enforcement,
            oci_par_url,
            max_attachment_bytes,
        }
    }

    /// Python `ObjectStorage.configured`: the PAR base URL is an http(s) URL.
    pub fn storage_configured(&self) -> bool {
        let base = self.oci_par_url.trim_end_matches('/');
        !base.is_empty() && (base.starts_with("http://") || base.starts_with("https://"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config_with_par(url: &str) -> Config {
        Config {
            database_url: String::new(),
            database_token: String::new(),
            port: 8081,
            rust_log: String::new(),
            jwt_secret: "s".to_string(),
            module_enforcement: "log".to_string(),
            oci_par_url: url.to_string(),
            max_attachment_bytes: 5 * 1024 * 1024,
        }
    }

    #[test]
    fn storage_is_configured_only_for_http_urls() {
        assert!(!config_with_par("").storage_configured());
        assert!(!config_with_par("/").storage_configured());
        assert!(!config_with_par("ftp://bucket").storage_configured());
        assert!(config_with_par("https://objectstorage.example/p/abc/").storage_configured());
        assert!(config_with_par("http://localhost:9000/par").storage_configured());
    }
}
