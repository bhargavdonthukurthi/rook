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
