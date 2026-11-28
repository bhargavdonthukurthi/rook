use axum::{
    Json,
    extract::{FromRef, FromRequestParts, Path},
    http::{StatusCode, request::Parts},
    response::{IntoResponse, Response},
};
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header, jwk::JwkSet};
use libsql::{Connection, TransactionBehavior, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::sync::RwLock;

use crate::{db::row_to_json, error::AppError, state::AppState};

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

    let resp = client.get(jwks_url).send().await.map_err(|e| {
        AppError::Unauthorized(format!("Failed to fetch Firebase JWKS: {}", e))
    })?;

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
    let body = resp.text().await.map_err(|e| {
        AppError::Unauthorized(format!("Invalid Firebase JWKS response: {}", e))
    })?;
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
    pub r#type: String, // Python: `type: "access"`
    pub exp: usize,
    #[serde(default)]
    pub iat: usize,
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

pub fn make_access_token(
    secret: &str,
    user_id: i64,
    access_token_minutes: i64,
) -> Result<String, AppError> {
    use jsonwebtoken::{EncodingKey, Header, encode};
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| AppError::Internal(e.to_string()))?
        .as_secs() as usize;
    let exp = now + (access_token_minutes as usize * 60);
    let claims = Claims {
        sub: user_id.to_string(),
        r#type: "access".to_string(),
        exp,
        iat: now,
    };
    let key = EncodingKey::from_secret(secret.as_bytes());
    encode(&Header::default(), &claims, &key)
        .map_err(|e| AppError::Internal(format!("Failed to sign JWT: {}", e)))
}

pub async fn issue_tokens(
    config: &crate::config::Config,
    db: &Connection,
    user_id: i64,
) -> Result<TokenResponse, AppError> {
    let refresh = generate_token_urlsafe(48);
    let session_id = generate_token_urlsafe(18);
    let expires = chrono::Utc::now() + chrono::Duration::days(config.refresh_token_days());
    let expires_iso = expires.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);

    db.execute(
        "INSERT INTO auth_sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)",
        [
            LibsqlValue::Text(session_id.clone()),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text(hash_refresh_token(&refresh)),
            LibsqlValue::Text(expires_iso),
        ],
    )
    .await?;

    let access_token =
        make_access_token(&config.jwt_secret, user_id, config.access_token_minutes())?;

    Ok(TokenResponse {
        access_token,
        refresh_token: refresh,
        token_type: "bearer".to_string(),
        expires_in: config.access_token_minutes() * 60,
        session_id,
    })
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
            Some(row) => row_to_json(&row)?,
            None => return Ok(None),
        }
    };

    let status = user.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if status != "active" {
        return Ok(None);
    }

    let password_hash = match user.get("password_hash").and_then(|v| v.as_str()) {
        Some(h) if !h.is_empty() => h,
        _ => return Ok(None),
    };

    let valid = bcrypt::verify(password, password_hash).unwrap_or(false);
    if !valid {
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
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .await?;

    let session = {
        let mut rows = tx
            .query(
                "SELECT * FROM auth_sessions WHERE id = ?",
                [LibsqlValue::Text(session_id.to_string())],
            )
            .await?;
        match rows.next().await? {
            Some(row) => row_to_json(&row)?,
            None => return Err(AppError::Unauthorized("Invalid refresh token".to_string())),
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
    if token_hash != hash_refresh_token(refresh_token) {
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

    let now = chrono::Utc::now();
    match expiry {
        Ok(exp) if exp <= now => {
            tx.execute(
                "UPDATE auth_sessions SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL",
                [LibsqlValue::Text(session_id.to_string())],
            )
            .await?;
            tx.commit().await?;
            return Err(AppError::Unauthorized("Refresh token expired".to_string()));
        }
        Err(_) => {
            return Err(AppError::Unauthorized("Invalid refresh token".to_string()));
        }
        _ => {}
    }

    // Conditionally revoke inside the IMMEDIATE transaction so concurrent replay returns 0 rows.
    let revoked_rows = tx
        .execute(
            "UPDATE auth_sessions SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL",
            [LibsqlValue::Text(session_id.to_string())],
        )
        .await?;
    if revoked_rows != 1 {
        return Err(AppError::Unauthorized("Invalid refresh token".to_string()));
    }

    let user_id = session
        .get("user_id")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| AppError::Internal("Missing user_id on session".to_string()))?;

    let tokens = issue_tokens(config, &tx, user_id).await?;
    tx.commit().await?;
    Ok((tokens, user_id))
}

pub async fn revoke_session(
    db: &Connection,
    session_id: &str,
    user_id: i64,
) -> Result<bool, AppError> {
    let affected = db
        .execute(
            "UPDATE auth_sessions SET revoked_at = datetime('now') WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
            [
                LibsqlValue::Text(session_id.to_string()),
                LibsqlValue::Integer(user_id),
            ],
        )
        .await?;
    Ok(affected > 0)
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
    pub _user_id: i64,
}

impl<S> FromRequestParts<S> for CurrentUser
where
    S: Send + Sync,
    AppState: FromRef<S>,
{
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let app_state = AppState::from_ref(state);
        let auth_header = parts
            .headers
            .get("Authorization")
            .and_then(|header| header.to_str().ok());

        let token = match auth_header {
            Some(header) if header.len() > 7 && header[..7].eq_ignore_ascii_case("bearer ") => {
                header[7..].trim()
            }
            _ => {
                return Err((
                    StatusCode::UNAUTHORIZED,
                    Json(json!({"detail": "Authentication is required"})),
                )
                    .into_response());
            }
        };

        if token.is_empty() {
            return Err((
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "Authentication is required"})),
            )
                .into_response());
        }

        if token.starts_with("rk_") || token.starts_with("ro_") {
            return Err((
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "API keys not yet supported in Rust sidecar"})),
            )
                .into_response());
        }

        let key = DecodingKey::from_secret(app_state.config.jwt_secret.as_bytes());
        let mut validation = Validation::new(Algorithm::HS256);
        validation.set_required_spec_claims(&["exp", "sub", "type"]);
        validation.validate_aud = false;
        validation.leeway = 60; // 1 minute leeway

        let token_data = decode::<Claims>(token, &key, &validation).map_err(|_| {
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "Invalid or expired access token"})),
            )
                .into_response()
        })?;

        if token_data.claims.r#type != "access" {
            return Err((
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "Invalid or expired access token"})),
            )
                .into_response());
        }

        let user_id = token_data.claims.sub.parse::<i64>().map_err(|_| {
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

        let mut rows = conn
            .query(
                "SELECT is_super_admin, status FROM users WHERE id = ?1",
                [LibsqlValue::Integer(user_id)],
            )
            .await
            .map_err(|err| {
                tracing::error!("Database query error verifying user account: {:?}", err);
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({"detail": "Internal server error"})),
                )
                    .into_response()
            })?;

        let (is_super_admin, status) = match rows.next().await {
            Ok(Some(row)) => {
                let user_json = row_to_json(&row).map_err(|err| {
                    tracing::error!("Error mapping user row to json: {:?}", err);
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({"detail": "Internal server error"})),
                    )
                        .into_response()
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
                (is_super_admin, status)
            }
            Ok(None) => {
                return Err((
                    StatusCode::UNAUTHORIZED,
                    Json(json!({"detail": "User account is unavailable"})),
                )
                    .into_response());
            }
            Err(err) => {
                tracing::error!("Database row read error verifying user account: {:?}", err);
                return Err((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({"detail": "Internal server error"})),
                )
                    .into_response());
            }
        };
        drop(rows);

        if status != "active" {
            return Err((
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "User account is unavailable"})),
            )
                .into_response());
        }

        Ok(CurrentUser {
            user_id,
            is_super_admin,
            _user_id: user_id,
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
}

#[allow(dead_code)]
impl OrgContext {
    pub fn new(
        org_id: i64,
        user_id: i64,
        role: String,
        plan_id: String,
        is_super_admin: bool,
    ) -> Self {
        Self {
            org_id,
            user_id,
            role,
            plan_id,
            is_super_admin,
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
        db: &Connection,
        module_name: &str,
    ) -> Result<bool, AppError> {
        is_module_enabled_for_org(db, self.org_id, module_name).await
    }

    /// Enforces that a module is enabled. Returns 403 Forbidden with
    /// `{"detail": "Module '<module>' is not enabled"}` if not enabled.
    pub async fn require_module(&self, db: &Connection, module_name: &str) -> Result<(), AppError> {
        if self.is_module_enabled(db, module_name).await? {
            Ok(())
        } else {
            Err(AppError::ModuleNotEnabled(module_name.to_string()))
        }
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

    /// Enforces that at least one of the given modules is enabled.
    pub async fn require_any_module(
        &self,
        db: &Connection,
        modules: &[&str],
    ) -> Result<(), AppError> {
        for module in modules {
            if self.is_module_enabled(db, module).await? {
                return Ok(());
            }
        }
        let fallback_module = modules.first().copied().unwrap_or("unknown");
        Err(AppError::ModuleNotEnabled(fallback_module.to_string()))
    }
}

/// Checks if a module is enabled for the given organization without requiring an `OrgContext`.
/// Inspects `org_modules` table first, then `orgs.enabled_modules`, then `business_type` presets.
pub async fn is_module_enabled_for_org(
    db: &Connection,
    org_id: i64,
    module_name: &str,
) -> Result<bool, AppError> {
    let canonical = crate::modules::normalize_module_id(module_name);
    if OrgContext::BASE_MODULES.contains(&canonical) {
        return Ok(true);
    }

    let org_modules_query =
        "SELECT enabled FROM org_modules WHERE org_id = ?1 AND module_id = ?2";
    if let Ok(mut rows) = db
        .query(
            org_modules_query,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(canonical.to_string()),
            ],
        )
        .await
        && let Ok(Some(row)) = rows.next().await
        && let Ok(json) = row_to_json(&row)
    {
        return Ok(json
            .get("enabled")
            .and_then(|v| v.as_i64())
            .map(|i| i == 1)
            .unwrap_or(false));
    }

    if canonical == "payment_applications"
        && let Ok(mut rows) = db
            .query(
                org_modules_query,
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Text("payment-applications".to_string()),
                ],
            )
            .await
        && let Ok(Some(row)) = rows.next().await
        && let Ok(json) = row_to_json(&row)
    {
        return Ok(json
            .get("enabled")
            .and_then(|v| v.as_i64())
            .map(|i| i == 1)
            .unwrap_or(false));
    }

    let count_query = "SELECT COUNT(*) AS cnt FROM org_modules WHERE org_id = ?1";
    if let Ok(mut count_rows) = db.query(count_query, [LibsqlValue::Integer(org_id)]).await
        && let Ok(Some(row)) = count_rows.next().await
        && let Ok(json) = row_to_json(&row)
        && let Some(cnt) = json.get("cnt").and_then(|v| v.as_i64())
        && cnt > 0
    {
        return Ok(false);
    }

    let org_json = {
        let mut org_rows = db
            .query("SELECT * FROM orgs WHERE id = ?1", [LibsqlValue::Integer(org_id)])
            .await?;
        if let Some(row) = org_rows.next().await? {
            Some(row_to_json(&row)?)
        } else {
            None
        }
    };

    if let Some(org_json) = org_json {
        if let Some(val) = org_json.get("enabled_modules") {
            if let Some(modules) = val.as_array() {
                return Ok(modules.iter().any(|m| {
                    m.as_str()
                        .map(|s| crate::modules::normalize_module_id(s) == canonical)
                        .unwrap_or(false)
                }));
            } else if let Some(s) = val.as_str()
                && let Ok(modules) = serde_json::from_str::<Vec<String>>(s)
            {
                return Ok(modules
                    .iter()
                    .any(|m| crate::modules::normalize_module_id(m) == canonical));
            }
        }

        let btype = org_json
            .get("business_type")
            .and_then(|v| v.as_str())
            .unwrap_or("custom");

        return Ok(OrgContext::preset_modules(btype).contains(&canonical));
    }

    Err(AppError::NotFound)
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

pub async fn check_org_membership(
    db: &Connection,
    user_id: i64,
    is_super_admin: bool,
    org_id: i64,
) -> Result<Option<OrgMembership>, libsql::Error> {
    // Query org status and membership
    let query_with_plan = "SELECT m.role, o.plan_id FROM orgs o LEFT JOIN org_members m ON m.org_id = o.id AND m.user_id = ?1 WHERE o.id = ?2 AND o.status = 'active'";
    let query_fallback = "SELECT m.role, 'trial' AS plan_id FROM orgs o LEFT JOIN org_members m ON m.org_id = o.id AND m.user_id = ?1 WHERE o.id = ?2 AND o.status = 'active'";

    let (role, plan_id) = {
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

        if let Some(row) = rows.next().await? {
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
        }
    };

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
        Ok(Some(row)) => {
            row.get_value(0).ok().and_then(|v| v.as_integer().copied()).map(|i| i == 1).unwrap_or(false)
        }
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
        let user = CurrentUser::from_request_parts(parts, state).await?;

        // Extract org_id from path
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

        let conn = app_state.conn().map_err(|err| {
            tracing::error!("Database connect error checking org membership: {:?}", err);
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"detail": "Internal server error"})),
            )
                .into_response()
        })?;

        let membership =
            check_org_membership(&conn, user.user_id, user.is_super_admin, org_id)
                .await
                .map_err(|err| {
                    tracing::error!("Database error checking org membership: {:?}", err);
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({"detail": "Internal server error"})),
                    )
                        .into_response()
                })?;

        match membership {
            Some(m) => Ok(OrgContext {
                org_id,
                user_id: user.user_id,
                role: m.role,
                plan_id: m.plan_id,
                is_super_admin: m.is_super_admin,
            }),
            None => Err((
                StatusCode::NOT_FOUND,
                Json(json!({"detail": "Organization not found"})),
            )
                .into_response()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_org_context_role_helpers_owner() {
        let ctx = OrgContext::new(1, 42, "owner".to_string(), "pro".to_string(), false);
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
        let ctx = OrgContext::new(1, 42, "admin".to_string(), "trial".to_string(), false);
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
        let ctx = OrgContext::new(1, 42, "member".to_string(), "trial".to_string(), false);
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
        let ctx = OrgContext::new(1, 42, "viewer".to_string(), "trial".to_string(), false);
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

        let ctx = OrgContext::new(1, 42, "owner".to_string(), "trial".to_string(), false);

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
}
