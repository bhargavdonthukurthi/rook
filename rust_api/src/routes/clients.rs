use axum::{
    Json,
    body::Bytes,
    extract::{Path, State},
    http::HeaderMap,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    auth::CurrentUser,
    db::clients::{list_by_org, save_client},
    error::AppError,
    org_context::{EDIT_ROLES, MANAGE_ROLES, RETAIL_READ_ROLES, authorize},
    pyjson::char_len,
    state::AppState,
};

pub const TAX_ID_MAX: usize = 50;

// Pydantic matching schema
#[derive(Deserialize, Serialize, Clone)]
pub struct ClientPayload {
    pub name: String,
    #[serde(default)]
    pub contact_name: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub industry: String,
    #[serde(default)]
    pub website: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default)]
    pub meta_json: Value,
    // The customer's tax registration number (migration 42), at most 50 characters after trimming. A key that is not sent leaves the
    // stored value as it is on an update; "" clears it.
    #[serde(default)]
    pub tax_id: Option<String>,
}

fn default_status() -> String {
    "Active".to_string()
}

fn body_error(loc: &[&str], kind: &str, msg: &str) -> AppError {
    let mut location = vec![Value::String("body".to_string())];
    for part in loc {
        location.push(Value::String((*part).to_string()));
    }
    AppError::unprocessable(json!([{ "type": kind, "loc": location, "msg": msg }]))
}

/// The request body as a payload, answering 422 like FastAPI: a `name` of at least one character, and a `tax_id` that is trimmed and
/// at most 50 characters (`ClientPayload` in schemas.py).
pub fn parse_client_payload(body: &[u8]) -> Result<ClientPayload, AppError> {
    let mut payload: ClientPayload = match serde_json::from_slice(body) {
        Ok(payload) => payload,
        Err(err) => return Err(body_error(&[], "value_error", &err.to_string())),
    };
    if payload.name.is_empty() {
        return Err(body_error(
            &["name"],
            "string_too_short",
            "String should have at least 1 character",
        ));
    }
    if let Some(tax_id) = payload.tax_id.take() {
        let trimmed = tax_id.trim().to_string();
        if char_len(&trimmed) > TAX_ID_MAX {
            return Err(body_error(
                &["tax_id"],
                "string_too_long",
                "String should have at most 50 characters",
            ));
        }
        payload.tax_id = Some(trimmed);
    }
    Ok(payload)
}

pub async fn list_clients(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(org_id): Path<i64>,
    headers: HeaderMap,
) -> Result<Json<Vec<Value>>, AppError> {
    // As FastAPI: the cashier reads customers too (RETAIL_READ_ROLES), module `clients`.
    authorize(
        &state,
        &user,
        org_id,
        RETAIL_READ_ROLES,
        &["clients"],
        &headers,
    )
    .await?;
    let clients = list_by_org(&state.db, org_id).await?;
    Ok(Json(clients))
}

pub async fn create_client(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(org_id): Path<i64>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AppError> {
    let ctx = authorize(&state, &user, org_id, EDIT_ROLES, &["clients"], &headers).await?;
    let payload = parse_client_payload(&body)?;
    // Save client returning the new row
    let client = save_client(&state.db, &ctx, payload, None).await?;
    Ok(Json(client))
}

pub async fn update_client(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, client_id)): Path<(i64, i64)>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AppError> {
    let ctx = authorize(&state, &user, org_id, EDIT_ROLES, &["clients"], &headers).await?;
    let payload = parse_client_payload(&body)?;
    // Reuses save_client
    let client = save_client(&state.db, &ctx, payload, Some(client_id)).await?;
    Ok(Json(client))
}

pub async fn delete_client(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, client_id)): Path<(i64, i64)>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    let ctx = authorize(&state, &user, org_id, MANAGE_ROLES, &["clients"], &headers).await?;
    crate::db::clients::delete_client(&state.db, &ctx, client_id).await?;
    Ok(Json(serde_json::json!({ "status": "deleted" })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(value: Value) -> Result<ClientPayload, AppError> {
        parse_client_payload(value.to_string().as_bytes())
    }

    #[test]
    fn a_tax_id_is_trimmed() {
        let payload = parse(json!({"name": "Tax Co", "tax_id": "  29ABCDE1234F1Z5  "})).unwrap();
        assert_eq!(payload.tax_id.as_deref(), Some("29ABCDE1234F1Z5"));
    }

    #[test]
    fn a_missing_tax_id_stays_missing_so_an_update_keeps_the_stored_one() {
        assert!(parse(json!({"name": "Tax Co"})).unwrap().tax_id.is_none());
        assert_eq!(
            parse(json!({"name": "Tax Co", "tax_id": ""})).unwrap().tax_id.as_deref(),
            Some("")
        );
    }

    #[test]
    fn a_tax_id_is_limited_to_50_characters_after_trimming() {
        let fifty = "X".repeat(50);
        assert!(parse(json!({"name": "A", "tax_id": fifty})).is_ok());
        assert!(parse(json!({"name": "A", "tax_id": format!("  {}  ", fifty)})).is_ok());
        assert!(parse(json!({"name": "A", "tax_id": "X".repeat(51)})).is_err());
        assert!(parse(json!({"name": "A", "tax_id": 123})).is_err());
    }

    #[test]
    fn a_name_is_required_and_not_empty() {
        assert!(parse(json!({})).is_err());
        assert!(parse(json!({"name": ""})).is_err());
        assert!(parse_client_payload(b"not json").is_err());
        let payload = parse(json!({"name": "Acme"})).unwrap();
        assert_eq!(payload.status, "Active");
    }
}
