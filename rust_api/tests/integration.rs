use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use rust_api::{routes::create_router, state::AppState};
use serde_json::Value;
use std::sync::Arc;
use tower::ServiceExt;

// Helper to set up a local in-memory libsql for testing
async fn setup_test_db() -> AppState {
    let db = libsql::Builder::new_local(":memory:")
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();

    // Create table schema matching Python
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

    // Insert dummy data
    conn.execute(
        r#"INSERT INTO orgs (id, slug, name, tagline) VALUES (1, 'test-org', 'Test Org', 'A great org')"#,
        (),
    )
    .await
    .unwrap();

    AppState { db: Arc::new(conn) }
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

    let body = response.into_body().collect().await.unwrap().to_bytes();
    let body_json: Value = serde_json::from_slice(&body).unwrap();

    assert_eq!(body_json["status"], "ok");
}

#[tokio::test]
async fn test_get_organization_found() {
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

    assert_eq!(response.status(), StatusCode::OK);

    let body = response.into_body().collect().await.unwrap().to_bytes();
    let org: Value = serde_json::from_slice(&body).unwrap();

    assert_eq!(org["id"], 1);
    assert_eq!(org["slug"], "test-org");
    assert_eq!(org["name"], "Test Org");
    assert_eq!(org["tagline"], "A great org");

    // Check dynamic meta_json defaults
    assert!(org["meta_json"].is_object());
    assert!(org["enabled_modules"].is_array());
}

#[tokio::test]
async fn test_get_organization_not_found() {
    let state = setup_test_db().await;
    let app = create_router(state);

    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/organizations/999")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::NOT_FOUND);

    let body = response.into_body().collect().await.unwrap().to_bytes();
    let err: Value = serde_json::from_slice(&body).unwrap();

    assert_eq!(err["detail"], "Organization not found");
}
