pub mod clients;
pub mod documents;
pub mod employees;
pub mod expenses;
pub mod health;
pub mod milestones;
pub mod organizations;
pub mod projects;

use crate::state::AppState;
use axum::{
    Router,
    routing::get,
};

pub fn create_router(state: AppState) -> Router {
    Router::new()
        .route("/healthz", get(health::health_check))
        .route(
            "/api/v1/organizations/{org_id}",
            get(organizations::get_organization),
        )
        .route(
            "/api/v1/organizations/{org_id}/clients",
            get(clients::list_clients).post(clients::create_client),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects",
            get(projects::list_projects),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}/expenses",
            get(expenses::list_expenses),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}/milestones",
            get(milestones::list_milestones),
        )
        .route(
            "/api/v1/organizations/{org_id}/documents",
            get(documents::list_documents),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees",
            get(employees::list_employees),
        )
        .with_state(state)
}
