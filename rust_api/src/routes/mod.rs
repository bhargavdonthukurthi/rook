pub mod admin;
pub mod analytics;
pub mod assignments;
pub mod attachments;
pub mod auth;
pub mod branding;
pub mod budgets;
pub mod clients;
pub mod communications;
pub mod compensation_archives;
pub mod compliance;
pub mod contract_archives;
pub mod contracts;
pub mod custom_fields;
pub mod customer_accounts;
pub mod document_imports;
pub mod document_templates;
pub mod documents;
pub mod employee_file_archives;
pub mod employee_financials;
pub mod employee_portal;
pub mod employees;
pub mod expenses;
pub mod exports;
pub mod goods_ledger;
pub mod health;
pub mod letters;
pub mod milestones;
pub mod observability;
pub mod organizations;
pub mod payment_applications;
pub mod payments;
pub mod payroll;
pub mod payroll_setup_archives;
pub mod portal;
pub mod price_lists;
pub mod project_archives;
pub mod projects;
pub mod recurring;
pub mod reports;
pub mod retail_items;
pub mod retail_stock;
pub mod sales;
pub mod shifts;
pub mod suppliers;
pub mod tax_rates;
pub mod tenant;
pub mod timesheets;
pub mod workflows;
pub mod workforce_policy;

use crate::{
    rate_limit::{RateLimiter, rate_limit_middleware},
    state::AppState,
};
use axum::{
    Router,
    body::Body,
    http::{HeaderValue, Request, header},
    middleware::{Next, from_fn, from_fn_with_state},
    response::Response,
    routing::{delete, get, patch, post, put},
};
use std::time::Duration;

async fn security_headers_middleware(request: Request<Body>, next: Next) -> Response {
    let is_api_path = request.uri().path().starts_with("/api/");
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("strict-origin-when-cross-origin"),
    );
    if is_api_path && !headers.contains_key(header::CACHE_CONTROL) {
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    response
}

pub fn create_router(state: AppState) -> Router {
    let dev_or_test = state.config.is_dev_or_test_env();
    let auth_limiter = RateLimiter::new(
        state.config.auth_rate_limit_per_min(),
        Duration::from_secs(60),
        dev_or_test,
    );
    let public_limiter = RateLimiter::new(
        state.config.public_rate_limit_per_min(),
        Duration::from_secs(60),
        dev_or_test,
    );

    let auth_limited = Router::new()
        .route("/api/v1/auth/login", post(auth::login))
        .route("/api/v1/auth/refresh", post(auth::refresh))
        .route("/api/v1/auth/logout", post(auth::logout))
        .route(
            "/api/v1/auth/firebase/exchange",
            post(auth::firebase_exchange),
        )
        .route("/api/v1/auth/forgot-password", post(auth::forgot_password))
        .route("/api/v1/auth/reset-password", post(auth::reset_password))
        .route("/api/v1/admin/auth/login", post(admin::admin_login))
        .route("/api/v1/admin/auth/mfa/enroll", post(admin::admin_mfa_enroll))
        .route("/api/v1/admin/auth/mfa/verify", post(admin::admin_mfa_verify))
        .route("/api/v1/admin/auth/me", get(admin::admin_me))
        .route("/api/v1/admin/auth/logout", post(admin::admin_logout))
        .layer(from_fn_with_state(auth_limiter, rate_limit_middleware));

    let public_limited = Router::new()
        .route(
            "/api/v1/auth/invites/{token}",
            get(employee_portal::preview_invite_handler),
        )
        .route(
            "/api/v1/auth/invites/{token}/accept",
            post(employee_portal::accept_invite_handler),
        )
        .route(
            "/api/v1/public/portal/{token}",
            get(portal::get_public_portal_view),
        )
        .route(
            "/api/v1/public/portal/{token}/logo",
            get(portal::get_public_portal_logo_handler),
        )
        .route(
            "/api/v1/public/portal/{token}/respond",
            post(portal::respond_public_quote),
        )
        .route(
            "/api/v1/public/portal/{token}/pay",
            post(portal::pay_public_invoice),
        )
        .route(
            "/api/v1/public/portal/{token}/otp/request",
            post(portal::request_public_portal_otp),
        )
        .route(
            "/api/v1/public/portal/{token}/otp/verify",
            post(portal::verify_public_portal_otp),
        )
        .route(
            "/api/v1/public/portal/{token}/receipt",
            get(portal::get_public_portal_receipt_handler),
        )
        .route(
            "/api/v1/public/portal/{token}/pdf",
            get(portal::get_public_portal_pdf_handler),
        )
        .layer(from_fn_with_state(public_limiter, rate_limit_middleware));

    Router::new()
        .route("/health", get(health::health_check))
        .route("/healthz", get(health::health_check))
        .route("/ready", get(health::readiness_check))
        .route("/api/v1/auth/me", get(auth::me))
        .route("/api/v1/auth/sessions", get(auth::list_sessions))
        .route(
            "/api/v1/auth/sessions/revoke-others",
            post(auth::revoke_other_sessions),
        )
        .route(
            "/api/v1/auth/sessions/{session_id}",
            delete(auth::revoke_user_session),
        )
        .route(
            "/api/v1/auth/security-activity",
            get(auth::security_activity),
        )
        .route(
            "/api/v1/observability/test-event",
            post(observability::test_observability_event),
        )
        .route(
            "/api/v1/observability/test-error",
            get(observability::test_observability_error),
        )
        .route(
            "/api/v1/organizations",
            get(organizations::list_organizations).post(organizations::create_organization),
        )
        .route(
            "/api/v1/organizations/{org_id}",
            get(organizations::get_organization)
                .put(organizations::update_organization)
                .delete(tenant::delete_organization),
        )
        .route(
            "/api/v1/organizations/{org_id}/members",
            get(organizations::list_members).post(organizations::add_member),
        )
        .route(
            "/api/v1/organizations/{org_id}/members/{user_id}/role",
            put(organizations::update_member_role),
        )
        .route(
            "/api/v1/organizations/{org_id}/members/{user_id}/password",
            put(organizations::reset_member_password),
        )
        .route(
            "/api/v1/organizations/{org_id}/members/{user_id}",
            delete(organizations::remove_member),
        )
        .route(
            "/api/v1/organizations/{org_id}/modules",
            get(organizations::get_org_modules).put(organizations::update_org_modules),
        )
        .route(
            "/api/v1/organizations/{org_id}/apply-preset",
            post(organizations::apply_preset),
        )
        .route("/api/v1/organizations/{org_id}/clients/search", get(clients::search_clients))
        .route(
            "/api/v1/organizations/{org_id}/clients",
            get(clients::list_clients).post(clients::create_client),
        )
        .route(
            "/api/v1/organizations/{org_id}/clients/import",
            post(clients::import_clients_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/clients/{client_id}",
            put(clients::update_client).delete(clients::delete_client),
        )
        .route("/api/v1/organizations/{org_id}/clients/{client_id}/archive", post(clients::archive_client))
        .route("/api/v1/organizations/{org_id}/clients/{client_id}/restore", post(clients::restore_client))
        .route(
            "/api/v1/organizations/{org_id}/clients/{client_id}/overview",
            get(clients::get_client_overview),
        )
        .route(
            "/api/v1/organizations/{org_id}/clients/{client_id}/template-defaults",
            get(document_templates::get_client_template_defaults)
                .put(document_templates::set_client_template_default),
        )
        .route(
            "/api/v1/organizations/{org_id}/custom-fields",
            get(custom_fields::list_custom_fields).post(custom_fields::create_custom_field),
        )
        .route("/api/v1/organizations/{org_id}/projects/search", get(projects::search_projects))
        .route(
            "/api/v1/organizations/{org_id}/projects",
            get(projects::list_projects).post(projects::create_project),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/profitability-summary",
            get(projects::get_portfolio_profitability_summary),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/repair-converted",
            get(projects::preview_repair_converted).post(projects::apply_repair_converted),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/affected-contract-invoices",
            get(projects::get_affected_contract_invoices),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}",
            get(projects::get_project)
                .put(projects::update_project)
                .delete(projects::delete_project),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}/profitability",
            get(projects::get_project_profitability),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}/budget",
            get(budgets::get_project_budget).put(budgets::update_project_budget),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}/budget/lines",
            post(budgets::create_project_budget_line),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}/budget/lines/{line_id}",
            put(budgets::update_project_budget_line).delete(budgets::delete_project_budget_line),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}/authorize",
            post(projects::authorize_project),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}/documents",
            get(projects::list_project_documents).post(projects::create_project_document),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}/documents/{doc_id}",
            delete(projects::delete_project_document),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}/attachments",
            get(attachments::list_project_attachments).post(attachments::upload_project_attachment),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}/assignments",
            get(assignments::list_project_assignments).post(assignments::create_project_assignment),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}/assignments/{assignment_id}",
            put(assignments::update_project_assignment)
                .delete(assignments::delete_project_assignment),
        )
        .route("/api/v1/organizations/{org_id}/projects/{project_id}/archive", post(projects::archive_project))
        .route("/api/v1/organizations/{org_id}/projects/{project_id}/restore", post(projects::restore_project))
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}/expenses",
            get(expenses::list_expenses).post(expenses::create_expense),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/{project_id}/expenses/{expense_id}",
            put(expenses::update_expense).delete(expenses::delete_expense),
        )
        .route(
            "/api/v1/organizations/{org_id}/expenses/{expense_id}",
            delete(expenses::delete_expense_by_id),
        )
        .route(
            "/api/v1/organizations/{org_id}/operating-expenses",
            get(expenses::list_operating_expenses_handler)
                .post(expenses::create_operating_expense_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/operating-expenses/{expense_id}",
            delete(expenses::delete_operating_expense_handler),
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
            "/api/v1/organizations/{org_id}/milestones/{milestone_id}",
            delete(milestones::delete_milestone_by_id),
        )
        .route("/api/v1/organizations/{org_id}/project-record-archives/{kind}", get(project_archives::list))
        .route("/api/v1/organizations/{org_id}/project-record-archives/{kind}/{id}/archive", post(project_archives::archive))
        .route("/api/v1/organizations/{org_id}/project-record-archives/{kind}/{id}/restore", post(project_archives::restore))
        .route("/api/v1/organizations/{org_id}/contract-record-archives/{kind}", get(contract_archives::list))
        .route("/api/v1/organizations/{org_id}/contract-record-archives/{kind}/{id}", delete(contract_archives::delete))
        .route("/api/v1/organizations/{org_id}/contract-record-archives/{kind}/{id}/archive", post(contract_archives::archive))
        .route("/api/v1/organizations/{org_id}/contract-record-archives/{kind}/{id}/restore", post(contract_archives::restore))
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
            "/api/v1/organizations/{org_id}/contracts/{contract_id}/change-orders",
            get(contracts::list_change_orders).post(contracts::create_change_order),
        )
        .route(
            "/api/v1/organizations/{org_id}/contracts/{contract_id}/change-orders/{change_order_id}",
            put(contracts::update_change_order).delete(contracts::delete_change_order),
        )
        .route(
            "/api/v1/organizations/{org_id}/contracts/{contract_id}/change-orders/{change_order_id}/status",
            post(contracts::update_change_order_status),
        )
        .route(
            "/api/v1/organizations/{org_id}/contracts/{contract_id}/unbilled-work",
            get(contracts::get_contract_unbilled_work),
        )
        .route(
            "/api/v1/organizations/{org_id}/contracts/{contract_id}/generate-invoice",
            post(contracts::generate_contract_invoice),
        )
        .route(
            "/api/v1/organizations/{org_id}/contracts/{contract_id}/trade-rates",
            get(contracts::list_trade_rates).post(contracts::create_trade_rate),
        )
        .route(
            "/api/v1/organizations/{org_id}/contracts/{contract_id}/trade-rates/{rate_id}",
            put(contracts::update_trade_rate).delete(contracts::delete_trade_rate),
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
            get(documents::get_document).put(documents::update_document).delete(documents::remove_document),
        )
        .route("/api/v1/organizations/{org_id}/documents/{document_id}/archive", post(documents::archive_document))
        .route("/api/v1/organizations/{org_id}/documents/{document_id}/restore", post(documents::restore_document))
        .route(
            "/api/v1/organizations/{org_id}/documents/{document_id}/status",
            patch(documents::update_document_status).put(documents::update_document_status),
        )
        .route(
            "/api/v1/organizations/{org_id}/documents/{document_id}/transitions",
            get(documents::get_document_transitions),
        )
        .route(
            "/api/v1/organizations/{org_id}/documents/{document_id}/reference",
            post(documents::prepare_document_reference),
        )
        .route(
            "/api/v1/organizations/{org_id}/documents/{document_id}/pdf",
            post(documents::upload_document_pdf).get(documents::get_document_pdf),
        )
        .route(
            "/api/v1/organizations/{org_id}/branding/{asset_type}",
            post(branding::upload_branding_asset),
        )
        .route(
            "/api/v1/organizations/{org_id}/letters",
            get(letters::list_letters).post(letters::create_letter_handler),
        )
        .route("/api/v1/organizations/{org_id}/letters/drafts", get(letters::list_drafts).post(letters::create_draft))
        .route("/api/v1/organizations/{org_id}/letters/drafts/{draft_id}", get(letters::get_draft).put(letters::update_draft).delete(letters::delete_draft))
        .route("/api/v1/organizations/{org_id}/letters/drafts/{draft_id}/complete", post(letters::complete_draft))
        .route("/api/v1/organizations/{org_id}/letters/drafts/{draft_id}/archive", post(letters::archive_draft))
        .route("/api/v1/organizations/{org_id}/letters/drafts/{draft_id}/restore", post(letters::restore_draft))
        .route(
            "/api/v1/organizations/{org_id}/letters/{letter_id}/pdf",
            get(letters::get_letter_pdf),
        )
        .route(
            "/api/v1/organizations/{org_id}/letters/{letter_id}",
            get(letters::get_letter)
                .put(letters::update_letter)
                .delete(letters::delete_letter),
        )
        .route("/api/v1/organizations/{org_id}/letters/{letter_id}/archive", post(letters::archive_letter))
        .route("/api/v1/organizations/{org_id}/letters/{letter_id}/restore", post(letters::restore_letter))
        .route(
            "/api/v1/organizations/{org_id}/quotes/analytics",
            get(documents::get_quote_analytics),
        )
        .route(
            "/api/v1/organizations/{org_id}/quotes/approval-policy",
            get(documents::get_quote_approval_policy)
                .put(documents::update_quote_approval_policy),
        )
        .route(
            "/api/v1/organizations/{org_id}/quotes/{quote_id}/revisions",
            get(documents::list_quote_revisions).post(documents::create_quote_revision),
        )
        .route(
            "/api/v1/organizations/{org_id}/quotes/{quote_id}/revisions/compare",
            get(documents::compare_quote_revisions),
        )
        .route(
            "/api/v1/organizations/{org_id}/quotes/{quote_id}/issue",
            post(documents::issue_quote_revision),
        )
        .route(
            "/api/v1/organizations/{org_id}/quotes/{quote_id}/reopen",
            post(documents::reopen_quote),
        )
        .route(
            "/api/v1/organizations/{org_id}/quotes/{quote_id}/internal-approve",
            post(documents::internal_approve_quote),
        )
        .route(
            "/api/v1/organizations/{org_id}/quotes/{quote_id}/internal-reject",
            post(documents::internal_reject_quote),
        )
        .route(
            "/api/v1/organizations/{org_id}/quotes/{quote_id}/withdraw",
            post(documents::withdraw_quote),
        )
        .route(
            "/api/v1/organizations/{org_id}/quotes/{quote_id}/manual-decision",
            post(documents::record_manual_quote_decision),
        )
        .route(
            "/api/v1/organizations/{org_id}/quotes/{quote_id}/commercial",
            patch(documents::update_quote_commercial),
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
            "/api/v1/organizations/{org_id}/invoices/{invoice_id}/credit-notes",
            post(documents::create_credit_note),
        )
        .route(
            "/api/v1/organizations/{org_id}/payments/allocate",
            post(payments::allocate_payment),
        )
        .route(
            "/api/v1/organizations/{org_id}/payments/{payment_id}/allocations",
            get(payments::get_payment_allocations),
        )
        .route("/api/v1/organizations/{org_id}/payment-archives", get(payments::archived))
        .route("/api/v1/organizations/{org_id}/payment-reversals", get(payments::reversals))
        .route("/api/v1/organizations/{org_id}/payments/{payment_id}/archive", post(payments::archive))
        .route("/api/v1/organizations/{org_id}/payments/{payment_id}/restore", post(payments::restore))
        .route("/api/v1/organizations/{org_id}/payments/{payment_id}/reverse", post(payments::reverse))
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
        // Workforce & Payroll (Domain 5)
        .route(
            "/api/v1/organizations/{org_id}/employees",
            get(employees::list_employees).post(employees::create_employee),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/import",
            post(employees::import_employees_handler),
        )
        .route("/api/v1/organizations/{org_id}/employees/lookup", get(employees::lookup_employees))
        .route("/api/v1/organizations/{org_id}/employees/archived", get(employees::archived_employees))
        .route(
            "/api/v1/organizations/{org_id}/employees/compensation-conflicts",
            get(employees::list_compensation_conflicts_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/compensation-conflicts/resolve",
            post(employees::resolve_compensation_conflict_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}",
            get(employees::get_employee_handler)
                .put(employees::update_employee)
                .delete(employees::delete_employee_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}/pii",
            get(employees::get_employee_pii_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}/terminate",
            post(employees::terminate_employee_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}/archive",
            post(employees::archive_employee_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}/restore",
            post(employees::restore_employee_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/departments",
            get(employees::list_departments_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}/assignments",
            get(employees::list_employee_assignments_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}/documents",
            get(employees::list_employee_documents_handler).post(employees::create_employee_document_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}/documents/{doc_id}",
            delete(employees::delete_employee_document_handler),
        )
        .route("/api/v1/organizations/{org_id}/employee-file-archives/{kind}", get(employee_file_archives::list))
        .route("/api/v1/organizations/{org_id}/employee-file-archives/{kind}/{id}", delete(employee_file_archives::delete))
        .route("/api/v1/organizations/{org_id}/employee-file-archives/{kind}/{id}/archive", post(employee_file_archives::archive))
        .route("/api/v1/organizations/{org_id}/employee-file-archives/{kind}/{id}/restore", post(employee_file_archives::restore))
        .route("/api/v1/organizations/{org_id}/compensation-archives", get(compensation_archives::list))
        .route("/api/v1/organizations/{org_id}/compensation-archives/{id}/archive", post(compensation_archives::archive))
        .route("/api/v1/organizations/{org_id}/compensation-archives/{id}/restore", post(compensation_archives::restore))
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}/compensations",
            get(employees::list_compensations_handler).post(employees::create_compensation_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}/compensations/active",
            get(employees::get_active_compensation_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}/compensations/{comp_id}",
            put(employees::update_compensation_handler).delete(employees::delete_compensation_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/leaves",
            get(employees::list_leaves_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}/leaves",
            post(employees::create_employee_leave_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/leaves/{leave_id}/status",
            patch(employees::update_leave_status_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}/attachments",
            get(employees::get_employee_attachments_handler).post(attachments::upload_attachment),
        )
        .route(
            "/api/v1/organizations/{org_id}/attachments/{attachment_id}/content",
            get(attachments::get_attachment_content),
        )
        .route(
            "/api/v1/organizations/{org_id}/attachments/{attachment_id}",
            delete(attachments::delete_attachment),
        )
        // Employee Financials
        .route(
            "/api/v1/organizations/{org_id}/advances",
            get(employee_financials::list_advances_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}/advances",
            post(employee_financials::create_advance_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/advances/{advance_id}",
            get(employee_financials::get_advance_handler)
                .put(employee_financials::update_advance_handler)
                .delete(employee_financials::delete_advance_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/advances/{advance_id}/disburse",
            post(employee_financials::disburse_advance_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/advances/{advance_id}/repay",
            post(employee_financials::repay_advance_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/loans",
            get(employee_financials::list_loans_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}/loans",
            post(employee_financials::create_loan_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/loans/{loan_id}",
            get(employee_financials::get_loan_handler)
                .put(employee_financials::update_loan_handler)
                .delete(employee_financials::delete_loan_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/loans/{loan_id}/disburse",
            post(employee_financials::disburse_loan_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/loans/{loan_id}/repay",
            post(employee_financials::repay_loan_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/reimbursements",
            get(employee_financials::list_reimbursements_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}/reimbursements",
            post(employee_financials::create_reimbursement_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/reimbursements/{claim_id}",
            get(employee_financials::get_reimbursement_handler)
                .put(employee_financials::update_reimbursement_handler)
                .delete(employee_financials::delete_reimbursement_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/reimbursements/{claim_id}/submit",
            post(employee_financials::submit_reimbursement_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/reimbursements/{claim_id}/approve",
            post(employee_financials::approve_reimbursement_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/reimbursements/{claim_id}/reject",
            post(employee_financials::reject_reimbursement_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/reimbursements/{claim_id}/pay",
            post(employee_financials::pay_reimbursement_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}/financial-summary",
            get(employee_financials::get_employee_financial_summary_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}/ledger",
            get(employee_financials::get_employee_ledger_handler),
        )
        // Timesheets
        .route("/api/v1/organizations/{org_id}/employee-financial-archives/{kind}", get(employee_financials::list_archived_financial_records_handler))
        .route("/api/v1/organizations/{org_id}/employee-financial-archives/{kind}/{id}/archive", post(employee_financials::archive_financial_record_handler))
        .route("/api/v1/organizations/{org_id}/employee-financial-archives/{kind}/{id}/restore", post(employee_financials::restore_financial_record_handler))
        .route(
            "/api/v1/organizations/{org_id}/timesheets",
            get(timesheets::list_timesheets_handler).post(timesheets::create_timesheet_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/timesheets/import",
            post(timesheets::import_timesheets_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/timesheets/summary",
            get(timesheets::get_timesheets_summary_handler),
        )
        .route("/api/v1/organizations/{org_id}/timesheets/archived", get(timesheets::list_archived_timesheets_handler))
        .route("/api/v1/organizations/{org_id}/timesheets/{timesheet_id}/archive", post(timesheets::archive_timesheet_handler))
        .route("/api/v1/organizations/{org_id}/timesheets/{timesheet_id}/restore", post(timesheets::restore_timesheet_handler))
        .route(
            "/api/v1/organizations/{org_id}/timesheets/{timesheet_id}",
            get(timesheets::get_timesheet_handler)
                .put(timesheets::update_timesheet_handler)
                .delete(timesheets::delete_timesheet_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/timesheets/status",
            post(timesheets::update_timesheet_status_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/timesheets/bulk-approve",
            post(timesheets::safe_bulk_approve_timesheets_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/timesheets/bulk-log",
            post(timesheets::bulk_log_timesheets_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/timesheets/week",
            post(timesheets::save_timesheet_week_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/timesheets/preview",
            post(timesheets::preview_timesheet_week_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/workforce-policies",
            get(workforce_policy::list_workforce_policies_handler)
                .post(workforce_policy::create_workforce_policy_version_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/workforce-policies/effective",
            get(workforce_policy::get_effective_workforce_policy_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/workforce-policies/backfill-dry-run",
            get(workforce_policy::backfill_dry_run_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/workforce-policies/backfill",
            post(workforce_policy::execute_backfill_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/workforce-policies/{version_id}/cancel",
            post(workforce_policy::cancel_workforce_policy_version_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/org-schedules",
            get(workforce_policy::list_org_schedules_handler)
                .post(workforce_policy::create_org_schedule_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/org-schedules/{schedule_id}",
            put(workforce_policy::update_org_schedule_handler)
                .delete(workforce_policy::delete_org_schedule_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/timesheets/client-sign",
            post(timesheets::client_sign_timesheets_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/timesheets/waive-signature",
            post(timesheets::waive_timesheet_signatures_handler),
        )
        // Worker self-service
        .route(
            "/api/v1/organizations/{org_id}/employees/{employee_id}/invite",
            get(employee_portal::employee_invite_status_handler)
                .post(employee_portal::invite_employee_handler)
                .delete(employee_portal::revoke_employee_invite_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/me",
            get(employee_portal::my_profile_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/me/projects",
            get(employee_portal::my_projects_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/me/timesheets",
            get(employee_portal::my_timesheets_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/me/timesheets/week",
            post(employee_portal::my_save_week_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/me/workforce-policy",
            get(workforce_policy::my_workforce_policy_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/me/timesheets/submit",
            post(employee_portal::my_submit_week_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/me/team/timesheets",
            get(employee_portal::my_team_timesheets_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/me/team/timesheets/status",
            post(employee_portal::my_team_status_handler),
        )
        // Payroll
        .route(
            "/api/v1/organizations/{org_id}/payroll-runs",
            get(payroll::list_payroll_runs_handler).post(payroll::create_payroll_run_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/payroll-runs/capabilities",
            get(payroll::get_payroll_capabilities_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/payroll-runs/summary",
            get(payroll::get_payroll_runs_summary_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/payroll-runs/{run_id}",
            get(payroll::get_payroll_run_handler)
                .put(payroll::update_payroll_run_handler)
                .delete(payroll::delete_payroll_run_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/payroll-runs/{run_id}/calculate",
            post(payroll::calculate_payroll_run_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/payroll-runs/{run_id}/readiness",
            get(payroll::get_payroll_run_readiness_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/payroll-runs/{run_id}/approve",
            post(payroll::approve_payroll_run_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/payroll-runs/{run_id}/pay",
            post(payroll::pay_payroll_run_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/payroll-runs/{run_id}/cancel",
            post(payroll::cancel_payroll_run_handler),
        )
        .route("/api/v1/organizations/{org_id}/payroll-runs/{run_id}/archive", post(payroll::archive_payroll_run_handler))
        .route("/api/v1/organizations/{org_id}/payroll-runs/{run_id}/restore", post(payroll::restore_payroll_run_handler))
        .route(
            "/api/v1/organizations/{org_id}/payroll-runs/{run_id}/reverse-payment",
            post(payroll::reverse_payroll_payment_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/payslips",
            get(payroll::list_payslips_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/payslips/{payslip_id}",
            get(payroll::get_payslip_handler).put(payroll::update_payslip_handler),
        )
        .route("/api/v1/organizations/{org_id}/payroll-setup-archives/{kind}", get(payroll_setup_archives::list))
        .route("/api/v1/organizations/{org_id}/payroll-setup-archives/{kind}/{id}/archive", post(payroll_setup_archives::archive))
        .route("/api/v1/organizations/{org_id}/payroll-setup-archives/{kind}/{id}/restore", post(payroll_setup_archives::restore))
        .route(
            "/api/v1/organizations/{org_id}/pay-groups",
            get(payroll::list_pay_groups_handler).post(payroll::create_pay_group_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/pay-groups/{group_id}",
            get(payroll::get_pay_group_handler)
                .put(payroll::update_pay_group_handler)
                .delete(payroll::delete_pay_group_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/pay-rate-rules",
            get(payroll::list_pay_rate_rules_handler).post(payroll::create_pay_rate_rule_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/pay-rate-rules/{rule_id}",
            delete(payroll::delete_pay_rate_rule_handler),
        )
        // Retail Items
        .route(
            "/api/v1/organizations/{org_id}/items",
            get(retail_items::list_items).post(retail_items::create_item),
        )
        .route(
            "/api/v1/organizations/{org_id}/items/categories",
            get(retail_items::list_categories),
        )
        .route(
            "/api/v1/organizations/{org_id}/items/suggest-sku",
            get(retail_items::suggest_sku),
        )
        .route(
            "/api/v1/organizations/{org_id}/items/import",
            post(retail_items::import_items),
        )
        .route(
            "/api/v1/organizations/{org_id}/items/{item_id}",
            get(retail_items::get_item)
                .put(retail_items::update_item)
                .delete(retail_items::delete_item),
        )
        .route(
            "/api/v1/organizations/{org_id}/items/{item_id}/price",
            patch(retail_items::update_item_price),
        )
        .route(
            "/api/v1/organizations/{org_id}/items/{item_id}/archive",
            post(retail_items::archive_item),
        )
        .route(
            "/api/v1/organizations/{org_id}/items/{item_id}/restore",
            post(retail_items::restore_item),
        )
        // Retail Stock
        .route(
            "/api/v1/organizations/{org_id}/stock-movements",
            get(retail_stock::list_stock_movements).post(retail_stock::record_stock_movement),
        )
        .route(
            "/api/v1/organizations/{org_id}/stock/summary",
            get(retail_stock::stock_summary),
        )
        // Price Lists
        .route(
            "/api/v1/organizations/{org_id}/price-lists",
            get(price_lists::list_price_lists).post(price_lists::create_price_list),
        )
        .route(
            "/api/v1/organizations/{org_id}/price-lists/assignments",
            get(price_lists::list_assignments),
        )
        .route(
            "/api/v1/organizations/{org_id}/price-lists/{price_list_id}",
            get(price_lists::get_price_list)
                .put(price_lists::update_price_list)
                .delete(price_lists::delete_price_list),
        )
        .route(
            "/api/v1/organizations/{org_id}/price-lists/{price_list_id}/archive",
            post(price_lists::archive_price_list),
        )
        .route(
            "/api/v1/organizations/{org_id}/price-lists/{price_list_id}/restore",
            post(price_lists::restore_price_list),
        )
        .route(
            "/api/v1/organizations/{org_id}/price-lists/{price_list_id}/items",
            get(price_lists::list_price_list_items).put(price_lists::update_price_list_items),
        )
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/{client_id}/price-list",
            put(price_lists::assign_customer_price_list),
        )
        // Goods Ledger
        .route(
            "/api/v1/organizations/{org_id}/goods-ledger",
            get(goods_ledger::list_goods_ledger),
        )
        .route(
            "/api/v1/organizations/{org_id}/goods-ledger/summary",
            get(goods_ledger::goods_ledger_summary),
        )
        .route("/api/v1/organizations/{org_id}/goods-ledger/archived", get(goods_ledger::list_archived_goods_handler))
        .route("/api/v1/organizations/{org_id}/goods-ledger/{entry_id}/archive", post(goods_ledger::archive_goods_handler))
        .route("/api/v1/organizations/{org_id}/goods-ledger/{entry_id}/restore", post(goods_ledger::restore_goods_handler))
        .route(
            "/api/v1/organizations/{org_id}/goods-ledger/receipts",
            post(goods_ledger::record_goods_receipt),
        )
        .route(
            "/api/v1/organizations/{org_id}/goods-ledger/{goods_entry_id}/releases",
            post(goods_ledger::record_goods_release),
        )
        .route(
            "/api/v1/organizations/{org_id}/goods-ledger/{entry_id}",
            put(goods_ledger::update_goods_entry).delete(goods_ledger::delete_goods_entry),
        )
        // Customer Accounts
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts",
            get(customer_accounts::list_customer_accounts),
        )
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/overview",
            get(customer_accounts::get_customer_accounts_overview),
        )
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/payments",
            get(customer_accounts::list_account_payments),
        )
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/walk-in",
            post(customer_accounts::get_walk_in_client),
        )
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/import",
            post(customer_accounts::import_customers),
        )
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/{client_id}/statement",
            get(customer_accounts::get_customer_statement),
        )
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/{client_id}/sales",
            post(customer_accounts::record_sale),
        )
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/{client_id}/payments",
            post(customer_accounts::record_customer_payment),
        )
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/{client_id}/settlement-preview",
            get(customer_accounts::preview_settlement),
        )
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/{client_id}/credit-check",
            get(customer_accounts::get_credit_check),
        )
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/{client_id}/credit-terms",
            put(customer_accounts::set_credit_terms),
        )
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/{client_id}/returns",
            post(customer_accounts::record_return),
        )
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/{client_id}/opening-balance",
            post(customer_accounts::set_opening_balance),
        )
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/{client_id}/adjustments",
            post(customer_accounts::record_account_adjustment),
        )
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/{client_id}/refunds",
            post(customer_accounts::record_refund),
        )
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/entries/{account_entry_id}/void",
            post(customer_accounts::void_account_entry),
        )
        // Sales
        .route(
            "/api/v1/organizations/{org_id}/sales",
            get(sales::list_sales),
        )
        .route(
            "/api/v1/organizations/{org_id}/sales/summary",
            get(sales::get_sales_summary),
        )
        .route(
            "/api/v1/organizations/{org_id}/sales/{entry_id}",
            get(sales::get_sale),
        )
        // Tax rates
        .route(
            "/api/v1/organizations/{org_id}/tax-rates",
            get(tax_rates::list_tax_rates).post(tax_rates::create_tax_rate),
        )
        .route("/api/v1/organizations/{org_id}/tax-rates/archived", get(tax_rates::list_archived_tax_rates))
        .route("/api/v1/organizations/{org_id}/tax-rates/{tax_rate_id}/archive", post(tax_rates::archive_tax_rate))
        .route("/api/v1/organizations/{org_id}/tax-rates/{tax_rate_id}/restore", post(tax_rates::restore_tax_rate))
        .route(
            "/api/v1/organizations/{org_id}/tax-rates/{tax_rate_id}",
            put(tax_rates::update_tax_rate).delete(tax_rates::delete_tax_rate),
        )
        // Document templates
        .route(
            "/api/v1/organizations/{org_id}/document-imports",
            get(document_imports::list_import_jobs).post(document_imports::create_import_job),
        )
        .route(
            "/api/v1/organizations/{org_id}/document-imports/events",
            get(document_imports::stream_import_events),
        )
        .route(
            "/api/v1/organizations/{org_id}/document-imports/{job_id}",
            get(document_imports::get_import_job),
        )
        .route(
            "/api/v1/organizations/{org_id}/document-imports/{job_id}/commit",
            post(document_imports::commit_import_job),
        )
        .route("/api/v1/organizations/{org_id}/document-template-archives", get(document_templates::list_archived_document_templates))
        .route("/api/v1/organizations/{org_id}/document-templates/{template_id}/archive", post(document_templates::archive_document_template))
        .route("/api/v1/organizations/{org_id}/document-templates/{template_id}/restore", post(document_templates::restore_document_template))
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
        .route(
            "/api/v1/organizations/{org_id}/document-templates/{template_id}",
            get(document_templates::get_document_template)
                .put(document_templates::update_document_template)
                .delete(document_templates::delete_document_template),
        )
        // Reports
        .route(
            "/api/v1/organizations/{org_id}/reports/aging",
            get(reports::report_aging),
        )
        .route(
            "/api/v1/organizations/{org_id}/reports/sales-by",
            get(reports::report_sales_by),
        )
        .route(
            "/api/v1/organizations/{org_id}/reports/profit-margin",
            get(reports::report_profit_margin),
        )
        .route(
            "/api/v1/organizations/{org_id}/reports/stock-valuation",
            get(reports::report_stock_valuation),
        )
        .route(
            "/api/v1/organizations/{org_id}/reports/tax-summary",
            get(reports::report_tax_summary),
        )
        .route(
            "/api/v1/organizations/{org_id}/reports/daily-close/history",
            get(reports::list_daily_closes),
        )
        .route(
            "/api/v1/organizations/{org_id}/reports/daily-close",
            get(reports::get_daily_close).post(reports::post_daily_close),
        )
        .route(
            "/api/v1/organizations/{org_id}/reports/daily-close/{close_date}/reopen",
            post(reports::post_reopen_day),
        )
        // Suppliers & Accounts Payable
        .route(
            "/api/v1/organizations/{org_id}/suppliers",
            get(suppliers::list).post(suppliers::create),
        )
        .route(
            "/api/v1/organizations/{org_id}/suppliers/import",
            post(suppliers::import_suppliers_handler),
        )
        .route("/api/v1/organizations/{org_id}/suppliers/archived", get(suppliers::archived))
        .route(
            "/api/v1/organizations/{org_id}/suppliers/{supplier_id}",
            get(suppliers::detail)
                .patch(suppliers::update)
                .delete(suppliers::remove),
        )
        .route(
            "/api/v1/organizations/{org_id}/suppliers/{supplier_id}/bills",
            post(suppliers::create_bill),
        )
        .route("/api/v1/organizations/{org_id}/suppliers/{supplier_id}/archive", post(suppliers::archive_supplier))
        .route("/api/v1/organizations/{org_id}/suppliers/{supplier_id}/restore", post(suppliers::restore_supplier))
        .route(
            "/api/v1/organizations/{org_id}/suppliers/{supplier_id}/payments",
            post(suppliers::create_payment),
        )
        .route(
            "/api/v1/organizations/{org_id}/suppliers/{supplier_id}/entries/{entry_id}",
            put(suppliers::update_entry),
        )
        .route(
            "/api/v1/organizations/{org_id}/suppliers/{supplier_id}/entries/{entry_id}/void",
            post(suppliers::void_entry),
        )
        .route(
            "/api/v1/organizations/{org_id}/suppliers/{supplier_id}/attachments",
            get(suppliers::list_attachments).post(attachments::upload_supplier_attachment),
        )
        // POS Shifts & Cash Drawer Reconciliation
        .route(
            "/api/v1/organizations/{org_id}/shifts",
            get(shifts::list),
        )
        .route(
            "/api/v1/organizations/{org_id}/shifts/open",
            post(shifts::open),
        )
        .route(
            "/api/v1/organizations/{org_id}/shifts/{shift_id}/close",
            post(shifts::close),
        )
        // Recurring Invoices & Retainers
        .route(
            "/api/v1/organizations/{org_id}/recurring-invoices",
            get(recurring::list).post(recurring::create),
        )
        .route(
            "/api/v1/organizations/{org_id}/recurring-invoices/{id}",
            put(recurring::update)
                .patch(recurring::toggle)
                .delete(recurring::remove),
        )
        .route("/api/v1/organizations/{org_id}/recurring-invoices/{id}/archive", post(recurring::archive))
        .route("/api/v1/organizations/{org_id}/recurring-invoices/{id}/restore", post(recurring::restore))
        .route(
            "/api/v1/organizations/{org_id}/recurring-invoices/{id}/generate",
            post(recurring::generate),
        )
        // Exports
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/export",
            get(exports::export_customers),
        )
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/payments/export",
            get(exports::export_account_payments),
        )
        .route(
            "/api/v1/organizations/{org_id}/customer-accounts/{client_id}/statement/export",
            get(exports::export_customer_statement),
        )
        .route(
            "/api/v1/organizations/{org_id}/sales/export/daybook",
            get(exports::export_sales_daybook),
        )
        .route(
            "/api/v1/organizations/{org_id}/sales/export/tally",
            get(exports::export_sales_tally),
        )
        .route(
            "/api/v1/organizations/{org_id}/sales/export",
            get(exports::export_sales),
        )
        .route(
            "/api/v1/organizations/{org_id}/items/export",
            get(exports::export_items),
        )
        .route(
            "/api/v1/organizations/{org_id}/stock/export",
            get(exports::export_stock),
        )
        .route(
            "/api/v1/organizations/{org_id}/price-lists/{price_list_id}/export",
            get(exports::export_price_list_prices),
        )
        .route(
            "/api/v1/organizations/{org_id}/goods-ledger/export",
            get(exports::export_goods_held),
        )
        .route(
            "/api/v1/organizations/{org_id}/invoices/export",
            get(exports::export_invoices),
        )
        .route(
            "/api/v1/organizations/{org_id}/quotes/export",
            get(exports::export_quotes),
        )
        .route(
            "/api/v1/organizations/{org_id}/credit-notes/export",
            get(exports::export_credit_notes),
        )
        .route(
            "/api/v1/organizations/{org_id}/payments/export",
            get(exports::export_invoice_payments),
        )
        .route(
            "/api/v1/organizations/{org_id}/purchases/export",
            get(exports::export_purchases),
        )
        .route(
            "/api/v1/organizations/{org_id}/suppliers/export",
            get(exports::export_suppliers),
        )
        .route(
            "/api/v1/organizations/{org_id}/clients/export",
            get(exports::export_clients),
        )
        .route(
            "/api/v1/organizations/{org_id}/employees/export",
            get(exports::export_employees),
        )
        .route(
            "/api/v1/organizations/{org_id}/projects/export",
            get(exports::export_projects),
        )
        .route(
            "/api/v1/organizations/{org_id}/timesheets/export",
            get(exports::export_timesheets),
        )
        .route(
            "/api/v1/organizations/{org_id}/payroll-runs/{run_id}/export",
            get(exports::export_payroll_run),
        )
        .route(
            "/api/v1/organizations/{org_id}/events/export",
            get(exports::export_events),
        )
        .route(
            "/api/v1/organizations/{org_id}/exports/accounting/xero",
            get(exports::export_accounting_xero),
        )
        .route(
            "/api/v1/organizations/{org_id}/exports/accounting/quickbooks",
            get(exports::export_accounting_quickbooks),
        )
        .route(
            "/api/v1/organizations/{org_id}/exports/accounting/tally",
            get(exports::export_accounting_tally_b2b),
        )
        // Analytics & Dashboard & Events
        .route(
            "/api/v1/organizations/{org_id}/dashboard",
            get(analytics::get_dashboard),
        )
        .route(
            "/api/v1/organizations/{org_id}/events",
            get(analytics::list_events),
        )
        // Compliance V1 (P1)
        .route(
            "/api/v1/organizations/{org_id}/audit-events",
            get(compliance::list_org_audit_events),
        )
        .route(
            "/api/v1/organizations/{org_id}/legal-acceptances",
            get(compliance::list_org_acceptances),
        )
        // Compliance Governance (P2)
        .route(
            "/api/v1/organizations/{org_id}/retention-policies",
            get(compliance::get_retention_policies).post(compliance::post_retention_policy),
        )
        .route(
            "/api/v1/organizations/{org_id}/retention-policies/dry-run",
            get(compliance::get_retention_dry_run),
        )
        .route(
            "/api/v1/organizations/{org_id}/legal-holds",
            get(compliance::get_legal_holds).post(compliance::post_legal_hold),
        )
        .route(
            "/api/v1/organizations/{org_id}/legal-holds/{hold_id}/release",
            post(compliance::post_release_legal_hold),
        )
        .route(
            "/api/v1/organizations/{org_id}/privacy-requests",
            get(compliance::get_dsars).post(compliance::post_dsar),
        )
        .route(
            "/api/v1/organizations/{org_id}/privacy-requests/{dsar_id}/transition",
            post(compliance::post_dsar_transition),
        )
        .route(
            "/api/v1/organizations/{org_id}/privacy-requests/{dsar_id}/export",
            post(compliance::post_dsar_export),
        )
        .route(
            "/api/v1/organizations/{org_id}/privacy-requests/{dsar_id}/erase",
            post(compliance::post_dsar_erasure),
        )
        .route(
            "/api/v1/organizations/{org_id}/audit-checkpoints",
            get(compliance::get_audit_checkpoints).post(compliance::post_audit_checkpoint),
        )
        .route(
            "/api/v1/organizations/{org_id}/audit-checkpoints/{checkpoint_id}/verify",
            get(compliance::get_verify_audit_checkpoint),
        )
        .route(
            "/api/v1/organizations/{org_id}/audit-checkpoints/{checkpoint_id}/retry-mirror",
            post(compliance::post_retry_audit_checkpoint_mirror),
        )
        .route(
            "/api/v1/admin/legal-documents",
            get(compliance::admin_list_legal_documents)
                .post(compliance::admin_upsert_legal_document),
        )
        .route("/api/v1/admin/admins", get(admin::list_platform_admins).post(admin::upsert_platform_admin))
        .route("/api/v1/admin/auth/recovery-codes", post(admin::generate_recovery_codes))
        .route("/api/v1/admin/auth/mfa/recover", post(admin::admin_mfa_recover))
        .route("/api/v1/admin/search", get(admin::ops::global_search))
        .route("/api/v1/admin/dashboard", get(admin::ops::get_dashboard))
        .route("/api/v1/admin/dashboard/trends", get(admin::ops::get_dashboard_trends))
        .route("/api/v1/admin/notifications", get(admin::ops::list_notifications))
        .route("/api/v1/admin/health", get(admin::ops::get_platform_health))
        .route("/api/v1/admin/audit-events", get(admin::ops::list_admin_audit_events))
        .route("/api/v1/admin/security", get(admin::ops::list_admin_security))
        .route(
            "/api/v1/admin/security/sessions/{session_id}/revoke",
            post(admin::ops::revoke_admin_session),
        )
        .route(
            "/api/v1/admin/organizations",
            get(admin::orgs::list_organizations).post(admin::orgs::create_organization),
        )
        .route(
            "/api/v1/admin/organizations/{target_org_id}",
            get(admin::orgs::get_organization_detail),
        )
        .route(
            "/api/v1/admin/organizations/{target_org_id}/suspend",
            post(admin::orgs::suspend_organization),
        )
        .route(
            "/api/v1/admin/organizations/{target_org_id}/restore",
            post(admin::orgs::restore_organization),
        )
        .route(
            "/api/v1/admin/organizations/{target_org_id}/extend-trial",
            post(admin::orgs::extend_trial),
        )
        .route(
            "/api/v1/admin/organizations/{target_org_id}/grant-access",
            post(admin::orgs::grant_access),
        )
        .route(
            "/api/v1/admin/organizations/{target_org_id}/overrides",
            post(admin::orgs::create_entitlement_override),
        )
        .route(
            "/api/v1/admin/organizations/{target_org_id}/overrides/{override_id}",
            delete(admin::orgs::revoke_entitlement_override),
        )
        .route(
            "/api/v1/admin/organizations/{target_org_id}/modules/{module_id}",
            put(admin::orgs::toggle_org_module),
        )
        .route(
            "/api/v1/admin/organizations/{target_org_id}/subscription",
            post(admin::billing::update_org_subscription),
        )
        .route("/api/v1/admin/users", get(admin::users::list_users))
        .route("/api/v1/admin/users/{user_id}", get(admin::users::get_user_detail))
        .route(
            "/api/v1/admin/users/{user_id}/suspend",
            post(admin::users::suspend_user),
        )
        .route(
            "/api/v1/admin/users/{user_id}/restore",
            post(admin::users::restore_user),
        )
        .route(
            "/api/v1/admin/users/{user_id}/sessions/{session_id}/revoke",
            post(admin::users::revoke_user_session),
        )
        .route(
            "/api/v1/admin/users/{user_id}/sessions/revoke-all",
            post(admin::users::revoke_all_user_sessions),
        )
        .route(
            "/api/v1/admin/users/{user_id}/memberships/{target_org_id}",
            delete(admin::users::revoke_user_membership),
        )
        .route(
            "/api/v1/admin/plans",
            get(admin::billing::list_plans).post(admin::billing::create_plan),
        )
        .route(
            "/api/v1/admin/plans/{plan_id}/versions",
            post(admin::billing::publish_plan_version),
        )
        .route(
            "/api/v1/admin/billing/invoices",
            get(admin::billing::list_invoices).post(admin::billing::create_invoice),
        )
        .route(
            "/api/v1/admin/billing/payments",
            get(admin::billing::list_payments).post(admin::billing::record_payment),
        )
        .route(
            "/api/v1/admin/billing/payments/{payment_id}/allocate",
            post(admin::billing::allocate_payment),
        )
        .route(
            "/api/v1/admin/billing/payments/{payment_id}/refund",
            post(admin::billing::refund_payment),
        )
        .route(
            "/api/v1/admin/billing/webhooks",
            get(admin::billing::list_billing_webhooks),
        )
        .route(
            "/api/v1/admin/billing/webhooks/{webhook_id}/retry",
            post(admin::billing::retry_billing_webhook),
        )
        .route(
            "/api/v1/admin/billing/webhooks/{provider}",
            post(admin::billing::ingest_billing_webhook),
        )
        .route(
            "/api/v1/admin/ops/failed-emails",
            get(admin::ops::list_failed_emails),
        )
        .route(
            "/api/v1/admin/ops/failed-emails/{draft_id}/retry",
            post(admin::ops::retry_failed_email),
        )
        .route(
            "/api/v1/organizations/{org_id}/billing",
            get(admin::billing::get_org_self_service_billing),
        )
        .route(
            "/api/v1/organizations/{org_id}/billing/checkout",
            post(admin::billing::create_org_checkout_session),
        )
        .route(
            "/api/v1/legal-documents",
            get(compliance::get_published_legal_documents),
        )
        .route(
            "/api/v1/legal-documents/{doc_id}/accept",
            post(compliance::accept_legal_document),
        )
        .route(
            "/api/v1/consent-records",
            get(compliance::get_consents).post(compliance::post_consent),
        )
        // Tenant & API Keys & Automation
        .route(
            "/api/v1/organizations/{org_id}/export",
            get(tenant::export_organization),
        )
        .route(
            "/api/v1/organizations/{org_id}/export/bundle",
            get(tenant::export_organization_bundle),
        )
        .route(
            "/api/v1/deleted-organizations",
            get(tenant::list_deleted_organizations),
        )
        .route(
            "/api/v1/deleted-organizations/{deleted_org_id}/restore",
            post(tenant::restore_deleted_organization),
        )
        .route(
            "/api/v1/organizations/{org_id}/api-keys/scopes",
            get(tenant::list_api_key_scopes),
        )
        .route(
            "/api/v1/organizations/{org_id}/api-keys",
            get(tenant::list_api_keys).post(tenant::create_api_key),
        )
        .route(
            "/api/v1/organizations/{org_id}/api-keys/{key_id}",
            delete(tenant::revoke_api_key),
        )
        .route(
            "/api/v1/organizations/{org_id}/agent-tools",
            get(tenant::agent_tools),
        )
        .route(
            "/api/v1/organizations/{org_id}/notification-drafts",
            get(tenant::list_notification_drafts),
        )
        .route(
            "/api/v1/organizations/{org_id}/notification-drafts/{draft_id}/approve",
            post(tenant::approve_notification_draft),
        )
        .route(
            "/api/v1/organizations/{org_id}/notification-drafts/{draft_id}/dismiss",
            post(tenant::dismiss_notification_draft),
        )
        // Outbound Email, Follow-ups, Customer Portal Share Links & Public Webhooks
        .route(
            "/api/v1/organizations/{org_id}/email-settings",
            get(communications::get_email_settings).put(communications::update_email_settings),
        )
        .route(
            "/api/v1/organizations/{org_id}/email-settings/test",
            post(communications::test_email_settings),
        )
        .route(
            "/api/v1/organizations/{org_id}/email-templates",
            get(communications::list_email_templates_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/email-templates/{template_key}",
            put(communications::update_email_template_handler)
                .post(communications::restore_email_template_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/email-templates/{template_key}/preview",
            post(communications::preview_email_template_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/email-template-instances",
            get(communications::list_email_template_instances_handler)
                .post(communications::create_email_template_instance_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/email-template-instances/{template_id}",
            put(communications::update_email_template_instance_handler)
                .delete(communications::delete_email_template_instance_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/email-template-instances/{template_id}/duplicate",
            post(communications::duplicate_email_template_instance_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/email-template-instances/{template_id}/archive",
            post(communications::archive_email_template_instance_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/email-template-instances/{template_id}/restore",
            post(communications::restore_archived_email_template_instance_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/email-template-instances/{template_id}/default",
            post(communications::set_email_template_default_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/email-template-instances/{template_id}/versions",
            get(communications::list_email_template_versions_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/email-template-instances/{template_id}/versions/{version_id}/restore",
            post(communications::restore_email_template_version_handler),
        )
        .route(
            "/api/v1/organizations/{org_id}/documents/{document_id}/deliveries",
            get(communications::get_document_timeline),
        )
        .route(
            "/api/v1/organizations/{org_id}/documents/{document_id}/send",
            post(communications::send_document_email),
        )
        .route(
            "/api/v1/organizations/{org_id}/documents/{document_id}/follow-ups",
            post(communications::add_follow_up),
        )
        .route(
            "/api/v1/organizations/{org_id}/clients/{client_id}/statement/send",
            post(communications::send_client_statement_email),
        )
        .route(
            "/api/v1/organizations/{org_id}/share-links",
            get(portal::list_org_share_links).post(portal::create_org_share_link),
        )
        .route(
            "/api/v1/organizations/{org_id}/share-links/{link_id}",
            patch(portal::update_org_share_link).delete(portal::revoke_org_share_link),
        )
        .route(
            "/api/v1/organizations/{org_id}/share-links/{link_id}/url",
            get(portal::retrieve_org_share_link_url),
        )
        .route(
            "/api/v1/webhooks/email/{provider}",
            post(communications::email_webhook),
        )
        .route(
            "/api/v1/webhooks/stripe",
            post(portal::stripe_webhook),
        )
        .merge(auth_limited)
        .merge(public_limited)
        .layer(from_fn(security_headers_middleware))
        .layer(from_fn(crate::client_ip::client_ip_middleware))
        .layer(axum::extract::DefaultBodyLimit::max(10 * 1024 * 1024))
        .with_state(state)
}
