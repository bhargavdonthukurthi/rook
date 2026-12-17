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
use rust_api::migrations::{migrate, migrate_down_78};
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

async fn setup_phase2_app() -> (AppState, String) {
    let db_path = std::env::temp_dir().join(format!("test_phase2_{}.db", uuid::Uuid::new_v4()));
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

    // Owner (1), Member (2), Viewer (3), Cashier (4), Other Org Owner (99)
    for (uid, uname, email, role) in [
        (1i64, "owner", "owner@test.com", "owner"),
        (2i64, "member", "member@test.com", "member"),
        (3i64, "viewer", "viewer@test.com", "viewer"),
        (4i64, "cashier", "cashier@test.com", "cashier"),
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
                 VALUES (1, 'uae-sub', 'UAE Subcontractor LLC', 'AED', 'active', '{\"features\":{\"milestone_billing\":true}}', 1)",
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
        "INSERT INTO projects (id, org_id, client_id, name, currency, contract_value, contract_value_minor, status, start_date)
         VALUES (100, 1, 10, 'Phase 2 Tower', 'AED', 10000.0, 1000000, 'Active', '2026-04-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO contracts (id, org_id, project_id, client_id, contract_number, title, contract_type, billing_model, original_value_minor, revised_value_minor, currency, retention_percent, retention_percent_milli, tax_percent_milli, lump_sum_billing_source, status, start_date)
         VALUES (100, 1, 100, 10, 'CON-100', 'Tower Works', 'CLIENT', 'LUMP_SUM', 1000000, 1000000, 'AED', 10.0, 10000, 5000, 'MILESTONES', 'ACTIVE', '2026-04-01')",
        (),
    )
    .await
    .unwrap();

    (state, create_access_token("1", &secret))
}

#[tokio::test]
async fn test_simple_budget_labour_integer_math_and_client_site_costs() {
    let (state, owner_token) = setup_phase2_app().await;
    let app = create_router(state.clone());

    // 1. Add labour by trade: 4 electricians * 160.5 hours (160_500 milli) * 25.00 AED/h (2_500 minor)
    // = (4 * 160_500 * 2_500) / 1000 = 1_605_000 fils (AED 16,050.00)
    let r_lab = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/projects/100/budget/lines")
                .header("Authorization", format!("Bearer {}", owner_token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "line_type": "LABOUR",
                        "trade": "Electrician",
                        "headcount": 4,
                        "planned_hours_milli": 160_500,
                        "cost_rate_minor": 2_500
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let (st1, b1) = read_json(r_lab).await;
    assert_eq!(st1, StatusCode::OK);
    assert_eq!(b1["summary"]["labour_cost_minor"], 1_605_000);
    assert_eq!(b1["summary"]["original_cost_minor"], 1_605_000);
    assert_eq!(b1["summary"]["revised_cost_minor"], 1_605_000);

    // 2. Rounding half-away-from-zero check: 1 * 500 milli (0.5h) * 1 minor = 500/1000 -> 1 minor
    let r_round = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/projects/100/budget/lines")
                .header("Authorization", format!("Bearer {}", owner_token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "line_type": "LABOUR",
                        "trade": "Tester",
                        "headcount": 1,
                        "planned_hours_milli": 500,
                        "cost_rate_minor": 1
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let (st_r, b_r) = read_json(r_round).await;
    assert_eq!(st_r, StatusCode::OK);
    let round_line_id = b_r["saved_line_id"].as_i64().unwrap();
    assert_eq!(b_r["summary"]["labour_cost_minor"], 1_605_001);

    // Delete tester line so subsequent math stays clean
    let del_r = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!(
                    "/api/v1/organizations/1/projects/100/budget/lines/{}",
                    round_line_id
                ))
                .header("Authorization", format!("Bearer {}", owner_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read_json(del_r).await.0, StatusCode::OK);

    // 3. Site costs: Transport provided by OUR_COMPANY (AED 500.00 = 50_000) + Accommodation provided by CLIENT (forced 0 cost!)
    let r_site1 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/projects/100/budget/lines")
                .header("Authorization", format!("Bearer {}", owner_token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "line_type": "SITE_COST",
                        "description": "Transport",
                        "provided_by": "OUR_COMPANY",
                        "cost_rate_minor": 50_000
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read_json(r_site1).await.0, StatusCode::OK);

    let r_site2 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/projects/100/budget/lines")
                .header("Authorization", format!("Bearer {}", owner_token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "line_type": "SITE_COST",
                        "description": "Accommodation",
                        "provided_by": "CLIENT",
                        "cost_rate_minor": 99_900
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let (st2, b2) = read_json(r_site2).await;
    assert_eq!(st2, StatusCode::OK);
    assert_eq!(b2["summary"]["labour_cost_minor"], 1_605_000);
    assert_eq!(b2["summary"]["site_cost_minor"], 50_000);
    assert_eq!(b2["summary"]["client_supplied_count"], 1);
    assert_eq!(b2["summary"]["original_cost_minor"], 1_655_000);
    assert_eq!(b2["summary"]["revised_cost_minor"], 1_655_000);

    // 4. Reject invalid negative hours
    let r_neg = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/projects/100/budget/lines")
                .header("Authorization", format!("Bearer {}", owner_token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "line_type": "LABOUR",
                        "trade": "Helper",
                        "headcount": 1,
                        "planned_hours_milli": -1000,
                        "cost_rate_minor": 1000
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read_json(r_neg).await.0, StatusCode::UNPROCESSABLE_ENTITY);

    // 5. Migration 78 rollback & forward migration preserve pre-existing rows
    let conn = state.conn().unwrap();
    migrate_down_78(&conn).await.unwrap();
    migrate(&conn).await.unwrap();
    let proj_after = rust_api::db::projects::find_by_id(&conn, 1, 100)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(proj_after["name"], "Phase 2 Tower");
}

#[tokio::test]
async fn test_variations_approval_gating_single_apply_reversal_and_negative() {
    let (state, owner_token) = setup_phase2_app().await;
    let app = create_router(state.clone());

    // Seed initial budget of 500,000 fils (AED 5,000)
    let r_seed = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/projects/100/budget/lines")
                .header("Authorization", format!("Bearer {}", owner_token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "line_type": "LABOUR",
                        "trade": "Mason",
                        "headcount": 2,
                        "planned_hours_milli": 100_000,
                        "cost_rate_minor": 2_500
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read_json(r_seed).await.0, StatusCode::OK);

    // 1. Direct POST with status APPROVED must be rejected 422
    let r_direct = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/contracts/100/change-orders")
                .header("Authorization", format!("Bearer {}", owner_token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "change_order_number": "CO-BYPASS",
                        "title": "Bypass attempt",
                        "amount_minor": 100_000,
                        "budget_delta_minor": 50_000,
                        "status": "APPROVED"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        read_json(r_direct).await.0,
        StatusCode::UNPROCESSABLE_ENTITY
    );

    // 2. Create DRAFT CO-01 (+300,000 contract, +120,000 budget) -> must NOT change contract or budget
    let r_co1 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/contracts/100/change-orders")
                .header("Authorization", format!("Bearer {}", owner_token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "change_order_number": "CO-01",
                        "title": "Extra Shaft Crew",
                        "amount_minor": 300_000,
                        "budget_delta_minor": 120_000,
                        "status": "DRAFT"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let (s_co1, co1_body) = read_json(r_co1).await;
    assert_eq!(s_co1, StatusCode::OK);
    let co1_id = co1_body["id"].as_i64().unwrap();
    assert_eq!(co1_body["applied_to_totals"], false);

    // Transition DRAFT -> SUBMITTED -> REJECTED -> DRAFT: still zero impact!
    for next_st in ["SUBMITTED", "REJECTED", "DRAFT"] {
        let r = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/organizations/1/contracts/100/change-orders/{}/status",
                        co1_id
                    ))
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(json!({ "status": next_st }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(read_json(r).await.0, StatusCode::OK);
    }

    let c_before = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/organizations/1/contracts/100")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    let b_before = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/organizations/1/projects/100/budget")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    assert_eq!(c_before["revised_value_minor"], 1_000_000);
    assert_eq!(b_before["summary"]["revised_cost_minor"], 500_000);

    // 3. Approve CO-01 twice -> atomically applies ONCE (+300,000 contract, +120,000 budget)
    for _ in 0..2 {
        let r = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/organizations/1/contracts/100/change-orders/{}/status",
                        co1_id
                    ))
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(json!({ "status": "APPROVED" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st, body) = read_json(r).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(body["applied_to_totals"], true);
    }
    let c_app = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/organizations/1/contracts/100")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    let b_app = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/organizations/1/projects/100/budget")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    assert_eq!(c_app["revised_value_minor"], 1_300_000);
    assert_eq!(b_app["summary"]["original_cost_minor"], 500_000);
    assert_eq!(b_app["summary"]["approved_variation_delta_minor"], 120_000);
    assert_eq!(b_app["summary"]["revised_cost_minor"], 620_000);

    // 4. Create and approve a NEGATIVE variation CO-02 (-100,000 contract, -40,000 budget)
    let r_co2 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/contracts/100/change-orders")
                .header("Authorization", format!("Bearer {}", owner_token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "change_order_number": "CO-02",
                        "title": "Descope West Wing",
                        "amount_minor": -100_000,
                        "budget_delta_minor": -40_000,
                        "status": "SUBMITTED"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let co2_id = read_json(r_co2).await.1["id"].as_i64().unwrap();
    let r_co2_app = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/contracts/100/change-orders/{}/status",
                    co2_id
                ))
                .header("Authorization", format!("Bearer {}", owner_token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({ "status": "APPROVED" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read_json(r_co2_app).await.0, StatusCode::OK);

    let c_neg = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/organizations/1/contracts/100")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    let b_neg = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/organizations/1/projects/100/budget")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    assert_eq!(c_neg["revised_value_minor"], 1_200_000);
    assert_eq!(b_neg["summary"]["revised_cost_minor"], 580_000);

    // 5. Reverse / cancel CO-01 twice -> atomically reverses ONCE; CO-02 (-100k / -40k) stays applied!
    for _ in 0..2 {
        let r_rev = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/organizations/1/contracts/100/change-orders/{}/status",
                        co1_id
                    ))
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(json!({ "status": "CANCELLED" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let (st, body) = read_json(r_rev).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(body["status"], "CANCELLED");
        assert_eq!(body["applied_to_totals"], false);
        assert!(body["reversed_at"].is_string());
    }
    let c_rev = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/organizations/1/contracts/100")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    let b_rev = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/organizations/1/projects/100/budget")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    assert_eq!(c_rev["revised_value_minor"], 900_000);
    assert_eq!(b_rev["summary"]["revised_cost_minor"], 460_000);

    // Re-approving a CANCELLED CO must fail (400)
    let r_reapp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/contracts/100/change-orders/{}/status",
                    co1_id
                ))
                .header("Authorization", format!("Bearer {}", owner_token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({ "status": "APPROVED" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read_json(r_reapp).await.0, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn test_revised_contract_value_flows_into_invoice_limits_milestones_and_sov() {
    let (state, owner_token) = setup_phase2_app().await;
    let app = create_router(state.clone());
    let conn = state.conn().unwrap();

    // Part A: MILESTONES contract 100 (original 1_000_000) -> bill 100% via MS 1 -> block further invoices -> approve +250k CO -> bill MS 2 -> block again
    conn.execute(
        "INSERT INTO project_milestones (id, project_id, contract_id, title, amount_minor, status)
         VALUES (1, 100, 100, 'Main Works', 1000000, 'Approved')",
        (),
    )
    .await
    .unwrap();
    let inv1 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/contracts/100/generate-invoice")
                .header("Authorization", format!("Bearer {}", owner_token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({ "milestone_ids": [1] }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read_json(inv1).await.0, StatusCode::OK);

    // Already 100% billed -> direct document or milestone invoice rejected 409
    let inv_over = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/documents")
                .header("Authorization", format!("Bearer {}", owner_token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "kind": "invoice",
                        "client_id": 10,
                        "project_id": 100,
                        "contract_id": 100,
                        "currency": "AED",
                        "status": "draft",
                        "items": [{ "description": "Extra", "quantity": 1.0, "unit_price": 1000.0, "type": "standard" }]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read_json(inv_over).await.0, StatusCode::CONFLICT);

    // Create +250,000 CO as DRAFT -> still blocked 409
    let co_ms = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/contracts/100/change-orders")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({
                            "change_order_number": "CO-MS-1",
                            "title": "Variation Scope",
                            "amount_minor": 250_000,
                            "status": "DRAFT"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    let co_ms_id = co_ms["id"].as_i64().unwrap();
    conn.execute(
        "INSERT INTO project_milestones (id, project_id, contract_id, title, amount_minor, status)
         VALUES (2, 100, 100, 'CO-MS-1 Works', 250000, 'Approved')",
        (),
    )
    .await
    .unwrap();
    let inv_before_app = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/contracts/100/generate-invoice")
                .header("Authorization", format!("Bearer {}", owner_token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({ "milestone_ids": [2] }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read_json(inv_before_app).await.0, StatusCode::CONFLICT);

    // Approve CO-MS-1 -> revised_value_minor = 1_250_000 -> billing MS 2 succeeds!
    assert_eq!(
        read_json(
            app.clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!(
                            "/api/v1/organizations/1/contracts/100/change-orders/{}/status",
                            co_ms_id
                        ))
                        .header("Authorization", format!("Bearer {}", owner_token))
                        .header("Content-Type", "application/json")
                        .body(Body::from(json!({ "status": "APPROVED" }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await
        .0,
        StatusCode::OK
    );
    let inv_ms2 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/contracts/100/generate-invoice")
                .header("Authorization", format!("Bearer {}", owner_token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({ "milestone_ids": [2] }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read_json(inv_ms2).await.0, StatusCode::OK);

    // Part B: SOV contract 101 + negative variation check
    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, currency, contract_value, contract_value_minor, status, start_date)
         VALUES (101, 1, 10, 'SOV Tower', 'AED', 10000.0, 1000000, 'Active', '2026-04-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO contracts (id, org_id, project_id, client_id, contract_number, title, contract_type, billing_model, original_value_minor, revised_value_minor, currency, retention_percent, retention_percent_milli, tax_percent_milli, lump_sum_billing_source, status, start_date)
         VALUES (101, 1, 101, 10, 'CON-101', 'SOV Works', 'CLIENT', 'LUMP_SUM', 1000000, 1000000, 'AED', 10.0, 10000, 5000, 'SOV', 'ACTIVE', '2026-04-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO contract_items (id, org_id, contract_id, item_number, description, total_amount_minor, progress_percent)
         VALUES (10, 1, 101, '01', 'Base SOV', 700000, 100.0)",
        (),
    )
    .await
    .unwrap();
    let sov_inv1 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/contracts/101/generate-invoice")
                .header("Authorization", format!("Bearer {}", owner_token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({ "contract_item_ids": [10], "item_progress_percentages": { "10": 100.0 } })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read_json(sov_inv1).await.0, StatusCode::OK);

    // Approve NEGATIVE CO (-350,000 -> revised = 650,000 < 700,000 billed): MUST be rejected 409 saying a credit note is needed!
    let co_neg_too_low = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/contracts/101/change-orders")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({
                            "change_order_number": "CO-SOV-NEG-TOO-LOW",
                            "title": "Excessive Omission",
                            "amount_minor": -350_000,
                            "status": "SUBMITTED"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    let co_neg_too_low_id = co_neg_too_low["id"].as_i64().unwrap();
    let (st_too_low, body_too_low) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/organizations/1/contracts/101/change-orders/{}/status",
                        co_neg_too_low_id
                    ))
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(json!({ "status": "APPROVED" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st_too_low, StatusCode::CONFLICT);
    assert!(
        body_too_low["detail"]
            .as_str()
            .unwrap_or("")
            .to_ascii_lowercase()
            .contains("credit note"),
        "expected credit note message, got: {}",
        body_too_low
    );

    // Approve exact-floor NEGATIVE CO (-300,000 -> revised = 700,000 == 700,000 billed): succeeds, then further SOV item billing MUST be rejected 409!
    let co_neg_sov = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/contracts/101/change-orders")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({
                            "change_order_number": "CO-SOV-NEG",
                            "title": "Omission",
                            "amount_minor": -300_000,
                            "status": "SUBMITTED"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    let co_neg_id = co_neg_sov["id"].as_i64().unwrap();
    assert_eq!(
        read_json(
            app.clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!(
                            "/api/v1/organizations/1/contracts/101/change-orders/{}/status",
                            co_neg_id
                        ))
                        .header("Authorization", format!("Bearer {}", owner_token))
                        .header("Content-Type", "application/json")
                        .body(Body::from(json!({ "status": "APPROVED" }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await
        .0,
        StatusCode::OK
    );
    conn.execute(
        "INSERT INTO contract_items (id, org_id, contract_id, item_number, description, total_amount_minor, progress_percent)
         VALUES (11, 1, 101, '02', 'Extra SOV', 100000, 100.0)",
        (),
    )
    .await
    .unwrap();
    let sov_blocked = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/contracts/101/generate-invoice")
                .header("Authorization", format!("Bearer {}", owner_token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({ "contract_item_ids": [11], "item_progress_percentages": { "11": 100.0 } })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read_json(sov_blocked).await.0, StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_cost_visibility_and_org_permissions_for_budget_and_variations() {
    let (state, owner_token) = setup_phase2_app().await;
    let app = create_router(state.clone());
    let secret = "test_jwt_secret_at_least_32_bytes_long";
    let member_token = create_access_token("2", secret);
    let viewer_token = create_access_token("3", secret);
    let cashier_token = create_access_token("4", secret);
    let foreign_token = create_access_token("99", secret);

    // Owner creates budget line & CO with budget_delta_minor
    let r_line = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/projects/100/budget/lines")
                .header("Authorization", format!("Bearer {}", member_token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "line_type": "LABOUR",
                        "trade": "Painter",
                        "headcount": 2,
                        "planned_hours_milli": 50_000,
                        "cost_rate_minor": 2_000
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let (st_m, b_m) = read_json(r_line).await;
    assert_eq!(st_m, StatusCode::OK);
    let line_id = b_m["saved_line_id"].as_i64().unwrap();

    // Member cannot DELETE budget line (requires manage -> 403 Forbidden)
    let r_del_mem = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!(
                    "/api/v1/organizations/1/projects/100/budget/lines/{}",
                    line_id
                ))
                .header("Authorization", format!("Bearer {}", member_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read_json(r_del_mem).await.0, StatusCode::FORBIDDEN);

    let r_co = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/contracts/100/change-orders")
                .header("Authorization", format!("Bearer {}", owner_token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "change_order_number": "CO-PERM",
                        "title": "Secret Margin Scope",
                        "amount_minor": 200_000,
                        "budget_delta_minor": 90_000,
                        "status": "DRAFT"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read_json(r_co).await.0, StatusCode::OK);

    // Viewer & Cashier refused 403 on budget endpoint & receive redacted project/CO responses
    for denied_tok in [&viewer_token, &cashier_token] {
        let rb = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/organizations/1/projects/100/budget")
                    .header("Authorization", format!("Bearer {}", denied_tok))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(read_json(rb).await.0, StatusCode::FORBIDDEN);
    }

    // Viewer GET /projects/100 omits budget object; GET change-orders omits budget_delta_minor
    let rp_view = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/organizations/1/projects/100")
                    .header("Authorization", format!("Bearer {}", viewer_token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(rp_view.0, StatusCode::OK);
    assert!(rp_view.1.get("budget").is_none());

    let rco_view = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/organizations/1/contracts/100/change-orders")
                    .header("Authorization", format!("Bearer {}", viewer_token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(rco_view.0, StatusCode::OK);
    assert_eq!(rco_view.1[0]["amount_minor"], 200_000);
    assert!(rco_view.1[0]["budget_delta_minor"].is_null());

    // Foreign org user refused 401/403/404 on org 1 budget & change orders
    for uri in [
        "/api/v1/organizations/1/projects/100/budget",
        "/api/v1/organizations/1/contracts/100/change-orders",
    ] {
        let rf = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(uri)
                    .header("Authorization", format!("Bearer {}", foreign_token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(matches!(
            rf.status(),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND
        ));
    }
}

#[tokio::test]
async fn test_lump_sum_90_plus_50_rejected_on_all_invoice_paths() {
    let (state, owner_token) = setup_phase2_app().await;
    let app = create_router(state.clone());
    let conn = state.conn().unwrap();

    // Contract 100: MILESTONES lump sum AED 10,000.00 (1_000_000 minor) -> bill 90% (AED 9,000.00 = 900_000 minor)
    conn.execute(
        "INSERT INTO project_milestones (id, project_id, contract_id, title, amount_minor, status)
         VALUES (901, 100, 100, 'Phase 90%', 900000, 'Approved'),
                (902, 100, 100, 'Phase 50% Gen', 500000, 'Approved'),
                (903, 100, 100, 'Phase 50% Direct', 500000, 'Approved')",
        (),
    )
    .await
    .unwrap();
    let (st_90, _) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/contracts/100/generate-invoice")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(json!({ "milestone_ids": [901] }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st_90, StatusCode::OK);

    // 1. POST /documents with 50% (AED 5,000.00 ex-VAT) -> 90% + 50% > 100% -> 409 Conflict
    let (st_post, body_post) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/documents")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({
                            "kind": "invoice",
                            "client_id": 10,
                            "project_id": 100,
                            "contract_id": 100,
                            "currency": "AED",
                            "status": "draft",
                            "items": [{ "description": "50% Draw", "quantity": 1.0, "unit_price": 5000.0, "type": "standard" }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(
        st_post,
        StatusCode::CONFLICT,
        "POST /documents should reject 90%+50%: {}",
        body_post
    );

    // 2. Create 5% (AED 500.00) draft (95% <= 100% -> OK), then PUT /documents/{id} raising to 50% (AED 5,000.00 -> 140% > 100% -> 409)
    let (st_d5, d5) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/documents")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({
                            "kind": "invoice",
                            "client_id": 10,
                            "project_id": 100,
                            "contract_id": 100,
                            "currency": "AED",
                            "status": "draft",
                            "items": [{ "description": "5% Draw", "quantity": 1.0, "unit_price": 500.0, "type": "standard" }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st_d5, StatusCode::OK);
    let draft_id = d5["id"].as_i64().unwrap();

    let (st_put, body_put) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/v1/organizations/1/documents/{}", draft_id))
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({
                            "kind": "invoice",
                            "client_id": 10,
                            "project_id": 100,
                            "contract_id": 100,
                            "currency": "AED",
                            "status": "draft",
                            "items": [{ "description": "50% Draw", "quantity": 1.0, "unit_price": 5000.0, "type": "standard" }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(
        st_put,
        StatusCode::CONFLICT,
        "PUT /documents should reject 90%+50%: {}",
        body_put
    );

    // Editing the 5% draft to exact remaining 10% (AED 1,000.00 -> 100% total) MUST succeed 200 OK
    let (st_put_10, _) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/v1/organizations/1/documents/{}", draft_id))
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({
                            "kind": "invoice",
                            "client_id": 10,
                            "project_id": 100,
                            "contract_id": 100,
                            "currency": "AED",
                            "status": "draft",
                            "items": [{ "description": "10% Draw", "quantity": 1.0, "unit_price": 1000.0, "type": "standard" }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st_put_10, StatusCode::OK);

    // Archive the 10% draft so remaining tests start cleanly at exactly 90% billed
    let (st_del, _) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/organizations/1/documents/{}/archive",
                        draft_id
                    ))
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st_del, StatusCode::OK);

    // 3. POST /contracts/{id}/generate-invoice (milestone 50%) -> 409 Conflict
    let (st_gen_ms, _) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/contracts/100/generate-invoice")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(json!({ "milestone_ids": [902] }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st_gen_ms, StatusCode::CONFLICT);

    // 4. POST /projects/{id}/milestones/{id}/invoice (50% milestone) -> 409 Conflict
    let (st_ms_dir, _) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/projects/100/milestones/903/invoice")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({
                            "kind": "invoice",
                            "client_id": 10,
                            "project_id": 100,
                            "currency": "AED",
                            "status": "draft",
                            "items": [{ "description": "MS 50%", "quantity": 1.0, "unit_price": 5000.0, "type": "standard" }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st_ms_dir, StatusCode::CONFLICT);

    // 5. POST /quotes/{id}/convert-to-invoice (50% draw, both with explicit contract_id and inherited from contracts.quote_id) -> 409 Conflict
    conn.execute(
        "INSERT INTO documents (id, org_id, kind, client_id, project_id, reference, status, currency, subtotal_minor, total_minor, items_json)
         VALUES (950, 1, 'quote', 10, 100, 'Q-950', 'approved', 'AED', 1000000, 1000000, '[{\"description\":\"Work\",\"quantity\":1,\"unitPrice\":10000,\"type\":\"standard\"}]')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "UPDATE contracts SET source_quote_id = 950 WHERE org_id = 1 AND id = 100",
        (),
    )
    .await
    .unwrap();
    for include_contract_id in [true, false] {
        let payload = if include_contract_id {
            json!({
                "kind": "invoice",
                "client_id": 10,
                "project_id": 100,
                "contract_id": 100,
                "currency": "AED",
                "status": "draft",
                "items": [{ "description": "Q 50%", "quantity": 1.0, "unit_price": 5000.0, "type": "standard" }]
            })
        } else {
            json!({
                "kind": "invoice",
                "client_id": 10,
                "currency": "AED",
                "status": "draft",
                "items": [{ "description": "Q 50%", "quantity": 1.0, "unit_price": 5000.0, "type": "standard" }]
            })
        };
        let (st_q, _) = read_json(
            app.clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/v1/organizations/1/quotes/950/convert-to-invoice")
                        .header("Authorization", format!("Bearer {}", owner_token))
                        .header("Content-Type", "application/json")
                        .body(Body::from(payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(
            st_q,
            StatusCode::CONFLICT,
            "quote convert failed when include_contract_id={}",
            include_contract_id
        );
    }

    // 6. POST /payment-applications/{id}/convert-to-invoice (50% payment app) -> 409 Conflict
    conn.execute(
        "INSERT INTO payment_applications (id, org_id, project_id, contract_id, application_number, reference, issue_date, subject, client_name, project_name, status, current_work_minor, total_amount_minor, retention_percent, meta_json)
         VALUES (960, 1, 100, 100, 1, 'PA-960', '2026-04-01', '50% Progress Claim', 'Client', 'Proj', 'certified', 500000, 500000, 10.0, '{\"lines\":[]}')",
        (),
    )
    .await
    .unwrap();
    let (st_pa, _) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/payment-applications/960/convert-to-invoice")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({
                            "kind": "invoice",
                            "client_id": 10,
                            "currency": "AED",
                            "status": "draft",
                            "items": [{ "description": "PA 50%", "quantity": 1.0, "unit_price": 5000.0, "type": "standard" }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st_pa, StatusCode::CONFLICT);

    // 7. SOV contract 902: 90% billed via SOV item 1 + 50% SOV item 2 -> 409 Conflict; remaining 10% -> 200 OK
    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, currency, contract_value, contract_value_minor, status, start_date)
         VALUES (102, 1, 10, 'SOV 90+50 Tower', 'AED', 10000.0, 1000000, 'Active', '2026-04-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO contracts (id, org_id, project_id, client_id, contract_number, title, contract_type, billing_model, original_value_minor, revised_value_minor, currency, lump_sum_billing_source, status, start_date)
         VALUES (102, 1, 102, 10, 'CON-102', 'SOV 90+50', 'CLIENT', 'LUMP_SUM', 1000000, 1000000, 'AED', 'SOV', 'ACTIVE', '2026-04-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO contract_items (id, org_id, contract_id, item_number, description, total_amount_minor, progress_percent)
         VALUES (201, 1, 102, '01', '90% Scope', 900000, 100.0),
                (202, 1, 102, '02', '50% Over', 500000, 100.0),
                (203, 1, 102, '03', '10% Exact', 100000, 100.0)",
        (),
    )
    .await
    .unwrap();
    assert_eq!(
        read_json(
            app.clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/v1/organizations/1/contracts/102/generate-invoice")
                        .header("Authorization", format!("Bearer {}", owner_token))
                        .header("Content-Type", "application/json")
                        .body(Body::from(
                            json!({ "contract_item_ids": [201], "item_progress_percentages": { "201": 100.0 } })
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        read_json(
            app.clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/v1/organizations/1/contracts/102/generate-invoice")
                        .header("Authorization", format!("Bearer {}", owner_token))
                        .header("Content-Type", "application/json")
                        .body(Body::from(
                            json!({ "contract_item_ids": [202], "item_progress_percentages": { "202": 100.0 } })
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        read_json(
            app.clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/v1/organizations/1/contracts/102/generate-invoice")
                        .header("Authorization", format!("Bearer {}", owner_token))
                        .header("Content-Type", "application/json")
                        .body(Body::from(
                            json!({ "contract_item_ids": [203], "item_progress_percentages": { "203": 100.0 } })
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await
        .0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn test_variation_guardrails_negative_values_and_billed_floor() {
    let (state, owner_token) = setup_phase2_app().await;
    let app = create_router(state.clone());

    // Create budget line totaling 500,000 minor
    assert_eq!(
        read_json(
            app.clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/v1/organizations/1/projects/100/budget/lines")
                        .header("Authorization", format!("Bearer {}", owner_token))
                        .header("Content-Type", "application/json")
                        .body(Body::from(
                            json!({
                                "line_type": "LABOUR",
                                "trade": "Helper",
                                "headcount": 5,
                                "planned_hours_milli": 20_000,
                                "cost_rate_minor": 5_000
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await
        .0,
        StatusCode::OK
    );

    // 1. Reject variation making contracts.revised_value_minor < 0 (-1,100,000 against 1,000,000)
    let co_neg_contract = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/contracts/100/change-orders")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({
                            "change_order_number": "CO-NEG-VAL",
                            "title": "Negative contract value",
                            "amount_minor": -1_100_000,
                            "budget_delta_minor": 0,
                            "status": "SUBMITTED"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    let co_neg_val_id = co_neg_contract["id"].as_i64().unwrap();
    let (st_nv, _) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/organizations/1/contracts/100/change-orders/{}/status",
                        co_neg_val_id
                    ))
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(json!({ "status": "APPROVED" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st_nv, StatusCode::UNPROCESSABLE_ENTITY);

    // 2. Reject variation making project_budgets.revised_cost_minor < 0 (-550,000 against 500,000)
    let co_neg_budget = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/contracts/100/change-orders")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({
                            "change_order_number": "CO-NEG-BUD",
                            "title": "Negative budget",
                            "amount_minor": 0,
                            "budget_delta_minor": -550_000,
                            "status": "SUBMITTED"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    let co_neg_bud_id = co_neg_budget["id"].as_i64().unwrap();
    let (st_nb, _) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/organizations/1/contracts/100/change-orders/{}/status",
                        co_neg_bud_id
                    ))
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(json!({ "status": "APPROVED" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st_nb, StatusCode::UNPROCESSABLE_ENTITY);

    // 3. Approve +500,000 CO (budget +300,000 -> revised contract 1,500,000, budget 800,000)
    let co_pos = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/contracts/100/change-orders")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({
                            "change_order_number": "CO-POS",
                            "title": "Extra works",
                            "amount_minor": 500_000,
                            "budget_delta_minor": 300_000,
                            "status": "SUBMITTED"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    let co_pos_id = co_pos["id"].as_i64().unwrap();
    assert_eq!(
        read_json(
            app.clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!(
                            "/api/v1/organizations/1/contracts/100/change-orders/{}/status",
                            co_pos_id
                        ))
                        .header("Authorization", format!("Bearer {}", owner_token))
                        .header("Content-Type", "application/json")
                        .body(Body::from(json!({ "status": "APPROVED" }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await
        .0,
        StatusCode::OK
    );

    // 4. Approve valid -1,200,000 CO (contract -> 300,000) & budget omission -> check reversing +500k CO now rejected (300k - 500k = -200k < 0)
    let co_omit = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/contracts/100/change-orders")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({
                            "change_order_number": "CO-OMIT",
                            "title": "Big omission",
                            "amount_minor": -1_200_000,
                            "budget_delta_minor": -600_000,
                            "status": "SUBMITTED"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    let co_omit_id = co_omit["id"].as_i64().unwrap();
    assert_eq!(
        read_json(
            app.clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!(
                            "/api/v1/organizations/1/contracts/100/change-orders/{}/status",
                            co_omit_id
                        ))
                        .header("Authorization", format!("Bearer {}", owner_token))
                        .header("Content-Type", "application/json")
                        .body(Body::from(json!({ "status": "APPROVED" }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await
        .0,
        StatusCode::OK
    );
    // Reversing CO-POS (+500k) when CO-OMIT (-1,200k) is still active -> would put contract at -200k < 0 -> rejected 422
    assert_eq!(
        read_json(
            app.clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!(
                            "/api/v1/organizations/1/contracts/100/change-orders/{}/status",
                            co_pos_id
                        ))
                        .header("Authorization", format!("Bearer {}", owner_token))
                        .header("Content-Type", "application/json")
                        .body(Body::from(json!({ "status": "CANCELLED" }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await
        .0,
        StatusCode::UNPROCESSABLE_ENTITY
    );

    // Reverse CO-OMIT (-1,200k -> revised = 1,500k), bill 1,200,000 ex-VAT (approved), then check reversing CO-POS (+500k -> 1,000k < 1,200k billed) fails with "credit note" until credit note is issued & approved!
    assert_eq!(
        read_json(
            app.clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!(
                            "/api/v1/organizations/1/contracts/100/change-orders/{}/status",
                            co_omit_id
                        ))
                        .header("Authorization", format!("Bearer {}", owner_token))
                        .header("Content-Type", "application/json")
                        .body(Body::from(json!({ "status": "CANCELLED" }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await
        .0,
        StatusCode::OK
    );
    let (st_inv, inv_doc) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/documents")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({
                            "kind": "invoice",
                            "client_id": 10,
                            "project_id": 100,
                            "contract_id": 100,
                            "currency": "AED",
                            "status": "approved",
                            "tax_percent": 5.0,
                            "items": [{ "description": "Works", "quantity": 1.0, "unit_price": 12000.0, "type": "standard" }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st_inv, StatusCode::OK);
    let inv_id = inv_doc["id"].as_i64().unwrap();

    let (st_rev_block, body_rev_block) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/organizations/1/contracts/100/change-orders/{}/status",
                        co_pos_id
                    ))
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(json!({ "status": "CANCELLED" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st_rev_block, StatusCode::CONFLICT);
    assert!(
        body_rev_block["detail"]
            .as_str()
            .unwrap_or("")
            .to_ascii_lowercase()
            .contains("credit note"),
        "expected credit note guidance, got: {}",
        body_rev_block
    );

    // Issue and approve a AED 2,000.00 (200,000 minor) ex-VAT credit note -> net billed becomes 1,000,000 -> reversing CO-POS now succeeds!
    let (st_cn, _) = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/organizations/1/invoices/{}/credit-notes",
                        inv_id
                    ))
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({
                            "status": "approved",
                            "tax_percent": 5.0,
                            "items": [{ "description": "Variation credit", "quantity": 1.0, "unit_price": 2000.0, "type": "standard" }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st_cn, StatusCode::OK);

    assert_eq!(
        read_json(
            app.clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!(
                            "/api/v1/organizations/1/contracts/100/change-orders/{}/status",
                            co_pos_id
                        ))
                        .header("Authorization", format!("Bearer {}", owner_token))
                        .header("Content-Type", "application/json")
                        .body(Body::from(json!({ "status": "CANCELLED" }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await
        .0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn test_concurrency_invoices_and_variation_approvals() {
    let (state, owner_token) = setup_phase2_app().await;
    let app = create_router(state.clone());

    // 1. Two concurrent 60% (AED 6,000.00) invoices on a AED 10,000.00 lump-sum contract -> strictly ONE 200 OK and ONE 409 Conflict!
    let make_60_req = |desc: &str| {
        Request::builder()
            .method("POST")
            .uri("/api/v1/organizations/1/documents")
            .header("Authorization", format!("Bearer {}", owner_token))
            .header("Content-Type", "application/json")
            .body(Body::from(
                json!({
                    "kind": "invoice",
                    "client_id": 10,
                    "project_id": 100,
                    "contract_id": 100,
                    "currency": "AED",
                    "status": "draft",
                    "items": [{ "description": desc, "quantity": 1.0, "unit_price": 6000.0, "type": "standard" }]
                })
                .to_string(),
            ))
            .unwrap()
    };
    let (res_a, res_b) = tokio::join!(
        app.clone().oneshot(make_60_req("Race A")),
        app.clone().oneshot(make_60_req("Race B")),
    );
    let st_a = res_a.unwrap().status();
    let st_b = res_b.unwrap().status();
    let mut statuses = vec![st_a, st_b];
    statuses.sort_by_key(|s| s.as_u16());
    assert_eq!(
        statuses,
        vec![StatusCode::OK, StatusCode::CONFLICT],
        "expected exactly one 200 and one 409 for racing 60%+60% invoices, got {:?}",
        (st_a, st_b)
    );

    // 2. Two concurrent approvals of the SAME +250,000 / +100,000 variation -> contract revised_value_minor & budget revised_cost_minor apply STRICTLY ONCE!
    let co_same = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/contracts/100/change-orders")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({
                            "change_order_number": "CO-RACE-SAME",
                            "title": "Concurrent Same CO",
                            "amount_minor": 250_000,
                            "budget_delta_minor": 100_000,
                            "status": "SUBMITTED"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    let co_same_id = co_same["id"].as_i64().unwrap();
    let approve_same_req = || {
        Request::builder()
            .method("POST")
            .uri(format!(
                "/api/v1/organizations/1/contracts/100/change-orders/{}/status",
                co_same_id
            ))
            .header("Authorization", format!("Bearer {}", owner_token))
            .header("Content-Type", "application/json")
            .body(Body::from(json!({ "status": "APPROVED" }).to_string()))
            .unwrap()
    };
    let (sa, sb) = tokio::join!(
        app.clone().oneshot(approve_same_req()),
        app.clone().oneshot(approve_same_req()),
    );
    assert!(sa.unwrap().status().is_success());
    assert!(sb.unwrap().status().is_success());

    let contract_after = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/organizations/1/contracts/100")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    let budget_after = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/organizations/1/projects/100/budget")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    assert_eq!(contract_after["revised_value_minor"], 1_250_000);
    assert_eq!(budget_after["summary"]["revised_cost_minor"], 100_000);

    // 3. Two concurrent approvals of TWO separate negative COs (-600,000 each against 1,250,000 revised with 600,000 billed)
    // Wait: 1,250,000 - 600,000 = 650,000 (>= 600,000 billed -> valid), second -600,000 = 50,000 (< 600,000 billed -> rejected 409)!
    let mut race_co_ids = Vec::new();
    for num in ["CO-NEG-RACE-1", "CO-NEG-RACE-2"] {
        let co = read_json(
            app.clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/v1/organizations/1/contracts/100/change-orders")
                        .header("Authorization", format!("Bearer {}", owner_token))
                        .header("Content-Type", "application/json")
                        .body(Body::from(
                            json!({
                                "change_order_number": num,
                                "title": num,
                                "amount_minor": -600_000,
                                "status": "SUBMITTED"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await
        .1;
        race_co_ids.push(co["id"].as_i64().unwrap());
    }
    let approve_id = |cid: i64| {
        Request::builder()
            .method("POST")
            .uri(format!(
                "/api/v1/organizations/1/contracts/100/change-orders/{}/status",
                cid
            ))
            .header("Authorization", format!("Bearer {}", owner_token))
            .header("Content-Type", "application/json")
            .body(Body::from(json!({ "status": "APPROVED" }).to_string()))
            .unwrap()
    };
    let (r1, r2) = tokio::join!(
        app.clone().oneshot(approve_id(race_co_ids[0])),
        app.clone().oneshot(approve_id(race_co_ids[1])),
    );
    let mut neg_race_statuses = vec![r1.unwrap().status(), r2.unwrap().status()];
    neg_race_statuses.sort_by_key(|s| s.as_u16());
    assert_eq!(
        neg_race_statuses,
        vec![StatusCode::OK, StatusCode::CONFLICT],
        "expected exactly one 200 and one 409 for racing negative COs crossing billed floor"
    );

    let contract_final = read_json(
        app.clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/organizations/1/contracts/100")
                    .header("Authorization", format!("Bearer {}", owner_token))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap(),
    )
    .await
    .1;
    assert_eq!(contract_final["revised_value_minor"], 650_000);
}
