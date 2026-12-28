use chrono::NaiveDate;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::error::AppError;

pub const ALLOWED_ENTITY_TYPES: &[&str] = &["project"];
pub const ALLOWED_FIELD_TYPES: &[&str] = &["text", "number", "date", "select", "boolean"];

#[derive(Debug, Clone, Serialize)]
pub struct CustomFieldDefinition {
    pub id: i64,
    pub org_id: i64,
    pub entity_type: String,
    pub field_key: String,
    pub label: String,
    pub field_type: String,
    pub required: bool,
    pub options: Vec<String>,
    pub created_by_user_id: Option<i64>,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct CreateCustomFieldPayload {
    pub entity_type: String,
    pub label: String,
    pub field_type: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub options: Vec<String>,
}

pub fn entity_module(entity_type: &str) -> Result<&'static str, AppError> {
    match entity_type {
        "project" => Ok("projects"),
        _ => Err(AppError::UnprocessableEntity(
            "Unsupported custom field entity_type".to_string(),
        )),
    }
}

fn validate_field_type(field_type: &str) -> Result<&str, AppError> {
    let normalized = field_type.trim().to_ascii_lowercase();
    match normalized.as_str() {
        "text" => Ok("text"),
        "number" => Ok("number"),
        "date" => Ok("date"),
        "select" => Ok("select"),
        "boolean" => Ok("boolean"),
        _ => Err(AppError::UnprocessableEntity(
            "field_type must be one of: text, number, date, select, boolean".to_string(),
        )),
    }
}

fn slugify_field_key(label: &str) -> String {
    let mut out = String::new();
    let mut prev_underscore = false;
    for ch in label.trim().chars() {
        if ch.is_alphanumeric() {
            for lower in ch.to_lowercase() {
                out.push(lower);
            }
            prev_underscore = false;
        } else if !prev_underscore && !out.is_empty() {
            out.push('_');
            prev_underscore = true;
        }
    }
    let trimmed = out.trim_matches('_').to_string();
    if trimmed.is_empty() {
        "field".to_string()
    } else if trimmed.chars().next().is_some_and(|c| c.is_ascii_digit()) {
        format!("f_{trimmed}")
    } else {
        trimmed
    }
}

fn parse_options_json(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}

pub async fn list_definitions(
    db: &Connection,
    org_id: i64,
    entity_type: &str,
) -> Result<Vec<CustomFieldDefinition>, AppError> {
    let _ = entity_module(entity_type)?;
    let mut rows = db
        .query(
            "SELECT id, org_id, entity_type, field_key, label, field_type, required, \
                    options_json, created_by_user_id, created_at \
             FROM custom_field_definitions \
             WHERE org_id = ? AND entity_type = ? \
             ORDER BY id ASC",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(entity_type.to_string()),
            ],
        )
        .await?;

    let mut defs = Vec::new();
    while let Some(row) = rows.next().await? {
        let options_raw: String = row.get(7)?;
        let required_int: i64 = row.get(6)?;
        defs.push(CustomFieldDefinition {
            id: row.get(0)?,
            org_id: row.get(1)?,
            entity_type: row.get(2)?,
            field_key: row.get(3)?,
            label: row.get(4)?,
            field_type: row.get(5)?,
            required: required_int != 0,
            options: parse_options_json(&options_raw),
            created_by_user_id: row.get(8).ok(),
            created_at: row.get(9)?,
        });
    }
    Ok(defs)
}

pub async fn create_definition(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payload: CreateCustomFieldPayload,
) -> Result<CustomFieldDefinition, AppError> {
    let entity_type = payload.entity_type.trim().to_ascii_lowercase();
    let _ = entity_module(&entity_type)?;

    let label = payload.label.trim();
    if label.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Field label is required".to_string(),
        ));
    }
    if label.chars().count() > 80 {
        return Err(AppError::UnprocessableEntity(
            "Field label must be 80 characters or fewer".to_string(),
        ));
    }

    let field_type = validate_field_type(&payload.field_type)?;
    let options = if field_type == "select" {
        let mut cleaned = Vec::new();
        for opt in payload.options {
            let trimmed = opt.trim();
            if trimmed.is_empty() {
                continue;
            }
            if !cleaned
                .iter()
                .any(|existing: &String| existing.eq_ignore_ascii_case(trimmed))
            {
                cleaned.push(trimmed.to_string());
            }
        }
        if cleaned.is_empty() {
            return Err(AppError::UnprocessableEntity(
                "Select fields require at least one option".to_string(),
            ));
        }
        cleaned
    } else {
        Vec::new()
    };

    let base_key = slugify_field_key(label);
    let options_json =
        serde_json::to_string(&options).map_err(|e| AppError::Internal(e.to_string()))?;
    let label_owned = label.to_string();
    let field_type_owned = field_type.to_string();
    let required_flag = if payload.required { 1 } else { 0 };

    // Serialize slug allocation + INSERT inside an IMMEDIATE transaction with bounded
    // collision retry on UNIQUE (org_id, entity_type, field_key) so concurrent requests
    // cannot select the same unused slug.
    let created = crate::db::tx::run_immediate_tx(db, 3, |tx| {
        let entity_type = entity_type.clone();
        let base_key = base_key.clone();
        let label = label_owned.clone();
        let field_type = field_type_owned.clone();
        let options_json = options_json.clone();
        Box::pin(async move {
            let mut existing_rows = tx
                .query(
                    "SELECT field_key FROM custom_field_definitions WHERE org_id = ? AND entity_type = ?",
                    [
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Text(entity_type.clone()),
                    ],
                )
                .await?;
            let mut existing_keys = std::collections::HashSet::new();
            while let Some(row) = existing_rows.next().await? {
                if let Ok(key) = row.get::<String>(0) {
                    existing_keys.insert(key);
                }
            }
            drop(existing_rows);

            let mut suffix = 1usize;
            let mut allocated_key: Option<String> = None;
            const MAX_KEY_ATTEMPTS: usize = 32;
            for _ in 0..MAX_KEY_ATTEMPTS {
                let mut candidate = if suffix == 1 {
                    base_key.clone()
                } else {
                    format!("{base_key}_{suffix}")
                };
                while existing_keys.contains(&candidate) {
                    suffix += 1;
                    candidate = format!("{base_key}_{suffix}");
                }
                suffix += 1;

                match tx
                    .execute(
                        "INSERT INTO custom_field_definitions \
                         (org_id, entity_type, field_key, label, field_type, required, options_json, created_by_user_id) \
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                        [
                            LibsqlValue::Integer(org_id),
                            LibsqlValue::Text(entity_type.clone()),
                            LibsqlValue::Text(candidate.clone()),
                            LibsqlValue::Text(label.clone()),
                            LibsqlValue::Text(field_type.clone()),
                            LibsqlValue::Integer(required_flag),
                            LibsqlValue::Text(options_json.clone()),
                            LibsqlValue::Integer(user_id),
                        ],
                    )
                    .await
                {
                    Ok(_) => {
                        allocated_key = Some(candidate);
                        break;
                    }
                    Err(err) => {
                        let msg = err.to_string().to_lowercase();
                        if msg.contains("unique") {
                            existing_keys.insert(candidate);
                            continue;
                        }
                        return Err(AppError::Database(err));
                    }
                }
            }

            let field_key = allocated_key.ok_or_else(|| {
                AppError::Conflict(
                    "Could not allocate a unique field key; please try again".to_string(),
                )
            })?;

            let mut fetched = tx
                .query(
                    "SELECT id, org_id, entity_type, field_key, label, field_type, required, \
                            options_json, created_by_user_id, created_at \
                     FROM custom_field_definitions \
                     WHERE org_id = ? AND entity_type = ? AND field_key = ? \
                     LIMIT 1",
                    [
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Text(entity_type),
                        LibsqlValue::Text(field_key),
                    ],
                )
                .await?;
            let row = fetched.next().await?.ok_or_else(|| {
                AppError::Internal("Failed to load created custom field".to_string())
            })?;
            let options_raw: String = row.get(7)?;
            let required_int: i64 = row.get(6)?;
            while fetched.next().await?.is_some() {}

            Ok(CustomFieldDefinition {
                id: row.get(0)?,
                org_id: row.get(1)?,
                entity_type: row.get(2)?,
                field_key: row.get(3)?,
                label: row.get(4)?,
                field_type: row.get(5)?,
                required: required_int != 0,
                options: parse_options_json(&options_raw),
                created_by_user_id: row.get(8).ok(),
                created_at: row.get(9)?,
            })
        })
    })
    .await?;

    Ok(created)
}

fn meta_as_object(value: Option<&Value>) -> Map<String, Value> {
    match value {
        Some(Value::Object(m)) => m.clone(),
        Some(Value::String(s)) => serde_json::from_str::<Value>(s)
            .ok()
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default(),
        _ => Map::new(),
    }
}

fn is_cleared_value(field_type: &str, value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::String(s) if field_type != "boolean" => s.trim().is_empty(),
        // For boolean, `false` is a valid supplied value, never treated as cleared.
        _ => false,
    }
}

fn validate_typed_value(def: &CustomFieldDefinition, value: &Value) -> Result<Value, AppError> {
    match def.field_type.as_str() {
        "text" => match value {
            Value::String(s) => Ok(Value::String(s.trim().to_string())),
            _ => Err(AppError::UnprocessableEntity(format!(
                "Custom field '{}' must be text",
                def.label
            ))),
        },
        "number" => match value {
            Value::Number(n) if n.as_f64().is_some_and(f64::is_finite) => Ok(value.clone()),
            _ => Err(AppError::UnprocessableEntity(format!(
                "Custom field '{}' must be a valid number",
                def.label
            ))),
        },
        "date" => match value {
            Value::String(s) => {
                let trimmed = s.trim();
                if NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").is_err() {
                    return Err(AppError::UnprocessableEntity(format!(
                        "Custom field '{}' must be a valid YYYY-MM-DD date",
                        def.label
                    )));
                }
                Ok(Value::String(trimmed.to_string()))
            }
            _ => Err(AppError::UnprocessableEntity(format!(
                "Custom field '{}' must be a YYYY-MM-DD date string",
                def.label
            ))),
        },
        "select" => match value {
            Value::String(s) => {
                let trimmed = s.trim();
                if !def.options.iter().any(|opt| opt == trimmed) {
                    return Err(AppError::UnprocessableEntity(format!(
                        "Custom field '{}' must be one of the configured options",
                        def.label
                    )));
                }
                Ok(Value::String(trimmed.to_string()))
            }
            _ => Err(AppError::UnprocessableEntity(format!(
                "Custom field '{}' must be a valid option",
                def.label
            ))),
        },
        "boolean" => match value {
            Value::Bool(b) => Ok(Value::Bool(*b)),
            _ => Err(AppError::UnprocessableEntity(format!(
                "Custom field '{}' must be true or false",
                def.label
            ))),
        },
        _ => Err(AppError::Internal("Unknown custom field type".to_string())),
    }
}

/// Validates and merges `meta_json.custom_fields` for an entity write:
/// - Preserves unrelated top-level `meta_json` keys from `existing_meta`.
/// - Preserves unknown keys already stored under `custom_fields` (or submitted).
/// - Cleared values (`null`, or empty/whitespace string for non-booleans) remove the key.
/// - For booleans, `false` is preserved and counts as a supplied value.
/// - On create, all `required` definitions must be supplied.
/// - On update, a `required` field is enforced only if the record already had a value for it
///   or the caller explicitly attempts to clear it — so adding a new required field never
///   blocks unrelated edits to pre-existing records.
pub async fn merge_and_validate_custom_fields(
    db: &Connection,
    org_id: i64,
    entity_type: &str,
    existing_meta: Option<&Value>,
    incoming_meta: &Value,
    is_create: bool,
) -> Result<Value, AppError> {
    let defs = list_definitions(db, org_id, entity_type).await?;
    let mut merged_meta = meta_as_object(existing_meta);
    let incoming_obj = meta_as_object(Some(incoming_meta));

    // Merge incoming top-level keys while preserving unrelated existing metadata.
    let incoming_custom_raw = incoming_obj.get("custom_fields").cloned();
    for (k, v) in incoming_obj {
        if k != "custom_fields" {
            merged_meta.insert(k, v);
        }
    }

    let existing_custom = match merged_meta.get("custom_fields") {
        Some(Value::Object(m)) => m.clone(),
        _ => Map::new(),
    };
    let mut next_custom = existing_custom.clone();

    if let Some(raw_cf) = incoming_custom_raw {
        let incoming_cf = match raw_cf {
            Value::Object(m) => m,
            Value::Null => Map::new(),
            _ => {
                return Err(AppError::UnprocessableEntity(
                    "custom_fields must be an object".to_string(),
                ));
            }
        };

        let def_by_key: std::collections::HashMap<&str, &CustomFieldDefinition> =
            defs.iter().map(|d| (d.field_key.as_str(), d)).collect();

        for (key, value) in incoming_cf {
            if let Some(def) = def_by_key.get(key.as_str()) {
                if is_cleared_value(&def.field_type, &value) {
                    if def.required && !is_create {
                        return Err(AppError::UnprocessableEntity(format!(
                            "Custom field '{}' is required",
                            def.label
                        )));
                    }
                    next_custom.remove(&key);
                } else {
                    let normalized = validate_typed_value(def, &value)?;
                    next_custom.insert(key, normalized);
                }
            } else {
                // Preserve unknown custom-field keys rather than silently dropping them.
                if value.is_null() {
                    next_custom.remove(&key);
                } else {
                    next_custom.insert(key, value);
                }
            }
        }
    }

    // Enforce required fields:
    // - Always on create.
    // - On update, only if the existing record already had a value (preventing clearing),
    //   so newly created required fields never block unrelated edits to pre-existing records.
    for def in &defs {
        if !def.required {
            continue;
        }
        let has_next = next_custom.contains_key(&def.field_key);
        let had_existing = existing_custom.contains_key(&def.field_key);
        if (is_create && !has_next) || (!is_create && had_existing && !has_next) {
            return Err(AppError::UnprocessableEntity(format!(
                "Custom field '{}' is required",
                def.label
            )));
        }
    }

    if !next_custom.is_empty() || merged_meta.contains_key("custom_fields") {
        merged_meta.insert("custom_fields".to_string(), json!(next_custom));
    }

    Ok(Value::Object(merged_meta))
}
