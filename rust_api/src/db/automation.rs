use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Value as JsonValue, json};

use crate::db::events::emit_event_full;
use crate::db::row::row_to_json;
use crate::error::AppError;

pub async fn list_drafts(
    conn: &Connection,
    org_id: i64,
    status: Option<&str>,
    limit: usize,
) -> Result<Vec<JsonValue>, AppError> {
    let mut conditions = vec!["nd.org_id = ?".to_string()];
    let mut params = vec![LibsqlValue::Integer(org_id)];

    if let Some(s) = status {
        conditions.push("nd.status = ?".to_string());
        params.push(LibsqlValue::Text(s.to_string()));
    }

    let lim = limit.clamp(1, 500);
    params.push(LibsqlValue::Integer(lim as i64));

    let sql = format!(
        "SELECT nd.*, CASE WHEN nd.send_state = 'uncertain' OR (nd.send_state = 'sending' AND nd.send_attempted_at <= datetime('now', '-5 minutes')) THEN 1 ELSE 0 END AS send_recovery_available, d.kind AS document_kind, d.balance_due_minor AS current_balance_due_minor, d.currency AS current_currency, d.reference AS current_reference, d.due_date AS current_due_date, \
                CASE WHEN nd.channel = 'email' \
                     THEN COALESCE(NULLIF(TRIM(d.client_email), ''), '') \
                     ELSE '' END AS current_recipient \
         FROM notification_drafts nd \
         LEFT JOIN documents d \
           ON nd.channel = 'email' \
          AND nd.entity_type IN ('document', 'documents', 'invoice', 'quote', 'credit_note', 'credit_notes') \
          AND d.id = nd.entity_id AND d.org_id = nd.org_id \
         WHERE {} ORDER BY nd.id DESC LIMIT ?",
        conditions.join(" AND ")
    );

    let mut rows = conn.query(&sql, params).await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

pub async fn get_draft(
    conn: &Connection,
    org_id: i64,
    draft_id: i64,
) -> Result<JsonValue, AppError> {
    let mut rows = conn
        .query(
            "SELECT nd.*, CASE WHEN nd.send_state = 'uncertain' OR (nd.send_state = 'sending' AND nd.send_attempted_at <= datetime('now', '-5 minutes')) THEN 1 ELSE 0 END AS send_recovery_available, d.kind AS document_kind, d.balance_due_minor AS current_balance_due_minor, d.currency AS current_currency, d.reference AS current_reference, d.due_date AS current_due_date, \
                    CASE WHEN nd.channel = 'email' \
                         THEN COALESCE(NULLIF(TRIM(d.client_email), ''), '') \
                         ELSE '' END AS current_recipient \
             FROM notification_drafts nd \
             LEFT JOIN documents d \
               ON nd.channel = 'email' \
              AND nd.entity_type IN ('document', 'documents', 'invoice', 'quote', 'credit_note', 'credit_notes') \
              AND d.id = nd.entity_id AND d.org_id = nd.org_id \
             WHERE nd.org_id = ? AND nd.id = ?",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(draft_id)],
        )
        .await?;

    let row = rows
        .next()
        .await?
        .ok_or_else(|| AppError::CustomNotFound("Notification draft not found".to_string()))?;

    row_to_json(&row)
}

pub async fn decide_draft(
    conn: &Connection,
    org_id: i64,
    user_id: i64,
    draft_id: i64,
    decision: &str,
) -> Result<JsonValue, AppError> {
    decide_draft_with_send_state(conn, org_id, user_id, draft_id, decision, false).await
}

pub async fn decide_draft_after_send(
    conn: &Connection,
    org_id: i64,
    user_id: i64,
    draft_id: i64,
) -> Result<JsonValue, AppError> {
    decide_draft_with_send_state(conn, org_id, user_id, draft_id, "approved", true).await
}

async fn decide_draft_with_send_state(
    conn: &Connection,
    org_id: i64,
    user_id: i64,
    draft_id: i64,
    decision: &str,
    after_send: bool,
) -> Result<JsonValue, AppError> {
    let mut rows = conn
        .query(
            "SELECT id, status FROM notification_drafts WHERE org_id = ? AND id = ?",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(draft_id)],
        )
        .await?;

    let (id, status) = if let Some(r) = rows.next().await? {
        (
            r.get_value(0)?.as_integer().copied().unwrap_or(0),
            r.get_value(1)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default(),
        )
    } else {
        return Err(AppError::CustomNotFound(
            "Notification draft not found".to_string(),
        ));
    };

    if status != "pending" {
        return Err(AppError::Conflict(
            "Draft has already been decided".to_string(),
        ));
    }

    drop(rows);
    let changed = conn.execute(
        "UPDATE notification_drafts SET status = ?, decided_by_user_id = ?, decided_at = datetime('now') \
         WHERE org_id = ? AND id = ? AND status = 'pending' AND ((? = 1 AND send_state = 'sent') OR (? = 0 AND send_state IS NULL))",
        [
            LibsqlValue::Text(decision.to_string()),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(draft_id),
            LibsqlValue::Integer(i64::from(after_send)),
            LibsqlValue::Integer(i64::from(after_send)),
        ],
    )
    .await?;
    if changed != 1 {
        return Err(AppError::Conflict("This draft was decided or its email delivery needs review.".into()));
    }

    let event_payload = json!({
        "draft_id": id,
        "decision": decision
    });

    emit_event_full(
        conn,
        Some(org_id),
        "notification_draft.decided",
        Some("notification_drafts"),
        Some(id),
        Some(&event_payload),
        Some(user_id),
    )
    .await?;

    let mut updated_rows = conn
        .query(
            "SELECT * FROM notification_drafts WHERE org_id = ? AND id = ?",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(draft_id)],
        )
        .await?;

    let updated = updated_rows
        .next()
        .await?
        .ok_or_else(|| AppError::CustomNotFound("Notification draft not found".to_string()))?;

    row_to_json(&updated)
}
