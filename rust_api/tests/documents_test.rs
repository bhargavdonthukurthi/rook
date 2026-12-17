use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use jsonwebtoken::{EncodingKey, Header, encode};
use rust_api::{auth::Claims, config::Config, routes::create_router, state::AppState};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

async fn setup_doc_test_db() -> AppState {
    let db_path = std::env::temp_dir().join(format!("test_doc_{}.db", uuid::Uuid::new_v4()));
    let db = libsql::Builder::new_local(db_path.to_str().unwrap())
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();
    let _ = conn.query("PRAGMA journal_mode = WAL", ()).await;
    let _ = conn.query("PRAGMA busy_timeout = 5000", ()).await;

    conn.execute(
        r#"CREATE TABLE users (
            id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
            email TEXT COLLATE NOCASE, display_name TEXT NOT NULL DEFAULT '', password_hash TEXT NOT NULL DEFAULT '',
            is_super_admin INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active',
            token_version INTEGER NOT NULL DEFAULT 1,
            default_org_id INTEGER, last_login_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE orgs (
            id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
            tagline TEXT, industry TEXT, address TEXT, phone TEXT, email TEXT, website TEXT, tax_id TEXT,
            registration_number TEXT, founded_year TEXT, company_size TEXT, logo_url TEXT,
            bank_details TEXT NOT NULL DEFAULT '', currency TEXT NOT NULL DEFAULT '₹', status TEXT NOT NULL DEFAULT 'active',
            quote_number_prefix TEXT NOT NULL DEFAULT 'QUO-', invoice_number_prefix TEXT NOT NULL DEFAULT 'INV-',
            next_quote_number INTEGER NOT NULL DEFAULT 1, next_invoice_number INTEGER NOT NULL DEFAULT 1,
            created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            meta_json TEXT NOT NULL DEFAULT '{"features":{"milestone_billing":true}}', business_type TEXT NOT NULL DEFAULT 'custom',
            enabled_modules TEXT NOT NULL DEFAULT '["dashboard", "projects", "clients", "quotes", "invoices", "payments", "employees", "team", "letters", "doc_stamper"]',
            plan_id TEXT NOT NULL DEFAULT 'trial'
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE org_members (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('owner','admin','member','viewer')), invited_by INTEGER,
            joined_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(org_id, user_id)
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE clients (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL,
            contact_name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
            address TEXT NOT NULL DEFAULT '', industry TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'Active',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            meta_json TEXT NOT NULL DEFAULT '{}'
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE projects (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, client_id INTEGER,
            name TEXT NOT NULL, tagline TEXT, contract_value REAL, status TEXT NOT NULL DEFAULT 'active',
            start_date TEXT, end_date TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            meta_json TEXT NOT NULL DEFAULT '{}'
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE project_milestones (
            id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '',
            billing_percentage REAL NOT NULL DEFAULT 0, amount REAL NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'Pending', invoice_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            amount_minor INTEGER NOT NULL DEFAULT 0, meta_json TEXT NOT NULL DEFAULT '{}'
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE documents (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, client_id INTEGER, project_id INTEGER,
            kind TEXT NOT NULL CHECK(kind IN ('quote','invoice','credit_note')), credited_document_id INTEGER, reference TEXT, recipient TEXT,
            client_email TEXT NOT NULL DEFAULT '', client_address TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'draft',
            issue_date TEXT, due_date TEXT, notes TEXT NOT NULL DEFAULT '', tax_percent REAL NOT NULL DEFAULT 0,
            items_json TEXT NOT NULL DEFAULT '[]', total REAL NOT NULL DEFAULT 0, total_minor INTEGER NOT NULL DEFAULT 0, balance_due REAL NOT NULL DEFAULT 0,
            storage_key TEXT, created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT, project TEXT NOT NULL DEFAULT '', payment_terms TEXT NOT NULL DEFAULT '',
            bank_details TEXT NOT NULL DEFAULT '', pdf_layout TEXT NOT NULL DEFAULT 'letterhead',
            retention_percent REAL NOT NULL DEFAULT 0, retention_amount REAL NOT NULL DEFAULT 0,
            retention_release_date TEXT, retention_status TEXT NOT NULL DEFAULT 'held',
            meta_json TEXT NOT NULL DEFAULT '{}'
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE events (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, event_type TEXT NOT NULL,
            entity_type TEXT, entity_id INTEGER, payload_json TEXT NOT NULL DEFAULT '{}',
            created_by_user_id INTEGER, ip_address TEXT, user_agent TEXT,
            request_id TEXT, correlation_id TEXT, actor_type TEXT NOT NULL DEFAULT 'legacy_unknown',
            session_id TEXT, source TEXT NOT NULL DEFAULT 'legacy',
            category TEXT NOT NULL DEFAULT 'legacy', outcome TEXT NOT NULL DEFAULT 'unknown',
            changes_json TEXT, schema_version INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE IF NOT EXISTS legal_holds (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            org_id INTEGER NOT NULL,
            resource_type TEXT NOT NULL,
            resource_id INTEGER,
            scope TEXT NOT NULL DEFAULT 'record',
            reason TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'active',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            created_by_user_id INTEGER NOT NULL,
            released_at TEXT,
            released_by_user_id INTEGER,
            release_reason TEXT
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE IF NOT EXISTS storage_deletion_intents (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            org_id INTEGER NOT NULL,
            object_key TEXT NOT NULL,
            reason TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            attempts INTEGER NOT NULL DEFAULT 0,
            last_error TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            completed_at TEXT
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE invoice_payments (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, invoice_id INTEGER NOT NULL,
            amount REAL NOT NULL, amount_minor INTEGER NOT NULL DEFAULT 0, payment_date TEXT NOT NULL DEFAULT (datetime('now')),
            method TEXT NOT NULL DEFAULT 'Bank Transfer', notes TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "ALTER TABLE invoice_payments ADD COLUMN archived_at TEXT",
        (),
    )
    .await
    .unwrap();
    // Seed users
    // User 1: Owner of Org 1
    conn.execute(
        "INSERT INTO users (id, username, email, is_super_admin, status) VALUES (1, 'owner_u', 'owner@example.com', 0, 'active')",
        (),
    )
    .await
    .unwrap();

    // User 2: Viewer of Org 1
    conn.execute(
        "INSERT INTO users (id, username, email, is_super_admin, status) VALUES (2, 'viewer_u', 'viewer@example.com', 0, 'active')",
        (),
    )
    .await
    .unwrap();

    // Seed Orgs
    // Org 1: Active
    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, plan_id) VALUES (1, 'org1', 'Org One', 'active', 'pro')",
        (),
    )
    .await
    .unwrap();

    // Org 2: Active
    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, plan_id) VALUES (2, 'org2', 'Org Two', 'active', 'pro')",
        (),
    )
    .await
    .unwrap();

    // Memberships
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 1, 'owner')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 2, 'viewer')",
        (),
    )
    .await
    .unwrap();

    // Seed Client in Org 1
    conn.execute(
        "INSERT INTO clients (id, org_id, name, contact_name, email, address) VALUES (10, 1, 'Acme Industries', 'Alice', 'alice@acme.com', '100 Acme Way')",
        (),
    )
    .await
    .unwrap();

    // Seed Client in Org 2 (cross-tenant)
    conn.execute(
        "INSERT INTO clients (id, org_id, name, contact_name, email, address) VALUES (20, 2, 'Foreign Client', 'Bob', 'bob@foreign.com', '200 Foreign Rd')",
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
        oci_par_url: None,
        backup_encryption_key: None,
    };

    AppState::new(
        Arc::new(db),
        Arc::new(config),
        Arc::new(rust_api::storage::ObjectStorage::new(None)),
    )
}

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

#[tokio::test]
async fn test_document_create_detail_fetch_and_update() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // 1. Create Invoice with line items
    let create_payload = json!({
        "kind": "invoice",
        "client_id": 10,
        "items": [
            {
                "description": "Architectural Design",
                "quantity": 10.0,
                "unit_price": 100.0,
                "type": "standard"
            },
            {
                "description": "Permit Flat Fee",
                "quantity": 1.0,
                "unit_price": 250.0,
                "type": "flatFee"
            }
        ],
        "tax_percent": 10.0,
        "notes": "Payment due in 30 days"
    });

    let create_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&create_payload).unwrap()))
        .unwrap();

    let create_resp = app.clone().oneshot(create_req).await.unwrap();
    assert_eq!(create_resp.status(), StatusCode::OK);

    let doc: Value =
        serde_json::from_slice(&create_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let doc_id = doc["id"].as_i64().unwrap();
    assert_eq!(doc["kind"], "invoice");
    assert_eq!(doc["status"], "draft");
    assert_eq!(doc["reference"], "");

    // Calculations:
    // Subtotal: 10 * 100 + 250 = 1250.00
    // Tax (10%): 125.00
    // Total: 1375.00
    assert_eq!(doc["total"], 1375.0);
    assert_eq!(doc["balance_due"], 1375.0);

    // 2. Fetch Document by ID (GET)
    let get_req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/1/documents/{}", doc_id))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let get_resp = app.clone().oneshot(get_req).await.unwrap();
    assert_eq!(get_resp.status(), StatusCode::OK);

    let fetched: Value =
        serde_json::from_slice(&get_resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(fetched["id"], doc_id);
    assert_eq!(fetched["total"], 1375.0);

    // Verify lines_json is populated as parsed JSON array
    assert!(fetched["lines_json"].is_array());
    assert_eq!(fetched["lines_json"].as_array().unwrap().len(), 2);

    // Verify client details attached
    assert!(fetched["client"].is_object());
    assert_eq!(fetched["client"]["name"], "Acme Industries");
    assert_eq!(fetched["client"]["email"], "alice@acme.com");

    // 3. Update Document (PUT)
    let update_payload = json!({
        "kind": "invoice",
        "client_id": 10,
        "items": [
            {
                "description": "Architectural Design Extended",
                "quantity": 20.0,
                "unit_price": 100.0,
                "type": "standard"
            }
        ],
        "tax_percent": 10.0,
        "notes": "Updated scope"
    });

    let update_req = Request::builder()
        .method("PUT")
        .uri(format!("/api/v1/organizations/1/documents/{}", doc_id))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&update_payload).unwrap()))
        .unwrap();

    let update_resp = app.oneshot(update_req).await.unwrap();
    assert_eq!(update_resp.status(), StatusCode::OK);

    let updated: Value =
        serde_json::from_slice(&update_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    // Subtotal: 2000.00, Tax: 200.00, Total: 2200.00
    assert_eq!(updated["total"], 2200.0);
    assert_eq!(updated["notes"], "Updated scope");
}

#[tokio::test]
async fn test_document_foreign_client_rejected() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // Try creating document in Org 1 with client 20 (belongs to Org 2)
    let payload = json!({
        "kind": "invoice",
        "client_id": 20,
        "items": []
    });

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&payload).unwrap()))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_document_status_transitions_and_events() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // 1. Create Draft Invoice
    let create_payload = json!({
        "kind": "invoice",
        "client_id": 10,
        "total": 500.0
    });
    let create_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&create_payload).unwrap()))
        .unwrap();

    let create_resp = app.clone().oneshot(create_req).await.unwrap();
    let doc: Value =
        serde_json::from_slice(&create_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let doc_id = doc["id"].as_i64().unwrap();
    assert_eq!(doc["status"], "draft");

    // 2. Query transitions endpoint
    let trans_req = Request::builder()
        .method("GET")
        .uri(format!(
            "/api/v1/organizations/1/documents/{}/transitions",
            doc_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let trans_resp = app.clone().oneshot(trans_req).await.unwrap();
    assert_eq!(trans_resp.status(), StatusCode::OK);
    let trans_body: Value =
        serde_json::from_slice(&trans_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let allowed = trans_body["allowed"].as_array().unwrap();
    assert!(allowed.contains(&json!("open")));
    assert!(allowed.contains(&json!("approved")));

    // 3. Transition: draft -> open (PUT /status)
    let open_req = Request::builder()
        .method("PUT")
        .uri(format!(
            "/api/v1/organizations/1/documents/{}/status",
            doc_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"status": "open"})).unwrap(),
        ))
        .unwrap();

    let open_resp = app.clone().oneshot(open_req).await.unwrap();
    assert_eq!(open_resp.status(), StatusCode::OK);
    let open_body: Value =
        serde_json::from_slice(&open_resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(open_body["status"], "open");

    // 4. Transition: open -> approved (PATCH /status)
    let approve_req = Request::builder()
        .method("PATCH")
        .uri(format!(
            "/api/v1/organizations/1/documents/{}/status",
            doc_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"status": "approved"})).unwrap(),
        ))
        .unwrap();

    let approve_resp = app.clone().oneshot(approve_req).await.unwrap();
    assert_eq!(approve_resp.status(), StatusCode::OK);
    let approve_body: Value =
        serde_json::from_slice(&approve_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(approve_body["status"], "approved");

    // 5. Invalid transition: approved -> draft directly (returns 422)
    let invalid_req = Request::builder()
        .method("PUT")
        .uri(format!(
            "/api/v1/organizations/1/documents/{}/status",
            doc_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"status": "draft"})).unwrap(),
        ))
        .unwrap();

    let invalid_resp = app.clone().oneshot(invalid_req).await.unwrap();
    assert_eq!(invalid_resp.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // 6. Void invoice: approved -> void
    let void_req = Request::builder()
        .method("PUT")
        .uri(format!(
            "/api/v1/organizations/1/documents/{}/status",
            doc_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"status": "void"})).unwrap(),
        ))
        .unwrap();

    let void_resp = app.clone().oneshot(void_req).await.unwrap();
    assert_eq!(void_resp.status(), StatusCode::OK);
    let void_body: Value =
        serde_json::from_slice(&void_resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(void_body["status"], "void");
    assert_eq!(void_body["balance_due"], 0.0);

    // 7. Verify events recorded in database
    let mut rows = state
        .query(
            "SELECT event_type, payload_json FROM events WHERE org_id = 1 AND entity_type = 'documents' ORDER BY id ASC",
            (),
        )
        .await
        .unwrap();

    let mut events = Vec::new();
    while let Some(row) = rows.next().await.unwrap() {
        let et: String = row.get(0).unwrap();
        events.push(et);
    }
    assert!(events.contains(&"document.created".to_string()));
    assert!(events.contains(&"document.status_changed".to_string()));
    assert!(events.contains(&"document.voided".to_string()));
}

#[tokio::test]
async fn test_document_status_viewer_forbidden() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let owner_token = create_token("1");
    let viewer_token = create_token("2");

    // Owner creates invoice
    let create_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("Authorization", format!("Bearer {}", owner_token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "kind": "invoice",
                "client_id": 10
            }))
            .unwrap(),
        ))
        .unwrap();

    let create_resp = app.clone().oneshot(create_req).await.unwrap();
    let doc: Value =
        serde_json::from_slice(&create_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let doc_id = doc["id"].as_i64().unwrap();

    // Viewer tries to update status -> 403 Forbidden
    let status_req = Request::builder()
        .method("PUT")
        .uri(format!(
            "/api/v1/organizations/1/documents/{}/status",
            doc_id
        ))
        .header("Authorization", format!("Bearer {}", viewer_token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"status": "open"})).unwrap(),
        ))
        .unwrap();

    let status_resp = app.oneshot(status_req).await.unwrap();
    assert_eq!(status_resp.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn test_quote_conversion_to_invoice() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // 1. Create Quote
    let quote_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "kind": "quote",
                "client_id": 10,
                "items": [
                    {
                        "description": "Consulting Services",
                        "quantity": 5.0,
                        "unit_price": 200.0,
                        "type": "standard"
                    }
                ],
                "tax_percent": 5.0
            }))
            .unwrap(),
        ))
        .unwrap();

    let quote_resp = app.clone().oneshot(quote_req).await.unwrap();
    let quote_doc: Value =
        serde_json::from_slice(&quote_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let quote_id = quote_doc["id"].as_i64().unwrap();
    assert_eq!(quote_doc["kind"], "quote");
    assert_eq!(quote_doc["status"], "draft");
    assert_eq!(quote_doc["total"], 1050.0);

    // 2. Approve Quote
    let approve_req = Request::builder()
        .method("PUT")
        .uri(format!(
            "/api/v1/organizations/1/documents/{}/status",
            quote_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"status": "approved"})).unwrap(),
        ))
        .unwrap();

    let approve_resp = app.clone().oneshot(approve_req).await.unwrap();
    assert_eq!(approve_resp.status(), StatusCode::OK);

    // 3. Convert Quote to Invoice
    let convert_payload = json!({
        "kind": "invoice",
        "client_id": 10,
        "items": [
            {
                "description": "Consulting Services",
                "quantity": 5.0,
                "unit_price": 200.0,
                "type": "standard"
            }
        ],
        "tax_percent": 5.0
    });

    let convert_req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/quotes/{}/convert-to-invoice",
            quote_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&convert_payload).unwrap()))
        .unwrap();

    let convert_resp = app.clone().oneshot(convert_req).await.unwrap();
    assert_eq!(convert_resp.status(), StatusCode::OK);

    let convert_body: Value =
        serde_json::from_slice(&convert_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();

    assert_eq!(convert_body["invoice"]["kind"], "invoice");
    assert_eq!(convert_body["invoice"]["total"], 1050.0);
    assert_eq!(convert_body["quote"]["status"], "approved");

    // Also test calling via /documents/{id}/convert-to-invoice
    let convert2_req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/documents/{}/convert-to-invoice",
            quote_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&convert_payload).unwrap()))
        .unwrap();

    let convert2_resp = app.oneshot(convert2_req).await.unwrap();
    assert_eq!(convert2_resp.status(), StatusCode::OK);
}

#[tokio::test]
async fn test_documents_route_missing_kind_query_returns_422() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/documents")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body: Value =
        serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(body["detail"], "kind must be quote or invoice");
}

#[tokio::test]
async fn test_document_fields_persisted_in_database() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    let payload = json!({
        "kind": "quote",
        "client_id": 10,
        "project": "Metropolis Tower",
        "payment_terms": "Net 45",
        "bank_details": "IBAN123456789",
        "pdf_layout": "modern_clean",
        "retention_percent": 5.0,
        "retention_status": "held",
        "items": [
            {
                "description": "Steel Structural Design",
                "quantity": 1.0,
                "unit_price": 10000.0,
                "type": "standard"
            }
        ]
    });

    let create_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&payload).unwrap()))
        .unwrap();

    let create_resp = app.clone().oneshot(create_req).await.unwrap();
    assert_eq!(create_resp.status(), StatusCode::OK);
    let doc: Value =
        serde_json::from_slice(&create_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let doc_id = doc["id"].as_i64().unwrap();

    // Verify fields in API response
    assert_eq!(doc["project"], "Metropolis Tower");
    assert_eq!(doc["payment_terms"], "Net 45");
    assert_eq!(doc["bank_details"], "IBAN123456789");
    assert_eq!(doc["pdf_layout"], "modern_clean");
    assert_eq!(doc["retention_percent"], 5.0);

    // Verify directly in SQLite
    {
        let mut rows = state
            .query(
                "SELECT project, payment_terms, bank_details, pdf_layout, retention_percent FROM documents WHERE id = 1",
                (),
            )
            .await
            .unwrap();
        let row = rows.next().await.unwrap().unwrap();
        let proj: String = row.get(0).unwrap();
        let pt: String = row.get(1).unwrap();
        let bd: String = row.get(2).unwrap();
        let pl: String = row.get(3).unwrap();
        let rp: f64 = row.get(4).unwrap();

        assert_eq!(proj, "Metropolis Tower");
        assert_eq!(pt, "Net 45");
        assert_eq!(bd, "IBAN123456789");
        assert_eq!(pl, "modern_clean");
        assert_eq!(rp, 5.0);
    }

    // Update with modified fields
    let update_payload = json!({
        "kind": "quote",
        "client_id": 10,
        "project": "Metropolis Tower Phase 2",
        "payment_terms": "Due on Receipt",
        "bank_details": "IBAN987654321",
        "pdf_layout": "executive",
        "retention_percent": 10.0,
        "items": [
            {
                "description": "Steel Structural Design",
                "quantity": 1.0,
                "unit_price": 10000.0,
                "type": "standard"
            }
        ]
    });

    let update_req = Request::builder()
        .method("PUT")
        .uri(format!("/api/v1/organizations/1/documents/{}", doc_id))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&update_payload).unwrap()))
        .unwrap();

    let update_resp = app.oneshot(update_req).await.unwrap();
    let status = update_resp.status();
    let body = update_resp.into_body().collect().await.unwrap().to_bytes();
    if status != StatusCode::OK {
        panic!(
            "UPDATE FAILED with status {}: {}",
            status,
            String::from_utf8_lossy(&body)
        );
    }
    let updated: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(updated["project"], "Metropolis Tower Phase 2");
    assert_eq!(updated["payment_terms"], "Due on Receipt");
    assert_eq!(updated["bank_details"], "IBAN987654321");
    assert_eq!(updated["pdf_layout"], "executive");
    assert_eq!(updated["retention_percent"], 10.0);
}

#[tokio::test]
async fn test_issued_invoice_immutability_enforced() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // 1. Create Invoice
    let payload = json!({
        "kind": "invoice",
        "client_id": 10,
        "items": [
            {"description": "Base Work", "quantity": 1.0, "unit_price": 100.0, "type": "standard"}
        ]
    });

    let create_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&payload).unwrap()))
        .unwrap();

    let create_resp = app.clone().oneshot(create_req).await.unwrap();
    let doc: Value =
        serde_json::from_slice(&create_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let doc_id = doc["id"].as_i64().unwrap();

    // 2. Approve Invoice (moves out of pre-issue statuses)
    let approve_req = Request::builder()
        .method("PUT")
        .uri(format!(
            "/api/v1/organizations/1/documents/{}/status",
            doc_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"status": "approved"})).unwrap(),
        ))
        .unwrap();

    let approve_resp = app.clone().oneshot(approve_req).await.unwrap();
    assert_eq!(approve_resp.status(), StatusCode::OK);

    // 3. Attempt to mutate line items on issued invoice -> 422
    let mutate_req = Request::builder()
        .method("PUT")
        .uri(format!("/api/v1/organizations/1/documents/{}", doc_id))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "kind": "invoice",
                "status": "approved",
                "client_id": 10,
                "items": [
                    {"description": "Tampered Work", "quantity": 5.0, "unit_price": 500.0, "type": "standard"}
                ]
            }))
            .unwrap(),
        ))
        .unwrap();

    let mutate_resp = app.oneshot(mutate_req).await.unwrap();
    assert_eq!(mutate_resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let err_body: Value =
        serde_json::from_slice(&mutate_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert!(
        err_body["detail"]
            .as_str()
            .unwrap()
            .contains("An issued invoice cannot change")
    );
}

#[tokio::test]
async fn test_paid_invoice_cannot_be_voided() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // 1. Create Invoice and approve
    let payload = json!({
        "kind": "invoice",
        "client_id": 10,
        "items": [
            {"description": "Service", "quantity": 1.0, "unit_price": 500.0, "type": "standard"}
        ]
    });

    let create_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/documents")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(serde_json::to_vec(&payload).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    let doc: Value =
        serde_json::from_slice(&create_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let doc_id = doc["id"].as_i64().unwrap();

    let _ = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!(
                    "/api/v1/organizations/1/documents/{}/status",
                    doc_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({"status": "approved"})).unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    // 2. Record partial payment in invoice_payments table
    state
        .execute(
            "INSERT INTO invoice_payments (org_id, invoice_id, amount, amount_minor) VALUES (1, ?, 250.0, 25000)",
            [libsql::Value::Integer(doc_id)],
        )
        .await
        .unwrap();

    // 3. Query transitions endpoint: allowed must NOT contain "void"
    let trans_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!(
                    "/api/v1/organizations/1/documents/{}/transitions",
                    doc_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(trans_resp.status(), StatusCode::OK);
    let trans_body: Value =
        serde_json::from_slice(&trans_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let allowed = trans_body["allowed"].as_array().unwrap();
    assert!(!allowed.contains(&json!("void")));

    // 4. Attempt to void paid invoice directly -> 422
    let void_resp = app
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!(
                    "/api/v1/organizations/1/documents/{}/status",
                    doc_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({"status": "void"})).unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(void_resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn test_payment_driven_status_cannot_be_set_manually() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // Create Draft Invoice
    let create_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/documents")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "kind": "invoice",
                        "client_id": 10
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let doc: Value =
        serde_json::from_slice(&create_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let doc_id = doc["id"].as_i64().unwrap();

    // Attempt to set status to 'paid' manually -> 422
    let req = Request::builder()
        .method("PUT")
        .uri(format!(
            "/api/v1/organizations/1/documents/{}/status",
            doc_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"status": "paid"})).unwrap(),
        ))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body: Value =
        serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(
        body["detail"],
        "Invoice paid statuses are calculated from payments"
    );
}

#[tokio::test]
async fn test_rates_only_quote_conversion_rejected() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // Create rates-only quote
    let quote_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/documents")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "kind": "quote",
                        "client_id": 10,
                        "meta_json": {
                            "quote_pricing_mode": "rates_only"
                        }
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(quote_resp.status(), StatusCode::OK);
    let quote_doc: Value =
        serde_json::from_slice(&quote_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let quote_id = quote_doc["id"].as_i64().unwrap();

    // Approve the quote
    let _ = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!(
                    "/api/v1/organizations/1/documents/{}/status",
                    quote_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({"status": "approved"})).unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    // Convert quote to invoice -> 422 rejected because rates-only mode requires line item review
    let convert_resp = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/quotes/{}/convert-to-invoice",
                    quote_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "kind": "invoice",
                        "client_id": 10
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(convert_resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body: Value =
        serde_json::from_slice(&convert_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(
        body["detail"],
        "Rates-only quotes require reviewing billed quantities and amounts in the invoice editor"
    );
}

#[tokio::test]
async fn test_rates_only_mode_not_allowed_for_invoice() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // Creating invoice with quote_pricing_mode = "rates_only" -> 422
    let resp = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/documents")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "kind": "invoice",
                        "client_id": 10,
                        "meta_json": {
                            "quote_pricing_mode": "rates_only"
                        }
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body: Value =
        serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(
        body["detail"],
        "Rates-only mode is available only for quotes"
    );
}

#[tokio::test]
async fn test_document_optimistic_concurrency_conflict_returns_409() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // 1. Create a draft invoice
    let create_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/documents")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "kind": "invoice",
                        "client_id": 10,
                        "notes": "Original notes"
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(create_resp.status(), StatusCode::OK);
    let doc: Value =
        serde_json::from_slice(&create_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let doc_id = doc["id"].as_i64().unwrap();
    let real_ts = doc["updated_at"]
        .as_str()
        .or_else(|| doc["created_at"].as_str())
        .unwrap();

    // 2. Attempt update with stale expected_updated_at -> 409
    let stale_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/organizations/1/documents/{}", doc_id))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "kind": "invoice",
                        "client_id": 10,
                        "notes": "Conflicting update",
                        "expected_updated_at": "1999-01-01 00:00:00"
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(stale_resp.status(), StatusCode::CONFLICT);
    let stale_body: Value =
        serde_json::from_slice(&stale_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(
        stale_body["detail"],
        "This document was changed by someone else. Reload it and try again."
    );

    // 3. Update with matching expected_updated_at -> 200 OK
    let match_resp = app
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/organizations/1/documents/{}", doc_id))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "kind": "invoice",
                        "client_id": 10,
                        "notes": "Successful update",
                        "expected_updated_at": real_ts
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(match_resp.status(), StatusCode::OK);
    let updated_doc: Value =
        serde_json::from_slice(&match_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(updated_doc["notes"], "Successful update");
}

#[tokio::test]
async fn test_document_kind_cannot_change_returns_422() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // Create quote
    let create_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/documents")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "kind": "quote",
                        "client_id": 10,
                        "notes": "Quote notes"
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    let doc: Value =
        serde_json::from_slice(&create_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let doc_id = doc["id"].as_i64().unwrap();

    // Attempt to update kind to invoice
    let update_resp = app
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/organizations/1/documents/{}", doc_id))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "kind": "invoice",
                        "client_id": 10,
                        "notes": "Trying to change kind"
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(update_resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body: Value =
        serde_json::from_slice(&update_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(body["detail"], "Document kind cannot change");
}

#[tokio::test]
async fn test_duplicate_reference_returns_409() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // 1. Create invoice with custom reference
    let resp1 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/documents")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "kind": "invoice",
                        "client_id": 10,
                        "reference": "INV-UNIQUE-999"
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(resp1.status(), StatusCode::OK);

    // 2. Create another invoice with identical reference -> 409 Conflict
    let resp2 = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/documents")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "kind": "invoice",
                        "client_id": 10,
                        "reference": "INV-UNIQUE-999"
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(resp2.status(), StatusCode::CONFLICT);
    let body: Value =
        serde_json::from_slice(&resp2.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(
        body["detail"],
        "Invoice number INV-UNIQUE-999 is already in use"
    );
}

#[tokio::test]
async fn test_invalid_status_transition_returns_422() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // Create draft invoice
    let create_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/documents")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "kind": "invoice",
                        "client_id": 10
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    let doc: Value =
        serde_json::from_slice(&create_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let doc_id = doc["id"].as_i64().unwrap();

    // Invalid status string
    let invalid_resp = app
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!(
                    "/api/v1/organizations/1/documents/{}/status",
                    doc_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "status": "not_a_real_status"
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(invalid_resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body: Value =
        serde_json::from_slice(&invalid_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(
        body["detail"],
        "'not_a_real_status' is not a valid invoice status"
    );
}

#[tokio::test]
async fn test_document_save_optimistic_concurrency_conflict() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    let create_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/documents")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "kind": "invoice",
                        "client_id": 10,
                        "notes": "v1"
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create_resp.status(), StatusCode::OK);
    let doc: Value =
        serde_json::from_slice(&create_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let doc_id = doc["id"].as_i64().unwrap();

    // Update with stale expected_updated_at must return 409 CONFLICT
    let conflict_resp = app
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/organizations/1/documents/{}", doc_id))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "kind": "invoice",
                        "client_id": 10,
                        "notes": "stale overwrite",
                        "expected_updated_at": "1999-01-01 00:00:00"
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(conflict_resp.status(), StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_custom_table_and_additional_tables_round_trip_and_compute_totals() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // Replicates `frontend/src/features/documents/model.ts` (`documentPayload`) sending `items: []`
    // alongside snake_case `custom_table` + `additional_tables`.
    let create_payload = json!({
        "kind": "invoice",
        "client_id": 10,
        "currency": "AED",
        "tax_percent": 5.0,
        "items": [],
        "custom_table": {
            "label": "Section 1",
            "headers": ["SN", "Scope", "Qty", "Rate", "Amount (AED)"],
            "rows": [
                ["Banner", "<<", "<<", "<<", "<<"],
                ["1", "Raft", "2", "550", "1100"],
                ["^^", "Raft extra", "1", "550", "550"]
            ],
            "amount_column_index": 4,
            "quantity_column_index": null,
            "rate_column_index": null,
            "show_subtotal": true,
            "show_total": false
        },
        "additional_tables": [
            {
                "label": "Section 2",
                "headers": ["SN", "Scope", "QTY OF BOXES", "Rate", "Amount (AED)"],
                "rows": [
                    ["1", "GI Box", "22+17", "40", "1560"]
                ],
                "amount_column_index": 4,
                "quantity_column_index": null,
                "rate_column_index": null,
                "show_subtotal": true,
                "show_total": true
            }
        ]
    });

    let create_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/documents")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(serde_json::to_vec(&create_payload).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create_resp.status(), StatusCode::OK);
    let created: Value =
        serde_json::from_slice(&create_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let doc_id = created["id"].as_i64().unwrap();

    // 1100 + 550 + 1560 = 3210 AED subtotal; + 5% VAT (160.50) = 3370.50 AED
    assert_eq!(created["total"], 3370.5);
    assert_eq!(created["balance_due"], 3370.5);

    let parse_items = |v: &Value| -> Value {
        v.as_str()
            .and_then(|s| serde_json::from_str::<Value>(s).ok())
            .unwrap_or_else(|| v.clone())
    };
    let stored_items = parse_items(&created["items_json"]);
    assert_eq!(stored_items["isCustomTable"], true);
    assert_eq!(stored_items["amountColumnIndex"], 4);
    assert_eq!(
        stored_items["additionalTables"].as_array().unwrap().len(),
        1
    );
    assert_eq!(stored_items["additionalTables"][0]["showTotal"], true);

    // Updating metadata/template while re-sending `items: []` + `custom_table` must preserve tables and totals.
    let mut update_payload = create_payload.clone();
    update_payload["notes"] = json!("Template updated");
    let update_resp = app
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/organizations/1/documents/{}", doc_id))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(serde_json::to_vec(&update_payload).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(update_resp.status(), StatusCode::OK);
    let updated: Value =
        serde_json::from_slice(&update_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(updated["notes"], "Template updated");
    assert_eq!(updated["total"], 3370.5);
    assert_eq!(updated["balance_due"], 3370.5);
    let updated_items = parse_items(&updated["items_json"]);
    assert_eq!(updated_items["isCustomTable"], true);
    assert_eq!(
        updated_items["additionalTables"].as_array().unwrap().len(),
        1
    );
}

#[tokio::test]
async fn test_draft_switches_between_standard_items_and_custom_tables_preserving_hide_headers() {
    let state = setup_doc_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // 1. Start with a standard line-item draft.
    let create_payload = json!({
        "kind": "invoice",
        "client_id": 10,
        "currency": "AED",
        "tax_percent": 0.0,
        "items": [
            { "description": "Initial scope", "quantity": 2.0, "unit_price": 100.0 }
        ]
    });
    let create_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/documents")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(serde_json::to_vec(&create_payload).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create_resp.status(), StatusCode::OK);
    let created: Value =
        serde_json::from_slice(&create_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let doc_id = created["id"].as_i64().unwrap();
    assert_eq!(created["total"], 200.0);

    // 2. Switch to multi-table BOQ mode with `hide_headers` and expression qty cell (`22+17`).
    let custom_payload = json!({
        "kind": "invoice",
        "client_id": 10,
        "currency": "AED",
        "tax_percent": 0.0,
        "items": [],
        "custom_table": {
            "label": "Table 1",
            "headers": ["SN", "Scope", "Qty", "Amount"],
            "rows": [["1", "Base", "22+17", "1,250.00"]],
            "amount_column_index": 3,
            "quantity_column_index": null,
            "rate_column_index": null,
            "hide_headers": false,
            "show_subtotal": true,
            "show_total": false
        },
        "additional_tables": [
            {
                "label": "Table 2",
                "headers": ["SN", "Scope", "Qty", "Amount"],
                "rows": [["2", "Cont", "1", "750.50"]],
                "amount_column_index": 3,
                "quantity_column_index": null,
                "rate_column_index": null,
                "hide_headers": true,
                "show_subtotal": true,
                "show_total": true
            }
        ]
    });
    let to_custom_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/organizations/1/documents/{}", doc_id))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(serde_json::to_vec(&custom_payload).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(to_custom_resp.status(), StatusCode::OK);
    let custom_doc: Value = serde_json::from_slice(
        &to_custom_resp
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    )
    .unwrap();
    assert_eq!(custom_doc["total"], 2000.5);
    let parse_items = |v: &Value| -> Value {
        v.as_str()
            .and_then(|s| serde_json::from_str::<Value>(s).ok())
            .unwrap_or_else(|| v.clone())
    };
    let custom_items = parse_items(&custom_doc["items_json"]);
    assert_eq!(custom_items["isCustomTable"], true);
    assert_eq!(custom_items["hideHeaders"], false);
    assert_eq!(custom_items["amountColumnIndex"], 3);
    assert_eq!(custom_items["additionalTables"][0]["hideHeaders"], true);
    assert_eq!(custom_items["additionalTables"][0]["amountColumnIndex"], 3);

    // 3. Switch back to standard line items.
    let standard_payload = json!({
        "kind": "invoice",
        "client_id": 10,
        "currency": "AED",
        "tax_percent": 0.0,
        "items": [
            { "description": "Standard item", "quantity": 1.0, "unit_price": 450.0 }
        ],
        "custom_table": null,
        "additional_tables": []
    });
    let to_std_resp = app
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/organizations/1/documents/{}", doc_id))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(serde_json::to_vec(&standard_payload).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(to_std_resp.status(), StatusCode::OK);
    let std_doc: Value =
        serde_json::from_slice(&to_std_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(std_doc["total"], 450.0);
    let std_items = parse_items(&std_doc["items_json"]);
    assert!(std_items.is_array());
    assert_eq!(std_items[0]["description"], "Standard item");
}

#[tokio::test]
async fn test_draft_invoice_status_issue_snapshots_org_bank_details() {
    let state = setup_doc_test_db().await;
    state
        .execute(
            "UPDATE orgs SET bank_details = 'Bank Alpha\nIBAN: AE110001' WHERE id = 1",
            (),
        )
        .await
        .unwrap();
    let app = create_router(state.clone());
    let token = create_token("1");

    // 1. Create a draft invoice without explicit bank_details override.
    let create_payload = json!({
        "kind": "invoice",
        "client_id": 10,
        "currency": "AED",
        "status": "draft",
        "bank_details": "",
        "items": [
            { "description": "Snapshot scope", "quantity": 1.0, "unit_price": 250.0 }
        ]
    });
    let create_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/documents")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(serde_json::to_vec(&create_payload).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create_resp.status(), StatusCode::OK);
    let created: Value =
        serde_json::from_slice(&create_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let doc_id = created["id"].as_i64().unwrap();
    assert_eq!(created["status"], "draft");
    assert_eq!(created["bank_details"], "");

    // 2. Issue via status transition (PATCH /status -> "approved"): snapshots org bank_details.
    let issue_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!(
                    "/api/v1/organizations/1/documents/{}/status",
                    doc_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({"status": "approved"})).unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(issue_resp.status(), StatusCode::OK);
    let issued: Value =
        serde_json::from_slice(&issue_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(issued["status"], "approved");
    assert_eq!(issued["bank_details"], "Bank Alpha\nIBAN: AE110001");

    // 3. Subsequent org bank edit does not rewrite the already-issued snapshot.
    state
        .execute(
            "UPDATE orgs SET bank_details = 'Bank Beta\nIBAN: AE220002' WHERE id = 1",
            (),
        )
        .await
        .unwrap();
    let get_resp = app
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/api/v1/organizations/1/documents/{}", doc_id))
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(get_resp.status(), StatusCode::OK);
    let fetched: Value =
        serde_json::from_slice(&get_resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(fetched["bank_details"], "Bank Alpha\nIBAN: AE110001");
}
