use axum::http::HeaderMap;
use libsql::{Connection, Value as LibsqlValue};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::error::AppError;

pub(crate) struct WriteKey {
    principal: String,
    key: String,
    path: String,
    hash: String,
}

pub(crate) fn write_key<T: Serialize>(headers: &HeaderMap, user_id: i64, path: String, payload: &T) -> Result<Option<WriteKey>, AppError> {
    let Some(value) = headers.get("idempotency-key") else { return Ok(None) };
    let key = value.to_str().map_err(|_| AppError::UnprocessableEntity("Idempotency-Key must be 1-200 characters".to_string()))?.trim();
    if key.is_empty() || key.len() > 200 {
        return Err(AppError::UnprocessableEntity("Idempotency-Key must be 1-200 characters".to_string()));
    }
    let body = serde_json::to_string(payload).map_err(|_| AppError::Internal("Could not prepare the request".to_string()))?;
    let mut hasher = Sha256::new();
    hasher.update(format!("POST\n{path}\n{body}").as_bytes());
    Ok(Some(WriteKey { principal: format!("user:{user_id}"), key: key.to_string(), path, hash: format!("{:x}", hasher.finalize()) }))
}

pub(crate) async fn replay(tx: &Connection, org_id: i64, key: Option<&WriteKey>) -> Result<Option<Value>, AppError> {
    match key {
        Some(key) => crate::db::customer_accounts::lookup_idempotency_key(tx, org_id, &key.principal, &key.key, &key.hash).await,
        None => Ok(None),
    }
}

pub(crate) async fn remember(tx: &Connection, org_id: i64, key: Option<&WriteKey>, response: &Value) -> Result<(), AppError> {
    if let Some(key) = key {
        tx.execute("INSERT INTO idempotency_keys (org_id, principal, idem_key, method, path, request_hash, status_code, response_json) VALUES (?, ?, ?, 'POST', ?, ?, 200, ?)",
            [LibsqlValue::Integer(org_id), LibsqlValue::Text(key.principal.clone()), LibsqlValue::Text(key.key.clone()), LibsqlValue::Text(key.path.clone()), LibsqlValue::Text(key.hash.clone()), LibsqlValue::Text(response.to_string())]).await?;
    }
    Ok(())
}
