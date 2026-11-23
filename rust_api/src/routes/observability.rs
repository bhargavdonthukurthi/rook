use axum::{Json, extract::State};
use serde_json::{Value, json};
use tracing::info;

use crate::{auth::CurrentUser, error::AppError, state::AppState};

pub async fn test_observability_event(
    State(_state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    if !user.is_super_admin {
        return Err(AppError::Forbidden);
    }

    let event_name = payload
        .get("event_name")
        .and_then(|v| v.as_str())
        .unwrap_or("custom.test_event");
    let severity = payload
        .get("severity")
        .and_then(|v| v.as_str())
        .unwrap_or("info");
    let data = payload.get("data").cloned().unwrap_or_else(|| json!({}));

    info!(
        target: "observability",
        event_name = %event_name,
        severity = %severity,
        data = %data,
        "Observability test event dispatched"
    );

    Ok(Json(json!({
        "status": "dispatched",
        "event_name": event_name,
    })))
}

pub async fn test_observability_error(
    State(_state): State<AppState>,
    user: CurrentUser,
) -> Result<Json<Value>, AppError> {
    if !user.is_super_admin {
        return Err(AppError::Forbidden);
    }

    Err(AppError::Internal(
        "Intentional test 500 error for Axiom observability verification".to_string(),
    ))
}
