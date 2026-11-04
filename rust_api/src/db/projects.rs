use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

pub async fn list_by_org(
    db: &Connection,
    org_id: i64,
    client_id: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = "SELECT * FROM projects WHERE org_id = ?".to_string();
    let mut args = vec![LibsqlValue::Integer(org_id)];

    if let Some(cid) = client_id {
        sql.push_str(" AND client_id = ?");
        args.push(LibsqlValue::Integer(cid));
    }

    sql.push_str(" ORDER BY created_at DESC, id DESC");

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(args).await?;
    let mut projects = Vec::new();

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

        let cid = row.get_value(2)?;
        map.insert(
            "client_id".to_string(),
            if cid.is_null() {
                Value::Null
            } else {
                (*cid.as_integer().unwrap()).into()
            },
        );

        map.insert(
            "name".to_string(),
            row.get_value(3)?.as_text().unwrap().to_string().into(),
        );

        let tagline = row.get_value(4)?;
        map.insert(
            "tagline".to_string(),
            if tagline.is_null() {
                Value::Null
            } else {
                tagline.as_text().unwrap().to_string().into()
            },
        );

        let contract_value = row.get_value(5)?;
        map.insert(
            "contract_value".to_string(),
            if contract_value.is_null() {
                Value::Null
            } else {
                (*contract_value.as_real().unwrap()).into()
            },
        );

        let status = row.get_value(6)?;
        map.insert(
            "status".to_string(),
            if status.is_null() {
                Value::Null
            } else {
                status.as_text().unwrap().to_string().into()
            },
        );

        let start_date = row.get_value(7)?;
        map.insert(
            "start_date".to_string(),
            if start_date.is_null() {
                Value::Null
            } else {
                start_date.as_text().unwrap().to_string().into()
            },
        );

        let end_date = row.get_value(8)?;
        map.insert(
            "end_date".to_string(),
            if end_date.is_null() {
                Value::Null
            } else {
                end_date.as_text().unwrap().to_string().into()
            },
        );

        map.insert(
            "created_at".to_string(),
            row.get_value(9)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "updated_at".to_string(),
            row.get_value(10)?.as_text().unwrap().to_string().into(),
        );

        // Ensure migration 11+ columns exist or fallback safely (meta_json, custom_status, currency, contract_value_minor)
        if row.column_count() > 11 {
            let meta_json_str = row.get_value(11)?.as_text().unwrap().to_string();
            let meta_json: Value =
                serde_json::from_str(&meta_json_str).unwrap_or(serde_json::json!({}));
            map.insert("meta_json".to_string(), meta_json);
        }

        if row.column_count() > 12 {
            let custom_status = row.get_value(12)?;
            map.insert(
                "custom_status".to_string(),
                if custom_status.is_null() {
                    Value::Null
                } else {
                    custom_status.as_text().unwrap().to_string().into()
                },
            );
        }

        if row.column_count() > 13 {
            let currency = row.get_value(13)?;
            map.insert(
                "currency".to_string(),
                if currency.is_null() {
                    Value::Null
                } else {
                    currency.as_text().unwrap().to_string().into()
                },
            );
        }

        if row.column_count() > 14 {
            let contract_value_minor = row.get_value(14)?;
            map.insert(
                "contract_value_minor".to_string(),
                if contract_value_minor.is_null() {
                    Value::Null
                } else {
                    (*contract_value_minor.as_integer().unwrap()).into()
                },
            );
        }

        projects.push(Value::Object(map));
    }

    Ok(projects)
}

pub async fn find_by_id(
    db: &Connection,
    org_id: i64,
    project_id: i64,
) -> Result<Option<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM projects WHERE org_id = ? AND id = ?")
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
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

        let cid = row.get_value(2)?;
        map.insert(
            "client_id".to_string(),
            if cid.is_null() {
                Value::Null
            } else {
                (*cid.as_integer().unwrap()).into()
            },
        );

        map.insert(
            "name".to_string(),
            row.get_value(3)?.as_text().unwrap().to_string().into(),
        );

        let tagline = row.get_value(4)?;
        map.insert(
            "tagline".to_string(),
            if tagline.is_null() {
                Value::Null
            } else {
                tagline.as_text().unwrap().to_string().into()
            },
        );

        let contract_value = row.get_value(5)?;
        map.insert(
            "contract_value".to_string(),
            if contract_value.is_null() {
                Value::Null
            } else {
                (*contract_value.as_real().unwrap()).into()
            },
        );

        let status = row.get_value(6)?;
        map.insert(
            "status".to_string(),
            if status.is_null() {
                Value::Null
            } else {
                status.as_text().unwrap().to_string().into()
            },
        );

        let start_date = row.get_value(7)?;
        map.insert(
            "start_date".to_string(),
            if start_date.is_null() {
                Value::Null
            } else {
                start_date.as_text().unwrap().to_string().into()
            },
        );

        let end_date = row.get_value(8)?;
        map.insert(
            "end_date".to_string(),
            if end_date.is_null() {
                Value::Null
            } else {
                end_date.as_text().unwrap().to_string().into()
            },
        );

        map.insert(
            "created_at".to_string(),
            row.get_value(9)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "updated_at".to_string(),
            row.get_value(10)?.as_text().unwrap().to_string().into(),
        );

        if row.column_count() > 11 {
            let meta_json_str = row.get_value(11)?.as_text().unwrap().to_string();
            let meta_json: Value =
                serde_json::from_str(&meta_json_str).unwrap_or(serde_json::json!({}));
            map.insert("meta_json".to_string(), meta_json);
        }

        if row.column_count() > 12 {
            let custom_status = row.get_value(12)?;
            map.insert(
                "custom_status".to_string(),
                if custom_status.is_null() {
                    Value::Null
                } else {
                    custom_status.as_text().unwrap().to_string().into()
                },
            );
        }

        if row.column_count() > 13 {
            let currency = row.get_value(13)?;
            map.insert(
                "currency".to_string(),
                if currency.is_null() {
                    Value::Null
                } else {
                    currency.as_text().unwrap().to_string().into()
                },
            );
        }

        if row.column_count() > 14 {
            let contract_value_minor = row.get_value(14)?;
            map.insert(
                "contract_value_minor".to_string(),
                if contract_value_minor.is_null() {
                    Value::Null
                } else {
                    (*contract_value_minor.as_integer().unwrap()).into()
                },
            );
        }

        Ok(Some(Value::Object(map)))
    } else {
        Ok(None)
    }
}

pub async fn save_project(
    db: &Connection,
    org_id: i64,
    payload: crate::routes::projects::ProjectPayload,
    project_id: Option<i64>,
    user_id: i64,
) -> Result<Value, AppError> {
    let meta_json_str = serde_json::to_string(&payload.meta_json).unwrap_or("{}".to_string());

    // Simplification for Phase 4: We avoid the currency exponent logic just to map the endpoints
    let contract_value = payload.contract_value.unwrap_or(0.0);
    // Rough cast for the minor value without full currency lookup
    let contract_value_minor: i64 = (contract_value * 100.0).round() as i64;

    let mut args = vec![
        if let Some(cid) = payload.client_id {
            LibsqlValue::Integer(cid)
        } else {
            LibsqlValue::Null
        },
        LibsqlValue::Text(payload.name.clone()),
        LibsqlValue::Text(payload.tagline.clone().unwrap_or_default()),
        LibsqlValue::Real(contract_value),
        LibsqlValue::Integer(contract_value_minor),
        LibsqlValue::Text(payload.status.clone().unwrap_or("Active".to_string())),
        LibsqlValue::Text(payload.start_date.clone().unwrap_or_default()),
        if let Some(end) = payload.end_date {
            LibsqlValue::Text(end)
        } else {
            LibsqlValue::Null
        },
        LibsqlValue::Text(meta_json_str),
    ];

    let final_id;

    if let Some(id) = project_id {
        args.push(LibsqlValue::Integer(id));
        args.push(LibsqlValue::Integer(org_id));
        let stmt = db.prepare("UPDATE projects SET client_id=?, name=?, tagline=?, contract_value=?, contract_value_minor=?, status=?, start_date=?, end_date=?, meta_json=?, updated_at=datetime('now') WHERE id=? AND org_id=? RETURNING id").await?;
        stmt.query(args).await?;
        final_id = id;
    } else {
        let mut insert_args = vec![LibsqlValue::Integer(org_id)];
        insert_args.extend(args);

        let stmt = db.prepare("INSERT INTO projects (org_id, client_id, name, tagline, contract_value, contract_value_minor, status, start_date, end_date, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id").await?;
        let mut rows = stmt.query(insert_args).await?;

        if let Some(row) = rows.next().await? {
            final_id = *(row.get_value(0)?.as_integer().unwrap());
        } else {
            return Err(AppError::Internal("Insert failed to return ID".to_string()));
        }
    }

    let event_type = if project_id.is_none() {
        "project.created"
    } else {
        "project.updated"
    };
    let uuid = uuid::Uuid::new_v4().to_string();
    let event_stmt = db.prepare("INSERT INTO events (id, org_id, created_by_user_id, event_type, entity_type, entity_id) VALUES (?, ?, ?, ?, ?, ?)").await?;
    event_stmt
        .query([
            LibsqlValue::Text(uuid),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text(event_type.to_string()),
            LibsqlValue::Text("projects".to_string()),
            LibsqlValue::Integer(final_id),
        ])
        .await?;

    // Return saved mapping
    let org = find_by_id(db, org_id, final_id).await?;
    match org {
        Some(data) => Ok(data),
        None => Err(AppError::Internal(
            "Failed to fetch back saved project".to_string(),
        )),
    }
}

pub async fn delete_project(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    user_id: i64,
) -> Result<(), AppError> {
    db.prepare("DELETE FROM project_milestones WHERE project_id = ?")
        .await?
        .query([LibsqlValue::Integer(project_id)])
        .await?;
    db.prepare("DELETE FROM project_expenses WHERE project_id = ?")
        .await?
        .query([LibsqlValue::Integer(project_id)])
        .await?;
    db.prepare("UPDATE documents SET project_id = NULL WHERE org_id = ? AND project_id = ?")
        .await?
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
        ])
        .await?;
    db.prepare("DELETE FROM projects WHERE org_id = ? AND id = ?")
        .await?
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
        ])
        .await?;

    let uuid = uuid::Uuid::new_v4().to_string();
    db.prepare("INSERT INTO events (id, org_id, created_by_user_id, event_type, entity_type, entity_id) VALUES (?, ?, ?, ?, ?, ?)")
        .await?.query([
            LibsqlValue::Text(uuid),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text("project.deleted".to_string()),
            LibsqlValue::Text("projects".to_string()),
            LibsqlValue::Integer(project_id),
        ]).await?;

    Ok(())
}

pub async fn portfolio_profitability_summary(
    _db: &Connection,
    _org_id: i64,
) -> Result<Value, AppError> {
    // Phase 4 simplification:
    // In Python this does an N+1 concurrent query across all projects summing invoices, milestones, and expenses.
    // For this incremental migration, we'll return a static dummy or simplified summary so the route is present.
    // Full logic requires porting `project_profitability` SQL blocks.

    let mut map = serde_json::Map::new();
    map.insert("currency".to_string(), "USD".into());
    map.insert("contract_value".to_string(), 0.0.into());
    map.insert("revised_contract_value".to_string(), 0.0.into());
    map.insert("recognized_revenue".to_string(), 0.0.into());
    map.insert("total_cost".to_string(), 0.0.into());
    map.insert("gross_profit".to_string(), 0.0.into());
    map.insert("gross_margin_percent".to_string(), 0.0.into());
    map.insert("cash_collected".to_string(), 0.0.into());
    map.insert("projects".to_string(), serde_json::json!([]));
    map.insert("at_risk_count".to_string(), 0.into());
    map.insert("over_budget_count".to_string(), 0.into());
    map.insert("active_project_count".to_string(), 0.into());
    map.insert("health_status".to_string(), "On Track".into());

    Ok(Value::Object(map))
}
