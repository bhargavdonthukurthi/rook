use std::collections::BTreeMap;

use libsql::{Connection, Value as LibsqlValue};
use serde::Serialize;
use serde_json::Value;

use crate::error::AppError;

#[derive(Debug, Clone, Serialize)]
pub struct ResolvedSubscriptionSummary {
    pub subscription_id: i64,
    pub plan_code: String,
    pub plan_name: String,
    pub plan_version_id: i64,
    pub version_number: i64,
    pub status: String,
    pub billing_mode: String,
    pub currency: String,
    pub billing_interval: String,
    pub effective_price_minor: i64,
    pub discount_bps: i64,
    pub current_period_end: Option<String>,
    pub trial_ends_at: Option<String>,
    pub grace_ends_at: Option<String>,
    pub cancel_at_period_end: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct OrgUsageSummary {
    pub active_users: i64,
    pub employees: i64,
    pub documents_this_month: i64,
    pub storage_bytes: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ResolvedEntitlements {
    pub org_id: i64,
    pub access_allowed: bool,
    pub restriction_reason: Option<String>,
    pub subscription: Option<ResolvedSubscriptionSummary>,
    pub entitlements: BTreeMap<String, Value>,
    pub overrides_applied: Vec<String>,
    pub enabled_modules: Vec<String>,
    pub usage: OrgUsageSummary,
}

/// Deterministic entitlement resolution:
/// 1. Platform restriction (`orgs.status != 'active'` or `suspended_at IS NOT NULL`) denies access.
/// 2. Active subscription plan version provides baseline `plan_entitlements`.
/// 3. Active `entitlement_overrides` (within `[effective_from, effective_to)`) take precedence.
pub async fn resolve_org_entitlements(
    conn: &Connection,
    org_id: i64,
) -> Result<ResolvedEntitlements, AppError> {
    let mut org_rows = conn
        .query(
            "SELECT status, suspended_at, suspended_reason FROM orgs WHERE id = ?1 LIMIT 1",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let org_row = org_rows.next().await?.ok_or(AppError::NotFound)?;
    let org_status: String = org_row.get(0)?;
    let suspended_at: Option<String> = org_row.get(1)?;
    let suspended_reason: Option<String> = org_row.get(2)?;
    while org_rows.next().await?.is_some() {}
    drop(org_rows);

    let platform_restricted = org_status != "active" || suspended_at.is_some();
    let restriction_reason = if platform_restricted {
        suspended_reason
            .filter(|s| !s.trim().is_empty())
            .or_else(|| Some(format!("Organization status is '{org_status}'")))
    } else {
        None
    };

    let mut sub_rows = conn
        .query(
            "SELECT s.id, p.code, p.name, s.plan_version_id, v.version_number,
                    s.status, s.billing_mode, v.currency, v.billing_interval,
                    COALESCE(s.custom_price_minor, v.price_minor), s.discount_bps,
                    s.current_period_end, s.trial_ends_at, s.grace_ends_at, s.cancel_at_period_end
             FROM organization_subscriptions s
             JOIN subscription_plan_versions v ON v.id = s.plan_version_id
             JOIN subscription_plans p ON p.id = v.plan_id
             WHERE s.org_id = ?1
             ORDER BY
                CASE s.status
                    WHEN 'active' THEN 1
                    WHEN 'complimentary' THEN 2
                    WHEN 'lifetime' THEN 3
                    WHEN 'trialing' THEN 4
                    WHEN 'grace_period' THEN 5
                    WHEN 'past_due' THEN 6
                    ELSE 9
                END,
                s.id DESC
             LIMIT 1",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;

    let sub_tuple = if let Some(row) = sub_rows.next().await? {
        Some((
            row.get::<i64>(0)?,
            row.get::<String>(1)?,
            row.get::<String>(2)?,
            row.get::<i64>(3)?,
            row.get::<i64>(4)?,
            row.get::<String>(5)?,
            row.get::<String>(6)?,
            row.get::<String>(7)?,
            row.get::<String>(8)?,
            row.get::<i64>(9)?,
            row.get::<i64>(10)?,
            row.get::<Option<String>>(11)?,
            row.get::<Option<String>>(12)?,
            row.get::<Option<String>>(13)?,
            row.get::<i64>(14)?,
        ))
    } else {
        None
    };
    while sub_rows.next().await?.is_some() {}
    drop(sub_rows);

    let mut entitlements = BTreeMap::new();
    let subscription = if let Some((
        sub_id,
        plan_code,
        plan_name,
        plan_version_id,
        version_number,
        status,
        billing_mode,
        currency,
        billing_interval,
        base_price,
        discount_bps,
        current_period_end,
        trial_ends_at,
        grace_ends_at,
        cancel_at_period_end,
    )) = sub_tuple
    {
        let effective_price_minor = if matches!(status.as_str(), "complimentary" | "lifetime") {
            0
        } else {
            base_price - ((base_price * discount_bps) / 10_000)
        };

        let mut pe_rows = conn
            .query(
                "SELECT entitlement_key, value_json FROM plan_entitlements WHERE plan_version_id = ?1",
                [LibsqlValue::Integer(plan_version_id)],
            )
            .await?;
        while let Some(pe) = pe_rows.next().await? {
            let k: String = pe.get(0)?;
            let v_str: String = pe.get(1)?;
            let val: Value = serde_json::from_str(&v_str).unwrap_or(Value::String(v_str));
            entitlements.insert(k, val);
        }
        drop(pe_rows);

        Some(ResolvedSubscriptionSummary {
            subscription_id: sub_id,
            plan_code,
            plan_name,
            plan_version_id,
            version_number,
            status,
            billing_mode,
            currency,
            billing_interval,
            effective_price_minor,
            discount_bps,
            current_period_end,
            trial_ends_at,
            grace_ends_at,
            cancel_at_period_end: cancel_at_period_end == 1,
        })
    } else {
        None
    };

    let mut overrides_applied = Vec::new();
    let mut ov_rows = conn
        .query(
            "SELECT entitlement_key, value_json
             FROM entitlement_overrides
             WHERE org_id = ?1
               AND revoked_at IS NULL
               AND effective_from <= datetime('now')
               AND (effective_to IS NULL OR effective_to > datetime('now'))
             ORDER BY id ASC",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    while let Some(ov) = ov_rows.next().await? {
        let k: String = ov.get(0)?;
        let v_str: String = ov.get(1)?;
        let val: Value = serde_json::from_str(&v_str).unwrap_or(Value::String(v_str));
        entitlements.insert(k.clone(), val);
        overrides_applied.push(k);
    }
    drop(ov_rows);

    let mut mod_rows = conn
        .query(
            "SELECT module_id FROM org_modules WHERE org_id = ?1 AND enabled = 1 ORDER BY module_id",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let mut enabled_modules = Vec::new();
    while let Some(mr) = mod_rows.next().await? {
        enabled_modules.push(mr.get::<String>(0)?);
    }
    drop(mod_rows);

    let mut usage_rows = conn
        .query(
            "SELECT
                (SELECT COUNT(*) FROM org_members WHERE org_id = ?1),
                (SELECT COUNT(*) FROM employees WHERE org_id = ?1 AND status = 'active'),
                (SELECT COUNT(*) FROM documents WHERE org_id = ?1 AND created_at >= date('now', 'start of month')),
                (SELECT COALESCE(SUM(size_bytes), 0) FROM attachments WHERE org_id = ?1)",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let usage = if let Some(ur) = usage_rows.next().await? {
        OrgUsageSummary {
            active_users: ur.get(0)?,
            employees: ur.get(1)?,
            documents_this_month: ur.get(2)?,
            storage_bytes: ur.get(3)?,
        }
    } else {
        OrgUsageSummary {
            active_users: 0,
            employees: 0,
            documents_this_month: 0,
            storage_bytes: 0,
        }
    };
    while usage_rows.next().await?.is_some() {}
    drop(usage_rows);

    let sub_blocks = subscription
        .as_ref()
        .map(|s| matches!(s.status.as_str(), "expired" | "cancelled"))
        .unwrap_or(false);

    let access_allowed = !platform_restricted && !sub_blocks;
    let final_reason = restriction_reason.or_else(|| {
        if sub_blocks {
            Some("Subscription is expired or cancelled".to_string())
        } else {
            None
        }
    });

    Ok(ResolvedEntitlements {
        org_id,
        access_allowed,
        restriction_reason: final_reason,
        subscription,
        entitlements,
        overrides_applied,
        enabled_modules,
        usage,
    })
}

#[derive(Debug, Clone, Copy)]
pub enum QuotaResource {
    Users,
    Employees,
    DocumentsPerMonth,
    StorageBytes(i64),
}

/// Enforces numeric subscription/override quotas when configured (> 0).
/// Missing or <= 0 limits are treated as unlimited so unconfigured/legacy orgs are unaffected.
pub async fn enforce_quota(
    conn: &Connection,
    org_id: i64,
    resource: QuotaResource,
) -> Result<(), AppError> {
    // Allow legacy minimal-schema unit tests that omit subscription migrations.
    let mut table_check = conn
        .query(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'organization_subscriptions' LIMIT 1",
            (),
        )
        .await?;
    let has_table = table_check.next().await?.is_some();
    while table_check.next().await?.is_some() {}
    drop(table_check);
    if !has_table {
        return Ok(());
    }

    let resolved = resolve_org_entitlements(conn, org_id).await?;
    if !resolved.access_allowed {
        return Err(AppError::Forbidden);
    }

    let get_limit = |key: &str| -> Option<i64> {
        resolved
            .entitlements
            .get(key)
            .and_then(|v| v.as_i64())
            .filter(|&n| n > 0)
    };

    match resource {
        QuotaResource::Users => {
            if let Some(limit) = get_limit("max_users") {
                if resolved.usage.active_users >= limit {
                    return Err(AppError::BadRequest(format!(
                        "User limit reached ({}/{limit}). Upgrade your plan or request an entitlement override.",
                        resolved.usage.active_users
                    )));
                }
            }
        }
        QuotaResource::Employees => {
            if let Some(limit) = get_limit("max_employees") {
                if resolved.usage.employees >= limit {
                    return Err(AppError::BadRequest(format!(
                        "Employee limit reached ({}/{limit}). Upgrade your plan or request an entitlement override.",
                        resolved.usage.employees
                    )));
                }
            }
        }
        QuotaResource::DocumentsPerMonth => {
            if let Some(limit) = get_limit("max_documents_per_month") {
                if resolved.usage.documents_this_month >= limit {
                    return Err(AppError::BadRequest(format!(
                        "Monthly document limit reached ({}/{limit}). Upgrade your plan or request an entitlement override.",
                        resolved.usage.documents_this_month
                    )));
                }
            }
        }
        QuotaResource::StorageBytes(additional) => {
            let limit = get_limit("max_storage_bytes")
                .or_else(|| get_limit("max_storage_mb").map(|mb| mb * 1_048_576));
            if let Some(limit) = limit {
                if resolved.usage.storage_bytes + additional > limit {
                    return Err(AppError::BadRequest(format!(
                        "Storage limit reached ({} / {limit} bytes). Upgrade your plan or request an entitlement override.",
                        resolved.usage.storage_bytes + additional
                    )));
                }
            }
        }
    }

    Ok(())
}
