use chrono::{Datelike, Duration, NaiveDate};
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

use crate::db::timesheets::{OrgWorkforcePolicy, policy_from_meta_json};
use crate::db::{emit_event, row_to_json};
use crate::error::AppError;

pub const BASIS_INHERIT_ORG: &str = "INHERIT_ORG";
pub const BASIS_OVERRIDE: &str = "OVERRIDE";
pub const BASIS_LEGACY_PINNED: &str = "LEGACY_PINNED";

pub fn normalize_policy_basis(raw: Option<&str>) -> Option<&'static str> {
    match raw.map(|s| s.trim().to_uppercase()).as_deref() {
        Some(BASIS_INHERIT_ORG) => Some(BASIS_INHERIT_ORG),
        Some(BASIS_OVERRIDE) => Some(BASIS_OVERRIDE),
        Some(BASIS_LEGACY_PINNED) => Some(BASIS_LEGACY_PINNED),
        _ => None,
    }
}

pub fn parse_ymd(raw: &str, field: &str) -> Result<NaiveDate, AppError> {
    let trimmed = raw.trim();
    if trimmed.len() != 10 {
        return Err(AppError::BadRequest(format!(
            "{field} must use YYYY-MM-DD format."
        )));
    }
    NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").map_err(|_| {
        AppError::BadRequest(format!("{field} must be a valid YYYY-MM-DD calendar date."))
    })
}

/// Closed-inclusive overlap check for `[a_from, a_to]` and `[b_from, b_to]` where `None` means ongoing.
pub fn ranges_overlap(a_from: &str, a_to: Option<&str>, b_from: &str, b_to: Option<&str>) -> bool {
    let a_ends_before_b = a_to.is_some_and(|end| !end.is_empty() && end < b_from);
    let b_ends_before_a = b_to.is_some_and(|end| !end.is_empty() && end < a_from);
    !a_ends_before_b && !b_ends_before_a
}

/// Returns `(previous_or_equal_boundary, next_boundary)` for the given `week_start_day` (0 = Mon, 6 = Sun).
pub fn nearest_week_boundaries(date: NaiveDate, week_start_day: u32) -> (NaiveDate, NaiveDate) {
    let target = week_start_day % 7;
    let dow = date.weekday().num_days_from_monday();
    let back = ((dow + 7) - target) % 7;
    let prev = date - Duration::days(back as i64);
    let next = if back == 0 {
        prev
    } else {
        prev + Duration::days(7)
    };
    (prev, next)
}

pub async fn table_exists(db: &Connection, name: &str) -> Result<bool, AppError> {
    let mut rows = db
        .query(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
            [LibsqlValue::Text(name.to_string())],
        )
        .await?;
    let found = rows.next().await?.is_some();
    while rows.next().await?.is_some() {}
    Ok(found)
}

pub async fn table_has_column(
    db: &Connection,
    table: &str,
    column: &str,
) -> Result<bool, AppError> {
    let allowed = matches!(
        table,
        "employee_compensation" | "org_workforce_policies" | "timesheets" | "payroll_runs"
    );
    if !allowed {
        return Ok(false);
    }
    let mut rows = db.query(&format!("PRAGMA table_info({table})"), ()).await?;
    let mut found = false;
    while let Some(r) = rows.next().await? {
        if let Ok(name) = r.get::<String>(1)
            && name == column
        {
            found = true;
        }
    }
    Ok(found)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PolicyWarning {
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EffectiveWindow {
    pub from: String,
    pub to: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedWorkweek {
    pub schedule: String,
    pub week_start_day: u32,
    pub work_days_of_week: Vec<u32>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedSafetyLimits {
    pub max_daily: f64,
    pub max_weekly: f64,
    pub max_enforcement: String,
    pub allow_rest_day_logging: bool,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedApprovals {
    pub team_lead_approval: bool,
    pub require_timesheet_approval_for_payroll: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedWorkingHours {
    pub standard_hours_per_day: f64,
    pub standard_hours_per_week: f64,
    pub overtime_calculation_mode: String,
    pub half_day_hours_threshold: f64,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_label: Option<String>,
    pub effective_from: String,
    pub effective_to: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub policy_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedOvertimeRates {
    pub overtime_multiplier: f64,
    pub weekend_overtime_multiplier: f64,
    pub overtime_rate_minor: i64,
    pub sunday_multiplier: Option<f64>,
    pub source: String,
    pub effective_from: String,
    pub effective_to: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedWorkforcePolicy {
    pub org_id: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub employee_id: Option<i64>,
    pub as_of_date: String,
    pub org_today: String,
    pub timezone: String,
    pub timezone_valid: bool,
    pub policy_initialized: bool,
    pub policy_token: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub org_policy_version_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub org_policy_version_number: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub compensation_id: Option<i64>,
    pub effective_window: EffectiveWindow,
    pub workweek: ResolvedWorkweek,
    pub safety_limits: ResolvedSafetyLimits,
    pub approvals: ResolvedApprovals,
    pub working_hours: ResolvedWorkingHours,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub overtime_rates: Option<ResolvedOvertimeRates>,
    pub warnings: Vec<PolicyWarning>,
}

#[derive(Debug, Clone)]
pub struct OrgPolicyVersion {
    pub id: i64,
    pub version_number: i64,
    pub status: String,
    pub effective_from: String,
    pub effective_to: Option<String>,
    pub policy: OrgWorkforcePolicy,
    pub source: String,
    pub notes: String,
    pub updated_at: String,
}

fn parse_work_days_json(raw: Option<&Value>, fallback: &[u32]) -> Vec<u32> {
    if let Some(Value::String(s)) = raw
        && let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(s)
    {
        let mut days: Vec<u32> = arr
            .iter()
            .filter_map(|x| x.as_u64().and_then(|d| u32::try_from(d).ok()))
            .filter(|d| *d < 7)
            .collect();
        days.sort_unstable();
        days.dedup();
        if !days.is_empty() {
            return days;
        }
    }
    fallback.to_vec()
}

fn version_from_row(row: Value) -> OrgPolicyVersion {
    let schedule = row
        .get("work_week_schedule")
        .and_then(Value::as_str)
        .unwrap_or("mon_fri")
        .to_string();
    let default_days = match schedule.as_str() {
        "sun_thu" => vec![6, 0, 1, 2, 3],
        "sun_fri" => vec![6, 0, 1, 2, 3, 4],
        "mon_sat" => vec![0, 1, 2, 3, 4, 5],
        _ => vec![0, 1, 2, 3, 4],
    };
    let work_days_of_week = parse_work_days_json(row.get("work_days_json"), &default_days);
    let week_start_day = row
        .get("week_start_day")
        .and_then(Value::as_u64)
        .and_then(|d| u32::try_from(d).ok())
        .filter(|d| *d == 0 || *d == 6)
        .unwrap_or(if schedule.starts_with("sun_") { 6 } else { 0 });
    let std_daily = row
        .get("standard_hours_per_day")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v > 0.0 && *v <= 24.0)
        .unwrap_or(8.0);
    let std_weekly = row
        .get("standard_hours_per_week")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v > 0.0 && *v <= 168.0)
        .unwrap_or(((work_days_of_week.len() as f64) * std_daily).max(std_daily));
    let overtime_mode = match row
        .get("overtime_calculation_mode")
        .and_then(Value::as_str)
        .unwrap_or("daily")
    {
        "weekly" => "weekly".to_string(),
        "both" => "both".to_string(),
        _ => "daily".to_string(),
    };
    let half_day_threshold = row
        .get("half_day_hours_threshold")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v > 0.0 && *v <= std_daily)
        .unwrap_or((std_daily / 2.0).max(0.5));
    let ot_multiplier = row
        .get("overtime_multiplier")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v >= 1.0 && *v <= 5.0)
        .unwrap_or(1.5);
    let weekend_ot_multiplier = row
        .get("weekend_overtime_multiplier")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v >= 1.0 && *v <= 5.0)
        .unwrap_or(ot_multiplier);
    let max_daily = row
        .get("max_hours_per_day")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v > 0.0 && *v <= 24.0)
        .unwrap_or(24.0);
    let max_weekly = row
        .get("max_hours_per_week")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v >= 0.0 && *v <= 168.0)
        .unwrap_or(0.0);
    let max_enforcement = match row
        .get("max_hours_enforcement")
        .and_then(Value::as_str)
        .unwrap_or("hard_block")
    {
        "admin_override" => "admin_override".to_string(),
        _ => "hard_block".to_string(),
    };
    let as_bool = |key: &str, default: bool| match row.get(key) {
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_i64().unwrap_or(if default { 1 } else { 0 }) != 0,
        _ => default,
    };

    OrgPolicyVersion {
        id: row.get("id").and_then(Value::as_i64).unwrap_or(0),
        version_number: row
            .get("version_number")
            .and_then(Value::as_i64)
            .unwrap_or(1),
        status: row
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("ACTIVE")
            .to_string(),
        effective_from: row
            .get("effective_from")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        effective_to: row
            .get("effective_to")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        policy: OrgWorkforcePolicy {
            work_week_schedule: schedule,
            week_start_day,
            work_days_of_week,
            std_daily,
            std_weekly,
            max_daily,
            max_weekly,
            max_enforcement,
            allow_rest_day_logging: as_bool("allow_rest_day_logging", true),
            overtime_mode,
            ot_multiplier,
            weekend_ot_multiplier,
            half_day_threshold,
            team_lead_approval: as_bool("team_lead_approval", false),
            require_timesheet_approval_for_payroll: as_bool(
                "require_timesheet_approval_for_payroll",
                false,
            ),
        },
        source: row
            .get("source")
            .and_then(Value::as_str)
            .unwrap_or("owner_update")
            .to_string(),
        notes: row
            .get("notes")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        updated_at: row
            .get("updated_at")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
    }
}

pub fn shape_org_policy_version(v: &OrgPolicyVersion, org_today: &str) -> Value {
    let lifecycle = if v.status == "SUPERSEDED" {
        "SUPERSEDED"
    } else if v.status != "ACTIVE" {
        "CANCELLED"
    } else if v.effective_from.as_str() > org_today {
        "SCHEDULED"
    } else if v.effective_to.as_deref().is_some_and(|end| end < org_today) {
        "SUPERSEDED"
    } else {
        "ACTIVE"
    };
    json!({
        "id": v.id,
        "version_number": v.version_number,
        "status": v.status,
        "lifecycle": lifecycle,
        "effective_from": v.effective_from,
        "effective_to": v.effective_to,
        "work_week_schedule": v.policy.work_week_schedule,
        "week_start_day": v.policy.week_start_day,
        "work_days_of_week": v.policy.work_days_of_week,
        "standard_hours_per_day": v.policy.std_daily,
        "standard_hours_per_week": v.policy.std_weekly,
        "overtime_calculation_mode": v.policy.overtime_mode,
        "half_day_hours_threshold": v.policy.half_day_threshold,
        "overtime_multiplier": v.policy.ot_multiplier,
        "weekend_overtime_multiplier": v.policy.weekend_ot_multiplier,
        "max_hours_per_day": v.policy.max_daily,
        "max_hours_per_week": v.policy.max_weekly,
        "max_hours_enforcement": v.policy.max_enforcement,
        "allow_rest_day_logging": v.policy.allow_rest_day_logging,
        "team_lead_approval": v.policy.team_lead_approval,
        "require_timesheet_approval_for_payroll": v.policy.require_timesheet_approval_for_payroll,
        "source": v.source,
        "notes": v.notes,
        "updated_at": v.updated_at,
    })
}

async fn load_org_meta_policy(
    db: &Connection,
    org_id: i64,
) -> Result<OrgWorkforcePolicy, AppError> {
    let mut rows = db
        .query(
            "SELECT meta_json FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let raw_meta = match rows.next().await? {
        Some(r) => {
            let s: Option<String> = r.get(0).ok();
            s.map(Value::String)
        }
        None => None,
    };
    while rows.next().await?.is_some() {}
    Ok(policy_from_meta_json(raw_meta.as_ref()))
}

pub async fn org_policy_initialized(db: &Connection, org_id: i64) -> Result<bool, AppError> {
    if !table_exists(db, "org_workforce_policies").await? {
        return Ok(false);
    }
    let mut rows = db
        .query(
            "SELECT 1 FROM org_workforce_policies WHERE org_id = ? LIMIT 1",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let found = rows.next().await?.is_some();
    while rows.next().await?.is_some() {}
    Ok(found)
}

/// Lightweight list of active/open/locked payroll period windows ending on or after `as_of_date`
/// for owner D3 split-period warnings. Returns `(rows, truncated)` capped at 50 rows with zero
/// salary/rate/aggregate queries.
pub async fn list_open_payroll_periods(
    db: &Connection,
    org_id: i64,
    as_of_date: &str,
) -> Result<(Vec<Value>, bool), AppError> {
    if !table_exists(db, "payroll_runs").await? {
        return Ok((vec![], false));
    }
    let has_archived = table_has_column(db, "payroll_runs", "archived_at").await?;
    let sql = if has_archived {
        "SELECT id, run_number, status, period_start, period_end FROM payroll_runs \
         WHERE org_id = ? AND archived_at IS NULL \
           AND status IN ('DRAFT', 'CALCULATED', 'APPROVED', 'PAID') \
           AND period_end >= ? \
         ORDER BY period_start ASC, id ASC LIMIT 51"
    } else {
        "SELECT id, run_number, status, period_start, period_end FROM payroll_runs \
         WHERE org_id = ? \
           AND status IN ('DRAFT', 'CALCULATED', 'APPROVED', 'PAID') \
           AND period_end >= ? \
         ORDER BY period_start ASC, id ASC LIMIT 51"
    };
    let mut rows = db
        .query(
            sql,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(as_of_date.to_string()),
            ],
        )
        .await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(json!({
            "id": r.get::<i64>(0)?,
            "run_number": r.get::<String>(1).unwrap_or_default(),
            "status": r.get::<String>(2).unwrap_or_default(),
            "period_start": r.get::<String>(3).unwrap_or_default(),
            "period_end": r.get::<String>(4).unwrap_or_default(),
        }));
    }
    let truncated = out.len() > 50;
    if truncated {
        out.truncate(50);
    }
    Ok((out, truncated))
}

pub async fn list_org_policy_versions(
    db: &Connection,
    org_id: i64,
) -> Result<Vec<Value>, AppError> {
    let (org_today, _, _) = crate::db::customer_accounts::org_today_with_tz(db, org_id).await?;
    if !table_exists(db, "org_workforce_policies").await? {
        return Ok(vec![]);
    }
    let mut rows = db
        .query(
            "SELECT * FROM org_workforce_policies WHERE org_id = ? \
             ORDER BY effective_from DESC, version_number DESC, id DESC",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        let v = version_from_row(row_to_json(&r)?);
        out.push(shape_org_policy_version(&v, &org_today));
    }
    Ok(out)
}

pub async fn load_active_org_policy_version_for_date(
    db: &Connection,
    org_id: i64,
    as_of_date: &str,
) -> Result<Option<OrgPolicyVersion>, AppError> {
    if !table_exists(db, "org_workforce_policies").await? {
        return Ok(None);
    }
    let mut rows = db
        .query(
            "SELECT * FROM org_workforce_policies \
             WHERE org_id = ? AND status = 'ACTIVE' \
               AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?) \
             ORDER BY effective_from DESC, id DESC LIMIT 1",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(as_of_date.to_string()),
                LibsqlValue::Text(as_of_date.to_string()),
            ],
        )
        .await?;
    let found = match rows.next().await? {
        Some(r) => Some(version_from_row(row_to_json(&r)?)),
        None => None,
    };
    while rows.next().await?.is_some() {}
    Ok(found)
}

/// Returns all ACTIVE org policy versions overlapping `[period_start, period_end]` ordered chronologically.
pub async fn check_period_policy_versions(
    db: &Connection,
    org_id: i64,
    period_start: &str,
    period_end: &str,
) -> Result<Vec<OrgPolicyVersion>, AppError> {
    if !table_exists(db, "org_workforce_policies").await? {
        return Ok(vec![]);
    }
    let mut rows = db
        .query(
            "SELECT * FROM org_workforce_policies \
             WHERE org_id = ? AND status = 'ACTIVE' \
               AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?) \
             ORDER BY effective_from ASC, id ASC",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(period_end.to_string()),
                LibsqlValue::Text(period_start.to_string()),
            ],
        )
        .await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(version_from_row(row_to_json(&r)?));
    }
    Ok(out)
}

/// Blocks backdating org policy or worker compensation/override windows across APPROVED/PAID payroll runs.
pub async fn ensure_no_locked_payroll_overlap(
    db: &Connection,
    org_id: i64,
    employee_id: Option<i64>,
    effective_from: &str,
    effective_to: Option<&str>,
) -> Result<(), AppError> {
    if !table_exists(db, "payroll_runs").await? {
        return Ok(());
    }
    let to_bound = effective_to.filter(|s| !s.is_empty());
    let mut rows = db
        .query(
            "SELECT id, run_number, status, period_start, period_end, employee_ids_json \
             FROM payroll_runs \
             WHERE org_id = ? AND status IN ('APPROVED', 'PAID') \
               AND period_end >= ? AND (? IS NULL OR period_start <= ?) \
             ORDER BY period_start ASC, id ASC",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(effective_from.to_string()),
                to_bound
                    .map(|s| LibsqlValue::Text(s.to_string()))
                    .unwrap_or(LibsqlValue::Null),
                to_bound
                    .map(|s| LibsqlValue::Text(s.to_string()))
                    .unwrap_or(LibsqlValue::Null),
            ],
        )
        .await?;
    let mut conflict: Option<String> = None;
    while let Some(r) = rows.next().await? {
        let run_num = r.get::<String>(1).unwrap_or_default();
        let status = r.get::<String>(2).unwrap_or_default();
        let ps = r.get::<String>(3).unwrap_or_default();
        let pe = r.get::<String>(4).unwrap_or_default();
        let raw_scope = r.get::<Option<String>>(5).ok().flatten();
        let covers = match employee_id {
            None => true,
            Some(eid) => {
                let scope_val = raw_scope.map(Value::String);
                match crate::db::payroll::decode_stored_employee_ids(scope_val.as_ref()) {
                    Ok(None) => true,
                    Ok(Some(ids)) => ids.contains(&eid),
                    // Fail closed if a locked run's employee scope cannot be decoded.
                    Err(_) => true,
                }
            }
        };
        if covers {
            conflict = Some(format!(
                "Cannot change policy or compensation dates overlapping {status} payroll run {run_num} ({ps} to {pe}). Existing approved or paid payroll is locked and cannot be retroactively altered."
            ));
            break;
        }
    }
    while rows.next().await?.is_some() {}
    if let Some(msg) = conflict {
        return Err(AppError::Conflict(msg));
    }
    Ok(())
}

fn compute_policy_token(parts: &Value) -> String {
    let mut hasher = Sha256::new();
    hasher.update(parts.to_string().as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(16);
    for b in &digest[..8] {
        hex.push_str(&format!("{b:02x}"));
    }
    hex
}

pub fn resolved_to_org_policy(r: &ResolvedWorkforcePolicy) -> OrgWorkforcePolicy {
    OrgWorkforcePolicy {
        work_week_schedule: r.workweek.schedule.clone(),
        week_start_day: r.workweek.week_start_day,
        work_days_of_week: r.workweek.work_days_of_week.clone(),
        std_daily: r.working_hours.standard_hours_per_day,
        std_weekly: r.working_hours.standard_hours_per_week,
        max_daily: r.safety_limits.max_daily,
        max_weekly: r.safety_limits.max_weekly,
        max_enforcement: r.safety_limits.max_enforcement.clone(),
        allow_rest_day_logging: r.safety_limits.allow_rest_day_logging,
        overtime_mode: r.working_hours.overtime_calculation_mode.clone(),
        ot_multiplier: r
            .overtime_rates
            .as_ref()
            .map(|o| o.overtime_multiplier)
            .unwrap_or(1.5),
        weekend_ot_multiplier: r
            .overtime_rates
            .as_ref()
            .map(|o| o.weekend_overtime_multiplier)
            .unwrap_or(1.5),
        half_day_threshold: r.working_hours.half_day_hours_threshold,
        team_lead_approval: r.approvals.team_lead_approval,
        require_timesheet_approval_for_payroll: r.approvals.require_timesheet_approval_for_payroll,
    }
}

/// One server-owned, date-specific effective-policy resolver.
/// When `include_compensation_fields` is false (member/viewer/employee), `overtime_rates` and
/// `compensation_id` are omitted completely so zero salary/rate/multiplier data is disclosed.
pub async fn resolve_workforce_policy(
    db: &Connection,
    org_id: i64,
    employee_id: Option<i64>,
    as_of_date: &str,
    include_compensation_fields: bool,
) -> Result<ResolvedWorkforcePolicy, AppError> {
    let _ = parse_ymd(as_of_date, "date")?;
    let (org_today, timezone, timezone_valid) =
        crate::db::customer_accounts::org_today_with_tz(db, org_id).await?;
    let mut warnings: Vec<PolicyWarning> = Vec::new();
    if !timezone_valid {
        warnings.push(PolicyWarning {
            code: "INVALID_TIMEZONE_FALLBACK_UTC".to_string(),
            message:
                "Organization timezone is missing or invalid; UTC is used as the calendar basis."
                    .to_string(),
        });
    }

    let policy_initialized = org_policy_initialized(db, org_id).await?;
    let org_version = load_active_org_policy_version_for_date(db, org_id, as_of_date).await?;
    let (
        org_policy,
        org_version_id,
        org_version_num,
        org_eff_from,
        org_eff_to,
        org_updated_at,
        org_source,
    ) = if let Some(ref v) = org_version {
        (
            v.policy.clone(),
            Some(v.id),
            Some(v.version_number),
            v.effective_from.clone(),
            v.effective_to.clone(),
            v.updated_at.clone(),
            "ORG_POLICY".to_string(),
        )
    } else {
        let p = load_org_meta_policy(db, org_id).await?;
        let msg = if policy_initialized {
            "No versioned business default covers this earlier date; current workspace settings are used as fallback."
        } else {
            "Policy history is not initialized for this organization yet; current workspace settings are used as fallback until an owner or admin runs initialization."
        };
        warnings.push(PolicyWarning {
            code: "LEGACY_ORG_SETTINGS_FALLBACK".to_string(),
            message: msg.to_string(),
        });
        (
            p,
            None,
            None,
            "1970-01-01".to_string(),
            None,
            String::new(),
            "LEGACY_FALLBACK".to_string(),
        )
    };

    // Load effective worker compensation row (preserves archived rows covering past dates; excludes CANCELLED).
    let mut comp_row: Option<Value> = None;
    if let Some(eid) = employee_id {
        let mut stmt_rows = db
            .query(
                "SELECT * FROM employee_compensation \
                 WHERE org_id = ? AND employee_id = ? \
                   AND (status IS NULL OR UPPER(status) != 'CANCELLED') \
                   AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?) \
                 ORDER BY effective_from DESC, id DESC LIMIT 1",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(eid),
                    LibsqlValue::Text(as_of_date.to_string()),
                    LibsqlValue::Text(as_of_date.to_string()),
                ],
            )
            .await?;
        if let Some(r) = stmt_rows.next().await? {
            comp_row = Some(row_to_json(&r)?);
        }
        while stmt_rows.next().await?.is_some() {}
    }

    let (
        comp_id,
        wh_basis,
        wh_daily,
        wh_weekly,
        wh_ot_mode,
        wh_half_day,
        wh_from,
        wh_to,
        wh_reason,
        ot_basis,
        ot_mult,
        ot_weekend_mult,
        ot_fixed_minor,
        ot_sunday_mult,
        ot_from,
        ot_to,
    ) = if let Some(ref c) = comp_row {
        let cid = c.get("id").and_then(Value::as_i64);
        let c_from = c
            .get("effective_from")
            .and_then(Value::as_str)
            .unwrap_or(&org_eff_from)
            .to_string();
        let c_to = c
            .get("effective_to")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let explicit_wh_basis =
            normalize_policy_basis(c.get("working_hours_basis").and_then(Value::as_str));
        let explicit_ot_basis =
            normalize_policy_basis(c.get("overtime_rates_basis").and_then(Value::as_str));
        // Unclassified legacy rows remain LEGACY_PINNED — never inferred from 40h or matching defaults.
        let resolved_wh_basis = explicit_wh_basis.unwrap_or(BASIS_LEGACY_PINNED);
        let resolved_ot_basis = explicit_ot_basis.unwrap_or(BASIS_LEGACY_PINNED);
        let reason = c
            .get("policy_reason")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let c_daily = c
            .get("standard_hours_per_day")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v > 0.0 && *v <= 24.0);
        let c_weekly = c
            .get("standard_hours_per_week")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v > 0.0 && *v <= 168.0);
        let c_ot_mode = c
            .get("overtime_calculation_mode")
            .and_then(Value::as_str)
            .filter(|s| matches!(*s, "daily" | "weekly" | "both"))
            .map(str::to_string);
        let c_half_day = c
            .get("half_day_hours_threshold")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v > 0.0);

        let mut sched_row: Option<Value> = None;
        if resolved_wh_basis == BASIS_INHERIT_ORG
            && let Some(sid) = c.get("schedule_id").and_then(Value::as_i64)
            && table_exists(db, "org_schedules").await?
        {
            if table_exists(db, "org_schedule_versions").await? {
                let mut sv_rows = db
                    .query(
                        "SELECT * FROM org_schedule_versions \
                         WHERE org_id = ? AND schedule_id = ? AND status != 'CANCELLED' \
                           AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?) \
                         ORDER BY effective_from DESC, version_number DESC, id DESC LIMIT 1",
                        [
                            LibsqlValue::Integer(org_id),
                            LibsqlValue::Integer(sid),
                            LibsqlValue::Text(as_of_date.to_string()),
                            LibsqlValue::Text(as_of_date.to_string()),
                        ],
                    )
                    .await?;
                if let Some(sr) = sv_rows.next().await? {
                    sched_row = Some(row_to_json(&sr)?);
                }
                while sv_rows.next().await?.is_some() {}
            }
            if sched_row.is_none() {
                let mut s_rows = db
                    .query(
                        "SELECT * FROM org_schedules WHERE id = ? AND org_id = ?",
                        [LibsqlValue::Integer(sid), LibsqlValue::Integer(org_id)],
                    )
                    .await?;
                if let Some(sr) = s_rows.next().await? {
                    sched_row = Some(row_to_json(&sr)?);
                }
                while s_rows.next().await?.is_some() {}
            }
        }

        let (daily, weekly, ot_mode, half_day, eff_from, eff_to) = match resolved_wh_basis {
            BASIS_INHERIT_ORG => {
                if let Some(ref sr) = sched_row {
                    let sd = sr
                        .get("standard_hours_per_day")
                        .and_then(Value::as_f64)
                        .unwrap_or(org_policy.std_daily);
                    let sw = sr
                        .get("standard_hours_per_week")
                        .and_then(Value::as_f64)
                        .unwrap_or(org_policy.std_weekly);
                    let sm = sr
                        .get("overtime_calculation_mode")
                        .and_then(Value::as_str)
                        .unwrap_or(&org_policy.overtime_mode)
                        .to_string();
                    let sh = sr
                        .get("half_day_hours_threshold")
                        .and_then(Value::as_f64)
                        .unwrap_or(org_policy.half_day_threshold);
                    (sd, sw, sm, sh, c_from.clone(), c_to.clone())
                } else {
                    (
                        org_policy.std_daily,
                        org_policy.std_weekly,
                        org_policy.overtime_mode.clone(),
                        org_policy.half_day_threshold,
                        org_eff_from.clone(),
                        org_eff_to.clone(),
                    )
                }
            }
            BASIS_OVERRIDE => {
                let d = c_daily.unwrap_or(org_policy.std_daily);
                let w = c_weekly.unwrap_or(org_policy.std_weekly);
                let m = c_ot_mode.unwrap_or_else(|| org_policy.overtime_mode.clone());
                let h = c_half_day
                    .filter(|v| *v <= d)
                    .unwrap_or_else(|| (d / 2.0).max(0.5));
                (d, w, m, h, c_from.clone(), c_to.clone())
            }
            _ => {
                let d = c_daily.unwrap_or(org_policy.std_daily);
                let w = c_weekly.unwrap_or(org_policy.std_weekly);
                let m = c_ot_mode.unwrap_or_else(|| org_policy.overtime_mode.clone());
                let h = c_half_day
                    .filter(|v| *v <= d)
                    .unwrap_or_else(|| (d / 2.0).max(0.5));
                warnings.push(PolicyWarning {
                    code: "LEGACY_POLICY_REVIEW".to_string(),
                    message: "This worker uses a legacy pinned working-hours arrangement saved before business-default tracking. Review it before switching to business defaults.".to_string(),
                });
                (d, w, m, h, c_from.clone(), c_to.clone())
            }
        };

        let c_meta = match c.get("meta_json") {
            Some(Value::Object(m)) => m.clone(),
            Some(Value::String(s)) => {
                serde_json::from_str::<serde_json::Map<String, Value>>(s).unwrap_or_default()
            }
            _ => serde_json::Map::new(),
        };
        let c_ot_mult = c
            .get("overtime_multiplier")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v >= 1.0 && *v <= 5.0);
        let c_weekend_mult = c
            .get("weekend_overtime_multiplier")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v >= 1.0 && *v <= 5.0);
        let c_ot_fixed = c
            .get("overtime_rate_minor")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let c_sun = c_meta
            .get("sunday_multiplier")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v > 0.0);

        let (rm, rw, rf, rs, r_from, r_to) = match resolved_ot_basis {
            BASIS_INHERIT_ORG => (
                org_policy.ot_multiplier,
                org_policy.weekend_ot_multiplier,
                0,
                None,
                org_eff_from.clone(),
                org_eff_to.clone(),
            ),
            _ => (
                c_ot_mult.unwrap_or(org_policy.ot_multiplier),
                c_weekend_mult.unwrap_or(org_policy.weekend_ot_multiplier),
                c_ot_fixed,
                c_sun,
                c_from,
                c_to,
            ),
        };

        (
            cid,
            resolved_wh_basis.to_string(),
            daily,
            weekly,
            ot_mode,
            half_day,
            eff_from,
            eff_to,
            reason,
            resolved_ot_basis.to_string(),
            rm,
            rw,
            rf,
            rs,
            r_from,
            r_to,
        )
    } else {
        let source = if org_version.is_some() {
            BASIS_INHERIT_ORG
        } else {
            "MISSING_FALLBACK"
        };
        if employee_id.is_some() && org_version.is_none() {
            warnings.push(PolicyWarning {
                code: "MISSING_COMPENSATION_POLICY".to_string(),
                message: "No compensation agreement applies on this date; workspace defaults are used for working hours.".to_string(),
            });
        }
        (
            None,
            source.to_string(),
            org_policy.std_daily,
            org_policy.std_weekly,
            org_policy.overtime_mode.clone(),
            org_policy.half_day_threshold,
            org_eff_from.clone(),
            org_eff_to.clone(),
            None,
            BASIS_INHERIT_ORG.to_string(),
            org_policy.ot_multiplier,
            org_policy.weekend_ot_multiplier,
            0,
            None,
            org_eff_from.clone(),
            org_eff_to.clone(),
        )
    };

    if (org_policy.work_days_of_week.len() as f64) * wh_daily > wh_weekly + 1e-6 {
        warnings.push(PolicyWarning {
            code: "SCHEDULED_DAYS_EXCEED_WEEKLY_THRESHOLD".to_string(),
            message: format!(
                "Scheduled workdays ({} × {:.2}h) exceed the {:.2}h weekly regular threshold; additional hours count as overtime under weekly/combined modes.",
                org_policy.work_days_of_week.len(),
                wh_daily,
                wh_weekly
            ),
        });
    }
    if wh_daily > org_policy.max_daily + 1e-6
        || (org_policy.max_weekly > 0.0 && wh_weekly > org_policy.max_weekly + 1e-6)
    {
        warnings.push(PolicyWarning {
            code: "OVERRIDE_EXCEEDS_ORG_CAP".to_string(),
            message: "Effective standard hours exceed the organization safety cap. Review this arrangement.".to_string(),
        });
    }

    let source_label = match wh_basis.as_str() {
        BASIS_INHERIT_ORG => Some(match org_version_num {
            Some(n) => format!("Business default · v{n}"),
            None if !policy_initialized => "Workspace fallback (uninitialized)".to_string(),
            None => "Workspace fallback (pre-history date)".to_string(),
        }),
        BASIS_OVERRIDE => Some(format!("Worker schedule · since {wh_from}")),
        BASIS_LEGACY_PINNED => Some("Legacy schedule".to_string()),
        _ if !policy_initialized => Some("Workspace fallback (uninitialized)".to_string()),
        _ => Some("Workspace fallback".to_string()),
    };

    // Token excludes all salary/rate/component fields so it is safe to expose to time-entry roles.
    let token_input = json!({
        "org_id": org_id,
        "employee_id": employee_id,
        "policy_initialized": policy_initialized,
        "org_policy_version_id": org_version_id,
        "org_updated_at": org_updated_at,
        "comp_id": comp_id,
        "wh_basis": wh_basis,
        "wh_daily": wh_daily,
        "wh_weekly": wh_weekly,
        "wh_ot_mode": wh_ot_mode,
        "wh_half_day": wh_half_day,
        "week_start_day": org_policy.week_start_day,
        "work_days": org_policy.work_days_of_week,
        "max_daily": org_policy.max_daily,
        "max_weekly": org_policy.max_weekly,
        "max_enforcement": org_policy.max_enforcement,
        "allow_rest_day_logging": org_policy.allow_rest_day_logging,
    });
    let policy_token = compute_policy_token(&token_input);

    Ok(ResolvedWorkforcePolicy {
        org_id,
        employee_id,
        as_of_date: as_of_date.to_string(),
        org_today,
        timezone,
        timezone_valid,
        policy_initialized,
        policy_token,
        org_policy_version_id: org_version_id,
        org_policy_version_number: org_version_num,
        compensation_id: if include_compensation_fields {
            comp_id
        } else {
            None
        },
        effective_window: EffectiveWindow {
            from: wh_from.clone(),
            to: wh_to.clone(),
        },
        workweek: ResolvedWorkweek {
            schedule: org_policy.work_week_schedule,
            week_start_day: org_policy.week_start_day,
            work_days_of_week: org_policy.work_days_of_week,
            source: org_source,
        },
        safety_limits: ResolvedSafetyLimits {
            max_daily: org_policy.max_daily,
            max_weekly: org_policy.max_weekly,
            max_enforcement: org_policy.max_enforcement,
            allow_rest_day_logging: org_policy.allow_rest_day_logging,
            source: "ORG_POLICY".to_string(),
        },
        approvals: ResolvedApprovals {
            team_lead_approval: org_policy.team_lead_approval,
            require_timesheet_approval_for_payroll: org_policy
                .require_timesheet_approval_for_payroll,
        },
        working_hours: ResolvedWorkingHours {
            standard_hours_per_day: wh_daily,
            standard_hours_per_week: wh_weekly,
            overtime_calculation_mode: wh_ot_mode,
            half_day_hours_threshold: wh_half_day,
            source: wh_basis,
            source_label,
            effective_from: wh_from,
            effective_to: wh_to,
            policy_reason: wh_reason,
        },
        overtime_rates: if include_compensation_fields {
            Some(ResolvedOvertimeRates {
                overtime_multiplier: ot_mult,
                weekend_overtime_multiplier: ot_weekend_mult,
                overtime_rate_minor: ot_fixed_minor,
                sunday_multiplier: ot_sunday_mult,
                source: ot_basis,
                effective_from: ot_from,
                effective_to: ot_to,
            })
        } else {
            None
        },
        warnings,
    })
}

async fn earliest_org_seed_date(db: &Connection, org_id: i64, fallback: &str) -> String {
    let mut best = fallback.to_string();
    for sql in [
        "SELECT MIN(work_date) FROM timesheets WHERE org_id = ? AND work_date IS NOT NULL AND work_date != ''",
        "SELECT MIN(joining_date) FROM employees WHERE org_id = ? AND joining_date IS NOT NULL AND joining_date != ''",
        "SELECT substr(created_at, 1, 10) FROM orgs WHERE id = ? AND created_at IS NOT NULL",
    ] {
        if let Ok(mut rows) = db.query(sql, [LibsqlValue::Integer(org_id)]).await
            && let Ok(Some(r)) = rows.next().await
            && let Ok(Some(d)) = r.get::<Option<String>>(0)
            && d.len() == 10
            && NaiveDate::parse_from_str(&d, "%Y-%m-%d").is_ok()
            && d < best
        {
            best = d;
        }
    }
    best
}

async fn seed_initial_org_policy_if_missing(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
) -> Result<Option<OrgPolicyVersion>, AppError> {
    if !table_exists(db, "org_workforce_policies").await? {
        return Ok(None);
    }
    let mut count_rows = db
        .query(
            "SELECT COUNT(*) FROM org_workforce_policies WHERE org_id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let count: i64 = count_rows
        .next()
        .await?
        .and_then(|r| r.get(0).ok())
        .unwrap_or(0);
    while count_rows.next().await?.is_some() {}
    if count > 0 {
        return Ok(None);
    }
    let org_today = crate::db::customer_accounts::org_today(db, org_id).await?;
    let seed_from = earliest_org_seed_date(db, org_id, &org_today).await;
    let p = load_org_meta_policy(db, org_id).await?;
    let work_days_json =
        serde_json::to_string(&p.work_days_of_week).unwrap_or_else(|_| "[0,1,2,3,4]".to_string());
    db.execute(
        "INSERT INTO org_workforce_policies ( \
            org_id, version_number, status, effective_from, effective_to, \
            work_week_schedule, week_start_day, work_days_json, \
            standard_hours_per_day, standard_hours_per_week, overtime_calculation_mode, \
            half_day_hours_threshold, overtime_multiplier, weekend_overtime_multiplier, \
            max_hours_per_day, max_hours_per_week, max_hours_enforcement, \
            allow_rest_day_logging, team_lead_approval, require_timesheet_approval_for_payroll, \
            source, notes, created_by_user_id \
        ) VALUES (?, 1, 'ACTIVE', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'backfill_from_org_meta', 'Seeded from existing organization settings', ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(seed_from),
            LibsqlValue::Text(p.work_week_schedule),
            LibsqlValue::Integer(p.week_start_day as i64),
            LibsqlValue::Text(work_days_json),
            LibsqlValue::Real(p.std_daily),
            LibsqlValue::Real(p.std_weekly),
            LibsqlValue::Text(p.overtime_mode),
            LibsqlValue::Real(p.half_day_threshold),
            LibsqlValue::Real(p.ot_multiplier),
            LibsqlValue::Real(p.weekend_ot_multiplier),
            LibsqlValue::Real(p.max_daily),
            LibsqlValue::Real(p.max_weekly),
            LibsqlValue::Text(p.max_enforcement),
            LibsqlValue::Integer(if p.allow_rest_day_logging { 1 } else { 0 }),
            LibsqlValue::Integer(if p.team_lead_approval { 1 } else { 0 }),
            LibsqlValue::Integer(if p.require_timesheet_approval_for_payroll { 1 } else { 0 }),
            user_id.map(LibsqlValue::Integer).unwrap_or(LibsqlValue::Null),
        ],
    )
    .await?;
    let id = db.last_insert_rowid();
    let mut rows = db
        .query(
            "SELECT * FROM org_workforce_policies WHERE org_id = ? AND id = ?",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(id)],
        )
        .await?;
    let out = match rows.next().await? {
        Some(r) => Some(version_from_row(row_to_json(&r)?)),
        None => None,
    };
    while rows.next().await?.is_some() {}
    Ok(out)
}

/// Returns true when the effective working-hours policy or org policy version varies across
/// `[start_date, end_date]` (used to block single-scalar leave records spanning multiple policies).
pub async fn check_range_policy_variation(
    db: &Connection,
    org_id: i64,
    employee_id: Option<i64>,
    start_date: &str,
    end_date: &str,
) -> Result<bool, AppError> {
    if end_date <= start_date {
        return Ok(false);
    }
    let org_versions = check_period_policy_versions(db, org_id, start_date, end_date).await?;
    if org_versions.len() > 1 {
        return Ok(true);
    }
    if let Some(eid) = employee_id {
        let mut rows = db
            .query(
                "SELECT working_hours_basis, standard_hours_per_day, standard_hours_per_week, \
                        overtime_calculation_mode \
                 FROM employee_compensation \
                 WHERE org_id = ? AND employee_id = ? \
                   AND (status IS NULL OR UPPER(status) != 'CANCELLED') \
                   AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?) \
                 ORDER BY effective_from ASC, id ASC",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(eid),
                    LibsqlValue::Text(end_date.to_string()),
                    LibsqlValue::Text(start_date.to_string()),
                ],
            )
            .await?;
        let mut first: Option<(Option<String>, i64, i64, Option<String>)> = None;
        let mut varies = false;
        while let Some(r) = rows.next().await? {
            let basis = r.get::<Option<String>>(0).ok().flatten();
            let sd = (r.get::<f64>(1).unwrap_or(8.0) * 1000.0).round() as i64;
            let sw = (r.get::<f64>(2).unwrap_or(40.0) * 1000.0).round() as i64;
            let mode = r.get::<Option<String>>(3).ok().flatten();
            let sig = (basis, sd, sw, mode);
            match &first {
                None => first = Some(sig),
                Some(prev) if *prev != sig => {
                    varies = true;
                }
                _ => {}
            }
        }
        if varies {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Idempotent legacy backfill for one organization. Always fails closed when overlapping or
/// invalid-date compensation records exist — never provides a blanket conflict bypass.
/// Never touches timesheets, payslips, or payroll runs, and never converts 40h values to 48h.
/// Call inside an `Immediate` write transaction.
pub async fn backfill_org_workforce_policy(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    if !table_exists(db, "org_workforce_policies").await? {
        return Err(AppError::ServiceUnavailable(
            "Versioned workforce policies require database migration 94.".to_string(),
        ));
    }
    let dry = dry_run_workforce_policy_backfill(db, org_id).await?;
    let overlapping = dry["overlapping_compensation_windows"].clone();
    let invalid_dates = dry["invalid_date_strings_comp_ids"].clone();
    let overlapping_count = overlapping.as_array().map(Vec::len).unwrap_or(0);
    let invalid_date_count = invalid_dates.as_array().map(Vec::len).unwrap_or(0);
    if overlapping_count > 0 || invalid_date_count > 0 {
        return Err(AppError::ConflictDetail(json!({
            "code": "BACKFILL_CONFLICTS",
            "message": "Ambiguous or overlapping compensation records must be resolved before initializing policy history. No records were modified.",
            "overlapping_compensation_windows": overlapping,
            "invalid_date_strings_comp_ids": invalid_dates,
        })));
    }
    let seeded = seed_initial_org_policy_if_missing(db, org_id, user_id).await?;
    let mut comps_marked: i64 = 0;
    if table_has_column(db, "employee_compensation", "working_hours_basis").await? {
        let affected = db
            .execute(
                "UPDATE employee_compensation \
                 SET working_hours_basis = COALESCE(working_hours_basis, 'LEGACY_PINNED'), \
                     overtime_rates_basis = COALESCE(overtime_rates_basis, 'LEGACY_PINNED') \
                 WHERE org_id = ? AND (working_hours_basis IS NULL OR overtime_rates_basis IS NULL)",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        comps_marked = affected as i64;
    }
    let warning_40h_count = dry
        .get("compensations_40h_in_non_40h_org_ids")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    let malformed_payroll_count = dry
        .get("malformed_payroll_employee_ids_json_run_ids")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    emit_event(
        db,
        org_id,
        "workforce_policy.backfill_completed",
        "orgs",
        org_id,
        Some(&json!({
            "org_seeded": seeded.is_some(),
            "compensations_marked_legacy_pinned": comps_marked,
            "warning_40h_in_non_40h_count": warning_40h_count,
            "malformed_payroll_scope_count": malformed_payroll_count,
        })),
        user_id,
    )
    .await?;
    Ok(json!({
        "org_id": org_id,
        "initialized": true,
        "org_seeded": seeded.is_some(),
        "compensations_marked_legacy_pinned": comps_marked,
        "overlapping_count": 0,
        "invalid_date_count": 0,
        "warning_40h_in_non_40h_count": warning_40h_count,
        "malformed_payroll_scope_count": malformed_payroll_count,
    }))
}

/// Read-only dry-run audit report containing counts and record IDs only (zero PII, zero salaries/rates/notes).
pub async fn dry_run_workforce_policy_backfill(
    db: &Connection,
    org_id: i64,
) -> Result<Value, AppError> {
    let has_policy_table = table_exists(db, "org_workforce_policies").await?;
    let mut org_missing_policy = true;
    if has_policy_table {
        let mut rows = db
            .query(
                "SELECT COUNT(*) FROM org_workforce_policies WHERE org_id = ?",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        let count: i64 = rows.next().await?.and_then(|r| r.get(0).ok()).unwrap_or(0);
        org_missing_policy = count == 0;
        while rows.next().await?.is_some() {}
    }
    let org_policy = load_org_meta_policy(db, org_id).await?;
    let mut comp_rows = db
        .query(
            "SELECT id, employee_id, pay_type, effective_from, effective_to, \
                    standard_hours_per_day, standard_hours_per_week, status, archived_at \
             FROM employee_compensation WHERE org_id = ? ORDER BY employee_id ASC, effective_from ASC, id ASC",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let mut by_emp: BTreeMap<i64, Vec<(i64, String, Option<String>, f64, f64, String)>> =
        BTreeMap::new();
    let mut compensations_total: i64 = 0;
    let mut comp_40h_in_non_40h_org_ids: Vec<i64> = Vec::new();
    let mut invalid_date_comp_ids: Vec<i64> = Vec::new();
    let mut std_hours_exceeding_org_max_ids: Vec<i64> = Vec::new();
    let mut unimplemented_pay_type_counts: BTreeMap<String, i64> = BTreeMap::new();
    while let Some(r) = comp_rows.next().await? {
        compensations_total += 1;
        let id: i64 = r.get(0)?;
        let eid: i64 = r.get(1)?;
        let pt: String = r.get(2).unwrap_or_default();
        let ef: String = r.get(3).unwrap_or_default();
        let et: Option<String> = r.get(4).ok().flatten();
        let sd: f64 = r.get(5).unwrap_or(8.0);
        let sw: f64 = r.get(6).unwrap_or(40.0);
        let st: String = r.get(7).unwrap_or_default();
        let archived: Option<String> = r.get(8).ok().flatten();
        if !crate::db::employees::is_supported_new_pay_type(&pt) {
            *unimplemented_pay_type_counts
                .entry(pt.trim().to_lowercase())
                .or_insert(0) += 1;
        }
        if (sw - 40.0).abs() <= 1e-6 && (org_policy.std_weekly - 40.0).abs() > 1e-6 {
            comp_40h_in_non_40h_org_ids.push(id);
        }
        if NaiveDate::parse_from_str(ef.trim(), "%Y-%m-%d").is_err()
            || et
                .as_deref()
                .filter(|s| !s.is_empty())
                .is_some_and(|s| NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").is_err())
        {
            invalid_date_comp_ids.push(id);
        }
        if sd > org_policy.max_daily + 1e-6
            || (org_policy.max_weekly > 0.0 && sw > org_policy.max_weekly + 1e-6)
        {
            std_hours_exceeding_org_max_ids.push(id);
        }
        if archived.is_none() && st.to_uppercase() != "CANCELLED" {
            by_emp
                .entry(eid)
                .or_default()
                .push((id, ef, et, sd, sw, st));
        }
    }
    let mut overlapping_pairs: Vec<Value> = Vec::new();
    let mut same_effective_from_duplicate_ids: Vec<i64> = Vec::new();
    for (eid, list) in by_emp {
        for i in 0..list.len() {
            for j in (i + 1)..list.len() {
                let a = &list[i];
                let b = &list[j];
                if ranges_overlap(&a.1, a.2.as_deref(), &b.1, b.2.as_deref()) {
                    overlapping_pairs.push(json!({
                        "employee_id": eid,
                        "comp_ids": [a.0, b.0]
                    }));
                    if a.1 == b.1 {
                        same_effective_from_duplicate_ids.push(a.0);
                        same_effective_from_duplicate_ids.push(b.0);
                    }
                }
            }
        }
    }
    same_effective_from_duplicate_ids.sort_unstable();
    same_effective_from_duplicate_ids.dedup();

    let mut malformed_payroll_run_ids: Vec<i64> = Vec::new();
    if table_exists(db, "payroll_runs").await? {
        let mut pr_rows = db
            .query(
                "SELECT id, employee_ids_json FROM payroll_runs WHERE org_id = ? ORDER BY id ASC",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        while let Some(r) = pr_rows.next().await? {
            let rid: i64 = r.get(0)?;
            let raw = r.get::<Option<String>>(1).ok().flatten().map(Value::String);
            if crate::db::payroll::decode_stored_employee_ids(raw.as_ref()).is_err() {
                malformed_payroll_run_ids.push(rid);
            }
        }
    }

    Ok(json!({
        "org_id": org_id,
        "org_missing_policy": org_missing_policy,
        "compensations_to_mark_legacy_pinned": compensations_total,
        "compensations_40h_in_non_40h_org_ids": comp_40h_in_non_40h_org_ids,
        "overlapping_compensation_windows": overlapping_pairs,
        "same_effective_from_duplicate_ids": same_effective_from_duplicate_ids,
        "invalid_date_strings_comp_ids": invalid_date_comp_ids,
        "std_hours_exceeding_org_max_ids": std_hours_exceeding_org_max_ids,
        "unimplemented_pay_type_counts_by_type": unimplemented_pay_type_counts,
        "malformed_payroll_employee_ids_json_run_ids": malformed_payroll_run_ids,
    }))
}

#[derive(Debug, Clone, Deserialize)]
pub struct SaveOrgPolicyVersionPayload {
    pub effective_from: String,
    #[serde(default)]
    pub work_week_schedule: String,
    #[serde(default)]
    pub week_start_day: Option<u32>,
    #[serde(default)]
    pub work_days_of_week: Option<Vec<u32>>,
    pub standard_hours_per_day: f64,
    pub standard_hours_per_week: f64,
    #[serde(default)]
    pub overtime_calculation_mode: Option<String>,
    #[serde(default)]
    pub half_day_hours_threshold: Option<f64>,
    #[serde(default)]
    pub overtime_multiplier: Option<f64>,
    #[serde(default)]
    pub weekend_overtime_multiplier: Option<f64>,
    #[serde(default)]
    pub max_hours_per_day: Option<f64>,
    #[serde(default)]
    pub max_hours_per_week: Option<f64>,
    #[serde(default)]
    pub max_hours_enforcement: Option<String>,
    #[serde(default)]
    pub allow_rest_day_logging: Option<bool>,
    #[serde(default)]
    pub team_lead_approval: Option<bool>,
    #[serde(default)]
    pub require_timesheet_approval_for_payroll: Option<bool>,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub proration_strategy: Option<String>,
}

pub async fn save_org_workforce_policy_version(
    db: &Connection,
    org_id: i64,
    payload: SaveOrgPolicyVersionPayload,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    if !table_exists(db, "org_workforce_policies").await? {
        return Err(AppError::ServiceUnavailable(
            "Versioned workforce policies require database migration 94.".to_string(),
        ));
    }
    let eff_date = parse_ymd(&payload.effective_from, "effective_from")?;
    let eff_str = eff_date.format("%Y-%m-%d").to_string();
    let (org_today, _, _) = crate::db::customer_accounts::org_today_with_tz(db, org_id).await?;

    let _ = seed_initial_org_policy_if_missing(db, org_id, user_id).await?;
    let base_policy = match load_active_org_policy_version_for_date(db, org_id, &eff_str).await? {
        Some(v) => Some(v),
        None => None,
    };
    let fallback_meta = load_org_meta_policy(db, org_id).await?;
    let prior = base_policy
        .as_ref()
        .map(|v| &v.policy)
        .unwrap_or(&fallback_meta);

    let schedule = {
        let s = payload.work_week_schedule.trim();
        if s.is_empty() {
            prior.work_week_schedule.clone()
        } else if matches!(s, "mon_fri" | "sun_thu" | "mon_sat" | "sun_fri" | "custom") {
            s.to_string()
        } else {
            return Err(AppError::BadRequest(
                "work_week_schedule must be mon_fri, sun_thu, mon_sat, sun_fri, or custom."
                    .to_string(),
            ));
        }
    };
    let week_start_day = payload.week_start_day.unwrap_or(prior.week_start_day);
    if week_start_day != 0 && week_start_day != 6 {
        return Err(AppError::BadRequest(
            "week_start_day must be 0 (Monday) or 6 (Sunday).".to_string(),
        ));
    }

    // D2: block week_start_day transitions that create non-7-day transition weeks until OT semantics are decided.
    if week_start_day != prior.week_start_day {
        return Err(AppError::Conflict(
            "Changing the week start day creates a short or long transition week whose overtime calculation is not yet defined. Keep the current week start day until transition-week rules are approved.".to_string(),
        ));
    }

    // Enforce workweek-boundary effective date without silently snapping.
    if eff_date.weekday().num_days_from_monday() % 7 != prior.week_start_day % 7 {
        let (prev_b, next_b) = nearest_week_boundaries(eff_date, prior.week_start_day);
        let day_label = if prior.week_start_day == 6 {
            "Sunday"
        } else {
            "Monday"
        };
        return Err(AppError::BadRequest(format!(
            "Business default changes must start on a {day_label} workweek boundary. Nearest valid dates are {} or {}.",
            prev_b.format("%Y-%m-%d"),
            next_b.format("%Y-%m-%d")
        )));
    }

    let mut work_days = payload
        .work_days_of_week
        .unwrap_or_else(|| prior.work_days_of_week.clone());
    work_days.retain(|d| *d < 7);
    work_days.sort_unstable();
    work_days.dedup();
    if work_days.is_empty() {
        return Err(AppError::BadRequest(
            "Select at least one working day.".to_string(),
        ));
    }

    let std_daily = payload.standard_hours_per_day;
    let std_weekly = payload.standard_hours_per_week;
    let max_daily = payload.max_hours_per_day.unwrap_or(prior.max_daily);
    let max_weekly = payload.max_hours_per_week.unwrap_or(prior.max_weekly);
    let half_day = payload
        .half_day_hours_threshold
        .unwrap_or((std_daily / 2.0).max(0.5));
    let ot_mult = payload.overtime_multiplier.unwrap_or(prior.ot_multiplier);
    let weekend_ot_mult = payload
        .weekend_overtime_multiplier
        .unwrap_or(prior.weekend_ot_multiplier);
    let ot_mode = payload
        .overtime_calculation_mode
        .as_deref()
        .unwrap_or(prior.overtime_mode.as_str());
    let enforcement = payload
        .max_hours_enforcement
        .as_deref()
        .unwrap_or(prior.max_enforcement.as_str());
    let allow_rest = payload
        .allow_rest_day_logging
        .unwrap_or(prior.allow_rest_day_logging);
    let team_lead = payload
        .team_lead_approval
        .unwrap_or(prior.team_lead_approval);
    let require_appr = payload
        .require_timesheet_approval_for_payroll
        .unwrap_or(prior.require_timesheet_approval_for_payroll);

    if !(std_daily.is_finite() && std_daily > 0.0 && std_daily <= 24.0) {
        return Err(AppError::BadRequest(
            "standard_hours_per_day must be between 0 and 24.".to_string(),
        ));
    }
    if !(std_weekly.is_finite() && std_weekly > 0.0 && std_weekly <= 168.0) {
        return Err(AppError::BadRequest(
            "standard_hours_per_week must be between 0 and 168.".to_string(),
        ));
    }
    if !(max_daily.is_finite() && max_daily > 0.0 && max_daily <= 24.0 && std_daily <= max_daily) {
        return Err(AppError::BadRequest(
            "max_hours_per_day must be between standard_hours_per_day and 24.".to_string(),
        ));
    }
    if !(max_weekly.is_finite()
        && max_weekly >= 0.0
        && max_weekly <= 168.0
        && (max_weekly == 0.0 || std_weekly <= max_weekly))
    {
        return Err(AppError::BadRequest(
            "max_hours_per_week must be 0 (unlimited) or between standard_hours_per_week and 168."
                .to_string(),
        ));
    }
    if !(half_day.is_finite() && half_day > 0.0 && half_day <= std_daily) {
        return Err(AppError::BadRequest(
            "half_day_hours_threshold must be between 0 and standard_hours_per_day.".to_string(),
        ));
    }
    if !(ot_mult.is_finite() && (1.0..=5.0).contains(&ot_mult))
        || !(weekend_ot_mult.is_finite() && (1.0..=5.0).contains(&weekend_ot_mult))
    {
        return Err(AppError::BadRequest(
            "Overtime multipliers must be between 1.0 and 5.0.".to_string(),
        ));
    }
    if !matches!(ot_mode, "daily" | "weekly" | "both") {
        return Err(AppError::BadRequest(
            "overtime_calculation_mode must be daily, weekly, or both.".to_string(),
        ));
    }
    if !matches!(enforcement, "hard_block" | "admin_override") {
        return Err(AppError::BadRequest(
            "max_hours_enforcement must be hard_block or admin_override.".to_string(),
        ));
    }

    ensure_no_locked_payroll_overlap(db, org_id, None, &eff_str, None).await?;

    // Check for overlapping future scheduled versions; never silently overwrite future scheduled versions.
    // Same-day active versions (effective_from == eff_str && eff_str <= org_today) cannot be cancelled,
    // so saving on today's boundary supersedes the same-day version cleanly instead of locking out edits.
    let mut future_rows = db
        .query(
            "SELECT id, version_number, effective_from FROM org_workforce_policies \
             WHERE org_id = ? AND status = 'ACTIVE' AND effective_from >= ? \
             ORDER BY effective_from ASC, id ASC LIMIT 1",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(eff_str.clone()),
            ],
        )
        .await?;
    if let Some(r) = future_rows.next().await? {
        let vnum: i64 = r.get(1)?;
        let f_from: String = r.get(2)?;
        while future_rows.next().await?.is_some() {}
        if f_from > eff_str || eff_str > org_today {
            return Err(AppError::Conflict(format!(
                "Policy version v{vnum} already starts on {f_from}. Cancel that scheduled version before saving a new policy from {eff_str}."
            )));
        }
    }
    while future_rows.next().await?.is_some() {}

    // Determine next sequential version number.
    let mut max_rows = db
        .query(
            "SELECT COALESCE(MAX(version_number), 0) FROM org_workforce_policies WHERE org_id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let next_version = max_rows
        .next()
        .await?
        .and_then(|r| r.get::<i64>(0).ok())
        .unwrap_or(0)
        + 1;
    while max_rows.next().await?.is_some() {}

    // Supersede an active same-day version, or close the immediately preceding active version on `effective_from - 1 day`.
    if let Some(ref prev_v) = base_policy {
        if prev_v.effective_from == eff_str {
            db.execute(
                "UPDATE org_workforce_policies SET status = 'SUPERSEDED', updated_at = datetime('now') \
                 WHERE org_id = ? AND id = ?",
                [LibsqlValue::Integer(org_id), LibsqlValue::Integer(prev_v.id)],
            )
            .await?;
        } else {
            let prev_end = (eff_date - Duration::days(1))
                .format("%Y-%m-%d")
                .to_string();
            db.execute(
                "UPDATE org_workforce_policies SET effective_to = ?, updated_at = datetime('now') \
                 WHERE org_id = ? AND id = ?",
                [
                    LibsqlValue::Text(prev_end),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(prev_v.id),
                ],
            )
            .await?;
        }
    }

    let work_days_json =
        serde_json::to_string(&work_days).unwrap_or_else(|_| "[0,1,2,3,4]".to_string());
    db.execute(
        "INSERT INTO org_workforce_policies ( \
            org_id, version_number, status, effective_from, effective_to, \
            work_week_schedule, week_start_day, work_days_json, \
            standard_hours_per_day, standard_hours_per_week, overtime_calculation_mode, \
            half_day_hours_threshold, overtime_multiplier, weekend_overtime_multiplier, \
            max_hours_per_day, max_hours_per_week, max_hours_enforcement, \
            allow_rest_day_logging, team_lead_approval, require_timesheet_approval_for_payroll, \
            source, notes, created_by_user_id \
        ) VALUES (?, ?, 'ACTIVE', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'owner_update', ?, ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(next_version),
            LibsqlValue::Text(eff_str.clone()),
            LibsqlValue::Text(schedule.clone()),
            LibsqlValue::Integer(week_start_day as i64),
            LibsqlValue::Text(work_days_json),
            LibsqlValue::Real(std_daily),
            LibsqlValue::Real(std_weekly),
            LibsqlValue::Text(ot_mode.to_string()),
            LibsqlValue::Real(half_day),
            LibsqlValue::Real(ot_mult),
            LibsqlValue::Real(weekend_ot_mult),
            LibsqlValue::Real(max_daily),
            LibsqlValue::Real(max_weekly),
            LibsqlValue::Text(enforcement.to_string()),
            LibsqlValue::Integer(if allow_rest { 1 } else { 0 }),
            LibsqlValue::Integer(if team_lead { 1 } else { 0 }),
            LibsqlValue::Integer(if require_appr { 1 } else { 0 }),
            LibsqlValue::Text(payload.notes.trim().to_string()),
            user_id.map(LibsqlValue::Integer).unwrap_or(LibsqlValue::Null),
        ],
    )
    .await?;
    let new_id = db.last_insert_rowid();
    if let Some(ref ps) = payload.proration_strategy
        && table_has_column(db, "org_workforce_policies", "proration_strategy").await?
    {
        let norm_ps = match ps.trim().to_uppercase().as_str() {
            "CALENDAR_DAYS" => "CALENDAR_DAYS",
            "SCHEDULED_WORKING_DAYS" => "SCHEDULED_WORKING_DAYS",
            "FIXED_DIVISOR" => "FIXED_DIVISOR",
            "SCHEDULED_WORKING_HOURS" => "SCHEDULED_WORKING_HOURS",
            _ => "NONE",
        };
        db.execute(
            "UPDATE org_workforce_policies SET proration_strategy = ? WHERE id = ? AND org_id = ?",
            [
                LibsqlValue::Text(norm_ps.to_string()),
                LibsqlValue::Integer(new_id),
                LibsqlValue::Integer(org_id),
            ],
        )
        .await?;
    }

    // Compatibility mirror ONLY (not authoritative for scheduled activation):
    // updated only on save when `effective_from <= org_today` so legacy readers reading
    // `orgs.meta_json` remain safe; authoritative workforce readers query
    // `org_workforce_policies` directly by `as_of_date`.
    if eff_str <= org_today {
        let mut org_rows = db
            .query(
                "SELECT meta_json FROM orgs WHERE id = ?",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        let mut meta_obj = match org_rows.next().await? {
            Some(r) => {
                let s: Option<String> = r.get(0).ok();
                s.and_then(|t| serde_json::from_str::<serde_json::Map<String, Value>>(&t).ok())
                    .unwrap_or_default()
            }
            None => serde_json::Map::new(),
        };
        while org_rows.next().await?.is_some() {}
        meta_obj.insert("work_week_schedule".to_string(), json!(schedule));
        meta_obj.insert("week_start_day".to_string(), json!(week_start_day));
        meta_obj.insert("work_days_of_week".to_string(), json!(work_days));
        meta_obj.insert("standard_hours_per_day".to_string(), json!(std_daily));
        meta_obj.insert("standard_hours_per_week".to_string(), json!(std_weekly));
        meta_obj.insert("overtime_calculation_mode".to_string(), json!(ot_mode));
        meta_obj.insert("half_day_hours_threshold".to_string(), json!(half_day));
        meta_obj.insert("overtime_multiplier".to_string(), json!(ot_mult));
        meta_obj.insert(
            "weekend_overtime_multiplier".to_string(),
            json!(weekend_ot_mult),
        );
        meta_obj.insert("max_hours_per_day".to_string(), json!(max_daily));
        meta_obj.insert("max_hours_per_week".to_string(), json!(max_weekly));
        meta_obj.insert("max_hours_enforcement".to_string(), json!(enforcement));
        meta_obj.insert("allow_rest_day_logging".to_string(), json!(allow_rest));
        meta_obj.insert("team_lead_approval".to_string(), json!(team_lead));
        meta_obj.insert(
            "require_timesheet_approval_for_payroll".to_string(),
            json!(require_appr),
        );
        db.execute(
            "UPDATE orgs SET meta_json = ?, updated_at = datetime('now') WHERE id = ?",
            [
                LibsqlValue::Text(Value::Object(meta_obj).to_string()),
                LibsqlValue::Integer(org_id),
            ],
        )
        .await?;
    }

    // Warn (non-blocking) if pinned/override worker hours exceed lowered org safety caps.
    let mut warnings: Vec<PolicyWarning> = Vec::new();
    let mut cap_rows = db
        .query(
            "SELECT COUNT(*) FROM employee_compensation \
             WHERE org_id = ? AND archived_at IS NULL \
               AND (status IS NULL OR UPPER(status) != 'CANCELLED') \
               AND (effective_to IS NULL OR effective_to >= ?) \
               AND (standard_hours_per_day > ? OR (? > 0 AND standard_hours_per_week > ?))",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(eff_str.clone()),
                LibsqlValue::Real(max_daily),
                LibsqlValue::Real(max_weekly),
                LibsqlValue::Real(max_weekly),
            ],
        )
        .await?;
    let conflict_count: i64 = cap_rows
        .next()
        .await?
        .and_then(|r| r.get(0).ok())
        .unwrap_or(0);
    while cap_rows.next().await?.is_some() {}
    if conflict_count > 0 {
        warnings.push(PolicyWarning {
            code: "OVERRIDE_EXCEEDS_NEW_CAP".to_string(),
            message: format!(
                "{conflict_count} active or scheduled worker agreement(s) exceed the new safety cap and should be reviewed."
            ),
        });
    }

    emit_event(
        db,
        org_id,
        "workforce_policy.version_created",
        "org_workforce_policies",
        new_id,
        Some(&json!({
            "version_number": next_version,
            "effective_from": eff_str,
            "standard_hours_per_day": std_daily,
            "standard_hours_per_week": std_weekly,
            "overtime_calculation_mode": ot_mode,
        })),
        user_id,
    )
    .await?;

    let mut out_rows = db
        .query(
            "SELECT * FROM org_workforce_policies WHERE org_id = ? AND id = ?",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(new_id)],
        )
        .await?;
    let version = version_from_row(row_to_json(
        &out_rows.next().await?.ok_or(AppError::ResourceNotFound)?,
    )?);
    while out_rows.next().await?.is_some() {}
    let mut shaped = shape_org_policy_version(&version, &org_today);
    if let Value::Object(ref mut m) = shaped {
        m.insert("warnings".to_string(), json!(warnings));
    }
    Ok(shaped)
}

pub async fn cancel_org_workforce_policy_version(
    db: &Connection,
    org_id: i64,
    version_id: i64,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    if !table_exists(db, "org_workforce_policies").await? {
        return Err(AppError::ResourceNotFound);
    }
    let existing =
        crate::db::verify_child(db, org_id, "org_workforce_policies", version_id).await?;
    let v = version_from_row(existing);
    if v.status != "ACTIVE" {
        return Err(AppError::Conflict(
            "This policy version is already cancelled.".to_string(),
        ));
    }
    let (org_today, _, _) = crate::db::customer_accounts::org_today_with_tz(db, org_id).await?;
    if v.effective_from <= org_today {
        return Err(AppError::Conflict(
            "Only future scheduled policy versions can be cancelled. Schedule a new effective-dated version instead.".to_string(),
        ));
    }
    let eff_date = parse_ymd(&v.effective_from, "effective_from")?;
    let prev_end = (eff_date - Duration::days(1))
        .format("%Y-%m-%d")
        .to_string();
    db.execute(
        "UPDATE org_workforce_policies SET status = 'CANCELLED', updated_at = datetime('now') \
         WHERE org_id = ? AND id = ?",
        [LibsqlValue::Integer(org_id), LibsqlValue::Integer(v.id)],
    )
    .await?;
    db.execute(
        "UPDATE org_workforce_policies SET effective_to = ?, updated_at = datetime('now') \
         WHERE org_id = ? AND status = 'ACTIVE' AND effective_to = ?",
        [
            v.effective_to
                .clone()
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(prev_end),
        ],
    )
    .await?;
    emit_event(
        db,
        org_id,
        "workforce_policy.version_cancelled",
        "org_workforce_policies",
        v.id,
        Some(&json!({
            "version_number": v.version_number,
            "effective_from": v.effective_from,
        })),
        user_id,
    )
    .await?;
    let mut rows = db
        .query(
            "SELECT * FROM org_workforce_policies WHERE org_id = ? AND id = ?",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(v.id)],
        )
        .await?;
    let updated = version_from_row(row_to_json(
        &rows.next().await?.ok_or(AppError::ResourceNotFound)?,
    )?);
    while rows.next().await?.is_some() {}
    Ok(shape_org_policy_version(&updated, &org_today))
}

pub async fn list_org_schedules(db: &Connection, org_id: i64) -> Result<Vec<Value>, AppError> {
    if !table_exists(db, "org_schedules").await? {
        return Ok(Vec::new());
    }
    let has_arch = table_has_column(db, "org_schedules", "archived_at").await?;
    let sql = if has_arch {
        "SELECT * FROM org_schedules WHERE org_id = ? AND archived_at IS NULL ORDER BY is_default DESC, name COLLATE NOCASE, id ASC"
    } else {
        "SELECT * FROM org_schedules WHERE org_id = ? ORDER BY is_default DESC, name COLLATE NOCASE, id ASC"
    };
    let mut rows = db.query(sql, [LibsqlValue::Integer(org_id)]).await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        let mut val = row_to_json(&r)?;
        if let Value::Object(ref mut m) = val {
            let days = m
                .get("work_days_of_week_json")
                .and_then(Value::as_str)
                .and_then(|s| serde_json::from_str::<Vec<u32>>(s).ok())
                .unwrap_or_else(|| vec![0, 1, 2, 3, 4]);
            m.insert("work_days_of_week".to_string(), json!(days));
            let allow_rest = m
                .get("allow_rest_day_logging")
                .and_then(Value::as_i64)
                .map(|v| v != 0)
                .unwrap_or(true);
            m.insert("allow_rest_day_logging".to_string(), json!(allow_rest));
            let is_def = m
                .get("is_default")
                .and_then(Value::as_i64)
                .map(|v| v != 0)
                .unwrap_or(false);
            m.insert("is_default".to_string(), json!(is_def));
        }
        out.push(val);
    }
    Ok(out)
}

pub async fn save_org_schedule(
    db: &Connection,
    org_id: i64,
    payload: &Value,
    schedule_id: Option<i64>,
) -> Result<Value, AppError> {
    if !table_exists(db, "org_schedules").await? {
        return Err(AppError::ServiceUnavailable(
            "Schedule templates require database migration 96.".into(),
        ));
    }
    let name = payload
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::BadRequest("Schedule name is required.".into()))?;
    let schedule = payload
        .get("work_week_schedule")
        .and_then(Value::as_str)
        .unwrap_or("mon_fri");
    let week_start_day = payload
        .get("week_start_day")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let work_days_json = payload
        .get("work_days_of_week")
        .and_then(Value::as_array)
        .map(|arr| serde_json::to_string(arr).unwrap_or_else(|_| "[0,1,2,3,4]".to_string()))
        .unwrap_or_else(|| "[0,1,2,3,4]".to_string());
    let std_day = payload
        .get("standard_hours_per_day")
        .and_then(Value::as_f64)
        .filter(|v| *v > 0.0)
        .unwrap_or(8.0);
    let std_week = payload
        .get("standard_hours_per_week")
        .and_then(Value::as_f64)
        .filter(|v| *v > 0.0)
        .unwrap_or(40.0);
    let ot_mode = payload
        .get("overtime_calculation_mode")
        .and_then(Value::as_str)
        .unwrap_or("daily");
    let half_day = payload
        .get("half_day_hours_threshold")
        .and_then(Value::as_f64)
        .unwrap_or(std_day / 2.0);
    let ot_mult = payload
        .get("overtime_multiplier")
        .and_then(Value::as_f64)
        .filter(|v| *v >= 1.0)
        .unwrap_or(1.5);
    let weekend_mult = payload
        .get("weekend_overtime_multiplier")
        .and_then(Value::as_f64)
        .filter(|v| *v >= 1.0)
        .unwrap_or(ot_mult);
    let allow_rest = if payload
        .get("allow_rest_day_logging")
        .and_then(Value::as_bool)
        .unwrap_or(true)
    {
        1
    } else {
        0
    };
    let is_default = if payload
        .get("is_default")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        1
    } else {
        0
    };

    let org_today = crate::db::customer_accounts::org_today(db, org_id).await?;
    let eff_from_raw = payload
        .get("effective_from")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&org_today);
    let eff_from_date = parse_ymd(eff_from_raw, "effective_from")?;
    let eff_from = eff_from_date.format("%Y-%m-%d").to_string();

    let final_id = if let Some(sid) = schedule_id {
        let existing = crate::db::verify_child(db, org_id, "org_schedules", sid).await?;
        if existing.get("archived_at").is_some_and(|v| !v.is_null()) {
            return Err(AppError::Conflict(
                "Restore this schedule before editing it.".into(),
            ));
        }
        ensure_no_locked_payroll_overlap(db, org_id, None, &eff_from, None).await?;
        db.execute(
            "UPDATE org_schedules SET name = ?, work_week_schedule = ?, week_start_day = ?, \
             work_days_of_week_json = ?, standard_hours_per_day = ?, standard_hours_per_week = ?, \
             overtime_calculation_mode = ?, half_day_hours_threshold = ?, overtime_multiplier = ?, \
             weekend_overtime_multiplier = ?, allow_rest_day_logging = ?, is_default = ?, \
             updated_at = datetime('now') WHERE id = ? AND org_id = ?",
            [
                LibsqlValue::Text(name.to_string()),
                LibsqlValue::Text(schedule.to_string()),
                LibsqlValue::Integer(week_start_day),
                LibsqlValue::Text(work_days_json.clone()),
                LibsqlValue::Real(std_day),
                LibsqlValue::Real(std_week),
                LibsqlValue::Text(ot_mode.to_string()),
                LibsqlValue::Real(half_day),
                LibsqlValue::Real(ot_mult),
                LibsqlValue::Real(weekend_mult),
                LibsqlValue::Integer(allow_rest),
                LibsqlValue::Integer(is_default),
                LibsqlValue::Integer(sid),
                LibsqlValue::Integer(org_id),
            ],
        )
        .await?;
        sid
    } else {
        let mut rows = db
            .query(
                "INSERT INTO org_schedules (org_id, name, work_week_schedule, week_start_day, \
                 work_days_of_week_json, standard_hours_per_day, standard_hours_per_week, \
                 overtime_calculation_mode, half_day_hours_threshold, overtime_multiplier, \
                 weekend_overtime_multiplier, allow_rest_day_logging, is_default) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Text(name.to_string()),
                    LibsqlValue::Text(schedule.to_string()),
                    LibsqlValue::Integer(week_start_day),
                    LibsqlValue::Text(work_days_json.clone()),
                    LibsqlValue::Real(std_day),
                    LibsqlValue::Real(std_week),
                    LibsqlValue::Text(ot_mode.to_string()),
                    LibsqlValue::Real(half_day),
                    LibsqlValue::Real(ot_mult),
                    LibsqlValue::Real(weekend_mult),
                    LibsqlValue::Integer(allow_rest),
                    LibsqlValue::Integer(is_default),
                ],
            )
            .await?;
        let id = rows
            .next()
            .await?
            .and_then(|r| r.get::<i64>(0).ok())
            .ok_or_else(|| AppError::Internal("Failed to create org schedule".into()))?;
        while rows.next().await?.is_some() {}
        id
    };

    if table_exists(db, "org_schedule_versions").await? {
        let mut max_rows = db
            .query(
                "SELECT COALESCE(MAX(version_number), 0) FROM org_schedule_versions WHERE org_id = ? AND schedule_id = ?",
                [LibsqlValue::Integer(org_id), LibsqlValue::Integer(final_id)],
            )
            .await?;
        let next_ver = max_rows
            .next()
            .await?
            .and_then(|r| r.get::<i64>(0).ok())
            .unwrap_or(0)
            + 1;
        drop(max_rows);
        db.execute(
            "UPDATE org_schedule_versions SET status = 'SUPERSEDED', updated_at = datetime('now') \
             WHERE org_id = ? AND schedule_id = ? AND status = 'ACTIVE' AND effective_from = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(final_id),
                LibsqlValue::Text(eff_from.clone()),
            ],
        )
        .await?;
        let prev_end = (eff_from_date - Duration::days(1))
            .format("%Y-%m-%d")
            .to_string();
        db.execute(
            "UPDATE org_schedule_versions SET effective_to = ?, updated_at = datetime('now') \
             WHERE org_id = ? AND schedule_id = ? AND status = 'ACTIVE' AND effective_from < ? AND (effective_to IS NULL OR effective_to >= ?)",
            [
                LibsqlValue::Text(prev_end),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(final_id),
                LibsqlValue::Text(eff_from.clone()),
                LibsqlValue::Text(eff_from.clone()),
            ],
        )
        .await?;
        db.execute(
            "INSERT INTO org_schedule_versions ( \
                org_id, schedule_id, version_number, status, effective_from, effective_to, \
                work_week_schedule, week_start_day, work_days_of_week_json, \
                standard_hours_per_day, standard_hours_per_week, overtime_calculation_mode, \
                half_day_hours_threshold, overtime_multiplier, weekend_overtime_multiplier, \
                allow_rest_day_logging \
             ) VALUES (?, ?, ?, 'ACTIVE', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(final_id),
                LibsqlValue::Integer(next_ver),
                LibsqlValue::Text(eff_from),
                LibsqlValue::Text(schedule.to_string()),
                LibsqlValue::Integer(week_start_day),
                LibsqlValue::Text(work_days_json),
                LibsqlValue::Real(std_day),
                LibsqlValue::Real(std_week),
                LibsqlValue::Text(ot_mode.to_string()),
                LibsqlValue::Real(half_day),
                LibsqlValue::Real(ot_mult),
                LibsqlValue::Real(weekend_mult),
                LibsqlValue::Integer(allow_rest),
            ],
        )
        .await?;
    }

    let all = list_org_schedules(db, org_id).await?;
    all.into_iter()
        .find(|s| s.get("id").and_then(Value::as_i64) == Some(final_id))
        .ok_or(AppError::ResourceNotFound)
}

pub async fn delete_org_schedule(
    db: &Connection,
    org_id: i64,
    schedule_id: i64,
) -> Result<(), AppError> {
    if !table_exists(db, "org_schedules").await? {
        return Err(AppError::ResourceNotFound);
    }
    crate::db::verify_child(db, org_id, "org_schedules", schedule_id).await?;
    let mut ref_rows = db
        .query(
            "SELECT 1 FROM employee_compensation WHERE org_id = ? AND schedule_id = ? LIMIT 1",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(schedule_id)],
        )
        .await?;
    let is_referenced = ref_rows.next().await?.is_some();
    drop(ref_rows);
    if is_referenced && table_has_column(db, "org_schedules", "archived_at").await? {
        db.execute(
            "UPDATE org_schedules SET archived_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND org_id = ?",
            [LibsqlValue::Integer(schedule_id), LibsqlValue::Integer(org_id)],
        )
        .await?;
        return Ok(());
    }
    db.execute(
        "DELETE FROM org_schedules WHERE id = ? AND org_id = ?",
        [LibsqlValue::Integer(schedule_id), LibsqlValue::Integer(org_id)],
    )
    .await?;
    Ok(())
}
