use std::collections::{HashMap, HashSet};

use chrono::{Datelike, NaiveDate, Utc};
use libsql::Connection;
use serde_json::{Value, json};

use crate::db::row::row_to_json;
use crate::db::timesheets::resolve_worker_rate;
use crate::db::uow::UnitOfWork;
use crate::error::AppError;

// =========================================================================
// Pay Groups
// =========================================================================

pub fn shape_pay_group(row: Value) -> Value {
    let mut map = match row {
        Value::Object(m) => m,
        _ => return row,
    };
    let std_day = map
        .get("standard_hours_per_day")
        .and_then(|v| v.as_f64())
        .unwrap_or(8.0);
    let std_week = map
        .get("standard_hours_per_week")
        .and_then(|v| v.as_f64())
        .unwrap_or(40.0);
    map.insert("standard_hours_per_day".to_string(), json!(std_day));
    map.insert("standard_hours_per_week".to_string(), json!(std_week));

    if let Some(Value::String(s)) = map.get("meta_json") {
        let parsed: Value = serde_json::from_str(s).unwrap_or(json!({}));
        map.insert("meta_json".to_string(), parsed);
    }
    Value::Object(map)
}

pub async fn list_pay_groups(db: &Connection, org_id: i64) -> Result<Vec<Value>, AppError> {
    let stmt = db
        .prepare(
            "SELECT * FROM pay_groups WHERE org_id = ? AND archived_at IS NULL ORDER BY name ASC",
        )
        .await?;
    let mut rows = stmt.query([org_id]).await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(shape_pay_group(row_to_json(&r)?));
    }
    Ok(out)
}

pub async fn get_pay_group(db: &Connection, org_id: i64, group_id: i64) -> Result<Value, AppError> {
    let row = crate::db::verify_child(db, org_id, "pay_groups", group_id).await?;
    Ok(shape_pay_group(row))
}

pub async fn save_pay_group(
    db: &Connection,
    org_id: i64,
    payload: &Value,
    group_id: Option<i64>,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let db = &tx;
    let name = payload.get("name").and_then(|v| v.as_str()).unwrap_or("");
    let frequency = payload
        .get("frequency")
        .and_then(|v| v.as_str())
        .unwrap_or("MONTHLY");
    let std_day = payload
        .get("standard_hours_per_day")
        .and_then(|v| v.as_f64())
        .unwrap_or(8.0);
    let std_week = payload
        .get("standard_hours_per_week")
        .and_then(|v| v.as_f64())
        .unwrap_or(40.0);
    let description = payload
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let meta_str = match payload.get("meta_json") {
        Some(Value::Object(m)) => serde_json::to_string(m).unwrap_or_else(|_| "{}".to_string()),
        Some(Value::String(s)) => s.clone(),
        _ => "{}".to_string(),
    };

    let mut uow = UnitOfWork::new(db, org_id);
    let final_id: i64;

    if let Some(gid) = group_id {
        let group = crate::db::verify_child(db, org_id, "pay_groups", gid).await?;
        if group
            .get("archived_at")
            .is_some_and(|value| !value.is_null())
        {
            return Err(AppError::Conflict(
                "Restore this pay group before editing it.".into(),
            ));
        }
        uow.add(
            "UPDATE pay_groups SET \
                name = ?, frequency = ?, standard_hours_per_day = ?, \
                standard_hours_per_week = ?, description = ?, meta_json = ?, updated_at = datetime('now') \
             WHERE id = ? AND org_id = ?",
            vec![
                libsql::Value::Text(name.to_string()),
                libsql::Value::Text(frequency.to_string()),
                libsql::Value::Real(std_day),
                libsql::Value::Real(std_week),
                libsql::Value::Text(description.to_string()),
                libsql::Value::Text(meta_str),
                libsql::Value::Integer(gid),
                libsql::Value::Integer(org_id),
            ],
        );
        uow.event(
            "pay_group.updated",
            "pay_groups",
            gid,
            json!({ "name": name, "frequency": frequency }),
        );
        uow.commit_in_transaction().await?;
        final_id = gid;
    } else {
        let _step = uow.add(
            "INSERT INTO pay_groups ( \
                org_id, name, frequency, standard_hours_per_day, \
                standard_hours_per_week, description, meta_json \
             ) VALUES (?, ?, ?, ?, ?, ?, ?)",
            vec![
                libsql::Value::Integer(org_id),
                libsql::Value::Text(name.to_string()),
                libsql::Value::Text(frequency.to_string()),
                libsql::Value::Real(std_day),
                libsql::Value::Real(std_week),
                libsql::Value::Text(description.to_string()),
                libsql::Value::Text(meta_str),
            ],
        );
        uow.event(
            "pay_group.created",
            "pay_groups",
            crate::db::uow::EntityId::Latest("pay_groups"),
            json!({ "name": name, "frequency": frequency }),
        );
        final_id = uow.commit_in_transaction().await?;
    }

    let result = get_pay_group(db, org_id, final_id).await?;
    tx.commit().await?;
    Ok(result)
}

pub async fn delete_pay_group(db: &Connection, org_id: i64, group_id: i64) -> Result<(), AppError> {
    crate::db::payroll_setup_archives::delete(db, org_id, "groups", group_id).await
}

// =========================================================================
// Pay Rate Rules
// =========================================================================

pub fn shape_pay_rate_rule(row: Value) -> Value {
    let mut map = match row {
        Value::Object(m) => m,
        _ => return row,
    };
    let rate_m = map.get("rate_minor").and_then(|v| v.as_i64()).unwrap_or(0);
    let ot_rate_m = map
        .get("overtime_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    map.insert("rate".to_string(), json!((rate_m as f64) / 100.0));
    map.insert(
        "overtime_rate".to_string(),
        json!((ot_rate_m as f64) / 100.0),
    );

    if let Some(Value::String(s)) = map.get("meta_json") {
        let parsed: Value = serde_json::from_str(s).unwrap_or(json!({}));
        map.insert("meta_json".to_string(), parsed);
    }
    Value::Object(map)
}

pub async fn list_pay_rate_rules(
    db: &Connection,
    org_id: i64,
    employee_id: Option<i64>,
    project_id: Option<i64>,
    rule_type: Option<&str>,
    is_active: Option<bool>,
) -> Result<Vec<Value>, AppError> {
    let mut sql =
        String::from("SELECT * FROM pay_rate_rules WHERE org_id = ? AND archived_at IS NULL");
    let mut params = vec![libsql::Value::Integer(org_id)];

    if let Some(emp_id) = employee_id {
        sql.push_str(" AND (employee_id = ? OR employee_id IS NULL)");
        params.push(libsql::Value::Integer(emp_id));
    }
    if let Some(pid) = project_id {
        sql.push_str(" AND (project_id = ? OR project_id IS NULL)");
        params.push(libsql::Value::Integer(pid));
    }
    if let Some(rt) = rule_type {
        sql.push_str(" AND rule_type = ?");
        params.push(libsql::Value::Text(rt.to_string()));
    }
    if let Some(ia) = is_active {
        let today = crate::db::customer_accounts::org_today(db, org_id).await?;
        if ia {
            sql.push_str(" AND (effective_to IS NULL OR effective_to >= ?)");
        } else {
            sql.push_str(" AND effective_to IS NOT NULL AND effective_to < ?");
        }
        params.push(libsql::Value::Text(today));
    }
    sql.push_str(" ORDER BY id DESC");

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(params).await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(shape_pay_rate_rule(row_to_json(&r)?));
    }
    Ok(out)
}

pub async fn save_pay_rate_rule(
    db: &Connection,
    org_id: i64,
    payload: &Value,
    rule_id: Option<i64>,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let db = &tx;
    let rule_type = payload
        .get("rule_type")
        .and_then(|v| v.as_str())
        .unwrap_or("WORKER_PROJECT");
    let employee_id = payload.get("employee_id").and_then(|v| v.as_i64());
    let project_id = payload.get("project_id").and_then(|v| v.as_i64());
    let location = payload
        .get("location")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let role = payload.get("role").and_then(|v| v.as_str()).unwrap_or("");
    let curr = payload
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("₹");
    let effective_from = payload
        .get("effective_from")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let effective_to = payload.get("effective_to").and_then(|v| v.as_str());
    let notes = payload.get("notes").and_then(|v| v.as_str()).unwrap_or("");

    let mut rate_m = payload
        .get("rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    if rate_m == 0 {
        if let Some(r) = payload.get("rate").and_then(|v| v.as_f64()) {
            rate_m = (r * 100.0).round() as i64;
        }
    }

    let mut ot_rate_m = payload
        .get("overtime_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    if ot_rate_m == 0 {
        if let Some(r) = payload.get("overtime_rate").and_then(|v| v.as_f64()) {
            ot_rate_m = (r * 100.0).round() as i64;
        } else if rate_m > 0 {
            ot_rate_m = ((rate_m as f64) * 1.5).round() as i64;
        }
    }

    let meta_str = match payload.get("meta_json") {
        Some(Value::Object(m)) => serde_json::to_string(m).unwrap_or_else(|_| "{}".to_string()),
        Some(Value::String(s)) => s.clone(),
        _ => "{}".to_string(),
    };

    let mut uow = UnitOfWork::new(db, org_id);
    let final_id: i64;

    if let Some(rid) = rule_id {
        let rule = crate::db::verify_child(db, org_id, "pay_rate_rules", rid).await?;
        if rule
            .get("archived_at")
            .is_some_and(|value| !value.is_null())
        {
            return Err(AppError::Conflict(
                "Restore this pay rate rule before editing it.".into(),
            ));
        }
        uow.add(
            "UPDATE pay_rate_rules SET \
                rule_type = ?, employee_id = ?, project_id = ?, location = ?, role = ?, \
                rate_minor = ?, overtime_rate_minor = ?, currency = ?, \
                effective_from = ?, effective_to = ?, notes = ?, meta_json = ?, updated_at = datetime('now') \
             WHERE id = ? AND org_id = ?",
            vec![
                libsql::Value::Text(rule_type.to_string()),
                employee_id.map(libsql::Value::Integer).unwrap_or(libsql::Value::Null),
                project_id.map(libsql::Value::Integer).unwrap_or(libsql::Value::Null),
                libsql::Value::Text(location.to_string()),
                libsql::Value::Text(role.to_string()),
                libsql::Value::Integer(rate_m),
                libsql::Value::Integer(ot_rate_m),
                libsql::Value::Text(curr.to_string()),
                libsql::Value::Text(effective_from.to_string()),
                effective_to.map(|s| libsql::Value::Text(s.to_string())).unwrap_or(libsql::Value::Null),
                libsql::Value::Text(notes.to_string()),
                libsql::Value::Text(meta_str),
                libsql::Value::Integer(rid),
                libsql::Value::Integer(org_id),
            ],
        );
        uow.event(
            "pay_rate_rule.updated",
            "pay_rate_rules",
            rid,
            json!({ "rule_type": rule_type }),
        );
        uow.commit_in_transaction().await?;
        final_id = rid;
    } else {
        let _step = uow.add(
            "INSERT INTO pay_rate_rules ( \
                org_id, rule_type, employee_id, project_id, location, role, \
                rate_minor, overtime_rate_minor, currency, effective_from, effective_to, \
                notes, meta_json \
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            vec![
                libsql::Value::Integer(org_id),
                libsql::Value::Text(rule_type.to_string()),
                employee_id
                    .map(libsql::Value::Integer)
                    .unwrap_or(libsql::Value::Null),
                project_id
                    .map(libsql::Value::Integer)
                    .unwrap_or(libsql::Value::Null),
                libsql::Value::Text(location.to_string()),
                libsql::Value::Text(role.to_string()),
                libsql::Value::Integer(rate_m),
                libsql::Value::Integer(ot_rate_m),
                libsql::Value::Text(curr.to_string()),
                libsql::Value::Text(effective_from.to_string()),
                effective_to
                    .map(|s| libsql::Value::Text(s.to_string()))
                    .unwrap_or(libsql::Value::Null),
                libsql::Value::Text(notes.to_string()),
                libsql::Value::Text(meta_str),
            ],
        );
        uow.event(
            "pay_rate_rule.created",
            "pay_rate_rules",
            crate::db::uow::EntityId::Latest("pay_rate_rules"),
            json!({
                "rule_type": rule_type,
                "employee_id": employee_id,
                "project_id": project_id
            }),
        );
        final_id = uow.commit_in_transaction().await?;
    }

    let stmt = db
        .prepare("SELECT * FROM pay_rate_rules WHERE org_id = ? AND id = ?")
        .await?;
    let mut rows = stmt.query([org_id, final_id]).await?;
    let result = if let Some(r) = rows.next().await? {
        shape_pay_rate_rule(row_to_json(&r)?)
    } else {
        return Err(AppError::ResourceNotFound);
    };
    drop(rows);
    drop(stmt);
    tx.commit().await?;
    Ok(result)
}

pub async fn delete_pay_rate_rule(
    db: &Connection,
    org_id: i64,
    rule_id: i64,
) -> Result<(), AppError> {
    crate::db::payroll_setup_archives::delete(db, org_id, "rules", rule_id).await
}

// =========================================================================
// Payroll Runs & Calculation Engine
// =========================================================================

enum EmployeeIdsPatch {
    Omitted,
    ResetAll,
    Selected(Vec<i64>),
}

const INVALID_STORED_EMP_IDS_MSG: &str = "This payroll run has an invalid saved employee selection. Edit the run to select valid employees or reset it to all eligible employees.";
const INVALID_STORED_EMP_IDS_CALC_MSG: &str = "This payroll run has an invalid saved employee selection and cannot be calculated. Edit the run to select valid employees or reset it to all eligible employees.";
const INVALID_STORED_EMP_IDS_APPROVE_MSG: &str = "This payroll run has an invalid saved employee selection and cannot be approved. Edit the run to select valid employees or reset it to all eligible employees.";
const INVALID_STORED_EMP_IDS_PERIOD_MSG: &str = "This payroll run has an invalid saved employee selection. Explicitly select valid employees or reset the selection to all eligible employees before changing the pay period.";

fn parse_non_empty_employee_ids(val: &Value) -> Result<Vec<i64>, AppError> {
    let arr = val.as_array().ok_or_else(|| {
        AppError::BadRequest(
            "employee_ids must be a non-empty array of positive integer employee IDs or null"
                .to_string(),
        )
    })?;
    if arr.is_empty() {
        return Err(AppError::BadRequest(
            "Select at least one employee, or omit/set null for all eligible employees".to_string(),
        ));
    }
    let mut ids = Vec::with_capacity(arr.len());
    for item in arr {
        let id = item.as_i64().filter(|&id| id > 0).ok_or_else(|| {
            AppError::BadRequest(
                "employee_ids must contain only positive integer employee IDs".to_string(),
            )
        })?;
        ids.push(id);
    }
    ids.sort_unstable();
    ids.dedup();
    Ok(ids)
}

fn parse_employee_ids_patch(payload: &Value) -> Result<EmployeeIdsPatch, AppError> {
    let obj = payload.as_object().ok_or_else(|| {
        AppError::BadRequest("Payroll run payload must be a JSON object".to_string())
    })?;
    match obj.get("employee_ids") {
        None => Ok(EmployeeIdsPatch::Omitted),
        Some(Value::Null) => Ok(EmployeeIdsPatch::ResetAll),
        Some(val) => Ok(EmployeeIdsPatch::Selected(parse_non_empty_employee_ids(
            val,
        )?)),
    }
}

fn decode_stored_employee_ids_with_message(
    val: Option<&Value>,
    invalid_msg: &str,
) -> Result<Option<Vec<i64>>, AppError> {
    match val {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => {
            let parsed: Value = serde_json::from_str(s)
                .map_err(|_| AppError::BadRequest(invalid_msg.to_string()))?;
            parse_non_empty_employee_ids(&parsed)
                .map(Some)
                .map_err(|_| AppError::BadRequest(invalid_msg.to_string()))
        }
        Some(arr @ Value::Array(_)) => parse_non_empty_employee_ids(arr)
            .map(Some)
            .map_err(|_| AppError::BadRequest(invalid_msg.to_string())),
        Some(_) => Err(AppError::BadRequest(invalid_msg.to_string())),
    }
}

pub(crate) fn decode_stored_employee_ids(
    val: Option<&Value>,
) -> Result<Option<Vec<i64>>, AppError> {
    decode_stored_employee_ids_with_message(val, INVALID_STORED_EMP_IDS_MSG)
}

fn raw_stored_employee_ids_json(val: Option<&Value>) -> Option<String> {
    match val {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(other) => Some(other.to_string()),
    }
}

fn employee_scope_event_summary(raw_json: Option<&str>) -> Value {
    let val = raw_json.map(|s| Value::String(s.to_string()));
    match decode_stored_employee_ids(val.as_ref()) {
        Ok(None) => json!({ "mode": "all" }),
        Ok(Some(ids)) => json!({ "mode": "selected", "count": ids.len() }),
        Err(_) => json!({ "mode": "invalid" }),
    }
}

pub fn shape_payroll_run(row: Value) -> Value {
    let mut map = match row {
        Value::Object(m) => m,
        _ => return row,
    };
    match decode_stored_employee_ids(map.get("employee_ids_json")) {
        Ok(None) => {
            map.insert("employee_ids".to_string(), Value::Null);
            map.insert("employee_ids_invalid".to_string(), Value::Bool(false));
        }
        Ok(Some(ids)) => {
            map.insert("employee_ids".to_string(), json!(ids));
            map.insert("employee_ids_invalid".to_string(), Value::Bool(false));
        }
        Err(_) => {
            map.insert("employee_ids".to_string(), Value::Null);
            map.insert("employee_ids_invalid".to_string(), Value::Bool(true));
        }
    }

    let parsed_meta = match map.get("meta_json") {
        Some(Value::String(s)) => serde_json::from_str::<Value>(s).unwrap_or(json!({})),
        Some(Value::Object(obj)) => Value::Object(obj.clone()),
        _ => json!({}),
    };
    let exceptions = parsed_meta.get("exceptions").cloned().unwrap_or(json!([]));
    let overrides = parsed_meta.get("overrides").cloned().unwrap_or(json!([]));
    map.insert("exceptions".to_string(), exceptions);
    map.insert("overrides".to_string(), overrides);
    map.insert("meta_json".to_string(), parsed_meta);
    Value::Object(map)
}

pub async fn eligible_employees(
    db: &Connection,
    org_id: i64,
    period_start: &str,
    period_end: &str,
) -> Result<Vec<Value>, AppError> {
    let stmt = db
        .prepare(
            "SELECT * FROM employees WHERE org_id = ? AND worker_type = 'employee' AND (status = 'Active' OR (status = 'Terminated' AND leaving_date IS NOT NULL)) \
             AND joining_date <= ? AND (leaving_date IS NULL OR leaving_date >= ?) ORDER BY id ASC",
        )
        .await
        ?;
    let mut rows = stmt
        .query([
            libsql::Value::Integer(org_id),
            libsql::Value::Text(period_end.to_string()),
            libsql::Value::Text(period_start.to_string()),
        ])
        .await?;

    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

pub fn select_eligible_employees(
    employees: Vec<Value>,
    employee_ids: Option<&[i64]>,
) -> Result<Vec<Value>, AppError> {
    if let Some(ids) = employee_ids {
        let target_set: HashSet<i64> = ids.iter().copied().collect();
        let matches: Vec<Value> = employees
            .into_iter()
            .filter(|e| {
                if let Some(id) = e.get("id").and_then(|v| v.as_i64()) {
                    target_set.contains(&id)
                } else {
                    false
                }
            })
            .collect();

        let matched_set: HashSet<i64> = matches
            .iter()
            .filter_map(|e| e.get("id").and_then(|v| v.as_i64()))
            .collect();

        if matched_set != target_set {
            return Err(AppError::BadRequest(
                "One or more selected employees are not eligible for this pay period".to_string(),
            ));
        }
        Ok(matches)
    } else {
        Ok(employees)
    }
}

const MAX_SAFE_JS_INTEGER: i64 = 9_007_199_254_740_991;

fn parse_iso_date_prefix(value: &str) -> Option<NaiveDate> {
    let trimmed = value.trim();
    let date_part = trimmed.get(0..10)?;
    if trimmed.len() > 10 {
        let sep = trimmed.as_bytes()[10];
        if sep != b'T' && sep != b' ' {
            return None;
        }
    }
    NaiveDate::parse_from_str(date_part, "%Y-%m-%d").ok()
}

pub async fn get_payroll_runs_summary(
    db: &Connection,
    org_id: i64,
    year: Option<i32>,
) -> Result<Value, AppError> {
    let (target_year, default_year_basis) = match year {
        Some(y) => (y, "explicit"),
        None => {
            // Use the public re-export from `customer_accounts` (not private `context`).
            let today = crate::db::customer_accounts::org_today(db, org_id).await?;
            let parsed = parse_iso_date_prefix(&today)
                .map(|d| d.year())
                .ok_or_else(|| {
                    AppError::Internal("Organization local date could not be parsed".to_string())
                })?;
            (parsed, "org_local")
        }
    };
    let year_start = format!("{target_year:04}-01-01");
    let year_end = format!("{:04}-01-01", target_year + 1);

    // 1. All-time operational queue counts (single SQL aggregate row).
    let mut queue_rows = db
        .query(
            "SELECT \
                COUNT(*), \
                COALESCE(SUM(CASE WHEN archived_at IS NOT NULL THEN 1 ELSE 0 END), 0), \
                COALESCE(SUM(CASE WHEN archived_at IS NULL AND status IN ('DRAFT', 'CALCULATED') THEN 1 ELSE 0 END), 0), \
                COALESCE(SUM(CASE WHEN archived_at IS NULL AND status = 'APPROVED' THEN 1 ELSE 0 END), 0), \
                COALESCE(SUM(CASE WHEN status = 'PAID' THEN 1 ELSE 0 END), 0) \
             FROM payroll_runs WHERE org_id = ?",
            [libsql::Value::Integer(org_id)],
        )
        .await?;
    let queue_row = queue_rows.next().await?.ok_or_else(|| {
        AppError::Internal("Payroll summary queue query returned no row".to_string())
    })?;
    let total_runs: i64 = queue_row.get(0)?;
    let archived_runs: i64 = queue_row.get(1)?;
    let in_review_count: i64 = queue_row.get(2)?;
    let ready_to_pay_count: i64 = queue_row.get(3)?;
    let paid_runs_count: i64 = queue_row.get(4)?;
    drop(queue_rows);

    // Valid ISO date expression for effective date:
    // - Uses `paid_date` when nonblank; falls back to `pay_date` ONLY when `paid_date` is NULL or blank.
    // - Malformed nonblank `paid_date` does NOT fall back to `pay_date`.
    // - Validates real calendar dates via SQLite `strftime('%Y-%m-%d', substr(d, 1, 10)) = substr(d, 1, 10)`.
    // - Supports `YYYY-MM-DD`, `YYYY-MM-DDT...`, and `YYYY-MM-DD ...`.
    let eff_date_sql = "COALESCE(NULLIF(TRIM(paid_date), ''), TRIM(pay_date))";
    // Explicitly two-valued (1 = valid, 0 = invalid; never NULL) so every PAID row
    // is partitioned into either valid-date financial eligibility or all-time invalid-date quality.
    let valid_date_sql = format!(
        "COALESCE(CASE WHEN (\
            length({eff}) >= 10 \
            AND (length({eff}) = 10 OR substr({eff}, 11, 1) IN ('T', ' ')) \
            AND strftime('%Y-%m-%d', substr({eff}, 1, 10)) = substr({eff}, 1, 10)\
         ) THEN 1 ELSE 0 END, 0)",
        eff = eff_date_sql
    );

    // 2. Organization-wide invalid-date quality check (all time; NOT attributed to selected year).
    let invalid_date_query = format!(
        "SELECT COUNT(*) FROM payroll_runs \
         WHERE org_id = ? AND status = 'PAID' AND {valid} = 0",
        valid = valid_date_sql
    );
    let mut bad_date_rows = db
        .query(&invalid_date_query, [libsql::Value::Integer(org_id)])
        .await?;
    let invalid_date_count: i64 = bad_date_rows
        .next()
        .await?
        .ok_or_else(|| {
            AppError::Internal("Payroll data-quality query returned no row".to_string())
        })?
        .get(0)?;
    drop(bad_date_rows);

    // 3. Selected-year PAID financial aggregation in SQL (start-inclusive / end-exclusive).
    // Current-state PAID view: archived PAID runs remain included; REVERSED/CANCELLED excluded.
    // Grouped by stored currency, archive flag, and fallback flag (never by exact timestamp).
    let year_agg_query = format!(
        "SELECT \
            currency, \
            CASE WHEN archived_at IS NOT NULL THEN 1 ELSE 0 END AS is_archived, \
            CASE WHEN TRIM(COALESCE(paid_date, '')) = '' THEN 1 ELSE 0 END AS used_fallback, \
            COUNT(*) AS run_count, \
            SUM(total_net_minor) AS net_sum \
         FROM payroll_runs \
         WHERE org_id = ? \
           AND status = 'PAID' \
           AND {valid} = 1 \
           AND substr({eff}, 1, 10) >= ? \
           AND substr({eff}, 1, 10) < ? \
         GROUP BY currency, is_archived, used_fallback",
        valid = valid_date_sql,
        eff = eff_date_sql
    );
    let mut agg_rows = db
        .query(
            &year_agg_query,
            [
                libsql::Value::Integer(org_id),
                libsql::Value::Text(year_start),
                libsql::Value::Text(year_end),
            ],
        )
        .await?;

    let mut year_paid_run_count: i64 = 0;
    let mut year_archived_paid_count: i64 = 0;
    let mut year_fallback_date_count: i64 = 0;
    let mut year_invalid_currency_count: i64 = 0;

    let mut by_currency: std::collections::BTreeMap<String, (Option<i64>, i64, i64)> =
        std::collections::BTreeMap::new();

    while let Some(r) = agg_rows.next().await? {
        let raw_currency: String = r.get(0)?;
        let is_archived: i64 = r.get(1)?;
        let used_fallback: i64 = r.get(2)?;
        let run_count: i64 = r.get(3)?;
        let net_sum_val = r.get_value(4)?;

        let group_sum: Option<i64> = match net_sum_val {
            libsql::Value::Integer(v) => {
                (v.unsigned_abs() <= MAX_SAFE_JS_INTEGER as u64).then_some(v)
            }
            libsql::Value::Null => Some(0),
            // SQLite promotes overflowing integer SUM to REAL; never silently coerce or clamp.
            libsql::Value::Real(_) => None,
            _ => {
                return Err(AppError::Internal(
                    "Unexpected SQL sum type for payroll total".to_string(),
                ));
            }
        };

        year_paid_run_count = year_paid_run_count
            .checked_add(run_count)
            .ok_or_else(|| AppError::Internal("Payroll count overflow".to_string()))?;
        if is_archived != 0 {
            year_archived_paid_count = year_archived_paid_count
                .checked_add(run_count)
                .ok_or_else(|| AppError::Internal("Payroll count overflow".to_string()))?;
        }
        if used_fallback != 0 {
            year_fallback_date_count = year_fallback_date_count
                .checked_add(run_count)
                .ok_or_else(|| AppError::Internal("Payroll count overflow".to_string()))?;
        }

        let Some(norm_currency) =
            crate::db::documents::normalize_currency(Some(raw_currency.as_str()))
        else {
            year_invalid_currency_count = year_invalid_currency_count
                .checked_add(run_count)
                .ok_or_else(|| AppError::Internal("Payroll count overflow".to_string()))?;
            continue;
        };

        let entry = by_currency.entry(norm_currency).or_insert((Some(0), 0, 0));
        entry.0 = match (entry.0, group_sum) {
            (Some(acc), Some(add)) => acc
                .checked_add(add)
                .filter(|total| total.unsigned_abs() <= MAX_SAFE_JS_INTEGER as u64),
            _ => None,
        };
        entry.1 = entry
            .1
            .checked_add(run_count)
            .ok_or_else(|| AppError::Internal("Payroll count overflow".to_string()))?;
        if is_archived != 0 {
            entry.2 = entry
                .2
                .checked_add(run_count)
                .ok_or_else(|| AppError::Internal("Payroll count overflow".to_string()))?;
        }
    }
    drop(agg_rows);

    let mut any_overflow = false;
    let mut usable_currency_count: usize = 0;
    let mut year_usable_run_count: i64 = 0;
    let mut totals: Vec<Value> = Vec::with_capacity(by_currency.len());
    for (currency, (net_minor, count, archived_count)) in by_currency {
        let overflow = net_minor.is_none();
        if overflow {
            any_overflow = true;
        } else {
            usable_currency_count += 1;
            year_usable_run_count = year_usable_run_count
                .checked_add(count)
                .ok_or_else(|| AppError::Internal("Payroll count overflow".to_string()))?;
        }
        totals.push(json!({
            "currency": currency,
            "net_minor": net_minor,
            "overflow": overflow,
            "count": count,
            "archived_count": archived_count,
        }));
    }

    let completeness = if year_paid_run_count == 0 {
        "empty"
    } else if usable_currency_count == 0 {
        "unavailable"
    } else if year_invalid_currency_count > 0 || any_overflow {
        "partial"
    } else {
        "complete"
    };

    Ok(json!({
        "year": target_year,
        "default_year_basis": default_year_basis,
        "all_time": {
            "total_runs": total_runs,
            "archived_runs": archived_runs,
            "in_review_count": in_review_count,
            "ready_to_pay_count": ready_to_pay_count,
            "paid_runs_count": paid_runs_count,
        },
        "data_quality": {
            "invalid_date_paid_runs_all_time": invalid_date_count,
        },
        "year_totals": {
            "completeness": completeness,
            "paid_run_count": year_paid_run_count,
            "usable_run_count": year_usable_run_count,
            "archived_paid_count": year_archived_paid_count,
            "fallback_date_count": year_fallback_date_count,
            "invalid_currency_count": year_invalid_currency_count,
            "by_currency": totals,
        },
    }))
}

pub async fn list_payroll_runs_paginated(
    db: &Connection,
    org_id: i64,
    status: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = String::from("SELECT * FROM payroll_runs WHERE org_id = ?");
    let mut params = vec![libsql::Value::Integer(org_id)];

    if let Some(st) = status {
        if !st.trim().is_empty() {
            sql.push_str(" AND status = ?");
            params.push(libsql::Value::Text(st.to_string()));
        }
    }
    sql.push_str(" ORDER BY period_end DESC, id DESC");
    crate::db::append_pagination(&mut sql, &mut params, limit, offset);

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(params).await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(shape_payroll_run(row_to_json(&r)?));
    }
    Ok(out)
}

pub async fn get_payroll_run(db: &Connection, org_id: i64, run_id: i64) -> Result<Value, AppError> {
    let row = crate::db::verify_child(db, org_id, "payroll_runs", run_id).await?;
    Ok(shape_payroll_run(row))
}

async fn claim_payroll_run_number(
    db: &Connection,
    org_id: i64,
    period_start: &str,
    requested: Option<&str>,
) -> Result<String, AppError> {
    let history = "SELECT run_number AS reference FROM payroll_runs WHERE org_id = ? \
        UNION ALL SELECT CASE WHEN json_valid(payload_json) \
            THEN json_extract(payload_json, '$.run_number') END \
        FROM events WHERE org_id = ? AND entity_type = 'payroll_runs' \
            AND event_type = 'payroll.run_created'";
    if let Some(reference) = requested.map(str::trim).filter(|s| !s.is_empty()) {
        let mut rows = db
            .query(
                &format!("SELECT 1 FROM ({history}) WHERE reference = ? LIMIT 1"),
                [
                    libsql::Value::Integer(org_id),
                    libsql::Value::Integer(org_id),
                    libsql::Value::Text(reference.to_string()),
                ],
            )
            .await?;
        let exists = rows.next().await?.is_some();
        while rows.next().await?.is_some() {}
        if exists {
            return Err(AppError::Conflict(format!(
                "Payroll run number {} is already in use",
                reference
            )));
        }
        return Ok(reference.to_string());
    }

    let period: String = period_start.chars().take(7).collect();
    let prefix = format!("PAY-{period}-");
    let start = prefix.chars().count() as i64 + 1;
    let mut rows = db
        .query(
            &format!(
                "SELECT MAX(CAST(SUBSTR(reference, ?) AS INTEGER)) FROM ({history}) \
                 WHERE SUBSTR(reference, 1, ?) = ? AND SUBSTR(reference, ?) <> '' \
                 AND SUBSTR(reference, ?) NOT GLOB '*[^0-9]*'"
            ),
            [
                libsql::Value::Integer(start),
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(start - 1),
                libsql::Value::Text(prefix.clone()),
                libsql::Value::Integer(start),
                libsql::Value::Integer(start),
            ],
        )
        .await?;
    let max = match rows.next().await? {
        Some(row) => row.get::<Option<i64>>(0)?.unwrap_or(0).max(0),
        None => 0,
    };
    while rows.next().await?.is_some() {}
    let next = max.checked_add(1).ok_or_else(|| {
        AppError::Conflict("Payroll run number sequence is exhausted".to_string())
    })?;
    Ok(format!("{prefix}{next:04}"))
}

pub async fn save_payroll_run(
    db: &Connection,
    org_id: i64,
    payload: &Value,
    run_id: Option<i64>,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let result = save_payroll_run_in_transaction(&tx, org_id, payload, run_id, user_id).await?;
    tx.commit().await?;
    Ok(result)
}

async fn save_payroll_run_in_transaction(
    db: &Connection,
    org_id: i64,
    payload: &Value,
    run_id: Option<i64>,
    _user_id: Option<i64>,
) -> Result<Value, AppError> {
    let title = payload.get("title").and_then(|v| v.as_str()).unwrap_or("");
    let period_start = payload
        .get("period_start")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let period_end = payload
        .get("period_end")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let pay_date = payload
        .get("pay_date")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let mut org_rows = db
        .query("SELECT currency FROM orgs WHERE id = ?", [org_id])
        .await?;
    let org_currency: Option<String> = match org_rows.next().await? {
        Some(row) => row.get(0).ok(),
        None => None,
    };
    drop(org_rows);
    let currency = payload
        .get("currency")
        .and_then(|v| v.as_str())
        .filter(|value| !value.is_empty())
        .or(org_currency.as_deref())
        .unwrap_or("₹");
    if crate::db::documents::normalize_currency(Some(currency)).is_none() {
        return Err(AppError::BadRequest(
            "Payroll currency is invalid.".to_string(),
        ));
    }
    let notes = payload.get("notes").and_then(|v| v.as_str()).unwrap_or("");

    let emp_patch = parse_employee_ids_patch(payload)?;

    let incoming_meta_val = match payload.get("meta_json") {
        Some(Value::Object(_)) => payload.get("meta_json").cloned(),
        Some(Value::String(s)) => serde_json::from_str::<Value>(s)
            .ok()
            .filter(|v| v.is_object()),
        _ => None,
    };

    let mut uow = UnitOfWork::new(db, org_id);
    let final_id: i64;

    if let Some(rid) = run_id {
        let existing = crate::db::verify_child(db, org_id, "payroll_runs", rid).await?;
        if existing
            .get("archived_at")
            .is_some_and(|value| !value.is_null())
        {
            return Err(AppError::Conflict(
                "Restore this pay run before editing it.".into(),
            ));
        }
        let ex_status = existing
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if matches!(ex_status, "APPROVED" | "PAID" | "REVERSED" | "CANCELLED") {
            return Err(AppError::BadRequest(
                "Cannot modify an approved, paid, reversed, or cancelled payroll run".to_string(),
            ));
        }

        let ex_ps = existing
            .get("period_start")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let ex_pe = existing
            .get("period_end")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let ex_curr = existing
            .get("currency")
            .and_then(|v| v.as_str())
            .unwrap_or("");

        let period_changed = period_start != ex_ps || period_end != ex_pe;
        let (emp_ids_json, scope_changed) = match emp_patch {
            EmployeeIdsPatch::Omitted => {
                if period_changed
                    && let Some(preserved_ids) = decode_stored_employee_ids_with_message(
                        existing.get("employee_ids_json"),
                        INVALID_STORED_EMP_IDS_PERIOD_MSG,
                    )?
                {
                    let eligible = eligible_employees(db, org_id, period_start, period_end).await?;
                    select_eligible_employees(eligible, Some(&preserved_ids))?;
                }
                (
                    raw_stored_employee_ids_json(existing.get("employee_ids_json")),
                    false,
                )
            }
            EmployeeIdsPatch::ResetAll => {
                let changed = !matches!(
                    decode_stored_employee_ids(existing.get("employee_ids_json")),
                    Ok(None)
                );
                (None, changed)
            }
            EmployeeIdsPatch::Selected(ids) => {
                let eligible = eligible_employees(db, org_id, period_start, period_end).await?;
                select_eligible_employees(eligible, Some(&ids))?;
                let changed = match decode_stored_employee_ids(existing.get("employee_ids_json")) {
                    Ok(old) => old.as_deref() != Some(ids.as_slice()),
                    Err(_) => true,
                };
                let encoded = serde_json::to_string(&ids).map_err(|e| {
                    AppError::Internal(format!("Failed to serialize employee_ids: {e}"))
                })?;
                (Some(encoded), changed)
            }
        };

        let event_scope = employee_scope_event_summary(emp_ids_json.as_deref());
        let changed_inputs = period_changed || currency != ex_curr || scope_changed;
        let existing_meta_val = match existing.get("meta_json") {
            Some(Value::Object(_)) => existing.get("meta_json").cloned(),
            Some(Value::String(s)) => serde_json::from_str::<Value>(s)
                .ok()
                .filter(|v| v.is_object()),
            _ => None,
        };
        let preserved = if changed_inputs {
            &[][..]
        } else {
            &[
                "exceptions",
                "overrides",
                "timesheet_fingerprints",
                "policy_provenance",
            ][..]
        };
        let mut merged_meta = crate::db::replace_meta_preserving(
            existing_meta_val.as_ref(),
            incoming_meta_val.as_ref(),
            preserved,
        );
        if changed_inputs && let Some(obj) = merged_meta.as_object_mut() {
            obj.remove("exceptions");
            obj.remove("overrides");
            obj.remove("timesheet_fingerprints");
            obj.remove("policy_provenance");
        }
        let meta_str = serde_json::to_string(&merged_meta).unwrap_or_else(|_| "{}".to_string());

        if changed_inputs {
            uow.add(
                "DELETE FROM payslips WHERE org_id = ? AND payroll_run_id = ?",
                vec![libsql::Value::Integer(org_id), libsql::Value::Integer(rid)],
            );
            uow.add(
                "UPDATE payroll_runs SET \
                    title = ?, period_start = ?, period_end = ?, pay_date = ?, currency = ?, \
                    notes = ?, meta_json = ?, employee_ids_json = ?, \
                    status = 'DRAFT', total_gross_minor = 0, total_deductions_minor = 0, \
                    total_reimbursements_minor = 0, total_net_minor = 0, employees_count = 0, \
                    updated_at = datetime('now') \
                 WHERE id = ? AND org_id = ?",
                vec![
                    libsql::Value::Text(title.to_string()),
                    libsql::Value::Text(period_start.to_string()),
                    libsql::Value::Text(period_end.to_string()),
                    libsql::Value::Text(pay_date.to_string()),
                    libsql::Value::Text(currency.to_string()),
                    libsql::Value::Text(notes.to_string()),
                    libsql::Value::Text(meta_str),
                    emp_ids_json
                        .map(libsql::Value::Text)
                        .unwrap_or(libsql::Value::Null),
                    libsql::Value::Integer(rid),
                    libsql::Value::Integer(org_id),
                ],
            );
        } else {
            uow.add(
                "UPDATE payroll_runs SET \
                    title = ?, period_start = ?, period_end = ?, pay_date = ?, currency = ?, \
                    notes = ?, meta_json = ?, employee_ids_json = ?, updated_at = datetime('now') \
                 WHERE id = ? AND org_id = ?",
                vec![
                    libsql::Value::Text(title.to_string()),
                    libsql::Value::Text(period_start.to_string()),
                    libsql::Value::Text(period_end.to_string()),
                    libsql::Value::Text(pay_date.to_string()),
                    libsql::Value::Text(currency.to_string()),
                    libsql::Value::Text(notes.to_string()),
                    libsql::Value::Text(meta_str),
                    emp_ids_json
                        .map(libsql::Value::Text)
                        .unwrap_or(libsql::Value::Null),
                    libsql::Value::Integer(rid),
                    libsql::Value::Integer(org_id),
                ],
            );
        }

        uow.event(
            "payroll.run_updated",
            "payroll_runs",
            rid,
            json!({
                "title": title,
                "period_start": period_start,
                "period_end": period_end,
                "employee_scope": event_scope,
                "employee_scope_changed": scope_changed,
                "invalidated": changed_inputs
            }),
        );
        uow.commit_in_transaction().await?;
        final_id = rid;
    } else {
        let emp_ids_json = match emp_patch {
            EmployeeIdsPatch::Omitted | EmployeeIdsPatch::ResetAll => None,
            EmployeeIdsPatch::Selected(ids) => {
                let eligible = eligible_employees(db, org_id, period_start, period_end).await?;
                select_eligible_employees(eligible, Some(&ids))?;
                Some(serde_json::to_string(&ids).map_err(|e| {
                    AppError::Internal(format!("Failed to serialize employee_ids: {e}"))
                })?)
            }
        };
        let meta_str = serde_json::to_string(&crate::db::replace_meta_preserving(
            None,
            incoming_meta_val.as_ref(),
            &[],
        ))
        .unwrap_or_else(|_| "{}".to_string());
        let run_number = claim_payroll_run_number(
            db,
            org_id,
            period_start,
            payload.get("run_number").and_then(Value::as_str),
        )
        .await?;
        let mut event = payload.clone();
        if let Value::Object(ref mut fields) = event {
            fields.insert("run_number".to_string(), json!(run_number));
        } else {
            event = json!({ "run_number": run_number });
        }

        let _step = uow.add(
            "INSERT INTO payroll_runs ( \
                org_id, run_number, title, period_start, period_end, pay_date, \
                currency, notes, meta_json, employee_ids_json, status \
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT')",
            vec![
                libsql::Value::Integer(org_id),
                libsql::Value::Text(run_number),
                libsql::Value::Text(title.to_string()),
                libsql::Value::Text(period_start.to_string()),
                libsql::Value::Text(period_end.to_string()),
                libsql::Value::Text(pay_date.to_string()),
                libsql::Value::Text(currency.to_string()),
                libsql::Value::Text(notes.to_string()),
                libsql::Value::Text(meta_str),
                emp_ids_json
                    .map(libsql::Value::Text)
                    .unwrap_or(libsql::Value::Null),
            ],
        );
        uow.event(
            "payroll.run_created",
            "payroll_runs",
            crate::db::uow::EntityId::Latest("payroll_runs"),
            event,
        );
        final_id = uow.commit_in_transaction().await?;
    }

    get_payroll_run(db, org_id, final_id).await
}

pub async fn calculate_payroll_run(
    db: &Connection,
    org_id: i64,
    run_id: i64,
    payload: Option<&Value>,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    calculate_payroll_run_with_access(db, org_id, run_id, payload, user_id, true).await
}

pub async fn calculate_payroll_run_with_access(
    db: &Connection,
    org_id: i64,
    run_id: i64,
    payload: Option<&Value>,
    user_id: Option<i64>,
    can_view_compensation: bool,
) -> Result<Value, AppError> {
    let original_db = db;
    let tx = original_db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let db: &Connection = &tx;
    let run = crate::db::verify_child(db, org_id, "payroll_runs", run_id).await?;
    if run.get("archived_at").is_some_and(|value| !value.is_null()) {
        return Err(AppError::Conflict(
            "Restore this pay run before calculating it.".into(),
        ));
    }
    let status = run.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if matches!(status, "APPROVED" | "PAID" | "REVERSED" | "CANCELLED") {
        return Err(AppError::BadRequest(
            "Cannot recalculate an approved, paid, reversed, or cancelled payroll run".to_string(),
        ));
    }

    let period_start = run
        .get("period_start")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let period_end = run.get("period_end").and_then(|v| v.as_str()).unwrap_or("");
    let run_number = run.get("run_number").and_then(|v| v.as_str()).unwrap_or("");
    let pay_date = run.get("pay_date").and_then(|v| v.as_str()).unwrap_or("");
    let currency = run.get("currency").and_then(|v| v.as_str()).unwrap_or("₹");
    if crate::db::documents::normalize_currency(Some(currency)).is_none() {
        return Err(AppError::BadRequest(
            "Payroll currency is invalid. Update the run before calculating.".to_string(),
        ));
    }

    // Overrides
    let override_ids: HashSet<i64> = payload
        .and_then(|p| p.get("override_entry_ids"))
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|x| x.as_i64()).collect())
        .unwrap_or_default();

    let override_reason = payload
        .and_then(|p| p.get("override_reason"))
        .and_then(|v| v.as_str())
        .unwrap_or("");

    // Eligible employees (fail closed on corrupt stored selection before any mutation)
    let saved_ids = decode_stored_employee_ids_with_message(
        run.get("employee_ids_json"),
        INVALID_STORED_EMP_IDS_CALC_MSG,
    )?;

    let eligible = eligible_employees(db, org_id, period_start, period_end).await?;
    let employees = select_eligible_employees(eligible, saved_ids.as_deref())?;

    // D3: block multi-version pay periods until cross-version payroll rules are explicitly defined.
    let period_versions = crate::db::workforce_policy::check_period_policy_versions(
        db,
        org_id,
        period_start,
        period_end,
    )
    .await?;
    if period_versions.len() > 1 {
        let boundaries: Vec<String> = period_versions
            .iter()
            .skip(1)
            .map(|v| format!("v{} ({})", v.version_number, v.effective_from))
            .collect();
        return Err(AppError::Conflict(format!(
            "This pay period spans multiple business default policy versions ({}). Multi-version pay periods are blocked until cross-version calculation rules are defined.",
            boundaries.join(", ")
        )));
    }

    let org_resolved =
        crate::db::workforce_policy::resolve_workforce_policy(db, org_id, None, period_start, true)
            .await?;
    let org_policy = crate::db::workforce_policy::resolved_to_org_policy(&org_resolved);
    let run_policy_provenance = json!({
        "org_policy_version_id": org_resolved.org_policy_version_id,
        "org_policy_version_number": org_resolved.org_policy_version_number,
        "policy_source": org_resolved.workweek.source,
        "policy_token": org_resolved.policy_token,
        "as_of_date": period_start,
        "effective_from": org_resolved.effective_window.from,
        "effective_to": org_resolved.effective_window.to,
    });
    let policy_snapshot_str = serde_json::json!({
        "policy_snapshot": org_policy.snapshot_json(),
        "policy_provenance": run_policy_provenance.clone(),
    })
    .to_string();

    // Calculate workdays in period respecting org workweek schedule
    let period_workdays = if let (Ok(sd), Ok(ed)) = (
        NaiveDate::parse_from_str(period_start, "%Y-%m-%d"),
        NaiveDate::parse_from_str(period_end, "%Y-%m-%d"),
    ) {
        let mut curr = sd;
        let mut count: i64 = 0;
        while curr <= ed {
            if !org_policy.is_rest_day(curr) {
                count += 1;
            }
            curr = curr.succ_opt().unwrap_or(curr);
        }
        count.max(1)
    } else {
        22
    };

    // Pre-fetch all supporting tables
    // 1. Compensations (deterministic tie-break; excludes CANCELLED, preserves archived rows covering past dates)
    let comp_stmt = db
        .prepare(
            "SELECT * FROM employee_compensation WHERE org_id = ? \
             AND (status IS NULL OR UPPER(status) != 'CANCELLED') \
             AND effective_from <= ? \
             AND (effective_to IS NULL OR effective_to >= ?) \
             ORDER BY effective_from DESC, id DESC",
        )
        .await?;
    let mut comp_rows = comp_stmt
        .query([
            libsql::Value::Integer(org_id),
            libsql::Value::Text(period_end.to_string()),
            libsql::Value::Text(period_start.to_string()),
        ])
        .await?;
    let mut comp_by_emp: HashMap<i64, Value> = HashMap::new();
    while let Some(r) = comp_rows.next().await? {
        let val = row_to_json(&r)?;
        if let Some(emp_id) = val.get("employee_id").and_then(|v| v.as_i64()) {
            comp_by_emp.entry(emp_id).or_insert(val);
        }
    }

    // 2. Components
    let mut comp_ids: Vec<libsql::Value> = comp_by_emp
        .values()
        .filter_map(|v| {
            v.get("id")
                .and_then(|id| id.as_i64())
                .map(libsql::Value::Integer)
        })
        .collect();
    let mut components_by_comp_id: HashMap<i64, Vec<Value>> = HashMap::new();
    if !comp_ids.is_empty() {
        let placeholders = vec!["?"; comp_ids.len()].join(",");
        let sql = format!(
            "SELECT * FROM compensation_components WHERE org_id = ? AND compensation_id IN ({})",
            placeholders
        );
        let mut params = vec![libsql::Value::Integer(org_id)];
        params.append(&mut comp_ids);
        let comp_comp_stmt = db.prepare(&sql).await?;
        let mut c_rows = comp_comp_stmt.query(params).await?;
        while let Some(r) = c_rows.next().await? {
            let val = row_to_json(&r)?;
            if let Some(cid) = val.get("compensation_id").and_then(|v| v.as_i64()) {
                components_by_comp_id.entry(cid).or_default().push(val);
            }
        }
    }

    // 3. Timesheets (active unarchived rows only)
    let ts_stmt = db
        .prepare("SELECT * FROM timesheets WHERE org_id = ? AND archived_at IS NULL AND work_date >= ? AND work_date <= ?")
        .await?;
    let mut ts_rows = ts_stmt
        .query([
            libsql::Value::Integer(org_id),
            libsql::Value::Text(period_start.to_string()),
            libsql::Value::Text(period_end.to_string()),
        ])
        .await?;
    let mut timesheets_by_emp: HashMap<i64, Vec<Value>> = HashMap::new();
    while let Some(r) = ts_rows.next().await? {
        let val = row_to_json(&r)?;
        if let Some(emp_id) = val.get("employee_id").and_then(|v| v.as_i64()) {
            timesheets_by_emp.entry(emp_id).or_default().push(val);
        }
    }

    // 4. Leaves (unpaid)
    let lv_stmt = db
        .prepare("SELECT * FROM employee_leaves WHERE org_id = ? AND status = 'APPROVED' AND leave_type = 'UNPAID' AND start_date <= ? AND end_date >= ?")
        .await
        ?;
    let mut lv_rows = lv_stmt
        .query([
            libsql::Value::Integer(org_id),
            libsql::Value::Text(period_end.to_string()),
            libsql::Value::Text(period_start.to_string()),
        ])
        .await?;
    let mut leaves_by_emp: HashMap<i64, Vec<Value>> = HashMap::new();
    while let Some(r) = lv_rows.next().await? {
        let val = row_to_json(&r)?;
        if let Some(emp_id) = val.get("employee_id").and_then(|v| v.as_i64()) {
            leaves_by_emp.entry(emp_id).or_default().push(val);
        }
    }

    // 5. Advances
    let adv_stmt = db
        .prepare("SELECT * FROM employee_advances WHERE org_id = ? AND status IN ('DISBURSED', 'PARTIALLY_REPAID') AND (amount_minor - repaid_amount_minor) > 0")
        .await
        ?;
    let mut adv_rows = adv_stmt.query([org_id]).await?;
    let mut advances_by_emp: HashMap<i64, Vec<Value>> = HashMap::new();
    while let Some(r) = adv_rows.next().await? {
        let val = row_to_json(&r)?;
        if let Some(emp_id) = val.get("employee_id").and_then(|v| v.as_i64()) {
            advances_by_emp.entry(emp_id).or_default().push(val);
        }
    }

    // 6. Loans
    let loan_stmt = db
        .prepare("SELECT * FROM employee_loans WHERE org_id = ? AND status = 'ACTIVE' AND balance_minor > 0")
        .await
        ?;
    let mut loan_rows = loan_stmt.query([org_id]).await?;
    let mut loans_by_emp: HashMap<i64, Vec<Value>> = HashMap::new();
    while let Some(r) = loan_rows.next().await? {
        let val = row_to_json(&r)?;
        if let Some(emp_id) = val.get("employee_id").and_then(|v| v.as_i64()) {
            loans_by_emp.entry(emp_id).or_default().push(val);
        }
    }

    // 7. Reimbursements
    let reim_stmt = db
        .prepare("SELECT * FROM employee_reimbursements WHERE org_id = ? AND status = 'APPROVED'")
        .await?;
    let mut reim_rows = reim_stmt.query([org_id]).await?;
    let mut reimbursements_by_emp: HashMap<i64, Vec<Value>> = HashMap::new();
    while let Some(r) = reim_rows.next().await? {
        let val = row_to_json(&r)?;
        if let Some(emp_id) = val.get("employee_id").and_then(|v| v.as_i64()) {
            reimbursements_by_emp.entry(emp_id).or_default().push(val);
        }
    }

    // Pre-flight B1 safeguard: block runs using unsupported pay modes or unsupported daily options
    // before deleting or replacing any existing payslips or totals. Only workers in the authorized
    // B10 run scope are assessed, using the existing compensation selection rules.
    let mut unsupported_workers: Vec<String> = Vec::new();
    for emp in &employees {
        let emp_id = emp.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        if let Some(c) = comp_by_emp.get(&emp_id) {
            let pt = c
                .get("pay_type")
                .and_then(|v| v.as_str())
                .unwrap_or("monthly_salary");
            let std_day = c
                .get("standard_hours_per_day")
                .and_then(|v| v.as_f64())
                .filter(|v| *v > 0.0)
                .unwrap_or(org_policy.std_daily);
            let comp_meta = match c.get("meta_json") {
                Some(Value::Object(_)) => c.get("meta_json").cloned().unwrap_or(json!({})),
                Some(Value::String(s)) => serde_json::from_str::<Value>(s).unwrap_or(json!({})),
                _ => json!({}),
            };
            if let Some(reason) =
                crate::db::employees::compensation_payroll_block_reason(pt, &comp_meta, std_day)
            {
                let emp_name = emp.get("name").and_then(|v| v.as_str()).unwrap_or("Worker");
                unsupported_workers.push(format!("{} ({}): {}", emp_name, pt.trim(), reason));
            }
        }
    }
    if !unsupported_workers.is_empty() {
        let msg = if can_view_compensation {
            format!(
                "Payroll calculation blocked because one or more workers use an unsupported pay arrangement that must be reviewed first: {}",
                unsupported_workers.join("; ")
            )
        } else {
            "Payroll calculation blocked because one or more workers in this run have a pay arrangement whose calculation is not supported. Ask an owner or admin to review those pay agreements before calculating.".to_string()
        };
        return Err(AppError::BadRequest(msg));
    }

    let mut tot_gross: i64 = 0;
    let mut tot_deductions: i64 = 0;
    let mut tot_reimbursements: i64 = 0;
    let mut tot_net: i64 = 0;
    let mut exceptions: Vec<Value> = Vec::new();
    let mut timesheet_fingerprints = serde_json::Map::new();

    let mut uow = UnitOfWork::new(db, org_id);
    uow.add(
        "DELETE FROM payslips WHERE org_id = ? AND payroll_run_id = ?",
        vec![
            libsql::Value::Integer(org_id),
            libsql::Value::Integer(run_id),
        ],
    );

    for emp in &employees {
        let emp_id = emp.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let emp_name = emp.get("name").and_then(|v| v.as_str()).unwrap_or("");

        let comp = comp_by_emp.get(&emp_id);
        let mut pay_type = "monthly_salary".to_string();
        let mut base_rate_minor: i64 =
            ((emp.get("salary").and_then(|v| v.as_f64()).unwrap_or(0.0)) * 100.0).round() as i64;
        let mut overtime_rate_minor: i64 = 0;
        let mut std_hours_day: f64 = org_policy.std_daily;
        let mut comp_meta: Value = json!({});
        let mut components: Vec<Value> = Vec::new();

        if let Some(c) = comp {
            if let Some(comp_currency) = c.get("currency").and_then(|v| v.as_str()) {
                if !comp_currency.is_empty()
                    && crate::db::documents::normalize_currency(Some(comp_currency))
                        != crate::db::documents::normalize_currency(Some(currency))
                {
                    return Err(AppError::BadRequest(format!(
                        "Compensation currency for {} does not match the payroll currency.",
                        emp_name
                    )));
                }
            }
            pay_type = c
                .get("pay_type")
                .and_then(|v| v.as_str())
                .unwrap_or("monthly_salary")
                .to_lowercase();
            base_rate_minor = c.get("rate_minor").and_then(|v| v.as_i64()).unwrap_or(0);
            if pay_type == "annual_salary" {
                base_rate_minor = ((base_rate_minor as f64) / 12.0).round() as i64;
            }
            let emp_wh_basis = c
                .get("working_hours_basis")
                .and_then(Value::as_str)
                .and_then(|s| crate::db::workforce_policy::normalize_policy_basis(Some(s)))
                .unwrap_or(crate::db::workforce_policy::BASIS_LEGACY_PINNED);
            let emp_ot_basis = c
                .get("overtime_rates_basis")
                .and_then(Value::as_str)
                .and_then(|s| crate::db::workforce_policy::normalize_policy_basis(Some(s)))
                .unwrap_or(crate::db::workforce_policy::BASIS_LEGACY_PINNED);
            overtime_rate_minor = if emp_ot_basis == crate::db::workforce_policy::BASIS_INHERIT_ORG
            {
                0
            } else {
                c.get("overtime_rate_minor")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0)
            };
            std_hours_day = if emp_wh_basis == crate::db::workforce_policy::BASIS_INHERIT_ORG {
                org_policy.std_daily
            } else {
                c.get("standard_hours_per_day")
                    .and_then(|v| v.as_f64())
                    .filter(|v| *v > 0.0)
                    .unwrap_or(org_policy.std_daily)
            };
            comp_meta = match c.get("meta_json") {
                Some(Value::Object(_)) => c.get("meta_json").cloned().unwrap_or(json!({})),
                Some(Value::String(s)) => serde_json::from_str(s).unwrap_or(json!({})),
                _ => json!({}),
            };
            if let Some(cid) = c.get("id").and_then(|v| v.as_i64()) {
                components = components_by_comp_id.get(&cid).cloned().unwrap_or_default();
            }
        }

        if pay_type != "hourly" && pay_type != "daily" {
            let joined = emp
                .get("joining_date")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let left = emp
                .get("leaving_date")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let starts_during_period = !joined.is_empty() && joined > period_start;
            let leaves_during_period = !left.is_empty() && left < period_end;
            let agreement_starts_during_period = comp
                .and_then(|c| c.get("effective_from"))
                .and_then(|v| v.as_str())
                .is_some_and(|date| date > period_start);
            let agreement_ends_during_period = comp
                .and_then(|c| c.get("effective_to"))
                .and_then(|v| v.as_str())
                .is_some_and(|date| !date.is_empty() && date < period_end);
            if starts_during_period
                || leaves_during_period
                || agreement_starts_during_period
                || agreement_ends_during_period
            {
                exceptions.push(json!({
                    "type": "PARTIAL_PERIOD_PAY",
                    "employee_id": emp_id,
                    "employee_name": emp_name,
                    "message": format!("{} has a partial employment or compensation period. The calculation uses the full salary; review it before approval.", emp_name),
                    "entry_ids": [],
                }));
            }
        }

        let all_emp_ts = timesheets_by_emp.get(&emp_id).cloned().unwrap_or_default();
        let mut payable_ts: Vec<Value> = Vec::new();
        for t in &all_emp_ts {
            let st = t.get("status").and_then(|v| v.as_str()).unwrap_or("");
            let tid = t.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
            let is_approved = matches!(st, "APPROVED" | "CLIENT_SIGNED" | "LOCKED");
            if is_approved {
                payable_ts.push(t.clone());
                continue;
            }
            if override_ids.contains(&tid) {
                let has_reset = match t.get("meta_json") {
                    Some(Value::Object(m)) => m.contains_key("approval_reset_at"),
                    Some(Value::String(s)) => serde_json::from_str::<Value>(s)
                        .ok()
                        .and_then(|v| v.as_object().map(|m| m.contains_key("approval_reset_at")))
                        .unwrap_or(false),
                    _ => false,
                };
                if has_reset {
                    return Err(AppError::Conflict(format!(
                        "Timesheet #{tid} was edited after approval or client sign-off and must be re-approved before payroll."
                    )));
                }
                if org_policy.require_timesheet_approval_for_payroll {
                    return Err(AppError::Conflict(
                        "Workspace policy requires timesheet approval before payroll; unapproved entries cannot be overridden.".to_string(),
                    ));
                }
                payable_ts.push(t.clone());
            }
        }
        for t in &payable_ts {
            let tid = t.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
            if tid > 0 {
                timesheet_fingerprints.insert(
                    tid.to_string(),
                    json!({
                        "status": t.get("status").and_then(|v| v.as_str()).unwrap_or(""),
                        "total_hours": t.get("total_hours").and_then(|v| v.as_f64()).unwrap_or(0.0),
                        "regular_hours": t.get("regular_hours").and_then(|v| v.as_f64()).unwrap_or(0.0),
                        "overtime_hours": t.get("overtime_hours").and_then(|v| v.as_f64()).unwrap_or(0.0),
                        "updated_at": t.get("updated_at").and_then(|v| v.as_str()).unwrap_or(""),
                    }),
                );
            }
        }

        let unapproved_ts: Vec<Value> = all_emp_ts
            .iter()
            .filter(|t| {
                let st = t.get("status").and_then(|v| v.as_str()).unwrap_or("");
                let tid = t.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                st != "APPROVED"
                    && st != "CLIENT_SIGNED"
                    && st != "LOCKED"
                    && !override_ids.contains(&tid)
            })
            .cloned()
            .collect();

        if !unapproved_ts.is_empty() {
            let unapp_hrs: f64 = unapproved_ts
                .iter()
                .map(|t| t.get("total_hours").and_then(|v| v.as_f64()).unwrap_or(0.0))
                .sum();
            if unapp_hrs > 0.0 {
                exceptions.push(json!({
                    "type": "UNAPPROVED_HOURS",
                    "employee_id": emp_id,
                    "employee_name": emp_name,
                    "message": format!("{} has {:.1} submitted but unapproved hours.", emp_name, unapp_hrs),
                    "hours": unapp_hrs,
                    "entry_ids": unapproved_ts.iter().filter_map(|t| t.get("id").and_then(|v| v.as_i64())).collect::<Vec<i64>>(),
                }));
            }
        }

        let overridden_ts: Vec<Value> = payable_ts
            .iter()
            .filter(|t| match t.get("meta_json") {
                Some(Value::Object(m)) => m.contains_key("cap_override"),
                Some(Value::String(s)) => serde_json::from_str::<Value>(s)
                    .ok()
                    .and_then(|v| v.as_object().map(|m| m.contains_key("cap_override")))
                    .unwrap_or(false),
                _ => false,
            })
            .cloned()
            .collect();

        if !overridden_ts.is_empty() {
            let ov_hrs: f64 = overridden_ts
                .iter()
                .map(|t| t.get("total_hours").and_then(|v| v.as_f64()).unwrap_or(0.0))
                .sum();
            exceptions.push(json!({
                "type": "CAP_OVERRIDDEN",
                "employee_id": emp_id,
                "employee_name": emp_name,
                "message": format!("{} has {:.1} hours saved with an admin cap override.", emp_name, ov_hrs),
                "hours": ov_hrs,
                "entry_ids": overridden_ts.iter().filter_map(|t| t.get("id").and_then(|v| v.as_i64())).collect::<Vec<i64>>(),
            }));
        }

        let mut line_items: Vec<Value> = Vec::new();
        let mut basic_pay: i64 = 0;
        let mut ot_pay: i64 = 0;
        let mut total_reg_hours: f64 = 0.0;
        let mut total_ot_hours: f64 = 0.0;

        if pay_type == "hourly" {
            for t in &payable_ts {
                let t_reg = t
                    .get("regular_hours")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0);
                let t_ot = t
                    .get("overtime_hours")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0);
                let w_date = t.get("work_date").and_then(|v| v.as_str()).unwrap_or("");
                let pid = t.get("project_id").and_then(|v| v.as_i64());
                let tid = t.get("id").and_then(|v| v.as_i64()).unwrap_or(0);

                total_reg_hours += t_reg;
                total_ot_hours += t_ot;

                let loc = t
                    .get("location")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let rate_res = resolve_worker_rate(
                    db,
                    org_id,
                    emp_id,
                    w_date,
                    pid,
                    loc,
                    emp.get("role").and_then(|v| v.as_str()),
                    Some("hourly"),
                )
                .await?;

                if let Some(rate_currency) = rate_res.get("currency").and_then(|v| v.as_str()) {
                    if !rate_currency.is_empty()
                        && crate::db::documents::normalize_currency(Some(rate_currency))
                            != crate::db::documents::normalize_currency(Some(currency))
                    {
                        return Err(AppError::BadRequest(format!(
                            "A timesheet rate for {} uses a different currency from the payroll run.",
                            emp_name
                        )));
                    }
                }
                let entry_rate_m = rate_res
                    .get("rate_minor")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                let entry_source = rate_res
                    .get("source")
                    .and_then(|v| v.as_str())
                    .unwrap_or("HOURLY");
                let entry_rule = rate_res
                    .get("rule")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Worker Hourly Rate");

                if t_reg > 0.0 {
                    let reg_amt = ((t_reg * (entry_rate_m as f64)).round()) as i64;
                    basic_pay += reg_amt;
                    line_items.push(json!({
                        "category": "EARNING",
                        "name": if let Some(p) = pid { format!("Regular Hourly Wages (Project #{})", p) } else { "Regular Hourly Wages".to_string() },
                        "amount_minor": reg_amt,
                        "unit": "HOURS",
                        "quantity": t_reg,
                        "base_rate_minor": entry_rate_m,
                        "multiplier": 1.0,
                        "effective_rate_minor": entry_rate_m,
                        "rate_source": entry_source,
                        "rule_used": entry_rule,
                        "source_type": "timesheet",
                        "source_ids": [tid],
                        "work_dates": [w_date],
                        "reference_type": Value::Null,
                        "reference_id": Value::Null,
                    }));
                }

                if t_ot > 0.0 {
                    let emp_ot_basis = comp
                        .and_then(|c| c.get("overtime_rates_basis").and_then(Value::as_str))
                        .and_then(|s| crate::db::workforce_policy::normalize_policy_basis(Some(s)))
                        .unwrap_or(crate::db::workforce_policy::BASIS_LEGACY_PINNED);
                    let ot_mult = if emp_ot_basis == crate::db::workforce_policy::BASIS_INHERIT_ORG
                    {
                        org_policy.ot_multiplier
                    } else {
                        comp.and_then(|c| c.get("overtime_multiplier").and_then(|v| v.as_f64()))
                            .filter(|v| *v > 0.0)
                            .unwrap_or(org_policy.ot_multiplier)
                    };
                    let resolved_overtime = rate_res
                        .get("overtime_rate_minor")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0);
                    let fixed_overtime = if resolved_overtime > 0 {
                        resolved_overtime
                    } else {
                        overtime_rate_minor
                    };
                    let eff_ot_rate = if fixed_overtime > 0 {
                        fixed_overtime
                    } else {
                        ((entry_rate_m as f64) * ot_mult).round() as i64
                    };
                    let ot_amt = ((t_ot * (eff_ot_rate as f64)).round()) as i64;
                    ot_pay += ot_amt;
                    line_items.push(json!({
                        "category": "EARNING",
                        "name": format!("Overtime Pay ({:.1} hrs)", t_ot),
                        "amount_minor": ot_amt,
                        "unit": "HOURS",
                        "quantity": t_ot,
                        "base_rate_minor": entry_rate_m,
                        "multiplier": if fixed_overtime > 0 { 1.0 } else { ot_mult },
                        "effective_rate_minor": eff_ot_rate,
                        "rate_source": entry_source,
                        "rule_used": if fixed_overtime > 0 { "Fixed overtime rate".to_string() } else { format!("Overtime {:.1}x Multiplier", ot_mult) },
                        "source_type": "timesheet",
                        "source_ids": [tid],
                        "work_dates": [w_date],
                        "reference_type": Value::Null,
                        "reference_id": Value::Null,
                    }));
                }
            }
        } else if pay_type == "daily" {
            let mut days_count: f64 = 0.0;
            let mut hours_by_date: HashMap<&str, f64> = HashMap::new();
            for t in &payable_ts {
                let th = t.get("total_hours").and_then(|v| v.as_f64()).unwrap_or(0.0);
                total_reg_hours += th;
                let date = t.get("work_date").and_then(|v| v.as_str()).unwrap_or("");
                *hours_by_date.entry(date).or_default() += th;
            }
            let half_threshold = if comp.is_some() {
                (std_hours_day / 2.0).max(0.5)
            } else {
                org_policy.half_day_threshold
            };
            for th in hours_by_date.values() {
                if *th >= std_hours_day {
                    days_count += 1.0;
                } else if *th >= half_threshold {
                    days_count += 0.5;
                }
            }
            basic_pay = ((days_count * (base_rate_minor as f64)).round()) as i64;
            line_items.push(json!({
                "category": "EARNING",
                "name": format!("Daily Wages ({:.1} days)", days_count),
                "amount_minor": basic_pay,
                "unit": "DAYS",
                "quantity": days_count,
                "base_rate_minor": base_rate_minor,
                "multiplier": 1.0,
                "effective_rate_minor": base_rate_minor,
                "rate_source": "AGREEMENT",
                "rule_used": "Daily Wages",
                "source_type": "timesheet",
                "source_ids": payable_ts.iter().filter_map(|t| t.get("id").and_then(|v| v.as_i64())).collect::<Vec<i64>>(),
                "work_dates": payable_ts.iter().filter_map(|t| t.get("work_date").and_then(|v| v.as_str())).collect::<Vec<&str>>(),
                "reference_type": Value::Null,
                "reference_id": Value::Null,
            }));
        } else {
            // Salaried (monthly, monthly_with_lop, annual, etc.)
            basic_pay = base_rate_minor;
            line_items.push(json!({
                "category": "EARNING",
                "name": "Basic Monthly Salary",
                "amount_minor": basic_pay,
                "unit": "FIXED",
                "quantity": 1.0,
                "base_rate_minor": basic_pay,
                "multiplier": 1.0,
                "effective_rate_minor": basic_pay,
                "rate_source": "AGREEMENT",
                "rule_used": "Monthly Base Salary",
                "source_type": "agreement",
                "source_ids": comp.and_then(|c| c.get("id").and_then(|v| v.as_i64())).map(|id| vec![id]).unwrap_or_default(),
                "work_dates": [],
                "reference_type": Value::Null,
                "reference_id": Value::Null,
            }));

            let emp_ot_h: f64 = payable_ts
                .iter()
                .map(|t| {
                    t.get("overtime_hours")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0)
                })
                .sum();
            total_reg_hours = payable_ts
                .iter()
                .map(|t| {
                    t.get("regular_hours")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0)
                })
                .sum();
            total_ot_hours = emp_ot_h;

            if emp_ot_h > 0.0 {
                let hourly_equiv = (base_rate_minor as f64)
                    / ((period_workdays as f64) * std_hours_day).max(160.0);
                let emp_ot_basis = comp
                    .and_then(|c| c.get("overtime_rates_basis").and_then(Value::as_str))
                    .and_then(|s| crate::db::workforce_policy::normalize_policy_basis(Some(s)))
                    .unwrap_or(crate::db::workforce_policy::BASIS_LEGACY_PINNED);
                let ot_mult_cfg = if emp_ot_basis == crate::db::workforce_policy::BASIS_INHERIT_ORG
                {
                    org_policy.ot_multiplier
                } else {
                    comp.and_then(|c| c.get("overtime_multiplier").and_then(|v| v.as_f64()))
                        .filter(|v| *v > 0.0)
                        .unwrap_or(org_policy.ot_multiplier)
                };
                let (ot_eff_rate, ot_mult) = if overtime_rate_minor > 0 {
                    (overtime_rate_minor, 1.0)
                } else {
                    ((hourly_equiv * ot_mult_cfg).round() as i64, ot_mult_cfg)
                };
                ot_pay = ((emp_ot_h * (ot_eff_rate as f64)).round()) as i64;
                line_items.push(json!({
                    "category": "EARNING",
                    "name": format!("Overtime Pay ({:.1} hrs)", emp_ot_h),
                    "amount_minor": ot_pay,
                    "unit": "HOURS",
                    "quantity": emp_ot_h,
                    "base_rate_minor": if overtime_rate_minor > 0 { overtime_rate_minor } else { hourly_equiv.round() as i64 },
                    "multiplier": ot_mult,
                    "effective_rate_minor": ot_eff_rate,
                    "rate_source": if overtime_rate_minor > 0 { "AGREEMENT" } else { "DEFAULT_RULE" },
                    "rule_used": if overtime_rate_minor == 0 { format!("Overtime {:.2}x Multiplier", ot_mult_cfg) } else { "Overtime Agreement Rate".to_string() },
                    "source_type": "timesheet",
                    "source_ids": payable_ts.iter().filter(|t| t.get("overtime_hours").and_then(|v| v.as_f64()).unwrap_or(0.0) > 0.0).filter_map(|t| t.get("id").and_then(|v| v.as_i64())).collect::<Vec<i64>>(),
                    "work_dates": payable_ts.iter().filter(|t| t.get("overtime_hours").and_then(|v| v.as_f64()).unwrap_or(0.0) > 0.0).filter_map(|t| t.get("work_date").and_then(|v| v.as_str())).collect::<Vec<&str>>(),
                    "reference_type": Value::Null,
                    "reference_id": Value::Null,
                }));
            }
        }

        // Allowances
        let mut allowances: i64 = 0;
        for c in &components {
            let c_type = c
                .get("component_type")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let c_name = c.get("name").and_then(|v| v.as_str()).unwrap_or("");
            if c_type == "EARNING" {
                let name_lower = c_name.trim().to_lowercase();
                if name_lower == "basic salary"
                    || name_lower == "basic"
                    || name_lower == "salary"
                    || name_lower == "base salary"
                {
                    continue;
                }
                let raw_amt = c.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
                let pct = c.get("percentage").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let amt = if raw_amt > 0 {
                    raw_amt
                } else if pct > 0.0 {
                    ((basic_pay as f64) * pct / 100.0).round() as i64
                } else {
                    raw_amt
                };
                allowances += amt;
                line_items.push(json!({
                    "category": "EARNING",
                    "name": c_name,
                    "amount_minor": amt,
                    "unit": "FIXED",
                    "quantity": 1.0,
                    "base_rate_minor": amt,
                    "multiplier": 1.0,
                    "effective_rate_minor": amt,
                    "rate_source": "AGREEMENT_COMPONENT",
                    "rule_used": "Compensation Component",
                    "source_type": "component",
                    "source_ids": [c.get("id").and_then(|v| v.as_i64()).unwrap_or(0)],
                    "work_dates": [],
                    "reference_type": "component",
                    "reference_id": c.get("id").and_then(|v| v.as_i64()),
                }));
            }
        }

        let gross = basic_pay + allowances + ot_pay;

        // Statutory Deductions
        for c in &components {
            let c_type = c
                .get("component_type")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let c_name = c.get("name").and_then(|v| v.as_str()).unwrap_or("");
            if c_type == "DEDUCTION" {
                let raw_amt = c.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
                let pct = c.get("percentage").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let amt = if raw_amt > 0 {
                    raw_amt
                } else if pct > 0.0 {
                    ((basic_pay as f64) * pct / 100.0).round() as i64
                } else {
                    raw_amt
                };
                line_items.push(json!({
                    "category": "DEDUCTION",
                    "name": c_name,
                    "amount_minor": amt,
                    "unit": "FIXED",
                    "quantity": 1.0,
                    "base_rate_minor": amt,
                    "multiplier": 1.0,
                    "effective_rate_minor": amt,
                    "rate_source": "AGREEMENT_COMPONENT",
                    "rule_used": "Statutory Deduction",
                    "source_type": "component",
                    "source_ids": [c.get("id").and_then(|v| v.as_i64()).unwrap_or(0)],
                    "work_dates": [],
                    "reference_type": "component",
                    "reference_id": c.get("id").and_then(|v| v.as_i64()),
                }));
            }
        }

        // Loss of Pay (LOP)
        if pay_type == "monthly_with_lop" {
            let emp_leaves = leaves_by_emp.get(&emp_id).cloned().unwrap_or_default();
            let mut total_unpaid_days: f64 = 0.0;
            let mut leave_ids = Vec::new();
            for lv in &emp_leaves {
                if let Some(id) = lv.get("id").and_then(|v| v.as_i64()) {
                    leave_ids.push(id);
                }
                let dc = lv.get("days_count").and_then(|v| v.as_f64()).unwrap_or(1.0);
                total_unpaid_days += dc;
            }
            if total_unpaid_days > 0.0 {
                let parsed_divisor = match comp_meta.get("lop_divisor") {
                    Some(Value::Number(n)) => n.as_f64().filter(|v| v.is_finite() && *v > 0.0),
                    Some(Value::String(s)) => {
                        let trimmed = s.trim();
                        if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("period_workdays") {
                            None
                        } else {
                            trimmed
                                .parse::<f64>()
                                .ok()
                                .filter(|v| v.is_finite() && *v > 0.0)
                        }
                    }
                    _ => None,
                };
                let lop_divisor = parsed_divisor.unwrap_or((period_workdays as f64).max(1.0));
                let daily_ded_rate = ((base_rate_minor as f64) / lop_divisor).round() as i64;
                let lop_ded = ((total_unpaid_days * (daily_ded_rate as f64)).round()) as i64;
                line_items.push(json!({
                    "category": "DEDUCTION",
                    "name": format!("Loss of Pay (LOP - {:.1} days / Divisor: {})", total_unpaid_days, lop_divisor as i64),
                    "amount_minor": lop_ded,
                    "unit": "DAYS",
                    "quantity": total_unpaid_days,
                    "base_rate_minor": daily_ded_rate,
                    "multiplier": 1.0,
                    "effective_rate_minor": daily_ded_rate,
                    "rate_source": "AGREEMENT_LOP",
                    "rule_used": format!("Configurable LOP Divisor ({})", lop_divisor as i64),
                    "source_type": "leave",
                    "source_ids": leave_ids,
                    "work_dates": [],
                    "reference_type": "leave",
                    "reference_id": leave_ids.first().copied(),
                }));
            }
        }

        // Advances
        let emp_advs = advances_by_emp.get(&emp_id).cloned().unwrap_or_default();
        for adv in &emp_advs {
            if let Some(source_currency) = adv.get("currency").and_then(|v| v.as_str()) {
                if !source_currency.is_empty()
                    && crate::db::documents::normalize_currency(Some(source_currency))
                        != crate::db::documents::normalize_currency(Some(currency))
                {
                    return Err(AppError::BadRequest(format!(
                        "A financial record for {} uses a different currency from the payroll run.",
                        emp_name
                    )));
                }
            }
            let amt_m = adv
                .get("amount_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let rep_m = adv
                .get("repaid_amount_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let rem = amt_m - rep_m;
            let method = adv
                .get("recovery_method")
                .and_then(|v| v.as_str())
                .unwrap_or("NEXT_PAYROLL");
            let adv_num = adv
                .get("advance_number")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let adv_id = adv.get("id").and_then(|v| v.as_i64()).unwrap_or(0);

            let ded = if method == "NEXT_PAYROLL" {
                rem
            } else if method == "INSTALLMENTS" {
                let adv_meta = match adv.get("meta_json") {
                    Some(Value::Object(m)) => Value::Object(m.clone()),
                    Some(Value::String(s)) => serde_json::from_str(s).unwrap_or(json!({})),
                    _ => json!({}),
                };
                let inst = adv
                    .get("installments_count")
                    .and_then(|v| v.as_i64())
                    .or_else(|| adv_meta.get("installments_count").and_then(|v| v.as_i64()))
                    .unwrap_or(1)
                    .max(1);
                rem.min(((amt_m as f64) / (inst as f64)).ceil() as i64)
            } else {
                0
            };

            if ded > 0 {
                line_items.push(json!({
                    "category": "DEDUCTION",
                    "name": format!("Advance Repayment ({})", adv_num),
                    "amount_minor": ded,
                    "unit": "FIXED",
                    "quantity": 1.0,
                    "base_rate_minor": ded,
                    "multiplier": 1.0,
                    "effective_rate_minor": ded,
                    "rate_source": "ADVANCE_RECOVERY",
                    "rule_used": format!("Recovery Method {}", method),
                    "source_balance_minor": rem,
                    "source_type": "advance",
                    "source_ids": [adv_id],
                    "work_dates": [],
                    "reference_type": "advance",
                    "reference_id": adv_id,
                }));
            }
        }

        // Loans
        let emp_loans = loans_by_emp.get(&emp_id).cloned().unwrap_or_default();
        for ln in &emp_loans {
            if let Some(source_currency) = ln.get("currency").and_then(|v| v.as_str()) {
                if !source_currency.is_empty()
                    && crate::db::documents::normalize_currency(Some(source_currency))
                        != crate::db::documents::normalize_currency(Some(currency))
                {
                    return Err(AppError::BadRequest(format!(
                        "A financial record for {} uses a different currency from the payroll run.",
                        emp_name
                    )));
                }
            }
            let bal = ln
                .get("balance_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let emi = ln
                .get("monthly_installment_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let ln_num = ln.get("loan_number").and_then(|v| v.as_str()).unwrap_or("");
            let ln_id = ln.get("id").and_then(|v| v.as_i64()).unwrap_or(0);

            let ded = bal.min(emi);
            if ded > 0 {
                line_items.push(json!({
                    "category": "DEDUCTION",
                    "name": format!("Loan Installment ({})", ln_num),
                    "amount_minor": ded,
                    "unit": "FIXED",
                    "quantity": 1.0,
                    "base_rate_minor": ded,
                    "multiplier": 1.0,
                    "effective_rate_minor": ded,
                    "rate_source": "LOAN_RECOVERY",
                    "rule_used": "Loan Monthly Installment",
                    "source_balance_minor": bal,
                    "source_type": "loan",
                    "source_ids": [ln_id],
                    "work_dates": [],
                    "reference_type": "loan",
                    "reference_id": ln_id,
                }));
            }
        }

        // Allocate deductions in their displayed order so recovery postings match the
        // actual deduction when the worker has insufficient gross pay.
        let mut available = gross.max(0);
        let mut statutory = 0;
        let mut lop_ded = 0;
        let mut adv_ded = 0;
        let mut loan_ded = 0;
        for item in &mut line_items {
            if item.get("category").and_then(|v| v.as_str()) != Some("DEDUCTION") {
                continue;
            }
            let requested = item
                .get("amount_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0)
                .max(0);
            let applied = requested.min(available);
            available -= applied;
            item["amount_minor"] = json!(applied);
            item["base_rate_minor"] = json!(applied);
            item["effective_rate_minor"] = json!(applied);
            match item
                .get("reference_type")
                .and_then(|v| v.as_str())
                .unwrap_or("")
            {
                "advance" => adv_ded += applied,
                "loan" => loan_ded += applied,
                "leave" => lop_ded += applied,
                _ => statutory += applied,
            }
            if applied < requested {
                exceptions.push(json!({
                    "type": "DEDUCTION_CAPPED",
                    "employee_id": emp_id,
                    "employee_name": emp_name,
                    "message": format!("A deduction for {} was reduced to the available gross pay. The remaining balance is still owed.", emp_name),
                    "entry_ids": [],
                }));
            }
        }
        let tot_ded = statutory + lop_ded + adv_ded + loan_ded;

        // Reimbursements
        let emp_reims = reimbursements_by_emp
            .get(&emp_id)
            .cloned()
            .unwrap_or_default();
        let mut reim: i64 = 0;
        for rm in &emp_reims {
            if let Some(source_currency) = rm.get("currency").and_then(|v| v.as_str()) {
                if !source_currency.is_empty()
                    && crate::db::documents::normalize_currency(Some(source_currency))
                        != crate::db::documents::normalize_currency(Some(currency))
                {
                    return Err(AppError::BadRequest(format!(
                        "A financial record for {} uses a different currency from the payroll run.",
                        emp_name
                    )));
                }
            }
            let amt = rm.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
            let c_num = rm
                .get("claim_number")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let desc = rm.get("description").and_then(|v| v.as_str()).unwrap_or("");
            let r_id = rm.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
            reim += amt;
            line_items.push(json!({
                "category": "REIMBURSEMENT",
                "name": format!("Reimbursement ({}): {}", c_num, desc),
                "amount_minor": amt,
                "unit": "FIXED",
                "quantity": 1.0,
                "base_rate_minor": amt,
                "multiplier": 1.0,
                "effective_rate_minor": amt,
                "rate_source": "REIMBURSEMENT_CLAIM",
                "source_currency": rm.get("currency").and_then(|v| v.as_str()).unwrap_or(""),
                "rule_used": "Approved Expense Claim",
                "source_type": "reimbursement",
                "source_ids": [r_id],
                "work_dates": [],
                "reference_type": "reimbursement",
                "reference_id": r_id,
            }));
        }

        let net = gross - tot_ded + reim;
        let ps_num = format!("PS-{}-{}", run_number, emp_id);
        let line_items_str =
            serde_json::to_string(&line_items).unwrap_or_else(|_| "[]".to_string());

        let payslip_meta_str = {
            let emp_wh_basis = comp
                .and_then(|c| c.get("working_hours_basis").and_then(Value::as_str))
                .and_then(|s| crate::db::workforce_policy::normalize_policy_basis(Some(s)))
                .unwrap_or(if comp.is_some() {
                    crate::db::workforce_policy::BASIS_LEGACY_PINNED
                } else {
                    crate::db::workforce_policy::BASIS_INHERIT_ORG
                });
            let emp_ot_basis = comp
                .and_then(|c| c.get("overtime_rates_basis").and_then(Value::as_str))
                .and_then(|s| crate::db::workforce_policy::normalize_policy_basis(Some(s)))
                .unwrap_or(if comp.is_some() {
                    crate::db::workforce_policy::BASIS_LEGACY_PINNED
                } else {
                    crate::db::workforce_policy::BASIS_INHERIT_ORG
                });
            let emp_std_week = if emp_wh_basis == crate::db::workforce_policy::BASIS_INHERIT_ORG {
                org_policy.std_weekly
            } else {
                comp.and_then(|c| c.get("standard_hours_per_week").and_then(Value::as_f64))
                    .filter(|v| *v > 0.0)
                    .unwrap_or(org_policy.std_weekly)
            };
            let emp_ot_mode = if emp_wh_basis == crate::db::workforce_policy::BASIS_INHERIT_ORG {
                org_policy.overtime_mode.as_str()
            } else {
                comp.and_then(|c| c.get("overtime_calculation_mode").and_then(Value::as_str))
                    .filter(|s| matches!(*s, "daily" | "weekly" | "both"))
                    .unwrap_or(org_policy.overtime_mode.as_str())
            };
            let mut prov = run_policy_provenance.clone();
            if let Value::Object(ref mut m) = prov {
                m.insert(
                    "compensation_id".to_string(),
                    json!(comp.and_then(|c| c.get("id").and_then(Value::as_i64))),
                );
                m.insert("working_hours_source".to_string(), json!(emp_wh_basis));
                m.insert("overtime_rates_source".to_string(), json!(emp_ot_basis));
                m.insert("standard_hours_per_day".to_string(), json!(std_hours_day));
                m.insert("standard_hours_per_week".to_string(), json!(emp_std_week));
                m.insert("overtime_calculation_mode".to_string(), json!(emp_ot_mode));
            }
            if !policy_snapshot_str.is_empty() {
                json!({
                    "policy_snapshot": org_policy.snapshot_json(),
                    "policy_provenance": prov,
                })
                .to_string()
            } else {
                "{}".to_string()
            }
        };

        uow.add(
            "INSERT INTO payslips ( \
                org_id, payroll_run_id, employee_id, payslip_number, period_start, period_end, pay_date, currency, \
                basic_salary_minor, allowances_minor, overtime_pay_minor, gross_pay_minor, statutory_deductions_minor, \
                advance_deduction_minor, loan_deduction_minor, other_deductions_minor, total_deductions_minor, reimbursements_minor, \
                net_pay_minor, regular_hours, overtime_hours, status, line_items_json, notes, meta_json \
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, '', ?)",
            vec![
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(run_id),
                libsql::Value::Integer(emp_id),
                libsql::Value::Text(ps_num),
                libsql::Value::Text(period_start.to_string()),
                libsql::Value::Text(period_end.to_string()),
                libsql::Value::Text(pay_date.to_string()),
                libsql::Value::Text(currency.to_string()),
                libsql::Value::Integer(basic_pay),
                libsql::Value::Integer(allowances),
                libsql::Value::Integer(ot_pay),
                libsql::Value::Integer(gross),
                libsql::Value::Integer(statutory),
                libsql::Value::Integer(adv_ded),
                libsql::Value::Integer(loan_ded),
                libsql::Value::Integer(lop_ded),
                libsql::Value::Integer(tot_ded),
                libsql::Value::Integer(reim),
                libsql::Value::Integer(net),
                libsql::Value::Real(total_reg_hours),
                libsql::Value::Real(total_ot_hours),
                libsql::Value::Text(line_items_str),
                libsql::Value::Text(payslip_meta_str),
            ],
        );

        tot_gross += gross;
        tot_deductions += tot_ded;
        tot_reimbursements += reim;
        tot_net += net;
    }

    let mut run_meta = match run.get("meta_json") {
        Some(Value::Object(m)) => m.clone(),
        Some(Value::String(s)) => serde_json::from_str(s).unwrap_or_default(),
        _ => serde_json::Map::new(),
    };
    run_meta.insert("exceptions".to_string(), json!(exceptions));
    run_meta.insert("policy_provenance".to_string(), run_policy_provenance);
    run_meta.insert(
        "timesheet_fingerprints".to_string(),
        Value::Object(timesheet_fingerprints),
    );
    if !override_ids.is_empty() {
        let mut ov_list = run_meta
            .get("overrides")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        ov_list.push(json!({
            "user_id": user_id,
            "timestamp": Utc::now().to_rfc3339(),
            "reason": if override_reason.is_empty() { "Payroll Admin Override" } else { override_reason },
            "entry_ids": override_ids.iter().copied().collect::<Vec<i64>>(),
        }));
        run_meta.insert("overrides".to_string(), Value::Array(ov_list));
    }

    let run_meta_str = serde_json::to_string(&run_meta).unwrap_or_else(|_| "{}".to_string());

    uow.add(
        "UPDATE payroll_runs SET \
            status = 'CALCULATED', total_gross_minor = ?, total_deductions_minor = ?, \
            total_reimbursements_minor = ?, total_net_minor = ?, employees_count = ?, \
            meta_json = ?, updated_at = datetime('now') \
         WHERE id = ? AND org_id = ?",
        vec![
            libsql::Value::Integer(tot_gross),
            libsql::Value::Integer(tot_deductions),
            libsql::Value::Integer(tot_reimbursements),
            libsql::Value::Integer(tot_net),
            libsql::Value::Integer(employees.len() as i64),
            libsql::Value::Text(run_meta_str),
            libsql::Value::Integer(run_id),
            libsql::Value::Integer(org_id),
        ],
    );

    uow.event(
        "payroll.run_calculated",
        "payroll_runs",
        run_id,
        json!({
            "total_gross_minor": tot_gross,
            "total_net_minor": tot_net,
            "employees_count": employees.len(),
            "exceptions_count": exceptions.len()
        }),
    );

    uow.commit_in_transaction().await?;
    tx.commit().await?;

    get_payroll_run(original_db, org_id, run_id).await
}

pub async fn approve_payroll_run(
    db: &Connection,
    org_id: i64,
    run_id: i64,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    approve_payroll_run_with_audit(db, org_id, run_id, user_id, None).await
}

pub async fn approve_payroll_run_with_audit(
    db: &Connection,
    org_id: i64,
    run_id: i64,
    user_id: Option<i64>,
    audit_ctx: Option<&crate::audit::AuditContext>,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let run = crate::db::verify_child(&tx, org_id, "payroll_runs", run_id).await?;
    if run.get("archived_at").is_some_and(|value| !value.is_null()) {
        return Err(AppError::Conflict(
            "Restore this pay run before approving it.".into(),
        ));
    }
    let status = run.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if status != "CALCULATED" {
        return Err(AppError::BadRequest(format!(
            "Cannot approve payroll run in status '{}'; must be 'CALCULATED'",
            status
        )));
    }
    let _ = decode_stored_employee_ids_with_message(
        run.get("employee_ids_json"),
        INVALID_STORED_EMP_IDS_APPROVE_MSG,
    )?;

    let run_num = run.get("run_number").and_then(|v| v.as_str()).unwrap_or("");
    let period_start = run
        .get("period_start")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let period_end = run.get("period_end").and_then(|v| v.as_str()).unwrap_or("");
    let period_versions = crate::db::workforce_policy::check_period_policy_versions(
        &tx,
        org_id,
        period_start,
        period_end,
    )
    .await?;
    if period_versions.len() > 1 {
        let boundaries: Vec<String> = period_versions
            .iter()
            .skip(1)
            .map(|v| format!("v{} ({})", v.version_number, v.effective_from))
            .collect();
        return Err(AppError::Conflict(format!(
            "Cannot approve pay run spanning multiple business default policy versions ({}).",
            boundaries.join(", ")
        )));
    }

    let run_meta_val = match run.get("meta_json") {
        Some(Value::Object(m)) => Value::Object(m.clone()),
        Some(Value::String(s)) => serde_json::from_str(s).unwrap_or(json!({})),
        _ => json!({}),
    };
    let fingerprints = run_meta_val
        .get("timesheet_fingerprints")
        .and_then(|v| v.as_object())
        .cloned();

    let mut covered_ids: Vec<i64> = Vec::new();
    if let Some(ref fps) = fingerprints {
        for (tid_str, fp) in fps {
            let tid = tid_str.parse::<i64>().unwrap_or(0);
            if tid <= 0 {
                continue;
            }
            covered_ids.push(tid);
            let mut ts_rows = tx
                .query(
                    "SELECT status, archived_at, total_hours, regular_hours, overtime_hours, meta_json \
                     FROM timesheets WHERE org_id = ? AND id = ?",
                    [org_id, tid],
                )
                .await?;
            let Some(ts_row) = ts_rows.next().await? else {
                return Err(AppError::Conflict(
                    "A timesheet in this payroll run was deleted. Recalculate before approving."
                        .into(),
                ));
            };
            let ts_status: String = ts_row.get(0)?;
            let ts_archived: Option<String> = ts_row.get(1)?;
            let ts_tot: f64 = ts_row.get(2)?;
            let ts_reg: f64 = ts_row.get(3)?;
            let ts_ot: f64 = ts_row.get(4)?;
            let ts_meta_str: String = ts_row.get::<Option<String>>(5)?.unwrap_or_default();
            drop(ts_rows);

            let has_reset = serde_json::from_str::<Value>(&ts_meta_str)
                .ok()
                .and_then(|v| v.as_object().map(|m| m.contains_key("approval_reset_at")))
                .unwrap_or(false);
            let fp_status = fp.get("status").and_then(|v| v.as_str()).unwrap_or("");
            let fp_tot = fp
                .get("total_hours")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let fp_reg = fp
                .get("regular_hours")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let fp_ot = fp
                .get("overtime_hours")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let was_approved = matches!(fp_status, "APPROVED" | "CLIENT_SIGNED" | "LOCKED");
            let still_approved =
                matches!(ts_status.as_str(), "APPROVED" | "CLIENT_SIGNED" | "LOCKED");

            if ts_archived.is_some()
                || has_reset
                || (was_approved && !still_approved)
                || (ts_tot - fp_tot).abs() > 1e-6
                || (ts_reg - fp_reg).abs() > 1e-6
                || (ts_ot - fp_ot).abs() > 1e-6
            {
                return Err(AppError::Conflict(
                    "Timesheets changed after payroll calculation. Recalculate this payroll run before approving."
                        .into(),
                ));
            }
        }
    }

    let mut uow = UnitOfWork::new(&tx, org_id);
    uow.add(
        "UPDATE payroll_runs SET status = 'APPROVED', approved_by_user_id = ?, approved_date = datetime('now'), \
         updated_at = datetime('now') WHERE id = ? AND org_id = ?",
        vec![
            user_id.map(libsql::Value::Integer).unwrap_or(libsql::Value::Null),
            libsql::Value::Integer(run_id),
            libsql::Value::Integer(org_id),
        ],
    );
    uow.add(
        "UPDATE payslips SET status = 'APPROVED', updated_at = datetime('now') WHERE payroll_run_id = ? AND org_id = ?",
        vec![libsql::Value::Integer(run_id), libsql::Value::Integer(org_id)],
    );
    if !covered_ids.is_empty() {
        let placeholders = vec!["?"; covered_ids.len()].join(",");
        let sql = format!(
            "UPDATE timesheets SET status = 'LOCKED', updated_at = (datetime('now')) \
             WHERE org_id = ? AND status IN ('APPROVED', 'CLIENT_SIGNED') AND archived_at IS NULL AND id IN ({placeholders})"
        );
        let mut params = vec![libsql::Value::Integer(org_id)];
        for tid in &covered_ids {
            params.push(libsql::Value::Integer(*tid));
        }
        uow.add(sql, params);
    } else if !period_start.is_empty() && !period_end.is_empty() {
        uow.add(
            "UPDATE timesheets SET status = 'LOCKED', updated_at = (datetime('now')) \
             WHERE org_id = ? AND status IN ('APPROVED', 'CLIENT_SIGNED') AND archived_at IS NULL AND work_date >= ? AND work_date <= ? \
             AND employee_id IN (SELECT employee_id FROM payslips WHERE payroll_run_id = ? AND org_id = ?)",
            vec![
                libsql::Value::Integer(org_id),
                libsql::Value::Text(period_start.to_string()),
                libsql::Value::Text(period_end.to_string()),
                libsql::Value::Integer(run_id),
                libsql::Value::Integer(org_id),
            ],
        );
    }
    if let Some(actx) = audit_ctx {
        uow.commit_in_transaction().await?;
        let ev = crate::audit::AuditEvent::from_context(
            actx,
            "payroll.run_approved",
            crate::audit::AuditCategory::HrPayroll,
            "payroll_runs",
            Some(run_id),
        )
        .with_metadata(json!({ "run_number": run_num }));
        crate::audit::persist_audit_event(&tx, &ev).await?;
    } else {
        uow.event(
            "payroll.run_approved",
            "payroll_runs",
            run_id,
            json!({ "run_number": run_num }),
        );
        uow.commit_in_transaction().await?;
    }
    tx.commit().await?;

    get_payroll_run(db, org_id, run_id).await
}

pub async fn pay_payroll_run(
    db: &Connection,
    org_id: i64,
    run_id: i64,
    payload: &Value,
    _user_id: Option<i64>,
) -> Result<Value, AppError> {
    let run = crate::db::verify_child(db, org_id, "payroll_runs", run_id).await?;
    let status = run.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if status != "APPROVED" {
        return Err(AppError::BadRequest(format!(
            "Cannot disburse/pay payroll run in status '{}'; must be 'APPROVED'",
            status
        )));
    }

    let today = crate::db::customer_accounts::org_today(db, org_id).await?;
    let paid_date = payload
        .get("paid_date")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or(today);
    let payment_ref = payload
        .get("payment_reference")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let notes = payload.get("notes").and_then(|v| v.as_str()).unwrap_or("");
    let run_curr = run.get("currency").and_then(|v| v.as_str()).unwrap_or("₹");
    let run_num = run.get("run_number").and_then(|v| v.as_str()).unwrap_or("");
    let title = run.get("title").and_then(|v| v.as_str()).unwrap_or("");

    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut rows = tx
        .query(
            "SELECT * FROM payslips WHERE org_id = ? AND payroll_run_id = ?",
            [
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(run_id),
            ],
        )
        .await?;
    let mut payslips = Vec::new();
    while let Some(r) = rows.next().await? {
        payslips.push(row_to_json(&r)?);
    }
    drop(rows);

    let mut overlap_rows = tx
        .query(
            "SELECT other.employee_id FROM payslips current_slip \
             JOIN payslips other ON other.org_id = current_slip.org_id AND other.employee_id = current_slip.employee_id \
             JOIN payroll_runs other_run ON other_run.org_id = other.org_id AND other_run.id = other.payroll_run_id \
             JOIN payroll_runs current_run ON current_run.org_id = current_slip.org_id AND current_run.id = current_slip.payroll_run_id \
             WHERE current_slip.org_id = ? AND current_slip.payroll_run_id = ? \
             AND other_run.id != current_run.id AND other_run.status = 'PAID' \
             AND other_run.period_start <= current_run.period_end AND other_run.period_end >= current_run.period_start LIMIT 1",
            [libsql::Value::Integer(org_id), libsql::Value::Integer(run_id)],
        )
        .await?;
    if overlap_rows.next().await?.is_some() {
        return Err(AppError::Conflict(
            "A worker in this run already has paid payroll for an overlapping period.".to_string(),
        ));
    }
    drop(overlap_rows);

    let paid_updated = tx
        .execute(
            "UPDATE payroll_runs SET status = 'PAID', paid_date = ?, payment_reference = ?, notes = ?, \
             updated_at = datetime('now') WHERE id = ? AND org_id = ? AND status = 'APPROVED'",
            [
                libsql::Value::Text(paid_date.clone()),
                libsql::Value::Text(payment_ref.to_string()),
                libsql::Value::Text(notes.to_string()),
                libsql::Value::Integer(run_id),
                libsql::Value::Integer(org_id),
            ],
        )
        .await?;
    if paid_updated != 1 {
        return Err(AppError::Conflict(
            "Payroll run is no longer in 'APPROVED' status".to_string(),
        ));
    }

    tx.execute(
        "UPDATE payslips SET status = 'PAID', updated_at = datetime('now') WHERE payroll_run_id = ? AND org_id = ?",
        [
            libsql::Value::Integer(run_id),
            libsql::Value::Integer(org_id),
        ],
    )
    .await?;

    for ps in payslips {
        let emp_id = ps.get("employee_id").and_then(|v| v.as_i64()).unwrap_or(0);
        let ps_id = ps.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let net_pay = ps
            .get("net_pay_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);

        let line_items: Vec<Value> = match ps.get("line_items_json") {
            Some(Value::Array(arr)) => arr.clone(),
            Some(Value::String(s)) => serde_json::from_str(s).unwrap_or_default(),
            _ => Vec::new(),
        };

        for item in line_items {
            let ref_type = item
                .get("reference_type")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let ref_id = item
                .get("reference_id")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let amt = item
                .get("amount_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);

            if ref_type == "advance" && ref_id > 0 && amt > 0 {
                let mut adv_rows = tx
                    .query(
                        "SELECT amount_minor, repaid_amount_minor, employee_id, status, currency FROM employee_advances WHERE id = ? AND org_id = ?",
                        [libsql::Value::Integer(ref_id), libsql::Value::Integer(org_id)],
                    )
                    .await?;
                let capped_amt = if let Some(r) = adv_rows.next().await? {
                    let total_m: i64 = r.get(0)?;
                    let rep_m: i64 = r.get(1)?;
                    let balance = (total_m - rep_m).max(0);
                    let owner: i64 = r.get(2)?;
                    let status: String = r.get(3)?;
                    let source_currency: String = r.get(4)?;
                    let expected = item.get("source_balance_minor").and_then(|v| v.as_i64());
                    if expected != Some(balance)
                        || owner != emp_id
                        || !matches!(status.as_str(), "DISBURSED" | "PARTIALLY_REPAID")
                        || (!source_currency.is_empty()
                            && crate::db::documents::normalize_currency(Some(&source_currency))
                                != crate::db::documents::normalize_currency(Some(run_curr)))
                    {
                        return Err(AppError::Conflict(
                            "An advance balance changed after calculation. Cancel this pay run and create a new one before recording payment.".to_string(),
                        ));
                    }
                    amt.min(balance)
                } else {
                    0
                };
                drop(adv_rows);
                if capped_amt != amt {
                    return Err(AppError::Conflict(
                        "An employee balance changed after payroll calculation. Cancel this pay run and create a new one before recording payment.".to_string(),
                    ));
                }
                if capped_amt > 0 {
                    tx.execute(
                        "UPDATE employee_advances SET repaid_amount_minor = repaid_amount_minor + ?, \
                         status = CASE WHEN (repaid_amount_minor + ?) >= amount_minor THEN 'REPAID' ELSE 'PARTIALLY_REPAID' END, \
                         updated_at = datetime('now') WHERE id = ? AND org_id = ?",
                        [
                            libsql::Value::Integer(capped_amt),
                            libsql::Value::Integer(capped_amt),
                            libsql::Value::Integer(ref_id),
                            libsql::Value::Integer(org_id),
                        ],
                    )
                    .await?;
                    tx.execute(
                        "INSERT INTO employee_ledger ( \
                            org_id, employee_id, entry_date, entry_type, amount_minor, \
                            direction, reference_type, reference_id, notes, currency \
                         ) VALUES (?, ?, ?, 'ADVANCE_REPAYMENT', ?, 'CREDIT', 'advance', ?, ?, ?)",
                        [
                            libsql::Value::Integer(org_id),
                            libsql::Value::Integer(emp_id),
                            libsql::Value::Text(paid_date.clone()),
                            libsql::Value::Integer(capped_amt),
                            libsql::Value::Integer(ref_id),
                            libsql::Value::Text(format!("Deducted in payroll {}", run_num)),
                            libsql::Value::Text(run_curr.to_string()),
                        ],
                    )
                    .await?;
                }
            } else if ref_type == "loan" && ref_id > 0 && amt > 0 {
                let mut ln_rows = tx
                    .query(
                        "SELECT balance_minor, employee_id, status, currency FROM employee_loans WHERE id = ? AND org_id = ?",
                        [
                            libsql::Value::Integer(ref_id),
                            libsql::Value::Integer(org_id),
                        ],
                    )
                    .await?;
                let capped_amt = if let Some(r) = ln_rows.next().await? {
                    let bal_m: i64 = r.get(0)?;
                    let balance = bal_m.max(0);
                    let owner: i64 = r.get(1)?;
                    let status: String = r.get(2)?;
                    let source_currency: String = r.get(3)?;
                    let expected = item.get("source_balance_minor").and_then(|v| v.as_i64());
                    if expected != Some(balance)
                        || owner != emp_id
                        || status != "ACTIVE"
                        || (!source_currency.is_empty()
                            && crate::db::documents::normalize_currency(Some(&source_currency))
                                != crate::db::documents::normalize_currency(Some(run_curr)))
                    {
                        return Err(AppError::Conflict(
                            "A loan balance changed after calculation. Cancel this pay run and create a new one before recording payment.".to_string(),
                        ));
                    }
                    amt.min(balance)
                } else {
                    0
                };
                drop(ln_rows);
                if capped_amt != amt {
                    return Err(AppError::Conflict(
                        "An employee balance changed after payroll calculation. Cancel this pay run and create a new one before recording payment.".to_string(),
                    ));
                }
                if capped_amt > 0 {
                    tx.execute(
                        "UPDATE employee_loans SET total_repaid_minor = total_repaid_minor + ?, \
                         balance_minor = MAX(0, balance_minor - ?), \
                         status = CASE WHEN (balance_minor - ?) <= 0 THEN 'PAID_OFF' ELSE 'ACTIVE' END, \
                         updated_at = datetime('now') WHERE id = ? AND org_id = ?",
                        [
                            libsql::Value::Integer(capped_amt),
                            libsql::Value::Integer(capped_amt),
                            libsql::Value::Integer(capped_amt),
                            libsql::Value::Integer(ref_id),
                            libsql::Value::Integer(org_id),
                        ],
                    )
                    .await?;
                    tx.execute(
                        "INSERT INTO employee_ledger ( \
                            org_id, employee_id, entry_date, entry_type, amount_minor, \
                            direction, reference_type, reference_id, notes, currency \
                         ) VALUES (?, ?, ?, 'LOAN_REPAYMENT', ?, 'CREDIT', 'loan', ?, ?, ?)",
                        [
                            libsql::Value::Integer(org_id),
                            libsql::Value::Integer(emp_id),
                            libsql::Value::Text(paid_date.clone()),
                            libsql::Value::Integer(capped_amt),
                            libsql::Value::Integer(ref_id),
                            libsql::Value::Text(format!("EMI deducted in payroll {}", run_num)),
                            libsql::Value::Text(run_curr.to_string()),
                        ],
                    )
                    .await?;
                }
            } else if ref_type == "reimbursement" && ref_id > 0 {
                let updated = tx.execute(
                    "UPDATE employee_reimbursements SET status = 'PAID', paid_date = ?, updated_at = datetime('now') \
                     WHERE id = ? AND org_id = ? AND employee_id = ? AND amount_minor = ? \
                     AND UPPER(COALESCE(currency, '')) = UPPER(?) AND status = 'APPROVED'",
                    [
                        libsql::Value::Text(paid_date.clone()),
                        libsql::Value::Integer(ref_id),
                        libsql::Value::Integer(org_id),
                        libsql::Value::Integer(emp_id),
                        libsql::Value::Integer(amt),
                        libsql::Value::Text(item.get("source_currency").and_then(|v| v.as_str()).unwrap_or(run_curr).to_string()),
                    ],
                )
                .await?;
                if updated != 1 {
                    return Err(AppError::Conflict(
                        "A reimbursement changed after payroll calculation. Cancel this pay run and create a new one before recording payment.".to_string(),
                    ));
                }
                tx.execute(
                    "INSERT INTO employee_ledger ( \
                        org_id, employee_id, entry_date, entry_type, amount_minor, \
                        direction, reference_type, reference_id, notes, currency \
                     ) VALUES (?, ?, ?, 'REIMBURSEMENT_PAID', ?, 'DEBIT', 'reimbursement', ?, ?, ?)",
                    [
                        libsql::Value::Integer(org_id),
                        libsql::Value::Integer(emp_id),
                        libsql::Value::Text(paid_date.clone()),
                        libsql::Value::Integer(amt),
                        libsql::Value::Integer(ref_id),
                        libsql::Value::Text(format!("Paid in payroll {}", run_num)),
                        libsql::Value::Text(run_curr.to_string()),
                    ],
                )
                .await?;
            }
        }

        if net_pay > 0 {
            tx.execute(
                "INSERT INTO employee_ledger ( \
                    org_id, employee_id, entry_date, entry_type, amount_minor, \
                    direction, reference_type, reference_id, notes, currency \
                 ) VALUES (?, ?, ?, 'PAYROLL_NET_PAY', ?, 'PAYOUT', 'payroll', ?, ?, ?)",
                [
                    libsql::Value::Integer(org_id),
                    libsql::Value::Integer(emp_id),
                    libsql::Value::Text(paid_date.clone()),
                    libsql::Value::Integer(net_pay),
                    libsql::Value::Integer(ps_id),
                    libsql::Value::Text(format!("Net salary payout for {}", title)),
                    libsql::Value::Text(run_curr.to_string()),
                ],
            )
            .await?;
        }
    }

    crate::db::emit_event(
        &tx,
        org_id,
        "payroll.run_paid",
        "payroll_runs",
        run_id,
        Some(&json!({
            "paid_date": paid_date,
            "payment_reference": payment_ref
        })),
        None,
    )
    .await?;
    tx.commit().await?;

    get_payroll_run(db, org_id, run_id).await
}

/// Reverse only a mistaken record, never a transfer made outside Rook.
pub async fn reverse_payroll_payment(
    db: &Connection,
    org_id: i64,
    run_id: i64,
    payload: &Value,
    user_id: i64,
) -> Result<Value, AppError> {
    if payload.get("no_payment_sent").and_then(Value::as_bool) != Some(true) {
        return Err(AppError::BadRequest(
            "Confirm that no payment was sent outside Rook.".into(),
        ));
    }
    let reason = payload
        .get("reason")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if reason.is_empty() || reason.len() > 500 {
        return Err(AppError::BadRequest(
            "Provide a reason of up to 500 characters.".into(),
        ));
    }
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut run_rows = tx
        .query(
            "SELECT status, currency, paid_date, archived_at FROM payroll_runs WHERE id = ? AND org_id = ?",
            [run_id, org_id],
        )
        .await?;
    let (status, currency, paid_date, archived_at): (String, String, String, Option<String>) =
        match run_rows.next().await? {
            Some(row) => (
                row.get(0)?,
                row.get(1)?,
                row.get::<Option<String>>(2)?.unwrap_or_default(),
                row.get(3)?,
            ),
            None => return Err(AppError::NotFound),
        };
    drop(run_rows);
    if archived_at.is_some() {
        return Err(AppError::Conflict(
            "Restore this pay run before reversing its payment.".into(),
        ));
    }
    if status != "PAID" {
        return Err(AppError::Conflict(
            "Only a paid payroll record can be reversed.".into(),
        ));
    }
    let mut rows = tx
        .query(
            "SELECT * FROM payslips WHERE org_id = ? AND payroll_run_id = ?",
            [org_id, run_id],
        )
        .await?;
    let mut slips = Vec::new();
    while let Some(row) = rows.next().await? {
        slips.push(row_to_json(&row)?);
    }
    drop(rows);
    for slip in slips {
        let employee_id = slip.get("employee_id").and_then(Value::as_i64).unwrap_or(0);
        let slip_id = slip.get("id").and_then(Value::as_i64).unwrap_or(0);
        let items: Vec<Value> = match slip.get("line_items_json") {
            Some(Value::Array(items)) => items.clone(),
            Some(Value::String(items)) => serde_json::from_str(items).map_err(|_| {
                AppError::Conflict(
                    "Payslip details are invalid; this run cannot be safely reversed.".into(),
                )
            })?,
            _ => {
                return Err(AppError::Conflict(
                    "Payslip details are missing; this run cannot be safely reversed.".into(),
                ));
            }
        };
        for item in items {
            let kind = item
                .get("reference_type")
                .and_then(Value::as_str)
                .unwrap_or("");
            let id = item
                .get("reference_id")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let amount = item
                .get("amount_minor")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            if id <= 0 || amount <= 0 || !matches!(kind, "advance" | "loan" | "reimbursement") {
                continue;
            }
            if kind == "advance" || kind == "loan" {
                let query = if kind == "advance" {
                    "SELECT currency FROM employee_advances WHERE id = ? AND org_id = ?"
                } else {
                    "SELECT currency FROM employee_loans WHERE id = ? AND org_id = ?"
                };
                let mut currency_rows = tx.query(query, [id, org_id]).await?;
                if let Some(row) = currency_rows.next().await? {
                    let current: String = row.get(0)?;
                    if !current.is_empty()
                        && crate::db::documents::normalize_currency(Some(&current))
                            != crate::db::documents::normalize_currency(Some(&currency))
                    {
                        return Err(AppError::Conflict(
                            "A payroll-related currency changed after payment was recorded.".into(),
                        ));
                    }
                }
                drop(currency_rows);
            }
            let changed = match kind {
                "advance" => {
                    let expected = item.get("source_balance_minor").and_then(Value::as_i64).ok_or_else(|| AppError::Conflict("This older pay run lacks the balance snapshot needed for a safe reversal.".into()))?;
                    tx.execute("UPDATE employee_advances SET repaid_amount_minor = repaid_amount_minor - ?, status = CASE WHEN repaid_amount_minor - ? = 0 THEN 'DISBURSED' ELSE 'PARTIALLY_REPAID' END, updated_at = datetime('now') WHERE id = ? AND org_id = ? AND employee_id = ? AND repaid_amount_minor >= ? AND amount_minor - repaid_amount_minor = ? AND status IN ('REPAID', 'PARTIALLY_REPAID')", [amount, amount, id, org_id, employee_id, amount, expected - amount]).await?
                }
                "loan" => {
                    let expected = item.get("source_balance_minor").and_then(Value::as_i64).ok_or_else(|| AppError::Conflict("This older pay run lacks the balance snapshot needed for a safe reversal.".into()))?;
                    tx.execute("UPDATE employee_loans SET total_repaid_minor = total_repaid_minor - ?, balance_minor = balance_minor + ?, status = 'ACTIVE', updated_at = datetime('now') WHERE id = ? AND org_id = ? AND employee_id = ? AND total_repaid_minor >= ? AND balance_minor = ? AND status IN ('ACTIVE', 'PAID_OFF')", [amount, amount, id, org_id, employee_id, amount, expected - amount]).await?
                }
                _ => {
                    tx.execute("UPDATE employee_reimbursements SET status = 'APPROVED', paid_date = NULL, updated_at = datetime('now') WHERE id = ? AND org_id = ? AND employee_id = ? AND amount_minor = ? AND status = 'PAID' AND paid_date = ? AND UPPER(COALESCE(currency, '')) = UPPER(?)", libsql::params![id, org_id, employee_id, amount, paid_date.clone(), item.get("source_currency").and_then(Value::as_str).unwrap_or(&currency)]).await?
                }
            };
            if changed != 1 {
                return Err(AppError::Conflict("A payroll-related record changed after payment was recorded. Review it before reversing this run.".into()));
            }
            let direction = if kind == "reimbursement" {
                "CREDIT"
            } else {
                "DEBIT"
            };
            tx.execute("INSERT INTO employee_ledger (org_id, employee_id, entry_date, entry_type, amount_minor, direction, reference_type, reference_id, notes, currency) VALUES (?, ?, date('now'), 'PAYROLL_REVERSAL', ?, ?, 'payroll', ?, ?, ?)", libsql::params![org_id, employee_id, amount, direction, slip_id, format!("Reversed {kind} #{id}: {reason}"), currency.clone()]).await?;
        }
        let net = slip
            .get("net_pay_minor")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        if net > 0 {
            tx.execute("INSERT INTO employee_ledger (org_id, employee_id, entry_date, entry_type, amount_minor, direction, reference_type, reference_id, notes, currency) VALUES (?, ?, date('now'), 'PAYROLL_PAYMENT_REVERSED', ?, 'PAYOUT_REVERSAL', 'payroll', ?, ?, ?)", libsql::params![org_id, employee_id, net, slip_id, reason, currency.clone()]).await?;
        }
    }
    tx.execute("UPDATE payroll_runs SET status = 'REVERSED', updated_at = datetime('now') WHERE id = ? AND org_id = ? AND status = 'PAID'", [run_id, org_id]).await?;
    tx.execute("UPDATE payslips SET status = 'REVERSED', updated_at = datetime('now') WHERE payroll_run_id = ? AND org_id = ?", [run_id, org_id]).await?;
    crate::db::emit_event(
        &tx,
        org_id,
        "payroll.payment_reversed",
        "payroll_runs",
        run_id,
        Some(&json!({"reason": reason, "no_payment_sent": true, "user_id": user_id})),
        None,
    )
    .await?;
    tx.commit().await?;
    get_payroll_run(db, org_id, run_id).await
}

pub async fn cancel_payroll_run(
    db: &Connection,
    org_id: i64,
    run_id: i64,
    _user_id: Option<i64>,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let run = crate::db::verify_child(&tx, org_id, "payroll_runs", run_id).await?;
    if run.get("archived_at").is_some_and(|value| !value.is_null()) {
        return Err(AppError::Conflict(
            "Restore this pay run before cancelling it.".into(),
        ));
    }
    let status = run.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if matches!(status, "PAID" | "REVERSED") {
        return Err(AppError::BadRequest(
            "Cannot cancel an already paid payroll run".to_string(),
        ));
    }

    let run_num = run.get("run_number").and_then(|v| v.as_str()).unwrap_or("");

    let mut uow = UnitOfWork::new(&tx, org_id);
    uow.add(
        "UPDATE payroll_runs SET status = 'CANCELLED', updated_at = datetime('now') WHERE id = ? AND org_id = ?",
        vec![libsql::Value::Integer(run_id), libsql::Value::Integer(org_id)],
    );
    uow.add(
        "UPDATE payslips SET status = 'CANCELLED', updated_at = datetime('now') WHERE payroll_run_id = ? AND org_id = ?",
        vec![libsql::Value::Integer(run_id), libsql::Value::Integer(org_id)],
    );
    uow.event(
        "payroll.run_cancelled",
        "payroll_runs",
        run_id,
        json!({ "run_number": run_num }),
    );
    uow.commit_in_transaction().await?;
    tx.commit().await?;

    get_payroll_run(db, org_id, run_id).await
}

pub async fn delete_payroll_run(
    db: &Connection,
    org_id: i64,
    run_id: i64,
    _user_id: Option<i64>,
) -> Result<(), AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let run = crate::db::verify_child(&tx, org_id, "payroll_runs", run_id).await?;
    if run.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::BadRequest(
            "Archive this pay run before deleting it.".into(),
        ));
    }
    let status = run.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if matches!(status, "APPROVED" | "PAID" | "REVERSED") {
        return Err(AppError::BadRequest(
            "Cannot delete an approved or paid payroll run; cancel it first if not paid"
                .to_string(),
        ));
    }

    let run_num = run.get("run_number").and_then(|v| v.as_str()).unwrap_or("");

    tx.execute(
        "DELETE FROM payslips WHERE payroll_run_id = ? AND org_id = ?",
        vec![
            libsql::Value::Integer(run_id),
            libsql::Value::Integer(org_id),
        ],
    )
    .await?;
    tx.execute(
        "DELETE FROM payroll_runs WHERE id = ? AND org_id = ?",
        vec![
            libsql::Value::Integer(run_id),
            libsql::Value::Integer(org_id),
        ],
    )
    .await?;
    crate::db::emit_event(
        &tx,
        org_id,
        "payroll.run_deleted",
        "payroll_runs",
        run_id,
        Some(&json!({ "run_number": run_num })),
        _user_id,
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn set_payroll_run_archived(
    db: &Connection,
    org_id: i64,
    run_id: i64,
    user_id: i64,
    archived: bool,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let run = crate::db::verify_child(&tx, org_id, "payroll_runs", run_id).await?;
    let current = run.get("archived_at").is_some_and(|value| !value.is_null());
    if current == archived {
        return Err(AppError::Conflict(
            "This pay run is already in the requested state.".into(),
        ));
    }
    if archived && run.get("status").and_then(Value::as_str) == Some("APPROVED") {
        return Err(AppError::Conflict(
            "Cancel or record payment for this approved run before archiving it.".into(),
        ));
    }
    tx.execute(if archived { "UPDATE payroll_runs SET archived_at = datetime('now'), updated_at = datetime('now') WHERE org_id = ? AND id = ?" } else { "UPDATE payroll_runs SET archived_at = NULL, updated_at = datetime('now') WHERE org_id = ? AND id = ?" }, [org_id, run_id]).await?;
    crate::db::emit_event(
        &tx,
        org_id,
        if archived {
            "payroll.run_archived"
        } else {
            "payroll.run_restored"
        },
        "payroll_runs",
        run_id,
        None,
        Some(user_id),
    )
    .await?;
    tx.commit().await?;
    get_payroll_run(db, org_id, run_id).await
}

// =========================================================================
// Payslips
// =========================================================================

pub fn shape_payslip(row: Value) -> Value {
    let mut map = match row {
        Value::Object(m) => m,
        _ => return row,
    };
    let parsed: Value = match map.get("line_items_json") {
        Some(Value::Array(arr)) => Value::Array(arr.clone()),
        Some(Value::String(s)) => serde_json::from_str(s).unwrap_or(json!([])),
        _ => json!([]),
    };
    map.insert("line_items".to_string(), parsed);
    Value::Object(map)
}

pub async fn list_payslips(
    db: &Connection,
    org_id: i64,
    run_id: Option<i64>,
    employee_id: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = String::from(
        "SELECT ps.*, e.name AS employee_name, e.employee_code, pr.title AS payroll_title \
         FROM payslips ps \
         JOIN employees e ON e.id = ps.employee_id \
         JOIN payroll_runs pr ON pr.id = ps.payroll_run_id \
         WHERE ps.org_id = ?",
    );
    let mut params = vec![libsql::Value::Integer(org_id)];

    if let Some(rid) = run_id {
        sql.push_str(" AND ps.payroll_run_id = ?");
        params.push(libsql::Value::Integer(rid));
    }
    if let Some(emp_id) = employee_id {
        sql.push_str(" AND ps.employee_id = ?");
        params.push(libsql::Value::Integer(emp_id));
    }
    sql.push_str(" ORDER BY ps.period_end DESC, ps.id DESC");

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(params).await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(shape_payslip(row_to_json(&r)?));
    }
    Ok(out)
}

pub async fn get_payslip(db: &Connection, org_id: i64, payslip_id: i64) -> Result<Value, AppError> {
    let stmt = db
        .prepare(
            "SELECT ps.*, e.name AS employee_name, e.employee_code, e.role AS employee_role, \
             e.department, pr.title AS payroll_title, pr.run_number \
             FROM payslips ps \
             JOIN employees e ON e.id = ps.employee_id \
             JOIN payroll_runs pr ON pr.id = ps.payroll_run_id \
             WHERE ps.id = ? AND ps.org_id = ?",
        )
        .await?;
    let mut rows = stmt.query([payslip_id, org_id]).await?;
    if let Some(r) = rows.next().await? {
        Ok(shape_payslip(row_to_json(&r)?))
    } else {
        Err(AppError::ResourceNotFound)
    }
}

pub async fn update_payslip(
    db: &Connection,
    org_id: i64,
    payslip_id: i64,
    payload: &Value,
    _user_id: Option<i64>,
) -> Result<Value, AppError> {
    let ps = crate::db::verify_child(db, org_id, "payslips", payslip_id).await?;
    let status = ps.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if matches!(status, "APPROVED" | "PAID" | "REVERSED") {
        return Err(AppError::BadRequest(
            "Cannot edit a payslip in an approved or paid payroll run".to_string(),
        ));
    }

    let notes = payload.get("notes").and_then(|v| v.as_str()).unwrap_or("");
    let ps_num = ps
        .get("payslip_number")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let mut uow = UnitOfWork::new(db, org_id);
    uow.add(
        "UPDATE payslips SET notes = ?, updated_at = datetime('now') WHERE id = ? AND org_id = ?",
        vec![
            libsql::Value::Text(notes.to_string()),
            libsql::Value::Integer(payslip_id),
            libsql::Value::Integer(org_id),
        ],
    );
    uow.event(
        "payslip.updated",
        "payslips",
        payslip_id,
        json!({ "payslip_number": ps_num }),
    );
    uow.commit().await?;

    get_payslip(db, org_id, payslip_id).await
}
