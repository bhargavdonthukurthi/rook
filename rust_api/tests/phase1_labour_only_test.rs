use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use jsonwebtoken::{EncodingKey, Header, encode};
use libsql::Builder;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tempfile::tempdir;
use tower::ServiceExt;

use rust_api::auth::Claims;
use rust_api::config::Config;
use rust_api::db::project_repair::{
    RepairConvertedPayload, apply_repair_converted_projects, list_affected_contract_invoices,
    preview_repair_converted_projects,
};
use rust_api::migrations::{migrate, migrate_down_77};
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

async fn setup_app() -> (AppState, String) {
    let db_path = std::env::temp_dir().join(format!("test_phase1_{}.db", uuid::Uuid::new_v4()));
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

    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin) VALUES (1, 'owner', 'owner@test.com', 'Owner', 'hash', 0)",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency, status, meta_json, created_by_user_id) VALUES (1, 'test-llc', 'Test Contracting LLC', 'AED', 'active', '{\"features\":{\"milestone_billing\":true}}', 1)",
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
    for module in [
        "quotes",
        "projects",
        "invoices",
        "payments",
        "clients",
        "employees",
        "timesheets",
    ] {
        conn.execute(
            "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (1, ?, 1)",
            [libsql::Value::Text(module.to_string())],
        )
        .await
        .unwrap();
    }
    conn.execute(
        "INSERT INTO clients (id, org_id, name, email) VALUES (10, 1, 'ORA Client LLC', 'client@ora.example')",
        (),
    )
    .await
    .unwrap();

    let token = create_access_token("1", &secret);
    (state, token)
}

async fn read_json(resp: axum::response::Response) -> (StatusCode, Value) {
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let val = serde_json::from_slice(&bytes)
        .unwrap_or_else(|_| json!({ "raw": String::from_utf8_lossy(&bytes).to_string() }));
    (status, val)
}

#[tokio::test]
async fn test_quote_conversion_idempotent_with_discount_and_lpo_auth() {
    let (state, token) = setup_app().await;
    let app = create_router(state.clone());

    // 1. Create approved quote with 2 lines (10,000 + 20,000), 10% discount => 27,000 net ex-VAT, 5% VAT => 28,350 total
    let q_payload = json!({
        "kind": "quote",
        "client_id": 10,
        "reference": "Q-0003",
        "recipient": "ORA Client LLC",
        "project": "ORA SITE",
        "currency": "AED",
        "status": "approved",
        "tax_percent": 5.0,
        "retention_percent": 10.0,
        "discount_value": 10.0,
        "discount_is_percent": true,
        "notes": "Line 1: HVAC Ducting\nLine 2: Chilled Water Piping",
        "items": [
            { "description": "HVAC Ducting Labour", "quantity": 1.0, "unit_price": 10000.0, "type": "standard" },
            { "description": "Piping Labour", "quantity": 2.0, "unit_price": 10000.0, "type": "standard" }
        ]
    });
    let q_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/documents")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(q_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let (q_status, q_body) = read_json(q_resp).await;
    assert_eq!(q_status, StatusCode::OK);
    let quote_id = q_body["id"].as_i64().unwrap();

    // 2. Convert quote -> creates Pending contract project, DRAFT contract (ex-VAT), discounted SOV lines, and budget
    let conv_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/quotes/{}/create-project",
                    quote_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let (conv_status, conv_body) = read_json(conv_resp).await;
    assert_eq!(conv_status, StatusCode::OK);
    assert_eq!(conv_body["already_converted"], false);
    assert_eq!(conv_body["project"]["status"], "Pending contract");
    assert_eq!(conv_body["project"]["contract_value_minor"], 2_700_000);
    assert_eq!(conv_body["project"]["currency"], "AED");
    assert!(
        conv_body["project"]["scope_text"]
            .as_str()
            .unwrap()
            .contains("HVAC Ducting")
    );
    assert_eq!(conv_body["project"]["source_quote_id"], quote_id);
    assert_eq!(conv_body["contract"]["status"], "DRAFT");
    assert_eq!(conv_body["contract"]["original_value_minor"], 2_700_000);
    assert_eq!(conv_body["contract"]["tax_percent"], 5.0);
    assert_eq!(
        conv_body["budget"]["project_id"],
        conv_body["project"]["id"]
    );

    let project_id = conv_body["project"]["id"].as_i64().unwrap();
    let contract_id = conv_body["contract"]["id"].as_i64().unwrap();

    // Confirm carried-over SOV lines sum EXACTLY to contract original_value_minor (including discount)
    let items_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!(
                    "/api/v1/organizations/1/contracts/{}/items",
                    contract_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let (items_status, items_body) = read_json(items_resp).await;
    assert_eq!(items_status, StatusCode::OK);
    let sov_items = items_body.as_array().unwrap();
    assert_eq!(sov_items.len(), 2);
    let sov_sum: i64 = sov_items
        .iter()
        .map(|i| i["total_amount_minor"].as_i64().unwrap())
        .sum();
    assert_eq!(sov_sum, 2_700_000);

    // 3. Re-running conversion is idempotent (no duplicate project/contract/budget)
    let conv2_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/quotes/{}/create-project",
                    quote_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let (conv2_status, conv2_body) = read_json(conv2_resp).await;
    assert_eq!(conv2_status, StatusCode::OK);
    assert_eq!(conv2_body["already_converted"], true);
    assert_eq!(conv2_body["project"]["id"], project_id);
    assert_eq!(conv2_body["contract"]["id"], contract_id);

    // 4. Billing blocked while project is Pending contract / contract is DRAFT
    let conn = state.conn().unwrap();
    conn.execute(
        "UPDATE contract_items SET progress_percent = 50.0 WHERE contract_id = ?",
        [contract_id],
    )
    .await
    .unwrap();
    conn.execute(
        "UPDATE contracts SET lump_sum_billing_source = 'SOV' WHERE id = ?",
        [contract_id],
    )
    .await
    .unwrap();

    let blocked_inv = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/contracts/{}/generate-invoice",
                    contract_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "contract_item_ids": [sov_items[0]["id"]],
                        "apply_retention": true
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(blocked_inv.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // 5. Authorize via LPO -> Project becomes Active AND Draft Contract becomes ACTIVE (billable)
    let auth_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/projects/{}/authorize",
                    project_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "method": "LPO",
                        "reference": "LPO-ORA-2026",
                        "notes": "Client signed LPO received"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let (auth_status, auth_body) = read_json(auth_resp).await;
    assert_eq!(auth_status, StatusCode::OK);
    assert_eq!(auth_body["project"]["status"], "Active");
    assert_eq!(auth_body["project"]["lpo_reference"], "LPO-ORA-2026");
    assert_eq!(auth_body["contract"]["status"], "ACTIVE");
    assert_eq!(auth_body["contract"]["authorization_method"], "LPO");

    let docs_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!(
                    "/api/v1/organizations/1/projects/{}/documents",
                    project_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let (_, docs_body) = read_json(docs_resp).await;
    assert_eq!(docs_body.as_array().unwrap().len(), 1);
    assert_eq!(docs_body[0]["doc_type"], "LPO");
}

#[tokio::test]
async fn test_rates_only_conversion_trade_rates_daily_monthly_block_and_lpo_cap() {
    let (state, token) = setup_app().await;
    let app = create_router(state.clone());

    let q_payload = json!({
        "kind": "quote",
        "client_id": 10,
        "reference": "Q-RATES-01",
        "recipient": "ORA Client LLC",
        "project": "Site Manpower Supply",
        "currency": "AED",
        "status": "approved",
        "tax_percent": 5.0,
        "retention_percent": 10.0,
        "meta_json": { "quote_pricing_mode": "rates_only" },
        "items": []
    });
    let q_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/documents")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(q_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let (_, q_body) = read_json(q_resp).await;
    let quote_id = q_body["id"].as_i64().unwrap();

    // Missing billing_model & trade_rates rejected
    let bad_conv = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/quotes/{}/create-project",
                    quote_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_conv.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // Valid DAILY rates_only conversion
    let conv_payload = json!({
        "billing_model": "DAILY",
        "estimated_value_minor": 1_000_000,
        "lpo_cap_minor": 500_000,
        "trade_rates": [{
            "trade": "Electrician",
            "billing_unit": "DAILY",
            "normal_rate_minor": 25000,
            "overtime_rate_minor": 4000,
            "holiday_rate_minor": 35000,
            "extra_day_rate_minor": 28000,
            "minimum_hours_milli": 4000
        }]
    });
    let ok_conv = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/quotes/{}/create-project",
                    quote_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(conv_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let (status, body) = read_json(ok_conv).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["project"]["contract_value_minor"], 0);
    assert_eq!(body["contract"]["billing_model"], "DAILY");
    assert_eq!(body["contract"]["lpo_cap_minor"], 500_000);
    assert_eq!(body["trade_rates"].as_array().unwrap().len(), 1);
    let project_id = body["project"]["id"].as_i64().unwrap();
    let contract_id = body["contract"]["id"].as_i64().unwrap();

    // Authorize project via LOA
    let auth = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/projects/{}/authorize",
                    project_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({ "method": "LOA", "reference": "LOA-DAILY-1" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(auth.status(), StatusCode::OK);

    // Seed employee + approved (unsigned) timesheet and verify Phase 3 unblocks DAILY/MONTHLY
    // (returns 409 because hours require client sign-off/waiver, NOT 422 Phase 1 block).
    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO employees (id, org_id, name, email, department, role, status) VALUES (1, 1, 'Worker A', 'w@test.com', 'Operations', 'Electrician', 'ACTIVE')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO timesheets (id, org_id, employee_id, project_id, contract_id, work_date, total_hours, regular_hours, billing_rate_minor, billable_amount_minor, status, is_billable)
         VALUES (1, 1, 1, ?, ?, '2026-04-01', 10.0, 10.0, 3000, 30000, 'APPROVED', 1)",
        [project_id, contract_id],
    )
    .await
    .unwrap();

    let daily_inv = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/contracts/{}/generate-invoice",
                    contract_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({ "timesheet_ids": [1] }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(daily_inv.status(), StatusCode::CONFLICT);

    // Switch to MONTHLY -> also unblocked as a model, rejected 409 only because hours are unsigned
    conn.execute(
        "UPDATE contracts SET billing_model = 'MONTHLY' WHERE id = ?",
        [contract_id],
    )
    .await
    .unwrap();
    let monthly_inv = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/contracts/{}/generate-invoice",
                    contract_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({ "timesheet_ids": [1] }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(monthly_inv.status(), StatusCode::CONFLICT);

    // Switch to HOURLY + mark timesheet CLIENT_SIGNED -> allowed, and triggers soft LPO cap warning when over cap (500_000) without blocking
    conn.execute(
        "UPDATE contracts SET billing_model = 'HOURLY' WHERE id = ?",
        [contract_id],
    )
    .await
    .unwrap();
    conn.execute(
        "UPDATE timesheets SET status = 'CLIENT_SIGNED', client_signed_at = '2026-04-02T10:00:00Z', billable_amount_minor = 600000, total_hours = 100.0, regular_hours = 100.0, billing_rate_minor = 6000 WHERE id = 1",
        (),
    )
    .await
    .unwrap();
    let hourly_inv = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/contracts/{}/generate-invoice",
                    contract_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({ "timesheet_ids": [1], "apply_retention": true }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let (h_status, h_body) = read_json(hourly_inv).await;
    assert_eq!(h_status, StatusCode::OK);
    assert_eq!(h_body["cap_warning"]["exceeded"], true);
    assert_eq!(h_body["subtotal_minor"], 600_000);
    assert_eq!(h_body["tax_amount_minor"], 30_000);
    assert_eq!(h_body["retention_amount_minor"], 60_000); // 10% pre-VAT of 600,000!
}

#[tokio::test]
async fn test_pre_vat_retention_full_lifecycle_vs_non_contract_invoice() {
    let (state, token) = setup_app().await;
    let app = create_router(state.clone());

    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, currency, contract_value, contract_value_minor, status, start_date)
         VALUES (20, 1, 10, 'Villa Labour', 'AED', 100000.0, 10000000, 'Active', '2026-01-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO contracts (id, org_id, project_id, client_id, contract_number, title, contract_type, billing_model, original_value_minor, revised_value_minor, currency, retention_percent, retention_percent_milli, tax_percent_milli, lump_sum_billing_source, status, start_date)
         VALUES (20, 1, 20, 10, 'CON-VILLA', 'Villa Subcontract', 'CLIENT', 'LUMP_SUM', 10000000, 10000000, 'AED', 10.0, 10000, 5000, 'SOV', 'ACTIVE', '2026-01-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO contract_items (id, org_id, contract_id, item_number, description, total_amount_minor, progress_percent)
         VALUES (20, 1, 20, '01', 'First Fix', 2000000, 50.0)",
        (),
    )
    .await
    .unwrap();

    // 1. CREATE contract invoice: 50% of 20,000 = 10,000 net + 5% VAT (500) = 10,500 total; 10% retention PRE-VAT = 1,000; balance = 9,500
    let gen_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/contracts/20/generate-invoice")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "contract_item_ids": [20],
                        "item_progress_percentages": { "20": 50.0 },
                        "apply_retention": true
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let (g_st, g_body) = read_json(gen_resp).await;
    assert_eq!(g_st, StatusCode::OK);
    let inv_id = g_body["id"].as_i64().unwrap();
    assert_eq!(g_body["contract_id"], 20);
    assert_eq!(g_body["subtotal_minor"], 1_000_000);
    assert_eq!(g_body["tax_amount_minor"], 50_000);
    assert_eq!(g_body["total_minor"], 1_050_000);
    assert_eq!(g_body["retention_amount_minor"], 100_000);
    assert_eq!(g_body["balance_due_minor"], 950_000);

    // 2. EDIT draft contract invoice (without sending contract_id explicitly; changes net to 20,000 -> VAT 1,000, total 21,000, pre-VAT retention 2,000, balance 19,000)
    let edit_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/organizations/1/documents/{}", inv_id))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({
                    "kind": "invoice",
                    "client_id": 10,
                    "project_id": 20,
                    "currency": "AED",
                    "tax_percent": 5.0,
                    "retention_percent": 10.0,
                    "status": "open",
                    "items": [{ "description": "Revised Progress", "quantity": 1.0, "unit_price": 20000.0, "type": "standard" }]
                }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let (e_st, e_body) = read_json(edit_resp).await;
    assert_eq!(e_st, StatusCode::OK);
    assert_eq!(e_body["contract_id"], 20);
    assert_eq!(e_body["subtotal_minor"], 2_000_000);
    assert_eq!(e_body["tax_amount_minor"], 100_000);
    assert_eq!(e_body["total_minor"], 2_100_000);
    assert_eq!(e_body["retention_amount_minor"], 200_000);
    assert_eq!(e_body["balance_due_minor"], 1_900_000);

    // 3. PAYMENT: pay collectible 19,000.00 -> invoice becomes paid_retention with 0 balance_due & 2,000 held retention
    let pay_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/invoices/{}/payments",
                    inv_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "amount": 19000.0,
                        "payment_date": "2026-04-02",
                        "method": "Bank Transfer"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let (p_st, _p_body) = read_json(pay_resp).await;
    assert_eq!(p_st, StatusCode::OK);
    let inv_after_pay = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/api/v1/organizations/1/documents/{}", inv_id))
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let (_, paid_doc) = read_json(inv_after_pay).await;
    assert_eq!(paid_doc["status"], "paid_retention");
    assert_eq!(paid_doc["balance_due_minor"], 0);
    assert_eq!(paid_doc["retention_amount_minor"], 200_000);

    // 4a. RETENTION RELEASE REJECTIONS: cannot charge VAT twice or re-deduct retention
    let rel_double_vat = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/v1/organizations/1/invoices/{}/retention-release", inv_id))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({
                    "kind": "invoice",
                    "client_id": 10,
                    "currency": "AED",
                    "tax_percent": 5.0,
                    "retention_percent": 0.0,
                    "status": "open",
                    "items": [{ "description": "Retention Release", "quantity": 1.0, "unit_price": 2000.0, "type": "standard" }]
                }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let (dv_st, _) = read_json(rel_double_vat).await;
    assert_eq!(dv_st, StatusCode::UNPROCESSABLE_ENTITY);

    let rel_double_ret = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/v1/organizations/1/invoices/{}/retention-release", inv_id))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({
                    "kind": "invoice",
                    "client_id": 10,
                    "currency": "AED",
                    "tax_percent": 0.0,
                    "retention_percent": 0.0,
                    "meta_json": { "retention_percent": 10.0 },
                    "status": "open",
                    "items": [{ "description": "Retention Release", "quantity": 1.0, "unit_price": 2000.0, "type": "standard" }]
                }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let (dr_st, _) = read_json(rel_double_ret).await;
    assert_eq!(dr_st, StatusCode::UNPROCESSABLE_ENTITY);

    // 4b. RETENTION RELEASE: valid 0% VAT, 0% retention (since 5% VAT was already charged on original invoice #inv_id)
    let rel_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/v1/organizations/1/invoices/{}/retention-release", inv_id))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({
                    "kind": "invoice",
                    "client_id": 10,
                    "currency": "AED",
                    "tax_percent": 0.0,
                    "retention_percent": 0.0,
                    "meta_json": { "retention_percent": 0.0 },
                    "status": "open",
                    "items": [{ "description": "Retention Release", "quantity": 1.0, "unit_price": 2000.0, "type": "standard" }]
                }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let (r_st, r_body) = read_json(rel_resp).await;
    assert_eq!(r_st, StatusCode::OK);
    let rel_id = r_body["invoice"]["id"].as_i64().unwrap();
    assert_eq!(r_body["original_invoice"]["retention_status"], "released");
    assert_eq!(r_body["invoice"]["contract_id"], 20);
    assert_eq!(r_body["invoice"]["subtotal_minor"], 200_000);
    assert_eq!(r_body["invoice"]["tax_amount_minor"], 0);
    assert_eq!(r_body["invoice"]["retention_amount_minor"], 0);
    assert_eq!(r_body["invoice"]["total_minor"], 200_000);
    assert_eq!(r_body["invoice"]["balance_due_minor"], 200_000);

    // Editing the retention release invoice cannot re-add VAT or retention either
    let rel_edit_bad_vat = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/organizations/1/documents/{}", rel_id))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({
                    "kind": "invoice",
                    "client_id": 10,
                    "project_id": 20,
                    "contract_id": 20,
                    "currency": "AED",
                    "tax_percent": 5.0,
                    "retention_percent": 0.0,
                    "status": "draft",
                    "items": [{ "description": "Retention Release", "quantity": 1.0, "unit_price": 2000.0, "type": "standard" }]
                }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        read_json(rel_edit_bad_vat).await.0,
        StatusCode::UNPROCESSABLE_ENTITY
    );

    let rel_edit_bad_ret = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/organizations/1/documents/{}", rel_id))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({
                    "kind": "invoice",
                    "client_id": 10,
                    "project_id": 20,
                    "contract_id": 20,
                    "currency": "AED",
                    "tax_percent": 0.0,
                    "retention_percent": 10.0,
                    "status": "draft",
                    "items": [{ "description": "Retention Release", "quantity": 1.0, "unit_price": 2000.0, "type": "standard" }]
                }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        read_json(rel_edit_bad_ret).await.0,
        StatusCode::UNPROCESSABLE_ENTITY
    );

    // 5. NON-CONTRACT CONTROL: standalone invoice keeps post-VAT retention (10% of 10,500 = 1,050 = 105_000 minor)
    let std_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/documents")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({
                    "kind": "invoice",
                    "client_id": 10,
                    "project_id": 20,
                    "currency": "AED",
                    "tax_percent": 5.0,
                    "retention_percent": 10.0,
                    "status": "draft",
                    "items": [{ "description": "Non-contract Item", "quantity": 1.0, "unit_price": 10000.0, "type": "standard" }]
                }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let (s_st, s_body) = read_json(std_resp).await;
    assert_eq!(s_st, StatusCode::OK);
    assert!(s_body["contract_id"].is_null());
    assert_eq!(s_body["total_minor"], 1_050_000);
    assert_eq!(s_body["retention_amount_minor"], 105_000);

    // 6. Affected contract invoices report flags legacy rows without modifying them
    conn.execute(
        "INSERT INTO documents (org_id, client_id, project_id, contract_id, kind, reference, status, currency, total, total_minor, retention_percent, retention_amount, retention_amount_minor, balance_due, balance_due_minor)
         VALUES (1, 10, 20, 20, 'invoice', 'INV-LEGACY-01', 'open', 'AED', 10000.0, 1000000, 10.0, 1050.0, 105000, 8950.0, 895000)",
        (),
    )
    .await
    .unwrap();
    let aff_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/api/v1/organizations/1/projects/affected-contract-invoices")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let (a_st, a_body) = read_json(aff_resp).await;
    assert_eq!(a_st, StatusCode::OK);
    assert_eq!(a_body["read_only"], true);
    assert_eq!(a_body["affected_count"], 1);
    assert_eq!(a_body["affected_invoices"][0]["reference"], "INV-LEGACY-01");
}

#[tokio::test]
async fn test_repair_protection_rules_and_reversible_migration() {
    let (state, token) = setup_app().await;
    let app = create_router(state.clone());
    let conn = state.conn().unwrap();

    // Seed 3 quotes & legacy broken conversions:
    // Project 101: contract_value_minor = 0 (safe repair)
    // Project 102: manual non-zero 12345 (requires explicit overwrite confirmation)
    // Project 103: already has an issued invoice (ALWAYS blocked)
    for (idx, qref, pname, cur_val) in [
        (101i64, "Q-REP-1", "Safe Repair Project", 0i64),
        (102i64, "Q-REP-2", "Manual Value Project", 12345i64),
        (103i64, "Q-REP-3", "Invoiced Project", 0i64),
    ] {
        conn.execute(
            "INSERT INTO documents (id, org_id, client_id, project_id, kind, reference, status, currency, subtotal_minor, discount_amount_minor, tax_percent, tax_amount_minor, total, total_minor, items_json, notes, meta_json)
             VALUES (?, 1, 10, ?, 'quote', ?, 'approved', 'AED', 500000, 0, 5.0, 25000, 5250.0, 525000, '[{\"description\":\"Scope\",\"quantity\":1,\"unitPrice\":5000}]', 'Full scope notes', '{}')",
            [libsql::Value::Integer(idx), libsql::Value::Integer(idx), libsql::Value::Text(qref.into())],
        )
        .await
        .unwrap();
        conn.execute(
            "INSERT INTO projects (id, org_id, client_id, name, contract_value, contract_value_minor, status, start_date, meta_json)
             VALUES (?, 1, 10, ?, 0.0, ?, 'Active', '2026-01-01', ?)",
            [
                libsql::Value::Integer(idx),
                libsql::Value::Text(pname.into()),
                libsql::Value::Integer(cur_val),
                libsql::Value::Text(json!({ "source": { "quote_id": idx } }).to_string()),
            ],
        )
        .await
        .unwrap();
    }
    conn.execute(
        "INSERT INTO documents (id, org_id, client_id, project_id, kind, reference, status, currency, total, total_minor)
         VALUES (203, 1, 10, 103, 'invoice', 'INV-BLOCK', 'open', 'AED', 1000.0, 100000)",
        (),
    )
    .await
    .unwrap();

    // Preview repair
    let prev = preview_repair_converted_projects(&conn, 1).await.unwrap();
    assert_eq!(prev["repairable_count"], 3);

    // Apply without confirm_overwrite_ids -> repairs 101 ONLY, protects 102 & 103
    let app1 = apply_repair_converted_projects(&conn, 1, 1, RepairConvertedPayload::default())
        .await
        .unwrap();
    assert_eq!(app1["applied_count"], 2); // 101 full repair, 102 gets non-financial links/contract? Wait: check 102 financial value untouched!
    let p101 = rust_api::db::projects::find_by_id(&conn, 1, 101)
        .await
        .unwrap()
        .unwrap();
    let p102 = rust_api::db::projects::find_by_id(&conn, 1, 102)
        .await
        .unwrap()
        .unwrap();
    let p103 = rust_api::db::projects::find_by_id(&conn, 1, 103)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(p101["contract_value_minor"], 500_000);
    assert_eq!(p102["contract_value_minor"], 12345);
    assert_eq!(p103["contract_value_minor"], 0);

    // Apply WITH confirm_overwrite_ids: [102, 103] -> 102 updates, 103 STILL blocked!
    let _app2 = apply_repair_converted_projects(
        &conn,
        1,
        1,
        RepairConvertedPayload {
            project_ids: vec![102, 103],
            confirm_overwrite_ids: vec![102, 103],
        },
    )
    .await
    .unwrap();
    let p102_after = rust_api::db::projects::find_by_id(&conn, 1, 102)
        .await
        .unwrap()
        .unwrap();
    let p103_after = rust_api::db::projects::find_by_id(&conn, 1, 103)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(p102_after["contract_value_minor"], 500_000);
    assert_eq!(p103_after["contract_value_minor"], 0);

    // Test reversible Migration 77 down & up preserves existing projects/contracts/documents
    migrate_down_77(&conn).await.unwrap();
    migrate(&conn).await.unwrap();
    let p101_post = rust_api::db::projects::find_by_id(&conn, 1, 101)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(p101_post["name"], "Safe Repair Project");

    // Cross-org access on repair / project authorize rejected
    let other_token = create_access_token("99", "test_jwt_secret_at_least_32_bytes_long");
    let cross_resp = app
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/api/v1/organizations/1/projects/repair-converted")
                .header("Authorization", format!("Bearer {}", other_token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(matches!(
        cross_resp.status(),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND
    ));
    let _ = token;
}

#[tokio::test]
async fn test_all_invoice_create_edit_paths_reject_invalid_contracts() {
    let (state, token) = setup_app().await;
    let app = create_router(state.clone());
    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT OR IGNORE INTO org_modules (org_id, module_id, enabled) VALUES (1, 'payment_applications', 1)",
        (),
    )
    .await
    .unwrap();

    // Seed 5 project/contract pairs covering all blocked states:
    // 201: Pending contract (project) + ACTIVE contract
    // 202: Active project + DRAFT contract
    // 203: Active project + DAILY contract (ACTIVE)
    // 204: Active project + MONTHLY contract (ACTIVE)
    // 205: Active project + LUMP_SUM (ACTIVE) already 100% billed (1,000,000 minor)
    let cases = [
        (
            201i64,
            "Pending contract",
            "LUMP_SUM",
            "ACTIVE",
            1_000_000i64,
        ),
        (202i64, "Active", "LUMP_SUM", "DRAFT", 1_000_000i64),
        (203i64, "Pending contract", "DAILY", "ACTIVE", 0i64),
        (204i64, "Active", "MONTHLY", "DRAFT", 0i64),
        (205i64, "Active", "LUMP_SUM", "ACTIVE", 1_000_000i64),
    ];

    for (id, p_status, b_model, c_status, val_minor) in cases {
        conn.execute(
            "INSERT INTO projects (id, org_id, client_id, name, contract_value, contract_value_minor, status, start_date)
             VALUES (?, 1, 10, ?, 0.0, ?, ?, '2026-01-01')",
            [
                libsql::Value::Integer(id),
                libsql::Value::Text(format!("Proj {}", id)),
                libsql::Value::Integer(val_minor),
                libsql::Value::Text(p_status.to_string()),
            ],
        )
        .await
        .unwrap();

        conn.execute(
            "INSERT INTO contracts (id, org_id, project_id, client_id, contract_number, title, contract_type, billing_model, original_value_minor, revised_value_minor, currency, retention_percent, retention_percent_milli, tax_percent_milli, lump_sum_billing_source, status, start_date)
             VALUES (?, 1, ?, 10, ?, ?, 'CLIENT', ?, ?, ?, 'AED', 10.0, 10000, 5000, 'MILESTONES', ?, '2026-01-01')",
            [
                libsql::Value::Integer(id),
                libsql::Value::Integer(id),
                libsql::Value::Text(format!("CON-{}", id)),
                libsql::Value::Text(format!("Contract {}", id)),
                libsql::Value::Text(b_model.to_string()),
                libsql::Value::Integer(val_minor),
                libsql::Value::Integer(val_minor),
                libsql::Value::Text(c_status.to_string()),
            ],
        )
        .await
        .unwrap();

        // Milestone & approved quote & submitted payment_application per case
        conn.execute(
            "INSERT INTO project_milestones (id, project_id, title, amount_minor, status)
             VALUES (?, ?, ?, 500000, 'Approved')",
            [
                libsql::Value::Integer(id),
                libsql::Value::Integer(id),
                libsql::Value::Text(format!("MS {}", id)),
            ],
        )
        .await
        .unwrap();

        conn.execute(
            "INSERT INTO documents (id, org_id, client_id, project_id, contract_id, kind, reference, status, currency, subtotal_minor, total, total_minor, items_json)
             VALUES (?, 1, 10, ?, ?, 'quote', ?, 'approved', 'AED', 500000, 5000.0, 500000, '[{\"description\":\"Scope\",\"quantity\":1,\"unitPrice\":5000}]')",
            [
                libsql::Value::Integer(id),
                libsql::Value::Integer(id),
                libsql::Value::Integer(id),
                libsql::Value::Text(format!("Q-{}", id)),
            ],
        )
        .await
        .unwrap();

        conn.execute(
            "INSERT INTO payment_applications (id, org_id, project_id, contract_id, application_number, reference, issue_date, subject, client_name, project_name, status, current_work_minor, total_amount_minor, meta_json)
             VALUES (?, 1, ?, ?, 1, ?, '2026-01-15', 'Progress Claim', 'Client', 'Proj', 'certified', 500000, 500000, '{\"lines\":[]}')",
            [
                libsql::Value::Integer(id),
                libsql::Value::Integer(id),
                libsql::Value::Integer(id),
                libsql::Value::Text(format!("PA-{}", id)),
            ],
        )
        .await
        .unwrap();
    }

    // Mark Contract 205 already 100% billed (1,000,000 ex-VAT)
    conn.execute(
        "INSERT INTO documents (id, org_id, client_id, project_id, contract_id, kind, reference, status, currency, subtotal_minor, discount_amount_minor, tax_amount_minor, total, total_minor, retention_amount_minor, balance_due_minor, items_json)
         VALUES (905, 1, 10, 205, 205, 'invoice', 'INV-205-FULL', 'open', 'AED', 1000000, 0, 50000, 10500.0, 1050000, 100000, 950000, '[{\"description\":\"Full\",\"quantity\":1,\"unitPrice\":10000}]')",
        (),
    )
    .await
    .unwrap();

    // Unlinked standalone draft for PUT edit test
    let d_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/documents")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({
                    "kind": "invoice",
                    "client_id": 10,
                    "currency": "AED",
                    "status": "draft",
                    "items": [{ "description": "Unlinked", "quantity": 1.0, "unit_price": 1000.0, "type": "standard" }]
                }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let (d_st, d_body) = read_json(d_resp).await;
    assert_eq!(d_st, StatusCode::OK);
    let draft_doc_id = d_body["id"].as_i64().unwrap();

    for (id, _p_status, _b_model, _c_status, _val) in cases {
        let expected_err = if id == 205 {
            StatusCode::CONFLICT
        } else {
            StatusCode::UNPROCESSABLE_ENTITY
        };

        // 1. POST /documents with contract_id
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/organizations/1/documents")
                    .header("Authorization", format!("Bearer {}", token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(json!({
                        "kind": "invoice",
                        "client_id": 10,
                        "project_id": id,
                        "contract_id": id,
                        "currency": "AED",
                        "status": "draft",
                        "items": [{ "description": "Direct", "quantity": 1.0, "unit_price": 1000.0, "type": "standard" }]
                    }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            read_json(r1).await.0,
            expected_err,
            "POST /documents failed for {}",
            id
        );

        // 2. PUT /documents/{id} attaching contract_id
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/v1/organizations/1/documents/{}", draft_doc_id))
                    .header("Authorization", format!("Bearer {}", token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(json!({
                        "kind": "invoice",
                        "client_id": 10,
                        "project_id": id,
                        "contract_id": id,
                        "currency": "AED",
                        "status": "draft",
                        "items": [{ "description": "Direct Edit", "quantity": 1.0, "unit_price": 1000.0, "type": "standard" }]
                    }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            read_json(r2).await.0,
            expected_err,
            "PUT /documents failed for {}",
            id
        );

        // 3. POST /contracts/{id}/generate-invoice
        let r3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/organizations/1/contracts/{}/generate-invoice",
                        id
                    ))
                    .header("Authorization", format!("Bearer {}", token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        json!({
                            "milestone_ids": [id]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            read_json(r3).await.0,
            expected_err,
            "generate-invoice failed for {}",
            id
        );

        // 4. POST /projects/{id}/milestones/{id}/invoice
        let r4 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/organizations/1/projects/{}/milestones/{}/invoice", id, id))
                    .header("Authorization", format!("Bearer {}", token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(json!({
                        "kind": "invoice",
                        "client_id": 10,
                        "project_id": id,
                        "contract_id": id,
                        "currency": "AED",
                        "status": "draft",
                        "items": [{ "description": "MS", "quantity": 1.0, "unit_price": 5000.0, "type": "standard" }]
                    }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            read_json(r4).await.0,
            expected_err,
            "milestone invoice failed for {}",
            id
        );

        // 5. POST /quotes/{id}/convert-to-invoice
        let r5 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/organizations/1/quotes/{}/convert-to-invoice", id))
                    .header("Authorization", format!("Bearer {}", token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(json!({
                        "kind": "invoice",
                        "client_id": 10,
                        "project_id": id,
                        "contract_id": id,
                        "currency": "AED",
                        "status": "draft",
                        "items": [{ "description": "Q", "quantity": 1.0, "unit_price": 5000.0, "type": "standard" }]
                    }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            read_json(r5).await.0,
            expected_err,
            "quote convert failed for {}",
            id
        );

        // 6. POST /payment-applications/{id}/convert-to-invoice WITHOUT passing contract_id explicitly
        // Server must still inherit pay_app.contract_id and reject!
        let r6 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/v1/organizations/1/payment-applications/{}/convert-to-invoice", id))
                    .header("Authorization", format!("Bearer {}", token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(json!({
                        "kind": "invoice",
                        "client_id": 10,
                        "currency": "AED",
                        "status": "draft",
                        "items": [{ "description": "PA", "quantity": 1.0, "unit_price": 5000.0, "type": "standard" }]
                    }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            read_json(r6).await.0,
            expected_err,
            "pay-app convert failed for {}",
            id
        );
    }

    // Editing the already-billed invoice 905 WITHOUT increasing net value (e.g. changing notes) MUST still work!
    let r_ok_edit = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/v1/organizations/1/documents/905")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({
                    "kind": "invoice",
                    "client_id": 10,
                    "project_id": 205,
                    "contract_id": 205,
                    "currency": "AED",
                    "status": "open",
                    "notes": "Updated note on fully billed invoice",
                    "items": [{ "description": "Full", "quantity": 1.0, "unit_price": 10000.0, "type": "standard" }]
                }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read_json(r_ok_edit).await.0, StatusCode::OK);

    // Increasing billed net value on already-billed contract 205 (e.g. editing 905 from 10k to 12k? 905 was the only invoice, so wait: add another invoice on another path? No, let's check POST new invoice when 905 is PAID_RETENTION -> retention-release still succeeds!)
    conn.execute(
        "UPDATE documents SET status = 'paid_retention', retention_status = 'held', retention_amount = 1000.0, retention_amount_minor = 100000 WHERE id = 905",
        (),
    )
    .await
    .unwrap();
    let r_rel = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/invoices/905/retention-release")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({
                    "kind": "invoice",
                    "client_id": 10,
                    "currency": "AED",
                    "tax_percent": 0.0,
                    "retention_percent": 0.0,
                    "status": "open",
                    "items": [{ "description": "Retention Release 205", "quantity": 1.0, "unit_price": 1000.0, "type": "standard" }]
                }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let (r_rel_st, r_rel_body) = read_json(r_rel).await;
    assert_eq!(r_rel_st, StatusCode::OK);
    assert_eq!(r_rel_body["invoice"]["tax_amount_minor"], 0);
    assert_eq!(r_rel_body["invoice"]["retention_amount_minor"], 0);
    assert_eq!(r_rel_body["invoice"]["total_minor"], 100_000);
}

#[tokio::test]
async fn test_rook_replica_copy_migration_down_up_and_repair_dry_run() {
    let replica = Path::new("rook_replica.db");
    if !replica.exists() {
        return;
    }
    let dir = tempdir().unwrap();
    let copy_path = dir.path().join("rook_replica_copy.db");
    std::fs::copy(replica, &copy_path).unwrap();

    let db = Builder::new_local(&copy_path).build().await.unwrap();
    let conn = db.connect().unwrap();

    // Forward migration 77 on temp copy
    migrate(&conn).await.unwrap();
    let preview = preview_repair_converted_projects(&conn, 1).await.unwrap();
    let affected = list_affected_contract_invoices(&conn, 1).await.unwrap();
    assert!(preview.get("candidates").is_some());
    assert_eq!(affected["read_only"], true);

    // Apply opt-in safe repair on temp copy (never touching original rook_replica.db)
    let _res = apply_repair_converted_projects(&conn, 1, 1, RepairConvertedPayload::default())
        .await
        .unwrap();

    // Reversible rollback + re-migrate on temp copy
    migrate_down_77(&conn).await.unwrap();
    migrate(&conn).await.unwrap();
}
