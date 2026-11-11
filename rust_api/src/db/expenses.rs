use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

pub async fn list_by_project(db: &Connection, project_id: i64) -> Result<Vec<Value>, AppError> {
    let stmt = db.prepare("SELECT * FROM project_expenses WHERE project_id = ? ORDER BY date_logged DESC, id DESC").await?;
    let mut rows = stmt.query([LibsqlValue::Integer(project_id)]).await?;
    let mut expenses = Vec::new();

    while let Some(row) = rows.next().await? {
        let mut map = serde_json::Map::new();

        map.insert(
            "id".to_string(),
            (*(row.get_value(0)?.as_integer().unwrap())).into(),
        );
        map.insert(
            "project_id".to_string(),
            (*(row.get_value(1)?.as_integer().unwrap())).into(),
        );
        map.insert(
            "type".to_string(),
            row.get_value(2)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "description".to_string(),
            row.get_value(3)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "amount".to_string(),
            (*(row.get_value(4)?.as_real().unwrap())).into(),
        );
        map.insert(
            "date_logged".to_string(),
            row.get_value(5)?.as_text().unwrap().to_string().into(),
        );

        // Ensure migration columns exist
        if row.column_count() > 6 {
            let amount_minor = row.get_value(6)?;
            map.insert(
                "amount_minor".to_string(),
                if amount_minor.is_null() {
                    Value::Null
                } else {
                    (*amount_minor.as_integer().unwrap()).into()
                },
            );
        }

        if row.column_count() > 7 {
            let meta_json_str = row.get_value(7)?.as_text().unwrap().to_string();
            let meta_json: Value =
                serde_json::from_str(&meta_json_str).unwrap_or(serde_json::json!({}));
            map.insert("meta_json".to_string(), meta_json);
        }

        expenses.push(Value::Object(map));
    }

    Ok(expenses)
}

pub async fn find_by_id(
    db: &Connection,
    _org_id: i64,
    project_id: i64,
    expense_id: i64,
) -> Result<Option<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM project_expenses WHERE project_id = ? AND id = ?")
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(project_id),
            LibsqlValue::Integer(expense_id),
        ])
        .await?;

    if let Some(row) = rows.next().await? {
        let mut map = serde_json::Map::new();
        map.insert(
            "id".to_string(),
            (*(row.get_value(0)?.as_integer().unwrap())).into(),
        );
        map.insert(
            "project_id".to_string(),
            (*(row.get_value(1)?.as_integer().unwrap())).into(),
        );
        map.insert(
            "type".to_string(),
            row.get_value(2)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "description".to_string(),
            row.get_value(3)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "amount".to_string(),
            (*(row.get_value(4)?.as_real().unwrap())).into(),
        );
        map.insert(
            "date_logged".to_string(),
            row.get_value(5)?.as_text().unwrap().to_string().into(),
        );

        if row.column_count() > 6 {
            let amount_minor = row.get_value(6)?;
            map.insert(
                "amount_minor".to_string(),
                if amount_minor.is_null() {
                    Value::Null
                } else {
                    (*amount_minor.as_integer().unwrap()).into()
                },
            );
        }

        if row.column_count() > 7 {
            let meta_json_str = row.get_value(7)?.as_text().unwrap().to_string();
            let meta_json: Value =
                serde_json::from_str(&meta_json_str).unwrap_or(serde_json::json!({}));
            map.insert("meta_json".to_string(), meta_json);
        }

        Ok(Some(Value::Object(map)))
    } else {
        Ok(None)
    }
}

pub async fn save_expense(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    payload: crate::routes::expenses::ExpensePayload,
    expense_id: Option<i64>,
    user_id: i64,
) -> Result<Value, AppError> {
    let meta_json_str = serde_json::to_string(&payload.meta_json).unwrap_or("{}".to_string());

    let amount = payload.amount.unwrap_or(0.0);
    let amount_minor: i64 = (amount * 100.0).round() as i64;

    let mut args = vec![
        LibsqlValue::Text(payload.r#type.clone().unwrap_or("Labor".to_string())),
        LibsqlValue::Text(payload.description.clone()),
        LibsqlValue::Real(amount),
        LibsqlValue::Integer(amount_minor),
        LibsqlValue::Text(payload.date_logged.clone()),
        LibsqlValue::Text(meta_json_str),
    ];

    let final_id;

    if let Some(id) = expense_id {
        args.push(LibsqlValue::Integer(id));
        args.push(LibsqlValue::Integer(project_id));
        let stmt = db.prepare("UPDATE project_expenses SET type=?, description=?, amount=?, amount_minor=?, date_logged=?, meta_json=? WHERE id=? AND project_id=? RETURNING id").await?;
        stmt.query(args).await?;
        final_id = id;
    } else {
        let mut insert_args = vec![LibsqlValue::Integer(project_id)];
        insert_args.extend(args);

        let stmt = db.prepare("INSERT INTO project_expenses (project_id, type, description, amount, amount_minor, date_logged, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id").await?;
        let mut rows = stmt.query(insert_args).await?;

        if let Some(row) = rows.next().await? {
            final_id = *(row.get_value(0)?.as_integer().unwrap());
        } else {
            return Err(AppError::Internal("Insert failed to return ID".to_string()));
        }
    }

    let event_type = if expense_id.is_none() {
        "expense.created"
    } else {
        "expense.updated"
    };
    let uuid = uuid::Uuid::new_v4().to_string();

    // Minimal JSON payload matching Python
    // payload={"project_id": project_id, "amount": amount, "amount_minor": amount_minor}
    let payload_str = serde_json::json!({
        "project_id": project_id,
        "amount": amount,
        "amount_minor": amount_minor
    })
    .to_string();

    let event_stmt = db.prepare("INSERT INTO events (id, org_id, created_by_user_id, event_type, entity_type, entity_id, payload) VALUES (?, ?, ?, ?, ?, ?, ?)").await?;
    event_stmt
        .query([
            LibsqlValue::Text(uuid),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text(event_type.to_string()),
            LibsqlValue::Text("project_expenses".to_string()),
            LibsqlValue::Integer(final_id),
            LibsqlValue::Text(payload_str),
        ])
        .await?;

    let expense = find_by_id(db, org_id, project_id, final_id).await?;
    match expense {
        Some(data) => Ok(data),
        None => Err(AppError::Internal(
            "Failed to fetch back saved expense".to_string(),
        )),
    }
}

pub async fn delete_expense(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    expense_id: i64,
    user_id: i64,
) -> Result<(), AppError> {
    db.prepare("DELETE FROM project_expenses WHERE id = ? AND project_id = ?")
        .await?
        .query([
            LibsqlValue::Integer(expense_id),
            LibsqlValue::Integer(project_id),
        ])
        .await?;

    let uuid = uuid::Uuid::new_v4().to_string();
    db.prepare("INSERT INTO events (id, org_id, created_by_user_id, event_type, entity_type, entity_id) VALUES (?, ?, ?, ?, ?, ?)")
        .await?.query([
            LibsqlValue::Text(uuid),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text("expense.deleted".to_string()),
            LibsqlValue::Text("project_expenses".to_string()),
            LibsqlValue::Integer(expense_id),
        ]).await?;

    Ok(())
}
