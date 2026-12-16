use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use libsql::Value as LibsqlValue;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    auth::{
        CurrentUser, authenticate_password, build_refresh_cookie, clear_refresh_cookie,
        extract_refresh_cookie, issue_tokens, organizations_for_user,
        revoke_refresh_cookie_session, rotate_refresh_token, serialize_user, verify_cookie_csrf,
        verify_firebase_id_token,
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

pub async fn login(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<LoginRequest>,
) -> Result<Response, AppError> {
    verify_cookie_csrf(&headers, &state.config)?;
    let conn = state.conn()?;
    let t0 = std::time::Instant::now();
    let user = match authenticate_password(&conn, &payload.email, &payload.password).await? {
        Some(u) => u,
        None => {
            let _ = emit_event_full(
                &conn,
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

    let _ = conn
        .execute(
            "UPDATE users SET last_login_at = datetime('now') WHERE id = ?",
            [libsql::Value::Integer(user_id)],
        )
        .await;
    let _ = emit_event_full(
        &conn,
        None,
        "auth.login_success",
        None,
        None,
        None,
        Some(user_id),
    )
    .await;
    let t2 = std::time::Instant::now();

    let issued = issue_tokens(&state.config, &conn, user_id).await?;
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
    let (issued, user_id, reuse_detected) =
        match rotate_refresh_token(&state.config, &conn, &refresh_cookie).await {
            Ok(v) => v,
            Err(AppError::Unauthorized(msg)) => {
                return Ok(unauthorized_clearing_cookie(&state.config, &msg));
            }
            Err(other) => return Err(other),
        };

    if reuse_detected {
        crate::auth::invalidate_org_context_for_user(user_id);
        let _ = emit_event_full(
            &conn,
            None,
            "auth.refresh_reuse_detected",
            None,
            None,
            None,
            Some(user_id),
        )
        .await;
        return Ok(unauthorized_clearing_cookie(
            &state.config,
            "Invalid refresh token",
        ));
    }

    let (identity_res, _) = tokio::join!(
        load_active_identity(&conn, user_id, None),
        emit_event_full(
            &conn,
            None,
            "auth.token_refreshed",
            None,
            None,
            None,
            Some(user_id),
        ),
    );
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
    headers: HeaderMap,
) -> Result<Response, AppError> {
    verify_cookie_csrf(&headers, &state.config)?;
    let conn = state.conn()?;

    if let Ok(Some(refresh_cookie)) = extract_refresh_cookie(&headers, &state.config)
        && let Some(user_id) = revoke_refresh_cookie_session(&conn, &refresh_cookie).await?
    {
        crate::auth::invalidate_org_context_for_user(user_id);
        let _ = emit_event_full(&conn, None, "auth.logout", None, None, None, Some(user_id)).await;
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

    let _ = emit_event_full(
        &conn,
        None,
        "auth.login_success",
        None,
        None,
        Some(&json!({"method": "firebase"})),
        Some(user_id),
    )
    .await;

    let issued = issue_tokens(&state.config, &conn, user_id).await?;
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
