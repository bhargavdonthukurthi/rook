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

async fn setup_domain5_test_db() -> AppState {
    let db_path = std::env::temp_dir().join(format!("test_domain5_{}.db", uuid::Uuid::new_v4()));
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
            account_sales_tax_enabled INTEGER NOT NULL DEFAULT 0, account_sales_prices_include_tax INTEGER NOT NULL DEFAULT 0,
            account_sales_tax_rate REAL, account_sales_tax_label TEXT NOT NULL DEFAULT 'Tax',
            created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            timezone TEXT NOT NULL DEFAULT 'UTC',
            meta_json TEXT NOT NULL DEFAULT '{}', business_type TEXT NOT NULL DEFAULT 'general',
            enabled_modules TEXT NOT NULL DEFAULT '["employees", "payroll", "timesheets", "financials"]',
            plan_id TEXT NOT NULL DEFAULT 'trial'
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
        r#"CREATE TABLE departments (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL,
            code TEXT NOT NULL DEFAULT '', is_active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(org_id, name COLLATE NOCASE)
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE employee_assignments (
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
        r#"CREATE TABLE employee_documents (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            document_type TEXT NOT NULL, title TEXT NOT NULL,
            document_number_masked TEXT NOT NULL DEFAULT '', issue_date TEXT, expiry_date TEXT,
            status TEXT NOT NULL DEFAULT 'VERIFIED', file_url TEXT NOT NULL DEFAULT '',
            attachment_id INTEGER, notes TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE employee_compensation (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            pay_type TEXT NOT NULL DEFAULT 'monthly_salary', rate_minor INTEGER NOT NULL DEFAULT 0,
            currency TEXT NOT NULL DEFAULT 'USD', overtime_rate_minor INTEGER NOT NULL DEFAULT 0,
            overtime_multiplier REAL NOT NULL DEFAULT 1.5, effective_from TEXT NOT NULL, effective_to TEXT,
            notes TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            standard_hours_per_day REAL NOT NULL DEFAULT 8.0,
            standard_hours_per_week REAL NOT NULL DEFAULT 40.0,
            pay_group_id INTEGER, status TEXT NOT NULL DEFAULT 'ACTIVE',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE compensation_components (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, compensation_id INTEGER NOT NULL,
            component_type TEXT NOT NULL, name TEXT NOT NULL, amount_minor INTEGER NOT NULL DEFAULT 0,
            percentage REAL NOT NULL DEFAULT 0, frequency TEXT NOT NULL DEFAULT 'RECURRING',
            is_taxable INTEGER NOT NULL DEFAULT 1, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE employee_leaves (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            leave_type TEXT NOT NULL DEFAULT 'UNPAID',
            start_date TEXT NOT NULL, end_date TEXT NOT NULL,
            days_count REAL NOT NULL DEFAULT 1.0, hours_count REAL NOT NULL DEFAULT 8.0,
            status TEXT NOT NULL DEFAULT 'APPROVED',
            reason TEXT NOT NULL DEFAULT '', approved_by_user_id INTEGER, approved_date TEXT,
            meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE employee_advances (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            advance_number TEXT NOT NULL, advance_type TEXT NOT NULL DEFAULT 'SALARY',
            amount_minor INTEGER NOT NULL DEFAULT 0, disbursed_date TEXT,
            status TEXT NOT NULL DEFAULT 'REQUESTED', approved_by_user_id INTEGER,
            approved_date TEXT, repaid_amount_minor INTEGER NOT NULL DEFAULT 0,
            recovery_method TEXT NOT NULL DEFAULT 'NEXT_PAYROLL', notes TEXT NOT NULL DEFAULT '',
            currency TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE employee_loans (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            loan_number TEXT NOT NULL, principal_minor INTEGER NOT NULL DEFAULT 0,
            interest_rate REAL NOT NULL DEFAULT 0.0, term_months INTEGER NOT NULL DEFAULT 12,
            monthly_installment_minor INTEGER NOT NULL DEFAULT 0, disbursed_date TEXT,
            status TEXT NOT NULL DEFAULT 'REQUESTED', total_repaid_minor INTEGER NOT NULL DEFAULT 0,
            balance_minor INTEGER NOT NULL DEFAULT 0, approved_by_user_id INTEGER,
            approved_date TEXT, notes TEXT NOT NULL DEFAULT '',
            currency TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE employee_reimbursements (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            claim_number TEXT NOT NULL, expense_date TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'TRAVEL', amount_minor INTEGER NOT NULL DEFAULT 0,
            description TEXT NOT NULL DEFAULT '', receipt_url TEXT NOT NULL DEFAULT '',
            project_id INTEGER, contract_id INTEGER, is_billable INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'DRAFT', approved_by_user_id INTEGER,
            approved_date TEXT, rejection_reason TEXT NOT NULL DEFAULT '',
            payment_method TEXT NOT NULL DEFAULT 'PAYROLL', payment_reference TEXT NOT NULL DEFAULT '', paid_date TEXT,
            currency TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE employee_ledger (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            entry_date TEXT NOT NULL, entry_type TEXT NOT NULL, amount_minor INTEGER NOT NULL DEFAULT 0,
            direction TEXT NOT NULL, reference_type TEXT NOT NULL DEFAULT '',
            reference_id INTEGER, notes TEXT NOT NULL DEFAULT '',
            currency TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE pay_groups (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL,
            name TEXT NOT NULL, frequency TEXT NOT NULL DEFAULT 'MONTHLY',
            standard_hours_per_day REAL NOT NULL DEFAULT 8.0,
            standard_hours_per_week REAL NOT NULL DEFAULT 40.0,
            description TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE pay_rate_rules (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL,
            rule_type TEXT NOT NULL DEFAULT 'WORKER_PROJECT',
            employee_id INTEGER, project_id INTEGER, location TEXT NOT NULL DEFAULT '',
            role TEXT NOT NULL DEFAULT '', rate_minor INTEGER NOT NULL DEFAULT 0,
            overtime_rate_minor INTEGER NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'USD',
            effective_from TEXT NOT NULL, effective_to TEXT,
            notes TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE timesheets (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            project_id INTEGER, contract_id INTEGER, invoice_id INTEGER, billed_at TEXT,
            work_date TEXT NOT NULL, start_time TEXT, end_time TEXT,
            break_minutes INTEGER NOT NULL DEFAULT 0, total_hours REAL NOT NULL DEFAULT 0,
            regular_hours REAL NOT NULL DEFAULT 0, overtime_hours REAL NOT NULL DEFAULT 0,
            is_billable INTEGER NOT NULL DEFAULT 1, billing_category TEXT NOT NULL DEFAULT 'standard',
            cost_rate_minor INTEGER NOT NULL DEFAULT 0, cost_pay_type TEXT NOT NULL DEFAULT 'hourly',
            cost_overtime_rate_minor INTEGER NOT NULL DEFAULT 0, billing_rate_minor INTEGER NOT NULL DEFAULT 0,
            billing_overtime_rate_minor INTEGER NOT NULL DEFAULT 0, cost_amount_minor INTEGER NOT NULL DEFAULT 0,
            billable_amount_minor INTEGER NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '',
            location TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'DRAFT',
            submitted_at TEXT, submitted_by_user_id INTEGER, approved_at TEXT, approved_by_user_id INTEGER,
            rejection_reason TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE payroll_runs (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL,
            run_number TEXT NOT NULL, title TEXT NOT NULL,
            period_start TEXT NOT NULL, period_end TEXT NOT NULL, pay_date TEXT NOT NULL,
            currency TEXT NOT NULL DEFAULT 'USD',
            total_gross_minor INTEGER NOT NULL DEFAULT 0,
            total_deductions_minor INTEGER NOT NULL DEFAULT 0,
            total_reimbursements_minor INTEGER NOT NULL DEFAULT 0,
            total_net_minor INTEGER NOT NULL DEFAULT 0,
            employees_count INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'DRAFT',
            approved_by_user_id INTEGER, approved_date TEXT,
            paid_date TEXT, payment_reference TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            employee_ids_json TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE payslips (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL,
            payroll_run_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            payslip_number TEXT NOT NULL,
            period_start TEXT NOT NULL, period_end TEXT NOT NULL, pay_date TEXT NOT NULL,
            currency TEXT NOT NULL DEFAULT 'USD',
            basic_salary_minor INTEGER NOT NULL DEFAULT 0,
            allowances_minor INTEGER NOT NULL DEFAULT 0,
            overtime_pay_minor INTEGER NOT NULL DEFAULT 0,
            gross_pay_minor INTEGER NOT NULL DEFAULT 0,
            statutory_deductions_minor INTEGER NOT NULL DEFAULT 0,
            advance_deduction_minor INTEGER NOT NULL DEFAULT 0,
            loan_deduction_minor INTEGER NOT NULL DEFAULT 0,
            other_deductions_minor INTEGER NOT NULL DEFAULT 0,
            total_deductions_minor INTEGER NOT NULL DEFAULT 0,
            reimbursements_minor INTEGER NOT NULL DEFAULT 0,
            net_pay_minor INTEGER NOT NULL DEFAULT 0,
            regular_hours REAL NOT NULL DEFAULT 0.0,
            overtime_hours REAL NOT NULL DEFAULT 0.0,
            status TEXT NOT NULL DEFAULT 'DRAFT',
            line_items_json TEXT NOT NULL DEFAULT '[]',
            notes TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE projects (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL,
            code TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'Active',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE contracts (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, project_id INTEGER,
            title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ACTIVE',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE attachments (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER,
            file_name TEXT NOT NULL, file_url TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    // Mirror the archive columns installed by migration 72 in this minimal fixture.
    for table in [
        "projects",
        "timesheets",
        "employee_advances",
        "employee_loans",
        "employee_reimbursements",
        "payroll_runs",
        "contracts",
        "pay_groups",
        "pay_rate_rules",
        "employee_compensation",
        "employee_documents",
        "attachments",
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

    conn.execute(
        "ALTER TABLE attachments ADD COLUMN deletion_started_at TEXT",
        (),
    )
    .await
    .unwrap();

    // Seed Orgs & Users
    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency) VALUES (1, 'workforce-org', 'Workforce Corp', 'USD')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency) VALUES (2, 'other-org', 'Other Corp', 'EUR')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO users (id, username, email) VALUES (1, 'wf_owner', 'owner@workforce.com')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO users (id, username, email) VALUES (2, 'wf_admin', 'admin@workforce.com')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO users (id, username, email) VALUES (3, 'wf_member', 'member@workforce.com')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO users (id, username, email) VALUES (4, 'org2_user', 'user@other.com')",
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
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 2, 'admin')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 3, 'member')",
        (),
    )
    .await
    .unwrap();

    // User 4 only in org 2
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (2, 4, 'owner')",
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
        jwt_secret: "test_jwt_secret_workforce_domain5".to_string(),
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

fn create_auth_token(user_id: i64, secret: &str) -> String {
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
        &EncodingKey::from_secret(secret.as_bytes()).unwrap(),
    )
    .unwrap()
}

#[tokio::test]
async fn test_employee_crud_and_code_generation() {
    let state = setup_domain5_test_db().await;
    let app = create_router(state.clone());
    let token = create_auth_token(1, &state.config.jwt_secret);

    // 1. Create employee without code -> auto-generates EMP-0001
    let create_payload = json!({
        "name": "Alice Johnson",
        "email": "alice@workforce.com",
        "phone": "+1234567890",
        "department": "Engineering",
        "role": "Senior Engineer",
        "joining_date": "2026-01-15",
        "employment_type": "FULL_TIME",
        "national_id": "NAT-987654",
        "passport_number": "PASS-112233"
    });
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/employees")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&create_payload).unwrap()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = res.into_body().collect().await.unwrap().to_bytes();
    let emp: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(emp["name"], "Alice Johnson");
    assert_eq!(emp["employee_code"], "EMP-0001");
    let emp_id = emp["id"].as_i64().unwrap();

    // 2. Get employee details
    let req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/1/employees/{}", emp_id))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = res.into_body().collect().await.unwrap().to_bytes();
    let fetched: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(fetched["name"], "Alice Johnson");

    // 3. Reveal PII endpoint
    let req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/1/employees/{}/pii", emp_id))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = res.into_body().collect().await.unwrap().to_bytes();
    let pii_fetched: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(pii_fetched["name"], "Alice Johnson");

    // 4. Update employee
    let update_payload = json!({
        "role": "Staff Engineer"
    });
    let req = Request::builder()
        .method("PUT")
        .uri(format!("/api/v1/organizations/1/employees/{}", emp_id))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&update_payload).unwrap()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = res.into_body().collect().await.unwrap().to_bytes();
    let updated: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(updated["role"], "Staff Engineer");

    // 5. Terminate employee
    let term_payload = json!({
        "leaving_date": "2026-12-31",
        "termination_reason": "Relocation"
    });
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/employees/{}/terminate",
            emp_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&term_payload).unwrap()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = res.into_body().collect().await.unwrap().to_bytes();
    let terminated: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(terminated["status"], "Terminated");
    assert_eq!(terminated["leaving_date"], "2026-12-31");
}

#[tokio::test]
async fn test_manager_hierarchy_cycle_prevention() {
    let state = setup_domain5_test_db().await;
    let app = create_router(state.clone());
    let token = create_auth_token(1, &state.config.jwt_secret);

    // Create Employee A (Bob)
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/employees")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"name": "Bob"})).unwrap(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let emp_a: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let a_id = emp_a["id"].as_i64().unwrap();

    // Create Employee B (Charlie)
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/employees")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"name": "Charlie", "manager_id": a_id})).unwrap(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let emp_b: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let b_id = emp_b["id"].as_i64().unwrap();

    // 1. Attempt self-reporting: Set Bob's manager to Bob
    let req = Request::builder()
        .method("PUT")
        .uri(format!("/api/v1/organizations/1/employees/{}", a_id))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"manager_id": a_id})).unwrap(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);

    // 2. Attempt circular hierarchy: Set Bob's manager to Charlie (Charlie reports to Bob)
    let req = Request::builder()
        .method("PUT")
        .uri(format!("/api/v1/organizations/1/employees/{}", a_id))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"manager_id": b_id})).unwrap(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn test_departments_and_compliance_documents() {
    let state = setup_domain5_test_db().await;
    let app = create_router(state.clone());
    let token = create_auth_token(1, &state.config.jwt_secret);

    // 1. Seed department in database
    state
        .execute(
            "INSERT INTO departments (org_id, name, code) VALUES (1, 'Design & UX', 'DES')",
            (),
        )
        .await
        .unwrap();

    // 2. List departments
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/departments")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let depts: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert!(!depts.as_array().unwrap().is_empty());

    // Create an employee for document attachment
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/employees")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"name": "Dave"})).unwrap(),
        ))
        .unwrap();
    let emp: Value = serde_json::from_slice(
        &app.clone()
            .oneshot(req)
            .await
            .unwrap()
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    )
    .unwrap();
    let emp_id = emp["id"].as_i64().unwrap();

    // 3. Add employee document
    let doc_payload = json!({
        "document_type": "PASSPORT",
        "title": "US Passport",
        "expiry_date": "2030-05-15",
        "document_number_masked": "••••1234"
    });
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/employees/{}/documents",
            emp_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&doc_payload).unwrap()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let doc: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(doc["document_type"], "PASSPORT");

    // 4. List employee documents
    let req = Request::builder()
        .method("GET")
        .uri(format!(
            "/api/v1/organizations/1/employees/{}/documents",
            emp_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let docs: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(docs.as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn test_compensation_and_components() {
    let state = setup_domain5_test_db().await;
    let app = create_router(state.clone());
    let token = create_auth_token(1, &state.config.jwt_secret);

    // Create employee
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/employees")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"name": "Emily"})).unwrap(),
        ))
        .unwrap();
    let emp: Value = serde_json::from_slice(
        &app.clone()
            .oneshot(req)
            .await
            .unwrap()
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    )
    .unwrap();
    let emp_id = emp["id"].as_i64().unwrap();

    // 1. Create compensation record with embedded components
    let comp_payload = json!({
        "pay_type": "monthly_salary",
        "rate_minor": 600000, // $6,000.00
        "effective_from": "2026-01-01",
        "currency": "USD",
        "components": [
            {
                "component_type": "ALLOWANCE",
                "name": "Travel Allowance",
                "amount_minor": 50000
            }
        ]
    });
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/employees/{}/compensations",
            emp_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&comp_payload).unwrap()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let comp: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(comp["rate_minor"], 600000);

    // 2. List compensations and verify active compensation
    let req = Request::builder()
        .method("GET")
        .uri(format!(
            "/api/v1/organizations/1/employees/{}/compensations",
            emp_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let comp_list: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let comps = comp_list.as_array().unwrap();
    assert_eq!(comps.len(), 1);
    assert_eq!(comps[0]["components"].as_array().unwrap().len(), 1);

    // 3. Get active compensation
    let req = Request::builder()
        .method("GET")
        .uri(format!(
            "/api/v1/organizations/1/employees/{}/compensations/active",
            emp_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let active_comp: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(active_comp["rate_minor"], 600000);
}

#[tokio::test]
async fn test_employee_financials_lifecycle() {
    let state = setup_domain5_test_db().await;
    let app = create_router(state.clone());
    let token = create_auth_token(1, &state.config.jwt_secret);

    // Create employee
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/employees")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"name": "Frank"})).unwrap(),
        ))
        .unwrap();
    let emp: Value = serde_json::from_slice(
        &app.clone()
            .oneshot(req)
            .await
            .unwrap()
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    )
    .unwrap();
    let emp_id = emp["id"].as_i64().unwrap();

    // 1. Request Advance ($500 = 50000 minor)
    let adv_payload = json!({
        "amount_minor": 50000,
        "advance_type": "SALARY",
        "notes": "Emergency medical"
    });
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/employees/{}/advances",
            emp_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&adv_payload).unwrap()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let adv: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(adv["status"], "REQUESTED");
    let adv_id = adv["id"].as_i64().unwrap();

    // 2. Disburse Advance
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/advances/{}/disburse",
            adv_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"disbursed_date": "2026-02-01"})).unwrap(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let disbursed_adv: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(disbursed_adv["status"], "DISBURSED");

    // 3. Repay part of Advance ($200 = 20000 minor)
    let req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/1/advances/{}/repay", adv_id))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"amount_minor": 20000})).unwrap(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let repaid_adv: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(repaid_adv["repaid_amount_minor"], 20000);
    assert_eq!(repaid_adv["status"], "DISBURSED");

    // 4. Request Loan ($1,200 = 120000 minor, 12 months term -> monthly 10000)
    let loan_payload = json!({
        "principal_minor": 120000,
        "term_months": 12,
        "notes": "Home repair loan"
    });
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/employees/{}/loans",
            emp_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&loan_payload).unwrap()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let loan: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(loan["monthly_installment_minor"], 10000);
    let loan_id = loan["id"].as_i64().unwrap();

    // 5. Disburse Loan
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/loans/{}/disburse",
            loan_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"disbursed_date": "2026-02-01"})).unwrap(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let disbursed_loan: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(disbursed_loan["status"], "ACTIVE");
    assert_eq!(disbursed_loan["balance_minor"], 120000);

    // 6. Submit Reimbursement Claim ($80 = 8000 minor)
    let reim_payload = json!({
        "category": "TRAVEL",
        "amount_minor": 8000,
        "expense_date": "2026-02-10",
        "description": "Client travel taxi fare"
    });
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/employees/{}/reimbursements",
            emp_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&reim_payload).unwrap()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let reim: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(reim["status"], "DRAFT");
    let reim_id = reim["id"].as_i64().unwrap();

    // Submit claim
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/reimbursements/{}/submit",
            reim_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // Approve claim
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/reimbursements/{}/approve",
            reim_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // 7. Verify Employee Ledger
    let req = Request::builder()
        .method("GET")
        .uri(format!(
            "/api/v1/organizations/1/employees/{}/ledger",
            emp_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let ledger_res: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let entries = ledger_res.as_array().unwrap();
    assert!(entries.len() >= 3); // Advance disbursement, Advance partial repayment, Loan disbursement

    // 8. Financial Summary
    let req = Request::builder()
        .method("GET")
        .uri(format!(
            "/api/v1/organizations/1/employees/{}/financial-summary",
            emp_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let summary: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(summary["total_advance_balance_minor"], 30000); // 50000 - 20000
    assert_eq!(summary["total_loan_balance_minor"], 120000);
}

#[tokio::test]
async fn test_timesheets_logging_and_approval() {
    let state = setup_domain5_test_db().await;
    let app = create_router(state.clone());
    let token = create_auth_token(1, &state.config.jwt_secret);
    let member_token = create_auth_token(3, &state.config.jwt_secret);

    // Create employee
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/employees")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"name": "Grace"})).unwrap(),
        ))
        .unwrap();
    let emp: Value = serde_json::from_slice(
        &app.clone()
            .oneshot(req)
            .await
            .unwrap()
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    )
    .unwrap();
    let emp_id = emp["id"].as_i64().unwrap();

    // 1. A member logs a timesheet (8 total hours); it starts as a draft
    let ts_payload = json!({
        "employee_id": emp_id,
        "work_date": "2026-03-02", // Monday
        "total_hours": 8.0,
        "is_billable": true,
        "notes": "Feature development"
    });
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/timesheets")
        .header("Authorization", format!("Bearer {}", member_token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&ts_payload).unwrap()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let ts: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(ts["status"], "DRAFT");
    assert_eq!(ts["total_hours"], 8.0);
    let ts_id = ts["id"].as_i64().unwrap();

    // 2. Submit Timesheet via /timesheets/status
    let status_payload = json!({
        "status": "SUBMITTED",
        "timesheet_ids": [ts_id]
    });
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/timesheets/status")
        .header("Authorization", format!("Bearer {}", member_token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&status_payload).unwrap()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // Verify status is SUBMITTED
    let req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/1/timesheets/{}", ts_id))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let ts_get: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(ts_get["status"], "SUBMITTED");

    // 3. Approve Timesheet via /timesheets/status
    let approve_payload = json!({
        "status": "APPROVED",
        "timesheet_ids": [ts_id]
    });
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/timesheets/status")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&approve_payload).unwrap()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // 4. Non-admin cannot delete approved timesheet
    let req = Request::builder()
        .method("DELETE")
        .uri(format!("/api/v1/organizations/1/timesheets/{}", ts_id))
        .header("Authorization", format!("Bearer {}", member_token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn test_payroll_run_calculation_and_settlement() {
    let state = setup_domain5_test_db().await;
    let app = create_router(state.clone());
    let token = create_auth_token(1, &state.config.jwt_secret);

    // 1. Create Employee with active compensation ($5,000.00 / month = 500000 minor)
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/employees")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"name": "Hannah", "joining_date": "2026-01-01"})).unwrap(),
        ))
        .unwrap();
    let emp: Value = serde_json::from_slice(
        &app.clone()
            .oneshot(req)
            .await
            .unwrap()
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    )
    .unwrap();
    let emp_id = emp["id"].as_i64().unwrap();

    let comp_payload = json!({
        "pay_type": "monthly_salary",
        "rate_minor": 500000,
        "effective_from": "2026-01-01",
        "currency": "USD"
    });
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/employees/{}/compensations",
            emp_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&comp_payload).unwrap()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // 2. Disburse an advance ($300.00 = 30000 minor)
    let adv_payload = json!({
        "amount_minor": 30000,
        "advance_type": "SALARY"
    });
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/employees/{}/advances",
            emp_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&adv_payload).unwrap()))
        .unwrap();
    let adv: Value = serde_json::from_slice(
        &app.clone()
            .oneshot(req)
            .await
            .unwrap()
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    )
    .unwrap();
    let adv_id = adv["id"].as_i64().unwrap();

    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/advances/{}/disburse",
            adv_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"disbursed_date": "2026-03-01"})).unwrap(),
        ))
        .unwrap();
    let _ = app.clone().oneshot(req).await.unwrap();

    // 3. Create Draft Payroll Run for March 2026
    let run_payload = json!({
        "title": "March 2026 Payroll",
        "period_start": "2026-03-01",
        "period_end": "2026-03-31",
        "pay_date": "2026-03-31"
    });
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/payroll-runs")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&run_payload).unwrap()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let run: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(run["status"], "DRAFT");
    let run_id = run["id"].as_i64().unwrap();

    // 4. Calculate Payroll
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/payroll-runs/{}/calculate",
            run_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let calc_run: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(calc_run["total_gross_minor"], 500000);
    assert_eq!(calc_run["total_deductions_minor"], 30000); // 30000 advance deducted
    assert_eq!(calc_run["total_net_minor"], 470000); // 500000 - 30000

    // 5. Approve Payroll Run
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/payroll-runs/{}/approve",
            run_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let approved_run: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(approved_run["status"], "APPROVED");

    // 6. Pay / Disburse Payroll Run
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/payroll-runs/{}/pay",
            run_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"payment_reference": "WIRE-2026-03"})).unwrap(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let paid_run: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(paid_run["status"], "PAID");

    // 7. Verify Advance is now REPAID automatically
    let req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/1/advances/{}", adv_id))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let check_adv: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(check_adv["status"], "REPAID");
    assert_eq!(check_adv["repaid_amount_minor"], 30000);

    let reverse = |body: Value| {
        Request::builder()
            .method("POST")
            .uri(format!(
                "/api/v1/organizations/1/payroll-runs/{run_id}/reverse-payment"
            ))
            .header("Authorization", format!("Bearer {}", token))
            .header("Content-Type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    };
    assert_eq!(
        app.clone()
            .oneshot(reverse(json!({"reason": "Recorded by mistake"})))
            .await
            .unwrap()
            .status(),
        StatusCode::BAD_REQUEST
    );
    let conn = state.conn().unwrap();
    conn.execute(
        "UPDATE employee_advances SET repaid_amount_minor = 29999 WHERE id = ?",
        [adv_id],
    )
    .await
    .unwrap();
    assert_eq!(
        app.clone()
            .oneshot(reverse(
                json!({"no_payment_sent": true, "reason": "Recorded by mistake"})
            ))
            .await
            .unwrap()
            .status(),
        StatusCode::CONFLICT
    );
    conn.execute(
        "UPDATE employee_advances SET repaid_amount_minor = 30000 WHERE id = ?",
        [adv_id],
    )
    .await
    .unwrap();
    let response = app
        .clone()
        .oneshot(reverse(
            json!({"no_payment_sent": true, "reason": "Recorded by mistake"}),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let reversed: Value =
        serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(reversed["status"], "REVERSED");
    assert_eq!(
        app.clone()
            .oneshot(reverse(json!({"no_payment_sent": true, "reason": "Again"})))
            .await
            .unwrap()
            .status(),
        StatusCode::CONFLICT
    );
    let mut rows = conn
        .query(
            "SELECT repaid_amount_minor, status FROM employee_advances WHERE id = ?",
            [adv_id],
        )
        .await
        .unwrap();
    let row = rows.next().await.unwrap().unwrap();
    assert_eq!(row.get::<i64>(0).unwrap(), 0);
    assert_eq!(row.get::<String>(1).unwrap(), "DISBURSED");
    drop(rows);
    let mut rows = conn.query("SELECT COUNT(*) FROM employee_ledger WHERE entry_type IN ('PAYROLL_REVERSAL', 'PAYROLL_PAYMENT_REVERSED')", ()).await.unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        2
    );
}

#[tokio::test]
async fn test_workforce_multitenant_isolation() {
    let state = setup_domain5_test_db().await;
    let app = create_router(state.clone());
    let org1_token = create_auth_token(1, &state.config.jwt_secret);

    // Create Employee in Org 1
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/employees")
        .header("Authorization", format!("Bearer {}", org1_token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"name": "Org1 Emp"})).unwrap(),
        ))
        .unwrap();
    let emp: Value = serde_json::from_slice(
        &app.clone()
            .oneshot(req)
            .await
            .unwrap()
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    )
    .unwrap();
    let emp_id = emp["id"].as_i64().unwrap();

    // User 4 is only in Org 2
    let org2_token = create_auth_token(4, &state.config.jwt_secret);

    // User 4 attempts to fetch Org 1 employee via Org 2 path -> 404
    let req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/2/employees/{}", emp_id))
        .header("Authorization", format!("Bearer {}", org2_token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::NOT_FOUND);

    // User 4 attempts to fetch Org 1 employee via Org 1 path -> 404 (Organization not found because user 4 is not a member)
    let req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/1/employees/{}", emp_id))
        .header("Authorization", format!("Bearer {}", org2_token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_payroll_percentage_rules_caps_and_workforce_rbac() {
    let state = setup_domain5_test_db().await;
    let conn = state.db.connect().unwrap();
    conn.execute(
        "INSERT INTO users (id, username, email) VALUES (5, 'wf_cashier', 'cashier@workforce.com')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 5, 'cashier')",
        (),
    )
    .await
    .unwrap();

    let app = create_router(state.clone());
    let owner_token = create_auth_token(1, &state.config.jwt_secret);
    let member_token = create_auth_token(3, &state.config.jwt_secret);
    let cashier_token = create_auth_token(5, &state.config.jwt_secret);

    // Create employee, monthly salary (100000 minor = 1000.00), 10% allowance, 5% tax
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/employees")
        .header("Authorization", format!("Bearer {}", owner_token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"name": "Priya", "joining_date": "2026-01-01"})).unwrap(),
        ))
        .unwrap();
    let emp: Value = serde_json::from_slice(
        &app.clone()
            .oneshot(req)
            .await
            .unwrap()
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    )
    .unwrap();
    let emp_id = emp["id"].as_i64().unwrap();

    let comp_payload = json!({
        "pay_type": "monthly_salary",
        "rate_minor": 100000,
        "effective_from": "2026-01-01",
        "currency": "USD",
        "components": [
            {"component_type": "EARNING", "name": "HRA", "percentage": 10.0, "amount_minor": 0},
            {"component_type": "DEDUCTION", "name": "TDS", "percentage": 5.0, "amount_minor": 0}
        ]
    });
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/employees/{}/compensations",
            emp_id
        ))
        .header("Authorization", format!("Bearer {}", owner_token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&comp_payload).unwrap()))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::OK
    );

    // Pay rate rules with is_active=true filter must not reference non-existent SQL column
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/pay-rate-rules?is_active=true")
        .header("Authorization", format!("Bearer {}", owner_token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::OK
    );

    // Advance 20000 with installments_count=2 in meta_json
    let req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/1/employees/{}/advances", emp_id))
        .header("Authorization", format!("Bearer {}", owner_token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"amount_minor": 20000, "advance_type": "SALARY", "recovery_method": "INSTALLMENTS", "meta_json": {"installments_count": 2}})).unwrap(),
        ))
        .unwrap();
    let adv: Value = serde_json::from_slice(
        &app.clone()
            .oneshot(req)
            .await
            .unwrap()
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    )
    .unwrap();
    let adv_id = adv["id"].as_i64().unwrap();

    // Disburse advance
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/advances/{}/disburse",
            adv_id
        ))
        .header("Authorization", format!("Bearer {}", owner_token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"disbursed_date": "2026-04-01"})).unwrap(),
        ))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::OK
    );

    // Reject zero/negative repayment
    let req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/1/advances/{}/repay", adv_id))
        .header("Authorization", format!("Bearer {}", owner_token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"amount_minor": -500})).unwrap(),
        ))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::UNPROCESSABLE_ENTITY
    );

    // Create + calculate + approve + pay payroll run
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/payroll-runs")
        .header("Authorization", format!("Bearer {}", owner_token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "title": "April 2026 Payroll",
                "period_start": "2026-04-01",
                "period_end": "2026-04-30",
                "pay_date": "2026-04-30",
                "employee_ids": [emp_id]
            }))
            .unwrap(),
        ))
        .unwrap();
    let run: Value = serde_json::from_slice(
        &app.clone()
            .oneshot(req)
            .await
            .unwrap()
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    )
    .unwrap();
    let run_id = run["id"].as_i64().unwrap();

    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/payroll-runs/{}/calculate",
            run_id
        ))
        .header("Authorization", format!("Bearer {}", owner_token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let calc: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    // Base 100000 + 10% HRA (10000) = 110000 gross; 5% TDS (5000) + half advance (10000) = 15000 deductions -> 95000 net
    assert_eq!(calc["total_gross_minor"], 110000);
    assert_eq!(calc["total_deductions_minor"], 15000);
    assert_eq!(calc["total_net_minor"], 95000);

    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/payroll-runs/{}/approve",
            run_id
        ))
        .header("Authorization", format!("Bearer {}", owner_token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::OK
    );

    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/payroll-runs/{}/pay",
            run_id
        ))
        .header("Authorization", format!("Bearer {}", owner_token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"payment_reference": "ACH-1"})).unwrap(),
        ))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::OK
    );

    // Paying again must return error (non-200)
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/payroll-runs/{}/pay",
            run_id
        ))
        .header("Authorization", format!("Bearer {}", owner_token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({"payment_reference": "ACH-2"})).unwrap(),
        ))
        .unwrap();
    let second_pay = app.clone().oneshot(req).await.unwrap();
    assert!(
        second_pay.status() == StatusCode::BAD_REQUEST
            || second_pay.status() == StatusCode::CONFLICT
    );

    // RBAC: cashier cannot read any workforce/payroll/financial routes; member cannot approve payroll or repay advances
    for uri in [
        "/api/v1/organizations/1/payroll-runs",
        "/api/v1/organizations/1/payslips",
        "/api/v1/organizations/1/advances",
        "/api/v1/organizations/1/loans",
        "/api/v1/organizations/1/employees",
        "/api/v1/organizations/1/timesheets",
    ] {
        let req = Request::builder()
            .method("GET")
            .uri(uri)
            .header("Authorization", format!("Bearer {}", cashier_token))
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            app.clone().oneshot(req).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
    }
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/payroll-runs/{}/approve",
            run_id
        ))
        .header("Authorization", format!("Bearer {}", member_token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
}

async fn ts_call(
    app: &axum::Router,
    method: &str,
    uri: &str,
    token: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder()
        .method(method)
        .uri(uri)
        .header("Authorization", format!("Bearer {}", token));
    let body = match body {
        Some(v) => {
            builder = builder.header("Content-Type", "application/json");
            Body::from(serde_json::to_vec(&v).unwrap())
        }
        None => Body::empty(),
    };
    let res = app
        .clone()
        .oneshot(builder.body(body).unwrap())
        .await
        .unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

async fn ts_employee(app: &axum::Router, token: &str, name: &str) -> i64 {
    let (status, emp) = ts_call(
        app,
        "POST",
        "/api/v1/organizations/1/employees",
        token,
        Some(json!({ "name": name })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    emp["id"].as_i64().unwrap()
}

#[tokio::test]
async fn test_timesheet_owner_entries_are_approved_and_member_entries_are_drafts() {
    let state = setup_domain5_test_db().await;
    let app = create_router(state.clone());
    let owner = create_auth_token(1, &state.config.jwt_secret);
    let member = create_auth_token(3, &state.config.jwt_secret);
    let emp = ts_employee(&app, &owner, "Ivy").await;
    let uri = "/api/v1/organizations/1/timesheets";

    let (status, by_owner) = ts_call(
        &app,
        "POST",
        uri,
        &owner,
        Some(json!({ "employee_id": emp, "work_date": "2026-03-02", "total_hours": 8.0 })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(by_owner["status"], "APPROVED");
    assert_eq!(by_owner["approved_by_user_id"], 1);

    let (status, by_member) = ts_call(
        &app,
        "POST",
        uri,
        &member,
        Some(json!({ "employee_id": emp, "work_date": "2026-03-03", "total_hours": 8.0 })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(by_member["status"], "DRAFT");

    // An owner editing a member draft approves it.
    let id = by_member["id"].as_i64().unwrap();
    let (status, edited) = ts_call(
        &app,
        "PUT",
        &format!("{uri}/{id}"),
        &owner,
        Some(json!({ "employee_id": emp, "work_date": "2026-03-03", "total_hours": 7.5 })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(edited["status"], "APPROVED");
}

#[tokio::test]
async fn test_timesheet_rejects_invalid_hours_dates_and_breaks() {
    let state = setup_domain5_test_db().await;
    let app = create_router(state.clone());
    let owner = create_auth_token(1, &state.config.jwt_secret);
    let emp = ts_employee(&app, &owner, "Jon").await;
    let uri = "/api/v1/organizations/1/timesheets";

    for bad in [
        json!({ "employee_id": emp, "work_date": "2026-03-02", "total_hours": 25.0 }),
        json!({ "employee_id": emp, "work_date": "2026-03-02", "total_hours": -2.0 }),
        json!({ "employee_id": emp, "work_date": "2026-03-02", "total_hours": 8.0, "break_minutes": 2000 }),
        json!({ "employee_id": emp, "work_date": "not-a-date", "total_hours": 8.0 }),
        json!({ "employee_id": emp, "work_date": "2026-02-30", "total_hours": 8.0 }),
        json!({ "employee_id": emp, "total_hours": 8.0 }),
    ] {
        let (status, body) = ts_call(&app, "POST", uri, &owner, Some(bad.clone())).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad} -> {body}");
    }
    let (_, list) = ts_call(&app, "GET", uri, &owner, None).await;
    assert_eq!(list.as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn test_timesheet_daily_hours_are_capped_across_rows() {
    let state = setup_domain5_test_db().await;
    let app = create_router(state.clone());
    let owner = create_auth_token(1, &state.config.jwt_secret);
    let emp = ts_employee(&app, &owner, "Kai").await;
    let other = ts_employee(&app, &owner, "Lee").await;
    let uri = "/api/v1/organizations/1/timesheets";
    let row =
        |e: i64, h: f64| json!({ "employee_id": e, "work_date": "2026-03-04", "total_hours": h });

    let (status, first) = ts_call(&app, "POST", uri, &owner, Some(row(emp, 16.0))).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = ts_call(&app, "POST", uri, &owner, Some(row(emp, 9.0))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // Other workers are unaffected, and exactly 24 h is allowed.
    let (status, _) = ts_call(&app, "POST", uri, &owner, Some(row(other, 12.0))).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = ts_call(&app, "POST", uri, &owner, Some(row(emp, 8.0))).await;
    assert_eq!(status, StatusCode::OK);
    // Editing a row does not count its own previous hours.
    let id = first["id"].as_i64().unwrap();
    let (status, _) = ts_call(
        &app,
        "PUT",
        &format!("{uri}/{id}"),
        &owner,
        Some(row(emp, 16.0)),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn test_timesheet_week_save_is_atomic() {
    let state = setup_domain5_test_db().await;
    let app = create_router(state.clone());
    let owner = create_auth_token(1, &state.config.jwt_secret);
    let member = create_auth_token(3, &state.config.jwt_secret);
    let emp = ts_employee(&app, &owner, "Max").await;
    let uri = "/api/v1/organizations/1/timesheets/week";
    let list_uri = format!("/api/v1/organizations/1/timesheets?employee_id={emp}");
    let day = |d: &str, h: f64| json!({ "work_date": d, "total_hours": h });

    // One bad row rolls back the whole save.
    let (status, _) = ts_call(
        &app,
        "POST",
        uri,
        &member,
        Some(json!({
            "employee_id": emp, "week_start": "2026-03-02",
            "entries": [day("2026-03-02", 8.0), day("2026-03-03", 30.0)],
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (_, rows) = ts_call(&app, "GET", &list_uri, &owner, None).await;
    assert_eq!(rows.as_array().unwrap().len(), 0);

    // A date outside the week is refused.
    let (status, _) = ts_call(
        &app,
        "POST",
        uri,
        &member,
        Some(json!({
            "employee_id": emp, "week_start": "2026-03-02",
            "entries": [day("2026-03-09", 8.0)],
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Create a week as a member: drafts.
    let (status, saved) = ts_call(
        &app,
        "POST",
        uri,
        &member,
        Some(json!({
            "employee_id": emp, "week_start": "2026-03-02",
            "entries": [day("2026-03-02", 8.0), day("2026-03-03", 8.0), day("2026-03-04", 6.0)],
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved["created"], 3);
    let entries = saved["entries"].as_array().unwrap().clone();
    assert_eq!(entries.len(), 3);
    assert!(entries.iter().all(|e| e["status"] == "DRAFT"));

    // Edit one, remove one, add one; the owner save approves what it writes.
    let id_of = |date: &str| {
        entries.iter().find(|e| e["work_date"] == date).unwrap()["id"]
            .as_i64()
            .unwrap()
    };
    let mut edited = day("2026-03-02", 7.0);
    edited["id"] = json!(id_of("2026-03-02"));
    let (status, saved) = ts_call(
        &app,
        "POST",
        uri,
        &owner,
        Some(json!({
            "employee_id": emp, "week_start": "2026-03-02",
            "entries": [edited, day("2026-03-05", 5.0)],
            "delete_ids": [id_of("2026-03-04")],
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        (
            saved["created"].as_i64(),
            saved["updated"].as_i64(),
            saved["deleted"].as_i64()
        ),
        (Some(1), Some(1), Some(1))
    );
    let entries = saved["entries"].as_array().unwrap().clone();
    assert_eq!(entries.len(), 3);
    let by_date = |d: &str| {
        entries
            .iter()
            .find(|e| e["work_date"] == d)
            .unwrap()
            .clone()
    };
    assert_eq!(by_date("2026-03-02")["total_hours"], 7.0);
    assert_eq!(by_date("2026-03-02")["status"], "APPROVED");
    assert_eq!(by_date("2026-03-05")["status"], "APPROVED");
    assert_eq!(by_date("2026-03-03")["status"], "DRAFT");

    // A member cannot rewrite approved rows through a week save.
    let mut tamper = day("2026-03-02", 1.0);
    tamper["id"] = by_date("2026-03-02")["id"].clone();
    let (status, _) = ts_call(
        &app,
        "POST",
        uri,
        &member,
        Some(json!({ "employee_id": emp, "week_start": "2026-03-02", "entries": [tamper] })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn test_leave_validation_and_date_range_listing() {
    let state = setup_domain5_test_db().await;
    let app = create_router(state.clone());
    let owner = create_auth_token(1, &state.config.jwt_secret);
    let emp = ts_employee(&app, &owner, "Nia").await;
    let create = format!("/api/v1/organizations/1/employees/{emp}/leaves");
    let leave = |from: &str, to: &str, days: f64| json!({ "leave_type": "PAID", "start_date": from, "end_date": to, "days_count": days });

    for bad in [
        leave("2026-03-05", "2026-03-04", 1.0),
        leave("2026-03-05", "2026-03-05", 0.0),
        leave("2026-03-05", "2026-03-05", 400.0),
        leave("nope", "2026-03-05", 1.0),
        json!({ "start_date": "2026-03-05", "end_date": "2026-03-05", "hours_count": 30.0 }),
    ] {
        let (status, body) = ts_call(&app, "POST", &create, &owner, Some(bad.clone())).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad} -> {body}");
    }

    let (status, early) = ts_call(
        &app,
        "POST",
        &create,
        &owner,
        Some(leave("2026-03-02", "2026-03-03", 2.0)),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(early["status"], "APPROVED");
    let (status, _) = ts_call(
        &app,
        "POST",
        &create,
        &owner,
        Some(leave("2026-03-20", "2026-03-20", 1.0)),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let list = |q: &str| format!("/api/v1/organizations/1/leaves?{q}");
    let (_, all) = ts_call(&app, "GET", &list(""), &owner, None).await;
    assert_eq!(all.as_array().unwrap().len(), 2);
    // A week that only overlaps the first leave, including one that straddles the week start.
    let (_, week) = ts_call(
        &app,
        "GET",
        &list("start_date=2026-03-03&end_date=2026-03-09"),
        &owner,
        None,
    )
    .await;
    assert_eq!(week.as_array().unwrap().len(), 1);
    assert_eq!(week[0]["start_date"], "2026-03-02");
    let (_, none) = ts_call(
        &app,
        "GET",
        &list("start_date=2026-03-10&end_date=2026-03-16"),
        &owner,
        None,
    )
    .await;
    assert_eq!(none.as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn payroll_rejects_mixed_currencies_and_counts_split_days_together() {
    let state = setup_domain5_test_db().await;
    let app = create_router(state.clone());
    let token = create_auth_token(1, &state.config.jwt_secret);
    async fn call(
        app: &axum::Router,
        token: &str,
        path: &str,
        payload: Value,
    ) -> (StatusCode, Value) {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/organizations/1{path}"))
                    .header("Authorization", format!("Bearer {token}"))
                    .header("Content-Type", "application/json")
                    .body(Body::from(serde_json::to_vec(&payload).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = response.status();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
    }
    let (status, employee) = call(
        &app,
        &token,
        "/employees",
        json!({
            "name": "Split shift", "joining_date": "2026-01-01"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let employee_id = employee["id"].as_i64().unwrap();
    let (status, _) = call(&app, &token, &format!("/employees/{employee_id}/compensations"), json!({
        "pay_type": "daily", "rate_minor": 16000, "currency": "USD", "effective_from": "2026-01-01"
    })).await;
    assert_eq!(status, StatusCode::OK);
    for hours in [2, 6] {
        let (status, _) = call(
            &app,
            &token,
            "/timesheets",
            json!({
                "employee_id": employee_id, "work_date": "2026-03-02", "total_hours": hours
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
    }
    let mut first_paid = false;
    for (currency, expected) in [
        ("USD", StatusCode::OK),
        ("EUR", StatusCode::BAD_REQUEST),
        ("USD", StatusCode::OK),
    ] {
        let (status, run) = call(
            &app,
            &token,
            "/payroll-runs",
            json!({
                "title": format!("{currency} run"), "period_start": "2026-03-01",
                "period_end": "2026-03-31", "pay_date": "2026-03-31",
                "currency": currency, "employee_ids": [employee_id]
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let run_id = run["id"].as_i64().unwrap();
        let (status, calculated) = call(
            &app,
            &token,
            &format!("/payroll-runs/{run_id}/calculate"),
            json!({}),
        )
        .await;
        assert_eq!(status, expected);
        if currency == "USD" {
            assert_eq!(calculated["total_gross_minor"], 16000);
            let (status, _) = call(
                &app,
                &token,
                &format!("/payroll-runs/{run_id}/approve"),
                json!({}),
            )
            .await;
            assert_eq!(status, StatusCode::OK);
            let (status, _) = call(
                &app,
                &token,
                &format!("/payroll-runs/{run_id}/pay"),
                json!({}),
            )
            .await;
            assert_eq!(
                status,
                if first_paid {
                    StatusCode::CONFLICT
                } else {
                    StatusCode::OK
                }
            );
            first_paid = true;
        }
    }

    let (_, worker) = call(
        &app,
        &token,
        "/employees",
        json!({
            "name": "Limited recovery", "joining_date": "2026-01-01"
        }),
    )
    .await;
    let worker_id = worker["id"].as_i64().unwrap();
    let (status, _) = call(&app, &token, &format!("/employees/{worker_id}/compensations"), json!({
        "pay_type": "monthly_salary", "rate_minor": 10000, "currency": "USD", "effective_from": "2026-01-01"
    })).await;
    assert_eq!(status, StatusCode::OK);
    let (status, advance) = call(
        &app,
        &token,
        &format!("/employees/{worker_id}/advances"),
        json!({
            "amount_minor": 20000, "advance_type": "SALARY", "currency": "USD"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let advance_id = advance["id"].as_i64().unwrap();
    let (status, _) = call(
        &app,
        &token,
        &format!("/advances/{advance_id}/disburse"),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, run) = call(
        &app,
        &token,
        "/payroll-runs",
        json!({
            "title": "Recovery limit", "period_start": "2026-03-01", "period_end": "2026-03-31",
            "pay_date": "2026-03-31", "currency": "USD", "employee_ids": [worker_id]
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let run_id = run["id"].as_i64().unwrap();
    let (status, calculated) = call(
        &app,
        &token,
        &format!("/payroll-runs/{run_id}/calculate"),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(calculated["total_deductions_minor"], 10000);
    for action in ["approve", "pay"] {
        let (status, _) = call(
            &app,
            &token,
            &format!("/payroll-runs/{run_id}/{action}"),
            json!({}),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
    }
    let (status, advance) = ts_call(
        &app,
        "GET",
        &format!("/api/v1/organizations/1/advances/{advance_id}"),
        &token,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(advance["repaid_amount_minor"], 10000);

    let (_, worker) = call(
        &app,
        &token,
        "/employees",
        json!({
            "name": "Expense worker", "joining_date": "2026-01-01"
        }),
    )
    .await;
    let worker_id = worker["id"].as_i64().unwrap();
    let (status, _) = call(&app, &token, &format!("/employees/{worker_id}/compensations"), json!({
        "pay_type": "monthly_salary", "rate_minor": 120000, "currency": "USD", "effective_from": "2026-01-01"
    })).await;
    assert_eq!(status, StatusCode::OK);
    let (status, claim) = call(
        &app,
        &token,
        &format!("/employees/{worker_id}/reimbursements"),
        json!({
            "amount_minor": 8000, "category": "TRAVEL", "currency": "USD",
            "expense_date": "2026-03-01", "description": "Travel"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let claim_id = claim["id"].as_i64().unwrap();
    for action in ["submit", "approve"] {
        let (status, _) = call(
            &app,
            &token,
            &format!("/reimbursements/{claim_id}/{action}"),
            json!({}),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
    }
    let (status, run) = call(
        &app,
        &token,
        "/payroll-runs",
        json!({
            "title": "Expense", "period_start": "2026-03-01", "period_end": "2026-03-31",
            "pay_date": "2026-03-31", "currency": "USD", "employee_ids": [worker_id]
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let run_id = run["id"].as_i64().unwrap();
    for action in ["calculate", "approve"] {
        let (status, _) = call(
            &app,
            &token,
            &format!("/payroll-runs/{run_id}/{action}"),
            json!({}),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
    }
    let (status, _) = call(
        &app,
        &token,
        &format!("/reimbursements/{claim_id}/pay"),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = call(
        &app,
        &token,
        &format!("/payroll-runs/{run_id}/pay"),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, run) = ts_call(
        &app,
        "GET",
        &format!("/api/v1/organizations/1/payroll-runs/{run_id}"),
        &token,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(run["status"], "APPROVED");

    let (_, worker) = call(
        &app,
        &token,
        "/employees",
        json!({
            "name": "Fixed overtime", "joining_date": "2026-01-01"
        }),
    )
    .await;
    let worker_id = worker["id"].as_i64().unwrap();
    let (status, _) = call(
        &app,
        &token,
        &format!("/employees/{worker_id}/compensations"),
        json!({
            "pay_type": "hourly", "rate_minor": 2000, "overtime_rate_minor": 4000,
            "overtime_multiplier": 1.5, "currency": "USD", "effective_from": "2026-01-01"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = call(&app, &token, "/timesheets", json!({
        "employee_id": worker_id, "work_date": "2026-03-02", "total_hours": 10, "overtime_hours": 2
    })).await;
    assert_eq!(status, StatusCode::OK);
    let (status, run) = call(
        &app,
        &token,
        "/payroll-runs",
        json!({
            "title": "Overtime", "period_start": "2026-03-01", "period_end": "2026-03-31",
            "pay_date": "2026-03-31", "currency": "USD", "employee_ids": [worker_id]
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let run_id = run["id"].as_i64().unwrap();
    let (status, calculated) = call(
        &app,
        &token,
        &format!("/payroll-runs/{run_id}/calculate"),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(calculated["total_gross_minor"], 24000);

    let (_, worker) = call(
        &app,
        &token,
        "/employees",
        json!({
            "name": "Changed advance", "joining_date": "2026-01-01"
        }),
    )
    .await;
    let worker_id = worker["id"].as_i64().unwrap();
    let (status, _) = call(&app, &token, &format!("/employees/{worker_id}/compensations"), json!({
        "pay_type": "monthly_salary", "rate_minor": 30000, "currency": "USD", "effective_from": "2026-01-01"
    })).await;
    assert_eq!(status, StatusCode::OK);
    let (status, advance) = call(
        &app,
        &token,
        &format!("/employees/{worker_id}/advances"),
        json!({
            "amount_minor": 20000, "advance_type": "SALARY", "currency": "USD"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let advance_id = advance["id"].as_i64().unwrap();
    let (status, _) = call(
        &app,
        &token,
        &format!("/advances/{advance_id}/disburse"),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, run) = call(
        &app,
        &token,
        "/payroll-runs",
        json!({
            "title": "Stale advance", "period_start": "2026-03-01", "period_end": "2026-03-31",
            "pay_date": "2026-03-31", "currency": "USD", "employee_ids": [worker_id]
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let run_id = run["id"].as_i64().unwrap();
    for action in ["calculate", "approve"] {
        let (status, _) = call(
            &app,
            &token,
            &format!("/payroll-runs/{run_id}/{action}"),
            json!({}),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
    }
    let (status, _) = call(
        &app,
        &token,
        &format!("/advances/{advance_id}/repay"),
        json!({"amount_minor": 5000}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = call(
        &app,
        &token,
        &format!("/payroll-runs/{run_id}/pay"),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, run) = ts_call(
        &app,
        "GET",
        &format!("/api/v1/organizations/1/payroll-runs/{run_id}"),
        &token,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(run["status"], "APPROVED");
}

#[tokio::test]
async fn reversal_restores_loan_and_reimbursement_atomically() {
    let state = setup_domain5_test_db().await;
    let conn = state.conn().unwrap();
    conn.execute("INSERT INTO payroll_runs (id, org_id, run_number, title, period_start, period_end, pay_date, currency, status, paid_date) VALUES (901, 1, 'PAY-901', 'Test', '2026-01-01', '2026-01-31', '2026-01-31', 'USD', 'PAID', '2026-01-31')", ()).await.unwrap();
    conn.execute("INSERT INTO employee_loans (id, org_id, employee_id, loan_number, principal_minor, total_repaid_minor, balance_minor, status, currency) VALUES (901, 1, 7, 'L-901', 500, 100, 400, 'ACTIVE', 'USD')", ()).await.unwrap();
    conn.execute("INSERT INTO employee_reimbursements (id, org_id, employee_id, claim_number, expense_date, amount_minor, status, paid_date, currency) VALUES (901, 1, 7, 'R-901', '2026-01-01', 50, 'PAID', '2026-01-31', 'USD')", ()).await.unwrap();
    let items = json!([
        {"reference_type":"loan", "reference_id":901, "amount_minor":100, "source_balance_minor":500},
        {"reference_type":"reimbursement", "reference_id":901, "amount_minor":50, "source_currency":"USD"}
    ]).to_string();
    conn.execute("INSERT INTO payslips (org_id, payroll_run_id, employee_id, payslip_number, period_start, period_end, pay_date, currency, status, line_items_json) VALUES (1, 901, 7, 'S-901', '2026-01-01', '2026-01-31', '2026-01-31', 'USD', 'PAID', ?)", [items]).await.unwrap();
    let payload = json!({"no_payment_sent": true, "reason": "Recorded by mistake"});
    conn.execute(
        "UPDATE employee_reimbursements SET amount_minor = 51 WHERE id = 901",
        (),
    )
    .await
    .unwrap();
    assert!(
        rust_api::db::payroll::reverse_payroll_payment(&conn, 1, 901, &payload, 1)
            .await
            .is_err()
    );
    let mut rows = conn
        .query(
            "SELECT balance_minor FROM employee_loans WHERE id = 901",
            (),
        )
        .await
        .unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        400
    );
    drop(rows);
    conn.execute(
        "UPDATE employee_reimbursements SET amount_minor = 50 WHERE id = 901",
        (),
    )
    .await
    .unwrap();
    rust_api::db::payroll::reverse_payroll_payment(&conn, 1, 901, &payload, 1)
        .await
        .unwrap();
    let mut rows = conn
        .query(
            "SELECT balance_minor, total_repaid_minor FROM employee_loans WHERE id = 901",
            (),
        )
        .await
        .unwrap();
    let row = rows.next().await.unwrap().unwrap();
    assert_eq!(
        (row.get::<i64>(0).unwrap(), row.get::<i64>(1).unwrap()),
        (500, 0)
    );
    drop(rows);
    let mut rows = conn
        .query(
            "SELECT status, paid_date FROM employee_reimbursements WHERE id = 901",
            (),
        )
        .await
        .unwrap();
    let row = rows.next().await.unwrap().unwrap();
    assert_eq!(row.get::<String>(0).unwrap(), "APPROVED");
    assert_eq!(row.get::<Option<String>>(1).unwrap(), None);
}

#[tokio::test]
async fn test_timesheets_summary_contract() {
    let state = setup_domain5_test_db().await;
    let app = create_router(state.clone());
    let owner = create_auth_token(1, &state.config.jwt_secret);
    let emp = ts_employee(&app, &owner, "Zara").await;

    let (status, _) = ts_call(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets",
        &owner,
        Some(json!({
            "employee_id": emp,
            "work_date": "2026-04-06",
            "total_hours": 10.0,
            "is_billable": true
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, summary) = ts_call(
        &app,
        "GET",
        "/api/v1/organizations/1/timesheets/summary?start_date=2026-04-01&end_date=2026-04-30",
        &owner,
        None,
    )
    .await;
    assert_eq!(
        status,
        StatusCode::OK,
        "timesheets/summary failed: {summary}"
    );
    assert_eq!(summary["entries_count"], 1);
    assert_eq!(summary["status_breakdown"]["APPROVED"], 1);
    assert_eq!(summary["total_hours"], 10.0);
    assert_eq!(summary["regular_hours"], 8.0);
    assert_eq!(summary["overtime_hours"], 2.0);
}

#[tokio::test]
async fn test_workforce_policy_caps_override_and_period_lock() {
    let state = setup_domain5_test_db().await;
    let app = create_router(state.clone());
    let owner = create_auth_token(1, &state.config.jwt_secret);
    let member = create_auth_token(3, &state.config.jwt_secret);
    let emp = ts_employee(&app, &owner, "Nadia").await;

    {
        let conn = state.conn().unwrap();
        let meta = json!({
            "standard_hours_per_day": 8,
            "standard_hours_per_week": 40,
            "max_hours_per_day": 12,
            "max_hours_per_week": 20,
            "max_hours_enforcement": "admin_override",
            "overtime_multiplier": "1.5"
        })
        .to_string();
        conn.execute("UPDATE orgs SET meta_json = ? WHERE id = 1", [meta])
            .await
            .unwrap();
    }

    // Member exceeding 12h/day receives 422 CAP_EXCEEDED even across a batch save.
    let (status, body) = ts_call(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets/week",
        &member,
        Some(json!({
            "employee_id": emp,
            "week_start": "2026-05-04",
            "entries": [{ "work_date": "2026-05-04", "total_hours": 13.0, "row_index": 0 }]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(body["detail"]["code"], "CAP_EXCEEDED");
    assert_eq!(body["detail"]["date"], "2026-05-04");

    // Admin exceeding 12h/day without override_reason receives OVERRIDE_REASON_REQUIRED.
    let (status, body) = ts_call(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets/week",
        &owner,
        Some(json!({
            "employee_id": emp,
            "week_start": "2026-05-04",
            "entries": [{ "work_date": "2026-05-04", "total_hours": 14.0, "row_index": 0 }]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(body["detail"]["code"], "OVERRIDE_REASON_REQUIRED");

    // Admin saving with override_reason succeeds and persists audit trail + snapshot.
    let (status, saved) = ts_call(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets/week",
        &owner,
        Some(json!({
            "employee_id": emp,
            "week_start": "2026-05-04",
            "override_reason": "Emergency cutoff pour",
            "entries": [{ "work_date": "2026-05-04", "total_hours": 14.0, "row_index": 0 }]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    assert_eq!(
        saved["entries"][0]["meta_json"]["cap_override"]["reason"],
        "Emergency cutoff pour"
    );
    assert_eq!(
        saved["entries"][0]["meta_json"]["policy_snapshot"]["std_daily"],
        8.0
    );

    // Create, calculate, and approve payroll covering May 2026 -> locks the timesheet.
    let conn = state.conn().unwrap();
    conn.execute(
        "UPDATE employees SET joining_date = '2026-01-01' WHERE id = ?",
        [emp],
    )
    .await
    .unwrap();
    let run = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "May 2026",
            "period_start": "2026-05-01",
            "period_end": "2026-05-31",
            "pay_date": "2026-05-31",
            "currency": "USD",
            "employee_ids": [emp]
        }),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let run_id = run["id"].as_i64().unwrap();
    let calc = rust_api::db::payroll::calculate_payroll_run(&conn, 1, run_id, None, Some(1))
        .await
        .unwrap();
    assert!(
        calc["meta_json"]["exceptions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["type"] == "CAP_OVERRIDDEN"),
        "expected CAP_OVERRIDDEN exception"
    );
    rust_api::db::payroll::approve_payroll_run(&conn, 1, run_id, Some(1))
        .await
        .unwrap();

    // Locked period rejects new or modified timesheets with 403 Forbidden.
    let (status, lock_body) = ts_call(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets",
        &owner,
        Some(json!({
            "employee_id": emp,
            "work_date": "2026-05-05",
            "total_hours": 8.0
        })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{lock_body}");
}

#[tokio::test]
async fn archived_pay_rate_rules_preserve_historical_rates_and_end_future_rates() {
    let state = setup_domain5_test_db().await;
    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO employees (id, org_id, name) VALUES (91, 1, 'Rate Worker')",
        (),
    )
    .await
    .unwrap();
    let rule = rust_api::db::payroll::save_pay_rate_rule(
        &conn,
        1,
        &json!({
            "rule_type": "WORKER_PROJECT", "employee_id": 91, "project_id": 92,
            "rate_minor": 1250, "overtime_rate_minor": 1875,
            "currency": "USD", "effective_from": "2020-01-01"
        }),
        None,
    )
    .await
    .unwrap();
    let id = rule["id"].as_i64().unwrap();
    let rate = rust_api::db::timesheets::resolve_worker_rate(
        &conn,
        1,
        91,
        "2026-01-01",
        Some(92),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(rate["rate_minor"], 1250);
    rust_api::db::payroll_setup_archives::set(&conn, 1, 1, "rules", id, true)
        .await
        .unwrap();
    let rate = rust_api::db::timesheets::resolve_worker_rate(
        &conn,
        1,
        91,
        "2026-01-01",
        Some(92),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(rate["rate_minor"], 1250);
    let rate = rust_api::db::timesheets::resolve_worker_rate(
        &conn,
        1,
        91,
        "2099-01-01",
        Some(92),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_ne!(rate["rate_minor"], 1250);
    assert!(
        rust_api::db::payroll_setup_archives::delete(&conn, 1, "rules", id)
            .await
            .is_err()
    );
    rust_api::db::payroll_setup_archives::set(&conn, 1, 1, "rules", id, false)
        .await
        .unwrap();
    let rate = rust_api::db::timesheets::resolve_worker_rate(
        &conn,
        1,
        91,
        "2026-01-01",
        Some(92),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(rate["rate_minor"], 1250);
}

#[tokio::test]
async fn archived_compensation_keeps_historical_pay_and_cannot_be_deleted() {
    let state = setup_domain5_test_db().await;
    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO employees (id, org_id, name) VALUES (92, 1, 'History Worker')",
        (),
    )
    .await
    .unwrap();
    conn.execute("INSERT INTO employee_compensation (id, org_id, employee_id, pay_type, rate_minor, currency, effective_from) VALUES (93, 1, 92, 'hourly', 1500, 'USD', '2020-01-01')", ()).await.unwrap();
    let token = create_auth_token(1, &state.config.jwt_secret);
    let app = create_router(state.clone());
    let archive = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/compensation-archives/93/archive")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(archive).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    assert!(
        rust_api::db::employees::list_compensations(&conn, 1, 92)
            .await
            .unwrap()
            .is_empty()
    );
    let old = rust_api::db::employees::get_active_compensation(&conn, 1, 92, Some("2026-01-01"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(old["rate_minor"], 1500);
    assert!(
        rust_api::db::employees::get_active_compensation(&conn, 1, 92, Some("2099-01-01"))
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        rust_api::db::employees::delete_compensation(&conn, 1, Some(1), 92, 93)
            .await
            .is_err()
    );
    let restore = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/compensation-archives/93/restore")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.oneshot(restore).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    assert!(
        rust_api::db::employees::get_active_compensation(&conn, 1, 92, Some("2099-01-01"))
            .await
            .unwrap()
            .is_none()
    );
}
