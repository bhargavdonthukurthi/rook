use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    auth::CurrentUser, db::documents::list_by_org_and_kind, error::AppError, state::AppState,
};

#[derive(Deserialize)]
pub struct DocumentQueryWithKind {
    kind: String,
    client_id: Option<i64>,
}

pub async fn list_documents(
    State(state): State<AppState>,
    _user: CurrentUser,
    Path(org_id): Path<i64>,
    Query(query): Query<DocumentQueryWithKind>,
) -> Result<Json<Vec<Value>>, AppError> {
    if query.kind != "quote" && query.kind != "invoice" {
        return Err(AppError::Internal(
            "kind must be quote or invoice".to_string(),
        ));
    }

    let documents = list_by_org_and_kind(&state.db, org_id, &query.kind, query.client_id).await?;
    Ok(Json(documents))
}

#[derive(serde::Deserialize, serde::Serialize, Clone)]
pub struct DocumentPayload {
    pub kind: String,
    pub client_id: Option<i64>,
    pub project_id: Option<i64>,
    pub reference: Option<String>,
    pub recipient: Option<String>,
    pub client_email: Option<String>,
    pub client_address: Option<String>,
    pub status: Option<String>,
    pub issue_date: Option<String>,
    pub due_date: Option<String>,
    pub notes: Option<String>,
    pub tax_percent: Option<f64>,
    #[serde(default)]
    pub items_json: Value,
    pub total: Option<f64>,
    pub balance_due: Option<f64>,
    pub project: Option<String>,
    pub payment_terms: Option<String>,
    pub bank_details: Option<String>,
    pub pdf_layout: Option<String>,
    pub retention_percent: Option<f64>,
    pub retention_amount: Option<f64>,
    pub retention_release_date: Option<String>,
    pub retention_status: Option<String>,
    #[serde(default)]
    pub meta_json: Value,
}

pub async fn get_document(
    State(state): State<AppState>,
    _user: CurrentUser,
    Path((org_id, document_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let document = crate::db::documents::find_by_id(&state.db, org_id, document_id).await?;
    match document {
        Some(data) => Ok(Json(data)),
        None => Err(AppError::NotFound),
    }
}

pub async fn create_document(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(org_id): Path<i64>,
    Json(payload): Json<DocumentPayload>,
) -> Result<Json<Value>, AppError> {
    if payload.kind != "quote" && payload.kind != "invoice" {
        return Err(AppError::Internal(
            "kind must be quote or invoice".to_string(),
        ));
    }
    let document =
        crate::db::documents::save_document(&state.db, org_id, payload, None, user._user_id)
            .await?;
    Ok(Json(document))
}

pub async fn update_document(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, document_id)): Path<(i64, i64)>,
    Json(payload): Json<DocumentPayload>,
) -> Result<Json<Value>, AppError> {
    let document = crate::db::documents::save_document(
        &state.db,
        org_id,
        payload,
        Some(document_id),
        user._user_id,
    )
    .await?;
    Ok(Json(document))
}

pub async fn delete_document(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, document_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    crate::db::documents::delete_document(&state.db, org_id, document_id, user._user_id).await?;
    Ok(Json(serde_json::json!({ "status": "deleted" })))
}
