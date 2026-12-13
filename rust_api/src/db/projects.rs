use crate::db::documents::{currency_exponent, from_minor, to_minor};
use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

pub async fn list_by_org(
    db: &Connection,
    org_id: i64,
    client_id: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    list_by_org_paginated(db, org_id, client_id, None, None).await
}

pub async fn list_by_org_paginated(
    db: &Connection,
    org_id: i64,
    client_id: Option<i64>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = "SELECT * FROM projects WHERE org_id = ?".to_string();
    let mut args = vec![LibsqlValue::Integer(org_id)];

    if let Some(cid) = client_id {
        sql.push_str(" AND client_id = ?");
        args.push(LibsqlValue::Integer(cid));
    }

    sql.push_str(" ORDER BY created_at DESC, id DESC");
    crate::db::append_pagination(&mut sql, &mut args, limit, offset);

    let mut rows = db.query(&sql, args).await?;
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
    let mut rows = db
        .query(
            "SELECT * FROM projects WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(project_id),
            ],
        )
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
    if let Some(id) = project_id {
        let project = find_by_id(db, org_id, id)
            .await?
            .ok_or(AppError::ResourceNotFound)?;
        if project
            .get("archived_at")
            .is_some_and(|value| !value.is_null())
        {
            return Err(AppError::Conflict(
                "Restore this project before editing it.".into(),
            ));
        }
    }

    // If client_id is specified, verify it belongs to this org (matching FastAPI verify_child)
    if let Some(cid) = payload.client_id {
        let check_stmt = db
            .prepare("SELECT id, archived_at FROM clients WHERE org_id = ? AND id = ?")
            .await?;
        let mut check_rows = check_stmt
            .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(cid)])
            .await?;
        let client_row = check_rows.next().await?.ok_or(AppError::ResourceNotFound)?;
        let archived: Option<String> = client_row.get(1)?;
        if archived.is_some() {
            let existing_client = if let Some(id) = project_id {
                find_by_id(db, org_id, id)
                    .await?
                    .and_then(|project| project.get("client_id").and_then(Value::as_i64))
            } else {
                None
            };
            if existing_client != Some(cid) {
                return Err(AppError::Conflict(
                    "Restore this client before assigning it to a project.".into(),
                ));
            }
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
             WHERE id=? AND org_id=?";
        let update_legacy = "UPDATE projects SET client_id=?, name=?, tagline=?, contract_value=?, \
             status=?, start_date=?, end_date=?, meta_json=?, updated_at=datetime('now') \
             WHERE id=? AND org_id=?";

        let mut full_args = args.clone();
        full_args.push(LibsqlValue::Integer(id));
        full_args.push(LibsqlValue::Integer(org_id));

        match db.execute(update_full, full_args).await {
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
                db.execute(update_legacy, legacy_args).await?;
                final_id = id;
            }
        }
    } else {
        let insert_full = "INSERT INTO projects (org_id, client_id, name, tagline, contract_value, contract_value_minor, \
             status, start_date, end_date, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
        let insert_legacy = "INSERT INTO projects (org_id, client_id, name, tagline, contract_value, \
             status, start_date, end_date, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)";

        let mut full_insert_args = vec![LibsqlValue::Integer(org_id)];
        full_insert_args.extend(args.clone());

        match db.execute(insert_full, full_insert_args).await {
            Ok(_) => {}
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
                db.execute(insert_legacy, legacy_insert_args).await?;
            }
        };

        final_id = db.last_insert_rowid();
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
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let project = find_by_id(&tx, org_id, project_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if project.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::BadRequest(
            "Archive this project before deleting it.".into(),
        ));
    }
    if crate::db::references::has_references(
        &tx,
        org_id,
        project_id,
        &["project_id"],
        &["worker_budget_pending"],
    )
    .await?
    {
        return Err(AppError::Conflict("This project has linked records and cannot be deleted. Keep it archived to preserve its history.".into()));
    }
    tx.execute(
        "DELETE FROM projects WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
        ],
    )
    .await?;

    emit_event(
        &tx,
        org_id,
        "project.deleted",
        "projects",
        project_id,
        None,
        Some(user_id),
    )
    .await?;
    tx.commit().await?;

    Ok(())
}

pub async fn set_project_archived(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    user_id: i64,
    archived: bool,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let changed = tx.execute(
        if archived { "UPDATE projects SET archived_at = datetime('now'), updated_at = datetime('now') WHERE org_id = ? AND id = ? AND archived_at IS NULL" }
        else { "UPDATE projects SET archived_at = NULL, updated_at = datetime('now') WHERE org_id = ? AND id = ? AND archived_at IS NOT NULL" },
        [org_id, project_id],
    ).await?;
    if changed != 1 {
        return Err(AppError::Conflict(
            "Project not found or already in the requested state.".into(),
        ));
    }
    emit_event(
        &tx,
        org_id,
        if archived {
            "project.archived"
        } else {
            "project.restored"
        },
        "projects",
        project_id,
        None,
        Some(user_id),
    )
    .await?;
    tx.commit().await?;
    find_by_id(db, org_id, project_id)
        .await?
        .ok_or(AppError::ResourceNotFound)
}

async fn get_org_currency(db: &Connection, org_id: i64) -> Result<String, AppError> {
    let stmt = db.prepare("SELECT currency FROM orgs WHERE id = ?").await?;
    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;
    if let Some(row) = rows.next().await? {
        if let Ok(LibsqlValue::Text(c)) = row.get_value(0) {
            return Ok(c);
        }
    }
    Ok("USD".to_string())
}

pub async fn project_profitability(
    db: &Connection,
    org_id: i64,
    project_id: i64,
) -> Result<Value, AppError> {
    let project = find_by_id(db, org_id, project_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;

    let currency = get_org_currency(db, org_id).await?;
    let exponent = currency_exponent(Some(&currency));

    // 1. Scope / Contract Value
    let contract_stmt = db
        .prepare(
            "SELECT COALESCE(SUM(original_value_minor), 0), COALESCE(SUM(revised_value_minor), 0) \
             FROM contracts \
             WHERE org_id = ? AND project_id = ? AND contract_type = 'CLIENT' AND status != 'TERMINATED'",
        )
        .await?;
    let mut c_rows = contract_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
        ])
        .await?;
    let (original_minor, revised_minor) = if let Some(r) = c_rows.next().await? {
        let orig = r.get_value(0)?.as_integer().copied().unwrap_or(0);
        let rev = r.get_value(1)?.as_integer().copied().unwrap_or(0);
        (orig, rev)
    } else {
        (0, 0)
    };

    let has_client_contracts = original_minor > 0 || revised_minor > 0;
    let (original_contract_value_minor, revised_contract_value_minor) = if has_client_contracts {
        (original_minor, revised_minor)
    } else {
        let orig = project
            .get("contract_value_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let co_stmt = db
            .prepare(
                "SELECT COALESCE(SUM(c.amount_minor), 0) FROM contract_change_orders c \
                 JOIN contracts k ON k.id = c.contract_id \
                 WHERE k.org_id = ? AND k.project_id = ? AND c.status = 'APPROVED'",
            )
            .await?;
        let mut co_rows = co_stmt
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(project_id),
            ])
            .await?;
        let co_total = if let Some(r) = co_rows.next().await? {
            r.get_value(0)?.as_integer().copied().unwrap_or(0)
        } else {
            0
        };
        (orig, orig + co_total)
    };

    // 2. Revenue & Cash Realization
    let inv_stmt = db
        .prepare(
            "SELECT COALESCE(SUM(total_minor), 0), COALESCE(SUM(balance_due_minor), 0), \
             COALESCE(SUM(CASE WHEN retention_status = 'held' THEN retention_amount_minor ELSE 0 END), 0), \
             COUNT(*) \
             FROM documents \
             WHERE org_id = ? AND project_id = ? AND kind = 'invoice' AND currency = ? AND status NOT IN ('draft', 'void')",
        )
        .await?;
    let mut inv_rows = inv_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
            LibsqlValue::Text(currency.clone()),
        ])
        .await?;
    let (revenue_minor, outstanding_receivable_minor, retention_held_minor, invoices_count) =
        if let Some(r) = inv_rows.next().await? {
            (
                r.get_value(0)?.as_integer().copied().unwrap_or(0),
                r.get_value(1)?.as_integer().copied().unwrap_or(0),
                r.get_value(2)?.as_integer().copied().unwrap_or(0),
                r.get_value(3)?.as_integer().copied().unwrap_or(0),
            )
        } else {
            (0, 0, 0, 0)
        };

    let pay_stmt = db
        .prepare(
            "SELECT COALESCE(SUM(p.amount_minor), 0) \
             FROM invoice_payments p \
             JOIN documents d ON d.id = p.invoice_id \
             WHERE d.org_id = ? AND d.project_id = ? AND d.kind = 'invoice' AND d.currency = ? AND d.status NOT IN ('draft', 'void')",
        )
        .await?;
    let mut pay_rows = pay_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
            LibsqlValue::Text(currency.clone()),
        ])
        .await?;
    let cash_collected_minor = if let Some(r) = pay_rows.next().await? {
        r.get_value(0)?.as_integer().copied().unwrap_or(0)
    } else {
        0
    };

    // 3. Multi-Source Costs
    // A. Labor
    let ts_stmt = db
        .prepare(
            "SELECT COALESCE(SUM(cost_amount_minor), 0), COALESCE(SUM(billable_amount_minor), 0), \
             COALESCE(SUM(regular_hours), 0.0), COALESCE(SUM(overtime_hours), 0.0), \
             COALESCE(SUM(total_hours), 0.0), COUNT(*) \
             FROM timesheets \
             WHERE org_id = ? AND project_id = ? AND status IN ('APPROVED', 'LOCKED')",
        )
        .await?;
    let mut ts_rows = ts_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
        ])
        .await?;
    let (
        timesheet_labor_minor,
        _billable_minor,
        regular_hours,
        overtime_hours,
        total_hours,
        timesheets_count,
    ) = if let Some(r) = ts_rows.next().await? {
        (
            r.get_value(0)?.as_integer().copied().unwrap_or(0),
            r.get_value(1)?.as_integer().copied().unwrap_or(0),
            r.get_value(2)?.as_real().copied().unwrap_or_else(|| {
                r.get_value(2)
                    .ok()
                    .and_then(|v| v.as_integer().map(|i| *i as f64))
                    .unwrap_or(0.0)
            }),
            r.get_value(3)?.as_real().copied().unwrap_or_else(|| {
                r.get_value(3)
                    .ok()
                    .and_then(|v| v.as_integer().map(|i| *i as f64))
                    .unwrap_or(0.0)
            }),
            r.get_value(4)?.as_real().copied().unwrap_or_else(|| {
                r.get_value(4)
                    .ok()
                    .and_then(|v| v.as_integer().map(|i| *i as f64))
                    .unwrap_or(0.0)
            }),
            r.get_value(5)?.as_integer().copied().unwrap_or(0),
        )
    } else {
        (0, 0, 0.0, 0.0, 0.0, 0)
    };

    let unbilled_ts_stmt = db
        .prepare(
            "SELECT COALESCE(SUM(billable_amount_minor), 0) FROM timesheets \
             WHERE org_id = ? AND project_id = ? AND is_billable = 1 AND invoice_id IS NULL AND status IN ('APPROVED', 'LOCKED')",
        )
        .await?;
    let mut unbilled_ts_rows = unbilled_ts_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
        ])
        .await?;
    let unbilled_timesheets_minor = if let Some(r) = unbilled_ts_rows.next().await? {
        r.get_value(0)?.as_integer().copied().unwrap_or(0)
    } else {
        0
    };

    // B. Direct expenses
    let exp_stmt = db
        .prepare(
            "SELECT type, COALESCE(SUM(amount_minor), 0), COUNT(*) \
             FROM project_expenses WHERE project_id = ? GROUP BY type",
        )
        .await?;
    let mut exp_rows = exp_stmt.query([LibsqlValue::Integer(project_id)]).await?;
    let mut direct_labor_expense_minor = 0i64;
    let mut materials_minor = 0i64;
    let mut equipment_minor = 0i64;
    let mut subcontractor_expense_minor = 0i64;
    let mut travel_minor = 0i64;
    let mut overhead_minor = 0i64;
    let mut other_minor = 0i64;
    let mut expenses_count = 0i64;
    while let Some(r) = exp_rows.next().await? {
        let t = match r.get_value(0)? {
            LibsqlValue::Text(s) => s.trim().to_lowercase(),
            _ => String::new(),
        };
        let amt = r.get_value(1)?.as_integer().copied().unwrap_or(0);
        let cnt = r.get_value(2)?.as_integer().copied().unwrap_or(0);
        expenses_count += cnt;
        match t.as_str() {
            "labor" | "labour" => direct_labor_expense_minor += amt,
            "material" | "materials" | "supply" | "supplies" => materials_minor += amt,
            "equipment" | "machinery" | "tools" | "plant" => equipment_minor += amt,
            "subcontractor" | "subcontracting" | "subcontractors" => {
                subcontractor_expense_minor += amt
            }
            "travel" | "transport" | "transportation" | "mileage" => travel_minor += amt,
            "overhead" | "office" | "utilities" | "admin" | "rent" => overhead_minor += amt,
            _ => other_minor += amt,
        }
    }

    // C. Reimbursements
    let reimb_stmt = db
        .prepare(
            "SELECT COALESCE(SUM(amount_minor), 0), COUNT(*) \
             FROM employee_reimbursements \
             WHERE org_id = ? AND project_id = ? AND status IN ('APPROVED', 'PAID')",
        )
        .await?;
    let mut reimb_rows = reimb_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
        ])
        .await?;
    let (reimbursements_minor, reimbursements_count) = if let Some(r) = reimb_rows.next().await? {
        (
            r.get_value(0)?.as_integer().copied().unwrap_or(0),
            r.get_value(1)?.as_integer().copied().unwrap_or(0),
        )
    } else {
        (0, 0)
    };

    // C2. Project-linked supplier purchase bills
    let purchase_bills_minor = match db
        .prepare(
            "SELECT COALESCE(SUM(amount_minor), 0) FROM purchase_entries \
             WHERE org_id = ? AND project_id = ? AND entry_type = 'BILL'",
        )
        .await
    {
        Ok(pb_stmt) => {
            let mut pb_rows = pb_stmt
                .query([
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(project_id),
                ])
                .await?;
            let val = if let Some(r) = pb_rows.next().await? {
                r.get_value(0)?.as_integer().copied().unwrap_or(0)
            } else {
                0
            };
            while pb_rows.next().await?.is_some() {}
            val
        }
        Err(_) => 0,
    };

    // D. Subcontractor commitments
    let subcon_stmt = db
        .prepare(
            "SELECT COALESCE(SUM(revised_value_minor), 0) FROM contracts \
             WHERE org_id = ? AND project_id = ? AND contract_type = 'SUBCONTRACTOR' AND status != 'TERMINATED'",
        )
        .await?;
    let mut subcon_rows = subcon_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
        ])
        .await?;
    let subcontractor_commitments_minor = if let Some(r) = subcon_rows.next().await? {
        r.get_value(0)?.as_integer().copied().unwrap_or(0)
    } else {
        0
    };

    // E. Unbilled milestones
    let ms_stmt = db
        .prepare(
            "SELECT COALESCE(SUM(amount), 0.0) FROM project_milestones \
             WHERE project_id = ? AND status = 'Completed' AND invoice_id IS NULL",
        )
        .await?;
    let mut ms_rows = ms_stmt.query([LibsqlValue::Integer(project_id)]).await?;
    let unbilled_milestones_float = if let Some(r) = ms_rows.next().await? {
        r.get_value(0)?.as_real().copied().unwrap_or_else(|| {
            r.get_value(0)
                .ok()
                .and_then(|v| v.as_integer().map(|i| *i as f64))
                .unwrap_or(0.0)
        })
    } else {
        0.0
    };
    let unbilled_milestones_minor = to_minor(unbilled_milestones_float, exponent);
    let unbilled_work_minor = unbilled_timesheets_minor + unbilled_milestones_minor;

    // Totals & Margins
    let total_labor_minor = timesheet_labor_minor + direct_labor_expense_minor;
    let total_direct_expenses_minor = direct_labor_expense_minor
        + materials_minor
        + equipment_minor
        + subcontractor_expense_minor
        + travel_minor
        + overhead_minor
        + other_minor;
    let total_cost_minor = timesheet_labor_minor
        + total_direct_expenses_minor
        + reimbursements_minor
        + purchase_bills_minor;

    let gross_profit_minor = revenue_minor - total_cost_minor;
    let gross_margin_percent = if revenue_minor > 0 {
        ((gross_profit_minor as f64 / revenue_minor as f64) * 10000.0).round() / 100.0
    } else {
        0.0
    };

    let projected_profit_minor = revised_contract_value_minor - total_cost_minor;
    let projected_margin_percent = if revised_contract_value_minor > 0 {
        ((projected_profit_minor as f64 / revised_contract_value_minor as f64) * 10000.0).round()
            / 100.0
    } else {
        0.0
    };

    let cost_burn_rate_percent = if revised_contract_value_minor > 0 {
        ((total_cost_minor as f64 / revised_contract_value_minor as f64) * 10000.0).round() / 100.0
    } else {
        0.0
    };
    let invoiced_progress_percent = if revised_contract_value_minor > 0 {
        ((revenue_minor as f64 / revised_contract_value_minor as f64) * 10000.0).round() / 100.0
    } else {
        0.0
    };
    let cash_realization_percent = if revenue_minor > 0 {
        ((cash_collected_minor as f64 / revenue_minor as f64) * 10000.0).round() / 100.0
    } else {
        0.0
    };

    let is_over_budget = if revised_contract_value_minor > 0 {
        total_cost_minor > revised_contract_value_minor
    } else {
        false
    };
    let is_at_risk = is_over_budget
        || (cost_burn_rate_percent > 90.0)
        || (revenue_minor > 0 && gross_margin_percent < 10.0)
        || (revised_contract_value_minor > 0
            && cost_burn_rate_percent > invoiced_progress_percent + 20.0);

    let cost_breakdown = serde_json::json!({
        "labor_minor": total_labor_minor,
        "labor": from_minor(total_labor_minor, exponent),
        "timesheet_labor_minor": timesheet_labor_minor,
        "timesheet_labor": from_minor(timesheet_labor_minor, exponent),
        "direct_labor_expense_minor": direct_labor_expense_minor,
        "direct_labor_expense": from_minor(direct_labor_expense_minor, exponent),
        "materials_minor": materials_minor,
        "materials": from_minor(materials_minor, exponent),
        "equipment_minor": equipment_minor,
        "equipment": from_minor(equipment_minor, exponent),
        "subcontractor_minor": subcontractor_expense_minor,
        "subcontractor": from_minor(subcontractor_expense_minor, exponent),
        "reimbursements_minor": reimbursements_minor,
        "reimbursements": from_minor(reimbursements_minor, exponent),
        "purchase_bills_minor": purchase_bills_minor,
        "purchase_bills": from_minor(purchase_bills_minor, exponent),
        "travel_minor": travel_minor,
        "travel": from_minor(travel_minor, exponent),
        "overhead_minor": overhead_minor,
        "overhead": from_minor(overhead_minor, exponent),
        "other_minor": other_minor,
        "other": from_minor(other_minor, exponent),
        "total_minor": total_cost_minor,
        "total": from_minor(total_cost_minor, exponent),
    });

    let labor_hours = serde_json::json!({
        "regular_hours": (regular_hours * 100.0).round() / 100.0,
        "overtime_hours": (overtime_hours * 100.0).round() / 100.0,
        "total_hours": (total_hours * 100.0).round() / 100.0,
    });

    let project_name = project
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    Ok(serde_json::json!({
        "project_id": project_id,
        "project_name": project_name,
        "currency": currency,
        "revenue": from_minor(revenue_minor, exponent),
        "cost": from_minor(total_cost_minor, exponent),
        "profit": from_minor(gross_profit_minor, exponent),
        "revenue_minor": revenue_minor,
        "cost_minor": total_cost_minor,
        "profit_minor": gross_profit_minor,
        "contract_value": from_minor(original_contract_value_minor, exponent),
        "contract_value_minor": original_contract_value_minor,
        "revised_contract_value": from_minor(revised_contract_value_minor, exponent),
        "revised_contract_value_minor": revised_contract_value_minor,
        "cash_collected": from_minor(cash_collected_minor, exponent),
        "cash_collected_minor": cash_collected_minor,
        "outstanding_receivable": from_minor(outstanding_receivable_minor, exponent),
        "outstanding_receivable_minor": outstanding_receivable_minor,
        "retention_held": from_minor(retention_held_minor, exponent),
        "retention_held_minor": retention_held_minor,
        "unbilled_work": from_minor(unbilled_work_minor, exponent),
        "unbilled_work_minor": unbilled_work_minor,
        "cost_breakdown": cost_breakdown,
        "labor_hours": labor_hours,
        "subcontractor_commitments": from_minor(subcontractor_commitments_minor, exponent),
        "subcontractor_commitments_minor": subcontractor_commitments_minor,
        "gross_margin_percent": gross_margin_percent,
        "projected_profit": from_minor(projected_profit_minor, exponent),
        "projected_profit_minor": projected_profit_minor,
        "projected_margin_percent": projected_margin_percent,
        "cost_burn_rate_percent": cost_burn_rate_percent,
        "invoiced_progress_percent": invoiced_progress_percent,
        "cash_realization_percent": cash_realization_percent,
        "is_over_budget": is_over_budget,
        "is_at_risk": is_at_risk,
        "invoices_count": invoices_count,
        "expenses_count": expenses_count,
        "timesheets_count": timesheets_count,
        "reimbursements_count": reimbursements_count,
    }))
}

pub async fn portfolio_profitability_summary(
    db: &Connection,
    org_id: i64,
) -> Result<Value, AppError> {
    let currency = get_org_currency(db, org_id).await?;
    let exponent = currency_exponent(Some(&currency));

    let stmt = db
        .prepare(
            "SELECT id, name, status, contract_value_minor FROM projects WHERE org_id = ? ORDER BY name ASC",
        )
        .await?;
    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;
    let mut project_rows = Vec::new();
    while let Some(r) = rows.next().await? {
        let id = r.get_value(0)?.as_integer().copied().unwrap_or(0);
        let name = match r.get_value(1)? {
            LibsqlValue::Text(s) => s.clone(),
            _ => String::new(),
        };
        let status = match r.get_value(2)? {
            LibsqlValue::Text(s) => s.clone(),
            _ => "Active".to_string(),
        };
        let contract_value_minor = r.get_value(3)?.as_integer().copied().unwrap_or(0);
        project_rows.push((id, name, status, contract_value_minor));
    }

    // Batch aggregate metrics per project to avoid N+1 per-project queries.
    let mut contract_map: std::collections::HashMap<i64, (i64, i64)> =
        std::collections::HashMap::new();
    let mut c_rows = db
        .query(
            "SELECT project_id, COALESCE(SUM(original_value_minor), 0), COALESCE(SUM(revised_value_minor), 0) \
             FROM contracts \
             WHERE org_id = ? AND project_id IS NOT NULL AND contract_type = 'CLIENT' AND status != 'TERMINATED' \
             GROUP BY project_id",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    while let Some(r) = c_rows.next().await? {
        let pid = r.get_value(0)?.as_integer().copied().unwrap_or(0);
        let orig = r.get_value(1)?.as_integer().copied().unwrap_or(0);
        let rev = r.get_value(2)?.as_integer().copied().unwrap_or(0);
        contract_map.insert(pid, (orig, rev));
    }

    let mut co_map: std::collections::HashMap<i64, i64> = std::collections::HashMap::new();
    let mut co_rows = db
        .query(
            "SELECT k.project_id, COALESCE(SUM(c.amount_minor), 0) \
             FROM contract_change_orders c \
             JOIN contracts k ON k.id = c.contract_id \
             WHERE k.org_id = ? AND k.project_id IS NOT NULL AND c.status = 'APPROVED' \
             GROUP BY k.project_id",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    while let Some(r) = co_rows.next().await? {
        let pid = r.get_value(0)?.as_integer().copied().unwrap_or(0);
        let co = r.get_value(1)?.as_integer().copied().unwrap_or(0);
        co_map.insert(pid, co);
    }

    let mut inv_map: std::collections::HashMap<i64, i64> = std::collections::HashMap::new();
    let mut inv_rows = db
        .query(
            "SELECT project_id, COALESCE(SUM(total_minor), 0) \
             FROM documents \
             WHERE org_id = ? AND project_id IS NOT NULL AND kind = 'invoice' AND currency = ? AND status NOT IN ('draft', 'void') \
             GROUP BY project_id",
            [LibsqlValue::Integer(org_id), LibsqlValue::Text(currency.clone())],
        )
        .await?;
    while let Some(r) = inv_rows.next().await? {
        let pid = r.get_value(0)?.as_integer().copied().unwrap_or(0);
        let rev = r.get_value(1)?.as_integer().copied().unwrap_or(0);
        inv_map.insert(pid, rev);
    }

    let mut pay_map: std::collections::HashMap<i64, i64> = std::collections::HashMap::new();
    let mut pay_rows = db
        .query(
            "SELECT d.project_id, COALESCE(SUM(p.amount_minor), 0) \
             FROM invoice_payments p \
             JOIN documents d ON d.id = p.invoice_id \
             WHERE d.org_id = ? AND d.project_id IS NOT NULL AND d.kind = 'invoice' AND d.currency = ? AND d.status NOT IN ('draft', 'void') \
             GROUP BY d.project_id",
            [LibsqlValue::Integer(org_id), LibsqlValue::Text(currency.clone())],
        )
        .await?;
    while let Some(r) = pay_rows.next().await? {
        let pid = r.get_value(0)?.as_integer().copied().unwrap_or(0);
        let cash = r.get_value(1)?.as_integer().copied().unwrap_or(0);
        pay_map.insert(pid, cash);
    }

    let mut ts_cost_map: std::collections::HashMap<i64, i64> = std::collections::HashMap::new();
    let mut ts_rows = db
        .query(
            "SELECT project_id, COALESCE(SUM(cost_amount_minor), 0) \
             FROM timesheets \
             WHERE org_id = ? AND project_id IS NOT NULL AND status IN ('APPROVED', 'LOCKED') \
             GROUP BY project_id",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    while let Some(r) = ts_rows.next().await? {
        let pid = r.get_value(0)?.as_integer().copied().unwrap_or(0);
        let cost = r.get_value(1)?.as_integer().copied().unwrap_or(0);
        ts_cost_map.insert(pid, cost);
    }

    let mut exp_map: std::collections::HashMap<i64, i64> = std::collections::HashMap::new();
    let mut exp_rows = db
        .query(
            "SELECT e.project_id, COALESCE(SUM(e.amount_minor), 0) \
             FROM project_expenses e \
             JOIN projects p ON p.id = e.project_id \
             WHERE p.org_id = ? \
             GROUP BY e.project_id",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    while let Some(r) = exp_rows.next().await? {
        let pid = r.get_value(0)?.as_integer().copied().unwrap_or(0);
        let exp = r.get_value(1)?.as_integer().copied().unwrap_or(0);
        exp_map.insert(pid, exp);
    }

    let mut reimb_map: std::collections::HashMap<i64, i64> = std::collections::HashMap::new();
    let mut reimb_rows = db
        .query(
            "SELECT project_id, COALESCE(SUM(amount_minor), 0) \
             FROM employee_reimbursements \
             WHERE org_id = ? AND project_id IS NOT NULL AND status IN ('APPROVED', 'PAID') \
             GROUP BY project_id",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    while let Some(r) = reimb_rows.next().await? {
        let pid = r.get_value(0)?.as_integer().copied().unwrap_or(0);
        let rmb = r.get_value(1)?.as_integer().copied().unwrap_or(0);
        reimb_map.insert(pid, rmb);
    }

    let mut project_summaries = Vec::new();
    let mut portfolio_contract_minor = 0i64;
    let mut portfolio_revised_minor = 0i64;
    let mut portfolio_revenue_minor = 0i64;
    let mut portfolio_cost_minor = 0i64;
    let mut portfolio_cash_minor = 0i64;
    let mut at_risk_count = 0i64;
    let mut over_budget_count = 0i64;
    let mut active_count = 0i64;

    for (p_id, p_name, p_status, project_contract_minor) in &project_rows {
        let (c_orig, c_rev) = contract_map.get(p_id).copied().unwrap_or((0, 0));
        let (cv_m, rcv_m) = if c_orig > 0 || c_rev > 0 {
            (c_orig, c_rev)
        } else {
            let co_total = co_map.get(p_id).copied().unwrap_or(0);
            (*project_contract_minor, *project_contract_minor + co_total)
        };
        let rev_m = inv_map.get(p_id).copied().unwrap_or(0);
        let cash_m = pay_map.get(p_id).copied().unwrap_or(0);
        let cost_m = ts_cost_map.get(p_id).copied().unwrap_or(0)
            + exp_map.get(p_id).copied().unwrap_or(0)
            + reimb_map.get(p_id).copied().unwrap_or(0);
        let profit_m = rev_m - cost_m;
        let gross_margin_percent = if rev_m > 0 {
            ((profit_m as f64 / rev_m as f64) * 10000.0).round() / 100.0
        } else {
            0.0
        };
        let cost_burn_rate_percent = if rcv_m > 0 {
            ((cost_m as f64 / rcv_m as f64) * 10000.0).round() / 100.0
        } else {
            0.0
        };
        let invoiced_progress_percent = if rcv_m > 0 {
            ((rev_m as f64 / rcv_m as f64) * 10000.0).round() / 100.0
        } else {
            0.0
        };
        let is_over_budget = rcv_m > 0 && cost_m > rcv_m;
        let is_at_risk = is_over_budget
            || (cost_burn_rate_percent > 90.0)
            || (rev_m > 0 && gross_margin_percent < 10.0)
            || (rcv_m > 0 && cost_burn_rate_percent > invoiced_progress_percent + 20.0);

        if p_status.to_lowercase() == "active" {
            active_count += 1;
        }
        if is_over_budget {
            over_budget_count += 1;
        }
        if is_at_risk {
            at_risk_count += 1;
        }

        portfolio_contract_minor += cv_m;
        portfolio_revised_minor += rcv_m;
        portfolio_revenue_minor += rev_m;
        portfolio_cost_minor += cost_m;
        portfolio_cash_minor += cash_m;

        project_summaries.push(serde_json::json!({
            "id": p_id,
            "name": p_name,
            "status": p_status,
            "currency": currency,
            "contract_value": from_minor(cv_m, exponent),
            "contract_value_minor": cv_m,
            "revised_contract_value": from_minor(rcv_m, exponent),
            "revised_contract_value_minor": rcv_m,
            "revenue": from_minor(rev_m, exponent),
            "revenue_minor": rev_m,
            "cost": from_minor(cost_m, exponent),
            "cost_minor": cost_m,
            "profit": from_minor(profit_m, exponent),
            "profit_minor": profit_m,
            "gross_margin_percent": gross_margin_percent,
            "cost_burn_rate_percent": cost_burn_rate_percent,
            "invoiced_progress_percent": invoiced_progress_percent,
            "cash_collected": from_minor(cash_m, exponent),
            "cash_collected_minor": cash_m,
            "is_over_budget": is_over_budget,
            "is_at_risk": is_at_risk,
        }));
    }

    let portfolio_profit_minor = portfolio_revenue_minor - portfolio_cost_minor;
    let portfolio_margin = if portfolio_revenue_minor > 0 {
        ((portfolio_profit_minor as f64 / portfolio_revenue_minor as f64) * 10000.0).round() / 100.0
    } else {
        0.0
    };
    let portfolio_burn = if portfolio_revised_minor > 0 {
        ((portfolio_cost_minor as f64 / portfolio_revised_minor as f64) * 10000.0).round() / 100.0
    } else {
        0.0
    };

    Ok(serde_json::json!({
        "currency": currency,
        "total_projects": project_rows.len(),
        "active_projects": active_count,
        "at_risk_projects_count": at_risk_count,
        "over_budget_projects_count": over_budget_count,
        "portfolio_contract_value": from_minor(portfolio_contract_minor, exponent),
        "portfolio_contract_value_minor": portfolio_contract_minor,
        "portfolio_revised_contract_value": from_minor(portfolio_revised_minor, exponent),
        "portfolio_revised_contract_value_minor": portfolio_revised_minor,
        "portfolio_revenue": from_minor(portfolio_revenue_minor, exponent),
        "portfolio_revenue_minor": portfolio_revenue_minor,
        "portfolio_cost": from_minor(portfolio_cost_minor, exponent),
        "portfolio_cost_minor": portfolio_cost_minor,
        "portfolio_profit": from_minor(portfolio_profit_minor, exponent),
        "portfolio_profit_minor": portfolio_profit_minor,
        "portfolio_margin_percent": portfolio_margin,
        "portfolio_cash_collected": from_minor(portfolio_cash_minor, exponent),
        "portfolio_cash_collected_minor": portfolio_cash_minor,
        "portfolio_burn_rate_percent": portfolio_burn,
        "projects": project_summaries,
    }))
}
