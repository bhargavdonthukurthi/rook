use chrono::{Datelike, Duration, NaiveDate, Utc};
use std::collections::{HashMap, HashSet};

use libsql::{Connection, TransactionBehavior};
use serde_json::{Value, json};

use crate::db::row::{row_to_json, row_to_json_map};
use crate::db::uow::UnitOfWork;
use crate::error::AppError;

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct OrgWorkforcePolicy {
    pub work_week_schedule: String,
    pub week_start_day: u32,
    pub work_days_of_week: Vec<u32>,
    pub std_daily: f64,
    pub std_weekly: f64,
    pub max_daily: f64,
    pub max_weekly: f64,
    pub max_enforcement: String,
    pub allow_rest_day_logging: bool,
    pub overtime_mode: String,
    pub ot_multiplier: f64,
    pub weekend_ot_multiplier: f64,
    pub half_day_threshold: f64,
    pub team_lead_approval: bool,
    pub require_timesheet_approval_for_payroll: bool,
}

impl Default for OrgWorkforcePolicy {
    fn default() -> Self {
        Self {
            work_week_schedule: "mon_fri".to_string(),
            week_start_day: 0,
            work_days_of_week: vec![0, 1, 2, 3, 4],
            std_daily: 8.0,
            std_weekly: 40.0,
            max_daily: 24.0,
            max_weekly: 0.0,
            max_enforcement: "hard_block".to_string(),
            allow_rest_day_logging: true,
            overtime_mode: "daily".to_string(),
            ot_multiplier: 1.5,
            weekend_ot_multiplier: 1.5,
            half_day_threshold: 4.0,
            team_lead_approval: false,
            require_timesheet_approval_for_payroll: false,
        }
    }
}

impl OrgWorkforcePolicy {
    pub fn is_rest_day(&self, date: NaiveDate) -> bool {
        let wd = date.weekday().num_days_from_monday();
        !self.work_days_of_week.contains(&wd)
    }

    pub fn week_window(&self, date: NaiveDate) -> (NaiveDate, NaiveDate) {
        let wd = i64::from(date.weekday().num_days_from_monday());
        let start_wd = i64::from(self.week_start_day % 7);
        let offset = (wd - start_wd).rem_euclid(7);
        let start = date - Duration::days(offset);
        (start, start + Duration::days(6))
    }

    pub fn snapshot_json(&self) -> Value {
        json!({
            "std_daily": self.std_daily,
            "std_weekly": self.std_weekly,
            "ot_multiplier": self.ot_multiplier,
            "weekend_ot_multiplier": self.weekend_ot_multiplier,
            "overtime_mode": self.overtime_mode,
            "work_week_schedule": self.work_week_schedule,
            "week_start_day": self.week_start_day,
        })
    }
}

fn parse_meta_object(val: Option<&Value>) -> serde_json::Map<String, Value> {
    match val {
        Some(Value::Object(m)) => m.clone(),
        Some(Value::String(s)) => serde_json::from_str::<Value>(s)
            .ok()
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default(),
        _ => serde_json::Map::new(),
    }
}

fn meta_f64(map: &serde_json::Map<String, Value>, key: &str) -> Option<f64> {
    match map.get(key) {
        Some(Value::Number(n)) => n.as_f64().filter(|x| x.is_finite()),
        Some(Value::String(s)) => s.trim().parse::<f64>().ok().filter(|x| x.is_finite()),
        _ => None,
    }
}

fn meta_bool(map: &serde_json::Map<String, Value>, key: &str) -> Option<bool> {
    map.get(key).and_then(|v| v.as_bool())
}

fn preset_work_days(schedule: &str) -> (Vec<u32>, u32) {
    match schedule {
        "sun_thu" => (vec![6, 0, 1, 2, 3], 6),
        "sun_fri" => (vec![6, 0, 1, 2, 3, 4], 6),
        "mon_sat" => (vec![0, 1, 2, 3, 4, 5], 0),
        _ => (vec![0, 1, 2, 3, 4], 0),
    }
}

fn default_schedule_from_meta(meta: &serde_json::Map<String, Value>) -> &'static str {
    let raw = meta
        .get("country")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_uppercase();
    if matches!(
        raw.as_str(),
        "AE" | "ARE" | "UAE" | "UNITED ARAB EMIRATES" | "SA" | "SAU" | "SAUDI ARABIA"
    ) {
        "sun_thu"
    } else if matches!(raw.as_str(), "IN" | "IND" | "INDIA") {
        "mon_sat"
    } else {
        "mon_fri"
    }
}

pub fn policy_from_meta_json(raw_meta: Option<&Value>) -> OrgWorkforcePolicy {
    let meta = parse_meta_object(raw_meta);
    let schedule = meta
        .get("work_week_schedule")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| default_schedule_from_meta(&meta).to_string());

    let (preset_days, preset_start) = preset_work_days(&schedule);
    let work_days_of_week = meta
        .get("work_days_of_week")
        .and_then(|v| v.as_array())
        .map(|arr| {
            let mut days: Vec<u32> = arr
                .iter()
                .filter_map(|x| x.as_u64().and_then(|d| u32::try_from(d).ok()))
                .filter(|d| *d < 7)
                .collect();
            days.sort_unstable();
            days.dedup();
            days
        })
        .filter(|days| !days.is_empty())
        .unwrap_or(preset_days);

    let week_start_day = meta
        .get("week_start_day")
        .and_then(|v| v.as_u64())
        .and_then(|d| u32::try_from(d).ok())
        .filter(|d| *d == 0 || *d == 6)
        .unwrap_or(preset_start);

    let std_daily = meta_f64(&meta, "standard_hours_per_day")
        .filter(|v| *v > 0.0 && *v <= 24.0)
        .unwrap_or(8.0);
    let default_weekly = ((work_days_of_week.len() as f64) * std_daily).max(std_daily);
    let std_weekly = meta_f64(&meta, "standard_hours_per_week")
        .filter(|v| *v > 0.0 && *v <= 168.0)
        .unwrap_or(default_weekly);

    let max_daily = meta_f64(&meta, "max_hours_per_day")
        .filter(|v| *v > 0.0 && *v <= 24.0)
        .unwrap_or(24.0);
    let max_weekly = meta_f64(&meta, "max_hours_per_week")
        .filter(|v| *v >= 0.0 && *v <= 168.0)
        .unwrap_or(0.0);

    let max_enforcement = match meta
        .get("max_hours_enforcement")
        .and_then(|v| v.as_str())
        .unwrap_or("hard_block")
    {
        "admin_override" => "admin_override".to_string(),
        _ => "hard_block".to_string(),
    };

    let allow_rest_day_logging = meta_bool(&meta, "allow_rest_day_logging").unwrap_or(true);
    let overtime_mode = match meta
        .get("overtime_calculation_mode")
        .and_then(|v| v.as_str())
        .unwrap_or("daily")
    {
        "weekly" => "weekly".to_string(),
        "both" => "both".to_string(),
        _ => "daily".to_string(),
    };

    let ot_multiplier = meta_f64(&meta, "overtime_multiplier")
        .filter(|v| *v >= 1.0 && *v <= 5.0)
        .unwrap_or(1.5);
    let weekend_ot_multiplier = meta_f64(&meta, "weekend_overtime_multiplier")
        .filter(|v| *v >= 1.0 && *v <= 5.0)
        .unwrap_or(ot_multiplier);
    let half_day_threshold = meta_f64(&meta, "half_day_hours_threshold")
        .filter(|v| *v > 0.0 && *v <= std_daily)
        .unwrap_or((std_daily / 2.0).max(0.5));

    OrgWorkforcePolicy {
        work_week_schedule: schedule,
        week_start_day,
        work_days_of_week,
        std_daily,
        std_weekly,
        max_daily,
        max_weekly,
        max_enforcement,
        allow_rest_day_logging,
        overtime_mode,
        ot_multiplier,
        weekend_ot_multiplier,
        half_day_threshold,
        team_lead_approval: meta_bool(&meta, "team_lead_approval").unwrap_or(false),
        require_timesheet_approval_for_payroll: meta_bool(
            &meta,
            "require_timesheet_approval_for_payroll",
        )
        .unwrap_or(false),
    }
}

pub async fn load_org_workforce_policy(
    db: &Connection,
    org_id: i64,
) -> Result<OrgWorkforcePolicy, AppError> {
    let mut rows = db
        .query(
            "SELECT meta_json FROM orgs WHERE id = ?",
            [libsql::Value::Integer(org_id)],
        )
        .await?;
    let meta = match rows.next().await? {
        Some(r) => r
            .get::<String>(0)
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok()),
        None => None,
    };
    while rows.next().await?.is_some() {}
    Ok(policy_from_meta_json(meta.as_ref()))
}

pub async fn is_period_locked_by_payroll(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    work_date: &str,
) -> Result<bool, AppError> {
    let mut rows = db
        .query(
            "SELECT 1 FROM payroll_runs pr \
             JOIN payslips ps ON ps.payroll_run_id = pr.id AND ps.org_id = pr.org_id \
             WHERE pr.org_id = ? AND ps.employee_id = ? \
             AND pr.status IN ('APPROVED', 'PAID') \
             AND ps.period_start <= ? AND ps.period_end >= ? LIMIT 1",
            libsql::params![org_id, employee_id, work_date, work_date],
        )
        .await?;
    let locked = rows.next().await?.is_some();
    while rows.next().await?.is_some() {}
    Ok(locked)
}

pub fn is_sunday(work_date: &str) -> bool {
    let s = if work_date.len() >= 10 {
        &work_date[..10]
    } else {
        work_date
    };
    if let Ok(d) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        d.weekday() == chrono::Weekday::Sun
    } else {
        false
    }
}

pub fn sunday_cost_factor(rate_res: &Value, work_date: &str) -> f64 {
    let rate_source = rate_res
        .get("rate_source")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if rate_source != "PAY_AGREEMENT" || !is_sunday(work_date) {
        return 1.0;
    }
    let meta = rate_res.get("meta_json");
    let mult = if let Some(m) = meta {
        if let Some(s) = m.as_str() {
            let parsed: Value = serde_json::from_str(s).unwrap_or(Value::Null);
            parsed
                .get("sunday_multiplier")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0)
        } else {
            m.get("sunday_multiplier")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0)
        }
    } else {
        0.0
    };
    if mult > 0.0 { mult } else { 1.0 }
}

pub async fn resolve_worker_rate(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    work_date: &str,
    project_id: Option<i64>,
    location: Option<&str>,
    role: Option<&str>,
    _pay_basis: Option<&str>,
) -> Result<Value, AppError> {
    let today = Utc::now().format("%Y-%m-%d").to_string();
    let date_str = if work_date.trim().is_empty() {
        &today
    } else {
        work_date
    };

    // 1. Worker + Project rate
    if let Some(pid) = project_id {
        let stmt = db
            .prepare(
                "SELECT * FROM pay_rate_rules WHERE org_id = ? AND employee_id = ? AND project_id = ? \
                 AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?) \
                 ORDER BY effective_from DESC LIMIT 1",
            )
            .await
            ?;
        let mut rows = stmt
            .query([
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(employee_id),
                libsql::Value::Integer(pid),
                libsql::Value::Text(date_str.to_string()),
                libsql::Value::Text(date_str.to_string()),
            ])
            .await?;
        if let Some(r) = rows.next().await? {
            let row_val = row_to_json(&r)?;
            let rate_m = row_val
                .get("rate_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let ot_rate_m = row_val
                .get("overtime_rate_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let curr = row_val
                .get("currency")
                .and_then(|v| v.as_str())
                .unwrap_or("₹");
            return Ok(json!({
                "rate_minor": rate_m,
                "overtime_rate_minor": ot_rate_m,
                "currency": curr,
                "rate_source": "WORKER_PROJECT_OVERRIDE",
                "source": "WORKER_PROJECT_OVERRIDE",
                "rule_used": format!("Project override (project_id={})", pid),
                "rule": format!("Project override (project_id={})", pid),
            }));
        }
    }

    // 2. Worker + Site rate
    if let Some(loc) = location.filter(|s| !s.trim().is_empty()) {
        let stmt = db
            .prepare(
                "SELECT * FROM pay_rate_rules WHERE org_id = ? AND employee_id = ? AND location = ? \
                 AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?) \
                 ORDER BY effective_from DESC LIMIT 1",
            )
            .await
            ?;
        let mut rows = stmt
            .query([
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(employee_id),
                libsql::Value::Text(loc.to_string()),
                libsql::Value::Text(date_str.to_string()),
                libsql::Value::Text(date_str.to_string()),
            ])
            .await?;
        if let Some(r) = rows.next().await? {
            let row_val = row_to_json(&r)?;
            let rate_m = row_val
                .get("rate_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let ot_rate_m = row_val
                .get("overtime_rate_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let curr = row_val
                .get("currency")
                .and_then(|v| v.as_str())
                .unwrap_or("₹");
            return Ok(json!({
                "rate_minor": rate_m,
                "overtime_rate_minor": ot_rate_m,
                "currency": curr,
                "rate_source": "WORKER_SITE_OVERRIDE",
                "source": "WORKER_SITE_OVERRIDE",
                "rule_used": format!("Site override (location={})", loc),
                "rule": format!("Site override (location={})", loc),
            }));
        }
    }

    // 3. Worker Pay Agreement
    let comp =
        crate::db::employees::get_active_compensation(db, org_id, employee_id, Some(date_str))
            .await?;
    if let Some(c) = comp {
        let rate_m = c.get("rate_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let ot_rate_m = c
            .get("overtime_rate_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let curr = c.get("currency").and_then(|v| v.as_str()).unwrap_or("₹");
        let pay_type = c
            .get("pay_type")
            .and_then(|v| v.as_str())
            .unwrap_or("hourly");
        let meta = c.get("meta_json").cloned().unwrap_or(json!({}));
        let std_day = c
            .get("standard_hours_per_day")
            .and_then(|v| v.as_f64())
            .unwrap_or(8.0);
        let std_week = c
            .get("standard_hours_per_week")
            .and_then(|v| v.as_f64())
            .unwrap_or(40.0);
        return Ok(json!({
            "rate_minor": rate_m,
            "overtime_rate_minor": ot_rate_m,
            "currency": curr,
            "rate_source": "PAY_AGREEMENT",
            "source": "PAY_AGREEMENT",
            "rule_used": format!("Pay Agreement ({})", pay_type),
            "rule": format!("Pay Agreement ({})", pay_type),
            "pay_type": pay_type,
            "standard_hours_per_day": std_day,
            "standard_hours_per_week": std_week,
            "meta_json": meta,
        }));
    }

    // 4. Trade / Role rate
    if let Some(r) = role.filter(|s| !s.trim().is_empty()) {
        let stmt = db
            .prepare(
                "SELECT * FROM pay_rate_rules WHERE org_id = ? AND employee_id IS NULL AND role = ? \
                 AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?) \
                 ORDER BY effective_from DESC LIMIT 1",
            )
            .await
            ?;
        let mut rows = stmt
            .query([
                libsql::Value::Integer(org_id),
                libsql::Value::Text(r.to_string()),
                libsql::Value::Text(date_str.to_string()),
                libsql::Value::Text(date_str.to_string()),
            ])
            .await?;
        if let Some(row) = rows.next().await? {
            let row_val = row_to_json(&row)?;
            let rate_m = row_val
                .get("rate_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let ot_rate_m = row_val
                .get("overtime_rate_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let curr = row_val
                .get("currency")
                .and_then(|v| v.as_str())
                .unwrap_or("₹");
            return Ok(json!({
                "rate_minor": rate_m,
                "overtime_rate_minor": ot_rate_m,
                "currency": curr,
                "rate_source": "TRADE_ROLE_RATE",
                "source": "TRADE_ROLE_RATE",
                "rule_used": format!("Role rate (role={})", r),
                "rule": format!("Role rate (role={})", r),
            }));
        }
    }

    // 5. Organization default fallback
    let emp = crate::db::verify_child(db, org_id, "employees", employee_id).await?;
    let sal = emp.get("salary").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let base_m = (sal * 100.0).round() as i64;

    Ok(json!({
        "rate_minor": base_m,
        "overtime_rate_minor": (base_m as f64 * 1.5).round() as i64,
        "currency": "₹",
        "rate_source": "EMPLOYEE_RECORD_SALARY",
        "source": "EMPLOYEE_RECORD_SALARY",
        "rule_used": "Employee profile monthly salary",
        "rule": "Employee profile monthly salary",
        "pay_type": "monthly_salary",
        "standard_hours_per_day": 8.0,
        "standard_hours_per_week": 40.0,
    }))
}

pub struct ResolvedTimesheetRates {
    pub cost_rate_minor: i64,
    pub cost_pay_type: String,
    pub cost_overtime_rate_minor: i64,
    pub billing_rate_minor: i64,
    pub billing_overtime_rate_minor: i64,
    pub regular_hours: f64,
    pub overtime_hours: f64,
    pub cost_amount_minor: i64,
    pub billable_amount_minor: i64,
}

#[allow(clippy::too_many_arguments)]
pub async fn resolve_timesheet_rates_with_policy(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    work_date: &str,
    total_hours: f64,
    regular_hours: Option<f64>,
    overtime_hours: Option<f64>,
    billing_rate_minor: Option<i64>,
    billing_overtime_rate_minor: Option<i64>,
    is_billable: bool,
    project_id: Option<i64>,
    location: Option<&str>,
    policy: &OrgWorkforcePolicy,
    existing_snapshot: Option<&Value>,
) -> Result<ResolvedTimesheetRates, AppError> {
    let emp = crate::db::verify_child(db, org_id, "employees", employee_id).await?;
    let role = emp.get("role").and_then(|v| v.as_str());

    let rate_res = resolve_worker_rate(
        db,
        org_id,
        employee_id,
        work_date,
        project_id,
        location,
        role,
        Some("hourly"),
    )
    .await?;

    let snapshot_map = existing_snapshot.and_then(|v| v.as_object());
    let snap_daily = snapshot_map.and_then(|m| meta_f64(m, "std_daily"));
    let snap_ot_mult = snapshot_map.and_then(|m| meta_f64(m, "ot_multiplier"));
    let snap_weekend_mult = snapshot_map.and_then(|m| meta_f64(m, "weekend_ot_multiplier"));

    let mut cost_rate_minor = rate_res
        .get("rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let mut cost_ot_rate_minor = rate_res
        .get("overtime_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let pay_type = rate_res
        .get("pay_type")
        .and_then(|v| v.as_str())
        .unwrap_or("hourly")
        .to_lowercase();
    let rate_source = rate_res
        .get("rate_source")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let threshold = if rate_source == "PAY_AGREEMENT" {
        rate_res
            .get("standard_hours_per_day")
            .and_then(|v| v.as_f64())
            .or(snap_daily)
            .unwrap_or(policy.std_daily)
    } else {
        snap_daily.unwrap_or(policy.std_daily)
    };
    let ot_mult = snap_ot_mult.unwrap_or(policy.ot_multiplier);
    let weekend_mult = snap_weekend_mult.unwrap_or(policy.weekend_ot_multiplier);

    if cost_rate_minor > 0 {
        let raw_cost_rate = cost_rate_minor;
        if pay_type == "monthly_salary" || pay_type == "monthly_with_lop" {
            let std_week = if rate_source == "PAY_AGREEMENT" {
                rate_res
                    .get("standard_hours_per_week")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(policy.std_weekly)
            } else {
                policy.std_weekly
            };
            let monthly_hours = if std_week > 0.0 {
                std_week * 52.0 / 12.0
            } else {
                173.33
            };
            cost_rate_minor = 1.max(((cost_rate_minor as f64) / monthly_hours).round() as i64);
            if cost_ot_rate_minor >= (raw_cost_rate / 2) {
                cost_ot_rate_minor =
                    1.max(((cost_ot_rate_minor as f64) / monthly_hours).round() as i64);
            } else if cost_ot_rate_minor <= 0 {
                cost_ot_rate_minor = ((cost_rate_minor as f64) * ot_mult).round() as i64;
            }
            cost_ot_rate_minor = cost_ot_rate_minor.max(cost_rate_minor);
        } else if pay_type == "annual_salary" {
            let std_week = if rate_source == "PAY_AGREEMENT" {
                rate_res
                    .get("standard_hours_per_week")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(policy.std_weekly)
            } else {
                policy.std_weekly
            };
            let annual_hours = if std_week > 0.0 {
                std_week * 52.0
            } else {
                2080.0
            };
            cost_rate_minor = 1.max(((cost_rate_minor as f64) / annual_hours).round() as i64);
            if cost_ot_rate_minor >= (raw_cost_rate / 2) {
                cost_ot_rate_minor =
                    1.max(((cost_ot_rate_minor as f64) / annual_hours).round() as i64);
            } else if cost_ot_rate_minor <= 0 {
                cost_ot_rate_minor = ((cost_rate_minor as f64) * ot_mult).round() as i64;
            }
            cost_ot_rate_minor = cost_ot_rate_minor.max(cost_rate_minor);
        } else if pay_type == "daily" || pay_type == "shift" {
            let std_day = if threshold > 0.0 {
                threshold
            } else {
                policy.std_daily
            };
            cost_rate_minor = 1.max(((cost_rate_minor as f64) / std_day).round() as i64);
            if cost_ot_rate_minor >= (raw_cost_rate / 2) {
                cost_ot_rate_minor = 1.max(((cost_ot_rate_minor as f64) / std_day).round() as i64);
            } else if cost_ot_rate_minor <= 0 {
                cost_ot_rate_minor = ((cost_rate_minor as f64) * ot_mult).round() as i64;
            }
            cost_ot_rate_minor = cost_ot_rate_minor.max(cost_rate_minor);
        } else if cost_ot_rate_minor <= 0 {
            cost_ot_rate_minor = ((cost_rate_minor as f64) * ot_mult).round() as i64;
        }
    }

    let (reg, ot) = if let (Some(r), Some(o)) = (regular_hours, overtime_hours) {
        (0.0f64.max(r), 0.0f64.max(o))
    } else {
        let tot = 0.0f64.max(total_hours);
        if tot > threshold {
            (threshold, tot - threshold)
        } else {
            (tot, 0.0)
        }
    };

    let bill_rate = billing_rate_minor.unwrap_or(0);
    let bill_ot_rate = billing_overtime_rate_minor
        .unwrap_or_else(|| ((bill_rate as f64) * ot_mult).round() as i64);

    let sun_factor = sunday_cost_factor(&rate_res, work_date);
    let rest_factor = if (sun_factor - 1.0).abs() > 0.0001 {
        sun_factor
    } else if rate_source != "PAY_AGREEMENT"
        && NaiveDate::parse_from_str(work_date, "%Y-%m-%d")
            .map(|d| policy.is_rest_day(d))
            .unwrap_or(false)
        && (weekend_mult - ot_mult).abs() > 0.0001
    {
        weekend_mult
    } else {
        1.0
    };
    let cost_amount_minor = if (rest_factor - 1.0).abs() > 0.0001 {
        ((reg + ot) * (cost_rate_minor as f64) * rest_factor).round() as i64
    } else {
        (reg * (cost_rate_minor as f64) + ot * (cost_ot_rate_minor as f64)).round() as i64
    };

    let billable_amount_minor = if is_billable {
        (reg * (bill_rate as f64) + ot * (bill_ot_rate as f64)).round() as i64
    } else {
        0
    };

    Ok(ResolvedTimesheetRates {
        cost_rate_minor,
        cost_pay_type: pay_type,
        cost_overtime_rate_minor: cost_ot_rate_minor,
        billing_rate_minor: bill_rate,
        billing_overtime_rate_minor: bill_ot_rate,
        regular_hours: reg,
        overtime_hours: ot,
        cost_amount_minor,
        billable_amount_minor,
    })
}

#[allow(clippy::too_many_arguments)]
pub async fn resolve_timesheet_rates(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    work_date: &str,
    total_hours: f64,
    regular_hours: Option<f64>,
    overtime_hours: Option<f64>,
    billing_rate_minor: Option<i64>,
    billing_overtime_rate_minor: Option<i64>,
    is_billable: bool,
    project_id: Option<i64>,
    location: Option<&str>,
) -> Result<ResolvedTimesheetRates, AppError> {
    let policy = load_org_workforce_policy(db, org_id).await?;
    resolve_timesheet_rates_with_policy(
        db,
        org_id,
        employee_id,
        work_date,
        total_hours,
        regular_hours,
        overtime_hours,
        billing_rate_minor,
        billing_overtime_rate_minor,
        is_billable,
        project_id,
        location,
        &policy,
        None,
    )
    .await
}

pub fn shape_timesheet(row: Value, is_admin: bool) -> Value {
    let mut map = match row {
        Value::Object(m) => m,
        _ => return row,
    };

    if let Some(Value::String(s)) = map.get("meta_json") {
        let parsed: Value = serde_json::from_str(s).unwrap_or(json!({}));
        map.insert("meta_json".to_string(), parsed);
    }

    let cost_rate_m = map
        .get("cost_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let cost_ot_m = map
        .get("cost_overtime_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let bill_rate_m = map
        .get("billing_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let bill_ot_m = map
        .get("billing_overtime_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let cost_amt_m = map
        .get("cost_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let bill_amt_m = map
        .get("billable_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);

    map.insert("cost_rate".to_string(), json!((cost_rate_m as f64) / 100.0));
    map.insert(
        "cost_overtime_rate".to_string(),
        json!((cost_ot_m as f64) / 100.0),
    );
    map.insert(
        "billing_rate".to_string(),
        json!((bill_rate_m as f64) / 100.0),
    );
    map.insert(
        "billing_overtime_rate".to_string(),
        json!((bill_ot_m as f64) / 100.0),
    );
    map.insert(
        "cost_amount".to_string(),
        json!((cost_amt_m as f64) / 100.0),
    );
    map.insert(
        "billable_amount".to_string(),
        json!((bill_amt_m as f64) / 100.0),
    );

    if !is_admin {
        map.insert("cost_rate".to_string(), Value::Null);
        map.insert("cost_rate_minor".to_string(), Value::Null);
        map.insert("cost_overtime_rate".to_string(), Value::Null);
        map.insert("cost_overtime_rate_minor".to_string(), Value::Null);
        map.insert("cost_amount".to_string(), Value::Null);
        map.insert("cost_amount_minor".to_string(), Value::Null);
        map.insert("cost_pay_type".to_string(), Value::Null);
    }

    Value::Object(map)
}

#[allow(clippy::too_many_arguments)]
pub async fn list_timesheets_paginated(
    db: &Connection,
    org_id: i64,
    employee_id: Option<i64>,
    project_id: Option<i64>,
    start_date: Option<&str>,
    end_date: Option<&str>,
    status: Option<&str>,
    is_admin: bool,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = String::from(
        "SELECT t.*, e.name AS employee_name, e.employee_code, e.worker_type, \
         COALESCE(p.name, '') AS project_name \
         FROM timesheets t \
         JOIN employees e ON e.id = t.employee_id \
         LEFT JOIN projects p ON p.id = t.project_id \
         WHERE t.org_id = ? AND t.archived_at IS NULL",
    );
    let mut params = vec![libsql::Value::Integer(org_id)];

    if let Some(emp_id) = employee_id {
        sql.push_str(" AND t.employee_id = ?");
        params.push(libsql::Value::Integer(emp_id));
    }
    if let Some(pid) = project_id {
        sql.push_str(" AND t.project_id = ?");
        params.push(libsql::Value::Integer(pid));
    }
    if let Some(sd) = start_date {
        sql.push_str(" AND t.work_date >= ?");
        params.push(libsql::Value::Text(sd.to_string()));
    }
    if let Some(ed) = end_date {
        sql.push_str(" AND t.work_date <= ?");
        params.push(libsql::Value::Text(ed.to_string()));
    }
    if let Some(st) = status {
        sql.push_str(" AND t.status = ?");
        params.push(libsql::Value::Text(st.to_string()));
    }
    sql.push_str(" ORDER BY t.work_date DESC, t.id DESC");
    crate::db::append_pagination(&mut sql, &mut params, limit, offset);

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(params).await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(shape_timesheet(row_to_json(&r)?, is_admin));
    }
    Ok(out)
}

pub async fn get_timesheet(
    db: &Connection,
    org_id: i64,
    timesheet_id: i64,
    is_admin: bool,
) -> Result<Value, AppError> {
    let row = crate::db::verify_child(db, org_id, "timesheets", timesheet_id).await?;

    let stmt = db
        .prepare(
            "SELECT e.name AS employee_name, e.employee_code, e.worker_type, \
             COALESCE(p.name, '') AS project_name \
             FROM timesheets t \
             JOIN employees e ON e.id = t.employee_id \
             LEFT JOIN projects p ON p.id = t.project_id \
             WHERE t.id = ? AND t.org_id = ?",
        )
        .await?;
    let mut rows = stmt.query([timesheet_id, org_id]).await?;

    let mut full = if let Value::Object(m) = row {
        m
    } else {
        serde_json::Map::new()
    };
    if let Some(r) = rows.next().await? {
        let meta_map = row_to_json_map(&r)?;
        for (k, v) in meta_map {
            full.insert(k, v);
        }
    }

    Ok(shape_timesheet(Value::Object(full), is_admin))
}

/// A single worker cannot log more than a day's worth of hours on one date,
/// across all of their rows (projects) combined.
pub const MAX_HOURS_PER_DAY: f64 = 24.0;
const MAX_BREAK_MINUTES: i64 = 24 * 60;
const MAX_WEEK_ENTRIES: usize = 200;

/// Field-level checks shared by the single-entry and week saves.
pub fn validate_entry_fields(
    work_date: &str,
    total_hours: f64,
    break_minutes: i64,
) -> Result<(), AppError> {
    if work_date.len() != 10 || NaiveDate::parse_from_str(work_date, "%Y-%m-%d").is_err() {
        return Err(AppError::BadRequest(
            "work_date must be a valid date (YYYY-MM-DD)".to_string(),
        ));
    }
    if !total_hours.is_finite() || !(0.0..=MAX_HOURS_PER_DAY).contains(&total_hours) {
        return Err(AppError::BadRequest(format!(
            "total_hours must be between 0 and {MAX_HOURS_PER_DAY}"
        )));
    }
    if !(0..=MAX_BREAK_MINUTES).contains(&break_minutes) {
        return Err(AppError::BadRequest(format!(
            "break_minutes must be between 0 and {MAX_BREAK_MINUTES}"
        )));
    }
    Ok(())
}

/// Rows already claimed by a multi-row save, so the per-day cap sees the
/// rows being written together and ignores the rows they replace.
#[derive(Default)]
pub struct BatchContext {
    pub exclude_ids: HashSet<i64>,
    pub pending_hours: HashMap<(i64, String), f64>,
    pub pending_week_hours: HashMap<(i64, String), f64>,
    pub pending_week_regular: HashMap<(i64, String), f64>,
    pub override_reason: Option<String>,
    pub entry_index: Option<usize>,
    pub row_index: Option<usize>,
}

/// A validated, rate-resolved write that has not been executed yet.
pub struct PreparedSave {
    pub id: Option<i64>,
    sql: String,
    params: Vec<libsql::Value>,
    event_payload: Value,
    cap_override_event: Option<Value>,
}

impl PreparedSave {
    fn queue(self, uow: &mut UnitOfWork<'_>, user_id: i64, single: bool) {
        let mut payload = self.event_payload;
        let emp_id = payload
            .get("employee_id")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        match self.id {
            Some(tid) => {
                uow.add(self.sql, self.params);
                uow.event("timesheet.updated", "timesheets", tid, payload);
                if let Some(ov) = self.cap_override_event {
                    uow.event("timesheet.cap_overridden", "timesheets", tid, ov);
                }
            }
            None => {
                uow.add(self.sql, self.params);
                if single {
                    payload["created_by"] = json!(user_id);
                    uow.event(
                        "timesheet.created",
                        "timesheets",
                        crate::db::uow::EntityId::Latest("timesheets"),
                        payload,
                    );
                }
                if let Some(ov) = self.cap_override_event {
                    uow.event("timesheet.cap_overridden", "employees", emp_id, ov);
                }
            }
        }
    }
}

async fn logged_hours_excluding(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    work_date: &str,
    exclude_ids: &HashSet<i64>,
) -> Result<f64, AppError> {
    let stmt = db
        .prepare(
            "SELECT id, total_hours FROM timesheets \
             WHERE org_id = ? AND employee_id = ? AND work_date = ? AND (archived_at IS NULL OR status IN ('APPROVED', 'LOCKED') OR invoice_id IS NOT NULL)",
        )
        .await?;
    let mut rows = stmt
        .query(libsql::params![org_id, employee_id, work_date])
        .await?;
    let mut sum = 0.0;
    while let Some(r) = rows.next().await? {
        let id: i64 = r.get(0)?;
        if !exclude_ids.contains(&id) {
            sum += r.get::<f64>(1)?;
        }
    }
    Ok(sum)
}

async fn weekly_totals_excluding(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    start_date: &str,
    end_date: &str,
    exclude_ids: &HashSet<i64>,
) -> Result<(f64, f64), AppError> {
    let stmt = db
        .prepare(
            "SELECT id, total_hours, regular_hours FROM timesheets \
             WHERE org_id = ? AND employee_id = ? AND work_date >= ? AND work_date <= ?",
        )
        .await?;
    let mut rows = stmt
        .query(libsql::params![org_id, employee_id, start_date, end_date])
        .await?;
    let mut tot = 0.0;
    let mut reg = 0.0;
    while let Some(r) = rows.next().await? {
        let id: i64 = r.get(0)?;
        if !exclude_ids.contains(&id) {
            tot += r.get::<f64>(1)?;
            reg += r.get::<f64>(2)?;
        }
    }
    Ok((tot, reg))
}

fn cap_detail_error(
    code: &str,
    work_date: &str,
    row_index: Option<usize>,
    entry_index: Option<usize>,
    attempted_total: f64,
    max_allowed: f64,
    message: String,
) -> AppError {
    let field = entry_index
        .map(|i| format!("entries[{i}].hours"))
        .unwrap_or_else(|| "total_hours".to_string());
    AppError::UnprocessableDetail(json!({
        "code": code,
        "date": work_date,
        "row_index": row_index,
        "field": field,
        "attempted_total": (attempted_total * 100.0).round() / 100.0,
        "max_allowed": (max_allowed * 100.0).round() / 100.0,
        "message": message,
    }))
}

#[allow(clippy::too_many_arguments)]
pub async fn prepare_timesheet_save(
    db: &Connection,
    org_id: i64,
    payload: &Value,
    timesheet_id: Option<i64>,
    user_id: i64,
    is_admin: bool,
    batch: &mut BatchContext,
) -> Result<PreparedSave, AppError> {
    let policy = load_org_workforce_policy(db, org_id).await?;
    prepare_timesheet_save_with_policy(
        db,
        org_id,
        payload,
        timesheet_id,
        user_id,
        is_admin,
        batch,
        &policy,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn prepare_timesheet_save_with_policy(
    db: &Connection,
    org_id: i64,
    payload: &Value,
    timesheet_id: Option<i64>,
    user_id: i64,
    is_admin: bool,
    batch: &mut BatchContext,
    policy: &OrgWorkforcePolicy,
) -> Result<PreparedSave, AppError> {
    let employee_id = payload
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let existing = if let Some(tid) = timesheet_id {
        let ex = crate::db::verify_child(db, org_id, "timesheets", tid).await?;
        if ex.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::Conflict(
                "Restore this timesheet before editing it.".into(),
            ));
        }
        let ex_status = ex.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if ex_status == "LOCKED" {
            return Err(AppError::CustomForbidden(
                "Period locked: locked timesheets cannot be modified".to_string(),
            ));
        }
        if ex_status == "APPROVED" && !is_admin {
            return Err(AppError::CustomForbidden(
                "Approved timesheets can only be edited by administrators".to_string(),
            ));
        }
        Some(ex)
    } else {
        None
    };

    let employee = crate::db::verify_child(db, org_id, "employees", employee_id).await?;
    let same_employee = existing
        .as_ref()
        .and_then(|row| row.get("employee_id"))
        .and_then(Value::as_i64)
        == Some(employee_id);
    if !same_employee && employee.get("status").and_then(Value::as_str) == Some("Archived") {
        return Err(AppError::Conflict(
            "Restore this employee before assigning a timesheet.".into(),
        ));
    }
    for (field, table) in [("project_id", "projects"), ("contract_id", "contracts")] {
        if let Some(id) = payload.get(field).and_then(Value::as_i64) {
            let linked = crate::db::verify_child(db, org_id, table, id).await?;
            let unchanged = existing
                .as_ref()
                .and_then(|row| row.get(field))
                .and_then(Value::as_i64)
                == Some(id);
            if !unchanged
                && linked
                    .get("archived_at")
                    .is_some_and(|value| !value.is_null())
            {
                return Err(AppError::Conflict(
                    "Restore the linked record before assigning it to a timesheet.".into(),
                ));
            }
        }
    }

    let mut tot_hours = payload
        .get("total_hours")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    if tot_hours < 0.0 {
        return Err(AppError::BadRequest(format!(
            "total_hours must be between 0 and {MAX_HOURS_PER_DAY}"
        )));
    }
    if tot_hours <= 0.0 {
        if let (Some(st), Some(et)) = (
            payload.get("start_time").and_then(|v| v.as_str()),
            payload.get("end_time").and_then(|v| v.as_str()),
        ) {
            let s_parts: Vec<&str> = st.split(':').collect();
            let e_parts: Vec<&str> = et.split(':').collect();
            if s_parts.len() >= 2 && e_parts.len() >= 2 {
                if let (Ok(sh), Ok(sm), Ok(eh), Ok(em)) = (
                    s_parts[0].parse::<i64>(),
                    s_parts[1].parse::<i64>(),
                    e_parts[0].parse::<i64>(),
                    e_parts[1].parse::<i64>(),
                ) {
                    let brk = payload
                        .get("break_minutes")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0);
                    let mut diff_m = (eh * 60 + em) - (sh * 60 + sm) - brk;
                    if diff_m < 0 {
                        diff_m += 24 * 60;
                    }
                    tot_hours = ((diff_m as f64) / 60.0 * 100.0).round() / 100.0;
                }
            }
        }
    }

    let work_date = payload
        .get("work_date")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let break_minutes = payload
        .get("break_minutes")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    validate_entry_fields(work_date, tot_hours, break_minutes)?;

    if is_period_locked_by_payroll(db, org_id, employee_id, work_date).await? {
        return Err(AppError::CustomForbidden(
            "Period locked by approved payroll run".to_string(),
        ));
    }
    if let Some(ex_date) = existing
        .as_ref()
        .and_then(|ex| ex.get("work_date").and_then(|v| v.as_str()))
    {
        if ex_date != work_date
            && is_period_locked_by_payroll(db, org_id, employee_id, ex_date).await?
        {
            return Err(AppError::CustomForbidden(
                "Period locked by approved payroll run".to_string(),
            ));
        }
    }

    let mut exclude_ids = batch.exclude_ids.clone();
    if let Some(tid) = timesheet_id {
        exclude_ids.insert(tid);
    }
    let day_key = (employee_id, work_date.to_string());
    let already_logged = logged_hours_excluding(db, org_id, employee_id, work_date, &exclude_ids)
        .await?
        + batch.pending_hours.get(&day_key).copied().unwrap_or(0.0);
    let day_total = already_logged + tot_hours;
    if day_total > MAX_HOURS_PER_DAY + 1e-9 {
        return Err(AppError::BadRequest(format!(
            "A worker cannot log more than {MAX_HOURS_PER_DAY} hours on {work_date} \
             ({already_logged} h already logged)"
        )));
    }

    let parsed_date = NaiveDate::parse_from_str(work_date, "%Y-%m-%d").map_err(|_| {
        AppError::BadRequest("work_date must be a valid date (YYYY-MM-DD)".to_string())
    })?;
    if !policy.allow_rest_day_logging
        && tot_hours > 0.0
        && policy.is_rest_day(parsed_date)
        && !is_admin
    {
        return Err(cap_detail_error(
            "REST_DAY_RESTRICTED",
            work_date,
            batch.row_index,
            batch.entry_index,
            tot_hours,
            0.0,
            format!("Rest-day logging is turned off by workspace policy ({work_date})."),
        ));
    }

    let (week_start_d, week_end_d) = policy.week_window(parsed_date);
    let week_start_str = week_start_d.format("%Y-%m-%d").to_string();
    let week_end_str = week_end_d.format("%Y-%m-%d").to_string();
    let week_key = (employee_id, week_start_str.clone());
    let (db_week_tot, db_week_reg) = if policy.max_weekly > 0.0 || policy.overtime_mode != "daily" {
        weekly_totals_excluding(
            db,
            org_id,
            employee_id,
            &week_start_str,
            &week_end_str,
            &exclude_ids,
        )
        .await?
    } else {
        (0.0, 0.0)
    };
    let week_total = db_week_tot
        + batch
            .pending_week_hours
            .get(&week_key)
            .copied()
            .unwrap_or(0.0)
        + tot_hours;
    let prior_week_reg = db_week_reg
        + batch
            .pending_week_regular
            .get(&week_key)
            .copied()
            .unwrap_or(0.0);

    let daily_exceeded =
        policy.max_daily < MAX_HOURS_PER_DAY && day_total > policy.max_daily + 1e-9;
    let weekly_exceeded = policy.max_weekly > 0.0 && week_total > policy.max_weekly + 1e-9;

    let mut override_record: Option<Value> = None;
    let mut cap_override_event: Option<Value> = None;
    if daily_exceeded || weekly_exceeded {
        let entry_reason = payload
            .get("override_reason")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                batch
                    .override_reason
                    .as_deref()
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
            });
        let (code, attempted, cap, msg) = if daily_exceeded {
            (
                "CAP_EXCEEDED",
                day_total,
                policy.max_daily,
                format!(
                    "Daily total of {:.2}h on {} exceeds maximum allowed limit of {:.2}h.",
                    day_total, work_date, policy.max_daily
                ),
            )
        } else {
            (
                "WEEK_CAP_EXCEEDED",
                week_total,
                policy.max_weekly,
                format!(
                    "Weekly total of {:.2}h (week of {}) exceeds maximum allowed limit of {:.2}h.",
                    week_total, week_start_str, policy.max_weekly
                ),
            )
        };

        if policy.max_enforcement == "admin_override" && is_admin {
            let Some(reason) = entry_reason else {
                return Err(cap_detail_error(
                    "OVERRIDE_REASON_REQUIRED",
                    work_date,
                    batch.row_index,
                    batch.entry_index,
                    attempted,
                    cap,
                    format!("{msg} Provide an override reason to save above the limit."),
                ));
            };
            override_record = Some(json!({
                "overridden_by": user_id,
                "overridden_at": Utc::now().to_rfc3339(),
                "reason": reason,
                "daily_cap": policy.max_daily,
                "weekly_cap": policy.max_weekly,
                "attempted_hours": (attempted * 100.0).round() / 100.0,
            }));
            cap_override_event = Some(json!({
                "employee_id": employee_id,
                "work_date": work_date,
                "reason": reason,
                "attempted_hours": (attempted * 100.0).round() / 100.0,
                "daily_cap": policy.max_daily,
                "weekly_cap": policy.max_weekly,
            }));
        } else {
            return Err(cap_detail_error(
                code,
                work_date,
                batch.row_index,
                batch.entry_index,
                attempted,
                cap,
                msg,
            ));
        }
    }

    *batch.pending_hours.entry(day_key).or_insert(0.0) += tot_hours;
    if policy.max_weekly > 0.0 || policy.overtime_mode != "daily" {
        *batch
            .pending_week_hours
            .entry(week_key.clone())
            .or_insert(0.0) += tot_hours;
    }

    let is_billable = payload
        .get("is_billable")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let project_id = payload.get("project_id").and_then(|v| v.as_i64());
    let contract_id = payload.get("contract_id").and_then(|v| v.as_i64());
    let location = payload
        .get("location")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let notes = payload.get("notes").and_then(|v| v.as_str()).unwrap_or("");
    let billing_category = payload
        .get("billing_category")
        .and_then(|v| v.as_str())
        .unwrap_or("standard");
    let start_time = payload.get("start_time").and_then(|v| v.as_str());
    let end_time = payload.get("end_time").and_then(|v| v.as_str());

    let existing_meta = existing
        .as_ref()
        .map(|ex| parse_meta_object(ex.get("meta_json")))
        .unwrap_or_default();
    let existing_snapshot = existing_meta.get("policy_snapshot").cloned();
    let active_ot_mode = existing_snapshot
        .as_ref()
        .and_then(|v| v.get("overtime_mode"))
        .and_then(|v| v.as_str())
        .unwrap_or(policy.overtime_mode.as_str());
    let active_std_daily = existing_snapshot
        .as_ref()
        .and_then(|v| v.as_object())
        .and_then(|m| meta_f64(m, "std_daily"))
        .unwrap_or(policy.std_daily);
    let active_std_weekly = existing_snapshot
        .as_ref()
        .and_then(|v| v.as_object())
        .and_then(|m| meta_f64(m, "std_weekly"))
        .unwrap_or(policy.std_weekly);

    let req_reg = payload.get("regular_hours").and_then(|v| v.as_f64());
    let req_ot = payload.get("overtime_hours").and_then(|v| v.as_f64());
    let (computed_reg, computed_ot) = if req_reg.is_some() && req_ot.is_some() {
        (req_reg, req_ot)
    } else if active_ot_mode == "weekly" {
        let rem_week = (active_std_weekly - prior_week_reg).max(0.0);
        let reg = tot_hours.min(rem_week);
        (Some(reg), Some((tot_hours - reg).max(0.0)))
    } else if active_ot_mode == "both" {
        let daily_reg = tot_hours.min(active_std_daily);
        let rem_week = (active_std_weekly - prior_week_reg).max(0.0);
        let reg = daily_reg.min(rem_week);
        (Some(reg), Some((tot_hours - reg).max(0.0)))
    } else {
        (None, None)
    };

    let rates = resolve_timesheet_rates_with_policy(
        db,
        org_id,
        employee_id,
        work_date,
        tot_hours,
        computed_reg,
        computed_ot,
        payload.get("billing_rate_minor").and_then(|v| v.as_i64()),
        payload
            .get("billing_overtime_rate_minor")
            .and_then(|v| v.as_i64()),
        is_billable,
        project_id,
        Some(location),
        policy,
        existing_snapshot.as_ref(),
    )
    .await?;

    *batch.pending_week_regular.entry(week_key).or_insert(0.0) += rates.regular_hours;

    let mut cost_rate_m = rates.cost_rate_minor;
    let mut cost_ot_m = rates.cost_overtime_rate_minor;
    let mut cost_amount_m = rates.cost_amount_minor;
    let active_ot_mult = existing_snapshot
        .as_ref()
        .and_then(|v| v.as_object())
        .and_then(|m| meta_f64(m, "ot_multiplier"))
        .unwrap_or(policy.ot_multiplier);

    if is_admin {
        if let Some(cr) = payload.get("cost_rate_minor").and_then(|v| v.as_i64()) {
            cost_rate_m = cr;
            cost_ot_m = payload
                .get("cost_overtime_rate_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or_else(|| ((cost_rate_m as f64) * active_ot_mult).round() as i64);
            cost_amount_m = (rates.regular_hours * (cost_rate_m as f64)
                + rates.overtime_hours * (cost_ot_m as f64))
                .round() as i64;
        }
    }

    let mut meta_map = if payload.get("meta_json").is_some() {
        parse_meta_object(payload.get("meta_json"))
    } else {
        existing_meta.clone()
    };
    let snapshot_val = existing_snapshot.unwrap_or_else(|| policy.snapshot_json());
    meta_map
        .entry("policy_snapshot".to_string())
        .or_insert(snapshot_val);
    if let Some(ov) = override_record {
        meta_map.insert("cap_override".to_string(), ov);
    } else if !daily_exceeded && !weekly_exceeded {
        meta_map.remove("cap_override");
    }
    let meta_str = Value::Object(meta_map).to_string();

    let opt_i64 = |v: Option<i64>| v.map(libsql::Value::Integer).unwrap_or(libsql::Value::Null);
    let opt_text = |v: Option<&str>| {
        v.map(|s| libsql::Value::Text(s.to_string()))
            .unwrap_or(libsql::Value::Null)
    };
    let mut params = vec![
        libsql::Value::Integer(employee_id),
        opt_i64(project_id),
        opt_i64(contract_id),
        libsql::Value::Text(work_date.to_string()),
        opt_text(start_time),
        opt_text(end_time),
        libsql::Value::Integer(break_minutes),
        libsql::Value::Real(tot_hours),
        libsql::Value::Real(rates.regular_hours),
        libsql::Value::Real(rates.overtime_hours),
        libsql::Value::Integer(if is_billable { 1 } else { 0 }),
        libsql::Value::Text(billing_category.to_string()),
        libsql::Value::Integer(cost_rate_m),
        libsql::Value::Text(rates.cost_pay_type),
        libsql::Value::Integer(cost_ot_m),
        libsql::Value::Integer(rates.billing_rate_minor),
        libsql::Value::Integer(rates.billing_overtime_rate_minor),
        libsql::Value::Integer(cost_amount_m),
        libsql::Value::Integer(rates.billable_amount_minor),
        libsql::Value::Text(notes.to_string()),
        libsql::Value::Text(location.to_string()),
        libsql::Value::Text(meta_str),
    ];
    let event_payload = json!({
        "employee_id": employee_id,
        "project_id": project_id,
        "contract_id": contract_id,
        "work_date": work_date,
        "total_hours": tot_hours
    });

    // Owners and admins are the approvers, so what they record is approved on save.
    if let Some(ex) = existing {
        let tid = ex.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let ex_status = ex.get("status").and_then(|v| v.as_str()).unwrap_or("");
        let approve_clause = if is_admin && ex_status != "APPROVED" {
            params.push(libsql::Value::Integer(user_id));
            ", status = 'APPROVED', approved_at = (datetime('now')), approved_by_user_id = ?, \
             rejection_reason = ''"
        } else {
            ""
        };
        params.push(libsql::Value::Integer(org_id));
        params.push(libsql::Value::Integer(tid));
        let sql = format!(
            "UPDATE timesheets SET \
                employee_id = ?, project_id = ?, contract_id = ?, work_date = ?, \
                start_time = ?, end_time = ?, break_minutes = ?, total_hours = ?, \
                regular_hours = ?, overtime_hours = ?, is_billable = ?, billing_category = ?, \
                cost_rate_minor = ?, cost_pay_type = ?, cost_overtime_rate_minor = ?, \
                billing_rate_minor = ?, billing_overtime_rate_minor = ?, \
                cost_amount_minor = ?, billable_amount_minor = ?, notes = ?, location = ?, \
                meta_json = ?, updated_at = (datetime('now')){approve_clause} \
             WHERE org_id = ? AND id = ?"
        );
        Ok(PreparedSave {
            id: Some(tid),
            sql,
            params,
            event_payload,
            cap_override_event,
        })
    } else {
        // `meta_json` is last in the shared params, so the status columns follow it.
        let mut insert_params = vec![libsql::Value::Integer(org_id)];
        insert_params.extend(params);
        let status_sql = if is_admin {
            insert_params.push(libsql::Value::Integer(user_id));
            "'APPROVED', (datetime('now')), ?"
        } else {
            "'DRAFT', NULL, NULL"
        };
        let sql = format!(
            "INSERT INTO timesheets ( \
                org_id, employee_id, project_id, contract_id, work_date, start_time, end_time, \
                break_minutes, total_hours, regular_hours, overtime_hours, \
                is_billable, billing_category, cost_rate_minor, cost_pay_type, \
                cost_overtime_rate_minor, billing_rate_minor, billing_overtime_rate_minor, \
                cost_amount_minor, billable_amount_minor, notes, location, meta_json, \
                status, approved_at, approved_by_user_id \
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, {status_sql})"
        );
        Ok(PreparedSave {
            id: None,
            sql,
            params: insert_params,
            event_payload,
            cap_override_event,
        })
    }
}

pub async fn save_timesheet(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payload: &Value,
    timesheet_id: Option<i64>,
    is_admin: bool,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .await?;
    let policy = load_org_workforce_policy(&tx, org_id).await?;
    let mut batch = BatchContext {
        override_reason: payload
            .get("override_reason")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        ..Default::default()
    };
    let prepared = prepare_timesheet_save_with_policy(
        &tx,
        org_id,
        payload,
        timesheet_id,
        user_id,
        is_admin,
        &mut batch,
        &policy,
    )
    .await?;
    let mut uow = UnitOfWork::new(&tx, org_id);
    let existing_id = prepared.id;
    prepared.queue(&mut uow, user_id, true);
    let committed_id = uow.commit_in_transaction().await?;
    tx.commit().await?;
    get_timesheet(db, org_id, existing_id.unwrap_or(committed_id), is_admin).await
}

pub async fn import_timesheets(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payload: &Value,
    is_admin: bool,
) -> Result<Value, AppError> {
    let dry_run = payload
        .get("dry_run")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let rows = payload
        .get("rows")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if rows.is_empty() || rows.len() > 500 {
        return Err(AppError::UnprocessableEntity(
            "Timesheet import accepts 1 to 500 rows per request".to_string(),
        ));
    }
    let duplicates = payload
        .get("duplicates")
        .and_then(|v| v.as_str())
        .unwrap_or("update");

    // Resolve lookup maps for employees and projects
    let mut emp_by_code: HashMap<String, i64> = HashMap::new();
    let mut emp_by_name: HashMap<String, i64> = HashMap::new();
    let mut e_rows = db
        .query(
            "SELECT id, employee_code, name FROM employees WHERE org_id = ?",
            [libsql::Value::Integer(org_id)],
        )
        .await?;
    while let Some(r) = e_rows.next().await? {
        let j = row_to_json(&r)?;
        let eid = j.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let code = j
            .get("employee_code")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase();
        let name = j
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase();
        if !code.is_empty() {
            emp_by_code.entry(code).or_insert(eid);
        }
        if !name.is_empty() {
            emp_by_name.entry(name).or_insert(eid);
        }
    }

    let mut proj_by_name: HashMap<String, i64> = HashMap::new();
    let mut p_rows = db
        .query(
            "SELECT id, name FROM projects WHERE org_id = ?",
            [libsql::Value::Integer(org_id)],
        )
        .await?;
    while let Some(r) = p_rows.next().await? {
        let j = row_to_json(&r)?;
        let pid = j.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let name = j
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase();
        if !name.is_empty() {
            proj_by_name.entry(name).or_insert(pid);
        }
    }

    let get_str = |r: &Value, k: &str| -> String {
        r.get(k)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string()
    };
    let get_f64 = |r: &Value, k: &str| -> Option<f64> {
        match r.get(k) {
            Some(Value::Number(n)) => n.as_f64(),
            Some(Value::String(s)) if !s.trim().is_empty() => s.trim().parse::<f64>().ok(),
            _ => None,
        }
    };

    struct ValidTimesheetRow {
        idx: usize,
        employee_id: i64,
        project_id: Option<i64>,
        work_date: String,
        payload: Value,
    }

    let mut errors: Vec<Value> = Vec::new();
    let mut results: Vec<Value> = Vec::new();
    let mut validated: Vec<Option<ValidTimesheetRow>> = Vec::with_capacity(rows.len());

    for (idx, r) in rows.iter().enumerate() {
        let emp_code = get_str(r, "employee_code").to_lowercase();
        let emp_name = {
            let n = get_str(r, "employee_name").to_lowercase();
            if n.is_empty() {
                get_str(r, "employee").to_lowercase()
            } else {
                n
            }
        };
        let emp_id = r
            .get("employee_id")
            .and_then(|v| v.as_i64())
            .filter(|&id| id > 0)
            .or_else(|| {
                (!emp_code.is_empty())
                    .then(|| emp_by_code.get(&emp_code).copied())
                    .flatten()
            })
            .or_else(|| {
                (!emp_name.is_empty())
                    .then(|| emp_by_name.get(&emp_name).copied())
                    .flatten()
            });
        let Some(eid) = emp_id else {
            errors.push(json!({
                "index": idx,
                "field": "employee_code",
                "message": "Employee could not be matched by employee_code or employee_name",
            }));
            results.push(json!({ "index": idx, "action": "error", "timesheet_id": Value::Null }));
            validated.push(None);
            continue;
        };

        let work_date = get_str(r, "work_date");
        if NaiveDate::parse_from_str(&work_date, "%Y-%m-%d").is_err() {
            errors.push(json!({
                "index": idx,
                "field": "work_date",
                "message": "work_date must use YYYY-MM-DD format",
            }));
            results.push(json!({ "index": idx, "action": "error", "timesheet_id": Value::Null }));
            validated.push(None);
            continue;
        }

        let Some(total_hours) = get_f64(r, "total_hours").filter(|&h| h > 0.0 && h <= 24.0) else {
            errors.push(json!({
                "index": idx,
                "field": "total_hours",
                "message": "total_hours must be greater than 0 and at most 24",
            }));
            results.push(json!({ "index": idx, "action": "error", "timesheet_id": Value::Null }));
            validated.push(None);
            continue;
        };

        let proj_str = {
            let p1 = get_str(r, "project_name").to_lowercase();
            if p1.is_empty() {
                get_str(r, "project").to_lowercase()
            } else {
                p1
            }
        };
        let project_id = r
            .get("project_id")
            .and_then(|v| v.as_i64())
            .filter(|&id| id > 0)
            .or_else(|| {
                (!proj_str.is_empty())
                    .then(|| proj_by_name.get(&proj_str).copied())
                    .flatten()
            });
        if !proj_str.is_empty() && project_id.is_none() {
            errors.push(json!({
                "index": idx,
                "field": "project",
                "message": format!("Project '{}' not found", proj_str),
            }));
            results.push(json!({ "index": idx, "action": "error", "timesheet_id": Value::Null }));
            validated.push(None);
            continue;
        }

        let is_billable = match r.get("is_billable") {
            Some(Value::Bool(b)) => *b,
            Some(Value::String(s)) => {
                let l = s.trim().to_ascii_lowercase();
                !matches!(l.as_str(), "no" | "false" | "0" | "n")
            }
            _ => true,
        };

        let billing_category = {
            let bc = get_str(r, "billing_category");
            if bc.is_empty() {
                "standard".to_string()
            } else {
                bc
            }
        };

        let ts_payload = json!({
            "employee_id": eid,
            "project_id": project_id,
            "work_date": work_date,
            "total_hours": total_hours,
            "regular_hours": get_f64(r, "regular_hours"),
            "overtime_hours": get_f64(r, "overtime_hours"),
            "is_billable": is_billable,
            "billing_category": billing_category,
            "location": get_str(r, "location"),
            "notes": get_str(r, "notes"),
        });

        validated.push(Some(ValidTimesheetRow {
            idx,
            employee_id: eid,
            project_id,
            work_date,
            payload: ts_payload,
        }));
    }

    // Existing (employee_id, project_id_or_0, work_date) index for duplicate resolution
    let mut existing_map: HashMap<(i64, i64, String), (i64, String)> = HashMap::new();
    let mut ts_rows = db
        .query(
            "SELECT id, employee_id, COALESCE(project_id, 0) AS pid, work_date, status FROM timesheets WHERE org_id = ?",
            [libsql::Value::Integer(org_id)],
        )
        .await?;
    while let Some(r) = ts_rows.next().await? {
        let j = row_to_json(&r)?;
        let tid = j.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let eid = j.get("employee_id").and_then(|v| v.as_i64()).unwrap_or(0);
        let pid = j.get("pid").and_then(|v| v.as_i64()).unwrap_or(0);
        let wd = j
            .get("work_date")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let st = j
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("DRAFT")
            .to_string();
        existing_map.insert((eid, pid, wd), (tid, st));
    }

    let mut created = 0_i64;
    let mut updated = 0_i64;
    let mut skipped = 0_i64;
    let will_commit = !dry_run && errors.is_empty();

    if will_commit {
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .await?;
        let policy = load_org_workforce_policy(&tx, org_id).await?;
        let mut batch = BatchContext::default();
        let mut uow = UnitOfWork::new(&tx, org_id);

        for item in validated.into_iter().flatten() {
            let key = (
                item.employee_id,
                item.project_id.unwrap_or(0),
                item.work_date.clone(),
            );
            if let Some((tid, st)) = existing_map.get(&key).cloned() {
                if duplicates == "skip" || st == "LOCKED" || st == "APPROVED" {
                    skipped += 1;
                    results
                        .push(json!({ "index": item.idx, "action": "skip", "timesheet_id": tid }));
                    continue;
                }
                let prepared = prepare_timesheet_save_with_policy(
                    &tx,
                    org_id,
                    &item.payload,
                    Some(tid),
                    user_id,
                    is_admin,
                    &mut batch,
                    &policy,
                )
                .await?;
                prepared.queue(&mut uow, user_id, true);
                updated += 1;
                results.push(json!({ "index": item.idx, "action": "update", "timesheet_id": tid }));
            } else {
                let prepared = prepare_timesheet_save_with_policy(
                    &tx,
                    org_id,
                    &item.payload,
                    None,
                    user_id,
                    is_admin,
                    &mut batch,
                    &policy,
                )
                .await?;
                prepared.queue(&mut uow, user_id, true);
                created += 1;
                results.push(
                    json!({ "index": item.idx, "action": "create", "timesheet_id": Value::Null }),
                );
            }
        }

        uow.commit_in_transaction().await?;
        crate::db::events::emit_event(
            &tx,
            org_id,
            "timesheet.imported",
            "timesheets",
            org_id,
            Some(&json!({ "created": created, "updated": updated, "skipped": skipped })),
            Some(user_id),
        )
        .await?;
        tx.commit().await?;
    } else {
        for item in validated.into_iter().flatten() {
            let key = (
                item.employee_id,
                item.project_id.unwrap_or(0),
                item.work_date,
            );
            if let Some((tid, st)) = existing_map.get(&key) {
                if duplicates == "skip" || st == "LOCKED" || st == "APPROVED" {
                    skipped += 1;
                    results
                        .push(json!({ "index": item.idx, "action": "skip", "timesheet_id": tid }));
                } else {
                    updated += 1;
                    results.push(
                        json!({ "index": item.idx, "action": "update", "timesheet_id": tid }),
                    );
                }
            } else {
                created += 1;
                results.push(
                    json!({ "index": item.idx, "action": "create", "timesheet_id": Value::Null }),
                );
            }
        }
    }

    Ok(json!({
        "dry_run": dry_run,
        "created": created,
        "updated": updated,
        "skipped": skipped,
        "errors": errors,
        "warnings": [],
        "results": results,
    }))
}

/// Saves one worker's whole week (creates, edits and removals) inside a single
/// immediate write transaction, so parallel project saves cannot bypass caps.
pub async fn save_timesheet_week(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payload: &Value,
    is_admin: bool,
) -> Result<Value, AppError> {
    let employee_id = payload
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    crate::db::verify_child(db, org_id, "employees", employee_id).await?;

    let week_start = payload
        .get("week_start")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let start = if week_start.len() == 10 {
        NaiveDate::parse_from_str(week_start, "%Y-%m-%d").ok()
    } else {
        None
    }
    .ok_or_else(|| {
        AppError::BadRequest("week_start must be a valid date (YYYY-MM-DD)".to_string())
    })?;
    let week_end = start + chrono::Duration::days(6);
    let in_week = |d: &str| {
        NaiveDate::parse_from_str(d, "%Y-%m-%d")
            .map(|d| d >= start && d <= week_end)
            .unwrap_or(false)
    };

    let entries = payload
        .get("entries")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let delete_ids: Vec<i64> = payload
        .get("delete_ids")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_i64()).collect())
        .unwrap_or_default();
    if entries.len() + delete_ids.len() > MAX_WEEK_ENTRIES {
        return Err(AppError::BadRequest(format!(
            "A week save accepts at most {MAX_WEEK_ENTRIES} changes"
        )));
    }

    let mut batch = BatchContext {
        override_reason: payload
            .get("override_reason")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        ..Default::default()
    };
    let mut touched = HashSet::new();
    for tid in &delete_ids {
        if !touched.insert(*tid) {
            return Err(AppError::BadRequest(format!(
                "Timesheet {tid} appears more than once"
            )));
        }
        batch.exclude_ids.insert(*tid);
    }
    for entry in &entries {
        if let Some(tid) = entry.get("id").and_then(|v| v.as_i64()) {
            if !touched.insert(tid) {
                return Err(AppError::BadRequest(format!(
                    "Timesheet {tid} appears more than once"
                )));
            }
            batch.exclude_ids.insert(tid);
        }
    }

    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .await?;
    let policy = load_org_workforce_policy(&tx, org_id).await?;
    let mut uow = UnitOfWork::new(&tx, org_id);
    let mut created = 0_i64;
    let mut updated = 0_i64;
    let mut deleted = 0_i64;

    for tid in &delete_ids {
        let row = crate::db::verify_child(&tx, org_id, "timesheets", *tid).await?;
        if row.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::Conflict(
                "This timesheet is already archived.".into(),
            ));
        }
        let owner = row.get("employee_id").and_then(|v| v.as_i64());
        let date = row.get("work_date").and_then(|v| v.as_str()).unwrap_or("");
        if owner != Some(employee_id) || !in_week(date) {
            return Err(AppError::BadRequest(format!(
                "Timesheet {tid} is not part of this worker's week"
            )));
        }
        let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if status == "LOCKED"
            || status == "APPROVED"
            || row.get("invoice_id").is_some_and(|value| !value.is_null())
        {
            return Err(AppError::CustomForbidden(
                "Cannot delete approved or locked timesheets".to_string(),
            ));
        }
        if is_period_locked_by_payroll(&tx, org_id, employee_id, date).await? {
            return Err(AppError::CustomForbidden(
                "Period locked by approved payroll run".to_string(),
            ));
        }
        uow.add(
            "UPDATE timesheets SET archived_at = datetime('now'), updated_at = datetime('now') WHERE org_id = ? AND id = ? AND archived_at IS NULL",
            vec![libsql::Value::Integer(org_id), libsql::Value::Integer(*tid)],
        );
        uow.event("timesheet.archived", "timesheets", *tid, json!({}));
        deleted += 1;
    }

    for (idx, entry) in entries.iter().enumerate() {
        let mut entry = entry.clone();
        let existing_id = entry.get("id").and_then(|v| v.as_i64());
        let date = entry
            .get("work_date")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if !in_week(&date) {
            return Err(AppError::BadRequest(format!(
                "work_date {date} is outside the week starting {week_start}"
            )));
        }
        if let Some(tid) = existing_id {
            let row = crate::db::verify_child(&tx, org_id, "timesheets", tid).await?;
            let owner = row.get("employee_id").and_then(|v| v.as_i64());
            let old_date = row.get("work_date").and_then(|v| v.as_str()).unwrap_or("");
            if owner != Some(employee_id) || !in_week(old_date) {
                return Err(AppError::BadRequest(format!(
                    "Timesheet {tid} is not part of this worker's week"
                )));
            }
        }
        entry["employee_id"] = json!(employee_id);
        batch.entry_index = Some(idx);
        batch.row_index = entry
            .get("row_index")
            .and_then(|v| v.as_u64())
            .and_then(|v| usize::try_from(v).ok());
        let prepared = prepare_timesheet_save_with_policy(
            &tx,
            org_id,
            &entry,
            existing_id,
            user_id,
            is_admin,
            &mut batch,
            &policy,
        )
        .await?;
        if prepared.id.is_some() {
            updated += 1;
        } else {
            created += 1;
        }
        prepared.queue(&mut uow, user_id, false);
    }

    if created + updated + deleted > 0 {
        uow.event(
            "timesheet.week_saved",
            "employees",
            employee_id,
            json!({
                "week_start": week_start,
                "created": created,
                "updated": updated,
                "deleted": deleted,
                "saved_by": user_id
            }),
        );
        uow.commit_in_transaction().await?;
    } else {
        drop(uow);
    }
    tx.commit().await?;

    let end = week_end.format("%Y-%m-%d").to_string();
    let rows = list_timesheets_paginated(
        db,
        org_id,
        Some(employee_id),
        None,
        Some(week_start),
        Some(&end),
        None,
        is_admin,
        Some(MAX_WEEK_ENTRIES as i64 * 2),
        None,
    )
    .await?;
    Ok(json!({
        "entries": rows,
        "created": created,
        "updated": updated,
        "deleted": deleted,
    }))
}

pub async fn submit_timesheets(
    db: &Connection,
    org_id: i64,
    _user_id: i64,
    timesheet_ids: &[i64],
) -> Result<i64, AppError> {
    let policy = load_org_workforce_policy(db, org_id).await?;
    let snapshot = policy.snapshot_json();
    let mut count = 0;
    let mut uow = UnitOfWork::new(db, org_id);
    for &tid in timesheet_ids {
        let row = crate::db::verify_child(db, org_id, "timesheets", tid).await?;
        if row.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::Conflict(
                "Restore this timesheet before changing its status.".into(),
            ));
        }
        let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if status == "DRAFT" || status == "REJECTED" {
            let mut meta = parse_meta_object(row.get("meta_json"));
            meta.entry("policy_snapshot".to_string())
                .or_insert_with(|| snapshot.clone());
            let meta_str = Value::Object(meta).to_string();
            uow.add(
                "UPDATE timesheets SET status = 'SUBMITTED', submitted_at = (datetime('now')), \
                 rejection_reason = '', meta_json = ?, updated_at = (datetime('now')) WHERE org_id = ? AND id = ?",
                vec![
                    libsql::Value::Text(meta_str),
                    libsql::Value::Integer(org_id),
                    libsql::Value::Integer(tid),
                ],
            );
            uow.event("timesheet.submitted", "timesheets", tid, json!({}));
            count += 1;
        }
    }
    if count > 0 {
        uow.commit().await?;
    }
    Ok(count)
}

pub async fn approve_timesheets(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    timesheet_ids: &[i64],
) -> Result<i64, AppError> {
    let policy = load_org_workforce_policy(db, org_id).await?;
    let snapshot = policy.snapshot_json();
    let mut count = 0;
    let mut uow = UnitOfWork::new(db, org_id);
    for &tid in timesheet_ids {
        let row = crate::db::verify_child(db, org_id, "timesheets", tid).await?;
        if row.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::Conflict(
                "Restore this timesheet before changing its status.".into(),
            ));
        }
        let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if status == "SUBMITTED" {
            let mut meta = parse_meta_object(row.get("meta_json"));
            meta.entry("policy_snapshot".to_string())
                .or_insert_with(|| snapshot.clone());
            let meta_str = Value::Object(meta).to_string();
            uow.add(
                "UPDATE timesheets SET status = 'APPROVED', approved_at = (datetime('now')), \
                 approved_by_user_id = ?, meta_json = ?, updated_at = (datetime('now')) WHERE org_id = ? AND id = ?",
                vec![
                    libsql::Value::Integer(user_id),
                    libsql::Value::Text(meta_str),
                    libsql::Value::Integer(org_id),
                    libsql::Value::Integer(tid),
                ],
            );
            uow.event("timesheet.approved", "timesheets", tid, json!({}));
            count += 1;
        }
    }
    if count > 0 {
        uow.commit().await?;
    }
    Ok(count)
}

pub async fn reject_timesheets(
    db: &Connection,
    org_id: i64,
    _user_id: i64,
    timesheet_ids: &[i64],
    reason: &str,
) -> Result<i64, AppError> {
    if reason.trim().is_empty() {
        return Err(AppError::BadRequest(
            "Rejection reason is required".to_string(),
        ));
    }
    let mut count = 0;
    let mut uow = UnitOfWork::new(db, org_id);
    for &tid in timesheet_ids {
        let row = crate::db::verify_child(db, org_id, "timesheets", tid).await?;
        if row.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::Conflict(
                "Restore this timesheet before changing its status.".into(),
            ));
        }
        let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if status == "SUBMITTED" {
            uow.add(
                "UPDATE timesheets SET status = 'REJECTED', rejection_reason = ?, \
                 updated_at = (datetime('now')) WHERE org_id = ? AND id = ?",
                vec![
                    libsql::Value::Text(reason.trim().to_string()),
                    libsql::Value::Integer(org_id),
                    libsql::Value::Integer(tid),
                ],
            );
            uow.event(
                "timesheet.rejected",
                "timesheets",
                tid,
                json!({ "reason": reason.trim() }),
            );
            count += 1;
        }
    }
    if count > 0 {
        uow.commit().await?;
    }
    Ok(count)
}

pub async fn lock_timesheets(
    db: &Connection,
    org_id: i64,
    _user_id: i64,
    timesheet_ids: &[i64],
) -> Result<i64, AppError> {
    let mut count = 0;
    let mut uow = UnitOfWork::new(db, org_id);
    for &tid in timesheet_ids {
        let row = crate::db::verify_child(db, org_id, "timesheets", tid).await?;
        if row.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::Conflict(
                "Restore this timesheet before changing its status.".into(),
            ));
        }
        let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if status == "APPROVED" {
            uow.add(
                "UPDATE timesheets SET status = 'LOCKED', updated_at = (datetime('now')) WHERE org_id = ? AND id = ?",
                vec![libsql::Value::Integer(org_id), libsql::Value::Integer(tid)],
            );
            uow.event("timesheet.locked", "timesheets", tid, json!({}));
            count += 1;
        }
    }
    if count > 0 {
        uow.commit().await?;
    }
    Ok(count)
}

pub async fn delete_timesheet(
    db: &Connection,
    org_id: i64,
    _user_id: i64,
    timesheet_id: i64,
    is_admin: bool,
) -> Result<(), AppError> {
    if !is_admin {
        return Err(AppError::Forbidden);
    }
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let row = crate::db::verify_child(&tx, org_id, "timesheets", timesheet_id).await?;
    if row.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::BadRequest(
            "Archive this timesheet before deleting it.".into(),
        ));
    }
    let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
    let emp_id = row.get("employee_id").and_then(|v| v.as_i64()).unwrap_or(0);
    let work_date = row.get("work_date").and_then(|v| v.as_str()).unwrap_or("");
    if status == "APPROVED"
        || status == "LOCKED"
        || row.get("invoice_id").is_some_and(|value| !value.is_null())
    {
        return Err(AppError::CustomForbidden(
            "Cannot delete approved, locked, or billed timesheets".into(),
        ));
    }
    if !work_date.is_empty() && is_period_locked_by_payroll(&tx, org_id, emp_id, work_date).await? {
        return Err(AppError::CustomForbidden(
            "Period locked by approved payroll run".into(),
        ));
    }
    tx.execute(
        "DELETE FROM timesheets WHERE org_id = ? AND id = ?",
        [org_id, timesheet_id],
    )
    .await?;
    crate::db::emit_event(
        &tx,
        org_id,
        "timesheet.deleted",
        "timesheets",
        timesheet_id,
        None,
        Some(_user_id),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn set_timesheet_archived(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    timesheet_id: i64,
    archived: bool,
    is_admin: bool,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let row = crate::db::verify_child(&tx, org_id, "timesheets", timesheet_id).await?;
    let is_archived = row.get("archived_at").is_some_and(|value| !value.is_null());
    if is_archived == archived {
        return Err(AppError::Conflict(
            "Timesheet is already in the requested state.".into(),
        ));
    }
    let status = row.get("status").and_then(Value::as_str).unwrap_or("");
    let processed = status == "APPROVED"
        || status == "LOCKED"
        || row.get("invoice_id").is_some_and(|value| !value.is_null());
    if archived && processed && !is_admin {
        return Err(AppError::Forbidden);
    }
    if !archived && !processed {
        let employee_id = row.get("employee_id").and_then(Value::as_i64).unwrap_or(0);
        let date = row.get("work_date").and_then(Value::as_str).unwrap_or("");
        let hours = row
            .get("total_hours")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        let existing =
            logged_hours_excluding(&tx, org_id, employee_id, date, &HashSet::new()).await?;
        if existing + hours > MAX_HOURS_PER_DAY {
            return Err(AppError::Conflict(
                "Restoring this timesheet would exceed the daily hours limit.".into(),
            ));
        }
    }
    tx.execute(if archived { "UPDATE timesheets SET archived_at = datetime('now'), updated_at = datetime('now') WHERE org_id = ? AND id = ?" } else { "UPDATE timesheets SET archived_at = NULL, updated_at = datetime('now') WHERE org_id = ? AND id = ?" }, [org_id, timesheet_id]).await?;
    crate::db::emit_event(
        &tx,
        org_id,
        if archived {
            "timesheet.archived"
        } else {
            "timesheet.restored"
        },
        "timesheets",
        timesheet_id,
        None,
        Some(user_id),
    )
    .await?;
    tx.commit().await?;
    get_timesheet(db, org_id, timesheet_id, is_admin).await
}

pub async fn list_archived_timesheets(
    db: &Connection,
    org_id: i64,
    q: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    let term = q
        .unwrap_or("")
        .trim()
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    let pattern = format!("%{term}%");
    let mut rows = db.query("SELECT t.id, t.work_date, t.total_hours, t.status, t.invoice_id, e.name AS employee_name FROM timesheets t JOIN employees e ON e.id = t.employee_id AND e.org_id = t.org_id WHERE t.org_id = ? AND t.archived_at IS NOT NULL AND (e.name LIKE ? ESCAPE '\\' OR t.work_date LIKE ? ESCAPE '\\') ORDER BY t.archived_at DESC, t.id DESC LIMIT ? OFFSET ?", (org_id, pattern.clone(), pattern, limit.map(|n| n.clamp(1, 101)).unwrap_or(-1), offset.unwrap_or(0).max(0))).await?;
    let mut records = Vec::new();
    while let Some(row) = rows.next().await? {
        records.push(row_to_json(&row)?);
    }
    Ok(records)
}

pub async fn get_timesheets_summary(
    db: &Connection,
    org_id: i64,
    employee_id: Option<i64>,
    project_id: Option<i64>,
    start_date: Option<&str>,
    end_date: Option<&str>,
    is_admin: bool,
) -> Result<Value, AppError> {
    let mut sql = String::from(
        "SELECT * FROM timesheets WHERE org_id = ? AND (archived_at IS NULL OR status IN ('APPROVED', 'LOCKED') OR invoice_id IS NOT NULL)",
    );
    let mut params = vec![libsql::Value::Integer(org_id)];

    if let Some(emp_id) = employee_id {
        sql.push_str(" AND employee_id = ?");
        params.push(libsql::Value::Integer(emp_id));
    }
    if let Some(pid) = project_id {
        sql.push_str(" AND project_id = ?");
        params.push(libsql::Value::Integer(pid));
    }
    if let Some(sd) = start_date {
        sql.push_str(" AND work_date >= ?");
        params.push(libsql::Value::Text(sd.to_string()));
    }
    if let Some(ed) = end_date {
        sql.push_str(" AND work_date <= ?");
        params.push(libsql::Value::Text(ed.to_string()));
    }

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(params).await?;

    let mut tot_hours: f64 = 0.0;
    let mut reg_hours: f64 = 0.0;
    let mut ot_hours: f64 = 0.0;
    let mut billable_hours: f64 = 0.0;
    let mut non_billable_hours: f64 = 0.0;
    let mut billable_amt: i64 = 0;
    let mut cost_amt: i64 = 0;
    let mut count: i64 = 0;
    let mut by_status = serde_json::Map::new();

    while let Some(r) = rows.next().await? {
        let m = row_to_json_map(&r)?;
        let th = m.get("total_hours").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let rh = m
            .get("regular_hours")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let oh = m
            .get("overtime_hours")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let is_bill = m.get("is_billable").and_then(|v| v.as_i64()).unwrap_or(1) != 0;
        let b_amt = m
            .get("billable_amount_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let c_amt = m
            .get("cost_amount_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let st = m.get("status").and_then(|v| v.as_str()).unwrap_or("DRAFT");

        tot_hours += th;
        reg_hours += rh;
        ot_hours += oh;
        if is_bill {
            billable_hours += th;
            billable_amt += b_amt;
        } else {
            non_billable_hours += th;
        }
        cost_amt += c_amt;
        count += 1;

        let cur_st = by_status.entry(st.to_string()).or_insert_with(|| json!(0));
        if let Some(c) = cur_st.as_i64() {
            *cur_st = json!(c + 1);
        }
    }

    let mut out = json!({
        "entries_count": count,
        "total_hours": ((tot_hours * 100.0).round()) / 100.0,
        "regular_hours": ((reg_hours * 100.0).round()) / 100.0,
        "overtime_hours": ((ot_hours * 100.0).round()) / 100.0,
        "billable_hours": ((billable_hours * 100.0).round()) / 100.0,
        "non_billable_hours": ((non_billable_hours * 100.0).round()) / 100.0,
        "billable_amount_minor": billable_amt,
        "billable_amount": (billable_amt as f64) / 100.0,
        "status_breakdown": by_status,
    });

    if is_admin {
        out.as_object_mut()
            .unwrap()
            .insert("cost_amount_minor".to_string(), json!(cost_amt));
        out.as_object_mut()
            .unwrap()
            .insert("cost_amount".to_string(), json!((cost_amt as f64) / 100.0));
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workforce_policy_defaults_and_sun_thu_rest_days() {
        let uae = json!({ "country": "AE" });
        let policy = policy_from_meta_json(Some(&uae));
        assert_eq!(policy.work_week_schedule, "sun_thu");
        assert_eq!(policy.week_start_day, 6);
        assert_eq!(policy.work_days_of_week, vec![6, 0, 1, 2, 3]);
        // 2026-03-06 is Friday, 2026-03-07 is Saturday, 2026-03-08 is Sunday.
        let fri = NaiveDate::from_ymd_opt(2026, 3, 6).unwrap();
        let sat = NaiveDate::from_ymd_opt(2026, 3, 7).unwrap();
        let sun = NaiveDate::from_ymd_opt(2026, 3, 8).unwrap();
        assert!(policy.is_rest_day(fri));
        assert!(policy.is_rest_day(sat));
        assert!(!policy.is_rest_day(sun));
        assert_eq!(
            policy.week_window(fri),
            (
                NaiveDate::from_ymd_opt(2026, 3, 1).unwrap(),
                NaiveDate::from_ymd_opt(2026, 3, 7).unwrap(),
            )
        );
    }

    #[test]
    fn workforce_policy_parses_caps_and_string_multipliers() {
        let meta = json!({
            "work_week_schedule": "mon_sat",
            "standard_hours_per_day": "8",
            "standard_hours_per_week": 48,
            "max_hours_per_day": 12,
            "max_hours_per_week": "60",
            "max_hours_enforcement": "admin_override",
            "overtime_multiplier": "1.75",
            "weekend_overtime_multiplier": "2.0",
            "allow_rest_day_logging": false,
            "overtime_calculation_mode": "both"
        });
        let policy = policy_from_meta_json(Some(&meta));
        assert_eq!(policy.week_start_day, 0);
        assert_eq!(policy.std_daily, 8.0);
        assert_eq!(policy.std_weekly, 48.0);
        assert_eq!(policy.max_daily, 12.0);
        assert_eq!(policy.max_weekly, 60.0);
        assert_eq!(policy.max_enforcement, "admin_override");
        assert!(!policy.allow_rest_day_logging);
        assert_eq!(policy.overtime_mode, "both");
        assert!((policy.ot_multiplier - 1.75).abs() < 1e-9);
        assert!((policy.weekend_ot_multiplier - 2.0).abs() < 1e-9);
    }
}
