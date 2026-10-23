pub mod health;
pub mod organizations;

use crate::state::AppState;
use axum::{Router, routing::get};

pub fn create_router(state: AppState) -> Router {
    Router::new()
        .route("/healthz", get(health::health_check))
        // Map exactly to the FastAPI prefix
        .route(
            "/api/v1/organizations/{org_id}",
            get(organizations::get_organization),
        )
        .with_state(state)
}
