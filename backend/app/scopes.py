"""What an API key (agent) may do (ARCHITECTURE.md §10.5).

Every org-scoped route not listed in ``ROUTE_SCOPES`` is human-only: agents can
never manage members, modules, settings, API keys, employees or letters, and can
never delete anything or issue, void or reject a document. A test checks that no
agent-reachable route needs more than member rights.
"""
from __future__ import annotations

SCOPES: dict[str, str] = {
    "org:read": "Read the organization profile, its enabled modules and the tools available to this key",
    "dashboard:read": "Read dashboard totals",
    "clients:read": "List clients and read a client's overview",
    "clients:write": "Create and update clients",
    "projects:read": "Read projects, milestones, expenses and profitability",
    "projects:write": "Create and update projects, milestones and expenses",
    "documents:read": "Read quotes and invoices, their payments summary and their allowed status changes",
    "documents:draft": "Create and edit quotes and invoices while they are drafts (never issue, void or delete)",
    "payments:read": "Read recorded payments",
    "payments:record": "Record a payment against an issued invoice",
}

PREFIX = "/api/v1/organizations/{org_id}"

_AGENT_ROUTES: dict[tuple[str, str], str] = {
    ("GET", ""): "org:read",
    ("GET", "/modules"): "org:read",
    ("GET", "/agent-tools"): "org:read",
    ("GET", "/dashboard"): "dashboard:read",
    ("GET", "/clients"): "clients:read",
    ("GET", "/clients/{client_id}/overview"): "clients:read",
    ("POST", "/clients"): "clients:write",
    ("PUT", "/clients/{client_id}"): "clients:write",
    ("GET", "/projects"): "projects:read",
    ("GET", "/projects/{project_id}"): "projects:read",
    ("GET", "/projects/{project_id}/milestones"): "projects:read",
    ("GET", "/projects/{project_id}/expenses"): "projects:read",
    ("GET", "/projects/{project_id}/profitability"): "projects:read",
    ("POST", "/projects"): "projects:write",
    ("PUT", "/projects/{project_id}"): "projects:write",
    ("POST", "/projects/{project_id}/milestones"): "projects:write",
    ("PUT", "/projects/{project_id}/milestones/{milestone_id}"): "projects:write",
    ("POST", "/projects/{project_id}/expenses"): "projects:write",
    ("PUT", "/projects/{project_id}/expenses/{expense_id}"): "projects:write",
    ("GET", "/documents"): "documents:read",
    ("GET", "/documents/{document_id}"): "documents:read",
    ("GET", "/documents/{document_id}/transitions"): "documents:read",
    ("GET", "/invoices/summary"): "documents:read",
    ("POST", "/documents"): "documents:draft",
    ("PUT", "/documents/{document_id}"): "documents:draft",
    ("GET", "/invoices/{invoice_id}/payments"): "payments:read",
    ("GET", "/payments"): "payments:read",
    ("POST", "/invoices/{invoice_id}/payments"): "payments:record",
}

ROUTE_SCOPES: dict[tuple[str, str], str] = {(method, PREFIX + suffix): scope for (method, suffix), scope in _AGENT_ROUTES.items()}


def required_scope(method: str, route_template: str) -> str | None:
    """The scope an API key needs for this route, or None if the route is human-only."""
    return ROUTE_SCOPES.get((method.upper(), route_template))
