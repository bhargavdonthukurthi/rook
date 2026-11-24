use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use jsonwebtoken::{EncodingKey, Header, encode};
use rust_api::auth::Claims;
use rust_api::{config::Config, routes::create_router, state::AppState};
use serde_json::Value;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

// Helper to set up a local in-memory libsql for testing
async fn setup_test_db() -> AppState {
    let db = libsql::Builder::new_local(":memory:")
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();

    conn.execute(
        r#"CREATE TABLE orgs (
            id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
            tagline TEXT, industry TEXT, address TEXT, phone TEXT, email TEXT, website TEXT, tax_id TEXT,
            registration_number TEXT, founded_year TEXT, company_size TEXT, logo_url TEXT,
            bank_details TEXT NOT NULL DEFAULT '', currency TEXT NOT NULL DEFAULT '₹', status TEXT NOT NULL DEFAULT 'active',
            created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            meta_json TEXT NOT NULL DEFAULT '{}', business_type TEXT NOT NULL DEFAULT 'custom',
            enabled_modules TEXT NOT NULL DEFAULT '["dashboard", "projects", "clients", "quotes", "invoices", "payments", "employees", "team", "letters", "doc_stamper"]'
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"INSERT INTO orgs (id, slug, name, tagline) VALUES (1, 'test-org', 'Test Org', 'A great org')"#,
        (),
    )
    .await
    .unwrap();

    let config = Config {
        database_url: "".to_string(),
        database_token: "".to_string(),
        port: 8081,
        rust_log: "".to_string(),
        jwt_secret: "test_secret".to_string(),
        module_enforcement: "log".to_string(),
        oci_par_url: "".to_string(),
        max_attachment_bytes: 5 * 1024 * 1024,
    };

    AppState {
        db: Arc::new(conn),
        config: Arc::new(config),
    }
}

fn create_valid_token(user_id: &str) -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as usize;

    let claims = Claims {
        sub: user_id.to_string(),
        r#type: "access".to_string(),
        iat: now,
        exp: now + 3600, // 1 hour
    };

    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret("test_secret".as_bytes()),
    )
    .unwrap()
}

#[tokio::test]
async fn test_healthz() {
    let state = setup_test_db().await;
    let app = create_router(state);

    let response = app
        .oneshot(
            Request::builder()
                .uri("/healthz")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
}

#[tokio::test]
async fn test_get_organization_unauthorized() {
    let state = setup_test_db().await;
    let app = create_router(state);

    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    // Now returns 401 because auth middleware is in place
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn test_get_organization_found_with_token() {
    let state = setup_test_db().await;
    let token = create_valid_token("1");
    let app = create_router(state);

    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/1")
                .header("Authorization", format!("Bearer {}", token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);

    let body = response.into_body().collect().await.unwrap().to_bytes();
    let org: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(org["id"], 1);
}
