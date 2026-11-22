use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

#[allow(dead_code)]
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct LineItemPayload {
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_quantity")]
    pub quantity: f64,
    #[serde(default)]
    pub unit_price: f64,
    #[serde(default = "default_item_type")]
    pub r#type: String,
    #[serde(default)]
    pub item_id: Option<i64>,
}

#[allow(dead_code)]
fn default_quantity() -> f64 {
    1.0
}

#[allow(dead_code)]
fn default_item_type() -> String {
    "standard".to_string()
}

fn default_status() -> String {
    "draft".to_string()
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct DocumentPayload {
    pub kind: String,
    #[serde(default)]
    pub client_id: Option<i64>,
    #[serde(default)]
    pub project_id: Option<i64>,
    #[serde(default)]
    pub reference: Option<String>,
    #[serde(default)]
    pub recipient: Option<String>,
    #[serde(default)]
    pub client_email: String,
    #[serde(default)]
    pub client_address: String,
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default)]
    pub issue_date: Option<String>,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub tax_percent: f64,
    #[serde(default, alias = "lines_json")]
    pub items_json: Value,
    #[serde(default)]
    pub total: f64,
    #[serde(default)]
    pub balance_due: f64,
    #[serde(default)]
    pub meta_json: Value,
}

pub const PRE_ISSUE_STATUSES: &[&str] = &["draft", "open", "pending_approval"];
pub const PAYMENT_DRIVEN_STATUSES: &[&str] = &["partially_paid", "paid", "paid_retention"];
pub const PAYABLE_STATUSES: &[&str] = &["approved", "overdue", "partially_paid", "paid_retention"];
pub const INVOICE_STATUSES: &[&str] = &[
    "draft",
    "open",
    "pending_approval",
    "approved",
    "overdue",
    "partially_paid",
    "paid",
    "paid_retention",
    "void",
];
pub const QUOTE_STATUSES: &[&str] = &["draft", "open", "pending_approval", "approved", "rejected"];

pub fn normalize_status(status: &str) -> String {
    match status {
        "issued" => "approved".to_string(),
        "cancelled" => "void".to_string(),
        other => other.to_string(),
    }
}

pub fn normalize_currency(val: Option<&str>) -> Option<String> {
    let text = val?.trim();
    if text.is_empty() {
        return None;
    }
    match text {
        "₹" | "Rs" | "Rs." => Some("INR".to_string()),
        "$" => Some("USD".to_string()),
        "€" => Some("EUR".to_string()),
        "£" => Some("GBP".to_string()),
        "¥" => Some("JPY".to_string()),
        "د.إ" => Some("AED".to_string()),
        "ر.س" => Some("SAR".to_string()),
        _ => {
            let upper = text.to_uppercase();
            if upper.len() == 3 && upper.chars().all(|c| c.is_ascii_alphabetic()) {
                Some(upper)
            } else {
                None
            }
        }
    }
}

pub fn currency_exponent(code: Option<&str>) -> i32 {
    match code {
        Some("JPY") | Some("KRW") | Some("VND") => 0,
        Some("KWD") | Some("BHD") | Some("OMR") => 3,
        _ => 2,
    }
}

pub fn to_minor(value: f64, exponent: i32) -> i64 {
    let scale = 10f64.powi(exponent);
    let sign = if value < 0.0 { -1.0 } else { 1.0 };
    (sign * (value.abs() * scale + 0.5 + 1e-9).floor()) as i64
}

pub fn from_minor(minor: i64, exponent: i32) -> f64 {
    let scale = 10f64.powi(exponent);
    minor as f64 / scale
}

pub fn pct_milli(percent: f64) -> i64 {
    let sign = if percent < 0.0 { -1.0 } else { 1.0 };
    (sign * (percent.abs() * 1000.0 + 0.5 + 1e-9).floor()) as i64
}

pub fn percent_of(base_minor: i64, percent: f64) -> i64 {
    let numerator = base_minor * pct_milli(percent);
    if numerator < 0 {
        -((-numerator + 50_000) / 100_000)
    } else {
        (numerator + 50_000) / 100_000
    }
}

pub fn line_total_minor(item_type: &str, quantity: f64, unit_price: f64, exponent: i32) -> i64 {
    if item_type == "descriptionOnly" {
        return 0;
    }
    if item_type == "flatFee" {
        return to_minor(unit_price, exponent);
    }
    to_minor(quantity * unit_price, exponent)
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy)]
pub struct Breakdown {
    pub subtotal: i64,
    pub discount: i64,
    pub net: i64,
    pub tax: i64,
    pub shipping: i64,
    pub adjustment: i64,
    pub round_off: i64,
    pub total: i64,
    pub retention: i64,
    pub balance: i64,
}

#[allow(clippy::too_many_arguments)]
pub fn compute_breakdown(
    subtotal_minor: i64,
    exponent: i32,
    discount_value: f64,
    discount_is_percent: bool,
    tax_percent: f64,
    shipping_charges: f64,
    adjustment: f64,
    round_off: f64,
    retention_percent: f64,
) -> Breakdown {
    let discount = if discount_is_percent {
        percent_of(subtotal_minor, discount_value)
    } else {
        to_minor(discount_value, exponent)
    };
    let net = subtotal_minor - discount;
    let tax = percent_of(net, tax_percent);
    let shipping = to_minor(shipping_charges, exponent);
    let adjust = to_minor(adjustment, exponent);
    let rounding = to_minor(round_off, exponent);
    let total = net + tax + shipping + adjust + rounding;
    let retention = percent_of(total, retention_percent);
    let balance = total - retention;
    Breakdown {
        subtotal: subtotal_minor,
        discount,
        net,
        tax,
        shipping,
        adjustment: adjust,
        round_off: rounding,
        total,
        retention,
        balance,
    }
}

pub fn allowed_transitions(
    kind: &str,
    current: &str,
    paid_total: f64,
    may_manage: bool,
) -> Vec<String> {
    let mut targets: Vec<String> = match (kind, current) {
        ("invoice", "draft") | ("invoice", "open") | ("invoice", "pending_approval") => {
            let mut list = vec!["draft", "open", "pending_approval", "approved"];
            list.retain(|s| *s != current);
            list.into_iter().map(String::from).collect()
        }
        ("invoice", "approved") => vec!["overdue".to_string(), "void".to_string()],
        ("invoice", "overdue") => vec!["approved".to_string(), "void".to_string()],
        ("invoice", "partially_paid") | ("invoice", "paid") | ("invoice", "paid_retention") => {
            if paid_total <= 0.0 {
                vec!["approved".to_string()]
            } else {
                vec![]
            }
        }
        ("invoice", "void") => vec![],
        ("quote", "draft") | ("quote", "open") | ("quote", "pending_approval") => {
            let mut list = vec!["draft", "open", "pending_approval", "approved", "rejected"];
            list.retain(|s| *s != current);
            list.into_iter().map(String::from).collect()
        }
        ("quote", "approved") => vec![],
        ("quote", "rejected") => vec!["draft".to_string()],
        _ => {
            let mut list = vec!["draft", "open", "pending_approval", "approved"];
            list.retain(|s| *s != current);
            list.into_iter().map(String::from).collect()
        }
    };

    if paid_total > 0.0 {
        targets.retain(|s| s != "void");
    }

    if !may_manage {
        targets.retain(|s| PRE_ISSUE_STATUSES.contains(&s.as_str()));
    }

    let status_order = [
        "draft",
        "open",
        "pending_approval",
        "approved",
        "overdue",
        "partially_paid",
        "paid",
        "paid_retention",
        "void",
        "rejected",
    ];
    let mut ordered = Vec::new();
    for s in status_order {
        if targets.iter().any(|t| t == s) {
            ordered.push(s.to_string());
        }
    }
    ordered
}

pub fn check_transition(
    kind: &str,
    current: &str,
    target: &str,
    paid_total: f64,
    may_manage: bool,
) -> Result<(), AppError> {
    if target == current {
        return Ok(());
    }
    if kind == "invoice" && PAYMENT_DRIVEN_STATUSES.contains(&target) {
        return Err(AppError::UnprocessableEntity(
            "Invoice paid statuses are calculated from payments".to_string(),
        ));
    }
    let allowed_for_actor = allowed_transitions(kind, current, paid_total, may_manage);
    if allowed_for_actor.iter().any(|t| t == target) {
        return Ok(());
    }
    let allowed_for_manager = allowed_transitions(kind, current, paid_total, true);
    if allowed_for_manager.iter().any(|t| t == target) {
        return Err(AppError::CustomForbidden(format!(
            "Only an owner or admin can move a {} from {} to {}",
            kind, current, target
        )));
    }
    Err(AppError::UnprocessableEntity(format!(
        "A {} cannot move from {} to {}",
        kind, current, target
    )))
}

pub async fn claim_reference(
    db: &Connection,
    org_id: i64,
    kind: &str,
    requested: Option<&str>,
) -> Result<String, AppError> {
    let requested = requested.unwrap_or("").trim();
    if !requested.is_empty() {
        let stmt = db
            .prepare("SELECT 1 FROM documents WHERE org_id = ? AND kind = ? AND reference = ?")
            .await?;
        let mut rows = stmt
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(kind.to_string()),
                LibsqlValue::Text(requested.to_string()),
            ])
            .await?;
        if rows.next().await?.is_some() {
            let cap_kind = if kind == "invoice" {
                "Invoice"
            } else {
                "Quote"
            };
            return Err(AppError::Conflict(format!(
                "{} number {} is already in use",
                cap_kind, requested
            )));
        }
        return Ok(requested.to_string());
    }

    let (prefix_col, counter_col) = if kind == "invoice" {
        ("invoice_number_prefix", "next_invoice_number")
    } else {
        ("quote_number_prefix", "next_quote_number")
    };

    for _ in 0..50 {
        let sql = format!(
            "UPDATE orgs SET {counter_col} = {counter_col} + 1 WHERE id = ? RETURNING {prefix_col} AS prefix, {counter_col} - 1 AS number"
        );
        let stmt = db.prepare(&sql).await?;
        let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;
        let (prefix, number) = match rows.next().await? {
            Some(row) => {
                let j = row_to_json(&row)?;
                let prefix = j
                    .get("prefix")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let number = j.get("number").and_then(|v| v.as_i64()).unwrap_or(1);
                (prefix, number)
            }
            None => return Err(AppError::NotFound),
        };

        let candidate = format!("{}{:04}", prefix, number);
        let check_stmt = db
            .prepare("SELECT 1 FROM documents WHERE org_id = ? AND kind = ? AND reference = ?")
            .await?;
        let mut check_rows = check_stmt
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(kind.to_string()),
                LibsqlValue::Text(candidate.clone()),
            ])
            .await?;

        if check_rows.next().await?.is_none() {
            return Ok(candidate);
        }
    }

    Err(AppError::Conflict(
        "Could not allocate a free document number; check the numbering settings".to_string(),
    ))
}

pub async fn get_document_columns(db: &Connection) -> Result<HashSet<String>, AppError> {
    let stmt = db.prepare("PRAGMA table_info(documents)").await?;
    let mut rows = stmt.query(()).await?;
    let mut cols = HashSet::new();
    while let Some(row) = rows.next().await? {
        if let Ok(LibsqlValue::Text(name)) = row.get_value(1) {
            cols.insert(name);
        }
    }
    Ok(cols)
}

pub async fn list_by_org_and_kind(
    db: &Connection,
    org_id: i64,
    kind: &str,
    client_id: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = "SELECT * FROM documents WHERE org_id = ? AND kind = ?".to_string();
    let mut args = vec![
        LibsqlValue::Integer(org_id),
        LibsqlValue::Text(kind.to_string()),
    ];

    if let Some(cid) = client_id {
        sql.push_str(
            " AND (client_id = ? OR project_id IN (SELECT id FROM projects WHERE client_id = ?))",
        );
        args.push(LibsqlValue::Integer(cid));
        args.push(LibsqlValue::Integer(cid));
    }

    sql.push_str(" ORDER BY created_at DESC, id DESC");

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(args).await?;
    let mut documents = Vec::new();

    while let Some(row) = rows.next().await? {
        let mut doc = row_to_json(&row)?;
        if let Some(doc_obj) = doc.as_object_mut()
            && let Some(items) = doc_obj.get("items_json").cloned()
            && !doc_obj.contains_key("lines_json")
        {
            doc_obj.insert("lines_json".to_string(), items);
        }
        documents.push(doc);
    }

    Ok(documents)
}

pub async fn find_by_id(
    db: &Connection,
    org_id: i64,
    document_id: i64,
) -> Result<Option<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM documents WHERE org_id = ? AND id = ?")
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(document_id),
        ])
        .await?;

    if let Some(row) = rows.next().await? {
        Ok(Some(row_to_json(&row)?))
    } else {
        Ok(None)
    }
}

pub async fn find_by_id_with_client(
    db: &Connection,
    org_id: i64,
    document_id: i64,
) -> Result<Option<Value>, AppError> {
    let row = match find_by_id(db, org_id, document_id).await? {
        Some(r) => r,
        None => return Ok(None),
    };

    let mut doc_obj = match row {
        Value::Object(map) => map,
        _ => return Ok(Some(row)),
    };

    if let Some(items) = doc_obj.get("items_json").cloned() {
        if !doc_obj.contains_key("lines_json") {
            doc_obj.insert("lines_json".to_string(), items);
        }
    } else if let Some(lines) = doc_obj.get("lines_json").cloned()
        && !doc_obj.contains_key("items_json")
    {
        doc_obj.insert("items_json".to_string(), lines);
    }

    if let Some(cid) = doc_obj.get("client_id").and_then(|v| v.as_i64())
        && let Ok(Some(client)) = crate::db::clients::find_by_id(db, org_id, cid).await
    {
        doc_obj.insert("client".to_string(), client);
    }

    Ok(Some(Value::Object(doc_obj)))
}

#[allow(dead_code)]
pub async fn save_document(
    db: &Connection,
    org_id: i64,
    payload: DocumentPayload,
    document_id: Option<i64>,
    user_id: i64,
) -> Result<Value, AppError> {
    save_document_with_opts(db, org_id, payload, document_id, user_id, true).await
}

pub async fn save_document_with_opts(
    db: &Connection,
    org_id: i64,
    payload: DocumentPayload,
    document_id: Option<i64>,
    user_id: i64,
    may_manage: bool,
) -> Result<Value, AppError> {
    if payload.kind != "quote" && payload.kind != "invoice" {
        return Err(AppError::UnprocessableEntity(
            "kind must be quote or invoice".to_string(),
        ));
    }

    if let Some(cid) = payload.client_id
        && crate::db::clients::find_by_id(db, org_id, cid)
            .await?
            .is_none()
    {
        return Err(AppError::ResourceNotFound);
    }

    if let Some(pid) = payload.project_id
        && crate::db::projects::find_by_id(db, org_id, pid)
            .await?
            .is_none()
    {
        return Err(AppError::ResourceNotFound);
    }

    let previous = if let Some(id) = document_id {
        match find_by_id(db, org_id, id).await? {
            Some(doc) => Some(doc),
            None => return Err(AppError::ResourceNotFound),
        }
    } else {
        None
    };

    let previous_kind = previous
        .as_ref()
        .and_then(|p| p.get("kind"))
        .and_then(|v| v.as_str());
    if let Some(pk) = previous_kind
        && pk != payload.kind
    {
        return Err(AppError::UnprocessableEntity(
            "Document kind cannot change".to_string(),
        ));
    }

    let meta_obj = payload.meta_json.as_object();
    let expected_updated_at = meta_obj
        .and_then(|m| m.get("expected_updated_at"))
        .and_then(|v| v.as_str());

    if let Some(expected_ts) = expected_updated_at
        && let Some(prev) = &previous
    {
        let current_ts = prev
            .get("updated_at")
            .and_then(|v| v.as_str())
            .or_else(|| prev.get("created_at").and_then(|v| v.as_str()))
            .unwrap_or("");
        if expected_ts != current_ts {
            return Err(AppError::Conflict(
                "This document was changed by someone else. Reload it and try again.".to_string(),
            ));
        }
    }

    let status = normalize_status(&payload.status);
    let valid_statuses = if payload.kind == "invoice" {
        INVOICE_STATUSES
    } else {
        QUOTE_STATUSES
    };

    if !valid_statuses.contains(&status.as_str()) {
        return Err(AppError::UnprocessableEntity(format!(
            "'{}' is not a valid {} status",
            payload.status, payload.kind
        )));
    }

    let final_status = if let Some(prev) = &previous {
        let prev_status = prev
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("draft");
        if status != prev_status {
            check_transition(&payload.kind, prev_status, &status, 0.0, may_manage)?;
        }
        status
    } else {
        if !PRE_ISSUE_STATUSES.contains(&status.as_str()) {
            if status == "approved" {
                if !may_manage {
                    return Err(AppError::CustomForbidden(format!(
                        "Only an owner or admin can create an approved {}",
                        payload.kind
                    )));
                }
            } else {
                return Err(AppError::UnprocessableEntity(format!(
                    "A new {} cannot start as {}",
                    payload.kind, status
                )));
            }
        }
        status
    };

    let currency = meta_obj
        .and_then(|m| m.get("currency"))
        .and_then(|v| v.as_str())
        .and_then(|s| normalize_currency(Some(s)))
        .or_else(|| {
            previous
                .as_ref()
                .and_then(|p| p.get("currency"))
                .and_then(|v| v.as_str())
                .and_then(|s| normalize_currency(Some(s)))
        })
        .unwrap_or_else(|| "INR".to_string());
    let exponent = currency_exponent(Some(&currency));

    let discount_value = meta_obj
        .and_then(|m| m.get("discount_value"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let discount_is_percent = meta_obj
        .and_then(|m| m.get("discount_is_percent"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let retention_percent = meta_obj
        .and_then(|m| m.get("retention_percent"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let retention_status = meta_obj
        .and_then(|m| m.get("retention_status"))
        .and_then(|v| v.as_str())
        .unwrap_or("held")
        .to_string();
    let shipping_charges = meta_obj
        .and_then(|m| m.get("shipping_charges"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let adjustment = meta_obj
        .and_then(|m| m.get("adjustment"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let round_off = meta_obj
        .and_then(|m| m.get("round_off"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);

    let (items_json_val, subtotal_minor) = if let Some(arr) = payload.items_json.as_array() {
        let mut subtotal = 0i64;
        let mut list = Vec::new();
        for item in arr {
            let itype = item
                .get("type")
                .and_then(|v| v.as_str())
                .unwrap_or("standard");
            let desc = item
                .get("description")
                .or_else(|| item.get("desc"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let qty = item
                .get("quantity")
                .or_else(|| item.get("qty"))
                .and_then(|v| v.as_f64())
                .unwrap_or(1.0);
            let price = item
                .get("unitPrice")
                .or_else(|| item.get("unit_price"))
                .or_else(|| item.get("rate"))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            subtotal += line_total_minor(itype, qty, price, exponent);
            let mut obj = json!({
                "description": desc,
                "quantity": qty,
                "unitPrice": price,
                "type": itype,
            });
            if let Some(iid) = item
                .get("itemId")
                .or_else(|| item.get("item_id"))
                .and_then(|v| v.as_i64())
            {
                obj["itemId"] = json!(iid);
            }
            list.push(obj);
        }
        if subtotal == 0 && payload.total > 0.0 {
            subtotal = to_minor(payload.total, exponent);
        }
        (json!(list), subtotal)
    } else {
        let subtotal = if payload.total > 0.0 {
            to_minor(payload.total, exponent)
        } else {
            0i64
        };
        (json!([]), subtotal)
    };

    let b = compute_breakdown(
        subtotal_minor,
        exponent,
        discount_value,
        discount_is_percent,
        payload.tax_percent,
        shipping_charges,
        adjustment,
        round_off,
        retention_percent,
    );

    let total = if payload.total > 0.0 && subtotal_minor == to_minor(payload.total, exponent) {
        payload.total
    } else {
        from_minor(b.total, exponent)
    };
    let retention_amount = from_minor(b.retention, exponent);
    let balance_due =
        if payload.balance_due > 0.0 && subtotal_minor == to_minor(payload.total, exponent) {
            payload.balance_due
        } else {
            from_minor(b.balance, exponent)
        };

    let reference = if previous.is_none() {
        claim_reference(db, org_id, &payload.kind, payload.reference.as_deref()).await?
    } else {
        match &payload.reference {
            Some(r) if !r.trim().is_empty() => r.trim().to_string(),
            _ => previous
                .as_ref()
                .and_then(|p| p.get("reference"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
        }
    };

    let existing_columns = get_document_columns(db).await?;

    let meta_json_str =
        serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());
    let items_json_str =
        serde_json::to_string(&items_json_val).unwrap_or_else(|_| "[]".to_string());

    let final_id;

    if let Some(id) = document_id {
        let mut set_clauses = vec![
            "client_id=?".to_string(),
            "project_id=?".to_string(),
            "reference=?".to_string(),
            "recipient=?".to_string(),
            "client_email=?".to_string(),
            "client_address=?".to_string(),
            "status=?".to_string(),
            "issue_date=?".to_string(),
            "due_date=?".to_string(),
            "notes=?".to_string(),
            "tax_percent=?".to_string(),
            "items_json=?".to_string(),
            "total=?".to_string(),
            "balance_due=?".to_string(),
            "meta_json=?".to_string(),
            "updated_at=datetime('now')".to_string(),
        ];

        let mut args: Vec<LibsqlValue> = vec![
            payload
                .client_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            payload
                .project_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(reference.clone()),
            payload
                .recipient
                .clone()
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(payload.client_email.clone()),
            LibsqlValue::Text(payload.client_address.clone()),
            LibsqlValue::Text(final_status.clone()),
            payload
                .issue_date
                .clone()
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
            payload
                .due_date
                .clone()
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(payload.notes.clone()),
            LibsqlValue::Real(payload.tax_percent),
            LibsqlValue::Text(items_json_str.clone()),
            LibsqlValue::Real(total),
            LibsqlValue::Real(balance_due),
            LibsqlValue::Text(meta_json_str.clone()),
        ];

        if existing_columns.contains("retention_percent") {
            set_clauses.push("retention_percent=?".to_string());
            args.push(LibsqlValue::Real(retention_percent));
        }
        if existing_columns.contains("retention_amount") {
            set_clauses.push("retention_amount=?".to_string());
            args.push(LibsqlValue::Real(retention_amount));
        }
        if existing_columns.contains("retention_status") {
            set_clauses.push("retention_status=?".to_string());
            args.push(LibsqlValue::Text(retention_status.clone()));
        }
        if existing_columns.contains("currency") {
            set_clauses.push("currency=?".to_string());
            args.push(LibsqlValue::Text(currency.clone()));
        }
        if existing_columns.contains("total_minor") {
            set_clauses.push("total_minor=?".to_string());
            args.push(LibsqlValue::Integer(b.total));
        }
        if existing_columns.contains("balance_due_minor") {
            set_clauses.push("balance_due_minor=?".to_string());
            args.push(LibsqlValue::Integer(b.balance));
        }

        let sql = format!(
            "UPDATE documents SET {} WHERE org_id=? AND id=? RETURNING id",
            set_clauses.join(", ")
        );
        args.push(LibsqlValue::Integer(org_id));
        args.push(LibsqlValue::Integer(id));

        let stmt = db.prepare(&sql).await?;
        let mut rows = stmt.query(args).await?;
        if let Some(row) = rows.next().await? {
            let row_json = row_to_json(&row)?;
            final_id = row_json.get("id").and_then(|v| v.as_i64()).unwrap_or(id);
        } else {
            final_id = id;
        }
    } else {
        let mut cols = vec![
            "org_id".to_string(),
            "client_id".to_string(),
            "project_id".to_string(),
            "kind".to_string(),
            "reference".to_string(),
            "recipient".to_string(),
            "client_email".to_string(),
            "client_address".to_string(),
            "status".to_string(),
            "issue_date".to_string(),
            "due_date".to_string(),
            "notes".to_string(),
            "tax_percent".to_string(),
            "items_json".to_string(),
            "total".to_string(),
            "balance_due".to_string(),
            "created_by_user_id".to_string(),
            "meta_json".to_string(),
        ];

        let mut args: Vec<LibsqlValue> = vec![
            LibsqlValue::Integer(org_id),
            payload
                .client_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            payload
                .project_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(payload.kind.clone()),
            LibsqlValue::Text(reference.clone()),
            payload
                .recipient
                .clone()
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(payload.client_email.clone()),
            LibsqlValue::Text(payload.client_address.clone()),
            LibsqlValue::Text(final_status.clone()),
            payload
                .issue_date
                .clone()
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
            payload
                .due_date
                .clone()
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(payload.notes.clone()),
            LibsqlValue::Real(payload.tax_percent),
            LibsqlValue::Text(items_json_str.clone()),
            LibsqlValue::Real(total),
            LibsqlValue::Real(balance_due),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text(meta_json_str.clone()),
        ];

        if existing_columns.contains("retention_percent") {
            cols.push("retention_percent".to_string());
            args.push(LibsqlValue::Real(retention_percent));
        }
        if existing_columns.contains("retention_amount") {
            cols.push("retention_amount".to_string());
            args.push(LibsqlValue::Real(retention_amount));
        }
        if existing_columns.contains("retention_status") {
            cols.push("retention_status".to_string());
            args.push(LibsqlValue::Text(retention_status.clone()));
        }
        if existing_columns.contains("currency") {
            cols.push("currency".to_string());
            args.push(LibsqlValue::Text(currency.clone()));
        }
        if existing_columns.contains("total_minor") {
            cols.push("total_minor".to_string());
            args.push(LibsqlValue::Integer(b.total));
        }
        if existing_columns.contains("balance_due_minor") {
            cols.push("balance_due_minor".to_string());
            args.push(LibsqlValue::Integer(b.balance));
        }

        let placeholders = vec!["?"; cols.len()].join(", ");
        let sql = format!(
            "INSERT INTO documents ({}) VALUES ({}) RETURNING id",
            cols.join(", "),
            placeholders
        );

        let stmt = db.prepare(&sql).await?;
        let mut rows = stmt.query(args).await?;
        if let Some(row) = rows.next().await? {
            let row_json = row_to_json(&row)?;
            final_id = row_json
                .get("id")
                .and_then(|v| v.as_i64())
                .ok_or_else(|| AppError::Internal("Insert failed to return ID".to_string()))?;
        } else {
            return Err(AppError::Internal("Insert failed to return ID".to_string()));
        }
    }

    let event_type = if document_id.is_none() {
        "document.created"
    } else {
        "document.updated"
    };

    let event_payload = json!({
        "kind": payload.kind,
        "total": total,
        "status": final_status,
        "reference": reference,
    });

    emit_event(
        db,
        org_id,
        event_type,
        "documents",
        final_id,
        Some(&event_payload),
        Some(user_id),
    )
    .await?;

    if let Some(prev) = &previous {
        let prev_status = prev
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("draft");
        if prev_status != final_status {
            emit_event(
                db,
                org_id,
                "document.status_changed",
                "documents",
                final_id,
                Some(&json!({ "from": prev_status, "to": final_status })),
                Some(user_id),
            )
            .await?;
        }
    }

    match find_by_id_with_client(db, org_id, final_id).await? {
        Some(doc) => Ok(doc),
        None => Err(AppError::Internal(
            "Failed to read back saved document".to_string(),
        )),
    }
}

pub async fn set_document_status(
    db: &Connection,
    org_id: i64,
    document_id: i64,
    new_status: &str,
    user_id: i64,
    may_manage: bool,
) -> Result<Value, AppError> {
    let document = match find_by_id(db, org_id, document_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };

    let kind = document
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("invoice");
    let current = document
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("draft");
    let target = normalize_status(new_status);

    let valid_statuses = if kind == "invoice" {
        INVOICE_STATUSES
    } else {
        QUOTE_STATUSES
    };

    if !valid_statuses.contains(&target.as_str()) {
        return Err(AppError::UnprocessableEntity(format!(
            "'{}' is not a valid {} status",
            new_status, kind
        )));
    }

    let paid_total = 0.0;

    check_transition(kind, current, &target, paid_total, may_manage)?;

    let existing_columns = get_document_columns(db).await?;

    if target == "void" {
        let sql = if existing_columns.contains("balance_due_minor") {
            "UPDATE documents SET status='void', balance_due=0, balance_due_minor=0, updated_at=datetime('now') WHERE id=? AND org_id=?"
        } else {
            "UPDATE documents SET status='void', balance_due=0, updated_at=datetime('now') WHERE id=? AND org_id=?"
        };
        let stmt = db.prepare(sql).await?;
        stmt.query([
            LibsqlValue::Integer(document_id),
            LibsqlValue::Integer(org_id),
        ])
        .await?;

        let _ = db
            .prepare(
                "UPDATE project_milestones SET status='Pending', invoice_id=NULL WHERE invoice_id = ? \
                 AND project_id IN (SELECT id FROM projects WHERE org_id = ?)",
            )
            .await?
            .query([
                LibsqlValue::Integer(document_id),
                LibsqlValue::Integer(org_id),
            ])
            .await;
    } else {
        let stmt = db
            .prepare(
                "UPDATE documents SET status=?, updated_at=datetime('now') WHERE id=? AND org_id=?",
            )
            .await?;
        stmt.query([
            LibsqlValue::Text(target.clone()),
            LibsqlValue::Integer(document_id),
            LibsqlValue::Integer(org_id),
        ])
        .await?;
    }

    if current != target {
        let status_payload = json!({ "from": current, "to": target });
        emit_event(
            db,
            org_id,
            "document.status_changed",
            "documents",
            document_id,
            Some(&status_payload),
            Some(user_id),
        )
        .await?;

        if target == "void" {
            let void_payload = json!({
                "reference": document.get("reference"),
                "total": document.get("total"),
            });
            emit_event(
                db,
                org_id,
                "document.voided",
                "documents",
                document_id,
                Some(&void_payload),
                Some(user_id),
            )
            .await?;
        }
    }

    match find_by_id_with_client(db, org_id, document_id).await? {
        Some(doc) => Ok(doc),
        None => Err(AppError::ResourceNotFound),
    }
}

pub async fn document_transitions(
    db: &Connection,
    org_id: i64,
    document_id: i64,
    may_manage: bool,
) -> Result<Value, AppError> {
    let document = match find_by_id(db, org_id, document_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };

    let kind = document
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("invoice");
    let current = document
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("draft");
    let paid_total = 0.0;

    let allowed = allowed_transitions(kind, current, paid_total, may_manage);

    Ok(json!({
        "kind": kind,
        "status": current,
        "allowed": allowed,
        "money_locked": kind == "invoice" && !PRE_ISSUE_STATUSES.contains(&current),
        "can_record_payment": kind == "invoice" && PAYABLE_STATUSES.contains(&current),
    }))
}

pub async fn convert_quote_to_invoice(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    quote_id: i64,
    payload: DocumentPayload,
) -> Result<Value, AppError> {
    if payload.kind != "invoice" {
        return Err(AppError::UnprocessableEntity(
            "Conversion payload must be an invoice".to_string(),
        ));
    }

    let quote = match find_by_id(db, org_id, quote_id).await? {
        Some(q) => q,
        None => return Err(AppError::ResourceNotFound),
    };

    let quote_kind = quote.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    if quote_kind != "quote" {
        return Err(AppError::UnprocessableEntity(
            "Only quotes can be converted".to_string(),
        ));
    }

    let quote_status = quote.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if quote_status != "approved" {
        return Err(AppError::UnprocessableEntity(
            "Quote must be approved before creating an invoice".to_string(),
        ));
    }

    let invoice = save_document_with_opts(db, org_id, payload, None, user_id, true).await?;

    let stmt = db
        .prepare(
            "UPDATE documents SET status='approved', updated_at=datetime('now') WHERE id=? AND org_id=?",
        )
        .await?;
    stmt.query([LibsqlValue::Integer(quote_id), LibsqlValue::Integer(org_id)])
        .await?;

    emit_event(
        db,
        org_id,
        "quote.converted_to_invoice",
        "documents",
        quote_id,
        Some(&json!({ "quote_status_from": quote_status })),
        Some(user_id),
    )
    .await?;

    let updated_quote = find_by_id_with_client(db, org_id, quote_id)
        .await?
        .unwrap_or(quote);

    Ok(json!({
        "invoice": invoice,
        "quote": updated_quote,
    }))
}

#[allow(dead_code)]
pub async fn delete_document(
    db: &Connection,
    org_id: i64,
    document_id: i64,
    user_id: i64,
) -> Result<(), AppError> {
    if find_by_id(db, org_id, document_id).await?.is_none() {
        return Err(AppError::ResourceNotFound);
    }

    let stmt = db
        .prepare("DELETE FROM documents WHERE org_id = ? AND id = ?")
        .await?;
    stmt.query([
        LibsqlValue::Integer(org_id),
        LibsqlValue::Integer(document_id),
    ])
    .await?;

    emit_event(
        db,
        org_id,
        "document.deleted",
        "documents",
        document_id,
        None,
        Some(user_id),
    )
    .await?;

    Ok(())
}
