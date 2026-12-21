use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use rust_api::{config::Config, routes::create_router, state::AppState};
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

async fn setup_domain6_test_db() -> AppState {
    let db_path = std::env::temp_dir().join(format!("test_domain6_{}.db", uuid::Uuid::new_v4()));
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
            bank_details TEXT NOT NULL DEFAULT '', currency TEXT NOT NULL DEFAULT 'USD', status TEXT NOT NULL DEFAULT 'active',
            default_due_days INTEGER NOT NULL DEFAULT 30,
            account_sale_prefix TEXT NOT NULL DEFAULT 'S-', account_receipt_prefix TEXT NOT NULL DEFAULT 'R-',
            account_return_prefix TEXT NOT NULL DEFAULT 'RT-', credit_limit_policy TEXT NOT NULL DEFAULT 'off',
            account_sales_tax_enabled INTEGER NOT NULL DEFAULT 1, account_sales_prices_include_tax INTEGER NOT NULL DEFAULT 0,
            account_sales_tax_rate REAL, account_sales_tax_label TEXT NOT NULL DEFAULT 'Tax',
            created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            timezone TEXT NOT NULL DEFAULT 'UTC',
            meta_json TEXT NOT NULL DEFAULT '{}', business_type TEXT NOT NULL DEFAULT 'general',
            enabled_modules TEXT NOT NULL DEFAULT '["customer_accounts", "clients", "sales", "price_book", "inventory", "goods_ledger", "dashboard", "invoices", "quotes"]',
            plan_id TEXT NOT NULL DEFAULT 'trial',
            deletion_requested_at TEXT,
            deletion_requested_by INTEGER,
            purge_started_at TEXT
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE org_members (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('owner','admin','member','cashier','viewer')), invited_by INTEGER,
            joined_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(org_id, user_id)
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
        r#"CREATE TABLE tax_rates (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL,
            percent REAL NOT NULL DEFAULT 0, is_default INTEGER NOT NULL DEFAULT 0,
            meta_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE document_templates (
            org_id INTEGER NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('quote', 'invoice', 'letter', 'receipt')),
            name TEXT NOT NULL, schema_json TEXT NOT NULL DEFAULT '{}', legacy_json TEXT, pdf_layout TEXT,
            category TEXT,
            is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0, 1)), version INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (org_id, id)
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE day_closes (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, close_date TEXT NOT NULL,
            expected_json TEXT NOT NULL DEFAULT '{}', counted_json TEXT NOT NULL DEFAULT '{}', variance_json TEXT NOT NULL DEFAULT '{}',
            note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'closed' CHECK(status IN ('closed', 'reopened')),
            closed_by_user_id INTEGER, closed_at TEXT NOT NULL DEFAULT (datetime('now')),
            reopened_by_user_id INTEGER, reopened_at TEXT, reopen_reason TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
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
            currency TEXT NOT NULL DEFAULT 'USD', payment_terms INTEGER NOT NULL DEFAULT 30,
            credit_days INTEGER, credit_limit_minor INTEGER, price_list_id INTEGER, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE account_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, client_id INTEGER NOT NULL,
            entry_type TEXT NOT NULL, direction TEXT NOT NULL, amount_minor INTEGER NOT NULL DEFAULT 0,
            currency TEXT NOT NULL DEFAULT 'USD', entry_date TEXT NOT NULL, due_date TEXT,
            reference_no TEXT NOT NULL DEFAULT '', method TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
            items_json TEXT NOT NULL DEFAULT '[]', related_entry_id INTEGER, subtotal_minor INTEGER, tax_minor INTEGER NOT NULL DEFAULT 0,
            tax_rate_id INTEGER, status TEXT NOT NULL DEFAULT 'active', void_reason TEXT NOT NULL DEFAULT '',
            voided_at TEXT, created_by_user_id INTEGER, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE account_entry_lines (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, entry_id INTEGER NOT NULL,
            description TEXT NOT NULL, quantity_milli INTEGER NOT NULL DEFAULT 1000,
            unit_price_minor INTEGER NOT NULL, total_minor INTEGER NOT NULL,
            unit TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE employees (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL,
            first_name TEXT NOT NULL, last_name TEXT NOT NULL DEFAULT '',
            email TEXT, phone TEXT, department TEXT, designation TEXT,
            date_of_joining TEXT NOT NULL DEFAULT (date('now')), status TEXT NOT NULL DEFAULT 'ACTIVE',
            basic_salary_minor INTEGER NOT NULL DEFAULT 0, employment_type TEXT NOT NULL DEFAULT 'FULL_TIME',
            meta_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE items (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL,
            sku TEXT, barcode TEXT, unit TEXT NOT NULL DEFAULT 'pcs', category TEXT NOT NULL DEFAULT 'General',
            price_minor INTEGER NOT NULL DEFAULT 0, cost_price_minor INTEGER, tax_rate REAL,
            track_stock INTEGER NOT NULL DEFAULT 1, reorder_level_milli INTEGER,
            archived_at TEXT, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE stock_movements (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, item_id INTEGER NOT NULL,
            quantity_milli INTEGER NOT NULL, reason TEXT NOT NULL, reference_type TEXT, reference_id INTEGER,
            unit_cost_minor INTEGER, note TEXT NOT NULL DEFAULT '', movement_date TEXT NOT NULL DEFAULT (datetime('now')),
            created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE price_lists (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '', archived_at TEXT, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE price_list_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, price_list_id INTEGER NOT NULL,
            item_id INTEGER NOT NULL, price_minor INTEGER NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(org_id, price_list_id, item_id)
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE goods_ledger_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, client_id INTEGER NOT NULL,
            direction TEXT NOT NULL, description TEXT NOT NULL, quantity_milli INTEGER NOT NULL,
            unit TEXT NOT NULL DEFAULT '', entry_date TEXT NOT NULL, ticket_ref TEXT NOT NULL DEFAULT '',
            note TEXT NOT NULL DEFAULT '', parent_entry_id INTEGER, created_by_user_id INTEGER,
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE projects (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, client_id INTEGER,
            name TEXT NOT NULL, code TEXT, status TEXT NOT NULL DEFAULT 'active',
            contract_value_minor INTEGER NOT NULL DEFAULT 0,
            budget_minor INTEGER, currency TEXT NOT NULL DEFAULT 'USD',
            start_date TEXT, end_date TEXT, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE project_milestones (
            id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, title TEXT NOT NULL,
            amount_minor INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending',
            due_date TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE project_expenses (
            id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, description TEXT NOT NULL,
            amount_minor INTEGER NOT NULL, category TEXT NOT NULL DEFAULT 'general',
            expense_date TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE documents (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, client_id INTEGER,
            project_id INTEGER, kind TEXT NOT NULL, credited_document_id INTEGER, reference TEXT NOT NULL DEFAULT '',
            recipient TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'draft', issue_date TEXT NOT NULL, due_date TEXT,
            tax_percent REAL NOT NULL DEFAULT 0, project TEXT NOT NULL DEFAULT '',
            pdf_layout TEXT NOT NULL DEFAULT 'letterhead',
            currency TEXT NOT NULL DEFAULT 'USD', subtotal_minor INTEGER NOT NULL DEFAULT 0,
            discount_value REAL NOT NULL DEFAULT 0, discount_is_percent INTEGER NOT NULL DEFAULT 1,
            discount_amount_minor INTEGER NOT NULL DEFAULT 0,
            shipping_charges REAL NOT NULL DEFAULT 0, adjustment REAL NOT NULL DEFAULT 0,
            round_off REAL NOT NULL DEFAULT 0,
            tax_amount_minor INTEGER NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0.0,
            total_minor INTEGER NOT NULL DEFAULT 0,
            balance_due REAL NOT NULL DEFAULT 0.0, balance_due_minor INTEGER NOT NULL DEFAULT 0,
            retention_percent REAL NOT NULL DEFAULT 0, retention_amount REAL NOT NULL DEFAULT 0,
            retention_amount_minor INTEGER NOT NULL DEFAULT 0, retention_status TEXT NOT NULL DEFAULT 'none',
            retention_release_date TEXT, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE invoice_payments (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, invoice_id INTEGER NOT NULL,
            amount REAL NOT NULL DEFAULT 0, amount_minor INTEGER NOT NULL, payment_date TEXT NOT NULL,
            method TEXT NOT NULL DEFAULT 'bank', notes TEXT, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE api_keys (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL,
            key_prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, scopes_json TEXT NOT NULL DEFAULT '[]',
            created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            last_used_at TEXT, expires_at TEXT, revoked_at TEXT
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE notification_drafts (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, kind TEXT NOT NULL,
            entity_type TEXT, entity_id INTEGER, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
            recipient TEXT NOT NULL DEFAULT '', channel TEXT NOT NULL DEFAULT 'email',
            status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','dismissed','expired')),
            source_event_id INTEGER, dedupe_key TEXT NOT NULL, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_by_user_id INTEGER, decided_at TEXT,
            UNIQUE(org_id, dedupe_key)
        )"#,
        (),
    )
    .await
    .unwrap();

    // This fixture defines a minimal schema by hand; install only the cache migration.
    conn.execute(
        "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "WITH RECURSIVE versions(v) AS (VALUES(1) UNION ALL SELECT v + 1 FROM versions WHERE v < 76) INSERT INTO schema_migrations(version) SELECT v FROM versions WHERE v NOT IN (66, 73)",
        (),
    )
    .await
    .unwrap();
    conn.execute("ALTER TABLE clients ADD COLUMN archived_at TEXT", ())
        .await
        .unwrap();
    conn.execute(
        "ALTER TABLE goods_ledger_entries ADD COLUMN archived_at TEXT",
        (),
    )
    .await
    .unwrap();
    conn.execute("ALTER TABLE projects ADD COLUMN archived_at TEXT", ())
        .await
        .unwrap();
    conn.execute("ALTER TABLE documents ADD COLUMN archived_at TEXT", ())
        .await
        .unwrap();
    conn.execute(
        "ALTER TABLE employees ADD COLUMN archived_previous_status TEXT",
        (),
    )
    .await
    .unwrap();
    conn.execute("ALTER TABLE tax_rates ADD COLUMN archived_at TEXT", ())
        .await
        .unwrap();
    conn.execute(
        "ALTER TABLE document_templates ADD COLUMN archived_at TEXT",
        (),
    )
    .await
    .unwrap();
    conn.execute("CREATE TABLE client_template_defaults (org_id INTEGER, client_id INTEGER, kind TEXT, template_id TEXT, updated_at TEXT, PRIMARY KEY(org_id, client_id, kind))", ()).await.unwrap();
    conn.execute(
        "CREATE TABLE letters (org_id INTEGER, template_id TEXT, created_by_user_id INTEGER)",
        (),
    )
    .await
    .unwrap();
    conn.execute("CREATE TABLE document_template_versions (org_id INTEGER, template_id TEXT, version_number INTEGER, name TEXT, schema_json TEXT, legacy_json TEXT, pdf_layout TEXT, size_bytes INTEGER, created_by_user_id INTEGER, created_at TEXT, PRIMARY KEY(org_id, template_id, version_number))", ()).await.unwrap();
    conn.execute(
        "ALTER TABLE invoice_payments ADD COLUMN archived_at TEXT",
        (),
    )
    .await
    .unwrap();
    conn.execute("CREATE TABLE payment_reversals (id INTEGER PRIMARY KEY, org_id INTEGER NOT NULL, payment_id INTEGER NOT NULL, invoice_id INTEGER NOT NULL, amount_minor INTEGER NOT NULL, currency TEXT NOT NULL, payment_json TEXT NOT NULL, allocations_json TEXT NOT NULL, reversed_by_user_id INTEGER, reversed_at TEXT DEFAULT (datetime('now')), UNIQUE(org_id, payment_id))", ()).await.unwrap();
    conn.execute(
        "ALTER TABLE project_milestones ADD COLUMN archived_at TEXT",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "ALTER TABLE project_expenses ADD COLUMN archived_at TEXT",
        (),
    )
    .await
    .unwrap();
    rust_api::migrations::migrate(&conn).await.unwrap();

    // Seed test org, users, members
    conn.execute(
        r#"INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin)
           VALUES (1, 'owner_user', 'owner@rook.test', 'Org Owner', 'hash', 0),
                  (2, 'admin_user', 'admin@rook.test', 'Org Admin', 'hash', 0),
                  (3, 'member_user', 'member@rook.test', 'Org Member', 'hash', 0)"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"INSERT INTO orgs (id, slug, name, currency) VALUES (1, 'test-corp', 'Test Corporation', 'USD')"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"INSERT INTO org_members (org_id, user_id, role)
           VALUES (1, 1, 'owner'), (1, 2, 'admin'), (1, 3, 'member')"#,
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
        jwt_secret: "domain6-test-secret-at-least-32-chars-long!".to_string(),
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

fn generate_test_token(user_id: i64, config: &Config) -> String {
    rust_api::auth::make_access_token(config, user_id, 1).unwrap()
}

// -----------------------------------------------------------------------------
// Test 1: Tax Rates CRUD & Event Logging
// -----------------------------------------------------------------------------
#[tokio::test]
async fn test_tax_rates_crud() {
    let state = setup_domain6_test_db().await;
    let token = generate_test_token(1, &state.config);
    let app = create_router(state.clone());

    // 1. Create Tax Rate (GST 18%)
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/tax-rates")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "name": "GST 18%",
                "percent": 18.0,
                "is_default": true
            })
            .to_string(),
        ))
        .unwrap();

    let (status, tax_rate) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(tax_rate["name"], "GST 18%");
    assert_eq!(tax_rate["percent"], 18.0);
    assert!(tax_rate["is_default"] == 1 || tax_rate["is_default"] == true);
    let tax_id = tax_rate["id"].as_i64().unwrap();

    // 2. List Tax Rates
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/tax-rates")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let (status, list) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list.as_array().unwrap().len(), 1);

    // 3. Update Tax Rate
    let req = Request::builder()
        .method("PUT")
        .uri(format!("/api/v1/organizations/1/tax-rates/{}", tax_id))
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "name": "GST 18% Standard",
                "percent": 18.0,
                "is_default": false
            })
            .to_string(),
        ))
        .unwrap();

    let (status, updated) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated["name"], "GST 18% Standard");
    assert!(updated["is_default"] == 0 || updated["is_default"] == false);

    // 4. Archive before deleting the tax rate.
    let archive = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/tax-rates/{}/archive",
            tax_id
        ))
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(archive).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    let archived = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/tax-rates/archived")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, rows) = read_json(app.clone().oneshot(archived).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(rows[0]["id"], tax_id);
    let restore = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/tax-rates/{}/restore",
            tax_id
        ))
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(restore).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    let archive_again = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/tax-rates/{}/archive",
            tax_id
        ))
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(archive_again).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    let req = Request::builder()
        .method("DELETE")
        .uri(format!("/api/v1/organizations/1/tax-rates/{}", tax_id))
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::NO_CONTENT);
}

// -----------------------------------------------------------------------------
// Test 2: Document Templates Canvas CRUD & Optimistic Locking
// -----------------------------------------------------------------------------
#[tokio::test]
async fn test_document_templates_crud() {
    let state = setup_domain6_test_db().await;
    let token = generate_test_token(1, &state.config);
    let app = create_router(state.clone());

    // 1. Create Quote Template
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/document-templates")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "id": "tpl-quote-modern",
                "kind": "quote",
                "name": "Modern Minimalist",
                "schema": {
                    "version": 2,
                    "sections": ["header", "items", "totals", "footer"]
                },
                "is_default": true
            })
            .to_string(),
        ))
        .unwrap();

    let (status, tpl) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(tpl["id"], "tpl-quote-modern");
    assert_eq!(tpl["kind"], "quote");
    assert_eq!(tpl["name"], "Modern Minimalist");
    assert_eq!(tpl["version"], 1);

    // 2. Get Single Template
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/document-templates/tpl-quote-modern")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let (status, fetched) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(fetched["id"], "tpl-quote-modern");

    // 3. Update Template (with matching version = 1)
    let req = Request::builder()
        .method("PUT")
        .uri("/api/v1/organizations/1/document-templates/tpl-quote-modern")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "name": "Modern Minimalist v2",
                "schema": {
                    "version": 2,
                    "sections": ["header", "items", "totals", "signature", "footer"]
                },
                "version": 1
            })
            .to_string(),
        ))
        .unwrap();

    let (status, updated) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated["name"], "Modern Minimalist v2");
    assert_eq!(updated["version"], 2);

    // 4. Stale version conflict (optimistic lock test: supply old version = 1)
    let req = Request::builder()
        .method("PUT")
        .uri("/api/v1/organizations/1/document-templates/tpl-quote-modern")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "name": "Modern Stale",
                "version": 1
            })
            .to_string(),
        ))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::CONFLICT);

    // 5. Set default template
    let req = Request::builder()
        .method("PUT")
        .uri("/api/v1/organizations/1/document-templates/defaults/quote")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "template_id": "tpl-quote-modern"
            })
            .to_string(),
        ))
        .unwrap();

    let (status, def) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(def["data"][0]["is_default"] == true || def["data"][0]["is_default"] == 1);

    // An active template cannot be permanently deleted.
    let req = Request::builder()
        .method("DELETE")
        .uri("/api/v1/organizations/1/document-templates/tpl-quote-modern")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::CONFLICT
    );

    // Stale versions cannot archive a template.
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/document-templates/tpl-quote-modern/archive?version=999")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::CONFLICT
    );

    // 6. Archive before permanent deletion.
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/document-templates/tpl-quote-modern/archive")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );

    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO letters (org_id, template_id) VALUES (1, 'tpl-quote-modern')",
        (),
    )
    .await
    .unwrap();
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/document-template-archives")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, archived) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(archived[0]["can_delete"], false);
    let req = Request::builder()
        .method("DELETE")
        .uri("/api/v1/organizations/1/document-templates/tpl-quote-modern")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::CONFLICT
    );
    conn.execute("DELETE FROM letters WHERE org_id = 1", ())
        .await
        .unwrap();
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/document-templates/tpl-quote-modern/restore")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/document-templates/tpl-quote-modern/archive")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );

    let req = Request::builder()
        .method("DELETE")
        .uri("/api/v1/organizations/1/document-templates/tpl-quote-modern")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::NO_CONTENT);

    // 7. Letter category persistence, per-category defaults, and auto-drop on category change
    let create_cat = |id: &str, name: &str, cat: &str| {
        Request::builder()
            .method("POST")
            .uri("/api/v1/organizations/1/document-templates")
            .header("authorization", format!("Bearer {}", token))
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "id": id,
                    "kind": "letter",
                    "name": name,
                    "category": cat,
                    "schema": { "version": 2 },
                    "is_default": true
                })
                .to_string(),
            ))
            .unwrap()
    };

    let (st_a, tpl_a) = read_json(
        app.clone()
            .oneshot(create_cat("tpl-offer", "Offer Letter", "offer"))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st_a, StatusCode::OK);
    assert_eq!(tpl_a["category"], "offer");
    assert_eq!(tpl_a["is_default"], true);

    let (st_b, tpl_b) = read_json(
        app.clone()
            .oneshot(create_cat("tpl-exp", "Exp Letter", "experience"))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st_b, StatusCode::OK);
    assert_eq!(tpl_b["category"], "experience");
    assert_eq!(tpl_b["is_default"], true);

    // Setting default on 'experience' must not unset 'offer' default
    let (st_get_a, fetched_a) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/organizations/1/document-templates/tpl-offer")
                    .header("authorization", format!("Bearer {}", token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st_get_a, StatusCode::OK);
    assert_eq!(fetched_a["is_default"], true);

    // Moving category drops is_default automatically
    let (st_mv, moved_a) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/v1/organizations/1/document-templates/tpl-offer")
                    .header("authorization", format!("Bearer {}", token))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "version": 1,
                            "category": "relieving"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st_mv, StatusCode::OK);
    assert_eq!(moved_a["category"], "relieving");
    assert_eq!(moved_a["is_default"], false);
}

// -----------------------------------------------------------------------------
// Test 3: Daily Close Lifecycle & Calendar Locking
// -----------------------------------------------------------------------------
#[tokio::test]
async fn test_daily_close_and_reopen() {
    let state = setup_domain6_test_db().await;
    let token = generate_test_token(1, &state.config);
    let app = create_router(state.clone());

    // 1. Get expected figures for today
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/reports/daily-close")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let (status, close_info) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let test_date = close_info["date"].as_str().unwrap().to_string();
    assert_eq!(close_info["locked"], false);
    assert!(close_info["close"].is_null());

    // 2. Perform Daily Close
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/reports/daily-close")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "date": test_date,
                "counted": {
                    "cash": 50000,
                    "upi": 25000,
                    "card": 0,
                    "bank": 0
                },
                "note": "Shift closed smoothly with 0 cash variance"
            })
            .to_string(),
        ))
        .unwrap();

    let (status, closed) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(closed["locked"], true);
    assert_eq!(closed["close"]["status"], "closed");
    assert_eq!(closed["close"]["counted"]["cash"], 50000);

    // 3. Verify get_daily_close now returns locked: true
    let req = Request::builder()
        .method("GET")
        .uri(format!(
            "/api/v1/organizations/1/reports/daily-close?date={}",
            test_date
        ))
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let (status, info) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(info["locked"], true);
    assert_eq!(info["close"]["status"], "closed");

    // 4. Verify ensure_day_open locks entries on closed date (attempting to record sale)
    // First create a client
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/clients")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(json!({ "name": "ACME Corp" }).to_string()))
        .unwrap();
    let (status, client) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let client_id = client["id"].as_i64().unwrap();

    // Now try recording sale on closed date -> expect 409 Conflict
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/customer-accounts/{}/sales",
            client_id
        ))
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "entry_date": test_date,
                "amount_minor": 15000,
                "lines": [{ "description": "Consulting", "quantity": 1.0, "unit_price_minor": 15000 }]
            })
            .to_string(),
        ))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::CONFLICT);

    // 5. Reopen the day
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/reports/daily-close/{}/reopen",
            test_date
        ))
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "reason": "Auditor requested adjustments"
            })
            .to_string(),
        ))
        .unwrap();

    let (status, reopened) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(reopened["locked"], false);
    assert_eq!(reopened["close"]["status"], "reopened");

    // 6. List history
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/reports/daily-close/history")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let (status, history) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(history["data"].as_array().unwrap().len(), 1);
}

// -----------------------------------------------------------------------------
// Test 4: Reports (Aging, Sales-By, Stock-Valuation, Tax-Summary) JSON & CSV
// -----------------------------------------------------------------------------
#[tokio::test]
async fn test_reports_and_csv_streaming() {
    let state = setup_domain6_test_db().await;
    let token = generate_test_token(1, &state.config);
    let app = create_router(state.clone());

    // Aging Report JSON
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/reports/aging")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, _headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    // Aging Report CSV
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/reports/aging?format=csv")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get("content-type").unwrap(),
        "text/csv; charset=utf-8"
    );

    // Sales-By Report JSON
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/reports/sales-by?group_by=day")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, _headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    // Stock-Valuation Report JSON
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/reports/stock-valuation")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, _headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    // Tax-Summary Report JSON
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/reports/tax-summary")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, _headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
}

// -----------------------------------------------------------------------------
// Test 5: Exports Suite (Customers, Payments, Sales, Items, Goods)
// -----------------------------------------------------------------------------
#[tokio::test]
async fn test_exports_suite() {
    let state = setup_domain6_test_db().await;
    let token = generate_test_token(1, &state.config);
    let app = create_router(state.clone());

    // 1. Export Customers
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/customer-accounts/export")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get("content-type").unwrap(),
        "text/csv; charset=utf-8"
    );

    // 2. Export Payments
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/customer-accounts/payments/export")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get("content-type").unwrap(),
        "text/csv; charset=utf-8"
    );

    // 3. Export Sales Daybook
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/sales/export/daybook")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get("content-type").unwrap(),
        "text/csv; charset=utf-8"
    );

    // 4. Export Sales Tally (XML)
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/sales/export/tally")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get("content-type").unwrap(),
        "application/xml; charset=utf-8"
    );

    // 5. Export Items
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/items/export")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get("content-type").unwrap(),
        "text/csv; charset=utf-8"
    );

    // 6. Export Goods Held
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/goods-ledger/export")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get("content-type").unwrap(),
        "text/csv; charset=utf-8"
    );
}

// -----------------------------------------------------------------------------
// Test 6: Analytics, Invoices Summary & Audit Events
// -----------------------------------------------------------------------------
#[tokio::test]
async fn test_analytics_and_events() {
    let state = setup_domain6_test_db().await;
    let token = generate_test_token(1, &state.config);
    let app = create_router(state.clone());

    // 1. Dashboard
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/dashboard")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, dash) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(dash.get("total_invoiced").is_some());
    assert!(dash.get("total_outstanding").is_some());

    // 2. Invoice Summary
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/invoices/summary")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, summary) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(summary.get("total_outstanding").is_some());
    assert!(summary.get("overdue").is_some());

    // 3. Events Log
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/events?limit=20")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, _headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
}

// -----------------------------------------------------------------------------
// Test 7: API Keys, Tenant Lifecycle & Soft Deletion / Restore
// -----------------------------------------------------------------------------
#[tokio::test]
async fn api_key_actions_and_organization_discovery_are_scoped() {
    let state = setup_domain6_test_db().await;
    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name, status) VALUES (2, 'other-org', 'Other Org', 'active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (2, 1, 'owner')",
        (),
    )
    .await
    .unwrap();
    let key = "rk_live_scoped_test_key";
    conn.execute(
        "INSERT INTO api_keys (org_id, name, key_prefix, key_hash, scopes_json, created_by_user_id) VALUES (1, 'scoped', 'rk_live_', ?, ?, 1)",
        [
            libsql::Value::Text(rust_api::db::apikeys::hash_key(key)),
            libsql::Value::Text(r#"["org:read","clients:read","documents:manage"]"#.to_string()),
        ],
    )
    .await
    .unwrap();
    let app = create_router(state);
    for (method, path, expected) in [
        ("GET", "/api/v1/organizations/1/clients", StatusCode::OK),
        (
            "POST",
            "/api/v1/organizations/1/clients",
            StatusCode::FORBIDDEN,
        ),
        ("GET", "/api/v1/organizations/2", StatusCode::FORBIDDEN),
        (
            "POST",
            "/api/v1/organizations/1/members",
            StatusCode::FORBIDDEN,
        ),
        ("GET", "/api/v1/auth/me", StatusCode::FORBIDDEN),
    ] {
        let req = Request::builder()
            .method(method)
            .uri(path)
            .header("authorization", format!("Bearer {key}"))
            .header("content-type", "application/json")
            .body(Body::from("{}"))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(req).await.unwrap().status(),
            expected,
            "{method} {path}"
        );
    }

    let req = Request::builder()
        .uri("/api/v1/organizations")
        .header("authorization", format!("Bearer {key}"))
        .body(Body::empty())
        .unwrap();
    let (status, organizations) = read_json(app.oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(organizations.as_array().unwrap().len(), 1);
    assert_eq!(organizations[0]["id"], 1);
}

#[tokio::test]
async fn test_tenant_lifecycle_and_api_keys() {
    let state = setup_domain6_test_db().await;
    let token = generate_test_token(1, &state.config);
    let app = create_router(state.clone());

    // 1. List API Key Scopes
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/api-keys/scopes")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, _headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    // 2. Create API Key
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/api-keys")
        .header("authorization", format!("Bearer {}", token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "name": "Integration Key",
                "scopes": ["clients:read", "clients:write"]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, key_resp) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        key_resp["api_key"]
            .as_str()
            .unwrap()
            .starts_with("rk_live_")
    );
    let key_id = key_resp["id"].as_i64().unwrap();
    let full_key = key_resp["api_key"].as_str().unwrap().to_string();

    // 2b. Authenticate using the generated rk_live_ API key
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/clients")
        .header("authorization", format!("Bearer {}", full_key))
        .body(Body::empty())
        .unwrap();
    let (status, _headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    // 2c. API key without projects scope is rejected with 403
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/projects")
        .header("authorization", format!("Bearer {}", full_key))
        .body(Body::empty())
        .unwrap();
    let (status, _headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // 3. List API Keys
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/api-keys")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, _headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    // 4. Revoke API Key
    let req = Request::builder()
        .method("DELETE")
        .uri(format!("/api/v1/organizations/1/api-keys/{}", key_id))
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::NO_CONTENT);

    // 5. Agent Tools List
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/agent-tools")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, _headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    // 6. Organization Full JSON Export
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/export")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, export_dump) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(export_dump["organization"]["slug"], "test-corp");

    // 7. Request Soft Deletion (with confirmation slug)
    let req = Request::builder()
        .method("DELETE")
        .uri("/api/v1/organizations/1?confirm=test-corp")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, _headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    // 8. List Deleted Organizations
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/deleted-organizations")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, deleted_list) = read_json(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(deleted_list.as_array().unwrap().len(), 1);

    // 9. Restore Organization
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/deleted-organizations/1/restore")
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let (status, _headers, _body) = read_response(app.clone().oneshot(req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
}
