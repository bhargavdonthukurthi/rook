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

async fn setup_test_app() -> (AppState, i64, i64, i64, String) {
    let db_path = std::env::temp_dir().join(format!("test_proj_sub_{}.db", uuid::Uuid::new_v4()));
    let db = Builder::new_local(db_path.to_str().unwrap())
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();

    migrate(&conn).await.unwrap();

    // Create user 1 (owner)
    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin) VALUES (1, 'owner_user', 'owner@example.com', 'Owner User', 'hash', 0)",
        (),
    )
    .await
    .unwrap();

    // Create org 1
    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency, status, created_by_user_id) VALUES (1, 'test-corp', 'Test Corp', '₹', 'active', 1)",
        (),
    )
    .await
    .unwrap();

    // Add user 1 as owner of org 1
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 1, 'owner')",
        (),
    )
    .await
    .unwrap();

    // Enable modules: clients, projects, quotes, invoices, timesheets, expenses
    for m in &[
        "clients",
        "projects",
        "quotes",
        "invoices",
        "timesheets",
        "expenses",
    ] {
        conn.execute(
            &format!(
                "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (1, '{}', 1)",
                m
            ),
            (),
        )
        .await
        .unwrap();
    }

    // Seed client 1
    conn.execute(
        "INSERT INTO clients (id, org_id, name, email, status) VALUES (1, 1, 'Acme Corp', 'acme@example.com', 'Active')",
        (),
    )
    .await
    .unwrap();

    // Seed project 1
    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, contract_value, contract_value_minor, status, start_date) \
         VALUES (1, 1, 1, 'Project Alpha', 10000.0, 1000000, 'Active', '2026-01-01')",
        (),
    )
    .await
    .unwrap();

    let cfg = Config {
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
        Arc::new(cfg),
        Arc::new(ObjectStorage::new(None)),
    );

    let token = create_token("1");
    (state, 1, 1, 1, token)
}

#[tokio::test]
async fn test_client_overview() {
    let (state, org_id, client_id, project_id, token) = setup_test_app().await;
    let router = create_router(state.clone());

    // Seed quote and invoice for client
    state.execute(
        "INSERT INTO documents (org_id, client_id, project_id, kind, reference, currency, status, total, total_minor, balance_due_minor) \
         VALUES (1, 1, 1, 'quote', 'Q-001', '₹', 'approved', 5000.0, 500000, 0)",
        (),
    )
    .await
    .unwrap();

    state.execute(
        "INSERT INTO documents (org_id, client_id, project_id, kind, reference, currency, status, total, total_minor, balance_due_minor) \
         VALUES (1, 1, 1, 'invoice', 'INV-001', '₹', 'sent', 10000.0, 1000000, 1000000)",
        (),
    )
    .await
    .unwrap();

    let req = Request::get(format!(
        "/api/v1/organizations/{}/clients/{}/overview",
        org_id, client_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();

    let resp = router.oneshot(req).await.unwrap();
    let (status, json) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);

    assert_eq!(json["client"]["id"], client_id);
    assert_eq!(json["client"]["name"], "Acme Corp");

    let projects = json["projects"].as_array().expect("projects array");
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0]["id"], project_id);

    let docs = json["documents"].as_array().expect("documents array");
    assert_eq!(docs.len(), 2);
}

#[tokio::test]
async fn test_milestones_crud_and_lifecycle() {
    let (state, org_id, _client_id, project_id, token) = setup_test_app().await;
    let router = create_router(state.clone());

    // 1. Create milestone
    let req = Request::post(format!(
        "/api/v1/organizations/{}/projects/{}/milestones",
        org_id, project_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .header("content-type", "application/json")
    .body(Body::from(
        json!({
            "title": "Phase 1 Foundation",
            "billing_percentage": 50.0,
            "amount": 5000.0,
            "status": "Pending"
        })
        .to_string(),
    ))
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    let (status, m_json) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    let milestone_id = m_json["id"].as_i64().expect("milestone id");
    assert_eq!(m_json["title"], "Phase 1 Foundation");
    assert_eq!(m_json["amount_minor"], 500000);

    // 2. List milestones
    let req = Request::get(format!(
        "/api/v1/organizations/{}/projects/{}/milestones",
        org_id, project_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    let (status, list) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list.as_array().unwrap().len(), 1);

    // 3. Update milestone
    let req = Request::put(format!(
        "/api/v1/organizations/{}/projects/{}/milestones/{}",
        org_id, project_id, milestone_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .header("content-type", "application/json")
    .body(Body::from(
        json!({
            "title": "Phase 1 Foundation Updated",
            "billing_percentage": 60.0,
            "amount": 6000.0,
            "status": "Completed"
        })
        .to_string(),
    ))
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    let (status, updated) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated["title"], "Phase 1 Foundation Updated");
    assert_eq!(updated["amount_minor"], 600000);

    // 4. Archive before deleting via the project subresource.
    let archive = Request::post(format!(
        "/api/v1/organizations/{}/project-record-archives/milestones/{}/archive",
        org_id, milestone_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();
    assert_eq!(
        router.clone().oneshot(archive).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    let req = Request::delete(format!(
        "/api/v1/organizations/{}/projects/{}/milestones/{}",
        org_id, project_id, milestone_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::NO_CONTENT);

    // 5. Create another milestone and delete via standalone /milestones/{id}
    let req = Request::post(format!(
        "/api/v1/organizations/{}/projects/{}/milestones",
        org_id, project_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .header("content-type", "application/json")
    .body(Body::from(
        json!({
            "title": "Phase 2 Framing",
            "billing_percentage": 40.0,
            "amount": 4000.0
        })
        .to_string(),
    ))
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    let (_, m2_json) = read_json(resp).await;
    let m2_id = m2_json["id"].as_i64().unwrap();

    let archive = Request::post(format!(
        "/api/v1/organizations/{}/project-record-archives/milestones/{}/archive",
        org_id, m2_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();
    assert_eq!(
        router.clone().oneshot(archive).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    let req = Request::delete(format!(
        "/api/v1/organizations/{}/milestones/{}",
        org_id, m2_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn test_expenses_crud_and_lifecycle() {
    let (state, org_id, _client_id, project_id, token) = setup_test_app().await;
    let router = create_router(state.clone());

    // 1. Create expense
    let req = Request::post(format!(
        "/api/v1/organizations/{}/projects/{}/expenses",
        org_id, project_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .header("content-type", "application/json")
    .body(Body::from(
        json!({
            "type": "Material",
            "description": "Cement and steel",
            "amount": 1500.0,
            "date_logged": "2026-01-05"
        })
        .to_string(),
    ))
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    let (status, exp_json) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    let exp_id = exp_json["id"].as_i64().expect("expense id");
    assert_eq!(exp_json["type"], "Material");
    assert_eq!(exp_json["amount_minor"], 150000);

    // 2. List expenses
    let req = Request::get(format!(
        "/api/v1/organizations/{}/projects/{}/expenses",
        org_id, project_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    let (status, list) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list.as_array().unwrap().len(), 1);

    // 3. Update expense
    let req = Request::put(format!(
        "/api/v1/organizations/{}/projects/{}/expenses/{}",
        org_id, project_id, exp_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .header("content-type", "application/json")
    .body(Body::from(
        json!({
            "type": "Equipment",
            "description": "Concrete mixer rental",
            "amount": 2000.0,
            "date_logged": "2026-01-06"
        })
        .to_string(),
    ))
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    let (status, updated) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated["type"], "Equipment");
    assert_eq!(updated["amount_minor"], 200000);

    // 4. Archived expenses remain protected financial history.
    let archive = Request::post(format!(
        "/api/v1/organizations/{}/project-record-archives/expenses/{}/archive",
        org_id, exp_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();
    assert_eq!(
        router.clone().oneshot(archive).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    let req = Request::delete(format!(
        "/api/v1/organizations/{}/projects/{}/expenses/{}",
        org_id, project_id, exp_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::CONFLICT);

    // 5. Create another expense and delete via standalone /expenses/{id}
    let req = Request::post(format!(
        "/api/v1/organizations/{}/projects/{}/expenses",
        org_id, project_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .header("content-type", "application/json")
    .body(Body::from(
        json!({
            "type": "Travel",
            "amount": 300.0,
            "description": "Site visit travel"
        })
        .to_string(),
    ))
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    let (_, exp2) = read_json(resp).await;
    let exp2_id = exp2["id"].as_i64().unwrap();

    let archive = Request::post(format!(
        "/api/v1/organizations/{}/project-record-archives/expenses/{}/archive",
        org_id, exp2_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();
    assert_eq!(
        router.clone().oneshot(archive).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    let req = Request::delete(format!(
        "/api/v1/organizations/{}/expenses/{}",
        org_id, exp2_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_project_and_portfolio_profitability() {
    let (state, org_id, _client_id, project_id, token) = setup_test_app().await;
    let router = create_router(state.clone());

    // 1. Add direct expenses: Material = 2000.0
    state.execute(
        "INSERT INTO project_expenses (project_id, type, amount, amount_minor, date_logged, meta_json) \
         VALUES (1, 'Material', 2000.0, 200000, '2026-01-01', '{}')",
        (),
    )
    .await
    .unwrap();

    // 2. Add timesheet: 8 hours @ 50 = 400 cost
    state.execute(
        "INSERT INTO timesheets (org_id, project_id, employee_id, work_date, regular_hours, overtime_hours, total_hours, cost_amount_minor, billable_amount_minor, status, is_billable) \
         VALUES (1, 1, 1, '2026-01-02', 8.0, 0.0, 8.0, 40000, 80000, 'APPROVED', 1)",
        (),
    )
    .await
    .unwrap();

    // 3. Add invoice: 8000.0
    state.execute(
        "INSERT INTO documents (id, org_id, client_id, project_id, kind, reference, currency, status, total, total_minor, balance_due_minor) \
         VALUES (10, 1, 1, 1, 'invoice', 'INV-100', '₹', 'sent', 8000.0, 800000, 0)",
        (),
    )
    .await
    .unwrap();

    // 4. Add payment on invoice: 8000.0
    state.execute(
        "INSERT INTO invoice_payments (org_id, invoice_id, amount, amount_minor, payment_date, method) \
         VALUES (1, 10, 8000.0, 800000, '2026-01-03', 'bank_transfer')",
        (),
    )
    .await
    .unwrap();

    // Query single project profitability
    let req = Request::get(format!(
        "/api/v1/organizations/{}/projects/{}/profitability",
        org_id, project_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    let (status, prof) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);

    assert_eq!(prof["project_id"], project_id);
    assert_eq!(prof["revenue"], 8000.0);
    assert_eq!(prof["revenue_minor"], 800000);
    // Cost: 2000 (material) + 400 (timesheet) = 2400
    assert_eq!(prof["cost"], 2400.0);
    assert_eq!(prof["cost_minor"], 240000);
    assert_eq!(prof["profit"], 5600.0);
    assert_eq!(prof["profit_minor"], 560000);
    assert_eq!(prof["cash_collected"], 8000.0);
    assert_eq!(prof["gross_margin_percent"], 70.0); // 5600 / 8000 * 100 = 70%

    // Query portfolio profitability summary
    let req = Request::get(format!(
        "/api/v1/organizations/{}/projects/profitability-summary",
        org_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();

    let resp = router.oneshot(req).await.unwrap();
    let (status, summary) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);

    assert_eq!(summary["total_projects"], 1);
    assert_eq!(summary["portfolio_revenue"], 8000.0);
    assert_eq!(summary["portfolio_cost"], 2400.0);
    assert_eq!(summary["portfolio_profit"], 5600.0);
}

#[tokio::test]
async fn archived_milestones_cannot_be_billed_until_restored() {
    let (state, org_id, client_id, project_id, token) = setup_test_app().await;
    let conn = state.conn().unwrap();
    let milestone = rust_api::db::milestones::save_milestone(
        &conn,
        org_id,
        project_id,
        rust_api::db::milestones::MilestonePayload {
            title: "Archive billing test".into(),
            billing_percentage: 10.0,
            amount: 100.0,
            status: Some("Approved".into()),
            invoice_id: None,
            meta_json: json!({}),
        },
        None,
        1,
    )
    .await
    .unwrap();
    let id = milestone["id"].as_i64().unwrap();
    let router = create_router(state.clone());
    let archive = Request::post(format!(
        "/api/v1/organizations/{org_id}/project-record-archives/milestones/{id}/archive"
    ))
    .header("authorization", format!("Bearer {token}"))
    .body(Body::empty())
    .unwrap();
    assert_eq!(
        router.clone().oneshot(archive).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    assert!(
        rust_api::db::milestones::list_by_project(&conn, project_id)
            .await
            .unwrap()
            .iter()
            .all(|r| r["id"] != id)
    );
    let invoice = rust_api::db::documents::DocumentPayload {
        kind: "invoice".into(),
        client_id: Some(client_id),
        project_id: Some(project_id),
        ..Default::default()
    };
    let result = rust_api::db::workflows::create_milestone_invoice(
        &conn, org_id, 1, project_id, id, invoice,
    )
    .await;
    assert!(matches!(
        result,
        Err(rust_api::error::AppError::ResourceNotFound)
    ));
    let restore = Request::post(format!(
        "/api/v1/organizations/{org_id}/project-record-archives/milestones/{id}/restore"
    ))
    .header("authorization", format!("Bearer {token}"))
    .body(Body::empty())
    .unwrap();
    assert_eq!(
        router.oneshot(restore).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    assert!(
        rust_api::db::milestones::list_by_project(&conn, project_id)
            .await
            .unwrap()
            .iter()
            .any(|r| r["id"] == id)
    );
}
