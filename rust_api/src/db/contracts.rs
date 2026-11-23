use std::collections::HashMap;

use chrono::Utc;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::db::documents::{
    claim_reference, currency_exponent, find_by_id_with_client, from_minor,
};
use crate::db::timesheets::shape_timesheet;
use crate::db::{emit_event, row_to_json};
use crate::error::AppError;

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
    pub notes: String,
    #[serde(default)]
    pub meta_json: Value,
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

    json!({
        "id": row.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
        "org_id": row.get("org_id").and_then(|v| v.as_i64()).unwrap_or(0),
        "project_id": row.get("project_id").and_then(|v| v.as_i64()).unwrap_or(0),
        "client_id": row.get("client_id"),
        "contract_number": row.get("contract_number").and_then(|v| v.as_str()).unwrap_or(""),
        "title": row.get("title").and_then(|v| v.as_str()).unwrap_or(""),
        "contract_type": row.get("contract_type").and_then(|v| v.as_str()).unwrap_or("CLIENT"),
        "billing_model": row.get("billing_model").and_then(|v| v.as_str()).unwrap_or("FIXED_PRICE"),
        "original_value_minor": orig_minor,
        "original_value": from_minor(orig_minor, exp),
        "revised_value_minor": revised_minor,
        "revised_value": from_minor(revised_minor, exp),
        "approved_change_orders_minor": approved_change_orders_minor,
        "approved_change_orders": from_minor(approved_change_orders_minor, exp),
        "currency": currency,
        "retention_percent": row.get("retention_percent").and_then(|v| v.as_f64()).unwrap_or(0.0),
        "status": row.get("status").and_then(|v| v.as_str()).unwrap_or("ACTIVE"),
        "start_date": row.get("start_date").and_then(|v| v.as_str()).unwrap_or(""),
        "end_date": row.get("end_date").and_then(|v| v.as_str()),
        "payment_terms": row.get("payment_terms").and_then(|v| v.as_str()).unwrap_or(""),
        "billing_frequency": row.get("billing_frequency").and_then(|v| v.as_str()).unwrap_or("MONTHLY"),
        "notes": row.get("notes").and_then(|v| v.as_str()).unwrap_or(""),
        "meta_json": meta,
        "created_at": row.get("created_at").and_then(|v| v.as_str()).unwrap_or(""),
        "updated_at": row.get("updated_at").and_then(|v| v.as_str()).unwrap_or(""),
        "project_name": row.get("project_name").and_then(|v| v.as_str()).unwrap_or(""),
        "client_name": row.get("client_name").and_then(|v| v.as_str()).unwrap_or("")
    })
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
            (SELECT COALESCE(SUM(amount_minor), 0) FROM contract_change_orders WHERE contract_id = c.id AND status = 'APPROVED') as approved_co_minor,
            p.name as project_name,
            cl.name as client_name
        FROM contracts c
        JOIN projects p ON p.id = c.project_id
        LEFT JOIN clients cl ON cl.id = c.client_id
        WHERE c.org_id = ?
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
            (SELECT COALESCE(SUM(amount_minor), 0) FROM contract_change_orders WHERE contract_id = c.id AND status = 'APPROVED') as approved_co_minor,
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
    // Verify project belongs to org_id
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

    let final_id = match contract_id {
        None => {
            let ins_sql = r#"
                INSERT INTO contracts (
                    org_id, project_id, client_id, contract_number, title,
                    contract_type, billing_model, original_value_minor, revised_value_minor,
                    currency, retention_percent, status, start_date, end_date,
                    payment_terms, billing_frequency, notes, meta_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#;
            let stmt = db.prepare(ins_sql).await?;
            stmt.query([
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
            ])
            .await?;

            let id_stmt = db.prepare("SELECT last_insert_rowid() AS id").await?;
            let mut id_rows = id_stmt.query(()).await?;
            let row = id_rows.next().await?.ok_or_else(|| {
                AppError::Internal("Failed to retrieve contract insert id".to_string())
            })?;
            let id = row.get::<i64>(0)?;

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
            // Verify existing
            let check_stmt = db
                .prepare("SELECT 1 FROM contracts WHERE org_id = ? AND id = ?")
                .await?;
            let mut check_rows = check_stmt
                .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(cid)])
                .await?;
            if check_rows.next().await?.is_none() {
                return Err(AppError::ResourceNotFound);
            }

            let co_stmt = db
                .prepare("SELECT COALESCE(SUM(amount_minor), 0) as co_sum FROM contract_change_orders WHERE org_id = ? AND contract_id = ? AND status = 'APPROVED'")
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

            let upd_sql = r#"
                UPDATE contracts SET
                    project_id=?, client_id=?, contract_number=?, title=?,
                    contract_type=?, billing_model=?, original_value_minor=?, revised_value_minor=?,
                    currency=?, retention_percent=?, status=?, start_date=?, end_date=?,
                    payment_terms=?, billing_frequency=?, notes=?, meta_json=?, updated_at=(datetime('now'))
                WHERE org_id=? AND id=?
            "#;
            let stmt = db.prepare(upd_sql).await?;
            stmt.query([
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
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(cid),
            ])
            .await?;

            emit_event(
                db,
                org_id,
                "contract.updated",
                "contracts",
                cid,
                Some(&json!({
                    "project_id": payload.project_id,
                    "contract_number": contract_num,
                    "billing_model": payload.billing_model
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
    let check_stmt = db
        .prepare("SELECT 1 FROM contracts WHERE org_id = ? AND id = ?")
        .await?;
    let mut check_rows = check_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
        ])
        .await?;
    if check_rows.next().await?.is_none() {
        return Err(AppError::ResourceNotFound);
    }

    let inv_stmt = db
        .prepare("SELECT COUNT(*) as cnt FROM documents WHERE org_id = ? AND contract_id = ? AND status != 'void'")
        .await?;
    let mut inv_rows = inv_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
        ])
        .await?;
    if let Some(row) = inv_rows.next().await? {
        let r = row_to_json(&row)?;
        let cnt = r.get("cnt").and_then(|v| v.as_i64()).unwrap_or(0);
        if cnt > 0 {
            return Err(AppError::Conflict(
                "Cannot delete contract with active billed invoices".to_string(),
            ));
        }
    }

    let del_items = db
        .prepare("DELETE FROM contract_items WHERE org_id = ? AND contract_id = ?")
        .await?;
    del_items
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
        ])
        .await?;

    let del_cos = db
        .prepare("DELETE FROM contract_change_orders WHERE org_id = ? AND contract_id = ?")
        .await?;
    del_cos
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
        ])
        .await?;

    let del_c = db
        .prepare("DELETE FROM contracts WHERE org_id = ? AND id = ?")
        .await?;
    del_c
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
        ])
        .await?;

    emit_event(
        db,
        org_id,
        "contract.deleted",
        "contracts",
        contract_id,
        None,
        Some(user_id),
    )
    .await?;

    Ok(())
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
        .prepare("SELECT * FROM contract_items WHERE org_id = ? AND contract_id = ? ORDER BY sort_order ASC, id ASC")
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
            let stmt = db.prepare(ins_sql).await?;
            stmt.query([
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
            ])
            .await?;

            let id_stmt = db.prepare("SELECT last_insert_rowid() AS id").await?;
            let mut id_rows = id_stmt.query(()).await?;
            let row = id_rows.next().await?.ok_or_else(|| {
                AppError::Internal("Failed to retrieve contract_item insert id".to_string())
            })?;
            let id = row.get::<i64>(0)?;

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
            if check_rows.next().await?.is_none() {
                return Err(AppError::ResourceNotFound);
            }

            let upd_sql = r#"
                UPDATE contract_items SET
                    item_number=?, description=?, item_type=?, unit_of_measure=?,
                    quantity=?, unit_rate_minor=?, total_amount_minor=?,
                    progress_percent=?, retention_applicable=?, status=?, sort_order=?
                WHERE org_id=? AND id=?
            "#;
            let stmt = db.prepare(upd_sql).await?;
            stmt.query([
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
            ])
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
    let check_stmt = db
        .prepare("SELECT billed_amount_minor FROM contract_items WHERE org_id = ? AND id = ?")
        .await?;
    let mut check_rows = check_stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(item_id)])
        .await?;
    let billed_m = match check_rows.next().await? {
        Some(row) => {
            let r = row_to_json(&row)?;
            r.get("billed_amount_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0)
        }
        None => return Err(AppError::ResourceNotFound),
    };

    if billed_m > 0 {
        return Err(AppError::Conflict(
            "Cannot delete contract item that has already been billed".to_string(),
        ));
    }

    let del_stmt = db
        .prepare("DELETE FROM contract_items WHERE org_id = ? AND id = ?")
        .await?;
    del_stmt
        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(item_id)])
        .await?;

    emit_event(
        db,
        org_id,
        "contract_item.deleted",
        "contract_items",
        item_id,
        None,
        Some(user_id),
    )
    .await?;

    Ok(())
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
}

pub fn shape_change_order(row: &Value, currency: &str) -> Value {
    let exp = currency_exponent(Some(currency));
    let amt_m = row
        .get("amount_minor")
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
        .prepare("SELECT * FROM contract_change_orders WHERE org_id = ? AND contract_id = ? ORDER BY id DESC")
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
        list.push(shape_change_order(&r, &currency));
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
) -> Result<Value, AppError> {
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

    let mut dup_sql = "SELECT id FROM contract_change_orders WHERE org_id = ? AND contract_id = ? AND change_order_number = ? COLLATE NOCASE".to_string();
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
                    amount_minor, time_extension_days, status, requested_date,
                    effective_date, meta_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
                    LibsqlValue::Integer(payload.time_extension_days),
                    LibsqlValue::Text(payload.status.clone()),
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
                    "amount_minor": payload.amount_minor
                })),
                Some(user_id),
            )
            .await?;

            coid
        }
        Some(coid) => {
            let check_stmt = db
                .prepare("SELECT status FROM contract_change_orders WHERE org_id = ? AND id = ?")
                .await?;
            let mut check_rows = check_stmt
                .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(coid)])
                .await?;
            let curr_status = match check_rows.next().await? {
                Some(row) => {
                    let cr = row_to_json(&row)?;
                    cr.get("status")
                        .and_then(|v| v.as_str())
                        .unwrap_or("DRAFT")
                        .to_string()
                }
                None => {
                    return Err(AppError::CustomNotFound(
                        "Change order not found".to_string(),
                    ));
                }
            };

            if curr_status == "APPROVED" || curr_status == "CANCELLED" {
                return Err(AppError::BadRequest(format!(
                    "Change order with status {} cannot be modified directly",
                    curr_status
                )));
            }

            let update_sql = r#"
                UPDATE contract_change_orders SET
                    change_order_number = ?, title = ?, description = ?, amount_minor = ?,
                    time_extension_days = ?, status = ?, requested_date = ?, effective_date = ?,
                    meta_json = ?, updated_at = datetime('now')
                WHERE org_id = ? AND id = ?
            "#;
            let upd_stmt = db.prepare(update_sql).await?;
            upd_stmt
                .query([
                    LibsqlValue::Text(co_num.clone()),
                    LibsqlValue::Text(payload.title.clone()),
                    LibsqlValue::Text(payload.description.clone()),
                    LibsqlValue::Integer(payload.amount_minor),
                    LibsqlValue::Integer(payload.time_extension_days),
                    LibsqlValue::Text(payload.status.clone()),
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
                    "amount_minor": payload.amount_minor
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
    Ok(shape_change_order(&r, &currency))
}

pub async fn update_change_order_status(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    change_order_id: i64,
    new_status: &str,
) -> Result<Value, AppError> {
    let co_stmt = db
        .prepare("SELECT * FROM contract_change_orders WHERE org_id = ? AND id = ?")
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

    let contract_id = co.get("contract_id").and_then(|v| v.as_i64()).unwrap_or(0);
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

    let curr_status = co.get("status").and_then(|v| v.as_str()).unwrap_or("DRAFT");
    if curr_status == new_status {
        return Ok(shape_change_order(&co, &currency));
    }

    let is_valid = match curr_status {
        "DRAFT" => matches!(new_status, "SUBMITTED" | "APPROVED" | "CANCELLED"),
        "SUBMITTED" => matches!(new_status, "APPROVED" | "REJECTED" | "CANCELLED"),
        "REJECTED" => matches!(new_status, "DRAFT" | "CANCELLED"),
        "APPROVED" => new_status == "CANCELLED",
        _ => false,
    };

    if !is_valid {
        return Err(AppError::BadRequest(format!(
            "Cannot transition change order from {} to {}",
            curr_status, new_status
        )));
    }

    let today_iso = Utc::now().date_naive().format("%Y-%m-%d").to_string();
    let (event_name, update_sql, update_args) = match new_status {
        "APPROVED" => (
            "change_order.approved",
            "UPDATE contract_change_orders SET status = 'APPROVED', approved_date = ?, approved_by_user_id = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
            vec![
                LibsqlValue::Text(today_iso),
                LibsqlValue::Integer(user_id),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(change_order_id),
            ],
        ),
        "REJECTED" => (
            "change_order.rejected",
            "UPDATE contract_change_orders SET status = 'REJECTED', updated_at = datetime('now') WHERE org_id = ? AND id = ?",
            vec![
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(change_order_id),
            ],
        ),
        "CANCELLED" => (
            "change_order.cancelled",
            "UPDATE contract_change_orders SET status = 'CANCELLED', updated_at = datetime('now') WHERE org_id = ? AND id = ?",
            vec![
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(change_order_id),
            ],
        ),
        _ => (
            "change_order.updated",
            "UPDATE contract_change_orders SET status = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
            vec![
                LibsqlValue::Text(new_status.to_string()),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(change_order_id),
            ],
        ),
    };

    let upd_stmt = db.prepare(update_sql).await?;
    upd_stmt.query(update_args).await?;

    // Update revised_value_minor on contracts
    let contract_upd = r#"
        UPDATE contracts SET
            revised_value_minor = original_value_minor + (
                SELECT COALESCE(SUM(amount_minor), 0) FROM contract_change_orders
                WHERE contract_id = ? AND (
                    (id != ? AND status = 'APPROVED') OR
                    (id = ? AND ? = 'APPROVED')
                )
            ),
            updated_at = datetime('now')
        WHERE org_id = ? AND id = ?
    "#;
    let cu_stmt = db.prepare(contract_upd).await?;
    cu_stmt
        .query([
            LibsqlValue::Integer(contract_id),
            LibsqlValue::Integer(change_order_id),
            LibsqlValue::Integer(change_order_id),
            LibsqlValue::Text(new_status.to_string()),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
        ])
        .await?;

    emit_event(
        db,
        org_id,
        event_name,
        "contract_change_orders",
        change_order_id,
        Some(&json!({
            "contract_id": contract_id,
            "new_status": new_status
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
    Ok(shape_change_order(&r, &currency))
}

pub async fn delete_change_order(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    change_order_id: i64,
) -> Result<(), AppError> {
    let check_stmt = db
        .prepare("SELECT status FROM contract_change_orders WHERE org_id = ? AND id = ?")
        .await?;
    let mut check_rows = check_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(change_order_id),
        ])
        .await?;
    let status = match check_rows.next().await? {
        Some(row) => {
            let cr = row_to_json(&row)?;
            cr.get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("DRAFT")
                .to_string()
        }
        None => {
            return Err(AppError::CustomNotFound(
                "Change order not found".to_string(),
            ));
        }
    };

    if status == "APPROVED" {
        return Err(AppError::BadRequest(
            "Approved change orders cannot be deleted. Transition to CANCELLED instead."
                .to_string(),
        ));
    }

    let del_stmt = db
        .prepare("DELETE FROM contract_change_orders WHERE org_id = ? AND id = ?")
        .await?;
    del_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(change_order_id),
        ])
        .await?;

    emit_event(
        db,
        org_id,
        "change_order.deleted",
        "contract_change_orders",
        change_order_id,
        None,
        Some(user_id),
    )
    .await?;

    Ok(())
}

pub async fn get_unbilled_work(
    db: &Connection,
    org_id: i64,
    contract_id: i64,
) -> Result<Value, AppError> {
    let contract = get_contract(db, org_id, contract_id)
        .await?
        .ok_or_else(|| AppError::CustomNotFound("Contract not found".to_string()))?;

    let project_id = contract
        .get("project_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let currency = contract
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("₹")
        .to_string();
    let exp = currency_exponent(Some(&currency));

    // 1. Unbilled Timesheets
    let ts_sql = r#"
        SELECT t.*, e.name as employee_name
        FROM timesheets t
        JOIN employees e ON e.id = t.employee_id
        WHERE t.org_id = ? AND (t.contract_id = ? OR (t.contract_id IS NULL AND t.project_id = ?))
          AND t.status = 'APPROVED' AND t.invoice_id IS NULL AND t.is_billable = 1
        ORDER BY t.work_date ASC
    "#;
    let ts_stmt = db.prepare(ts_sql).await?;
    let mut ts_rows = ts_stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(contract_id),
            LibsqlValue::Integer(project_id),
        ])
        .await?;

    let mut shaped_ts = Vec::new();
    while let Some(row) = ts_rows.next().await? {
        let r = row_to_json(&row)?;
        let mut item = shape_timesheet(r.clone(), true);
        if let Some(obj) = item.as_object_mut() {
            obj.insert(
                "employee_name".to_string(),
                r.get("employee_name").cloned().unwrap_or_else(|| json!("")),
            );
        }
        shaped_ts.push(item);
    }

    // 2. Unbilled Milestones
    let ms_sql = r#"
        SELECT m.* FROM project_milestones m
        WHERE m.project_id = ? AND (m.contract_id = ? OR m.contract_id IS NULL)
          AND m.status != 'Billed' AND m.invoice_id IS NULL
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
    let ci_sql = "SELECT * FROM contract_items WHERE org_id = ? AND contract_id = ? AND progress_percent > 0 ORDER BY sort_order ASC, id ASC";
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

    Ok(json!({
        "contract": contract,
        "unbilled_timesheets": shaped_ts,
        "unbilled_milestones": shaped_ms,
        "unbilled_sov_items": shaped_ci
    }))
}

pub async fn generate_contract_invoice(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payload: GenerateContractInvoicePayload,
) -> Result<Value, AppError> {
    let contract_id = payload
        .contract_id
        .ok_or_else(|| AppError::BadRequest("Contract ID required".to_string()))?;

    let contract = get_contract(db, org_id, contract_id)
        .await?
        .ok_or_else(|| AppError::CustomNotFound("Contract not found".to_string()))?;

    let project_id = contract
        .get("project_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let client_id = contract.get("client_id").and_then(|v| v.as_i64());
    let currency = contract
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("₹")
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
        let stmt = db.prepare(&sql).await?;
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
        let stmt = db.prepare(&sql).await?;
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
        let placeholders = payload
            .timesheet_ids
            .iter()
            .map(|_| "?")
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT t.*, e.name as employee_name FROM timesheets t \
             JOIN employees e ON e.id = t.employee_id \
             WHERE t.org_id = ? AND t.id IN ({})",
            placeholders
        );
        let stmt = db.prepare(&sql).await?;
        let mut args = vec![LibsqlValue::Integer(org_id)];
        for id in &payload.timesheet_ids {
            args.push(LibsqlValue::Integer(*id));
        }
        let mut rows = stmt.query(args).await?;
        while let Some(row) = rows.next().await? {
            let ts = row_to_json(&row)?;
            let id = ts.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
            let emp_name = ts
                .get("employee_name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let work_date = ts.get("work_date").and_then(|v| v.as_str()).unwrap_or("");
            let hours = ts
                .get("total_hours")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let rate_m = ts
                .get("billing_rate_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let bill_amt_m = ts
                .get("billable_amount_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let rate_dec = from_minor(rate_m, exp);
            let desc = format!(
                "Labor: {} - {} ({} hrs @ {}{:.2})",
                emp_name, work_date, hours, currency, rate_dec
            );

            items.push(json!({
                "description": desc,
                "quantity": hours,
                "unitPrice": rate_dec,
                "type": "standard",
                "source_type": "timesheet",
                "source_id": id
            }));
            source_records.push(("timesheet", id, bill_amt_m));
            subtotal_minor += bill_amt_m;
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
            "SELECT * FROM project_milestones WHERE project_id = ? AND id IN ({})",
            placeholders
        );
        let stmt = db.prepare(&sql).await?;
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
            "SELECT * FROM contract_items WHERE org_id = ? AND contract_id = ? AND id IN ({})",
            placeholders
        );
        let stmt = db.prepare(&sql).await?;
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
    let ret_amt_minor = (subtotal_minor as f64 * ret_pct / 100.0).round() as i64;
    let total_minor = subtotal_minor;
    let total_dec = from_minor(total_minor, exp);
    let ret_amt_dec = from_minor(ret_amt_minor, exp);
    let balance_due_minor = total_minor - ret_amt_minor;
    let balance_due_dec = from_minor(balance_due_minor, exp);

    let today_iso = Utc::now().date_naive().format("%Y-%m-%d").to_string();
    let issue_date = payload.issue_date.unwrap_or_else(|| today_iso.clone());
    let due_date = payload.due_date.unwrap_or_else(|| issue_date.clone());

    let ref_code = claim_reference(db, org_id, "invoice", None).await?;
    let items_json = serde_json::to_string(&items).unwrap_or_else(|_| "[]".to_string());

    let mut recipient = contract
        .get("client_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let mut client_email = String::new();
    let mut client_address = String::new();

    if let Some(cid) = client_id {
        if let Ok(Some(client)) = crate::db::clients::find_by_id(db, org_id, cid).await {
            if let Some(cname) = client.get("name").and_then(|v| v.as_str()) {
                if !cname.is_empty() {
                    recipient = cname.to_string();
                }
            }
            if let Some(cemail) = client.get("email").and_then(|v| v.as_str()) {
                client_email = cemail.to_string();
            }
            if let Some(caddr) = client.get("address").and_then(|v| v.as_str()) {
                client_address = caddr.to_string();
            }
        }
    }

    let insert_doc_sql = r#"
        INSERT INTO documents (
            org_id, client_id, project_id, contract_id, kind, reference, recipient,
            client_email, client_address, status, issue_date, due_date, notes,
            items_json, total, total_minor, balance_due, balance_due_minor,
            retention_percent, retention_amount, retention_amount_minor, retention_status,
            currency, created_by_user_id
        ) VALUES (?, ?, ?, ?, 'invoice', ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'held', ?, ?)
    "#;
    let doc_stmt = db.prepare(insert_doc_sql).await?;
    doc_stmt
        .query([
            LibsqlValue::Integer(org_id),
            client_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(project_id),
            LibsqlValue::Integer(contract_id),
            LibsqlValue::Text(ref_code.clone()),
            LibsqlValue::Text(recipient),
            LibsqlValue::Text(client_email),
            LibsqlValue::Text(client_address),
            LibsqlValue::Text(issue_date),
            LibsqlValue::Text(due_date),
            LibsqlValue::Text(payload.notes.clone()),
            LibsqlValue::Text(items_json),
            LibsqlValue::Real(total_dec),
            LibsqlValue::Integer(total_minor),
            LibsqlValue::Real(balance_due_dec),
            LibsqlValue::Integer(balance_due_minor),
            LibsqlValue::Real(ret_pct),
            LibsqlValue::Real(ret_amt_dec),
            LibsqlValue::Integer(ret_amt_minor),
            LibsqlValue::Text(currency.clone()),
            LibsqlValue::Integer(user_id),
        ])
        .await?;

    let last_id_stmt = db.prepare("SELECT last_insert_rowid()").await?;
    let mut last_id_rows = last_id_stmt.query(()).await?;
    let invoice_id = match last_id_rows.next().await? {
        Some(r) => r.get_value(0)?.as_integer().copied().unwrap_or(0),
        None => 0,
    };

    // Insert invoice_line_sources
    let ils_stmt = db
        .prepare("INSERT INTO invoice_line_sources (org_id, invoice_id, line_index, source_type, source_id, amount_minor) VALUES (?, ?, ?, ?, ?, ?)")
        .await?;
    for (idx, (src_type, src_id, amt_m)) in source_records.iter().enumerate() {
        ils_stmt
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(invoice_id),
                LibsqlValue::Integer(idx as i64),
                LibsqlValue::Text(src_type.to_string()),
                LibsqlValue::Integer(*src_id),
                LibsqlValue::Integer(*amt_m),
            ])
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
            "UPDATE timesheets SET status = 'LOCKED', invoice_id = ?, billed_at = datetime('now'), updated_at = datetime('now') WHERE org_id = ? AND id IN ({})",
            placeholders
        );
        let stmt = db.prepare(&sql).await?;
        let mut args = vec![
            LibsqlValue::Integer(invoice_id),
            LibsqlValue::Integer(org_id),
        ];
        for id in &payload.timesheet_ids {
            args.push(LibsqlValue::Integer(*id));
        }
        stmt.query(args).await?;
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
            "UPDATE project_milestones SET status = 'Billed', invoice_id = ? WHERE project_id = ? AND id IN ({})",
            placeholders
        );
        let stmt = db.prepare(&sql).await?;
        let mut args = vec![
            LibsqlValue::Integer(invoice_id),
            LibsqlValue::Integer(project_id),
        ];
        for id in &payload.milestone_ids {
            args.push(LibsqlValue::Integer(*id));
        }
        stmt.query(args).await?;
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
                WHERE org_id = ? AND id = ?
            "#;
            let stmt = db.prepare(sql).await?;
            stmt.query([
                LibsqlValue::Integer(ci_amt_m),
                LibsqlValue::Real(current_prog),
                LibsqlValue::Integer(ci_amt_m),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(*ci_id),
            ])
            .await?;
        } else {
            let sql = r#"
                UPDATE contract_items SET
                    billed_amount_minor = billed_amount_minor + ?,
                    status = CASE WHEN billed_amount_minor + ? >= total_amount_minor THEN 'BILLED' ELSE 'IN_PROGRESS' END
                WHERE org_id = ? AND id = ?
            "#;
            let stmt = db.prepare(sql).await?;
            stmt.query([
                LibsqlValue::Integer(ci_amt_m),
                LibsqlValue::Integer(ci_amt_m),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(*ci_id),
            ])
            .await?;
        }
    }

    emit_event(
        db,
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

    emit_event(
        db,
        org_id,
        "document.created",
        "documents",
        invoice_id,
        Some(&json!({
            "kind": "invoice",
            "reference": ref_code,
            "total": total_dec
        })),
        Some(user_id),
    )
    .await?;

    let doc = find_by_id_with_client(db, org_id, invoice_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;

    Ok(doc)
}
