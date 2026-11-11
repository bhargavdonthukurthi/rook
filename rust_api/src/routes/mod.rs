pub mod clients;
pub mod documents;
pub mod employees;
pub mod expenses;
pub mod health;
pub mod milestones;
pub mod organizations;
pub mod payments;
pub mod projects;
pub mod timesheets;

use crate::state::AppState;
use axum::{
    Router,
    routing::{get, post, put},
};

pub fn create_router(state: AppState) -> Router {
    Router::new()
        .route("/healthz", get(health::health_check))
        .route(
            "/api/v1/organizations",
            post(organizations::create_organization),
        )
        .route(
            "/api/v1/organizations/{org_id}",
            get(organizations::get_organization).put(organizations::update_organization),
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
            get(expenses::list_expenses).post(expenses::create_expense),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}/expenses/{expense_id}",
            put(expenses::update_expense).delete(expenses::delete_expense),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}/milestones",
            get(milestones::list_milestones).post(milestones::create_milestone),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}/milestones/{milestone_id}",
            put(milestones::update_milestone).delete(milestones::delete_milestone),
        )
        .route(
            "/api/v1/organizations/{org_id}/documents",
            get(documents::list_documents).post(documents::create_document),
        )
        .route(
            "/api/v1/organizations/{org_id}/documents/{document_id}",
            get(documents::get_document)
                .put(documents::update_document)
                .delete(documents::delete_document),
        )
        .route(
            "/api/v1/organizations/{org_id}/documents/{document_id}/payments",
            get(payments::list_payments).post(payments::create_payment),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees",
            get(employees::list_employees).post(employees::create_employee),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}",
            get(employees::get_employee)
                .put(employees::update_employee)
                .delete(employees::delete_employee),
        )
        .route(
            "/api/v1/organizations/{org_id}/timesheets",
            get(timesheets::list_timesheets).post(timesheets::create_timesheet),
        )
        .route(
            "/api/v1/organizations/{org_id}/timesheets/{timesheet_id}",
            put(timesheets::update_timesheet).delete(timesheets::delete_timesheet),
        )
        .with_state(state)
}
