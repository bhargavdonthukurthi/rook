pub mod auth;
pub mod clients;
pub mod contracts;
pub mod documents;
pub mod employees;
pub mod expenses;
pub mod health;
pub mod milestones;
pub mod organizations;
pub mod payment_applications;
pub mod payments;
pub mod projects;
pub mod workflows;

use crate::state::AppState;
use axum::{
    Router,
    routing::{delete, get, patch, post, put},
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
            "/api/v1/organizations/{org_id}/contracts",
            get(contracts::list_contracts).post(contracts::create_contract),
        )
        .route(
            "/api/v1/organizations/{org_id}/contracts/{contract_id}",
            get(contracts::get_contract)
                .put(contracts::update_contract)
                .delete(contracts::delete_contract),
        )
        .route(
            "/api/v1/organizations/{org_id}/contracts/{contract_id}/items",
            get(contracts::list_contract_items).post(contracts::create_contract_item),
        )
        .route(
            "/api/v1/organizations/{org_id}/contracts/{contract_id}/items/{item_id}",
            put(contracts::update_contract_item).delete(contracts::delete_contract_item),
        )
        .route(
            "/api/v1/organizations/{org_id}/contracts/{contract_id}/payment-applications/next-baseline",
            get(payment_applications::get_payment_application_baseline),
        )
        .route(
            "/api/v1/organizations/{org_id}/payment-applications",
            get(payment_applications::list_payment_applications)
                .post(payment_applications::create_payment_application),
        )
        .route(
            "/api/v1/organizations/{org_id}/payment-applications/{app_id}",
            get(payment_applications::get_payment_application)
                .put(payment_applications::update_payment_application),
        )
        .route(
            "/api/v1/organizations/{org_id}/payment-applications/{app_id}/status",
            post(payment_applications::update_payment_application_status),
        )
        .route(
            "/api/v1/organizations/{org_id}/payment-applications/{app_id}/convert-to-invoice",
            post(payment_applications::convert_payment_application_to_invoice),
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
            "/api/v1/organizations/{org_id}/quotes/{quote_id}/create-project",
            post(workflows::quote_to_project),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}/milestones/{milestone_id}/invoice",
            post(workflows::milestone_invoice),
        )
        .route(
            "/api/v1/organizations/{org_id}/invoices/{invoice_id}/payments",
            get(payments::list_invoice_payments).post(payments::record_payment),
        )
        .route(
            "/api/v1/organizations/{org_id}/payments/{payment_id}",
            delete(payments::remove_payment),
        )
        .route(
            "/api/v1/organizations/{org_id}/payments",
            get(payments::list_all_payments),
        )
        .route(
            "/api/v1/organizations/{org_id}/invoices/{invoice_id}/retention-release",
            post(payments::retention_release),
        )
        .route(
            "/api/v1/organizations/{org_id}/invoices/summary",
            get(payments::invoice_summary),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees",
            get(employees::list_employees),
        )
        .with_state(state)
}
