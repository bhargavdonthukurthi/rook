use std::collections::BTreeMap;

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use chrono::{Duration, Utc};
use libsql::{Connection, Value as LibsqlValue};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::admin_auth::PlatformAdminContext;
use crate::audit::{
    ActorType, AuditCategory, AuditContext, AuditEvent, AuditSource, persist_audit_event,
    record_audit_persist_failure,
};
use crate::auth::OrgContext;
use crate::billing_gateway::{GatewayProvider, gateway_for_provider};
use crate::error::AppError;
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct CreatePlanRequest {
    pub code: String,
    pub name: String,
    pub description: Option<String>,
    pub currency: String,
    pub billing_interval: String,
    pub price_minor: i64,
    pub trial_days: Option<i64>,
    pub grace_days: Option<i64>,
    pub entitlements: Option<BTreeMap<String, Value>>,
}

#[derive(Debug, Deserialize)]
pub struct PublishPlanVersionRequest {
    pub currency: String,
    pub billing_interval: String,
    pub price_minor: i64,
    pub trial_days: Option<i64>,
    pub grace_days: Option<i64>,
    pub entitlements: Option<BTreeMap<String, Value>>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateOrgSubscriptionRequest {
    pub plan_version_id: i64,
    pub status: String,
    pub billing_mode: Option<String>,
    pub discount_bps: Option<i64>,
    pub custom_price_minor: Option<i64>,
    pub period_days: Option<i64>,
    pub cancel_at_period_end: Option<bool>,
    pub scheduled_plan_version_id: Option<i64>,
    pub scheduled_effective_at: Option<String>,
    pub reason: String,
}

#[derive(Debug, Deserialize)]
pub struct ListBillingQuery {
    pub org_id: Option<i64>,
    pub status: Option<String>,
    pub currency: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct CreateInvoiceRequest {
    pub org_id: i64,
    pub subscription_id: Option<i64>,
    pub currency: String,
    pub subtotal_minor: i64,
    pub discount_minor: Option<i64>,
    pub tax_minor: Option<i64>,
    pub due_days: Option<i64>,
    pub period_start: Option<String>,
    pub period_end: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PaymentAllocationInput {
    pub invoice_id: i64,
    pub amount_minor: i64,
}

#[derive(Debug, Deserialize)]
pub struct RecordPaymentRequest {
    pub org_id: i64,
    pub currency: String,
    pub amount_minor: i64,
    pub payment_method: String,
    pub external_reference: Option<String>,
    pub idempotency_key: String,
    pub notes: Option<String>,
    #[serde(default)]
    pub allocations: Vec<PaymentAllocationInput>,
}

#[derive(Debug, Deserialize)]
pub struct AllocatePaymentRequest {
    pub invoice_id: i64,
    pub amount_minor: i64,
}

#[derive(Debug, Deserialize)]
pub struct RefundPaymentRequest {
    pub amount_minor: i64,
    pub reason: String,
    pub external_reference: Option<String>,
}

fn billing_audit(
    ctx: &AuditContext,
    admin: &PlatformAdminContext,
    action: &str,
    entity_type: &str,
    entity_id: Option<i64>,
    org_id: Option<i64>,
    metadata: Value,
) -> AuditEvent {
    let mut ev = AuditEvent::from_context(
        &ctx.clone().with_user(admin.user_id, None),
        action,
        AuditCategory::Financial,
        entity_type,
        entity_id,
    )
    .with_metadata(metadata);
    ev.actor_type = ActorType::PlatformAdmin;
    ev.source = AuditSource::Admin;
    ev.org_id = org_id;
    ev
}

fn validate_currency(raw: &str) -> Result<String, AppError> {
    let c = raw.trim().to_ascii_uppercase();
    if c == "INR" || c == "AED" {
        Ok(c)
    } else {
        Err(AppError::BadRequest(
            "Currency must be 'INR' or 'AED'.".to_string(),
        ))
    }
}

pub async fn list_plans(
    State(state): State<AppState>,
    _admin: PlatformAdminContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let mut p_rows = conn
        .query(
            "SELECT id, code, name, description, is_active, created_at FROM subscription_plans ORDER BY id ASC",
            (),
        )
        .await?;
    let mut plans = Vec::new();
    while let Some(pr) = p_rows.next().await? {
        let plan_id: i64 = pr.get(0)?;
        let mut v_rows = conn
            .query(
                "SELECT id, version_number, currency, billing_interval, price_minor, trial_days, grace_days, is_published, effective_from
                 FROM subscription_plan_versions
                 WHERE plan_id = ?1
                 ORDER BY version_number DESC",
                [LibsqlValue::Integer(plan_id)],
            )
            .await?;
        let mut versions = Vec::new();
        while let Some(vr) = v_rows.next().await? {
            let ver_id: i64 = vr.get(0)?;
            let mut e_rows = conn
                .query(
                    "SELECT entitlement_key, value_json FROM plan_entitlements WHERE plan_version_id = ?1",
                    [LibsqlValue::Integer(ver_id)],
                )
                .await?;
            let mut entitlements = BTreeMap::new();
            while let Some(er) = e_rows.next().await? {
                let k: String = er.get(0)?;
                let v_str: String = er.get(1)?;
                let v: Value = serde_json::from_str(&v_str).unwrap_or(Value::String(v_str));
                entitlements.insert(k, v);
            }
            versions.push(json!({
                "id": ver_id,
                "version_number": vr.get::<i64>(1)?,
                "currency": vr.get::<String>(2)?,
                "billing_interval": vr.get::<String>(3)?,
                "price_minor": vr.get::<i64>(4)?,
                "trial_days": vr.get::<i64>(5)?,
                "grace_days": vr.get::<i64>(6)?,
                "is_published": vr.get::<i64>(7)? == 1,
                "effective_from": vr.get::<String>(8)?,
                "entitlements": entitlements,
            }));
        }
        plans.push(json!({
            "id": plan_id,
            "code": pr.get::<String>(1)?,
            "name": pr.get::<String>(2)?,
            "description": pr.get::<String>(3)?,
            "is_active": pr.get::<i64>(4)? == 1,
            "created_at": pr.get::<String>(5)?,
            "versions": versions,
        }));
    }
    Ok(Json(json!({ "plans": plans })))
}

pub async fn create_plan(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Json(payload): Json<CreatePlanRequest>,
) -> Result<Json<Value>, AppError> {
    admin.require_billing_write()?;
    let code = payload.code.trim().to_ascii_lowercase();
    let name = payload.name.trim();
    if code.is_empty() || name.is_empty() {
        return Err(AppError::BadRequest(
            "Plan code and name are required.".to_string(),
        ));
    }
    let currency = validate_currency(&payload.currency)?;
    if payload.price_minor < 0 {
        return Err(AppError::BadRequest(
            "price_minor must be non-negative.".to_string(),
        ));
    }

    let conn = state.conn()?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    tx.execute(
        "INSERT INTO subscription_plans (code, name, description) VALUES (?1, ?2, ?3)",
        [
            LibsqlValue::Text(code.clone()),
            LibsqlValue::Text(name.to_string()),
            LibsqlValue::Text(payload.description.clone().unwrap_or_default()),
        ],
    )
    .await?;
    let plan_id = tx.last_insert_rowid();

    tx.execute(
        "INSERT INTO subscription_plan_versions (plan_id, version_number, currency, billing_interval, price_minor, trial_days, grace_days)
         VALUES (?1, 1, ?2, ?3, ?4, ?5, ?6)",
        [
            LibsqlValue::Integer(plan_id),
            LibsqlValue::Text(currency.clone()),
            LibsqlValue::Text(payload.billing_interval.trim().to_ascii_lowercase()),
            LibsqlValue::Integer(payload.price_minor),
            LibsqlValue::Integer(payload.trial_days.unwrap_or(0)),
            LibsqlValue::Integer(payload.grace_days.unwrap_or(7)),
        ],
    )
    .await?;
    let version_id = tx.last_insert_rowid();

    if let Some(ents) = payload.entitlements {
        for (k, v) in ents {
            let v_str = serde_json::to_string(&v).unwrap_or_else(|_| "null".to_string());
            tx.execute(
                "INSERT INTO plan_entitlements (plan_version_id, entitlement_key, value_json) VALUES (?1, ?2, ?3)",
                [
                    LibsqlValue::Integer(version_id),
                    LibsqlValue::Text(k),
                    LibsqlValue::Text(v_str),
                ],
            )
            .await?;
        }
    }
    tx.commit().await?;

    let ev = billing_audit(
        &audit_ctx,
        &admin,
        "admin.plan.created",
        "subscription_plan",
        Some(plan_id),
        None,
        json!({ "code": code, "currency": currency, "price_minor": payload.price_minor }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({
        "plan_id": plan_id,
        "version_id": version_id,
        "version_number": 1,
    })))
}

pub async fn publish_plan_version(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Path(plan_id): Path<i64>,
    Json(payload): Json<PublishPlanVersionRequest>,
) -> Result<Json<Value>, AppError> {
    admin.require_billing_write()?;
    let currency = validate_currency(&payload.currency)?;
    if payload.price_minor < 0 {
        return Err(AppError::BadRequest(
            "price_minor must be non-negative.".to_string(),
        ));
    }
    let conn = state.conn()?;
    let mut rows = conn
        .query(
            "SELECT COALESCE(MAX(version_number), 0) FROM subscription_plan_versions WHERE plan_id = ?1",
            [LibsqlValue::Integer(plan_id)],
        )
        .await?;
    let max_ver: i64 = rows
        .next()
        .await?
        .map(|r| r.get::<i64>(0).unwrap_or(0))
        .unwrap_or(0);
    if max_ver == 0 {
        return Err(AppError::NotFound);
    }
    let next_ver = max_ver + 1;

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    tx.execute(
        "INSERT INTO subscription_plan_versions (plan_id, version_number, currency, billing_interval, price_minor, trial_days, grace_days)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        [
            LibsqlValue::Integer(plan_id),
            LibsqlValue::Integer(next_ver),
            LibsqlValue::Text(currency.clone()),
            LibsqlValue::Text(payload.billing_interval.trim().to_ascii_lowercase()),
            LibsqlValue::Integer(payload.price_minor),
            LibsqlValue::Integer(payload.trial_days.unwrap_or(0)),
            LibsqlValue::Integer(payload.grace_days.unwrap_or(7)),
        ],
    )
    .await?;
    let version_id = tx.last_insert_rowid();

    if let Some(ents) = payload.entitlements {
        for (k, v) in ents {
            let v_str = serde_json::to_string(&v).unwrap_or_else(|_| "null".to_string());
            tx.execute(
                "INSERT INTO plan_entitlements (plan_version_id, entitlement_key, value_json) VALUES (?1, ?2, ?3)",
                [
                    LibsqlValue::Integer(version_id),
                    LibsqlValue::Text(k),
                    LibsqlValue::Text(v_str),
                ],
            )
            .await?;
        }
    }
    tx.commit().await?;

    let ev = billing_audit(
        &audit_ctx,
        &admin,
        "admin.plan_version.published",
        "subscription_plan_version",
        Some(version_id),
        None,
        json!({ "plan_id": plan_id, "version_number": next_ver, "price_minor": payload.price_minor }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({
        "plan_id": plan_id,
        "version_id": version_id,
        "version_number": next_ver,
    })))
}

pub async fn update_org_subscription(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Path(org_id): Path<i64>,
    Json(payload): Json<UpdateOrgSubscriptionRequest>,
) -> Result<Json<Value>, AppError> {
    admin.require_billing_write()?;
    let reason = payload.reason.trim();
    if reason.len() < 3 {
        return Err(AppError::BadRequest("Reason is required.".to_string()));
    }
    let status = payload.status.trim().to_ascii_lowercase();
    let conn = state.conn()?;

    let mut pv_rows = conn
        .query(
            "SELECT p.code, v.billing_interval FROM subscription_plan_versions v
             JOIN subscription_plans p ON p.id = v.plan_id
             WHERE v.id = ?1 LIMIT 1",
            [LibsqlValue::Integer(payload.plan_version_id)],
        )
        .await?;
    let pv_row = pv_rows
        .next()
        .await?
        .ok_or_else(|| AppError::BadRequest("Invalid plan_version_id".to_string()))?;
    let plan_code: String = pv_row.get(0)?;
    let interval: String = pv_row.get(1)?;

    let period_days = payload.period_days.unwrap_or_else(|| {
        if interval == "annual" {
            365
        } else {
            30
        }
    });
    let period_end = (Utc::now() + Duration::days(period_days.max(1))).to_rfc3339();
    let billing_mode = payload
        .billing_mode
        .as_deref()
        .unwrap_or(if status == "complimentary" {
            "complimentary"
        } else if status == "lifetime" {
            "lifetime"
        } else {
            "manual"
        });

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;

    let mut prev_rows = tx
        .query(
            "SELECT id, status, plan_version_id FROM organization_subscriptions WHERE org_id = ?1 ORDER BY id DESC LIMIT 1",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let prev_info = prev_rows
        .next()
        .await?
        .map(|r| (r.get::<i64>(0).unwrap_or(0), r.get::<String>(1).unwrap_or_default(), r.get::<i64>(2).unwrap_or(0)));

    if let Some((prev_id, _, _)) = prev_info {
        tx.execute(
            "UPDATE organization_subscriptions SET status = 'cancelled', cancelled_at = datetime('now'), updated_at = datetime('now')
             WHERE id = ?1 AND status IN ('trialing', 'active', 'past_due', 'grace_period', 'complimentary')",
            [LibsqlValue::Integer(prev_id)],
        )
        .await?;
    }

    tx.execute(
        "INSERT INTO organization_subscriptions (
            org_id, plan_version_id, status, billing_mode, discount_bps, custom_price_minor,
            current_period_end, cancel_at_period_end, scheduled_plan_version_id, scheduled_effective_at,
            notes, created_by_admin_id
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(payload.plan_version_id),
            LibsqlValue::Text(status.clone()),
            LibsqlValue::Text(billing_mode.to_string()),
            LibsqlValue::Integer(payload.discount_bps.unwrap_or(0).clamp(0, 10000)),
            payload
                .custom_price_minor
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(period_end),
            LibsqlValue::Integer(if payload.cancel_at_period_end.unwrap_or(false) { 1 } else { 0 }),
            payload
                .scheduled_plan_version_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            payload
                .scheduled_effective_at
                .clone()
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(reason.to_string()),
            LibsqlValue::Integer(admin.admin_id),
        ],
    )
    .await?;
    let sub_id = tx.last_insert_rowid();

    tx.execute(
        "UPDATE orgs SET plan_id = ?1, updated_at = datetime('now') WHERE id = ?2",
        [LibsqlValue::Text(plan_code.clone()), LibsqlValue::Integer(org_id)],
    )
    .await?;

    tx.execute(
        "INSERT INTO subscription_events (org_id, subscription_id, event_type, previous_status, new_status, previous_plan_version_id, new_plan_version_id, reason, actor_admin_id)
         VALUES (?1, ?2, 'admin_subscription_updated', ?3, ?4, ?5, ?6, ?7, ?8)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(sub_id),
            prev_info.as_ref().map(|p| LibsqlValue::Text(p.1.clone())).unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(status.clone()),
            prev_info.as_ref().map(|p| LibsqlValue::Integer(p.2)).unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(payload.plan_version_id),
            LibsqlValue::Text(reason.to_string()),
            LibsqlValue::Integer(admin.admin_id),
        ],
    )
    .await?;
    tx.commit().await?;

    let ev = billing_audit(
        &audit_ctx,
        &admin,
        "admin.subscription.updated",
        "organization_subscription",
        Some(sub_id),
        Some(org_id),
        json!({ "plan_code": plan_code, "status": status, "reason": reason }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({
        "subscription_id": sub_id,
        "org_id": org_id,
        "status": status,
        "plan_code": plan_code,
    })))
}

pub async fn list_invoices(
    State(state): State<AppState>,
    _admin: PlatformAdminContext,
    Query(query): Query<ListBillingQuery>,
) -> Result<Json<Value>, AppError> {
    let limit = query.limit.unwrap_or(25).clamp(1, 100);
    let offset = query.offset.unwrap_or(0).max(0);
    let conn = state.conn()?;

    let mut where_parts = vec!["1=1".to_string()];
    let mut params: Vec<LibsqlValue> = Vec::new();
    if let Some(oid) = query.org_id {
        let idx = params.len() + 1;
        where_parts.push(format!("i.org_id = ?{idx}"));
        params.push(LibsqlValue::Integer(oid));
    }
    if let Some(ref st) = query.status.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let idx = params.len() + 1;
        where_parts.push(format!("i.status = ?{idx}"));
        params.push(LibsqlValue::Text(st.to_string()));
    }
    if let Some(ref cur) = query.currency.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let idx = params.len() + 1;
        where_parts.push(format!("i.currency = ?{idx}"));
        params.push(LibsqlValue::Text(cur.to_ascii_uppercase()));
    }
    let where_sql = where_parts.join(" AND ");

    let mut cnt_rows = conn
        .query(
            &format!("SELECT COUNT(*) FROM subscription_invoices i WHERE {where_sql}"),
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
        "SELECT i.id, i.org_id, o.name, i.invoice_number, i.currency,
                i.subtotal_minor, i.discount_minor, i.tax_minor, i.total_minor, i.amount_paid_minor,
                i.status, i.issued_at, i.due_date, i.notes
         FROM subscription_invoices i
         JOIN orgs o ON o.id = i.org_id
         WHERE {where_sql}
         ORDER BY i.id DESC
         LIMIT ?{l_idx} OFFSET ?{o_idx}"
    );
    let mut rows = conn.query(&sql, params).await?;
    let mut data = Vec::new();
    while let Some(r) = rows.next().await? {
        let total_minor: i64 = r.get(8)?;
        let paid_minor: i64 = r.get(9)?;
        data.push(json!({
            "id": r.get::<i64>(0)?,
            "org_id": r.get::<i64>(1)?,
            "org_name": r.get::<String>(2)?,
            "invoice_number": r.get::<String>(3)?,
            "currency": r.get::<String>(4)?,
            "subtotal_minor": r.get::<i64>(5)?,
            "discount_minor": r.get::<i64>(6)?,
            "tax_minor": r.get::<i64>(7)?,
            "total_minor": total_minor,
            "amount_paid_minor": paid_minor,
            "balance_due_minor": (total_minor - paid_minor).max(0),
            "status": r.get::<String>(10)?,
            "issued_at": r.get::<String>(11)?,
            "due_date": r.get::<String>(12)?,
            "notes": r.get::<String>(13)?,
        }));
    }
    Ok(Json(json!({ "data": data, "total": total, "limit": limit, "offset": offset })))
}

pub async fn create_invoice(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Json(payload): Json<CreateInvoiceRequest>,
) -> Result<Json<Value>, AppError> {
    admin.require_billing_write()?;
    let currency = validate_currency(&payload.currency)?;
    let discount = payload.discount_minor.unwrap_or(0).max(0);
    let tax = payload.tax_minor.unwrap_or(0).max(0);
    if payload.subtotal_minor < 0 || discount > payload.subtotal_minor {
        return Err(AppError::BadRequest("Invalid subtotal or discount".to_string()));
    }
    let total_minor = payload.subtotal_minor - discount + tax;
    let due_date = (Utc::now() + Duration::days(payload.due_days.unwrap_or(14).max(0)))
        .format("%Y-%m-%d")
        .to_string();

    let conn = state.conn()?;
    let mut seq_rows = conn
        .query("SELECT COALESCE(MAX(id), 0) + 1 FROM subscription_invoices", ())
        .await?;
    let next_num: i64 = seq_rows
        .next()
        .await?
        .map(|r| r.get::<i64>(0).unwrap_or(1))
        .unwrap_or(1);
    let inv_num = format!("SUB-{}-{next_num:05}", Utc::now().format("%Y"));

    conn.execute(
        "INSERT INTO subscription_invoices (
            org_id, subscription_id, invoice_number, currency, subtotal_minor, discount_minor, tax_minor, total_minor,
            status, due_date, period_start, period_end, notes, created_by_admin_id
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'issued', ?9, ?10, ?11, ?12, ?13)",
        [
            LibsqlValue::Integer(payload.org_id),
            payload.subscription_id.map(LibsqlValue::Integer).unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(inv_num.clone()),
            LibsqlValue::Text(currency.clone()),
            LibsqlValue::Integer(payload.subtotal_minor),
            LibsqlValue::Integer(discount),
            LibsqlValue::Integer(tax),
            LibsqlValue::Integer(total_minor),
            LibsqlValue::Text(due_date.clone()),
            payload.period_start.clone().map(LibsqlValue::Text).unwrap_or(LibsqlValue::Null),
            payload.period_end.clone().map(LibsqlValue::Text).unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(payload.notes.clone().unwrap_or_default()),
            LibsqlValue::Integer(admin.admin_id),
        ],
    )
    .await?;
    let invoice_id = conn.last_insert_rowid();

    let ev = billing_audit(
        &audit_ctx,
        &admin,
        "admin.invoice.created",
        "subscription_invoice",
        Some(invoice_id),
        Some(payload.org_id),
        json!({ "invoice_number": inv_num, "currency": currency, "total_minor": total_minor }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({
        "id": invoice_id,
        "invoice_number": inv_num,
        "total_minor": total_minor,
        "currency": currency,
        "due_date": due_date,
    })))
}

pub async fn list_payments(
    State(state): State<AppState>,
    _admin: PlatformAdminContext,
    Query(query): Query<ListBillingQuery>,
) -> Result<Json<Value>, AppError> {
    let limit = query.limit.unwrap_or(25).clamp(1, 100);
    let offset = query.offset.unwrap_or(0).max(0);
    let conn = state.conn()?;

    let mut where_parts = vec!["1=1".to_string()];
    let mut params: Vec<LibsqlValue> = Vec::new();
    if let Some(oid) = query.org_id {
        let idx = params.len() + 1;
        where_parts.push(format!("p.org_id = ?{idx}"));
        params.push(LibsqlValue::Integer(oid));
    }
    let where_sql = where_parts.join(" AND ");

    let mut cnt_rows = conn
        .query(
            &format!("SELECT COUNT(*) FROM subscription_payments p WHERE {where_sql}"),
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
        "SELECT p.id, p.org_id, o.name, p.currency, p.amount_minor, p.unallocated_minor,
                p.payment_method, p.external_reference, p.idempotency_key, p.status, p.received_at, p.notes
         FROM subscription_payments p
         JOIN orgs o ON o.id = p.org_id
         WHERE {where_sql}
         ORDER BY p.id DESC
         LIMIT ?{l_idx} OFFSET ?{o_idx}"
    );
    let mut rows = conn.query(&sql, params).await?;
    let mut data = Vec::new();
    while let Some(r) = rows.next().await? {
        data.push(json!({
            "id": r.get::<i64>(0)?,
            "org_id": r.get::<i64>(1)?,
            "org_name": r.get::<String>(2)?,
            "currency": r.get::<String>(3)?,
            "amount_minor": r.get::<i64>(4)?,
            "unallocated_minor": r.get::<i64>(5)?,
            "payment_method": r.get::<String>(6)?,
            "external_reference": r.get::<String>(7)?,
            "idempotency_key": r.get::<String>(8)?,
            "status": r.get::<String>(9)?,
            "received_at": r.get::<String>(10)?,
            "notes": r.get::<String>(11)?,
        }));
    }
    Ok(Json(json!({ "data": data, "total": total, "limit": limit, "offset": offset })))
}

async fn apply_allocation_in_tx(
    tx: &libsql::Transaction,
    payment_id: i64,
    payment_org_id: i64,
    payment_currency: &str,
    invoice_id: i64,
    amount_minor: i64,
    admin_id: i64,
) -> Result<(), AppError> {
    if amount_minor <= 0 {
        return Err(AppError::BadRequest(
            "Allocation amount must be positive".to_string(),
        ));
    }
    let mut inv_rows = tx
        .query(
            "SELECT org_id, currency, total_minor, amount_paid_minor, status FROM subscription_invoices WHERE id = ?1 LIMIT 1",
            [LibsqlValue::Integer(invoice_id)],
        )
        .await?;
    let inv = inv_rows.next().await?.ok_or(AppError::NotFound)?;
    let inv_org: i64 = inv.get(0)?;
    let inv_cur: String = inv.get(1)?;
    let total: i64 = inv.get(2)?;
    let paid: i64 = inv.get(3)?;
    let status: String = inv.get(4)?;

    if inv_org != payment_org_id {
        return Err(AppError::BadRequest(
            "Invoice belongs to a different organization".to_string(),
        ));
    }
    if inv_cur != payment_currency {
        return Err(AppError::BadRequest(
            "Invoice currency does not match payment currency".to_string(),
        ));
    }
    if status == "void" {
        return Err(AppError::BadRequest("Cannot allocate to void invoice".to_string()));
    }
    let remaining = (total - paid).max(0);
    if amount_minor > remaining {
        return Err(AppError::BadRequest(format!(
            "Allocation ({amount_minor}) exceeds invoice balance due ({remaining})"
        )));
    }

    let updated_pay = tx
        .execute(
            "UPDATE subscription_payments SET unallocated_minor = unallocated_minor - ?1
             WHERE id = ?2 AND unallocated_minor >= ?1",
            [LibsqlValue::Integer(amount_minor), LibsqlValue::Integer(payment_id)],
        )
        .await?;
    if updated_pay == 0 {
        return Err(AppError::Conflict(
            "Insufficient unallocated payment credit".to_string(),
        ));
    }

    let new_paid = paid + amount_minor;
    let new_status = if new_paid >= total {
        "paid"
    } else {
        "partially_paid"
    };
    tx.execute(
        "UPDATE subscription_invoices SET amount_paid_minor = ?1, status = ?2, updated_at = datetime('now') WHERE id = ?3",
        [
            LibsqlValue::Integer(new_paid),
            LibsqlValue::Text(new_status.to_string()),
            LibsqlValue::Integer(invoice_id),
        ],
    )
    .await?;
    tx.execute(
        "INSERT INTO subscription_payment_allocations (payment_id, invoice_id, amount_minor, created_by_admin_id)
         VALUES (?1, ?2, ?3, ?4)",
        [
            LibsqlValue::Integer(payment_id),
            LibsqlValue::Integer(invoice_id),
            LibsqlValue::Integer(amount_minor),
            LibsqlValue::Integer(admin_id),
        ],
    )
    .await?;

    Ok(())
}

pub async fn record_payment(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Json(payload): Json<RecordPaymentRequest>,
) -> Result<Json<Value>, AppError> {
    admin.require_billing_write()?;
    let currency = validate_currency(&payload.currency)?;
    if payload.amount_minor <= 0 {
        return Err(AppError::BadRequest("amount_minor must be > 0".to_string()));
    }
    let idem = payload.idempotency_key.trim();
    if idem.is_empty() {
        return Err(AppError::BadRequest(
            "idempotency_key is required".to_string(),
        ));
    }

    let conn = state.conn()?;
    // Idempotent replay check
    let mut existing = conn
        .query(
            "SELECT id, amount_minor, unallocated_minor, currency FROM subscription_payments WHERE idempotency_key = ?1 LIMIT 1",
            [LibsqlValue::Text(idem.to_string())],
        )
        .await?;
    if let Some(r) = existing.next().await? {
        return Ok(Json(json!({
            "id": r.get::<i64>(0)?,
            "amount_minor": r.get::<i64>(1)?,
            "unallocated_minor": r.get::<i64>(2)?,
            "currency": r.get::<String>(3)?,
            "idempotent_replay": true,
        })));
    }

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    tx.execute(
        "INSERT INTO subscription_payments (
            org_id, currency, amount_minor, unallocated_minor, payment_method, external_reference,
            idempotency_key, notes, recorded_by_admin_id
         ) VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6, ?7, ?8)",
        [
            LibsqlValue::Integer(payload.org_id),
            LibsqlValue::Text(currency.clone()),
            LibsqlValue::Integer(payload.amount_minor),
            LibsqlValue::Text(payload.payment_method.trim().to_ascii_lowercase()),
            LibsqlValue::Text(payload.external_reference.clone().unwrap_or_default()),
            LibsqlValue::Text(idem.to_string()),
            LibsqlValue::Text(payload.notes.clone().unwrap_or_default()),
            LibsqlValue::Integer(admin.admin_id),
        ],
    )
    .await?;
    let payment_id = tx.last_insert_rowid();

    for alloc in &payload.allocations {
        apply_allocation_in_tx(
            &tx,
            payment_id,
            payload.org_id,
            &currency,
            alloc.invoice_id,
            alloc.amount_minor,
            admin.admin_id,
        )
        .await?;
    }
    tx.commit().await?;

    let ev = billing_audit(
        &audit_ctx,
        &admin,
        "admin.payment.recorded",
        "subscription_payment",
        Some(payment_id),
        Some(payload.org_id),
        json!({ "amount_minor": payload.amount_minor, "currency": currency, "method": payload.payment_method }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({
        "id": payment_id,
        "amount_minor": payload.amount_minor,
        "currency": currency,
        "idempotent_replay": false,
    })))
}

pub async fn allocate_payment(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Path(payment_id): Path<i64>,
    Json(payload): Json<AllocatePaymentRequest>,
) -> Result<Json<Value>, AppError> {
    admin.require_billing_write()?;
    let conn = state.conn()?;
    let mut pay_rows = conn
        .query(
            "SELECT org_id, currency FROM subscription_payments WHERE id = ?1 LIMIT 1",
            [LibsqlValue::Integer(payment_id)],
        )
        .await?;
    let pr = pay_rows.next().await?.ok_or(AppError::NotFound)?;
    let org_id: i64 = pr.get(0)?;
    let currency: String = pr.get(1)?;

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    apply_allocation_in_tx(
        &tx,
        payment_id,
        org_id,
        &currency,
        payload.invoice_id,
        payload.amount_minor,
        admin.admin_id,
    )
    .await?;
    tx.commit().await?;

    let ev = billing_audit(
        &audit_ctx,
        &admin,
        "admin.payment.allocated",
        "subscription_payment",
        Some(payment_id),
        Some(org_id),
        json!({ "invoice_id": payload.invoice_id, "amount_minor": payload.amount_minor }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({ "allocated": true })))
}

pub async fn refund_payment(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    admin: PlatformAdminContext,
    Path(payment_id): Path<i64>,
    Json(payload): Json<RefundPaymentRequest>,
) -> Result<Json<Value>, AppError> {
    admin.require_billing_write()?;
    let reason = payload.reason.trim();
    if payload.amount_minor <= 0 || reason.len() < 3 {
        return Err(AppError::BadRequest(
            "Positive amount_minor and reason are required.".to_string(),
        ));
    }

    let conn = state.conn()?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut pr_rows = tx
        .query(
            "SELECT org_id, currency, amount_minor, unallocated_minor FROM subscription_payments WHERE id = ?1 LIMIT 1",
            [LibsqlValue::Integer(payment_id)],
        )
        .await?;
    let pr = pr_rows.next().await?.ok_or(AppError::NotFound)?;
    let org_id: i64 = pr.get(0)?;
    let currency: String = pr.get(1)?;
    let amount_minor: i64 = pr.get(2)?;
    let unallocated: i64 = pr.get(3)?;

    let mut ref_rows = tx
        .query(
            "SELECT COALESCE(SUM(amount_minor), 0) FROM subscription_refunds WHERE payment_id = ?1",
            [LibsqlValue::Integer(payment_id)],
        )
        .await?;
    let already_refunded: i64 = ref_rows
        .next()
        .await?
        .map(|r| r.get::<i64>(0).unwrap_or(0))
        .unwrap_or(0);

    if already_refunded + payload.amount_minor > amount_minor {
        return Err(AppError::BadRequest(
            "Refund exceeds original payment amount".to_string(),
        ));
    }

    let new_unallocated = (unallocated - payload.amount_minor).max(0);
    let new_status = if already_refunded + payload.amount_minor == amount_minor {
        "refunded"
    } else {
        "partially_refunded"
    };
    tx.execute(
        "UPDATE subscription_payments SET unallocated_minor = ?1, status = ?2 WHERE id = ?3",
        [
            LibsqlValue::Integer(new_unallocated),
            LibsqlValue::Text(new_status.to_string()),
            LibsqlValue::Integer(payment_id),
        ],
    )
    .await?;
    tx.execute(
        "INSERT INTO subscription_refunds (payment_id, org_id, currency, amount_minor, reason, external_reference, refunded_by_admin_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        [
            LibsqlValue::Integer(payment_id),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(currency.clone()),
            LibsqlValue::Integer(payload.amount_minor),
            LibsqlValue::Text(reason.to_string()),
            LibsqlValue::Text(payload.external_reference.clone().unwrap_or_default()),
            LibsqlValue::Integer(admin.admin_id),
        ],
    )
    .await?;
    let refund_id = tx.last_insert_rowid();
    tx.commit().await?;

    let ev = billing_audit(
        &audit_ctx,
        &admin,
        "admin.payment.refunded",
        "subscription_refund",
        Some(refund_id),
        Some(org_id),
        json!({ "payment_id": payment_id, "amount_minor": payload.amount_minor, "reason": reason }),
    );
    if let Err(err) = persist_audit_event(&conn, &ev).await {
        record_audit_persist_failure(&ev.action, &err);
    }

    Ok(Json(json!({ "refund_id": refund_id, "status": new_status })))
}

#[derive(Debug, Deserialize)]
pub struct WebhookStubRequest {
    pub provider_event_id: String,
    pub event_type: String,
    pub payload: Value,
}

pub async fn ingest_billing_webhook(
    State(state): State<AppState>,
    Path(provider_raw): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AppError> {
    let provider = GatewayProvider::parse(&provider_raw)
        .ok_or_else(|| AppError::BadRequest("Unsupported billing provider".to_string()))?;
    let gateway = gateway_for_provider(provider);
    let sig_header = match provider {
        GatewayProvider::Stripe => headers
            .get("stripe-signature")
            .and_then(|v| v.to_str().ok())
            .unwrap_or(""),
        GatewayProvider::Razorpay => headers
            .get("x-razorpay-signature")
            .and_then(|v| v.to_str().ok())
            .unwrap_or(""),
    };

    let (provider_event_id, event_type, raw_payload) =
        if let Ok(stub) = serde_json::from_slice::<WebhookStubRequest>(&body) {
            if !sig_header.is_empty() {
                let parsed = gateway.verify_and_parse_webhook(sig_header, &body)?;
                (
                    if parsed.provider_event_id.is_empty() {
                        stub.provider_event_id
                    } else {
                        parsed.provider_event_id
                    },
                    if parsed.event_type == "unknown" {
                        stub.event_type
                    } else {
                        parsed.event_type
                    },
                    stub.payload,
                )
            } else {
                // Still enforce signature check if webhook secret is configured
                let _ = gateway.verify_and_parse_webhook("", &body)?;
                (stub.provider_event_id, stub.event_type, stub.payload)
            }
        } else {
            let parsed = gateway.verify_and_parse_webhook(sig_header, &body)?;
            (
                parsed.provider_event_id,
                parsed.event_type,
                parsed.raw_payload,
            )
        };

    if provider_event_id.trim().is_empty() {
        return Err(AppError::BadRequest(
            "Webhook event ID is required".to_string(),
        ));
    }

    let conn = state.conn()?;
    let inserted = conn
        .execute(
            "INSERT OR IGNORE INTO billing_webhook_events (provider, provider_event_id, event_type, payload_json, status)
             VALUES (?1, ?2, ?3, ?4, 'pending')",
            [
                LibsqlValue::Text(provider.as_str().to_string()),
                LibsqlValue::Text(provider_event_id),
                LibsqlValue::Text(event_type),
                LibsqlValue::Text(raw_payload.to_string()),
            ],
        )
        .await?;

    let processed = process_pending_billing_webhooks(&conn, 10).await.unwrap_or(0);

    Ok(Json(json!({
        "accepted": true,
        "duplicate": inserted == 0,
        "processed": processed,
        "provider": provider.as_str(),
    })))
}

pub async fn process_pending_billing_webhooks(
    conn: &Connection,
    limit: usize,
) -> Result<usize, AppError> {
    let mut rows = conn
        .query(
            "SELECT id, provider, provider_event_id, event_type, payload_json
             FROM billing_webhook_events
             WHERE status = 'pending'
             ORDER BY id ASC
             LIMIT ?1",
            [LibsqlValue::Integer(limit.max(1) as i64)],
        )
        .await?;
    let mut items = Vec::new();
    while let Some(r) = rows.next().await? {
        items.push((
            r.get::<i64>(0)?,
            r.get::<String>(1)?,
            r.get::<String>(2)?,
            r.get::<String>(3)?,
            r.get::<String>(4)?,
        ));
    }
    drop(rows);

    let mut processed = 0usize;
    for (id, provider_str, event_id, event_type, payload_json) in items {
        let is_payment_success = matches!(
            event_type.as_str(),
            "checkout.session.completed"
                | "payment_intent.succeeded"
                | "payment.captured"
                | "payment_link.paid"
                | "invoice.paid"
        );
        if !is_payment_success {
            let _ = conn
                .execute(
                    "UPDATE billing_webhook_events SET status = 'processed', processed_at = datetime('now') WHERE id = ?1",
                    [LibsqlValue::Integer(id)],
                )
                .await;
            processed += 1;
            continue;
        }

        let Some(provider) = GatewayProvider::parse(&provider_str) else {
            let _ = conn
                .execute(
                    "UPDATE billing_webhook_events SET status = 'failed', error_message = 'Unknown provider' WHERE id = ?1",
                    [LibsqlValue::Integer(id)],
                )
                .await;
            continue;
        };

        let gateway = gateway_for_provider(provider);
        // Disable signature check for already-verified stored payload by parsing JSON fields directly
        let raw_val: Value = serde_json::from_str(&payload_json).unwrap_or(Value::Null);
        let parsed = match provider {
            GatewayProvider::Stripe => {
                let obj = raw_val
                    .get("data")
                    .and_then(|d| d.get("object"))
                    .unwrap_or(&raw_val);
                let meta = obj.get("metadata").unwrap_or(&Value::Null);
                (
                    meta.get("org_id").and_then(|v| v.as_str().and_then(|s| s.parse::<i64>().ok()).or_else(|| v.as_i64())),
                    meta.get("invoice_id").and_then(|v| v.as_str().and_then(|s| s.parse::<i64>().ok()).or_else(|| v.as_i64())),
                    obj.get("amount_total").or_else(|| obj.get("amount_received")).or_else(|| raw_val.get("amount_minor")).and_then(|v| v.as_i64()),
                    obj.get("currency").or_else(|| raw_val.get("currency")).and_then(|v| v.as_str()).map(|s| s.to_ascii_uppercase()),
                    obj.get("payment_intent").or_else(|| obj.get("id")).and_then(|v| v.as_str()).map(|s| s.to_string()),
                )
            }
            GatewayProvider::Razorpay => {
                let entity = raw_val
                    .get("payload")
                    .and_then(|p| p.get("payment"))
                    .and_then(|p| p.get("entity"))
                    .unwrap_or(&raw_val);
                let notes = entity.get("notes").unwrap_or(&Value::Null);
                (
                    notes.get("org_id").and_then(|v| v.as_str().and_then(|s| s.parse::<i64>().ok()).or_else(|| v.as_i64())),
                    notes.get("invoice_id").and_then(|v| v.as_str().and_then(|s| s.parse::<i64>().ok()).or_else(|| v.as_i64())),
                    entity.get("amount").or_else(|| raw_val.get("amount_minor")).and_then(|v| v.as_i64()),
                    entity.get("currency").or_else(|| raw_val.get("currency")).and_then(|v| v.as_str()).map(|s| s.to_ascii_uppercase()),
                    entity.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()),
                )
            }
        };
        let _ = gateway;

        let (Some(org_id), invoice_id, Some(amount_minor), Some(currency), ext_ref) = parsed else {
            let _ = conn
                .execute(
                    "UPDATE billing_webhook_events SET status = 'processed', processed_at = datetime('now'), error_message = 'Missing org_id/amount_minor/currency metadata' WHERE id = ?1",
                    [LibsqlValue::Integer(id)],
                )
                .await;
            processed += 1;
            continue;
        };

        if amount_minor <= 0 || !matches!(currency.as_str(), "INR" | "AED") {
            let _ = conn
                .execute(
                    "UPDATE billing_webhook_events SET status = 'failed', error_message = 'Invalid amount or currency' WHERE id = ?1",
                    [LibsqlValue::Integer(id)],
                )
                .await;
            continue;
        }

        let idem = format!("wh:{provider_str}:{event_id}");
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;

        let pay_inserted = tx
            .execute(
                "INSERT OR IGNORE INTO subscription_payments
                 (org_id, currency, amount_minor, payment_method, external_reference, idempotency_key, status, notes, received_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'recorded', 'Gateway webhook payment', datetime('now'))",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Text(currency),
                    LibsqlValue::Integer(amount_minor),
                    LibsqlValue::Text(provider_str.clone()),
                    ext_ref
                        .map(LibsqlValue::Text)
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Text(idem.clone()),
                ],
            )
            .await?;

        if pay_inserted > 0 {
            let payment_id = tx.last_insert_rowid();
            if let Some(inv_id) = invoice_id {
                let mut inv_rows = tx
                    .query(
                        "SELECT total_minor, amount_paid_minor FROM subscription_invoices WHERE id = ?1 AND org_id = ?2 LIMIT 1",
                        [LibsqlValue::Integer(inv_id), LibsqlValue::Integer(org_id)],
                    )
                    .await?;
                if let Some(ir) = inv_rows.next().await? {
                    let total_minor: i64 = ir.get(0)?;
                    let paid_minor: i64 = ir.get(1)?;
                    let alloc = (total_minor - paid_minor).max(0).min(amount_minor);
                    if alloc > 0 {
                        tx.execute(
                            "INSERT INTO subscription_payment_allocations (payment_id, invoice_id, amount_minor)
                             VALUES (?1, ?2, ?3)",
                            [
                                LibsqlValue::Integer(payment_id),
                                LibsqlValue::Integer(inv_id),
                                LibsqlValue::Integer(alloc),
                            ],
                        )
                        .await?;
                        let new_paid = paid_minor + alloc;
                        let new_inv_status = if new_paid >= total_minor {
                            "paid"
                        } else {
                            "partially_paid"
                        };
                        tx.execute(
                            "UPDATE subscription_invoices
                             SET amount_paid_minor = ?1, status = ?2,
                                 paid_at = CASE WHEN ?2 = 'paid' THEN datetime('now') ELSE paid_at END,
                                 updated_at = datetime('now')
                             WHERE id = ?3",
                            [
                                LibsqlValue::Integer(new_paid),
                                LibsqlValue::Text(new_inv_status.to_string()),
                                LibsqlValue::Integer(inv_id),
                            ],
                        )
                        .await?;
                        if alloc == amount_minor {
                            tx.execute(
                                "UPDATE subscription_payments SET status = 'allocated', updated_at = datetime('now') WHERE id = ?1",
                                [LibsqlValue::Integer(payment_id)],
                            )
                            .await?;
                        }
                    }
                }
            }
        }

        tx.execute(
            "UPDATE billing_webhook_events SET status = 'processed', processed_at = datetime('now') WHERE id = ?1",
            [LibsqlValue::Integer(id)],
        )
        .await?;
        tx.commit().await?;
        processed += 1;
    }

    Ok(processed)
}

#[derive(Debug, Deserialize)]
pub struct OrgCheckoutRequest {
    pub invoice_id: i64,
    pub provider: String,
    pub return_url: String,
}

pub async fn get_org_self_service_billing(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    let entitlements = crate::entitlements::resolve_org_entitlements(&conn, ctx.org_id).await?;

    let mut inv_rows = conn
        .query(
            "SELECT id, invoice_number, currency, total_minor, amount_paid_minor, status, due_at, paid_at, created_at
             FROM subscription_invoices
             WHERE org_id = ?1
             ORDER BY id DESC
             LIMIT 25",
            [LibsqlValue::Integer(ctx.org_id)],
        )
        .await?;
    let mut invoices = Vec::new();
    while let Some(r) = inv_rows.next().await? {
        invoices.push(json!({
            "id": r.get::<i64>(0)?,
            "invoice_number": r.get::<String>(1)?,
            "currency": r.get::<String>(2)?,
            "total_minor": r.get::<i64>(3)?,
            "amount_paid_minor": r.get::<i64>(4)?,
            "status": r.get::<String>(5)?,
            "due_at": r.get::<Option<String>>(6)?,
            "paid_at": r.get::<Option<String>>(7)?,
            "created_at": r.get::<String>(8)?,
        }));
    }

    Ok(Json(json!({
        "entitlements": entitlements,
        "invoices": invoices,
    })))
}

pub async fn create_org_checkout_session(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<OrgCheckoutRequest>,
) -> Result<Json<Value>, AppError> {
    ctx.require_manage()?;
    let provider = GatewayProvider::parse(&payload.provider)
        .ok_or_else(|| AppError::BadRequest("Unsupported billing provider".to_string()))?;
    if payload.return_url.trim().is_empty() {
        return Err(AppError::BadRequest("return_url is required".to_string()));
    }

    let conn = state.conn()?;
    let mut rows = conn
        .query(
            "SELECT currency, total_minor, amount_paid_minor, status
             FROM subscription_invoices
             WHERE id = ?1 AND org_id = ?2
             LIMIT 1",
            [
                LibsqlValue::Integer(payload.invoice_id),
                LibsqlValue::Integer(ctx.org_id),
            ],
        )
        .await?;
    let row = rows.next().await?.ok_or(AppError::NotFound)?;
    let currency: String = row.get(0)?;
    let total_minor: i64 = row.get(1)?;
    let paid_minor: i64 = row.get(2)?;
    let status: String = row.get(3)?;
    if matches!(status.as_str(), "paid" | "void") || total_minor <= paid_minor {
        return Err(AppError::BadRequest(
            "Invoice has no outstanding balance".to_string(),
        ));
    }

    let gateway = gateway_for_provider(provider);
    let session = gateway
        .create_checkout_session(
            ctx.org_id,
            payload.invoice_id,
            total_minor - paid_minor,
            &currency,
            payload.return_url.trim(),
        )
        .await?;

    Ok(Json(json!({ "session": session })))
}

#[derive(Debug, Deserialize)]
pub struct WebhookListQuery {
    pub status: Option<String>,
    pub limit: Option<i64>,
}

pub async fn list_billing_webhooks(
    State(state): State<AppState>,
    _admin: PlatformAdminContext,
    Query(query): Query<WebhookListQuery>,
) -> Result<Json<Value>, AppError> {
    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    let conn = state.conn()?;
    let mut rows = if let Some(status) = query
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        conn.query(
            "SELECT id, provider, provider_event_id, event_type, status, error_message, received_at, processed_at
             FROM billing_webhook_events
             WHERE status = ?1
             ORDER BY id DESC
             LIMIT ?2",
            [LibsqlValue::Text(status.to_string()), LibsqlValue::Integer(limit)],
        )
        .await?
    } else {
        conn.query(
            "SELECT id, provider, provider_event_id, event_type, status, error_message, received_at, processed_at
             FROM billing_webhook_events
             ORDER BY id DESC
             LIMIT ?1",
            [LibsqlValue::Integer(limit)],
        )
        .await?
    };

    let mut data = Vec::new();
    while let Some(r) = rows.next().await? {
        data.push(json!({
            "id": r.get::<i64>(0)?,
            "provider": r.get::<String>(1)?,
            "provider_event_id": r.get::<String>(2)?,
            "event_type": r.get::<String>(3)?,
            "status": r.get::<String>(4)?,
            "error_message": r.get::<Option<String>>(5)?,
            "received_at": r.get::<String>(6)?,
            "processed_at": r.get::<Option<String>>(7)?,
        }));
    }

    Ok(Json(json!({ "data": data })))
}

pub async fn retry_billing_webhook(
    State(state): State<AppState>,
    admin: PlatformAdminContext,
    Path(webhook_id): Path<i64>,
) -> Result<Json<Value>, AppError> {
    admin.require_billing_write()?;
    let conn = state.conn()?;
    let updated = conn
        .execute(
            "UPDATE billing_webhook_events
             SET status = 'pending', error_message = NULL
             WHERE id = ?1 AND status = 'failed'",
            [LibsqlValue::Integer(webhook_id)],
        )
        .await?;
    if updated == 0 {
        return Err(AppError::NotFound);
    }
    let processed = process_pending_billing_webhooks(&conn, 10).await.unwrap_or(0);
    Ok(Json(json!({ "requeued": true, "processed": processed })))
}
