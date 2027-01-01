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
