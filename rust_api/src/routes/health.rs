use crate::{error::AppError, state::AppState};
use axum::{Json, extract::State};
use serde_json::{Value, json};

pub async fn health_check() -> Json<Value> {
    Json(json!({ "status": "ok" }))
}

pub async fn readiness_check(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let stmt = conn.prepare("SELECT 1 AS healthy").await?;
    let params: [libsql::Value; 0] = [];
    let mut rows = stmt.query(params).await?;

    if rows.next().await?.is_none() {
        return Err(AppError::ServiceUnavailable(
            "Turso is not configured".to_string(),
        ));
    }

    Ok(Json(json!({ "status": "ready" })))
}
