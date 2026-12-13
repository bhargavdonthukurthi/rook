use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Debug, Deserialize)]
pub struct SupplierPayload {
    pub name: String,
    #[serde(default)]
    pub phone: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub tax_id: Option<String>,
    #[serde(default)]
    pub payment_terms_days: Option<i64>,
    #[serde(default)]
    pub address: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub meta_json: Option<Value>,
}

#[derive(Debug, Deserialize)]
pub struct SupplierUpdatePayload {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub phone: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub tax_id: Option<String>,
    #[serde(default)]
    pub payment_terms_days: Option<i64>,
    #[serde(default)]
    pub address: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub meta_json: Option<Value>,
}

#[derive(Debug, Deserialize)]
pub struct PurchaseLinePayload {
    #[serde(default)]
    pub item_id: Option<i64>,
    pub description: String,
    pub quantity: f64,
    pub unit_cost_minor: i64,
    #[serde(default)]
    pub tax_minor: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct PurchaseBillPayload {
    pub entry_date: String,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub reference_no: Option<String>,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub lines: Option<Vec<PurchaseLinePayload>>,
    #[serde(default)]
    pub amount_minor: Option<i64>,
    #[serde(default)]
    pub tax_minor: Option<i64>,
    #[serde(default)]
    pub tax_rate: Option<f64>,
    #[serde(default)]
    pub tax_category: Option<String>,
    #[serde(default)]
    pub paid_now_minor: Option<i64>,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub project_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct SupplierPaymentPayload {
    pub entry_date: String,
    pub amount_minor: i64,
    pub method: String,
    #[serde(default)]
    pub reference_no: Option<String>,
    #[serde(default)]
    pub note: String,
}

fn opt_text(s: Option<&str>) -> LibsqlValue {
    match s.map(str::trim).filter(|v| !v.is_empty()) {
        Some(v) => LibsqlValue::Text(v.to_string()),
        None => LibsqlValue::Null,
    }
}

async fn org_currency(db: &Connection, org_id: i64) -> Result<String, AppError> {
    let stmt = db.prepare("SELECT currency FROM orgs WHERE id = ?").await?;
    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;
    let cur = if let Some(row) = rows.next().await? {
        row.get::<String>(0).unwrap_or_else(|_| "INR".to_string())
    } else {
        "INR".to_string()
    };
    while rows.next().await?.is_some() {}
    Ok(cur)
}

async fn next_purchase_ref(
    conn: &Connection,
    org_id: i64,
    prefix: &str,
) -> Result<String, AppError> {
    let marker = format!("{}-", prefix);
    let suffix_start = (marker.len() + 1) as i64;
    let stmt = conn
        .prepare(
            r#"WITH refs(ref) AS (
                   SELECT reference_no FROM purchase_entries WHERE org_id = ?
                   UNION ALL
                   SELECT CASE WHEN json_valid(payload_json)
                               THEN json_extract(payload_json, '$.reference_no') END
                   FROM events WHERE org_id = ? AND entity_type = 'purchase_entries'
               )
               SELECT MAX(CAST(SUBSTR(ref, ?) AS INTEGER)) FROM refs
               WHERE SUBSTR(ref, 1, ?) = ? AND SUBSTR(ref, ?) <> ''
                 AND SUBSTR(ref, ?) NOT GLOB '*[^0-9]*'"#,
        )
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(suffix_start),
            LibsqlValue::Integer(marker.len() as i64),
            LibsqlValue::Text(marker),
            LibsqlValue::Integer(suffix_start),
            LibsqlValue::Integer(suffix_start),
        ])
        .await?;
    let maximum = if let Some(row) = rows.next().await? {
        row.get::<Option<i64>>(0)?.unwrap_or(0).max(0)
    } else {
        0
    };
    while rows.next().await?.is_some() {}
    let next = maximum.checked_add(1).ok_or_else(|| {
        AppError::Conflict("Purchase reference sequence is exhausted".to_string())
    })?;
    Ok(format!("{}-{:05}", prefix, next))
}

async fn claim_purchase_ref(
    conn: &Connection,
    org_id: i64,
    prefix: &str,
    requested: Option<&str>,
) -> Result<String, AppError> {
    let Some(reference) = requested.map(str::trim).filter(|s| !s.is_empty()) else {
        return next_purchase_ref(conn, org_id, prefix).await;
    };
    let mut rows = conn
        .query(
            r#"SELECT 1 FROM purchase_entries WHERE org_id = ? AND reference_no = ?
               UNION ALL
               SELECT 1 FROM events WHERE org_id = ? AND entity_type = 'purchase_entries'
                 AND CASE WHEN json_valid(payload_json)
                          THEN json_extract(payload_json, '$.reference_no') END = ?
               LIMIT 1"#,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(reference.to_string()),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(reference.to_string()),
            ],
        )
        .await?;
    let exists = rows.next().await?.is_some();
    while rows.next().await?.is_some() {}
    if exists {
        return Err(AppError::Conflict(format!(
            "Reference number {} is already in use",
            reference
        )));
    }
    Ok(reference.to_string())
}

pub async fn list_suppliers(
    db: &Connection,
    org_id: i64,
    search: Option<&str>,
) -> Result<Value, AppError> {
    let q = search.map(str::trim).filter(|s| !s.is_empty());
    let sql = if q.is_some() {
        r#"
        SELECT
            s.*,
            COALESCE(SUM(CASE WHEN p.entry_type = 'BILL' THEN p.amount_minor ELSE 0 END), 0) AS total_billed_minor,
            COALESCE(SUM(CASE WHEN p.entry_type = 'PAYMENT' THEN p.amount_minor ELSE 0 END), 0) AS total_paid_minor,
            COALESCE(SUM(CASE WHEN p.entry_type = 'BILL' THEN p.amount_minor WHEN p.entry_type = 'PAYMENT' THEN -p.amount_minor ELSE 0 END), 0) AS payable_minor,
            SUM(CASE WHEN p.entry_type = 'BILL' THEN 1 ELSE 0 END) AS bill_count
        FROM suppliers s
        LEFT JOIN purchase_entries p ON p.org_id = s.org_id AND p.supplier_id = s.id
        WHERE s.org_id = ? AND (s.name LIKE ? OR COALESCE(s.phone, '') LIKE ?)
        GROUP BY s.id
        ORDER BY s.name ASC
        "#
    } else {
        r#"
        SELECT
            s.*,
            COALESCE(SUM(CASE WHEN p.entry_type = 'BILL' THEN p.amount_minor ELSE 0 END), 0) AS total_billed_minor,
            COALESCE(SUM(CASE WHEN p.entry_type = 'PAYMENT' THEN p.amount_minor ELSE 0 END), 0) AS total_paid_minor,
            COALESCE(SUM(CASE WHEN p.entry_type = 'BILL' THEN p.amount_minor WHEN p.entry_type = 'PAYMENT' THEN -p.amount_minor ELSE 0 END), 0) AS payable_minor,
            SUM(CASE WHEN p.entry_type = 'BILL' THEN 1 ELSE 0 END) AS bill_count
        FROM suppliers s
        LEFT JOIN purchase_entries p ON p.org_id = s.org_id AND p.supplier_id = s.id
        WHERE s.org_id = ?
        GROUP BY s.id
        ORDER BY s.name ASC
        "#
    };

    let stmt = db.prepare(sql).await?;
    let mut rows = if let Some(pattern) = q {
        let like = format!("%{}%", pattern);
        stmt.query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(like.clone()),
            LibsqlValue::Text(like),
        ])
        .await?
    } else {
        stmt.query([LibsqlValue::Integer(org_id)]).await?
    };

    let mut data = Vec::new();
    let mut total_payable_minor = 0i64;
    while let Some(row) = rows.next().await? {
        let obj = row_to_json(&row)?;
        total_payable_minor += obj["payable_minor"].as_i64().unwrap_or(0);
        data.push(obj);
    }
    let count = data.len();
    Ok(json!({
        "data": data,
        "count": count,
        "total_payable_minor": total_payable_minor,
    }))
}

pub async fn create_supplier(
    db: &Connection,
    org_id: i64,
    payload: SupplierPayload,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    let name = payload.name.trim();
    if name.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Supplier name is required".to_string(),
        ));
    }
    let terms = payload.payment_terms_days.unwrap_or(30).max(0);
    let status = payload
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Active");
    let meta_json_str = serde_json::to_string(
        payload
            .meta_json
            .as_ref()
            .filter(|v| v.is_object())
            .unwrap_or(&json!({})),
    )
    .unwrap_or_else(|_| "{}".to_string());

    db.execute(
        r#"INSERT INTO suppliers (
            org_id, name, phone, email, tax_id, payment_terms_days, address, notes, status, meta_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"#,
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(name.to_string()),
            opt_text(payload.phone.as_deref()),
            opt_text(payload.email.as_deref()),
            opt_text(payload.tax_id.as_deref()),
            LibsqlValue::Integer(terms),
            opt_text(payload.address.as_deref()),
            opt_text(payload.notes.as_deref()),
            LibsqlValue::Text(status.to_string()),
            LibsqlValue::Text(meta_json_str),
        ],
    )
    .await?;

    let id = db.last_insert_rowid();
    let _ = emit_event(
        db,
        org_id,
        "supplier.created",
        "suppliers",
        id,
        Some(&json!({ "name": name })),
        user_id,
    )
    .await;

    get_supplier_row(db, org_id, id).await
}

async fn get_supplier_row(
    db: &Connection,
    org_id: i64,
    supplier_id: i64,
) -> Result<Value, AppError> {
    let stmt = db
        .prepare("SELECT * FROM suppliers WHERE org_id = ? AND id = ?")
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(supplier_id),
        ])
        .await?;
    let row = rows.next().await?.ok_or(AppError::NotFound)?;
    let val = row_to_json(&row)?;
    while rows.next().await?.is_some() {}
    Ok(val)
}

pub async fn get_supplier_statement(
    db: &Connection,
    org_id: i64,
    supplier_id: i64,
) -> Result<Value, AppError> {
    let supplier = get_supplier_row(db, org_id, supplier_id).await?;
    let stmt = db
        .prepare(
            "SELECT * FROM purchase_entries WHERE org_id = ? AND supplier_id = ? ORDER BY entry_date DESC, id DESC",
        )
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(supplier_id),
        ])
        .await?;

    let mut entries = Vec::new();
    let mut total_billed_minor = 0i64;
    let mut total_paid_minor = 0i64;
    while let Some(row) = rows.next().await? {
        let obj = row_to_json(&row)?;
        let amt = obj["amount_minor"].as_i64().unwrap_or(0);
        match obj["entry_type"].as_str() {
            Some("BILL") => total_billed_minor += amt,
            Some("PAYMENT") => total_paid_minor += amt,
            _ => {}
        }
        entries.push(obj);
    }

    Ok(json!({
        "supplier": supplier,
        "entries": entries,
        "summary": {
            "total_billed_minor": total_billed_minor,
            "total_paid_minor": total_paid_minor,
            "balance_minor": total_billed_minor - total_paid_minor,
        }
    }))
}

pub async fn update_supplier(
    db: &Connection,
    org_id: i64,
    supplier_id: i64,
    payload: SupplierUpdatePayload,
) -> Result<Value, AppError> {
    let existing = get_supplier_row(db, org_id, supplier_id).await?;
    if existing
        .get("archived_at")
        .is_some_and(|value| !value.is_null())
    {
        return Err(AppError::Conflict(
            "Restore this supplier before editing it.".into(),
        ));
    }
    let name = payload
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| existing["name"].as_str().unwrap_or("").to_string());
    let terms = payload
        .payment_terms_days
        .unwrap_or_else(|| existing["payment_terms_days"].as_i64().unwrap_or(30))
        .max(0);
    let status = payload
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| existing["status"].as_str().unwrap_or("Active").to_string());

    let phone = match payload.phone {
        Some(ref v) => opt_text(Some(v)),
        None => opt_text(existing["phone"].as_str()),
    };
    let email = match payload.email {
        Some(ref v) => opt_text(Some(v)),
        None => opt_text(existing["email"].as_str()),
    };
    let tax_id = match payload.tax_id {
        Some(ref v) => opt_text(Some(v)),
        None => opt_text(existing["tax_id"].as_str()),
    };
    let address = match payload.address {
        Some(ref v) => opt_text(Some(v)),
        None => opt_text(existing["address"].as_str()),
    };
    let notes = match payload.notes {
        Some(ref v) => opt_text(Some(v)),
        None => opt_text(existing["notes"].as_str()),
    };
    let meta_val = match payload.meta_json {
        Some(ref v) if v.is_object() => v.clone(),
        _ => {
            if existing["meta_json"].is_object() {
                existing["meta_json"].clone()
            } else {
                json!({})
            }
        }
    };
    let meta_json_str = serde_json::to_string(&meta_val).unwrap_or_else(|_| "{}".to_string());

    db.execute(
        r#"UPDATE suppliers
           SET name = ?, phone = ?, email = ?, tax_id = ?, payment_terms_days = ?, address = ?, notes = ?, status = ?, meta_json = ?, updated_at = datetime('now')
           WHERE org_id = ? AND id = ?"#,
        [
            LibsqlValue::Text(name),
            phone,
            email,
            tax_id,
            LibsqlValue::Integer(terms),
            address,
            notes,
            LibsqlValue::Text(status),
            LibsqlValue::Text(meta_json_str),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(supplier_id),
        ],
    )
    .await?;

    get_supplier_row(db, org_id, supplier_id).await
}

pub async fn delete_supplier(
    db: &Connection,
    org_id: i64,
    supplier_id: i64,
) -> Result<(), AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let supplier = get_supplier_row(&tx, org_id, supplier_id).await?;
    if supplier.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::BadRequest(
            "Archive this supplier before deleting it.".into(),
        ));
    }
    let stmt = tx
        .prepare("SELECT COUNT(*) FROM purchase_entries WHERE org_id = ? AND supplier_id = ?")
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(supplier_id),
        ])
        .await?;
    let count = if let Some(row) = rows.next().await? {
        row.get::<i64>(0)?
    } else {
        0
    };
    while rows.next().await?.is_some() {}
    if count > 0 {
        return Err(AppError::Conflict(
            "Cannot delete supplier with existing purchase bills or payments".to_string(),
        ));
    }
    drop(rows);
    drop(stmt);
    if crate::db::references::has_references(&tx, org_id, supplier_id, &["supplier_id"], &[])
        .await?
    {
        return Err(AppError::Conflict(
            "This supplier has linked records and must be retained.".into(),
        ));
    }
    tx.execute(
        "DELETE FROM suppliers WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(supplier_id),
        ],
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn set_supplier_archived(
    db: &Connection,
    org_id: i64,
    supplier_id: i64,
    user_id: i64,
    archived: bool,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let changed = tx.execute(if archived { "UPDATE suppliers SET archived_at = datetime('now'), updated_at = datetime('now') WHERE org_id = ? AND id = ? AND archived_at IS NULL" } else { "UPDATE suppliers SET archived_at = NULL, updated_at = datetime('now') WHERE org_id = ? AND id = ? AND archived_at IS NOT NULL" }, [org_id, supplier_id]).await?;
    if changed != 1 {
        return Err(AppError::Conflict(
            "Supplier not found or already in the requested state.".into(),
        ));
    }
    emit_event(
        &tx,
        org_id,
        if archived {
            "supplier.archived"
        } else {
            "supplier.restored"
        },
        "suppliers",
        supplier_id,
        None,
        Some(user_id),
    )
    .await?;
    tx.commit().await?;
    get_supplier_row(db, org_id, supplier_id).await
}

pub async fn record_purchase_bill(
    db: &Connection,
    org_id: i64,
    supplier_id: i64,
    payload: PurchaseBillPayload,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    let supplier = get_supplier_row(db, org_id, supplier_id).await?;
    if supplier
        .get("archived_at")
        .is_some_and(|value| !value.is_null())
    {
        return Err(AppError::Conflict(
            "Restore this supplier before recording a new bill.".into(),
        ));
    }
    if let Some(pid) = payload.project_id {
        let p_stmt = db
            .prepare("SELECT id FROM projects WHERE org_id = ? AND id = ? AND archived_at IS NULL")
            .await?;
        let mut p_rows = p_stmt
            .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(pid)])
            .await?;
        let found = p_rows.next().await?.is_some();
        while p_rows.next().await?.is_some() {}
        if !found {
            return Err(AppError::UnprocessableEntity(format!(
                "Project {} not found",
                pid
            )));
        }
    }
    let entry_date = payload.entry_date.trim().to_string();
    if entry_date.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "entry_date is required".to_string(),
        ));
    }

    let mut stored_lines = Vec::new();
    let mut stock_moves: Vec<(i64, i64, i64)> = Vec::new();
    let mut computed_total: i64 = 0;

    if let Some(ref lines) = payload.lines {
        if lines.is_empty() {
            return Err(AppError::UnprocessableEntity(
                "At least one line or amount_minor > 0 is required".to_string(),
            ));
        }
        for line in lines {
            if line.description.trim().is_empty() {
                return Err(AppError::UnprocessableEntity(
                    "Line description is required".to_string(),
                ));
            }
            if !line.quantity.is_finite() || line.quantity <= 0.0 {
                return Err(AppError::UnprocessableEntity(
                    "Line quantity must be greater than 0".to_string(),
                ));
            }
            if line.unit_cost_minor < 0 {
                return Err(AppError::UnprocessableEntity(
                    "unit_cost_minor cannot be negative".to_string(),
                ));
            }
            let qty_milli = (line.quantity * 1000.0).round() as i64;
            let line_total = ((qty_milli as i128 * line.unit_cost_minor as i128) + 500) / 1000;
            computed_total += line_total as i64;

            if let Some(item_id) = line.item_id {
                let stmt = db
                    .prepare("SELECT track_stock FROM items WHERE org_id = ? AND id = ?")
                    .await?;
                let mut rows = stmt
                    .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(item_id)])
                    .await?;
                let row = rows.next().await?.ok_or_else(|| {
                    AppError::UnprocessableEntity(format!("Item {} not found", item_id))
                })?;
                let track_stock = row.get::<i64>(0).unwrap_or(0) != 0;
                while rows.next().await?.is_some() {}
                if track_stock {
                    stock_moves.push((item_id, qty_milli, line.unit_cost_minor));
                }
            }

            stored_lines.push(json!({
                "item_id": line.item_id,
                "description": line.description.trim(),
                "quantity": line.quantity,
                "unit_cost_minor": line.unit_cost_minor,
                "line_total_minor": line_total as i64,
            }));
        }
    } else if let Some(amt) = payload.amount_minor {
        if amt <= 0 {
            return Err(AppError::UnprocessableEntity(
                "amount_minor must be greater than 0".to_string(),
            ));
        }
        computed_total = amt;
    } else {
        return Err(AppError::UnprocessableEntity(
            "Provide lines or amount_minor".to_string(),
        ));
    }

    if computed_total <= 0 {
        return Err(AppError::UnprocessableEntity(
            "Bill total must be greater than 0".to_string(),
        ));
    }

    let paid_now = payload.paid_now_minor.unwrap_or(0);
    if paid_now < 0 || paid_now > computed_total {
        return Err(AppError::UnprocessableEntity(
            "paid_now_minor must be between 0 and the bill total".to_string(),
        ));
    }

    let currency = org_currency(db, org_id).await?;
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let bill_ref = claim_purchase_ref(&tx, org_id, "PB", payload.reference_no.as_deref()).await?;

    let bill_tax_minor = payload.tax_minor.filter(|&v| v >= 0).unwrap_or_else(|| {
        payload
            .lines
            .as_ref()
            .map(|ls| ls.iter().filter_map(|l| l.tax_minor).sum::<i64>())
            .unwrap_or(0)
    });
    let bill_tax_rate = payload.tax_rate.unwrap_or(0.0).max(0.0);
    let bill_tax_category = payload
        .tax_category
        .as_deref()
        .map(|s| crate::db::documents::normalize_tax_category(Some(s)).to_string())
        .unwrap_or_else(|| "standard".to_string());

    let has_tax_cols = crate::db::table_columns(&tx, "purchase_entries")
        .await
        .map(|cols| cols.contains("tax_minor"))
        .unwrap_or(false);

    if has_tax_cols {
        tx.execute(
            r#"INSERT INTO purchase_entries (
                org_id, supplier_id, entry_type, direction, amount_minor, tax_minor, tax_rate, tax_category,
                currency, entry_date, due_date, reference_no, method, note, items_json, project_id, created_by_user_id
            ) VALUES (?, ?, 'BILL', 'CREDIT', ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)"#,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(supplier_id),
                LibsqlValue::Integer(computed_total),
                LibsqlValue::Integer(bill_tax_minor),
                LibsqlValue::Real(bill_tax_rate),
                LibsqlValue::Text(bill_tax_category),
                LibsqlValue::Text(currency.clone()),
                LibsqlValue::Text(entry_date.clone()),
                opt_text(payload.due_date.as_deref()),
                LibsqlValue::Text(bill_ref.clone()),
                LibsqlValue::Text(payload.note.trim().to_string()),
                LibsqlValue::Text(Value::Array(stored_lines).to_string()),
                payload
                    .project_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                user_id.map(LibsqlValue::Integer).unwrap_or(LibsqlValue::Null),
            ],
        )
        .await?;
    } else {
        tx.execute(
            r#"INSERT INTO purchase_entries (
                org_id, supplier_id, entry_type, direction, amount_minor, currency,
                entry_date, due_date, reference_no, method, note, items_json, project_id, created_by_user_id
            ) VALUES (?, ?, 'BILL', 'CREDIT', ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)"#,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(supplier_id),
                LibsqlValue::Integer(computed_total),
                LibsqlValue::Text(currency.clone()),
                LibsqlValue::Text(entry_date.clone()),
                opt_text(payload.due_date.as_deref()),
                LibsqlValue::Text(bill_ref.clone()),
                LibsqlValue::Text(payload.note.trim().to_string()),
                LibsqlValue::Text(Value::Array(stored_lines).to_string()),
                payload
                    .project_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                user_id.map(LibsqlValue::Integer).unwrap_or(LibsqlValue::Null),
            ],
        )
        .await?;
    }
    let bill_id = tx.last_insert_rowid();

    for (item_id, qty_milli, unit_cost_minor) in stock_moves {
        tx.execute(
            r#"INSERT INTO stock_movements (
                org_id, item_id, quantity_milli, reason, reference_type, reference_id,
                unit_cost_minor, note, movement_date, created_by_user_id
            ) VALUES (?, ?, ?, 'purchase', 'purchase_entry', ?, ?, ?, ?, ?)"#,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(item_id),
                LibsqlValue::Integer(qty_milli),
                LibsqlValue::Integer(bill_id),
                LibsqlValue::Integer(unit_cost_minor),
                LibsqlValue::Text(format!("Purchase bill {}", bill_ref)),
                LibsqlValue::Text(entry_date.clone()),
                user_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
            ],
        )
        .await?;

        if unit_cost_minor > 0 {
            tx.execute(
                "UPDATE items SET cost_price_minor = ? WHERE org_id = ? AND id = ?",
                [
                    LibsqlValue::Integer(unit_cost_minor),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(item_id),
                ],
            )
            .await?;
        }
    }

    if paid_now > 0 {
        let pay_ref = next_purchase_ref(&tx, org_id, "PP").await?;
        let method = payload
            .method
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("bank");
        tx.execute(
            r#"INSERT INTO purchase_entries (
                org_id, supplier_id, entry_type, direction, amount_minor, currency,
                entry_date, due_date, reference_no, method, note, items_json, created_by_user_id
            ) VALUES (?, ?, 'PAYMENT', 'DEBIT', ?, ?, ?, NULL, ?, ?, ?, '[]', ?)"#,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(supplier_id),
                LibsqlValue::Integer(paid_now),
                LibsqlValue::Text(currency),
                LibsqlValue::Text(entry_date),
                LibsqlValue::Text(pay_ref.clone()),
                LibsqlValue::Text(method.to_string()),
                LibsqlValue::Text(format!("Payment on {}", bill_ref)),
                user_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
            ],
        )
        .await?;
        let payment_id = tx.last_insert_rowid();
        emit_event(
            &tx,
            org_id,
            "supplier.payment_recorded",
            "purchase_entries",
            payment_id,
            Some(&json!({
                "supplier_id": supplier_id,
                "amount_minor": paid_now,
                "reference_no": pay_ref,
            })),
            user_id,
        )
        .await?;
    }

    emit_event(
        &tx,
        org_id,
        "supplier.bill_recorded",
        "purchase_entries",
        bill_id,
        Some(&json!({
            "supplier_id": supplier_id,
            "amount_minor": computed_total,
            "reference_no": bill_ref,
        })),
        user_id,
    )
    .await?;

    tx.commit().await?;

    get_supplier_statement(db, org_id, supplier_id).await
}

pub async fn record_supplier_payment(
    db: &Connection,
    org_id: i64,
    supplier_id: i64,
    payload: SupplierPaymentPayload,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    let _ = get_supplier_row(db, org_id, supplier_id).await?;
    if payload.amount_minor <= 0 {
        return Err(AppError::UnprocessableEntity(
            "amount_minor must be greater than 0".to_string(),
        ));
    }
    let method = payload.method.trim();
    if method.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Payment method is required".to_string(),
        ));
    }
    let currency = org_currency(db, org_id).await?;
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let pay_ref = claim_purchase_ref(&tx, org_id, "PP", payload.reference_no.as_deref()).await?;

    tx.execute(
        r#"INSERT INTO purchase_entries (
            org_id, supplier_id, entry_type, direction, amount_minor, currency,
            entry_date, due_date, reference_no, method, note, items_json, created_by_user_id
        ) VALUES (?, ?, 'PAYMENT', 'DEBIT', ?, ?, ?, NULL, ?, ?, ?, '[]', ?)"#,
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(supplier_id),
            LibsqlValue::Integer(payload.amount_minor),
            LibsqlValue::Text(currency),
            LibsqlValue::Text(payload.entry_date.trim().to_string()),
            LibsqlValue::Text(pay_ref.clone()),
            LibsqlValue::Text(method.to_string()),
            LibsqlValue::Text(payload.note.trim().to_string()),
            user_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
        ],
    )
    .await?;
    let pid = tx.last_insert_rowid();

    emit_event(
        &tx,
        org_id,
        "supplier.payment_recorded",
        "purchase_entries",
        pid,
        Some(&json!({
            "supplier_id": supplier_id,
            "amount_minor": payload.amount_minor,
            "reference_no": pay_ref,
        })),
        user_id,
    )
    .await?;

    tx.commit().await?;

    get_supplier_statement(db, org_id, supplier_id).await
}
