"""Cross-tenant, role and module test matrix for every org-scoped route.

The ROUTES table below is the *specification* of who may call what. It is kept
in step with the app by `test_route_table_matches_the_app`, so a new org-scoped
route cannot ship without being added here (and therefore being tested).
"""
from __future__ import annotations

import json
import dataclasses
from dataclasses import dataclass
from typing import Any, Callable

import pytest

from app import main

API = "/api/v1/organizations/{org_id}"
ROLE_ORDER = ["viewer", "member", "admin", "owner"]


@dataclass(frozen=True)
class R:
    method: str
    suffix: str
    role: str                       # minimum role: viewer (read), member (edit), admin (manage)
    modules: tuple[str, ...] = ()   # modules that must be on for the route to work
    body: str | None = None
    files: str | None = None
    query: str = ""
    not_found_ok: bool = False      # the happy path legitimately 404s in tests (no object storage)
    storage_503_ok: bool = False
    event: tuple[str, ...] = ()     # events the route must record (filled in from EVENTS below)
    cashier: bool = False           # the cashier may call it too (filled in from CASHIER_ROUTES below; the cashier is not on the linear scale)

    @property
    def template(self) -> str:
        return API + self.suffix

    @property
    def label(self) -> str:
        return f"{self.method} {self.template.replace('/api/v1/organizations/{org_id}', '')or '/'}{self.query}"


_ROUTES: list[R] = [
    # ---- organization, members, modules, settings ----
    R("GET", "", "viewer"),
    R("PUT", "", "admin", body="org_update"),
    R("GET", "/members", "viewer"),
    R("POST", "/members", "admin", body="member_add"),
    R("PUT", "/members/{user_id}/role", "admin", body="role_member"),
    R("PUT", "/members/{user_id}/password", "admin", body="password"),
    R("DELETE", "/members/{user_id}", "admin"),
    R("GET", "/modules", "viewer"),
    R("PUT", "/modules", "admin", body="modules"),
    R("POST", "/apply-preset", "admin", body="preset"),
    R("GET", "/tax-rates", "viewer"),
    R("POST", "/tax-rates", "member", body="tax"),
    R("PUT", "/tax-rates/{tax_rate_id}", "member", body="tax"),
    R("DELETE", "/tax-rates/{tax_rate_id}", "admin"),
    R("POST", "/branding/{asset_type}", "admin", files="upload", storage_503_ok=True),
    R("GET", "/events", "admin"),
    R("GET", "/api-keys", "admin"),
    R("GET", "/api-keys/scopes", "admin"),
    R("POST", "/api-keys", "admin", body="api_key"),
    R("DELETE", "/api-keys/{key_id}", "admin"),
    R("GET", "/agent-tools", "viewer"),
    R("GET", "/export", "owner"),
    R("DELETE", "", "owner", query="?confirm={slug}"),
    R("GET", "/notification-drafts", "member"),
    R("POST", "/notification-drafts/{draft_id}/approve", "admin"),
    R("POST", "/notification-drafts/{draft_id}/dismiss", "admin"),
    # ---- employees & attachments ----
    R("GET", "/employees", "viewer", ("employees",)),
    R("POST", "/employees", "member", ("employees",), body="employee"),
    R("PUT", "/employees/{employee_id}", "member", ("employees",), body="employee"),
    R("GET", "/employees/{employee_id}/pii", "admin", ("employees",)),
    R("GET", "/employees/{employee_id}", "viewer", ("employees",)),
    R("POST", "/employees/{employee_id}/terminate", "admin", ("employees",), body="employee_terminate"),
    R("POST", "/employees/{employee_id}/archive", "admin", ("employees",)),
    R("POST", "/employees/{employee_id}/restore", "admin", ("employees",)),
    R("GET", "/employees/{employee_id}/assignments", "viewer", ("employees",)),
    R("GET", "/employees/{employee_id}/documents", "viewer", ("employees",)),
    R("POST", "/employees/{employee_id}/documents", "member", ("employees",), body="employee_document"),
    R("DELETE", "/employees/{employee_id}/documents/{doc_id}", "admin", ("employees",)),
    R("GET", "/departments", "viewer", ("employees",)),
    R("DELETE", "/employees/{employee_id}", "admin", ("employees",)),
    R("GET", "/employees/{employee_id}/compensations", "admin", ("employees",)),
    R("POST", "/employees/{employee_id}/compensations", "admin", ("employees",), body="compensation"),
    R("GET", "/employees/{employee_id}/compensations/active", "admin", ("employees",)),
    R("PUT", "/employees/{employee_id}/compensations/{comp_id}", "admin", ("employees",), body="compensation"),
    R("DELETE", "/employees/{employee_id}/compensations/{comp_id}", "admin", ("employees",)),
    R("GET", "/employees/{employee_id}/attachments", "viewer", ("employees",)),
    R("POST", "/employees/{employee_id}/attachments", "member", ("employees",), files="upload"),
    R("GET", "/attachments/{attachment_id}/content", "viewer", ("employees",)),
    R("DELETE", "/attachments/{attachment_id}", "admin", ("employees",)),
    # ---- timesheets ----
    R("GET", "/timesheets", "viewer", ("employees",)),
    R("POST", "/timesheets", "member", ("employees",), body="timesheet"),
    R("GET", "/timesheets/summary", "viewer", ("employees",)),
    R("GET", "/timesheets/{timesheet_id}", "viewer", ("employees",)),
    R("PUT", "/timesheets/{timesheet_id}", "member", ("employees",), body="timesheet"),
    R("POST", "/timesheets/status", "member", ("employees",), body="timesheet_status"),
    R("DELETE", "/timesheets/{timesheet_id}", "member", ("employees",)),
    # ---- employee financials: advances, loans, reimbursements, ledger ----
    R("GET", "/advances", "viewer", ("employees",)),
    R("POST", "/employees/{employee_id}/advances", "member", ("employees",), body="advance"),
    R("GET", "/advances/{advance_id}", "viewer", ("employees",)),
    R("PUT", "/advances/{advance_id}", "admin", ("employees",), body="advance"),
    R("POST", "/advances/{advance_id}/disburse", "admin", ("employees",)),
    R("POST", "/advances/{advance_id}/repay", "admin", ("employees",), body="advance_repay"),
    R("DELETE", "/advances/{advance_id}", "admin", ("employees",)),
    R("GET", "/loans", "viewer", ("employees",)),
    R("POST", "/employees/{employee_id}/loans", "admin", ("employees",), body="loan"),
    R("GET", "/loans/{loan_id}", "viewer", ("employees",)),
    R("PUT", "/loans/{loan_id}", "admin", ("employees",), body="loan"),
    R("POST", "/loans/{loan_id}/disburse", "admin", ("employees",)),
    R("POST", "/loans/{loan_id}/repay", "admin", ("employees",), body="loan_repay"),
    R("DELETE", "/loans/{loan_id}", "admin", ("employees",)),
    R("GET", "/reimbursements", "viewer", ("employees",)),
    R("POST", "/employees/{employee_id}/reimbursements", "member", ("employees",), body="reimbursement"),
    R("GET", "/reimbursements/{claim_id}", "viewer", ("employees",)),
    R("PUT", "/reimbursements/{claim_id}", "member", ("employees",), body="reimbursement"),
    R("POST", "/reimbursements/{claim_id}/submit", "member", ("employees",)),
    R("POST", "/reimbursements/{claim_id}/approve", "admin", ("employees",)),
    R("POST", "/reimbursements/{claim_id}/reject", "admin", ("employees",), body="reimbursement_reject"),
    R("POST", "/reimbursements/{claim_id}/pay", "admin", ("employees",), body="reimbursement_pay"),
    R("DELETE", "/reimbursements/{claim_id}", "admin", ("employees",)),
    R("GET", "/employees/{employee_id}/financial-summary", "viewer", ("employees",)),
    R("GET", "/employees/{employee_id}/ledger", "viewer", ("employees",)),
    # ---- payroll & payslips ----
    R("GET", "/payroll-runs", "viewer", ("employees",)),
    R("POST", "/payroll-runs", "member", ("employees",), body="payroll_run"),
    R("GET", "/payroll-runs/capabilities", "viewer", ("employees",)),
    R("GET", "/payroll-runs/{run_id}", "viewer", ("employees",)),
    R("PUT", "/payroll-runs/{run_id}", "member", ("employees",), body="payroll_run"),
    R("DELETE", "/payroll-runs/{run_id}", "admin", ("employees",)),
    R("POST", "/payroll-runs/{run_id}/calculate", "member", ("employees",)),
    R("POST", "/payroll-runs/{run_id}/approve", "admin", ("employees",)),
    R("POST", "/payroll-runs/{run_id}/pay", "admin", ("employees",), body="payroll_pay"),
    R("POST", "/payroll-runs/{run_id}/cancel", "admin", ("employees",)),
    R("GET", "/payslips", "viewer", ("employees",)),
    R("GET", "/payslips/{payslip_id}", "viewer", ("employees",)),
    R("PUT", "/payslips/{payslip_id}", "member", ("employees",), body="payslip_update"),
    # ---- employee leaves ----
    R("GET", "/leaves", "viewer", ("employees",)),
    R("POST", "/employees/{employee_id}/leaves", "member", ("employees",), body="leave"),
    R("PATCH", "/leaves/{leave_id}/status", "member", ("employees",), body="status"),
    # ---- pay groups & pay rate rules ----
    R("GET", "/pay-groups", "viewer", ("employees",)),
    R("POST", "/pay-groups", "member", ("employees",), body="pay_group"),
    R("GET", "/pay-groups/{group_id}", "viewer", ("employees",)),
    R("PUT", "/pay-groups/{group_id}", "member", ("employees",), body="pay_group"),
    R("DELETE", "/pay-groups/{group_id}", "admin", ("employees",)),
    R("GET", "/pay-rate-rules", "viewer", ("employees",)),
    R("POST", "/pay-rate-rules", "member", ("employees",), body="pay_rate_rule"),
    R("DELETE", "/pay-rate-rules/{rule_id}", "admin", ("employees",)),
    # ---- price book (retail items) ----
    R("GET", "/items", "viewer", ("price_book",)),
    R("GET", "/items/categories", "viewer", ("price_book",)),
    R("GET", "/items/suggest-sku", "viewer", ("price_book",)),
    R("POST", "/items", "member", ("price_book",), body="item"),
    R("POST", "/items/import", "member", ("price_book",), body="item_import"),
    R("GET", "/items/{item_id}", "viewer", ("price_book",)),
    R("PUT", "/items/{item_id}", "member", ("price_book",), body="item_update"),
    R("POST", "/items/{item_id}/archive", "admin", ("price_book",)),
    R("POST", "/items/{item_id}/restore", "admin", ("price_book",)),
    R("DELETE", "/items/{item_id}", "admin", ("price_book",)),
    # ---- price lists (price_book; a customer's default list also needs the customer modules) ----
    R("GET", "/document-templates", "viewer"),
    R("GET", "/document-templates/usage", "viewer"),
    R("POST", "/document-templates", "admin", body="document_template"),
    R("PUT", "/document-templates/defaults/{kind}", "admin", body="document_template_default"),
    R("GET", "/document-templates/{template_id}", "viewer"),
    R("PUT", "/document-templates/{template_id}", "admin", body="document_template_update"),
    R("DELETE", "/document-templates/{template_id}", "admin"),
    R("GET", "/document-templates/{template_id}/versions", "viewer"),
    R("GET", "/document-templates/{template_id}/versions/{version}", "viewer"),
    R("POST", "/document-templates/{template_id}/versions/{version}/restore", "admin", body="document_template_restore"),
    R("GET", "/clients/{client_id}/template-defaults", "viewer", ("clients",)),
    R("PUT", "/clients/{client_id}/template-defaults", "admin", ("clients",), body="client_template_default"),
    R("GET", "/price-lists", "viewer", ("price_book",)),
    R("POST", "/price-lists", "admin", ("price_book",), body="price_list"),
    R("GET", "/price-lists/assignments", "viewer", ("price_book", "customer_accounts", "clients")),
    R("GET", "/price-lists/{price_list_id}", "viewer", ("price_book",)),
    R("PUT", "/price-lists/{price_list_id}", "admin", ("price_book",), body="price_list"),
    R("POST", "/price-lists/{price_list_id}/archive", "admin", ("price_book",)),
    R("POST", "/price-lists/{price_list_id}/restore", "admin", ("price_book",)),
    R("DELETE", "/price-lists/{price_list_id}", "admin", ("price_book",)),
    R("GET", "/price-lists/{price_list_id}/items", "viewer", ("price_book",)),
    R("PUT", "/price-lists/{price_list_id}/items", "member", ("price_book",), body="price_list_items"),
    R("PUT", "/customer-accounts/{client_id}/price-list", "member", ("price_book", "customer_accounts", "clients"), body="price_list_assign"),
    # ---- clients ----
    R("GET", "/clients", "viewer", ("clients",)),
    R("POST", "/clients", "member", ("clients",), body="client"),
    R("PUT", "/clients/{client_id}", "member", ("clients",), body="client"),
    R("DELETE", "/clients/{client_id}", "admin", ("clients",)),
    R("GET", "/clients/{client_id}/overview", "viewer", ("clients",)),
    # ---- projects, milestones, expenses ----
    R("GET", "/projects", "viewer", ("projects",)),
    R("POST", "/projects", "member", ("projects",), body="project"),
    R("GET", "/projects/{project_id}", "viewer", ("projects",)),
    R("PUT", "/projects/{project_id}", "member", ("projects",), body="project"),
    R("DELETE", "/projects/{project_id}", "admin", ("projects",)),
    R("GET", "/projects/{project_id}/milestones", "viewer", ("projects",)),
    R("POST", "/projects/{project_id}/milestones", "member", ("projects",), body="milestone"),
    R("PUT", "/projects/{project_id}/milestones/{milestone_id}", "member", ("projects",), body="milestone"),
    R("DELETE", "/projects/{project_id}/milestones/{milestone_id}", "admin", ("projects",)),
    R("DELETE", "/milestones/{milestone_id}", "admin", ("projects",)),
    R("GET", "/projects/{project_id}/expenses", "viewer", ("projects",)),
    R("POST", "/projects/{project_id}/expenses", "member", ("projects",), body="expense"),
    R("PUT", "/projects/{project_id}/expenses/{expense_id}", "member", ("projects",), body="expense"),
    R("DELETE", "/projects/{project_id}/expenses/{expense_id}", "admin", ("projects",)),
    R("DELETE", "/expenses/{expense_id}", "admin", ("projects",)),
    R("GET", "/projects/profitability-summary", "viewer", ("projects",)),
    R("GET", "/projects/{project_id}/profitability", "viewer", ("projects",)),
    # ---- contracts & contract billing ----
    R("GET", "/contracts", "viewer", ("projects",)),
    R("POST", "/contracts", "member", ("projects",), body="contract"),
    R("GET", "/contracts/{contract_id}", "viewer", ("projects",)),
    R("PUT", "/contracts/{contract_id}", "member", ("projects",), body="contract"),
    R("DELETE", "/contracts/{contract_id}", "admin", ("projects",)),
    R("GET", "/contracts/{contract_id}/items", "viewer", ("projects",)),
    R("POST", "/contracts/{contract_id}/items", "member", ("projects",), body="contract_item"),
    R("PUT", "/contracts/{contract_id}/items/{item_id}", "member", ("projects",), body="contract_item"),
    R("DELETE", "/contracts/{contract_id}/items/{item_id}", "admin", ("projects",)),
    R("GET", "/contracts/{contract_id}/change-orders", "viewer", ("projects",)),
    R("POST", "/contracts/{contract_id}/change-orders", "member", ("projects",), body="change_order"),
    R("PUT", "/contracts/{contract_id}/change-orders/{change_order_id}", "member", ("projects",), body="change_order"),
    R("POST", "/contracts/{contract_id}/change-orders/{change_order_id}/status", "admin", ("projects",), body="change_order_status"),
    R("DELETE", "/contracts/{contract_id}/change-orders/{change_order_id}", "admin", ("projects",)),
    R("GET", "/contracts/{contract_id}/unbilled-work", "viewer", ("projects",)),
    R("POST", "/contracts/{contract_id}/generate-invoice", "member", ("projects", "invoices"), body="generate_contract_invoice"),
    # ---- payment applications ----
    R("GET", "/payment-applications", "viewer", ("projects",)),
    R("POST", "/payment-applications", "member", ("projects",), body="payment_application"),
    R("GET", "/payment-applications/{app_id}", "viewer", ("projects",)),
    R("PUT", "/payment-applications/{app_id}", "member", ("projects",), body="payment_application"),
    R("POST", "/payment-applications/{app_id}/status", "member", ("projects",), body="payment_application_status"),
    R("POST", "/payment-applications/{app_id}/convert-to-invoice", "member", ("invoices",), body="payment_application_convert"),
    R("GET", "/contracts/{contract_id}/payment-applications/next-baseline", "viewer", ("projects",)),
    # ---- documents (the fixtures use invoices, so the module is `invoices`) ----
    R("GET", "/documents", "viewer", ("invoices",), query="?kind=invoice"),
    R("POST", "/documents", "member", ("invoices",), body="doc_invoice"),
    R("GET", "/documents/{document_id}", "viewer", ("invoices",)),
    R("GET", "/documents/{document_id}/transitions", "viewer", ("invoices",)),
    R("PUT", "/documents/{document_id}", "member", ("invoices",), body="doc_invoice_edit"),
    R("PATCH", "/documents/{document_id}/status", "admin", ("invoices",), body="status"),
    R("POST", "/documents/{document_id}/pdf", "member", ("invoices",), files="pdf"),
    R("GET", "/documents/{document_id}/pdf", "viewer", ("invoices",), not_found_ok=True),
    R("POST", "/quotes/{quote_id}/convert-to-invoice", "admin", ("quotes", "invoices"), body="doc_invoice"),
    R("POST", "/quotes/{quote_id}/create-project", "member", ("quotes", "projects")),
    R("POST", "/projects/{project_id}/milestones/{milestone_id}/invoice", "member", ("projects", "invoices"), body="doc_milestone_invoice"),
    R("POST", "/invoices/{invoice_id}/retention-release", "member", ("invoices",), body="doc_retention_release"),
    R("GET", "/invoices/{invoice_id}/payments", "viewer", ("payments",)),
    R("POST", "/invoices/{invoice_id}/payments", "member", ("payments",), body="payment"),
    R("DELETE", "/payments/{payment_id}", "admin", ("payments",)),
    R("GET", "/payments", "viewer", ("payments",)),
    R("GET", "/invoices/summary", "viewer", ("invoices",)),
    # ---- letters & analytics ----
    R("GET", "/letters", "viewer", ("letters",)),
    R("POST", "/letters", "member", ("letters",), files="letter"),
    R("GET", "/letters/{letter_id}", "viewer", ("letters",)),
    R("PUT", "/letters/{letter_id}", "admin", ("letters",), files="letter"),
    R("GET", "/letters/{letter_id}/pdf", "viewer", ("letters",), not_found_ok=True),
    R("DELETE", "/letters/{letter_id}", "admin", ("letters",)),
    R("GET", "/dashboard", "viewer", ("dashboard",)),
    # ---- customer accounts ----
    R("GET", "/customer-accounts", "viewer", ("customer_accounts", "clients")),
    R("GET", "/customer-accounts/overview", "viewer", ("customer_accounts", "clients")),
    R("GET", "/customer-accounts/payments", "viewer", ("customer_accounts", "clients")),
    R("POST", "/customer-accounts/walk-in", "member", ("customer_accounts", "clients")),
    R("POST", "/customer-accounts/import", "member", ("customer_accounts", "clients"), body="customer_import"),
    R("GET", "/customer-accounts/{client_id}/statement", "viewer", ("customer_accounts", "clients")),
    R("POST", "/customer-accounts/{client_id}/sales", "member", ("customer_accounts", "clients"), body="account_sale"),
    R("POST", "/customer-accounts/{client_id}/payments", "member", ("customer_accounts", "clients"), body="account_payment"),
    R("GET", "/customer-accounts/{client_id}/settlement-preview", "viewer", ("customer_accounts", "clients"), query="?amount_minor=500"),
    R("GET", "/customer-accounts/{client_id}/credit-check", "viewer", ("customer_accounts", "clients"), query="?amount_minor=500"),
    R("PUT", "/customer-accounts/{client_id}/credit-terms", "admin", ("customer_accounts", "clients"), body="credit_terms"),
    R("POST", "/customer-accounts/{client_id}/returns", "member", ("customer_accounts", "clients"), body="account_return"),
    R("POST", "/customer-accounts/{client_id}/opening-balance", "member", ("customer_accounts", "clients"), body="account_opening"),
    R("POST", "/customer-accounts/{client_id}/adjustments", "admin", ("customer_accounts", "clients"), body="account_adjustment"),
    R("POST", "/customer-accounts/{client_id}/refunds", "admin", ("customer_accounts", "clients"), body="account_refund"),
    R("POST", "/customer-accounts/entries/{account_entry_id}/void", "admin", ("customer_accounts", "clients"), body="account_void"),
    # ---- sales register and analytics (read only) ----
    R("GET", "/sales", "viewer", ("sales", "customer_accounts")),
    R("GET", "/sales/summary", "viewer", ("sales", "customer_accounts")),
    R("GET", "/sales/{entry_id}", "viewer", ("sales", "customer_accounts")),
    # ---- inventory: stock movements ----
    R("GET", "/stock-movements", "viewer", ("inventory", "price_book")),
    R("POST", "/stock-movements", "member", ("inventory", "price_book"), body="stock_movement"),
    R("GET", "/stock/summary", "viewer", ("inventory", "price_book")),
    # ---- goods held for customers ----
    R("GET", "/goods-ledger", "viewer", ("goods_ledger", "clients")),
    R("GET", "/goods-ledger/summary", "viewer", ("goods_ledger", "clients")),
    R("POST", "/goods-ledger/receipts", "member", ("goods_ledger", "clients"), body="goods_receipt"),
    R("POST", "/goods-ledger/{goods_entry_id}/releases", "member", ("goods_ledger", "clients"), body="goods_release"),
    R("PUT", "/goods-ledger/{goods_entry_id}", "member", ("goods_ledger", "clients"), body="goods_update"),
    R("DELETE", "/goods-ledger/{goods_entry_id}", "admin", ("goods_ledger", "clients")),
    # ---- reports and daily close (modules sales + customer_accounts; stock valuation also inventory) ----
    R("GET", "/reports/aging", "viewer", ("sales", "customer_accounts")),
    R("GET", "/reports/sales-by", "viewer", ("sales", "customer_accounts")),
    R("GET", "/reports/stock-valuation", "viewer", ("sales", "customer_accounts", "inventory")),
    R("GET", "/reports/tax-summary", "viewer", ("sales", "customer_accounts")),
    R("GET", "/reports/daily-close", "viewer", ("sales", "customer_accounts")),
    R("GET", "/reports/daily-close/history", "viewer", ("sales", "customer_accounts")),
    R("POST", "/reports/daily-close", "admin", ("sales", "customer_accounts"), body="day_close"),
    R("POST", "/reports/daily-close/{close_date}/reopen", "admin", ("sales", "customer_accounts"), body="day_reopen"),
    # ---- CSV data exports (read roles only: the cashier is not in CASHIER_ROUTES, so it is refused; each records data.exported) ----
    R("GET", "/customer-accounts/export", "viewer", ("customer_accounts", "clients")),
    R("GET", "/customer-accounts/payments/export", "viewer", ("customer_accounts", "clients")),
    R("GET", "/customer-accounts/{client_id}/statement/export", "viewer", ("customer_accounts", "clients")),
    R("GET", "/sales/export", "viewer", ("sales", "customer_accounts")),
    R("GET", "/sales/export/daybook", "viewer", ("sales", "customer_accounts")),
    R("GET", "/sales/export/tally", "viewer", ("sales", "customer_accounts")),
    R("GET", "/items/export", "viewer", ("price_book",)),
    R("GET", "/stock/export", "viewer", ("inventory", "price_book")),
    R("GET", "/price-lists/{price_list_id}/export", "viewer", ("price_book",)),
    R("GET", "/goods-ledger/export", "viewer", ("goods_ledger", "clients")),
]

# Event(s) each mutating route must record, atomically with its change (ARCHITECTURE.md §10.2).
EVENTS: dict[tuple[str, str], tuple[str, ...]] = {
    ("PUT", ""): ("org.settings_changed",),
    ("POST", "/members"): ("org.member_added",),
    ("PUT", "/members/{user_id}/role"): ("org.role_changed",),
    ("PUT", "/members/{user_id}/password"): ("org.password_reset",),
    ("DELETE", "/members/{user_id}"): ("org.member_removed",),
    ("PUT", "/modules"): ("org.modules_updated",),
    ("POST", "/apply-preset"): ("org.preset_applied",),
    ("GET", "/export"): ("org.exported",),
    ("DELETE", ""): ("org.deletion_requested",),
    ("GET", "/employees/{employee_id}/pii"): ("employee.pii_viewed",),
    ("POST", "/api-keys"): ("api_key.created",),
    ("DELETE", "/api-keys/{key_id}"): ("api_key.revoked",),
    ("POST", "/notification-drafts/{draft_id}/approve"): ("notification_draft.approved",),
    ("POST", "/notification-drafts/{draft_id}/dismiss"): ("notification_draft.dismissed",),
    ("POST", "/tax-rates"): ("tax_rate.created",),
    ("PUT", "/tax-rates/{tax_rate_id}"): ("tax_rate.updated",),
    ("DELETE", "/tax-rates/{tax_rate_id}"): ("tax_rate.deleted",),
    ("POST", "/branding/{asset_type}"): ("org.settings_changed",),
    ("POST", "/employees"): ("employee.created",),
    ("PUT", "/employees/{employee_id}"): ("employee.updated",),
    ("POST", "/employees/{employee_id}/terminate"): ("employee.terminated",),
    ("POST", "/employees/{employee_id}/archive"): ("employee.archived",),
    ("POST", "/employees/{employee_id}/restore"): ("employee.restored",),
    ("POST", "/employees/{employee_id}/documents"): ("employee.document_added",),
    ("DELETE", "/employees/{employee_id}/documents/{doc_id}"): ("employee.document_deleted",),
    ("DELETE", "/employees/{employee_id}"): ("employee.deleted",),
    ("POST", "/employees/{employee_id}/attachments"): ("attachment.created",),
    ("DELETE", "/attachments/{attachment_id}"): ("attachment.deleted",),
    ("POST", "/employees/{employee_id}/compensations"): ("compensation.created",),
    ("PUT", "/employees/{employee_id}/compensations/{comp_id}"): ("compensation.updated",),
    ("DELETE", "/employees/{employee_id}/compensations/{comp_id}"): ("compensation.deleted",),
    ("POST", "/timesheets"): ("timesheet.created",),
    ("PUT", "/timesheets/{timesheet_id}"): ("timesheet.updated",),
    ("POST", "/timesheets/status"): ("timesheet.submitted",),
    ("DELETE", "/timesheets/{timesheet_id}"): ("timesheet.deleted",),
    ("POST", "/employees/{employee_id}/advances"): ("advance.created",),
    ("PUT", "/advances/{advance_id}"): ("advance.updated",),
    ("POST", "/advances/{advance_id}/disburse"): ("advance.disbursed",),
    ("POST", "/advances/{advance_id}/repay"): ("advance.repaid",),
    ("DELETE", "/advances/{advance_id}"): ("advance.deleted",),
    ("POST", "/employees/{employee_id}/loans"): ("loan.created",),
    ("PUT", "/loans/{loan_id}"): ("loan.updated",),
    ("POST", "/loans/{loan_id}/disburse"): ("loan.disbursed",),
    ("POST", "/loans/{loan_id}/repay"): ("loan.repaid",),
    ("DELETE", "/loans/{loan_id}"): ("loan.deleted",),
    ("POST", "/employees/{employee_id}/reimbursements"): ("reimbursement.created",),
    ("PUT", "/reimbursements/{claim_id}"): ("reimbursement.updated",),
    ("POST", "/reimbursements/{claim_id}/submit"): ("reimbursement.submitted",),
    ("POST", "/reimbursements/{claim_id}/approve"): ("reimbursement.approved",),
    ("POST", "/reimbursements/{claim_id}/reject"): ("reimbursement.rejected",),
    ("POST", "/reimbursements/{claim_id}/pay"): ("reimbursement.paid",),
    ("DELETE", "/reimbursements/{claim_id}"): ("reimbursement.deleted",),
    ("POST", "/payroll-runs"): ("payroll.run_created",),
    ("PUT", "/payroll-runs/{run_id}"): ("payroll.run_updated",),
    ("DELETE", "/payroll-runs/{run_id}"): ("payroll.run_deleted",),
    ("POST", "/payroll-runs/{run_id}/calculate"): ("payroll.run_calculated",),
    ("POST", "/payroll-runs/{run_id}/approve"): ("payroll.run_approved",),
    ("POST", "/payroll-runs/{run_id}/pay"): ("payroll.run_paid",),
    ("POST", "/payroll-runs/{run_id}/cancel"): ("payroll.run_cancelled",),
    ("PUT", "/payslips/{payslip_id}"): ("payslip.updated",),
    ("POST", "/employees/{employee_id}/leaves"): ("leave.created",),
    ("PATCH", "/leaves/{leave_id}/status"): ("leave.status_changed",),
    ("POST", "/pay-groups"): ("pay_group.created",),
    ("PUT", "/pay-groups/{group_id}"): ("pay_group.updated",),
    ("DELETE", "/pay-groups/{group_id}"): ("pay_group.deleted",),
    ("POST", "/pay-rate-rules"): ("pay_rate_rule.created",),
    ("DELETE", "/pay-rate-rules/{rule_id}"): ("pay_rate_rule.deleted",),
    ("POST", "/clients"): ("client.created",),
    ("PUT", "/clients/{client_id}"): ("client.updated",),
    ("DELETE", "/clients/{client_id}"): ("client.deleted",),
    ("POST", "/projects"): ("project.created",),
    ("PUT", "/projects/{project_id}"): ("project.updated",),
    ("DELETE", "/projects/{project_id}"): ("project.deleted",),
    ("POST", "/projects/{project_id}/milestones"): ("milestone.created",),
    ("PUT", "/projects/{project_id}/milestones/{milestone_id}"): ("milestone.updated",),
    ("DELETE", "/projects/{project_id}/milestones/{milestone_id}"): ("milestone.deleted",),
    ("DELETE", "/milestones/{milestone_id}"): ("milestone.deleted",),
    ("POST", "/projects/{project_id}/expenses"): ("expense.created",),
    ("PUT", "/projects/{project_id}/expenses/{expense_id}"): ("expense.updated",),
    ("DELETE", "/projects/{project_id}/expenses/{expense_id}"): ("expense.deleted",),
    ("DELETE", "/expenses/{expense_id}"): ("expense.deleted",),
    ("POST", "/contracts"): ("contract.created",),
    ("PUT", "/contracts/{contract_id}"): ("contract.updated",),
    ("DELETE", "/contracts/{contract_id}"): ("contract.deleted",),
    ("POST", "/contracts/{contract_id}/items"): ("contract_item.created",),
    ("PUT", "/contracts/{contract_id}/items/{item_id}"): ("contract_item.updated",),
    ("DELETE", "/contracts/{contract_id}/items/{item_id}"): ("contract_item.deleted",),
    ("POST", "/contracts/{contract_id}/change-orders"): ("change_order.created",),
    ("PUT", "/contracts/{contract_id}/change-orders/{change_order_id}"): ("change_order.updated",),
    ("POST", "/contracts/{contract_id}/change-orders/{change_order_id}/status"): ("change_order.approved",),
    ("DELETE", "/contracts/{contract_id}/change-orders/{change_order_id}"): ("change_order.deleted",),
    ("POST", "/contracts/{contract_id}/generate-invoice"): ("document.created", "invoice.contract_billed"),
    ("POST", "/payment-applications"): ("payment_application.created",),
    ("PUT", "/payment-applications/{app_id}"): ("payment_application.updated",),
    ("POST", "/payment-applications/{app_id}/status"): ("payment_application.updated",),
    ("POST", "/payment-applications/{app_id}/convert-to-invoice"): ("document.created", "payment_application.invoiced"),
    ("POST", "/documents"): ("document.created",),
    ("PUT", "/documents/{document_id}"): ("document.updated",),
    ("PATCH", "/documents/{document_id}/status"): ("document.status_changed",),
    ("POST", "/documents/{document_id}/pdf"): ("document.pdf_generated",),
    ("POST", "/quotes/{quote_id}/convert-to-invoice"): ("document.created", "quote.converted_to_invoice"),
    ("POST", "/quotes/{quote_id}/create-project"): ("project.created", "quote.converted_to_project"),
    ("POST", "/projects/{project_id}/milestones/{milestone_id}/invoice"): ("document.created", "invoice.milestone_billed"),
    ("POST", "/invoices/{invoice_id}/retention-release"): ("document.created", "retention.released"),
    ("POST", "/invoices/{invoice_id}/payments"): ("payment.recorded",),
    ("DELETE", "/payments/{payment_id}"): ("payment.deleted",),
    ("POST", "/letters"): ("letter.created",),
    ("PUT", "/letters/{letter_id}"): ("letter.updated",),
    ("DELETE", "/letters/{letter_id}"): ("letter.deleted",),
    ("POST", "/goods-ledger/receipts"): ("goods.received",),
    ("POST", "/goods-ledger/{goods_entry_id}/releases"): ("goods.released",),
    ("PUT", "/goods-ledger/{goods_entry_id}"): ("goods.updated",),
    ("DELETE", "/goods-ledger/{goods_entry_id}"): ("goods.deleted",),
    ("GET", "/customer-accounts/export"): ("data.exported",),
    ("GET", "/customer-accounts/payments/export"): ("data.exported",),
    ("GET", "/customer-accounts/{client_id}/statement/export"): ("data.exported",),
    ("GET", "/sales/export"): ("data.exported",),
    ("GET", "/sales/export/daybook"): ("data.exported",),
    ("GET", "/sales/export/tally"): ("data.exported",),
    ("GET", "/items/export"): ("data.exported",),
    ("GET", "/stock/export"): ("data.exported",),
    ("GET", "/price-lists/{price_list_id}/export"): ("data.exported",),
    ("GET", "/goods-ledger/export"): ("data.exported",),
    ("POST", "/stock-movements"): ("stock.adjusted",),
    ("POST", "/items"): ("item.created",),
    ("POST", "/items/import"): ("items.imported",),
    ("PUT", "/items/{item_id}"): ("item.updated",),
    ("POST", "/items/{item_id}/archive"): ("item.archived",),
    ("POST", "/items/{item_id}/restore"): ("item.restored",),
    ("DELETE", "/items/{item_id}"): ("item.deleted",),
    ("POST", "/document-templates"): ("document_template.created",),
    ("PUT", "/document-templates/defaults/{kind}"): ("document_template.default_changed",),
    ("PUT", "/document-templates/{template_id}"): ("document_template.updated",),
    ("DELETE", "/document-templates/{template_id}"): ("document_template.deleted",),
    ("POST", "/document-templates/{template_id}/versions/{version}/restore"): ("document_template.restored",),
    ("PUT", "/clients/{client_id}/template-defaults"): ("client.template_default_set",),
    ("POST", "/price-lists"): ("price_list.created",),
    ("PUT", "/price-lists/{price_list_id}"): ("price_list.updated",),
    ("POST", "/price-lists/{price_list_id}/archive"): ("price_list.archived",),
    ("POST", "/price-lists/{price_list_id}/restore"): ("price_list.restored",),
    ("DELETE", "/price-lists/{price_list_id}"): ("price_list.deleted",),
    ("PUT", "/price-lists/{price_list_id}/items"): ("price_list.items_updated",),
    ("PUT", "/customer-accounts/{client_id}/price-list"): ("price_list.customer_assigned",),
    ("POST", "/customer-accounts/walk-in"): ("client.created",),
    ("POST", "/customer-accounts/import"): ("customers.imported",),
    ("POST", "/customer-accounts/{client_id}/sales"): ("account.sale_recorded",),
    ("PUT", "/customer-accounts/{client_id}/credit-terms"): ("account.credit_terms_set",),
    ("POST", "/customer-accounts/{client_id}/payments"): ("account.payment_recorded",),
    ("POST", "/customer-accounts/{client_id}/returns"): ("account.return_recorded",),
    ("POST", "/customer-accounts/{client_id}/opening-balance"): ("account.opening_balance_set",),
    ("POST", "/customer-accounts/{client_id}/adjustments"): ("account.adjusted",),
    ("POST", "/customer-accounts/{client_id}/refunds"): ("account.refund_recorded",),
    ("POST", "/customer-accounts/entries/{account_entry_id}/void"): ("account.entry_voided",),
    ("POST", "/reports/daily-close"): ("day.closed",),
    ("POST", "/reports/daily-close/{close_date}/reopen"): ("day.reopened",),
}

# What a cashier (a counter person) may call, besides the routes any role may: everything else answers 403 "role cannot perform this
# action". Reads of customers/accounts/items/price lists/stock/sales and what the counter does (sales, payments, returns, goods in and out).
CASHIER_ROUTES: set[tuple[str, str]] = {
    ("GET", ""), ("GET", "/modules"), ("GET", "/clients"),
    ("GET", "/items"), ("GET", "/items/categories"), ("GET", "/items/{item_id}"),
    ("GET", "/price-lists"), ("GET", "/price-lists/assignments"), ("GET", "/price-lists/{price_list_id}"),
    ("GET", "/price-lists/{price_list_id}/items"),
    ("GET", "/customer-accounts"), ("GET", "/customer-accounts/overview"), ("GET", "/customer-accounts/payments"),
    ("POST", "/customer-accounts/walk-in"), ("GET", "/customer-accounts/{client_id}/statement"),
    ("POST", "/customer-accounts/{client_id}/sales"), ("POST", "/customer-accounts/{client_id}/payments"),
    ("GET", "/customer-accounts/{client_id}/settlement-preview"), ("GET", "/customer-accounts/{client_id}/credit-check"),
    ("POST", "/customer-accounts/{client_id}/returns"),
    ("GET", "/sales"), ("GET", "/sales/summary"), ("GET", "/sales/{entry_id}"),
    ("GET", "/stock-movements"), ("GET", "/stock/summary"),
    ("GET", "/goods-ledger"), ("GET", "/goods-ledger/summary"),
    ("GET", "/reports/daily-close"),       # ONLY this report, and only for today (the day's totals at the till): the handler refuses any other date
    ("POST", "/goods-ledger/receipts"), ("POST", "/goods-ledger/{goods_entry_id}/releases"),
}
ROUTES: list[R] = [
    dataclasses.replace(r, event=EVENTS.get((r.method, r.suffix), ()), cashier=(r.method, r.suffix) in CASHIER_ROUTES) for r in _ROUTES]
ROLE_DENIED = "Your organization role cannot perform this action"
MUTATING = {"POST", "PUT", "PATCH", "DELETE"}

INVOICE = {"kind": "invoice", "issue_date": "2026-02-01T00:00:00Z"}
BODIES: dict[str, Callable[[Any], dict[str, Any]]] = {
    "org_update": lambda ids: {"name": "Renamed Org"},
    "member_add": lambda ids: {"display_name": "New Person", "email": "new.person@example.com", "role": "member", "create_hr_employee": False},
    "role_member": lambda ids: {"role": "member"},
    "password": lambda ids: {},
    "modules": lambda ids: {"enabled_modules": ["dashboard", "clients"]},
    "preset": lambda ids: {"business_type": "retail"},
    "tax": lambda ids: {"name": "GST", "percent": 5},
    "api_key": lambda ids: {"name": "CI agent", "scopes": ["clients:read"]},
    "employee": lambda ids: {"name": "New Employee", "joining_date": "2026-01-01"},
    "employee_terminate": lambda ids: {
        "leaving_date": "2026-12-31",
        "termination_reason": "End of contract",
    },
    "employee_document": lambda ids: {
        "document_type": "PASSPORT",
        "title": "Tenancy Test Doc",
        "document_number": "DOC-998877",
        "expiry_date": "2028-12-31",
    },
    "client": lambda ids: {"name": "New Client"},
    "project": lambda ids: {"name": "New Project", "start_date": "2026-01-01"},
    "milestone": lambda ids: {"title": "New Milestone"},
    "expense": lambda ids: {"date_logged": "2026-01-01", "amount": 5},
    "doc_invoice": lambda ids: dict(INVOICE),
    "doc_invoice_edit": lambda ids: {**ids.draft_payload, "notes": "edited"},
    "doc_milestone_invoice": lambda ids: {**INVOICE, "project_id": ids.project_id},
    "doc_retention_release": lambda ids: {**INVOICE, "retention_percent": 0},
    "status": lambda ids: {"status": "open"},
    "payment": lambda ids: {"amount": 1, "payment_date": "2026-02-02"},
    "compensation": lambda ids: {
        "pay_type": "monthly_salary",
        "rate": 45000,
        "effective_from": "2026-01-01",
        "overtime_multiplier": 1.5,
        "components": [{"component_type": "EARNING", "name": "Basic Salary", "amount": 45000, "frequency": "RECURRING"}],
    },
    "timesheet": lambda ids: {
        "employee_id": ids.employee_id,
        "project_id": ids.project_id,
        "work_date": "2026-01-06",
        "total_hours": 7.5,
        "billing_rate_minor": 4500,
    },
    "timesheet_status": lambda ids: {
        "timesheet_ids": [ids.timesheet_id],
        "status": "SUBMITTED",
    },
    "contract": lambda ids: {
        "project_id": ids.project_id,
        "contract_number": "CNT-NEW-01",
        "title": "New Contract",
        "billing_model": "FIXED_PRICE",
        "original_value_minor": 2000000,
        "retention_percent": 5.0,
        "status": "ACTIVE",
        "start_date": "2026-02-01",
    },
    "contract_item": lambda ids: {
        "item_number": "2.1",
        "description": "Secondary Work Package",
        "unit_of_measure": "UNITS",
        "quantity": 2.0,
        "unit_rate_minor": 150000,
    },
    "change_order": lambda ids: {
        "change_order_number": "CO-NEW-01",
        "title": "Additional Scope",
        "amount_minor": 50000,
    },
    "change_order_status": lambda ids: {
        "status": "APPROVED",
    },
    "generate_contract_invoice": lambda ids: {
        "contract_id": ids.contract_id,
        "issue_date": "2026-02-15",
        "contract_item_ids": [ids.item_id],
        "item_progress_percentages": {str(ids.item_id): 50.0},
        "apply_retention": True,
    },
    "advance": lambda ids: {
        "advance_type": "SALARY",
        "amount_minor": 200000,
        "recovery_method": "NEXT_PAYROLL",
    },
    "loan": lambda ids: {
        "principal_minor": 400000,
        "term_months": 4,
        "interest_rate": 0.0,
    },
    "reimbursement": lambda ids: {
        "expense_date": "2026-02-01",
        "category": "TRAVEL",
        "amount_minor": 30000,
        "description": "Trip fuel",
    },
    "reimbursement_reject": lambda ids: {
        "reason": "Missing receipt",
    },
    "reimbursement_pay": lambda ids: {
        "payment_method": "DIRECT",
        "notes": "NEFT paid",
    },
    "advance_repay": lambda ids: {
        "amount_minor": 10000,
    },
    "loan_repay": lambda ids: {
        "amount_minor": 10000,
    },
    "payroll_run": lambda ids: {
        "title": "Tenancy Test Payroll",
        "period_start": "2026-04-01",
        "period_end": "2026-04-30",
        "pay_date": "2026-05-05",
    },
    "payroll_pay": lambda ids: {
        "payment_reference": "DISB-MATRIX-01",
    },
    "payslip_update": lambda ids: {
        "notes": "Updated payslip note",
    },
    "leave": lambda ids: {
        "leave_type": "UNPAID",
        "start_date": "2026-03-01",
        "end_date": "2026-03-02",
        "days_count": 2.0,
        "hours_count": 16.0,
        "status": "APPROVED",
        "reason": "Personal leave",
    },
    "pay_group": lambda ids: {
        "name": "Site Labor Group",
        "frequency": "WEEKLY",
        "standard_hours_per_day": 8.0,
        "standard_hours_per_week": 40.0,
        "description": "Group notes",
    },
    "item": lambda ids: {"name": "Matrix Item", "sku": "MX-SKU-1", "price_minor": 1500, "category": "Goods"},
    "item_update": lambda ids: {"name": "Matrix Item Renamed", "sku": "MX-SKU-2", "price_minor": 1750},
    "item_import": lambda ids: {"dry_run": False, "rows": [{"name": "Matrix Imported", "sku": "MX-IMP-1", "price_minor": 100}]},
    "customer_import": lambda ids: {"dry_run": False, "rows": [{"name": "Matrix Imported Customer", "phone": "90000 12345", "opening_balance_minor": 500}]},
    "document_template": lambda ids: {"kind": "quote", "name": "Matrix Template", "schema": {"version": 2, "kind": "quote", "pageConfig": {}, "brandConfig": {}, "rows": []}},
    "document_template_default": lambda ids: {"template_id": ids.template_id},
    "document_template_update": lambda ids: {"version": 1, "name": "Matrix Renamed"},
    "document_template_restore": lambda ids: {"version": 1},
    "client_template_default": lambda ids: {"kind": "invoice", "template_id": ids.template_id},
    "price_list": lambda ids: {"name": "Matrix Staff", "description": "Matrix list"},
    "price_list_items": lambda ids: {"dry_run": False, "rows": [{"item_id": ids.retail_item_id, "price_minor": 1800}]},
    "price_list_assign": lambda ids: {"price_list_id": ids.price_list_id},
    "stock_movement": lambda ids: {"item_id": ids.stock_item_id, "quantity_milli": 2500, "reason": "purchase", "note": "Matrix stock"},
    "goods_receipt": lambda ids: {"client_id": ids.client_id, "description": "Matrix goods", "quantity_milli": 2500, "unit": "kg"},
    "goods_release": lambda ids: {"quantity_milli": 1000, "note": "Matrix release"},
    "goods_update": lambda ids: {"ticket_ref": "MX-T1", "note": "Matrix edit"},
    "credit_terms": lambda ids: {"credit_days": 30, "credit_limit_minor": 500000},
    "account_sale": lambda ids: {"entry_date": "2026-02-01", "amount_minor": 1200, "paid_now_minor": 200, "method": "cash"},
    "account_payment": lambda ids: {"entry_date": "2026-02-02", "amount_minor": 300, "method": "upi"},
    "account_return": lambda ids: {"entry_date": "2026-02-03", "lines": [{"description": "Matrix return", "quantity": 1, "unit_price_minor": 100}]},
    "account_opening": lambda ids: {"entry_date": "2025-12-31", "amount_minor": 900},
    "account_adjustment": lambda ids: {"entry_date": "2026-02-04", "direction": "CREDIT", "amount_minor": 50, "note": "Matrix adjustment"},
    "account_refund": lambda ids: {"entry_date": "2026-02-05", "amount_minor": 40, "method": "cash", "related_entry_id": ids.account_entry_id},
    "account_void": lambda ids: {"reason": "Matrix void"},
    "day_close": lambda ids: {"date": "2026-02-01", "counted": {"cash": 1000}, "note": "Matrix close"},
    "day_reopen": lambda ids: {"reason": "Matrix reopen"},
    "payment_application_status": lambda ids: {"status": "certified"},
    "payment_application_convert": lambda ids: {
        "kind": "invoice",
        "recipient": "Matrix Client",
        "project_id": ids.project_id,
        "reference": "INV-PA-01",
        "issue_date": "2026-02-16",
        "currency": "AED",
        "items": [{"description": "Item 1", "quantity": 1, "unit_price": 500.0}],
    },
    "payment_application": lambda ids: {
        "project_id": ids.project_id,
        "contract_id": ids.contract_id,
        "application_number": 2,
        "reference": "PA-NEW-02",
        "issue_date": "2026-02-15",
        "client_name": "Matrix Client",
        "project_name": "Matrix Project",
        "currency": "AED",
        "lines": [
            {
                "item_number": "1",
                "description": "Matrix Work",
                "quantity": 1.0,
                "unit_price_minor": 100000,
                "total_amount_minor": 100000,
                "previous_progress_percent": 50.0,
                "current_progress_percent": 25.0,
                "overall_progress_percent": 75.0,
                "previous_amount_minor": 50000,
                "current_amount_minor": 25000,
                "cumulative_amount_minor": 75000,
            }
        ],
    },
    "pay_rate_rule": lambda ids: {
        "rule_type": "WORKER_PROJECT",
        "notes": "Project Night Rate",
        "rate_minor": 2500,
        "overtime_rate_minor": 3750,
        "currency": "₹",
        "project_id": ids.project_id,
        "effective_from": "2026-01-01",
    },
}
FILES = {
    "upload": lambda: {"files": {"file": ("a.png", b"\x89PNG data", "image/png")}},
    "pdf": lambda: {"files": {"file": ("d.pdf", b"%PDF-1.4 x", "application/pdf")}},
    "letter": lambda: {
        "files": {"file": ("l.pdf", b"%PDF-1.4 x", "application/pdf")},
        "data": {"metadata": json.dumps({"letter_type": "offer", "issue_date": "2026-01-01"})},
    },
}
NON_CHILD_PARAMS = {"org_id", "user_id", "asset_type", "close_date", "kind", "version"}


def _url(r: R, path_org, ids) -> str:
    adv_id = ids.disbursed_advance_id if "/repay" in r.suffix else ids.advance_id
    l_id = ids.active_loan_id if "/repay" in r.suffix else ids.loan_id
    if "/approve" in r.suffix or "/reject" in r.suffix:
        cl_id = ids.submitted_claim_id
    elif "/pay" in r.suffix:
        cl_id = ids.approved_claim_id
    else:
        cl_id = ids.claim_id

    if "/payroll-runs" in r.suffix:
        if r.suffix.endswith("/approve"):
            p_run_id = ids.calc_run_id
        elif r.suffix.endswith("/pay"):
            p_run_id = ids.approved_run_id
        else:
            p_run_id = ids.run_id
    else:
        p_run_id = ids.run_id

    emp_id = ids.disposable_employee_id if (r.method == "DELETE" and r.suffix == "/employees/{employee_id}") else ids.employee_id

    return (r.template + r.query).format(
        org_id=path_org.org_id, client_id=ids.client_id, project_id=ids.project_id, milestone_id=ids.milestone_id,
        expense_id=ids.expense_id, document_id=ids.draft_invoice_id, quote_id=ids.quote_id, invoice_id=ids.invoice_id,
        payment_id=ids.payment_id, employee_id=emp_id, doc_id=ids.doc_id, comp_id=ids.comp_id, timesheet_id=ids.timesheet_id, attachment_id=ids.attachment_id,
        letter_id=ids.letter_id, tax_rate_id=ids.tax_rate_id, key_id=ids.api_key_id, draft_id=ids.draft_id, slug=ids.slug, user_id=ids.member_id, asset_type="logo",
        contract_id=ids.contract_id, item_id=ids.retail_item_id if r.suffix.startswith("/items") else ids.item_id,
        change_order_id=ids.change_order_id, price_list_id=ids.price_list_id, template_id=ids.template_id, version=1, kind="invoice",
        advance_id=adv_id, loan_id=l_id, claim_id=cl_id,
        run_id=p_run_id, payslip_id=ids.payslip_id,
        group_id=ids.group_id, rule_id=ids.rule_id, leave_id=ids.leave_id, goods_entry_id=ids.goods_entry_id,
        account_entry_id=ids.account_entry_id, entry_id=ids.account_entry_id, close_date="2026-02-01", app_id=ids.app_id)


def _kwargs(r: R, ids) -> dict[str, Any]:
    if r.body:
        return {"json": BODIES[r.body](ids)}
    if r.files:
        return FILES[r.files]()
    return {}


def _child_params(r: R) -> set[str]:
    import re
    return set(re.findall(r"{(\w+)}", r.template)) - NON_CHILD_PARAMS


async def _call(world, r: R, *, user_id, path_org, ids=None):
    ids = ids or path_org
    if r.suffix.endswith("/reopen"):
        # reopening needs a closed day to exist: give this org one (the matrix wants the happy path)
        await world.db.execute(
            "INSERT OR IGNORE INTO day_closes (org_id, close_date, status) VALUES (?, '2026-02-01', 'closed')", [ids.org_id])
    if r.method == "DELETE" and r.suffix == "/clients/{client_id}":
        # a customer with account entries or goods is refused (409); the matrix wants the plain delete, so give this one no history
        for table in ("account_entries", "goods_ledger_entries"):
            await world.db.execute(f"DELETE FROM {table} WHERE org_id = ? AND client_id = ?", [ids.org_id, ids.client_id])
    return await world.request(r.method, _url(r, path_org, ids), user_id, **_kwargs(r, ids))


by_label = pytest.mark.parametrize("r", ROUTES, ids=lambda r: r.label)


# ---------------------------------------------------------------- guards

def _flat_routes(routes):
    """FastAPI wraps `include_router` routers lazily (`_IncludedRouter`); walk into them (the retail routers use no prefix)."""
    for route in routes:
        inner = getattr(route, "original_router", None)
        if inner is not None:
            yield from _flat_routes(inner.routes)
        else:
            yield route


def _org_routes():
    found = {}
    for route in _flat_routes(main.app.routes):
        path = getattr(route, "path", "")
        if "{org_id}" not in path:
            continue
        for method in getattr(route, "methods", set()) - {"HEAD", "OPTIONS"}:
            found[(method, path)] = route
    return found


def test_route_table_matches_the_app():
    in_app = set(_org_routes())
    in_table = {(r.method, r.template) for r in ROUTES}
    assert in_app - in_table == set(), "org-scoped routes missing from the matrix: add them to ROUTES"
    assert in_table - in_app == set(), "matrix lists routes that no longer exist"


def _uses_org_context(dependant) -> bool:
    for dep in dependant.dependencies:
        if getattr(dep.call, "is_org_context", False) or _uses_org_context(dep):
            return True
    return False


def test_every_org_scoped_route_uses_the_org_context_dependency():
    missing = sorted(f"{m} {p}" for (m, p), route in _org_routes().items() if not _uses_org_context(route.dependant))
    assert missing == [], f"routes without Depends(org_context(...)): {missing}"


# ---------------------------------------------------------------- scenarios

@by_label
async def test_anonymous_callers_get_401(world, r):
    response = await _call(world, r, user_id=None, path_org=world.a)
    assert response.status_code == 401


@by_label
@pytest.mark.parametrize("who", ["other_org_owner", "no_org_user"])
async def test_non_members_cannot_reach_another_orgs_routes(world, r, who):
    user_id = world.b.owner_id if who == "other_org_owner" else world.nobody_id
    response = await _call(world, r, user_id=user_id, path_org=world.a)
    assert response.status_code in (403, 404), response.text
    assert "Org A" not in response.text and "A Client" not in response.text


@by_label
async def test_roles_below_the_minimum_are_forbidden(world, r):
    for role in ROLE_ORDER[:ROLE_ORDER.index(r.role)]:
        response = await _call(world, r, user_id=world.a.user_for(role), path_org=world.a)
        assert response.status_code == 403, f"{role} should be forbidden, got {response.status_code}: {response.text}"


def test_every_cashier_route_exists_in_the_table():
    assert CASHIER_ROUTES <= {(r.method, r.suffix) for r in ROUTES}


@by_label
async def test_the_cashier_matches_the_matrix(world, r):
    """The cashier is not on the viewer < member < admin < owner scale: it has its own list of routes (CASHIER_ROUTES). Anything else is
    refused by the role check itself (not by some later rule), and the routes it may call are never refused by it."""
    response = await _call(world, r, user_id=world.a.cashier_id, path_org=world.a)
    refused_by_role = response.status_code == 403 and response.json().get("detail") == ROLE_DENIED
    if r.cashier:
        assert not refused_by_role and response.status_code != 401, response.text
        assert response.status_code < 500 or (response.status_code == 503 and r.storage_503_ok), response.text
    else:
        assert refused_by_role, f"{response.status_code}: {response.text}"


@by_label
async def test_the_minimum_role_is_authorized(world, r):
    response = await _call(world, r, user_id=world.a.user_for(r.role), path_org=world.a)
    assert response.status_code not in (401, 403), response.text
    if not r.not_found_ok:
        assert response.status_code != 404, response.text
    assert response.status_code < 500 or (response.status_code == 503 and r.storage_503_ok), response.text


@pytest.mark.parametrize("r", [r for r in ROUTES if _child_params(r)], ids=lambda r: r.label)
async def test_another_orgs_child_ids_are_never_reachable_through_your_own_org(world, r):
    response = await _call(world, r, user_id=world.b.owner_id, path_org=world.b, ids=world.a)
    assert response.status_code in (404, 422), f"{response.status_code}: {response.text}"
    assert "A Client" not in response.text and "Org A" not in response.text


@pytest.mark.parametrize("r", [r for r in ROUTES if r.modules], ids=lambda r: r.label)
async def test_a_disabled_module_blocks_the_route(world, r):
    for module_id in r.modules:
        await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = ?", [world.a.org_id, module_id])
        response = await _call(world, r, user_id=world.a.owner_id, path_org=world.a)
        assert response.status_code == 403, f"{module_id} off: {response.status_code} {response.text}"
        assert module_id in response.text
        await world.db.execute("UPDATE org_modules SET enabled = 1 WHERE org_id = ? AND module_id = ?", [world.a.org_id, module_id])


@pytest.mark.parametrize("r", [r for r in ROUTES if r.modules], ids=lambda r: r.label)
async def test_a_plan_that_does_not_include_the_module_blocks_the_route(world, r):
    await world.db.execute("UPDATE orgs SET plan_id = 'no-such-plan' WHERE id = ?", [world.a.org_id])
    response = await _call(world, r, user_id=world.a.owner_id, path_org=world.a)
    assert response.status_code == 403, f"{response.status_code} {response.text}"


# ---------------------------------------------------------------- ids carried in request bodies

async def test_foreign_ids_in_request_bodies_are_rejected(world):
    base = f"/api/v1/organizations/{world.b.org_id}"
    owner = world.b.owner_id
    cases = [
        ("POST", "/documents", {**INVOICE, "client_id": world.a.client_id}),
        ("POST", "/documents", {**INVOICE, "project_id": world.a.project_id}),
        ("POST", "/projects", {"name": "P", "start_date": "2026-01-01", "client_id": world.a.client_id}),
        ("PUT", f"/projects/{world.b.project_id}", {"name": "P", "start_date": "2026-01-01", "client_id": world.a.client_id}),
        ("PUT", f"/documents/{world.b.invoice_id}", {**INVOICE, "client_id": world.a.client_id}),
    ]
    for method, path, body in cases:
        response = await world.request(method, base + path, owner, json=body)
        assert response.status_code == 404, f"{method} {path} {body}: {response.status_code} {response.text}"


async def test_a_letter_cannot_reference_another_orgs_employee(world):
    response = await world.request(
        "POST", f"/api/v1/organizations/{world.b.org_id}/letters", world.b.owner_id,
        files={"file": ("l.pdf", b"%PDF-1.4 x", "application/pdf")},
        data={"metadata": json.dumps({"letter_type": "offer", "issue_date": "2026-01-01", "employee_id": world.a.employee_id})})
    assert response.status_code == 404


# ---------------------------------------------------------------- module of a document's kind

async def test_documents_check_the_module_of_their_kind(world):
    base = f"/api/v1/organizations/{world.a.org_id}"
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'quotes'", [world.a.org_id])
    quote_list = await world.request("GET", base + "/documents?kind=quote", world.a.owner_id)
    quote_get = await world.request("GET", base + f"/documents/{world.a.quote_id}", world.a.owner_id)
    quote_create = await world.request("POST", base + "/documents", world.a.owner_id, json={**INVOICE, "kind": "quote"})
    invoice_list = await world.request("GET", base + "/documents?kind=invoice", world.a.owner_id)
    assert [quote_list.status_code, quote_get.status_code, quote_create.status_code] == [403, 403, 403]
    assert invoice_list.status_code == 200


async def test_a_clients_overview_only_includes_enabled_modules(world):
    base = f"/api/v1/organizations/{world.a.org_id}"
    full = (await world.request("GET", base + f"/clients/{world.a.client_id}/overview", world.a.owner_id)).json()
    assert full["projects"] and {d["kind"] for d in full["documents"]} == {"quote", "invoice"}
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id IN ('projects', 'quotes')", [world.a.org_id])
    partial = (await world.request("GET", base + f"/clients/{world.a.client_id}/overview", world.a.owner_id)).json()
    assert partial["projects"] == []
    assert {d["kind"] for d in partial["documents"]} == {"invoice"}


# ---------------------------------------------------------------- events

def test_every_mutating_route_declares_a_catalogued_event():
    from app.events import EVENT_TYPES
    silent = [r.label for r in ROUTES if r.method in MUTATING and not r.event]
    assert silent == [], f"mutating routes with no declared event: {silent}"
    unknown = {name for r in ROUTES for name in r.event} - EVENT_TYPES
    assert unknown == set(), f"events missing from events.EVENT_TYPES: {unknown}"


@pytest.mark.parametrize("r", [r for r in ROUTES if r.event], ids=lambda r: r.label)
async def test_a_mutating_route_records_its_events_with_the_caller_as_actor(world, r):
    if r.suffix in ("/quotes/{quote_id}/convert-to-invoice", "/quotes/{quote_id}/create-project"):
        # Conversion now requires an approved source; retain success/event assertions below.
        approved = await world.request("PATCH", f"/api/v1/organizations/{world.a.org_id}/documents/{world.a.quote_id}/status",
                                       world.a.admin_id, json={"status": "approved"})
        assert approved.status_code == 200, approved.text
    before = (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]
    user_id = world.a.user_for(r.role)
    response = await _call(world, r, user_id=user_id, path_org=world.a)
    assert response.status_code < 300, response.text
    recorded = await world.db.query(
        "SELECT event_type, org_id, actor_type, actor_id, created_by_user_id, correlation_id, event_version FROM events WHERE id > ?", [before])
    assert set(r.event) <= {e["event_type"] for e in recorded}, [e["event_type"] for e in recorded]
    for event in recorded:
        assert event["org_id"] == world.a.org_id
        assert event["actor_type"] == "user" and event["actor_id"] == user_id and event["created_by_user_id"] == user_id
        assert event["event_version"] == 1 and event["correlation_id"]
