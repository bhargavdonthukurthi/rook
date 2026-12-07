use chrono::{DateTime, Duration, NaiveDate, Utc};
use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Value as JsonValue, json};
use std::path::{Path, PathBuf};
use tracing::{info, warn};

use crate::error::AppError;

pub const LEASE_NAME: &str = "automation-worker";
pub const CONSUMER: &str = "notification_drafts";
pub const DETECTOR_EVENTS: [&str; 3] = [
    "invoice.overdue",
    "retention.due",
    "budget.threshold_crossed",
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
    let cur = currency.unwrap_or("USD");
    format!("{} {:.2}", cur, (minor as f64) / 100.0)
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

    let res = conn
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
        .await;

    match res {
        Ok(affected) => Ok(affected > 0),
        Err(_) => Ok(false),
    }
}

pub async fn detect_overdue_invoices(
    conn: &Connection,
    today: NaiveDate,
    thresholds: &[i64],
) -> Result<usize, AppError> {
    let in_clause = OVERDUE_STATUSES
        .iter()
        .map(|s| format!("'{}'", s))
        .collect::<Vec<_>>()
        .join(",");

    let sql = format!(
        "SELECT d.id, d.org_id, d.reference, d.due_date, d.balance_due_minor, d.currency, o.meta_json \
         FROM documents d \
         JOIN orgs o ON o.id = d.org_id AND o.status = 'active' \
         JOIN org_modules m ON m.org_id = d.org_id AND m.module_id = 'invoices' AND m.enabled = 1 \
         WHERE d.kind = 'invoice' AND d.status IN ({}) \
           AND d.balance_due_minor > 0 AND COALESCE(d.due_date, '') != ''",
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
        let due_date_str = r
            .get_value(3)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let balance_minor = r.get_value(4)?.as_integer().copied().unwrap_or(0);
        let currency = r
            .get_value(5)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let org_meta: JsonValue = r
            .get_value(6)?
            .as_text()
            .and_then(|s| serde_json::from_str(s).ok())
            .unwrap_or_else(|| json!({}));

        if org_meta.get("auto_reminders").and_then(|v| v.as_bool()) == Some(false) {
            continue;
        }
        let custom_thresholds: Option<Vec<i64>> = org_meta
            .get("reminder_days")
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().filter_map(|x| x.as_i64()).collect())
            .filter(|v: &Vec<i64>| !v.is_empty());
        let active_thresholds: &[i64] = custom_thresholds.as_deref().unwrap_or(thresholds);

        let date_part = if due_date_str.len() >= 10 {
            &due_date_str[..10]
        } else {
            &due_date_str
        };

        if let Ok(due) = NaiveDate::parse_from_str(date_part, "%Y-%m-%d") {
            let days = (today - due).num_days();
            let mut matched_threshold = None;
            for &t in active_thresholds {
                if days >= t {
                    matched_threshold = Some(t);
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
                    conn,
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
    }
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
    let sql = "\
        SELECT p.id, p.org_id, p.name, p.contract_value_minor, COALESCE(SUM(e.amount_minor), 0) AS spent_minor \
        FROM projects p \
        JOIN orgs o ON o.id = p.org_id AND o.status = 'active' \
        JOIN org_modules m ON m.org_id = p.org_id AND m.module_id = 'projects' AND m.enabled = 1 \
        LEFT JOIN project_expenses e ON e.project_id = p.id \
        WHERE p.status = 'Active' AND p.contract_value_minor > 0 \
        GROUP BY p.id, p.org_id, p.name, p.contract_value_minor";

    let mut rows = conn.query(sql, ()).await?;
    let mut count = 0;

    while let Some(r) = rows.next().await? {
        let id = r.get_value(0)?.as_integer().copied().unwrap_or(0);
        let org_id = r.get_value(1)?.as_integer().copied().unwrap_or(0);
        let name = r
            .get_value(2)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let contract_minor = r.get_value(3)?.as_integer().copied().unwrap_or(0);
        let spent_minor = r.get_value(4)?.as_integer().copied().unwrap_or(0);

        if contract_minor > 0 {
            let mut matched_threshold = None;
            for &t in thresholds {
                if spent_minor * 100 >= t * contract_minor {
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
                    conn,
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
    }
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

    let res = conn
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
        .await;

    match res {
        Ok(affected) => Ok(affected > 0),
        Err(_) => Ok(false),
    }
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
                "SELECT reference, balance_due_minor, currency, recipient, client_email, status FROM documents WHERE id = ? AND org_id = ?",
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
                "meta": { "event_type": event_type }
            })));
        }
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
        WHERE status = 'pending' AND kind = 'invoice_reminder' AND entity_id IN \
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
            [LibsqlValue::Text(cutoff)],
        )
        .await?;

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
        let mut storage_failed = false;
        if let Some(s) = storage {
            if s.configured() {
                let mut object_keys = Vec::new();

                if let Ok(mut doc_rows) = conn
                    .query(
                        "SELECT storage_key FROM documents WHERE org_id = ? AND storage_key IS NOT NULL",
                        [LibsqlValue::Integer(org_id)],
                    )
                    .await
                {
                    while let Ok(Some(r)) = doc_rows.next().await {
                        if let Ok(val) = r.get_value(0) {
                            if let Some(k) = val.as_text() {
                                object_keys.push(k.to_string());
                            }
                        }
                    }
                }

                if let Ok(mut att_rows) = conn
                    .query(
                        "SELECT storage_key FROM attachments WHERE org_id = ? AND storage_key IS NOT NULL",
                        [LibsqlValue::Integer(org_id)],
                    )
                    .await
                {
                    while let Ok(Some(r)) = att_rows.next().await {
                        if let Ok(val) = r.get_value(0) {
                            if let Some(k) = val.as_text() {
                                object_keys.push(k.to_string());
                            }
                        }
                    }
                }

                if let Ok(mut let_rows) = conn
                    .query(
                        "SELECT storage_key FROM letters WHERE org_id = ? AND storage_key IS NOT NULL",
                        [LibsqlValue::Integer(org_id)],
                    )
                    .await
                {
                    while let Ok(Some(r)) = let_rows.next().await {
                        if let Ok(val) = r.get_value(0) {
                            if let Some(k) = val.as_text() {
                                object_keys.push(k.to_string());
                            }
                        }
                    }
                }

                if let Ok(mut brand_rows) = conn
                    .query(
                        "SELECT logo_url, stamp_url, signature_url, letterhead_url FROM orgs WHERE id = ?",
                        [LibsqlValue::Integer(org_id)],
                    )
                    .await
                {
                    if let Ok(Some(r)) = brand_rows.next().await {
                        for idx in 0..4 {
                            if let Ok(val) = r.get_value(idx) {
                                if let Some(url) = val.as_text() {
                                    if let Some(k) = s.key_from_url(url) {
                                        object_keys.push(k);
                                    }
                                }
                            }
                        }
                    }
                }

                for k in object_keys {
                    if let Err(err) = s.delete(&k).await {
                        tracing::warn!(
                            org_id,
                            object_key = %k,
                            error = %err,
                            "Skipping org purge until object storage cleanup succeeds"
                        );
                        storage_failed = true;
                        break;
                    }
                }
            }
        }

        if storage_failed {
            continue;
        }

        // Delete project-scoped tables lacking org_id before removing projects
        let _ = conn
            .execute(
                "DELETE FROM project_milestones WHERE project_id IN (SELECT id FROM projects WHERE org_id = ?)",
                [LibsqlValue::Integer(org_id)],
            )
            .await;
        let _ = conn
            .execute(
                "DELETE FROM project_expenses WHERE project_id IN (SELECT id FROM projects WHERE org_id = ?)",
                [LibsqlValue::Integer(org_id)],
            )
            .await;

        // Hard delete all org-scoped tables
        let tables = [
            "org_modules",
            "clients",
            "projects",
            "documents",
            "invoice_payments",
            "letters",
            "tax_rates",
            "items",
            "stock_movements",
            "account_entries",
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
            "document_templates",
            "employees",
            "employee_compensation",
            "compensation_components",
            "timesheets",
            "contracts",
            "contract_items",
            "contract_change_orders",
            "invoice_line_sources",
            "employee_advances",
            "employee_loans",
            "employee_reimbursements",
            "employee_ledger",
            "payroll_runs",
            "payslips",
            "employee_assignments",
            "employee_documents",
            "departments",
            "pay_groups",
            "pay_rate_rules",
            "employee_leaves",
            "payment_applications",
            "org_members",
        ];
        for t in tables {
            let q = format!("DELETE FROM {} WHERE org_id = ?", t);
            let _ = conn.execute(&q, [LibsqlValue::Integer(org_id)]).await;
        }
        conn.execute(
            "DELETE FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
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
    let drafts_created = run_consumer(conn, 200).await?;
    let drafts_expired = expire_stale_drafts(conn, now).await?;
    let orgs_purged = purge_expired_orgs_with_storage(conn, storage, now, 30).await?;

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
        "orgs_purged": orgs_purged,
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
    mut stop_rx: tokio::sync::watch::Receiver<bool>,
) -> Result<(), AppError> {
    info!("Starting worker daemon loop for holder: {}", holder);

    while !*stop_rx.borrow() {
        let now = Utc::now();
        match run_once_with_storage(
            conn,
            storage,
            backup_key,
            backup_interval_hours,
            backup_retention_days,
            holder,
            now,
            lease_ttl_seconds,
        )
        .await
        {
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
