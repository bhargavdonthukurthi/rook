use axum::body::Body;
use axum::http::{Request, StatusCode};
use chrono::{Duration, Utc};
use http_body_util::BodyExt;
use jsonwebtoken::{EncodingKey, Header, encode};
use libsql::Builder;
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

use rust_api::auth::Claims;
use rust_api::config::Config;
use rust_api::migrations::{migrate, migrate_down_79};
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

async fn setup_phase3_app() -> (AppState, String, String, String) {
    let db_path = std::env::temp_dir().join(format!("test_phase3_{}.db", uuid::Uuid::new_v4()));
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

    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin)
         VALUES (99, 'other', 'other@test.com', 'Other', 'hash', 0)",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency, status, created_by_user_id)
         VALUES (2, 'other-org', 'Other Org', 'AED', 'active', 99)",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (2, 99, 'owner')",
        (),
    )
    .await
    .unwrap();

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
        "INSERT INTO employees (id, org_id, employee_code, name, email, department, role, status)
         VALUES (1, 1, 'EMP-001', 'Tariq Mason', 'tariq@test.com', 'Operations', 'Mason', 'Active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO employees (id, org_id, employee_code, name, email, department, role, status)
         VALUES (2, 1, 'EMP-002', 'Ravi Electrician', 'ravi@test.com', 'Operations', 'Electrician', 'Active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO employee_compensation (id, org_id, employee_id, effective_from, pay_type, rate_minor, currency, overtime_rate_minor, overtime_multiplier)
         VALUES (1, 1, 1, '2026-01-01', 'hourly_rate', 1500, 'AED', 1875, 1.25),
                (2, 1, 2, '2026-01-01', 'hourly_rate', 2000, 'AED', 3000, 1.50)",
        (),
    )
    .await
    .unwrap();

    (
        state,
        create_access_token("1", &secret),
        create_access_token("2", &secret),
        create_access_token("99", &secret),
    )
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

async fn seed_rate_project(
    conn: &libsql::Connection,
    project_id: i64,
    contract_id: i64,
    billing_model: &str,
    lpo_cap_minor: Option<i64>,
    bill_unworked_public_holidays: i64,
    bill_worked_holiday_premium: i64,
) {
    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, currency, contract_value, contract_value_minor, status, start_date)
         VALUES (?, 1, 10, ?, 'AED', 0.0, 0, 'Active', '2026-04-01')",
        [
            libsql::Value::Integer(project_id),
            libsql::Value::Text(format!("Labour Proj {}", project_id)),
        ],
    )
    .await
    .unwrap();

    let cap_val = lpo_cap_minor
        .map(libsql::Value::Integer)
        .unwrap_or(libsql::Value::Null);
    conn.execute(
        "INSERT INTO contracts (
            id, org_id, project_id, client_id, contract_number, title, contract_type,
            billing_model, original_value_minor, revised_value_minor, lpo_cap_minor,
            currency, retention_percent, retention_percent_milli, tax_percent_milli,
            bill_unworked_public_holidays, bill_worked_holiday_premium,
            status, start_date
         ) VALUES (?, 1, ?, 10, ?, ?, 'CLIENT', ?, 0, 0, ?, 'AED', 10.0, 10000, 5000, ?, ?, 'ACTIVE', '2026-04-01')",
        [
            libsql::Value::Integer(contract_id),
            libsql::Value::Integer(project_id),
            libsql::Value::Text(format!("CON-{}", contract_id)),
            libsql::Value::Text(format!("Labour Contract {}", contract_id)),
            libsql::Value::Text(billing_model.to_string()),
            cap_val,
            libsql::Value::Integer(bill_unworked_public_holidays),
            libsql::Value::Integer(bill_worked_holiday_premium),
        ],
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn test_migration_79_backfill_and_rollback_preserves_data() {
    let (state, _owner, _member, _other) = setup_phase3_app().await;
    let conn = state.conn().unwrap();

    // Seed an existing pre-signoff APPROVED timesheet & check rollback -> re-migrate preserves row and backfills safely
    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, currency, status, start_date)
         VALUES (300, 1, 10, 'Legacy Job', 'AED', 'Active', '2026-03-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO timesheets (id, org_id, employee_id, project_id, work_date, total_hours, regular_hours, overtime_hours, billing_rate_minor, billing_overtime_rate_minor, billable_amount_minor, cost_rate_minor, cost_overtime_rate_minor, cost_amount_minor, status, is_billable, approved_at)
         VALUES (300, 1, 1, 300, '2026-03-10', 9.5, 8.0, 1.5, 4000, 6000, 41000, 1500, 1875, 14813, 'APPROVED', 1, '2026-03-11T09:00:00Z')",
        (),
    )
    .await
    .unwrap();

    // Roll back Migration 79 cleanly
    migrate_down_79(&conn).await.unwrap();

    let mut cols = Vec::new();
    let mut rows = conn
        .query("PRAGMA table_info(timesheets)", ())
        .await
        .unwrap();
    while let Some(r) = rows.next().await.unwrap() {
        cols.push(r.get::<String>(1).unwrap());
    }
    assert!(!cols.contains(&"client_signed_at".to_string()));
    assert!(!cols.contains(&"rate_snapshot_json".to_string()));

    // Legacy row preserved across rollback
    let mut check = conn
        .query(
            "SELECT status, total_hours FROM timesheets WHERE id = 300",
            (),
        )
        .await
        .unwrap();
    let r = check.next().await.unwrap().unwrap();
    assert_eq!(r.get::<String>(0).unwrap(), "APPROVED");
    assert_eq!(r.get::<f64>(1).unwrap(), 9.5);
    while check.next().await.unwrap().is_some() {}

    // Re-apply Migration 78 -> backfills milli columns & snapshot, NEVER fakes CLIENT_SIGNED
    migrate(&conn).await.unwrap();
    let mut after = conn
        .query(
            "SELECT status, client_signed_at, signature_waived_at, total_hours_milli, regular_hours_milli, overtime_hours_milli, rate_snapshot_json FROM timesheets WHERE id = 300",
            (),
        )
        .await
        .unwrap();
    let row = after.next().await.unwrap().unwrap();
    assert_eq!(row.get::<String>(0).unwrap(), "APPROVED");
    assert!(row.get::<Option<String>>(1).unwrap().is_none());
    assert!(row.get::<Option<String>>(2).unwrap().is_none());
    assert_eq!(row.get::<i64>(3).unwrap(), 9500);
    assert_eq!(row.get::<i64>(4).unwrap(), 8000);
    assert_eq!(row.get::<i64>(5).unwrap(), 1500);
    let snap: Value = serde_json::from_str(&row.get::<String>(6).unwrap()).unwrap();
    assert_eq!(snap["billing_rate_minor"], 4000);
    while after.next().await.unwrap().is_some() {}
}

#[tokio::test]
async fn test_assignments_expiry_warnings_overlap_and_permissions() {
    let (state, owner, member, other) = setup_phase3_app().await;
    let app = create_router(state.clone());
    let conn = state.conn().unwrap();
    seed_rate_project(&conn, 310, 310, "HOURLY", None, 1, 1).await;

    let expired_date = (Utc::now().date_naive() - Duration::days(5))
        .format("%Y-%m-%d")
        .to_string();
    let soon_date = (Utc::now().date_naive() + Duration::days(10))
        .format("%Y-%m-%d")
        .to_string();
    let far_date = (Utc::now().date_naive() + Duration::days(180))
        .format("%Y-%m-%d")
        .to_string();

    for (id, dtype, title, exp) in [
        (1i64, "EMIRATES_ID", "Emirates ID", expired_date.as_str()),
        (2i64, "VISA", "Residence Visa", soon_date.as_str()),
        (3i64, "INSURANCE", "Workmen Insurance", soon_date.as_str()),
        (4i64, "SITE_PASS", "Client Site Pass", far_date.as_str()),
    ] {
        conn.execute(
            "INSERT INTO employee_documents (id, org_id, employee_id, document_type, title, document_number_masked, expiry_date, status)
             VALUES (?, 1, 1, ?, ?, '****1234', ?, 'VERIFIED')",
            [
                libsql::Value::Integer(id),
                libsql::Value::Text(dtype.to_string()),
                libsql::Value::Text(title.to_string()),
                libsql::Value::Text(exp.to_string()),
            ],
        )
        .await
        .unwrap();
    }

    // Create assignment succeeds even with expiring/expired docs and surfaces non-blocking warnings
    let (st, created) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/projects/310/assignments",
        &owner,
        Some(json!({
            "employee_id": 1,
            "trade": "Mason",
            "start_date": "2026-04-01",
            "end_date": "2026-04-15",
            "cost_rate_override_minor": 1800,
            "billing_rate_override_minor": 4500
        })),
    )
    .await;
    assert_eq!(
        st,
        StatusCode::OK,
        "create assignment failed: {:?}",
        created
    );
    assert_eq!(created["cost_rate_override_minor"], 1800);
    let warnings = created["expiry_warnings"].as_array().unwrap();
    assert_eq!(warnings.len(), 3, "expected 3 alerts, got {:?}", warnings);
    assert!(
        warnings
            .iter()
            .any(|w| w["document_type"] == "EMIRATES_ID" && w["is_expired"] == true)
    );
    assert!(
        warnings
            .iter()
            .any(|w| w["document_type"] == "VISA" && w["is_expiring_soon"] == true)
    );
    assert!(
        warnings
            .iter()
            .any(|w| w["document_type"] == "INSURANCE" && w["is_expiring_soon"] == true)
    );

    // Overlapping date range on same worker + project fails 409
    let (ov_st, _) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/projects/310/assignments",
        &owner,
        Some(json!({
            "employee_id": 1,
            "trade": "Mason",
            "start_date": "2026-04-10",
            "end_date": "2026-04-20"
        })),
    )
    .await;
    assert_eq!(ov_st, StatusCode::CONFLICT);

    // Adjacent non-overlapping range allowed
    let (adj_st, _) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/projects/310/assignments",
        &owner,
        Some(json!({
            "employee_id": 1,
            "trade": "Mason",
            "start_date": "2026-04-16",
            "end_date": "2026-04-30"
        })),
    )
    .await;
    assert_eq!(adj_st, StatusCode::OK);

    // Member cannot see cost override on GET list; other org cannot access
    let (mem_st, mem_list) = api_json(
        &app,
        "GET",
        "/api/v1/organizations/1/projects/310/assignments",
        &member,
        None,
    )
    .await;
    assert_eq!(mem_st, StatusCode::OK);
    let first = &mem_list.as_array().unwrap()[0];
    assert!(first["cost_rate_override_minor"].is_null());

    let (x_st, _) = api_json(
        &app,
        "GET",
        "/api/v1/organizations/1/projects/310/assignments",
        &other,
        None,
    )
    .await;
    assert!(
        x_st == StatusCode::FORBIDDEN || x_st == StatusCode::NOT_FOUND,
        "unexpected cross-org status {}",
        x_st
    );
}

#[tokio::test]
async fn test_timesheets_overlap_duplicate_edit_reset_and_billed_lock() {
    let (state, owner, member, _other) = setup_phase3_app().await;
    let app = create_router(state.clone());
    let conn = state.conn().unwrap();
    seed_rate_project(&conn, 320, 320, "HOURLY", None, 1, 1).await;
    seed_rate_project(&conn, 321, 321, "HOURLY", None, 1, 1).await;

    for cid in [320i64, 321] {
        conn.execute(
            "INSERT INTO contract_trade_rates (org_id, contract_id, trade, billing_unit, normal_rate_minor, overtime_rate_minor, holiday_rate_minor, standard_hours_per_day_milli, minimum_hours_milli)
             VALUES (1, ?, 'Mason', 'HOURLY', 4000, 6000, 8000, 8000, 0)",
            [cid],
        )
        .await
        .unwrap();
    }

    // Log 08:00-12:00 on Project 320
    let (s1, ts1) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets",
        &owner,
        Some(json!({
            "employee_id": 1,
            "project_id": 320,
            "contract_id": 320,
            "trade": "Mason",
            "work_date": "2026-04-06",
            "start_time": "08:00",
            "end_time": "12:00",
            "total_hours": 4.0,
            "regular_hours": 4.0,
            "overtime_hours": 0.0,
            "is_billable": true
        })),
    )
    .await;
    assert_eq!(s1, StatusCode::OK, "save ts1 failed: {:?}", ts1);
    let ts1_id = ts1["id"].as_i64().unwrap();

    // Overlapping 11:00-15:00 on Project 321 same date & worker -> 409 Conflict
    let (ov_st, ov_body) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets",
        &owner,
        Some(json!({
            "employee_id": 1,
            "project_id": 321,
            "contract_id": 321,
            "trade": "Mason",
            "work_date": "2026-04-06",
            "start_time": "11:00",
            "end_time": "15:00",
            "total_hours": 4.0,
            "regular_hours": 4.0,
            "overtime_hours": 0.0,
            "is_billable": true
        })),
    )
    .await;
    assert_eq!(
        ov_st,
        StatusCode::CONFLICT,
        "expected overlap reject: {:?}",
        ov_body
    );

    // Split-day non-overlapping 13:00-17:00 on Project 321 -> 200 OK
    let (s2, ts2) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets",
        &owner,
        Some(json!({
            "employee_id": 1,
            "project_id": 321,
            "contract_id": 321,
            "trade": "Mason",
            "work_date": "2026-04-06",
            "start_time": "13:00",
            "end_time": "17:00",
            "total_hours": 4.0,
            "regular_hours": 4.0,
            "overtime_hours": 0.0,
            "is_billable": true
        })),
    )
    .await;
    assert_eq!(
        s2,
        StatusCode::OK,
        "non-overlapping split day failed: {:?}",
        ts2
    );

    // Full-day duplicate without times on another date -> second save on Proj 321 blocked 409
    let (fd1, _) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets",
        &owner,
        Some(json!({
            "employee_id": 1,
            "project_id": 320,
            "contract_id": 320,
            "trade": "Mason",
            "work_date": "2026-04-07",
            "total_hours": 8.0,
            "regular_hours": 8.0,
            "overtime_hours": 0.0,
            "is_billable": true
        })),
    )
    .await;
    assert_eq!(fd1, StatusCode::OK);
    let (fd2, _) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets",
        &owner,
        Some(json!({
            "employee_id": 1,
            "project_id": 321,
            "contract_id": 321,
            "trade": "Mason",
            "work_date": "2026-04-07",
            "total_hours": 8.0,
            "regular_hours": 8.0,
            "overtime_hours": 0.0,
            "is_billable": true
        })),
    )
    .await;
    assert_eq!(fd2, StatusCode::CONFLICT);

    // Submit -> Approve -> Client Sign ts1
    assert_eq!(
        api_json(
            &app,
            "POST",
            "/api/v1/organizations/1/timesheets/status",
            &member,
            Some(json!({ "timesheet_ids": [ts1_id], "status": "SUBMITTED" })),
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        api_json(
            &app,
            "POST",
            "/api/v1/organizations/1/timesheets/status",
            &owner,
            Some(json!({ "timesheet_ids": [ts1_id], "status": "APPROVED" })),
        )
        .await
        .0,
        StatusCode::OK
    );

    // Edit APPROVED entry -> resets status to DRAFT, clears approval/snapshot, logs timesheet.approval_reset
    let (ed_app, after_app_edit) = api_json(
        &app,
        "PUT",
        &format!("/api/v1/organizations/1/timesheets/{}", ts1_id),
        &owner,
        Some(json!({
            "employee_id": 1,
            "project_id": 320,
            "contract_id": 320,
            "trade": "Mason",
            "work_date": "2026-04-06",
            "start_time": "08:00",
            "end_time": "12:00",
            "total_hours": 4.0,
            "regular_hours": 4.0,
            "overtime_hours": 0.0,
            "is_billable": true,
            "notes": "adjusted hours"
        })),
    )
    .await;
    assert_eq!(
        ed_app,
        StatusCode::OK,
        "edit approved failed: {:?}",
        after_app_edit
    );
    assert_eq!(after_app_edit["status"], "DRAFT");
    assert_eq!(after_app_edit["rate_snapshot_json"], json!({}));
    assert!(after_app_edit["approved_at"].is_null());

    // Re-submit, approve, and CLIENT_SIGN
    assert_eq!(
        api_json(
            &app,
            "POST",
            "/api/v1/organizations/1/timesheets/status",
            &owner,
            Some(json!({ "timesheet_ids": [ts1_id], "status": "SUBMITTED" })),
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        api_json(
            &app,
            "POST",
            "/api/v1/organizations/1/timesheets/status",
            &owner,
            Some(json!({ "timesheet_ids": [ts1_id], "status": "APPROVED" })),
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        api_json(
            &app,
            "POST",
            "/api/v1/organizations/1/timesheets/client-sign",
            &owner,
            Some(json!({
                "timesheet_ids": [ts1_id],
                "client_signed_by": "Site Eng Omar"
            })),
        )
        .await
        .0,
        StatusCode::OK
    );

    // Edit CLIENT_SIGNED entry -> resets to DRAFT and clears client signature + logs timesheet.approval_reset
    let (ed_signed, after_signed_edit) = api_json(
        &app,
        "PUT",
        &format!("/api/v1/organizations/1/timesheets/{}", ts1_id),
        &owner,
        Some(json!({
            "employee_id": 1,
            "project_id": 320,
            "contract_id": 320,
            "trade": "Mason",
            "work_date": "2026-04-06",
            "start_time": "08:00",
            "end_time": "12:30",
            "total_hours": 4.5,
            "regular_hours": 4.5,
            "overtime_hours": 0.0,
            "is_billable": true
        })),
    )
    .await;
    assert_eq!(
        ed_signed,
        StatusCode::OK,
        "edit signed failed: {:?}",
        after_signed_edit
    );
    assert_eq!(after_signed_edit["status"], "DRAFT");
    assert!(after_signed_edit["client_signed_at"].is_null());

    // Confirm audit event recorded
    let mut ev = conn
        .query(
            "SELECT COUNT(*) FROM events WHERE org_id = 1 AND event_type = 'timesheet.approval_reset' AND entity_id = ?",
            [ts1_id],
        )
        .await
        .unwrap();
    let cnt = ev.next().await.unwrap().unwrap().get::<i64>(0).unwrap();
    assert!(cnt >= 2);
    while ev.next().await.unwrap().is_some() {}

    // Re-approve, sign, and invoice ts1 -> ts1 becomes LOCKED and further edit fails 403
    for (uri, body) in [
        (
            "/api/v1/organizations/1/timesheets/status",
            json!({ "timesheet_ids": [ts1_id], "status": "SUBMITTED" }),
        ),
        (
            "/api/v1/organizations/1/timesheets/status",
            json!({ "timesheet_ids": [ts1_id], "status": "APPROVED" }),
        ),
        (
            "/api/v1/organizations/1/timesheets/client-sign",
            json!({ "timesheet_ids": [ts1_id], "client_signed_by": "Site Eng Omar" }),
        ),
    ] {
        assert_eq!(
            api_json(&app, "POST", uri, &owner, Some(body)).await.0,
            StatusCode::OK
        );
    }
    let (inv_st, _) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/contracts/320/generate-invoice",
        &owner,
        Some(json!({ "timesheet_ids": [ts1_id] })),
    )
    .await;
    assert_eq!(inv_st, StatusCode::OK);

    let (lk_st, _) = api_json(
        &app,
        "PUT",
        &format!("/api/v1/organizations/1/timesheets/{}", ts1_id),
        &owner,
        Some(json!({
            "employee_id": 1,
            "project_id": 320,
            "contract_id": 320,
            "trade": "Mason",
            "work_date": "2026-04-06",
            "total_hours": 5.0,
            "regular_hours": 5.0,
            "overtime_hours": 0.0,
            "is_billable": true
        })),
    )
    .await;
    assert_eq!(lk_st, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn test_holiday_billing_settings_separated_from_worker_pay() {
    let (state, owner, _member, _other) = setup_phase3_app().await;
    let app = create_router(state.clone());
    let conn = state.conn().unwrap();
    for eid in [3i64, 4] {
        conn.execute(
            "INSERT INTO employees (id, org_id, employee_code, name, email, department, role, status)
             VALUES (?, 1, ?, ?, ?, 'Operations', 'Mason', 'Active')",
            [
                libsql::Value::Integer(eid),
                libsql::Value::Text(format!("EMP-00{}", eid)),
                libsql::Value::Text(format!("Worker {}", eid)),
                libsql::Value::Text(format!("w{}@test.com", eid)),
            ],
        )
        .await
        .unwrap();
    }

    // Two hourly contracts: #330 bills holiday premium, #331 disables holiday premium
    seed_rate_project(&conn, 330, 330, "HOURLY", None, 1, 1).await;
    seed_rate_project(&conn, 331, 331, "HOURLY", None, 0, 0).await;
    for cid in [330i64, 331] {
        conn.execute(
            "INSERT INTO contract_trade_rates (org_id, contract_id, trade, billing_unit, normal_rate_minor, overtime_rate_minor, holiday_rate_minor, standard_hours_per_day_milli, minimum_hours_milli)
             VALUES (1, ?, 'Mason', 'HOURLY', 4000, 6000, 9000, 8000, 0)",
            [cid],
        )
        .await
        .unwrap();
    }

    // Worker 1 logs 8h worked public holiday on Contract 330 (premium ON) & Contract 331 (premium OFF)
    let (s_on, r_on) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets",
        &owner,
        Some(json!({
            "employee_id": 1,
            "project_id": 330,
            "contract_id": 330,
            "trade": "Mason",
            "work_date": "2026-04-08",
            "is_holiday": true,
            "day_status": "WORKED",
            "total_hours": 8.0,
            "regular_hours": 8.0,
            "overtime_hours": 0.0,
            "is_billable": true
        })),
    )
    .await;
    assert_eq!(s_on, StatusCode::OK);

    let (s_off, r_off) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets",
        &owner,
        Some(json!({
            "employee_id": 1,
            "project_id": 331,
            "contract_id": 331,
            "trade": "Mason",
            "work_date": "2026-04-09",
            "is_holiday": true,
            "day_status": "WORKED",
            "total_hours": 8.0,
            "regular_hours": 8.0,
            "overtime_hours": 0.0,
            "is_billable": true
        })),
    )
    .await;
    assert_eq!(s_off, StatusCode::OK);

    // Client billing differs (8 * 9,000 = 72,000 vs 8 * 4,000 = 32,000) while worker cost_amount_minor stays strictly identical!
    assert_eq!(r_on["billable_amount_minor"], 72_000);
    assert_eq!(r_off["billable_amount_minor"], 32_000);
    assert_eq!(r_on["cost_amount_minor"], r_off["cost_amount_minor"]);
    assert_eq!(r_on["cost_amount_minor"], 12_000); // 8 * 1,500 worker pay
}

#[tokio::test]
async fn test_rate_snapshot_immutability_waiver_vs_sign_off_and_concurrency() {
    let (state, owner, member, _other) = setup_phase3_app().await;
    let app = create_router(state.clone());
    let conn = state.conn().unwrap();
    seed_rate_project(&conn, 340, 340, "HOURLY", None, 1, 1).await;
    conn.execute(
        "INSERT INTO contract_trade_rates (id, org_id, contract_id, trade, billing_unit, normal_rate_minor, overtime_rate_minor, holiday_rate_minor, standard_hours_per_day_milli, minimum_hours_milli)
         VALUES (340, 1, 340, 'Mason', 'HOURLY', 4000, 6000, 8000, 8000, 0)",
        (),
    )
    .await
    .unwrap();

    // Two signed/waived workflows: ts1 gets client sign-off + sheet attachment, ts2 gets admin waiver
    let ts1 = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets",
        &owner,
        Some(json!({
            "employee_id": 1,
            "project_id": 340,
            "contract_id": 340,
            "trade": "Mason",
            "work_date": "2026-04-10",
            "total_hours": 10.0,
            "regular_hours": 8.0,
            "overtime_hours": 2.0,
            "is_billable": true
        })),
    )
    .await
    .1["id"]
        .as_i64()
        .unwrap();

    let ts2 = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets",
        &owner,
        Some(json!({
            "employee_id": 1,
            "project_id": 340,
            "contract_id": 340,
            "trade": "Mason",
            "work_date": "2026-04-11",
            "total_hours": 5.0,
            "regular_hours": 5.0,
            "overtime_hours": 0.0,
            "is_billable": true
        })),
    )
    .await
    .1["id"]
        .as_i64()
        .unwrap();

    assert_eq!(
        api_json(
            &app,
            "POST",
            "/api/v1/organizations/1/timesheets/status",
            &owner,
            Some(json!({ "timesheet_ids": [ts1, ts2], "status": "SUBMITTED" })),
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        api_json(
            &app,
            "POST",
            "/api/v1/organizations/1/timesheets/status",
            &owner,
            Some(json!({ "timesheet_ids": [ts1, ts2], "status": "APPROVED" })),
        )
        .await
        .0,
        StatusCode::OK
    );

    // Mutate live trade rate AFTER approval -> frozen snapshot must still govern invoicing
    conn.execute(
        "UPDATE contract_trade_rates SET normal_rate_minor = 9900, overtime_rate_minor = 14850 WHERE id = 340",
        (),
    )
    .await
    .unwrap();

    // Un-waived, unsigned APPROVED timesheet cannot be invoiced via generate-invoice or manual POST /documents
    assert_eq!(
        api_json(
            &app,
            "POST",
            "/api/v1/organizations/1/contracts/340/generate-invoice",
            &owner,
            Some(json!({ "timesheet_ids": [ts1] })),
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        api_json(
            &app,
            "POST",
            "/api/v1/organizations/1/documents",
            &owner,
            Some(json!({
                "kind": "invoice",
                "client_id": 10,
                "project_id": 340,
                "contract_id": 340,
                "currency": "AED",
                "timesheet_ids": [ts1],
                "items": [{ "description": "Manual un-signed attempt", "quantity": 10.0, "unit_price": 40.0, "type": "standard" }]
            })),
        )
        .await
        .0,
        StatusCode::CONFLICT
    );

    // Member cannot waive signature
    assert_eq!(
        api_json(
            &app,
            "POST",
            "/api/v1/organizations/1/timesheets/waive-signature",
            &member,
            Some(json!({ "timesheet_ids": [ts2], "reason": "Unauthorized" })),
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );

    // Admin waives ts2 -> keeps APPROVED, client_signed_at NULL, signature_waived_at SET
    let (w_st, _) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets/waive-signature",
        &owner,
        Some(
            json!({ "timesheet_ids": [ts2], "reason": "Legacy site log before sign-off rollout" }),
        ),
    )
    .await;
    assert_eq!(w_st, StatusCode::OK);
    let (_, ts2_row) = api_json(
        &app,
        "GET",
        &format!("/api/v1/organizations/1/timesheets/{}", ts2),
        &owner,
        None,
    )
    .await;
    assert_eq!(ts2_row["status"], "APPROVED");
    assert!(ts2_row["client_signed_at"].is_null());
    assert!(ts2_row["signature_waived_at"].as_str().is_some());

    // Upload signed sheet attachment to project 340 and record client sign-off on ts1
    conn.execute(
        "INSERT INTO attachments (id, org_id, owner_type, owner_id, entity_type, entity_id, filename, mime_type, size_bytes)
         VALUES (777, 1, 'project', 340, 'project', 340, 'signed-sheet.pdf', 'application/pdf', 1200)",
        (),
    )
    .await
    .unwrap();
    let (cs_st, cs_body) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/timesheets/client-sign",
        &owner,
        Some(json!({
            "timesheet_ids": [ts1],
            "client_signed_by": "Site Director Nadia",
            "attachment_id": 777
        })),
    )
    .await;
    assert_eq!(cs_st, StatusCode::OK, "client sign failed: {:?}", cs_body);
    let (_, docs_body) = api_json(
        &app,
        "GET",
        "/api/v1/organizations/1/projects/340/documents",
        &owner,
        None,
    )
    .await;
    assert!(
        docs_body
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["doc_type"] == "SIGNED_TIMESHEET" && d["attachment_id"] == 777)
    );

    // Concurrent generate-invoice on ts1 -> strictly 1 succeeds, 1 conflicts (no double billing)
    let r1_fut = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/contracts/340/generate-invoice",
        &owner,
        Some(json!({ "timesheet_ids": [ts1] })),
    );
    let r2_fut = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/contracts/340/generate-invoice",
        &owner,
        Some(json!({ "timesheet_ids": [ts1] })),
    );
    let ((s_a, b_a), (s_b, b_b)) = tokio::join!(r1_fut, r2_fut);
    let mut statuses = vec![s_a, s_b];
    statuses.sort_by_key(|s| s.as_u16());
    assert_eq!(statuses, vec![StatusCode::OK, StatusCode::CONFLICT]);

    // Check winning invoice used frozen snapshot (8 * 4,000 + 2 * 6,000 = 44,000), NOT 9,900
    let ok_inv = if s_a == StatusCode::OK { b_a } else { b_b };
    assert_eq!(ok_inv["subtotal_minor"], 44_000);

    // Re-trying manual POST /documents on ts1 is blocked 409
    assert_eq!(
        api_json(
            &app,
            "POST",
            "/api/v1/organizations/1/documents",
            &owner,
            Some(json!({
                "kind": "invoice",
                "client_id": 10,
                "project_id": 340,
                "contract_id": 340,
                "currency": "AED",
                "timesheet_ids": [ts1],
                "items": [{ "description": "Duplicate attempt", "quantity": 10.0, "unit_price": 40.0, "type": "standard" }]
            })),
        )
        .await
        .0,
        StatusCode::CONFLICT
    );

    // Waived ts2 also bills at frozen rate (5 * 4,000 = 20,000) via manual POST /documents
    let (man_st, man_body) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/documents",
        &owner,
        Some(json!({
            "kind": "invoice",
            "client_id": 10,
            "project_id": 340,
            "contract_id": 340,
            "currency": "AED",
            "timesheet_ids": [ts2],
            "items": [{ "description": "Waived 5h Mason", "quantity": 5.0, "unit_price": 40.0, "type": "standard" }]
        })),
    )
    .await;
    assert_eq!(
        man_st,
        StatusCode::OK,
        "manual waived invoice failed: {:?}",
        man_body
    );
}

async fn log_approve_sign(app: &axum::Router, owner: &str, payload: Value) -> Value {
    let (st, ts) = api_json(
        app,
        "POST",
        "/api/v1/organizations/1/timesheets",
        owner,
        Some(payload),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "log failed: {:?}", ts);
    let id = ts["id"].as_i64().unwrap();
    for (uri, body) in [
        (
            "/api/v1/organizations/1/timesheets/status",
            json!({ "timesheet_ids": [id], "status": "SUBMITTED" }),
        ),
        (
            "/api/v1/organizations/1/timesheets/status",
            json!({ "timesheet_ids": [id], "status": "APPROVED" }),
        ),
        (
            "/api/v1/organizations/1/timesheets/client-sign",
            json!({ "timesheet_ids": [id], "client_signed_by": "Client PM" }),
        ),
    ] {
        assert_eq!(
            api_json(app, "POST", uri, owner, Some(body)).await.0,
            StatusCode::OK
        );
    }
    ts
}

#[tokio::test]
async fn test_hourly_daily_monthly_worked_examples_and_lpo_cap_warning() {
    let (state, owner, _member, _other) = setup_phase3_app().await;
    let app = create_router(state.clone());
    let conn = state.conn().unwrap();
    for eid in [3i64, 4] {
        conn.execute(
            "INSERT INTO employees (id, org_id, employee_code, name, email, department, role, status)
             VALUES (?, 1, ?, ?, ?, 'Operations', 'Mason', 'Active')",
            [
                libsql::Value::Integer(eid),
                libsql::Value::Text(format!("EMP-00{}", eid)),
                libsql::Value::Text(format!("Worker {}", eid)),
                libsql::Value::Text(format!("w{}@test.com", eid)),
            ],
        )
        .await
        .unwrap();
    }

    // --- 1. HOURLY: min 4h (2h -> 20,000), 8h+2h OT (55,000), 8h holiday (60,000) => 135,000; LPO cap 100,000 warns only ---
    seed_rate_project(&conn, 350, 350, "HOURLY", Some(100_000), 1, 1).await;
    conn.execute(
        "INSERT INTO contract_trade_rates (org_id, contract_id, trade, billing_unit, normal_rate_minor, overtime_rate_minor, holiday_rate_minor, standard_hours_per_day_milli, minimum_hours_milli)
         VALUES (1, 350, 'Mason', 'HOURLY', 5000, 7500, 7500, 8000, 4000)",
        (),
    )
    .await
    .unwrap();
    let h1 = log_approve_sign(
        &app,
        &owner,
        json!({ "employee_id": 1, "project_id": 350, "contract_id": 350, "trade": "Mason", "work_date": "2026-04-01", "total_hours": 2.0, "regular_hours": 2.0, "overtime_hours": 0.0, "is_billable": true }),
    ).await;
    let h2 = log_approve_sign(
        &app,
        &owner,
        json!({ "employee_id": 1, "project_id": 350, "contract_id": 350, "trade": "Mason", "work_date": "2026-04-02", "total_hours": 10.0, "regular_hours": 8.0, "overtime_hours": 2.0, "is_billable": true }),
    ).await;
    let h3 = log_approve_sign(
        &app,
        &owner,
        json!({ "employee_id": 1, "project_id": 350, "contract_id": 350, "trade": "Mason", "work_date": "2026-04-03", "is_holiday": true, "total_hours": 8.0, "regular_hours": 8.0, "overtime_hours": 0.0, "is_billable": true }),
    ).await;
    assert_eq!(h1["billable_amount_minor"], 20_000);
    assert_eq!(h2["billable_amount_minor"], 55_000);
    assert_eq!(h3["billable_amount_minor"], 60_000);
    let (h_st, h_inv) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/contracts/350/generate-invoice",
        &owner,
        Some(json!({ "timesheet_ids": [h1["id"], h2["id"], h3["id"]], "apply_retention": true })),
    )
    .await;
    assert_eq!(h_st, StatusCode::OK);
    assert_eq!(h_inv["subtotal_minor"], 135_000);
    assert_eq!(h_inv["cap_warning"]["exceeded"], true);

    // --- 2. DAILY across all 3 part-day rules (daily = 40,000, OT = 7,500/h, holiday = 60,000) ---
    for (cid, rule, wdate, d_hours, expected) in [
        (351i64, "PRO_RATA_HOURS", "2026-04-06", 4.0f64, 20_000i64),
        (352i64, "HALF_OR_FULL_DAY", "2026-04-07", 3.0f64, 20_000i64),
        (353i64, "HALF_OR_FULL_DAY", "2026-04-08", 5.0f64, 40_000i64),
        (354i64, "FULL_DAY_MINIMUM", "2026-04-09", 2.0f64, 40_000i64),
    ] {
        seed_rate_project(&conn, cid, cid, "DAILY", None, 1, 1).await;
        conn.execute(
            "INSERT INTO contract_trade_rates (org_id, contract_id, trade, billing_unit, part_day_rule, normal_rate_minor, overtime_rate_minor, holiday_rate_minor, standard_hours_per_day_milli, minimum_hours_milli)
             VALUES (1, ?, 'Mason', 'DAILY', ?, 40000, 7500, 60000, 8000, 0)",
            [
                libsql::Value::Integer(cid),
                libsql::Value::Text(rule.to_string()),
            ],
        )
        .await
        .unwrap();
        let d = log_approve_sign(
            &app,
            &owner,
            json!({ "employee_id": 1, "project_id": cid, "contract_id": cid, "trade": "Mason", "work_date": wdate, "total_hours": d_hours, "regular_hours": d_hours, "overtime_hours": 0.0, "is_billable": true }),
        ).await;
        assert_eq!(
            d["billable_amount_minor"], expected,
            "DAILY {} failed",
            rule
        );
        let (st, inv) = api_json(
            &app,
            "POST",
            &format!("/api/v1/organizations/1/contracts/{}/generate-invoice", cid),
            &owner,
            Some(json!({ "timesheet_ids": [d["id"]] })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(inv["subtotal_minor"], expected);
    }

    // --- 3. MONTHLY exact cumulative working-days examples ---
    // April 2026 under mon_fri has 22 working days (Apr 1..3 = 3d, 6..10 = 5d, 13..17 = 5d, 20..24 = 5d, 27..30 = 4d => 22d)
    // Case A: Mid-month joiner (M = 600,000 fils = AED 6,000, 10 worked days -> round(10 * 600,000 / 22) = 272,727 fils)
    seed_rate_project(&conn, 360, 360, "MONTHLY", None, 1, 1).await;
    conn.execute(
        "INSERT INTO contract_trade_rates (org_id, contract_id, trade, billing_unit, part_day_rule, normal_rate_minor, overtime_rate_minor, holiday_rate_minor, standard_hours_per_day_milli, minimum_hours_milli)
         VALUES (1, 360, 'Mason', 'MONTHLY', 'HALF_OR_FULL_DAY', 600000, 4500, 40000, 8000, 0)",
        (),
    )
    .await
    .unwrap();
    let april_10_days = [
        "2026-04-17",
        "2026-04-20",
        "2026-04-21",
        "2026-04-22",
        "2026-04-23",
        "2026-04-24",
        "2026-04-27",
        "2026-04-28",
        "2026-04-29",
        "2026-04-30",
    ];
    let mut ids_360 = Vec::new();
    for dt in april_10_days {
        let row = log_approve_sign(
            &app,
            &owner,
            json!({ "employee_id": 3, "project_id": 360, "contract_id": 360, "trade": "Mason", "work_date": dt, "total_hours": 8.0, "regular_hours": 8.0, "overtime_hours": 0.0, "is_billable": true }),
        ).await;
        ids_360.push(row["id"].as_i64().unwrap());
    }
    let (st_360, inv_360) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/contracts/360/generate-invoice",
        &owner,
        Some(json!({ "timesheet_ids": ids_360 })),
    )
    .await;
    assert_eq!(
        st_360,
        StatusCode::OK,
        "MONTHLY mid-month failed: {:?}",
        inv_360
    );
    assert_eq!(inv_360["subtotal_minor"], 272_727);

    // Case B: M = 660,000 (AED 6,600 / 22d = AED 300/day = 30,000 fils), extra day/OT test + VAT 5% + retention 10% + release
    seed_rate_project(&conn, 361, 361, "MONTHLY", None, 1, 1).await;
    conn.execute(
        "INSERT INTO contract_trade_rates (org_id, contract_id, trade, billing_unit, part_day_rule, normal_rate_minor, overtime_rate_minor, holiday_rate_minor, standard_hours_per_day_milli, minimum_hours_milli)
         VALUES (1, 361, 'Mason', 'MONTHLY', 'HALF_OR_FULL_DAY', 660000, 4500, 45000, 8000, 0)",
        (),
    )
    .await
    .unwrap();
    // 22 working days worked (including 4h OT on Apr 1), plus 1 extra rest day Saturday Apr 4 (8h) => 660,000 + 30,000 + 18,000 = 708,000 fils
    let mut april_workdays = Vec::new();
    for day in 1..=30 {
        let dt = format!("2026-04-{:02}", day);
        let wd = chrono::NaiveDate::parse_from_str(&dt, "%Y-%m-%d").unwrap();
        use chrono::Datelike;
        let is_wknd = matches!(wd.weekday(), chrono::Weekday::Sat | chrono::Weekday::Sun);
        if !is_wknd || day == 4 {
            let (tot, reg, ot) = if day == 1 {
                (12.0, 8.0, 4.0)
            } else {
                (8.0, 8.0, 0.0)
            };
            let r = log_approve_sign(
                &app,
                &owner,
                json!({ "employee_id": 2, "project_id": 361, "contract_id": 361, "trade": "Mason", "work_date": dt, "total_hours": tot, "regular_hours": reg, "overtime_hours": ot, "is_billable": true }),
            ).await;
            april_workdays.push(r["id"].as_i64().unwrap());
        }
    }
    let (st_361, inv_361) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/contracts/361/generate-invoice",
        &owner,
        Some(json!({ "timesheet_ids": april_workdays, "apply_retention": true })),
    )
    .await;
    assert_eq!(
        st_361,
        StatusCode::OK,
        "MONTHLY extra+OT failed: {:?}",
        inv_361
    );
    assert_eq!(inv_361["subtotal_minor"], 708_000);
    assert_eq!(inv_361["tax_amount_minor"], 35_400); // 5% VAT on 708,000
    assert_eq!(inv_361["retention_amount_minor"], 70_800); // 10% pre-VAT on 708,000
    assert_eq!(inv_361["balance_due_minor"], 672_600); // 708,000 + 35,400 - 70,800
    let inv_361_id = inv_361["id"].as_i64().unwrap();

    // Mark approved (issued) -> pay 672,600 -> release retention 70,800
    assert_eq!(
        api_json(
            &app,
            "PATCH",
            &format!("/api/v1/organizations/1/documents/{}/status", inv_361_id),
            &owner,
            Some(json!({ "status": "approved" })),
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        api_json(
            &app,
            "POST",
            &format!("/api/v1/organizations/1/invoices/{}/payments", inv_361_id),
            &owner,
            Some(
                json!({ "amount": 6726.0, "payment_date": "2026-05-05", "method": "Bank Transfer" })
            ),
        )
        .await
        .0,
        StatusCode::OK
    );
    let (rel_st, rel_body) = api_json(
        &app,
        "POST",
        &format!("/api/v1/organizations/1/invoices/{}/retention-release", inv_361_id),
        &owner,
        Some(json!({
            "kind": "invoice",
            "client_id": 10,
            "currency": "AED",
            "tax_percent": 0.0,
            "retention_percent": 0.0,
            "meta_json": { "retention_percent": 0.0 },
            "status": "open",
            "items": [{ "description": "Retention Release", "quantity": 1.0, "unit_price": 708.0, "type": "standard" }]
        })),
    )
    .await;
    assert_eq!(
        rel_st,
        StatusCode::OK,
        "retention release failed: {:?}",
        rel_body
    );
    assert_eq!(rel_body["invoice"]["tax_amount_minor"], 0);
    assert_eq!(rel_body["invoice"]["retention_amount_minor"], 0);
    assert_eq!(rel_body["invoice"]["total_minor"], 70_800);

    // Case C: MONTHLY Absences + Half-day (M=660,000 / 22d -> 19 full + 1 half 4h + 2 ABSENT = 19.5/22 = 585,000 fils = AED 5,850.00)
    // Plus test MONTHLY works via manual POST /documents too!
    seed_rate_project(&conn, 362, 362, "MONTHLY", None, 1, 1).await;
    conn.execute(
        "INSERT INTO contract_trade_rates (org_id, contract_id, trade, billing_unit, part_day_rule, normal_rate_minor, overtime_rate_minor, holiday_rate_minor, standard_hours_per_day_milli, minimum_hours_milli)
         VALUES (1, 362, 'Mason', 'MONTHLY', 'HALF_OR_FULL_DAY', 660000, 4500, 45000, 8000, 0)",
        (),
    )
    .await
    .unwrap();
    let mut april_workdays_only = Vec::new();
    for day in 1..=30 {
        let dt = format!("2026-04-{:02}", day);
        let wd = chrono::NaiveDate::parse_from_str(&dt, "%Y-%m-%d").unwrap();
        use chrono::Datelike;
        if !matches!(wd.weekday(), chrono::Weekday::Sat | chrono::Weekday::Sun) {
            april_workdays_only.push(dt);
        }
    }
    assert_eq!(april_workdays_only.len(), 22);
    let mut ids_362 = Vec::new();
    for (idx, dt) in april_workdays_only.iter().enumerate() {
        let payload = if idx < 19 {
            json!({ "employee_id": 4, "project_id": 362, "contract_id": 362, "trade": "Mason", "work_date": dt, "day_status": "WORKED", "total_hours": 8.0, "regular_hours": 8.0, "overtime_hours": 0.0, "is_billable": true })
        } else if idx == 19 {
            json!({ "employee_id": 4, "project_id": 362, "contract_id": 362, "trade": "Mason", "work_date": dt, "day_status": "WORKED", "total_hours": 4.0, "regular_hours": 4.0, "overtime_hours": 0.0, "is_billable": true })
        } else {
            json!({ "employee_id": 4, "project_id": 362, "contract_id": 362, "trade": "Mason", "work_date": dt, "day_status": "ABSENT", "total_hours": 0.0, "regular_hours": 0.0, "overtime_hours": 0.0, "is_billable": true })
        };
        let row = log_approve_sign(&app, &owner, payload).await;
        ids_362.push(row["id"].as_i64().unwrap());
    }
    let (st_362, inv_362) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/contracts/362/generate-invoice",
        &owner,
        Some(json!({ "timesheet_ids": ids_362 })),
    )
    .await;
    assert_eq!(
        st_362,
        StatusCode::OK,
        "MONTHLY absences failed: {:?}",
        inv_362
    );
    assert_eq!(inv_362["subtotal_minor"], 585_000);

    // Case D: MONTHLY Paid Holiday Off (bill_unworked_public_holidays = true -> 660,000 vs false -> 630,000)
    // Using May 2026 (21 working days under mon_fri, or April 2026: 21 worked + 1 PAID_HOLIDAY_OFF)
    seed_rate_project(&conn, 363, 363, "MONTHLY", None, 1, 0).await;
    conn.execute(
        "INSERT INTO contract_trade_rates (org_id, contract_id, trade, billing_unit, part_day_rule, normal_rate_minor, overtime_rate_minor, holiday_rate_minor, standard_hours_per_day_milli, minimum_hours_milli)
         VALUES (1, 363, 'Mason', 'MONTHLY', 'HALF_OR_FULL_DAY', 660000, 4500, 45000, 8000, 0)",
        (),
    )
    .await
    .unwrap();
    let mut ids_363 = Vec::new();
    let mut june_workdays = Vec::new();
    for day in 1..=30 {
        let dt = format!("2026-06-{:02}", day);
        let wd = chrono::NaiveDate::parse_from_str(&dt, "%Y-%m-%d").unwrap();
        use chrono::Datelike;
        if !matches!(wd.weekday(), chrono::Weekday::Sat | chrono::Weekday::Sun) {
            june_workdays.push(dt);
        }
    }
    assert_eq!(june_workdays.len(), 22);
    for (idx, dt) in june_workdays.iter().enumerate() {
        let payload = if idx == 21 {
            json!({ "employee_id": 1, "project_id": 363, "contract_id": 363, "trade": "Mason", "work_date": dt, "day_status": "PAID_HOLIDAY_OFF", "is_holiday": true, "total_hours": 0.0, "regular_hours": 0.0, "overtime_hours": 0.0, "is_billable": true })
        } else {
            json!({ "employee_id": 1, "project_id": 363, "contract_id": 363, "trade": "Mason", "work_date": dt, "day_status": "WORKED", "total_hours": 8.0, "regular_hours": 8.0, "overtime_hours": 0.0, "is_billable": true })
        };
        let row = log_approve_sign(&app, &owner, payload).await;
        ids_363.push(row["id"].as_i64().unwrap());
    }
    let (st_363, inv_363) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/contracts/363/generate-invoice",
        &owner,
        Some(json!({ "timesheet_ids": ids_363 })),
    )
    .await;
    assert_eq!(st_363, StatusCode::OK);
    assert_eq!(inv_363["subtotal_minor"], 660_000); // bill_unworked_public_holidays = 1 => 660,000

    // Same Paid Holiday Off pattern when bill_unworked_public_holidays = 0 -> 21/22 * 660,000 = 630,000
    seed_rate_project(&conn, 364, 364, "MONTHLY", None, 0, 0).await;
    conn.execute(
        "INSERT INTO contract_trade_rates (org_id, contract_id, trade, billing_unit, part_day_rule, normal_rate_minor, overtime_rate_minor, holiday_rate_minor, standard_hours_per_day_milli, minimum_hours_milli)
         VALUES (1, 364, 'Mason', 'MONTHLY', 'HALF_OR_FULL_DAY', 660000, 4500, 45000, 8000, 0)",
        (),
    )
    .await
    .unwrap();
    let mut ids_364 = Vec::new();
    for (idx, dt) in june_workdays.iter().enumerate() {
        let payload = if idx == 21 {
            json!({ "employee_id": 2, "project_id": 364, "contract_id": 364, "trade": "Mason", "work_date": dt, "day_status": "PAID_HOLIDAY_OFF", "is_holiday": true, "total_hours": 0.0, "regular_hours": 0.0, "overtime_hours": 0.0, "is_billable": true })
        } else {
            json!({ "employee_id": 2, "project_id": 364, "contract_id": 364, "trade": "Mason", "work_date": dt, "day_status": "WORKED", "total_hours": 8.0, "regular_hours": 8.0, "overtime_hours": 0.0, "is_billable": true })
        };
        let row = log_approve_sign(&app, &owner, payload).await;
        ids_364.push(row["id"].as_i64().unwrap());
    }
    let (st_364, inv_364) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/contracts/364/generate-invoice",
        &owner,
        Some(json!({ "timesheet_ids": ids_364 })),
    )
    .await;
    assert_eq!(st_364, StatusCode::OK);
    assert_eq!(inv_364["subtotal_minor"], 630_000);
}

#[tokio::test]
async fn test_void_vs_credit_note_rebilling_hours_and_milestones() {
    let (state, owner, _member, _other) = setup_phase3_app().await;
    let app = create_router(state.clone());
    let conn = state.conn().unwrap();
    for eid in [3i64, 4] {
        conn.execute(
            "INSERT INTO employees (id, org_id, employee_code, name, email, department, role, status)
             VALUES (?, 1, ?, ?, ?, 'Operations', 'Mason', 'Active')",
            [
                libsql::Value::Integer(eid),
                libsql::Value::Text(format!("EMP-00{}", eid)),
                libsql::Value::Text(format!("Worker {}", eid)),
                libsql::Value::Text(format!("w{}@test.com", eid)),
            ],
        )
        .await
        .unwrap();
    }

    // --- 1. Rate-only timesheets: VOID allows rebill, PARTIAL/FULL CREDIT NOTE keep locked ---
    seed_rate_project(&conn, 370, 370, "HOURLY", None, 1, 1).await;
    conn.execute(
        "INSERT INTO contract_trade_rates (org_id, contract_id, trade, billing_unit, normal_rate_minor, overtime_rate_minor, holiday_rate_minor, standard_hours_per_day_milli, minimum_hours_milli)
         VALUES (1, 370, 'Mason', 'HOURLY', 5000, 7500, 7500, 8000, 0)",
        (),
    )
    .await
    .unwrap();
    let ts_id = log_approve_sign(
        &app,
        &owner,
        json!({ "employee_id": 1, "project_id": 370, "contract_id": 370, "trade": "Mason", "work_date": "2026-04-12", "total_hours": 8.0, "regular_hours": 8.0, "overtime_hours": 0.0, "is_billable": true }),
    ).await["id"].as_i64().unwrap();

    let (s1, inv_ts_1) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/contracts/370/generate-invoice",
        &owner,
        Some(json!({ "timesheet_ids": [ts_id] })),
    )
    .await;
    assert_eq!(s1, StatusCode::OK);
    let inv_ts_1_id = inv_ts_1["id"].as_i64().unwrap();

    // Issue inv_ts_1 then void unpaid invoice -> hours unlocked & can be rebilled!
    assert_eq!(
        api_json(
            &app,
            "PATCH",
            &format!("/api/v1/organizations/1/documents/{}/status", inv_ts_1_id),
            &owner,
            Some(json!({ "status": "approved" })),
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        api_json(
            &app,
            "PATCH",
            &format!("/api/v1/organizations/1/documents/{}/status", inv_ts_1_id),
            &owner,
            Some(json!({ "status": "void" })),
        )
        .await
        .0,
        StatusCode::OK
    );

    let (s2, inv_ts_2) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/contracts/370/generate-invoice",
        &owner,
        Some(json!({ "timesheet_ids": [ts_id] })),
    )
    .await;
    assert_eq!(
        s2,
        StatusCode::OK,
        "rebilling voided timesheet failed: {:?}",
        inv_ts_2
    );
    let inv_ts_2_id = inv_ts_2["id"].as_i64().unwrap();

    // Issue inv_ts_2 ("approved") and approve a PARTIAL credit note -> timesheet stays LOCKED (cannot rebill)
    assert_eq!(
        api_json(
            &app,
            "PATCH",
            &format!("/api/v1/organizations/1/documents/{}/status", inv_ts_2_id),
            &owner,
            Some(json!({ "status": "approved" })),
        )
        .await
        .0,
        StatusCode::OK
    );
    let (cn_part_st, _) = api_json(
        &app,
        "POST",
        &format!("/api/v1/organizations/1/invoices/{}/credit-notes", inv_ts_2_id),
        &owner,
        Some(json!({
            "status": "approved",
            "reason": "Partial deduction",
            "items": [{ "description": "Deduction", "quantity": 1.0, "unit_price": 100.0, "type": "standard" }]
        })),
    )
    .await;
    assert_eq!(cn_part_st, StatusCode::OK);
    assert_eq!(
        api_json(
            &app,
            "POST",
            "/api/v1/organizations/1/contracts/370/generate-invoice",
            &owner,
            Some(json!({ "timesheet_ids": [ts_id] })),
        )
        .await
        .0,
        StatusCode::CONFLICT
    );

    // Issue a second signed timesheet, invoice, open, and approve a FULL credit note -> ALSO stays locked!
    let ts_full_id = log_approve_sign(
        &app,
        &owner,
        json!({ "employee_id": 1, "project_id": 370, "contract_id": 370, "trade": "Mason", "work_date": "2026-04-13", "total_hours": 8.0, "regular_hours": 8.0, "overtime_hours": 0.0, "is_billable": true }),
    ).await["id"].as_i64().unwrap();
    let inv_ts_3_id = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/contracts/370/generate-invoice",
        &owner,
        Some(json!({ "timesheet_ids": [ts_full_id] })),
    )
    .await
    .1["id"]
        .as_i64()
        .unwrap();
    assert_eq!(
        api_json(
            &app,
            "PATCH",
            &format!("/api/v1/organizations/1/documents/{}/status", inv_ts_3_id),
            &owner,
            Some(json!({ "status": "approved" })),
        )
        .await
        .0,
        StatusCode::OK
    );
    let (cn_full_st, _) = api_json(
        &app,
        "POST",
        &format!(
            "/api/v1/organizations/1/invoices/{}/credit-notes",
            inv_ts_3_id
        ),
        &owner,
        Some(json!({ "status": "approved", "reason": "Full dispute credit" })),
    )
    .await;
    assert_eq!(cn_full_st, StatusCode::OK);
    assert_eq!(
        api_json(
            &app,
            "POST",
            "/api/v1/organizations/1/contracts/370/generate-invoice",
            &owner,
            Some(json!({ "timesheet_ids": [ts_full_id] })),
        )
        .await
        .0,
        StatusCode::CONFLICT
    );

    // --- 2. Lump-sum milestone: VOID unlocks milestone for rebill, CREDIT NOTE keeps milestone locked ---
    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, currency, contract_value, contract_value_minor, status, start_date)
         VALUES (371, 1, 10, 'Milestone Job', 'AED', 10000.0, 1000000, 'Active', '2026-04-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO contracts (id, org_id, project_id, client_id, contract_number, title, contract_type, billing_model, original_value_minor, revised_value_minor, currency, tax_percent_milli, lump_sum_billing_source, status, start_date)
         VALUES (371, 1, 371, 10, 'CON-371', 'Milestone Contract', 'CLIENT', 'LUMP_SUM', 1000000, 1000000, 'AED', 5000, 'MILESTONES', 'ACTIVE', '2026-04-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO project_milestones (id, project_id, title, amount_minor, status)
         VALUES (371, 371, 'Foundation Crew', 400000, 'Approved')",
        (),
    )
    .await
    .unwrap();

    let (m1_st, m1_inv) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/contracts/371/generate-invoice",
        &owner,
        Some(json!({ "milestone_ids": [371] })),
    )
    .await;
    assert_eq!(m1_st, StatusCode::OK);
    let m1_inv_id = m1_inv["id"].as_i64().unwrap();

    // Issue then void milestone invoice -> milestone unlocked and rebilling succeeds
    assert_eq!(
        api_json(
            &app,
            "PATCH",
            &format!("/api/v1/organizations/1/documents/{}/status", m1_inv_id),
            &owner,
            Some(json!({ "status": "approved" })),
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        api_json(
            &app,
            "PATCH",
            &format!("/api/v1/organizations/1/documents/{}/status", m1_inv_id),
            &owner,
            Some(json!({ "status": "void" })),
        )
        .await
        .0,
        StatusCode::OK
    );
    let (m2_st, m2_inv) = api_json(
        &app,
        "POST",
        "/api/v1/organizations/1/contracts/371/generate-invoice",
        &owner,
        Some(json!({ "milestone_ids": [371] })),
    )
    .await;
    assert_eq!(
        m2_st,
        StatusCode::OK,
        "rebilling voided milestone failed: {:?}",
        m2_inv
    );
    let m2_inv_id = m2_inv["id"].as_i64().unwrap();

    // Issue and approve full credit note on m2_inv -> milestone stays locked (cannot rebill 371)
    assert_eq!(
        api_json(
            &app,
            "PATCH",
            &format!("/api/v1/organizations/1/documents/{}/status", m2_inv_id),
            &owner,
            Some(json!({ "status": "approved" })),
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        api_json(
            &app,
            "POST",
            &format!(
                "/api/v1/organizations/1/invoices/{}/credit-notes",
                m2_inv_id
            ),
            &owner,
            Some(json!({ "status": "approved", "reason": "Full credit" })),
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        api_json(
            &app,
            "POST",
            "/api/v1/organizations/1/contracts/371/generate-invoice",
            &owner,
            Some(json!({ "milestone_ids": [371] })),
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
}
