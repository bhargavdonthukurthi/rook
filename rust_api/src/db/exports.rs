use libsql::{Connection, Value as LibsqlValue};
use std::collections::HashMap;

use crate::db::customer_accounts;
use crate::db::documents::{currency_exponent, currency_requires_external_scale_review, line_total_minor, percent_of};
use crate::db::goods_ledger;
use crate::db::pii::PiiVault;
use crate::db::price_lists;
use crate::db::retail_items;
use crate::db::sales;
use crate::db::suppliers;
use crate::error::AppError;
use crate::export::{
    build_csv, build_tally_sales_xml_for_regime, is_uae_tax_regime, milli_to_decimal,
    minor_to_decimal, phone_cell, safe_filename, sanitize_cell,
};

pub struct ExportResult {
    pub kind: String,
    pub filename: String,
    pub content: Vec<u8>,
    pub is_xml: bool,
    pub rows_count: usize,
    pub applied_filters: Vec<String>,
}

fn yes_no(val: bool) -> &'static str {
    if val { "Yes" } else { "No" }
}

pub async fn org_currency_and_stamp(
    conn: &Connection,
    org_id: i64,
) -> Result<(String, String), AppError> {
    let mut rows = conn
        .query(
            "SELECT currency FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let cur = if let Some(r) = rows.next().await? {
        r.get_value(0)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_else(|| "USD".to_string())
    } else {
        "USD".to_string()
    };
    let stamp = chrono::Utc::now().format("%Y-%m-%d").to_string();
    Ok((cur, stamp))
}

async fn org_export_context(
    conn: &Connection,
    org_id: i64,
) -> Result<(String, String, Option<String>, String), AppError> {
    let mut rows = conn
        .query(
            "SELECT name, currency, meta_json FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let (name, currency, country) = if let Some(r) = rows.next().await? {
        let name = r
            .get_value(0)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_else(|| "Organization".to_string());
        let currency = r
            .get_value(1)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_else(|| "AED".to_string());
        let meta_str = r
            .get_value(2)
            .ok()
            .and_then(|v| v.as_text().map(|s| s.to_string()))
            .unwrap_or_default();
        let meta: serde_json::Value =
            serde_json::from_str(&meta_str).unwrap_or(serde_json::Value::Null);
        let country = meta
            .get("country")
            .or_else(|| meta.get("address_country"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        (name, currency, country)
    } else {
        ("Organization".to_string(), "AED".to_string(), None)
    };
    let stamp = chrono::Utc::now().format("%Y-%m-%d").to_string();
    Ok((name, currency, country, stamp))
}

async fn load_client_tax_ids(conn: &Connection, org_id: i64) -> HashMap<i64, String> {
    let mut map = HashMap::new();
    if let Ok(mut rows) = conn
        .query(
            "SELECT id, meta_json FROM clients WHERE org_id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await
    {
        while let Ok(Some(r)) = rows.next().await {
            let cid = r
                .get_value(0)
                .ok()
                .and_then(|v| v.as_integer().copied())
                .unwrap_or(0);
            let meta_str = r
                .get_value(1)
                .ok()
                .and_then(|v| v.as_text().map(|s| s.to_string()))
                .unwrap_or_default();
            if let Ok(meta) = serde_json::from_str::<serde_json::Value>(&meta_str)
                && let Some(trn) = meta
                    .get("tax_id")
                    .or_else(|| meta.get("trn"))
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
            {
                map.insert(cid, trn.trim().to_string());
            }
        }
    }
    map
}

async fn load_entry_audit_meta(
    conn: &Connection,
    org_id: i64,
) -> HashMap<i64, (String, String, bool)> {
    let mut map = HashMap::new();
    if let Ok(mut rows) = conn
        .query(
            "SELECT e.id, e.meta_json, COALESCE(NULLIF(u.display_name, ''), u.username, '') AS staff \
             FROM account_entries e LEFT JOIN users u ON u.id = e.created_by_user_id WHERE e.org_id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await
    {
        while let Ok(Some(r)) = rows.next().await {
            let eid = r
                .get_value(0)
                .ok()
                .and_then(|v| v.as_integer().copied())
                .unwrap_or(0);
            let meta_str = r
                .get_value(1)
                .ok()
                .and_then(|v| v.as_text().map(|s| s.to_string()))
                .unwrap_or_default();
            let staff = r
                .get_value(2)
                .ok()
                .and_then(|v| v.as_text().map(|s| s.to_string()))
                .unwrap_or_default();
            let meta: serde_json::Value =
                serde_json::from_str(&meta_str).unwrap_or(serde_json::Value::Null);
            let outlet = meta
                .get("outlet")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let salesperson = meta
                .get("salesperson")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&staff)
                .to_string();
            let is_interstate = meta
                .get("is_interstate")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            map.insert(eid, (outlet, salesperson, is_interstate));
        }
    }
    map
}

// ---------------------------------------------------------------------- Customers Export

pub async fn export_customers(
    conn: &Connection,
    org_id: i64,
    q: Option<&str>,
    only_owing: bool,
    overdue: bool,
    include_walk_in: bool,
    price_list_names: bool,
) -> Result<ExportResult, AppError> {
    let (currency, stamp) = org_currency_and_stamp(conn, org_id).await?;

    let page = customer_accounts::list_customer_accounts(
        conn,
        org_id,
        q,
        only_owing,
        overdue,
        include_walk_in,
        100_001,
        0,
        false,
        None,
    )
    .await?;

    let mut extra_rows = conn
        .query(
            "SELECT c.id, c.email, p.name AS price_list_name FROM clients c \
             LEFT JOIN price_lists p ON p.org_id = c.org_id AND p.id = c.price_list_id WHERE c.org_id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;

    let mut extra: HashMap<i64, (Option<String>, Option<String>)> = HashMap::new();
    while let Some(r) = extra_rows.next().await? {
        let cid = r.get_value(0)?.as_integer().copied().unwrap_or(0);
        let email = r.get_value(1)?.as_text().map(|s| s.to_string());
        let pl_name = r.get_value(2)?.as_text().map(|s| s.to_string());
        extra.insert(cid, (email, pl_name));
    }

    let header = [
        "Account ID",
        "Customer",
        "Phone",
        "Email",
        "Price list",
        "Currency",
        "Balance",
        "Overdue",
        "Oldest overdue (days)",
        "Last payment",
        "Last activity",
    ];

    let mut rows = Vec::new();
    let data = page
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    for row in &data {
        let cid = row.get("client_id").and_then(|v| v.as_i64()).unwrap_or(0);
        let name = row.get("name").and_then(|s| s.as_str()).unwrap_or("");
        let phone = row.get("phone").and_then(|s| s.as_str()).unwrap_or("");
        let (email, pl_name) = extra.get(&cid).cloned().unwrap_or((None, None));

        let balance = row
            .get("balance_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let overdue_m = row
            .get("overdue_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let oldest = if overdue_m > 0 {
            row.get("oldest_overdue_days")
                .and_then(|v| v.as_i64())
                .map(|v| v.to_string())
                .unwrap_or_default()
        } else {
            String::new()
        };

        let last_pay = row
            .get("last_payment_date")
            .and_then(|s| s.as_str())
            .unwrap_or("");
        let last_act = row
            .get("last_entry_date")
            .and_then(|s| s.as_str())
            .unwrap_or("");

        rows.push(vec![
            sanitize_cell(&customer_accounts::format_account_code(cid), true),
            sanitize_cell(name, false),
            phone_cell(phone),
            sanitize_cell(email.as_deref().unwrap_or(""), false),
            sanitize_cell(
                if price_list_names {
                    pl_name.as_deref().unwrap_or("")
                } else {
                    ""
                },
                false,
            ),
            sanitize_cell(&currency, false),
            sanitize_cell(&minor_to_decimal(balance, Some(&currency)), true),
            sanitize_cell(&minor_to_decimal(overdue_m, Some(&currency)), true),
            sanitize_cell(&oldest, true),
            sanitize_cell(last_pay, false),
            sanitize_cell(last_act, false),
        ]);
    }

    let mut filters = Vec::new();
    if q.is_some() {
        filters.push("q".to_string());
    }
    if only_owing {
        filters.push("only_owing".to_string());
    }
    if overdue {
        filters.push("overdue".to_string());
    }
    if include_walk_in {
        filters.push("include_walk_in".to_string());
    }

    let count = rows.len();
    Ok(ExportResult {
        kind: "customers".to_string(),
        filename: safe_filename(&format!("customers-{}.csv", stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: filters,
    })
}

// ---------------------------------------------------------------- Account Payments Export

pub async fn export_account_payments(
    conn: &Connection,
    org_id: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
    method: Option<&str>,
    q: Option<&str>,
) -> Result<ExportResult, AppError> {
    let (currency, stamp) = org_currency_and_stamp(conn, org_id).await?;

    let page = customer_accounts::list_account_payments(
        conn, org_id, 100_001, 0, date_from, date_to, method, q,
    )
    .await?;

    let header = [
        "Date",
        "Receipt no",
        "Customer",
        "Method",
        "Currency",
        "Amount",
        "Settles",
        "Note",
    ];

    let mut rows = Vec::new();
    let data = page
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    for r in &data {
        let entry_date = r.get("entry_date").and_then(|s| s.as_str()).unwrap_or("");
        let ref_no = r.get("reference_no").and_then(|s| s.as_str()).unwrap_or("");
        let client_name = r.get("client_name").and_then(|s| s.as_str()).unwrap_or("");
        let meth = r.get("method").and_then(|s| s.as_str()).unwrap_or("");
        let r_cur = r
            .get("currency")
            .and_then(|s| s.as_str())
            .unwrap_or(&currency);
        let amount = r.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let note = r.get("note").and_then(|s| s.as_str()).unwrap_or("");

        let settles_arr = r.get("settles").and_then(|v| v.as_array());
        let mut settles_str = Vec::new();
        if let Some(s_arr) = settles_arr {
            for s in s_arr {
                let s_ref = s.get("reference_no").and_then(|x| x.as_str()).unwrap_or("");
                let s_amt = s.get("amount_minor").and_then(|x| x.as_i64()).unwrap_or(0);
                settles_str.push(format!(
                    "{} {}",
                    s_ref,
                    minor_to_decimal(s_amt, Some(r_cur))
                ));
            }
        }

        rows.push(vec![
            sanitize_cell(entry_date, false),
            sanitize_cell(ref_no, false),
            sanitize_cell(client_name, false),
            sanitize_cell(meth, false),
            sanitize_cell(r_cur, false),
            sanitize_cell(&minor_to_decimal(amount, Some(r_cur)), true),
            sanitize_cell(&settles_str.join("; "), false),
            sanitize_cell(note, false),
        ]);
    }

    let mut filters = Vec::new();
    if date_from.is_some() {
        filters.push("date_from".to_string());
    }
    if date_to.is_some() {
        filters.push("date_to".to_string());
    }
    if method.is_some() {
        filters.push("method".to_string());
    }
    if q.is_some() {
        filters.push("q".to_string());
    }

    let count = rows.len();
    Ok(ExportResult {
        kind: "payments".to_string(),
        filename: safe_filename(&format!("payments-received-{}.csv", stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: filters,
    })
}

// ----------------------------------------------------------------- Customer Statement

pub async fn export_customer_statement(
    conn: &Connection,
    org_id: i64,
    client_id: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
) -> Result<ExportResult, AppError> {
    let stmt =
        customer_accounts::get_customer_statement(conn, org_id, client_id, date_from, date_to)
            .await?;

    let client_name = stmt
        .get("client")
        .and_then(|c| c.get("name"))
        .and_then(|s| s.as_str())
        .unwrap_or("customer");

    let entries = stmt
        .get("entries")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let taxed = stmt.get("tax").is_some();
    let mut header = vec![
        "Date",
        "Reference",
        "Type",
        "Description",
        "Item codes",
        "Method",
        "Due date",
        "Currency",
        "Bill amount",
        "Paid / returned",
        "Running balance",
        "Settled",
        "Remaining",
        "Settled by",
        "Status",
        "Overdue",
    ];
    if taxed {
        header.push("Subtotal");
        header.push("Tax");
    }
    header.push("Note");

    let mut rows = Vec::new();
    for e in &entries {
        let ed = e.get("entry_date").and_then(|s| s.as_str()).unwrap_or("");
        let ref_no = e.get("reference_no").and_then(|s| s.as_str()).unwrap_or("");
        let etype = e.get("entry_type").and_then(|s| s.as_str()).unwrap_or("");
        let lines_arr = e
            .get("lines")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let lines_str = lines_arr
            .iter()
            .filter_map(|l| {
                let desc = l
                    .get("description")
                    .and_then(|d| d.as_str())
                    .unwrap_or("")
                    .trim();
                let sku = l.get("sku").and_then(|s| s.as_str()).unwrap_or("").trim();
                if desc.is_empty() && sku.is_empty() {
                    None
                } else if !sku.is_empty() && !desc.contains(sku) && !desc.is_empty() {
                    Some(format!("{desc} ({sku})"))
                } else if desc.is_empty() {
                    Some(sku.to_string())
                } else {
                    Some(desc.to_string())
                }
            })
            .collect::<Vec<_>>()
            .join(", ");
        let codes_str = lines_arr
            .iter()
            .filter_map(|l| {
                l.get("sku")
                    .and_then(|s| s.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            })
            .collect::<Vec<_>>()
            .join(", ");

        let meth = e.get("method").and_then(|s| s.as_str()).unwrap_or("");
        let due = e.get("due_date").and_then(|s| s.as_str()).unwrap_or("");
        let cur = e.get("currency").and_then(|s| s.as_str()).unwrap_or("USD");
        let direction = e.get("direction").and_then(|s| s.as_str()).unwrap_or("");
        let is_debit = direction == "DEBIT";
        let amount = e.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let running = e
            .get("running_balance_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let settled = e.get("settled_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let remaining = e
            .get("remaining_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let active = e.get("status").and_then(|s| s.as_str()).unwrap_or("") == "active";
        let overdue = e.get("overdue").and_then(|b| b.as_bool()).unwrap_or(false);

        let debit_str = if is_debit {
            minor_to_decimal(amount, Some(cur))
        } else {
            String::new()
        };
        let credit_str = if !is_debit {
            minor_to_decimal(amount, Some(cur))
        } else {
            String::new()
        };
        let running_str = minor_to_decimal(running, Some(cur));
        let settled_str = if is_debit && active {
            minor_to_decimal(settled, Some(cur))
        } else {
            String::new()
        };
        let remaining_str = if is_debit && active {
            minor_to_decimal(remaining, Some(cur))
        } else {
            String::new()
        };

        let mut row = vec![
            sanitize_cell(ed, false),
            sanitize_cell(ref_no, false),
            sanitize_cell(etype, false),
            sanitize_cell(&lines_str, false),
            sanitize_cell(&codes_str, false),
            sanitize_cell(meth, false),
            sanitize_cell(due, false),
            sanitize_cell(cur, false),
            sanitize_cell(&debit_str, true),
            sanitize_cell(&credit_str, true),
            sanitize_cell(&running_str, true),
            sanitize_cell(&settled_str, true),
            sanitize_cell(&remaining_str, true),
            String::new(), // Settled by
            sanitize_cell(if active { "Active" } else { "Void" }, false),
            sanitize_cell(yes_no(overdue), false),
        ];

        if taxed {
            let sub = e
                .get("subtotal_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let tax = e.get("tax_minor").and_then(|v| v.as_i64()).unwrap_or(0);
            row.push(sanitize_cell(&minor_to_decimal(sub, Some(cur)), true));
            row.push(sanitize_cell(&minor_to_decimal(tax, Some(cur)), true));
        }

        row.push(sanitize_cell(
            e.get("note").and_then(|s| s.as_str()).unwrap_or(""),
            false,
        ));
        rows.push(row);
    }

    let end_label = date_to.unwrap_or("statement");
    let filename = safe_filename(&format!("statement-{}-{}.csv", client_name, end_label));

    let mut filters = Vec::new();
    if date_from.is_some() {
        filters.push("from".to_string());
    }
    if date_to.is_some() {
        filters.push("to".to_string());
    }

    let count = rows.len();
    Ok(ExportResult {
        kind: "statement".to_string(),
        filename,
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: filters,
    })
}

// --------------------------------------------------------------------- Sales Exports

pub async fn export_sales_daybook(
    conn: &Connection,
    org_id: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
    client_id: Option<i64>,
    status: Option<&str>,
    payment_method: Option<&str>,
    overdue: bool,
    include_void: bool,
    q: Option<&str>,
    sort: Option<&str>,
) -> Result<ExportResult, AppError> {
    let (_, currency, country, stamp) = org_export_context(conn, org_id).await?;
    let is_uae = is_uae_tax_regime(country.as_deref(), &currency);
    let client_tax_ids = load_client_tax_ids(conn, org_id).await;
    let entry_audit = load_entry_audit_meta(conn, org_id).await;

    let page = sales::list_sales(
        conn,
        org_id,
        date_from,
        date_to,
        client_id,
        status,
        payment_method,
        overdue,
        q,
        sort.unwrap_or("date_desc"),
        include_void,
        100_001,
        0,
    )
    .await?;

    let header: Vec<&str> = if is_uae {
        vec![
            "Date",
            "Bill No",
            "Customer",
            "Customer TRN",
            "Outlet",
            "Salesperson",
            "Currency",
            "Taxable Subtotal",
            "VAT",
            "Invoice Total",
            "Paid Amount",
            "Balance Due",
            "Payment Method",
            "Status",
            "Note",
        ]
    } else {
        vec![
            "Date",
            "Bill No",
            "Customer",
            "Customer GSTIN",
            "Outlet",
            "Salesperson",
            "Currency",
            "Taxable Subtotal",
            "Total Tax",
            "CGST",
            "SGST",
            "IGST",
            "Invoice Total",
            "Paid Amount",
            "Balance Due",
            "Payment Method",
            "Status",
            "Note",
        ]
    };

    let mut rows = Vec::new();
    let data = page
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    for r in &data {
        let cur = r
            .get("currency")
            .and_then(|s| s.as_str())
            .unwrap_or(&currency);
        let eid = r.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let cid = r.get("client_id").and_then(|v| v.as_i64()).unwrap_or(0);
        let customer_tax_id = client_tax_ids.get(&cid).map(|s| s.as_str()).unwrap_or("");
        let (outlet, salesperson, meta_interstate) =
            entry_audit.get(&eid).cloned().unwrap_or_default();

        let total_minor = r.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let tax_minor = r.get("tax_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let subtotal_minor = r
            .get("subtotal_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(total_minor - tax_minor);

        let note = r.get("note").and_then(|s| s.as_str()).unwrap_or("");
        let is_interstate = meta_interstate || note.to_lowercase().contains("inter-state");

        let (cgst, sgst, igst) = if tax_minor > 0 {
            if is_interstate {
                (
                    "0.00".to_string(),
                    "0.00".to_string(),
                    minor_to_decimal(tax_minor, Some(cur)),
                )
            } else {
                let cgst_m = tax_minor / 2;
                let sgst_m = tax_minor - cgst_m;
                (
                    minor_to_decimal(cgst_m, Some(cur)),
                    minor_to_decimal(sgst_m, Some(cur)),
                    "0.00".to_string(),
                )
            }
        } else {
            ("0.00".to_string(), "0.00".to_string(), "0.00".to_string())
        };

        let mut row = vec![
            sanitize_cell(
                r.get("entry_date").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                r.get("reference_no").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                r.get("client_name").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(customer_tax_id, false),
            sanitize_cell(&outlet, false),
            sanitize_cell(&salesperson, false),
            sanitize_cell(cur, false),
            sanitize_cell(&minor_to_decimal(subtotal_minor, Some(cur)), true),
            sanitize_cell(&minor_to_decimal(tax_minor, Some(cur)), true),
        ];
        if !is_uae {
            row.push(sanitize_cell(&cgst, true));
            row.push(sanitize_cell(&sgst, true));
            row.push(sanitize_cell(&igst, true));
        }
        row.extend([
            sanitize_cell(&minor_to_decimal(total_minor, Some(cur)), true),
            sanitize_cell(
                &minor_to_decimal(
                    r.get("settled_minor").and_then(|v| v.as_i64()).unwrap_or(0),
                    Some(cur),
                ),
                true,
            ),
            sanitize_cell(
                &minor_to_decimal(
                    r.get("remaining_minor")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0),
                    Some(cur),
                ),
                true,
            ),
            sanitize_cell(
                r.get("method").and_then(|s| s.as_str()).unwrap_or("Cash"),
                false,
            ),
            sanitize_cell(
                r.get("status").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(note, false),
        ]);
        rows.push(row);
    }

    let count = rows.len();
    Ok(ExportResult {
        kind: "daybook".to_string(),
        filename: safe_filename(&format!("daybook-{}.csv", stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: vec![],
    })
}

pub async fn export_sales_tally(
    conn: &Connection,
    org_id: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
    client_id: Option<i64>,
    status: Option<&str>,
    payment_method: Option<&str>,
    overdue: bool,
    include_void: bool,
    q: Option<&str>,
    sort: Option<&str>,
) -> Result<ExportResult, AppError> {
    let (org_name, currency, country, stamp) = org_export_context(conn, org_id).await?;
    let client_tax_ids = load_client_tax_ids(conn, org_id).await;

    let page = sales::list_sales(
        conn,
        org_id,
        date_from,
        date_to,
        client_id,
        status,
        payment_method,
        overdue,
        q,
        sort.unwrap_or("date_desc"),
        include_void,
        100_001,
        0,
    )
    .await?;

    let mut sales_records = page
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    for rec in &mut sales_records {
        if let Some(obj) = rec.as_object_mut()
            && let Some(cid) = obj.get("client_id").and_then(|v| v.as_i64())
            && let Some(trn) = client_tax_ids.get(&cid)
        {
            obj.insert("customer_tax_id".to_string(), serde_json::json!(trn));
        }
    }

    let xml =
        build_tally_sales_xml_for_regime(&org_name, &currency, country.as_deref(), &sales_records);

    let count = sales_records.len();
    Ok(ExportResult {
        kind: "tally_xml".to_string(),
        filename: safe_filename(&format!("tally-sales-{}.xml", stamp)),
        content: xml.into_bytes(),
        is_xml: true,
        rows_count: count,
        applied_filters: vec![],
    })
}

pub async fn export_sales(
    conn: &Connection,
    org_id: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
    client_id: Option<i64>,
    status: Option<&str>,
    payment_method: Option<&str>,
    overdue: bool,
    include_void: bool,
    q: Option<&str>,
    sort: Option<&str>,
) -> Result<ExportResult, AppError> {
    let (_, stamp) = org_currency_and_stamp(conn, org_id).await?;

    let page = sales::list_sales(
        conn,
        org_id,
        date_from,
        date_to,
        client_id,
        status,
        payment_method,
        overdue,
        q,
        sort.unwrap_or("date_desc"),
        include_void,
        100_001,
        0,
    )
    .await?;

    let header = [
        "Date",
        "Bill no",
        "Customer",
        "Items",
        "Lines",
        "Currency",
        "Amount",
        "Subtotal",
        "Tax",
        "Paid",
        "Remaining",
        "Status",
        "Overdue",
        "Due date",
        "Type",
        "Payment method",
        "Note",
    ];

    let mut rows = Vec::new();
    let data = page
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    for r in &data {
        let cur = r.get("currency").and_then(|s| s.as_str()).unwrap_or("USD");
        let total_minor = r.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let tax_minor = r.get("tax_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let subtotal_minor = r
            .get("subtotal_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(total_minor - tax_minor);

        rows.push(vec![
            sanitize_cell(
                r.get("entry_date").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                r.get("reference_no").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                r.get("client_name").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                r.get("items_summary")
                    .and_then(|s| s.as_str())
                    .unwrap_or(""),
                false,
            ),
            sanitize_cell(
                &r.get("line_count")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0)
                    .to_string(),
                true,
            ),
            sanitize_cell(cur, false),
            sanitize_cell(&minor_to_decimal(total_minor, Some(cur)), true),
            sanitize_cell(&minor_to_decimal(subtotal_minor, Some(cur)), true),
            sanitize_cell(&minor_to_decimal(tax_minor, Some(cur)), true),
            sanitize_cell(
                &minor_to_decimal(
                    r.get("settled_minor").and_then(|v| v.as_i64()).unwrap_or(0),
                    Some(cur),
                ),
                true,
            ),
            sanitize_cell(
                &minor_to_decimal(
                    r.get("remaining_minor")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0),
                    Some(cur),
                ),
                true,
            ),
            sanitize_cell(
                r.get("status").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                yes_no(r.get("overdue").and_then(|b| b.as_bool()).unwrap_or(false)),
                false,
            ),
            sanitize_cell(
                r.get("due_date").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                if r.get("is_cash_sale")
                    .and_then(|b| b.as_bool())
                    .unwrap_or(false)
                {
                    "Cash sale"
                } else {
                    "Credit sale"
                },
                false,
            ),
            sanitize_cell(
                r.get("method").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(r.get("note").and_then(|s| s.as_str()).unwrap_or(""), false),
        ]);
    }

    let count = rows.len();
    Ok(ExportResult {
        kind: "sales".to_string(),
        filename: safe_filename(&format!("sales-{}.csv", stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: vec![],
    })
}

// ---------------------------------------------------------------------- Items Export

pub async fn export_items(
    conn: &Connection,
    org_id: i64,
    show_cost: bool,
    inventory_enabled: bool,
    q: Option<&str>,
    sku: Option<&str>,
    barcode: Option<&str>,
    category: Option<&str>,
    archived: bool,
    track_stock: Option<bool>,
    stock: Option<&str>,
) -> Result<ExportResult, AppError> {
    let (currency, stamp) = org_currency_and_stamp(conn, org_id).await?;

    let page = retail_items::list_items(
        conn,
        org_id,
        inventory_enabled,
        q,
        sku,
        barcode,
        category,
        archived,
        track_stock,
        stock,
        100_001,
        0,
    )
    .await?;

    let mut header = vec![
        "Item", "SKU", "Barcode", "Category", "Unit", "Currency", "Price",
    ];
    if show_cost {
        header.push("Cost");
    }
    header.push("Tax rate (%)");
    header.push("Tracks stock");
    if inventory_enabled {
        header.push("Stock on hand");
    }
    header.push("Reorder level");
    header.push("Status");

    let mut rows = Vec::new();
    let data = page
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    for r in &data {
        let price = r.get("price_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let mut row = vec![
            sanitize_cell(r.get("name").and_then(|s| s.as_str()).unwrap_or(""), false),
            sanitize_cell(r.get("sku").and_then(|s| s.as_str()).unwrap_or(""), false),
            sanitize_cell(
                r.get("barcode").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                r.get("category").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(r.get("unit").and_then(|s| s.as_str()).unwrap_or(""), false),
            sanitize_cell(&currency, false),
            sanitize_cell(&minor_to_decimal(price, Some(&currency)), true),
        ];

        if show_cost {
            let cost = r.get("cost_price_minor").and_then(|v| v.as_i64());
            row.push(sanitize_cell(
                &cost
                    .map(|c| minor_to_decimal(c, Some(&currency)))
                    .unwrap_or_default(),
                true,
            ));
        }

        let tax_rate = r
            .get("tax_rate")
            .and_then(|v| v.as_f64())
            .map(|f| format!("{:.2}", f))
            .unwrap_or_default();
        row.push(sanitize_cell(&tax_rate, true));
        row.push(sanitize_cell(
            yes_no(
                r.get("track_stock")
                    .and_then(|b| b.as_bool())
                    .unwrap_or(false),
            ),
            false,
        ));

        if inventory_enabled {
            let on_hand = r
                .get("stock_on_hand_milli")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            row.push(sanitize_cell(&milli_to_decimal(on_hand), true));
        }

        let reorder = r
            .get("reorder_level_milli")
            .and_then(|v| v.as_i64())
            .map(milli_to_decimal)
            .unwrap_or_default();
        row.push(sanitize_cell(&reorder, true));
        row.push(sanitize_cell(
            if r.get("archived_at").is_some() {
                "Archived"
            } else {
                "Active"
            },
            false,
        ));

        rows.push(row);
    }

    let count = rows.len();
    Ok(ExportResult {
        kind: "items".to_string(),
        filename: safe_filename(&format!("items-{}.csv", stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: vec![],
    })
}

// ---------------------------------------------------------------------- Stock Export

pub async fn export_stock(
    conn: &Connection,
    org_id: i64,
    show_cost: bool,
    q: Option<&str>,
    category: Option<&str>,
    stock_filter: Option<&str>,
) -> Result<ExportResult, AppError> {
    let (currency, stamp) = org_currency_and_stamp(conn, org_id).await?;

    let page = retail_items::list_items(
        conn,
        org_id,
        true,
        q,
        None,
        None,
        category,
        false,
        Some(true),
        stock_filter,
        100_001,
        0,
    )
    .await?;

    let mut header = vec![
        "Item",
        "SKU",
        "Category",
        "Unit",
        "Stock on hand",
        "Reorder level",
        "Low stock",
        "Status",
    ];
    if show_cost {
        header.push("Currency");
        header.push("Unit cost");
        header.push("Stock value");
    }

    let mut rows = Vec::new();
    let data = page
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    for r in &data {
        let on_hand = r
            .get("stock_on_hand_milli")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let reorder = r.get("reorder_level_milli").and_then(|v| v.as_i64());
        let low = reorder.map(|ro| on_hand <= ro).unwrap_or(false);

        let mut row = vec![
            sanitize_cell(r.get("name").and_then(|s| s.as_str()).unwrap_or(""), false),
            sanitize_cell(r.get("sku").and_then(|s| s.as_str()).unwrap_or(""), false),
            sanitize_cell(
                r.get("category").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(r.get("unit").and_then(|s| s.as_str()).unwrap_or(""), false),
            sanitize_cell(&milli_to_decimal(on_hand), true),
            sanitize_cell(&reorder.map(milli_to_decimal).unwrap_or_default(), true),
            sanitize_cell(yes_no(low), false),
            sanitize_cell(
                if r.get("archived_at").is_some() {
                    "Archived"
                } else {
                    "Active"
                },
                false,
            ),
        ];

        if show_cost {
            let cost = r.get("cost_price_minor").and_then(|v| v.as_i64());
            let val = cost.map(|c| {
                if on_hand > 0 {
                    (on_hand * c + 500) / 1000
                } else {
                    0
                }
            });
            row.push(sanitize_cell(&currency, false));
            row.push(sanitize_cell(
                &cost
                    .map(|c| minor_to_decimal(c, Some(&currency)))
                    .unwrap_or_default(),
                true,
            ));
            row.push(sanitize_cell(
                &val.map(|v| minor_to_decimal(v, Some(&currency)))
                    .unwrap_or_default(),
                true,
            ));
        }

        rows.push(row);
    }

    let count = rows.len();
    Ok(ExportResult {
        kind: "stock".to_string(),
        filename: safe_filename(&format!("stock-{}.csv", stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: vec![],
    })
}

// ----------------------------------------------------------------- Price List Export

pub async fn export_price_list(
    conn: &Connection,
    org_id: i64,
    price_list_id: i64,
    q: Option<&str>,
    category: Option<&str>,
    only_overridden: bool,
    archived: bool,
) -> Result<ExportResult, AppError> {
    let (currency, stamp) = org_currency_and_stamp(conn, org_id).await?;
    let listing = price_lists::get_price_list(conn, org_id, price_list_id).await?;
    let list_name = listing
        .get("name")
        .and_then(|s| s.as_str())
        .unwrap_or("price-list");

    let page = price_lists::list_price_list_items(
        conn,
        org_id,
        price_list_id,
        q,
        category,
        only_overridden,
        archived,
        100_001,
        0,
    )
    .await?;

    let header = [
        "Item",
        "SKU",
        "Category",
        "Unit",
        "Currency",
        "Base price",
        "List price",
        "Effective price",
    ];

    let mut rows = Vec::new();
    let data = page
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    for r in &data {
        let base_p = r
            .get("base_price_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let list_p = r.get("price_minor").and_then(|v| v.as_i64());
        let eff_p = r
            .get("effective_price_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(base_p);

        rows.push(vec![
            sanitize_cell(r.get("name").and_then(|s| s.as_str()).unwrap_or(""), false),
            sanitize_cell(r.get("sku").and_then(|s| s.as_str()).unwrap_or(""), false),
            sanitize_cell(
                r.get("category").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(r.get("unit").and_then(|s| s.as_str()).unwrap_or(""), false),
            sanitize_cell(&currency, false),
            sanitize_cell(&minor_to_decimal(base_p, Some(&currency)), true),
            sanitize_cell(
                &list_p
                    .map(|p| minor_to_decimal(p, Some(&currency)))
                    .unwrap_or_default(),
                true,
            ),
            sanitize_cell(&minor_to_decimal(eff_p, Some(&currency)), true),
        ]);
    }

    let count = rows.len();
    Ok(ExportResult {
        kind: "price_list".to_string(),
        filename: safe_filename(&format!("price-list-{}-{}.csv", list_name, stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: vec![],
    })
}

// ----------------------------------------------------------------- Goods Held Export

pub async fn export_goods(
    conn: &Connection,
    org_id: i64,
    client_id: Option<i64>,
    status: Option<&str>,
    q: Option<&str>,
) -> Result<ExportResult, AppError> {
    let (_, stamp) = org_currency_and_stamp(conn, org_id).await?;

    let page =
        goods_ledger::list_goods_ledger(conn, org_id, client_id, status, q, None, 100_001, 0)
            .await?;

    let header = [
        "Received",
        "Customer",
        "Description",
        "Unit",
        "Received qty",
        "Released qty",
        "Held qty",
        "Status",
        "Ticket",
        "Note",
    ];

    let mut rows = Vec::new();
    let data = page
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    for r in &data {
        let rec_qty = r
            .get("quantity_milli")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let rel_qty = r
            .get("released_milli")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let held_qty = r.get("held_milli").and_then(|v| v.as_i64()).unwrap_or(0);

        rows.push(vec![
            sanitize_cell(
                r.get("entry_date").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                r.get("client_name").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                r.get("description").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(r.get("unit").and_then(|s| s.as_str()).unwrap_or(""), false),
            sanitize_cell(&milli_to_decimal(rec_qty), true),
            sanitize_cell(&milli_to_decimal(rel_qty), true),
            sanitize_cell(&milli_to_decimal(held_qty), true),
            sanitize_cell(
                r.get("status").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                r.get("ticket_ref").and_then(|s| s.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(r.get("note").and_then(|s| s.as_str()).unwrap_or(""), false),
        ]);
    }

    let count = rows.len();
    Ok(ExportResult {
        kind: "goods".to_string(),
        filename: safe_filename(&format!("goods-held-{}.csv", stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: vec![],
    })
}

pub async fn export_documents(
    conn: &Connection,
    org_id: i64,
    kind: &str,
    status: Option<&str>,
    date_from: Option<&str>,
    date_to: Option<&str>,
) -> Result<ExportResult, AppError> {
    export_documents_filtered(conn, org_id, kind, &DocumentExportFilters {
        status, date_from, date_to, ..Default::default()
    }).await
}

#[derive(Clone, Copy, Default)]
pub struct DocumentExportFilters<'a> {
    pub status: Option<&'a str>,
    pub date_from: Option<&'a str>,
    pub date_to: Option<&'a str>,
    pub archived: Option<bool>,
    pub client_name: Option<&'a str>,
    pub search: Option<&'a str>,
    pub today: Option<&'a str>,
    pub po_number: Option<&'a str>,
    pub currency: Option<&'a str>,
    pub total_min_minor: Option<i64>,
    pub total_max_minor: Option<i64>,
    pub balance_min_minor: Option<i64>,
    pub balance_max_minor: Option<i64>,
    pub due_from: Option<&'a str>,
    pub due_to: Option<&'a str>,
    pub overdue_min_days: Option<i64>,
    pub retention_status: Option<&'a str>,
}

pub async fn export_documents_filtered(
    conn: &Connection,
    org_id: i64,
    kind: &str,
    filters: &DocumentExportFilters<'_>,
) -> Result<ExportResult, AppError> {
    let DocumentExportFilters { status, date_from, date_to, archived, client_name, search, .. } = *filters;
    let (_, currency, country, stamp) = org_export_context(conn, org_id).await?;
    let is_uae = is_uae_tax_regime(country.as_deref(), &currency);

    // Reuse list validation so an export cannot silently ignore an invalid filter.
    if archived.is_some() {
        let advanced = crate::db::documents::DocumentAdvancedFilters {
            currency: filters.currency,
            total_min_minor: filters.total_min_minor,
            total_max_minor: filters.total_max_minor,
            balance_min_minor: filters.balance_min_minor,
            balance_max_minor: filters.balance_max_minor,
            due_from: filters.due_from,
            due_to: filters.due_to,
            overdue_min_days: filters.overdue_min_days,
            retention_status: filters.retention_status,
            archived, status, client_name,
            issue_from: date_from, issue_to: date_to,
            ..Default::default()
        };
        crate::db::documents::list_by_org_and_kind_paged(
            conn, org_id, kind, None, search, filters.po_number, advanced, 1, 0, true,
        ).await?;
    }

    let mut sql = format!("SELECT id, client_id, kind, debit_note_source_id, reference, recipient, client_email, status, issue_date, due_date, \
        currency, subtotal_minor, discount_amount_minor, tax_percent, tax_amount_minor, retention_amount_minor, \
        shipping_charges_minor, adjustment_minor, round_off_minor, meta_json AS export_meta_raw, \
        total_minor, balance_due_minor, total, balance_due, project, \
        CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.client_tax_id') ELSE NULL END AS document_client_tax_id, \
        CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.quote_pricing_mode') ELSE NULL END AS quote_pricing_mode, \
        ({}) AS quote_pricing_valid \
        FROM documents WHERE org_id = ? AND kind = ?", crate::db::documents::QUOTE_PRICING_VALID_SQL);
    let mut args = vec![
        LibsqlValue::Integer(org_id),
        LibsqlValue::Text(kind.to_string()),
    ];
    if let Some(archived) = archived {
        sql.push_str(if archived { " AND archived_at IS NOT NULL" } else { " AND archived_at IS NULL" });
    }
    if let Some(st) = status.map(str::trim).filter(|s| !s.is_empty() && *s != "all") {
        match (kind, st, archived.is_some()) {
            ("quote", "pending", true) => sql.push_str(" AND status IN ('open', 'pending_approval')"),
            ("quote", "approved", true) => sql.push_str(" AND status IN ('approved', 'paid')"),
            ("invoice", "unpaid", true) => sql.push_str(" AND COALESCE(balance_due_minor, balance_due, 0) > 0 AND status NOT IN ('draft', 'open', 'pending_approval', 'void', 'paid')"),
            ("invoice", "paid", true) => sql.push_str(" AND (status = 'paid' OR (status NOT IN ('draft', 'open', 'pending_approval', 'void') AND COALESCE(balance_due_minor, balance_due, 0) = 0))"),
            ("invoice", "overdue", true) => {
                sql.push_str(" AND status NOT IN ('draft', 'open', 'pending_approval', 'paid', 'void') AND COALESCE(balance_due_minor, balance_due, 0) > 0 AND due_date IS NOT NULL AND due_date != '' AND substr(due_date, 1, 10) < ?");
                let org_today = crate::db::customer_accounts::org_today(conn, org_id).await?;
                args.push(LibsqlValue::Text(org_today));
            }
            _ => {
                sql.push_str(" AND status = ?");
                args.push(LibsqlValue::Text(st.to_string()));
            }
        }
    }
    let safe_meta = "CASE WHEN json_valid(meta_json) THEN meta_json ELSE '{}' END";
    if let Some(client) = client_name.map(str::trim).filter(|value| !value.is_empty()) {
        sql.push_str(&format!(" AND (TRIM(COALESCE(recipient, '')) = ? OR (CASE WHEN json_type({safe_meta}) = 'object' AND json_type({safe_meta}, '$.client_display_name') = 'text' THEN TRIM(json_extract({safe_meta}, '$.client_display_name')) ELSE NULL END) = ?)"));
        args.push(LibsqlValue::Text(client.to_string()));
        args.push(LibsqlValue::Text(client.to_string()));
    }
    if let Some(q) = search.map(str::trim).filter(|value| !value.is_empty()) {
        let escaped = q.to_lowercase().replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
        let like = format!("%{escaped}%");
        sql.push_str(&format!(" AND (LOWER(COALESCE(reference, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(recipient, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(project, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(status, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(CASE WHEN json_type({safe_meta}) = 'object' AND json_type({safe_meta}, '$.client_display_name') = 'text' THEN json_extract({safe_meta}, '$.client_display_name') ELSE NULL END, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(CASE WHEN json_type({safe_meta}) = 'object' AND json_type({safe_meta}, '$.po_number') = 'text' THEN json_extract({safe_meta}, '$.po_number') ELSE NULL END, '')) LIKE ? ESCAPE '\\')"));
        for _ in 0..6 { args.push(LibsqlValue::Text(like.clone())); }
    }
    if let Some(po) = filters.po_number.map(str::trim).filter(|value| !value.is_empty()) {
        sql.push_str(&format!(" AND (CASE WHEN json_type({safe_meta}) = 'object' AND json_type({safe_meta}, '$.po_number') = 'text' THEN json_extract({safe_meta}, '$.po_number') ELSE NULL END) = ?"));
        args.push(LibsqlValue::Text(po.to_string()));
    }
    if let Some(cur) = filters.currency.map(str::trim).filter(|value| !value.is_empty()) {
        sql.push_str(" AND UPPER(currency) = ?");
        args.push(LibsqlValue::Text(cur.to_uppercase()));
    }
    if kind == "quote" && (filters.total_min_minor.is_some() || filters.total_max_minor.is_some()) {
        sql.push_str(&format!(" AND ({}) = 1 AND COALESCE(json_extract({safe_meta}, '$.quote_pricing_mode'), '') != 'rates_only'", crate::db::documents::QUOTE_PRICING_VALID_SQL));
    }
    for (column, operator, value) in [
        ("total_minor", ">=", filters.total_min_minor),
        ("total_minor", "<=", filters.total_max_minor),
        ("balance_due_minor", ">=", filters.balance_min_minor),
        ("balance_due_minor", "<=", filters.balance_max_minor),
    ] {
        if let Some(value) = value {
            sql.push_str(&format!(" AND {column} {operator} ?"));
            args.push(LibsqlValue::Integer(value));
        }
    }
    if let Some(from) = filters.due_from.map(str::trim).filter(|value| !value.is_empty()) {
        sql.push_str(" AND SUBSTR(COALESCE(due_date, ''), 1, 10) >= ?");
        args.push(LibsqlValue::Text(from.to_string()));
    }
    if let Some(to) = filters.due_to.map(str::trim).filter(|value| !value.is_empty()) {
        sql.push_str(" AND due_date IS NOT NULL AND SUBSTR(due_date, 1, 10) <= ?");
        args.push(LibsqlValue::Text(to.to_string()));
    }
    if let Some(retention) = filters.retention_status.map(str::trim).filter(|value| !value.is_empty()) {
        sql.push_str(" AND retention_percent > 0 AND retention_status = ?");
        args.push(LibsqlValue::Text(retention.to_string()));
    }
    if let Some(days) = filters.overdue_min_days {
        let org_today = crate::db::customer_accounts::org_today(conn, org_id).await?;
        let cutoff = crate::db::customer_accounts::add_days(&org_today, -days);
        sql.push_str(" AND archived_at IS NULL AND status IN ('approved', 'overdue', 'partially_paid') AND balance_due_minor > 0 AND due_date IS NOT NULL AND length(SUBSTR(due_date, 1, 10)) = 10 AND SUBSTR(due_date, 1, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND SUBSTR(due_date, 1, 10) <= ?");
        args.push(LibsqlValue::Text(cutoff));
    }
    if let Some(df) = date_from.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(if archived.is_some() { " AND substr(COALESCE(issue_date, ''), 1, 10) >= ?" } else { " AND COALESCE(substr(issue_date, 1, 10), substr(created_at, 1, 10)) >= ?" });
        args.push(LibsqlValue::Text(df.to_string()));
    }
    if let Some(dt) = date_to.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(if archived.is_some() { " AND substr(COALESCE(issue_date, ''), 1, 10) <= ?" } else { " AND COALESCE(substr(issue_date, 1, 10), substr(created_at, 1, 10)) <= ?" });
        args.push(LibsqlValue::Text(dt.to_string()));
    }
    sql.push_str(" ORDER BY COALESCE(issue_date, created_at) DESC, id DESC LIMIT 100001");

    let trn_header = if is_uae {
        "Customer TRN"
    } else {
        "Customer Tax ID"
    };
    let tax_header = if is_uae { "VAT Amount" } else { "Tax Amount" };
    let header = [
        "Reference",
        "Kind",
        "Status",
        "Issue Date",
        "Due Date",
        "Customer",
        trn_header,
        "Project",
        "Currency",
        "Subtotal",
        "Discount",
        "Tax %",
        tax_header,
        "Shipping",
        "Adjustment",
        "Round Off",
        "Post-tax Adjustments",
        "Post-tax Adjustment Details (JSON)",
        "Retention Held",
        "Total",
        "Balance Due",
    ];

    let mut rows = Vec::new();
    let mut q_rows = conn.query(&sql, args).await?;
    while let Some(row) = q_rows.next().await? {
        if rows.len() >= 100_000 {
            return Err(AppError::UnprocessableEntity(
                "Too many documents to export. Narrow the date range or filters.".to_string(),
            ));
        }
        let j = crate::db::row::row_to_json(&row)?;
        let cur = j
            .get("currency")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(&currency);
        let customer_trn = j.get("document_client_tax_id").and_then(|v| v.as_str()).unwrap_or("");
        let pricing_unknown = kind == "quote" && j.get("quote_pricing_valid").and_then(|v| v.as_i64()) != Some(1);
        let rates_only = kind == "quote" && j.get("quote_pricing_mode").and_then(|v| v.as_str()) == Some("rates_only");
        let amount = |field: &str| {
            if rates_only || pricing_unknown { String::new() } else {
                j.get(field).and_then(|v| v.as_i64()).map(|minor| minor_to_decimal(minor, Some(cur))).unwrap_or_default()
            }
        };
        let (post_tax_total, post_tax_details) = if rates_only || pricing_unknown {
            (String::new(), String::new())
        } else {
            let review = || AppError::UnprocessableEntity("Review the saved post-tax adjustments before exporting.".into());
            let raw = j.get("export_meta_raw").and_then(|value| value.as_str()).ok_or_else(review)?;
            let meta: serde_json::Value = serde_json::from_str(raw).map_err(|_| review())?;
            let meta = meta.as_object().ok_or_else(review)?;
            let mut total = 0_i64;
            let mut details = Vec::new();
            if let Some(value) = meta.get("post_tax_adjustments").filter(|value| !value.is_null()) {
                let entries = value.as_array().filter(|items| items.len() <= 20).ok_or_else(review)?;
                for entry in entries {
                    let label = entry.get("label").and_then(|value| value.as_str()).filter(|label| !label.trim().is_empty()).ok_or_else(review)?;
                    let minor = entry.get("amount_minor").and_then(|value| value.as_i64()).ok_or_else(review)?;
                    total = total.checked_add(minor).ok_or_else(review)?;
                    details.push(serde_json::json!({"label": label, "amount": minor_to_decimal(minor, Some(cur))}));
                }
            }
            (minor_to_decimal(total, Some(cur)), serde_json::Value::Array(details).to_string())
        };
        rows.push(vec![
            sanitize_cell(
                j.get("reference").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                if pricing_unknown { "quote_pricing_unknown" } else if rates_only { "quote_rates_only" } else if j.get("debit_note_source_id").and_then(|v| v.as_i64()).is_some() { "debit_note" } else { j.get("kind").and_then(|v| v.as_str()).unwrap_or(kind) },
                false,
            ),
            sanitize_cell(
                j.get("status").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("issue_date").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("due_date").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("recipient").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(customer_trn, false),
            sanitize_cell(
                j.get("project").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(cur, false),
            sanitize_cell(
                &amount("subtotal_minor"),
                true,
            ),
            sanitize_cell(
                &amount("discount_amount_minor"),
                true,
            ),
            sanitize_cell(
                &format!(
                    "{:.2}",
                    j.get("tax_percent").and_then(|v| v.as_f64()).unwrap_or(0.0)
                ),
                true,
            ),
            sanitize_cell(
                &amount("tax_amount_minor"),
                true,
            ),
            sanitize_cell(&amount("shipping_charges_minor"), true),
            sanitize_cell(&amount("adjustment_minor"), true),
            sanitize_cell(&amount("round_off_minor"), true),
            sanitize_cell(&post_tax_total, true),
            sanitize_cell(&post_tax_details, false),
            sanitize_cell(
                &amount("retention_amount_minor"),
                true,
            ),
            sanitize_cell(
                &amount("total_minor"),
                true,
            ),
            sanitize_cell(
                &amount("balance_due_minor"),
                true,
            ),
        ]);
    }

    let count = rows.len();
    let filters_applied = *filters;
    let mut filters = Vec::new();
    if status.is_some() { filters.push("status".to_string()); }
    if date_from.is_some() { filters.push("date_from".to_string()); }
    if date_to.is_some() { filters.push("date_to".to_string()); }
    if archived.is_some() { filters.push("archived".to_string()); }
    if client_name.is_some() { filters.push("client".to_string()); }
    if search.is_some() { filters.push("search".to_string()); }
    if filters_applied.po_number.is_some() { filters.push("po_number".to_string()); }
    if filters_applied.currency.is_some() { filters.push("currency".to_string()); }
    if filters_applied.total_min_minor.is_some() || filters_applied.total_max_minor.is_some() { filters.push("total_range".to_string()); }
    if filters_applied.balance_min_minor.is_some() || filters_applied.balance_max_minor.is_some() { filters.push("balance_range".to_string()); }
    if filters_applied.due_from.is_some() || filters_applied.due_to.is_some() { filters.push("due_date_range".to_string()); }
    if filters_applied.overdue_min_days.is_some() { filters.push("overdue_age".to_string()); }
    if filters_applied.retention_status.is_some() { filters.push("retention_status".to_string()); }
    Ok(ExportResult {
        kind: format!("documents_{}", kind),
        filename: safe_filename(&format!("{}-{}.csv", kind, stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: filters,
    })
}

pub async fn export_invoice_payments(
    conn: &Connection,
    org_id: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
) -> Result<ExportResult, AppError> {
    let (currency, stamp) = org_currency_and_stamp(conn, org_id).await?;
    let mut sql = "SELECT p.id, p.invoice_id, p.amount_minor, COALESCE(p.unapplied_minor, 0) AS unapplied_minor, \
        p.payment_group_id, p.payment_date, p.method, p.notes, (SELECT r.id FROM customer_credit_receipts r WHERE r.org_id = p.org_id AND r.legacy_payment_id = p.id AND r.reversed_at IS NULL) AS legacy_credit_id, \
        d.reference AS invoice_ref, d.recipient AS client_name, d.currency \
        FROM invoice_payments p JOIN documents d ON d.id = p.invoice_id WHERE p.org_id = ?"
        .to_string();
    let mut args = vec![LibsqlValue::Integer(org_id)];
    if let Some(df) = date_from.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND substr(p.payment_date, 1, 10) >= ?");
        args.push(LibsqlValue::Text(df.to_string()));
    }
    if let Some(dt) = date_to.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND substr(p.payment_date, 1, 10) <= ?");
        args.push(LibsqlValue::Text(dt.to_string()));
    }
    sql.push_str(" ORDER BY p.payment_date DESC, p.id DESC LIMIT 100000");

    let header = [
        "Payment Date",
        "Invoice Ref",
        "Customer",
        "Currency",
        "Amount Allocated",
        "Unapplied Credit",
        "Transferred Credit ID",
        "Method",
        "Payment Group",
        "Notes",
    ];
    let mut rows = Vec::new();
    let mut q_rows = conn.query(&sql, args).await?;
    while let Some(row) = q_rows.next().await? {
        let j = crate::db::row::row_to_json(&row)?;
        let cur = j
            .get("currency")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(&currency);
        rows.push(vec![
            sanitize_cell(
                j.get("payment_date").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("invoice_ref").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("client_name").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(cur, false),
            sanitize_cell(
                &minor_to_decimal(
                    j.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0),
                    Some(cur),
                ),
                true,
            ),
            sanitize_cell(
                &minor_to_decimal(
                    j.get("unapplied_minor")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0),
                    Some(cur),
                ),
                true,
            ),
            sanitize_cell(
                &j.get("legacy_credit_id").and_then(|v| v.as_i64()).map(|v| v.to_string()).unwrap_or_default(),
                true,
            ),
            sanitize_cell(
                j.get("method").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("payment_group_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                false,
            ),
            sanitize_cell(j.get("notes").and_then(|v| v.as_str()).unwrap_or(""), false),
        ]);
    }
    let count = rows.len();
    Ok(ExportResult {
        kind: "invoice_payments".to_string(),
        filename: safe_filename(&format!("invoice-payments-{}.csv", stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: vec![],
    })
}

pub async fn export_purchases(
    conn: &Connection,
    org_id: i64,
    supplier_id: Option<i64>,
    date_from: Option<&str>,
    date_to: Option<&str>,
) -> Result<ExportResult, AppError> {
    let (_, currency, country, stamp) = org_export_context(conn, org_id).await?;
    let is_uae = is_uae_tax_regime(country.as_deref(), &currency);
    let has_status = crate::db::table_columns(conn, "purchase_entries")
        .await
        .map(|cols| cols.contains("status"))
        .unwrap_or(false);
    let mut sql = "SELECT pe.entry_date, pe.due_date, pe.reference_no, pe.entry_type, pe.currency, \
        pe.amount_minor, COALESCE(pe.tax_minor, 0) AS tax_minor, COALESCE(pe.tax_rate, 0) AS tax_rate, \
        COALESCE(pe.tax_category, 'standard') AS tax_category, pe.method, pe.note, \
        s.name AS supplier_name, COALESCE(s.tax_id, '') AS supplier_tax_id \
        FROM purchase_entries pe JOIN suppliers s ON s.id = pe.supplier_id AND s.org_id = pe.org_id \
        WHERE pe.org_id = ?"
        .to_string();
    if has_status {
        sql.push_str(" AND COALESCE(pe.status, 'POSTED') != 'VOID'");
    }
    let mut args = vec![LibsqlValue::Integer(org_id)];
    if let Some(sid) = supplier_id {
        sql.push_str(" AND pe.supplier_id = ?");
        args.push(LibsqlValue::Integer(sid));
    }
    if let Some(df) = date_from.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND substr(pe.entry_date, 1, 10) >= ?");
        args.push(LibsqlValue::Text(df.to_string()));
    }
    if let Some(dt) = date_to.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND substr(pe.entry_date, 1, 10) <= ?");
        args.push(LibsqlValue::Text(dt.to_string()));
    }
    sql.push_str(" ORDER BY pe.entry_date DESC, pe.id DESC LIMIT 100000");

    let trn_col = if is_uae {
        "Supplier TRN"
    } else {
        "Supplier Tax ID"
    };
    let tax_col = if is_uae { "Input VAT" } else { "Input Tax" };
    let header = [
        "Date",
        "Due Date",
        "Reference",
        "Type",
        "Supplier",
        trn_col,
        "Currency",
        "Amount",
        tax_col,
        "Tax Rate %",
        "Tax Category",
        "Method",
        "Note",
    ];
    let mut rows = Vec::new();
    let mut q_rows = conn.query(&sql, args).await?;
    while let Some(row) = q_rows.next().await? {
        let j = crate::db::row::row_to_json(&row)?;
        let cur = j
            .get("currency")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(&currency);
        rows.push(vec![
            sanitize_cell(
                j.get("entry_date").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("due_date").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("reference_no").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("entry_type").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("supplier_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("supplier_tax_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                false,
            ),
            sanitize_cell(cur, false),
            sanitize_cell(
                &minor_to_decimal(
                    j.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0),
                    Some(cur),
                ),
                true,
            ),
            sanitize_cell(
                &minor_to_decimal(
                    j.get("tax_minor").and_then(|v| v.as_i64()).unwrap_or(0),
                    Some(cur),
                ),
                true,
            ),
            sanitize_cell(
                &format!(
                    "{:.2}",
                    j.get("tax_rate").and_then(|v| v.as_f64()).unwrap_or(0.0)
                ),
                true,
            ),
            sanitize_cell(
                j.get("tax_category")
                    .and_then(|v| v.as_str())
                    .unwrap_or("standard"),
                false,
            ),
            sanitize_cell(
                j.get("method").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(j.get("note").and_then(|v| v.as_str()).unwrap_or(""), false),
        ]);
    }
    let count = rows.len();
    Ok(ExportResult {
        kind: "purchases".to_string(),
        filename: safe_filename(&format!("purchases-{}.csv", stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: vec![],
    })
}

async fn load_b2b_for_accounting(
    conn: &Connection,
    org_id: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
    include_credit_notes: bool,
) -> Result<Vec<serde_json::Value>, AppError> {
    let mut sql =
        "SELECT id, client_id, kind, debit_note_source_id, reference, recipient, client_email, client_address, \
        status, issue_date, due_date, currency, items_json AS accounting_items_raw, tax_percent, tax_amount_minor, prices_include_tax, \
        subtotal_minor, discount_amount_minor, shipping_charges_minor, adjustment_minor, round_off_minor, total_minor, payment_terms, notes, meta_json AS accounting_meta_raw, \
        CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.client_tax_id') ELSE NULL END AS document_client_tax_id, \
        CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.source_invoice_reference') ELSE NULL END AS source_invoice_reference \
        FROM documents WHERE org_id = ? \
        AND archived_at IS NULL AND status NOT IN ('draft', 'open', 'pending_approval', 'void')"
            .to_string();
    sql.push_str(if include_credit_notes {
        " AND kind IN ('invoice', 'credit_note')"
    } else {
        " AND kind = 'invoice'"
    });
    let mut args = vec![LibsqlValue::Integer(org_id)];
    if let Some(df) = date_from.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND COALESCE(substr(issue_date, 1, 10), substr(created_at, 1, 10)) >= ?");
        args.push(LibsqlValue::Text(df.to_string()));
    }
    if let Some(dt) = date_to.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND COALESCE(substr(issue_date, 1, 10), substr(created_at, 1, 10)) <= ?");
        args.push(LibsqlValue::Text(dt.to_string()));
    }
    sql.push_str(" ORDER BY COALESCE(issue_date, created_at) ASC, id ASC LIMIT 100001");

    let mut q_rows = conn.query(&sql, args).await?;
    let mut list = Vec::new();
    while let Some(r) = q_rows.next().await? {
        if list.len() >= 100_000 {
            return Err(AppError::UnprocessableEntity(
                "Too many documents to export. Narrow the date range.".to_string(),
            ));
        }
        let mut doc = crate::db::row::row_to_json(&r)?;
        let id = doc.get("id").and_then(|value| value.as_i64());
        let object = doc.as_object_mut().ok_or_else(|| AppError::Internal("Accounting document is invalid.".into()))?;
        let metadata_raw = object.remove("accounting_meta_raw").and_then(|value| value.as_str().map(str::to_string))
            .ok_or_else(|| accounting_review_error_for_id(id))?;
        let metadata: serde_json::Value = serde_json::from_str(&metadata_raw)
            .map_err(|_| accounting_review_error_for_id(id))?;
        let adjustments = metadata.as_object().ok_or_else(|| accounting_review_error_for_id(id))?.get("post_tax_adjustments");
        if !matches!(adjustments, None | Some(serde_json::Value::Null))
            && !adjustments.and_then(serde_json::Value::as_array).is_some_and(Vec::is_empty)
        {
            // These formats do not yet have a verified mapping for separate
            // post-tax amounts, even if their net sum happens to be zero.
            return Err(accounting_review_error_for_id(id));
        }
        let raw = object.remove("accounting_items_raw").and_then(|value| value.as_str().map(str::to_string))
            .ok_or_else(|| accounting_review_error_for_id(id))?;
        let items: serde_json::Value = serde_json::from_str(&raw)
            .map_err(|_| accounting_review_error_for_id(id))?;
        if !items.is_array() && !items.is_object() {
            return Err(accounting_review_error_for_id(id));
        }
        object.insert("items_json".to_string(), items);
        list.push(doc);
    }
    Ok(list)
}

fn ensure_accounting_tax_supported(is_uae: bool, category: &str, rate: f64) -> Result<(), AppError> {
    if !rate.is_finite() || !(0.0..=100.0).contains(&rate) {
        return Err(AppError::UnprocessableEntity("Review the document tax rate before exporting.".into()));
    }
    let supported = if is_uae {
        match category {
            "standard" => (rate - 5.0).abs() < 0.000_001,
            "zero_rated" | "exempt" => true,
            _ => false,
        }
    } else {
        // These generic templates do not distinguish zero-rated, exempt and
        // reverse-charge treatments outside the UAE.
        category == "standard"
    };
    if !supported {
        return Err(AppError::UnprocessableEntity("This document's tax treatment needs accounting review before export.".into()));
    }
    Ok(())
}

// Only the numeric id is included: clients may safely display this fixed message
// without exposing arbitrary document references or provider error text.
fn accounting_review_error(doc: &serde_json::Value) -> AppError {
    accounting_review_error_for_id(doc.get("id").and_then(|v| v.as_i64()))
}

fn accounting_review_error_for_id(id: Option<i64>) -> AppError {
    let message = match id.filter(|id| *id > 0) {
        Some(id) => format!("Document #{id} needs accounting export review. Use the document CSV and reconcile it before importing."),
        None => "This document needs accounting export review. Use the document CSV and reconcile it before importing.".to_string(),
    };
    AppError::UnprocessableEntity(message)
}

// These CSV formats cannot safely represent every Rook billing configuration. Refuse an
// export rather than silently produce rows that do not reconcile to the saved document.
fn ensure_accounting_document_supported(doc: &serde_json::Value, items: &[serde_json::Value], currency: &str) -> Result<(), AppError> {
    let reject = || accounting_review_error(doc);
    if currency_requires_external_scale_review(currency)
        || doc.get("kind").and_then(|value| value.as_str()) == Some("credit_note")
        || doc.get("prices_include_tax").is_some_and(|value| value.as_i64().is_some_and(|number| number != 0) || value.as_bool() == Some(true))
    {
        return Err(reject());
    }
    let stored_items = doc.get("items_json").ok_or_else(reject)?;
    let parsed_items = match stored_items {
        serde_json::Value::String(value) => serde_json::from_str::<serde_json::Value>(value).map_err(|_| reject())?,
        value => value.clone(),
    };
    // Custom tables cannot be represented as a single standard-tax invoice line.
    if !parsed_items.is_array() {
        return Err(reject());
    }
    let subtotal = doc.get("subtotal_minor").and_then(|value| value.as_i64()).ok_or_else(reject)?;
    let discount = doc.get("discount_amount_minor").and_then(|value| value.as_i64()).ok_or_else(reject)?;
    let tax = doc.get("tax_amount_minor").and_then(|value| value.as_i64()).ok_or_else(reject)?;
    let total = doc.get("total_minor").and_then(|value| value.as_i64()).ok_or_else(reject)?;
    // Checking only the final total misses offsetting charges (for example,
    // shipping and a negative adjustment). The invoice CSV cannot represent
    // those separate amounts even when their net effect happens to be zero.
    for field in ["shipping_charges_minor", "adjustment_minor", "round_off_minor"] {
        if doc.get(field).and_then(|value| value.as_i64()).ok_or_else(reject)? != 0 {
            return Err(reject());
        }
    }
    if (items.is_empty() && subtotal != 0) || discount != 0 || (tax != 0 && items.len() > 1) {
        return Err(reject());
    }
    let mut line_sum = 0_i64;
    let mut expected_tax = 0_i64;
    let default_rate = doc.get("tax_percent").and_then(|value| value.as_f64()).ok_or_else(reject)?;
    for item in items {
        let kind = item.get("type").and_then(|value| value.as_str()).unwrap_or("standard");
        let qty = item.get("quantity").and_then(|value| value.as_f64()).ok_or_else(reject)?;
        let rate = item.get("unitPrice").and_then(|value| value.as_f64()).ok_or_else(reject)?;
        let discount = match item.get("discountPercent").or_else(|| item.get("discount_percent")) {
            None | Some(serde_json::Value::Null) => 0.0,
            Some(value) => value.as_f64().filter(|value| value.is_finite() && (0.0..=100.0).contains(value)).ok_or_else(reject)?,
        };
        if !qty.is_finite() || !rate.is_finite() || !matches!(kind, "standard" | "flatFee" | "descriptionOnly")
            || (kind == "flatFee" && qty != 1.0)
            || (kind == "descriptionOnly" && rate != 0.0)
            || (discount == 0.0 && ((qty * 1000.0 - (qty * 1000.0).round()).abs() > 1e-7 || (rate * 100.0 - (rate * 100.0).round()).abs() > 1e-7))
        {
            return Err(reject());
        }
        let gross = line_total_minor(kind, qty, rate, currency_exponent(Some(currency)));
        let net = gross.checked_sub(percent_of(gross, discount)).ok_or_else(reject)?;
        line_sum = line_sum.checked_add(net).ok_or_else(reject)?;
        let category = match item.get("taxCategory").or_else(|| item.get("tax_category")) {
            None | Some(serde_json::Value::Null) => "standard",
            Some(value) => value.as_str().ok_or_else(reject)?,
        };
        let rate = match item.get("taxRate").or_else(|| item.get("tax_rate")) {
            None | Some(serde_json::Value::Null) => default_rate,
            Some(value) => value.as_f64().ok_or_else(reject)?,
        };
        if !rate.is_finite() || !(0.0..=100.0).contains(&rate) { return Err(reject()); }
        if category == "standard" {
            expected_tax = expected_tax.checked_add(percent_of(net, rate)).ok_or_else(reject)?;
        } else if !matches!(category, "zero_rated" | "exempt" | "reverse_charge") {
            return Err(reject());
        }
    }
    if (!items.is_empty() && line_sum != subtotal)
        || (!items.is_empty() && expected_tax != tax)
        || subtotal.checked_add(tax) != Some(total)
    {
        return Err(reject());
    }
    Ok(())
}

pub async fn export_xero_invoices(
    conn: &Connection,
    org_id: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
) -> Result<ExportResult, AppError> {
    let (_, currency, country, stamp) = org_export_context(conn, org_id).await?;
    let is_uae = is_uae_tax_regime(country.as_deref(), &currency);
    let docs = load_b2b_for_accounting(conn, org_id, date_from, date_to, false).await?;

    let header = [
        "*ContactName",
        "EmailAddress",
        "POAddressLine1",
        "*InvoiceNumber",
        "Reference",
        "*InvoiceDate",
        "*DueDate",
        "Total",
        "*Description",
        "*Quantity",
        "*UnitAmount",
        "*AccountCode",
        "*TaxType",
        "TaxAmount",
        "Currency",
    ];
    let mut rows = Vec::new();

    for doc in &docs {
        // These invoice CSVs have no verified credit-note type. Keep them out rather than
        // importing a negative invoice as a native credit note.
        if doc.get("kind").and_then(|value| value.as_str()) == Some("credit_note") { continue; }
        let cur = doc
            .get("currency")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(&currency);
        let is_cn = doc.get("kind").and_then(|v| v.as_str()) == Some("credit_note");
        let doc_tax_pct = doc
            .get("tax_percent")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let total_minor = doc.get("total_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let signed_total = if is_cn { -total_minor } else { total_minor };
        let tax_minor = doc
            .get("tax_amount_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let signed_tax = if is_cn { -tax_minor } else { tax_minor };

        let items = doc
            .get("items_json")
            .and_then(|v| match v {
                serde_json::Value::String(s) => serde_json::from_str::<serde_json::Value>(s).ok(),
                _ => Some(v.clone()),
            })
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();
        ensure_accounting_document_supported(doc, &items, cur)?;

        let contact = doc
            .get("recipient")
            .and_then(|v| v.as_str())
            .unwrap_or("Customer");
        let email = doc
            .get("client_email")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let addr = doc
            .get("client_address")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let inv_no = doc.get("reference").and_then(|v| v.as_str()).unwrap_or("");
        let export_reference = if doc.get("debit_note_source_id").and_then(|v| v.as_i64()).is_some() {
            format!("Debit note for {}", doc.get("source_invoice_reference").and_then(|v| v.as_str()).unwrap_or("original invoice"))
        } else { inv_no.to_string() };
        let inv_date = doc.get("issue_date").and_then(|v| v.as_str()).unwrap_or("");
        let due_date = doc
            .get("due_date")
            .and_then(|v| v.as_str())
            .unwrap_or(inv_date);

        let tax_type_for = |cat: &str, rate: f64| -> &'static str {
            if is_uae {
                match cat {
                    "zero_rated" => "Zero Rated Output",
                    "exempt" => "Exempt Output",
                    "reverse_charge" => "Reverse Charge Output",
                    _ if rate > 0.0 => "Output VAT (5%)",
                    _ => "Zero Rated Output",
                }
            } else if rate > 0.0 {
                "Tax on Sales"
            } else {
                "Tax Exempt"
            }
        };

        if items.is_empty() {
            ensure_accounting_tax_supported(is_uae, "standard", doc_tax_pct)?;
            let subtotal_minor = doc
                .get("subtotal_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0)
                - doc
                    .get("discount_amount_minor")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
            rows.push(vec![
                sanitize_cell(contact, false),
                sanitize_cell(email, false),
                sanitize_cell(addr, false),
                sanitize_cell(inv_no, false),
                sanitize_cell(&export_reference, false),
                sanitize_cell(inv_date, false),
                sanitize_cell(due_date, false),
                sanitize_cell(&minor_to_decimal(signed_total, Some(cur)), true),
                sanitize_cell(inv_no, false),
                sanitize_cell(if is_cn { "-1" } else { "1" }, true),
                sanitize_cell(&minor_to_decimal(subtotal_minor, Some(cur)), true),
                sanitize_cell("200", false),
                sanitize_cell(tax_type_for("standard", doc_tax_pct), false),
                sanitize_cell(&minor_to_decimal(signed_tax, Some(cur)), true),
                sanitize_cell(cur, false),
            ]);
        } else {
            for (idx, item) in items.iter().enumerate() {
                let raw_desc = item
                    .get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Line item");
                let qty = item.get("quantity").and_then(|v| v.as_f64()).unwrap_or(1.0);
                let signed_qty = if is_cn { -qty.abs() } else { qty };
                let unit_price = item
                    .get("unitPrice")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0);
                let discount = match item.get("discountPercent").or_else(|| item.get("discount_percent")) {
                    None | Some(serde_json::Value::Null) => 0.0,
                    Some(value) => value.as_f64().filter(|value| value.is_finite() && (0.0..=100.0).contains(value))
                        .ok_or_else(|| AppError::UnprocessableEntity("Item discount must be between 0 and 100 percent".to_string()))?,
                };
                let line_type = item.get("type").and_then(|v| v.as_str()).unwrap_or("standard");
                let gross = line_total_minor(line_type, qty, unit_price, currency_exponent(Some(cur)));
                let net = gross - percent_of(gross, discount);
                let desc = if discount > 0.0 { format!("{} ({} × {}; discount {}%)", raw_desc, qty, unit_price, discount) } else { raw_desc.to_string() };
                let export_qty = if discount > 0.0 { if is_cn { -1.0 } else { 1.0 } } else { signed_qty };
                let export_rate = if discount > 0.0 { minor_to_decimal(net, Some(cur)) } else { format!("{:.2}", unit_price) };
                let cat = item
                    .get("taxCategory")
                    .or_else(|| item.get("tax_category"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("standard");
                let rate = item
                    .get("taxRate")
                    .or_else(|| item.get("tax_rate"))
                    .and_then(|v| v.as_f64())
                    .unwrap_or(doc_tax_pct);
                ensure_accounting_tax_supported(is_uae, cat, rate)?;
                let line_tax_str = if idx == 0 {
                    minor_to_decimal(signed_tax, Some(cur))
                } else {
                    "0.00".to_string()
                };
                rows.push(vec![
                    sanitize_cell(contact, false),
                    sanitize_cell(email, false),
                    sanitize_cell(addr, false),
                    sanitize_cell(inv_no, false),
                    sanitize_cell(&export_reference, false),
                    sanitize_cell(inv_date, false),
                    sanitize_cell(due_date, false),
                    sanitize_cell(&minor_to_decimal(signed_total, Some(cur)), true),
                    sanitize_cell(&desc, false),
                    sanitize_cell(&format!("{:.3}", export_qty), true),
                    sanitize_cell(&export_rate, true),
                    sanitize_cell("200", false),
                    sanitize_cell(tax_type_for(cat, rate), false),
                    sanitize_cell(&line_tax_str, true),
                    sanitize_cell(cur, false),
                ]);
            }
        }
    }

    let count = rows.len();
    Ok(ExportResult {
        kind: "xero_csv".to_string(),
        filename: safe_filename(&format!("xero-invoices-{}.csv", stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: vec!["credit notes excluded".to_string()],
    })
}

pub async fn export_quickbooks_invoices(
    conn: &Connection,
    org_id: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
) -> Result<ExportResult, AppError> {
    let (_, currency, country, stamp) = org_export_context(conn, org_id).await?;
    let is_uae = is_uae_tax_regime(country.as_deref(), &currency);
    let docs = load_b2b_for_accounting(conn, org_id, date_from, date_to, false).await?;

    let header = [
        "*InvoiceNo",
        "*Customer",
        "*InvoiceDate",
        "*DueDate",
        "Terms",
        "Memo",
        "Item(Product/Service)",
        "ItemDescription",
        "ItemQuantity",
        "ItemRate",
        "*ItemAmount",
        "TaxCode",
        "TaxAmount",
        "Currency",
    ];
    let mut rows = Vec::new();

    for doc in &docs {
        // These invoice CSVs have no verified credit-note type. Keep them out rather than
        // importing a negative invoice as a native credit note.
        if doc.get("kind").and_then(|value| value.as_str()) == Some("credit_note") { continue; }
        let cur = doc
            .get("currency")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(&currency);
        let is_cn = doc.get("kind").and_then(|v| v.as_str()) == Some("credit_note");
        let doc_tax_pct = doc
            .get("tax_percent")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let tax_minor = doc
            .get("tax_amount_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let signed_tax = if is_cn { -tax_minor } else { tax_minor };

        let inv_no = doc.get("reference").and_then(|v| v.as_str()).unwrap_or("");
        let customer = doc
            .get("recipient")
            .and_then(|v| v.as_str())
            .unwrap_or("Customer");
        let inv_date = doc.get("issue_date").and_then(|v| v.as_str()).unwrap_or("");
        let due_date = doc
            .get("due_date")
            .and_then(|v| v.as_str())
            .unwrap_or(inv_date);
        let terms = doc
            .get("payment_terms")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let original_memo = doc.get("notes").and_then(|v| v.as_str()).unwrap_or("");
        let memo = if doc.get("debit_note_source_id").and_then(|v| v.as_i64()).is_some() {
            format!("Debit note for {}. {}", doc.get("source_invoice_reference").and_then(|v| v.as_str()).unwrap_or("original invoice"), original_memo)
        } else { original_memo.to_string() };

        let items = doc
            .get("items_json")
            .and_then(|v| match v {
                serde_json::Value::String(s) => serde_json::from_str::<serde_json::Value>(s).ok(),
                _ => Some(v.clone()),
            })
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();
        ensure_accounting_document_supported(doc, &items, cur)?;

        let qb_tax = |cat: &str, rate: f64| -> &'static str {
            if is_uae {
                match cat {
                    "zero_rated" => "Zero-Rated",
                    "exempt" => "Exempt",
                    "reverse_charge" => "Out of Scope",
                    _ if rate > 0.0 => "5% SR",
                    _ => "Zero-Rated",
                }
            } else if rate > 0.0 {
                "TAX"
            } else {
                "NON"
            }
        };

        if items.is_empty() {
            ensure_accounting_tax_supported(is_uae, "standard", doc_tax_pct)?;
            let subtotal_minor = doc
                .get("subtotal_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0)
                - doc
                    .get("discount_amount_minor")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
            let signed_sub = if is_cn {
                -subtotal_minor
            } else {
                subtotal_minor
            };
            rows.push(vec![
                sanitize_cell(inv_no, false),
                sanitize_cell(customer, false),
                sanitize_cell(inv_date, false),
                sanitize_cell(due_date, false),
                sanitize_cell(terms, false),
                sanitize_cell(&memo, false),
                sanitize_cell("Services", false),
                sanitize_cell(inv_no, false),
                sanitize_cell(if is_cn { "-1" } else { "1" }, true),
                sanitize_cell(&minor_to_decimal(subtotal_minor, Some(cur)), true),
                sanitize_cell(&minor_to_decimal(signed_sub, Some(cur)), true),
                sanitize_cell(qb_tax("standard", doc_tax_pct), false),
                sanitize_cell(&minor_to_decimal(signed_tax, Some(cur)), true),
                sanitize_cell(cur, false),
            ]);
        } else {
            for (idx, item) in items.iter().enumerate() {
                let raw_desc = item
                    .get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Services");
                let qty = item.get("quantity").and_then(|v| v.as_f64()).unwrap_or(1.0);
                let rate = item
                    .get("unitPrice")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0);
                let discount = match item.get("discountPercent").or_else(|| item.get("discount_percent")) {
                    None | Some(serde_json::Value::Null) => 0.0,
                    Some(value) => value.as_f64().filter(|value| value.is_finite() && (0.0..=100.0).contains(value))
                        .ok_or_else(|| AppError::UnprocessableEntity("Item discount must be between 0 and 100 percent".to_string()))?,
                };
                let line_type = item.get("type").and_then(|v| v.as_str()).unwrap_or("standard");
                let gross = line_total_minor(line_type, qty, rate, currency_exponent(Some(cur)));
                let net = gross - percent_of(gross, discount);
                let desc = if discount > 0.0 { format!("{} ({} × {}; discount {}%)", raw_desc, qty, rate, discount) } else { raw_desc.to_string() };
                let export_qty = if discount > 0.0 { if is_cn { -1.0 } else { 1.0 } } else if is_cn { -qty.abs() } else { qty };
                let export_rate = if discount > 0.0 { minor_to_decimal(net, Some(cur)) } else { format!("{:.2}", rate) };
                let export_amount = minor_to_decimal(if is_cn { -net } else { net }, Some(cur));
                let cat = item
                    .get("taxCategory")
                    .or_else(|| item.get("tax_category"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("standard");
                let tax_rate = item
                    .get("taxRate")
                    .or_else(|| item.get("tax_rate"))
                    .and_then(|v| v.as_f64())
                    .unwrap_or(doc_tax_pct);
                ensure_accounting_tax_supported(is_uae, cat, tax_rate)?;
                let line_tax_str = if idx == 0 {
                    minor_to_decimal(signed_tax, Some(cur))
                } else {
                    "0.00".to_string()
                };
                rows.push(vec![
                    sanitize_cell(inv_no, false),
                    sanitize_cell(customer, false),
                    sanitize_cell(inv_date, false),
                    sanitize_cell(due_date, false),
                    sanitize_cell(terms, false),
                    sanitize_cell(&memo, false),
                    sanitize_cell(&desc, false),
                    sanitize_cell(&desc, false),
                    sanitize_cell(&format!("{:.3}", export_qty), true),
                    sanitize_cell(&export_rate, true),
                    sanitize_cell(&export_amount, true),
                    sanitize_cell(qb_tax(cat, tax_rate), false),
                    sanitize_cell(&line_tax_str, true),
                    sanitize_cell(cur, false),
                ]);
            }
        }
    }

    let count = rows.len();
    Ok(ExportResult {
        kind: "quickbooks_csv".to_string(),
        filename: safe_filename(&format!("quickbooks-invoices-{}.csv", stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: vec!["credit notes excluded".to_string()],
    })
}

pub async fn export_b2b_tally(
    conn: &Connection,
    org_id: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
) -> Result<ExportResult, AppError> {
    let (org_name, currency, country, stamp) = org_export_context(conn, org_id).await?;
    let docs = load_b2b_for_accounting(conn, org_id, date_from, date_to, true).await?;

    // The XML writer posts one sales ledger and one tax ledger in the organization's
    // currency. Refuse values it would otherwise misclassify as round-off or silently
    // post in the wrong currency; these need an explicit accounting mapping first.
    for doc in &docs {
        let review = || accounting_review_error(doc);
        let doc_currency = doc.get("currency").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()).unwrap_or(&currency);
        let number = |field: &str| doc.get(field).and_then(|v| v.as_i64()).ok_or_else(review);
        let subtotal = number("subtotal_minor")?;
        let discount = number("discount_amount_minor")?;
        let tax = number("tax_amount_minor")?;
        let shipping = number("shipping_charges_minor")?;
        let adjustment = number("adjustment_minor")?;
        let rounding = number("round_off_minor")?;
        let total = number("total_minor")?;
        let taxable = subtotal.checked_sub(discount);
        let expected = taxable
            .and_then(|v| v.checked_add(tax))
            .and_then(|v| v.checked_add(rounding));
        let is_uae = is_uae_tax_regime(country.as_deref(), doc_currency);
        // UAE output is hard-coded to a 5% ledger. Mixed, exempt and custom-table
        // tax treatments cannot be inferred from the aggregated amount alone.
        let standard_uae_items = doc.get("items_json").and_then(|v| v.as_array()).is_some_and(|items| {
            !items.is_empty() && items.iter().all(|item| {
                let category = match item.get("taxCategory").or_else(|| item.get("tax_category")) {
                    None | Some(serde_json::Value::Null) => Some("standard"),
                    Some(value) => value.as_str(),
                };
                let rate = match item.get("taxRate").or_else(|| item.get("tax_rate")) {
                    None | Some(serde_json::Value::Null) => doc.get("tax_percent").and_then(|v| v.as_f64()),
                    Some(value) => value.as_f64(),
                };
                category == Some("standard") && rate.is_some_and(|v| (v - 5.0).abs() < 0.000_001)
            })
        });
        let supported_tax = if is_uae {
            tax > 0 && standard_uae_items && taxable.is_some_and(|v| percent_of(v, 5.0) == tax)
        } else {
            // The XML writer cannot currently determine interstate tax treatment.
            tax == 0
        };
        if currency_requires_external_scale_review(doc_currency)
            || !doc_currency.trim().eq_ignore_ascii_case(currency.trim())
            || shipping != 0 || adjustment != 0 || subtotal < 0 || discount < 0
            || discount > subtotal || tax < 0 || total < 0
            || expected != Some(total)
            || !supported_tax
        {
            return Err(review());
        }
    }

    let records: Vec<serde_json::Value> = docs
        .into_iter()
        .map(|d| {
            let trn = d.get("document_client_tax_id").and_then(|v| v.as_str()).unwrap_or("");
            let sub_m = d
                .get("subtotal_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0)
                - d.get("discount_amount_minor")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
            serde_json::json!({
                "id": d.get("id"),
                "kind": if d.get("debit_note_source_id").and_then(|v| v.as_i64()).is_some() { "debit_note" } else { d.get("kind").and_then(|v| v.as_str()).unwrap_or("") },
                "status": d.get("status"),
                "entry_date": d.get("issue_date"),
                "reference_no": d.get("reference"),
                "client_name": d.get("recipient"),
                "customer_tax_id": trn,
                "currency": d.get("currency"),
                "subtotal_minor": sub_m,
                "tax_minor": d.get("tax_amount_minor"),
                "amount_minor": d.get("total_minor"),
                "note": d.get("notes"),
                "is_cash_sale": false,
            })
        })
        .collect();

    let xml = build_tally_sales_xml_for_regime(&org_name, &currency, country.as_deref(), &records);
    let count = records.len();
    Ok(ExportResult {
        kind: "b2b_tally_xml".to_string(),
        filename: safe_filename(&format!("tally-b2b-{}.xml", stamp)),
        content: xml.into_bytes(),
        is_xml: true,
        rows_count: count,
        applied_filters: vec![],
    })
}

fn ensure_meta_object(row: &mut serde_json::Value) {
    if let Some(obj) = row.as_object_mut() {
        let parsed = match obj.get("meta_json") {
            Some(serde_json::Value::Object(m)) => serde_json::Value::Object(m.clone()),
            Some(serde_json::Value::String(s)) => serde_json::from_str::<serde_json::Value>(s)
                .ok()
                .filter(|v| v.is_object())
                .unwrap_or_else(|| serde_json::json!({})),
            _ => serde_json::json!({}),
        };
        obj.insert("meta_json".to_string(), parsed);
    }
}

fn meta_text(row: &serde_json::Value, key: &str) -> String {
    row.get("meta_json")
        .and_then(|m| m.get(key))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

pub async fn export_suppliers(
    conn: &Connection,
    org_id: i64,
    search: Option<&str>,
) -> Result<ExportResult, AppError> {
    let (_, currency, country, stamp) = org_export_context(conn, org_id).await?;
    let is_uae = is_uae_tax_regime(country.as_deref(), &currency);
    let listed = suppliers::list_suppliers(conn, org_id, search, None).await?;
    let list = listed
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let tax_col = if is_uae { "TRN" } else { "Tax ID / GSTIN" };
    let header = [
        "ID",
        "Name",
        "Vendor Code",
        "Category",
        "Status",
        "Primary Contact",
        "Contact Title",
        "Phone",
        "Email",
        "Remittance Email",
        tax_col,
        "Tax Treatment",
        "Trade License",
        "License Expiry",
        "Payment Terms (Days)",
        "Total Billed",
        "Total Paid",
        "Payable Balance",
        "Overdue Payable",
        "Address",
        "Notes",
    ];
    let mut rows = Vec::with_capacity(list.len());
    for s in &list {
        let mut s_val = s.clone();
        ensure_meta_object(&mut s_val);
        let id = s_val.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let terms = s_val
            .get("payment_terms_days")
            .and_then(|v| v.as_i64())
            .unwrap_or(30);
        let billed = s_val
            .get("total_billed_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let paid = s_val
            .get("total_paid_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let payable = s_val
            .get("payable_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let overdue = s_val
            .get("overdue_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        rows.push(vec![
            sanitize_cell(&id.to_string(), true),
            sanitize_cell(
                s_val.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(&meta_text(&s_val, "vendor_code"), false),
            sanitize_cell(&meta_text(&s_val, "category"), false),
            sanitize_cell(
                s_val
                    .get("status")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Active"),
                false,
            ),
            sanitize_cell(&meta_text(&s_val, "primary_contact_name"), false),
            sanitize_cell(&meta_text(&s_val, "primary_contact_role"), false),
            phone_cell(s_val.get("phone").and_then(|v| v.as_str()).unwrap_or("")),
            sanitize_cell(
                s_val.get("email").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(&meta_text(&s_val, "remittance_email"), false),
            sanitize_cell(
                s_val.get("tax_id").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(&meta_text(&s_val, "tax_treatment"), false),
            sanitize_cell(&meta_text(&s_val, "trade_license_no"), false),
            sanitize_cell(&meta_text(&s_val, "trade_license_expiry"), false),
            sanitize_cell(&terms.to_string(), true),
            sanitize_cell(&minor_to_decimal(billed, Some(&currency)), true),
            sanitize_cell(&minor_to_decimal(paid, Some(&currency)), true),
            sanitize_cell(&minor_to_decimal(payable, Some(&currency)), true),
            sanitize_cell(&minor_to_decimal(overdue, Some(&currency)), true),
            sanitize_cell(
                s_val.get("address").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                s_val.get("notes").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
        ]);
    }
    let count = rows.len();
    Ok(ExportResult {
        kind: "suppliers_csv".to_string(),
        filename: safe_filename(&format!("suppliers-{}.csv", stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: vec![],
    })
}

pub async fn export_clients(
    conn: &Connection,
    org_id: i64,
    q: Option<&str>,
) -> Result<ExportResult, AppError> {
    let (_, currency, country, stamp) = org_export_context(conn, org_id).await?;
    let is_uae = is_uae_tax_regime(country.as_deref(), &currency);
    let list =
        crate::db::clients::list_by_org_paginated(conn, org_id, q, Some(50000), Some(0)).await?;

    let tax_col = if is_uae { "TRN" } else { "Tax ID / GSTIN" };
    let header = [
        "ID",
        "Name",
        "Display Name",
        "Contact Name",
        "Email",
        "Phone",
        "Industry",
        "Website",
        tax_col,
        "Status",
        "Address",
        "Notes",
    ];
    let mut rows = Vec::with_capacity(list.len());
    for c in &list {
        let mut c_val = c.clone();
        ensure_meta_object(&mut c_val);
        let id = c_val.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        rows.push(vec![
            sanitize_cell(&id.to_string(), true),
            sanitize_cell(
                c_val.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(&meta_text(&c_val, "display_name"), false),
            sanitize_cell(
                c_val
                    .get("contact_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                false,
            ),
            sanitize_cell(
                c_val.get("email").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            phone_cell(c_val.get("phone").and_then(|v| v.as_str()).unwrap_or("")),
            sanitize_cell(
                c_val.get("industry").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                c_val.get("website").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                c_val.get("tax_id").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                c_val
                    .get("status")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Active"),
                false,
            ),
            sanitize_cell(
                c_val.get("address").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                c_val.get("notes").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
        ]);
    }
    let count = rows.len();
    Ok(ExportResult {
        kind: "clients_csv".to_string(),
        filename: safe_filename(&format!("clients-{}.csv", stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: vec![],
    })
}

pub async fn export_employees(
    conn: &Connection,
    org_id: i64,
    vault: &PiiVault,
    reveal_sensitive: bool,
) -> Result<ExportResult, AppError> {
    let (_, currency, _, stamp) = org_export_context(conn, org_id).await?;
    let mut rows_iter = conn
        .query(
            "SELECT * FROM employees WHERE org_id = ? ORDER BY employee_code ASC, name ASC LIMIT 50000",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;

    let header = [
        "ID",
        "Employee Code",
        "Name",
        "Worker Type",
        "Role / Designation",
        "Department",
        "Email",
        "Phone",
        "Joining Date",
        "Status",
        "Nationality",
        "National ID",
        "Passport #",
        "Passport Expiry",
        "Salary",
        "Currency",
        "Bank Name",
        "Account Number",
        "IBAN",
        "IFSC / Routing",
        "UPI ID",
    ];

    let mut rows = Vec::new();
    while let Some(r) = rows_iter.next().await? {
        let mut raw = crate::db::row::row_to_json(&r)?;
        ensure_meta_object(&mut raw);
        let shaped = vault.shape_employee(raw, reveal_sensitive);
        let id = shaped.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let salary_str = match shaped.get("salary") {
            Some(serde_json::Value::Number(n)) => n.to_string(),
            _ => String::new(),
        };
        rows.push(vec![
            sanitize_cell(&id.to_string(), true),
            sanitize_cell(
                shaped
                    .get("employee_code")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                false,
            ),
            sanitize_cell(
                shaped.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                shaped
                    .get("worker_type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("employee"),
                false,
            ),
            sanitize_cell(
                shaped.get("role").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                shaped
                    .get("department")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                false,
            ),
            sanitize_cell(
                shaped.get("email").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            phone_cell(shaped.get("phone").and_then(|v| v.as_str()).unwrap_or("")),
            sanitize_cell(
                shaped
                    .get("joining_date")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                false,
            ),
            sanitize_cell(
                shaped
                    .get("status")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Active"),
                false,
            ),
            sanitize_cell(
                shaped
                    .get("nationality")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                false,
            ),
            sanitize_cell(
                shaped
                    .get("national_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                false,
            ),
            sanitize_cell(
                shaped
                    .get("passport_number")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                false,
            ),
            sanitize_cell(
                shaped
                    .get("passport_expiry")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                false,
            ),
            sanitize_cell(&salary_str, !salary_str.is_empty()),
            sanitize_cell(&currency, false),
            sanitize_cell(&meta_text(&shaped, "bank_name"), false),
            sanitize_cell(&meta_text(&shaped, "account_number"), false),
            sanitize_cell(&meta_text(&shaped, "iban"), false),
            sanitize_cell(&meta_text(&shaped, "ifsc_code"), false),
            sanitize_cell(&meta_text(&shaped, "upi_id"), false),
        ]);
    }
    let count = rows.len();
    Ok(ExportResult {
        kind: "employees_csv".to_string(),
        filename: safe_filename(&format!("employees-{}.csv", stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: vec![],
    })
}

pub async fn export_projects(conn: &Connection, org_id: i64) -> Result<ExportResult, AppError> {
    let (_, currency, _, stamp) = org_export_context(conn, org_id).await?;
    let mut rows_iter = conn
        .query(
            "SELECT p.id, p.name, p.tagline, COALESCE(c.name, '') AS client_name, \
             p.contract_value_minor, p.status, p.start_date, p.end_date, p.meta_json \
             FROM projects p LEFT JOIN clients c ON c.id = p.client_id AND c.org_id = p.org_id \
             WHERE p.org_id = ? ORDER BY p.id DESC LIMIT 50000",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;

    let header = [
        "ID",
        "Project Name",
        "Code",
        "Client",
        "Status",
        "Currency",
        "Contract Value",
        "Start Date",
        "End Date",
        "Summary / Tagline",
    ];
    let mut rows = Vec::new();
    while let Some(r) = rows_iter.next().await? {
        let mut j = crate::db::row::row_to_json(&r)?;
        ensure_meta_object(&mut j);
        let id = j.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let contract_minor = j
            .get("contract_value_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let code = meta_text(&j, "project_code");
        rows.push(vec![
            sanitize_cell(&id.to_string(), true),
            sanitize_cell(j.get("name").and_then(|v| v.as_str()).unwrap_or(""), false),
            sanitize_cell(&code, false),
            sanitize_cell(
                j.get("client_name").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("status").and_then(|v| v.as_str()).unwrap_or("Active"),
                false,
            ),
            sanitize_cell(&currency, false),
            sanitize_cell(&minor_to_decimal(contract_minor, Some(&currency)), true),
            sanitize_cell(
                j.get("start_date").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("end_date").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("tagline").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
        ]);
    }
    let count = rows.len();
    Ok(ExportResult {
        kind: "projects_csv".to_string(),
        filename: safe_filename(&format!("projects-{}.csv", stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: vec![],
    })
}

pub async fn export_timesheets(
    conn: &Connection,
    org_id: i64,
    employee_id: Option<i64>,
    project_id: Option<i64>,
    date_from: Option<&str>,
    date_to: Option<&str>,
    status: Option<&str>,
    include_cost: bool,
) -> Result<ExportResult, AppError> {
    let (_, currency, _, stamp) = org_export_context(conn, org_id).await?;
    let cost_col = if include_cost {
        "t.cost_amount_minor, "
    } else {
        ""
    };
    let mut sql = format!(
        "SELECT t.work_date, COALESCE(e.employee_code, '') AS employee_code, \
        COALESCE(e.name, '') AS employee_name, COALESCE(p.name, '') AS project_name, \
        t.total_hours, t.regular_hours, t.overtime_hours, t.is_billable, t.billing_category, \
        {cost_col}t.billable_amount_minor, t.status, t.location, t.notes \
        FROM timesheets t \
        LEFT JOIN employees e ON e.id = t.employee_id AND e.org_id = t.org_id \
        LEFT JOIN projects p ON p.id = t.project_id AND p.org_id = t.org_id \
        WHERE t.org_id = ?"
    );
    let mut args = vec![LibsqlValue::Integer(org_id)];
    if let Some(eid) = employee_id {
        sql.push_str(" AND t.employee_id = ?");
        args.push(LibsqlValue::Integer(eid));
    }
    if let Some(pid) = project_id {
        sql.push_str(" AND t.project_id = ?");
        args.push(LibsqlValue::Integer(pid));
    }
    if let Some(df) = date_from.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND substr(t.work_date, 1, 10) >= ?");
        args.push(LibsqlValue::Text(df.to_string()));
    }
    if let Some(dt) = date_to.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND substr(t.work_date, 1, 10) <= ?");
        args.push(LibsqlValue::Text(dt.to_string()));
    }
    if let Some(st) = status.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND t.status = ?");
        args.push(LibsqlValue::Text(st.to_string()));
    }
    sql.push_str(" ORDER BY t.work_date DESC, t.id DESC LIMIT 100000");

    let mut header = vec![
        "Work Date",
        "Employee Code",
        "Employee Name",
        "Project",
        "Total Hours",
        "Regular Hours",
        "Overtime Hours",
        "Billable",
        "Billing Category",
    ];
    if include_cost {
        header.push("Cost Amount");
    }
    header.extend(["Billable Amount", "Status", "Location", "Notes"]);
    let mut rows = Vec::new();
    let mut q_rows = conn.query(&sql, args).await?;
    while let Some(r) = q_rows.next().await? {
        let j = crate::db::row::row_to_json(&r)?;
        let total_h = j.get("total_hours").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let reg_h = j
            .get("regular_hours")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let ot_h = j
            .get("overtime_hours")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let billable = j.get("is_billable").and_then(|v| v.as_i64()).unwrap_or(0) != 0;
        let bill_minor = j
            .get("billable_amount_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let mut row = vec![
            sanitize_cell(
                j.get("work_date").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("employee_code")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("employee_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("project_name").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(&format!("{:.2}", total_h), true),
            sanitize_cell(&format!("{:.2}", reg_h), true),
            sanitize_cell(&format!("{:.2}", ot_h), true),
            sanitize_cell(yes_no(billable), false),
            sanitize_cell(
                j.get("billing_category")
                    .and_then(|v| v.as_str())
                    .unwrap_or("standard"),
                false,
            ),
        ];
        if include_cost {
            let cost_minor = j
                .get("cost_amount_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            row.push(sanitize_cell(
                &minor_to_decimal(cost_minor, Some(&currency)),
                true,
            ));
        }
        row.extend([
            sanitize_cell(&minor_to_decimal(bill_minor, Some(&currency)), true),
            sanitize_cell(
                j.get("status").and_then(|v| v.as_str()).unwrap_or("DRAFT"),
                false,
            ),
            sanitize_cell(
                j.get("location").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(j.get("notes").and_then(|v| v.as_str()).unwrap_or(""), false),
        ]);
        rows.push(row);
    }
    let count = rows.len();
    Ok(ExportResult {
        kind: "timesheets_csv".to_string(),
        filename: safe_filename(&format!("timesheets-{}.csv", stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: vec![],
    })
}

pub async fn export_payroll_run(
    conn: &Connection,
    org_id: i64,
    run_id: i64,
    format: &str,
    vault: &PiiVault,
    reveal_bank: bool,
) -> Result<ExportResult, AppError> {
    let (org_name, org_cur, _, stamp) = org_export_context(conn, org_id).await?;
    let mut run_rows = conn
        .query(
            "SELECT run_number, period_start, period_end, pay_date, currency FROM payroll_runs WHERE org_id = ? AND id = ?",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(run_id)],
        )
        .await?;
    let run_row = run_rows.next().await?.ok_or(AppError::NotFound)?;
    let run_json = crate::db::row::row_to_json(&run_row)?;
    let run_number = run_json
        .get("run_number")
        .and_then(|v| v.as_str())
        .unwrap_or("run");
    let run_currency = run_json
        .get("currency")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(&org_cur)
        .to_string();
    let period_start = run_json
        .get("period_start")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let period_end = run_json
        .get("period_end")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let pay_date = run_json
        .get("pay_date")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let mut q_rows = conn
        .query(
            "SELECT p.*, e.name AS employee_name, e.employee_code, e.department, \
             e.national_id AS emp_national_id, e.meta_json AS emp_meta_json, e.pii_enc AS emp_pii_enc \
             FROM payslips p JOIN employees e ON e.id = p.employee_id AND e.org_id = p.org_id \
             WHERE p.org_id = ? AND p.payroll_run_id = ? ORDER BY e.name ASC, p.id ASC",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(run_id)],
        )
        .await?;

    let is_wps = format.eq_ignore_ascii_case("wps");
    if is_wps {
        let header = [
            "Record Type",
            "Employee MOL / ID",
            "Employee Name",
            "Agent / Routing Code",
            "IBAN / Account Number",
            "Pay Start Date",
            "Pay End Date",
            "Days in Period",
            "Fixed Pay",
            "Variable Pay",
            "Net Pay",
            "Currency",
            "Payslip #",
        ];
        let days_in_period = match (
            chrono::NaiveDate::parse_from_str(period_start, "%Y-%m-%d"),
            chrono::NaiveDate::parse_from_str(period_end, "%Y-%m-%d"),
        ) {
            (Ok(s), Ok(e)) => (e - s).num_days().max(0) + 1,
            _ => 30,
        };
        let mut rows = Vec::new();
        let mut total_net_minor = 0_i64;
        while let Some(r) = q_rows.next().await? {
            let j = crate::db::row::row_to_json(&r)?;
            let mut emp_obj = serde_json::json!({
                "national_id": j.get("emp_national_id").cloned().unwrap_or(serde_json::json!("")),
                "meta_json": j.get("emp_meta_json").cloned().unwrap_or(serde_json::json!("{}")),
                "pii_enc": j.get("emp_pii_enc").cloned().unwrap_or(serde_json::Value::Null),
            });
            ensure_meta_object(&mut emp_obj);
            let shaped_emp = vault.shape_employee(emp_obj, reveal_bank);
            let iban = meta_text(&shaped_emp, "iban");
            let account_no = meta_text(&shaped_emp, "account_number");
            let bank_account = if !iban.is_empty() { iban } else { account_no };
            let routing = {
                let r1 = meta_text(&shaped_emp, "ifsc_code");
                if !r1.is_empty() {
                    r1
                } else {
                    meta_text(&shaped_emp, "bank_name")
                }
            };
            let mol_id = {
                let code = j
                    .get("employee_code")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                let nat = shaped_emp
                    .get("national_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                if !nat.is_empty() {
                    nat.to_string()
                } else {
                    code.to_string()
                }
            };

            let basic = j
                .get("basic_salary_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let allowances = j
                .get("allowances_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let ot = j
                .get("overtime_pay_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let reimb = j
                .get("reimbursements_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let ded = j
                .get("total_deductions_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let net = j.get("net_pay_minor").and_then(|v| v.as_i64()).unwrap_or(0);
            let fixed = (basic + allowances - ded).max(0);
            let variable = ot + reimb;
            total_net_minor += net;

            rows.push(vec![
                sanitize_cell("EDR", false),
                sanitize_cell(&mol_id, false),
                sanitize_cell(
                    j.get("employee_name")
                        .and_then(|v| v.as_str())
                        .unwrap_or(""),
                    false,
                ),
                sanitize_cell(&routing, false),
                sanitize_cell(&bank_account, false),
                sanitize_cell(period_start, false),
                sanitize_cell(period_end, false),
                sanitize_cell(&days_in_period.to_string(), true),
                sanitize_cell(&minor_to_decimal(fixed, Some(&run_currency)), true),
                sanitize_cell(&minor_to_decimal(variable, Some(&run_currency)), true),
                sanitize_cell(&minor_to_decimal(net, Some(&run_currency)), true),
                sanitize_cell(&run_currency, false),
                sanitize_cell(
                    j.get("payslip_number")
                        .and_then(|v| v.as_str())
                        .unwrap_or(""),
                    false,
                ),
            ]);
        }
        let edr_count = rows.len();
        rows.push(vec![
            sanitize_cell("SCR", false),
            sanitize_cell(&org_name, false),
            sanitize_cell("", false),
            sanitize_cell("", false),
            sanitize_cell("", false),
            sanitize_cell(pay_date, false),
            sanitize_cell("", false),
            sanitize_cell(&edr_count.to_string(), true),
            sanitize_cell("", false),
            sanitize_cell("", false),
            sanitize_cell(
                &minor_to_decimal(total_net_minor, Some(&run_currency)),
                true,
            ),
            sanitize_cell(&run_currency, false),
            sanitize_cell(run_number, false),
        ]);
        return Ok(ExportResult {
            kind: "payroll_wps".to_string(),
            filename: safe_filename(&format!("wps-{}-{}.csv", run_number, stamp)),
            content: build_csv(&header, &rows),
            is_xml: false,
            rows_count: edr_count,
            applied_filters: vec![],
        });
    }

    let header = [
        "Payslip #",
        "Employee Code",
        "Employee Name",
        "Department",
        "Period Start",
        "Period End",
        "Pay Date",
        "Currency",
        "Basic Salary",
        "Allowances",
        "Overtime Pay",
        "Gross Pay",
        "Statutory Deductions",
        "Advance Deduction",
        "Loan Deduction",
        "Other Deductions",
        "Total Deductions",
        "Reimbursements",
        "Net Pay",
        "Regular Hours",
        "Overtime Hours",
        "Status",
    ];
    let mut rows = Vec::new();
    while let Some(r) = q_rows.next().await? {
        let j = crate::db::row::row_to_json(&r)?;
        let cur = j
            .get("currency")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(&run_currency);
        let amt = |k: &str| {
            let v = j.get(k).and_then(|val| val.as_i64()).unwrap_or(0);
            sanitize_cell(&minor_to_decimal(v, Some(cur)), true)
        };
        let reg_h = j
            .get("regular_hours")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let ot_h = j
            .get("overtime_hours")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        rows.push(vec![
            sanitize_cell(
                j.get("payslip_number")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("employee_code")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("employee_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("department").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("period_start").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("period_end").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("pay_date").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(cur, false),
            amt("basic_salary_minor"),
            amt("allowances_minor"),
            amt("overtime_pay_minor"),
            amt("gross_pay_minor"),
            amt("statutory_deductions_minor"),
            amt("advance_deduction_minor"),
            amt("loan_deduction_minor"),
            amt("other_deductions_minor"),
            amt("total_deductions_minor"),
            amt("reimbursements_minor"),
            amt("net_pay_minor"),
            sanitize_cell(&format!("{:.2}", reg_h), true),
            sanitize_cell(&format!("{:.2}", ot_h), true),
            sanitize_cell(
                j.get("status").and_then(|v| v.as_str()).unwrap_or("DRAFT"),
                false,
            ),
        ]);
    }
    let count = rows.len();
    Ok(ExportResult {
        kind: "payroll_run_csv".to_string(),
        filename: safe_filename(&format!("payroll-{}-{}.csv", run_number, stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: vec![],
    })
}

pub async fn export_payroll_runs_summary(
    conn: &Connection,
    org_id: i64,
) -> Result<ExportResult, AppError> {
    let (_, org_cur, _, stamp) = org_export_context(conn, org_id).await?;
    let mut q_rows = conn
        .query(
            "SELECT run_number, title, period_start, period_end, pay_date, currency, \
             employees_count, total_gross_minor, total_deductions_minor, \
             total_reimbursements_minor, total_net_minor, status, paid_date, payment_reference \
             FROM payroll_runs WHERE org_id = ? ORDER BY period_end DESC, id DESC LIMIT 10000",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let header = [
        "Run #",
        "Title",
        "Period Start",
        "Period End",
        "Pay Date",
        "Currency",
        "Employees",
        "Total Gross",
        "Total Deductions",
        "Total Reimbursements",
        "Total Net",
        "Status",
        "Paid Date",
        "Payment Reference",
    ];
    let mut rows = Vec::new();
    while let Some(r) = q_rows.next().await? {
        let j = crate::db::row::row_to_json(&r)?;
        let cur = j
            .get("currency")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(&org_cur);
        let amt = |k: &str| {
            let v = j.get(k).and_then(|val| val.as_i64()).unwrap_or(0);
            sanitize_cell(&minor_to_decimal(v, Some(cur)), true)
        };
        let emp_count = j
            .get("employees_count")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        rows.push(vec![
            sanitize_cell(
                j.get("run_number").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(j.get("title").and_then(|v| v.as_str()).unwrap_or(""), false),
            sanitize_cell(
                j.get("period_start").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("period_end").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("pay_date").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(cur, false),
            sanitize_cell(&emp_count.to_string(), true),
            amt("total_gross_minor"),
            amt("total_deductions_minor"),
            amt("total_reimbursements_minor"),
            amt("total_net_minor"),
            sanitize_cell(
                j.get("status").and_then(|v| v.as_str()).unwrap_or("DRAFT"),
                false,
            ),
            sanitize_cell(
                j.get("paid_date").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("payment_reference")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                false,
            ),
        ]);
    }
    let count = rows.len();
    Ok(ExportResult {
        kind: "payroll_runs_csv".to_string(),
        filename: safe_filename(&format!("payroll-runs-{}.csv", stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: vec![],
    })
}

pub async fn export_events(
    conn: &Connection,
    org_id: i64,
    event_type: Option<&str>,
    since: Option<&str>,
    until: Option<&str>,
) -> Result<ExportResult, AppError> {
    let (_, _, _, stamp) = org_export_context(conn, org_id).await?;
    let mut sql = "SELECT id, event_type, entity_type, entity_id, created_by_user_id, \
        ip_address, payload_json, created_at FROM events WHERE org_id = ?"
        .to_string();
    let mut args = vec![LibsqlValue::Integer(org_id)];
    if let Some(et) = event_type.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND event_type = ?");
        args.push(LibsqlValue::Text(et.to_string()));
    }
    if let Some(s) = since.map(str::trim).filter(|v| !v.is_empty()) {
        sql.push_str(" AND substr(created_at, 1, 10) >= ?");
        args.push(LibsqlValue::Text(s.to_string()));
    }
    if let Some(u) = until.map(str::trim).filter(|v| !v.is_empty()) {
        sql.push_str(" AND substr(created_at, 1, 10) <= ?");
        args.push(LibsqlValue::Text(u.to_string()));
    }
    sql.push_str(" ORDER BY id DESC LIMIT 100000");

    let header = [
        "ID",
        "Timestamp",
        "Event Type",
        "Entity Type",
        "Entity ID",
        "Actor User ID",
        "IP Address",
        "Payload JSON",
    ];
    let mut rows = Vec::new();
    let mut q_rows = conn.query(&sql, args).await?;
    while let Some(r) = q_rows.next().await? {
        let j = crate::db::row::row_to_json(&r)?;
        let id = j.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let eid = j
            .get("entity_id")
            .and_then(|v| v.as_i64())
            .map(|n| n.to_string())
            .unwrap_or_default();
        let uid = j
            .get("created_by_user_id")
            .and_then(|v| v.as_i64())
            .map(|n| n.to_string())
            .unwrap_or_default();
        rows.push(vec![
            sanitize_cell(&id.to_string(), true),
            sanitize_cell(
                j.get("created_at").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("event_type").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("entity_type").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(&eid, !eid.is_empty()),
            sanitize_cell(&uid, !uid.is_empty()),
            sanitize_cell(
                j.get("ip_address").and_then(|v| v.as_str()).unwrap_or(""),
                false,
            ),
            sanitize_cell(
                j.get("payload_json")
                    .and_then(|v| v.as_str())
                    .unwrap_or("{}"),
                false,
            ),
        ]);
    }
    let count = rows.len();
    Ok(ExportResult {
        kind: "events_csv".to_string(),
        filename: safe_filename(&format!("audit-events-{}.csv", stamp)),
        content: build_csv(&header, &rows),
        is_xml: false,
        rows_count: count,
        applied_filters: vec![],
    })
}
