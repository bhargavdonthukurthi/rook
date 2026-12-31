use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use libsql::Value as LibsqlValue;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    audit::{AuditCategory, AuditContext, AuditEvent, AuditOutcome, persist_audit_event},
    auth::{
        CurrentUser, authenticate_password, build_refresh_cookie, clear_refresh_cookie,
        extract_refresh_cookie, issue_tokens_with_meta, list_active_sessions,
        list_user_security_activity, organizations_for_user, revoke_other_session_families,
        revoke_refresh_cookie_session, revoke_session_family, rotate_refresh_token_with_meta,
        serialize_user, verify_cookie_csrf, verify_firebase_id_token,
    },
    db::row_to_json,
    error::AppError,
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct LoginRequest {
    pub email: String,
    pub password: String,
    #[serde(default)]
    pub turnstile_token: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TurnstileSiteverifyResponse {
    success: bool,
    #[serde(rename = "error-codes", default)]
    error_codes: Vec<String>,
}

async fn verify_turnstile(
    state: &AppState,
    token: Option<&str>,
    remote_ip: Option<&str>,
) -> Result<(), AppError> {
    let Some(secret) = state.config.turnstile_secret_key() else {
        return Ok(());
    };
    let response_token = token
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .ok_or_else(|| {
            AppError::BadRequest(
                "Please complete the security verification and try again.".to_string(),
            )
        })?;

    let mut body = json!({
        "secret": secret,
        "response": response_token,
    });
    if let Some(ip) = remote_ip.map(str::trim).filter(|v| !v.is_empty()) {
        body["remoteip"] = json!(ip);
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| AppError::Internal(format!("Failed to build Turnstile client: {}", e)))?;

    let resp = client
        .post("https://challenges.cloudflare.com/turnstile/v0/siteverify")
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| {
            tracing::warn!(error = %e, "Cloudflare Turnstile siteverify request failed");
            AppError::ServiceUnavailable(
                "Unable to verify security check. Please try again.".to_string(),
            )
        })?;

    if !resp.status().is_success() {
        tracing::warn!(status = %resp.status(), "Cloudflare Turnstile siteverify returned non-2xx");
        return Err(AppError::ServiceUnavailable(
            "Unable to verify security check. Please try again.".to_string(),
        ));
    }

    let text = resp.text().await.map_err(|e| {
        tracing::warn!(error = %e, "Failed to read Turnstile siteverify response");
        AppError::ServiceUnavailable(
            "Unable to verify security check. Please try again.".to_string(),
        )
    })?;
    let parsed: TurnstileSiteverifyResponse = serde_json::from_str(&text).map_err(|e| {
        tracing::warn!(error = %e, "Failed to parse Turnstile siteverify response");
        AppError::ServiceUnavailable(
            "Unable to verify security check. Please try again.".to_string(),
        )
    })?;

    if !parsed.success {
        tracing::info!(error_codes = ?parsed.error_codes, "Cloudflare Turnstile verification rejected");
        return Err(AppError::BadRequest(
            "Security verification failed. Please try again.".to_string(),
        ));
    }

    Ok(())
}

pub async fn login(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    headers: HeaderMap,
    Json(payload): Json<LoginRequest>,
) -> Result<Response, AppError> {
    verify_cookie_csrf(&headers, &state.config)?;
    verify_turnstile(
        &state,
        payload.turnstile_token.as_deref(),
        audit_ctx.ip_address.as_deref(),
    )
    .await?;
    let conn = state.conn()?;
    let t0 = std::time::Instant::now();
    let user = match authenticate_password(&conn, &payload.email, &payload.password).await? {
        Some(u) => u,
        None => {
            let ev = AuditEvent::from_context(
                &audit_ctx,
                "auth.login_failed",
                AuditCategory::Auth,
                "auth_session",
                None,
            )
            .with_outcome(AuditOutcome::Failure)
            .with_metadata(json!({"method": "password"}));
            if let Err(err) = persist_audit_event(&conn, &ev).await {
                crate::audit::record_audit_persist_failure(&ev.action, &err);
            }
            return Err(AppError::Unauthorized(
                "Invalid username or password".to_string(),
            ));
        }
    };
    let t1 = std::time::Instant::now();

    let user_id = user.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
    let is_super_admin = user
        .get("is_super_admin")
        .and_then(|v| v.as_i64())
        .map(|i| i == 1)
        .unwrap_or(false);

    let _ = conn
        .execute(
            "UPDATE users SET last_login_at = datetime('now') WHERE id = ?",
            [libsql::Value::Integer(user_id)],
        )
        .await;
    let issued = issue_tokens_with_meta(
        &state.config,
        &conn,
        user_id,
        audit_ctx.ip_address.as_deref(),
        audit_ctx.user_agent.as_deref(),
    )
    .await?;
    let t2 = std::time::Instant::now();

    let ev = AuditEvent::from_context(
        &audit_ctx
            .clone()
            .with_user(user_id, Some(issued.tokens.session_id.clone())),
        "auth.login_success",
        AuditCategory::Auth,
        "auth_session",
        None,
    )
    .with_metadata(json!({"method": "password"}));
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        crate::audit::record_audit_persist_failure(&ev.action, &err);
    }
    let t3 = std::time::Instant::now();
    let organizations = organizations_for_user(&conn, user_id, is_super_admin).await?;
    let t4 = std::time::Instant::now();

    tracing::info!(
        "LOGIN TIMING: auth={:?}, event={:?}, tokens={:?}, orgs={:?}, total={:?}",
        t1 - t0,
        t2 - t1,
        t3 - t2,
        t4 - t3,
        t4 - t0
    );

    let cookie = build_refresh_cookie(
        &state.config,
        &issued.refresh_cookie_value,
        issued.refresh_cookie_max_age,
    )?;

    Ok((
        StatusCode::OK,
        [(header::SET_COOKIE, cookie)],
        Json(json!({
            "tokens": issued.tokens,
            "user": serialize_user(&user),
            "organizations": organizations
        })),
    )
        .into_response())
}

async fn load_active_identity(
    conn: &libsql::Connection,
    user_id: i64,
    is_super_admin_override: Option<bool>,
) -> Result<(Value, Value), AppError> {
    let user_row = {
        let mut rows = conn
            .query(
                "SELECT * FROM users WHERE id = ?",
                [LibsqlValue::Integer(user_id)],
            )
            .await?;
        match rows.next().await? {
            Some(r) => row_to_json(&r)?,
            None => {
                return Err(AppError::Unauthorized(
                    "User account is unavailable".to_string(),
                ));
            }
        }
    };

    let status = user_row
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if status != "active" {
        return Err(AppError::Unauthorized(
            "User account is unavailable".to_string(),
        ));
    }

    let is_super_admin = is_super_admin_override.unwrap_or_else(|| {
        user_row
            .get("is_super_admin")
            .and_then(|v| v.as_i64())
            .map(|i| i == 1)
            .unwrap_or(false)
    });
    let organizations = organizations_for_user(conn, user_id, is_super_admin).await?;

    Ok((serialize_user(&user_row), Value::Array(organizations)))
}

fn unauthorized_clearing_cookie(config: &crate::config::Config, detail: &str) -> Response {
    (
        StatusCode::UNAUTHORIZED,
        [(header::SET_COOKIE, clear_refresh_cookie(config))],
        Json(json!({ "detail": detail })),
    )
        .into_response()
}

pub async fn refresh(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    verify_cookie_csrf(&headers, &state.config)?;

    let refresh_cookie = match extract_refresh_cookie(&headers, &state.config) {
        Ok(Some(token)) => token,
        Ok(None) | Err(_) => {
            return Ok(unauthorized_clearing_cookie(
                &state.config,
                "Invalid refresh token",
            ));
        }
    };

    let conn = state.conn()?;
    let (issued, user_id, reuse_detected) = match rotate_refresh_token_with_meta(
        &state.config,
        &conn,
        &refresh_cookie,
        audit_ctx.ip_address.as_deref(),
        audit_ctx.user_agent.as_deref(),
    )
    .await
    {
        Ok(v) => v,
        Err(AppError::Unauthorized(msg)) => {
            return Ok(unauthorized_clearing_cookie(&state.config, &msg));
        }
        Err(other) => return Err(other),
    };

    if reuse_detected {
        crate::auth::invalidate_org_context_for_user(user_id);
        let ev = AuditEvent::from_context(
            &audit_ctx.with_user(user_id, None),
            "auth.refresh_reuse_detected",
            AuditCategory::Security,
            "auth_session",
            None,
        )
        .with_outcome(AuditOutcome::Denied);
        if let Err(err) = persist_audit_event(&conn, &ev).await {
            crate::audit::record_audit_persist_failure(&ev.action, &err);
        }
        return Ok(unauthorized_clearing_cookie(
            &state.config,
            "Invalid refresh token",
        ));
    }

    let refresh_ev = AuditEvent::from_context(
        &audit_ctx.with_user(user_id, Some(issued.tokens.session_id.clone())),
        "auth.token_refreshed",
        AuditCategory::Auth,
        "auth_session",
        None,
    );
    let (identity_res, audit_res) = tokio::join!(
        load_active_identity(&conn, user_id, None),
        persist_audit_event(&conn, &refresh_ev),
    );
    if let Err(err) = audit_res {
        crate::audit::record_audit_persist_failure(&refresh_ev.action, &err);
    }
    let (user_json, organizations) = match identity_res {
        Ok(v) => v,
        Err(AppError::Unauthorized(msg)) => {
            return Ok(unauthorized_clearing_cookie(&state.config, &msg));
        }
        Err(other) => return Err(other),
    };

    let cookie = build_refresh_cookie(
        &state.config,
        &issued.refresh_cookie_value,
        issued.refresh_cookie_max_age,
    )?;

    Ok((
        StatusCode::OK,
        [(header::SET_COOKIE, cookie)],
        Json(json!({
            "tokens": issued.tokens,
            "user": user_json,
            "organizations": organizations
        })),
    )
        .into_response())
}

pub async fn logout(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    verify_cookie_csrf(&headers, &state.config)?;
    let conn = state.conn()?;

    if let Ok(Some(refresh_cookie)) = extract_refresh_cookie(&headers, &state.config)
        && let Some(user_id) = revoke_refresh_cookie_session(&conn, &refresh_cookie).await?
    {
        crate::auth::invalidate_org_context_for_user(user_id);
        let ev = AuditEvent::from_context(
            &audit_ctx.with_user(user_id, None),
            "auth.logout",
            AuditCategory::Auth,
            "auth_session",
            None,
        );
        if let Err(err) = persist_audit_event(&conn, &ev).await {
            crate::audit::record_audit_persist_failure(&ev.action, &err);
        }
    }

    Ok((
        StatusCode::NO_CONTENT,
        [(header::SET_COOKIE, clear_refresh_cookie(&state.config))],
    )
        .into_response())
}

pub async fn me(State(state): State<AppState>, user: CurrentUser) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let (user_json, organizations) =
        load_active_identity(&conn, user.user_id, Some(user.is_super_admin)).await?;

    Ok(Json(json!({
        "user": user_json,
        "organizations": organizations
    })))
}

#[derive(Debug, Deserialize)]
pub struct FirebaseExchangeRequest {
    pub id_token: String,
}

pub async fn firebase_exchange(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    headers: HeaderMap,
    Json(payload): Json<FirebaseExchangeRequest>,
) -> Result<Response, AppError> {
    verify_cookie_csrf(&headers, &state.config)?;
    let conn = state.conn()?;
    let token = payload.id_token.trim();
    if token.is_empty() {
        return Err(AppError::Unauthorized("Invalid Firebase token".to_string()));
    }

    let project_id = state.config.firebase_project_id().unwrap_or_default();
    let jwks_url = state.config.firebase_jwks_url();
    let email = verify_firebase_id_token(token, &project_id, &jwks_url).await?;

    let user_row = {
        let mut rows = conn
            .query(
                "SELECT * FROM users WHERE email = ? COLLATE NOCASE LIMIT 1",
                [LibsqlValue::Text(email.clone())],
            )
            .await?;
        match rows.next().await? {
            Some(r) => row_to_json(&r)?,
            None => {
                return Err(AppError::CustomNotFound(
                    "No account found for this email. Ask an admin to add you to an organization first."
                        .to_string(),
                ));
            }
        }
    };

    let status = user_row
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if status != "active" {
        return Err(AppError::CustomForbidden(
            "User account is inactive".to_string(),
        ));
    }

    let user_id = user_row.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
    let is_super_admin = user_row
        .get("is_super_admin")
        .and_then(|v| v.as_i64())
        .map(|i| i == 1)
        .unwrap_or(false);

    let issued = issue_tokens_with_meta(
        &state.config,
        &conn,
        user_id,
        audit_ctx.ip_address.as_deref(),
        audit_ctx.user_agent.as_deref(),
    )
    .await?;

    let ev = AuditEvent::from_context(
        &audit_ctx.with_user(user_id, Some(issued.tokens.session_id.clone())),
        "auth.login_success",
        AuditCategory::Auth,
        "auth_session",
        None,
    )
    .with_metadata(json!({"method": "firebase"}));
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        crate::audit::record_audit_persist_failure(&ev.action, &err);
    }
    let organizations = organizations_for_user(&conn, user_id, is_super_admin).await?;

    let cookie = build_refresh_cookie(
        &state.config,
        &issued.refresh_cookie_value,
        issued.refresh_cookie_max_age,
    )?;

    Ok((
        StatusCode::OK,
        [(header::SET_COOKIE, cookie)],
        Json(json!({
            "tokens": issued.tokens,
            "user": serialize_user(&user_row),
            "organizations": organizations,
        })),
    )
        .into_response())
}

pub async fn list_sessions(
    State(state): State<AppState>,
    user: CurrentUser,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let sessions =
        list_active_sessions(&conn, user.user_id, user.session_family_id.as_deref()).await?;
    Ok(Json(json!({
        "sessions": sessions,
        "access_token_ttl_minutes": state.config.access_token_minutes(),
    })))
}

pub async fn revoke_user_session(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    user: CurrentUser,
    Path(session_id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let revoked = revoke_session_family(&conn, user.user_id, &session_id, &audit_ctx).await?;
    Ok(Json(json!({
        "revoked": true,
        "rows_revoked": revoked,
    })))
}

pub async fn revoke_other_sessions(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    user: CurrentUser,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let current = user.session_family_id.as_deref().unwrap_or("");
    let revoked = revoke_other_session_families(&conn, user.user_id, current, &audit_ctx).await?;
    Ok(Json(json!({
        "revoked": true,
        "rows_revoked": revoked,
    })))
}

#[derive(Debug, Deserialize)]
pub struct SecurityActivityQuery {
    pub limit: Option<i64>,
}

pub async fn security_activity(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<SecurityActivityQuery>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let events =
        list_user_security_activity(&conn, user.user_id, query.limit.unwrap_or(50)).await?;
    Ok(Json(json!({ "events": events })))
}
