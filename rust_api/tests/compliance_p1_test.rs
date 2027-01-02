use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use libsql::Value as LibsqlValue;
use rust_api::{
    audit::{AuditCategory, AuditContext, AuditEvent, persist_audit_event},
    auth::make_access_token,
    config::Config,
    db::pii::{PiiVault, rotate_employee_pii_batch},
    migrations::migrate,
    routes::create_router,
    state::AppState,
    storage::ObjectStorage,
};
use serde_json::{Value, json};
use std::sync::Arc;
use tower::ServiceExt;

async fn setup_app() -> (AppState, axum::Router) {
    let db_path =
        std::env::temp_dir().join(format!("test_compliance_p1_{}.db", uuid::Uuid::new_v4()));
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
        jwt_secret: "test_secret_key_for_p1_compliance_123456".to_string(),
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

#[tokio::test]
async fn legal_documents_immutability_acceptance_authority_and_consent_history() {
    let (state, app) = setup_app().await;
    let conn = state.conn().unwrap();

    let pw = bcrypt::hash("Pass1234!", 4).unwrap();
    conn.execute(
        "INSERT INTO users (id, username, email, password_hash, is_super_admin, status, token_version) VALUES (1, 'super', 'super@example.com', ?1, 1, 'active', 1)",
        [LibsqlValue::Text(pw.clone())],
    ).await.unwrap();
    conn.execute(
        "INSERT INTO users (id, username, email, password_hash, is_super_admin, status, token_version) VALUES (2, 'member', 'member@example.com', ?1, 0, 'active', 1)",
        [LibsqlValue::Text(pw)],
    ).await.unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name) VALUES (10, 'org10', 'Org 10')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (10, 2, 'member')",
        (),
    )
    .await
    .unwrap();

    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO platform_admins (user_id, role, status, mfa_enabled) VALUES (1, 'platform_owner', 'active', 1)",
        (),
    )
    .await
    .unwrap();
    let admin_id = conn.last_insert_rowid();
    let expires_at = (chrono::Utc::now() + chrono::Duration::days(1)).to_rfc3339();
    conn.execute(
        "INSERT INTO platform_admin_sessions (admin_id, token_hash, mfa_verified, expires_at)
         VALUES (?1, 'placeholder', 1, ?2)",
        [
            libsql::Value::Integer(admin_id),
            libsql::Value::Text(expires_at),
        ],
    )
    .await
    .unwrap();
    let admin_session_id = conn.last_insert_rowid();
    let super_tok = rust_api::admin_auth::issue_admin_jwt(
        &state.config,
        1,
        admin_id,
        admin_session_id,
        12 * 60,
    )
    .unwrap();
    conn.execute(
        "UPDATE platform_admin_sessions SET token_hash = ?1 WHERE id = ?2",
        [
            libsql::Value::Text(rust_api::admin_auth::hash_admin_token(&super_tok)),
            libsql::Value::Integer(admin_session_id),
        ],
    )
    .await
    .unwrap();

    let owner_user_tok = make_access_token(&state.config, 1, 1).unwrap();
    let member_tok = make_access_token(&state.config, 2, 1).unwrap();

    // Regular org member JWT cannot access /api/v1/admin/legal-documents
    let denied = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/admin/legal-documents")
                .header("Authorization", format!("Bearer {member_tok}"))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "document_type": "terms_of_service",
                        "version": "1.0",
                        "content_reference": "https://example.com/tos-1",
                        "content_hash": "abc123",
                        "status": "published"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);

    // Platform owner publishes legal doc (NULL locale/jurisdiction normalized to 'en'/'global')
    let pub_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/admin/legal-documents")
                .header("Authorization", format!("Bearer {super_tok}"))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "document_type": "terms_of_service",
                        "version": "1.0",
                        "title": "Terms of Service",
                        "content_reference": "https://example.com/tos-1",
                        "content_hash": "sha256-tos-v1",
                        "status": "published"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pub_resp.status(), StatusCode::OK);
    let doc = read_json(pub_resp).await;
    let doc_id = doc["id"].as_i64().unwrap();
    assert_eq!(doc["locale"], "en");
    assert_eq!(doc["jurisdiction"], "global");

    // Re-publishing/modifying the same version is rejected (immutable)
    let dup_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/admin/legal-documents")
                .header("Authorization", format!("Bearer {super_tok}"))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "document_type": "terms_of_service",
                        "version": "1.0",
                        "content_reference": "https://example.com/tos-tampered",
                        "content_hash": "tampered",
                        "status": "published"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(dup_resp.status(), StatusCode::CONFLICT);

    // Member cannot accept on behalf of organization
    let org_denied = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/v1/legal-documents/{doc_id}/accept"))
                .header("Authorization", format!("Bearer {member_tok}"))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "org_id": 10,
                        "acceptance_scope": "organization",
                        "document_hash": "sha256-tos-v1"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(org_denied.status(), StatusCode::FORBIDDEN);

    // Super admin (owner) accepts for org, wrong hash rejected first
    let wrong_hash = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/v1/legal-documents/{doc_id}/accept"))
                .header("Authorization", format!("Bearer {owner_user_tok}"))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "org_id": 10,
                        "acceptance_scope": "organization",
                        "document_hash": "wrong"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(wrong_hash.status(), StatusCode::CONFLICT);

    let acc_ok = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/v1/legal-documents/{doc_id}/accept"))
                .header("Authorization", format!("Bearer {owner_user_tok}"))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "org_id": 10,
                        "acceptance_scope": "organization",
                        "document_hash": "sha256-tos-v1"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(acc_ok.status(), StatusCode::OK);

    // Append-only consent grant + withdrawal preserves both historical events
    for status in ["granted", "withdrawn"] {
        let c_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/consent-records")
                    .header("Authorization", format!("Bearer {member_tok}"))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({
                            "purpose": "product_analytics",
                            "status": status
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(c_resp.status(), StatusCode::OK);
    }

    let c_list = app
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/api/v1/consent-records")
                .header("Authorization", format!("Bearer {member_tok}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(c_list.status(), StatusCode::OK);
    let c_body = read_json(c_list).await;
    assert_eq!(c_body["current"]["product_analytics"], "withdrawn");
    assert_eq!(c_body["history"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn pii_key_rotation_and_paginated_audit_events() {
    let (state, app) = setup_app().await;
    let conn = state.conn().unwrap();

    let key1 = fernet::Fernet::generate_key();
    let key2 = fernet::Fernet::generate_key();
    let old_vault = PiiVault::new(&key1, true);
    let legacy_enc = old_vault
        .seal_strict(&json!({"salary": 90000, "national_id": "ID-111", "passport_number": "", "date_of_birth": null}))
        .unwrap();

    conn.execute(
        "INSERT INTO employees (id, org_id, name, pii_enc) VALUES (1, 1, 'Emp One', ?1)",
        [LibsqlValue::Text(legacy_enc)],
    )
    .await
    .unwrap();

    // Rotate with key2 primary, key1 secondary
    let combined_keys = format!("{key2},{key1}");
    let rot_vault = PiiVault::new(&combined_keys, true);
    let (scanned, rotated) = rotate_employee_pii_batch(&conn, &rot_vault, "key-2026-02", 10)
        .await
        .unwrap();
    assert_eq!(scanned, 1);
    assert_eq!(rotated, 1);

    // Second pass is idempotent (0 scanned)
    let (scanned2, rotated2) = rotate_employee_pii_batch(&conn, &rot_vault, "key-2026-02", 10)
        .await
        .unwrap();
    assert_eq!(scanned2, 0);
    assert_eq!(rotated2, 0);

    // New key-only vault can decrypt rotated row
    let key2_only = PiiVault::new(&key2, true);
    let mut rows = conn
        .query("SELECT pii_enc FROM employees WHERE id = 1", ())
        .await
        .unwrap();
    let new_enc = rows
        .next()
        .await
        .unwrap()
        .unwrap()
        .get::<String>(0)
        .unwrap();
    assert_eq!(
        PiiVault::envelope_key_id(&new_enc).as_deref(),
        Some("key-2026-02")
    );
    assert_eq!(
        key2_only
            .open_strict(&new_enc)
            .unwrap()
            .get("national_id")
            .unwrap(),
        "ID-111"
    );

    // Audit cursor pagination & authorization
    conn.execute("INSERT INTO users (id, username, email, password_hash, is_super_admin, status, token_version) VALUES (1, 'owner', 'owner@example.com', 'x', 0, 'active', 1)", ()).await.unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name) VALUES (1, 'org1', 'Org 1')",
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

    let ctx = AuditContext::worker(Some(1));
    for idx in 1..=3 {
        let ev = AuditEvent::from_context(
            &ctx,
            format!("document.invoice.issued.{idx}"),
            AuditCategory::Financial,
            "document",
            Some(idx),
        );
        persist_audit_event(&conn, &ev).await.unwrap();
    }

    let owner_tok = make_access_token(&state.config, 1, 1).unwrap();
    let page1 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/api/v1/organizations/1/audit-events?limit=2&category=financial")
                .header("Authorization", format!("Bearer {owner_tok}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(page1.status(), StatusCode::OK);
    let p1 = read_json(page1).await;
    assert_eq!(p1["data"].as_array().unwrap().len(), 2);
    assert_eq!(p1["has_more"], true);
    let cursor = p1["next_cursor"].as_i64().unwrap();

    let page2 = app
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!(
                    "/api/v1/organizations/1/audit-events?limit=2&category=financial&cursor={cursor}"
                ))
                .header("Authorization", format!("Bearer {owner_tok}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(page2.status(), StatusCode::OK);
    let p2 = read_json(page2).await;
    assert_eq!(p2["data"].as_array().unwrap().len(), 1);
    assert_eq!(p2["has_more"], false);
}
