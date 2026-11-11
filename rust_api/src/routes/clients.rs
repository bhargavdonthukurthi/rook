use axum::{
    Json,
    extract::{Path, State},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    auth::CurrentUser,
    db::clients::{list_by_org, save_client},
    error::AppError,
    state::AppState,
};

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
}

fn default_status() -> String {
    "Active".to_string()
}

pub async fn list_clients(
    State(state): State<AppState>,
    _user: CurrentUser,
    Path(org_id): Path<i64>,
) -> Result<Json<Vec<Value>>, AppError> {
    let clients = list_by_org(&state.db, org_id).await?;
    Ok(Json(clients))
}

pub async fn create_client(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(org_id): Path<i64>,
    Json(payload): Json<ClientPayload>,
) -> Result<Json<Value>, AppError> {
    // Save client returning the new row
    let client = save_client(&state.db, org_id, payload, None, user._user_id).await?;
    Ok(Json(client))
}

pub async fn update_client(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, client_id)): Path<(i64, i64)>,
    Json(payload): Json<ClientPayload>,
) -> Result<Json<Value>, AppError> {
    // Reuses save_client
    let client = save_client(&state.db, org_id, payload, Some(client_id), user._user_id).await?;
    Ok(Json(client))
}

pub async fn delete_client(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, client_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    crate::db::clients::delete_client(&state.db, org_id, client_id, user._user_id).await?;
    Ok(Json(serde_json::json!({ "status": "deleted" })))
}
