use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

pub async fn list_by_project(db: &Connection, project_id: i64) -> Result<Vec<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM project_milestones WHERE project_id = ? ORDER BY id")
        .await?;
    let mut rows = stmt.query([LibsqlValue::Integer(project_id)]).await?;
    let mut milestones = Vec::new();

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
            "title".to_string(),
            row.get_value(2)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "billing_percentage".to_string(),
            (*(row.get_value(3)?.as_real().unwrap())).into(),
        );
        map.insert(
            "amount".to_string(),
            (*(row.get_value(4)?.as_real().unwrap())).into(),
        );
        map.insert(
            "status".to_string(),
            row.get_value(5)?.as_text().unwrap().to_string().into(),
        );

        let invoice_id = row.get_value(6)?;
        map.insert(
            "invoice_id".to_string(),
            if invoice_id.is_null() {
                Value::Null
            } else {
                (*invoice_id.as_integer().unwrap()).into()
            },
        );

        map.insert(
            "created_at".to_string(),
            row.get_value(7)?.as_text().unwrap().to_string().into(),
        );

        // Ensure migration columns exist
        if row.column_count() > 8 {
            let amount_minor = row.get_value(8)?;
            map.insert(
                "amount_minor".to_string(),
                if amount_minor.is_null() {
                    Value::Null
                } else {
                    (*amount_minor.as_integer().unwrap()).into()
                },
            );
        }

        if row.column_count() > 9 {
            let meta_json_str = row.get_value(9)?.as_text().unwrap().to_string();
            let meta_json: Value =
                serde_json::from_str(&meta_json_str).unwrap_or(serde_json::json!({}));
            map.insert("meta_json".to_string(), meta_json);
        }

        milestones.push(Value::Object(map));
    }

    Ok(milestones)
}

pub async fn find_by_id(
    db: &Connection,
    _org_id: i64,
    project_id: i64,
    milestone_id: i64,
) -> Result<Option<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM project_milestones WHERE project_id = ? AND id = ?")
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(project_id),
            LibsqlValue::Integer(milestone_id),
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
            "title".to_string(),
            row.get_value(2)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "billing_percentage".to_string(),
            (*(row.get_value(3)?.as_real().unwrap())).into(),
        );
        map.insert(
            "amount".to_string(),
            (*(row.get_value(4)?.as_real().unwrap())).into(),
        );
        map.insert(
            "status".to_string(),
            row.get_value(5)?.as_text().unwrap().to_string().into(),
        );

        let invoice_id = row.get_value(6)?;
        map.insert(
            "invoice_id".to_string(),
            if invoice_id.is_null() {
                Value::Null
            } else {
                (*invoice_id.as_integer().unwrap()).into()
            },
        );

        map.insert(
            "created_at".to_string(),
            row.get_value(7)?.as_text().unwrap().to_string().into(),
        );

        if row.column_count() > 8 {
            let amount_minor = row.get_value(8)?;
            map.insert(
                "amount_minor".to_string(),
                if amount_minor.is_null() {
                    Value::Null
                } else {
                    (*amount_minor.as_integer().unwrap()).into()
                },
            );
        }

        if row.column_count() > 9 {
            let meta_json_str = row.get_value(9)?.as_text().unwrap().to_string();
            let meta_json: Value =
                serde_json::from_str(&meta_json_str).unwrap_or(serde_json::json!({}));
            map.insert("meta_json".to_string(), meta_json);
        }

        Ok(Some(Value::Object(map)))
    } else {
        Ok(None)
    }
}

pub async fn save_milestone(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    payload: crate::routes::milestones::MilestonePayload,
    milestone_id: Option<i64>,
    user_id: i64,
) -> Result<Value, AppError> {
    let meta_json_str = serde_json::to_string(&payload.meta_json).unwrap_or("{}".to_string());

    let amount = payload.amount.unwrap_or(0.0);
    let amount_minor: i64 = (amount * 100.0).round() as i64;

    let mut args = vec![
        LibsqlValue::Text(payload.title.clone()),
        LibsqlValue::Real(payload.billing_percentage.unwrap_or(0.0)),
        LibsqlValue::Real(amount),
        LibsqlValue::Integer(amount_minor),
        LibsqlValue::Text(payload.status.clone().unwrap_or("Pending".to_string())),
        if let Some(inv_id) = payload.invoice_id {
            LibsqlValue::Integer(inv_id)
        } else {
            LibsqlValue::Null
        },
        LibsqlValue::Text(meta_json_str),
    ];

    let final_id;

    if let Some(id) = milestone_id {
        args.push(LibsqlValue::Integer(id));
        args.push(LibsqlValue::Integer(project_id));
        let stmt = db.prepare("UPDATE project_milestones SET title=?, billing_percentage=?, amount=?, amount_minor=?, status=?, invoice_id=?, meta_json=? WHERE id=? AND project_id=? RETURNING id").await?;
        stmt.query(args).await?;
        final_id = id;
    } else {
        let mut insert_args = vec![LibsqlValue::Integer(project_id)];
        insert_args.extend(args);

        let stmt = db.prepare("INSERT INTO project_milestones (project_id, title, billing_percentage, amount, amount_minor, status, invoice_id, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id").await?;
        let mut rows = stmt.query(insert_args).await?;

        if let Some(row) = rows.next().await? {
            final_id = *(row.get_value(0)?.as_integer().unwrap());
        } else {
            return Err(AppError::Internal("Insert failed to return ID".to_string()));
        }
    }

    let event_type = if milestone_id.is_none() {
        "milestone.created"
    } else {
        "milestone.updated"
    };
    let uuid = uuid::Uuid::new_v4().to_string();

    let payload_str = serde_json::json!({
        "project_id": project_id
    })
    .to_string();

    let event_stmt = db.prepare("INSERT INTO events (id, org_id, created_by_user_id, event_type, entity_type, entity_id, payload) VALUES (?, ?, ?, ?, ?, ?, ?)").await?;
    event_stmt
        .query([
            LibsqlValue::Text(uuid),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text(event_type.to_string()),
            LibsqlValue::Text("project_milestones".to_string()),
            LibsqlValue::Integer(final_id),
            LibsqlValue::Text(payload_str),
        ])
        .await?;

    let milestone = find_by_id(db, org_id, project_id, final_id).await?;
    match milestone {
        Some(data) => Ok(data),
        None => Err(AppError::Internal(
            "Failed to fetch back saved milestone".to_string(),
        )),
    }
}

pub async fn delete_milestone(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    milestone_id: i64,
    user_id: i64,
) -> Result<(), AppError> {
    db.prepare("DELETE FROM project_milestones WHERE id = ? AND project_id = ?")
        .await?
        .query([
            LibsqlValue::Integer(milestone_id),
            LibsqlValue::Integer(project_id),
        ])
        .await?;

    let uuid = uuid::Uuid::new_v4().to_string();
    db.prepare("INSERT INTO events (id, org_id, created_by_user_id, event_type, entity_type, entity_id) VALUES (?, ?, ?, ?, ?, ?)")
        .await?.query([
            LibsqlValue::Text(uuid),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text("milestone.deleted".to_string()),
            LibsqlValue::Text("project_milestones".to_string()),
            LibsqlValue::Integer(milestone_id),
        ]).await?;

    Ok(())
}
