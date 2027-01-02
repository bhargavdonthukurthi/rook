use chrono::{DateTime, Datelike, Duration, NaiveDate, Utc};
use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Value as JsonValue, json};
use std::path::{Path, PathBuf};
use tracing::{info, warn};

use crate::error::AppError;

pub const LEASE_NAME: &str = "automation-worker";
pub const CONSUMER: &str = "notification_drafts";
pub const DETECTOR_EVENTS: [&str; 5] = [
    "invoice.overdue",
    "retention.due",
    "budget.threshold_crossed",
    "quote.follow_up_due",
    "quote.expiring_soon",
];
pub const OVERDUE_STATUSES: [&str; 3] = ["approved", "overdue", "partially_paid"];
pub const ISSUED_STATUSES: [&str; 5] = [
    "approved",
    "overdue",
    "partially_paid",
    "paid",
    "paid_retention",
];
pub const DEFAULT_OVERDUE_THRESHOLDS: [i64; 4] = [1, 7, 14, 30];
pub const DEFAULT_BUDGET_THRESHOLDS: [i64; 3] = [80, 90, 100];

const ORG_PURGE_TABLES: &[&str] = &[
    "org_modules",
    "clients",
    "customer_account_summary",
    "customer_account_dirty",
    "projects",
    "proforma_email_attempts",
    "proforma_pdf_uploads",
    "proforma_drafts",
    "retention_release_claims",
    "org_branding_objects",
    "documents",
    "invoice_payments",
    "customer_credit_applications",
    "customer_credit_refunds",
    "customer_credit_receipts",
    "payment_reversals",
    "letter_drafts",
    "letters",
    "tax_rates",
    "items",
    "stock_movements",
    "account_entries",
    "account_reference_reservations",
    "goods_ledger_entries",
    "notification_drafts",
    "attachments",
    "api_keys",
    "idempotency_keys",
    "events",
    "price_lists",
    "price_list_items",
    "day_closes",
    "document_template_versions",
    "client_template_defaults",
    "custom_field_definitions",
    "document_templates",
    "employees",
    "expenses",
    "employee_compensation",
    "compensation_components",
    "timesheets",
    "contracts",
    "contract_items",
    "contract_trade_rates",
    "contract_change_orders",
    "project_assignments",
    "project_budgets",
    "project_budget_lines",
    "legal_acceptances",
    "consent_records",
    "retention_policies",
    "legal_holds",
    "data_subject_requests",
    "audit_checkpoints",
    "storage_deletion_intents",
    "project_documents",
    "invoice_line_sources",
    "employee_advances",
    "employee_loans",
    "employee_reimbursements",
    "employee_ledger",
    "payroll_adjustment_items",
    "compensation_component_settlements",
    "payroll_runs",
    "payslips",
    "employee_assignments",
    "employee_documents",
    "departments",
    "pay_groups",
    "pay_rate_rules",
    "org_schedule_versions",
    "org_schedules",
    "org_workforce_policies",
    "employee_leaves",
    "payment_applications",
    "org_members",
    "document_follow_ups",
    "document_import_jobs",
    "quote_response_idempotency",
    "document_share_links",
    "email_deliveries",
    "email_templates",
    "email_template_instances",
    "email_template_versions",
    "email_template_defaults",
    "employee_invites",
    "online_payment_sessions",
    "payment_allocations",
    "pos_shifts",
    "purchase_entries",
    "quote_responses",
    "quote_status_transitions",
    "quote_internal_approvals",
    "portal_otp_challenges",
    "recurring_schedules",
    "suppliers",
];

pub fn default_heartbeat_path() -> PathBuf {
    let p = std::env::var("WORKER_HEARTBEAT_FILE")
        .unwrap_or_else(|_| "/tmp/rook-worker-heartbeat".to_string());
    PathBuf::from(p)
}

pub fn holder_id() -> String {
    let host = std::env::var("HOSTNAME").unwrap_or_else(|_| "localhost".to_string());
    format!("{}:{}", host, std::process::id())
}

pub fn touch_heartbeat(path: Option<&Path>) -> Result<(), std::io::Error> {
    let p = match path {
        Some(custom) => custom.to_path_buf(),
        None => default_heartbeat_path(),
    };
    if let Some(parent) = p.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(&p, Utc::now().to_rfc3339())
}

pub fn format_minor(minor: i64, currency: Option<&str>) -> String {
    let cur = currency.filter(|value| !value.trim().is_empty()).unwrap_or("USD");
    let exponent = crate::db::documents::currency_exponent(Some(cur)).max(0) as u32;
    let scale = 10_i128.pow(exponent);
    let absolute = i128::from(minor).abs();
    if exponent == 0 {
        return format!("{cur} {minor}");
    }
    format!(
        "{} {}{}.{:0width$}",
        cur,
        if minor < 0 { "-" } else { "" },
        absolute / scale,
        absolute % scale,
        width = exponent as usize
    )
}

// ---------------------------------------------------------------------- Lease
pub async fn acquire_lease(
    conn: &Connection,
    holder: &str,
    now: DateTime<Utc>,
    ttl_seconds: i64,
) -> Result<bool, AppError> {
    let stamp = now.format("%Y-%m-%d %H:%M:%S").to_string();
    let expires = (now + Duration::seconds(ttl_seconds))
        .format("%Y-%m-%d %H:%M:%S")
        .to_string();

    conn.execute(
        "INSERT OR IGNORE INTO worker_leases (name, holder, expires_at, heartbeat_at) VALUES (?, ?, ?, ?)",
        [
            LibsqlValue::Text(LEASE_NAME.to_string()),
            LibsqlValue::Text(holder.to_string()),
            LibsqlValue::Text(expires.clone()),
            LibsqlValue::Text(stamp.clone()),
        ],
    )
    .await?;

    conn.execute(
        "UPDATE worker_leases SET holder = ?, expires_at = ?, heartbeat_at = ? \
         WHERE name = ? AND (holder = ? OR expires_at < ?)",
        [
            LibsqlValue::Text(holder.to_string()),
            LibsqlValue::Text(expires),
            LibsqlValue::Text(stamp.clone()),
            LibsqlValue::Text(LEASE_NAME.to_string()),
            LibsqlValue::Text(holder.to_string()),
            LibsqlValue::Text(stamp),
        ],
    )
    .await?;

    let mut rows = conn
        .query(
            "SELECT holder FROM worker_leases WHERE name = ?",
            [LibsqlValue::Text(LEASE_NAME.to_string())],
        )
        .await?;

    if let Some(r) = rows.next().await? {
        let current_holder = r
            .get_value(0)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        return Ok(current_holder == holder);
    }
    Ok(false)
}

pub async fn release_lease(conn: &Connection, holder: &str) -> Result<(), AppError> {
    conn.execute(
        "DELETE FROM worker_leases WHERE name = ? AND holder = ?",
        [
            LibsqlValue::Text(LEASE_NAME.to_string()),
            LibsqlValue::Text(holder.to_string()),
        ],
    )
    .await?;
    Ok(())
}

pub async fn renew_lease(
    conn: &Connection,
    holder: &str,
    now: DateTime<Utc>,
    ttl_seconds: i64,
) -> Result<bool, AppError> {
    let stamp = now.format("%Y-%m-%d %H:%M:%S").to_string();
    let expires = (now + Duration::seconds(ttl_seconds))
        .format("%Y-%m-%d %H:%M:%S")
        .to_string();
    let affected = conn
        .execute(
            "UPDATE worker_leases SET expires_at = ?, heartbeat_at = ? WHERE name = ? AND holder = ? AND expires_at >= ?",
            [
                LibsqlValue::Text(expires),
                LibsqlValue::Text(stamp.clone()),
                LibsqlValue::Text(LEASE_NAME.to_string()),
                LibsqlValue::Text(holder.to_string()),
                LibsqlValue::Text(stamp),
            ],
        )
        .await?;
    Ok(affected == 1)
}

// ---------------------------------------------------------------------- Detectors
pub async fn emit_system_event(
    conn: &Connection,
    org_id: i64,
    event_type: &str,
    entity_type: &str,
    entity_id: i64,
    payload: &JsonValue,
    key: &str,
) -> Result<bool, AppError> {
    let mut check = conn
        .query(
            "SELECT 1 FROM events WHERE org_id = ? AND event_type = ? AND idempotency_key = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(event_type.to_string()),
                LibsqlValue::Text(key.to_string()),
            ],
        )
        .await?;

    if check.next().await?.is_some() {
        return Ok(false);
    }

    let payload_str = serde_json::to_string(payload).unwrap_or_else(|_| "{}".to_string());
    let corr_id = uuid::Uuid::new_v4().to_string();

    let affected = conn
        .execute(
            "INSERT OR IGNORE INTO events (org_id, event_type, entity_type, entity_id, payload_json, actor_type, correlation_id, idempotency_key) \
             VALUES (?, ?, ?, ?, ?, 'system', ?, ?)",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(event_type.to_string()),
                LibsqlValue::Text(entity_type.to_string()),
                LibsqlValue::Integer(entity_id),
                LibsqlValue::Text(payload_str),
                LibsqlValue::Text(corr_id),
                LibsqlValue::Text(key.to_string()),
            ],
        )
        .await?;
    Ok(affected > 0)
}

pub async fn detect_overdue_invoices(
    conn: &Connection,
    today: NaiveDate,
    thresholds: &[i64],
) -> Result<usize, AppError> {
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let key = serde_json::to_string(thresholds)
        .map_err(|error| AppError::Internal(format!("Invalid reminder thresholds: {error}")))?;
    let day = i64::from(today.num_days_from_ce());
    let mut state = tx
        .query(
            "SELECT thresholds, last_day FROM worker_invoice_state WHERE id = 1",
            (),
        )
        .await?;
    let previous = match state.next().await? {
        Some(row) => Some((row.get::<String>(0)?, row.get::<i64>(1)?)),
        None => None,
    };
    while state.next().await?.is_some() {}
    drop(state);
    if previous
        .as_ref()
        .is_none_or(|(old, last_day)| old != &key || day < *last_day)
    {
        tx.execute(
            "UPDATE worker_invoice_pending SET next_check_day = -9223372036854775808",
            (),
        )
        .await?;
    }
    if previous
        .as_ref()
        .is_none_or(|(old, last_day)| old != &key || day != *last_day)
    {
        tx.execute(
            "INSERT INTO worker_invoice_state (id, thresholds, last_day) VALUES (1, ?, ?) \
             ON CONFLICT(id) DO UPDATE SET thresholds = excluded.thresholds, last_day = excluded.last_day",
            [LibsqlValue::Text(key), LibsqlValue::Integer(day)],
        )
        .await?;
    }
    let mut rows = tx
        .query(
            "SELECT d.id, d.org_id, d.reference, d.due_date, d.balance_due_minor, d.currency, o.meta_json, d.status, \
             CASE WHEN o.status = 'active' AND m.enabled = 1 THEN 1 ELSE 0 END \
             FROM (SELECT document_id FROM worker_invoice_pending WHERE next_check_day <= ? ORDER BY next_check_day, id LIMIT 200) q \
             JOIN documents d ON d.id = q.document_id LEFT JOIN orgs o ON o.id = d.org_id \
             LEFT JOIN org_modules m ON m.org_id = d.org_id AND m.module_id = 'invoices'",
            [LibsqlValue::Integer(day)],
        )
        .await?;
    let mut pending = Vec::new();
    while let Some(row) = rows.next().await? {
        pending.push((
            row.get::<i64>(0)?,
            row.get::<i64>(1)?,
            row.get::<Option<String>>(2)?.unwrap_or_default(),
            row.get::<Option<String>>(3)?.unwrap_or_default(),
            row.get::<Option<i64>>(4)?.unwrap_or(0),
            row.get::<Option<String>>(5)?.unwrap_or_default(),
            row.get::<Option<String>>(6)?.unwrap_or_default(),
            row.get::<String>(7)?,
            row.get::<i64>(8)? != 0,
        ));
    }
    drop(rows);
    let mut count = 0;
    for (id, org_id, reference, due_date_str, balance_minor, currency, meta, status, active) in
        pending
    {
        let org_meta: JsonValue = serde_json::from_str(&meta).unwrap_or_else(|_| json!({}));
        let custom_thresholds: Option<Vec<i64>> = org_meta
            .get("reminder_days")
            .and_then(|v| v.as_array())
            .map(|arr| {
                let mut days: Vec<i64> = arr.iter().filter_map(|x| x.as_i64()).collect();
                days.sort_unstable();
                days.dedup();
                days
            })
            .filter(|v: &Vec<i64>| !v.is_empty());
        let active_thresholds: &[i64] = custom_thresholds.as_deref().unwrap_or(thresholds);

        let date_part = due_date_str.get(..10).unwrap_or(&due_date_str);
        let mut next_day = None;
        if active
            && OVERDUE_STATUSES.contains(&status.as_str())
            && balance_minor > 0
            && org_meta.get("auto_reminders").and_then(JsonValue::as_bool) != Some(false)
            && let Ok(due) = NaiveDate::parse_from_str(date_part, "%Y-%m-%d")
        {
            let days = (today - due).num_days();
            let mut matched_threshold = None;
            for &t in active_thresholds {
                if days >= t {
                    matched_threshold = Some(t);
                } else if let Some(next) = chrono::TimeDelta::try_days(t)
                    .and_then(|duration| due.checked_add_signed(duration))
                {
                    let candidate = i64::from(next.num_days_from_ce());
                    next_day = Some(next_day.map_or(candidate, |old: i64| old.min(candidate)));
                }
            }

            if let Some(threshold) = matched_threshold {
                let payload = json!({
                    "reference": reference,
                    "due_date": date_part,
                    "days_overdue": days,
                    "threshold_days": threshold,
                    "balance_minor": balance_minor,
                    "currency": currency
                });
                let key = format!("invoice.overdue:{}:{}", id, threshold);
                if emit_system_event(
                    &tx,
                    org_id,
                    "invoice.overdue",
                    "documents",
                    id,
                    &payload,
                    &key,
                )
                .await?
                {
                    count += 1;
                }
            }
        }
        tx.execute(
            "UPDATE worker_invoice_pending SET next_check_day = ? WHERE document_id = ?",
            [
                next_day
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Integer(id),
            ],
        )
        .await?;
    }
    tx.commit().await?;
    Ok(count)
}

pub async fn detect_retention_due(conn: &Connection, today: NaiveDate) -> Result<usize, AppError> {
    let in_clause = ISSUED_STATUSES
        .iter()
        .map(|s| format!("'{}'", s))
        .collect::<Vec<_>>()
        .join(",");

    let sql = format!(
        "SELECT d.id, d.org_id, d.reference, d.retention_release_date, d.retention_amount_minor, d.currency \
         FROM documents d \
         JOIN orgs o ON o.id = d.org_id AND o.status = 'active' \
         JOIN org_modules m ON m.org_id = d.org_id AND m.module_id = 'invoices' AND m.enabled = 1 \
         WHERE d.kind = 'invoice' AND d.status IN ({}) AND d.retention_status = 'held' \
           AND d.retention_amount_minor > 0 AND COALESCE(d.retention_release_date, '') != ''",
        in_clause
    );

    let mut rows = conn.query(&sql, ()).await?;
    let mut count = 0;

    while let Some(r) = rows.next().await? {
        let id = r.get_value(0)?.as_integer().copied().unwrap_or(0);
        let org_id = r.get_value(1)?.as_integer().copied().unwrap_or(0);
        let reference = r
            .get_value(2)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let release_str = r
            .get_value(3)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let ret_minor = r.get_value(4)?.as_integer().copied().unwrap_or(0);
        let currency = r
            .get_value(5)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();

        let date_part = if release_str.len() >= 10 {
            &release_str[..10]
        } else {
            &release_str
        };

        if let Ok(rel) = NaiveDate::parse_from_str(date_part, "%Y-%m-%d") {
            if rel <= today {
                let payload = json!({
                    "reference": reference,
                    "release_date": date_part,
                    "retention_minor": ret_minor,
                    "currency": currency
                });
                let key = format!("retention.due:{}", id);
                if emit_system_event(
                    conn,
                    org_id,
                    "retention.due",
                    "documents",
                    id,
                    &payload,
                    &key,
                )
                .await?
                {
                    count += 1;
                }
            }
        }
    }
    Ok(count)
}

pub async fn detect_budget_thresholds(
    conn: &Connection,
    thresholds: &[i64],
) -> Result<usize, AppError> {
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let threshold_key = serde_json::to_string(thresholds)
        .map_err(|e| AppError::Internal(format!("Invalid budget thresholds: {e}")))?;
    let mut state = tx
        .query(
            "SELECT thresholds FROM worker_budget_state WHERE id = 1",
            (),
        )
        .await?;
    let previous = match state.next().await? {
        Some(row) => Some(row.get::<String>(0)?),
        None => None,
    };
    while state.next().await?.is_some() {}
    drop(state);
    if previous.as_deref() != Some(threshold_key.as_str()) {
        tx.execute(
            "INSERT OR IGNORE INTO worker_budget_pending (project_id) SELECT id FROM projects",
            (),
        )
        .await?;
        tx.execute(
            "INSERT INTO worker_budget_state (id, thresholds) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET thresholds = excluded.thresholds",
            [LibsqlValue::Text(threshold_key)],
        )
        .await?;
    }

    let mut rows = tx
        .query(
            "SELECT q.project_id, p.org_id, p.name, COALESCE(p.contract_value_minor, 0), \
             COALESCE(SUM(e.amount_minor), 0), \
             CASE WHEN p.status = 'Active' AND p.contract_value_minor > 0 AND o.status = 'active' AND m.enabled = 1 THEN 1 ELSE 0 END \
             FROM (SELECT id, project_id FROM worker_budget_pending ORDER BY id LIMIT 200) q \
             JOIN projects p ON p.id = q.project_id \
             LEFT JOIN orgs o ON o.id = p.org_id \
             LEFT JOIN org_modules m ON m.org_id = p.org_id AND m.module_id = 'projects' \
             LEFT JOIN project_expenses e ON e.project_id = p.id \
             GROUP BY q.id, p.id, p.org_id, p.name, p.contract_value_minor, p.status, o.status, m.enabled ORDER BY q.id",
            (),
        )
        .await?;
    let mut pending = Vec::new();
    while let Some(row) = rows.next().await? {
        pending.push((
            row.get::<i64>(0)?,
            row.get::<i64>(1)?,
            row.get::<String>(2)?,
            row.get::<i64>(3)?,
            row.get::<i64>(4)?,
            row.get::<i64>(5)? != 0,
        ));
    }
    drop(rows);
    let mut count = 0;
    for (id, org_id, name, contract_minor, spent_minor, eligible) in pending {
        if eligible {
            let mut matched_threshold = None;
            for &t in thresholds {
                if i128::from(spent_minor) * 100 >= i128::from(t) * i128::from(contract_minor) {
                    matched_threshold = Some(t);
                }
            }

            if let Some(threshold) = matched_threshold {
                let used_pct =
                    ((spent_minor as f64 * 100.0) / (contract_minor as f64) * 10.0).round() / 10.0;
                let payload = json!({
                    "project": name,
                    "threshold_percent": threshold,
                    "used_percent": used_pct,
                    "spent_minor": spent_minor,
                    "contract_value_minor": contract_minor
                });
                let key = format!("budget.threshold_crossed:{}:{}", id, threshold);
                if emit_system_event(
                    &tx,
                    org_id,
                    "budget.threshold_crossed",
                    "projects",
                    id,
                    &payload,
                    &key,
                )
                .await?
                {
                    count += 1;
                }
            }
        }
        tx.execute(
            "DELETE FROM worker_budget_pending WHERE project_id = ?",
            [LibsqlValue::Integer(id)],
        )
        .await?;
    }
    tx.commit().await?;
    Ok(count)
}

// ---------------------------------------------------------------------- Drafts & Consumer
pub async fn create_draft(
    conn: &Connection,
    org_id: i64,
    kind: &str,
    title: &str,
    body: &str,
    recipient: &str,
    channel: &str,
    entity_type: Option<&str>,
    entity_id: Option<i64>,
    source_event_id: Option<i64>,
    dedupe_key: &str,
    meta: Option<&JsonValue>,
) -> Result<bool, AppError> {
    if kind == "invoice_reminder"
        && channel == "email"
        && (recipient.trim().is_empty() || !recipient.contains('@'))
    {
        return Ok(false);
    }

    if kind == "invoice_reminder"
        && let Some(eid) = entity_id
    {
        let mut pending = conn
            .query(
                "SELECT 1 FROM notification_drafts \
                 WHERE org_id = ? AND kind = 'invoice_reminder' AND entity_id = ? AND status = 'pending' \
                 LIMIT 1",
                [LibsqlValue::Integer(org_id), LibsqlValue::Integer(eid)],
            )
            .await?;
        let exists = pending.next().await?.is_some();
        while pending.next().await?.is_some() {}
        if exists {
            return Ok(false);
        }
    }

    let meta_str = meta
        .map(|m| serde_json::to_string(m).unwrap_or_else(|_| "{}".to_string()))
        .unwrap_or_else(|| "{}".to_string());

    let affected = conn
        .execute(
            "INSERT OR IGNORE INTO notification_drafts (org_id, kind, entity_type, entity_id, title, body, \
             recipient, channel, source_event_id, dedupe_key, meta_json) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(kind.to_string()),
                entity_type
                    .map(|s| LibsqlValue::Text(s.to_string()))
                    .unwrap_or(LibsqlValue::Null),
                entity_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(title.to_string()),
                LibsqlValue::Text(body.to_string()),
                LibsqlValue::Text(recipient.to_string()),
                LibsqlValue::Text(channel.to_string()),
                source_event_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(dedupe_key.to_string()),
                LibsqlValue::Text(meta_str),
            ],
        )
        .await?;

    // Only an ignored duplicate is benign. Other failures must stop the
    // consumer before it advances past the event so it can be retried.
    Ok(affected > 0)
}

pub async fn draft_for_event(
    conn: &Connection,
    event: &JsonValue,
) -> Result<Option<JsonValue>, AppError> {
    let event_type = event
        .get("event_type")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let org_id = event.get("org_id").and_then(|v| v.as_i64()).unwrap_or(0);
    let entity_id = event.get("entity_id").and_then(|v| v.as_i64()).unwrap_or(0);
    let entity_type = event
        .get("entity_type")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let event_id = event.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
    let payload_val = event.get("payload_json");
    let facts = match payload_val {
        Some(JsonValue::Object(_)) => payload_val.cloned().unwrap(),
        Some(JsonValue::String(s)) => serde_json::from_str::<JsonValue>(s).unwrap_or(json!({})),
        _ => json!({}),
    };

    let dedupe_key = format!("event:{}", event_id);

    if event_type == "invoice.overdue" {
        let mut doc_rows = conn
            .query(
                "SELECT reference, balance_due_minor, currency, recipient, client_email, status, due_date FROM documents WHERE id = ? AND org_id = ?",
                [LibsqlValue::Integer(entity_id), LibsqlValue::Integer(org_id)],
            )
            .await?;

        if let Some(r) = doc_rows.next().await? {
            let ref_no = r
                .get_value(0)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let bal_m = r.get_value(1)?.as_integer().copied().unwrap_or(0);
            let cur = r
                .get_value(2)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let recipient = r
                .get_value(3)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let email = r
                .get_value(4)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let status = r
                .get_value(5)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();

            let current_due_date = r.get::<Option<String>>(6)?.unwrap_or_default();

            if status == "void" || status == "draft" || bal_m <= 0 {
                return Ok(None);
            }

            let trimmed_email = email.trim();
            if trimmed_email.is_empty() || !trimmed_email.contains('@') {
                return Ok(None);
            }

            let mut existing_pending = conn
                .query(
                    "SELECT 1 FROM notification_drafts \
                     WHERE org_id = ? AND kind = 'invoice_reminder' AND entity_id = ? AND status = 'pending' \
                     LIMIT 1",
                    [LibsqlValue::Integer(org_id), LibsqlValue::Integer(entity_id)],
                )
                .await?;
            let has_pending = existing_pending.next().await?.is_some();
            while existing_pending.next().await?.is_some() {}
            if has_pending {
                return Ok(None);
            }

            let amount_str = format_minor(bal_m, Some(&cur));
            let name = if recipient.trim().is_empty() {
                "there"
            } else {
                recipient.trim()
            };
            let days = facts
                .get("days_overdue")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let due_date = facts.get("due_date").and_then(|v| v.as_str()).unwrap_or("");
            // A changed due date makes the event's overdue age and text stale.
            if current_due_date.get(..10).unwrap_or(&current_due_date) != due_date {
                return Ok(None);
            }

            let title = format!(
                "Payment reminder: invoice {} is {} days overdue",
                ref_no, days
            );
            let body = format!(
                "Hello {},\n\nThis is a friendly reminder that invoice {} for {} was due on {}. \
                 If you have already paid, please ignore this message; otherwise we would appreciate payment at your earliest convenience.\n\nThank you.",
                name, ref_no, amount_str, due_date
            );

            return Ok(Some(json!({
                "org_id": org_id,
                "kind": "invoice_reminder",
                "entity_type": entity_type,
                "entity_id": entity_id,
                "source_event_id": event_id,
                "dedupe_key": dedupe_key,
                "recipient": email,
                "channel": "email",
                "title": title,
                "body": body,
                "meta": { "event_type": event_type, "balance_minor": bal_m,
                          "currency": cur, "reference": ref_no, "due_date": current_due_date }
            })));
        }
    } else if event_type == "quote.follow_up_due" || event_type == "quote.expiring_soon" {
        let mut rows = conn.query(
            "SELECT d.reference, d.status, d.archived_at, d.is_latest_revision, d.issued_at, d.next_follow_up_at, d.quote_expires_at, d.follow_up_revision FROM documents d JOIN orgs o ON o.id = d.org_id AND o.status = 'active' JOIN org_modules m ON m.org_id = d.org_id AND m.module_id = 'quotes' AND m.enabled = 1 WHERE d.org_id = ? AND d.id = ? AND d.kind = 'quote'",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(entity_id)],
        ).await?;
        let Some(row) = rows.next().await? else { return Ok(None) };
        let reference = row.get::<Option<String>>(0)?.unwrap_or_default();
        let status = row.get::<String>(1)?;
        let archived = row.get::<Option<String>>(2)?.is_some();
        let latest = row.get::<i64>(3)? != 0;
        let issued = row.get::<Option<String>>(4)?.is_some_and(|value| !value.trim().is_empty());
        let next_follow_up = row.get::<Option<String>>(5)?.unwrap_or_default();
        let expiry = row.get::<Option<String>>(6)?.unwrap_or_default();
        let follow_up_revision = row.get::<i64>(7)?;
        drop(rows);
        if archived || !latest || !matches!(status.as_str(), "open" | "pending_approval" | "changes_requested") {
            return Ok(None);
        }
        let (kind, date_key, current_date, label) = if event_type == "quote.follow_up_due" {
            ("quote_follow_up", "next_follow_up_at", next_follow_up, "Follow-up due")
        } else {
            if !issued { return Ok(None); }
            ("quote_expiry", "quote_expires_at", expiry, "Quotation expiring")
        };
        let event_date = facts.get(date_key).and_then(JsonValue::as_str).unwrap_or("");
        if current_date.is_empty() || current_date != event_date { return Ok(None); }
        if event_type == "quote.follow_up_due" && facts.get("follow_up_revision").and_then(JsonValue::as_i64).unwrap_or(0) != follow_up_revision {
            return Ok(None);
        }
        let name = if reference.trim().is_empty() { format!("quotation #{entity_id}") } else { format!("quotation {reference}") };
        let title = format!("{label}: {name}");
        let body = if event_type == "quote.follow_up_due" {
            format!("The follow-up for {name} is scheduled for {}. Review the quotation and record the outcome.", current_date.get(..10).unwrap_or(&current_date))
        } else {
            format!("{name} is valid until {}. Review it and follow up with the customer if needed.", current_date.get(..10).unwrap_or(&current_date))
        };
        return Ok(Some(json!({
            "org_id": org_id, "kind": kind, "entity_type": "quote", "entity_id": entity_id,
            "source_event_id": event_id, "dedupe_key": dedupe_key,
            "recipient": "", "channel": "internal", "title": title, "body": body,
            "meta": { "event_type": event_type, "date": current_date }
        })));
    } else if event_type == "retention.due" {
        let mut doc_rows = conn
            .query(
                "SELECT reference, retention_amount_minor, currency, retention_status, status FROM documents WHERE id = ? AND org_id = ?",
                [LibsqlValue::Integer(entity_id), LibsqlValue::Integer(org_id)],
            )
            .await?;

        if let Some(r) = doc_rows.next().await? {
            let ref_no = r
                .get_value(0)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let ret_m = r.get_value(1)?.as_integer().copied().unwrap_or(0);
            let cur = r
                .get_value(2)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let ret_status = r
                .get_value(3)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let status = r
                .get_value(4)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();

            if status == "void" || ret_status != "held" {
                return Ok(None);
            }

            let amount_str = format_minor(ret_m, Some(&cur));
            let release_date = facts
                .get("release_date")
                .and_then(|v| v.as_str())
                .unwrap_or("");

            let title = format!("Retention release due: invoice {}", ref_no);
            let body = format!(
                "Retention of {} on invoice {} was due for release on {}. Review the project and release it to the client when ready.",
                amount_str, ref_no, release_date
            );

            return Ok(Some(json!({
                "org_id": org_id,
                "kind": "retention_alert",
                "entity_type": entity_type,
                "entity_id": entity_id,
                "source_event_id": event_id,
                "dedupe_key": dedupe_key,
                "recipient": "",
                "channel": "internal",
                "title": title,
                "body": body,
                "meta": { "event_type": event_type }
            })));
        }
    } else if event_type == "budget.threshold_crossed" {
        let mut proj_rows = conn
            .query(
                "SELECT name FROM projects WHERE id = ? AND org_id = ?",
                [
                    LibsqlValue::Integer(entity_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await?;

        if let Some(r) = proj_rows.next().await? {
            let name = r
                .get_value(0)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let thresh = facts
                .get("threshold_percent")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let used = facts
                .get("used_percent")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);

            let title = format!(
                "Budget alert: {} has used {}% of its contract value",
                name, thresh
            );
            let body = format!(
                "Logged expenses are {}% of the contract value. Review the project's costs.",
                used
            );

            return Ok(Some(json!({
                "org_id": org_id,
                "kind": "budget_alert",
                "entity_type": entity_type,
                "entity_id": entity_id,
                "source_event_id": event_id,
                "dedupe_key": dedupe_key,
                "recipient": "",
                "channel": "email",
                "title": title,
                "body": body,
                "meta": { "event_type": event_type }
            })));
        }
    }
    Ok(None)
}

pub async fn run_consumer(conn: &Connection, limit: usize) -> Result<usize, AppError> {
    conn.execute(
        "INSERT OR IGNORE INTO event_consumers (consumer, last_event_id) VALUES (?, 0)",
        [LibsqlValue::Text(CONSUMER.to_string())],
    )
    .await?;

    let mut cursor_rows = conn
        .query(
            "SELECT last_event_id FROM event_consumers WHERE consumer = ?",
            [LibsqlValue::Text(CONSUMER.to_string())],
        )
        .await?;

    let cursor = if let Some(r) = cursor_rows.next().await? {
        r.get_value(0)?.as_integer().copied().unwrap_or(0)
    } else {
        0
    };

    let in_clause = DETECTOR_EVENTS
        .iter()
        .map(|s| format!("'{}'", s))
        .collect::<Vec<_>>()
        .join(",");

    let sql = format!(
        "SELECT id, org_id, event_type, entity_type, entity_id, payload_json \
         FROM events WHERE id > ? AND event_type IN ({}) ORDER BY id LIMIT ?",
        in_clause
    );

    let mut event_rows = conn
        .query(
            &sql,
            [
                LibsqlValue::Integer(cursor),
                LibsqlValue::Integer(limit as i64),
            ],
        )
        .await?;

    let mut created_count = 0;
    let mut last_seen_id = cursor;

    while let Some(r) = event_rows.next().await? {
        let eid = r.get_value(0)?.as_integer().copied().unwrap_or(0);
        let oid = r.get_value(1)?.as_integer().copied().unwrap_or(0);
        let etype = r
            .get_value(2)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let entity_type = r.get_value(3)?.as_text().map(|s| s.to_string());
        let entity_id = r.get_value(4)?.as_integer().copied();
        let payload_str = r
            .get_value(5)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();

        last_seen_id = eid;

        let event_json = json!({
            "id": eid,
            "org_id": oid,
            "event_type": etype,
            "entity_type": entity_type,
            "entity_id": entity_id,
            "payload_json": payload_str
        });

        if let Some(draft_spec) = draft_for_event(conn, &event_json).await? {
            let o_id = draft_spec
                .get("org_id")
                .and_then(|v| v.as_i64())
                .unwrap_or(oid);
            let kind = draft_spec
                .get("kind")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let title = draft_spec
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let body = draft_spec
                .get("body")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let recipient = draft_spec
                .get("recipient")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let channel = draft_spec
                .get("channel")
                .and_then(|v| v.as_str())
                .unwrap_or("email");
            let ent_type = draft_spec.get("entity_type").and_then(|v| v.as_str());
            let ent_id = draft_spec.get("entity_id").and_then(|v| v.as_i64());
            let src_eid = draft_spec.get("source_event_id").and_then(|v| v.as_i64());
            let d_key = draft_spec
                .get("dedupe_key")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let meta = draft_spec.get("meta");

            if create_draft(
                conn, o_id, kind, title, body, recipient, channel, ent_type, ent_id, src_eid,
                d_key, meta,
            )
            .await?
            {
                created_count += 1;
            }
        }
    }

    if last_seen_id > cursor {
        conn.execute(
            "UPDATE event_consumers SET last_event_id = ?, updated_at = datetime('now') WHERE consumer = ?",
            [
                LibsqlValue::Integer(last_seen_id),
                LibsqlValue::Text(CONSUMER.to_string()),
            ],
        )
        .await?;
    }

    Ok(created_count)
}

pub async fn expire_stale_drafts(conn: &Connection, now: DateTime<Utc>) -> Result<usize, AppError> {
    let now_str = now.format("%Y-%m-%d %H:%M:%S").to_string();

    let sql = "\
        UPDATE notification_drafts SET status = 'expired', decided_at = ? \
        WHERE status = 'pending' AND send_state IS NULL AND kind = 'invoice_reminder' AND entity_id IN \
          (SELECT id FROM documents WHERE status = 'void' OR balance_due_minor <= 0)";

    let res = conn.execute(sql, [LibsqlValue::Text(now_str)]).await?;
    Ok(res as usize)
}

pub async fn purge_expired_orgs_with_storage(
    conn: &Connection,
    storage: Option<&crate::storage::ObjectStorage>,
    now: DateTime<Utc>,
    grace_days: i64,
) -> Result<usize, AppError> {
    let cutoff = (now - Duration::days(grace_days))
        .format("%Y-%m-%d %H:%M:%S")
        .to_string();

    let mut rows = conn
        .query(
            "SELECT id FROM orgs WHERE deletion_requested_at IS NOT NULL AND datetime(deletion_requested_at) <= ?",
            [LibsqlValue::Text(cutoff.clone())],
        )
        .await?;

    let recent_upload_cutoff = (now - Duration::minutes(5)).format("%Y-%m-%d %H:%M:%S").to_string();
    let mut org_ids = Vec::new();
    while let Some(r) = rows.next().await? {
        if let Ok(v) = r.get_value(0) {
            if let Some(id) = v.as_integer() {
                org_ids.push(*id);
            }
        }
    }

    let mut purged_count = 0usize;
    for org_id in org_ids {
        // Atomically claim purge_started_at only if no active legal hold exists (§2.13 / §2.14).
        let claimed = conn
            .execute(
                "UPDATE orgs SET purge_started_at = COALESCE(purge_started_at, datetime('now')) \
                 WHERE id = ?1 AND deletion_requested_at IS NOT NULL AND datetime(deletion_requested_at) <= ?2 \
                   AND NOT EXISTS (SELECT 1 FROM legal_holds WHERE org_id = ?1 AND status = 'active') \
                   AND NOT EXISTS (SELECT 1 FROM proforma_pdf_uploads WHERE org_id = ?1 AND state = 'pending' AND datetime(created_at) >= ?3) \
                   AND NOT EXISTS (SELECT 1 FROM proforma_email_attempts WHERE org_id = ?1 AND state = 'pending' AND datetime(created_at) >= ?3)",
                [LibsqlValue::Integer(org_id), LibsqlValue::Text(cutoff.clone()), LibsqlValue::Text(recent_upload_cutoff.clone())],
            )
            .await?;
        if claimed == 0 {
            continue;
        }
        let mut object_keys = std::collections::HashSet::new();
        for table in [
            "documents",
            "attachments",
            "letters",
            "payment_applications",
            "document_import_jobs",
        ] {
            let sql = format!(
                "SELECT storage_key FROM {table} WHERE org_id = ? AND storage_key IS NOT NULL AND storage_key != ''"
            );
            let mut rows = conn.query(&sql, [LibsqlValue::Integer(org_id)]).await?;
            while let Some(row) = rows.next().await? {
                if let Some(key) = row.get_value(0)?.as_text() {
                    object_keys.insert(key.to_string());
                }
            }
        }
        let mut proforma_rows = conn.query(
            "SELECT issued_pdf_storage_key FROM proforma_drafts WHERE org_id = ? AND issued_pdf_storage_key IS NOT NULL AND issued_pdf_storage_key != ''",
            [LibsqlValue::Integer(org_id)],
        ).await?;
        while let Some(row) = proforma_rows.next().await? {
            if let Some(key) = row.get_value(0)?.as_text() { object_keys.insert(key.to_string()); }
        }
        drop(proforma_rows);
        for sql in [
            "SELECT issued_pdf_storage_key FROM documents WHERE org_id = ? AND issued_pdf_storage_key IS NOT NULL AND issued_pdf_storage_key != ''",
            "SELECT object_key FROM org_branding_objects WHERE org_id = ?",
        ] {
            let mut rows = conn.query(sql, [LibsqlValue::Integer(org_id)]).await?;
            while let Some(row) = rows.next().await? {
                if let Some(key) = row.get_value(0)?.as_text() { object_keys.insert(key.to_string()); }
            }
        }
        // Include branding saved before object tracking was introduced. Do not
        // discard malformed snapshot references during an organization purge.
        let mut snapshot_rows = conn.query(
            "SELECT company_snapshot_json FROM documents WHERE org_id = ? AND company_snapshot_json IS NOT NULL",
            [LibsqlValue::Integer(org_id)],
        ).await?;
        let mut has_snapshot_asset = false;
        while let Some(row) = snapshot_rows.next().await? {
            let raw = row.get_value(0)?;
            let snapshot: JsonValue = serde_json::from_str(raw.as_text().ok_or_else(|| AppError::Internal("Invalid company snapshot during organization purge".into()))?)
                .map_err(|_| AppError::Internal("Invalid company snapshot during organization purge".into()))?;
            let snapshot = snapshot.as_object().ok_or_else(|| AppError::Internal("Invalid company snapshot during organization purge".into()))?;
            for field in ["logo_url", "stamp_url", "signature_url", "letterhead_url"] {
                if let Some(url) = snapshot.get(field).and_then(JsonValue::as_str).filter(|url| !url.trim().is_empty()) {
                    has_snapshot_asset = true;
                    if let Some(key) = storage.and_then(|s| s.key_from_url(url)) { object_keys.insert(key); }
                }
            }
        }
        drop(snapshot_rows);
        let mut upload_rows = conn.query(
            "SELECT object_key FROM proforma_pdf_uploads WHERE org_id = ? AND state != 'collision'",
            [LibsqlValue::Integer(org_id)],
        ).await?;
        while let Some(row) = upload_rows.next().await? {
            if let Some(key) = row.get_value(0)?.as_text() { object_keys.insert(key.to_string()); }
        }
        drop(upload_rows);
        if storage.is_none_or(|s| !s.configured()) {
            let mut rows = conn.query(
                "SELECT EXISTS(SELECT 1 FROM orgs WHERE id = ?1 AND (COALESCE(logo_url, '') != '' OR COALESCE(stamp_url, '') != '' OR COALESCE(signature_url, '') != '' OR COALESCE(letterhead_url, '') != '')) OR \
                 EXISTS(SELECT 1 FROM employee_reimbursements WHERE org_id = ?1 AND receipt_url != '') OR \
                 EXISTS(SELECT 1 FROM employee_documents WHERE org_id = ?1 AND file_url != '')",
                [LibsqlValue::Integer(org_id)],
            ).await?;
            let has_urls = match rows.next().await? {
                Some(row) => row.get::<i64>(0)? != 0,
                None => {
                    return Err(AppError::Internal(
                        "Could not inspect tenant object references".to_string(),
                    ));
                }
            };
            if has_urls || has_snapshot_asset || !object_keys.is_empty() {
                return Err(AppError::ServiceUnavailable(
                    "Object storage is required to purge this organization".to_string(),
                ));
            }
        }
        if let Some(s) = storage {
            if s.configured() {
                let mut brand_rows = conn
                    .query(
                        "SELECT logo_url, stamp_url, signature_url, letterhead_url FROM orgs WHERE id = ?",
                        [LibsqlValue::Integer(org_id)],
                    )
                    .await?;
                while let Some(r) = brand_rows.next().await? {
                    for idx in 0..4 {
                        if let Some(url) = r.get_value(idx)?.as_text() {
                            if let Some(k) = s.key_from_url(url) {
                                object_keys.insert(k);
                            }
                        }
                    }
                }
                for sql in [
                    "SELECT receipt_url FROM employee_reimbursements WHERE org_id = ? AND receipt_url != ''",
                    "SELECT file_url FROM employee_documents WHERE org_id = ? AND file_url != ''",
                ] {
                    let mut rows = conn.query(sql, [LibsqlValue::Integer(org_id)]).await?;
                    while let Some(row) = rows.next().await? {
                        if let Some(url) = row.get_value(0)?.as_text() {
                            if let Some(key) = s.key_from_url(url) {
                                object_keys.insert(key);
                            }
                        }
                    }
                }
                for k in &object_keys {
                    let tenant_prefix = format!("{org_id}/");
                    let import_prefix = format!("orgs/{org_id}/");
                    if !(k.starts_with(&tenant_prefix) || k.starts_with(&import_prefix))
                        || k.split('/').any(|part| part == "." || part == "..")
                    {
                        return Err(AppError::Internal(format!(
                            "Invalid tenant object key for organization {org_id}"
                        )));
                    }
                    s.delete(k).await?;
                }
            }
        }

        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        let mut hold_tx_rows = tx
            .query(
                "SELECT EXISTS(SELECT 1 FROM legal_holds WHERE org_id = ?1 AND status = 'active')",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        let has_hold_in_tx = hold_tx_rows
            .next()
            .await?
            .and_then(|r| r.get::<i64>(0).ok())
            .is_some_and(|v| v != 0);
        drop(hold_tx_rows);
        if has_hold_in_tx {
            let _ = tx.rollback().await;
            warn!(
                org_id = org_id,
                "Skipping org purge inside tx due to active legal hold"
            );
            continue;
        }
        let mut eligible = tx.query(
            "SELECT id FROM orgs WHERE id = ? AND deletion_requested_at IS NOT NULL AND datetime(deletion_requested_at) <= ?",
            [LibsqlValue::Integer(org_id), LibsqlValue::Text(cutoff.clone())],
        ).await?;
        let still_eligible = eligible.next().await?.is_some();
        while eligible.next().await?.is_some() {}
        drop(eligible);
        if !still_eligible {
            continue;
        }
        tx
            .execute(
                "DELETE FROM project_milestones WHERE project_id IN (SELECT id FROM projects WHERE org_id = ?)",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        tx
            .execute(
                "DELETE FROM project_expenses WHERE project_id IN (SELECT id FROM projects WHERE org_id = ?)",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        for t in ORG_PURGE_TABLES {
            let q = format!("DELETE FROM {} WHERE org_id = ?", t);
            tx.execute(&q, [LibsqlValue::Integer(org_id)]).await?;
        }
        tx.execute(
            "UPDATE users SET default_org_id = NULL WHERE default_org_id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
        tx.execute(
            "DELETE FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
        tx.commit().await?;
        purged_count += 1;
    }

    Ok(purged_count)
}

pub async fn purge_expired_orgs(
    conn: &Connection,
    now: DateTime<Utc>,
    grace_days: i64,
) -> Result<usize, AppError> {
    purge_expired_orgs_with_storage(conn, None, now, grace_days).await
}

// ---------------------------------------------------------------------- Runner
pub async fn detect_quote_followups_and_expiry(
    conn: &Connection,
    now: DateTime<Utc>,
) -> Result<(usize, usize, usize), AppError> {
    let now_iso = now.to_rfc3339();
    let soon_iso = (now + chrono::Duration::days(3)).to_rfc3339();

    let mut expired_count = 0usize;
    let mut exp_rows = conn
        .query(
            "SELECT id, org_id, status, reference, quote_expires_at \
             FROM documents \
             WHERE kind = 'quote' AND archived_at IS NULL \
               AND status IN ('open', 'pending_approval', 'changes_requested') \
               AND issued_at IS NOT NULL AND trim(issued_at) != '' \
               AND quote_expires_at IS NOT NULL AND quote_expires_at != '' \
               AND ((length(trim(quote_expires_at)) = 10 AND date(quote_expires_at) < date(?)) \
                 OR (length(trim(quote_expires_at)) > 10 AND julianday(quote_expires_at) < julianday(?))) \
             LIMIT 100",
            [LibsqlValue::Text(now_iso.clone()), LibsqlValue::Text(now_iso.clone())],
        )
        .await?;
    while let Some(r) = exp_rows.next().await? {
        let id = r.get::<i64>(0).unwrap_or(0);
        let org_id = r.get::<i64>(1).unwrap_or(0);
        let prev_status = r.get::<String>(2).unwrap_or_default();
        let reference = r.get::<String>(3).unwrap_or_default();
        let expires_at = r.get::<String>(4).unwrap_or_default();
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        let affected = tx
            .execute(
                "UPDATE documents SET status = 'expired', updated_at = datetime('now') \
                 WHERE id = ? AND org_id = ? AND status IN ('open', 'pending_approval', 'changes_requested') \
                   AND issued_at IS NOT NULL AND trim(issued_at) != '' \
                   AND quote_expires_at IS NOT NULL AND quote_expires_at != '' \
                   AND ((length(trim(quote_expires_at)) = 10 AND date(quote_expires_at) < date(?)) \
                     OR (length(trim(quote_expires_at)) > 10 AND julianday(quote_expires_at) < julianday(?)))",
                [
                    LibsqlValue::Integer(id),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Text(now_iso.clone()),
                    LibsqlValue::Text(now_iso.clone()),
                ],
            )
            .await?;
        if affected == 1 {
            tx.execute(
                "INSERT INTO quote_status_transitions \
                 (org_id, document_id, from_status, to_status, transition_kind, actor_name, reason) \
                 VALUES (?, ?, ?, 'expired', 'worker_expiry', 'system', ?)",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(id),
                    LibsqlValue::Text(prev_status),
                    LibsqlValue::Text(expires_at.clone()),
                ],
            )
            .await?;
            crate::db::events::emit_event(
                &tx,
                org_id,
                "quote.expired",
                "documents",
                id,
                Some(&json!({ "reference": reference, "quote_expires_at": expires_at })),
                None,
            )
            .await?;
            tx.commit().await?;
            expired_count += 1;
        } else {
            tx.rollback().await?;
        }
    }

    let mut followup_count = 0usize;
    // Scan candidates through tomorrow UTC: organizations may already have
    // reached that date. Page past candidates that are not yet due locally.
    let latest_candidate = (now + chrono::Duration::days(1)).to_rfc3339();
    let mut after_id = 0_i64;
    let mut due_followups = Vec::new();
    loop {
        let mut rows = conn.query(
            "SELECT d.id, d.org_id, d.reference, d.next_follow_up_at, o.timezone, d.follow_up_revision \
             FROM documents d JOIN orgs o ON o.id = d.org_id AND o.status = 'active' \
             JOIN org_modules m ON m.org_id = d.org_id AND m.module_id = 'quotes' AND m.enabled = 1 \
             WHERE d.kind = 'quote' AND d.archived_at IS NULL AND d.is_latest_revision = 1 \
               AND d.status IN ('open', 'pending_approval', 'changes_requested') \
               AND d.next_follow_up_at IS NOT NULL AND d.next_follow_up_at != '' \
               AND d.next_follow_up_at <= ? AND d.id > ? \
               AND NOT EXISTS (SELECT 1 FROM events e WHERE e.org_id = d.org_id \
                   AND e.event_type = 'quote.follow_up_due' AND e.entity_id = d.id \
                   AND CASE WHEN json_valid(e.payload_json) THEN json_extract(e.payload_json, '$.next_follow_up_at') END = d.next_follow_up_at \
                   AND COALESCE(CASE WHEN json_valid(e.payload_json) THEN json_extract(e.payload_json, '$.follow_up_revision') END, 0) = d.follow_up_revision) \
             ORDER BY d.id LIMIT 200",
            [LibsqlValue::Text(latest_candidate.clone()), LibsqlValue::Integer(after_id)],
        ).await?;
        let mut count = 0;
        while let Some(row) = rows.next().await? {
            count += 1;
            let id = row.get::<i64>(0)?;
            let org_id = row.get::<i64>(1)?;
            let reference = row.get::<Option<String>>(2)?.unwrap_or_default();
            let due_at = row.get::<String>(3)?;
            let timezone = row.get::<Option<String>>(4)?.unwrap_or_default();
            let revision = row.get::<i64>(5)?;
            after_id = id;
            let trimmed = due_at.trim();
            let due = if let Ok(day) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
                let local_today = timezone.trim().parse::<chrono_tz::Tz>()
                    .map(|tz| now.with_timezone(&tz).date_naive())
                    .unwrap_or_else(|_| now.date_naive());
                day <= local_today
            } else if let Ok(instant) = DateTime::parse_from_rfc3339(trimmed) {
                instant <= now
            } else if let Ok(instant) = chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S") {
                instant <= now.naive_utc()
            } else { false };
            if due {
                due_followups.push((id, org_id, reference, due_at, revision));
                if due_followups.len() == 100 { break; }
            }
        }
        drop(rows);
        if count < 200 || due_followups.len() == 100 { break; }
    }
    for (id, org_id, reference, due_at, revision) in due_followups {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        let mut current = tx.query(
            "SELECT 1 FROM documents d JOIN orgs o ON o.id = d.org_id AND o.status = 'active' JOIN org_modules m ON m.org_id = d.org_id AND m.module_id = 'quotes' AND m.enabled = 1 WHERE d.org_id = ? AND d.id = ? AND d.kind = 'quote' AND d.archived_at IS NULL AND d.is_latest_revision = 1 AND d.status IN ('open', 'pending_approval', 'changes_requested') AND d.next_follow_up_at = ? AND d.follow_up_revision = ? AND NOT EXISTS (SELECT 1 FROM events e WHERE e.org_id = d.org_id AND e.event_type = 'quote.follow_up_due' AND e.entity_id = d.id AND CASE WHEN json_valid(e.payload_json) THEN json_extract(e.payload_json, '$.next_follow_up_at') END = d.next_follow_up_at AND COALESCE(CASE WHEN json_valid(e.payload_json) THEN json_extract(e.payload_json, '$.follow_up_revision') END, 0) = d.follow_up_revision)",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(id), LibsqlValue::Text(due_at.clone()), LibsqlValue::Integer(revision)],
        ).await?;
        let eligible = current.next().await?.is_some();
        while current.next().await?.is_some() {}
        drop(current);
        if eligible {
            crate::db::events::emit_event(&tx, org_id, "quote.follow_up_due", "documents", id,
                Some(&json!({ "reference": reference, "next_follow_up_at": due_at, "follow_up_revision": revision })), None).await?;
            tx.commit().await?;
            followup_count += 1;
        } else { tx.rollback().await?; }
    }

    let mut soon_count = 0usize;
    let mut soon_rows = conn
        .query(
            "SELECT id, org_id, reference, quote_expires_at \
             FROM documents d \
             WHERE d.kind = 'quote' AND d.archived_at IS NULL AND d.is_latest_revision = 1 \
               AND d.status IN ('open', 'pending_approval', 'changes_requested') \
               AND d.issued_at IS NOT NULL AND trim(d.issued_at) != '' \
               AND d.quote_expires_at IS NOT NULL AND d.quote_expires_at != '' \
               AND ((length(trim(d.quote_expires_at)) = 10 AND date(d.quote_expires_at) BETWEEN date(?) AND date(?)) \
                 OR (length(trim(d.quote_expires_at)) > 10 AND julianday(d.quote_expires_at) BETWEEN julianday(?) AND julianday(?))) \
               AND NOT EXISTS ( \
                   SELECT 1 FROM events e \
                   WHERE e.org_id = d.org_id AND e.event_type = 'quote.expiring_soon' \
                     AND e.entity_id = d.id AND e.payload_json LIKE '%' || d.quote_expires_at || '%' \
               ) \
             LIMIT 100",
            [LibsqlValue::Text(now_iso.clone()), LibsqlValue::Text(soon_iso.clone()),
             LibsqlValue::Text(now_iso), LibsqlValue::Text(soon_iso)],
        )
        .await?;
    while let Some(r) = soon_rows.next().await? {
        let id = r.get::<i64>(0).unwrap_or(0);
        let org_id = r.get::<i64>(1).unwrap_or(0);
        let reference = r.get::<String>(2).unwrap_or_default();
        let exp_at = r.get::<String>(3).unwrap_or_default();
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        let mut seen = tx
            .query(
                "SELECT 1 FROM events WHERE org_id = ? AND event_type = 'quote.expiring_soon' AND entity_id = ? AND payload_json LIKE ? LIMIT 1",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(id),
                    LibsqlValue::Text(format!("%{exp_at}%")),
                ],
            )
            .await?;
        if seen.next().await?.is_none() {
            crate::db::events::emit_event(
                &tx,
                org_id,
                "quote.expiring_soon",
                "documents",
                id,
                Some(&json!({ "reference": reference, "quote_expires_at": exp_at })),
                None,
            )
            .await?;
            tx.commit().await?;
            soon_count += 1;
        } else {
            tx.rollback().await?;
        }
    }

    Ok((expired_count, followup_count, soon_count))
}

pub async fn run_once_with_storage(
    conn: &Connection,
    storage: Option<&crate::storage::ObjectStorage>,
    backup_key: Option<&str>,
    backup_interval_hours: i64,
    backup_retention_days: i64,
    holder: &str,
    now: DateTime<Utc>,
    lease_ttl_seconds: i64,
) -> Result<JsonValue, AppError> {
    if !acquire_lease(conn, holder, now, lease_ttl_seconds).await? {
        return Ok(json!({ "leased": false }));
    }

    let today = now.date_naive();
    let overdue_count = detect_overdue_invoices(conn, today, &DEFAULT_OVERDUE_THRESHOLDS).await?;
    let retention_count = detect_retention_due(conn, today).await?;
    let budget_count = detect_budget_thresholds(conn, &DEFAULT_BUDGET_THRESHOLDS).await?;
    if let Err(error) = detect_quote_followups_and_expiry(conn, now).await {
        warn!(error = ?error, "Quotation expiry and follow-up processing failed; it will be retried");
    }
    let drafts_created = run_consumer(conn, 200).await?;
    let drafts_expired = expire_stale_drafts(conn, now).await?;
    let recurring_generated =
        crate::db::recurring::process_due_recurring_schedules(conn, now).await?;
    let orgs_purged = purge_expired_orgs_with_storage(conn, storage, now, 30).await?;
    let storage_reconciled = if let Some(s) = storage {
        if s.configured() {
            crate::db::governance::reconcile_storage_deletion_intents(conn, s, 50)
                .await
                .ok()
        } else {
            None
        }
    } else {
        None
    };
    let checkpoints_mirrored = if let Some(s) = storage {
        if s.configured() {
            crate::db::governance::mirror_audit_checkpoints(conn, s, 50)
                .await
                .ok()
        } else {
            None
        }
    } else {
        None
    };

    let backup_run = if let (Some(s), Some(k)) = (storage, backup_key) {
        if s.configured() && crate::backup::backup_due(conn, now, backup_interval_hours).await? {
            match crate::backup::run_backup(conn, s, k, now, backup_retention_days).await {
                Ok(b) => Some(b),
                Err(err) => {
                    tracing::warn!("Automatic backup failed: {:?}", err);
                    None
                }
            }
        } else {
            None
        }
    } else {
        None
    };

    touch_heartbeat(None).ok();

    Ok(json!({
        "leased": true,
        "overdue": overdue_count,
        "retention_due": retention_count,
        "budget": budget_count,
        "drafts_created": drafts_created,
        "drafts_expired": drafts_expired,
        "recurring_generated": recurring_generated,
        "orgs_purged": orgs_purged,
        "storage_reconciled": storage_reconciled,
        "checkpoints_mirrored": checkpoints_mirrored,
        "backup": backup_run
    }))
}

pub async fn run_once(
    conn: &Connection,
    holder: &str,
    now: DateTime<Utc>,
    lease_ttl_seconds: i64,
) -> Result<JsonValue, AppError> {
    run_once_with_storage(conn, None, None, 24, 30, holder, now, lease_ttl_seconds).await
}

pub async fn run_forever_with_storage(
    conn: &Connection,
    storage: Option<&crate::storage::ObjectStorage>,
    backup_key: Option<&str>,
    backup_interval_hours: i64,
    backup_retention_days: i64,
    holder: &str,
    poll_interval: std::time::Duration,
    lease_ttl_seconds: i64,
    stop_rx: tokio::sync::watch::Receiver<bool>,
) -> Result<(), AppError> {
    run_forever_inner(
        conn,
        None,
        storage,
        backup_key,
        backup_interval_hours,
        backup_retention_days,
        holder,
        poll_interval,
        lease_ttl_seconds,
        stop_rx,
    )
    .await
}

pub async fn run_forever_with_lease_renewal(
    conn: &Connection,
    lease_conn: std::sync::Arc<Connection>,
    storage: Option<&crate::storage::ObjectStorage>,
    backup_key: Option<&str>,
    backup_interval_hours: i64,
    backup_retention_days: i64,
    holder: &str,
    poll_interval: std::time::Duration,
    lease_ttl_seconds: i64,
    stop_rx: tokio::sync::watch::Receiver<bool>,
) -> Result<(), AppError> {
    if lease_ttl_seconds < 3 {
        return Err(AppError::Internal(
            "Worker lease must be at least three seconds".to_string(),
        ));
    }
    run_forever_inner(
        conn,
        Some(lease_conn),
        storage,
        backup_key,
        backup_interval_hours,
        backup_retention_days,
        holder,
        poll_interval,
        lease_ttl_seconds,
        stop_rx,
    )
    .await
}

async fn with_lease_renewal(
    run: impl std::future::Future<Output = Result<JsonValue, AppError>>,
    lease_conn: std::sync::Arc<Connection>,
    holder: &str,
    lease_ttl_seconds: i64,
) -> Result<JsonValue, AppError> {
    let lease_holder = holder.to_string();
    let interval = std::time::Duration::from_secs((lease_ttl_seconds / 3) as u64);
    let mut renewal = tokio::spawn(async move {
        loop {
            tokio::time::sleep(interval).await;
            if !renew_lease(&lease_conn, &lease_holder, Utc::now(), lease_ttl_seconds).await? {
                return Err::<(), AppError>(AppError::Internal(
                    "Worker lease expired or was taken by another worker".to_string(),
                ));
            }
        }
    });
    tokio::select! {
        result = run => {
            renewal.abort();
            result
        }
        result = &mut renewal => match result {
            Ok(Err(error)) => Err(error),
            Ok(Ok(())) => Err(AppError::Internal("Worker lease renewal stopped".to_string())),
            Err(error) => Err(AppError::Internal(format!("Worker lease renewal failed: {error}"))),
        }
    }
}

async fn run_forever_inner(
    conn: &Connection,
    lease_conn: Option<std::sync::Arc<Connection>>,
    storage: Option<&crate::storage::ObjectStorage>,
    backup_key: Option<&str>,
    backup_interval_hours: i64,
    backup_retention_days: i64,
    holder: &str,
    poll_interval: std::time::Duration,
    lease_ttl_seconds: i64,
    mut stop_rx: tokio::sync::watch::Receiver<bool>,
) -> Result<(), AppError> {
    info!("Starting worker daemon loop for holder: {}", holder);

    while !*stop_rx.borrow() {
        let now = Utc::now();
        let run = run_once_with_storage(
            conn,
            storage,
            backup_key,
            backup_interval_hours,
            backup_retention_days,
            holder,
            now,
            lease_ttl_seconds,
        );
        let result = if let Some(lease_conn) = &lease_conn {
            with_lease_renewal(run, lease_conn.clone(), holder, lease_ttl_seconds).await
        } else {
            run.await
        };
        match result {
            Ok(summary) => {
                info!("Worker pass completed: {}", summary);
            }
            Err(err) => {
                warn!("Worker pass error: {:?}", err);
            }
        }

        tokio::select! {
            _ = tokio::time::sleep(poll_interval) => {},
            _ = stop_rx.changed() => {
                break;
            }
        }
    }

    info!("Worker daemon shutting down, releasing lease...");
    release_lease(conn, holder).await?;
    info!("Worker lease released. Goodbye.");
    Ok(())
}

#[cfg(test)]
mod purge_schema_tests {
    use super::*;

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn long_pass_renews_lease_and_stops_when_ownership_changes() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let db = libsql::Builder::new_local(file.path().to_str().unwrap())
            .build()
            .await
            .unwrap();
        let conn = db.connect().unwrap();
        let mut rows = conn.query("PRAGMA journal_mode = WAL", ()).await.unwrap();
        while rows.next().await.unwrap().is_some() {}
        drop(rows);
        conn.execute(
            "CREATE TABLE worker_leases (name TEXT PRIMARY KEY, holder TEXT NOT NULL, expires_at TEXT NOT NULL, heartbeat_at TEXT NOT NULL)",
            (),
        )
        .await
        .unwrap();
        let lease_conn = std::sync::Arc::new(db.connect().unwrap());
        assert!(acquire_lease(&conn, "first", Utc::now(), 3).await.unwrap());
        let snapshot = conn.transaction().await.unwrap();
        let mut rows = snapshot
            .query("SELECT COUNT(*) FROM worker_leases", ())
            .await
            .unwrap();
        while rows.next().await.unwrap().is_some() {}
        drop(rows);
        let task = tokio::spawn(with_lease_renewal(
            async {
                tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                Ok(json!({}))
            },
            lease_conn.clone(),
            "first",
            3,
        ));
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        assert!(
            !acquire_lease(&lease_conn, "second", Utc::now(), 3)
                .await
                .unwrap()
        );
        lease_conn
            .execute("UPDATE worker_leases SET holder = 'second'", ())
            .await
            .unwrap();
        let result = tokio::time::timeout(std::time::Duration::from_secs(3), task)
            .await
            .unwrap()
            .unwrap();
        assert!(result.is_err());
        snapshot.rollback().await.unwrap();
    }

    #[tokio::test]
    async fn every_tenant_table_has_an_explicit_purge_policy() {
        let db = libsql::Builder::new_local(":memory:")
            .build()
            .await
            .unwrap();
        let conn = db.connect().unwrap();
        crate::migrations::migrate(&conn).await.unwrap();
        let mut rows = conn
            .query(
                "SELECT m.name FROM sqlite_master m WHERE m.type = 'table' AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) WHERE name = 'org_id')",
                (),
            )
            .await
            .unwrap();
        while let Some(row) = rows.next().await.unwrap() {
            let name: String = row.get(0).unwrap();
            assert!(
                ORG_PURGE_TABLES.contains(&name.as_str()),
                "Missing purge policy for {name}"
            );
        }
    }
}
