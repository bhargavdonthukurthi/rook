use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Value as JsonValue, json};
use std::collections::BTreeMap;

use crate::db::row::row_to_json;
use crate::error::AppError;

pub async fn org_currency(conn: &Connection, org_id: i64) -> Result<String, AppError> {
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
    Ok(cur)
}

fn from_minor(minor: i64, currency: &str) -> f64 {
    crate::db::documents::from_minor(
        minor,
        crate::db::documents::currency_exponent(Some(currency)),
    )
}

const DASHBOARD_DOCUMENT_COLUMNS: &str = "id, org_id, client_id, project_id, kind, reference, recipient, \
    status, issue_date, due_date, tax_percent, project, pdf_layout, retention_percent, \
    retention_amount, retention_amount_minor, retention_release_date, retention_status, \
    discount_value, discount_is_percent, shipping_charges, adjustment, round_off, currency, \
    total, total_minor, balance_due, balance_due_minor, subtotal_minor, discount_amount_minor, \
    tax_amount_minor, created_at, updated_at";

const PROFITABILITY_SQL: &str = "SELECT p.id, p.name, p.contract_value_minor, p.status, \
    COALESCE(inv.revenue, 0) AS revenue_minor, \
    COALESCE((SELECT SUM(e.amount_minor) FROM project_expenses e WHERE e.project_id = p.id), 0) AS cost_minor FROM projects p \
    LEFT JOIN (SELECT project_id, SUM(total_minor) AS revenue FROM documents \
               WHERE org_id = ? AND kind = 'invoice' \
               AND currency = COALESCE((SELECT currency FROM orgs WHERE id = ?), 'USD') \
               AND status NOT IN ('draft', 'void') \
               GROUP BY project_id) inv ON inv.project_id = p.id \
    WHERE p.org_id = ? ORDER BY p.name";

async fn table_exists(conn: &Connection, table: &str) -> Result<bool, AppError> {
    let mut rows = conn
        .query(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
            [LibsqlValue::Text(table.to_string())],
        )
        .await?;
    Ok(rows.next().await?.is_some())
}

async fn column_exists(conn: &Connection, table: &str, col: &str) -> Result<bool, AppError> {
    let mut rows = conn
        .query(
            "SELECT 1 FROM pragma_table_info(?) WHERE name = ? LIMIT 1",
            [
                LibsqlValue::Text(table.to_string()),
                LibsqlValue::Text(col.to_string()),
            ],
        )
        .await?;
    Ok(rows.next().await?.is_some())
}

async fn optional_org_count(conn: &Connection, table: &str, org_id: i64) -> Result<i64, AppError> {
    if !table_exists(conn, table).await? {
        return Ok(0);
    }
    let sql = format!("SELECT COUNT(*) FROM {} WHERE org_id = ?", table);
    let mut rows = conn.query(&sql, [LibsqlValue::Integer(org_id)]).await?;
    Ok(rows
        .next()
        .await?
        .and_then(|r| r.get_value(0).ok().and_then(|v| v.as_integer().copied()))
        .unwrap_or(0))
}

fn has_mod(enabled: &[String], module_id: &str) -> bool {
    crate::modules::has_module_with_dependencies(enabled, module_id)
}

const OPERATIONAL_QUEUE_CAP: i64 = 100;

async fn bounded_count(
    conn: &Connection,
    inner_sql: &str,
    org_id: i64,
    cap: i64,
) -> Result<(i64, bool), AppError> {
    let sql = format!("SELECT COUNT(*) FROM ({inner_sql} LIMIT {})", cap + 1);
    let mut rows = conn.query(&sql, [LibsqlValue::Integer(org_id)]).await?;
    let raw = rows
        .next()
        .await?
        .and_then(|r| r.get_value(0).ok().and_then(|v| v.as_integer().copied()))
        .unwrap_or(0);
    Ok((raw.min(cap), raw > cap))
}

async fn has_any_row(conn: &Connection, inner_sql: &str, org_id: i64) -> Result<i64, AppError> {
    let sql = format!("{inner_sql} LIMIT 1");
    let mut rows = conn.query(&sql, [LibsqlValue::Integer(org_id)]).await?;
    Ok(if rows.next().await?.is_some() { 1 } else { 0 })
}

fn enabled_doc_kinds_sql(has_invoices: bool, has_quotes: bool) -> Option<&'static str> {
    match (has_invoices, has_quotes) {
        (true, true) => Some("kind IN ('invoice', 'quote')"),
        (true, false) => Some("kind = 'invoice'"),
        (false, true) => Some("kind = 'quote'"),
        (false, false) => None,
    }
}

pub async fn dashboard_operational(conn: &Connection, org_id: i64) -> Result<JsonValue, AppError> {
    let enabled_set = crate::auth::active_modules_for_org(conn, org_id).await?;
    let enabled: Vec<String> = enabled_set.into_iter().collect();
    dashboard_operational_with_modules(conn, org_id, &enabled).await
}

pub async fn dashboard_operational_with_modules(
    conn: &Connection,
    org_id: i64,
    enabled: &[String],
) -> Result<JsonValue, AppError> {
    let has_employees = has_mod(enabled, "employees");
    let has_quotes = has_mod(enabled, "quotes");
    let has_invoices = has_mod(enabled, "invoices");
    let has_clients = has_mod(enabled, "clients");
    let has_projects = has_mod(enabled, "projects");
    let has_payments = has_mod(enabled, "payments");
    let has_timesheets = has_mod(enabled, "timesheets");

    let currency = org_currency(conn, org_id).await?;
    // Existence-only probes (0 or 1) for operational setup prompts — never displayed as exact totals.
    let stats = json!({
        "employees": if has_employees { has_any_row(conn, "SELECT 1 FROM employees WHERE org_id = ?", org_id).await? } else { 0 },
        "quotes": if has_quotes { has_any_row(conn, "SELECT 1 FROM documents WHERE org_id = ? AND kind = 'quote'", org_id).await? } else { 0 },
        "invoices": if has_invoices { has_any_row(conn, "SELECT 1 FROM documents WHERE org_id = ? AND kind = 'invoice'", org_id).await? } else { 0 },
        "clients": if has_clients { has_any_row(conn, "SELECT 1 FROM clients WHERE org_id = ?", org_id).await? } else { 0 },
        "projects": if has_projects { has_any_row(conn, "SELECT 1 FROM projects WHERE org_id = ?", org_id).await? } else { 0 },
        "payments": if has_payments { has_any_row(conn, "SELECT 1 FROM invoice_payments WHERE org_id = ?", org_id).await? } else { 0 },
        "timesheets": if has_timesheets && table_exists(conn, "timesheets").await? {
            has_any_row(conn, "SELECT 1 FROM timesheets WHERE org_id = ?", org_id).await?
        } else { 0 },
        "payroll_runs": 0,
        "milestones": if has_projects {
            has_any_row(conn, "SELECT 1 FROM project_milestones m JOIN projects p ON p.id = m.project_id WHERE p.org_id = ?", org_id).await?
        } else { 0 },
        "contracts": 0,
    });

    let retentions_fut = async {
        if !has_invoices {
            return Ok::<Vec<JsonValue>, AppError>(Vec::new());
        }
        let sql = format!(
            "SELECT {} FROM documents WHERE org_id = ? AND kind = 'invoice' AND retention_percent > 0 \
             AND retention_status = 'held' AND status != 'void' ORDER BY retention_release_date LIMIT 20",
            DASHBOARD_DOCUMENT_COLUMNS
        );
        let mut ret_rows = conn.query(&sql, [LibsqlValue::Integer(org_id)]).await?;
        let mut out = Vec::new();
        while let Some(r) = ret_rows.next().await? {
            out.push(row_to_json(&r)?);
        }
        Ok::<Vec<JsonValue>, AppError>(out)
    };

    let recent_fut = async {
        let Some(kind_sql) = enabled_doc_kinds_sql(has_invoices, has_quotes) else {
            return Ok::<Vec<JsonValue>, AppError>(Vec::new());
        };
        let sql = format!(
            "SELECT {} FROM documents WHERE org_id = ? AND {kind_sql} ORDER BY created_at DESC, id DESC LIMIT 5",
            DASHBOARD_DOCUMENT_COLUMNS
        );
        let mut rec_rows = conn.query(&sql, [LibsqlValue::Integer(org_id)]).await?;
        let mut out = Vec::new();
        while let Some(r) = rec_rows.next().await? {
            out.push(row_to_json(&r)?);
        }
        Ok::<Vec<JsonValue>, AppError>(out)
    };

    let action_center_fut = build_action_center(conn, org_id, enabled, false);

    let (
        upcoming_retentions,
        recent_documents,
        (
            needs_attention,
            upcoming_7d,
            _cash_summary,
            _active_projects_summary,
            recent_activity_feed,
        ),
    ) = tokio::try_join!(retentions_fut, recent_fut, action_center_fut)?;

    Ok(json!({
        "scope": "operational",
        "currency": currency,
        "stats": stats,
        "upcoming_retentions": upcoming_retentions,
        "recent_documents": recent_documents,
        "needs_attention": needs_attention,
        "upcoming_7d": upcoming_7d,
        "recent_activity_feed": recent_activity_feed,
    }))
}

pub async fn dashboard(conn: &Connection, org_id: i64) -> Result<JsonValue, AppError> {
    let enabled_set = crate::auth::active_modules_for_org(conn, org_id).await?;
    let enabled: Vec<String> = enabled_set.into_iter().collect();
    dashboard_with_modules(conn, org_id, &enabled).await
}

pub async fn dashboard_with_modules(
    conn: &Connection,
    org_id: i64,
    enabled: &[String],
) -> Result<JsonValue, AppError> {
    let has_employees = has_mod(enabled, "employees");
    let has_quotes = has_mod(enabled, "quotes");
    let has_invoices = has_mod(enabled, "invoices");
    let has_clients = has_mod(enabled, "clients");
    let has_projects = has_mod(enabled, "projects");
    let has_payments = has_mod(enabled, "payments");
    let has_timesheets = has_mod(enabled, "timesheets");
    let has_payroll = has_mod(enabled, "payroll");

    let scalars_fut = async {
        let currency = org_currency(conn, org_id).await?;
        let employees = if has_employees {
            optional_org_count(conn, "employees", org_id).await?
        } else {
            0
        };
        let clients = if has_clients {
            optional_org_count(conn, "clients", org_id).await?
        } else {
            0
        };
        let projects = if has_projects {
            optional_org_count(conn, "projects", org_id).await?
        } else {
            0
        };
        let payments = if has_payments {
            optional_org_count(conn, "invoice_payments", org_id).await?
        } else {
            0
        };
        let timesheets = if has_timesheets {
            optional_org_count(conn, "timesheets", org_id).await?
        } else {
            0
        };
        let payroll_runs = if has_payroll {
            optional_org_count(conn, "payroll_runs", org_id).await?
        } else {
            0
        };
        let contracts = if has_projects {
            optional_org_count(conn, "contracts", org_id).await?
        } else {
            0
        };
        let milestones = if has_projects {
            let mut rows = conn
                .query(
                    "SELECT COUNT(*) FROM project_milestones m JOIN projects p ON p.id = m.project_id WHERE p.org_id = ?1",
                    [LibsqlValue::Integer(org_id)],
                )
                .await?;
            rows.next()
                .await?
                .and_then(|r| r.get_value(0).ok().and_then(|v| v.as_integer().copied()))
                .unwrap_or(0)
        } else {
            0
        };
        let quotes = if has_quotes {
            let mut rows = conn
                .query(
                    "SELECT COUNT(*) FROM documents WHERE org_id = ?1 AND kind = 'quote'",
                    [LibsqlValue::Integer(org_id)],
                )
                .await?;
            rows.next()
                .await?
                .and_then(|r| r.get_value(0).ok().and_then(|v| v.as_integer().copied()))
                .unwrap_or(0)
        } else {
            0
        };
        let total_expenses_minor = if has_projects {
            let mut rows = conn
                .query(
                    "SELECT COALESCE(SUM(e.amount_minor), 0) FROM project_expenses e JOIN projects p ON p.id = e.project_id WHERE p.org_id = ?1",
                    [LibsqlValue::Integer(org_id)],
                )
                .await?;
            rows.next()
                .await?
                .and_then(|r| r.get_value(0).ok().and_then(|v| v.as_integer().copied()))
                .unwrap_or(0)
        } else {
            0
        };
        let (invoices, tot_inv_m, tot_out_m, tot_ret_m, month_bill_m) = if has_invoices {
            let mut rows = conn
                .query(
                    "SELECT \
                     COUNT(*), \
                     COALESCE(SUM(CASE WHEN currency = ?2 AND status NOT IN ('draft', 'void') THEN total_minor ELSE 0 END), 0), \
                     COALESCE(SUM(CASE WHEN currency = ?2 AND status NOT IN ('draft', 'void') THEN balance_due_minor ELSE 0 END), 0), \
                     COALESCE(SUM(CASE WHEN currency = ?2 AND status = 'paid_retention' AND retention_status = 'held' THEN retention_amount_minor ELSE 0 END), 0), \
                     COALESCE(SUM(CASE WHEN currency = ?2 AND status NOT IN ('draft', 'open', 'pending_approval', 'void') AND strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now') THEN total_minor ELSE 0 END), 0) \
                     FROM documents WHERE org_id = ?1 AND kind = 'invoice'",
                    [LibsqlValue::Integer(org_id), LibsqlValue::Text(currency.clone())],
                )
                .await?;
            if let Some(r) = rows.next().await? {
                (
                    r.get_value(0)?.as_integer().copied().unwrap_or(0),
                    r.get_value(1)?.as_integer().copied().unwrap_or(0),
                    r.get_value(2)?.as_integer().copied().unwrap_or(0),
                    r.get_value(3)?.as_integer().copied().unwrap_or(0),
                    r.get_value(4)?.as_integer().copied().unwrap_or(0),
                )
            } else {
                (0, 0, 0, 0, 0)
            }
        } else {
            (0, 0, 0, 0, 0)
        };
        let stats = json!({
            "employees": employees,
            "quotes": quotes,
            "invoices": invoices,
            "clients": clients,
            "projects": projects,
            "payments": payments,
            "timesheets": timesheets,
            "payroll_runs": payroll_runs,
            "milestones": milestones,
            "contracts": contracts,
        });
        Ok::<(String, JsonValue, i64, (i64, i64, i64, i64)), AppError>((
            currency,
            stats,
            total_expenses_minor,
            (tot_inv_m, tot_out_m, tot_ret_m, month_bill_m),
        ))
    };

    let retentions_fut = async {
        if !has_invoices {
            return Ok::<Vec<JsonValue>, AppError>(Vec::new());
        }
        let sql = format!(
            "SELECT {} FROM documents WHERE org_id = ? AND kind = 'invoice' AND retention_percent > 0 \
             AND retention_status = 'held' AND status != 'void' ORDER BY retention_release_date LIMIT 20",
            DASHBOARD_DOCUMENT_COLUMNS
        );
        let mut ret_rows = conn.query(&sql, [LibsqlValue::Integer(org_id)]).await?;

        let mut upcoming_retentions = Vec::new();
        while let Some(r) = ret_rows.next().await? {
            upcoming_retentions.push(row_to_json(&r)?);
        }
        Ok::<Vec<JsonValue>, AppError>(upcoming_retentions)
    };

    let profitability_fut = async {
        if !has_projects || !has_invoices {
            return Ok::<Vec<(i64, String, i64, String, i64, i64)>, AppError>(Vec::new());
        }
        let mut prof_rows = conn
            .query(
                PROFITABILITY_SQL,
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await?;

        let mut rows_out = Vec::new();
        while let Some(r) = prof_rows.next().await? {
            let pid = r.get_value(0)?.as_integer().copied().unwrap_or(0);
            let name = r
                .get_value(1)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let cv_m = r.get_value(2)?.as_integer().copied().unwrap_or(0);
            let status = r
                .get_value(3)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let rev_m = r.get_value(4)?.as_integer().copied().unwrap_or(0);
            let cost_m = r.get_value(5)?.as_integer().copied().unwrap_or(0);
            rows_out.push((pid, name, cv_m, status, rev_m, cost_m));
        }
        Ok::<Vec<(i64, String, i64, String, i64, i64)>, AppError>(rows_out)
    };

    let by_currency_fut = async {
        if !has_invoices {
            return Ok::<Vec<JsonValue>, AppError>(Vec::new());
        }
        let mut cur_rows = conn
            .query(
                "SELECT currency, \
                 COALESCE(SUM(total_minor), 0) AS total_invoiced_minor, \
                 COALESCE(SUM(balance_due_minor), 0) AS total_outstanding_minor \
                 FROM documents WHERE org_id = ? AND kind = 'invoice' AND status NOT IN ('draft', 'void') \
                 GROUP BY currency ORDER BY currency",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;

        let mut by_currency = Vec::new();
        while let Some(r) = cur_rows.next().await? {
            by_currency.push(row_to_json(&r)?);
        }
        Ok::<Vec<JsonValue>, AppError>(by_currency)
    };

    let recent_fut = async {
        let Some(kind_sql) = enabled_doc_kinds_sql(has_invoices, has_quotes) else {
            return Ok::<Vec<JsonValue>, AppError>(Vec::new());
        };
        let sql = format!(
            "SELECT {} FROM documents WHERE org_id = ? AND {kind_sql} ORDER BY created_at DESC, id DESC LIMIT 5",
            DASHBOARD_DOCUMENT_COLUMNS
        );
        let mut recent_rows = conn.query(&sql, [LibsqlValue::Integer(org_id)]).await?;

        let mut recent_documents = Vec::new();
        while let Some(r) = recent_rows.next().await? {
            recent_documents.push(row_to_json(&r)?);
        }
        Ok::<Vec<JsonValue>, AppError>(recent_documents)
    };

    let invoice_summaries_fut = async {
        if !has_invoices {
            return Ok::<Vec<JsonValue>, AppError>(Vec::new());
        }
        let mut summary_rows = conn
            .query(
                "SELECT id, status, issue_date, total_minor, retention_status, retention_amount_minor, currency \
                 FROM documents WHERE org_id = ?1 AND kind = 'invoice' AND status != 'void' \
                 ORDER BY issue_date DESC, id DESC",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;

        let mut summaries = Vec::new();
        while let Some(r) = summary_rows.next().await? {
            summaries.push(row_to_json(&r)?);
        }
        Ok::<Vec<JsonValue>, AppError>(summaries)
    };

    let action_center_fut = build_action_center(conn, org_id, enabled, true);

    let (
        (currency, stats, total_expenses_minor, (tot_inv_m, tot_out_m, tot_ret_m, month_bill_m)),
        upcoming_retentions,
        profitability_rows,
        by_currency,
        recent_documents,
        invoice_summaries,
        (needs_attention, upcoming_7d, cash_summary, active_projects_summary, recent_activity_feed),
    ) = tokio::try_join!(
        scalars_fut,
        retentions_fut,
        profitability_fut,
        by_currency_fut,
        recent_fut,
        invoice_summaries_fut,
        action_center_fut,
    )?;

    let profitability: Vec<JsonValue> = profitability_rows
        .into_iter()
        .map(|(pid, name, cv_m, status, rev_m, cost_m)| {
            let prof_m = rev_m - cost_m;
            json!({
                "id": pid,
                "name": name,
                "contract_value_minor": cv_m,
                "status": status,
                "revenue_minor": rev_m,
                "cost_minor": cost_m,
                "profit_minor": prof_m,
                "currency": currency,
                "contract_value": from_minor(cv_m, &currency),
                "revenue": from_minor(rev_m, &currency),
                "cost": from_minor(cost_m, &currency),
                "profit": from_minor(prof_m, &currency)
            })
        })
        .collect();

    Ok(json!({
        "stats": stats,
        "upcoming_retentions": upcoming_retentions,
        "total_expenses": from_minor(total_expenses_minor, &currency),
        "total_expenses_minor": total_expenses_minor,
        "projects_profitability": profitability,
        "total_invoiced": from_minor(tot_inv_m, &currency),
        "total_outstanding": from_minor(tot_out_m, &currency),
        "total_retention_locked": from_minor(tot_ret_m, &currency),
        "month_billing": from_minor(month_bill_m, &currency),
        "by_currency": by_currency,
        "recent_documents": recent_documents,
        "invoice_summaries": invoice_summaries,
        "needs_attention": needs_attention,
        "upcoming_7d": upcoming_7d,
        "cash_summary": cash_summary,
        "active_projects_summary": active_projects_summary,
        "recent_activity_feed": recent_activity_feed
    }))
}

async fn currency_bucket_rows(
    conn: &Connection,
    sql: &str,
    org_id: i64,
    fallback_currency: &str,
) -> Result<(i64, Vec<JsonValue>), AppError> {
    let mut rows = conn.query(sql, [LibsqlValue::Integer(org_id)]).await?;
    let mut total_count = 0_i64;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        let currency = r
            .get_value(0)?
            .as_text()
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| fallback_currency.to_string());
        let count = r.get_value(1)?.as_integer().copied().unwrap_or(0);
        let total_minor = r.get_value(2)?.as_integer().copied().unwrap_or(0);
        total_count += count;
        out.push(json!({
            "currency": currency,
            "count": count,
            "total_minor": total_minor
        }));
    }
    Ok((total_count, out))
}

fn friendly_entity_label(entity_type: &str) -> String {
    match entity_type.trim() {
        "invoice" | "invoices" => "invoice".to_string(),
        "quote" | "quotes" => "quote".to_string(),
        "credit_note" => "credit note".to_string(),
        "document" | "documents" => "document".to_string(),
        "payment" | "invoice_payments" => "payment".to_string(),
        "payment_applications" | "payment_application" => "payment application".to_string(),
        "project" | "projects" => "project".to_string(),
        "milestone" | "project_milestones" => "project milestone".to_string(),
        "expense" | "project_expenses" => "project expense".to_string(),
        "client" | "clients" => "client".to_string(),
        "timesheet" | "timesheets" => "timesheet".to_string(),
        "employee" | "employees" => "employee".to_string(),
        "stock_movements" | "stock" => "stock movement".to_string(),
        "account_entries" | "customer_account" => "customer account entry".to_string(),
        "purchase_entries" | "purchases" => "supplier bill".to_string(),
        "contracts" | "contract" => "contract".to_string(),
        "contract_change_orders" => "variation order".to_string(),
        "document_follow_ups" => "follow-up".to_string(),
        "notification_drafts" => "notification draft".to_string(),
        "orgs" | "org" => "workspace settings".to_string(),
        other => other.replace('_', " "),
    }
}

fn describe_event(event_type: &str, entity_type: &str, entity_id: i64) -> String {
    let label = friendly_entity_label(entity_type);
    let target = if label.is_empty() {
        "record".to_string()
    } else if entity_id > 0 {
        format!("{label} #{entity_id}")
    } else {
        label
    };
    match event_type {
        "document.created" => format!("Created {target}"),
        "document.updated" => format!("Updated {target}"),
        "document.status_changed" => format!("Updated status on {target}"),
        "document.voided" => format!("Voided {target}"),
        "credit_note.created" => format!("Issued credit note ({target})"),
        "quote.converted_to_invoice" => format!("Converted quote to {target}"),
        "quote.converted_to_project" => format!("Created project from quote ({target})"),
        "quote.responded" => format!("Customer responded to {target}"),
        "payment.recorded" => format!("Recorded payment on {target}"),
        "payment.deleted" => format!("Removed payment on {target}"),
        "payment.allocated" => format!("Allocated multi-invoice payment ({target})"),
        "retention.released" => format!("Released retention on {target}"),
        "retention.due" => format!("Retention release due for {target}"),
        "expense.created" => format!("Logged expense ({target})"),
        "project.created" => format!("Created {target}"),
        "milestone.created" => format!("Added milestone ({target})"),
        "timesheet.submitted" => format!("Submitted {target} for approval"),
        "timesheet.approved" => format!("Approved {target}"),
        "payment_application.created" => format!("Created {target}"),
        "payment_application.updated" => format!("Updated {target}"),
        "payment_application.invoiced" => format!("Converted {target} to invoice"),
        "stock.adjusted" => format!("Recorded stock adjustment ({target})"),
        "stock.deducted" => format!("Deducted stock for sale ({target})"),
        "stock.restored" => format!("Restored stock from return/void ({target})"),
        "email.sent" => format!("Sent email for {target}"),
        "email.failed" => format!("Email delivery failed for {target}"),
        "portal.payment_settled" => format!("Settled online portal payment ({target})"),
        "invoice.overdue" => format!("Invoice marked overdue ({target})"),
        "budget.threshold_crossed" => format!("Project budget threshold reached ({target})"),
        "org.email_settings_updated" => "Updated workspace email delivery settings".to_string(),
        "org.updated" => "Updated organization settings".to_string(),
        other => {
            let mut action = other.replace(['.', '_'], " ");
            if let Some(first) = action.get_mut(0..1) {
                first.make_ascii_uppercase();
            }
            format!("{action} ({target})")
        }
    }
}

async fn build_action_center(
    conn: &Connection,
    org_id: i64,
    enabled: &[String],
    include_cash_summary: bool,
) -> Result<
    (
        JsonValue,
        Vec<JsonValue>,
        JsonValue,
        Vec<JsonValue>,
        Vec<JsonValue>,
    ),
    AppError,
> {
    let has_invoices = has_mod(enabled, "invoices");
    let has_quotes = has_mod(enabled, "quotes");
    let has_projects = has_mod(enabled, "projects");
    let has_timesheets = has_mod(enabled, "timesheets");
    let has_payments = has_mod(enabled, "payments");
    let fallback_currency = org_currency(conn, org_id).await?;

    let (overdue_count, overdue_capped, overdue_cur) = if !has_invoices {
        (0, false, Vec::new())
    } else if include_cash_summary {
        let (c, cur) = currency_bucket_rows(
            conn,
            "SELECT COALESCE(NULLIF(currency, ''), ''), COUNT(*), COALESCE(SUM(balance_due_minor), 0) \
             FROM documents WHERE org_id = ? AND kind = 'invoice' \
             AND (status = 'overdue' OR (status IN ('approved', 'partially_paid') AND due_date IS NOT NULL AND due_date <> '' AND substr(due_date, 1, 10) < date('now'))) \
             AND balance_due_minor > 0 \
             GROUP BY COALESCE(NULLIF(currency, ''), '') ORDER BY 1",
            org_id,
            &fallback_currency,
        )
        .await?;
        (c, false, cur)
    } else {
        let (c, capped) = bounded_count(
            conn,
            "SELECT 1 FROM documents WHERE org_id = ? AND kind = 'invoice' \
             AND (status = 'overdue' OR (status IN ('approved', 'partially_paid') AND due_date IS NOT NULL AND due_date <> '' AND substr(due_date, 1, 10) < date('now'))) \
             AND balance_due_minor > 0",
            org_id,
            OPERATIONAL_QUEUE_CAP,
        )
        .await?;
        (c, capped, Vec::new())
    };

    let (pending_inv_count, pending_inv_capped, pending_inv_cur) = if !has_invoices {
        (0, false, Vec::new())
    } else if include_cash_summary {
        let (c, cur) = currency_bucket_rows(
            conn,
            "SELECT COALESCE(NULLIF(currency, ''), ''), COUNT(*), COALESCE(SUM(total_minor), 0) \
             FROM documents WHERE org_id = ? AND kind = 'invoice' AND status = 'pending_approval' \
             GROUP BY COALESCE(NULLIF(currency, ''), '') ORDER BY 1",
            org_id,
            &fallback_currency,
        )
        .await?;
        (c, false, cur)
    } else {
        let (c, capped) = bounded_count(
            conn,
            "SELECT 1 FROM documents WHERE org_id = ? AND kind = 'invoice' AND status = 'pending_approval'",
            org_id,
            OPERATIONAL_QUEUE_CAP,
        )
        .await?;
        (c, capped, Vec::new())
    };

    let (expiring_quotes_count, expiring_quotes_capped, expiring_quotes_cur) = if !has_quotes {
        (0, false, Vec::new())
    } else if include_cash_summary {
        let (c, cur) = currency_bucket_rows(
            conn,
            "SELECT COALESCE(NULLIF(currency, ''), ''), COUNT(*), COALESCE(SUM(total_minor), 0) \
             FROM documents WHERE org_id = ? AND kind = 'quote' AND status IN ('draft', 'open', 'pending_approval') \
             AND due_date IS NOT NULL AND due_date <> '' \
             AND substr(due_date, 1, 10) >= date('now') AND substr(due_date, 1, 10) <= date('now', '+7 days') \
             GROUP BY COALESCE(NULLIF(currency, ''), '') ORDER BY 1",
            org_id,
            &fallback_currency,
        )
        .await?;
        (c, false, cur)
    } else {
        let (c, capped) = bounded_count(
            conn,
            "SELECT 1 FROM documents WHERE org_id = ? AND kind = 'quote' AND status IN ('draft', 'open', 'pending_approval') \
             AND due_date IS NOT NULL AND due_date <> '' \
             AND substr(due_date, 1, 10) >= date('now') AND substr(due_date, 1, 10) <= date('now', '+7 days')",
            org_id,
            OPERATIONAL_QUEUE_CAP,
        )
        .await?;
        (c, capped, Vec::new())
    };

    let (due_soon_count, due_soon_cur) = if include_cash_summary && has_invoices {
        currency_bucket_rows(
            conn,
            "SELECT COALESCE(NULLIF(currency, ''), ''), COUNT(*), COALESCE(SUM(balance_due_minor), 0) \
             FROM documents WHERE org_id = ? AND kind = 'invoice' AND status IN ('approved', 'partially_paid') \
             AND due_date IS NOT NULL AND due_date <> '' \
             AND substr(due_date, 1, 10) >= date('now') AND substr(due_date, 1, 10) <= date('now', '+7 days') \
             AND balance_due_minor > 0 \
             GROUP BY COALESCE(NULLIF(currency, ''), '') ORDER BY 1",
            org_id,
            &fallback_currency,
        )
        .await?
    } else {
        (0, Vec::new())
    };

    let (has_ms_meta, has_ms_due) = if has_projects {
        (
            column_exists(conn, "project_milestones", "meta_json").await?,
            column_exists(conn, "project_milestones", "due_date").await?,
        )
    } else {
        (false, false)
    };
    let ms_due_expr = if has_ms_meta {
        "COALESCE(NULLIF(json_extract(m.meta_json, '$.due_date'), ''), NULLIF(p.end_date, ''))"
    } else if has_ms_due {
        "COALESCE(NULLIF(m.due_date, ''), NULLIF(p.end_date, ''))"
    } else {
        "NULLIF(p.end_date, '')"
    };

    let (upcoming_milestones_count, upcoming_milestones_capped) = if has_projects {
        let ms_inner = format!(
            "SELECT 1 FROM project_milestones m JOIN projects p ON p.id = m.project_id \
             WHERE p.org_id = ? AND LOWER(m.status) NOT IN ('invoiced', 'paid', 'completed', 'cancelled') \
             AND {ms_due_expr} IS NOT NULL \
             AND substr({ms_due_expr}, 1, 10) >= date('now') \
             AND substr({ms_due_expr}, 1, 10) <= date('now', '+7 days')"
        );
        if include_cash_summary {
            let ms_cnt_sql = format!("SELECT COUNT(*) FROM ({ms_inner})");
            let mut ms_cnt_rows = conn
                .query(&ms_cnt_sql, [LibsqlValue::Integer(org_id)])
                .await?;
            let c = ms_cnt_rows
                .next()
                .await?
                .and_then(|r| r.get_value(0).ok().and_then(|v| v.as_integer().copied()))
                .unwrap_or(0);
            (c, false)
        } else {
            bounded_count(conn, &ms_inner, org_id, OPERATIONAL_QUEUE_CAP).await?
        }
    } else {
        (0, false)
    };

    let (pending_timesheets_count, pending_timesheets_capped) =
        if has_timesheets && table_exists(conn, "timesheets").await? {
            if include_cash_summary {
                let mut ts_cnt_rows = conn
                    .query(
                        "SELECT COUNT(*) FROM timesheets WHERE org_id = ? AND status = 'SUBMITTED'",
                        [LibsqlValue::Integer(org_id)],
                    )
                    .await?;
                let c = ts_cnt_rows
                    .next()
                    .await?
                    .and_then(|r| r.get_value(0).ok().and_then(|v| v.as_integer().copied()))
                    .unwrap_or(0);
                (c, false)
            } else {
                bounded_count(
                    conn,
                    "SELECT 1 FROM timesheets WHERE org_id = ? AND status = 'SUBMITTED'",
                    org_id,
                    OPERATIONAL_QUEUE_CAP,
                )
                .await?
            }
        } else {
            (0, false)
        };

    // Cash collected in the current calendar month by invoice currency (report scope only).
    let mut collected_month_cur = Vec::new();
    let mut expected_receipts_cur: Vec<JsonValue> = Vec::new();
    if include_cash_summary && has_payments && has_invoices {
        let mut collected_rows = conn
            .query(
                "SELECT cur, SUM(amount_minor) FROM (SELECT COALESCE(NULLIF(d.currency, ''), ?2) AS cur, \
                 CASE WHEN ip.amount_minor > 0 THEN ip.amount_minor ELSE CAST(ROUND(ip.amount * 100) AS INTEGER) END AS amount_minor \
                 FROM invoice_payments ip JOIN documents d ON d.id = ip.invoice_id AND d.org_id = ip.org_id \
                 WHERE ip.org_id = ?1 AND strftime('%Y-%m', substr(ip.payment_date, 1, 10)) = strftime('%Y-%m', 'now') \
                 UNION ALL SELECT currency AS cur, amount_minor FROM customer_credit_receipts WHERE org_id = ?1 AND reversed_at IS NULL AND source_kind IN ('cash','legacy') AND strftime('%Y-%m', received_date) = strftime('%Y-%m', 'now') \
                 UNION ALL SELECT r.currency AS cur, -f.amount_minor FROM customer_credit_refunds f JOIN customer_credit_receipts r ON r.org_id = f.org_id AND r.id = f.credit_id WHERE f.org_id = ?1 AND f.reversed_at IS NULL AND strftime('%Y-%m', f.refund_date) = strftime('%Y-%m', 'now')) GROUP BY cur ORDER BY cur",
                [LibsqlValue::Integer(org_id), LibsqlValue::Text(fallback_currency.clone())],
            )
            .await?;
        while let Some(r) = collected_rows.next().await? {
            let currency = r
                .get_value(0)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_else(|| fallback_currency.clone());
            let total_minor = r.get_value(1)?.as_integer().copied().unwrap_or(0);
            collected_month_cur.push(json!({ "currency": currency, "total_minor": total_minor }));
        }
    }
    if include_cash_summary && has_invoices {
        // Expected receipts = overdue + due within 7 days per currency.
        let mut expected_map: BTreeMap<String, i64> = BTreeMap::new();
        for entry in overdue_cur.iter().chain(due_soon_cur.iter()) {
            if let (Some(cur), Some(amt)) = (
                entry.get("currency").and_then(|v| v.as_str()),
                entry.get("total_minor").and_then(|v| v.as_i64()),
            ) {
                *expected_map.entry(cur.to_string()).or_insert(0) += amt;
            }
        }
        expected_receipts_cur = expected_map
            .into_iter()
            .map(|(currency, total_minor)| json!({ "currency": currency, "total_minor": total_minor }))
            .collect();
    }

    // Upcoming items over today .. +7 days (due invoices, expiring quotes, scheduled milestones).
    let mut upcoming_7d = Vec::new();
    let upcoming_doc_clause = match (has_invoices, has_quotes) {
        (true, true) => Some(
            "((kind = 'invoice' AND status IN ('approved', 'overdue', 'partially_paid')) OR (kind = 'quote' AND status IN ('draft', 'open', 'pending_approval')))",
        ),
        (true, false) => {
            Some("(kind = 'invoice' AND status IN ('approved', 'overdue', 'partially_paid'))")
        }
        (false, true) => {
            Some("(kind = 'quote' AND status IN ('draft', 'open', 'pending_approval'))")
        }
        (false, false) => None,
    };
    if let Some(doc_clause) = upcoming_doc_clause {
        let up_sql = format!(
            "SELECT kind, id, COALESCE(reference, '') AS ref, COALESCE(recipient, '') AS title, \
             substr(due_date, 1, 10) AS due_d, COALESCE(NULLIF(currency, ''), ?2) AS cur, \
             CASE WHEN kind = 'invoice' THEN balance_due_minor ELSE total_minor END AS amt, status \
             FROM documents \
             WHERE org_id = ?1 \
             AND {doc_clause} \
             AND due_date IS NOT NULL AND due_date <> '' \
             AND substr(due_date, 1, 10) >= date('now') AND substr(due_date, 1, 10) <= date('now', '+7 days') \
             ORDER BY due_d ASC, id DESC LIMIT 8"
        );
        let mut upcoming_rows = conn
            .query(
                &up_sql,
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Text(fallback_currency.clone()),
                ],
            )
            .await?;
        while let Some(r) = upcoming_rows.next().await? {
            let kind = r
                .get_value(0)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let id = r.get_value(1)?.as_integer().copied().unwrap_or(0);
            let reference = r
                .get_value(2)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let title = r
                .get_value(3)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let due_date = r
                .get_value(4)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let currency = r
                .get_value(5)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let amount_minor = r.get_value(6)?.as_integer().copied().unwrap_or(0);
            let status = r
                .get_value(7)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            upcoming_7d.push(json!({
                "item_type": if kind == "quote" { "quote_expiring" } else { "invoice_due" },
                "id": id,
                "reference": reference,
                "title": title,
                "due_date": due_date,
                "currency": currency,
                "amount_minor": amount_minor,
                "status": status
            }));
        }
    }

    if has_projects {
        let ms_upcoming_sql = format!(
            "SELECT m.id, p.id, p.name, m.title, m.status, m.amount_minor, \
             substr({ms_due_expr}, 1, 10) AS due_d \
             FROM project_milestones m JOIN projects p ON p.id = m.project_id \
             WHERE p.org_id = ?1 AND LOWER(m.status) NOT IN ('invoiced', 'paid', 'completed', 'cancelled') \
             AND {ms_due_expr} IS NOT NULL \
             AND substr({ms_due_expr}, 1, 10) >= date('now') \
             AND substr({ms_due_expr}, 1, 10) <= date('now', '+7 days') \
             ORDER BY due_d ASC LIMIT 4"
        );
        let mut ms_upcoming_rows = conn
            .query(&ms_upcoming_sql, [LibsqlValue::Integer(org_id)])
            .await?;
        while let Some(r) = ms_upcoming_rows.next().await? {
            upcoming_7d.push(json!({
                "item_type": "milestone_due",
                "id": r.get_value(1)?.as_integer().copied().unwrap_or(0),
                "reference": r.get_value(2)?.as_text().map(|s| s.to_string()).unwrap_or_default(),
                "title": r.get_value(3)?.as_text().map(|s| s.to_string()).unwrap_or_default(),
                "due_date": r.get_value(6)?.as_text().map(|s| s.to_string()).unwrap_or_default(),
                "currency": fallback_currency,
                "amount_minor": r.get_value(5)?.as_integer().copied().unwrap_or(0),
                "status": r.get_value(4)?.as_text().map(|s| s.to_string()).unwrap_or_default(),
                "milestone_id": r.get_value(0)?.as_integer().copied().unwrap_or(0)
            }));
        }
    }
    upcoming_7d.sort_by(|a, b| {
        let da = a.get("due_date").and_then(|v| v.as_str()).unwrap_or("");
        let db = b.get("due_date").and_then(|v| v.as_str()).unwrap_or("");
        da.cmp(db)
    });

    // Dead query removed: `ActiveProjectsSummaryPanel` is not rendered by any screen.
    let active_projects_summary: Vec<JsonValue> = Vec::new();

    // Human-readable activity feed from events (excluding disabled document kinds).
    let mut feed_rows = conn
        .query(
            "SELECT e.id, e.event_type, e.entity_type, e.entity_id, COALESCE(NULLIF(u.display_name, ''), u.username, 'System') AS actor, e.created_at, \
                    CASE WHEN e.entity_type IN ('document', 'documents') THEN d.kind ELSE NULL END AS document_kind \
             FROM events e \
             LEFT JOIN users u ON u.id = e.created_by_user_id \
             LEFT JOIN documents d ON e.entity_type IN ('document', 'documents') AND d.id = e.entity_id AND d.org_id = e.org_id \
             WHERE e.org_id = ?1 ORDER BY e.created_at DESC, e.id DESC LIMIT 25",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let mut recent_activity_feed = Vec::new();
    while let Some(r) = feed_rows.next().await? {
        if recent_activity_feed.len() >= 10 {
            break;
        }
        let id = r.get_value(0)?.as_integer().copied().unwrap_or(0);
        let event_type = r
            .get_value(1)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let entity_type = r
            .get_value(2)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let entity_id = r.get_value(3)?.as_integer().copied().unwrap_or(0);
        let actor_name = r
            .get_value(4)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_else(|| "System".to_string());
        let created_at = r
            .get_value(5)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let document_kind = r.get_value(6)?.as_text().map(|s| s.to_string());
        if document_kind.as_deref() == Some("invoice") && !has_invoices {
            continue;
        }
        if document_kind.as_deref() == Some("quote") && !has_quotes {
            continue;
        }
        if event_type.starts_with("payment.") && !has_payments {
            continue;
        }
        if event_type.starts_with("timesheet.") && !has_timesheets {
            continue;
        }
        if (event_type.starts_with("project.")
            || event_type.starts_with("milestone.")
            || event_type.starts_with("expense."))
            && !has_projects
        {
            continue;
        }
        let summary = describe_event(&event_type, &entity_type, entity_id);
        recent_activity_feed.push(json!({
            "id": id,
            "event_type": event_type,
            "entity_type": entity_type,
            "entity_id": entity_id,
            "actor_name": actor_name,
            "created_at": created_at,
            "summary": summary,
            "document_kind": document_kind
        }));
    }

    let needs_attention = json!({
        "overdue_invoices": { "count": overdue_count, "capped": overdue_capped, "by_currency": overdue_cur },
        "pending_approval_invoices": { "count": pending_inv_count, "capped": pending_inv_capped, "by_currency": pending_inv_cur },
        "expiring_quotes_7d": { "count": expiring_quotes_count, "capped": expiring_quotes_capped, "by_currency": expiring_quotes_cur },
        "upcoming_milestones_7d": { "count": upcoming_milestones_count, "capped": upcoming_milestones_capped },
        "pending_timesheets": { "count": pending_timesheets_count, "capped": pending_timesheets_capped }
    });
    let cash_summary = json!({
        "collected_month_by_currency": collected_month_cur,
        "overdue_by_currency": overdue_cur,
        "due_soon_7d_by_currency": due_soon_cur,
        "due_soon_count": due_soon_count,
        "expected_receipts_by_currency": expected_receipts_cur
    });

    Ok((
        needs_attention,
        upcoming_7d,
        cash_summary,
        active_projects_summary,
        recent_activity_feed,
    ))
}

pub async fn list_events(
    conn: &Connection,
    org_id: i64,
    event_type: Option<&str>,
    created_by_user_id: Option<i64>,
    since: Option<&str>,
    until: Option<&str>,
    limit: usize,
) -> Result<Vec<JsonValue>, AppError> {
    let mut conditions = vec!["e.org_id = ?".to_string()];
    let mut params = vec![LibsqlValue::Integer(org_id)];

    if let Some(et) = event_type {
        conditions.push("e.event_type = ?".to_string());
        params.push(LibsqlValue::Text(et.to_string()));
    }
    if let Some(uid) = created_by_user_id {
        conditions.push("e.created_by_user_id = ?".to_string());
        params.push(LibsqlValue::Integer(uid));
    }
    if let Some(s) = since {
        conditions.push("e.created_at >= ?".to_string());
        params.push(LibsqlValue::Text(s.to_string()));
    }
    if let Some(u) = until {
        conditions.push("e.created_at <= ?".to_string());
        params.push(LibsqlValue::Text(u.to_string()));
    }

    let lim = limit.clamp(1, 500);
    params.push(LibsqlValue::Integer(lim as i64));

    let sql = format!(
        "SELECT e.*, u.display_name AS actor_name FROM events e \
         LEFT JOIN users u ON u.id = e.created_by_user_id \
         WHERE {} ORDER BY e.created_at DESC, e.id DESC LIMIT ?",
        conditions.join(" AND ")
    );

    let mut rows = conn.query(&sql, params).await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

#[cfg(test)]
mod profitability_plan_tests {
    use super::*;

    #[tokio::test]
    async fn uses_tenant_project_and_expense_indexes() {
        let db = libsql::Builder::new_local(":memory:")
            .build()
            .await
            .unwrap();
        let conn = db.connect().unwrap();
        crate::migrations::migrate(&conn).await.unwrap();
        let mut rows = conn
            .query(
                &format!("EXPLAIN QUERY PLAN {PROFITABILITY_SQL}"),
                [
                    LibsqlValue::Integer(1),
                    LibsqlValue::Integer(1),
                    LibsqlValue::Integer(1),
                ],
            )
            .await
            .unwrap();
        let mut plan = Vec::new();
        while let Some(row) = rows.next().await.unwrap() {
            plan.push(row.get::<String>(3).unwrap());
        }
        assert!(
            plan.iter()
                .any(|line| line.contains("idx_projects_org_name")),
            "{plan:?}"
        );
        assert!(
            plan.iter()
                .any(|line| line.contains("idx_project_expenses_project")),
            "{plan:?}"
        );
        assert!(!plan.iter().any(|line| line.contains("SCAN e")), "{plan:?}");
    }
}
