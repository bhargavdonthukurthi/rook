use crate::db::pii::{PII_BANK_META_KEYS, PII_FIELDS, PiiVault};
use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use chrono::Utc;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct EmployeePayload {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub first_name: String,
    #[serde(default)]
    pub last_name: String,
    #[serde(default)]
    pub middle_name: String,
    #[serde(default)]
    pub preferred_name: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub personal_email: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub alternate_phone: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub department: String,
    #[serde(default)]
    pub salary: Option<f64>,
    #[serde(default)]
    pub joining_date: String,
    #[serde(default)]
    pub probation_end_date: Option<String>,
    #[serde(default)]
    pub notice_start_date: Option<String>,
    #[serde(default)]
    pub leaving_date: Option<String>,
    #[serde(default = "default_employee_status")]
    pub status: String,
    #[serde(default)]
    pub date_of_birth: Option<String>,
    #[serde(default)]
    pub nationality: String,
    #[serde(default)]
    pub national_id: String,
    #[serde(default)]
    pub passport_number: String,
    #[serde(default)]
    pub passport_expiry: Option<String>,
    #[serde(default)]
    pub meta_json: Value,
    #[serde(default = "default_worker_type")]
    pub worker_type: String,
    #[serde(default)]
    pub employee_code: String,
    #[serde(default = "default_employment_type")]
    pub employment_type: String,
    #[serde(default)]
    pub manager_id: Option<i64>,
    #[serde(default)]
    pub work_location: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub contractor_type: String,
    #[serde(default)]
    pub termination_reason: String,
}

fn default_employee_status() -> String {
    "Active".to_string()
}
fn default_worker_type() -> String {
    "employee".to_string()
}
fn default_employment_type() -> String {
    "FULL_TIME".to_string()
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct EmployeeTerminatePayload {
    pub leaving_date: String,
    #[serde(default)]
    pub termination_reason: String,
    #[serde(default)]
    pub reassign_reports_to_manager_id: Option<i64>,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct EmployeeDocumentPayload {
    pub document_type: String,
    pub title: String,
    #[serde(default)]
    pub document_number: String,
    #[serde(default)]
    pub issue_date: Option<String>,
    #[serde(default)]
    pub expiry_date: Option<String>,
    #[serde(default = "default_doc_status")]
    pub status: String,
    #[serde(default)]
    pub file_url: String,
    #[serde(default)]
    pub attachment_id: Option<i64>,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub meta_json: Value,
}

fn default_doc_status() -> String {
    "VERIFIED".to_string()
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct CompensationComponentPayload {
    pub component_type: String,
    pub name: String,
    #[serde(default)]
    pub amount: Option<f64>,
    #[serde(default)]
    pub amount_minor: Option<i64>,
    #[serde(default)]
    pub percentage: Option<f64>,
    #[serde(default = "default_comp_freq")]
    pub frequency: String,
    #[serde(default = "default_true")]
    pub is_taxable: bool,
    #[serde(default)]
    pub meta_json: Value,
}

fn default_comp_freq() -> String {
    "RECURRING".to_string()
}
fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct CompensationPayload {
    #[serde(default = "default_pay_type")]
    pub pay_type: String,
    #[serde(default)]
    pub rate: Option<f64>,
    #[serde(default)]
    pub rate_minor: Option<i64>,
    #[serde(default = "default_currency")]
    pub currency: String,
    #[serde(default)]
    pub overtime_rate: Option<f64>,
    #[serde(default)]
    pub overtime_rate_minor: Option<i64>,
    #[serde(default = "default_ot_mult")]
    pub overtime_multiplier: f64,
    pub effective_from: String,
    #[serde(default)]
    pub effective_to: Option<String>,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub components: Vec<CompensationComponentPayload>,
    #[serde(default = "default_std_hours_day")]
    pub standard_hours_per_day: f64,
    #[serde(default = "default_std_hours_week")]
    pub standard_hours_per_week: f64,
    #[serde(default)]
    pub pay_group_id: Option<i64>,
    #[serde(default = "default_comp_status")]
    pub status: String,
    #[serde(default)]
    pub meta_json: Value,
    #[serde(default)]
    pub working_hours_basis: Option<String>,
    #[serde(default)]
    pub overtime_rates_basis: Option<String>,
    #[serde(default)]
    pub policy_reason: Option<String>,
    #[serde(default)]
    pub org_policy_version_id: Option<i64>,
    #[serde(default)]
    pub half_day_hours_threshold: Option<f64>,
    #[serde(default)]
    pub overtime_calculation_mode: Option<String>,
    #[serde(default)]
    pub weekend_overtime_multiplier: Option<f64>,
    #[serde(default)]
    pub close_previous_open: bool,
    #[serde(default)]
    pub expected_updated_at: Option<String>,
    #[serde(default)]
    pub schedule_id: Option<i64>,
}

fn default_pay_type() -> String {
    "monthly_salary".to_string()
}

pub const SUPPORTED_NEW_PAY_TYPES: &[&str] = &[
    "monthly_salary",
    "monthly_with_lop",
    "annual_salary",
    "hourly",
    "daily",
    "monthly_hourly_prorated",
    "shift",
    "piece_rate",
    "project_fixed",
    "commission",
    "hybrid",
];

pub const SUPPORTED_TIMESHEET_COST_PAY_TYPES: &[&str] = &[
    "hourly",
    "daily",
    "monthly_salary",
    "monthly_with_lop",
    "annual_salary",
];

pub fn is_supported_new_pay_type(pay_type: &str) -> bool {
    let norm = pay_type.trim().to_lowercase();
    SUPPORTED_NEW_PAY_TYPES.contains(&norm.as_str())
}

pub fn is_supported_timesheet_cost_pay_type(pay_type: &str) -> bool {
    let norm = pay_type.trim().to_lowercase();
    SUPPORTED_TIMESHEET_COST_PAY_TYPES.contains(&norm.as_str())
}

pub fn unsupported_pay_type_message(pay_type: &str) -> String {
    let shown = pay_type.trim();
    match shown.to_lowercase().as_str() {
        "monthly_timesheet_hours" | "monthly_hourly_prorated" => format!(
            "Pay type '{shown}' is not supported because hourly proration of monthly salary is not implemented. Choose a supported pay type instead."
        ),
        "shift" => "Pay type 'shift' is not supported because per-shift and night-shift calculations are not implemented. Choose a supported pay type instead.".to_string(),
        "piece_rate" => "Pay type 'piece_rate' is not supported because piece-rate payroll calculations are not implemented. Choose a supported pay type instead.".to_string(),
        "project_fixed" => "Pay type 'project_fixed' is not supported because one-time end-date project fee calculations are not implemented. Choose a supported pay type instead.".to_string(),
        "commission" => "Pay type 'commission' is not supported because commission earning events and reversals are not implemented. Choose a supported pay type instead.".to_string(),
        "hybrid" => "Pay type 'hybrid' is not supported because hybrid base-plus-commission calculations are not implemented. Choose a supported pay type instead.".to_string(),
        _ => format!(
            "Pay type '{shown}' is not supported. Choose a supported pay type instead."
        ),
    }
}

fn meta_daily_method_norm(meta: &Value) -> Option<String> {
    meta.get("daily_method").filter(|v| !v.is_null()).map(|v| {
        v.as_str()
            .map(|s| s.trim().to_uppercase())
            .unwrap_or_else(|| v.to_string())
    })
}

fn meta_opt_number(val: Option<&Value>) -> Result<Option<f64>, ()> {
    match val {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => n.as_f64().filter(|x| x.is_finite()).map(Some).ok_or(()),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                trimmed
                    .parse::<f64>()
                    .ok()
                    .filter(|x| x.is_finite())
                    .map(Some)
                    .ok_or(())
            }
        }
        Some(_) => Err(()),
    }
}

pub fn unsupported_daily_option_reason(meta: &Value, std_hours_day: f64) -> Option<String> {
    let obj = meta.as_object()?;
    if let Some(method) = meta_daily_method_norm(meta)
        && !method.is_empty()
        && method != "THRESHOLD"
    {
        return Some(format!(
            "Daily qualification method '{method}' is not supported in payroll yet. Use 'THRESHOLD' instead."
        ));
    }
    let effective_std_day = if std_hours_day.is_finite() && std_hours_day > 0.0 {
        std_hours_day
    } else {
        8.0
    };
    let effective_half_day = (effective_std_day / 2.0).max(0.5);
    match meta_opt_number(obj.get("daily_full_threshold")) {
        Ok(None) => {}
        Ok(Some(v)) if v > 0.0 && (v - effective_std_day).abs() <= 1e-6 => {}
        _ => {
            return Some(
                "Custom daily full-day threshold is not supported in payroll yet. Leave it unset or match it to standard hours per day."
                    .to_string(),
            );
        }
    }
    match meta_opt_number(obj.get("daily_half_threshold")) {
        Ok(None) => {}
        Ok(Some(v)) if v > 0.0 && (v - effective_half_day).abs() <= 1e-6 => {}
        _ => {
            return Some(
                "Custom daily half-day threshold is not supported in payroll yet. Leave it unset or set it to half of standard hours per day."
                    .to_string(),
            );
        }
    }
    None
}

fn daily_options_equal(a_meta: &Value, a_std_day: f64, b_meta: &Value, b_std_day: f64) -> bool {
    meta_daily_method_norm(a_meta) == meta_daily_method_norm(b_meta)
        && a_meta.get("daily_full_threshold").filter(|v| !v.is_null())
            == b_meta.get("daily_full_threshold").filter(|v| !v.is_null())
        && a_meta.get("daily_half_threshold").filter(|v| !v.is_null())
            == b_meta.get("daily_half_threshold").filter(|v| !v.is_null())
        && (a_std_day - b_std_day).abs() <= 1e-6
}

pub fn compensation_payroll_block_reason(
    pay_type: &str,
    meta: &Value,
    std_hours_day: f64,
) -> Option<String> {
    let norm = pay_type.trim().to_lowercase();
    if !is_supported_new_pay_type(&norm) {
        return Some(unsupported_pay_type_message(pay_type));
    }
    if norm == "daily" {
        return unsupported_daily_option_reason(meta, std_hours_day);
    }
    None
}

pub fn compensation_timesheet_costing_block_reason(pay_type: &str) -> Option<String> {
    if is_supported_timesheet_cost_pay_type(pay_type) {
        return None;
    }
    Some(format!(
        "Pay type '{}' does not support automatic timesheet costing. Switch to a supported pay type, add an effective project or site rate override for this worker, use an assignment cost override, or enter a manual cost rate (owners and admins only).",
        pay_type.trim()
    ))
}
fn default_currency() -> String {
    "₹".to_string()
}
fn default_ot_mult() -> f64 {
    1.5
}
fn default_std_hours_day() -> f64 {
    8.0
}
fn default_std_hours_week() -> f64 {
    40.0
}
fn default_comp_status() -> String {
    "ACTIVE".to_string()
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct EmployeeLeavePayload {
    #[serde(default = "default_leave_type")]
    pub leave_type: String,
    pub start_date: String,
    pub end_date: String,
    #[serde(default = "default_one_f64")]
    pub days_count: f64,
    #[serde(default = "default_eight_f64")]
    pub hours_count: f64,
    #[serde(default = "default_approved")]
    pub status: String,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub meta_json: Value,
}

fn default_leave_type() -> String {
    "UNPAID".to_string()
}
fn default_one_f64() -> f64 {
    1.0
}
fn default_eight_f64() -> f64 {
    8.0
}
fn default_approved() -> String {
    "APPROVED".to_string()
}

// ----------------------------------------------------------------------------
// Validation & Helpers
// ----------------------------------------------------------------------------

pub async fn generate_employee_code(db: &Connection, org_id: i64) -> Result<String, AppError> {
    let mut rows = db
        .query(
            &format!(
                "SELECT MAX(CAST(SUBSTR(code, 5) AS INTEGER)) FROM ({EMPLOYEE_CODE_HISTORY}) \
                 WHERE SUBSTR(code, 1, 4) = 'EMP-' COLLATE NOCASE AND SUBSTR(code, 5) <> '' \
                 AND SUBSTR(code, 5) NOT GLOB '*[^0-9]*'"
            ),
            [org_id, org_id, org_id],
        )
        .await?;
    let max = match rows.next().await? {
        Some(row) => row.get::<Option<i64>>(0)?.unwrap_or(0).max(0),
        None => 0,
    };
    while rows.next().await?.is_some() {}
    let next = max
        .checked_add(1)
        .ok_or_else(|| AppError::Conflict("Employee code sequence is exhausted".to_string()))?;
    Ok(format!("EMP-{next:04}"))
}

const EMPLOYEE_CODE_HISTORY: &str = "SELECT employee_code AS code FROM employees WHERE org_id = ? \
     UNION ALL SELECT CASE WHEN json_valid(payload_json) \
         THEN json_extract(payload_json, '$.employee_code') END \
     FROM events WHERE org_id = ? AND entity_type = 'employees' \
         AND event_type IN ('employee.created', 'employee.code_changed') \
     UNION ALL SELECT CASE WHEN json_valid(payload_json) \
         THEN json_extract(payload_json, '$.previous_code') END \
     FROM events WHERE org_id = ? AND entity_type = 'employees' \
         AND event_type = 'employee.code_changed'";

async fn ensure_employee_code_available(
    db: &Connection,
    org_id: i64,
    code: &str,
) -> Result<(), AppError> {
    let mut rows = db
        .query(
            &format!(
                "SELECT 1 FROM ({EMPLOYEE_CODE_HISTORY}) WHERE code = ? COLLATE NOCASE LIMIT 1"
            ),
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(code.to_string()),
            ],
        )
        .await?;
    let exists = rows.next().await?.is_some();
    while rows.next().await?.is_some() {}
    if exists {
        return Err(AppError::Conflict(format!(
            "Employee code {} is already in use",
            code
        )));
    }
    Ok(())
}

pub async fn validate_manager_hierarchy(
    db: &Connection,
    org_id: i64,
    employee_id: Option<i64>,
    manager_id: Option<i64>,
) -> Result<(), AppError> {
    let mgr_id = match manager_id {
        Some(id) => id,
        None => return Ok(()),
    };

    if let Some(emp_id) = employee_id {
        if emp_id == mgr_id {
            return Err(AppError::BadRequest(
                "An employee cannot report to themselves.".to_string(),
            ));
        }
    }

    let mgr_stmt = db
        .prepare("SELECT id, name, status, manager_id FROM employees WHERE id = ? AND org_id = ?")
        .await?;
    let mut rows = mgr_stmt
        .query([LibsqlValue::Integer(mgr_id), LibsqlValue::Integer(org_id)])
        .await?;
    let mgr = match rows.next().await? {
        Some(r) => row_to_json(&r)?,
        None => {
            return Err(AppError::BadRequest(
                "Reporting manager does not exist in this organization.".to_string(),
            ));
        }
    };

    let status = mgr.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if status == "Terminated" || status == "Archived" {
        return Err(AppError::BadRequest(
            "Cannot assign a terminated or archived employee as manager.".to_string(),
        ));
    }

    if let Some(emp_id) = employee_id {
        let mut visited = std::collections::HashSet::new();
        visited.insert(emp_id);
        let mut curr_id = Some(mgr_id);
        let mut depth = 0;

        while let Some(cid) = curr_id {
            depth += 1;
            if depth > 50 {
                return Err(AppError::BadRequest(
                    "Reporting chain exceeds maximum allowed depth (50 levels) or contains an invalid loop.".to_string(),
                ));
            }
            if visited.contains(&cid) {
                return Err(AppError::BadRequest(
                    "Circular reporting hierarchy detected. An employee cannot report to someone in their own direct reporting chain.".to_string(),
                ));
            }
            visited.insert(cid);

            let p_stmt = db
                .prepare("SELECT id, name, status, manager_id FROM employees WHERE id = ? AND org_id = ?")
                .await?;
            let mut parent_rows = p_stmt
                .query([LibsqlValue::Integer(cid), LibsqlValue::Integer(org_id)])
                .await?;
            if let Some(p_row) = parent_rows.next().await? {
                let p_json = row_to_json(&p_row)?;
                curr_id = p_json.get("manager_id").and_then(|v| v.as_i64());
            } else {
                curr_id = None;
            }
        }
    }

    Ok(())
}

pub async fn can_hard_delete_employee(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
) -> Result<(bool, Vec<String>), AppError> {
    let mut reasons = Vec::new();
    let checks = [
        (
            "employee_leaves",
            "SELECT COUNT(*) as c FROM employee_leaves WHERE org_id = ? AND employee_id = ?",
            "leave record",
        ),
        (
            "employee_invites",
            "SELECT COUNT(*) as c FROM employee_invites WHERE org_id = ? AND employee_id = ?",
            "employee invitation",
        ),
        (
            "pay_rate_rules",
            "SELECT COUNT(*) as c FROM pay_rate_rules WHERE org_id = ? AND employee_id = ?",
            "pay rate rule",
        ),
        (
            "employee_documents",
            "SELECT COUNT(*) as c FROM employee_documents WHERE org_id = ? AND employee_id = ?",
            "employee document",
        ),
        (
            "attachments",
            "SELECT COUNT(*) as c FROM attachments WHERE org_id = ? AND owner_type = 'employee' AND owner_id = ?",
            "employee attachment",
        ),
        (
            "employee_assignments",
            "SELECT COUNT(*) as c FROM employee_assignments WHERE org_id = ? AND employee_id = ?",
            "assignment",
        ),
        (
            "employee_compensation",
            "SELECT COUNT(*) as c FROM employee_compensation WHERE org_id = ? AND employee_id = ?",
            "compensation record",
        ),
        (
            "timesheets",
            "SELECT COUNT(*) as c FROM timesheets WHERE org_id = ? AND employee_id = ?",
            "timesheet entry",
        ),
        (
            "employee_advances",
            "SELECT COUNT(*) as c FROM employee_advances WHERE org_id = ? AND employee_id = ?",
            "advance record",
        ),
        (
            "employee_loans",
            "SELECT COUNT(*) as c FROM employee_loans WHERE org_id = ? AND employee_id = ?",
            "loan record",
        ),
        (
            "employee_reimbursements",
            "SELECT COUNT(*) as c FROM employee_reimbursements WHERE org_id = ? AND employee_id = ?",
            "reimbursement claim",
        ),
        (
            "employee_ledger",
            "SELECT COUNT(*) as c FROM employee_ledger WHERE org_id = ? AND employee_id = ?",
            "financial ledger entry",
        ),
        (
            "payslips",
            "SELECT COUNT(*) as c FROM payslips WHERE org_id = ? AND employee_id = ?",
            "payslip",
        ),
        (
            "letters",
            "SELECT COUNT(*) as c FROM letters WHERE org_id = ? AND employee_id = ?",
            "formal letter",
        ),
        (
            "direct_reports",
            "SELECT COUNT(*) as c FROM employees WHERE org_id = ? AND manager_id = ?",
            "direct report",
        ),
    ];

    for (_, sql, label) in checks {
        let mut rows = db.query(sql, [org_id, employee_id]).await?;
        if let Some(row) = rows.next().await? {
            let count: i64 = row.get(0)?;
            if count > 0 {
                let plural = if count > 1 { "s" } else { "" };
                reasons.push(format!("{} {}{}", count, label, plural));
            }
        }
    }

    Ok((reasons.is_empty(), reasons))
}

pub fn derive_document_expiry_status(
    expiry_date: Option<&str>,
    warning_days: i64,
) -> (String, bool, bool, Option<i64>) {
    let exp_str = match expiry_date {
        Some(s) if !s.trim().is_empty() => s.trim(),
        _ => return ("VALID".to_string(), false, false, None),
    };

    let date_part: String = exp_str.chars().take(10).collect();
    if let Ok(exp) = chrono::NaiveDate::parse_from_str(&date_part, "%Y-%m-%d") {
        let today = Utc::now().date_naive();
        let diff = (exp - today).num_days();
        if diff < 0 {
            ("EXPIRED".to_string(), false, true, Some(diff))
        } else if diff <= warning_days {
            ("EXPIRING_SOON".to_string(), true, false, Some(diff))
        } else {
            ("VALID".to_string(), false, false, Some(diff))
        }
    } else {
        ("VALID".to_string(), false, false, None)
    }
}

// ----------------------------------------------------------------------------
// Employee CRUD
// ----------------------------------------------------------------------------

pub async fn list_employees(
    db: &Connection,
    org_id: i64,
    status: Option<&str>,
    q: Option<&str>,
    can_view_compensation: bool,
) -> Result<Vec<Value>, AppError> {
    let mut where_clause = "WHERE e.org_id = ?".to_string();
    let mut params = vec![LibsqlValue::Integer(org_id)];

    if let Some(s) = status {
        if s != "All" && !s.is_empty() {
            where_clause.push_str(" AND e.status = ?");
            params.push(LibsqlValue::Text(s.to_string()));
        }
    }
    // Ordinary non-PII, non-compensation visible fields only. Excludes pii_enc, bank details,
    // national_id, passport_number, salary, and compensation. Literal matching via ESCAPE '\'.
    if let Some(term) = q.map(str::trim).filter(|s| !s.is_empty()) {
        let escaped = term
            .to_lowercase()
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let pat = format!("%{escaped}%");
        where_clause.push_str(
            " AND (LOWER(COALESCE(e.name, '')) LIKE ? ESCAPE '\\' \
              OR LOWER(COALESCE(e.role, '')) LIKE ? ESCAPE '\\' \
              OR LOWER(COALESCE(e.department, '')) LIKE ? ESCAPE '\\' \
              OR LOWER(COALESCE(e.email, '')) LIKE ? ESCAPE '\\' \
              OR LOWER(COALESCE(e.employee_code, '')) LIKE ? ESCAPE '\\')",
        );
        for _ in 0..5 {
            params.push(LibsqlValue::Text(pat.clone()));
        }
    }

    let sql = format!(
        r#"
        SELECT e.*,
               mgr.name AS manager_name,
               mgr.role AS manager_role,
               (SELECT COUNT(*) FROM employee_documents ed WHERE ed.org_id = e.org_id AND ed.employee_id = e.id AND ed.archived_at IS NULL) AS documents_count,
               (SELECT COUNT(*) FROM employee_documents ed WHERE ed.org_id = e.org_id AND ed.employee_id = e.id AND ed.archived_at IS NULL AND ed.expiry_date IS NOT NULL AND ed.expiry_date <= date('now', '+30 day')) AS expiring_docs_count,
               (SELECT COUNT(*) FROM employees r WHERE r.org_id = e.org_id AND r.manager_id = e.id) AS direct_reports_count
        FROM employees e
        LEFT JOIN employees mgr ON mgr.id = e.manager_id AND mgr.org_id = e.org_id
        {}
        ORDER BY e.created_at DESC, e.id DESC
        "#,
        where_clause
    );

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(params).await?;
    let mut raw_rows = Vec::new();
    while let Some(r) = rows.next().await? {
        raw_rows.push(row_to_json(&r)?);
    }

    let vault = PiiVault::default();
    let mut shaped_rows = Vec::new();

    // Batch-load active compensations and components once for the org to avoid N+1 queries.
    let mut active_comp_by_emp: std::collections::HashMap<i64, Value> =
        std::collections::HashMap::new();
    let mut components_by_comp: std::collections::HashMap<i64, Vec<Value>> =
        std::collections::HashMap::new();
    if can_view_compensation && !raw_rows.is_empty() {
        let today = crate::db::customer_accounts::org_today(db, org_id).await?;
        let comp_sql = r#"
            SELECT * FROM employee_compensation
            WHERE org_id = ? AND archived_at IS NULL
              AND (status IS NULL OR UPPER(status) != 'CANCELLED')
              AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?)
            ORDER BY effective_from DESC, id DESC
        "#;
        let comp_stmt = db.prepare(comp_sql).await?;
        let mut comp_rows = comp_stmt
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(today.clone()),
                LibsqlValue::Text(today),
            ])
            .await?;
        while let Some(cr) = comp_rows.next().await? {
            let cj = row_to_json(&cr)?;
            if let Some(eid) = cj.get("employee_id").and_then(|v| v.as_i64()) {
                active_comp_by_emp.entry(eid).or_insert(cj);
            }
        }

        if !active_comp_by_emp.is_empty() {
            let cc_stmt = db
                .prepare("SELECT * FROM compensation_components WHERE org_id = ? ORDER BY id ASC")
                .await?;
            let mut cc_rows = cc_stmt.query([LibsqlValue::Integer(org_id)]).await?;
            while let Some(ccr) = cc_rows.next().await? {
                let cc_json = shape_component_row(row_to_json(&ccr)?);
                if let Some(cid) = cc_json.get("compensation_id").and_then(|v| v.as_i64()) {
                    components_by_comp.entry(cid).or_default().push(cc_json);
                }
            }
        }
    }

    for r in raw_rows {
        let emp_id = r.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let mut shaped = vault.shape_employee(r, false);

        if can_view_compensation {
            let active_comp = if let Some(raw_comp) = active_comp_by_emp.get(&emp_id) {
                let cid = raw_comp.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                let comps = components_by_comp.remove(&cid).unwrap_or_default();
                Some(shape_compensation_row(db, org_id, raw_comp, Some(comps)).await?)
            } else {
                None
            };
            if let Some(comp) = active_comp {
                shaped["active_compensation"] = comp.clone();
                let is_masked = shaped
                    .get("pii_masked")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                if !is_masked {
                    shaped["salary"] = comp["rate"].clone();
                }
                let pay_type = comp.get("pay_type").and_then(|v| v.as_str()).unwrap_or("");
                let emp_type = shaped
                    .get("employment_type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if pay_type == "hourly" && (emp_type == "FULL_TIME" || emp_type == "PART_TIME") {
                    shaped["employment_type"] = json!("HOURLY");
                }
            }
        } else {
            shaped["salary"] = Value::Null;
        }

        shaped_rows.push(shaped);
    }

    Ok(shaped_rows)
}

pub async fn get_employee(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    reveal: bool,
    can_view_compensation: bool,
) -> Result<Value, AppError> {
    let sql = r#"
        SELECT e.*,
               mgr.name AS manager_name,
               mgr.role AS manager_role,
               (SELECT COUNT(*) FROM employee_documents ed WHERE ed.org_id = e.org_id AND ed.employee_id = e.id AND ed.archived_at IS NULL) AS documents_count,
               (SELECT COUNT(*) FROM employee_documents ed WHERE ed.org_id = e.org_id AND ed.employee_id = e.id AND ed.archived_at IS NULL AND ed.expiry_date IS NOT NULL AND ed.expiry_date <= date('now', '+30 day')) AS expiring_docs_count,
               (SELECT COUNT(*) FROM employees r WHERE r.org_id = e.org_id AND r.manager_id = e.id) AS direct_reports_count
        FROM employees e
        LEFT JOIN employees mgr ON mgr.id = e.manager_id AND mgr.org_id = e.org_id
        WHERE e.id = ? AND e.org_id = ?
    "#;
    let stmt = db.prepare(sql).await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(employee_id),
            LibsqlValue::Integer(org_id),
        ])
        .await?;
    let r = match rows.next().await? {
        Some(row) => row_to_json(&row)?,
        None => return Err(AppError::NotFound),
    };

    let vault = PiiVault::default();
    let mut shaped = vault.shape_employee(r, reveal);

    if can_view_compensation {
        let active_comp = get_active_compensation(db, org_id, employee_id, None).await?;
        if let Some(comp) = active_comp {
            shaped["active_compensation"] = comp.clone();
            let is_masked = shaped
                .get("pii_masked")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if !is_masked {
                shaped["salary"] = comp["rate"].clone();
            }
            let pay_type = comp.get("pay_type").and_then(|v| v.as_str()).unwrap_or("");
            let emp_type = shaped
                .get("employment_type")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if pay_type == "hourly" && (emp_type == "FULL_TIME" || emp_type == "PART_TIME") {
                shaped["employment_type"] = json!("HOURLY");
            }
        }
    } else {
        shaped["salary"] = Value::Null;
    }

    Ok(shaped)
}

pub async fn get_employee_pii(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    let emp = get_employee(db, org_id, employee_id, true, true).await?;

    emit_event(
        db,
        org_id,
        "employee.pii_viewed",
        "employees",
        employee_id,
        Some(&json!({ "fields": PII_FIELDS })),
        user_id,
    )
    .await?;

    Ok(emp)
}

pub async fn save_employee(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    payload: EmployeePayload,
    employee_id: Option<i64>,
    can_view_compensation: bool,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let result = save_employee_in_transaction(
        &tx,
        org_id,
        user_id,
        payload,
        employee_id,
        can_view_compensation,
    )
    .await?;
    tx.commit().await?;
    Ok(result)
}

async fn save_employee_in_transaction(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    payload: EmployeePayload,
    employee_id: Option<i64>,
    can_view_compensation: bool,
) -> Result<Value, AppError> {
    validate_manager_hierarchy(db, org_id, employee_id, payload.manager_id).await?;

    let existing = if let Some(id) = employee_id {
        let stmt = db
            .prepare("SELECT * FROM employees WHERE org_id = ? AND id = ?")
            .await?;
        let mut rows = stmt
            .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(id)])
            .await?;
        match rows.next().await? {
            Some(r) => Some(row_to_json(&r)?),
            None => return Err(AppError::NotFound),
        }
    } else {
        None
    };

    let previous_code = existing
        .as_ref()
        .and_then(|row| row.get("employee_code"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let emp_code = if payload.employee_code.trim().is_empty() {
        if previous_code.is_empty() {
            generate_employee_code(db, org_id).await?
        } else {
            previous_code.to_string()
        }
    } else {
        payload.employee_code.trim().to_string()
    };
    if !emp_code.eq_ignore_ascii_case(previous_code) {
        ensure_employee_code_available(db, org_id, &emp_code).await?;
    }

    let mut first_name = payload.first_name.trim().to_string();
    let mut last_name = payload.last_name.trim().to_string();
    let mut name = payload.name.trim().to_string();

    if name.is_empty() {
        name = format!("{} {}", first_name, last_name).trim().to_string();
        if name.is_empty() {
            name = "Employee".to_string();
        }
    }
    if first_name.is_empty() {
        let parts: Vec<&str> = name.split_whitespace().collect();
        first_name = parts.first().copied().unwrap_or("Employee").to_string();
        last_name = if parts.len() > 1 {
            parts[1..].join(" ")
        } else {
            String::new()
        };
    }

    let mut clean_meta = crate::db::replace_meta_preserving(
        existing.as_ref().and_then(|e| e.get("meta_json")),
        if payload.meta_json.is_object() {
            Some(&payload.meta_json)
        } else {
            None
        },
        &[],
    );

    let vault = PiiVault::default();
    if !vault.is_enabled() && crate::db::pii::PiiVault::is_encryption_required_env() {
        return Err(AppError::ServiceUnavailable(
            "PII_ENCRYPTION_KEY is required in this environment".to_string(),
        ));
    }
    let mut current_pii = serde_json::Map::new();
    if let Some(ref ex) = existing {
        if let Some(token) = ex
            .get("pii_enc")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        {
            if vault.is_enabled() {
                current_pii = vault.open_strict(token)?;
            } else {
                return Err(AppError::ServiceUnavailable(
                    "Cannot update encrypted employee PII without PII_ENCRYPTION_KEY".to_string(),
                ));
            }
        } else {
            for &f in PII_FIELDS {
                current_pii.insert(f.to_string(), ex.get(f).cloned().unwrap_or(Value::Null));
            }
        }
        if let Some(Value::Object(ex_meta)) = ex.get("meta_json") {
            for &bank_key in PII_BANK_META_KEYS {
                if !current_pii.contains_key(bank_key)
                    && let Some(v) = ex_meta.get(bank_key)
                {
                    current_pii.insert(bank_key.to_string(), v.clone());
                }
            }
        }
    }

    let mut pii_values = json!({
        "salary": payload.salary,
        "national_id": payload.national_id.trim(),
        "passport_number": payload.passport_number.trim(),
        "date_of_birth": payload.date_of_birth,
    });
    if let (Value::Object(pii_map), Value::Object(meta_obj)) = (&mut pii_values, &mut clean_meta) {
        for &bank_key in PII_BANK_META_KEYS {
            if let Some(val) = meta_obj.get(bank_key).and_then(|v| v.as_str()) {
                let trimmed = val.trim();
                if vault.is_enabled() {
                    if existing.is_some() && (trimmed.contains('•') || trimmed.is_empty()) {
                        if let Some(cur) = current_pii.get(bank_key) {
                            pii_map.insert(bank_key.to_string(), cur.clone());
                        }
                    } else if !trimmed.is_empty() {
                        pii_map.insert(bank_key.to_string(), json!(trimmed));
                    }
                    // Strip raw bank secrets from persisted meta_json once encrypted into pii_enc.
                    meta_obj.remove(bank_key);
                }
            } else if vault.is_enabled() && existing.is_some() {
                if let Some(cur) = current_pii.get(bank_key) {
                    pii_map.insert(bank_key.to_string(), cur.clone());
                }
            }
        }
    }

    if vault.is_enabled() && existing.is_some() {
        if let Value::Object(ref mut map) = pii_values {
            for &field in PII_FIELDS {
                let sent = map.get(field).and_then(|v| v.as_str()).unwrap_or("");
                if sent.contains('•') || (sent.is_empty() && field != "salary") {
                    if let Some(cur) = current_pii.get(field) {
                        map.insert(field.to_string(), cur.clone());
                    }
                }
            }
        }
    }

    let (plain_salary, plain_nat, plain_pass, plain_dob, pii_enc) = if !vault.is_enabled() {
        (
            payload.salary,
            Some(payload.national_id.trim().to_string()),
            Some(payload.passport_number.trim().to_string()),
            payload.date_of_birth.clone(),
            None,
        )
    } else {
        let enc = vault.seal_strict(&pii_values)?;
        (
            None,
            Some(String::new()),
            Some(String::new()),
            None,
            Some(enc),
        )
    };

    let joining_date = if !payload.joining_date.trim().is_empty() {
        payload.joining_date.trim().to_string()
    } else if let Some(ref ex) = existing {
        ex.get("joining_date")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string()
    } else {
        crate::db::customer_accounts::org_today(db, org_id).await?
    };

    let meta_str = serde_json::to_string(&clean_meta).unwrap_or_else(|_| "{}".to_string());

    let target_id = if let Some(id) = employee_id {
        let upd_sql = r#"
            UPDATE employees SET
                name=?, first_name=?, last_name=?, middle_name=?, preferred_name=?,
                email=?, personal_email=?, phone=?, alternate_phone=?,
                role=?, department=?, salary=?, joining_date=?,
                probation_end_date=?, notice_start_date=?, leaving_date=?, status=?,
                date_of_birth=?, nationality=?, national_id=?, passport_number=?, passport_expiry=?,
                meta_json=?, pii_enc=?,
                worker_type=?, employee_code=?, employment_type=?, manager_id=?,
                work_location=?, address=?, contractor_type=?, termination_reason=?,
                updated_at=datetime('now')
            WHERE org_id = ? AND id = ?
        "#;
        db.execute(
            upd_sql,
            [
                LibsqlValue::Text(name),
                LibsqlValue::Text(first_name),
                LibsqlValue::Text(last_name),
                LibsqlValue::Text(payload.middle_name.trim().to_string()),
                LibsqlValue::Text(payload.preferred_name.trim().to_string()),
                LibsqlValue::Text(payload.email.trim().to_string()),
                LibsqlValue::Text(payload.personal_email.trim().to_string()),
                LibsqlValue::Text(payload.phone.trim().to_string()),
                LibsqlValue::Text(payload.alternate_phone.trim().to_string()),
                LibsqlValue::Text(payload.role.trim().to_string()),
                LibsqlValue::Text(payload.department.trim().to_string()),
                plain_salary
                    .map(LibsqlValue::Real)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(joining_date),
                payload
                    .probation_end_date
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
                payload
                    .notice_start_date
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
                payload
                    .leaving_date
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(payload.status),
                plain_dob
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(payload.nationality.trim().to_string()),
                plain_nat
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
                plain_pass
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
                payload
                    .passport_expiry
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(meta_str),
                pii_enc.map(LibsqlValue::Text).unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(payload.worker_type),
                LibsqlValue::Text(emp_code.clone()),
                LibsqlValue::Text(payload.employment_type),
                payload
                    .manager_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(payload.work_location.trim().to_string()),
                LibsqlValue::Text(payload.address.trim().to_string()),
                LibsqlValue::Text(payload.contractor_type.trim().to_string()),
                LibsqlValue::Text(payload.termination_reason.trim().to_string()),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(id),
            ],
        )
        .await?;

        emit_event(
            db,
            org_id,
            "employee.updated",
            "employees",
            id,
            None,
            user_id,
        )
        .await?;

        if emp_code != previous_code {
            emit_event(
                db,
                org_id,
                "employee.code_changed",
                "employees",
                id,
                Some(&json!({ "previous_code": previous_code, "employee_code": emp_code })),
                user_id,
            )
            .await?;
        }

        if let Some(ref ex) = existing {
            let old_mgr_id = ex.get("manager_id").and_then(|v| v.as_i64());
            if old_mgr_id != payload.manager_id {
                let mut old_name = "None".to_string();
                if let Some(omid) = old_mgr_id {
                    let st = db
                        .prepare("SELECT name FROM employees WHERE id = ? AND org_id = ?")
                        .await?;
                    if let Ok(Some(r)) = st
                        .query([LibsqlValue::Integer(omid), LibsqlValue::Integer(org_id)])
                        .await?
                        .next()
                        .await
                    {
                        old_name = row_to_json(&r)?
                            .get("name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("None")
                            .to_string();
                    }
                }
                let mut new_name = "None".to_string();
                if let Some(nmid) = payload.manager_id {
                    let st = db
                        .prepare("SELECT name FROM employees WHERE id = ? AND org_id = ?")
                        .await?;
                    if let Ok(Some(r)) = st
                        .query([LibsqlValue::Integer(nmid), LibsqlValue::Integer(org_id)])
                        .await?
                        .next()
                        .await
                    {
                        new_name = row_to_json(&r)?
                            .get("name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("None")
                            .to_string();
                    }
                }

                let org_today = crate::db::customer_accounts::org_today(db, org_id).await?;
                emit_event(
                    db,
                    org_id,
                    "employee.manager_changed",
                    "employees",
                    id,
                    Some(&json!({
                        "old_manager_id": old_mgr_id,
                        "old_manager_name": old_name,
                        "new_manager_id": payload.manager_id,
                        "new_manager_name": new_name,
                        "effective_date": org_today,
                    })),
                    user_id,
                )
                .await?;
            }
        }

        id
    } else {
        let ins_sql = r#"
            INSERT INTO employees (
                org_id, name, first_name, last_name, middle_name, preferred_name,
                email, personal_email, phone, alternate_phone,
                role, department, salary, joining_date,
                probation_end_date, notice_start_date, leaving_date, status,
                date_of_birth, nationality, national_id, passport_number, passport_expiry,
                meta_json, pii_enc,
                worker_type, employee_code, employment_type, manager_id,
                work_location, address, contractor_type, termination_reason, created_by_user_id
            ) VALUES (
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            )
        "#;
        db.execute(
            ins_sql,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(name),
                LibsqlValue::Text(first_name),
                LibsqlValue::Text(last_name),
                LibsqlValue::Text(payload.middle_name.trim().to_string()),
                LibsqlValue::Text(payload.preferred_name.trim().to_string()),
                LibsqlValue::Text(payload.email.trim().to_string()),
                LibsqlValue::Text(payload.personal_email.trim().to_string()),
                LibsqlValue::Text(payload.phone.trim().to_string()),
                LibsqlValue::Text(payload.alternate_phone.trim().to_string()),
                LibsqlValue::Text(payload.role.trim().to_string()),
                LibsqlValue::Text(payload.department.trim().to_string()),
                plain_salary
                    .map(LibsqlValue::Real)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(joining_date.clone()),
                payload
                    .probation_end_date
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
                payload
                    .notice_start_date
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
                payload
                    .leaving_date
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(payload.status),
                plain_dob
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(payload.nationality.trim().to_string()),
                plain_nat
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
                plain_pass
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
                payload
                    .passport_expiry
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(meta_str),
                pii_enc.map(LibsqlValue::Text).unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(payload.worker_type),
                LibsqlValue::Text(emp_code.clone()),
                LibsqlValue::Text(payload.employment_type.clone()),
                payload
                    .manager_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(payload.work_location.trim().to_string()),
                LibsqlValue::Text(payload.address.trim().to_string()),
                LibsqlValue::Text(payload.contractor_type.trim().to_string()),
                LibsqlValue::Text(payload.termination_reason.trim().to_string()),
                user_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
            ],
        )
        .await?;

        let new_id = db.last_insert_rowid();

        emit_event(
            db,
            org_id,
            "employee.created",
            "employees",
            new_id,
            Some(&json!({ "employee_code": emp_code })),
            user_id,
        )
        .await?;

        let assign_sql = r#"
            INSERT INTO employee_assignments (
                org_id, employee_id, job_title, department, manager_id, location, employment_type, effective_from, created_by_user_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        "#;
        db.execute(
            assign_sql,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(new_id),
                LibsqlValue::Text(payload.role.trim().to_string()),
                LibsqlValue::Text(payload.department.trim().to_string()),
                payload
                    .manager_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(payload.work_location.trim().to_string()),
                LibsqlValue::Text(payload.employment_type),
                LibsqlValue::Text(joining_date),
                user_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
            ],
        )
        .await?;

        new_id
    };

    get_employee(db, org_id, target_id, false, can_view_compensation).await
}

pub async fn terminate_employee(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    employee_id: i64,
    payload: EmployeeTerminatePayload,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let _ = get_employee(&tx, org_id, employee_id, false, false).await?;

    let reports_stmt = tx
        .prepare("SELECT id FROM employees WHERE org_id = ? AND manager_id = ?")
        .await?;
    let mut r_rows = reports_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(employee_id),
        ])
        .await?;
    let mut direct_report_ids = Vec::new();
    while let Some(r) = r_rows.next().await? {
        if let Ok(id) = r.get::<i64>(0) {
            direct_report_ids.push(id);
        }
    }

    let reassigned_count = if !direct_report_ids.is_empty() {
        if let Some(new_mgr) = payload.reassign_reports_to_manager_id {
            if new_mgr == employee_id {
                return Err(AppError::UnprocessableEntity(
                    "Direct reports cannot be reassigned to the terminated employee.".to_string(),
                ));
            }
            validate_manager_hierarchy(&tx, org_id, Some(employee_id), Some(new_mgr)).await?;
            tx.execute(
                "UPDATE employees SET manager_id = ?, updated_at = datetime('now') WHERE org_id = ? AND manager_id = ?",
                [
                    LibsqlValue::Integer(new_mgr),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(employee_id),
                ],
            )
            .await?;
        } else {
            tx.execute(
                "UPDATE employees SET manager_id = NULL, updated_at = datetime('now') WHERE org_id = ? AND manager_id = ?",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(employee_id),
                ],
            )
            .await?;
        }
        direct_report_ids.len()
    } else {
        0
    };

    let term_sql = r#"
        UPDATE employees SET
            status = 'Terminated', leaving_date = ?, termination_reason = ?,
            updated_at = datetime('now')
        WHERE org_id = ? AND id = ?
    "#;
    tx.execute(
        term_sql,
        [
            LibsqlValue::Text(payload.leaving_date.clone()),
            LibsqlValue::Text(payload.termination_reason.clone()),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(employee_id),
        ],
    )
    .await?;

    tx.execute(
        "UPDATE employee_assignments SET effective_to = ? WHERE org_id = ? AND employee_id = ? AND (effective_to IS NULL OR effective_to > ?)",
        [
            LibsqlValue::Text(payload.leaving_date.clone()),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(employee_id),
            LibsqlValue::Text(payload.leaving_date.clone()),
        ],
    )
    .await?;

    emit_event(
        &tx,
        org_id,
        "employee.terminated",
        "employees",
        employee_id,
        Some(&json!({
            "leaving_date": payload.leaving_date,
            "termination_reason": payload.termination_reason,
            "reassigned_direct_reports_count": reassigned_count,
            "notes": payload.notes,
        })),
        user_id,
    )
    .await?;
    tx.commit().await?;

    get_employee(db, org_id, employee_id, false, true).await
}

pub async fn archive_employee(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    employee_id: i64,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let _ = get_employee(&tx, org_id, employee_id, false, false).await?;
    tx.execute(
        "UPDATE employees SET archived_previous_status = CASE WHEN status = 'Archived' THEN archived_previous_status ELSE status END, status = 'Archived', updated_at = datetime('now') WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(employee_id),
        ],
    )
    .await?;

    emit_event(
        &tx,
        org_id,
        "employee.archived",
        "employees",
        employee_id,
        None,
        user_id,
    )
    .await?;
    tx.commit().await?;
    get_employee(db, org_id, employee_id, false, true).await
}

pub async fn restore_employee(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    employee_id: i64,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let employee = get_employee(&tx, org_id, employee_id, false, false).await?;
    let was_archived = employee.get("status").and_then(Value::as_str) == Some("Archived");
    let previous_status = employee
        .get("archived_previous_status")
        .and_then(Value::as_str);
    let leaving_date = employee
        .get("leaving_date")
        .and_then(Value::as_str)
        .filter(|date| !date.is_empty());
    let restore_status = if was_archived {
        previous_status.unwrap_or(if leaving_date.is_some() {
            "Terminated"
        } else {
            "Active"
        })
    } else {
        "Active"
    };
    if restore_status == "Active"
        && employee
            .get("leaving_date")
            .and_then(|value| value.as_str())
            .is_some_and(|date| !date.is_empty())
    {
        return Err(AppError::BadRequest(
            "Update the leaving date before restoring this employee to active status.".to_string(),
        ));
    }
    tx.execute(
        "UPDATE employees SET status = ?, archived_previous_status = NULL, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Text(restore_status.to_string()),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(employee_id),
        ],
    )
    .await?;

    emit_event(
        &tx,
        org_id,
        "employee.restored",
        "employees",
        employee_id,
        None,
        user_id,
    )
    .await?;
    tx.commit().await?;
    get_employee(db, org_id, employee_id, false, true).await
}

pub async fn delete_employee(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    employee_id: i64,
) -> Result<(), AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let employee = get_employee(&tx, org_id, employee_id, false, false).await?;
    if employee.get("status").and_then(Value::as_str) != Some("Archived") {
        return Err(AppError::BadRequest(
            "Archive this employee before deleting them.".to_string(),
        ));
    }

    let (can_del, reasons) = can_hard_delete_employee(&tx, org_id, employee_id).await?;
    if !can_del {
        return Err(AppError::BadRequest(format!(
            "Cannot delete employee with operational or financial history ({}). Use Terminate or Archive instead.",
            reasons.join(", ")
        )));
    }

    if crate::db::governance::has_active_legal_hold_tx(&tx, org_id, "employees", Some(employee_id))
        .await?
    {
        return Err(AppError::Conflict(
            "This employee is under an active legal hold and cannot be deleted.".to_string(),
        ));
    }

    let del_sqls = [
        "DELETE FROM attachments WHERE org_id = ? AND owner_type = 'employee' AND owner_id = ?",
        "DELETE FROM employee_documents WHERE org_id = ? AND employee_id = ?",
        "DELETE FROM employee_assignments WHERE org_id = ? AND employee_id = ?",
        "DELETE FROM compensation_components WHERE org_id = ? AND compensation_id IN (SELECT id FROM employee_compensation WHERE employee_id = ?)",
        "DELETE FROM employee_compensation WHERE org_id = ? AND employee_id = ?",
        "DELETE FROM employees WHERE org_id = ? AND id = ?",
    ];

    for sql in del_sqls {
        tx.execute(
            sql,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(employee_id),
            ],
        )
        .await?;
    }

    emit_event(
        &tx,
        org_id,
        "employee.deleted",
        "employees",
        employee_id,
        None,
        user_id,
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn list_departments(db: &Connection, org_id: i64) -> Result<Vec<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM departments WHERE org_id = ? ORDER BY is_active DESC, name ASC")
        .await?;
    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

pub async fn list_employee_assignments(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
) -> Result<Vec<Value>, AppError> {
    let _ = get_employee(db, org_id, employee_id, false, false).await?;
    let sql = r#"
        SELECT a.*, mgr.name AS manager_name
        FROM employee_assignments a
        LEFT JOIN employees mgr ON mgr.id = a.manager_id AND mgr.org_id = a.org_id
        WHERE a.org_id = ? AND a.employee_id = ?
        ORDER BY a.effective_from DESC, a.id DESC
    "#;
    let stmt = db.prepare(sql).await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(employee_id),
        ])
        .await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

// ----------------------------------------------------------------------------
// Employee Documents & Unified Attachments
// ----------------------------------------------------------------------------

pub async fn list_employee_documents(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    warning_days: i64,
) -> Result<Vec<Value>, AppError> {
    let _ = get_employee(db, org_id, employee_id, false, false).await?;

    // Synchronize any unlinked employee attachments into employee_documents
    let sync_sql = r#"
        SELECT a.* FROM attachments a
        LEFT JOIN employee_documents ed ON ed.org_id = a.org_id AND ed.attachment_id = a.id
        WHERE a.org_id = ? AND a.owner_type = 'employee' AND a.owner_id = ? AND a.archived_at IS NULL AND ed.id IS NULL
    "#;
    if let Ok(sync_stmt) = db.prepare(sync_sql).await {
        if let Ok(mut arows) = sync_stmt
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(employee_id),
            ])
            .await
        {
            while let Ok(Some(r)) = arows.next().await {
                if let Ok(att) = row_to_json(&r) {
                    let aid = att.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                    let fname = att
                        .get("filename")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Attachment");
                    let file_url = format!(
                        "/api/v1/organizations/{}/attachments/{}/content",
                        org_id, aid
                    );
                    let size_bytes = att.get("size_bytes").and_then(|v| v.as_i64()).unwrap_or(0);
                    let notes = format!("Attachment ({} bytes)", size_bytes);
                    let meta = json!({
                        "source": "attachment",
                        "filename": fname,
                        "mime_type": att.get("mime_type"),
                        "size_bytes": size_bytes,
                    })
                    .to_string();

                    let ins = r#"
                        INSERT INTO employee_documents (
                            org_id, employee_id, document_type, title, document_number_masked,
                            status, file_url, attachment_id, notes, meta_json, created_at, updated_at
                        ) SELECT ?, ?, 'ATTACHMENT', ?, '', 'VERIFIED', ?, ?, ?, ?, datetime('now'), datetime('now')
                        WHERE EXISTS (SELECT 1 FROM attachments WHERE org_id = ? AND id = ? AND archived_at IS NULL AND deletion_started_at IS NULL)
                    "#;
                    if let Ok(istmt) = db.prepare(ins).await {
                        let _ = istmt
                            .query([
                                LibsqlValue::Integer(org_id),
                                LibsqlValue::Integer(employee_id),
                                LibsqlValue::Text(fname.to_string()),
                                LibsqlValue::Text(file_url),
                                LibsqlValue::Integer(aid),
                                LibsqlValue::Text(notes),
                                LibsqlValue::Text(meta),
                                LibsqlValue::Integer(org_id),
                                LibsqlValue::Integer(aid),
                            ])
                            .await;
                    }
                }
            }
        }
    }

    let sql = "SELECT * FROM employee_documents WHERE org_id = ? AND employee_id = ? AND archived_at IS NULL ORDER BY id DESC";
    let stmt = db.prepare(sql).await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(employee_id),
        ])
        .await?;
    let mut out = Vec::new();

    while let Some(r) = rows.next().await? {
        let mut d = row_to_json(&r)?;
        let exp_opt = d.get("expiry_date").and_then(|v| v.as_str());
        let (temp_status, is_soon, is_exp, days) =
            derive_document_expiry_status(exp_opt, warning_days);

        if let Value::Object(ref mut map) = d {
            map.insert("temporal_status".to_string(), json!(temp_status));
            map.insert("is_expiring_soon".to_string(), json!(is_soon));
            map.insert("is_expired".to_string(), json!(is_exp));
            map.insert(
                "days_remaining".to_string(),
                days.map(|n| json!(n)).unwrap_or(Value::Null),
            );

            if let Some(m_str) = map.get("meta_json").and_then(|v| v.as_str()) {
                if let Ok(parsed) = serde_json::from_str::<Value>(m_str) {
                    map.insert("meta_json".to_string(), parsed);
                }
            }
        }
        out.push(d);
    }

    Ok(out)
}

pub async fn save_employee_document(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    employee_id: i64,
    payload: EmployeeDocumentPayload,
) -> Result<Value, AppError> {
    let _ = get_employee(db, org_id, employee_id, false, false).await?;

    if let Some(attachment_id) = payload.attachment_id {
        let attachment = crate::db::verify_child(db, org_id, "attachments", attachment_id).await?;
        if attachment.get("owner_type").and_then(Value::as_str) != Some("employee")
            || attachment.get("owner_id").and_then(Value::as_i64) != Some(employee_id)
        {
            return Err(AppError::ResourceNotFound);
        }
        if attachment
            .get("archived_at")
            .is_some_and(|value| !value.is_null())
            || attachment
                .get("deletion_started_at")
                .is_some_and(|value| !value.is_null())
        {
            return Err(AppError::Conflict(
                "Restore the file before linking it to a document.".into(),
            ));
        }
    }

    let doc_num = payload.document_number.trim();
    let masked = if !doc_num.is_empty() && !doc_num.contains('•') {
        if doc_num.len() >= 4 {
            format!("•••• {}", &doc_num[doc_num.len() - 4..])
        } else {
            "••••".to_string()
        }
    } else {
        doc_num.to_string()
    };

    let meta_str = serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());

    let ins_sql = r#"
        INSERT INTO employee_documents (
            org_id, employee_id, document_type, title, document_number_masked,
            issue_date, expiry_date, status, file_url, attachment_id, notes, meta_json, created_by_user_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    "#;
    db.execute(
        ins_sql,
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(employee_id),
            LibsqlValue::Text(payload.document_type.to_uppercase().trim().to_string()),
            LibsqlValue::Text(payload.title.trim().to_string()),
            LibsqlValue::Text(masked.clone()),
            payload
                .issue_date
                .clone()
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
            payload
                .expiry_date
                .clone()
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(payload.status.clone()),
            LibsqlValue::Text(payload.file_url.trim().to_string()),
            payload
                .attachment_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(payload.notes.trim().to_string()),
            LibsqlValue::Text(meta_str),
            user_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
        ],
    )
    .await?;

    let doc_id = db.last_insert_rowid();

    emit_event(
        db,
        org_id,
        "employee.document_added",
        "employees",
        employee_id,
        Some(&json!({
            "document_type": payload.document_type,
            "title": payload.title,
            "expiry_date": payload.expiry_date,
        })),
        user_id,
    )
    .await?;

    let (temp_status, is_soon, is_exp, days) =
        derive_document_expiry_status(payload.expiry_date.as_deref(), 30);
    Ok(json!({
        "id": doc_id,
        "org_id": org_id,
        "employee_id": employee_id,
        "document_type": payload.document_type.to_uppercase().trim(),
        "title": payload.title.trim(),
        "document_number_masked": masked,
        "issue_date": payload.issue_date,
        "expiry_date": payload.expiry_date,
        "status": payload.status,
        "file_url": payload.file_url,
        "attachment_id": payload.attachment_id,
        "notes": payload.notes,
        "temporal_status": temp_status,
        "is_expiring_soon": is_soon,
        "is_expired": is_exp,
        "days_remaining": days,
        "meta_json": payload.meta_json,
    }))
}

pub async fn delete_employee_document(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    employee_id: i64,
    doc_id: i64,
) -> Result<Option<String>, AppError> {
    crate::db::employee_file_archives::delete(
        db,
        org_id,
        user_id,
        "documents",
        doc_id,
        Some(employee_id),
    )
    .await?;
    Ok(None)
}

// ----------------------------------------------------------------------------
// Compensations CRUD
// ----------------------------------------------------------------------------

fn shape_component_row(mut c_json: Value) -> Value {
    let a_minor = c_json
        .get("amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    if let Value::Object(ref mut cmap) = c_json {
        cmap.insert("amount".to_string(), json!((a_minor as f64) / 100.0));
        let taxable = cmap.get("is_taxable").and_then(|v| v.as_i64()).unwrap_or(1) == 1;
        cmap.insert("is_taxable".to_string(), json!(taxable));
        if let Some(m_str) = cmap.get("meta_json").and_then(|v| v.as_str()) {
            if let Ok(parsed) = serde_json::from_str::<Value>(m_str) {
                cmap.insert("meta_json".to_string(), parsed);
            }
        }
    }
    c_json
}

async fn shape_compensation_row(
    db: &Connection,
    org_id: i64,
    row: &Value,
    components: Option<Vec<Value>>,
) -> Result<Value, AppError> {
    let mut out = row.clone();
    let comp_id = out.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
    let rate_minor = out.get("rate_minor").and_then(|v| v.as_i64()).unwrap_or(0);
    let ot_minor = out
        .get("overtime_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);

    let rate = (rate_minor as f64) / 100.0;
    let ot_rate = (ot_minor as f64) / 100.0;

    if let Value::Object(ref mut map) = out {
        map.insert("rate".to_string(), json!(rate));
        map.insert("overtime_rate".to_string(), json!(ot_rate));
        if !map.contains_key("standard_hours_per_day") {
            map.insert("standard_hours_per_day".to_string(), json!(8.0));
        }
        if !map.contains_key("standard_hours_per_week") {
            map.insert("standard_hours_per_week".to_string(), json!(40.0));
        }
        if !map.contains_key("status") {
            map.insert("status".to_string(), json!("ACTIVE"));
        }

        if let Some(m_str) = map.get("meta_json").and_then(|v| v.as_str()) {
            if let Ok(parsed) = serde_json::from_str::<Value>(m_str) {
                map.insert("meta_json".to_string(), parsed);
            }
        }
        let pay_type_str = map.get("pay_type").and_then(Value::as_str).unwrap_or("");
        let std_day = map
            .get("standard_hours_per_day")
            .and_then(Value::as_f64)
            .unwrap_or(8.0);
        let meta_val = map.get("meta_json").cloned().unwrap_or(json!({}));
        let block_reason = compensation_payroll_block_reason(pay_type_str, &meta_val, std_day);
        let costing_block_reason = compensation_timesheet_costing_block_reason(pay_type_str);
        // Existing calculation_supported / calculation_support_reason represent payroll calculation
        // support only; keep them stable for backward compatibility alongside the explicit fields.
        map.insert(
            "calculation_supported".to_string(),
            Value::Bool(block_reason.is_none()),
        );
        map.insert(
            "calculation_support_reason".to_string(),
            block_reason
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        map.insert(
            "payroll_calculation_supported".to_string(),
            Value::Bool(block_reason.is_none()),
        );
        map.insert(
            "payroll_calculation_support_reason".to_string(),
            block_reason.map(Value::String).unwrap_or(Value::Null),
        );
        map.insert(
            "automatic_timesheet_costing_supported".to_string(),
            Value::Bool(costing_block_reason.is_none()),
        );
        map.insert(
            "automatic_timesheet_costing_support_reason".to_string(),
            costing_block_reason
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        // Surface explicit policy intent without inferring INHERIT_ORG from 40h or matching defaults.
        if map.get("working_hours_basis").is_none_or(|v| v.is_null()) {
            map.insert(
                "working_hours_basis".to_string(),
                Value::String(crate::db::workforce_policy::BASIS_LEGACY_PINNED.to_string()),
            );
        }
        if map.get("overtime_rates_basis").is_none_or(|v| v.is_null()) {
            map.insert(
                "overtime_rates_basis".to_string(),
                Value::String(crate::db::workforce_policy::BASIS_LEGACY_PINNED.to_string()),
            );
        }
    }

    let comp_items = if let Some(cs) = components {
        cs
    } else {
        let c_stmt = db
            .prepare("SELECT * FROM compensation_components WHERE org_id = ? AND compensation_id = ? ORDER BY id ASC")
            .await?;
        let mut c_rows = c_stmt
            .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(comp_id)])
            .await?;
        let mut list = Vec::new();
        while let Some(r) = c_rows.next().await? {
            list.push(shape_component_row(row_to_json(&r)?));
        }
        list
    };

    if let Value::Object(ref mut map) = out {
        map.insert("components".to_string(), json!(comp_items));
    }

    Ok(out)
}

pub async fn list_compensations(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
) -> Result<Vec<Value>, AppError> {
    let _ = get_employee(db, org_id, employee_id, false, false).await?;
    let sql = "SELECT * FROM employee_compensation WHERE org_id = ? AND employee_id = ? AND archived_at IS NULL ORDER BY effective_from DESC, id DESC";
    let stmt = db.prepare(sql).await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(employee_id),
        ])
        .await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        let r_json = row_to_json(&r)?;
        out.push(shape_compensation_row(db, org_id, &r_json, None).await?);
    }
    Ok(out)
}

pub async fn get_active_compensation(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    target_date: Option<&str>,
) -> Result<Option<Value>, AppError> {
    let date_str = match target_date {
        Some(s) => s.to_string(),
        None => crate::db::customer_accounts::org_today(db, org_id).await?,
    };

    // Preserves archived rows covering past work dates; excludes CANCELLED revisions.
    let sql = r#"
        SELECT * FROM employee_compensation
        WHERE org_id = ? AND employee_id = ?
          AND (status IS NULL OR UPPER(status) != 'CANCELLED')
          AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?)
        ORDER BY effective_from DESC, id DESC LIMIT 1
    "#;
    let stmt = db.prepare(sql).await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(employee_id),
            LibsqlValue::Text(date_str.clone()),
            LibsqlValue::Text(date_str),
        ])
        .await?;

    if let Some(r) = rows.next().await? {
        let r_json = row_to_json(&r)?;
        let shaped = shape_compensation_row(db, org_id, &r_json, None).await?;
        Ok(Some(shaped))
    } else {
        Ok(None)
    }
}

pub async fn save_compensation(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    payload: CompensationPayload,
    comp_id: Option<i64>,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    let _ = get_employee(db, org_id, employee_id, false, false).await?;

    let existing_comp = if let Some(id) = comp_id {
        let comp = crate::db::verify_child(db, org_id, "employee_compensation", id).await?;
        let eid = comp.get("employee_id").and_then(Value::as_i64).unwrap_or(0);
        if eid != employee_id {
            return Err(AppError::NotFound);
        }
        if comp
            .get("archived_at")
            .is_some_and(|value| !value.is_null())
        {
            return Err(AppError::Conflict(
                "Restore this compensation revision before editing it.".into(),
            ));
        }
        if let Some(expected) = payload
            .expected_updated_at
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let actual = comp.get("updated_at").and_then(Value::as_str).unwrap_or("");
            if actual != expected {
                return Err(AppError::Conflict(
                    "This compensation agreement was modified by another request. Reload and retry."
                        .to_string(),
                ));
            }
        }
        Some(comp)
    } else {
        None
    };

    let incoming_pt_norm = payload.pay_type.trim().to_lowercase();
    let effective_pay_type = if let Some(ref existing) = existing_comp {
        let existing_pt = existing
            .get("pay_type")
            .and_then(Value::as_str)
            .unwrap_or("");
        let existing_pt_norm = existing_pt.trim().to_lowercase();
        let existing_std_day = existing
            .get("standard_hours_per_day")
            .and_then(Value::as_f64)
            .unwrap_or(8.0);
        let existing_meta = match existing.get("meta_json") {
            Some(Value::Object(_)) => existing.get("meta_json").cloned().unwrap_or(json!({})),
            Some(Value::String(s)) => serde_json::from_str::<Value>(s).unwrap_or(json!({})),
            _ => json!({}),
        };
        if incoming_pt_norm != existing_pt_norm {
            if !is_supported_new_pay_type(&incoming_pt_norm) {
                return Err(AppError::BadRequest(unsupported_pay_type_message(
                    &payload.pay_type,
                )));
            }
            if incoming_pt_norm == "daily"
                && let Some(reason) = unsupported_daily_option_reason(
                    &payload.meta_json,
                    payload.standard_hours_per_day,
                )
            {
                return Err(AppError::BadRequest(reason));
            }
            incoming_pt_norm
        } else if !is_supported_new_pay_type(&existing_pt_norm) {
            // Preserve legacy unsupported mode verbatim on unrelated edits; never silently remap.
            existing_pt.to_string()
        } else {
            if incoming_pt_norm == "daily"
                && !daily_options_equal(
                    &existing_meta,
                    existing_std_day,
                    &payload.meta_json,
                    payload.standard_hours_per_day,
                )
                && let Some(reason) = unsupported_daily_option_reason(
                    &payload.meta_json,
                    payload.standard_hours_per_day,
                )
            {
                return Err(AppError::BadRequest(reason));
            }
            incoming_pt_norm
        }
    } else {
        if !is_supported_new_pay_type(&incoming_pt_norm) {
            return Err(AppError::BadRequest(unsupported_pay_type_message(
                &payload.pay_type,
            )));
        }
        if incoming_pt_norm == "daily"
            && let Some(reason) =
                unsupported_daily_option_reason(&payload.meta_json, payload.standard_hours_per_day)
        {
            return Err(AppError::BadRequest(reason));
        }
        incoming_pt_norm
    };

    if let Some(group_id) = payload.pay_group_id {
        let group = crate::db::verify_child(db, org_id, "pay_groups", group_id).await?;
        if group
            .get("archived_at")
            .is_some_and(|value| !value.is_null())
        {
            let mut unchanged = false;
            if let Some(id) = comp_id {
                let mut rows = db.query("SELECT 1 FROM employee_compensation WHERE org_id = ? AND employee_id = ? AND id = ? AND pay_group_id = ?", [org_id, employee_id, id, group_id]).await?;
                unchanged = rows.next().await?.is_some();
            }
            if !unchanged {
                return Err(AppError::Conflict(
                    "Restore this pay group before assigning it.".into(),
                ));
            }
        }
    }

    let eff_from_date =
        crate::db::workforce_policy::parse_ymd(&payload.effective_from, "effective_from")?;
    let eff_from_str = eff_from_date.format("%Y-%m-%d").to_string();
    let eff_to_str: Option<String> = match payload
        .effective_to
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(s) => {
            let d = crate::db::workforce_policy::parse_ymd(s, "effective_to")?;
            if d < eff_from_date {
                return Err(AppError::BadRequest(
                    "effective_to must be on or after effective_from.".to_string(),
                ));
            }
            Some(d.format("%Y-%m-%d").to_string())
        }
        None => None,
    };

    let has_policy_cols = crate::db::workforce_policy::table_has_column(
        db,
        "employee_compensation",
        "working_hours_basis",
    )
    .await?;

    let (
        eff_wh_basis,
        eff_ot_basis,
        eff_policy_reason,
        eff_org_policy_ver_id,
        eff_half_day,
        eff_ot_mode,
        eff_weekend_mult,
    ) = if let Some(ref existing) = existing_comp {
        // Carry forward existing policy intent & values verbatim on unrelated salary/note edits.
        let prev_wh = existing
            .get("working_hours_basis")
            .and_then(Value::as_str)
            .and_then(|s| crate::db::workforce_policy::normalize_policy_basis(Some(s)))
            .unwrap_or(crate::db::workforce_policy::BASIS_LEGACY_PINNED);
        let prev_ot = existing
            .get("overtime_rates_basis")
            .and_then(Value::as_str)
            .and_then(|s| crate::db::workforce_policy::normalize_policy_basis(Some(s)))
            .unwrap_or(crate::db::workforce_policy::BASIS_LEGACY_PINNED);
        let wh = match payload.working_hours_basis.as_deref() {
            Some(s) if !s.trim().is_empty() => {
                crate::db::workforce_policy::normalize_policy_basis(Some(s)).ok_or_else(|| {
                    AppError::BadRequest(
                        "working_hours_basis must be INHERIT_ORG, OVERRIDE, or LEGACY_PINNED."
                            .to_string(),
                    )
                })?
            }
            _ => prev_wh,
        };
        let ot = match payload.overtime_rates_basis.as_deref() {
            Some(s) if !s.trim().is_empty() => {
                crate::db::workforce_policy::normalize_policy_basis(Some(s)).ok_or_else(|| {
                    AppError::BadRequest(
                        "overtime_rates_basis must be INHERIT_ORG, OVERRIDE, or LEGACY_PINNED."
                            .to_string(),
                    )
                })?
            }
            _ => prev_ot,
        };
        let reason = payload.policy_reason.clone().or_else(|| {
            existing
                .get("policy_reason")
                .and_then(Value::as_str)
                .map(str::to_string)
        });
        let ver_id = payload.org_policy_version_id.or_else(|| {
            existing
                .get("org_policy_version_id")
                .and_then(Value::as_i64)
        });
        let hd = payload.half_day_hours_threshold.or_else(|| {
            existing
                .get("half_day_hours_threshold")
                .and_then(Value::as_f64)
        });
        let om = payload.overtime_calculation_mode.clone().or_else(|| {
            existing
                .get("overtime_calculation_mode")
                .and_then(Value::as_str)
                .map(str::to_string)
        });
        let wm = payload.weekend_overtime_multiplier.or_else(|| {
            existing
                .get("weekend_overtime_multiplier")
                .and_then(Value::as_f64)
        });
        (wh, ot, reason, ver_id, hd, om, wm)
    } else {
        // New agreements inherit eligible business defaults unless explicitly overridden or carried forward.
        let wh = match payload.working_hours_basis.as_deref() {
            Some(s) if !s.trim().is_empty() => {
                crate::db::workforce_policy::normalize_policy_basis(Some(s)).ok_or_else(|| {
                    AppError::BadRequest(
                        "working_hours_basis must be INHERIT_ORG, OVERRIDE, or LEGACY_PINNED."
                            .to_string(),
                    )
                })?
            }
            _ => crate::db::workforce_policy::BASIS_INHERIT_ORG,
        };
        let ot = match payload.overtime_rates_basis.as_deref() {
            Some(s) if !s.trim().is_empty() => {
                crate::db::workforce_policy::normalize_policy_basis(Some(s)).ok_or_else(|| {
                    AppError::BadRequest(
                        "overtime_rates_basis must be INHERIT_ORG, OVERRIDE, or LEGACY_PINNED."
                            .to_string(),
                    )
                })?
            }
            _ => crate::db::workforce_policy::BASIS_INHERIT_ORG,
        };
        let ver_id = match payload.org_policy_version_id {
            Some(id) => Some(id),
            None => crate::db::workforce_policy::load_active_org_policy_version_for_date(
                db,
                org_id,
                &eff_from_str,
            )
            .await?
            .map(|v| v.id),
        };
        (
            wh,
            ot,
            payload.policy_reason.clone(),
            ver_id,
            payload.half_day_hours_threshold,
            payload.overtime_calculation_mode.clone(),
            payload.weekend_overtime_multiplier,
        )
    };

    if let Some(ref mode) = eff_ot_mode
        && !mode.trim().is_empty()
        && !matches!(mode.trim(), "daily" | "weekly" | "both")
    {
        return Err(AppError::BadRequest(
            "overtime_calculation_mode must be daily, weekly, or both.".to_string(),
        ));
    }
    if let Some(hd) = eff_half_day
        && !(hd.is_finite() && hd > 0.0 && hd <= payload.standard_hours_per_day.max(0.5))
    {
        return Err(AppError::BadRequest(
            "half_day_hours_threshold must be between 0 and standard_hours_per_day.".to_string(),
        ));
    }
    if let Some(wm) = eff_weekend_mult
        && !(wm.is_finite() && (1.0..=5.0).contains(&wm))
    {
        return Err(AppError::BadRequest(
            "weekend_overtime_multiplier must be between 1.0 and 5.0.".to_string(),
        ));
    }

    // Block backdating across APPROVED/PAID payroll runs for this worker.
    if payload.status.trim().to_uppercase() != "CANCELLED" {
        crate::db::workforce_policy::ensure_no_locked_payroll_overlap(
            db,
            org_id,
            Some(employee_id),
            &eff_from_str,
            eff_to_str.as_deref(),
        )
        .await?;
    }

    // B8 overlap safety: prevent conflicting active revisions; closing one open prior revision requires explicit close_previous_open=true.
    let mut to_close_prev_id: Option<(i64, String)> = None;
    if payload.status.trim().to_uppercase() != "CANCELLED" {
        let mut ov_rows = db
            .query(
                "SELECT id, effective_from, effective_to FROM employee_compensation \
                 WHERE org_id = ? AND employee_id = ? AND archived_at IS NULL \
                   AND (status IS NULL OR UPPER(status) != 'CANCELLED') \
                   AND (? IS NULL OR id != ?) \
                 ORDER BY effective_from ASC, id ASC",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(employee_id),
                    comp_id
                        .map(LibsqlValue::Integer)
                        .unwrap_or(LibsqlValue::Null),
                    comp_id
                        .map(LibsqlValue::Integer)
                        .unwrap_or(LibsqlValue::Null),
                ],
            )
            .await?;
        let mut conflicts: Vec<(i64, String, Option<String>)> = Vec::new();
        while let Some(r) = ov_rows.next().await? {
            let id: i64 = r.get(0)?;
            let ef: String = r.get(1).unwrap_or_default();
            let et: Option<String> = r.get(2).ok().flatten().filter(|s: &String| !s.is_empty());
            if crate::db::workforce_policy::ranges_overlap(
                &ef,
                et.as_deref(),
                &eff_from_str,
                eff_to_str.as_deref(),
            ) {
                conflicts.push((id, ef, et));
            }
        }
        drop(ov_rows);

        if !conflicts.is_empty() {
            if comp_id.is_none()
                && payload.close_previous_open
                && conflicts.len() == 1
                && conflicts[0].2.is_none()
                && conflicts[0].1.as_str() < eff_from_str.as_str()
            {
                let prev_end = (eff_from_date - chrono::Duration::days(1))
                    .format("%Y-%m-%d")
                    .to_string();
                to_close_prev_id = Some((conflicts[0].0, prev_end));
            } else {
                let first = &conflicts[0];
                let range_text = match first.2.as_deref() {
                    Some(end) => format!("{} to {end}", first.1),
                    None => format!("{} (ongoing)", first.1),
                };
                return Err(AppError::Conflict(format!(
                    "Compensation dates overlap existing revision #{} ({range_text}). Set an end date or choose to close the prior open revision explicitly.",
                    first.0
                )));
            }
        }
    }

    if let Some((prev_id, prev_end)) = to_close_prev_id {
        db.execute(
            "UPDATE employee_compensation SET effective_to = ?, updated_at = datetime('now') \
             WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Text(prev_end),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(prev_id),
            ],
        )
        .await?;
    }

    let rate_minor = if let Some(m) = payload.rate_minor {
        m
    } else if let Some(r) = payload.rate {
        (r * 100.0).round() as i64
    } else {
        0
    };

    let ot_minor = if let Some(otm) = payload.overtime_rate_minor {
        otm
    } else if let Some(otr) = payload.overtime_rate {
        (otr * 100.0).round() as i64
    } else {
        0
    };

    let meta_str = serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());

    let target_comp_id = if let Some(cid) = comp_id {
        if has_policy_cols {
            let upd = r#"
                UPDATE employee_compensation SET
                    pay_type = ?, rate_minor = ?, currency = ?, overtime_rate_minor = ?,
                    overtime_multiplier = ?, effective_from = ?, effective_to = ?,
                    notes = ?, meta_json = ?, standard_hours_per_day = ?, standard_hours_per_week = ?,
                    pay_group_id = ?, status = ?,
                    working_hours_basis = ?, overtime_rates_basis = ?, policy_reason = ?,
                    org_policy_version_id = ?, half_day_hours_threshold = ?,
                    overtime_calculation_mode = ?, weekend_overtime_multiplier = ?,
                    updated_at = datetime('now')
                WHERE org_id = ? AND id = ?
            "#;
            db.execute(
                upd,
                [
                    LibsqlValue::Text(effective_pay_type),
                    LibsqlValue::Integer(rate_minor),
                    LibsqlValue::Text(payload.currency),
                    LibsqlValue::Integer(ot_minor),
                    LibsqlValue::Real(payload.overtime_multiplier),
                    LibsqlValue::Text(eff_from_str),
                    eff_to_str
                        .map(LibsqlValue::Text)
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Text(payload.notes),
                    LibsqlValue::Text(meta_str),
                    LibsqlValue::Real(payload.standard_hours_per_day),
                    LibsqlValue::Real(payload.standard_hours_per_week),
                    payload
                        .pay_group_id
                        .map(LibsqlValue::Integer)
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Text(payload.status),
                    LibsqlValue::Text(eff_wh_basis.to_string()),
                    LibsqlValue::Text(eff_ot_basis.to_string()),
                    eff_policy_reason
                        .map(LibsqlValue::Text)
                        .unwrap_or(LibsqlValue::Null),
                    eff_org_policy_ver_id
                        .map(LibsqlValue::Integer)
                        .unwrap_or(LibsqlValue::Null),
                    eff_half_day
                        .map(LibsqlValue::Real)
                        .unwrap_or(LibsqlValue::Null),
                    eff_ot_mode
                        .map(LibsqlValue::Text)
                        .unwrap_or(LibsqlValue::Null),
                    eff_weekend_mult
                        .map(LibsqlValue::Real)
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(cid),
                ],
            )
            .await?;
        } else {
            let upd = r#"
                UPDATE employee_compensation SET
                    pay_type = ?, rate_minor = ?, currency = ?, overtime_rate_minor = ?,
                    overtime_multiplier = ?, effective_from = ?, effective_to = ?,
                    notes = ?, meta_json = ?, standard_hours_per_day = ?, standard_hours_per_week = ?,
                    pay_group_id = ?, status = ?, updated_at = datetime('now')
                WHERE org_id = ? AND id = ?
            "#;
            db.execute(
                upd,
                [
                    LibsqlValue::Text(effective_pay_type),
                    LibsqlValue::Integer(rate_minor),
                    LibsqlValue::Text(payload.currency),
                    LibsqlValue::Integer(ot_minor),
                    LibsqlValue::Real(payload.overtime_multiplier),
                    LibsqlValue::Text(eff_from_str),
                    eff_to_str
                        .map(LibsqlValue::Text)
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Text(payload.notes),
                    LibsqlValue::Text(meta_str),
                    LibsqlValue::Real(payload.standard_hours_per_day),
                    LibsqlValue::Real(payload.standard_hours_per_week),
                    payload
                        .pay_group_id
                        .map(LibsqlValue::Integer)
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Text(payload.status),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(cid),
                ],
            )
            .await?;
        }

        db.execute(
            "DELETE FROM compensation_components WHERE org_id = ? AND compensation_id = ?",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(cid)],
        )
        .await?;

        cid
    } else {
        if has_policy_cols {
            let ins = r#"
                INSERT INTO employee_compensation (
                    org_id, employee_id, pay_type, rate_minor, currency, overtime_rate_minor,
                    overtime_multiplier, effective_from, effective_to, notes, meta_json,
                    standard_hours_per_day, standard_hours_per_week, pay_group_id, status,
                    working_hours_basis, overtime_rates_basis, policy_reason,
                    org_policy_version_id, half_day_hours_threshold,
                    overtime_calculation_mode, weekend_overtime_multiplier
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#;
            db.execute(
                ins,
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(employee_id),
                    LibsqlValue::Text(effective_pay_type),
                    LibsqlValue::Integer(rate_minor),
                    LibsqlValue::Text(payload.currency),
                    LibsqlValue::Integer(ot_minor),
                    LibsqlValue::Real(payload.overtime_multiplier),
                    LibsqlValue::Text(eff_from_str),
                    eff_to_str
                        .map(LibsqlValue::Text)
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Text(payload.notes),
                    LibsqlValue::Text(meta_str),
                    LibsqlValue::Real(payload.standard_hours_per_day),
                    LibsqlValue::Real(payload.standard_hours_per_week),
                    payload
                        .pay_group_id
                        .map(LibsqlValue::Integer)
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Text(payload.status),
                    LibsqlValue::Text(eff_wh_basis.to_string()),
                    LibsqlValue::Text(eff_ot_basis.to_string()),
                    eff_policy_reason
                        .map(LibsqlValue::Text)
                        .unwrap_or(LibsqlValue::Null),
                    eff_org_policy_ver_id
                        .map(LibsqlValue::Integer)
                        .unwrap_or(LibsqlValue::Null),
                    eff_half_day
                        .map(LibsqlValue::Real)
                        .unwrap_or(LibsqlValue::Null),
                    eff_ot_mode
                        .map(LibsqlValue::Text)
                        .unwrap_or(LibsqlValue::Null),
                    eff_weekend_mult
                        .map(LibsqlValue::Real)
                        .unwrap_or(LibsqlValue::Null),
                ],
            )
            .await?;
        } else {
            let ins = r#"
                INSERT INTO employee_compensation (
                    org_id, employee_id, pay_type, rate_minor, currency, overtime_rate_minor,
                    overtime_multiplier, effective_from, effective_to, notes, meta_json,
                    standard_hours_per_day, standard_hours_per_week, pay_group_id, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#;
            db.execute(
                ins,
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(employee_id),
                    LibsqlValue::Text(effective_pay_type),
                    LibsqlValue::Integer(rate_minor),
                    LibsqlValue::Text(payload.currency),
                    LibsqlValue::Integer(ot_minor),
                    LibsqlValue::Real(payload.overtime_multiplier),
                    LibsqlValue::Text(eff_from_str),
                    eff_to_str
                        .map(LibsqlValue::Text)
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Text(payload.notes),
                    LibsqlValue::Text(meta_str),
                    LibsqlValue::Real(payload.standard_hours_per_day),
                    LibsqlValue::Real(payload.standard_hours_per_week),
                    payload
                        .pay_group_id
                        .map(LibsqlValue::Integer)
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Text(payload.status),
                ],
            )
            .await?;
        }

        db.last_insert_rowid()
    };

    if crate::db::workforce_policy::table_has_column(
        db,
        "employee_compensation",
        "schedule_id",
    )
    .await?
        && let Some(sid) = payload.schedule_id
    {
        let sched = crate::db::verify_child(db, org_id, "org_schedules", sid).await?;
        if sched.get("archived_at").is_some_and(|v| !v.is_null()) {
            return Err(AppError::Conflict(
                "This work schedule is archived and cannot be assigned to new or updated agreements."
                    .into(),
            ));
        }
        db.execute(
            "UPDATE employee_compensation SET schedule_id = ? WHERE id = ? AND org_id = ?",
            [
                LibsqlValue::Integer(sid),
                LibsqlValue::Integer(target_comp_id),
                LibsqlValue::Integer(org_id),
            ],
        )
        .await?;
    } else if crate::db::workforce_policy::table_has_column(
        db,
        "employee_compensation",
        "schedule_id",
    )
    .await?
        && comp_id.is_some()
        && payload.schedule_id.is_none()
    {
        db.execute(
            "UPDATE employee_compensation SET schedule_id = NULL WHERE id = ? AND org_id = ?",
            [LibsqlValue::Integer(target_comp_id), LibsqlValue::Integer(org_id)],
        )
        .await?;
    }

    // Insert compensation components
    for comp in payload.components {
        let amt_minor = if let Some(m) = comp.amount_minor {
            m
        } else if let Some(a) = comp.amount {
            (a * 100.0).round() as i64
        } else {
            0
        };
        let c_meta = serde_json::to_string(&comp.meta_json).unwrap_or_else(|_| "{}".to_string());
        let ins_c = r#"
            INSERT INTO compensation_components (
                org_id, compensation_id, component_type, name, amount_minor,
                percentage, frequency, is_taxable, meta_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        "#;
        db.execute(
            ins_c,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(target_comp_id),
                LibsqlValue::Text(comp.component_type.to_uppercase()),
                LibsqlValue::Text(comp.name),
                LibsqlValue::Integer(amt_minor),
                LibsqlValue::Real(comp.percentage.unwrap_or(0.0)),
                LibsqlValue::Text(comp.frequency),
                LibsqlValue::Integer(if comp.is_taxable { 1 } else { 0 }),
                LibsqlValue::Text(c_meta),
            ],
        )
        .await?;
    }

    emit_event(
        db,
        org_id,
        "employee.compensation_updated",
        "employee_compensation",
        target_comp_id,
        Some(&json!({ "employee_id": employee_id })),
        user_id,
    )
    .await?;

    let get_stmt = db
        .prepare("SELECT * FROM employee_compensation WHERE org_id = ? AND id = ?")
        .await?;
    let mut get_rows = get_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(target_comp_id),
        ])
        .await?;
    let r_json = row_to_json(&get_rows.next().await?.ok_or(AppError::NotFound)?)?;
    drop(get_rows);
    shape_compensation_row(db, org_id, &r_json, None).await
}

pub async fn delete_compensation(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    employee_id: i64,
    comp_id: i64,
) -> Result<(), AppError> {
    let _ = user_id;
    let comp = crate::db::verify_child(db, org_id, "employee_compensation", comp_id).await?;
    if comp.get("employee_id").and_then(Value::as_i64) != Some(employee_id) {
        return Err(AppError::ResourceNotFound);
    }
    if comp.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::Conflict(
            "Archive this compensation revision first.".into(),
        ));
    }
    Err(AppError::Conflict(
        "Compensation revisions are retained to preserve payroll history.".into(),
    ))
}

// ----------------------------------------------------------------------------
// Leaves CRUD
// ----------------------------------------------------------------------------

fn shape_employee_leave(mut row: Value) -> Value {
    if let Value::Object(ref mut map) = row {
        if let Some(m_str) = map.get("meta_json").and_then(|v| v.as_str()) {
            if let Ok(parsed) = serde_json::from_str::<Value>(m_str) {
                map.insert("meta_json".to_string(), parsed);
            }
        }
    }
    row
}

pub async fn list_employee_leaves(
    db: &Connection,
    org_id: i64,
    employee_id: Option<i64>,
    status: Option<&str>,
    start_date: Option<&str>,
    end_date: Option<&str>,
) -> Result<Vec<Value>, AppError> {
    let mut where_clauses = vec!["org_id = ?".to_string()];
    let mut params = vec![LibsqlValue::Integer(org_id)];

    if let Some(eid) = employee_id {
        where_clauses.push("employee_id = ?".to_string());
        params.push(LibsqlValue::Integer(eid));
    }
    if let Some(s) = status {
        where_clauses.push("status = ?".to_string());
        params.push(LibsqlValue::Text(s.to_string()));
    }
    if let Some(sd) = start_date {
        where_clauses.push("end_date >= ?".to_string());
        params.push(LibsqlValue::Text(sd.to_string()));
    }
    if let Some(ed) = end_date {
        where_clauses.push("start_date <= ?".to_string());
        params.push(LibsqlValue::Text(ed.to_string()));
    }

    let sql = format!(
        "SELECT * FROM employee_leaves WHERE {} ORDER BY start_date DESC",
        where_clauses.join(" AND ")
    );
    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(params).await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(shape_employee_leave(row_to_json(&r)?));
    }
    Ok(out)
}

/// Dates must be real and ordered, and the day and hour counts sane: payroll deducts unpaid leave
/// by `days_count`, so a nonsense value would silently change someone's pay.
fn validate_leave_payload(payload: &EmployeeLeavePayload) -> Result<(), AppError> {
    let parse = |label: &str, value: &str| {
        if value.len() != 10 {
            return Err(AppError::BadRequest(format!(
                "{label} must be a valid date (YYYY-MM-DD)"
            )));
        }
        chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d")
            .map_err(|_| AppError::BadRequest(format!("{label} must be a valid date (YYYY-MM-DD)")))
    };
    let start = parse("start_date", &payload.start_date)?;
    let end = parse("end_date", &payload.end_date)?;
    if end < start {
        return Err(AppError::BadRequest(
            "end_date cannot be before start_date".to_string(),
        ));
    }
    if !payload.days_count.is_finite() || payload.days_count <= 0.0 || payload.days_count > 366.0 {
        return Err(AppError::BadRequest(
            "days_count must be between 0 and 366".to_string(),
        ));
    }
    if !payload.hours_count.is_finite() || !(0.0..=24.0).contains(&payload.hours_count) {
        return Err(AppError::BadRequest(
            "hours_count must be between 0 and 24".to_string(),
        ));
    }
    let kind = payload.leave_type.trim();
    if kind.is_empty() || kind.len() > 32 {
        return Err(AppError::BadRequest(
            "leave_type must be 1 to 32 characters".to_string(),
        ));
    }
    Ok(())
}

pub async fn save_employee_leave(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    employee_id: i64,
    payload: EmployeeLeavePayload,
    leave_id: Option<i64>,
) -> Result<Value, AppError> {
    validate_leave_payload(&payload)?;
    let _ = get_employee(db, org_id, employee_id, false, false).await?;
    let meta_str = serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());

    let target_leave_id = if let Some(lid) = leave_id {
        let upd = r#"
            UPDATE employee_leaves SET
                leave_type = ?, start_date = ?, end_date = ?, days_count = ?,
                hours_count = ?, status = ?, reason = ?, meta_json = ?, updated_at = datetime('now')
            WHERE id = ? AND org_id = ? AND employee_id = ?
        "#;
        db.execute(
            upd,
            [
                LibsqlValue::Text(payload.leave_type.clone()),
                LibsqlValue::Text(payload.start_date),
                LibsqlValue::Text(payload.end_date),
                LibsqlValue::Real(payload.days_count),
                LibsqlValue::Real(payload.hours_count),
                LibsqlValue::Text(payload.status),
                LibsqlValue::Text(payload.reason),
                LibsqlValue::Text(meta_str),
                LibsqlValue::Integer(lid),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(employee_id),
            ],
        )
        .await?;

        emit_event(
            db,
            org_id,
            "leave.updated",
            "employee_leaves",
            lid,
            Some(&json!({ "leave_type": payload.leave_type })),
            user_id,
        )
        .await?;

        lid
    } else {
        let ins = r#"
            INSERT INTO employee_leaves (
                org_id, employee_id, leave_type, start_date, end_date,
                days_count, hours_count, status, reason, meta_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        "#;
        db.execute(
            ins,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(employee_id),
                LibsqlValue::Text(payload.leave_type.clone()),
                LibsqlValue::Text(payload.start_date),
                LibsqlValue::Text(payload.end_date),
                LibsqlValue::Real(payload.days_count),
                LibsqlValue::Real(payload.hours_count),
                LibsqlValue::Text(payload.status),
                LibsqlValue::Text(payload.reason),
                LibsqlValue::Text(meta_str),
            ],
        )
        .await?;

        let new_id = db.last_insert_rowid();

        emit_event(
            db,
            org_id,
            "leave.created",
            "employee_leaves",
            new_id,
            Some(&json!({
                "employee_id": employee_id,
                "leave_type": payload.leave_type,
                "days": payload.days_count,
            })),
            user_id,
        )
        .await?;

        new_id
    };

    let get_stmt = db
        .prepare("SELECT * FROM employee_leaves WHERE org_id = ? AND id = ?")
        .await?;
    let mut get_rows = get_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(target_leave_id),
        ])
        .await?;
    let r_json = row_to_json(&get_rows.next().await?.ok_or(AppError::NotFound)?)?;
    while get_rows.next().await?.is_some() {}
    Ok(shape_employee_leave(r_json))
}

pub async fn update_leave_status(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    leave_id: i64,
    status: &str,
) -> Result<Value, AppError> {
    let normalized_status = status.trim().to_uppercase();
    if !matches!(
        normalized_status.as_str(),
        "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED"
    ) {
        return Err(AppError::UnprocessableEntity(
            "Leave status must be PENDING, APPROVED, REJECTED, or CANCELLED.".to_string(),
        ));
    }
    let status = normalized_status.as_str();
    let check = db
        .prepare("SELECT id FROM employee_leaves WHERE org_id = ? AND id = ?")
        .await?;
    let mut rows = check
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(leave_id)])
        .await?;
    let exists = rows.next().await?.is_some();
    while rows.next().await?.is_some() {}
    if !exists {
        return Err(AppError::NotFound);
    }

    let upd = r#"
        UPDATE employee_leaves SET
            status = ?, approved_by_user_id = ?, approved_date = datetime('now'), updated_at = datetime('now')
        WHERE id = ? AND org_id = ?
    "#;
    db.execute(
        upd,
        [
            LibsqlValue::Text(status.to_string()),
            if status == "APPROVED" {
                user_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null)
            } else {
                LibsqlValue::Null
            },
            LibsqlValue::Integer(leave_id),
            LibsqlValue::Integer(org_id),
        ],
    )
    .await?;

    emit_event(
        db,
        org_id,
        "leave.status_changed",
        "employee_leaves",
        leave_id,
        Some(&json!({ "status": status })),
        user_id,
    )
    .await?;

    let get_stmt = db
        .prepare("SELECT * FROM employee_leaves WHERE org_id = ? AND id = ?")
        .await?;
    let mut get_rows = get_stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(leave_id)])
        .await?;
    let r_json = row_to_json(&get_rows.next().await?.ok_or(AppError::NotFound)?)?;
    Ok(shape_employee_leave(r_json))
}

pub async fn import_employees(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    payload: Value,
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
            "Employee import accepts 1 to 500 rows per request".to_string(),
        ));
    }
    let duplicates = payload
        .get("duplicates")
        .and_then(|v| v.as_str())
        .unwrap_or("update");

    let get_str = |r: &Value, k: &str| -> String {
        r.get(k)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string()
    };

    struct ValidEmployeeRow {
        idx: usize,
        payload: EmployeePayload,
        code_lower: String,
        email_lower: String,
        name_lower: String,
    }

    let mut errors: Vec<Value> = Vec::new();
    let mut results: Vec<Value> = Vec::new();
    let mut validated: Vec<Option<ValidEmployeeRow>> = Vec::with_capacity(rows.len());

    for (idx, r) in rows.iter().enumerate() {
        let name = get_str(r, "name");
        if name.is_empty() {
            errors.push(json!({
                "index": idx,
                "field": "name",
                "message": "Employee name is required",
            }));
            results.push(json!({ "index": idx, "action": "error", "employee_id": Value::Null }));
            validated.push(None);
            continue;
        }
        let joining_date = get_str(r, "joining_date");
        if !joining_date.is_empty()
            && chrono::NaiveDate::parse_from_str(&joining_date, "%Y-%m-%d").is_err()
        {
            errors.push(json!({
                "index": idx,
                "field": "joining_date",
                "message": "Joining date must use YYYY-MM-DD format",
            }));
            results.push(json!({ "index": idx, "action": "error", "employee_id": Value::Null }));
            validated.push(None);
            continue;
        }

        let salary_opt = match r.get("salary") {
            Some(Value::Number(n)) => n.as_f64(),
            Some(Value::String(s)) if !s.trim().is_empty() => match s.trim().parse::<f64>() {
                Ok(n) if n >= 0.0 => Some(n),
                _ => {
                    errors.push(json!({
                        "index": idx,
                        "field": "salary",
                        "message": "Salary must be a valid non-negative number",
                    }));
                    results.push(
                        json!({ "index": idx, "action": "error", "employee_id": Value::Null }),
                    );
                    validated.push(None);
                    continue;
                }
            },
            _ => None,
        };

        let mut meta = serde_json::Map::new();
        for (k, v) in [
            ("bank_name", get_str(r, "bank_name")),
            ("account_number", get_str(r, "account_number")),
            ("iban", get_str(r, "iban")),
            ("ifsc_code", get_str(r, "ifsc_code")),
            ("upi_id", get_str(r, "upi_id")),
        ] {
            if !v.is_empty() {
                meta.insert(k.to_string(), json!(v));
            }
        }

        let role = {
            let r1 = get_str(r, "role");
            if r1.is_empty() {
                get_str(r, "designation")
            } else {
                r1
            }
        };
        let worker_raw = get_str(r, "worker_type");
        let worker_type = if worker_raw.is_empty() {
            "employee".to_string()
        } else if worker_raw.eq_ignore_ascii_case("employee")
            || worker_raw.eq_ignore_ascii_case("contractor")
            || worker_raw.eq_ignore_ascii_case("subcontractor")
            || worker_raw.eq_ignore_ascii_case("freelancer")
            || worker_raw.eq_ignore_ascii_case("intern")
            || worker_raw.eq_ignore_ascii_case("temp")
        {
            worker_raw.to_lowercase()
        } else {
            errors.push(json!({
                "index": idx,
                "field": "worker_type",
                "message": format!("Unsupported worker type: '{}'", worker_raw),
            }));
            results.push(json!({ "index": idx, "action": "error", "employee_id": Value::Null }));
            validated.push(None);
            continue;
        };
        let status_raw = get_str(r, "status");
        let status = if status_raw.is_empty() || status_raw.eq_ignore_ascii_case("active") {
            "Active".to_string()
        } else if status_raw.eq_ignore_ascii_case("inactive") {
            "Inactive".to_string()
        } else if status_raw.eq_ignore_ascii_case("on leave")
            || status_raw.eq_ignore_ascii_case("on_leave")
        {
            "On leave".to_string()
        } else if status_raw.eq_ignore_ascii_case("notice period")
            || status_raw.eq_ignore_ascii_case("notice_period")
        {
            "Notice Period".to_string()
        } else if status_raw.eq_ignore_ascii_case("terminated") {
            "Terminated".to_string()
        } else if status_raw.eq_ignore_ascii_case("archived") {
            "Archived".to_string()
        } else {
            errors.push(json!({
                "index": idx,
                "field": "status",
                "message": format!("Unsupported employee status: '{}'", status_raw),
            }));
            results.push(json!({ "index": idx, "action": "error", "employee_id": Value::Null }));
            validated.push(None);
            continue;
        };

        let emp_code = get_str(r, "employee_code");
        let email = get_str(r, "email");
        let emp_json = json!({
            "name": name,
            "email": email,
            "phone": get_str(r, "phone"),
            "role": role,
            "department": get_str(r, "department"),
            "salary": salary_opt,
            "joining_date": joining_date,
            "status": status,
            "nationality": get_str(r, "nationality"),
            "national_id": get_str(r, "national_id"),
            "passport_number": get_str(r, "passport_number"),
            "worker_type": worker_type,
            "employee_code": emp_code,
            "employment_type": get_str(r, "employment_type"),
            "work_location": get_str(r, "work_location"),
            "address": get_str(r, "address"),
            "meta_json": Value::Object(meta),
        });
        let parsed: EmployeePayload = match serde_json::from_value(emp_json) {
            Ok(p) => p,
            Err(err) => {
                errors.push(json!({
                    "index": idx,
                    "field": "row",
                    "message": format!("Invalid employee row: {}", err),
                }));
                results
                    .push(json!({ "index": idx, "action": "error", "employee_id": Value::Null }));
                validated.push(None);
                continue;
            }
        };
        validated.push(Some(ValidEmployeeRow {
            idx,
            code_lower: parsed.employee_code.trim().to_lowercase(),
            email_lower: parsed.email.trim().to_lowercase(),
            name_lower: parsed.name.trim().to_lowercase(),
            payload: parsed,
        }));
    }

    let mut by_code: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    let mut by_email: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    let mut by_name: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    let mut ex_rows = db
        .query(
            "SELECT id, employee_code, email, name FROM employees WHERE org_id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    while let Some(r) = ex_rows.next().await? {
        let j = row_to_json(&r)?;
        let id = j.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let c = j
            .get("employee_code")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase();
        let em = j
            .get("email")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase();
        let nm = j
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase();
        if !c.is_empty() {
            by_code.entry(c).or_insert(id);
        }
        if !em.is_empty() {
            by_email.entry(em).or_insert(id);
        }
        if !nm.is_empty() {
            by_name.entry(nm).or_insert(id);
        }
    }

    let mut created = 0_i64;
    let mut updated = 0_i64;
    let mut skipped = 0_i64;
    let will_commit = !dry_run && errors.is_empty();
    let mut tx_opt = if will_commit {
        Some(
            db.transaction_with_behavior(libsql::TransactionBehavior::Immediate)
                .await?,
        )
    } else {
        None
    };

    for item in validated.into_iter().flatten() {
        let matched = (!item.code_lower.is_empty())
            .then(|| by_code.get(&item.code_lower).copied())
            .flatten()
            .or_else(|| {
                (!item.email_lower.is_empty())
                    .then(|| by_email.get(&item.email_lower).copied())
                    .flatten()
            })
            .or_else(|| by_name.get(&item.name_lower).copied());

        if let Some(eid) = matched {
            if duplicates == "skip" {
                skipped += 1;
                results.push(json!({ "index": item.idx, "action": "skip", "employee_id": eid }));
                continue;
            }
            if let Some(tx) = tx_opt.as_ref() {
                let existing = get_employee(tx, org_id, eid, true, true).await?;
                let mut merged = item.payload;
                let keep_str = |new_val: String, key: &str| {
                    if new_val.trim().is_empty() {
                        existing
                            .get(key)
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string()
                    } else {
                        new_val
                    }
                };
                merged.email = keep_str(merged.email, "email");
                merged.phone = keep_str(merged.phone, "phone");
                merged.role = keep_str(merged.role, "role");
                merged.department = keep_str(merged.department, "department");
                merged.nationality = keep_str(merged.nationality, "nationality");
                merged.national_id = keep_str(merged.national_id, "national_id");
                merged.passport_number = keep_str(merged.passport_number, "passport_number");
                merged.employment_type = keep_str(merged.employment_type, "employment_type");
                merged.work_location = keep_str(merged.work_location, "work_location");
                merged.address = keep_str(merged.address, "address");
                if merged.salary.is_none() {
                    merged.salary = existing.get("salary").and_then(|v| v.as_f64());
                }
                if merged.joining_date.trim().is_empty() {
                    if let Some(existing_date) = existing
                        .get("joining_date")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.trim().is_empty())
                    {
                        merged.joining_date = existing_date.to_string();
                    }
                }
                save_employee_in_transaction(tx, org_id, user_id, merged, Some(eid), true).await?;
            }
            updated += 1;
            results.push(json!({ "index": item.idx, "action": "update", "employee_id": eid }));
        } else {
            let new_id = if let Some(tx) = tx_opt.as_ref() {
                let saved =
                    save_employee_in_transaction(tx, org_id, user_id, item.payload, None, true)
                        .await?;
                let id_opt = saved.get("id").and_then(|v| v.as_i64());
                if let Some(nid) = id_opt {
                    if !item.code_lower.is_empty() {
                        by_code.insert(item.code_lower, nid);
                    }
                    if !item.email_lower.is_empty() {
                        by_email.insert(item.email_lower, nid);
                    }
                    by_name.insert(item.name_lower, nid);
                }
                id_opt
            } else {
                None
            };
            created += 1;
            results.push(json!({ "index": item.idx, "action": "create", "employee_id": new_id }));
        }
    }

    if let Some(tx) = tx_opt.take() {
        emit_event(
            &tx,
            org_id,
            "employee.imported",
            "employees",
            org_id,
            Some(&json!({ "created": created, "updated": updated, "skipped": skipped })),
            user_id,
        )
        .await?;
        tx.commit().await?;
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

pub async fn list_compensation_conflicts(
    db: &Connection,
    org_id: i64,
) -> Result<Vec<Value>, AppError> {
    let mut rows = db
        .query(
            "SELECT ec.id, ec.employee_id, e.name, ec.pay_type, ec.rate_minor, ec.currency, \
                    ec.effective_from, ec.effective_to, ec.status, ec.updated_at \
             FROM employee_compensation ec \
             JOIN employees e ON e.id = ec.employee_id AND e.org_id = ec.org_id \
             WHERE ec.org_id = ? AND ec.archived_at IS NULL AND UPPER(COALESCE(ec.status, 'ACTIVE')) != 'CANCELLED' \
             ORDER BY ec.employee_id ASC, ec.effective_from ASC, ec.id ASC",
            [org_id],
        )
        .await?;
    let mut by_emp: std::collections::BTreeMap<i64, Vec<Value>> = std::collections::BTreeMap::new();
    while let Some(r) = rows.next().await? {
        let val = row_to_json(&r)?;
        if let Some(eid) = val.get("employee_id").and_then(Value::as_i64) {
            by_emp.entry(eid).or_default().push(val);
        }
    }
    drop(rows);

    let has_runs = crate::db::workforce_policy::table_exists(db, "payroll_runs").await?;
    let mut conflicts = Vec::new();
    for (eid, list) in by_emp {
        for i in 0..list.len() {
            for j in (i + 1)..list.len() {
                let older = &list[i];
                let newer = &list[j];
                let o_from = older.get("effective_from").and_then(Value::as_str).unwrap_or("");
                let o_to = older.get("effective_to").and_then(Value::as_str).filter(|s| !s.is_empty());
                let n_from = newer.get("effective_from").and_then(Value::as_str).unwrap_or("");
                let n_to = newer.get("effective_to").and_then(Value::as_str).filter(|s| !s.is_empty());
                if !crate::db::workforce_policy::ranges_overlap(o_from, o_to, n_from, n_to) {
                    continue;
                }
                let overlap_start = if o_from >= n_from { o_from } else { n_from };
                let overlap_end: Option<&str> = match (o_to, n_to) {
                    (Some(a), Some(b)) => Some(if a <= b { a } else { b }),
                    (Some(a), None) => Some(a),
                    (None, Some(b)) => Some(b),
                    (None, None) => None,
                };
                let mut draft_runs = Vec::new();
                let mut locked_runs = Vec::new();
                if has_runs {
                    let mut r_rows = db
                        .query(
                            "SELECT id, run_number, title, status, period_start, period_end \
                             FROM payroll_runs \
                             WHERE org_id = ? AND archived_at IS NULL AND status != 'CANCELLED' \
                               AND period_end >= ? AND (? IS NULL OR period_start <= ?) \
                             ORDER BY period_start DESC, id DESC LIMIT 20",
                            [
                                LibsqlValue::Integer(org_id),
                                LibsqlValue::Text(overlap_start.to_string()),
                                overlap_end.map(|s| LibsqlValue::Text(s.to_string())).unwrap_or(LibsqlValue::Null),
                                overlap_end.map(|s| LibsqlValue::Text(s.to_string())).unwrap_or(LibsqlValue::Null),
                            ],
                        )
                        .await?;
                    while let Some(rr) = r_rows.next().await? {
                        let rv = row_to_json(&rr)?;
                        let st = rv.get("status").and_then(Value::as_str).unwrap_or("");
                        if matches!(st, "APPROVED" | "PAID") {
                            locked_runs.push(rv);
                        } else {
                            draft_runs.push(rv);
                        }
                    }
                }
                let proposed_close_older_effective_to = chrono::NaiveDate::parse_from_str(n_from, "%Y-%m-%d")
                    .ok()
                    .and_then(|d| {
                        let prev = d - chrono::Duration::days(1);
                        let prev_s = prev.format("%Y-%m-%d").to_string();
                        (prev_s.as_str() >= o_from).then_some(prev_s)
                    });
                let proposed_adjust_newer_effective_from = o_to
                    .and_then(|end| chrono::NaiveDate::parse_from_str(end, "%Y-%m-%d").ok())
                    .and_then(|d| {
                        let next = d + chrono::Duration::days(1);
                        let next_s = next.format("%Y-%m-%d").to_string();
                        if let Some(nt) = n_to {
                            (next_s.as_str() <= nt).then_some(next_s)
                        } else {
                            Some(next_s)
                        }
                    });
                conflicts.push(json!({
                    "employee_id": eid,
                    "employee_name": older.get("name").and_then(Value::as_str).unwrap_or(""),
                    "older": older,
                    "newer": newer,
                    "overlap_start": overlap_start,
                    "overlap_end": overlap_end,
                    "affected_draft_runs": draft_runs,
                    "affected_locked_runs": locked_runs,
                    "proposed_close_older_effective_to": proposed_close_older_effective_to,
                    "proposed_adjust_newer_effective_from": proposed_adjust_newer_effective_from,
                }));
            }
        }
    }
    Ok(conflicts)
}

pub async fn resolve_compensation_conflict(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    payload: &Value,
) -> Result<Value, AppError> {
    let older_id = payload
        .get("older_id")
        .and_then(Value::as_i64)
        .ok_or_else(|| AppError::BadRequest("older_id is required.".into()))?;
    let newer_id = payload
        .get("newer_id")
        .and_then(Value::as_i64)
        .ok_or_else(|| AppError::BadRequest("newer_id is required.".into()))?;
    let strategy = payload
        .get("strategy")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let reason = payload
        .get("reason")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if reason.is_empty() {
        return Err(AppError::BadRequest(
            "An audit reason is required to resolve a compensation conflict.".into(),
        ));
    }
    if older_id == newer_id {
        return Err(AppError::BadRequest(
            "older_id and newer_id must be distinct.".into(),
        ));
    }
    let older = crate::db::verify_child(db, org_id, "employee_compensation", older_id).await?;
    let newer = crate::db::verify_child(db, org_id, "employee_compensation", newer_id).await?;
    let o_emp = older.get("employee_id").and_then(Value::as_i64).unwrap_or(0);
    let n_emp = newer.get("employee_id").and_then(Value::as_i64).unwrap_or(0);
    if o_emp == 0 || o_emp != n_emp {
        return Err(AppError::BadRequest(
            "Both compensation agreements must belong to the same employee.".into(),
        ));
    }
    let o_from = older.get("effective_from").and_then(Value::as_str).unwrap_or("");
    let o_to = older.get("effective_to").and_then(Value::as_str).filter(|s| !s.is_empty());
    let n_from = newer.get("effective_from").and_then(Value::as_str).unwrap_or("");
    let n_to = newer.get("effective_to").and_then(Value::as_str).filter(|s| !s.is_empty());
    if !crate::db::workforce_policy::ranges_overlap(o_from, o_to, n_from, n_to) {
        return Err(AppError::Conflict(
            "These compensation agreements no longer overlap.".into(),
        ));
    }

    let mut uow = crate::db::uow::UnitOfWork::new(db, org_id);
    if let Some(uid) = user_id {
        uow = uow.with_user(uid);
    }
    match strategy {
        "CLOSE_OLDER" => {
            let n_from_d = crate::db::workforce_policy::parse_ymd(n_from, "effective_from")?;
            let new_end = (n_from_d - chrono::Duration::days(1))
                .format("%Y-%m-%d")
                .to_string();
            if new_end.as_str() < o_from {
                return Err(AppError::BadRequest(
                    "Cannot close older agreement before its own start date.".into(),
                ));
            }
            crate::db::workforce_policy::ensure_no_locked_payroll_overlap(
                db,
                org_id,
                Some(o_emp),
                n_from,
                o_to,
            )
            .await?;
            uow.add(
                "UPDATE employee_compensation SET effective_to = ?, updated_at = datetime('now') WHERE id = ? AND org_id = ?",
                vec![
                    LibsqlValue::Text(new_end),
                    LibsqlValue::Integer(older_id),
                    LibsqlValue::Integer(org_id),
                ],
            );
        }
        "ADJUST_NEWER" => {
            let o_to_s = o_to.ok_or_else(|| {
                AppError::BadRequest(
                    "Older agreement has no end date; cannot adjust newer start date past it."
                        .into(),
                )
            })?;
            let o_to_d = crate::db::workforce_policy::parse_ymd(o_to_s, "effective_to")?;
            let new_start = (o_to_d + chrono::Duration::days(1))
                .format("%Y-%m-%d")
                .to_string();
            if let Some(nt) = n_to
                && new_start.as_str() > nt
            {
                return Err(AppError::BadRequest(
                    "Adjusted start date would fall after the newer agreement's end date.".into(),
                ));
            }
            crate::db::workforce_policy::ensure_no_locked_payroll_overlap(
                db,
                org_id,
                Some(o_emp),
                n_from,
                Some(o_to_s),
            )
            .await?;
            uow.add(
                "UPDATE employee_compensation SET effective_from = ?, updated_at = datetime('now') WHERE id = ? AND org_id = ?",
                vec![
                    LibsqlValue::Text(new_start),
                    LibsqlValue::Integer(newer_id),
                    LibsqlValue::Integer(org_id),
                ],
            );
        }
        "ARCHIVE_OLDER" => {
            crate::db::workforce_policy::ensure_no_locked_payroll_overlap(
                db,
                org_id,
                Some(o_emp),
                o_from,
                o_to,
            )
            .await?;
            uow.add(
                "UPDATE employee_compensation SET status = 'CANCELLED', archived_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND org_id = ?",
                vec![LibsqlValue::Integer(older_id), LibsqlValue::Integer(org_id)],
            );
        }
        "ARCHIVE_NEWER" => {
            crate::db::workforce_policy::ensure_no_locked_payroll_overlap(
                db,
                org_id,
                Some(o_emp),
                n_from,
                n_to,
            )
            .await?;
            uow.add(
                "UPDATE employee_compensation SET status = 'CANCELLED', archived_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND org_id = ?",
                vec![LibsqlValue::Integer(newer_id), LibsqlValue::Integer(org_id)],
            );
        }
        _ => {
            return Err(AppError::BadRequest(
                "Invalid resolution strategy. Use CLOSE_OLDER, ADJUST_NEWER, ARCHIVE_OLDER, or ARCHIVE_NEWER.".into(),
            ));
        }
    }

    uow.event(
        "compensation.conflict_resolved",
        "employee_compensation",
        older_id,
        json!({
            "employee_id": o_emp,
            "older_id": older_id,
            "newer_id": newer_id,
            "strategy": strategy,
            "reason": reason,
            "user_id": user_id,
        }),
    );
    uow.commit().await?;

    Ok(json!({
        "resolved": true,
        "strategy": strategy,
        "older_id": older_id,
        "newer_id": newer_id,
    }))
}
