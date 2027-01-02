use axum::Json;
use axum::extract::{Path, Query, State};
use libsql::Value as LibsqlValue;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::admin_auth::PlatformAdminContext;
use crate::audit::{
    ActorType, AuditCategory, AuditContext, AuditEvent, AuditSource, audit_persist_failure_count,
    persist_audit_event, record_audit_persist_failure,
};
use crate::error::AppError;
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct AuditQuery {
    pub action: Option<String>,
    pub org_id: Option<i64>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

pub async fn get_dashboard(
    State(state): State<AppState>,
    _admin: PlatformAdminContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;

    // MRR & ARR grouped strictly by currency (never combining INR + AED without FX policy)
    let mut rev_rows = conn
        .query(
            "SELECT v.currency,
                    COALESCE(SUM(
                        CASE
                            WHEN s.status = 'active' THEN
                                CASE v.billing_interval
                                    WHEN 'annual' THEN ((COALESCE(s.custom_price_minor, v.price_minor) - ((COALESCE(s.custom_price_minor, v.price_minor) * s.discount_bps) / 10000)) / 12)
                                    ELSE (COALESCE(s.custom_price_minor, v.price_minor) - ((COALESCE(s.custom_price_minor, v.price_minor) * s.discount_bps) / 10000))
                                END
                            ELSE 0
                        END
                    ), 0) AS mrr_minor
             FROM organization_subscriptions s
             JOIN subscription_plan_versions v ON v.id = s.plan_version_id
             WHERE s.status = 'active'
             GROUP BY v.currency",
            (),
        )
        .await?;
    let mut revenue_by_currency = Vec::new();
    while let Some(r) = rev_rows.next().await? {
        let cur: String = r.get(0)?;
        let mrr: i64 = r.get(1)?;
        revenue_by_currency.push(json!({
            "currency": cur,
            "mrr_minor": mrr,
            "arr_minor": mrr * 12,
        }));
    }

    let mut org_counts_rows = conn
        .query(
            "SELECT
                (SELECT COUNT(*) FROM orgs),
                (SELECT COUNT(*) FROM orgs WHERE status = 'suspended'),
                (SELECT COUNT(DISTINCT org_id) FROM organization_subscriptions WHERE status = 'active'),
                (SELECT COUNT(DISTINCT org_id) FROM organization_subscriptions WHERE status = 'trialing'),
                (SELECT COUNT(DISTINCT org_id) FROM organization_subscriptions WHERE status IN ('complimentary', 'lifetime')),
                (SELECT COUNT(*) FROM users WHERE status = 'active'),
                (SELECT COUNT(*) FROM auth_sessions WHERE revoked_at IS NULL AND expires_at > datetime('now')),
                (SELECT COUNT(*) FROM orgs WHERE created_at >= datetime('now', '-30 days')),
                (SELECT COUNT(*) FROM organization_subscriptions WHERE status IN ('cancelled', 'expired') AND updated_at >= datetime('now', '-30 days'))",
            (),
        )
        .await?;
    let counts = if let Some(r) = org_counts_rows.next().await? {
        json!({
            "total_organizations": r.get::<i64>(0)?,
            "suspended_organizations": r.get::<i64>(1)?,
            "paying_organizations": r.get::<i64>(2)?,
            "trial_organizations": r.get::<i64>(3)?,
            "complimentary_organizations": r.get::<i64>(4)?,
            "active_users": r.get::<i64>(5)?,
            "active_sessions": r.get::<i64>(6)?,
            "new_orgs_30d": r.get::<i64>(7)?,
            "churned_subs_30d": r.get::<i64>(8)?,
        })
    } else {
        json!({})
    };

    let mut out_rows = conn
        .query(
            "SELECT currency, COUNT(*), COALESCE(SUM(total_minor - amount_paid_minor), 0)
             FROM subscription_invoices
             WHERE status IN ('issued', 'partially_paid', 'overdue') AND total_minor > amount_paid_minor
             GROUP BY currency",
            (),
        )
        .await?;
    let mut outstanding_by_currency = Vec::new();
    while let Some(r) = out_rows.next().await? {
        outstanding_by_currency.push(json!({
            "currency": r.get::<String>(0)?,
            "invoice_count": r.get::<i64>(1)?,
            "outstanding_minor": r.get::<i64>(2)?,
        }));
    }

    let mut ren_rows = conn
        .query(
            "SELECT s.id, o.id, o.name, p.code, v.currency, COALESCE(s.custom_price_minor, v.price_minor), s.current_period_end
             FROM organization_subscriptions s
             JOIN orgs o ON o.id = s.org_id
             JOIN subscription_plan_versions v ON v.id = s.plan_version_id
             JOIN subscription_plans p ON p.id = v.plan_id
             WHERE s.status IN ('active', 'trialing')
               AND s.current_period_end IS NOT NULL
               AND s.current_period_end <= datetime('now', '+14 days')
             ORDER BY s.current_period_end ASC
             LIMIT 10",
            (),
        )
        .await?;
    let mut upcoming_renewals = Vec::new();
    while let Some(r) = ren_rows.next().await? {
        upcoming_renewals.push(json!({
            "subscription_id": r.get::<i64>(0)?,
            "org_id": r.get::<i64>(1)?,
            "org_name": r.get::<String>(2)?,
            "plan_code": r.get::<String>(3)?,
            "currency": r.get::<String>(4)?,
            "amount_minor": r.get::<i64>(5)?,
            "current_period_end": r.get::<String>(6)?,
        }));
    }

    let mut act_rows = conn
        .query(
            "SELECT id, event_type, entity_type, entity_id, org_id, created_by_user_id, created_at
             FROM events
             WHERE actor_type = 'platform_admin'
             ORDER BY id DESC
             LIMIT 12",
            (),
        )
        .await?;
    let mut recent_activity = Vec::new();
    while let Some(r) = act_rows.next().await? {
        recent_activity.push(json!({
            "id": r.get::<i64>(0)?,
            "action": r.get::<String>(1)?,
            "entity_type": r.get::<Option<String>>(2)?,
            "entity_id": r.get::<Option<i64>>(3)?,
            "org_id": r.get::<Option<i64>>(4)?,
            "actor_id": r.get::<Option<i64>>(5)?,
            "created_at": r.get::<String>(6)?,
        }));
    }

    let mut alerts = Vec::new();
    if !outstanding_by_currency.is_empty() {
        alerts.push(json!({
            "severity": "warning",
            "title": "Outstanding subscription invoices",
            "detail": "One or more organizations have unpaid subscription invoices.",
            "link": "/billing",
        }));
    }
    if !upcoming_renewals.is_empty() {
        alerts.push(json!({
            "severity": "info",
            "title": "Upcoming renewals within 14 days",
            "detail": format!("{} subscription(s) renewing or ending trial soon.", upcoming_renewals.len()),
            "link": "/organizations",
        }));
    }
    if audit_persist_failure_count() > 0 {
        alerts.push(json!({
            "severity": "critical",
            "title": "Audit persistence failures detected",
            "detail": format!("{} audit write error(s) since last restart.", audit_persist_failure_count()),
            "link": "/health",
        }));
    }

    Ok(Json(json!({
        "revenue_by_currency": revenue_by_currency,
        "counts": counts,
        "outstanding_by_currency": outstanding_by_currency,
        "upcoming_renewals": upcoming_renewals,
        "recent_activity": recent_activity,
        "alerts": alerts,
    })))
}

pub async fn get_platform_health(
    State(state): State<AppState>,
    _admin: PlatformAdminContext,
) -> Result<Json<Value>, AppError> {
    let start = std::time::Instant::now();
    let conn = state.conn()?;
    let mut ping = conn.query("SELECT 1", ()).await?;
    let db_ok = ping.next().await?.is_some();
    let db_latency_ms = start.elapsed().as_millis() as i64;

    let mut stats_rows = conn
        .query(
            "SELECT
                (SELECT COUNT(*) FROM orgs),
                (SELECT COUNT(*) FROM users),
                (SELECT COUNT(*) FROM documents),
                (SELECT COALESCE(SUM(size_bytes), 0) FROM attachments)",
            (),
        )
        .await?;
    let db_stats = if let Some(r) = stats_rows.next().await? {
        json!({
            "orgs": r.get::<i64>(0)?,
            "users": r.get::<i64>(1)?,
            "documents": r.get::<i64>(2)?,
            "storage_bytes": r.get::<i64>(3)?,
        })
    } else {
        json!({})
    };

    let mut backup_rows = conn
        .query(
            "SELECT id, status, created_at FROM backup_runs ORDER BY id DESC LIMIT 5",
            (),
        )
        .await?;
    let mut backups = Vec::new();
    while let Some(r) = backup_rows.next().await? {
        backups.push(json!({
            "id": r.get::<i64>(0)?,
            "status": r.get::<String>(1)?,
            "created_at": r.get::<String>(2)?,
        }));
    }

    let mut lease_rows = conn
        .query(
            "SELECT lease_key, holder_id, expires_at FROM worker_leases ORDER BY lease_key ASC LIMIT 10",
            (),
        )
        .await?;
    let mut worker_leases = Vec::new();
    while let Some(r) = lease_rows.next().await? {
        worker_leases.push(json!({
            "lease_key": r.get::<String>(0)?,
            "holder_id": r.get::<String>(1)?,
            "expires_at": r.get::<String>(2)?,
        }));
    }

    let mut email_fail_rows = conn
        .query(
            "SELECT COUNT(*) FROM notification_drafts WHERE status = 'failed'",
            (),
        )
        .await?;
    let failed_emails: i64 = email_fail_rows
        .next()
        .await?
        .map(|r| r.get::<i64>(0).unwrap_or(0))
        .unwrap_or(0);

    Ok(Json(json!({
        "api": {
            "status": if db_ok { "healthy" } else { "degraded" },
            "db_latency_ms": db_latency_ms,
            "audit_persist_failures": audit_persist_failure_count(),
        },
        "database": db_stats,
        "backups": backups,
        "worker_leases": worker_leases,
        "failed_emails": failed_emails,
    })))
}

pub async fn list_admin_audit_events(
    State(state): State<AppState>,
    _admin: PlatformAdminContext,
    Query(query): Query<AuditQuery>,
) -> Result<Json<Value>, AppError> {
    let limit = query.limit.unwrap_or(40).clamp(1, 100);
    let offset = query.offset.unwrap_or(0).max(0);
    let conn = state.conn()?;

    let mut where_parts = vec!["1=1".to_string()];
    let mut params: Vec<LibsqlValue> = Vec::new();
    if let Some(ref act) = query.action.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let idx = params.len() + 1;
        where_parts.push(format!("event_type LIKE ?{idx}"));
        params.push(LibsqlValue::Text(format!("%{act}%")));
    }
    if let Some(oid) = query.org_id {
        let idx = params.len() + 1;
        where_parts.push(format!("org_id = ?{idx}"));
        params.push(LibsqlValue::Integer(oid));
    }
    let where_sql = where_parts.join(" AND ");

    let mut cnt_rows = conn
        .query(
            &format!("SELECT COUNT(*) FROM events WHERE {where_sql}"),
            params.clone(),
        )
        .await?;
    let total: i64 = cnt_rows
        .next()
        .await?
        .map(|r| r.get::<i64>(0).unwrap_or(0))
        .unwrap_or(0);

    let l_idx = params.len() + 1;
    let o_idx = params.len() + 2;
    params.push(LibsqlValue::Integer(limit));
    params.push(LibsqlValue::Integer(offset));

    let sql = format!(
        "SELECT id, event_type, category, outcome, actor_type, created_by_user_id, source, org_id, entity_type, entity_id, ip_address, request_id, payload_json, created_at
         FROM events
         WHERE {where_sql}
         ORDER BY id DESC
         LIMIT ?{l_idx} OFFSET ?{o_idx}"
    );
    let mut rows = conn.query(&sql, params).await?;
    let mut data = Vec::new();
    while let Some(r) = rows.next().await? {
        data.push(json!({
            "id": r.get::<i64>(0)?,
            "action": r.get::<String>(1)?,
            "category": r.get::<Option<String>>(2)?,
            "outcome": r.get::<Option<String>>(3)?,
            "actor_type": r.get::<Option<String>>(4)?,
            "actor_id": r.get::<Option<i64>>(5)?,
            "source": r.get::<Option<String>>(6)?,
            "org_id": r.get::<Option<i64>>(7)?,
            "entity_type": r.get::<Option<String>>(8)?,
            "entity_id": r.get::<Option<i64>>(9)?,
            "ip_address": r.get::<Option<String>>(10)?,
            "request_id": r.get::<Option<String>>(11)?,
            "metadata_json": r.get::<Option<String>>(12)?,
            "created_at": r.get::<String>(13)?,
        }));
    }

    Ok(Json(json!({ "data": data, "total": total, "limit": limit, "offset": offset })))
}

pub async fn list_admin_security(
    State(state): State<AppState>,
    admin: PlatformAdminContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let mut rows = conn
        .query(
            "SELECT s.id, s.mfa_verified, s.ip_address, s.user_agent, s.created_at, s.expires_at, s.revoked_at
             FROM platform_admin_sessions s
             WHERE s.admin_id = ?1
             ORDER BY s.id DESC LIMIT 25",
            [LibsqlValue::Integer(admin.admin_id)],
        )
        .await?;
    let mut sessions = Vec::new();
    while let Some(r) = rows.next().await? {
        let sid: i64 = r.get(0)?;
        sessions.push(json!({
            "id": sid,
            "is_current": sid == admin.session_id,
            "mfa_verified": r.get::<i64>(1)? == 1,
            "ip_address": r.get::<Option<String>>(2)?,
            "user_agent": r.get::<Option<String>>(3)?,
            "created_at": r.get::<String>(4)?,
            "expires_at": r.get::<String>(5)?,
            "revoked_at": r.get::<Option<String>>(6)?,
        }));
    }
    Ok(Json(json!({ "sessions": sessions })))
}

pub async fn revoke_admin_session(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Path(session_id): Path<i64>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let revoked = conn
        .execute(
            "UPDATE platform_admin_sessions SET revoked_at = datetime('now')
             WHERE id = ?1 AND admin_id = ?2 AND revoked_at IS NULL",
            [LibsqlValue::Integer(session_id), LibsqlValue::Integer(admin.admin_id)],
        )
        .await?;

    let mut ev = AuditEvent::from_context(
        &audit_ctx.with_user(admin.user_id, None),
        "admin.security.session_revoked",
        AuditCategory::Auth,
        "platform_admin_session",
        Some(session_id),
    );
    ev.actor_type = ActorType::PlatformAdmin;
    ev.source = AuditSource::Admin;
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({ "revoked": revoked > 0 })))
}
