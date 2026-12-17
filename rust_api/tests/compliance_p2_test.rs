use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use rust_api::{
    audit::{AuditCategory, AuditContext, AuditEvent, persist_audit_event},
    auth::make_access_token,
    config::Config,
    db::governance::{create_audit_checkpoint, verify_audit_checkpoint},
    migrations::migrate,
    routes::create_router,
    state::AppState,
    storage::ObjectStorage,
    worker::purge_expired_orgs_with_storage,
};
use serde_json::{Value, json};
use std::sync::Arc;
use tower::ServiceExt;

async fn setup_app() -> (AppState, axum::Router) {
    let db_path =
        std::env::temp_dir().join(format!("test_compliance_p2_{}.db", uuid::Uuid::new_v4()));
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
        jwt_secret: "test_secret_key_for_p2_compliance_123456".to_string(),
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
async fn legal_holds_block_dsar_erasure_and_org_purge_while_preserving_invoices() {
    let (state, app) = setup_app().await;
    let conn = state.conn().unwrap();

    conn.execute("INSERT INTO users (id, username, email, password_hash, status, token_version) VALUES (1, 'owner', 'o@example.com', 'x', 'active', 1)", ()).await.unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name, status) VALUES (1, 'org1', 'Org 1', 'active')",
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
    conn.execute("INSERT INTO clients (id, org_id, name, email, phone) VALUES (10, 1, 'Jane Doe', 'jane@example.com', '555-0100')", ()).await.unwrap();
    conn.execute("INSERT INTO documents (id, org_id, client_id, kind, reference, status, total_minor) VALUES (20, 1, 10, 'invoice', 'INV-1', 'approved', 15000)", ()).await.unwrap();

    let tok = make_access_token(&state.config, 1, 1).unwrap();

    // Create record-scoped legal hold on client 10
    let hold_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/legal-holds")
                .header("Authorization", format!("Bearer {tok}"))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "resource_type": "client",
                        "resource_id": 10,
                        "scope": "record",
                        "reason": "Tax audit preservation"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(hold_resp.status(), StatusCode::OK);
    let hold_id = read_json(hold_resp).await["id"].as_i64().unwrap();

    // Org purge must skip org 1 while legal hold is active (even if deletion grace period elapsed)
    conn.execute(
        "UPDATE orgs SET status = 'pending_deletion', deletion_requested_at = datetime('now', '-40 day') WHERE id = 1",
        (),
    )
    .await
    .unwrap();
    let purged = purge_expired_orgs_with_storage(&conn, None, chrono::Utc::now(), 30)
        .await
        .unwrap();
    assert_eq!(purged, 0);
    conn.execute(
        "UPDATE orgs SET status = 'active', deletion_requested_at = NULL WHERE id = 1",
        (),
    )
    .await
    .unwrap();

    // Create & approve DSAR erasure for client 10
    let dsar_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/privacy-requests")
                .header("Authorization", format!("Bearer {tok}"))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({"subject_type": "client", "subject_id": 10, "request_type": "erasure"})
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(dsar_resp.status(), StatusCode::OK);
    let dsar_id = read_json(dsar_resp).await["id"].as_i64().unwrap();

    for st in ["verified", "approved"] {
        let tr = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/organizations/1/privacy-requests/{dsar_id}/transition"
                    ))
                    .header("Authorization", format!("Bearer {tok}"))
                    .header("Content-Type", "application/json")
                    .body(Body::from(json!({"status": st}).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(tr.status(), StatusCode::OK);
    }

    // Erasure blocked by active legal hold (409 Conflict)
    let erase_blocked = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/privacy-requests/{dsar_id}/erase"
                ))
                .header("Authorization", format!("Bearer {tok}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(erase_blocked.status(), StatusCode::CONFLICT);

    // Release legal hold, then run erasure -> anonymizes client while preserving issued invoice
    let rel = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/legal-holds/{hold_id}/release"
                ))
                .header("Authorization", format!("Bearer {tok}"))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({"release_reason": "Audit closed"}).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(rel.status(), StatusCode::OK);

    let erase_ok = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/privacy-requests/{dsar_id}/erase"
                ))
                .header("Authorization", format!("Bearer {tok}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(erase_ok.status(), StatusCode::OK);
    let erase_body = read_json(erase_ok).await;
    assert_eq!(erase_body["status"], "partially_completed");

    // Verify client contact fields anonymized, issued invoice untouched
    let mut c_rows = conn
        .query("SELECT name, email FROM clients WHERE id = 10", ())
        .await
        .unwrap();
    let c_row = c_rows.next().await.unwrap().unwrap();
    assert!(
        c_row
            .get::<String>(0)
            .unwrap()
            .starts_with("Anonymized Client")
    );
    assert_eq!(c_row.get::<String>(1).unwrap(), "");

    let mut d_rows = conn
        .query("SELECT total_minor FROM documents WHERE id = 20", ())
        .await
        .unwrap();
    assert_eq!(
        d_rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        15000
    );
}

#[tokio::test]
async fn audit_checkpoints_handle_cross_tenant_gaps_and_detect_tampering() {
    let (state, _app) = setup_app().await;
    let conn = state.conn().unwrap();

    // Interleave org 1 and org 2 events so org 1 has non-contiguous global IDs
    let ctx1 = AuditContext::worker(Some(1));
    let ctx2 = AuditContext::worker(Some(2));
    persist_audit_event(
        &conn,
        &AuditEvent::from_context(&ctx1, "a.1", AuditCategory::Business, "doc", Some(1)),
    )
    .await
    .unwrap();
    persist_audit_event(
        &conn,
        &AuditEvent::from_context(&ctx2, "b.1", AuditCategory::Business, "doc", Some(2)),
    )
    .await
    .unwrap();
    persist_audit_event(
        &conn,
        &AuditEvent::from_context(&ctx1, "a.2", AuditCategory::Business, "doc", Some(3)),
    )
    .await
    .unwrap();

    let key = "super-secret-signing-key-for-checkpoints";
    let cp = create_audit_checkpoint(&conn, 1, key, "key-v1")
        .await
        .unwrap();
    let cp_id = cp["id"].as_i64().unwrap();
    assert_eq!(cp["event_count"], 2);

    let verified = verify_audit_checkpoint(&conn, 1, cp_id, key).await.unwrap();
    assert_eq!(verified["valid"], true);

    // Tamper with an org 1 event inside the covered range -> verification detects it
    conn.execute(
        "UPDATE events SET event_type = 'tampered' WHERE org_id = 1 AND event_type = 'a.2'",
        (),
    )
    .await
    .unwrap();
    let tampered = verify_audit_checkpoint(&conn, 1, cp_id, key).await.unwrap();
    assert_eq!(tampered["valid"], false);
    assert_eq!(tampered["root_hash_matches"], false);
}
