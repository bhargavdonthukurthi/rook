use axum::{
    Json,
    extract::{Query, State},
};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    auth::OrgContext, db::documents::list_by_org_and_kind, error::AppError, state::AppState,
};

#[derive(Deserialize)]
pub struct DocumentQueryWithKind {
    kind: String,
    client_id: Option<i64>,
}

pub async fn list_documents(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<DocumentQueryWithKind>,
) -> Result<Json<Vec<Value>>, AppError> {
    if query.kind != "quote" && query.kind != "invoice" {
        return Err(AppError::UnprocessableEntity(
            "kind must be quote or invoice".to_string(),
        ));
    }

    let required_module = if query.kind == "quote" {
        "quotes"
    } else {
        "invoices"
    };
    ctx.require_module(&state.db, required_module).await?;

    let documents =
        list_by_org_and_kind(&state.db, ctx.org_id, &query.kind, query.client_id).await?;
    Ok(Json(documents))
}
