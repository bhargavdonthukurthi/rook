pub mod auth;
pub mod clients;
pub mod contracts;
pub mod customer_accounts;
pub mod documents;
pub mod employees;
pub mod expenses;
pub mod goods_ledger;
pub mod health;
pub mod milestones;
pub mod organizations;
pub mod payment_applications;
pub mod payments;
pub mod price_lists;
pub mod projects;
pub mod retail_items;
pub mod retail_stock;
pub mod sales;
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
            "/api/v1/organizations/{org_id}/items/{item_id}",
            get(retail_items::get_item)
                .put(retail_items::update_item)
                .delete(retail_items::delete_item),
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
        .with_state(state)
}
