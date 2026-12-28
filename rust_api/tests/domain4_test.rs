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
        r#"CREATE TABLE idempotency_keys (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, principal TEXT NOT NULL, idem_key TEXT NOT NULL,
            method TEXT NOT NULL, path TEXT NOT NULL, request_hash TEXT NOT NULL, status_code INTEGER, response_json TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(org_id, principal, idem_key)
        )"#,
        (),
    )
    .await
    .unwrap();

    // This fixture defines a minimal schema by hand; install the required migrations.
    conn.execute(
        "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "WITH RECURSIVE versions(v) AS (VALUES(1) UNION ALL SELECT v + 1 FROM versions WHERE v < 76) INSERT INTO schema_migrations(version) SELECT v FROM versions WHERE v NOT IN (66, 69, 73)",
        (),
    )
    .await
    .unwrap();
    conn.execute("ALTER TABLE clients ADD COLUMN archived_at TEXT", ())
        .await
        .unwrap();
    conn.execute(
        "ALTER TABLE goods_ledger_entries ADD COLUMN archived_at TEXT",
        (),
    )
    .await
    .unwrap();
    rust_api::migrations::migrate(&conn).await.unwrap();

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
        jwt_secret: "test_jwt_secret_retail_domain4_32_bytes".to_string(),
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

fn create_auth_token(user_id: i64, _email: &str, secret: &str) -> String {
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

    // Dry-run update item override in price list (writes nothing)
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
                "rows": [{ "item_id": item_id, "price_minor": 800 }],
                "dry_run": true
            })
            .to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let dry_report: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(dry_report["dry_run"], true);
    assert_eq!(dry_report["created"], 1);

    // Commit update item override in price list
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
                "rows": [{ "item_id": item_id, "price_minor": 800 }],
                "dry_run": false
            })
            .to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let commit_report: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(commit_report["dry_run"], false);
    assert_eq!(commit_report["created"], 1);
    assert_eq!(commit_report["results"][0]["action"], "create");

    // List price list items and verify contract shape (price_minor, effective_price_minor, source)
    let req = Request::builder()
        .method("GET")
        .uri(format!(
            "/api/v1/organizations/1/price-lists/{}/items",
            pl_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let pl_items: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(pl_items["data"][0]["price_minor"], 800);
    assert_eq!(pl_items["data"][0]["effective_price_minor"], 800);
    assert_eq!(pl_items["data"][0]["source"], "list");

    // Assign price list to customer and verify assignment response shape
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
    let assign_json: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(assign_json["client_name"], "VIP Customer");
    assert_eq!(assign_json["price_list_name"], "VIP Tier");
    assert_eq!(assign_json["price_list_archived"], false);

    // Fetch price list metadata and confirm item_count / assigned_customer_count
    let req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/1/price-lists/{}", pl_id))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let pl_detail: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(pl_detail["item_count"], 1);
    assert_eq!(pl_detail["assigned_customer_count"], 1);

    // Resolve item price via client_id query param
    let req = Request::builder()
        .method("GET")
        .uri(format!(
            "/api/v1/organizations/1/items?client_id={}",
            client_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let items_res: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(items_res["data"][0]["effective_price_minor"], 800);
    assert_eq!(items_res["data"][0]["price_source"], "list");
    assert_eq!(items_res["data"][0]["price_list_id"], pl_id);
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

    // Archiving a posted release preserves the historical held balance.
    let release_id = release_json["releases"][0]["id"].as_i64().unwrap();
    let del_rel_req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/goods-ledger/{}/archive",
            release_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let del_rel_res = app.clone().oneshot(del_rel_req).await.unwrap();
    assert_eq!(del_rel_res.status(), StatusCode::OK);

    let _ = deposit_id;
    let after_del_req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/goods-ledger/summary")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let after_del_res = app.clone().oneshot(after_del_req).await.unwrap();
    assert_eq!(after_del_res.status(), StatusCode::OK);
    let after_del_json: Value = serde_json::from_slice(
        &after_del_res
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    )
    .unwrap();
    assert_eq!(
        after_del_json["data"][0]["held_lines"][0]["held_milli"],
        30000
    );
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
                "entry_date": chrono::Utc::now().format("%Y-%m-%d").to_string(),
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

#[tokio::test]
async fn test_record_sale_honors_per_line_gst_and_fallback_order() {
    let state = setup_domain4_test_db().await;
    let conn = state.db.connect().unwrap();
    conn.execute(
        "UPDATE orgs SET account_sales_tax_enabled = 1, account_sales_tax_rate = 18.0 WHERE id = 1",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO clients (id, org_id, name, status) VALUES (10, 1, 'Tax Buyer', 'Active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO items (id, org_id, name, price_minor, tax_rate, track_stock) VALUES (1, 1, 'Item 12%', 10000, 12.0, 0)",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO items (id, org_id, name, price_minor, tax_rate, track_stock) VALUES (2, 1, 'Item No Rate', 10000, NULL, 0)",
        (),
    )
    .await
    .unwrap();

    let app = create_router(state.clone());
    let token = create_auth_token(1, "owner@retail.com", &state.config.jwt_secret);

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/customer-accounts/10/sales")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "entry_date": "2026-11-26",
                "lines": [
                    { "description": "Exempt Override", "quantity": 1.0, "unit_price_minor": 10000, "item_id": 1, "tax_rate": 0.0 },
                    { "description": "Explicit 5%", "quantity": 1.0, "unit_price_minor": 10000, "item_id": 1, "tax_rate": 5.0 },
                    { "description": "Item Fallback 12%", "quantity": 1.0, "unit_price_minor": 10000, "item_id": 1 },
                    { "description": "Org Fallback 18%", "quantity": 1.0, "unit_price_minor": 10000, "item_id": 2 }
                ],
                "paid_now_minor": 43500,
                "method": "cash"
            })
            .to_string(),
        ))
        .unwrap();

    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let sale = &body["sale"];
    assert_eq!(sale["subtotal_minor"], 40000);
    assert_eq!(sale["tax_minor"], 3500); // 0 + 500 + 1200 + 1800
    assert_eq!(sale["amount_minor"], 43500);
    let lines = sale["lines"].as_array().unwrap();
    assert_eq!(lines.len(), 4);
    assert_eq!(lines[0]["tax_rate"], 0.0);
    assert_eq!(lines[0]["tax_minor"], 0);
    assert_eq!(lines[1]["tax_rate"], 5.0);
    assert_eq!(lines[1]["tax_minor"], 500);
    assert_eq!(lines[2]["tax_rate"], 12.0);
    assert_eq!(lines[2]["tax_minor"], 1200);
    assert_eq!(lines[3]["tax_rate"], 18.0);
    assert_eq!(lines[3]["tax_minor"], 1800);
}

#[tokio::test]
async fn test_record_sale_idempotency_key_replay_and_conflict() {
    let state = setup_domain4_test_db().await;
    let conn = state.db.connect().unwrap();
    conn.execute(
        "INSERT INTO clients (id, org_id, name, status) VALUES (10, 1, 'Idem Client', 'Active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO items (id, org_id, name, price_minor, track_stock) VALUES (1, 1, 'Sugar 1kg', 5000, 1)",
        (),
    )
    .await
    .unwrap();

    let app = create_router(state.clone());
    let token = create_auth_token(1, "owner@retail.com", &state.config.jwt_secret);
    let payload = json!({
        "entry_date": "2026-11-26",
        "lines": [{ "description": "Sugar 1kg", "quantity": 2.0, "unit_price_minor": 5000, "item_id": 1 }],
        "paid_now_minor": 10000,
        "method": "upi"
    });

    let req1 = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/customer-accounts/10/sales")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .header("Idempotency-Key", "idem-pos-001")
        .body(Body::from(payload.to_string()))
        .unwrap();
    let res1 = app.clone().oneshot(req1).await.unwrap();
    assert_eq!(res1.status(), StatusCode::OK);
    let body1: Value =
        serde_json::from_slice(&res1.into_body().collect().await.unwrap().to_bytes()).unwrap();

    // Replay same key & same payload
    let req2 = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/customer-accounts/10/sales")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .header("Idempotency-Key", "idem-pos-001")
        .body(Body::from(payload.to_string()))
        .unwrap();
    let res2 = app.clone().oneshot(req2).await.unwrap();
    assert_eq!(res2.status(), StatusCode::OK);
    assert_eq!(
        res2.headers()
            .get("idempotent-replay")
            .and_then(|v| v.to_str().ok()),
        Some("true")
    );
    let body2: Value =
        serde_json::from_slice(&res2.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(body2["sale"]["id"], body1["sale"]["id"]);
    assert_eq!(body2["payment"]["id"], body1["payment"]["id"]);

    // Verify no duplicate sales or stock deductions
    let mut rows = conn
        .query(
            "SELECT COUNT(*) FROM account_entries WHERE org_id = 1 AND entry_type = 'SALE'",
            (),
        )
        .await
        .unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        1
    );
    let mut mov_rows = conn
        .query("SELECT COUNT(*), COALESCE(SUM(quantity_milli), 0) FROM stock_movements WHERE org_id = 1", ())
        .await
        .unwrap();
    let mr = mov_rows.next().await.unwrap().unwrap();
    assert_eq!(mr.get::<i64>(0).unwrap(), 1);
    assert_eq!(mr.get::<i64>(1).unwrap(), -2000);

    // Same key with DIFFERENT payload -> 422
    let different_payload = json!({
        "entry_date": "2026-11-26",
        "lines": [{ "description": "Sugar 1kg", "quantity": 3.0, "unit_price_minor": 5000, "item_id": 1 }],
        "paid_now_minor": 15000,
        "method": "upi"
    });
    let req3 = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/customer-accounts/10/sales")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .header("Idempotency-Key", "idem-pos-001")
        .body(Body::from(different_payload.to_string()))
        .unwrap();
    let res3 = app.clone().oneshot(req3).await.unwrap();
    assert_eq!(res3.status(), StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn test_record_sale_validation_and_walk_in_and_due_date_rules() {
    let state = setup_domain4_test_db().await;
    let conn = state.db.connect().unwrap();
    conn.execute(
        "INSERT INTO clients (id, org_id, name, status, meta_json) VALUES (10, 1, 'Regular Customer', 'Active', '{}')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO clients (id, org_id, name, status, meta_json) VALUES (11, 1, 'Walk-in customer', 'Active', '{\"walk_in\": true}')",
        (),
    )
    .await
    .unwrap();

    let app = create_router(state.clone());
    let token = create_auth_token(1, "owner@retail.com", &state.config.jwt_secret);

    let invalid_payloads = vec![
        // quantity <= 0
        json!({ "entry_date": "2026-11-26", "lines": [{ "description": "Item", "quantity": 0.0, "unit_price_minor": 1000 }] }),
        json!({ "entry_date": "2026-11-26", "lines": [{ "description": "Item", "quantity": -1.0, "unit_price_minor": 1000 }] }),
        // quantity > 3 decimal places
        json!({ "entry_date": "2026-11-26", "lines": [{ "description": "Item", "quantity": 1.2345, "unit_price_minor": 1000 }] }),
        // unit_price_minor < 0
        json!({ "entry_date": "2026-11-26", "lines": [{ "description": "Item", "quantity": 1.0, "unit_price_minor": -50 }] }),
        // paid_now_minor < 0
        json!({ "entry_date": "2026-11-26", "lines": [{ "description": "Item", "quantity": 1.0, "unit_price_minor": 1000 }], "paid_now_minor": -1 }),
        // invalid method
        json!({ "entry_date": "2026-11-26", "lines": [{ "description": "Item", "quantity": 1.0, "unit_price_minor": 1000 }], "paid_now_minor": 1000, "method": "crypto" }),
        // both lines and amount_minor supplied
        json!({ "entry_date": "2026-11-26", "amount_minor": 1000, "lines": [{ "description": "Item", "quantity": 1.0, "unit_price_minor": 1000 }] }),
    ];

    for bad in invalid_payloads {
        let req = Request::builder()
            .method("POST")
            .uri("/api/v1/organizations/1/customer-accounts/10/sales")
            .header("Authorization", format!("Bearer {}", token))
            .header("Content-Type", "application/json")
            .body(Body::from(bad.to_string()))
            .unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(
            res.status(),
            StatusCode::UNPROCESSABLE_ENTITY,
            "Expected 422 for {}",
            bad
        );
    }

    // Walk-in unpaid / partial -> 422
    for walk_in_bad in [
        json!({ "entry_date": "2026-11-26", "amount_minor": 10000 }),
        json!({ "entry_date": "2026-11-26", "amount_minor": 10000, "paid_now_minor": 5000, "method": "cash" }),
    ] {
        let req = Request::builder()
            .method("POST")
            .uri("/api/v1/organizations/1/customer-accounts/11/sales")
            .header("Authorization", format!("Bearer {}", token))
            .header("Content-Type", "application/json")
            .body(Body::from(walk_in_bad.to_string()))
            .unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::UNPROCESSABLE_ENTITY);
    }

    // Walk-in full payment -> 200 and due_date is NULL
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/customer-accounts/11/sales")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({ "entry_date": "2026-11-26", "amount_minor": 10000, "paid_now_minor": 10000, "method": "cheque" }).to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert!(body["sale"]["due_date"].is_null());
    assert_eq!(body["payment"]["method"], "cheque");

    // Regular customer fully paid -> due_date is NULL unless explicitly sent
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/customer-accounts/10/sales")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({ "entry_date": "2026-11-26", "amount_minor": 10000, "paid_now_minor": 10000, "method": "other" }).to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert!(body["sale"]["due_date"].is_null());

    // Regular customer partial payment -> due_date auto-defaults (+30 days)
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/customer-accounts/10/sales")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({ "entry_date": "2026-11-26", "amount_minor": 10000, "paid_now_minor": 4000, "method": "upi" }).to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(body["sale"]["due_date"], "2026-12-26");
}

#[tokio::test]
async fn test_record_sale_module_gating() {
    let state = setup_domain4_test_db().await;
    let conn = state.db.connect().unwrap();
    conn.execute(
        "INSERT INTO clients (id, org_id, name, status) VALUES (10, 1, 'Gated Buyer', 'Active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO items (id, org_id, name, price_minor, track_stock) VALUES (1, 1, 'Tracked Item', 5000, 1)",
        (),
    )
    .await
    .unwrap();

    let app = create_router(state.clone());
    let token = create_auth_token(1, "owner@retail.com", &state.config.jwt_secret);

    // 1. Neither customer_accounts nor sales enabled -> 403
    conn.execute(
        "UPDATE orgs SET enabled_modules = '[\"dashboard\", \"clients\"]' WHERE id = 1",
        (),
    )
    .await
    .unwrap();
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/customer-accounts/10/sales")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({ "entry_date": "2026-11-26", "amount_minor": 5000 }).to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN);

    // 2. customer_accounts + sales enabled, inventory DISABLED -> 200 OK, NO stock deduction
    conn.execute(
        "UPDATE orgs SET enabled_modules = '[\"dashboard\", \"clients\", \"customer_accounts\", \"sales\", \"price_book\"]' WHERE id = 1",
        (),
    )
    .await
    .unwrap();
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/customer-accounts/10/sales")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "entry_date": "2026-11-26",
                "lines": [{ "description": "Tracked Item", "quantity": 2.0, "unit_price_minor": 5000, "item_id": 1 }],
                "paid_now_minor": 10000,
                "method": "cash"
            })
            .to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    let mut mov_rows = conn
        .query("SELECT COUNT(*) FROM stock_movements WHERE org_id = 1", ())
        .await
        .unwrap();
    assert_eq!(
        mov_rows
            .next()
            .await
            .unwrap()
            .unwrap()
            .get::<i64>(0)
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn test_record_sale_structured_pos_fields_and_discounts() {
    let state = setup_domain4_test_db().await;
    let conn = state.db.connect().unwrap();
    conn.execute(
        "UPDATE orgs SET account_sales_tax_enabled = 1, account_sales_tax_rate = 18.0 WHERE id = 1",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO clients (id, org_id, name, status) VALUES (10, 1, 'Structured Buyer', 'Active')",
        (),
    )
    .await
    .unwrap();

    let app = create_router(state.clone());
    let token = create_auth_token(1, "owner@retail.com", &state.config.jwt_secret);

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/customer-accounts/10/sales")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({
                "entry_date": "2026-11-26",
                "lines": [{
                    "description": "Basmati Rice",
                    "quantity": 2.0,
                    "unit_price_minor": 10000,
                    "sku": "RICE-5KG",
                    "unit": "bag",
                    "hsn_code": "1006",
                    "discount_value": 10.0,
                    "tax_rate": 5.0
                }],
                "bill_discount_value": 1000.0,
                "bill_discount_is_percent": false,
                "outlet": "Main Counter",
                "salesperson": "Asha",
                "vehicle": "KA-01-AB-1234",
                "payment_reference": "UPI-998877",
                "is_interstate": true,
                "paid_now_minor": 17850,
                "method": "upi"
            })
            .to_string(),
        ))
        .unwrap();

    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let sale = &body["sale"];

    // Line gross = 20000, line discount 10% = 2000 -> line net = 18000
    // Bill discount flat = 1000 -> taxable subtotal = 17000
    // Tax 5% of 17000 = 850 -> Total = 17850
    assert_eq!(sale["subtotal_minor"], 17000);
    assert_eq!(sale["tax_minor"], 850);
    assert_eq!(sale["amount_minor"], 17850);
    assert_eq!(sale["bill_discount_value"], 1000.0);
    assert_eq!(sale["bill_discount_is_percent"], false);
    assert_eq!(sale["outlet"], "Main Counter");
    assert_eq!(sale["salesperson"], "Asha");
    assert_eq!(sale["vehicle"], "KA-01-AB-1234");
    assert_eq!(sale["payment_reference"], "UPI-998877");
    assert_eq!(sale["is_interstate"], true);

    let line0 = &sale["lines"][0];
    assert_eq!(line0["sku"], "RICE-5KG");
    assert_eq!(line0["unit"], "bag");
    assert_eq!(line0["hsn_code"], "1006");
    assert_eq!(line0["discount_value"], 10.0);
    assert_eq!(line0["discount_is_percent"], true);
    assert_eq!(line0["amount_minor"], 18000);
    assert_eq!(line0["tax_rate"], 5.0);
    assert_eq!(line0["tax_minor"], 850);

    // Also surfaced via /sales/{id}
    let sale_id = sale["id"].as_i64().unwrap();
    let get_req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/1/sales/{}", sale_id))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let get_res = app.clone().oneshot(get_req).await.unwrap();
    assert_eq!(get_res.status(), StatusCode::OK);
    let get_body: Value =
        serde_json::from_slice(&get_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(get_body["outlet"], "Main Counter");
    assert_eq!(get_body["lines"][0]["hsn_code"], "1006");
}

#[tokio::test]
async fn test_record_sale_atomic_rollback_on_mid_transaction_failure() {
    let state = setup_domain4_test_db().await;
    let conn = state.db.connect().unwrap();
    conn.execute(
        "INSERT INTO clients (id, org_id, name, status) VALUES (10, 1, 'Rollback Buyer', 'Active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO items (id, org_id, name, price_minor, track_stock) VALUES (1, 1, 'Widget', 5000, 1)",
        (),
    )
    .await
    .unwrap();

    // Simulate mid-transaction failure right when payment event is emitted (after SALE insert & stock deduction)
    conn.execute(
        r#"CREATE TRIGGER fail_payment_event BEFORE INSERT ON events
           WHEN NEW.event_type = 'account.payment_recorded'
           BEGIN
               SELECT RAISE(ABORT, 'simulated failure mid-sale');
           END"#,
        (),
    )
    .await
    .unwrap();

    let app = create_router(state.clone());
    let token = create_auth_token(1, "owner@retail.com", &state.config.jwt_secret);

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/customer-accounts/10/sales")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .header("Idempotency-Key", "rollback-key-1")
        .body(Body::from(
            json!({
                "entry_date": "2026-11-26",
                "lines": [{ "description": "Widget", "quantity": 2.0, "unit_price_minor": 5000, "item_id": 1 }],
                "paid_now_minor": 10000,
                "method": "cash"
            })
            .to_string(),
        ))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::INTERNAL_SERVER_ERROR);

    // Every write (SALE, stock_movements, events, idempotency_keys) must be rolled back
    for table in [
        "account_entries",
        "stock_movements",
        "events",
        "idempotency_keys",
    ] {
        let mut r = conn
            .query(&format!("SELECT COUNT(*) FROM {}", table), ())
            .await
            .unwrap();
        let count = r.next().await.unwrap().unwrap().get::<i64>(0).unwrap();
        assert_eq!(
            count, 0,
            "Expected 0 rows in {} after atomic rollback",
            table
        );
    }
}

#[tokio::test]
async fn test_credit_check_and_customer_import_contract_shapes() {
    let state = setup_domain4_test_db().await;
    let app = create_router(state.clone());
    let token = create_auth_token(1, "owner@retail.com", &state.config.jwt_secret);

    // Import customers (dry run and commit)
    let import_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/customer-accounts/import")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "dry_run": false,
                        "rows": [{
                            "name": "Contract Customer",
                            "phone": "9999999999",
                            "opening_balance_minor": 1500,
                            "credit_limit_minor": 5000,
                            "credit_days": 15
                        }]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(import_res.status(), StatusCode::OK);
    let import_json: Value =
        serde_json::from_slice(&import_res.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(import_json["dry_run"], false);
    assert_eq!(import_json["created"], 1);
    assert_eq!(import_json["balances"], 1);
    assert_eq!(import_json["balance_total_minor"], 1500);
    assert_eq!(import_json["terms_set"], 1);
    assert!(import_json["errors"].as_array().unwrap().is_empty());
    assert!(import_json["warnings"].as_array().unwrap().is_empty());
    assert_eq!(import_json["results"][0]["action"], "create");
    assert_eq!(import_json["results"][0]["balance_added"], true);
    let cid = import_json["results"][0]["client_id"].as_i64().unwrap();

    // Verify credit-check schema keys match creditCheckSchema
    let cc_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!(
                    "/api/v1/organizations/1/customer-accounts/{}/credit-check?amount_minor=4000",
                    cid
                ))
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cc_res.status(), StatusCode::OK);
    let cc_json: Value =
        serde_json::from_slice(&cc_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(cc_json["limit_minor"], 5000);
    assert_eq!(cc_json["balance_minor"], 1500);
    assert_eq!(cc_json["balance_after_minor"], 5500);
    assert_eq!(cc_json["over_by_minor"], 500);
    assert_eq!(cc_json["policy"], "off");
    assert_eq!(cc_json["allowed"], true);

    // Negative offset/limit pagination must clamp safely without crashing
    let page_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/api/v1/organizations/1/customer-accounts?offset=-50&limit=0")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(page_res.status(), StatusCode::OK);

    // Zero or negative customer account adjustment must return 422
    for bad_amt in [0, -250] {
        let adj_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/api/v1/organizations/1/customer-accounts/{}/adjustments",
                        cid
                    ))
                    .header("Authorization", format!("Bearer {}", token))
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        serde_json::to_vec(&json!({
                            "direction": "charge",
                            "amount_minor": bad_amt,
                            "reason": "invalid"
                        }))
                        .unwrap(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(adj_res.status(), StatusCode::UNPROCESSABLE_ENTITY);
    }
}

#[tokio::test]
async fn test_sale_split_tender_creates_multiple_payments() {
    let state = setup_domain4_test_db().await;
    let app = create_router(state.clone());
    let token = create_auth_token(1, "owner@retail.com", &state.config.jwt_secret);

    let c_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/clients")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(json!({ "name": "Split Buyer" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(c_res.status(), StatusCode::OK);
    let c_json: Value =
        serde_json::from_slice(&c_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let cid = c_json["id"].as_i64().unwrap();

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/v1/organizations/1/customer-accounts/{}/sales", cid))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "entry_date": "2026-11-26",
                        "amount_minor": 10000,
                        "tenders": [
                            { "method": "cash", "amount_minor": 6000 },
                            { "method": "upi", "amount_minor": 4000, "payment_reference": "UTR-SPLIT-1" }
                        ]
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    let stmt_res = app
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!(
                    "/api/v1/organizations/1/customer-accounts/{}/statement",
                    cid
                ))
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(stmt_res.status(), StatusCode::OK);
    let body: Value =
        serde_json::from_slice(&stmt_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(body["summary"]["balance_minor"], 0);
    let entries = body["entries"].as_array().unwrap();
    let payments: Vec<_> = entries
        .iter()
        .filter(|e| e["entry_type"] == "PAYMENT")
        .collect();
    assert_eq!(payments.len(), 2);
}

#[tokio::test]
async fn test_suppliers_purchase_bill_restocks_inventory_and_tracks_payable() {
    let state = setup_domain4_test_db().await;
    let app = create_router(state.clone());
    let token = create_auth_token(1, "owner@retail.com", &state.config.jwt_secret);

    // Enable suppliers module & ensure tables exist in minimal test DB
    let conn = state.db.connect().unwrap();
    conn.execute(
        "UPDATE orgs SET enabled_modules = '[\"dashboard\", \"price_book\", \"inventory\", \"suppliers\"]' WHERE id = 1",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        r#"CREATE TABLE IF NOT EXISTS suppliers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            org_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            phone TEXT,
            email TEXT,
            tax_id TEXT,
            payment_terms_days INTEGER NOT NULL DEFAULT 30,
            address TEXT,
            notes TEXT,
            status TEXT NOT NULL DEFAULT 'Active',
            meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();
    conn.execute(
        r#"CREATE TABLE IF NOT EXISTS purchase_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            org_id INTEGER NOT NULL,
            supplier_id INTEGER NOT NULL,
            entry_type TEXT NOT NULL CHECK(entry_type IN ('BILL', 'PAYMENT')),
            direction TEXT NOT NULL CHECK(direction IN ('CREDIT', 'DEBIT')),
            amount_minor INTEGER NOT NULL,
            currency TEXT NOT NULL,
            entry_date TEXT NOT NULL,
            due_date TEXT,
            reference_no TEXT NOT NULL,
            method TEXT,
            note TEXT NOT NULL DEFAULT '',
            items_json TEXT NOT NULL DEFAULT '[]',
            project_id INTEGER,
            created_by_user_id INTEGER,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    // Create tracked item
    let item_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/items")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "name": "Copper Cable",
                        "sku": "CC-100",
                        "unit": "mtr",
                        "price_minor": 15000,
                        "cost_price_minor": 10000,
                        "track_stock": true
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(item_res.status(), StatusCode::OK);
    let item_json: Value =
        serde_json::from_slice(&item_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let item_id = item_json["id"].as_i64().unwrap();

    // Create supplier
    let sup_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/suppliers")
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({ "name": "Apex Electricals", "phone": "9876543210" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(sup_res.status(), StatusCode::CREATED);
    let sup_json: Value =
        serde_json::from_slice(&sup_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let sup_id = sup_json["id"].as_i64().unwrap();

    // Record purchase bill for 5 units @ 11000 minor, with 20000 paid now
    let bill_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/suppliers/{}/bills",
                    sup_id
                ))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "entry_date": "2026-11-26",
                        "lines": [{
                            "item_id": item_id,
                            "description": "Copper Cable",
                            "quantity": 5.0,
                            "unit_cost_minor": 11000
                        }],
                        "paid_now_minor": 20000,
                        "method": "bank"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let bill_status = bill_res.status();
    let bill_bytes = bill_res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(
        bill_status,
        StatusCode::CREATED,
        "bill failed: {}",
        String::from_utf8_lossy(&bill_bytes)
    );
    let stmt_json: Value = serde_json::from_slice(&bill_bytes).unwrap();
    assert_eq!(stmt_json["summary"]["total_billed_minor"], 55000);
    assert_eq!(stmt_json["summary"]["total_paid_minor"], 20000);
    assert_eq!(stmt_json["summary"]["balance_minor"], 35000);

    // Verify stock_movements received +5000 milli (5.0 units)
    {
        let mut rows = conn
            .query(
                "SELECT COALESCE(SUM(quantity_milli), 0) FROM stock_movements WHERE org_id = 1 AND item_id = ?",
                [item_id],
            )
            .await
            .unwrap();
        let stock_milli = rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap();
        assert_eq!(stock_milli, 5000);
    }

    // Update supplier with multi-line address and structured address_components in meta_json
    let patch_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/api/v1/organizations/1/suppliers/{}", sup_id))
                .header("Authorization", format!("Bearer {}", token))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    json!({
                        "address": "Unit 12, Industrial Park\nPhase 2\nBengaluru, Karnataka 560001\nIN",
                        "meta_json": {
                            "address_components": {
                                "address_line1": "Unit 12, Industrial Park",
                                "address_line2": "Phase 2",
                                "city": "Bengaluru",
                                "state": "Karnataka",
                                "state_code": "29",
                                "postal_code": "560001",
                                "country": "IN"
                            }
                        }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let patch_status = patch_res.status();
    let patch_bytes = patch_res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(
        patch_status,
        StatusCode::OK,
        "patch failed: {}",
        String::from_utf8_lossy(&patch_bytes)
    );
    let patched_json: Value = serde_json::from_slice(&patch_bytes).unwrap();
    assert_eq!(
        patched_json["address"],
        "Unit 12, Industrial Park\nPhase 2\nBengaluru, Karnataka 560001\nIN"
    );
    assert_eq!(
        patched_json["meta_json"]["address_components"]["city"],
        "Bengaluru"
    );
}

#[tokio::test]
async fn archived_price_list_search_pages_only_archived_matches() {
    let state = setup_domain4_test_db().await;
    let conn = state.conn().unwrap();
    conn.execute("INSERT INTO price_lists (org_id, name, archived_at) VALUES (1, 'Active alpha', NULL), (1, 'Archived alpha', '2026-01-01'), (1, 'Archived beta', '2026-01-01')", ()).await.unwrap();
    let result =
        rust_api::db::price_lists::list_price_lists(&conn, 1, Some("alpha"), false, true, 1, 0)
            .await
            .unwrap();
    assert_eq!(result["total"], 1);
    assert_eq!(result["data"][0]["name"], "Archived alpha");
    let next = rust_api::db::price_lists::list_price_lists(&conn, 1, None, false, true, 1, 1)
        .await
        .unwrap();
    assert_eq!(next["total"], 2);
    assert_eq!(next["data"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn test_list_sales_search_metadata_items_malformed_and_settlement() {
    let state = setup_domain4_test_db().await;
    let conn = state.conn().unwrap();

    // Org 1 clients: Alpha Mart for the rich sale, Bad Mart for malformed JSON rows.
    conn.execute(
        "INSERT INTO clients (id, org_id, name, phone, contact_name, status) VALUES \
         (100, 1, 'Alpha Mart', '+971501234567', 'Tariq Manager', 'Active'), \
         (300, 1, 'Bad Mart', '+971501111111', 'Bad Contact', 'Active'), \
         (200, 2, 'Foreign Mart', '+971509999999', 'Foreign Contact', 'Active')",
        (),
    )
    .await
    .unwrap();

    // Rich sale with POS_META_KEYS, excluded keys, multi-line items, and literal % / _ text.
    conn.execute(
        "INSERT INTO account_entries \
         (id, org_id, client_id, entry_type, direction, amount_minor, currency, entry_date, reference_no, note, items_json, status, meta_json) \
         VALUES (1001, 1, 100, 'SALE', 'DEBIT', 10000, 'AED', '2026-10-20', 'S-1001', \
                 'Promo 10% off batch_7', \
                 '[{\"description\":\"Widget Alpha\",\"sku\":\"SKU-W1\",\"quantity\":1,\"unit_price_minor\":5000,\"amount_minor\":5000},{\"description\":\"Widget Alpha Pro\",\"sku\":\"SKU-W2\",\"quantity\":1,\"unit_price_minor\":5000,\"amount_minor\":5000}]', \
                 'active', \
                 '{\"outlet\":\"Deira Branch\",\"salesperson\":\"Sana\",\"vehicle\":\"DXB-4421\",\"payment_reference\":\"UPI-9988\",\"bill_discount_value\":15,\"internal_secret\":\"TOPSECRET\",\"tax\":{\"inclusive\":true}}')",
        (),
    )
    .await
    .unwrap();

    // Later partial payment that does NOT match any search query on the sale.
    conn.execute(
        "INSERT INTO account_entries \
         (id, org_id, client_id, entry_type, direction, amount_minor, currency, entry_date, reference_no, method, status, meta_json) \
         VALUES (1002, 1, 100, 'PAYMENT', 'CREDIT', 4000, 'AED', '2026-10-22', 'R-1002', 'cash', 'active', '{}')",
        (),
    )
    .await
    .unwrap();

    // Malformed / unexpected JSON rows in the same org must not break search.
    conn.execute(
        "INSERT INTO account_entries \
         (id, org_id, client_id, entry_type, direction, amount_minor, currency, entry_date, reference_no, note, items_json, status, meta_json) \
         VALUES \
         (1003, 1, 300, 'SALE', 'DEBIT', 2000, 'AED', '2026-10-21', 'S-BAD1', '', '{broken', 'active', '{broken'), \
         (1004, 1, 300, 'SALE', 'DEBIT', 2000, 'AED', '2026-10-21', 'S-BAD2', '', '{}', 'active', '{\"outlet\":123,\"salesperson\":true,\"vehicle\":[\"a\"]}'), \
         (1005, 1, 300, 'SALE', 'DEBIT', 2000, 'AED', '2026-10-21', 'S-BAD3', '', '[\"raw\",42,null,[\"nested\"],{\"description\":99,\"sku\":true}]', 'active', NULL)",
        (),
    )
    .await
    .unwrap();

    // Org 2 sale with matching outlet must stay isolated.
    conn.execute(
        "INSERT INTO account_entries \
         (id, org_id, client_id, entry_type, direction, amount_minor, currency, entry_date, reference_no, note, items_json, status, meta_json) \
         VALUES (2001, 2, 200, 'SALE', 'DEBIT', 5000, 'AED', '2026-10-20', 'S-2001', '', '[]', 'active', '{\"outlet\":\"Deira Branch\"}')",
        (),
    )
    .await
    .unwrap();

    // Matches note, phone, contact_name, allowlisted POS_META_KEYS, and items_json (description & sku) without duplicates.
    for needle in [
        "10% off",
        "batch_7",
        "501234567",
        "tariq manager",
        "deira branch",
        "sana",
        "dxb-4421",
        "upi-9988",
        "widget alpha",
        "sku-w2",
    ] {
        let res = rust_api::db::sales::list_sales(
            &conn,
            1,
            None,
            None,
            None,
            None,
            None,
            false,
            Some(needle),
            "date_desc",
            true,
            1,
            0,
        )
        .await
        .unwrap();
        assert_eq!(res["total"], 1, "expected 1 match for {needle:?}");
        assert_eq!(res["data"][0]["id"], 1001, "wrong row for {needle:?}");
        // Full-ledger settlement safeguard: payment R-1002 is still applied even though it does not match q.
        assert_eq!(res["data"][0]["settled_minor"], 4000);
        assert_eq!(res["data"][0]["remaining_minor"], 6000);
        assert_eq!(res["data"][0]["status"], "partly_paid");
    }

    // Literal wildcard escaping: 'batchX7' must NOT match 'batch_7'.
    let wildcard = rust_api::db::sales::list_sales(
        &conn,
        1,
        None,
        None,
        None,
        None,
        None,
        false,
        Some("batchX7"),
        "date_desc",
        true,
        50,
        0,
    )
    .await
    .unwrap();
    assert_eq!(wildcard["total"], 0);

    // Excluded metadata keys must NOT match.
    for excluded in ["topsecret", "inclusive", "internal_secret"] {
        let res = rust_api::db::sales::list_sales(
            &conn,
            1,
            None,
            None,
            None,
            None,
            None,
            false,
            Some(excluded),
            "date_desc",
            true,
            50,
            0,
        )
        .await
        .unwrap();
        assert_eq!(res["total"], 0, "excluded key matched: {excluded:?}");
    }
}
