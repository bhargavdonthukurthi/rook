use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use jsonwebtoken::{EncodingKey, Header, encode};
use libsql::Builder;
use rust_api::{
    auth::Claims, config::Config, migrations::migrate, routes::create_router, state::AppState,
    storage::ObjectStorage,
};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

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

async fn read_json(resp: axum::response::Response) -> (StatusCode, Value) {
    let status = resp.status();
    let body = resp
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes()
        .to_vec();
    let json: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    (status, json)
}

async fn setup_contracts_test_app() -> (AppState, i64, i64, String) {
    let db_path = std::env::temp_dir().join(format!("test_contracts_{}.db", uuid::Uuid::new_v4()));
    let db = Builder::new_local(db_path.to_str().unwrap())
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();

    migrate(&conn).await.unwrap();

    // 1. Create user
    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin) VALUES (1, 'contract_user', 'user@example.com', 'Contract User', 'hash', 0)",
        (),
    )
    .await
    .unwrap();

    // 2. Create organization
    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency, status, created_by_user_id) VALUES (1, 'contract-corp', 'Contract Corp', '₹', 'active', 1)",
        (),
    )
    .await
    .unwrap();

    // 3. Add user as owner
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 1, 'owner')",
        (),
    )
    .await
    .unwrap();

    // 4. Enable modules
    for m in &["projects", "invoices", "clients", "dashboard"] {
        conn.execute(
            "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (1, ?, 1)",
            [libsql::Value::Text(m.to_string())],
        )
        .await
        .unwrap();
    }

    // 5. Create client
    conn.execute(
        "INSERT INTO clients (id, org_id, name, email) VALUES (1, 1, 'General Contractor Inc', 'gc@example.com')",
        (),
    )
    .await
    .unwrap();

    // 6. Create project
    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, status, start_date) VALUES (1, 1, 1, 'Metro Station Project', 'Active', '2026-01-01')",
        (),
    )
    .await
    .unwrap();

    // 7. Create contract
    conn.execute(
        "INSERT INTO contracts (id, org_id, project_id, client_id, contract_number, title, original_value_minor, revised_value_minor, currency, retention_percent, status, start_date) \
         VALUES (1, 1, 1, 1, 'CTR-METRO-001', 'Civil Works Contract', 10000000, 10000000, '₹', 10.0, 'ACTIVE', '2026-01-01')",
        (),
    )
    .await
    .unwrap();

    // 8. Create contract item
    conn.execute(
        "INSERT INTO contract_items (id, org_id, contract_id, item_number, description, unit_rate_minor, quantity, total_amount_minor, billed_amount_minor, progress_percent, status) \
         VALUES (1, 1, 1, '01', 'Foundation Works', 5000000, 1.0, 5000000, 0, 50.0, 'IN_PROGRESS')",
        (),
    )
    .await
    .unwrap();

    // 9. Create employee
    conn.execute(
        "INSERT INTO employees (id, org_id, name, email, department, role, status) VALUES (1, 1, 'John Engineer', 'john@example.com', 'Engineering', 'Site Engineer', 'ACTIVE')",
        (),
    )
    .await
    .unwrap();

    // 10. Create approved billable timesheet
    conn.execute(
        "INSERT INTO timesheets (id, org_id, employee_id, project_id, contract_id, work_date, total_hours, regular_hours, billing_rate_minor, billable_amount_minor, status, is_billable) \
         VALUES (1, 1, 1, 1, 1, '2026-01-15', 8.0, 8.0, 100000, 800000, 'APPROVED', 1)",
        (),
    )
    .await
    .unwrap();

    // 11. Create project milestone
    conn.execute(
        "INSERT INTO project_milestones (id, project_id, contract_id, title, amount_minor, billing_percentage, status) \
         VALUES (1, 1, 1, 'Milestone 1: Ground Clearing', 200000, 100.0, 'Completed')",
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

    let state = AppState::new(
        Arc::new(db),
        Arc::new(config),
        Arc::new(ObjectStorage::new(None)),
    );

    let token = create_token("1");
    (state, 1, 1, token)
}

#[tokio::test]
async fn test_change_orders_crud_and_duplicate_validation() {
    let (state, _, _, token) = setup_contracts_test_app().await;
    let app = create_router(state);

    // 1. Create change order
    let co_payload = json!({
        "change_order_number": "CO-001",
        "title": "Additional Deep Excavation",
        "description": "Extra depth required due to water table",
        "amount_minor": 1500000,
        "time_extension_days": 14,
        "status": "DRAFT"
    });

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/contracts/1/change-orders")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&co_payload).unwrap()))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["change_order_number"], "CO-001");
    assert_eq!(body["amount_minor"], 1500000);
    assert_eq!(body["amount"], 15000.0);
    let co_id = body["id"].as_i64().expect("expected id");

    // 2. Duplicate change order number rejection -> 400 Bad Request
    let dup_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/contracts/1/change-orders")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&co_payload).unwrap()))
        .unwrap();

    let resp = app.clone().oneshot(dup_req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["detail"].as_str().unwrap().contains("already exists"));

    // 3. List change orders
    let list_req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/contracts/1/change-orders")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let resp = app.clone().oneshot(list_req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    let list = body.as_array().unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0]["change_order_number"], "CO-001");

    // 4. Update change order
    let update_payload = json!({
        "change_order_number": "CO-001",
        "title": "Additional Deep Excavation (Revised)",
        "amount_minor": 1800000,
        "time_extension_days": 21,
        "status": "DRAFT"
    });

    let req = Request::builder()
        .method("PUT")
        .uri(format!(
            "/api/v1/organizations/1/contracts/1/change-orders/{}",
            co_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&update_payload).unwrap()))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["title"], "Additional Deep Excavation (Revised)");
    assert_eq!(body["amount_minor"], 1800000);

    // 5. Archive before deleting an unprocessed change order.
    let archive = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/contract-record-archives/changes/{}/archive",
            co_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(archive).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    let del_req = Request::builder()
        .method("DELETE")
        .uri(format!(
            "/api/v1/organizations/1/contracts/1/change-orders/{}",
            co_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let resp = app.oneshot(del_req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "ok");
}

#[tokio::test]
async fn test_change_order_status_lifecycle_and_revised_contract_value() {
    let (state, _, _, token) = setup_contracts_test_app().await;
    let app = create_router(state);

    // 1. Create CO
    let co_payload = json!({
        "change_order_number": "CO-APPROVED-01",
        "title": "Piling Reinforcement",
        "amount_minor": 2000000,
        "time_extension_days": 10,
        "status": "DRAFT"
    });

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/contracts/1/change-orders")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&co_payload).unwrap()))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    let co_id = body["id"].as_i64().unwrap();

    // 2. Submit CO: DRAFT -> SUBMITTED
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/contracts/1/change-orders/{}/status",
            co_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({ "status": "SUBMITTED" })).unwrap(),
        ))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "SUBMITTED");

    // 3. Approve CO: SUBMITTED -> APPROVED
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/contracts/1/change-orders/{}/status",
            co_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({ "status": "APPROVED" })).unwrap(),
        ))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "APPROVED");
    assert!(body["approved_date"].is_string());

    // 4. Verify contract revised_value_minor increased (10000000 + 2000000 = 12000000)
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/contracts/1")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["original_value_minor"], 10000000);
    assert_eq!(body["revised_value_minor"], 12000000);

    // 5. Archived approved change orders remain protected.
    let archive = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/contract-record-archives/changes/{}/archive",
            co_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(archive).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    let req = Request::builder()
        .method("DELETE")
        .uri(format!(
            "/api/v1/organizations/1/contracts/1/change-orders/{}",
            co_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(body["detail"].as_str().unwrap().contains("history"));
    let restore = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/contract-record-archives/changes/{}/restore",
            co_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(restore).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );

    // 6. Transition APPROVED -> CANCELLED
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/contracts/1/change-orders/{}/status",
            co_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({ "status": "CANCELLED" })).unwrap(),
        ))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "CANCELLED");

    // 7. Verify contract revised_value_minor rolled back to original 10000000
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/contracts/1")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["revised_value_minor"], 10000000);
}

#[tokio::test]
async fn test_unbilled_work_and_contract_invoice_generation() {
    let (state, _, _, token) = setup_contracts_test_app().await;
    let app = create_router(state);

    // 1. Get unbilled work (default FIXED_PRICE contract uses MILESTONES single source)
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/contracts/1/unbilled-work")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);

    assert_eq!(body["unbilled_timesheets"].as_array().unwrap().len(), 0);
    assert_eq!(body["unbilled_milestones"].as_array().unwrap().len(), 1);
    assert_eq!(body["unbilled_sov_items"].as_array().unwrap().len(), 0);

    // Mixing milestones and SOV items in a lump-sum contract is blocked
    let mixed_payload = json!({
        "milestone_ids": [1],
        "contract_item_ids": [1],
        "item_progress_percentages": { "1": 50.0 },
        "apply_retention": true,
    });
    let mix_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/contracts/1/generate-invoice")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&mixed_payload).unwrap()))
        .unwrap();
    let mix_resp = app.clone().oneshot(mix_req).await.unwrap();
    assert_eq!(mix_resp.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // Billing timesheets on a lump-sum contract is blocked
    let lump_ts_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/contracts/1/generate-invoice")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({ "timesheet_ids": [1], "apply_retention": true })).unwrap(),
        ))
        .unwrap();
    let lump_ts_resp = app.clone().oneshot(lump_ts_req).await.unwrap();
    assert_eq!(lump_ts_resp.status(), StatusCode::CONFLICT);

    // 2. Generate contract invoice from MILESTONES (single source)
    let gen_payload = json!({
        "milestone_ids": [1],
        "apply_retention": true,
        "notes": "First progress billing"
    });

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/contracts/1/generate-invoice")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&gen_payload).unwrap()))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["kind"], "invoice");
    assert_eq!(body["status"], "draft");
    assert!(body["total_minor"].as_i64().unwrap() > 0);
    assert_eq!(body["retention_percent"], 10.0);
    assert!(body["retention_amount_minor"].as_i64().unwrap() > 0);

    // Switching lump-sum billing source to SOV after milestone billing is rejected
    let switch_payload = json!({
        "project_id": 1,
        "contract_number": "CON-2026-001",
        "title": "Main Construction Agreement",
        "billing_model": "FIXED_PRICE",
        "lump_sum_billing_source": "SOV",
        "original_value_minor": 10000000,
        "retention_percent": 10.0,
        "start_date": "2026-01-01"
    });
    let switch_req = Request::builder()
        .method("PUT")
        .uri("/api/v1/organizations/1/contracts/1")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&switch_payload).unwrap()))
        .unwrap();
    let switch_resp = app.clone().oneshot(switch_req).await.unwrap();
    assert_eq!(switch_resp.status(), StatusCode::CONFLICT);

    // 3. Attempt duplicate billing -> 409 Conflict
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/contracts/1/generate-invoice")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&gen_payload).unwrap()))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(
        body["detail"]
            .as_str()
            .unwrap()
            .contains("already invoiced")
    );
}

#[tokio::test]
async fn archived_contracts_cannot_be_used_for_billing_and_keep_linked_history() {
    let (state, _, _, token) = setup_contracts_test_app().await;
    let app = create_router(state.clone());
    let request = |method: &str, path: &str| {
        Request::builder()
            .method(method)
            .uri(path)
            .header("Authorization", format!("Bearer {}", token))
            .body(Body::empty())
            .unwrap()
    };
    let archive = request(
        "POST",
        "/api/v1/organizations/1/contract-record-archives/contracts/1/archive",
    );
    assert_eq!(
        app.clone().oneshot(archive).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    let conn = state.conn().unwrap();
    assert!(matches!(
        rust_api::db::contracts::get_unbilled_work(&conn, 1, 1).await,
        Err(rust_api::error::AppError::Conflict(_))
    ));
    let delete = request(
        "DELETE",
        "/api/v1/organizations/1/contract-record-archives/contracts/1",
    );
    assert_eq!(
        app.clone().oneshot(delete).await.unwrap().status(),
        StatusCode::CONFLICT
    );
    let restore = request(
        "POST",
        "/api/v1/organizations/1/contract-record-archives/contracts/1/restore",
    );
    assert_eq!(
        app.oneshot(restore).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    assert!(
        rust_api::db::contracts::get_unbilled_work(&conn, 1, 1)
            .await
            .is_ok()
    );
}
