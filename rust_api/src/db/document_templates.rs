use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};
use uuid::Uuid;

use crate::db::events::emit_event_full;
use crate::error::AppError;

pub const MAX_TEMPLATES_PER_ORG: usize = 100;
pub const SCHEMA_MAX_BYTES: usize = 64 * 1024;
pub const NAME_MAX: usize = 60;

pub const NAME_TAKEN: &str = "A template with this name already exists";
pub const LIMIT_REACHED: &str = "You can keep up to 100 templates. Delete one to add another.";
pub const STALE: &str = "This template was changed elsewhere; reload it and try again";
#[allow(dead_code)]
pub const NOT_FOUND: &str = "Resource not found";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentTemplateCreatePayload {
    pub id: Option<String>,
    pub kind: String,
    pub name: String,
    #[serde(alias = "schema")]
    pub schema_: JsonValue,
    pub pdf_layout: Option<String>,
    #[serde(default)]
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentTemplateUpdatePayload {
    pub version: i64,
    pub name: Option<String>,
    #[serde(alias = "schema")]
    pub schema_: Option<JsonValue>,
    pub pdf_layout: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentTemplateDefaultPayload {
    pub template_id: Option<String>,
}

fn shape_template(row: &JsonValue) -> JsonValue {
    let schema = row.get("schema_json").and_then(|v| {
        if v.is_object() {
            Some(v.clone())
        } else if let Some(s) = v.as_str() {
            serde_json::from_str(s).ok()
        } else {
            None
        }
    });

    let legacy = row.get("legacy_json").and_then(|v| {
        if v.is_object() {
            Some(v.clone())
        } else if let Some(s) = v.as_str() {
            serde_json::from_str(s).ok()
        } else {
            None
        }
    });

    json!({
        "id": row.get("id").and_then(|v| v.as_str()).unwrap_or(""),
        "kind": row.get("kind").and_then(|s| s.as_str()).unwrap_or(""),
        "name": row.get("name").and_then(|s| s.as_str()).unwrap_or(""),
        "schema": schema.unwrap_or_else(|| json!({})),
        "legacy": legacy,
        "pdf_layout": row.get("pdf_layout"),
        "is_default": row.get("is_default").and_then(|v| v.as_i64()).unwrap_or(0) != 0,
        "version": row.get("version").and_then(|v| v.as_i64()).unwrap_or(1),
        "created_at": row.get("created_at"),
        "updated_at": row.get("updated_at")
    })
}

pub async fn list_templates(conn: &Connection, org_id: i64) -> Result<JsonValue, AppError> {
    let mut rows = conn
        .query(
            "SELECT * FROM document_templates WHERE org_id = ? ORDER BY kind, name COLLATE NOCASE, id LIMIT ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(MAX_TEMPLATES_PER_ORG as i64),
            ],
        )
        .await?;

    let mut data = Vec::new();
    while let Some(r) = rows.next().await? {
        let json_row = crate::db::row::row_to_json(&r)?;
        data.push(shape_template(&json_row));
    }

    let count = data.len();
    Ok(json!({
        "data": data,
        "total": count,
        "limit": MAX_TEMPLATES_PER_ORG,
        "offset": 0
    }))
}

pub async fn get_template(
    conn: &Connection,
    org_id: i64,
    template_id: &str,
) -> Result<JsonValue, AppError> {
    let mut rows = conn
        .query(
            "SELECT * FROM document_templates WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(template_id.to_string()),
            ],
        )
        .await?;

    let row = rows
        .next()
        .await?
        .ok_or_else(|| AppError::ResourceNotFound)?;

    let json_row = crate::db::row::row_to_json(&row)?;
    Ok(shape_template(&json_row))
}

pub async fn create_template(
    conn: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    payload: DocumentTemplateCreatePayload,
) -> Result<JsonValue, AppError> {
    let count_rows = conn
        .query(
            "SELECT COUNT(*) FROM document_templates WHERE org_id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let mut count_iter = count_rows;
    let count = if let Some(r) = count_iter.next().await? {
        r.get_value(0)?.as_integer().copied().unwrap_or(0)
    } else {
        0
    };

    if count as usize >= MAX_TEMPLATES_PER_ORG {
        return Err(AppError::Conflict(LIMIT_REACHED.to_string()));
    }

    let trimmed_name = payload.name.trim();
    if trimmed_name.is_empty() || trimmed_name.len() > NAME_MAX {
        return Err(AppError::UnprocessableEntity(format!(
            "name must be 1-{} characters",
            NAME_MAX
        )));
    }

    let schema_str = serde_json::to_string(&payload.schema_).unwrap_or_else(|_| "{}".to_string());
    if schema_str.len() > SCHEMA_MAX_BYTES {
        return Err(AppError::UnprocessableEntity(format!(
            "schema must be at most {} bytes",
            SCHEMA_MAX_BYTES
        )));
    }

    // Name uniqueness check
    let mut name_check = conn
        .query(
            "SELECT id FROM document_templates WHERE org_id = ? AND kind = ? AND name = ? COLLATE NOCASE",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(payload.kind.clone()),
                LibsqlValue::Text(trimmed_name.to_string()),
            ],
        )
        .await?;
    if name_check.next().await?.is_some() {
        return Err(AppError::Conflict(NAME_TAKEN.to_string()));
    }

    let template_id = payload
        .id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| Uuid::new_v4().to_string());

    if payload.is_default {
        conn.execute(
            "UPDATE document_templates SET is_default = 0 WHERE org_id = ? AND kind = ? AND is_default = 1",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(payload.kind.clone()),
            ],
        )
        .await?;
    }

    let stmt = conn
        .prepare(
            "INSERT INTO document_templates (org_id, id, kind, name, schema_json, pdf_layout, is_default, version) \
             VALUES (?, ?, ?, ?, ?, ?, ?, 1)",
        )
        .await?;

    stmt.query([
        LibsqlValue::Integer(org_id),
        LibsqlValue::Text(template_id.clone()),
        LibsqlValue::Text(payload.kind.clone()),
        LibsqlValue::Text(trimmed_name.to_string()),
        LibsqlValue::Text(schema_str),
        payload
            .pdf_layout
            .map(LibsqlValue::Text)
            .unwrap_or(LibsqlValue::Null),
        LibsqlValue::Integer(if payload.is_default { 1 } else { 0 }),
    ])
    .await?;

    let event_payload = json!({
        "template_id": template_id,
        "name": trimmed_name,
        "kind": payload.kind
    });

    emit_event_full(
        conn,
        Some(org_id),
        "document_template.created",
        Some("document_templates"),
        None,
        Some(&event_payload),
        user_id,
    )
    .await?;

    get_template(conn, org_id, &template_id).await
}

pub async fn update_template(
    conn: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    template_id: &str,
    payload: DocumentTemplateUpdatePayload,
) -> Result<JsonValue, AppError> {
    let current = get_template(conn, org_id, template_id).await?;
    let cur_version = current.get("version").and_then(|v| v.as_i64()).unwrap_or(1);

    if cur_version != payload.version {
        return Err(AppError::Conflict(STALE.to_string()));
    }

    let kind = current.get("kind").and_then(|s| s.as_str()).unwrap_or("");
    let cur_name = current.get("name").and_then(|s| s.as_str()).unwrap_or("");
    let target_name = payload.name.as_deref().unwrap_or(cur_name).trim();

    if target_name.is_empty() || target_name.len() > NAME_MAX {
        return Err(AppError::UnprocessableEntity(format!(
            "name must be 1-{} characters",
            NAME_MAX
        )));
    }

    if target_name.to_lowercase() != cur_name.to_lowercase() {
        let mut name_check = conn
            .query(
                "SELECT id FROM document_templates WHERE org_id = ? AND kind = ? AND name = ? COLLATE NOCASE AND id <> ?",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Text(kind.to_string()),
                    LibsqlValue::Text(target_name.to_string()),
                    LibsqlValue::Text(template_id.to_string()),
                ],
            )
            .await?;
        if name_check.next().await?.is_some() {
            return Err(AppError::Conflict(NAME_TAKEN.to_string()));
        }
    }

    let mut sets = vec![
        "name = ?".to_string(),
        "version = version + 1".to_string(),
        "updated_at = datetime('now')".to_string(),
    ];
    let mut args = vec![LibsqlValue::Text(target_name.to_string())];

    if let Some(ref schema) = payload.schema_ {
        let schema_str = serde_json::to_string(schema).unwrap_or_else(|_| "{}".to_string());
        if schema_str.len() > SCHEMA_MAX_BYTES {
            return Err(AppError::UnprocessableEntity(format!(
                "schema must be at most {} bytes",
                SCHEMA_MAX_BYTES
            )));
        }
        sets.push("schema_json = ?".to_string());
        sets.push("legacy_json = NULL".to_string());
        args.push(LibsqlValue::Text(schema_str));
    }

    if let Some(ref pdf) = payload.pdf_layout {
        sets.push("pdf_layout = ?".to_string());
        args.push(LibsqlValue::Text(pdf.clone()));
    }

    args.push(LibsqlValue::Integer(org_id));
    args.push(LibsqlValue::Text(template_id.to_string()));
    args.push(LibsqlValue::Integer(payload.version));

    let update_sql = format!(
        "UPDATE document_templates SET {} WHERE org_id = ? AND id = ? AND version = ?",
        sets.join(", ")
    );

    let rows_affected = conn.execute(&update_sql, args).await?;
    if rows_affected == 0 {
        return Err(AppError::Conflict(STALE.to_string()));
    }

    let event_payload = json!({
        "template_id": template_id,
        "name": target_name,
        "kind": kind
    });

    emit_event_full(
        conn,
        Some(org_id),
        "document_template.updated",
        Some("document_templates"),
        None,
        Some(&event_payload),
        user_id,
    )
    .await?;

    get_template(conn, org_id, template_id).await
}

pub async fn delete_template(
    conn: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    template_id: &str,
) -> Result<(), AppError> {
    let current = get_template(conn, org_id, template_id).await?;
    let kind = current.get("kind").and_then(|s| s.as_str()).unwrap_or("");
    let name = current.get("name").and_then(|s| s.as_str()).unwrap_or("");

    conn.execute(
        "DELETE FROM document_templates WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(template_id.to_string()),
        ],
    )
    .await?;

    let event_payload = json!({
        "template_id": template_id,
        "name": name,
        "kind": kind
    });

    emit_event_full(
        conn,
        Some(org_id),
        "document_template.deleted",
        Some("document_templates"),
        None,
        Some(&event_payload),
        user_id,
    )
    .await?;

    Ok(())
}

pub async fn set_default(
    conn: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    kind: &str,
    template_id: Option<&str>,
) -> Result<JsonValue, AppError> {
    if let Some(tid) = template_id {
        let current = get_template(conn, org_id, tid).await?;
        let cur_kind = current.get("kind").and_then(|s| s.as_str()).unwrap_or("");
        if cur_kind != kind {
            return Err(AppError::UnprocessableEntity(
                "This template is for the other document type".to_string(),
            ));
        }
    }

    conn.execute(
        "UPDATE document_templates SET is_default = 0 WHERE org_id = ? AND kind = ? AND is_default = 1",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(kind.to_string()),
        ],
    )
    .await?;

    if let Some(tid) = template_id {
        conn.execute(
            "UPDATE document_templates SET is_default = 1 WHERE org_id = ? AND id = ? AND kind = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(tid.to_string()),
                LibsqlValue::Text(kind.to_string()),
            ],
        )
        .await?;
    }

    let event_payload = json!({
        "kind": kind,
        "template_id": template_id
    });

    emit_event_full(
        conn,
        Some(org_id),
        "document_template.default_changed",
        Some("document_templates"),
        None,
        Some(&event_payload),
        user_id,
    )
    .await?;

    list_templates(conn, org_id).await
}
