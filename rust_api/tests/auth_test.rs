use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation, decode, encode};
use rust_api::{auth::Claims, config::Config, routes::create_router, state::AppState};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

async fn setup_auth_test_db() -> AppState {
    let db_path = std::env::temp_dir().join(format!("test_auth_{}.db", uuid::Uuid::new_v4()));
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
            bank_details TEXT NOT NULL DEFAULT '', currency TEXT NOT NULL DEFAULT '₹', status TEXT NOT NULL DEFAULT 'active',
            created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            meta_json TEXT NOT NULL DEFAULT '{}', business_type TEXT NOT NULL DEFAULT 'custom',
            enabled_modules TEXT NOT NULL DEFAULT '["dashboard", "projects", "clients", "quotes", "invoices", "payments", "employees", "team", "letters", "doc_stamper"]',
            plan_id TEXT NOT NULL DEFAULT 'trial'
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE org_members (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('owner','admin','member','viewer')), invited_by INTEGER,
            joined_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(org_id, user_id)
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE events (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, event_type TEXT NOT NULL,
            entity_type TEXT, entity_id INTEGER, payload_json TEXT NOT NULL DEFAULT '{}',
            created_by_user_id INTEGER, ip_address TEXT, user_agent TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE auth_sessions (
            id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, token_hash TEXT NOT NULL,
            expires_at TEXT NOT NULL, revoked_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    let password_hash = bcrypt::hash("correctpassword", 4).unwrap();

    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin, status) \
         VALUES (1, 'owner_user', 'owner@example.com', 'Owner User', ?, 0, 'active')",
        [password_hash.clone()],
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin, status) \
         VALUES (2, 'admin_user', 'admin@example.com', 'Admin User', ?, 1, 'active')",
        [password_hash.clone()],
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin, status) \
         VALUES (3, 'suspended_user', 'suspended@example.com', 'Suspended User', ?, 0, 'suspended')",
        [password_hash.clone()],
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, plan_id) VALUES (1, 'test-org', 'Test Org', 'active', 'pro')",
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

    AppState::new(
        Arc::new(db),
        Arc::new(config),
        Arc::new(rust_api::storage::ObjectStorage::new(None)),
    )
}

async fn login_user(app: &axum::Router, email: &str) -> Value {
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "email": email,
                "password": "correctpassword"
            }))
            .unwrap(),
        ))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap()
}

async fn me_status(app: &axum::Router, token: &str) -> StatusCode {
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/auth/me")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    app.clone().oneshot(req).await.unwrap().status()
}

fn refresh_request(session_id: &str, refresh_token: &str) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri("/api/v1/auth/refresh")
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "session_id": session_id,
                "refresh_token": refresh_token
            }))
            .unwrap(),
        ))
        .unwrap()
}

fn test_claims(token_type: &str) -> Claims {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as usize;
    Claims {
        sub: "1".to_string(),
        r#type: token_type.to_string(),
        iss: "solohq-api".to_string(),
        aud: "solohq-web".to_string(),
        iat: now,
        exp: now + 3600,
        jti: uuid::Uuid::new_v4().to_string(),
        token_version: 1,
    }
}

fn decode_claims(config: &Config, token: &str) -> Value {
    let mut validation = Validation::new(Algorithm::HS256);
    validation.set_issuer(&[config.jwt_issuer.as_str()]);
    validation.set_audience(&[config.jwt_audience.as_str()]);
    decode::<Value>(
        token,
        &DecodingKey::from_secret(config.jwt_secret.as_bytes()).unwrap(),
        &validation,
    )
    .unwrap()
    .claims
}

#[tokio::test]
async fn test_login_valid_credentials() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());

    let req_body = json!({
        "email": "owner@example.com",
        "password": "correctpassword"
    });

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&req_body).unwrap()))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let body: Value = serde_json::from_slice(&bytes).unwrap();

    assert!(body["tokens"]["access_token"].is_string());
    assert!(body["tokens"]["refresh_token"].is_string());
    assert_eq!(body["tokens"]["token_type"], "bearer");
    assert_eq!(body["tokens"]["expires_in"], 900);
    let session_id = body["tokens"]["session_id"].as_str().unwrap();

    assert_eq!(body["user"]["id"], 1);
    assert_eq!(body["user"]["email"], "owner@example.com");
    assert_eq!(body["user"]["username"], "owner_user");

    let orgs = body["organizations"].as_array().unwrap();
    assert_eq!(orgs.len(), 1);
    assert_eq!(orgs[0]["id"], 1);
    assert_eq!(orgs[0]["role"], "owner");

    // Verify session stored in database
    let mut session_rows = state
        .conn()
        .unwrap()
        .query(
            "SELECT id, user_id, revoked_at FROM auth_sessions WHERE id = ?",
            [session_id.to_string()],
        )
        .await
        .unwrap();
    let s_row = session_rows.next().await.unwrap().unwrap();
    let s_id: String = s_row.get(0).unwrap();
    let u_id: i64 = s_row.get(1).unwrap();
    assert_eq!(s_id, session_id);
    assert_eq!(u_id, 1);

    // Verify event recorded (wait briefly for background task)
    let mut e_row = None;
    for _ in 0..20 {
        let mut event_rows = state
            .conn()
            .unwrap()
            .query(
                "SELECT event_type, created_by_user_id FROM events WHERE event_type = 'auth.login_success'",
                (),
            )
            .await
            .unwrap();
        if let Some(row) = event_rows.next().await.unwrap() {
            e_row = Some(row);
            break;
        }
        tokio::time::sleep(tokio::time::Duration::from_millis(25)).await;
    }
    let e_row = e_row.expect("Event 'auth.login_success' was not recorded");
    let event_type: String = e_row.get(0).unwrap();
    assert_eq!(event_type, "auth.login_success");
}

#[tokio::test]
async fn test_login_invalid_password_returns_401() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());

    let req_body = json!({
        "email": "owner@example.com",
        "password": "wrongpassword"
    });

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&req_body).unwrap()))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(body["detail"], "Invalid username or password");

    // Verify event recorded
    let mut event_rows = state
        .conn()
        .unwrap()
        .query(
            "SELECT event_type, payload_json FROM events WHERE event_type = 'auth.login_failed'",
            (),
        )
        .await
        .unwrap();
    let e_row = event_rows.next().await.unwrap().unwrap();
    let event_type: String = e_row.get(0).unwrap();
    assert_eq!(event_type, "auth.login_failed");
}

#[tokio::test]
async fn test_login_suspended_user_returns_401() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());

    let req_body = json!({
        "email": "suspended@example.com",
        "password": "correctpassword"
    });

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&req_body).unwrap()))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(body["detail"], "Invalid username or password");
}

#[tokio::test]
async fn test_refresh_token_rotation_and_logout() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());

    // 1. Initial Login
    let login_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "email": "owner@example.com",
                "password": "correctpassword"
            }))
            .unwrap(),
        ))
        .unwrap();

    let login_resp = app.clone().oneshot(login_req).await.unwrap();
    assert_eq!(login_resp.status(), StatusCode::OK);
    let login_body: Value =
        serde_json::from_slice(&login_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();

    let session_id = login_body["tokens"]["session_id"].as_str().unwrap();
    let refresh_token = login_body["tokens"]["refresh_token"].as_str().unwrap();

    // 2. Refresh Token Rotation
    let refresh_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/refresh")
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "session_id": session_id,
                "refresh_token": refresh_token
            }))
            .unwrap(),
        ))
        .unwrap();

    let refresh_resp = app.clone().oneshot(refresh_req).await.unwrap();
    assert_eq!(refresh_resp.status(), StatusCode::OK);
    let refresh_body: Value =
        serde_json::from_slice(&refresh_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();

    let new_access_token = refresh_body["tokens"]["access_token"].as_str().unwrap();
    let new_session_id = refresh_body["tokens"]["session_id"].as_str().unwrap();
    let new_refresh_token = refresh_body["tokens"]["refresh_token"].as_str().unwrap();

    assert_ne!(new_session_id, session_id);
    assert_ne!(new_refresh_token, refresh_token);

    // 3. Re-using old refresh token must be rejected (401)
    let re_refresh_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/refresh")
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "session_id": session_id,
                "refresh_token": refresh_token
            }))
            .unwrap(),
        ))
        .unwrap();

    let re_refresh_resp = app.clone().oneshot(re_refresh_req).await.unwrap();
    assert_eq!(re_refresh_resp.status(), StatusCode::UNAUTHORIZED);

    // 4. Logout with new session
    let logout_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/logout")
        .header("Authorization", format!("Bearer {}", new_access_token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "session_id": new_session_id
            }))
            .unwrap(),
        ))
        .unwrap();

    let logout_resp = app.clone().oneshot(logout_req).await.unwrap();
    assert_eq!(logout_resp.status(), StatusCode::NO_CONTENT);

    // 5. Trying to refresh after logout must fail (401)
    let post_logout_refresh_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/refresh")
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "session_id": new_session_id,
                "refresh_token": new_refresh_token
            }))
            .unwrap(),
        ))
        .unwrap();

    let post_logout_resp = app.oneshot(post_logout_refresh_req).await.unwrap();
    assert_eq!(post_logout_resp.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn test_auth_me_returning_user_profile_and_memberships() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());

    // Login User 1
    let login_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "email": "owner@example.com",
                "password": "correctpassword"
            }))
            .unwrap(),
        ))
        .unwrap();

    let login_resp = app.clone().oneshot(login_req).await.unwrap();
    let login_body: Value =
        serde_json::from_slice(&login_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let token = login_body["tokens"]["access_token"].as_str().unwrap();

    // Call GET /api/v1/auth/me
    let me_req = Request::builder()
        .method("GET")
        .uri("/api/v1/auth/me")
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();

    let me_resp = app.clone().oneshot(me_req).await.unwrap();
    assert_eq!(me_resp.status(), StatusCode::OK);

    let me_body: Value =
        serde_json::from_slice(&me_resp.into_body().collect().await.unwrap().to_bytes()).unwrap();

    assert_eq!(me_body["user"]["id"], 1);
    assert_eq!(me_body["user"]["username"], "owner_user");
    assert_eq!(me_body["user"]["email"], "owner@example.com");
    assert_eq!(me_body["user"]["is_super_admin"], 0);

    let orgs = me_body["organizations"].as_array().unwrap();
    assert_eq!(orgs.len(), 1);
    assert_eq!(orgs[0]["id"], 1);
    assert_eq!(orgs[0]["role"], "owner");

    // Login Super Admin (User 2)
    let sa_login_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "email": "admin@example.com",
                "password": "correctpassword"
            }))
            .unwrap(),
        ))
        .unwrap();

    let sa_login_resp = app.clone().oneshot(sa_login_req).await.unwrap();
    let sa_login_body: Value = serde_json::from_slice(
        &sa_login_resp
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    )
    .unwrap();
    let sa_token = sa_login_body["tokens"]["access_token"].as_str().unwrap();

    // Call GET /api/v1/auth/me as Super Admin
    let sa_me_req = Request::builder()
        .method("GET")
        .uri("/api/v1/auth/me")
        .header("Authorization", format!("Bearer {}", sa_token))
        .body(Body::empty())
        .unwrap();

    let sa_me_resp = app.oneshot(sa_me_req).await.unwrap();
    assert_eq!(sa_me_resp.status(), StatusCode::OK);

    let sa_me_body: Value =
        serde_json::from_slice(&sa_me_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(sa_me_body["user"]["is_super_admin"], 1);
    let sa_orgs = sa_me_body["organizations"].as_array().unwrap();
    assert_eq!(sa_orgs[0]["role"], "owner");
}

#[tokio::test]
async fn test_login_nonexistent_email_returns_401() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());

    let req_body = json!({
        "email": "nobody@example.com",
        "password": "correctpassword"
    });

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&req_body).unwrap()))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    let body: Value =
        serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(body["detail"], "Invalid username or password");
}

#[tokio::test]
async fn test_logout_unauthenticated_returns_401() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());

    let req_body = json!({
        "session_id": "test_session_id"
    });

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/logout")
        .header("Content-Type", "application/json")
        .body(Body::from(serde_json::to_vec(&req_body).unwrap()))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    let body: Value =
        serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(body["detail"], "Authentication is required");
}

#[tokio::test]
async fn test_refresh_tampered_token_returns_401() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());

    // Login first
    let login_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "email": "owner@example.com",
                "password": "correctpassword"
            }))
            .unwrap(),
        ))
        .unwrap();

    let login_resp = app.clone().oneshot(login_req).await.unwrap();
    let login_body: Value =
        serde_json::from_slice(&login_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let session_id = login_body["tokens"]["session_id"].as_str().unwrap();

    // Call refresh with wrong token
    let refresh_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/refresh")
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "session_id": session_id,
                "refresh_token": "wrong_refresh_token_value"
            }))
            .unwrap(),
        ))
        .unwrap();

    let refresh_resp = app.oneshot(refresh_req).await.unwrap();
    assert_eq!(refresh_resp.status(), StatusCode::UNAUTHORIZED);
    let err_body: Value =
        serde_json::from_slice(&refresh_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(err_body["detail"], "Invalid refresh token");
}

#[tokio::test]
async fn test_issued_tokens_are_identity_only_and_complete() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());
    let body = login_user(&app, "owner@example.com").await;
    let access = decode_claims(
        &state.config,
        body["tokens"]["access_token"].as_str().unwrap(),
    );
    let refresh = decode_claims(
        &state.config,
        body["tokens"]["refresh_token"].as_str().unwrap(),
    );

    for (claims, token_type) in [(&access, "access"), (&refresh, "refresh")] {
        let object = claims.as_object().unwrap();
        assert_eq!(object.len(), 8);
        assert_eq!(claims["sub"], "1");
        assert_eq!(claims["type"], token_type);
        assert_eq!(claims["iss"], "solohq-api");
        assert_eq!(claims["aud"], "solohq-web");
        assert_eq!(claims["token_version"], 1);
        assert!(claims["iat"].as_u64().unwrap() <= claims["exp"].as_u64().unwrap());
        assert!(uuid::Uuid::parse_str(claims["jti"].as_str().unwrap()).is_ok());
        assert!(claims.get("role").is_none());
        assert!(claims.get("modules").is_none());
    }
    assert_ne!(access["jti"], refresh["jti"]);
}

#[tokio::test]
async fn test_wrong_issuer_audience_and_algorithm_are_rejected() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());
    let secret = EncodingKey::from_secret(state.config.jwt_secret.as_bytes()).unwrap();

    let mut wrong_issuer = test_claims("access");
    wrong_issuer.iss = "wrong-issuer".to_string();
    let mut wrong_audience = test_claims("access");
    wrong_audience.aud = "wrong-audience".to_string();
    let tokens = [
        encode(&Header::new(Algorithm::HS256), &wrong_issuer, &secret).unwrap(),
        encode(&Header::new(Algorithm::HS256), &wrong_audience, &secret).unwrap(),
        encode(
            &Header::new(Algorithm::HS384),
            &test_claims("access"),
            &secret,
        )
        .unwrap(),
    ];

    for token in tokens {
        assert_eq!(me_status(&app, &token).await, StatusCode::UNAUTHORIZED);
    }
}

#[tokio::test]
async fn test_access_and_refresh_token_types_are_not_interchangeable() {
    let state = setup_auth_test_db().await;
    let app = create_router(state);
    let body = login_user(&app, "owner@example.com").await;
    let access = body["tokens"]["access_token"].as_str().unwrap();
    let refresh = body["tokens"]["refresh_token"].as_str().unwrap();
    let session_id = body["tokens"]["session_id"].as_str().unwrap();

    assert_eq!(me_status(&app, refresh).await, StatusCode::UNAUTHORIZED);
    let response = app
        .clone()
        .oneshot(refresh_request(session_id, access))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn test_token_version_increment_invalidates_access_and_refresh_immediately() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());
    let body = login_user(&app, "owner@example.com").await;
    let access = body["tokens"]["access_token"].as_str().unwrap().to_string();
    let refresh = body["tokens"]["refresh_token"]
        .as_str()
        .unwrap()
        .to_string();
    let session_id = body["tokens"]["session_id"].as_str().unwrap().to_string();
    assert_eq!(me_status(&app, &access).await, StatusCode::OK);

    state
        .conn()
        .unwrap()
        .execute(
            "UPDATE users SET token_version = token_version + 1 WHERE id = 1",
            (),
        )
        .await
        .unwrap();

    assert_eq!(me_status(&app, &access).await, StatusCode::UNAUTHORIZED);
    let response = app
        .clone()
        .oneshot(refresh_request(&session_id, &refresh))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);

    let new_body = login_user(&app, "owner@example.com").await;
    let new_access = new_body["tokens"]["access_token"].as_str().unwrap();
    assert_eq!(me_status(&app, new_access).await, StatusCode::OK);
    assert_eq!(decode_claims(&state.config, new_access)["token_version"], 2);
}

#[tokio::test]
async fn test_logout_cannot_revoke_another_users_session() {
    let state = setup_auth_test_db().await;
    let app = create_router(state);
    let owner = login_user(&app, "owner@example.com").await;
    let other = login_user(&app, "admin@example.com").await;
    let owner_session = owner["tokens"]["session_id"].as_str().unwrap();
    let owner_refresh = owner["tokens"]["refresh_token"].as_str().unwrap();
    let other_access = other["tokens"]["access_token"].as_str().unwrap();

    let logout = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/logout")
        .header("Authorization", format!("Bearer {}", other_access))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({ "session_id": owner_session })).unwrap(),
        ))
        .unwrap();
    let response = app.clone().oneshot(logout).await.unwrap();
    assert_eq!(response.status(), StatusCode::NO_CONTENT);

    let response = app
        .oneshot(refresh_request(owner_session, owner_refresh))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
}

#[tokio::test]
async fn test_concurrent_refresh_rotation_has_one_winner() {
    let state = setup_auth_test_db().await;
    let app = create_router(state);
    let body = login_user(&app, "owner@example.com").await;
    let session_id = body["tokens"]["session_id"].as_str().unwrap();
    let refresh = body["tokens"]["refresh_token"].as_str().unwrap();
    let first = refresh_request(session_id, refresh);
    let second = refresh_request(session_id, refresh);

    let (first, second) = tokio::join!(app.clone().oneshot(first), app.clone().oneshot(second));
    let statuses = [first.unwrap().status(), second.unwrap().status()];
    assert_eq!(
        statuses
            .iter()
            .filter(|status| **status == StatusCode::OK)
            .count(),
        1
    );
    assert_eq!(
        statuses
            .iter()
            .filter(|status| **status == StatusCode::UNAUTHORIZED)
            .count(),
        1
    );
}

#[tokio::test]
async fn test_refresh_revoked_session_returns_401() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());

    // Login first
    let login_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "email": "owner@example.com",
                "password": "correctpassword"
            }))
            .unwrap(),
        ))
        .unwrap();

    let login_resp = app.clone().oneshot(login_req).await.unwrap();
    let login_body: Value =
        serde_json::from_slice(&login_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let session_id = login_body["tokens"]["session_id"].as_str().unwrap();
    let refresh_token = login_body["tokens"]["refresh_token"].as_str().unwrap();
    let access_token = login_body["tokens"]["access_token"].as_str().unwrap();

    // Logout to revoke session
    let logout_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/logout")
        .header("Authorization", format!("Bearer {}", access_token))
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({ "session_id": session_id })).unwrap(),
        ))
        .unwrap();

    let logout_resp = app.clone().oneshot(logout_req).await.unwrap();
    assert_eq!(logout_resp.status(), StatusCode::NO_CONTENT);

    // Now try to refresh with the revoked session
    let refresh_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/refresh")
        .header("Content-Type", "application/json")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "session_id": session_id,
                "refresh_token": refresh_token
            }))
            .unwrap(),
        ))
        .unwrap();

    let refresh_resp = app.oneshot(refresh_req).await.unwrap();
    assert_eq!(refresh_resp.status(), StatusCode::UNAUTHORIZED);
    let err_body: Value =
        serde_json::from_slice(&refresh_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(err_body["detail"], "Invalid refresh token");
}

#[tokio::test]
async fn test_rk_live_api_key_rejected_consistently() {
    let state = setup_auth_test_db().await;
    let app = create_router(state);

    let resp = app
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/api/v1/auth/me")
                .header("Authorization", "Bearer rk_live_example_key_12345")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
}
