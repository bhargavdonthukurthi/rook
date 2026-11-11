use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

pub async fn list_by_org(db: &Connection, org_id: i64) -> Result<Vec<Value>, AppError> {
    let stmt = db.prepare(r#"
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
    "#).await?;
    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;
    let mut employees = Vec::new();

    while let Some(row) = rows.next().await? {
        let mut map = serde_json::Map::new();

        map.insert(
            "id".to_string(),
            (*(row.get_value(0)?.as_integer().unwrap())).into(),
        );
        map.insert(
            "org_id".to_string(),
            (*(row.get_value(1)?.as_integer().unwrap())).into(),
        );
        map.insert(
            "name".to_string(),
            row.get_value(2)?.as_text().unwrap().to_string().into(),
        );

        let email = row.get_value(3)?;
        map.insert(
            "email".to_string(),
            if email.is_null() {
                Value::Null
            } else {
                email.as_text().unwrap().to_string().into()
            },
        );

        map.insert(
            "phone".to_string(),
            row.get_value(4)?.as_text().unwrap().to_string().into(),
        );

        let role = row.get_value(5)?;
        map.insert(
            "role".to_string(),
            if role.is_null() {
                Value::Null
            } else {
                role.as_text().unwrap().to_string().into()
            },
        );

        let department = row.get_value(6)?;
        map.insert(
            "department".to_string(),
            if department.is_null() {
                Value::Null
            } else {
                department.as_text().unwrap().to_string().into()
            },
        );

        // PII Encryption layer: Python decrypts this, but for phase 1 we just return it raw. We'll set salary to Null
        // since `can_view_compensation` check requires extra Python context we skip for now.
        map.insert("salary".to_string(), Value::Null);

        let joining_date = row.get_value(8)?;
        map.insert(
            "joining_date".to_string(),
            if joining_date.is_null() {
                Value::Null
            } else {
                joining_date.as_text().unwrap().to_string().into()
            },
        );

        let status = row.get_value(9)?;
        map.insert(
            "status".to_string(),
            if status.is_null() {
                Value::Null
            } else {
                status.as_text().unwrap().to_string().into()
            },
        );

        // Skip PII fields mapped by python vault
        map.insert("date_of_birth".to_string(), Value::Null);
        map.insert("nationality".to_string(), Value::Null);
        map.insert("national_id".to_string(), Value::Null);
        map.insert("passport_number".to_string(), Value::Null);
        map.insert("passport_expiry".to_string(), Value::Null);

        let meta_json_str = row.get_value(15)?.as_text().unwrap().to_string();
        let meta_json: Value =
            serde_json::from_str(&meta_json_str).unwrap_or(serde_json::json!({}));
        map.insert("meta_json".to_string(), meta_json);

        map.insert(
            "created_at".to_string(),
            row.get_value(16)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "updated_at".to_string(),
            row.get_value(17)?.as_text().unwrap().to_string().into(),
        );

        // Extra derived fields
        let manager_name = row.get_value(row.column_count() - 5)?;
        map.insert(
            "manager_name".to_string(),
            if manager_name.is_null() {
                Value::Null
            } else {
                manager_name.as_text().unwrap().to_string().into()
            },
        );

        let manager_role = row.get_value(row.column_count() - 4)?;
        map.insert(
            "manager_role".to_string(),
            if manager_role.is_null() {
                Value::Null
            } else {
                manager_role.as_text().unwrap().to_string().into()
            },
        );

        let docs_count = row.get_value(row.column_count() - 3)?;
        map.insert(
            "documents_count".to_string(),
            if docs_count.is_null() {
                Value::Null
            } else {
                (*docs_count.as_integer().unwrap()).into()
            },
        );

        let expiring_docs_count = row.get_value(row.column_count() - 2)?;
        map.insert(
            "expiring_docs_count".to_string(),
            if expiring_docs_count.is_null() {
                Value::Null
            } else {
                (*expiring_docs_count.as_integer().unwrap()).into()
            },
        );

        let direct_reports_count = row.get_value(row.column_count() - 1)?;
        map.insert(
            "direct_reports_count".to_string(),
            if direct_reports_count.is_null() {
                Value::Null
            } else {
                (*direct_reports_count.as_integer().unwrap()).into()
            },
        );

        employees.push(Value::Object(map));
    }

    Ok(employees)
}

pub async fn find_by_id(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
) -> Result<Option<Value>, AppError> {
    let stmt = db.prepare(r#"
        SELECT e.*,
            mgr.name AS manager_name,
            mgr.role AS manager_role,
            (SELECT COUNT(*) FROM employee_documents ed WHERE ed.org_id = e.org_id AND ed.employee_id = e.id) AS documents_count,
            (SELECT COUNT(*) FROM employee_documents ed WHERE ed.org_id = e.org_id AND ed.employee_id = e.id AND ed.expiry_date IS NOT NULL AND ed.expiry_date <= date('now', '+30 day')) AS expiring_docs_count,
            (SELECT COUNT(*) FROM employees r WHERE r.org_id = e.org_id AND r.manager_id = e.id) AS direct_reports_count
        FROM employees e
        LEFT JOIN employees mgr ON mgr.id = e.manager_id AND mgr.org_id = e.org_id
        WHERE e.org_id = ? AND e.id = ?
    "#).await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(employee_id),
        ])
        .await?;

    if let Some(row) = rows.next().await? {
        let mut map = serde_json::Map::new();
        map.insert(
            "id".to_string(),
            (*(row.get_value(0)?.as_integer().unwrap())).into(),
        );
        map.insert(
            "org_id".to_string(),
            (*(row.get_value(1)?.as_integer().unwrap())).into(),
        );
        map.insert(
            "name".to_string(),
            row.get_value(2)?.as_text().unwrap().to_string().into(),
        );

        let email = row.get_value(3)?;
        map.insert(
            "email".to_string(),
            if email.is_null() {
                Value::Null
            } else {
                email.as_text().unwrap().to_string().into()
            },
        );

        map.insert(
            "phone".to_string(),
            row.get_value(4)?.as_text().unwrap().to_string().into(),
        );

        let role = row.get_value(5)?;
        map.insert(
            "role".to_string(),
            if role.is_null() {
                Value::Null
            } else {
                role.as_text().unwrap().to_string().into()
            },
        );

        let department = row.get_value(6)?;
        map.insert(
            "department".to_string(),
            if department.is_null() {
                Value::Null
            } else {
                department.as_text().unwrap().to_string().into()
            },
        );

        map.insert("salary".to_string(), Value::Null); // Masked for Phase 1 port

        let joining_date = row.get_value(8)?;
        map.insert(
            "joining_date".to_string(),
            if joining_date.is_null() {
                Value::Null
            } else {
                joining_date.as_text().unwrap().to_string().into()
            },
        );

        let status = row.get_value(9)?;
        map.insert(
            "status".to_string(),
            if status.is_null() {
                Value::Null
            } else {
                status.as_text().unwrap().to_string().into()
            },
        );

        map.insert("date_of_birth".to_string(), Value::Null);
        map.insert("nationality".to_string(), Value::Null);
        map.insert("national_id".to_string(), Value::Null);
        map.insert("passport_number".to_string(), Value::Null);
        map.insert("passport_expiry".to_string(), Value::Null);

        let meta_json_str = row.get_value(15)?.as_text().unwrap().to_string();
        let meta_json: Value =
            serde_json::from_str(&meta_json_str).unwrap_or(serde_json::json!({}));
        map.insert("meta_json".to_string(), meta_json);

        map.insert(
            "created_at".to_string(),
            row.get_value(16)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "updated_at".to_string(),
            row.get_value(17)?.as_text().unwrap().to_string().into(),
        );

        // Extra derived fields
        let manager_name = row.get_value(row.column_count() - 5)?;
        map.insert(
            "manager_name".to_string(),
            if manager_name.is_null() {
                Value::Null
            } else {
                manager_name.as_text().unwrap().to_string().into()
            },
        );

        let manager_role = row.get_value(row.column_count() - 4)?;
        map.insert(
            "manager_role".to_string(),
            if manager_role.is_null() {
                Value::Null
            } else {
                manager_role.as_text().unwrap().to_string().into()
            },
        );

        let docs_count = row.get_value(row.column_count() - 3)?;
        map.insert(
            "documents_count".to_string(),
            if docs_count.is_null() {
                Value::Null
            } else {
                (*docs_count.as_integer().unwrap()).into()
            },
        );

        let expiring_docs_count = row.get_value(row.column_count() - 2)?;
        map.insert(
            "expiring_docs_count".to_string(),
            if expiring_docs_count.is_null() {
                Value::Null
            } else {
                (*expiring_docs_count.as_integer().unwrap()).into()
            },
        );

        let direct_reports_count = row.get_value(row.column_count() - 1)?;
        map.insert(
            "direct_reports_count".to_string(),
            if direct_reports_count.is_null() {
                Value::Null
            } else {
                (*direct_reports_count.as_integer().unwrap()).into()
            },
        );

        Ok(Some(Value::Object(map)))
    } else {
        Ok(None)
    }
}

pub async fn save_employee(
    db: &Connection,
    org_id: i64,
    payload: crate::routes::employees::EmployeePayload,
    employee_id: Option<i64>,
    user_id: i64,
) -> Result<Value, AppError> {
    // In Phase 5, we do a raw structural map without implementing Fernet Python encryption yet.
    // The Python `save_employee` also syncs name fields and generates a code, we replicate basics here.
    let meta_json_str = serde_json::to_string(&payload.meta_json).unwrap_or("{}".to_string());

    let first_name = payload.first_name.unwrap_or_default();
    let last_name = payload.last_name.unwrap_or_default();
    let mut name = payload.name.unwrap_or_default();
    if name.trim().is_empty() {
        name = format!("{} {}", first_name, last_name).trim().to_string();
        if name.is_empty() {
            name = "Employee".to_string();
        }
    }

    let mut args = vec![
        LibsqlValue::Text(name),
        if let Some(e) = payload.email {
            LibsqlValue::Text(e)
        } else {
            LibsqlValue::Null
        },
        LibsqlValue::Text(payload.phone.unwrap_or_default()),
        if let Some(r) = payload.role {
            LibsqlValue::Text(r)
        } else {
            LibsqlValue::Null
        },
        if let Some(d) = payload.department {
            LibsqlValue::Text(d)
        } else {
            LibsqlValue::Null
        },
        if let Some(j) = payload.joining_date {
            LibsqlValue::Text(j)
        } else {
            LibsqlValue::Null
        },
        LibsqlValue::Text(payload.status.unwrap_or_else(|| "Active".to_string())),
        LibsqlValue::Text(meta_json_str),
    ];

    let final_id;

    if let Some(id) = employee_id {
        args.push(LibsqlValue::Integer(id));
        args.push(LibsqlValue::Integer(org_id));
        let stmt = db.prepare(r#"
            UPDATE employees SET
                name=?, email=?, phone=?, role=?, department=?, joining_date=?, status=?, meta_json=?, updated_at=datetime('now')
            WHERE id=? AND org_id=? RETURNING id
        "#).await?;
        stmt.query(args).await?;
        final_id = id;
    } else {
        let mut insert_args = vec![LibsqlValue::Integer(org_id)];
        insert_args.extend(args);

        let stmt = db
            .prepare(
                r#"
            INSERT INTO employees (
                org_id, name, email, phone, role, department, joining_date, status, meta_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            RETURNING id
        "#,
            )
            .await?;
        let mut rows = stmt.query(insert_args).await?;

        if let Some(row) = rows.next().await? {
            final_id = *(row.get_value(0)?.as_integer().unwrap());
        } else {
            return Err(AppError::Internal("Insert failed to return ID".to_string()));
        }
    }

    let event_type = if employee_id.is_none() {
        "employee.created"
    } else {
        "employee.updated"
    };
    let uuid = uuid::Uuid::new_v4().to_string();
    let event_stmt = db.prepare("INSERT INTO events (id, org_id, created_by_user_id, event_type, entity_type, entity_id) VALUES (?, ?, ?, ?, ?, ?)").await?;
    event_stmt
        .query([
            LibsqlValue::Text(uuid),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text(event_type.to_string()),
            LibsqlValue::Text("employees".to_string()),
            LibsqlValue::Integer(final_id),
        ])
        .await?;

    let emp = find_by_id(db, org_id, final_id).await?;
    match emp {
        Some(data) => Ok(data),
        None => Err(AppError::Internal(
            "Failed to fetch back saved employee".to_string(),
        )),
    }
}

pub async fn delete_employee(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    user_id: i64,
) -> Result<(), AppError> {
    db.prepare("DELETE FROM employees WHERE org_id = ? AND id = ?")
        .await?
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(employee_id),
        ])
        .await?;

    let uuid = uuid::Uuid::new_v4().to_string();
    db.prepare("INSERT INTO events (id, org_id, created_by_user_id, event_type, entity_type, entity_id) VALUES (?, ?, ?, ?, ?, ?)")
        .await?.query([
            LibsqlValue::Text(uuid),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text("employee.deleted".to_string()),
            LibsqlValue::Text("employees".to_string()),
            LibsqlValue::Integer(employee_id),
        ]).await?;

    Ok(())
}
