use axum::{
    Json,
    extract::{Path, State},
};
use serde_json::Value;

use crate::{db::clients::list_by_org, error::AppError, state::AppState};

pub async fn list_clients(
    State(state): State<AppState>,
    Path(org_id): Path<i64>,
) -> Result<Json<Vec<Value>>, AppError> {
    let clients = list_by_org(&state.db, org_id).await?;
    Ok(Json(clients))
}
