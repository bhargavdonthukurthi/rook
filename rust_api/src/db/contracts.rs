use std::collections::HashMap;

use chrono::Utc;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::db::documents::{
    DocumentPayload, currency_exponent, find_by_id_with_client, from_minor, line_total_minor,
    save_document_with_opts,
};
use crate::db::timesheets::shape_timesheet;
use crate::db::{emit_event, row_to_json, verify_child};
use crate::error::AppError;

pub fn canonical_billing_category(billing_model: &str) -> &'static str {
    match billing_model.trim().to_ascii_uppercase().as_str() {
        "HOURLY" | "TIME_AND_MATERIALS" | "T&M" => "HOURLY",
        "DAILY" => "DAILY",
        "MONTHLY" => "MONTHLY",
        _ => "LUMP_SUM",
    }
}

pub fn normalize_lump_sum_source(raw: Option<&str>) -> Result<String, AppError> {
    let val = raw.unwrap_or("MILESTONES").trim().to_ascii_uppercase();
    match val.as_str() {
        "MILESTONES" | "MILESTONE" => Ok("MILESTONES".to_string()),
        "SOV" | "PROGRESS_SOV" => Ok("SOV".to_string()),
        _ => Err(AppError::UnprocessableEntity(
            "Lump-sum billing source must be MILESTONES or SOV".to_string(),
        )),
    }
}

fn default_contract_type() -> String {
    "CLIENT".to_string()
}

fn default_billing_model() -> String {
    "FIXED_PRICE".to_string()
}

fn default_currency() -> String {
    "₹".to_string()
}

fn default_contract_status() -> String {
    "ACTIVE".to_string()
}

fn default_billing_frequency() -> String {
    "MONTHLY".to_string()
}

fn default_unit_of_measure() -> String {
    "UNITS".to_string()
}

fn default_item_type() -> String {
    "FIXED".to_string()
}

fn default_item_status() -> String {
    "PENDING".to_string()
}

fn default_quantity() -> f64 {
    1.0
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ContractPayload {
    pub project_id: i64,
    #[serde(default)]
    pub client_id: Option<i64>,
    pub contract_number: String,
    pub title: String,
    #[serde(default = "default_contract_type")]
    pub contract_type: String,
    #[serde(default = "default_billing_model")]
    pub billing_model: String,
    #[serde(default)]
    pub original_value_minor: i64,
    #[serde(default = "default_currency")]
    pub currency: String,
    #[serde(default)]
    pub retention_percent: f64,
    #[serde(default = "default_contract_status")]
    pub status: String,
    pub start_date: String,
    #[serde(default)]
    pub end_date: Option<String>,
    #[serde(default)]
    pub payment_terms: String,
    #[serde(default = "default_billing_frequency")]
    pub billing_frequency: String,
    #[serde(default)]
    pub lump_sum_billing_source: Option<String>,
    #[serde(default)]
    pub tax_percent: Option<f64>,
    #[serde(default)]
    pub estimated_value_minor: Option<i64>,
    #[serde(default)]
    pub lpo_cap_minor: Option<i64>,
    #[serde(default = "default_true")]
    pub bill_unworked_public_holidays: bool,
    #[serde(default = "default_true")]
    pub bill_worked_holiday_premium: bool,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub meta_json: Value,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TradeRatePayload {
    pub trade: String,
    #[serde(default = "default_hourly_unit")]
    pub billing_unit: String,
    #[serde(default)]
    pub normal_rate_minor: i64,
    #[serde(default)]
    pub overtime_rate_minor: i64,
    #[serde(default)]
    pub holiday_rate_minor: i64,
    #[serde(default)]
    pub holiday_ot_rate_minor: i64,
    #[serde(default)]
    pub extra_day_rate_minor: i64,
    #[serde(default)]
    pub minimum_hours_milli: i64,
    #[serde(default)]
    pub standard_hours_per_day_milli: Option<i64>,
    #[serde(default)]
    pub part_day_rule: Option<String>,
    #[serde(default)]
    pub half_day_threshold_milli: Option<i64>,
    #[serde(default)]
    pub currency: Option<String>,
}

fn default_hourly_unit() -> String {
    "HOURLY".to_string()
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ContractItemPayload {
    #[serde(default)]
    pub item_number: String,
    pub description: String,
    #[serde(default = "default_item_type")]
    pub item_type: String,
    #[serde(default = "default_unit_of_measure")]
    pub unit_of_measure: String,
    #[serde(default = "default_quantity")]
    pub quantity: f64,
    #[serde(default)]
    pub unit_rate_minor: i64,
    #[serde(default)]
    pub total_amount_minor: Option<i64>,
    #[serde(default)]
    pub progress_percent: f64,
    #[serde(default = "default_true")]
    pub retention_applicable: bool,
    #[serde(default = "default_item_status")]
    pub status: String,
    #[serde(default)]
    pub sort_order: i64,
}

pub fn shape_contract(row: &Value, approved_change_orders_minor: i64) -> Value {
    let currency = row
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("₹")
        .to_string();
    let exp = currency_exponent(Some(&currency));
    let orig_minor = row
        .get("original_value_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let revised_minor = orig_minor + approved_change_orders_minor;

    let meta = match row.get("meta_json") {
        Some(Value::Object(m)) => Value::Object(m.clone()),
        Some(Value::String(s)) => serde_json::from_str::<Value>(s).unwrap_or_else(|_| json!({})),
        _ => json!({}),
    };

    let tax_percent_milli = row
        .get("tax_percent_milli")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let ret_pct = row
        .get("retention_percent")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let ret_pct_milli = row
        .get("retention_percent_milli")
        .and_then(|v| v.as_i64())
        .filter(|&v| v > 0 || ret_pct == 0.0)
        .unwrap_or_else(|| (ret_pct * 1000.0).round() as i64);
    let billing_model = row
        .get("billing_model")
        .and_then(|v| v.as_str())
        .unwrap_or("FIXED_PRICE");
    let lump_sum_source = row
        .get("lump_sum_billing_source")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("MILESTONES");
    let est_minor = row.get("estimated_value_minor").and_then(|v| v.as_i64());
    let lpo_cap = row.get("lpo_cap_minor").and_then(|v| v.as_i64());

    let mut obj = serde_json::Map::new();
    obj.insert(
        "id".into(),
        json!(row.get("id").and_then(|v| v.as_i64()).unwrap_or(0)),
    );
    obj.insert(
        "org_id".into(),
        json!(row.get("org_id").and_then(|v| v.as_i64()).unwrap_or(0)),
    );
    obj.insert(
        "archived_at".into(),
        row.get("archived_at").cloned().unwrap_or(Value::Null),
    );
    obj.insert(
        "project_id".into(),
        json!(row.get("project_id").and_then(|v| v.as_i64()).unwrap_or(0)),
    );
    obj.insert(
        "client_id".into(),
        row.get("client_id").cloned().unwrap_or(Value::Null),
    );
    obj.insert(
        "source_quote_id".into(),
        json!(row.get("source_quote_id").and_then(|v| v.as_i64())),
    );
    obj.insert(
        "contract_number".into(),
        json!(
            row.get("contract_number")
                .and_then(|v| v.as_str())
                .unwrap_or("")
        ),
    );
    obj.insert(
        "title".into(),
        json!(row.get("title").and_then(|v| v.as_str()).unwrap_or("")),
    );
    obj.insert(
        "contract_type".into(),
        json!(
            row.get("contract_type")
                .and_then(|v| v.as_str())
                .unwrap_or("CLIENT")
        ),
    );
    obj.insert("billing_model".into(), json!(billing_model));
    obj.insert(
        "billing_category".into(),
        json!(canonical_billing_category(billing_model)),
    );
    obj.insert("lump_sum_billing_source".into(), json!(lump_sum_source));
    obj.insert("original_value_minor".into(), json!(orig_minor));
    obj.insert("original_value".into(), json!(from_minor(orig_minor, exp)));
    obj.insert("revised_value_minor".into(), json!(revised_minor));
    obj.insert(
        "revised_value".into(),
        json!(from_minor(revised_minor, exp)),
    );
    obj.insert(
        "approved_change_orders_minor".into(),
        json!(approved_change_orders_minor),
    );
    obj.insert(
        "approved_change_orders".into(),
        json!(from_minor(approved_change_orders_minor, exp)),
    );
    obj.insert("estimated_value_minor".into(), json!(est_minor));
    obj.insert(
        "estimated_value".into(),
        json!(est_minor.map(|m| from_minor(m, exp))),
    );
    obj.insert("lpo_cap_minor".into(), json!(lpo_cap));
    obj.insert("lpo_cap".into(), json!(lpo_cap.map(|m| from_minor(m, exp))));
    obj.insert("currency".into(), json!(currency));
    obj.insert("tax_percent_milli".into(), json!(tax_percent_milli));
    obj.insert(
        "tax_percent".into(),
        json!((tax_percent_milli as f64) / 1000.0),
    );
    obj.insert("retention_percent".into(), json!(ret_pct));
    obj.insert("retention_percent_milli".into(), json!(ret_pct_milli));
    obj.insert(
        "bill_unworked_public_holidays".into(),
        json!(
            row.get("bill_unworked_public_holidays")
                .and_then(|v| v.as_i64())
                .map(|v| v != 0)
                .unwrap_or(true)
        ),
    );
    obj.insert(
        "bill_worked_holiday_premium".into(),
        json!(
            row.get("bill_worked_holiday_premium")
                .and_then(|v| v.as_i64())
                .map(|v| v != 0)
                .unwrap_or(true)
        ),
    );
    obj.insert(
        "status".into(),
        json!(
            row.get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("ACTIVE")
        ),
    );
    obj.insert(
        "authorization_method".into(),
        json!(
            row.get("authorization_method")
                .and_then(|v| v.as_str())
                .unwrap_or("")
        ),
    );
    obj.insert(
        "authorization_ref".into(),
        json!(
            row.get("authorization_ref")
                .and_then(|v| v.as_str())
                .unwrap_or("")
        ),
    );
    obj.insert(
        "authorized_at".into(),
        json!(row.get("authorized_at").and_then(|v| v.as_str())),
    );
    obj.insert(
        "authorized_by_user_id".into(),
        json!(row.get("authorized_by_user_id").and_then(|v| v.as_i64())),
    );
    obj.insert(
        "signed_at".into(),
        json!(row.get("signed_at").and_then(|v| v.as_str())),
    );
    obj.insert(
        "signed_by_user_id".into(),
        json!(row.get("signed_by_user_id").and_then(|v| v.as_i64())),
    );
    obj.insert(
        "signed_attachment_id".into(),
        json!(row.get("signed_attachment_id").and_then(|v| v.as_i64())),
    );
    obj.insert(
        "start_date".into(),
        json!(row.get("start_date").and_then(|v| v.as_str()).unwrap_or("")),
    );
    obj.insert(
        "end_date".into(),
        json!(row.get("end_date").and_then(|v| v.as_str())),
    );
    obj.insert(
        "payment_terms".into(),
        json!(
            row.get("payment_terms")
                .and_then(|v| v.as_str())
                .unwrap_or("")
        ),
    );
    obj.insert(
        "billing_frequency".into(),
        json!(
            row.get("billing_frequency")
                .and_then(|v| v.as_str())
                .unwrap_or("MONTHLY")
        ),
    );
    obj.insert(
        "notes".into(),
        json!(row.get("notes").and_then(|v| v.as_str()).unwrap_or("")),
    );
    obj.insert("meta_json".into(), meta);
    obj.insert(
        "created_at".into(),
        json!(row.get("created_at").and_then(|v| v.as_str()).unwrap_or("")),
    );
    obj.insert(
        "updated_at".into(),
        json!(row.get("updated_at").and_then(|v| v.as_str()).unwrap_or("")),
    );
    obj.insert(
        "project_name".into(),
        json!(
            row.get("project_name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
        ),
    );
    obj.insert(
        "client_name".into(),
        json!(
            row.get("client_name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
        ),
    );
    Value::Object(obj)
}

pub fn shape_contract_item(row: &Value, currency: &str) -> Value {
    let exp = currency_exponent(Some(currency));
    let rate_m = row
        .get("unit_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let total_m = row
        .get("total_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let billed_m = row
        .get("billed_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let retention_app = match row.get("retention_applicable") {
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_i64().unwrap_or(1) != 0,
        _ => true,
    };

    json!({
        "id": row.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
        "org_id": row.get("org_id").and_then(|v| v.as_i64()).unwrap_or(0),
        "contract_id": row.get("contract_id").and_then(|v| v.as_i64()).unwrap_or(0),
        "item_number": row.get("item_number").and_then(|v| v.as_str()).unwrap_or(""),
        "description": row.get("description").and_then(|v| v.as_str()).unwrap_or(""),
        "item_type": row.get("item_type").and_then(|v| v.as_str()).unwrap_or("FIXED"),
        "unit_of_measure": row.get("unit_of_measure").and_then(|v| v.as_str()).unwrap_or("UNITS"),
        "quantity": row.get("quantity").and_then(|v| v.as_f64()).unwrap_or(1.0),
        "unit_rate_minor": rate_m,
        "unit_rate": from_minor(rate_m, exp),
        "total_amount_minor": total_m,
        "total_amount": from_minor(total_m, exp),
        "progress_percent": row.get("progress_percent").and_then(|v| v.as_f64()).unwrap_or(0.0),
        "billed_amount_minor": billed_m,
        "billed_amount": from_minor(billed_m, exp),
        "retention_applicable": retention_app,
        "status": row.get("status").and_then(|v| v.as_str()).unwrap_or("PENDING"),
        "sort_order": row.get("sort_order").and_then(|v| v.as_i64()).unwrap_or(0),
        "created_at": row.get("created_at").and_then(|v| v.as_str()).unwrap_or("")
    })
}

pub async fn list_contracts(
    db: &Connection,
    org_id: i64,
    project_id: Option<i64>,
    status: Option<&str>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = r#"
        SELECT c.*,
            (SELECT COALESCE(SUM(amount_minor), 0) FROM contract_change_orders WHERE contract_id = c.id AND status = 'APPROVED' AND archived_at IS NULL) as approved_co_minor,
            p.name as project_name,
            cl.name as client_name
        FROM contracts c
        JOIN projects p ON p.id = c.project_id
        LEFT JOIN clients cl ON cl.id = c.client_id
        WHERE c.org_id = ? AND c.archived_at IS NULL
    "#.to_string();

    let mut args = vec![LibsqlValue::Integer(org_id)];
    if let Some(pid) = project_id {
        sql.push_str(" AND c.project_id = ?");
        args.push(LibsqlValue::Integer(pid));
    }
    if let Some(s) = status {
        sql.push_str(" AND c.status = ?");
        args.push(LibsqlValue::Text(s.to_string()));
    }
    sql.push_str(" ORDER BY c.created_at DESC, c.id DESC");

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(args).await?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        let co_m = r
            .get("approved_co_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        out.push(shape_contract(&r, co_m));
    }
    Ok(out)
}

pub async fn get_contract(
    db: &Connection,
    org_id: i64,
    contract_id: i64,
) -> Result<Option<Value>, AppError> {
    let sql = r#"
        SELECT c.*,
            (SELECT COALESCE(SUM(amount_minor), 0) FROM contract_change_orders WHERE contract_id = c.id AND status = 'APPROVED' AND archived_at IS NULL) as approved_co_minor,
            p.name as project_name,
            cl.name as client_name
        FROM contracts c
        JOIN projects p ON p.id = c.project_id
        LEFT JOIN clients cl ON cl.id = c.client_id
        WHERE c.org_id = ? AND c.id = ?
    "#;
    let stmt = db.prepare(sql).await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
        ])
        .await?;
    if let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        let co_m = r
            .get("approved_co_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        Ok(Some(shape_contract(&r, co_m)))
    } else {
        Ok(None)
    }
}

pub async fn save_contract(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payload: ContractPayload,
    contract_id: Option<i64>,
) -> Result<Value, AppError> {
    if let Some(id) = contract_id {
        crate::db::contract_archives::require_active(db, org_id, "contracts", id).await?;
    }

    // Verify the project is available for new and edited contracts.
    let project = crate::db::projects::find_by_id(db, org_id, payload.project_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if project
        .get("archived_at")
        .is_some_and(|value| !value.is_null())
    {
        return Err(AppError::Conflict(
            "Restore the project before changing its contracts.".into(),
        ));
    }
    let p_stmt = db
        .prepare("SELECT client_id FROM projects WHERE org_id = ? AND id = ?")
        .await?;
    let mut p_rows = p_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(payload.project_id),
        ])
        .await?;
    let p_client_id = match p_rows.next().await? {
        Some(row) => {
            let pr = row_to_json(&row)?;
            pr.get("client_id").and_then(|v| v.as_i64())
        }
        None => return Err(AppError::ResourceNotFound),
    };

    let client_id = payload.client_id.or(p_client_id);
    if let Some(cid) = client_id {
        let c_stmt = db
            .prepare("SELECT 1 FROM clients WHERE org_id = ? AND id = ?")
            .await?;
        let mut c_rows = c_stmt
            .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(cid)])
            .await?;
        if c_rows.next().await?.is_none() {
            return Err(AppError::ResourceNotFound);
        }
    }

    let contract_num = payload.contract_number.trim().to_string();
    let mut dup_sql =
        "SELECT id FROM contracts WHERE org_id = ? AND contract_number = ? COLLATE NOCASE"
            .to_string();
    let mut dup_args = vec![
        LibsqlValue::Integer(org_id),
        LibsqlValue::Text(contract_num.clone()),
    ];
    if let Some(cid) = contract_id {
        dup_sql.push_str(" AND id != ?");
        dup_args.push(LibsqlValue::Integer(cid));
    }
    let dup_stmt = db.prepare(&dup_sql).await?;
    let mut dup_rows = dup_stmt.query(dup_args).await?;
    if dup_rows.next().await?.is_some() {
        return Err(AppError::BadRequest(format!(
            "Contract number '{}' already exists",
            contract_num
        )));
    }

    let meta_str = serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());
    let ret_pct_milli = (payload.retention_percent * 1000.0).round() as i64;
    let lump_sum_source_opt = match payload.lump_sum_billing_source.as_deref() {
        Some(raw) => Some(normalize_lump_sum_source(Some(raw))?),
        None => None,
    };

    let mut has_holiday_cols = false;
    let p_stmt = db.prepare("PRAGMA table_info(contracts)").await?;
    let mut p_rows = p_stmt.query(()).await?;
    while let Some(r) = p_rows.next().await? {
        if r.get::<String>(1).ok().as_deref() == Some("bill_unworked_public_holidays") {
            has_holiday_cols = true;
            break;
        }
    }
    while p_rows.next().await?.is_some() {}

    let final_id = match contract_id {
        None => {
            let tax_milli = payload
                .tax_percent
                .map(|t| (t * 1000.0).round() as i64)
                .unwrap_or(0);
            let lump_sum_source = lump_sum_source_opt.unwrap_or_else(|| "MILESTONES".to_string());
            let ins_sql = if has_holiday_cols {
                r#"
                INSERT INTO contracts (
                    org_id, project_id, client_id, contract_number, title,
                    contract_type, billing_model, original_value_minor, revised_value_minor,
                    currency, retention_percent, retention_percent_milli, tax_percent_milli,
                    estimated_value_minor, lpo_cap_minor, lump_sum_billing_source,
                    status, start_date, end_date, payment_terms, billing_frequency, notes, meta_json,
                    bill_unworked_public_holidays, bill_worked_holiday_premium
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                "#
            } else {
                r#"
                INSERT INTO contracts (
                    org_id, project_id, client_id, contract_number, title,
                    contract_type, billing_model, original_value_minor, revised_value_minor,
                    currency, retention_percent, retention_percent_milli, tax_percent_milli,
                    estimated_value_minor, lpo_cap_minor, lump_sum_billing_source,
                    status, start_date, end_date, payment_terms, billing_frequency, notes, meta_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                "#
            };
            let mut ins_args = vec![
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(payload.project_id),
                client_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(contract_num.clone()),
                LibsqlValue::Text(payload.title.clone()),
                LibsqlValue::Text(payload.contract_type.clone()),
                LibsqlValue::Text(payload.billing_model.clone()),
                LibsqlValue::Integer(payload.original_value_minor),
                LibsqlValue::Integer(payload.original_value_minor),
                LibsqlValue::Text(payload.currency.clone()),
                LibsqlValue::Real(payload.retention_percent),
                LibsqlValue::Integer(ret_pct_milli),
                LibsqlValue::Integer(tax_milli),
                payload
                    .estimated_value_minor
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                payload
                    .lpo_cap_minor
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(lump_sum_source),
                LibsqlValue::Text(payload.status.clone()),
                LibsqlValue::Text(payload.start_date.clone()),
                payload
                    .end_date
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(payload.payment_terms.clone()),
                LibsqlValue::Text(payload.billing_frequency.clone()),
                LibsqlValue::Text(payload.notes.clone()),
                LibsqlValue::Text(meta_str),
            ];
            if has_holiday_cols {
                ins_args.push(LibsqlValue::Integer(
                    if payload.bill_unworked_public_holidays {
                        1
                    } else {
                        0
                    },
                ));
                ins_args.push(LibsqlValue::Integer(
                    if payload.bill_worked_holiday_premium {
                        1
                    } else {
                        0
                    },
                ));
            }
            db.execute(ins_sql, ins_args).await?;

            let id = db.last_insert_rowid();

            emit_event(
                db,
                org_id,
                "contract.created",
                "contracts",
                id,
                Some(&json!({
                    "project_id": payload.project_id,
                    "contract_number": contract_num,
                    "billing_model": payload.billing_model
                })),
                Some(user_id),
            )
            .await?;

            id
        }
        Some(cid) => {
            let prev_contract = get_contract(db, org_id, cid)
                .await?
                .ok_or(AppError::ResourceNotFound)?;

            let prev_lump_source = prev_contract
                .get("lump_sum_billing_source")
                .and_then(|v| v.as_str())
                .unwrap_or("MILESTONES")
                .to_string();
            let next_lump_source = lump_sum_source_opt.unwrap_or_else(|| prev_lump_source.clone());

            if next_lump_source != prev_lump_source {
                let (has_billed_ms, has_billed_sov) =
                    contract_billed_source_types(db, org_id, cid, payload.project_id).await?;
                if (prev_lump_source == "MILESTONES" && has_billed_ms)
                    || (prev_lump_source == "SOV" && has_billed_sov)
                {
                    return Err(AppError::Conflict(
                        "Cannot switch lump-sum billing source after invoices have already been raised from the current source.".to_string(),
                    ));
                }
            }

            let next_tax_milli = payload
                .tax_percent
                .map(|t| (t * 1000.0).round() as i64)
                .unwrap_or_else(|| {
                    prev_contract
                        .get("tax_percent_milli")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0)
                });
            let next_est = payload.estimated_value_minor.or_else(|| {
                prev_contract
                    .get("estimated_value_minor")
                    .and_then(|v| v.as_i64())
            });
            let next_cap = payload
                .lpo_cap_minor
                .or_else(|| prev_contract.get("lpo_cap_minor").and_then(|v| v.as_i64()));

            let co_stmt = db
                .prepare("SELECT COALESCE(SUM(amount_minor), 0) as co_sum FROM contract_change_orders WHERE org_id = ? AND contract_id = ? AND status = 'APPROVED' AND COALESCE(applied_to_totals, 0) = 1 AND archived_at IS NULL")
                .await?;
            let mut co_rows = co_stmt
                .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(cid)])
                .await?;
            let co_sum = if let Some(row) = co_rows.next().await? {
                let r = row_to_json(&row)?;
                r.get("co_sum").and_then(|v| v.as_i64()).unwrap_or(0)
            } else {
                0
            };
            let revised_m = payload.original_value_minor + co_sum;

            let upd_sql = if has_holiday_cols {
                r#"
                UPDATE contracts SET
                    project_id=?, client_id=?, contract_number=?, title=?,
                    contract_type=?, billing_model=?, original_value_minor=?, revised_value_minor=?,
                    currency=?, retention_percent=?, retention_percent_milli=?, tax_percent_milli=?,
                    estimated_value_minor=?, lpo_cap_minor=?, lump_sum_billing_source=?,
                    status=?, start_date=?, end_date=?, payment_terms=?, billing_frequency=?,
                    notes=?, meta_json=?, bill_unworked_public_holidays=?, bill_worked_holiday_premium=?,
                    updated_at=(datetime('now'))
                WHERE org_id=? AND id=?
                "#
            } else {
                r#"
                UPDATE contracts SET
                    project_id=?, client_id=?, contract_number=?, title=?,
                    contract_type=?, billing_model=?, original_value_minor=?, revised_value_minor=?,
                    currency=?, retention_percent=?, retention_percent_milli=?, tax_percent_milli=?,
                    estimated_value_minor=?, lpo_cap_minor=?, lump_sum_billing_source=?,
                    status=?, start_date=?, end_date=?, payment_terms=?, billing_frequency=?,
                    notes=?, meta_json=?, updated_at=(datetime('now'))
                WHERE org_id=? AND id=?
                "#
            };
            let mut upd_args = vec![
                LibsqlValue::Integer(payload.project_id),
                client_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(contract_num.clone()),
                LibsqlValue::Text(payload.title.clone()),
                LibsqlValue::Text(payload.contract_type.clone()),
                LibsqlValue::Text(payload.billing_model.clone()),
                LibsqlValue::Integer(payload.original_value_minor),
                LibsqlValue::Integer(revised_m),
                LibsqlValue::Text(payload.currency.clone()),
                LibsqlValue::Real(payload.retention_percent),
                LibsqlValue::Integer(ret_pct_milli),
                LibsqlValue::Integer(next_tax_milli),
                next_est
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                next_cap
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(next_lump_source),
                LibsqlValue::Text(payload.status.clone()),
                LibsqlValue::Text(payload.start_date.clone()),
                payload
                    .end_date
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(payload.payment_terms.clone()),
                LibsqlValue::Text(payload.billing_frequency.clone()),
                LibsqlValue::Text(payload.notes.clone()),
                LibsqlValue::Text(meta_str),
            ];
            if has_holiday_cols {
                upd_args.push(LibsqlValue::Integer(
                    if payload.bill_unworked_public_holidays {
                        1
                    } else {
                        0
                    },
                ));
                upd_args.push(LibsqlValue::Integer(
                    if payload.bill_worked_holiday_premium {
                        1
                    } else {
                        0
                    },
                ));
            }
            upd_args.push(LibsqlValue::Integer(org_id));
            upd_args.push(LibsqlValue::Integer(cid));
            db.execute(upd_sql, upd_args).await?;

            // Promote a Pending contract project to Active when its contract becomes ACTIVE directly.
            let proj_status = project.get("status").and_then(|v| v.as_str()).unwrap_or("");
            if payload.status.eq_ignore_ascii_case("ACTIVE")
                && proj_status.eq_ignore_ascii_case("Pending contract")
            {
                db.execute(
                    "UPDATE projects
                     SET status = 'Active', authorized_at = COALESCE(authorized_at, datetime('now')),
                         authorized_by_user_id = COALESCE(authorized_by_user_id, ?), updated_at = datetime('now')
                     WHERE org_id = ? AND id = ?",
                    [
                        LibsqlValue::Integer(user_id),
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(payload.project_id),
                    ],
                )
                .await?;
            }

            emit_event(
                db,
                org_id,
                "contract.updated",
                "contracts",
                cid,
                Some(&json!({
                    "project_id": payload.project_id,
                    "contract_number": contract_num,
                    "billing_model": payload.billing_model,
                    "original_value_minor": payload.original_value_minor,
                    "status": payload.status,
                })),
                Some(user_id),
            )
            .await?;

            cid
        }
    };

    get_contract(db, org_id, final_id)
        .await?
        .ok_or(AppError::ResourceNotFound)
}

pub async fn delete_contract(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    contract_id: i64,
) -> Result<(), AppError> {
    crate::db::contract_archives::delete(db, org_id, user_id, "contracts", contract_id).await
}

pub async fn list_contract_items(
    db: &Connection,
    org_id: i64,
    contract_id: i64,
) -> Result<Vec<Value>, AppError> {
    let c = get_contract(db, org_id, contract_id).await?;
    let contract = match c {
        Some(val) => val,
        None => return Err(AppError::ResourceNotFound),
    };
    let currency = contract
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("₹");

    let stmt = db
        .prepare("SELECT * FROM contract_items WHERE org_id = ? AND contract_id = ? AND archived_at IS NULL ORDER BY sort_order ASC, id ASC")
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
        ])
        .await?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        out.push(shape_contract_item(&r, currency));
    }
    Ok(out)
}

pub async fn save_contract_item(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    contract_id: i64,
    payload: ContractItemPayload,
    item_id: Option<i64>,
) -> Result<Value, AppError> {
    crate::db::contract_archives::require_active(db, org_id, "contracts", contract_id).await?;
    if let Some(id) = item_id {
        crate::db::contract_archives::require_active(db, org_id, "items", id).await?;
    }

    let c = get_contract(db, org_id, contract_id).await?;
    let contract = match c {
        Some(val) => val,
        None => return Err(AppError::ResourceNotFound),
    };
    let currency = contract
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("₹")
        .to_string();

    let total_m = payload
        .total_amount_minor
        .unwrap_or_else(|| (payload.quantity * payload.unit_rate_minor as f64).round() as i64);

    let final_id = match item_id {
        None => {
            let ins_sql = r#"
                INSERT INTO contract_items (
                    org_id, contract_id, item_number, description, item_type,
                    unit_of_measure, quantity, unit_rate_minor, total_amount_minor,
                    progress_percent, billed_amount_minor, retention_applicable,
                    status, sort_order
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
            "#;
            db.execute(
                ins_sql,
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(contract_id),
                    LibsqlValue::Text(payload.item_number.clone()),
                    LibsqlValue::Text(payload.description.clone()),
                    LibsqlValue::Text(payload.item_type.clone()),
                    LibsqlValue::Text(payload.unit_of_measure.clone()),
                    LibsqlValue::Real(payload.quantity),
                    LibsqlValue::Integer(payload.unit_rate_minor),
                    LibsqlValue::Integer(total_m),
                    LibsqlValue::Real(payload.progress_percent),
                    LibsqlValue::Integer(if payload.retention_applicable { 1 } else { 0 }),
                    LibsqlValue::Text(payload.status.clone()),
                    LibsqlValue::Integer(payload.sort_order),
                ],
            )
            .await?;

            let id = db.last_insert_rowid();

            emit_event(
                db,
                org_id,
                "contract_item.created",
                "contract_items",
                id,
                Some(&json!({
                    "contract_id": contract_id,
                    "item_number": payload.item_number
                })),
                Some(user_id),
            )
            .await?;

            id
        }
        Some(iid) => {
            let check_stmt = db
                .prepare("SELECT 1 FROM contract_items WHERE org_id = ? AND id = ?")
                .await?;
            let mut check_rows = check_stmt
                .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(iid)])
                .await?;
            let found = check_rows.next().await?.is_some();
            while check_rows.next().await?.is_some() {}
            if !found {
                return Err(AppError::ResourceNotFound);
            }

            let upd_sql = r#"
                UPDATE contract_items SET
                    item_number=?, description=?, item_type=?, unit_of_measure=?,
                    quantity=?, unit_rate_minor=?, total_amount_minor=?,
                    progress_percent=?, retention_applicable=?, status=?, sort_order=?
                WHERE org_id=? AND id=?
            "#;
            db.execute(
                upd_sql,
                [
                    LibsqlValue::Text(payload.item_number.clone()),
                    LibsqlValue::Text(payload.description.clone()),
                    LibsqlValue::Text(payload.item_type.clone()),
                    LibsqlValue::Text(payload.unit_of_measure.clone()),
                    LibsqlValue::Real(payload.quantity),
                    LibsqlValue::Integer(payload.unit_rate_minor),
                    LibsqlValue::Integer(total_m),
                    LibsqlValue::Real(payload.progress_percent),
                    LibsqlValue::Integer(if payload.retention_applicable { 1 } else { 0 }),
                    LibsqlValue::Text(payload.status.clone()),
                    LibsqlValue::Integer(payload.sort_order),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(iid),
                ],
            )
            .await?;

            emit_event(
                db,
                org_id,
                "contract_item.updated",
                "contract_items",
                iid,
                Some(&json!({
                    "contract_id": contract_id,
                    "item_number": payload.item_number
                })),
                Some(user_id),
            )
            .await?;

            iid
        }
    };

    let item_stmt = db
        .prepare("SELECT * FROM contract_items WHERE org_id = ? AND id = ?")
        .await?;
    let mut item_rows = item_stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(final_id)])
        .await?;
    let row = item_rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let r = row_to_json(&row)?;
    Ok(shape_contract_item(&r, &currency))
}

pub async fn delete_contract_item(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    item_id: i64,
) -> Result<(), AppError> {
    crate::db::contract_archives::delete(db, org_id, user_id, "items", item_id).await
}

fn default_co_status() -> String {
    "DRAFT".to_string()
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ChangeOrderPayload {
    pub change_order_number: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub amount_minor: i64,
    #[serde(default)]
    pub budget_delta_minor: i64,
    #[serde(default)]
    pub time_extension_days: i64,
    #[serde(default = "default_co_status")]
    pub status: String,
    #[serde(default)]
    pub requested_date: Option<String>,
    #[serde(default)]
    pub effective_date: Option<String>,
    #[serde(default)]
    pub meta_json: Value,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ChangeOrderStatusPayload {
    pub status: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct GenerateContractInvoicePayload {
    #[serde(default)]
    pub contract_id: Option<i64>,
    #[serde(default)]
    pub issue_date: Option<String>,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub timesheet_ids: Vec<i64>,
    #[serde(default)]
    pub milestone_ids: Vec<i64>,
    #[serde(default)]
    pub contract_item_ids: Vec<i64>,
    #[serde(default)]
    pub item_progress_percentages: HashMap<String, f64>,
    #[serde(default)]
    pub notes: String,
    #[serde(default = "default_true")]
    pub apply_retention: bool,
    #[serde(default)]
    pub tax_percent: Option<f64>,
}

pub fn shape_change_order(row: &Value, currency: &str) -> Value {
    shape_change_order_with_cost(row, currency, true)
}

pub fn shape_change_order_with_cost(row: &Value, currency: &str, include_cost: bool) -> Value {
    let exp = currency_exponent(Some(currency));
    let amt_m = row
        .get("amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let budget_delta_m = row
        .get("budget_delta_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let meta = match row.get("meta_json") {
        Some(Value::Object(m)) => Value::Object(m.clone()),
        Some(Value::String(s)) => serde_json::from_str::<Value>(s).unwrap_or_else(|_| json!({})),
        _ => json!({}),
    };

    json!({
        "id": row.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
        "org_id": row.get("org_id").and_then(|v| v.as_i64()).unwrap_or(0),
        "contract_id": row.get("contract_id").and_then(|v| v.as_i64()).unwrap_or(0),
        "change_order_number": row.get("change_order_number").and_then(|v| v.as_str()).unwrap_or(""),
        "title": row.get("title").and_then(|v| v.as_str()).unwrap_or(""),
        "description": row.get("description").and_then(|v| v.as_str()).unwrap_or(""),
        "amount_minor": amt_m,
        "amount": from_minor(amt_m, exp),
        "budget_delta_minor": if include_cost { json!(budget_delta_m) } else { Value::Null },
        "budget_delta": if include_cost { json!(from_minor(budget_delta_m, exp)) } else { Value::Null },
        "applied_to_totals": row.get("applied_to_totals").and_then(|v| v.as_i64()).unwrap_or(0) != 0,
        "applied_at": row.get("applied_at").and_then(|v| v.as_str()),
        "reversed_at": row.get("reversed_at").and_then(|v| v.as_str()),
        "reversed_by_user_id": row.get("reversed_by_user_id").and_then(|v| v.as_i64()),
        "time_extension_days": row.get("time_extension_days").and_then(|v| v.as_i64()).unwrap_or(0),
        "status": row.get("status").and_then(|v| v.as_str()).unwrap_or("DRAFT"),
        "requested_date": row.get("requested_date").and_then(|v| v.as_str()),
        "approved_date": row.get("approved_date").and_then(|v| v.as_str()),
        "approved_by_user_id": row.get("approved_by_user_id").and_then(|v| v.as_i64()),
        "effective_date": row.get("effective_date").and_then(|v| v.as_str()),
        "meta_json": meta,
        "created_at": row.get("created_at").and_then(|v| v.as_str()).unwrap_or(""),
        "updated_at": row.get("updated_at").and_then(|v| v.as_str()).unwrap_or("")
    })
}

pub async fn list_change_orders(
    db: &Connection,
    org_id: i64,
    contract_id: i64,
    can_see_cost: bool,
) -> Result<Vec<Value>, AppError> {
    let c_stmt = db
        .prepare("SELECT currency FROM contracts WHERE org_id = ? AND id = ?")
        .await?;
    let mut c_rows = c_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
        ])
        .await?;
    let currency = match c_rows.next().await? {
        Some(row) => {
            let cr = row_to_json(&row)?;
            cr.get("currency")
                .and_then(|v| v.as_str())
                .unwrap_or("₹")
                .to_string()
        }
        None => return Err(AppError::CustomNotFound("Contract not found".to_string())),
    };

    let stmt = db
        .prepare("SELECT * FROM contract_change_orders WHERE org_id = ? AND contract_id = ? AND archived_at IS NULL ORDER BY id DESC")
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
        ])
        .await?;

    let mut list = Vec::new();
    while let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        list.push(shape_change_order_with_cost(&r, &currency, can_see_cost));
    }
    Ok(list)
}

pub async fn save_change_order(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    contract_id: i64,
    payload: ChangeOrderPayload,
    change_order_id: Option<i64>,
    can_see_cost: bool,
) -> Result<Value, AppError> {
    crate::db::contract_archives::require_active(db, org_id, "contracts", contract_id).await?;
    if let Some(id) = change_order_id {
        crate::db::contract_archives::require_active(db, org_id, "changes", id).await?;
    }

    let normalized_status = payload.status.trim().to_ascii_uppercase();
    if !matches!(normalized_status.as_str(), "DRAFT" | "SUBMITTED") {
        return Err(AppError::UnprocessableEntity(
            "Variations can only be saved as DRAFT or SUBMITTED; use the approval transition endpoint to approve or cancel."
                .to_string(),
        ));
    }

    let c_stmt = db
        .prepare("SELECT currency FROM contracts WHERE org_id = ? AND id = ?")
        .await?;
    let mut c_rows = c_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
        ])
        .await?;
    let currency = match c_rows.next().await? {
        Some(row) => {
            let cr = row_to_json(&row)?;
            cr.get("currency")
                .and_then(|v| v.as_str())
                .unwrap_or("₹")
                .to_string()
        }
        None => return Err(AppError::CustomNotFound("Contract not found".to_string())),
    };

    let co_num = payload.change_order_number.trim().to_string();
    if co_num.is_empty() {
        return Err(AppError::BadRequest(
            "Change order number cannot be empty".to_string(),
        ));
    }

    let mut dup_sql = "SELECT id FROM contract_change_orders WHERE org_id = ? AND contract_id = ? AND change_order_number = ? COLLATE NOCASE AND archived_at IS NULL".to_string();
    let mut dup_args = vec![
        LibsqlValue::Integer(org_id),
        LibsqlValue::Integer(contract_id),
        LibsqlValue::Text(co_num.clone()),
    ];
    if let Some(coid) = change_order_id {
        dup_sql.push_str(" AND id != ?");
        dup_args.push(LibsqlValue::Integer(coid));
    }

    let dup_stmt = db.prepare(&dup_sql).await?;
    let mut dup_rows = dup_stmt.query(dup_args).await?;
    if dup_rows.next().await?.is_some() {
        return Err(AppError::BadRequest(format!(
            "Change order number '{}' already exists on this contract",
            co_num
        )));
    }

    let meta_str = serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());

    let final_id = match change_order_id {
        None => {
            let insert_sql = r#"
                INSERT INTO contract_change_orders (
                    org_id, contract_id, change_order_number, title, description,
                    amount_minor, budget_delta_minor, applied_to_totals, time_extension_days,
                    status, requested_date, effective_date, meta_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
            "#;
            let ins_stmt = db.prepare(insert_sql).await?;
            ins_stmt
                .query([
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(contract_id),
                    LibsqlValue::Text(co_num.clone()),
                    LibsqlValue::Text(payload.title.clone()),
                    LibsqlValue::Text(payload.description.clone()),
                    LibsqlValue::Integer(payload.amount_minor),
                    LibsqlValue::Integer(payload.budget_delta_minor),
                    LibsqlValue::Integer(payload.time_extension_days),
                    LibsqlValue::Text(normalized_status.clone()),
                    payload
                        .requested_date
                        .as_ref()
                        .map(|d| LibsqlValue::Text(d.clone()))
                        .unwrap_or(LibsqlValue::Null),
                    payload
                        .effective_date
                        .as_ref()
                        .map(|d| LibsqlValue::Text(d.clone()))
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Text(meta_str),
                ])
                .await?;

            let id_stmt = db.prepare("SELECT last_insert_rowid()").await?;
            let mut id_rows = id_stmt.query(()).await?;
            let coid = match id_rows.next().await? {
                Some(r) => r.get_value(0)?.as_integer().copied().unwrap_or(0),
                None => 0,
            };

            emit_event(
                db,
                org_id,
                "change_order.created",
                "contract_change_orders",
                coid,
                Some(&json!({
                    "contract_id": contract_id,
                    "change_order_number": co_num,
                    "amount_minor": payload.amount_minor,
                    "budget_delta_minor": payload.budget_delta_minor,
                    "status": normalized_status
                })),
                Some(user_id),
            )
            .await?;

            coid
        }
        Some(coid) => {
            let check_stmt = db
                .prepare("SELECT status, COALESCE(applied_to_totals, 0) AS applied_to_totals FROM contract_change_orders WHERE org_id = ? AND id = ? AND archived_at IS NULL")
                .await?;
            let mut check_rows = check_stmt
                .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(coid)])
                .await?;
            let (curr_status, applied) = match check_rows.next().await? {
                Some(row) => {
                    let cr = row_to_json(&row)?;
                    (
                        cr.get("status")
                            .and_then(|v| v.as_str())
                            .unwrap_or("DRAFT")
                            .to_string(),
                        cr.get("applied_to_totals")
                            .and_then(|v| v.as_i64())
                            .unwrap_or(0)
                            != 0,
                    )
                }
                None => {
                    return Err(AppError::CustomNotFound(
                        "Change order not found".to_string(),
                    ));
                }
            };

            if curr_status == "APPROVED" || curr_status == "CANCELLED" || applied {
                return Err(AppError::BadRequest(format!(
                    "Change order with status {} cannot be modified directly",
                    curr_status
                )));
            }

            let update_sql = r#"
                UPDATE contract_change_orders SET
                    change_order_number = ?, title = ?, description = ?, amount_minor = ?,
                    budget_delta_minor = ?, time_extension_days = ?, status = ?,
                    requested_date = ?, effective_date = ?, meta_json = ?, updated_at = datetime('now')
                WHERE org_id = ? AND id = ? AND archived_at IS NULL AND COALESCE(applied_to_totals, 0) = 0
            "#;
            let upd_stmt = db.prepare(update_sql).await?;
            upd_stmt
                .query([
                    LibsqlValue::Text(co_num.clone()),
                    LibsqlValue::Text(payload.title.clone()),
                    LibsqlValue::Text(payload.description.clone()),
                    LibsqlValue::Integer(payload.amount_minor),
                    LibsqlValue::Integer(payload.budget_delta_minor),
                    LibsqlValue::Integer(payload.time_extension_days),
                    LibsqlValue::Text(normalized_status.clone()),
                    payload
                        .requested_date
                        .as_ref()
                        .map(|d| LibsqlValue::Text(d.clone()))
                        .unwrap_or(LibsqlValue::Null),
                    payload
                        .effective_date
                        .as_ref()
                        .map(|d| LibsqlValue::Text(d.clone()))
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Text(meta_str),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(coid),
                ])
                .await?;

            emit_event(
                db,
                org_id,
                "change_order.updated",
                "contract_change_orders",
                coid,
                Some(&json!({
                    "contract_id": contract_id,
                    "change_order_number": co_num,
                    "amount_minor": payload.amount_minor,
                    "budget_delta_minor": payload.budget_delta_minor
                })),
                Some(user_id),
            )
            .await?;

            coid
        }
    };

    let get_stmt = db
        .prepare("SELECT * FROM contract_change_orders WHERE org_id = ? AND id = ?")
        .await?;
    let mut get_rows = get_stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(final_id)])
        .await?;
    let row = get_rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let r = row_to_json(&row)?;
    Ok(shape_change_order_with_cost(&r, &currency, can_see_cost))
}

pub async fn update_change_order_status(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    change_order_id: i64,
    new_status: &str,
    can_see_cost: bool,
) -> Result<Value, AppError> {
    crate::db::contract_archives::require_active(db, org_id, "changes", change_order_id).await?;

    db.execute("SAVEPOINT sp_co_status", ()).await?;
    let result = update_change_order_status_inner(
        db,
        org_id,
        user_id,
        change_order_id,
        new_status,
        can_see_cost,
    )
    .await;
    match result {
        Ok(val) => {
            db.execute("RELEASE SAVEPOINT sp_co_status", ()).await?;
            Ok(val)
        }
        Err(err) => {
            let _ = db.execute("ROLLBACK TO SAVEPOINT sp_co_status", ()).await;
            let _ = db.execute("RELEASE SAVEPOINT sp_co_status", ()).await;
            Err(err)
        }
    }
}

async fn update_change_order_status_inner(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    change_order_id: i64,
    new_status: &str,
    can_see_cost: bool,
) -> Result<Value, AppError> {
    let co_stmt = db
        .prepare("SELECT * FROM contract_change_orders WHERE org_id = ? AND id = ? AND archived_at IS NULL")
        .await?;
    let mut co_rows = co_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(change_order_id),
        ])
        .await?;
    let co = match co_rows.next().await? {
        Some(row) => row_to_json(&row)?,
        None => {
            return Err(AppError::CustomNotFound(
                "Change order not found".to_string(),
            ));
        }
    };
    while co_rows.next().await?.is_some() {}

    let contract_id = co.get("contract_id").and_then(|v| v.as_i64()).unwrap_or(0);
    crate::db::contract_archives::require_active(db, org_id, "contracts", contract_id).await?;
    let c_stmt = db
        .prepare(
            "SELECT project_id, currency, COALESCE(billing_model, 'FIXED_PRICE') AS billing_model
             FROM contracts WHERE org_id = ? AND id = ?",
        )
        .await?;
    let mut c_rows = c_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
        ])
        .await?;
    let (project_id, currency, billing_model) = match c_rows.next().await? {
        Some(row) => {
            let cr = row_to_json(&row)?;
            (
                cr.get("project_id").and_then(|v| v.as_i64()).unwrap_or(0),
                cr.get("currency")
                    .and_then(|v| v.as_str())
                    .unwrap_or("₹")
                    .to_string(),
                cr.get("billing_model")
                    .and_then(|v| v.as_str())
                    .unwrap_or("FIXED_PRICE")
                    .to_string(),
            )
        }
        None => return Err(AppError::CustomNotFound("Contract not found".to_string())),
    };
    while c_rows.next().await?.is_some() {}

    let curr_status = co
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("DRAFT")
        .to_ascii_uppercase();
    let requested = new_status.trim().to_ascii_uppercase();
    let target_status = if curr_status == "APPROVED" && requested == "REVERSED" {
        "CANCELLED".to_string()
    } else {
        requested
    };
    if curr_status == target_status {
        return Ok(shape_change_order_with_cost(&co, &currency, can_see_cost));
    }

    let is_valid = match curr_status.as_str() {
        "DRAFT" => matches!(
            target_status.as_str(),
            "SUBMITTED" | "APPROVED" | "CANCELLED"
        ),
        "SUBMITTED" => matches!(
            target_status.as_str(),
            "APPROVED" | "REJECTED" | "CANCELLED"
        ),
        "REJECTED" => matches!(target_status.as_str(), "DRAFT" | "CANCELLED"),
        "APPROVED" => target_status == "CANCELLED",
        _ => false,
    };

    if !is_valid {
        return Err(AppError::BadRequest(format!(
            "Cannot transition change order from {} to {}",
            curr_status, target_status
        )));
    }

    let amount_minor = co.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
    let budget_delta_minor = co
        .get("budget_delta_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let today_iso = Utc::now().date_naive().format("%Y-%m-%d").to_string();

    let (event_name, affected) = match target_status.as_str() {
        "APPROVED" => {
            let rows_changed = db
                .execute(
                    "UPDATE contract_change_orders
                     SET status = 'APPROVED', approved_date = ?, approved_by_user_id = ?,
                         applied_to_totals = 1, applied_at = datetime('now'), updated_at = datetime('now')
                     WHERE org_id = ? AND id = ? AND status IN ('DRAFT', 'SUBMITTED')
                       AND COALESCE(applied_to_totals, 0) = 0 AND archived_at IS NULL",
                    [
                        LibsqlValue::Text(today_iso),
                        LibsqlValue::Integer(user_id),
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(change_order_id),
                    ],
                )
                .await?;
            ("change_order.approved", rows_changed)
        }
        "CANCELLED" if curr_status == "APPROVED" => {
            let rows_changed = db
                .execute(
                    "UPDATE contract_change_orders
                     SET status = 'CANCELLED', applied_to_totals = 0,
                         reversed_at = datetime('now'), reversed_by_user_id = ?, updated_at = datetime('now')
                     WHERE org_id = ? AND id = ? AND status = 'APPROVED'
                       AND COALESCE(applied_to_totals, 0) = 1 AND archived_at IS NULL",
                    [
                        LibsqlValue::Integer(user_id),
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(change_order_id),
                    ],
                )
                .await?;
            ("change_order.reversed", rows_changed)
        }
        "REJECTED" => {
            let rows_changed = db
                .execute(
                    "UPDATE contract_change_orders SET status = 'REJECTED', updated_at = datetime('now')
                     WHERE org_id = ? AND id = ? AND status = ? AND COALESCE(applied_to_totals, 0) = 0 AND archived_at IS NULL",
                    [
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(change_order_id),
                        LibsqlValue::Text(curr_status.clone()),
                    ],
                )
                .await?;
            ("change_order.rejected", rows_changed)
        }
        "CANCELLED" => {
            let rows_changed = db
                .execute(
                    "UPDATE contract_change_orders SET status = 'CANCELLED', updated_at = datetime('now')
                     WHERE org_id = ? AND id = ? AND status = ? AND COALESCE(applied_to_totals, 0) = 0 AND archived_at IS NULL",
                    [
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(change_order_id),
                        LibsqlValue::Text(curr_status.clone()),
                    ],
                )
                .await?;
            ("change_order.cancelled", rows_changed)
        }
        _ => {
            let rows_changed = db
                .execute(
                    "UPDATE contract_change_orders SET status = ?, updated_at = datetime('now')
                     WHERE org_id = ? AND id = ? AND status = ? AND COALESCE(applied_to_totals, 0) = 0 AND archived_at IS NULL",
                    [
                        LibsqlValue::Text(target_status.clone()),
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(change_order_id),
                        LibsqlValue::Text(curr_status.clone()),
                    ],
                )
                .await?;
            ("change_order.updated", rows_changed)
        }
    };

    if affected != 1 {
        return Err(AppError::Conflict(
            "Change order state changed concurrently; reload and retry.".to_string(),
        ));
    }

    db.execute(
        "UPDATE contracts SET
            revised_value_minor = original_value_minor + (
                SELECT COALESCE(SUM(amount_minor), 0)
                FROM contract_change_orders
                WHERE org_id = ? AND contract_id = ? AND status = 'APPROVED'
                  AND COALESCE(applied_to_totals, 0) = 1 AND archived_at IS NULL
            ),
            updated_at = datetime('now')
         WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
        ],
    )
    .await?;

    let affects_totals =
        target_status == "APPROVED" || (curr_status == "APPROVED" && target_status == "CANCELLED");
    if affects_totals {
        let rev_stmt = db
            .prepare("SELECT COALESCE(revised_value_minor, 0) FROM contracts WHERE org_id = ? AND id = ?")
            .await?;
        let mut rev_rows = rev_stmt
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(contract_id),
            ])
            .await?;
        let new_revised_minor = rev_rows
            .next()
            .await?
            .and_then(|r| r.get::<i64>(0).ok())
            .unwrap_or(0);
        while rev_rows.next().await?.is_some() {}

        if new_revised_minor < 0 {
            return Err(AppError::UnprocessableEntity(
                "Variation approval or reversal cannot make the revised contract value negative."
                    .to_string(),
            ));
        }

        let billing_category = canonical_billing_category(&billing_model);
        if billing_category == "LUMP_SUM" {
            let billed_ex_vat = contract_billed_ex_vat_minor(db, org_id, contract_id).await?;
            if new_revised_minor < billed_ex_vat {
                let exp = currency_exponent(Some(&currency));
                return Err(AppError::Conflict(format!(
                    "Variation would reduce revised contract value ({} {:.2}) below already billed ex-VAT ({} {:.2}); a credit note is needed before applying this change.",
                    currency,
                    from_minor(new_revised_minor, exp),
                    currency,
                    from_minor(billed_ex_vat, exp),
                )));
            }
        }
    }

    if budget_delta_minor != 0 {
        crate::db::budgets::ensure_project_budget(db, org_id, project_id, Some(&currency), user_id)
            .await?;
    }
    let has_budget = {
        let mut brows = db
            .query(
                "SELECT 1 FROM project_budgets WHERE org_id = ? AND project_id = ? LIMIT 1",
                [org_id, project_id],
            )
            .await?;
        let exists = brows.next().await?.is_some();
        while brows.next().await?.is_some() {}
        exists
    };
    if has_budget {
        let (_, _, new_revised_cost) =
            crate::db::budgets::recompute_project_budget_totals(db, org_id, project_id).await?;
        if affects_totals && new_revised_cost < 0 {
            return Err(AppError::UnprocessableEntity(
                "Variation approval or reversal cannot make the revised project budget negative."
                    .to_string(),
            ));
        }
    }

    emit_event(
        db,
        org_id,
        event_name,
        "contract_change_orders",
        change_order_id,
        Some(&json!({
            "contract_id": contract_id,
            "project_id": project_id,
            "prev_status": curr_status,
            "new_status": target_status,
            "amount_minor": amount_minor,
            "budget_delta_minor": budget_delta_minor,
            "applied_to_totals": target_status == "APPROVED"
        })),
        Some(user_id),
    )
    .await?;

    let get_stmt = db
        .prepare("SELECT * FROM contract_change_orders WHERE org_id = ? AND id = ?")
        .await?;
    let mut get_rows = get_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(change_order_id),
        ])
        .await?;
    let row = get_rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let r = row_to_json(&row)?;
    Ok(shape_change_order_with_cost(&r, &currency, can_see_cost))
}

pub async fn delete_change_order(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    change_order_id: i64,
) -> Result<(), AppError> {
    crate::db::contract_archives::delete(db, org_id, user_id, "changes", change_order_id).await
}

async fn contract_billed_source_types(
    db: &Connection,
    org_id: i64,
    contract_id: i64,
    project_id: i64,
) -> Result<(bool, bool), AppError> {
    let stmt = db
        .prepare(
            "SELECT
                (EXISTS (
                    SELECT 1 FROM invoice_line_sources ils
                    JOIN documents d ON d.id = ils.invoice_id AND d.org_id = ils.org_id
                    WHERE ils.org_id = ?1 AND ils.source_type = 'milestone'
                      AND d.contract_id = ?2 AND d.archived_at IS NULL AND COALESCE(d.status, 'draft') != 'void'
                ) OR EXISTS (
                    SELECT 1 FROM project_milestones m
                    JOIN projects p_ms ON p_ms.id = m.project_id
                    WHERE p_ms.org_id = ?1 AND m.project_id = ?3
                      AND (m.contract_id = ?2 OR m.contract_id IS NULL)
                      AND m.archived_at IS NULL
                      AND (UPPER(COALESCE(m.status, '')) = 'BILLED' OR m.invoice_id IS NOT NULL)
                )) AS has_ms,
                (EXISTS (
                    SELECT 1 FROM contract_items ci
                    WHERE ci.org_id = ?1 AND ci.contract_id = ?2 AND ci.archived_at IS NULL
                      AND ci.billed_amount_minor > 0
                ) OR EXISTS (
                    SELECT 1 FROM invoice_line_sources ils
                    JOIN documents d ON d.id = ils.invoice_id AND d.org_id = ils.org_id
                    WHERE ils.org_id = ?1 AND ils.source_type = 'sov_item'
                      AND d.contract_id = ?2 AND d.archived_at IS NULL AND COALESCE(d.status, 'draft') != 'void'
                )) AS has_sov",
        )
        .await?;
    let mut rows = stmt.query([org_id, contract_id, project_id]).await?;
    let mut has_ms = false;
    let mut has_sov = false;
    if let Some(row) = rows.next().await? {
        has_ms = row.get::<i64>(0).unwrap_or(0) != 0;
        has_sov = row.get::<i64>(1).unwrap_or(0) != 0;
    }
    while rows.next().await?.is_some() {}
    Ok((has_ms, has_sov))
}

pub async fn contract_billed_ex_vat_minor(
    db: &Connection,
    org_id: i64,
    contract_id: i64,
) -> Result<i64, AppError> {
    contract_billed_ex_vat_minor_excluding(db, org_id, contract_id, None).await
}

pub async fn contract_billed_ex_vat_minor_excluding(
    db: &Connection,
    org_id: i64,
    contract_id: i64,
    exclude_doc_id: Option<i64>,
) -> Result<i64, AppError> {
    let cols = crate::db::table_columns(db, "documents").await?;
    let discount_expr = if cols.contains("discount_amount_minor") {
        "COALESCE(discount_amount_minor, 0)"
    } else {
        "0"
    };
    let tax_expr = if cols.contains("tax_amount_minor") {
        "COALESCE(tax_amount_minor, 0)"
    } else {
        "0"
    };
    let net_expr = if cols.contains("subtotal_minor") {
        format!(
            "CASE WHEN subtotal_minor IS NOT NULL THEN subtotal_minor - {discount_expr} ELSE COALESCE(total_minor, 0) - {tax_expr} END"
        )
    } else {
        format!("COALESCE(total_minor, 0) - {tax_expr}")
    };
    let sql = format!(
        "SELECT COALESCE(SUM({net_expr}), 0)
         FROM documents
         WHERE org_id = ?1 AND contract_id = ?2 AND kind = 'invoice'
           AND archived_at IS NULL AND COALESCE(status, 'draft') != 'void'
           AND (meta_json IS NULL OR NOT json_valid(meta_json) OR COALESCE(json_extract(meta_json, '$.is_retention_release'), 0) != 1)
           AND (?3 IS NULL OR id != ?4)"
    );
    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
            exclude_doc_id.map_or(LibsqlValue::Null, LibsqlValue::Integer),
            exclude_doc_id.map_or(LibsqlValue::Null, LibsqlValue::Integer),
        ])
        .await?;
    let billed_invoices = rows
        .next()
        .await?
        .and_then(|r| r.get::<i64>(0).ok())
        .unwrap_or(0);
    while rows.next().await?.is_some() {}

    let approved_credits = if cols.contains("credited_document_id") {
        let credit_sql = format!(
            "SELECT COALESCE(SUM({net_expr}), 0)
             FROM documents
             WHERE org_id = ?1 AND kind = 'credit_note' AND status = 'approved' AND archived_at IS NULL
               AND credited_document_id IN (
                   SELECT id FROM documents
                   WHERE org_id = ?1 AND contract_id = ?2 AND kind = 'invoice'
                     AND archived_at IS NULL AND COALESCE(status, 'draft') != 'void'
                     AND (meta_json IS NULL OR NOT json_valid(meta_json) OR COALESCE(json_extract(meta_json, '$.is_retention_release'), 0) != 1)
                     AND (?3 IS NULL OR id != ?4)
               )"
        );
        let c_stmt = db.prepare(&credit_sql).await?;
        let mut c_rows = c_stmt
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(contract_id),
                exclude_doc_id.map_or(LibsqlValue::Null, LibsqlValue::Integer),
                exclude_doc_id.map_or(LibsqlValue::Null, LibsqlValue::Integer),
            ])
            .await?;
        let cred = c_rows
            .next()
            .await?
            .and_then(|r| r.get::<i64>(0).ok())
            .unwrap_or(0);
        while c_rows.next().await?.is_some() {}
        cred
    } else {
        0
    };

    Ok(std::cmp::max(0, billed_invoices - approved_credits))
}

/// Validates that a contract and its parent project are eligible for invoicing.
/// Returns `(contract, project, billing_category)`.
pub async fn validate_contract_for_invoice(
    db: &Connection,
    org_id: i64,
    contract_id: i64,
    is_retention_release: bool,
) -> Result<(Value, Value, &'static str), AppError> {
    crate::db::contract_archives::require_active(db, org_id, "contracts", contract_id).await?;
    let contract = get_contract(db, org_id, contract_id)
        .await?
        .ok_or_else(|| AppError::CustomNotFound("Contract not found".to_string()))?;

    let project_id = contract
        .get("project_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let project = crate::db::projects::find_by_id(db, org_id, project_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    let project_status = project
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("Active");
    let contract_status = contract
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("ACTIVE");

    if project_status.eq_ignore_ascii_case("Pending contract")
        || contract_status.eq_ignore_ascii_case("DRAFT")
    {
        return Err(AppError::UnprocessableEntity(
            "Contract must be active before billing. Record a signed contract or LPO/LOA authorization first."
                .to_string(),
        ));
    }
    if contract_status.eq_ignore_ascii_case("CANCELLED")
        || contract_status.eq_ignore_ascii_case("CLOSED")
        || contract_status.eq_ignore_ascii_case("TERMINATED")
        || contract_status.eq_ignore_ascii_case("SUSPENDED")
        || (!is_retention_release && contract_status.eq_ignore_ascii_case("COMPLETED"))
    {
        return Err(AppError::Conflict(
            "Closed, completed, suspended, or cancelled contracts cannot be billed.".to_string(),
        ));
    }

    let billing_model = contract
        .get("billing_model")
        .and_then(|v| v.as_str())
        .unwrap_or("FIXED_PRICE");
    let billing_category = canonical_billing_category(billing_model);

    Ok((contract, project, billing_category))
}

fn parse_ts_snapshot(row: &Value) -> Value {
    match row.get("rate_snapshot_json") {
        Some(Value::Object(m)) => Value::Object(m.clone()),
        Some(Value::String(s)) => serde_json::from_str::<Value>(s).unwrap_or_else(|_| json!({})),
        _ => json!({}),
    }
}

fn timesheet_is_client_authorized(row: &Value) -> bool {
    let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
    let client_signed = row
        .get("client_signed_at")
        .is_some_and(|v| !v.is_null() && v.as_str() != Some(""));
    let waived = row
        .get("signature_waived_at")
        .is_some_and(|v| !v.is_null() && v.as_str() != Some(""));
    status == "CLIENT_SIGNED"
        || (matches!(status, "APPROVED" | "LOCKED") && (client_signed || waived))
}

async fn previously_billed_monthly_day_credit_milli(
    db: &Connection,
    org_id: i64,
    contract_id: i64,
    project_id: i64,
    employee_id: i64,
    year_month: &str,
) -> Result<i64, AppError> {
    let stmt = db
        .prepare(
            "SELECT t.rate_snapshot_json
             FROM timesheets t
             JOIN documents d ON d.id = t.invoice_id AND d.org_id = t.org_id
             WHERE t.org_id = ?1
               AND (t.contract_id = ?2 OR (t.contract_id IS NULL AND t.project_id = ?3))
               AND t.employee_id = ?4
               AND SUBSTR(t.work_date, 1, 7) = ?5
               AND t.archived_at IS NULL
               AND d.archived_at IS NULL
               AND COALESCE(d.status, 'draft') != 'void'",
        )
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
            LibsqlValue::Integer(project_id),
            LibsqlValue::Integer(employee_id),
            LibsqlValue::Text(year_month.to_string()),
        ])
        .await?;
    let mut sum = 0_i64;
    while let Some(r) = rows.next().await? {
        let s = r.get::<String>(0).unwrap_or_default();
        if let Ok(val) = serde_json::from_str::<Value>(&s) {
            sum += val
                .get("monthly_day_credit_milli")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
        }
    }
    while rows.next().await?.is_some() {}
    Ok(sum)
}

pub async fn get_unbilled_work(
    db: &Connection,
    org_id: i64,
    contract_id: i64,
) -> Result<Value, AppError> {
    crate::db::contract_archives::require_active(db, org_id, "contracts", contract_id).await?;
    let contract = get_contract(db, org_id, contract_id)
        .await?
        .ok_or_else(|| AppError::CustomNotFound("Contract not found".to_string()))?;

    let project_id = contract
        .get("project_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let project = crate::db::projects::find_by_id(db, org_id, project_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    let project_status = project
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("Active");
    let contract_status = contract
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("ACTIVE");
    let billing_model = contract
        .get("billing_model")
        .and_then(|v| v.as_str())
        .unwrap_or("FIXED_PRICE");
    let billing_category = canonical_billing_category(billing_model);
    let lump_sum_source = contract
        .get("lump_sum_billing_source")
        .and_then(|v| v.as_str())
        .unwrap_or("MILESTONES");
    let currency = contract
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("AED")
        .to_string();
    let exp = currency_exponent(Some(&currency));

    // 1. Unbilled Timesheets (rate-based contracts only; requires client signature or explicit admin waiver)
    let ts_cols = crate::db::timesheets::timesheet_columns(db).await?;
    let has_p3_ts_cols = ts_cols.contains("signature_waived_at");
    let mut shaped_ts = Vec::new();
    if billing_category != "LUMP_SUM" {
        let auth_filter = if has_p3_ts_cols {
            "(t.status = 'CLIENT_SIGNED' OR (t.status IN ('APPROVED', 'LOCKED') AND (t.client_signed_at IS NOT NULL OR t.signature_waived_at IS NOT NULL)))"
        } else {
            "t.status = 'APPROVED'"
        };
        let ts_sql = format!(
            "SELECT t.*, e.name as employee_name
             FROM timesheets t
             JOIN employees e ON e.id = t.employee_id
             WHERE t.org_id = ? AND (t.contract_id = ? OR (t.contract_id IS NULL AND t.project_id = ?))
               AND {auth_filter}
               AND t.invoice_id IS NULL AND t.is_billable = 1 AND t.archived_at IS NULL
               AND NOT EXISTS (
                   SELECT 1 FROM invoice_line_sources ils
                   WHERE ils.org_id = t.org_id AND ils.source_type = 'timesheet' AND ils.source_id = t.id
               )
             ORDER BY t.work_date ASC, t.id ASC"
        );
        let ts_stmt = db.prepare(&ts_sql).await?;
        let mut ts_rows = ts_stmt
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(contract_id),
                LibsqlValue::Integer(project_id),
            ])
            .await?;

        let mut monthly_cum_credit: std::collections::HashMap<(i64, String), i64> =
            std::collections::HashMap::new();
        while let Some(row) = ts_rows.next().await? {
            let r = row_to_json(&row)?;
            let mut item = shape_timesheet(r.clone(), true);
            let emp_id = r.get("employee_id").and_then(Value::as_i64).unwrap_or(0);
            let wd = r.get("work_date").and_then(Value::as_str).unwrap_or("");
            let ym: String = wd.chars().take(7).collect();
            let snap = parse_ts_snapshot(&r);
            let waived = r
                .get("signature_waived_at")
                .is_some_and(|v| !v.is_null() && v.as_str() != Some(""));

            if billing_category == "MONTHLY" && !ym.is_empty() && has_p3_ts_cols {
                let m_rate = snap
                    .get("normal_rate_minor")
                    .and_then(Value::as_i64)
                    .unwrap_or_else(|| {
                        r.get("billing_rate_minor")
                            .and_then(Value::as_i64)
                            .unwrap_or(0)
                    });
                let w_days = snap
                    .get("month_working_days")
                    .and_then(Value::as_i64)
                    .filter(|&v| v > 0)
                    .unwrap_or(22);
                let day_credit = snap
                    .get("monthly_day_credit_milli")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                let supp = snap
                    .get("supplement_minor")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);

                let key = (emp_id, ym.clone());
                let prev_credit = if let Some(&c) = monthly_cum_credit.get(&key) {
                    c
                } else {
                    previously_billed_monthly_day_credit_milli(
                        db,
                        org_id,
                        contract_id,
                        project_id,
                        emp_id,
                        &ym,
                    )
                    .await?
                };
                let next_credit = prev_credit + day_credit;
                monthly_cum_credit.insert(key, next_credit);
                let base_before = crate::db::timesheets::round_div_half_away(
                    m_rate as i128 * prev_credit as i128,
                    (w_days * 1000) as i128,
                );
                let base_after = crate::db::timesheets::round_div_half_away(
                    m_rate as i128 * next_credit as i128,
                    (w_days * 1000) as i128,
                );
                let exact_marginal = (base_after - base_before) + supp;
                if let Some(obj) = item.as_object_mut() {
                    obj.insert("billable_amount_minor".to_string(), json!(exact_marginal));
                    obj.insert(
                        "billable_amount".to_string(),
                        json!(from_minor(exact_marginal, exp)),
                    );
                }
            }

            if let Some(obj) = item.as_object_mut() {
                obj.insert(
                    "employee_name".to_string(),
                    r.get("employee_name").cloned().unwrap_or_else(|| json!("")),
                );
                obj.insert("signature_waived".to_string(), json!(waived));
            }
            shaped_ts.push(item);
        }
    }

    // 2. Unbilled Milestones
    let ms_sql = r#"
        SELECT m.* FROM project_milestones m
        WHERE m.project_id = ? AND (m.contract_id = ? OR m.contract_id IS NULL)
          AND m.status != 'Billed' AND m.invoice_id IS NULL AND m.archived_at IS NULL
        ORDER BY m.id ASC
    "#;
    let ms_stmt = db.prepare(ms_sql).await?;
    let mut ms_rows = ms_stmt
        .query([
            LibsqlValue::Integer(project_id),
            LibsqlValue::Integer(contract_id),
        ])
        .await?;

    let mut shaped_ms = Vec::new();
    while let Some(row) = ms_rows.next().await? {
        let m = row_to_json(&row)?;
        let amt_m = m.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        shaped_ms.push(json!({
            "id": m.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
            "title": m.get("title").and_then(|v| v.as_str()).unwrap_or(""),
            "billing_percentage": m.get("billing_percentage").and_then(|v| v.as_f64()).unwrap_or(0.0),
            "amount_minor": amt_m,
            "amount": from_minor(amt_m, exp),
            "status": m.get("status").and_then(|v| v.as_str()).unwrap_or("Pending")
        }));
    }

    // 3. Unbilled SOV Items
    let ci_sql = "SELECT * FROM contract_items WHERE org_id = ? AND contract_id = ? AND archived_at IS NULL AND progress_percent > 0 ORDER BY sort_order ASC, id ASC";
    let ci_stmt = db.prepare(ci_sql).await?;
    let mut ci_rows = ci_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
        ])
        .await?;

    let mut shaped_ci = Vec::new();
    while let Some(row) = ci_rows.next().await? {
        let ci = row_to_json(&row)?;
        let tot_m = ci
            .get("total_amount_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let billed_m = ci
            .get("billed_amount_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let prog = ci
            .get("progress_percent")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let earned_m = (tot_m as f64 * prog / 100.0).round() as i64;
        let available_m = std::cmp::max(0, earned_m - billed_m);
        if available_m > 0 {
            let mut item = shape_contract_item(&ci, &currency);
            if let Some(obj) = item.as_object_mut() {
                obj.insert("available_billable_minor".to_string(), json!(available_m));
                obj.insert(
                    "available_billable".to_string(),
                    json!(from_minor(available_m, exp)),
                );
            }
            shaped_ci.push(item);
        }
    }

    let billed_to_date_minor = contract_billed_ex_vat_minor(db, org_id, contract_id).await?;
    let revised_value_minor = contract
        .get("revised_value_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let remaining_billable_minor = std::cmp::max(0, revised_value_minor - billed_to_date_minor);
    let lpo_cap_minor = contract.get("lpo_cap_minor").and_then(|v| v.as_i64());
    let lpo_cap_exceeded = lpo_cap_minor.is_some_and(|cap| billed_to_date_minor >= cap);

    let billing_blocked_reason: Option<String> = if project_status
        .eq_ignore_ascii_case("Pending contract")
        || contract_status.eq_ignore_ascii_case("DRAFT")
    {
        Some(
            "Contract is Draft / project is Pending contract. Record a signed contract or LPO/LOA authorization before billing."
                .to_string(),
        )
    } else if billing_category == "LUMP_SUM"
        && revised_value_minor > 0
        && billed_to_date_minor >= revised_value_minor
    {
        Some(
            "Contract has already been fully billed against its revised value; approve a variation before billing more."
                .to_string(),
        )
    } else {
        None
    };

    let filtered_ms = if billing_category == "LUMP_SUM" && lump_sum_source == "SOV" {
        Vec::new()
    } else {
        shaped_ms
    };
    let filtered_ci = if billing_category == "LUMP_SUM" && lump_sum_source == "MILESTONES" {
        Vec::new()
    } else {
        shaped_ci
    };

    Ok(json!({
        "contract": contract,
        "billing_category": billing_category,
        "lump_sum_billing_source": lump_sum_source,
        "billing_blocked_reason": billing_blocked_reason,
        "revised_value_minor": revised_value_minor,
        "remaining_billable_minor": remaining_billable_minor,
        "billed_to_date_minor": billed_to_date_minor,
        "billed_to_date": from_minor(billed_to_date_minor, exp),
        "lpo_cap_minor": lpo_cap_minor,
        "lpo_cap_exceeded": lpo_cap_exceeded,
        "unbilled_timesheets": shaped_ts,
        "unbilled_milestones": filtered_ms,
        "unbilled_sov_items": filtered_ci
    }))
}

pub async fn generate_contract_invoice(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    mut payload: GenerateContractInvoicePayload,
) -> Result<Value, AppError> {
    let dedup = |ids: Vec<i64>| -> Vec<i64> {
        let mut out = Vec::new();
        for id in ids {
            if !out.contains(&id) {
                out.push(id);
            }
        }
        out
    };
    payload.timesheet_ids = dedup(payload.timesheet_ids);
    payload.milestone_ids = dedup(payload.milestone_ids);
    payload.contract_item_ids = dedup(payload.contract_item_ids);

    let contract_id = payload
        .contract_id
        .ok_or_else(|| AppError::BadRequest("Contract ID required".to_string()))?;

    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;

    let (contract, project, billing_category) =
        validate_contract_for_invoice(&tx, org_id, contract_id, false).await?;
    let project_id = project.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
    let billed_before_minor = contract_billed_ex_vat_minor(&tx, org_id, contract_id).await?;
    if billing_category == "LUMP_SUM" {
        let revised_minor = contract
            .get("revised_value_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        if revised_minor > 0 && billed_before_minor >= revised_minor {
            return Err(AppError::Conflict(
                "Contract has already been fully billed against its revised lump-sum value."
                    .to_string(),
            ));
        }
    }

    if billing_category == "LUMP_SUM" {
        if !payload.timesheet_ids.is_empty() {
            return Err(AppError::Conflict(
                "Lump-sum contracts bill from milestones or SOV, not timesheets.".to_string(),
            ));
        }
        if !payload.milestone_ids.is_empty() && !payload.contract_item_ids.is_empty() {
            return Err(AppError::UnprocessableEntity(
                "Lump-sum contracts bill from one source only (milestones or SOV, not both)."
                    .to_string(),
            ));
        }
        let lump_sum_source = contract
            .get("lump_sum_billing_source")
            .and_then(|v| v.as_str())
            .unwrap_or("MILESTONES");
        if lump_sum_source == "MILESTONES" && !payload.contract_item_ids.is_empty() {
            return Err(AppError::Conflict(
                "This lump-sum contract bills from MILESTONES; SOV line billing is locked."
                    .to_string(),
            ));
        }
        if lump_sum_source == "SOV" && !payload.milestone_ids.is_empty() {
            return Err(AppError::Conflict(
                "This lump-sum contract bills from SOV; milestone billing is locked.".to_string(),
            ));
        }
    }

    let client_id = contract.get("client_id").and_then(|v| v.as_i64());
    let currency = contract
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("AED")
        .to_string();
    let exp = currency_exponent(Some(&currency));

    // 1. DUPLICATE BILLING PREVENTION
    if !payload.timesheet_ids.is_empty() {
        let placeholders = payload
            .timesheet_ids
            .iter()
            .map(|_| "?")
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT source_id FROM invoice_line_sources WHERE org_id = ? AND source_type = 'timesheet' AND source_id IN ({})",
            placeholders
        );
        let stmt = tx.prepare(&sql).await?;
        let mut args = vec![LibsqlValue::Integer(org_id)];
        for id in &payload.timesheet_ids {
            args.push(LibsqlValue::Integer(*id));
        }
        let mut rows = stmt.query(args).await?;
        let mut billed_ids = Vec::new();
        while let Some(row) = rows.next().await? {
            let r = row_to_json(&row)?;
            if let Some(sid) = r.get("source_id").and_then(|v| v.as_i64()) {
                billed_ids.push(sid.to_string());
            }
        }
        if !billed_ids.is_empty() {
            return Err(AppError::Conflict(format!(
                "Timesheet(s) {} already invoiced",
                billed_ids.join(", ")
            )));
        }
    }

    if !payload.milestone_ids.is_empty() {
        let placeholders = payload
            .milestone_ids
            .iter()
            .map(|_| "?")
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT source_id FROM invoice_line_sources WHERE org_id = ? AND source_type = 'milestone' AND source_id IN ({})",
            placeholders
        );
        let stmt = tx.prepare(&sql).await?;
        let mut args = vec![LibsqlValue::Integer(org_id)];
        for id in &payload.milestone_ids {
            args.push(LibsqlValue::Integer(*id));
        }
        let mut rows = stmt.query(args).await?;
        let mut billed_ids = Vec::new();
        while let Some(row) = rows.next().await? {
            let r = row_to_json(&row)?;
            if let Some(sid) = r.get("source_id").and_then(|v| v.as_i64()) {
                billed_ids.push(sid.to_string());
            }
        }
        if !billed_ids.is_empty() {
            return Err(AppError::Conflict(format!(
                "Milestone(s) {} already invoiced",
                billed_ids.join(", ")
            )));
        }
    }

    // 2. Build line items
    let mut items: Vec<Value> = Vec::new();
    let mut source_records: Vec<(&'static str, i64, i64)> = Vec::new();
    let mut subtotal_minor: i64 = 0;

    if !payload.timesheet_ids.is_empty() {
        let ts_cols = crate::db::timesheets::timesheet_columns(&tx).await?;
        let has_p3_ts_cols = ts_cols.contains("signature_waived_at");
        let placeholders = payload
            .timesheet_ids
            .iter()
            .map(|_| "?")
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT t.*, e.name as employee_name FROM timesheets t \
             JOIN employees e ON e.id = t.employee_id \
             WHERE t.org_id = ? AND t.archived_at IS NULL AND t.id IN ({}) \
             ORDER BY t.work_date ASC, t.id ASC",
            placeholders
        );
        let stmt = tx.prepare(&sql).await?;
        let mut args = vec![LibsqlValue::Integer(org_id)];
        for id in &payload.timesheet_ids {
            args.push(LibsqlValue::Integer(*id));
        }
        let mut rows = stmt.query(args).await?;
        let mut ts_list = Vec::new();
        while let Some(row) = rows.next().await? {
            let ts = row_to_json(&row)?;
            let id = ts.get("id").and_then(Value::as_i64).unwrap_or(0);
            if ts.get("invoice_id").is_some_and(|v| !v.is_null()) {
                return Err(AppError::Conflict(format!(
                    "Timesheet {id} has already been invoiced"
                )));
            }
            if ts.get("is_billable").and_then(Value::as_i64).unwrap_or(0) == 0 {
                return Err(AppError::UnprocessableEntity(format!(
                    "Timesheet {id} is non-billable"
                )));
            }
            if let Some(tcid) = ts.get("contract_id").and_then(Value::as_i64)
                && tcid != contract_id
            {
                return Err(AppError::UnprocessableEntity(format!(
                    "Timesheet {id} belongs to another contract"
                )));
            }
            if let Some(tpid) = ts.get("project_id").and_then(Value::as_i64)
                && tpid != project_id
            {
                return Err(AppError::UnprocessableEntity(format!(
                    "Timesheet {id} belongs to another project"
                )));
            }
            let authorized = if has_p3_ts_cols {
                timesheet_is_client_authorized(&ts)
            } else {
                ts.get("status").and_then(Value::as_str) == Some("APPROVED")
            };
            if !authorized {
                return Err(AppError::Conflict(format!(
                    "Timesheet {id} requires client sign-off or an admin signature waiver before invoicing."
                )));
            }
            ts_list.push(ts);
        }
        if ts_list.len() != payload.timesheet_ids.len() {
            return Err(AppError::ResourceNotFound);
        }

        if billing_category == "MONTHLY" && has_p3_ts_cols {
            // Group by (employee_id, YYYY-MM) preserving chronological order and applying exact integer monthly math.
            let mut group_order: Vec<(i64, String)> = Vec::new();
            let mut groups: std::collections::HashMap<(i64, String), Vec<Value>> =
                std::collections::HashMap::new();
            for ts in ts_list {
                let emp_id = ts.get("employee_id").and_then(Value::as_i64).unwrap_or(0);
                let wd = ts.get("work_date").and_then(Value::as_str).unwrap_or("");
                let ym: String = wd.chars().take(7).collect();
                let key = (emp_id, ym);
                if !groups.contains_key(&key) {
                    group_order.push(key.clone());
                }
                groups.entry(key).or_default().push(ts);
            }

            for key in group_order {
                let rows_in_group = groups.remove(&key).unwrap_or_default();
                let first = &rows_in_group[0];
                let emp_id = key.0;
                let ym = &key.1;
                let emp_name = first
                    .get("employee_name")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let snap0 = parse_ts_snapshot(first);
                let trade = snap0
                    .get("trade")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .or_else(|| first.get("trade").and_then(Value::as_str))
                    .unwrap_or("Crew");
                let m_rate = snap0
                    .get("normal_rate_minor")
                    .and_then(Value::as_i64)
                    .unwrap_or_else(|| {
                        first
                            .get("billing_rate_minor")
                            .and_then(Value::as_i64)
                            .unwrap_or(0)
                    });
                let w_days = snap0
                    .get("month_working_days")
                    .and_then(Value::as_i64)
                    .filter(|&v| v > 0)
                    .unwrap_or(22);

                let prev_credit = previously_billed_monthly_day_credit_milli(
                    &tx,
                    org_id,
                    contract_id,
                    project_id,
                    emp_id,
                    ym,
                )
                .await?;
                let mut cum_credit = prev_credit;
                let mut batch_credit_sum = 0_i64;
                let mut batch_supp_sum = 0_i64;
                let mut group_ts_ids = Vec::with_capacity(rows_in_group.len());

                for ts in &rows_in_group {
                    let tid = ts.get("id").and_then(Value::as_i64).unwrap_or(0);
                    let snap = parse_ts_snapshot(ts);
                    let credit = snap
                        .get("monthly_day_credit_milli")
                        .and_then(Value::as_i64)
                        .unwrap_or(0);
                    let supp = snap
                        .get("supplement_minor")
                        .and_then(Value::as_i64)
                        .unwrap_or(0);
                    let b_before = crate::db::timesheets::round_div_half_away(
                        m_rate as i128 * cum_credit as i128,
                        (w_days * 1000) as i128,
                    );
                    cum_credit += credit;
                    let b_after = crate::db::timesheets::round_div_half_away(
                        m_rate as i128 * cum_credit as i128,
                        (w_days * 1000) as i128,
                    );
                    let marginal = (b_after - b_before) + supp;
                    source_records.push(("timesheet", tid, marginal));
                    group_ts_ids.push(tid);
                    batch_credit_sum += credit;
                    batch_supp_sum += supp;
                }

                let group_base_before = crate::db::timesheets::round_div_half_away(
                    m_rate as i128 * prev_credit as i128,
                    (w_days * 1000) as i128,
                );
                let group_base_after = crate::db::timesheets::round_div_half_away(
                    m_rate as i128 * (prev_credit + batch_credit_sum) as i128,
                    (w_days * 1000) as i128,
                );
                let group_total_minor = (group_base_after - group_base_before) + batch_supp_sum;
                let eq_days = (batch_credit_sum as f64) / 1000.0;
                let desc = format!(
                    "Monthly Labor: {} ({}) - {} ({:.2}/{} working days @ {} {}/mo{})",
                    emp_name,
                    trade,
                    ym,
                    eq_days,
                    w_days,
                    currency,
                    from_minor(m_rate, exp),
                    if batch_supp_sum > 0 {
                        format!(
                            " + {} {} OT/Holiday/Extra",
                            currency,
                            from_minor(batch_supp_sum, exp)
                        )
                    } else {
                        String::new()
                    }
                );
                items.push(json!({
                    "description": desc,
                    "quantity": 1.0,
                    "unitPrice": from_minor(group_total_minor, exp),
                    "type": "standard",
                    "source_type": "timesheet",
                    "source_timesheet_ids": group_ts_ids
                }));
                subtotal_minor += group_total_minor;
            }
        } else {
            for ts in ts_list {
                let id = ts.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                let emp_name = ts
                    .get("employee_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let work_date = ts.get("work_date").and_then(|v| v.as_str()).unwrap_or("");
                let snap = parse_ts_snapshot(&ts);
                let hours = ts
                    .get("total_hours")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0);
                let rate_m = snap
                    .get("billing_rate_minor")
                    .and_then(Value::as_i64)
                    .or_else(|| ts.get("billing_rate_minor").and_then(Value::as_i64))
                    .unwrap_or(0);
                let bill_amt_m = snap
                    .get("billable_amount_minor")
                    .and_then(Value::as_i64)
                    .or_else(|| ts.get("billable_amount_minor").and_then(Value::as_i64))
                    .unwrap_or(0);
                let rate_dec = from_minor(rate_m, exp);
                let computed_line = line_total_minor("standard", hours, rate_dec, exp);
                let (line_qty, line_price_dec) =
                    if billing_category == "HOURLY" && computed_line == bill_amt_m {
                        (hours, rate_dec)
                    } else {
                        (1.0, from_minor(bill_amt_m, exp))
                    };
                let trade = snap
                    .get("trade")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .or_else(|| ts.get("trade").and_then(Value::as_str))
                    .unwrap_or("");
                let trade_label = if trade.is_empty() {
                    String::new()
                } else {
                    format!(" ({trade})")
                };
                let desc = format!(
                    "Labor: {}{} - {} ({} hrs @ {} {})",
                    emp_name, trade_label, work_date, hours, currency, rate_dec
                );

                items.push(json!({
                    "description": desc,
                    "quantity": line_qty,
                    "unitPrice": line_price_dec,
                    "type": "standard",
                    "source_type": "timesheet",
                    "source_id": id
                }));
                source_records.push(("timesheet", id, bill_amt_m));
                subtotal_minor += bill_amt_m;
            }
        }
    }

    if !payload.milestone_ids.is_empty() {
        let placeholders = payload
            .milestone_ids
            .iter()
            .map(|_| "?")
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT * FROM project_milestones WHERE project_id = ? AND archived_at IS NULL AND id IN ({})",
            placeholders
        );
        let stmt = tx.prepare(&sql).await?;
        let mut args = vec![LibsqlValue::Integer(project_id)];
        for id in &payload.milestone_ids {
            args.push(LibsqlValue::Integer(*id));
        }
        let mut rows = stmt.query(args).await?;
        while let Some(row) = rows.next().await? {
            let ms = row_to_json(&row)?;
            let id = ms.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
            let title = ms.get("title").and_then(|v| v.as_str()).unwrap_or("");
            let amt_m = ms.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
            let amt_dec = from_minor(amt_m, exp);

            items.push(json!({
                "description": format!("Milestone: {}", title),
                "quantity": 1.0,
                "unitPrice": amt_dec,
                "type": "standard",
                "source_type": "milestone",
                "source_id": id
            }));
            source_records.push(("milestone", id, amt_m));
            subtotal_minor += amt_m;
        }
    }

    if !payload.contract_item_ids.is_empty() {
        let placeholders = payload
            .contract_item_ids
            .iter()
            .map(|_| "?")
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT * FROM contract_items WHERE org_id = ? AND contract_id = ? AND archived_at IS NULL AND id IN ({})",
            placeholders
        );
        let stmt = tx.prepare(&sql).await?;
        let mut args = vec![
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
        ];
        for id in &payload.contract_item_ids {
            args.push(LibsqlValue::Integer(*id));
        }
        let mut rows = stmt.query(args).await?;
        while let Some(row) = rows.next().await? {
            let ci = row_to_json(&row)?;
            let ci_id = ci.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
            let tot_m = ci
                .get("total_amount_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let billed_m = ci
                .get("billed_amount_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let prog_override = payload
                .item_progress_percentages
                .get(&ci_id.to_string())
                .copied();
            let current_prog = prog_override.unwrap_or_else(|| {
                ci.get("progress_percent")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0)
            });
            let earned_m = (tot_m as f64 * current_prog / 100.0).round() as i64;
            let bill_m = std::cmp::max(0, earned_m - billed_m);
            if bill_m > 0 {
                let bill_dec = from_minor(bill_m, exp);
                let item_num = ci.get("item_number").and_then(|v| v.as_str()).unwrap_or("");
                let desc = ci.get("description").and_then(|v| v.as_str()).unwrap_or("");
                let full_desc = format!(
                    "Progress: {} {} (Progress: {}%)",
                    item_num, desc, current_prog
                )
                .trim()
                .to_string();

                items.push(json!({
                    "description": full_desc,
                    "quantity": 1.0,
                    "unitPrice": bill_dec,
                    "type": "standard",
                    "source_type": "sov_item",
                    "source_id": ci_id
                }));
                source_records.push(("sov_item", ci_id, bill_m));
                subtotal_minor += bill_m;
            }
        }
    }

    if items.is_empty() {
        return Err(AppError::BadRequest(
            "No billable items selected to generate invoice".to_string(),
        ));
    }

    let ret_pct = if payload.apply_retention {
        contract
            .get("retention_percent")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0)
    } else {
        0.0
    };
    let contract_tax_pct = contract
        .get("tax_percent")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let tax_pct = payload.tax_percent.unwrap_or(contract_tax_pct);

    let today_iso = Utc::now().date_naive().format("%Y-%m-%d").to_string();
    let issue_date = payload.issue_date.unwrap_or_else(|| today_iso.clone());
    let due_date = payload.due_date.unwrap_or_else(|| issue_date.clone());

    crate::db::contract_archives::require_active(&tx, org_id, "contracts", contract_id).await?;
    for item_id in &payload.contract_item_ids {
        crate::db::contract_archives::require_active(&tx, org_id, "items", *item_id).await?;
    }

    let mut recipient = contract
        .get("client_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let mut client_email = String::new();
    let mut client_address = String::new();

    if let Some(cid) = client_id
        && let Ok(Some(client)) = crate::db::clients::find_by_id(&tx, org_id, cid).await
    {
        if let Some(cname) = client.get("name").and_then(|v| v.as_str())
            && !cname.is_empty()
        {
            recipient = cname.to_string();
        }
        if let Some(cemail) = client.get("email").and_then(|v| v.as_str()) {
            client_email = cemail.to_string();
        }
        if let Some(caddr) = client.get("address").and_then(|v| v.as_str()) {
            client_address = caddr.to_string();
        }
    }

    let payment_terms = contract
        .get("payment_terms")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let contract_number = contract
        .get("contract_number")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let project_name = project
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let doc_payload = DocumentPayload {
        kind: "invoice".to_string(),
        client_id,
        project_id: Some(project_id),
        contract_id: Some(contract_id),
        recipient: if recipient.is_empty() {
            None
        } else {
            Some(recipient)
        },
        client_email,
        client_address,
        status: "draft".to_string(),
        issue_date: Some(issue_date),
        due_date: Some(due_date),
        notes: payload.notes.clone(),
        tax_percent: tax_pct,
        items_json: Value::Array(items.clone()),
        project: project_name,
        payment_terms,
        retention_percent: ret_pct,
        currency: Some(currency.clone()),
        meta_json: json!({
            "contract_id": contract_id,
            "contract_number": contract_number,
        }),
        skip_timesheet_source_sync: true,
        ..Default::default()
    };

    let saved_doc = save_document_with_opts(&tx, org_id, doc_payload, None, user_id, true).await?;
    let invoice_id = saved_doc.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
    let ref_code = saved_doc
        .get("reference")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let total_minor = saved_doc
        .get("total_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(subtotal_minor);

    // Insert invoice_line_sources
    let ils_sql = "INSERT INTO invoice_line_sources (org_id, invoice_id, line_index, source_type, source_id, amount_minor) VALUES (?, ?, ?, ?, ?, ?)";
    for (idx, (src_type, src_id, amt_m)) in source_records.iter().enumerate() {
        tx.execute(
            ils_sql,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(invoice_id),
                LibsqlValue::Integer(idx as i64),
                LibsqlValue::Text(src_type.to_string()),
                LibsqlValue::Integer(*src_id),
                LibsqlValue::Integer(*amt_m),
            ],
        )
        .await?;
    }

    // Update timesheets
    if !payload.timesheet_ids.is_empty() {
        let placeholders = payload
            .timesheet_ids
            .iter()
            .map(|_| "?")
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "UPDATE timesheets SET status = 'LOCKED', invoice_id = ?, billed_at = datetime('now'), updated_at = datetime('now') \
             WHERE org_id = ? AND invoice_id IS NULL AND archived_at IS NULL AND id IN ({})",
            placeholders
        );
        let mut args = vec![
            LibsqlValue::Integer(invoice_id),
            LibsqlValue::Integer(org_id),
        ];
        for id in &payload.timesheet_ids {
            args.push(LibsqlValue::Integer(*id));
        }
        let affected = tx.execute(&sql, args).await?;
        if affected != payload.timesheet_ids.len() as u64 {
            return Err(AppError::Conflict(
                "One or more timesheets were already invoiced concurrently".to_string(),
            ));
        }
    }

    // Update milestones
    if !payload.milestone_ids.is_empty() {
        let placeholders = payload
            .milestone_ids
            .iter()
            .map(|_| "?")
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "UPDATE project_milestones SET status = 'Billed', invoice_id = ? \
             WHERE project_id = ? AND invoice_id IS NULL AND archived_at IS NULL AND id IN ({})",
            placeholders
        );
        let mut args = vec![
            LibsqlValue::Integer(invoice_id),
            LibsqlValue::Integer(project_id),
        ];
        for id in &payload.milestone_ids {
            args.push(LibsqlValue::Integer(*id));
        }
        let affected = tx.execute(&sql, args).await?;
        if affected != payload.milestone_ids.len() as u64 {
            return Err(AppError::Conflict(
                "One or more milestones were already invoiced concurrently".to_string(),
            ));
        }
    }

    // Update contract items
    for ci_id in &payload.contract_item_ids {
        let prog_override = payload
            .item_progress_percentages
            .get(&ci_id.to_string())
            .copied();
        let ci_amt_m = source_records
            .iter()
            .find(|(st, sid, _)| *st == "sov_item" && sid == ci_id)
            .map(|(_, _, amt)| *amt)
            .unwrap_or(0);

        if let Some(current_prog) = prog_override {
            let sql = r#"
                UPDATE contract_items SET
                    billed_amount_minor = billed_amount_minor + ?,
                    progress_percent = ?,
                    status = CASE WHEN billed_amount_minor + ? >= total_amount_minor THEN 'BILLED' ELSE 'IN_PROGRESS' END
                WHERE org_id = ? AND id = ? AND archived_at IS NULL
            "#;
            tx.execute(
                sql,
                [
                    LibsqlValue::Integer(ci_amt_m),
                    LibsqlValue::Real(current_prog),
                    LibsqlValue::Integer(ci_amt_m),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(*ci_id),
                ],
            )
            .await?;
        } else {
            let sql = r#"
                UPDATE contract_items SET
                    billed_amount_minor = billed_amount_minor + ?,
                    status = CASE WHEN billed_amount_minor + ? >= total_amount_minor THEN 'BILLED' ELSE 'IN_PROGRESS' END
                WHERE org_id = ? AND id = ? AND archived_at IS NULL
            "#;
            tx.execute(
                sql,
                [
                    LibsqlValue::Integer(ci_amt_m),
                    LibsqlValue::Integer(ci_amt_m),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(*ci_id),
                ],
            )
            .await?;
        }
    }
    emit_event(
        &tx,
        org_id,
        "invoice.contract_billed",
        "documents",
        invoice_id,
        Some(&json!({
            "contract_id": contract_id,
            "reference": ref_code,
            "total_minor": total_minor,
            "items_count": items.len()
        })),
        Some(user_id),
    )
    .await?;

    tx.commit().await?;

    let mut doc = find_by_id_with_client(db, org_id, invoice_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;

    if let Some(cap) = contract.get("lpo_cap_minor").and_then(|v| v.as_i64())
        && cap > 0
    {
        let billed_after_minor = billed_before_minor + subtotal_minor;
        let warn_threshold = (cap * 80) / 100;
        if billed_after_minor >= warn_threshold {
            let cap_warning = json!({
                "lpo_cap_minor": cap,
                "billed_to_date_minor": billed_after_minor,
                "exceeded": billed_after_minor > cap,
                "message": if billed_after_minor > cap {
                    format!(
                        "Billed total ({} {}) exceeds LPO cap ({} {}).",
                        currency,
                        from_minor(billed_after_minor, exp),
                        currency,
                        from_minor(cap, exp)
                    )
                } else {
                    format!(
                        "Billed total ({} {}) is approaching LPO cap ({} {}).",
                        currency,
                        from_minor(billed_after_minor, exp),
                        currency,
                        from_minor(cap, exp)
                    )
                }
            });
            if let Some(obj) = doc.as_object_mut() {
                obj.insert("cap_warning".to_string(), cap_warning);
            }
        }
    }

    Ok(doc)
}

fn shape_trade_rate(row: &Value, contract_currency: &str) -> Value {
    let currency = row
        .get("currency")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(contract_currency);
    let exp = currency_exponent(Some(currency));
    let normal_m = row
        .get("normal_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let ot_m = row
        .get("overtime_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let hol_m = row
        .get("holiday_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let hol_ot_m = row
        .get("holiday_ot_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let extra_m = row
        .get("extra_day_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);

    json!({
        "id": row.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
        "org_id": row.get("org_id").and_then(|v| v.as_i64()).unwrap_or(0),
        "contract_id": row.get("contract_id").and_then(|v| v.as_i64()).unwrap_or(0),
        "trade": row.get("trade").and_then(|v| v.as_str()).unwrap_or(""),
        "billing_unit": row.get("billing_unit").and_then(|v| v.as_str()).unwrap_or("HOURLY"),
        "normal_rate_minor": normal_m,
        "normal_rate": from_minor(normal_m, exp),
        "overtime_rate_minor": ot_m,
        "overtime_rate": from_minor(ot_m, exp),
        "holiday_rate_minor": hol_m,
        "holiday_rate": from_minor(hol_m, exp),
        "holiday_ot_rate_minor": hol_ot_m,
        "holiday_ot_rate": from_minor(hol_ot_m, exp),
        "extra_day_rate_minor": extra_m,
        "extra_day_rate": from_minor(extra_m, exp),
        "minimum_hours_milli": row.get("minimum_hours_milli").and_then(|v| v.as_i64()).unwrap_or(0),
        "standard_hours_per_day_milli": row.get("standard_hours_per_day_milli").and_then(|v| v.as_i64()).unwrap_or(8000),
        "part_day_rule": row.get("part_day_rule").and_then(|v| v.as_str()).unwrap_or("PRO_RATA_HOURS"),
        "half_day_threshold_milli": row.get("half_day_threshold_milli").and_then(|v| v.as_i64()).unwrap_or(4000),
        "currency": currency,
        "archived_at": row.get("archived_at"),
        "created_at": row.get("created_at").and_then(|v| v.as_str()).unwrap_or(""),
        "updated_at": row.get("updated_at").and_then(|v| v.as_str()).unwrap_or(""),
    })
}

pub async fn list_trade_rates(
    db: &Connection,
    org_id: i64,
    contract_id: i64,
) -> Result<Vec<Value>, AppError> {
    let contract = verify_child(db, org_id, "contracts", contract_id).await?;
    let currency = contract
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("AED");
    let stmt = db
        .prepare(
            "SELECT * FROM contract_trade_rates
             WHERE org_id = ? AND contract_id = ? AND archived_at IS NULL
             ORDER BY trade ASC, id ASC",
        )
        .await?;
    let mut rows = stmt.query([org_id, contract_id]).await?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        out.push(shape_trade_rate(&r, currency));
    }
    while rows.next().await?.is_some() {}
    Ok(out)
}

pub async fn save_trade_rate_conn(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    contract_id: i64,
    contract_currency: &str,
    payload: TradeRatePayload,
    rate_id: Option<i64>,
) -> Result<Value, AppError> {
    let trade = payload.trade.trim().to_string();
    if trade.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Trade name is required".to_string(),
        ));
    }
    let billing_unit = payload.billing_unit.trim().to_ascii_uppercase();
    if !matches!(billing_unit.as_str(), "HOURLY" | "DAILY" | "MONTHLY") {
        return Err(AppError::UnprocessableEntity(
            "billing_unit must be HOURLY, DAILY, or MONTHLY".to_string(),
        ));
    }
    if payload.normal_rate_minor < 0
        || payload.overtime_rate_minor < 0
        || payload.holiday_rate_minor < 0
        || payload.holiday_ot_rate_minor < 0
        || payload.extra_day_rate_minor < 0
        || payload.minimum_hours_milli < 0
    {
        return Err(AppError::UnprocessableEntity(
            "Trade rates and minimum hours cannot be negative".to_string(),
        ));
    }
    let std_hours = payload.standard_hours_per_day_milli.unwrap_or(8000);
    if std_hours <= 0 {
        return Err(AppError::UnprocessableEntity(
            "Standard hours per day must be positive".to_string(),
        ));
    }
    let part_day_rule = payload
        .part_day_rule
        .unwrap_or_else(|| "PRO_RATA_HOURS".to_string())
        .trim()
        .to_ascii_uppercase();
    if !matches!(
        part_day_rule.as_str(),
        "PRO_RATA_HOURS" | "HALF_OR_FULL_DAY" | "FULL_DAY_MINIMUM"
    ) {
        return Err(AppError::UnprocessableEntity(
            "Invalid part_day_rule".to_string(),
        ));
    }
    let half_threshold = payload.half_day_threshold_milli.unwrap_or(4000);
    let currency = payload
        .currency
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(contract_currency)
        .to_string();

    let final_id = if let Some(rid) = rate_id {
        let existing = verify_child(db, org_id, "contract_trade_rates", rid).await?;
        if existing.get("contract_id").and_then(|v| v.as_i64()) != Some(contract_id) {
            return Err(AppError::ResourceNotFound);
        }
        db.execute(
            "UPDATE contract_trade_rates SET
                trade = ?, billing_unit = ?, normal_rate_minor = ?, overtime_rate_minor = ?,
                holiday_rate_minor = ?, holiday_ot_rate_minor = ?, extra_day_rate_minor = ?,
                minimum_hours_milli = ?, standard_hours_per_day_milli = ?, part_day_rule = ?,
                half_day_threshold_milli = ?, currency = ?, updated_at = datetime('now')
             WHERE org_id = ? AND contract_id = ? AND id = ?",
            [
                LibsqlValue::Text(trade.clone()),
                LibsqlValue::Text(billing_unit.clone()),
                LibsqlValue::Integer(payload.normal_rate_minor),
                LibsqlValue::Integer(payload.overtime_rate_minor),
                LibsqlValue::Integer(payload.holiday_rate_minor),
                LibsqlValue::Integer(payload.holiday_ot_rate_minor),
                LibsqlValue::Integer(payload.extra_day_rate_minor),
                LibsqlValue::Integer(payload.minimum_hours_milli),
                LibsqlValue::Integer(std_hours),
                LibsqlValue::Text(part_day_rule),
                LibsqlValue::Integer(half_threshold),
                LibsqlValue::Text(currency.clone()),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(contract_id),
                LibsqlValue::Integer(rid),
            ],
        )
        .await?;
        emit_event(
            db,
            org_id,
            "contract_trade_rate.updated",
            "contract_trade_rates",
            rid,
            Some(&json!({
                "contract_id": contract_id,
                "trade": trade,
                "normal_rate_minor": payload.normal_rate_minor,
            })),
            Some(user_id),
        )
        .await?;
        rid
    } else {
        db.execute(
            "INSERT INTO contract_trade_rates (
                org_id, contract_id, trade, billing_unit, normal_rate_minor,
                overtime_rate_minor, holiday_rate_minor, holiday_ot_rate_minor,
                extra_day_rate_minor, minimum_hours_milli, standard_hours_per_day_milli,
                part_day_rule, half_day_threshold_milli, currency
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(contract_id),
                LibsqlValue::Text(trade.clone()),
                LibsqlValue::Text(billing_unit),
                LibsqlValue::Integer(payload.normal_rate_minor),
                LibsqlValue::Integer(payload.overtime_rate_minor),
                LibsqlValue::Integer(payload.holiday_rate_minor),
                LibsqlValue::Integer(payload.holiday_ot_rate_minor),
                LibsqlValue::Integer(payload.extra_day_rate_minor),
                LibsqlValue::Integer(payload.minimum_hours_milli),
                LibsqlValue::Integer(std_hours),
                LibsqlValue::Text(part_day_rule),
                LibsqlValue::Integer(half_threshold),
                LibsqlValue::Text(currency.clone()),
            ],
        )
        .await?;
        let rid = db.last_insert_rowid();
        emit_event(
            db,
            org_id,
            "contract_trade_rate.created",
            "contract_trade_rates",
            rid,
            Some(&json!({
                "contract_id": contract_id,
                "trade": trade,
                "normal_rate_minor": payload.normal_rate_minor,
            })),
            Some(user_id),
        )
        .await?;
        rid
    };

    let row = verify_child(db, org_id, "contract_trade_rates", final_id).await?;
    Ok(shape_trade_rate(&row, &currency))
}

pub async fn save_trade_rate(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    contract_id: i64,
    payload: TradeRatePayload,
    rate_id: Option<i64>,
) -> Result<Value, AppError> {
    crate::db::contract_archives::require_active(db, org_id, "contracts", contract_id).await?;
    let contract = verify_child(db, org_id, "contracts", contract_id).await?;
    let currency = contract
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("AED")
        .to_string();
    save_trade_rate_conn(
        db,
        org_id,
        user_id,
        contract_id,
        &currency,
        payload,
        rate_id,
    )
    .await
}

pub async fn delete_trade_rate(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    contract_id: i64,
    rate_id: i64,
) -> Result<(), AppError> {
    crate::db::contract_archives::require_active(db, org_id, "contracts", contract_id).await?;
    let existing = verify_child(db, org_id, "contract_trade_rates", rate_id).await?;
    if existing.get("contract_id").and_then(|v| v.as_i64()) != Some(contract_id) {
        return Err(AppError::ResourceNotFound);
    }
    db.execute(
        "UPDATE contract_trade_rates SET archived_at = datetime('now'), updated_at = datetime('now')
         WHERE org_id = ? AND contract_id = ? AND id = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
            LibsqlValue::Integer(rate_id),
        ],
    )
    .await?;
    emit_event(
        db,
        org_id,
        "contract_trade_rate.archived",
        "contract_trade_rates",
        rate_id,
        Some(&json!({ "contract_id": contract_id })),
        Some(user_id),
    )
    .await?;
    Ok(())
}
