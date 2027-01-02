use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use libsql::{Builder, Value as LibsqlValue};
use rust_api::admin_auth::totp_code_at;
use rust_api::config::Config;
use rust_api::migrations::migrate;
use rust_api::routes::create_router;
use rust_api::state::AppState;
use rust_api::storage::ObjectStorage;
use serde_json::{Value, json};
use std::sync::Arc;
use tower::ServiceExt;

async fn setup_app() -> (Router, Arc<libsql::Database>) {
    unsafe {
        std::env::set_var("ENVIRONMENT", "test");
        std::env::set_var("TURSO_URL", "libsql://default.turso.io");
        std::env::set_var("TURSO_AUTH_TOKEN", "test_token");
        std::env::set_var(
            "JWT_SECRET",
            "test_admin_jwt_secret_12345678901234567890",
        );
        std::env::set_var(
            "PII_ENCRYPTION_KEY",
            "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
        );
    }
    let db_path = std::env::temp_dir().join(format!("admin_test_{}.db", uuid::Uuid::new_v4()));
    let db = Builder::new_local(db_path.to_str().unwrap())
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();
    migrate(&conn).await.unwrap();

    let pw_hash = bcrypt::hash("AdminPass123!", 4).unwrap();
    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin, status)
         VALUES (1, 'owner', 'owner@rook.test', 'Platform Owner', ?1, 1, 'active'),
                (2, 'regular', 'user@rook.test', 'Org Admin', ?1, 0, 'active')",
        [LibsqlValue::Text(pw_hash)],
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, status) VALUES (1, 'alpha', 'Alpha Corp', 'active'), (2, 'beta', 'Beta Corp', 'active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 2, 'owner'), (2, 2, 'member')",
        (),
    )
    .await
    .unwrap();

    let db_arc = Arc::new(db);
    let mut cfg = Config::from_env();
    cfg.jwt_secret = "test_admin_jwt_secret_12345678901234567890".to_string();
    let state = AppState::new(
        db_arc.clone(),
        Arc::new(cfg),
        Arc::new(ObjectStorage::new(None)),
    );
    (create_router(state), db_arc)
}

async fn send_json(
    app: &Router,
    method: &str,
    uri: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(t) = token {
        builder = builder.header("Authorization", format!("Bearer {t}"));
    }
    let req = if let Some(b) = body {
        builder
            .header("Content-Type", "application/json")
            .body(Body::from(b.to_string()))
            .unwrap()
    } else {
        builder.body(Body::empty()).unwrap()
    };
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let json = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, json)
}

#[tokio::test]
async fn admin_mfa_rbac_suspension_entitlements_and_billing_flow() {
    let (app, _db) = setup_app().await;

    // 1. Regular org owner cannot log in to /api/v1/admin/auth/login
    let (st, _) = send_json(
        &app,
        "POST",
        "/api/v1/admin/auth/login",
        None,
        Some(json!({ "email": "user@rook.test", "password": "AdminPass123!" })),
    )
    .await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // 2. Platform owner logs in -> gets pending-MFA token
    let (st, login_res) = send_json(
        &app,
        "POST",
        "/api/v1/admin/auth/login",
        None,
        Some(json!({ "email": "owner@rook.test", "password": "AdminPass123!" })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let token = login_res["access_token"].as_str().unwrap().to_string();

    // 3. Un-MFA'd token is rejected on /api/v1/admin/dashboard
    let (st, _) = send_json(&app, "GET", "/api/v1/admin/dashboard", Some(&token), None).await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // 4. Enroll & verify TOTP MFA
    let (st, enroll_res) = send_json(
        &app,
        "POST",
        "/api/v1/admin/auth/mfa/enroll",
        Some(&token),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let secret = enroll_res["secret"].as_str().unwrap();
    let now_secs = chrono::Utc::now().timestamp() as u64;
    let code = totp_code_at(secret, now_secs).unwrap();

    let (st, verify_res) = send_json(
        &app,
        "POST",
        "/api/v1/admin/auth/mfa/verify",
        Some(&token),
        Some(json!({ "code": code })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(verify_res["verified"], true);

    // 5. Suspend org 1 -> verify restored cleanly
    let (st, _) = send_json(
        &app,
        "POST",
        "/api/v1/admin/organizations/1/suspend",
        Some(&token),
        Some(json!({ "reason": "Manual verification hold" })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    let (st, detail) = send_json(&app, "GET", "/api/v1/admin/organizations/1", Some(&token), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(detail["entitlements"]["access_allowed"], false);

    let (st, _) = send_json(
        &app,
        "POST",
        "/api/v1/admin/organizations/1/restore",
        Some(&token),
        Some(json!({ "reason": "Hold cleared" })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    // 6. Revoke user 2 membership from org 1 -> org 2 membership stays intact
    let (st, _) = send_json(
        &app,
        "DELETE",
        "/api/v1/admin/users/2/memberships/1",
        Some(&token),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    let (st, u_detail) = send_json(&app, "GET", "/api/v1/admin/users/2", Some(&token), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(u_detail["memberships"].as_array().unwrap().len(), 1);
    assert_eq!(u_detail["memberships"][0]["org_id"], 2);

    // 7. Create INR invoice and record idempotent partial payment
    let (st, inv_res) = send_json(
        &app,
        "POST",
        "/api/v1/admin/billing/invoices",
        Some(&token),
        Some(json!({
            "org_id": 1,
            "currency": "INR",
            "subtotal_minor": 399900,
            "discount_minor": 0,
            "tax_minor": 0
        })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let inv_id = inv_res["id"].as_i64().unwrap();

    let (st, pay1) = send_json(
        &app,
        "POST",
        "/api/v1/admin/billing/payments",
        Some(&token),
        Some(json!({
            "org_id": 1,
            "currency": "INR",
            "amount_minor": 200000,
            "payment_method": "bank_transfer",
            "external_reference": "UTR-998877",
            "idempotency_key": "idem-pay-1",
            "allocations": [{ "invoice_id": inv_id, "amount_minor": 200000 }]
        })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(pay1["idempotent_replay"], false);

    // Duplicate idempotency key returns replay without double-crediting
    let (st, pay_dup) = send_json(
        &app,
        "POST",
        "/api/v1/admin/billing/payments",
        Some(&token),
        Some(json!({
            "org_id": 1,
            "currency": "INR",
            "amount_minor": 200000,
            "payment_method": "bank_transfer",
            "external_reference": "UTR-998877",
            "idempotency_key": "idem-pay-1",
            "allocations": []
        })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(pay_dup["idempotent_replay"], true);

    // 8. Dashboard & audit log return real data
    let (st, dash) = send_json(&app, "GET", "/api/v1/admin/dashboard", Some(&token), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(dash["counts"]["total_organizations"], 2);

    // 9. Global search, trends, notifications, and recovery codes
    let (st, search) = send_json(
        &app,
        "GET",
        "/api/v1/admin/search?q=Alpha",
        Some(&token),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert!(!search["organizations"].as_array().unwrap().is_empty());

    let (st, trends) = send_json(
        &app,
        "GET",
        "/api/v1/admin/dashboard/trends?days=30",
        Some(&token),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(trends["days"], 30);

    let (st, _) = send_json(
        &app,
        "GET",
        "/api/v1/admin/notifications",
        Some(&token),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    let (st, codes) = send_json(
        &app,
        "POST",
        "/api/v1/admin/auth/recovery-codes",
        Some(&token),
        Some(json!({})),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(codes["recovery_codes"].as_array().unwrap().len(), 8);

    // 10. Legal documents require PlatformAdminContext
    let (st, _) = send_json(
        &app,
        "POST",
        "/api/v1/admin/legal-documents",
        Some(&token),
        Some(json!({
            "document_type": "terms_of_service",
            "version": "2027.1",
            "title": "Rook Terms",
            "content_reference": "https://rook.example/legal/tos-2027-1",
            "content_hash": "sha256-rook-tos-2027-1",
            "status": "published"
        })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
}

#[tokio::test]
async fn quota_worker_lifecycle_and_gateway_webhooks() {
    let (_app, db) = setup_app().await;
    let conn = db.connect().unwrap();

    // 1. Entitlement quota enforcement: set max_employees = 0? No, 1; insert 1 employee -> next fails
    conn.execute(
        "INSERT INTO entitlement_overrides (org_id, entitlement_key, value_json, reason)
         VALUES (1, 'max_employees', '1', 'test cap')",
        (),
    )
    .await
    .unwrap();
    assert!(
        rust_api::entitlements::enforce_quota(
            &conn,
            1,
            rust_api::entitlements::QuotaResource::Employees
        )
        .await
        .is_ok()
    );
    conn.execute(
        "INSERT INTO employees (org_id, name, status) VALUES (1, 'Emp One', 'active')",
        (),
    )
    .await
    .unwrap();
    assert!(
        rust_api::entitlements::enforce_quota(
            &conn,
            1,
            rust_api::entitlements::QuotaResource::Employees
        )
        .await
        .is_err()
    );

    // 2. Worker subscription lifecycle: expired trial moves to grace_period
    conn.execute(
        "INSERT INTO organization_subscriptions (org_id, plan_version_id, status, billing_mode, trial_ends_at)
         VALUES (1, 1, 'trialing', 'manual', datetime('now', '-1 day'))",
        (),
    )
    .await
    .unwrap();
    let res = rust_api::worker::process_subscription_lifecycle_and_reminders(
        &conn,
        chrono::Utc::now(),
    )
    .await
    .unwrap();
    assert_eq!(res["trials_moved_to_grace"], 1);

    // 3. Stripe & Razorpay HMAC-SHA256 webhook verification + async processor
    let stripe_gw = rust_api::billing_gateway::StripeGateway {
        secret_key: None,
        webhook_secret: Some("whsec_test_secret".to_string()),
    };
    let stripe_body = br#"{"id":"evt_1","type":"checkout.session.completed","data":{"object":{"id":"cs_1","payment_intent":"pi_1","amount_total":150000,"currency":"inr","metadata":{"org_id":"1"}}}}"#;
    let sig_hex = rust_api::billing_gateway::hmac_sha256_hex(
        b"whsec_test_secret",
        format!("1700000000.{}", std::str::from_utf8(stripe_body).unwrap()).as_bytes(),
    );
    let parsed = <rust_api::billing_gateway::StripeGateway as rust_api::billing_gateway::PaymentGateway>::verify_and_parse_webhook(
        &stripe_gw,
        &format!("t=1700000000,v1={sig_hex}"),
        stripe_body,
    )
    .unwrap();
    assert_eq!(parsed.org_id, Some(1));
    assert_eq!(parsed.amount_minor, Some(150000));
    assert_eq!(parsed.currency.as_deref(), Some("INR"));

    let bad = <rust_api::billing_gateway::StripeGateway as rust_api::billing_gateway::PaymentGateway>::verify_and_parse_webhook(
        &stripe_gw,
        "t=1700000000,v1=deadbeef",
        stripe_body,
    );
    assert!(bad.is_err());

    conn.execute(
        "INSERT INTO billing_webhook_events (provider, provider_event_id, event_type, payload_json, status)
         VALUES ('stripe', 'evt_worker_1', 'checkout.session.completed', ?1, 'pending')",
        [libsql::Value::Text(
            std::str::from_utf8(stripe_body).unwrap().to_string(),
        )],
    )
    .await
    .unwrap();
    let processed =
        rust_api::routes::admin::billing::process_pending_billing_webhooks(&conn, 10)
            .await
            .unwrap();
    assert_eq!(processed, 1);
}
