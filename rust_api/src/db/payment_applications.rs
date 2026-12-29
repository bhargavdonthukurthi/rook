use crate::db::documents::{
    DocumentPayload, currency_exponent, fetch_org_bank_details, from_minor, save_document_with_opts,
};
use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use chrono::{Datelike, Utc};
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

fn default_quantity() -> f64 {
    1.0
}

fn default_uom() -> String {
    "NOS".to_string()
}

fn default_retention_percent() -> f64 {
    10.0
}

fn default_tax_percent() -> f64 {
    5.0
}

async fn resolve_payment_app_bank_details(
    db: &Connection,
    org_id: i64,
    status: &str,
    explicit_bank_details: &str,
) -> Result<String, AppError> {
    if !explicit_bank_details.trim().is_empty() {
        return Ok(explicit_bank_details.to_string());
    }
    let normalized = status.trim().to_lowercase();
    if normalized == "submitted" || normalized == "certified" || normalized == "invoiced" {
        return fetch_org_bank_details(db, org_id).await;
    }
    Ok(String::new())
}

fn default_currency() -> String {
    "AED".to_string()
}

fn default_pay_app_status() -> String {
    "submitted".to_string()
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct PaymentApplicationLineItem {
    #[serde(default)]
    pub contract_item_id: Option<i64>,
    #[serde(default)]
    pub item_number: String,
    pub description: String,
    #[serde(default = "default_quantity")]
    pub quantity: f64,
    #[serde(default = "default_uom")]
    pub unit_of_measure: String,
    #[serde(default)]
    pub unit_price_minor: i64,
    #[serde(default)]
    pub total_amount_minor: i64,
    #[serde(default)]
    pub previous_progress_percent: f64,
    #[serde(default)]
    pub current_progress_percent: f64,
    #[serde(default)]
    pub overall_progress_percent: f64,
    #[serde(default)]
    pub previous_amount_minor: i64,
    #[serde(default)]
    pub current_amount_minor: i64,
    #[serde(default)]
    pub cumulative_amount_minor: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct PaymentApplicationPayload {
    #[serde(default)]
    pub project_id: Option<i64>,
    #[serde(default)]
    pub contract_id: Option<i64>,
    pub application_number: i64,
    pub reference: String,
    pub issue_date: String,
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub attention: String,
    pub client_name: String,
    #[serde(default)]
    pub client_address: String,
    #[serde(default)]
    pub project_name: String,
    #[serde(default = "default_retention_percent")]
    pub retention_percent: f64,
    #[serde(default = "default_tax_percent")]
    pub tax_percent: f64,
    #[serde(default = "default_currency")]
    pub currency: String,
    #[serde(default = "default_pay_app_status")]
    pub status: String,
    #[serde(default)]
    pub lines: Vec<PaymentApplicationLineItem>,
    #[serde(default)]
    pub payment_terms: String,
    #[serde(default)]
    pub bank_details: String,
    #[serde(default)]
    pub meta_json: Value,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct PaymentApplicationStatusPayload {
    pub status: String,
}

pub fn shape_payment_application(row: &Value) -> Value {
    let meta = match row.get("meta_json") {
        Some(Value::Object(m)) => Value::Object(m.clone()),
        Some(Value::String(s)) => serde_json::from_str::<Value>(s).unwrap_or_else(|_| json!({})),
        _ => json!({}),
    };

    let currency = row
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("AED")
        .to_string();
    let exp = currency_exponent(Some(&currency));

    let contract_total_m = row
        .get("contract_total_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let previous_work_m = row
        .get("previous_work_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let current_work_m = row
        .get("current_work_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let cumulative_work_m = row
        .get("cumulative_work_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let retention_amount_m = row
        .get("retention_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let overall_current_m = row
        .get("overall_current_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let tax_amount_m = row
        .get("tax_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let total_amount_m = row
        .get("total_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);

    let lines = meta.get("lines").cloned().unwrap_or_else(|| json!([]));
    let payment_terms = meta
        .get("payment_terms")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let bank_details = meta
        .get("bank_details")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let invoice_id = meta.get("invoice_id").cloned();
    let invoice_reference = meta.get("invoice_reference").cloned();

    let mut obj = serde_json::Map::new();
    obj.insert(
        "id".to_string(),
        json!(row.get("id").and_then(|v| v.as_i64()).unwrap_or(0)),
    );
    obj.insert(
        "org_id".to_string(),
        json!(row.get("org_id").and_then(|v| v.as_i64()).unwrap_or(0)),
    );
    obj.insert(
        "project_id".to_string(),
        json!(row.get("project_id").and_then(|v| v.as_i64()).unwrap_or(0)),
    );
    obj.insert(
        "contract_id".to_string(),
        json!(row.get("contract_id").and_then(|v| v.as_i64())),
    );
    obj.insert(
        "application_number".to_string(),
        json!(
            row.get("application_number")
                .and_then(|v| v.as_i64())
                .unwrap_or(0)
        ),
    );
    obj.insert(
        "reference".to_string(),
        json!(row.get("reference").and_then(|v| v.as_str()).unwrap_or("")),
    );
    obj.insert(
        "issue_date".to_string(),
        json!(row.get("issue_date").and_then(|v| v.as_str()).unwrap_or("")),
    );
    obj.insert(
        "subject".to_string(),
        json!(row.get("subject").and_then(|v| v.as_str()).unwrap_or("")),
    );
    obj.insert(
        "attention".to_string(),
        json!(row.get("attention").and_then(|v| v.as_str()).unwrap_or("")),
    );
    obj.insert(
        "client_name".to_string(),
        json!(
            row.get("client_name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
        ),
    );
    obj.insert(
        "client_address".to_string(),
        json!(
            row.get("client_address")
                .and_then(|v| v.as_str())
                .unwrap_or("")
        ),
    );
    obj.insert(
        "project_name".to_string(),
        json!(
            row.get("project_name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
        ),
    );
    obj.insert(
        "retention_percent".to_string(),
        json!(
            row.get("retention_percent")
                .and_then(|v| v.as_f64())
                .unwrap_or(10.0)
        ),
    );
    obj.insert(
        "tax_percent".to_string(),
        json!(
            row.get("tax_percent")
                .and_then(|v| v.as_f64())
                .unwrap_or(5.0)
        ),
    );
    obj.insert("contract_total_minor".to_string(), json!(contract_total_m));
    obj.insert(
        "contract_total".to_string(),
        json!(from_minor(contract_total_m, exp)),
    );
    obj.insert("previous_work_minor".to_string(), json!(previous_work_m));
    obj.insert(
        "previous_work".to_string(),
        json!(from_minor(previous_work_m, exp)),
    );
    obj.insert("current_work_minor".to_string(), json!(current_work_m));
    obj.insert(
        "current_work".to_string(),
        json!(from_minor(current_work_m, exp)),
    );
    obj.insert(
        "cumulative_work_minor".to_string(),
        json!(cumulative_work_m),
    );
    obj.insert(
        "cumulative_work".to_string(),
        json!(from_minor(cumulative_work_m, exp)),
    );
    obj.insert(
        "retention_amount_minor".to_string(),
        json!(retention_amount_m),
    );
    obj.insert(
        "retention_amount".to_string(),
        json!(from_minor(retention_amount_m, exp)),
    );
    obj.insert(
        "overall_current_minor".to_string(),
        json!(overall_current_m),
    );
    obj.insert(
        "overall_current_minor_raw".to_string(),
        json!(overall_current_m),
    );
    obj.insert(
        "overall_current".to_string(),
        json!(from_minor(overall_current_m, exp)),
    );
    obj.insert("tax_amount_minor".to_string(), json!(tax_amount_m));
    obj.insert(
        "tax_amount".to_string(),
        json!(from_minor(tax_amount_m, exp)),
    );
    obj.insert("total_amount_minor".to_string(), json!(total_amount_m));
    obj.insert(
        "total_amount".to_string(),
        json!(from_minor(total_amount_m, exp)),
    );
    obj.insert("currency".to_string(), json!(currency));
    obj.insert(
        "status".to_string(),
        json!(
            row.get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("submitted")
        ),
    );
    obj.insert(
        "storage_key".to_string(),
        row.get("storage_key").cloned().unwrap_or(Value::Null),
    );
    obj.insert("invoice_id".to_string(), invoice_id.unwrap_or(Value::Null));
    obj.insert(
        "invoice_reference".to_string(),
        invoice_reference.unwrap_or(Value::Null),
    );
    obj.insert("lines".to_string(), lines);
    obj.insert("payment_terms".to_string(), json!(payment_terms));
    obj.insert("bank_details".to_string(), json!(bank_details));
    obj.insert("meta_json".to_string(), meta);
    obj.insert(
        "created_at".to_string(),
        json!(row.get("created_at").and_then(|v| v.as_str()).unwrap_or("")),
    );
    obj.insert(
        "updated_at".to_string(),
        json!(row.get("updated_at").and_then(|v| v.as_str()).unwrap_or("")),
    );
    Value::Object(obj)
}

pub async fn list_payment_applications(
    db: &Connection,
    org_id: i64,
    project_id: Option<i64>,
    contract_id: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    list_payment_applications_paginated(db, org_id, project_id, contract_id, None, None).await
}

pub async fn list_payment_applications_paginated(
    db: &Connection,
    org_id: i64,
    project_id: Option<i64>,
    contract_id: Option<i64>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = "SELECT * FROM payment_applications WHERE org_id = ?".to_string();
    let mut args = vec![LibsqlValue::Integer(org_id)];

    if let Some(pid) = project_id {
        sql.push_str(" AND project_id = ?");
        args.push(LibsqlValue::Integer(pid));
    }
    if let Some(cid) = contract_id {
        sql.push_str(" AND contract_id = ?");
        args.push(LibsqlValue::Integer(cid));
    }
    sql.push_str(" ORDER BY application_number ASC, id ASC");
    crate::db::append_pagination(&mut sql, &mut args, limit, offset);

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(args).await?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        out.push(shape_payment_application(&r));
    }
    Ok(out)
}

pub async fn get_payment_application(
    db: &Connection,
    org_id: i64,
    app_id: i64,
) -> Result<Option<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM payment_applications WHERE id = ? AND org_id = ?")
        .await?;
    let mut rows = stmt
        .query([LibsqlValue::Integer(app_id), LibsqlValue::Integer(org_id)])
        .await?;
    if let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        Ok(Some(shape_payment_application(&r)))
    } else {
        Ok(None)
    }
}

pub async fn get_next_payment_application_baseline(
    db: &Connection,
    org_id: i64,
    contract_id: i64,
) -> Result<Value, AppError> {
    // Verify contract
    let c_stmt = db
        .prepare("SELECT * FROM contracts WHERE org_id = ? AND id = ?")
        .await?;
    let mut c_rows = c_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
        ])
        .await?;
    let contract = match c_rows.next().await? {
        Some(r) => row_to_json(&r)?,
        None => return Err(AppError::ResourceNotFound),
    };

    let project_id = contract
        .get("project_id")
        .and_then(|v| v.as_i64())
        .ok_or(AppError::ResourceNotFound)?;

    // Verify project
    let p_stmt = db
        .prepare("SELECT * FROM projects WHERE org_id = ? AND id = ?")
        .await?;
    let mut p_rows = p_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
        ])
        .await?;
    let project = match p_rows.next().await? {
        Some(r) => row_to_json(&r)?,
        None => return Err(AppError::ResourceNotFound),
    };

    let client_id = contract
        .get("client_id")
        .and_then(|v| v.as_i64())
        .or_else(|| project.get("client_id").and_then(|v| v.as_i64()));

    let client = if let Some(cid) = client_id {
        let cl_stmt = db
            .prepare("SELECT * FROM clients WHERE id = ? AND org_id = ?")
            .await?;
        let mut cl_rows = cl_stmt
            .query([LibsqlValue::Integer(cid), LibsqlValue::Integer(org_id)])
            .await?;
        if let Some(r) = cl_rows.next().await? {
            Some(row_to_json(&r)?)
        } else {
            None
        }
    } else {
        None
    };

    let prev_stmt = db
        .prepare("SELECT * FROM payment_applications WHERE org_id = ? AND contract_id = ? ORDER BY application_number DESC LIMIT 1")
        .await?;
    let mut prev_rows = prev_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
        ])
        .await?;
    let prev_app = if let Some(r) = prev_rows.next().await? {
        Some(row_to_json(&r)?)
    } else {
        None
    };
    while prev_rows.next().await?.is_some() {}

    let (prev_lines, prev_lines_by_item_num) = if let Some(pa) = prev_app {
        let meta_obj = match pa.get("meta_json") {
            Some(Value::Object(m)) => Value::Object(m.clone()),
            Some(Value::String(s)) => {
                serde_json::from_str::<Value>(s).unwrap_or_else(|_| json!({}))
            }
            _ => json!({}),
        };
        let mut lines_map = std::collections::HashMap::new();
        let mut item_num_map = std::collections::HashMap::new();
        if let Some(arr) = meta_obj.get("lines").and_then(|v| v.as_array()) {
            for l in arr {
                if let Some(ci_id) = l.get("contract_item_id").and_then(|v| v.as_i64()) {
                    lines_map.insert(ci_id, l.clone());
                }
                if let Some(inum) = l.get("item_number").and_then(|v| v.as_str()) {
                    item_num_map.insert(inum.to_string(), l.clone());
                }
            }
        }
        (lines_map, item_num_map)
    } else {
        (
            std::collections::HashMap::new(),
            std::collections::HashMap::new(),
        )
    };

    let mut rows = db
        .query(
            r#"SELECT MAX(number) FROM (
                   SELECT application_number AS number FROM payment_applications
                   WHERE org_id = ? AND contract_id = ?
                   UNION ALL
                   SELECT CASE WHEN json_valid(payload_json)
                               THEN json_extract(payload_json, '$.application_number') END
                   FROM events WHERE org_id = ? AND entity_type = 'payment_applications'
                     AND event_type IN ('payment_application.created', 'payment_application.updated')
                     AND CASE WHEN json_valid(payload_json)
                              THEN json_extract(payload_json, '$.contract_id') END = ?
               ) WHERE typeof(number) = 'integer' AND number > 0"#,
            [org_id, contract_id, org_id, contract_id],
        )
        .await?;
    let max_num = match rows.next().await? {
        Some(row) => row.get::<Option<i64>>(0)?.unwrap_or(0).max(0),
        None => 0,
    };
    while rows.next().await?.is_some() {}
    let next_app_num = max_num.checked_add(1).ok_or_else(|| {
        AppError::Conflict("Payment application sequence is exhausted".to_string())
    })?;

    let year = Utc::now().year();
    let prefix = format!("PA/{year}/");
    let start = prefix.len() as i64 + 1;
    let mut rows = db
        .query(
            r#"SELECT MAX(CAST(SUBSTR(reference, ?) AS INTEGER)) FROM (
                   SELECT reference FROM payment_applications WHERE org_id = ?
                   UNION ALL
                   SELECT CASE WHEN json_valid(payload_json)
                               THEN json_extract(payload_json, '$.reference') END
                   FROM events WHERE org_id = ? AND entity_type = 'payment_applications'
                     AND event_type IN ('payment_application.created', 'payment_application.updated')
               ) WHERE SUBSTR(reference, 1, ?) = ? AND SUBSTR(reference, ?) <> ''
                 AND SUBSTR(reference, ?) NOT GLOB '*[^0-9]*'"#,
            [
                LibsqlValue::Integer(start),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(start - 1),
                LibsqlValue::Text(prefix.clone()),
                LibsqlValue::Integer(start),
                LibsqlValue::Integer(start),
            ],
        )
        .await?;
    let max_ref = match rows.next().await? {
        Some(row) => row.get::<Option<i64>>(0)?.unwrap_or(0).max(0),
        None => 0,
    };
    while rows.next().await?.is_some() {}
    let next_ref = max_ref.checked_add(1).ok_or_else(|| {
        AppError::Conflict("Payment application reference sequence is exhausted".to_string())
    })?;
    let suggested_ref = format!("{prefix}{next_ref:03}");

    let items_stmt = db
        .prepare("SELECT * FROM contract_items WHERE org_id = ? AND contract_id = ? ORDER BY sort_order, item_number, id")
        .await?;
    let mut items_rows = items_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
        ])
        .await?;

    let mut lines = Vec::new();
    let mut idx = 0;
    while let Some(row) = items_rows.next().await? {
        idx += 1;
        let item = row_to_json(&row)?;
        let ci_id = item.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let item_num = item
            .get("item_number")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| idx.to_string());

        let prev = prev_lines
            .get(&ci_id)
            .or_else(|| prev_lines_by_item_num.get(&item_num));
        let prev_prog = prev
            .and_then(|p| p.get("overall_progress_percent"))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let prev_amt = prev
            .and_then(|p| p.get("cumulative_amount_minor"))
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let tot_amt = item
            .get("total_amount_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);

        lines.push(json!({
            "contract_item_id": ci_id,
            "item_number": item_num,
            "description": item.get("description").and_then(|v| v.as_str()).unwrap_or(""),
            "quantity": item.get("quantity").and_then(|v| v.as_f64()).unwrap_or(1.0),
            "unit_of_measure": item.get("unit_of_measure").and_then(|v| v.as_str()).unwrap_or("No"),
            "unit_price_minor": item.get("unit_rate_minor").and_then(|v| v.as_i64()).unwrap_or(0),
            "total_amount_minor": tot_amt,
            "previous_progress_percent": prev_prog,
            "current_progress_percent": 0.0,
            "overall_progress_percent": prev_prog,
            "previous_amount_minor": prev_amt,
            "current_amount_minor": 0,
            "cumulative_amount_minor": prev_amt,
        }));
    }

    let client_name = client
        .as_ref()
        .and_then(|c| c.get("name").and_then(|v| v.as_str()))
        .or_else(|| contract.get("client_name").and_then(|v| v.as_str()))
        .unwrap_or("");
    let client_addr = client
        .as_ref()
        .and_then(|c| c.get("address").and_then(|v| v.as_str()))
        .unwrap_or("");
    let currency = contract
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("AED");
    let retention_pct = contract
        .get("retention_percent")
        .and_then(|v| v.as_f64())
        .unwrap_or(10.0);

    let default_terms = "• 90% Payment is due within 30 days from payment Application.\n• 10% Retention upon final inspection & handover.";

    Ok(json!({
        "contract_id": contract_id,
        "project_id": project_id,
        "project_name": project.get("name").and_then(|v| v.as_str()).unwrap_or(""),
        "client_name": client_name,
        "client_address": client_addr,
        "application_number": next_app_num,
        "reference": suggested_ref,
        "subject": contract.get("title").and_then(|v| v.as_str()).unwrap_or("ELECTRICAL SUBCONTRACT WORK"),
        "attention": client.as_ref().and_then(|c| c.get("contact_name").and_then(|v| v.as_str())).unwrap_or("THE MANAGER"),
        "retention_percent": retention_pct,
        "tax_percent": 5.0,
        "currency": currency,
        "lines": lines,
        "payment_terms": default_terms,
        "bank_details": "",
    }))
}

async fn validate_payment_application_sequence(
    db: &Connection,
    org_id: i64,
    app_id: Option<i64>,
    payload: &PaymentApplicationPayload,
    existing: Option<&Value>,
) -> Result<(), AppError> {
    let number_changed = existing.is_none_or(|value| {
        value.get("contract_id").and_then(Value::as_i64) != payload.contract_id
            || value.get("application_number").and_then(Value::as_i64)
                != Some(payload.application_number)
    });
    if number_changed && payload.application_number < 1 {
        return Err(AppError::UnprocessableEntity(
            "Application number must be at least 1".to_string(),
        ));
    }
    let exclude = app_id
        .map(LibsqlValue::Integer)
        .unwrap_or(LibsqlValue::Null);
    if number_changed && let Some(contract_id) = payload.contract_id {
        let mut rows = db
            .query(
                r#"SELECT 1 FROM payment_applications
                   WHERE org_id = ? AND contract_id = ? AND application_number = ? AND id IS NOT ?
                   UNION ALL
                   SELECT 1 FROM events WHERE org_id = ? AND entity_type = 'payment_applications'
                     AND event_type IN ('payment_application.created', 'payment_application.updated')
                     AND entity_id IS NOT ?
                     AND CASE WHEN json_valid(payload_json)
                              THEN json_extract(payload_json, '$.contract_id') END = ?
                     AND CASE WHEN json_valid(payload_json)
                              THEN json_extract(payload_json, '$.application_number') END = ?
                   LIMIT 1"#,
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(contract_id),
                    LibsqlValue::Integer(payload.application_number),
                    exclude.clone(),
                    LibsqlValue::Integer(org_id),
                    exclude.clone(),
                    LibsqlValue::Integer(contract_id),
                    LibsqlValue::Integer(payload.application_number),
                ],
            )
            .await?;
        let exists = rows.next().await?.is_some();
        while rows.next().await?.is_some() {}
        if exists {
            return Err(AppError::Conflict(
                "Application number is already in use for this contract".to_string(),
            ));
        }
    }
    let reference = payload.reference.trim();
    let reference_changed = existing
        .and_then(|value| value.get("reference"))
        .and_then(Value::as_str)
        != Some(reference);
    if reference_changed && !reference.is_empty() {
        let mut rows = db
            .query(
                r#"SELECT 1 FROM payment_applications
                   WHERE org_id = ? AND reference = ? AND id IS NOT ?
                   UNION ALL
                   SELECT 1 FROM events WHERE org_id = ? AND entity_type = 'payment_applications'
                     AND event_type IN ('payment_application.created', 'payment_application.updated')
                     AND entity_id IS NOT ?
                     AND CASE WHEN json_valid(payload_json)
                              THEN json_extract(payload_json, '$.reference') END = ?
                   LIMIT 1"#,
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Text(reference.to_string()),
                    exclude.clone(),
                    LibsqlValue::Integer(org_id),
                    exclude,
                    LibsqlValue::Text(reference.to_string()),
                ],
            )
            .await?;
        let exists = rows.next().await?.is_some();
        while rows.next().await?.is_some() {}
        if exists {
            return Err(AppError::Conflict(
                "Payment application reference is already in use".to_string(),
            ));
        }
    }
    Ok(())
}

pub async fn save_payment_application(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    mut payload: PaymentApplicationPayload,
) -> Result<Value, AppError> {
    payload.reference = payload.reference.trim().to_string();
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let result = save_payment_application_in_transaction(&tx, org_id, user_id, payload).await?;
    tx.commit().await?;
    Ok(result)
}

async fn save_payment_application_in_transaction(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payload: PaymentApplicationPayload,
) -> Result<Value, AppError> {
    // Verify project belongs to org_id when specified
    let project_id = payload.project_id.filter(|&id| id > 0).unwrap_or(0);
    if project_id > 0 {
        let p_stmt = db
            .prepare("SELECT 1 FROM projects WHERE org_id = ? AND id = ?")
            .await?;
        let mut p_rows = p_stmt
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(project_id),
            ])
            .await?;
        if p_rows.next().await?.is_none() {
            return Err(AppError::ResourceNotFound);
        }
    }

    if let Some(cid) = payload.contract_id {
        let c_stmt = db
            .prepare("SELECT 1 FROM contracts WHERE org_id = ? AND id = ?")
            .await?;
        let mut c_rows = c_stmt
            .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(cid)])
            .await?;
        if c_rows.next().await?.is_none() {
            return Err(AppError::ResourceNotFound);
        }
    }
    validate_payment_application_sequence(db, org_id, None, &payload, None).await?;

    let contract_total_m: i64 = payload.lines.iter().map(|l| l.total_amount_minor).sum();
    let previous_work_m: i64 = payload.lines.iter().map(|l| l.previous_amount_minor).sum();
    let current_work_m: i64 = payload.lines.iter().map(|l| l.current_amount_minor).sum();
    let cumulative_work_m = previous_work_m + current_work_m;

    let retention_m = (current_work_m as f64 * (payload.retention_percent / 100.0)).round() as i64;
    let overall_current_m = current_work_m - retention_m;
    let tax_m = (overall_current_m as f64 * (payload.tax_percent / 100.0)).round() as i64;
    let total_m = overall_current_m + tax_m;

    if payload.status.trim().to_lowercase() != "draft" && (current_work_m <= 0 || total_m <= 0) {
        return Err(AppError::UnprocessableEntity(
            "Payment applications with zero or negative claim value cannot be submitted; save as draft or add positive work progress first".to_string(),
        ));
    }

    let mut meta = match payload.meta_json {
        Value::Object(m) => m,
        _ => serde_json::Map::new(),
    };
    meta.insert(
        "lines".to_string(),
        serde_json::to_value(&payload.lines).unwrap_or_else(|_| json!([])),
    );
    meta.insert(
        "payment_terms".to_string(),
        Value::String(payload.payment_terms),
    );
    let effective_bank =
        resolve_payment_app_bank_details(db, org_id, &payload.status, &payload.bank_details)
            .await?;
    meta.insert("bank_details".to_string(), Value::String(effective_bank));
    let meta_str = serde_json::to_string(&meta).unwrap_or_else(|_| "{}".to_string());

    let ins_sql = r#"
        INSERT INTO payment_applications (
            org_id, project_id, contract_id, application_number, reference,
            issue_date, subject, attention, client_name, client_address,
            project_name, retention_percent, tax_percent,
            contract_total_minor, previous_work_minor, current_work_minor,
            cumulative_work_minor, retention_amount_minor, overall_current_minor,
            tax_amount_minor, total_amount_minor, currency, status, meta_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    "#;
    db.execute(
        ins_sql,
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(project_id),
            payload
                .contract_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(payload.application_number),
            LibsqlValue::Text(payload.reference.clone()),
            LibsqlValue::Text(payload.issue_date.clone()),
            LibsqlValue::Text(payload.subject.clone()),
            LibsqlValue::Text(payload.attention.clone()),
            LibsqlValue::Text(payload.client_name.clone()),
            LibsqlValue::Text(payload.client_address.clone()),
            LibsqlValue::Text(payload.project_name.clone()),
            LibsqlValue::Real(payload.retention_percent),
            LibsqlValue::Real(payload.tax_percent),
            LibsqlValue::Integer(contract_total_m),
            LibsqlValue::Integer(previous_work_m),
            LibsqlValue::Integer(current_work_m),
            LibsqlValue::Integer(cumulative_work_m),
            LibsqlValue::Integer(retention_m),
            LibsqlValue::Integer(overall_current_m),
            LibsqlValue::Integer(tax_m),
            LibsqlValue::Integer(total_m),
            LibsqlValue::Text(payload.currency.clone()),
            LibsqlValue::Text(payload.status.clone()),
            LibsqlValue::Text(meta_str),
        ],
    )
    .await?;

    let app_id = db.last_insert_rowid();

    let upd_sql = r#"
        UPDATE contract_items SET
            progress_percent = ?,
            billed_amount_minor = billed_amount_minor + ?,
            status = CASE WHEN billed_amount_minor + ? >= total_amount_minor THEN 'BILLED' ELSE 'IN_PROGRESS' END
        WHERE org_id = ? AND id = ?
    "#;
    for line in &payload.lines {
        if let Some(ci_id) = line.contract_item_id {
            db.execute(
                upd_sql,
                [
                    LibsqlValue::Real(line.overall_progress_percent),
                    LibsqlValue::Integer(line.current_amount_minor),
                    LibsqlValue::Integer(line.current_amount_minor),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(ci_id),
                ],
            )
            .await?;
        }
    }
    emit_event(
        db,
        org_id,
        "payment_application.created",
        "payment_applications",
        app_id,
        Some(&json!({
            "project_id": project_id,
            "contract_id": payload.contract_id,
            "application_number": payload.application_number,
            "reference": payload.reference,
            "total_minor": total_m,
        })),
        Some(user_id),
    )
    .await?;

    get_payment_application(db, org_id, app_id)
        .await?
        .ok_or(AppError::ResourceNotFound)
}

pub async fn update_payment_application(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    app_id: i64,
    mut payload: PaymentApplicationPayload,
) -> Result<Value, AppError> {
    payload.reference = payload.reference.trim().to_string();
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let result =
        update_payment_application_in_transaction(&tx, org_id, user_id, app_id, payload).await?;
    tx.commit().await?;
    Ok(result)
}

async fn update_payment_application_in_transaction(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    app_id: i64,
    payload: PaymentApplicationPayload,
) -> Result<Value, AppError> {
    let existing = match get_payment_application(db, org_id, app_id).await? {
        Some(val) => val,
        None => return Err(AppError::ResourceNotFound),
    };

    let curr_status = existing
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_lowercase();
    if curr_status != "draft" && curr_status != "submitted" {
        return Err(AppError::UnprocessableEntity(
            "Only draft or submitted payment applications can be edited".to_string(),
        ));
    }

    // Verify project belongs to org_id when specified
    let project_id = payload.project_id.filter(|&id| id > 0).unwrap_or(0);
    if project_id > 0 {
        let p_stmt = db
            .prepare("SELECT 1 FROM projects WHERE org_id = ? AND id = ?")
            .await?;
        let mut p_rows = p_stmt
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(project_id),
            ])
            .await?;
        if p_rows.next().await?.is_none() {
            return Err(AppError::ResourceNotFound);
        }
    }

    if let Some(cid) = payload.contract_id {
        let c_stmt = db
            .prepare("SELECT 1 FROM contracts WHERE org_id = ? AND id = ?")
            .await?;
        let mut c_rows = c_stmt
            .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(cid)])
            .await?;
        if c_rows.next().await?.is_none() {
            return Err(AppError::ResourceNotFound);
        }
    }
    validate_payment_application_sequence(db, org_id, Some(app_id), &payload, Some(&existing))
        .await?;

    let contract_total_m: i64 = payload.lines.iter().map(|l| l.total_amount_minor).sum();
    let previous_work_m: i64 = payload.lines.iter().map(|l| l.previous_amount_minor).sum();
    let current_work_m: i64 = payload.lines.iter().map(|l| l.current_amount_minor).sum();
    let cumulative_work_m = previous_work_m + current_work_m;

    let retention_m = (current_work_m as f64 * (payload.retention_percent / 100.0)).round() as i64;
    let overall_current_m = current_work_m - retention_m;
    let tax_m = (overall_current_m as f64 * (payload.tax_percent / 100.0)).round() as i64;
    let total_m = overall_current_m + tax_m;

    if payload.status.trim().to_lowercase() != "draft" && (current_work_m <= 0 || total_m <= 0) {
        return Err(AppError::UnprocessableEntity(
            "Payment applications with zero or negative claim value cannot be submitted; save as draft or add positive work progress first".to_string(),
        ));
    }

    let old_meta = existing
        .get("meta_json")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let mut meta = match old_meta {
        Value::Object(m) => m,
        _ => serde_json::Map::new(),
    };
    if let Value::Object(new_m) = payload.meta_json {
        for (k, v) in new_m {
            meta.insert(k, v);
        }
    }
    meta.insert(
        "lines".to_string(),
        serde_json::to_value(&payload.lines).unwrap_or_else(|_| json!([])),
    );
    meta.insert(
        "payment_terms".to_string(),
        Value::String(payload.payment_terms),
    );
    let effective_bank =
        resolve_payment_app_bank_details(db, org_id, &payload.status, &payload.bank_details)
            .await?;
    meta.insert("bank_details".to_string(), Value::String(effective_bank));
    let meta_str = serde_json::to_string(&meta).unwrap_or_else(|_| "{}".to_string());

    let upd_sql = r#"
        UPDATE payment_applications SET
            project_id = ?, contract_id = ?, application_number = ?, reference = ?,
            issue_date = ?, subject = ?, attention = ?, client_name = ?, client_address = ?,
            project_name = ?, retention_percent = ?, tax_percent = ?,
            contract_total_minor = ?, previous_work_minor = ?, current_work_minor = ?,
            cumulative_work_minor = ?, retention_amount_minor = ?, overall_current_minor = ?,
            tax_amount_minor = ?, total_amount_minor = ?, currency = ?, status = ?, meta_json = ?,
            updated_at = datetime('now')
        WHERE id = ? AND org_id = ?
    "#;
    db.execute(
        upd_sql,
        [
            LibsqlValue::Integer(project_id),
            payload
                .contract_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(payload.application_number),
            LibsqlValue::Text(payload.reference.clone()),
            LibsqlValue::Text(payload.issue_date.clone()),
            LibsqlValue::Text(payload.subject.clone()),
            LibsqlValue::Text(payload.attention.clone()),
            LibsqlValue::Text(payload.client_name.clone()),
            LibsqlValue::Text(payload.client_address.clone()),
            LibsqlValue::Text(payload.project_name.clone()),
            LibsqlValue::Real(payload.retention_percent),
            LibsqlValue::Real(payload.tax_percent),
            LibsqlValue::Integer(contract_total_m),
            LibsqlValue::Integer(previous_work_m),
            LibsqlValue::Integer(current_work_m),
            LibsqlValue::Integer(cumulative_work_m),
            LibsqlValue::Integer(retention_m),
            LibsqlValue::Integer(overall_current_m),
            LibsqlValue::Integer(tax_m),
            LibsqlValue::Integer(total_m),
            LibsqlValue::Text(payload.currency.clone()),
            LibsqlValue::Text(payload.status.clone()),
            LibsqlValue::Text(meta_str),
            LibsqlValue::Integer(app_id),
            LibsqlValue::Integer(org_id),
        ],
    )
    .await?;

    // Reconcile contract items billed amounts
    let mut old_billed_by_item = std::collections::HashMap::new();
    if let Some(old_lines) = existing.get("lines").and_then(|v| v.as_array()) {
        for l in old_lines {
            if let Some(item_id) = l.get("contract_item_id").and_then(|v| v.as_i64()) {
                let amt = l
                    .get("current_amount_minor")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                *old_billed_by_item.entry(item_id).or_insert(0i64) += amt;
            }
        }
    }

    let mut new_billed_by_item = std::collections::HashMap::new();
    for l in &payload.lines {
        if let Some(item_id) = l.contract_item_id {
            let entry = new_billed_by_item
                .entry(item_id)
                .or_insert((0i64, l.overall_progress_percent));
            entry.0 += l.current_amount_minor;
            entry.1 = l.overall_progress_percent;
        }
    }

    let mut all_item_ids: std::collections::HashSet<i64> =
        old_billed_by_item.keys().copied().collect();
    for k in new_billed_by_item.keys() {
        all_item_ids.insert(*k);
    }

    let upd_sql = r#"
        UPDATE contract_items SET
            progress_percent = ?,
            billed_amount_minor = billed_amount_minor + ?,
            status = CASE WHEN billed_amount_minor + ? >= total_amount_minor THEN 'BILLED' ELSE 'IN_PROGRESS' END
        WHERE org_id = ? AND id = ?
    "#;
    for item_id in all_item_ids {
        let old_val = *old_billed_by_item.get(&item_id).unwrap_or(&0);
        let (new_val, progress) = *new_billed_by_item.get(&item_id).unwrap_or(&(0, 0.0));
        let delta = new_val - old_val;
        if delta != 0 || new_billed_by_item.contains_key(&item_id) {
            db.execute(
                upd_sql,
                [
                    LibsqlValue::Real(progress),
                    LibsqlValue::Integer(delta),
                    LibsqlValue::Integer(delta),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(item_id),
                ],
            )
            .await?;
        }
    }
    emit_event(
        db,
        org_id,
        "payment_application.updated",
        "payment_applications",
        app_id,
        Some(&json!({
            "project_id": project_id,
            "contract_id": payload.contract_id,
            "application_number": payload.application_number,
            "reference": payload.reference,
            "total_minor": total_m,
        })),
        Some(user_id),
    )
    .await?;

    get_payment_application(db, org_id, app_id)
        .await?
        .ok_or(AppError::ResourceNotFound)
}

pub async fn update_payment_application_status(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    app_id: i64,
    status: &str,
) -> Result<Value, AppError> {
    let existing = match get_payment_application(db, org_id, app_id).await? {
        Some(val) => val,
        None => return Err(AppError::ResourceNotFound),
    };

    let curr_status = existing
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_lowercase();
    let target_status = status.trim().to_lowercase();

    if target_status != "draft"
        && target_status != "submitted"
        && target_status != "certified"
        && target_status != "void"
    {
        return Err(AppError::UnprocessableEntity(format!(
            "Invalid status: {}. Allowed statuses are: draft, submitted, certified, void",
            status
        )));
    }

    if target_status == "draft" && curr_status != "submitted" {
        return Err(AppError::UnprocessableEntity(
            "Only submitted payment applications can be reverted to draft".to_string(),
        ));
    }

    if curr_status == "invoiced" {
        return Err(AppError::Conflict(
            "Cannot change status of an invoiced payment application".to_string(),
        ));
    }

    if curr_status == "void" {
        return Err(AppError::BadRequest(
            "Cannot change status of a voided payment application".to_string(),
        ));
    }

    if (target_status == "submitted" || target_status == "certified")
        && (existing
            .get("current_work_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0)
            <= 0
            || existing
                .get("total_amount_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0)
                <= 0)
    {
        return Err(AppError::UnprocessableEntity(
            "Zero-value or negative payment applications cannot be submitted or certified; use retention release for retention-only claims".to_string(),
        ));
    }

    if curr_status == target_status {
        return Ok(existing);
    }

    let existing_bank = existing
        .get("bank_details")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let snapshot_bank = if (target_status == "submitted" || target_status == "certified")
        && existing_bank.is_empty()
    {
        fetch_org_bank_details(db, org_id).await?
    } else {
        String::new()
    };

    if !snapshot_bank.trim().is_empty() {
        db.execute(
            "UPDATE payment_applications SET status = ?, meta_json = json_set(COALESCE(NULLIF(meta_json, ''), '{}'), '$.bank_details', ?), updated_at = (datetime('now')) WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Text(target_status.clone()),
                LibsqlValue::Text(snapshot_bank),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(app_id),
            ],
        )
        .await?;
    } else {
        db.execute(
            "UPDATE payment_applications SET status = ?, updated_at = (datetime('now')) WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Text(target_status.clone()),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(app_id),
            ],
        )
        .await?;
    }

    emit_event(
        db,
        org_id,
        "payment_application.updated",
        "payment_applications",
        app_id,
        Some(&json!({
            "previous_status": curr_status,
            "new_status": target_status
        })),
        Some(user_id),
    )
    .await?;

    get_payment_application(db, org_id, app_id)
        .await?
        .ok_or(AppError::ResourceNotFound)
}

pub async fn convert_payment_application_to_invoice(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    app_id: i64,
    mut payload: DocumentPayload,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;

    let pay_app = match get_payment_application(&tx, org_id, app_id).await? {
        Some(val) => val,
        None => return Err(AppError::ResourceNotFound),
    };

    let curr_status = pay_app.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if curr_status == "invoiced" {
        return Err(AppError::Conflict(
            "Payment application has already been invoiced".to_string(),
        ));
    }
    if curr_status != "submitted" && curr_status != "certified" {
        return Err(AppError::UnprocessableEntity(
            "Only submitted or certified payment applications can be converted to an invoice"
                .to_string(),
        ));
    }
    if pay_app
        .get("current_work_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0)
        <= 0
        || pay_app
            .get("total_amount_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0)
            <= 0
    {
        return Err(AppError::UnprocessableEntity(
            "Zero-value payment applications cannot be converted to an invoice; use retention release for retention-only claims".to_string(),
        ));
    }
    if payload.kind != "invoice" {
        return Err(AppError::UnprocessableEntity(
            "Payload must specify kind='invoice'".to_string(),
        ));
    }

    if payload.contract_id.is_none() {
        payload.contract_id = pay_app.get("contract_id").and_then(|v| v.as_i64());
    }
    if payload.project_id.is_none() {
        payload.project_id = pay_app
            .get("project_id")
            .and_then(|v| v.as_i64())
            .filter(|&id| id > 0);
    }

    let mut meta = match payload.meta_json {
        Value::Object(m) => m,
        _ => serde_json::Map::new(),
    };
    meta.insert("payment_application_id".to_string(), json!(app_id));
    meta.insert(
        "payment_application_ref".to_string(),
        pay_app.get("reference").cloned().unwrap_or(Value::Null),
    );
    payload.meta_json = Value::Object(meta);

    if payload.recipient.is_none() || payload.recipient.as_deref() == Some("") {
        payload.recipient = pay_app
            .get("client_name")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
    }
    if payload.project.is_empty() {
        let p = pay_app
            .get("project_name")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if !p.is_empty() {
            payload.project = p.to_string();
        }
    }

    if payload.bank_details.trim().is_empty() {
        let app_bank = pay_app
            .get("bank_details")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if !app_bank.is_empty() {
            payload.bank_details = app_bank.to_string();
        } else {
            payload.bank_details = fetch_org_bank_details(&tx, org_id).await?;
        }
    }

    let saved_invoice =
        save_document_with_opts(&tx, org_id, payload.clone(), None, user_id, true).await?;
    let invoice_id = saved_invoice
        .get("id")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| AppError::Internal("Invoice missing id".to_string()))?;

    let inv_ref = saved_invoice
        .get("reference")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or_else(|| payload.reference.clone())
        .unwrap_or_default();

    let updated_rows = tx
        .execute(
            "UPDATE payment_applications SET status='invoiced', meta_json = json_set(meta_json, '$.invoice_id', ?, '$.invoice_reference', ?), updated_at=datetime('now') WHERE id=? AND org_id=? AND status IN ('submitted', 'certified')",
            [
                LibsqlValue::Integer(invoice_id),
                LibsqlValue::Text(inv_ref.clone()),
                LibsqlValue::Integer(app_id),
                LibsqlValue::Integer(org_id),
            ],
        )
        .await?;
    if updated_rows != 1 {
        return Err(AppError::Conflict(
            "Payment application has already been invoiced or modified".to_string(),
        ));
    }

    let invoice_total = saved_invoice.get("total").cloned().unwrap_or(json!(0.0));
    emit_event(
        &tx,
        org_id,
        "payment_application.invoiced",
        "payment_applications",
        app_id,
        Some(&json!({
            "invoice_reference": inv_ref,
            "invoice_total": invoice_total
        })),
        Some(user_id),
    )
    .await?;

    tx.commit().await?;

    let updated_app = get_payment_application(db, org_id, app_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;

    Ok(json!({
        "invoice": saved_invoice,
        "payment_application": updated_app
    }))
}
