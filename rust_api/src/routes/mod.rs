pub mod auth;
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
    routing::{get, patch, post, put},
};

pub fn create_router(state: AppState) -> Router {
    Router::new()
        .route("/healthz", get(health::health_check))
        .route("/api/v1/auth/login", post(auth::login))
        .route("/api/v1/auth/refresh", post(auth::refresh))
        .route("/api/v1/auth/logout", post(auth::logout))
        .route("/api/v1/auth/me", get(auth::me))
        .route(
            "/api/v1/organizations/{org_id}",
            get(organizations::get_organization),
        )
        .route(
            "/api/v1/organizations/{org_id}/clients",
            get(clients::list_clients).post(clients::create_client),
        )
        .route(
            "/api/v1/organizations/{org_id}/clients/{client_id}",
            put(clients::update_client).delete(clients::delete_client),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects",
            get(projects::list_projects).post(projects::create_project),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/profitability-summary",
            get(projects::get_portfolio_profitability_summary),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}",
            get(projects::get_project)
                .put(projects::update_project)
                .delete(projects::delete_project),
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
            get(documents::list_documents).post(documents::create_document),
        )
        .route(
            "/api/v1/organizations/{org_id}/documents/{document_id}",
            get(documents::get_document).put(documents::update_document),
        )
        .route(
            "/api/v1/organizations/{org_id}/documents/{document_id}/status",
            patch(documents::update_document_status).put(documents::update_document_status),
        )
        .route(
            "/api/v1/organizations/{org_id}/documents/{document_id}/transitions",
            get(documents::get_document_transitions),
        )
        .route(
            "/api/v1/organizations/{org_id}/quotes/{quote_id}/convert-to-invoice",
            post(documents::convert_quote_to_invoice),
        )
        .route(
            "/api/v1/organizations/{org_id}/documents/{quote_id}/convert-to-invoice",
            post(documents::convert_quote_to_invoice),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees",
            get(employees::list_employees),
        )
        .with_state(state)
}
