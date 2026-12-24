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

async fn setup_test_app() -> (AppState, i64, i64, String) {
    let db_path = std::env::temp_dir().join(format!("test_orgs_{}.db", uuid::Uuid::new_v4()));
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

    // Seed some org modules for org 1
    for m in &["dashboard", "clients", "invoices"] {
        conn.execute(
            "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (1, ?, 1)",
            [libsql::Value::Text(m.to_string())],
        )
        .await
        .unwrap();
    }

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
async fn organization_response_and_export_exclude_smtp_secrets() {
    let (state, _, _, token) = setup_test_app().await;
    let conn = state.conn().unwrap();
    conn.execute(
        "UPDATE orgs SET email_settings_json = '{\"mode\":\"smtp\",\"smtp_password_enc\":\"secret-ciphertext\"}' WHERE id = 1",
        (),
    ).await.unwrap();
    let export = rust_api::db::tenant::export_org(&conn, 1, false, Some(1))
        .await
        .unwrap();
    assert_eq!(export["organization"]["id"], 1);
    assert!(export["organization"].get("email_settings_json").is_none());
    let app = create_router(state);
    let request = Request::builder()
        .uri("/api/v1/organizations/1")
        .header("authorization", format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();
    let (status, body) = read_json(app.oneshot(request).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.get("email_settings_json").is_none());
}

#[tokio::test]
async fn competing_owner_removals_keep_an_owner() {
    let (state, _, _, _) = setup_test_app().await;
    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO users (id, username, password_hash) VALUES (2, 'second_owner', 'hash')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 2, 'owner')",
        (),
    )
    .await
    .unwrap();
    let first = state.conn().unwrap();
    let second = state.conn().unwrap();
    let (a, b) = tokio::join!(
        rust_api::db::organizations::remove_member(&first, 1, 1, false, 2),
        rust_api::db::organizations::remove_member(&second, 1, 2, false, 1),
    );
    assert!(a.is_err() || b.is_err());
    let mut rows = conn
        .query(
            "SELECT COUNT(*) FROM org_members WHERE org_id = 1 AND role = 'owner'",
            (),
        )
        .await
        .unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        1
    );
}

#[tokio::test]
async fn test_list_organizations() {
    let (state, _, _, token) = setup_test_app().await;
    let app = create_router(state);

    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;

    assert_eq!(status, StatusCode::OK);
    let list = body.as_array().expect("expected array of orgs");
    assert_eq!(list.len(), 1);
    assert_eq!(list[0]["name"], "Test Corp");
    assert_eq!(list[0]["role"], "owner");
}

#[tokio::test]
async fn test_create_organization_with_preset() {
    let (state, _, _, token) = setup_test_app().await;
    let app = create_router(state);

    let payload = json!({
        "name": "Acme Builders",
        "business_type": "subcontractor",
        "currency": "$"
    });

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&payload).unwrap()))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["name"], "Acme Builders");
    assert_eq!(body["business_type"], "subcontractor");
    assert_eq!(body["currency"], "$");
    assert!(body["id"].as_i64().is_some());

    let org_id = body["id"].as_i64().unwrap();
    assert!(org_id > 0);
}

#[tokio::test]
async fn test_create_organization_validation_empty_name() {
    let (state, _, _, token) = setup_test_app().await;
    let app = create_router(state);

    let payload = json!({
        "name": "   ",
        "business_type": "custom"
    });

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&payload).unwrap()))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;

    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["detail"], "Organization name cannot be empty");
}

#[tokio::test]
async fn test_create_organization_validation_module_dependency() {
    let (state, _, _, token) = setup_test_app().await;
    let app = create_router(state);

    // inventory requires price_book
    let payload = json!({
        "name": "Missing Dep Corp",
        "business_type": "custom",
        "enabled_modules": ["inventory"]
    });

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&payload).unwrap()))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;

    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(body["detail"].as_str().unwrap().contains("requires"));
}

#[tokio::test]
async fn test_get_and_update_organization() {
    let (state, _, _, token) = setup_test_app().await;
    let app = create_router(state);

    // 1. GET org
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["name"], "Test Corp");

    // 2. PUT update org
    let update_payload = json!({
        "name": "Updated Corp",
        "currency": "₹",
        "brand_color": "123456",
        "tagline": "Building the future"
    });

    let req = Request::builder()
        .method("PUT")
        .uri("/api/v1/organizations/1")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&update_payload).unwrap()))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["name"], "Updated Corp");
    assert_eq!(body["brand_color"], "123456");
    assert_eq!(body["tagline"], "Building the future");
}

#[tokio::test]
async fn test_members_management_flow() {
    let (state, _, _, token) = setup_test_app().await;
    let app = create_router(state);

    // 1. List members
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/members")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    let members = body.as_array().unwrap();
    assert_eq!(members.len(), 1);
    assert_eq!(members[0]["role"], "owner");

    // 2. Add new member
    let add_payload = json!({
        "display_name": "New Team Member",
        "email": "teammate@example.com",
        "role": "member",
        "password": "SecurePassword123!"
    });

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/members")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&add_payload).unwrap()))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["role"], "member");
    let new_user_id = body["user_id"].as_i64().expect("expected user_id");

    // 3. Promote member to admin
    let role_payload = json!({
        "role": "admin"
    });

    let req = Request::builder()
        .method("PUT")
        .uri(format!(
            "/api/v1/organizations/1/members/{}/role",
            new_user_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&role_payload).unwrap()))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["role"], "admin");

    // 4. Reset member password
    let pwd_payload = json!({
        "password": "NewSecretPassword123!"
    });

    let req = Request::builder()
        .method("PUT")
        .uri(format!(
            "/api/v1/organizations/1/members/{}/password",
            new_user_id
        ))
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&pwd_payload).unwrap()))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["new_password"], "NewSecretPassword123!");

    // 5. Try to remove last owner (user 1) -> must fail with 409 Conflict
    let req = Request::builder()
        .method("DELETE")
        .uri("/api/v1/organizations/1/members/1")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(
        body["detail"]
            .as_str()
            .unwrap()
            .contains("at least one owner")
    );

    // 6. Remove member (new_user_id)
    let req = Request::builder()
        .method("DELETE")
        .uri(format!("/api/v1/organizations/1/members/{}", new_user_id))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn test_modules_and_preset_application() {
    let (state, _, _, token) = setup_test_app().await;
    let app = create_router(state);

    // 1. List modules
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/modules")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    let modules = body.as_array().expect("expected modules array");
    assert!(!modules.is_empty());

    // 2. Update modules
    let update_mod_payload = json!({
        "enabled_modules": ["dashboard", "clients", "invoices", "projects"]
    });

    let req = Request::builder()
        .method("PUT")
        .uri("/api/v1/organizations/1/modules")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&update_mod_payload).unwrap()))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    let enabled = body.as_array().unwrap();
    assert!(enabled.iter().any(|m| m.as_str() == Some("projects")));

    // 3. Dry run apply preset
    let preset_dry_payload = json!({
        "business_type": "agency",
        "dry_run": true
    });

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/apply-preset")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&preset_dry_payload).unwrap()))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["dry_run"], true);
    assert!(body["modules_enabled"].is_array());

    // 4. Apply preset for real
    let preset_apply_payload = json!({
        "business_type": "agency",
        "dry_run": false
    });

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/apply-preset")
        .header("Authorization", format!("Bearer {}", token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&preset_apply_payload).unwrap(),
        ))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["business_type"], "agency");
    assert!(body["changes"].is_object());
}

#[tokio::test]
async fn member_creation_rolls_back_if_employee_creation_fails() {
    let (state, _, _, _) = setup_test_app().await;
    let conn = state.conn().unwrap();
    conn.execute("CREATE TRIGGER reject_test_employee BEFORE INSERT ON employees WHEN NEW.email = 'new-member@example.test' BEGIN SELECT RAISE(ABORT, 'employee write failed'); END", ()).await.unwrap();
    let result = rust_api::db::organizations::add_member(
        &conn,
        1,
        "owner",
        1,
        false,
        "new-member@example.test",
        "New Member",
        "member",
        Some("a sufficiently long password"),
        true,
        None,
        None,
        None,
    )
    .await;
    assert!(result.is_err());
    let mut rows = conn
        .query(
            "SELECT COUNT(*) FROM users WHERE email = 'new-member@example.test'",
            (),
        )
        .await
        .unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        0
    );
}

#[tokio::test]
async fn role_assignment_enforces_effective_modules_and_blocks_generic_employee_role() {
    let (state, _, _, _) = setup_test_app().await;
    let conn = state.conn().unwrap();

    // Generic employee role assignment must be rejected on both add_member and set_member_role.
    let err = rust_api::db::organizations::add_member(
        &conn,
        1,
        "owner",
        1,
        false,
        "worker-direct@example.test",
        "Worker Direct",
        "employee",
        Some("a sufficiently long password"),
        false,
        None,
        None,
        None,
    )
    .await
    .unwrap_err();
    assert!(matches!(
        err,
        rust_api::error::AppError::UnprocessableEntity(_)
    ));

    // Explicitly non-retail org rejects cashier.
    conn.execute("DELETE FROM org_modules WHERE org_id = 1", ())
        .await
        .unwrap();
    for m in ["clients", "invoices", "quotes", "projects", "team"] {
        conn.execute(
            "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (1, ?, 1)",
            [m],
        )
        .await
        .unwrap();
    }
    let err = rust_api::db::organizations::validate_assignable_member_role(&conn, 1, "cashier")
        .await
        .unwrap_err();
    assert!(matches!(
        err,
        rust_api::error::AppError::UnprocessableEntity(_)
    ));

    // Legacy enabled_modules fallback (no explicit org_modules rows) resolves retail properly.
    conn.execute("DELETE FROM org_modules WHERE org_id = 1", ())
        .await
        .unwrap();
    let _ = conn
        .execute("ALTER TABLE orgs ADD COLUMN enabled_modules TEXT", ())
        .await;
    conn.execute(
        "UPDATE orgs SET enabled_modules = '[\"clients\",\"customer_accounts\",\"sales\",\"team\"]', business_type = 'subcontractor' WHERE id = 1",
        (),
    )
    .await
    .unwrap();
    rust_api::db::organizations::validate_assignable_member_role(&conn, 1, "cashier")
        .await
        .unwrap();

    // Business-type preset fallback (no org_modules, null enabled_modules).
    conn.execute(
        "UPDATE orgs SET enabled_modules = NULL, business_type = 'subcontractor' WHERE id = 1",
        (),
    )
    .await
    .unwrap();
    assert!(
        rust_api::db::organizations::validate_assignable_member_role(&conn, 1, "cashier")
            .await
            .is_err()
    );
    conn.execute(
        "UPDATE orgs SET enabled_modules = NULL, business_type = 'retail' WHERE id = 1",
        (),
    )
    .await
    .unwrap();
    rust_api::db::organizations::validate_assignable_member_role(&conn, 1, "cashier")
        .await
        .unwrap();

    // Missing dependency (sales without customer_accounts/clients) rejects cashier.
    conn.execute(
        "UPDATE orgs SET enabled_modules = '[\"sales\",\"team\"]', business_type = 'custom' WHERE id = 1",
        (),
    )
    .await
    .unwrap();
    assert!(
        rust_api::db::organizations::validate_assignable_member_role(&conn, 1, "cashier")
            .await
            .is_err()
    );

    // Existing cashier membership can be moved to a valid role even after counter modules are disabled.
    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin) VALUES (20, 'cashier_u', 'cashier@example.test', 'Cashier User', 'hash', 0)",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 20, 'cashier')",
        (),
    )
    .await
    .unwrap();
    let err = rust_api::db::organizations::set_member_role(&conn, 1, 1, false, 20, "employee")
        .await
        .unwrap_err();
    assert!(matches!(
        err,
        rust_api::error::AppError::UnprocessableEntity(_)
    ));
    let updated = rust_api::db::organizations::set_member_role(&conn, 1, 1, false, 20, "viewer")
        .await
        .unwrap();
    assert_eq!(updated["role"], "viewer");
}

#[tokio::test]
async fn cashier_allows_client_search_but_blocks_back_office_reads_and_catalog_writes() {
    let (state, _, _, _) = setup_test_app().await;
    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin) VALUES (30, 'c_user', 'c@example.test', 'Counter User', 'hash', 0)",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 30, 'cashier')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 31, 'member')",
        (),
    )
    .await
    .ok();
    for m in [
        "clients",
        "quotes",
        "employees",
        "suppliers",
        "projects",
        "price_book",
        "inventory",
        "customer_accounts",
        "sales",
    ] {
        conn.execute(
            "INSERT OR REPLACE INTO org_modules (org_id, module_id, enabled) VALUES (1, ?, 1)",
            [m],
        )
        .await
        .unwrap();
    }
    let app = create_router(state.clone());
    let cashier_token = create_token("30");

    // Allowed retail customer lookup used by Sales & Goods Ledger.
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/api/v1/organizations/1/clients/search")
                .header("Authorization", format!("Bearer {cashier_token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    // Denied back-office reads.
    for uri in [
        "/api/v1/organizations/1/quotes/analytics",
        "/api/v1/organizations/1/quotes/approval-policy",
        "/api/v1/organizations/1/quotes/1/revisions",
        "/api/v1/organizations/1/quotes/1/revisions/compare?from=1&to=2",
        "/api/v1/organizations/1/employees/archived",
        "/api/v1/organizations/1/suppliers/archived",
        "/api/v1/organizations/1/custom-fields?entity_type=project",
    ] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(uri)
                    .header("Authorization", format!("Bearer {cashier_token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::FORBIDDEN,
            "expected 403 for {uri}"
        );
    }

    // Denied catalog price change and standalone stock movement for cashier.
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri("/api/v1/organizations/1/items/1/price")
                .header("Authorization", format!("Bearer {cashier_token}"))
                .header("Content-Type", "application/json")
                .body(Body::from(r#"{"price_minor":500}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);

    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/stock-movements")
                .header("Authorization", format!("Bearer {cashier_token}"))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    r#"{"item_id":1,"quantity_milli":1000,"reason":"purchase"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);
}
