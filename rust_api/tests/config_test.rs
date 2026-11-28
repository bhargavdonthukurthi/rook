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
            env::remove_var("JWT_SECRET");
            env::remove_var("ENVIRONMENT");
            env::remove_var("APP_ENV");
            env::remove_var("ROOK_ENV");
            env::remove_var("FIREBASE_PROJECT_ID");
            env::remove_var("CORS_ORIGINS");
            env::remove_var("ALLOWED_ORIGINS");
            env::set_var("ENVIRONMENT", "test");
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
#[should_panic(expected = "JWT_SECRET must be set outside development/test environments")]
fn test_config_requires_jwt_secret_in_production() {
    let _guard = EnvGuard::new();

    unsafe {
        env::set_var("ENVIRONMENT", "production");
        env::set_var("TURSO_URL", "libsql://my-db.turso.io");
    }

    let _ = Config::from_env_vars();
}

#[test]
fn test_validate_api_startup_rejects_weak_secret_and_missing_firebase_project() {
    let _guard = EnvGuard::new();

    unsafe {
        env::set_var("ENVIRONMENT", "production");
        env::set_var("TURSO_URL", "libsql://my-db.turso.io");
        env::set_var("JWT_SECRET", "development_secret");
    }

    let cfg = Config::from_env_vars();
    assert!(cfg.validate_api_startup().is_err());

    unsafe {
        env::set_var("JWT_SECRET", "super-strong-production-secret-32chars");
    }
    let cfg_no_firebase = Config::from_env_vars();
    assert!(cfg_no_firebase.validate_api_startup().is_err());

    unsafe {
        env::set_var("FIREBASE_PROJECT_ID", "rook-prod");
    }
    assert!(cfg_no_firebase.validate_api_startup().is_ok());
}
