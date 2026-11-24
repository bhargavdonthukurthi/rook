use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use tracing::error;

#[derive(thiserror::Error, Debug)]
pub enum AppError {
    #[error("Database error: {0}")]
    Database(#[from] libsql::Error),

    #[error("Organization not found")]
    NotFound,

    #[error("Internal server error")]
    Internal(String),

    /// Any other FastAPI-shaped error: the status plus the exact `detail`
    /// (a string, or a list of strings / objects).
    #[error("{status}: {detail}")]
    Api { status: StatusCode, detail: Value },
}

impl AppError {
    pub fn api(status: StatusCode, detail: impl Into<Value>) -> Self {
        AppError::Api {
            status,
            detail: detail.into(),
        }
    }

    pub fn unauthorized(detail: &str) -> Self {
        Self::api(StatusCode::UNAUTHORIZED, detail)
    }

    pub fn forbidden(detail: &str) -> Self {
        Self::api(StatusCode::FORBIDDEN, detail)
    }

    pub fn not_found(detail: &str) -> Self {
        Self::api(StatusCode::NOT_FOUND, detail)
    }

    pub fn conflict(detail: &str) -> Self {
        Self::api(StatusCode::CONFLICT, detail)
    }

    pub fn unprocessable(detail: impl Into<Value>) -> Self {
        Self::api(StatusCode::UNPROCESSABLE_ENTITY, detail)
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, error_message) = match self {
            AppError::NotFound => (
                StatusCode::NOT_FOUND,
                // Match exact Python FastAPI error shape
                json!({ "detail": "Organization not found" }),
            ),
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
            AppError::Api { status, detail } => (status, json!({ "detail": detail })),
        };

        (status, Json(error_message)).into_response()
    }
}
