use axum::Json;
use axum::extract::{Path, Query, State};
use libsql::Value as LibsqlValue;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::admin_auth::PlatformAdminContext;
use crate::audit::{
    ActorType, AuditCategory, AuditContext, AuditEvent, AuditSource, persist_audit_event,
    record_audit_persist_failure,
};
use crate::error::AppError;
use crate::routes::admin::orgs::ReasonRequest;
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct ListUsersQuery {
    pub q: Option<String>,
    pub status: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

fn admin_user_audit(
    ctx: &AuditContext,
    admin: &PlatformAdminContext,
    action: &str,
    target_user_id: i64,
    metadata: Value,
) -> AuditEvent {
    let mut ev = AuditEvent::from_context(
        &ctx.clone().with_user(admin.user_id, None),
        action,
        AuditCategory::Auth,
        "user",
        Some(target_user_id),
    )
    .with_metadata(metadata);
    ev.actor_type = ActorType::PlatformAdmin;
    ev.source = AuditSource::Admin;
    ev
}

pub async fn list_users(
    State(state): State<AppState>,
    _admin: PlatformAdminContext,
    Query(query): Query<ListUsersQuery>,
) -> Result<Json<Value>, AppError> {
    let limit = query.limit.unwrap_or(25).clamp(1, 100);
    let offset = query.offset.unwrap_or(0).max(0);
    let search = query
        .q
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("%{}%", s.to_lowercase()));
    let status_filter = query
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let conn = state.conn()?;
    let mut where_parts = vec!["1=1".to_string()];
    let mut params: Vec<LibsqlValue> = Vec::new();
    if let Some(ref s) = search {
        let idx = params.len() + 1;
        where_parts.push(format!(
            "(LOWER(COALESCE(u.email, '')) LIKE ?{idx} OR LOWER(u.username) LIKE ?{idx} OR LOWER(u.display_name) LIKE ?{idx})"
        ));
        params.push(LibsqlValue::Text(s.clone()));
    }
    if let Some(ref st) = status_filter {
        let idx = params.len() + 1;
        where_parts.push(format!("u.status = ?{idx}"));
        params.push(LibsqlValue::Text(st.clone()));
    }
    let where_sql = where_parts.join(" AND ");

    let count_sql = format!("SELECT COUNT(*) FROM users u WHERE {where_sql}");
    let mut count_rows = conn.query(&count_sql, params.clone()).await?;
    let total: i64 = count_rows
        .next()
        .await?
        .map(|r| r.get::<i64>(0).unwrap_or(0))
        .unwrap_or(0);

    let limit_idx = params.len() + 1;
    let offset_idx = params.len() + 2;
    params.push(LibsqlValue::Integer(limit));
    params.push(LibsqlValue::Integer(offset));

    let list_sql = format!(
        "SELECT u.id, u.username, u.email, u.display_name, u.status, u.is_super_admin,
                u.last_login_at, u.suspended_at, u.suspended_reason, u.created_at,
                (SELECT COUNT(*) FROM org_members m WHERE m.user_id = u.id) AS org_count,
                (SELECT COUNT(*) FROM auth_sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL) AS active_sessions
         FROM users u
         WHERE {where_sql}
         ORDER BY u.id DESC
         LIMIT ?{limit_idx} OFFSET ?{offset_idx}"
    );
    let mut rows = conn.query(&list_sql, params).await?;
    let mut data = Vec::new();
    while let Some(r) = rows.next().await? {
        data.push(json!({
            "id": r.get::<i64>(0)?,
            "username": r.get::<String>(1)?,
            "email": r.get::<Option<String>>(2)?,
            "display_name": r.get::<Option<String>>(3)?,
            "status": r.get::<String>(4)?,
            "is_super_admin": r.get::<i64>(5)? == 1,
            "last_login_at": r.get::<Option<String>>(6)?,
            "suspended_at": r.get::<Option<String>>(7)?,
            "suspended_reason": r.get::<Option<String>>(8)?,
            "created_at": r.get::<String>(9)?,
            "org_count": r.get::<i64>(10)?,
            "active_sessions": r.get::<i64>(11)?,
        }));
    }

    Ok(Json(json!({
        "data": data,
        "total": total,
        "limit": limit,
        "offset": offset,
    })))
}

pub async fn get_user_detail(
    State(state): State<AppState>,
    _admin: PlatformAdminContext,
    Path(user_id): Path<i64>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let mut rows = conn
        .query(
            "SELECT id, username, email, display_name, status, is_super_admin,
                    last_login_at, suspended_at, suspended_reason, created_at
             FROM users WHERE id = ?1 LIMIT 1",
            [LibsqlValue::Integer(user_id)],
        )
        .await?;
    let r = rows.next().await?.ok_or(AppError::NotFound)?;
    let user = json!({
        "id": r.get::<i64>(0)?,
        "username": r.get::<String>(1)?,
        "email": r.get::<Option<String>>(2)?,
        "display_name": r.get::<Option<String>>(3)?,
        "status": r.get::<String>(4)?,
        "is_super_admin": r.get::<i64>(5)? == 1,
        "last_login_at": r.get::<Option<String>>(6)?,
        "suspended_at": r.get::<Option<String>>(7)?,
        "suspended_reason": r.get::<Option<String>>(8)?,
        "created_at": r.get::<String>(9)?,
    });

    let mut mem_rows = conn
        .query(
            "SELECT o.id, o.name, o.slug, o.status, m.role
             FROM org_members m
             JOIN orgs o ON o.id = m.org_id
             WHERE m.user_id = ?1
             ORDER BY o.name ASC",
            [LibsqlValue::Integer(user_id)],
        )
        .await?;
    let mut memberships = Vec::new();
    while let Some(mr) = mem_rows.next().await? {
        memberships.push(json!({
            "org_id": mr.get::<i64>(0)?,
            "org_name": mr.get::<String>(1)?,
            "org_slug": mr.get::<String>(2)?,
            "org_status": mr.get::<String>(3)?,
            "role": mr.get::<String>(4)?,
        }));
    }

    let mut sess_rows = conn
        .query(
            "SELECT session_id, ip_address, user_agent, created_at, expires_at, revoked_at
             FROM auth_sessions
             WHERE user_id = ?1
             ORDER BY created_at DESC LIMIT 25",
            [LibsqlValue::Integer(user_id)],
        )
        .await?;
    let mut sessions = Vec::new();
    while let Some(sr) = sess_rows.next().await? {
        sessions.push(json!({
            "session_id": sr.get::<String>(0)?,
            "ip_address": sr.get::<Option<String>>(1)?,
            "user_agent": sr.get::<Option<String>>(2)?,
            "created_at": sr.get::<String>(3)?,
            "expires_at": sr.get::<String>(4)?,
            "revoked_at": sr.get::<Option<String>>(5)?,
        }));
    }

    let mut act_rows = conn
        .query(
            "SELECT id, event_type, outcome, ip_address, created_at
             FROM events
             WHERE created_by_user_id = ?1 OR (entity_type = 'user' AND entity_id = ?1)
             ORDER BY id DESC LIMIT 25",
            [LibsqlValue::Integer(user_id)],
        )
        .await?;
    let mut activity = Vec::new();
    while let Some(ar) = act_rows.next().await? {
        activity.push(json!({
            "id": ar.get::<i64>(0)?,
            "action": ar.get::<String>(1)?,
            "outcome": ar.get::<Option<String>>(2)?,
            "ip_address": ar.get::<Option<String>>(3)?,
            "created_at": ar.get::<String>(4)?,
        }));
    }

    Ok(Json(json!({
        "user": user,
        "memberships": memberships,
        "sessions": sessions,
        "activity": activity,
    })))
}

pub async fn suspend_user(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Path(user_id): Path<i64>,
    Json(payload): Json<ReasonRequest>,
) -> Result<Json<Value>, AppError> {
    admin.require_tenant_write()?;
    if user_id == admin.user_id {
        return Err(AppError::BadRequest(
            "You cannot suspend your own active platform owner account.".to_string(),
        ));
    }
    let reason = payload.reason.trim();
    if reason.len() < 3 {
        return Err(AppError::BadRequest(
            "A suspension reason of at least 3 characters is required.".to_string(),
        ));
    }

    let conn = state.conn()?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let updated = tx
        .execute(
            "UPDATE users
             SET status = 'suspended',
                 token_version = token_version + 1,
                 suspended_at = datetime('now'),
                 suspended_reason = ?1,
                 suspended_by_admin_id = ?2,
                 updated_at = datetime('now')
             WHERE id = ?3",
            [
                LibsqlValue::Text(reason.to_string()),
                LibsqlValue::Integer(admin.admin_id),
                LibsqlValue::Integer(user_id),
            ],
        )
        .await?;
    if updated == 0 {
        return Err(AppError::NotFound);
    }
    tx.execute(
        "UPDATE auth_sessions SET revoked_at = datetime('now') WHERE user_id = ?1 AND revoked_at IS NULL",
        [LibsqlValue::Integer(user_id)],
    )
    .await?;
    tx.commit().await?;

    let ev = admin_user_audit(
        &audit_ctx,
        &admin,
        "admin.user.suspended",
        user_id,
        json!({ "reason": reason }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({ "user_id": user_id, "status": "suspended" })))
}

pub async fn restore_user(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Path(user_id): Path<i64>,
    Json(payload): Json<ReasonRequest>,
) -> Result<Json<Value>, AppError> {
    admin.require_tenant_write()?;
    let reason = payload.reason.trim();
    if reason.len() < 3 {
        return Err(AppError::BadRequest(
            "A restoration reason is required.".to_string(),
        ));
    }
    let conn = state.conn()?;
    let updated = conn
        .execute(
            "UPDATE users
             SET status = 'active',
                 suspended_at = NULL,
                 suspended_reason = NULL,
                 suspended_by_admin_id = NULL,
                 updated_at = datetime('now')
             WHERE id = ?1",
            [LibsqlValue::Integer(user_id)],
        )
        .await?;
    if updated == 0 {
        return Err(AppError::NotFound);
    }

    let ev = admin_user_audit(
        &audit_ctx,
        &admin,
        "admin.user.restored",
        user_id,
        json!({ "reason": reason }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({ "user_id": user_id, "status": "active" })))
}

pub async fn revoke_user_session(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Path((user_id, session_id)): Path<(i64, String)>,
) -> Result<Json<Value>, AppError> {
    admin.require_tenant_write()?;
    let conn = state.conn()?;
    let revoked = conn
        .execute(
            "UPDATE auth_sessions SET revoked_at = datetime('now') WHERE user_id = ?1 AND session_id = ?2 AND revoked_at IS NULL",
            [LibsqlValue::Integer(user_id), LibsqlValue::Text(session_id.clone())],
        )
        .await?;
    let ev = admin_user_audit(
        &audit_ctx,
        &admin,
        "admin.user.session_revoked",
        user_id,
        json!({ "session_id": session_id, "rows_revoked": revoked }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }
    Ok(Json(json!({ "revoked": revoked > 0 })))
}

pub async fn revoke_all_user_sessions(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Path(user_id): Path<i64>,
) -> Result<Json<Value>, AppError> {
    admin.require_tenant_write()?;
    let conn = state.conn()?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    tx.execute(
        "UPDATE users SET token_version = token_version + 1, updated_at = datetime('now') WHERE id = ?1",
        [LibsqlValue::Integer(user_id)],
    )
    .await?;
    let revoked = tx
        .execute(
            "UPDATE auth_sessions SET revoked_at = datetime('now') WHERE user_id = ?1 AND revoked_at IS NULL",
            [LibsqlValue::Integer(user_id)],
        )
        .await?;
    tx.commit().await?;

    let ev = admin_user_audit(
        &audit_ctx,
        &admin,
        "admin.user.all_sessions_revoked",
        user_id,
        json!({ "rows_revoked": revoked }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }
    Ok(Json(json!({ "revoked_count": revoked })))
}

pub async fn revoke_user_membership(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Path((user_id, org_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    admin.require_tenant_write()?;
    let conn = state.conn()?;
    let deleted = conn
        .execute(
            "DELETE FROM org_members WHERE user_id = ?1 AND org_id = ?2",
            [LibsqlValue::Integer(user_id), LibsqlValue::Integer(org_id)],
        )
        .await?;
    if deleted == 0 {
        return Err(AppError::NotFound);
    }
    let mut ev = admin_user_audit(
        &audit_ctx,
        &admin,
        "admin.user.membership_revoked",
        user_id,
        json!({ "org_id": org_id }),
    );
    ev.org_id = Some(org_id);
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }
    Ok(Json(json!({ "revoked": true, "org_id": org_id })))
}
