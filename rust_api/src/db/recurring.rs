use crate::db::{emit_event, row_to_json};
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
        .prepare("SELECT id FROM clients WHERE org_id = ? AND id = ?")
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
        crate::db::verify_child(db, org_id, "projects", project_id).await?;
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
            "UPDATE recurring_schedules SET active = ? WHERE org_id = ? AND id = ?",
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

pub async fn delete_recurring(db: &Connection, org_id: i64, id: i64) -> Result<(), AppError> {
    let res = db
        .execute(
            "DELETE FROM recurring_schedules WHERE org_id = ? AND id = ?",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(id)],
        )
        .await?;
    if res == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}

pub async fn generate_invoice_now(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    id: i64,
) -> Result<Value, AppError> {
    let stmt = db
        .prepare("SELECT * FROM recurring_schedules WHERE org_id = ? AND id = ?")
        .await?;
    let mut rows = stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(id)])
        .await?;
    let row = rows.next().await?.ok_or(AppError::NotFound)?;
    let sched = row_to_json(&row)?;
    while rows.next().await?.is_some() {}

    let client_id = sched["client_id"].as_i64().unwrap_or(0);
    let project_id = sched["project_id"].as_i64();
    if let Some(project_id) = project_id {
        crate::db::verify_child(db, org_id, "projects", project_id).await?;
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
    let lines = sched["lines_json"].as_array().cloned().unwrap_or_default();

    let mut subtotal_minor: i64 = 0;
    let mut doc_lines = Vec::new();
    for l in &lines {
        let desc = l["description"].as_str().unwrap_or("Service");
        let qty = l["quantity"].as_f64().unwrap_or(1.0);
        let price = l["unit_price_minor"].as_i64().unwrap_or(0);
        let amt = (qty * price as f64).round() as i64;
        subtotal_minor += amt;
        doc_lines.push(json!({
            "description": desc,
            "quantity": qty,
            "unit_price_minor": price,
            "total_minor": amt,
        }));
    }
    let tax_minor = ((subtotal_minor as f64) * (tax_rate / 100.0)).round() as i64;
    let total_minor = subtotal_minor + tax_minor;

    let org_stmt = db.prepare("SELECT currency FROM orgs WHERE id = ?").await?;
    let mut org_rows = org_stmt.query([LibsqlValue::Integer(org_id)]).await?;
    let currency = if let Some(r) = org_rows.next().await? {
        r.get::<String>(0).unwrap_or_else(|_| "INR".to_string())
    } else {
        "INR".to_string()
    };
    while org_rows.next().await?.is_some() {}

    let tx = db.transaction().await?;
    let cnt_stmt = tx
        .prepare("SELECT COUNT(*) FROM documents WHERE org_id = ? AND kind = 'invoice'")
        .await?;
    let mut cnt_rows = cnt_stmt.query([LibsqlValue::Integer(org_id)]).await?;
    let count = if let Some(r) = cnt_rows.next().await? {
        r.get::<i64>(0).unwrap_or(0)
    } else {
        0
    };
    while cnt_rows.next().await?.is_some() {}
    let ref_no = format!("INV-{:05}", count + 1);

    tx.execute(
        r#"INSERT INTO documents (
            org_id, kind, client_id, project_id, title, reference_no, status,
            issue_date, due_date, currency, subtotal_minor, tax_rate, tax_minor,
            total_minor, notes, items_json, created_by_user_id
        ) VALUES (?, 'invoice', ?, ?, ?, ?, 'Draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"#,
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
            project_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(title.to_string()),
            LibsqlValue::Text(ref_no.clone()),
            LibsqlValue::Text(run_date.clone()),
            LibsqlValue::Text(due_date),
            LibsqlValue::Text(currency),
            LibsqlValue::Integer(subtotal_minor),
            LibsqlValue::Real(tax_rate),
            LibsqlValue::Integer(tax_minor),
            LibsqlValue::Integer(total_minor),
            LibsqlValue::Text(note.to_string()),
            LibsqlValue::Text(Value::Array(doc_lines).to_string()),
            LibsqlValue::Integer(user_id),
        ],
    )
    .await?;
    let doc_id = tx.last_insert_rowid();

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
