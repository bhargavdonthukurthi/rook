use axum::{
    body::Body,
    extract::{ConnectInfo, Path as AxumPath},
    http::{HeaderMap, Request, StatusCode, header},
    middleware::from_fn_with_state,
    routing::{get as route_get, post as route_post, put as route_put},
};
use libsql::Value as LibsqlValue;
use rust_api::{
    auth::make_access_token,
    backup::{restore_stream_backup, write_stream_backup},
    client_ip::{
        IpCidr, client_ip_middleware, configure_trusted_proxies, extract_client_ip_with_auth,
    },
    config::Config,
    db::governance::{
        audit_checkpoint_mirror_health, create_audit_checkpoint, mirror_audit_checkpoints,
    },
    db::pii::PiiVault,
    email::{SendEmailInput, send_org_email},
    migrations::migrate,
    rate_limit::{RateLimiter, rate_limit_middleware},
    routes::create_router,
    state::AppState,
    storage::ObjectStorage,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::process::Command;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};
use std::time::Instant;
use tower::ServiceExt;

static ENV_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn setup_app() -> (AppState, axum::Router, String) {
    unsafe {
        std::env::set_var("CORS_ORIGINS", "http://localhost:3000");
    }
    let db_path = std::env::temp_dir().join(format!(
        "test_compliance_hardening_{}.db",
        uuid::Uuid::new_v4()
    ));
    let db_str = db_path.to_string_lossy().to_string();
    let db = libsql::Builder::new_local(&db_str).build().await.unwrap();
    let conn = db.connect().unwrap();
    let _ = conn.query("PRAGMA journal_mode = WAL", ()).await;
    migrate(&conn).await.unwrap();
    let config = Config {
        database_url: db_str.clone(),
        database_token: String::new(),
        local_db_path: None,
        port: 8081,
        rust_log: "info".to_string(),
        jwt_secret: "test_secret_key_for_hardening_123456".to_string(),
        jwt_issuer: "solohq-api".to_string(),
        jwt_audience: "solohq-web".to_string(),
        oci_par_url: None,
        backup_encryption_key: None,
    };
    let state = AppState::new(
        Arc::new(db),
        Arc::new(config),
        Arc::new(ObjectStorage::new(None)),
    );
    let app = create_router(state.clone());
    (state, app, db_str)
}

async fn seed_user(state: &AppState, id: i64, username: &str, password: &str) {
    let conn = state.conn().unwrap();
    let pw_hash = bcrypt::hash(password, 4).unwrap();
    conn.execute(
        "INSERT INTO users (id, username, email, password_hash, status, token_version) VALUES (?1, ?2, ?3, ?4, 'active', 1)",
        [
            LibsqlValue::Integer(id),
            LibsqlValue::Text(username.to_string()),
            LibsqlValue::Text(format!("{username}@example.com")),
            LibsqlValue::Text(pw_hash),
        ],
    )
    .await
    .unwrap();
}

async fn login_with_csrf(
    app: &axum::Router,
    username: &str,
    password: &str,
) -> (String, String, String) {
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ORIGIN, "http://localhost:3000")
        .header("x-requested-with", "solohq")
        .body(Body::from(
            json!({ "email": format!("{username}@example.com"), "password": password }).to_string(),
        ))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    if status != StatusCode::OK {
        let err_body = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .unwrap();
        panic!(
            "login_with_csrf failed with {status}: {}",
            String::from_utf8_lossy(&err_body)
        );
    }

    let set_cookie = resp
        .headers()
        .get(header::SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    let cookie_pair = set_cookie.split(';').next().unwrap().to_string();
    let body_bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
        .await
        .unwrap();
    let body: Value = serde_json::from_slice(&body_bytes).unwrap();
    let access_token = body["tokens"]["access_token"].as_str().unwrap().to_string();
    let session_id = body["tokens"]["session_id"].as_str().unwrap().to_string();
    (access_token, cookie_pair, session_id)
}

async fn get_me(app: &axum::Router, access_token: &str) -> StatusCode {
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/auth/me")
        .header(header::AUTHORIZATION, format!("Bearer {access_token}"))
        .body(Body::empty())
        .unwrap();
    app.clone().oneshot(req).await.unwrap().status()
}

#[tokio::test]
async fn explain_query_plan_uses_sargable_session_family_index() {
    let (state, _, _) = setup_app().await;
    let conn = state.conn().unwrap();
    let mut rows = conn
        .query(
            "EXPLAIN QUERY PLAN SELECT id, expires_at, family_expires_at, revoked_at \
             FROM auth_sessions WHERE user_id = ?1 AND family_id = ?2 ORDER BY id DESC LIMIT 1",
            [
                LibsqlValue::Integer(1),
                LibsqlValue::Text("fam-1".to_string()),
            ],
        )
        .await
        .unwrap();
    let mut plans = Vec::new();
    while let Some(r) = rows.next().await.unwrap() {
        plans.push(r.get::<String>(3).unwrap_or_default());
    }
    let joined = plans.join(" | ");
    assert!(
        joined.contains("idx_auth_sessions_user_family_active")
            && !joined.contains("SCAN auth_sessions"),
        "Expected sargable index usage without full table scan, got: {joined}"
    );
}

#[tokio::test]
async fn immediate_access_token_revocation_across_auth_lifecycles() {
    // Hold ENV_LOCK so parallel tests setting ENVIRONMENT=production cannot flip auth_cookie_name().
    let _env_guard = ENV_LOCK.lock().await;
    let (state, app, _) = setup_app().await;
    seed_user(&state, 1, "alice", "StrongPass123!").await;

    // 1. Login -> /me 200 -> Logout -> /me immediately 401
    let (tok1, cookie1, _) = login_with_csrf(&app, "alice", "StrongPass123!").await;
    assert_eq!(get_me(&app, &tok1).await, StatusCode::OK);

    let logout_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/logout")
        .header(header::ORIGIN, "http://localhost:3000")
        .header("x-requested-with", "solohq")
        .header(header::COOKIE, &cookie1)
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(logout_req).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(get_me(&app, &tok1).await, StatusCode::UNAUTHORIZED);

    // 2. Two sessions -> DELETE /sessions/{id} revokes target immediately
    let (tok_a, _cookie_a, sid_a) = login_with_csrf(&app, "alice", "StrongPass123!").await;
    let (tok_b, _cookie_b, sid_b) = login_with_csrf(&app, "alice", "StrongPass123!").await;
    assert_eq!(get_me(&app, &tok_a).await, StatusCode::OK);
    assert_eq!(get_me(&app, &tok_b).await, StatusCode::OK);

    let del_req = Request::builder()
        .method("DELETE")
        .uri(format!("/api/v1/auth/sessions/{sid_b}"))
        .header(header::AUTHORIZATION, format!("Bearer {tok_a}"))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(del_req).await.unwrap().status(),
        StatusCode::OK
    );
    assert_eq!(get_me(&app, &tok_b).await, StatusCode::UNAUTHORIZED);
    assert_eq!(get_me(&app, &tok_a).await, StatusCode::OK);

    // 3. Revoke-others -> other session gets immediate 401, current stays 200
    let (tok_c, _cookie_c, _sid_c) = login_with_csrf(&app, "alice", "StrongPass123!").await;
    let revoke_others_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/sessions/revoke-others")
        .header(header::AUTHORIZATION, format!("Bearer {tok_a}"))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone()
            .oneshot(revoke_others_req)
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    assert_eq!(get_me(&app, &tok_c).await, StatusCode::UNAUTHORIZED);
    assert_eq!(get_me(&app, &tok_a).await, StatusCode::OK);
    let _ = sid_a;

    // 4. Refresh rotation keeps family active, then reuse detection revokes family immediately
    let (tok_r, cookie_r1, _) = login_with_csrf(&app, "alice", "StrongPass123!").await;
    let refresh_req1 = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/refresh")
        .header(header::ORIGIN, "http://localhost:3000")
        .header("x-requested-with", "solohq")
        .header(header::COOKIE, &cookie_r1)
        .body(Body::empty())
        .unwrap();
    let refresh_resp1 = app.clone().oneshot(refresh_req1).await.unwrap();
    assert_eq!(refresh_resp1.status(), StatusCode::OK);
    let body_r2: Value = serde_json::from_slice(
        &axum::body::to_bytes(refresh_resp1.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    let tok_r2 = body_r2["tokens"]["access_token"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(get_me(&app, &tok_r2).await, StatusCode::OK);
    assert_eq!(get_me(&app, &tok_r).await, StatusCode::OK);

    // Replay old cookie_r1 -> triggers reuse detection -> revokes family -> tok_r2 immediately 401
    let reuse_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/refresh")
        .header(header::ORIGIN, "http://localhost:3000")
        .header("x-requested-with", "solohq")
        .header(header::COOKIE, &cookie_r1)
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(reuse_req).await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(get_me(&app, &tok_r2).await, StatusCode::UNAUTHORIZED);

    // 5. Password reset bumps token_version -> tok_a immediately 401
    {
        let conn = state.conn().unwrap();
        conn.execute(
            "INSERT INTO orgs (id, slug, name, status) VALUES (1, 'acme', 'Acme', 'active')",
            (),
        )
        .await
        .unwrap();
        conn.execute(
            "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 1, 'owner')",
            (),
        )
        .await
        .unwrap();
    }
    let pw_req = Request::builder()
        .method("PUT")
        .uri("/api/v1/organizations/1/members/1/password")
        .header(header::AUTHORIZATION, format!("Bearer {tok_a}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "password": "NewStrongPass456!"
            })
            .to_string(),
        ))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(pw_req).await.unwrap().status(),
        StatusCode::OK
    );
    assert_eq!(get_me(&app, &tok_a).await, StatusCode::UNAUTHORIZED);

    // 6. Legacy JWT without `sid`: allowed by default, rejected when LEGACY_JWT_ALLOW_NO_SID=false
    // (_env_guard is already held from the start of this test.)
    let legacy_tok = make_access_token(&state.config, 1, 2).unwrap();
    assert_eq!(get_me(&app, &legacy_tok).await, StatusCode::OK);
    unsafe {
        std::env::set_var("LEGACY_JWT_ALLOW_NO_SID", "false");
    }
    let legacy_status = get_me(&app, &legacy_tok).await;
    unsafe {
        std::env::remove_var("LEGACY_JWT_ALLOW_NO_SID");
    }
    assert_eq!(legacy_status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn benchmark_authenticated_requests_session_validation() {
    let _env_guard = ENV_LOCK.lock().await;
    let (state, app, _) = setup_app().await;
    seed_user(&state, 1, "benchuser", "BenchPass123!").await;
    let (sid_tok, _, _) = login_with_csrf(&app, "benchuser", "BenchPass123!").await;
    let no_sid_tok = make_access_token(&state.config, 1, 1).unwrap();

    // Warmup (20 requests)
    for _ in 0..20 {
        assert_eq!(get_me(&app, &sid_tok).await, StatusCode::OK);
        assert_eq!(get_me(&app, &no_sid_tok).await, StatusCode::OK);
    }

    let n = 200usize;
    let mut sid_latencies = Vec::with_capacity(n);
    let mut sid_errors = 0usize;
    for _ in 0..n {
        let t0 = Instant::now();
        if get_me(&app, &sid_tok).await != StatusCode::OK {
            sid_errors += 1;
        }
        sid_latencies.push(t0.elapsed().as_secs_f64() * 1000.0);
    }
    let mut legacy_latencies = Vec::with_capacity(n);
    let mut leg_errors = 0usize;
    for _ in 0..n {
        let t0 = Instant::now();
        if get_me(&app, &no_sid_tok).await != StatusCode::OK {
            leg_errors += 1;
        }
        legacy_latencies.push(t0.elapsed().as_secs_f64() * 1000.0);
    }

    // Concurrent benchmark: 20 tasks x 10 requests = 200 requests
    let mut handles = Vec::with_capacity(20);
    for _ in 0..20 {
        let app_c = app.clone();
        let tok_c = sid_tok.clone();
        handles.push(tokio::spawn(async move {
            let mut lats = Vec::with_capacity(10);
            let mut errs = 0usize;
            for _ in 0..10 {
                let t0 = Instant::now();
                if get_me(&app_c, &tok_c).await != StatusCode::OK {
                    errs += 1;
                }
                lats.push(t0.elapsed().as_secs_f64() * 1000.0);
            }
            (lats, errs)
        }));
    }
    let mut conc_latencies = Vec::with_capacity(200);
    let mut conc_errors = 0usize;
    for h in handles {
        let (lats, errs) = h.await.unwrap();
        conc_latencies.extend(lats);
        conc_errors += errs;
    }

    sid_latencies.sort_by(|a, b| a.total_cmp(b));
    legacy_latencies.sort_by(|a, b| a.total_cmp(b));
    conc_latencies.sort_by(|a, b| a.total_cmp(b));
    let sid_p50 = sid_latencies[100];
    let sid_p95 = sid_latencies[190];
    let sid_p99 = sid_latencies[198];
    let leg_p50 = legacy_latencies[100];
    let leg_p95 = legacy_latencies[190];
    let leg_p99 = legacy_latencies[198];
    let conc_p50 = conc_latencies[100];
    let conc_p95 = conc_latencies[190];
    let conc_p99 = conc_latencies[198];
    println!(
        "AUTH_BENCHMARK n=200 warmup=20 | sid_seq p50={sid_p50:.3}ms p95={sid_p95:.3}ms p99={sid_p99:.3}ms err={sid_errors} | legacy_seq p50={leg_p50:.3}ms p95={leg_p95:.3}ms p99={leg_p99:.3}ms err={leg_errors} | sid_conc20 p50={conc_p50:.3}ms p95={conc_p95:.3}ms p99={conc_p99:.3}ms err={conc_errors}"
    );
    assert_eq!(sid_errors, 0);
    assert_eq!(leg_errors, 0);
    assert_eq!(conc_errors, 0);
    assert!(
        sid_p95 < 250.0,
        "Session-validated /me p95 unexpectedly high: {sid_p95}ms"
    );
}

#[tokio::test]
async fn checkpoint_mirroring_handles_oci_unavailability_and_duplicate_retries() {
    let (state, _, _) = setup_app().await;
    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name, status) VALUES (1, 'acme', 'Acme', 'active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO events (org_id, event_type, payload_json, schema_version) \
         VALUES (1, 'invoice.issued', '{}', 2)",
        (),
    )
    .await
    .unwrap();

    let cp = create_audit_checkpoint(&conn, 1, "test-hmac-key-32-chars-minimum-1234", "k1")
        .await
        .unwrap();
    let cp_id = cp["id"].as_i64().unwrap();

    let should_fail = Arc::new(AtomicBool::new(true));
    let upload_count = Arc::new(AtomicUsize::new(0));
    let uploaded_blobs: Arc<Mutex<HashMap<String, Vec<u8>>>> = Arc::new(Mutex::new(HashMap::new()));

    let fail_flag = should_fail.clone();
    let count_ref = upload_count.clone();
    let blobs_ref = uploaded_blobs.clone();
    let mock_oci = axum::Router::new().route(
        "/par/{*key}",
        route_put(
            move |AxumPath(key): AxumPath<String>, body: axum::body::Bytes| {
                let fail = fail_flag.clone();
                let count = count_ref.clone();
                let blobs = blobs_ref.clone();
                async move {
                    if fail.load(Ordering::SeqCst) {
                        return StatusCode::SERVICE_UNAVAILABLE;
                    }
                    count.fetch_add(1, Ordering::SeqCst);
                    blobs.lock().unwrap().insert(key, body.to_vec());
                    StatusCode::OK
                }
            },
        ),
    );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, mock_oci).await;
    });

    let storage = ObjectStorage::new(Some(format!("http://{addr}/par/")));

    // 1. OCI unavailable -> marked failed, attempts = 1
    let res1 = mirror_audit_checkpoints(&conn, &storage, 10).await.unwrap();
    assert_eq!(res1["failed"], 1);
    assert_eq!(res1["mirrored"], 0);
    let mut row = conn
        .query(
            "SELECT mirror_status, mirror_attempts, mirror_last_error FROM audit_checkpoints WHERE id = ?1",
            [LibsqlValue::Integer(cp_id)],
        )
        .await
        .unwrap();
    let r1 = row.next().await.unwrap().unwrap();
    assert_eq!(r1.get::<String>(0).unwrap(), "failed");
    assert_eq!(r1.get::<i64>(1).unwrap(), 1);
    assert!(r1.get::<Option<String>>(2).unwrap().is_some());

    // 2. OCI recovers -> mirrored with deterministic key and SHA-256
    should_fail.store(false, Ordering::SeqCst);
    let res2 = mirror_audit_checkpoints(&conn, &storage, 10).await.unwrap();
    assert_eq!(res2["mirrored"], 1);
    assert_eq!(upload_count.load(Ordering::SeqCst), 1);

    let mut row2 = conn
        .query(
            "SELECT mirror_status, mirror_object_key, mirror_sha256, mirror_attempts FROM audit_checkpoints WHERE id = ?1",
            [LibsqlValue::Integer(cp_id)],
        )
        .await
        .unwrap();
    let r2 = row2.next().await.unwrap().unwrap();
    assert_eq!(r2.get::<String>(0).unwrap(), "mirrored");
    let obj_key = r2.get::<String>(1).unwrap();
    assert_eq!(obj_key, format!("1/audit-checkpoints/cp-{cp_id}-v1.json"));
    let db_sha = r2.get::<String>(2).unwrap();
    assert_eq!(r2.get::<i64>(3).unwrap(), 2);

    let stored_bytes = uploaded_blobs
        .lock()
        .unwrap()
        .get(&obj_key)
        .unwrap()
        .clone();
    let computed_sha: String = Sha256::digest(&stored_bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    assert_eq!(db_sha, computed_sha);

    // 3. Duplicate retry does not re-upload or overwrite
    let res3 = mirror_audit_checkpoints(&conn, &storage, 10).await.unwrap();
    assert_eq!(res3["mirrored"], 0);
    assert_eq!(upload_count.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn pii_remediate_cli_dry_run_apply_and_isolated_backup_restore() {
    let (state, _, db_path) = setup_app().await;
    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name, status) VALUES (1, 'acme', 'Acme', 'active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO employees (id, org_id, name, status, passport_number, national_id, salary) \
         VALUES (1, 1, 'Jane Doe', 'ACTIVE', 'P99887766', '784-1990-1234567-1', 150000)",
        (),
    )
    .await
    .unwrap();

    let pii_key = fernet::Fernet::generate_key();
    let bin_path = std::env::var("CARGO_BIN_EXE_pii_remediate")
        .unwrap_or_else(|_| env!("CARGO_BIN_EXE_pii_remediate").to_string());

    // 1. Default dry-run exits non-zero when plaintext remains and never prints PII
    let dry_out = Command::new(&bin_path)
        .env("DATABASE_URL", format!("file:{db_path}"))
        .output()
        .unwrap();
    assert!(!dry_out.status.success());
    let dry_combined = format!(
        "{}{}",
        String::from_utf8_lossy(&dry_out.stdout),
        String::from_utf8_lossy(&dry_out.stderr)
    );
    assert!(dry_combined.contains("remaining_plaintext_employees=1"));
    assert!(!dry_combined.contains("784-1990-1234567-1"));
    assert!(!dry_combined.contains("P99887766"));

    // 2. --apply encrypts rows and exits 0
    let apply_out = Command::new(&bin_path)
        .arg("--apply")
        .arg("--batch-size")
        .arg("50")
        .env("DATABASE_URL", format!("file:{db_path}"))
        .env("PII_ENCRYPTION_KEY", &pii_key)
        .output()
        .unwrap();
    assert!(
        apply_out.status.success(),
        "apply failed: {}",
        String::from_utf8_lossy(&apply_out.stderr)
    );
    let apply_stdout = String::from_utf8_lossy(&apply_out.stdout);
    assert!(apply_stdout.contains("remaining_plaintext_employees=0"));
    assert!(!apply_stdout.contains(&pii_key));

    // 3. Re-running dry-run exits 0
    let dry_after = Command::new(&bin_path)
        .arg("--dry-run")
        .env("DATABASE_URL", format!("file:{db_path}"))
        .output()
        .unwrap();
    assert!(dry_after.status.success());

    // 4. Isolated encrypted backup & restore preserves encrypted PII and decrypts cleanly
    let backup_key = fernet::Fernet::generate_key();
    let backup_file = std::env::temp_dir().join(format!("backup_{}.bin", uuid::Uuid::new_v4()));
    {
        let f = std::fs::File::create(&backup_file).unwrap();
        write_stream_backup(&conn, f, &backup_key, chrono::Utc::now())
            .await
            .unwrap();
    }
    let restore_db = std::env::temp_dir().join(format!("restore_{}.db", uuid::Uuid::new_v4()));
    let r_db = libsql::Builder::new_local(restore_db.to_string_lossy().as_ref())
        .build()
        .await
        .unwrap();
    let r_conn = r_db.connect().unwrap();
    migrate(&r_conn).await.unwrap();
    {
        let f = std::fs::File::open(&backup_file).unwrap();
        restore_stream_backup(&r_conn, f, &backup_key)
            .await
            .unwrap();
    }
    let mut emp_rows = r_conn
        .query(
            "SELECT pii_enc, national_id FROM employees WHERE id = 1",
            (),
        )
        .await
        .unwrap();
    let row = emp_rows.next().await.unwrap().unwrap();
    let pii_enc = row.get::<String>(0).unwrap();
    let plain_nid = row.get::<Option<String>>(1).unwrap();
    assert!(plain_nid.as_deref().unwrap_or("").is_empty());
    let vault = PiiVault::new(&pii_key, false);
    let opened = vault.open_strict(&pii_enc).unwrap();
    assert_eq!(opened["national_id"], "784-1990-1234567-1");
    assert_eq!(opened["passport_number"], "P99887766");
}

#[tokio::test]
async fn checkpoint_if_none_match_crash_recovery_conflict_and_retry_exhaustion() {
    let (state, app, _) = setup_app().await;
    seed_user(&state, 1, "cpadmin", "StrongPass123!").await;
    let (tok, _, _) = login_with_csrf(&app, "cpadmin", "StrongPass123!").await;
    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name, status) VALUES (1, 'acme', 'Acme', 'active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 1, 'owner')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO events (org_id, event_type, payload_json, schema_version) VALUES (1, 'invoice.issued', '{}', 2)",
        (),
    )
    .await
    .unwrap();

    let cp1 = create_audit_checkpoint(&conn, 1, "test-hmac-key-32-chars-minimum-1234", "k1")
        .await
        .unwrap();
    let cp1_id = cp1["id"].as_i64().unwrap();
    let cp1_key = format!("1/audit-checkpoints/cp-{cp1_id}-v1.json");

    // Reconstruct exact payload bytes as mirror_audit_checkpoints produces
    let mut cp1_row = conn
        .query(
            "SELECT id, org_id, first_event_id, last_event_id, event_count, canonical_version, \
             hash_algorithm, root_hash, previous_checkpoint_id, signing_key_id, signature, created_at \
             FROM audit_checkpoints WHERE id = ?1",
            [LibsqlValue::Integer(cp1_id)],
        )
        .await
        .unwrap();
    let r = cp1_row.next().await.unwrap().unwrap();
    drop(cp1_row);
    let cp1_bytes = serde_json::to_vec(&json!({
        "id": r.get::<i64>(0).unwrap(),
        "org_id": r.get::<i64>(1).unwrap(),
        "first_event_id": r.get::<i64>(2).unwrap(),
        "last_event_id": r.get::<i64>(3).unwrap(),
        "event_count": r.get::<i64>(4).unwrap(),
        "canonical_version": r.get::<i64>(5).unwrap(),
        "hash_algorithm": r.get::<String>(6).unwrap(),
        "root_hash": r.get::<String>(7).unwrap(),
        "previous_checkpoint_id": r.get::<Option<i64>>(8).unwrap(),
        "signing_key_id": r.get::<String>(9).unwrap(),
        "signature": r.get::<String>(10).unwrap(),
        "created_at": r.get::<String>(11).unwrap(),
    }))
    .unwrap();

    // Second checkpoint for conflict test
    conn.execute(
        "INSERT INTO events (org_id, event_type, payload_json, schema_version) VALUES (1, 'invoice.voided', '{}', 2)",
        (),
    )
    .await
    .unwrap();
    let cp2 = create_audit_checkpoint(&conn, 1, "test-hmac-key-32-chars-minimum-1234", "k1")
        .await
        .unwrap();
    let cp2_id = cp2["id"].as_i64().unwrap();
    let cp2_key = format!("1/audit-checkpoints/cp-{cp2_id}-v1.json");

    let blobs: Arc<Mutex<HashMap<String, Vec<u8>>>> = Arc::new(Mutex::new(HashMap::new()));
    // Simulate crash after cp1 upload (identical bytes already in storage) + conflicting cp2 object
    blobs.lock().unwrap().insert(cp1_key.clone(), cp1_bytes);
    blobs
        .lock()
        .unwrap()
        .insert(cp2_key.clone(), b"{\"tampered\":true}".to_vec());

    let blobs_put = blobs.clone();
    let blobs_get = blobs.clone();
    let mock_oci = axum::Router::new().route(
        "/par/{*key}",
        route_put(
            move |AxumPath(key): AxumPath<String>, headers: HeaderMap, body: axum::body::Bytes| {
                let b = blobs_put.clone();
                async move {
                    let mut map = b.lock().unwrap();
                    if headers.get("if-none-match").and_then(|v| v.to_str().ok()) == Some("*")
                        && map.contains_key(&key)
                    {
                        return StatusCode::PRECONDITION_FAILED;
                    }
                    map.insert(key, body.to_vec());
                    StatusCode::OK
                }
            },
        )
        .get(move |AxumPath(key): AxumPath<String>| {
            let b = blobs_get.clone();
            async move {
                match b.lock().unwrap().get(&key).cloned() {
                    Some(bytes) => (StatusCode::OK, bytes).into_response(),
                    None => StatusCode::NOT_FOUND.into_response(),
                }
            }
        }),
    );

    use axum::response::IntoResponse;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, mock_oci).await;
    });
    let storage = ObjectStorage::new(Some(format!("http://{addr}/par/")));

    let res = mirror_audit_checkpoints(&conn, &storage, 10).await.unwrap();
    assert_eq!(res["mirrored"], 1);
    assert_eq!(res["failed"], 1);

    // cp1 reconciled to mirrored; cp2 never overwrote conflicting object and hit exhaustion (attempts=10)
    assert_eq!(
        blobs.lock().unwrap().get(&cp2_key).unwrap(),
        b"{\"tampered\":true}"
    );
    let health = audit_checkpoint_mirror_health(&conn, Some(1))
        .await
        .unwrap();
    assert_eq!(health["mirrored"], 1);
    assert_eq!(health["exhausted"], 1);

    // Operator recovery endpoint resets mirror_attempts and queues retry
    drop(conn);
    let retry_req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/audit-checkpoints/{cp2_id}/retry-mirror"
        ))
        .header(header::AUTHORIZATION, format!("Bearer {tok}"))
        .body(Body::empty())
        .unwrap();
    let retry_resp = app.clone().oneshot(retry_req).await.unwrap();
    let retry_status = retry_resp.status();
    let retry_bytes = axum::body::to_bytes(retry_resp.into_body(), 1024 * 1024)
        .await
        .unwrap();
    assert_eq!(
        retry_status,
        StatusCode::OK,
        "retry-mirror failed: {}",
        String::from_utf8_lossy(&retry_bytes)
    );
    let body: Value = serde_json::from_slice(&retry_bytes).unwrap();
    assert_eq!(body["retried"], true);
    assert_eq!(body["mirror_status"], "pending");
}

#[tokio::test]
async fn email_provider_resolution_resend_postmark_and_generate_env() {
    let _env_guard = ENV_LOCK.lock().await;
    let (state, _, _) = setup_app().await;
    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name, email, status) VALUES (1, 'acme', 'Acme Co', 'billing@acme.test', 'active')",
        (),
    )
    .await
    .unwrap();

    let resend_status = Arc::new(Mutex::new(StatusCode::OK));
    let resend_idem = Arc::new(Mutex::new(Option::<String>::None));
    let rs_clone = resend_status.clone();
    let ri_clone = resend_idem.clone();
    let mock_email = axum::Router::new()
        .route(
            "/emails",
            route_post(move |headers: HeaderMap, _body: axum::body::Bytes| {
                let st = *rs_clone.lock().unwrap();
                *ri_clone.lock().unwrap() = headers
                    .get("idempotency-key")
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string);
                async move {
                    if st == StatusCode::OK {
                        (StatusCode::OK, json!({"id": "re_msg_123"}).to_string())
                    } else if st == StatusCode::UNAUTHORIZED {
                        (StatusCode::UNAUTHORIZED, "Invalid API key".to_string())
                    } else {
                        (
                            StatusCode::UNPROCESSABLE_ENTITY,
                            "Domain not verified".to_string(),
                        )
                    }
                }
            }),
        )
        .route(
            "/email",
            route_post(|| async {
                (
                    StatusCode::OK,
                    json!({"MessageID": "pm_msg_456"}).to_string(),
                )
            }),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, mock_email).await;
    });

    unsafe {
        std::env::set_var("ENVIRONMENT", "production");
        std::env::remove_var("RESEND_API_KEY");
        std::env::remove_var("POSTMARK_SERVER_TOKEN");
        std::env::set_var("RESEND_API_BASE_URL", format!("http://{addr}"));
        std::env::set_var("POSTMARK_API_BASE_URL", format!("http://{addr}"));
    }

    let base_input = || SendEmailInput {
        org_id: 1,
        user_id: None,
        entity_type: "document".to_string(),
        entity_id: 10,
        draft_id: Some(77),
        recipient_email: "client@example.com".to_string(),
        subject: "Invoice".to_string(),
        text_body: "Attached".to_string(),
        html_body: None,
        attachment_storage_key: None,
        attachment_filename: None,
        idempotency_key: None,
        sender_purpose: Some(rust_api::email::renderer::EmailPurpose::Billing),
        template_id: None,
        template_version: None,
        template_key: None,
        rendered_snapshot: None,
        attachment_refs_json: None,
    };

    // 1. Missing credentials outside dev -> 503 ServiceUnavailable
    let err_missing = send_org_email(&conn, &state.config, &state.storage, base_input())
        .await
        .unwrap_err();
    assert!(
        err_missing
            .to_string()
            .contains("No outbound email provider configured")
    );

    // 2. Resend configured without EMAIL_FROM_ADDRESS in production -> 503 actionable error
    unsafe {
        std::env::set_var("RESEND_API_KEY", "re_test_secret_key_1234567890123456");
        std::env::remove_var("EMAIL_FROM_ADDRESS");
    }
    let err_missing_from = send_org_email(&conn, &state.config, &state.storage, base_input())
        .await
        .unwrap_err();
    assert!(err_missing_from.to_string().contains("EMAIL_FROM_ADDRESS"));

    // 3. Resend + EMAIL_FROM_ADDRESS configured -> selects Resend and sends Idempotency-Key
    unsafe {
        std::env::set_var("EMAIL_FROM_ADDRESS", "noreply@solohq.test");
    }
    let ok_resend = send_org_email(&conn, &state.config, &state.storage, base_input())
        .await
        .unwrap();
    assert_eq!(ok_resend["provider"], "resend");
    assert_eq!(ok_resend["status"], "sent");
    assert_eq!(
        resend_idem.lock().unwrap().as_deref(),
        Some("solohq-org-1-draft-77")
    );

    // 3. Invalid Resend key -> 401 classified without leaking API key
    *resend_status.lock().unwrap() = StatusCode::UNAUTHORIZED;
    let err_401 = send_org_email(&conn, &state.config, &state.storage, base_input())
        .await
        .unwrap_err()
        .to_string();
    assert!(err_401.contains("Resend authentication failed"));
    assert!(!err_401.contains("re_test_secret_key"));

    // 4. Unverified domain -> 422 classified
    *resend_status.lock().unwrap() = StatusCode::UNPROCESSABLE_ENTITY;
    let err_422 = send_org_email(&conn, &state.config, &state.storage, base_input())
        .await
        .unwrap_err()
        .to_string();
    assert!(err_422.contains("Resend rejected sender or recipient configuration"));
    assert!(err_422.contains("ref "));

    // 5. Postmark-only fallback when RESEND_API_KEY is empty
    unsafe {
        std::env::set_var("RESEND_API_KEY", "");
        std::env::set_var("POSTMARK_SERVER_TOKEN", "pm_test_token");
    }
    let ok_pm = send_org_email(&conn, &state.config, &state.storage, base_input())
        .await
        .unwrap();
    assert_eq!(ok_pm["provider"], "postmark");

    // Clean env
    unsafe {
        std::env::remove_var("ENVIRONMENT");
        std::env::remove_var("RESEND_API_KEY");
        std::env::remove_var("POSTMARK_SERVER_TOKEN");
        std::env::remove_var("RESEND_API_BASE_URL");
        std::env::remove_var("POSTMARK_API_BASE_URL");
    }

    // 6. Verify scripts/generate_env.py preserves RESEND_API_KEY over empty BACKEND_ENV placeholder
    let gen_out = Command::new("python3")
        .arg("../scripts/generate_env.py")
        .env("BACKEND_ENV", "RESEND_API_KEY=\nJWT_SECRET=abc\n")
        .env("RESEND_API_KEY", "re_prod_override_key")
        .env("TRUSTED_PROXY_CIDRS", "127.0.0.1/32,172.16.0.0/12")
        .output()
        .unwrap();
    assert!(gen_out.status.success());
    let gen_str = String::from_utf8_lossy(&gen_out.stdout);
    assert!(gen_str.contains("RESEND_API_KEY=re_prod_override_key"));
    assert!(gen_str.contains("TRUSTED_PROXY_CIDRS=127.0.0.1/32,172.16.0.0/12"));
}

#[tokio::test]
async fn client_ip_middleware_cloudflare_spoofing_ipv6_and_rate_limit_isolation() {
    configure_trusted_proxies(&["172.30.240.1/32".to_string()]);
    let (state, app, _) = setup_app().await;
    seed_user(&state, 1, "ipuser", "StrongPass123!").await;

    // 1. Narrow trusted ingress peer (172.30.240.1) + CF-Connecting-IP -> audit records public client IP
    let mut req1 = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ORIGIN, "http://localhost:3000")
        .header("x-requested-with", "solohq")
        .header("cf-connecting-ip", "203.0.113.50")
        .body(Body::from(
            json!({ "email": "ipuser@example.com", "password": "StrongPass123!" }).to_string(),
        ))
        .unwrap();
    req1.extensions_mut().insert(ConnectInfo(
        "172.30.240.1:44444"
            .parse::<std::net::SocketAddr>()
            .unwrap(),
    ));
    assert_eq!(
        app.clone().oneshot(req1).await.unwrap().status(),
        StatusCode::OK
    );

    // 2. Trusted peer + IPv6 CF-Connecting-IP -> audit records IPv6
    let mut req2 = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ORIGIN, "http://localhost:3000")
        .header("x-requested-with", "solohq")
        .header("cf-connecting-ip", "2001:db8::42")
        .body(Body::from(
            json!({ "email": "ipuser@example.com", "password": "StrongPass123!" }).to_string(),
        ))
        .unwrap();
    req2.extensions_mut().insert(ConnectInfo(
        "172.30.240.1:44445"
            .parse::<std::net::SocketAddr>()
            .unwrap(),
    ));
    assert_eq!(
        app.clone().oneshot(req2).await.unwrap().status(),
        StatusCode::OK
    );

    // 3. Unrelated container peer (172.18.0.5) with spoofed CF-Connecting-IP -> ignores header, records peer IP
    let mut req3 = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ORIGIN, "http://localhost:3000")
        .header("x-requested-with", "solohq")
        .header("cf-connecting-ip", "1.2.3.4")
        .header("x-forwarded-for", "5.6.7.8")
        .body(Body::from(
            json!({ "email": "ipuser@example.com", "password": "StrongPass123!" }).to_string(),
        ))
        .unwrap();
    req3.extensions_mut().insert(ConnectInfo(
        "172.18.0.5:55555".parse::<std::net::SocketAddr>().unwrap(),
    ));
    assert_eq!(
        app.clone().oneshot(req3).await.unwrap().status(),
        StatusCode::OK
    );

    let conn = state.conn().unwrap();
    let mut ev_rows = conn
        .query("SELECT ip_address FROM events ORDER BY id ASC", ())
        .await
        .unwrap();
    let mut ips = Vec::new();
    while let Some(r) = ev_rows.next().await.unwrap() {
        ips.push(r.get::<Option<String>>(0).unwrap().unwrap_or_default());
    }
    assert_eq!(
        ips,
        vec![
            "203.0.113.50".to_string(),
            "2001:db8::42".to_string(),
            "172.18.0.5".to_string(),
        ]
    );

    // 4. Authenticated ingress secret & duplicate header checks
    let trusted = vec![IpCidr::parse("172.30.240.1/32").unwrap()];
    let proxy_peer = Some(
        "172.30.240.1:44444"
            .parse::<std::net::SocketAddr>()
            .unwrap(),
    );
    let mut auth_hdrs = HeaderMap::new();
    auth_hdrs.insert("cf-connecting-ip", "203.0.113.77".parse().unwrap());
    assert_eq!(
        extract_client_ip_with_auth(
            &auth_hdrs,
            proxy_peer,
            &trusted,
            true,
            Some("ingress-secret-123456")
        ),
        Some("172.30.240.1".parse().unwrap())
    );
    auth_hdrs.insert(
        "x-origin-proxy-secret",
        "ingress-secret-123456".parse().unwrap(),
    );
    assert_eq!(
        extract_client_ip_with_auth(
            &auth_hdrs,
            proxy_peer,
            &trusted,
            true,
            Some("ingress-secret-123456")
        ),
        Some("203.0.113.77".parse().unwrap())
    );
    let mut dup_xff = HeaderMap::new();
    dup_xff.append("x-forwarded-for", "203.0.113.10".parse().unwrap());
    dup_xff.append("x-forwarded-for", "203.0.113.20".parse().unwrap());
    assert_eq!(
        extract_client_ip_with_auth(&dup_xff, proxy_peer, &trusted, true, None),
        Some("172.30.240.1".parse().unwrap())
    );

    // 5. Repeated unattributed requests (peer=None, no auth) hit 429 and cannot bypass via malformed headers
    let limiter = RateLimiter::new(2, std::time::Duration::from_secs(60), false);
    let rl_app = axum::Router::new()
        .route("/ping", route_get(|| async { StatusCode::OK }))
        .layer(from_fn_with_state(limiter, rate_limit_middleware))
        .layer(axum::middleware::from_fn(client_ip_middleware));
    for i in 0..3 {
        let req = Request::builder()
            .uri("/ping")
            .header("cf-connecting-ip", format!("not-an-ip-{i}"))
            .header("x-forwarded-for", format!("bad-{i}"))
            .body(Body::empty())
            .unwrap();
        let status = rl_app.clone().oneshot(req).await.unwrap().status();
        if i < 2 {
            assert_eq!(status, StatusCode::OK);
        } else {
            assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
        }
    }

    // 6. RateLimiter bounds memory at MAX_RATE_LIMIT_BUCKETS (16,384)
    let bounded = RateLimiter::new(5, std::time::Duration::from_secs(60), false);
    let now = Instant::now();
    for i in 0..16_384 {
        assert!(bounded.check(&format!("k-{i}"), now).is_ok());
    }
    assert!(bounded.check("overflow-key", now).is_err());
}
