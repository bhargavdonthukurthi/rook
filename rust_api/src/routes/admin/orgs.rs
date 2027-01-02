use axum::Json;
use axum::extract::{Path, Query, State};
use chrono::{Duration, Utc};
use libsql::Value as LibsqlValue;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::admin_auth::PlatformAdminContext;
use crate::audit::{
    ActorType, AuditCategory, AuditContext, AuditEvent, AuditSource, persist_audit_event,
    record_audit_persist_failure,
};
use crate::entitlements::resolve_org_entitlements;
use crate::error::AppError;
use crate::modules::{CANONICAL_MODULE_IDS, normalize_module_id, preset_modules};
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct ListOrgsQuery {
    pub q: Option<String>,
    pub status: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct CreateOrgAdminRequest {
    pub name: String,
    pub slug: Option<String>,
    pub business_type: Option<String>,
    pub plan_code: Option<String>,
    pub owner_email: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ReasonRequest {
    pub reason: String,
}

#[derive(Debug, Deserialize)]
pub struct ExtendTrialRequest {
    pub days: i64,
    pub reason: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct GrantAccessRequest {
    pub mode: String, // "complimentary" | "lifetime"
    pub plan_code: Option<String>,
    pub reason: String,
}

#[derive(Debug, Deserialize)]
pub struct CreateOverrideRequest {
    pub entitlement_key: String,
    pub value: Value,
    pub effective_to: Option<String>,
    pub reason: String,
}

fn admin_org_audit(
    ctx: &AuditContext,
    admin: &PlatformAdminContext,
    action: &str,
    org_id: i64,
    metadata: Value,
) -> AuditEvent {
    let mut ev = AuditEvent::from_context(
        &ctx.clone().with_user(admin.user_id, None),
        action,
        AuditCategory::Organization,
        "org",
        Some(org_id),
    )
    .with_metadata(metadata);
    ev.actor_type = ActorType::PlatformAdmin;
    ev.source = AuditSource::Admin;
    ev.org_id = Some(org_id);
    ev
}

pub async fn list_organizations(
    State(state): State<AppState>,
    _admin: PlatformAdminContext,
    Query(query): Query<ListOrgsQuery>,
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
            "(LOWER(o.name) LIKE ?{idx} OR LOWER(o.slug) LIKE ?{idx})"
        ));
        params.push(LibsqlValue::Text(s.clone()));
    }
    if let Some(ref st) = status_filter {
        let idx = params.len() + 1;
        where_parts.push(format!("o.status = ?{idx}"));
        params.push(LibsqlValue::Text(st.clone()));
    }
    let where_sql = where_parts.join(" AND ");

    let count_sql = format!("SELECT COUNT(*) FROM orgs o WHERE {where_sql}");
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
        "SELECT o.id, o.slug, o.name, o.business_type, o.plan_id, o.status,
                o.suspended_at, o.suspended_reason, o.created_at,
                (SELECT COUNT(*) FROM org_members m WHERE m.org_id = o.id) AS member_count,
                (SELECT s.status FROM organization_subscriptions s WHERE s.org_id = o.id ORDER BY s.id DESC LIMIT 1) AS sub_status
         FROM orgs o
         WHERE {where_sql}
         ORDER BY o.id DESC
         LIMIT ?{limit_idx} OFFSET ?{offset_idx}"
    );
    let mut rows = conn.query(&list_sql, params).await?;
    let mut data = Vec::new();
    while let Some(r) = rows.next().await? {
        data.push(json!({
            "id": r.get::<i64>(0)?,
            "slug": r.get::<String>(1)?,
            "name": r.get::<String>(2)?,
            "business_type": r.get::<Option<String>>(3)?,
            "plan_id": r.get::<Option<String>>(4)?,
            "status": r.get::<String>(5)?,
            "suspended_at": r.get::<Option<String>>(6)?,
            "suspended_reason": r.get::<Option<String>>(7)?,
            "created_at": r.get::<String>(8)?,
            "member_count": r.get::<i64>(9)?,
            "subscription_status": r.get::<Option<String>>(10)?,
        }));
    }

    Ok(Json(json!({
        "data": data,
        "total": total,
        "limit": limit,
        "offset": offset,
    })))
}

pub async fn create_organization(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Json(payload): Json<CreateOrgAdminRequest>,
) -> Result<Json<Value>, AppError> {
    admin.require_tenant_write()?;
    let name = payload.name.trim();
    if name.is_empty() {
        return Err(AppError::BadRequest("Organization name is required".to_string()));
    }
    let slug = payload
        .slug
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_else(|| {
            let base: String = name
                .to_ascii_lowercase()
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
                .collect();
            format!(
                "{}-{}",
                base.trim_matches('-'),
                &uuid::Uuid::new_v4().to_string()[..6]
            )
        });
    let business_type = payload
        .business_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("custom");
    let plan_code = payload
        .plan_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("trial");

    let conn = state.conn()?;
    let mut plan_rows = conn
        .query(
            "SELECT v.id, v.trial_days FROM subscription_plan_versions v
             JOIN subscription_plans p ON p.id = v.plan_id
             WHERE p.code = ?1 AND v.is_published = 1
             ORDER BY v.version_number DESC LIMIT 1",
            [LibsqlValue::Text(plan_code.to_string())],
        )
        .await?;
    let (plan_version_id, trial_days) = plan_rows
        .next()
        .await?
        .map(|r| (Some(r.get::<i64>(0).unwrap_or(0)), r.get::<i64>(1).unwrap_or(14)))
        .unwrap_or((None, 14));

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    tx.execute(
        "INSERT INTO orgs (slug, name, business_type, plan_id, status) VALUES (?1, ?2, ?3, ?4, 'active')",
        [
            LibsqlValue::Text(slug.clone()),
            LibsqlValue::Text(name.to_string()),
            LibsqlValue::Text(business_type.to_string()),
            LibsqlValue::Text(plan_code.to_string()),
        ],
    )
    .await?;
    let org_id = tx.last_insert_rowid();

    for m in preset_modules(business_type) {
        tx.execute(
            "INSERT OR IGNORE INTO org_modules (org_id, module_id, enabled) VALUES (?1, ?2, 1)",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text((*m).to_string()),
            ],
        )
        .await?;
    }

    if let Some(pv_id) = plan_version_id {
        let sub_status = if plan_code == "trial" {
            "trialing"
        } else if plan_code == "complimentary" {
            "complimentary"
        } else {
            "active"
        };
        let trial_end = if plan_code == "trial" {
            Some((Utc::now() + Duration::days(trial_days.max(1))).to_rfc3339())
        } else {
            None
        };
        let period_end = (Utc::now() + Duration::days(30)).to_rfc3339();
        tx.execute(
            "INSERT INTO organization_subscriptions (org_id, plan_version_id, status, billing_mode, current_period_end, trial_ends_at, created_by_admin_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(pv_id),
                LibsqlValue::Text(sub_status.to_string()),
                LibsqlValue::Text(if plan_code == "complimentary" { "complimentary" } else { "manual" }.to_string()),
                LibsqlValue::Text(period_end),
                trial_end.map(LibsqlValue::Text).unwrap_or(LibsqlValue::Null),
                LibsqlValue::Integer(admin.admin_id),
            ],
        )
        .await?;
    }

    if let Some(owner_email) = payload.owner_email.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let mut u_rows = tx
            .query(
                "SELECT id FROM users WHERE LOWER(email) = LOWER(?1) LIMIT 1",
                [LibsqlValue::Text(owner_email.to_string())],
            )
            .await?;
        if let Some(ur) = u_rows.next().await? {
            let uid: i64 = ur.get(0)?;
            tx.execute(
                "INSERT OR IGNORE INTO org_members (org_id, user_id, role) VALUES (?1, ?2, 'owner')",
                [LibsqlValue::Integer(org_id), LibsqlValue::Integer(uid)],
            )
            .await?;
        }
    }

    tx.commit().await?;

    let ev = admin_org_audit(
        &audit_ctx,
        &admin,
        "admin.org.created",
        org_id,
        json!({ "name": name, "slug": slug, "plan_code": plan_code }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({
        "id": org_id,
        "slug": slug,
        "name": name,
        "plan_code": plan_code,
    })))
}

pub async fn get_organization_detail(
    State(state): State<AppState>,
    _admin: PlatformAdminContext,
    Path(org_id): Path<i64>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let mut rows = conn
        .query(
            "SELECT id, slug, name, business_type, plan_id, status, currency,
                    suspended_at, suspended_reason, created_at
             FROM orgs WHERE id = ?1 LIMIT 1",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let r = rows.next().await?.ok_or(AppError::NotFound)?;
    let org = json!({
        "id": r.get::<i64>(0)?,
        "slug": r.get::<String>(1)?,
        "name": r.get::<String>(2)?,
        "business_type": r.get::<Option<String>>(3)?,
        "plan_id": r.get::<Option<String>>(4)?,
        "status": r.get::<String>(5)?,
        "currency": r.get::<Option<String>>(6)?,
        "suspended_at": r.get::<Option<String>>(7)?,
        "suspended_reason": r.get::<Option<String>>(8)?,
        "created_at": r.get::<String>(9)?,
    });

    let entitlements = resolve_org_entitlements(&conn, org_id).await?;

    let mut member_rows = conn
        .query(
            "SELECT u.id, u.email, u.display_name, m.role, u.status
             FROM org_members m
             JOIN users u ON u.id = m.user_id
             WHERE m.org_id = ?1
             ORDER BY u.id ASC",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let mut members = Vec::new();
    while let Some(mr) = member_rows.next().await? {
        members.push(json!({
            "user_id": mr.get::<i64>(0)?,
            "email": mr.get::<Option<String>>(1)?,
            "display_name": mr.get::<Option<String>>(2)?,
            "role": mr.get::<String>(3)?,
            "user_status": mr.get::<String>(4)?,
        }));
    }

    let mut ov_rows = conn
        .query(
            "SELECT id, entitlement_key, value_json, effective_from, effective_to, reason, created_at
             FROM entitlement_overrides
             WHERE org_id = ?1 AND revoked_at IS NULL
             ORDER BY id DESC",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let mut overrides = Vec::new();
    while let Some(ov) = ov_rows.next().await? {
        overrides.push(json!({
            "id": ov.get::<i64>(0)?,
            "entitlement_key": ov.get::<String>(1)?,
            "value_json": ov.get::<String>(2)?,
            "effective_from": ov.get::<String>(3)?,
            "effective_to": ov.get::<Option<String>>(4)?,
            "reason": ov.get::<String>(5)?,
            "created_at": ov.get::<String>(6)?,
        }));
    }

    let mut audit_rows = conn
        .query(
            "SELECT id, event_type, actor_type, created_by_user_id, payload_json, created_at
             FROM events
             WHERE org_id = ?1 OR (entity_type = 'org' AND entity_id = ?1)
             ORDER BY id DESC LIMIT 25",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let mut history = Vec::new();
    while let Some(ar) = audit_rows.next().await? {
        history.push(json!({
            "id": ar.get::<i64>(0)?,
            "action": ar.get::<String>(1)?,
            "actor_type": ar.get::<Option<String>>(2)?,
            "actor_id": ar.get::<Option<i64>>(3)?,
            "metadata_json": ar.get::<Option<String>>(4)?,
            "created_at": ar.get::<String>(5)?,
        }));
    }

    Ok(Json(json!({
        "organization": org,
        "entitlements": entitlements,
        "members": members,
        "overrides": overrides,
        "history": history,
    })))
}

pub async fn suspend_organization(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Path(org_id): Path<i64>,
    Json(payload): Json<ReasonRequest>,
) -> Result<Json<Value>, AppError> {
    admin.require_tenant_write()?;
    let reason = payload.reason.trim();
    if reason.len() < 3 {
        return Err(AppError::BadRequest(
            "A suspension reason of at least 3 characters is required.".to_string(),
        ));
    }

    let conn = state.conn()?;
    let updated = conn
        .execute(
            "UPDATE orgs
             SET status = 'suspended',
                 suspended_at = datetime('now'),
                 suspended_reason = ?1,
                 suspended_by_admin_id = ?2,
                 updated_at = datetime('now')
             WHERE id = ?3",
            [
                LibsqlValue::Text(reason.to_string()),
                LibsqlValue::Integer(admin.admin_id),
                LibsqlValue::Integer(org_id),
            ],
        )
        .await?;
    if updated == 0 {
        return Err(AppError::NotFound);
    }

    let ev = admin_org_audit(
        &audit_ctx,
        &admin,
        "admin.org.suspended",
        org_id,
        json!({ "reason": reason }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({ "org_id": org_id, "status": "suspended" })))
}

pub async fn restore_organization(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Path(org_id): Path<i64>,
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
            "UPDATE orgs
             SET status = 'active',
                 suspended_at = NULL,
                 suspended_reason = NULL,
                 suspended_by_admin_id = NULL,
                 updated_at = datetime('now')
             WHERE id = ?1",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    if updated == 0 {
        return Err(AppError::NotFound);
    }

    let ev = admin_org_audit(
        &audit_ctx,
        &admin,
        "admin.org.restored",
        org_id,
        json!({ "reason": reason }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({ "org_id": org_id, "status": "active" })))
}

pub async fn extend_trial(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Path(org_id): Path<i64>,
    Json(payload): Json<ExtendTrialRequest>,
) -> Result<Json<Value>, AppError> {
    admin.require_billing_write()?;
    if payload.days <= 0 || payload.days > 365 {
        return Err(AppError::BadRequest(
            "Trial extension days must be between 1 and 365.".to_string(),
        ));
    }

    let conn = state.conn()?;
    let new_end = (Utc::now() + Duration::days(payload.days)).to_rfc3339();
    let updated = conn
        .execute(
            "UPDATE organization_subscriptions
             SET status = 'trialing',
                 trial_ends_at = ?1,
                 current_period_end = ?1,
                 updated_at = datetime('now')
             WHERE id = (SELECT id FROM organization_subscriptions WHERE org_id = ?2 ORDER BY id DESC LIMIT 1)",
            [LibsqlValue::Text(new_end.clone()), LibsqlValue::Integer(org_id)],
        )
        .await?;
    if updated == 0 {
        return Err(AppError::BadRequest(
            "No subscription record found for this organization.".to_string(),
        ));
    }

    let ev = admin_org_audit(
        &audit_ctx,
        &admin,
        "admin.org.trial_extended",
        org_id,
        json!({ "days": payload.days, "new_trial_ends_at": new_end, "reason": payload.reason }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({ "org_id": org_id, "trial_ends_at": new_end })))
}

pub async fn grant_access(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Path(org_id): Path<i64>,
    Json(payload): Json<GrantAccessRequest>,
) -> Result<Json<Value>, AppError> {
    admin.require_billing_write()?;
    let mode = payload.mode.trim().to_ascii_lowercase();
    if mode != "complimentary" && mode != "lifetime" {
        return Err(AppError::BadRequest(
            "mode must be 'complimentary' or 'lifetime'".to_string(),
        ));
    }
    let reason = payload.reason.trim();
    if reason.len() < 3 {
        return Err(AppError::BadRequest("Reason is required.".to_string()));
    }
    let plan_code = payload
        .plan_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("enterprise");

    let conn = state.conn()?;
    let mut pv_rows = conn
        .query(
            "SELECT v.id FROM subscription_plan_versions v
             JOIN subscription_plans p ON p.id = v.plan_id
             WHERE p.code = ?1 AND v.is_published = 1
             ORDER BY v.version_number DESC LIMIT 1",
            [LibsqlValue::Text(plan_code.to_string())],
        )
        .await?;
    let pv_id: i64 = pv_rows
        .next()
        .await?
        .ok_or_else(|| AppError::BadRequest(format!("Unknown plan '{plan_code}'")))?
        .get(0)?;

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    tx.execute(
        "UPDATE organization_subscriptions SET status = 'cancelled', cancelled_at = datetime('now'), updated_at = datetime('now')
         WHERE org_id = ?1 AND status IN ('trialing', 'active', 'past_due', 'grace_period', 'complimentary')",
        [LibsqlValue::Integer(org_id)],
    )
    .await?;
    tx.execute(
        "INSERT INTO organization_subscriptions (org_id, plan_version_id, status, billing_mode, custom_price_minor, notes, created_by_admin_id)
         VALUES (?1, ?2, ?3, ?3, 0, ?4, ?5)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(pv_id),
            LibsqlValue::Text(mode.clone()),
            LibsqlValue::Text(reason.to_string()),
            LibsqlValue::Integer(admin.admin_id),
        ],
    )
    .await?;
    tx.execute(
        "UPDATE orgs SET plan_id = ?1, updated_at = datetime('now') WHERE id = ?2",
        [LibsqlValue::Text(plan_code.to_string()), LibsqlValue::Integer(org_id)],
    )
    .await?;
    tx.commit().await?;

    let ev = admin_org_audit(
        &audit_ctx,
        &admin,
        "admin.org.access_granted",
        org_id,
        json!({ "mode": mode, "plan_code": plan_code, "reason": reason }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({ "org_id": org_id, "status": mode, "plan_code": plan_code })))
}

pub async fn create_entitlement_override(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Path(org_id): Path<i64>,
    Json(payload): Json<CreateOverrideRequest>,
) -> Result<Json<Value>, AppError> {
    admin.require_tenant_write()?;
    let key = payload.entitlement_key.trim();
    let reason = payload.reason.trim();
    if key.is_empty() || reason.len() < 3 {
        return Err(AppError::BadRequest(
            "Entitlement key and reason are required.".to_string(),
        ));
    }
    let val_json = serde_json::to_string(&payload.value)
        .map_err(|_| AppError::BadRequest("Invalid entitlement value".to_string()))?;

    let conn = state.conn()?;
    conn.execute(
        "INSERT INTO entitlement_overrides (org_id, entitlement_key, value_json, effective_to, reason, created_by_admin_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(key.to_string()),
            LibsqlValue::Text(val_json.clone()),
            payload
                .effective_to
                .clone()
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(reason.to_string()),
            LibsqlValue::Integer(admin.admin_id),
        ],
    )
    .await?;
    let id = conn.last_insert_rowid();

    let ev = admin_org_audit(
        &audit_ctx,
        &admin,
        "admin.org.override_created",
        org_id,
        json!({ "override_id": id, "key": key, "value": payload.value, "reason": reason }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({ "id": id, "entitlement_key": key })))
}

pub async fn revoke_entitlement_override(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Path((org_id, override_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    admin.require_tenant_write()?;
    let conn = state.conn()?;
    let updated = conn
        .execute(
            "UPDATE entitlement_overrides SET revoked_at = datetime('now') WHERE id = ?1 AND org_id = ?2 AND revoked_at IS NULL",
            [LibsqlValue::Integer(override_id), LibsqlValue::Integer(org_id)],
        )
        .await?;
    if updated == 0 {
        return Err(AppError::NotFound);
    }
    let ev = admin_org_audit(
        &audit_ctx,
        &admin,
        "admin.org.override_revoked",
        org_id,
        json!({ "override_id": override_id }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }
    Ok(Json(json!({ "revoked": true })))
}

#[derive(Debug, Deserialize)]
pub struct ToggleModuleRequest {
    pub enabled: bool,
}

pub async fn toggle_org_module(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Path((org_id, module_id)): Path<(i64, String)>,
    Json(payload): Json<ToggleModuleRequest>,
) -> Result<Json<Value>, AppError> {
    admin.require_tenant_write()?;
    let norm = normalize_module_id(&module_id);
    if !CANONICAL_MODULE_IDS.contains(&norm) {
        return Err(AppError::BadRequest(format!("Unknown module '{module_id}'")));
    }
    let conn = state.conn()?;
    conn.execute(
        "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (?1, ?2, ?3)
         ON CONFLICT(org_id, module_id) DO UPDATE SET enabled = excluded.enabled",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(norm.to_string()),
            LibsqlValue::Integer(if payload.enabled { 1 } else { 0 }),
        ],
    )
    .await?;
    let ev = admin_org_audit(
        &audit_ctx,
        &admin,
        "admin.org.module_toggled",
        org_id,
        json!({ "module_id": norm, "enabled": payload.enabled }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }
    Ok(Json(json!({ "org_id": org_id, "module_id": norm, "enabled": payload.enabled })))
}
