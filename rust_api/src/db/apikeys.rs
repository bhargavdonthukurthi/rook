use chrono::{Duration, Utc};
use libsql::{Connection, Value as LibsqlValue};
use rand::{RngCore, thread_rng};
use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};
use sha2::{Digest, Sha256};

use crate::db::events::emit_event_full;
use crate::error::AppError;

pub const KEY_PREFIX: &str = "rk_live_";
pub const MAX_ACTIVE_KEYS_PER_ORG: usize = 20;

pub const SCOPES: [(&str, &str); 32] = [
    (
        "org:read",
        "Read the organization profile, its enabled modules and the tools available to this key",
    ),
    ("dashboard:read", "Read dashboard totals"),
    ("clients:read", "List clients and read a client's overview"),
    ("clients:write", "Create and update clients"),
    (
        "projects:read",
        "Read projects, milestones, expenses and profitability",
    ),
    (
        "projects:write",
        "Create and update projects, milestones and expenses",
    ),
    (
        "documents:read",
        "Read quotes and invoices, their payments summary and their allowed status changes",
    ),
    (
        "documents:draft",
        "Create and edit quotes and invoices while they are drafts (never issue, void or delete)",
    ),
    (
        "documents:manage",
        "Issue, send, void or delete quotes and invoices",
    ),
    ("payments:read", "Read recorded payments"),
    (
        "payments:record",
        "Record a payment against an issued invoice",
    ),
    ("price_book:read", "Read price book items and price lists"),
    ("price_book:price", "Update item sale prices"),
    (
        "price_book:write",
        "Create, edit, import and archive items and price lists",
    ),
    (
        "customer_accounts:read",
        "Read customer accounts and statements",
    ),
    (
        "customer_accounts:write",
        "Record counter sales, payments and line-item returns",
    ),
    (
        "customer_accounts:manage",
        "Void entries, issue refunds, and adjust customer balances or credit terms",
    ),
    ("sales:read", "Read the sales register and daily totals"),
    ("sales:write", "Record sales at the counter"),
    ("inventory:read", "Read stock levels and stock movements"),
    (
        "inventory:write",
        "Record stock receipts, purchases and returns",
    ),
    ("inventory:adjust", "Record stock adjustments"),
    ("goods_ledger:read", "Read goods held entries"),
    ("goods_ledger:write", "Record goods receipts and releases"),
    (
        "reports:read",
        "Read retail aging, valuation, tax and sales reports",
    ),
    ("employees:read", "Read employee directory and records"),
    ("employees:write", "Create and update employee records"),
    ("timesheets:read", "Read timesheets"),
    ("timesheets:write", "Create and submit timesheets"),
    ("payroll:read", "Read payroll runs and pay groups"),
    ("team:read", "Read organization members and roles"),
    (
        "settings:write",
        "Manage organization settings, modules and team",
    ),
];

pub fn scope_catalogue() -> Vec<JsonValue> {
    SCOPES
        .iter()
        .map(|(s, d)| {
            json!({
                "scope": s,
                "description": d
            })
        })
        .collect()
}

pub fn generate_key() -> (String, String) {
    let mut bytes = [0u8; 32];
    thread_rng().fill_bytes(&mut bytes);
    let secret = base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, bytes);
    let full_key = format!("{}{}", KEY_PREFIX, secret);
    let key_prefix = format!("{}{}", KEY_PREFIX, &secret[..8]);
    (full_key, key_prefix)
}

pub fn hash_key(key: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(key.as_bytes());
    format!("{:x}", hasher.finalize())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiKeyPayload {
    pub name: String,
    pub scopes: Vec<String>,
    pub expires_in_days: Option<i64>,
}

pub async fn list_api_keys(conn: &Connection, org_id: i64) -> Result<Vec<JsonValue>, AppError> {
    let mut rows = conn
        .query(
            "SELECT id, name, key_prefix, scopes_json, created_by_user_id, created_at, \
             last_used_at, expires_at, revoked_at \
             FROM api_keys WHERE org_id = ? ORDER BY id DESC",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;

    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        let json_row = crate::db::row::row_to_json(&r)?;
        let scopes = json_row.get("scopes_json").and_then(|v| {
            if v.is_array() {
                Some(v.clone())
            } else if let Some(s) = v.as_str() {
                serde_json::from_str(s).ok()
            } else {
                None
            }
        });

        out.push(json!({
            "id": json_row.get("id"),
            "name": json_row.get("name"),
            "key_prefix": json_row.get("key_prefix"),
            "scopes": scopes.unwrap_or_else(|| json!([])),
            "created_by_user_id": json_row.get("created_by_user_id"),
            "created_at": json_row.get("created_at"),
            "last_used_at": json_row.get("last_used_at"),
            "expires_at": json_row.get("expires_at"),
            "revoked_at": json_row.get("revoked_at")
        }));
    }
    Ok(out)
}

pub async fn create_api_key(
    conn: &Connection,
    org_id: i64,
    user_id: i64,
    payload: ApiKeyPayload,
) -> Result<JsonValue, AppError> {
    let valid_scope_names: Vec<&str> = SCOPES.iter().map(|(s, _)| *s).collect();
    for s in &payload.scopes {
        if !valid_scope_names.contains(&s.as_str()) {
            return Err(AppError::UnprocessableEntity(format!(
                "Unknown scope: {}. Valid scopes: {:?}",
                s, valid_scope_names
            )));
        }
    }

    if payload.scopes.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Choose at least one scope for the API key".to_string(),
        ));
    }

    let active_count_rows = conn
        .query(
            "SELECT COUNT(*) FROM api_keys WHERE org_id = ? AND revoked_at IS NULL",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let mut ac_iter = active_count_rows;
    let active_count = if let Some(r) = ac_iter.next().await? {
        r.get_value(0)?.as_integer().copied().unwrap_or(0)
    } else {
        0
    };

    if active_count as usize >= MAX_ACTIVE_KEYS_PER_ORG {
        return Err(AppError::Conflict(format!(
            "You can keep up to {} active API keys. Revoke one to create another.",
            MAX_ACTIVE_KEYS_PER_ORG
        )));
    }

    let (full_key, key_prefix) = generate_key();
    let hashed = hash_key(&full_key);
    let scopes_str = serde_json::to_string(&payload.scopes).unwrap_or_else(|_| "[]".to_string());

    let expires_at = payload.expires_in_days.map(|days| {
        (Utc::now() + Duration::days(days))
            .format("%Y-%m-%d %H:%M:%S")
            .to_string()
    });

    conn.execute(
        "INSERT INTO api_keys (org_id, name, key_prefix, key_hash, scopes_json, created_by_user_id, expires_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(payload.name.trim().to_string()),
            LibsqlValue::Text(key_prefix.clone()),
            LibsqlValue::Text(hashed),
            LibsqlValue::Text(scopes_str),
            LibsqlValue::Integer(user_id),
            expires_at
                .clone()
                .map(LibsqlValue::Text)
                .unwrap_or(LibsqlValue::Null),
        ],
    )
    .await?;

    let new_id = conn.last_insert_rowid();

    let event_payload = json!({
        "name": payload.name,
        "scopes": payload.scopes
    });

    emit_event_full(
        conn,
        Some(org_id),
        "api_key.created",
        Some("api_keys"),
        Some(new_id),
        Some(&event_payload),
        Some(user_id),
    )
    .await?;

    Ok(json!({
        "id": new_id,
        "name": payload.name,
        "key_prefix": key_prefix,
        "api_key": full_key,
        "scopes": payload.scopes,
        "created_by_user_id": user_id,
        "created_at": Utc::now().to_rfc3339(),
        "expires_at": expires_at,
        "last_used_at": null,
        "revoked_at": null
    }))
}

pub async fn revoke_api_key(
    conn: &Connection,
    org_id: i64,
    key_id: i64,
    user_id: Option<i64>,
) -> Result<(), AppError> {
    let mut rows = conn
        .query(
            "SELECT id, name FROM api_keys WHERE org_id = ? AND id = ?",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(key_id)],
        )
        .await?;

    let (id, name) = if let Some(r) = rows.next().await? {
        (
            r.get_value(0)?.as_integer().copied().unwrap_or(0),
            r.get_value(1)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default(),
        )
    } else {
        return Err(AppError::CustomNotFound("API key not found".to_string()));
    };

    conn.execute(
        "UPDATE api_keys SET revoked_at = datetime('now') WHERE org_id = ? AND id = ?",
        [LibsqlValue::Integer(org_id), LibsqlValue::Integer(key_id)],
    )
    .await?;

    let event_payload = json!({
        "name": name
    });

    emit_event_full(
        conn,
        Some(org_id),
        "api_key.revoked",
        Some("api_keys"),
        Some(id),
        Some(&event_payload),
        user_id,
    )
    .await?;

    Ok(())
}
