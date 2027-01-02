use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use jsonwebtoken::{EncodingKey, Header, encode};
use libsql::Builder;
use rust_api::{
    auth::Claims,
    backup::{
        FORMAT, backup_due, dump_database, prune_backups, restore_legacy_backup,
        restore_stream_backup, run_backup, seal, unseal, write_stream_backup,
    },
    config::Config,
    migrations::migrate,
    routes::create_router,
    state::AppState,
    storage::{ObjectStorage, delete_replaced_object, object_key},
};
use serde_json::{Value, json};
use std::io::Write;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

fn create_token(user_id: &str) -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as usize;

    let claims = Claims {
        sub: user_id.to_string(),
        r#type: "access".to_string(),
        iss: "solohq-api".to_string(),
        aud: "solohq-web".to_string(),
        jti: uuid::Uuid::new_v4().to_string(),
        token_version: 1,
        iat: now,
        exp: now + 3600,
        sid: None,
    };

    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret("test_jwt_secret_at_least_32_bytes_long".as_bytes()).unwrap(),
    )
    .unwrap()
}

async fn read_response(
    resp: axum::response::Response,
) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
    let status = resp.status();
    let headers = resp.headers().clone();
    let body = resp
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes()
        .to_vec();
    (status, headers, body)
}

async fn read_json(resp: axum::response::Response) -> (StatusCode, Value) {
    let (status, _headers, body) = read_response(resp).await;
    let json: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    (status, json)
}

async fn setup_storage_test_db(oci_url: Option<String>) -> (AppState, i64, i64, String) {
    let db_path = std::env::temp_dir().join(format!("test_storage_{}.db", uuid::Uuid::new_v4()));
    let db = Builder::new_local(db_path.to_str().unwrap())
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();

    // Run all schema migrations
    migrate(&conn).await.unwrap();

    // Create user
    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin) VALUES (1, 'storage_user', 'user@example.com', 'Storage User', 'hash', 0)",
        (),
    )
    .await
    .unwrap();

    // Create organization
    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency, status) VALUES (1, 'storage-org', 'Storage Org', 'USD', 'active')",
        (),
    )
    .await
    .unwrap();

    // Enable modules
    for m in &["letters", "invoices", "quotes"] {
        conn.execute(
            "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (1, ?, 1)",
            [libsql::Value::Text(m.to_string())],
        )
        .await
        .unwrap();
    }

    // Add user as admin member
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 1, 'admin')",
        (),
    )
    .await
    .unwrap();

    let config = Config {
        database_url: "libsql://default.turso.io".to_string(),
        database_token: "test_token".to_string(),
        local_db_path: None,
        port: 8081,
        rust_log: "info".to_string(),
        jwt_secret: "test_jwt_secret_at_least_32_bytes_long".to_string(),
        jwt_issuer: "solohq-api".to_string(),
        jwt_audience: "solohq-web".to_string(),
        oci_par_url: oci_url.clone(),
        backup_encryption_key: None,
    };

    let state = AppState::new(
        Arc::new(db),
        Arc::new(config),
        Arc::new(ObjectStorage::new(oci_url)),
    );

    let token = create_token("1");
    (state, 1, 1, token)
}

fn build_multipart_file(
    field_name: &str,
    file_name: &str,
    content_type: &str,
    data: &[u8],
) -> (String, Vec<u8>) {
    let boundary = "---------------------------boundary123456789";
    let mut body = Vec::new();

    let header = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"{field_name}\"; filename=\"{file_name}\"\r\nContent-Type: {content_type}\r\n\r\n"
    );
    body.extend_from_slice(header.as_bytes());
    body.extend_from_slice(data);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    (format!("multipart/form-data; boundary={boundary}"), body)
}

fn build_multipart_metadata_and_file(
    metadata_json: &str,
    field_name: &str,
    file_name: &str,
    content_type: &str,
    data: &[u8],
) -> (String, Vec<u8>) {
    let boundary = "---------------------------boundary123456789";
    let mut body = Vec::new();

    // metadata field
    let meta_header = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"metadata\"\r\nContent-Type: application/json\r\n\r\n{metadata_json}\r\n"
    );
    body.extend_from_slice(meta_header.as_bytes());

    // file field
    let file_header = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"{field_name}\"; filename=\"{file_name}\"\r\nContent-Type: {content_type}\r\n\r\n"
    );
    body.extend_from_slice(file_header.as_bytes());
    body.extend_from_slice(data);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    (format!("multipart/form-data; boundary={boundary}"), body)
}

fn build_document_pdf(reference: &str) -> (String, Vec<u8>) {
    let boundary = "---------------------------boundary123456789";
    let body = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"reference\"\r\n\r\n{reference}\r\n\
         --{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"invoice.pdf\"\r\n\
         Content-Type: application/pdf\r\n\r\n%PDF-1.4 sample content\r\n--{boundary}--\r\n"
    );
    (
        format!("multipart/form-data; boundary={boundary}"),
        body.into_bytes(),
    )
}

// ---------------------------------------------------------------------------
// 1. Unit Tests: Object Storage Key Generation & URL Parsing
// ---------------------------------------------------------------------------

#[test]
fn test_object_key_generation_and_sanitization() {
    let key = object_key(42, "branding", "logo", "png");
    assert!(key.starts_with("42/branding/logo_"));
    assert!(key.ends_with(".png"));
    assert!(!key.contains(' '));

    let key_traversal = object_key(10, "documents", "invoice_123", "pdf");
    assert!(key_traversal.starts_with("10/documents/invoice_123_"));
    assert!(key_traversal.ends_with(".pdf"));
    assert!(!key_traversal.contains(".."));
}

#[test]
fn test_storage_url_and_key_parsing() {
    let par_base =
        "https://objectstorage.us-ashburn-1.oraclecloud.com/p/token123/n/namespace/b/bucket/o";
    let storage = ObjectStorage::new(Some(par_base.to_string()));
    assert!(storage.configured());

    let url = storage.url_for("org_1/branding/logo.png");
    assert_eq!(
        url,
        "https://objectstorage.us-ashburn-1.oraclecloud.com/p/token123/n/namespace/b/bucket/o/org_1/branding/logo.png"
    );

    let parsed_key = storage.key_from_url(&url);
    assert_eq!(parsed_key, Some("org_1/branding/logo.png".to_string()));

    // Foreign URL
    assert_eq!(
        storage.key_from_url("https://external.s3.amazonaws.com/org_1/branding/logo.png"),
        None
    );

    // Unconfigured storage
    let unconfigured = ObjectStorage::new(None);
    assert!(!unconfigured.configured());
    assert_eq!(unconfigured.url_for("org_1/logo.png"), "org_1/logo.png");
    assert_eq!(unconfigured.key_from_url(&url), None);
}

#[tokio::test]
async fn test_delete_replaced_object_skips_unconfigured() {
    let storage = ObjectStorage::new(None);
    // Should not panic or error when unconfigured
    delete_replaced_object(&storage, Some("org_1/branding/logo.png"), None).await;
}

// ---------------------------------------------------------------------------
// 2. Unit Tests: Backup Engine (dump, seal, unseal, backup_due, prune)
// ---------------------------------------------------------------------------

#[test]
fn test_seal_unseal_roundtrip() {
    // 32-byte url-safe base64 key
    let key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    let payload = json!({
        "format": FORMAT,
        "version": 1,
        "tables": {
            "orgs": [{"id": 1, "name": "Test Org"}]
        }
    });

    let sealed = seal(&payload, key).expect("seal should succeed");
    assert!(!sealed.is_empty());

    let unsealed = unseal(&sealed, key).expect("unseal should succeed");
    assert_eq!(unsealed["format"], FORMAT);
    assert_eq!(unsealed["tables"]["orgs"][0]["name"], "Test Org");

    // Invalid format header / payload
    let corrupted = b"wrong-header-format-extra-data-padding";
    assert!(unseal(corrupted, key).is_err());

    // Wrong key
    let wrong_key = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=";
    assert!(unseal(&sealed, wrong_key).is_err());
}

#[tokio::test]
async fn test_dump_database() {
    let (state, _, _, _) = setup_storage_test_db(None).await;
    let now = chrono::Utc::now();
    let dump = dump_database(&state.conn().unwrap(), now)
        .await
        .expect("dump should succeed");

    assert_eq!(dump["format"], FORMAT);
    assert!(dump["schema_version"].as_i64().unwrap() >= 1);
    assert!(!dump["tables"]["orgs"].as_array().unwrap().is_empty());
    assert!(!dump["tables"]["users"].as_array().unwrap().is_empty());
    assert!(dump["row_counts"]["orgs"].as_i64().unwrap() >= 1);
}

#[tokio::test]
async fn streaming_backup_restores_raw_data_and_rejects_truncation() {
    let (state, _, _, _) = setup_storage_test_db(None).await;
    let source = state.conn().unwrap();
    source.execute(
        "INSERT INTO clients (id, org_id, name, meta_json) VALUES (10, 1, 'Raw', 'invalid-json')",
        (),
    ).await.unwrap();
    source
        .execute(
            "INSERT INTO attachments (id, org_id, filename, bytes) VALUES (10, 1, 'binary', ?)",
            [libsql::Value::Blob(vec![0, 255, 1, 128])],
        )
        .await
        .unwrap();
    source
        .execute(
            "WITH RECURSIVE n(i) AS (VALUES(11) UNION ALL SELECT i + 1 FROM n WHERE i < 250) \
         INSERT INTO clients (id, org_id, name) SELECT i, 1, 'client' FROM n",
            (),
        )
        .await
        .unwrap();
    let key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    let mut blob = Vec::new();
    let counts = write_stream_backup(&source, &mut blob, key, chrono::Utc::now())
        .await
        .unwrap();
    assert_eq!(counts["clients"], 241);
    assert!(
        !blob
            .windows(b"invalid-json".len())
            .any(|part| part == b"invalid-json")
    );

    let db = Builder::new_local(":memory:").build().await.unwrap();
    let target = db.connect().unwrap();
    migrate(&target).await.unwrap();
    assert_eq!(
        restore_stream_backup(&target, &blob[..], key)
            .await
            .unwrap(),
        counts
    );
    let mut rows = target
        .query("SELECT meta_json FROM clients WHERE id = 10", ())
        .await
        .unwrap();
    assert_eq!(
        rows.next()
            .await
            .unwrap()
            .unwrap()
            .get::<String>(0)
            .unwrap(),
        "invalid-json"
    );
    drop(rows);
    let mut rows = target
        .query("SELECT bytes FROM attachments WHERE id = 10", ())
        .await
        .unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get_value(0).unwrap(),
        libsql::Value::Blob(vec![0, 255, 1, 128])
    );
    assert!(
        restore_stream_backup(&target, &blob[..], key)
            .await
            .is_err()
    );

    let db = Builder::new_local(":memory:").build().await.unwrap();
    let target = db.connect().unwrap();
    migrate(&target).await.unwrap();
    assert!(
        restore_stream_backup(&target, &blob[..blob.len() - 12], key)
            .await
            .is_err()
    );
    let mut rows = target.query("SELECT COUNT(*) FROM orgs", ()).await.unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        0
    );
    assert!(
        restore_stream_backup(
            &target,
            &blob[..],
            "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB="
        )
        .await
        .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn streaming_backup_uses_one_database_snapshot() {
    struct PausingWriter {
        bytes: Vec<u8>,
        started: Option<std::sync::mpsc::Sender<()>>,
        resumed: std::sync::mpsc::Receiver<()>,
    }
    impl Write for PausingWriter {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            if let Some(started) = self.started.take() {
                started.send(()).map_err(std::io::Error::other)?;
                self.resumed
                    .recv_timeout(std::time::Duration::from_secs(10))
                    .map_err(std::io::Error::other)?;
            }
            self.bytes.extend_from_slice(bytes);
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let (state, _, _, _) = setup_storage_test_db(None).await;
    let source = state.conn().unwrap();
    let mut rows = source.query("PRAGMA journal_mode = WAL", ()).await.unwrap();
    while rows.next().await.unwrap().is_some() {}
    drop(rows);
    let (started_tx, started_rx) = std::sync::mpsc::channel();
    let (resumed_tx, resumed_rx) = std::sync::mpsc::channel();
    let db = state.db.clone();
    let update = std::thread::spawn(move || {
        started_rx
            .recv_timeout(std::time::Duration::from_secs(10))
            .unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let conn = db.connect().unwrap();
            conn.execute("UPDATE orgs SET name = 'After snapshot' WHERE id = 1", ())
                .await
                .unwrap();
            conn.execute(
                "INSERT INTO clients (id, org_id, name) VALUES (10, 1, 'After snapshot')",
                (),
            )
            .await
            .unwrap();
        });
        resumed_tx.send(()).unwrap();
    });
    let mut writer = PausingWriter {
        bytes: Vec::new(),
        started: Some(started_tx),
        resumed: resumed_rx,
    };
    let key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    write_stream_backup(&source, &mut writer, key, chrono::Utc::now())
        .await
        .unwrap();
    update.join().unwrap();
    let db = Builder::new_local(":memory:").build().await.unwrap();
    let target = db.connect().unwrap();
    migrate(&target).await.unwrap();
    restore_stream_backup(&target, &writer.bytes[..], key)
        .await
        .unwrap();
    let mut rows = target
        .query("SELECT name FROM orgs WHERE id = 1", ())
        .await
        .unwrap();
    assert_eq!(
        rows.next()
            .await
            .unwrap()
            .unwrap()
            .get::<String>(0)
            .unwrap(),
        "Storage Org"
    );
    drop(rows);
    let mut rows = target
        .query("SELECT COUNT(*) FROM clients WHERE id = 10", ())
        .await
        .unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        0
    );
}

#[tokio::test]
async fn automatic_backup_uploads_streamed_file() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut bytes = Vec::new();
        let mut buf = [0u8; 8192];
        let body_start = loop {
            let n = socket.read(&mut buf).await.unwrap();
            assert_ne!(n, 0);
            bytes.extend_from_slice(&buf[..n]);
            if let Some(pos) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
                break pos + 4;
            }
        };
        let headers = std::str::from_utf8(&bytes[..body_start]).unwrap();
        let length: usize = headers
            .lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.eq_ignore_ascii_case("content-length")
                    .then(|| value.trim().parse().unwrap())
            })
            .unwrap();
        while bytes.len() - body_start < length {
            let n = socket.read(&mut buf).await.unwrap();
            assert_ne!(n, 0);
            bytes.extend_from_slice(&buf[..n]);
        }
        socket
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        bytes[body_start..].to_vec()
    });
    let (state, _, _, _) = setup_storage_test_db(None).await;
    let conn = state.conn().unwrap();
    let storage = ObjectStorage::new(Some(format!("http://{address}")));
    let key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    let result = run_backup(&conn, &storage, key, chrono::Utc::now(), 30)
        .await
        .unwrap();
    let blob = server.await.unwrap();
    assert_eq!(result["size_bytes"].as_u64().unwrap() as usize, blob.len());
    assert!(
        result["object_key"]
            .as_str()
            .unwrap()
            .ends_with(".ndjson.gz.age")
    );
    let db = Builder::new_local(":memory:").build().await.unwrap();
    let target = db.connect().unwrap();
    migrate(&target).await.unwrap();
    restore_stream_backup(&target, &blob[..], key)
        .await
        .unwrap();
    let mut rows = target.query("SELECT COUNT(*) FROM orgs", ()).await.unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        1
    );
}

#[tokio::test]
async fn streaming_backup_handles_large_file_database() {
    let rows = match std::env::var("ROOK_BACKUP_BENCH_ROWS") {
        Ok(value) => value.parse::<i64>().unwrap(),
        Err(_) => 1000,
    };
    assert!(rows > 0);
    let db_file = tempfile::NamedTempFile::new().unwrap();
    let db = Builder::new_local(db_file.path().to_str().unwrap())
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();
    migrate(&conn).await.unwrap();
    conn.execute(
        "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i + 1 FROM n WHERE i < ?) \
         INSERT INTO attachments (id, org_id, filename, bytes) SELECT i, 1, 'sample', randomblob(1024) FROM n",
        [rows],
    ).await.unwrap();
    let mut output = tempfile::tempfile().unwrap();
    let counts = write_stream_backup(
        &conn,
        &mut output,
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        chrono::Utc::now(),
    )
    .await
    .unwrap();
    assert_eq!(counts["attachments"], rows as u64);
}

#[tokio::test]
async fn restore_command_only_accepts_a_blank_target() {
    let (state, _, _, _) = setup_storage_test_db(None).await;
    let source = state.conn().unwrap();
    let key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    let mut backup = tempfile::NamedTempFile::new().unwrap();
    write_stream_backup(&source, &mut backup, key, chrono::Utc::now())
        .await
        .unwrap();
    let target = tempfile::NamedTempFile::new().unwrap();
    let url = format!("file:{}", target.path().display());
    let invoke = || {
        std::process::Command::new(
            std::env::var("CARGO_BIN_EXE_restore_backup")
                .unwrap_or_else(|_| env!("CARGO_BIN_EXE_restore_backup").to_string()),
        )
            .arg("v2")
            .arg(backup.path())
            .arg("--confirm-empty-target")
            .env("ROOK_RESTORE_DATABASE_URL", &url)
            .env("BACKUP_ENCRYPTION_KEY", key)
            .output()
            .unwrap()
    };
    let first = invoke();
    assert!(
        first.status.success(),
        "{}",
        String::from_utf8_lossy(&first.stderr)
    );
    let second = invoke();
    assert!(!second.status.success());
    let db = Builder::new_local(target.path().to_str().unwrap())
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();
    let mut rows = conn.query("SELECT COUNT(*) FROM orgs", ()).await.unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        1
    );
}

#[tokio::test]
async fn legacy_backup_can_still_be_restored() {
    let (state, _, _, _) = setup_storage_test_db(None).await;
    let source = state.conn().unwrap();
    source
        .execute(
            "INSERT INTO attachments (id, org_id, filename, bytes) VALUES (10, 1, 'binary', ?)",
            [libsql::Value::Blob(vec![0, 255, 1])],
        )
        .await
        .unwrap();
    let key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    let dump = dump_database(&source, chrono::Utc::now()).await.unwrap();
    let blob = seal(&dump, key).unwrap();
    let db = Builder::new_local(":memory:").build().await.unwrap();
    let target = db.connect().unwrap();
    migrate(&target).await.unwrap();
    restore_legacy_backup(&target, &blob, key).await.unwrap();
    let mut rows = target
        .query("SELECT bytes FROM attachments WHERE id = 10", ())
        .await
        .unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get_value(0).unwrap(),
        libsql::Value::Blob(vec![0, 255, 1])
    );
}

#[tokio::test]
async fn test_backup_due_and_prune() {
    let (state, _, _, _) = setup_storage_test_db(None).await;
    let now = chrono::Utc::now();
    let interval_hours = 24;

    // Never backed up -> due
    let due = backup_due(&state.conn().unwrap(), now, interval_hours)
        .await
        .unwrap();
    assert!(due);

    // Record a recent successful backup
    state
        .execute(
            "INSERT INTO backup_runs (object_key, size_bytes, row_counts_json, status, created_at) VALUES ('backups/test.enc', 1000, '{}', 'ok', datetime('now'))",
            (),
        )
        .await
        .unwrap();

    let due_recent = backup_due(&state.conn().unwrap(), now, interval_hours)
        .await
        .unwrap();
    assert!(!due_recent);

    // Prune backups with unconfigured storage
    let pruned = prune_backups(&state.conn().unwrap(), &state.storage, now, 7)
        .await
        .unwrap();
    assert_eq!(pruned, 0);
}

// ---------------------------------------------------------------------------
// 3. Integration Tests: Branding Uploads & Validations
// ---------------------------------------------------------------------------

#[tokio::test]
async fn test_branding_upload_invalid_asset_type() {
    let (state, org_id, _, token) = setup_storage_test_db(None).await;
    let app = create_router(state);

    let (ct, body) = build_multipart_file("file", "logo.png", "image/png", b"fake image bytes");

    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/{org_id}/branding/invalid_asset"
        ))
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", ct)
        .body(Body::from(body))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    let (status, body_json) = read_json(resp).await;

    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        body_json["detail"],
        "asset_type must be one of ['letterhead', 'logo', 'signature', 'stamp']"
    );
}

#[tokio::test]
async fn test_branding_upload_unconfigured_storage_returns_503() {
    let (state, org_id, _, token) = setup_storage_test_db(None).await;
    let app = create_router(state);

    let (ct, body) = build_multipart_file("file", "logo.png", "image/png", b"fake image bytes");

    let req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/{org_id}/branding/logo"))
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", ct)
        .body(Body::from(body))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    let (status, body_json) = read_json(resp).await;

    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(body_json["detail"], "Object storage is not configured");
}

// ---------------------------------------------------------------------------
// 4. Integration Tests: Document PDF Upload and Download
// ---------------------------------------------------------------------------

#[tokio::test]
async fn test_document_pdf_not_found() {
    let (state, org_id, _, token) = setup_storage_test_db(None).await;
    let app = create_router(state.clone());

    // GET non-existent document PDF
    let req = Request::builder()
        .method("GET")
        .uri(format!(
            "/api/v1/organizations/{org_id}/documents/99999/pdf"
        ))
        .header("authorization", format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);

    // POST non-existent document PDF
    let (ct, body) =
        build_multipart_file("file", "invoice.pdf", "application/pdf", b"%PDF-1.4 test");
    let app2 = create_router(state);
    let req2 = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/{org_id}/documents/99999/pdf"
        ))
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", ct)
        .body(Body::from(body))
        .unwrap();

    let resp2 = app2.oneshot(req2).await.unwrap();
    assert_eq!(resp2.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_document_pdf_upload_and_download() {
    let (state, org_id, _, token) = setup_storage_test_db(None).await;

    // Create a document first
    state
        .execute(
            "INSERT INTO documents (id, org_id, kind, reference, recipient, total) VALUES (101, 1, 'invoice', 'INV-001', 'Test Client', 110)",
            (),
        )
        .await
        .unwrap();

    let app = create_router(state.clone());

    // GET before uploading PDF -> 404
    let req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/{org_id}/documents/101/pdf"))
        .header("authorization", format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    let (status, body_json) = read_json(resp).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body_json["detail"], "Document PDF not found");

    // Upload PDF (with unconfigured storage, it allows upload and keeps storage_key null)
    let (ct, body) = build_document_pdf("INV-OLD");
    let stale = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/{org_id}/documents/101/pdf"))
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", ct)
        .body(Body::from(body))
        .unwrap();
    assert_eq!(
        create_router(state.clone())
            .oneshot(stale)
            .await
            .unwrap()
            .status(),
        StatusCode::CONFLICT
    );
    let (ct, body) = build_document_pdf("INV-001");
    let app2 = create_router(state.clone());
    let req2 = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/{org_id}/documents/101/pdf"))
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", ct)
        .body(Body::from(body))
        .unwrap();

    let resp2 = app2.oneshot(req2).await.unwrap();
    assert_eq!(resp2.status(), StatusCode::OK);
}

// ---------------------------------------------------------------------------
// 5. Integration Tests: Letters Management and PDF
// ---------------------------------------------------------------------------

#[tokio::test]
async fn test_letters_crud() {
    let (state, org_id, _, token) = setup_storage_test_db(None).await;
    let app = create_router(state.clone());

    // List letters initially -> empty list
    let req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/{org_id}/letters"))
        .header("authorization", format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    let (status, list_json) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list_json.as_array().unwrap().len(), 0);

    // Create a letter via multipart metadata
    let meta = json!({
        "candidate_name": "Jane Doe",
        "letter_type": "offer",
        "issue_date": "2026-11-23",
        "subject": "Offer of Employment",
        "signatory_name": "Acme HR",
        "signatory_title": "HR Director",
        "details": "Welcome to the team!"
    });

    let (ct, body) = build_multipart_metadata_and_file(
        &meta.to_string(),
        "file",
        "offer.pdf",
        "application/pdf",
        b"%PDF-1.4 Offer Letter",
    );

    let app2 = create_router(state.clone());
    let req2 = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/{org_id}/letters"))
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", ct)
        .body(Body::from(body))
        .unwrap();

    let resp2 = app2.oneshot(req2).await.unwrap();
    let (status2, created_letter) = read_json(resp2).await;
    assert_eq!(status2, StatusCode::OK);
    assert_eq!(created_letter["candidate_name"], "Jane Doe");
    assert_eq!(created_letter["letter_type"], "offer");
    assert_eq!(created_letter["subject"], "Offer of Employment");

    let letter_id = created_letter["id"].as_i64().unwrap();

    // List letters again -> has 1 letter
    let app3 = create_router(state.clone());
    let req3 = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/{org_id}/letters"))
        .header("authorization", format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();

    let resp3 = app3.oneshot(req3).await.unwrap();
    let (status3, list_json3) = read_json(resp3).await;
    assert_eq!(status3, StatusCode::OK);
    assert_eq!(list_json3.as_array().unwrap().len(), 1);

    // GET letter PDF (since storage was unconfigured, storage_key was None)
    let app4 = create_router(state.clone());
    let req4 = Request::builder()
        .method("GET")
        .uri(format!(
            "/api/v1/organizations/{org_id}/letters/{letter_id}/pdf"
        ))
        .header("authorization", format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();

    let resp4 = app4.oneshot(req4).await.unwrap();
    let (status4, body4) = read_json(resp4).await;
    assert_eq!(status4, StatusCode::NOT_FOUND);
    assert_eq!(body4["detail"], "Letter PDF not found");

    // Archive before permanent deletion.
    let archive = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/{org_id}/letters/{letter_id}/archive"
        ))
        .header("authorization", format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        create_router(state.clone())
            .oneshot(archive)
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    // DELETE letter
    let app5 = create_router(state.clone());
    let req5 = Request::builder()
        .method("DELETE")
        .uri(format!(
            "/api/v1/organizations/{org_id}/letters/{letter_id}"
        ))
        .header("authorization", format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();

    let resp5 = app5.oneshot(req5).await.unwrap();
    assert_eq!(resp5.status(), StatusCode::NO_CONTENT);

    // DELETE again -> 404
    let app6 = create_router(state.clone());
    let req6 = Request::builder()
        .method("DELETE")
        .uri(format!(
            "/api/v1/organizations/{org_id}/letters/{letter_id}"
        ))
        .header("authorization", format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();

    let resp6 = app6.oneshot(req6).await.unwrap();
    assert_eq!(resp6.status(), StatusCode::NOT_FOUND);

    // Create a composed customer letter with client_id, body_html, and template snapshot
    let composed_meta = json!({
        "client_id": 42,
        "candidate_name": "Acme Corp",
        "letter_type": "engagement",
        "issue_date": "2026-11-23",
        "subject": "Notice to Proceed",
        "body_html": "<p>Approved scope</p>",
        "template_id": "tpl-1",
        "template_version": 2,
        "template_name": "Notice Letter"
    });
    let (ct_c, body_c) = build_multipart_metadata_and_file(
        &composed_meta.to_string(),
        "file",
        "notice.pdf",
        "application/pdf",
        b"%PDF-1.4 Notice",
    );
    let app7 = create_router(state.clone());
    let resp7 = app7
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/v1/organizations/{org_id}/letters"))
                .header("authorization", format!("Bearer {token}"))
                .header("content-type", ct_c)
                .body(Body::from(body_c))
                .unwrap(),
        )
        .await
        .unwrap();
    let (status7, created7) = read_json(resp7).await;
    assert_eq!(status7, StatusCode::OK);
    assert_eq!(created7["client_id"], 42);
    assert_eq!(created7["body_html"], "<p>Approved scope</p>");
    assert_eq!(created7["template_id"], "tpl-1");
    assert_eq!(created7["template_version"], 2);
    assert_eq!(created7["template_name"], "Notice Letter");

    // List letters filtered by client_id & q -> omits body_html, sets has_body: true
    let app8 = create_router(state.clone());
    let resp8 = app8
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!(
                    "/api/v1/organizations/{org_id}/letters?client_id=42&q=Proceed"
                ))
                .header("authorization", format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let (status8, list8) = read_json(resp8).await;
    assert_eq!(status8, StatusCode::OK);
    let arr = list8.as_array().unwrap();
    assert_eq!(arr.len(), 1);
    assert_eq!(arr[0]["has_body"], true);
    assert!(arr[0].get("body_html").is_none());

    let created_id = created7["id"].as_i64().unwrap();
    let archive = create_router(state.clone())
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/{org_id}/letters/{created_id}/archive"
                ))
                .header("authorization", format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(archive.status(), StatusCode::OK);
    let response = create_router(state.clone())
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!(
                    "/api/v1/organizations/{org_id}/letters?archived=true&q=Proceed"
                ))
                .header("authorization", format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let (status, archived) = read_json(response).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(archived.as_array().unwrap().len(), 1);
    assert_eq!(archived[0]["id"], created_id);
}

#[tokio::test]
async fn test_branding_upload_rejects_pdf_for_logo_stamp_signature_and_invalid_formats() {
    let (state, org_id, _, token) = setup_storage_test_db(Some(
        "https://objectstorage.example.com/p/token/n/ns/b/bucket/o/".to_string(),
    ))
    .await;

    for asset in ["logo", "stamp", "signature"] {
        let (ct, body) = build_multipart_file(
            "file",
            &format!("{asset}.pdf"),
            "application/pdf",
            b"%PDF-1.7\n...",
        );
        let resp = create_router(state.clone())
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/organizations/{org_id}/branding/{asset}"))
                    .header("authorization", format!("Bearer {token}"))
                    .header("content-type", ct)
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (status, json) = read_json(resp).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(
            json["detail"]
                .as_str()
                .unwrap_or("")
                .contains("PDF files are only supported for letterhead"),
            "unexpected detail for {asset}: {json}"
        );
    }

    let (ct_svg, body_svg) =
        build_multipart_file("file", "logo.svg", "image/svg+xml", b"<svg></svg>");
    let resp_svg = create_router(state.clone())
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/v1/organizations/{org_id}/branding/logo"))
                .header("authorization", format!("Bearer {token}"))
                .header("content-type", ct_svg)
                .body(Body::from(body_svg))
                .unwrap(),
        )
        .await
        .unwrap();
    let (status_svg, _) = read_json(resp_svg).await;
    assert_eq!(status_svg, StatusCode::UNPROCESSABLE_ENTITY);

    let (ct_lh_bad, body_lh_bad) =
        build_multipart_file("file", "bad.txt", "text/plain", b"not an image or pdf");
    let resp_lh_bad = create_router(state)
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/{org_id}/branding/letterhead"
                ))
                .header("authorization", format!("Bearer {token}"))
                .header("content-type", ct_lh_bad)
                .body(Body::from(body_lh_bad))
                .unwrap(),
        )
        .await
        .unwrap();
    let (status_lh_bad, _) = read_json(resp_lh_bad).await;
    assert_eq!(status_lh_bad, StatusCode::UNPROCESSABLE_ENTITY);
}
