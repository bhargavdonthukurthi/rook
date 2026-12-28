use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use jsonwebtoken::{EncodingKey, Header, encode};
use rust_api::auth::Claims;
use rust_api::{config::Config, routes::create_router, state::AppState};
use serde_json::Value;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

// Helper to set up a local in-memory libsql for testing
async fn setup_test_db() -> AppState {
    let db_path =
        std::env::temp_dir().join(format!("test_integration_{}.db", uuid::Uuid::new_v4()));
    let db = libsql::Builder::new_local(db_path.to_str().unwrap())
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();

    // 1. Users table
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

    // 2. Orgs table
    conn.execute(
        r#"CREATE TABLE orgs (
            id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
            tagline TEXT, industry TEXT, address TEXT, phone TEXT, email TEXT, website TEXT, tax_id TEXT,
            registration_number TEXT, founded_year TEXT, company_size TEXT, logo_url TEXT,
            bank_details TEXT NOT NULL DEFAULT '', currency TEXT NOT NULL DEFAULT '₹', status TEXT NOT NULL DEFAULT 'active',
            quote_number_prefix TEXT NOT NULL DEFAULT 'Q-', invoice_number_prefix TEXT NOT NULL DEFAULT 'INV-',
            next_quote_number INTEGER NOT NULL DEFAULT 1, next_invoice_number INTEGER NOT NULL DEFAULT 1,
            created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            meta_json TEXT NOT NULL DEFAULT '{}', business_type TEXT NOT NULL DEFAULT 'custom',
            enabled_modules TEXT NOT NULL DEFAULT '["dashboard", "projects", "clients", "quotes", "invoices", "payments", "employees", "team", "letters", "doc_stamper"]',
            plan_id TEXT NOT NULL DEFAULT 'trial'
        )"#,
        (),
    )
    .await
    .unwrap();

    // 3. Org members table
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

    // 4. Clients table
    conn.execute(
        r#"CREATE TABLE clients (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL,
            contact_name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
            address TEXT NOT NULL DEFAULT '', industry TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'Active', tax_id TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            meta_json TEXT NOT NULL DEFAULT '{}'
        )"#,
        (),
    )
    .await
    .unwrap();

    // 5. Projects table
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

    // Project writes validate custom fields against the migration 91 schema.
    conn.execute(
        r#"CREATE TABLE custom_field_definitions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            org_id INTEGER NOT NULL,
            entity_type TEXT NOT NULL,
            field_key TEXT NOT NULL,
            label TEXT NOT NULL,
            field_type TEXT NOT NULL,
            required INTEGER NOT NULL DEFAULT 0,
            options_json TEXT NOT NULL DEFAULT '[]',
            created_by_user_id INTEGER,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE (org_id, entity_type, field_key)
        )"#,
        (),
    )
    .await
    .unwrap();

    // 6. Events table (migration 6 schema)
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

    // 6b. Org modules table (migration 6 schema)
    conn.execute(
        r#"CREATE TABLE IF NOT EXISTS org_modules (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, module_id TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(org_id, module_id)
        )"#,
        (),
    )
    .await
    .unwrap();

    // 7. Project Expenses table
    conn.execute(
        r#"CREATE TABLE project_expenses (
            id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, type TEXT NOT NULL DEFAULT 'Labor',
            description TEXT NOT NULL DEFAULT '', amount REAL NOT NULL DEFAULT 0,
            date_logged TEXT NOT NULL DEFAULT (datetime('now')),
            amount_minor INTEGER NOT NULL DEFAULT 0, meta_json TEXT NOT NULL DEFAULT '{}'
        )"#,
        (),
    )
    .await
    .unwrap();

    // 8. Project Milestones table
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

    // 9. Documents table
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
            meta_json TEXT NOT NULL DEFAULT '{}'
        )"#,
        (),
    )
    .await
    .unwrap();

    // 10. Employees table
    conn.execute(
        r#"CREATE TABLE employees (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL, email TEXT,
            phone TEXT NOT NULL DEFAULT '', role TEXT, department TEXT, salary REAL, joining_date TEXT,
            status TEXT DEFAULT 'Active', date_of_birth TEXT, nationality TEXT, national_id TEXT,
            passport_number TEXT, passport_expiry TEXT, meta_json TEXT NOT NULL DEFAULT '{}',
            pii_enc TEXT, worker_type TEXT NOT NULL DEFAULT 'employee',
            employee_code TEXT NOT NULL DEFAULT '', employment_type TEXT NOT NULL DEFAULT 'FULL_TIME',
            manager_id INTEGER, work_location TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '',
            leaving_date TEXT, first_name TEXT NOT NULL DEFAULT '', last_name TEXT NOT NULL DEFAULT '',
            middle_name TEXT NOT NULL DEFAULT '', preferred_name TEXT NOT NULL DEFAULT '',
            personal_email TEXT NOT NULL DEFAULT '', alternate_phone TEXT NOT NULL DEFAULT '',
            probation_end_date TEXT, notice_start_date TEXT, termination_date TEXT,
            termination_reason TEXT NOT NULL DEFAULT '', contractor_type TEXT NOT NULL DEFAULT '',
            created_by_user_id INTEGER, updated_by_user_id INTEGER,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE employee_documents (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            document_type TEXT NOT NULL, title TEXT NOT NULL, expiry_date TEXT, meta_json TEXT NOT NULL DEFAULT '{}'
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE IF NOT EXISTS employee_assignments (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            job_title TEXT NOT NULL DEFAULT '', department TEXT NOT NULL DEFAULT '',
            manager_id INTEGER, location TEXT NOT NULL DEFAULT '', employment_type TEXT NOT NULL DEFAULT 'FULL_TIME',
            effective_from TEXT NOT NULL, effective_to TEXT, notes TEXT NOT NULL DEFAULT '',
            created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE employee_compensation (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            pay_type TEXT NOT NULL DEFAULT 'monthly_salary', rate_minor INTEGER NOT NULL DEFAULT 0,
            effective_from TEXT NOT NULL, effective_to TEXT, status TEXT NOT NULL DEFAULT 'ACTIVE',
            currency TEXT NOT NULL DEFAULT 'USD', overtime_rate_minor INTEGER NOT NULL DEFAULT 0,
            overtime_multiplier REAL NOT NULL DEFAULT 1.5, notes TEXT NOT NULL DEFAULT '',
            meta_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    // Mirror migration 72 in this hand-built schema.
    for table in [
        "clients",
        "projects",
        "documents",
        "project_milestones",
        "project_expenses",
        "employee_compensation",
        "employee_documents",
    ] {
        conn.execute(
            &format!("ALTER TABLE {table} ADD COLUMN archived_at TEXT"),
            (),
        )
        .await
        .unwrap();
    }
    conn.execute(
        "ALTER TABLE employees ADD COLUMN archived_previous_status TEXT",
        (),
    )
    .await
    .unwrap();

    // Seed Users
    // User 1: Regular owner of Org 1
    conn.execute(
        r#"INSERT INTO users (id, username, email, is_super_admin, status) VALUES (1, 'owner_user', 'owner@example.com', 0, 'active')"#,
        (),
    )
    .await
    .unwrap();
    // User 2: Regular owner of Org 2
    conn.execute(
        r#"INSERT INTO users (id, username, email, is_super_admin, status) VALUES (2, 'other_user', 'other@example.com', 0, 'active')"#,
        (),
    )
    .await
    .unwrap();
    // User 3: Suspended user who was a member of Org 1
    conn.execute(
        r#"INSERT INTO users (id, username, email, is_super_admin, status) VALUES (3, 'suspended_user', 'suspended@example.com', 0, 'suspended')"#,
        (),
    )
    .await
    .unwrap();
    // User 10: Viewer of Org 1
    conn.execute(
        r#"INSERT INTO users (id, username, email, is_super_admin, status) VALUES (10, 'viewer_user', 'viewer@example.com', 0, 'active')"#,
        (),
    )
    .await
    .unwrap();
    // User 98: Super admin who is also explicitly enrolled as a viewer in Org 1
    conn.execute(
        r#"INSERT INTO users (id, username, email, is_super_admin, status) VALUES (98, 'super_viewer', 'super_viewer@example.com', 1, 'active')"#,
        (),
    )
    .await
    .unwrap();
    // User 99: Super admin
    conn.execute(
        r#"INSERT INTO users (id, username, email, is_super_admin, status) VALUES (99, 'super_user', 'admin@example.com', 1, 'active')"#,
        (),
    )
    .await
    .unwrap();

    // Seed Orgs
    // Org 1: Active, pro plan
    conn.execute(
        r#"INSERT INTO orgs (id, slug, name, tagline, status, plan_id) VALUES (1, 'test-org', 'Test Org', 'A great org', 'active', 'pro')"#,
        (),
    )
    .await
    .unwrap();
    // Org 2: Active, trial plan
    conn.execute(
        r#"INSERT INTO orgs (id, slug, name, tagline, status, plan_id) VALUES (2, 'other-org', 'Other Org', 'Another org', 'active', 'trial')"#,
        (),
    )
    .await
    .unwrap();
    // Org 3: Inactive / suspended
    conn.execute(
        r#"INSERT INTO orgs (id, slug, name, tagline, status, plan_id) VALUES (3, 'inactive-org', 'Inactive Org', 'Inactive', 'suspended', 'trial')"#,
        (),
    )
    .await
    .unwrap();
    // Org 4: Active, but with restricted modules (only clients & team, no projects)
    conn.execute(
        r#"INSERT INTO orgs (id, slug, name, tagline, status, plan_id, enabled_modules)
           VALUES (4, 'restricted-org', 'Restricted Org', 'No projects', 'active', 'trial', '["clients", "team"]')"#,
        (),
    )
    .await
    .unwrap();
    // Org 5: Active, with org_modules table entries (projects disabled)
    conn.execute(
        r#"INSERT INTO orgs (id, slug, name, tagline, status, plan_id)
           VALUES (5, 'table-modules-org', 'Table Modules Org', 'Testing org_modules', 'active', 'trial')"#,
        (),
    )
    .await
    .unwrap();
    conn.execute(
        r#"INSERT INTO org_modules (org_id, module_id, enabled) VALUES (5, 'clients', 1)"#,
        (),
    )
    .await
    .unwrap();
    conn.execute(
        r#"INSERT INTO org_modules (org_id, module_id, enabled) VALUES (5, 'projects', 0)"#,
        (),
    )
    .await
    .unwrap();

    // Seed Org Memberships
    conn.execute(
        r#"INSERT INTO org_members (org_id, user_id, role) VALUES (4, 1, 'owner')"#,
        (),
    )
    .await
    .unwrap();
    conn.execute(
        r#"INSERT INTO org_members (org_id, user_id, role) VALUES (5, 1, 'owner')"#,
        (),
    )
    .await
    .unwrap();
    conn.execute(
        r#"INSERT INTO org_members (org_id, user_id, role) VALUES (1, 1, 'owner')"#,
        (),
    )
    .await
    .unwrap();
    conn.execute(
        r#"INSERT INTO org_members (org_id, user_id, role) VALUES (1, 3, 'member')"#,
        (),
    )
    .await
    .unwrap();
    conn.execute(
        r#"INSERT INTO org_members (org_id, user_id, role) VALUES (1, 10, 'viewer')"#,
        (),
    )
    .await
    .unwrap();
    conn.execute(
        r#"INSERT INTO org_members (org_id, user_id, role) VALUES (1, 98, 'viewer')"#,
        (),
    )
    .await
    .unwrap();
    conn.execute(
        r#"INSERT INTO org_members (org_id, user_id, role) VALUES (2, 2, 'owner')"#,
        (),
    )
    .await
    .unwrap();
    conn.execute(
        r#"INSERT INTO org_members (org_id, user_id, role) VALUES (3, 1, 'member')"#,
        (),
    )
    .await
    .unwrap();

    // Seed Clients
    conn.execute(
        r#"INSERT INTO clients (id, org_id, name, email) VALUES (1, 1, 'Client Alpha', 'alpha@example.com')"#,
        (),
    )
    .await
    .unwrap();
    conn.execute(
        r#"INSERT INTO clients (id, org_id, name, email) VALUES (2, 2, 'Client Beta', 'beta@example.com')"#,
        (),
    )
    .await
    .unwrap();

    // Seed Projects
    conn.execute(
        r#"INSERT INTO projects (id, org_id, client_id, name) VALUES (1, 1, 1, 'Project Alpha One')"#,
        (),
    )
    .await
    .unwrap();
    conn.execute(
        r#"INSERT INTO projects (id, org_id, client_id, name) VALUES (2, 2, 2, 'Project Beta Two')"#,
        (),
    )
    .await
    .unwrap();

    // Seed Project Expenses
    conn.execute(
        r#"INSERT INTO project_expenses (id, project_id, type, description, amount, amount_minor) VALUES (1, 1, 'Labor', 'Org 1 expense', 100.0, 10000)"#,
        (),
    )
    .await
    .unwrap();
    conn.execute(
        r#"INSERT INTO project_expenses (id, project_id, type, description, amount, amount_minor) VALUES (2, 2, 'Materials', 'Org 2 secret expense', 500.0, 50000)"#,
        (),
    )
    .await
    .unwrap();

    // Seed Project Milestones
    conn.execute(
        r#"INSERT INTO project_milestones (id, project_id, title, amount, amount_minor) VALUES (1, 1, 'Org 1 milestone', 1000.0, 100000)"#,
        (),
    )
    .await
    .unwrap();
    conn.execute(
        r#"INSERT INTO project_milestones (id, project_id, title, amount, amount_minor) VALUES (2, 2, 'Org 2 secret milestone', 5000.0, 500000)"#,
        (),
    )
    .await
    .unwrap();

    // Seed Documents
    conn.execute(
        r#"INSERT INTO documents (id, org_id, client_id, project_id, kind, total) VALUES (1, 1, 1, 1, 'invoice', 1000.0)"#,
        (),
    )
    .await
    .unwrap();
    conn.execute(
        r#"INSERT INTO documents (id, org_id, client_id, project_id, kind, total) VALUES (2, 2, 2, 2, 'invoice', 2000.0)"#,
        (),
    )
    .await
    .unwrap();

    // Seed Employees
    conn.execute(
        r#"INSERT INTO employees (id, org_id, name, email) VALUES (1, 1, 'Alice Employee', 'alice@example.com')"#,
        (),
    )
    .await
    .unwrap();
    conn.execute(
        r#"INSERT INTO employees (id, org_id, name, email) VALUES (2, 2, 'Bob Employee', 'bob@example.com')"#,
        (),
    )
    .await
    .unwrap();

    let config = Config {
        database_url: "".to_string(),
        database_token: "".to_string(),
        local_db_path: None,
        port: 8081,
        rust_log: "".to_string(),
        jwt_secret: "test_secret_at_least_32_bytes_long".to_string(),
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

fn create_valid_token(user_id: &str) -> String {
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
        exp: now + 3600, // 1 hour
        sid: None,
    };

    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret("test_secret_at_least_32_bytes_long".as_bytes()).unwrap(),
    )
    .unwrap()
}

fn create_expired_token(user_id: &str) -> String {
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
        iat: now - 7200,
        exp: now - 3600, // expired 1 hour ago
        sid: None,
    };

    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret("test_secret_at_least_32_bytes_long".as_bytes()).unwrap(),
    )
    .unwrap()
}

#[tokio::test]
async fn test_healthz() {
    let state = setup_test_db().await;
    let app = create_router(state);

    let response = app
        .oneshot(
            Request::builder()
                .uri("/healthz")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
}

#[tokio::test]
async fn test_missing_token_returns_401() {
    let state = setup_test_db().await;
    let app = create_router(state);

    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    let err: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(err["detail"], "Authentication is required");
}

#[tokio::test]
async fn test_invalid_token_returns_401() {
    let state = setup_test_db().await;
    let app = create_router(state);

    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1")
                .header("Authorization", "Bearer invalid-garbage-token")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    let err: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(err["detail"], "Invalid or expired access token");
}

#[tokio::test]
async fn test_expired_token_returns_401() {
    let state = setup_test_db().await;
    let expired_token = create_expired_token("1");
    let app = create_router(state);

    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1")
                .header("Authorization", format!("Bearer {}", expired_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    let err: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(err["detail"], "Invalid or expired access token");
}

#[tokio::test]
async fn test_valid_token_and_membership_succeeds() {
    let state = setup_test_db().await;
    let token = create_valid_token("1");
    let app = create_router(state);

    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    let org: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(org["id"], 1);
    assert_eq!(org["name"], "Test Org");
}

#[tokio::test]
async fn test_valid_token_accesses_org_clients_and_projects() {
    let state = setup_test_db().await;
    let token = create_valid_token("1");
    let app = create_router(state);

    // List clients
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1/clients")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    let clients: Vec<Value> = serde_json::from_slice(&body).unwrap();
    assert_eq!(clients.len(), 1);
    assert_eq!(clients[0]["name"], "Client Alpha");

    // List projects
    let response_projects = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1/projects")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response_projects.status(), StatusCode::OK);
    let body_projects = response_projects
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes();
    let projects: Vec<Value> = serde_json::from_slice(&body_projects).unwrap();
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0]["name"], "Project Alpha One");
}

#[tokio::test]
async fn test_cross_tenant_access_returns_404() {
    let state = setup_test_db().await;
    // User 2 belongs to Org 2, NOT Org 1
    let token_user2 = create_valid_token("2");
    let app = create_router(state);

    // Attempt to access Org 1's details
    let response_org = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1")
                .header("Authorization", format!("Bearer {}", token_user2))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response_org.status(), StatusCode::NOT_FOUND);
    let body = response_org.into_body().collect().await.unwrap().to_bytes();
    let err: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(err["detail"], "Organization not found");

    // Attempt to access Org 1's clients
    let response_clients = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1/clients")
                .header("Authorization", format!("Bearer {}", token_user2))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response_clients.status(), StatusCode::NOT_FOUND);
    let body_clients = response_clients
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes();
    let err_clients: Value = serde_json::from_slice(&body_clients).unwrap();
    assert_eq!(err_clients["detail"], "Organization not found");

    // Attempt to access Org 1's projects
    let response_projects = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1/projects")
                .header("Authorization", format!("Bearer {}", token_user2))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response_projects.status(), StatusCode::NOT_FOUND);
    let body_projects = response_projects
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes();
    let err_projects: Value = serde_json::from_slice(&body_projects).unwrap();
    assert_eq!(err_projects["detail"], "Organization not found");
}

#[tokio::test]
async fn test_inactive_org_returns_404() {
    let state = setup_test_db().await;
    // User 1 is a member of Org 3, but Org 3 is suspended (inactive)
    let token_user1 = create_valid_token("1");
    let app = create_router(state);

    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/3")
                .header("Authorization", format!("Bearer {}", token_user1))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    let err: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(err["detail"], "Organization not found");

    // Route to clients also 404s
    let response_clients = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/3/clients")
                .header("Authorization", format!("Bearer {}", token_user1))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response_clients.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_non_existent_org_returns_404() {
    let state = setup_test_db().await;
    let token_user1 = create_valid_token("1");
    let app = create_router(state);

    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/9999")
                .header("Authorization", format!("Bearer {}", token_user1))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    let err: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(err["detail"], "Organization not found");
}

#[tokio::test]
async fn test_super_admin_can_access_any_active_org() {
    let state = setup_test_db().await;
    // User 99 is a super admin
    let token_admin = create_valid_token("99");
    let app = create_router(state);

    // Can access Org 1
    let response1 = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1")
                .header("Authorization", format!("Bearer {}", token_admin))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response1.status(), StatusCode::OK);

    // Can access Org 2
    let response2 = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/2")
                .header("Authorization", format!("Bearer {}", token_admin))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response2.status(), StatusCode::OK);

    // Cannot access Org 3 (inactive org is still 404 even for super admin)
    let response3 = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/3")
                .header("Authorization", format!("Bearer {}", token_admin))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response3.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_role_enforcement_viewer_cannot_mutate() {
    let state = setup_test_db().await;
    // User 10 is 'viewer' of Org 1
    let token_viewer = create_valid_token("10");
    let app = create_router(state);

    // Viewer can read clients
    let response_get = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1/clients")
                .header("Authorization", format!("Bearer {}", token_viewer))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response_get.status(), StatusCode::OK);

    // Viewer CANNOT create client (requires edit role)
    let new_client = serde_json::json!({
        "name": "Unauthorized Client"
    });
    let response_post = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/clients")
                .header("Authorization", format!("Bearer {}", token_viewer))
                .header("Content-Type", "application/json")
                .body(Body::from(serde_json::to_vec(&new_client).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response_post.status(), StatusCode::FORBIDDEN);
    let body_post = response_post
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes();
    let err_post: Value = serde_json::from_slice(&body_post).unwrap();
    assert_eq!(
        err_post["detail"],
        "Your organization role cannot perform this action"
    );

    // Viewer CANNOT delete client (requires manage role)
    let response_delete = app
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/api/v1/organizations/1/clients/1")
                .header("Authorization", format!("Bearer {}", token_viewer))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response_delete.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn test_suspended_user_token_returns_401() {
    let state = setup_test_db().await;
    // User 3 is suspended in `users` table
    let token_suspended = create_valid_token("3");
    let app = create_router(state);

    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1")
                .header("Authorization", format!("Bearer {}", token_suspended))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    let err: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(err["detail"], "User account is unavailable");
}

#[tokio::test]
async fn test_deleted_user_token_returns_401() {
    let state = setup_test_db().await;
    // User 999 does not exist in `users` table
    let token_deleted = create_valid_token("999");
    let app = create_router(state);

    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1")
                .header("Authorization", format!("Bearer {}", token_deleted))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    let err: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(err["detail"], "User account is unavailable");
}

#[tokio::test]
async fn test_super_admin_in_org_members_as_viewer_elevated_to_owner() {
    let state = setup_test_db().await;
    // User 98 is a super admin, but in `org_members` has role 'viewer'
    // In FastAPI, super admin role is ALWAYS elevated to 'owner'
    let token_super_viewer = create_valid_token("98");
    let app = create_router(state);

    let new_client = serde_json::json!({
        "name": "Super Admin Created Client"
    });
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/clients")
                .header("Authorization", format!("Bearer {}", token_super_viewer))
                .header("Content-Type", "application/json")
                .body(Body::from(serde_json::to_vec(&new_client).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    let client: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(client["name"], "Super Admin Created Client");
}

#[tokio::test]
async fn test_cross_tenant_project_expenses_returns_404() {
    let state = setup_test_db().await;
    // User 1 belongs to Org 1. Project 2 belongs to Org 2.
    let token_user1 = create_valid_token("1");
    let app = create_router(state);

    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1/projects/2/expenses")
                .header("Authorization", format!("Bearer {}", token_user1))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    let err: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(err["detail"], "Resource not found");
}

#[tokio::test]
async fn test_cross_tenant_project_milestones_returns_404() {
    let state = setup_test_db().await;
    // User 1 belongs to Org 1. Project 2 belongs to Org 2.
    let token_user1 = create_valid_token("1");
    let app = create_router(state);

    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1/projects/2/milestones")
                .header("Authorization", format!("Bearer {}", token_user1))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    let err: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(err["detail"], "Resource not found");
}

#[tokio::test]
async fn test_cross_tenant_project_delete_returns_404_and_preserves_data() {
    let state = setup_test_db().await;
    // User 1 is owner of Org 1. Project 2 belongs to Org 2.
    let token_user1 = create_valid_token("1");
    let app = create_router(state.clone());

    let response = app
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/api/v1/organizations/1/projects/2")
                .header("Authorization", format!("Bearer {}", token_user1))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::NOT_FOUND);

    // Verify Org 2's project, milestones, and expenses were NOT deleted
    let mut rows = state
        .query("SELECT COUNT(*) FROM projects WHERE id = 2", ())
        .await
        .unwrap();
    let count: i64 = *rows
        .next()
        .await
        .unwrap()
        .unwrap()
        .get_value(0)
        .unwrap()
        .as_integer()
        .unwrap();
    assert_eq!(count, 1, "Project 2 should not be deleted");

    let mut rows_exp = state
        .query(
            "SELECT COUNT(*) FROM project_expenses WHERE project_id = 2",
            (),
        )
        .await
        .unwrap();
    let count_exp: i64 = *rows_exp
        .next()
        .await
        .unwrap()
        .unwrap()
        .get_value(0)
        .unwrap()
        .as_integer()
        .unwrap();
    assert_eq!(count_exp, 1, "Org 2 expenses should be preserved");

    let mut rows_ms = state
        .query(
            "SELECT COUNT(*) FROM project_milestones WHERE project_id = 2",
            (),
        )
        .await
        .unwrap();
    let count_ms: i64 = *rows_ms
        .next()
        .await
        .unwrap()
        .unwrap()
        .get_value(0)
        .unwrap()
        .as_integer()
        .unwrap();
    assert_eq!(count_ms, 1, "Org 2 milestones should be preserved");
}

#[tokio::test]
async fn test_cross_tenant_client_update_and_delete_returns_404() {
    let state = setup_test_db().await;
    // User 1 is owner of Org 1. Client 2 belongs to Org 2.
    let token_user1 = create_valid_token("1");
    let app = create_router(state.clone());

    // Update Client 2 under Org 1 -> 404
    let update_payload = serde_json::json!({
        "name": "Attempted Client Tamper"
    });
    let response_put = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/v1/organizations/1/clients/2")
                .header("Authorization", format!("Bearer {}", token_user1))
                .header("Content-Type", "application/json")
                .body(Body::from(serde_json::to_vec(&update_payload).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response_put.status(), StatusCode::NOT_FOUND);

    // Delete Client 2 under Org 1 -> 404
    let response_del = app
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/api/v1/organizations/1/clients/2")
                .header("Authorization", format!("Bearer {}", token_user1))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response_del.status(), StatusCode::NOT_FOUND);

    // Verify Client 2 was preserved
    let mut rows = state
        .query("SELECT name FROM clients WHERE id = 2", ())
        .await
        .unwrap();
    let name = rows
        .next()
        .await
        .unwrap()
        .unwrap()
        .get_value(0)
        .unwrap()
        .as_text()
        .unwrap()
        .to_string();
    assert_eq!(name, "Client Beta");
}

#[tokio::test]
async fn test_cross_tenant_project_create_with_foreign_client_returns_404() {
    let state = setup_test_db().await;
    // User 1 is owner of Org 1. Attempts to link project to Client 2 (which belongs to Org 2)
    let token_user1 = create_valid_token("1");
    let app = create_router(state);

    let project_payload = serde_json::json!({
        "name": "Project with Foreign Client",
        "client_id": 2
    });
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/projects")
                .header("Authorization", format!("Bearer {}", token_user1))
                .header("Content-Type", "application/json")
                .body(Body::from(serde_json::to_vec(&project_payload).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    let err: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(err["detail"], "Resource not found");
}

#[tokio::test]
async fn test_owner_can_create_update_and_delete_client_with_events() {
    let state = setup_test_db().await;
    let token_user1 = create_valid_token("1");
    let app = create_router(state.clone());

    // 1. Create client
    let create_payload = serde_json::json!({
        "name": "Lifecycle Client",
        "email": "lifecycle@example.com"
    });
    let response_post = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/clients")
                .header("Authorization", format!("Bearer {}", token_user1))
                .header("Content-Type", "application/json")
                .body(Body::from(serde_json::to_vec(&create_payload).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response_post.status(), StatusCode::OK);
    let body = response_post
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes();
    let client: Value = serde_json::from_slice(&body).unwrap();
    let new_id = client["id"].as_i64().unwrap();

    // 2. Update client
    let update_payload = serde_json::json!({
        "name": "Updated Lifecycle Client",
        "email": "updated@example.com"
    });
    let response_put = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/organizations/1/clients/{}", new_id))
                .header("Authorization", format!("Bearer {}", token_user1))
                .header("Content-Type", "application/json")
                .body(Body::from(serde_json::to_vec(&update_payload).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response_put.status(), StatusCode::OK);

    // 3. Archive before permanent deletion.
    let archive_response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/clients/{}/archive",
                    new_id
                ))
                .header("Authorization", format!("Bearer {}", token_user1))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(archive_response.status(), StatusCode::OK);
    let response_del = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/api/v1/organizations/1/clients/{}", new_id))
                .header("Authorization", format!("Bearer {}", token_user1))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response_del.status(), StatusCode::OK);

    // 4. Verify events recorded
    let mut rows = state
        .query(
            "SELECT id, event_type, entity_type, entity_id, payload_json, created_by_user_id FROM events WHERE org_id = 1 AND entity_id = ? ORDER BY id ASC",
            [libsql::Value::Integer(new_id)],
        )
        .await
        .unwrap();

    let mut events = Vec::new();
    while let Some(row) = rows.next().await.unwrap() {
        let id_val = row.get_value(0).unwrap();
        assert!(
            id_val.as_integer().is_some(),
            "Event id must be an integer (INTEGER PRIMARY KEY AUTOINCREMENT)"
        );
        let event_type = row.get_value(1).unwrap().as_text().unwrap().to_string();
        let entity_type = row.get_value(2).unwrap().as_text().unwrap().to_string();
        let entity_id = *row.get_value(3).unwrap().as_integer().unwrap();
        let payload_json_str = row.get_value(4).unwrap().as_text().unwrap().to_string();
        let user_id = *row.get_value(5).unwrap().as_integer().unwrap();

        assert_eq!(entity_type, "clients");
        assert_eq!(entity_id, new_id);
        assert_eq!(user_id, 1);
        let payload_json: Value = serde_json::from_str(&payload_json_str).unwrap();
        assert!(payload_json.is_object());

        events.push(event_type);
    }
    assert_eq!(
        events,
        vec![
            "client.created",
            "client.updated",
            "client.archived",
            "client.deleted"
        ]
    );
}

#[tokio::test]
async fn test_dynamic_row_mapper_schema_variations_and_nulls() {
    let db = libsql::Builder::new_local(":memory:")
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();

    conn.execute(
        "CREATE TABLE test_resilience (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT,
            amount REAL,
            count INTEGER,
            is_active INTEGER,
            nullable_text TEXT,
            nullable_num REAL,
            meta_json TEXT,
            items_json TEXT,
            enabled_modules TEXT,
            arbitrary_extra_col TEXT
        )",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO test_resilience (title, amount, count, is_active, nullable_text, nullable_num, meta_json, items_json, enabled_modules, arbitrary_extra_col)
         VALUES ('Test Row', 123.45, 10, 1, NULL, NULL, '{\"key\": \"value\"}', '[{\"item\": 1}]', '[\"projects\", \"clients\"]', 'arbitrary_value')",
        (),
    )
    .await
    .unwrap();

    // Also insert a row with NULL json columns to ensure NULL handling is resilient
    conn.execute(
        "INSERT INTO test_resilience (title, amount, count, is_active, nullable_text, nullable_num, meta_json, items_json, enabled_modules, arbitrary_extra_col)
         VALUES ('Null Row', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)",
        (),
    )
    .await
    .unwrap();

    let mut rows = conn
        .query("SELECT * FROM test_resilience ORDER BY id ASC", ())
        .await
        .unwrap();

    // First row
    let row1 = rows.next().await.unwrap().unwrap();
    let json1 = rust_api::db::row_to_json(&row1).unwrap();
    assert_eq!(json1["id"], 1);
    assert_eq!(json1["title"], "Test Row");
    assert_eq!(json1["amount"], 123.45);
    assert_eq!(json1["count"], 10);
    assert_eq!(json1["is_active"], 1);
    assert!(json1["nullable_text"].is_null());
    assert!(json1["nullable_num"].is_null());
    assert_eq!(json1["meta_json"]["key"], "value");
    assert_eq!(json1["items_json"][0]["item"], 1);
    assert_eq!(json1["enabled_modules"][0], "projects");
    assert_eq!(json1["arbitrary_extra_col"], "arbitrary_value");

    // Second row (all nulls)
    let row2 = rows.next().await.unwrap().unwrap();
    let json2 = rust_api::db::row_to_json(&row2).unwrap();
    assert_eq!(json2["id"], 2);
    assert_eq!(json2["title"], "Null Row");
    assert!(json2["amount"].is_null());
    assert!(json2["count"].is_null());
    assert!(json2["is_active"].is_null());
    assert!(json2["nullable_text"].is_null());
    assert!(json2["nullable_num"].is_null());
    assert!(json2["meta_json"].is_null());
    assert!(json2["items_json"].is_null());
    assert!(json2["enabled_modules"].is_null());
    assert!(json2["arbitrary_extra_col"].is_null());
}

#[tokio::test]
async fn test_event_bus_integer_ids_and_payload_json() {
    let state = setup_test_db().await;
    let token_user1 = create_valid_token("1");
    let app = create_router(state.clone());

    // Create a project to test event emission with payload_json and integer ID
    let create_payload = serde_json::json!({
        "name": "Event Bus Project",
        "contract_value": 5000.0,
        "status": "Active"
    });

    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/projects")
                .header("Authorization", format!("Bearer {}", token_user1))
                .header("Content-Type", "application/json")
                .body(Body::from(serde_json::to_vec(&create_payload).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    let project: Value = serde_json::from_slice(&body).unwrap();
    let project_id = project["id"].as_i64().unwrap();

    // Query events table
    let mut rows = state
        .query(
            "SELECT id, org_id, event_type, entity_type, entity_id, payload_json, created_by_user_id \
             FROM events WHERE org_id = 1 AND entity_type = 'projects' AND entity_id = ?",
            [libsql::Value::Integer(project_id)],
        )
        .await
        .unwrap();

    let row = rows.next().await.unwrap().expect("Event should exist");
    let id_val = row.get_value(0).unwrap();
    let event_id = *id_val.as_integer().expect("Event ID must be an integer");
    assert!(event_id > 0);

    let org_id_val = *row.get_value(1).unwrap().as_integer().unwrap();
    assert_eq!(org_id_val, 1);

    let event_type = row.get_value(2).unwrap().as_text().unwrap().to_string();
    assert_eq!(event_type, "project.created");

    let entity_type = row.get_value(3).unwrap().as_text().unwrap().to_string();
    assert_eq!(entity_type, "projects");

    let entity_id = *row.get_value(4).unwrap().as_integer().unwrap();
    assert_eq!(entity_id, project_id);

    let payload_str = row.get_value(5).unwrap().as_text().unwrap().to_string();
    let payload_json: Value = serde_json::from_str(&payload_str).unwrap();
    assert_eq!(payload_json["name"], "Event Bus Project");

    let user_id = *row.get_value(6).unwrap().as_integer().unwrap();
    assert_eq!(user_id, 1);
}

#[tokio::test]
async fn test_disabled_module_access_returns_403_forbidden() {
    let state = setup_test_db().await;
    let token = create_valid_token("1");
    let app = create_router(state.clone());

    // Org 4 has enabled_modules = ["clients", "team"], NO "projects"
    // 1. Calling projects route should return 403 Forbidden with exact detail
    let response_projects = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/4/projects")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response_projects.status(), StatusCode::FORBIDDEN);
    let body = response_projects
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes();
    let err_json: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(err_json["detail"], "Module 'projects' is not enabled");

    // 2. Calling expenses route on Org 4 should return 403 Forbidden
    let response_expenses = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/4/projects/1/expenses")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response_expenses.status(), StatusCode::FORBIDDEN);
    let body_exp = response_expenses
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes();
    let exp_json: Value = serde_json::from_slice(&body_exp).unwrap();
    assert_eq!(exp_json["detail"], "Module 'projects' is not enabled");

    // 3. Calling milestones route on Org 4 should return 403 Forbidden
    let response_milestones = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/4/projects/1/milestones")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response_milestones.status(), StatusCode::FORBIDDEN);
    let body_ms = response_milestones
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes();
    let ms_json: Value = serde_json::from_slice(&body_ms).unwrap();
    assert_eq!(ms_json["detail"], "Module 'projects' is not enabled");

    // 4. Calling clients route on Org 4 should SUCCEED (200 OK) because "clients" is enabled
    let response_clients = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/4/clients")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response_clients.status(), StatusCode::OK);
}

#[tokio::test]
async fn test_org_modules_table_entitlement_enforcement() {
    let state = setup_test_db().await;
    let token = create_valid_token("1");
    let app = create_router(state.clone());

    // Org 5 has org_modules table entries: clients enabled=1, projects enabled=0
    // 1. Projects should return 403 Forbidden
    let response_projects = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/5/projects")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response_projects.status(), StatusCode::FORBIDDEN);
    let body = response_projects
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes();
    let err_json: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(err_json["detail"], "Module 'projects' is not enabled");

    // 2. Clients should succeed (200 OK)
    let response_clients = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/5/clients")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response_clients.status(), StatusCode::OK);
}

#[tokio::test]
async fn test_ctx_require_module_direct_checks() {
    let state = setup_test_db().await;
    let conn = state.conn().unwrap();
    let ctx = rust_api::auth::OrgContext::new(
        1,
        1,
        "owner".to_string(),
        "pro".to_string(),
        false,
        rust_api::auth::active_modules_for_org(&conn, 1)
            .await
            .unwrap(),
    );

    // 1. Base module always enabled
    assert!(ctx.require_module(&conn, "team").await.is_ok());

    // 2. Enabled module in Org 1
    assert!(ctx.require_module(&conn, "projects").await.is_ok());
    assert!(ctx.require_module(&conn, "clients").await.is_ok());

    // 3. Unsubscribed module
    let err = ctx.require_module(&conn, "timesheets").await.unwrap_err();
    match err {
        rust_api::error::AppError::ModuleNotEnabled(mod_name) => {
            assert_eq!(mod_name, "timesheets");
        }
        other => panic!("Expected ModuleNotEnabled, got {:?}", other),
    }

    // 4. Org 4 directly: projects disabled
    let ctx_org4 = rust_api::auth::OrgContext::new(
        4,
        1,
        "owner".to_string(),
        "trial".to_string(),
        false,
        rust_api::auth::active_modules_for_org(&conn, 4)
            .await
            .unwrap(),
    );
    assert!(ctx_org4.require_module(&conn, "clients").await.is_ok());
    assert!(ctx_org4.require_module(&conn, "team").await.is_ok());
    let err4 = ctx_org4
        .require_module(&conn, "projects")
        .await
        .unwrap_err();
    match err4 {
        rust_api::error::AppError::ModuleNotEnabled(mod_name) => {
            assert_eq!(mod_name, "projects");
        }
        other => panic!("Expected ModuleNotEnabled, got {:?}", other),
    }
}

#[tokio::test]
async fn test_cross_tenant_expenses_and_milestones_deletion_prevented() {
    let state = setup_test_db().await;
    let conn = state.conn().unwrap();
    // Project 1 belongs to Org 1 (seeded in setup_test_db)
    // Create an expense and a milestone on Project 1
    let exp_payload = rust_api::db::expenses::ExpensePayload {
        r#type: Some("Labor".to_string()),
        description: Some("Site work".to_string()),
        amount: 250.0,
        date_logged: Some("2026-11-22".to_string()),
        source_timesheet_id: None,
        source_payroll_run_id: None,
        meta_json: serde_json::json!({}),
    };
    let exp = rust_api::db::expenses::save_expense(&conn, 1, 1, exp_payload, None, 1)
        .await
        .unwrap();
    let exp_id = exp["id"].as_i64().unwrap();

    let ms_payload = rust_api::db::milestones::MilestonePayload {
        title: "Foundation".to_string(),
        billing_percentage: 20.0,
        amount: 1000.0,
        status: Some("Completed".to_string()),
        invoice_id: None,
        meta_json: serde_json::json!({}),
    };
    let ms = rust_api::db::milestones::save_milestone(&conn, 1, 1, ms_payload, None, 1)
        .await
        .unwrap();
    let ms_id = ms["id"].as_i64().unwrap();

    // Org 2 user tries to delete Org 1's expense -> Must fail with ResourceNotFound
    let err_exp = rust_api::db::expenses::delete_expense(&conn, 2, exp_id, 2)
        .await
        .unwrap_err();
    assert!(matches!(
        err_exp,
        rust_api::error::AppError::ResourceNotFound
    ));

    // Expense in Org 1 still exists
    assert!(
        rust_api::db::expenses::find_by_id(&conn, 1, exp_id)
            .await
            .unwrap()
            .is_some()
    );

    // Org 2 user tries to delete Org 1's milestone -> Must fail with ResourceNotFound
    let err_ms = rust_api::db::milestones::delete_milestone(&conn, 2, ms_id, 2)
        .await
        .unwrap_err();
    assert!(matches!(
        err_ms,
        rust_api::error::AppError::ResourceNotFound
    ));

    // Milestone in Org 1 still exists
    assert!(
        rust_api::db::milestones::find_by_id(&conn, 1, ms_id)
            .await
            .unwrap()
            .is_some()
    );
}

#[tokio::test]
async fn test_empty_enabled_modules_disables_all_optional_modules() {
    let state = setup_test_db().await;
    let conn = state.conn().unwrap();
    // Insert Org 6 with enabled_modules = '[]' (explicit empty list)
    state
        .execute(
            "INSERT INTO orgs (id, slug, name, status, business_type, enabled_modules) VALUES (6, 'org-6', 'Org Six', 'active', 'subcontractor', '[]')",
            (),
        )
        .await
        .unwrap();

    let ctx = rust_api::auth::OrgContext::new(
        6,
        1,
        "owner".to_string(),
        "trial".to_string(),
        false,
        rust_api::auth::active_modules_for_org(&conn, 6)
            .await
            .unwrap(),
    );

    // Base module 'team' is always enabled
    assert!(ctx.require_module(&conn, "team").await.is_ok());

    // 'projects' is in subcontractor preset, BUT org 6 explicitly set enabled_modules to '[]'
    // It must NOT fall back to subcontractor preset!
    let err = ctx.require_module(&conn, "projects").await.unwrap_err();
    assert!(matches!(
        err,
        rust_api::error::AppError::ModuleNotEnabled(ref m) if m == "projects"
    ));

    let err2 = ctx.require_module(&conn, "clients").await.unwrap_err();
    assert!(matches!(
        err2,
        rust_api::error::AppError::ModuleNotEnabled(ref m) if m == "clients"
    ));
}

#[tokio::test]
async fn test_org_table_without_enabled_modules_column() {
    let db = libsql::Builder::new_local(":memory:")
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();

    // Create orgs table matching exact migration 9 schema (NO enabled_modules column)
    conn.execute(
        "CREATE TABLE orgs (
            id INTEGER PRIMARY KEY,
            slug TEXT NOT NULL,
            name TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'active',
            business_type TEXT NOT NULL DEFAULT 'subcontractor',
            plan_id TEXT NOT NULL DEFAULT 'trial'
        )",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, business_type, plan_id) VALUES (7, 'org-7', 'Org Seven', 'active', 'subcontractor', 'trial')",
        (),
    )
    .await
    .unwrap();

    let ctx = rust_api::auth::OrgContext::new(
        7,
        1,
        "owner".to_string(),
        "trial".to_string(),
        false,
        rust_api::auth::active_modules_for_org(&conn, 7)
            .await
            .unwrap(),
    );

    // Must not panic with 'no such column: enabled_modules' and should use preset
    assert!(ctx.require_module(&conn, "projects").await.is_ok());
    assert!(ctx.require_module(&conn, "team").await.is_ok());
    // 'employees' is not in subcontractor preset
    let err = ctx.require_module(&conn, "employees").await.unwrap_err();
    assert!(matches!(
        err,
        rust_api::error::AppError::ModuleNotEnabled(ref m) if m == "employees"
    ));
}

#[tokio::test]
async fn test_documents_route_invalid_kind_returns_422() {
    let state = setup_test_db().await;
    let token = create_valid_token("1");
    let app = create_router(state.clone());

    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1/documents?kind=invalid_kind")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    let err_json: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(err_json["detail"], "kind must be quote or invoice");
}

#[tokio::test]
async fn test_all_modules_write_operations_emit_domain_events() {
    let state = setup_test_db().await;

    // 1. Employee
    let emp_payload: rust_api::db::employees::EmployeePayload =
        serde_json::from_value(serde_json::json!({
            "name": "Jane Doe",
            "email": "jane@example.com",
            "phone": "+123456789",
            "role": "Engineer",
            "department": "Core",
            "salary": 120000.0,
            "joining_date": "2026-01-01",
            "status": "Active"
        }))
        .unwrap();
    let conn = state.conn().unwrap();
    let emp = rust_api::db::employees::save_employee(&conn, 1, Some(1), emp_payload, None, true)
        .await
        .unwrap();
    let emp_id = emp["id"].as_i64().unwrap();

    // 2. Document
    let doc_payload = rust_api::db::documents::DocumentPayload {
        kind: "invoice".to_string(),
        client_id: Some(1),
        project_id: Some(1),
        reference: Some("INV-001".to_string()),
        recipient: Some("Acme Corp".to_string()),
        client_email: "acme@example.com".to_string(),
        client_address: "123 Main St".to_string(),
        status: "open".to_string(),
        issue_date: Some("2026-11-22".to_string()),
        due_date: Some("2026-12-22".to_string()),
        notes: "Thank you".to_string(),
        tax_percent: 10.0,
        items_json: serde_json::json!([{"desc": "Consulting", "qty": 1, "rate": 500}]),
        total: 550.0,
        balance_due: 550.0,
        meta_json: serde_json::json!({}),
        ..Default::default()
    };
    let doc = rust_api::db::documents::save_document(&conn, 1, doc_payload, None, 1)
        .await
        .unwrap();
    let doc_id = doc["id"].as_i64().unwrap();

    // 3. Verify events recorded with autoincrement integer ID and payload_json
    let mut rows = state
        .query(
            "SELECT id, org_id, event_type, entity_type, entity_id, payload_json, created_by_user_id \
             FROM events WHERE org_id = 1 AND entity_type IN ('employees', 'documents') ORDER BY id ASC",
            (),
        )
        .await
        .unwrap();

    let mut events = Vec::new();
    while let Some(row) = rows.next().await.unwrap() {
        let event_json = rust_api::db::row_to_json(&row).unwrap();
        assert!(event_json["id"].as_i64().unwrap() > 0);
        assert_eq!(event_json["created_by_user_id"], 1);
        events.push((
            event_json["event_type"].as_str().unwrap().to_string(),
            event_json["entity_type"].as_str().unwrap().to_string(),
            event_json["entity_id"].as_i64().unwrap(),
        ));
    }

    assert!(events.contains(&(
        "employee.created".to_string(),
        "employees".to_string(),
        emp_id
    )));
    assert!(events.contains(&(
        "document.created".to_string(),
        "documents".to_string(),
        doc_id
    )));

    // 4. Test archive events while preserving history.
    rust_api::db::employees::archive_employee(&conn, 1, Some(1), emp_id)
        .await
        .unwrap();
    rust_api::db::documents::set_document_archived(&conn, 1, doc_id, 1, true)
        .await
        .unwrap();

    let mut del_rows = state
        .query(
            "SELECT event_type, entity_type, entity_id FROM events WHERE event_type IN ('employee.archived', 'document.archived')",
            (),
        )
        .await
        .unwrap();

    let mut del_events = Vec::new();
    while let Some(row) = del_rows.next().await.unwrap() {
        let j = rust_api::db::row_to_json(&row).unwrap();
        del_events.push(j["event_type"].as_str().unwrap().to_string());
    }
    assert!(del_events.contains(&"employee.archived".to_string()));
    assert!(del_events.contains(&"document.archived".to_string()));
}

#[tokio::test]
async fn test_unit_of_work_emits_events_with_user_id_and_integer_id() {
    let state = setup_test_db().await;
    let conn = state.conn().unwrap();
    let mut uow = rust_api::db::uow::UnitOfWork::new(&conn, 1).with_user(42);

    uow.add(
        "INSERT INTO clients (org_id, name, status) VALUES (1, 'UOW Client', 'Active') RETURNING id"
            .to_string(),
        vec![],
    );
    uow.event(
        "client.created",
        "clients",
        rust_api::db::uow::EntityId::Latest("clients"),
        serde_json::json!({"action": "uow_test"}),
    );
    uow.commit().await.unwrap();

    let mut rows = state
        .query(
            "SELECT id, org_id, event_type, entity_type, entity_id, payload_json, created_by_user_id \
             FROM events WHERE org_id = 1 AND event_type = 'client.created'",
            (),
        )
        .await
        .unwrap();

    let row = rows.next().await.unwrap().expect("Event should exist");
    let event_json = rust_api::db::row_to_json(&row).unwrap();

    assert!(event_json["id"].as_i64().unwrap() > 0);
    assert_eq!(event_json["org_id"], 1);
    assert_eq!(event_json["created_by_user_id"], 42);
    assert_eq!(event_json["payload_json"]["action"], "uow_test");
}
