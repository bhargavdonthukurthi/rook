use crate::db::{emit_event, row_to_json, verify_child};
use crate::error::AppError;
use chrono::NaiveDate;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;

const EXPIRY_WARNING_DAYS: i64 = 30;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ProjectAssignmentPayload {
    pub employee_id: i64,
    #[serde(default)]
    pub trade: String,
    pub start_date: String,
    #[serde(default)]
    pub end_date: Option<String>,
    #[serde(default)]
    pub contract_trade_rate_id: Option<i64>,
    #[serde(default)]
    pub cost_rate_override_minor: Option<i64>,
    #[serde(default)]
    pub billing_rate_override_minor: Option<i64>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub notes: String,
}

fn clean_opt_date(raw: Option<&str>, field_name: &str) -> Result<Option<String>, AppError> {
    let Some(val) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if val.len() != 10 || NaiveDate::parse_from_str(val, "%Y-%m-%d").is_err() {
        return Err(AppError::UnprocessableEntity(format!(
            "{field_name} must be a valid YYYY-MM-DD date"
        )));
    }
    Ok(Some(val.to_string()))
}

/// Evaluates `employee_documents` compliance alerts (ID, visa, insurance, site pass, etc.)
/// using the existing `derive_document_expiry_status` rule.
pub async fn collect_employee_expiry_warnings(
    db: &Connection,
    org_id: i64,
    employee_ids: &[i64],
) -> Result<HashMap<i64, Vec<Value>>, AppError> {
    let mut out: HashMap<i64, Vec<Value>> = HashMap::new();
    if employee_ids.is_empty() {
        return Ok(out);
    }

    let placeholders = employee_ids
        .iter()
        .map(|_| "?")
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!(
        "SELECT id, employee_id, document_type, title, document_number_masked, expiry_date, status
         FROM employee_documents
         WHERE org_id = ? AND archived_at IS NULL AND employee_id IN ({placeholders})
         ORDER BY expiry_date ASC, id ASC"
    );
    let stmt = db.prepare(&sql).await?;
    let mut args = vec![LibsqlValue::Integer(org_id)];
    for eid in employee_ids {
        args.push(LibsqlValue::Integer(*eid));
    }
    let mut rows = stmt.query(args).await?;
    while let Some(row) = rows.next().await? {
        let doc = row_to_json(&row)?;
        let eid = doc.get("employee_id").and_then(Value::as_i64).unwrap_or(0);
        let exp = doc.get("expiry_date").and_then(Value::as_str);
        let (temporal_status, is_expiring_soon, is_expired, days_remaining) =
            crate::db::employees::derive_document_expiry_status(exp, EXPIRY_WARNING_DAYS);
        if is_expiring_soon || is_expired {
            out.entry(eid).or_default().push(json!({
                "document_id": doc.get("id").and_then(Value::as_i64).unwrap_or(0),
                "document_type": doc.get("document_type").and_then(Value::as_str).unwrap_or(""),
                "title": doc.get("title").and_then(Value::as_str).unwrap_or(""),
                "document_number_masked": doc.get("document_number_masked").and_then(Value::as_str).unwrap_or(""),
                "expiry_date": exp,
                "temporal_status": temporal_status,
                "is_expiring_soon": is_expiring_soon,
                "is_expired": is_expired,
                "days_remaining": days_remaining,
            }));
        }
    }
    while rows.next().await?.is_some() {}
    Ok(out)
}

fn shape_assignment(row: &Value, warnings: &[Value], can_see_cost: bool) -> Value {
    let has_expired = warnings
        .iter()
        .any(|w| w.get("is_expired").and_then(Value::as_bool) == Some(true));
    let has_expiring = warnings
        .iter()
        .any(|w| w.get("is_expiring_soon").and_then(Value::as_bool) == Some(true));
    let mut obj = serde_json::Map::new();
    for (k, v) in row.as_object().into_iter().flatten() {
        if !can_see_cost && k == "cost_rate_override_minor" {
            continue;
        }
        obj.insert(k.clone(), v.clone());
    }
    obj.insert("expiry_warnings".to_string(), json!(warnings));
    obj.insert("has_expired_docs".to_string(), json!(has_expired));
    obj.insert("has_expiring_docs".to_string(), json!(has_expiring));
    Value::Object(obj)
}

pub async fn list_project_assignments(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    can_see_cost: bool,
) -> Result<Vec<Value>, AppError> {
    let _ = verify_child(db, org_id, "projects", project_id).await?;
    let stmt = db
        .prepare(
            "SELECT pa.*, e.name AS employee_name, COALESCE(e.employee_code, '') AS employee_code,
                    COALESCE(e.role, '') AS employee_role, COALESCE(e.status, 'Active') AS employee_status,
                    COALESCE(ctr.trade, '') AS rate_trade, COALESCE(ctr.billing_unit, '') AS rate_billing_unit,
                    ctr.normal_rate_minor AS rate_normal_minor
             FROM project_assignments pa
             JOIN employees e ON e.id = pa.employee_id AND e.org_id = pa.org_id
             LEFT JOIN contract_trade_rates ctr ON ctr.id = pa.contract_trade_rate_id AND ctr.org_id = pa.org_id
             WHERE pa.org_id = ? AND pa.project_id = ? AND pa.archived_at IS NULL
             ORDER BY pa.start_date DESC, pa.id DESC",
        )
        .await?;
    let mut rows = stmt.query([org_id, project_id]).await?;
    let mut raw_rows = Vec::new();
    let mut emp_ids = Vec::new();
    while let Some(row) = rows.next().await? {
        let val = row_to_json(&row)?;
        if let Some(eid) = val.get("employee_id").and_then(Value::as_i64)
            && !emp_ids.contains(&eid)
        {
            emp_ids.push(eid);
        }
        raw_rows.push(val);
    }
    while rows.next().await?.is_some() {}

    let warnings_map = collect_employee_expiry_warnings(db, org_id, &emp_ids).await?;
    let empty: Vec<Value> = Vec::new();
    Ok(raw_rows
        .iter()
        .map(|row| {
            let eid = row.get("employee_id").and_then(Value::as_i64).unwrap_or(0);
            let warnings = warnings_map.get(&eid).map(Vec::as_slice).unwrap_or(&empty);
            shape_assignment(row, warnings, can_see_cost)
        })
        .collect())
}

pub async fn get_project_assignment(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    assignment_id: i64,
    can_see_cost: bool,
) -> Result<Value, AppError> {
    let stmt = db
        .prepare(
            "SELECT pa.*, e.name AS employee_name, COALESCE(e.employee_code, '') AS employee_code,
                    COALESCE(e.role, '') AS employee_role, COALESCE(e.status, 'Active') AS employee_status,
                    COALESCE(ctr.trade, '') AS rate_trade, COALESCE(ctr.billing_unit, '') AS rate_billing_unit,
                    ctr.normal_rate_minor AS rate_normal_minor
             FROM project_assignments pa
             JOIN employees e ON e.id = pa.employee_id AND e.org_id = pa.org_id
             LEFT JOIN contract_trade_rates ctr ON ctr.id = pa.contract_trade_rate_id AND ctr.org_id = pa.org_id
             WHERE pa.org_id = ? AND pa.project_id = ? AND pa.id = ? AND pa.archived_at IS NULL",
        )
        .await?;
    let mut rows = stmt.query([org_id, project_id, assignment_id]).await?;
    let Some(row) = rows.next().await? else {
        return Err(AppError::ResourceNotFound);
    };
    let val = row_to_json(&row)?;
    while rows.next().await?.is_some() {}
    let eid = val.get("employee_id").and_then(Value::as_i64).unwrap_or(0);
    let warnings_map = collect_employee_expiry_warnings(db, org_id, &[eid]).await?;
    let warnings = warnings_map.get(&eid).map(Vec::as_slice).unwrap_or(&[]);
    Ok(shape_assignment(&val, warnings, can_see_cost))
}

pub async fn save_project_assignment(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    project_id: i64,
    assignment_id: Option<i64>,
    payload: ProjectAssignmentPayload,
    can_see_cost: bool,
) -> Result<Value, AppError> {
    let _ = verify_child(db, org_id, "projects", project_id).await?;
    let emp = verify_child(db, org_id, "employees", payload.employee_id).await?;
    if emp.get("status").and_then(Value::as_str) == Some("Archived") {
        return Err(AppError::Conflict(
            "Restore this employee before assigning them to a project.".to_string(),
        ));
    }

    let existing = if let Some(aid) = assignment_id {
        let ex = verify_child(db, org_id, "project_assignments", aid).await?;
        if ex.get("project_id").and_then(Value::as_i64) != Some(project_id)
            || ex.get("archived_at").is_some_and(|v| !v.is_null())
        {
            return Err(AppError::ResourceNotFound);
        }
        Some(ex)
    } else {
        None
    };

    let start_date = clean_opt_date(Some(payload.start_date.as_str()), "start_date")?
        .ok_or_else(|| AppError::UnprocessableEntity("start_date is required".to_string()))?;
    let end_date = clean_opt_date(payload.end_date.as_deref(), "end_date")?;
    if let Some(ed) = end_date.as_deref()
        && ed < start_date.as_str()
    {
        return Err(AppError::UnprocessableEntity(
            "end_date cannot be before start_date".to_string(),
        ));
    }

    if let Some(v) = payload.cost_rate_override_minor
        && v < 0
    {
        return Err(AppError::UnprocessableEntity(
            "cost_rate_override_minor cannot be negative".to_string(),
        ));
    }
    if let Some(v) = payload.billing_rate_override_minor
        && v < 0
    {
        return Err(AppError::UnprocessableEntity(
            "billing_rate_override_minor cannot be negative".to_string(),
        ));
    }

    let mut trade = payload.trade.trim().to_string();
    if let Some(ctr_id) = payload.contract_trade_rate_id {
        let rate_row = verify_child(db, org_id, "contract_trade_rates", ctr_id).await?;
        let ctr_contract_id = rate_row
            .get("contract_id")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let contract = verify_child(db, org_id, "contracts", ctr_contract_id).await?;
        if contract.get("project_id").and_then(Value::as_i64) != Some(project_id) {
            return Err(AppError::UnprocessableEntity(
                "Trade rate does not belong to this project's contract.".to_string(),
            ));
        }
        if trade.is_empty() {
            trade = rate_row
                .get("trade")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
        }
    }
    if trade.is_empty() {
        trade = emp
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
    }

    let status = payload
        .status
        .as_deref()
        .map(|s| s.trim().to_ascii_uppercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "ACTIVE".to_string());
    if !matches!(status.as_str(), "ACTIVE" | "COMPLETED" | "PAUSED") {
        return Err(AppError::UnprocessableEntity(
            "Assignment status must be ACTIVE, PAUSED, or COMPLETED".to_string(),
        ));
    }

    // Block overlapping date ranges for the same worker on the same project.
    let overlap_stmt = db
        .prepare(
            "SELECT id, start_date, COALESCE(end_date, '') AS end_date
             FROM project_assignments
             WHERE org_id = ?1 AND project_id = ?2 AND employee_id = ?3 AND archived_at IS NULL
               AND (?4 IS NULL OR id != ?4)
               AND start_date <= COALESCE(?5, '9999-12-31')
               AND COALESCE(end_date, '9999-12-31') >= ?6
             LIMIT 1",
        )
        .await?;
    let mut ov_rows = overlap_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
            LibsqlValue::Integer(payload.employee_id),
            assignment_id.map_or(LibsqlValue::Null, LibsqlValue::Integer),
            end_date
                .as_deref()
                .map(|s| LibsqlValue::Text(s.to_string()))
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(start_date.clone()),
        ])
        .await?;
    if let Some(ov) = ov_rows.next().await? {
        let ex_s = ov.get::<String>(1).unwrap_or_default();
        let ex_e = ov.get::<String>(2).unwrap_or_default();
        return Err(AppError::Conflict(format!(
            "Worker already has an overlapping assignment on this project ({ex_s} to {}).",
            if ex_e.is_empty() { "open" } else { &ex_e }
        )));
    }
    while ov_rows.next().await?.is_some() {}

    let effective_cost_override = if can_see_cost {
        payload.cost_rate_override_minor
    } else {
        existing
            .as_ref()
            .and_then(|e| e.get("cost_rate_override_minor"))
            .and_then(Value::as_i64)
    };

    let final_id = if let Some(aid) = assignment_id {
        db.execute(
            "UPDATE project_assignments
             SET employee_id = ?, trade = ?, start_date = ?, end_date = ?,
                 contract_trade_rate_id = ?, cost_rate_override_minor = ?,
                 billing_rate_override_minor = ?, status = ?, notes = ?,
                 updated_at = datetime('now')
             WHERE org_id = ? AND project_id = ? AND id = ? AND archived_at IS NULL",
            [
                LibsqlValue::Integer(payload.employee_id),
                LibsqlValue::Text(trade.clone()),
                LibsqlValue::Text(start_date.clone()),
                end_date
                    .as_ref()
                    .map(|s| LibsqlValue::Text(s.clone()))
                    .unwrap_or(LibsqlValue::Null),
                payload
                    .contract_trade_rate_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                effective_cost_override
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                payload
                    .billing_rate_override_minor
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(status.clone()),
                LibsqlValue::Text(payload.notes.trim().to_string()),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(project_id),
                LibsqlValue::Integer(aid),
            ],
        )
        .await?;
        emit_event(
            db,
            org_id,
            "project.assignment_updated",
            "project_assignments",
            aid,
            Some(&json!({
                "project_id": project_id,
                "employee_id": payload.employee_id,
                "trade": trade,
                "start_date": start_date,
                "end_date": end_date,
                "status": status,
            })),
            Some(user_id),
        )
        .await?;
        aid
    } else {
        let ins = db
            .prepare(
                "INSERT INTO project_assignments (
                    org_id, project_id, employee_id, trade, start_date, end_date,
                    contract_trade_rate_id, cost_rate_override_minor, billing_rate_override_minor,
                    status, notes, created_by_user_id
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
            )
            .await?;
        let mut irows = ins
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(project_id),
                LibsqlValue::Integer(payload.employee_id),
                LibsqlValue::Text(trade.clone()),
                LibsqlValue::Text(start_date.clone()),
                end_date
                    .as_ref()
                    .map(|s| LibsqlValue::Text(s.clone()))
                    .unwrap_or(LibsqlValue::Null),
                payload
                    .contract_trade_rate_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                effective_cost_override
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                payload
                    .billing_rate_override_minor
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(status.clone()),
                LibsqlValue::Text(payload.notes.trim().to_string()),
                LibsqlValue::Integer(user_id),
            ])
            .await?;
        let new_id = irows
            .next()
            .await?
            .and_then(|r| r.get::<i64>(0).ok())
            .unwrap_or(0);
        while irows.next().await?.is_some() {}
        emit_event(
            db,
            org_id,
            "project.assignment_created",
            "project_assignments",
            new_id,
            Some(&json!({
                "project_id": project_id,
                "employee_id": payload.employee_id,
                "trade": trade,
                "start_date": start_date,
                "end_date": end_date,
                "status": status,
            })),
            Some(user_id),
        )
        .await?;
        new_id
    };

    get_project_assignment(db, org_id, project_id, final_id, can_see_cost).await
}

pub async fn archive_project_assignment(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    project_id: i64,
    assignment_id: i64,
) -> Result<(), AppError> {
    let existing = verify_child(db, org_id, "project_assignments", assignment_id).await?;
    if existing.get("project_id").and_then(Value::as_i64) != Some(project_id)
        || existing.get("archived_at").is_some_and(|v| !v.is_null())
    {
        return Err(AppError::ResourceNotFound);
    }
    db.execute(
        "UPDATE project_assignments SET archived_at = datetime('now'), updated_at = datetime('now')
         WHERE org_id = ? AND project_id = ? AND id = ? AND archived_at IS NULL",
        [org_id, project_id, assignment_id],
    )
    .await?;
    emit_event(
        db,
        org_id,
        "project.assignment_archived",
        "project_assignments",
        assignment_id,
        Some(&json!({ "project_id": project_id })),
        Some(user_id),
    )
    .await?;
    Ok(())
}

/// Resolves the active `project_assignments` row for a worker on a project/date.
pub async fn find_active_assignment_for_worker(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    employee_id: i64,
    work_date: &str,
    explicit_assignment_id: Option<i64>,
) -> Result<Option<Value>, AppError> {
    let mut has_table = false;
    let tstmt = db
        .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_assignments'",
        )
        .await?;
    let mut trows = tstmt.query(()).await?;
    if trows.next().await?.is_some() {
        has_table = true;
    }
    while trows.next().await?.is_some() {}
    if !has_table {
        return Ok(None);
    }

    if let Some(aid) = explicit_assignment_id {
        let ex = verify_child(db, org_id, "project_assignments", aid).await?;
        if ex.get("project_id").and_then(Value::as_i64) != Some(project_id)
            || ex.get("employee_id").and_then(Value::as_i64) != Some(employee_id)
            || ex.get("archived_at").is_some_and(|v| !v.is_null())
        {
            return Err(AppError::UnprocessableEntity(
                "Selected project assignment does not match this project and worker.".to_string(),
            ));
        }
        return Ok(Some(ex));
    }

    let stmt = db
        .prepare(
            "SELECT * FROM project_assignments
             WHERE org_id = ?1 AND project_id = ?2 AND employee_id = ?3 AND archived_at IS NULL
               AND start_date <= ?4 AND COALESCE(end_date, '9999-12-31') >= ?4
             ORDER BY CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END, id DESC
             LIMIT 1",
        )
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
            LibsqlValue::Integer(employee_id),
            LibsqlValue::Text(work_date.to_string()),
        ])
        .await?;
    let found = match rows.next().await? {
        Some(row) => Some(row_to_json(&row)?),
        None => None,
    };
    while rows.next().await?.is_some() {}
    Ok(found)
}
