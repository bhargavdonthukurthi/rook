use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

pub const MAX_MINOR: i64 = 10_000_000_000_000;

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
    pub credited_document_id: Option<i64>,
    #[serde(default)]
    pub prices_include_tax: bool,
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
            credited_document_id: None,
            prices_include_tax: false,
            meta_json: json!({}),
        }
    }
}

pub const PRE_ISSUE_STATUSES: &[&str] = &["draft", "open", "pending_approval"];
pub const PAYMENT_DRIVEN_STATUSES: &[&str] = &["partially_paid", "paid", "paid_retention"];
pub const PAYABLE_STATUSES: &[&str] = &["approved", "overdue", "partially_paid", "paid_retention"];
pub const CREDIT_NOTE_STATUSES: &[&str] =
    &["draft", "open", "pending_approval", "approved", "void"];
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
    let numerator = (base_minor as i128) * (pct_milli(percent) as i128);
    let res = if numerator < 0 {
        -((-numerator + 50_000) / 100_000)
    } else {
        (numerator + 50_000) / 100_000
    };
    res.clamp(i64::MIN as i128, i64::MAX as i128) as i64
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

fn single_custom_table_subtotal_minor(
    table: &serde_json::Map<String, Value>,
    exponent: i32,
) -> i64 {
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

pub fn normalize_tax_category(raw: Option<&str>) -> &'static str {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("zero_rated") | Some("zero-rated") | Some("zero") => "zero_rated",
        Some("exempt") => "exempt",
        Some("reverse_charge") | Some("reverse-charge") | Some("rcm") => "reverse_charge",
        _ => "standard",
    }
}

#[allow(clippy::too_many_arguments)]
fn compute_tax_aware_breakdown(
    lines: Option<&[(i64, String, Option<f64>)]>,
    subtotal_minor: i64,
    exponent: i32,
    discount_value: f64,
    discount_is_percent: bool,
    doc_tax_percent: f64,
    prices_include_tax: bool,
    shipping_charges: f64,
    adjustment: f64,
    round_off: f64,
    retention_percent: f64,
) -> (Breakdown, Value) {
    let has_line_overrides = lines
        .map(|arr| {
            arr.iter()
                .any(|(_, cat, rate)| cat != "standard" || rate.is_some())
        })
        .unwrap_or(false);

    if !has_line_overrides && !prices_include_tax {
        let b = compute_breakdown(
            subtotal_minor,
            exponent,
            discount_value,
            discount_is_percent,
            doc_tax_percent,
            shipping_charges,
            adjustment,
            round_off,
            retention_percent,
        );
        let categories = if b.net != 0 || b.tax != 0 {
            vec![json!({
                "category": "standard",
                "rate": doc_tax_percent,
                "taxable_minor": b.net,
                "tax_minor": b.tax,
            })]
        } else {
            Vec::new()
        };
        let summary = json!({
            "prices_include_tax": false,
            "categories": categories,
            "total_taxable_minor": b.net,
            "total_tax_minor": b.tax,
        });
        return (b, summary);
    }

    let discount_minor = if discount_is_percent {
        percent_of(subtotal_minor, discount_value)
    } else {
        to_minor(discount_value, exponent)
    };

    let shipping = to_minor(shipping_charges, exponent);
    let adjust = to_minor(adjustment, exponent);
    let rounding = to_minor(round_off, exponent);

    let fallback_lines;
    let line_slice: &[(i64, String, Option<f64>)] = match lines {
        Some(arr) if !arr.is_empty() && subtotal_minor != 0 => arr,
        _ => {
            fallback_lines = vec![(subtotal_minor, "standard".to_string(), None)];
            &fallback_lines
        }
    };

    let total_raw: i64 = line_slice.iter().map(|(amt, _, _)| *amt).sum();
    let mut alloc_discounts = vec![0i64; line_slice.len()];
    if discount_minor != 0 && total_raw != 0 {
        let mut allocated = 0i64;
        let mut max_idx = 0usize;
        let mut max_val = -1i64;
        for (i, (amt, _, _)) in line_slice.iter().enumerate() {
            if amt.abs() > max_val {
                max_val = amt.abs();
                max_idx = i;
            }
            let d = (((*amt as i128) * (discount_minor as i128)) / (total_raw as i128)) as i64;
            alloc_discounts[i] = d;
            allocated += d;
        }
        alloc_discounts[max_idx] += discount_minor - allocated;
    }

    let mut buckets: std::collections::BTreeMap<(String, i64), (i64, i64, f64)> =
        std::collections::BTreeMap::new();
    let mut net_total = 0i64;
    let mut tax_total = 0i64;
    let mut ex_tax_subtotal = 0i64;

    for (i, (raw_amt, cat, explicit_rate)) in line_slice.iter().enumerate() {
        let discounted = *raw_amt - alloc_discounts[i];
        let eff_rate = match cat.as_str() {
            "zero_rated" | "exempt" => 0.0,
            "reverse_charge" => 0.0,
            _ => explicit_rate.unwrap_or(doc_tax_percent).max(0.0),
        };
        let (line_ex_raw, line_taxable, line_tax) = if prices_include_tax && eff_rate > 0.0 {
            let divisor = 100.0 + eff_rate;
            let net_after_disc = ((discounted as f64) * 100.0 / divisor).round() as i64;
            let raw_ex = ((*raw_amt as f64) * 100.0 / divisor).round() as i64;
            (raw_ex, net_after_disc, discounted - net_after_disc)
        } else {
            (*raw_amt, discounted, percent_of(discounted, eff_rate))
        };
        ex_tax_subtotal += line_ex_raw;
        net_total += line_taxable;
        tax_total += line_tax;

        let display_rate = if cat == "reverse_charge" {
            explicit_rate.unwrap_or(doc_tax_percent).max(0.0)
        } else {
            eff_rate
        };
        let rate_key = (display_rate * 1000.0).round() as i64;
        let entry = buckets
            .entry((cat.clone(), rate_key))
            .or_insert((0, 0, display_rate));
        entry.0 += line_taxable;
        entry.1 += line_tax;
    }

    let actual_discount = if prices_include_tax {
        ex_tax_subtotal - net_total
    } else {
        discount_minor
    };
    let total = net_total + tax_total + shipping + adjust + rounding;
    let retention = percent_of(total, retention_percent);
    let balance = total - retention;

    let categories: Vec<Value> = buckets
        .into_iter()
        .map(|((cat, _), (taxable_m, tax_m, rate))| {
            json!({
                "category": cat,
                "rate": rate,
                "taxable_minor": taxable_m,
                "tax_minor": tax_m,
            })
        })
        .collect();

    let summary = json!({
        "prices_include_tax": prices_include_tax,
        "categories": categories,
        "total_taxable_minor": net_total,
        "total_tax_minor": tax_total,
    });

    (
        Breakdown {
            subtotal: ex_tax_subtotal,
            discount: actual_discount,
            net: net_total,
            tax: tax_total,
            shipping,
            adjustment: adjust,
            round_off: rounding,
            total,
            retention,
            balance,
        },
        summary,
    )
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
        ("credit_note", "draft")
        | ("credit_note", "open")
        | ("credit_note", "pending_approval") => {
            let mut list = vec!["draft", "pending_approval", "approved", "void"];
            list.retain(|s| *s != current);
            list.into_iter().map(String::from).collect()
        }
        ("credit_note", "approved") => vec!["void".to_string()],
        ("credit_note", "void") => vec![],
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

pub async fn get_credited_minor(db: &Connection, org_id: i64, invoice_id: i64) -> i64 {
    let check = db
        .prepare("SELECT credited_document_id FROM documents LIMIT 1")
        .await;
    if check.is_err() {
        return 0;
    }
    let stmt = match db
        .prepare(
            "SELECT COALESCE(SUM(total_minor), 0) AS credited FROM documents WHERE org_id = ? AND kind = 'credit_note' AND credited_document_id = ? AND status = 'approved'",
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
                row_to_json(&row)
                    .ok()
                    .and_then(|j| j.get("credited").and_then(|v| v.as_i64()))
                    .unwrap_or(0)
            } else {
                0
            }
        }
        Err(_) => 0,
    }
}

pub async fn get_total_active_credit_minor(
    db: &Connection,
    org_id: i64,
    invoice_id: i64,
    exclude_doc_id: Option<i64>,
) -> i64 {
    let check = db
        .prepare("SELECT credited_document_id FROM documents LIMIT 1")
        .await;
    if check.is_err() {
        return 0;
    }
    let sql = if exclude_doc_id.is_some() {
        "SELECT COALESCE(SUM(total_minor), 0) AS credited FROM documents WHERE org_id = ? AND kind = 'credit_note' AND credited_document_id = ? AND status != 'void' AND id != ?"
    } else {
        "SELECT COALESCE(SUM(total_minor), 0) AS credited FROM documents WHERE org_id = ? AND kind = 'credit_note' AND credited_document_id = ? AND status != 'void'"
    };
    let mut args = vec![
        LibsqlValue::Integer(org_id),
        LibsqlValue::Integer(invoice_id),
    ];
    if let Some(ex) = exclude_doc_id {
        args.push(LibsqlValue::Integer(ex));
    }
    if let Ok(stmt) = db.prepare(sql).await
        && let Ok(mut rows) = stmt.query(args).await
        && let Ok(Some(row)) = rows.next().await
    {
        return row_to_json(&row)
            .ok()
            .and_then(|j| j.get("credited").and_then(|v| v.as_i64()))
            .unwrap_or(0);
    }
    0
}

pub fn derive_invoice_state_with_credit(
    total_minor: i64,
    retention_minor: i64,
    credited_minor: i64,
    paid_minor: i64,
    current_status: &str,
) -> (i64, String) {
    let collectible = std::cmp::max(0, total_minor - retention_minor - credited_minor);
    let balance = std::cmp::max(0, collectible - paid_minor);
    let effective_settled = paid_minor + credited_minor;
    let status = if effective_settled <= 0
        && (current_status == "paid"
            || current_status == "paid_retention"
            || current_status == "partially_paid")
    {
        "approved".to_string()
    } else if effective_settled > 0 && balance == 0 {
        if retention_minor > 0 && (paid_minor + credited_minor) < total_minor {
            "paid_retention".to_string()
        } else {
            "paid".to_string()
        }
    } else if paid_minor > 0 || credited_minor > 0 {
        "partially_paid".to_string()
    } else {
        current_status.to_string()
    };
    (balance, status)
}

pub fn derive_invoice_state(
    total_minor: i64,
    retention_minor: i64,
    paid_minor: i64,
    current_status: &str,
) -> (i64, String) {
    derive_invoice_state_with_credit(total_minor, retention_minor, 0, paid_minor, current_status)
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

async fn reference_in_use(
    db: &Connection,
    org_id: i64,
    kind: &str,
    reference: &str,
) -> Result<bool, AppError> {
    let mut rows = db
        .query(
            "SELECT 1 FROM documents WHERE org_id = ? AND kind = ? AND reference = ? \
             UNION ALL \
             SELECT 1 FROM events WHERE org_id = ? AND entity_type = 'documents' \
             AND event_type IN ('document.created', 'document.updated', 'document.reference_assigned') \
             AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.kind') END = ? \
             AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.reference') END = ? LIMIT 1",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(kind.to_string()),
                LibsqlValue::Text(reference.to_string()),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(kind.to_string()),
                LibsqlValue::Text(reference.to_string()),
            ],
        )
        .await?;
    let exists = rows.next().await?.is_some();
    while rows.next().await?.is_some() {}
    Ok(exists)
}

pub async fn claim_reference(
    db: &Connection,
    org_id: i64,
    kind: &str,
    requested: Option<&str>,
) -> Result<String, AppError> {
    let requested = requested.unwrap_or("").trim();
    if !requested.is_empty() {
        if reference_in_use(db, org_id, kind, requested).await? {
            let cap_kind = if kind == "invoice" {
                "Invoice"
            } else if kind == "credit_note" {
                "Credit note"
            } else {
                "Quote"
            };
            return Err(AppError::Conflict(format!(
                "{} number {} is already in use",
                cap_kind, requested
            )));
        }
        if kind == "credit_note"
            && let Some(suffix) = requested.strip_prefix("CN-")
            && !suffix.is_empty()
            && suffix.bytes().all(|byte| byte.is_ascii_digit())
        {
            let next = suffix
                .parse::<i64>()
                .ok()
                .and_then(|number| number.checked_add(1))
                .ok_or_else(|| {
                    AppError::UnprocessableEntity("Credit note number is too large".to_string())
                })?;
            db.execute(
                "UPDATE orgs SET next_credit_note_number = MAX(next_credit_note_number, ?) WHERE id = ?",
                [LibsqlValue::Integer(next), LibsqlValue::Integer(org_id)],
            )
            .await?;
        }
        if kind == "quote" || kind == "invoice" {
            let (prefix_col, counter_col, default_prefix) = if kind == "invoice" {
                ("invoice_number_prefix", "next_invoice_number", "INV-")
            } else {
                ("quote_number_prefix", "next_quote_number", "Q-")
            };
            let mut rows = db
                .query(
                    &format!("SELECT {prefix_col}, {counter_col} FROM orgs WHERE id = ?"),
                    [LibsqlValue::Integer(org_id)],
                )
                .await?;
            let prefix = match rows.next().await? {
                Some(row) => {
                    if !row.get::<Option<i64>>(1)?.is_some_and(|number| number >= 1) {
                        return Err(AppError::Conflict(
                            "Document sequence is invalid".to_string(),
                        ));
                    }
                    row.get::<Option<String>>(0)?
                        .unwrap_or_else(|| default_prefix.to_string())
                }
                None => return Err(AppError::NotFound),
            };
            while rows.next().await?.is_some() {}
            if let Some(suffix) = requested.strip_prefix(&prefix)
                && !suffix.is_empty()
                && suffix.bytes().all(|byte| byte.is_ascii_digit())
            {
                let next = suffix
                    .parse::<i64>()
                    .ok()
                    .and_then(|number| number.checked_add(1))
                    .ok_or_else(|| {
                        AppError::UnprocessableEntity("Document number is too large".to_string())
                    })?;
                db.execute(
                    &format!("UPDATE orgs SET {counter_col} = MAX({counter_col}, ?) WHERE id = ?"),
                    [LibsqlValue::Integer(next), LibsqlValue::Integer(org_id)],
                )
                .await?;
            }
        }
        return Ok(requested.to_string());
    }

    if kind == "credit_note" {
        for _ in 0..50 {
            let next_num = {
                let mut rows = db
                    .query(
                        "UPDATE orgs SET next_credit_note_number = next_credit_note_number + 1 \
                         WHERE id = ? AND next_credit_note_number >= 1 \
                         AND next_credit_note_number < 9223372036854775807 \
                         RETURNING next_credit_note_number - 1",
                        [LibsqlValue::Integer(org_id)],
                    )
                    .await?;
                let number = rows
                    .next()
                    .await?
                    .ok_or_else(|| {
                        AppError::Conflict(
                            "Credit note sequence is exhausted or invalid".to_string(),
                        )
                    })?
                    .get::<i64>(0)?;
                while rows.next().await?.is_some() {}
                number
            };
            let candidate = format!("CN-{:04}", next_num);
            if !reference_in_use(db, org_id, kind, &candidate).await? {
                return Ok(candidate);
            }
        }
        return Err(AppError::Conflict(
            "Could not allocate a free credit note number".to_string(),
        ));
    }

    let (prefix_col, counter_col, default_prefix) = if kind == "invoice" {
        ("invoice_number_prefix", "next_invoice_number", "INV-")
    } else {
        ("quote_number_prefix", "next_quote_number", "Q-")
    };

    let check_query = format!("SELECT {} FROM orgs LIMIT 1", counter_col);
    let has_counter_col = db.query(&check_query, ()).await.is_ok();

    if has_counter_col {
        for _ in 0..50 {
            let sql = format!(
                "UPDATE orgs SET {counter_col} = {counter_col} + 1 WHERE id = ? \
                 AND {counter_col} >= 1 AND {counter_col} < 9223372036854775807 \
                 RETURNING {prefix_col} AS prefix, {counter_col} - 1 AS number"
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
                    None => {
                        return Err(AppError::Conflict(
                            "Document sequence is exhausted or invalid".to_string(),
                        ));
                    }
                };
                while rows.next().await?.is_some() {}
                pair
            };

            let candidate = format!("{}{:04}", prefix, number);
            if !reference_in_use(db, org_id, kind, &candidate).await? {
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
            if !reference_in_use(db, org_id, kind, &candidate).await? {
                return Ok(candidate);
            }
        }
    }

    Err(AppError::Conflict(
        "Could not allocate a free document number; check the numbering settings".to_string(),
    ))
}

/// Call inside an immediate transaction together with the operation exposing the document.
pub async fn ensure_document_reference(
    db: &Connection,
    org_id: i64,
    document_id: i64,
    user_id: Option<i64>,
) -> Result<String, AppError> {
    let document = find_by_id(db, org_id, document_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    let current = document
        .get("reference")
        .and_then(Value::as_str)
        .unwrap_or("");
    if !current.trim().is_empty() {
        return Ok(current.to_string());
    }
    let kind = document
        .get("kind")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::Internal("Document is missing its kind".to_string()))?;
    let reference = claim_reference(db, org_id, kind, None).await?;
    db.execute(
        "UPDATE documents SET reference = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Text(reference.clone()),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(document_id),
        ],
    )
    .await?;
    emit_event(
        db,
        org_id,
        "document.reference_assigned",
        "documents",
        document_id,
        Some(&json!({ "kind": kind, "reference": reference })),
        user_id,
    )
    .await?;
    Ok(reference)
}

pub fn pdf_matches_reference(document: &Value) -> bool {
    match document.get("pdf_reference") {
        None => true,
        Some(reference) => {
            reference.as_str()
                == Some(
                    document
                        .get("reference")
                        .and_then(Value::as_str)
                        .unwrap_or(""),
                )
        }
    }
}

pub async fn get_document_columns(db: &Connection) -> Result<HashSet<String>, AppError> {
    crate::db::table_columns(db, "documents").await
}

const DOCUMENT_LIST_SUMMARY_COLUMNS: &str = "id, org_id, client_id, project_id, kind, reference, \
    recipient, client_email, status, issue_date, due_date, tax_percent, project, pdf_layout, \
    retention_percent, retention_amount, retention_amount_minor, retention_release_date, \
    retention_status, discount_value, discount_is_percent, shipping_charges, adjustment, \
    round_off, currency, total, total_minor, balance_due, balance_due_minor, subtotal_minor, \
    discount_amount_minor, tax_amount_minor, meta_json, archived_at, created_at, updated_at";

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
    list_by_org_and_kind_filtered(db, org_id, kind, client_id, None, None, limit, offset, summary)
        .await
}

#[allow(clippy::too_many_arguments)]
pub async fn list_by_org_and_kind_filtered(
    db: &Connection,
    org_id: i64,
    kind: &str,
    client_id: Option<i64>,
    q: Option<&str>,
    po_number: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
    summary: bool,
) -> Result<Vec<Value>, AppError> {
    let cols = if summary {
        DOCUMENT_LIST_SUMMARY_COLUMNS
    } else {
        "*"
    };
    let mut sql = format!(
        "SELECT {} FROM documents WHERE org_id = ? AND kind = ?",
        cols
    );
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

    if let Some(po) = po_number.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND json_extract(meta_json, '$.po_number') = ?");
        args.push(LibsqlValue::Text(po.to_string()));
    }

    if let Some(search) = q.map(str::trim).filter(|s| !s.is_empty()) {
        let like = format!("%{}%", search.to_lowercase());
        sql.push_str(
            " AND (LOWER(COALESCE(reference, '')) LIKE ? \
             OR LOWER(COALESCE(recipient, '')) LIKE ? \
             OR LOWER(COALESCE(project, '')) LIKE ? \
             OR LOWER(COALESCE(json_extract(meta_json, '$.po_number'), '')) LIKE ?)",
        );
        for _ in 0..4 {
            args.push(LibsqlValue::Text(like.clone()));
        }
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

    let doc_kind = doc_obj
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("invoice")
        .to_string();
    if doc_kind == "invoice" {
        if let Ok(mut cn_rows) = db
            .query(
                "SELECT id, reference, status, issue_date, total, total_minor, currency, tax_amount_minor \
                 FROM documents WHERE org_id = ? AND kind = 'credit_note' AND credited_document_id = ? ORDER BY id DESC",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(document_id),
                ],
            )
            .await
        {
            let mut list = Vec::new();
            while let Ok(Some(row)) = cn_rows.next().await {
                if let Ok(j) = row_to_json(&row) {
                    list.push(j);
                }
            }
            doc_obj.insert("credit_notes".to_string(), Value::Array(list));
        }
    } else if doc_kind == "credit_note"
        && let Some(orig_id) = doc_obj.get("credited_document_id").and_then(|v| v.as_i64())
        && let Ok(Some(orig)) = find_by_id(db, org_id, orig_id).await
    {
        doc_obj.insert("credited_invoice".to_string(), orig);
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

pub(crate) async fn fetch_org_bank_details(
    db: &Connection,
    org_id: i64,
) -> Result<String, AppError> {
    let stmt = db
        .prepare("SELECT COALESCE(bank_details, '') FROM orgs WHERE id = ?")
        .await?;
    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;
    let value = if let Some(row) = rows.next().await? {
        match row.get_value(0)? {
            LibsqlValue::Text(s) => s,
            _ => String::new(),
        }
    } else {
        String::new()
    };
    while rows.next().await?.is_some() {}
    Ok(value)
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
    if payload.kind != "quote" && payload.kind != "invoice" && payload.kind != "credit_note" {
        return Err(AppError::UnprocessableEntity(
            "kind must be quote or invoice".to_string(),
        ));
    }

    if payload.kind == "credit_note" {
        let orig_id = payload.credited_document_id.ok_or_else(|| {
            AppError::UnprocessableEntity(
                "credited_document_id is required for a credit note".to_string(),
            )
        })?;
        let orig = match find_by_id(db, org_id, orig_id).await? {
            Some(d) => d,
            None => return Err(AppError::ResourceNotFound),
        };
        let orig_kind = orig.get("kind").and_then(|v| v.as_str()).unwrap_or("");
        let orig_status = orig
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("draft");
        if orig_kind != "invoice"
            || PRE_ISSUE_STATUSES.contains(&orig_status)
            || orig_status == "void"
        {
            return Err(AppError::UnprocessableEntity(
                "Credit notes can only be issued against approved or paid invoices".to_string(),
            ));
        }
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
        if source
            .get("archived_at")
            .is_some_and(|value| !value.is_null())
        {
            return Err(AppError::Conflict(
                "Restore the source quote before creating an invoice.".into(),
            ));
        }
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
    if previous
        .as_ref()
        .and_then(|row| row.get("archived_at"))
        .is_some_and(|value| !value.is_null())
    {
        return Err(AppError::Conflict(
            "Restore this document before editing it.".into(),
        ));
    }

    let prev_client_id = previous
        .as_ref()
        .and_then(|p| p.get("client_id"))
        .and_then(|v| v.as_i64());
    if let Some(cid) = payload.client_id
        && Some(cid) != prev_client_id
    {
        let client = crate::db::clients::find_by_id(db, org_id, cid)
            .await?
            .ok_or(AppError::ResourceNotFound)?;
        if client
            .get("archived_at")
            .is_some_and(|value| !value.is_null())
        {
            return Err(AppError::Conflict(
                "Restore this client before assigning it to a document.".into(),
            ));
        }
    }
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
    {
        let project = crate::db::projects::find_by_id(db, org_id, pid)
            .await?
            .ok_or(AppError::ResourceNotFound)?;
        if project
            .get("archived_at")
            .is_some_and(|value| !value.is_null())
        {
            return Err(AppError::Conflict(
                "Restore this project before assigning it to a document.".into(),
            ));
        }
    }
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
    } else if payload.kind == "credit_note" {
        CREDIT_NOTE_STATUSES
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

    let (items_json_val, subtotal_minor, parsed_lines) = {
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
            let mut tax_lines: Vec<(i64, String, Option<f64>)> = Vec::new();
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
                if !qty.is_finite() || !price.is_finite() {
                    return Err(AppError::UnprocessableEntity(
                        "Document line quantity and price must be finite numbers".to_string(),
                    ));
                }
                let line_minor = line_total_minor(itype, qty, price, exponent);
                if line_minor.abs() > MAX_MINOR {
                    return Err(AppError::UnprocessableEntity(
                        "Document line amount exceeds the maximum allowed limit".to_string(),
                    ));
                }
                subtotal = subtotal.checked_add(line_minor).ok_or_else(|| {
                    AppError::UnprocessableEntity(
                        "Document subtotal exceeds the maximum allowed limit".to_string(),
                    )
                })?;

                let raw_cat = item
                    .get("taxCategory")
                    .or_else(|| item.get("tax_category"))
                    .and_then(|v| v.as_str());
                let tax_cat = normalize_tax_category(raw_cat).to_string();
                let line_rate = item
                    .get("taxRate")
                    .or_else(|| item.get("tax_rate"))
                    .and_then(|v| v.as_f64());

                tax_lines.push((line_minor, tax_cat.clone(), line_rate));

                let mut obj = json!({
                    "description": desc,
                    "quantity": qty,
                    "unitPrice": price,
                    "type": itype,
                });
                if raw_cat.is_some() {
                    obj["taxCategory"] = json!(tax_cat);
                }
                if let Some(rate) = line_rate {
                    obj["taxRate"] = json!(rate);
                }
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
            (json!(list), subtotal, Some(tax_lines))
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
            (val, subtotal, None)
        } else {
            let computed = custom_table_subtotal_minor(&payload.items_json, exponent);
            let subtotal = if computed != 0 {
                computed
            } else if payload.total > 0.0 {
                to_minor(payload.total, exponent)
            } else {
                0i64
            };
            (payload.items_json.clone(), subtotal, None)
        }
    };

    if subtotal_minor.abs() > MAX_MINOR {
        return Err(AppError::UnprocessableEntity(
            "Document subtotal exceeds the maximum allowed limit".to_string(),
        ));
    }

    let (b, tax_summary_val) = compute_tax_aware_breakdown(
        parsed_lines.as_deref(),
        subtotal_minor,
        exponent,
        discount_value,
        discount_is_percent,
        payload.tax_percent,
        payload.prices_include_tax,
        shipping_charges,
        adjustment,
        round_off,
        retention_percent,
    );

    if b.total.abs() > MAX_MINOR || b.subtotal.abs() > MAX_MINOR {
        return Err(AppError::UnprocessableEntity(
            "Document total exceeds the maximum allowed limit".to_string(),
        ));
    }

    if payload.kind == "credit_note" {
        if b.total <= 0 {
            return Err(AppError::UnprocessableEntity(
                "Credit note total must be greater than 0".to_string(),
            ));
        }
        if let Some(orig_id) = payload.credited_document_id
            && let Some(orig) = find_by_id(db, org_id, orig_id).await?
        {
            let orig_total_minor = orig
                .get("total_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or_else(|| {
                    to_minor(
                        orig.get("total").and_then(|v| v.as_f64()).unwrap_or(0.0),
                        exponent,
                    )
                });
            let active_credits =
                get_total_active_credit_minor(db, org_id, orig_id, document_id).await;
            if status != "void" && active_credits + b.total > orig_total_minor {
                return Err(AppError::UnprocessableEntity(
                    "Credit note total exceeds remaining creditable balance on the invoice"
                        .to_string(),
                ));
            }
        }
    }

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
        if !has_module_cached(db, org_id, enabled_modules, &mut loaded_modules, "projects").await? {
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
    let credited_minor = if let Some(id) = document_id {
        if payload.kind == "invoice" {
            get_credited_minor(db, org_id, id).await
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
            derive_invoice_state_with_credit(
                b.total,
                b.retention,
                credited_minor,
                paid_minor,
                &requested,
            )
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

    // Issued invoices without an explicit override freeze the organization's shared bank details
    // at issue time so later settings changes cannot rewrite already-issued invoices.
    let effective_bank_details = if payload.kind == "invoice"
        && !PRE_ISSUE_STATUSES.contains(&final_status.as_str())
        && final_status != "void"
        && payload.bank_details.trim().is_empty()
    {
        let existing_bank = previous
            .as_ref()
            .and_then(|p| p.get("bank_details"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if !existing_bank.is_empty() {
            existing_bank.to_string()
        } else {
            fetch_org_bank_details(db, org_id).await?
        }
    } else {
        payload.bank_details.clone()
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

    let deferred = matches!(payload.kind.as_str(), "quote" | "invoice")
        && matches!(
            final_status.as_str(),
            "draft" | "pending_approval" | "rejected" | "void"
        );
    let reference = if let Some(prev) = &previous {
        let current = prev.get("reference").and_then(|v| v.as_str()).unwrap_or("");
        match payload.reference.as_deref().map(str::trim) {
            Some(requested) if !requested.is_empty() && requested != current => {
                claim_reference(db, org_id, &payload.kind, Some(requested)).await?
            }
            _ if current.is_empty() && !deferred => {
                claim_reference(db, org_id, &payload.kind, None).await?
            }
            _ => current.to_string(),
        }
    } else if deferred && payload.reference.as_deref().unwrap_or("").trim().is_empty() {
        String::new()
    } else {
        claim_reference(db, org_id, &payload.kind, payload.reference.as_deref()).await?
    };

    let existing_columns = get_document_columns(db).await?;

    let meta_json_str =
        serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());
    let items_json_str =
        serde_json::to_string(&items_json_val).unwrap_or_else(|_| "[]".to_string());
    let tax_summary_str =
        serde_json::to_string(&tax_summary_val).unwrap_or_else(|_| "{}".to_string());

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
            args.push(LibsqlValue::Text(effective_bank_details.clone()));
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
        if existing_columns.contains("credited_document_id") {
            set_clauses.push("credited_document_id=?".to_string());
            args.push(
                payload
                    .credited_document_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
            );
        }
        if existing_columns.contains("prices_include_tax") {
            set_clauses.push("prices_include_tax=?".to_string());
            args.push(LibsqlValue::Integer(if payload.prices_include_tax {
                1
            } else {
                0
            }));
        }
        if existing_columns.contains("tax_summary_json") {
            set_clauses.push("tax_summary_json=?".to_string());
            args.push(LibsqlValue::Text(tax_summary_str.clone()));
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
            args.push(LibsqlValue::Text(effective_bank_details.clone()));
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
        if existing_columns.contains("credited_document_id") {
            cols.push("credited_document_id".to_string());
            args.push(
                payload
                    .credited_document_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
            );
        }
        if existing_columns.contains("prices_include_tax") {
            cols.push("prices_include_tax".to_string());
            args.push(LibsqlValue::Integer(if payload.prices_include_tax {
                1
            } else {
                0
            }));
        }
        if existing_columns.contains("tax_summary_json") {
            cols.push("tax_summary_json".to_string());
            args.push(LibsqlValue::Text(tax_summary_str.clone()));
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

    if payload.kind == "credit_note"
        && let Some(orig_id) = payload.credited_document_id
    {
        let prev_status = previous
            .as_ref()
            .and_then(|p| p.get("status"))
            .and_then(|v| v.as_str())
            .unwrap_or("draft");
        if final_status == "approved" || prev_status == "approved" {
            sync_credited_invoice_balance(db, org_id, orig_id, user_id).await?;
        }
    }

    match find_by_id_with_client(db, org_id, final_id).await? {
        Some(doc) => Ok(doc),
        None => Err(AppError::Internal(
            "Failed to read back saved document".to_string(),
        )),
    }
}

pub async fn sync_credited_invoice_balance(
    db: &Connection,
    org_id: i64,
    invoice_id: i64,
    user_id: i64,
) -> Result<(), AppError> {
    let Some(inv) = find_by_id(db, org_id, invoice_id).await? else {
        return Ok(());
    };
    if inv.get("kind").and_then(|v| v.as_str()) != Some("invoice") {
        return Ok(());
    }
    let current_status = inv
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("draft");
    if current_status == "void" {
        return Ok(());
    }
    let currency = inv
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("AED");
    let exp = currency_exponent(Some(currency));
    let total_minor = inv
        .get("total_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or_else(|| {
            to_minor(
                inv.get("total").and_then(|v| v.as_f64()).unwrap_or(0.0),
                exp,
            )
        });
    let retention_minor = inv
        .get("retention_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let paid_minor = get_paid_minor(db, org_id, invoice_id).await;
    let credited_minor = get_credited_minor(db, org_id, invoice_id).await;
    let (balance_minor, new_status) = derive_invoice_state_with_credit(
        total_minor,
        retention_minor,
        credited_minor,
        paid_minor,
        current_status,
    );
    let balance_due = from_minor(balance_minor, exp);
    let existing_cols = get_document_columns(db).await?;
    if existing_cols.contains("balance_due_minor") {
        db.execute(
            "UPDATE documents SET balance_due = ?, balance_due_minor = ?, status = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Real(balance_due),
                LibsqlValue::Integer(balance_minor),
                LibsqlValue::Text(new_status.clone()),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(invoice_id),
            ],
        )
        .await?;
    } else {
        db.execute(
            "UPDATE documents SET balance_due = ?, status = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Real(balance_due),
                LibsqlValue::Text(new_status.clone()),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(invoice_id),
            ],
        )
        .await?;
    }
    if new_status != current_status {
        emit_event(
            db,
            org_id,
            "document.status_changed",
            "documents",
            invoice_id,
            Some(&json!({ "from": current_status, "to": new_status })),
            Some(user_id),
        )
        .await?;
    }
    Ok(())
}

pub async fn create_credit_note_for_invoice(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    may_manage: bool,
    enabled_modules: Option<&HashSet<String>>,
    invoice_id: i64,
    mut override_val: Value,
) -> Result<Value, AppError> {
    let orig = match find_by_id(db, org_id, invoice_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };
    let orig_kind = orig.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    let orig_status = orig
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("draft");
    if orig_kind != "invoice" || PRE_ISSUE_STATUSES.contains(&orig_status) || orig_status == "void"
    {
        return Err(AppError::UnprocessableEntity(
            "Credit notes can only be issued against approved or paid invoices".to_string(),
        ));
    }

    let orig_items = match orig.get("items_json") {
        Some(Value::String(s)) => serde_json::from_str::<Value>(s).unwrap_or(json!([])),
        Some(v) => v.clone(),
        None => json!([]),
    };
    let obj = override_val.as_object_mut();
    let get_str = |key: &str| -> Option<String> {
        obj.as_ref()
            .and_then(|m| m.get(key))
            .and_then(|v| v.as_str())
            .map(String::from)
    };

    let items_json = obj
        .as_ref()
        .and_then(|m| {
            m.get("items_json")
                .or_else(|| m.get("items"))
                .or_else(|| m.get("lines"))
        })
        .cloned()
        .filter(|v| !v.is_null())
        .unwrap_or(orig_items);

    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let status = get_str("status").unwrap_or_else(|| {
        if may_manage {
            "approved".to_string()
        } else {
            "draft".to_string()
        }
    });

    let payload = DocumentPayload {
        kind: "credit_note".to_string(),
        client_id: orig.get("client_id").and_then(|v| v.as_i64()),
        project_id: orig.get("project_id").and_then(|v| v.as_i64()),
        reference: get_str("reference"),
        recipient: get_str("recipient").or_else(|| {
            orig.get("recipient")
                .and_then(|v| v.as_str())
                .map(String::from)
        }),
        client_email: get_str("client_email").unwrap_or_else(|| {
            orig.get("client_email")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        }),
        client_address: get_str("client_address").unwrap_or_else(|| {
            orig.get("client_address")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        }),
        status,
        issue_date: Some(get_str("issue_date").unwrap_or(today)),
        due_date: None,
        notes: get_str("notes").unwrap_or_else(|| {
            format!(
                "Credit note for invoice {}",
                orig.get("reference").and_then(|v| v.as_str()).unwrap_or("")
            )
        }),
        tax_percent: obj
            .as_ref()
            .and_then(|m| m.get("tax_percent"))
            .and_then(|v| v.as_f64())
            .unwrap_or_else(|| {
                orig.get("tax_percent")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0)
            }),
        items_json,
        currency: orig
            .get("currency")
            .and_then(|v| v.as_str())
            .map(String::from),
        credited_document_id: Some(invoice_id),
        prices_include_tax: obj
            .as_ref()
            .and_then(|m| m.get("prices_include_tax"))
            .and_then(|v| v.as_bool())
            .unwrap_or_else(|| {
                orig.get("prices_include_tax")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0)
                    != 0
            }),
        discount_value: obj
            .as_ref()
            .and_then(|m| m.get("discount_value"))
            .and_then(|v| v.as_f64())
            .unwrap_or_else(|| {
                orig.get("discount_value")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0)
            }),
        discount_is_percent: obj
            .as_ref()
            .and_then(|m| m.get("discount_is_percent"))
            .and_then(|v| v.as_bool())
            .unwrap_or_else(|| {
                orig.get("discount_is_percent")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(1)
                    != 0
            }),
        meta_json: json!({
            "credited_invoice_reference": orig.get("reference"),
        }),
        ..Default::default()
    };

    let created = save_document_with_modules(
        db,
        org_id,
        payload,
        None,
        user_id,
        may_manage,
        enabled_modules,
    )
    .await?;

    if let Some(cid) = created.get("id").and_then(|v| v.as_i64()) {
        emit_event(
            db,
            org_id,
            "credit_note.created",
            "documents",
            cid,
            Some(&json!({
                "credited_document_id": invoice_id,
                "reference": created.get("reference"),
                "total": created.get("total"),
            })),
            Some(user_id),
        )
        .await?;
    }

    Ok(created)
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
    if document
        .get("archived_at")
        .is_some_and(|value| !value.is_null())
    {
        return Err(AppError::Conflict(
            "Restore this document before changing its status.".into(),
        ));
    }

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
    } else if kind == "credit_note" {
        CREDIT_NOTE_STATUSES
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

    if matches!(kind, "quote" | "invoice") && matches!(target.as_str(), "open" | "approved") {
        ensure_document_reference(db, org_id, document_id, Some(user_id)).await?;
    }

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
        let current_bank = document
            .get("bank_details")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        let should_snapshot_bank = existing_columns.contains("bank_details")
            && kind == "invoice"
            && PRE_ISSUE_STATUSES.contains(&current)
            && !PRE_ISSUE_STATUSES.contains(&target.as_str())
            && current_bank.is_empty();
        let snapshot_bank = if should_snapshot_bank {
            fetch_org_bank_details(db, org_id).await?
        } else {
            String::new()
        };
        if !snapshot_bank.trim().is_empty() {
            db.execute(
                "UPDATE documents SET status=?, bank_details=?, updated_at=datetime('now') WHERE id=? AND org_id=?",
                [
                    LibsqlValue::Text(target.clone()),
                    LibsqlValue::Text(snapshot_bank),
                    LibsqlValue::Integer(document_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await?;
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

    if kind == "credit_note"
        && let Some(orig_id) = document
            .get("credited_document_id")
            .and_then(|v| v.as_i64())
    {
        sync_credited_invoice_balance(db, org_id, orig_id, user_id).await?;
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

    ensure_document_reference(db, org_id, quote_id, Some(user_id)).await?;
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
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let doc = find_by_id(&tx, org_id, document_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if doc.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::BadRequest(
            "Archive this document before deleting it.".into(),
        ));
    }
    if doc.get("status").and_then(Value::as_str) != Some("draft")
        || doc
            .get("storage_key")
            .and_then(Value::as_str)
            .is_some_and(|value| !value.is_empty())
    {
        return Err(AppError::Conflict("Only an unlinked draft without a saved PDF can be deleted. Keep this document archived to preserve its history.".into()));
    }
    if crate::db::references::has_references(
        &tx,
        org_id,
        document_id,
        &[
            "document_id",
            "invoice_id",
            "quote_id",
            "credited_document_id",
            "committed_document_id",
        ],
        &["worker_invoice_pending"],
    )
    .await?
    {
        return Err(AppError::Conflict("This document has linked records and cannot be deleted. Keep it archived to preserve its history.".into()));
    }
    tx.execute(
        "DELETE FROM documents WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(document_id),
        ],
    )
    .await?;

    emit_event(
        &tx,
        org_id,
        "document.deleted",
        "documents",
        document_id,
        None,
        Some(user_id),
    )
    .await?;
    tx.commit().await?;

    Ok(())
}

pub async fn set_document_archived(
    db: &Connection,
    org_id: i64,
    document_id: i64,
    user_id: i64,
    archived: bool,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let changed = tx.execute(if archived { "UPDATE documents SET archived_at = datetime('now'), updated_at = datetime('now') WHERE org_id = ? AND id = ? AND archived_at IS NULL" } else { "UPDATE documents SET archived_at = NULL, updated_at = datetime('now') WHERE org_id = ? AND id = ? AND archived_at IS NOT NULL" }, [org_id, document_id]).await?;
    if changed != 1 {
        return Err(AppError::Conflict(
            "Document not found or already in the requested state.".into(),
        ));
    }
    emit_event(
        &tx,
        org_id,
        if archived {
            "document.archived"
        } else {
            "document.restored"
        },
        "documents",
        document_id,
        None,
        Some(user_id),
    )
    .await?;
    tx.commit().await?;
    find_by_id(db, org_id, document_id)
        .await?
        .ok_or(AppError::ResourceNotFound)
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
