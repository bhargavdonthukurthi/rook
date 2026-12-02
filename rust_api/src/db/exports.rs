use libsql::{Connection, Value as LibsqlValue};
use std::collections::HashMap;

use crate::db::customer_accounts;
use crate::db::goods_ledger;
use crate::db::price_lists;
use crate::db::retail_items;
use crate::db::sales;
use crate::error::AppError;
use crate::export::{
    build_csv, build_tally_sales_xml, milli_to_decimal, minor_to_decimal, phone_cell,
    safe_filename, sanitize_cell,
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

        let note = r.get("note").and_then(|s| s.as_str()).unwrap_or("");
        let is_interstate = note.to_lowercase().contains("inter-state");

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
            String::new(), // Customer GSTIN
            String::new(), // Outlet
            String::new(), // Salesperson
            sanitize_cell(cur, false),
            sanitize_cell(&minor_to_decimal(subtotal_minor, Some(cur)), true),
            sanitize_cell(&minor_to_decimal(tax_minor, Some(cur)), true),
            sanitize_cell(&cgst, true),
            sanitize_cell(&sgst, true),
            sanitize_cell(&igst, true),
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
    let (currency, stamp) = org_currency_and_stamp(conn, org_id).await?;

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

    let mut org_rows = conn
        .query(
            "SELECT name FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let org_name = if let Some(r) = org_rows.next().await? {
        r.get_value(0)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_else(|| "Organization".to_string())
    } else {
        "Organization".to_string()
    };

    let sales_records = page
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let xml = build_tally_sales_xml(&org_name, &currency, &sales_records);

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
        goods_ledger::list_goods_ledger(conn, org_id, client_id, status, q, 100_001, 0).await?;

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
