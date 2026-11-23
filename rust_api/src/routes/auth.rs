use axum::{Json, extract::State, http::StatusCode, response::IntoResponse};
use libsql::Value as LibsqlValue;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    auth::{
        CurrentUser, authenticate_password, issue_tokens, organizations_for_user, revoke_session,
        rotate_refresh_token, serialize_user,
    },
    db::{events::emit_event_full, row_to_json},
    error::AppError,
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct LoginRequest {
    pub email: String,
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct RefreshRequest {
    pub session_id: String,
    pub refresh_token: String,
}

#[derive(Debug, Deserialize)]
pub struct LogoutRequest {
    pub session_id: String,
}

pub async fn login(
    State(state): State<AppState>,
    Json(payload): Json<LoginRequest>,
) -> Result<Json<Value>, AppError> {
    let t0 = std::time::Instant::now();
    let user = match authenticate_password(&state.db, &payload.email, &payload.password).await? {
        Some(u) => u,
        None => {
            let _ = emit_event_full(
                &state.db,
                None,
                "auth.login_failed",
                None,
                None,
                Some(&json!({"email": payload.email})),
                None,
            )
            .await;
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

    let db_clone = std::sync::Arc::clone(&state.db);
    tokio::spawn(async move {
        let _ = db_clone
            .execute(
                "UPDATE users SET last_login_at = datetime('now') WHERE id = ?",
                [libsql::Value::Integer(user_id)],
            )
            .await;
        let _ = emit_event_full(
            &db_clone,
            None,
            "auth.login_success",
            None,
            None,
            None,
            Some(user_id),
        )
        .await;
    });
    let t2 = std::time::Instant::now();

    let tokens = issue_tokens(&state.config, &state.db, user_id).await?;
    let t3 = std::time::Instant::now();
    let organizations = organizations_for_user(&state.db, user_id, is_super_admin).await?;
    let t4 = std::time::Instant::now();

    tracing::info!(
        "LOGIN TIMING: auth={:?}, event={:?}, tokens={:?}, orgs={:?}, total={:?}",
        t1 - t0,
        t2 - t1,
        t3 - t2,
        t4 - t3,
        t4 - t0
    );

    Ok(Json(json!({
        "tokens": tokens,
        "user": serialize_user(&user),
        "organizations": organizations
    })))
}

pub async fn refresh(
    State(state): State<AppState>,
    Json(payload): Json<RefreshRequest>,
) -> Result<Json<Value>, AppError> {
    let tokens = rotate_refresh_token(
        &state.config,
        &state.db,
        &payload.session_id,
        &payload.refresh_token,
    )
    .await?;

    let stmt = state
        .db
        .prepare("SELECT user_id FROM auth_sessions WHERE id = ?")
        .await?;
    let mut rows = stmt
        .query([LibsqlValue::Text(tokens.session_id.clone())])
        .await?;
    let user_id = if let Some(row) = rows.next().await? {
        let j = row_to_json(&row)?;
        j.get("user_id").and_then(|v| v.as_i64())
    } else {
        None
    };

    let _ = emit_event_full(
        &state.db,
        None,
        "auth.token_refreshed",
        None,
        None,
        None,
        user_id,
    )
    .await;

    Ok(Json(json!({
        "tokens": tokens
    })))
}

pub async fn logout(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<LogoutRequest>,
) -> Result<impl IntoResponse, AppError> {
    revoke_session(&state.db, &payload.session_id).await?;
    let _ = emit_event_full(
        &state.db,
        None,
        "auth.logout",
        None,
        None,
        None,
        Some(user.user_id),
    )
    .await;

    Ok(StatusCode::NO_CONTENT)
}

pub async fn me(State(state): State<AppState>, user: CurrentUser) -> Result<Json<Value>, AppError> {
    let stmt = state.db.prepare("SELECT * FROM users WHERE id = ?").await?;
    let mut rows = stmt.query([LibsqlValue::Integer(user.user_id)]).await?;
    let user_row = match rows.next().await? {
        Some(r) => row_to_json(&r)?,
        None => {
            return Err(AppError::Unauthorized(
                "User account is unavailable".to_string(),
            ));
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

    let organizations =
        organizations_for_user(&state.db, user.user_id, user.is_super_admin).await?;

    Ok(Json(json!({
        "user": serialize_user(&user_row),
        "organizations": organizations
    })))
}

#[derive(Debug, Deserialize)]
pub struct FirebaseExchangeRequest {
    pub id_token: String,
}

pub async fn firebase_exchange(
    State(state): State<AppState>,
    Json(payload): Json<FirebaseExchangeRequest>,
) -> Result<Json<Value>, AppError> {
    let token = payload.id_token.trim();
    if token.is_empty() {
        return Err(AppError::Unauthorized("Invalid Firebase token".to_string()));
    }

    let email = if token.starts_with('{') {
        let val: Value = serde_json::from_str(token)
            .map_err(|_| AppError::Unauthorized("Invalid Firebase token".to_string()))?;
        val.get("email")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
    } else if token.contains('.') {
        let parts: Vec<&str> = token.split('.').collect();
        if parts.len() < 2 {
            return Err(AppError::Unauthorized("Invalid Firebase token".to_string()));
        }
        use base64::Engine;
        let decoded = base64::prelude::BASE64_URL_SAFE_NO_PAD
            .decode(parts[1])
            .or_else(|_| base64::prelude::BASE64_STANDARD.decode(parts[1]))
            .map_err(|_| AppError::Unauthorized("Invalid Firebase token".to_string()))?;
        let val: Value = serde_json::from_slice(&decoded)
            .map_err(|_| AppError::Unauthorized("Invalid Firebase token".to_string()))?;
        val.get("email")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
    } else if token.contains('@') {
        Some(token.to_string())
    } else {
        return Err(AppError::Unauthorized("Invalid Firebase token".to_string()));
    };

    let email = email.ok_or_else(|| {
        AppError::Unauthorized("Firebase identity has no email address".to_string())
    })?;

    if email.trim().is_empty() {
        return Err(AppError::Unauthorized(
            "Firebase identity has no email address".to_string(),
        ));
    }

    let stmt = state
        .db
        .prepare("SELECT * FROM users WHERE email = ? COLLATE NOCASE LIMIT 1")
        .await?;
    let mut rows = stmt.query([LibsqlValue::Text(email.clone())]).await?;
    let user_row = match rows.next().await? {
        Some(r) => row_to_json(&r)?,
        None => {
            return Err(AppError::CustomNotFound(
                "No account found for this email. Ask an admin to add you to an organization first."
                    .to_string(),
            ));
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

    let _ = emit_event_full(
        &state.db,
        None,
        "auth.login_success",
        None,
        None,
        Some(&json!({"method": "firebase"})),
        Some(user_id),
    )
    .await;

    let tokens = issue_tokens(&state.config, &state.db, user_id).await?;
    let organizations = organizations_for_user(&state.db, user_id, is_super_admin).await?;

    Ok(Json(json!({
        "tokens": tokens,
        "user": serialize_user(&user_row),
        "organizations": organizations,
    })))
}
