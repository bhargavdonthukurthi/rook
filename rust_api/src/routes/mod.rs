pub mod clients;
pub mod document_templates;
pub mod documents;
pub mod employees;
pub mod expenses;
pub mod health;
pub mod letters;
pub mod milestones;
pub mod organizations;
pub mod projects;

use crate::state::AppState;
use axum::{
    Router,
    extract::DefaultBodyLimit,
    routing::{get, post, put},
};

pub fn create_router(state: AppState) -> Router {
    // Letter saves and edits carry a PDF: axum's default body limit (2 MB) is lifted for these routes only.
    let letter_routes = Router::new()
        .route(
            "/api/v1/organizations/{org_id}/letters",
            get(letters::list_letters).post(letters::create_letter),
        )
        .route(
            "/api/v1/organizations/{org_id}/letters/{letter_id}",
            get(letters::get_letter)
                .put(letters::update_letter)
                .delete(letters::delete_letter),
        )
        .layer(DefaultBodyLimit::max(letters::LETTER_REQUEST_LIMIT_BYTES));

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
            "/api/v1/organizations/{org_id}/clients/{client_id}",
            put(clients::update_client).delete(clients::delete_client),
        )
        .route(
            "/api/v1/organizations/{org_id}/clients/{client_id}/template-defaults",
            get(document_templates::get_client_template_defaults)
                .put(document_templates::set_client_template_default),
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
            get(documents::list_documents),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees",
            get(employees::list_employees),
        )
        // Saved document templates. Static paths ("usage", "defaults/{kind}") sit beside "/{template_id}" and win over it, as in FastAPI.
        .route(
            "/api/v1/organizations/{org_id}/document-templates",
            get(document_templates::list_document_templates)
                .post(document_templates::create_document_template),
        )
        .route(
            "/api/v1/organizations/{org_id}/document-templates/usage",
            get(document_templates::get_document_template_usage),
        )
        .route(
            "/api/v1/organizations/{org_id}/document-templates/defaults/{kind}",
            put(document_templates::set_document_template_default),
        )
        .route(
            "/api/v1/organizations/{org_id}/document-templates/{template_id}",
            get(document_templates::get_document_template)
                .put(document_templates::update_document_template)
                .delete(document_templates::delete_document_template),
        )
        .route(
            "/api/v1/organizations/{org_id}/document-templates/{template_id}/versions",
            get(document_templates::list_document_template_versions),
        )
        .route(
            "/api/v1/organizations/{org_id}/document-templates/{template_id}/versions/{version}",
            get(document_templates::get_document_template_version),
        )
        .route(
            "/api/v1/organizations/{org_id}/document-templates/{template_id}/versions/{version}/restore",
            post(document_templates::restore_document_template_version),
        )
        .merge(letter_routes)
        .with_state(state)
}
