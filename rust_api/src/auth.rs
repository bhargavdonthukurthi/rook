use axum::{
    Json,
    extract::{FromRef, FromRequestParts},
    http::{StatusCode, request::Parts},
    response::{IntoResponse, Response},
};
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::state::AppState;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Claims {
    pub sub: String,
    pub r#type: String, // Python: `type: "access"`
    pub exp: usize,
    pub iat: usize,
}

#[derive(Debug, Clone)]
pub struct CurrentUser {
    pub _user_id: i64,
}

impl<S> FromRequestParts<S> for CurrentUser
where
    S: Send + Sync,
    AppState: FromRef<S>,
{
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let app_state = AppState::from_ref(state);
        let auth_header = parts
            .headers
            .get("Authorization")
            .and_then(|header| header.to_str().ok());

        let token = match auth_header {
            Some(header) if header.starts_with("Bearer ") => &header[7..],
            _ => {
                return Err((
                    StatusCode::UNAUTHORIZED,
                    Json(json!({"detail": "Authentication is required"})),
                )
                    .into_response());
            }
        };

        if token.starts_with("ro_") {
            return Err((
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "API keys not yet supported in Rust sidecar"})),
            )
                .into_response());
        }

        let key = DecodingKey::from_secret(app_state.config.jwt_secret.as_bytes());
        let mut validation = Validation::new(Algorithm::HS256);
        validation.set_required_spec_claims(&["exp", "sub", "type"]);
        validation.validate_aud = false;
        validation.leeway = 60; // 1 minute leeway

        let token_data = decode::<Claims>(token, &key, &validation).map_err(|_| {
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "Invalid or expired access token"})),
            )
                .into_response()
        })?;

        if token_data.claims.r#type != "access" {
            return Err((
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "Invalid or expired access token"})),
            )
                .into_response());
        }

        let _user_id = token_data.claims.sub.parse::<i64>().map_err(|_| {
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "Invalid sub claim"})),
            )
                .into_response()
        })?;

        Ok(CurrentUser { _user_id })
    }
}
