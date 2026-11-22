use crate::db::documents::{currency_exponent, from_minor};
use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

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
