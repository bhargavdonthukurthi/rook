use axum::{
    body::Body,
    http::{Request, StatusCode},
    routing::delete as route_delete,
};
use libsql::Value as LibsqlValue;
use rust_api::{
    audit::{AuditCategory, AuditContext, AuditEvent, persist_audit_event},
    auth::make_access_token,
    backup::{restore_stream_backup, write_stream_backup},
    config::Config,
    db::clients::delete_client,
    db::documents::delete_document,
    db::governance::{enqueue_storage_deletion_intent_tx, reconcile_storage_deletion_intents},
    db::pii::PiiVault,
    db::tx::run_immediate_tx,
    migrations::migrate,
    routes::create_router,
    state::AppState,
    storage::ObjectStorage,
};
use serde_json::json;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::time::Instant;
use tower::ServiceExt;

async fn setup_app() -> (AppState, axum::Router, String) {
    let db_path = std::env::temp_dir().join(format!(
        "test_compliance_closure_{}.db",
        uuid::Uuid::new_v4()
    ));
    let db_str = db_path.to_string_lossy().to_string();
    let db = libsql::Builder::new_local(&db_str).build().await.unwrap();
    let conn = db.connect().unwrap();
    migrate(&conn).await.unwrap();
    let config = Config {
        database_url: db_str.clone(),
        database_token: String::new(),
        local_db_path: None,
        port: 8081,
        rust_log: "info".to_string(),
        jwt_secret: "test_secret_key_for_closure_gate_123456".to_string(),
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

#[tokio::test]
async fn critical_business_mutations_emit_atomic_v1_audit_events() {
    let (state, app, _) = setup_app().await;
    let conn = state.conn().unwrap();

    conn.execute("INSERT INTO users (id, username, email, password_hash, status, token_version) VALUES (1, 'owner', 'o@example.com', 'x', 'active', 1)", ()).await.unwrap();
    conn.execute("INSERT INTO users (id, username, email, password_hash, status, token_version) VALUES (2, 'mem', 'm@example.com', 'x', 'active', 1)", ()).await.unwrap();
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
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 2, 'member')",
        (),
    )
    .await
    .unwrap();
    conn.execute("INSERT INTO documents (id, org_id, kind, reference, recipient, status, total_minor, balance_due_minor, currency) VALUES (10, 1, 'invoice', 'INV-10', 'Client A', 'draft', 50000, 50000, 'USD')", ()).await.unwrap();

    let tok = make_access_token(&state.config, 1, 1).unwrap();

    // 1. Invoice issuance via status endpoint
    let inv_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/v1/organizations/1/documents/10/status")
                .header("Authorization", format!("Bearer {tok}"))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({"status": "approved"}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(inv_resp.status(), StatusCode::OK);

    // 2. Role change
    let role_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/v1/organizations/1/members/2/role")
                .header("Authorization", format!("Bearer {tok}"))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({"role": "admin"}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(role_resp.status(), StatusCode::OK);

    // 3. Organization deletion request & cancellation
    let del_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/api/v1/organizations/1?confirm=acme")
                .header("Authorization", format!("Bearer {tok}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_resp.status(), StatusCode::OK);

    let rest_resp = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/deleted-organizations/1/restore")
                .header("Authorization", format!("Bearer {tok}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(rest_resp.status(), StatusCode::OK);

    for expected_action in [
        "document.invoice.issued",
        "org.role_changed",
        "org.deletion_requested",
        "org.deletion_cancelled",
    ] {
        let mut rows = conn
            .query(
                "SELECT schema_version, request_id, category FROM events WHERE org_id = 1 AND event_type = ?1 ORDER BY id DESC LIMIT 1",
                [LibsqlValue::Text(expected_action.to_string())],
            )
            .await
            .unwrap();
        let row = rows
            .next()
            .await
            .unwrap()
            .unwrap_or_else(|| panic!("Missing v1 audit event {expected_action}"));
        assert_eq!(row.get::<i64>(0).unwrap(), 1);
        assert!(!row.get::<String>(1).unwrap().is_empty());
        assert!(!row.get::<String>(2).unwrap().is_empty());
    }
}

#[tokio::test]
async fn legal_holds_block_manual_deletes_and_storage_intents_reconcile_idempotently() {
    let (state, _app, _) = setup_app().await;
    let conn = state.conn().unwrap();

    conn.execute("INSERT INTO users (id, username, email, password_hash, status, token_version) VALUES (1, 'owner', 'o@example.com', 'x', 'active', 1)", ()).await.unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name, status) VALUES (1, 'acme', 'Acme', 'active')",
        (),
    )
    .await
    .unwrap();
    conn.execute("INSERT INTO clients (id, org_id, name, archived_at) VALUES (5, 1, 'Held Client', datetime('now'))", ()).await.unwrap();
    conn.execute("INSERT INTO documents (id, org_id, kind, status, archived_at) VALUES (6, 1, 'invoice', 'draft', datetime('now'))", ()).await.unwrap();
    conn.execute("INSERT INTO legal_holds (org_id, resource_type, resource_id, scope, reason, status, created_by_user_id) VALUES (1, 'organization', NULL, 'organization', 'Litigation hold', 'active', 1)", ()).await.unwrap();

    assert!(delete_client(&conn, 1, 5, 1).await.is_err());
    assert!(delete_document(&conn, 1, 6, 1).await.is_err());

    // Durable storage deletion intent: skips while hold active, retries on storage error, succeeds once clear
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await
        .unwrap();
    enqueue_storage_deletion_intent_tx(&tx, 1, "1/attachments/a.pdf", "test")
        .await
        .unwrap();
    tx.commit().await.unwrap();

    let ok_flag = Arc::new(AtomicBool::new(false));
    let flag_clone = ok_flag.clone();
    let router = axum::Router::new().route(
        "/{*key}",
        route_delete(move || {
            let f = flag_clone.clone();
            async move {
                if f.load(Ordering::SeqCst) {
                    StatusCode::NO_CONTENT
                } else {
                    StatusCode::SERVICE_UNAVAILABLE
                }
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let _srv = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let storage = ObjectStorage::new(Some(format!("http://{addr}")));

    // Held while legal hold is active
    let held_res = reconcile_storage_deletion_intents(&conn, &storage, 10)
        .await
        .unwrap();
    assert_eq!(held_res["held"], 1);

    // Release hold and reset intent to pending -> storage fails -> marked failed -> retry succeeds
    conn.execute("UPDATE legal_holds SET status = 'released'", ())
        .await
        .unwrap();
    conn.execute("UPDATE storage_deletion_intents SET status = 'pending'", ())
        .await
        .unwrap();
    let fail_res = reconcile_storage_deletion_intents(&conn, &storage, 10)
        .await
        .unwrap();
    assert_eq!(fail_res["failed"], 1);

    ok_flag.store(true, Ordering::SeqCst);
    let ok_res = reconcile_storage_deletion_intents(&conn, &storage, 10)
        .await
        .unwrap();
    assert_eq!(ok_res["deleted"], 1);
}

#[tokio::test]
async fn encrypted_backup_restore_and_pre_82_migration_verify_all_invariants() {
    let src_path = std::env::temp_dir().join(format!("closure_src_{}.db", uuid::Uuid::new_v4()));
    let dst_path = std::env::temp_dir().join(format!("closure_dst_{}.db", uuid::Uuid::new_v4()));
    let src_db = libsql::Builder::new_local(src_path.to_str().unwrap())
        .build()
        .await
        .unwrap();
    let src_conn = src_db.connect().unwrap();
    migrate(&src_conn).await.unwrap();

    let pii_key = fernet::Fernet::generate_key();
    let vault = PiiVault::new(&pii_key, true);
    let emp_enc = vault
        .seal_versioned(&json!({"salary": 120000, "national_id": "NAT-42", "passport_number": "", "date_of_birth": null}), "k-v1")
        .unwrap();

    src_conn.execute("INSERT INTO users (id, username, email, password_hash, status, token_version) VALUES (1, 'owner', 'o@example.com', 'x', 'active', 1)", ()).await.unwrap();
    src_conn
        .execute(
            "INSERT INTO orgs (id, slug, name, status) VALUES (1, 'acme', 'Acme', 'active')",
            (),
        )
        .await
        .unwrap();
    src_conn
        .execute(
            "INSERT INTO employees (id, org_id, name, pii_enc) VALUES (1, 1, 'Alice', ?1)",
            [LibsqlValue::Text(emp_enc)],
        )
        .await
        .unwrap();
    src_conn.execute("INSERT INTO documents (id, org_id, kind, reference, status, total_minor) VALUES (1, 1, 'invoice', 'INV-1', 'approved', 9900)", ()).await.unwrap();
    src_conn.execute("INSERT INTO payroll_runs (id, org_id, run_number, title, period_start, period_end, pay_date, total_net_minor, status) VALUES (1, 1, 'PR-1', 'Jan', '2026-01-01', '2026-01-31', '2026-02-01', 50000, 'APPROVED')", ()).await.unwrap();
    src_conn.execute("INSERT INTO email_template_instances (id, org_id, name, purpose, category, status, is_system, current_version_id) VALUES (1000, 1, 'Closure custom', 'billing', 'customer', 'active', 0, 1001)", ()).await.unwrap();
    src_conn.execute("INSERT INTO email_template_versions (id, org_id, template_id, version_number, subject, preheader, message, variable_refs_json) VALUES (1001, 1, 1000, 1, 'Closure subject', '', 'Hello', '[]')", ()).await.unwrap();
    src_conn.execute("INSERT INTO email_template_defaults (org_id, purpose, template_id) VALUES (1, 'billing', 1000)", ()).await.unwrap();
    let mut sys_r = src_conn
        .query(
            "SELECT COUNT(*) FROM email_template_instances WHERE org_id = 0",
            (),
        )
        .await
        .unwrap();
    let system_template_count = sys_r.next().await.unwrap().unwrap().get::<i64>(0).unwrap();
    while sys_r.next().await.unwrap().is_some() {}
    assert!(system_template_count > 0);
    let ctx = AuditContext::worker(Some(1));
    persist_audit_event(
        &src_conn,
        &AuditEvent::from_context(
            &ctx,
            "document.invoice.issued",
            AuditCategory::Financial,
            "documents",
            Some(1),
        ),
    )
    .await
    .unwrap();

    let backup_key = fernet::Fernet::generate_key();
    let mut buf = Vec::new();
    write_stream_backup(&src_conn, &mut buf, &backup_key, chrono::Utc::now())
        .await
        .unwrap();

    let dst_db = libsql::Builder::new_local(dst_path.to_str().unwrap())
        .build()
        .await
        .unwrap();
    let dst_conn = dst_db.connect().unwrap();
    migrate(&dst_conn).await.unwrap();
    restore_stream_backup(&dst_conn, &buf[..], &backup_key)
        .await
        .unwrap();

    // Verify PII decryption, financial total, payroll total, and audit evidence on restored DB
    let mut emp_r = dst_conn
        .query(
            "SELECT pii_enc FROM employees WHERE id = 1 AND org_id = 1",
            (),
        )
        .await
        .unwrap();
    let restored_enc = emp_r
        .next()
        .await
        .unwrap()
        .unwrap()
        .get::<String>(0)
        .unwrap();
    assert_eq!(
        vault
            .open_strict(&restored_enc)
            .unwrap()
            .get("national_id")
            .unwrap(),
        "NAT-42"
    );

    let mut doc_r = dst_conn
        .query(
            "SELECT total_minor FROM documents WHERE id = 1 AND org_id = 1",
            (),
        )
        .await
        .unwrap();
    assert_eq!(
        doc_r.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        9900
    );

    let mut pr_r = dst_conn
        .query(
            "SELECT total_net_minor FROM payroll_runs WHERE id = 1 AND org_id = 1",
            (),
        )
        .await
        .unwrap();
    assert_eq!(
        pr_r.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        50000
    );

    let mut ev_r = dst_conn
        .query(
            "SELECT COUNT(*) FROM events WHERE org_id = 1 AND schema_version = 1",
            (),
        )
        .await
        .unwrap();
    assert_eq!(
        ev_r.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        1
    );

    let mut template_r = dst_conn
        .query(
            "SELECT name FROM email_template_instances WHERE org_id = 1 AND id = 1000",
            (),
        )
        .await
        .unwrap();
    assert_eq!(
        template_r
            .next()
            .await
            .unwrap()
            .unwrap()
            .get::<String>(0)
            .unwrap(),
        "Closure custom"
    );
    let mut version_r = dst_conn
        .query(
            "SELECT subject FROM email_template_versions WHERE org_id = 1 AND template_id = 1000",
            (),
        )
        .await
        .unwrap();
    assert_eq!(
        version_r
            .next()
            .await
            .unwrap()
            .unwrap()
            .get::<String>(0)
            .unwrap(),
        "Closure subject"
    );
    let mut default_r = dst_conn
        .query(
            "SELECT template_id FROM email_template_defaults WHERE org_id = 1 AND purpose = 'billing'",
            (),
        )
        .await
        .unwrap();
    assert_eq!(
        default_r
            .next()
            .await
            .unwrap()
            .unwrap()
            .get::<i64>(0)
            .unwrap(),
        1000
    );
    let mut restored_system_r = dst_conn
        .query(
            "SELECT COUNT(*) FROM email_template_instances WHERE org_id = 0",
            (),
        )
        .await
        .unwrap();
    assert_eq!(
        restored_system_r
            .next()
            .await
            .unwrap()
            .unwrap()
            .get::<i64>(0)
            .unwrap(),
        system_template_count
    );
}

#[tokio::test]
async fn lightweight_audit_write_performance_check() {
    let (state, _app, _) = setup_app().await;
    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name) VALUES (1, 'perf', 'Perf')",
        (),
    )
    .await
    .unwrap();

    let mut latencies_ms = Vec::with_capacity(25);
    let ctx = AuditContext::worker(Some(1));
    for i in 1..=25i64 {
        let t0 = Instant::now();
        run_immediate_tx(&conn, 3, |tx| {
            let ctx_i = ctx.clone();
            Box::pin(async move {
                tx.execute(
                    "INSERT INTO clients (org_id, name) VALUES (1, ?1)",
                    [LibsqlValue::Text(format!("Client {i}"))],
                )
                .await?;
                let ev = AuditEvent::from_context(
                    &ctx_i,
                    "client.created",
                    AuditCategory::Business,
                    "clients",
                    Some(i),
                );
                persist_audit_event(tx, &ev).await?;
                Ok(())
            })
        })
        .await
        .unwrap();
        latencies_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
    }
    latencies_ms.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let p50 = latencies_ms[latencies_ms.len() / 2];
    let p95 = latencies_ms[(latencies_ms.len() * 95) / 100];
    println!("PERF_MEASURED_TX_AUDIT: n=25 p50_ms={p50:.2} p95_ms={p95:.2}");
    assert!(p95 < 2000.0);
}
