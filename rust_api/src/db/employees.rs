use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[allow(dead_code)]
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct EmployeePayload {
    pub name: String,
    pub email: Option<String>,
    #[serde(default)]
    pub phone: String,
    pub role: Option<String>,
    pub department: Option<String>,
    pub salary: Option<f64>,
    pub joining_date: Option<String>,
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default)]
    pub meta_json: Value,
}

#[allow(dead_code)]
fn default_status() -> String {
    "Active".to_string()
}

pub async fn list_by_org(db: &Connection, org_id: i64) -> Result<Vec<Value>, AppError> {
    let full_query = r#"
        SELECT e.*,
            mgr.name AS manager_name,
            mgr.role AS manager_role,
            (SELECT COUNT(*) FROM employee_documents ed WHERE ed.org_id = e.org_id AND ed.employee_id = e.id) AS documents_count,
            (SELECT COUNT(*) FROM employee_documents ed WHERE ed.org_id = e.org_id AND ed.employee_id = e.id AND ed.expiry_date IS NOT NULL AND ed.expiry_date <= date('now', '+30 day')) AS expiring_docs_count,
            (SELECT COUNT(*) FROM employees r WHERE r.org_id = e.org_id AND r.manager_id = e.id) AS direct_reports_count
        FROM employees e
        LEFT JOIN employees mgr ON mgr.id = e.manager_id AND mgr.org_id = e.org_id
        WHERE e.org_id = ?
        ORDER BY e.created_at DESC, e.id DESC
    "#;

    let fallback_query = r#"
        SELECT e.*,
            mgr.name AS manager_name,
            mgr.role AS manager_role,
            0 AS documents_count,
            0 AS expiring_docs_count,
            (SELECT COUNT(*) FROM employees r WHERE r.org_id = e.org_id AND r.manager_id = e.id) AS direct_reports_count
        FROM employees e
        LEFT JOIN employees mgr ON mgr.id = e.manager_id AND mgr.org_id = e.org_id
        WHERE e.org_id = ?
        ORDER BY e.created_at DESC, e.id DESC
    "#;

    let mut rows = match db.prepare(full_query).await {
        Ok(stmt) => match stmt.query([LibsqlValue::Integer(org_id)]).await {
            Ok(r) => r,
            Err(_) => {
                let fallback_stmt = db.prepare(fallback_query).await?;
                fallback_stmt.query([LibsqlValue::Integer(org_id)]).await?
            }
        },
        Err(_) => {
            let fallback_stmt = db.prepare(fallback_query).await?;
            fallback_stmt.query([LibsqlValue::Integer(org_id)]).await?
        }
    };

    let mut employees = Vec::new();

    while let Some(row) = rows.next().await? {
        employees.push(row_to_json(&row)?);
    }

    Ok(employees)
}

#[allow(dead_code)]
pub async fn find_by_id(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
) -> Result<Option<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM employees WHERE org_id = ? AND id = ?")
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(employee_id),
        ])
        .await?;

    if let Some(row) = rows.next().await? {
        Ok(Some(row_to_json(&row)?))
    } else {
        Ok(None)
    }
}

#[allow(dead_code)]
pub async fn save_employee(
    db: &Connection,
    org_id: i64,
    payload: EmployeePayload,
    employee_id: Option<i64>,
    user_id: i64,
) -> Result<Value, AppError> {
    let meta_json_str =
        serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());
    let email_val = match payload.email {
        Some(e) => LibsqlValue::Text(e),
        None => LibsqlValue::Null,
    };
    let role_val = match payload.role {
        Some(r) => LibsqlValue::Text(r),
        None => LibsqlValue::Null,
    };
    let dept_val = match payload.department {
        Some(d) => LibsqlValue::Text(d),
        None => LibsqlValue::Null,
    };
    let salary_val = match payload.salary {
        Some(s) => LibsqlValue::Real(s),
        None => LibsqlValue::Null,
    };
    let joining_val = match payload.joining_date {
        Some(j) => LibsqlValue::Text(j),
        None => LibsqlValue::Null,
    };

    let final_id;

    if let Some(id) = employee_id {
        if find_by_id(db, org_id, id).await?.is_none() {
            return Err(AppError::ResourceNotFound);
        }

        let stmt = db
            .prepare(
                "UPDATE employees SET name=?, email=?, phone=?, role=?, department=?, salary=?, \
                 joining_date=?, status=?, meta_json=?, updated_at=datetime('now') \
                 WHERE org_id=? AND id=? RETURNING id",
            )
            .await?;
        let mut rows = stmt
            .query([
                LibsqlValue::Text(payload.name.clone()),
                email_val,
                LibsqlValue::Text(payload.phone.clone()),
                role_val,
                dept_val,
                salary_val,
                joining_val,
                LibsqlValue::Text(payload.status.clone()),
                LibsqlValue::Text(meta_json_str),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(id),
            ])
            .await?;

        if let Some(row) = rows.next().await? {
            let row_json = row_to_json(&row)?;
            final_id = row_json.get("id").and_then(|v| v.as_i64()).unwrap_or(id);
        } else {
            final_id = id;
        }
    } else {
        let stmt = db
            .prepare(
                "INSERT INTO employees (org_id, name, email, phone, role, department, salary, joining_date, status, meta_json) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
            )
            .await?;
        let mut rows = stmt
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(payload.name.clone()),
                email_val,
                LibsqlValue::Text(payload.phone.clone()),
                role_val,
                dept_val,
                salary_val,
                joining_val,
                LibsqlValue::Text(payload.status.clone()),
                LibsqlValue::Text(meta_json_str),
            ])
            .await?;

        if let Some(row) = rows.next().await? {
            let row_json = row_to_json(&row)?;
            final_id = row_json
                .get("id")
                .and_then(|v| v.as_i64())
                .ok_or_else(|| AppError::Internal("Insert failed to return ID".to_string()))?;
        } else {
            return Err(AppError::Internal("Insert failed to return ID".to_string()));
        }
    }

    let event_type = if employee_id.is_none() {
        "employee.created"
    } else {
        "employee.updated"
    };

    let event_payload = serde_json::json!({
        "name": payload.name,
        "status": payload.status,
    });

    emit_event(
        db,
        org_id,
        event_type,
        "employees",
        final_id,
        Some(&event_payload),
        Some(user_id),
    )
    .await?;

    match find_by_id(db, org_id, final_id).await? {
        Some(emp) => Ok(emp),
        None => Err(AppError::Internal(
            "Failed to read back saved employee".to_string(),
        )),
    }
}

#[allow(dead_code)]
pub async fn delete_employee(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    user_id: i64,
) -> Result<(), AppError> {
    if find_by_id(db, org_id, employee_id).await?.is_none() {
        return Err(AppError::ResourceNotFound);
    }

    let stmt = db
        .prepare("DELETE FROM employees WHERE org_id = ? AND id = ?")
        .await?;
    stmt.query([
        LibsqlValue::Integer(org_id),
        LibsqlValue::Integer(employee_id),
    ])
    .await?;

    emit_event(
        db,
        org_id,
        "employee.deleted",
        "employees",
        employee_id,
        None,
        Some(user_id),
    )
    .await?;

    Ok(())
}
