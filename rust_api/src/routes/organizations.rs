use axum::{
    Json,
    extract::{Path, State},
};
use serde_json::Value;

use crate::{auth::CurrentUser, db::organizations::find_by_id, error::AppError, state::AppState};

// We simply require `user: CurrentUser` in the signature.
// This invokes the JWT extraction via `FromRequestParts` which rejects if token is bad.
pub async fn get_organization(
    State(state): State<AppState>,
    _user: CurrentUser,
    Path(org_id): Path<i64>,
) -> Result<Json<Value>, AppError> {
    // In Phase 3 we should verify user role within the org via the database,
    // exactly like Python's `require_org` / `get_cached_membership`.
    // For now, we are verifying they have a valid JWT.

    // DB logic is separated from the handler
    let org = find_by_id(&state.db, org_id).await?;

    match org {
        Some(data) => Ok(Json(data)),
        None => Err(AppError::NotFound),
    }
}

#[derive(serde::Deserialize, serde::Serialize, Clone)]
pub struct OrganizationPayload {
    pub name: String,
    pub business_type: Option<String>,
    pub enabled_modules: Option<Vec<String>>,
    pub tagline: Option<String>,
    pub industry: Option<String>,
    pub address: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub website: Option<String>,
    pub tax_id: Option<String>,
    pub registration_number: Option<String>,
    pub founded_year: Option<String>,
    pub company_size: Option<String>,
    pub logo_url: Option<String>,
    pub bank_details: Option<String>,
    pub currency: Option<String>,
    pub status: Option<String>,
    #[serde(default)]
    pub meta_json: Value,
}

pub async fn create_organization(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<OrganizationPayload>,
) -> Result<Json<Value>, AppError> {
    let org = crate::db::organizations::save_organization(&state.db, None, payload, user._user_id)
        .await?;
    Ok(Json(org))
}

pub async fn update_organization(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(org_id): Path<i64>,
    Json(payload): Json<OrganizationPayload>,
) -> Result<Json<Value>, AppError> {
    let org = crate::db::organizations::save_organization(
        &state.db,
        Some(org_id),
        payload,
        user._user_id,
    )
    .await?;
    Ok(Json(org))
}
