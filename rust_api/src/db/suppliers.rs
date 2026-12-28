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
    #[serde(default)]
    pub meta_json: Option<Value>,
}

#[derive(Debug, Deserialize)]
pub struct PurchaseEntryUpdatePayload {
    #[serde(default)]
    pub entry_date: Option<String>,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub reference_no: Option<String>,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub project_id: Option<i64>,
    #[serde(default)]
    pub meta_json: Option<Value>,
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
    category: Option<&str>,
) -> Result<Value, AppError> {
    let q = search.map(str::trim).filter(|s| !s.is_empty());
    let cat = category.map(str::trim).filter(|s| !s.is_empty());
    let has_status = crate::db::table_columns(db, "purchase_entries")
        .await
        .map(|cols| cols.contains("status"))
        .unwrap_or(false);
    let active_cond = if has_status {
        "COALESCE(p.status, 'POSTED') != 'VOID'"
    } else {
        "1 = 1"
    };
    let agg_select = format!(
        r#"SELECT
            s.*,
            COALESCE(SUM(CASE WHEN p.entry_type = 'BILL' AND {active_cond} THEN p.amount_minor ELSE 0 END), 0) AS total_billed_minor,
            COALESCE(SUM(CASE WHEN p.entry_type = 'PAYMENT' AND {active_cond} THEN p.amount_minor ELSE 0 END), 0) AS total_paid_minor,
            COALESCE(SUM(CASE WHEN p.entry_type = 'BILL' AND {active_cond} THEN p.amount_minor WHEN p.entry_type = 'PAYMENT' AND {active_cond} THEN -p.amount_minor ELSE 0 END), 0) AS payable_minor,
            SUM(CASE WHEN p.entry_type = 'BILL' AND {active_cond} THEN 1 ELSE 0 END) AS bill_count
        FROM suppliers s
        LEFT JOIN purchase_entries p ON p.org_id = s.org_id AND p.supplier_id = s.id"#
    );

    let safe_meta = "CASE WHEN json_valid(s.meta_json) THEN s.meta_json ELSE '{}' END";
    let safe_addr = format!(
        "CASE WHEN json_type({safe_meta}, '$.address_components') = 'object' \
         THEN json_extract({safe_meta}, '$.address_components') ELSE '{{}}' END"
    );
    let mut where_parts = vec!["s.org_id = ?".to_string()];
    let mut args = vec![LibsqlValue::Integer(org_id)];

    if let Some(pattern) = q {
        let escaped = pattern
            .to_lowercase()
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let like = format!("%{escaped}%");
        // Excludes bank_details and remittance credentials. Checks both address_components.city (current writer)
        // and legacy top-level $.city. Literal matching via ESCAPE '\'.
        where_parts.push(format!(
            "(LOWER(s.name) LIKE ? ESCAPE '\\' \
             OR LOWER(COALESCE(s.phone, '')) LIKE ? ESCAPE '\\' \
             OR LOWER(COALESCE(s.email, '')) LIKE ? ESCAPE '\\' \
             OR LOWER(COALESCE(s.tax_id, '')) LIKE ? ESCAPE '\\' \
             OR LOWER(COALESCE(CASE WHEN json_type({safe_meta}) = 'object' AND json_type({safe_meta}, '$.primary_contact_name') = 'text' THEN json_extract({safe_meta}, '$.primary_contact_name') ELSE NULL END, '')) LIKE ? ESCAPE '\\' \
             OR LOWER(COALESCE(CASE WHEN json_type({safe_addr}, '$.city') = 'text' THEN json_extract({safe_addr}, '$.city') ELSE NULL END, '')) LIKE ? ESCAPE '\\' \
             OR LOWER(COALESCE(CASE WHEN json_type({safe_meta}) = 'object' AND json_type({safe_meta}, '$.city') = 'text' THEN json_extract({safe_meta}, '$.city') ELSE NULL END, '')) LIKE ? ESCAPE '\\' \
             OR LOWER(COALESCE(CASE WHEN json_type({safe_meta}) = 'object' AND json_type({safe_meta}, '$.vendor_code') = 'text' THEN json_extract({safe_meta}, '$.vendor_code') ELSE NULL END, '')) LIKE ? ESCAPE '\\' \
             OR LOWER(COALESCE(CASE WHEN json_type({safe_meta}) = 'object' AND json_type({safe_meta}, '$.category') = 'text' THEN json_extract({safe_meta}, '$.category') ELSE NULL END, '')) LIKE ? ESCAPE '\\')"
        ));
        for _ in 0..9 {
            args.push(LibsqlValue::Text(like.clone()));
        }
    }
    if let Some(cat_val) = cat {
        where_parts.push(format!(
            "(CASE WHEN json_type({safe_meta}) = 'object' AND json_type({safe_meta}, '$.category') = 'text' \
              THEN LOWER(TRIM(json_extract({safe_meta}, '$.category'))) ELSE NULL END) = LOWER(?)"
        ));
        args.push(LibsqlValue::Text(cat_val.to_string()));
    }

    let sql = format!(
        "{agg_select} WHERE {} GROUP BY s.id ORDER BY s.name ASC",
        where_parts.join(" AND ")
    );
    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(args).await?;

    let today_str = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let active_bills_cond = if has_status {
        "COALESCE(status, 'POSTED') != 'VOID'"
    } else {
        "1 = 1"
    };
    let bill_stmt = db
        .prepare(&format!(
            "SELECT supplier_id, amount_minor, due_date FROM purchase_entries \
             WHERE org_id = ? AND entry_type = 'BILL' AND {active_bills_cond} \
             ORDER BY supplier_id ASC, entry_date ASC, id ASC"
        ))
        .await?;
    let mut bill_rows = bill_stmt.query([LibsqlValue::Integer(org_id)]).await?;
    let mut bills_by_supplier: std::collections::HashMap<i64, Vec<(i64, Option<String>)>> =
        std::collections::HashMap::new();
    while let Some(b_row) = bill_rows.next().await? {
        let sid = b_row.get::<i64>(0).unwrap_or(0);
        let amt = b_row.get::<i64>(1).unwrap_or(0);
        let due = b_row
            .get::<Option<String>>(2)
            .ok()
            .flatten()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        bills_by_supplier.entry(sid).or_default().push((amt, due));
    }

    let mut data = Vec::new();
    let mut total_payable_minor = 0i64;
    let mut total_overdue_minor = 0i64;
    while let Some(row) = rows.next().await? {
        let mut obj = row_to_json(&row)?;
        let sid = obj["id"].as_i64().unwrap_or(0);
        let paid_pool = obj["total_paid_minor"].as_i64().unwrap_or(0).max(0);
        let (overdue_minor, overdue_bill_count) = compute_fifo_overdue(
            &bills_by_supplier.remove(&sid).unwrap_or_default(),
            paid_pool,
            &today_str,
        );
        if let Some(map) = obj.as_object_mut() {
            map.insert("overdue_minor".to_string(), json!(overdue_minor));
            map.insert("overdue_bill_count".to_string(), json!(overdue_bill_count));
        }
        total_payable_minor += obj["payable_minor"].as_i64().unwrap_or(0);
        total_overdue_minor += overdue_minor;
        data.push(obj);
    }
    let count = data.len();
    Ok(json!({
        "data": data,
        "count": count,
        "total_payable_minor": total_payable_minor,
        "total_overdue_minor": total_overdue_minor,
    }))
}

fn compute_fifo_overdue(
    bills: &[(i64, Option<String>)],
    mut paid_pool: i64,
    today: &str,
) -> (i64, i64) {
    let mut overdue_minor = 0i64;
    let mut overdue_count = 0i64;
    for (amt, due) in bills {
        let amt = (*amt).max(0);
        let covered = amt.min(paid_pool);
        paid_pool -= covered;
        let unpaid = amt - covered;
        if unpaid > 0
            && let Some(due_date) = due.as_deref()
            && due_date < today
        {
            overdue_minor += unpaid;
            overdue_count += 1;
        }
    }
    (overdue_minor, overdue_count)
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
        let is_void = obj["status"].as_str().unwrap_or("POSTED") == "VOID";
        if !is_void {
            let amt = obj["amount_minor"].as_i64().unwrap_or(0);
            match obj["entry_type"].as_str() {
                Some("BILL") => total_billed_minor += amt,
                Some("PAYMENT") => total_paid_minor += amt,
                _ => {}
            }
        }
        entries.push(obj);
    }

    // Annotate active BILL entries with FIFO unpaid_minor and overdue status (oldest bills first).
    let today_str = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let mut active_bill_indices: Vec<usize> = entries
        .iter()
        .enumerate()
        .filter_map(|(idx, e)| {
            let is_bill = e["entry_type"].as_str() == Some("BILL");
            let is_void = e["status"].as_str().unwrap_or("POSTED") == "VOID";
            if is_bill && !is_void { Some(idx) } else { None }
        })
        .collect();
    // `entries` is DESC (`entry_date DESC, id DESC`), so reverse for chronological FIFO order.
    active_bill_indices.reverse();
    let mut paid_pool = total_paid_minor.max(0);
    let mut overdue_minor = 0i64;
    let mut overdue_bill_count = 0i64;
    for idx in active_bill_indices {
        let amt = entries[idx]["amount_minor"].as_i64().unwrap_or(0).max(0);
        let covered = amt.min(paid_pool);
        paid_pool -= covered;
        let unpaid = amt - covered;
        let due_date = entries[idx]["due_date"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let overdue = unpaid > 0 && due_date.as_deref().is_some_and(|d| d < today_str.as_str());
        if overdue {
            overdue_minor += unpaid;
            overdue_bill_count += 1;
        }
        if let Some(map) = entries[idx].as_object_mut() {
            map.insert("unpaid_minor".to_string(), json!(unpaid));
            map.insert("overdue".to_string(), json!(overdue));
        }
    }

    Ok(json!({
        "supplier": supplier,
        "entries": entries,
        "summary": {
            "total_billed_minor": total_billed_minor,
            "total_paid_minor": total_paid_minor,
            "balance_minor": total_billed_minor - total_paid_minor,
            "overdue_minor": overdue_minor,
            "overdue_bill_count": overdue_bill_count,
        }
    }))
}

pub async fn update_supplier(
    db: &Connection,
    org_id: i64,
    supplier_id: i64,
    payload: SupplierUpdatePayload,
    user_id: Option<i64>,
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
    let meta_val = crate::db::merge_meta_patch(
        existing.get("meta_json"),
        payload.meta_json.as_ref().filter(|v| v.is_object()),
        &[],
    );
    let meta_json_str = serde_json::to_string(&meta_val).unwrap_or_else(|_| "{}".to_string());

    db.execute(
        r#"UPDATE suppliers
           SET name = ?, phone = ?, email = ?, tax_id = ?, payment_terms_days = ?, address = ?, notes = ?, status = ?, meta_json = ?, updated_at = datetime('now')
           WHERE org_id = ? AND id = ?"#,
        [
            LibsqlValue::Text(name.clone()),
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

    let _ = emit_event(
        db,
        org_id,
        "supplier.updated",
        "suppliers",
        supplier_id,
        Some(&json!({ "name": name })),
        user_id,
    )
    .await;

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

    let entry_cols = crate::db::table_columns(&tx, "purchase_entries")
        .await
        .unwrap_or_default();
    let has_tax_cols = entry_cols.contains("tax_minor");
    let has_meta_col = entry_cols.contains("meta_json");
    let meta_json_str = serde_json::to_string(
        payload
            .meta_json
            .as_ref()
            .filter(|v| v.is_object())
            .unwrap_or(&json!({})),
    )
    .unwrap_or_else(|_| "{}".to_string());

    if has_tax_cols && has_meta_col {
        tx.execute(
            r#"INSERT INTO purchase_entries (
                org_id, supplier_id, entry_type, direction, amount_minor, tax_minor, tax_rate, tax_category,
                currency, entry_date, due_date, reference_no, method, note, items_json, project_id, meta_json, status, created_by_user_id
            ) VALUES (?, ?, 'BILL', 'CREDIT', ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'POSTED', ?)"#,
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
                LibsqlValue::Text(meta_json_str),
                user_id.map(LibsqlValue::Integer).unwrap_or(LibsqlValue::Null),
            ],
        )
        .await?;
    } else if has_tax_cols {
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

pub async fn update_purchase_entry(
    db: &Connection,
    org_id: i64,
    supplier_id: i64,
    entry_id: i64,
    payload: PurchaseEntryUpdatePayload,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    let _ = get_supplier_row(db, org_id, supplier_id).await?;
    let mut rows = db
        .query(
            "SELECT * FROM purchase_entries WHERE org_id = ? AND supplier_id = ? AND id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(supplier_id),
                LibsqlValue::Integer(entry_id),
            ],
        )
        .await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let existing = row_to_json(&row)?;
    while rows.next().await?.is_some() {}

    if existing["status"].as_str().unwrap_or("POSTED") == "VOID" {
        return Err(AppError::Conflict(
            "Voided purchase entries cannot be modified".to_string(),
        ));
    }

    if let Some(pid) = payload.project_id {
        crate::db::verify_child(db, org_id, "projects", pid).await?;
    }

    let entry_date = payload
        .entry_date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| existing["entry_date"].as_str().unwrap_or("").to_string());
    let due_date = match payload.due_date {
        Some(ref d) => opt_text(Some(d)),
        None => opt_text(existing["due_date"].as_str()),
    };
    let existing_ref = existing["reference_no"].as_str().unwrap_or("").to_string();
    let reference_no = match payload
        .reference_no
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(new_ref) if new_ref != existing_ref => {
            claim_purchase_ref(db, org_id, "PB", Some(new_ref)).await?
        }
        _ => existing_ref,
    };
    let method = match payload.method {
        Some(ref m) => opt_text(Some(m)),
        None => opt_text(existing["method"].as_str()),
    };
    let note = payload
        .note
        .as_deref()
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| existing["note"].as_str().unwrap_or("").to_string());
    let project_id = match payload.project_id {
        Some(pid) => LibsqlValue::Integer(pid),
        None => existing["project_id"]
            .as_i64()
            .map(LibsqlValue::Integer)
            .unwrap_or(LibsqlValue::Null),
    };
    let merged_meta = crate::db::merge_meta_patch(
        existing.get("meta_json"),
        payload.meta_json.as_ref().filter(|v| v.is_object()),
        &[],
    );
    let meta_json_str = serde_json::to_string(&merged_meta).unwrap_or_else(|_| "{}".to_string());

    let cols = crate::db::table_columns(db, "purchase_entries")
        .await
        .unwrap_or_default();
    if cols.contains("meta_json") {
        db.execute(
            "UPDATE purchase_entries \
             SET entry_date = ?, due_date = ?, reference_no = ?, method = ?, note = ?, project_id = ?, meta_json = ? \
             WHERE org_id = ? AND supplier_id = ? AND id = ?",
            [
                LibsqlValue::Text(entry_date),
                due_date,
                LibsqlValue::Text(reference_no.clone()),
                method,
                LibsqlValue::Text(note),
                project_id,
                LibsqlValue::Text(meta_json_str),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(supplier_id),
                LibsqlValue::Integer(entry_id),
            ],
        )
        .await?;
    } else {
        db.execute(
            "UPDATE purchase_entries \
             SET entry_date = ?, due_date = ?, reference_no = ?, method = ?, note = ?, project_id = ? \
             WHERE org_id = ? AND supplier_id = ? AND id = ?",
            [
                LibsqlValue::Text(entry_date),
                due_date,
                LibsqlValue::Text(reference_no.clone()),
                method,
                LibsqlValue::Text(note),
                project_id,
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(supplier_id),
                LibsqlValue::Integer(entry_id),
            ],
        )
        .await?;
    }

    let _ = emit_event(
        db,
        org_id,
        "supplier.entry_updated",
        "purchase_entries",
        entry_id,
        Some(&json!({ "supplier_id": supplier_id, "reference_no": reference_no })),
        user_id,
    )
    .await;

    get_supplier_statement(db, org_id, supplier_id).await
}

pub async fn void_purchase_entry(
    db: &Connection,
    org_id: i64,
    supplier_id: i64,
    entry_id: i64,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    let _ = get_supplier_row(db, org_id, supplier_id).await?;
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut rows = tx
        .query(
            "SELECT * FROM purchase_entries WHERE org_id = ? AND supplier_id = ? AND id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(supplier_id),
                LibsqlValue::Integer(entry_id),
            ],
        )
        .await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let existing = row_to_json(&row)?;
    while rows.next().await?.is_some() {}

    if existing["status"].as_str().unwrap_or("POSTED") == "VOID" {
        return Err(AppError::Conflict(
            "Purchase entry is already voided".to_string(),
        ));
    }

    tx.execute(
        "UPDATE purchase_entries SET status = 'VOID' WHERE org_id = ? AND supplier_id = ? AND id = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(supplier_id),
            LibsqlValue::Integer(entry_id),
        ],
    )
    .await?;

    // Reverse any inventory restocking linked to this purchase entry.
    tx.execute(
        "DELETE FROM stock_movements WHERE org_id = ? AND reference_type = 'purchase_entry' AND reference_id = ?",
        [LibsqlValue::Integer(org_id), LibsqlValue::Integer(entry_id)],
    )
    .await?;

    emit_event(
        &tx,
        org_id,
        "supplier.entry_voided",
        "purchase_entries",
        entry_id,
        Some(&json!({
            "supplier_id": supplier_id,
            "entry_type": existing["entry_type"],
            "reference_no": existing["reference_no"],
        })),
        user_id,
    )
    .await?;

    tx.commit().await?;
    get_supplier_statement(db, org_id, supplier_id).await
}

pub async fn list_supplier_attachments(
    db: &Connection,
    org_id: i64,
    supplier_id: i64,
) -> Result<Vec<Value>, AppError> {
    let _ = get_supplier_row(db, org_id, supplier_id).await?;
    let mut rows = db
        .query(
            "SELECT id, owner_type, owner_id, filename, mime_type, size_bytes, created_at \
             FROM attachments \
             WHERE org_id = ? AND owner_type = 'supplier' AND owner_id = ? \
             ORDER BY id DESC",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(supplier_id),
            ],
        )
        .await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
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

pub async fn import_suppliers(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    payload: Value,
) -> Result<Value, AppError> {
    let dry_run = payload
        .get("dry_run")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let rows = payload
        .get("rows")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if rows.is_empty() || rows.len() > 500 {
        return Err(AppError::UnprocessableEntity(
            "Supplier import accepts 1 to 500 rows per request".to_string(),
        ));
    }
    let duplicates = payload
        .get("duplicates")
        .and_then(|v| v.as_str())
        .unwrap_or("update");

    let mut errors: Vec<Value> = Vec::new();
    let mut results: Vec<Value> = Vec::new();

    struct ValidSupplierRow {
        idx: usize,
        name: String,
        vendor_code: String,
        category: String,
        status: String,
        primary_contact_name: String,
        primary_contact_role: String,
        phone: String,
        email: String,
        remittance_email: String,
        tax_id: String,
        tax_treatment: String,
        trade_license_no: String,
        trade_license_expiry: String,
        payment_terms_days: i64,
        preferred_payment_method: String,
        credit_limit_note: String,
        address: String,
        notes: String,
        beneficiary_name: String,
        bank_name: String,
        account_number: String,
        iban: String,
        swift_bic: String,
        ifsc_code: String,
        upi_id: String,
    }

    let get_str = |r: &Value, k: &str| -> String {
        r.get(k)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string()
    };

    let mut validated: Vec<Option<ValidSupplierRow>> = Vec::with_capacity(rows.len());
    for (idx, r) in rows.iter().enumerate() {
        let name = get_str(r, "name");
        if name.is_empty() {
            errors.push(json!({
                "index": idx,
                "field": "name",
                "message": "Supplier name is required",
            }));
            results.push(json!({ "index": idx, "action": "error", "supplier_id": Value::Null }));
            validated.push(None);
            continue;
        }
        let terms = match r.get("payment_terms_days") {
            Some(Value::Number(n)) => n.as_i64().unwrap_or(30),
            Some(Value::String(s)) if !s.trim().is_empty() => match s.trim().parse::<i64>() {
                Ok(n) if (0..=365).contains(&n) => n,
                _ => {
                    errors.push(json!({
                        "index": idx,
                        "field": "payment_terms_days",
                        "message": "Payment terms must be an integer between 0 and 365",
                    }));
                    results.push(
                        json!({ "index": idx, "action": "error", "supplier_id": Value::Null }),
                    );
                    validated.push(None);
                    continue;
                }
            },
            _ => 30,
        };
        let license_exp = get_str(r, "trade_license_expiry");
        if !license_exp.is_empty()
            && chrono::NaiveDate::parse_from_str(&license_exp, "%Y-%m-%d").is_err()
        {
            errors.push(json!({
                "index": idx,
                "field": "trade_license_expiry",
                "message": "License expiry date must use YYYY-MM-DD format",
            }));
            results.push(json!({ "index": idx, "action": "error", "supplier_id": Value::Null }));
            validated.push(None);
            continue;
        }

        let status_raw = get_str(r, "status");
        let status = if status_raw.eq_ignore_ascii_case("inactive") {
            "Inactive".to_string()
        } else {
            "Active".to_string()
        };

        validated.push(Some(ValidSupplierRow {
            idx,
            name,
            vendor_code: get_str(r, "vendor_code"),
            category: get_str(r, "category"),
            status,
            primary_contact_name: get_str(r, "primary_contact_name"),
            primary_contact_role: get_str(r, "primary_contact_role"),
            phone: get_str(r, "phone"),
            email: get_str(r, "email"),
            remittance_email: get_str(r, "remittance_email"),
            tax_id: get_str(r, "tax_id"),
            tax_treatment: get_str(r, "tax_treatment"),
            trade_license_no: get_str(r, "trade_license_no"),
            trade_license_expiry: license_exp,
            payment_terms_days: terms.clamp(0, 365),
            preferred_payment_method: get_str(r, "preferred_payment_method"),
            credit_limit_note: get_str(r, "credit_limit_note"),
            address: get_str(r, "address"),
            notes: get_str(r, "notes"),
            beneficiary_name: get_str(r, "beneficiary_name"),
            bank_name: get_str(r, "bank_name"),
            account_number: get_str(r, "account_number"),
            iban: get_str(r, "iban"),
            swift_bic: get_str(r, "swift_bic"),
            ifsc_code: get_str(r, "ifsc_code"),
            upi_id: get_str(r, "upi_id"),
        }));
    }

    // Snapshot existing suppliers for dedup matching
    let mut by_code: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    let mut by_name: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    let mut by_tax: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    let mut existing_meta: std::collections::HashMap<i64, Value> = std::collections::HashMap::new();

    let mut ex_rows = db
        .query(
            "SELECT id, name, tax_id, meta_json FROM suppliers WHERE org_id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    while let Some(r) = ex_rows.next().await? {
        let j = row_to_json(&r)?;
        let id = j.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let name_l = j
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase();
        let tax_l = j
            .get("tax_id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase();
        let meta_val = match j.get("meta_json") {
            Some(Value::String(s)) => {
                serde_json::from_str::<Value>(s).unwrap_or_else(|_| json!({}))
            }
            Some(v) if v.is_object() => v.clone(),
            _ => json!({}),
        };
        let vc_l = meta_val
            .get("vendor_code")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase();
        if !vc_l.is_empty() {
            by_code.entry(vc_l).or_insert(id);
        }
        if !name_l.is_empty() {
            by_name.entry(name_l).or_insert(id);
        }
        if !tax_l.is_empty() {
            by_tax.entry(tax_l).or_insert(id);
        }
        existing_meta.insert(id, meta_val);
    }

    let mut created = 0_i64;
    let mut updated = 0_i64;
    let mut skipped = 0_i64;
    let will_commit = !dry_run && errors.is_empty();
    let mut tx_opt = if will_commit {
        Some(
            db.transaction_with_behavior(libsql::TransactionBehavior::Immediate)
                .await?,
        )
    } else {
        None
    };

    for item in validated.into_iter().flatten() {
        let matched_id = (!item.vendor_code.is_empty())
            .then(|| by_code.get(&item.vendor_code.to_lowercase()).copied())
            .flatten()
            .or_else(|| {
                (!item.tax_id.is_empty())
                    .then(|| by_tax.get(&item.tax_id.to_lowercase()).copied())
                    .flatten()
            })
            .or_else(|| by_name.get(&item.name.to_lowercase()).copied());

        let build_meta_patch = || -> Value {
            let mut m = serde_json::Map::new();
            for (k, v) in [
                ("vendor_code", &item.vendor_code),
                ("category", &item.category),
                ("primary_contact_name", &item.primary_contact_name),
                ("primary_contact_role", &item.primary_contact_role),
                ("remittance_email", &item.remittance_email),
                ("tax_treatment", &item.tax_treatment),
                ("trade_license_no", &item.trade_license_no),
                ("trade_license_expiry", &item.trade_license_expiry),
                ("preferred_payment_method", &item.preferred_payment_method),
                ("credit_limit_note", &item.credit_limit_note),
            ] {
                if !v.is_empty() {
                    m.insert(k.to_string(), json!(v));
                }
            }
            let mut bank = serde_json::Map::new();
            for (k, v) in [
                ("beneficiary_name", &item.beneficiary_name),
                ("bank_name", &item.bank_name),
                ("account_number", &item.account_number),
                ("iban", &item.iban),
                ("swift_bic", &item.swift_bic),
                ("ifsc_code", &item.ifsc_code),
                ("upi_id", &item.upi_id),
            ] {
                if !v.is_empty() {
                    bank.insert(k.to_string(), json!(v));
                }
            }
            if !bank.is_empty() {
                m.insert("bank_details".to_string(), Value::Object(bank));
            }
            Value::Object(m)
        };

        if let Some(eid) = matched_id {
            if duplicates == "skip" {
                skipped += 1;
                results.push(json!({ "index": item.idx, "action": "skip", "supplier_id": eid }));
                continue;
            }
            if let Some(tx) = tx_opt.as_ref() {
                let prev = existing_meta
                    .get(&eid)
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                let merged =
                    crate::db::merge_meta_patch(Some(&prev), Some(&build_meta_patch()), &[]);
                tx.execute(
                    "UPDATE suppliers SET name=?, phone=?, email=?, tax_id=?, payment_terms_days=?, \
                     address=?, notes=?, status=?, meta_json=?, updated_at=datetime('now') \
                     WHERE org_id=? AND id=?",
                    [
                        LibsqlValue::Text(item.name.clone()),
                        LibsqlValue::Text(item.phone.clone()),
                        LibsqlValue::Text(item.email.clone()),
                        LibsqlValue::Text(item.tax_id.clone()),
                        LibsqlValue::Integer(item.payment_terms_days),
                        LibsqlValue::Text(item.address.clone()),
                        LibsqlValue::Text(item.notes.clone()),
                        LibsqlValue::Text(item.status.clone()),
                        LibsqlValue::Text(merged.to_string()),
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(eid),
                    ],
                )
                .await?;
                existing_meta.insert(eid, merged);
            }
            updated += 1;
            results.push(json!({ "index": item.idx, "action": "update", "supplier_id": eid }));
        } else {
            let patch = build_meta_patch();
            let sid = if let Some(tx) = tx_opt.as_ref() {
                tx.execute(
                    "INSERT INTO suppliers (org_id, name, phone, email, tax_id, payment_terms_days, address, notes, status, meta_json) \
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    [
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Text(item.name.clone()),
                        LibsqlValue::Text(item.phone.clone()),
                        LibsqlValue::Text(item.email.clone()),
                        LibsqlValue::Text(item.tax_id.clone()),
                        LibsqlValue::Integer(item.payment_terms_days),
                        LibsqlValue::Text(item.address.clone()),
                        LibsqlValue::Text(item.notes.clone()),
                        LibsqlValue::Text(item.status.clone()),
                        LibsqlValue::Text(patch.to_string()),
                    ],
                )
                .await?;
                let new_id = tx.last_insert_rowid();
                if !item.vendor_code.is_empty() {
                    by_code.insert(item.vendor_code.to_lowercase(), new_id);
                }
                if !item.tax_id.is_empty() {
                    by_tax.insert(item.tax_id.to_lowercase(), new_id);
                }
                by_name.insert(item.name.to_lowercase(), new_id);
                existing_meta.insert(new_id, patch);
                Some(new_id)
            } else {
                None
            };
            created += 1;
            results.push(json!({ "index": item.idx, "action": "create", "supplier_id": sid }));
        }
    }

    if let Some(tx) = tx_opt.take() {
        emit_event(
            &tx,
            org_id,
            "supplier.imported",
            "suppliers",
            org_id,
            Some(&json!({ "created": created, "updated": updated, "skipped": skipped })),
            user_id,
        )
        .await?;
        tx.commit().await?;
    }

    Ok(json!({
        "dry_run": dry_run,
        "created": created,
        "updated": updated,
        "skipped": skipped,
        "errors": errors,
        "warnings": [],
        "results": results,
    }))
}
