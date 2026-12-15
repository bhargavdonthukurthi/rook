use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::db::documents::{currency_exponent, from_minor};
use crate::db::{emit_event, row_to_json};
use crate::error::AppError;

/// Integer division rounding ties (r * 2 >= den) half away from zero.
pub fn round_div_half_away(num: i128, den: i128) -> i64 {
    if den == 0 {
        return 0;
    }
    let sign = if (num < 0) ^ (den < 0) { -1i128 } else { 1i128 };
    let abs_num = num.abs();
    let abs_den = den.abs();
    let q = abs_num / abs_den;
    let r = abs_num % abs_den;
    let rounded = if r * 2 >= abs_den { q + 1 } else { q };
    (sign * rounded) as i64
}

fn default_line_type() -> String {
    "LABOUR".to_string()
}

fn default_provided_by() -> String {
    "OUR_COMPANY".to_string()
}

fn default_headcount() -> i64 {
    1
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ProjectBudgetHeaderPayload {
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub currency: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ProjectBudgetLinePayload {
    #[serde(default = "default_line_type")]
    pub line_type: String,
    #[serde(default)]
    pub trade: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_headcount")]
    pub headcount: i64,
    #[serde(default)]
    pub planned_hours_milli: i64,
    #[serde(default)]
    pub cost_rate_minor: i64,
    #[serde(default = "default_provided_by")]
    pub provided_by: String,
    #[serde(default)]
    pub sort_order: i64,
}

pub fn normalize_line_type(raw: &str) -> Result<&'static str, AppError> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "LABOUR" | "LABOR" => Ok("LABOUR"),
        "SITE_COST" | "SITE" | "OVERHEAD" => Ok("SITE_COST"),
        _ => Err(AppError::UnprocessableEntity(
            "Budget line type must be LABOUR or SITE_COST".to_string(),
        )),
    }
}

pub fn normalize_provided_by(raw: &str) -> Result<&'static str, AppError> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "OUR_COMPANY" | "US" | "COMPANY" => Ok("OUR_COMPANY"),
        "CLIENT" => Ok("CLIENT"),
        _ => Err(AppError::UnprocessableEntity(
            "Provided by must be OUR_COMPANY or CLIENT".to_string(),
        )),
    }
}

/// Computes planned integer minor cost for a budget line with zero floats:
/// - `CLIENT` items always contribute `0` cost to our budget.
/// - `LABOUR` = `round_div_half_away(headcount * planned_hours_milli * cost_rate_minor, 1000)`.
/// - `SITE_COST` = `cost_rate_minor` (line cost for our company).
pub fn compute_budget_line_amount_minor(
    line_type: &str,
    provided_by: &str,
    headcount: i64,
    planned_hours_milli: i64,
    cost_rate_minor: i64,
) -> Result<i64, AppError> {
    if headcount < 0 || planned_hours_milli < 0 || cost_rate_minor < 0 {
        return Err(AppError::UnprocessableEntity(
            "Budget headcount, hours, and cost rate cannot be negative".to_string(),
        ));
    }
    if provided_by == "CLIENT" {
        return Ok(0);
    }
    match line_type {
        "LABOUR" => {
            if headcount == 0 {
                return Err(AppError::UnprocessableEntity(
                    "Labour budget line headcount must be at least 1".to_string(),
                ));
            }
            let total_person_hours = (headcount as i128)
                .checked_mul(planned_hours_milli as i128)
                .and_then(|v| v.checked_mul(cost_rate_minor as i128))
                .ok_or_else(|| {
                    AppError::UnprocessableEntity("Budget line amount overflows limit".to_string())
                })?;
            Ok(round_div_half_away(total_person_hours, 1000))
        }
        "SITE_COST" => Ok(cost_rate_minor),
        _ => Err(AppError::UnprocessableEntity(
            "Budget line type must be LABOUR or SITE_COST".to_string(),
        )),
    }
}

fn shape_budget_header(row: &Value) -> Value {
    let currency = row
        .get("currency")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("AED")
        .to_string();
    let exp = currency_exponent(Some(&currency));
    let orig_m = row
        .get("original_cost_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let rev_m = row
        .get("revised_cost_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    json!({
        "id": row.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
        "org_id": row.get("org_id").and_then(|v| v.as_i64()).unwrap_or(0),
        "project_id": row.get("project_id").and_then(|v| v.as_i64()).unwrap_or(0),
        "source_quote_id": row.get("source_quote_id").and_then(|v| v.as_i64()),
        "currency": currency,
        "original_cost_minor": orig_m,
        "original_cost": from_minor(orig_m, exp),
        "revised_cost_minor": rev_m,
        "revised_cost": from_minor(rev_m, exp),
        "notes": row.get("notes").and_then(|v| v.as_str()).unwrap_or(""),
        "created_at": row.get("created_at").and_then(|v| v.as_str()).unwrap_or(""),
        "updated_at": row.get("updated_at").and_then(|v| v.as_str()).unwrap_or(""),
    })
}

fn shape_budget_line(row: &Value, currency: &str) -> Value {
    let exp = currency_exponent(Some(currency));
    let cost_rate_minor = row
        .get("cost_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let orig_minor = row
        .get("original_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let rev_minor = row
        .get("revised_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let hours_milli = row
        .get("planned_hours_milli")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let headcount = row.get("headcount").and_then(|v| v.as_i64()).unwrap_or(1);
    json!({
        "id": row.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
        "org_id": row.get("org_id").and_then(|v| v.as_i64()).unwrap_or(0),
        "budget_id": row.get("budget_id").and_then(|v| v.as_i64()).unwrap_or(0),
        "project_id": row.get("project_id").and_then(|v| v.as_i64()).unwrap_or(0),
        "line_type": row.get("line_type").and_then(|v| v.as_str()).unwrap_or("LABOUR"),
        "trade": row.get("trade").and_then(|v| v.as_str()).unwrap_or(""),
        "description": row.get("description").and_then(|v| v.as_str()).unwrap_or(""),
        "headcount": headcount,
        "planned_hours_milli": hours_milli,
        "total_hours_milli": headcount.saturating_mul(hours_milli),
        "cost_rate_minor": cost_rate_minor,
        "cost_rate": from_minor(cost_rate_minor, exp),
        "original_amount_minor": orig_minor,
        "original_amount": from_minor(orig_minor, exp),
        "revised_amount_minor": rev_minor,
        "revised_amount": from_minor(rev_minor, exp),
        "provided_by": row.get("provided_by").and_then(|v| v.as_str()).unwrap_or("OUR_COMPANY"),
        "sort_order": row.get("sort_order").and_then(|v| v.as_i64()).unwrap_or(0),
        "created_at": row.get("created_at").and_then(|v| v.as_str()).unwrap_or(""),
        "updated_at": row.get("updated_at").and_then(|v| v.as_str()).unwrap_or(""),
    })
}

async fn resolve_project_currency(db: &Connection, org_id: i64, project_id: i64) -> String {
    if let Ok(Some(proj)) = crate::db::projects::find_by_id(db, org_id, project_id).await
        && let Some(curr) = proj
            .get("currency")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
    {
        return curr.to_string();
    }
    if let Ok(mut rows) = db
        .query("SELECT currency FROM orgs WHERE id = ?", [org_id])
        .await
        && let Ok(Some(r)) = rows.next().await
        && let Ok(c) = r.get::<String>(0)
        && !c.trim().is_empty()
    {
        return c;
    }
    "AED".to_string()
}

pub async fn ensure_project_budget(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    currency: Option<&str>,
    user_id: i64,
) -> Result<Value, AppError> {
    let curr = match currency.filter(|s| !s.trim().is_empty()) {
        Some(c) => c.to_string(),
        None => resolve_project_currency(db, org_id, project_id).await,
    };
    db.execute(
        "INSERT OR IGNORE INTO project_budgets (
            org_id, project_id, source_quote_id, currency, original_cost_minor, revised_cost_minor, notes, created_by_user_id
         ) VALUES (?, ?, NULL, ?, 0, 0, '', ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
            LibsqlValue::Text(curr),
            LibsqlValue::Integer(user_id),
        ],
    )
    .await?;

    let mut rows = db
        .query(
            "SELECT * FROM project_budgets WHERE org_id = ? AND project_id = ? LIMIT 1",
            [org_id, project_id],
        )
        .await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let val = row_to_json(&row)?;
    while rows.next().await?.is_some() {}
    Ok(val)
}

/// Recomputes `project_budgets.original_cost_minor` (sum of active lines) and
/// `project_budgets.revised_cost_minor` (original + approved applied change orders).
pub async fn recompute_project_budget_totals(
    db: &Connection,
    org_id: i64,
    project_id: i64,
) -> Result<(i64, i64, i64), AppError> {
    let mut line_rows = db
        .query(
            "SELECT COALESCE(SUM(original_amount_minor), 0)
             FROM project_budget_lines
             WHERE org_id = ? AND project_id = ? AND archived_at IS NULL",
            [org_id, project_id],
        )
        .await?;
    let original_cost_minor = line_rows
        .next()
        .await?
        .and_then(|r| r.get::<i64>(0).ok())
        .unwrap_or(0);
    while line_rows.next().await?.is_some() {}

    let mut co_rows = db
        .query(
            "SELECT COALESCE(SUM(co.budget_delta_minor), 0)
             FROM contract_change_orders co
             JOIN contracts c ON c.id = co.contract_id
             WHERE co.org_id = ? AND c.org_id = ? AND c.project_id = ?
               AND c.archived_at IS NULL AND co.archived_at IS NULL
               AND co.status = 'APPROVED' AND COALESCE(co.applied_to_totals, 0) = 1",
            [org_id, org_id, project_id],
        )
        .await?;
    let variation_delta_minor = co_rows
        .next()
        .await?
        .and_then(|r| r.get::<i64>(0).ok())
        .unwrap_or(0);
    while co_rows.next().await?.is_some() {}

    let revised_cost_minor = original_cost_minor.saturating_add(variation_delta_minor);
    db.execute(
        "UPDATE project_budgets
         SET original_cost_minor = ?, revised_cost_minor = ?, updated_at = datetime('now')
         WHERE org_id = ? AND project_id = ?",
        [
            LibsqlValue::Integer(original_cost_minor),
            LibsqlValue::Integer(revised_cost_minor),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
        ],
    )
    .await?;

    Ok((
        original_cost_minor,
        variation_delta_minor,
        revised_cost_minor,
    ))
}

pub async fn get_project_budget_bundle(
    db: &Connection,
    org_id: i64,
    project_id: i64,
) -> Result<Value, AppError> {
    let project = crate::db::projects::find_by_id(db, org_id, project_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if project.get("archived_at").is_some_and(|v| !v.is_null()) {
        return Err(AppError::Conflict(
            "Restore this project before reading its budget.".to_string(),
        ));
    }

    let existing_budget = {
        let mut rows = db
            .query(
                "SELECT * FROM project_budgets WHERE org_id = ? AND project_id = ? LIMIT 1",
                [org_id, project_id],
            )
            .await?;
        let row = rows.next().await?.map(|r| row_to_json(&r)).transpose()?;
        while rows.next().await?.is_some() {}
        row
    };

    let currency = existing_budget
        .as_ref()
        .and_then(|b| b.get("currency").and_then(|v| v.as_str()))
        .filter(|s| !s.trim().is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| {
            project
                .get("currency")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("AED")
                .to_string()
        });
    let exp = currency_exponent(Some(&currency));

    let mut l_rows = db
        .query(
            "SELECT * FROM project_budget_lines
             WHERE org_id = ? AND project_id = ? AND archived_at IS NULL
             ORDER BY line_type ASC, sort_order ASC, id ASC",
            [org_id, project_id],
        )
        .await?;
    let mut lines = Vec::new();
    let mut labour_cost_minor = 0i64;
    let mut site_cost_minor = 0i64;
    let mut client_supplied_count = 0i64;
    while let Some(row) = l_rows.next().await? {
        let r = row_to_json(&row)?;
        let lt = r
            .get("line_type")
            .and_then(|v| v.as_str())
            .unwrap_or("LABOUR");
        let pb = r
            .get("provided_by")
            .and_then(|v| v.as_str())
            .unwrap_or("OUR_COMPANY");
        let amt = r
            .get("original_amount_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        if pb == "CLIENT" {
            client_supplied_count += 1;
        } else if lt == "LABOUR" {
            labour_cost_minor += amt;
        } else {
            site_cost_minor += amt;
        }
        lines.push(shape_budget_line(&r, &currency));
    }

    let mut co_rows = db
        .query(
            "SELECT COALESCE(SUM(co.budget_delta_minor), 0)
             FROM contract_change_orders co
             JOIN contracts c ON c.id = co.contract_id
             WHERE co.org_id = ? AND c.org_id = ? AND c.project_id = ?
               AND c.archived_at IS NULL AND co.archived_at IS NULL
               AND co.status = 'APPROVED' AND COALESCE(co.applied_to_totals, 0) = 1",
            [org_id, org_id, project_id],
        )
        .await?;
    let approved_variation_delta_minor = co_rows
        .next()
        .await?
        .and_then(|r| r.get::<i64>(0).ok())
        .unwrap_or(0);
    while co_rows.next().await?.is_some() {}

    let budget_json = match existing_budget {
        Some(ref b) => shape_budget_header(b),
        None => json!({
            "id": Value::Null,
            "org_id": org_id,
            "project_id": project_id,
            "source_quote_id": project.get("source_quote_id").cloned().unwrap_or(Value::Null),
            "currency": currency,
            "original_cost_minor": 0,
            "original_cost": 0.0,
            "revised_cost_minor": approved_variation_delta_minor,
            "revised_cost": from_minor(approved_variation_delta_minor, exp),
            "notes": "",
            "created_at": "",
            "updated_at": "",
        }),
    };

    let original_cost_minor = budget_json
        .get("original_cost_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let revised_cost_minor = budget_json
        .get("revised_cost_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);

    Ok(json!({
        "budget": budget_json,
        "lines": lines,
        "summary": {
            "currency": currency,
            "labour_cost_minor": labour_cost_minor,
            "labour_cost": from_minor(labour_cost_minor, exp),
            "site_cost_minor": site_cost_minor,
            "site_cost": from_minor(site_cost_minor, exp),
            "client_supplied_count": client_supplied_count,
            "approved_variation_delta_minor": approved_variation_delta_minor,
            "approved_variation_delta": from_minor(approved_variation_delta_minor, exp),
            "original_cost_minor": original_cost_minor,
            "original_cost": from_minor(original_cost_minor, exp),
            "revised_cost_minor": revised_cost_minor,
            "revised_cost": from_minor(revised_cost_minor, exp),
            "has_budget": !lines.is_empty() || original_cost_minor > 0 || revised_cost_minor != 0,
        }
    }))
}

pub async fn update_project_budget_header(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    user_id: i64,
    payload: ProjectBudgetHeaderPayload,
) -> Result<Value, AppError> {
    let project = crate::db::projects::find_by_id(db, org_id, project_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if project.get("archived_at").is_some_and(|v| !v.is_null()) {
        return Err(AppError::Conflict(
            "Restore this project before updating its budget.".to_string(),
        ));
    }

    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    ensure_project_budget(
        &tx,
        org_id,
        project_id,
        payload.currency.as_deref(),
        user_id,
    )
    .await?;
    if let Some(notes) = payload.notes.as_ref() {
        tx.execute(
            "UPDATE project_budgets SET notes = ?, updated_at = datetime('now') WHERE org_id = ? AND project_id = ?",
            [
                LibsqlValue::Text(notes.trim().to_string()),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(project_id),
            ],
        )
        .await?;
    }
    if let Some(curr) = payload
        .currency
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        tx.execute(
            "UPDATE project_budgets SET currency = ?, updated_at = datetime('now') WHERE org_id = ? AND project_id = ?",
            [
                LibsqlValue::Text(curr.to_string()),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(project_id),
            ],
        )
        .await?;
    }
    recompute_project_budget_totals(&tx, org_id, project_id).await?;
    emit_event(
        &tx,
        org_id,
        "budget.updated",
        "projects",
        project_id,
        Some(&json!({ "project_id": project_id })),
        Some(user_id),
    )
    .await?;
    tx.commit().await?;

    get_project_budget_bundle(db, org_id, project_id).await
}

pub async fn save_project_budget_line(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    user_id: i64,
    payload: ProjectBudgetLinePayload,
    line_id: Option<i64>,
) -> Result<Value, AppError> {
    let project = crate::db::projects::find_by_id(db, org_id, project_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if project.get("archived_at").is_some_and(|v| !v.is_null()) {
        return Err(AppError::Conflict(
            "Restore this project before editing its budget.".to_string(),
        ));
    }

    let line_type = normalize_line_type(&payload.line_type)?;
    let provided_by = if line_type == "LABOUR" {
        "OUR_COMPANY"
    } else {
        normalize_provided_by(&payload.provided_by)?
    };
    let trade = payload.trade.trim().to_string();
    let description = payload.description.trim().to_string();
    if line_type == "LABOUR" && trade.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Trade is required for a labour budget line".to_string(),
        ));
    }
    if line_type == "SITE_COST" && description.is_empty() && trade.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Item description is required for a site cost budget line".to_string(),
        ));
    }

    let effective_headcount = if line_type == "LABOUR" {
        payload.headcount
    } else {
        1
    };
    let effective_hours_milli = if line_type == "LABOUR" {
        payload.planned_hours_milli
    } else {
        0
    };
    let effective_cost_rate = if provided_by == "CLIENT" {
        0
    } else {
        payload.cost_rate_minor
    };
    let amount_minor = compute_budget_line_amount_minor(
        line_type,
        provided_by,
        effective_headcount,
        effective_hours_milli,
        effective_cost_rate,
    )?;

    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let budget = ensure_project_budget(&tx, org_id, project_id, None, user_id).await?;
    let budget_id = budget
        .get("id")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| AppError::Internal("Budget missing id".to_string()))?;

    let saved_id = match line_id {
        None => {
            tx.execute(
                "INSERT INTO project_budget_lines (
                    org_id, budget_id, project_id, line_type, trade, description,
                    headcount, planned_hours_milli, cost_rate_minor,
                    original_amount_minor, revised_amount_minor, provided_by, sort_order
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(budget_id),
                    LibsqlValue::Integer(project_id),
                    LibsqlValue::Text(line_type.to_string()),
                    LibsqlValue::Text(trade.clone()),
                    LibsqlValue::Text(description.clone()),
                    LibsqlValue::Integer(effective_headcount),
                    LibsqlValue::Integer(effective_hours_milli),
                    LibsqlValue::Integer(effective_cost_rate),
                    LibsqlValue::Integer(amount_minor),
                    LibsqlValue::Integer(amount_minor),
                    LibsqlValue::Text(provided_by.to_string()),
                    LibsqlValue::Integer(payload.sort_order),
                ],
            )
            .await?;
            let id = tx.last_insert_rowid();
            emit_event(
                &tx,
                org_id,
                "budget_line.created",
                "project_budget_lines",
                id,
                Some(&json!({
                    "project_id": project_id,
                    "line_type": line_type,
                    "provided_by": provided_by,
                    "amount_minor": amount_minor
                })),
                Some(user_id),
            )
            .await?;
            id
        }
        Some(lid) => {
            let affected = tx
                .execute(
                    "UPDATE project_budget_lines
                     SET line_type = ?, trade = ?, description = ?, headcount = ?,
                         planned_hours_milli = ?, cost_rate_minor = ?,
                         original_amount_minor = ?, revised_amount_minor = ?,
                         provided_by = ?, sort_order = ?, updated_at = datetime('now')
                     WHERE org_id = ? AND project_id = ? AND id = ? AND archived_at IS NULL",
                    [
                        LibsqlValue::Text(line_type.to_string()),
                        LibsqlValue::Text(trade.clone()),
                        LibsqlValue::Text(description.clone()),
                        LibsqlValue::Integer(effective_headcount),
                        LibsqlValue::Integer(effective_hours_milli),
                        LibsqlValue::Integer(effective_cost_rate),
                        LibsqlValue::Integer(amount_minor),
                        LibsqlValue::Integer(amount_minor),
                        LibsqlValue::Text(provided_by.to_string()),
                        LibsqlValue::Integer(payload.sort_order),
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(project_id),
                        LibsqlValue::Integer(lid),
                    ],
                )
                .await?;
            if affected == 0 {
                return Err(AppError::ResourceNotFound);
            }
            emit_event(
                &tx,
                org_id,
                "budget_line.updated",
                "project_budget_lines",
                lid,
                Some(&json!({
                    "project_id": project_id,
                    "line_type": line_type,
                    "provided_by": provided_by,
                    "amount_minor": amount_minor
                })),
                Some(user_id),
            )
            .await?;
            lid
        }
    };

    recompute_project_budget_totals(&tx, org_id, project_id).await?;
    tx.commit().await?;

    let mut bundle = get_project_budget_bundle(db, org_id, project_id).await?;
    if let Some(obj) = bundle.as_object_mut() {
        obj.insert("saved_line_id".to_string(), json!(saved_id));
    }
    Ok(bundle)
}

pub async fn delete_project_budget_line(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    line_id: i64,
    user_id: i64,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let affected = tx
        .execute(
            "UPDATE project_budget_lines
             SET archived_at = datetime('now'), updated_at = datetime('now')
             WHERE org_id = ? AND project_id = ? AND id = ? AND archived_at IS NULL",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(project_id),
                LibsqlValue::Integer(line_id),
            ],
        )
        .await?;
    if affected == 0 {
        return Err(AppError::ResourceNotFound);
    }
    recompute_project_budget_totals(&tx, org_id, project_id).await?;
    emit_event(
        &tx,
        org_id,
        "budget_line.deleted",
        "project_budget_lines",
        line_id,
        Some(&json!({ "project_id": project_id })),
        Some(user_id),
    )
    .await?;
    tx.commit().await?;

    get_project_budget_bundle(db, org_id, project_id).await
}
