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

async fn setup_test_app() -> (AppState, String, String) {
    let db_path = std::env::temp_dir().join(format!("test_health_{}.db", uuid::Uuid::new_v4()));
    let db = Builder::new_local(db_path.to_str().unwrap())
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();

    migrate(&conn).await.unwrap();

    // User 1: super admin
    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin, status) \
         VALUES (1, 'admin', 'admin@example.com', 'Super Admin', 'hash', 1, 'active')",
        (),
    )
    .await
    .unwrap();

    // User 2: normal user
    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin, status) \
         VALUES (2, 'regular', 'regular@example.com', 'Regular User', 'hash', 0, 'active')",
        (),
    )
    .await
    .unwrap();

    // User 3: suspended user
    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin, status) \
         VALUES (3, 'suspended', 'suspended@example.com', 'Suspended User', 'hash', 0, 'suspended')",
        (),
    )
    .await
    .unwrap();

    // Org 1
    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency, status, created_by_user_id) \
         VALUES (1, 'org-alpha', 'Org Alpha', '₹', 'active', 1)",
        (),
    )
    .await
    .unwrap();

    // Org member
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 1, 'owner'), (1, 2, 'member')",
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

    let state = AppState {
        db: Arc::new(db),
        config: Arc::new(cfg),
        storage: Arc::new(ObjectStorage::new(None)),
    };

    let admin_token = create_token("1");
    let user_token = create_token("2");
    (state, admin_token, user_token)
}

#[tokio::test]
async fn test_health_and_ready() {
    let (state, _, _) = setup_test_app().await;
    let router = create_router(state);

    // GET /health
    let req = Request::get("/health").body(Body::empty()).unwrap();
    let resp = router.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "ok");

    // GET /ready
    let req = Request::get("/ready").body(Body::empty()).unwrap();
    let resp = router.oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "ready");
}

#[tokio::test]
async fn test_firebase_exchange() {
    let (state, _, _) = setup_test_app().await;
    let router = create_router(state);

    // 1. Success exchange with active user
    let token_json = json!({"email": "regular@example.com"}).to_string();
    let req = Request::post("/api/v1/auth/firebase/exchange")
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "id_token": token_json
            })
            .to_string(),
        ))
        .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["tokens"]["access_token"].is_string());
    assert_eq!(body["user"]["email"], "regular@example.com");

    // 2. Unknown email returns 404
    let unknown_json = json!({"email": "unknown@example.com"}).to_string();
    let req = Request::post("/api/v1/auth/firebase/exchange")
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "id_token": unknown_json
            })
            .to_string(),
        ))
        .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);

    // 3. Inactive/suspended user returns 403
    let suspended_json = json!({"email": "suspended@example.com"}).to_string();
    let req = Request::post("/api/v1/auth/firebase/exchange")
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "id_token": suspended_json
            })
            .to_string(),
        ))
        .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);

    // 4. Invalid token returns 401
    let req = Request::post("/api/v1/auth/firebase/exchange")
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "id_token": "not_a_valid_token"
            })
            .to_string(),
        ))
        .unwrap();

    let resp = router.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn test_observability() {
    let (state, admin_token, user_token) = setup_test_app().await;
    let router = create_router(state);

    // 1. Regular user gets 403 on test-event
    let req = Request::post("/api/v1/observability/test-event")
        .header("authorization", format!("Bearer {}", user_token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "event_name": "custom.my_event",
                "severity": "info",
                "data": {"key": "value"}
            })
            .to_string(),
        ))
        .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);

    // 2. Super admin succeeds on test-event
    let req = Request::post("/api/v1/observability/test-event")
        .header("authorization", format!("Bearer {}", admin_token))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "event_name": "custom.admin_test",
                "severity": "warn",
                "data": {"test": true}
            })
            .to_string(),
        ))
        .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "dispatched");
    assert_eq!(body["event_name"], "custom.admin_test");

    // 3. Super admin on test-error returns 500
    let req = Request::get("/api/v1/observability/test-error")
        .header("authorization", format!("Bearer {}", admin_token))
        .body(Body::empty())
        .unwrap();

    let resp = router.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::INTERNAL_SERVER_ERROR);
}
