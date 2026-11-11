use axum::{
    Json,
    extract::{Path, State},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{auth::CurrentUser, db::payments, error::AppError, state::AppState};

#[derive(Deserialize, Serialize, Clone)]
pub struct PaymentPayload {
    pub amount: Option<f64>,
    pub payment_date: String,
    pub method: Option<String>,
    pub notes: Option<String>,
    #[serde(default)]
    pub meta_json: Value,
}

pub async fn list_payments(
    State(state): State<AppState>,
    _user: CurrentUser,
    Path((org_id, document_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    let list = payments::list_by_document(&state.db, org_id, document_id).await?;
    Ok(Json(list))
}

pub async fn create_payment(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, document_id)): Path<(i64, i64)>,
    Json(payload): Json<PaymentPayload>,
) -> Result<Json<Value>, AppError> {
    let res =
        payments::save_payment(&state.db, org_id, document_id, payload, user._user_id).await?;
    Ok(Json(res))
}
