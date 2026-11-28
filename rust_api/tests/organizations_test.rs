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
    };

    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret("test_jwt_secret_at_least_32_bytes_long".as_bytes()),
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

    let state = AppState {
        db: Arc::new(db),
        config: Arc::new(config),
        storage: Arc::new(ObjectStorage::new(None)),
    };

    let token = create_token("1");
    (state, 1, 1, token)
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
