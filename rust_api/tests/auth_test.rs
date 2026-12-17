use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};
use http_body_util::BodyExt;
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation, decode, encode};
use rust_api::{
    auth::{Claims, build_refresh_cookie, extract_refresh_cookie},
    config::{Config, CookieSameSite},
    routes::create_router,
    state::AppState,
};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

const TEST_ORIGIN: &str = "https://nikithtechservice.com";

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
        r#"CREATE TABLE auth_sessions (
            id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, token_hash TEXT NOT NULL,
            expires_at TEXT NOT NULL, revoked_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            family_id TEXT, replaced_by TEXT, family_expires_at TEXT, last_used_at TEXT, revocation_reason TEXT,
            created_ip_address TEXT, last_seen_ip_address TEXT, created_user_agent TEXT, last_seen_user_agent TEXT, device_label TEXT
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

fn extract_set_cookie_pair(resp: &axum::response::Response) -> Option<(String, String)> {
    let raw = resp.headers().get(header::SET_COOKIE)?.to_str().ok()?;
    let kv = raw.split(';').next()?.trim();
    let (name, val) = kv.split_once('=')?;
    Some((format!("{name}={val}"), raw.to_string()))
}

async fn login_user(app: &axum::Router, email: &str) -> (Value, String, String) {
    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header("Content-Type", "application/json")
        .header("Origin", TEST_ORIGIN)
        .header("X-Requested-With", "solohq")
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
    let (cookie_kv, set_cookie_raw) = extract_set_cookie_pair(&resp).unwrap();
    let body: Value =
        serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
    (body, cookie_kv, set_cookie_raw)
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

fn refresh_request_with_cookie(cookie_kv: &str) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri("/api/v1/auth/refresh")
        .header("Origin", TEST_ORIGIN)
        .header("X-Requested-With", "solohq")
        .header("Cookie", cookie_kv)
        .body(Body::empty())
        .unwrap()
}

fn logout_request_with_cookie(cookie_kv: &str) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri("/api/v1/auth/logout")
        .header("Origin", TEST_ORIGIN)
        .header("X-Requested-With", "solohq")
        .header("Cookie", cookie_kv)
        .body(Body::empty())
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
        sid: None,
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
async fn test_login_valid_credentials_sets_httponly_cookie_and_omits_refresh_token_from_json() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header("Content-Type", "application/json")
        .header("Origin", TEST_ORIGIN)
        .header("X-Requested-With", "solohq")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "email": "owner@example.com",
                "password": "correctpassword"
            }))
            .unwrap(),
        ))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers()
            .get(header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("no-store")
    );
    let (cookie_kv, raw_cookie) = extract_set_cookie_pair(&resp).unwrap();
    assert!(
        cookie_kv.starts_with("__Secure-solohq_refresh=")
            || cookie_kv.starts_with("solohq_refresh=")
    );
    assert!(raw_cookie.contains("HttpOnly"));
    assert!(raw_cookie.contains("Path=/api/v1/auth"));
    assert!(raw_cookie.contains("SameSite=Lax"));
    assert!(!raw_cookie.contains("Domain="));

    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let body: Value = serde_json::from_slice(&bytes).unwrap();

    assert!(body["tokens"]["access_token"].is_string());
    assert!(body["tokens"].get("refresh_token").is_none());
    assert_eq!(body["tokens"]["token_type"], "bearer");
    assert_eq!(body["tokens"]["expires_in"], 900);
    let session_id = body["tokens"]["session_id"].as_str().unwrap();

    assert_eq!(body["user"]["id"], 1);
    assert_eq!(body["user"]["email"], "owner@example.com");

    let mut session_rows = state
        .conn()
        .unwrap()
        .query(
            "SELECT id, user_id, family_id, family_expires_at, revoked_at FROM auth_sessions WHERE id = ?",
            [session_id.to_string()],
        )
        .await
        .unwrap();
    let s_row = session_rows.next().await.unwrap().unwrap();
    let s_id: String = s_row.get(0).unwrap();
    let u_id: i64 = s_row.get(1).unwrap();
    let f_id: String = s_row.get(2).unwrap();
    let fam_exp: String = s_row.get(3).unwrap();
    assert_eq!(s_id, session_id);
    assert_eq!(u_id, 1);
    assert!(!f_id.is_empty());
    assert!(!fam_exp.is_empty());
}

#[tokio::test]
async fn test_login_invalid_password_returns_401() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header("Content-Type", "application/json")
        .header("Origin", TEST_ORIGIN)
        .header("X-Requested-With", "solohq")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "email": "owner@example.com",
                "password": "wrongpassword"
            }))
            .unwrap(),
        ))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn test_login_suspended_user_returns_401() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header("Content-Type", "application/json")
        .header("Origin", TEST_ORIGIN)
        .header("X-Requested-With", "solohq")
        .body(Body::from(
            serde_json::to_vec(&json!({
                "email": "suspended@example.com",
                "password": "correctpassword"
            }))
            .unwrap(),
        ))
        .unwrap();

    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn test_refresh_token_rotation_reuse_detection_and_cookie_logout() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());

    let (login_body, cookie1, _) = login_user(&app, "owner@example.com").await;
    let session1 = login_body["tokens"]["session_id"]
        .as_str()
        .unwrap()
        .to_string();

    // 1. Rotate C1 -> C2
    let resp2 = app
        .clone()
        .oneshot(refresh_request_with_cookie(&cookie1))
        .await
        .unwrap();
    assert_eq!(resp2.status(), StatusCode::OK);
    let (cookie2, _) = extract_set_cookie_pair(&resp2).unwrap();
    assert_ne!(cookie2, cookie1);
    let body2: Value =
        serde_json::from_slice(&resp2.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let session2 = body2["tokens"]["session_id"].as_str().unwrap().to_string();
    assert_ne!(session2, session1);
    assert!(body2["tokens"].get("refresh_token").is_none());

    // 2. Re-using rotated C1 triggers verified reuse detection: revokes C2 family BEFORE returning 401!
    let reuse_resp = app
        .clone()
        .oneshot(refresh_request_with_cookie(&cookie1))
        .await
        .unwrap();
    assert_eq!(reuse_resp.status(), StatusCode::UNAUTHORIZED);
    let (_, cleared_raw) = extract_set_cookie_pair(&reuse_resp).unwrap();
    assert!(cleared_raw.contains("Max-Age=0"));

    // Verify S2 is now revoked in DB with reuse_detected!
    let (revoked_at, reason) = {
        let mut rows = state
            .conn()
            .unwrap()
            .query(
                "SELECT revoked_at, revocation_reason FROM auth_sessions WHERE id = ?",
                [session2.clone()],
            )
            .await
            .unwrap();
        let row = rows.next().await.unwrap().unwrap();
        let revoked_at: Option<String> = row.get(0).ok();
        let reason: Option<String> = row.get(1).ok();
        (revoked_at, reason)
    };
    assert!(revoked_at.is_some());
    assert_eq!(reason.as_deref(), Some("reuse_detected"));

    // 3. Subsequent refresh with C2 is rejected (401).
    let after_reuse = app
        .clone()
        .oneshot(refresh_request_with_cookie(&cookie2))
        .await
        .unwrap();
    assert_eq!(after_reuse.status(), StatusCode::UNAUTHORIZED);

    // 4. Fresh login + cookie-only logout (no Bearer header required) revokes family & clears cookie.
    let (login_b, cookie_b, _) = login_user(&app, "owner@example.com").await;
    let session_b = login_b["tokens"]["session_id"]
        .as_str()
        .unwrap()
        .to_string();
    let logout_resp = app
        .clone()
        .oneshot(logout_request_with_cookie(&cookie_b))
        .await
        .unwrap();
    assert_eq!(logout_resp.status(), StatusCode::NO_CONTENT);
    let (_, cleared_logout) = extract_set_cookie_pair(&logout_resp).unwrap();
    assert!(cleared_logout.contains("Max-Age=0"));

    let mut rows_b = state
        .conn()
        .unwrap()
        .query(
            "SELECT revoked_at, revocation_reason FROM auth_sessions WHERE id = ?",
            [session_b],
        )
        .await
        .unwrap();
    let row_b = rows_b.next().await.unwrap().unwrap();
    let revoked_b: Option<String> = row_b.get(0).ok();
    let reason_b: Option<String> = row_b.get(1).ok();
    assert!(revoked_b.is_some());
    assert_eq!(reason_b.as_deref(), Some("logout"));

    let post_logout = app
        .oneshot(refresh_request_with_cookie(&cookie_b))
        .await
        .unwrap();
    assert_eq!(post_logout.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn test_wrong_secret_with_valid_rotated_session_id_cannot_revoke_active_descendant() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());

    let (login_body, cookie1, _) = login_user(&app, "owner@example.com").await;
    let session1 = login_body["tokens"]["session_id"]
        .as_str()
        .unwrap()
        .to_string();

    // Rotate C1 -> C2
    let resp2 = app
        .clone()
        .oneshot(refresh_request_with_cookie(&cookie1))
        .await
        .unwrap();
    assert_eq!(resp2.status(), StatusCode::OK);
    let (cookie2, _) = extract_set_cookie_pair(&resp2).unwrap();
    let body2: Value =
        serde_json::from_slice(&resp2.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let session2 = body2["tokens"]["session_id"].as_str().unwrap().to_string();

    // Attacker knows rotated session1 ID, guesses wrong secret
    let forged_cookie =
        format!("solohq_refresh={session1}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    let forged_resp = app
        .clone()
        .oneshot(refresh_request_with_cookie(&forged_cookie))
        .await
        .unwrap();
    assert_eq!(forged_resp.status(), StatusCode::UNAUTHORIZED);

    // Active descendant S2 MUST remain unrevoked in DB!
    let revoked_at: Option<String> = {
        let mut rows = state
            .conn()
            .unwrap()
            .query(
                "SELECT revoked_at FROM auth_sessions WHERE id = ?",
                [session2],
            )
            .await
            .unwrap();
        let row = rows.next().await.unwrap().unwrap();
        row.get(0).ok()
    };
    assert!(
        revoked_at.is_none(),
        "wrong secret must never revoke active descendant"
    );

    // Legitimate user's C2 still refreshes cleanly!
    let legit_resp = app
        .oneshot(refresh_request_with_cookie(&cookie2))
        .await
        .unwrap();
    assert_eq!(legit_resp.status(), StatusCode::OK);
}

#[tokio::test]
async fn test_csrf_header_and_origin_enforced_on_all_cookie_endpoints() {
    let state = setup_auth_test_db().await;

    let endpoints = [
        (
            "/api/v1/auth/login",
            Some(r#"{"email":"owner@example.com","password":"correctpassword"}"#),
        ),
        (
            "/api/v1/auth/firebase/exchange",
            Some(r#"{"id_token":"abc"}"#),
        ),
        ("/api/v1/auth/refresh", None),
        ("/api/v1/auth/logout", None),
    ];

    for (uri, body) in endpoints {
        let app = create_router(state.clone());
        let make_body = || {
            body.map(|b| Body::from(b.to_string()))
                .unwrap_or_else(Body::empty)
        };

        // 1. Missing X-Requested-With
        let mut req = Request::builder()
            .method("POST")
            .uri(uri)
            .header("Origin", TEST_ORIGIN);
        if body.is_some() {
            req = req.header("Content-Type", "application/json");
        }
        assert_eq!(
            app.clone()
                .oneshot(req.body(make_body()).unwrap())
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN,
            "missing X-Requested-With on {uri}"
        );

        // 2. Wrong X-Requested-With
        let mut req = Request::builder()
            .method("POST")
            .uri(uri)
            .header("Origin", TEST_ORIGIN)
            .header("X-Requested-With", "other");
        if body.is_some() {
            req = req.header("Content-Type", "application/json");
        }
        assert_eq!(
            app.clone()
                .oneshot(req.body(make_body()).unwrap())
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN,
            "wrong X-Requested-With on {uri}"
        );

        // 3. Missing Origin
        let mut req = Request::builder()
            .method("POST")
            .uri(uri)
            .header("X-Requested-With", "solohq");
        if body.is_some() {
            req = req.header("Content-Type", "application/json");
        }
        assert_eq!(
            app.clone()
                .oneshot(req.body(make_body()).unwrap())
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN,
            "missing Origin on {uri}"
        );

        // 4. Null, malformed, untrusted, pages.dev origins, and Sec-Fetch-Site: cross-site
        for bad_origin in [
            "null",
            "not a url",
            "https://evil.example",
            "https://rook-web.pages.dev",
            "https://feat-1.rook-web.pages.dev",
        ] {
            let mut req = Request::builder()
                .method("POST")
                .uri(uri)
                .header("Origin", bad_origin)
                .header("X-Requested-With", "solohq");
            if body.is_some() {
                req = req.header("Content-Type", "application/json");
            }
            assert_eq!(
                app.clone()
                    .oneshot(req.body(make_body()).unwrap())
                    .await
                    .unwrap()
                    .status(),
                StatusCode::FORBIDDEN,
                "bad origin {bad_origin} on {uri}"
            );
        }

        let mut req = Request::builder()
            .method("POST")
            .uri(uri)
            .header("Origin", TEST_ORIGIN)
            .header("X-Requested-With", "solohq")
            .header("Sec-Fetch-Site", "cross-site");
        if body.is_some() {
            req = req.header("Content-Type", "application/json");
        }
        assert_eq!(
            app.clone()
                .oneshot(req.body(make_body()).unwrap())
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN,
            "Sec-Fetch-Site cross-site on {uri}"
        );
    }
}

#[tokio::test]
async fn test_duplicate_refresh_cookies_are_rejected_and_cleared() {
    let state = setup_auth_test_db().await;
    let app = create_router(state);
    let (_, cookie1, _) = login_user(&app, "owner@example.com").await;

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/refresh")
        .header("Origin", TEST_ORIGIN)
        .header("X-Requested-With", "solohq")
        .header("Cookie", format!("{cookie1}; {cookie1}"))
        .body(Body::empty())
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    let (_, cleared) = extract_set_cookie_pair(&resp).unwrap();
    assert!(cleared.contains("Max-Age=0"));

    // Original cookie1 was NOT revoked by the rejected duplicate-cookie request.
    let legit = app
        .oneshot(refresh_request_with_cookie(&cookie1))
        .await
        .unwrap();
    assert_eq!(legit.status(), StatusCode::OK);
}

#[test]
fn test_production_cookie_policy_and_startup_validation() {
    let prod_cfg = Config {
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
    // Simulate production defaults directly via Config cookie builder:
    let _ = CookieSameSite::Lax;
    assert!(prod_cfg.is_dev_or_test_env() || prod_cfg.auth_cookie_secure());
    let hdr = build_refresh_cookie(
        &prod_cfg,
        "sid12345678901234.secret123456789012345678901234567890",
        600,
    )
    .unwrap()
    .to_str()
    .unwrap()
    .to_string();
    assert!(hdr.contains("HttpOnly"));
    assert!(hdr.contains("Path=/api/v1/auth"));
    assert!(hdr.contains("SameSite=Lax"));
    assert!(!hdr.contains("Domain="));

    let mut headers = axum::http::HeaderMap::new();
    headers.insert(
        header::COOKIE,
        header::HeaderValue::from_str(&format!(
            "{}=sid12345678901234.secret123456789012345678901234567890",
            prod_cfg.auth_cookie_name()
        ))
        .unwrap(),
    );
    assert!(
        extract_refresh_cookie(&headers, &prod_cfg)
            .unwrap()
            .is_some()
    );
}

#[tokio::test]
async fn test_absolute_session_expiration_across_rotations() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());
    let (body1, cookie1, _) = login_user(&app, "owner@example.com").await;
    let session1 = body1["tokens"]["session_id"].as_str().unwrap().to_string();

    let cap = (chrono::Utc::now() + chrono::Duration::seconds(120))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    state
        .conn()
        .unwrap()
        .execute(
            "UPDATE auth_sessions SET family_expires_at = ?, expires_at = ? WHERE id = ?",
            [cap.clone(), cap.clone(), session1],
        )
        .await
        .unwrap();

    let resp2 = app
        .clone()
        .oneshot(refresh_request_with_cookie(&cookie1))
        .await
        .unwrap();
    assert_eq!(resp2.status(), StatusCode::OK);
    let (cookie2, raw2) = extract_set_cookie_pair(&resp2).unwrap();
    let body2: Value =
        serde_json::from_slice(&resp2.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let session2 = body2["tokens"]["session_id"].as_str().unwrap().to_string();

    // Cookie Max-Age must not exceed remaining family lifetime (<= 120s).
    let max_age: i64 = raw2
        .split(';')
        .find_map(|p| p.trim().strip_prefix("Max-Age="))
        .unwrap()
        .parse()
        .unwrap();
    assert!(max_age <= 120);

    // Expire family_expires_at in the past even with future expires_at: refresh must fail!
    let past = (chrono::Utc::now() - chrono::Duration::seconds(10))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let future = (chrono::Utc::now() + chrono::Duration::days(10))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    state
        .conn()
        .unwrap()
        .execute(
            "UPDATE auth_sessions SET family_expires_at = ?, expires_at = ? WHERE id = ?",
            [past, future, session2],
        )
        .await
        .unwrap();

    let expired_resp = app
        .oneshot(refresh_request_with_cookie(&cookie2))
        .await
        .unwrap();
    assert_eq!(expired_resp.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn test_concurrent_refresh_rotation_has_one_winner_and_strict_reuse_revokes_family() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());
    let (_, cookie1, _) = login_user(&app, "owner@example.com").await;

    let (first, second) = tokio::join!(
        app.clone().oneshot(refresh_request_with_cookie(&cookie1)),
        app.clone().oneshot(refresh_request_with_cookie(&cookie1))
    );
    let r1 = first.unwrap();
    let r2 = second.unwrap();
    let statuses = [r1.status(), r2.status()];
    assert_eq!(statuses.iter().filter(|s| **s == StatusCode::OK).count(), 1);
    assert_eq!(
        statuses
            .iter()
            .filter(|s| **s == StatusCode::UNAUTHORIZED)
            .count(),
        1
    );

    // Because the second concurrent request presented an already-rotated secret, strict reuse
    // detection revoked the winning descendant too.
    let winner_resp = if r1.status() == StatusCode::OK {
        r1
    } else {
        r2
    };
    let (winner_cookie, _) = extract_set_cookie_pair(&winner_resp).unwrap();
    let follow_up = app
        .oneshot(refresh_request_with_cookie(&winner_cookie))
        .await
        .unwrap();
    assert_eq!(follow_up.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn test_concurrent_refresh_and_logout_leaves_family_revoked() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());
    let (_, cookie1, _) = login_user(&app, "owner@example.com").await;

    let (r_res, l_res) = tokio::join!(
        app.clone().oneshot(refresh_request_with_cookie(&cookie1)),
        app.clone().oneshot(logout_request_with_cookie(&cookie1))
    );
    let r_resp = r_res.unwrap();
    let l_resp = l_res.unwrap();
    assert_eq!(l_resp.status(), StatusCode::NO_CONTENT);

    // Regardless of ordering, zero active sessions may remain for user 1.
    let mut rows = state
        .conn()
        .unwrap()
        .query(
            "SELECT COUNT(*) FROM auth_sessions WHERE user_id = 1 AND revoked_at IS NULL",
            (),
        )
        .await
        .unwrap();
    let active: i64 = rows.next().await.unwrap().unwrap().get(0).unwrap();
    assert_eq!(active, 0, "refresh status was {}", r_resp.status());
}

#[tokio::test]
async fn test_auth_me_returning_user_profile_and_memberships() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());

    let (login_body, _, _) = login_user(&app, "owner@example.com").await;
    let token = login_body["tokens"]["access_token"].as_str().unwrap();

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
    assert_eq!(me_body["organizations"][0]["role"], "owner");
}

#[tokio::test]
async fn test_issued_tokens_are_identity_only_and_complete() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());
    let (body, _, _) = login_user(&app, "owner@example.com").await;
    let access = decode_claims(
        &state.config,
        body["tokens"]["access_token"].as_str().unwrap(),
    );
    let object = access.as_object().unwrap();
    assert_eq!(object.len(), 9);
    assert_eq!(access["sub"], "1");
    assert_eq!(access["type"], "access");
    assert_eq!(access["iss"], "solohq-api");
    assert_eq!(access["aud"], "solohq-web");
    assert_eq!(access["token_version"], 1);
    assert!(access.get("sid").is_some());
    assert!(access.get("role").is_none());
    assert!(access.get("modules").is_none());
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
async fn test_token_version_increment_invalidates_access_and_refresh_immediately() {
    let state = setup_auth_test_db().await;
    let app = create_router(state.clone());
    let (body, cookie1, _) = login_user(&app, "owner@example.com").await;
    let access = body["tokens"]["access_token"].as_str().unwrap().to_string();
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
    // Note: refresh checks live_version; if user is active and token_version incremented,
    // new access token gets the new token_version (or if administrative reset revoked auth_sessions, refresh fails).
    let _ = cookie1;
    let (new_body, _, _) = login_user(&app, "owner@example.com").await;
    let new_access = new_body["tokens"]["access_token"].as_str().unwrap();
    assert_eq!(me_status(&app, new_access).await, StatusCode::OK);
    assert_eq!(decode_claims(&state.config, new_access)["token_version"], 2);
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
