use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::json;
use tracing::error;

#[derive(thiserror::Error, Debug)]
#[allow(dead_code)]
pub enum AppError {
    #[error("Database error: {0}")]
    Database(#[from] libsql::Error),

    #[error("Organization not found")]
    NotFound,

    #[error("Not found: {0}")]
    CustomNotFound(String),

    #[error("Resource not found")]
    ResourceNotFound,

    #[error("Bad request: {0}")]
    BadRequest(String),

    #[error("Your organization role cannot perform this action")]
    Forbidden,

    #[error("Forbidden: {0}")]
    CustomForbidden(String),

    #[error("Conflict: {0}")]
    Conflict(String),

    #[error("Conflict")]
    ConflictDetail(serde_json::Value),

    #[error("Module '{0}' is not enabled")]
    ModuleNotEnabled(String),

    #[error("Payload too large: {0}")]
    PayloadTooLarge(String),

    #[error("Validation error: {0}")]
    UnprocessableEntity(String),

    #[error("Validation error")]
    UnprocessableDetail(serde_json::Value),

    #[error("Authentication is required")]
    Unauthorized(String),

    #[error("Internal server error")]
    Internal(String),

    #[error("Service unavailable: {0}")]
    ServiceUnavailable(String),

    #[error("Too many requests: {detail}")]
    TooManyRequests { detail: String, retry_after: u64 },
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        if let AppError::TooManyRequests {
            detail,
            retry_after,
        } = self
        {
            let mut resp = (
                StatusCode::TOO_MANY_REQUESTS,
                Json(json!({ "detail": detail })),
            )
                .into_response();
            if let Ok(val) = axum::http::HeaderValue::from_str(&retry_after.max(1).to_string()) {
                resp.headers_mut()
                    .insert(axum::http::header::RETRY_AFTER, val);
            }
            return resp;
        }
        let (status, error_message) = match self {
            AppError::TooManyRequests { .. } => unreachable!(),
            AppError::NotFound => (
                StatusCode::NOT_FOUND,
                // Match exact Python FastAPI error shape
                json!({ "detail": "Organization not found" }),
            ),
            AppError::CustomNotFound(msg) => (StatusCode::NOT_FOUND, json!({ "detail": msg })),
            AppError::ResourceNotFound => (
                StatusCode::NOT_FOUND,
                // Match exact Python FastAPI verify_child error shape
                json!({ "detail": "Resource not found" }),
            ),
            AppError::BadRequest(msg) => (StatusCode::BAD_REQUEST, json!({ "detail": msg })),
            AppError::Forbidden => (
                StatusCode::FORBIDDEN,
                json!({ "detail": "Your organization role cannot perform this action" }),
            ),
            AppError::CustomForbidden(msg) => (StatusCode::FORBIDDEN, json!({ "detail": msg })),
            AppError::Conflict(msg) => (StatusCode::CONFLICT, json!({ "detail": msg })),
            AppError::ConflictDetail(detail) => (StatusCode::CONFLICT, json!({ "detail": detail })),
            AppError::PayloadTooLarge(msg) => {
                (StatusCode::PAYLOAD_TOO_LARGE, json!({ "detail": msg }))
            }
            AppError::ModuleNotEnabled(module) => (
                StatusCode::FORBIDDEN,
                json!({ "detail": format!("Module '{}' is not enabled", module) }),
            ),
            AppError::UnprocessableEntity(msg) => {
                (StatusCode::UNPROCESSABLE_ENTITY, json!({ "detail": msg }))
            }
            AppError::UnprocessableDetail(detail) => (
                StatusCode::UNPROCESSABLE_ENTITY,
                json!({ "detail": detail }),
            ),
            AppError::ServiceUnavailable(msg) => {
                (StatusCode::SERVICE_UNAVAILABLE, json!({ "detail": msg }))
            }
            AppError::Unauthorized(msg) => (StatusCode::UNAUTHORIZED, json!({ "detail": msg })),
            AppError::Database(err) => {
                // Log the real error internally, never leak it to client
                error!("Database error: {}", err);
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "detail": "Internal server error" }),
                )
            }
            AppError::Internal(msg) => {
                error!("Internal error: {}", msg);
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "detail": "Internal server error" }),
                )
            }
        };

        (status, Json(error_message)).into_response()
    }
}
