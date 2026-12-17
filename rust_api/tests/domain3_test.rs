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

async fn setup_domain3_test_db() -> AppState {
    let db_path = std::env::temp_dir().join(format!("test_domain3_{}.db", uuid::Uuid::new_v4()));
    let db = libsql::Builder::new_local(db_path.to_str().unwrap())
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();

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
            bank_details TEXT NOT NULL DEFAULT 'IBAN: AE1234567890', currency TEXT NOT NULL DEFAULT '₹', status TEXT NOT NULL DEFAULT 'active',
            quote_number_prefix TEXT NOT NULL DEFAULT 'QUO-', invoice_number_prefix TEXT NOT NULL DEFAULT 'INV-',
            next_quote_number INTEGER NOT NULL DEFAULT 1, next_invoice_number INTEGER NOT NULL DEFAULT 1,
            created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            meta_json TEXT NOT NULL DEFAULT '{"features":{"milestone_billing":true}}', business_type TEXT NOT NULL DEFAULT 'subcontractor',
            enabled_modules TEXT NOT NULL DEFAULT '["dashboard", "projects", "clients", "quotes", "invoices", "payments", "payment_applications", "employees", "team", "letters", "doc_stamper"]',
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
            name TEXT NOT NULL, tagline TEXT, contract_value REAL, status TEXT NOT NULL DEFAULT 'Active',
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
        r#"CREATE TABLE contracts (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, project_id INTEGER NOT NULL,
            client_id INTEGER, contract_number TEXT NOT NULL, title TEXT NOT NULL,
            contract_type TEXT NOT NULL DEFAULT 'CLIENT', billing_model TEXT NOT NULL DEFAULT 'FIXED_PRICE',
            original_value_minor INTEGER NOT NULL DEFAULT 0, revised_value_minor INTEGER NOT NULL DEFAULT 0,
            currency TEXT NOT NULL DEFAULT '₹', retention_percent REAL NOT NULL DEFAULT 0.0,
            status TEXT NOT NULL DEFAULT 'ACTIVE', start_date TEXT NOT NULL, end_date TEXT,
            payment_terms TEXT NOT NULL DEFAULT '', billing_frequency TEXT NOT NULL DEFAULT 'MONTHLY',
            notes TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE contract_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, contract_id INTEGER NOT NULL,
            item_number TEXT NOT NULL DEFAULT '', description TEXT NOT NULL,
            item_type TEXT NOT NULL DEFAULT 'FIXED', unit_of_measure TEXT NOT NULL DEFAULT 'UNITS',
            quantity REAL NOT NULL DEFAULT 1.0, unit_rate_minor INTEGER NOT NULL DEFAULT 0,
            total_amount_minor INTEGER NOT NULL DEFAULT 0, progress_percent REAL NOT NULL DEFAULT 0.0,
            billed_amount_minor INTEGER NOT NULL DEFAULT 0, retention_applicable INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'PENDING', sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE contract_change_orders (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, contract_id INTEGER NOT NULL,
            change_order_number TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
            amount_minor INTEGER NOT NULL DEFAULT 0, time_extension_days INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'PENDING', reason TEXT NOT NULL DEFAULT '',
            submitted_date TEXT, approved_date TEXT, created_by_user_id INTEGER,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE payment_applications (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, project_id INTEGER NOT NULL,
            contract_id INTEGER, application_number INTEGER NOT NULL, reference TEXT NOT NULL,
            issue_date TEXT NOT NULL, subject TEXT NOT NULL, attention TEXT,
            client_name TEXT NOT NULL, client_address TEXT, project_name TEXT NOT NULL,
            retention_percent REAL NOT NULL DEFAULT 10.0, tax_percent REAL NOT NULL DEFAULT 5.0,
            contract_total_minor INTEGER NOT NULL DEFAULT 0, previous_work_minor INTEGER NOT NULL DEFAULT 0,
            current_work_minor INTEGER NOT NULL DEFAULT 0, cumulative_work_minor INTEGER NOT NULL DEFAULT 0,
            retention_amount_minor INTEGER NOT NULL DEFAULT 0, overall_current_minor INTEGER NOT NULL DEFAULT 0,
            tax_amount_minor INTEGER NOT NULL DEFAULT 0, total_amount_minor INTEGER NOT NULL DEFAULT 0,
            currency TEXT NOT NULL DEFAULT 'AED',
            status TEXT NOT NULL DEFAULT 'submitted' CHECK(status IN ('draft', 'submitted', 'certified', 'invoiced', 'void')),
            storage_key TEXT, lines_json TEXT NOT NULL DEFAULT '[]',
            payment_terms TEXT, bank_details TEXT, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE documents (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, client_id INTEGER, project_id INTEGER,
            contract_id INTEGER, kind TEXT NOT NULL CHECK(kind IN ('quote','invoice','credit_note')), credited_document_id INTEGER, reference TEXT, recipient TEXT,
            client_email TEXT NOT NULL DEFAULT '', client_address TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'draft',
            issue_date TEXT, due_date TEXT, notes TEXT NOT NULL DEFAULT '', tax_percent REAL NOT NULL DEFAULT 0,
            items_json TEXT NOT NULL DEFAULT '[]', total REAL NOT NULL DEFAULT 0, total_minor INTEGER NOT NULL DEFAULT 0,
            balance_due REAL NOT NULL DEFAULT 0, balance_due_minor INTEGER NOT NULL DEFAULT 0,
            storage_key TEXT, created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT, project TEXT NOT NULL DEFAULT '', payment_terms TEXT NOT NULL DEFAULT '',
            bank_details TEXT NOT NULL DEFAULT '', pdf_layout TEXT NOT NULL DEFAULT 'letterhead',
            retention_percent REAL NOT NULL DEFAULT 0, retention_amount REAL NOT NULL DEFAULT 0,
            retention_amount_minor INTEGER NOT NULL DEFAULT 0,
            retention_release_date TEXT, retention_status TEXT NOT NULL DEFAULT 'held',
            meta_json TEXT NOT NULL DEFAULT '{}', currency TEXT NOT NULL DEFAULT '₹'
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
            meta_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    // Mirror archive columns from migration 72 in this minimal schema.
    for table in [
        "contracts",
        "contract_items",
        "contract_change_orders",
        "projects",
        "clients",
        "project_milestones",
        "invoice_payments",
        "documents",
    ] {
        conn.execute(
            &format!("ALTER TABLE {table} ADD COLUMN archived_at TEXT"),
            (),
        )
        .await
        .unwrap();
    }
    // Mirror Phase 1 columns/tables from migrations 17 & 76.
    for stmt in [
        "ALTER TABLE projects ADD COLUMN contract_value_minor INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE projects ADD COLUMN source_quote_id INTEGER",
        "ALTER TABLE projects ADD COLUMN currency TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE projects ADD COLUMN scope_text TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE projects ADD COLUMN lpo_reference TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE projects ADD COLUMN authorized_at TEXT",
        "ALTER TABLE projects ADD COLUMN authorized_by_user_id INTEGER",
        "ALTER TABLE contracts ADD COLUMN source_quote_id INTEGER",
        "ALTER TABLE contracts ADD COLUMN tax_percent_milli INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE contracts ADD COLUMN retention_percent_milli INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE contracts ADD COLUMN estimated_value_minor INTEGER",
        "ALTER TABLE contracts ADD COLUMN lpo_cap_minor INTEGER",
        "ALTER TABLE contracts ADD COLUMN authorization_method TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE contracts ADD COLUMN authorization_ref TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE contracts ADD COLUMN authorized_at TEXT",
        "ALTER TABLE contracts ADD COLUMN authorized_by_user_id INTEGER",
        "ALTER TABLE contracts ADD COLUMN signed_at TEXT",
        "ALTER TABLE contracts ADD COLUMN signed_by_user_id INTEGER",
        "ALTER TABLE contracts ADD COLUMN signed_attachment_id INTEGER",
        "ALTER TABLE contracts ADD COLUMN lump_sum_billing_source TEXT NOT NULL DEFAULT 'MILESTONES'",
        "ALTER TABLE contract_change_orders ADD COLUMN budget_delta_minor INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE contract_change_orders ADD COLUMN applied_to_totals INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE contract_change_orders ADD COLUMN applied_at TEXT",
        "ALTER TABLE contract_change_orders ADD COLUMN reversed_at TEXT",
        "ALTER TABLE contract_change_orders ADD COLUMN reversed_by_user_id INTEGER",
    ] {
        conn.execute(stmt, ()).await.unwrap();
    }
    conn.execute("CREATE TABLE contract_trade_rates (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, contract_id INTEGER NOT NULL, trade TEXT NOT NULL, billing_unit TEXT NOT NULL DEFAULT 'HOURLY', normal_rate_minor INTEGER NOT NULL DEFAULT 0, overtime_rate_minor INTEGER NOT NULL DEFAULT 0, holiday_rate_minor INTEGER NOT NULL DEFAULT 0, holiday_ot_rate_minor INTEGER NOT NULL DEFAULT 0, extra_day_rate_minor INTEGER NOT NULL DEFAULT 0, minimum_hours_milli INTEGER NOT NULL DEFAULT 0, standard_hours_per_day_milli INTEGER NOT NULL DEFAULT 8000, part_day_rule TEXT NOT NULL DEFAULT 'PRO_RATA_HOURS', half_day_threshold_milli INTEGER NOT NULL DEFAULT 4000, currency TEXT NOT NULL DEFAULT 'AED', archived_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))", ()).await.unwrap();
    conn.execute("CREATE TABLE project_budgets (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, project_id INTEGER NOT NULL, source_quote_id INTEGER, currency TEXT NOT NULL DEFAULT 'AED', original_cost_minor INTEGER NOT NULL DEFAULT 0, revised_cost_minor INTEGER NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '', created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))", ()).await.unwrap();
    conn.execute("CREATE TABLE project_budget_lines (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, budget_id INTEGER NOT NULL, project_id INTEGER NOT NULL, line_type TEXT NOT NULL DEFAULT 'LABOUR', trade TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', headcount INTEGER NOT NULL DEFAULT 1, planned_hours_milli INTEGER NOT NULL DEFAULT 0, cost_rate_minor INTEGER NOT NULL DEFAULT 0, original_amount_minor INTEGER NOT NULL DEFAULT 0, revised_amount_minor INTEGER NOT NULL DEFAULT 0, provided_by TEXT NOT NULL DEFAULT 'OUR_COMPANY', sort_order INTEGER NOT NULL DEFAULT 0, archived_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))", ()).await.unwrap();
    conn.execute("CREATE TABLE project_documents (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, project_id INTEGER NOT NULL, contract_id INTEGER, doc_type TEXT NOT NULL DEFAULT 'OTHER', title TEXT NOT NULL, reference TEXT NOT NULL DEFAULT '', attachment_id INTEGER, notes TEXT NOT NULL DEFAULT '', uploaded_by_user_id INTEGER, archived_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))", ()).await.unwrap();
    conn.execute("CREATE TABLE invoice_line_sources (org_id INTEGER NOT NULL, invoice_id INTEGER NOT NULL, line_index INTEGER NOT NULL DEFAULT 0, source_type TEXT NOT NULL, source_id INTEGER NOT NULL, amount_minor INTEGER NOT NULL DEFAULT 0)", ()).await.unwrap();
    conn.execute("CREATE TABLE payment_allocations (id INTEGER PRIMARY KEY, org_id INTEGER, payment_id INTEGER, invoice_id INTEGER, amount_minor INTEGER)", ()).await.unwrap();
    conn.execute("CREATE TABLE payment_reversals (id INTEGER PRIMARY KEY, org_id INTEGER NOT NULL, payment_id INTEGER NOT NULL, invoice_id INTEGER NOT NULL, amount_minor INTEGER NOT NULL, currency TEXT NOT NULL, payment_json TEXT NOT NULL, allocations_json TEXT NOT NULL, reversed_by_user_id INTEGER, reversed_at TEXT DEFAULT (datetime('now')), UNIQUE(org_id, payment_id))", ()).await.unwrap();
    // Seed User
    conn.execute(
        "INSERT INTO users (id, username, email, is_super_admin, status) VALUES (1, 'owner_u', 'owner@example.com', 0, 'active')",
        (),
    )
    .await
    .unwrap();

    // Seed Orgs
    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, plan_id) VALUES (1, 'org1', 'Org One', 'active', 'pro')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, plan_id) VALUES (2, 'org2', 'Org Two', 'active', 'pro')",
        (),
    )
    .await
    .unwrap();

    // Membership
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 1, 'owner')",
        (),
    )
    .await
    .unwrap();

    // Seed Client in Org 1
    conn.execute(
        "INSERT INTO clients (id, org_id, name, contact_name, email, address) VALUES (10, 1, 'Local Client', 'Alice', 'alice@local.com', '100 Local St')",
        (),
    )
    .await
    .unwrap();

    // Seed Client in Org 2 (foreign)
    conn.execute(
        "INSERT INTO clients (id, org_id, name, contact_name, email, address) VALUES (20, 2, 'Foreign Client', 'Bob', 'bob@foreign.com', '200 Foreign Rd')",
        (),
    )
    .await
    .unwrap();

    // Seed Project in Org 1
    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, tagline, contract_value, status) VALUES (1, 1, 10, 'Subcontract Project', 'Main Site Work', 500000.0, 'Active')",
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
        &EncodingKey::from_secret(b"test_jwt_secret_at_least_32_bytes_long").unwrap(),
    )
    .unwrap()
}

#[tokio::test]
async fn test_contract_creation_retrieval_and_duplicate_rejection() {
    let state = setup_domain3_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    let payload = json!({
        "project_id": 1,
        "client_id": 10,
        "contract_number": "CTR-2026-001",
        "title": "HVAC Installation Phase 1",
        "contract_type": "CLIENT",
        "billing_model": "FIXED_PRICE",
        "original_value_minor": 100000,
        "currency": "₹",
        "retention_percent": 10.0,
        "status": "ACTIVE",
        "start_date": "2026-01-01",
        "payment_terms": "Net 30"
    });

    // 1. Create contract
    let req = Request::builder()
        .uri("/api/v1/organizations/1/contracts")
        .method("POST")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(payload.to_string()))
        .unwrap();

    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body_bytes = res.into_body().collect().await.unwrap().to_bytes();
    let body: Value = serde_json::from_slice(&body_bytes).unwrap();
    assert_eq!(body["contract_number"], "CTR-2026-001");
    assert_eq!(body["original_value"], 1000.0);
    assert_eq!(body["revised_value"], 1000.0);
    assert_eq!(body["retention_percent"], 10.0);
    let contract_id = body["id"].as_i64().unwrap();

    // 2. Duplicate contract number rejection (400 Bad Request)
    let dup_req = Request::builder()
        .uri("/api/v1/organizations/1/contracts")
        .method("POST")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(payload.to_string()))
        .unwrap();

    let dup_res = app.clone().oneshot(dup_req).await.unwrap();
    assert_eq!(dup_res.status(), StatusCode::BAD_REQUEST);

    // 3. Get contract detail
    let get_req = Request::builder()
        .uri(format!("/api/v1/organizations/1/contracts/{}", contract_id))
        .method("GET")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let get_res = app.clone().oneshot(get_req).await.unwrap();
    assert_eq!(get_res.status(), StatusCode::OK);
    let get_body: Value =
        serde_json::from_slice(&get_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(get_body["id"], contract_id);
    assert_eq!(get_body["project_name"], "Subcontract Project");
    assert_eq!(get_body["client_name"], "Local Client");
}

#[tokio::test]
async fn test_contract_items_lifecycle() {
    let state = setup_domain3_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // Seed contract
    let c_payload = json!({
        "project_id": 1,
        "client_id": 10,
        "contract_number": "CTR-ITEMS-01",
        "title": "Civil Works",
        "original_value_minor": 200000,
        "start_date": "2026-01-01"
    });
    let c_req = Request::builder()
        .uri("/api/v1/organizations/1/contracts")
        .method("POST")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(c_payload.to_string()))
        .unwrap();
    let c_res = app.clone().oneshot(c_req).await.unwrap();
    let c_body: Value =
        serde_json::from_slice(&c_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let contract_id = c_body["id"].as_i64().unwrap();

    // 1. Create contract item
    let item_payload = json!({
        "item_number": "ITEM-001",
        "description": "Concrete Foundation Pour",
        "unit_of_measure": "M3",
        "quantity": 10.0,
        "unit_rate_minor": 15000,
        "status": "PENDING"
    });
    let item_req = Request::builder()
        .uri(format!(
            "/api/v1/organizations/1/contracts/{}/items",
            contract_id
        ))
        .method("POST")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(item_payload.to_string()))
        .unwrap();
    let item_res = app.clone().oneshot(item_req).await.unwrap();
    assert_eq!(item_res.status(), StatusCode::OK);
    let item_body: Value =
        serde_json::from_slice(&item_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(item_body["total_amount_minor"], 150000);
    assert_eq!(item_body["total_amount"], 1500.0);
    let item_id = item_body["id"].as_i64().unwrap();

    // 2. List contract items
    let list_req = Request::builder()
        .uri(format!(
            "/api/v1/organizations/1/contracts/{}/items",
            contract_id
        ))
        .method("GET")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let list_res = app.clone().oneshot(list_req).await.unwrap();
    assert_eq!(list_res.status(), StatusCode::OK);
    let list_body: Vec<Value> =
        serde_json::from_slice(&list_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(list_body.len(), 1);

    // 3. Archive before deleting the unbilled contract item.
    let archive = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/contract-record-archives/items/{}/archive",
            item_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(archive).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    let del_req = Request::builder()
        .uri(format!(
            "/api/v1/organizations/1/contracts/{}/items/{}",
            contract_id, item_id
        ))
        .method("DELETE")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let del_res = app.clone().oneshot(del_req).await.unwrap();
    assert_eq!(del_res.status(), StatusCode::OK);
}

#[tokio::test]
async fn test_payment_application_baseline_and_lifecycle() {
    let state = setup_domain3_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // 1. Create contract and item
    let c_payload = json!({
        "project_id": 1,
        "client_id": 10,
        "contract_number": "CTR-PAYAPP-01",
        "title": "Subcontract Electrical Works",
        "original_value_minor": 500000,
        "currency": "AED",
        "retention_percent": 10.0,
        "start_date": "2026-01-01"
    });
    let c_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1/contracts")
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(c_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let c_body: Value =
        serde_json::from_slice(&c_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let contract_id = c_body["id"].as_i64().unwrap();

    let item_payload = json!({
        "item_number": "1",
        "description": "Wiring and Conduit Installation",
        "unit_of_measure": "LM",
        "quantity": 100.0,
        "unit_rate_minor": 5000, // 50 AED per LM
        "total_amount_minor": 500000
    });
    let item_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/contracts/{}/items",
                    contract_id
                ))
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(item_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let item_body: Value =
        serde_json::from_slice(&item_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let item_id = item_body["id"].as_i64().unwrap();

    // 2. Fetch baseline
    let base_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/contracts/{}/payment-applications/next-baseline",
                    contract_id
                ))
                .method("GET")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(base_res.status(), StatusCode::OK);
    let base_body: Value =
        serde_json::from_slice(&base_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(base_body["application_number"], 1);
    assert_eq!(base_body["client_name"], "Local Client");
    assert_eq!(base_body["currency"], "AED");
    let lines = base_body["lines"].as_array().unwrap();
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0]["contract_item_id"], item_id);

    // 3. Create payment application claiming 50%
    let pay_app_payload = json!({
        "project_id": 1,
        "contract_id": contract_id,
        "application_number": 1,
        "reference": base_body["reference"],
        "issue_date": "2026-02-01",
        "subject": "Electrical Claim #1",
        "attention": "The Engineer",
        "client_name": "Local Client",
        "client_address": "100 Local St",
        "project_name": "Subcontract Project",
        "retention_percent": 10.0,
        "tax_percent": 5.0,
        "currency": "AED",
        "status": "submitted",
        "lines": [{
            "contract_item_id": item_id,
            "item_number": "1",
            "description": "Wiring and Conduit Installation",
            "quantity": 100.0,
            "unit_of_measure": "LM",
            "unit_price_minor": 5000,
            "total_amount_minor": 500000,
            "previous_progress_percent": 0.0,
            "current_progress_percent": 50.0,
            "overall_progress_percent": 50.0,
            "previous_amount_minor": 0,
            "current_amount_minor": 250000, // 2500 AED
            "cumulative_amount_minor": 250000
        }]
    });

    let create_pa_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1/payment-applications")
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(pay_app_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create_pa_res.status(), StatusCode::OK);
    let pa_body: Value = serde_json::from_slice(
        &create_pa_res
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    )
    .unwrap();
    assert_eq!(pa_body["current_work_minor"], 250000);
    assert_eq!(pa_body["current_work"], 2500.0);
    assert_eq!(pa_body["retention_amount_minor"], 25000); // 10% of 250,000 = 25,000
    assert_eq!(pa_body["overall_current_minor"], 225000); // 250,000 - 25,000 = 225,000
    assert_eq!(pa_body["tax_amount_minor"], 11250); // 5% of 225,000 = 11,250
    assert_eq!(pa_body["total_amount_minor"], 236250); // 225,000 + 11,250 = 236,250
    assert_eq!(pa_body["total_amount"], 2362.5);
    let app_id = pa_body["id"].as_i64().unwrap();

    // Verify contract item progress updated
    let items_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/contracts/{}/items",
                    contract_id
                ))
                .method("GET")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let updated_items: Vec<Value> =
        serde_json::from_slice(&items_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(updated_items[0]["billed_amount_minor"], 250000);
    assert_eq!(updated_items[0]["progress_percent"], 50.0);
    assert_eq!(updated_items[0]["status"], "IN_PROGRESS");

    // 4. Update status to certified
    let cert_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/payment-applications/{}/status",
                    app_id
                ))
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({ "status": "certified" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cert_res.status(), StatusCode::OK);
    let cert_body: Value =
        serde_json::from_slice(&cert_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(cert_body["status"], "certified");

    // Reverting certified back to draft should fail (422)
    let bad_draft_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/payment-applications/{}/status",
                    app_id
                ))
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({ "status": "draft" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_draft_res.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // 5. Convert payment application to invoice
    let inv_payload = json!({
        "kind": "invoice",
        "client_id": 10,
        "project_id": 1,
        "reference": "INV-CLAIM-001",
        "currency": "AED",
        "tax_percent": 5.0,
        "items": [{
            "description": "Certified Payment Application #1",
            "quantity": 1.0,
            "unit_price": 2250.0,
            "type": "standard"
        }]
    });
    let conv_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/payment-applications/{}/convert-to-invoice",
                    app_id
                ))
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(inv_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(conv_res.status(), StatusCode::OK);
    let conv_body: Value =
        serde_json::from_slice(&conv_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(conv_body["payment_application"]["status"], "invoiced");
    assert_eq!(conv_body["invoice"]["reference"], "INV-CLAIM-001");

    // Converting already invoiced application returns 409 Conflict
    let re_conv_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/payment-applications/{}/convert-to-invoice",
                    app_id
                ))
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(inv_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(re_conv_res.status(), StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_invoice_payments_state_transitions_and_retention_release() {
    let state = setup_domain3_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // 1. Create an approved invoice with total: 1000.0, retention: 100.0
    let inv_payload = json!({
        "kind": "invoice",
        "client_id": 10,
        "project_id": 1,
        "reference": "INV-PAY-001",
        "currency": "₹",
        "status": "approved",
        "retention_percent": 10.0,
        "items": [{
            "description": "Milestone Billing",
            "quantity": 1.0,
            "unit_price": 1000.0,
            "type": "standard"
        }]
    });
    let inv_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1/documents")
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(inv_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(inv_res.status(), StatusCode::OK);
    let inv_body: Value =
        serde_json::from_slice(&inv_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let invoice_id = inv_body["id"].as_i64().unwrap();
    assert_eq!(inv_body["total"], 1000.0);
    assert_eq!(inv_body["retention_amount"], 100.0);
    assert_eq!(inv_body["balance_due"], 900.0); // 1000 - 100 retention

    // 2. Partial payment (400)
    let p1_payload = json!({
        "amount": 400.0,
        "payment_date": "2026-02-10",
        "method": "Bank Transfer",
        "notes": "First installment"
    });
    let p1_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/invoices/{}/payments",
                    invoice_id
                ))
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(p1_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(p1_res.status(), StatusCode::OK);

    // Verify invoice is partially_paid with balance 500
    let doc_check1 = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/organizations/1/documents/{}", invoice_id))
                .method("GET")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let doc1: Value =
        serde_json::from_slice(&doc_check1.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(doc1["status"], "partially_paid");
    assert_eq!(doc1["balance_due"], 500.0);

    // 3. Second payment (500) settling the payable balance
    let p2_payload = json!({
        "amount": 500.0,
        "payment_date": "2026-02-15",
        "method": "Cheque"
    });
    let p2_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/invoices/{}/payments",
                    invoice_id
                ))
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(p2_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(p2_res.status(), StatusCode::OK);
    let p2_body: Value =
        serde_json::from_slice(&p2_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let payment_id_2 = p2_body["id"].as_i64().unwrap();

    // With 100 retention remaining, status should be paid_retention and balance 0
    let doc_check2 = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/organizations/1/documents/{}", invoice_id))
                .method("GET")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let doc2: Value =
        serde_json::from_slice(&doc_check2.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(doc2["status"], "paid_retention");
    assert_eq!(doc2["balance_due"], 0.0);

    // 4. Overpayment rejection (422)
    let p_over = json!({ "amount": 10.0, "payment_date": "2026-02-20" });
    let p_over_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/invoices/{}/payments",
                    invoice_id
                ))
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(p_over.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(p_over_res.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // 5. Direct deletion is blocked; archiving does not change the invoice balance.
    let direct = Request::builder()
        .method("DELETE")
        .uri(format!("/api/v1/organizations/1/payments/{}", payment_id_2))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(direct).await.unwrap().status(),
        StatusCode::CONFLICT
    );
    let archive = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/payments/{}/archive",
            payment_id_2
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(archive).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    let archived_invoice = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/1/documents/{}", invoice_id))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let before_response = app.clone().oneshot(archived_invoice).await.unwrap();
    assert_eq!(before_response.status(), StatusCode::OK);
    let before_reverse: Value = serde_json::from_slice(
        &before_response
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    )
    .unwrap();
    assert_eq!(before_reverse["balance_due_minor"], 0);
    let conn = state.conn().unwrap();
    conn.execute("CREATE TRIGGER fail_payment_reversal BEFORE INSERT ON events WHEN NEW.event_type = 'payment.reversed' BEGIN SELECT RAISE(ABORT, 'audit failure'); END", ()).await.unwrap();
    let failed_reverse = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/payments/{}/reverse",
            payment_id_2
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(failed_reverse).await.unwrap().status(),
        StatusCode::INTERNAL_SERVER_ERROR
    );
    let mut rows = conn
        .query(
            "SELECT COUNT(*) FROM invoice_payments WHERE org_id = 1 AND id = ?",
            [payment_id_2],
        )
        .await
        .unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        1
    );
    drop(rows);
    conn.execute("DROP TRIGGER fail_payment_reversal", ())
        .await
        .unwrap();
    let del_p_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/payments/{}/reverse",
                    payment_id_2
                ))
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_p_res.status(), StatusCode::NO_CONTENT);
    let reversal_list = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/payment-reversals")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let reverse_response = app.clone().oneshot(reversal_list).await.unwrap();
    assert_eq!(reverse_response.status(), StatusCode::OK);
    let reversed: Value = serde_json::from_slice(
        &reverse_response
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    )
    .unwrap();
    assert_eq!(reversed[0]["payment_id"], payment_id_2);

    let doc_check3 = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/organizations/1/documents/{}", invoice_id))
                .method("GET")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let doc3: Value =
        serde_json::from_slice(&doc_check3.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(doc3["status"], "partially_paid");
    assert_eq!(doc3["balance_due"], 500.0);

    // 6. Retention release
    let ret_payload = json!({
        "kind": "invoice",
        "client_id": 10,
        "project_id": 1,
        "reference": "INV-RET-REL-01",
        "currency": "₹",
        "retention_percent": 0.0,
        "items": [{
            "description": "Release of 10% Retention on INV-PAY-001",
            "quantity": 1.0,
            "unit_price": 100.0,
            "type": "standard"
        }]
    });
    let ret_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/invoices/{}/retention-release",
                    invoice_id
                ))
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(ret_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ret_res.status(), StatusCode::OK);
    let ret_body: Value =
        serde_json::from_slice(&ret_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(ret_body["original_invoice"]["retention_status"], "released");
    assert_eq!(ret_body["invoice"]["reference"], "INV-RET-REL-01");

    // 7. Invoice summary
    let sum_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1/invoices/summary")
                .method("GET")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(sum_res.status(), StatusCode::OK);
    let sum_body: Value =
        serde_json::from_slice(&sum_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert!(sum_body.get("total_outstanding").is_some());
}

#[tokio::test]
async fn test_quote_to_project_and_milestone_invoice_workflows() {
    let state = setup_domain3_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // 1. Create approved quote
    let q_payload = json!({
        "kind": "quote",
        "client_id": 10,
        "reference": "QUO-PROJ-01",
        "recipient": "Alpha Client",
        "project": "Alpha Tower Modernization",
        "currency": "₹",
        "status": "approved",
        "items": [{
            "description": "Full Engineering Contract",
            "quantity": 1.0,
            "unit_price": 75000.0,
            "type": "standard"
        }]
    });
    let q_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1/documents")
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(q_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let q_body: Value =
        serde_json::from_slice(&q_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let quote_id = q_body["id"].as_i64().unwrap();

    // 2. Convert quote to project
    let conv_p_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/quotes/{}/create-project",
                    quote_id
                ))
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(conv_p_res.status(), StatusCode::OK);
    let conv_p_body: Value =
        serde_json::from_slice(&conv_p_res.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(conv_p_body["project"]["name"], "Alpha Tower Modernization");
    assert_eq!(conv_p_body["project"]["contract_value"], 75000.0);
    assert_eq!(conv_p_body["project"]["status"], "Pending contract");
    assert_eq!(conv_p_body["contract"]["status"], "DRAFT");
    let new_project_id = conv_p_body["project"]["id"].as_i64().unwrap();

    // Authorize project & contract via LPO before billing
    let auth_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/projects/{}/authorize",
                    new_project_id
                ))
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({ "method": "LPO", "reference": "LPO-ALPHA-01" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(auth_res.status(), StatusCode::OK);
    let auth_body: Value =
        serde_json::from_slice(&auth_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(auth_body["project"]["status"], "Active");
    assert_eq!(auth_body["contract"]["status"], "ACTIVE");

    // 3. Create milestone under new project
    state.execute(
        "INSERT INTO project_milestones (id, project_id, title, billing_percentage, amount, status) VALUES (101, ?, 'Mobilization', 20.0, 15000.0, 'Pending')",
        [libsql::Value::Integer(new_project_id)],
    ).await.unwrap();

    // 4. Milestone invoice billing
    let m_inv_payload = json!({
        "kind": "invoice",
        "client_id": 10,
        "project_id": new_project_id,
        "reference": "INV-MS-01",
        "currency": "₹",
        "items": [{
            "description": "Mobilization Milestone",
            "quantity": 1.0,
            "unit_price": 15000.0,
            "type": "standard"
        }]
    });
    let m_inv_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/projects/{}/milestones/101/invoice",
                    new_project_id
                ))
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(m_inv_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(m_inv_res.status(), StatusCode::OK);
    let m_inv_body: Value =
        serde_json::from_slice(&m_inv_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(m_inv_body["milestone"]["status"], "Invoiced");
    assert_eq!(m_inv_body["invoice"]["reference"], "INV-MS-01");
}

#[tokio::test]
async fn test_payment_app_bank_details_baseline_snapshot_and_convert() {
    let state = setup_domain3_test_db().await;
    let app = create_router(state.clone());
    let token = create_token("1");

    // 1. Seed a contract & item
    let contract_payload = json!({
        "project_id": 1,
        "client_id": 10,
        "contract_number": "CTR-BANK-01",
        "title": "Bank Snapshot Subcontract",
        "original_value_minor": 100000,
        "currency": "AED",
        "retention_percent": 10.0,
        "start_date": "2026-01-01"
    });
    let c_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1/contracts")
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(contract_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(c_res.status(), StatusCode::OK);
    let c_body: Value =
        serde_json::from_slice(&c_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let contract_id = c_body["id"].as_i64().unwrap();

    let item_payload = json!({
        "item_number": "1",
        "description": "Scope A",
        "unit_of_measure": "NOS",
        "quantity": 10.0,
        "unit_rate_minor": 10000,
        "total_amount_minor": 100000
    });
    let item_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/contracts/{}/items",
                    contract_id
                ))
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(item_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(item_res.status(), StatusCode::OK);
    let item_body: Value =
        serde_json::from_slice(&item_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let item_id = item_body["id"].as_i64().unwrap();

    // 2. Next baseline leaves bank_details empty so drafts inherit Org Settings dynamically
    let base_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/contracts/{}/payment-applications/next-baseline",
                    contract_id
                ))
                .method("GET")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(base_res.status(), StatusCode::OK);
    let base_body: Value =
        serde_json::from_slice(&base_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(base_body["bank_details"], "");

    // 3. Create draft with empty bank_details
    let draft_payload = json!({
        "project_id": 1,
        "contract_id": contract_id,
        "application_number": 1,
        "reference": base_body["reference"],
        "issue_date": "2026-02-01",
        "subject": "Draft Claim",
        "attention": "PM",
        "client_name": "Local Client",
        "client_address": "100 Local St",
        "project_name": "Subcontract Project",
        "retention_percent": 10.0,
        "tax_percent": 5.0,
        "currency": "AED",
        "status": "draft",
        "bank_details": "",
        "lines": [{
            "contract_item_id": item_id,
            "item_number": "1",
            "description": "Scope A",
            "quantity": 10.0,
            "unit_of_measure": "NOS",
            "unit_price_minor": 10000,
            "total_amount_minor": 100000,
            "previous_progress_percent": 0.0,
            "current_progress_percent": 50.0,
            "overall_progress_percent": 50.0,
            "previous_amount_minor": 0,
            "current_amount_minor": 50000,
            "cumulative_amount_minor": 50000
        }]
    });
    let pa_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1/payment-applications")
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(draft_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pa_res.status(), StatusCode::OK);
    let pa_body: Value =
        serde_json::from_slice(&pa_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let app_id = pa_body["id"].as_i64().unwrap();
    assert_eq!(pa_body["bank_details"], "");

    // 4. Submit payment application -> snapshots org bank_details ('IBAN: AE1234567890')
    let sub_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/payment-applications/{}/status",
                    app_id
                ))
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({"status": "submitted"}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(sub_res.status(), StatusCode::OK);
    let sub_body: Value =
        serde_json::from_slice(&sub_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(sub_body["bank_details"], "IBAN: AE1234567890");

    // 5. Convert to invoice without explicit bank_details -> carries snapshotted PA bank_details onto invoice
    let conv_payload = json!({
        "kind": "invoice",
        "client_id": 10,
        "project_id": 1,
        "reference": "INV-BANK-001",
        "currency": "AED",
        "tax_percent": 5.0,
        "status": "approved",
        "items": [{
            "description": "Scope A Progress",
            "quantity": 1.0,
            "unit_price": 450.0,
            "type": "standard"
        }]
    });
    let conv_res = app
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/organizations/1/payment-applications/{}/convert-to-invoice",
                    app_id
                ))
                .method("POST")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(conv_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(conv_res.status(), StatusCode::OK);
    let conv_body: Value =
        serde_json::from_slice(&conv_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(conv_body["invoice"]["bank_details"], "IBAN: AE1234567890");
}
