use crate::db::contracts::{
    TradeRatePayload, canonical_billing_category, get_contract, list_trade_rates,
    normalize_lump_sum_source, save_trade_rate_conn,
};
use crate::db::documents::{DocumentPayload, find_by_id, from_minor, save_document_with_opts};
use crate::db::project_repair::{build_quote_conversion_snapshot, insert_quote_sov_lines};
use crate::db::projects::find_by_id as find_project_by_id;
use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use chrono::Utc;
use libsql::{Connection, Transaction, Value as LibsqlValue};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Debug, Clone, Deserialize, Default)]
pub struct QuoteToProjectPayload {
    #[serde(default)]
    pub billing_model: Option<String>,
    #[serde(default)]
    pub lump_sum_billing_source: Option<String>,
    #[serde(default)]
    pub estimated_value_minor: Option<i64>,
    #[serde(default)]
    pub lpo_cap_minor: Option<i64>,
    #[serde(default)]
    pub trade_rates: Vec<TradeRatePayload>,
    #[serde(default)]
    pub contract_title: Option<String>,
    #[serde(default)]
    pub budget_notes: Option<String>,
}

async fn next_contract_number(tx: &Transaction, org_id: i64) -> Result<String, AppError> {
    let stmt = tx
        .prepare("SELECT COALESCE(MAX(id), 0) + 1 FROM contracts WHERE org_id = ?")
        .await?;
    let mut rows = stmt.query([org_id]).await?;
    let seq = rows
        .next()
        .await?
        .and_then(|r| r.get::<i64>(0).ok())
        .unwrap_or(1);
    while rows.next().await?.is_some() {}
    Ok(format!("CON-{:04}", seq))
}

async fn org_currency(db: &Connection, org_id: i64) -> Result<String, AppError> {
    let stmt = db
        .prepare("SELECT COALESCE(NULLIF(TRIM(currency), ''), 'AED') FROM orgs WHERE id = ?")
        .await?;
    let mut rows = stmt.query([org_id]).await?;
    let cur = rows
        .next()
        .await?
        .and_then(|r| r.get::<String>(0).ok())
        .unwrap_or_else(|| "AED".to_string());
    while rows.next().await?.is_some() {}
    Ok(cur)
}

async fn find_existing_project_for_quote(
    conn: &Connection,
    org_id: i64,
    quote_id: i64,
    quote_project_id: Option<i64>,
) -> Result<Option<i64>, AppError> {
    let stmt = conn
        .prepare(
            "SELECT id FROM projects
             WHERE org_id = ? AND source_quote_id = ? AND archived_at IS NULL
             ORDER BY id ASC LIMIT 1",
        )
        .await?;
    let mut rows = stmt.query([org_id, quote_id]).await?;
    let found = rows.next().await?.and_then(|r| r.get::<i64>(0).ok());
    while rows.next().await?.is_some() {}
    if found.is_some() {
        return Ok(found);
    }

    if let Some(pid) = quote_project_id {
        let p_stmt = conn
            .prepare("SELECT id FROM projects WHERE org_id = ? AND id = ? AND archived_at IS NULL LIMIT 1")
            .await?;
        let mut p_rows = p_stmt.query([org_id, pid]).await?;
        let valid = p_rows.next().await?.and_then(|r| r.get::<i64>(0).ok());
        while p_rows.next().await?.is_some() {}
        if valid.is_some() {
            return Ok(valid);
        }
    }
    Ok(None)
}

async fn load_conversion_bundle(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    quote_id: i64,
    already_converted: bool,
) -> Result<Value, AppError> {
    let project = find_project_by_id(db, org_id, project_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    let updated_quote = find_by_id(db, org_id, quote_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;

    let c_stmt = db
        .prepare(
            "SELECT id FROM contracts
             WHERE org_id = ? AND project_id = ? AND archived_at IS NULL
             ORDER BY CASE WHEN contract_type = 'CLIENT' THEN 0 ELSE 1 END, id ASC
             LIMIT 1",
        )
        .await?;
    let mut c_rows = c_stmt.query([org_id, project_id]).await?;
    let contract_id = c_rows.next().await?.and_then(|r| r.get::<i64>(0).ok());
    while c_rows.next().await?.is_some() {}

    let contract = if let Some(cid) = contract_id {
        get_contract(db, org_id, cid).await?
    } else {
        None
    };

    let trade_rates = if let Some(cid) = contract_id {
        list_trade_rates(db, org_id, cid).await?
    } else {
        Vec::new()
    };

    let b_stmt = db
        .prepare("SELECT * FROM project_budgets WHERE org_id = ? AND project_id = ? LIMIT 1")
        .await?;
    let mut b_rows = b_stmt.query([org_id, project_id]).await?;
    let budget = match b_rows.next().await? {
        Some(r) => Some(row_to_json(&r)?),
        None => None,
    };
    while b_rows.next().await?.is_some() {}

    Ok(json!({
        "already_converted": already_converted,
        "project": project,
        "contract": contract,
        "budget": budget,
        "trade_rates": trade_rates,
        "quote": updated_quote,
    }))
}

pub async fn create_project_from_quote(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    quote_id: i64,
    payload: QuoteToProjectPayload,
) -> Result<Value, AppError> {
    let quote = match find_by_id(db, org_id, quote_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };
    if quote
        .get("archived_at")
        .is_some_and(|value| !value.is_null())
    {
        return Err(AppError::Conflict(
            "Restore this quote before creating a project.".into(),
        ));
    }

    let kind = quote.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    if kind != "quote" {
        return Err(AppError::UnprocessableEntity(
            "Only quotes can create projects".to_string(),
        ));
    }

    if quote.get("quote_pricing_valid").and_then(Value::as_i64) != Some(1) {
        return Err(AppError::UnprocessableEntity("Review the saved quotation pricing mode before conversion.".into()));
    }

    let status = quote.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if status != "approved" {
        return Err(AppError::UnprocessableEntity(
            "Quote must be approved before creating a project".to_string(),
        ));
    }

    // Validate and derive the conversion from one locked snapshot. The quote may
    // have been edited, archived, or converted since the initial read.
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let locked_quote = find_by_id(&tx, org_id, quote_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if locked_quote != quote {
        return Err(AppError::Conflict(
            "The quotation changed while preparing the project. Reload and try again.".into(),
        ));
    }
    let quote_project_id = locked_quote.get("project_id").and_then(Value::as_i64);
    if let Some(existing_pid) =
        find_existing_project_for_quote(&tx, org_id, quote_id, quote_project_id).await?
    {
        if quote_project_id != Some(existing_pid) {
            tx.execute(
                "UPDATE documents SET project_id = ?, updated_at = datetime('now')
                 WHERE id = ? AND org_id = ? AND project_id IS NULL",
                [
                    LibsqlValue::Integer(existing_pid),
                    LibsqlValue::Integer(quote_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await?;
        }
        let bundle = load_conversion_bundle(&tx, org_id, existing_pid, quote_id, true).await?;
        tx.commit().await?;
        return Ok(bundle);
    }

    let org_cur = org_currency(&tx, org_id).await?;
    let snapshot = build_quote_conversion_snapshot(&quote, &org_cur);
    let exp = crate::db::documents::currency_exponent(Some(&snapshot.currency));
    let is_rates_only = snapshot.pricing_mode == "rates_only";

    let billing_model = if is_rates_only {
        let raw_model = payload
            .billing_model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::UnprocessableEntity(
                    "Rates-only quotes require selecting a billing type (HOURLY, DAILY, or MONTHLY)."
                        .to_string(),
                )
            })?;
        let cat = canonical_billing_category(raw_model);
        if cat == "LUMP_SUM" {
            return Err(AppError::UnprocessableEntity(
                "Rates-only quotes require HOURLY, DAILY, or MONTHLY billing type.".to_string(),
            ));
        }
        if payload.trade_rates.is_empty() {
            return Err(AppError::UnprocessableEntity(
                "Add at least one trade rate before converting a rates-only quote.".to_string(),
            ));
        }
        cat.to_string()
    } else {
        payload
            .billing_model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("LUMP_SUM")
            .to_ascii_uppercase()
    };

    let lump_sum_source = normalize_lump_sum_source(payload.lump_sum_billing_source.as_deref())?;
    let start_date = Utc::now().to_rfc3339();
    let contract_value_minor = snapshot.ex_vat_value_minor;
    let contract_value_dec = from_minor(contract_value_minor, exp);

    let ins_proj_sql = r#"
        INSERT INTO projects (
            org_id, client_id, source_quote_id, name, tagline, scope_text, currency,
            contract_value, contract_value_minor, status, start_date, meta_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending contract', ?, ?)
    "#;
    tx.execute(
        ins_proj_sql,
        [
            LibsqlValue::Integer(org_id),
            snapshot
                .client_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(quote_id),
            LibsqlValue::Text(snapshot.project_name.clone()),
            LibsqlValue::Text(snapshot.tagline.clone()),
            LibsqlValue::Text(snapshot.scope_text.clone()),
            LibsqlValue::Text(snapshot.currency.clone()),
            LibsqlValue::Real(contract_value_dec),
            LibsqlValue::Integer(contract_value_minor),
            LibsqlValue::Text(start_date.clone()),
            LibsqlValue::Text(
                json!({
                    "source": {
                        "quote_id": quote_id,
                        "quote_reference": snapshot.quote_ref,
                        "pricing_mode": snapshot.pricing_mode,
                    }
                })
                .to_string(),
            ),
        ],
    )
    .await?;
    let project_id = tx.last_insert_rowid();

    let contract_number = next_contract_number(&tx, org_id).await?;
    let contract_title = payload
        .contract_title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&snapshot.project_name)
        .to_string();

    let ins_contract_sql = r#"
        INSERT INTO contracts (
            org_id, project_id, client_id, source_quote_id, contract_number, title,
            contract_type, billing_model, original_value_minor, revised_value_minor,
            estimated_value_minor, lpo_cap_minor, currency, retention_percent,
            retention_percent_milli, tax_percent_milli, lump_sum_billing_source,
            status, start_date, payment_terms, notes, meta_json
        ) VALUES (?, ?, ?, ?, ?, ?, 'CLIENT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?)
    "#;
    tx.execute(
        ins_contract_sql,
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
            snapshot
                .client_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(quote_id),
            LibsqlValue::Text(contract_number.clone()),
            LibsqlValue::Text(contract_title),
            LibsqlValue::Text(billing_model.clone()),
            LibsqlValue::Integer(contract_value_minor),
            LibsqlValue::Integer(contract_value_minor),
            payload
                .estimated_value_minor
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            payload
                .lpo_cap_minor
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(snapshot.currency.clone()),
            LibsqlValue::Real(snapshot.retention_percent),
            LibsqlValue::Integer(snapshot.retention_percent_milli),
            LibsqlValue::Integer(snapshot.tax_percent_milli),
            LibsqlValue::Text(lump_sum_source),
            LibsqlValue::Text(start_date),
            LibsqlValue::Text(snapshot.payment_terms.clone()),
            LibsqlValue::Text(snapshot.scope_text.clone()),
            LibsqlValue::Text(
                json!({
                    "source_quote_id": quote_id,
                    "source_quote_reference": snapshot.quote_ref,
                    "pricing_mode": snapshot.pricing_mode,
                })
                .to_string(),
            ),
        ],
    )
    .await?;
    let contract_id = tx.last_insert_rowid();

    if !snapshot.sov_lines.is_empty() {
        insert_quote_sov_lines(&tx, org_id, contract_id, &snapshot.sov_lines).await?;
    }

    for rate in payload.trade_rates {
        save_trade_rate_conn(
            &tx,
            org_id,
            user_id,
            contract_id,
            &snapshot.currency,
            rate,
            None,
        )
        .await?;
    }

    let budget_notes = payload
        .budget_notes
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    tx.execute(
        "INSERT INTO project_budgets (
            org_id, project_id, source_quote_id, currency,
            original_cost_minor, revised_cost_minor, notes, created_by_user_id
         ) VALUES (?, ?, ?, ?, 0, 0, ?, ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
            LibsqlValue::Integer(quote_id),
            LibsqlValue::Text(snapshot.currency.clone()),
            LibsqlValue::Text(budget_notes),
            LibsqlValue::Integer(user_id),
        ],
    )
    .await?;

    tx.execute(
        "UPDATE documents SET project_id = ?, updated_at = datetime('now') WHERE id = ? AND org_id = ?",
        [
            LibsqlValue::Integer(project_id),
            LibsqlValue::Integer(quote_id),
            LibsqlValue::Integer(org_id),
        ],
    )
    .await?;

    emit_event(
        &tx,
        org_id,
        "quote.converted_to_project",
        "documents",
        quote_id,
        Some(&json!({
            "project_id": project_id,
            "contract_id": contract_id,
            "contract_number": contract_number,
            "billing_model": billing_model,
            "contract_value_minor": contract_value_minor,
        })),
        Some(user_id),
    )
    .await?;

    emit_event(
        &tx,
        org_id,
        "project.created",
        "projects",
        project_id,
        Some(&json!({
            "source_quote_id": quote_id,
            "contract_value_minor": contract_value_minor,
            "status": "Pending contract",
        })),
        Some(user_id),
    )
    .await?;

    emit_event(
        &tx,
        org_id,
        "contract.created",
        "contracts",
        contract_id,
        Some(&json!({
            "project_id": project_id,
            "contract_number": contract_number,
            "status": "DRAFT",
            "billing_model": billing_model,
        })),
        Some(user_id),
    )
    .await?;

    // Assemble the response before committing so a read failure cannot be
    // reported as a failed conversion after the project has been created.
    let bundle = load_conversion_bundle(&tx, org_id, project_id, quote_id, false).await?;
    tx.commit().await?;
    Ok(bundle)
}

pub async fn create_milestone_invoice(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    project_id: i64,
    milestone_id: i64,
    mut payload: DocumentPayload,
) -> Result<Value, AppError> {
    let project = find_project_by_id(db, org_id, project_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if project.get("archived_at").is_some_and(|value| !value.is_null()) {
        return Err(AppError::Conflict(
            "Restore this project before billing a milestone.".into(),
        ));
    }
    if project
        .get("status")
        .and_then(|v| v.as_str())
        .is_some_and(|s| s.eq_ignore_ascii_case("Pending contract"))
    {
        return Err(AppError::UnprocessableEntity(
            "Authorize the project via signed contract, LPO, or LOA before billing milestones."
                .to_string(),
        ));
    }

    let m_stmt = db
        .prepare(
            r#"
            SELECT m.* FROM project_milestones m
            JOIN projects p ON p.id = m.project_id
            WHERE p.org_id = ? AND m.id = ? AND m.archived_at IS NULL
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

    if !matches!(
        milestone.get("status").and_then(Value::as_str),
        Some("Approved" | "Completed")
    ) {
        return Err(AppError::UnprocessableEntity(
            "Approve or complete this milestone before creating its invoice.".into(),
        ));
    }

    // Respect lump-sum single-source lock and attach contract_id for pre-VAT retention.
    let m_contract_id = milestone.get("contract_id").and_then(|v| v.as_i64());
    if let (Some(assigned), Some(selected)) = (m_contract_id, payload.contract_id)
        && assigned != selected
    {
        return Err(AppError::UnprocessableEntity(
            "Use the milestone's assigned contract when creating its invoice.".into(),
        ));
    }
    let resolved_contract_id = payload.contract_id.or(m_contract_id).or(
        {
            let c_stmt = db
                .prepare(
                    "SELECT id FROM contracts WHERE org_id = ? AND project_id = ? AND contract_type = 'CLIENT' AND archived_at IS NULL ORDER BY id ASC LIMIT 1",
                )
                .await?;
            let mut c_rows = c_stmt.query([org_id, project_id]).await?;
            let cid = c_rows.next().await?.and_then(|r| r.get::<i64>(0).ok());
            while c_rows.next().await?.is_some() {}
            cid
        },
    );

    if let Some(cid) = resolved_contract_id {
        let (c, _proj, billing_category) =
            crate::db::contracts::validate_contract_for_invoice(db, org_id, cid, false).await?;
        if billing_category == "LUMP_SUM"
            && c.get("lump_sum_billing_source").and_then(|v| v.as_str()) == Some("SOV")
        {
            return Err(AppError::Conflict(
                "This lump-sum contract is locked to SOV billing; milestone billing is blocked."
                    .to_string(),
            ));
        }
        payload.contract_id = Some(cid);
    }

    let saved_invoice = save_document_with_opts(db, org_id, payload, None, user_id, true).await?;
    let invoice_id = saved_invoice
        .get("id")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| AppError::Internal("Invoice missing id".to_string()))?;

    let affected = db
        .execute(
            "UPDATE project_milestones SET status = 'Invoiced', invoice_id = ?
             WHERE id = ? AND project_id = ? AND invoice_id IS NULL AND archived_at IS NULL",
            [
                LibsqlValue::Integer(invoice_id),
                LibsqlValue::Integer(milestone_id),
                LibsqlValue::Integer(project_id),
            ],
        )
        .await?;
    if affected == 0 {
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
    while refetched_m_rows.next().await?.is_some() {}

    Ok(json!({
        "invoice": saved_invoice,
        "milestone": updated_milestone
    }))
}
