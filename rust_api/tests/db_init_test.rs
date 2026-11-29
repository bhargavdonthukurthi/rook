use rust_api::config::Config;
use rust_api::db::init_db;
use std::fs;
use std::path::PathBuf;

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn new(path: impl Into<PathBuf>) -> Self {
        let path = path.into();
        if path.exists() {
            let _ = fs::remove_dir_all(&path);
        }
        Self { path }
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        if self.path.exists() {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

#[tokio::test]
async fn test_init_db_creates_parent_directory_for_replica() {
    let test_dir = PathBuf::from("/tmp/rook_test_db_dir/nested");
    let _guard = TempDirGuard::new(&test_dir);
    let test_db_path = test_dir
        .join("test_replica.db")
        .to_string_lossy()
        .to_string();

    let config = Config {
        database_url: "http://127.0.0.1:1".to_string(),
        database_token: "test_token".to_string(),
        local_db_path: Some(test_db_path),
        port: 8081,
        rust_log: "info".to_string(),
        jwt_secret: "test_secret_at_least_32_bytes_long".to_string(),
        jwt_issuer: "solohq-api".to_string(),
        jwt_audience: "solohq-web".to_string(),
        oci_par_url: None,
        backup_encryption_key: None,
    };

    // Attempting init_db will create the parent directory even if sync/connection to remote fails
    let result = init_db(&config).await;

    // Parent directory should have been created
    assert!(
        test_dir.exists(),
        "Parent directory should have been created"
    );
    // Result should be Err because unreachable remote fails initial boot sync
    assert!(
        result.is_err(),
        "Expected connection/sync error with dummy remote URL"
    );
}

#[tokio::test]
async fn test_init_db_remote_mode_when_local_path_none() {
    let config = Config {
        database_url: "http://127.0.0.1:9".to_string(), // dummy port
        database_token: "test_token".to_string(),
        local_db_path: None,
        port: 8081,
        rust_log: "info".to_string(),
        jwt_secret: "test_secret_at_least_32_bytes_long".to_string(),
        jwt_issuer: "solohq-api".to_string(),
        jwt_audience: "solohq-web".to_string(),
        oci_par_url: None,
        backup_encryption_key: None,
    };

    // In remote mode without local path, build() succeeds because new_remote doesn't immediately ping during build
    let conn = init_db(&config).await;
    assert!(
        conn.is_ok(),
        "Direct remote builder should initialize successfully"
    );
}

#[tokio::test]
async fn test_init_db_local_path_without_parent_does_not_panic() {
    // When local_path has no parent dir (e.g. filename in current dir)
    let config = Config {
        database_url: "http://127.0.0.1:1".to_string(),
        database_token: "test_token".to_string(),
        local_db_path: Some("temp_test_no_parent_replica.db".to_string()),
        port: 8081,
        rust_log: "info".to_string(),
        jwt_secret: "test_secret_at_least_32_bytes_long".to_string(),
        jwt_issuer: "solohq-api".to_string(),
        jwt_audience: "solohq-web".to_string(),
        oci_par_url: None,
        backup_encryption_key: None,
    };

    let result = init_db(&config).await;
    // Should fail cleanly on sync rather than panicking on directory creation
    assert!(result.is_err());

    // Clean up if SQLite created the file before failing sync
    let _ = fs::remove_file("temp_test_no_parent_replica.db");
    let _ = fs::remove_file("temp_test_no_parent_replica.db-wal");
    let _ = fs::remove_file("temp_test_no_parent_replica.db-shm");
}
