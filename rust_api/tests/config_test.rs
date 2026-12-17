use rust_api::config::Config;
use std::env;
use std::sync::Mutex;

static ENV_MUTEX: Mutex<()> = Mutex::new(());

struct EnvGuard {
    _mutex_guard: std::sync::MutexGuard<'static, ()>,
}

impl EnvGuard {
    fn new() -> Self {
        let guard = ENV_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        unsafe {
            env::remove_var("TURSO_URL");
            env::remove_var("TURSO_DATABASE_URL");
            env::remove_var("TURSO_AUTH_TOKEN");
            env::remove_var("LOCAL_DB_PATH");
            env::remove_var("JWT_ISSUER");
            env::remove_var("JWT_AUDIENCE");
            env::remove_var("ENVIRONMENT");
            env::remove_var("APP_ENV");
            env::remove_var("ROOK_ENV");
            env::remove_var("FIREBASE_PROJECT_ID");
            env::remove_var("CORS_ORIGINS");
            env::remove_var("ALLOWED_ORIGINS");
            env::set_var("ENVIRONMENT", "test");
            env::set_var("JWT_SECRET", "config_test_secret_at_least_32_bytes");
        }
        Self {
            _mutex_guard: guard,
        }
    }
}

impl Drop for EnvGuard {
    fn drop(&mut self) {
        unsafe {
            env::remove_var("TURSO_URL");
            env::remove_var("TURSO_DATABASE_URL");
            env::remove_var("TURSO_AUTH_TOKEN");
            env::remove_var("LOCAL_DB_PATH");
            env::remove_var("JWT_SECRET");
            env::remove_var("JWT_ISSUER");
            env::remove_var("JWT_AUDIENCE");
            env::remove_var("ENVIRONMENT");
            env::remove_var("APP_ENV");
            env::remove_var("ROOK_ENV");
            env::remove_var("FIREBASE_PROJECT_ID");
            env::remove_var("CORS_ORIGINS");
            env::remove_var("ALLOWED_ORIGINS");
        }
    }
}

#[test]
fn test_config_turso_url_preferred_over_database_url() {
    let _guard = EnvGuard::new();

    unsafe {
        env::set_var("TURSO_URL", "libsql://primary.turso.io");
        env::set_var("TURSO_DATABASE_URL", "libsql://fallback.turso.io");
        env::set_var("TURSO_AUTH_TOKEN", "token123");
        env::set_var("LOCAL_DB_PATH", "/tmp/test_rook_replica.db");
    }

    let cfg = Config::from_env_vars();
    assert_eq!(cfg.database_url, "libsql://primary.turso.io");
    assert_eq!(cfg.database_token, "token123");
    assert_eq!(
        cfg.local_db_path,
        Some("/tmp/test_rook_replica.db".to_string())
    );
}

#[test]
fn test_config_fallback_when_turso_url_unset() {
    let _guard = EnvGuard::new();

    unsafe {
        env::set_var("TURSO_DATABASE_URL", "libsql://fallback-only.turso.io");
    }

    let cfg = Config::from_env_vars();
    assert_eq!(cfg.database_url, "libsql://fallback-only.turso.io");
    assert_eq!(cfg.database_token, "");
    assert_eq!(cfg.local_db_path, None);
}

#[test]
fn test_config_fallback_when_turso_url_empty_or_whitespace() {
    let _guard = EnvGuard::new();

    unsafe {
        env::set_var("TURSO_URL", "   ");
        env::set_var(
            "TURSO_DATABASE_URL",
            "libsql://fallback-from-blank.turso.io",
        );
    }

    let cfg = Config::from_env_vars();
    assert_eq!(cfg.database_url, "libsql://fallback-from-blank.turso.io");

    unsafe {
        env::set_var("TURSO_URL", "");
    }
    let cfg2 = Config::from_env_vars();
    assert_eq!(cfg2.database_url, "libsql://fallback-from-blank.turso.io");
}

#[test]
#[should_panic(expected = "TURSO_URL or TURSO_DATABASE_URL must be set")]
fn test_config_panics_when_both_urls_missing() {
    let _guard = EnvGuard::new();
    let _ = Config::from_env_vars();
}

#[test]
#[should_panic(expected = "TURSO_URL or TURSO_DATABASE_URL must be set")]
fn test_config_panics_when_both_urls_empty_strings() {
    let _guard = EnvGuard::new();
    unsafe {
        env::set_var("TURSO_URL", "   ");
        env::set_var("TURSO_DATABASE_URL", "");
    }
    let _ = Config::from_env_vars();
}

#[test]
fn test_config_empty_local_db_path_treated_as_none() {
    let _guard = EnvGuard::new();

    unsafe {
        env::set_var("TURSO_URL", "libsql://my-db.turso.io");
        env::set_var("LOCAL_DB_PATH", "   ");
    }

    let cfg = Config::from_env_vars();
    assert_eq!(cfg.local_db_path, None);
}

#[test]
fn test_config_local_db_path_whitespace_trimmed() {
    let _guard = EnvGuard::new();

    unsafe {
        env::set_var("TURSO_URL", "libsql://my-db.turso.io");
        env::set_var("LOCAL_DB_PATH", "  /tmp/trimmed_replica.db  ");
    }

    let cfg = Config::from_env_vars();
    assert_eq!(
        cfg.local_db_path,
        Some("/tmp/trimmed_replica.db".to_string())
    );
}

#[test]
#[should_panic(expected = "JWT_SECRET must be set")]
fn test_config_panics_when_jwt_secret_missing() {
    let _guard = EnvGuard::new();
    unsafe {
        env::set_var("TURSO_URL", "libsql://my-db.turso.io");
        env::remove_var("JWT_SECRET");
    }
    let _ = Config::from_env_vars();
}

#[test]
#[should_panic(expected = "JWT_SECRET must be at least 32 bytes")]
fn test_config_panics_when_jwt_secret_empty() {
    let _guard = EnvGuard::new();
    unsafe {
        env::set_var("TURSO_URL", "libsql://my-db.turso.io");
        env::set_var("JWT_SECRET", "");
    }
    let _ = Config::from_env_vars();
}

#[test]
#[should_panic(expected = "JWT_SECRET must be at least 32 bytes")]
fn test_config_panics_when_jwt_secret_too_short() {
    let _guard = EnvGuard::new();
    unsafe {
        env::set_var("TURSO_URL", "libsql://my-db.turso.io");
        env::set_var("JWT_SECRET", "only-31-bytes-1234567890123456");
    }
    let _ = Config::from_env_vars();
}

#[test]
fn test_config_jwt_defaults_and_exact_32_byte_secret() {
    let _guard = EnvGuard::new();
    unsafe {
        env::set_var("TURSO_URL", "libsql://my-db.turso.io");
        env::set_var("JWT_SECRET", "12345678901234567890123456789012");
    }
    let cfg = Config::from_env_vars();
    assert_eq!(cfg.jwt_secret.len(), 32);
    assert_eq!(cfg.jwt_issuer, "solohq-api");
    assert_eq!(cfg.jwt_audience, "solohq-web");
}

#[test]
fn test_config_jwt_issuer_and_audience_overrides() {
    let _guard = EnvGuard::new();
    unsafe {
        env::set_var("TURSO_URL", "libsql://my-db.turso.io");
        env::set_var("JWT_ISSUER", "rook-test-issuer");
        env::set_var("JWT_AUDIENCE", "rook-test-audience");
    }
    let cfg = Config::from_env_vars();
    assert_eq!(cfg.jwt_issuer, "rook-test-issuer");
    assert_eq!(cfg.jwt_audience, "rook-test-audience");
}

#[test]
fn test_validate_api_startup_requires_firebase_project_in_production() {
    let _guard = EnvGuard::new();

    unsafe {
        env::set_var("ENVIRONMENT", "production");
        env::set_var("TURSO_URL", "libsql://my-db.turso.io");
        env::set_var("JWT_SECRET", "super-strong-production-secret-32chars");
    }
    let cfg_no_firebase = Config::from_env_vars();
    assert!(cfg_no_firebase.validate_api_startup().is_err());

    unsafe {
        env::set_var("FIREBASE_PROJECT_ID", "rook-prod");
    }
    let cfg_no_pii = Config::from_env_vars();
    assert!(cfg_no_pii.validate_api_startup().is_err());

    let fernet_key = fernet::Fernet::generate_key();
    unsafe {
        env::set_var("PII_ENCRYPTION_KEY", fernet_key);
    }
    let cfg_with_firebase = Config::from_env_vars();
    assert!(cfg_with_firebase.validate_api_startup().is_ok());

    // Malformed numeric / boolean / key format configuration must fail instead of being ignored
    unsafe {
        env::set_var("BACKUP_ENCRYPTION_KEY", "not-a-fernet-key");
    }
    assert!(Config::from_env_vars().validate_api_startup().is_err());

    unsafe {
        env::remove_var("BACKUP_ENCRYPTION_KEY");
        env::set_var("AUDIT_SIGNING_KEY", "too-short");
    }
    assert!(Config::from_env_vars().validate_api_startup().is_err());

    unsafe {
        env::remove_var("AUDIT_SIGNING_KEY");
        env::set_var("AUTH_RATE_LIMIT_PER_MIN", "abc");
    }
    assert!(Config::from_env_vars().validate_api_startup().is_err());

    unsafe {
        env::remove_var("AUTH_RATE_LIMIT_PER_MIN");
        env::set_var("LEGACY_JWT_ALLOW_NO_SID", "maybe");
    }
    assert!(Config::from_env_vars().validate_api_startup().is_err());

    // Trusted proxy CIDR & ingress secret validation outside dev/test
    unsafe {
        env::remove_var("LEGACY_JWT_ALLOW_NO_SID");
        env::set_var("TRUSTED_PROXY_CIDRS", "not-a-cidr");
    }
    assert!(Config::from_env_vars().validate_api_startup().is_err());

    unsafe {
        env::set_var("TRUSTED_PROXY_CIDRS", "172.16.0.0/12");
    }
    assert!(Config::from_env_vars().validate_api_startup().is_err());

    unsafe {
        env::set_var("TRUSTED_PROXY_CIDRS", "0.0.0.0/0");
    }
    assert!(Config::from_env_vars().validate_api_startup().is_err());

    unsafe {
        env::remove_var("TRUSTED_PROXY_CIDRS");
        env::set_var("TRUST_CF_CONNECTING_IP", "true");
    }
    assert!(Config::from_env_vars().validate_api_startup().is_err());

    unsafe {
        env::set_var("TRUSTED_PROXY_CIDRS", "172.30.240.1/32");
        env::set_var("INGRESS_PROXY_SECRET", "short");
    }
    assert!(Config::from_env_vars().validate_api_startup().is_err());

    unsafe {
        env::set_var("INGRESS_PROXY_SECRET", "strong-origin-proxy-secret-32chars");
    }
    assert!(Config::from_env_vars().validate_api_startup().is_ok());
}
