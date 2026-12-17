use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use jsonwebtoken::{EncodingKey, Header, encode};
use libsql::Value as LibsqlValue;
use rust_api::{
    auth::Claims, config::Config, migrations::migrate, routes::create_router, state::AppState,
};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

async fn setup_full_db(meta_json: &str) -> (AppState, libsql::Connection) {
    let db_path = std::env::temp_dir().join(format!("test_cap_auth_{}.db", uuid::Uuid::new_v4()));
    let db = libsql::Builder::new_local(db_path.to_str().unwrap())
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();
    migrate(&conn).await.unwrap();

    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, status) VALUES (1, 'owner', 'owner@test.local', 'Owner', 'hash', 'active')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency, business_type, meta_json) VALUES (1, 'cap-org', 'Cap Org', 'INR', 'custom', ?1)",
        [LibsqlValue::Text(meta_json.to_string())],
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 1, 'owner')",
        (),
    )
    .await
    .unwrap();

    let config = Config {
        database_url: "libsql://default.turso.io".to_string(),
        database_token: "test_token".to_string(),
        local_db_path: Some(db_path.to_str().unwrap().to_string()),
        port: 8081,
        rust_log: "info".to_string(),
        jwt_secret: "test_secret_key_for_capability_auth".to_string(),
        jwt_issuer: "solohq-api".to_string(),
        jwt_audience: "solohq-web".to_string(),
        oci_par_url: None,
        backup_encryption_key: None,
    };

    let state = AppState::new(
        Arc::new(db),
        Arc::new(config),
        Arc::new(rust_api::storage::ObjectStorage::new(None)),
    );

    (state, conn)
}

fn make_token(user_id: i64, secret: &str) -> String {
    let exp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as usize
        + 3600;
    let claims = Claims {
        sub: user_id.to_string(),
        r#type: "access".to_string(),
        iss: "solohq-api".to_string(),
        aud: "solohq-web".to_string(),
        jti: uuid::Uuid::new_v4().to_string(),
        token_version: 1,
        exp,
        iat: exp - 3600,
        sid: None,
    };
    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(secret.as_bytes()).unwrap(),
    )
    .unwrap()
}

async fn read_json(res: axum::response::Response) -> (StatusCode, Value) {
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let val = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, val)
}

async fn set_org_caps(conn: &libsql::Connection, modules: &[&str], milestone_billing: bool) {
    conn.execute("DELETE FROM org_modules WHERE org_id = 1", ())
        .await
        .unwrap();
    for m in rust_api::modules::CANONICAL_MODULE_IDS {
        let enabled = if modules.contains(&m) { 1 } else { 0 };
        conn.execute(
            "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (1, ?1, ?2)",
            [
                LibsqlValue::Text(m.to_string()),
                LibsqlValue::Integer(enabled),
            ],
        )
        .await
        .unwrap();
    }
    let meta = if milestone_billing {
        r#"{"features":{"milestone_billing":true}}"#
    } else {
        "{}"
    };
    conn.execute(
        "UPDATE orgs SET meta_json = ?1 WHERE id = 1",
        [LibsqlValue::Text(meta.to_string())],
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn test_payment_applications_and_progressive_billing_gates() {
    let (state, conn) = setup_full_db("{}").await;
    set_org_caps(
        &conn,
        &["dashboard", "clients", "projects", "invoices", "quotes"],
        false,
    )
    .await;
    let token = make_token(1, &state.config.jwt_secret);
    let app = create_router(state);

    // 1. payment_applications disabled -> list/create/convert blocked (403)
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/payment-applications")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/payment-applications/1/convert-to-invoice")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(json!({ "kind": "invoice" }).to_string()))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );

    // 2. milestone_billing false -> retention, BOQ customTable, retention-release, milestone-invoice all blocked (403)
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "invoice",
                "retention_percent": 10.0,
                "items": [{ "description": "Service", "quantity": 1.0, "unit_price": 100.0 }]
            })
            .to_string(),
        ))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "quote",
                "items_json": { "isCustomTable": true, "headers": ["Work", "Amount"], "rows": [["Item", "100"]], "amountColumnIndex": 1 }
            })
            .to_string(),
        ))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/invoices/1/retention-release")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(json!({ "kind": "invoice" }).to_string()))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/projects/1/milestones/1/invoice")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(json!({ "kind": "invoice" }).to_string()))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );

    // 3. Normal service invoice without retention/BOQ still succeeds (200)
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "invoice",
                "items": [{ "description": "Consulting", "quantity": 1.0, "unit_price": 500.0 }]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, sale_body) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK, "sale response: {:?}", sale_body);
}

#[tokio::test]
async fn test_invoice_payments_timesheets_and_payroll_gates() {
    let (state, conn) = setup_full_db("{}").await;
    set_org_caps(&conn, &["dashboard", "invoices", "employees"], false).await;
    let token = make_token(1, &state.config.jwt_secret);
    let app = create_router(state);

    // invoices=1, payments=0 -> /payments endpoints 403, /invoices/summary 200
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/payments")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );

    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/invoices/summary")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, sale_body) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK, "sale response: {:?}", sale_body);

    // employees=1, timesheets=0, payroll=0 -> both 403
    for path in [
        "/api/v1/organizations/1/timesheets",
        "/api/v1/organizations/1/payroll-runs",
        "/api/v1/organizations/1/payslips",
    ] {
        let req = Request::builder()
            .method("GET")
            .uri(path)
            .header("authorization", format!("Bearer {}", token))
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            app.clone().oneshot(req).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
    }

    // Enabling timesheets + employees unlocks /timesheets (200) while /payroll-runs stays 403
    set_org_caps(&conn, &["dashboard", "employees", "timesheets"], false).await;
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/timesheets")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, sale_body) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK, "sale response: {:?}", sale_body);

    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/payroll-runs")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn test_retail_customer_accounts_and_sales_register_gates() {
    let (state, conn) = setup_full_db("{}").await;
    // customer_accounts + clients ONLY (sales OFF)
    set_org_caps(&conn, &["dashboard", "clients", "customer_accounts"], false).await;
    conn.execute(
        "INSERT INTO clients (id, org_id, name, status) VALUES (10, 1, 'Walk In', 'Active')",
        (),
    )
    .await
    .unwrap();
    let token = make_token(1, &state.config.jwt_secret);
    let app = create_router(state);

    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/customer-accounts")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, sale_body) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK, "sale response: {:?}", sale_body);

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/customer-accounts/10/sales")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "entry_date": "2026-11-26", "amount_minor": 2500, "paid_now_minor": 2500, "method": "cash" }).to_string(),
        ))
        .unwrap();
    let (status, sale_body) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK, "sale response: {:?}", sale_body);

    // Sales register requires `sales`
    for path in [
        "/api/v1/organizations/1/sales",
        "/api/v1/organizations/1/sales/summary",
    ] {
        let req = Request::builder()
            .method("GET")
            .uri(path)
            .header("authorization", format!("Bearer {}", token))
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            app.clone().oneshot(req).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
    }

    // Disabling clients blocks customer-accounts endpoints too
    set_org_caps(&conn, &["dashboard"], false).await;
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/customer-accounts")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn test_document_delta_checks_and_historical_round_trip() {
    let (state, conn) = setup_full_db("{}").await;
    set_org_caps(
        &conn,
        &[
            "dashboard",
            "clients",
            "projects",
            "invoices",
            "quotes",
            "price_book",
            "payment_applications",
        ],
        true,
    )
    .await;
    conn.execute(
        "INSERT INTO clients (id, org_id, name, status) VALUES (10, 1, 'Alpha Client', 'Active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, status, start_date) VALUES (20, 1, 10, 'Alpha Project', 'active', '2026-11-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO items (id, org_id, name, price_minor, track_stock) VALUES (30, 1, 'Widget', 1000, 0)",
        (),
    )
    .await
    .unwrap();

    let token = make_token(1, &state.config.jwt_secret);
    let app = create_router(state);

    // Create historical invoice carrying client_id, project_id, price_book itemId, retention_percent, and payment_application_id
    let create_payload = json!({
        "kind": "invoice",
        "client_id": 10,
        "project_id": 20,
        "retention_percent": 10.0,
        "meta_json": { "payment_application_id": 42 },
        "items": [{ "itemId": 30, "description": "Widget", "quantity": 2.0, "unitPrice": 10.0 }]
    });
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(create_payload.to_string()))
        .unwrap();
    let (status, doc) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let doc_id = doc["id"].as_i64().unwrap();

    // Now turn OFF projects, price_book, payment_applications, milestone_billing
    set_org_caps(
        &conn,
        &["dashboard", "clients", "invoices", "quotes"],
        false,
    )
    .await;

    // Historical GET + round-trip update of notes keeping existing fields unchanged -> 200
    let req = Request::builder()
        .method("PUT")
        .uri(format!("/api/v1/organizations/1/documents/{}", doc_id))
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "invoice",
                "client_id": 10,
                "project_id": 20,
                "retention_percent": 10.0,
                "notes": "Historical update allowed",
                "meta_json": { "payment_application_id": 42 },
                "items": [{ "itemId": 30, "description": "Widget", "quantity": 2.0, "unitPrice": 10.0 }]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, sale_body) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK, "sale response: {:?}", sale_body);

    // Adding a new project link or price_book item on a new invoice -> 403
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "invoice",
                "project_id": 20,
                "items": [{ "description": "Work", "quantity": 1.0, "unitPrice": 100.0 }]
            })
            .to_string(),
        ))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "invoice",
                "items": [{ "itemId": 30, "description": "Widget", "quantity": 1.0, "unitPrice": 10.0 }]
            })
            .to_string(),
        ))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn test_document_template_capability_guards() {
    let (state, conn) = setup_full_db("{}").await;
    set_org_caps(&conn, &["dashboard", "invoices"], false).await;
    let token = make_token(1, &state.config.jwt_secret);
    let app = create_router(state);

    // Quote template refused when quotes is disabled (403)
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/document-templates")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "kind": "quote", "name": "Q1", "schema": { "version": 2, "kind": "quote", "rows": [] } }).to_string(),
        ))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );

    // IPC payment app template refused when payment_applications is disabled (403)
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/document-templates")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "kind": "invoice", "name": "IPC", "schema": { "version": 2, "kind": "ipc_payment_app", "rows": [] } }).to_string(),
        ))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );

    // Progressive waterfall template refused without projects + milestone_billing (403)
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/document-templates")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "invoice",
                "name": "Retention Invoice",
                "schema": {
                    "version": 2,
                    "kind": "tax_invoice",
                    "rows": [{
                        "id": "r1",
                        "columns": [{
                            "id": "c1",
                            "block": {
                                "type": "waterfall_totals",
                                "id": "w1",
                                "items": [{ "id": "ret", "label": "Retention", "kind": "retention", "visible": true }]
                            }
                        }]
                    }]
                }
            })
            .to_string(),
        ))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );

    // Standard tax_invoice template allowed (200)
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/document-templates")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "kind": "invoice", "name": "Standard", "schema": { "version": 2, "kind": "tax_invoice", "rows": [] } }).to_string(),
        ))
        .unwrap();
    let (status, sale_body) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK, "sale response: {:?}", sale_body);

    // Receipt template refused when sales/customer_accounts/payments are disabled (403)
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/document-templates")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "kind": "receipt", "name": "R1", "schema": { "version": 2, "kind": "sales_receipt", "rows": [] } }).to_string(),
        ))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );

    // Retail org with sales + customer_accounts enabled can create & list receipt templates (even without quotes/invoices)
    set_org_caps(
        &conn,
        &["dashboard", "clients", "customer_accounts", "sales"],
        false,
    )
    .await;
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/document-templates")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "receipt",
                "name": "Standard Sales Receipt",
                "schema": { "version": 2, "kind": "sales_receipt", "rows": [] },
                "is_default": true
            })
            .to_string(),
        ))
        .unwrap();
    let (receipt_status, receipt_body) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(
        receipt_status,
        StatusCode::OK,
        "receipt create: {:?}",
        receipt_body
    );
    assert_eq!(receipt_body["kind"], "receipt");
    assert_eq!(receipt_body["is_default"], true);

    // Retail org is refused saving a G702 / progress invoice template schema (403)
    let g702_payload = json!({
        "kind": "invoice",
        "name": "G702 IPC Portrait",
        "schema": {
            "version": 2,
            "kind": "ipc_payment_app",
            "rows": [{
                "id": "r1",
                "columns": [{
                    "id": "c1",
                    "block": {
                        "type": "waterfall_totals",
                        "id": "w1",
                        "items": [
                            { "id": "ret", "label": "Less: retention", "kind": "retention", "visible": true },
                            { "id": "prev", "label": "Less: previous", "kind": "previously_certified", "visible": true }
                        ]
                    }
                }]
            }]
        }
    });
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/document-templates")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(g702_payload.to_string()))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );

    // Subcontractor org with payment_applications + projects + invoices + milestone_billing is allowed (200)
    set_org_caps(
        &conn,
        &[
            "dashboard",
            "clients",
            "projects",
            "quotes",
            "invoices",
            "payment_applications",
        ],
        true,
    )
    .await;
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/document-templates")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(g702_payload.to_string()))
        .unwrap();
    let (g702_status, g702_body) = read_json(app.oneshot(req).await.unwrap()).await;
    assert_eq!(g702_status, StatusCode::OK, "g702 create: {:?}", g702_body);
    assert_eq!(g702_body["kind"], "invoice");
}

#[tokio::test]
async fn test_role_module_and_membership_changes_apply_with_same_token() {
    let (state, conn) = setup_full_db("{}").await;
    set_org_caps(&conn, &["dashboard", "clients"], false).await;
    let token = make_token(1, &state.config.jwt_secret);
    let app = create_router(state);

    let create_client = || {
        Request::builder()
            .method("POST")
            .uri("/api/v1/organizations/1/clients")
            .header("authorization", format!("Bearer {}", token))
            .header("content-type", "application/json")
            .body(Body::from(
                json!({ "name": "Live Authorization Client" }).to_string(),
            ))
            .unwrap()
    };
    assert_eq!(
        app.clone().oneshot(create_client()).await.unwrap().status(),
        StatusCode::OK
    );

    conn.execute(
        "UPDATE org_members SET role = 'viewer' WHERE org_id = 1 AND user_id = 1",
        (),
    )
    .await
    .unwrap();
    assert_eq!(
        app.clone().oneshot(create_client()).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );

    conn.execute(
        "UPDATE org_members SET role = 'owner' WHERE org_id = 1 AND user_id = 1",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "UPDATE org_modules SET enabled = 0 WHERE org_id = 1 AND module_id = 'clients'",
        (),
    )
    .await
    .unwrap();
    let list_clients = || {
        Request::builder()
            .method("GET")
            .uri("/api/v1/organizations/1/clients")
            .header("authorization", format!("Bearer {}", token))
            .body(Body::empty())
            .unwrap()
    };
    assert_eq!(
        app.clone().oneshot(list_clients()).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );

    conn.execute(
        "UPDATE org_modules SET enabled = 1 WHERE org_id = 1 AND module_id = 'clients'",
        (),
    )
    .await
    .unwrap();
    assert_eq!(
        app.clone().oneshot(list_clients()).await.unwrap().status(),
        StatusCode::OK
    );

    conn.execute(
        "DELETE FROM org_members WHERE org_id = 1 AND user_id = 1",
        (),
    )
    .await
    .unwrap();
    assert_eq!(
        app.oneshot(list_clients()).await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn test_api_key_scope_enforced_on_require_any_module_credit_check() {
    let (state, conn) = setup_full_db("{}").await;
    set_org_caps(
        &conn,
        &["dashboard", "clients", "sales", "customer_accounts"],
        false,
    )
    .await;
    conn.execute(
        "INSERT INTO clients (id, org_id, name) VALUES (1, 1, 'Credit Check Client')",
        (),
    )
    .await
    .unwrap();

    let clients_only_key = rust_api::db::apikeys::create_api_key(
        &conn,
        1,
        1,
        rust_api::db::apikeys::ApiKeyPayload {
            name: "clients-only".to_string(),
            scopes: vec!["clients:read".to_string()],
            expires_in_days: None,
        },
    )
    .await
    .unwrap();
    let clients_only_token = clients_only_key["api_key"].as_str().unwrap().to_string();

    let scoped_key = rust_api::db::apikeys::create_api_key(
        &conn,
        1,
        1,
        rust_api::db::apikeys::ApiKeyPayload {
            name: "credit-reader".to_string(),
            scopes: vec![
                "clients:read".to_string(),
                "customer_accounts:read".to_string(),
            ],
            expires_in_days: None,
        },
    )
    .await
    .unwrap();
    let scoped_token = scoped_key["api_key"].as_str().unwrap().to_string();

    let app = create_router(state);

    let denied_req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/customer-accounts/1/credit-check")
        .header("authorization", format!("Bearer {}", clients_only_token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(denied_req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );

    let allowed_req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/customer-accounts/1/credit-check")
        .header("authorization", format!("Bearer {}", scoped_token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.oneshot(allowed_req).await.unwrap().status(),
        StatusCode::OK
    );
}
