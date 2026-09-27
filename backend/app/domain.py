from __future__ import annotations

import json
import re
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException

from .migrations import CURRENT_MODULE_IDS
from .schemas import (
    ClientPayload, CustomTablePayload, DocumentPayload, EmployeePayload, ExpensePayload, LetterPayload,
    MilestonePayload, OrganizationPayload, PaymentPayload, ProjectPayload, TaxRatePayload,
)
from .turso import TursoPipelineClient


READ_ROLES = {"owner", "admin", "member", "viewer"}
EDIT_ROLES = {"owner", "admin", "member"}
MANAGE_ROLES = {"owner", "admin"}

DEFAULT_PLAN_ID = "trial"

# Every plan maps to every module today -- future paid tiers land here as a
# data change, not a rebuild of the enforcement path (ARCHITECTURE.md §6.3).
PLAN_MODULE_MAP: dict[str, list[str]] = {
    "trial": list(CURRENT_MODULE_IDS),
}


@dataclass(frozen=True)
class BusinessTypePreset:
    modules: tuple[str, ...]
    default_due_days: int
    default_payment_terms: str
    retention_percent: float


# Verbatim from ARCHITECTURE.md §4. Keep these two in lockstep -- this is the
# single source of truth the backend seeds from; the Flutter onboarding
# wizard's own copy of these presets is a UI convenience, not authoritative.
BUSINESS_TYPE_PRESETS: dict[str, BusinessTypePreset] = {
    "subcontractor": BusinessTypePreset(
        modules=("dashboard", "projects", "clients", "quotes", "invoices", "payments", "doc_stamper"),
        default_due_days=30,
        default_payment_terms="Net 30 Days. 5% Retention withheld until practical completion.",
        retention_percent=5.0,
    ),
    "agency": BusinessTypePreset(
        modules=("dashboard", "projects", "clients", "quotes", "invoices", "payments", "team", "employees"),
        default_due_days=15,
        default_payment_terms="50% Advance on project kickoff, 50% upon final delivery.",
        retention_percent=0.0,
    ),
    "professional": BusinessTypePreset(
        modules=("dashboard", "clients", "quotes", "invoices", "payments", "letters", "doc_stamper", "team"),
        default_due_days=14,
        default_payment_terms="Payment due within 14 days of invoice date.",
        retention_percent=0.0,
    ),
    "retail": BusinessTypePreset(
        modules=("dashboard", "clients", "invoices", "payments"),
        default_due_days=0,
        default_payment_terms="Due upon receipt.",
        retention_percent=0.0,
    ),
    "custom": BusinessTypePreset(
        modules=tuple(CURRENT_MODULE_IDS),
        default_due_days=15,
        default_payment_terms="",
        retention_percent=0.0,
    ),
}


def entitled_modules(plan_id: str) -> set[str]:
    """Unknown plan ids fail closed (empty set), not open -- a typo'd or
    future plan_id can't accidentally grant every module."""
    return set(PLAN_MODULE_MAP.get(plan_id, ()))


def resolve_module_selection(requested: list[str], plan_id: str) -> set[str]:
    unknown = set(requested) - set(CURRENT_MODULE_IDS)
    if unknown:
        raise HTTPException(status_code=422, detail=f"Unknown module id(s): {sorted(unknown)}")
    disallowed = set(requested) - entitled_modules(plan_id)
    if disallowed:
        raise HTTPException(status_code=403, detail=f"Your plan does not include module(s): {sorted(disallowed)}")
    return set(requested)


async def seed_org_modules(db: TursoPipelineClient, org_id: int, modules: set[str]) -> None:
    """Upsert every registered module's visibility row for one org. Used both
    for brand-new orgs (every row is new) and for re-seeding an org that
    already has all 10 rows (ON CONFLICT DO UPDATE flips `enabled`), which is
    what makes this safely reusable for a future re-apply-preset action."""
    await db.batch([
        (
            "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (?, ?, ?) "
            "ON CONFLICT(org_id, module_id) DO UPDATE SET enabled = excluded.enabled",
            [org_id, module_id, 1 if module_id in modules else 0],
        )
        for module_id in CURRENT_MODULE_IDS
    ])


@dataclass(frozen=True)
class ResolvedPreset:
    business_type: str
    modules: set[str]
    due_days: int
    payment_terms: str
    meta_json: dict[str, Any]


def resolve_preset(
    business_type: str,
    *,
    plan_id: str,
    requested_modules: list[str] | None = None,
    due_days_override: int | None = None,
    payment_terms_override: str | None = None,
    base_meta_json: dict[str, Any] | None = None,
) -> ResolvedPreset:
    """The one place business-type presets get turned into concrete values.
    `requested_modules` (the onboarding wizard's Step-2-edited list, or the
    modules settings panel's toggle state) is authoritative when given --
    the preset's module list is only a fallback for a caller that sends
    business_type alone (e.g. a future minimal AI tool call), never an
    override that clobbers a user's own explicit choice (ARCHITECTURE.md
    §6.3: visibility is a client preference; only entitlement is enforced
    server-side, via resolve_module_selection below)."""
    preset = BUSINESS_TYPE_PRESETS[business_type]
    modules = resolve_module_selection(
        list(requested_modules) if requested_modules is not None else list(preset.modules), plan_id)
    meta = dict(base_meta_json or {})
    meta.setdefault("default_retention_percent", preset.retention_percent)
    return ResolvedPreset(
        business_type=business_type,
        modules=modules,
        due_days=due_days_override if due_days_override is not None else preset.default_due_days,
        payment_terms=payment_terms_override if payment_terms_override is not None else preset.default_payment_terms,
        meta_json=meta,
    )


def now_iso() -> str:
    return datetime.now(UTC).isoformat()


def slugify(value: str) -> str:
    base = re.sub(r"(^-+|-+$)", "", re.sub(r"[^a-z0-9]+", "-", value.lower()))
    suffix = format(int(datetime.now(UTC).timestamp() * 1000), "x")
    return f"{base or 'org'}-{suffix}"


async def get_user(db: TursoPipelineClient, user_id: int) -> dict[str, Any]:
    user = await db.one("SELECT id, username, display_name, email, is_super_admin, status FROM users WHERE id = ?", [user_id])
    if not user or user.get("status") != "active":
        raise HTTPException(status_code=401, detail="User account is unavailable")
    return user


async def membership(db: TursoPipelineClient, user: dict[str, Any], org_id: int) -> str:
    if int(user.get("is_super_admin") or 0) == 1:
        return "owner"
    member = await db.one("SELECT role FROM org_members WHERE org_id = ? AND user_id = ?", [org_id, user["id"]])
    if not member:
        raise HTTPException(status_code=404, detail="Organization not found")
    return str(member["role"])


async def require_org(db: TursoPipelineClient, user: dict[str, Any], org_id: int, roles: set[str] = READ_ROLES) -> str:
    role = await membership(db, user, org_id)
    if role not in roles:
        raise HTTPException(status_code=403, detail="Your organization role cannot perform this action")
    return role


async def require_module(db: TursoPipelineClient, org_id: int, module_id: str) -> None:
    row = await db.one("SELECT enabled FROM org_modules WHERE org_id = ? AND module_id = ?", [org_id, module_id])
    if not row or int(row.get("enabled") or 0) != 1:
        raise HTTPException(status_code=403, detail=f"Your organization is not subscribed to the '{module_id}' module")


async def record_event(
    db: TursoPipelineClient,
    *,
    org_id: int | None,
    event_type: str,
    entity_type: str | None = None,
    entity_id: int | None = None,
    payload: dict[str, Any] | None = None,
    created_by_user_id: int | None = None,
    ip_address: str | None = None,
    user_agent: str | None = None,
) -> None:
    """Single write path for the shared events table -- business activity,
    security/audit events, and the future AI/notifications substrate all read
    from this one log instead of parallel per-feature mechanisms."""
    await db.execute(
        '''INSERT INTO events (org_id, event_type, entity_type, entity_id, payload_json, created_by_user_id, ip_address, user_agent)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)''',
        [org_id, event_type, entity_type, entity_id, json.dumps(payload or {}), created_by_user_id, ip_address, user_agent],
    )


def serialize_user(row: dict[str, Any]) -> dict[str, Any]:
    return {key: row.get(key) for key in ("id", "username", "display_name", "email", "is_super_admin")}


async def organizations_for_user(db: TursoPipelineClient, user: dict[str, Any]) -> list[dict[str, Any]]:
    if int(user.get("is_super_admin") or 0) == 1:
        return await db.query("SELECT id, slug, name, 'owner' AS role FROM orgs WHERE status = 'active' ORDER BY name")
    return await db.query('''SELECT o.id, o.slug, o.name, m.role FROM org_members m
        JOIN orgs o ON o.id = m.org_id WHERE m.user_id = ? AND o.status = 'active' ORDER BY o.name''', [user["id"]])


async def create_organization(db: TursoPipelineClient, user: dict[str, Any], payload: OrganizationPayload) -> dict[str, Any]:
    slug = slugify(payload.name)
    fields_set = payload.model_fields_set
    resolved = resolve_preset(
        payload.business_type,
        plan_id=DEFAULT_PLAN_ID,
        requested_modules=payload.enabled_modules,
        due_days_override=payload.default_due_days if "default_due_days" in fields_set else None,
        payment_terms_override=payload.default_payment_terms if "default_payment_terms" in fields_set else None,
        base_meta_json=payload.meta_json,
    )
    # Random 62-bit id instead of AUTOINCREMENT's sequential 1, 2, 3... --
    # a guessable org id turns any future authorization gap into something
    # trivially mass-enumerable, and leaks signup order/count as a side effect.
    # Collision odds at this id-space size are negligible; retry a few times
    # rather than assume it away.
    for attempt in range(5):
        org_id = secrets.randbits(62)
        try:
            await db.execute('''INSERT INTO orgs (id, slug, name, tagline, industry, address, phone, email, website,
                tax_id, registration_number, founded_year, company_size, logo_url, stamp_url, signature_url, bank_details, currency,
                letterhead_url, name_arabic, brand_color, default_pdf_template, quote_number_prefix, invoice_number_prefix,
                next_quote_number, next_invoice_number, default_payment_terms, default_due_days, fiscal_year_start_month, created_by_user_id,
                business_type, plan_id, meta_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                [org_id, slug, payload.name, payload.tagline, payload.industry, payload.address, payload.phone, payload.email,
                 payload.website, payload.tax_id, payload.registration_number, payload.founded_year, payload.company_size,
                 payload.logo_url, payload.stamp_url, payload.signature_url, payload.bank_details, payload.currency,
                 payload.letterhead_url, payload.name_arabic, payload.brand_color, payload.default_pdf_template,
                 payload.quote_number_prefix, payload.invoice_number_prefix, payload.next_quote_number, payload.next_invoice_number,
                 resolved.payment_terms, resolved.due_days, payload.fiscal_year_start_month, user["id"],
                 resolved.business_type, DEFAULT_PLAN_ID, json.dumps(resolved.meta_json)])
            break
        except Exception:
            if attempt == 4:
                raise
    try:
        await db.batch([
            ("INSERT INTO org_members (org_id, user_id, role, invited_by) VALUES (?, ?, 'owner', ?)", [org_id, user["id"], user["id"]]),
            ("UPDATE users SET default_org_id = ? WHERE id = ? AND default_org_id IS NULL", [org_id, user["id"]]),
        ])
        await seed_org_modules(db, org_id, resolved.modules)
    except Exception:
        await db.execute("DELETE FROM orgs WHERE id = ?", [org_id])
        raise
    return await get_organization(db, user, org_id)


async def get_organization(db: TursoPipelineClient, user: dict[str, Any], org_id: int) -> dict[str, Any]:
    await require_org(db, user, org_id)
    org = await db.one("SELECT * FROM orgs WHERE id = ? AND status = 'active'", [org_id])
    if not org:
        raise HTTPException(status_code=404, detail="Organization not found")
    return org


async def update_organization(db: TursoPipelineClient, user: dict[str, Any], org_id: int, payload: OrganizationPayload) -> dict[str, Any]:
    await require_org(db, user, org_id, MANAGE_ROLES)
    await db.execute('''UPDATE orgs SET name=?, tagline=?, industry=?, address=?, phone=?, email=?, website=?,
        tax_id=?, registration_number=?, founded_year=?, company_size=?, logo_url=?, stamp_url=?, signature_url=?, bank_details=?, currency=?,
        letterhead_url=?, name_arabic=?, brand_color=?, default_pdf_template=?, quote_number_prefix=?, invoice_number_prefix=?,
        next_quote_number=?, next_invoice_number=?, default_payment_terms=?, default_due_days=?, fiscal_year_start_month=?,
        updated_at=datetime('now') WHERE id = ?''',
        [payload.name, payload.tagline, payload.industry, payload.address, payload.phone, payload.email, payload.website,
         payload.tax_id, payload.registration_number, payload.founded_year, payload.company_size, payload.logo_url,
         payload.stamp_url, payload.signature_url, payload.bank_details, payload.currency,
         payload.letterhead_url, payload.name_arabic, payload.brand_color, payload.default_pdf_template,
         payload.quote_number_prefix, payload.invoice_number_prefix, payload.next_quote_number, payload.next_invoice_number,
         payload.default_payment_terms, payload.default_due_days, payload.fiscal_year_start_month, org_id])
    return await get_organization(db, user, org_id)


async def verify_child(db: TursoPipelineClient, org_id: int, table: str, entity_id: int, *, project: bool = False) -> dict[str, Any]:
    if table not in {"employees", "clients", "projects", "documents", "letters", "attachments", "invoice_payments", "project_milestones", "project_expenses", "tax_rates"}:
        raise RuntimeError("Invalid table")
    if table in {"project_milestones", "project_expenses"}:
        row = await db.one(f"SELECT t.* FROM {table} t JOIN projects p ON p.id = t.project_id WHERE t.id = ? AND p.org_id = ?", [entity_id, org_id])
    else:
        row = await db.one(f"SELECT * FROM {table} WHERE id = ? AND org_id = ?", [entity_id, org_id])
    if not row:
        raise HTTPException(status_code=404, detail="Resource not found")
    return row


async def list_employees(db: TursoPipelineClient, org_id: int) -> list[dict[str, Any]]:
    return await db.query("SELECT * FROM employees WHERE org_id = ? ORDER BY created_at DESC, id DESC", [org_id])


async def save_employee(db: TursoPipelineClient, org_id: int, payload: EmployeePayload, employee_id: int | None = None) -> dict[str, Any]:
    values = [payload.name, payload.email, payload.phone, payload.role, payload.department, payload.salary, payload.joining_date,
              payload.status, payload.date_of_birth, payload.nationality, payload.national_id, payload.passport_number, payload.passport_expiry,
              json.dumps(payload.meta_json)]
    if employee_id is None:
        result = await db.execute('''INSERT INTO employees (org_id, name, email, phone, role, department, salary, joining_date,
            status, date_of_birth, nationality, national_id, passport_number, passport_expiry, meta_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''', [org_id, *values])
        employee_id = result.last_insert_id
    else:
        await db.execute('''UPDATE employees SET name=?, email=?, phone=?, role=?, department=?, salary=?, joining_date=?, status=?,
            date_of_birth=?, nationality=?, national_id=?, passport_number=?, passport_expiry=?, meta_json=?, updated_at=datetime('now')
            WHERE org_id = ? AND id = ?''', [*values, org_id, employee_id])
    return (await verify_child(db, org_id, "employees", int(employee_id)))


async def delete_employee(db: TursoPipelineClient, org_id: int, employee_id: int) -> None:
    await verify_child(db, org_id, "employees", employee_id)
    await db.batch([
        ("DELETE FROM attachments WHERE org_id = ? AND owner_type = 'employee' AND owner_id = ?", [org_id, employee_id]),
        ("DELETE FROM employees WHERE org_id = ? AND id = ?", [org_id, employee_id]),
    ])


async def list_clients(db: TursoPipelineClient, org_id: int) -> list[dict[str, Any]]:
    return await db.query("SELECT * FROM clients WHERE org_id = ? ORDER BY created_at DESC, id DESC", [org_id])


async def save_client(db: TursoPipelineClient, org_id: int, payload: ClientPayload, client_id: int | None = None) -> dict[str, Any]:
    values = [payload.name, payload.contact_name, payload.email, payload.phone, payload.address, payload.industry, payload.website, payload.notes, payload.status, json.dumps(payload.meta_json)]
    if client_id is None:
        result = await db.execute('''INSERT INTO clients (org_id, name, contact_name, email, phone, address, industry, website, notes, status, meta_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''', [org_id, *values])
        client_id = result.last_insert_id
    else:
        await verify_child(db, org_id, "clients", client_id)
        await db.execute('''UPDATE clients SET name=?, contact_name=?, email=?, phone=?, address=?, industry=?, website=?, notes=?, status=?, meta_json=?,
            updated_at=datetime('now') WHERE org_id = ? AND id = ?''', [*values, org_id, client_id])
    return (await verify_child(db, org_id, "clients", int(client_id)))


async def delete_client(db: TursoPipelineClient, org_id: int, client_id: int) -> None:
    await verify_child(db, org_id, "clients", client_id)
    await db.execute("DELETE FROM clients WHERE org_id = ? AND id = ?", [org_id, client_id])


async def list_projects(db: TursoPipelineClient, org_id: int, client_id: int | None = None) -> list[dict[str, Any]]:
    sql = "SELECT * FROM projects WHERE org_id = ?"
    args: list[Any] = [org_id]
    if client_id is not None:
        sql += " AND client_id = ?"
        args.append(client_id)
    return await db.query(sql + " ORDER BY created_at DESC, id DESC", args)


async def save_project(db: TursoPipelineClient, org_id: int, payload: ProjectPayload, project_id: int | None = None) -> dict[str, Any]:
    if payload.client_id is not None:
        await verify_child(db, org_id, "clients", payload.client_id)
    values = [payload.client_id, payload.name, payload.tagline, payload.contract_value, payload.status, payload.start_date, payload.end_date, json.dumps(payload.meta_json)]
    if project_id is None:
        result = await db.execute('''INSERT INTO projects (org_id, client_id, name, tagline, contract_value, status, start_date, end_date, meta_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)''', [org_id, *values])
        project_id = result.last_insert_id
    else:
        await db.execute('''UPDATE projects SET client_id=?, name=?, tagline=?, contract_value=?, status=?, start_date=?, end_date=?, meta_json=?,
            updated_at=datetime('now') WHERE id=? AND org_id=?''', [*values, project_id, org_id])
    return await verify_child(db, org_id, "projects", int(project_id))


async def delete_project(db: TursoPipelineClient, org_id: int, project_id: int) -> None:
    await verify_child(db, org_id, "projects", project_id)
    await db.batch([
        ("DELETE FROM project_milestones WHERE project_id = ?", [project_id]),
        ("DELETE FROM project_expenses WHERE project_id = ?", [project_id]),
        ("UPDATE documents SET project_id = NULL WHERE org_id = ? AND project_id = ?", [org_id, project_id]),
        ("DELETE FROM projects WHERE org_id = ? AND id = ?", [org_id, project_id]),
    ])


async def list_milestones(db: TursoPipelineClient, org_id: int, project_id: int) -> list[dict[str, Any]]:
    await verify_child(db, org_id, "projects", project_id)
    return await db.query("SELECT * FROM project_milestones WHERE project_id = ? ORDER BY id", [project_id])


async def save_milestone(db: TursoPipelineClient, org_id: int, project_id: int, payload: MilestonePayload, milestone_id: int | None = None) -> dict[str, Any]:
    await verify_child(db, org_id, "projects", project_id)
    values = [payload.title, payload.billing_percentage, payload.amount, payload.status, payload.invoice_id]
    if milestone_id is None:
        result = await db.execute('''INSERT INTO project_milestones (project_id, title, billing_percentage, amount, status, invoice_id)
            VALUES (?, ?, ?, ?, ?, ?)''', [project_id, *values])
        milestone_id = result.last_insert_id
    else:
        await verify_child(db, org_id, "project_milestones", milestone_id)
        await db.execute("UPDATE project_milestones SET title=?, billing_percentage=?, amount=?, status=?, invoice_id=? WHERE id=? AND project_id=?", [*values, milestone_id, project_id])
    return await verify_child(db, org_id, "project_milestones", int(milestone_id))


async def list_expenses(db: TursoPipelineClient, org_id: int, project_id: int) -> list[dict[str, Any]]:
    await verify_child(db, org_id, "projects", project_id)
    return await db.query("SELECT * FROM project_expenses WHERE project_id = ? ORDER BY date_logged DESC, id DESC", [project_id])


async def save_expense(db: TursoPipelineClient, org_id: int, project_id: int, payload: ExpensePayload, expense_id: int | None = None) -> dict[str, Any]:
    await verify_child(db, org_id, "projects", project_id)
    values = [payload.type, payload.description, payload.amount, payload.date_logged]
    if expense_id is None:
        result = await db.execute("INSERT INTO project_expenses (project_id, type, description, amount, date_logged) VALUES (?, ?, ?, ?, ?)", [project_id, *values])
        expense_id = result.last_insert_id
    else:
        await verify_child(db, org_id, "project_expenses", expense_id)
        await db.execute("UPDATE project_expenses SET type=?, description=?, amount=?, date_logged=? WHERE id=? AND project_id=?", [*values, expense_id, project_id])
    return await verify_child(db, org_id, "project_expenses", int(expense_id))


def _numeric_cell(row: list[str], col_index: int) -> float:
    if col_index < 0 or col_index >= len(row):
        return 0.0
    cleaned = re.sub(r"[^0-9.-]", "", row[col_index])
    try:
        return float(cleaned) if cleaned else 0.0
    except ValueError:
        return 0.0


def _has_auto_amount(table: CustomTablePayload) -> bool:
    return (
        table.quantity_column_index is not None
        and table.rate_column_index is not None
        and table.quantity_column_index != table.rate_column_index
    )


def _table_subtotal(table: CustomTablePayload) -> float:
    if table.amount_column_index is None or not (0 <= table.amount_column_index < len(table.headers)):
        return 0.0
    auto_amount = _has_auto_amount(table)
    subtotal = 0.0
    for row in table.rows:
        if auto_amount:
            subtotal += _numeric_cell(row, table.quantity_column_index) * _numeric_cell(row, table.rate_column_index)
        elif len(row) > table.amount_column_index:
            subtotal += _numeric_cell(row, table.amount_column_index)
    return subtotal


def _table_to_dict(table: CustomTablePayload) -> dict[str, Any]:
    return {
        "headers": table.headers,
        "rows": table.rows,
        "amountColumnIndex": table.amount_column_index,
        "quantityColumnIndex": table.quantity_column_index,
        "rateColumnIndex": table.rate_column_index,
        "columnWidths": table.column_widths,
        "rowHeights": table.row_heights,
        "label": table.label,
        "showSubtotal": table.show_subtotal,
        "showTotal": table.show_total,
        "boxedTotal": table.boxed_total,
        "fontSize": table.font_size,
        "cellPadding": table.cell_padding,
        "orientation": table.orientation,
        "centerMergedCells": table.center_merged_cells,
    }


def document_item_json(payload: DocumentPayload) -> tuple[str, float]:
    if payload.custom_table is not None:
        tables = [payload.custom_table, *(payload.additional_tables or [])]
        subtotal = sum(_table_subtotal(t) for t in tables)
        return json.dumps({
            "isCustomTable": True,
            **_table_to_dict(payload.custom_table),
            "additionalTables": [_table_to_dict(t) for t in payload.additional_tables] if payload.additional_tables else None,
        }), subtotal
    subtotal = 0.0
    items: list[dict[str, Any]] = []
    for item in payload.items:
        total = 0.0 if item.type == "descriptionOnly" else (item.unit_price if item.type == "flatFee" else item.quantity * item.unit_price)
        subtotal += total
        items.append({"description": item.description, "quantity": item.quantity, "unitPrice": item.unit_price, "type": item.type})
    return json.dumps(items), subtotal


def compute_document_totals(subtotal: float, payload: DocumentPayload) -> tuple[float, float, float, float]:
    """Returns (tax, total, retention_amount, balance_due). Must stay in lockstep
    with the Dart Quote/Invoice/Document getters in lib/models/models.dart."""
    discount_amount = subtotal * payload.discount_value / 100 if payload.discount_is_percent else payload.discount_value
    net_subtotal = subtotal - discount_amount
    tax = net_subtotal * payload.tax_percent / 100
    total = net_subtotal + tax + payload.shipping_charges + payload.adjustment + payload.round_off
    retention_amount = total * payload.retention_percent / 100
    return tax, total, retention_amount, total - retention_amount


async def save_document(db: TursoPipelineClient, org_id: int, user_id: int, payload: DocumentPayload, document_id: int | None = None) -> dict[str, Any]:
    if payload.client_id is not None:
        await verify_child(db, org_id, "clients", payload.client_id)
    if payload.project_id is not None:
        await verify_child(db, org_id, "projects", payload.project_id)
    items_json, subtotal = document_item_json(payload)
    _, total, retention_amount, balance_due = compute_document_totals(subtotal, payload)
    values = [payload.client_id, payload.project_id, payload.kind, payload.reference, payload.recipient, payload.client_email,
              payload.client_address, payload.status, payload.issue_date, payload.due_date, payload.notes, payload.tax_percent,
              items_json, total, balance_due, payload.project, payload.payment_terms, payload.bank_details, payload.pdf_layout,
              payload.retention_percent, retention_amount, payload.retention_release_date, payload.retention_status,
              payload.discount_value, int(payload.discount_is_percent), payload.shipping_charges, payload.adjustment, payload.round_off,
              json.dumps(payload.meta_json)]
    # meta_json is appended at the end of `values` deliberately -- both
    # slices below (`values[15:]` / `values[16:]`) already read "from here to
    # the end of the list", so a value appended after the existing fields
    # flows through automatically without needing to recount any index in
    # the middle of this already-fragile positional splice.
    if document_id is None:
        result = await db.execute('''INSERT INTO documents (org_id, client_id, project_id, kind, reference, recipient, client_email,
            client_address, status, issue_date, due_date, notes, tax_percent, items_json, total, balance_due, created_by_user_id,
            project, payment_terms, bank_details, pdf_layout, retention_percent, retention_amount, retention_release_date, retention_status,
            discount_value, discount_is_percent, shipping_charges, adjustment, round_off, meta_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''', [org_id, *values[:15], user_id, *values[15:]])
        document_id = result.last_insert_id
    else:
        previous = await verify_child(db, org_id, "documents", document_id)
        if previous.get("kind") != payload.kind:
            raise HTTPException(status_code=422, detail="Document kind cannot change")
        await db.execute('''UPDATE documents SET client_id=?, project_id=?, reference=?, recipient=?, client_email=?, client_address=?,
            status=?, issue_date=?, due_date=?, notes=?, tax_percent=?, items_json=?, total=?, balance_due=?, project=?, payment_terms=?,
            bank_details=?, pdf_layout=?, retention_percent=?, retention_amount=?, retention_release_date=?, retention_status=?,
            discount_value=?, discount_is_percent=?, shipping_charges=?, adjustment=?, round_off=?, meta_json=?, updated_at=datetime('now')
            WHERE org_id=? AND id=?''', [*values[:2], *values[3:16], *values[16:], org_id, document_id])
        if payload.kind == "invoice":
            await recalculate_invoice(db, org_id, document_id)
    return await verify_child(db, org_id, "documents", int(document_id))


async def list_documents(db: TursoPipelineClient, org_id: int, kind: str, client_id: int | None = None) -> list[dict[str, Any]]:
    sql = "SELECT * FROM documents WHERE org_id = ? AND kind = ?"
    args: list[Any] = [org_id, kind]
    if client_id is not None:
        sql += " AND (client_id = ? OR project_id IN (SELECT id FROM projects WHERE client_id = ?))"
        args.extend([client_id, client_id])
    return await db.query(sql + " ORDER BY created_at DESC, id DESC", args)


async def recalculate_invoice(db: TursoPipelineClient, org_id: int, invoice_id: int) -> dict[str, Any]:
    invoice = await verify_child(db, org_id, "documents", invoice_id)
    if invoice.get("kind") != "invoice":
        raise HTTPException(status_code=422, detail="Payments are only available for invoices")
    payments = await db.one("SELECT COALESCE(SUM(amount), 0) AS paid FROM invoice_payments WHERE org_id = ? AND invoice_id = ?", [org_id, invoice_id])
    paid = float(payments["paid"] if payments else 0)
    total = float(invoice.get("total") or 0)
    retention = float(invoice.get("retention_amount") or 0)
    cash_expected = total - retention
    balance_due = max(0.0, cash_expected - paid)
    current = str(invoice.get("status") or "draft")
    if paid <= 0 and current in {"paid", "paid_retention", "partially_paid"}:
        status = "approved"
    elif paid > 0 and balance_due <= 0.01:
        status = "paid_retention" if retention > 0 and paid < total - 0.01 else "paid"
    elif paid > 0:
        status = "partially_paid"
    else:
        status = current
    await db.execute("UPDATE documents SET balance_due=?, status=?, updated_at=datetime('now') WHERE org_id=? AND id=?", [balance_due, status, org_id, invoice_id])
    return await verify_child(db, org_id, "documents", invoice_id)


async def add_payment(db: TursoPipelineClient, org_id: int, invoice_id: int, payload: PaymentPayload) -> dict[str, Any]:
    invoice = await verify_child(db, org_id, "documents", invoice_id)
    if invoice.get("kind") != "invoice":
        raise HTTPException(status_code=422, detail="Payments are only available for invoices")
    payments = await db.one("SELECT COALESCE(SUM(amount), 0) AS paid FROM invoice_payments WHERE org_id=? AND invoice_id=?", [org_id, invoice_id])
    remaining = max(0.0, float(invoice.get("total") or 0) - float(invoice.get("retention_amount") or 0) - float(payments["paid"] or 0))
    if payload.amount > remaining + 0.01:
        raise HTTPException(status_code=422, detail="Payment amount exceeds the outstanding invoice amount")
    result = await db.execute("INSERT INTO invoice_payments (org_id, invoice_id, amount, payment_date, method, notes, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?)", [org_id, invoice_id, payload.amount, payload.payment_date, payload.method, payload.notes, json.dumps(payload.meta_json)])
    await recalculate_invoice(db, org_id, invoice_id)
    return await verify_child(db, org_id, "invoice_payments", int(result.last_insert_id))


async def delete_payment(db: TursoPipelineClient, org_id: int, payment_id: int) -> None:
    payment = await verify_child(db, org_id, "invoice_payments", payment_id)
    await db.execute("DELETE FROM invoice_payments WHERE org_id=? AND id=?", [org_id, payment_id])
    await recalculate_invoice(db, org_id, int(payment["invoice_id"]))


async def list_payments(db: TursoPipelineClient, org_id: int, invoice_id: int | None = None) -> list[dict[str, Any]]:
    if invoice_id is not None:
        await verify_child(db, org_id, "documents", invoice_id)
        return await db.query("SELECT * FROM invoice_payments WHERE org_id=? AND invoice_id=? ORDER BY payment_date DESC, id DESC", [org_id, invoice_id])
    return await db.query('''SELECT p.id, p.org_id, p.invoice_id, p.amount, p.payment_date, p.method, p.notes,
        d.reference AS invoice_ref, d.recipient AS client_name FROM invoice_payments p JOIN documents d ON d.id=p.invoice_id
        WHERE p.org_id=? ORDER BY p.payment_date DESC, p.id DESC''', [org_id])


async def list_letters(db: TursoPipelineClient, org_id: int) -> list[dict[str, Any]]:
    return await db.query("SELECT * FROM letters WHERE org_id=? ORDER BY created_at DESC, id DESC", [org_id])


async def create_letter(db: TursoPipelineClient, org_id: int, user_id: int, payload: LetterPayload, storage_key: str | None) -> dict[str, Any]:
    if payload.employee_id is not None:
        await verify_child(db, org_id, "employees", payload.employee_id)
    result = await db.execute('''INSERT INTO letters (org_id, employee_id, candidate_name, letter_type, issue_date, subject,
        signatory_name, signatory_title, details, meta_json, storage_key, created_by_user_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''', [org_id, payload.employee_id, payload.candidate_name,
        payload.letter_type, payload.issue_date, payload.subject, payload.signatory_name, payload.signatory_title,
        payload.details, json.dumps(payload.meta_json), storage_key, user_id])
    return await verify_child(db, org_id, "letters", int(result.last_insert_id))


async def dashboard(db: TursoPipelineClient, org_id: int) -> dict[str, Any]:
    counts = await db.one('''SELECT (SELECT COUNT(*) FROM employees WHERE org_id=?) AS employees,
        (SELECT COUNT(*) FROM documents WHERE org_id=? AND kind='quote') AS quotes,
        (SELECT COUNT(*) FROM documents WHERE org_id=? AND kind='invoice') AS invoices''', [org_id, org_id, org_id])
    retentions = await db.query("SELECT * FROM documents WHERE org_id=? AND kind='invoice' AND retention_percent > 0 AND retention_status='held' ORDER BY retention_release_date", [org_id])
    total_expenses = await db.one("SELECT COALESCE(SUM(e.amount),0) AS total FROM project_expenses e JOIN projects p ON p.id=e.project_id WHERE p.org_id=?", [org_id])
    profitability = await db.query('''SELECT p.id, p.name, p.contract_value, p.status, COALESCE(inv.revenue,0) AS revenue,
        COALESCE(exp.cost,0) AS cost, COALESCE(inv.revenue,0)-COALESCE(exp.cost,0) AS profit FROM projects p
        LEFT JOIN (SELECT project_id, SUM(total) AS revenue FROM documents WHERE org_id=? AND kind='invoice' AND status!='draft' GROUP BY project_id) inv ON inv.project_id=p.id
        LEFT JOIN (SELECT project_id, SUM(amount) AS cost FROM project_expenses GROUP BY project_id) exp ON exp.project_id=p.id
        WHERE p.org_id=? ORDER BY p.name''', [org_id, org_id])

    # Pre-calculated aggregates so clients avoid downloading entire document tables
    doc_aggregates = await db.one('''SELECT
        COALESCE(SUM(CASE WHEN status != 'draft' THEN total ELSE 0 END), 0) AS total_invoiced,
        COALESCE(SUM(CASE WHEN status != 'draft' THEN balance_due ELSE 0 END), 0) AS total_outstanding,
        COALESCE(SUM(CASE WHEN status = 'paid_retention' AND retention_status = 'held' THEN retention_amount ELSE 0 END), 0) AS total_retention_locked,
        COALESCE(SUM(CASE WHEN strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now') THEN total ELSE 0 END), 0) AS month_billing
        FROM documents WHERE org_id = ? AND kind = 'invoice' ''', [org_id])

    recent_documents = await db.query(
        "SELECT * FROM documents WHERE org_id = ? ORDER BY created_at DESC, id DESC LIMIT 5",
        [org_id],
    )

    return {
        "stats": counts or {"employees": 0, "quotes": 0, "invoices": 0},
        "upcoming_retentions": retentions,
        "total_expenses": float((total_expenses or {}).get("total") or 0),
        "projects_profitability": profitability,
        "total_invoiced": float((doc_aggregates or {}).get("total_invoiced") or 0),
        "total_outstanding": float((doc_aggregates or {}).get("total_outstanding") or 0),
        "total_retention_locked": float((doc_aggregates or {}).get("total_retention_locked") or 0),
        "month_billing": float((doc_aggregates or {}).get("month_billing") or 0),
        "recent_documents": recent_documents,
    }


async def list_org_modules(db: TursoPipelineClient, org_id: int) -> list[str]:
    rows = await db.query("SELECT module_id FROM org_modules WHERE org_id = ? AND enabled = 1", [org_id])
    return [str(row["module_id"]) for row in rows]


async def update_org_modules(db: TursoPipelineClient, org_id: int, requested_modules: list[str]) -> list[str]:
    org = await db.one("SELECT plan_id FROM orgs WHERE id = ?", [org_id])
    if not org:
        raise HTTPException(status_code=404, detail="Organization not found")
    modules = resolve_module_selection(requested_modules, str(org["plan_id"]))
    await seed_org_modules(db, org_id, modules)
    return await list_org_modules(db, org_id)


async def list_tax_rates(db: TursoPipelineClient, org_id: int) -> list[dict[str, Any]]:
    return await db.query("SELECT * FROM tax_rates WHERE org_id = ? ORDER BY is_default DESC, name", [org_id])


async def save_tax_rate(db: TursoPipelineClient, org_id: int, payload: TaxRatePayload, tax_rate_id: int | None = None) -> dict[str, Any]:
    if payload.is_default:
        await db.execute("UPDATE tax_rates SET is_default = 0 WHERE org_id = ?", [org_id])
    values = [payload.name, payload.percent, int(payload.is_default)]
    if tax_rate_id is None:
        result = await db.execute("INSERT INTO tax_rates (org_id, name, percent, is_default) VALUES (?, ?, ?, ?)", [org_id, *values])
        tax_rate_id = result.last_insert_id
    else:
        await db.execute("UPDATE tax_rates SET name=?, percent=?, is_default=? WHERE org_id=? AND id=?", [*values, org_id, tax_rate_id])
    return await verify_child(db, org_id, "tax_rates", int(tax_rate_id))


async def delete_tax_rate(db: TursoPipelineClient, org_id: int, tax_rate_id: int) -> None:
    await verify_child(db, org_id, "tax_rates", tax_rate_id)
    await db.execute("DELETE FROM tax_rates WHERE org_id = ? AND id = ?", [org_id, tax_rate_id])


async def list_events(
    db: TursoPipelineClient,
    org_id: int,
    *,
    event_type: str | None = None,
    created_by_user_id: int | None = None,
    since: str | None = None,
    until: str | None = None,
    limit: int = 200,
) -> list[dict[str, Any]]:
    """Backs the Security section's Audit Log viewer -- reads the same events
    table record_event() writes to, so what's logged is always what's visible."""
    sql = '''SELECT e.*, u.display_name AS actor_name FROM events e
        LEFT JOIN users u ON u.id = e.created_by_user_id WHERE e.org_id = ?'''
    args: list[Any] = [org_id]
    if event_type is not None:
        sql += " AND e.event_type = ?"
        args.append(event_type)
    if created_by_user_id is not None:
        sql += " AND e.created_by_user_id = ?"
        args.append(created_by_user_id)
    if since is not None:
        sql += " AND e.created_at >= ?"
        args.append(since)
    if until is not None:
        sql += " AND e.created_at <= ?"
        args.append(until)
    sql += " ORDER BY e.created_at DESC, e.id DESC LIMIT ?"
    args.append(min(max(limit, 1), 500))
    return await db.query(sql, args)
