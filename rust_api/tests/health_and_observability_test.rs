use axum::{
    Json, Router,
    body::Body,
    http::{Request, StatusCode, header},
    routing::get,
};
use base64::Engine;
use http_body_util::BodyExt;
use jsonwebtoken::{Algorithm, EncodingKey, Header, encode};
use libsql::Builder;
use rust_api::{
    auth::Claims, config::Config, migrations::migrate, routes::create_router, state::AppState,
    storage::ObjectStorage,
};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::net::TcpListener;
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

    let state = AppState::new(
        Arc::new(db),
        Arc::new(cfg),
        Arc::new(ObjectStorage::new(None)),
    );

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

const TEST_FIREBASE_PROJECT_ID: &str = "rook-test-project";
const TEST_FIREBASE_KID: &str = "test-kid-1";
const TEST_FIREBASE_MODULUS_B64: &str = "mzh-00tjLjdOj_xcrlhdDSwGjCuKZSAIbGlwQmCeEleG9FdVyOchTiZdgdnx5y6GPM9t6tEOs41HdBw8Y_jHQBeKY5jkVd_5gnaJR_XJ4pZKTJfoBhzwN0ySdsPHsEGC8xOVWj4WPk7iPn9x8GsGYh0-ZmPdw689hw7G0ejAm_oTUQV2XVMVTHf_44I_wcbovfBxYvTZlSJSyRln6zAvn8-7h1PkqfTiCFlwd5hOWFbfDhQ4O4Rz-tI16Eq7L6bUHALsSA5eoeNKWclEcK-PfzxNqSUrqubzMPeLN4-ydkDy7Xbw6nv6kh_jONX_2TWVZYf5M_lkMdItmReGNY-m1w";
const TEST_FIREBASE_PKCS1_DER_B64: &str = "MIIEpAIBAAKCAQEAmzh+00tjLjdOj/xcrlhdDSwGjCuKZSAIbGlwQmCeEleG9FdVyOchTiZdgdnx5y6GPM9t6tEOs41HdBw8Y/jHQBeKY5jkVd/5gnaJR/XJ4pZKTJfoBhzwN0ySdsPHsEGC8xOVWj4WPk7iPn9x8GsGYh0+ZmPdw689hw7G0ejAm/oTUQV2XVMVTHf/44I/wcbovfBxYvTZlSJSyRln6zAvn8+7h1PkqfTiCFlwd5hOWFbfDhQ4O4Rz+tI16Eq7L6bUHALsSA5eoeNKWclEcK+PfzxNqSUrqubzMPeLN4+ydkDy7Xbw6nv6kh/jONX/2TWVZYf5M/lkMdItmReGNY+m1wIDAQABAoIBADkE413l+xyOl48AAuHOtvvwOMWD9xZX0pBUmTbg/CA7w+j9LhebhBoLsNzS/XBRoGE1R6jzPAXMN7vY5XxJ9pO+MgmNMA+1s5fvyFVFXnCcidWiFcstFTcTK1hyaef+4MY/YuVgGlawLp8LvQS2pAUlvfbp55yLQrxausGAUUTaYYMc+GAkTZQXV1zCjd6og6nGsJrxKLFbehB2EzC/12AF7s71/uJd9AZnIiCe6s+2wKElPaDtkSXZPeOO5KqMPJLQE2ULJ8TGoJaf7SWuu0s7wiylXWfPSbLDjf64tEcOHpCfSzWGuBUQx18wp+xuBIDmTNDQ0Qa4h+3Spr5Nu70CgYEAy28i5YHqg69Pl011VH4URIPIJLeUk8Y3v36xpbdXjvUNPtNvgiDWygi3I/Jj0p4BINejIarCkAP1yQB4OxT02OsTUklBlokpkwevGTOitrlwDHPHtu5YVZYh5KNxHeyxILueLcQH9x0zakdKyK5vKFwuuxbO0T3LBwy1DLxCJFMCgYEAw1QcqbelRMluk0IHjY2WRzNq0HTOf+/eQy1lLEqEToNIyAhc2DmfPvjy9HMd3x6JA85D4wnMWQ7G/aG7mo+69cXVB/j/rSK7muI1my2GvZqhRkKtkGoC4kw2QTXW3emCqR/9LzNibJ2CMI+ATd0c4NaC3Eh1t+0Sqk0LX55bIu0CgYEAxo0l5hKyrOwCJo43IcwcQ/LK+OskXEZuSryA7ljPYHvT/amnf75FZNK0zKTawMnuF/vfABEF7EGxNgj7T87YWo61QO620RH2PcaWI2a+PNEohz7JgcWG+aGaWukakjZderEjZU+a5pjdgbErUErPuvids4RDPv2slqjUXCWx+HkCgYEAn00VB1FwJzaEyPJ8CHUlz7Hedl4dH/g389+s+L9ZQlMN4532Yp40Av6z3quX/CUCJ6lscljGYQeNQMNLppV8K/+JazQnCUQfbwT4JTOvBSl8SDoPJY1gBsGTKgHH2DoeRuKA8aLdramTyRjv0hD4AWLRXOh3oWZm559oHDahK00CgYBh4ka14FKwHW9IFXUk7e1tsPXCxCvNnFoGJm9mZnZxZbGsFi5WlTbY1uN98BtiOMT1oR42vX3Aanw//WHsuaQkDyFD52D2k3XATsoHCdY0YNz5MlQRkkoIHbGsf9tU9sgV2YaaBRNqnQTd5MjeDlo2bR+/kKkyytDhC2AQZO/r6Q==";

fn sign_test_firebase_token(claims: &Value) -> String {
    let der = base64::engine::general_purpose::STANDARD
        .decode(TEST_FIREBASE_PKCS1_DER_B64)
        .unwrap();
    let key = EncodingKey::from_rsa_der(&der);
    let mut header = Header::new(Algorithm::RS256);
    header.kid = Some(TEST_FIREBASE_KID.to_string());
    encode(&header, claims, &key).unwrap()
}

#[tokio::test]
async fn test_firebase_exchange() {
    let jwks_router = Router::new().route(
        "/jwks",
        get(|| async {
            (
                [(header::CACHE_CONTROL, "public, max-age=300")],
                Json(json!({
                    "keys": [{
                        "kty": "RSA",
                        "use": "sig",
                        "alg": "RS256",
                        "kid": TEST_FIREBASE_KID,
                        "n": TEST_FIREBASE_MODULUS_B64,
                        "e": "AQAB"
                    }]
                })),
            )
        }),
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, jwks_router).await;
    });

    unsafe {
        std::env::set_var("FIREBASE_PROJECT_ID", TEST_FIREBASE_PROJECT_ID);
        std::env::set_var("FIREBASE_JWKS_URL", format!("http://{}/jwks", addr));
    }

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let expected_iss = format!(
        "https://securetoken.google.com/{}",
        TEST_FIREBASE_PROJECT_ID
    );

    let (state, _, _) = setup_test_app().await;
    let router = create_router(state);

    // 1. Success exchange with verified RS256 Firebase ID token
    let valid_token = sign_test_firebase_token(&json!({
        "iss": expected_iss,
        "aud": TEST_FIREBASE_PROJECT_ID,
        "sub": "uid-regular-1",
        "email": "regular@example.com",
        "email_verified": true,
        "iat": now - 10,
        "auth_time": now - 10,
        "exp": now + 3600,
    }));
    let req = Request::post("/api/v1/auth/firebase/exchange")
        .header("content-type", "application/json")
        .header("origin", "https://nikithtechservice.com")
        .header("x-requested-with", "solohq")
        .body(Body::from(json!({ "id_token": valid_token }).to_string()))
        .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    let (status, body) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["tokens"]["access_token"].is_string());
    assert_eq!(body["user"]["email"], "regular@example.com");

    // 2. Unknown email with valid signature returns 404
    let unknown_token = sign_test_firebase_token(&json!({
        "iss": expected_iss,
        "aud": TEST_FIREBASE_PROJECT_ID,
        "sub": "uid-unknown-1",
        "email": "unknown@example.com",
        "email_verified": true,
        "iat": now - 10,
        "exp": now + 3600,
    }));
    let req = Request::post("/api/v1/auth/firebase/exchange")
        .header("content-type", "application/json")
        .header("origin", "https://nikithtechservice.com")
        .header("x-requested-with", "solohq")
        .body(Body::from(json!({ "id_token": unknown_token }).to_string()))
        .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);

    // 3. Inactive/suspended user with valid signature returns 403
    let suspended_token = sign_test_firebase_token(&json!({
        "iss": expected_iss,
        "aud": TEST_FIREBASE_PROJECT_ID,
        "sub": "uid-suspended-1",
        "email": "suspended@example.com",
        "email_verified": true,
        "iat": now - 10,
        "exp": now + 3600,
    }));
    let req = Request::post("/api/v1/auth/firebase/exchange")
        .header("content-type", "application/json")
        .header("origin", "https://nikithtechservice.com")
        .header("x-requested-with", "solohq")
        .body(Body::from(
            json!({ "id_token": suspended_token }).to_string(),
        ))
        .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);

    // 4. Reject unsigned JSON payload, raw email, wrong aud/iss, expired, unverified, forged HS256
    let unverified_token = sign_test_firebase_token(&json!({
        "iss": expected_iss,
        "aud": TEST_FIREBASE_PROJECT_ID,
        "sub": "uid-regular-1",
        "email": "regular@example.com",
        "email_verified": false,
        "iat": now - 10,
        "exp": now + 3600,
    }));
    let wrong_aud_token = sign_test_firebase_token(&json!({
        "iss": expected_iss,
        "aud": "other-project",
        "sub": "uid-regular-1",
        "email": "regular@example.com",
        "email_verified": true,
        "iat": now - 10,
        "exp": now + 3600,
    }));
    let expired_token = sign_test_firebase_token(&json!({
        "iss": expected_iss,
        "aud": TEST_FIREBASE_PROJECT_ID,
        "sub": "uid-regular-1",
        "email": "regular@example.com",
        "email_verified": true,
        "iat": now - 7200,
        "exp": now - 3600,
    }));
    let forged_hs256 = encode(
        &Header::default(),
        &json!({
            "iss": expected_iss,
            "aud": TEST_FIREBASE_PROJECT_ID,
            "sub": "uid-regular-1",
            "email": "regular@example.com",
            "email_verified": true,
            "iat": now - 10,
            "exp": now + 3600,
        }),
        &EncodingKey::from_secret(b"attacker-secret").unwrap(),
    )
    .unwrap();

    for bad_token in [
        json!({"email": "regular@example.com"}).to_string(),
        "regular@example.com".to_string(),
        "not_a_valid_token".to_string(),
        unverified_token,
        wrong_aud_token,
        expired_token,
        forged_hs256,
    ] {
        let req = Request::post("/api/v1/auth/firebase/exchange")
            .header("content-type", "application/json")
            .header("origin", "https://nikithtechservice.com")
            .header("x-requested-with", "solohq")
            .body(Body::from(json!({ "id_token": bad_token }).to_string()))
            .unwrap();
        let resp = router.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }

    unsafe {
        std::env::remove_var("FIREBASE_PROJECT_ID");
        std::env::remove_var("FIREBASE_JWKS_URL");
    }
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
