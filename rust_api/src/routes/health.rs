use crate::{error::AppError, state::AppState};
use axum::{Json, extract::State};
use serde_json::{Value, json};

pub async fn health_check() -> Json<Value> {
    Json(json!({ "status": "ok" }))
}

pub async fn readiness_check(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let mut rows = conn.query("SELECT 1 AS healthy", ()).await?;

    let is_ready = rows.next().await?.is_some();
    drop(rows);

    if !is_ready {
        return Err(AppError::ServiceUnavailable(
            "Turso is not configured".to_string(),
        ));
    }

    Ok(Json(json!({
        "status": "ready",
        "audit_persist_failures": crate::audit::audit_persist_failure_count()
    })))
}
