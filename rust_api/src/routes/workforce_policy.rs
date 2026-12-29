use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    auth::OrgContext,
    db::workforce_policy::{
        SaveOrgPolicyVersionPayload, backfill_org_workforce_policy,
        cancel_org_workforce_policy_version, check_range_policy_variation,
        dry_run_workforce_policy_backfill, list_open_payroll_periods, list_org_policy_versions,
        org_policy_initialized, resolve_workforce_policy, save_org_workforce_policy_version,
    },
    error::AppError,
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct EffectivePolicyQuery {
    #[serde(default)]
    pub employee_id: Option<i64>,
    #[serde(default)]
    pub date: Option<String>,
    #[serde(default)]
    pub end_date: Option<String>,
}

async fn require_workforce_read(
    ctx: &OrgContext,
    conn: &libsql::Connection,
) -> Result<(), AppError> {
    if ctx.has_module(conn, "employees").await || ctx.has_module(conn, "timesheets").await {
        return Ok(());
    }
    Err(AppError::ModuleNotEnabled("timesheets".to_string()))
}

pub async fn list_workforce_policies_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    require_workforce_read(&ctx, &conn).await?;
    let (org_today, timezone, timezone_valid) =
        crate::db::customer_accounts::org_today_with_tz(&conn, ctx.org_id).await?;
    let initialized = org_policy_initialized(&conn, ctx.org_id).await?;
    let versions = list_org_policy_versions(&conn, ctx.org_id).await?;
    let is_manager = matches!(ctx.role.as_str(), "owner" | "admin");
    let effective =
        resolve_workforce_policy(&conn, ctx.org_id, None, &org_today, is_manager).await?;
    let (open_payroll_periods, open_payroll_periods_truncated) =
        if is_manager && ctx.has_module(&conn, "payroll").await {
            list_open_payroll_periods(&conn, ctx.org_id, &org_today).await?
        } else {
            (vec![], false)
        };
    let unresolved_conflicts = if is_manager {
        let dry = dry_run_workforce_policy_backfill(&conn, ctx.org_id).await?;
        let overlaps = dry["overlapping_compensation_windows"].clone();
        let invalid = dry["invalid_date_strings_comp_ids"].clone();
        let has_unresolved = overlaps.as_array().is_some_and(|a| !a.is_empty())
            || invalid.as_array().is_some_and(|a| !a.is_empty());
        json!({
            "overlapping_compensation_windows": overlaps,
            "invalid_date_strings_comp_ids": invalid,
            "has_unresolved_conflicts": has_unresolved,
        })
    } else {
        json!({
            "overlapping_compensation_windows": [],
            "invalid_date_strings_comp_ids": [],
            "has_unresolved_conflicts": false,
        })
    };
    Ok(Json(json!({
        "org_today": org_today,
        "timezone": timezone,
        "timezone_valid": timezone_valid,
        "initialized": initialized,
        "effective": effective,
        "versions": versions,
        "open_payroll_periods": open_payroll_periods,
        "open_payroll_periods_truncated": open_payroll_periods_truncated,
        "unresolved_conflicts": unresolved_conflicts,
    })))
}

pub async fn create_workforce_policy_version_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<SaveOrgPolicyVersionPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    require_workforce_read(&ctx, &conn).await?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let created =
        save_org_workforce_policy_version(&tx, ctx.org_id, payload, Some(ctx.user_id)).await?;
    tx.commit().await?;
    Ok(Json(created))
}

pub async fn cancel_workforce_policy_version_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, version_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    require_workforce_read(&ctx, &conn).await?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let cancelled =
        cancel_org_workforce_policy_version(&tx, ctx.org_id, version_id, Some(ctx.user_id)).await?;
    tx.commit().await?;
    Ok(Json(cancelled))
}

pub async fn get_effective_workforce_policy_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<EffectivePolicyQuery>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    require_workforce_read(&ctx, &conn).await?;
    if let Some(eid) = query.employee_id {
        crate::db::verify_child(&conn, ctx.org_id, "employees", eid).await?;
    }
    let org_today = crate::db::customer_accounts::org_today(&conn, ctx.org_id).await?;
    let as_of = query
        .date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&org_today);
    let include_comp = matches!(ctx.role.as_str(), "owner" | "admin");
    let resolved =
        resolve_workforce_policy(&conn, ctx.org_id, query.employee_id, as_of, include_comp).await?;
    let mut mixed_versions = false;
    let mut range_policy_varies = false;
    if let Some(end_raw) = query
        .end_date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let versions = crate::db::workforce_policy::check_period_policy_versions(
            &conn, ctx.org_id, as_of, end_raw,
        )
        .await?;
        mixed_versions = versions.len() > 1;
        range_policy_varies =
            check_range_policy_variation(&conn, ctx.org_id, query.employee_id, as_of, end_raw)
                .await?;
    }
    let mut val = serde_json::to_value(resolved)
        .map_err(|e| AppError::Internal(format!("Failed to serialize workforce policy: {e}")))?;
    if let Value::Object(ref mut m) = val {
        m.insert("mixed_versions".to_string(), json!(mixed_versions));
        m.insert(
            "range_policy_varies".to_string(),
            json!(range_policy_varies),
        );
    }
    Ok(Json(val))
}

pub async fn backfill_dry_run_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    require_workforce_read(&ctx, &conn).await?;
    let report = dry_run_workforce_policy_backfill(&conn, ctx.org_id).await?;
    Ok(Json(report))
}

pub async fn execute_backfill_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    require_workforce_read(&ctx, &conn).await?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let result = backfill_org_workforce_policy(&tx, ctx.org_id, Some(ctx.user_id)).await?;
    tx.commit().await?;
    Ok(Json(result))
}

pub async fn my_workforce_policy_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<EffectivePolicyQuery>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer", "employee"])?;
    ctx.require_module(&conn, "timesheets").await?;
    let employee = crate::db::employee_portal::linked_employee(&conn, ctx.org_id, ctx.user_id)
        .await?
        .ok_or_else(|| {
            AppError::CustomForbidden(
                "Your account is not linked to an employee record.".to_string(),
            )
        })?;
    let eid = employee.get("id").and_then(Value::as_i64).unwrap_or(0);
    let org_today = crate::db::customer_accounts::org_today(&conn, ctx.org_id).await?;
    let as_of = query
        .date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&org_today);
    // Strict non-salary policy explanation for self-service workers.
    let resolved = resolve_workforce_policy(&conn, ctx.org_id, Some(eid), as_of, false).await?;
    let mut mixed_versions = false;
    let mut range_policy_varies = false;
    if let Some(end_raw) = query
        .end_date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let versions = crate::db::workforce_policy::check_period_policy_versions(
            &conn, ctx.org_id, as_of, end_raw,
        )
        .await?;
        mixed_versions = versions.len() > 1;
        range_policy_varies =
            check_range_policy_variation(&conn, ctx.org_id, Some(eid), as_of, end_raw).await?;
    }
    let mut val = serde_json::to_value(resolved)
        .map_err(|e| AppError::Internal(format!("Failed to serialize workforce policy: {e}")))?;
    if let Value::Object(ref mut m) = val {
        m.insert("mixed_versions".to_string(), json!(mixed_versions));
        m.insert(
            "range_policy_varies".to_string(),
            json!(range_policy_varies),
        );
    }
    Ok(Json(val))
}

pub async fn list_org_schedules_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    require_workforce_read(&ctx, &conn).await?;
    let list = crate::db::workforce_policy::list_org_schedules(&conn, ctx.org_id).await?;
    Ok(Json(list))
}

pub async fn create_org_schedule_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    require_workforce_read(&ctx, &conn).await?;
    let created =
        crate::db::workforce_policy::save_org_schedule(&conn, ctx.org_id, &payload, None).await?;
    Ok(Json(created))
}

pub async fn update_org_schedule_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, schedule_id)): Path<(i64, i64)>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    require_workforce_read(&ctx, &conn).await?;
    let updated = crate::db::workforce_policy::save_org_schedule(
        &conn,
        ctx.org_id,
        &payload,
        Some(schedule_id),
    )
    .await?;
    Ok(Json(updated))
}

pub async fn delete_org_schedule_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, schedule_id)): Path<(i64, i64)>,
) -> Result<axum::http::StatusCode, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    require_workforce_read(&ctx, &conn).await?;
    crate::db::workforce_policy::delete_org_schedule(&conn, ctx.org_id, schedule_id).await?;
    Ok(axum::http::StatusCode::NO_CONTENT)
}
