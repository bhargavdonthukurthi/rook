use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use libsql::Value as LibsqlValue;
use rust_api::{
    auth::make_access_token, config::Config, migrations::migrate, routes::create_router,
    state::AppState,
};
use serde_json::{Value, json};
use std::sync::Arc;
use tower::ServiceExt;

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

fn sign_stripe_payload(secret: &str, ts: &str, body: &[u8]) -> String {
    let hex = rust_api::db::portal::compute_stripe_hmac_hex(secret, ts, body);
    format!("t={},v1={}", ts, hex)
}

async fn setup_phase3_db() -> (AppState, String) {
    let db_path = std::env::temp_dir().join(format!("test_phase3_{}.db", uuid::Uuid::new_v4()));
    let db = libsql::Builder::new_local(db_path.to_str().unwrap())
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();
    migrate(&conn).await.unwrap();

    conn.execute(
        "INSERT INTO users (username, email, display_name, password_hash, status) VALUES ('owner1', 'owner@acme.ae', 'Owner AE', 'hash', 'active')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"INSERT INTO orgs (
            slug, name, email, tax_id, currency, status, business_type, meta_json,
            bank_details, account_sales_tax_enabled, account_sales_tax_rate, account_sales_tax_label
        ) VALUES (
            'acme-ae', 'Acme UAE LLC', 'billing@acme.ae', '100234567800003', 'AED', 'active', 'custom',
            '{"country":"AE","features":{"milestone_billing":true}}',
            'Emirates NBD IBAN AE070331234567890123456', 1, 5.0, 'VAT'
        )"#,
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

    for module_id in [
        "dashboard",
        "projects",
        "clients",
        "quotes",
        "invoices",
        "payments",
        "suppliers",
        "sales",
        "reports",
        "team",
    ] {
        conn.execute(
            "INSERT OR IGNORE INTO org_modules (org_id, module_id, enabled) VALUES (1, ?, 1)",
            [libsql::Value::Text(module_id.to_string())],
        )
        .await
        .unwrap();
    }

    conn.execute(
        r#"INSERT INTO clients (org_id, name, contact_name, email, phone, address, meta_json)
           VALUES (1, 'Emirates Build Co', 'Tariq', 'tariq@emiratesbuild.ae', '+971501112233', 'Dubai UAE', '{"tax_id":"100998877600003"}')"#,
        (),
    )
    .await
    .unwrap();

    unsafe {
        std::env::set_var("STRIPE_WEBHOOK_SECRET", "whsec_test_phase3_123456");
        std::env::set_var("PUBLIC_APP_URL", "https://app.solohq.test");
        std::env::set_var("ENVIRONMENT", "test");
    }
    let config = Config {
        database_url: "libsql://default.turso.io".to_string(),
        database_token: "test_token".to_string(),
        local_db_path: None,
        port: 8081,
        rust_log: "info".to_string(),
        jwt_secret: "phase3-test-secret-key-for-fernet-and-jwt-signing-123".to_string(),
        jwt_issuer: "solohq-api".to_string(),
        jwt_audience: "solohq-web".to_string(),
        oci_par_url: None,
        backup_encryption_key: None,
    };

    let token = make_access_token(&config, 1, 1).unwrap();
    let state = AppState::new(
        Arc::new(db),
        Arc::new(config),
        Arc::new(rust_api::storage::ObjectStorage::new(None)),
    );
    (state, token)
}

#[tokio::test]
async fn test_email_dispatch_timeline_and_delivery_webhook() {
    let (state, token) = setup_phase3_db().await;
    let app = create_router(state.clone());

    // Update email settings with custom SMTP secret (should return masked value on GET)
    let req = Request::builder()
        .method("PUT")
        .uri("/api/v1/organizations/1/email-settings")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "mode": "platform",
                "from_name": "Acme Billing",
                "from_email": "billing@acme.ae",
                "reply_to": "accounts@acme.ae",
                "smtp_host": "smtp.acme.ae",
                "smtp_port": 587,
                "smtp_username": "apikey",
                "smtp_password": "super-secret-smtp-password"
            })
            .to_string(),
        ))
        .unwrap();
    let (status, settings) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(settings["has_smtp_password"], true);
    assert!(settings.get("smtp_password").is_none());

    // Create approved invoice
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "invoice",
                "client_id": 1,
                "recipient": "Emirates Build Co",
                "client_email": "tariq@emiratesbuild.ae",
                "status": "approved",
                "currency": "AED",
                "tax_percent": 5.0,
                "items": [{"description": "Design Phase 1", "quantity": 1, "unitPrice": 1000.0}]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, doc) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let inv_id = doc["id"].as_i64().unwrap();

    // Send document email (uses sandbox in test env + attaches portal link)
    let req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/1/documents/{}/send", inv_id))
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "recipient_email": "tariq@emiratesbuild.ae",
                "subject": "Invoice INV-0001 from Acme UAE",
                "message": "Please review your invoice.",
                "include_portal_link": true,
                "allow_payment": true,
                "template_id": "invoice_issued"
            })
            .to_string(),
        ))
        .unwrap();
    let (status, sent) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let provider_msg_id = sent["delivery"]["provider_message_id"]
        .as_str()
        .unwrap()
        .to_string();
    let delivery_conn = state.conn().unwrap();
    let mut delivery_rows = delivery_conn
        .query(
            "SELECT template_id, template_version, rendered_subject, rendered_html_enc, rendered_text_enc, attachment_refs_json \
             FROM email_deliveries WHERE org_id = 1 AND provider_message_id = ?",
            [LibsqlValue::Text(provider_msg_id.clone())],
        )
        .await
        .unwrap();
    let delivery_row = delivery_rows.next().await.unwrap().unwrap();
    assert!(delivery_row.get::<i64>(0).unwrap() > 0);
    assert!(delivery_row.get::<i64>(1).unwrap() > 0);
    assert!(!delivery_row.get::<String>(2).unwrap_or_default().is_empty());
    assert!(!delivery_row.get::<String>(3).unwrap_or_default().is_empty());
    assert!(!delivery_row.get::<String>(4).unwrap_or_default().is_empty());
    while delivery_rows.next().await.unwrap().is_some() {}
    drop(delivery_rows);
    drop(delivery_conn);

    // Log a manual follow-up
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/documents/{}/follow-ups",
            inv_id
        ))
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "channel": "whatsapp", "note": "Called Tariq, confirmed receipt" }).to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    // Resend delivery webhook moves status to delivered
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/webhooks/email/resend")
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "type": "email.delivered",
                "data": { "email_id": provider_msg_id }
            })
            .to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    // Timeline returns updated delivery & follow-up
    let req = Request::builder()
        .method("GET")
        .uri(format!(
            "/api/v1/organizations/1/documents/{}/deliveries",
            inv_id
        ))
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, timeline) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(timeline["deliveries"][0]["status"], "delivered");
    assert_eq!(timeline["follow_ups"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn test_public_portal_quote_accept_and_stripe_webhook_settlement() {
    let (state, token) = setup_phase3_db().await;
    let app = create_router(state.clone());

    // 1. Create open quote + share link -> public accept updates status & records quote_response
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "quote",
                "client_id": 1,
                "recipient": "Emirates Build Co",
                "status": "open",
                "currency": "AED",
                "items": [{"description": "MEP Fitout", "quantity": 2, "unitPrice": 500.0}]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, quote) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let quote_id = quote["id"].as_i64().unwrap();

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/share-links")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "entity_type": "document", "entity_id": quote_id, "allow_payment": false })
                .to_string(),
        ))
        .unwrap();
    let (status, link_res) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::CREATED);
    let portal_path = link_res["portal_path"].as_str().unwrap();
    let raw_token = portal_path.rsplit('/').next().unwrap().to_string();

    let req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/public/portal/{}", raw_token))
        .body(Body::empty())
        .unwrap();
    let (status, portal_view) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(portal_view["document"]["id"], quote_id);

    let req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/public/portal/{}/respond", raw_token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "decision": "accepted",
                "responder_name": "Tariq Al Mansoor",
                "responder_email": "tariq@emiratesbuild.ae",
                "reason": "Approved to mobilize"
            })
            .to_string(),
        ))
        .unwrap();
    let (status, resp_res) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp_res["status"], "approved");

    // 2. Approved invoice + online payment session + Stripe HMAC webhook settlement
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "invoice",
                "client_id": 1,
                "recipient": "Emirates Build Co",
                "status": "approved",
                "currency": "AED",
                "tax_percent": 5.0,
                "items": [{"description": "Mobilization", "quantity": 1, "unitPrice": 1000.0}]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, inv) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let inv_id = inv["id"].as_i64().unwrap();
    let total_minor = inv["total_minor"].as_i64().unwrap();
    assert_eq!(total_minor, 105_000);

    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO online_payment_sessions (org_id, invoice_id, provider, external_session_id, checkout_url, status, amount_minor, currency) VALUES (1, ?, 'stripe', 'cs_test_phase3_1', 'https://checkout.stripe.com/test', 'pending', ?, 'AED')",
        [
            libsql::Value::Integer(inv_id),
            libsql::Value::Integer(total_minor),
        ],
    )
    .await
    .unwrap();

    let stripe_body = |event_type: &str, payment_status: &str, amount_total: i64| {
        json!({
            "type": event_type,
            "data": { "object": {
                "id": "cs_test_phase3_1",
                "payment_status": payment_status,
                "amount_total": amount_total,
                "currency": "aed"
            } }
        })
        .to_string()
    };
    let webhook_body = stripe_body("checkout.session.completed", "paid", total_minor);
    let post_stripe = |body: String| {
        let sig = sign_stripe_payload(
            "whsec_test_phase3_123456",
            &chrono::Utc::now().timestamp().to_string(),
            body.as_bytes(),
        );
        let app = app.clone();
        async move {
            let req = Request::builder()
                .method("POST")
                .uri("/api/v1/webhooks/stripe")
                .header("stripe-signature", sig)
                .body(Body::from(body))
                .unwrap();
            read_json(app.oneshot(req).await.unwrap()).await
        }
    };

    // A completed session whose funds are not confirmed yet must not settle the invoice
    let (st, res) = post_stripe(stripe_body(
        "checkout.session.completed",
        "unpaid",
        total_minor,
    ))
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(res["reason"], "awaiting_payment");
    // A paid event for a different amount than the session was created for is refused
    let (st, _) = post_stripe(stripe_body(
        "checkout.session.completed",
        "paid",
        total_minor - 1,
    ))
    .await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    let req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/1/documents/{}", inv_id))
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (_, inv_unsettled) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(inv_unsettled["status"], "approved");
    assert_eq!(inv_unsettled["balance_due_minor"], total_minor);

    // Bad HMAC rejected with 401
    let bad_req = Request::builder()
        .method("POST")
        .uri("/api/v1/webhooks/stripe")
        .header("stripe-signature", "t=1700000000,v1=deadbeef")
        .body(Body::from(webhook_body.clone()))
        .unwrap();
    let (bad_status, _) = read_json(app.clone().oneshot(bad_req).await.unwrap()).await;
    assert_eq!(bad_status, StatusCode::UNAUTHORIZED);

    // Valid HMAC settles invoice cleanly
    let sig = sign_stripe_payload(
        "whsec_test_phase3_123456",
        &chrono::Utc::now().timestamp().to_string(),
        webhook_body.as_bytes(),
    );
    let ok_req = Request::builder()
        .method("POST")
        .uri("/api/v1/webhooks/stripe")
        .header("stripe-signature", sig)
        .body(Body::from(webhook_body.clone()))
        .unwrap();
    let (ok_status, _) = read_json(app.clone().oneshot(ok_req).await.unwrap()).await;
    assert_eq!(ok_status, StatusCode::OK);

    // Redelivery of the same event is idempotent and records no second payment
    let (st, res) = post_stripe(webhook_body).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(res["idempotent"], true);

    let req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/1/documents/{}", inv_id))
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (_, inv_after) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(inv_after["status"], "paid");
    assert_eq!(inv_after["balance_due_minor"], 0);

    // 3. Invoice share link exposes payment history & redacts raw logo_url; Statement share link returns documents & currency_totals
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/share-links")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "entity_type": "document", "entity_id": inv_id, "allow_payment": true })
                .to_string(),
        ))
        .unwrap();
    let (st, inv_link) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(st, StatusCode::CREATED);
    let inv_token = inv_link["portal_path"]
        .as_str()
        .unwrap()
        .rsplit('/')
        .next()
        .unwrap();
    let (st, inv_portal) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/v1/public/portal/{}", inv_token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert!(inv_portal["organization"].get("logo_url").is_none());
    assert_eq!(inv_portal["paid_minor"], total_minor);

    // Logo endpoint returns 404 cleanly when org has no logo configured
    let logo_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/api/v1/public/portal/{}/logo", inv_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(logo_resp.status(), StatusCode::NOT_FOUND);

    // Statement link returns both documents and per-currency totals
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/share-links")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "entity_type": "statement", "entity_id": 1, "allow_payment": false })
                .to_string(),
        ))
        .unwrap();
    let (st, stmt_link) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(st, StatusCode::CREATED);
    let stmt_token = stmt_link["portal_path"]
        .as_str()
        .unwrap()
        .rsplit('/')
        .next()
        .unwrap();
    let (st, stmt_portal) = read_json(
        app.oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/api/v1/public/portal/{}", stmt_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(stmt_portal["entity_type"], "statement");
    assert!(
        stmt_portal["documents"]
            .as_array()
            .is_some_and(|a| !a.is_empty())
    );
    assert!(
        stmt_portal["currency_totals"]
            .as_array()
            .is_some_and(|a| !a.is_empty())
    );
}

#[tokio::test]
async fn test_credit_notes_and_multi_invoice_payment_allocation() {
    let (state, token) = setup_phase3_db().await;
    let app = create_router(state);

    // Create two invoices: INV-1 (AED 1,050) and INV-2 (AED 525)
    let create_inv = |amount: f64| {
        json!({
            "kind": "invoice",
            "client_id": 1,
            "recipient": "Emirates Build Co",
            "status": "approved",
            "currency": "AED",
            "tax_percent": 5.0,
            "items": [{"description": "Work", "quantity": 1, "unitPrice": amount}]
        })
    };

    let (_, inv1) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/documents")
                    .header("authorization", format!("Bearer {}", token))
                    .header("content-type", "application/json")
                    .body(Body::from(create_inv(1000.0).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let inv1_id = inv1["id"].as_i64().unwrap();

    let (_, inv2) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/documents")
                    .header("authorization", format!("Bearer {}", token))
                    .header("content-type", "application/json")
                    .body(Body::from(create_inv(500.0).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let inv2_id = inv2["id"].as_i64().unwrap();

    // Issue partial credit note for AED 210 (200 + 5% VAT) on INV-1
    let (cn_status, cn) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/organizations/1/invoices/{}/credit-notes",
                        inv1_id
                    ))
                    .header("authorization", format!("Bearer {}", token))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "notes": "Partial discount credit",
                            "items": [{"description": "Credit item", "quantity": 1, "unitPrice": 200.0}]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(cn_status, StatusCode::OK);
    assert_eq!(cn["kind"], "credit_note");
    assert_eq!(cn["reference"], "CN-0001");
    assert_eq!(cn["total_minor"], 21_000);

    // INV-1 balance is now 1050 - 210 = 840 AED (84_000 minor)
    let (_, inv1_after_cn) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/v1/organizations/1/documents/{}", inv1_id))
                    .header("authorization", format!("Bearer {}", token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(inv1_after_cn["balance_due_minor"], 84_000);
    assert_eq!(inv1_after_cn["status"], "partially_paid");

    // Multi-invoice payment allocation: receive AED 1500, allocate 840 to INV-1 & 525 to INV-2, leaving 135 unapplied
    let (alloc_status, alloc_res) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/payments/allocate")
                    .header("authorization", format!("Bearer {}", token))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "client_id": 1,
                            "total_amount": 1500.0,
                            "payment_date": "2026-12-01",
                            "method": "Bank Transfer",
                            "notes": "Lump sum transfer",
                            "allocations": [
                                { "invoice_id": inv1_id, "amount": 840.0 },
                                { "invoice_id": inv2_id, "amount": 525.0 }
                            ]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(alloc_status, StatusCode::OK);
    assert_eq!(alloc_res["allocated_minor"], 136_500);
    assert_eq!(alloc_res["unapplied_minor"], 13_500);
    let first_pay_id = alloc_res["payments"][0]["payment_id"].as_i64().unwrap();

    // Fetch allocations by payment_id -> returns both invoices in payment group
    let (list_status, list_allocs) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!(
                        "/api/v1/organizations/1/payments/{}/allocations",
                        first_pay_id
                    ))
                    .header("authorization", format!("Bearer {}", token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(list_status, StatusCode::OK);
    assert_eq!(list_allocs["allocations"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn test_uae_vat_201_per_line_categories_and_accounting_exports() {
    let (state, token) = setup_phase3_db().await;
    let app = create_router(state.clone());

    // B2B Invoice with mixed UAE VAT categories:
    // Line 1: Standard 5% AED 1,000 -> VAT 50
    // Line 2: Zero-rated AED 500 -> VAT 0
    // Line 3: Exempt AED 300 -> VAT 0
    // Line 4: Reverse Charge AED 200 -> Output VAT 0
    let (status, inv) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/documents")
                    .header("authorization", format!("Bearer {}", token))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "kind": "invoice",
                            "client_id": 1,
                            "recipient": "Emirates Build Co",
                            "status": "approved",
                            "issue_date": "2026-12-05",
                            "currency": "AED",
                            "tax_percent": 5.0,
                            "items": [
                                {"description": "Consulting", "quantity": 1, "unitPrice": 1000.0, "taxCategory": "standard", "taxRate": 5.0},
                                {"description": "Export SaaS", "quantity": 1, "unitPrice": 500.0, "taxCategory": "zero_rated", "taxRate": 0.0},
                                {"description": "Residential Lease", "quantity": 1, "unitPrice": 300.0, "taxCategory": "exempt"},
                                {"description": "Imported Service", "quantity": 1, "unitPrice": 200.0, "taxCategory": "reverse_charge"}
                            ]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(inv["subtotal_minor"], 200_000);
    assert_eq!(inv["tax_amount_minor"], 5_000);
    assert_eq!(inv["total_minor"], 205_000);

    // Supplier + Purchase bill with AED 25 Input VAT (525 total)
    let (_, sup) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/suppliers")
                    .header("authorization", format!("Bearer {}", token))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({ "name": "Gulf Materials LLC", "tax_id": "100555666700003" })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    let sup_id = sup["id"].as_i64().unwrap();

    let (bill_status, _) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/organizations/1/suppliers/{}/bills",
                        sup_id
                    ))
                    .header("authorization", format!("Bearer {}", token))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "entry_date": "2026-12-05",
                            "amount_minor": 52_500,
                            "tax_minor": 2_500,
                            "tax_rate": 5.0,
                            "tax_category": "standard",
                            "note": "Server hosting"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(bill_status, StatusCode::CREATED);

    // UAE VAT 201 Tax Summary report
    let (vat_status, vat_report) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/organizations/1/reports/tax-summary?date_from=2026-12-01&date_to=2026-12-31")
                    .header("authorization", format!("Bearer {}", token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(vat_status, StatusCode::OK);
    assert_eq!(
        vat_report["vat_201"]["standard_rated_supplies_minor"],
        100_000
    );
    assert_eq!(vat_report["vat_201"]["standard_rated_vat_minor"], 5_000);
    assert_eq!(vat_report["vat_201"]["zero_rated_supplies_minor"], 50_000);
    assert_eq!(vat_report["vat_201"]["exempt_supplies_minor"], 30_000);
    assert_eq!(
        vat_report["vat_201"]["reverse_charge_supplies_minor"],
        20_000
    );
    assert_eq!(vat_report["vat_201"]["recoverable_input_vat_minor"], 2_500);
    assert_eq!(vat_report["vat_201"]["net_vat_payable_minor"], 2_500);

    // Xero, QuickBooks, B2B Tally XML, Purchases, Invoices CSVs
    for (uri, expected_snippet) in [
        (
            "/api/v1/organizations/1/exports/accounting/xero?date_from=2026-12-01&date_to=2026-12-31",
            "Output VAT (5%)",
        ),
        (
            "/api/v1/organizations/1/exports/accounting/quickbooks?date_from=2026-12-01&date_to=2026-12-31",
            "5% SR",
        ),
        (
            "/api/v1/organizations/1/exports/accounting/tally?date_from=2026-12-01&date_to=2026-12-31",
            "Output VAT 5%",
        ),
        ("/api/v1/organizations/1/invoices/export", "Customer TRN"),
        ("/api/v1/organizations/1/purchases/export", "Supplier TRN"),
    ] {
        let req = Request::builder()
            .method("GET")
            .uri(uri)
            .header("authorization", format!("Bearer {}", token))
            .body(Body::empty())
            .unwrap();
        let (st, _hdrs, bytes) = read_response(app.clone().oneshot(req).await.unwrap()).await;
        assert_eq!(st, StatusCode::OK, "Export failed for {}", uri);
        let text = String::from_utf8(bytes).unwrap();
        assert!(
            text.contains(expected_snippet),
            "Expected '{}' in {} output: {}",
            expected_snippet,
            uri,
            text
        );
    }
}

#[tokio::test]
async fn archived_supplier_search_is_paginated_and_tenant_scoped() {
    let (state, token) = setup_phase3_db().await;
    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name) VALUES (2, 'other', 'Other')",
        (),
    )
    .await
    .unwrap();
    conn.execute("WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 105) INSERT INTO suppliers (org_id, name, archived_at) SELECT 1, printf('Archived %03d', x), '2026-01-01' FROM n", ()).await.unwrap();
    conn.execute("INSERT INTO suppliers (org_id, name, archived_at) VALUES (1, 'Needle Co', '2026-01-01'), (2, 'Needle Secret', '2026-01-01'), (1, 'Needle Active', NULL)", ()).await.unwrap();
    let get = |query: &str| {
        Request::builder()
            .method("GET")
            .uri(format!(
                "/api/v1/organizations/1/suppliers/archived?{query}"
            ))
            .header("Authorization", format!("Bearer {token}"))
            .body(Body::empty())
            .unwrap()
    };
    let app = create_router(state);
    let (status, first) = read_json(app.clone().oneshot(get("offset=0")).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(first.as_array().unwrap().len(), 101);
    let (_, next) = read_json(app.clone().oneshot(get("offset=100")).await.unwrap()).await;
    assert_eq!(next.as_array().unwrap().len(), 6);
    let (_, search) = read_json(app.oneshot(get("q=Needle")).await.unwrap()).await;
    assert_eq!(search.as_array().unwrap().len(), 1);
    assert_eq!(search[0]["name"], "Needle Co");
}

#[tokio::test]
async fn multi_tenant_email_settings_and_test_endpoint_enforce_isolation_and_audit_redaction() {
    let (state, token) = setup_phase3_db().await;
    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name) VALUES (2, 'tenant-two', 'Tenant Two')",
        (),
    )
    .await
    .unwrap();
    let app = create_router(state.clone());

    // 0. Test email in platform mode (dev sandbox) succeeds and records last_test_sent_at
    let platform_test_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/email-settings/test")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "recipient_email": "qa@org1.ae" }).to_string(),
        ))
        .unwrap();
    let (status, platform_test_res) =
        read_json(app.clone().oneshot(platform_test_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(platform_test_res["ok"], true);
    assert_eq!(platform_test_res["provider"], "dev_sandbox");

    let get_verified = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/email-settings")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, verified_res) = read_json(app.clone().oneshot(get_verified).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(verified_res["provider_verified"], true);

    // 1. Configure Custom Resend for Org 1 (invalidates prior verification status)
    let secret_key = "re_org1_super_secret_token_999";
    let req = Request::builder()
        .method("PUT")
        .uri("/api/v1/organizations/1/email-settings")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "mode": "resend",
                "from_name": "Org One Billing",
                "from_email": "billing@org1.ae",
                "reply_to": "reply@org1.ae",
                "resend_api_key": secret_key
            })
            .to_string(),
        ))
        .unwrap();
    let (status, saved) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved["mode"], "resend");
    assert_eq!(saved["has_resend_api_key"], true);
    assert_eq!(saved["provider_verified"], false);
    assert!(saved["last_test_sent_at"].is_null());
    assert!(!saved.to_string().contains(secret_key));

    // 2. Reject header injection and SSRF host
    let bad_header_req = Request::builder()
        .method("PUT")
        .uri("/api/v1/organizations/1/email-settings")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "mode": "platform",
                "from_name": "Evil\r\nBcc: leak@attacker.test"
            })
            .to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(bad_header_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    let ssrf_req = Request::builder()
        .method("PUT")
        .uri("/api/v1/organizations/1/email-settings")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "mode": "smtp",
                "from_email": "billing@org1.ae",
                "smtp_host": "169.254.169.254",
                "smtp_port": 25
            })
            .to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(ssrf_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    // 3. Send test email with Custom Resend (invalid/unreachable in test env) -> returns error without falling back to platform, and records last_test_error
    let test_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/email-settings/test")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "recipient_email": "qa@org1.ae" }).to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(test_req).await.unwrap()).await;
    assert!(status == StatusCode::SERVICE_UNAVAILABLE || status == StatusCode::BAD_GATEWAY);

    let get_req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/email-settings")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, fetched) = read_json(app.clone().oneshot(get_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(fetched["last_test_sent_at"].is_null());
    assert_eq!(fetched["provider_verified"], false);
    assert!(fetched["last_test_error"].as_str().is_some());

    // 4. Verify audit log never persisted raw secret
    let mut rows = conn
        .query(
            "SELECT payload_json FROM events WHERE org_id = 1 AND event_type = 'org.email_settings.updated'",
            (),
        )
        .await
        .unwrap();
    let mut saw_audit = false;
    while let Some(row) = rows.next().await.unwrap() {
        saw_audit = true;
        let payload: String = row.get(0).unwrap();
        assert!(!payload.contains(secret_key));
    }
    assert!(saw_audit);

    // 5. Verify Org 2 cannot read Org 1 settings (token is only member of Org 1 -> 403/404)
    let cross_req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/2/email-settings")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(cross_req).await.unwrap()).await;
    assert!(status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND);

    // 6. Reset to platform-managed email clears stored credentials
    let reset_req = Request::builder()
        .method("PUT")
        .uri("/api/v1/organizations/1/email-settings")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(json!({ "reset_to_platform": true }).to_string()))
        .unwrap();
    let (status, reset_res) = read_json(app.oneshot(reset_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(reset_res["mode"], "platform");
    assert_eq!(reset_res["has_resend_api_key"], false);
    assert_eq!(reset_res["has_smtp_password"], false);
}

#[tokio::test]
async fn email_template_overrides_preview_and_central_security_restriction() {
    let (state, token) = setup_phase3_db().await;
    let app = create_router(state);

    let list_req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/email-templates")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, list) = read_json(app.clone().oneshot(list_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        list.as_array()
            .unwrap()
            .iter()
            .any(|row| { row["template_key"] == "quotation_issued" && row["supported"] == true })
    );

    let update_req = Request::builder()
        .method("PUT")
        .uri("/api/v1/organizations/1/email-templates/quotation_issued")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "subject_template": "Quotation ready",
                "preheader_template": "Review securely",
                "message_template": "Dear customer, your quotation is ready."
            })
            .to_string(),
        ))
        .unwrap();
    let (status, updated) = read_json(app.clone().oneshot(update_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated["has_override"], true);

    let preview_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/email-templates/quotation_issued/preview")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "variables": {
                    "contact_name": "<Customer>",
                    "document_reference": "Q-001",
                    "revision_number": 2,
                    "amount": "1250.00",
                    "currency": "AED",
                    "action_url": "javascript:alert(1)"
                }
            })
            .to_string(),
        ))
        .unwrap();
    let (status, preview) = read_json(app.clone().oneshot(preview_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(preview["subject"], "Quotation ready");
    assert!(
        preview["html_body"]
            .as_str()
            .unwrap()
            .contains("&lt;Customer&gt;")
    );
    assert!(
        !preview["html_body"]
            .as_str()
            .unwrap()
            .contains("javascript:")
    );

    let central_req = Request::builder()
        .method("PUT")
        .uri("/api/v1/organizations/1/email-templates/portal_otp")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "subject_template": "Unsafe override",
                "preheader_template": "Unsafe",
                "message_template": "Unsafe"
            })
            .to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(central_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn email_template_instances_support_crud_defaults_versions_and_tenant_isolation() {
    let (state, token) = setup_phase3_db().await;
    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name) VALUES (2, 'tenant-two', 'Tenant Two')",
        (),
    )
    .await
    .unwrap();
    let app = create_router(state);

    let create_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/email-template-instances")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "name": "Standard Quotation",
                "description": "Primary quotation template",
                "purpose": "quotation",
                "compatible_document_types": ["quote"],
                "subject": "Quotation ready",
                "preheader": "Review securely",
                "message": "Your quotation is ready.",
                "cta_label": "Open quotation",
                "closing_content": "Thank you",
                "variable_refs": ["document_reference","action_url"]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, created) = read_json(app.clone().oneshot(create_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let template_id = created["id"].as_i64().unwrap();

    let duplicate_req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/email-template-instances/{template_id}/duplicate"
        ))
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({"name": "Duplicate Quotation"}).to_string(),
        ))
        .unwrap();
    let (status, duplicate) = read_json(app.clone().oneshot(duplicate_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let duplicate_id = duplicate["id"].as_i64().unwrap();

    let update_req = Request::builder()
        .method("PUT")
        .uri(format!(
            "/api/v1/organizations/1/email-template-instances/{template_id}"
        ))
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "subject": "Quotation revision ready",
                "preheader": "A revised quotation is ready",
                "message": "Your revised quotation is ready.",
                "expected_version": 1
            })
            .to_string(),
        ))
        .unwrap();
    let (status, updated) = read_json(app.clone().oneshot(update_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(updated["current_version_id"].as_i64().is_some());

    let stale_update_req = Request::builder()
        .method("PUT")
        .uri(format!(
            "/api/v1/organizations/1/email-template-instances/{template_id}"
        ))
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({"subject": "Stale", "expected_version": 1}).to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(stale_update_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::CONFLICT);

    let default_req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/email-template-instances/{template_id}/default"
        ))
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(json!({"template_id": template_id}).to_string()))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(default_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    let list_req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/email-template-instances")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, list) = read_json(app.clone().oneshot(list_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let items = list.as_array().unwrap();
    let custom = items
        .iter()
        .find(|item| item["id"].as_i64() == Some(template_id))
        .unwrap();
    assert_eq!(custom["is_default"], json!(1));
    let system = items
        .iter()
        .find(|item| item["system_template_key"] == "quotation_issued")
        .unwrap();
    assert_eq!(system["is_default"], json!(0));

    let archive_req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/email-template-instances/{duplicate_id}/archive"
        ))
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, archived) = read_json(app.clone().oneshot(archive_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(archived["status"], "archived");

    let restore_req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/email-template-instances/{duplicate_id}/restore"
        ))
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, restored) = read_json(app.clone().oneshot(restore_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(restored["status"], "active");

    let archive_again_req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/email-template-instances/{duplicate_id}/archive"
        ))
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(archive_again_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    let delete_req = Request::builder()
        .method("DELETE")
        .uri(format!(
            "/api/v1/organizations/1/email-template-instances/{duplicate_id}"
        ))
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(delete_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    let cross_tenant_req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/2/email-template-instances")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(cross_tenant_req).await.unwrap()).await;
    assert!(status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn email_send_rejects_stale_template_version() {
    let (state, token) = setup_phase3_db().await;
    let app = create_router(state);

    let create_template_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/email-template-instances")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "name": "Versioned invoice template",
                "purpose": "billing",
                "compatible_document_types": ["invoice"],
                "subject": "Invoice ready",
                "preheader": "Review securely",
                "message": "Your invoice is ready.",
                "variable_refs": ["document_reference", "amount"]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, template) =
        read_json(app.clone().oneshot(create_template_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let template_id = template["id"].as_i64().unwrap();
    let version_id = template["current_version_id"].as_i64().unwrap();

    let create_invoice_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "invoice",
                "client_id": 1,
                "recipient": "Emirates Build Co",
                "client_email": "tariq@emiratesbuild.ae",
                "status": "approved",
                "currency": "AED",
                "items": [{"description": "Design", "quantity": 1, "unitPrice": 1000.0}]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, invoice) = read_json(app.clone().oneshot(create_invoice_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let invoice_id = invoice["id"].as_i64().unwrap();

    let send_body = json!({
        "recipient_email": "tariq@emiratesbuild.ae",
        "subject": "Invoice ready",
        "message": "Your invoice is ready.",
        "template_id": format!("instance:{template_id}"),
        "expected_template_version": version_id
    });
    let send_req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/documents/{invoice_id}/send"
        ))
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(send_body.to_string()))
        .unwrap();
    let (status, sent) = read_json(app.clone().oneshot(send_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(sent["delivery"]["template_id"], json!(template_id));
    assert_eq!(sent["delivery"]["template_version"], json!(version_id));

    let stale_body = json!({
        "recipient_email": "tariq@emiratesbuild.ae",
        "subject": "Invoice ready",
        "message": "Your invoice is ready.",
        "template_id": format!("instance:{template_id}"),
        "expected_template_version": version_id + 99
    });
    let stale_req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/documents/{invoice_id}/send"
        ))
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(stale_body.to_string()))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(stale_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::CONFLICT);
}
