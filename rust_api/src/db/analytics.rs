use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Value as JsonValue, json};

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

fn from_minor(minor: i64) -> f64 {
    (minor as f64) / 100.0
}

const DASHBOARD_DOCUMENT_COLUMNS: &str = "id, org_id, client_id, project_id, kind, reference, recipient, \
    status, issue_date, due_date, tax_percent, project, pdf_layout, retention_percent, \
    retention_amount, retention_amount_minor, retention_release_date, retention_status, \
    discount_value, discount_is_percent, shipping_charges, adjustment, round_off, currency, \
    total, total_minor, balance_due, balance_due_minor, subtotal_minor, discount_amount_minor, \
    tax_amount_minor, meta_json, created_at, updated_at";

pub async fn dashboard(conn: &Connection, org_id: i64) -> Result<JsonValue, AppError> {
    let currency_fut = org_currency(conn, org_id);

    let stats_fut = async {
        let mut stats_rows = conn
            .query(
                "SELECT \
                 (SELECT COUNT(*) FROM employees WHERE org_id = ?) AS employees, \
                 (SELECT COUNT(*) FROM documents WHERE org_id = ? AND kind = 'quote') AS quotes, \
                 (SELECT COUNT(*) FROM documents WHERE org_id = ? AND kind = 'invoice') AS invoices",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await?;

        let stats = if let Some(r) = stats_rows.next().await? {
            json!({
                "employees": r.get_value(0)?.as_integer().copied().unwrap_or(0),
                "quotes": r.get_value(1)?.as_integer().copied().unwrap_or(0),
                "invoices": r.get_value(2)?.as_integer().copied().unwrap_or(0),
            })
        } else {
            json!({ "employees": 0, "quotes": 0, "invoices": 0 })
        };
        Ok::<JsonValue, AppError>(stats)
    };

    let retentions_fut = async {
        let sql = format!(
            "SELECT {} FROM documents WHERE org_id = ? AND kind = 'invoice' AND retention_percent > 0 \
             AND retention_status = 'held' AND status != 'void' ORDER BY retention_release_date",
            DASHBOARD_DOCUMENT_COLUMNS
        );
        let mut ret_rows = conn.query(&sql, [LibsqlValue::Integer(org_id)]).await?;

        let mut upcoming_retentions = Vec::new();
        while let Some(r) = ret_rows.next().await? {
            upcoming_retentions.push(row_to_json(&r)?);
        }
        Ok::<Vec<JsonValue>, AppError>(upcoming_retentions)
    };

    let expenses_fut = async {
        let mut exp_rows = conn
            .query(
                "SELECT COALESCE(SUM(e.amount_minor), 0) AS total \
                 FROM project_expenses e JOIN projects p ON p.id = e.project_id WHERE p.org_id = ?",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;

        let total_expenses_minor = if let Some(r) = exp_rows.next().await? {
            r.get_value(0)?.as_integer().copied().unwrap_or(0)
        } else {
            0
        };
        Ok::<i64, AppError>(total_expenses_minor)
    };

    let profitability_fut = async {
        let mut prof_rows = conn
            .query(
                "SELECT p.id, p.name, p.contract_value_minor, p.status, \
                 COALESCE(inv.revenue, 0) AS revenue_minor, \
                 COALESCE(exp.cost, 0) AS cost_minor FROM projects p \
                 LEFT JOIN (SELECT project_id, SUM(total_minor) AS revenue FROM documents \
                            WHERE org_id = ? AND kind = 'invoice' \
                            AND currency = COALESCE((SELECT currency FROM orgs WHERE id = ?), 'USD') \
                            AND status NOT IN ('draft', 'void') \
                            GROUP BY project_id) inv ON inv.project_id = p.id \
                 LEFT JOIN (SELECT project_id, SUM(amount_minor) AS cost FROM project_expenses \
                            GROUP BY project_id) exp ON exp.project_id = p.id \
                 WHERE p.org_id = ? ORDER BY p.name",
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

    let aggregates_fut = async {
        let mut agg_rows = conn
            .query(
                "SELECT \
                 COALESCE(SUM(CASE WHEN status NOT IN ('draft', 'void') THEN total_minor ELSE 0 END), 0) AS total_invoiced, \
                 COALESCE(SUM(CASE WHEN status NOT IN ('draft', 'void') THEN balance_due_minor ELSE 0 END), 0) AS total_outstanding, \
                 COALESCE(SUM(CASE WHEN status = 'paid_retention' AND retention_status = 'held' THEN retention_amount_minor ELSE 0 END), 0) AS total_retention_locked, \
                 COALESCE(SUM(CASE WHEN status != 'void' AND strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now') THEN total_minor ELSE 0 END), 0) AS month_billing \
                 FROM documents WHERE org_id = ? AND kind = 'invoice'",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;

        let totals = if let Some(r) = agg_rows.next().await? {
            (
                r.get_value(0)?.as_integer().copied().unwrap_or(0),
                r.get_value(1)?.as_integer().copied().unwrap_or(0),
                r.get_value(2)?.as_integer().copied().unwrap_or(0),
                r.get_value(3)?.as_integer().copied().unwrap_or(0),
            )
        } else {
            (0, 0, 0, 0)
        };
        Ok::<(i64, i64, i64, i64), AppError>(totals)
    };

    let by_currency_fut = async {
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
        let sql = format!(
            "SELECT {} FROM documents WHERE org_id = ? ORDER BY created_at DESC, id DESC LIMIT 5",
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

    let (
        currency,
        stats,
        upcoming_retentions,
        total_expenses_minor,
        profitability_rows,
        (tot_inv_m, tot_out_m, tot_ret_m, month_bill_m),
        by_currency,
        recent_documents,
        invoice_summaries,
    ) = tokio::try_join!(
        currency_fut,
        stats_fut,
        retentions_fut,
        expenses_fut,
        profitability_fut,
        aggregates_fut,
        by_currency_fut,
        recent_fut,
        invoice_summaries_fut,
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
                "contract_value": from_minor(cv_m),
                "revenue": from_minor(rev_m),
                "cost": from_minor(cost_m),
                "profit": from_minor(prof_m)
            })
        })
        .collect();

    Ok(json!({
        "stats": stats,
        "upcoming_retentions": upcoming_retentions,
        "total_expenses": from_minor(total_expenses_minor),
        "total_expenses_minor": total_expenses_minor,
        "projects_profitability": profitability,
        "total_invoiced": from_minor(tot_inv_m),
        "total_outstanding": from_minor(tot_out_m),
        "total_retention_locked": from_minor(tot_ret_m),
        "month_billing": from_minor(month_bill_m),
        "by_currency": by_currency,
        "recent_documents": recent_documents,
        "invoice_summaries": invoice_summaries
    }))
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
