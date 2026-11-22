use crate::db::{emit_event, row_to_json};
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
        projects.push(row_to_json(&row)?);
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
        Ok(Some(row_to_json(&row)?))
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
    // If updating, verify the project exists in this org (matching FastAPI verify_child)
    if let Some(id) = project_id
        && find_by_id(db, org_id, id).await?.is_none()
    {
        return Err(AppError::ResourceNotFound);
    }

    // If client_id is specified, verify it belongs to this org (matching FastAPI verify_child)
    if let Some(cid) = payload.client_id {
        let check_stmt = db
            .prepare("SELECT id FROM clients WHERE org_id = ? AND id = ?")
            .await?;
        let mut check_rows = check_stmt
            .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(cid)])
            .await?;
        if check_rows.next().await?.is_none() {
            return Err(AppError::ResourceNotFound);
        }
    }

    let meta_json_str =
        serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());

    let contract_value = payload.contract_value.unwrap_or(0.0);
    let contract_value_minor: i64 = (contract_value * 100.0).round() as i64;

    let args = vec![
        if let Some(cid) = payload.client_id {
            LibsqlValue::Integer(cid)
        } else {
            LibsqlValue::Null
        },
        LibsqlValue::Text(payload.name.clone()),
        LibsqlValue::Text(payload.tagline.clone().unwrap_or_default()),
        LibsqlValue::Real(contract_value),
        LibsqlValue::Integer(contract_value_minor),
        LibsqlValue::Text(
            payload
                .status
                .clone()
                .unwrap_or_else(|| "Active".to_string()),
        ),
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
        // Try update with contract_value_minor, fallback to legacy schema without it
        let update_full = "UPDATE projects SET client_id=?, name=?, tagline=?, contract_value=?, contract_value_minor=?, \
             status=?, start_date=?, end_date=?, meta_json=?, updated_at=datetime('now') \
             WHERE id=? AND org_id=? RETURNING id";
        let update_legacy = "UPDATE projects SET client_id=?, name=?, tagline=?, contract_value=?, \
             status=?, start_date=?, end_date=?, meta_json=?, updated_at=datetime('now') \
             WHERE id=? AND org_id=? RETURNING id";

        let mut full_args = args.clone();
        full_args.push(LibsqlValue::Integer(id));
        full_args.push(LibsqlValue::Integer(org_id));

        match db.prepare(update_full).await {
            Ok(stmt) => match stmt.query(full_args).await {
                Ok(_) => {
                    final_id = id;
                }
                Err(_) => {
                    let legacy_args = vec![
                        args[0].clone(),
                        args[1].clone(),
                        args[2].clone(),
                        args[3].clone(),
                        // skip args[4] (contract_value_minor)
                        args[5].clone(),
                        args[6].clone(),
                        args[7].clone(),
                        args[8].clone(),
                        LibsqlValue::Integer(id),
                        LibsqlValue::Integer(org_id),
                    ];
                    let stmt = db.prepare(update_legacy).await?;
                    stmt.query(legacy_args).await?;
                    final_id = id;
                }
            },
            Err(_) => {
                let legacy_args = vec![
                    args[0].clone(),
                    args[1].clone(),
                    args[2].clone(),
                    args[3].clone(),
                    // skip args[4] (contract_value_minor)
                    args[5].clone(),
                    args[6].clone(),
                    args[7].clone(),
                    args[8].clone(),
                    LibsqlValue::Integer(id),
                    LibsqlValue::Integer(org_id),
                ];
                let stmt = db.prepare(update_legacy).await?;
                stmt.query(legacy_args).await?;
                final_id = id;
            }
        }
    } else {
        let insert_full = "INSERT INTO projects (org_id, client_id, name, tagline, contract_value, contract_value_minor, \
             status, start_date, end_date, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id";
        let insert_legacy = "INSERT INTO projects (org_id, client_id, name, tagline, contract_value, \
             status, start_date, end_date, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id";

        let mut full_insert_args = vec![LibsqlValue::Integer(org_id)];
        full_insert_args.extend(args.clone());

        let mut rows = match db.prepare(insert_full).await {
            Ok(stmt) => match stmt.query(full_insert_args).await {
                Ok(r) => r,
                Err(_) => {
                    let legacy_insert_args = vec![
                        LibsqlValue::Integer(org_id),
                        args[0].clone(),
                        args[1].clone(),
                        args[2].clone(),
                        args[3].clone(),
                        // skip args[4] (contract_value_minor)
                        args[5].clone(),
                        args[6].clone(),
                        args[7].clone(),
                        args[8].clone(),
                    ];
                    let stmt = db.prepare(insert_legacy).await?;
                    stmt.query(legacy_insert_args).await?
                }
            },
            Err(_) => {
                let legacy_insert_args = vec![
                    LibsqlValue::Integer(org_id),
                    args[0].clone(),
                    args[1].clone(),
                    args[2].clone(),
                    args[3].clone(),
                    // skip args[4] (contract_value_minor)
                    args[5].clone(),
                    args[6].clone(),
                    args[7].clone(),
                    args[8].clone(),
                ];
                let stmt = db.prepare(insert_legacy).await?;
                stmt.query(legacy_insert_args).await?
            }
        };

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

    let event_type = if project_id.is_none() {
        "project.created"
    } else {
        "project.updated"
    };

    let event_payload = serde_json::json!({
        "name": payload.name,
        "contract_value": contract_value,
        "status": payload.status,
    });

    emit_event(
        db,
        org_id,
        event_type,
        "projects",
        final_id,
        Some(&event_payload),
        Some(user_id),
    )
    .await?;

    // Return saved mapping
    let project = find_by_id(db, org_id, final_id).await?;
    match project {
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
    // Verify project belongs to org_id before deleting anything (prevent cross-tenant data loss)
    if find_by_id(db, org_id, project_id).await?.is_none() {
        return Err(AppError::ResourceNotFound);
    }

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

    emit_event(
        db,
        org_id,
        "project.deleted",
        "projects",
        project_id,
        None,
        Some(user_id),
    )
    .await?;

    Ok(())
}

pub async fn portfolio_profitability_summary(
    _db: &Connection,
    _org_id: i64,
) -> Result<Value, AppError> {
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
