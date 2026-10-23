use crate::{error::AppError, state::AppState};
use axum::{Json, extract::State};
use serde_json::{Value, json};

pub async fn health_check(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let stmt = state.db.prepare("SELECT 1").await?;
    let params: [libsql::Value; 0] = [];
    let mut rows = stmt.query(params).await?;

    if rows.next().await?.is_none() {
        return Err(AppError::Internal(
            "Health check DB query failed".to_string(),
        ));
    }

    Ok(Json(json!({ "status": "ok" })))
}
