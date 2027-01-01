use crate::db::{
    documents::{
        DocumentPayload, currency_exponent, from_minor, normalize_currency, save_document_with_opts,
    },
    emit_event, row_to_json,
};
use crate::error::AppError;
use chrono::{DateTime, Datelike, Duration, NaiveDate, Utc};
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Debug, Deserialize, Serialize)]
pub struct RecurringLine {
    pub description: String,
    pub quantity: f64,
    pub unit_price_minor: i64,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct CreateRecurringPayload {
    pub client_id: i64,
    #[serde(default)]
    pub project_id: Option<i64>,
    pub title: String,
    #[serde(default = "default_frequency")]
    pub frequency: String,
    pub next_run_date: String,
    #[serde(default)]
    pub expected_run_date: Option<String>,
    #[serde(default)]
    pub expected_revision: Option<i64>,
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

fn validate_schedule(payload: &CreateRecurringPayload) -> Result<(), AppError> {
    if payload.title.trim().is_empty() {
        return Err(AppError::UnprocessableEntity("Title is required".to_string()));
    }
    if !matches!(payload.frequency.as_str(), "weekly" | "monthly" | "quarterly") {
        return Err(AppError::UnprocessableEntity("Frequency must be weekly, monthly, or quarterly".to_string()));
    }
    if NaiveDate::parse_from_str(payload.next_run_date.trim(), "%Y-%m-%d").is_err() {
        return Err(AppError::UnprocessableEntity("Enter a valid next run date.".to_string()));
    }
    if !(0..=3650).contains(&payload.due_days) {
        return Err(AppError::UnprocessableEntity("Payment due days must be between 0 and 3650.".to_string()));
    }
    if !payload.tax_rate.is_finite() || !(0.0..=100.0).contains(&payload.tax_rate) {
        return Err(AppError::UnprocessableEntity("Tax rate must be between 0 and 100 percent.".to_string()));
    }
    if !crate::db::documents::supported_percent_precision(payload.tax_rate) {
        return Err(AppError::UnprocessableEntity("Tax rate can have at most 3 decimal places.".into()));
    }
    if payload.lines.is_empty() || payload.lines.iter().any(|line| {
        line.description.trim().is_empty() || !line.quantity.is_finite() || line.quantity <= 0.0 || line.unit_price_minor < 0
    }) {
        return Err(AppError::UnprocessableEntity("Add at least one line with a description, positive quantity and non-negative rate.".to_string()));
    }
    Ok(())
}

fn advance_date(date_str: &str, frequency: &str, schedule_day: u32) -> Result<String, AppError> {
    let date = NaiveDate::parse_from_str(date_str, "%Y-%m-%d")
        .map_err(|_| AppError::UnprocessableEntity("The schedule has an invalid next run date.".to_string()))?;
    let next = match frequency {
        "weekly" => date.checked_add_signed(chrono::Duration::days(7)),
        "monthly" | "quarterly" => {
            let months = if frequency == "quarterly" { 3 } else { 1 };
            let first = date.with_day(1).and_then(|value| value.checked_add_months(chrono::Months::new(months)));
            first.and_then(|value| {
                let following = value.checked_add_months(chrono::Months::new(1))?;
                let last_day = following.pred_opt()?.day();
                value.with_day(schedule_day.clamp(1, last_day))
            })
        }
        _ => return Err(AppError::UnprocessableEntity("The schedule has an invalid frequency.".to_string())),
    }.ok_or_else(|| AppError::UnprocessableEntity("The schedule's next date is outside the supported range.".to_string()))?;
    Ok(next.format("%Y-%m-%d").to_string())
}

fn add_days(date_str: &str, days: i64) -> Result<String, AppError> {
    let date = NaiveDate::parse_from_str(date_str, "%Y-%m-%d")
        .map_err(|_| AppError::UnprocessableEntity("The schedule has an invalid next run date.".to_string()))?;
    if !(0..=3650).contains(&days) {
        return Err(AppError::UnprocessableEntity("The schedule has invalid payment due days.".to_string()));
    }
    let due = date.checked_add_signed(chrono::Duration::days(days))
        .ok_or_else(|| AppError::UnprocessableEntity("The invoice due date is outside the supported range.".to_string()))?;
    Ok(due.format("%Y-%m-%d").to_string())
}

pub async fn list_recurring(db: &Connection, org_id: i64) -> Result<Value, AppError> {
    let stmt = db
        .prepare(
            r#"SELECT r.*, c.name AS client_name, generated.last_invoice_id, d.reference AS last_invoice_reference
               FROM recurring_schedules r
               LEFT JOIN clients c ON c.org_id = r.org_id AND c.id = r.client_id
               LEFT JOIN (
                   SELECT CAST(json_extract(e.payload_json, '$.schedule_id') AS INTEGER) AS schedule_id,
                          MAX(d.id) AS last_invoice_id
                   FROM events e
                   JOIN documents d ON d.org_id = e.org_id AND d.id = e.entity_id
                   WHERE e.org_id = ? AND e.event_type = 'recurring.invoice_generated'
                     AND e.entity_type = 'documents' AND d.kind = 'invoice' AND d.archived_at IS NULL
                     AND CASE WHEN json_valid(e.payload_json) THEN json_type(e.payload_json, '$.schedule_id') = 'integer' ELSE 0 END
                   GROUP BY schedule_id
               ) generated ON generated.schedule_id = r.id
               LEFT JOIN documents d ON d.org_id = r.org_id AND d.id = generated.last_invoice_id
               WHERE r.org_id = ?
               ORDER BY r.active DESC, r.next_run_date ASC, r.id DESC"#,
        )
        .await?;
    let mut rows = stmt.query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(org_id)]).await?;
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
    validate_schedule(&payload)?;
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
        if project.get("client_id").and_then(Value::as_i64).is_some_and(|id| id != payload.client_id) {
            return Err(AppError::UnprocessableEntity("The project belongs to a different customer.".into()));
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
            due_days, tax_rate, lines_json, note, active, created_by_user_id, currency, schedule_day
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, (SELECT currency FROM orgs WHERE id = ?), ?)"#,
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
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(i64::from(NaiveDate::parse_from_str(payload.next_run_date.trim(), "%Y-%m-%d").map_err(|_| AppError::UnprocessableEntity("Enter a valid next run date.".to_string()))?.day())),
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
    expected_revision: i64,
) -> Result<Value, AppError> {
    if expected_revision <= 0 {
        return Err(AppError::UnprocessableEntity("Reload the schedule before changing its status.".into()));
    }
    let tx = db.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    let res = tx
        .execute(
            "UPDATE recurring_schedules SET active = ? WHERE org_id = ? AND id = ? AND archived_at IS NULL AND revision = ?",
            [
                LibsqlValue::Integer(if active { 1 } else { 0 }),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(id),
                LibsqlValue::Integer(expected_revision),
            ],
        )
        .await?;
    if res == 0 {
        return Err(AppError::Conflict("The schedule changed or was archived. Reload it before changing its status.".into()));
    }
    let result = list_recurring(&tx, org_id).await?;
    tx.commit().await?;
    Ok(result)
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
    expected_run_date: &str,
    expected_revision: i64,
) -> Result<Value, AppError> {
    if expected_revision < 1 { return Err(AppError::UnprocessableEntity("Reload the schedule before generating an invoice.".into())); }
    generate_invoice(db, org_id, user_id, id, Some(expected_run_date), Some(expected_revision), None).await?.ok_or(AppError::NotFound)
}

async fn generate_invoice(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    id: i64,
    expected_run_date: Option<&str>,
    expected_revision: Option<i64>,
    due_run: Option<(&str, &str)>,
) -> Result<Option<Value>, AppError> {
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

    if expected_revision.is_some_and(|expected| sched["revision"].as_i64() != Some(expected)) {
        return Err(AppError::Conflict("The schedule changed. Reload it before generating an invoice.".into()));
    }
    if let Some(expected) = expected_run_date
        && sched["next_run_date"].as_str() != Some(expected)
    {
        return Err(AppError::Conflict("This schedule has changed or an invoice was already generated. Review the invoice list before trying again.".to_string()));
    }
    if let Some((expected_date, today)) = due_run {
        // The schedule may have been generated, paused, archived or edited after the worker scan.
        if !sched["archived_at"].is_null()
            || sched["active"].as_i64() != Some(1)
            || sched["next_run_date"].as_str() != Some(expected_date)
            || expected_date > today
        {
            return Ok(None);
        }
    }
    if !sched["archived_at"].is_null() {
        return Err(AppError::Conflict(
            "Restore this schedule before generating an invoice.".into(),
        ));
    }
    let client_id = sched["client_id"].as_i64().unwrap_or(0);
    let client = crate::db::clients::find_by_id(&tx, org_id, client_id).await?.ok_or(AppError::ResourceNotFound)?;
    if client.get("archived_at").is_some_and(|value| !value.is_null()) {
        return Err(AppError::Conflict("Restore the customer before generating an invoice.".into()));
    }
    let project_id = sched["project_id"].as_i64();
    if let Some(project_id) = project_id {
        let project = crate::db::verify_child(&tx, org_id, "projects", project_id).await?;
        if project.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::Conflict("Restore the project before generating an invoice.".into()));
        }
        if project.get("client_id").and_then(Value::as_i64).is_some_and(|id| id != client_id) {
            return Err(AppError::Conflict("The project's customer changed. Review the schedule before generating an invoice.".into()));
        }
    }
    let title = sched["title"].as_str().unwrap_or("Retainer Invoice");
    let freq = sched["frequency"].as_str().unwrap_or("monthly");
    let run_date = sched["next_run_date"]
        .as_str()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| AppError::UnprocessableEntity("The schedule has no next run date.".to_string()))?
        .to_string();
    let due_days = sched["due_days"].as_i64().ok_or_else(|| {
        AppError::UnprocessableEntity("Review the recurring schedule's payment due days before generating an invoice.".into())
    })?;
    let due_date = add_days(&run_date, due_days)?;
    let tax_rate = sched["tax_rate"].as_f64()
        .filter(|rate| rate.is_finite() && (0.0..=100.0).contains(rate) && crate::db::documents::supported_percent_precision(*rate))
        .ok_or_else(|| AppError::UnprocessableEntity(
            "Review the recurring schedule's tax rate before generating an invoice.".into(),
        ))?;
    let note = sched["note"].as_str().unwrap_or("");
    let lines: Vec<RecurringLine> = serde_json::from_value(sched["lines_json"].clone())
        .map_err(|e| AppError::Internal(format!("Invalid recurring invoice lines: {e}")))?;
    if lines.is_empty() {
        return Err(AppError::Internal(
            "Recurring invoice has no line items".to_string(),
        ));
    }

    let currency = sched.get("currency")
        .and_then(Value::as_str)
        .and_then(|value| normalize_currency(Some(value)))
        .ok_or_else(|| AppError::Conflict("The recurring schedule has no valid currency. Review the organization currency before generating an invoice.".to_string()))?;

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
        recipient: Some(client.get("name").and_then(Value::as_str).unwrap_or("").to_string()),
        client_email: client.get("email").and_then(Value::as_str).unwrap_or("").to_string(),
        client_address: client.get("address").and_then(Value::as_str).unwrap_or("").to_string(),
        issue_date: Some(run_date.clone()),
        due_date: Some(due_date),
        notes: note.to_string(),
        tax_percent: tax_rate,
        items_json: Value::Array(doc_lines),
        currency: Some(currency),
        meta_json: json!({ "recurring_schedule_id": id, "recurring_schedule_title": title,
            "client_tax_id": client.get("tax_id").and_then(Value::as_str).unwrap_or("") }),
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

    let schedule_day = sched.get("schedule_day").and_then(Value::as_u64).and_then(|value| u32::try_from(value).ok()).filter(|day| (1..=31).contains(day)).unwrap_or_else(|| NaiveDate::parse_from_str(&run_date, "%Y-%m-%d").map(|date| date.day()).unwrap_or(1));
    let next_run = advance_date(&run_date, freq, schedule_day)?;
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

    Ok(Some(json!({
        "document_id": doc_id,
        "reference_no": ref_no,
    })))
}

pub async fn update_recurring(
    db: &Connection,
    org_id: i64,
    id: i64,
    payload: CreateRecurringPayload,
) -> Result<Value, AppError> {
    validate_schedule(&payload)?;
    let expected_run_date = payload.expected_run_date.as_deref().map(str::trim).filter(|value| !value.is_empty())
        .ok_or_else(|| AppError::UnprocessableEntity("Reload the schedule before editing it.".into()))?;
    let expected_revision = payload.expected_revision.filter(|revision| *revision > 0)
        .ok_or_else(|| AppError::UnprocessableEntity("Reload the schedule before editing it.".into()))?;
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
    let client = crate::db::verify_child(db, org_id, "clients", payload.client_id).await?;
    if client.get("archived_at").is_some_and(|value| !value.is_null()) {
        return Err(AppError::UnprocessableEntity("Customer is archived".into()));
    }
    if let Some(pid) = payload.project_id {
        let project = crate::db::verify_child(db, org_id, "projects", pid).await?;
        if project.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::UnprocessableEntity("Project is archived".into()));
        }
        if project.get("client_id").and_then(Value::as_i64).is_some_and(|id| id != payload.client_id) {
            return Err(AppError::UnprocessableEntity("The project belongs to a different customer.".into()));
        }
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
                next_run_date = ?, due_days = ?, tax_rate = ?, lines_json = ?, note = ?,
                schedule_day = CASE WHEN next_run_date = ? AND frequency = ? THEN schedule_day ELSE ? END
               WHERE org_id = ? AND id = ? AND archived_at IS NULL AND next_run_date = ? AND revision = ?"#,
            [
                LibsqlValue::Integer(payload.client_id),
                payload
                    .project_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(title.to_string()),
                LibsqlValue::Text(payload.frequency.clone()),
                LibsqlValue::Text(payload.next_run_date.trim().to_string()),
                LibsqlValue::Integer(payload.due_days.max(0)),
                LibsqlValue::Real(payload.tax_rate.max(0.0)),
                LibsqlValue::Text(lines_json),
                LibsqlValue::Text(payload.note.trim().to_string()),
                LibsqlValue::Text(payload.next_run_date.trim().to_string()),
                LibsqlValue::Text(payload.frequency.clone()),
                LibsqlValue::Integer(i64::from(NaiveDate::parse_from_str(payload.next_run_date.trim(), "%Y-%m-%d").map_err(|_| AppError::UnprocessableEntity("Enter a valid next run date.".to_string()))?.day())),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(id),
                LibsqlValue::Text(expected_run_date.to_string()),
                LibsqlValue::Integer(expected_revision),
            ],
        )
        .await?;
    if affected == 0 {
        return Err(AppError::Conflict("The schedule changed or generated an invoice. Reload it before saving.".into()));
    }
    list_recurring(db, org_id).await
}

pub async fn process_due_recurring_schedules(
    db: &Connection,
    now: DateTime<Utc>,
) -> Result<usize, AppError> {
    // The worker lease normally serializes runs. Persist the last considered
    // ID so a bounded batch cannot repeatedly starve later failing schedules.
    // Progress is recorded after processing: a crash can retry a batch, while
    // each generation transaction independently rechecks the scheduled date.
    let mut cursor_rows = db.query("SELECT last_schedule_id FROM recurring_worker_cursor WHERE id = 1", ()).await?;
    let after_id = match cursor_rows.next().await? {
        Some(row) => row.get::<i64>(0)?.max(0),
        None => 0,
    };
    while cursor_rows.next().await?.is_some() {}
    drop(cursor_rows);

    // An organization can be one calendar day ahead of UTC. Check each
    // candidate's local date after fetching at most one bounded page.
    let latest_date = (now.date_naive() + Duration::days(1)).format("%Y-%m-%d").to_string();
    let mut rows = db.query(
        r#"SELECT r.id, r.org_id,
                  COALESCE(r.created_by_user_id,
                      (SELECT user_id FROM org_members WHERE org_id = r.org_id ORDER BY id ASC LIMIT 1),
                      1) AS uid, r.next_run_date, o.timezone
           FROM recurring_schedules r
           JOIN orgs o ON o.id = r.org_id AND o.status = 'active'
           JOIN org_modules m ON m.org_id = r.org_id AND m.module_id = 'invoices' AND m.enabled = 1
           WHERE r.active = 1 AND r.archived_at IS NULL
             AND substr(r.next_run_date, 1, 10) <= ? AND r.id > ?
           ORDER BY r.id ASC LIMIT 200"#,
        [LibsqlValue::Text(latest_date), LibsqlValue::Integer(after_id)],
    ).await?;
    let mut count = 0_usize;
    let mut last_id = after_id;
    let mut due = Vec::new();
    while let Some(row) = rows.next().await? {
        count += 1;
        let id = row.get::<i64>(0)?;
        let org_id = row.get::<i64>(1)?;
        let uid = row.get::<i64>(2)?;
        let run_date = row.get::<String>(3).unwrap_or_default();
        let timezone = row.get::<String>(4).unwrap_or_default();
        last_id = id;
        let local_today = timezone.trim().parse::<chrono_tz::Tz>()
            .map(|tz| now.with_timezone(&tz).date_naive())
            .unwrap_or_else(|_| now.date_naive())
            .format("%Y-%m-%d").to_string();
        if id > 0 && org_id > 0 && !run_date.is_empty() && run_date.as_str() <= local_today.as_str() {
            due.push((id, org_id, uid, run_date, local_today));
        }
    }
    drop(rows);

    let mut generated = 0_usize;
    for (id, org_id, uid, run_date, local_today) in due {
        match generate_invoice(db, org_id, uid, id, None, None, Some((&run_date, &local_today))).await {
            Ok(Some(_)) => generated += 1,
            Ok(None) => (),
            Err(err) => tracing::warn!(org_id, schedule_id = id, error = ?err,
                "Failed to auto-generate due recurring invoice schedule"),
        }
    }
    // Wrap after the last page; newly due or newly created lower IDs are
    // picked up on the next pass. This cursor is scheduling state, not money.
    let next_cursor = if count < 200 { 0 } else { last_id };
    db.execute(
        "INSERT INTO recurring_worker_cursor (id, last_schedule_id) VALUES (1, ?) \
         ON CONFLICT(id) DO UPDATE SET last_schedule_id = excluded.last_schedule_id \
         WHERE recurring_worker_cursor.last_schedule_id = ?",
        [LibsqlValue::Integer(next_cursor), LibsqlValue::Integer(after_id)],
    ).await?;
    Ok(generated)
}
