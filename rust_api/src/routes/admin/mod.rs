pub mod billing;
pub mod ops;
pub mod orgs;
pub mod users;

use axum::extract::State;
use axum::Json;
use axum::http::HeaderMap;
use chrono::{Duration, Utc};
use libsql::Value as LibsqlValue;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::admin_auth::{
    PendingMfaAdminContext, PlatformAdminContext, build_totp_otpauth_uri,
    generate_totp_secret_b32, hash_admin_token, issue_admin_jwt, verify_totp_code,
};
use crate::audit::{
    ActorType, AuditCategory, AuditContext, AuditEvent, AuditOutcome, AuditSource,
    persist_audit_event, record_audit_persist_failure,
};
use crate::auth::authenticate_password;
use crate::error::AppError;
use crate::routes::auth::verify_turnstile;
use crate::state::AppState;

const ADMIN_SESSION_TTL_MINUTES: i64 = 12 * 60;

#[derive(Debug, Deserialize)]
pub struct AdminLoginRequest {
    pub email: String,
    pub password: String,
    #[serde(default)]
    pub turnstile_token: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AdminMfaVerifyRequest {
    pub code: String,
}

fn admin_audit_event(
    ctx: &AuditContext,
    user_id: i64,
    action: &str,
    target_type: &str,
    target_id: Option<i64>,
) -> AuditEvent {
    let mut ev = AuditEvent::from_context(
        &ctx.clone().with_user(user_id, None),
        action,
        AuditCategory::Auth,
        target_type,
        target_id,
    );
    ev.actor_type = ActorType::PlatformAdmin;
    ev.source = AuditSource::Admin;
    ev
}

pub async fn admin_login(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    _headers: HeaderMap,
    Json(payload): Json<AdminLoginRequest>,
) -> Result<Json<Value>, AppError> {
    verify_turnstile(
        &state,
        payload.turnstile_token.as_deref(),
        audit_ctx.ip_address.as_deref(),
    )
    .await?;

    let conn = state.conn()?;
    let user = match authenticate_password(&conn, &payload.email, &payload.password).await? {
        Some(u) => u,
        None => {
            return Err(AppError::Unauthorized(
                "Invalid email or password".to_string(),
            ));
        }
    };

    let user_id = user.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
    let email = user
        .get("email")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let display_name = user
        .get("display_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let is_super_admin = user
        .get("is_super_admin")
        .and_then(|v| v.as_i64())
        .map(|i| i == 1)
        .unwrap_or(false);

    let mut admin_rows = conn
        .query(
            "SELECT id, role, status, mfa_enabled FROM platform_admins WHERE user_id = ?1 LIMIT 1",
            [LibsqlValue::Integer(user_id)],
        )
        .await?;

    let (admin_id, role, mfa_enabled) = if let Some(row) = admin_rows.next().await? {
        let id: i64 = row.get(0)?;
        let role: String = row.get(1)?;
        let status: String = row.get(2)?;
        let mfa: i64 = row.get(3)?;
        if status != "active" {
            return Err(AppError::Forbidden);
        }
        (id, role, mfa == 1)
    } else if is_super_admin {
        // Bootstrap the first platform_owner automatically only when no platform_admins exist yet.
        let mut cnt_rows = conn
            .query("SELECT COUNT(*) FROM platform_admins", ())
            .await?;
        let existing_count: i64 = cnt_rows
            .next()
            .await?
            .map(|r| r.get::<i64>(0).unwrap_or(1))
            .unwrap_or(1);
        if existing_count > 0 {
            return Err(AppError::Forbidden);
        }
        conn.execute(
            "INSERT INTO platform_admins (user_id, role, status, mfa_enabled, created_by_user_id) VALUES (?1, 'platform_owner', 'active', 0, ?1)",
            [LibsqlValue::Integer(user_id)],
        )
        .await?;
        (conn.last_insert_rowid(), "platform_owner".to_string(), false)
    } else {
        return Err(AppError::Forbidden);
    };

    let expires_at = (Utc::now() + Duration::minutes(ADMIN_SESSION_TTL_MINUTES)).to_rfc3339();
    let placeholder_hash = format!("pending-{}", uuid::Uuid::new_v4());
    conn.execute(
        "INSERT INTO platform_admin_sessions (admin_id, token_hash, mfa_verified, expires_at, ip_address, user_agent)
         VALUES (?1, ?2, 0, ?3, ?4, ?5)",
        [
            LibsqlValue::Integer(admin_id),
            LibsqlValue::Text(placeholder_hash),
            LibsqlValue::Text(expires_at),
            audit_ctx
                .ip_address
                .clone()
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
            audit_ctx
                .user_agent
                .clone()
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
        ],
    )
    .await?;
    let session_id = conn.last_insert_rowid();

    let access_token = issue_admin_jwt(
        &state.config,
        user_id,
        admin_id,
        session_id,
        ADMIN_SESSION_TTL_MINUTES,
    )?;
    let token_hash = hash_admin_token(&access_token);
    conn.execute(
        "UPDATE platform_admin_sessions SET token_hash = ?1 WHERE id = ?2",
        [
            LibsqlValue::Text(token_hash),
            LibsqlValue::Integer(session_id),
        ],
    )
    .await?;

    let ev = admin_audit_event(
        &audit_ctx,
        user_id,
        "admin.auth.login_pending_mfa",
        "platform_admin",
        Some(admin_id),
    )
    .with_metadata(json!({ "session_id": session_id, "mfa_enrolled": mfa_enabled }));
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({
        "access_token": access_token,
        "mfa_required": true,
        "mfa_enrolled": mfa_enabled,
        "admin": {
            "id": admin_id,
            "user_id": user_id,
            "email": email,
            "display_name": display_name,
            "role": role,
        }
    })))
}

pub async fn admin_mfa_enroll(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    PendingMfaAdminContext(admin): PendingMfaAdminContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let mut rows = conn
        .query(
            "SELECT mfa_enabled FROM platform_admins WHERE id = ?1 LIMIT 1",
            [LibsqlValue::Integer(admin.admin_id)],
        )
        .await?;
    let mfa_enabled = rows
        .next()
        .await?
        .map(|r| r.get::<i64>(0).unwrap_or(0) == 1)
        .unwrap_or(false);
    if mfa_enabled {
        return Err(AppError::Conflict(
            "MFA is already enrolled for this administrator".to_string(),
        ));
    }

    let secret = generate_totp_secret_b32();
    let sealed = crate::email::seal_secret(&state.config, &secret)?;
    conn.execute(
        "UPDATE platform_admins SET totp_secret_enc = ?1, updated_at = datetime('now') WHERE id = ?2",
        [
            LibsqlValue::Text(sealed),
            LibsqlValue::Integer(admin.admin_id),
        ],
    )
    .await?;

    let otpauth_uri = build_totp_otpauth_uri(&admin.email, &secret);
    let ev = admin_audit_event(
        &audit_ctx,
        admin.user_id,
        "admin.auth.mfa_enroll_started",
        "platform_admin",
        Some(admin.admin_id),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({
        "secret": secret,
        "otpauth_uri": otpauth_uri,
    })))
}

pub async fn admin_mfa_verify(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    PendingMfaAdminContext(admin): PendingMfaAdminContext,
    Json(payload): Json<AdminMfaVerifyRequest>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let mut rows = conn
        .query(
            "SELECT totp_secret_enc FROM platform_admins WHERE id = ?1 LIMIT 1",
            [LibsqlValue::Integer(admin.admin_id)],
        )
        .await?;
    let enc_secret = rows
        .next()
        .await?
        .and_then(|r| r.get::<Option<String>>(0).ok().flatten())
        .ok_or_else(|| {
            AppError::BadRequest("MFA has not been enrolled yet. Start enrollment first.".to_string())
        })?;

    let secret = crate::email::open_secret(&state.config, &enc_secret).ok_or_else(|| {
        AppError::Internal("Failed to decrypt administrator MFA secret".to_string())
    })?;

    if !verify_totp_code(&secret, &payload.code) {
        let ev = admin_audit_event(
            &audit_ctx,
            admin.user_id,
            "admin.auth.mfa_failed",
            "platform_admin",
            Some(admin.admin_id),
        )
        .with_outcome(AuditOutcome::Failure);
        if let Err(err) = persist_audit_event(&conn, &ev).await {
            record_audit_persist_failure(&ev.action, &err);
        }
        return Err(AppError::Unauthorized(
            "Invalid 6-digit authenticator code".to_string(),
        ));
    }

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    tx.execute(
        "UPDATE platform_admins SET mfa_enabled = 1, last_mfa_at = datetime('now'), updated_at = datetime('now') WHERE id = ?1",
        [LibsqlValue::Integer(admin.admin_id)],
    )
    .await?;
    tx.execute(
        "UPDATE platform_admin_sessions SET mfa_verified = 1 WHERE id = ?1",
        [LibsqlValue::Integer(admin.session_id)],
    )
    .await?;
    tx.commit().await?;

    let ev = admin_audit_event(
        &audit_ctx,
        admin.user_id,
        "admin.auth.mfa_verified",
        "platform_admin",
        Some(admin.admin_id),
    )
    .with_metadata(json!({ "session_id": admin.session_id }));
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({
        "verified": true,
        "admin": {
            "id": admin.admin_id,
            "user_id": admin.user_id,
            "email": admin.email,
            "display_name": admin.display_name,
            "role": admin.role.as_str(),
            "mfa_verified": true,
        }
    })))
}

pub async fn admin_me(admin: PlatformAdminContext) -> Json<Value> {
    Json(json!({
        "admin": {
            "id": admin.admin_id,
            "user_id": admin.user_id,
            "email": admin.email,
            "display_name": admin.display_name,
            "role": admin.role.as_str(),
            "mfa_verified": admin.mfa_verified,
        }
    }))
}

pub async fn admin_logout(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    PendingMfaAdminContext(admin): PendingMfaAdminContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    conn.execute(
        "UPDATE platform_admin_sessions SET revoked_at = datetime('now') WHERE id = ?1 AND revoked_at IS NULL",
        [LibsqlValue::Integer(admin.session_id)],
    )
    .await?;
    let ev = admin_audit_event(
        &audit_ctx,
        admin.user_id,
        "admin.auth.logout",
        "platform_admin_session",
        Some(admin.session_id),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }
    Ok(Json(json!({ "logged_out": true })))
}

#[derive(Debug, Deserialize)]
pub struct UpsertPlatformAdminRequest {
    pub email: String,
    pub role: String,
    #[serde(default = "default_active_status")]
    pub status: String,
}

fn default_active_status() -> String {
    "active".to_string()
}

#[derive(Debug, Deserialize)]
pub struct MfaRecoverRequest {
    pub recovery_code: String,
}

pub async fn list_platform_admins(
    State(state): State<AppState>,
    admin: PlatformAdminContext,
) -> Result<Json<Value>, AppError> {
    admin.require_owner()?;
    let conn = state.conn()?;
    let mut rows = conn
        .query(
            "SELECT pa.id, pa.user_id, u.email, u.display_name, pa.role, pa.status, pa.mfa_enabled, pa.last_mfa_at, pa.created_at
             FROM platform_admins pa
             JOIN users u ON u.id = pa.user_id
             ORDER BY pa.id ASC",
            (),
        )
        .await?;
    let mut admins = Vec::new();
    while let Some(r) = rows.next().await? {
        admins.push(json!({
            "id": r.get::<i64>(0)?,
            "user_id": r.get::<i64>(1)?,
            "email": r.get::<String>(2)?,
            "display_name": r.get::<String>(3)?,
            "role": r.get::<String>(4)?,
            "status": r.get::<String>(5)?,
            "mfa_enabled": r.get::<i64>(6)? == 1,
            "last_mfa_at": r.get::<Option<String>>(7)?,
            "created_at": r.get::<String>(8)?,
        }));
    }
    Ok(Json(json!({ "admins": admins })))
}

pub async fn upsert_platform_admin(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Json(payload): Json<UpsertPlatformAdminRequest>,
) -> Result<Json<Value>, AppError> {
    admin.require_owner()?;
    let role = crate::admin_auth::PlatformAdminRole::parse(&payload.role)
        .ok_or_else(|| AppError::BadRequest("Invalid platform admin role".to_string()))?;
    let status = payload.status.trim().to_ascii_lowercase();
    if !matches!(status.as_str(), "active" | "suspended") {
        return Err(AppError::BadRequest(
            "Status must be 'active' or 'suspended'".to_string(),
        ));
    }
    let email = payload.email.trim().to_ascii_lowercase();
    if email.is_empty() {
        return Err(AppError::BadRequest("Email is required".to_string()));
    }

    let conn = state.conn()?;
    let mut user_rows = conn
        .query(
            "SELECT id FROM users WHERE LOWER(email) = ?1 LIMIT 1",
            [LibsqlValue::Text(email.clone())],
        )
        .await?;
    let target_user_id: i64 = user_rows
        .next()
        .await?
        .map(|r| r.get::<i64>(0))
        .transpose()?
        .ok_or_else(|| AppError::NotFound)?;

    if target_user_id == admin.user_id && status != "active" {
        return Err(AppError::BadRequest(
            "Cannot suspend your own platform admin account".to_string(),
        ));
    }

    conn.execute(
        "INSERT INTO platform_admins (user_id, role, status, mfa_enabled, created_by_user_id)
         VALUES (?1, ?2, ?3, 0, ?4)
         ON CONFLICT(user_id) DO UPDATE SET
            role = excluded.role,
            status = excluded.status,
            updated_at = datetime('now')",
        [
            LibsqlValue::Integer(target_user_id),
            LibsqlValue::Text(role.as_str().to_string()),
            LibsqlValue::Text(status.clone()),
            LibsqlValue::Integer(admin.user_id),
        ],
    )
    .await?;

    if status != "active" {
        conn.execute(
            "UPDATE platform_admin_sessions SET revoked_at = datetime('now')
             WHERE admin_id = (SELECT id FROM platform_admins WHERE user_id = ?1) AND revoked_at IS NULL",
            [LibsqlValue::Integer(target_user_id)],
        )
        .await?;
    }

    let ev = admin_audit_event(
        &audit_ctx,
        admin.user_id,
        "admin.security.admin_upserted",
        "platform_admin",
        Some(target_user_id),
    )
    .with_metadata(json!({ "email": email, "role": role.as_str(), "status": status }));
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({ "saved": true, "user_id": target_user_id, "role": role.as_str(), "status": status })))
}

pub async fn generate_recovery_codes(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let mut plain_codes = Vec::with_capacity(8);
    let mut hashed_codes = Vec::with_capacity(8);
    for _ in 0..8 {
        let raw = uuid::Uuid::new_v4().simple().to_string();
        let code = format!("{}-{}", &raw[..4], &raw[4..8]).to_ascii_uppercase();
        hashed_codes.push(hash_admin_token(&code));
        plain_codes.push(code);
    }
    let hashes_json = serde_json::to_string(&hashed_codes)
        .map_err(|e| AppError::Internal(format!("Failed to serialize recovery codes: {e}")))?;

    conn.execute(
        "UPDATE platform_admins SET recovery_codes_hash_json = ?1, updated_at = datetime('now') WHERE id = ?2",
        [
            LibsqlValue::Text(hashes_json),
            LibsqlValue::Integer(admin.admin_id),
        ],
    )
    .await?;

    let ev = admin_audit_event(
        &audit_ctx,
        admin.user_id,
        "admin.auth.recovery_codes_generated",
        "platform_admin",
        Some(admin.admin_id),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({ "recovery_codes": plain_codes })))
}

pub async fn admin_mfa_recover(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    PendingMfaAdminContext(admin): PendingMfaAdminContext,
    Json(payload): Json<MfaRecoverRequest>,
) -> Result<Json<Value>, AppError> {
    let normalized = payload.recovery_code.trim().to_ascii_uppercase();
    if normalized.is_empty() {
        return Err(AppError::BadRequest("Recovery code is required".to_string()));
    }
    let candidate_hash = hash_admin_token(&normalized);
    let conn = state.conn()?;
    let mut rows = conn
        .query(
            "SELECT recovery_codes_hash_json FROM platform_admins WHERE id = ?1 LIMIT 1",
            [LibsqlValue::Integer(admin.admin_id)],
        )
        .await?;
    let raw_json = rows
        .next()
        .await?
        .and_then(|r| r.get::<Option<String>>(0).ok().flatten())
        .unwrap_or_else(|| "[]".to_string());
    let mut hashes: Vec<String> = serde_json::from_str(&raw_json).unwrap_or_default();

    let pos = hashes.iter().position(|h| h == &candidate_hash).ok_or_else(|| {
        AppError::Unauthorized("Invalid or already used recovery code".to_string())
    })?;
    hashes.remove(pos);
    let updated_json = serde_json::to_string(&hashes)
        .map_err(|e| AppError::Internal(format!("Failed to serialize recovery codes: {e}")))?;

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    tx.execute(
        "UPDATE platform_admins SET recovery_codes_hash_json = ?1, last_mfa_at = datetime('now'), updated_at = datetime('now') WHERE id = ?2",
        [
            LibsqlValue::Text(updated_json),
            LibsqlValue::Integer(admin.admin_id),
        ],
    )
    .await?;
    tx.execute(
        "UPDATE platform_admin_sessions SET mfa_verified = 1 WHERE id = ?1",
        [LibsqlValue::Integer(admin.session_id)],
    )
    .await?;
    tx.commit().await?;

    let ev = admin_audit_event(
        &audit_ctx,
        admin.user_id,
        "admin.auth.mfa_recovered",
        "platform_admin",
        Some(admin.admin_id),
    )
    .with_metadata(json!({ "remaining_codes": hashes.len() }));
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({
        "verified": true,
        "remaining_codes": hashes.len(),
        "admin": {
            "id": admin.admin_id,
            "user_id": admin.user_id,
            "email": admin.email,
            "display_name": admin.display_name,
            "role": admin.role.as_str(),
            "mfa_verified": true,
        }
    })))
}
