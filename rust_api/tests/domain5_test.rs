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
            title TEXT NOT NULL, contract_type TEXT NOT NULL DEFAULT 'CLIENT',
            status TEXT NOT NULL DEFAULT 'ACTIVE',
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

    conn.execute_batch(
        r#"CREATE TABLE IF NOT EXISTS compensation_component_settlements (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            org_id INTEGER NOT NULL,
            component_id INTEGER NOT NULL,
            payroll_run_id INTEGER NOT NULL,
            payslip_id INTEGER NOT NULL,
            employee_id INTEGER NOT NULL,
            settled_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(org_id, component_id)
        );
        CREATE TABLE IF NOT EXISTS org_schedules (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            org_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            work_week_schedule TEXT NOT NULL DEFAULT 'mon_fri',
            week_start_day INTEGER NOT NULL DEFAULT 0,
            work_days_of_week_json TEXT NOT NULL DEFAULT '[0,1,2,3,4]',
            standard_hours_per_day REAL NOT NULL DEFAULT 8.0,
            standard_hours_per_week REAL NOT NULL DEFAULT 40.0,
            overtime_calculation_mode TEXT NOT NULL DEFAULT 'daily',
            half_day_hours_threshold REAL NOT NULL DEFAULT 4.0,
            overtime_multiplier REAL NOT NULL DEFAULT 1.5,
            weekend_overtime_multiplier REAL NOT NULL DEFAULT 1.5,
            allow_rest_day_logging INTEGER NOT NULL DEFAULT 1,
            is_default INTEGER NOT NULL DEFAULT 0,
            archived_at TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS org_schedule_versions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            org_id INTEGER NOT NULL,
            schedule_id INTEGER NOT NULL,
            version_number INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'ACTIVE',
            effective_from TEXT NOT NULL,
            effective_to TEXT,
            work_week_schedule TEXT NOT NULL DEFAULT 'mon_fri',
            week_start_day INTEGER NOT NULL DEFAULT 0,
            work_days_of_week_json TEXT NOT NULL DEFAULT '[0,1,2,3,4]',
            standard_hours_per_day REAL NOT NULL DEFAULT 8.0,
            standard_hours_per_week REAL NOT NULL DEFAULT 40.0,
            overtime_calculation_mode TEXT NOT NULL DEFAULT 'daily',
            half_day_hours_threshold REAL NOT NULL DEFAULT 4.0,
            overtime_multiplier REAL NOT NULL DEFAULT 1.5,
            weekend_overtime_multiplier REAL NOT NULL DEFAULT 1.5,
            allow_rest_day_logging INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS payroll_adjustment_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            org_id INTEGER NOT NULL,
            adjustment_run_id INTEGER NOT NULL,
            parent_run_id INTEGER NOT NULL,
            payslip_id INTEGER NOT NULL,
            employee_id INTEGER NOT NULL,
            adjustment_key TEXT NOT NULL,
            item_type TEXT NOT NULL DEFAULT 'RETRO_PAY',
            amount_minor INTEGER NOT NULL DEFAULT 0,
            settled_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(org_id, parent_run_id, employee_id, adjustment_key)
        );
        ALTER TABLE employee_compensation ADD COLUMN schedule_id INTEGER;
        ALTER TABLE payroll_runs ADD COLUMN pay_group_id INTEGER;
        ALTER TABLE payroll_runs ADD COLUMN run_type TEXT NOT NULL DEFAULT 'REGULAR';
        ALTER TABLE payroll_runs ADD COLUMN parent_run_id INTEGER;
        ALTER TABLE payroll_runs ADD COLUMN adjustment_reason TEXT NOT NULL DEFAULT '';
        ALTER TABLE pay_rate_rules ADD COLUMN rate_scope TEXT NOT NULL DEFAULT 'BOTH';"#,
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

async fn b10_seed_employees(conn: &libsql::Connection) -> (i64, i64, i64, i64) {
    conn.execute(
        "INSERT INTO employees (id, org_id, name, joining_date) VALUES (101, 1, 'Alice', '2026-01-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO employees (id, org_id, name, joining_date) VALUES (102, 1, 'Bob', '2026-01-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO employees (id, org_id, name, joining_date) VALUES (103, 1, 'FutureHire', '2026-06-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO employees (id, org_id, name, joining_date) VALUES (201, 2, 'ForeignWorker', '2026-01-01')",
        (),
    )
    .await
    .unwrap();
    for (emp_id, org_id, currency, rate) in [
        (101_i64, 1_i64, "USD", 100_000_i64),
        (102, 1, "USD", 200_000),
        (103, 1, "USD", 150_000),
        (201, 2, "EUR", 100_000),
    ] {
        conn.execute(
            "INSERT INTO employee_compensation (org_id, employee_id, pay_type, rate_minor, currency, effective_from) \
             VALUES (?, ?, 'monthly_salary', ?, ?, '2026-01-01')",
            [
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(emp_id),
                libsql::Value::Integer(rate),
                libsql::Value::Text(currency.to_string()),
            ],
        )
        .await
        .unwrap();
    }
    (101, 102, 103, 201)
}

async fn b10_raw_run_scope(conn: &libsql::Connection, run_id: i64) -> Option<String> {
    let mut rows = conn
        .query(
            "SELECT employee_ids_json FROM payroll_runs WHERE id = ?",
            [run_id],
        )
        .await
        .unwrap();
    let val = rows
        .next()
        .await
        .unwrap()
        .unwrap()
        .get::<Option<String>>(0)
        .unwrap();
    drop(rows);
    val
}

async fn b10_payslip_count(conn: &libsql::Connection, org_id: i64, run_id: i64) -> i64 {
    let mut rows = conn
        .query(
            "SELECT COUNT(*) FROM payslips WHERE org_id = ? AND payroll_run_id = ?",
            [org_id, run_id],
        )
        .await
        .unwrap();
    let count = rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap();
    drop(rows);
    count
}

async fn b10_run_count(conn: &libsql::Connection, org_id: i64) -> i64 {
    let mut rows = conn
        .query(
            "SELECT COUNT(*) FROM payroll_runs WHERE org_id = ?",
            [org_id],
        )
        .await
        .unwrap();
    let count = rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap();
    drop(rows);
    count
}

async fn b10_latest_update_event(conn: &libsql::Connection, org_id: i64, run_id: i64) -> Value {
    let mut rows = conn
        .query(
            "SELECT payload_json FROM events \
             WHERE org_id = ? AND event_type = 'payroll.run_updated' AND entity_id = ? \
             ORDER BY id DESC LIMIT 1",
            [org_id, run_id],
        )
        .await
        .unwrap();
    let payload = rows
        .next()
        .await
        .unwrap()
        .unwrap()
        .get::<String>(0)
        .unwrap();
    drop(rows);
    serde_json::from_str(&payload).unwrap()
}

#[tokio::test]
async fn b10_payroll_selection_create_update_preserve_reset_and_reject_invalid() {
    let state = setup_domain5_test_db().await;
    let conn = state.conn().unwrap();
    let (emp1, emp2, future_emp, foreign_emp) = b10_seed_employees(&conn).await;

    // Create with omitted employee_ids retains NULL (all eligible).
    let run_omitted = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "All Eligible Omitted",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-03-31",
            "currency": "USD"
        }),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let omitted_id = run_omitted["id"].as_i64().unwrap();
    assert_eq!(b10_raw_run_scope(&conn, omitted_id).await, None);
    assert!(run_omitted["employee_ids"].is_null());
    assert_eq!(run_omitted["employee_ids_invalid"], false);

    // Create with explicit null retains NULL.
    let run_null = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "All Eligible Null",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-03-31",
            "currency": "USD",
            "employee_ids": null
        }),
        None,
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(
        b10_raw_run_scope(&conn, run_null["id"].as_i64().unwrap()).await,
        None
    );

    // Invalid selections on create are rejected without inserting rows.
    let count_before_invalid = b10_run_count(&conn, 1).await;
    for bad in [
        json!([]),
        json!("101"),
        json!(101),
        json!({}),
        json!([0]),
        json!([-1]),
        json!([101.5]),
        json!([101.0]),
        json!(["101"]),
        json!([true]),
        json!([null]),
        json!([emp1, foreign_emp]),
    ] {
        let res = rust_api::db::payroll::save_payroll_run(
            &conn,
            1,
            &json!({
                "title": "Bad Create",
                "period_start": "2026-03-01",
                "period_end": "2026-03-31",
                "pay_date": "2026-03-31",
                "currency": "USD",
                "employee_ids": bad
            }),
            None,
            Some(1),
        )
        .await;
        assert!(res.is_err(), "expected create failure for {bad}");
    }
    assert_eq!(b10_run_count(&conn, 1).await, count_before_invalid);

    // Valid non-empty selection is stored sorted and deduplicated.
    let selected = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "Selected Run",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-03-31",
            "currency": "USD",
            "employee_ids": [emp2, emp1, emp2]
        }),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let sel_id = selected["id"].as_i64().unwrap();
    assert_eq!(
        b10_raw_run_scope(&conn, sel_id).await.as_deref(),
        Some("[101,102]")
    );
    assert_eq!(selected["employee_ids"], json!([emp1, emp2]));
    assert_eq!(selected["employee_ids_invalid"], false);

    // Update with omitted employee_ids preserves explicit selection verbatim.
    let updated = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "Selected Run Renamed",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-03-31",
            "currency": "USD",
            "notes": "Updated note"
        }),
        Some(sel_id),
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(updated["title"], "Selected Run Renamed");
    assert_eq!(
        b10_raw_run_scope(&conn, sel_id).await.as_deref(),
        Some("[101,102]")
    );

    // Update with empty array, bad elements, foreign ID, or ineligible ID fails atomically.
    let foreign_err = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "Should Not Persist",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-03-31",
            "currency": "USD",
            "employee_ids": [emp1, foreign_emp]
        }),
        Some(sel_id),
        Some(1),
    )
    .await
    .unwrap_err();
    let ineligible_err = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "Should Not Persist",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-03-31",
            "currency": "USD",
            "employee_ids": [emp1, future_emp]
        }),
        Some(sel_id),
        Some(1),
    )
    .await
    .unwrap_err();
    assert_eq!(foreign_err.to_string(), ineligible_err.to_string());

    for bad in [json!([]), json!("101"), json!([0]), json!([emp1, "102"])] {
        assert!(
            rust_api::db::payroll::save_payroll_run(
                &conn,
                1,
                &json!({
                    "title": "Should Not Persist",
                    "period_start": "2026-03-01",
                    "period_end": "2026-03-31",
                    "pay_date": "2026-03-31",
                    "currency": "USD",
                    "employee_ids": bad
                }),
                Some(sel_id),
                Some(1),
            )
            .await
            .is_err()
        );
    }
    let unchanged = rust_api::db::payroll::get_payroll_run(&conn, 1, sel_id)
        .await
        .unwrap();
    assert_eq!(unchanged["title"], "Selected Run Renamed");
    assert_eq!(
        b10_raw_run_scope(&conn, sel_id).await.as_deref(),
        Some("[101,102]")
    );

    // Tenant isolation: org 2 cannot update org 1's run.
    assert!(
        rust_api::db::payroll::save_payroll_run(
            &conn,
            2,
            &json!({
                "title": "Cross Org Attempt",
                "period_start": "2026-03-01",
                "period_end": "2026-03-31",
                "pay_date": "2026-03-31",
                "currency": "EUR",
                "employee_ids": [foreign_emp]
            }),
            Some(sel_id),
            Some(4),
        )
        .await
        .is_err()
    );
    assert_eq!(
        rust_api::db::payroll::get_payroll_run(&conn, 1, sel_id)
            .await
            .unwrap()["title"],
        "Selected Run Renamed"
    );

    // Explicit period change with omitted selection rejects when preserved worker is ineligible.
    assert!(
        rust_api::db::payroll::save_payroll_run(
            &conn,
            1,
            &json!({
                "title": "Too Early",
                "period_start": "2025-12-01",
                "period_end": "2025-12-31",
                "pay_date": "2025-12-31",
                "currency": "USD"
            }),
            Some(sel_id),
            Some(1),
        )
        .await
        .is_err()
    );
    assert_eq!(
        rust_api::db::payroll::get_payroll_run(&conn, 1, sel_id)
            .await
            .unwrap()["period_start"],
        "2026-03-01"
    );

    // Explicit null resets selection back to default all-eligible scope.
    let reset = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "Selected Run Reset",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-03-31",
            "currency": "USD",
            "employee_ids": null
        }),
        Some(sel_id),
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(b10_raw_run_scope(&conn, sel_id).await, None);
    assert!(reset["employee_ids"].is_null());
}

#[tokio::test]
async fn b10_payroll_selection_invalidation_reorder_and_unrelated_edits() {
    let state = setup_domain5_test_db().await;
    let conn = state.conn().unwrap();
    let (emp1, emp2, _future_emp, foreign_emp) = b10_seed_employees(&conn).await;

    let created = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "March Scope Test",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-03-31",
            "currency": "USD",
            "meta_json": { "keep": "yes" },
            "employee_ids": [emp2, emp1]
        }),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let run_id = created["id"].as_i64().unwrap();

    let calc = rust_api::db::payroll::calculate_payroll_run(&conn, 1, run_id, None, Some(1))
        .await
        .unwrap();
    assert_eq!(calc["status"], "CALCULATED");
    assert_eq!(calc["employees_count"], 2);
    assert_eq!(calc["total_gross_minor"], 300_000);
    assert_eq!(b10_payslip_count(&conn, 1, run_id).await, 2);

    // Unrelated edit with omitted employee_ids and meta_json preserves results and metadata.
    let same_meta = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "March Scope Test Renamed",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-03-31",
            "currency": "USD",
            "notes": "note"
        }),
        Some(run_id),
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(same_meta["status"], "CALCULATED");
    assert_eq!(same_meta["total_gross_minor"], 300_000);
    assert_eq!(same_meta["meta_json"]["keep"], "yes");
    assert!(
        same_meta["meta_json"]
            .get("timesheet_fingerprints")
            .is_some()
    );
    assert_eq!(b10_payslip_count(&conn, 1, run_id).await, 2);

    // Equivalent reordered/duplicate selection does not invalidate calculated results.
    let reordered = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "March Scope Test Reordered",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-03-31",
            "currency": "USD",
            "employee_ids": [emp2, emp1, emp1]
        }),
        Some(run_id),
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(reordered["status"], "CALCULATED");
    assert_eq!(reordered["total_gross_minor"], 300_000);
    assert_eq!(b10_payslip_count(&conn, 1, run_id).await, 2);
    assert_eq!(
        b10_raw_run_scope(&conn, run_id).await.as_deref(),
        Some("[101,102]")
    );
    let reorder_event = b10_latest_update_event(&conn, 1, run_id).await;
    assert_eq!(reorder_event["employee_scope_changed"], false);
    assert_eq!(reorder_event["invalidated"], false);

    // Failed scope update rolls back without disturbing existing calculated results.
    assert!(
        rust_api::db::payroll::save_payroll_run(
            &conn,
            1,
            &json!({
                "title": "Should Roll Back",
                "period_start": "2026-03-01",
                "period_end": "2026-03-31",
                "pay_date": "2026-03-31",
                "currency": "USD",
                "employee_ids": [emp1, foreign_emp]
            }),
            Some(run_id),
            Some(1),
        )
        .await
        .is_err()
    );
    assert_eq!(
        rust_api::db::payroll::get_payroll_run(&conn, 1, run_id)
            .await
            .unwrap()["status"],
        "CALCULATED"
    );
    assert_eq!(b10_payslip_count(&conn, 1, run_id).await, 2);

    // Genuine scope narrowing clears payslips, zeroes totals, resets status, and strips stale meta
    // even when the caller echoes back the prior meta_json.
    let narrowed = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "March Scope Narrowed",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-03-31",
            "currency": "USD",
            "meta_json": {
                "keep": "still-here",
                "exceptions": [{ "type": "STALE" }],
                "overrides": [{ "reason": "stale" }],
                "timesheet_fingerprints": { "1": "stale" }
            },
            "employee_ids": [emp1]
        }),
        Some(run_id),
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(narrowed["status"], "DRAFT");
    assert_eq!(narrowed["total_gross_minor"], 0);
    assert_eq!(narrowed["total_deductions_minor"], 0);
    assert_eq!(narrowed["total_reimbursements_minor"], 0);
    assert_eq!(narrowed["total_net_minor"], 0);
    assert_eq!(narrowed["employees_count"], 0);
    assert_eq!(narrowed["meta_json"]["keep"], "still-here");
    assert!(narrowed["meta_json"].get("exceptions").is_none());
    assert!(narrowed["meta_json"].get("overrides").is_none());
    assert!(
        narrowed["meta_json"]
            .get("timesheet_fingerprints")
            .is_none()
    );
    assert_eq!(b10_payslip_count(&conn, 1, run_id).await, 0);
    let narrow_event = b10_latest_update_event(&conn, 1, run_id).await;
    assert_eq!(narrow_event["employee_scope_changed"], true);
    assert_eq!(narrow_event["invalidated"], true);
    assert_eq!(
        narrow_event["employee_scope"],
        json!({ "mode": "selected", "count": 1 })
    );

    // Recalculate for [emp1], then explicit null reset invalidates again.
    let calc_one = rust_api::db::payroll::calculate_payroll_run(&conn, 1, run_id, None, Some(1))
        .await
        .unwrap();
    assert_eq!(calc_one["employees_count"], 1);
    let reset_all = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "March Scope All",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-03-31",
            "currency": "USD",
            "employee_ids": null
        }),
        Some(run_id),
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(reset_all["status"], "DRAFT");
    assert_eq!(reset_all["total_net_minor"], 0);
    assert_eq!(b10_payslip_count(&conn, 1, run_id).await, 0);
    assert_eq!(b10_raw_run_scope(&conn, run_id).await, None);
    let reset_event = b10_latest_update_event(&conn, 1, run_id).await;
    assert_eq!(reset_event["employee_scope_changed"], true);
    assert_eq!(reset_event["invalidated"], true);
    assert_eq!(reset_event["employee_scope"], json!({ "mode": "all" }));
}

#[tokio::test]
async fn b10_malformed_stored_employee_ids_fail_closed() {
    let state = setup_domain5_test_db().await;
    let conn = state.conn().unwrap();
    let (emp1, _emp2, _future_emp, _foreign_emp) = b10_seed_employees(&conn).await;

    let run = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "Corrupt Scope Run",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-03-31",
            "currency": "USD",
            "employee_ids": [emp1]
        }),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let run_id = run["id"].as_i64().unwrap();
    rust_api::db::payroll::calculate_payroll_run(&conn, 1, run_id, None, Some(1))
        .await
        .unwrap();
    assert_eq!(b10_payslip_count(&conn, 1, run_id).await, 1);

    for bad_raw in [
        "{bad",
        "",
        "   ",
        "[]",
        "{}",
        "123",
        "null",
        "[0]",
        "[-1]",
        "[101.5]",
        "[101.0]",
        "[\"101\"]",
        "[true]",
        "[null]",
    ] {
        conn.execute(
            "UPDATE payroll_runs SET employee_ids_json = ? WHERE id = ?",
            [
                libsql::Value::Text(bad_raw.to_string()),
                libsql::Value::Integer(run_id),
            ],
        )
        .await
        .unwrap();

        let shaped = rust_api::db::payroll::get_payroll_run(&conn, 1, run_id)
            .await
            .unwrap();
        assert!(shaped["employee_ids"].is_null(), "for {bad_raw}");
        assert_eq!(shaped["employee_ids_invalid"], true, "for {bad_raw}");

        assert!(
            rust_api::db::payroll::calculate_payroll_run(&conn, 1, run_id, None, Some(1))
                .await
                .is_err(),
            "calculate must fail closed for {bad_raw}"
        );
        assert!(
            rust_api::db::payroll::approve_payroll_run(&conn, 1, run_id, Some(1))
                .await
                .is_err(),
            "approve must fail closed for {bad_raw}"
        );
        assert_eq!(b10_payslip_count(&conn, 1, run_id).await, 1);
        assert_eq!(
            b10_raw_run_scope(&conn, run_id).await.as_deref(),
            Some(bad_raw)
        );
    }

    // Same-period edit with omitted employee_ids preserves corrupt value verbatim.
    conn.execute(
        "UPDATE payroll_runs SET employee_ids_json = '{bad' WHERE id = ?",
        [run_id],
    )
    .await
    .unwrap();
    rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "Corrupt Scope Title Edit",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-03-31",
            "currency": "USD"
        }),
        Some(run_id),
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(
        b10_raw_run_scope(&conn, run_id).await.as_deref(),
        Some("{bad")
    );
    assert_eq!(
        b10_latest_update_event(&conn, 1, run_id).await["employee_scope"],
        json!({ "mode": "invalid" })
    );

    // Period change with omitted selection fails closed on corrupt stored scope.
    assert!(
        rust_api::db::payroll::save_payroll_run(
            &conn,
            1,
            &json!({
                "title": "Corrupt Period Change",
                "period_start": "2026-04-01",
                "period_end": "2026-04-30",
                "pay_date": "2026-04-30",
                "currency": "USD"
            }),
            Some(run_id),
            Some(1),
        )
        .await
        .is_err()
    );
    assert_eq!(
        b10_raw_run_scope(&conn, run_id).await.as_deref(),
        Some("{bad")
    );

    // Explicit null reset recovers the run and invalidates stale results.
    let recovered = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "Recovered Run",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-03-31",
            "currency": "USD",
            "employee_ids": null
        }),
        Some(run_id),
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(recovered["status"], "DRAFT");
    assert_eq!(recovered["employee_ids_invalid"], false);
    assert_eq!(b10_raw_run_scope(&conn, run_id).await, None);
    assert_eq!(b10_payslip_count(&conn, 1, run_id).await, 0);
}

#[tokio::test]
async fn b10_locked_payroll_runs_reject_scope_edits_and_recalc() {
    let state = setup_domain5_test_db().await;
    let conn = state.conn().unwrap();
    let app = create_router(state.clone());
    let token = create_auth_token(1, &state.config.jwt_secret);
    let (emp1, emp2, _future_emp, _foreign_emp) = b10_seed_employees(&conn).await;

    let run = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "Locked Run",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-03-31",
            "currency": "USD",
            "employee_ids": [emp1]
        }),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let run_id = run["id"].as_i64().unwrap();
    rust_api::db::payroll::calculate_payroll_run(&conn, 1, run_id, None, Some(1))
        .await
        .unwrap();
    rust_api::db::payroll::approve_payroll_run(&conn, 1, run_id, Some(1))
        .await
        .unwrap();

    for locked_status in ["APPROVED", "PAID", "REVERSED", "CANCELLED"] {
        conn.execute(
            "UPDATE payroll_runs SET status = ? WHERE id = ?",
            [
                libsql::Value::Text(locked_status.to_string()),
                libsql::Value::Integer(run_id),
            ],
        )
        .await
        .unwrap();
        for patch in [json!([emp2]), json!(null)] {
            assert!(
                rust_api::db::payroll::save_payroll_run(
                    &conn,
                    1,
                    &json!({
                        "title": "Mutate Locked",
                        "period_start": "2026-03-01",
                        "period_end": "2026-03-31",
                        "pay_date": "2026-03-31",
                        "currency": "USD",
                        "employee_ids": patch
                    }),
                    Some(run_id),
                    Some(1),
                )
                .await
                .is_err(),
                "save must reject {locked_status}"
            );
        }
        assert!(
            rust_api::db::payroll::calculate_payroll_run(&conn, 1, run_id, None, Some(1))
                .await
                .is_err(),
            "calculate must reject {locked_status}"
        );
        let after = rust_api::db::payroll::get_payroll_run(&conn, 1, run_id)
            .await
            .unwrap();
        assert_eq!(after["status"], locked_status);
        assert_eq!(after["total_gross_minor"], 100_000);
        assert_eq!(
            b10_raw_run_scope(&conn, run_id).await.as_deref(),
            Some("[101]")
        );
        assert_eq!(b10_payslip_count(&conn, 1, run_id).await, 1);
    }

    // HTTP check: CANCELLED rejects PUT/calculate with 400 and GET exposes employee_ids_invalid.
    let put_req = Request::builder()
        .method("PUT")
        .uri(format!("/api/v1/organizations/1/payroll-runs/{run_id}"))
        .header("Authorization", format!("Bearer {token}"))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "title": "HTTP Mutate Cancelled",
                "period_start": "2026-03-01",
                "period_end": "2026-03-31",
                "pay_date": "2026-03-31",
                "currency": "USD",
                "employee_ids": [emp2]
            }))
            .unwrap(),
        ))
        .unwrap();
    assert_eq!(
        app.clone().oneshot(put_req).await.unwrap().status(),
        StatusCode::BAD_REQUEST
    );
    let calc_req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/payroll-runs/{run_id}/calculate"
        ))
        .header("Authorization", format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(calc_req).await.unwrap().status(),
        StatusCode::BAD_REQUEST
    );
    conn.execute(
        "UPDATE payroll_runs SET status = 'DRAFT', employee_ids_json = '{bad' WHERE id = ?",
        [run_id],
    )
    .await
    .unwrap();
    let get_req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/1/payroll-runs/{run_id}"))
        .header("Authorization", format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();
    let get_res = app.clone().oneshot(get_req).await.unwrap();
    assert_eq!(get_res.status(), StatusCode::OK);
    let get_body: Value =
        serde_json::from_slice(&get_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert!(get_body["employee_ids"].is_null());
    assert_eq!(get_body["employee_ids_invalid"], true);
    let bad_put_req = Request::builder()
        .method("PUT")
        .uri(format!("/api/v1/organizations/1/payroll-runs/{run_id}"))
        .header("Authorization", format!("Bearer {token}"))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "title": "HTTP Empty Selection",
                "period_start": "2026-03-01",
                "period_end": "2026-03-31",
                "pay_date": "2026-03-31",
                "currency": "USD",
                "employee_ids": []
            }))
            .unwrap(),
        ))
        .unwrap();
    assert_eq!(
        app.oneshot(bad_put_req).await.unwrap().status(),
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn b1_compensation_safeguards_block_new_unsupported_and_preserve_legacy() {
    let state = setup_domain5_test_db().await;
    let conn = state.conn().unwrap();
    let (emp1, _emp2, _future_emp, foreign_emp) = b10_seed_employees(&conn).await;
    // Close seeded ongoing comp row so the 2026-02..2026-08 windows below do not overlap it.
    conn.execute(
        "UPDATE employee_compensation SET effective_to = '2026-01-31' WHERE org_id = 1 AND employee_id = ?",
        [emp1],
    )
    .await
    .unwrap();

    let comp_payload = |v: Value| -> rust_api::db::employees::CompensationPayload {
        serde_json::from_value(v).unwrap()
    };

    // Supported modes remain accepted on non-overlapping windows (including threshold daily).
    for (pt, meta, eff_from, eff_to) in [
        ("monthly_salary", json!({}), "2026-02-01", "2026-02-28"),
        (
            "monthly_with_lop",
            json!({ "lop_divisor": "26" }),
            "2026-03-01",
            "2026-03-31",
        ),
        ("annual_salary", json!({}), "2026-04-01", "2026-04-30"),
        ("hourly", json!({}), "2026-05-01", "2026-05-31"),
        (
            "daily",
            json!({ "daily_method": "THRESHOLD", "daily_full_threshold": 8, "daily_half_threshold": 4 }),
            "2026-06-01",
            "2026-06-30",
        ),
    ] {
        let saved = rust_api::db::employees::save_compensation(
            &conn,
            1,
            emp1,
            comp_payload(json!({
                "pay_type": pt,
                "rate_minor": 100_000,
                "currency": "USD",
                "effective_from": eff_from,
                "effective_to": eff_to,
                "standard_hours_per_day": 8.0,
                "meta_json": meta
            })),
            None,
            Some(1),
        )
        .await
        .unwrap_or_else(|e| panic!("expected supported pay_type {pt} to save, got {e:?}"));
        assert_eq!(saved["calculation_supported"], true, "for {pt}");
        assert_eq!(saved["payroll_calculation_supported"], true, "for {pt}");
        assert!(
            saved["payroll_calculation_support_reason"].is_null(),
            "for {pt}"
        );
        assert_eq!(
            saved["automatic_timesheet_costing_supported"], true,
            "for {pt}"
        );
        assert!(saved["automatic_timesheet_costing_support_reason"].is_null());
    }

    // New unsupported agreements (including aliases, unknown modes, and unsupported daily options) are rejected.
    let mut rows = conn
        .query(
            "SELECT COUNT(*) FROM employee_compensation WHERE org_id = 1 AND employee_id = ?",
            [emp1],
        )
        .await
        .unwrap();
    let count_before = rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap();
    drop(rows);

    for (pt, meta) in [
        (
            "monthly_timesheet_hours",
            json!({ "prorate_by_hours": true }),
        ),
        ("unknown_mode", json!({})),
        ("daily", json!({ "daily_method": "PROPORTIONAL" })),
        ("daily", json!({ "daily_full_threshold": 10 })),
        ("daily", json!({ "daily_half_threshold": 5 })),
    ] {
        let err = rust_api::db::employees::save_compensation(
            &conn,
            1,
            emp1,
            comp_payload(json!({
                "pay_type": pt,
                "rate_minor": 100_000,
                "currency": "USD",
                "effective_from": "2026-03-01",
                "standard_hours_per_day": 8.0,
                "meta_json": meta
            })),
            None,
            Some(1),
        )
        .await;
        assert!(err.is_err(), "expected rejection for new {pt} / {meta}");
    }
    let mut rows = conn
        .query(
            "SELECT COUNT(*) FROM employee_compensation WHERE org_id = 1 AND employee_id = ?",
            [emp1],
        )
        .await
        .unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        count_before
    );
    drop(rows);

    // Changing an existing supported agreement into an unsupported mode is rejected.
    let existing_supported = rust_api::db::employees::save_compensation(
        &conn,
        1,
        emp1,
        comp_payload(json!({
            "pay_type": "monthly_salary",
            "rate_minor": 120_000,
            "currency": "USD",
            "effective_from": "2026-09-01"
        })),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let sup_id = existing_supported["id"].as_i64().unwrap();
    assert!(
        rust_api::db::employees::save_compensation(
            &conn,
            1,
            emp1,
            comp_payload(json!({
                "pay_type": "monthly_timesheet_hours",
                "rate_minor": 120_000,
                "currency": "USD",
                "effective_from": "2026-09-01"
            })),
            Some(sup_id),
            Some(1),
        )
        .await
        .is_err()
    );

    // Seed a legacy unsupported agreement directly; verify readability, unrelated-edit preservation,
    // no rewrite of pay_type, tenant isolation, and blocking of new revision copies.
    conn.execute(
        "INSERT INTO employee_compensation \
         (id, org_id, employee_id, pay_type, rate_minor, currency, effective_from, effective_to, notes, meta_json) \
         VALUES (701, 1, ?, 'monthly_timesheet_hours', 500000, 'USD', '2025-01-01', '2025-05-31', 'Old note', '{\"prorate_by_hours\":true}')",
        [emp1],
    )
    .await
    .unwrap();
    let listed = rust_api::db::employees::list_compensations(&conn, 1, emp1)
        .await
        .unwrap();
    let legacy = listed.iter().find(|r| r["id"] == 701).unwrap();
    assert_eq!(legacy["pay_type"], "monthly_timesheet_hours");
    assert_eq!(legacy["calculation_supported"], false);
    assert!(legacy["calculation_support_reason"].is_string());
    assert_eq!(legacy["payroll_calculation_supported"], false);
    assert!(legacy["payroll_calculation_support_reason"].is_string());
    assert_eq!(legacy["automatic_timesheet_costing_supported"], false);
    let legacy_cost_reason = legacy["automatic_timesheet_costing_support_reason"]
        .as_str()
        .unwrap();
    assert!(!legacy_cost_reason.to_lowercase().contains("role"));

    // Unrelated notes edit on the same legacy mode preserves pay_type and meta verbatim.
    let edited = rust_api::db::employees::save_compensation(
        &conn,
        1,
        emp1,
        comp_payload(json!({
            "pay_type": "monthly_timesheet_hours",
            "rate_minor": 500_000,
            "currency": "USD",
            "effective_from": "2025-01-01",
            "effective_to": "2025-05-31",
            "notes": "Reviewed note",
            "meta_json": { "prorate_by_hours": true }
        })),
        Some(701),
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(edited["pay_type"], "monthly_timesheet_hours");
    assert_eq!(edited["notes"], "Reviewed note");
    assert_eq!(edited["meta_json"]["prorate_by_hours"], true);
    assert_eq!(edited["calculation_supported"], false);

    // Changing legacy agreement to another unsupported mode is blocked.
    assert!(
        rust_api::db::employees::save_compensation(
            &conn,
            1,
            emp1,
            comp_payload(json!({
                "pay_type": "piece_rate",
                "rate_minor": 500_000,
                "currency": "USD",
                "effective_from": "2025-01-01"
            })),
            Some(701),
            Some(1),
        )
        .await
        .is_err()
    );

    // Creating a new revision copying the unsupported arrangement is blocked.
    assert!(
        rust_api::db::employees::save_compensation(
            &conn,
            1,
            emp1,
            comp_payload(json!({
                "pay_type": "monthly_timesheet_hours",
                "rate_minor": 550_000,
                "currency": "USD",
                "effective_from": "2026-05-01"
            })),
            None,
            Some(1),
        )
        .await
        .is_err()
    );

    // Tenant isolation: org 2 cannot edit org 1's legacy agreement.
    assert!(
        rust_api::db::employees::save_compensation(
            &conn,
            2,
            foreign_emp,
            comp_payload(json!({
                "pay_type": "monthly_salary",
                "rate_minor": 500_000,
                "currency": "EUR",
                "effective_from": "2025-01-01"
            })),
            Some(701),
            Some(4),
        )
        .await
        .is_err()
    );

    // Legacy daily agreement with PROPORTIONAL preserves option on unrelated edit,
    // rejects switching into a different unsupported option, and allows switching to THRESHOLD.
    conn.execute(
        "INSERT INTO employee_compensation \
         (id, org_id, employee_id, pay_type, rate_minor, currency, standard_hours_per_day, effective_from, effective_to, meta_json) \
         VALUES (702, 1, ?, 'daily', 15000, 'USD', 8.0, '2025-06-01', '2025-12-31', '{\"daily_method\":\"PROPORTIONAL\"}')",
        [emp1],
    )
    .await
    .unwrap();
    let kept_daily = rust_api::db::employees::save_compensation(
        &conn,
        1,
        emp1,
        comp_payload(json!({
            "pay_type": "daily",
            "rate_minor": 15_000,
            "currency": "USD",
            "standard_hours_per_day": 8.0,
            "effective_from": "2025-06-01",
            "effective_to": "2025-12-31",
            "notes": "Keep proportional",
            "meta_json": { "daily_method": "PROPORTIONAL" }
        })),
        Some(702),
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(kept_daily["meta_json"]["daily_method"], "PROPORTIONAL");
    assert_eq!(kept_daily["calculation_supported"], false);
    assert!(
        rust_api::db::employees::save_compensation(
            &conn,
            1,
            emp1,
            comp_payload(json!({
                "pay_type": "daily",
                "rate_minor": 15_000,
                "currency": "USD",
                "standard_hours_per_day": 8.0,
                "effective_from": "2025-06-01",
                "meta_json": { "daily_method": "PROPORTIONAL", "daily_full_threshold": 10 }
            })),
            Some(702),
            Some(1),
        )
        .await
        .is_err()
    );
    let fixed_daily = rust_api::db::employees::save_compensation(
        &conn,
        1,
        emp1,
        comp_payload(json!({
            "pay_type": "daily",
            "rate_minor": 15_000,
            "currency": "USD",
            "standard_hours_per_day": 8.0,
            "effective_from": "2025-06-01",
            "effective_to": "2025-12-31",
            "meta_json": { "daily_method": "THRESHOLD" }
        })),
        Some(702),
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(fixed_daily["calculation_supported"], true);
}

#[tokio::test]
async fn b1_payroll_blocks_unsupported_modes_preserves_results_and_respects_b10_scope_and_roles() {
    let state = setup_domain5_test_db().await;
    let conn = state.conn().unwrap();
    let app = create_router(state.clone());
    let member_token = create_auth_token(3, &state.config.jwt_secret);
    let (emp1, emp2, _future_emp, _foreign_emp) = b10_seed_employees(&conn).await;

    // Create and calculate a valid run scoped to [emp1, emp2].
    let run = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "March B1 Run",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-03-31",
            "currency": "USD",
            "employee_ids": [emp1, emp2]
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
    assert_eq!(calc["status"], "CALCULATED");
    assert_eq!(calc["total_gross_minor"], 300_000);
    assert_eq!(b10_payslip_count(&conn, 1, run_id).await, 2);

    // Insert a newer legacy unsupported agreement for emp2 in March 2026.
    conn.execute(
        "INSERT INTO employee_compensation \
         (id, org_id, employee_id, pay_type, rate_minor, currency, effective_from, meta_json) \
         VALUES (710, 1, ?, 'monthly_timesheet_hours', 900000, 'USD', '2026-03-01', '{}')",
        [emp2],
    )
    .await
    .unwrap();

    // Owner/admin recalculation fails before deleting payslips or altering totals, and identifies mode.
    let owner_err = rust_api::db::payroll::calculate_payroll_run_with_access(
        &conn,
        1,
        run_id,
        None,
        Some(1),
        true,
    )
    .await
    .unwrap_err();
    assert!(
        owner_err.to_string().contains("Bob")
            && owner_err.to_string().contains("monthly_timesheet_hours"),
        "unexpected owner error: {owner_err}"
    );
    let after = rust_api::db::payroll::get_payroll_run(&conn, 1, run_id)
        .await
        .unwrap();
    assert_eq!(after["status"], "CALCULATED");
    assert_eq!(after["total_gross_minor"], 300_000);
    assert_eq!(b10_payslip_count(&conn, 1, run_id).await, 2);

    // Restricted member HTTP calculation fails closed without disclosing worker name, pay_type, or rate.
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/payroll-runs/{run_id}/calculate"
        ))
        .header("Authorization", format!("Bearer {member_token}"))
        .body(Body::empty())
        .unwrap();
    let res = app.oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    let body = res.into_body().collect().await.unwrap().to_bytes();
    let text = String::from_utf8_lossy(&body);
    assert!(!text.contains("Bob"), "leaked worker name: {text}");
    assert!(
        !text.contains("monthly_timesheet_hours"),
        "leaked pay_type: {text}"
    );
    assert!(!text.contains("900000"), "leaked rate: {text}");

    // B10 scope isolation: a run scoped only to emp1 ignores emp2's unsupported agreement.
    let emp1_run = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "Emp1 Only",
            "period_start": "2026-03-01",
            "period_end": "2026-03-31",
            "pay_date": "2026-03-31",
            "currency": "USD",
            "employee_ids": [emp1]
        }),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let emp1_run_id = emp1_run["id"].as_i64().unwrap();
    let emp1_calc =
        rust_api::db::payroll::calculate_payroll_run(&conn, 1, emp1_run_id, None, Some(1))
            .await
            .unwrap();
    assert_eq!(emp1_calc["status"], "CALCULATED");
    assert_eq!(emp1_calc["total_gross_minor"], 100_000);

    // Locked historical runs remain untouched and readable even when an unsupported agreement exists.
    conn.execute(
        "UPDATE payroll_runs SET status = 'PAID' WHERE id = ?",
        [run_id],
    )
    .await
    .unwrap();
    assert!(
        rust_api::db::payroll::calculate_payroll_run(&conn, 1, run_id, None, Some(1))
            .await
            .is_err()
    );
    let paid_after = rust_api::db::payroll::get_payroll_run(&conn, 1, run_id)
        .await
        .unwrap();
    assert_eq!(paid_after["status"], "PAID");
    assert_eq!(paid_after["total_gross_minor"], 300_000);
    assert_eq!(b10_payslip_count(&conn, 1, run_id).await, 2);
}

#[tokio::test]
async fn b1_timesheet_costing_blocks_unsupported_fallbacks_and_allows_explicit_overrides() {
    let state = setup_domain5_test_db().await;
    let conn = state.conn().unwrap();
    let (emp1, _emp2, _future_emp, _foreign_emp) = b10_seed_employees(&conn).await;

    conn.execute(
        "INSERT INTO projects (id, org_id, name) VALUES (501, 1, 'Site Alpha')",
        (),
    )
    .await
    .unwrap();

    // Test both an unimplemented mode (monthly_timesheet_hours) and a payroll-only mode (commission).
    for (comp_id, pt, date) in [
        (720_i64, "monthly_timesheet_hours", "2026-03-10"),
        (721, "commission", "2026-04-10"),
        (722, "shift", "2026-05-10"),
    ] {
        conn.execute(
            "INSERT INTO employee_compensation \
             (id, org_id, employee_id, pay_type, rate_minor, currency, effective_from, effective_to, meta_json) \
             VALUES (?, 1, ?, ?, 500000, 'USD', ?, ?, '{}')",
            [
                libsql::Value::Integer(comp_id),
                libsql::Value::Integer(emp1),
                libsql::Value::Text(pt.to_string()),
                libsql::Value::Text(date.to_string()),
                libsql::Value::Text(date.to_string()),
            ],
        )
        .await
        .unwrap();

        // Admin blocked before persisting any fabricated cost.
        let admin_err = rust_api::db::timesheets::save_timesheet(
            &conn,
            1,
            1,
            &json!({
                "employee_id": emp1,
                "work_date": date,
                "total_hours": 8.0
            }),
            None,
            true,
        )
        .await
        .unwrap_err();
        let admin_text = admin_err.to_string();
        assert!(
            admin_text.contains(pt),
            "expected pay type {pt} in admin error: {admin_text}"
        );
        assert!(
            admin_text.contains("project or site")
                && admin_text.contains("assignment cost override")
                && admin_text.contains("owners and admins only")
                && !admin_text.to_lowercase().contains("role"),
            "override guidance must match resolver precedence for {pt}: {admin_text}"
        );

        // Restricted member/portal user blocked without disclosing pay_type or rate.
        let member_err = rust_api::db::timesheets::save_timesheet(
            &conn,
            1,
            3,
            &json!({
                "employee_id": emp1,
                "work_date": date,
                "total_hours": 8.0
            }),
            None,
            false,
        )
        .await
        .unwrap_err();
        let member_text = member_err.to_string();
        assert!(!member_text.contains(pt), "leaked pay_type: {member_text}");
        assert!(
            !member_text.contains("500000"),
            "leaked rate: {member_text}"
        );
        assert!(
            !member_text.to_lowercase().contains("manual cost rate"),
            "leaked admin-only action: {member_text}"
        );
    }

    let mut ts_rows = conn
        .query("SELECT COUNT(*) FROM timesheets WHERE org_id = 1", ())
        .await
        .unwrap();
    assert_eq!(
        ts_rows
            .next()
            .await
            .unwrap()
            .unwrap()
            .get::<i64>(0)
            .unwrap(),
        0
    );
    drop(ts_rows);

    // Explicit admin manual cost override succeeds without falling back to the period salary.
    let manual = rust_api::db::timesheets::save_timesheet(
        &conn,
        1,
        1,
        &json!({
            "employee_id": emp1,
            "work_date": "2026-04-10",
            "total_hours": 8.0,
            "cost_rate_minor": 2500,
            "cost_currency": "USD"
        }),
        None,
        true,
    )
    .await
    .unwrap();
    assert_eq!(manual["cost_rate_minor"], 2500);
    assert_eq!(manual["cost_amount_minor"], 20_000);

    // Trade/role rate sits below PAY_AGREEMENT and therefore cannot replace an unsupported agreement.
    conn.execute(
        "UPDATE employees SET role = 'Electrician' WHERE id = ?",
        [emp1],
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO pay_rate_rules \
         (org_id, rule_type, employee_id, role, rate_minor, currency, effective_from) \
         VALUES (1, 'TRADE_ROLE', NULL, 'Electrician', 2800, 'USD', '2026-03-01')",
        (),
    )
    .await
    .unwrap();
    assert!(
        rust_api::db::timesheets::save_timesheet(
            &conn,
            1,
            1,
            &json!({
                "employee_id": emp1,
                "work_date": "2026-03-10",
                "total_hours": 8.0
            }),
            None,
            true,
        )
        .await
        .is_err(),
        "trade/role rate must not supersede an active unsupported pay agreement"
    );

    // Explicit project hourly rate rule takes precedence over PAY_AGREEMENT and remains usable.
    conn.execute(
        "INSERT INTO pay_rate_rules \
         (org_id, rule_type, employee_id, project_id, rate_minor, currency, effective_from) \
         VALUES (1, 'WORKER_PROJECT', ?, 501, 3000, 'USD', '2026-03-01')",
        [emp1],
    )
    .await
    .unwrap();
    let overridden = rust_api::db::timesheets::save_timesheet(
        &conn,
        1,
        3,
        &json!({
            "employee_id": emp1,
            "project_id": 501,
            "work_date": "2026-03-10",
            "total_hours": 8.0
        }),
        None,
        false,
    )
    .await
    .unwrap();
    assert_eq!(overridden["id"].is_i64(), true);
}

#[tokio::test]
async fn b2_b3_timesheet_overtime_modes_multi_project_edit_and_spoofed_splits() {
    let state = setup_domain5_test_db().await;
    let conn = state.conn().unwrap();
    let (emp1, _emp2, _future_emp, _foreign_emp) = b10_seed_employees(&conn).await;

    // Org: 6-day Mon-Sat schedule, 8h/day, 40h/week, daily OT mode.
    conn.execute(
        "UPDATE orgs SET meta_json = ? WHERE id = 1",
        [r#"{"work_week_schedule":"mon_sat","week_start_day":0,"work_days_of_week":[0,1,2,3,4,5],"standard_hours_per_day":8,"standard_hours_per_week":40,"overtime_calculation_mode":"daily"}"#],
    )
    .await
    .unwrap();
    conn.execute(
        "UPDATE employee_compensation SET pay_type = 'hourly', rate_minor = 1000, standard_hours_per_day = 8.0, standard_hours_per_week = 40.0 WHERE org_id = 1 AND employee_id = ?",
        [emp1],
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO projects (id, org_id, name) VALUES (601, 1, 'Proj A'), (602, 1, 'Proj B')",
        (),
    )
    .await
    .unwrap();

    // Unit checks for daily / weekly / both split rules.
    assert_eq!(
        rust_api::db::timesheets::split_hours_for_policy(8.0, "daily", 8.0, 40.0, 0.0, 40.0),
        (8.0, 0.0),
        "daily mode must not apply weekly cap"
    );
    assert_eq!(
        rust_api::db::timesheets::split_hours_for_policy(10.0, "weekly", 8.0, 40.0, 0.0, 0.0),
        (10.0, 0.0),
        "weekly mode must not apply daily cap"
    );
    assert_eq!(
        rust_api::db::timesheets::split_hours_for_policy(10.0, "weekly", 8.0, 40.0, 0.0, 35.0),
        (5.0, 5.0)
    );
    assert_eq!(
        rust_api::db::timesheets::split_hours_for_policy(8.0, "both", 8.0, 40.0, 0.0, 40.0),
        (0.0, 8.0)
    );

    // Multi-project Monday (6h + 4h = 10h) with spoofed client regular/overtime split ignored.
    let saved_week = rust_api::db::timesheets::save_timesheet_week(
        &conn,
        1,
        1,
        &json!({
            "employee_id": emp1,
            "week_start": "2026-10-12",
            "entries": [
                { "project_id": 601, "work_date": "2026-10-12", "start_time": "08:00", "end_time": "14:00", "total_hours": 6.0, "regular_hours": 0.0, "overtime_hours": 6.0 },
                { "project_id": 602, "work_date": "2026-10-12", "start_time": "14:00", "end_time": "18:00", "total_hours": 4.0, "regular_hours": 4.0, "overtime_hours": 0.0 },
                { "project_id": 601, "work_date": "2026-10-13", "total_hours": 8.0 },
                { "project_id": 601, "work_date": "2026-10-14", "total_hours": 8.0 },
                { "project_id": 601, "work_date": "2026-10-15", "total_hours": 8.0 },
                { "project_id": 601, "work_date": "2026-10-16", "total_hours": 8.0 },
                { "project_id": 601, "work_date": "2026-10-17", "total_hours": 8.0 }
            ]
        }),
        true,
    )
    .await
    .unwrap();
    let entries = saved_week["entries"].as_array().unwrap();
    let mon_a = entries
        .iter()
        .find(|e| e["work_date"] == "2026-10-12" && e["project_id"] == 601)
        .unwrap();
    let mon_b = entries
        .iter()
        .find(|e| e["work_date"] == "2026-10-12" && e["project_id"] == 602)
        .unwrap();
    let sat = entries
        .iter()
        .find(|e| e["work_date"] == "2026-10-17")
        .unwrap();
    assert_eq!(mon_a["regular_hours"].as_f64().unwrap(), 6.0);
    assert_eq!(mon_a["overtime_hours"].as_f64().unwrap(), 0.0);
    assert_eq!(mon_b["regular_hours"].as_f64().unwrap(), 2.0);
    assert_eq!(mon_b["overtime_hours"].as_f64().unwrap(), 2.0);
    assert_eq!(sat["regular_hours"].as_f64().unwrap(), 8.0);
    assert_eq!(sat["overtime_hours"].as_f64().unwrap(), 0.0);

    // Editing Monday row B replaces its prior 4h instead of double-counting (6 + 2 = 8 reg, 0 OT).
    let mon_b_id = mon_b["id"].as_i64().unwrap();
    let edited = rust_api::db::timesheets::save_timesheet_week(
        &conn,
        1,
        1,
        &json!({
            "employee_id": emp1,
            "week_start": "2026-10-12",
            "entries": [
                { "id": mon_b_id, "project_id": 602, "work_date": "2026-10-12", "start_time": "14:00", "end_time": "16:00", "total_hours": 2.0 }
            ]
        }),
        true,
    )
    .await
    .unwrap();
    let edited_b = edited["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == mon_b_id)
        .unwrap();
    assert_eq!(edited_b["regular_hours"].as_f64().unwrap(), 2.0);
    assert_eq!(edited_b["overtime_hours"].as_f64().unwrap(), 0.0);

    // Read-only preview matches server split without mutating rows.
    let preview = rust_api::db::timesheets::preview_timesheet_week(
        &conn,
        1,
        &json!({
            "employee_id": emp1,
            "week_start": "2026-10-12",
            "entries": [
                { "id": mon_b_id, "project_id": 602, "work_date": "2026-10-12", "total_hours": 3.0 }
            ]
        }),
    )
    .await
    .unwrap();
    assert_eq!(
        preview["entries"][0]["regular_hours"].as_f64().unwrap(),
        2.0
    );
    assert_eq!(
        preview["entries"][0]["overtime_hours"].as_f64().unwrap(),
        1.0
    );
}

#[tokio::test]
async fn b4_b5_b6_rest_day_cost_lop_divisor_and_location_rate() {
    let state = setup_domain5_test_db().await;
    let conn = state.conn().unwrap();
    let (emp1, emp2, _future_emp, _foreign_emp) = b10_seed_employees(&conn).await;

    // B4: sunday_multiplier = 2.0 persists in cost_amount_minor unless manual override replaces it.
    conn.execute(
        "UPDATE employee_compensation SET pay_type = 'hourly', rate_minor = 1000, meta_json = '{\"sunday_multiplier\":2.0}' WHERE org_id = 1 AND employee_id = ?",
        [emp1],
    )
    .await
    .unwrap();
    let sun_ts = rust_api::db::timesheets::save_timesheet(
        &conn,
        1,
        1,
        &json!({
            "employee_id": emp1,
            "work_date": "2026-10-18",
            "total_hours": 4.0
        }),
        None,
        true,
    )
    .await
    .unwrap();
    assert_eq!(sun_ts["cost_amount_minor"], 8000);

    let manual_ts = rust_api::db::timesheets::save_timesheet(
        &conn,
        1,
        1,
        &json!({
            "employee_id": emp1,
            "work_date": "2026-10-25",
            "total_hours": 4.0,
            "cost_rate_minor": 1200,
            "cost_overtime_rate_minor": 1200
        }),
        None,
        true,
    )
    .await
    .unwrap();
    assert_eq!(manual_ts["cost_amount_minor"], 4800);

    // B6: hourly payroll passes timesheet location to WORKER_SITE override.
    conn.execute(
        "INSERT INTO pay_rate_rules \
         (org_id, rule_type, employee_id, location, rate_minor, overtime_rate_minor, currency, effective_from) \
         VALUES (1, 'WORKER_SITE', ?, 'Site North', 2500, 3750, 'USD', '2026-10-01')",
        [emp1],
    )
    .await
    .unwrap();
    rust_api::db::timesheets::save_timesheet(
        &conn,
        1,
        1,
        &json!({
            "employee_id": emp1,
            "work_date": "2026-10-19",
            "total_hours": 4.0,
            "location": "Site North",
            "status": "APPROVED"
        }),
        None,
        true,
    )
    .await
    .unwrap();
    let run_b6 = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "B6 Site Run",
            "period_start": "2026-10-19",
            "period_end": "2026-10-23",
            "pay_date": "2026-10-23",
            "currency": "USD",
            "employee_ids": [emp1]
        }),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let calc_b6 = rust_api::db::payroll::calculate_payroll_run(
        &conn,
        1,
        run_b6["id"].as_i64().unwrap(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(
        calc_b6["total_gross_minor"], 10_000,
        "4h × 2500 Site North rate"
    );

    // B5: string lop_divisor "30" vs "period_workdays".
    conn.execute(
        "UPDATE employee_compensation SET pay_type = 'monthly_with_lop', rate_minor = 300_000, meta_json = '{\"lop_divisor\":\"30\"}' WHERE org_id = 1 AND employee_id = ?",
        [emp2],
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO employee_leaves \
         (org_id, employee_id, leave_type, start_date, end_date, days_count, hours_count, status) \
         VALUES (1, ?, 'UNPAID', '2026-06-03', '2026-06-03', 1.0, 8.0, 'APPROVED')",
        [emp2],
    )
    .await
    .unwrap();
    let run_b5 = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "B5 LOP 30",
            "period_start": "2026-06-01",
            "period_end": "2026-06-30",
            "pay_date": "2026-06-30",
            "currency": "USD",
            "employee_ids": [emp2]
        }),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let calc_b5 = rust_api::db::payroll::calculate_payroll_run(
        &conn,
        1,
        run_b5["id"].as_i64().unwrap(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(
        calc_b5["total_deductions_minor"], 10_000,
        "300000 / 30 string lop_divisor should deduct 10000"
    );
}

#[tokio::test]
async fn b8_agreement_overlap_explicit_close_archived_history_and_cancelled_exclusion() {
    let state = setup_domain5_test_db().await;
    let conn = state.conn().unwrap();
    let (emp1, _emp2, _future_emp, _foreign_emp) = b10_seed_employees(&conn).await;

    let comp_payload = |v: Value| -> rust_api::db::employees::CompensationPayload {
        serde_json::from_value(v).unwrap()
    };

    // Overlapping insert rejected without explicit close_previous_open.
    let err = rust_api::db::employees::save_compensation(
        &conn,
        1,
        emp1,
        comp_payload(json!({
            "pay_type": "monthly_salary",
            "rate_minor": 150_000,
            "currency": "USD",
            "effective_from": "2026-06-01"
        })),
        None,
        Some(1),
    )
    .await;
    assert!(matches!(err, Err(rust_api::error::AppError::Conflict(_))));

    // Explicit close_previous_open atomically closes prior open row on effective_from - 1 day.
    let new_rev = rust_api::db::employees::save_compensation(
        &conn,
        1,
        emp1,
        comp_payload(json!({
            "pay_type": "monthly_salary",
            "rate_minor": 150_000,
            "currency": "USD",
            "effective_from": "2026-06-01",
            "close_previous_open": true
        })),
        None,
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(new_rev["rate_minor"], 150_000);
    let prior =
        rust_api::db::employees::get_active_compensation(&conn, 1, emp1, Some("2026-05-31"))
            .await
            .unwrap()
            .unwrap();
    assert_eq!(prior["effective_to"], "2026-05-31");

    // Archived historical agreement still explains past work date; CANCELLED row is excluded.
    let prior_id = prior["id"].as_i64().unwrap();
    conn.execute(
        "UPDATE employee_compensation SET archived_at = datetime('now') WHERE org_id = 1 AND id = ?",
        [prior_id],
    )
    .await
    .unwrap();
    assert!(
        rust_api::db::employees::get_active_compensation(&conn, 1, emp1, Some("2026-05-15"))
            .await
            .unwrap()
            .is_some(),
        "archived agreement must remain selectable for past work dates"
    );

    conn.execute(
        "INSERT INTO employee_compensation \
         (id, org_id, employee_id, pay_type, rate_minor, currency, effective_from, effective_to, status) \
         VALUES (910, 1, ?, 'monthly_salary', 999_999, 'USD', '2026-06-01', '2026-06-30', 'CANCELLED')",
        [emp1],
    )
    .await
    .unwrap();
    let june = rust_api::db::employees::get_active_compensation(&conn, 1, emp1, Some("2026-06-15"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        june["rate_minor"], 150_000,
        "CANCELLED revision must be excluded"
    );

    // Archived draft timesheet must not count toward weekly_totals_excluding in preview.
    conn.execute(
        "INSERT INTO timesheets \
         (org_id, employee_id, work_date, total_hours, regular_hours, overtime_hours, status, archived_at) \
         VALUES (1, ?, '2026-11-02', 40.0, 40.0, 0.0, 'DRAFT', datetime('now'))",
        [emp1],
    )
    .await
    .unwrap();
    let preview = rust_api::db::timesheets::preview_timesheet_week(
        &conn,
        1,
        &json!({
            "employee_id": emp1,
            "week_start": "2026-11-02",
            "entries": [{ "work_date": "2026-11-03", "total_hours": 8.0 }]
        }),
    )
    .await
    .unwrap();
    assert_eq!(
        preview["entries"][0]["regular_hours"].as_f64().unwrap(),
        8.0
    );
    assert_eq!(
        preview["entries"][0]["overtime_hours"].as_f64().unwrap(),
        0.0
    );
}

#[test]
fn b9_org_timezone_calendar_date_and_invalid_fallback() {
    let (utc_date, utc_tz, utc_ok) = rust_api::db::customer_accounts::org_today_for_tz(Some("UTC"));
    assert_eq!(utc_tz, "UTC");
    assert!(utc_ok);
    assert_eq!(utc_date.len(), 10);

    let (_ist_date, ist_tz, ist_ok) =
        rust_api::db::customer_accounts::org_today_for_tz(Some("Asia/Kolkata"));
    assert_eq!(ist_tz, "Asia/Kolkata");
    assert!(ist_ok);

    let (_ny_date, ny_tz, ny_ok) =
        rust_api::db::customer_accounts::org_today_for_tz(Some("America/New_York"));
    assert_eq!(ny_tz, "America/New_York");
    assert!(ny_ok);

    let (miss_date, miss_tz, miss_ok) = rust_api::db::customer_accounts::org_today_for_tz(None);
    assert_eq!(miss_tz, "UTC");
    assert!(!miss_ok);
    assert_eq!(miss_date, utc_date);

    let (bad_date, bad_tz, bad_ok) =
        rust_api::db::customer_accounts::org_today_for_tz(Some("Not/A_Zone"));
    assert_eq!(bad_tz, "UTC");
    assert!(!bad_ok);
    assert_eq!(bad_date, utc_date);
}

#[tokio::test]
async fn migration_94_idempotency_backfill_dry_run_inheritance_transitions_and_provenance() {
    let db = libsql::Builder::new_local(":memory:")
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();
    rust_api::migrations::migrate(&conn).await.unwrap();
    rust_api::migrations::migrate(&conn).await.unwrap();

    // Verify migration 94 is recorded once.
    let mut m_rows = conn
        .query(
            "SELECT COUNT(*) FROM schema_migrations WHERE version = 94",
            (),
        )
        .await
        .unwrap();
    assert_eq!(
        m_rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        1
    );
    drop(m_rows);

    // Seed org (8h/day, 48h/week, Mon-Sat) and 3 employees:
    // - legacy_emp (NULL basis, 40h/wk — must become LEGACY_PINNED, never 48h)
    // - inherit_emp (explicit INHERIT_ORG — resolves 8/48)
    // - override_emp (explicit OVERRIDE 40h/wk ending 2026-10-18 -> resumes INHERIT_ORG 2026-10-19)
    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency, timezone, meta_json) \
         VALUES (1, 'wf-mig-org', 'Migration Test Co', 'USD', 'UTC', ?)",
        [r#"{"work_week_schedule":"mon_sat","week_start_day":0,"work_days_of_week":[0,1,2,3,4,5],"standard_hours_per_day":8,"standard_hours_per_week":48,"overtime_calculation_mode":"daily"}"#],
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO employees (id, org_id, name, joining_date, status) VALUES \
         (10, 1, 'Legacy Worker', '2025-01-01', 'Active'), \
         (11, 1, 'Inherit Worker', '2026-01-01', 'Active'), \
         (12, 1, 'Override Worker', '2026-01-01', 'Active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO employee_compensation \
         (id, org_id, employee_id, pay_type, rate_minor, currency, effective_from, standard_hours_per_day, standard_hours_per_week, working_hours_basis, overtime_rates_basis) VALUES \
         (100, 1, 10, 'monthly_salary', 555000, 'USD', '2025-01-01', 8.0, 40.0, NULL, NULL), \
         (101, 1, 11, 'monthly_salary', 400000, 'USD', '2026-01-01', 8.0, 40.0, 'INHERIT_ORG', 'INHERIT_ORG'), \
         (102, 1, 12, 'monthly_salary', 420000, 'USD', '2026-01-01', 8.0, 40.0, 'OVERRIDE', 'OVERRIDE')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "UPDATE employee_compensation SET effective_to = '2026-10-18' WHERE id = 102",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO payroll_runs \
         (id, org_id, run_number, title, period_start, period_end, pay_date, currency, total_gross_minor, total_net_minor, employees_count, status) \
         VALUES (200, 1, 'PR-OLD', 'Historical Paid', '2026-01-01', '2026-01-31', '2026-01-31', 'USD', 555000, 555000, 1, 'PAID')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO payslips \
         (id, org_id, payroll_run_id, employee_id, payslip_number, period_start, period_end, pay_date, currency, basic_salary_minor, gross_pay_minor, net_pay_minor, status) \
         VALUES (300, 1, 200, 10, 'PS-OLD', '2026-01-01', '2026-01-31', '2026-01-31', 'USD', 555000, 555000, 555000, 'PAID')",
        (),
    )
    .await
    .unwrap();

    // Dry-run report contains counts/IDs only (zero salaries/PII).
    let dry = rust_api::db::workforce_policy::dry_run_workforce_policy_backfill(&conn, 1)
        .await
        .unwrap();
    let dry_text = dry.to_string();
    assert!(!dry_text.contains("555000"), "dry run leaked salary");
    assert!(
        !dry_text.contains("Legacy Worker"),
        "dry run leaked worker name"
    );
    assert_eq!(
        dry["compensations_40h_in_non_40h_org_ids"],
        json!([100, 101, 102])
    );

    // Backfill twice (idempotent); legacy stays LEGACY_PINNED at 40h and PAID run stays unchanged.
    rust_api::db::workforce_policy::backfill_org_workforce_policy(&conn, 1, Some(1))
        .await
        .unwrap();
    let second = rust_api::db::workforce_policy::backfill_org_workforce_policy(&conn, 1, Some(1))
        .await
        .unwrap();
    assert_eq!(second["org_seeded"], false);
    assert_eq!(second["compensations_marked_legacy_pinned"], 0);

    let legacy_res = rust_api::db::workforce_policy::resolve_workforce_policy(
        &conn,
        1,
        Some(10),
        "2026-10-12",
        true,
    )
    .await
    .unwrap();
    assert_eq!(legacy_res.working_hours.source, "LEGACY_PINNED");
    assert_eq!(legacy_res.working_hours.standard_hours_per_week, 40.0);

    // Non-salary explanation omits overtime_rates and compensation_id.
    let safe_res = rust_api::db::workforce_policy::resolve_workforce_policy(
        &conn,
        1,
        Some(11),
        "2026-10-12",
        false,
    )
    .await
    .unwrap();
    assert_eq!(safe_res.working_hours.source, "INHERIT_ORG");
    assert_eq!(safe_res.working_hours.standard_hours_per_week, 48.0);
    assert!(safe_res.overtime_rates.is_none());
    assert!(safe_res.compensation_id.is_none());

    // Ending override resumes INHERIT_ORG (48h) the following day.
    let ov_active = rust_api::db::workforce_policy::resolve_workforce_policy(
        &conn,
        1,
        Some(12),
        "2026-10-15",
        true,
    )
    .await
    .unwrap();
    assert_eq!(ov_active.working_hours.source, "OVERRIDE");
    assert_eq!(ov_active.working_hours.standard_hours_per_week, 40.0);
    let ov_ended = rust_api::db::workforce_policy::resolve_workforce_policy(
        &conn,
        1,
        Some(12),
        "2026-10-19",
        true,
    )
    .await
    .unwrap();
    assert_eq!(ov_ended.working_hours.source, "INHERIT_ORG");
    assert_eq!(ov_ended.working_hours.standard_hours_per_week, 48.0);

    // Editing a legacy agreement overlapping a PAID payroll run is rejected by the lock guard.
    let locked_edit_err = rust_api::db::employees::save_compensation(
        &conn,
        1,
        10,
        serde_json::from_value(json!({
            "pay_type": "monthly_salary",
            "rate_minor": 600000,
            "currency": "USD",
            "effective_from": "2025-01-01",
            "standard_hours_per_day": 8.0,
            "standard_hours_per_week": 40.0
        }))
        .unwrap(),
        Some(100),
        Some(1),
    )
    .await;
    assert!(matches!(
        locked_edit_err,
        Err(rust_api::error::AppError::Conflict(_))
    ));

    // Salary-only edit on an unlocked legacy agreement carries LEGACY_PINNED forward.
    conn.execute(
        "INSERT INTO employees (id, org_id, name, joining_date, status) VALUES (13, 1, 'Unlocked Legacy', '2026-02-01', 'Active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO employee_compensation \
         (id, org_id, employee_id, pay_type, rate_minor, currency, effective_from, standard_hours_per_day, standard_hours_per_week, working_hours_basis, overtime_rates_basis) \
         VALUES (103, 1, 13, 'monthly_salary', 555000, 'USD', '2026-02-01', 8.0, 40.0, 'LEGACY_PINNED', 'LEGACY_PINNED')",
        (),
    )
    .await
    .unwrap();
    let edited_legacy = rust_api::db::employees::save_compensation(
        &conn,
        1,
        13,
        serde_json::from_value(json!({
            "pay_type": "monthly_salary",
            "rate_minor": 600000,
            "currency": "USD",
            "effective_from": "2026-02-01",
            "standard_hours_per_day": 8.0,
            "standard_hours_per_week": 40.0
        }))
        .unwrap(),
        Some(103),
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(edited_legacy["working_hours_basis"], "LEGACY_PINNED");
    assert_eq!(edited_legacy["standard_hours_per_week"], 40.0);

    // D2: block week_start_day transition and non-boundary effective dates.
    let d2_err = rust_api::db::workforce_policy::save_org_workforce_policy_version(
        &conn,
        1,
        serde_json::from_value(json!({
            "effective_from": "2030-01-07",
            "week_start_day": 6,
            "standard_hours_per_day": 8.0,
            "standard_hours_per_week": 48.0
        }))
        .unwrap(),
        Some(1),
    )
    .await;
    assert!(matches!(
        d2_err,
        Err(rust_api::error::AppError::Conflict(_))
    ));
    let non_boundary = rust_api::db::workforce_policy::save_org_workforce_policy_version(
        &conn,
        1,
        serde_json::from_value(json!({
            "effective_from": "2030-01-08",
            "standard_hours_per_day": 8.0,
            "standard_hours_per_week": 44.0
        }))
        .unwrap(),
        Some(1),
    )
    .await;
    assert!(matches!(
        non_boundary,
        Err(rust_api::error::AppError::BadRequest(_))
    ));

    // Schedule future v2 on Monday 2030-01-07; inheriting worker gets 44h, override keeps 40h.
    let v2 = rust_api::db::workforce_policy::save_org_workforce_policy_version(
        &conn,
        1,
        serde_json::from_value(json!({
            "effective_from": "2030-01-07",
            "standard_hours_per_day": 8.0,
            "standard_hours_per_week": 44.0
        }))
        .unwrap(),
        Some(1),
    )
    .await
    .unwrap();
    let v2_id = v2["id"].as_i64().unwrap();
    assert_eq!(
        rust_api::db::workforce_policy::resolve_workforce_policy(
            &conn,
            1,
            Some(11),
            "2030-01-07",
            false
        )
        .await
        .unwrap()
        .working_hours
        .standard_hours_per_week,
        44.0
    );

    // D3: payroll run spanning v1 -> v2 succeeds with split-period calculation.
    let span_run = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "Spanning Run",
            "period_start": "2030-01-01",
            "period_end": "2030-01-31",
            "pay_date": "2030-01-31",
            "currency": "USD",
            "employee_ids": [11]
        }),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let span_res = rust_api::db::payroll::calculate_payroll_run(
        &conn,
        1,
        span_run["id"].as_i64().unwrap(),
        None,
        Some(1),
    )
    .await;
    assert!(
        span_res.is_ok(),
        "D3 split-period calculation should succeed: {span_res:?}"
    );

    // Cancel future v2 and verify v1 reopens.
    rust_api::db::workforce_policy::cancel_org_workforce_policy_version(&conn, 1, v2_id, Some(1))
        .await
        .unwrap();
    assert_eq!(
        rust_api::db::workforce_policy::resolve_workforce_policy(
            &conn,
            1,
            Some(11),
            "2030-01-07",
            false
        )
        .await
        .unwrap()
        .working_hours
        .standard_hours_per_week,
        48.0
    );

    // Stale expected_policy_token fails with 409 POLICY_CHANGED.
    let stale_err = rust_api::db::timesheets::save_timesheet_week(
        &conn,
        1,
        1,
        &json!({
            "employee_id": 11,
            "week_start": "2026-10-12",
            "expected_policy_token": "stale-token",
            "entries": [{ "work_date": "2026-10-12", "total_hours": 8.0 }]
        }),
        true,
    )
    .await;
    match stale_err {
        Err(rust_api::error::AppError::ConflictDetail(d)) => {
            assert_eq!(d["code"], "POLICY_CHANGED");
        }
        other => panic!("expected ConflictDetail POLICY_CHANGED, got {other:?}"),
    }

    // New calculated payroll run records policy_provenance; historical PAID run remains unchanged.
    let ok_run = rust_api::db::payroll::save_payroll_run(
        &conn,
        1,
        &json!({
            "title": "Oct Provenance Run",
            "period_start": "2026-10-01",
            "period_end": "2026-10-31",
            "pay_date": "2026-10-31",
            "currency": "USD",
            "employee_ids": [11]
        }),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let calc_ok = rust_api::db::payroll::calculate_payroll_run(
        &conn,
        1,
        ok_run["id"].as_i64().unwrap(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    assert!(calc_ok["meta_json"]["policy_provenance"]["org_policy_version_number"].is_number());
    let mut old_paid = conn
        .query(
            "SELECT status, total_gross_minor, total_net_minor FROM payroll_runs WHERE id = 200",
            (),
        )
        .await
        .unwrap();
    let old_row = old_paid.next().await.unwrap().unwrap();
    assert_eq!(old_row.get::<String>(0).unwrap(), "PAID");
    assert_eq!(old_row.get::<i64>(1).unwrap(), 555000);
    assert_eq!(old_row.get::<i64>(2).unwrap(), 555000);
}

#[tokio::test]
async fn integration_pre_backfill_explicit_route_conflicts_and_repeat_idempotency() {
    let db_path = std::env::temp_dir().join(format!("test_pre_bf_{}.db", uuid::Uuid::new_v4()));
    let db = libsql::Builder::new_local(db_path.to_str().unwrap())
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();
    rust_api::migrations::migrate(&conn).await.unwrap();

    // Seed org 1 (48h/wk) and org 2 (foreign tenant) + users (owner=1, member=2, viewer=3).
    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency, timezone, meta_json) VALUES \
         (1, 'pre-bf-1', 'Pre Backfill 1', 'USD', 'UTC', ?), \
         (2, 'pre-bf-2', 'Pre Backfill 2', 'USD', 'UTC', '{}')",
        [r#"{"work_week_schedule":"mon_sat","week_start_day":0,"work_days_of_week":[0,1,2,3,4,5],"standard_hours_per_day":8,"standard_hours_per_week":48,"overtime_calculation_mode":"daily"}"#],
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_modules (org_id, module_id, enabled) VALUES \
         (1, 'employees', 1), (1, 'timesheets', 1), (1, 'payroll', 1), \
         (2, 'employees', 1), (2, 'timesheets', 1), (2, 'payroll', 1)",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash) VALUES \
         (1, 'owner1', 'owner1@test.local', 'Owner 1', 'hash'), \
         (2, 'member1', 'member1@test.local', 'Member 1', 'hash'), \
         (3, 'viewer1', 'viewer1@test.local', 'Viewer 1', 'hash')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES \
         (1, 1, 'owner'), (1, 2, 'member'), (1, 3, 'viewer')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO employees (id, org_id, name, joining_date, status) VALUES \
         (10, 1, 'Legacy Worker', '2025-01-01', 'Active'), \
         (11, 1, 'Explicit Worker', '2026-01-01', 'Active'), \
         (12, 1, 'Overlap Worker', '2026-01-01', 'Active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO employee_compensation \
         (id, org_id, employee_id, pay_type, rate_minor, currency, effective_from, effective_to, standard_hours_per_day, standard_hours_per_week, working_hours_basis, overtime_rates_basis) VALUES \
         (100, 1, 10, 'monthly_salary', 500000, 'USD', '2025-01-01', NULL, 8.0, 40.0, NULL, NULL), \
         (101, 1, 11, 'monthly_salary', 400000, 'USD', '2026-01-01', NULL, 8.0, 48.0, 'INHERIT_ORG', 'INHERIT_ORG'), \
         (102, 1, 12, 'monthly_salary', 400000, 'USD', '2026-01-01', '2026-06-30', 8.0, 40.0, NULL, NULL), \
         (103, 1, 12, 'monthly_salary', 450000, 'USD', '2026-06-01', NULL, 8.0, 40.0, NULL, NULL)",
        (),
    )
    .await
    .unwrap();

    // Pre-backfill read reports uninitialized fallback with ZERO lazy writes.
    assert!(
        !rust_api::db::workforce_policy::org_policy_initialized(&conn, 1)
            .await
            .unwrap()
    );
    let pre = rust_api::db::workforce_policy::resolve_workforce_policy(
        &conn,
        1,
        Some(11),
        "2026-10-12",
        false,
    )
    .await
    .unwrap();
    assert!(!pre.policy_initialized);
    assert_eq!(
        pre.working_hours.source_label.as_deref(),
        Some("Workspace fallback (uninitialized)")
    );
    let mut vc = conn
        .query(
            "SELECT COUNT(*) FROM org_workforce_policies WHERE org_id = 1",
            (),
        )
        .await
        .unwrap();
    assert_eq!(vc.next().await.unwrap().unwrap().get::<i64>(0).unwrap(), 0);
    drop(vc);

    // Dry-run detects overlap without writing anything.
    let dry = rust_api::db::workforce_policy::dry_run_workforce_policy_backfill(&conn, 1)
        .await
        .unwrap();
    assert_eq!(
        dry["overlapping_compensation_windows"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let mut vc2 = conn
        .query(
            "SELECT COUNT(*) FROM org_workforce_policies WHERE org_id = 1",
            (),
        )
        .await
        .unwrap();
    assert_eq!(vc2.next().await.unwrap().unwrap().get::<i64>(0).unwrap(), 0);
    drop(vc2);

    // Strict backfill blocks on overlap without mutating org_workforce_policies or agreements.
    let conflict =
        rust_api::db::workforce_policy::backfill_org_workforce_policy(&conn, 1, Some(1)).await;
    match conflict {
        Err(rust_api::error::AppError::ConflictDetail(d)) => {
            assert_eq!(d["code"], "BACKFILL_CONFLICTS");
        }
        other => panic!("expected ConflictDetail BACKFILL_CONFLICTS, got {other:?}"),
    }
    let mut vc3 = conn
        .query(
            "SELECT COUNT(*) FROM org_workforce_policies WHERE org_id = 1",
            (),
        )
        .await
        .unwrap();
    assert_eq!(vc3.next().await.unwrap().unwrap().get::<i64>(0).unwrap(), 0);
    drop(vc3);

    // Build router to verify no blanket allow_conflicts bypass AND RBAC/foreign-org isolation.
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
    let state = AppState::new(
        Arc::new(db),
        Arc::new(config),
        Arc::new(rust_api::storage::ObjectStorage::new(None)),
    );
    let app = create_router(state.clone());
    let owner_token = create_auth_token(1, &state.config.jwt_secret);
    let member_token = create_auth_token(2, &state.config.jwt_secret);
    let viewer_token = create_auth_token(3, &state.config.jwt_secret);

    let bypass_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/workforce-policies/backfill")
        .header("Authorization", format!("Bearer {owner_token}"))
        .header("Content-Type", "application/json")
        .body(Body::from(r#"{"allow_conflicts":true}"#))
        .unwrap();
    let bypass_res = app.clone().oneshot(bypass_req).await.unwrap();
    assert_eq!(bypass_res.status(), StatusCode::CONFLICT);
    let mut vc4 = conn
        .query(
            "SELECT COUNT(*) FROM org_workforce_policies WHERE org_id = 1",
            (),
        )
        .await
        .unwrap();
    assert_eq!(vc4.next().await.unwrap().unwrap().get::<i64>(0).unwrap(), 0);
    drop(vc4);

    // Explicitly resolve overlap, then run backfill twice (idempotent).
    conn.execute(
        "UPDATE employee_compensation SET effective_to = '2026-05-31' WHERE org_id = 1 AND id = 102",
        (),
    )
    .await
    .unwrap();
    let tx1 = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await
        .unwrap();
    let res1 = rust_api::db::workforce_policy::backfill_org_workforce_policy(&tx1, 1, Some(1))
        .await
        .unwrap();
    tx1.commit().await.unwrap();
    assert_eq!(res1["org_seeded"], true);
    assert_eq!(res1["compensations_marked_legacy_pinned"], 3);

    // Repeat execution is a safe idempotent no-op.
    let tx2 = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await
        .unwrap();
    let res2 = rust_api::db::workforce_policy::backfill_org_workforce_policy(&tx2, 1, Some(1))
        .await
        .unwrap();
    tx2.commit().await.unwrap();
    assert_eq!(res2["org_seeded"], false);
    assert_eq!(res2["compensations_marked_legacy_pinned"], 0);

    // Verify explicit INHERIT_ORG stayed intact and legacy 40h stayed LEGACY_PINNED at 40h.
    let legacy = rust_api::db::workforce_policy::resolve_workforce_policy(
        &conn,
        1,
        Some(10),
        "2026-10-12",
        true,
    )
    .await
    .unwrap();
    assert!(legacy.policy_initialized);
    assert_eq!(legacy.working_hours.source, "LEGACY_PINNED");
    assert_eq!(legacy.working_hours.standard_hours_per_week, 40.0);
    let explicit = rust_api::db::workforce_policy::resolve_workforce_policy(
        &conn,
        1,
        Some(11),
        "2026-10-12",
        false,
    )
    .await
    .unwrap();
    assert_eq!(explicit.working_hours.source, "INHERIT_ORG");
    assert_eq!(explicit.working_hours.standard_hours_per_week, 48.0);
    assert_ne!(pre.policy_token, explicit.policy_token);

    // range_policy_varies detects differing worker policies across leave ranges.
    conn.execute(
        "UPDATE employee_compensation SET standard_hours_per_day = 6.0 WHERE org_id = 1 AND id = 103",
        (),
    )
    .await
    .unwrap();
    assert!(
        !rust_api::db::workforce_policy::check_range_policy_variation(
            &conn,
            1,
            Some(12),
            "2026-04-01",
            "2026-04-05"
        )
        .await
        .unwrap()
    );
    assert!(
        rust_api::db::workforce_policy::check_range_policy_variation(
            &conn,
            1,
            Some(12),
            "2026-05-29",
            "2026-06-03"
        )
        .await
        .unwrap()
    );

    // RBAC & foreign-org HTTP enforcement on backfill routes.

    for (method, path, tok) in [
        (
            "POST",
            "/api/v1/organizations/1/workforce-policies/backfill",
            &member_token,
        ),
        (
            "POST",
            "/api/v1/organizations/1/workforce-policies/backfill",
            &viewer_token,
        ),
        (
            "GET",
            "/api/v1/organizations/1/workforce-policies/backfill-dry-run",
            &member_token,
        ),
        (
            "POST",
            "/api/v1/organizations/2/workforce-policies/backfill",
            &owner_token,
        ),
    ] {
        let req = Request::builder()
            .method(method)
            .uri(path)
            .header("Authorization", format!("Bearer {tok}"))
            .header("Content-Type", "application/json")
            .body(Body::from(if method == "POST" { "{}" } else { "" }))
            .unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        assert!(
            matches!(res.status(), StatusCode::FORBIDDEN | StatusCode::NOT_FOUND),
            "expected 403/404 for {method} {path}, got {}",
            res.status()
        );
    }
}

#[tokio::test]
async fn integration_scheduled_activation_reader_consistency_and_policy_token() {
    let db = libsql::Builder::new_local(":memory:")
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();
    rust_api::migrations::migrate(&conn).await.unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency, timezone, meta_json) \
         VALUES (1, 'sched-org', 'Scheduled Org', 'USD', 'UTC', ?)",
        [r#"{"work_week_schedule":"mon_sat","week_start_day":0,"work_days_of_week":[0,1,2,3,4,5],"standard_hours_per_day":8,"standard_hours_per_week":48,"overtime_calculation_mode":"weekly"}"#],
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_modules (org_id, module_id, enabled) VALUES \
         (1, 'employees', 1), (1, 'timesheets', 1), (1, 'payroll', 1)",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO employees (id, org_id, name, joining_date, status) VALUES (10, 1, 'Worker A', '2026-01-01', 'Active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO employee_compensation (id, org_id, employee_id, pay_type, rate_minor, currency, effective_from, standard_hours_per_day, standard_hours_per_week, working_hours_basis, overtime_rates_basis) \
         VALUES (100, 1, 10, 'hourly', 1000, 'USD', '2026-01-01', 8.0, 40.0, 'INHERIT_ORG', 'INHERIT_ORG')",
        (),
    )
    .await
    .unwrap();
    rust_api::db::workforce_policy::backfill_org_workforce_policy(&conn, 1, Some(1))
        .await
        .unwrap();

    // Schedule future v2 on Monday 2031-02-03 reducing weekly threshold from 48h to 44h.
    let v2 = rust_api::db::workforce_policy::save_org_workforce_policy_version(
        &conn,
        1,
        serde_json::from_value(json!({
            "effective_from": "2031-02-03",
            "standard_hours_per_day": 8.0,
            "standard_hours_per_week": 44.0,
            "overtime_calculation_mode": "weekly"
        }))
        .unwrap(),
        Some(1),
    )
    .await
    .unwrap();
    let v2_id = v2["id"].as_i64().unwrap();

    // Compatibility mirror orgs.meta_json MUST remain at 48h (future version not mirrored on save).
    let mut meta_r = conn
        .query("SELECT meta_json FROM orgs WHERE id = 1", ())
        .await
        .unwrap();
    let meta_s: String = meta_r.next().await.unwrap().unwrap().get(0).unwrap();
    drop(meta_r);
    assert!(meta_s.contains("\"standard_hours_per_week\":48"));

    // Resolver activates v2 automatically on 2031-02-03 and changes policy_token.
    let before = rust_api::db::workforce_policy::resolve_workforce_policy(
        &conn,
        1,
        Some(10),
        "2031-02-02",
        false,
    )
    .await
    .unwrap();
    let on = rust_api::db::workforce_policy::resolve_workforce_policy(
        &conn,
        1,
        Some(10),
        "2031-02-03",
        false,
    )
    .await
    .unwrap();
    let after = rust_api::db::workforce_policy::resolve_workforce_policy(
        &conn,
        1,
        Some(10),
        "2031-02-10",
        false,
    )
    .await
    .unwrap();
    assert_eq!(before.working_hours.standard_hours_per_week, 48.0);
    assert_eq!(on.working_hours.standard_hours_per_week, 44.0);
    assert_eq!(after.working_hours.standard_hours_per_week, 44.0);
    assert_ne!(before.policy_token, on.policy_token);

    // Single-entry save_timesheet honors v2 (44h/week) on 2031-02-03..2031-02-08 without changing orgs.meta_json.
    for d in [
        "2031-02-03",
        "2031-02-04",
        "2031-02-05",
        "2031-02-06",
        "2031-02-07",
    ] {
        rust_api::db::timesheets::save_timesheet(
            &conn,
            1,
            1,
            &json!({ "employee_id": 10, "work_date": d, "total_hours": 8.0 }),
            None,
            true,
        )
        .await
        .unwrap();
    }
    let sat = rust_api::db::timesheets::save_timesheet(
        &conn,
        1,
        1,
        &json!({ "employee_id": 10, "work_date": "2031-02-08", "total_hours": 8.0 }),
        None,
        true,
    )
    .await
    .unwrap();
    assert_eq!(sat["regular_hours"].as_f64().unwrap(), 4.0);
    assert_eq!(sat["overtime_hours"].as_f64().unwrap(), 4.0);

    // Pre-existing policy_snapshot is preserved across submit_timesheets.
    let sat_id = sat["id"].as_i64().unwrap();
    conn.execute(
        "UPDATE timesheets SET meta_json = ? WHERE id = ?",
        [
            libsql::Value::Text(
                r#"{"policy_snapshot":{"std_weekly":99,"sentinel":"kept"}}"#.to_string(),
            ),
            libsql::Value::Integer(sat_id),
        ],
    )
    .await
    .unwrap();
    rust_api::db::timesheets::submit_timesheets(&conn, 1, 1, &[sat_id])
        .await
        .unwrap();
    let mut snap_r = conn
        .query("SELECT meta_json FROM timesheets WHERE id = ?", [sat_id])
        .await
        .unwrap();
    let snap_s: String = snap_r.next().await.unwrap().unwrap().get(0).unwrap();
    drop(snap_r);
    assert!(snap_s.contains("\"sentinel\":\"kept\""));

    // list_open_payroll_periods returns open runs and excludes CANCELLED rows.
    conn.execute(
        "INSERT INTO payroll_runs (org_id, run_number, title, period_start, period_end, pay_date, status) VALUES \
         (1, 'PR-OPEN', 'Open', '2031-02-01', '2031-02-28', '2031-02-28', 'CALCULATED'), \
         (1, 'PR-CANC', 'Cancelled', '2031-02-01', '2031-02-28', '2031-02-28', 'CANCELLED')",
        (),
    )
    .await
    .unwrap();
    let (open_periods, truncated) =
        rust_api::db::workforce_policy::list_open_payroll_periods(&conn, 1, "2026-12-25")
            .await
            .unwrap();
    assert!(!truncated);
    assert_eq!(open_periods.len(), 1);
    assert_eq!(open_periods[0]["run_number"], "PR-OPEN");

    // Cancelling v2 reopens v1 (48h) cleanly.
    rust_api::db::workforce_policy::cancel_org_workforce_policy_version(&conn, 1, v2_id, Some(1))
        .await
        .unwrap();
    let reverted = rust_api::db::workforce_policy::resolve_workforce_policy(
        &conn,
        1,
        Some(10),
        "2031-02-03",
        false,
    )
    .await
    .unwrap();
    assert_eq!(reverted.working_hours.standard_hours_per_week, 48.0);
    assert_eq!(reverted.org_policy_version_number, Some(1));
    assert_ne!(reverted.policy_token, on.policy_token);
}

#[tokio::test]
async fn phase1_to_5_financial_and_security_regression() {
    let state = setup_domain5_test_db().await;
    let conn = state.conn().unwrap();
    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))",
        (),
    )
    .await
    .unwrap();
    for v in 1..=93 {
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (?)",
            [v],
        )
        .await
        .unwrap();
    }
    rust_api::migrations::migrate(&conn).await.unwrap();
    let (emp1, emp2, _future_emp, _foreign_emp) = b10_seed_employees(&conn).await;
    let app = create_router(state.clone());
    let owner_token = create_auth_token(1, &state.config.jwt_secret);
    let member_token = create_auth_token(3, &state.config.jwt_secret);

    // Initialize org workforce policy so INHERIT_ORG agreements resolve schedules
    rust_api::db::workforce_policy::save_org_workforce_policy_version(
        &conn,
        1,
        serde_json::from_value(json!({
            "effective_from": "2026-01-01",
            "work_week_schedule": "mon_fri",
            "week_start_day": 0,
            "work_days_of_week": [0, 1, 2, 3, 4],
            "standard_hours_per_day": 8.0,
            "standard_hours_per_week": 40.0
        }))
        .unwrap(),
        Some(1),
    )
    .await
    .unwrap();

    // 1. Schedule Template Revision Safety & Archival Protection
    let (s, sched) = ts_call(
        &app,
        "POST",
        "/api/v1/organizations/1/org-schedules",
        &owner_token,
        Some(json!({
            "name": "Site 6-Day",
            "effective_from": "2026-01-01",
            "work_week_schedule": "mon_sat",
            "week_start_day": 0,
            "work_days_of_week": [0, 1, 2, 3, 4, 5],
            "standard_hours_per_day": 8.0,
            "standard_hours_per_week": 48.0,
            "overtime_multiplier": 1.5
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    let sched_id = sched["id"].as_i64().unwrap();

    // Update schedule for a future date -> creates v2 without mutating v1
    let (s, _) = ts_call(
        &app,
        "PUT",
        &format!("/api/v1/organizations/1/org-schedules/{sched_id}"),
        &owner_token,
        Some(json!({
            "name": "Site 6-Day",
            "effective_from": "2026-06-01",
            "work_week_schedule": "mon_sat",
            "week_start_day": 0,
            "work_days_of_week": [0, 1, 2, 3, 4, 5],
            "standard_hours_per_day": 9.0,
            "standard_hours_per_week": 54.0,
            "overtime_multiplier": 1.5
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);

    // Assign schedule to emp1 with ONE_TIME bonus + optimistic concurrency check
    conn.execute(
        "DELETE FROM employee_compensation WHERE employee_id = ?1",
        [emp1],
    )
    .await
    .unwrap();
    let (s, comp_created) = ts_call(
        &app,
        "POST",
        &format!("/api/v1/organizations/1/employees/{emp1}/compensations"),
        &owner_token,
        Some(json!({
            "pay_type": "monthly_salary",
            "rate_minor": 100_000,
            "currency": "USD",
            "effective_from": "2026-01-01",
            "working_hours_basis": "INHERIT_ORG",
            "schedule_id": sched_id,
            "components": [
                {
                    "component_type": "EARNING",
                    "name": "Joining Bonus",
                    "amount_minor": 20_000,
                    "frequency": "ONE_TIME"
                }
            ]
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    let comp_id = comp_created["id"].as_i64().unwrap();

    // Historical resolution on 2026-02-15 sees v1 (8h/day); 2026-06-15 sees v2 (9h/day)
    let p_v1 = rust_api::db::workforce_policy::resolve_workforce_policy(
        &conn,
        1,
        Some(emp1),
        "2026-02-15",
        true,
    )
    .await
    .unwrap();
    assert_eq!(p_v1.working_hours.standard_hours_per_day, 8.0);
    let p_v2 = rust_api::db::workforce_policy::resolve_workforce_policy(
        &conn,
        1,
        Some(emp1),
        "2026-06-15",
        true,
    )
    .await
    .unwrap();
    assert_eq!(
        p_v2.working_hours.standard_hours_per_day,
        9.0,
        "comp_created={comp_created}, p_v2={p_v2:?}"
    );

    // Stale expected_updated_at on compensation returns 409 Conflict
    let (stale_comp, _) = ts_call(
        &app,
        "PUT",
        &format!("/api/v1/organizations/1/employees/{emp1}/compensations/{comp_id}"),
        &owner_token,
        Some(json!({
            "pay_type": "monthly_salary",
            "rate_minor": 110_000,
            "currency": "USD",
            "effective_from": "2026-01-01",
            "expected_updated_at": "1999-01-01 00:00:00"
        })),
    )
    .await;
    assert_eq!(stale_comp, StatusCode::CONFLICT);

    // Deleting referenced schedule archives it instead of destroying history, and blocks new assignments
    let (del_s, _) = ts_call(
        &app,
        "DELETE",
        &format!("/api/v1/organizations/1/org-schedules/{sched_id}"),
        &owner_token,
        None,
    )
    .await;
    assert_eq!(del_s, StatusCode::NO_CONTENT);
    let (assign_arch_s, _) = ts_call(
        &app,
        "POST",
        &format!("/api/v1/organizations/1/employees/{emp2}/compensations"),
        &owner_token,
        Some(json!({
            "pay_type": "hourly",
            "rate_minor": 5_000,
            "currency": "USD",
            "effective_from": "2026-01-01",
            "schedule_id": sched_id
        })),
    )
    .await;
    assert_eq!(assign_arch_s, StatusCode::CONFLICT);

    // 2. ONE_TIME settlement + Adjustment Run + Parent Reversal Guard
    let (s, run1) = ts_call(
        &app,
        "POST",
        "/api/v1/organizations/1/payroll-runs",
        &owner_token,
        Some(json!({
            "title": "Jan 2026",
            "period_start": "2026-01-01",
            "period_end": "2026-01-31",
            "pay_date": "2026-01-31",
            "employee_ids": [emp1]
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    let run1_id = run1["id"].as_i64().unwrap();
    let (s, calc1) = ts_call(
        &app,
        "POST",
        &format!("/api/v1/organizations/1/payroll-runs/{run1_id}/calculate"),
        &owner_token,
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(calc1["total_gross_minor"], 120_000);
    assert_eq!(
        ts_call(
            &app,
            "POST",
            &format!("/api/v1/organizations/1/payroll-runs/{run1_id}/approve"),
            &owner_token,
            None,
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        ts_call(
            &app,
            "POST",
            &format!("/api/v1/organizations/1/payroll-runs/{run1_id}/pay"),
            &owner_token,
            Some(json!({"payment_reference": "PAY-JAN"})),
        )
        .await
        .0,
        StatusCode::OK
    );

    // Run 2 in Feb excludes settled ONE_TIME bonus
    let (s, run2) = ts_call(
        &app,
        "POST",
        "/api/v1/organizations/1/payroll-runs",
        &owner_token,
        Some(json!({
            "title": "Feb 2026",
            "period_start": "2026-02-01",
            "period_end": "2026-02-28",
            "pay_date": "2026-02-28",
            "employee_ids": [emp1]
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    let run2_id = run2["id"].as_i64().unwrap();
    let (s, calc2) = ts_call(
        &app,
        "POST",
        &format!("/api/v1/organizations/1/payroll-runs/{run2_id}/calculate"),
        &owner_token,
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(calc2["total_gross_minor"], 100_000);

    // Adjustment run requires non-empty adjustment_reason
    let (bad_adj, _) = ts_call(
        &app,
        "POST",
        "/api/v1/organizations/1/payroll-runs",
        &owner_token,
        Some(json!({
            "title": "Adj Missing Reason",
            "period_start": "2026-01-01",
            "period_end": "2026-01-31",
            "pay_date": "2026-02-05",
            "run_type": "ADJUSTMENT",
            "parent_run_id": run1_id,
            "adjustment_reason": ""
        })),
    )
    .await;
    assert_eq!(bad_adj, StatusCode::BAD_REQUEST);

    let (s, adj_run) = ts_call(
        &app,
        "POST",
        "/api/v1/organizations/1/payroll-runs",
        &owner_token,
        Some(json!({
            "title": "Jan 2026 OT Adj",
            "period_start": "2026-01-01",
            "period_end": "2026-01-31",
            "pay_date": "2026-02-05",
            "run_type": "ADJUSTMENT",
            "parent_run_id": run1_id,
            "adjustment_reason": "Missed Saturday overtime",
            "meta_json": {
                "adjustment_items": [{
                    "employee_id": emp1,
                    "adjustment_key": "jan-ot-1",
                    "item_type": "MISSED_OVERTIME",
                    "name": "Missed OT",
                    "amount_minor": 15_000
                }]
            }
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    let adj_id = adj_run["id"].as_i64().unwrap();
    let (s, adj_calc) = ts_call(
        &app,
        "POST",
        &format!("/api/v1/organizations/1/payroll-runs/{adj_id}/calculate"),
        &owner_token,
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(adj_calc["total_net_minor"], 15_000);
    assert_eq!(
        ts_call(
            &app,
            "POST",
            &format!("/api/v1/organizations/1/payroll-runs/{adj_id}/approve"),
            &owner_token,
            None,
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        ts_call(
            &app,
            "POST",
            &format!("/api/v1/organizations/1/payroll-runs/{adj_id}/pay"),
            &owner_token,
            Some(json!({"payment_reference": "ADJ-1"})),
        )
        .await
        .0,
        StatusCode::OK
    );

    // Parent run cannot be reversed while child adjustment run is active/paid
    let (parent_rev_s, _) = ts_call(
        &app,
        "POST",
        &format!("/api/v1/organizations/1/payroll-runs/{run1_id}/reverse-payment"),
        &owner_token,
        Some(json!({"no_payment_sent": true, "reason": "Try parent reverse"})),
    )
    .await;
    assert_eq!(parent_rev_s, StatusCode::CONFLICT);

    // Duplicate adjustment_key against same parent_run_id is rejected
    let (s, dup_adj) = ts_call(
        &app,
        "POST",
        "/api/v1/organizations/1/payroll-runs",
        &owner_token,
        Some(json!({
            "title": "Dup Adj",
            "period_start": "2026-01-01",
            "period_end": "2026-01-31",
            "pay_date": "2026-02-06",
            "run_type": "ADJUSTMENT",
            "parent_run_id": run1_id,
            "adjustment_reason": "Duplicate test",
            "meta_json": {
                "adjustment_items": [{
                    "employee_id": emp1,
                    "adjustment_key": "jan-ot-1",
                    "item_type": "MISSED_OVERTIME",
                    "name": "Missed OT",
                    "amount_minor": 15_000
                }]
            }
        })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    let dup_adj_id = dup_adj["id"].as_i64().unwrap();
    let (dup_calc_s, _) = ts_call(
        &app,
        "POST",
        &format!("/api/v1/organizations/1/payroll-runs/{dup_adj_id}/calculate"),
        &owner_token,
        None,
    )
    .await;
    assert_eq!(dup_calc_s, StatusCode::CONFLICT);

    // 3. Safe Bulk Approve Timesheets: member forbidden, deduplicates, skips DRAFT
    let draft_ts = rust_api::db::timesheets::save_timesheet(
        &conn,
        1,
        1,
        &json!({ "employee_id": emp1, "work_date": "2026-03-02", "total_hours": 8.0 }),
        None,
        true,
    )
    .await
    .unwrap();
    let sub_ts = rust_api::db::timesheets::save_timesheet(
        &conn,
        1,
        1,
        &json!({ "employee_id": emp1, "work_date": "2026-03-03", "total_hours": 8.0 }),
        None,
        true,
    )
    .await
    .unwrap();
    let draft_id = draft_ts["id"].as_i64().unwrap();
    let sub_id = sub_ts["id"].as_i64().unwrap();
    rust_api::db::timesheets::submit_timesheets(&conn, 1, 1, &[sub_id])
        .await
        .unwrap();

    let (mem_bulk_s, _) = ts_call(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets/bulk-approve",
        &member_token,
        Some(json!({ "timesheet_ids": [sub_id], "status": "APPROVED" })),
    )
    .await;
    assert_eq!(mem_bulk_s, StatusCode::FORBIDDEN);

    let (bulk_s, bulk_res) = ts_call(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets/bulk-approve",
        &owner_token,
        Some(json!({ "timesheet_ids": [sub_id, sub_id, draft_id], "status": "APPROVED" })),
    )
    .await;
    assert_eq!(bulk_s, StatusCode::OK);
    assert_eq!(bulk_res["approved_count"], 1);
    assert_eq!(bulk_res["skipped"].as_array().unwrap().len(), 1);
}
