use crate::db::{
    documents::{
        DocumentPayload, currency_exponent, from_minor, normalize_currency, save_document_with_opts,
    },
    emit_event, row_to_json,
};
use crate::error::AppError;
use chrono::NaiveDate;
use libsql::{Connection, Value as LibsqlValue};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Debug, Deserialize)]
pub struct RecurringLine {
    pub description: String,
    pub quantity: f64,
    pub unit_price_minor: i64,
}

#[derive(Debug, Deserialize)]
pub struct CreateRecurringPayload {
    pub client_id: i64,
    #[serde(default)]
    pub project_id: Option<i64>,
    pub title: String,
    #[serde(default = "default_frequency")]
    pub frequency: String,
    pub next_run_date: String,
    #[serde(default = "default_due_days")]
    pub due_days: i64,
    #[serde(default)]
    pub tax_rate: f64,
    pub lines: Vec<RecurringLine>,
    #[serde(default)]
    pub note: String,
}

fn default_frequency() -> String {
    "monthly".to_string()
}

fn default_due_days() -> i64 {
    30
}

fn advance_date(date_str: &str, frequency: &str) -> String {
    let Ok(d) = NaiveDate::parse_from_str(date_str, "%Y-%m-%d") else {
        return date_str.to_string();
    };
    let next = match frequency {
        "weekly" => d + chrono::Duration::days(7),
        "quarterly" => d
            .checked_add_months(chrono::Months::new(3))
            .unwrap_or(d + chrono::Duration::days(90)),
        _ => d
            .checked_add_months(chrono::Months::new(1))
            .unwrap_or(d + chrono::Duration::days(30)),
    };
    next.format("%Y-%m-%d").to_string()
}

fn add_days(date_str: &str, days: i64) -> String {
    let Ok(d) = NaiveDate::parse_from_str(date_str, "%Y-%m-%d") else {
        return date_str.to_string();
    };
    (d + chrono::Duration::days(days.max(0)))
        .format("%Y-%m-%d")
        .to_string()
}

pub async fn list_recurring(db: &Connection, org_id: i64) -> Result<Value, AppError> {
    let stmt = db
        .prepare(
            r#"SELECT r.*, c.name AS client_name
               FROM recurring_schedules r
               LEFT JOIN clients c ON c.org_id = r.org_id AND c.id = r.client_id
               WHERE r.org_id = ?
               ORDER BY r.active DESC, r.next_run_date ASC, r.id DESC"#,
        )
        .await?;
    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;
    let mut data = Vec::new();
    while let Some(row) = rows.next().await? {
        data.push(row_to_json(&row)?);
    }
    Ok(json!({ "data": data }))
}

pub async fn create_recurring(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payload: CreateRecurringPayload,
) -> Result<Value, AppError> {
    let title = payload.title.trim();
    if title.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Title is required".to_string(),
        ));
    }
    if !matches!(
        payload.frequency.as_str(),
        "weekly" | "monthly" | "quarterly"
    ) {
        return Err(AppError::UnprocessableEntity(
            "frequency must be weekly, monthly, or quarterly".to_string(),
        ));
    }
    if payload.lines.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "At least one line item is required".to_string(),
        ));
    }
    let chk = db
        .prepare("SELECT id FROM clients WHERE org_id = ? AND id = ? AND archived_at IS NULL")
        .await?;
    let mut rows = chk
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(payload.client_id),
        ])
        .await?;
    let client_ok = rows.next().await?.is_some();
    while rows.next().await?.is_some() {}
    if !client_ok {
        return Err(AppError::UnprocessableEntity(
            "Client not found".to_string(),
        ));
    }
    if let Some(project_id) = payload.project_id {
        let project = crate::db::verify_child(db, org_id, "projects", project_id).await?;
        if project
            .get("archived_at")
            .is_some_and(|value| !value.is_null())
        {
            return Err(AppError::UnprocessableEntity("Project is archived".into()));
        }
    }

    let lines_json: Vec<Value> = payload
        .lines
        .iter()
        .map(|l| {
            json!({
                "description": l.description.trim(),
                "quantity": l.quantity,
                "unit_price_minor": l.unit_price_minor,
            })
        })
        .collect();

    db.execute(
        r#"INSERT INTO recurring_schedules (
            org_id, client_id, project_id, title, frequency, next_run_date,
            due_days, tax_rate, lines_json, note, active, created_by_user_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)"#,
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(payload.client_id),
            payload
                .project_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(title.to_string()),
            LibsqlValue::Text(payload.frequency),
            LibsqlValue::Text(payload.next_run_date.trim().to_string()),
            LibsqlValue::Integer(payload.due_days.max(0)),
            LibsqlValue::Real(payload.tax_rate.max(0.0)),
            LibsqlValue::Text(Value::Array(lines_json).to_string()),
            LibsqlValue::Text(payload.note.trim().to_string()),
            LibsqlValue::Integer(user_id),
        ],
    )
    .await?;

    list_recurring(db, org_id).await
}

pub async fn toggle_recurring(
    db: &Connection,
    org_id: i64,
    id: i64,
    active: bool,
) -> Result<Value, AppError> {
    let res = db
        .execute(
            "UPDATE recurring_schedules SET active = ? WHERE org_id = ? AND id = ? AND archived_at IS NULL",
            [
                LibsqlValue::Integer(if active { 1 } else { 0 }),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(id),
            ],
        )
        .await?;
    if res == 0 {
        return Err(AppError::NotFound);
    }
    list_recurring(db, org_id).await
}

pub async fn set_recurring_archived(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    id: i64,
    archived: bool,
) -> Result<(), AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let changed = tx.execute(
        "UPDATE recurring_schedules SET archived_at = CASE WHEN ? THEN datetime('now') ELSE NULL END WHERE org_id = ? AND id = ? AND (archived_at IS NOT NULL) != ?",
        [LibsqlValue::Integer(archived as i64), LibsqlValue::Integer(org_id), LibsqlValue::Integer(id), LibsqlValue::Integer(archived as i64)],
    ).await?;
    if changed == 0 {
        return Err(AppError::NotFound);
    }
    emit_event(
        &tx,
        org_id,
        if archived {
            "recurring.archived"
        } else {
            "recurring.restored"
        },
        "recurring_schedules",
        id,
        None,
        Some(user_id),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn delete_recurring(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    id: i64,
) -> Result<(), AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let changed = tx.execute(
        "DELETE FROM recurring_schedules WHERE org_id = ? AND id = ? AND archived_at IS NOT NULL AND last_run_at IS NULL",
        [LibsqlValue::Integer(org_id), LibsqlValue::Integer(id)],
    ).await?;
    if changed == 0 {
        return Err(AppError::Conflict(
            "Archive the schedule first; schedules with generated invoices must be retained."
                .into(),
        ));
    }
    emit_event(
        &tx,
        org_id,
        "recurring.deleted",
        "recurring_schedules",
        id,
        None,
        Some(user_id),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn generate_invoice_now(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    id: i64,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let stmt = tx
        .prepare("SELECT * FROM recurring_schedules WHERE org_id = ? AND id = ?")
        .await?;
    let mut rows = stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(id)])
        .await?;
    let row = rows.next().await?.ok_or(AppError::NotFound)?;
    let sched = row_to_json(&row)?;
    while rows.next().await?.is_some() {}

    if !sched["archived_at"].is_null() {
        return Err(AppError::Conflict(
            "Restore this schedule before generating an invoice.".into(),
        ));
    }
    let client_id = sched["client_id"].as_i64().unwrap_or(0);
    let project_id = sched["project_id"].as_i64();
    if let Some(project_id) = project_id {
        crate::db::verify_child(&tx, org_id, "projects", project_id).await?;
    }
    let title = sched["title"].as_str().unwrap_or("Retainer Invoice");
    let freq = sched["frequency"].as_str().unwrap_or("monthly");
    let run_date = sched["next_run_date"]
        .as_str()
        .unwrap_or("2026-11-30")
        .to_string();
    let due_days = sched["due_days"].as_i64().unwrap_or(30);
    let due_date = add_days(&run_date, due_days);
    let tax_rate = sched["tax_rate"].as_f64().unwrap_or(0.0);
    let note = sched["note"].as_str().unwrap_or("");
    let lines: Vec<RecurringLine> = serde_json::from_value(sched["lines_json"].clone())
        .map_err(|e| AppError::Internal(format!("Invalid recurring invoice lines: {e}")))?;
    if lines.is_empty() {
        return Err(AppError::Internal(
            "Recurring invoice has no line items".to_string(),
        ));
    }

    let org_stmt = tx.prepare("SELECT currency FROM orgs WHERE id = ?").await?;
    let mut org_rows = org_stmt.query([LibsqlValue::Integer(org_id)]).await?;
    let currency = if let Some(r) = org_rows.next().await? {
        let value = r.get::<String>(0)?;
        normalize_currency(Some(&value))
            .ok_or_else(|| AppError::Internal("Invalid organization currency".to_string()))?
    } else {
        return Err(AppError::NotFound);
    };
    while org_rows.next().await?.is_some() {}

    let exponent = currency_exponent(Some(&currency));
    let doc_lines: Vec<Value> = lines
        .iter()
        .map(|line| {
            json!({
                "description": line.description,
                "quantity": line.quantity,
                "unitPrice": from_minor(line.unit_price_minor, exponent),
            })
        })
        .collect();
    let payload = DocumentPayload {
        client_id: Some(client_id),
        project_id,
        issue_date: Some(run_date.clone()),
        due_date: Some(due_date),
        notes: note.to_string(),
        tax_percent: tax_rate,
        items_json: Value::Array(doc_lines),
        currency: Some(currency),
        meta_json: json!({ "recurring_schedule_id": id, "recurring_schedule_title": title }),
        ..DocumentPayload::default()
    };
    let invoice = save_document_with_opts(&tx, org_id, payload, None, user_id, true).await?;
    let doc_id = invoice["id"]
        .as_i64()
        .ok_or_else(|| AppError::Internal("Generated invoice missing id".to_string()))?;
    let ref_no = invoice["reference"]
        .as_str()
        .ok_or_else(|| AppError::Internal("Generated invoice missing reference".to_string()))?
        .to_string();

    let next_run = advance_date(&run_date, freq);
    tx.execute(
        "UPDATE recurring_schedules SET next_run_date = ?, last_run_at = datetime('now') WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Text(next_run),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(id),
        ],
    )
    .await?;

    emit_event(
        &tx,
        org_id,
        "recurring.invoice_generated",
        "documents",
        doc_id,
        Some(&json!({ "schedule_id": id, "reference_no": ref_no })),
        Some(user_id),
    )
    .await?;

    tx.commit().await?;

    Ok(json!({
        "document_id": doc_id,
        "reference_no": ref_no,
    }))
}

pub async fn update_recurring(
    db: &Connection,
    org_id: i64,
    id: i64,
    payload: CreateRecurringPayload,
) -> Result<Value, AppError> {
    let title = payload.title.trim();
    if title.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Title is required".to_string(),
        ));
    }
    if payload.lines.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Add at least one line item".to_string(),
        ));
    }
    if !matches!(
        payload.frequency.as_str(),
        "weekly" | "monthly" | "quarterly"
    ) {
        return Err(AppError::UnprocessableEntity(
            "Frequency must be weekly, monthly, or quarterly".to_string(),
        ));
    }
    crate::db::verify_child(db, org_id, "clients", payload.client_id).await?;
    if let Some(pid) = payload.project_id {
        crate::db::verify_child(db, org_id, "projects", pid).await?;
    }
    let lines_json = serde_json::to_string(
        &payload
            .lines
            .iter()
            .map(|l| {
                json!({
                    "description": l.description.trim(),
                    "quantity": l.quantity,
                    "unit_price_minor": l.unit_price_minor,
                })
            })
            .collect::<Vec<_>>(),
    )
    .unwrap_or_else(|_| "[]".to_string());

    let affected = db
        .execute(
            r#"UPDATE recurring_schedules SET
                client_id = ?, project_id = ?, title = ?, frequency = ?,
                next_run_date = ?, due_days = ?, tax_rate = ?, lines_json = ?, note = ?
               WHERE org_id = ? AND id = ?"#,
            [
                LibsqlValue::Integer(payload.client_id),
                payload
                    .project_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(title.to_string()),
                LibsqlValue::Text(payload.frequency),
                LibsqlValue::Text(payload.next_run_date.trim().to_string()),
                LibsqlValue::Integer(payload.due_days.max(0)),
                LibsqlValue::Real(payload.tax_rate.max(0.0)),
                LibsqlValue::Text(lines_json),
                LibsqlValue::Text(payload.note.trim().to_string()),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(id),
            ],
        )
        .await?;
    if affected == 0 {
        return Err(AppError::NotFound);
    }
    list_recurring(db, org_id).await
}

pub async fn process_due_recurring_schedules(
    db: &Connection,
    today_str: &str,
) -> Result<usize, AppError> {
    let mut rows = db
        .query(
            r#"SELECT r.id, r.org_id,
                      COALESCE(
                          r.created_by_user_id,
                          (SELECT user_id FROM org_members WHERE org_id = r.org_id ORDER BY id ASC LIMIT 1),
                          1
                      ) AS uid
               FROM recurring_schedules r
               JOIN orgs o ON o.id = r.org_id AND o.status = 'active'
               JOIN org_modules m ON m.org_id = r.org_id AND m.module_id = 'invoices' AND m.enabled = 1
               WHERE r.active = 1 AND substr(r.next_run_date, 1, 10) <= ?
               ORDER BY r.next_run_date ASC, r.id ASC
               LIMIT 200"#,
            [LibsqlValue::Text(today_str.to_string())],
        )
        .await?;

    let mut due = Vec::new();
    while let Some(r) = rows.next().await? {
        let id = r.get_value(0)?.as_integer().copied().unwrap_or(0);
        let org_id = r.get_value(1)?.as_integer().copied().unwrap_or(0);
        let uid = r.get_value(2)?.as_integer().copied().unwrap_or(1);
        if id > 0 && org_id > 0 {
            due.push((id, org_id, uid));
        }
    }

    let mut generated = 0_usize;
    for (id, org_id, uid) in due {
        match generate_invoice_now(db, org_id, uid, id).await {
            Ok(_) => generated += 1,
            Err(err) => {
                tracing::warn!(
                    org_id,
                    schedule_id = id,
                    error = ?err,
                    "Failed to auto-generate due recurring invoice schedule"
                );
            }
        }
    }
    Ok(generated)
}
