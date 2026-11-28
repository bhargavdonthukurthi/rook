use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};
use uuid::Uuid;

use crate::db::events::emit_event_full;
use crate::error::AppError;

pub const MAX_TEMPLATES_PER_ORG: usize = 100;
pub const MAX_VERSIONS_PER_TEMPLATE: usize = 50;
pub const SCHEMA_MAX_BYTES: usize = 64 * 1024;
pub const NAME_MAX: usize = 60;

pub const NAME_TAKEN: &str = "A template with this name already exists";
pub const LIMIT_REACHED: &str = "You can keep up to 100 templates. Delete one to add another.";
pub const STALE: &str = "This template was changed elsewhere; reload it and try again";
pub const KIND_MISMATCH: &str = "This template is for the other document type";
#[allow(dead_code)]
pub const NOT_FOUND: &str = "Resource not found";
pub const CLIENT_KINDS: [&str; 4] = ["quote", "invoice", "letter", "receipt"];

fn deserialize_optional_nullable<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentTemplateCreatePayload {
    pub id: Option<String>,
    pub kind: String,
    pub name: String,
    #[serde(alias = "schema")]
    pub schema_: JsonValue,
    pub pdf_layout: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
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
    #[serde(default, deserialize_with = "deserialize_optional_nullable")]
    pub category: Option<Option<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentTemplateDefaultPayload {
    pub template_id: Option<String>,
    pub category: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentTemplateRestorePayload {
    pub version: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClientTemplateDefaultPayload {
    pub kind: String,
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
        "category": row.get("category"),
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

    let normalized_category = payload
        .category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    if payload.is_default {
        conn.execute(
            "UPDATE document_templates SET is_default = 0 WHERE org_id = ? AND kind = ? AND COALESCE(category, '') = ? AND is_default = 1",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(payload.kind.clone()),
                LibsqlValue::Text(normalized_category.clone().unwrap_or_default()),
            ],
        )
        .await?;
    }

    let size_bytes = schema_str.len() as i64;
    conn.execute(
        "INSERT INTO document_templates (org_id, id, kind, name, schema_json, pdf_layout, category, is_default, version) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(template_id.clone()),
            LibsqlValue::Text(payload.kind.clone()),
            LibsqlValue::Text(trimmed_name.to_string()),
            LibsqlValue::Text(schema_str.clone()),
            payload
                .pdf_layout
                .as_ref()
                .map(|p| LibsqlValue::Text(p.clone()))
                .unwrap_or(LibsqlValue::Null),
            normalized_category
                .as_ref()
                .map(|c| LibsqlValue::Text(c.clone()))
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(if payload.is_default { 1 } else { 0 }),
        ],
    )
    .await?;

    let _ = conn.execute(
        r#"INSERT INTO document_template_versions (
            org_id, template_id, version_number, name, schema_json, legacy_json, pdf_layout, size_bytes, created_by_user_id, created_at
        ) VALUES (?, ?, 1, ?, ?, NULL, ?, ?, ?, datetime('now'))"#,
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(template_id.clone()),
            LibsqlValue::Text(trimmed_name.to_string()),
            LibsqlValue::Text(schema_str),
            payload
                .pdf_layout
                .as_ref()
                .map(|p| LibsqlValue::Text(p.clone()))
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(size_bytes),
            user_id.map(LibsqlValue::Integer).unwrap_or(LibsqlValue::Null),
        ],
    ).await;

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

    if let Some(ref cat_opt) = payload.category {
        let next_cat = cat_opt
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        let prev_cat = current
            .get("category")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        sets.push("category = ?".to_string());
        args.push(
            next_cat
                .as_ref()
                .map(|c| LibsqlValue::Text(c.clone()))
                .unwrap_or(LibsqlValue::Null),
        );
        if next_cat != prev_cat {
            sets.push("is_default = 0".to_string());
        }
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

    let new_ver = payload.version + 1;
    let schema_text = payload
        .schema_
        .as_ref()
        .map(|s| serde_json::to_string(s).unwrap_or_else(|_| "{}".to_string()))
        .unwrap_or_else(|| {
            current
                .get("schema")
                .map(|s| serde_json::to_string(s).unwrap_or_else(|_| "{}".to_string()))
                .unwrap_or_else(|| "{}".to_string())
        });
    let size_bytes = schema_text.len() as i64;
    let _ = conn
        .execute(
            r#"INSERT INTO document_template_versions (
                org_id, template_id, version_number, name, schema_json, legacy_json, pdf_layout, size_bytes, created_by_user_id, created_at
            ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, datetime('now'))"#,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(template_id.to_string()),
                LibsqlValue::Integer(new_ver),
                LibsqlValue::Text(target_name.to_string()),
                LibsqlValue::Text(schema_text),
                payload
                    .pdf_layout
                    .as_ref()
                    .map(|p| LibsqlValue::Text(p.clone()))
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Integer(size_bytes),
                user_id.map(LibsqlValue::Integer).unwrap_or(LibsqlValue::Null),
            ],
        )
        .await;

    let _ = conn
        .execute(
            r#"DELETE FROM document_template_versions
               WHERE org_id = ? AND template_id = ? AND version_number NOT IN (
                   SELECT version_number FROM document_template_versions
                   WHERE org_id = ? AND template_id = ?
                   ORDER BY version_number DESC LIMIT 50
               )"#,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(template_id.to_string()),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(template_id.to_string()),
            ],
        )
        .await;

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

    let _ = conn
        .execute(
            "DELETE FROM document_template_versions WHERE org_id = ? AND template_id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(template_id.to_string()),
            ],
        )
        .await;

    let _ = conn
        .execute(
            "DELETE FROM client_template_defaults WHERE org_id = ? AND template_id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(template_id.to_string()),
            ],
        )
        .await;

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
    category: Option<&str>,
) -> Result<JsonValue, AppError> {
    let mut target_category = category
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    if let Some(tid) = template_id {
        let current = get_template(conn, org_id, tid).await?;
        let cur_kind = current.get("kind").and_then(|s| s.as_str()).unwrap_or("");
        if cur_kind != kind {
            return Err(AppError::UnprocessableEntity(KIND_MISMATCH.to_string()));
        }
        target_category = current
            .get("category")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
    }

    conn.execute(
        "UPDATE document_templates SET is_default = 0 WHERE org_id = ? AND kind = ? AND COALESCE(category, '') = ? AND is_default = 1",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(kind.to_string()),
            LibsqlValue::Text(target_category.clone().unwrap_or_default()),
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
        "template_id": template_id,
        "category": target_category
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

pub async fn usage_counts(conn: &Connection, org_id: i64) -> Result<JsonValue, AppError> {
    let mut rows = conn
        .query(
            r#"SELECT t.id AS template_id, COUNT(*) AS n FROM documents d
               JOIN document_templates t ON t.org_id = d.org_id
               AND t.id = (CASE WHEN json_valid(d.meta_json) THEN json_extract(d.meta_json, '$.template_ref') END)
               WHERE d.org_id = ? GROUP BY t.id"#,
            [LibsqlValue::Integer(org_id)],
        )
        .await?;

    let mut map = serde_json::Map::new();
    while let Some(r) = rows.next().await? {
        let tid = r
            .get_value(0)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let count = r.get_value(1)?.as_integer().copied().unwrap_or(0);
        map.insert(tid, json!(count));
    }
    Ok(json!({ "data": map }))
}

pub async fn list_versions(
    conn: &Connection,
    org_id: i64,
    template_id: &str,
) -> Result<JsonValue, AppError> {
    let _ = get_template(conn, org_id, template_id).await?;
    let mut rows = conn
        .query(
            r#"SELECT version_number, name, pdf_layout, size_bytes, created_at, created_by_user_id
               FROM document_template_versions
               WHERE org_id = ? AND template_id = ?
               ORDER BY version_number DESC LIMIT 50"#,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(template_id.to_string()),
            ],
        )
        .await?;

    let mut data = Vec::new();
    while let Some(r) = rows.next().await? {
        let version_number = r.get_value(0)?.as_integer().copied().unwrap_or(1);
        let name = r
            .get_value(1)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let pdf_layout = r.get_value(2)?.as_text().map(|s| s.to_string());
        let size_bytes = r.get_value(3)?.as_integer().copied().unwrap_or(0);
        let created_at = r.get_value(4)?.as_text().map(|s| s.to_string());
        let created_by_user_id = r.get_value(5)?.as_integer().copied();

        data.push(json!({
            "version": version_number,
            "name": name,
            "pdf_layout": pdf_layout,
            "size_bytes": size_bytes,
            "created_at": created_at,
            "created_by_user_id": created_by_user_id,
        }));
    }
    let total = data.len();
    Ok(json!({ "data": data, "total": total }))
}

pub async fn get_version(
    conn: &Connection,
    org_id: i64,
    template_id: &str,
    version: i64,
) -> Result<JsonValue, AppError> {
    let mut rows = conn
        .query(
            r#"SELECT t.id, t.kind, t.category, t.is_default, t.version AS current_version, t.created_at AS template_created_at,
                      v.name, v.schema_json, v.legacy_json, v.pdf_layout, v.version_number, v.created_at AS saved_at
               FROM document_templates t
               JOIN document_template_versions v ON v.org_id = t.org_id AND v.template_id = t.id
               WHERE t.org_id = ? AND t.id = ? AND v.version_number = ?"#,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(template_id.to_string()),
                LibsqlValue::Integer(version),
            ],
        )
        .await?;

    let row = rows
        .next()
        .await?
        .ok_or_else(|| AppError::ResourceNotFound)?;
    let mut json_row = crate::db::row::row_to_json(&row)?;
    let current_version = json_row
        .get("current_version")
        .and_then(|v| v.as_i64())
        .unwrap_or(1);
    let version_num = json_row
        .get("version_number")
        .and_then(|v| v.as_i64())
        .unwrap_or(version);

    if let Some(map) = json_row.as_object_mut() {
        map.insert("version".to_string(), json!(version_num));
        if let Some(tca) = map.remove("template_created_at") {
            map.insert("created_at".to_string(), tca);
        }
        if let Some(sa) = map.remove("saved_at") {
            map.insert("updated_at".to_string(), sa);
        }
    }

    let mut shaped = shape_template(&json_row);
    if let Some(m) = shaped.as_object_mut() {
        m.insert(
            "is_current".to_string(),
            json!(version_num == current_version),
        );
    }
    Ok(shaped)
}

pub async fn restore_version(
    conn: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    template_id: &str,
    version: i64,
    expected_current_version: i64,
) -> Result<JsonValue, AppError> {
    let current = get_template(conn, org_id, template_id).await?;
    let cur_ver = current.get("version").and_then(|v| v.as_i64()).unwrap_or(1);
    if cur_ver != expected_current_version {
        return Err(AppError::Conflict(STALE.to_string()));
    }

    let mut v_rows = conn
        .query(
            "SELECT * FROM document_template_versions WHERE org_id = ? AND template_id = ? AND version_number = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(template_id.to_string()),
                LibsqlValue::Integer(version),
            ],
        )
        .await?;

    let v_row = v_rows
        .next()
        .await?
        .ok_or_else(|| AppError::ResourceNotFound)?;
    let v_json = crate::db::row::row_to_json(&v_row)?;

    let target_name = v_json.get("name").and_then(|s| s.as_str()).unwrap_or("");
    let target_schema = v_json
        .get("schema_json")
        .and_then(|s| s.as_str())
        .unwrap_or("{}");
    let target_legacy = v_json.get("legacy_json").and_then(|s| s.as_str());
    let target_pdf = v_json.get("pdf_layout").and_then(|s| s.as_str());
    let kind = current.get("kind").and_then(|s| s.as_str()).unwrap_or("");

    let cur_name = current.get("name").and_then(|s| s.as_str()).unwrap_or("");
    if !target_name.eq_ignore_ascii_case(cur_name) {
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

    let new_ver = cur_ver + 1;
    let rows_affected = conn
        .execute(
            r#"UPDATE document_templates SET
                name = ?, schema_json = ?, legacy_json = ?, pdf_layout = ?, version = ?, updated_at = datetime('now')
               WHERE org_id = ? AND id = ? AND version = ?"#,
            [
                LibsqlValue::Text(target_name.to_string()),
                LibsqlValue::Text(target_schema.to_string()),
                target_legacy
                    .map(|s| LibsqlValue::Text(s.to_string()))
                    .unwrap_or(LibsqlValue::Null),
                target_pdf
                    .map(|s| LibsqlValue::Text(s.to_string()))
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Integer(new_ver),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(template_id.to_string()),
                LibsqlValue::Integer(cur_ver),
            ],
        )
        .await?;

    if rows_affected == 0 {
        return Err(AppError::Conflict(STALE.to_string()));
    }

    let size_bytes = target_schema.len() as i64;
    let _ = conn
        .execute(
            r#"INSERT INTO document_template_versions (
                org_id, template_id, version_number, name, schema_json, legacy_json, pdf_layout, size_bytes, created_by_user_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))"#,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(template_id.to_string()),
                LibsqlValue::Integer(new_ver),
                LibsqlValue::Text(target_name.to_string()),
                LibsqlValue::Text(target_schema.to_string()),
                target_legacy
                    .map(|s| LibsqlValue::Text(s.to_string()))
                    .unwrap_or(LibsqlValue::Null),
                target_pdf
                    .map(|s| LibsqlValue::Text(s.to_string()))
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Integer(size_bytes),
                user_id.map(LibsqlValue::Integer).unwrap_or(LibsqlValue::Null),
            ],
        )
        .await;

    let event_payload = json!({
        "template_id": template_id,
        "name": target_name,
        "kind": kind,
        "restored_from_version": version
    });

    emit_event_full(
        conn,
        Some(org_id),
        "document_template.restored",
        Some("document_templates"),
        None,
        Some(&event_payload),
        user_id,
    )
    .await?;

    get_template(conn, org_id, template_id).await
}

pub async fn get_client_defaults(
    conn: &Connection,
    org_id: i64,
    client_id: i64,
) -> Result<JsonValue, AppError> {
    let mut check = conn
        .query(
            "SELECT id FROM clients WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(client_id),
            ],
        )
        .await?;
    if check.next().await?.is_none() {
        return Err(AppError::ResourceNotFound);
    }

    let mut rows = conn
        .query(
            r#"SELECT d.kind AS kind, d.template_id AS template_id
               FROM client_template_defaults d
               JOIN document_templates t ON t.org_id = d.org_id AND t.id = d.template_id AND t.kind = d.kind
               WHERE d.org_id = ? AND d.client_id = ?"#,
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(client_id)],
        )
        .await?;

    let mut defaults = json!({
        "quote": JsonValue::Null,
        "invoice": JsonValue::Null,
        "letter": JsonValue::Null
    });

    if let Some(map) = defaults.as_object_mut() {
        while let Some(r) = rows.next().await? {
            let kind = r
                .get_value(0)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let tid = r.get_value(1)?.as_text().map(|s| s.to_string());
            if let Some(val) = tid {
                map.insert(kind, json!(val));
            }
        }
    }

    Ok(json!({ "defaults": defaults }))
}

pub async fn set_client_default(
    conn: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    client_id: i64,
    kind: &str,
    template_id: Option<&str>,
) -> Result<JsonValue, AppError> {
    if !CLIENT_KINDS.contains(&kind) {
        return Err(AppError::UnprocessableEntity(format!(
            "kind must be one of: {}",
            CLIENT_KINDS.join(", ")
        )));
    }

    let mut check = conn
        .query(
            "SELECT id FROM clients WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(client_id),
            ],
        )
        .await?;
    if check.next().await?.is_none() {
        return Err(AppError::ResourceNotFound);
    }

    if let Some(tid) = template_id {
        let current = get_template(conn, org_id, tid).await?;
        let cur_kind = current.get("kind").and_then(|s| s.as_str()).unwrap_or("");
        if cur_kind != kind {
            return Err(AppError::UnprocessableEntity(KIND_MISMATCH.to_string()));
        }

        conn.execute(
            r#"INSERT OR REPLACE INTO client_template_defaults (org_id, client_id, kind, template_id, updated_at)
               VALUES (?, ?, ?, ?, datetime('now'))"#,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(client_id),
                LibsqlValue::Text(kind.to_string()),
                LibsqlValue::Text(tid.to_string()),
            ],
        )
        .await?;
    } else {
        conn.execute(
            "DELETE FROM client_template_defaults WHERE org_id = ? AND client_id = ? AND kind = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(client_id),
                LibsqlValue::Text(kind.to_string()),
            ],
        )
        .await?;
    }

    let event_payload = json!({
        "client_id": client_id,
        "kind": kind,
        "template_id": template_id
    });

    emit_event_full(
        conn,
        Some(org_id),
        "client.template_default_set",
        Some("clients"),
        Some(client_id),
        Some(&event_payload),
        user_id,
    )
    .await?;

    get_client_defaults(conn, org_id, client_id).await
}
