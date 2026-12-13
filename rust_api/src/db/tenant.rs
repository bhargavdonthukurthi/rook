use chrono::{Duration, Utc};
use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Value as JsonValue, json};

use crate::db::events::emit_event_full;
use crate::db::row::row_to_json;
use crate::error::AppError;

pub async fn export_org(
    conn: &Connection,
    org_id: i64,
    include_files: bool,
    user_id: Option<i64>,
) -> Result<JsonValue, AppError> {
    let mut org_rows = conn
        .query(
            "SELECT * FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;

    let org = org_rows.next().await?.ok_or_else(|| AppError::NotFound)?;

    let mut data = serde_json::Map::new();
    let mut organization = row_to_json(&org)?;
    crate::db::organizations::public_org_fields(&mut organization);
    data.insert("organization".to_string(), organization);

    let tables = [
        "org_modules",
        "clients",
        "projects",
        "documents",
        "invoice_payments",
        "payment_reversals",
        "letters",
        "tax_rates",
        "items",
        "stock_movements",
        "account_entries",
        "goods_ledger_entries",
        "notification_drafts",
        "attachments",
        "api_keys",
        "events",
        "price_lists",
        "price_list_items",
        "day_closes",
        "document_templates",
        "employees",
    ];

    let mut row_counts = serde_json::Map::new();

    for table in tables {
        let sql = format!("SELECT * FROM {} WHERE org_id = ? ORDER BY id", table);
        let mut rows = match conn.query(&sql, [LibsqlValue::Integer(org_id)]).await {
            Ok(r) => r,
            Err(_) => continue,
        };

        let mut list = Vec::new();
        while let Some(r) = rows.next().await? {
            let mut j_row = row_to_json(&r)?;
            if table == "api_keys" {
                if let Some(obj) = j_row.as_object_mut() {
                    obj.remove("key_hash");
                }
            }
            list.push(j_row);
        }
        row_counts.insert(table.to_string(), json!(list.len()));
        data.insert(table.to_string(), json!(list));
    }

    // Project milestones & expenses
    let pm_rows = conn
        .query(
            "SELECT t.* FROM project_milestones t JOIN projects p ON p.id = t.project_id WHERE p.org_id = ? ORDER BY t.id",
            [LibsqlValue::Integer(org_id)],
        )
        .await;
    if let Ok(mut r_iter) = pm_rows {
        let mut list = Vec::new();
        while let Some(r) = r_iter.next().await? {
            list.push(row_to_json(&r)?);
        }
        row_counts.insert("project_milestones".to_string(), json!(list.len()));
        data.insert("project_milestones".to_string(), json!(list));
    }

    let pe_rows = conn
        .query(
            "SELECT t.* FROM project_expenses t JOIN projects p ON p.id = t.project_id WHERE p.org_id = ? ORDER BY t.id",
            [LibsqlValue::Integer(org_id)],
        )
        .await;
    if let Ok(mut r_iter) = pe_rows {
        let mut list = Vec::new();
        while let Some(r) = r_iter.next().await? {
            list.push(row_to_json(&r)?);
        }
        row_counts.insert("project_expenses".to_string(), json!(list.len()));
        data.insert("project_expenses".to_string(), json!(list));
    }

    // Org members
    let mut mem_rows = conn
        .query(
            "SELECT m.user_id, m.role, m.joined_at, u.username, u.email, u.display_name \
             FROM org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? ORDER BY m.id",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;

    let mut members = Vec::new();
    while let Some(r) = mem_rows.next().await? {
        members.push(row_to_json(&r)?);
    }
    row_counts.insert("members".to_string(), json!(members.len()));
    data.insert("members".to_string(), json!(members));

    let now_str = Utc::now().to_rfc3339();

    let event_payload = json!({
        "rows": row_counts,
        "include_files": include_files
    });

    emit_event_full(
        conn,
        Some(org_id),
        "org.exported",
        Some("orgs"),
        Some(org_id),
        Some(&event_payload),
        user_id,
    )
    .await?;

    let mut envelope = serde_json::Map::new();
    envelope.insert("format".to_string(), json!("rook-org-export-v1"));
    envelope.insert("exported_at".to_string(), json!(now_str));
    envelope.insert("row_counts".to_string(), json!(row_counts));
    for (k, v) in data {
        envelope.insert(k, v);
    }

    Ok(JsonValue::Object(envelope))
}

pub async fn request_deletion(
    conn: &Connection,
    org_id: i64,
    user_id: i64,
    confirm_slug: &str,
    grace_days: i64,
) -> Result<JsonValue, AppError> {
    let mut rows = conn
        .query(
            "SELECT id, slug, status FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;

    let (slug, status) = if let Some(r) = rows.next().await? {
        (
            r.get_value(1)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default(),
            r.get_value(2)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default(),
        )
    } else {
        return Err(AppError::NotFound);
    };

    if status != "active" {
        return Err(AppError::NotFound);
    }

    if confirm_slug.trim().to_lowercase() != slug.to_lowercase() {
        return Err(AppError::UnprocessableEntity(
            "Type the organization's slug to confirm deletion".to_string(),
        ));
    }

    let now = Utc::now();
    let purge_after = (now + Duration::days(grace_days)).to_rfc3339();

    conn.execute(
        "UPDATE orgs SET status = 'pending_deletion', deletion_requested_at = datetime('now'), \
         deletion_requested_by = ?, updated_at = datetime('now') WHERE id = ?",
        [LibsqlValue::Integer(user_id), LibsqlValue::Integer(org_id)],
    )
    .await?;

    conn.execute(
        "UPDATE api_keys SET revoked_at = datetime('now') WHERE org_id = ? AND revoked_at IS NULL",
        [LibsqlValue::Integer(org_id)],
    )
    .await?;

    let event_payload = json!({
        "purge_after": purge_after,
        "grace_days": grace_days
    });

    emit_event_full(
        conn,
        Some(org_id),
        "org.deletion_requested",
        Some("orgs"),
        Some(org_id),
        Some(&event_payload),
        Some(user_id),
    )
    .await?;

    Ok(json!({
        "status": "pending_deletion",
        "org_id": org_id,
        "purge_after": purge_after
    }))
}

pub async fn list_pending_deletion(
    conn: &Connection,
    user_id: i64,
    is_super_admin: bool,
    grace_days: i64,
) -> Result<Vec<JsonValue>, AppError> {
    let mut rows = if is_super_admin {
        conn.query(
            "SELECT id, slug, name, deletion_requested_at FROM orgs WHERE status = 'pending_deletion' ORDER BY id",
            (),
        )
        .await?
    } else {
        conn.query(
            "SELECT o.id, o.slug, o.name, o.deletion_requested_at FROM orgs o \
             JOIN org_members m ON m.org_id = o.id \
             WHERE o.status = 'pending_deletion' AND m.user_id = ? AND m.role = 'owner' ORDER BY o.id",
            [LibsqlValue::Integer(user_id)],
        )
        .await?
    };

    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        let mut row_j = row_to_json(&r)?;
        let del_req = row_j.get("deletion_requested_at").and_then(|s| s.as_str());
        let purge_after = del_req.and_then(|s| {
            let trimmed = s.trim();
            let parsed = chrono::DateTime::parse_from_rfc3339(trimmed)
                .map(|dt| dt.with_timezone(&Utc))
                .ok()
                .or_else(|| {
                    chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S")
                        .ok()
                        .map(|ndt| ndt.and_utc())
                });
            parsed.map(|dt| (dt + Duration::days(grace_days)).to_rfc3339())
        });
        if let Some(obj) = row_j.as_object_mut() {
            obj.insert("purge_after".to_string(), json!(purge_after));
        }
        out.push(row_j);
    }
    Ok(out)
}

pub async fn restore_org(
    conn: &Connection,
    user_id: i64,
    is_super_admin: bool,
    deleted_org_id: i64,
) -> Result<JsonValue, AppError> {
    let pending = list_pending_deletion(conn, user_id, is_super_admin, 0).await?;
    let is_allowed = pending
        .iter()
        .any(|p| p.get("id").and_then(|v| v.as_i64()) == Some(deleted_org_id));

    if !is_allowed {
        return Err(AppError::NotFound);
    }

    let updated = conn.execute(
        "UPDATE orgs SET status = 'active', deletion_requested_at = NULL, \
         deletion_requested_by = NULL, updated_at = datetime('now') WHERE id = ? AND status = 'pending_deletion' AND purge_started_at IS NULL",
        [LibsqlValue::Integer(deleted_org_id)],
    )
    .await?;
    if updated == 0 {
        return Err(AppError::Conflict(
            "Organization purge has already started".to_string(),
        ));
    }

    emit_event_full(
        conn,
        Some(deleted_org_id),
        "org.deletion_cancelled",
        Some("orgs"),
        Some(deleted_org_id),
        None,
        Some(user_id),
    )
    .await?;

    Ok(json!({
        "status": "active",
        "org_id": deleted_org_id
    }))
}
