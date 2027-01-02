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
    #[serde(default, alias = "contractId")]
    pub contract_id: Option<i64>,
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
    #[serde(default)]
    pub timesheet_ids: Vec<i64>,
    #[serde(skip)]
    pub skip_timesheet_source_sync: bool,
}

impl Default for DocumentPayload {
    fn default() -> Self {
        DocumentPayload {
            kind: "invoice".to_string(),
            client_id: None,
            project_id: None,
            contract_id: None,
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
            timesheet_ids: Vec::new(),
            skip_timesheet_source_sync: false,
        }
    }
}

async fn has_db_table(db: &Connection, table_name: &str) -> Result<bool, AppError> {
    let stmt = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
        .await?;
    let mut rows = stmt
        .query([LibsqlValue::Text(table_name.to_string())])
        .await?;
    let exists = rows.next().await?.is_some();
    while rows.next().await?.is_some() {}
    Ok(exists)
}

fn collect_document_timesheet_ids(payload: &DocumentPayload) -> Vec<i64> {
    let mut ids = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |id: i64| {
        if id > 0 && seen.insert(id) {
            ids.push(id);
        }
    };
    for &id in &payload.timesheet_ids {
        push(id);
    }
    if let Some(arr) = payload
        .meta_json
        .as_object()
        .and_then(|m| m.get("timesheet_ids"))
        .and_then(|v| v.as_array())
    {
        for v in arr {
            if let Some(id) = v.as_i64() {
                push(id);
            }
        }
    }
    if let Some(arr) = payload.items_json.as_array() {
        for item in arr {
            let st = item
                .get("source_type")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if st == "timesheet"
                && let Some(id) = item
                    .get("source_id")
                    .or_else(|| item.get("timesheet_id"))
                    .and_then(|v| v.as_i64())
            {
                push(id);
            } else if let Some(id) = item.get("timesheet_id").and_then(|v| v.as_i64()) {
                push(id);
            }
            if let Some(sub) = item.get("source_timesheet_ids").and_then(|v| v.as_array()) {
                for v in sub {
                    if let Some(id) = v.as_i64() {
                        push(id);
                    }
                }
            }
        }
    }
    ids
}

async fn validate_invoice_timesheets(
    db: &Connection,
    org_id: i64,
    document_id: Option<i64>,
    effective_contract_id: Option<i64>,
    effective_project_id: Option<i64>,
    billing_category: Option<&str>,
    timesheet_ids: &[i64],
) -> Result<(), AppError> {
    if timesheet_ids.is_empty() || !has_db_table(db, "timesheets").await? {
        return Ok(());
    }
    if billing_category == Some("LUMP_SUM") {
        return Err(AppError::Conflict(
            "Lump-sum contracts bill from milestones or SOV, not timesheets.".to_string(),
        ));
    }

    let placeholders = timesheet_ids
        .iter()
        .map(|_| "?")
        .collect::<Vec<_>>()
        .join(",");
    if has_db_table(db, "invoice_line_sources").await? {
        let sql = format!(
            "SELECT source_id, invoice_id FROM invoice_line_sources
             WHERE org_id = ? AND source_type = 'timesheet' AND source_id IN ({placeholders})"
        );
        let stmt = db.prepare(&sql).await?;
        let mut args = vec![LibsqlValue::Integer(org_id)];
        for id in timesheet_ids {
            args.push(LibsqlValue::Integer(*id));
        }
        let mut rows = stmt.query(args).await?;
        while let Some(r) = rows.next().await? {
            let sid = r.get::<i64>(0).unwrap_or(0);
            let inv_id = r.get::<i64>(1).unwrap_or(0);
            if Some(inv_id) != document_id {
                return Err(AppError::Conflict(format!(
                    "Timesheet {sid} has already been invoiced."
                )));
            }
        }
        while rows.next().await?.is_some() {}
    }

    let ts_cols = crate::db::timesheets::timesheet_columns(db).await?;
    let signed_select = if ts_cols.contains("signature_waived_at") {
        "client_signed_at, signature_waived_at"
    } else {
        "NULL AS client_signed_at, NULL AS signature_waived_at"
    };
    let sql = format!(
        "SELECT id, project_id, contract_id, status, is_billable, invoice_id, archived_at, {signed_select}
         FROM timesheets WHERE org_id = ? AND id IN ({placeholders})"
    );
    let stmt = db.prepare(&sql).await?;
    let mut args = vec![LibsqlValue::Integer(org_id)];
    for id in timesheet_ids {
        args.push(LibsqlValue::Integer(*id));
    }
    let mut rows = stmt.query(args).await?;
    let mut found = 0_usize;
    while let Some(r) = rows.next().await? {
        found += 1;
        let tid = r.get::<i64>(0).unwrap_or(0);
        let pid = r.get::<i64>(1).ok();
        let cid = r.get::<i64>(2).ok();
        let status = r.get::<String>(3).unwrap_or_default();
        let is_billable = r.get::<i64>(4).unwrap_or(0) != 0;
        let inv_id = r.get::<i64>(5).ok();
        let archived = r.get::<String>(6).ok().is_some_and(|s| !s.is_empty());
        let client_signed = r.get::<String>(7).ok().is_some_and(|s| !s.is_empty());
        let waived = r.get::<String>(8).ok().is_some_and(|s| !s.is_empty());

        if archived {
            return Err(AppError::Conflict(format!(
                "Timesheet {tid} is archived and cannot be invoiced."
            )));
        }
        if !is_billable {
            return Err(AppError::UnprocessableEntity(format!(
                "Timesheet {tid} is non-billable."
            )));
        }
        if let Some(existing_inv) = inv_id
            && Some(existing_inv) != document_id
        {
            return Err(AppError::Conflict(format!(
                "Timesheet {tid} has already been invoiced."
            )));
        }
        if let Some(ecid) = effective_contract_id
            && let Some(tcid) = cid
            && tcid != ecid
        {
            return Err(AppError::UnprocessableEntity(format!(
                "Timesheet {tid} belongs to a different contract."
            )));
        }
        if let Some(epid) = effective_project_id
            && let Some(tpid) = pid
            && tpid != epid
        {
            return Err(AppError::UnprocessableEntity(format!(
                "Timesheet {tid} belongs to a different project."
            )));
        }
        let eligible = status == "CLIENT_SIGNED"
            || (matches!(status.as_str(), "APPROVED" | "LOCKED") && (client_signed || waived));
        if !eligible {
            return Err(AppError::Conflict(format!(
                "Timesheet {tid} requires client sign-off or signature waiver before invoicing (current status: {status})."
            )));
        }
    }
    while rows.next().await?.is_some() {}
    if found != timesheet_ids.len() {
        return Err(AppError::ResourceNotFound);
    }
    Ok(())
}

async fn sync_manual_invoice_timesheets(
    db: &Connection,
    org_id: i64,
    invoice_id: i64,
    timesheet_ids: &[i64],
) -> Result<(), AppError> {
    if !has_db_table(db, "timesheets").await? {
        return Ok(());
    }
    let ts_cols = crate::db::timesheets::timesheet_columns(db).await?;
    let has_p3 = ts_cols.contains("client_signed_at");

    // Unlock previously attached draft timesheets that were removed from this draft invoice.
    let mut current_rows = db
        .query(
            "SELECT id FROM timesheets WHERE org_id = ? AND invoice_id = ?",
            [org_id, invoice_id],
        )
        .await?;
    let mut prev_ids = Vec::new();
    while let Some(r) = current_rows.next().await? {
        if let Ok(id) = r.get::<i64>(0) {
            prev_ids.push(id);
        }
    }
    for old_id in prev_ids {
        if !timesheet_ids.contains(&old_id) {
            if has_p3 {
                db.execute(
                    "UPDATE timesheets
                     SET invoice_id = NULL, billed_at = NULL,
                         status = CASE WHEN client_signed_at IS NOT NULL THEN 'CLIENT_SIGNED' WHEN approved_at IS NOT NULL THEN 'APPROVED' ELSE 'DRAFT' END,
                         updated_at = datetime('now')
                     WHERE org_id = ? AND id = ? AND invoice_id = ?",
                    [org_id, old_id, invoice_id],
                )
                .await?;
            } else {
                db.execute(
                    "UPDATE timesheets SET invoice_id = NULL, billed_at = NULL,
                         status = CASE WHEN approved_at IS NOT NULL THEN 'APPROVED' ELSE 'DRAFT' END,
                         updated_at = datetime('now')
                     WHERE org_id = ? AND id = ? AND invoice_id = ?",
                    [org_id, old_id, invoice_id],
                )
                .await?;
            }
            if has_db_table(db, "invoice_line_sources").await? {
                db.execute(
                    "DELETE FROM invoice_line_sources WHERE org_id = ? AND invoice_id = ? AND source_type = 'timesheet' AND source_id = ?",
                    [org_id, invoice_id, old_id],
                )
                .await?;
            }
        }
    }

    if timesheet_ids.is_empty() {
        return Ok(());
    }
    let has_ils = has_db_table(db, "invoice_line_sources").await?;
    for (idx, &tid) in timesheet_ids.iter().enumerate() {
        let affected = db
            .execute(
                "UPDATE timesheets
                 SET status = 'LOCKED', invoice_id = ?, billed_at = COALESCE(billed_at, datetime('now')),
                     updated_at = datetime('now')
                 WHERE org_id = ? AND id = ? AND (invoice_id IS NULL OR invoice_id = ?) AND archived_at IS NULL",
                [invoice_id, org_id, tid, invoice_id],
            )
            .await?;
        if affected != 1 {
            return Err(AppError::Conflict(format!(
                "Timesheet {tid} was already invoiced concurrently."
            )));
        }
        if has_ils {
            let mut exists = false;
            let ex_stmt = db
                .prepare(
                    "SELECT invoice_id FROM invoice_line_sources
                     WHERE org_id = ? AND source_type = 'timesheet' AND source_id = ?",
                )
                .await?;
            let mut ex_rows = ex_stmt.query([org_id, tid]).await?;
            if let Some(r) = ex_rows.next().await? {
                let owner_inv = r.get::<i64>(0).unwrap_or(0);
                if owner_inv != invoice_id {
                    return Err(AppError::Conflict(format!(
                        "Timesheet {tid} was already invoiced concurrently."
                    )));
                }
                exists = true;
            }
            while ex_rows.next().await?.is_some() {}
            if !exists {
                db.execute(
                    "INSERT INTO invoice_line_sources (org_id, invoice_id, line_index, source_type, source_id, amount_minor)
                     VALUES (?, ?, ?, 'timesheet', ?, 0)",
                    [org_id, invoice_id, idx as i64, tid],
                )
                .await?;
            }
        }
    }
    Ok(())
}

/// Releases unbilled sources when an unpaid invoice is voided:
/// unlocks timesheets, restores milestones, reverses SOV billed amounts, and removes `invoice_line_sources`.
/// Approved credit notes deliberately do NOT call this so disputed/credited hours stay locked against accidental re-billing.
pub async fn release_invoice_billing_sources(
    db: &Connection,
    org_id: i64,
    invoice_id: i64,
) -> Result<(), AppError> {
    if has_db_table(db, "project_milestones").await? {
        let _ = db
            .execute(
                "UPDATE project_milestones SET status='Pending', invoice_id=NULL WHERE invoice_id = ? \
                 AND project_id IN (SELECT id FROM projects WHERE org_id = ?)",
                [
                    LibsqlValue::Integer(invoice_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await;
    }

    if has_db_table(db, "timesheets").await? {
        let ts_cols = crate::db::timesheets::timesheet_columns(db).await?;
        let mut ts_rows = db
            .query(
                "SELECT id, employee_id, work_date, approved_at FROM timesheets WHERE org_id = ? AND invoice_id = ?",
                [org_id, invoice_id],
            )
            .await?;
        let mut to_release = Vec::new();
        while let Some(r) = ts_rows.next().await? {
            to_release.push((
                r.get::<i64>(0).unwrap_or(0),
                r.get::<i64>(1).unwrap_or(0),
                r.get::<String>(2).unwrap_or_default(),
            ));
        }
        let has_client_signed = ts_cols.contains("client_signed_at");
        for (tid, emp_id, work_date) in to_release {
            let payroll_locked = !work_date.is_empty()
                && crate::db::timesheets::is_period_locked_by_payroll(
                    db, org_id, emp_id, &work_date,
                )
                .await
                .unwrap_or(false);
            if payroll_locked {
                db.execute(
                    "UPDATE timesheets SET invoice_id = NULL, billed_at = NULL, updated_at = datetime('now')
                     WHERE org_id = ? AND id = ?",
                    [org_id, tid],
                )
                .await?;
            } else if has_client_signed {
                db.execute(
                    "UPDATE timesheets
                     SET invoice_id = NULL, billed_at = NULL,
                         status = CASE
                             WHEN client_signed_at IS NOT NULL THEN 'CLIENT_SIGNED'
                             WHEN approved_at IS NOT NULL THEN 'APPROVED'
                             ELSE 'DRAFT'
                         END,
                         updated_at = datetime('now')
                     WHERE org_id = ? AND id = ?",
                    [org_id, tid],
                )
                .await?;
            } else {
                db.execute(
                    "UPDATE timesheets
                     SET invoice_id = NULL, billed_at = NULL,
                         status = CASE WHEN approved_at IS NOT NULL THEN 'APPROVED' ELSE 'DRAFT' END,
                         updated_at = datetime('now')
                     WHERE org_id = ? AND id = ?",
                    [org_id, tid],
                )
                .await?;
            }
        }
    }

    if has_db_table(db, "invoice_line_sources").await? {
        if has_db_table(db, "contract_items").await? {
            let mut sov_rows = db
                .query(
                    "SELECT source_id, COALESCE(SUM(amount_minor), 0)
                     FROM invoice_line_sources
                     WHERE org_id = ? AND invoice_id = ? AND source_type = 'sov_item'
                     GROUP BY source_id",
                    [org_id, invoice_id],
                )
                .await?;
            let mut reversals = Vec::new();
            while let Some(r) = sov_rows.next().await? {
                reversals.push((r.get::<i64>(0).unwrap_or(0), r.get::<i64>(1).unwrap_or(0)));
            }
            for (ci_id, amt) in reversals {
                db.execute(
                    "UPDATE contract_items
                     SET billed_amount_minor = MAX(0, billed_amount_minor - ?1),
                         status = CASE
                             WHEN MAX(0, billed_amount_minor - ?1) <= 0 THEN 'PENDING'
                             WHEN MAX(0, billed_amount_minor - ?1) < total_amount_minor THEN 'IN_PROGRESS'
                             ELSE 'BILLED'
                         END
                     WHERE org_id = ?2 AND id = ?3",
                    [amt, org_id, ci_id],
                )
                .await?;
            }
        }
        db.execute(
            "DELETE FROM invoice_line_sources WHERE org_id = ? AND invoice_id = ?",
            [org_id, invoice_id],
        )
        .await?;
    }

    Ok(())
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
pub const QUOTE_STATUSES: &[&str] = &[
    "draft",
    "open",
    "pending_approval",
    "approved",
    "rejected",
    "changes_requested",
    "superseded",
    "expired",
    "withdrawn",
];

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

/// ISO minor units from the pinned currency-code reference below. Unknown
/// three-letter codes retain the existing two-decimal fallback.
pub fn currency_exponent(code: Option<&str>) -> i32 {
    match normalize_currency(code).as_deref() {
        Some("BIF" | "CLP" | "DJF" | "GNF" | "ISK" | "JPY" | "KMF" | "KRW" | "PYG" | "RWF" | "UGX" | "UYI" | "VND" | "VUV" | "XAF" | "XOF" | "XPF") => 0,
        Some("BHD" | "IQD" | "JOD" | "KWD" | "LYD" | "OMR" | "TND") => 3,
        Some("CLF" | "UYW") => 4,
        _ => 2,
    }
}

/// Conservatively restrict external integrations until their currency-specific
/// scales and import semantics are independently verified. This list is not a
/// statement that the internal ledger currently uses a different ISO scale.
/// Source: datasets/currency-codes, revision aa9ca4b5a52eeb80d4d04cb2fee136aed9edd483.
pub fn currency_requires_external_scale_review(code: &str) -> bool {
    matches!(code.trim().to_ascii_uppercase().as_str(),
        "BIF" | "CLF" | "CLP" | "DJF" | "GNF" | "IQD" | "ISK" | "JOD" | "KMF" | "LYD" |
        "PYG" | "RWF" | "TND" | "UGX" | "UYI" | "UYW" | "VUV" | "XAF" | "XOF" | "XPF")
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

pub fn supported_percent_precision(percent: f64) -> bool {
    percent.is_finite() && (percent * 1000.0 - (percent * 1000.0).round()).abs() < 1e-7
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
    parse_table_number_checked(raw).unwrap_or(0.0)
}

fn parse_table_number_checked(raw: &str) -> Option<f64> {
    let mut s = raw.trim();
    if s.is_empty() || s == "^^" || s == "<<" {
        return Some(0.0);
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
        return None;
    }
    let mut dot_count = 0usize;
    let mut digit_count = 0usize;
    for b in unsigned.bytes() {
        if b.is_ascii_digit() {
            digit_count += 1;
        } else if b == b'.' {
            dot_count += 1;
            if dot_count > 1 {
                return None;
            }
        } else {
            return None;
        }
    }
    if digit_count == 0 {
        return None;
    }
    match normalized.parse::<f64>() {
        Ok(v) if v.is_finite() => Some(v),
        _ => None,
    }
}

/// Reject invalid financial cells before calculating: malformed values must never silently become zero.
fn validate_custom_table_numbers(value: &Value, exponent: i32) -> Result<(), AppError> {
    let root = value.as_object().ok_or_else(|| {
        AppError::UnprocessableEntity("Invalid document table format".to_string())
    })?;
    let mut tables = vec![root];
    if let Some(extra) = root
        .get("additionalTables")
        .or_else(|| root.get("additional_tables"))
        .filter(|value| !value.is_null())
    {
        let extra = extra.as_array().ok_or_else(|| {
            AppError::UnprocessableEntity("Invalid additional tables".to_string())
        })?;
        for table in extra {
            tables.push(table.as_object().ok_or_else(|| {
                AppError::UnprocessableEntity("Invalid additional table".to_string())
            })?);
        }
    }
    let mut subtotal = 0i64;
    for (table_index, table) in tables.iter().enumerate() {
        let headers = table.get("headers").and_then(Value::as_array).ok_or_else(|| {
            AppError::UnprocessableEntity(format!("Table {} has invalid columns", table_index + 1))
        })?;
        let rows = table.get("rows").and_then(Value::as_array).ok_or_else(|| {
            AppError::UnprocessableEntity(format!("Table {} has invalid rows", table_index + 1))
        })?;
        let index = |camel: &str, snake: &str| -> Result<Option<usize>, AppError> {
            match table.get(camel).or_else(|| table.get(snake)) {
                None | Some(Value::Null) => Ok(None),
                Some(value) => value
                    .as_u64()
                    .and_then(|i| usize::try_from(i).ok())
                    .filter(|&i| i < headers.len())
                    .map(Some)
                    .ok_or_else(|| AppError::UnprocessableEntity(format!("Table {} has an invalid numeric column", table_index + 1))),
            }
        };
        let amount = index("amountColumnIndex", "amount_column_index")?;
        let quantity = index("quantityColumnIndex", "quantity_column_index")?;
        let rate = index("rateColumnIndex", "rate_column_index")?;
        let Some(amount_index) = amount else {
            continue;
        };
        let auto = matches!((quantity, rate), (Some(q), Some(r)) if q != r);
        let mut table_subtotal = 0i64;
        for (row_index, row) in rows.iter().enumerate() {
            let row = row.as_array().ok_or_else(|| {
                AppError::UnprocessableEntity(format!("Table {} row {} is invalid", table_index + 1, row_index + 1))
            })?;
            let cell = |i: usize| -> &str { row.get(i).and_then(Value::as_str).unwrap_or("") };
            let banner = row.len() > 1 && (row[1..].iter().all(|c| c.as_str() == Some("<<")) ||
                (auto && amount_index > 0 && amount_index < row.len() && cell(amount_index).is_empty() && row.len() > 2 &&
                 row.iter().enumerate().all(|(i, c)| i == 0 || i == amount_index || c.as_str() == Some("<<"))));
            if banner {
                continue;
            }
            let number = |i: usize| -> Result<f64, AppError> {
                if row.get(i).is_some_and(|value| !value.is_string() && !value.is_null()) {
                    return Err(AppError::UnprocessableEntity(format!("Enter a valid number in table {}, row {}, column {}", table_index + 1, row_index + 1, i + 1)));
                }
                parse_table_number_checked(cell(i)).ok_or_else(|| AppError::UnprocessableEntity(format!("Enter a valid number in table {}, row {}, column {}", table_index + 1, row_index + 1, i + 1)))
            };
            let line = if auto {
                let quantity_index = quantity.unwrap();
                let raw = cell(quantity_index).trim();
                let quantity_value = if raw == "-" || raw == "—" {
                    0.0
                } else if !raw.chars().any(|c| c.is_ascii_digit()) && raw.chars().any(char::is_alphabetic) {
                    1.0
                } else {
                    number(quantity_index)?
                };
                quantity_value * number(rate.unwrap())?
            } else {
                number(amount_index)?
            };
            if !line.is_finite() || line.abs() * 10f64.powi(exponent) > MAX_MINOR as f64 {
                return Err(AppError::UnprocessableEntity(format!("Table {} row {} exceeds the maximum allowed amount", table_index + 1, row_index + 1)));
            }
            let line_minor = to_minor(line, exponent);
            table_subtotal = table_subtotal.checked_add(line_minor).ok_or_else(|| {
                AppError::UnprocessableEntity("Document subtotal exceeds the maximum allowed limit".to_string())
            })?;
            subtotal = subtotal.checked_add(line_minor).ok_or_else(|| {
                AppError::UnprocessableEntity("Document subtotal exceeds the maximum allowed limit".to_string())
            })?;
        }
        if table_subtotal.unsigned_abs() > MAX_MINOR as u64 {
            return Err(AppError::UnprocessableEntity(format!(
                "Table {} subtotal exceeds the maximum allowed limit", table_index + 1
            )));
        }
    }
    if subtotal.unsigned_abs() > MAX_MINOR as u64 {
        return Err(AppError::UnprocessableEntity(
            "Document subtotal exceeds the maximum allowed limit".to_string(),
        ));
    }
    Ok(())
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
            let qty_raw = cell(q).trim();
            let qty = if qty_raw.is_empty()
                || qty_raw == "-"
                || qty_raw == "—"
                || qty_raw == "<<"
                || qty_raw == "^^"
            {
                0.0
            } else if !qty_raw.chars().any(|c| c.is_ascii_digit()) && qty_raw.chars().any(char::is_alphabetic) {
                1.0
            } else {
                parse_table_number(qty_raw)
            };
            qty * parse_table_number(cell(r))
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
    compute_breakdown_with_options(
        subtotal_minor,
        exponent,
        discount_value,
        discount_is_percent,
        tax_percent,
        shipping_charges,
        adjustment,
        round_off,
        retention_percent,
        false,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn compute_breakdown_with_options(
    subtotal_minor: i64,
    exponent: i32,
    discount_value: f64,
    discount_is_percent: bool,
    tax_percent: f64,
    shipping_charges: f64,
    adjustment: f64,
    round_off: f64,
    retention_percent: f64,
    pre_vat_retention: bool,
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
    let retention_base = if pre_vat_retention { net } else { total };
    let retention = percent_of(retention_base, retention_percent);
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

// Percent adjustments are independently based on net plus tax, before
// shipping, the legacy adjustment, rounding or other adjustments.
fn calculate_post_tax_adjustments(
    raw: Option<&Value>,
    base_minor: i64,
    exponent: i32,
) -> Result<(i64, Option<Value>), AppError> {
    let Some(raw) = raw.filter(|value| !value.is_null()) else {
        return Ok((0, None));
    };
    let invalid = || AppError::UnprocessableEntity(
        "Review the post-tax adjustments and their amounts.".into(),
    );
    let entries = raw.as_array().filter(|entries| entries.len() <= 20).ok_or_else(invalid)?;
    let mut total: i128 = 0;
    let mut snapshot = Vec::with_capacity(entries.len());
    let scale = 10f64.powi(exponent);
    for entry in entries {
        let item = entry.as_object().ok_or_else(invalid)?;
        let label = item.get("label").and_then(Value::as_str).map(str::trim)
            .filter(|label| !label.is_empty() && label.chars().count() <= 100)
            .ok_or_else(invalid)?;
        let kind = item.get("type").and_then(Value::as_str).ok_or_else(invalid)?;
        let value = item.get("value").and_then(Value::as_f64)
            .filter(|value| value.is_finite()).ok_or_else(invalid)?;
        let amount = match kind {
            "fixed" if value.abs() * scale <= MAX_MINOR as f64
                && (value * scale - (value * scale).round()).abs() < 1e-7 => to_minor(value, exponent),
            "percent" if value.abs() <= 100.0 && supported_percent_precision(value) => percent_of(base_minor, value),
            _ => return Err(invalid()),
        };
        if amount.unsigned_abs() > MAX_MINOR as u64 {
            return Err(invalid());
        }
        total += amount as i128;
        if total.unsigned_abs() > MAX_MINOR as u128 {
            return Err(invalid());
        }
        snapshot.push(json!({"label": label, "type": kind, "value": value, "amount_minor": amount}));
    }
    Ok((total as i64, Some(Value::Array(snapshot))))
}

// Ignore calculated snapshots when comparing issued document definitions.
fn post_tax_definitions(raw: Option<&Value>) -> Value {
    Value::Array(raw.and_then(Value::as_array).map(|entries| entries.iter().map(|entry| {
        json!({
            "label": entry.get("label").and_then(Value::as_str).unwrap_or("").trim(),
            "type": entry.get("type"),
            "value": entry.get("value").and_then(Value::as_f64),
        })
    }).collect()).unwrap_or_default())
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
    pre_vat_retention: bool,
) -> Result<(Breakdown, Value), AppError> {
    // Financial values also cross the browser's safe-integer boundary.
    const MAX_SAFE: i128 = 9_007_199_254_740_991;
    let checked = |value: i128| -> Result<i64, AppError> {
        if !(-MAX_SAFE..=MAX_SAFE).contains(&value) {
            return Err(AppError::UnprocessableEntity("The document's discount or tax allocation exceeds the supported limit.".into()));
        }
        Ok(value as i64)
    };
    let has_line_overrides = lines
        .map(|arr| {
            arr.iter()
                .any(|(_, cat, rate)| cat != "standard" || rate.is_some())
        })
        .unwrap_or(false);

    if !has_line_overrides && !prices_include_tax {
        let b = compute_breakdown_with_options(
            subtotal_minor,
            exponent,
            discount_value,
            discount_is_percent,
            doc_tax_percent,
            shipping_charges,
            adjustment,
            round_off,
            retention_percent,
            pre_vat_retention,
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
        return Ok((b, summary));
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
        Some(arr) if !arr.is_empty() => arr,
        _ => {
            fallback_lines = vec![(subtotal_minor, "standard".to_string(), None)];
            &fallback_lines
        }
    };

    // The caller has already accumulated and checked this exact subtotal.
    let total_raw = subtotal_minor;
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
            let d = checked(((*amt as i128) * (discount_minor as i128)) / (total_raw as i128))?;
            alloc_discounts[i] = d;
            allocated = checked(allocated as i128 + d as i128)?;
        }
        alloc_discounts[max_idx] = checked(
            alloc_discounts[max_idx] as i128 + discount_minor as i128 - allocated as i128,
        )?;
    }

    let mut buckets: std::collections::BTreeMap<(String, i64), (i64, i64, f64)> =
        std::collections::BTreeMap::new();
    let mut net_total = 0i64;
    let mut tax_total = 0i64;
    let mut ex_tax_subtotal = 0i64;

    for (i, (raw_amt, cat, explicit_rate)) in line_slice.iter().enumerate() {
        let discounted = checked(*raw_amt as i128 - alloc_discounts[i] as i128)?;
        let eff_rate = match cat.as_str() {
            "zero_rated" | "exempt" => 0.0,
            "reverse_charge" => 0.0,
            _ => explicit_rate.unwrap_or(doc_tax_percent).max(0.0),
        };
        let (line_ex_raw, line_taxable, line_tax) = if prices_include_tax && eff_rate > 0.0 {
            let divisor = 100.0 + eff_rate;
            let net_after_disc = ((discounted as f64) * 100.0 / divisor).round() as i64;
            let raw_ex = ((*raw_amt as f64) * 100.0 / divisor).round() as i64;
            (raw_ex, net_after_disc, checked(discounted as i128 - net_after_disc as i128)?)
        } else {
            (*raw_amt, discounted, percent_of(discounted, eff_rate))
        };
        ex_tax_subtotal = checked(ex_tax_subtotal as i128 + line_ex_raw as i128)?;
        net_total = checked(net_total as i128 + line_taxable as i128)?;
        tax_total = checked(tax_total as i128 + line_tax as i128)?;

        let display_rate = if cat == "reverse_charge" {
            explicit_rate.unwrap_or(doc_tax_percent).max(0.0)
        } else {
            eff_rate
        };
        let rate_key = (display_rate * 1000.0).round() as i64;
        let entry = buckets
            .entry((cat.clone(), rate_key))
            .or_insert((0, 0, display_rate));
        entry.0 = checked(entry.0 as i128 + line_taxable as i128)?;
        entry.1 = checked(entry.1 as i128 + line_tax as i128)?;
    }

    let actual_discount = if prices_include_tax {
        checked(ex_tax_subtotal as i128 - net_total as i128)?
    } else {
        discount_minor
    };
    let total = checked(net_total as i128 + tax_total as i128 + shipping as i128 + adjust as i128 + rounding as i128)?;
    let retention_base = if pre_vat_retention { net_total } else { total };
    let retention = percent_of(retention_base, retention_percent);
    let balance = checked(total as i128 - retention as i128)?;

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

    Ok((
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
    ))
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
        ("quote", "draft") => vec![
            "open".to_string(),
            "pending_approval".to_string(),
            "approved".to_string(),
            "rejected".to_string(),
            "changes_requested".to_string(),
            "expired".to_string(),
            "withdrawn".to_string(),
        ],
        ("quote", "open") | ("quote", "pending_approval") => {
            let mut list = vec![
                "open",
                "pending_approval",
                "approved",
                "rejected",
                "changes_requested",
                "expired",
                "withdrawn",
            ];
            list.retain(|s| *s != current);
            list.into_iter().map(String::from).collect()
        }
        ("quote", "changes_requested") => vec![
            "open".to_string(),
            "pending_approval".to_string(),
            "approved".to_string(),
            "rejected".to_string(),
            "withdrawn".to_string(),
        ],
        ("quote", "approved") | ("quote", "superseded") | ("quote", "withdrawn") => vec![],
        ("quote", "rejected") | ("quote", "expired") => vec![
            "open".to_string(),
            "pending_approval".to_string(),
            "withdrawn".to_string(),
        ],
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

    // Quote issuance and customer decisions have dedicated audited workflows.
    if kind == "quote" {
        targets.retain(|status| !matches!(status.as_str(), "open" | "approved" | "rejected" | "changes_requested"));
    }

    if !may_manage {
        targets.retain(|s| PRE_ISSUE_STATUSES.contains(&s.as_str()));
    }

    let status_order = [
        "draft",
        "open",
        "pending_approval",
        "changes_requested",
        "approved",
        "overdue",
        "partially_paid",
        "paid",
        "paid_retention",
        "expired",
        "superseded",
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

/// Financial aggregates must fail closed when a database read fails.
async fn invoice_aggregate(
    db: &Connection,
    sql: &str,
    args: Vec<LibsqlValue>,
) -> Result<i64, AppError> {
    let mut rows = db.query(sql, args).await?;
    let row = rows
        .next()
        .await?
        .ok_or_else(|| AppError::Internal("Financial aggregate returned no row".into()))?;
    Ok(row.get::<i64>(0)?)
}

pub async fn get_paid_minor(
    db: &Connection,
    org_id: i64,
    invoice_id: i64,
) -> Result<i64, AppError> {
    invoice_aggregate(db, "SELECT COALESCE((SELECT SUM(amount_minor) FROM invoice_payments WHERE org_id = ?1 AND invoice_id = ?2), 0) + COALESCE((SELECT SUM(amount_minor) FROM customer_credit_applications WHERE org_id = ?1 AND invoice_id = ?2 AND reversed_at IS NULL), 0)", vec![LibsqlValue::Integer(org_id), LibsqlValue::Integer(invoice_id)]).await
}

pub async fn get_credited_minor(
    db: &Connection,
    org_id: i64,
    invoice_id: i64,
) -> Result<i64, AppError> {
    invoice_aggregate(db, "SELECT COALESCE(SUM(total_minor), 0) FROM documents WHERE org_id = ? AND kind = 'credit_note' AND credited_document_id = ? AND status = 'approved'", vec![LibsqlValue::Integer(org_id), LibsqlValue::Integer(invoice_id)]).await
}

/// A payment cannot be reversed while a related credit-note surplus is outstanding.
pub async fn has_credit_note_surplus(db: &Connection, org_id: i64, invoice_id: i64) -> Result<bool, AppError> {
    let mut rows = db.query("SELECT 1 FROM customer_credit_receipts r JOIN documents n ON n.org_id = r.org_id AND n.id = r.source_document_id WHERE r.org_id = ? AND r.source_kind = 'credit_note' AND r.reversed_at IS NULL AND n.credited_document_id = ? LIMIT 1", [org_id, invoice_id]).await?;
    let found = rows.next().await?.is_some(); while rows.next().await?.is_some() {} Ok(found)
}

pub async fn get_total_active_credit_minor(
    db: &Connection,
    org_id: i64,
    invoice_id: i64,
    exclude_doc_id: Option<i64>,
) -> Result<i64, AppError> {
    let sql = if exclude_doc_id.is_some() {
        "SELECT COALESCE(SUM(total_minor), 0) FROM documents WHERE org_id = ? AND kind = 'credit_note' AND credited_document_id = ? AND status != 'void' AND id != ?"
    } else {
        "SELECT COALESCE(SUM(total_minor), 0) FROM documents WHERE org_id = ? AND kind = 'credit_note' AND credited_document_id = ? AND status != 'void'"
    };
    let mut args = vec![
        LibsqlValue::Integer(org_id),
        LibsqlValue::Integer(invoice_id),
    ];
    if let Some(id) = exclude_doc_id {
        args.push(LibsqlValue::Integer(id));
    }
    invoice_aggregate(db, sql, args).await
}

/// Validate a retained balance while holding the caller's write transaction.
/// Existing metadata-only drafts are detected so migration does not permit a
/// second claim against the same source.
async fn validate_retention_release(
    db: &Connection,
    org_id: i64,
    source_id: i64,
    release_id: Option<i64>,
    client_id: Option<i64>,
    currency: &str,
    total_minor: i64,
    tax_minor: i64,
) -> Result<(), AppError> {
    if Some(source_id) == release_id {
        return Err(AppError::UnprocessableEntity("An invoice cannot release its own retention.".into()));
    }
    let original = find_by_id(db, org_id, source_id).await?.ok_or(AppError::ResourceNotFound)?;
    if original.get("kind").and_then(Value::as_str) != Some("invoice")
        || original.get("archived_at").is_some_and(|value| !value.is_null())
        || !matches!(original.get("status").and_then(Value::as_str), Some("paid" | "paid_retention"))
        || original.get("retention_status").and_then(Value::as_str).unwrap_or("held") != "held"
    {
        return Err(AppError::Conflict("The source invoice must be active, settled and still holding retention.".into()));
    }
    if original.get("client_id").and_then(Value::as_i64) != client_id {
        return Err(AppError::UnprocessableEntity("The retention invoice must use the source customer.".into()));
    }
    let source_currency = original.get("currency").and_then(Value::as_str).and_then(|value| normalize_currency(Some(value)));
    if source_currency.as_deref() != normalize_currency(Some(currency)).as_deref() {
        return Err(AppError::UnprocessableEntity("The retention invoice must use the source currency.".into()));
    }
    let exp = currency_exponent(source_currency.as_deref());
    let original_total = original.get("total_minor").and_then(Value::as_i64).unwrap_or_else(|| to_minor(original.get("total").and_then(Value::as_f64).unwrap_or(0.0), exp));
    let retained = original.get("retention_amount_minor").and_then(Value::as_i64).unwrap_or_else(|| to_minor(original.get("retention_amount").and_then(Value::as_f64).unwrap_or(0.0), exp));
    let paid = get_paid_minor(db, org_id, source_id).await?;
    let credited = get_credited_minor(db, org_id, source_id).await?;
    let remaining = original_total.saturating_sub(paid).saturating_sub(credited).max(0);
    if remaining <= 0 || remaining > retained || total_minor != remaining {
        return Err(AppError::Conflict("The retention invoice total must equal the source's remaining retained balance.".into()));
    }
    if (original.get("tax_amount_minor").and_then(Value::as_i64).unwrap_or(0) > 0
        || original.get("tax_percent").and_then(Value::as_f64).unwrap_or(0.0) > 0.0) && tax_minor > 0 {
        return Err(AppError::UnprocessableEntity("Tax was already charged on the original invoice; the retention release must have zero tax.".into()));
    }
    let mut claims = db.query(
        "SELECT release_invoice_id FROM retention_release_claims WHERE org_id = ? AND source_invoice_id = ? AND state = 'active' LIMIT 1",
        [org_id, source_id],
    ).await?;
    if let Some(row) = claims.next().await? {
        let claimed = row.get::<i64>(0)?;
        if Some(claimed) != release_id {
            return Err(AppError::Conflict(format!("A retention release draft already exists (invoice #{claimed}). Open or void it before creating another.")));
        }
    }
    drop(claims);
    let mut duplicates = db.query(
        "SELECT id FROM documents WHERE org_id = ? AND kind = 'invoice' AND status != 'void' AND id != ? AND CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.retention_release_for_invoice_id') END = ? LIMIT 1",
        [org_id, release_id.unwrap_or(0), source_id],
    ).await?;
    if let Some(row) = duplicates.next().await? {
        let existing = row.get::<i64>(0)?;
        return Err(AppError::Conflict(format!("A retention release invoice already exists (invoice #{existing}). Review it before creating another.")));
    }
    Ok(())
}

async fn active_retention_source(db: &Connection, org_id: i64, release_id: i64) -> Result<Option<i64>, AppError> {
    let mut rows = db.query(
        "SELECT source_invoice_id FROM retention_release_claims WHERE org_id = ? AND release_invoice_id = ? AND state = 'active' LIMIT 1",
        [org_id, release_id],
    ).await?;
    match rows.next().await? {
        Some(row) => Ok(Some(row.get::<i64>(0)?)),
        None => Ok(None),
    }
}

async fn has_active_retention_claim(db: &Connection, org_id: i64, source_id: i64) -> Result<bool, AppError> {
    let mut rows = db.query("SELECT 1 FROM retention_release_claims WHERE org_id = ? AND source_invoice_id = ? AND state = 'active' LIMIT 1", [org_id, source_id]).await?;
    Ok(rows.next().await?.is_some())
}

async fn cancel_retention_claim(db: &Connection, org_id: i64, release_id: i64, user_id: i64) -> Result<(), AppError> {
    if let Some(source_id) = active_retention_source(db, org_id, release_id).await? {
        db.execute("UPDATE retention_release_claims SET state = 'cancelled', closed_at = datetime('now') WHERE org_id = ? AND release_invoice_id = ? AND state = 'active'", [org_id, release_id]).await?;
        db.execute("UPDATE documents SET retention_status = 'held', updated_at = datetime('now') WHERE org_id = ? AND id = ? AND retention_status = 'released'", [org_id, source_id]).await?;
        emit_event(db, org_id, "retention.release_cancelled", "documents", source_id, Some(&json!({"release_invoice_id": release_id})), Some(user_id)).await?;
    }
    Ok(())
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

    let prev_contract_id = previous.get("contract_id").and_then(|v| v.as_i64());
    let next_contract_id = payload.contract_id.or(prev_contract_id);
    if prev_contract_id != next_contract_id {
        changed.push("contract_id".to_string());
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

    // These customer-facing fields live in metadata but are part of the issued invoice's billing snapshot.
    let previous_meta = previous
        .get("meta_json")
        .and_then(|value| match value {
            Value::Object(map) => Some(map.clone()),
            Value::String(raw) => serde_json::from_str::<Value>(raw)
                .ok()
                .and_then(|parsed| parsed.as_object().cloned()),
            _ => None,
        })
        .unwrap_or_default();
    for key in ["client_tax_id", "client_display_name", "salutation", "source_quote_reference"] {
        let before = previous_meta.get(key).and_then(Value::as_str).unwrap_or("");
        let after = payload
            .meta_json
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or("");
        if before != after {
            changed.push(key.to_string());
        }
    }
    if post_tax_definitions(previous_meta.get("post_tax_adjustments"))
        != post_tax_definitions(payload.meta_json.get("post_tax_adjustments"))
    {
        changed.push("post-tax adjustments".to_string());
    }
    for key in ["source_quote_id", "source_rates_quote_id", "source_quote_revision"] {
        let before = previous_meta.get(key).and_then(Value::as_i64);
        let after = payload.meta_json.get(key).and_then(Value::as_i64);
        if before != after {
            changed.push(key.to_string());
        }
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

pub(crate) async fn reference_in_use(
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
        "UPDATE documents SET reference = ?, updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE org_id = ? AND id = ?",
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

/// Check only the active saved items; alternate editor-only content is never
/// part of the issued document. Rates-only quotations have no fixed total.
fn validate_issuable_content(document: &Value, rates_only: bool) -> Result<(), AppError> {
    let company = document.get("company_snapshot_json").and_then(Value::as_object);
    if company.is_none_or(|snapshot| snapshot.get("snapshot_version").and_then(Value::as_i64) != Some(1)
        || snapshot.get("id").and_then(Value::as_i64) != document.get("org_id").and_then(Value::as_i64)
        || snapshot.get("name").and_then(Value::as_str).is_none_or(|name| name.trim().is_empty())) {
        return Err(AppError::UnprocessableEntity("Open and save this draft again to capture company details before issuing.".into()));
    }
    fn table_has_content(table: &Value) -> bool {
        let row_has_content = |row: &Value| row.as_array().is_some_and(|cells| {
            cells.iter().filter_map(Value::as_str).any(|cell| {
                let value = cell.trim();
                !value.is_empty() && value != "<<" && value != "^^"
            })
        });
        table.get("rows").and_then(Value::as_array).is_some_and(|rows| rows.iter().any(row_has_content))
            || table.get("additionalTables").or_else(|| table.get("additional_tables"))
                .and_then(Value::as_array).is_some_and(|tables| tables.iter().any(table_has_content))
    }
    let content = document.get("items_json").cloned().unwrap_or(Value::Null);
    let content = match content {
        Value::String(raw) => serde_json::from_str::<Value>(&raw).unwrap_or(Value::Null),
        other => other,
    };
    let has_line = match &content {
        Value::Array(items) => items.iter().any(|item| item.get("description").or_else(|| item.get("desc"))
            .and_then(Value::as_str).is_some_and(|text| !text.trim().is_empty())),
        Value::Object(_) => table_has_content(&content),
        _ => false,
    };
    let positive_total = match document.get("total_minor") {
        Some(value) if !value.is_null() => value.as_i64().is_some_and(|amount| amount > 0 && amount <= MAX_MINOR),
        _ => {
            let exponent = document.get("currency").and_then(Value::as_str)
                .and_then(|currency| normalize_currency(Some(currency)))
                .map(|currency| currency_exponent(Some(&currency)));
            match (document.get("total").and_then(Value::as_f64), exponent) {
                (Some(amount), Some(exponent)) if amount.is_finite() && amount > 0.0
                    && amount * 10f64.powi(exponent) <= MAX_MINOR as f64 => to_minor(amount, exponent) > 0,
                _ => false,
            }
        }
    };
    if !has_line || (!rates_only && !positive_total) {
        return Err(AppError::UnprocessableEntity(if rates_only {
            "Add at least one line item with a description before issuing.".into()
        } else {
            "Add at least one line item with a description and a positive total before issuing.".into()
        }));
    }
    Ok(())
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

const DOCUMENT_LIST_SUMMARY_COLUMNS: &str = "id, org_id, client_id, project_id, contract_id, kind, debit_note_source_id, reference, \
    recipient, client_email, status, issue_date, due_date, tax_percent, project, pdf_layout, \
    retention_percent, retention_amount, retention_amount_minor, retention_release_date, \
    retention_status, discount_value, discount_is_percent, shipping_charges, adjustment, \
    round_off, currency, total, total_minor, balance_due, balance_due_minor, subtotal_minor, \

    discount_amount_minor, tax_amount_minor, \
    CASE WHEN json_valid(meta_json) THEN json_remove(meta_json, '$.rook_editor_alternate_content') ELSE meta_json END AS meta_json, \
    archived_at, revision_number, \
    is_latest_revision, issued_at, content_revision, quote_family_id, supersedes_document_id, commercial_stage, next_follow_up_at, quote_expires_at, created_at, updated_at";

// Used only with the unqualified documents table. Absent or JSON-null mode is
// the ordinary priced default; malformed or unknown modes must not be guessed.
pub(crate) const QUOTE_PRICING_VALID_SQL: &str = "CASE WHEN kind != 'quote' THEN 1 \
    WHEN json_valid(meta_json) THEN CASE WHEN json_type(meta_json) = 'object' AND ( \
      json_type(meta_json, '$.quote_pricing_mode') IS NULL \
      OR json_type(meta_json, '$.quote_pricing_mode') = 'null' \
      OR (json_type(meta_json, '$.quote_pricing_mode') = 'text' \
        AND json_extract(meta_json, '$.quote_pricing_mode') IN ('priced', 'rates_only')) \
    ) THEN 1 ELSE 0 END ELSE 0 END";

/// Report totals must not treat malformed pricing metadata as a fixed-price quote.
async fn ensure_quote_report_data(db: &Connection, org_id: i64, require_minor: bool) -> Result<(), AppError> {
    let sql = format!("SELECT id FROM documents WHERE org_id = ? AND kind = 'quote' \
         AND is_latest_revision = 1 AND archived_at IS NULL AND ( \
           ({QUOTE_PRICING_VALID_SQL}) = 0 \
           OR (total_minor IS NOT NULL AND typeof(total_minor) != 'integer') \
           OR (? = 1 AND total_minor IS NULL AND CASE WHEN json_valid(meta_json) \
             THEN COALESCE(json_extract(meta_json, '$.quote_pricing_mode'), '') != 'rates_only' ELSE 1 END) \
         ) LIMIT 1");
    let mut rows = db.query(
        &sql,
        [LibsqlValue::Integer(org_id), LibsqlValue::Integer(i64::from(require_minor))],
    ).await?;
    let invalid = rows.next().await?;
    let invalid_id = invalid.as_ref().and_then(|row| row.get::<i64>(0).ok()).filter(|id| *id > 0);
    while rows.next().await?.is_some() {}
    drop(rows);
    if invalid.is_some() {
        let message = match invalid_id {
            Some(id) => format!("Quotation #{id} has unavailable pricing data. Review it before opening this report."),
            None => "Review saved quotation pricing and totals before opening this report.".to_string(),
        };
        return Err(AppError::UnprocessableEntity(message));
    }
    Ok(())
}

/// Active document report grouped by transaction currency, without downloading document bodies.
pub async fn financial_summary(db: &Connection, org_id: i64, kind: &str) -> Result<Value, AppError> {
    // Validate and aggregate against one read snapshot so concurrent edits cannot
    // change pricing mode between the validation and the totals query.
    let transaction = db.transaction().await?;
    let db: &Connection = &transaction;
    if kind == "quote" { ensure_quote_report_data(db, org_id, false).await?; }
    let meta = "CASE WHEN json_valid(d.meta_json) THEN d.meta_json ELSE '{}' END";
    let raw_currency = format!("UPPER(COALESCE(NULLIF(TRIM(d.currency), ''), NULLIF(TRIM(json_extract({meta}, '$.currency')), ''), ''))");
    let currency = format!("CASE {raw_currency} WHEN '₹' THEN 'INR' WHEN 'RS' THEN 'INR' WHEN 'RS.' THEN 'INR' WHEN '$' THEN 'USD' WHEN '€' THEN 'EUR' WHEN '£' THEN 'GBP' WHEN '¥' THEN 'JPY' WHEN 'د.إ' THEN 'AED' WHEN 'ر.س' THEN 'SAR' ELSE {raw_currency} END");
    let factor = format!("CASE WHEN {currency} IN ('BIF','CLP','DJF','GNF','ISK','JPY','KMF','KRW','PYG','RWF','UGX','UYI','VND','VUV','XAF','XOF','XPF') THEN 1 WHEN {currency} IN ('BHD','IQD','JOD','KWD','LYD','OMR','TND') THEN 1000 WHEN {currency} IN ('CLF','UYW') THEN 10000 ELSE 100 END");
    // A legacy major-unit amount is usable only when it is actually numeric
    // and representable in the saved document currency. Never invent zero for
    // a missing amount or use the organization's current currency for history.
    let invalid_sql = format!(r#"SELECT d.id FROM documents d
        WHERE d.org_id = ?1 AND d.kind = ?2 AND d.archived_at IS NULL
          AND (d.kind != 'credit_note' OR d.status != 'void')
          AND (d.kind != 'quote' OR (d.is_latest_revision = 1 AND COALESCE(json_extract({meta}, '$.quote_pricing_mode'), '') != 'rates_only'))
          AND (
            (LENGTH({currency}) != 3 OR {currency} NOT GLOB '[A-Z][A-Z][A-Z]')
            OR (d.total_minor IS NOT NULL AND (typeof(d.total_minor) != 'integer' OR d.total_minor < -{MAX_MINOR} OR d.total_minor > {MAX_MINOR}))
            OR (d.total_minor IS NULL AND (typeof(d.total) NOT IN ('integer', 'real') OR ABS(CAST(d.total AS REAL)) * ({factor}) > {MAX_MINOR}))
            OR (d.kind = 'invoice' AND (
              (d.balance_due_minor IS NOT NULL AND (typeof(d.balance_due_minor) != 'integer' OR d.balance_due_minor < -{MAX_MINOR} OR d.balance_due_minor > {MAX_MINOR}))
              OR (d.balance_due_minor IS NULL AND (typeof(d.balance_due) NOT IN ('integer', 'real') OR ABS(CAST(d.balance_due AS REAL)) * ({factor}) > {MAX_MINOR}))
            ))
          ) LIMIT 1"#);
    let mut invalid_rows = db.query(&invalid_sql, [LibsqlValue::Integer(org_id), LibsqlValue::Text(kind.to_string())]).await?;
    let invalid = invalid_rows.next().await?;
    let invalid_id = invalid.as_ref().and_then(|row| row.get::<i64>(0).ok()).filter(|id| *id > 0);
    while invalid_rows.next().await?.is_some() {}
    drop(invalid_rows);
    if invalid.is_some() {
        return Err(AppError::UnprocessableEntity(match invalid_id {
            Some(id) => format!("Document #{id} has unavailable financial data. Review it before opening this report."),
            None => "Review saved document amounts before opening this report.".into(),
        }));
    }
    let total = format!("COALESCE(d.total_minor, CAST(ROUND(COALESCE(d.total, 0) * ({factor})) AS INTEGER))");
    let balance = format!("COALESCE(d.balance_due_minor, CAST(ROUND(COALESCE(d.balance_due, 0) * ({factor})) AS INTEGER))");
    let payable = format!("d.kind = 'invoice' AND d.status NOT IN ('paid', 'draft', 'open', 'pending_approval', 'void') AND ({balance}) > 0");
    let sql = format!(r#"
        SELECT {currency} AS currency,
            COALESCE(SUM({total}), 0) AS total,
            COALESCE(SUM(CASE WHEN d.status IN ('approved', 'paid') THEN {total} ELSE 0 END), 0) AS approved,
            COALESCE(SUM(CASE WHEN d.status NOT IN ('approved', 'paid') THEN {total} ELSE 0 END), 0) AS pending,
            COALESCE(SUM(CASE WHEN {payable} THEN {balance} ELSE 0 END), 0) AS outstanding,
            COALESCE(SUM(CASE WHEN {payable} AND date(substr(d.due_date, 1, 10)) < date(?1) THEN {balance} ELSE 0 END), 0) AS overdue,
            COALESCE(SUM(CASE WHEN {payable} AND date(substr(d.due_date, 1, 10)) = date(?1) THEN {balance} ELSE 0 END), 0) AS dueToday,
            COALESCE(SUM(CASE WHEN {payable} AND date(substr(d.due_date, 1, 10)) > date(?1) AND date(substr(d.due_date, 1, 10)) <= date(?1, '+30 days') THEN {balance} ELSE 0 END), 0) AS due30,
            COALESCE(SUM(CASE WHEN d.status = 'paid' AND julianday(substr(d.updated_at, 1, 19)) >= julianday(substr(d.issue_date, 1, 19)) THEN CAST(julianday(substr(d.updated_at, 1, 19)) - julianday(substr(d.issue_date, 1, 19)) AS INTEGER) ELSE 0 END), 0) AS paidDays,
            COALESCE(SUM(CASE WHEN d.status = 'paid' AND julianday(substr(d.updated_at, 1, 19)) >= julianday(substr(d.issue_date, 1, 19)) THEN 1 ELSE 0 END), 0) AS paidCount,
            MAX(CASE WHEN NULLIF(TRIM(d.currency), '') IS NOT NULL AND NULLIF(TRIM(json_extract({meta}, '$.currency')), '') IS NOT NULL AND UPPER(TRIM(d.currency)) != UPPER(TRIM(json_extract({meta}, '$.currency'))) THEN 1 ELSE 0 END) AS currencyConflict
        FROM documents d
        WHERE d.org_id = ?2 AND d.kind = ?3 AND d.archived_at IS NULL
          AND (d.kind != 'credit_note' OR d.status != 'void')
          AND (d.kind != 'quote' OR (d.is_latest_revision = 1 AND COALESCE(json_extract({meta}, '$.quote_pricing_mode'), '') != 'rates_only'))
        GROUP BY {currency} ORDER BY currency
    "#);
    let today = crate::db::customer_accounts::org_today(db, org_id).await?;
    let mut rows = db.query(&sql, [LibsqlValue::Text(today), LibsqlValue::Integer(org_id), LibsqlValue::Text(kind.to_string())]).await?;
    let mut groups = Vec::new();
    let mut has_currency_conflict = false;
    while let Some(row) = rows.next().await? {
        let mut group = row_to_json(&row)?;
        let raw = group.get("currency").and_then(Value::as_str).unwrap_or("");
        if normalize_currency(Some(raw)).is_none() {
            return Err(AppError::UnprocessableEntity("Review the saved document currency before opening this report.".to_string()));
        }
        has_currency_conflict |= group.get("currencyConflict").and_then(Value::as_i64) == Some(1);
        if let Some(object) = group.as_object_mut() { object.remove("currencyConflict"); }
        groups.push(group);
    }
    drop(rows);
    let result = json!({ "groups": groups, "has_currency_conflict": has_currency_conflict });
    transaction.commit().await?;
    Ok(result)
}

/// Bounded, customer-scoped payable invoices for the payment allocation picker.
pub async fn list_allocation_invoices(db: &Connection, org_id: i64, client_id: i64, search: &str, offset: i64) -> Result<Value, AppError> {
    let sql = format!("SELECT {DOCUMENT_LIST_SUMMARY_COLUMNS} FROM documents WHERE org_id = ? AND kind = 'invoice' AND client_id = ? AND archived_at IS NULL AND status IN ('approved', 'overdue', 'partially_paid', 'paid_retention') AND COALESCE(balance_due_minor, balance_due, 0) > 0 AND instr(lower(COALESCE(reference, '')), ?) > 0 ORDER BY COALESCE(NULLIF(due_date, ''), issue_date, created_at) ASC, id ASC LIMIT 51 OFFSET ?");
    let mut rows = db.query(&sql, [LibsqlValue::Integer(org_id), LibsqlValue::Integer(client_id), LibsqlValue::Text(search.trim().to_lowercase()), LibsqlValue::Integer(offset.max(0))]).await?;
    let mut invoices = Vec::new();
    while let Some(row) = rows.next().await? { invoices.push(row_to_json(&row)?); }
    let has_more = invoices.len() > 50;
    if has_more { invoices.pop(); }
    Ok(json!({ "data": invoices, "has_more": has_more }))
}

#[derive(Debug, Default)]
pub struct DocumentPageFilters {
    pub status: Option<String>,
    pub client_name: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub search: Option<String>,
    pub archived: bool,
    pub sort: Option<String>,
    pub descending: bool,
    pub today: Option<String>,
    pub limit: i64,
    pub offset: i64,
}

/// A page, scoped tab counts and customer options from the complete tenant dataset.
pub async fn list_document_page(
    db: &Connection,
    org_id: i64,
    kind: &str,
    filters: &DocumentPageFilters,
) -> Result<Value, AppError> {
    let client_expr = "CASE WHEN json_valid(meta_json) THEN CASE WHEN json_type(meta_json, '$.client_display_name') = 'text' THEN COALESCE(NULLIF(trim(json_extract(meta_json, '$.client_display_name')), ''), COALESCE(recipient, '')) ELSE COALESCE(recipient, '') END ELSE COALESCE(recipient, '') END";
    let mut scoped = String::from(" WHERE org_id = ? AND kind = ?");
    let mut args = vec![LibsqlValue::Integer(org_id), LibsqlValue::Text(kind.to_string())];
    scoped.push_str(if filters.archived { " AND archived_at IS NOT NULL" } else { " AND archived_at IS NULL" });
    if let Some(client) = filters.client_name.as_deref().filter(|value| !value.is_empty()) {
        scoped.push_str(&format!(" AND ({client_expr}) = ?"));
        args.push(LibsqlValue::Text(client.to_string()));
    }
    if let Some(from) = filters.date_from.as_deref().filter(|value| !value.is_empty()) {
        scoped.push_str(" AND substr(COALESCE(issue_date, ''), 1, 10) >= ?");
        args.push(LibsqlValue::Text(from.to_string()));
    }
    if let Some(to) = filters.date_to.as_deref().filter(|value| !value.is_empty()) {
        scoped.push_str(" AND substr(COALESCE(issue_date, ''), 1, 10) <= ?");
        args.push(LibsqlValue::Text(to.to_string()));
    }
    if let Some(search) = filters.search.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        let search = search.to_lowercase();
        scoped.push_str(&format!(" AND (instr(lower(COALESCE(reference, '')), ?) > 0 OR instr(lower({client_expr}), ?) > 0 OR instr(lower(COALESCE(recipient, '')), ?) > 0 OR instr(lower(COALESCE(project, '')), ?) > 0 OR instr(lower(COALESCE(status, '')), ?) > 0 OR instr(COALESCE(issue_date, ''), ?) > 0 OR instr(COALESCE(due_date, ''), ?) > 0 OR instr(CAST(COALESCE(total_minor, total, 0) AS TEXT), ?) > 0 OR instr(CAST(COALESCE(balance_due_minor, balance_due, 0) AS TEXT), ?) > 0)"));
        for _ in 0..9 { args.push(LibsqlValue::Text(search.clone())); }
    }
    // The organization calendar is authoritative even if a browser is in a different zone.
    let organization_today = crate::db::customer_accounts::org_today(db, org_id).await?;
    let today = organization_today.as_str();
    let stats_sql = format!("SELECT status, COUNT(*) AS n, SUM(CASE WHEN COALESCE(balance_due_minor, balance_due, 0) > 0 AND status NOT IN ('draft', 'open', 'pending_approval', 'void', 'paid') THEN 1 ELSE 0 END) AS unpaid, SUM(CASE WHEN status = 'paid' OR (status NOT IN ('draft', 'open', 'pending_approval', 'void') AND COALESCE(balance_due_minor, balance_due, 0) = 0) THEN 1 ELSE 0 END) AS paid_count, SUM(CASE WHEN status NOT IN ('draft', 'open', 'pending_approval', 'paid', 'void') AND COALESCE(balance_due_minor, balance_due, 0) > 0 AND due_date IS NOT NULL AND due_date != '' AND substr(due_date, 1, 10) < ? THEN 1 ELSE 0 END) AS overdue FROM documents {scoped} GROUP BY status");
    let mut stat_args = vec![LibsqlValue::Text(today.to_string())];
    stat_args.extend(args.clone());
    let mut stats = db.query(&stats_sql, stat_args).await?;
    let mut counts = serde_json::Map::new();
    let mut all = 0_i64;
    let mut unpaid = 0_i64;
    let mut paid = 0_i64;
    let mut overdue = 0_i64;
    while let Some(row) = stats.next().await? {
        let status = row.get::<String>(0).unwrap_or_default();
        let count = row.get::<i64>(1).unwrap_or(0);
        all += count;
        unpaid += row.get::<i64>(2).unwrap_or(0);
        paid += row.get::<i64>(3).unwrap_or(0);
        overdue += row.get::<i64>(4).unwrap_or(0);
        counts.insert(status, json!(count));
    }
    drop(stats);
    counts.insert("all".to_string(), json!(all));
    if kind == "invoice" {
        counts.insert("unpaid".to_string(), json!(unpaid));
        counts.insert("paid".to_string(), json!(paid));
        counts.insert("overdue".to_string(), json!(overdue));
    } else if kind == "quote" {
        let get_count = |key: &str| counts.get(key).and_then(Value::as_i64).unwrap_or(0);
        let pending = get_count("open") + get_count("pending_approval");
        let approved = get_count("approved") + get_count("paid");
        counts.insert("pending".to_string(), json!(pending));
        counts.insert("approved".to_string(), json!(approved));
    }
    let mut filtered = scoped.clone();
    let mut filtered_args = args;
    match (kind, filters.status.as_deref().unwrap_or("all")) {
        (_, "all") => (),
        ("quote", "pending") => filtered.push_str(" AND status IN ('open', 'pending_approval')"),
        ("quote", "approved") => filtered.push_str(" AND status IN ('approved', 'paid')"),
        ("invoice", "unpaid") => filtered.push_str(" AND COALESCE(balance_due_minor, balance_due, 0) > 0 AND status NOT IN ('draft', 'open', 'pending_approval', 'void', 'paid')"),
        ("invoice", "paid") => filtered.push_str(" AND (status = 'paid' OR (status NOT IN ('draft', 'open', 'pending_approval', 'void') AND COALESCE(balance_due_minor, balance_due, 0) = 0))"),
        ("invoice", "overdue") => {
            filtered.push_str(" AND status NOT IN ('draft', 'open', 'pending_approval', 'paid', 'void') AND COALESCE(balance_due_minor, balance_due, 0) > 0 AND due_date IS NOT NULL AND due_date != '' AND substr(due_date, 1, 10) < ?");
            filtered_args.push(LibsqlValue::Text(today.to_string()));
        }
        (_, status) => {
            filtered.push_str(" AND status = ?");
            filtered_args.push(LibsqlValue::Text(status.to_string()));
        }
    }
    let mut total_rows = db.query(&format!("SELECT COUNT(*) FROM documents {filtered}"), filtered_args.clone()).await?;
    let total = match total_rows.next().await? { Some(row) => row.get::<i64>(0)?, None => 0 };
    drop(total_rows);
    let quote_total_sort = format!("CASE WHEN ({QUOTE_PRICING_VALID_SQL}) = 1 AND COALESCE(json_extract(CASE WHEN json_valid(meta_json) THEN meta_json ELSE '{{}}' END, '$.quote_pricing_mode'), '') != 'rates_only' THEN total_minor END");
    let sort = match filters.sort.as_deref() {
        Some("reference") => "reference",
        Some("recipient") => client_expr,
        Some("project") => "project",
        Some("issue_date") => "issue_date",
        Some("due_date") => "due_date",
        Some("status") => "status",
        Some("total") if kind == "quote" => quote_total_sort.as_str(),
        Some("total") => "COALESCE(total_minor, total, 0)",
        Some("balance_due") => "COALESCE(balance_due_minor, balance_due, 0)",
        _ => "created_at",
    };
    let direction = if filters.sort.is_none() || filters.descending { "DESC" } else { "ASC" };
    let limit = filters.limit.clamp(1, 100);
    let offset = filters.offset.max(0);
    let sql = format!("SELECT {DOCUMENT_LIST_SUMMARY_COLUMNS}, ({QUOTE_PRICING_VALID_SQL}) AS quote_pricing_valid FROM documents {filtered} ORDER BY {sort} {direction}, id DESC LIMIT ? OFFSET ?");
    filtered_args.push(LibsqlValue::Integer(limit));
    filtered_args.push(LibsqlValue::Integer(offset));
    let mut result_rows = db.query(&sql, filtered_args).await?;
    let mut data = Vec::new();
    while let Some(row) = result_rows.next().await? { data.push(row_to_json(&row)?); }
    drop(result_rows);
    let clients_sql = format!("SELECT DISTINCT {client_expr} AS client FROM documents WHERE org_id = ? AND kind = ? ORDER BY client COLLATE NOCASE");
    let mut client_rows = db.query(&clients_sql, [LibsqlValue::Integer(org_id), LibsqlValue::Text(kind.to_string())]).await?;
    let mut clients = Vec::new();
    while let Some(row) = client_rows.next().await? {
        let name = row.get::<String>(0).unwrap_or_default();
        if !name.is_empty() { clients.push(name); }
    }
    drop(client_rows);
    let mut retention_rows = db.query("SELECT 1 FROM documents WHERE org_id = ? AND kind = ? AND (COALESCE(retention_amount, 0) > 0 OR COALESCE(retention_amount_minor, 0) > 0 OR status = 'paid_retention') LIMIT 1", [LibsqlValue::Integer(org_id), LibsqlValue::Text(kind.to_string())]).await?;
    let has_retention_history = retention_rows.next().await?.is_some();
    drop(retention_rows);
    Ok(json!({"data": data, "total": total, "limit": limit, "offset": offset, "counts": counts, "clients": clients, "has_retention_history": has_retention_history}))
}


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
    list_by_org_and_kind_filtered(
        db,
        org_id,
        kind,
        client_id,
        None,
        None,
        DocumentAdvancedFilters::default(),
        limit,
        offset,
        summary,
    )
    .await
}

#[derive(Debug, Default, Clone, Copy)]
pub struct DocumentAdvancedFilters<'a> {
    pub currency: Option<&'a str>,
    pub total_min_minor: Option<i64>,
    pub total_max_minor: Option<i64>,
    pub balance_min_minor: Option<i64>,
    pub balance_max_minor: Option<i64>,
    pub due_from: Option<&'a str>,
    pub due_to: Option<&'a str>,
    pub overdue_min_days: Option<i64>,
    pub retention_status: Option<&'a str>,
    pub archived: Option<bool>,
    pub status: Option<&'a str>,
    pub client_name: Option<&'a str>,
    pub issue_from: Option<&'a str>,
    pub issue_to: Option<&'a str>,
    pub sort: Option<&'a str>,
    pub desc: Option<bool>,
}

fn parse_doc_date(raw: &str, name: &str) -> Result<String, AppError> {
    use chrono::Datelike;
    let trimmed = raw.trim();
    let bytes = trimmed.as_bytes();
    let format_ok = bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit());
    let parsed = if format_ok {
        chrono::NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").ok()
    } else {
        None
    };
    let Some(date) = parsed else {
        return Err(AppError::UnprocessableEntity(format!(
            "{name} must be a valid YYYY-MM-DD date."
        )));
    };
    if !(1..=9999).contains(&date.year()) {
        return Err(AppError::UnprocessableEntity(format!(
            "{name} must be between 0001-01-01 and 9999-12-31."
        )));
    }
    Ok(trimmed.to_string())
}

#[allow(clippy::too_many_arguments)]
async fn list_by_org_and_kind_filtered_impl(
    db: &Connection,
    org_id: i64,
    kind: &str,
    client_id: Option<i64>,
    q: Option<&str>,
    po_number: Option<&str>,
    filters: DocumentAdvancedFilters<'_>,
    limit: Option<i64>,
    offset: Option<i64>,
    summary: bool,
    include_total: bool,
) -> Result<(Vec<Value>, i64, serde_json::Map<String, Value>), AppError> {
    let currency = filters
        .currency
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_uppercase());
    let has_total_range = filters.total_min_minor.is_some() || filters.total_max_minor.is_some();
    let has_balance_range =
        filters.balance_min_minor.is_some() || filters.balance_max_minor.is_some();
    if (has_total_range || has_balance_range) && currency.is_none() {
        return Err(AppError::UnprocessableEntity(
            "currency is required when filtering by amount or balance range.".to_string(),
        ));
    }
    if let (Some(lo), Some(hi)) = (filters.total_min_minor, filters.total_max_minor)
        && lo > hi
    {
        return Err(AppError::UnprocessableEntity(
            "total_min_minor cannot exceed total_max_minor.".to_string(),
        ));
    }
    if has_balance_range && kind != "invoice" {
        return Err(AppError::UnprocessableEntity(
            "Balance filters apply to invoices only.".to_string(),
        ));
    }
    if let (Some(lo), Some(hi)) = (filters.balance_min_minor, filters.balance_max_minor)
        && lo > hi
    {
        return Err(AppError::UnprocessableEntity(
            "balance_min_minor cannot exceed balance_max_minor.".to_string(),
        ));
    }
    let due_from = filters
        .due_from
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| parse_doc_date(s, "due_from"))
        .transpose()?;
    let due_to = filters
        .due_to
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| parse_doc_date(s, "due_to"))
        .transpose()?;
    if (due_from.is_some() || due_to.is_some()) && kind != "invoice" {
        return Err(AppError::UnprocessableEntity(
            "Due-date filters apply to invoices only.".to_string(),
        ));
    }
    if let (Some(f), Some(t)) = (&due_from, &due_to)
        && f > t
    {
        return Err(AppError::UnprocessableEntity(
            "due_from cannot be after due_to.".to_string(),
        ));
    }
    let retention_status = filters
        .retention_status
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if retention_status.is_some() && kind != "invoice" {
        return Err(AppError::UnprocessableEntity(
            "Retention filters apply to invoices only.".to_string(),
        ));
    }
    if let Some(days) = filters.overdue_min_days {
        if kind != "invoice" {
            return Err(AppError::UnprocessableEntity(
                "Overdue-age filters apply to invoices only.".to_string(),
            ));
        }
        if !(1..=3650).contains(&days) {
            return Err(AppError::UnprocessableEntity(
                "overdue_min_days must be between 1 and 3650.".to_string(),
            ));
        }
    }
    let issue_from = filters
        .issue_from
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| parse_doc_date(s, "issue_from"))
        .transpose()?;
    let issue_to = filters
        .issue_to
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| parse_doc_date(s, "issue_to"))
        .transpose()?;
    if let (Some(f), Some(t)) = (&issue_from, &issue_to)
        && f > t
    {
        return Err(AppError::UnprocessableEntity(
            "issue_from cannot be after issue_to.".to_string(),
        ));
    }

    let quote_total_order = format!("CASE WHEN ({QUOTE_PRICING_VALID_SQL}) = 1 AND COALESCE(json_extract(CASE WHEN json_valid(meta_json) THEN meta_json ELSE '{{}}' END, '$.quote_pricing_mode'), '') != 'rates_only' THEN total_minor END");
    let order_col = match filters.sort.map(str::trim) {
        None | Some("") | Some("created_at") => "created_at",
        Some("reference") => "reference COLLATE NOCASE",
        Some("issue_date") => "issue_date",
        Some("due_date") => "due_date",
        Some("total") if kind == "quote" => quote_total_order.as_str(),
        Some("total") => "total_minor",
        Some("balance_due") => "balance_due_minor",
        Some("status") => "status COLLATE NOCASE",
        Some(_) => {
            return Err(AppError::UnprocessableEntity(
                "sort must be one of: created_at, reference, issue_date, due_date, total, balance_due, status".to_string(),
            ));
        }
    };
    let dir = match filters.desc {
        Some(false) => "ASC",
        _ => "DESC",
    };

    let cols = if summary {
        DOCUMENT_LIST_SUMMARY_COLUMNS
    } else {
        "*"
    };
    let mut where_sql = String::from("org_id = ? AND kind = ?");
    let mut args = vec![
        LibsqlValue::Integer(org_id),
        LibsqlValue::Text(kind.to_string()),
    ];

    if let Some(archived) = filters.archived {
        where_sql.push_str(if archived {
            " AND archived_at IS NOT NULL"
        } else {
            " AND archived_at IS NULL"
        });
    }
    if let Some(f) = issue_from {
        where_sql.push_str(" AND SUBSTR(COALESCE(issue_date, ''), 1, 10) >= ?");
        args.push(LibsqlValue::Text(f));
    }
    if let Some(t) = issue_to {
        where_sql.push_str(" AND issue_date IS NOT NULL AND SUBSTR(issue_date, 1, 10) <= ?");
        args.push(LibsqlValue::Text(t));
    }

    if let Some(cid) = client_id {
        where_sql.push_str(
            " AND (client_id = ? OR project_id IN (SELECT id FROM projects WHERE client_id = ? AND org_id = ?))",
        );
        args.push(LibsqlValue::Integer(cid));
        args.push(LibsqlValue::Integer(cid));
        args.push(LibsqlValue::Integer(org_id));
    }

    let safe_meta = "CASE WHEN json_valid(meta_json) THEN meta_json ELSE '{}' END";
    if let Some(cname) = filters.client_name.map(str::trim).filter(|s| !s.is_empty()) {
        where_sql.push_str(&format!(
            " AND (TRIM(COALESCE(recipient, '')) = ? \
             OR (CASE WHEN json_type({safe_meta}) = 'object' \
                  AND json_type({safe_meta}, '$.client_display_name') = 'text' \
                  THEN TRIM(json_extract({safe_meta}, '$.client_display_name')) \
                  ELSE NULL END) = ?)"
        ));
        args.push(LibsqlValue::Text(cname.to_string()));
        args.push(LibsqlValue::Text(cname.to_string()));
    }
    if let Some(po) = po_number.map(str::trim).filter(|s| !s.is_empty()) {
        where_sql.push_str(&format!(
            " AND (CASE WHEN json_type({safe_meta}) = 'object' AND json_type({safe_meta}, '$.po_number') = 'text' \
              THEN json_extract({safe_meta}, '$.po_number') ELSE NULL END) = ?"
        ));
        args.push(LibsqlValue::Text(po.to_string()));
    }
    if let Some(cur) = currency {
        where_sql.push_str(" AND UPPER(currency) = ?");
        args.push(LibsqlValue::Text(cur));
    }
    if kind == "quote" && has_total_range {
        // A rates-only quotation has no fixed total, even though its reference
        // quantities may yield a stored calculation for internal editing.
        where_sql.push_str(&format!(" AND ({QUOTE_PRICING_VALID_SQL}) = 1 AND COALESCE(json_extract({safe_meta}, '$.quote_pricing_mode'), '') != 'rates_only'"));
    }
    if let Some(lo) = filters.total_min_minor {
        where_sql.push_str(" AND total_minor >= ?");
        args.push(LibsqlValue::Integer(lo));
    }
    if let Some(hi) = filters.total_max_minor {
        where_sql.push_str(" AND total_minor <= ?");
        args.push(LibsqlValue::Integer(hi));
    }
    if let Some(lo) = filters.balance_min_minor {
        where_sql.push_str(" AND balance_due_minor >= ?");
        args.push(LibsqlValue::Integer(lo));
    }
    if let Some(hi) = filters.balance_max_minor {
        where_sql.push_str(" AND balance_due_minor <= ?");
        args.push(LibsqlValue::Integer(hi));
    }
    if let Some(f) = due_from {
        where_sql.push_str(" AND SUBSTR(COALESCE(due_date, ''), 1, 10) >= ?");
        args.push(LibsqlValue::Text(f));
    }
    if let Some(t) = due_to {
        where_sql.push_str(" AND due_date IS NOT NULL AND SUBSTR(due_date, 1, 10) <= ?");
        args.push(LibsqlValue::Text(t));
    }
    if let Some(rs) = retention_status {
        where_sql.push_str(" AND retention_percent > 0 AND retention_status = ?");
        args.push(LibsqlValue::Text(rs.to_string()));
    }
    if let Some(days) = filters.overdue_min_days {
        // Matches established invoice overdue eligibility; org_today currently returns UTC calendar day.
        let today = crate::db::customer_accounts::org_today(db, org_id).await?;
        let cutoff = crate::db::customer_accounts::add_days(&today, -days);
        where_sql.push_str(
            " AND archived_at IS NULL \
              AND status IN ('approved', 'overdue', 'partially_paid') \
              AND balance_due_minor > 0 \
              AND due_date IS NOT NULL \
              AND length(SUBSTR(due_date, 1, 10)) = 10 \
              AND SUBSTR(due_date, 1, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' \
              AND SUBSTR(due_date, 1, 10) <= ?",
        );
        args.push(LibsqlValue::Text(cutoff));
    }

    if let Some(search) = q.map(str::trim).filter(|s| !s.is_empty()) {
        let escaped = search
            .to_lowercase()
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let like = format!("%{escaped}%");
        where_sql.push_str(&format!(
            " AND (LOWER(COALESCE(reference, '')) LIKE ? ESCAPE '\\' \
             OR LOWER(COALESCE(recipient, '')) LIKE ? ESCAPE '\\' \
             OR LOWER(COALESCE(project, '')) LIKE ? ESCAPE '\\' \
             OR LOWER(COALESCE(status, '')) LIKE ? ESCAPE '\\' \
             OR LOWER(COALESCE(CASE WHEN json_type({safe_meta}) = 'object' AND json_type({safe_meta}, '$.client_display_name') = 'text' THEN json_extract({safe_meta}, '$.client_display_name') ELSE NULL END, '')) LIKE ? ESCAPE '\\' \
             OR LOWER(COALESCE(CASE WHEN json_type({safe_meta}) = 'object' AND json_type({safe_meta}, '$.po_number') = 'text' THEN json_extract({safe_meta}, '$.po_number') ELSE NULL END, '')) LIKE ? ESCAPE '\\')"
        ));
        for _ in 0..6 {
            args.push(LibsqlValue::Text(like.clone()));
        }
    }

    let mut counts = serde_json::Map::new();
    if include_total {
        let today = crate::db::customer_accounts::org_today(db, org_id).await?;
        let sql = format!("SELECT status, COUNT(*), SUM(CASE WHEN COALESCE(balance_due_minor, balance_due, 0) > 0 AND status NOT IN ('draft', 'open', 'pending_approval', 'void', 'paid') THEN 1 ELSE 0 END), SUM(CASE WHEN status = 'paid' OR (status NOT IN ('draft', 'open', 'pending_approval', 'void') AND COALESCE(balance_due_minor, balance_due, 0) = 0) THEN 1 ELSE 0 END), SUM(CASE WHEN status NOT IN ('draft', 'open', 'pending_approval', 'paid', 'void') AND COALESCE(balance_due_minor, balance_due, 0) > 0 AND due_date IS NOT NULL AND due_date != '' AND SUBSTR(due_date, 1, 10) < ? THEN 1 ELSE 0 END) FROM documents WHERE {where_sql} GROUP BY status");
        let mut count_args = vec![LibsqlValue::Text(today)];
        count_args.extend(args.clone());
        let mut rows = db.query(&sql, count_args).await?;
        let (mut all, mut unpaid, mut paid, mut overdue) = (0_i64, 0_i64, 0_i64, 0_i64);
        while let Some(row) = rows.next().await? {
            let status = row.get::<String>(0).unwrap_or_default();
            let n = row.get::<i64>(1)?;
            all += n;
            unpaid += row.get::<i64>(2).unwrap_or(0);
            paid += row.get::<i64>(3).unwrap_or(0);
            overdue += row.get::<i64>(4).unwrap_or(0);
            counts.insert(status, json!(n));
        }
        counts.insert("all".to_string(), json!(all));
        if kind == "invoice" {
            counts.insert("unpaid".to_string(), json!(unpaid));
            counts.insert("paid".to_string(), json!(paid));
            counts.insert("overdue".to_string(), json!(overdue));
        } else if kind == "quote" {
            let count = |key: &str| counts.get(key).and_then(Value::as_i64).unwrap_or(0);
            let pending = count("open") + count("pending_approval");
            let approved = count("approved") + count("paid");
            counts.insert("pending".to_string(), json!(pending));
            counts.insert("approved".to_string(), json!(approved));
        }
    }

    if let Some(st) = filters
        .status
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        match (kind, st) {
            ("quote", "pending") => {
                where_sql.push_str(" AND status IN ('open', 'pending_approval')");
            }
            ("quote", "approved") => {
                where_sql.push_str(" AND status IN ('approved', 'paid')");
            }
            ("invoice", "unpaid") => {
                where_sql.push_str(" AND COALESCE(balance_due_minor, balance_due, 0) > 0 AND status NOT IN ('draft', 'open', 'pending_approval', 'void', 'paid')");
            }
            ("invoice", "paid") => {
                where_sql.push_str(" AND (status = 'paid' OR (status NOT IN ('draft', 'open', 'pending_approval', 'void') AND COALESCE(balance_due_minor, balance_due, 0) = 0))");
            }
            ("invoice", "overdue") => {
                let today = crate::db::customer_accounts::org_today(db, org_id).await?;
                where_sql.push_str(
                    " AND status NOT IN ('draft', 'open', 'pending_approval', 'paid', 'void') \
                      AND COALESCE(balance_due_minor, balance_due, 0) > 0 \
                      AND due_date IS NOT NULL AND due_date != '' \
                      AND SUBSTR(due_date, 1, 10) < ?",
                );
                args.push(LibsqlValue::Text(today));
            }
            _ => {
                where_sql.push_str(" AND status = ?");
                args.push(LibsqlValue::Text(st.to_string()));
            }
        }
    }


    let total = if include_total {
        let mut count_rows = db.query(&format!("SELECT COUNT(*) FROM documents WHERE {where_sql}"), args.clone()).await?;
        let total = match count_rows.next().await? {
            Some(row) => row.get::<i64>(0)?,
            None => 0,
        };
        while count_rows.next().await?.is_some() {}
        total
    } else {
        0
    };

    let mut sql = format!(
        "SELECT {cols}, ({QUOTE_PRICING_VALID_SQL}) AS quote_pricing_valid FROM documents WHERE {where_sql} ORDER BY {order_col} {dir}, id {dir}"
    );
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

    Ok((documents, total, counts))
}

#[allow(clippy::too_many_arguments)]
pub async fn list_by_org_and_kind_filtered(
    db: &Connection,
    org_id: i64,
    kind: &str,
    client_id: Option<i64>,
    q: Option<&str>,
    po_number: Option<&str>,
    filters: DocumentAdvancedFilters<'_>,
    limit: Option<i64>,
    offset: Option<i64>,
    summary: bool,
) -> Result<Vec<Value>, AppError> {
    let (data, _, _) = list_by_org_and_kind_filtered_impl(
        db, org_id, kind, client_id, q, po_number, filters, limit, offset, summary, false,
    ).await?;
    Ok(data)
}

#[allow(clippy::too_many_arguments)]
pub async fn list_by_org_and_kind_paged(
    db: &Connection,
    org_id: i64,
    kind: &str,
    client_id: Option<i64>,
    q: Option<&str>,
    po_number: Option<&str>,
    filters: DocumentAdvancedFilters<'_>,
    limit: i64,
    offset: i64,
    summary: bool,
) -> Result<Value, AppError> {
    let safe_limit = limit.clamp(1, 200);
    let safe_offset = offset.max(0);
    let (data, total, counts) = list_by_org_and_kind_filtered_impl(
        db, org_id, kind, client_id, q, po_number, filters,
        Some(safe_limit), Some(safe_offset), summary, true,
    ).await?;
    Ok(json!({
        "data": data,
        "total": total,
        "counts": counts,
        "limit": safe_limit,
        "offset": safe_offset,
    }))
}

pub async fn find_by_id(
    db: &Connection,
    org_id: i64,
    document_id: i64,
) -> Result<Option<Value>, AppError> {
    let mut rows = db
        .query(
            &format!("SELECT *, ({QUOTE_PRICING_VALID_SQL}) AS quote_pricing_valid FROM documents WHERE org_id = ? AND id = ?"),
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
        && let Some(client) = crate::db::clients::find_by_id(db, org_id, cid).await?
    {
        doc_obj.insert("client".to_string(), client);
    }

    let doc_kind = doc_obj
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("invoice")
        .to_string();
    if doc_kind == "invoice" {
        let retained = doc_obj.get("retention_amount_minor").and_then(Value::as_i64).unwrap_or(0);
        if retained > 0 {
            let total = doc_obj.get("total_minor").and_then(Value::as_i64).unwrap_or(0);
            let paid = get_paid_minor(db, org_id, document_id).await?;
            let credited = get_credited_minor(db, org_id, document_id).await?;
            let remaining = total.saturating_sub(paid).saturating_sub(credited).max(0).min(retained);
            doc_obj.insert("retention_remaining_minor".to_string(), json!(remaining));
            let mut claims = db.query("SELECT release_invoice_id FROM retention_release_claims WHERE org_id = ? AND source_invoice_id = ? AND state = 'active' LIMIT 1", [org_id, document_id]).await?;
            if let Some(row) = claims.next().await? {
                doc_obj.insert("retention_release_invoice_id".to_string(), json!(row.get::<i64>(0)?));
            }
        }
    } else if doc_kind == "credit_note"
        && let Some(orig_id) = doc_obj.get("credited_document_id").and_then(|v| v.as_i64())
        && let Some(orig) = find_by_id(db, org_id, orig_id).await?
    {
        doc_obj.insert("credited_invoice".to_string(), orig);
    }

    Ok(Some(Value::Object(doc_obj)))
}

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
    mut payload: DocumentPayload,
    document_id: Option<i64>,
    user_id: i64,
    may_manage: bool,
    enabled_modules: Option<&std::collections::HashSet<String>>,
) -> Result<Value, AppError> {
    if payload.meta_json.is_null() {
        payload.meta_json = json!({});
    } else if !payload.meta_json.is_object() {
        return Err(AppError::UnprocessableEntity("Document metadata must be an object.".into()));
    }
    let mut loaded_modules: Option<std::collections::HashSet<String>> = None;
    for (field, name) in [
        (&mut payload.issue_date, "issue_date"),
        (&mut payload.due_date, "due_date"),
        (&mut payload.retention_release_date, "retention_release_date"),
    ] {
        *field = match field.take() {
            Some(raw) if !raw.trim().is_empty() => Some(parse_doc_date(&raw, name)?),
            _ => None,
        };
    }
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
        if orig.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::Conflict("Restore the invoice before creating or changing a credit note.".to_string()));
        }
        if orig.get("retention_status").and_then(Value::as_str) == Some("released") && has_active_retention_claim(db, org_id, orig_id).await? {
            return Err(AppError::Conflict("Credit the retention release invoice rather than the original invoice after retention is released.".into()));
        }
        let original_client = orig.get("client_id").and_then(Value::as_i64);
        if original_client != payload.client_id {
            let metadata = payload.meta_json.as_object();
            if original_client.is_some() || payload.client_id.is_none() || metadata.and_then(|m| m.get("surplus_client_id")).and_then(Value::as_i64) != payload.client_id || metadata.and_then(|m| m.get("surplus_client_confirmed")).and_then(Value::as_bool) != Some(true) {
                return Err(AppError::UnprocessableEntity("The credit note must use the invoice customer or an explicitly confirmed customer for a one-time invoice.".to_string()));
            }
        }
        if orig_kind != "invoice"
            || PRE_ISSUE_STATUSES.contains(&orig_status)
            || orig_status == "void"
        {
            return Err(AppError::UnprocessableEntity(
                "Credit notes can only be issued against approved or paid invoices".to_string(),
            ));
        }
    }

    let previous = if let Some(id) = document_id {
        Some(find_by_id(db, org_id, id).await?.ok_or(AppError::ResourceNotFound)?)
    } else {
        None
    };
    if previous.as_ref().is_some_and(|row| row.get("kind").and_then(Value::as_str) == Some("quote") && row.get("quote_pricing_valid").and_then(Value::as_i64) != Some(1)) {
        return Err(AppError::UnprocessableEntity("Review the saved quotation pricing mode before editing.".into()));
    }
    if payload.kind == "credit_note" && previous.as_ref().is_some_and(|row| row.get("client_id").and_then(Value::as_i64) != payload.client_id) {
        return Err(AppError::Conflict("A credit note cannot change its associated customer.".into()));
    }
    if previous.as_ref().and_then(|row| row.get("archived_at")).is_some_and(|value| !value.is_null()) {
        return Err(AppError::Conflict("Restore this document before editing it.".into()));
    }
    let prev_meta_obj = previous.as_ref().and_then(|p| p.get("meta_json")).and_then(|v| match v {
        Value::Object(m) => Some(m.clone()),
        Value::String(s) => serde_json::from_str::<Value>(s).ok().and_then(|x| x.as_object().cloned()),
        _ => None,
    });
    let meta_obj = payload.meta_json.as_object();
    if let Some(source_id) = previous.as_ref().and_then(|row| row.get("debit_note_source_id")).and_then(Value::as_i64) {
        let source = find_by_id(db, org_id, source_id).await?.ok_or(AppError::ResourceNotFound)?;
        let old_reference = previous.as_ref().and_then(|row| row.get("reference")).and_then(Value::as_str).unwrap_or("");
        if payload.kind != "invoice" || payload.client_id != source.get("client_id").and_then(Value::as_i64)
            || normalize_currency(payload.currency.as_deref()) != normalize_currency(source.get("currency").and_then(Value::as_str))
            || payload.reference.as_deref().unwrap_or("").trim() != old_reference
            || meta_obj.and_then(|meta| meta.get("document_type")).and_then(Value::as_str) != Some("debit_note")
            || meta_obj.and_then(|meta| meta.get("document_title")).and_then(Value::as_str) != Some("DEBIT NOTE")
            || meta_obj.and_then(|meta| meta.get("source_invoice_id")).and_then(Value::as_i64) != Some(source_id)
            || meta_obj.and_then(|meta| meta.get("source_invoice_reference")).and_then(Value::as_str) != source.get("reference").and_then(Value::as_str)
        { return Err(AppError::Conflict("A debit note must retain its original invoice, customer, currency, number and document type.".into())); }
    }
    let mode = match meta_obj.and_then(|m| m.get("quote_pricing_mode")) {
        None | Some(Value::Null) => None,
        Some(Value::String(mode)) => Some(mode.as_str()),
        Some(_) => return Err(AppError::UnprocessableEntity("Unknown quote pricing mode".into())),
    };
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
    if meta_obj.and_then(|m| m.get("source_rates_quote_id")).is_some_and(|value| !value.is_null() && value.as_i64().is_none()) {
        return Err(AppError::UnprocessableEntity("Source rates quote must be a valid quote ID".to_string()));
    }
    let source_quote_value = meta_obj.and_then(|m| m.get("source_quote_id"));
    if source_quote_value.is_some_and(|value| !value.is_null() && value.as_i64().is_none()) {
        return Err(AppError::UnprocessableEntity("Source quote must be a valid quote ID".to_string()));
    }
    let source_quote_id = source_quote_value.and_then(Value::as_i64);
    if source_quote_id.is_some() && source_rates_id.is_some() && source_quote_id != source_rates_id {
        return Err(AppError::UnprocessableEntity("Source quote references do not match".to_string()));
    }
    let previous_source_id = prev_meta_obj.as_ref().and_then(|meta| {
        meta.get("source_quote_id").and_then(Value::as_i64)
            .or_else(|| meta.get("source_rates_quote_id").and_then(Value::as_i64))
    });
    let source_changed = source_quote_id.or(source_rates_id) != previous_source_id;
    if source_changed && (source_quote_id.is_some() || source_rates_id.is_some())
        && !has_module_cached(db, org_id, enabled_modules, &mut loaded_modules, "quotes").await?
    {
        return Err(AppError::ModuleNotEnabled("quotes".to_string()));
    }
    if let Some(sid) = source_quote_id {
        if payload.kind != "invoice" || sid <= 0 {
            return Err(AppError::UnprocessableEntity("Source quote must be a valid quote ID".to_string()));
        }
        let source = find_by_id(db, org_id, sid).await?.ok_or(AppError::ResourceNotFound)?;
        if source_changed && source.get("quote_pricing_valid").and_then(Value::as_i64) != Some(1) {
            return Err(AppError::UnprocessableEntity("Review the saved quotation pricing mode before conversion.".into()));
        }
        if source.get("kind").and_then(Value::as_str) != Some("quote")
            || (source_changed && source.get("status").and_then(Value::as_str) != Some("approved"))
        {
            return Err(AppError::UnprocessableEntity("Source quote must be approved before creating an invoice".to_string()));
        }
        if source_changed {
            if let Some(revision) = meta_obj.and_then(|meta| meta.get("source_quote_revision"))
                && revision.as_i64() != source.get("revision_number").and_then(Value::as_i64)
            {
                return Err(AppError::Conflict("The source quote revision changed. Reload it before converting.".to_string()));
            }
            if let Some(reference) = meta_obj.and_then(|meta| meta.get("source_quote_reference"))
                && reference.as_str() != source.get("reference").and_then(Value::as_str)
            {
                return Err(AppError::Conflict("The source quote reference changed. Reload it before converting.".to_string()));
            }
        }
        if source_changed && source.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::Conflict("Restore the source quote before creating an invoice.".to_string()));
        }
    }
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
        if source_changed && source.get("quote_pricing_valid").and_then(Value::as_i64) != Some(1) {
            return Err(AppError::UnprocessableEntity("Review the saved quotation pricing mode before conversion.".into()));
        }
        if source_changed && source
            .get("archived_at")
            .is_some_and(|value| !value.is_null())
        {
            return Err(AppError::Conflict(
                "Restore the source quote before creating an invoice.".into(),
            ));
        }
        let sstatus = source.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if skind != "quote" || (source_changed && sstatus != "approved") {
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
    if let (Some(pid), Some(cid)) = (payload.project_id, payload.client_id)
        && (Some(pid) != prev_project_id || Some(cid) != prev_client_id)
    {
        let project = crate::db::projects::find_by_id(db, org_id, pid)
            .await?
            .ok_or(AppError::ResourceNotFound)?;
        if project.get("client_id").and_then(Value::as_i64).is_some_and(|owner| owner != cid) {
            return Err(AppError::UnprocessableEntity(
                "The selected project belongs to another customer. Choose a matching project or remove the link.".into(),
            ));
        }
    }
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

    let is_retention_release = payload.kind == "invoice"
        && ([meta_obj, prev_meta_obj.as_ref()]
            .into_iter()
            .flatten()
            .any(|m| {
                m.get("is_retention_release")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false)
                    || m.get("retention_release_for_invoice_id")
                        .and_then(|v| v.as_i64())
                        .is_some()
            }));

    let retention_source_id = if is_retention_release {
        let source = meta_obj.and_then(|m| m.get("retention_release_for_invoice_id")).and_then(Value::as_i64)
            .filter(|id| *id > 0)
            .ok_or_else(|| AppError::UnprocessableEntity("A retention release must retain its source invoice.".into()))?;
        if prev_meta_obj.as_ref().and_then(|m| m.get("retention_release_for_invoice_id")).and_then(Value::as_i64).is_some_and(|previous| previous != source) {
            return Err(AppError::Conflict("A retention release cannot change its source invoice.".into()));
        }
        Some(source)
    } else { None };

    let prev_contract_id = previous
        .as_ref()
        .and_then(|p| p.get("contract_id"))
        .and_then(|v| v.as_i64());
    let effective_contract_id = payload.contract_id.or(prev_contract_id);
    if let Some(cid) = effective_contract_id
        && Some(cid) != prev_contract_id
        && !has_module_cached(db, org_id, enabled_modules, &mut loaded_modules, "projects").await?
    {
        return Err(AppError::ModuleNotEnabled("projects".to_string()));
    }

    let next_pa_id = meta_obj
        .and_then(|m| m.get("payment_application_id"))
        .and_then(|v| v.as_i64());
    let prev_pa_id = prev_meta_obj
        .as_ref()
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

    if let Some(prev) = &previous {
        let prev_kind = prev.get("kind").and_then(|v| v.as_str()).unwrap_or("");
        let prev_status = prev
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("draft");
        let prev_issued = prev
            .get("issued_at")
            .and_then(|v| v.as_str())
            .is_some_and(|s| !s.trim().is_empty());
        if prev_kind == "quote"
            && (prev_issued
                || matches!(
                    prev_status,
                    "approved" | "rejected" | "superseded" | "expired"
                ))
        {
            return Err(AppError::Conflict(
                "Issued or decided quotations cannot be modified directly. Create a new revision instead."
                    .to_string(),
            ));
        }
        if prev_kind == "credit_note" && !PRE_ISSUE_STATUSES.contains(&prev_status) {
            return Err(AppError::Conflict("Issued credit notes cannot be edited. Void the credit note to reverse it.".to_string()));
        }
        if prev_kind == "invoice"
            && !PRE_ISSUE_STATUSES.contains(&prev_status)
        {
            return Err(AppError::Conflict(
                "Issued invoices cannot be edited. Use a credit note or create a new invoice.".to_string(),
            ));
        }
        let target_status = normalize_status(&payload.status);
        if prev_kind == "quote" && !matches!(target_status.as_str(), "draft" | "pending_approval" | "changes_requested") && !(prev_status == "open" && target_status == "open") {
            return Err(AppError::Conflict(
                "Use the Issue quotation endpoint to issue a draft quotation.".to_string(),
            ));
        }
        if prev_kind == "credit_note" && PRE_ISSUE_STATUSES.contains(&prev_status) && !PRE_ISSUE_STATUSES.contains(&target_status.as_str()) {
            return Err(AppError::Conflict("Use the credit note issue action after saving its PDF.".to_string()));
        }
        if prev_kind == "invoice" && PRE_ISSUE_STATUSES.contains(&prev_status) && !PRE_ISSUE_STATUSES.contains(&target_status.as_str()) {
            return Err(AppError::Conflict("Use the invoice issue action after saving its PDF.".to_string()));
        }
    }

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
    if previous.is_none() && payload.kind == "quote" && !matches!(status.as_str(), "draft" | "pending_approval") {
        return Err(AppError::UnprocessableEntity(
            "Create a quotation as a draft or submit it for approval before issuing it".to_string(),
        ));
    }
    if previous.is_none() && payload.kind == "credit_note" && !PRE_ISSUE_STATUSES.contains(&status.as_str()) {
        return Err(AppError::UnprocessableEntity("Create the credit note as a draft and generate its PDF before issuing it.".to_string()));
    }
    if previous.is_none() && payload.kind == "invoice" && !PRE_ISSUE_STATUSES.contains(&status.as_str()) {
        return Err(AppError::UnprocessableEntity("Create the invoice as a draft before issuing it.".to_string()));
    }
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

    let mut validated_contract_info: Option<(Value, &'static str)> = None;
    if let Some(cid) = effective_contract_id {
        let contract_row = crate::db::verify_child(db, org_id, "contracts", cid).await?;
        let contract_proj_id = contract_row.get("project_id").and_then(|v| v.as_i64());
        if let Some(pid) = payload.project_id
            && contract_proj_id != Some(pid)
        {
            return Err(AppError::UnprocessableEntity(
                "Selected contract does not belong to this project.".to_string(),
            ));
        }
        if let (Some(project_id), Some(client_id)) = (contract_proj_id, payload.client_id)
            && (Some(cid) != prev_contract_id || Some(client_id) != prev_client_id || payload.project_id != prev_project_id)
        {
            let project = crate::db::projects::find_by_id(db, org_id, project_id)
                .await?
                .ok_or(AppError::ResourceNotFound)?;
            if project.get("client_id").and_then(Value::as_i64).is_some_and(|owner| owner != client_id) {
                return Err(AppError::UnprocessableEntity(
                    "The selected contract's project belongs to another customer. Choose a matching contract or customer.".into(),
                ));
            }
        }
        if payload.kind == "invoice" && status != "void" {
            let (contract, _project, billing_category) =
                crate::db::contracts::validate_contract_for_invoice(
                    db,
                    org_id,
                    cid,
                    is_retention_release,
                )
                .await?;
            validated_contract_info = Some((contract, billing_category));
        }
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
    if payload.kind == "credit_note" {
        let original = find_by_id(db, org_id, payload.credited_document_id.ok_or(AppError::ResourceNotFound)?).await?.ok_or(AppError::ResourceNotFound)?;
        let original_currency = original.get("currency").and_then(Value::as_str).and_then(|value| normalize_currency(Some(value)));
        if original_currency.as_deref() != Some(currency.as_str()) {
            return Err(AppError::UnprocessableEntity("A credit note must use the original invoice currency.".to_string()));
        }
    }

    // Typed financial fields are authoritative, including explicit zero. Metadata can
    // retain historical snapshots, but must never resurrect an amount the owner removed.
    let discount_value = payload.discount_value;
    let discount_is_percent = payload.discount_is_percent;
    let retention_percent = payload.retention_percent;
    let retention_status = if !payload.retention_status.is_empty() {
        payload.retention_status.clone()
    } else {
        "held".to_string()
    };
    let shipping_charges = payload.shipping_charges;
    let adjustment = payload.adjustment;
    let round_off = payload.round_off;

    // Validate all inputs before any integer conversion or arithmetic. A saturated
    // conversion would otherwise hide invalid data or overflow a later calculation.
    for (name, percent) in [("Tax", payload.tax_percent), ("Retention", retention_percent)] {
        if !percent.is_finite() || !(0.0..=100.0).contains(&percent) {
            return Err(AppError::UnprocessableEntity(format!("{name} must be between 0 and 100 percent.")));
        }
        if !supported_percent_precision(percent) {
            return Err(AppError::UnprocessableEntity(format!("{name} can have at most 3 decimal places.")));
        }
    }
    if !discount_value.is_finite() || discount_value < 0.0 || (discount_is_percent && discount_value > 100.0) {
        return Err(AppError::UnprocessableEntity("Discount must be non-negative and a percentage cannot exceed 100.".to_string()));
    }
    if discount_is_percent && !supported_percent_precision(discount_value) {
        return Err(AppError::UnprocessableEntity("Percentage discount can have at most 3 decimal places.".into()));
    }
    let scale = 10f64.powi(exponent);
    for (name, amount) in [
        ("Shipping", shipping_charges), ("Adjustment", adjustment), ("Round-off", round_off),
        ("Supplied total", payload.total),
    ] {
        if !amount.is_finite() || amount.abs() * scale > MAX_MINOR as f64 {
            return Err(AppError::UnprocessableEntity(format!("{name} exceeds the supported amount.")));
        }
    }
    if !discount_is_percent && discount_value * scale > MAX_MINOR as f64 {
        return Err(AppError::UnprocessableEntity("Discount exceeds the supported amount.".to_string()));
    }

    let (items_json_val, subtotal_minor, parsed_lines) = {
        let items_array: Option<Vec<Value>> = if let Some(arr) = payload.items_json.as_array() {
            Some(arr.clone())
        } else if payload.items_json.is_null() {
            Some(Vec::new())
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
                if !item.is_object() {
                    return Err(AppError::UnprocessableEntity("Each document line must be an object".to_string()));
                }
                if item.get("type").is_some_and(|value| !value.is_string() && !value.is_null()) {
                    return Err(AppError::UnprocessableEntity("Invalid document line type".to_string()));
                }
                let itype = item
                    .get("type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("standard");
                if !matches!(itype, "standard" | "flatFee" | "descriptionOnly") {
                    return Err(AppError::UnprocessableEntity("Invalid document line type".to_string()));
                }
                let desc = item
                    .get("description")
                    .or_else(|| item.get("desc"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let number = |value: Option<&Value>, default: f64| -> Result<f64, AppError> {
                    match value {
                        None => Ok(default),
                        Some(value) => value.as_f64().filter(|number| number.is_finite()).ok_or_else(|| {
                            AppError::UnprocessableEntity("Document line quantity and price must be finite numbers".to_string())
                        }),
                    }
                };
                let qty = number(item.get("quantity").or_else(|| item.get("qty")), 1.0)?;
                let price = number(item.get("unitPrice").or_else(|| item.get("unit_price")).or_else(|| item.get("rate")), 0.0)?;
                if !qty.is_finite() || !price.is_finite() {
                    return Err(AppError::UnprocessableEntity(
                        "Document line quantity and price must be finite numbers".to_string(),
                    ));
                }
                if itype != "descriptionOnly" && (price != 0.0 || (itype == "standard" && qty != 1.0)) && desc.trim().is_empty() {
                    return Err(AppError::UnprocessableEntity("Add a description for each priced or modified-quantity item.".into()));
                }
                let gross_minor = line_total_minor(itype, qty, price, exponent);
                if gross_minor.unsigned_abs() > MAX_MINOR as u64 {
                    return Err(AppError::UnprocessableEntity(
                        "Document line amount exceeds the maximum allowed limit".to_string(),
                    ));
                }
                let item_discount = match item.get("discountPercent").or_else(|| item.get("discount_percent")) {
                    None | Some(Value::Null) => None,
                    Some(value) => Some(value.as_f64().filter(|percent| percent.is_finite() && (0.0..=100.0).contains(percent)).ok_or_else(|| AppError::UnprocessableEntity("Item discount must be between 0 and 100 percent".to_string()))?),
                };
                if item_discount.is_some_and(|percent| (percent * 1000.0 - (percent * 1000.0).round()).abs() >= 1e-7) {
                    return Err(AppError::UnprocessableEntity("Item discounts can have at most 3 decimal places".to_string()));
                }
                let line_minor = gross_minor.checked_sub(percent_of(gross_minor, item_discount.unwrap_or(0.0)))
                    .ok_or_else(|| AppError::UnprocessableEntity("Document line amount exceeds the maximum allowed limit".to_string()))?;
                subtotal = subtotal.checked_add(line_minor).ok_or_else(|| {
                    AppError::UnprocessableEntity(
                        "Document subtotal exceeds the maximum allowed limit".to_string(),
                    )
                })?;

                let category_value = item.get("taxCategory").or_else(|| item.get("tax_category"));
                if category_value.is_some_and(|value| !value.is_string() && !value.is_null()) {
                    return Err(AppError::UnprocessableEntity("Invalid document line tax category".to_string()));
                }
                let raw_cat = category_value.and_then(Value::as_str);
                if raw_cat.is_some_and(|category| !matches!(category.trim().to_ascii_lowercase().as_str(), "standard" | "zero_rated" | "zero-rated" | "zero" | "exempt" | "reverse_charge" | "reverse-charge" | "rcm")) {
                    return Err(AppError::UnprocessableEntity("Invalid document line tax category".to_string()));
                }
                let tax_cat = normalize_tax_category(raw_cat).to_string();
                let line_rate = match item.get("taxRate").or_else(|| item.get("tax_rate")) {
                    None | Some(Value::Null) => None,
                    Some(value) => Some(value.as_f64().filter(|rate| rate.is_finite() && (0.0..=100.0).contains(rate)).ok_or_else(|| AppError::UnprocessableEntity("Document line tax rate must be between 0 and 100".to_string()))?),
                };

                if line_rate.is_some_and(|rate| !supported_percent_precision(rate)) {
                    return Err(AppError::UnprocessableEntity("Item tax rate can have at most 3 decimal places.".into()));
                }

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
                if let Some(percent) = item_discount {
                    obj["discountPercent"] = json!(percent);
                }
                if let Some(value) = item.get("itemId").or_else(|| item.get("item_id"))
                    && !value.is_null()
                {
                    let iid = value.as_i64().filter(|id| *id > 0 && *id <= 9_007_199_254_740_991)
                        .ok_or_else(|| AppError::UnprocessableEntity("A linked item must have a valid positive ID.".into()))?;
                    obj["itemId"] = json!(iid);
                }
                list.push(obj);
            }
            (json!(list), subtotal, Some(tax_lines))
        } else if let Some(s) = payload.items_json.as_str() {
            let val = serde_json::from_str::<Value>(s).map_err(|_| AppError::UnprocessableEntity("Invalid document table format".to_string()))?;
            validate_custom_table_numbers(&val, exponent)?;
            let computed = custom_table_subtotal_minor(&val, exponent);
            (val, computed, None)
        } else {
            validate_custom_table_numbers(&payload.items_json, exponent)?;
            let computed = custom_table_subtotal_minor(&payload.items_json, exponent);
            (payload.items_json.clone(), computed, None)
        }
    };

    if subtotal_minor.unsigned_abs() > MAX_MINOR as u64 {
        return Err(AppError::UnprocessableEntity(
            "Document subtotal exceeds the maximum allowed limit".to_string(),
        ));
    }

    // A fixed document discount cannot be allocated across lines whose net
    // subtotal is zero. Keep each line's tax treatment rather than fabricating
    // a single zero-taxable line or silently dropping the discount.
    if subtotal_minor == 0 && !discount_is_percent && to_minor(discount_value, exponent) != 0 {
        return Err(AppError::UnprocessableEntity(
            "A fixed discount requires a nonzero document subtotal. Use an adjustment if needed.".into(),
        ));
    }

    let pre_vat_retention = payload.kind == "invoice" && effective_contract_id.is_some();
    let (mut b, tax_summary_val) = compute_tax_aware_breakdown(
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
        pre_vat_retention,
    )?;

    if [
        b.subtotal, b.discount, b.net, b.tax, b.shipping, b.adjustment,
        b.round_off, b.total, b.retention, b.balance,
    ].iter().any(|amount| amount.unsigned_abs() > MAX_MINOR as u64) {
        return Err(AppError::UnprocessableEntity(
            "The document's financial amounts exceed the supported limit.".into(),
        ));
    }
    let post_tax_base = b.net.checked_add(b.tax).ok_or_else(||
        AppError::UnprocessableEntity("The document's financial amounts exceed the supported limit.".into()))?;
    if post_tax_base.unsigned_abs() > MAX_MINOR as u64 {
        return Err(AppError::UnprocessableEntity("The document's financial amounts exceed the supported limit.".into()));
    }
    let (post_tax_minor, post_tax_snapshot) = calculate_post_tax_adjustments(
        meta_obj.and_then(|meta| meta.get("post_tax_adjustments")), post_tax_base, exponent,
    )?;
    if mode == Some("rates_only") && post_tax_snapshot.as_ref().and_then(Value::as_array).is_some_and(|entries| !entries.is_empty()) {
        return Err(AppError::UnprocessableEntity("Rates-only quotations cannot include post-tax adjustments.".into()));
    }
    b.total = b.total.checked_add(post_tax_minor).ok_or_else(||
        AppError::UnprocessableEntity("The document's financial amounts exceed the supported limit.".into()))?;
    if !pre_vat_retention {
        b.retention = percent_of(b.total, retention_percent);
    }
    b.balance = b.total.checked_sub(b.retention).ok_or_else(||
        AppError::UnprocessableEntity("The document's financial amounts exceed the supported limit.".into()))?;

    // A valid final total can hide unsafe intermediate values when large
    // discounts, taxes and adjustments cancel each other out. Every amount
    // persisted and returned to the browser must remain exactly representable.
    if [
        b.subtotal, b.discount, b.net, b.tax, b.shipping, b.adjustment,
        b.round_off, b.total, b.retention, b.balance,
    ].iter().any(|amount| amount.unsigned_abs() > MAX_MINOR as u64) {
        return Err(AppError::UnprocessableEntity(
            "The document's financial amounts exceed the supported limit.".to_string(),
        ));
    }
    if payload.total != 0.0 && to_minor(payload.total, exponent) != b.total {
        return Err(AppError::UnprocessableEntity(
            "The supplied total does not match the calculated document total".to_string(),
        ));
    }

    let referenced_timesheet_ids =
        if !payload.skip_timesheet_source_sync && payload.kind == "invoice" && status != "void" {
            let ids = collect_document_timesheet_ids(&payload);
            let eff_proj = payload.project_id.or_else(|| {
                validated_contract_info
                    .as_ref()
                    .and_then(|(c, _)| c.get("project_id").and_then(|v| v.as_i64()))
            });
            validate_invoice_timesheets(
                db,
                org_id,
                document_id,
                effective_contract_id,
                eff_proj,
                validated_contract_info.as_ref().map(|(_, cat)| *cat),
                &ids,
            )
            .await?;
            ids
        } else {
            Vec::new()
        };

    if let Some(source_id) = retention_source_id {
        if retention_percent != 0.0 || b.retention != 0 {
            return Err(AppError::UnprocessableEntity("Retention release invoice must have 0% retention.".into()));
        }
        validate_retention_release(db, org_id, source_id, document_id, payload.client_id, &currency, b.total, b.tax).await?;
    }

    if payload.kind == "invoice"
        && status != "void"
        && !is_retention_release
        && let (Some(cid), Some((contract, billing_category))) =
            (effective_contract_id, validated_contract_info.as_ref())
        && *billing_category == "LUMP_SUM"
    {
        let revised_minor = contract
            .get("revised_value_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        if revised_minor > 0 {
            let billed_other = crate::db::contracts::contract_billed_ex_vat_minor_excluding(
                db,
                org_id,
                cid,
                document_id,
            )
            .await?;
            let this_net_minor = b.subtotal - b.discount;
            let prev_net_minor = previous
                .as_ref()
                .map(|p| {
                    let sub = p
                        .get("subtotal_minor")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0);
                    let disc = p
                        .get("discount_amount_minor")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0);
                    sub - disc
                })
                .unwrap_or(0);
            let increasing_or_new = previous.is_none()
                || Some(cid) != prev_contract_id
                || this_net_minor > prev_net_minor;
            if increasing_or_new {
                if billed_other >= revised_minor {
                    return Err(AppError::Conflict(
                        "Contract has already been fully billed against its revised lump-sum value."
                            .to_string(),
                    ));
                }
                if billed_other.saturating_add(this_net_minor) > revised_minor {
                    return Err(AppError::Conflict(format!(
                        "Billed amount ex-VAT ({} {:.2} already billed + {} {:.2} this invoice = {} {:.2}) exceeds revised contract value ({} {:.2}).",
                        currency,
                        from_minor(billed_other, exponent),
                        currency,
                        from_minor(this_net_minor, exponent),
                        currency,
                        from_minor(billed_other.saturating_add(this_net_minor), exponent),
                        currency,
                        from_minor(revised_minor, exponent),
                    )));
                }
            }
        }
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
                get_total_active_credit_minor(db, org_id, orig_id, document_id).await?;
            let max_credit = orig_total_minor.max(0);
            if status != "void"
                && active_credits.checked_add(b.total).ok_or_else(|| {
                    AppError::UnprocessableEntity("Credit total exceeds the maximum allowed limit".into())
                })? > max_credit
            {
                return Err(AppError::UnprocessableEntity(
                    "This credit exceeds the original invoice amount after existing credit notes.".to_string(),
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
    // Existing links and links copied from an approved source document remain
    // usable when an item is later archived. Every newly linked ID is still
    // checked against this organization, including inherited IDs.
    let mut inherited_item_ids = std::collections::HashSet::new();
    let source_id = if payload.kind == "credit_note" {
        payload.credited_document_id
    } else if payload.kind == "invoice" {
        source_quote_id.or(source_rates_id)
    } else {
        None
    };
    if let Some(source_id) = source_id
        && let Some(source) = find_by_id(db, org_id, source_id).await?
        && let Some(items) = source.get("items_json")
    {
        inherited_item_ids = extract_item_ids(&parse_items_value(items));
    }
    let new_item_ids: Vec<i64> = next_item_ids.difference(&prev_item_ids).copied().collect();
    for chunk in new_item_ids.chunks(100) {
        let placeholders = vec!["?"; chunk.len()].join(",");
        let sql = format!("SELECT id, archived_at FROM items WHERE org_id = ? AND id IN ({placeholders})");
        let mut args = vec![LibsqlValue::Integer(org_id)];
        args.extend(chunk.iter().copied().map(LibsqlValue::Integer));
        let mut rows = db.query(&sql, args).await?;
        let mut found = 0;
        while let Some(row) = rows.next().await? {
            let id = row.get::<i64>(0)?;
            if row.get::<Option<String>>(1)?.is_some() && !inherited_item_ids.contains(&id) {
                return Err(AppError::Conflict("Restore the archived item or remove its link before adding it to this document.".into()));
            }
            found += 1;
        }
        if found != chunk.len() {
            return Err(AppError::UnprocessableEntity("One or more linked items are unavailable in this organization.".into()));
        }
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
        if effective_contract_id.is_none()
            && !crate::capabilities::org_has_feature(db, org_id, "milestone_billing").await?
        {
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
            get_paid_minor(db, org_id, id).await?
        } else {
            0
        }
    } else {
        0
    };
    let credited_minor = if let Some(id) = document_id {
        if payload.kind == "invoice" {
            get_credited_minor(db, org_id, id).await?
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

    let total = from_minor(b.total, exponent);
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

    // This server-owned snapshot is separate from client-controlled metadata.
    // It is captured in the document save transaction and later used to render
    // the PDF and customer-facing company details for this saved revision.
    let company_snapshot = if existing_columns.contains("company_snapshot_json") {
        let mut rows = db.query(
            "SELECT id, name, name_arabic, tagline, address, email, phone, website, tax_id, registration_number, brand_color, logo_url, stamp_url, signature_url, letterhead_url, bank_details, currency, default_pdf_template, meta_json FROM orgs WHERE id = ?",
            [org_id],
        ).await?;
        let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
        let mut snapshot = row_to_json(&row)?;
        while rows.next().await?.is_some() {}
        if let Some(object) = snapshot.as_object_mut() {
            let safe_meta = object.get("meta_json").and_then(Value::as_object).map(|meta| {
                let mut allowed = serde_json::Map::new();
                for key in ["short_name", "name_arabic", "arabic_name"] {
                    if let Some(value) = meta.get(key).and_then(Value::as_str) {
                        allowed.insert(key.to_string(), Value::String(value.to_string()));
                    }
                }
                Value::Object(allowed)
            }).unwrap_or_else(|| json!({}));
            object.insert("meta_json".into(), safe_meta);
            object.insert("snapshot_version".into(), json!(1));
        }
        Some(snapshot.to_string())
    } else { None };

    let mut stored_meta = payload.meta_json.clone();
    if let Some(snapshot) = post_tax_snapshot {
        stored_meta.as_object_mut().expect("metadata validated above")
            .insert("post_tax_adjustments".to_string(), snapshot);
    }
    let meta_json_str =
        serde_json::to_string(&stored_meta).unwrap_or_else(|_| "{}".to_string());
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
            "updated_at=strftime('%Y-%m-%d %H:%M:%f', 'now')".to_string(),
        ];
        // Any edit to an unissued quotation makes its previous rendered PDF stale.
        // Keep the object key for cleanup when a fresh PDF replaces it.
        if matches!(payload.kind.as_str(), "quote" | "invoice") && existing_columns.contains("pdf_reference") {
            set_clauses.push("pdf_reference=NULL".to_string());
        }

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

        if let Some(snapshot) = company_snapshot.as_ref() {
            set_clauses.push("company_snapshot_json=?".to_string());
            args.push(LibsqlValue::Text(snapshot.clone()));
        }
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
        if existing_columns.contains("contract_id") {
            set_clauses.push("contract_id=?".to_string());
            args.push(
                effective_contract_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
            );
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
        let invalidate_draft_approvals = previous.as_ref().is_some_and(|prev| {
            prev.get("kind").and_then(|v| v.as_str()) == Some("quote")
                && prev.get("issued_at").and_then(Value::as_str).is_none_or(|value| value.trim().is_empty())
        });
        if invalidate_draft_approvals && let Some(doc_id) = document_id {
            let revision_number = previous.as_ref()
                .and_then(|row| row.get("revision_number"))
                .and_then(Value::as_i64)
                .unwrap_or(1);
            db.execute(
                "UPDATE quote_internal_approvals SET invalidated_at = datetime('now'), invalidated_by_user_id = ? \
                 WHERE org_id = ? AND document_id = ? AND revision_number = ? AND invalidated_at IS NULL",
                [LibsqlValue::Integer(user_id), LibsqlValue::Integer(org_id),
                 LibsqlValue::Integer(doc_id), LibsqlValue::Integer(revision_number)],
            ).await?;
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

        if let Some(snapshot) = company_snapshot.as_ref() {
            cols.push("company_snapshot_json".to_string());
            args.push(LibsqlValue::Text(snapshot.clone()));
        }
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
        if existing_columns.contains("contract_id") {
            cols.push("contract_id".to_string());
            args.push(
                effective_contract_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
            );
        }

        let placeholders = vec!["?"; cols.len()].join(", ");
        let sql = format!(
            "INSERT INTO documents ({}) VALUES ({})",
            cols.join(", "),
            placeholders
        );

        db.execute(&sql, args).await?;
        final_id = db.last_insert_rowid();
        if payload.kind == "quote" && existing_columns.contains("quote_family_id") {
            let set_issued = if final_status == "open" && existing_columns.contains("issued_at") {
                ", issued_at = COALESCE(issued_at, datetime('now'))"
            } else {
                ""
            };
            db.execute(
                &format!(
                    "UPDATE documents SET quote_family_id = COALESCE(quote_family_id, ?), \
                     revision_number = COALESCE(NULLIF(revision_number, 0), 1), \
                     is_latest_revision = 1{set_issued} WHERE id = ? AND org_id = ?"
                ),
                [
                    LibsqlValue::Integer(final_id),
                    LibsqlValue::Integer(final_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await?;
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

    if let Some(source_id) = retention_source_id {
        // A write transaction in the caller makes the draft and its claim atomic.
        let claimed = db.execute(
            "INSERT INTO retention_release_claims (org_id, source_invoice_id, release_invoice_id) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM retention_release_claims WHERE org_id = ? AND release_invoice_id = ? AND state = 'active')",
            [org_id, source_id, final_id, org_id, final_id],
        ).await?;
        if claimed == 1 {
            emit_event(db, org_id, "retention.claimed", "documents", source_id, Some(&json!({"release_invoice_id": final_id})), Some(user_id)).await?;
        }
    }

    if document_id.is_none() && let Some(quote_id) = source_quote_id.or(source_rates_id) {
        emit_event(
            db,
            org_id,
            "quote.converted_to_invoice",
            "documents",
            quote_id,
            Some(&json!({
                "quote_status_from": "approved",
                "quote_revision": meta_obj.and_then(|meta| meta.get("source_quote_revision")).and_then(Value::as_i64).unwrap_or(1),
                "invoice_id": final_id
            })),
            Some(user_id),
        )
        .await?;
    }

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

    if payload.kind == "invoice" {
        if final_status == "void" {
            release_invoice_billing_sources(db, org_id, final_id).await?;
        } else if !payload.skip_timesheet_source_sync {
            sync_manual_invoice_timesheets(db, org_id, final_id, &referenced_timesheet_ids).await?;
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
    let paid_minor = get_paid_minor(db, org_id, invoice_id).await?;
    let credited_minor = get_credited_minor(db, org_id, invoice_id).await?;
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

// Financial copies must inspect the persisted bytes, because the general row
// mapper substitutes an empty array when a JSON column is unreadable.
async fn read_document_item_snapshot(
    db: &Connection,
    org_id: i64,
    document_id: i64,
    review_message: &str,
) -> Result<Value, AppError> {
    let mut rows = db.query(
        "SELECT items_json FROM documents WHERE org_id = ? AND id = ?",
        [org_id, document_id],
    ).await?;
    let raw = match rows.next().await? {
        Some(row) => row.get::<String>(0).ok(),
        None => None,
    };
    while rows.next().await?.is_some() {}
    raw.as_deref()
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
        .filter(|value| value.is_array() || value.is_object())
        .ok_or_else(|| AppError::UnprocessableEntity(review_message.to_string()))
}

// Copies must not let row_to_json's fallback replace malformed metadata with
// an empty object, including adjustments that happen to net to zero.
async fn read_document_metadata_snapshot(
    db: &Connection,
    org_id: i64,
    document_id: i64,
    review_message: &str,
) -> Result<serde_json::Map<String, Value>, AppError> {
    let mut rows = db.query(
        "SELECT meta_json FROM documents WHERE org_id = ? AND id = ?",
        [org_id, document_id],
    ).await?;
    let raw = match rows.next().await? {
        Some(row) => row.get::<String>(0).ok(),
        None => None,
    };
    while rows.next().await?.is_some() {}
    raw.as_deref()
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
        .and_then(|value| value.as_object().cloned())
        .ok_or_else(|| AppError::UnprocessableEntity(review_message.to_string()))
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

    let obj = override_val.as_object_mut();
    let get_str = |key: &str| -> Option<String> {
        obj.as_ref()
            .and_then(|m| m.get(key))
            .and_then(|v| v.as_str())
            .map(String::from)
    };

    let partial = obj.as_ref().is_some_and(|m| ["items_json", "items", "lines"].iter().any(|key| m.get(*key).is_some_and(|value| !value.is_null())));
    let original_meta = if partial {
        None
    } else {
        Some(read_document_metadata_snapshot(
            db, org_id, invoice_id,
            "The saved invoice needs review before creating a full credit note.",
        ).await?)
    };
    let supplied_items = obj.as_ref().and_then(|m| {
        ["items_json", "items", "lines"]
            .iter()
            .find_map(|key| m.get(*key).filter(|value| !value.is_null()).cloned())
    });
    let items_json = if let Some(items) = supplied_items {
        items
    } else {
        read_document_item_snapshot(
            db, org_id, invoice_id,
            "The saved invoice needs review before creating a full credit note.",
        ).await?
    };

    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let status = get_str("status").unwrap_or_else(|| "draft".to_string());

    let original_client = orig.get("client_id").and_then(Value::as_i64);
    let selected_client = obj.as_ref().and_then(|m| m.get("surplus_client_id")).and_then(Value::as_i64);
    let confirmed_client = obj.as_ref().and_then(|m| m.get("surplus_client_confirmed")).and_then(Value::as_bool).unwrap_or(false);
    if selected_client.is_some() && (original_client.is_some() || !confirmed_client) {
        return Err(AppError::UnprocessableEntity("Confirm the customer for this one-time invoice before creating the credit note.".into()));
    }
    let payload = DocumentPayload {
        kind: "credit_note".to_string(),
        client_id: original_client.or(selected_client),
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
                if partial { return false; }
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
                if partial { return 0.0; }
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
        shipping_charges: if partial { 0.0 } else { orig.get("shipping_charges").and_then(Value::as_f64).unwrap_or(0.0) },
        adjustment: if partial { 0.0 } else { orig.get("adjustment").and_then(Value::as_f64).unwrap_or(0.0) },
        round_off: if partial { 0.0 } else { orig.get("round_off").and_then(Value::as_f64).unwrap_or(0.0) },
        meta_json: json!({
            "credited_invoice_reference": orig.get("reference"),
            "document_title": "CREDIT NOTE",
            "document_type": "credit_note",
            "surplus_client_id": selected_client,
            "surplus_client_confirmed": confirmed_client,
            "post_tax_adjustments": if partial { Value::Null } else {
                original_meta.as_ref().and_then(|meta| meta.get("post_tax_adjustments")).cloned().unwrap_or(Value::Null)
            },
            "client_tax_id": orig.get("meta_json").and_then(|meta| meta.get("client_tax_id")).and_then(Value::as_str).unwrap_or(""),
            "client_display_name": orig.get("meta_json").and_then(|meta| meta.get("client_display_name")).and_then(Value::as_str).unwrap_or(""),
            "salutation": orig.get("meta_json").and_then(|meta| meta.get("salutation")).and_then(Value::as_str).unwrap_or(""),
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

    // This function is called inside the credit-note creation transaction. A
    // full copy must reproduce the issued invoice total; otherwise roll back
    // rather than silently issuing a different credit after recalculation.
    if !partial {
        let original_total = orig.get("total_minor").and_then(Value::as_i64);
        let credit_total = created.get("total_minor").and_then(Value::as_i64);
        if original_total.is_none() || original_total != credit_total {
            return Err(AppError::UnprocessableEntity(
                "The saved invoice needs review before creating a full credit note.".into(),
            ));
        }
    }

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

    if kind == "invoice" && target == "approved" && let Some(source_id) = document.get("debit_note_source_id").and_then(Value::as_i64) {
        let source = find_by_id(db, org_id, source_id).await?.ok_or(AppError::ResourceNotFound)?;
        if source.get("kind").and_then(Value::as_str) != Some("invoice") || source.get("archived_at").is_some_and(|v| !v.is_null())
            || !matches!(source.get("status").and_then(Value::as_str), Some("approved" | "overdue" | "partially_paid" | "paid" | "paid_retention")) {
            return Err(AppError::Conflict("The original invoice must be active and issued before issuing a debit note.".into()));
        }
    }
    if kind == "invoice" && target == "void" {
        let mut notes = db.query("SELECT 1 FROM documents WHERE org_id = ? AND debit_note_source_id = ? AND status != 'void' LIMIT 1", [org_id, document_id]).await?;
        if notes.next().await?.is_some() { return Err(AppError::Conflict("Void the linked debit notes before voiding this invoice.".into())); }
    }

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

    if kind == "quote"
        && target == "draft"
        && (current != "draft"
            || document
                .get("issued_at")
                .and_then(|v| v.as_str())
                .is_some_and(|s| !s.trim().is_empty()))
    {
        return Err(AppError::Conflict(
            "Issued quotations cannot revert to draft.".to_string(),
        ));
    }

    let paid_minor = if kind == "invoice" {
        get_paid_minor(db, org_id, document_id).await?
    } else {
        0
    };
    let credited_minor = if kind == "invoice" {
        get_credited_minor(db, org_id, document_id).await?
    } else {
        0
    };
    // Credits, like payments, determine the invoice's financial status.
    let settled_total = paid_minor.saturating_add(credited_minor) as f64;
    let retention_claim = if kind == "invoice" { active_retention_source(db, org_id, document_id).await? } else { None };
    if !(retention_claim.is_some() && PRE_ISSUE_STATUSES.contains(&current) && target == "void" && may_manage) {
        check_transition(kind, current, &target, settled_total, may_manage)?;
    }
    if kind == "invoice" && target == "void" && has_active_retention_claim(db, org_id, document_id).await? {
        return Err(AppError::Conflict("Void the retention release invoice before voiding its source invoice.".into()));
    }
    if kind == "invoice" && target == "void" && get_total_active_credit_minor(db, org_id, document_id, None).await? > 0 {
        return Err(AppError::Conflict("Void the invoice's active credit notes before voiding the invoice.".to_string()));
    }

    let mut credit_surplus: Option<(i64, String, i64)> = None;
    if kind == "credit_note" && target == "approved" {
        let original_id = document.get("credited_document_id").and_then(Value::as_i64).ok_or(AppError::ResourceNotFound)?;
        let original = find_by_id(db, org_id, original_id).await?.ok_or(AppError::ResourceNotFound)?;
        if original.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::Conflict("Restore the invoice before applying a credit note.".to_string()));
        }
        if original.get("retention_status").and_then(Value::as_str) == Some("released") && has_active_retention_claim(db, org_id, original_id).await? {
            return Err(AppError::Conflict("Credit the retention release invoice rather than the original invoice after retention is released.".into()));
        }
        let original_status = original.get("status").and_then(Value::as_str).unwrap_or("draft");
        if original.get("kind").and_then(Value::as_str) != Some("invoice") || PRE_ISSUE_STATUSES.contains(&original_status) || original_status == "void" {
            return Err(AppError::Conflict("A credit note requires an active issued invoice.".to_string()));
        }
        let original_total = original.get("total_minor").and_then(Value::as_i64).unwrap_or_else(|| {
            let exponent = currency_exponent(original.get("currency").and_then(Value::as_str));
            to_minor(original.get("total").and_then(Value::as_f64).unwrap_or(0.0), exponent)
        });
        let paid = get_paid_minor(db, org_id, original_id).await?;
        let others = get_total_active_credit_minor(db, org_id, original_id, Some(document_id)).await?;
        let amount = document.get("total_minor").and_then(Value::as_i64).unwrap_or_else(|| {
            let exponent = currency_exponent(original.get("currency").and_then(Value::as_str));
            to_minor(document.get("total").and_then(Value::as_f64).unwrap_or(0.0), exponent)
        });
        if amount <= 0 || others.checked_add(amount).is_none_or(|total| total > original_total.max(0)) {
            return Err(AppError::Conflict("The credit exceeds the original invoice amount after existing credit notes.".to_string()));
        }
        if PRE_ISSUE_STATUSES.contains(&current) {
            let issued_credits = get_credited_minor(db, org_id, original_id).await?;
            let previous = paid.checked_add(issued_credits).ok_or_else(|| AppError::Conflict("Invoice settlement requires review.".into()))?;
            let after = previous.checked_add(amount).ok_or_else(|| AppError::Conflict("Invoice settlement requires review.".into()))?;
            let surplus = after.saturating_sub(original_total).max(0) - previous.saturating_sub(original_total).max(0);
            if surplus > 0 {
                let client = document.get("client_id").and_then(Value::as_i64).ok_or_else(|| AppError::Conflict("Select a saved customer before issuing a credit note with surplus.".into()))?;
                let currency = normalize_currency(original.get("currency").and_then(Value::as_str)).ok_or_else(|| AppError::Conflict("Invoice currency requires review.".into()))?;
                let client_row = crate::db::clients::find_by_id(db, org_id, client).await?.ok_or(AppError::ResourceNotFound)?;
                if client_row.get("archived_at").is_some_and(|value| !value.is_null()) { return Err(AppError::Conflict("Restore the customer before creating reusable credit.".into())); }
                let modules = crate::auth::active_modules_for_org(db, org_id).await?;
                if !modules.contains("payments") { return Err(AppError::ModuleNotEnabled("payments".into())); }
                if !modules.contains("clients") { return Err(AppError::ModuleNotEnabled("clients".into())); }
                credit_surplus = Some((client, currency, surplus));
            }
        }
    }

    if kind == "credit_note" && target == "void" {
        if current == "approved" {
            let original_id = document.get("credited_document_id").and_then(Value::as_i64).ok_or(AppError::ResourceNotFound)?;
            let mut latest = db.query("SELECT r.source_document_id FROM customer_credit_receipts r JOIN documents n ON n.org_id = r.org_id AND n.id = r.source_document_id WHERE r.org_id = ? AND r.source_kind = 'credit_note' AND r.reversed_at IS NULL AND n.credited_document_id = ? ORDER BY r.id DESC LIMIT 1", [org_id, original_id]).await?;
            let latest_note = if let Some(row) = latest.next().await? { Some(row.get::<i64>(0)?) } else { None };
            while latest.next().await?.is_some() {} drop(latest);
            if latest_note.is_some_and(|id| id != document_id) { return Err(AppError::Conflict("Void newer credit notes with reusable surplus first.".into())); }
        }
        let mut rows = db.query("SELECT r.id, EXISTS(SELECT 1 FROM customer_credit_applications a WHERE a.org_id = r.org_id AND a.credit_id = r.id AND a.reversed_at IS NULL) OR EXISTS(SELECT 1 FROM customer_credit_refunds f WHERE f.org_id = r.org_id AND f.credit_id = r.id AND f.reversed_at IS NULL), r.client_id FROM customer_credit_receipts r WHERE r.org_id = ? AND r.source_kind = 'credit_note' AND r.source_document_id = ? AND r.reversed_at IS NULL", [org_id, document_id]).await?;
        let source = if let Some(row) = rows.next().await? { Some((row.get::<i64>(0)?, row.get::<i64>(1)? != 0, row.get::<i64>(2)?)) } else { None };
        while rows.next().await?.is_some() {} drop(rows);
        if let Some((credit_id, used, client_id)) = source {
            if used { return Err(AppError::Conflict("Reverse the credit note's applications and refunds before voiding it.".into())); }
            let mut holds = db.query("SELECT 1 FROM legal_holds WHERE org_id = ?1 AND status = 'active' AND (scope = 'organization' OR (resource_type = 'customer_credit_receipts' AND (resource_id IS NULL OR resource_id = ?2)) OR (resource_type = 'documents' AND (resource_id IS NULL OR resource_id = ?3)) OR (resource_type IN ('client','clients') AND (resource_id IS NULL OR resource_id = ?4))) LIMIT 1", [org_id, credit_id, document_id, client_id]).await?;
            if holds.next().await?.is_some() { return Err(AppError::Conflict("This credit note is under a legal hold.".into())); }
            drop(holds);
            db.execute("UPDATE customer_credit_receipts SET reversed_at = datetime('now'), reversed_by_user_id = ? WHERE org_id = ? AND id = ? AND reversed_at IS NULL", [user_id, org_id, credit_id]).await?;
            emit_event(db, org_id, "customer_credit.source_voided", "customer_credit_receipts", credit_id, Some(&json!({"credit_note_id":document_id})), Some(user_id)).await?;
        }
    }

    let issuing_credit = kind == "credit_note" && PRE_ISSUE_STATUSES.contains(&current) && target == "approved";
    let issuing_document_invoice = kind == "invoice" && PRE_ISSUE_STATUSES.contains(&current) && target == "approved";
    if issuing_credit || issuing_document_invoice {
        validate_issuable_content(&document, false)?;
        if document.get("recipient").and_then(Value::as_str).is_none_or(|value| value.trim().is_empty()) {
            return Err(AppError::UnprocessableEntity("Enter the customer name before issuing this document.".into()));
        }
        let issue_date = document.get("issue_date").and_then(Value::as_str).filter(|value| !value.trim().is_empty())
            .ok_or_else(|| AppError::UnprocessableEntity("Enter an issue date before issuing this document.".into()))?;
        parse_doc_date(issue_date, "issue_date")?;
        if let Some(due_date) = document.get("due_date").and_then(Value::as_str).filter(|value| !value.trim().is_empty()) {
            parse_doc_date(due_date, "due_date")?;
        }
    }
    if issuing_credit {
        let reference = document.get("reference").and_then(Value::as_str).filter(|value| !value.trim().is_empty());
        let key = document.get("storage_key").and_then(Value::as_str).filter(|value| !value.trim().is_empty());
        if reference.is_none() || key.is_none() || document.get("pdf_reference").and_then(Value::as_str) != reference {
            return Err(AppError::Conflict("Generate and save the credit note PDF before issuing it.".to_string()));
        }
        db.execute("UPDATE documents SET issued_pdf_storage_key = ? WHERE org_id = ? AND id = ?", [LibsqlValue::Text(key.unwrap_or_default().to_string()), LibsqlValue::Integer(org_id), LibsqlValue::Integer(document_id)]).await?;
        if let Some((client_id, currency, amount)) = credit_surplus {
            let today = crate::db::customer_accounts::org_today(db, org_id).await?;
            db.execute("INSERT INTO customer_credit_receipts (org_id, client_id, currency, amount_minor, received_date, method, notes, created_by_user_id, source_kind, source_document_id) VALUES (?, ?, ?, ?, ?, 'Credit note', '', ?, 'credit_note', ?)", [LibsqlValue::Integer(org_id), LibsqlValue::Integer(client_id), LibsqlValue::Text(currency), LibsqlValue::Integer(amount), LibsqlValue::Text(today), LibsqlValue::Integer(user_id), LibsqlValue::Integer(document_id)]).await?;
            let credit_id = db.last_insert_rowid();
            emit_event(db, org_id, "customer_credit.created_from_note", "customer_credit_receipts", credit_id, Some(&json!({"credit_note_id":document_id,"amount_minor":amount})), Some(user_id)).await?;
        }
    }

    if issuing_document_invoice {
        let meta = document.get("meta_json").and_then(Value::as_object);
        let metadata_source = meta.and_then(|m| m.get("retention_release_for_invoice_id")).and_then(Value::as_i64);
        if metadata_source.is_some() || retention_claim.is_some() || meta.and_then(|m| m.get("is_retention_release")).and_then(Value::as_bool) == Some(true) {
            let source_id = metadata_source.filter(|id| Some(*id) == retention_claim)
                .ok_or_else(|| AppError::Conflict("This retention release has no valid active claim. Review the source before issuing.".into()))?;
            let currency = document.get("currency").and_then(Value::as_str).unwrap_or("");
            validate_retention_release(db, org_id, source_id, Some(document_id), document.get("client_id").and_then(Value::as_i64), currency, document.get("total_minor").and_then(Value::as_i64).unwrap_or(0), document.get("tax_amount_minor").and_then(Value::as_i64).unwrap_or(0)).await?;
            let updated = db.execute("UPDATE documents SET retention_status = 'released', updated_at = datetime('now') WHERE org_id = ? AND id = ? AND COALESCE(retention_status, 'held') = 'held'", [org_id, source_id]).await?;
            if updated != 1 { return Err(AppError::Conflict("The retained balance has already been released.".into())); }
            emit_event(db, org_id, "retention.released", "documents", source_id, Some(&json!({"release_invoice_id": document_id})), Some(user_id)).await?;
        }
        let reference = document.get("reference").and_then(Value::as_str).filter(|value| !value.trim().is_empty());
        let key = document.get("storage_key").and_then(Value::as_str).filter(|value| !value.trim().is_empty());
        if reference.is_none() || key.is_none() || document.get("pdf_reference").and_then(Value::as_str) != reference {
            return Err(AppError::Conflict("Generate and save the invoice PDF before issuing it.".to_string()));
        }
        db.execute(
            "UPDATE documents SET issued_pdf_storage_key = ? WHERE org_id = ? AND id = ?",
            [LibsqlValue::Text(key.unwrap_or_default().to_string()), LibsqlValue::Integer(org_id), LibsqlValue::Integer(document_id)],
        ).await?;
    }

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

        release_invoice_billing_sources(db, org_id, document_id).await?;
        if kind == "invoice" { cancel_retention_claim(db, org_id, document_id, user_id).await?; }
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
            && target != "approved"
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
        if kind == "quote"
            && target == "open"
            && existing_columns.contains("issued_at")
        {
            db.execute(
                "UPDATE documents SET issued_at = COALESCE(issued_at, datetime('now')) WHERE id=? AND org_id=?",
                [
                    LibsqlValue::Integer(document_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await?;
        }
    }

    if current != target {
        if kind == "quote" {
            let _ = record_quote_transition(
                db,
                org_id,
                document_id,
                current,
                &target,
                "lifecycle",
                Some(user_id),
                "",
                "",
            )
            .await;
        }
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

        if let Some(source_id) = document.get("debit_note_source_id").and_then(Value::as_i64) {
            if issuing_document_invoice {
                emit_event(db, org_id, "debit_note.issued", "documents", document_id, Some(&json!({"source_invoice_id":source_id})), Some(user_id)).await?;
            } else if target == "void" {
                emit_event(db, org_id, "debit_note.voided", "documents", document_id, Some(&json!({"source_invoice_id":source_id})), Some(user_id)).await?;
            }
        }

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
        get_paid_minor(db, org_id, document_id).await?
    } else {
        0
    };
    let credited_minor = if kind == "invoice" {
        get_credited_minor(db, org_id, document_id).await?
    } else {
        0
    };
    let settled_total = paid_minor.saturating_add(credited_minor) as f64;
    let mut allowed = allowed_transitions(kind, current, settled_total, may_manage);
    if kind == "invoice" && may_manage && PRE_ISSUE_STATUSES.contains(&current) && active_retention_source(db, org_id, document_id).await?.is_some() {
        allowed.push("void".to_string());
    }
    if kind == "invoice" && (get_total_active_credit_minor(db, org_id, document_id, None).await? > 0 || has_active_retention_claim(db, org_id, document_id).await?) {
        allowed.retain(|target| target != "void");
    }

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
    mut payload: DocumentPayload,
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

    if quote.get("quote_pricing_valid").and_then(Value::as_i64) != Some(1) {
        return Err(AppError::UnprocessableEntity("Review the saved quotation pricing mode before conversion.".into()));
    }

    let quote_archived = quote
        .get("archived_at")
        .and_then(|v| v.as_str())
        .is_some_and(|s| !s.trim().is_empty());
    if quote_archived {
        return Err(AppError::Conflict(
            "Archived quotations cannot be converted to an invoice".to_string(),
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

    if payload.contract_id.is_none() {
        let mut has_source_quote_col = false;
        let p_stmt = db.prepare("PRAGMA table_info(contracts)").await?;
        let mut p_rows = p_stmt.query(()).await?;
        while let Some(row) = p_rows.next().await? {
            if row.get::<String>(1).ok().as_deref() == Some("source_quote_id") {
                has_source_quote_col = true;
            }
        }
        if has_source_quote_col {
            let c_stmt = db
                .prepare(
                    "SELECT id, project_id FROM contracts WHERE org_id = ? AND source_quote_id = ? AND archived_at IS NULL ORDER BY id ASC LIMIT 1",
                )
                .await?;
            let mut c_rows = c_stmt.query([org_id, quote_id]).await?;
            if let Some(row) = c_rows.next().await? {
                let cid = row.get::<i64>(0).ok();
                let pid = row.get::<i64>(1).ok();
                if cid.is_some() {
                    payload.contract_id = cid;
                    if payload.project_id.is_none() {
                        payload.project_id = pid;
                    }
                }
            }
            while c_rows.next().await?.is_some() {}
        }
    }

    let quote_rev = quote
        .get("revision_number")
        .and_then(|v| v.as_i64())
        .filter(|&r| r > 0)
        .unwrap_or(1);
    let quote_ref = quote
        .get("reference")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    {
        let mut meta_map = payload.meta_json.as_object().cloned().unwrap_or_default();
        meta_map.insert("source_quote_id".to_string(), json!(quote_id));
        meta_map.insert("source_quote_revision".to_string(), json!(quote_rev));
        if !quote_ref.is_empty() {
            meta_map.insert("source_quote_reference".to_string(), json!(quote_ref));
        }
        payload.meta_json = Value::Object(meta_map);
    }

    let invoice = save_document_with_opts(db, org_id, payload, None, user_id, true).await?;
    let invoice_id = invoice.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
    if invoice_id > 0 {
        let cols = get_document_columns(db).await?;
        if cols.contains("source_quote_revision") {
            db.execute(
                "UPDATE documents SET source_quote_revision = ? WHERE id = ? AND org_id = ?",
                [
                    LibsqlValue::Integer(quote_rev),
                    LibsqlValue::Integer(invoice_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await?;
        }
    }

    let updated_invoice = if invoice_id > 0 {
        find_by_id_with_client(db, org_id, invoice_id)
            .await?
            .unwrap_or(invoice)
    } else {
        invoice
    };

    let updated_quote = find_by_id_with_client(db, org_id, quote_id)
        .await?
        .unwrap_or(quote);

    Ok(json!({
        "invoice": updated_invoice,
        "quote": updated_quote,
    }))
}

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
    let mut proformas = tx.query("SELECT 1 FROM proforma_drafts WHERE org_id = ? AND (source_invoice_id = ? OR converted_invoice_id = ?) LIMIT 1", [org_id, document_id, document_id]).await?;
    if proformas.next().await?.is_some() {
        return Err(AppError::Conflict("This invoice has proforma drafts. Keep the invoice archived or delete the archived proforma drafts first.".into()));
    }
    drop(proformas);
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
    if crate::db::governance::has_active_legal_hold_tx(&tx, org_id, "documents", Some(document_id))
        .await?
    {
        return Err(AppError::Conflict(
            "This document is under an active legal hold and cannot be deleted.".into(),
        ));
    }
    cancel_retention_claim(&tx, org_id, document_id, user_id).await?;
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
    let result = find_by_id(&tx, org_id, document_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    tx.commit().await?;
    Ok(result)
}

pub async fn create_quote_revision(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    quote_id: i64,
    reason: Option<&str>,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let source = find_by_id(&tx, org_id, quote_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if source.get("kind").and_then(|v| v.as_str()) != Some("quote") {
        return Err(AppError::UnprocessableEntity(
            "Revisions can only be created for quotations".to_string(),
        ));
    }
    if source.get("archived_at").is_some_and(|v| !v.is_null()) {
        return Err(AppError::Conflict(
            "Restore this quotation before creating a revision.".to_string(),
        ));
    }
    if source.get("quote_pricing_valid").and_then(Value::as_i64) != Some(1) {
        return Err(AppError::UnprocessableEntity("Review the saved quotation pricing mode before creating a revision.".into()));
    }

    let family_id = source
        .get("quote_family_id")
        .and_then(|v| v.as_i64())
        .filter(|&id| id > 0)
        .unwrap_or(quote_id);

    // Ensure there is not already an unissued draft revision in this family
    let mut existing_rows = tx
        .query(
            "SELECT id, revision_number, status FROM documents \
             WHERE org_id = ? AND quote_family_id = ? AND kind = 'quote' \
             ORDER BY revision_number DESC, id DESC",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(family_id),
            ],
        )
        .await?;
    let mut max_rev = 0_i64;
    let mut latest_id = quote_id;
    let mut has_draft = false;
    while let Some(r) = existing_rows.next().await? {
        let rid = r.get::<i64>(0).unwrap_or(0);
        let rrev = r.get::<i64>(1).unwrap_or(1);
        let rstatus = r.get::<String>(2).unwrap_or_default();
        if rrev > max_rev {
            max_rev = rrev;
            latest_id = rid;
        }
        if rstatus == "draft" {
            has_draft = true;
        }
    }
    if has_draft {
        return Err(AppError::Conflict(
            "A draft revision already exists for this quotation. Issue or delete that draft before creating another."
                .to_string(),
        ));
    }
    if latest_id != quote_id {
        return Err(AppError::Conflict(
            "Create revisions from the latest quotation revision only.".to_string(),
        ));
    }
    let latest_doc = find_by_id(&tx, org_id, latest_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    let latest_status = latest_doc
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("draft");
    if latest_status == "approved" {
        return Err(AppError::Conflict(
            "Approved quotations cannot be revised once accepted by the customer.".to_string(),
        ));
    }

    let next_rev = max_rev.max(1) + 1;
    let base_ref = latest_doc
        .get("reference")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let items_json = read_document_item_snapshot(
        &tx, org_id, latest_id,
        "The saved quotation items need review before creating a revision.",
    ).await?;
    let mut meta_map = read_document_metadata_snapshot(
        &tx, org_id, latest_id,
        "The saved quotation details need review before creating a revision.",
    ).await?;
    if let Some(r) = reason.map(str::trim).filter(|s| !s.is_empty()) {
        meta_map.insert("revision_reason".to_string(), json!(r));
    }

    let payload = DocumentPayload {
        kind: "quote".to_string(),
        reference: None,
        client_id: latest_doc.get("client_id").and_then(|v| v.as_i64()),
        recipient: latest_doc
            .get("recipient")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        client_email: latest_doc
            .get("client_email")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        client_address: latest_doc
            .get("client_address")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        status: "draft".to_string(),
        issue_date: Some(chrono::Utc::now().format("%Y-%m-%d").to_string()),
        due_date: latest_doc
            .get("due_date")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        project: latest_doc
            .get("project")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        project_id: latest_doc.get("project_id").and_then(|v| v.as_i64()),
        contract_id: latest_doc.get("contract_id").and_then(|v| v.as_i64()),
        currency: latest_doc
            .get("currency")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        tax_percent: latest_doc
            .get("tax_percent")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0),
        prices_include_tax: latest_doc
            .get("prices_include_tax")
            .and_then(|v| v.as_i64())
            .unwrap_or(0)
            != 0,
        discount_value: latest_doc
            .get("discount_value")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0),
        discount_is_percent: latest_doc
            .get("discount_is_percent")
            .and_then(|v| v.as_i64())
            .unwrap_or(0)
            != 0,
        retention_percent: latest_doc
            .get("retention_percent")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0),
        retention_release_date: latest_doc
            .get("retention_release_date")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        retention_status: latest_doc
            .get("retention_status")
            .and_then(|v| v.as_str())
            .unwrap_or("held")
            .to_string(),
        shipping_charges: latest_doc
            .get("shipping_charges")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0),
        adjustment: latest_doc
            .get("adjustment")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0),
        round_off: latest_doc
            .get("round_off")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0),
        notes: latest_doc
            .get("notes")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        payment_terms: latest_doc
            .get("payment_terms")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        bank_details: latest_doc
            .get("bank_details")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        pdf_layout: latest_doc
            .get("pdf_layout")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        items_json,
        meta_json: Value::Object(meta_map),
        ..Default::default()
    };

    let created = save_document_with_opts(&tx, org_id, payload, None, user_id, true).await?;
    let new_id = created
        .get("id")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| AppError::Internal("Created revision missing id".into()))?;

    tx.execute(
        "UPDATE documents SET is_latest_revision = 0, updated_at = datetime('now') \
         WHERE org_id = ? AND quote_family_id = ? AND id != ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(family_id),
            LibsqlValue::Integer(new_id),
        ],
    )
    .await?;

    tx.execute(
        "UPDATE documents \
         SET reference = COALESCE(NULLIF(?, ''), reference), \
             quote_family_id = ?, revision_number = ?, supersedes_document_id = ?, \
             is_latest_revision = 1, issued_at = NULL, issued_pdf_storage_key = NULL \
         WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Text(base_ref.unwrap_or_default()),
            LibsqlValue::Integer(family_id),
            LibsqlValue::Integer(next_rev),
            LibsqlValue::Integer(latest_id),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(new_id),
        ],
    )
    .await?;

    emit_event(
        &tx,
        org_id,
        "quote.revision_created",
        "documents",
        new_id,
        Some(&json!({
            "quote_family_id": family_id,
            "revision_number": next_rev,
            "supersedes_document_id": latest_id,
            "reason": reason.unwrap_or("").trim(),
        })),
        Some(user_id),
    )
    .await?;

    let result = find_by_id_with_client(&tx, org_id, new_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    tx.commit().await?;
    Ok(result)
}

pub async fn issue_quote_revision(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    quote_id: i64,
    expires_at: Option<&str>,
) -> Result<Value, AppError> {
    let tx = db.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    let result = issue_quote_revision_in_transaction(&tx, org_id, user_id, quote_id, expires_at).await?;
    tx.commit().await?;
    Ok(result)
}

async fn issue_quote_revision_in_transaction(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    quote_id: i64,
    expires_at: Option<&str>,
) -> Result<Value, AppError> {
    let doc = find_by_id(db, org_id, quote_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if doc.get("kind").and_then(|v| v.as_str()) != Some("quote") {
        return Err(AppError::UnprocessableEntity(
            "Only quotations can be issued".to_string(),
        ));
    }
    if doc.get("quote_pricing_valid").and_then(Value::as_i64) != Some(1) {
        return Err(AppError::UnprocessableEntity("Review the saved quotation pricing mode before issuing.".into()));
    }
    if doc.get("archived_at").is_some_and(|v| !v.is_null()) {
        return Err(AppError::Conflict(
            "Restore this quotation before issuing.".to_string(),
        ));
    }
    if doc.get("is_latest_revision").and_then(Value::as_i64) == Some(0) {
        return Err(AppError::Conflict(
            "Only the latest quotation revision can be issued.".to_string(),
        ));
    }
    let current_status = doc
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("draft");
    if doc.get("issued_at").and_then(Value::as_str).is_some_and(|value| !value.trim().is_empty()) {
        if current_status == "open" {
            if let Some(requested) = expires_at.map(str::trim).filter(|value| !value.is_empty())
                && doc.get("quote_expires_at").and_then(Value::as_str) != Some(requested)
            {
                return Err(AppError::Conflict("This quotation has already been issued with a different expiry date.".to_string()));
            }
            // A retry after a lost response must not issue the revision or emit its event again.
            return Ok(doc);
        }
        return Err(AppError::Conflict(
            "This quotation revision has already been issued. Reopen it or create a revision.".to_string(),
        ));
    }
    if !matches!(
        current_status,
        "draft" | "open" | "pending_approval" | "changes_requested"
    ) {
        return Err(AppError::Conflict(format!(
            "Cannot issue quotation from status '{}'",
            current_status
        )));
    }

    let rates_only = doc.get("meta_json").and_then(Value::as_object)
        .and_then(|meta| meta.get("quote_pricing_mode")).and_then(Value::as_str) == Some("rates_only");
    validate_issuable_content(&doc, rates_only)?;
    if doc.get("recipient").and_then(Value::as_str).is_none_or(|value| value.trim().is_empty()) {
        return Err(AppError::UnprocessableEntity("Enter the customer name before issuing this quotation.".into()));
    }
    let issue_date = doc.get("issue_date").and_then(Value::as_str).filter(|value| !value.trim().is_empty())
        .ok_or_else(|| AppError::UnprocessableEntity("Enter an issue date before issuing this quotation.".into()))?;
    parse_doc_date(issue_date, "issue_date")?;
    if let Some(due_date) = doc.get("due_date").and_then(Value::as_str).filter(|value| !value.trim().is_empty()) {
        parse_doc_date(due_date, "due_date")?;
    }

    let family_id = doc
        .get("quote_family_id")
        .and_then(|v| v.as_i64())
        .filter(|&id| id > 0)
        .unwrap_or(quote_id);
    let rev_num = doc
        .get("revision_number")
        .and_then(|v| v.as_i64())
        .filter(|&r| r > 0)
        .unwrap_or(1);


    let reference = ensure_document_reference(db, org_id, quote_id, Some(user_id)).await?;
    let pdf_key = if doc.get("pdf_reference").and_then(Value::as_str) == Some(reference.as_str()) {
        doc.get("storage_key")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    } else {
        None
    };
    if pdf_key.is_none() {
        return Err(AppError::Conflict(
            "Generate and save the quotation PDF before issuing this revision.".to_string(),
        ));
    }


    // Supersede all prior non-draft revisions in this family
    db.execute(
        "UPDATE documents SET status = 'superseded', is_latest_revision = 0, updated_at = datetime('now') \
         WHERE org_id = ? AND quote_family_id = ? AND id != ? AND status != 'draft'",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(family_id),
            LibsqlValue::Integer(quote_id),
        ],
    )
    .await?;

    let valid_until = doc.get("due_date").and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty());
    if let Some(date) = valid_until {
        let expiry = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
            .map_err(|_| AppError::UnprocessableEntity("Enter a valid quotation validity date.".to_string()))?;
        let issued_on = chrono::NaiveDate::parse_from_str(issue_date, "%Y-%m-%d")
            .map_err(|_| AppError::UnprocessableEntity("Enter a valid issue date.".to_string()))?;
        if expiry < issued_on {
            return Err(AppError::UnprocessableEntity(
                "The quotation validity date cannot be before its issue date. Update it and regenerate the PDF before issuing.".to_string(),
            ));
        }
        if expiry < chrono::Utc::now().date_naive() {
            return Err(AppError::UnprocessableEntity(
                "The quotation validity date has passed. Update it and regenerate the PDF before issuing.".to_string(),
            ));
        }
    }
    if let Some(requested) = expires_at.map(str::trim).filter(|value| !value.is_empty())
        && Some(requested) != valid_until
    {
        return Err(AppError::Conflict("Set the quotation validity date before generating its PDF.".to_string()));
    }
    let clean_exp = valid_until.map(str::to_string);

    db.execute(
        "UPDATE documents \
         SET status = 'open', \
             quote_family_id = ?, \
             is_latest_revision = 1, \
             issued_at = COALESCE(issued_at, datetime('now')), \
             quote_expires_at = ?, \
             issued_pdf_storage_key = COALESCE(issued_pdf_storage_key, ?), \
             updated_at = datetime('now') \
         WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(family_id),
            clean_exp
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
            pdf_key.map(LibsqlValue::Text).unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(quote_id),
        ],
    )
    .await?;

    // Keep persistent portal share links aligned with the quote family
    db.execute(
        "UPDATE document_share_links SET quote_family_id = ? \
         WHERE org_id = ? AND entity_type = 'document' \
           AND (entity_id = ? OR quote_family_id = ? \
                OR entity_id IN (SELECT id FROM documents WHERE org_id = ? AND kind = 'quote' AND COALESCE(quote_family_id, id) = ?))",
        [
            LibsqlValue::Integer(family_id),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(quote_id),
            LibsqlValue::Integer(family_id),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(family_id),
        ],
    )
    .await?;

    record_quote_transition(
        db,
        org_id,
        quote_id,
        current_status,
        "open",
        "issue",
        Some(user_id),
        "",
        "",
    )
    .await?;

    emit_event(
        db,
        org_id,
        "quote.revision_issued",
        "documents",
        quote_id,
        Some(&json!({
            "quote_family_id": family_id,
            "revision_number": rev_num,
            "reference": reference,
        })),
        Some(user_id),
    )
    .await?;

    find_by_id_with_client(db, org_id, quote_id)
        .await?
        .ok_or(AppError::ResourceNotFound)
}

pub async fn reopen_quote_for_round(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    quote_id: i64,
    reason: Option<&str>,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let doc = find_by_id(&tx, org_id, quote_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if doc.get("kind").and_then(|v| v.as_str()) != Some("quote") {
        return Err(AppError::UnprocessableEntity(
            "Only quotations can be reopened".to_string(),
        ));
    }
    if doc.get("archived_at").is_some_and(|value| !value.is_null()) {
        return Err(AppError::Conflict("Restore this quotation before reopening it.".to_string()));
    }
    if doc.get("is_latest_revision").and_then(Value::as_i64) == Some(0) {
        return Err(AppError::Conflict("Only the latest quotation revision can be reopened.".to_string()));
    }
    if doc.get("issued_at").and_then(Value::as_str).is_none_or(|value| value.trim().is_empty()) {
        return Err(AppError::Conflict("Only an issued quotation can be reopened.".to_string()));
    }
    let current = doc
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("draft");
    if !matches!(current, "rejected" | "changes_requested") {
        return Err(AppError::Conflict(format!(
            "Only declined or changes-requested quotations can be reopened (current: '{}')",
            current
        )));
    }
    if let Some(date) = doc.get("quote_expires_at").and_then(Value::as_str).filter(|value| !value.trim().is_empty()).or_else(|| doc.get("due_date").and_then(Value::as_str).filter(|value| !value.trim().is_empty())) {
        let expired = chrono::DateTime::parse_from_rfc3339(date)
            .map(|value| value < chrono::Utc::now())
            .or_else(|_| chrono::NaiveDateTime::parse_from_str(date, "%Y-%m-%d %H:%M:%S").map(|value| value < chrono::Utc::now().naive_utc()))
            .or_else(|_| chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").map(|value| value < chrono::Utc::now().date_naive()))
            .unwrap_or(true);
        if expired {
            return Err(AppError::Conflict("This quotation has expired. Create a revision to change its validity date.".to_string()));
        }
    }
    let rev_num = doc
        .get("revision_number")
        .and_then(|v| v.as_i64())
        .unwrap_or(1);

    tx.execute(
        "UPDATE documents SET status = 'open', issued_at = COALESCE(issued_at, datetime('now')), updated_at = datetime('now') \
         WHERE org_id = ? AND id = ?",
        [LibsqlValue::Integer(org_id), LibsqlValue::Integer(quote_id)],
    )
    .await?;
    record_quote_transition(
        &tx,
        org_id,
        quote_id,
        current,
        "open",
        "reopen",
        Some(user_id),
        "",
        reason.unwrap_or("").trim(),
    )
    .await?;

    let note = match reason.map(str::trim).filter(|s| !s.is_empty()) {
        Some(r) => format!(
            "Quotation reopened for approval round (Rev {}): {}",
            rev_num, r
        ),
        None => format!("Quotation reopened for approval round (Rev {})", rev_num),
    };
    tx.execute(
        "INSERT INTO document_follow_ups (org_id, document_id, channel, note, created_by_user_id) \
         VALUES (?, ?, 'internal', ?, ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(quote_id),
            LibsqlValue::Text(note),
            LibsqlValue::Integer(user_id),
        ],
    )
    .await?;

    emit_event(
        &tx,
        org_id,
        "quote.reopened",
        "documents",
        quote_id,
        Some(&json!({
            "from_status": current,
            "revision_number": rev_num,
            "reason": reason.unwrap_or("").trim(),
        })),
        Some(user_id),
    )
    .await?;

    tx.commit().await?;
    find_by_id_with_client(db, org_id, quote_id)
        .await?
        .ok_or(AppError::ResourceNotFound)
}

pub async fn list_quote_revisions(
    db: &Connection,
    org_id: i64,
    quote_id: i64,
) -> Result<Value, AppError> {
    let doc = find_by_id(db, org_id, quote_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if doc.get("kind").and_then(|v| v.as_str()) != Some("quote") {
        return Err(AppError::UnprocessableEntity(
            "Revisions are only available for quotations".to_string(),
        ));
    }
    let family_id = doc
        .get("quote_family_id")
        .and_then(|v| v.as_i64())
        .filter(|&id| id > 0)
        .unwrap_or(quote_id);

    let mut rows = db
        .query(
            &format!("SELECT *, ({QUOTE_PRICING_VALID_SQL}) AS quote_pricing_valid FROM documents \
             WHERE org_id = ? AND kind = 'quote' AND (quote_family_id = ? OR id = ?) \
             ORDER BY revision_number DESC, id DESC"),
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(family_id),
                LibsqlValue::Integer(family_id),
            ],
        )
        .await?;
    let mut revisions = Vec::new();
    let mut rev_ids = Vec::new();
    while let Some(r) = rows.next().await? {
        let j = row_to_json(&r)?;
        if let Some(rid) = j.get("id").and_then(|v| v.as_i64()) {
            rev_ids.push(rid);
        }
        revisions.push(j);
    }

    let mut responses = Vec::new();
    let mut transitions = Vec::new();
    let mut internal_approvals = Vec::new();
    if !rev_ids.is_empty() {
        let placeholders = vec!["?"; rev_ids.len()].join(", ");
        let sql = format!(
            "SELECT qr.id, qr.document_id, qr.revision_number, qr.approval_round, qr.decision, qr.responder_name, \
             qr.responder_email, qr.reason, qr.receipt_number, qr.otp_verified, qr.responded_at, \
             COALESCE(qr.decision_source, 'portal') AS decision_source, \
             qr.recorded_by_user_id, u.display_name AS recorded_by_name, qr.evidence_attachment_id \
             FROM quote_responses qr \
             LEFT JOIN users u ON u.id = qr.recorded_by_user_id \
             WHERE qr.org_id = ? AND qr.document_id IN ({placeholders}) \
             ORDER BY qr.id DESC LIMIT 100"
        );
        let mut args = Vec::with_capacity(1 + rev_ids.len());
        args.push(LibsqlValue::Integer(org_id));
        for rid in &rev_ids {
            args.push(LibsqlValue::Integer(*rid));
        }
        let mut resp_rows = db.query(&sql, args.clone()).await?;
        while let Some(rr) = resp_rows.next().await? {
            responses.push(row_to_json(&rr)?);
        }

        let trans_sql = format!(
            "SELECT id, document_id, from_status, to_status, transition_kind, actor_user_id, actor_name, reason, created_at \
             FROM quote_status_transitions \
             WHERE org_id = ? AND document_id IN ({placeholders}) \
             ORDER BY id DESC LIMIT 150"
        );
        let mut tr_rows = db.query(&trans_sql, args.clone()).await?;
        while let Some(tr) = tr_rows.next().await? {
            transitions.push(row_to_json(&tr)?);
        }

        let app_sql = format!(
            "SELECT ia.id, ia.document_id, ia.revision_number, ia.decision, ia.approver_user_id, \
             u.display_name AS approver_name, ia.required_role, ia.note, ia.created_at, ia.invalidated_at, ia.invalidated_by_user_id \
             FROM quote_internal_approvals ia \
             LEFT JOIN users u ON u.id = ia.approver_user_id \
             WHERE ia.org_id = ? AND ia.document_id IN ({placeholders}) \
             ORDER BY ia.id DESC LIMIT 50"
        );
        let mut ap_rows = db.query(&app_sql, args).await?;
        while let Some(ar) = ap_rows.next().await? {
            internal_approvals.push(row_to_json(&ar)?);
        }
    }

    Ok(json!({
        "quote_family_id": family_id,
        "revisions": revisions,
        "responses": responses,
        "transitions": transitions,
        "internal_approvals": internal_approvals,
    }))
}

pub async fn compare_quote_revisions(
    db: &Connection,
    org_id: i64,
    quote_id: i64,
    from_rev: i64,
    to_rev: i64,
) -> Result<Value, AppError> {
    let data = list_quote_revisions(db, org_id, quote_id).await?;
    let revs = data
        .get("revisions")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let find_rev = |target: i64| -> Option<Value> {
        revs.iter()
            .find(|r| r.get("revision_number").and_then(|v| v.as_i64()) == Some(target))
            .cloned()
    };

    let from_doc = find_rev(from_rev).ok_or(AppError::ResourceNotFound)?;
    let to_doc = find_rev(to_rev).ok_or(AppError::ResourceNotFound)?;
    if [&from_doc, &to_doc].iter().any(|doc| doc.get("quote_pricing_valid").and_then(Value::as_i64) != Some(1)) {
        return Err(AppError::UnprocessableEntity("Review the saved quotation pricing mode before comparing revisions.".into()));
    }

    let extract_items = |doc: &Value| -> Vec<Value> {
        let value = match doc.get("items_json") {
            Some(Value::String(raw)) => serde_json::from_str::<Value>(raw).unwrap_or(Value::Null),
            Some(value) => value.clone(),
            None => Value::Null,
        };
        match value {
            Value::Array(items) => items,
            Value::Object(mut root) => {
                let additional = root.remove("additionalTables").or_else(|| root.remove("additional_tables"));
                let mut sections = vec![Value::Object(root)];
                if let Some(Value::Array(tables)) = additional {
                    sections.extend(tables.into_iter().filter(Value::is_object));
                }
                sections
            }
            _ => Vec::new(),
        }
    };

    let from_items = extract_items(&from_doc);
    let to_items = extract_items(&to_doc);
    let mut item_diffs = Vec::new();
    let max_len = from_items.len().max(to_items.len());
    for idx in 0..max_len {
        let a = from_items.get(idx);
        let b = to_items.get(idx);
        let change = match (a, b) {
            (None, Some(_)) => "added",
            (Some(_), None) => "removed",
            (Some(av), Some(bv)) if av != bv => "modified",
            _ => "unchanged",
        };
        item_diffs.push(json!({
            "index": idx,
            "change": change,
            "from": a,
            "to": b,
        }));
    }

    let delta = |key: &str| from_doc.get(key).and_then(Value::as_i64)
        .zip(to_doc.get(key).and_then(Value::as_i64))
        .and_then(|(from, to)| to.checked_sub(from))
        .filter(|difference| difference.unsigned_abs() <= 9_007_199_254_740_991);
    let currency = |doc: &Value| doc.get("currency").and_then(Value::as_str).and_then(|value| normalize_currency(Some(value)));
    let from_currency = currency(&from_doc);
    let to_currency = currency(&to_doc);
    let rates_only = |doc: &Value| doc.get("meta_json").and_then(Value::as_object).and_then(|meta| meta.get("quote_pricing_mode")).and_then(Value::as_str) == Some("rates_only");
    let same_currency = from_currency.is_some() && from_currency == to_currency;
    let no_fixed_total = rates_only(&from_doc) || rates_only(&to_doc);
    let subtotal = delta("subtotal_minor");
    let tax = delta("tax_amount_minor");
    let total = delta("total_minor");
    let has_financials = subtotal.is_some() && tax.is_some() && total.is_some();
    let comparable = same_currency && !no_fixed_total && has_financials;
    // Prices in different currencies or incomplete financial snapshots cannot be subtracted.
    let subtotal_delta_minor = if comparable { subtotal } else { None };
    let tax_delta_minor = if comparable { tax } else { None };
    let total_delta_minor = if comparable { total } else { None };

    Ok(json!({
        "from_revision": from_rev,
        "to_revision": to_rev,
        "from_document": from_doc,
        "to_document": to_doc,
        "currency": if comparable { from_currency } else { None },
        "financial_delta_reason": if no_fixed_total { Some("rates_only") } else if !same_currency { Some("currency") } else if !has_financials { Some("missing_financials") } else { None },
        "subtotal_delta_minor": subtotal_delta_minor,
        "tax_delta_minor": tax_delta_minor,
        "total_delta_minor": total_delta_minor,
        "items": item_diffs,
    }))
}

pub async fn get_quote_analytics(db: &Connection, org_id: i64) -> Result<Value, AppError> {
    // All analytics and the pricing-mode check must see the same revision snapshot.
    let transaction = db.transaction().await?;
    let db: &Connection = &transaction;
    ensure_quote_report_data(db, org_id, true).await?;
    let mut rows = db
        .query(
            "SELECT \
                COUNT(DISTINCT COALESCE(quote_family_id, id)) AS total_families, \
                COALESCE(SUM(CASE WHEN is_latest_revision = 1 AND status = 'draft' THEN 1 ELSE 0 END), 0) AS draft_count, \
                COALESCE(SUM(CASE WHEN is_latest_revision = 1 AND status = 'open' AND issued_at IS NOT NULL AND trim(issued_at) != '' THEN 1 ELSE 0 END), 0) AS awaiting_response_count, \
                COALESCE(SUM(CASE WHEN is_latest_revision = 1 AND status = 'changes_requested' THEN 1 ELSE 0 END), 0) AS changes_requested_count, \
                COALESCE(SUM(CASE WHEN is_latest_revision = 1 AND status = 'approved' THEN 1 ELSE 0 END), 0) AS approved_count, \
                COALESCE(SUM(CASE WHEN is_latest_revision = 1 AND status = 'rejected' THEN 1 ELSE 0 END), 0) AS declined_count, \
                COALESCE(SUM(CASE WHEN is_latest_revision = 1 AND status = 'expired' THEN 1 ELSE 0 END), 0) AS expired_count, \
                COALESCE(AVG(CASE WHEN is_latest_revision = 1 THEN revision_number END), 0.0) AS avg_revisions \
             FROM documents \
             WHERE org_id = ? AND kind = 'quote' AND archived_at IS NULL",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let summary = rows.next().await?.ok_or_else(|| AppError::Internal("Quotation analytics returned no summary".into()))?;
    let total_families = summary.get::<i64>(0)?;
    let draft_count = summary.get::<i64>(1)?;
    let awaiting_count = summary.get::<i64>(2)?;
    let changes_requested_count = summary.get::<i64>(3)?;
    let approved_count = summary.get::<i64>(4)?;
    let declined_count = summary.get::<i64>(5)?;
    let expired_count = summary.get::<i64>(6)?;
    let avg_revisions = summary.get::<f64>(7)?;
    while rows.next().await?.is_some() {}
    drop(rows);

    let mut conv_rows = db
        .query(
            "SELECT COUNT(DISTINCT COALESCE(q.quote_family_id, q.id)) \
             FROM documents i JOIN documents q ON q.org_id = i.org_id AND q.kind = 'quote' \
               AND q.id = CASE WHEN json_valid(i.meta_json) THEN COALESCE(json_extract(i.meta_json, '$.source_quote_id'), json_extract(i.meta_json, '$.source_rates_quote_id')) END \
             WHERE i.org_id = ? AND i.kind = 'invoice' AND i.archived_at IS NULL AND i.status != 'void'",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let converted_count = conv_rows.next().await?.ok_or_else(|| AppError::Internal("Quotation conversion analytics returned no row".into()))?.get::<i64>(0)?;
    while conv_rows.next().await?.is_some() {}
    drop(conv_rows);

    let mut round_rows = db
        .query(
            "SELECT COUNT(*), COUNT(DISTINCT COALESCE(q.quote_family_id, q.id)) \
             FROM quote_responses r JOIN documents q ON q.org_id = r.org_id AND q.id = r.document_id AND q.kind = 'quote' \
             WHERE r.org_id = ? AND EXISTS (SELECT 1 FROM documents latest WHERE latest.org_id = q.org_id AND latest.kind = 'quote' AND latest.is_latest_revision = 1 AND latest.archived_at IS NULL AND COALESCE(latest.quote_family_id, latest.id) = COALESCE(q.quote_family_id, q.id))",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let round_row = round_rows.next().await?.ok_or_else(|| AppError::Internal("Quotation response analytics returned no row".into()))?;
    let (total_responses, responded_docs) = (round_row.get::<i64>(0)?, round_row.get::<i64>(1)?);
    while round_rows.next().await?.is_some() {}
    drop(round_rows);
    let avg_approval_rounds = if responded_docs > 0 {
        total_responses as f64 / responded_docs as f64
    } else {
        0.0
    };

    let decided = approved_count + declined_count;
    let win_rate_percent = if decided > 0 {
        ((approved_count as f64 / decided as f64) * 1000.0).round() / 10.0
    } else {
        0.0
    };

    let mut currency_rows = db
        .query(
            "SELECT COALESCE(NULLIF(currency, ''), 'UNKNOWN') AS currency, \
                    COALESCE(SUM(CASE WHEN status = 'approved' AND CASE WHEN json_valid(meta_json) THEN COALESCE(json_extract(meta_json, '$.quote_pricing_mode'), '') != 'rates_only' ELSE 1 END THEN total_minor ELSE 0 END), 0) AS approved_minor, \
                    COALESCE(SUM(CASE WHEN status IN ('open', 'pending_approval', 'changes_requested') AND CASE WHEN json_valid(meta_json) THEN COALESCE(json_extract(meta_json, '$.quote_pricing_mode'), '') != 'rates_only' ELSE 1 END THEN total_minor ELSE 0 END), 0) AS pipeline_minor \
             FROM documents \
             WHERE org_id = ? AND kind = 'quote' AND is_latest_revision = 1 AND archived_at IS NULL \
             GROUP BY COALESCE(NULLIF(currency, ''), 'UNKNOWN')",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let mut by_currency = Vec::new();
    while let Some(cr) = currency_rows.next().await? {
        by_currency.push(row_to_json(&cr)?);
    }
    drop(currency_rows);

    let follow_up_today = crate::db::customer_accounts::org_today(db, org_id).await?;
    let mut pipe_rows = db.query(
        "SELECT \
            COALESCE(SUM(CASE WHEN status = 'withdrawn' THEN 1 ELSE 0 END), 0), \
            COALESCE(SUM(CASE WHEN COALESCE(commercial_stage, '') = 'under_negotiation' THEN 1 ELSE 0 END), 0), \
            COALESCE(SUM(CASE WHEN COALESCE(commercial_stage, '') = 'on_hold' THEN 1 ELSE 0 END), 0), \
            COALESCE(SUM(CASE WHEN COALESCE(commercial_stage, '') = 'closed_lost' OR status IN ('rejected', 'withdrawn') THEN 1 ELSE 0 END), 0), \
            COALESCE(SUM(CASE WHEN status IN ('open', 'pending_approval', 'changes_requested') AND next_follow_up_at IS NOT NULL AND next_follow_up_at != '' AND substr(next_follow_up_at, 1, 10) < ? THEN 1 ELSE 0 END), 0), \
            COALESCE(SUM(CASE WHEN status IN ('open', 'changes_requested') AND issued_at IS NOT NULL AND trim(issued_at) != '' AND quote_expires_at IS NOT NULL AND quote_expires_at != '' AND date(substr(quote_expires_at, 1, 10)) BETWEEN date('now') AND date('now', '+3 days') THEN 1 ELSE 0 END), 0) \
         FROM documents WHERE org_id = ? AND kind = 'quote' AND is_latest_revision = 1 AND archived_at IS NULL",
        [LibsqlValue::Text(follow_up_today), LibsqlValue::Integer(org_id)],
    ).await?;
    let pipeline = pipe_rows.next().await?.ok_or_else(|| AppError::Internal("Quotation pipeline analytics returned no row".into()))?;
    let withdrawn_count = pipeline.get::<i64>(0)?;
    let under_negotiation_count = pipeline.get::<i64>(1)?;
    let on_hold_count = pipeline.get::<i64>(2)?;
    let closed_lost_count = pipeline.get::<i64>(3)?;
    let overdue_follow_ups_count = pipeline.get::<i64>(4)?;
    let expiring_soon_count = pipeline.get::<i64>(5)?;
    while pipe_rows.next().await?.is_some() {}
    drop(pipe_rows);

    let mut src_rows = db.query(
        "SELECT COALESCE(r.decision_source, 'portal') AS source, COUNT(*) AS count FROM quote_responses r JOIN documents q ON q.org_id = r.org_id AND q.id = r.document_id AND q.kind = 'quote' WHERE r.org_id = ? AND EXISTS (SELECT 1 FROM documents latest WHERE latest.org_id = q.org_id AND latest.kind = 'quote' AND latest.is_latest_revision = 1 AND latest.archived_at IS NULL AND COALESCE(latest.quote_family_id, latest.id) = COALESCE(q.quote_family_id, q.id)) GROUP BY COALESCE(r.decision_source, 'portal')",
        [LibsqlValue::Integer(org_id)],
    ).await?;
    let mut by_decision_source = Vec::new();
    while let Some(row) = src_rows.next().await? {
        by_decision_source.push(row_to_json(&row)?);
    }
    drop(src_rows);

    let result = json!({
        "total_quotations": total_families,
        "draft_count": draft_count,
        "awaiting_response_count": awaiting_count,
        "changes_requested_count": changes_requested_count,
        "approved_count": approved_count,
        "declined_count": declined_count,
        "expired_count": expired_count,
        "withdrawn_count": withdrawn_count,
        "under_negotiation_count": under_negotiation_count,
        "on_hold_count": on_hold_count,
        "closed_lost_count": closed_lost_count,
        "overdue_follow_ups_count": overdue_follow_ups_count,
        "expiring_soon_count": expiring_soon_count,
        "converted_count": converted_count,
        "win_rate_percent": win_rate_percent,
        "avg_revisions": (avg_revisions * 100.0).round() / 100.0,
        "avg_approval_rounds": (avg_approval_rounds * 100.0).round() / 100.0,
        "total_customer_responses": total_responses,
        "by_currency": by_currency,
        "by_decision_source": by_decision_source,
    });
    transaction.commit().await?;
    Ok(result)
}

#[allow(clippy::too_many_arguments)]
async fn record_quote_transition(
    db: &Connection,
    org_id: i64,
    document_id: i64,
    from_status: &str,
    to_status: &str,
    transition_kind: &str,
    actor_user_id: Option<i64>,
    actor_name: &str,
    reason: &str,
) -> Result<(), AppError> {
    db
        .execute(
            "INSERT INTO quote_status_transitions \
             (org_id, document_id, from_status, to_status, transition_kind, actor_user_id, actor_name, reason) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(document_id),
                LibsqlValue::Text(from_status.to_string()),
                LibsqlValue::Text(to_status.to_string()),
                LibsqlValue::Text(transition_kind.to_string()),
                actor_user_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(actor_name.to_string()),
                LibsqlValue::Text(reason.to_string()),
            ],
        )
        .await?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuoteApprovalPolicy {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub threshold_minor: i64,
    #[serde(default = "default_approval_role")]
    pub required_role: String,
}

fn default_approval_role() -> String {
    "admin".to_string()
}

impl Default for QuoteApprovalPolicy {
    fn default() -> Self {
        Self {
            enabled: false,
            threshold_minor: 0,
            required_role: default_approval_role(),
        }
    }
}

fn role_satisfies_approval(user_role: &str, required_role: &str) -> bool {
    let r = user_role.trim().to_ascii_lowercase();
    match required_role.trim().to_ascii_lowercase().as_str() {
        "owner" => r == "owner",
        _ => matches!(r.as_str(), "owner" | "admin"),
    }
}

pub async fn get_quote_approval_policy(
    db: &Connection,
    org_id: i64,
) -> Result<QuoteApprovalPolicy, AppError> {
    let mut rows = db
        .query(
            "SELECT meta_json FROM orgs WHERE id = ? LIMIT 1",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let Some(r) = rows.next().await? else {
        return Ok(QuoteApprovalPolicy::default());
    };
    let meta_str = r.get::<String>(0).unwrap_or_else(|_| "{}".to_string());
    let meta: Value = serde_json::from_str(&meta_str).unwrap_or_else(|_| json!({}));
    let policy = meta
        .get("quote_approval_policy")
        .and_then(|v| serde_json::from_value::<QuoteApprovalPolicy>(v.clone()).ok())
        .unwrap_or_default();
    Ok(policy)
}

pub async fn update_quote_approval_policy(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    policy: QuoteApprovalPolicy,
) -> Result<QuoteApprovalPolicy, AppError> {
    let req_role = match policy.required_role.trim().to_ascii_lowercase().as_str() {
        "owner" => "owner".to_string(),
        _ => "admin".to_string(),
    };
    let clean = QuoteApprovalPolicy {
        enabled: policy.enabled,
        threshold_minor: policy.threshold_minor.max(0),
        required_role: req_role,
    };
    let mut rows = db
        .query(
            "SELECT meta_json FROM orgs WHERE id = ? LIMIT 1",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let Some(r) = rows.next().await? else {
        return Err(AppError::ResourceNotFound);
    };
    let meta_str = r.get::<String>(0).unwrap_or_else(|_| "{}".to_string());
    let mut meta: serde_json::Map<String, Value> =
        serde_json::from_str(&meta_str).unwrap_or_default();
    meta.insert(
        "quote_approval_policy".to_string(),
        serde_json::to_value(&clean).unwrap_or_else(|_| json!({})),
    );
    db.execute(
        "UPDATE orgs SET meta_json = ?, updated_at = datetime('now') WHERE id = ?",
        [
            LibsqlValue::Text(Value::Object(meta).to_string()),
            LibsqlValue::Integer(org_id),
        ],
    )
    .await?;
    let _ = emit_event(
        db,
        org_id,
        "quote.approval_policy_updated",
        "orgs",
        org_id,
        Some(&json!({
            "enabled": clean.enabled,
            "threshold_minor": clean.threshold_minor,
            "required_role": clean.required_role
        })),
        Some(user_id),
    )
    .await;
    Ok(clean)
}

pub async fn issue_quote_revision_with_role(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    user_role: &str,
    quote_id: i64,
    expires_at: Option<&str>,
    checked_pdf_key: Option<&str>,
) -> Result<Value, AppError> {
    let tx = db.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    let document = find_by_id(&tx, org_id, quote_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if document.get("kind").and_then(Value::as_str) != Some("quote") {
        return Err(AppError::UnprocessableEntity("Only quotations can be issued".to_string()));
    }
    if document.get("archived_at").is_some_and(|value| !value.is_null()) {
        return Err(AppError::Conflict("Restore this quotation before issuing.".to_string()));
    }
    if document.get("issued_at").and_then(Value::as_str).is_some_and(|value| !value.trim().is_empty()) {
        let result = issue_quote_revision_in_transaction(&tx, org_id, user_id, quote_id, expires_at).await?;
        tx.commit().await?;
        return Ok(result);
    }
    if document.get("storage_key").and_then(Value::as_str).filter(|value| !value.trim().is_empty()) != checked_pdf_key {
        return Err(AppError::Conflict("The saved PDF changed while issuing. Reload and try again.".to_string()));
    }
    if document.get("storage_key").and_then(Value::as_str).is_none_or(|value| value.trim().is_empty())
        || document.get("reference").and_then(Value::as_str).is_none_or(|value| value.trim().is_empty())
        || document.get("pdf_reference").and_then(Value::as_str) != document.get("reference").and_then(Value::as_str)
    {
        return Err(AppError::Conflict("Generate and save the quotation PDF before issuing this revision.".to_string()));
    }
    let policy = get_quote_approval_policy(&tx, org_id).await?;
    if policy.enabled {
        let doc = document;
        let total_minor = doc.get("total_minor").and_then(Value::as_i64)
            .ok_or_else(|| AppError::UnprocessableEntity("Review the saved quotation total before issuing.".into()))?;
        let doc_currency = normalize_currency(doc.get("currency").and_then(Value::as_str))
            .ok_or_else(|| AppError::UnprocessableEntity("Review the saved quotation currency before issuing.".into()))?;
        // Read the raw JSON: row_to_json intentionally replaces invalid JSON with an
        // empty object, which cannot be used to decide whether a quote has a fixed value.
        let mut meta_rows = tx.query(
            "SELECT meta_json FROM documents WHERE org_id = ? AND id = ?",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(quote_id)],
        ).await?;
        let raw_meta = meta_rows.next().await?
            .and_then(|row| row.get::<String>(0).ok())
            .ok_or_else(|| AppError::UnprocessableEntity("Review the saved quotation pricing mode before issuing.".into()))?;
        while meta_rows.next().await?.is_some() {}
        drop(meta_rows);
        let metadata: Value = serde_json::from_str(&raw_meta)
            .map_err(|_| AppError::UnprocessableEntity("Review the saved quotation pricing mode before issuing.".into()))?;
        let meta = metadata.as_object()
            .ok_or_else(|| AppError::UnprocessableEntity("Review the saved quotation pricing mode before issuing.".into()))?;
        let rates_only = match meta.get("quote_pricing_mode") {
            None | Some(Value::Null) => false,
            Some(Value::String(mode)) if mode == "priced" => false,
            Some(Value::String(mode)) if mode == "rates_only" => true,
            _ => return Err(AppError::UnprocessableEntity("Review the saved quotation pricing mode before issuing.".into())),
        };
        let mut org_rows = tx
            .query(
                "SELECT currency FROM orgs WHERE id = ?",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        let org_currency_value = org_rows.next().await?.and_then(|r| r.get::<String>(0).ok());
        while org_rows.next().await?.is_some() {}
        drop(org_rows);
        let org_currency = normalize_currency(org_currency_value.as_deref())
            .ok_or_else(|| AppError::UnprocessableEntity("Review the organization currency before issuing this quotation.".into()))?;
        let rev_num = doc
            .get("revision_number")
            .and_then(|v| v.as_i64())
            .unwrap_or(1);
        let cross_currency = doc_currency != org_currency;
        // A rates-only quote has no fixed contract value, so a threshold alone
        // cannot establish that it is below the approval limit.
        if rates_only || cross_currency || total_minor >= policy.threshold_minor {
            let mut app_rows = tx
                .query(
                    "SELECT decision FROM quote_internal_approvals \
                     WHERE org_id = ? AND document_id = ? AND revision_number = ? AND invalidated_at IS NULL \
                     ORDER BY id DESC LIMIT 1",
                    [
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(quote_id),
                        LibsqlValue::Integer(rev_num),
                    ],
                )
                .await?;
            let has_approval = match app_rows.next().await? {
                Some(row) => row.get::<String>(0)? == "approved",
                None => false,
            };
            while app_rows.next().await?.is_some() {}
            drop(app_rows);
            if !has_approval {
                if role_satisfies_approval(user_role, &policy.required_role) {
                    tx.execute(
                        "INSERT INTO quote_internal_approvals \
                         (org_id, document_id, revision_number, decision, approver_user_id, required_role, note) \
                         VALUES (?, ?, ?, 'approved', ?, ?, 'Approved upon issuance')",
                        [
                            LibsqlValue::Integer(org_id),
                            LibsqlValue::Integer(quote_id),
                            LibsqlValue::Integer(rev_num),
                            LibsqlValue::Integer(user_id),
                            LibsqlValue::Text(policy.required_role.clone()),
                        ],
                    )
                    .await?;
                } else {
                    return Err(AppError::Conflict(format!(
                        "Internal approval by '{}' is required before issuing this quotation.",
                        policy.required_role
                    )));
                }
            }
        }
    }
    let result = issue_quote_revision_in_transaction(&tx, org_id, user_id, quote_id, expires_at).await?;
    tx.commit().await?;
    Ok(result)
}

pub async fn internal_decide_quote(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    user_role: &str,
    quote_id: i64,
    decision: &str,
    note: Option<&str>,
) -> Result<Value, AppError> {
    let policy = get_quote_approval_policy(db, org_id).await?;
    if !role_satisfies_approval(user_role, &policy.required_role) {
        return Err(AppError::Forbidden);
    }
    let clean_dec = match decision.trim().to_ascii_lowercase().as_str() {
        "approved" => "approved",
        "rejected" => "rejected",
        _ => {
            return Err(AppError::UnprocessableEntity(
                "Internal decision must be 'approved' or 'rejected'".to_string(),
            ));
        }
    };
    let doc = find_by_id(db, org_id, quote_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if doc.get("kind").and_then(|v| v.as_str()) != Some("quote") {
        return Err(AppError::UnprocessableEntity(
            "Only quotations support internal approval".to_string(),
        ));
    }
    if doc.get("quote_pricing_valid").and_then(Value::as_i64) != Some(1) {
        return Err(AppError::UnprocessableEntity("Review the saved quotation pricing mode before recording a decision.".into()));
    }
    if doc.get("archived_at").is_some_and(|value| !value.is_null())
        || doc.get("issued_at").and_then(Value::as_str).is_some_and(|value| !value.trim().is_empty())
        || doc.get("is_latest_revision").and_then(Value::as_i64) == Some(0)
        || !matches!(doc.get("status").and_then(Value::as_str), Some("draft" | "pending_approval"))
    {
        return Err(AppError::Conflict(
            "Internal approval is only available for an active, unissued quotation.".to_string(),
        ));
    }
    let rev_num = doc
        .get("revision_number")
        .and_then(|v| v.as_i64())
        .unwrap_or(1);
    let clean_note = note.unwrap_or("").trim();
    db.execute(
        "INSERT INTO quote_internal_approvals \
         (org_id, document_id, revision_number, decision, approver_user_id, required_role, note) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(quote_id),
            LibsqlValue::Integer(rev_num),
            LibsqlValue::Text(clean_dec.to_string()),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text(policy.required_role),
            LibsqlValue::Text(clean_note.to_string()),
        ],
    )
    .await?;
    if clean_dec == "rejected" {
        let current_status = doc
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("draft");
        if current_status == "pending_approval" {
            record_quote_transition(
                db,
                org_id,
                quote_id,
                current_status,
                "draft",
                "internal_approval",
                Some(user_id),
                "",
                clean_note,
            )
            .await?;
            db.execute(
                "UPDATE documents SET status = 'draft', updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE org_id = ? AND id = ?",
                [LibsqlValue::Integer(org_id), LibsqlValue::Integer(quote_id)],
            )
            .await?;
        }
    }
    emit_event(
        db,
        org_id,
        if clean_dec == "approved" {
            "quote.internal_approved"
        } else {
            "quote.internal_rejected"
        },
        "documents",
        quote_id,
        Some(&json!({ "revision_number": rev_num, "note": clean_note })),
        Some(user_id),
    )
    .await?;
    find_by_id_with_client(db, org_id, quote_id)
        .await?
        .ok_or(AppError::ResourceNotFound)
}

pub async fn withdraw_quote(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    quote_id: i64,
    reason: Option<&str>,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let doc = find_by_id(&tx, org_id, quote_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if doc.get("kind").and_then(|v| v.as_str()) != Some("quote") {
        return Err(AppError::UnprocessableEntity(
            "Only quotations can be withdrawn".to_string(),
        ));
    }
    if doc.get("archived_at").is_some_and(|v| !v.is_null()) {
        return Err(AppError::Conflict(
            "Restore this quotation before withdrawing.".to_string(),
        ));
    }
    let current = doc
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("draft");
    if matches!(current, "approved" | "superseded" | "withdrawn") {
        return Err(AppError::Conflict(format!(
            "Cannot withdraw quotation in status '{}'",
            current
        )));
    }
    let clean_reason = reason.unwrap_or("").trim();
    tx.execute(
        "UPDATE documents \
         SET status = 'withdrawn', commercial_stage = 'closed_lost', \
             withdrawn_at = datetime('now'), withdrawn_reason = ?, updated_at = datetime('now') \
         WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Text(clean_reason.to_string()),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(quote_id),
        ],
    )
    .await?;
    let _ = record_quote_transition(
        &tx,
        org_id,
        quote_id,
        current,
        "withdrawn",
        "withdraw",
        Some(user_id),
        "",
        clean_reason,
    )
    .await;
    emit_event(
        &tx,
        org_id,
        "quote.withdrawn",
        "documents",
        quote_id,
        Some(&json!({ "from_status": current, "reason": clean_reason })),
        Some(user_id),
    )
    .await?;
    tx.commit().await?;
    find_by_id_with_client(db, org_id, quote_id)
        .await?
        .ok_or(AppError::ResourceNotFound)
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ManualQuoteDecisionPayload {
    pub decision: String,
    pub decision_source: String,
    #[serde(default)]
    pub responder_name: String,
    #[serde(default)]
    pub responder_email: String,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub evidence_attachment_id: Option<i64>,
}

pub async fn record_manual_quote_decision(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    quote_id: i64,
    payload: ManualQuoteDecisionPayload,
) -> Result<Value, AppError> {
    let decision = match payload.decision.trim().to_ascii_lowercase().as_str() {
        "accepted" | "approved" => "accepted",
        "rejected" | "declined" => "rejected",
        "changes_requested" => "changes_requested",
        _ => {
            return Err(AppError::UnprocessableEntity(
                "decision must be 'accepted', 'rejected', or 'changes_requested'".to_string(),
            ));
        }
    };
    let source = match payload.decision_source.trim().to_ascii_lowercase().as_str() {
        "whatsapp" | "email" | "phone" | "signed_document" | "purchase_order" | "in_person" => {
            payload.decision_source.trim().to_ascii_lowercase()
        }
        _ => {
            return Err(AppError::UnprocessableEntity(
                "decision_source must be whatsapp, email, phone, signed_document, purchase_order, or in_person".to_string(),
            ));
        }
    };
    let responder_name = payload.responder_name.trim();
    if responder_name.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Customer contact name is required".to_string(),
        ));
    }

    // Caller owns the transaction so the decision and its replay record commit together.
    let doc = find_by_id(db, org_id, quote_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if doc.get("kind").and_then(|v| v.as_str()) != Some("quote") {
        return Err(AppError::UnprocessableEntity(
            "Manual customer decisions apply only to quotations".to_string(),
        ));
    }
    if doc.get("quote_pricing_valid").and_then(Value::as_i64) != Some(1) {
        return Err(AppError::UnprocessableEntity("Review the saved quotation pricing mode before recording a decision.".into()));
    }
    if doc.get("archived_at").is_some_and(|v| !v.is_null()) {
        return Err(AppError::Conflict(
            "Restore this quotation before recording a customer decision.".to_string(),
        ));
    }
    let current = doc
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("draft");
    if !matches!(current, "open" | "pending_approval" | "changes_requested") {
        return Err(AppError::Conflict(format!(
            "Cannot record a customer decision when quotation status is '{}'",
            current
        )));
    }
    if doc.get("issued_at").and_then(Value::as_str).is_none_or(|value| value.trim().is_empty()) {
        return Err(AppError::Conflict(
            "Issue the quotation before recording a customer decision.".to_string(),
        ));
    }
    if let Some(att_id) = payload.evidence_attachment_id {
        let mut att_rows = db
            .query(
                "SELECT id FROM attachments WHERE org_id = ? AND id = ? LIMIT 1",
                [LibsqlValue::Integer(org_id), LibsqlValue::Integer(att_id)],
            )
            .await?;
        if att_rows.next().await?.is_none() {
            return Err(AppError::UnprocessableEntity(
                "Evidence attachment was not found in this organization".to_string(),
            ));
        }
        while att_rows.next().await?.is_some() {}
    }

    let rev_num = doc
        .get("revision_number")
        .and_then(|v| v.as_i64())
        .unwrap_or(1);
    let reference = doc
        .get("reference")
        .and_then(|v| v.as_str())
        .unwrap_or("QUOTE");
    let mut round_rows = db
        .query(
            "SELECT COUNT(*) FROM quote_responses WHERE org_id = ? AND document_id = ?",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(quote_id)],
        )
        .await?;
    let approval_round = round_rows.next().await?
        .ok_or_else(|| AppError::Internal("Could not count quotation responses.".into()))?
        .get::<i64>(0)?
        .checked_add(1)
        .ok_or_else(|| AppError::Internal("Too many quotation responses.".into()))?;
    while round_rows.next().await?.is_some() {}
    drop(round_rows);
    let receipt_number = format!(
        "MAN-{}-R{}-{:03}",
        if reference.is_empty() {
            "QUOTE"
        } else {
            reference
        },
        rev_num,
        approval_round
    );

    let (new_status, new_stage) = match decision {
        "accepted" => ("approved", "won"),
        "changes_requested" => ("changes_requested", "under_negotiation"),
        _ => ("rejected", "closed_lost"),
    };

    db.execute(
        "INSERT INTO quote_responses \
         (org_id, document_id, decision, responder_name, responder_email, reason, \
          revision_number, approval_round, receipt_number, otp_verified, \
          decision_source, recorded_by_user_id, evidence_attachment_id) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(quote_id),
            LibsqlValue::Text(decision.to_string()),
            LibsqlValue::Text(responder_name.to_string()),
            LibsqlValue::Text(payload.responder_email.trim().to_string()),
            LibsqlValue::Text(payload.reason.trim().to_string()),
            LibsqlValue::Integer(rev_num),
            LibsqlValue::Integer(approval_round),
            LibsqlValue::Text(receipt_number.clone()),
            LibsqlValue::Text(source.clone()),
            LibsqlValue::Integer(user_id),
            payload
                .evidence_attachment_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
        ],
    )
    .await?;

    db.execute(
        "UPDATE documents SET status = ?, commercial_stage = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Text(new_status.to_string()),
            LibsqlValue::Text(new_stage.to_string()),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(quote_id),
        ],
    )
    .await?;

    record_quote_transition(
        db,
        org_id,
        quote_id,
        current,
        new_status,
        "manual_decision",
        Some(user_id),
        responder_name,
        &format!("{} ({})", receipt_number, source),
    )
    .await?;

    emit_event(
        db,
        org_id,
        "quote.manual_decision_recorded",
        "documents",
        quote_id,
        Some(&json!({
            "decision": decision,
            "decision_source": source,
            "receipt_number": receipt_number,
            "recorded_by_user_id": user_id,
            "evidence_attachment_id": payload.evidence_attachment_id,
        })),
        Some(user_id),
    )
    .await?;

    find_by_id_with_client(db, org_id, quote_id)
        .await?
        .ok_or(AppError::ResourceNotFound)
}

#[derive(Debug, Clone, Deserialize)]
pub struct QuoteCommercialPayload {
    pub commercial_stage: Option<String>,
    pub assigned_user_id: Option<i64>,
    pub clear_assigned_user: Option<bool>,
    pub next_follow_up_at: Option<String>,
    pub internal_notes: Option<String>,
    pub expected: Option<QuoteCommercialSnapshot>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct QuoteCommercialSnapshot {
    pub status: Option<String>,
    pub commercial_stage: Option<String>,
    pub assigned_user_id: Option<i64>,
    pub next_follow_up_at: Option<String>,
    pub follow_up_revision: i64,
    pub internal_notes: Option<String>,
}

pub async fn update_quote_commercial(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    quote_id: i64,
    payload: QuoteCommercialPayload,
) -> Result<Value, AppError> {
    let tx = db.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    let doc = find_by_id(&tx, org_id, quote_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if doc.get("kind").and_then(|v| v.as_str()) != Some("quote") {
        return Err(AppError::UnprocessableEntity(
            "Commercial fields apply only to quotations".to_string(),
        ));
    }

    if doc.get("archived_at").is_some_and(|value| !value.is_null()) {
        return Err(AppError::Conflict("Restore this quotation before changing commercial details.".into()));
    }

    if let Some(expected) = &payload.expected {
        let conflict = (payload.commercial_stage.is_some()
            && (doc.get("commercial_stage").and_then(Value::as_str) != expected.commercial_stage.as_deref()
                || expected.status.as_deref().is_some_and(|status| doc.get("status").and_then(Value::as_str) != Some(status))))
            || ((payload.assigned_user_id.is_some() || payload.clear_assigned_user == Some(true))
                && doc.get("assigned_user_id").and_then(Value::as_i64) != expected.assigned_user_id)
            || (payload.next_follow_up_at.is_some()
                && (doc.get("next_follow_up_at").and_then(Value::as_str) != expected.next_follow_up_at.as_deref()
                    || doc.get("follow_up_revision").and_then(Value::as_i64).unwrap_or(0) != expected.follow_up_revision))
            || (payload.internal_notes.is_some()
                && doc.get("internal_notes").and_then(Value::as_str) != expected.internal_notes.as_deref());
        if conflict {
            return Err(AppError::Conflict("Commercial details changed elsewhere. Reload the latest details before saving.".into()));
        }
    }

    let mut stage = doc
        .get("commercial_stage")
        .and_then(|v| v.as_str())
        .map(String::from);
    if let Some(ref s) = payload.commercial_stage {
        let clean = s.trim().to_ascii_lowercase();
        if !matches!(
            clean.as_str(),
            "new" | "under_negotiation" | "on_hold" | "won" | "closed_lost"
        ) {
            return Err(AppError::UnprocessableEntity(
                "commercial_stage must be new, under_negotiation, on_hold, won, or closed_lost"
                    .to_string(),
            ));
        }
        stage = Some(clean);
    }

    let mut assigned = doc.get("assigned_user_id").and_then(|v| v.as_i64());
    if payload.clear_assigned_user == Some(true) {
        assigned = None;
    } else if let Some(uid) = payload.assigned_user_id {
        let mut m_rows = tx
            .query(
                "SELECT 1 FROM org_members WHERE org_id = ? AND user_id = ? LIMIT 1",
                [LibsqlValue::Integer(org_id), LibsqlValue::Integer(uid)],
            )
            .await?;
        if m_rows.next().await?.is_none() {
            return Err(AppError::UnprocessableEntity(
                "Assigned employee must be a member of this organization".to_string(),
            ));
        }
        assigned = Some(uid);
    }

    let next_fu = match payload.next_follow_up_at {
        Some(ref v) => {
            let t = v.trim();
            if t.is_empty() {
                None
            } else {
                let valid = chrono::NaiveDate::parse_from_str(t, "%Y-%m-%d").is_ok()
                    || chrono::DateTime::parse_from_rfc3339(t).is_ok()
                    || chrono::NaiveDateTime::parse_from_str(t, "%Y-%m-%d %H:%M:%S").is_ok();
                if !valid {
                    return Err(AppError::UnprocessableEntity("Enter a valid follow-up date.".into()));
                }
                Some(t.to_string())
            }
        }
        None => doc
            .get("next_follow_up_at")
            .and_then(|v| v.as_str())
            .map(String::from),
    };

    let notes = match payload.internal_notes {
        Some(ref v) => Some(v.trim().to_string()),
        None => doc
            .get("internal_notes")
            .and_then(|v| v.as_str())
            .map(String::from),
    };

    let follow_up_changed = next_fu.as_deref() != doc.get("next_follow_up_at").and_then(Value::as_str);
    tx.execute(
        "UPDATE documents \
         SET commercial_stage = ?, assigned_user_id = ?, next_follow_up_at = ?, internal_notes = ?, \
             updated_at = datetime('now') \
         WHERE org_id = ? AND id = ?",
        [
            stage
                .clone()
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
            assigned
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
            next_fu
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
            notes
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(quote_id),
        ],
    )
    .await?;

    if follow_up_changed {
        tx.execute(
            "UPDATE notification_drafts SET status = 'expired', decided_at = datetime('now') WHERE org_id = ? AND kind = 'quote_follow_up' AND entity_id = ? AND status = 'pending' AND send_state IS NULL",
            [org_id, quote_id],
        ).await?;
    }
    if let Some(new_stage) = stage {
        let prev_stage = doc
            .get("commercial_stage")
            .and_then(|v| v.as_str())
            .unwrap_or("none");
        if prev_stage != new_stage {
            record_quote_transition(
                &tx,
                org_id,
                quote_id,
                prev_stage,
                &new_stage,
                "commercial",
                Some(user_id),
                "",
                "",
            )
            .await?;
        }
    }

    let result = find_by_id_with_client(&tx, org_id, quote_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    tx.commit().await?;
    Ok(result)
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
