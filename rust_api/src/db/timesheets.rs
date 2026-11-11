use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

pub async fn list_by_org(
    db: &Connection,
    org_id: i64,
    employee_id: Option<i64>,
    project_id: Option<i64>,
    start_date: Option<String>,
    end_date: Option<String>,
    status: Option<String>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = r#"
        SELECT t.*, e.name AS employee_name, e.employee_code, e.worker_type,
             COALESCE(p.name, '') AS project_name
        FROM timesheets t
        JOIN employees e ON e.id = t.employee_id
        LEFT JOIN projects p ON p.id = t.project_id
        WHERE t.org_id = ?
    "#
    .to_string();

    let mut args = vec![LibsqlValue::Integer(org_id)];

    if let Some(emp_id) = employee_id {
        sql.push_str(" AND t.employee_id = ?");
        args.push(LibsqlValue::Integer(emp_id));
    }
    if let Some(proj_id) = project_id {
        sql.push_str(" AND t.project_id = ?");
        args.push(LibsqlValue::Integer(proj_id));
    }
    if let Some(start) = start_date {
        sql.push_str(" AND t.work_date >= ?");
        args.push(LibsqlValue::Text(start));
    }
    if let Some(end) = end_date {
        sql.push_str(" AND t.work_date <= ?");
        args.push(LibsqlValue::Text(end));
    }
    if let Some(st) = status {
        sql.push_str(" AND t.status = ?");
        args.push(LibsqlValue::Text(st));
    }

    sql.push_str(" ORDER BY t.work_date DESC, t.id DESC");

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(args).await?;
    let mut timesheets = Vec::new();

    while let Some(row) = rows.next().await? {
        let mut map = serde_json::Map::new();
        // Since we did `SELECT t.*` we know exactly what columns are returned before the extra JOIN columns.
        // Rather than mapping 30 fields manually in Phase 6, we implement a safer loop-based mapping for basic API struct mapping.

        let mut i = 0;

        map.insert(
            "id".to_string(),
            (*(row.get_value(i)?.as_integer().unwrap())).into(),
        );
        i += 1;
        map.insert(
            "org_id".to_string(),
            (*(row.get_value(i)?.as_integer().unwrap())).into(),
        );
        i += 1;
        map.insert(
            "employee_id".to_string(),
            (*(row.get_value(i)?.as_integer().unwrap())).into(),
        );
        i += 1;

        let proj_id = row.get_value(i)?;
        map.insert(
            "project_id".to_string(),
            if proj_id.is_null() {
                Value::Null
            } else {
                (*proj_id.as_integer().unwrap()).into()
            },
        );
        i += 1;

        map.insert(
            "work_date".to_string(),
            row.get_value(i)?.as_text().unwrap().to_string().into(),
        );
        i += 1;

        let start_t = row.get_value(i)?;
        map.insert(
            "start_time".to_string(),
            if start_t.is_null() {
                Value::Null
            } else {
                start_t.as_text().unwrap().to_string().into()
            },
        );
        i += 1;

        let end_t = row.get_value(i)?;
        map.insert(
            "end_time".to_string(),
            if end_t.is_null() {
                Value::Null
            } else {
                end_t.as_text().unwrap().to_string().into()
            },
        );
        i += 1;

        map.insert(
            "break_minutes".to_string(),
            (*(row.get_value(i)?.as_integer().unwrap())).into(),
        );
        i += 1;
        map.insert(
            "total_hours".to_string(),
            (*(row.get_value(i)?.as_real().unwrap())).into(),
        );
        i += 1;
        map.insert(
            "regular_hours".to_string(),
            (*(row.get_value(i)?.as_real().unwrap())).into(),
        );
        i += 1;
        map.insert(
            "overtime_hours".to_string(),
            (*(row.get_value(i)?.as_real().unwrap())).into(),
        );
        i += 1;
        map.insert(
            "is_billable".to_string(),
            (*(row.get_value(i)?.as_integer().unwrap())).into(),
        );
        i += 1;
        map.insert(
            "billing_category".to_string(),
            row.get_value(i)?.as_text().unwrap().to_string().into(),
        );
        i += 1;
        map.insert(
            "cost_rate_minor".to_string(),
            (*(row.get_value(i)?.as_integer().unwrap())).into(),
        );
        i += 1;
        map.insert(
            "cost_pay_type".to_string(),
            row.get_value(i)?.as_text().unwrap().to_string().into(),
        );
        i += 1;
        map.insert(
            "cost_overtime_rate_minor".to_string(),
            (*(row.get_value(i)?.as_integer().unwrap())).into(),
        );
        i += 1;
        map.insert(
            "billing_rate_minor".to_string(),
            (*(row.get_value(i)?.as_integer().unwrap())).into(),
        );
        i += 1;
        map.insert(
            "billing_overtime_rate_minor".to_string(),
            (*(row.get_value(i)?.as_integer().unwrap())).into(),
        );
        i += 1;
        map.insert(
            "cost_amount_minor".to_string(),
            (*(row.get_value(i)?.as_integer().unwrap())).into(),
        );
        i += 1;
        map.insert(
            "billable_amount_minor".to_string(),
            (*(row.get_value(i)?.as_integer().unwrap())).into(),
        );
        i += 1;
        map.insert(
            "notes".to_string(),
            row.get_value(i)?.as_text().unwrap().to_string().into(),
        );
        i += 1;
        map.insert(
            "location".to_string(),
            row.get_value(i)?.as_text().unwrap().to_string().into(),
        );
        i += 1;
        map.insert(
            "status".to_string(),
            row.get_value(i)?.as_text().unwrap().to_string().into(),
        );
        i += 1;

        let sub_at = row.get_value(i)?;
        map.insert(
            "submitted_at".to_string(),
            if sub_at.is_null() {
                Value::Null
            } else {
                sub_at.as_text().unwrap().to_string().into()
            },
        );
        i += 1;

        let sub_by = row.get_value(i)?;
        map.insert(
            "submitted_by_user_id".to_string(),
            if sub_by.is_null() {
                Value::Null
            } else {
                (*sub_by.as_integer().unwrap()).into()
            },
        );
        i += 1;

        let app_at = row.get_value(i)?;
        map.insert(
            "approved_at".to_string(),
            if app_at.is_null() {
                Value::Null
            } else {
                app_at.as_text().unwrap().to_string().into()
            },
        );
        i += 1;

        let app_by = row.get_value(i)?;
        map.insert(
            "approved_by_user_id".to_string(),
            if app_by.is_null() {
                Value::Null
            } else {
                (*app_by.as_integer().unwrap()).into()
            },
        );
        i += 1;

        map.insert(
            "rejection_reason".to_string(),
            row.get_value(i)?.as_text().unwrap().to_string().into(),
        );
        i += 1;

        let meta_json_str = row.get_value(i)?.as_text().unwrap().to_string();
        let meta_json: Value =
            serde_json::from_str(&meta_json_str).unwrap_or(serde_json::json!({}));
        map.insert("meta_json".to_string(), meta_json);
        i += 1;

        map.insert(
            "created_at".to_string(),
            row.get_value(i)?.as_text().unwrap().to_string().into(),
        );
        i += 1;
        map.insert(
            "updated_at".to_string(),
            row.get_value(i)?.as_text().unwrap().to_string().into(),
        );
        i += 1;

        // Joined fields
        map.insert(
            "employee_name".to_string(),
            row.get_value(i)?.as_text().unwrap().to_string().into(),
        );
        i += 1;

        let ec = row.get_value(i)?;
        map.insert(
            "employee_code".to_string(),
            if ec.is_null() {
                Value::Null
            } else {
                ec.as_text().unwrap().to_string().into()
            },
        );
        i += 1;

        let wt = row.get_value(i)?;
        map.insert(
            "worker_type".to_string(),
            if wt.is_null() {
                Value::Null
            } else {
                wt.as_text().unwrap().to_string().into()
            },
        );
        i += 1;

        map.insert(
            "project_name".to_string(),
            row.get_value(i)?.as_text().unwrap().to_string().into(),
        );

        timesheets.push(Value::Object(map));
    }

    Ok(timesheets)
}

pub async fn find_by_id(
    db: &Connection,
    org_id: i64,
    timesheet_id: i64,
) -> Result<Option<Value>, AppError> {
    let list = list_by_org(db, org_id, None, None, None, None, None).await?;
    let found = list
        .into_iter()
        .find(|t| t["id"] == serde_json::json!(timesheet_id));
    Ok(found)
}

pub async fn save_timesheet(
    db: &Connection,
    org_id: i64,
    payload: crate::routes::timesheets::TimesheetPayload,
    timesheet_id: Option<i64>,
    user_id: i64,
) -> Result<Value, AppError> {
    let meta_json_str = serde_json::to_string(&payload.meta_json).unwrap_or("{}".to_string());

    let mut args = vec![
        LibsqlValue::Integer(payload.employee_id),
        if let Some(pid) = payload.project_id {
            LibsqlValue::Integer(pid)
        } else {
            LibsqlValue::Null
        },
        LibsqlValue::Text(payload.work_date.clone()),
        if let Some(t) = payload.start_time {
            LibsqlValue::Text(t)
        } else {
            LibsqlValue::Null
        },
        if let Some(t) = payload.end_time {
            LibsqlValue::Text(t)
        } else {
            LibsqlValue::Null
        },
        LibsqlValue::Integer(payload.break_minutes.unwrap_or(0)),
        LibsqlValue::Real(payload.total_hours.unwrap_or(0.0)),
        LibsqlValue::Real(payload.regular_hours.unwrap_or(0.0)),
        LibsqlValue::Real(payload.overtime_hours.unwrap_or(0.0)),
        LibsqlValue::Integer(payload.is_billable.unwrap_or(1)),
        LibsqlValue::Text(
            payload
                .billing_category
                .unwrap_or_else(|| "standard".to_string()),
        ),
        LibsqlValue::Text(payload.notes.unwrap_or_default()),
        LibsqlValue::Text(payload.location.unwrap_or_default()),
        LibsqlValue::Text(payload.status.unwrap_or_else(|| "DRAFT".to_string())),
        LibsqlValue::Text(meta_json_str),
    ];

    let final_id;

    if let Some(id) = timesheet_id {
        args.push(LibsqlValue::Integer(id));
        args.push(LibsqlValue::Integer(org_id));
        let stmt = db.prepare(r#"
            UPDATE timesheets SET
                employee_id=?, project_id=?, work_date=?, start_time=?, end_time=?, break_minutes=?,
                total_hours=?, regular_hours=?, overtime_hours=?, is_billable=?, billing_category=?,
                notes=?, location=?, status=?, meta_json=?, updated_at=datetime('now')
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
            INSERT INTO timesheets (
                org_id, employee_id, project_id, work_date, start_time, end_time, break_minutes,
                total_hours, regular_hours, overtime_hours, is_billable, billing_category, notes,
                location, status, meta_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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

    let event_type = if timesheet_id.is_none() {
        "timesheet.created"
    } else {
        "timesheet.updated"
    };
    let uuid = uuid::Uuid::new_v4().to_string();
    let event_stmt = db.prepare("INSERT INTO events (id, org_id, created_by_user_id, event_type, entity_type, entity_id) VALUES (?, ?, ?, ?, ?, ?)").await?;
    event_stmt
        .query([
            LibsqlValue::Text(uuid),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text(event_type.to_string()),
            LibsqlValue::Text("timesheets".to_string()),
            LibsqlValue::Integer(final_id),
        ])
        .await?;

    let timesheet = find_by_id(db, org_id, final_id).await?;
    match timesheet {
        Some(data) => Ok(data),
        None => Err(AppError::Internal(
            "Failed to fetch back saved timesheet".to_string(),
        )),
    }
}

pub async fn delete_timesheet(
    db: &Connection,
    org_id: i64,
    timesheet_id: i64,
    user_id: i64,
) -> Result<(), AppError> {
    db.prepare("DELETE FROM timesheets WHERE org_id = ? AND id = ?")
        .await?
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(timesheet_id),
        ])
        .await?;

    let uuid = uuid::Uuid::new_v4().to_string();
    db.prepare("INSERT INTO events (id, org_id, created_by_user_id, event_type, entity_type, entity_id) VALUES (?, ?, ?, ?, ?, ?)")
        .await?.query([
            LibsqlValue::Text(uuid),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text("timesheet.deleted".to_string()),
            LibsqlValue::Text("timesheets".to_string()),
            LibsqlValue::Integer(timesheet_id),
        ]).await?;

    Ok(())
}
