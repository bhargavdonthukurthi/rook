use chrono::{Datelike, NaiveDate, Utc};
use std::collections::{HashMap, HashSet};

use libsql::Connection;
use serde_json::{Value, json};

use crate::db::row::{row_to_json, row_to_json_map};
use crate::db::uow::UnitOfWork;
use crate::error::AppError;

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
    let threshold = rate_res
        .get("standard_hours_per_day")
        .and_then(|v| v.as_f64())
        .unwrap_or(8.0);

    if cost_rate_minor > 0 {
        let raw_cost_rate = cost_rate_minor;
        if pay_type == "monthly_salary" || pay_type == "monthly_with_lop" {
            let std_week = rate_res
                .get("standard_hours_per_week")
                .and_then(|v| v.as_f64())
                .unwrap_or(40.0);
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
                cost_ot_rate_minor = ((cost_rate_minor as f64) * 1.5).round() as i64;
            }
            cost_ot_rate_minor = cost_ot_rate_minor.max(cost_rate_minor);
        } else if pay_type == "annual_salary" {
            let std_week = rate_res
                .get("standard_hours_per_week")
                .and_then(|v| v.as_f64())
                .unwrap_or(40.0);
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
                cost_ot_rate_minor = ((cost_rate_minor as f64) * 1.5).round() as i64;
            }
            cost_ot_rate_minor = cost_ot_rate_minor.max(cost_rate_minor);
        } else if pay_type == "daily" || pay_type == "shift" {
            let std_day = if threshold > 0.0 { threshold } else { 8.0 };
            cost_rate_minor = 1.max(((cost_rate_minor as f64) / std_day).round() as i64);
            if cost_ot_rate_minor >= (raw_cost_rate / 2) {
                cost_ot_rate_minor = 1.max(((cost_ot_rate_minor as f64) / std_day).round() as i64);
            } else if cost_ot_rate_minor <= 0 {
                cost_ot_rate_minor = ((cost_rate_minor as f64) * 1.5).round() as i64;
            }
            cost_ot_rate_minor = cost_ot_rate_minor.max(cost_rate_minor);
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
    let bill_ot_rate =
        billing_overtime_rate_minor.unwrap_or_else(|| ((bill_rate as f64) * 1.5).round() as i64);

    let sun_factor = sunday_cost_factor(&rate_res, work_date);
    let cost_amount_minor = if (sun_factor - 1.0).abs() > 0.0001 {
        ((reg + ot) * (cost_rate_minor as f64) * sun_factor).round() as i64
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
         WHERE t.org_id = ?",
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
}

/// A validated, rate-resolved write that has not been executed yet.
pub struct PreparedSave {
    pub id: Option<i64>,
    sql: String,
    params: Vec<libsql::Value>,
    event_payload: Value,
}

impl PreparedSave {
    fn queue(self, uow: &mut UnitOfWork<'_>, user_id: i64, single: bool) {
        let mut payload = self.event_payload;
        match self.id {
            Some(tid) => {
                uow.add(self.sql, self.params);
                uow.event("timesheet.updated", "timesheets", tid, payload);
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
             WHERE org_id = ? AND employee_id = ? AND work_date = ?",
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
    let employee_id = payload
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    crate::db::verify_child(db, org_id, "employees", employee_id).await?;

    if let Some(pid) = payload.get("project_id").and_then(|v| v.as_i64()) {
        crate::db::verify_child(db, org_id, "projects", pid).await?;
    }
    if let Some(cid) = payload.get("contract_id").and_then(|v| v.as_i64()) {
        crate::db::verify_child(db, org_id, "contracts", cid).await?;
    }

    let existing = if let Some(tid) = timesheet_id {
        let ex = crate::db::verify_child(db, org_id, "timesheets", tid).await?;
        let ex_status = ex.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if ex_status == "LOCKED" {
            return Err(AppError::BadRequest(
                "Locked timesheets cannot be modified".to_string(),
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

    let mut exclude_ids = batch.exclude_ids.clone();
    if let Some(tid) = timesheet_id {
        exclude_ids.insert(tid);
    }
    let day_key = (employee_id, work_date.to_string());
    let already_logged = logged_hours_excluding(db, org_id, employee_id, work_date, &exclude_ids)
        .await?
        + batch.pending_hours.get(&day_key).copied().unwrap_or(0.0);
    if already_logged + tot_hours > MAX_HOURS_PER_DAY + 1e-9 {
        return Err(AppError::BadRequest(format!(
            "A worker cannot log more than {MAX_HOURS_PER_DAY} hours on {work_date} \
             ({already_logged} h already logged)"
        )));
    }
    *batch.pending_hours.entry(day_key).or_insert(0.0) += tot_hours;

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

    let rates = resolve_timesheet_rates(
        db,
        org_id,
        employee_id,
        work_date,
        tot_hours,
        payload.get("regular_hours").and_then(|v| v.as_f64()),
        payload.get("overtime_hours").and_then(|v| v.as_f64()),
        payload.get("billing_rate_minor").and_then(|v| v.as_i64()),
        payload
            .get("billing_overtime_rate_minor")
            .and_then(|v| v.as_i64()),
        is_billable,
        project_id,
        Some(location),
    )
    .await?;

    let mut cost_rate_m = rates.cost_rate_minor;
    let mut cost_ot_m = rates.cost_overtime_rate_minor;
    let mut cost_amount_m = rates.cost_amount_minor;

    if is_admin {
        if let Some(cr) = payload.get("cost_rate_minor").and_then(|v| v.as_i64()) {
            cost_rate_m = cr;
            cost_ot_m = payload
                .get("cost_overtime_rate_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or_else(|| ((cost_rate_m as f64) * 1.5).round() as i64);
            cost_amount_m = (rates.regular_hours * (cost_rate_m as f64)
                + rates.overtime_hours * (cost_ot_m as f64))
                .round() as i64;
        }
    }

    let meta_str = match payload.get("meta_json") {
        Some(Value::Object(m)) => serde_json::to_string(m).unwrap_or_else(|_| "{}".to_string()),
        Some(Value::String(s)) => s.clone(),
        _ => "{}".to_string(),
    };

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
    let mut batch = BatchContext::default();
    let prepared = prepare_timesheet_save(
        db,
        org_id,
        payload,
        timesheet_id,
        user_id,
        is_admin,
        &mut batch,
    )
    .await?;
    let mut uow = UnitOfWork::new(db, org_id);
    let existing_id = prepared.id;
    prepared.queue(&mut uow, user_id, true);
    let committed_id = uow.commit().await?;
    get_timesheet(db, org_id, existing_id.unwrap_or(committed_id), is_admin).await
}

/// Saves one worker's whole week (creates, edits and removals) in a single
/// transaction, so a failure leaves the week exactly as it was.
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

    let mut batch = BatchContext::default();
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

    let mut uow = UnitOfWork::new(db, org_id);
    let mut created = 0_i64;
    let mut updated = 0_i64;
    let mut deleted = 0_i64;

    for tid in &delete_ids {
        let row = crate::db::verify_child(db, org_id, "timesheets", *tid).await?;
        let owner = row.get("employee_id").and_then(|v| v.as_i64());
        let date = row.get("work_date").and_then(|v| v.as_str()).unwrap_or("");
        if owner != Some(employee_id) || !in_week(date) {
            return Err(AppError::BadRequest(format!(
                "Timesheet {tid} is not part of this worker's week"
            )));
        }
        let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if status == "LOCKED" || (status == "APPROVED" && !is_admin) {
            return Err(AppError::CustomForbidden(
                "Cannot delete approved or locked timesheets".to_string(),
            ));
        }
        uow.add(
            "DELETE FROM timesheets WHERE org_id = ? AND id = ?",
            vec![libsql::Value::Integer(org_id), libsql::Value::Integer(*tid)],
        );
        uow.event("timesheet.deleted", "timesheets", *tid, json!({}));
        deleted += 1;
    }

    for entry in &entries {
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
            let row = crate::db::verify_child(db, org_id, "timesheets", tid).await?;
            let owner = row.get("employee_id").and_then(|v| v.as_i64());
            let old_date = row.get("work_date").and_then(|v| v.as_str()).unwrap_or("");
            if owner != Some(employee_id) || !in_week(old_date) {
                return Err(AppError::BadRequest(format!(
                    "Timesheet {tid} is not part of this worker's week"
                )));
            }
        }
        entry["employee_id"] = json!(employee_id);
        let prepared = prepare_timesheet_save(
            db,
            org_id,
            &entry,
            existing_id,
            user_id,
            is_admin,
            &mut batch,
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
        uow.commit().await?;
    }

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
    let mut count = 0;
    let mut uow = UnitOfWork::new(db, org_id);
    for &tid in timesheet_ids {
        let row = crate::db::verify_child(db, org_id, "timesheets", tid).await?;
        let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if status == "DRAFT" || status == "REJECTED" {
            uow.add(
                "UPDATE timesheets SET status = 'SUBMITTED', submitted_at = (datetime('now')), \
                 rejection_reason = '', updated_at = (datetime('now')) WHERE org_id = ? AND id = ?",
                vec![libsql::Value::Integer(org_id), libsql::Value::Integer(tid)],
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
    let mut count = 0;
    let mut uow = UnitOfWork::new(db, org_id);
    for &tid in timesheet_ids {
        let row = crate::db::verify_child(db, org_id, "timesheets", tid).await?;
        let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if status == "SUBMITTED" {
            uow.add(
                "UPDATE timesheets SET status = 'APPROVED', approved_at = (datetime('now')), \
                 approved_by_user_id = ?, updated_at = (datetime('now')) WHERE org_id = ? AND id = ?",
                vec![
                    libsql::Value::Integer(user_id),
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
    let row = crate::db::verify_child(db, org_id, "timesheets", timesheet_id).await?;
    let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if (status == "APPROVED" || status == "LOCKED") && !is_admin {
        return Err(AppError::CustomForbidden(
            "Cannot delete approved or locked timesheets".to_string(),
        ));
    }
    let mut uow = UnitOfWork::new(db, org_id);
    uow.add(
        "DELETE FROM timesheets WHERE org_id = ? AND id = ?",
        vec![
            libsql::Value::Integer(org_id),
            libsql::Value::Integer(timesheet_id),
        ],
    );
    uow.event("timesheet.deleted", "timesheets", timesheet_id, json!({}));
    uow.commit().await?;
    Ok(())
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
    let mut sql = String::from("SELECT * FROM timesheets WHERE org_id = ?");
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
        "total_entries": count,
        "total_hours": ((tot_hours * 100.0).round()) / 100.0,
        "regular_hours": ((reg_hours * 100.0).round()) / 100.0,
        "overtime_hours": ((ot_hours * 100.0).round()) / 100.0,
        "billable_hours": ((billable_hours * 100.0).round()) / 100.0,
        "non_billable_hours": ((non_billable_hours * 100.0).round()) / 100.0,
        "billable_amount_minor": billable_amt,
        "billable_amount": (billable_amt as f64) / 100.0,
        "by_status": by_status,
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
