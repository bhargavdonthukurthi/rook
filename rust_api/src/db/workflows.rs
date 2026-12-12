use crate::db::documents::{DocumentPayload, find_by_id, save_document_with_opts};
use crate::db::projects::find_by_id as find_project_by_id;
use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use chrono::Utc;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Value, json};

pub async fn create_project_from_quote(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    quote_id: i64,
) -> Result<Value, AppError> {
    let quote = match find_by_id(db, org_id, quote_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };

    let kind = quote.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    if kind != "quote" {
        return Err(AppError::UnprocessableEntity(
            "Only quotes can create projects".to_string(),
        ));
    }

    let status = quote.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if status != "approved" {
        return Err(AppError::UnprocessableEntity(
            "Quote must be approved before creating a project".to_string(),
        ));
    }

    let meta = quote.get("meta_json");
    let pricing_mode = meta
        .and_then(|m| m.get("quote_pricing_mode"))
        .and_then(|v| v.as_str());
    if pricing_mode == Some("rates_only") {
        return Err(AppError::UnprocessableEntity(
            "Rates-only quotes have no fixed contract value; agree a project budget before creating a project from this quote".to_string(),
        ));
    }

    let client_id = quote.get("client_id").and_then(|v| v.as_i64());
    let quote_ref = quote
        .get("reference")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let recipient = quote
        .get("recipient")
        .and_then(|v| v.as_str())
        .unwrap_or("Client");
    let project_name = quote
        .get("project")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("{} Project", recipient));
    let notes_scope = quote
        .get("notes")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            let line = s.lines().next().unwrap_or(s).trim();
            if line.chars().count() > 120 {
                format!("{}…", line.chars().take(119).collect::<String>())
            } else {
                line.to_string()
            }
        });
    let tagline = notes_scope.unwrap_or_else(|| {
        format!(
            "Scope per Quote {}",
            if quote_ref.is_empty() {
                quote_id.to_string()
            } else {
                quote_ref.to_string()
            }
        )
    });
    let contract_value = quote.get("total").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let start_date = Utc::now().to_rfc3339();

    let ins_sql = r#"
        INSERT INTO projects (
            org_id, client_id, name, tagline, contract_value, status, start_date, meta_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    "#;
    db.execute(
        ins_sql,
        [
            LibsqlValue::Integer(org_id),
            client_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(project_name),
            LibsqlValue::Text(tagline),
            LibsqlValue::Real(contract_value),
            LibsqlValue::Text("Active".to_string()),
            LibsqlValue::Text(start_date),
            LibsqlValue::Text(json!({ "source": { "quote_id": quote_id } }).to_string()),
        ],
    )
    .await?;

    let project_id = db.last_insert_rowid();

    db.execute(
        "UPDATE documents SET project_id = ?, updated_at = datetime('now') WHERE id = ? AND org_id = ?",
        [
            LibsqlValue::Integer(project_id),
            LibsqlValue::Integer(quote_id),
            LibsqlValue::Integer(org_id),
        ],
    )
    .await?;

    emit_event(
        db,
        org_id,
        "quote.converted_to_project",
        "documents",
        quote_id,
        None,
        Some(user_id),
    )
    .await?;

    let project = find_project_by_id(db, org_id, project_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    let updated_quote = find_by_id(db, org_id, quote_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;

    Ok(json!({
        "project": project,
        "quote": updated_quote
    }))
}

pub async fn create_milestone_invoice(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    project_id: i64,
    milestone_id: i64,
    payload: DocumentPayload,
) -> Result<Value, AppError> {
    let m_stmt = db
        .prepare(
            r#"
            SELECT m.* FROM project_milestones m
            JOIN projects p ON p.id = m.project_id
            WHERE p.org_id = ? AND m.id = ?
        "#,
        )
        .await?;
    let mut m_rows = m_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(milestone_id),
        ])
        .await?;
    let milestone = match m_rows.next().await? {
        Some(r) => row_to_json(&r)?,
        None => return Err(AppError::ResourceNotFound),
    };
    while m_rows.next().await?.is_some() {}

    let m_project_id = milestone
        .get("project_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    if m_project_id != project_id {
        return Err(AppError::CustomNotFound("Milestone not found".to_string()));
    }

    if payload.kind != "invoice" || payload.project_id != Some(project_id) {
        return Err(AppError::UnprocessableEntity(
            "Milestone invoice must target this project".to_string(),
        ));
    }

    if milestone
        .get("invoice_id")
        .and_then(|v| v.as_i64())
        .is_some()
        || matches!(
            milestone.get("status").and_then(|v| v.as_str()),
            Some("Invoiced" | "Billed")
        )
    {
        return Err(AppError::Conflict(
            "Milestone has already been invoiced".to_string(),
        ));
    }

    let saved_invoice = save_document_with_opts(db, org_id, payload, None, user_id, true).await?;
    let invoice_id = saved_invoice
        .get("id")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| AppError::Internal("Invoice missing id".to_string()))?;

    let affected = db
        .execute(
            "UPDATE project_milestones SET status = 'Invoiced', invoice_id = ? WHERE id = ? AND invoice_id IS NULL",
            [
                LibsqlValue::Integer(invoice_id),
                LibsqlValue::Integer(milestone_id),
            ],
        )
        .await?;
    if affected == 0 {
        let _ = db
            .execute(
                "DELETE FROM documents WHERE id = ? AND org_id = ?",
                [
                    LibsqlValue::Integer(invoice_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await;
        return Err(AppError::Conflict(
            "Milestone has already been invoiced".to_string(),
        ));
    }

    emit_event(
        db,
        org_id,
        "invoice.milestone_billed",
        "project_milestones",
        milestone_id,
        Some(&json!({ "project_id": project_id })),
        Some(user_id),
    )
    .await?;

    let refetched_m_stmt = db
        .prepare("SELECT * FROM project_milestones WHERE id = ?")
        .await?;
    let mut refetched_m_rows = refetched_m_stmt
        .query([LibsqlValue::Integer(milestone_id)])
        .await?;
    let updated_milestone = match refetched_m_rows.next().await? {
        Some(r) => row_to_json(&r)?,
        None => return Err(AppError::ResourceNotFound),
    };

    Ok(json!({
        "invoice": saved_invoice,
        "milestone": updated_milestone
    }))
}
