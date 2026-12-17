use axum::{
    body::Body,
    http::{HeaderMap, HeaderValue, Request, StatusCode},
};
use http_body_util::BodyExt;
use libsql::Value as LibsqlValue;
use rust_api::{
    audit::{
        AuditCategory, AuditContext, AuditEvent, AuditOutcome, diff_json_fields,
        persist_audit_event,
    },
    auth::issue_tokens_with_meta,
    client_ip::{IpCidr, extract_client_ip_with_trusted},
    config::Config,
    db::pii::{PiiVault, inventory_plaintext_employees, remediate_plaintext_employees},
    db::tx::run_immediate_tx,
    migrations::migrate,
    routes::create_router,
    state::AppState,
    storage::ObjectStorage,
};
use serde_json::{Value, json};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;
use tower::ServiceExt;

async fn setup_app() -> (AppState, axum::Router) {
    let db_path =
        std::env::temp_dir().join(format!("test_compliance_p0_{}.db", uuid::Uuid::new_v4()));
    let db_str = db_path.to_string_lossy().to_string();
    let db = libsql::Builder::new_local(&db_str).build().await.unwrap();
    let conn = db.connect().unwrap();
    migrate(&conn).await.unwrap();
    let config = Config {
        database_url: db_str,
        database_token: String::new(),
        local_db_path: None,
        port: 8081,
        rust_log: "info".to_string(),
        jwt_secret: "test_secret_key_for_p0_compliance_123456".to_string(),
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
    (state, app)
}

async fn read_json(resp: axum::response::Response) -> Value {
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap_or(Value::Null)
}

#[test]
fn client_ip_walks_xff_from_right_trust_boundary_and_rejects_oversized() {
    let trusted = vec![IpCidr::parse("10.0.0.0/8").unwrap()];
    let proxy_peer = Some(SocketAddr::new(IpAddr::V4(Ipv4Addr::new(10, 1, 2, 3)), 443));

    // Client spoofed leftmost 1.2.3.4, real client 198.51.100.42 appended before proxy 10.1.2.3
    let mut headers = HeaderMap::new();
    headers.insert(
        "x-forwarded-for",
        HeaderValue::from_static("1.2.3.4, 198.51.100.42, 10.1.2.3"),
    );
    let ip = extract_client_ip_with_trusted(&headers, proxy_peer, &trusted);
    assert_eq!(ip, Some(IpAddr::V4(Ipv4Addr::new(198, 51, 100, 42))));

    // Oversized XFF falls back to peer IP
    let mut huge_headers = HeaderMap::new();
    let huge = "1.2.3.4, ".repeat(200);
    huge_headers.insert("x-forwarded-for", HeaderValue::from_str(&huge).unwrap());
    let fallback = extract_client_ip_with_trusted(&huge_headers, proxy_peer, &trusted);
    assert_eq!(fallback, Some(IpAddr::V4(Ipv4Addr::new(10, 1, 2, 3))));
}

#[tokio::test]
async fn migration_82_preserves_legacy_event_attribution_and_writes_v1_audit_events() {
    let (state, _app) = setup_app().await;
    let conn = state.conn().unwrap();

    // Insert a legacy-style event omitting new columns (simulating pre-Migration 82 row)
    conn.execute(
        "INSERT INTO events (org_id, event_type, entity_type, entity_id, payload_json) VALUES (1, 'invoice.created', 'document', 10, '{}')",
        (),
    )
    .await
    .unwrap();

    let mut rows = conn
        .query(
            "SELECT actor_type, source, category, outcome, schema_version FROM events WHERE event_type = 'invoice.created'",
            (),
        )
        .await
        .unwrap();
    let legacy = rows.next().await.unwrap().unwrap();
    assert_eq!(legacy.get::<String>(1).unwrap(), "legacy");
    assert_eq!(legacy.get::<String>(2).unwrap(), "legacy");
    assert_eq!(legacy.get::<String>(3).unwrap(), "unknown");
    assert_eq!(legacy.get::<i64>(4).unwrap(), 0);

    // Persist a structured v1 AuditEvent
    let mut ctx = AuditContext::worker(Some(1));
    ctx.ip_address = Some("203.0.113.9".to_string());
    let diff = diff_json_fields(
        Some(&json!({"role": "member", "bank_account_number": "1111"})),
        Some(&json!({"role": "admin", "bank_account_number": "2222"})),
        &[("role", "internal"), ("bank_account_number", "restricted")],
        &["bank_account_number"],
    );
    let ev = AuditEvent::from_context(
        &ctx,
        "organization.role.changed",
        AuditCategory::Organization,
        "org_member",
        Some(5),
    )
    .with_outcome(AuditOutcome::Success)
    .with_changes(diff);
    persist_audit_event(&conn, &ev).await.unwrap();

    let mut v1_rows = conn
        .query(
            "SELECT actor_type, source, category, outcome, schema_version, changes_json, ip_address FROM events WHERE event_type = 'organization.role.changed'",
            (),
        )
        .await
        .unwrap();
    let v1 = v1_rows.next().await.unwrap().unwrap();
    assert_eq!(v1.get::<String>(0).unwrap(), "worker");
    assert_eq!(v1.get::<String>(1).unwrap(), "worker");
    assert_eq!(v1.get::<String>(2).unwrap(), "organization");
    assert_eq!(v1.get::<String>(3).unwrap(), "success");
    assert_eq!(v1.get::<i64>(4).unwrap(), 1);
    let changes_str = v1.get::<String>(5).unwrap();
    assert!(!changes_str.contains("1111"));
    assert!(!changes_str.contains("2222"));
    assert!(changes_str.contains("\"redacted\":true"));
    assert_eq!(v1.get::<String>(6).unwrap(), "203.0.113.9");
}

#[tokio::test]
async fn transactional_audit_failure_rolls_back_business_mutation() {
    let (state, _app) = setup_app().await;
    let conn = state.conn().unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name) VALUES (1, 'acme', 'Acme')",
        (),
    )
    .await
    .unwrap();

    let res: Result<(), _> = run_immediate_tx(&conn, 3, |tx| {
        Box::pin(async move {
            tx.execute(
                "INSERT INTO clients (org_id, name) VALUES (1, 'Should Rollback')",
                (),
            )
            .await?;
            // Force a mandatory audit failure (NOT NULL violation on event_type via NULL)
            tx.execute(
                "INSERT INTO events (org_id, event_type) VALUES (1, NULL)",
                (),
            )
            .await?;
            Ok(())
        })
    })
    .await;

    assert!(res.is_err());
    let mut rows = conn
        .query(
            "SELECT COUNT(*) FROM clients WHERE name = 'Should Rollback'",
            (),
        )
        .await
        .unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        0
    );
}

#[tokio::test]
async fn session_listing_revocation_and_cross_user_isolation() {
    let (state, app) = setup_app().await;
    let conn = state.conn().unwrap();

    let pw_hash = bcrypt::hash("SecretPass123!", 4).unwrap();
    conn.execute(
        "INSERT INTO users (id, username, email, password_hash, status, token_version) VALUES (1, 'alice', 'alice@example.com', ?1, 'active', 1)",
        [LibsqlValue::Text(pw_hash.clone())],
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO users (id, username, email, password_hash, status, token_version) VALUES (2, 'bob', 'bob@example.com', ?1, 'active', 1)",
        [LibsqlValue::Text(pw_hash)],
    )
    .await
    .unwrap();

    // Issue two logical sessions for Alice
    let s1 = rust_api::auth::issue_tokens_with_meta(
        &state.config,
        &conn,
        1,
        Some("198.51.100.10"),
        Some("Mozilla/5.0 (X11; Linux x86_64) Firefox/128.0"),
    )
    .await
    .unwrap();
    let s2 = rust_api::auth::issue_tokens_with_meta(
        &state.config,
        &conn,
        1,
        Some("203.0.113.55"),
        Some("Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/127.0"),
    )
    .await
    .unwrap();

    // Rotate s1 -> must NOT create a duplicate logical session
    let (s1_rot, _, reuse) = rust_api::auth::rotate_refresh_token_with_meta(
        &state.config,
        &conn,
        &s1.refresh_cookie_value,
        Some("198.51.100.11"),
        Some("Mozilla/5.0 (X11; Linux x86_64) Firefox/128.0"),
    )
    .await
    .unwrap();
    assert!(!reuse);

    // List Alice's active sessions using s1_rot's access token
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/api/v1/auth/sessions")
                .header(
                    "Authorization",
                    format!("Bearer {}", s1_rot.tokens.access_token),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = read_json(resp).await;
    let sessions = body["sessions"].as_array().unwrap();
    assert_eq!(
        sessions.len(),
        2,
        "Rotation must not duplicate logical sessions"
    );
    assert_eq!(
        sessions.iter().filter(|s| s["is_current"] == true).count(),
        1
    );
    let other_id = sessions.iter().find(|s| s["is_current"] == false).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Bob cannot revoke Alice's session
    let bob_issued = issue_tokens_with_meta(&state.config, &conn, 2, None, None)
        .await
        .unwrap();
    let bob_token = bob_issued.tokens.access_token;
    let bob_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/api/v1/auth/sessions/{other_id}"))
                .header("Authorization", format!("Bearer {bob_token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bob_resp.status(), StatusCode::NOT_FOUND);

    // Alice revokes all other sessions
    let rev_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/sessions/revoke-others")
                .header(
                    "Authorization",
                    format!("Bearer {}", s1_rot.tokens.access_token),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(rev_resp.status(), StatusCode::OK);

    // s2 refresh token is now rejected
    let s2_rot = rust_api::auth::rotate_refresh_token_with_meta(
        &state.config,
        &conn,
        &s2.refresh_cookie_value,
        None,
        None,
    )
    .await;
    assert!(s2_rot.is_err());

    // Security activity endpoint returns masked IP and event
    let act_resp = app
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/api/v1/auth/security-activity")
                .header(
                    "Authorization",
                    format!("Bearer {}", s1_rot.tokens.access_token),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(act_resp.status(), StatusCode::OK);
    let act_body = read_json(act_resp).await;
    assert!(!act_body["events"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn pii_vault_fails_closed_and_remediates_plaintext_inventory() {
    let empty_vault = PiiVault::new("", false);
    assert!(empty_vault.seal_strict(&json!({"salary": 100})).is_err());
    assert!(empty_vault.open_strict("invalid").is_err());

    let db = libsql::Builder::new_local(":memory:")
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();
    migrate(&conn).await.unwrap();

    conn.execute(
        "INSERT INTO employees (org_id, name, salary, national_id) VALUES (1, 'Plain Emp', 75000, 'NID-9999')",
        (),
    )
    .await
    .unwrap();
    assert_eq!(inventory_plaintext_employees(&conn).await.unwrap(), 1);

    let key = fernet::Fernet::generate_key();
    let vault = PiiVault::new(&key, true);
    let fixed = remediate_plaintext_employees(&conn, &vault, 50)
        .await
        .unwrap();
    assert_eq!(fixed, 1);
    assert_eq!(inventory_plaintext_employees(&conn).await.unwrap(), 0);

    let mut rows = conn
        .query(
            "SELECT salary, national_id, pii_enc FROM employees WHERE name = 'Plain Emp'",
            (),
        )
        .await
        .unwrap();
    let row = rows.next().await.unwrap().unwrap();
    assert!(row.get_value(0).unwrap().is_null());
    assert_eq!(row.get::<String>(1).unwrap(), "");
    let enc = row.get::<String>(2).unwrap();
    let opened = vault.open_strict(&enc).unwrap();
    assert_eq!(opened.get("national_id").unwrap(), "NID-9999");
}
