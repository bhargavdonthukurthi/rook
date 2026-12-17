use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use jsonwebtoken::{EncodingKey, Header, encode};
use libsql::Builder;
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

use rust_api::auth::Claims;
use rust_api::config::Config;
use rust_api::migrations::{migrate, migrate_down_80};
use rust_api::routes::create_router;
use rust_api::state::AppState;
use rust_api::storage::ObjectStorage;

fn create_access_token(user_id: &str, secret: &str) -> String {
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

async fn read_json(resp: axum::response::Response) -> (StatusCode, Value) {
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, body)
}

async fn api_json(
    app: &axum::Router,
    method: &str,
    uri: &str,
    token: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let builder = Request::builder()
        .method(method)
        .uri(uri)
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json");
    let req = match body {
        Some(v) => builder.body(Body::from(v.to_string())).unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    };
    read_json(app.clone().oneshot(req).await.unwrap()).await
}

async fn setup_phase4_app() -> (AppState, String, String, String) {
    let db_path = std::env::temp_dir().join(format!("test_phase4_{}.db", uuid::Uuid::new_v4()));
    let db = Builder::new_local(db_path.to_str().unwrap())
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();
    migrate(&conn).await.unwrap();

    let secret = "test_jwt_secret_at_least_32_bytes_long".to_string();
    let config = Config {
        database_url: "libsql://default.turso.io".to_string(),
        database_token: "test_token".to_string(),
        local_db_path: None,
        port: 8081,
        rust_log: "info".to_string(),
        jwt_secret: secret.clone(),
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

    for (uid, uname, email, role) in [
        (1i64, "owner", "owner@test.com", "owner"),
        (2i64, "member", "member@test.com", "member"),
        (3i64, "viewer", "viewer@test.com", "viewer"),
    ] {
        conn.execute(
            "INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin)
             VALUES (?, ?, ?, ?, 'hash', 0)",
            [
                libsql::Value::Integer(uid),
                libsql::Value::Text(uname.to_string()),
                libsql::Value::Text(email.to_string()),
                libsql::Value::Text(uname.to_string()),
            ],
        )
        .await
        .unwrap();
        if uid == 1 {
            conn.execute(
                "INSERT INTO orgs (id, slug, name, currency, status, meta_json, created_by_user_id)
                 VALUES (1, 'uae-sub', 'UAE Subcontractor LLC', 'AED', 'active', '{\"features\":{\"milestone_billing\":true},\"work_week_schedule\":\"mon_fri\",\"standard_hours_per_day\":8,\"standard_hours_per_week\":40,\"overtime_multiplier\":1.5}', 1)",
                (),
            )
            .await
            .unwrap();
        }
        conn.execute(
            "INSERT INTO org_members (org_id, user_id, role) VALUES (1, ?, ?)",
            [
                libsql::Value::Integer(uid),
                libsql::Value::Text(role.to_string()),
            ],
        )
        .await
        .unwrap();
    }

    for module in [
        "projects",
        "invoices",
        "clients",
        "quotes",
        "payments",
        "payment_applications",
        "employees",
        "timesheets",
        "payroll",
    ] {
        conn.execute(
            "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (1, ?, 1)",
            [libsql::Value::Text(module.to_string())],
        )
        .await
        .unwrap();
    }

    conn.execute(
        "INSERT INTO clients (id, org_id, name, email) VALUES (10, 1, 'Main Contractor LLC', 'mc@example.com')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO employees (id, org_id, employee_code, name, email, department, role, worker_type, joining_date, status)
         VALUES (1, 1, 'EMP-001', 'Tariq Mason', 'tariq@test.com', 'Operations', 'Mason', 'employee', '2026-01-01', 'Active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO employee_compensation (id, org_id, employee_id, effective_from, pay_type, rate_minor, currency, overtime_rate_minor, overtime_multiplier)
         VALUES (1, 1, 1, '2026-01-01', 'hourly', 5000, 'AED', 7500, 1.50)",
        (),
    )
    .await
    .unwrap();

    (
        state,
        create_access_token("1", &secret),
        create_access_token("2", &secret),
        create_access_token("3", &secret),
    )
}

#[tokio::test]
async fn test_migration_80_idempotent_and_reversible() {
    let (state, _owner_tok, _member_tok, _viewer_tok) = setup_phase4_app().await;
    let conn = state.conn().unwrap();

    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, currency, contract_value, contract_value_minor, status, start_date)
         VALUES (100, 1, 10, 'Mig79 Project', 'AED', 0.0, 0, 'Active', '2026-04-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO project_expenses (id, project_id, type, description, amount, amount_minor, date_logged, source_timesheet_id, source_payroll_run_id)
         VALUES (50, 100, 'Labor', 'Manual gang allowance', 3000.0, 300000, '2026-04-10', NULL, NULL)",
        (),
    )
    .await
    .unwrap();

    // Idempotent re-run succeeds without altering data
    migrate(&conn).await.unwrap();

    let pe_cols = rust_api::db::table_columns(&conn, "project_expenses")
        .await
        .unwrap();
    assert!(pe_cols.contains("source_timesheet_id"));
    assert!(pe_cols.contains("source_payroll_run_id"));

    let ex_cols = rust_api::db::table_columns(&conn, "expenses")
        .await
        .unwrap();
    assert!(ex_cols.contains("source_timesheet_id"));
    assert!(ex_cols.contains("source_payroll_run_id"));

    // Verify existing row preserved and rollback drops columns/indexes cleanly
    migrate_down_80(&conn).await.unwrap();
    let pe_cols_after_down = rust_api::db::table_columns(&conn, "project_expenses")
        .await
        .unwrap();
    assert!(!pe_cols_after_down.contains("source_timesheet_id"));
    assert!(!pe_cols_after_down.contains("source_payroll_run_id"));

    let mut rows = conn
        .query(
            "SELECT amount_minor FROM project_expenses WHERE id = 50",
            (),
        )
        .await
        .unwrap();
    let row = rows.next().await.unwrap().unwrap();
    assert_eq!(row.get::<i64>(0).unwrap(), 300_000);

    // Re-apply cleanly
    migrate(&conn).await.unwrap();
    let pe_cols_reapplied = rust_api::db::table_columns(&conn, "project_expenses")
        .await
        .unwrap();
    assert!(pe_cols_reapplied.contains("source_timesheet_id"));
}

#[tokio::test]
async fn test_single_count_labour_expenses_unlinked_vs_linked_and_migration75_dedup() {
    let (state, owner_tok, _member_tok, _viewer_tok) = setup_phase4_app().await;
    let conn = state.conn().unwrap();
    let app = create_router(state.clone());

    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, currency, contract_value, contract_value_minor, status, start_date)
         VALUES (201, 1, 10, 'Subcontract Labour Job', 'AED', 0.0, 0, 'Active', '2026-04-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO contracts (id, org_id, project_id, client_id, contract_number, title, contract_type, billing_model, original_value_minor, revised_value_minor, currency, status, start_date)
         VALUES (301, 1, 201, 10, 'CON-201', 'Rate Only Labour', 'CLIENT', 'HOURLY', 0, 0, 'AED', 'ACTIVE', '2026-04-01')",
        (),
    )
    .await
    .unwrap();

    // AED 10,000 timesheet cost (1,000,000 minor)
    conn.execute(
        "INSERT INTO timesheets (id, org_id, employee_id, project_id, work_date, regular_hours, regular_hours_milli, overtime_hours, overtime_hours_milli, status, cost_amount_minor, billable_amount_minor)
         VALUES (1001, 1, 1, 201, '2026-04-05', 200.0, 200000, 0.0, 0, 'APPROVED', 1000000, 1500000)",
        (),
    )
    .await
    .unwrap();

    // Unlinked manual Labour expense: AED 3,000 (300,000 minor)
    let (status, res) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/projects/201/expenses",
        &owner_tok,
        Some(json!({
            "type": "Labor",
            "description": "Manual gang casual labour",
            "amount": 3000.0,
            "date_logged": "2026-04-06"
        })),
    )
    .await;
    assert!(status.is_success(), "expense create: {} {}", status, res);

    // Linked Labour expense via source_timesheet_id: AED 2,000 (200,000 minor) -> excluded from total
    let (status, res) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/projects/201/expenses",
        &owner_tok,
        Some(json!({
            "type": "Labor",
            "description": "Synced timesheet cost entry",
            "amount": 2000.0,
            "date_logged": "2026-04-06",
            "source_timesheet_id": 1001
        })),
    )
    .await;
    assert!(
        status.is_success(),
        "linked expense create: {} {}",
        status,
        res
    );

    // Linked Labour expense via legacy meta_json (payroll_run_id) in migrated `expenses`: AED 1,500 -> excluded
    // Also simulate a Migration-75 duplicate in `expenses` with `legacy_project_expense_id` pointing to project_expenses id -> must not double count!
    let mut pe_row = conn
        .query("SELECT id FROM project_expenses WHERE project_id = 201 AND description = 'Manual gang casual labour'", ())
        .await
        .unwrap();
    let pe_id = pe_row.next().await.unwrap().unwrap().get::<i64>(0).unwrap();

    conn.execute(
        "INSERT INTO expenses (org_id, source, category, amount_minor, currency, expense_date, project_id, note, meta_json)
         VALUES (1, 'project', 'Labor', 300000, 'AED', '2026-04-06', 201, 'Migrated duplicate', json_object('legacy_project_expense_id', ?)),
                (1, 'project', 'Labor', 150000, 'AED', '2026-04-07', 201, 'Legacy payroll meta link', '{\"payroll_run_id\": 88}')",
        [pe_id],
    )
    .await
    .unwrap();

    let (status, prof) = api_json(
        &app,
        "GET",
        "/api/v1/organizations/1/projects/201/profitability",
        &owner_tok,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "profitability: {}", prof);

    // Total cost = 10,000 (timesheets) + 3,000 (unlinked Labour) = 13,000 AED = 1,300,000 minor
    assert_eq!(prof["cost_minor"].as_i64(), Some(1_300_000));
    assert_eq!(
        prof["cost_breakdown"]["timesheet_or_payroll_labor_minor"].as_i64(),
        Some(1_000_000)
    );
    assert_eq!(
        prof["cost_breakdown"]["unlinked_labor_expense_minor"].as_i64(),
        Some(300_000)
    );
    assert_eq!(
        prof["cost_breakdown"]["linked_labor_expense_minor"].as_i64(),
        Some(350_000) // 200,000 + 150,000
    );
    assert_eq!(prof["linked_expenses_count"].as_i64(), Some(2));
    assert_eq!(prof["expenses_count"].as_i64(), Some(1));
}

#[tokio::test]
async fn test_payroll_wage_only_attribution_and_edit_lock_safeguards() {
    let (state, owner_tok, member_tok, _viewer_tok) = setup_phase4_app().await;
    let conn = state.conn().unwrap();
    let app = create_router(state.clone());

    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, currency, contract_value, contract_value_minor, status, start_date)
         VALUES (202, 1, 10, 'Payroll Safeguard Job', 'AED', 0.0, 0, 'Active', '2026-04-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO contracts (id, org_id, project_id, client_id, contract_number, title, contract_type, billing_model, original_value_minor, revised_value_minor, currency, status, start_date)
         VALUES (302, 1, 202, 10, 'CON-202', 'Rate Contract', 'CLIENT', 'HOURLY', 0, 0, 'AED', 'ACTIVE', '2026-04-01')",
        (),
    )
    .await
    .unwrap();
    // Housing allowance component on compensation_id = 1
    conn.execute(
        "INSERT INTO compensation_components (org_id, compensation_id, component_type, name, amount_minor, frequency)
         VALUES (1, 1, 'earning', 'Housing Allowance', 50000, 'RECURRING')",
        (),
    )
    .await
    .unwrap();

    // Create DRAFT timesheet as member (8 reg * 50 AED/hr + 2 OT * 75 AED/hr = 550 AED = 55,000 minor)
    let (st, ts_created) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets",
        &member_tok,
        Some(json!({
            "employee_id": 1,
            "project_id": 202,
            "contract_id": 302,
            "work_date": "2026-04-08",
            "total_hours": 10.0,
            "regular_hours": 8.0,
            "overtime_hours": 2.0,
            "is_billable": true
        })),
    )
    .await;
    assert!(st.is_success(), "ts create: {} {}", st, ts_created);
    assert_eq!(ts_created["status"].as_str(), Some("DRAFT"));
    let ts_id = ts_created["id"].as_i64().unwrap();

    let (st, sub1) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets/status",
        &member_tok,
        Some(json!({ "status": "SUBMITTED", "timesheet_ids": [ts_id] })),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "submit ts: {}", sub1);
    assert_eq!(sub1["updated"].as_i64(), Some(1), "sub1={}", sub1);

    let (st, st_body) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets/status",
        &owner_tok,
        Some(json!({ "status": "APPROVED", "timesheet_ids": [ts_id] })),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "approve ts: {}", st_body);
    assert_eq!(
        st_body["updated"].as_i64(),
        Some(1),
        "st_body={} ts_created={}",
        st_body,
        ts_created
    );

    // Create & calculate payroll run (CALCULATED state)
    let (st, run1) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/payroll-runs",
        &owner_tok,
        Some(json!({
            "title": "April Run 1",
            "period_start": "2026-04-01",
            "period_end": "2026-04-30"
        })),
    )
    .await;
    assert!(st.is_success(), "create run1: {} {}", st, run1);
    let run1_id = run1["id"].as_i64().unwrap();

    let (st, calc1) = api_json(
        &app,
        "POST",
        &format!("/api/v1/organizations/1/payroll-runs/{}/calculate", run1_id),
        &owner_tok,
        Some(json!({})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "calc run1: {}", calc1);
    assert!(
        calc1["meta_json"]["timesheet_fingerprints"]
            .get(ts_id.to_string())
            .is_some(),
        "run1 must fingerprint included timesheet: {}",
        calc1
    );

    // Now edit the APPROVED timesheet -> resets it to DRAFT with approval_reset_at
    let (st, updated_ts) = api_json(
        &app,
        "PUT",
        &format!("/api/v1/organizations/1/timesheets/{}", ts_id),
        &owner_tok,
        Some(json!({
            "employee_id": 1,
            "project_id": 202,
            "contract_id": 302,
            "work_date": "2026-04-08",
            "total_hours": 4.0,
            "regular_hours": 4.0,
            "overtime_hours": 0.0,
            "is_billable": true
        })),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "ts edit: {}", updated_ts);
    assert_eq!(updated_ts["status"].as_str(), Some("DRAFT"));

    // Attempting to approve stale payroll run must fail with 409 Conflict!
    let (st, conflict_body) = api_json(
        &app,
        "POST",
        &format!("/api/v1/organizations/1/payroll-runs/{}/approve", run1_id),
        &owner_tok,
        None,
    )
    .await;
    assert_eq!(
        st,
        StatusCode::CONFLICT,
        "stale payroll approve: {}",
        conflict_body
    );

    // override_entry_ids on approval-reset DRAFT entry must be rejected during calculate
    let (st, override_err) = api_json(
        &app,
        "POST",
        &format!("/api/v1/organizations/1/payroll-runs/{}/calculate", run1_id),
        &owner_tok,
        Some(json!({ "override_entry_ids": [ts_id] })),
    )
    .await;
    assert_eq!(
        st,
        StatusCode::CONFLICT,
        "override rejected: {}",
        override_err
    );

    // Re-submit & re-approve updated timesheet (4h * 50 AED = 200 AED = 20,000 minor) and run a new payroll run
    let (st, _) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets/status",
        &owner_tok,
        Some(json!({ "status": "SUBMITTED", "timesheet_ids": [ts_id] })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let (st, app_ts2) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets/status",
        &owner_tok,
        Some(json!({ "status": "APPROVED", "timesheet_ids": [ts_id] })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(app_ts2["updated"].as_i64(), Some(1));

    let (st, run2) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/payroll-runs",
        &owner_tok,
        Some(json!({
            "title": "April Run 2",
            "period_start": "2026-04-01",
            "period_end": "2026-04-30"
        })),
    )
    .await;
    assert!(st.is_success(), "run2: {}", run2);
    let run2_id = run2["id"].as_i64().unwrap();

    let (st, calc2) = api_json(
        &app,
        "POST",
        &format!("/api/v1/organizations/1/payroll-runs/{}/calculate", run2_id),
        &owner_tok,
        Some(json!({})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "calc2: {}", calc2);

    let (st, app2) = api_json(
        &app,
        "POST",
        &format!("/api/v1/organizations/1/payroll-runs/{}/approve", run2_id),
        &owner_tok,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "approve2: {}", app2);

    // Archiving a payroll-locked timesheet must be blocked
    let (st, arch_err) = api_json(
        &app,
        "POST",
        &format!("/api/v1/organizations/1/timesheets/{}/archive", ts_id),
        &owner_tok,
        None,
    )
    .await;
    assert_eq!(
        st,
        StatusCode::FORBIDDEN,
        "archive payroll-locked: {}",
        arch_err
    );

    // Profitability must count ONLY direct wages for those hours (20,000 minor = AED 200),
    // NOT the 50,000 minor housing allowance!
    let (st, prof) = api_json(
        &app,
        "GET",
        "/api/v1/organizations/1/projects/202/profitability",
        &owner_tok,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        prof["cost_minor"].as_i64(),
        Some(20_000),
        "calc2={} app2={} prof={}",
        calc2,
        app2,
        prof
    );
    assert_eq!(
        prof["cost_breakdown"]["payroll_labor_minor"].as_i64(),
        Some(20_000)
    );
}

#[tokio::test]
async fn test_ex_vat_revenue_credit_notes_retention_and_pricing_mode_forecasts() {
    let (state, owner_tok, _member_tok, _viewer_tok) = setup_phase4_app().await;
    let conn = state.conn().unwrap();
    let app = create_router(state.clone());

    // Project 203: LUMP_SUM without budget -> forecast Unavailable
    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, currency, contract_value, contract_value_minor, status, start_date)
         VALUES (203, 1, 10, 'Lump Sum Towers', 'AED', 50000.0, 5000000, 'Active', '2026-04-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO contracts (id, org_id, project_id, client_id, contract_number, title, contract_type, billing_model, original_value_minor, revised_value_minor, currency, status, start_date)
         VALUES (303, 1, 203, 10, 'CON-203', 'Lump Sum Contract', 'CLIENT', 'LUMP_SUM', 5000000, 5000000, 'AED', 'ACTIVE', '2026-04-01')",
        (),
    )
    .await
    .unwrap();

    // Issued invoice: ex-VAT 10,000 AED (1,000,000 minor), VAT 500 (50,000 minor), total 10,500 (1,050,000 minor), retention held 1,000 (100,000 minor)
    // Balance due 9,500 (950,000), plus approved credit note -1,000 ex-VAT (-1,050 total), plus retention release invoice (excluded from revenue)
    conn.execute(
        "INSERT INTO documents (id, org_id, client_id, project_id, contract_id, kind, reference, status, issue_date, currency, subtotal_minor, tax_amount_minor, total, total_minor, balance_due, balance_due_minor, retention_amount_minor, retention_status, meta_json)
         VALUES (7001, 1, 10, 203, 303, 'invoice', 'INV-7001', 'sent', '2026-04-10', 'AED', 1000000, 50000, 10500.0, 1050000, 9500.0, 950000, 100000, 'held', '{}'),
                (7002, 1, 10, 203, 303, 'credit_note', 'CN-7002', 'approved', '2026-04-12', 'AED', 100000, 5000, 1050.0, 105000, 0.0, 0, 0, 'held', '{}'),
                (7003, 1, 10, 203, 303, 'invoice', 'INV-7003', 'sent', '2026-04-15', 'AED', 100000, 0, 1000.0, 100000, 1000.0, 100000, 0, 'released', '{\"is_retention_release\":1}')",
        (),
    )
    .await
    .unwrap();

    let (st, prof) = api_json(
        &app,
        "GET",
        "/api/v1/organizations/1/projects/203/profitability",
        &owner_tok,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "lump sum prof: {}", prof);
    assert_eq!(prof["pricing_mode"].as_str(), Some("LUMP_SUM"));
    // Revenue = 1,000,000 (INV-7001 ex-VAT) - 100,000 (CN-7002 ex-VAT), INV-7003 retention release excluded!
    assert_eq!(prof["revenue_minor"].as_i64(), Some(900_000));
    assert_eq!(prof["gross_invoiced_minor"].as_i64(), Some(1_000_000));
    assert_eq!(prof["credit_notes_minor"].as_i64(), Some(100_000));
    assert_eq!(prof["retention_held_minor"].as_i64(), Some(100_000));
    // LUMP_SUM without budget -> forecast unavailable
    assert_eq!(prof["has_budget"].as_bool(), Some(false));
    assert_eq!(prof["forecast_available"].as_bool(), Some(false));
    assert!(prof["forecast_profit_minor"].is_null());

    // Now add a project budget of AED 35,000 (3,500,000 minor) on Project 203
    conn.execute(
        "INSERT INTO project_budgets (org_id, project_id, currency, original_cost_minor, revised_cost_minor)
         VALUES (1, 203, 'AED', 3500000, 3500000)",
        (),
    )
    .await
    .unwrap();

    let (st, prof_budgeted) = api_json(
        &app,
        "GET",
        "/api/v1/organizations/1/projects/203/profitability",
        &owner_tok,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(prof_budgeted["has_budget"].as_bool(), Some(true));
    assert_eq!(prof_budgeted["forecast_available"].as_bool(), Some(true));
    // Forecast = 5,000,000 contract - 3,500,000 budget = 1,500,000 (AED 15,000)
    assert_eq!(
        prof_budgeted["forecast_profit_minor"].as_i64(),
        Some(1_500_000)
    );

    // MIXED project (1 HOURLY + 1 LUMP_SUM without budget) -> forecast unavailable!
    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, currency, contract_value, contract_value_minor, status, start_date)
         VALUES (204, 1, 10, 'Mixed Contract Job', 'AED', 20000.0, 2000000, 'Active', '2026-04-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO contracts (id, org_id, project_id, client_id, contract_number, title, contract_type, billing_model, original_value_minor, revised_value_minor, currency, status, start_date)
         VALUES (304, 1, 204, 10, 'CON-204A', 'Rate Part', 'CLIENT', 'HOURLY', 0, 0, 'AED', 'ACTIVE', '2026-04-01'),
                (305, 1, 204, 10, 'CON-204B', 'Fixed Mobilization', 'CLIENT', 'LUMP_SUM', 2000000, 2000000, 'AED', 'ACTIVE', '2026-04-01')",
        (),
    )
    .await
    .unwrap();

    let (st, mixed_no_budget) = api_json(
        &app,
        "GET",
        "/api/v1/organizations/1/projects/204/profitability",
        &owner_tok,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "mixed: {}", mixed_no_budget);
    assert_eq!(mixed_no_budget["pricing_mode"].as_str(), Some("MIXED"));
    assert_eq!(mixed_no_budget["has_budget"].as_bool(), Some(false));
    assert_eq!(mixed_no_budget["forecast_available"].as_bool(), Some(false));
    assert!(mixed_no_budget["forecast_profit_minor"].is_null());

    // RATE_ONLY project -> margin to date, forecast_available == false
    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, currency, contract_value, contract_value_minor, status, start_date)
         VALUES (207, 1, 10, 'Rate Only Maintenance', 'AED', 0.0, 0, 'Active', '2026-04-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO contracts (id, org_id, project_id, client_id, contract_number, title, contract_type, billing_model, original_value_minor, revised_value_minor, currency, status, start_date)
         VALUES (307, 1, 207, 10, 'CON-207', 'Hourly Crew', 'CLIENT', 'HOURLY', 0, 0, 'AED', 'ACTIVE', '2026-04-01')",
        (),
    )
    .await
    .unwrap();
    let (st, rate_only_prof) = api_json(
        &app,
        "GET",
        "/api/v1/organizations/1/projects/207/profitability",
        &owner_tok,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(rate_only_prof["pricing_mode"].as_str(), Some("RATE_ONLY"));
    assert_eq!(rate_only_prof["forecast_available"].as_bool(), Some(false));
    assert!(rate_only_prof["forecast_profit_minor"].is_null());
}

#[tokio::test]
async fn test_cost_visibility_redaction_for_viewer() {
    let (state, _owner_tok, _member_tok, viewer_tok) = setup_phase4_app().await;
    let conn = state.conn().unwrap();
    let app = create_router(state.clone());

    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, currency, contract_value, contract_value_minor, status, start_date)
         VALUES (205, 1, 10, 'Viewer Redaction Job', 'AED', 10000.0, 1000000, 'Active', '2026-04-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO project_expenses (project_id, type, description, amount, amount_minor, date_logged)
         VALUES (205, 'Labor', 'Secret wage cost', 4000.0, 400000, '2026-04-05')",
        (),
    )
    .await
    .unwrap();

    let (st, viewer_prof) = api_json(
        &app,
        "GET",
        "/api/v1/organizations/1/projects/205/profitability",
        &viewer_tok,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "viewer prof: {}", viewer_prof);
    assert_eq!(viewer_prof["cost_visible"].as_bool(), Some(false));
    assert!(viewer_prof["cost_minor"].is_null());
    assert!(viewer_prof["profit_minor"].is_null());
    assert!(viewer_prof["forecast_profit_minor"].is_null());
    assert!(viewer_prof["gross_margin_percent"].is_null());
    assert!(viewer_prof.get("cost_breakdown").is_none());

    let (st, portfolio) = api_json(
        &app,
        "GET",
        "/api/v1/organizations/1/projects/profitability-summary",
        &viewer_tok,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK, "viewer portfolio: {}", portfolio);
    assert_eq!(portfolio["cost_visible"].as_bool(), Some(false));
    assert!(portfolio["portfolio_cost_minor"].is_null());
    assert!(portfolio["portfolio_profit_minor"].is_null());
    assert!(portfolio["portfolio_margin_percent"].is_null());
}

#[tokio::test]
async fn test_project_next_step_lifecycle_states() {
    let (state, owner_tok, _member_tok, _viewer_tok) = setup_phase4_app().await;
    let conn = state.conn().unwrap();
    let app = create_router(state.clone());

    // 1. Pending contract
    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, currency, contract_value, contract_value_minor, status, start_date)
         VALUES (206, 1, 10, 'Lifecycle Project', 'AED', 0.0, 0, 'Pending contract', '2026-04-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO contracts (id, org_id, project_id, client_id, contract_number, title, contract_type, billing_model, original_value_minor, revised_value_minor, currency, status, start_date)
         VALUES (306, 1, 206, 10, 'CON-206', 'Draft Contract', 'CLIENT', 'HOURLY', 0, 0, 'AED', 'DRAFT', '2026-04-01')",
        (),
    )
    .await
    .unwrap();

    let (st, p1) = api_json(
        &app,
        "GET",
        "/api/v1/organizations/1/projects/206",
        &owner_tok,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(p1["next_step"]["key"].as_str(), Some("pending_contract"));
    assert_eq!(p1["next_step"]["action_kind"].as_str(), Some("authorize"));

    // 2. Active, no crew assigned
    conn.execute("UPDATE projects SET status = 'Active' WHERE id = 206", ())
        .await
        .unwrap();
    conn.execute("UPDATE contracts SET status = 'ACTIVE' WHERE id = 306", ())
        .await
        .unwrap();

    let (st, p2) = api_json(
        &app,
        "GET",
        "/api/v1/organizations/1/projects/206",
        &owner_tok,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(p2["next_step"]["key"].as_str(), Some("no_crew"));
    assert_eq!(p2["next_step"]["target_tab"].as_str(), Some("crew"));

    // 3. Crew assigned + unsigned APPROVED timesheet
    conn.execute(
        "INSERT INTO project_assignments (org_id, project_id, employee_id, start_date, status)
         VALUES (1, 206, 1, '2026-04-01', 'ACTIVE')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO timesheets (id, org_id, employee_id, project_id, work_date, regular_hours, regular_hours_milli, status, billable_amount_minor)
         VALUES (1006, 1, 1, 206, '2026-04-02', 8.0, 8000, 'APPROVED', 80000)",
        (),
    )
    .await
    .unwrap();

    let (st, p3) = api_json(
        &app,
        "GET",
        "/api/v1/organizations/1/projects/206",
        &owner_tok,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(p3["next_step"]["key"].as_str(), Some("unsigned_work"));

    // 4. Client signed, unbilled
    conn.execute(
        "UPDATE timesheets SET status = 'CLIENT_SIGNED' WHERE id = 1006",
        (),
    )
    .await
    .unwrap();
    let (st, p4) = api_json(
        &app,
        "GET",
        "/api/v1/organizations/1/projects/206",
        &owner_tok,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(p4["next_step"]["key"].as_str(), Some("unbilled_work"));

    // 5. Billed with unpaid balance
    conn.execute(
        "UPDATE timesheets SET status = 'LOCKED', invoice_id = 7006 WHERE id = 1006",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO documents (id, org_id, client_id, project_id, contract_id, kind, reference, status, issue_date, currency, subtotal_minor, tax_amount_minor, total, total_minor, balance_due, balance_due_minor, retention_amount_minor, retention_status)
         VALUES (7006, 1, 10, 206, 306, 'invoice', 'INV-7006', 'sent', '2026-04-10', 'AED', 100000, 5000, 1050.0, 105000, 1050.0, 105000, 10000, 'held')",
        (),
    )
    .await
    .unwrap();
    let (st, p5) = api_json(
        &app,
        "GET",
        "/api/v1/organizations/1/projects/206",
        &owner_tok,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(p5["next_step"]["key"].as_str(), Some("unpaid_balance"));
    assert_eq!(p5["next_step"]["amount_minor"].as_i64(), Some(95_000));

    // 6. Paid, retention held
    conn.execute(
        "UPDATE documents SET status = 'paid_retention', balance_due = 0.0, balance_due_minor = 0 WHERE id = 7006",
        (),
    )
    .await
    .unwrap();
    let (st, p6) = api_json(
        &app,
        "GET",
        "/api/v1/organizations/1/projects/206",
        &owner_tok,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(p6["next_step"]["key"].as_str(), Some("retention_held"));
    assert_eq!(p6["next_step"]["amount_minor"].as_i64(), Some(10_000));
}

#[tokio::test]
async fn test_edit_timesheet_after_payroll_calculation_returns_409() {
    let (state, owner_tok, member_tok, _viewer_tok) = setup_phase4_app().await;
    let conn = state.conn().unwrap();
    let app = create_router(state.clone());

    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, currency, contract_value, contract_value_minor, status, start_date)
         VALUES (208, 1, 10, 'Edit After Calc Job', 'AED', 0.0, 0, 'Active', '2026-04-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO contracts (id, org_id, project_id, client_id, contract_number, title, contract_type, billing_model, original_value_minor, revised_value_minor, currency, status, start_date)
         VALUES (308, 1, 208, 10, 'CON-208', 'Hourly Labour', 'CLIENT', 'HOURLY', 0, 0, 'AED', 'ACTIVE', '2026-04-01')",
        (),
    )
    .await
    .unwrap();

    // 1. Create, submit, and approve a timesheet (8h regular)
    let (st, ts) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets",
        &member_tok,
        Some(json!({
            "employee_id": 1,
            "project_id": 208,
            "contract_id": 308,
            "work_date": "2026-04-09",
            "total_hours": 8.0,
            "regular_hours": 8.0,
            "overtime_hours": 0.0,
            "is_billable": true
        })),
    )
    .await;
    assert!(st.is_success(), "create ts: {} {}", st, ts);
    let ts_id = ts["id"].as_i64().unwrap();

    let (st, _) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets/status",
        &member_tok,
        Some(json!({ "status": "SUBMITTED", "timesheet_ids": [ts_id] })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    let (st, _) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets/status",
        &owner_tok,
        Some(json!({ "status": "APPROVED", "timesheet_ids": [ts_id] })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    // 2. Create and calculate payroll run covering 2026-04-09
    let (st, run) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/payroll-runs",
        &owner_tok,
        Some(json!({
            "title": "April Edit Guard Run",
            "period_start": "2026-04-01",
            "period_end": "2026-04-30"
        })),
    )
    .await;
    assert!(st.is_success(), "create run: {} {}", st, run);
    let run_id = run["id"].as_i64().unwrap();

    let (st, calc) = api_json(
        &app,
        "POST",
        &format!("/api/v1/organizations/1/payroll-runs/{}/calculate", run_id),
        &owner_tok,
        Some(json!({})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "calc run: {}", calc);

    // 3. Edit timesheet hours after calculation (resets to DRAFT & alters hours)
    let (st, edited) = api_json(
        &app,
        "PUT",
        &format!("/api/v1/organizations/1/timesheets/{}", ts_id),
        &owner_tok,
        Some(json!({
            "employee_id": 1,
            "project_id": 208,
            "contract_id": 308,
            "work_date": "2026-04-09",
            "total_hours": 10.0,
            "regular_hours": 8.0,
            "overtime_hours": 2.0,
            "is_billable": true
        })),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "edit ts: {}", edited);
    assert_eq!(edited["status"].as_str(), Some("DRAFT"));

    // 4. Attempting to approve the already-calculated payroll run MUST return 409 Conflict
    let (st, approve_err) = api_json(
        &app,
        "POST",
        &format!("/api/v1/organizations/1/payroll-runs/{}/approve", run_id),
        &owner_tok,
        None,
    )
    .await;
    assert_eq!(
        st,
        StatusCode::CONFLICT,
        "approving payroll run after timesheet edit must return 409: {}",
        approve_err
    );
}
