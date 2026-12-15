use axum::{
    Json,
    extract::{FromRef, FromRequestParts, MatchedPath, Path},
    http::{StatusCode, request::Parts},
    response::{IntoResponse, Response},
};
use jsonwebtoken::{
    Algorithm, DecodingKey, EncodingKey, Header, Validation, decode, decode_header, encode,
    jwk::JwkSet,
};
use libsql::{Connection, TransactionBehavior, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::sync::RwLock;

use crate::{db::row_to_json, error::AppError, state::AppState};

const ORG_CONTEXT_CACHE_TTL: Duration = Duration::from_secs(15);

#[derive(Debug, Clone)]
pub(crate) struct OrgContextCache {
    entries:
        std::sync::Arc<std::sync::RwLock<HashMap<(usize, i64, i64, i64), (OrgContext, Instant)>>>,
    ttl: Duration,
}

impl OrgContextCache {
    pub fn new(ttl: Duration) -> Self {
        Self {
            entries: std::sync::Arc::new(std::sync::RwLock::new(HashMap::new())),
            ttl,
        }
    }

    pub fn get(
        &self,
        db_ptr: usize,
        user_id: i64,
        org_id: i64,
        token_version: i64,
        now: Instant,
    ) -> Option<OrgContext> {
        if self.ttl.is_zero() {
            return None;
        }
        let guard = self.entries.read().ok()?;
        let (ctx, expires_at) = guard.get(&(db_ptr, user_id, org_id, token_version))?;
        if now < *expires_at {
            Some(ctx.clone())
        } else {
            None
        }
    }

    pub fn insert(
        &self,
        db_ptr: usize,
        user_id: i64,
        org_id: i64,
        token_version: i64,
        ctx: OrgContext,
        now: Instant,
    ) {
        if self.ttl.is_zero() {
            return;
        }
        if let Ok(mut guard) = self.entries.write() {
            if guard.len() > 4096 {
                guard.retain(|_, (_, exp)| *exp > now);
            }
            guard.insert(
                (db_ptr, user_id, org_id, token_version),
                (ctx, now + self.ttl),
            );
        }
    }

    pub fn invalidate_org(&self, org_id: i64) {
        if let Ok(mut guard) = self.entries.write() {
            guard.retain(|k, _| k.2 != org_id);
        }
    }

    pub fn invalidate_user(&self, user_id: i64) {
        if let Ok(mut guard) = self.entries.write() {
            guard.retain(|k, _| k.1 != user_id);
        }
    }
}

static ORG_CONTEXT_CACHE: OnceLock<OrgContextCache> = OnceLock::new();
static ORG_CONTEXT_CACHE_ENABLED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

pub fn enable_org_context_cache() {
    ORG_CONTEXT_CACHE_ENABLED.store(true, std::sync::atomic::Ordering::Relaxed);
}

fn org_context_cache_enabled() -> bool {
    ORG_CONTEXT_CACHE_ENABLED.load(std::sync::atomic::Ordering::Relaxed)
}

fn org_context_cache() -> &'static OrgContextCache {
    ORG_CONTEXT_CACHE.get_or_init(|| OrgContextCache::new(ORG_CONTEXT_CACHE_TTL))
}

pub fn invalidate_org_context_for_org(org_id: i64) {
    org_context_cache().invalidate_org(org_id);
}

pub fn invalidate_org_context_for_user(user_id: i64) {
    org_context_cache().invalidate_user(user_id);
}

#[derive(Debug, Clone)]
struct CachedJwks {
    jwks: JwkSet,
    fetched_at: Instant,
    expires_at: Instant,
}

static FIREBASE_JWKS_CACHE: OnceLock<RwLock<HashMap<String, CachedJwks>>> = OnceLock::new();

fn jwks_cache() -> &'static RwLock<HashMap<String, CachedJwks>> {
    FIREBASE_JWKS_CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

fn parse_cache_max_age(cache_control: Option<&str>) -> Duration {
    const DEFAULT_TTL: u64 = 300;
    const MIN_TTL: u64 = 60;
    const MAX_TTL: u64 = 86_400;

    let Some(header) = cache_control else {
        return Duration::from_secs(DEFAULT_TTL);
    };

    for directive in header.split(',') {
        let trimmed = directive.trim();
        if let Some(raw_secs) = trimmed
            .strip_prefix("max-age=")
            .or_else(|| trimmed.strip_prefix("MAX-AGE="))
            && let Ok(secs) = raw_secs.trim().parse::<u64>()
        {
            return Duration::from_secs(secs.clamp(MIN_TTL, MAX_TTL));
        }
    }

    Duration::from_secs(DEFAULT_TTL)
}

async fn fetch_firebase_jwks(jwks_url: &str, force_refresh: bool) -> Result<JwkSet, AppError> {
    let now = Instant::now();
    {
        let guard = jwks_cache().read().await;
        if let Some(entry) = guard.get(jwks_url) {
            if !force_refresh && now < entry.expires_at {
                return Ok(entry.jwks.clone());
            }
            // Avoid hammering Google JWKS on repeated unknown kid probes.
            if force_refresh && now.duration_since(entry.fetched_at) < Duration::from_secs(10) {
                return Ok(entry.jwks.clone());
            }
        }
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| AppError::Internal(format!("Failed to build JWKS HTTP client: {}", e)))?;

    let resp = client
        .get(jwks_url)
        .send()
        .await
        .map_err(|e| AppError::Unauthorized(format!("Failed to fetch Firebase JWKS: {}", e)))?;

    if !resp.status().is_success() {
        return Err(AppError::Unauthorized(
            "Unable to verify Firebase signing keys".to_string(),
        ));
    }

    let ttl = parse_cache_max_age(
        resp.headers()
            .get(reqwest::header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
    );
    let body = resp
        .text()
        .await
        .map_err(|e| AppError::Unauthorized(format!("Invalid Firebase JWKS response: {}", e)))?;
    let jwks: JwkSet = serde_json::from_str(&body)
        .map_err(|_| AppError::Unauthorized("Invalid Firebase JWKS payload".to_string()))?;

    let fetched_at = Instant::now();
    let mut guard = jwks_cache().write().await;
    guard.insert(
        jwks_url.to_string(),
        CachedJwks {
            jwks: jwks.clone(),
            fetched_at,
            expires_at: fetched_at + ttl,
        },
    );

    Ok(jwks)
}

#[derive(Debug, Deserialize)]
pub struct FirebaseClaims {
    pub sub: String,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub email_verified: Option<bool>,
    pub exp: u64,
    pub iat: u64,
    #[serde(default)]
    pub auth_time: Option<u64>,
}

/// Verifies a Firebase ID token's RS256 signature against Google's JWKS and
/// validates standard Firebase claims (`iss`, `aud`, `exp`, `iat`, `sub`, `email_verified`).
/// Returns the verified lowercase-ready email address on success.
pub async fn verify_firebase_id_token(
    token: &str,
    project_id: &str,
    jwks_url: &str,
) -> Result<String, AppError> {
    let trimmed_token = token.trim();
    if trimmed_token.is_empty() || trimmed_token.starts_with('{') || !trimmed_token.contains('.') {
        return Err(AppError::Unauthorized("Invalid Firebase token".to_string()));
    }

    let header = decode_header(trimmed_token)
        .map_err(|_| AppError::Unauthorized("Invalid Firebase token".to_string()))?;
    if header.alg != Algorithm::RS256 {
        return Err(AppError::Unauthorized("Invalid Firebase token".to_string()));
    }
    let kid = header
        .kid
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::Unauthorized("Invalid Firebase token".to_string()))?;

    let trimmed_project = project_id.trim();
    if trimmed_project.is_empty() {
        return Err(AppError::Internal(
            "FIREBASE_PROJECT_ID must be configured".to_string(),
        ));
    }

    let mut jwks = fetch_firebase_jwks(jwks_url, false).await?;
    let mut jwk = jwks.find(kid);
    if jwk.is_none() {
        jwks = fetch_firebase_jwks(jwks_url, true).await?;
        jwk = jwks.find(kid);
    }
    let jwk = jwk.ok_or_else(|| AppError::Unauthorized("Invalid Firebase token".to_string()))?;

    let decoding_key = DecodingKey::from_jwk(jwk)
        .map_err(|_| AppError::Unauthorized("Invalid Firebase token".to_string()))?;

    let expected_issuer = format!("https://securetoken.google.com/{}", trimmed_project);
    let mut validation = Validation::new(Algorithm::RS256);
    validation.set_audience(&[trimmed_project]);
    validation.set_issuer(&[expected_issuer]);
    validation.set_required_spec_claims(&["exp", "iat", "aud", "iss", "sub"]);
    validation.validate_exp = true;
    validation.leeway = 30;

    let token_data = decode::<FirebaseClaims>(trimmed_token, &decoding_key, &validation)
        .map_err(|_| AppError::Unauthorized("Invalid or expired Firebase token".to_string()))?;

    let claims = token_data.claims;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| AppError::Internal(e.to_string()))?
        .as_secs();

    if claims.iat > now + 60 {
        return Err(AppError::Unauthorized(
            "Invalid or expired Firebase token".to_string(),
        ));
    }
    if let Some(auth_time) = claims.auth_time
        && auth_time > now + 60
    {
        return Err(AppError::Unauthorized(
            "Invalid or expired Firebase token".to_string(),
        ));
    }
    let sub = claims.sub.trim();
    if sub.is_empty() || sub.len() > 128 {
        return Err(AppError::Unauthorized(
            "Invalid or expired Firebase token".to_string(),
        ));
    }
    if claims.email_verified != Some(true) {
        return Err(AppError::Unauthorized(
            "Firebase email address is not verified".to_string(),
        ));
    }
    let email = claims
        .email
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::Unauthorized("Firebase identity has no email address".to_string())
        })?;

    Ok(email.to_string())
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Claims {
    pub sub: String,
    pub r#type: String,
    pub iss: String,
    pub aud: String,
    pub iat: usize,
    pub exp: usize,
    pub jti: String,
    pub token_version: i64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct TokenResponse {
    pub access_token: String,
    pub refresh_token: String,
    pub token_type: String,
    pub expires_in: i64,
    pub session_id: String,
}

pub fn hash_refresh_token(token: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(token.as_bytes());
    format!("{:x}", hasher.finalize())
}

pub fn generate_token_urlsafe(byte_count: usize) -> String {
    use base64::Engine;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use rand::RngCore;

    let mut bytes = vec![0u8; byte_count];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(&bytes)
}

fn make_token(
    config: &crate::config::Config,
    user_id: i64,
    token_type: &str,
    lifetime_seconds: i64,
    token_version: i64,
) -> Result<String, AppError> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| AppError::Internal(e.to_string()))?
        .as_secs() as usize;
    let lifetime_seconds = usize::try_from(lifetime_seconds)
        .map_err(|_| AppError::Internal("Token lifetime must be positive".to_string()))?;
    let claims = Claims {
        sub: user_id.to_string(),
        r#type: token_type.to_string(),
        iss: config.jwt_issuer.clone(),
        aud: config.jwt_audience.clone(),
        iat: now,
        exp: now.saturating_add(lifetime_seconds),
        jti: uuid::Uuid::new_v4().to_string(),
        token_version,
    };
    encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(config.jwt_secret.as_bytes())
            .map_err(|e| AppError::Internal(format!("Invalid JWT signing key: {e}")))?,
    )
    .map_err(|e| AppError::Internal(format!("Failed to sign JWT: {}", e)))
}

pub fn make_access_token(
    config: &crate::config::Config,
    user_id: i64,
    token_version: i64,
) -> Result<String, AppError> {
    make_token(
        config,
        user_id,
        "access",
        config.access_token_minutes() * 60,
        token_version,
    )
}

fn decode_token(
    config: &crate::config::Config,
    token: &str,
    expected_type: &str,
) -> Result<Claims, AppError> {
    let mut validation = Validation::new(Algorithm::HS256);
    validation.algorithms = vec![Algorithm::HS256];
    validation.set_required_spec_claims(&[
        "sub",
        "type",
        "iss",
        "aud",
        "iat",
        "exp",
        "jti",
        "token_version",
    ]);
    validation.set_issuer(&[config.jwt_issuer.as_str()]);
    validation.set_audience(&[config.jwt_audience.as_str()]);
    validation.leeway = 60;

    let token_data = decode::<Claims>(
        token,
        &DecodingKey::from_secret(config.jwt_secret.as_bytes())
            .map_err(|_| AppError::Unauthorized("Invalid or expired token".to_string()))?,
        &validation,
    )
    .map_err(|_| AppError::Unauthorized("Invalid or expired token".to_string()))?;
    if token_data.claims.r#type != expected_type {
        return Err(AppError::Unauthorized(
            "Invalid or expired token".to_string(),
        ));
    }
    Ok(token_data.claims)
}

async fn current_token_version(db: &Connection, user_id: i64) -> Result<i64, AppError> {
    let mut rows = db
        .query(
            "SELECT status, token_version FROM users WHERE id = ?",
            [LibsqlValue::Integer(user_id)],
        )
        .await?;
    let row = rows
        .next()
        .await?
        .ok_or_else(|| AppError::Unauthorized("User account is unavailable".to_string()))?;
    let status: String = row.get(0).unwrap_or_default();
    let token_version: i64 = row.get(1).unwrap_or(0);
    if status != "active" {
        return Err(AppError::Unauthorized(
            "User account is unavailable".to_string(),
        ));
    }
    Ok(token_version)
}

async fn issue_tokens_for_version(
    config: &crate::config::Config,
    db: &Connection,
    user_id: i64,
    token_version: i64,
) -> Result<TokenResponse, AppError> {
    let session_id = generate_token_urlsafe(18);
    let refresh_token = make_token(
        config,
        user_id,
        "refresh",
        config.refresh_token_days() * 24 * 60 * 60,
        token_version,
    )?;
    let access_token = make_access_token(config, user_id, token_version)?;
    let expires = chrono::Utc::now() + chrono::Duration::days(config.refresh_token_days());
    let expires_iso = expires.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);

    db.execute(
        "INSERT INTO auth_sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)",
        [
            LibsqlValue::Text(session_id.clone()),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text(hash_refresh_token(&refresh_token)),
            LibsqlValue::Text(expires_iso),
        ],
    )
    .await?;

    Ok(TokenResponse {
        access_token,
        refresh_token,
        token_type: "bearer".to_string(),
        expires_in: config.access_token_minutes() * 60,
        session_id,
    })
}

pub async fn issue_tokens(
    config: &crate::config::Config,
    db: &Connection,
    user_id: i64,
) -> Result<TokenResponse, AppError> {
    let token_version = current_token_version(db, user_id).await?;
    issue_tokens_for_version(config, db, user_id, token_version).await
}

const DUMMY_PASSWORD: &str = "rook-dummy-password";

/// Hash of a throwaway password. It is verified when no real hash applies (unknown, inactive or
/// password-less accounts) so those logins cost as much as a wrong password and response time
/// does not reveal whether an account exists.
fn dummy_password_hash() -> &'static str {
    static HASH: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    HASH.get_or_init(|| bcrypt::hash(DUMMY_PASSWORD, bcrypt::DEFAULT_COST).unwrap_or_default())
}

/// bcrypt is CPU-bound (hundreds of ms), so it runs on the blocking pool instead of stalling the
/// async runtime's worker threads.
async fn verify_password_off_runtime(password: &str, hash: Option<&str>) -> bool {
    let password = password.to_owned();
    let hash = hash.map(str::to_owned);
    tokio::task::spawn_blocking(move || match hash {
        Some(h) => bcrypt::verify(&password, &h).unwrap_or(false),
        None => {
            // Equalize timing; the result is deliberately discarded.
            let _ = bcrypt::verify(&password, dummy_password_hash());
            false
        }
    })
    .await
    .unwrap_or(false)
}

pub async fn authenticate_password(
    db: &Connection,
    email: &str,
    password: &str,
) -> Result<Option<serde_json::Value>, AppError> {
    let trimmed = email.trim();
    if trimmed.is_empty() || password.is_empty() {
        return Ok(None);
    }
    let user = {
        let mut rows = db
            .query(
                "SELECT * FROM users WHERE email = ? COLLATE NOCASE LIMIT 1",
                [LibsqlValue::Text(trimmed.to_string())],
            )
            .await?;
        match rows.next().await? {
            Some(row) => Some(row_to_json(&row)?),
            None => None,
        }
    };

    // Every path below does exactly one bcrypt verification, whether or not the account exists.
    let Some(user) = user else {
        verify_password_off_runtime(password, None).await;
        return Ok(None);
    };

    let active = user.get("status").and_then(|v| v.as_str()) == Some("active");
    let password_hash = user
        .get("password_hash")
        .and_then(|v| v.as_str())
        .filter(|h| !h.is_empty());
    let hash_to_check = if active { password_hash } else { None };

    let valid = verify_password_off_runtime(password, hash_to_check).await;
    if !valid || hash_to_check.is_none() {
        return Ok(None);
    }

    Ok(Some(user))
}

pub async fn rotate_refresh_token(
    config: &crate::config::Config,
    db: &Connection,
    session_id: &str,
    refresh_token: &str,
) -> Result<(TokenResponse, i64), AppError> {
    let claims = decode_token(config, refresh_token, "refresh")
        .map_err(|_| AppError::Unauthorized("Invalid refresh token".to_string()))?;
    let user_id = claims
        .sub
        .parse::<i64>()
        .map_err(|_| AppError::Unauthorized("Invalid refresh token".to_string()))?;

    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .await?;
    let result: Result<(TokenResponse, i64), AppError> = async {
        let session = {
            let mut rows = tx
                .query(
                    "SELECT * FROM auth_sessions WHERE id = ? AND user_id = ?",
                    [
                        LibsqlValue::Text(session_id.to_string()),
                        LibsqlValue::Integer(user_id),
                    ],
                )
                .await?;
            match rows.next().await? {
                Some(row) => row_to_json(&row)?,
                None => {
                    return Err(AppError::Unauthorized("Invalid refresh token".to_string()));
                }
            }
        };

        if let Some(revoked) = session.get("revoked_at")
            && !revoked.is_null()
            && revoked.as_str().map(|s| !s.is_empty()).unwrap_or(false)
        {
            return Err(AppError::Unauthorized("Invalid refresh token".to_string()));
        }

        let token_hash = session
            .get("token_hash")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let provided_hash = hash_refresh_token(refresh_token);
        if token_hash != provided_hash {
            return Err(AppError::Unauthorized("Invalid refresh token".to_string()));
        }

        let expires_at_str = session
            .get("expires_at")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let expiry = chrono::DateTime::parse_from_rfc3339(expires_at_str)
            .map(|dt| dt.with_timezone(&chrono::Utc))
            .or_else(|_| {
                chrono::NaiveDateTime::parse_from_str(expires_at_str, "%Y-%m-%d %H:%M:%S")
                    .map(|ndt| ndt.and_utc())
            });

        match expiry {
            Ok(exp) if exp <= chrono::Utc::now() => {
                return Err(AppError::Unauthorized("Refresh token expired".to_string()));
            }
            Err(_) => {
                return Err(AppError::Unauthorized("Invalid refresh token".to_string()));
            }
            _ => {}
        }

        let live_version = current_token_version(&tx, user_id)
            .await
            .map_err(|err| match err {
                AppError::Unauthorized(_) => {
                    AppError::Unauthorized("Invalid refresh token".to_string())
                }
                other => other,
            })?;
        if claims.token_version != live_version {
            return Err(AppError::Unauthorized("Invalid refresh token".to_string()));
        }

        let revoked = tx
            .execute(
                "UPDATE auth_sessions SET revoked_at = datetime('now') \
                 WHERE id = ? AND user_id = ? AND token_hash = ? AND revoked_at IS NULL",
                [
                    LibsqlValue::Text(session_id.to_string()),
                    LibsqlValue::Integer(user_id),
                    LibsqlValue::Text(provided_hash),
                ],
            )
            .await?;
        if revoked != 1 {
            return Err(AppError::Unauthorized("Invalid refresh token".to_string()));
        }

        let tokens = issue_tokens_for_version(config, &tx, user_id, live_version).await?;
        Ok((tokens, user_id))
    }
    .await;

    match result {
        Ok(tokens) => {
            tx.commit().await?;
            Ok(tokens)
        }
        Err(err) => {
            tx.rollback().await?;
            Err(err)
        }
    }
}

pub async fn revoke_session(
    db: &Connection,
    user_id: i64,
    session_id: &str,
) -> Result<(), AppError> {
    db.execute(
        "UPDATE auth_sessions SET revoked_at = datetime('now') WHERE id = ? AND user_id = ?",
        [
            LibsqlValue::Text(session_id.to_string()),
            LibsqlValue::Integer(user_id),
        ],
    )
    .await?;
    Ok(())
}

pub async fn organizations_for_user(
    db: &Connection,
    user_id: i64,
    is_super_admin: bool,
) -> Result<Vec<serde_json::Value>, AppError> {
    let (sql, args) = if is_super_admin {
        (
            "SELECT id, slug, name, 'owner' AS role FROM orgs WHERE status = 'active' ORDER BY name"
                .to_string(),
            vec![],
        )
    } else {
        (
            "SELECT o.id, o.slug, o.name, m.role FROM org_members m \
             JOIN orgs o ON o.id = m.org_id WHERE m.user_id = ? AND o.status = 'active' ORDER BY o.name"
                .to_string(),
            vec![LibsqlValue::Integer(user_id)],
        )
    };

    let mut rows = db.query(&sql, args).await?;
    let mut orgs = Vec::new();
    while let Some(row) = rows.next().await? {
        orgs.push(row_to_json(&row)?);
    }
    Ok(orgs)
}

pub fn serialize_user(user: &serde_json::Value) -> serde_json::Value {
    json!({
        "id": user.get("id"),
        "username": user.get("username"),
        "display_name": user.get("display_name"),
        "email": user.get("email"),
        "is_super_admin": user.get("is_super_admin"),
    })
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct CurrentUser {
    pub user_id: i64,
    pub is_super_admin: bool,
    pub api_key_org_id: Option<i64>,
    pub api_key_scopes: Option<HashSet<String>>,
}

fn extract_bearer_token(parts: &Parts) -> Result<&str, Box<Response>> {
    let auth_header = parts
        .headers
        .get("Authorization")
        .and_then(|header| header.to_str().ok());

    let token = match auth_header {
        Some(header) if header.len() > 7 && header[..7].eq_ignore_ascii_case("bearer ") => {
            header[7..].trim()
        }
        _ => {
            return Err(Box::new(
                (
                    StatusCode::UNAUTHORIZED,
                    Json(json!({"detail": "Authentication is required"})),
                )
                    .into_response(),
            ));
        }
    };

    if token.is_empty() {
        return Err(Box::new(
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "Authentication is required"})),
            )
                .into_response(),
        ));
    }

    Ok(token)
}

async fn verify_jwt_user(
    conn: &Connection,
    user_id: i64,
    expected_token_version: i64,
) -> Result<bool, Box<Response>> {
    let mut rows = conn
        .query(
            "SELECT is_super_admin, status, token_version FROM users WHERE id = ?1",
            [LibsqlValue::Integer(user_id)],
        )
        .await
        .map_err(|err| {
            tracing::error!("Database query error verifying user account: {:?}", err);
            Box::new(
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({"detail": "Internal server error"})),
                )
                    .into_response(),
            )
        })?;

    let (is_super_admin, status, live_token_version) = match rows.next().await {
        Ok(Some(row)) => {
            let user_json = row_to_json(&row).map_err(|err| {
                tracing::error!("Error mapping user row to json: {:?}", err);
                Box::new(
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({"detail": "Internal server error"})),
                    )
                        .into_response(),
                )
            })?;
            let is_super_admin = user_json
                .get("is_super_admin")
                .and_then(|v| v.as_i64())
                .map(|i| i == 1)
                .unwrap_or(false);
            let status = user_json
                .get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let live_token_version = user_json
                .get("token_version")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            (is_super_admin, status, live_token_version)
        }
        Ok(None) => {
            return Err(Box::new(
                (
                    StatusCode::UNAUTHORIZED,
                    Json(json!({"detail": "User account is unavailable"})),
                )
                    .into_response(),
            ));
        }
        Err(err) => {
            tracing::error!("Database row read error verifying user account: {:?}", err);
            return Err(Box::new(
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({"detail": "Internal server error"})),
                )
                    .into_response(),
            ));
        }
    };
    drop(rows);

    if status != "active" || expected_token_version != live_token_version {
        return Err(Box::new(
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "User account is unavailable"})),
            )
                .into_response(),
        ));
    }

    Ok(is_super_admin)
}

impl<S> FromRequestParts<S> for CurrentUser
where
    S: Send + Sync,
    AppState: FromRef<S>,
{
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let app_state = AppState::from_ref(state);
        let token = extract_bearer_token(parts).map_err(|r| *r)?;

        if token.starts_with("rk_live_") {
            let conn = app_state.conn().map_err(|_| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({"detail": "Internal server error"})),
                )
                    .into_response()
            })?;
            let key_hash = crate::db::apikeys::hash_key(token);
            let mut rows = match conn
                .query(
                    "SELECT ak.id, ak.org_id, ak.scopes_json, ak.created_by_user_id, ak.expires_at, ak.revoked_at, ak.last_used_at, o.status AS org_status \
                     FROM api_keys ak JOIN orgs o ON o.id = ak.org_id WHERE ak.key_hash = ?1 LIMIT 1",
                    [LibsqlValue::Text(key_hash)],
                )
                .await
            {
                Ok(r) => r,
                Err(e) if e.to_string().contains("no such table") => {
                    return Err((
                        StatusCode::UNAUTHORIZED,
                        Json(json!({"detail": "Invalid or expired API key"})),
                    )
                        .into_response());
                }
                Err(_) => {
                    return Err((
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({"detail": "Internal server error"})),
                    )
                        .into_response());
                }
            };
            let row = match rows.next().await {
                Ok(Some(r)) => row_to_json(&r).map_err(|_| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({"detail": "Internal server error"})),
                    )
                        .into_response()
                })?,
                _ => {
                    return Err((
                        StatusCode::UNAUTHORIZED,
                        Json(json!({"detail": "Invalid or expired API key"})),
                    )
                        .into_response());
                }
            };
            drop(rows);
            let revoked = row.get("revoked_at").is_some_and(|v| !v.is_null());
            let org_active = row
                .get("org_status")
                .and_then(|v| v.as_str())
                .is_some_and(|s| s == "active");
            let expired = row
                .get("expires_at")
                .and_then(|v| v.as_str())
                .is_some_and(|exp| {
                    let now_str = chrono::Utc::now().format("%Y-%m-%d %H:%M:%S").to_string();
                    exp <= now_str.as_str()
                });
            if revoked || !org_active || expired {
                return Err((
                    StatusCode::UNAUTHORIZED,
                    Json(json!({"detail": "Invalid or expired API key"})),
                )
                    .into_response());
            }
            let key_id = row.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
            let key_org_id = row.get("org_id").and_then(|v| v.as_i64()).unwrap_or(0);
            let created_by = row
                .get("created_by_user_id")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let scopes: HashSet<String> = match row.get("scopes_json") {
                Some(serde_json::Value::Array(arr)) => arr
                    .iter()
                    .filter_map(|v| v.as_str().map(String::from))
                    .collect(),
                Some(serde_json::Value::String(s)) => serde_json::from_str::<Vec<String>>(s)
                    .unwrap_or_default()
                    .into_iter()
                    .collect(),
                _ => HashSet::new(),
            };
            let route = parts
                .extensions
                .get::<MatchedPath>()
                .map(MatchedPath::as_str)
                .unwrap_or("");
            let required = crate::db::apikeys::required_route_scope(&parts.method, route);
            let path_org = extract_org_id(&HashMap::new(), parts.uri.path());
            if required.is_none_or(|scope| !scopes.contains(scope))
                || (route.contains("{org_id}") && path_org != Some(key_org_id))
            {
                return Err((
                    StatusCode::FORBIDDEN,
                    Json(json!({"detail": "API key is not authorized for this operation"})),
                )
                    .into_response());
            }
            let stale_cutoff = (chrono::Utc::now() - chrono::Duration::minutes(5))
                .format("%Y-%m-%d %H:%M:%S")
                .to_string();
            let needs_touch = row
                .get("last_used_at")
                .and_then(|v| v.as_str())
                .is_none_or(|ts| ts <= stale_cutoff.as_str());
            if needs_touch {
                let _ = conn
                    .execute(
                        "UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?1",
                        [LibsqlValue::Integer(key_id)],
                    )
                    .await;
            }
            return Ok(CurrentUser {
                user_id: created_by,
                is_super_admin: false,
                api_key_org_id: Some(key_org_id),
                api_key_scopes: Some(scopes),
            });
        }

        if token.starts_with("rk_") || token.starts_with("ro_") {
            return Err((
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "Invalid or expired API key"})),
            )
                .into_response());
        }

        let claims = decode_token(&app_state.config, token, "access").map_err(|_| {
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "Invalid or expired access token"})),
            )
                .into_response()
        })?;

        let user_id = claims.sub.parse::<i64>().map_err(|_| {
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "Invalid or expired access token"})),
            )
                .into_response()
        })?;

        // Verify user account exists and is active in users table (matching FastAPI get_user)
        let conn = app_state.conn().map_err(|err| {
            tracing::error!("Database connect error verifying user account: {:?}", err);
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"detail": "Internal server error"})),
            )
                .into_response()
        })?;

        let is_super_admin = verify_jwt_user(&conn, user_id, claims.token_version)
            .await
            .map_err(|r| *r)?;

        Ok(CurrentUser {
            user_id,
            is_super_admin,
            api_key_org_id: None,
            api_key_scopes: None,
        })
    }
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct OrgMembership {
    pub role: String,
    pub plan_id: String,
    pub is_super_admin: bool,
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct OrgContext {
    pub org_id: i64,
    pub user_id: i64,
    pub role: String,
    pub plan_id: String,
    pub is_super_admin: bool,
    pub enabled_modules: HashSet<String>,
    pub api_key_scopes: Option<HashSet<String>>,
}

#[allow(dead_code)]
impl OrgContext {
    pub fn new(
        org_id: i64,
        user_id: i64,
        role: String,
        plan_id: String,
        is_super_admin: bool,
        enabled_modules: HashSet<String>,
    ) -> Self {
        Self {
            org_id,
            user_id,
            role,
            plan_id,
            is_super_admin,
            enabled_modules,
            api_key_scopes: None,
        }
    }

    pub fn is_owner(&self) -> bool {
        self.role == "owner"
    }

    pub fn is_admin(&self) -> bool {
        self.role == "admin"
    }

    pub fn is_member(&self) -> bool {
        self.role == "member"
    }

    pub fn is_viewer(&self) -> bool {
        self.role == "viewer"
    }

    pub fn can_manage(&self) -> bool {
        matches!(self.role.as_str(), "owner" | "admin")
    }

    pub fn can_edit(&self) -> bool {
        matches!(self.role.as_str(), "owner" | "admin" | "member")
    }

    pub fn can_read(&self) -> bool {
        matches!(self.role.as_str(), "owner" | "admin" | "member" | "viewer")
    }

    pub fn can_see_cost(&self) -> bool {
        self.can_edit()
    }

    pub fn has_role(&self, role: &str) -> bool {
        self.role == role
    }

    pub fn require_role(&self, allowed: &[&str]) -> Result<(), AppError> {
        if allowed.contains(&self.role.as_str()) {
            Ok(())
        } else {
            Err(AppError::Forbidden)
        }
    }

    pub fn require_manage(&self) -> Result<(), AppError> {
        if self.can_manage() {
            Ok(())
        } else {
            Err(AppError::Forbidden)
        }
    }

    pub fn can_retail_read(&self) -> bool {
        matches!(
            self.role.as_str(),
            "owner" | "admin" | "member" | "viewer" | "cashier"
        )
    }

    pub fn require_read(&self) -> Result<(), AppError> {
        if self.can_retail_read() {
            Ok(())
        } else {
            Err(AppError::Forbidden)
        }
    }

    pub fn require_admin(&self) -> Result<(), AppError> {
        self.require_manage()
    }

    pub fn can_counter(&self) -> bool {
        matches!(self.role.as_str(), "owner" | "admin" | "member" | "cashier")
    }

    pub fn require_counter(&self) -> Result<(), AppError> {
        if self.can_counter() {
            Ok(())
        } else {
            Err(AppError::Forbidden)
        }
    }

    pub fn require_edit(&self) -> Result<(), AppError> {
        if self.can_edit() {
            Ok(())
        } else {
            Err(AppError::Forbidden)
        }
    }

    /// Base modules that are always enabled for any organization.
    pub const BASE_MODULES: &'static [&'static str] = &crate::modules::BASE_MODULE_IDS;

    /// Resolves default modules for a given business type preset from the canonical registry.
    pub fn preset_modules(business_type: &str) -> &'static [&'static str] {
        crate::modules::preset_modules(business_type)
    }

    /// Checks if a module is enabled for this organization.
    /// Inspects `org_modules` table or `orgs.enabled_modules` / default business type presets.
    pub async fn is_module_enabled(
        &self,
        _db: &Connection,
        module_name: &str,
    ) -> Result<bool, AppError> {
        let canonical = crate::modules::normalize_module_id(module_name);
        Ok(self.enabled_modules.contains(canonical))
    }

    /// Enforces that a module is enabled. Returns 403 Forbidden with
    /// `{"detail": "Module '<module>' is not enabled"}` if not enabled.
    fn module_scope_prefix(module_name: &str) -> &str {
        let canonical = crate::modules::normalize_module_id(module_name);
        match canonical {
            "quotes" | "invoices" => "documents",
            other => other,
        }
    }

    fn has_scope_for_module(&self, module_name: &str) -> bool {
        let Some(ref scopes) = self.api_key_scopes else {
            return true;
        };
        let scope_prefix = Self::module_scope_prefix(module_name);
        let prefix = format!("{}:", scope_prefix);
        scopes.iter().any(|s| s.starts_with(&prefix))
    }

    pub async fn require_module(&self, db: &Connection, module_name: &str) -> Result<(), AppError> {
        if !self.is_module_enabled(db, module_name).await? {
            return Err(AppError::ModuleNotEnabled(module_name.to_string()));
        }
        if !self.has_scope_for_module(module_name) {
            let scope_prefix = Self::module_scope_prefix(module_name);
            return Err(AppError::CustomForbidden(format!(
                "API key is missing '{}' scope",
                scope_prefix
            )));
        }
        Ok(())
    }

    /// Enforces that all given modules are enabled.
    pub async fn require_modules(&self, db: &Connection, modules: &[&str]) -> Result<(), AppError> {
        for module in modules {
            self.require_module(db, module).await?;
        }
        Ok(())
    }

    /// Checks if a module is enabled without returning an error.
    pub async fn has_module(&self, db: &Connection, module_name: &str) -> bool {
        self.is_module_enabled(db, module_name)
            .await
            .unwrap_or(false)
    }

    /// Enforces that at least one of the given modules is enabled (and covered by API-key scopes).
    pub async fn require_any_module(
        &self,
        db: &Connection,
        modules: &[&str],
    ) -> Result<(), AppError> {
        let mut enabled_found = false;
        for module in modules {
            if self.is_module_enabled(db, module).await? {
                enabled_found = true;
                if self.has_scope_for_module(module) {
                    return Ok(());
                }
            }
        }
        if enabled_found {
            return Err(AppError::CustomForbidden(
                "API key is missing required module scope".to_string(),
            ));
        }
        let fallback_module = modules.first().copied().unwrap_or("unknown");
        Err(AppError::ModuleNotEnabled(fallback_module.to_string()))
    }
}

/// Checks if a module is enabled for the given organization without requiring an `OrgContext`.
/// Inspects `org_modules` table first, then `orgs.enabled_modules`, then `business_type` presets.
pub async fn active_modules_for_org(
    db: &Connection,
    org_id: i64,
) -> Result<HashSet<String>, AppError> {
    let mut enabled_modules: HashSet<String> = OrgContext::BASE_MODULES
        .iter()
        .map(|module| (*module).to_string())
        .collect();
    let mut has_explicit_modules = false;
    match db
        .query(
            "SELECT module_id, enabled FROM org_modules WHERE org_id = ?1",
            [LibsqlValue::Integer(org_id)],
        )
        .await
    {
        Ok(mut rows) => {
            while let Some(row) = rows.next().await? {
                has_explicit_modules = true;
                let module_id: String = row.get(0)?;
                let enabled: i64 = row.get(1)?;
                if enabled == 1 {
                    enabled_modules
                        .insert(crate::modules::normalize_module_id(&module_id).to_string());
                }
            }
        }
        Err(err) if err.to_string().contains("no such table") => {}
        Err(err) => return Err(err.into()),
    }

    if has_explicit_modules {
        return Ok(enabled_modules);
    }

    let org_json = {
        let mut org_rows = db
            .query(
                "SELECT * FROM orgs WHERE id = ?1",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        match org_rows.next().await? {
            Some(row) => row_to_json(&row)?,
            None => return Err(AppError::NotFound),
        }
    };

    if let Some(value) = org_json.get("enabled_modules") {
        if let Some(modules) = value.as_array() {
            enabled_modules.extend(modules.iter().filter_map(|module| {
                module
                    .as_str()
                    .map(|module| crate::modules::normalize_module_id(module).to_string())
            }));
            return Ok(enabled_modules);
        }
        if let Some(value) = value.as_str()
            && let Ok(modules) = serde_json::from_str::<Vec<String>>(value)
        {
            enabled_modules.extend(
                modules
                    .iter()
                    .map(|module| crate::modules::normalize_module_id(module).to_string()),
            );
            return Ok(enabled_modules);
        }
    }

    let business_type = org_json
        .get("business_type")
        .and_then(|value| value.as_str())
        .unwrap_or("custom");
    enabled_modules.extend(
        OrgContext::preset_modules(business_type)
            .iter()
            .map(|module| (*module).to_string()),
    );
    Ok(enabled_modules)
}

pub async fn is_module_enabled_for_org(
    db: &Connection,
    org_id: i64,
    module_name: &str,
) -> Result<bool, AppError> {
    let canonical = crate::modules::normalize_module_id(module_name);
    Ok(active_modules_for_org(db, org_id)
        .await?
        .contains(canonical))
}

pub fn extract_org_id(params: &HashMap<String, String>, uri_path: &str) -> Option<i64> {
    if let Some(id) = params.get("org_id").and_then(|v| v.parse::<i64>().ok()) {
        return Some(id);
    }
    // Fallback: search uri_path for /organizations/{org_id}
    let segments: Vec<&str> = uri_path.split('/').filter(|s| !s.is_empty()).collect();
    for window in segments.windows(2) {
        if window[0] == "organizations" {
            return window[1].parse::<i64>().ok();
        }
    }
    None
}

async fn query_org_membership_raw(
    db: &Connection,
    user_id: i64,
    org_id: i64,
) -> Result<(Option<String>, Option<String>), libsql::Error> {
    // Query org status and membership
    let query_with_plan = "SELECT m.role, o.plan_id FROM orgs o LEFT JOIN org_members m ON m.org_id = o.id AND m.user_id = ?1 WHERE o.id = ?2 AND o.status = 'active'";
    let query_fallback = "SELECT m.role, 'trial' AS plan_id FROM orgs o LEFT JOIN org_members m ON m.org_id = o.id AND m.user_id = ?1 WHERE o.id = ?2 AND o.status = 'active'";

    let mut rows = match db
        .query(
            query_with_plan,
            [LibsqlValue::Integer(user_id), LibsqlValue::Integer(org_id)],
        )
        .await
    {
        Ok(r) => r,
        Err(_) => {
            db.query(
                query_fallback,
                [LibsqlValue::Integer(user_id), LibsqlValue::Integer(org_id)],
            )
            .await?
        }
    };

    let res = if let Some(row) = rows.next().await? {
        let row_json = row_to_json(&row).map_err(|e| {
            tracing::error!("Error mapping membership row to json: {:?}", e);
            libsql::Error::Misuse(e.to_string())
        })?;
        let plan_id = row_json
            .get("plan_id")
            .and_then(|v| v.as_str())
            .unwrap_or("trial")
            .to_string();
        let role = row_json
            .get("role")
            .and_then(|r| if r.is_null() { None } else { r.as_str() })
            .map(|s| s.to_string());
        (role, Some(plan_id))
    } else {
        (None, None)
    };
    drop(rows);
    Ok(res)
}

pub async fn check_org_membership(
    db: &Connection,
    user_id: i64,
    is_super_admin: bool,
    org_id: i64,
) -> Result<Option<OrgMembership>, libsql::Error> {
    let (role, plan_id) = query_org_membership_raw(db, user_id, org_id).await?;

    if let Some(plan_id) = plan_id {
        if is_super_admin {
            return Ok(Some(OrgMembership {
                role: "owner".to_string(),
                plan_id,
                is_super_admin: true,
            }));
        }

        if let Some(r) = role {
            return Ok(Some(OrgMembership {
                role: r,
                plan_id,
                is_super_admin: false,
            }));
        }

        Ok(None)
    } else {
        Ok(None)
    }
}

#[allow(dead_code)]
pub async fn check_is_super_admin(db: &Connection, user_id: i64) -> bool {
    let mut rows = match db
        .query(
            "SELECT is_super_admin FROM users WHERE id = ?1 AND status = 'active'",
            [LibsqlValue::Integer(user_id)],
        )
        .await
    {
        Ok(r) => r,
        Err(_) => return false,
    };
    match rows.next().await {
        Ok(Some(row)) => row
            .get_value(0)
            .ok()
            .and_then(|v| v.as_integer().copied())
            .map(|i| i == 1)
            .unwrap_or(false),
        _ => false,
    }
}

impl<S> FromRequestParts<S> for OrgContext
where
    S: Send + Sync,
    AppState: FromRef<S>,
{
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let app_state = AppState::from_ref(state);
        let token = extract_bearer_token(parts).map_err(|r| *r)?.to_string();

        // Extract org_id from path before awaiting DB calls
        let path_params =
            match Path::<HashMap<String, String>>::from_request_parts(parts, state).await {
                Ok(Path(params)) => params,
                Err(_) => HashMap::new(),
            };

        let org_id = match extract_org_id(&path_params, parts.uri.path()) {
            Some(id) => id,
            None => {
                return Err((
                    StatusCode::NOT_FOUND,
                    Json(json!({"detail": "Organization not found"})),
                )
                    .into_response());
            }
        };

        if token.starts_with("rk_") || token.starts_with("ro_") {
            let user = CurrentUser::from_request_parts(parts, state).await?;
            let conn = app_state.conn().map_err(|err| {
                tracing::error!("Database connect error checking org membership: {:?}", err);
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({"detail": "Internal server error"})),
                )
                    .into_response()
            })?;
            if let Some(key_org_id) = user.api_key_org_id {
                if key_org_id != org_id {
                    return Err((
                        StatusCode::FORBIDDEN,
                        Json(json!({"detail": "API key does not belong to this organization"})),
                    )
                        .into_response());
                }
                let enabled_modules =
                    active_modules_for_org(&conn, org_id).await.map_err(|err| {
                        tracing::error!("Database error loading org modules: {:?}", err);
                        (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            Json(json!({"detail": "Internal server error"})),
                        )
                            .into_response()
                    })?;
                let scopes = user.api_key_scopes.unwrap_or_default();
                let derived_role = if scopes.iter().any(|s| {
                    matches!(
                        s.as_str(),
                        "documents:manage"
                            | "customer_accounts:manage"
                            | "inventory:adjust"
                            | "settings:write"
                    )
                }) {
                    "admin"
                } else if scopes.iter().any(|s| {
                    s.ends_with(":write")
                        || s.ends_with(":draft")
                        || s.ends_with(":record")
                        || s.ends_with(":price")
                }) {
                    "member"
                } else {
                    "viewer"
                };
                return Ok(OrgContext {
                    org_id,
                    user_id: user.user_id,
                    role: derived_role.to_string(),
                    plan_id: "starter".to_string(),
                    is_super_admin: false,
                    enabled_modules,
                    api_key_scopes: Some(scopes),
                });
            }
        }

        let claims = decode_token(&app_state.config, &token, "access").map_err(|_| {
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "Invalid or expired access token"})),
            )
                .into_response()
        })?;

        let user_id = claims.sub.parse::<i64>().map_err(|_| {
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "Invalid or expired access token"})),
            )
                .into_response()
        })?;

        let cache_enabled = org_context_cache_enabled();
        let db_ptr = std::sync::Arc::as_ptr(&app_state.db) as usize;
        let now = Instant::now();
        if cache_enabled
            && let Some(cached) =
                org_context_cache().get(db_ptr, user_id, org_id, claims.token_version, now)
        {
            return confine_employee(cached, parts.uri.path()).map_err(|r| *r);
        }

        let conn = app_state.conn().map_err(|err| {
            tracing::error!("Database connect error verifying org context: {:?}", err);
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"detail": "Internal server error"})),
            )
                .into_response()
        })?;

        let is_super_admin = verify_jwt_user(&conn, user_id, claims.token_version)
            .await
            .map_err(|r| *r)?;
        let (role, plan_id) = query_org_membership_raw(&conn, user_id, org_id)
            .await
            .map_err(|err| {
                tracing::error!("Database error checking org membership: {:?}", err);
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({"detail": "Internal server error"})),
                )
                    .into_response()
            })?;

        let Some(plan_id) = plan_id else {
            return Err((
                StatusCode::NOT_FOUND,
                Json(json!({"detail": "Organization not found"})),
            )
                .into_response());
        };
        if !is_super_admin && role.is_none() {
            return Err((
                StatusCode::NOT_FOUND,
                Json(json!({"detail": "Organization not found"})),
            )
                .into_response());
        }

        let enabled_modules =
            active_modules_for_org(&conn, org_id)
                .await
                .map_err(|err| match err {
                    AppError::NotFound => (
                        StatusCode::NOT_FOUND,
                        Json(json!({"detail": "Organization not found"})),
                    )
                        .into_response(),
                    other => {
                        tracing::error!("Database error loading org modules: {:?}", other);
                        (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            Json(json!({"detail": "Internal server error"})),
                        )
                            .into_response()
                    }
                })?;

        let ctx = if is_super_admin {
            OrgContext {
                org_id,
                user_id,
                role: "owner".to_string(),
                plan_id,
                is_super_admin: true,
                enabled_modules,
                api_key_scopes: None,
            }
        } else if let Some(r) = role {
            OrgContext {
                org_id,
                user_id,
                role: r,
                plan_id,
                is_super_admin: false,
                enabled_modules,
                api_key_scopes: None,
            }
        } else {
            return Err((
                StatusCode::NOT_FOUND,
                Json(json!({"detail": "Organization not found"})),
            )
                .into_response());
        };

        if cache_enabled {
            org_context_cache().insert(
                db_ptr,
                user_id,
                org_id,
                claims.token_version,
                ctx.clone(),
                Instant::now(),
            );
        }

        confine_employee(ctx, parts.uri.path()).map_err(|r| *r)
    }
}

/// A worker login (role `employee`) belongs to one record and reaches only the `/me` routes. Every other
/// handler lists its allowed roles, but a handler that only checks its module would otherwise be open to a
/// worker, so the boundary is enforced once, here, for the whole router.
fn confine_employee(ctx: OrgContext, path: &str) -> Result<OrgContext, Box<Response>> {
    if ctx.role == "employee" && !is_self_service_path(path) {
        return Err(Box::new(
            (
                StatusCode::FORBIDDEN,
                Json(json!({"detail": "Your organization role cannot perform this action"})),
            )
                .into_response(),
        ));
    }
    Ok(ctx)
}

fn is_self_service_path(path: &str) -> bool {
    let Some((_, rest)) = path.split_once("/organizations/") else {
        return false;
    };
    let Some((_, tail)) = rest.split_once('/') else {
        return false;
    };
    tail == "me" || tail.starts_with("me/")
}

#[cfg(test)]
mod tests {
    #[test]
    fn employees_reach_only_the_me_routes() {
        assert!(super::is_self_service_path("/api/v1/organizations/4/me"));
        assert!(super::is_self_service_path(
            "/api/v1/organizations/4/me/timesheets/week"
        ));
        assert!(!super::is_self_service_path("/api/v1/organizations/4"));
        assert!(!super::is_self_service_path(
            "/api/v1/organizations/4/projects"
        ));
        assert!(!super::is_self_service_path(
            "/api/v1/organizations/4/members"
        ));
        assert!(!super::is_self_service_path(
            "/api/v1/organizations/4/memory"
        ));
        assert!(!super::is_self_service_path(
            "/api/v1/organizations/4/employees/me"
        ));
    }

    use super::*;

    #[test]
    fn test_org_context_role_helpers_owner() {
        let ctx = OrgContext::new(
            1,
            42,
            "owner".to_string(),
            "pro".to_string(),
            false,
            HashSet::new(),
        );
        assert!(ctx.is_owner());
        assert!(!ctx.is_admin());
        assert!(!ctx.is_member());
        assert!(!ctx.is_viewer());
        assert!(ctx.can_manage());
        assert!(ctx.can_edit());
        assert!(ctx.can_read());
        assert!(ctx.can_see_cost());
        assert!(ctx.has_role("owner"));
        assert!(ctx.require_manage().is_ok());
        assert!(ctx.require_edit().is_ok());
        assert!(ctx.require_role(&["owner", "admin"]).is_ok());
        assert_eq!(ctx.plan_id, "pro");
        assert!(!ctx.is_super_admin);
    }

    #[test]
    fn test_org_context_role_helpers_admin() {
        let ctx = OrgContext::new(
            1,
            42,
            "admin".to_string(),
            "trial".to_string(),
            false,
            HashSet::new(),
        );
        assert!(!ctx.is_owner());
        assert!(ctx.is_admin());
        assert!(!ctx.is_member());
        assert!(!ctx.is_viewer());
        assert!(ctx.can_manage());
        assert!(ctx.can_edit());
        assert!(ctx.can_read());
        assert!(ctx.can_see_cost());
        assert!(ctx.require_manage().is_ok());
        assert!(ctx.require_edit().is_ok());
    }

    #[test]
    fn test_org_context_role_helpers_member() {
        let ctx = OrgContext::new(
            1,
            42,
            "member".to_string(),
            "trial".to_string(),
            false,
            HashSet::new(),
        );
        assert!(!ctx.is_owner());
        assert!(!ctx.is_admin());
        assert!(ctx.is_member());
        assert!(!ctx.is_viewer());
        assert!(!ctx.can_manage());
        assert!(ctx.can_edit());
        assert!(ctx.can_read());
        assert!(ctx.can_see_cost());
        assert!(ctx.require_manage().is_err());
        assert!(ctx.require_edit().is_ok());
    }

    #[test]
    fn test_org_context_role_helpers_viewer() {
        let ctx = OrgContext::new(
            1,
            42,
            "viewer".to_string(),
            "trial".to_string(),
            false,
            HashSet::new(),
        );
        assert!(!ctx.is_owner());
        assert!(!ctx.is_admin());
        assert!(!ctx.is_member());
        assert!(ctx.is_viewer());
        assert!(!ctx.can_manage());
        assert!(!ctx.can_edit());
        assert!(ctx.can_read());
        assert!(!ctx.can_see_cost());
        assert!(ctx.require_manage().is_err());
        assert!(ctx.require_edit().is_err());
        assert!(ctx.require_role(&["viewer"]).is_ok());
        assert!(ctx.require_role(&["owner", "admin"]).is_err());
    }

    #[test]
    fn test_extract_org_id_from_map() {
        let mut map = HashMap::new();
        map.insert("org_id".to_string(), "123".to_string());
        assert_eq!(extract_org_id(&map, "/any/path"), Some(123));

        let mut invalid_map = HashMap::new();
        invalid_map.insert("org_id".to_string(), "not_a_number".to_string());
        assert_eq!(extract_org_id(&invalid_map, "/other/path"), None);
    }

    #[test]
    fn test_extract_org_id_from_path_fallback() {
        let empty_map = HashMap::new();
        assert_eq!(
            extract_org_id(&empty_map, "/api/v1/organizations/456/clients"),
            Some(456)
        );
        assert_eq!(
            extract_org_id(&empty_map, "/api/v1/organizations/789"),
            Some(789)
        );
        assert_eq!(
            extract_org_id(&empty_map, "/api/v1/organizations/invalid"),
            None
        );
        assert_eq!(extract_org_id(&empty_map, "/healthz"), None);
    }

    #[tokio::test]
    async fn test_require_module_base_and_entitlements() {
        let db = libsql::Builder::new_local(":memory:")
            .build()
            .await
            .unwrap();
        let conn = db.connect().unwrap();

        conn.execute(
            "CREATE TABLE orgs (
                id INTEGER PRIMARY KEY,
                enabled_modules TEXT,
                business_type TEXT
            )",
            (),
        )
        .await
        .unwrap();

        conn.execute(
            "INSERT INTO orgs (id, enabled_modules, business_type)
             VALUES (1, '[\"projects\", \"clients\"]', 'custom')",
            (),
        )
        .await
        .unwrap();

        let ctx = OrgContext::new(
            1,
            42,
            "owner".to_string(),
            "trial".to_string(),
            false,
            active_modules_for_org(&conn, 1).await.unwrap(),
        );

        // Base module "team" always enabled
        assert!(ctx.require_module(&conn, "team").await.is_ok());

        // Enabled module "projects"
        assert!(ctx.require_module(&conn, "projects").await.is_ok());

        // Enabled module "clients"
        assert!(ctx.require_module(&conn, "clients").await.is_ok());

        // Disabled module "timesheets"
        let err = ctx.require_module(&conn, "timesheets").await.unwrap_err();
        match err {
            AppError::ModuleNotEnabled(m) => assert_eq!(m, "timesheets"),
            other => panic!("Expected ModuleNotEnabled, got {:?}", other),
        }

        // require_any_module with one enabled and one disabled
        assert!(
            ctx.require_any_module(&conn, &["timesheets", "projects"])
                .await
                .is_ok()
        );

        // require_any_module with none enabled
        assert!(
            ctx.require_any_module(&conn, &["timesheets", "expenses"])
                .await
                .is_err()
        );
    }

    #[test]
    fn test_org_context_cache_ttl_and_invalidation() {
        let cache = OrgContextCache::new(Duration::from_secs(15));
        let t0 = Instant::now();
        let ctx = OrgContext::new(
            1,
            42,
            "owner".to_string(),
            "pro".to_string(),
            false,
            HashSet::from(["dashboard".to_string()]),
        );

        cache.insert(100, 42, 1, 3, ctx.clone(), t0);
        assert!(
            cache
                .get(100, 42, 1, 3, t0 + Duration::from_secs(10))
                .is_some()
        );
        assert!(
            cache
                .get(100, 42, 1, 4, t0 + Duration::from_secs(10))
                .is_none()
        );
        assert!(
            cache
                .get(100, 42, 1, 3, t0 + Duration::from_secs(16))
                .is_none()
        );

        cache.insert(100, 42, 1, 3, ctx.clone(), t0);
        cache.invalidate_org(1);
        assert!(cache.get(100, 42, 1, 3, t0).is_none());

        cache.insert(100, 42, 2, 3, ctx, t0);
        cache.invalidate_user(42);
        assert!(cache.get(100, 42, 2, 3, t0).is_none());
    }

    #[test]
    fn dummy_password_hash_is_a_valid_bcrypt_hash() {
        // A malformed dummy hash would make unknown-account logins return instantly again.
        assert!(bcrypt::verify(DUMMY_PASSWORD, dummy_password_hash()).unwrap());
        assert!(!bcrypt::verify("something-else", dummy_password_hash()).unwrap());
    }

    #[tokio::test]
    async fn password_verification_runs_off_runtime_and_matches_bcrypt() {
        let hash = bcrypt::hash("correct horse", 4).unwrap();
        assert!(verify_password_off_runtime("correct horse", Some(&hash)).await);
        assert!(!verify_password_off_runtime("wrong", Some(&hash)).await);
        // No real hash (unknown/inactive account): never valid, even for the dummy password.
        assert!(!verify_password_off_runtime(DUMMY_PASSWORD, None).await);
    }

    #[tokio::test]
    async fn require_any_module_enforces_api_key_scopes() {
        let db = libsql::Builder::new_local(":memory:")
            .build()
            .await
            .unwrap();
        let conn = db.connect().unwrap();
        let enabled = HashSet::from([
            "clients".to_string(),
            "sales".to_string(),
            "customer_accounts".to_string(),
        ]);

        let clients_only_key = OrgContext {
            org_id: 1,
            user_id: 10,
            role: "member".to_string(),
            plan_id: "starter".to_string(),
            is_super_admin: false,
            enabled_modules: enabled.clone(),
            api_key_scopes: Some(HashSet::from(["clients:read".to_string()])),
        };
        assert!(matches!(
            clients_only_key
                .require_any_module(&conn, &["sales", "customer_accounts"])
                .await,
            Err(AppError::CustomForbidden(_))
        ));

        let sales_key = OrgContext {
            org_id: 1,
            user_id: 10,
            role: "member".to_string(),
            plan_id: "starter".to_string(),
            is_super_admin: false,
            enabled_modules: enabled,
            api_key_scopes: Some(HashSet::from(["sales:write".to_string()])),
        };
        assert!(
            sales_key
                .require_any_module(&conn, &["sales", "customer_accounts"])
                .await
                .is_ok()
        );
    }
}
