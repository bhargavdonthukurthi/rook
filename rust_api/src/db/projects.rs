use std::collections::{HashMap, HashSet};

use crate::db::contracts::canonical_billing_category;
use crate::db::documents::{currency_exponent, from_minor, to_minor};
use crate::db::timesheets::round_div_half_away;
use crate::db::{emit_event, row_to_json, table_columns, table_exists};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Value, json};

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

    let Some(row) = rows.next().await? else {
        return Ok(None);
    };
    let mut proj = row_to_json(&row)?;
    while rows.next().await?.is_some() {}

    // Best-effort Phase 1 enrichment (tolerates isolated tests without Migration 76 tables)
    let source_quote_id = proj
        .get("source_quote_id")
        .and_then(|v| v.as_i64())
        .or_else(|| {
            proj.get("meta_json")
                .and_then(|v| match v {
                    Value::Object(m) => Some(m.clone()),
                    Value::String(s) => serde_json::from_str::<Value>(s)
                        .ok()
                        .and_then(|val| val.as_object().cloned()),
                    _ => None,
                })
                .and_then(|m| {
                    m.get("source")
                        .and_then(|s| s.get("quote_id"))
                        .and_then(|v| v.as_i64())
                })
        });

    if let Some(qid) = source_quote_id
        && let Ok(mut q_rows) = db
            .query(
                "SELECT id, reference, status, total, total_minor, currency FROM documents WHERE org_id = ? AND id = ? LIMIT 1",
                [org_id, qid],
            )
            .await
        && let Ok(Some(q_row)) = q_rows.next().await
        && let Ok(q_val) = row_to_json(&q_row)
    {
        if let Some(obj) = proj.as_object_mut() {
            obj.insert(
                "source_quote_reference".to_string(),
                q_val.get("reference").cloned().unwrap_or(Value::Null),
            );
            obj.insert(
                "source_quote_status".to_string(),
                q_val.get("status").cloned().unwrap_or(Value::Null),
            );
        }
    }

    if let Ok(mut c_rows) = db
        .query(
            "SELECT id, contract_number, title, status, billing_model, lump_sum_billing_source,
                    original_value_minor, revised_value_minor, estimated_value_minor, lpo_cap_minor,
                    authorization_method, authorization_ref, authorized_at, signed_at
             FROM contracts
             WHERE org_id = ? AND project_id = ? AND archived_at IS NULL
             ORDER BY CASE WHEN contract_type = 'CLIENT' THEN 0 ELSE 1 END, id ASC
             LIMIT 1",
            [org_id, project_id],
        )
        .await
        && let Ok(Some(c_row)) = c_rows.next().await
        && let Ok(c_val) = row_to_json(&c_row)
        && let Some(obj) = proj.as_object_mut()
    {
        obj.insert("primary_contract".to_string(), c_val);
    }

    if let Ok(mut b_rows) = db
        .query(
            "SELECT * FROM project_budgets WHERE org_id = ? AND project_id = ? LIMIT 1",
            [org_id, project_id],
        )
        .await
        && let Ok(Some(b_row)) = b_rows.next().await
        && let Ok(b_val) = row_to_json(&b_row)
        && let Some(obj) = proj.as_object_mut()
    {
        obj.insert("budget".to_string(), b_val);
    }

    if let Ok(mut d_rows) = db
        .query(
            "SELECT COUNT(*) FROM project_documents WHERE org_id = ? AND project_id = ? AND archived_at IS NULL",
            [org_id, project_id],
        )
        .await
        && let Ok(Some(d_row)) = d_rows.next().await
        && let Ok(cnt) = d_row.get::<i64>(0)
        && let Some(obj) = proj.as_object_mut()
    {
        obj.insert("documents_count".to_string(), json!(cnt));
    }

    if let Ok(next_step) = compute_project_next_step(db, org_id, project_id, &proj).await
        && let Some(obj) = proj.as_object_mut()
    {
        obj.insert("next_step".to_string(), next_step);
    }

    Ok(Some(proj))
}

async fn is_org_module_enabled(db: &Connection, org_id: i64, module_id: &str) -> bool {
    if !table_exists(db, "org_modules").await.unwrap_or(false) {
        return false;
    }
    let Ok(mut rows) = db
        .query(
            "SELECT enabled FROM org_modules WHERE org_id = ? AND module_id = ? LIMIT 1",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(module_id.to_string()),
            ],
        )
        .await
    else {
        return false;
    };
    let enabled = match rows.next().await {
        Ok(Some(r)) => r.get::<i64>(0).unwrap_or(0) != 0,
        _ => false,
    };
    while let Ok(Some(_)) = rows.next().await {}
    enabled
}

async fn compute_project_next_step(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    proj: &Value,
) -> Result<Value, AppError> {
    let proj_status = proj
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("Active");
    let primary_contract = proj.get("primary_contract");
    let contract_status = primary_contract
        .and_then(|c| c.get("status"))
        .and_then(Value::as_str);
    let billing_model = primary_contract
        .and_then(|c| c.get("billing_model"))
        .and_then(Value::as_str)
        .unwrap_or("FIXED_PRICE");
    let lump_sum_source = primary_contract
        .and_then(|c| c.get("lump_sum_billing_source"))
        .and_then(Value::as_str)
        .unwrap_or("MILESTONES");
    let billing_category = canonical_billing_category(billing_model);

    if proj_status.eq_ignore_ascii_case("Pending contract") || contract_status == Some("DRAFT") {
        return Ok(json!({
            "stage": 0,
            "key": "pending_contract",
            "title": "Authorize contract / LPO / LOA",
            "description": "Project is Pending contract and its draft contract cannot be billed yet. Record a signed contract, LPO, or LOA reference to activate both.",
            "action_label": "Authorize with Contract / LPO / LOA",
            "action_kind": "authorize",
            "target_tab": "details",
        }));
    }

    let employees_enabled = is_org_module_enabled(db, org_id, "employees").await;
    let timesheets_enabled = is_org_module_enabled(db, org_id, "timesheets").await;
    let invoices_enabled = is_org_module_enabled(db, org_id, "invoices").await;

    if employees_enabled && table_exists(db, "project_assignments").await? {
        let mut rows = db
            .query(
                "SELECT COUNT(*) FROM project_assignments
                 WHERE org_id = ? AND project_id = ? AND UPPER(COALESCE(status, '')) = 'ACTIVE' AND archived_at IS NULL",
                [org_id, project_id],
            )
            .await?;
        let crew_count = rows
            .next()
            .await?
            .and_then(|r| r.get::<i64>(0).ok())
            .unwrap_or(0);
        while rows.next().await?.is_some() {}
        if crew_count == 0 {
            return Ok(json!({
                "stage": 1,
                "key": "no_crew",
                "title": "Assign project crew",
                "description": "Project is active with no crew assigned yet. Assign workers to link site timesheets and track document expiries.",
                "action_label": "Assign crew",
                "action_kind": "tab",
                "target_tab": "crew",
                "count": 0,
            }));
        }
    }

    let mut unbilled_ts_count = 0_i64;
    let mut unbilled_ts_minor = 0_i64;
    if timesheets_enabled && table_exists(db, "timesheets").await? {
        let ts_cols = table_columns(db, "timesheets").await?;
        let has_sign_cols =
            ts_cols.contains("client_signed_at") && ts_cols.contains("signature_waived_at");
        let unsigned_sql = if has_sign_cols {
            "SELECT COUNT(*) FROM timesheets
             WHERE org_id = ? AND project_id = ? AND archived_at IS NULL
               AND (status IN ('DRAFT', 'SUBMITTED', 'REJECTED')
                 OR (status = 'APPROVED' AND client_signed_at IS NULL AND signature_waived_at IS NULL))"
        } else {
            "SELECT COUNT(*) FROM timesheets
             WHERE org_id = ? AND project_id = ? AND archived_at IS NULL
               AND status IN ('DRAFT', 'SUBMITTED', 'REJECTED')"
        };
        let mut u_rows = db.query(unsigned_sql, [org_id, project_id]).await?;
        let unsigned_count = u_rows
            .next()
            .await?
            .and_then(|r| r.get::<i64>(0).ok())
            .unwrap_or(0);
        while u_rows.next().await?.is_some() {}
        if unsigned_count > 0 {
            return Ok(json!({
                "stage": 1,
                "key": "unsigned_work",
                "title": "Approve and sign timesheets",
                "description": format!("{unsigned_count} timesheet(s) still require approval or client sign-off before billing."),
                "action_label": "Review timesheets",
                "action_kind": "timesheets",
                "target_tab": "details",
                "count": unsigned_count,
            }));
        }

        if billing_category != "LUMP_SUM" {
            let unbilled_sql = if has_sign_cols {
                "SELECT COUNT(*), COALESCE(SUM(billable_amount_minor), 0) FROM timesheets
                 WHERE org_id = ? AND project_id = ? AND archived_at IS NULL
                   AND is_billable = 1 AND invoice_id IS NULL
                   AND (status = 'CLIENT_SIGNED' OR (status = 'APPROVED' AND (client_signed_at IS NOT NULL OR signature_waived_at IS NOT NULL)))"
            } else {
                "SELECT COUNT(*), COALESCE(SUM(billable_amount_minor), 0) FROM timesheets
                 WHERE org_id = ? AND project_id = ? AND archived_at IS NULL
                   AND is_billable = 1 AND invoice_id IS NULL AND status = 'APPROVED'"
            };
            let mut b_rows = db.query(unbilled_sql, [org_id, project_id]).await?;
            if let Some(r) = b_rows.next().await? {
                unbilled_ts_count = r.get::<i64>(0).unwrap_or(0);
                unbilled_ts_minor = r.get::<i64>(1).unwrap_or(0);
            }
            while b_rows.next().await?.is_some() {}
        }
    }

    let mut approved_ms_count = 0_i64;
    let mut next_approved_ms_id: Option<i64> = None;
    let mut approved_ms_minor = 0_i64;
    let mut pending_ms_count = 0_i64;
    let mut next_pending_ms_id: Option<i64> = None;
    if table_exists(db, "project_milestones").await? && lump_sum_source != "SOV" {
        let mut a_rows = db
            .query(
                "SELECT COUNT(*), MIN(id), COALESCE(SUM(amount_minor), 0)
                 FROM project_milestones
                 WHERE project_id = ? AND archived_at IS NULL AND status = 'Approved' AND invoice_id IS NULL",
                [project_id],
            )
            .await?;
        if let Some(r) = a_rows.next().await? {
            approved_ms_count = r.get::<i64>(0).unwrap_or(0);
            next_approved_ms_id = r.get::<Option<i64>>(1).unwrap_or(None);
            approved_ms_minor = r.get::<i64>(2).unwrap_or(0);
        }
        while a_rows.next().await?.is_some() {}

        let mut p_rows = db
            .query(
                "SELECT COUNT(*), MIN(id)
                 FROM project_milestones
                 WHERE project_id = ? AND archived_at IS NULL AND status = 'Pending'",
                [project_id],
            )
            .await?;
        if let Some(r) = p_rows.next().await? {
            pending_ms_count = r.get::<i64>(0).unwrap_or(0);
            next_pending_ms_id = r.get::<Option<i64>>(1).unwrap_or(None);
        }
        while p_rows.next().await?.is_some() {}
    }

    let mut unbilled_sov_count = 0_i64;
    if billing_category == "LUMP_SUM"
        && lump_sum_source == "SOV"
        && table_exists(db, "contract_items").await?
        && table_exists(db, "contracts").await?
    {
        let mut s_rows = db
            .query(
                "SELECT COUNT(*)
                 FROM contract_items ci
                 JOIN contracts c ON c.id = ci.contract_id
                 WHERE c.org_id = ? AND c.project_id = ? AND c.contract_type = 'CLIENT'
                   AND c.status = 'ACTIVE' AND c.archived_at IS NULL AND ci.archived_at IS NULL
                   AND CAST(ROUND(COALESCE(ci.total_amount_minor, 0) * COALESCE(ci.progress_percent, 0.0) / 100.0) AS INTEGER) > COALESCE(ci.billed_amount_minor, 0)",
                [org_id, project_id],
            )
            .await?;
        unbilled_sov_count = s_rows
            .next()
            .await?
            .and_then(|r| r.get::<i64>(0).ok())
            .unwrap_or(0);
        while s_rows.next().await?.is_some() {}
    }

    if unbilled_ts_count > 0 || approved_ms_count > 0 || unbilled_sov_count > 0 {
        if approved_ms_count > 0
            && unbilled_ts_count == 0
            && unbilled_sov_count == 0
            && invoices_enabled
        {
            return Ok(json!({
                "stage": 2,
                "key": "unbilled_work",
                "title": "Prepare invoice for milestone",
                "description": format!("{approved_ms_count} approved milestone(s) ready to invoice."),
                "action_label": "Prepare invoice for milestone",
                "action_kind": "invoice_milestone",
                "target_tab": "milestones",
                "target_id": next_approved_ms_id,
                "amount_minor": approved_ms_minor,
                "count": approved_ms_count,
            }));
        }
        return Ok(json!({
            "stage": 2,
            "key": "unbilled_work",
            "title": "Bill unbilled work",
            "description": "Approved, signed work is ready to invoice from Contracts.",
            "action_label": "Bill unbilled work",
            "action_kind": "tab",
            "target_tab": "contracts",
            "amount_minor": unbilled_ts_minor + approved_ms_minor,
            "count": unbilled_ts_count + approved_ms_count + unbilled_sov_count,
        }));
    }

    let mut issued_invoices_count = 0_i64;
    if invoices_enabled && table_exists(db, "documents").await? {
        let doc_cols = table_columns(db, "documents").await?;
        if doc_cols.contains("balance_due_minor")
            && doc_cols.contains("retention_amount_minor")
            && doc_cols.contains("retention_status")
        {
            let mut u_rows = db
                .query(
                    "SELECT COUNT(*),
                            COALESCE(SUM(MAX(0, COALESCE(balance_due_minor, 0) - CASE WHEN retention_status = 'held' THEN COALESCE(retention_amount_minor, 0) ELSE 0 END)), 0)
                     FROM documents
                     WHERE org_id = ? AND project_id = ? AND kind = 'invoice' AND archived_at IS NULL
                       AND status NOT IN ('draft', 'void', 'paid', 'paid_retention')
                       AND MAX(0, COALESCE(balance_due_minor, 0) - CASE WHEN retention_status = 'held' THEN COALESCE(retention_amount_minor, 0) ELSE 0 END) > 0",
                    [org_id, project_id],
                )
                .await?;
            let (unpaid_cnt, unpaid_minor) = if let Some(r) = u_rows.next().await? {
                (r.get::<i64>(0).unwrap_or(0), r.get::<i64>(1).unwrap_or(0))
            } else {
                (0, 0)
            };
            while u_rows.next().await?.is_some() {}
            if unpaid_cnt > 0 {
                return Ok(json!({
                    "stage": 3,
                    "key": "unpaid_balance",
                    "title": "Unpaid invoice balance",
                    "description": format!("{unpaid_cnt} issued invoice(s) have an unpaid balance due."),
                    "action_label": "Review invoices",
                    "action_kind": "tab",
                    "target_tab": "financials",
                    "amount_minor": unpaid_minor,
                    "count": unpaid_cnt,
                }));
            }

            let mut r_rows = db
                .query(
                    "SELECT COUNT(*), COALESCE(SUM(COALESCE(retention_amount_minor, 0)), 0)
                     FROM documents
                     WHERE org_id = ? AND project_id = ? AND kind = 'invoice' AND archived_at IS NULL
                       AND status NOT IN ('draft', 'void')
                       AND retention_status = 'held' AND COALESCE(retention_amount_minor, 0) > 0",
                    [org_id, project_id],
                )
                .await?;
            let (ret_cnt, ret_minor) = if let Some(r) = r_rows.next().await? {
                (r.get::<i64>(0).unwrap_or(0), r.get::<i64>(1).unwrap_or(0))
            } else {
                (0, 0)
            };
            while r_rows.next().await?.is_some() {}
            if ret_cnt > 0 {
                return Ok(json!({
                    "stage": 3,
                    "key": "retention_held",
                    "title": "Retention held",
                    "description": format!("Retention is held across {ret_cnt} invoice(s) awaiting release."),
                    "action_label": "Manage retention",
                    "action_kind": "tab",
                    "target_tab": "financials",
                    "amount_minor": ret_minor,
                    "count": ret_cnt,
                }));
            }
        }
        let mut i_rows = db
            .query(
                "SELECT COUNT(*) FROM documents
                 WHERE org_id = ? AND project_id = ? AND kind = 'invoice' AND archived_at IS NULL AND status NOT IN ('draft', 'void')",
                [org_id, project_id],
            )
            .await?;
        issued_invoices_count = i_rows
            .next()
            .await?
            .and_then(|r| r.get::<i64>(0).ok())
            .unwrap_or(0);
        while i_rows.next().await?.is_some() {}
    }

    if pending_ms_count > 0 {
        return Ok(json!({
            "stage": 1,
            "key": "approve_milestone",
            "title": "Approve next milestone",
            "description": format!("{pending_ms_count} pending milestone(s) awaiting approval."),
            "action_label": "Approve next milestone",
            "action_kind": "approve_milestone",
            "target_tab": "milestones",
            "target_id": next_pending_ms_id,
            "count": pending_ms_count,
        }));
    }

    Ok(json!({
        "stage": if issued_invoices_count > 0 { 3 } else { 1 },
        "key": "active_ready",
        "title": "Up to date",
        "description": "No pending approvals, unbilled work, or unpaid balances.",
        "action_label": "Open Contracts & claims",
        "action_kind": "tab",
        "target_tab": "contracts",
    }))
}

pub async fn save_project(
    db: &Connection,
    org_id: i64,
    payload: crate::routes::projects::ProjectPayload,
    project_id: Option<i64>,
    user_id: i64,
) -> Result<Value, AppError> {
    // If updating, verify the project exists in this org (matching FastAPI verify_child)
    let existing_project = if let Some(id) = project_id {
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
        Some(project)
    } else {
        None
    };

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
            let existing_client = existing_project
                .as_ref()
                .and_then(|project| project.get("client_id").and_then(Value::as_i64));
            if existing_client != Some(cid) {
                return Err(AppError::Conflict(
                    "Restore this client before assigning it to a project.".into(),
                ));
            }
        }
    }

    let existing_meta = existing_project.as_ref().and_then(|p| p.get("meta_json"));
    let merged_meta = crate::db::custom_fields::merge_and_validate_custom_fields(
        db,
        org_id,
        "project",
        existing_meta,
        &payload.meta_json,
        project_id.is_none(),
    )
    .await?;
    let meta_json_str = serde_json::to_string(&merged_meta).unwrap_or_else(|_| "{}".to_string());

    let org_currency = get_org_currency(db, org_id).await?;
    let eff_currency = payload
        .currency
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&org_currency)
        .to_string();
    let exp = currency_exponent(Some(&eff_currency));
    let contract_value = payload.contract_value.unwrap_or(0.0);
    let contract_value_minor: i64 = to_minor(contract_value, exp);
    let scope_text = payload.scope_text.clone();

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

    if let Some(ref scope) = scope_text {
        let _ = db
            .execute(
                "UPDATE projects SET scope_text = ?, updated_at = datetime('now') WHERE id = ? AND org_id = ?",
                [
                    LibsqlValue::Text(scope.clone()),
                    LibsqlValue::Integer(final_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await;
    }
    if payload
        .currency
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
    {
        let _ = db
            .execute(
                "UPDATE projects SET currency = ?, updated_at = datetime('now') WHERE id = ? AND org_id = ?",
                [
                    LibsqlValue::Text(eff_currency.clone()),
                    LibsqlValue::Integer(final_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await;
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

#[derive(Default, Clone)]
struct ExpenseBuckets {
    unlinked_labor_minor: i64,
    linked_labor_minor: i64,
    materials_minor: i64,
    equipment_minor: i64,
    subcontractor_minor: i64,
    travel_minor: i64,
    overhead_minor: i64,
    other_minor: i64,
    counted_count: i64,
    linked_count: i64,
}

impl ExpenseBuckets {
    fn non_labor_minor(&self) -> i64 {
        self.materials_minor
            + self.equipment_minor
            + self.subcontractor_minor
            + self.travel_minor
            + self.overhead_minor
            + self.other_minor
    }
}

#[derive(Default, Clone)]
struct TimesheetSummary {
    timesheet_or_payroll_labor_minor: i64,
    unrun_timesheet_labor_minor: i64,
    payroll_labor_minor: i64,
    regular_hours_milli: i64,
    overtime_hours_milli: i64,
    total_hours_milli: i64,
    count: i64,
    unbilled_minor: i64,
}

#[derive(Default, Clone)]
struct RevenueSummary {
    gross_invoiced_minor: i64,
    credit_notes_minor: i64,
    revenue_minor: i64,
    cash_collected_minor: i64,
    outstanding_receivable_minor: i64,
    unpaid_balance_minor: i64,
    retention_held_minor: i64,
    invoices_count: i64,
}

#[derive(Default, Clone)]
struct ContractScopeSummary {
    original_value_minor: i64,
    revised_value_minor: i64,
    lump_sum_revised_value_minor: i64,
    lpo_cap_minor: i64,
    estimated_value_minor: i64,
    rate_only_count: i64,
    lump_sum_count: i64,
    subcontractor_commitments_minor: i64,
}

impl ContractScopeSummary {
    fn pricing_mode(&self) -> &'static str {
        if self.rate_only_count > 0 && self.lump_sum_count == 0 {
            "RATE_ONLY"
        } else if self.rate_only_count > 0 && self.lump_sum_count > 0 {
            "MIXED"
        } else {
            "LUMP_SUM"
        }
    }
}

#[derive(Default, Clone)]
struct BudgetStatus {
    has_budget: bool,
    original_cost_minor: i64,
    revised_cost_minor: i64,
}

fn is_linked_labour_expense(
    source_timesheet_id: Option<i64>,
    source_payroll_run_id: Option<i64>,
    meta_raw: Option<&str>,
) -> bool {
    if source_timesheet_id.is_some() || source_payroll_run_id.is_some() {
        return true;
    }
    let Some(raw) = meta_raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(raw) else {
        return false;
    };
    if map.get("timesheet_id").and_then(Value::as_i64).is_some()
        || map.get("payroll_run_id").and_then(Value::as_i64).is_some()
        || map.get("payslip_id").and_then(Value::as_i64).is_some()
    {
        return true;
    }
    if map
        .get("timesheet_ids")
        .and_then(Value::as_array)
        .is_some_and(|arr| !arr.is_empty())
    {
        return true;
    }
    map.get("source").and_then(Value::as_str).is_some_and(|s| {
        matches!(
            s.trim().to_ascii_lowercase().as_str(),
            "payroll" | "timesheet"
        )
    })
}

fn classify_expense(
    buckets: &mut ExpenseBuckets,
    category: &str,
    amount_minor: i64,
    is_linked: bool,
) {
    match category.trim().to_ascii_lowercase().as_str() {
        "labor" | "labour" | "payroll" | "salaries" | "wages" => {
            if is_linked {
                buckets.linked_labor_minor += amount_minor;
                buckets.linked_count += 1;
            } else {
                buckets.unlinked_labor_minor += amount_minor;
                buckets.counted_count += 1;
            }
        }
        "material" | "materials" | "supply" | "supplies" => {
            buckets.materials_minor += amount_minor;
            buckets.counted_count += 1;
        }
        "equipment" | "machinery" | "tools" | "plant" => {
            buckets.equipment_minor += amount_minor;
            buckets.counted_count += 1;
        }
        "subcontractor" | "subcontracting" | "subcontractors" => {
            buckets.subcontractor_minor += amount_minor;
            buckets.counted_count += 1;
        }
        "travel" | "transport" | "transportation" | "mileage" => {
            buckets.travel_minor += amount_minor;
            buckets.counted_count += 1;
        }
        "overhead" | "office" | "utilities" | "admin" | "rent" => {
            buckets.overhead_minor += amount_minor;
            buckets.counted_count += 1;
        }
        _ => {
            buckets.other_minor += amount_minor;
            buckets.counted_count += 1;
        }
    }
}

/// Attributes only direct wage earnings (`category == "EARNING"` and `source_type == "timesheet"`)
/// from APPROVED/PAID non-archived payroll runs back to individual timesheet IDs.
/// Allowances (`component`), base monthly salary (`agreement`), reimbursements, and all
/// deductions (`DEDUCTION`) are intentionally excluded.
async fn payroll_wages_by_timesheet_for_org(
    db: &Connection,
    org_id: i64,
) -> Result<HashMap<i64, i64>, AppError> {
    let mut attributed: HashMap<i64, i64> = HashMap::new();
    if !table_exists(db, "payslips").await?
        || !table_exists(db, "payroll_runs").await?
        || !table_exists(db, "timesheets").await?
    {
        return Ok(attributed);
    }

    let mut ts_cost_by_id: HashMap<i64, i64> = HashMap::new();
    let ts_cols = table_columns(db, "timesheets").await?;
    let ts_arch_clause = if ts_cols.contains("archived_at") {
        " AND archived_at IS NULL"
    } else {
        ""
    };
    let ts_sql = format!(
        "SELECT id, COALESCE(cost_amount_minor, 0) FROM timesheets WHERE org_id = ?{ts_arch_clause}"
    );
    let mut ts_rows = db.query(&ts_sql, [org_id]).await?;
    while let Some(r) = ts_rows.next().await? {
        let tid = r.get::<i64>(0).unwrap_or(0);
        let cost = r.get::<i64>(1).unwrap_or(0);
        if tid > 0 {
            ts_cost_by_id.insert(tid, cost);
        }
    }
    while ts_rows.next().await?.is_some() {}

    let pr_cols = {
        let mut s = HashSet::new();
        let mut pr_info = db.query("PRAGMA table_info(payroll_runs)", ()).await?;
        while let Some(r) = pr_info.next().await? {
            if let Ok(name) = r.get::<String>(1) {
                s.insert(name);
            }
        }
        s
    };
    let pr_arch_clause = if pr_cols.contains("archived_at") {
        " AND pr.archived_at IS NULL"
    } else {
        ""
    };
    let sql = format!(
        "SELECT ps.line_items_json
         FROM payslips ps
         JOIN payroll_runs pr ON pr.id = ps.payroll_run_id AND pr.org_id = ps.org_id
         WHERE pr.org_id = ? AND pr.status IN ('APPROVED', 'PAID'){pr_arch_clause}"
    );
    let mut rows = db.query(&sql, [org_id]).await?;
    while let Some(r) = rows.next().await? {
        let raw = r.get::<Option<String>>(0)?.unwrap_or_default();
        let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        for item in items {
            let category = item.get("category").and_then(Value::as_str).unwrap_or("");
            let source_type = item
                .get("source_type")
                .and_then(Value::as_str)
                .unwrap_or("");
            if category != "EARNING" || source_type != "timesheet" {
                continue;
            }
            let amount_minor = item
                .get("amount_minor")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            if amount_minor == 0 {
                continue;
            }
            let source_ids: Vec<i64> = item
                .get("source_ids")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_i64)
                        .filter(|id| *id > 0)
                        .collect()
                })
                .unwrap_or_default();
            if source_ids.is_empty() {
                continue;
            }
            if source_ids.len() == 1 {
                *attributed.entry(source_ids[0]).or_insert(0) += amount_minor;
                continue;
            }
            let weights: Vec<i64> = source_ids
                .iter()
                .map(|id| ts_cost_by_id.get(id).copied().unwrap_or(0).max(0))
                .collect();
            let weight_sum: i64 = weights.iter().sum();
            let mut allocated = 0_i64;
            let last_idx = source_ids.len() - 1;
            for (idx, &tid) in source_ids.iter().enumerate() {
                let share = if idx == last_idx {
                    amount_minor - allocated
                } else if weight_sum > 0 {
                    round_div_half_away(
                        amount_minor as i128 * weights[idx] as i128,
                        weight_sum as i128,
                    )
                } else {
                    round_div_half_away(amount_minor as i128, source_ids.len() as i128)
                };
                allocated += share;
                *attributed.entry(tid).or_insert(0) += share;
            }
        }
    }
    while rows.next().await?.is_some() {}
    Ok(attributed)
}

async fn load_expense_buckets_map(
    db: &Connection,
    org_id: i64,
    project_id: Option<i64>,
    currency: &str,
) -> Result<HashMap<i64, ExpenseBuckets>, AppError> {
    let mut map: HashMap<i64, ExpenseBuckets> = HashMap::new();

    if table_exists(db, "project_expenses").await? {
        let pe_cols = table_columns(db, "project_expenses").await?;
        let arch_clause = if pe_cols.contains("archived_at") {
            " AND e.archived_at IS NULL"
        } else {
            ""
        };
        let ts_col = if pe_cols.contains("source_timesheet_id") {
            "e.source_timesheet_id"
        } else {
            "NULL"
        };
        let pr_col = if pe_cols.contains("source_payroll_run_id") {
            "e.source_payroll_run_id"
        } else {
            "NULL"
        };
        let meta_col = if pe_cols.contains("meta_json") {
            "e.meta_json"
        } else {
            "'{}'"
        };
        let type_col = if pe_cols.contains("type") {
            "COALESCE(e.type, 'Labor')"
        } else {
            "'Labor'"
        };
        let amt_col = if pe_cols.contains("amount_minor") {
            "COALESCE(e.amount_minor, 0)"
        } else {
            "0"
        };
        let pid_clause = if project_id.is_some() {
            " AND e.project_id = ?"
        } else {
            ""
        };
        let sql = format!(
            "SELECT e.project_id, {type_col}, {amt_col}, {ts_col}, {pr_col}, {meta_col}
             FROM project_expenses e
             JOIN projects p ON p.id = e.project_id
             WHERE p.org_id = ?{arch_clause}{pid_clause}"
        );
        let mut params = vec![LibsqlValue::Integer(org_id)];
        if let Some(pid) = project_id {
            params.push(LibsqlValue::Integer(pid));
        }
        let mut rows = db.query(&sql, params).await?;
        while let Some(r) = rows.next().await? {
            let pid = r.get::<i64>(0).unwrap_or(0);
            let cat = r.get::<Option<String>>(1)?.unwrap_or_default();
            let amt = r.get::<i64>(2).unwrap_or(0);
            let src_ts = r.get::<Option<i64>>(3).unwrap_or(None);
            let src_pr = r.get::<Option<i64>>(4).unwrap_or(None);
            let meta = r.get::<Option<String>>(5).unwrap_or(None);
            let linked = is_linked_labour_expense(src_ts, src_pr, meta.as_deref());
            classify_expense(map.entry(pid).or_default(), &cat, amt, linked);
        }
        while rows.next().await?.is_some() {}
    }

    if table_exists(db, "expenses").await? {
        let exp_cols = table_columns(db, "expenses").await?;
        let ts_col = if exp_cols.contains("source_timesheet_id") {
            "e.source_timesheet_id"
        } else {
            "NULL"
        };
        let pr_col = if exp_cols.contains("source_payroll_run_id") {
            "e.source_payroll_run_id"
        } else {
            "NULL"
        };
        let has_pe = table_exists(db, "project_expenses").await?;
        let legacy_dedup = if has_pe {
            " AND NOT (e.meta_json IS NOT NULL AND json_valid(e.meta_json)
                       AND json_extract(e.meta_json, '$.legacy_project_expense_id') IS NOT NULL
                       AND EXISTS (SELECT 1 FROM project_expenses pe
                                   WHERE pe.id = CAST(json_extract(e.meta_json, '$.legacy_project_expense_id') AS INTEGER)))"
        } else {
            ""
        };
        let pid_clause = if project_id.is_some() {
            " AND e.project_id = ?"
        } else {
            " AND e.project_id IS NOT NULL"
        };
        let sql = format!(
            "SELECT e.project_id, COALESCE(e.category, 'other'), COALESCE(e.amount_minor, 0),
                    {ts_col}, {pr_col}, e.meta_json
             FROM expenses e
             WHERE e.org_id = ?{pid_clause} AND e.status = 'POSTED'
               AND UPPER(COALESCE(NULLIF(TRIM(e.currency), ''), ?)) = UPPER(?){legacy_dedup}"
        );
        let mut params = vec![LibsqlValue::Integer(org_id)];
        if let Some(pid) = project_id {
            params.push(LibsqlValue::Integer(pid));
        }
        params.push(LibsqlValue::Text(currency.to_string()));
        params.push(LibsqlValue::Text(currency.to_string()));
        let mut rows = db.query(&sql, params).await?;
        while let Some(r) = rows.next().await? {
            let pid = r.get::<i64>(0).unwrap_or(0);
            let cat = r.get::<Option<String>>(1)?.unwrap_or_default();
            let amt = r.get::<i64>(2).unwrap_or(0);
            let src_ts = r.get::<Option<i64>>(3).unwrap_or(None);
            let src_pr = r.get::<Option<i64>>(4).unwrap_or(None);
            let meta = r.get::<Option<String>>(5).unwrap_or(None);
            let linked = is_linked_labour_expense(src_ts, src_pr, meta.as_deref());
            classify_expense(map.entry(pid).or_default(), &cat, amt, linked);
        }
        while rows.next().await?.is_some() {}
    }

    Ok(map)
}

async fn load_timesheet_summaries_map(
    db: &Connection,
    org_id: i64,
    project_id: Option<i64>,
    payroll_by_tid: &HashMap<i64, i64>,
) -> Result<HashMap<i64, TimesheetSummary>, AppError> {
    let mut map: HashMap<i64, TimesheetSummary> = HashMap::new();
    if !table_exists(db, "timesheets").await? {
        return Ok(map);
    }
    let ts_cols = table_columns(db, "timesheets").await?;
    let arch_clause = if ts_cols.contains("archived_at") {
        " AND archived_at IS NULL"
    } else {
        ""
    };
    let pid_clause = if project_id.is_some() {
        " AND project_id = ?"
    } else {
        " AND project_id IS NOT NULL"
    };
    let reg_milli_expr = if ts_cols.contains("regular_hours_milli") {
        "CASE WHEN COALESCE(regular_hours_milli, 0) > 0 THEN regular_hours_milli ELSE CAST(ROUND(COALESCE(regular_hours, 0.0) * 1000.0) AS INTEGER) END"
    } else {
        "CAST(ROUND(COALESCE(regular_hours, 0.0) * 1000.0) AS INTEGER)"
    };
    let ot_milli_expr = if ts_cols.contains("overtime_hours_milli") {
        "CASE WHEN COALESCE(overtime_hours_milli, 0) > 0 THEN overtime_hours_milli ELSE CAST(ROUND(COALESCE(overtime_hours, 0.0) * 1000.0) AS INTEGER) END"
    } else {
        "CAST(ROUND(COALESCE(overtime_hours, 0.0) * 1000.0) AS INTEGER)"
    };
    let tot_milli_expr = if ts_cols.contains("total_hours_milli") {
        "CASE WHEN COALESCE(total_hours_milli, 0) > 0 THEN total_hours_milli ELSE CAST(ROUND(COALESCE(total_hours, 0.0) * 1000.0) AS INTEGER) END"
    } else {
        "CAST(ROUND(COALESCE(total_hours, 0.0) * 1000.0) AS INTEGER)"
    };
    let sql = format!(
        "SELECT id, project_id, COALESCE(cost_amount_minor, 0), {reg_milli_expr}, {ot_milli_expr}, {tot_milli_expr},
                COALESCE(is_billable, 1), invoice_id, COALESCE(billable_amount_minor, 0)
         FROM timesheets
         WHERE org_id = ?{pid_clause}{arch_clause} AND status IN ('APPROVED', 'CLIENT_SIGNED', 'LOCKED')"
    );
    let mut params = vec![LibsqlValue::Integer(org_id)];
    if let Some(pid) = project_id {
        params.push(LibsqlValue::Integer(pid));
    }
    let mut rows = db.query(&sql, params).await?;
    while let Some(r) = rows.next().await? {
        let tid = r.get::<i64>(0).unwrap_or(0);
        let pid = r.get::<i64>(1).unwrap_or(0);
        let ts_cost = r.get::<i64>(2).unwrap_or(0);
        let reg_m = r.get::<i64>(3).unwrap_or(0);
        let ot_m = r.get::<i64>(4).unwrap_or(0);
        let tot_m = r.get::<i64>(5).unwrap_or(0);
        let is_billable = r.get::<i64>(6).unwrap_or(1) != 0;
        let invoice_id = r.get::<Option<i64>>(7).unwrap_or(None);
        let billable_minor = r.get::<i64>(8).unwrap_or(0);

        let entry = map.entry(pid).or_default();
        if let Some(&payroll_wage) = payroll_by_tid.get(&tid) {
            entry.payroll_labor_minor += payroll_wage;
            entry.timesheet_or_payroll_labor_minor += payroll_wage;
        } else {
            entry.unrun_timesheet_labor_minor += ts_cost;
            entry.timesheet_or_payroll_labor_minor += ts_cost;
        }
        entry.regular_hours_milli += reg_m;
        entry.overtime_hours_milli += ot_m;
        entry.total_hours_milli += tot_m;
        entry.count += 1;
        if is_billable && invoice_id.is_none() {
            entry.unbilled_minor += billable_minor;
        }
    }
    while rows.next().await?.is_some() {}
    Ok(map)
}

async fn load_revenue_summaries_map(
    db: &Connection,
    org_id: i64,
    project_id: Option<i64>,
    currency: &str,
) -> Result<HashMap<i64, RevenueSummary>, AppError> {
    let mut map: HashMap<i64, RevenueSummary> = HashMap::new();
    if !table_exists(db, "documents").await? {
        return Ok(map);
    }
    let doc_cols = table_columns(db, "documents").await?;
    let arch_clause = if doc_cols.contains("archived_at") {
        " AND archived_at IS NULL"
    } else {
        ""
    };
    let tax_expr = if doc_cols.contains("tax_amount_minor") {
        "COALESCE(tax_amount_minor, 0)"
    } else {
        "0"
    };
    let bal_expr = if doc_cols.contains("balance_due_minor") {
        "COALESCE(balance_due_minor, 0)"
    } else {
        "0"
    };
    let ret_amt_expr = if doc_cols.contains("retention_amount_minor") {
        "COALESCE(retention_amount_minor, 0)"
    } else {
        "0"
    };
    let ret_st_expr = if doc_cols.contains("retention_status") {
        "COALESCE(retention_status, 'held')"
    } else {
        "'held'"
    };
    let release_excl = if doc_cols.contains("meta_json") {
        "CASE WHEN meta_json IS NULL OR NOT json_valid(meta_json) OR COALESCE(json_extract(meta_json, '$.is_retention_release'), 0) != 1 THEN 1 ELSE 0 END"
    } else {
        "1"
    };
    let pid_clause = if project_id.is_some() {
        " AND project_id = ?"
    } else {
        " AND project_id IS NOT NULL"
    };

    let inv_sql = format!(
        "SELECT project_id,
                COALESCE(SUM(CASE WHEN ({release_excl}) = 1 THEN COALESCE(total_minor, 0) - {tax_expr} ELSE 0 END), 0),
                COALESCE(SUM({bal_expr}), 0),
                COALESCE(SUM(CASE WHEN status NOT IN ('paid', 'paid_retention') THEN MAX(0, {bal_expr} - CASE WHEN {ret_st_expr} = 'held' THEN {ret_amt_expr} ELSE 0 END) ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN {ret_st_expr} = 'held' THEN {ret_amt_expr} ELSE 0 END), 0),
                COUNT(*)
         FROM documents
         WHERE org_id = ?{pid_clause}{arch_clause} AND kind = 'invoice' AND currency = ? AND status NOT IN ('draft', 'void')
         GROUP BY project_id"
    );
    let mut params = vec![LibsqlValue::Integer(org_id)];
    if let Some(pid) = project_id {
        params.push(LibsqlValue::Integer(pid));
    }
    params.push(LibsqlValue::Text(currency.to_string()));
    let mut inv_rows = db.query(&inv_sql, params).await?;
    while let Some(r) = inv_rows.next().await? {
        let pid = r.get::<i64>(0).unwrap_or(0);
        let entry = map.entry(pid).or_default();
        entry.gross_invoiced_minor = r.get::<i64>(1).unwrap_or(0);
        entry.outstanding_receivable_minor = r.get::<i64>(2).unwrap_or(0);
        entry.unpaid_balance_minor = r.get::<i64>(3).unwrap_or(0);
        entry.retention_held_minor = r.get::<i64>(4).unwrap_or(0);
        entry.invoices_count = r.get::<i64>(5).unwrap_or(0);
    }
    while inv_rows.next().await?.is_some() {}

    if doc_cols.contains("credited_document_id") {
        let cn_arch_d = if doc_cols.contains("archived_at") {
            " AND d.archived_at IS NULL"
        } else {
            ""
        };
        let cn_arch_o = if doc_cols.contains("archived_at") {
            " AND orig.archived_at IS NULL"
        } else {
            ""
        };
        let cn_tax_d = if doc_cols.contains("tax_amount_minor") {
            "COALESCE(d.tax_amount_minor, 0)"
        } else {
            "0"
        };
        let cn_pid_filter = if project_id.is_some() {
            " AND COALESCE(d.project_id, orig.project_id) = ?"
        } else {
            " AND COALESCE(d.project_id, orig.project_id) IS NOT NULL"
        };
        let cn_sql = format!(
            "SELECT COALESCE(d.project_id, orig.project_id) AS pid,
                    COALESCE(SUM(COALESCE(d.total_minor, 0) - {cn_tax_d}), 0)
             FROM documents d
             LEFT JOIN documents orig ON orig.id = d.credited_document_id AND orig.org_id = d.org_id
             WHERE d.org_id = ? AND d.kind = 'credit_note' AND d.status = 'approved'
               AND d.currency = ?{cn_arch_d}
               AND (orig.id IS NULL OR (orig.kind = 'invoice' AND orig.currency = ? AND orig.status NOT IN ('draft', 'void'){cn_arch_o}))
               {cn_pid_filter}
             GROUP BY COALESCE(d.project_id, orig.project_id)"
        );
        let mut cn_params = vec![
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(currency.to_string()),
            LibsqlValue::Text(currency.to_string()),
        ];
        if let Some(pid) = project_id {
            cn_params.push(LibsqlValue::Integer(pid));
        }
        let mut cn_rows = db.query(&cn_sql, cn_params).await?;
        while let Some(r) = cn_rows.next().await? {
            let pid = r.get::<i64>(0).unwrap_or(0);
            let cn = r.get::<i64>(1).unwrap_or(0);
            map.entry(pid).or_default().credit_notes_minor += cn;
        }
        while cn_rows.next().await?.is_some() {}
    }

    for entry in map.values_mut() {
        entry.revenue_minor = entry.gross_invoiced_minor - entry.credit_notes_minor;
    }

    if table_exists(db, "invoice_payments").await? {
        let pay_cols = table_columns(db, "invoice_payments").await?;
        let pay_arch = if pay_cols.contains("archived_at") {
            " AND p.archived_at IS NULL"
        } else {
            ""
        };
        let doc_arch = if doc_cols.contains("archived_at") {
            " AND d.archived_at IS NULL"
        } else {
            ""
        };
        let d_pid = if project_id.is_some() {
            " AND d.project_id = ?"
        } else {
            " AND d.project_id IS NOT NULL"
        };
        let pay_sql = format!(
            "SELECT d.project_id, COALESCE(SUM(p.amount_minor), 0)
             FROM invoice_payments p
             JOIN documents d ON d.id = p.invoice_id AND d.org_id = p.org_id
             WHERE d.org_id = ?{d_pid} AND d.kind = 'invoice' AND d.currency = ?
               AND d.status NOT IN ('draft', 'void'){doc_arch}{pay_arch}
             GROUP BY d.project_id"
        );
        let mut pay_params = vec![LibsqlValue::Integer(org_id)];
        if let Some(pid) = project_id {
            pay_params.push(LibsqlValue::Integer(pid));
        }
        pay_params.push(LibsqlValue::Text(currency.to_string()));
        let mut pay_rows = db.query(&pay_sql, pay_params).await?;
        while let Some(r) = pay_rows.next().await? {
            let pid = r.get::<i64>(0).unwrap_or(0);
            let cash = r.get::<i64>(1).unwrap_or(0);
            map.entry(pid).or_default().cash_collected_minor = cash;
        }
        while pay_rows.next().await?.is_some() {}
        let credit_sql = format!(
            "SELECT d.project_id, COALESCE(SUM(a.amount_minor), 0) FROM customer_credit_applications a \
             JOIN customer_credit_receipts r ON r.org_id = a.org_id AND r.id = a.credit_id AND r.source_kind IN ('cash','legacy') \
             JOIN documents d ON d.org_id = a.org_id AND d.id = a.invoice_id \
             WHERE d.org_id = ?{d_pid} AND d.kind = 'invoice' AND d.currency = ? \
             AND d.status NOT IN ('draft', 'void') AND a.reversed_at IS NULL{doc_arch} GROUP BY d.project_id"
        );
        let mut credit_params = vec![LibsqlValue::Integer(org_id)];
        if let Some(pid) = project_id { credit_params.push(LibsqlValue::Integer(pid)); }
        credit_params.push(LibsqlValue::Text(currency.to_string()));
        let mut credit_rows = db.query(&credit_sql, credit_params).await?;
        while let Some(row) = credit_rows.next().await? {
            let pid = row.get::<i64>(0)?;
            let amount = row.get::<i64>(1)?;
            let entry = map.entry(pid).or_default();
            entry.cash_collected_minor = entry.cash_collected_minor.checked_add(amount).ok_or_else(|| AppError::Internal("Project cash total exceeds supported range.".into()))?;
        }
    }

    Ok(map)
}

async fn load_contract_scopes_map(
    db: &Connection,
    org_id: i64,
    project_id: Option<i64>,
) -> Result<HashMap<i64, ContractScopeSummary>, AppError> {
    let mut map: HashMap<i64, ContractScopeSummary> = HashMap::new();
    if !table_exists(db, "contracts").await? {
        return Ok(map);
    }
    let c_cols = table_columns(db, "contracts").await?;
    let arch_clause = if c_cols.contains("archived_at") {
        " AND archived_at IS NULL"
    } else {
        ""
    };
    let est_col = if c_cols.contains("estimated_value_minor") {
        "COALESCE(estimated_value_minor, 0)"
    } else {
        "0"
    };
    let cap_col = if c_cols.contains("lpo_cap_minor") {
        "COALESCE(lpo_cap_minor, 0)"
    } else {
        "0"
    };
    let pid_clause = if project_id.is_some() {
        " AND project_id = ?"
    } else {
        " AND project_id IS NOT NULL"
    };
    let sql = format!(
        "SELECT project_id, contract_type, COALESCE(billing_model, 'FIXED_PRICE'),
                COALESCE(original_value_minor, 0), COALESCE(revised_value_minor, 0),
                {est_col}, {cap_col}
         FROM contracts
         WHERE org_id = ?{pid_clause} AND status != 'TERMINATED'{arch_clause}"
    );
    let mut params = vec![LibsqlValue::Integer(org_id)];
    if let Some(pid) = project_id {
        params.push(LibsqlValue::Integer(pid));
    }
    let mut rows = db.query(&sql, params).await?;
    while let Some(r) = rows.next().await? {
        let pid = r.get::<i64>(0).unwrap_or(0);
        let c_type = r.get::<Option<String>>(1)?.unwrap_or_default();
        let b_model = r.get::<Option<String>>(2)?.unwrap_or_default();
        let orig = r.get::<i64>(3).unwrap_or(0);
        let rev = r.get::<i64>(4).unwrap_or(0);
        let est = r.get::<i64>(5).unwrap_or(0);
        let cap = r.get::<i64>(6).unwrap_or(0);

        let entry = map.entry(pid).or_default();
        if c_type == "SUBCONTRACTOR" {
            entry.subcontractor_commitments_minor += rev;
        } else if c_type == "CLIENT" {
            entry.original_value_minor += orig;
            entry.revised_value_minor += rev;
            entry.estimated_value_minor += est;
            entry.lpo_cap_minor += cap;
            if canonical_billing_category(&b_model) == "LUMP_SUM" {
                entry.lump_sum_count += 1;
                entry.lump_sum_revised_value_minor += rev;
            } else {
                entry.rate_only_count += 1;
            }
        }
    }
    while rows.next().await?.is_some() {}
    Ok(map)
}

async fn load_budget_statuses_map(
    db: &Connection,
    org_id: i64,
    project_id: Option<i64>,
) -> Result<HashMap<i64, BudgetStatus>, AppError> {
    let mut map: HashMap<i64, BudgetStatus> = HashMap::new();
    if !table_exists(db, "project_budgets").await? {
        return Ok(map);
    }
    let pid_clause = if project_id.is_some() {
        " AND project_id = ?"
    } else {
        ""
    };
    let b_sql = format!(
        "SELECT project_id, COALESCE(original_cost_minor, 0), COALESCE(revised_cost_minor, 0)
         FROM project_budgets WHERE org_id = ?{pid_clause}"
    );
    let mut b_params = vec![LibsqlValue::Integer(org_id)];
    if let Some(pid) = project_id {
        b_params.push(LibsqlValue::Integer(pid));
    }
    let mut b_rows = db.query(&b_sql, b_params).await?;
    while let Some(r) = b_rows.next().await? {
        let pid = r.get::<i64>(0).unwrap_or(0);
        let orig = r.get::<i64>(1).unwrap_or(0);
        let rev = r.get::<i64>(2).unwrap_or(0);
        let entry = map.entry(pid).or_default();
        entry.original_cost_minor = orig;
        entry.revised_cost_minor = rev;
        if orig > 0 || rev != 0 {
            entry.has_budget = true;
        }
    }
    while b_rows.next().await?.is_some() {}

    if table_exists(db, "project_budget_lines").await? {
        let l_sql = format!(
            "SELECT project_id, COUNT(*)
             FROM project_budget_lines
             WHERE org_id = ?{pid_clause} AND archived_at IS NULL
             GROUP BY project_id"
        );
        let mut l_params = vec![LibsqlValue::Integer(org_id)];
        if let Some(pid) = project_id {
            l_params.push(LibsqlValue::Integer(pid));
        }
        let mut l_rows = db.query(&l_sql, l_params).await?;
        while let Some(r) = l_rows.next().await? {
            let pid = r.get::<i64>(0).unwrap_or(0);
            let cnt = r.get::<i64>(1).unwrap_or(0);
            if cnt > 0 {
                map.entry(pid).or_default().has_budget = true;
            }
        }
        while l_rows.next().await?.is_some() {}
    }

    Ok(map)
}

fn bps_percent(numerator: i64, denominator: i64) -> (i64, f64) {
    if denominator <= 0 {
        return (0, 0.0);
    }
    let bps = round_div_half_away(numerator as i128 * 10_000, denominator as i128);
    (bps, (bps as f64) / 100.0)
}

pub async fn project_profitability(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    can_see_cost: bool,
) -> Result<Value, AppError> {
    let project = find_by_id(db, org_id, project_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;

    let currency = project
        .get("currency")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string)
        .unwrap_or(get_org_currency(db, org_id).await?);
    let exponent = currency_exponent(Some(&currency));

    // 1. Scope / Contract Value & Pricing Mode
    let scopes = load_contract_scopes_map(db, org_id, Some(project_id)).await?;
    let scope = scopes.get(&project_id).cloned().unwrap_or_default();
    let has_client_contracts = scope.rate_only_count + scope.lump_sum_count > 0;
    let (original_contract_value_minor, revised_contract_value_minor) = if has_client_contracts {
        (scope.original_value_minor, scope.revised_value_minor)
    } else {
        let orig = project
            .get("contract_value_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let co_total = if table_exists(db, "contract_change_orders").await? {
            let mut co_rows = db
                .query(
                    "SELECT COALESCE(SUM(c.amount_minor), 0)
                     FROM contract_change_orders c
                     JOIN contracts k ON k.id = c.contract_id
                     WHERE k.org_id = ? AND k.project_id = ? AND c.status = 'APPROVED'
                       AND k.archived_at IS NULL AND c.archived_at IS NULL",
                    [org_id, project_id],
                )
                .await?;
            let v = co_rows
                .next()
                .await?
                .and_then(|r| r.get::<i64>(0).ok())
                .unwrap_or(0);
            while co_rows.next().await?.is_some() {}
            v
        } else {
            0
        };
        (orig, orig + co_total)
    };
    let pricing_mode = scope.pricing_mode();

    // 2. Ex-VAT Revenue (net of approved credit notes, retention release excluded) & Cash
    let rev_map = load_revenue_summaries_map(db, org_id, Some(project_id), &currency).await?;
    let rev = rev_map.get(&project_id).cloned().unwrap_or_default();

    // 3. Labour (timesheets or wage-only payroll + unlinked manual labour expenses),
    //    Non-labour expenses (deduplicated across project_expenses & expenses), Reimbursements, Purchase Bills
    let payroll_by_tid = payroll_wages_by_timesheet_for_org(db, org_id).await?;
    let ts_map =
        load_timesheet_summaries_map(db, org_id, Some(project_id), &payroll_by_tid).await?;
    let ts = ts_map.get(&project_id).cloned().unwrap_or_default();

    let exp_map = load_expense_buckets_map(db, org_id, Some(project_id), &currency).await?;
    let exp = exp_map.get(&project_id).cloned().unwrap_or_default();

    let (reimbursements_minor, reimbursements_count) =
        if table_exists(db, "employee_reimbursements").await? {
            let mut reimb_rows = db
                .query(
                    "SELECT COALESCE(SUM(amount_minor), 0), COUNT(*)
                     FROM employee_reimbursements
                     WHERE org_id = ? AND project_id = ? AND status IN ('APPROVED', 'PAID')
                       AND archived_at IS NULL",
                    [org_id, project_id],
                )
                .await?;
            let res = if let Some(r) = reimb_rows.next().await? {
                (r.get::<i64>(0).unwrap_or(0), r.get::<i64>(1).unwrap_or(0))
            } else {
                (0, 0)
            };
            while reimb_rows.next().await?.is_some() {}
            res
        } else {
            (0, 0)
        };

    let purchase_bills_minor = if table_exists(db, "purchase_entries").await? {
        let mut pb_rows = db
            .query(
                "SELECT COALESCE(SUM(amount_minor), 0) FROM purchase_entries
                 WHERE org_id = ? AND project_id = ? AND entry_type = 'BILL'",
                [org_id, project_id],
            )
            .await?;
        let val = pb_rows
            .next()
            .await?
            .and_then(|r| r.get::<i64>(0).ok())
            .unwrap_or(0);
        while pb_rows.next().await?.is_some() {}
        val
    } else {
        0
    };

    // Unbilled milestones (Completed or Approved & unbilled)
    let unbilled_milestones_minor = if table_exists(db, "project_milestones").await? {
        let mut ms_rows = db
            .query(
                "SELECT COALESCE(SUM(amount_minor), 0) FROM project_milestones
                 WHERE project_id = ? AND archived_at IS NULL
                   AND status IN ('Completed', 'Approved') AND invoice_id IS NULL",
                [project_id],
            )
            .await?;
        let m = ms_rows
            .next()
            .await?
            .and_then(|r| r.get::<i64>(0).ok())
            .unwrap_or(0);
        while ms_rows.next().await?.is_some() {}
        m
    } else {
        0
    };
    let unbilled_work_minor = ts.unbilled_minor + unbilled_milestones_minor;

    // 4. Totals, Integer Margins, Budget & Forecast
    let total_labor_minor = ts.timesheet_or_payroll_labor_minor + exp.unlinked_labor_minor;
    let total_cost_minor =
        total_labor_minor + exp.non_labor_minor() + reimbursements_minor + purchase_bills_minor;
    let gross_profit_minor = rev.revenue_minor - total_cost_minor;
    let (gross_margin_bps, gross_margin_percent) =
        bps_percent(gross_profit_minor, rev.revenue_minor);

    let budget_map = load_budget_statuses_map(db, org_id, Some(project_id)).await?;
    let budget = budget_map.get(&project_id).cloned().unwrap_or_default();

    let forecast_base_minor = if pricing_mode == "MIXED" {
        scope.lump_sum_revised_value_minor + rev.revenue_minor
    } else {
        revised_contract_value_minor
    };
    let (forecast_available, forecast_unavailable_reason, forecast_profit_opt, forecast_margin_opt) =
        if pricing_mode == "RATE_ONLY" {
            (
                false,
                Some("Rate-only contracts track margin to date."),
                None,
                None,
            )
        } else if !budget.has_budget {
            (
                false,
                Some("Add a project budget to calculate forecast profit."),
                None,
                None,
            )
        } else {
            let forecast_cost_minor = budget.revised_cost_minor.max(total_cost_minor);
            let forecast_profit = forecast_base_minor - forecast_cost_minor;
            let (_, forecast_pct) = bps_percent(forecast_profit, forecast_base_minor);
            (true, None, Some(forecast_profit), Some(forecast_pct))
        };

    let (burn_bps, cost_burn_rate_percent) = if budget.has_budget && budget.revised_cost_minor > 0 {
        bps_percent(total_cost_minor, budget.revised_cost_minor)
    } else {
        bps_percent(total_cost_minor, revised_contract_value_minor)
    };
    let (invoiced_bps, invoiced_progress_percent) =
        bps_percent(rev.revenue_minor, revised_contract_value_minor);
    let (_, cash_realization_percent) = bps_percent(rev.cash_collected_minor, rev.revenue_minor);

    let is_over_budget = if budget.has_budget && budget.revised_cost_minor > 0 {
        total_cost_minor > budget.revised_cost_minor
    } else if revised_contract_value_minor > 0 {
        total_cost_minor > revised_contract_value_minor
    } else {
        false
    };
    let is_at_risk = is_over_budget
        || burn_bps > 9_000
        || (rev.revenue_minor > 0 && gross_margin_bps < 1_000)
        || (revised_contract_value_minor > 0 && burn_bps > invoiced_bps + 2_000);

    let regular_hours_milli = ts.regular_hours_milli;
    let overtime_hours_milli = ts.overtime_hours_milli;
    let total_hours_milli = ts.total_hours_milli;
    let labor_hours = json!({
        "regular_hours_milli": regular_hours_milli,
        "overtime_hours_milli": overtime_hours_milli,
        "total_hours_milli": total_hours_milli,
        "regular_hours": (round_div_half_away(regular_hours_milli as i128, 10) as f64) / 100.0,
        "overtime_hours": (round_div_half_away(overtime_hours_milli as i128, 10) as f64) / 100.0,
        "total_hours": (round_div_half_away(total_hours_milli as i128, 10) as f64) / 100.0,
    });

    let project_name = project
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    if !can_see_cost {
        return Ok(json!({
            "project_id": project_id,
            "project_name": project_name,
            "currency": currency,
            "pricing_mode": pricing_mode,
            "has_budget": Value::Null,
            "forecast_available": false,
            "cost_visible": false,
            "revenue": from_minor(rev.revenue_minor, exponent),
            "revenue_minor": rev.revenue_minor,
            "gross_invoiced_minor": rev.gross_invoiced_minor,
            "credit_notes_minor": rev.credit_notes_minor,
            "cost": Value::Null,
            "cost_minor": Value::Null,
            "profit": Value::Null,
            "profit_minor": Value::Null,
            "contract_value": from_minor(original_contract_value_minor, exponent),
            "contract_value_minor": original_contract_value_minor,
            "revised_contract_value": from_minor(revised_contract_value_minor, exponent),
            "revised_contract_value_minor": revised_contract_value_minor,
            "estimated_value_minor": (scope.estimated_value_minor > 0).then_some(scope.estimated_value_minor),
            "lpo_cap_minor": (scope.lpo_cap_minor > 0).then_some(scope.lpo_cap_minor),
            "cash_collected": from_minor(rev.cash_collected_minor, exponent),
            "cash_collected_minor": rev.cash_collected_minor,
            "outstanding_receivable": from_minor(rev.outstanding_receivable_minor, exponent),
            "outstanding_receivable_minor": rev.outstanding_receivable_minor,
            "unpaid_balance_minor": rev.unpaid_balance_minor,
            "retention_held": from_minor(rev.retention_held_minor, exponent),
            "retention_held_minor": rev.retention_held_minor,
            "unbilled_work": from_minor(unbilled_work_minor, exponent),
            "unbilled_work_minor": unbilled_work_minor,
            "labor_hours": labor_hours,
            "invoiced_progress_percent": invoiced_progress_percent,
            "cash_realization_percent": cash_realization_percent,
            "invoices_count": rev.invoices_count,
            "expenses_count": exp.counted_count + exp.linked_count,
            "timesheets_count": ts.count,
            "reimbursements_count": reimbursements_count,
        }));
    }

    let cost_breakdown = json!({
        "labor_minor": total_labor_minor,
        "labor": from_minor(total_labor_minor, exponent),
        "timesheet_or_payroll_labor_minor": ts.timesheet_or_payroll_labor_minor,
        "timesheet_labor_minor": ts.unrun_timesheet_labor_minor,
        "timesheet_labor": from_minor(ts.unrun_timesheet_labor_minor, exponent),
        "payroll_labor_minor": ts.payroll_labor_minor,
        "payroll_labor": from_minor(ts.payroll_labor_minor, exponent),
        "unlinked_labor_expense_minor": exp.unlinked_labor_minor,
        "unlinked_labor_expense": from_minor(exp.unlinked_labor_minor, exponent),
        "linked_labor_expense_minor": exp.linked_labor_minor,
        "linked_labor_expense": from_minor(exp.linked_labor_minor, exponent),
        "direct_labor_expense_minor": exp.unlinked_labor_minor,
        "direct_labor_expense": from_minor(exp.unlinked_labor_minor, exponent),
        "materials_minor": exp.materials_minor,
        "materials": from_minor(exp.materials_minor, exponent),
        "equipment_minor": exp.equipment_minor,
        "equipment": from_minor(exp.equipment_minor, exponent),
        "subcontractor_minor": exp.subcontractor_minor,
        "subcontractor": from_minor(exp.subcontractor_minor, exponent),
        "reimbursements_minor": reimbursements_minor,
        "reimbursements": from_minor(reimbursements_minor, exponent),
        "purchase_bills_minor": purchase_bills_minor,
        "purchase_bills": from_minor(purchase_bills_minor, exponent),
        "travel_minor": exp.travel_minor,
        "travel": from_minor(exp.travel_minor, exponent),
        "overhead_minor": exp.overhead_minor,
        "overhead": from_minor(exp.overhead_minor, exponent),
        "other_minor": exp.other_minor,
        "other": from_minor(exp.other_minor, exponent),
        "total_minor": total_cost_minor,
        "total": from_minor(total_cost_minor, exponent),
    });

    let mut out = match json!({
        "project_id": project_id,
        "project_name": project_name,
        "currency": currency,
        "pricing_mode": pricing_mode,
        "has_budget": budget.has_budget,
        "budget_cost_minor": budget.has_budget.then_some(budget.revised_cost_minor),
        "forecast_available": forecast_available,
        "forecast_unavailable_reason": forecast_unavailable_reason,
        "cost_visible": true,
        "revenue": from_minor(rev.revenue_minor, exponent),
        "cost": from_minor(total_cost_minor, exponent),
        "profit": from_minor(gross_profit_minor, exponent),
        "revenue_minor": rev.revenue_minor,
        "gross_invoiced_minor": rev.gross_invoiced_minor,
        "credit_notes_minor": rev.credit_notes_minor,
        "cost_minor": total_cost_minor,
        "profit_minor": gross_profit_minor,
        "contract_value": from_minor(original_contract_value_minor, exponent),
        "contract_value_minor": original_contract_value_minor,
        "revised_contract_value": from_minor(revised_contract_value_minor, exponent),
        "revised_contract_value_minor": revised_contract_value_minor,
        "estimated_value_minor": (scope.estimated_value_minor > 0).then_some(scope.estimated_value_minor),
        "lpo_cap_minor": (scope.lpo_cap_minor > 0).then_some(scope.lpo_cap_minor),
        "cash_collected": from_minor(rev.cash_collected_minor, exponent),
        "cash_collected_minor": rev.cash_collected_minor,
        "outstanding_receivable": from_minor(rev.outstanding_receivable_minor, exponent),
        "outstanding_receivable_minor": rev.outstanding_receivable_minor,
        "unpaid_balance_minor": rev.unpaid_balance_minor,
        "retention_held": from_minor(rev.retention_held_minor, exponent),
        "retention_held_minor": rev.retention_held_minor,
    }) {
        Value::Object(m) => m,
        _ => unreachable!(),
    };
    if let Value::Object(extra) = json!({
        "unbilled_work": from_minor(unbilled_work_minor, exponent),
        "unbilled_work_minor": unbilled_work_minor,
        "cost_breakdown": cost_breakdown,
        "labor_hours": labor_hours,
        "subcontractor_commitments": from_minor(scope.subcontractor_commitments_minor, exponent),
        "subcontractor_commitments_minor": scope.subcontractor_commitments_minor,
        "gross_margin_percent": gross_margin_percent,
        "forecast_profit": forecast_profit_opt.map(|m| from_minor(m, exponent)),
        "forecast_profit_minor": forecast_profit_opt,
        "forecast_margin_percent": forecast_margin_opt,
        "projected_profit": forecast_profit_opt.map(|m| from_minor(m, exponent)),
        "projected_profit_minor": forecast_profit_opt,
        "projected_margin_percent": forecast_margin_opt,
        "cost_burn_rate_percent": cost_burn_rate_percent,
        "invoiced_progress_percent": invoiced_progress_percent,
        "cash_realization_percent": cash_realization_percent,
        "is_over_budget": is_over_budget,
        "is_at_risk": is_at_risk,
        "invoices_count": rev.invoices_count,
        "expenses_count": exp.counted_count,
        "linked_expenses_count": exp.linked_count,
        "timesheets_count": ts.count,
        "reimbursements_count": reimbursements_count,
    }) {
        out.extend(extra);
    }

    Ok(Value::Object(out))
}

pub async fn portfolio_profitability_summary(
    db: &Connection,
    org_id: i64,
    can_see_cost: bool,
) -> Result<Value, AppError> {
    let currency = get_org_currency(db, org_id).await?;
    let exponent = currency_exponent(Some(&currency));

    let stmt = db
        .prepare(
            "SELECT id, name, status, contract_value_minor FROM projects WHERE org_id = ? AND archived_at IS NULL ORDER BY name ASC",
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

    let scopes = load_contract_scopes_map(db, org_id, None).await?;
    let mut co_map: HashMap<i64, i64> = HashMap::new();
    if table_exists(db, "contract_change_orders").await? {
        let mut co_rows = db
            .query(
                "SELECT k.project_id, COALESCE(SUM(c.amount_minor), 0)
                 FROM contract_change_orders c
                 JOIN contracts k ON k.id = c.contract_id
                 WHERE k.org_id = ? AND k.project_id IS NOT NULL AND c.status = 'APPROVED'
                   AND k.archived_at IS NULL AND c.archived_at IS NULL
                 GROUP BY k.project_id",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        while let Some(r) = co_rows.next().await? {
            let pid = r.get_value(0)?.as_integer().copied().unwrap_or(0);
            let co = r.get_value(1)?.as_integer().copied().unwrap_or(0);
            co_map.insert(pid, co);
        }
        while co_rows.next().await?.is_some() {}
    }

    let rev_map = load_revenue_summaries_map(db, org_id, None, &currency).await?;
    let payroll_by_tid = payroll_wages_by_timesheet_for_org(db, org_id).await?;
    let ts_map = load_timesheet_summaries_map(db, org_id, None, &payroll_by_tid).await?;
    let exp_map = load_expense_buckets_map(db, org_id, None, &currency).await?;
    let budget_map = load_budget_statuses_map(db, org_id, None).await?;

    let mut reimb_map: HashMap<i64, i64> = HashMap::new();
    if table_exists(db, "employee_reimbursements").await? {
        let mut reimb_rows = db
            .query(
                "SELECT project_id, COALESCE(SUM(amount_minor), 0)
                 FROM employee_reimbursements
                 WHERE org_id = ? AND project_id IS NOT NULL AND status IN ('APPROVED', 'PAID')
                   AND archived_at IS NULL
                 GROUP BY project_id",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        while let Some(r) = reimb_rows.next().await? {
            let pid = r.get_value(0)?.as_integer().copied().unwrap_or(0);
            let rmb = r.get_value(1)?.as_integer().copied().unwrap_or(0);
            reimb_map.insert(pid, rmb);
        }
        while reimb_rows.next().await?.is_some() {}
    }

    let mut pb_map: HashMap<i64, i64> = HashMap::new();
    if table_exists(db, "purchase_entries").await? {
        let mut pb_rows = db
            .query(
                "SELECT project_id, COALESCE(SUM(amount_minor), 0)
                 FROM purchase_entries
                 WHERE org_id = ? AND project_id IS NOT NULL AND entry_type = 'BILL'
                 GROUP BY project_id",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        while let Some(r) = pb_rows.next().await? {
            let pid = r.get_value(0)?.as_integer().copied().unwrap_or(0);
            let pb = r.get_value(1)?.as_integer().copied().unwrap_or(0);
            pb_map.insert(pid, pb);
        }
        while pb_rows.next().await?.is_some() {}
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
        let scope = scopes.get(p_id).cloned().unwrap_or_default();
        let has_contracts = scope.rate_only_count + scope.lump_sum_count > 0;
        let (cv_m, rcv_m) = if has_contracts {
            (scope.original_value_minor, scope.revised_value_minor)
        } else {
            let co_total = co_map.get(p_id).copied().unwrap_or(0);
            (*project_contract_minor, *project_contract_minor + co_total)
        };
        let pricing_mode = scope.pricing_mode();
        let rev = rev_map.get(p_id).cloned().unwrap_or_default();
        let ts = ts_map.get(p_id).cloned().unwrap_or_default();
        let exp = exp_map.get(p_id).cloned().unwrap_or_default();
        let budget = budget_map.get(p_id).cloned().unwrap_or_default();
        let reimb_m = reimb_map.get(p_id).copied().unwrap_or(0);
        let pb_m = pb_map.get(p_id).copied().unwrap_or(0);

        let rev_m = rev.revenue_minor;
        let cash_m = rev.cash_collected_minor;
        let cost_m = ts.timesheet_or_payroll_labor_minor
            + exp.unlinked_labor_minor
            + exp.non_labor_minor()
            + reimb_m
            + pb_m;
        let profit_m = rev_m - cost_m;
        let (margin_bps, gross_margin_percent) = bps_percent(profit_m, rev_m);
        let (burn_bps, cost_burn_rate_percent) =
            if budget.has_budget && budget.revised_cost_minor > 0 {
                bps_percent(cost_m, budget.revised_cost_minor)
            } else {
                bps_percent(cost_m, rcv_m)
            };
        let (inv_bps, invoiced_progress_percent) = bps_percent(rev_m, rcv_m);
        let is_over_budget = if budget.has_budget && budget.revised_cost_minor > 0 {
            cost_m > budget.revised_cost_minor
        } else {
            rcv_m > 0 && cost_m > rcv_m
        };
        let is_at_risk = is_over_budget
            || burn_bps > 9_000
            || (rev_m > 0 && margin_bps < 1_000)
            || (rcv_m > 0 && burn_bps > inv_bps + 2_000);

        if p_status.eq_ignore_ascii_case("active") {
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

        if can_see_cost {
            project_summaries.push(json!({
                "id": p_id,
                "name": p_name,
                "status": p_status,
                "currency": currency,
                "pricing_mode": pricing_mode,
                "has_budget": budget.has_budget,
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
        } else {
            project_summaries.push(json!({
                "id": p_id,
                "name": p_name,
                "status": p_status,
                "currency": currency,
                "pricing_mode": pricing_mode,
                "contract_value": from_minor(cv_m, exponent),
                "contract_value_minor": cv_m,
                "revised_contract_value": from_minor(rcv_m, exponent),
                "revised_contract_value_minor": rcv_m,
                "revenue": from_minor(rev_m, exponent),
                "revenue_minor": rev_m,
                "cost": Value::Null,
                "cost_minor": Value::Null,
                "profit": Value::Null,
                "profit_minor": Value::Null,
                "invoiced_progress_percent": invoiced_progress_percent,
                "cash_collected": from_minor(cash_m, exponent),
                "cash_collected_minor": cash_m,
            }));
        }
    }

    let portfolio_profit_minor = portfolio_revenue_minor - portfolio_cost_minor;
    let (_, portfolio_margin) = bps_percent(portfolio_profit_minor, portfolio_revenue_minor);
    let (_, portfolio_burn) = bps_percent(portfolio_cost_minor, portfolio_revised_minor);

    if !can_see_cost {
        return Ok(json!({
            "currency": currency,
            "cost_visible": false,
            "total_projects": project_rows.len(),
            "active_projects": active_count,
            "at_risk_projects_count": Value::Null,
            "over_budget_projects_count": Value::Null,
            "portfolio_contract_value": from_minor(portfolio_contract_minor, exponent),
            "portfolio_contract_value_minor": portfolio_contract_minor,
            "portfolio_revised_contract_value": from_minor(portfolio_revised_minor, exponent),
            "portfolio_revised_contract_value_minor": portfolio_revised_minor,
            "portfolio_revenue": from_minor(portfolio_revenue_minor, exponent),
            "portfolio_revenue_minor": portfolio_revenue_minor,
            "portfolio_cost": Value::Null,
            "portfolio_cost_minor": Value::Null,
            "portfolio_profit": Value::Null,
            "portfolio_profit_minor": Value::Null,
            "portfolio_margin_percent": Value::Null,
            "portfolio_cash_collected": from_minor(portfolio_cash_minor, exponent),
            "portfolio_cash_collected_minor": portfolio_cash_minor,
            "portfolio_burn_rate_percent": Value::Null,
            "projects": project_summaries,
        }));
    }

    Ok(json!({
        "currency": currency,
        "cost_visible": true,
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

#[derive(Debug, Clone, serde::Deserialize)]
pub struct AuthorizeProjectPayload {
    pub method: String,
    #[serde(default)]
    pub reference: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub attachment_id: Option<i64>,
    #[serde(default)]
    pub contract_id: Option<i64>,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
pub struct ProjectDocumentPayload {
    #[serde(default = "default_doc_type")]
    pub doc_type: String,
    pub title: String,
    #[serde(default)]
    pub reference: String,
    #[serde(default)]
    pub contract_id: Option<i64>,
    #[serde(default)]
    pub attachment_id: Option<i64>,
    #[serde(default)]
    pub notes: String,
}

fn default_doc_type() -> String {
    "OTHER".to_string()
}

pub async fn authorize_project(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    user_id: i64,
    payload: AuthorizeProjectPayload,
) -> Result<Value, AppError> {
    let method = payload.method.trim().to_ascii_uppercase();
    let doc_type = match method.as_str() {
        "CONTRACT_SIGNED" | "SIGNED_CONTRACT" => "SIGNED_CONTRACT",
        "LPO" => "LPO",
        "LOA" => "LOA",
        _ => {
            return Err(AppError::UnprocessableEntity(
                "Authorization method must be CONTRACT_SIGNED, LPO, or LOA".to_string(),
            ));
        }
    };
    let canonical_method = if doc_type == "SIGNED_CONTRACT" {
        "CONTRACT_SIGNED"
    } else {
        doc_type
    };
    let reference = payload.reference.trim().to_string();
    if matches!(canonical_method, "LPO" | "LOA") && reference.is_empty() {
        return Err(AppError::UnprocessableEntity(format!(
            "{} authorization requires a reference number",
            canonical_method
        )));
    }

    let project = find_by_id(db, org_id, project_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if project.get("archived_at").is_some_and(|v| !v.is_null()) {
        return Err(AppError::Conflict(
            "Restore this project before authorizing it.".to_string(),
        ));
    }

    if let Some(att_id) = payload.attachment_id {
        let att = crate::db::verify_child(db, org_id, "attachments", att_id).await?;
        let owner_type = att.get("owner_type").and_then(|v| v.as_str()).unwrap_or("");
        let owner_id = att.get("owner_id").and_then(|v| v.as_i64()).unwrap_or(0);
        if owner_type != "project" || owner_id != project_id {
            return Err(AppError::UnprocessableEntity(
                "Attachment does not belong to this project.".to_string(),
            ));
        }
    }

    let target_contract_id = if let Some(cid) = payload.contract_id {
        let c = crate::db::verify_child(db, org_id, "contracts", cid).await?;
        if c.get("project_id").and_then(|v| v.as_i64()) != Some(project_id) {
            return Err(AppError::UnprocessableEntity(
                "Contract does not belong to this project.".to_string(),
            ));
        }
        Some(cid)
    } else {
        let stmt = db
            .prepare(
                "SELECT id FROM contracts
                 WHERE org_id = ? AND project_id = ? AND contract_type = 'CLIENT' AND archived_at IS NULL
                 ORDER BY id ASC LIMIT 1",
            )
            .await?;
        let mut rows = stmt.query([org_id, project_id]).await?;
        let cid = rows.next().await?.and_then(|r| r.get::<i64>(0).ok());
        while rows.next().await?.is_some() {}
        cid
    };

    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;

    tx.execute(
        "UPDATE projects
         SET status = CASE WHEN status = 'Pending contract' OR status = 'Draft' THEN 'Active' ELSE status END,
             lpo_reference = CASE WHEN ? != '' THEN ? ELSE lpo_reference END,
             authorized_at = COALESCE(authorized_at, datetime('now')),
             authorized_by_user_id = COALESCE(authorized_by_user_id, ?),
             updated_at = datetime('now')
         WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Text(reference.clone()),
            LibsqlValue::Text(reference.clone()),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
        ],
    )
    .await?;

    if canonical_method == "CONTRACT_SIGNED" {
        tx.execute(
            "UPDATE contracts
             SET status = CASE WHEN status = 'DRAFT' THEN 'ACTIVE' ELSE status END,
                 authorization_method = ?,
                 authorization_ref = CASE WHEN ? != '' THEN ? ELSE authorization_ref END,
                 authorized_at = COALESCE(authorized_at, datetime('now')),
                 authorized_by_user_id = COALESCE(authorized_by_user_id, ?),
                 signed_at = COALESCE(signed_at, datetime('now')),
                 signed_by_user_id = COALESCE(signed_by_user_id, ?),
                 signed_attachment_id = COALESCE(?, signed_attachment_id),
                 updated_at = datetime('now')
             WHERE org_id = ? AND project_id = ? AND contract_type = 'CLIENT'
               AND status IN ('DRAFT', 'ACTIVE') AND archived_at IS NULL
               AND (? IS NULL OR id = ?)",
            [
                LibsqlValue::Text(canonical_method.to_string()),
                LibsqlValue::Text(reference.clone()),
                LibsqlValue::Text(reference.clone()),
                LibsqlValue::Integer(user_id),
                LibsqlValue::Integer(user_id),
                payload
                    .attachment_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(project_id),
                target_contract_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                target_contract_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
            ],
        )
        .await?;
    } else {
        tx.execute(
            "UPDATE contracts
             SET status = CASE WHEN status = 'DRAFT' THEN 'ACTIVE' ELSE status END,
                 authorization_method = ?,
                 authorization_ref = ?,
                 authorized_at = COALESCE(authorized_at, datetime('now')),
                 authorized_by_user_id = COALESCE(authorized_by_user_id, ?),
                 updated_at = datetime('now')
             WHERE org_id = ? AND project_id = ? AND contract_type = 'CLIENT'
               AND status IN ('DRAFT', 'ACTIVE') AND archived_at IS NULL
               AND (? IS NULL OR id = ?)",
            [
                LibsqlValue::Text(canonical_method.to_string()),
                LibsqlValue::Text(reference.clone()),
                LibsqlValue::Integer(user_id),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(project_id),
                target_contract_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                target_contract_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
            ],
        )
        .await?;
    }

    let doc_title = payload
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            if reference.is_empty() {
                "Signed Contract".to_string()
            } else {
                format!("{} {}", doc_type, reference)
            }
        });

    tx.execute(
        "INSERT INTO project_documents (
            org_id, project_id, contract_id, doc_type, title, reference,
            attachment_id, notes, uploaded_by_user_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
            target_contract_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(doc_type.to_string()),
            LibsqlValue::Text(doc_title),
            LibsqlValue::Text(reference.clone()),
            payload
                .attachment_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(payload.notes.clone()),
            LibsqlValue::Integer(user_id),
        ],
    )
    .await?;
    let doc_id = tx.last_insert_rowid();

    emit_event(
        &tx,
        org_id,
        "project.authorized",
        "projects",
        project_id,
        Some(&serde_json::json!({
            "method": canonical_method,
            "reference": reference,
            "contract_id": target_contract_id,
            "document_id": doc_id,
        })),
        Some(user_id),
    )
    .await?;

    if let Some(cid) = target_contract_id {
        emit_event(
            &tx,
            org_id,
            "contract.activated",
            "contracts",
            cid,
            Some(&serde_json::json!({
                "project_id": project_id,
                "method": canonical_method,
                "reference": reference,
            })),
            Some(user_id),
        )
        .await?;
    }

    tx.commit().await?;

    let updated_project = find_by_id(db, org_id, project_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    let updated_contract = if let Some(cid) = target_contract_id {
        crate::db::contracts::get_contract(db, org_id, cid).await?
    } else {
        None
    };
    let doc = crate::db::verify_child(db, org_id, "project_documents", doc_id).await?;

    Ok(serde_json::json!({
        "project": updated_project,
        "contract": updated_contract,
        "document": doc,
    }))
}

pub async fn list_project_documents(
    db: &Connection,
    org_id: i64,
    project_id: i64,
) -> Result<Vec<Value>, AppError> {
    crate::db::verify_child(db, org_id, "projects", project_id).await?;
    let stmt = db
        .prepare(
            "SELECT pd.*, a.filename AS attachment_filename, a.mime_type AS attachment_mime_type,
                    a.size_bytes AS attachment_size_bytes
             FROM project_documents pd
             LEFT JOIN attachments a ON a.id = pd.attachment_id AND a.org_id = pd.org_id
             WHERE pd.org_id = ? AND pd.project_id = ? AND pd.archived_at IS NULL
             ORDER BY pd.created_at DESC, pd.id DESC",
        )
        .await?;
    let mut rows = stmt.query([org_id, project_id]).await?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().await? {
        out.push(row_to_json(&row)?);
    }
    while rows.next().await?.is_some() {}
    Ok(out)
}

pub async fn create_project_document(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    user_id: i64,
    payload: ProjectDocumentPayload,
) -> Result<Value, AppError> {
    crate::db::verify_child(db, org_id, "projects", project_id).await?;
    let doc_type = payload.doc_type.trim().to_ascii_uppercase();
    if !matches!(
        doc_type.as_str(),
        "LPO" | "LOA" | "SIGNED_CONTRACT" | "SIGNED_TIMESHEET" | "OTHER"
    ) {
        return Err(AppError::UnprocessableEntity(
            "doc_type must be LPO, LOA, SIGNED_CONTRACT, SIGNED_TIMESHEET, or OTHER".to_string(),
        ));
    }
    let title = payload.title.trim().to_string();
    if title.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Document title is required".to_string(),
        ));
    }
    if let Some(cid) = payload.contract_id {
        let c = crate::db::verify_child(db, org_id, "contracts", cid).await?;
        if c.get("project_id").and_then(|v| v.as_i64()) != Some(project_id) {
            return Err(AppError::UnprocessableEntity(
                "Contract does not belong to this project.".to_string(),
            ));
        }
    }
    if let Some(att_id) = payload.attachment_id {
        let att = crate::db::verify_child(db, org_id, "attachments", att_id).await?;
        if att.get("owner_type").and_then(|v| v.as_str()) != Some("project")
            || att.get("owner_id").and_then(|v| v.as_i64()) != Some(project_id)
        {
            return Err(AppError::UnprocessableEntity(
                "Attachment does not belong to this project.".to_string(),
            ));
        }
    }

    db.execute(
        "INSERT INTO project_documents (
            org_id, project_id, contract_id, doc_type, title, reference,
            attachment_id, notes, uploaded_by_user_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
            payload
                .contract_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(doc_type.clone()),
            LibsqlValue::Text(title.clone()),
            LibsqlValue::Text(payload.reference.trim().to_string()),
            payload
                .attachment_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(payload.notes.clone()),
            LibsqlValue::Integer(user_id),
        ],
    )
    .await?;
    let id = db.last_insert_rowid();

    emit_event(
        db,
        org_id,
        "project_document.created",
        "project_documents",
        id,
        Some(&serde_json::json!({
            "project_id": project_id,
            "doc_type": doc_type,
            "title": title,
        })),
        Some(user_id),
    )
    .await?;

    crate::db::verify_child(db, org_id, "project_documents", id).await
}

pub async fn delete_project_document(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    doc_id: i64,
    user_id: i64,
) -> Result<(), AppError> {
    let doc = crate::db::verify_child(db, org_id, "project_documents", doc_id).await?;
    if doc.get("project_id").and_then(|v| v.as_i64()) != Some(project_id) {
        return Err(AppError::ResourceNotFound);
    }
    db.execute(
        "UPDATE project_documents SET archived_at = datetime('now')
         WHERE org_id = ? AND project_id = ? AND id = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
            LibsqlValue::Integer(doc_id),
        ],
    )
    .await?;
    emit_event(
        db,
        org_id,
        "project_document.archived",
        "project_documents",
        doc_id,
        Some(&serde_json::json!({ "project_id": project_id })),
        Some(user_id),
    )
    .await?;
    Ok(())
}
