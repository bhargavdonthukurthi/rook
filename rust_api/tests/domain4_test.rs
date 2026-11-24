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

async fn setup_domain4_test_db() -> AppState {
    let db_path = std::env::temp_dir().join(format!("test_domain4_{}.db", uuid::Uuid::new_v4()));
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
            meta_json TEXT NOT NULL DEFAULT '{}', business_type TEXT NOT NULL DEFAULT 'retail',
            enabled_modules TEXT NOT NULL DEFAULT '["dashboard", "sales", "customer_accounts", "inventory", "goods_ledger", "price_lists", "price_book", "clients"]',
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
        r#"CREATE TABLE clients (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL,
            contact_name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
            address TEXT NOT NULL DEFAULT '', industry TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'Active',
            credit_days INTEGER, credit_limit_minor INTEGER, price_list_id INTEGER,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            meta_json TEXT NOT NULL DEFAULT '{}'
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
            direction TEXT NOT NULL, parent_entry_id INTEGER, description TEXT NOT NULL DEFAULT '',
            quantity_milli INTEGER NOT NULL, unit TEXT NOT NULL DEFAULT '', entry_date TEXT NOT NULL,
            ticket_ref TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
            created_by_user_id INTEGER, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE account_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, client_id INTEGER NOT NULL,
            entry_type TEXT NOT NULL, direction TEXT NOT NULL, amount_minor INTEGER NOT NULL,
            currency TEXT NOT NULL, entry_date TEXT NOT NULL, due_date TEXT,
            reference_no TEXT NOT NULL, method TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
            items_json TEXT NOT NULL DEFAULT '[]', related_entry_id INTEGER, status TEXT NOT NULL DEFAULT 'active',
            void_reason TEXT NOT NULL DEFAULT '', voided_at TEXT, tax_minor INTEGER NOT NULL DEFAULT 0,
            meta_json TEXT, created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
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
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    // Seed test org, owner, cashier
    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency) VALUES (1, 'retail-org', 'Retail Org', 'USD')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO users (id, username, email) VALUES (1, 'owner_user', 'owner@retail.com')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO users (id, username, email) VALUES (2, 'cashier_user', 'cashier@retail.com')",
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
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 2, 'cashier')",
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
        jwt_secret: "test_jwt_secret_retail_domain4".to_string(),
        oci_par_url: None,
        backup_encryption_key: None,
    };

    AppState {
        db: Arc::new(db),
        config: Arc::new(config),
        storage: Arc::new(rust_api::storage::ObjectStorage::new(None)),
    }
}

fn create_auth_token(user_id: i64, _email: &str, secret: &str) -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as usize;
    let claims = Claims {
        sub: user_id.to_string(),
        r#type: "access".to_string(),
        iat: now,
        exp: now + 3600,
    };
    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(secret.as_bytes()),
    )
    .unwrap()
}

#[tokio::test]
async fn test_retail_items_catalog_and_sku() {
    let state = setup_domain4_test_db().await;
    let app = create_router(state.clone());
    let token = create_auth_token(1, "owner@retail.com", &state.config.jwt_secret);

    // 1. Suggest SKU for category "Electronics"
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/items/suggest-sku?category=Electronics")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = res.into_body().collect().await.unwrap().to_bytes();
    let sku_json: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(sku_json["sku"], "ELE-0001");

    // 2. Create item
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/items")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "name": "Wireless Mouse",
                "sku": "ELE-0001",
                "barcode": "123456789012",
                "category": "Electronics",
                "price_minor": 2500,
                "cost_price_minor": 1500,
                "track_stock": true,
            })
            .to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = res.into_body().collect().await.unwrap().to_bytes();
    let item_json: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(item_json["name"], "Wireless Mouse");
    assert_eq!(item_json["sku"], "ELE-0001");
    let item_id = item_json["id"].as_i64().unwrap();

    // 3. Duplicate SKU conflict (409)
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/items")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "name": "Another Mouse",
                "sku": "ELE-0001",
                "category": "Electronics",
                "price_minor": 3000,
            })
            .to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::CONFLICT);

    // 4. List categories
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/items/categories")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = res.into_body().collect().await.unwrap().to_bytes();
    let cats: Vec<String> = serde_json::from_slice(&body).unwrap();
    assert!(cats.contains(&"Electronics".to_string()));

    // 5. Archive and restore
    let req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/1/items/{}/archive", item_id))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    let req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/1/items/{}/restore", item_id))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
}

#[tokio::test]
async fn test_retail_stock_movements_and_role_cost_hiding() {
    let state = setup_domain4_test_db().await;
    let app = create_router(state.clone());
    let owner_token = create_auth_token(1, "owner@retail.com", &state.config.jwt_secret);
    let cashier_token = create_auth_token(2, "cashier@retail.com", &state.config.jwt_secret);

    // Create item
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/items")
        .header("Authorization", format!("Bearer {}", owner_token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "name": "Keyboard",
                "sku": "ELE-0002",
                "price_minor": 5000,
                "cost_price_minor": 3000,
                "track_stock": true,
            })
            .to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let item_json: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let item_id = item_json["id"].as_i64().unwrap();

    // Record stock movement (opening)
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/stock-movements")
        .header("Authorization", format!("Bearer {}", owner_token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "item_id": item_id,
                "quantity_milli": 20000, // 20 units
                "reason": "opening",
                "unit_cost_minor": 3000,
            })
            .to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // Cashier view of stock summary: stock_value_minor is null
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/stock/summary")
        .header("Authorization", format!("Bearer {}", cashier_token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let summary: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(summary["tracked_items"], 1);
    assert_eq!(summary["stock_value_minor"], Value::Null);

    // Owner view of stock summary: cost is visible
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/stock/summary")
        .header("Authorization", format!("Bearer {}", owner_token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let owner_summary: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(owner_summary["tracked_items"], 1);
    assert!(owner_summary["stock_value_minor"].as_i64().unwrap() > 0);
}

#[tokio::test]
async fn test_price_lists_and_customer_assignment() {
    let state = setup_domain4_test_db().await;
    let app = create_router(state.clone());
    let token = create_auth_token(1, "owner@retail.com", &state.config.jwt_secret);

    // Create client
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/clients")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(json!({ "name": "VIP Customer" }).to_string()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let client_json: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let client_id = client_json["id"].as_i64().unwrap();

    // Create item
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/items")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({ "name": "USB Cable", "price_minor": 1000 }).to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let item_json: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let item_id = item_json["id"].as_i64().unwrap();

    // Create price list
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/price-lists")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({ "name": "VIP Tier", "description": "10% off" }).to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let pl_json: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let pl_id = pl_json["id"].as_i64().unwrap();

    // Update item override in price list
    let req = Request::builder()
        .method("PUT")
        .uri(format!(
            "/api/v1/organizations/1/price-lists/{}/items",
            pl_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "items": [{ "item_id": item_id, "price_minor": 800 }]
            })
            .to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // Assign price list to customer
    let req = Request::builder()
        .method("PUT")
        .uri(format!(
            "/api/v1/organizations/1/customer-accounts/{}/price-list",
            client_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(json!({ "price_list_id": pl_id }).to_string()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
}

#[tokio::test]
async fn test_goods_ledger_deposit_and_release() {
    let state = setup_domain4_test_db().await;
    let app = create_router(state.clone());
    let token = create_auth_token(1, "owner@retail.com", &state.config.jwt_secret);

    // Create client
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/clients")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(json!({ "name": "Deposit Client" }).to_string()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let client_json: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let client_id = client_json["id"].as_i64().unwrap();

    // Record goods deposit (receipt)
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/goods-ledger/receipts")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "client_id": client_id,
                "description": "Grain deposit",
                "quantity_milli": 50000,
                "unit": "kg",
                "ticket_ref": "TCK-001",
                "note": "Grain deposit",
            })
            .to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let holding_json: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let deposit_id = holding_json["id"].as_i64().unwrap();
    assert_eq!(holding_json["held_milli"], 50000);

    // Check goods ledger summary
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/goods-ledger/summary")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let summary: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(summary["total_open_holdings"], 1);
    assert_eq!(summary["data"][0]["client_id"], client_id);
    assert_eq!(summary["data"][0]["held_lines"][0]["held_milli"], 50000);

    // Record goods release
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/goods-ledger/{}/releases",
            deposit_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "quantity_milli": 20000,
                "ticket_ref": "REL-001",
                "note": "Partial pickup",
            })
            .to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let release_json: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(release_json["held_milli"], 30000);
    assert_eq!(release_json["released_milli"], 20000);
    assert_eq!(release_json["status"], "partially_released");
}

#[tokio::test]
async fn test_customer_accounts_sales_fifo_and_stock_deduction() {
    let state = setup_domain4_test_db().await;
    let app = create_router(state.clone());
    let token = create_auth_token(1, "owner@retail.com", &state.config.jwt_secret);

    // 1. Get or create walk-in customer
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/customer-accounts/walk-in")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = res.into_body().collect().await.unwrap().to_bytes();
    let walk_in: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(walk_in["name"], "Walk-in customer");
    let client_id = walk_in["client_id"].as_i64().unwrap();

    // 2. Create item with stock tracking
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/items")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "name": "Headphones",
                "sku": "ELE-0003",
                "price_minor": 10000,
                "cost_price_minor": 6000,
                "track_stock": true,
            })
            .to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let item_json: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let item_id = item_json["id"].as_i64().unwrap();

    // Initial stock: 10 units
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/stock-movements")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "item_id": item_id,
                "quantity_milli": 10000,
                "reason": "opening",
            })
            .to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // 3. Record Cash Sale with paid_now_minor
    let req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/customer-accounts/{}/sales",
            client_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "entry_date": "2026-11-22",
                "lines": [{
                    "description": "Headphones",
                    "quantity": 2.0,
                    "unit_price_minor": 10000,
                    "item_id": item_id,
                }],
                "paid_now_minor": 20000,
                "method": "cash",
                "note": "Counter sale",
            })
            .to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let sale_resp: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(sale_resp["sale"]["amount_minor"], 20000);
    assert_eq!(sale_resp["sale"]["settled_minor"], 20000);
    assert_eq!(sale_resp["sale"]["settlement"], "settled");
    assert_eq!(sale_resp["payment"]["amount_minor"], 20000);

    // 4. Verify stock was deducted by 2 units (-2000 milli)
    let req = Request::builder()
        .method("GET")
        .uri(format!(
            "/api/v1/organizations/1/stock-movements?item_id={}&reason=sale",
            item_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let mov_resp: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let movements = mov_resp["data"].as_array().unwrap();
    assert_eq!(movements.len(), 1);
    assert_eq!(movements[0]["quantity_milli"], -2000);

    // 5. Customer statement
    let req = Request::builder()
        .method("GET")
        .uri(format!(
            "/api/v1/organizations/1/customer-accounts/{}/statement",
            client_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let stmt: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(stmt["summary"]["balance_minor"], 0);
    assert_eq!(stmt["entries"].as_array().unwrap().len(), 2); // SALE and PAYMENT

    // 6. Sales list & summary
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/sales")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let sales_list: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(sales_list["total"], 1);

    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/sales/summary")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let summary: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(summary["sales_count"], 1);
    assert_eq!(summary["sales_total_minor"], 20000);
}
