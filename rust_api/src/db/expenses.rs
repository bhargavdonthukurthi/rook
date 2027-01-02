use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ExpensePayload {
    pub r#type: Option<String>,
    pub description: Option<String>,
    pub amount: f64,
    pub date_logged: Option<String>,
    #[serde(default)]
    pub source_timesheet_id: Option<i64>,
    #[serde(default)]
    pub source_payroll_run_id: Option<i64>,
    #[serde(default)]
    pub meta_json: Value,
}

pub async fn list_by_project(db: &Connection, project_id: i64) -> Result<Vec<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM project_expenses WHERE project_id = ? AND archived_at IS NULL ORDER BY date_logged DESC, id DESC")
        .await?;
    let mut rows = stmt.query([LibsqlValue::Integer(project_id)]).await?;
    let mut expenses = Vec::new();

    while let Some(row) = rows.next().await? {
        expenses.push(row_to_json(&row)?);
    }

    Ok(expenses)
}

pub async fn find_by_id(
    db: &Connection,
    org_id: i64,
    expense_id: i64,
) -> Result<Option<Value>, AppError> {
    let stmt = db
        .prepare(
            "SELECT e.* FROM project_expenses e \
             JOIN projects p ON p.id = e.project_id \
             WHERE e.id = ? AND p.org_id = ?",
        )
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(expense_id),
            LibsqlValue::Integer(org_id),
        ])
        .await?;

    if let Some(row) = rows.next().await? {
        Ok(Some(row_to_json(&row)?))
    } else {
        Ok(None)
    }
}

pub async fn save_expense(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    payload: ExpensePayload,
    expense_id: Option<i64>,
    user_id: i64,
) -> Result<Value, AppError> {
    // Verify project belongs to org_id
    let project = crate::db::projects::find_by_id(db, org_id, project_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if project
        .get("archived_at")
        .is_some_and(|value| !value.is_null())
    {
        return Err(AppError::Conflict(
            "Restore the project before changing its records.".into(),
        ));
    }

    let meta_json_str =
        serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());
    let (amount_minor, normalized_amount) =
        crate::db::project_money::project_amount(db, org_id, &project, payload.amount).await?;
    let expense_type = payload.r#type.unwrap_or_else(|| "Labor".to_string());
    let description = payload.description.unwrap_or_default();
    let date_logged = payload.date_logged.unwrap_or_default();

    if let Some(tid) = payload.source_timesheet_id {
        crate::db::verify_child(db, org_id, "timesheets", tid).await?;
    }
    if let Some(prid) = payload.source_payroll_run_id {
        crate::db::verify_child(db, org_id, "payroll_runs", prid).await?;
    }
    let pe_cols = crate::db::table_columns(db, "project_expenses").await?;
    let has_source_cols =
        pe_cols.contains("source_timesheet_id") && pe_cols.contains("source_payroll_run_id");

    let final_id;

    if let Some(id) = expense_id {
        let existing = find_by_id(db, org_id, id)
            .await?
            .ok_or(AppError::ResourceNotFound)?;
        if existing
            .get("archived_at")
            .is_some_and(|value| !value.is_null())
        {
            return Err(AppError::Conflict(
                "Restore this expense before editing it.".into(),
            ));
        }

        if has_source_cols {
            db.execute(
                "UPDATE project_expenses SET type=?, description=?, amount=?, amount_minor=?, \
                 date_logged=?, source_timesheet_id=?, source_payroll_run_id=?, meta_json=? WHERE id=? AND project_id=?",
                [
                    LibsqlValue::Text(expense_type.clone()),
                    LibsqlValue::Text(description.clone()),
                    LibsqlValue::Real(normalized_amount),
                    LibsqlValue::Integer(amount_minor),
                    LibsqlValue::Text(date_logged),
                    payload
                        .source_timesheet_id
                        .map(LibsqlValue::Integer)
                        .unwrap_or(LibsqlValue::Null),
                    payload
                        .source_payroll_run_id
                        .map(LibsqlValue::Integer)
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Text(meta_json_str),
                    LibsqlValue::Integer(id),
                    LibsqlValue::Integer(project_id),
                ],
            )
            .await?;
        } else {
            db.execute(
                "UPDATE project_expenses SET type=?, description=?, amount=?, amount_minor=?, \
                 date_logged=?, meta_json=? WHERE id=? AND project_id=?",
                [
                    LibsqlValue::Text(expense_type.clone()),
                    LibsqlValue::Text(description.clone()),
                    LibsqlValue::Real(normalized_amount),
                    LibsqlValue::Integer(amount_minor),
                    LibsqlValue::Text(date_logged),
                    LibsqlValue::Text(meta_json_str),
                    LibsqlValue::Integer(id),
                    LibsqlValue::Integer(project_id),
                ],
            )
            .await?;
        }
        final_id = id;
    } else {
        if has_source_cols {
            db.execute(
                "INSERT INTO project_expenses (project_id, type, description, amount, amount_minor, date_logged, source_timesheet_id, source_payroll_run_id, meta_json) \
                 VALUES (?, ?, ?, ?, ?, datetime('now'), ?, ?, ?)",
                [
                    LibsqlValue::Integer(project_id),
                    LibsqlValue::Text(expense_type.clone()),
                    LibsqlValue::Text(description.clone()),
                    LibsqlValue::Real(normalized_amount),
                    LibsqlValue::Integer(amount_minor),
                    payload
                        .source_timesheet_id
                        .map(LibsqlValue::Integer)
                        .unwrap_or(LibsqlValue::Null),
                    payload
                        .source_payroll_run_id
                        .map(LibsqlValue::Integer)
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Text(meta_json_str),
                ],
            )
            .await?;
        } else {
            db.execute(
                "INSERT INTO project_expenses (project_id, type, description, amount, amount_minor, date_logged, meta_json) \
                 VALUES (?, ?, ?, ?, ?, datetime('now'), ?)",
                [
                    LibsqlValue::Integer(project_id),
                    LibsqlValue::Text(expense_type.clone()),
                    LibsqlValue::Text(description.clone()),
                    LibsqlValue::Real(normalized_amount),
                    LibsqlValue::Integer(amount_minor),
                    LibsqlValue::Text(meta_json_str),
                ],
            )
            .await?;
        }
        final_id = db.last_insert_rowid();
    }

    let event_type = if expense_id.is_none() {
        "expense.created"
    } else {
        "expense.updated"
    };

    let event_payload = serde_json::json!({
        "project_id": project_id,
        "amount": normalized_amount,
        "amount_minor": amount_minor,
    });

    emit_event(
        db,
        org_id,
        event_type,
        "project_expenses",
        final_id,
        Some(&event_payload),
        Some(user_id),
    )
    .await?;

    match find_by_id(db, org_id, final_id).await? {
        Some(exp) => Ok(exp),
        None => Err(AppError::Internal(
            "Failed to read back saved expense".to_string(),
        )),
    }
}

pub async fn delete_expense(
    db: &Connection,
    org_id: i64,
    expense_id: i64,
    user_id: i64,
) -> Result<(), AppError> {
    crate::db::project_archives::delete(db, org_id, user_id, "expenses", expense_id).await
}

#[derive(Debug, Clone, Deserialize)]
pub struct OperatingExpensePayload {
    #[serde(default = "default_source")]
    pub source: String,
    #[serde(default = "default_category")]
    pub category: String,
    pub amount_minor: i64,
    #[serde(default)]
    pub expense_date: String,
    #[serde(default = "default_method")]
    pub payment_method: String,
    #[serde(default)]
    pub project_id: Option<i64>,
    #[serde(default)]
    pub supplier_id: Option<i64>,
    #[serde(default)]
    pub tax_minor: i64,
    #[serde(default)]
    pub vehicle: String,
    #[serde(default)]
    pub staff: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub source_timesheet_id: Option<i64>,
    #[serde(default)]
    pub source_payroll_run_id: Option<i64>,
    #[serde(default)]
    pub meta_json: Value,
}

fn default_source() -> String {
    "day_close".to_string()
}

fn default_category() -> String {
    "other".to_string()
}

fn default_method() -> String {
    "cash".to_string()
}

pub async fn list_operating_expenses(
    db: &Connection,
    org_id: i64,
    source: Option<&str>,
    expense_date: Option<&str>,
    date_from: Option<&str>,
    date_to: Option<&str>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = "SELECT * FROM expenses WHERE org_id = ? AND status = 'POSTED'".to_string();
    let mut args = vec![LibsqlValue::Integer(org_id)];
    if let Some(src) = source.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND source = ?");
        args.push(LibsqlValue::Text(src.to_string()));
    }
    if let Some(d) = expense_date.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND expense_date = ?");
        args.push(LibsqlValue::Text(d.to_string()));
    }
    if let Some(df) = date_from.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND expense_date >= ?");
        args.push(LibsqlValue::Text(df.to_string()));
    }
    if let Some(dt) = date_to.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND expense_date <= ?");
        args.push(LibsqlValue::Text(dt.to_string()));
    }
    sql.push_str(" ORDER BY expense_date DESC, id DESC LIMIT 500");

    let mut rows = db.query(&sql, args).await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

pub async fn create_operating_expense(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payload: OperatingExpensePayload,
) -> Result<Value, AppError> {
    if payload.amount_minor <= 0 {
        return Err(AppError::UnprocessableEntity(
            "Expense amount must be greater than zero".to_string(),
        ));
    }
    let source = match payload.source.trim() {
        "day_close" | "project" | "general" => payload.source.trim().to_string(),
        _ => "general".to_string(),
    };
    let expense_date = if payload.expense_date.trim().is_empty() {
        chrono::Utc::now().format("%Y-%m-%d").to_string()
    } else {
        payload.expense_date.trim().to_string()
    };
    if let Some(pid) = payload.project_id {
        crate::db::verify_child(db, org_id, "projects", pid).await?;
    }
    if let Some(sid) = payload.supplier_id {
        crate::db::verify_child(db, org_id, "suppliers", sid).await?;
    }
    if let Some(tid) = payload.source_timesheet_id {
        crate::db::verify_child(db, org_id, "timesheets", tid).await?;
    }
    if let Some(prid) = payload.source_payroll_run_id {
        crate::db::verify_child(db, org_id, "payroll_runs", prid).await?;
    }

    let mut org_rows = db
        .query(
            "SELECT currency FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let currency = if let Some(r) = org_rows.next().await? {
        r.get_value(0)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_else(|| "USD".to_string())
    } else {
        "USD".to_string()
    };

    let meta_str = if payload.meta_json.is_object() {
        payload.meta_json.to_string()
    } else {
        "{}".to_string()
    };

    let exp_cols = crate::db::table_columns(db, "expenses").await?;
    let has_source_cols =
        exp_cols.contains("source_timesheet_id") && exp_cols.contains("source_payroll_run_id");
    if has_source_cols {
        db.execute(
            r#"INSERT INTO expenses (
                org_id, source, category, amount_minor, currency, expense_date,
                payment_method, project_id, supplier_id, tax_minor, vehicle, staff,
                note, source_timesheet_id, source_payroll_run_id, meta_json, created_by_user_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"#,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(source.clone()),
                LibsqlValue::Text(payload.category.trim().to_string()),
                LibsqlValue::Integer(payload.amount_minor),
                LibsqlValue::Text(currency),
                LibsqlValue::Text(expense_date.clone()),
                LibsqlValue::Text(payload.payment_method.trim().to_string()),
                payload
                    .project_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                payload
                    .supplier_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Integer(payload.tax_minor.max(0)),
                LibsqlValue::Text(payload.vehicle.trim().to_string()),
                LibsqlValue::Text(payload.staff.trim().to_string()),
                LibsqlValue::Text(payload.note.trim().to_string()),
                payload
                    .source_timesheet_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                payload
                    .source_payroll_run_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(meta_str),
                LibsqlValue::Integer(user_id),
            ],
        )
        .await?;
    } else {
        db.execute(
            r#"INSERT INTO expenses (
                org_id, source, category, amount_minor, currency, expense_date,
                payment_method, project_id, supplier_id, tax_minor, vehicle, staff,
                note, meta_json, created_by_user_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"#,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(source.clone()),
                LibsqlValue::Text(payload.category.trim().to_string()),
                LibsqlValue::Integer(payload.amount_minor),
                LibsqlValue::Text(currency),
                LibsqlValue::Text(expense_date.clone()),
                LibsqlValue::Text(payload.payment_method.trim().to_string()),
                payload
                    .project_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                payload
                    .supplier_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Integer(payload.tax_minor.max(0)),
                LibsqlValue::Text(payload.vehicle.trim().to_string()),
                LibsqlValue::Text(payload.staff.trim().to_string()),
                LibsqlValue::Text(payload.note.trim().to_string()),
                LibsqlValue::Text(meta_str),
                LibsqlValue::Integer(user_id),
            ],
        )
        .await?;
    }
    let new_id = db.last_insert_rowid();

    emit_event(
        db,
        org_id,
        "operating_expense.created",
        "expenses",
        new_id,
        Some(&json!({ "source": source, "amount_minor": payload.amount_minor, "expense_date": expense_date })),
        Some(user_id),
    )
    .await?;

    let row = crate::db::verify_child(db, org_id, "expenses", new_id).await?;
    Ok(row)
}

pub async fn void_operating_expense(
    db: &Connection,
    org_id: i64,
    expense_id: i64,
    user_id: i64,
) -> Result<(), AppError> {
    let _ = crate::db::verify_child(db, org_id, "expenses", expense_id).await?;
    db.execute(
        "UPDATE expenses SET status = 'VOID', updated_at = datetime('now') WHERE org_id = ? AND id = ?",
        [LibsqlValue::Integer(org_id), LibsqlValue::Integer(expense_id)],
    )
    .await?;
    emit_event(
        db,
        org_id,
        "operating_expense.voided",
        "expenses",
        expense_id,
        None,
        Some(user_id),
    )
    .await?;
    Ok(())
}
