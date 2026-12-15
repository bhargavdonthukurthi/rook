use crate::db::documents::{
    currency_exponent, custom_table_subtotal_minor, from_minor, percent_of, to_minor,
};
use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Transaction, Value as LibsqlValue};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Debug, Clone)]
pub(crate) struct QuoteSovLine {
    pub item_number: String,
    pub description: String,
    pub item_type: String,
    pub unit_of_measure: String,
    pub quantity: f64,
    pub unit_rate_minor: i64,
    pub total_amount_minor: i64,
    pub sort_order: i64,
}

#[derive(Debug, Clone)]
pub(crate) struct QuoteConversionSnapshot {
    pub quote_id: i64,
    pub quote_ref: String,
    pub pricing_mode: String,
    pub client_id: Option<i64>,
    pub project_name: String,
    pub scope_text: String,
    pub tagline: String,
    pub currency: String,
    pub payment_terms: String,
    pub tax_percent_milli: i64,
    pub retention_percent: f64,
    pub retention_percent_milli: i64,
    pub ex_vat_value_minor: i64,
    pub sov_lines: Vec<QuoteSovLine>,
}

#[derive(Debug, Deserialize, Default)]
pub struct RepairConvertedPayload {
    #[serde(default)]
    pub project_ids: Vec<i64>,
    #[serde(default)]
    pub confirm_overwrite_ids: Vec<i64>,
}

fn first_line_tagline(scope_text: &str, quote_ref: &str, quote_id: i64) -> String {
    let trimmed = scope_text.trim();
    if trimmed.is_empty() {
        return format!(
            "Scope per Quote {}",
            if quote_ref.is_empty() {
                quote_id.to_string()
            } else {
                quote_ref.to_string()
            }
        );
    }
    let line = trimmed.lines().next().unwrap_or(trimmed).trim();
    if line.chars().count() > 120 {
        format!("{}…", line.chars().take(119).collect::<String>())
    } else {
        line.to_string()
    }
}

/// Allocates `discount_minor` proportionally across positive line amounts using largest-remainder integer math
/// so that the resulting line amounts sum exactly to `subtotal_minor - discount_minor`.
pub(crate) fn apply_proportional_discount(
    raw_amounts: &[i64],
    subtotal_minor: i64,
    discount_minor: i64,
) -> Vec<i64> {
    if raw_amounts.is_empty() {
        return Vec::new();
    }
    if discount_minor == 0 {
        return raw_amounts.to_vec();
    }
    let target_total = subtotal_minor - discount_minor;
    let positive_indices: Vec<usize> = raw_amounts
        .iter()
        .enumerate()
        .filter(|&(_, &v)| v > 0)
        .map(|(i, _)| i)
        .collect();
    let positive_sum: i128 = positive_indices
        .iter()
        .map(|&i| i128::from(raw_amounts[i]))
        .sum();
    if positive_indices.is_empty() || positive_sum <= 0 {
        let mut adjusted = raw_amounts.to_vec();
        adjusted[0] -= discount_minor;
        return adjusted;
    }

    let mut deductions = vec![0i64; raw_amounts.len()];
    let mut remainders: Vec<(i128, usize)> = Vec::with_capacity(positive_indices.len());
    let abs_discount = i128::from(discount_minor).abs();
    let sign = if discount_minor >= 0 { 1i64 } else { -1i64 };
    let mut allocated: i128 = 0;

    for &idx in &positive_indices {
        let numerator = abs_discount * i128::from(raw_amounts[idx]);
        let share = numerator / positive_sum;
        let rem = numerator % positive_sum;
        deductions[idx] = sign * (share as i64);
        allocated += share;
        remainders.push((rem, idx));
    }

    let leftover = (abs_discount - allocated) as usize;
    remainders.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    for &(_, idx) in remainders.iter().take(leftover) {
        deductions[idx] += sign;
    }

    let mut result: Vec<i64> = raw_amounts
        .iter()
        .enumerate()
        .map(|(i, &amt)| amt - deductions[i])
        .collect();

    let delta = target_total - result.iter().sum::<i64>();
    if delta != 0 {
        let idx = positive_indices[0];
        result[idx] += delta;
    }
    result
}

pub(crate) fn build_quote_conversion_snapshot(
    quote: &Value,
    org_currency: &str,
) -> QuoteConversionSnapshot {
    let quote_id = quote.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
    let quote_ref = quote
        .get("reference")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let client_id = quote.get("client_id").and_then(|v| v.as_i64());
    let recipient = quote
        .get("recipient")
        .and_then(|v| v.as_str())
        .unwrap_or("Client")
        .trim();
    let project_name = quote
        .get("project")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            if recipient.is_empty() {
                format!("Quote {} Project", quote_id)
            } else {
                format!("{} Project", recipient)
            }
        });
    let scope_text = quote
        .get("notes")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let tagline = first_line_tagline(&scope_text, &quote_ref, quote_id);

    let currency = quote
        .get("currency")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            let oc = org_currency.trim();
            if oc.is_empty() { "AED" } else { oc }
        })
        .to_string();
    let exp = currency_exponent(Some(&currency));

    let meta = quote.get("meta_json");
    let pricing_mode = meta
        .and_then(|m| m.get("quote_pricing_mode"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("priced")
        .to_string();

    let payment_terms = quote
        .get("payment_terms")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let tax_percent = quote
        .get("tax_percent")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let retention_percent = quote
        .get("retention_percent")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let tax_percent_milli = (tax_percent * 1000.0).round() as i64;
    let retention_percent_milli = (retention_percent * 1000.0).round() as i64;

    if pricing_mode == "rates_only" {
        return QuoteConversionSnapshot {
            quote_id,
            quote_ref,
            pricing_mode,
            client_id,
            project_name,
            scope_text,
            tagline,
            currency,
            payment_terms,
            tax_percent_milli,
            retention_percent,
            retention_percent_milli,
            ex_vat_value_minor: 0,
            sov_lines: Vec::new(),
        };
    }

    let prices_include_tax = quote
        .get("prices_include_tax")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
        || quote.get("prices_include_tax").and_then(|v| v.as_i64()) == Some(1);

    let total_minor = quote
        .get("total_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or_else(|| {
            to_minor(
                quote.get("total").and_then(|v| v.as_f64()).unwrap_or(0.0),
                exp,
            )
        });
    let tax_minor = quote
        .get("tax_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let shipping_minor = quote
        .get("shipping_charges_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or_else(|| {
            to_minor(
                quote
                    .get("shipping_charges")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0),
                exp,
            )
        });
    let adjustment_minor = quote
        .get("adjustment_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or_else(|| {
            to_minor(
                quote
                    .get("adjustment")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0),
                exp,
            )
        });
    let round_off_minor = quote
        .get("round_off_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or_else(|| {
            to_minor(
                quote
                    .get("round_off")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0),
                exp,
            )
        });

    let ex_vat_value_minor = if prices_include_tax || quote.get("tax_amount_minor").is_some() {
        (total_minor - tax_minor).max(0)
    } else {
        total_minor.max(0)
    };

    let items_val = quote
        .get("items_json")
        .cloned()
        .unwrap_or_else(|| json!([]));
    let mut raw_lines: Vec<(String, f64, i64)> = Vec::new();

    if let Some(arr) = items_val.as_array() {
        for item in arr {
            let desc = item
                .get("description")
                .or_else(|| item.get("name"))
                .or_else(|| item.get("title"))
                .and_then(|v| v.as_str())
                .unwrap_or("Line Item")
                .trim()
                .to_string();
            let qty = item
                .get("qty")
                .or_else(|| item.get("quantity"))
                .and_then(|v| v.as_f64())
                .unwrap_or(1.0);
            let explicit_amount = item
                .get("amount_minor")
                .and_then(|v| v.as_i64())
                .or_else(|| {
                    item.get("amount")
                        .and_then(|v| v.as_f64())
                        .map(|a| to_minor(a, exp))
                });
            let rate_f = item
                .get("rate")
                .or_else(|| item.get("unit_price"))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let line_minor = explicit_amount.unwrap_or_else(|| to_minor(qty * rate_f, exp));
            raw_lines.push((
                if desc.is_empty() {
                    "Line Item".to_string()
                } else {
                    desc
                },
                if qty <= 0.0 { 1.0 } else { qty },
                line_minor,
            ));
        }
    } else if items_val.get("columns").is_some() {
        let table_sub = custom_table_subtotal_minor(&items_val, exp);
        if table_sub != 0 {
            let title = items_val
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("Scope of Work");
            raw_lines.push((title.to_string(), 1.0, table_sub));
        }
    }

    let raw_sum: i64 = raw_lines.iter().map(|(_, _, amt)| *amt).sum();
    let stored_discount = quote
        .get("discount_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or_else(|| {
            let dv = quote
                .get("discount_value")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let is_pct = quote
                .get("discount_is_percent")
                .and_then(|v| v.as_i64())
                .unwrap_or(1)
                != 0;
            if is_pct {
                percent_of(raw_sum, dv)
            } else {
                to_minor(dv, exp)
            }
        });

    let extras_minor = shipping_minor + adjustment_minor + round_off_minor;
    let target_lines_total = (ex_vat_value_minor - extras_minor).max(0);
    let effective_discount_minor = if !raw_lines.is_empty() {
        // When tax-inclusive pricing or stored discounts exist, adjust lines so
        // lines + extras equals ex_vat_value_minor cleanly.
        if prices_include_tax {
            raw_sum - target_lines_total
        } else if raw_sum - stored_discount == target_lines_total {
            stored_discount
        } else {
            raw_sum - target_lines_total
        }
    } else {
        0
    };

    let mut sov_lines = Vec::new();
    if !raw_lines.is_empty() {
        let amounts: Vec<i64> = raw_lines.iter().map(|(_, _, amt)| *amt).collect();
        let net_amounts = apply_proportional_discount(&amounts, raw_sum, effective_discount_minor);
        for (idx, ((desc, qty, _), net_amt)) in raw_lines.into_iter().zip(net_amounts).enumerate() {
            let unit_rate_minor = if (qty - 1.0).abs() < 1e-6 {
                net_amt
            } else {
                ((net_amt as f64) / qty).round() as i64
            };
            sov_lines.push(QuoteSovLine {
                item_number: format!("{:02}", idx + 1),
                description: desc,
                item_type: "FIXED".to_string(),
                unit_of_measure: "UNITS".to_string(),
                quantity: qty,
                unit_rate_minor,
                total_amount_minor: net_amt,
                sort_order: idx as i64,
            });
        }
        if extras_minor != 0 {
            let next_idx = sov_lines.len();
            sov_lines.push(QuoteSovLine {
                item_number: format!("{:02}", next_idx + 1),
                description: "Shipping & Adjustments".to_string(),
                item_type: "FIXED".to_string(),
                unit_of_measure: "LS".to_string(),
                quantity: 1.0,
                unit_rate_minor: extras_minor,
                total_amount_minor: extras_minor,
                sort_order: next_idx as i64,
            });
        }
    } else if ex_vat_value_minor > 0 {
        sov_lines.push(QuoteSovLine {
            item_number: "01".to_string(),
            description: format!("Scope per Quote {}", quote_ref),
            item_type: "FIXED".to_string(),
            unit_of_measure: "LS".to_string(),
            quantity: 1.0,
            unit_rate_minor: ex_vat_value_minor,
            total_amount_minor: ex_vat_value_minor,
            sort_order: 0,
        });
    }

    QuoteConversionSnapshot {
        quote_id,
        quote_ref,
        pricing_mode,
        client_id,
        project_name,
        scope_text,
        tagline,
        currency,
        payment_terms,
        tax_percent_milli,
        retention_percent,
        retention_percent_milli,
        ex_vat_value_minor,
        sov_lines,
    }
}

pub(crate) async fn insert_quote_sov_lines(
    conn: &Connection,
    org_id: i64,
    contract_id: i64,
    lines: &[QuoteSovLine],
) -> Result<(), AppError> {
    for line in lines {
        conn.execute(
            "INSERT INTO contract_items (
                org_id, contract_id, item_number, description, item_type,
                unit_of_measure, quantity, unit_rate_minor, total_amount_minor,
                progress_percent, billed_amount_minor, retention_applicable, status, sort_order
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0.0, 0, 1, 'PENDING', ?)",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(contract_id),
                LibsqlValue::Text(line.item_number.clone()),
                LibsqlValue::Text(line.description.clone()),
                LibsqlValue::Text(line.item_type.clone()),
                LibsqlValue::Text(line.unit_of_measure.clone()),
                LibsqlValue::Real(line.quantity),
                LibsqlValue::Integer(line.unit_rate_minor),
                LibsqlValue::Integer(line.total_amount_minor),
                LibsqlValue::Integer(line.sort_order),
            ],
        )
        .await?;
    }
    Ok(())
}

async fn org_default_currency(db: &Connection, org_id: i64) -> Result<String, AppError> {
    let stmt = db
        .prepare("SELECT COALESCE(NULLIF(TRIM(currency), ''), 'AED') FROM orgs WHERE id = ?")
        .await?;
    let mut rows = stmt.query([org_id]).await?;
    let currency = if let Some(row) = rows.next().await? {
        row.get::<String>(0).unwrap_or_else(|_| "AED".to_string())
    } else {
        "AED".to_string()
    };
    while rows.next().await?.is_some() {}
    Ok(currency)
}

async fn find_linked_quote_row(
    db: &Connection,
    org_id: i64,
    project_id: i64,
    explicit_quote_id: Option<i64>,
) -> Result<Option<Value>, AppError> {
    let stmt = if let Some(qid) = explicit_quote_id {
        let s = db
            .prepare(
                "SELECT * FROM documents WHERE org_id = ? AND id = ? AND kind = 'quote' LIMIT 1",
            )
            .await?;
        let mut rows = s.query([org_id, qid]).await?;
        let mut out = None;
        if let Some(r) = rows.next().await? {
            out = Some(row_to_json(&r)?);
        }
        while rows.next().await?.is_some() {}
        if out.is_some() {
            return Ok(out);
        }
        db.prepare(
            "SELECT * FROM documents WHERE org_id = ? AND project_id = ? AND kind = 'quote' ORDER BY id ASC LIMIT 1",
        )
        .await?
    } else {
        db.prepare(
            "SELECT * FROM documents WHERE org_id = ? AND project_id = ? AND kind = 'quote' ORDER BY id ASC LIMIT 1",
        )
        .await?
    };

    let mut rows = stmt.query([org_id, project_id]).await?;
    let mut out = None;
    if let Some(r) = rows.next().await? {
        out = Some(row_to_json(&r)?);
    }
    while rows.next().await?.is_some() {}
    Ok(out)
}

async fn hydrate_quote_for_snapshot(mut row: Value) -> Value {
    if let Some(s) = row
        .get("items_json")
        .and_then(|v| v.as_str())
        .map(str::to_string)
    {
        row["items_json"] = serde_json::from_str(&s).unwrap_or_else(|_| json!([]));
    }
    if let Some(s) = row
        .get("meta_json")
        .and_then(|v| v.as_str())
        .map(str::to_string)
    {
        row["meta_json"] = serde_json::from_str(&s).unwrap_or_else(|_| json!({}));
    }
    row
}

async fn project_has_invoiced_records(
    db: &Connection,
    org_id: i64,
    project_id: i64,
) -> Result<bool, AppError> {
    let stmt = db
        .prepare(
            "SELECT (
                EXISTS (
                    SELECT 1 FROM documents d
                    WHERE d.org_id = ?1 AND d.project_id = ?2
                      AND d.kind = 'invoice' AND d.archived_at IS NULL
                      AND COALESCE(d.status, 'draft') != 'void'
                )
                OR EXISTS (
                    SELECT 1 FROM contract_items ci
                    JOIN contracts c ON c.id = ci.contract_id
                    WHERE c.org_id = ?1 AND c.project_id = ?2 AND ci.billed_amount_minor > 0
                )
                OR EXISTS (
                    SELECT 1 FROM project_milestones pm
                    JOIN projects p_ms ON p_ms.id = pm.project_id
                    WHERE p_ms.org_id = ?1 AND pm.project_id = ?2
                      AND (UPPER(COALESCE(pm.status, '')) = 'BILLED' OR pm.invoice_id IS NOT NULL)
                )
            )",
        )
        .await?;
    let mut rows = stmt.query([org_id, project_id]).await?;
    let has = rows
        .next()
        .await?
        .and_then(|r| r.get::<i64>(0).ok())
        .unwrap_or(0)
        != 0;
    while rows.next().await?.is_some() {}
    Ok(has)
}

#[derive(Debug)]
struct CandidatePlan {
    project: Value,
    snapshot: QuoteConversionSnapshot,
    duplicate_of_project_id: Option<i64>,
    has_invoiced_records: bool,
    existing_contract: Option<Value>,
    existing_contract_item_count: i64,
    has_budget: bool,
    quote_missing_project_link: bool,
    needs_source_quote_backfill: bool,
    needs_currency_backfill: bool,
    needs_scope_backfill: bool,
    needs_project_value_repair: bool,
    has_non_zero_value_conflict: bool,
    needs_contract_create: bool,
    needs_contract_value_repair: bool,
    has_non_zero_contract_conflict: bool,
    needs_sov_backfill: bool,
    needs_budget_create: bool,
    blocked_reason: Option<String>,
}

async fn build_repair_candidates(
    db: &Connection,
    org_id: i64,
) -> Result<Vec<CandidatePlan>, AppError> {
    let org_currency = org_default_currency(db, org_id).await?;
    let proj_stmt = db
        .prepare(
            "SELECT p.*,
                    CASE
                        WHEN p.source_quote_id IS NOT NULL THEN p.source_quote_id
                        WHEN json_valid(p.meta_json)
                             AND json_type(p.meta_json, '$.source.quote_id') IN ('integer', 'real')
                             AND CAST(json_extract(p.meta_json, '$.source.quote_id') AS INTEGER) > 0
                        THEN CAST(json_extract(p.meta_json, '$.source.quote_id') AS INTEGER)
                        ELSE (
                            SELECT d.id FROM documents d
                            WHERE d.org_id = p.org_id AND d.project_id = p.id AND d.kind = 'quote'
                            ORDER BY d.id ASC LIMIT 1
                        )
                    END AS inferred_quote_id
             FROM projects p
             WHERE p.org_id = ?
               AND p.archived_at IS NULL
               AND (
                   p.source_quote_id IS NOT NULL
                   OR (json_valid(p.meta_json)
                       AND json_type(p.meta_json, '$.source.quote_id') IN ('integer', 'real')
                       AND CAST(json_extract(p.meta_json, '$.source.quote_id') AS INTEGER) > 0)
                   OR EXISTS (
                       SELECT 1 FROM documents d
                       WHERE d.org_id = p.org_id AND d.project_id = p.id AND d.kind = 'quote'
                   )
               )
             ORDER BY p.id ASC",
        )
        .await?;
    let mut proj_rows = proj_stmt.query([org_id]).await?;
    let mut raw_projects = Vec::new();
    while let Some(r) = proj_rows.next().await? {
        raw_projects.push(row_to_json(&r)?);
    }
    while proj_rows.next().await?.is_some() {}

    let mut plans = Vec::new();
    for proj in raw_projects {
        let project_id = proj.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let inferred_quote_id = proj.get("inferred_quote_id").and_then(|v| v.as_i64());
        let Some(raw_quote) =
            find_linked_quote_row(db, org_id, project_id, inferred_quote_id).await?
        else {
            continue;
        };
        let quote = hydrate_quote_for_snapshot(raw_quote).await;
        let quote_id = quote.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let snapshot = build_quote_conversion_snapshot(&quote, &org_currency);

        let source_quote_id_existing = proj.get("source_quote_id").and_then(|v| v.as_i64());
        let dup_stmt = db
            .prepare(
                "SELECT id FROM projects WHERE org_id = ? AND source_quote_id = ? AND id != ? ORDER BY id ASC LIMIT 1",
            )
            .await?;
        let mut dup_rows = dup_stmt.query([org_id, quote_id, project_id]).await?;
        let duplicate_of_project_id = dup_rows.next().await?.and_then(|r| r.get::<i64>(0).ok());
        while dup_rows.next().await?.is_some() {}

        let has_invoiced = project_has_invoiced_records(db, org_id, project_id).await?;

        let c_stmt = db
            .prepare(
                "SELECT * FROM contracts
                 WHERE org_id = ? AND project_id = ? AND archived_at IS NULL
                 ORDER BY CASE WHEN contract_type = 'CLIENT' THEN 0 ELSE 1 END, id ASC
                 LIMIT 1",
            )
            .await?;
        let mut c_rows = c_stmt.query([org_id, project_id]).await?;
        let existing_contract = match c_rows.next().await? {
            Some(r) => Some(row_to_json(&r)?),
            None => None,
        };
        while c_rows.next().await?.is_some() {}

        let existing_contract_item_count = if let Some(ref c) = existing_contract {
            let cid = c.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
            let cnt_stmt = db
                .prepare("SELECT COUNT(*) FROM contract_items WHERE org_id = ? AND contract_id = ?")
                .await?;
            let mut cnt_rows = cnt_stmt.query([org_id, cid]).await?;
            let count = cnt_rows
                .next()
                .await?
                .and_then(|r| r.get::<i64>(0).ok())
                .unwrap_or(0);
            while cnt_rows.next().await?.is_some() {}
            count
        } else {
            0
        };

        let b_stmt = db
            .prepare("SELECT COUNT(*) FROM project_budgets WHERE org_id = ? AND project_id = ?")
            .await?;
        let mut b_rows = b_stmt.query([org_id, project_id]).await?;
        let has_budget = b_rows
            .next()
            .await?
            .and_then(|r| r.get::<i64>(0).ok())
            .unwrap_or(0)
            > 0;
        while b_rows.next().await?.is_some() {}

        let current_val_minor = proj
            .get("contract_value_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let current_currency = proj
            .get("currency")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let current_scope = proj
            .get("scope_text")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let quote_project_id = quote.get("project_id").and_then(|v| v.as_i64());

        let is_priced = snapshot.pricing_mode != "rates_only";
        let needs_source_quote_backfill =
            source_quote_id_existing.is_none() && duplicate_of_project_id.is_none();
        let needs_currency_backfill = current_currency.is_empty();
        let needs_scope_backfill = current_scope.is_empty() && !snapshot.scope_text.is_empty();
        let needs_project_value_repair = is_priced
            && snapshot.ex_vat_value_minor > 0
            && current_val_minor != snapshot.ex_vat_value_minor;
        let has_non_zero_value_conflict = needs_project_value_repair && current_val_minor != 0;

        let needs_contract_create = existing_contract.is_none();
        let existing_contract_val = existing_contract
            .as_ref()
            .and_then(|c| c.get("original_value_minor").and_then(|v| v.as_i64()))
            .unwrap_or(0);
        let needs_contract_value_repair = existing_contract.is_some()
            && is_priced
            && snapshot.ex_vat_value_minor > 0
            && existing_contract_val != snapshot.ex_vat_value_minor;
        let has_non_zero_contract_conflict =
            needs_contract_value_repair && existing_contract_val != 0;
        let needs_sov_backfill = existing_contract.is_some()
            && existing_contract_item_count == 0
            && !snapshot.sov_lines.is_empty();
        let needs_budget_create = !has_budget;
        let quote_missing_project_link = quote_project_id != Some(project_id);

        let blocked_reason = if has_invoiced
            && (needs_project_value_repair || needs_contract_value_repair || needs_sov_backfill)
        {
            Some(
                "Project already has invoiced records; financial values will not be overwritten."
                    .to_string(),
            )
        } else if duplicate_of_project_id.is_some() {
            Some(format!(
                "Duplicate conversion of quote {}; source_quote_id is already linked to project {}.",
                snapshot.quote_ref,
                duplicate_of_project_id.unwrap_or(0)
            ))
        } else {
            None
        };

        plans.push(CandidatePlan {
            project: proj,
            snapshot,
            duplicate_of_project_id,
            has_invoiced_records: has_invoiced,
            existing_contract,
            existing_contract_item_count,
            has_budget,
            quote_missing_project_link,
            needs_source_quote_backfill,
            needs_currency_backfill,
            needs_scope_backfill,
            needs_project_value_repair,
            has_non_zero_value_conflict,
            needs_contract_create,
            needs_contract_value_repair,
            has_non_zero_contract_conflict,
            needs_sov_backfill,
            needs_budget_create,
            blocked_reason,
        });
    }

    Ok(plans)
}

fn candidate_needs_any_repair(plan: &CandidatePlan) -> bool {
    plan.needs_source_quote_backfill
        || plan.needs_currency_backfill
        || plan.needs_scope_backfill
        || plan.needs_project_value_repair
        || plan.needs_contract_create
        || plan.needs_contract_value_repair
        || plan.needs_sov_backfill
        || plan.needs_budget_create
        || plan.quote_missing_project_link
}

fn plan_to_json(plan: &CandidatePlan) -> Value {
    let project_id = plan.project.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
    let exp = currency_exponent(Some(&plan.snapshot.currency));
    let current_val_minor = plan
        .project
        .get("contract_value_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let current_contract_val = plan
        .existing_contract
        .as_ref()
        .and_then(|c| c.get("original_value_minor").and_then(|v| v.as_i64()))
        .unwrap_or(0);
    let mut actions: Vec<&str> = Vec::new();
    if plan.needs_source_quote_backfill {
        actions.push("link_source_quote");
    }
    if plan.needs_project_value_repair {
        actions.push("update_project_contract_value");
    }
    if plan.needs_currency_backfill {
        actions.push("backfill_currency");
    }
    if plan.needs_scope_backfill {
        actions.push("backfill_scope_text");
    }
    if plan.needs_contract_create {
        actions.push("create_contract");
    } else {
        if plan.needs_contract_value_repair {
            actions.push("update_contract_value");
        }
        if plan.needs_sov_backfill {
            actions.push("backfill_sov_items");
        }
    }
    if plan.needs_budget_create {
        actions.push("create_budget");
    }
    if plan.quote_missing_project_link {
        actions.push("link_quote_project_id");
    }

    json!({
        "project_id": project_id,
        "project_name": plan.project.get("name").and_then(|v| v.as_str()).unwrap_or(""),
        "project_status": plan.project.get("status").and_then(|v| v.as_str()).unwrap_or(""),
        "quote_id": plan.snapshot.quote_id,
        "quote_reference": plan.snapshot.quote_ref,
        "pricing_mode": plan.snapshot.pricing_mode,
        "currency": plan.snapshot.currency,
        "current_contract_value_minor": current_val_minor,
        "current_contract_value": from_minor(current_val_minor, exp),
        "expected_contract_value_minor": plan.snapshot.ex_vat_value_minor,
        "expected_contract_value": from_minor(plan.snapshot.ex_vat_value_minor, exp),
        "existing_contract_id": plan.existing_contract.as_ref().and_then(|c| c.get("id").and_then(|v| v.as_i64())),
        "existing_contract_value_minor": current_contract_val,
        "existing_contract_item_count": plan.existing_contract_item_count,
        "planned_sov_count": plan.snapshot.sov_lines.len(),
        "has_budget": plan.has_budget,
        "has_invoiced_records": plan.has_invoiced_records,
        "requires_overwrite_confirmation": plan.has_non_zero_value_conflict || plan.has_non_zero_contract_conflict,
        "duplicate_of_project_id": plan.duplicate_of_project_id,
        "blocked_reason": plan.blocked_reason,
        "needs_repair": candidate_needs_any_repair(plan),
        "actions": actions,
    })
}

pub async fn preview_repair_converted_projects(
    db: &Connection,
    org_id: i64,
) -> Result<Value, AppError> {
    let plans = build_repair_candidates(db, org_id).await?;
    let candidates: Vec<Value> = plans.iter().map(plan_to_json).collect();
    let repairable_count = candidates
        .iter()
        .filter(|c| c.get("needs_repair").and_then(|v| v.as_bool()) == Some(true))
        .count();
    let overwrite_confirmation_required_count = candidates
        .iter()
        .filter(|c| {
            c.get("requires_overwrite_confirmation")
                .and_then(|v| v.as_bool())
                == Some(true)
        })
        .count();

    Ok(json!({
        "dry_run": true,
        "candidates": candidates,
        "total_converted_projects": plans.len(),
        "repairable_count": repairable_count,
        "overwrite_confirmation_required_count": overwrite_confirmation_required_count,
    }))
}

async fn next_contract_number_tx(tx: &Transaction, org_id: i64) -> Result<String, AppError> {
    let stmt = tx
        .prepare("SELECT COALESCE(MAX(id), 0) + 1 FROM contracts WHERE org_id = ?")
        .await?;
    let mut rows = stmt.query([org_id]).await?;
    let next_num = rows
        .next()
        .await?
        .and_then(|r| r.get::<i64>(0).ok())
        .unwrap_or(1);
    while rows.next().await?.is_some() {}
    Ok(format!("CON-{:04}", next_num))
}

pub async fn apply_repair_converted_projects(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payload: RepairConvertedPayload,
) -> Result<Value, AppError> {
    let plans = build_repair_candidates(db, org_id).await?;
    let selected: HashSet<i64> = payload.project_ids.iter().copied().collect();
    let confirmed_overwrite: HashSet<i64> = payload.confirm_overwrite_ids.iter().copied().collect();

    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut applied = Vec::new();
    let mut skipped = Vec::new();

    for plan in &plans {
        let project_id = plan.project.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        if !selected.is_empty() && !selected.contains(&project_id) {
            continue;
        }
        if !candidate_needs_any_repair(plan) {
            continue;
        }
        if plan.has_invoiced_records
            && (plan.needs_project_value_repair
                || plan.needs_contract_value_repair
                || plan.needs_sov_backfill)
        {
            skipped.push(json!({
                "project_id": project_id,
                "reason": "Blocked: project already has invoiced records"
            }));
            continue;
        }

        let overwrite_ok = confirmed_overwrite.contains(&project_id);
        let mut changes = Vec::new();
        let exp = currency_exponent(Some(&plan.snapshot.currency));

        if plan.needs_source_quote_backfill && plan.duplicate_of_project_id.is_none() {
            tx.execute(
                "UPDATE projects SET source_quote_id = ?, updated_at = datetime('now')
                 WHERE id = ? AND org_id = ? AND source_quote_id IS NULL",
                [
                    LibsqlValue::Integer(plan.snapshot.quote_id),
                    LibsqlValue::Integer(project_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await?;
            changes.push("linked_source_quote");
        }

        if plan.needs_currency_backfill {
            tx.execute(
                "UPDATE projects SET currency = ?, updated_at = datetime('now')
                 WHERE id = ? AND org_id = ? AND TRIM(COALESCE(currency, '')) = ''",
                [
                    LibsqlValue::Text(plan.snapshot.currency.clone()),
                    LibsqlValue::Integer(project_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await?;
            changes.push("backfilled_currency");
        }

        if plan.needs_scope_backfill {
            tx.execute(
                "UPDATE projects SET scope_text = ?, updated_at = datetime('now')
                 WHERE id = ? AND org_id = ? AND TRIM(COALESCE(scope_text, '')) = ''",
                [
                    LibsqlValue::Text(plan.snapshot.scope_text.clone()),
                    LibsqlValue::Integer(project_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await?;
            changes.push("backfilled_scope_text");
        }

        if plan.needs_project_value_repair && (!plan.has_non_zero_value_conflict || overwrite_ok) {
            let new_val = plan.snapshot.ex_vat_value_minor;
            tx.execute(
                "UPDATE projects
                 SET contract_value_minor = ?, contract_value = ?, updated_at = datetime('now')
                 WHERE id = ? AND org_id = ?",
                [
                    LibsqlValue::Integer(new_val),
                    LibsqlValue::Real(from_minor(new_val, exp)),
                    LibsqlValue::Integer(project_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await?;
            changes.push("updated_project_contract_value");
        } else if plan.has_non_zero_value_conflict && !overwrite_ok {
            skipped.push(json!({
                "project_id": project_id,
                "reason": "Non-zero project contract_value_minor preserved (overwrite confirmation required)"
            }));
        }

        if plan.needs_contract_create {
            let contract_number = next_contract_number_tx(&tx, org_id).await?;
            let project_status = plan
                .project
                .get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("Active");
            let contract_status = if project_status.eq_ignore_ascii_case("Pending contract") {
                "DRAFT"
            } else {
                "ACTIVE"
            };
            let billing_model = if plan.snapshot.pricing_mode == "rates_only" {
                "TIME_AND_MATERIALS"
            } else {
                "FIXED_PRICE"
            };
            let start_date = plan
                .project
                .get("start_date")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("")
                .to_string();
            let start_date_final = if start_date.is_empty() {
                chrono::Utc::now().to_rfc3339()
            } else {
                start_date
            };
            tx.execute(
                "INSERT INTO contracts (
                    org_id, project_id, client_id, source_quote_id, contract_number, title,
                    contract_type, billing_model, original_value_minor, revised_value_minor,
                    currency, retention_percent, retention_percent_milli, tax_percent_milli,
                    status, start_date, payment_terms, lump_sum_billing_source, notes, meta_json
                ) VALUES (?, ?, ?, ?, ?, ?, 'CLIENT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'MILESTONES', ?, ?)",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(project_id),
                    plan.snapshot
                        .client_id
                        .map(LibsqlValue::Integer)
                        .unwrap_or(LibsqlValue::Null),
                    LibsqlValue::Integer(plan.snapshot.quote_id),
                    LibsqlValue::Text(contract_number),
                    LibsqlValue::Text(plan.snapshot.project_name.clone()),
                    LibsqlValue::Text(billing_model.to_string()),
                    LibsqlValue::Integer(plan.snapshot.ex_vat_value_minor),
                    LibsqlValue::Integer(plan.snapshot.ex_vat_value_minor),
                    LibsqlValue::Text(plan.snapshot.currency.clone()),
                    LibsqlValue::Real(plan.snapshot.retention_percent),
                    LibsqlValue::Integer(plan.snapshot.retention_percent_milli),
                    LibsqlValue::Integer(plan.snapshot.tax_percent_milli),
                    LibsqlValue::Text(contract_status.to_string()),
                    LibsqlValue::Text(start_date_final),
                    LibsqlValue::Text(plan.snapshot.payment_terms.clone()),
                    LibsqlValue::Text(plan.snapshot.scope_text.clone()),
                    LibsqlValue::Text(
                        json!({
                            "source_quote_id": plan.snapshot.quote_id,
                            "source_quote_reference": plan.snapshot.quote_ref,
                            "repaired": true
                        })
                        .to_string(),
                    ),
                ],
            )
            .await?;
            let contract_id = tx.last_insert_rowid();
            insert_quote_sov_lines(&tx, org_id, contract_id, &plan.snapshot.sov_lines).await?;
            changes.push("created_contract_and_sov");
        } else if let Some(ref existing_contract) = plan.existing_contract {
            let contract_id = existing_contract
                .get("id")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            if plan.needs_contract_value_repair
                && (!plan.has_non_zero_contract_conflict || overwrite_ok)
            {
                let v = plan.snapshot.ex_vat_value_minor;
                tx.execute(
                    "UPDATE contracts
                     SET original_value_minor = ?, revised_value_minor = ?,
                         source_quote_id = COALESCE(source_quote_id, ?),
                         updated_at = datetime('now')
                     WHERE id = ? AND org_id = ?",
                    [
                        LibsqlValue::Integer(v),
                        LibsqlValue::Integer(v),
                        LibsqlValue::Integer(plan.snapshot.quote_id),
                        LibsqlValue::Integer(contract_id),
                        LibsqlValue::Integer(org_id),
                    ],
                )
                .await?;
                changes.push("updated_contract_value");
            }
            if plan.needs_sov_backfill && (!plan.has_non_zero_contract_conflict || overwrite_ok) {
                insert_quote_sov_lines(&tx, org_id, contract_id, &plan.snapshot.sov_lines).await?;
                changes.push("backfilled_sov_items");
            }
        }

        if plan.needs_budget_create {
            tx.execute(
                "INSERT OR IGNORE INTO project_budgets (
                    org_id, project_id, source_quote_id, currency,
                    original_cost_minor, revised_cost_minor, notes, created_by_user_id
                ) VALUES (?, ?, ?, ?, 0, 0, ?, ?)",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(project_id),
                    LibsqlValue::Integer(plan.snapshot.quote_id),
                    LibsqlValue::Text(plan.snapshot.currency.clone()),
                    LibsqlValue::Text("Created by quote conversion repair".to_string()),
                    LibsqlValue::Integer(user_id),
                ],
            )
            .await?;
            changes.push("created_budget");
        }

        if plan.quote_missing_project_link {
            tx.execute(
                "UPDATE documents SET project_id = ?, updated_at = datetime('now')
                 WHERE id = ? AND org_id = ? AND project_id IS NULL",
                [
                    LibsqlValue::Integer(project_id),
                    LibsqlValue::Integer(plan.snapshot.quote_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await?;
            changes.push("linked_quote_project_id");
        }

        if !changes.is_empty() {
            let event_payload = json!({
                "quote_id": plan.snapshot.quote_id,
                "changes": changes,
                "previous_contract_value_minor": plan.project.get("contract_value_minor").and_then(|v| v.as_i64()).unwrap_or(0),
                "repaired_contract_value_minor": plan.snapshot.ex_vat_value_minor,
            });
            emit_event(
                &tx,
                org_id,
                "project.conversion_repaired",
                "projects",
                project_id,
                Some(&event_payload),
                Some(user_id),
            )
            .await?;
            applied.push(json!({
                "project_id": project_id,
                "changes": changes,
            }));
        }
    }

    tx.commit().await?;
    Ok(json!({
        "dry_run": false,
        "applied_count": applied.len(),
        "applied": applied,
        "skipped": skipped,
    }))
}

pub async fn list_affected_contract_invoices(
    db: &Connection,
    org_id: i64,
) -> Result<Value, AppError> {
    let stmt = db
        .prepare(
            "SELECT d.id, d.reference, d.status, d.issue_date, d.project_id, d.contract_id,
                    COALESCE(NULLIF(TRIM(d.currency), ''), NULLIF(TRIM(c.currency), ''), 'AED') AS currency,
                    d.subtotal_minor, d.discount_amount_minor, d.tax_percent, d.tax_amount_minor,
                    d.total, d.total_minor, d.retention_percent, d.retention_amount, d.retention_amount_minor,
                    d.balance_due, d.balance_due_minor,
                    CASE
                        WHEN d.meta_json IS NOT NULL AND json_valid(d.meta_json)
                             AND COALESCE(json_extract(d.meta_json, '$.is_retention_release'), 0) = 1
                        THEN 1 ELSE 0
                    END AS is_retention_release,
                    c.contract_number, c.title AS contract_title,
                    c.tax_percent_milli AS contract_tax_percent_milli,
                    c.retention_percent_milli AS contract_retention_percent_milli,
                    p.name AS project_name
             FROM documents d
             JOIN contracts c ON c.id = d.contract_id AND c.org_id = d.org_id
             LEFT JOIN projects p ON p.id = d.project_id AND p.org_id = d.org_id
             WHERE d.org_id = ?
               AND d.kind = 'invoice'
               AND d.contract_id IS NOT NULL
               AND d.archived_at IS NULL
               AND COALESCE(d.status, 'draft') != 'void'
             ORDER BY d.id DESC",
        )
        .await?;
    let mut rows = stmt.query([org_id]).await?;
    let mut all_items = Vec::new();
    let mut affected_items = Vec::new();

    while let Some(row) = rows.next().await? {
        let r = row_to_json(&row)?;
        let currency = r.get("currency").and_then(|v| v.as_str()).unwrap_or("AED");
        let exp = currency_exponent(Some(currency));
        let total_minor = r
            .get("total_minor")
            .and_then(|v| v.as_i64())
            .filter(|&v| v != 0)
            .unwrap_or_else(|| {
                to_minor(r.get("total").and_then(|v| v.as_f64()).unwrap_or(0.0), exp)
            });
        let stored_tax_minor = r.get("tax_amount_minor").and_then(|v| v.as_i64());
        let stored_subtotal_minor = r.get("subtotal_minor").and_then(|v| v.as_i64());
        let stored_discount_minor = r
            .get("discount_amount_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let doc_tax_pct = r.get("tax_percent").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let contract_tax_pct = r
            .get("contract_tax_percent_milli")
            .and_then(|v| v.as_i64())
            .unwrap_or(0) as f64
            / 1000.0;
        let is_retention_release = r
            .get("is_retention_release")
            .and_then(|v| v.as_i64())
            .unwrap_or(0)
            != 0;
        let expected_tax_pct = if doc_tax_pct > 0.0 || is_retention_release {
            doc_tax_pct
        } else {
            contract_tax_pct
        };

        let net_minor = stored_subtotal_minor
            .map(|sub| sub - stored_discount_minor)
            .unwrap_or(total_minor - stored_tax_minor.unwrap_or(0));
        let expected_tax_minor = percent_of(net_minor, expected_tax_pct);

        let ret_pct = r
            .get("retention_percent")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let stored_ret_minor = r
            .get("retention_amount_minor")
            .and_then(|v| v.as_i64())
            .filter(|&v| {
                v != 0
                    || r.get("retention_amount")
                        .and_then(|a| a.as_f64())
                        .unwrap_or(0.0)
                        == 0.0
            })
            .unwrap_or_else(|| {
                to_minor(
                    r.get("retention_amount")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0),
                    exp,
                )
            });
        let expected_pre_vat_ret_minor = percent_of(net_minor, ret_pct);

        let mut issues: Vec<&str> = Vec::new();
        if stored_subtotal_minor.is_none() {
            issues.push("missing_subtotal_breakdown");
        }
        if expected_tax_pct > 0.0 && stored_tax_minor.unwrap_or(0) == 0 && net_minor > 0 {
            issues.push("missing_vat");
        }
        if ret_pct > 0.0 && stored_ret_minor != expected_pre_vat_ret_minor {
            issues.push("retention_calculated_post_vat_or_mismatched");
        }

        let item = json!({
            "invoice_id": r.get("id"),
            "reference": r.get("reference"),
            "status": r.get("status"),
            "issue_date": r.get("issue_date"),
            "project_id": r.get("project_id"),
            "project_name": r.get("project_name"),
            "contract_id": r.get("contract_id"),
            "contract_number": r.get("contract_number"),
            "currency": currency,
            "net_minor": net_minor,
            "stored_tax_amount_minor": stored_tax_minor.unwrap_or(0),
            "expected_tax_percent": expected_tax_pct,
            "expected_tax_amount_minor": expected_tax_minor,
            "stored_total_minor": total_minor,
            "retention_percent": ret_pct,
            "stored_retention_amount_minor": stored_ret_minor,
            "expected_pre_vat_retention_minor": expected_pre_vat_ret_minor,
            "retention_difference_minor": stored_ret_minor - expected_pre_vat_ret_minor,
            "issues": issues,
        });
        if !issues.is_empty() {
            affected_items.push(item.clone());
        }
        all_items.push(item);
    }
    while rows.next().await?.is_some() {}

    Ok(json!({
        "read_only": true,
        "total_contract_invoices": all_items.len(),
        "affected_count": affected_items.len(),
        "affected_invoices": affected_items,
    }))
}
