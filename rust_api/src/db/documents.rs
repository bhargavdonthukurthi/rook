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

fn default_pdf_layout() -> String {
    "letterhead".to_string()
}

fn default_retention_status() -> String {
    "held".to_string()
}

fn default_true() -> bool {
    true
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
    #[serde(default, alias = "lines_json", alias = "lines", alias = "items")]
    pub items_json: Value,
    #[serde(default)]
    pub total: f64,
    #[serde(default)]
    pub balance_due: f64,
    #[serde(default)]
    pub project: String,
    #[serde(default)]
    pub payment_terms: String,
    #[serde(default)]
    pub bank_details: String,
    #[serde(default = "default_pdf_layout")]
    pub pdf_layout: String,
    #[serde(default)]
    pub retention_percent: f64,
    #[serde(default)]
    pub retention_amount: f64,
    #[serde(default)]
    pub retention_release_date: Option<String>,
    #[serde(default = "default_retention_status")]
    pub retention_status: String,
    #[serde(default)]
    pub discount_value: f64,
    #[serde(default = "default_true")]
    pub discount_is_percent: bool,
    #[serde(default)]
    pub shipping_charges: f64,
    #[serde(default)]
    pub adjustment: f64,
    #[serde(default)]
    pub round_off: f64,
    #[serde(default)]
    pub expected_updated_at: Option<String>,
    #[serde(default)]
    pub currency: Option<String>,
    #[serde(default)]
    pub meta_json: Value,
}

impl Default for DocumentPayload {
    fn default() -> Self {
        DocumentPayload {
            kind: "invoice".to_string(),
            client_id: None,
            project_id: None,
            reference: None,
            recipient: None,
            client_email: String::new(),
            client_address: String::new(),
            status: default_status(),
            issue_date: None,
            due_date: None,
            notes: String::new(),
            tax_percent: 0.0,
            items_json: json!([]),
            total: 0.0,
            balance_due: 0.0,
            project: String::new(),
            payment_terms: String::new(),
            bank_details: String::new(),
            pdf_layout: default_pdf_layout(),
            retention_percent: 0.0,
            retention_amount: 0.0,
            retention_release_date: None,
            retention_status: default_retention_status(),
            discount_value: 0.0,
            discount_is_percent: true,
            shipping_charges: 0.0,
            adjustment: 0.0,
            round_off: 0.0,
            expected_updated_at: None,
            currency: None,
            meta_json: json!({}),
        }
    }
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

fn parse_table_number(raw: &str) -> f64 {
    let mut s = raw.trim();
    if s.is_empty() {
        return 0.0;
    }
    for sym in ['$', '€', '£', '¥', '₹'] {
        if let Some(rest) = s.strip_prefix(sym) {
            s = rest.trim_start();
            break;
        }
    }
    if s.len() > 3
        && s.as_bytes()[..3].iter().all(|b| b.is_ascii_uppercase())
        && s.as_bytes()[3].is_ascii_whitespace()
    {
        s = s[3..].trim_start();
    }
    let normalized: String = s
        .chars()
        .filter(|&c| c != ',' && !c.is_ascii_whitespace())
        .collect();
    let unsigned = normalized.strip_prefix('-').unwrap_or(&normalized);
    if unsigned.is_empty() {
        return 0.0;
    }
    let mut dot_count = 0usize;
    let mut digit_count = 0usize;
    for b in unsigned.bytes() {
        if b.is_ascii_digit() {
            digit_count += 1;
        } else if b == b'.' {
            dot_count += 1;
            if dot_count > 1 {
                return 0.0;
            }
        } else {
            return 0.0;
        }
    }
    if digit_count == 0 {
        return 0.0;
    }
    match normalized.parse::<f64>() {
        Ok(v) if v.is_finite() => v,
        _ => 0.0,
    }
}

fn single_custom_table_subtotal_minor(table: &serde_json::Map<String, Value>, exponent: i32) -> i64 {
    let headers_len = table
        .get("headers")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    let col_idx = |camel: &str, snake: &str| -> Option<usize> {
        table
            .get(camel)
            .or_else(|| table.get(snake))
            .and_then(|v| v.as_i64())
            .and_then(|n| usize::try_from(n).ok())
            .filter(|&i| i < headers_len)
    };
    let amount_col = col_idx("amountColumnIndex", "amount_column_index");
    let Some(amt_idx) = amount_col else {
        return 0;
    };
    let qty_col = col_idx("quantityColumnIndex", "quantity_column_index");
    let rate_col = col_idx("rateColumnIndex", "rate_column_index");
    let auto_amount = matches!((qty_col, rate_col), (Some(q), Some(r)) if q != r);

    let Some(rows) = table.get("rows").and_then(|v| v.as_array()) else {
        return 0;
    };
    let mut sum = 0i64;
    for row_val in rows {
        let Some(row) = row_val.as_array() else {
            continue;
        };
        let cell = |idx: usize| -> &str { row.get(idx).and_then(|v| v.as_str()).unwrap_or("") };
        // Skip merged section banner rows (`["Section", "<<", "<<", ...]`).
        let is_banner = row.len() > 1
            && (row[1..].iter().all(|c| c.as_str() == Some("<<"))
                || (auto_amount
                    && amt_idx > 0
                    && amt_idx < row.len()
                    && cell(amt_idx).is_empty()
                    && row.len() > 2
                    && row
                        .iter()
                        .enumerate()
                        .all(|(i, c)| i == 0 || i == amt_idx || c.as_str() == Some("<<"))));
        if is_banner {
            continue;
        }
        let amount = if let (Some(q), Some(r)) = (qty_col, rate_col)
            && q != r
        {
            parse_table_number(cell(q)) * parse_table_number(cell(r))
        } else {
            parse_table_number(cell(amt_idx))
        };
        sum += to_minor(amount, exponent);
    }
    sum
}

/// Sums rows across a `CustomTable` root object and its `additionalTables` (or `additional_tables`).
pub fn custom_table_subtotal_minor(val: &Value, exponent: i32) -> i64 {
    let Some(obj) = val.as_object() else {
        return 0;
    };
    let mut total = single_custom_table_subtotal_minor(obj, exponent);
    if let Some(extra) = obj
        .get("additionalTables")
        .or_else(|| obj.get("additional_tables"))
        .and_then(|v| v.as_array())
    {
        for table_val in extra {
            if let Some(t) = table_val.as_object() {
                total += single_custom_table_subtotal_minor(t, exponent);
            }
        }
    }
    total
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

pub async fn get_paid_minor(db: &Connection, org_id: i64, invoice_id: i64) -> i64 {
    let check = db.prepare("SELECT 1 FROM invoice_payments LIMIT 1").await;
    if check.is_err() {
        return 0;
    }
    let stmt = match db
        .prepare(
            "SELECT COALESCE(SUM(amount_minor), 0) AS paid FROM invoice_payments WHERE org_id = ? AND invoice_id = ?",
        )
        .await
    {
        Ok(s) => s,
        Err(_) => return 0,
    };
    match stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(invoice_id),
        ])
        .await
    {
        Ok(mut rows) => {
            if let Ok(Some(row)) = rows.next().await {
                if let Ok(j) = row_to_json(&row) {
                    j.get("paid").and_then(|v| v.as_i64()).unwrap_or(0)
                } else {
                    0
                }
            } else {
                0
            }
        }
        Err(_) => 0,
    }
}

pub fn derive_invoice_state(
    total_minor: i64,
    retention_minor: i64,
    paid_minor: i64,
    current_status: &str,
) -> (i64, String) {
    let balance = std::cmp::max(0, total_minor - retention_minor - paid_minor);
    let status = if paid_minor <= 0
        && (current_status == "paid"
            || current_status == "paid_retention"
            || current_status == "partially_paid")
    {
        "approved".to_string()
    } else if paid_minor > 0 && balance == 0 {
        if retention_minor > 0 && paid_minor < total_minor {
            "paid_retention".to_string()
        } else {
            "paid".to_string()
        }
    } else if paid_minor > 0 {
        "partially_paid".to_string()
    } else {
        current_status.to_string()
    };
    (balance, status)
}

pub fn issued_invoice_changes(
    previous: &Value,
    payload: &DocumentPayload,
    items_json: &Value,
    currency: &str,
) -> Vec<String> {
    let mut changed = Vec::new();

    let prev_currency = previous
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or(currency);
    if prev_currency != currency {
        changed.push("currency".to_string());
    }

    let prev_client_id = previous.get("client_id").and_then(|v| v.as_i64());
    if prev_client_id != payload.client_id {
        changed.push("client_id".to_string());
    }

    let prev_project_id = previous.get("project_id").and_then(|v| v.as_i64());
    if prev_project_id != payload.project_id {
        changed.push("project_id".to_string());
    }

    let prev_ref = previous
        .get("reference")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if let Some(ref r) = payload.reference
        && !r.trim().is_empty()
        && r.trim() != prev_ref
    {
        changed.push("reference".to_string());
    }

    let prev_recipient = previous
        .get("recipient")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let new_recipient = payload.recipient.as_deref().unwrap_or("");
    if prev_recipient != new_recipient {
        changed.push("recipient".to_string());
    }

    let prev_email = previous
        .get("client_email")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if prev_email != payload.client_email {
        changed.push("client_email".to_string());
    }

    let prev_address = previous
        .get("client_address")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if prev_address != payload.client_address {
        changed.push("client_address".to_string());
    }

    let prev_tax = previous
        .get("tax_percent")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    if (prev_tax - payload.tax_percent).abs() > 1e-9 {
        changed.push("tax_percent".to_string());
    }

    let prev_discount = previous
        .get("discount_value")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    if (prev_discount - payload.discount_value).abs() > 1e-9 {
        changed.push("discount_value".to_string());
    }

    let prev_disc_pct = previous
        .get("discount_is_percent")
        .and_then(|v| v.as_bool())
        .or_else(|| {
            previous
                .get("discount_is_percent")
                .and_then(|v| v.as_i64())
                .map(|i| i == 1)
        })
        .unwrap_or(true);
    if prev_disc_pct != payload.discount_is_percent {
        changed.push("discount_is_percent".to_string());
    }

    let prev_shipping = previous
        .get("shipping_charges")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    if (prev_shipping - payload.shipping_charges).abs() > 1e-9 {
        changed.push("shipping_charges".to_string());
    }

    let prev_adj = previous
        .get("adjustment")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    if (prev_adj - payload.adjustment).abs() > 1e-9 {
        changed.push("adjustment".to_string());
    }

    let prev_round = previous
        .get("round_off")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    if (prev_round - payload.round_off).abs() > 1e-9 {
        changed.push("round_off".to_string());
    }

    let prev_ret_pct = previous
        .get("retention_percent")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    if (prev_ret_pct - payload.retention_percent).abs() > 1e-9 {
        changed.push("retention_percent".to_string());
    }

    let prev_issue = previous
        .get("issue_date")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let new_issue = payload.issue_date.as_deref().unwrap_or("");
    let prev_date_prefix = if prev_issue.len() >= 10 {
        &prev_issue[..10]
    } else {
        prev_issue
    };
    let new_date_prefix = if new_issue.len() >= 10 {
        &new_issue[..10]
    } else {
        new_issue
    };
    if prev_date_prefix != new_date_prefix {
        changed.push("issue_date".to_string());
    }

    let prev_items = previous.get("items_json").unwrap_or(&Value::Null);
    if prev_items != items_json && !prev_items.is_null() {
        changed.push("items".to_string());
    }

    changed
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

    let (prefix_col, counter_col, default_prefix) = if kind == "invoice" {
        ("invoice_number_prefix", "next_invoice_number", "INV-")
    } else {
        ("quote_number_prefix", "next_quote_number", "QUO-")
    };

    let check_query = format!("SELECT {} FROM orgs LIMIT 1", counter_col);
    let has_counter_col = db.query(&check_query, ()).await.is_ok();

    if has_counter_col {
        for _ in 0..50 {
            let sql = format!(
                "UPDATE orgs SET {counter_col} = {counter_col} + 1 WHERE id = ? RETURNING {prefix_col} AS prefix, {counter_col} - 1 AS number"
            );
            let (prefix, number) = {
                let mut rows = db.query(&sql, [LibsqlValue::Integer(org_id)]).await?;
                let pair = match rows.next().await? {
                    Some(row) => {
                        let j = row_to_json(&row)?;
                        let prefix = j
                            .get("prefix")
                            .and_then(|v| v.as_str())
                            .unwrap_or(default_prefix)
                            .to_string();
                        let number = j.get("number").and_then(|v| v.as_i64()).unwrap_or(1);
                        (prefix, number)
                    }
                    None => return Err(AppError::NotFound),
                };
                while rows.next().await?.is_some() {}
                pair
            };

            let candidate = format!("{}{:04}", prefix, number);
            let is_available = {
                let mut check_rows = db
                    .query(
                        "SELECT 1 FROM documents WHERE org_id = ? AND kind = ? AND reference = ?",
                        [
                            LibsqlValue::Integer(org_id),
                            LibsqlValue::Text(kind.to_string()),
                            LibsqlValue::Text(candidate.clone()),
                        ],
                    )
                    .await?;
                check_rows.next().await?.is_none()
            };

            if is_available {
                return Ok(candidate);
            }
        }
    } else {
        for offset in 1..51 {
            let next_num = {
                let mut rows = db
                    .query(
                        "SELECT COALESCE(MAX(id), 0) + ? AS next_num FROM documents WHERE org_id = ?",
                        [LibsqlValue::Integer(offset), LibsqlValue::Integer(org_id)],
                    )
                    .await?;
                if let Some(row) = rows.next().await? {
                    let j = row_to_json(&row)?;
                    j.get("next_num").and_then(|v| v.as_i64()).unwrap_or(1)
                } else {
                    1
                }
            };
            let candidate = format!("{}{:04}", default_prefix, next_num);
            let is_available = {
                let mut check_rows = db
                    .query(
                        "SELECT 1 FROM documents WHERE org_id = ? AND kind = ? AND reference = ?",
                        [
                            LibsqlValue::Integer(org_id),
                            LibsqlValue::Text(kind.to_string()),
                            LibsqlValue::Text(candidate.clone()),
                        ],
                    )
                    .await?;
                check_rows.next().await?.is_none()
            };

            if is_available {
                return Ok(candidate);
            }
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

const DOCUMENT_LIST_SUMMARY_COLUMNS: &str = "id, org_id, client_id, project_id, kind, reference, \
    recipient, client_email, status, issue_date, due_date, tax_percent, project, pdf_layout, \
    retention_percent, retention_amount, retention_amount_minor, retention_release_date, \
    retention_status, discount_value, discount_is_percent, shipping_charges, adjustment, \
    round_off, currency, total, total_minor, balance_due, balance_due_minor, subtotal_minor, \
    discount_amount_minor, tax_amount_minor, meta_json, created_at, updated_at";

pub async fn list_by_org_and_kind(
    db: &Connection,
    org_id: i64,
    kind: &str,
    client_id: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    list_by_org_and_kind_paginated(db, org_id, kind, client_id, None, None, false).await
}

pub async fn list_by_org_and_kind_paginated(
    db: &Connection,
    org_id: i64,
    kind: &str,
    client_id: Option<i64>,
    limit: Option<i64>,
    offset: Option<i64>,
    summary: bool,
) -> Result<Vec<Value>, AppError> {
    let cols = if summary {
        DOCUMENT_LIST_SUMMARY_COLUMNS
    } else {
        "*"
    };
    let mut sql = format!("SELECT {} FROM documents WHERE org_id = ? AND kind = ?", cols);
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
    crate::db::append_pagination(&mut sql, &mut args, limit, offset);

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
    let mut rows = db
        .query(
            "SELECT * FROM documents WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(document_id),
            ],
        )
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
            let parsed_lines = if let Some(s) = items.as_str() {
                serde_json::from_str::<Value>(s).unwrap_or_else(|_| items.clone())
            } else {
                items.clone()
            };
            doc_obj.insert("lines_json".to_string(), parsed_lines);
        }
    } else if let Some(lines) = doc_obj.get("lines_json").cloned()
        && !doc_obj.contains_key("items_json")
    {
        let items_val = if lines.is_string() {
            lines
        } else {
            Value::String(serde_json::to_string(&lines).unwrap_or_else(|_| "[]".to_string()))
        };
        doc_obj.insert("items_json".to_string(), items_val);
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
    save_document_with_modules(db, org_id, payload, document_id, user_id, may_manage, None).await
}

async fn has_module_cached(
    db: &Connection,
    org_id: i64,
    enabled_modules: Option<&std::collections::HashSet<String>>,
    loaded: &mut Option<std::collections::HashSet<String>>,
    module: &str,
) -> Result<bool, AppError> {
    let canonical = crate::modules::normalize_module_id(module);
    if let Some(mods) = enabled_modules {
        return Ok(mods.contains(canonical));
    }
    if loaded.is_none() {
        *loaded = Some(crate::auth::active_modules_for_org(db, org_id).await?);
    }
    Ok(loaded.as_ref().is_some_and(|mods| mods.contains(canonical)))
}

pub async fn save_document_with_modules(
    db: &Connection,
    org_id: i64,
    payload: DocumentPayload,
    document_id: Option<i64>,
    user_id: i64,
    may_manage: bool,
    enabled_modules: Option<&std::collections::HashSet<String>>,
) -> Result<Value, AppError> {
    let mut loaded_modules: Option<std::collections::HashSet<String>> = None;
    if payload.kind != "quote" && payload.kind != "invoice" {
        return Err(AppError::UnprocessableEntity(
            "kind must be quote or invoice".to_string(),
        ));
    }

    let meta_obj = payload.meta_json.as_object();
    let mode = meta_obj
        .and_then(|m| m.get("quote_pricing_mode"))
        .and_then(|v| v.as_str());
    if let Some(m) = mode {
        if m != "priced" && m != "rates_only" {
            return Err(AppError::UnprocessableEntity(
                "Unknown quote pricing mode".to_string(),
            ));
        }
        if payload.kind != "quote" && m == "rates_only" {
            return Err(AppError::UnprocessableEntity(
                "Rates-only mode is available only for quotes".to_string(),
            ));
        }
    }

    let source_rates_id = meta_obj
        .and_then(|m| m.get("source_rates_quote_id"))
        .and_then(|v| v.as_i64());
    if let Some(sid) = source_rates_id {
        if payload.kind != "invoice" || sid <= 0 {
            return Err(AppError::UnprocessableEntity(
                "Source rates quote must be a valid quote ID".to_string(),
            ));
        }
        let source = match find_by_id(db, org_id, sid).await? {
            Some(s) => s,
            None => return Err(AppError::ResourceNotFound),
        };
        let skind = source.get("kind").and_then(|v| v.as_str()).unwrap_or("");
        let sstatus = source.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if skind != "quote" || sstatus != "approved" {
            return Err(AppError::UnprocessableEntity(
                "Source quote must be approved before creating an invoice".to_string(),
            ));
        }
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

    let prev_client_id = previous
        .as_ref()
        .and_then(|p| p.get("client_id"))
        .and_then(|v| v.as_i64());
    if let Some(cid) = payload.client_id
        && Some(cid) != prev_client_id
        && !has_module_cached(db, org_id, enabled_modules, &mut loaded_modules, "clients").await?
    {
        return Err(AppError::ModuleNotEnabled("clients".to_string()));
    }

    let prev_project_id = previous
        .as_ref()
        .and_then(|p| p.get("project_id"))
        .and_then(|v| v.as_i64());
    if let Some(pid) = payload.project_id
        && Some(pid) != prev_project_id
        && !has_module_cached(db, org_id, enabled_modules, &mut loaded_modules, "projects").await?
    {
        return Err(AppError::ModuleNotEnabled("projects".to_string()));
    }

    let next_pa_id = meta_obj
        .and_then(|m| m.get("payment_application_id"))
        .and_then(|v| v.as_i64());
    let prev_pa_id = previous
        .as_ref()
        .and_then(|p| p.get("meta_json"))
        .and_then(|v| match v {
            Value::Object(m) => Some(m.clone()),
            Value::String(s) => serde_json::from_str::<Value>(s)
                .ok()
                .and_then(|x| x.as_object().cloned()),
            _ => None,
        })
        .and_then(|m| m.get("payment_application_id").and_then(|v| v.as_i64()));
    if next_pa_id.is_some() && next_pa_id != prev_pa_id {
        for m in ["payment_applications", "projects", "invoices"] {
            if !has_module_cached(db, org_id, enabled_modules, &mut loaded_modules, m).await? {
                return Err(AppError::ModuleNotEnabled(m.to_string()));
            }
        }
    }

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

    let expected_updated_at = payload.expected_updated_at.as_deref().or_else(|| {
        meta_obj
            .and_then(|m| m.get("expected_updated_at"))
            .and_then(|v| v.as_str())
    });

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

    let currency = payload
        .currency
        .as_deref()
        .and_then(|s| normalize_currency(Some(s)))
        .or_else(|| {
            meta_obj
                .and_then(|m| m.get("currency"))
                .and_then(|v| v.as_str())
                .and_then(|s| normalize_currency(Some(s)))
        })
        .or_else(|| {
            previous
                .as_ref()
                .and_then(|p| p.get("currency"))
                .and_then(|v| v.as_str())
                .and_then(|s| normalize_currency(Some(s)))
        })
        .unwrap_or_else(|| "INR".to_string());
    let exponent = currency_exponent(Some(&currency));

    let discount_value = if payload.discount_value != 0.0 {
        payload.discount_value
    } else {
        meta_obj
            .and_then(|m| m.get("discount_value"))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0)
    };
    let discount_is_percent = payload.discount_is_percent;
    let retention_percent = if payload.retention_percent != 0.0 {
        payload.retention_percent
    } else {
        meta_obj
            .and_then(|m| m.get("retention_percent"))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0)
    };
    let retention_status = if !payload.retention_status.is_empty() {
        payload.retention_status.clone()
    } else {
        meta_obj
            .and_then(|m| m.get("retention_status"))
            .and_then(|v| v.as_str())
            .unwrap_or("held")
            .to_string()
    };
    let shipping_charges = if payload.shipping_charges != 0.0 {
        payload.shipping_charges
    } else {
        meta_obj
            .and_then(|m| m.get("shipping_charges"))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0)
    };
    let adjustment = if payload.adjustment != 0.0 {
        payload.adjustment
    } else {
        meta_obj
            .and_then(|m| m.get("adjustment"))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0)
    };
    let round_off = if payload.round_off != 0.0 {
        payload.round_off
    } else {
        meta_obj
            .and_then(|m| m.get("round_off"))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0)
    };

    let (items_json_val, subtotal_minor) = {
        let items_array: Option<Vec<Value>> = if let Some(arr) = payload.items_json.as_array() {
            Some(arr.clone())
        } else if let Some(s) = payload.items_json.as_str() {
            serde_json::from_str::<Vec<Value>>(s).ok()
        } else {
            None
        };

        if let Some(arr) = items_array {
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
        } else if let Some(s) = payload.items_json.as_str() {
            let val = serde_json::from_str::<Value>(s).unwrap_or(json!([]));
            let computed = custom_table_subtotal_minor(&val, exponent);
            let subtotal = if computed != 0 {
                computed
            } else if payload.total > 0.0 {
                to_minor(payload.total, exponent)
            } else {
                0i64
            };
            (val, subtotal)
        } else {
            let computed = custom_table_subtotal_minor(&payload.items_json, exponent);
            let subtotal = if computed != 0 {
                computed
            } else if payload.total > 0.0 {
                to_minor(payload.total, exponent)
            } else {
                0i64
            };
            (payload.items_json.clone(), subtotal)
        }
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

    let parse_items_value = |v: &Value| -> Value {
        if let Some(s) = v.as_str() {
            serde_json::from_str::<Value>(s).unwrap_or(Value::Null)
        } else {
            v.clone()
        }
    };
    let prev_items_parsed = previous
        .as_ref()
        .and_then(|p| p.get("items_json"))
        .map(parse_items_value)
        .unwrap_or(Value::Null);
    let extract_item_ids = |val: &Value| -> std::collections::HashSet<i64> {
        let mut ids = std::collections::HashSet::new();
        if let Some(arr) = val.as_array() {
            for item in arr {
                if let Some(iid) = item
                    .get("itemId")
                    .or_else(|| item.get("item_id"))
                    .and_then(|v| v.as_i64())
                    .filter(|id| *id > 0)
                {
                    ids.insert(iid);
                }
            }
        }
        ids
    };
    let prev_item_ids = extract_item_ids(&prev_items_parsed);
    let next_item_ids = extract_item_ids(&items_json_val);
    if next_item_ids.difference(&prev_item_ids).next().is_some()
        && !has_module_cached(
            db,
            org_id,
            enabled_modules,
            &mut loaded_modules,
            "price_book",
        )
        .await?
    {
        return Err(AppError::ModuleNotEnabled("price_book".to_string()));
    }

    let prev_retention = previous
        .as_ref()
        .and_then(|p| p.get("retention_percent"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let retention_added_or_changed = retention_percent > 0.0
        && (previous.is_none() || (retention_percent - prev_retention).abs() > 1e-9);
    let next_is_boq = items_json_val
        .as_object()
        .and_then(|o| o.get("isCustomTable"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let prev_is_boq = prev_items_parsed
        .as_object()
        .and_then(|o| o.get("isCustomTable"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let boq_added = next_is_boq && !prev_is_boq;
    let next_pdf_layout = if !payload.pdf_layout.is_empty() {
        payload.pdf_layout.as_str()
    } else {
        meta_obj
            .and_then(|m| m.get("pdf_layout"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
    };
    let prev_pdf_layout = previous
        .as_ref()
        .and_then(|p| p.get("pdf_layout"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let construction_layout_added = next_pdf_layout == "construction_subcontractor"
        && prev_pdf_layout != "construction_subcontractor";
    if retention_added_or_changed || boq_added || construction_layout_added {
        if !has_module_cached(db, org_id, enabled_modules, &mut loaded_modules, "projects").await?
        {
            return Err(AppError::ModuleNotEnabled("projects".to_string()));
        }
        if !crate::capabilities::org_has_feature(db, org_id, "milestone_billing").await? {
            return Err(AppError::ModuleNotEnabled("milestone_billing".to_string()));
        }
    }

    if source_rates_id.is_some() && b.total <= 0 {
        return Err(AppError::UnprocessableEntity(
            "Review billed quantities and amounts before saving this rates-only invoice"
                .to_string(),
        ));
    }

    let paid_minor = if let Some(id) = document_id {
        if payload.kind == "invoice" {
            get_paid_minor(db, org_id, id).await
        } else {
            0
        }
    } else {
        0
    };
    let paid_total = paid_minor as f64;

    let (balance_minor, final_status) = if let Some(prev) = &previous {
        let prev_status = prev
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("draft");
        let requested = if PAYMENT_DRIVEN_STATUSES.contains(&prev_status) {
            prev_status.to_string()
        } else {
            status.clone()
        };

        if requested != prev_status {
            check_transition(
                &payload.kind,
                prev_status,
                &requested,
                paid_total,
                may_manage,
            )?;
        }

        if payload.kind == "invoice" {
            if !PRE_ISSUE_STATUSES.contains(&prev_status) && INVOICE_STATUSES.contains(&prev_status)
            {
                let locked = issued_invoice_changes(prev, &payload, &items_json_val, &currency);
                if !locked.is_empty() {
                    return Err(AppError::UnprocessableEntity(format!(
                        "An issued invoice cannot change {}. Void it and issue a new invoice instead.",
                        locked.join(", ")
                    )));
                }
            }
            derive_invoice_state(b.total, b.retention, paid_minor, &requested)
        } else {
            (b.balance, requested)
        }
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
        (b.balance, status)
    };

    let total = if payload.total > 0.0 && subtotal_minor == to_minor(payload.total, exponent) {
        payload.total
    } else {
        from_minor(b.total, exponent)
    };
    let retention_amount = from_minor(b.retention, exponent);
    let balance_due = from_minor(balance_minor, exponent);
    let flat_discount = if discount_is_percent {
        discount_value
    } else {
        from_minor(b.discount, exponent)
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

        if existing_columns.contains("project") {
            set_clauses.push("project=?".to_string());
            args.push(LibsqlValue::Text(payload.project.clone()));
        }
        if existing_columns.contains("payment_terms") {
            set_clauses.push("payment_terms=?".to_string());
            args.push(LibsqlValue::Text(payload.payment_terms.clone()));
        }
        if existing_columns.contains("bank_details") {
            set_clauses.push("bank_details=?".to_string());
            args.push(LibsqlValue::Text(payload.bank_details.clone()));
        }
        if existing_columns.contains("pdf_layout") {
            set_clauses.push("pdf_layout=?".to_string());
            args.push(LibsqlValue::Text(payload.pdf_layout.clone()));
        }
        if existing_columns.contains("retention_percent") {
            set_clauses.push("retention_percent=?".to_string());
            args.push(LibsqlValue::Real(retention_percent));
        }
        if existing_columns.contains("retention_amount") {
            set_clauses.push("retention_amount=?".to_string());
            args.push(LibsqlValue::Real(retention_amount));
        }
        if existing_columns.contains("retention_release_date") {
            set_clauses.push("retention_release_date=?".to_string());
            args.push(
                payload
                    .retention_release_date
                    .clone()
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
            );
        }
        if existing_columns.contains("retention_status") {
            set_clauses.push("retention_status=?".to_string());
            args.push(LibsqlValue::Text(retention_status.clone()));
        }
        if existing_columns.contains("discount_value") {
            set_clauses.push("discount_value=?".to_string());
            args.push(LibsqlValue::Real(flat_discount));
        }
        if existing_columns.contains("discount_is_percent") {
            set_clauses.push("discount_is_percent=?".to_string());
            args.push(LibsqlValue::Integer(if discount_is_percent {
                1
            } else {
                0
            }));
        }
        if existing_columns.contains("shipping_charges") {
            set_clauses.push("shipping_charges=?".to_string());
            args.push(LibsqlValue::Real(from_minor(b.shipping, exponent)));
        }
        if existing_columns.contains("adjustment") {
            set_clauses.push("adjustment=?".to_string());
            args.push(LibsqlValue::Real(from_minor(b.adjustment, exponent)));
        }
        if existing_columns.contains("round_off") {
            set_clauses.push("round_off=?".to_string());
            args.push(LibsqlValue::Real(from_minor(b.round_off, exponent)));
        }
        if existing_columns.contains("currency") {
            set_clauses.push("currency=?".to_string());
            args.push(LibsqlValue::Text(currency.clone()));
        }
        if existing_columns.contains("subtotal_minor") {
            set_clauses.push("subtotal_minor=?".to_string());
            args.push(LibsqlValue::Integer(b.subtotal));
        }
        if existing_columns.contains("discount_amount_minor") {
            set_clauses.push("discount_amount_minor=?".to_string());
            args.push(LibsqlValue::Integer(b.discount));
        }
        if existing_columns.contains("tax_amount_minor") {
            set_clauses.push("tax_amount_minor=?".to_string());
            args.push(LibsqlValue::Integer(b.tax));
        }
        if existing_columns.contains("shipping_charges_minor") {
            set_clauses.push("shipping_charges_minor=?".to_string());
            args.push(LibsqlValue::Integer(b.shipping));
        }
        if existing_columns.contains("adjustment_minor") {
            set_clauses.push("adjustment_minor=?".to_string());
            args.push(LibsqlValue::Integer(b.adjustment));
        }
        if existing_columns.contains("round_off_minor") {
            set_clauses.push("round_off_minor=?".to_string());
            args.push(LibsqlValue::Integer(b.round_off));
        }
        if existing_columns.contains("total_minor") {
            set_clauses.push("total_minor=?".to_string());
            args.push(LibsqlValue::Integer(b.total));
        }
        if existing_columns.contains("retention_amount_minor") {
            set_clauses.push("retention_amount_minor=?".to_string());
            args.push(LibsqlValue::Integer(b.retention));
        }
        if existing_columns.contains("balance_due_minor") {
            set_clauses.push("balance_due_minor=?".to_string());
            args.push(LibsqlValue::Integer(balance_minor));
        }

        let mut where_clause = "org_id=? AND id=?".to_string();
        args.push(LibsqlValue::Integer(org_id));
        args.push(LibsqlValue::Integer(id));
        if let Some(expected_ts) = expected_updated_at {
            where_clause.push_str(" AND COALESCE(updated_at, created_at) = ?");
            args.push(LibsqlValue::Text(expected_ts.to_string()));
        }

        let sql = format!(
            "UPDATE documents SET {} WHERE {}",
            set_clauses.join(", "),
            where_clause
        );

        let affected = db.execute(&sql, args).await?;
        if expected_updated_at.is_some() && affected == 0 {
            return Err(AppError::Conflict(
                "This document was changed by someone else. Reload it and try again.".to_string(),
            ));
        }
        final_id = id;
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

        if existing_columns.contains("project") {
            cols.push("project".to_string());
            args.push(LibsqlValue::Text(payload.project.clone()));
        }
        if existing_columns.contains("payment_terms") {
            cols.push("payment_terms".to_string());
            args.push(LibsqlValue::Text(payload.payment_terms.clone()));
        }
        if existing_columns.contains("bank_details") {
            cols.push("bank_details".to_string());
            args.push(LibsqlValue::Text(payload.bank_details.clone()));
        }
        if existing_columns.contains("pdf_layout") {
            cols.push("pdf_layout".to_string());
            args.push(LibsqlValue::Text(payload.pdf_layout.clone()));
        }
        if existing_columns.contains("retention_percent") {
            cols.push("retention_percent".to_string());
            args.push(LibsqlValue::Real(retention_percent));
        }
        if existing_columns.contains("retention_amount") {
            cols.push("retention_amount".to_string());
            args.push(LibsqlValue::Real(retention_amount));
        }
        if existing_columns.contains("retention_release_date") {
            cols.push("retention_release_date".to_string());
            args.push(
                payload
                    .retention_release_date
                    .clone()
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
            );
        }
        if existing_columns.contains("retention_status") {
            cols.push("retention_status".to_string());
            args.push(LibsqlValue::Text(retention_status.clone()));
        }
        if existing_columns.contains("discount_value") {
            cols.push("discount_value".to_string());
            args.push(LibsqlValue::Real(flat_discount));
        }
        if existing_columns.contains("discount_is_percent") {
            cols.push("discount_is_percent".to_string());
            args.push(LibsqlValue::Integer(if discount_is_percent {
                1
            } else {
                0
            }));
        }
        if existing_columns.contains("shipping_charges") {
            cols.push("shipping_charges".to_string());
            args.push(LibsqlValue::Real(from_minor(b.shipping, exponent)));
        }
        if existing_columns.contains("adjustment") {
            cols.push("adjustment".to_string());
            args.push(LibsqlValue::Real(from_minor(b.adjustment, exponent)));
        }
        if existing_columns.contains("round_off") {
            cols.push("round_off".to_string());
            args.push(LibsqlValue::Real(from_minor(b.round_off, exponent)));
        }
        if existing_columns.contains("currency") {
            cols.push("currency".to_string());
            args.push(LibsqlValue::Text(currency.clone()));
        }
        if existing_columns.contains("subtotal_minor") {
            cols.push("subtotal_minor".to_string());
            args.push(LibsqlValue::Integer(b.subtotal));
        }
        if existing_columns.contains("discount_amount_minor") {
            cols.push("discount_amount_minor".to_string());
            args.push(LibsqlValue::Integer(b.discount));
        }
        if existing_columns.contains("tax_amount_minor") {
            cols.push("tax_amount_minor".to_string());
            args.push(LibsqlValue::Integer(b.tax));
        }
        if existing_columns.contains("shipping_charges_minor") {
            cols.push("shipping_charges_minor".to_string());
            args.push(LibsqlValue::Integer(b.shipping));
        }
        if existing_columns.contains("adjustment_minor") {
            cols.push("adjustment_minor".to_string());
            args.push(LibsqlValue::Integer(b.adjustment));
        }
        if existing_columns.contains("round_off_minor") {
            cols.push("round_off_minor".to_string());
            args.push(LibsqlValue::Integer(b.round_off));
        }
        if existing_columns.contains("total_minor") {
            cols.push("total_minor".to_string());
            args.push(LibsqlValue::Integer(b.total));
        }
        if existing_columns.contains("retention_amount_minor") {
            cols.push("retention_amount_minor".to_string());
            args.push(LibsqlValue::Integer(b.retention));
        }
        if existing_columns.contains("balance_due_minor") {
            cols.push("balance_due_minor".to_string());
            args.push(LibsqlValue::Integer(balance_minor));
        }

        let placeholders = vec!["?"; cols.len()].join(", ");
        let sql = format!(
            "INSERT INTO documents ({}) VALUES ({})",
            cols.join(", "),
            placeholders
        );

        db.execute(&sql, args).await?;
        final_id = db.last_insert_rowid();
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

    let paid_minor = if kind == "invoice" {
        get_paid_minor(db, org_id, document_id).await
    } else {
        0
    };
    let paid_total = paid_minor as f64;

    check_transition(kind, current, &target, paid_total, may_manage)?;

    let existing_columns = get_document_columns(db).await?;

    if target == "void" {
        let sql = if existing_columns.contains("balance_due_minor") {
            "UPDATE documents SET status='void', balance_due=0, balance_due_minor=0, updated_at=datetime('now') WHERE id=? AND org_id=?"
        } else {
            "UPDATE documents SET status='void', balance_due=0, updated_at=datetime('now') WHERE id=? AND org_id=?"
        };
        db.execute(
            sql,
            [
                LibsqlValue::Integer(document_id),
                LibsqlValue::Integer(org_id),
            ],
        )
        .await?;

        let _ = db
            .execute(
                "UPDATE project_milestones SET status='Pending', invoice_id=NULL WHERE invoice_id = ? \
                 AND project_id IN (SELECT id FROM projects WHERE org_id = ?)",
                [
                    LibsqlValue::Integer(document_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await;
    } else {
        db.execute(
            "UPDATE documents SET status=?, updated_at=datetime('now') WHERE id=? AND org_id=?",
            [
                LibsqlValue::Text(target.clone()),
                LibsqlValue::Integer(document_id),
                LibsqlValue::Integer(org_id),
            ],
        )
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
    let paid_minor = if kind == "invoice" {
        get_paid_minor(db, org_id, document_id).await
    } else {
        0
    };
    let paid_total = paid_minor as f64;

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

    let meta_json_val = quote.get("meta_json").unwrap_or(&Value::Null);
    let pricing_mode: Option<String> = if let Some(m) = meta_json_val.as_object() {
        m.get("quote_pricing_mode")
            .and_then(|v| v.as_str())
            .map(ToString::to_string)
    } else if let Some(s) = meta_json_val.as_str() {
        serde_json::from_str::<Value>(s).ok().and_then(|parsed| {
            parsed
                .get("quote_pricing_mode")
                .and_then(|v| v.as_str())
                .map(ToString::to_string)
        })
    } else {
        None
    };

    if pricing_mode.as_deref() == Some("rates_only") {
        return Err(AppError::UnprocessableEntity(
            "Rates-only quotes require reviewing billed quantities and amounts in the invoice editor".to_string(),
        ));
    }

    let invoice = save_document_with_opts(db, org_id, payload, None, user_id, true).await?;

    db.execute(
        "UPDATE documents SET status='approved', updated_at=datetime('now') WHERE id=? AND org_id=?",
        [LibsqlValue::Integer(quote_id), LibsqlValue::Integer(org_id)],
    )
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

    db.execute(
        "DELETE FROM documents WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(document_id),
        ],
    )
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parse_table_number_rejects_expressions_and_labels() {
        assert_eq!(parse_table_number("22+17"), 0.0);
        assert_eq!(parse_table_number("TH-03"), 0.0);
        assert_eq!(parse_table_number("^^"), 0.0);
        assert_eq!(parse_table_number("<<"), 0.0);
        assert_eq!(parse_table_number("1,234.56"), 1234.56);
        assert_eq!(parse_table_number("AED 2,500.25"), 2500.25);
        assert_eq!(parse_table_number("-45.5"), -45.5);
    }

    #[test]
    fn custom_table_subtotal_minor_handles_decimals_banners_and_explicit_amounts() {
        // 3-decimal currency (KWD) with banner row and explicit amounts despite "22+17" qty cell
        let table = json!({
            "headers": ["Desc", "Qty", "Rate", "Amount"],
            "rows": [
                ["22. SECTION HEADER", "<<", "<<", "<<"],
                ["Item A", "22+17", "^^", "1,100.250"],
                ["Item B", "2", "100", "200.125"]
            ],
            "amountColumnIndex": 3,
            "quantityColumnIndex": null,
            "rateColumnIndex": null,
            "additionalTables": [
                {
                    "headers": ["Desc", "Qty", "Rate", "Amount"],
                    "rows": [
                        ["Item C", "3", "50.5", "0"]
                    ],
                    "amount_column_index": 3,
                    "quantity_column_index": 1,
                    "rate_column_index": 2
                }
            ]
        });
        // (1100.250 + 200.125 + 151.500) KWD = 1451.875 -> 1_451_875 minor
        assert_eq!(custom_table_subtotal_minor(&table, 3), 1_451_875);
        // 2-decimal currency (AED)
        assert_eq!(custom_table_subtotal_minor(&table, 2), 145_188);
    }
}
