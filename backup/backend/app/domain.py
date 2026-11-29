from __future__ import annotations

import json
import re
import secrets
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import HTTPException

import bcrypt
import asyncio

from . import events
from .events import LAST_INSERT, Latest, UnitOfWork, current_actor, record_event  # noqa: F401  (record_event re-exported)
import math
from .migrations import CURRENT_MODULE_IDS
from . import pii
from . import credit_terms
from . import sale_tax
from .org_time import DEFAULT_TIMEZONE, validate_timezone
from .money import DEFAULT_CURRENCY, compute_breakdown, currency_exponent, from_minor, line_total_minor, normalize_currency, to_minor
from .retail_stock import StockReference, stage_sale_deduction, stage_void_restore
from .payroll_scope import InvalidPayrollScope, decode_employee_ids, eligible_employees, encode_employee_ids, select_eligible_employees
from .schemas import (
    AdvancePayload, AdvanceRepayPayload,
    ChangeOrderPayload, ClientPayload, CompensationComponentPayload, CompensationPayload,
    ContractItemPayload, ContractPayload, CustomTablePayload, DocumentPayload,
    EmployeeDocumentPayload, EmployeeLeavePayload, EmployeePayload, EmployeeTerminatePayload, ExpensePayload, GenerateContractInvoicePayload, LetterPayload,
    LoanPayload, LoanRepayPayload, MilestonePayload,
    OrganizationPayload, PaymentPayload, PayGroupPayload, PayRateRulePayload, PayrollPayPayload, PayrollRunCalculatePayload, PayrollRunPayload, PayslipUpdatePayload, ProjectPayload,
    PaymentApplicationLineItemPayload, PaymentApplicationPayload,
    ReimbursementPayPayload, ReimbursementPayload, TaxRatePayload, TimesheetPayload,
)
from .turso import TursoPipelineClient


READ_ROLES = {"owner", "admin", "member", "viewer"}
EDIT_ROLES = {"owner", "admin", "member"}
MANAGE_ROLES = {"owner", "admin"}

# The cashier is a counter person (ARCHITECTURE.md §10.1 rule 7): it is deliberately NOT in READ_ROLES / EDIT_ROLES, so every non-retail
# route stays closed to it; the retail routes opt in through the sets below.
CASHIER_ROLE = "cashier"
ORG_ROLES = READ_ROLES | {CASHIER_ROLE}               # every role an organization member can have
RETAIL_READ_ROLES = ORG_ROLES                         # retail reads: customers, accounts, items, price lists, stock levels, sales
COUNTER_ROLES = EDIT_ROLES | {CASHIER_ROLE}           # what a counter does: record sales, payments, returns by lines, goods in / out
COST_ROLES = EDIT_ROLES                               # who may see what an item costs, and so margin and stock value


def can_see_cost(role: str | None) -> bool:
    """Cost prices, margin and stock value are hidden from the cashier and the viewer. None = a trusted internal call."""
    return role is None or role in COST_ROLES

DEFAULT_PLAN_ID = "trial"
# Must stay <= 53: Flutter Web is compiled to JS, where integers above 2**53 lose precision.
ORG_ID_BITS = 52

# Every plan maps to every module today -- future paid tiers land here as a
# data change, not a rebuild of the enforcement path (ARCHITECTURE.md §6.3).
PLAN_MODULE_MAP: dict[str, list[str]] = {
    "trial": list(CURRENT_MODULE_IDS),
}


# Base modules are never hidden or toggled off, whatever a preset or client asks for
# (ARCHITECTURE.md §6.1): an owner must always be able to manage logins.
BASE_MODULE_IDS = frozenset({"team"})

# Boolean behaviours a preset switches on that are not modules (ARCHITECTURE.md §4.2).
# Stored under orgs.meta_json["features"]; a missing key means False.
KNOWN_FEATURE_FLAGS = ("milestone_billing", "seal_stamping")


@dataclass(frozen=True)
class BusinessTypePreset:
    modules: tuple[str, ...]
    default_due_days: int
    default_payment_terms: str
    retention_percent: float
    features: dict[str, bool] = field(default_factory=dict)


# Verbatim from ARCHITECTURE.md §4. Keep these two in lockstep -- this is the
# single source of truth the backend seeds from; the Flutter onboarding
# wizard's own copy of these presets is a UI convenience, not authoritative.
BUSINESS_TYPE_PRESETS: dict[str, BusinessTypePreset] = {
    "subcontractor": BusinessTypePreset(
        modules=("dashboard", "projects", "clients", "quotes", "invoices", "payments", "doc_stamper", "team"),
        default_due_days=30,
        default_payment_terms="Net 30 Days. 5% Retention withheld until practical completion.",
        retention_percent=5.0,
        features={"milestone_billing": True},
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
        features={"seal_stamping": True},
    ),
    "retail": BusinessTypePreset(
        modules=("dashboard", "clients", "invoices", "payments", "team", "price_book", "customer_accounts", "sales"),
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


# A module that cannot work without another one (retail modules). Checked wherever a module set is chosen:
# create-organization, update_org_modules and apply_preset all go through resolve_module_selection.
MODULE_REQUIRES: dict[str, frozenset[str]] = {
    "inventory": frozenset({"price_book"}),
    "customer_accounts": frozenset({"clients"}),
    "goods_ledger": frozenset({"clients"}),
    "sales": frozenset({"customer_accounts"}),
}


def resolve_module_selection(requested: list[str], plan_id: str) -> set[str]:
    unknown = set(requested) - set(CURRENT_MODULE_IDS)
    if unknown:
        raise HTTPException(status_code=422, detail=f"Unknown module id(s): {sorted(unknown)}")
    disallowed = set(requested) - BASE_MODULE_IDS - entitled_modules(plan_id)
    if disallowed:
        raise HTTPException(status_code=403, detail=f"Your plan does not include module(s): {sorted(disallowed)}")
    selected = set(requested) | BASE_MODULE_IDS
    for module_id, needs in MODULE_REQUIRES.items():
        missing = needs - selected
        if module_id in selected and missing:
            raise HTTPException(status_code=422, detail=f"Module '{module_id}' requires: {sorted(missing)}")
    return selected


def org_feature(org: dict[str, Any], name: str) -> bool:
    """Read one preset feature flag from an org row (or any dict with `meta_json`)."""
    raw = org.get("meta_json") or {}
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError:
            return False
    features = raw.get("features") if isinstance(raw, dict) else None
    return isinstance(features, dict) and features.get(name) is True


def _org_module_statements(org_id: int, modules: set[str]) -> list[tuple[str, list[Any]]]:
    return [
        (
            "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (?, ?, ?) "
            "ON CONFLICT(org_id, module_id) DO UPDATE SET enabled = excluded.enabled",
            [org_id, module_id, 1 if module_id in modules else 0],
        )
        for module_id in CURRENT_MODULE_IDS
    ]


async def seed_org_modules(db: TursoPipelineClient, org_id: int, modules: set[str]) -> None:
    """Upsert every registered module's visibility row for one org. Used both
    for brand-new orgs (every row is new) and for re-seeding an org that
    already has all 10 rows (ON CONFLICT DO UPDATE flips `enabled`), which is
    what makes this safely reusable by apply_preset."""
    await db.batch(_org_module_statements(org_id, modules))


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
    raw_features = meta.get("features")
    features = dict(raw_features) if isinstance(raw_features, dict) else {}
    for name in KNOWN_FEATURE_FLAGS:
        features.setdefault(name, bool(preset.features.get(name, False)))  # a caller-supplied value wins
    meta["features"] = features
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


ROLE_RANK = {"viewer": 1, "cashier": 2, "member": 3, "admin": 4, "owner": 5}


def check_role_grant(actor_role: str, new_role: str) -> None:
    """Only an owner may hand out a role at or above their own."""
    if actor_role != "owner" and ROLE_RANK[new_role] >= ROLE_RANK[actor_role]:
        raise HTTPException(status_code=403, detail="You cannot grant a role equal to or higher than your own")


async def check_member_change(
    db: TursoPipelineClient, org_id: int, actor_role: str, target_user_id: int,
    *, new_role: str | None = None, removing: bool = False,
) -> dict[str, Any] | None:
    """Authorize a change to someone else's membership. Returns the target's
    current membership row (None if they are not a member).

    * non-owners can only manage members ranked strictly below them;
    * non-owners can only grant roles ranked strictly below them;
    * an organization always keeps at least one owner."""
    target = await db.one("SELECT role FROM org_members WHERE org_id = ? AND user_id = ?", [org_id, target_user_id])
    if actor_role != "owner" and target and ROLE_RANK[str(target["role"])] >= ROLE_RANK[actor_role]:
        raise HTTPException(status_code=403, detail="You cannot manage a member whose role is equal to or higher than yours")
    if new_role is not None:
        check_role_grant(actor_role, new_role)
    if target and target["role"] == "owner" and (removing or (new_role is not None and new_role != "owner")):
        owners = await db.one("SELECT COUNT(*) AS n FROM org_members WHERE org_id = ? AND role = 'owner'", [org_id])
        if int((owners or {}).get("n") or 0) <= 1:
            raise HTTPException(status_code=409, detail="An organization must keep at least one owner")
    return target


async def check_password_reset(
    db: TursoPipelineClient, org_id: int, actor_role: str, target_user_id: int, *, is_super_admin: bool = False,
) -> None:
    """A user account is global, so an org admin may reset a password only for
    someone who belongs to this organization and to no other -- otherwise
    adding a victim's email as a member would hand over their account."""
    target = await check_member_change(db, org_id, actor_role, target_user_id)
    if not target:
        raise HTTPException(status_code=404, detail="User is not a member of this organization")
    if not is_super_admin:
        elsewhere = await db.one("SELECT COUNT(*) AS n FROM org_members WHERE user_id = ? AND org_id != ?", [target_user_id, org_id])
        if int((elsewhere or {}).get("n") or 0) > 0:
            raise HTTPException(
                status_code=403,
                detail="This account belongs to other organizations. Ask the user to reset their own password.")


async def add_member(db: TursoPipelineClient, org_id: int, actor_role: str, invited_by: int, payload: Any) -> dict[str, Any]:
    check_role_grant(actor_role, payload.role)
    clean_email = payload.email.strip().lower()
    clean_name = payload.display_name.strip() or clean_email.split("@")[0].capitalize()
    existing_user = await db.one("SELECT * FROM users WHERE email = ? COLLATE NOCASE LIMIT 1", [clean_email])
    uow = UnitOfWork(db, org_id)
    if existing_user:
        user_id: Any = int(existing_user["id"])
        target = await check_member_change(db, org_id, actor_role, user_id, new_role=payload.role)
        if target:
            uow.add("UPDATE org_members SET role = ? WHERE org_id = ? AND user_id = ?", [payload.role, org_id, user_id])
        else:
            uow.add("INSERT INTO org_members (org_id, user_id, role, invited_by) VALUES (?, ?, ?, ?)", [org_id, user_id, payload.role, invited_by])
        entity: Any = user_id
    else:
        base = "".join(c for c in clean_email.split("@")[0] if c.isalnum() or c in "_-") or "user"
        username, suffix = base, 1
        while await db.one("SELECT id FROM users WHERE username = ? COLLATE NOCASE LIMIT 1", [username]):
            suffix += 1
            username = f"{base}{suffix}"
        raw_password = payload.password if payload.password else secrets.token_urlsafe(16)
        password_hash = bcrypt.hashpw(raw_password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")
        uow.add("INSERT INTO users (username, email, display_name, password_hash, status) VALUES (?, ?, ?, ?, 'active')",
                [username, clean_email, clean_name, password_hash])
        uow.add("INSERT INTO org_members (org_id, user_id, role, invited_by) VALUES (?, ?, ?, ?)", [org_id, LAST_INSERT, payload.role, invited_by])
        entity = Latest("users")
    if payload.create_hr_employee:
        emp = await db.one("SELECT * FROM employees WHERE org_id = ? AND (email = ? COLLATE NOCASE OR name = ? COLLATE NOCASE) LIMIT 1", [org_id, clean_email, clean_name])
        if not emp:
            vault = pii.vault()
            uow.add("INSERT INTO employees (org_id, name, email, role, department, salary, status, pii_enc) VALUES (?, ?, ?, ?, ?, ?, 'Active', ?)",
                    [org_id, clean_name, clean_email, payload.employee_role or payload.role.capitalize(), payload.department,
                     pii.BLANK["salary"] if vault.enabled else payload.salary,
                     vault.seal({"salary": payload.salary}) if vault.enabled else None])
    uow.event("org.member_added", entity_type="users", entity_id=entity, payload={"role": payload.role})
    results = await uow.commit()
    if not existing_user:
        user_id = int(results[0].last_insert_id)
    return {"user_id": user_id, "email": clean_email, "display_name": clean_name, "role": payload.role}


async def set_member_role(db: TursoPipelineClient, org_id: int, actor_role: str, user_id: int, role: str) -> dict[str, Any]:
    await check_member_change(db, org_id, actor_role, user_id, new_role=role)
    uow = UnitOfWork(db, org_id)
    uow.add("UPDATE org_members SET role = ? WHERE org_id = ? AND user_id = ?", [role, org_id, user_id])
    uow.event("org.role_changed", entity_type="users", entity_id=user_id, payload={"role": role})
    await uow.commit()
    return {"status": "ok", "role": role}


async def reset_member_password(
    db: TursoPipelineClient, org_id: int, actor_role: str, user_id: int, password: str, *, is_super_admin: bool = False,
) -> dict[str, Any]:
    await check_password_reset(db, org_id, actor_role, user_id, is_super_admin=is_super_admin)
    new_password = password or secrets.token_urlsafe(16)
    password_hash = bcrypt.hashpw(new_password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")
    uow = UnitOfWork(db, org_id)
    uow.add("UPDATE users SET password_hash = ? WHERE id = ?", [password_hash, user_id])
    uow.event("org.password_reset", entity_type="users", entity_id=user_id)
    await uow.commit()
    return {"user_id": user_id, "new_password": new_password}


async def remove_member(db: TursoPipelineClient, org_id: int, actor_role: str, user_id: int) -> None:
    await check_member_change(db, org_id, actor_role, user_id, removing=True)
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM org_members WHERE org_id = ? AND user_id = ?", [org_id, user_id])
    # Keys a person created stop working when they leave the organization.
    uow.add("UPDATE api_keys SET revoked_at = datetime('now') WHERE org_id = ? AND created_by_user_id = ? AND revoked_at IS NULL", [org_id, user_id])
    uow.event("org.member_removed", entity_type="users", entity_id=user_id)
    await uow.commit()


async def require_org(db: TursoPipelineClient, user: dict[str, Any], org_id: int, roles: set[str] = READ_ROLES) -> str:
    role = await membership(db, user, org_id)
    if role not in roles:
        raise HTTPException(status_code=403, detail="Your organization role cannot perform this action")
    return role


async def require_module(db: TursoPipelineClient, org_id: int, module_id: str) -> None:
    row = await db.one("SELECT enabled FROM org_modules WHERE org_id = ? AND module_id = ?", [org_id, module_id])
    if not row or int(row.get("enabled") or 0) != 1:
        raise HTTPException(status_code=403, detail=f"Your organization is not subscribed to the '{module_id}' module")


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
    timezone = validate_timezone(payload.timezone) if payload.timezone is not None else DEFAULT_TIMEZONE
    resolved = resolve_preset(
        payload.business_type,
        plan_id=DEFAULT_PLAN_ID,
        requested_modules=payload.enabled_modules,
        due_days_override=payload.default_due_days if "default_due_days" in fields_set else None,
        payment_terms_override=payload.default_payment_terms if "default_payment_terms" in fields_set else None,
        base_meta_json=payload.meta_json,
    )
    # Random id instead of AUTOINCREMENT's sequential 1, 2, 3... --
    # a guessable org id turns any future authorization gap into something
    # trivially mass-enumerable, and leaks signup order/count as a side effect.
    # Only retry on an id collision; any other failure must surface immediately.
    for attempt in range(5):
        org_id = secrets.randbits(ORG_ID_BITS)
        try:
            await db.execute('''INSERT INTO orgs (id, slug, name, tagline, industry, address, phone, email, website,
                tax_id, registration_number, founded_year, company_size, logo_url, stamp_url, signature_url, bank_details, currency,
                letterhead_url, name_arabic, brand_color, default_pdf_template, quote_number_prefix, invoice_number_prefix,
                next_quote_number, next_invoice_number, default_payment_terms, default_due_days, fiscal_year_start_month, created_by_user_id,
                business_type, plan_id, meta_json, timezone)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                [org_id, slug, payload.name, payload.tagline, payload.industry, payload.address, payload.phone, payload.email,
                 payload.website, payload.tax_id, payload.registration_number, payload.founded_year, payload.company_size,
                 payload.logo_url, payload.stamp_url, payload.signature_url, payload.bank_details, payload.currency,
                 payload.letterhead_url, payload.name_arabic, payload.brand_color, payload.default_pdf_template,
                 payload.quote_number_prefix, payload.invoice_number_prefix, payload.next_quote_number, payload.next_invoice_number,
                 resolved.payment_terms, resolved.due_days, payload.fiscal_year_start_month, user["id"],
                 resolved.business_type, DEFAULT_PLAN_ID, json.dumps(resolved.meta_json), timezone])
            break
        except Exception as exc:
            if "UNIQUE constraint failed: orgs.id" not in str(exc) or attempt == 4:
                raise
    try:
        uow = UnitOfWork(db, org_id)
        uow.add("INSERT INTO org_members (org_id, user_id, role, invited_by) VALUES (?, ?, 'owner', ?)", [org_id, user["id"], user["id"]])
        uow.add("UPDATE users SET default_org_id = ? WHERE id = ? AND default_org_id IS NULL", [org_id, user["id"]])
        for sql, args in _org_module_statements(org_id, resolved.modules):
            uow.add(sql, args)
        uow.event("org.created", entity_type="orgs", entity_id=org_id, payload={"business_type": resolved.business_type})
        await uow.commit()
    except Exception:
        await db.execute("DELETE FROM orgs WHERE id = ?", [org_id])
        raise
    return await get_organization(db, user, org_id)


async def get_organization(db: TursoPipelineClient, user: dict[str, Any], org_id: int) -> dict[str, Any]:
    if user.get("principal") != "agent":   # an API key is already bound to its organization by the request context
        await require_org(db, user, org_id, ORG_ROLES)    # the cashier reads its organization too (currency, timezone, modules)
    org = await db.one("SELECT * FROM orgs WHERE id = ? AND status = 'active'", [org_id])
    if not org:
        raise HTTPException(status_code=404, detail="Organization not found")
    return await sale_tax.decorate_org(db, org)


CURRENCY_LOCKED = "The currency cannot be changed once the organization has customer account entries or price-book items"


async def _require_currency_unchanged_if_retail_data(db: TursoPipelineClient, org_id: int, new_currency: str) -> None:
    """Retail amounts (account entries, item prices) are plain numbers in the org's currency, so changing it would silently
    re-label them. Re-sending the same currency (or the same code written as a symbol) is fine."""
    current = await db.one("SELECT currency FROM orgs WHERE id = ?", [org_id])
    if not current:
        return
    old, new = current.get("currency"), new_currency
    if str(old or "") == str(new or "") or (normalize_currency(old) is not None and normalize_currency(old) == normalize_currency(new)):
        return
    if await db.one("SELECT 1 AS x FROM account_entries WHERE org_id = ? LIMIT 1", [org_id]) or await db.one(
            "SELECT 1 AS x FROM items WHERE org_id = ? LIMIT 1", [org_id]):
        raise HTTPException(status_code=409, detail=CURRENCY_LOCKED)


async def update_organization(db: TursoPipelineClient, user: dict[str, Any], org_id: int, payload: OrganizationPayload) -> dict[str, Any]:
    await require_org(db, user, org_id, MANAGE_ROLES)
    await _require_currency_unchanged_if_retail_data(db, org_id, payload.currency)
    timezone = validate_timezone(payload.timezone) if payload.timezone is not None else None     # omitted = keep the stored zone
    tax_changes = sale_tax.settings_changes(payload)       # optional sales tax settings; only the fields sent, validated (422)
    credit_changes = await credit_terms.settings_changes(db, org_id, payload)      # credit limit policy and bill number prefixes, same rules
    uow = UnitOfWork(db, org_id)
    uow.add('''UPDATE orgs SET name=?, tagline=?, industry=?, address=?, phone=?, email=?, website=?,
        tax_id=?, registration_number=?, founded_year=?, company_size=?, logo_url=?, stamp_url=?, signature_url=?, bank_details=?, currency=?,
        letterhead_url=?, name_arabic=?, brand_color=?, default_pdf_template=?, quote_number_prefix=?, invoice_number_prefix=?,
        next_quote_number=?, next_invoice_number=?, default_payment_terms=?, default_due_days=?, fiscal_year_start_month=?,
        meta_json=?, timezone=COALESCE(?, timezone), updated_at=datetime('now') WHERE id = ?''',
        [payload.name, payload.tagline, payload.industry, payload.address, payload.phone, payload.email, payload.website,
         payload.tax_id, payload.registration_number, payload.founded_year, payload.company_size, payload.logo_url,
         payload.stamp_url, payload.signature_url, payload.bank_details, payload.currency,
         payload.letterhead_url, payload.name_arabic, payload.brand_color, payload.default_pdf_template,
         payload.quote_number_prefix, payload.invoice_number_prefix, payload.next_quote_number, payload.next_invoice_number,
         payload.default_payment_terms, payload.default_due_days, payload.fiscal_year_start_month,
         json.dumps(payload.meta_json), timezone, org_id])
    if tax_changes:
        uow.add(*sale_tax.settings_update_sql(tax_changes, org_id))
    if credit_changes:
        uow.add(*sale_tax.settings_update_sql(credit_changes, org_id))
    event_payload = sale_tax.settings_event_payload(tax_changes)
    if credit_changes:
        event_payload = {**(event_payload or {}), "retail_settings": dict(credit_changes)}
    uow.event("org.settings_changed", entity_type="orgs", entity_id=org_id, payload=event_payload)
    await uow.commit()
    return await get_organization(db, user, org_id)


BRANDING_COLUMNS = {"logo": "logo_url", "stamp": "stamp_url", "signature": "signature_url", "letterhead": "letterhead_url"}


async def set_org_asset(db: TursoPipelineClient, org_id: int, asset_type: str, url: str) -> None:
    column = BRANDING_COLUMNS.get(asset_type)
    if column is None:
        raise HTTPException(status_code=422, detail=f"asset_type must be one of {sorted(BRANDING_COLUMNS)}")
    uow = UnitOfWork(db, org_id)
    uow.add(f"UPDATE orgs SET {column} = ?, updated_at = datetime('now') WHERE id = ?", [url, org_id])
    uow.event("org.settings_changed", entity_type="orgs", entity_id=org_id, payload={"asset_type": asset_type})
    await uow.commit()


async def verify_child(db: TursoPipelineClient, org_id: int, table: str, entity_id: int, *, project: bool = False) -> dict[str, Any]:
    if table not in {
        "employees", "clients", "projects", "documents", "letters", "attachments",
        "invoice_payments", "project_milestones", "project_expenses", "tax_rates",
        "employee_compensation", "compensation_components", "timesheets",
        "contracts", "contract_items", "contract_change_orders",
        "employee_advances", "employee_loans", "employee_reimbursements", "employee_ledger",
        "payroll_runs", "payslips",
        "employee_documents", "employee_assignments", "departments",
        "pay_groups", "pay_rate_rules", "employee_leaves",
        "price_lists", "price_list_items",
        "items", "stock_movements", "account_entries", "goods_ledger_entries",
        "payment_applications",
    }:
        raise RuntimeError("Invalid table")
    if table in {"project_milestones", "project_expenses"}:
        row = await db.one(f"SELECT t.* FROM {table} t JOIN projects p ON p.id = t.project_id WHERE t.id = ? AND p.org_id = ?", [entity_id, org_id])
    else:
        row = await db.one(f"SELECT * FROM {table} WHERE id = ? AND org_id = ?", [entity_id, org_id])
    if not row:
        raise HTTPException(status_code=404, detail="Resource not found")
    return row


async def list_employees(
    db: TursoPipelineClient, org_id: int, status: str | None = None, can_view_compensation: bool = True
) -> list[dict[str, Any]]:
    where_clause = "WHERE e.org_id = ?"
    params: list[Any] = [org_id]
    if status and status != "All":
        where_clause += " AND e.status = ?"
        params.append(status)

    rows = await db.query(
        f'''SELECT e.*,
                  mgr.name AS manager_name,
                  mgr.role AS manager_role,
                  (SELECT COUNT(*) FROM employee_documents ed WHERE ed.org_id = e.org_id AND ed.employee_id = e.id) AS documents_count,
                  (SELECT COUNT(*) FROM employee_documents ed WHERE ed.org_id = e.org_id AND ed.employee_id = e.id AND ed.expiry_date IS NOT NULL AND ed.expiry_date <= date('now', '+30 day')) AS expiring_docs_count,
                  (SELECT COUNT(*) FROM employees r WHERE r.org_id = e.org_id AND r.manager_id = e.id) AS direct_reports_count
        FROM employees e
        LEFT JOIN employees mgr ON mgr.id = e.manager_id AND mgr.org_id = e.org_id
        {where_clause}
        ORDER BY e.created_at DESC, e.id DESC''',
        params
    )
    shaped_rows = []
    vault = pii.vault()

    active_comp_by_emp_id: dict[int, dict[str, Any]] = {}
    if can_view_compensation and rows:
        today_str = datetime.now(UTC).strftime("%Y-%m-%d")
        comp_rows = await db.query(
            '''SELECT * FROM employee_compensation
            WHERE org_id = ? AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?)
            ORDER BY effective_from DESC, id DESC''',
            [org_id, today_str, today_str],
        )
        selected_comps = []
        for c in comp_rows:
            emp_id = c["employee_id"]
            if emp_id not in active_comp_by_emp_id:
                active_comp_by_emp_id[emp_id] = c
                selected_comps.append(c)

        if selected_comps:
            comp_ids = [c["id"] for c in selected_comps]
            placeholders = ",".join("?" for _ in comp_ids)
            all_components = await db.query(
                f"SELECT * FROM compensation_components WHERE org_id = ? AND compensation_id IN ({placeholders}) ORDER BY id ASC",
                [org_id] + comp_ids,
            )
            components_by_comp_id: dict[int, list[dict[str, Any]]] = {}
            for comp in all_components:
                components_by_comp_id.setdefault(comp["compensation_id"], []).append(comp)

            for emp_id, comp in list(active_comp_by_emp_id.items()):
                shaped_comp = await _shape_compensation(
                    db, org_id, comp, components_by_comp_id.get(comp["id"], [])
                )
                active_comp_by_emp_id[emp_id] = shaped_comp

    for row in rows:
        shaped = pii.shape_employee(row, vault)
        if can_view_compensation:
            active_comp = active_comp_by_emp_id.get(row["id"])
            if active_comp:
                shaped["active_compensation"] = active_comp
                if not shaped.get("pii_masked"):
                    shaped["salary"] = active_comp["rate"]
                if active_comp.get("pay_type") == "hourly" and shaped.get("employment_type") in ("FULL_TIME", "PART_TIME"):
                    shaped["employment_type"] = "HOURLY"
        else:
            shaped["salary"] = None
        shaped_rows.append(shaped)
    return shaped_rows


async def get_employee(
    db: TursoPipelineClient, org_id: int, employee_id: int, *, reveal: bool = False, can_view_compensation: bool = True
) -> dict[str, Any]:
    row = await db.one(
        '''SELECT e.*,
                  mgr.name AS manager_name,
                  mgr.role AS manager_role,
                  (SELECT COUNT(*) FROM employee_documents ed WHERE ed.org_id = e.org_id AND ed.employee_id = e.id) AS documents_count,
                  (SELECT COUNT(*) FROM employee_documents ed WHERE ed.org_id = e.org_id AND ed.employee_id = e.id AND ed.expiry_date IS NOT NULL AND ed.expiry_date <= date('now', '+30 day')) AS expiring_docs_count,
                  (SELECT COUNT(*) FROM employees r WHERE r.org_id = e.org_id AND r.manager_id = e.id) AS direct_reports_count
        FROM employees e
        LEFT JOIN employees mgr ON mgr.id = e.manager_id AND mgr.org_id = e.org_id
        WHERE e.id = ? AND e.org_id = ?''',
        [employee_id, org_id]
    )
    if not row:
        raise HTTPException(status_code=404, detail="Employee not found")
    shaped = pii.shape_employee(row, pii.vault(), reveal=reveal)
    if can_view_compensation:
        comp = await get_active_compensation(db, org_id, employee_id)
        if comp:
            shaped["active_compensation"] = comp
            if not shaped.get("pii_masked"):
                shaped["salary"] = comp["rate"]
            if comp.get("pay_type") == "hourly" and shaped.get("employment_type") in ("FULL_TIME", "PART_TIME"):
                shaped["employment_type"] = "HOURLY"
    else:
        shaped["salary"] = None
    return shaped


async def _generate_employee_code(db: TursoPipelineClient, org_id: int) -> str:
    row = await db.one("SELECT COUNT(*) AS cnt FROM employees WHERE org_id = ?", [org_id])
    cnt = int(row.get("cnt") or 0) + 1
    for i in range(100):
        candidate = f"EMP-{cnt + i:04d}"
        exists = await db.one("SELECT id FROM employees WHERE org_id = ? AND employee_code = ?", [org_id, candidate])
        if not exists:
            return candidate
    return f"EMP-{secrets.token_hex(3).upper()}"


async def _validate_manager_hierarchy(
    db: TursoPipelineClient, org_id: int, employee_id: int | None, manager_id: int | None
) -> None:
    """Validates organization boundary, self-reference, and circular reporting chains."""
    if manager_id is None:
        return
    if employee_id is not None and manager_id == employee_id:
        raise HTTPException(status_code=400, detail="An employee cannot report to themselves.")

    # 1. Organization boundary & status check
    mgr = await db.one(
        "SELECT id, name, status, manager_id FROM employees WHERE id = ? AND org_id = ?",
        [manager_id, org_id],
    )
    if not mgr:
        raise HTTPException(status_code=400, detail="Reporting manager does not exist in this organization.")
    if mgr.get("status") in ("Terminated", "Archived"):
        raise HTTPException(status_code=400, detail="Cannot assign a terminated or archived employee as manager.")

    # 2. Cycle prevention with traversal guard
    if employee_id is not None:
        visited = {employee_id}
        curr_id = manager_id
        depth = 0
        while curr_id is not None:
            depth += 1
            if depth > 50:
                raise HTTPException(
                    status_code=400,
                    detail="Reporting chain exceeds maximum allowed depth (50 levels) or contains an invalid loop.",
                )
            if curr_id in visited:
                raise HTTPException(
                    status_code=400,
                    detail="Circular reporting hierarchy detected. An employee cannot report to someone in their own direct reporting chain.",
                )
            visited.add(curr_id)
            parent = await db.one(
                "SELECT manager_id FROM employees WHERE id = ? AND org_id = ?",
                [curr_id, org_id],
            )
            curr_id = parent.get("manager_id") if parent else None


async def can_hard_delete_employee(
    db: TursoPipelineClient, org_id: int, employee_id: int
) -> tuple[bool, list[str]]:
    """Evaluates whether an employee has operational or financial history across dependent modules."""
    reasons: list[str] = []
    checks = [
        ("timesheets", "SELECT COUNT(*) as c FROM timesheets WHERE org_id = ? AND employee_id = ?", "timesheet entry"),
        ("employee_advances", "SELECT COUNT(*) as c FROM employee_advances WHERE org_id = ? AND employee_id = ?", "advance record"),
        ("employee_loans", "SELECT COUNT(*) as c FROM employee_loans WHERE org_id = ? AND employee_id = ?", "loan record"),
        ("employee_reimbursements", "SELECT COUNT(*) as c FROM employee_reimbursements WHERE org_id = ? AND employee_id = ?", "reimbursement claim"),
        ("employee_ledger", "SELECT COUNT(*) as c FROM employee_ledger WHERE org_id = ? AND employee_id = ?", "financial ledger entry"),
        ("payslips", "SELECT COUNT(*) as c FROM payslips WHERE org_id = ? AND employee_id = ?", "payslip"),
        ("letters", "SELECT COUNT(*) as c FROM letters WHERE org_id = ? AND employee_id = ?", "formal letter"),
        ("direct_reports", "SELECT COUNT(*) as c FROM employees WHERE org_id = ? AND manager_id = ?", "direct report"),
    ]
    for _, sql, label in checks:
        row = await db.one(sql, [org_id, employee_id])
        cnt = int(row.get("c") or 0) if row else 0
        if cnt > 0:
            reasons.append(f"{cnt} {label}{'s' if cnt > 1 else ''}")

    return (len(reasons) == 0, reasons)


def _employee_pii_columns(payload: EmployeePayload, existing: dict[str, Any] | None) -> tuple[Any, Any, Any, Any, str | None]:
    """(salary, national_id, passport_number, date_of_birth, pii_enc) to store. Sealed when a key is configured."""
    vault = pii.vault()
    current: dict[str, Any] = {}
    if existing is not None:
        token = existing.get("pii_enc")
        current = vault.open(token) if token else {f: existing.get(f) for f in pii.PII_FIELDS}
    values = {"salary": payload.salary, "national_id": payload.national_id, "passport_number": payload.passport_number,
              "date_of_birth": payload.date_of_birth}
    if vault.enabled and existing is not None:
        for field in pii.PII_FIELDS:
            sent = values[field]
            if field not in payload.model_fields_set or (isinstance(sent, str) and "•" in sent):
                values[field] = current.get(field)
    if not vault.enabled:
        return values["salary"], values["national_id"], values["passport_number"], values["date_of_birth"], None
    return (pii.BLANK["salary"], pii.BLANK["national_id"], pii.BLANK["passport_number"], pii.BLANK["date_of_birth"], vault.seal(values))


async def get_employee_pii(db: TursoPipelineClient, org_id: int, employee_id: int) -> dict[str, Any]:
    """The unmasked employee record. Every call is audited."""
    row = await verify_child(db, org_id, "employees", employee_id)
    uow = UnitOfWork(db, org_id)
    uow.event("employee.pii_viewed", entity_type="employees", entity_id=employee_id, payload={"fields": list(pii.PII_FIELDS)})
    await uow.commit()
    return pii.shape_employee(row, pii.vault(), reveal=True)


async def save_employee(
    db: TursoPipelineClient, org_id: int, payload: EmployeePayload, employee_id: int | None = None, user_id: int | None = None
) -> dict[str, Any]:
    existing = await verify_child(db, org_id, "employees", employee_id) if employee_id is not None else None

    # 1. Manager hierarchy validation
    await _validate_manager_hierarchy(db, org_id, employee_id, payload.manager_id)

    # 2. Auto-generate employee_code if blank
    emp_code = payload.employee_code.strip()
    if not emp_code:
        emp_code = await _generate_employee_code(db, org_id)

    # 3. Synchronize first_name, last_name, name
    first_name = payload.first_name.strip()
    last_name = payload.last_name.strip()
    name = payload.name.strip()
    if not name:
        name = f"{first_name} {last_name}".strip() or "Employee"
    if not first_name:
        parts = name.split()
        first_name = parts[0] if parts else "Employee"
        last_name = " ".join(parts[1:]) if len(parts) > 1 else ""

    try:
        salary, national_id, passport_number, date_of_birth, pii_enc = _employee_pii_columns(payload, existing)
    except pii.PiiUnavailable:
        raise HTTPException(status_code=503, detail="Stored personal data cannot be decrypted; check PII_ENCRYPTION_KEY")

    joining_date = payload.joining_date.strip() or ((existing or {}).get("joining_date") or datetime.now(UTC).strftime("%Y-%m-%d"))

    values = [
        name, first_name, last_name, payload.middle_name.strip(), payload.preferred_name.strip(),
        payload.email.strip(), payload.personal_email.strip(), payload.phone.strip(), payload.alternate_phone.strip(),
        payload.role.strip(), payload.department.strip(), salary, joining_date,
        payload.probation_end_date, payload.notice_start_date, payload.leaving_date, payload.status,
        date_of_birth, payload.nationality.strip(), national_id, passport_number, payload.passport_expiry,
        json.dumps(payload.meta_json), pii_enc,
        payload.worker_type, emp_code, payload.employment_type, payload.manager_id,
        payload.work_location.strip(), payload.address.strip(),
        payload.contractor_type.strip(), payload.termination_reason.strip()
    ]

    uow = UnitOfWork(db, org_id)
    if employee_id is None:
        uow.add('''INSERT INTO employees (
            org_id, name, first_name, last_name, middle_name, preferred_name,
            email, personal_email, phone, alternate_phone,
            role, department, salary, joining_date,
            probation_end_date, notice_start_date, leaving_date, status,
            date_of_birth, nationality, national_id, passport_number, passport_expiry,
            meta_json, pii_enc,
            worker_type, employee_code, employment_type, manager_id,
            work_location, address, contractor_type, termination_reason, created_by_user_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
        [org_id, *values, user_id])
        uow.event("employee.created", entity_type="employees", entity_id=Latest("employees"))

        eff_from = payload.joining_date or datetime.now(UTC).strftime("%Y-%m-%d")
        uow.add(
            '''INSERT INTO employee_assignments (
                org_id, employee_id, job_title, department, manager_id, location, employment_type, effective_from, created_by_user_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)''',
            [org_id, LAST_INSERT, payload.role.strip(), payload.department.strip(), payload.manager_id,
             payload.work_location.strip(), payload.employment_type, eff_from, user_id]
        )
    else:
        uow.add('''UPDATE employees SET
            name=?, first_name=?, last_name=?, middle_name=?, preferred_name=?,
            email=?, personal_email=?, phone=?, alternate_phone=?,
            role=?, department=?, salary=?, joining_date=?,
            probation_end_date=?, notice_start_date=?, leaving_date=?, status=?,
            date_of_birth=?, nationality=?, national_id=?, passport_number=?, passport_expiry=?,
            meta_json=?, pii_enc=?,
            worker_type=?, employee_code=?, employment_type=?, manager_id=?,
            work_location=?, address=?, contractor_type=?, termination_reason=?, updated_by_user_id=?,
            updated_at=datetime('now')
            WHERE org_id = ? AND id = ?''', [*values, user_id, org_id, employee_id])
        uow.event("employee.updated", entity_type="employees", entity_id=employee_id)

        # Track employment / manager assignment changes
        mgr_changed = payload.manager_id != existing.get("manager_id")
        role_changed = payload.role.strip() != (existing.get("role") or "").strip()
        dept_changed = payload.department.strip() != (existing.get("department") or "").strip()
        loc_changed = payload.work_location.strip() != (existing.get("work_location") or "").strip()
        type_changed = payload.employment_type != existing.get("employment_type")

        if mgr_changed:
            old_mgr_id = existing.get("manager_id")
            old_mgr = await db.one("SELECT name FROM employees WHERE id = ? AND org_id = ?", [old_mgr_id, org_id]) if old_mgr_id else None
            new_mgr = await db.one("SELECT name FROM employees WHERE id = ? AND org_id = ?", [payload.manager_id, org_id]) if payload.manager_id else None
            uow.event("employee.manager_changed", entity_type="employees", entity_id=employee_id, payload={
                "old_manager_id": old_mgr_id,
                "old_manager_name": old_mgr.get("name") if old_mgr else "None",
                "new_manager_id": payload.manager_id,
                "new_manager_name": new_mgr.get("name") if new_mgr else "None",
                "effective_date": datetime.now(UTC).strftime("%Y-%m-%d"),
            })

        if mgr_changed or role_changed or dept_changed or loc_changed or type_changed:
            today_str = datetime.now(UTC).strftime("%Y-%m-%d")
            uow.add(
                "UPDATE employee_assignments SET effective_to = ? WHERE org_id = ? AND employee_id = ? AND (effective_to IS NULL OR effective_to > ?)",
                [today_str, org_id, employee_id, today_str]
            )
            uow.add(
                '''INSERT INTO employee_assignments (
                    org_id, employee_id, job_title, department, manager_id, location, employment_type, effective_from, created_by_user_id
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                [org_id, employee_id, payload.role.strip(), payload.department.strip(), payload.manager_id,
                 payload.work_location.strip(), payload.employment_type, today_str, user_id]
            )

    if payload.department.strip():
        uow.add("INSERT OR IGNORE INTO departments (org_id, name) VALUES (?, ?)", [org_id, payload.department.strip()])

    results = await uow.commit()
    new_id = employee_id if employee_id is not None else results[0].last_insert_id

    # Nested compensation or initial salary sync
    if payload.compensation is not None:
        await save_compensation(db, org_id, int(new_id), payload.compensation)
    elif employee_id is None and salary and float(salary) > 0:
        eff_from = payload.joining_date or datetime.now(UTC).strftime("%Y-%m-%d")
        pay_type = "hourly" if payload.employment_type == "HOURLY" else "monthly_salary"
        comp_name = "Hourly Rate" if pay_type == "hourly" else "Basic Salary"
        initial_comp = CompensationPayload(
            pay_type=pay_type,
            rate=float(salary),
            effective_from=eff_from,
            overtime_multiplier=1.5,
            components=[CompensationComponentPayload(
                component_type="EARNING",
                name=comp_name,
                amount=float(salary),
                frequency="RECURRING",
                meta_json={"base_pay": True},
            )],
        )
        await save_compensation(db, org_id, int(new_id), initial_comp)
    elif employee_id is not None and payload.compensation is None:
        if type_changed or (salary is not None and existing.get("salary") != float(salary)):
            active_comp = await get_active_compensation(db, org_id, employee_id)
            if active_comp:
                target_pay_type = active_comp.get("pay_type")
                if type_changed:
                    if payload.employment_type == "HOURLY" and target_pay_type in ("monthly_salary", "monthly_with_lop"):
                        target_pay_type = "hourly"
                    elif payload.employment_type in ("FULL_TIME", "PART_TIME") and target_pay_type == "hourly":
                        target_pay_type = "monthly_salary"

                target_rate = float(salary) if salary is not None else (active_comp.get("rate_minor", 0) / 100.0)
                target_rate_minor = int(round(target_rate * 100))

                if target_pay_type != active_comp.get("pay_type") or target_rate_minor != active_comp.get("rate_minor"):
                    await db.execute(
                        "UPDATE employee_compensation SET pay_type = ?, rate_minor = ? WHERE org_id = ? AND id = ?",
                        [target_pay_type, target_rate_minor, org_id, active_comp["id"]],
                    )
                    comps = active_comp.get("components") or []
                    if len(comps) == 1:
                        await db.execute(
                            "UPDATE compensation_components SET amount_minor = ? WHERE org_id = ? AND id = ?",
                            [target_rate_minor, org_id, comps[0]["id"]],
                        )
            elif salary and float(salary) > 0:
                eff_from = payload.joining_date or datetime.now(UTC).strftime("%Y-%m-%d")
                pay_type = "hourly" if payload.employment_type == "HOURLY" else "monthly_salary"
                comp_name = "Hourly Rate" if pay_type == "hourly" else "Basic Salary"
                initial_comp = CompensationPayload(
                    pay_type=pay_type,
                    rate=float(salary),
                    effective_from=eff_from,
                    overtime_multiplier=1.5,
                    components=[CompensationComponentPayload(
                        component_type="EARNING",
                        name=comp_name,
                        amount=float(salary),
                        frequency="RECURRING",
                        meta_json={"base_pay": True},
                    )],
                )
                await save_compensation(db, org_id, employee_id, initial_comp)

    return await get_employee(db, org_id, int(new_id))


async def delete_employee(db: TursoPipelineClient, org_id: int, employee_id: int) -> None:
    await verify_child(db, org_id, "employees", employee_id)
    can_delete, reasons = await can_hard_delete_employee(db, org_id, employee_id)
    if not can_delete:
        detail_msg = f"Cannot delete employee with operational or financial history ({', '.join(reasons)}). Use Terminate or Archive instead."
        raise HTTPException(status_code=400, detail=detail_msg)

    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM attachments WHERE org_id = ? AND owner_type = 'employee' AND owner_id = ?", [org_id, employee_id])
    uow.add("DELETE FROM employee_documents WHERE org_id = ? AND employee_id = ?", [org_id, employee_id])
    uow.add("DELETE FROM employee_assignments WHERE org_id = ? AND employee_id = ?", [org_id, employee_id])
    uow.add("DELETE FROM compensation_components WHERE org_id = ? AND compensation_id IN (SELECT id FROM employee_compensation WHERE employee_id = ?)", [org_id, employee_id])
    uow.add("DELETE FROM employee_compensation WHERE org_id = ? AND employee_id = ?", [org_id, employee_id])
    uow.add("DELETE FROM employees WHERE org_id = ? AND id = ?", [org_id, employee_id])
    uow.event("employee.deleted", entity_type="employees", entity_id=employee_id)
    await uow.commit()


async def terminate_employee(
    db: TursoPipelineClient, org_id: int, employee_id: int, payload: EmployeeTerminatePayload, user_id: int
) -> dict[str, Any]:
    await verify_child(db, org_id, "employees", employee_id)
    uow = UnitOfWork(db, org_id)

    reassigned_count = 0
    direct_reports = await db.query("SELECT id FROM employees WHERE org_id = ? AND manager_id = ?", [org_id, employee_id])
    if direct_reports:
        reassign_id = payload.reassign_reports_to_manager_id
        if reassign_id is not None:
            await _validate_manager_hierarchy(db, org_id, None, reassign_id)
            uow.add("UPDATE employees SET manager_id = ?, updated_at = datetime('now') WHERE org_id = ? AND manager_id = ?", [reassign_id, org_id, employee_id])
            reassigned_count = len(direct_reports)
        else:
            uow.add("UPDATE employees SET manager_id = NULL, updated_at = datetime('now') WHERE org_id = ? AND manager_id = ?", [org_id, employee_id])
            reassigned_count = len(direct_reports)

    uow.add(
        '''UPDATE employees SET status = 'Terminated', leaving_date = ?, termination_date = ?,
        termination_reason = ?, updated_by_user_id = ?, updated_at = datetime('now')
        WHERE org_id = ? AND id = ?''',
        [payload.leaving_date, payload.leaving_date, payload.termination_reason, user_id, org_id, employee_id]
    )

    uow.add(
        "UPDATE employee_assignments SET effective_to = ? WHERE org_id = ? AND employee_id = ? AND (effective_to IS NULL OR effective_to > ?)",
        [payload.leaving_date, org_id, employee_id, payload.leaving_date]
    )

    uow.event("employee.terminated", entity_type="employees", entity_id=employee_id, payload={
        "leaving_date": payload.leaving_date,
        "termination_reason": payload.termination_reason,
        "reassigned_direct_reports_count": reassigned_count,
        "notes": payload.notes,
    })

    await uow.commit()
    return await get_employee(db, org_id, employee_id)


async def archive_employee(db: TursoPipelineClient, org_id: int, employee_id: int, user_id: int) -> dict[str, Any]:
    await verify_child(db, org_id, "employees", employee_id)
    uow = UnitOfWork(db, org_id)
    uow.add("UPDATE employees SET status = 'Archived', updated_by_user_id = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?", [user_id, org_id, employee_id])
    uow.event("employee.archived", entity_type="employees", entity_id=employee_id)
    await uow.commit()
    return await get_employee(db, org_id, employee_id)


async def restore_employee(db: TursoPipelineClient, org_id: int, employee_id: int, user_id: int) -> dict[str, Any]:
    await verify_child(db, org_id, "employees", employee_id)
    uow = UnitOfWork(db, org_id)
    uow.add("UPDATE employees SET status = 'Active', updated_by_user_id = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?", [user_id, org_id, employee_id])
    uow.event("employee.restored", entity_type="employees", entity_id=employee_id)
    await uow.commit()
    return await get_employee(db, org_id, employee_id)


async def list_employee_assignments(
    db: TursoPipelineClient, org_id: int, employee_id: int
) -> list[dict[str, Any]]:
    await verify_child(db, org_id, "employees", employee_id)
    rows = await db.query(
        '''SELECT a.*, mgr.name as manager_name
        FROM employee_assignments a
        LEFT JOIN employees mgr ON mgr.id = a.manager_id AND mgr.org_id = a.org_id
        WHERE a.org_id = ? AND a.employee_id = ?
        ORDER BY a.effective_from DESC, a.id DESC''',
        [org_id, employee_id]
    )
    return [dict(r) for r in rows]


def _derive_document_expiry_status(expiry_date_str: str | None, warning_days: int = 30) -> tuple[str, bool, bool, int | None]:
    if not expiry_date_str:
        return ("VALID", False, False, None)
    try:
        exp = datetime.strptime(expiry_date_str[:10], "%Y-%m-%d").date()
        today = datetime.now(UTC).date()
        diff = (exp - today).days
        if diff < 0:
            return ("EXPIRED", False, True, diff)
        elif diff <= warning_days:
            return ("EXPIRING_SOON", True, False, diff)
        else:
            return ("VALID", False, False, diff)
    except Exception:
        return ("VALID", False, False, None)


async def list_employee_documents(
    db: TursoPipelineClient, org_id: int, employee_id: int, warning_days: int = 30
) -> list[dict[str, Any]]:
    await verify_child(db, org_id, "employees", employee_id)

    # Automatically discover any unlinked attachments uploaded for this employee
    # and synchronize them into employee_documents so all documents are unified
    unlinked_attachments = await db.query(
        "SELECT a.* FROM attachments a "
        "LEFT JOIN employee_documents ed ON ed.org_id = a.org_id AND ed.attachment_id = a.id "
        "WHERE a.org_id = ? AND a.owner_type = 'employee' AND a.owner_id = ? AND ed.id IS NULL",
        [org_id, employee_id],
    )
    for att in unlinked_attachments:
        await db.execute(
            '''INSERT INTO employee_documents (org_id, employee_id, document_type, title, document_number_masked,
               status, file_url, attachment_id, notes, meta_json, created_at, updated_at)
               VALUES (?, ?, 'ATTACHMENT', ?, '', 'VERIFIED', ?, ?, ?, ?, COALESCE(?, datetime('now')), datetime('now'))''',
            [
                org_id,
                employee_id,
                att.get("filename") or "Attachment",
                f"/api/v1/organizations/{org_id}/attachments/{att['id']}/content",
                att["id"],
                f"Attachment ({att.get('size_bytes', 0)} bytes)",
                json.dumps({
                    "source": "attachment",
                    "filename": att.get("filename"),
                    "mime_type": att.get("mime_type"),
                    "size_bytes": att.get("size_bytes"),
                }),
                att.get("created_at"),
            ],
        )

    rows = await db.query(
        "SELECT * FROM employee_documents WHERE org_id = ? AND employee_id = ? ORDER BY id DESC",
        [org_id, employee_id]
    )
    results = []
    for r in rows:
        d = dict(r)
        temp_status, is_soon, is_exp, days = _derive_document_expiry_status(d.get("expiry_date"), warning_days)
        d["temporal_status"] = temp_status
        d["is_expiring_soon"] = is_soon
        d["is_expired"] = is_exp
        d["days_remaining"] = days
        try:
            d["meta_json"] = json.loads(d.get("meta_json") or "{}")
        except Exception:
            d["meta_json"] = {}
        results.append(d)
    return results


async def save_employee_document(
    db: TursoPipelineClient, org_id: int, employee_id: int, payload: EmployeeDocumentPayload, user_id: int
) -> dict[str, Any]:
    await verify_child(db, org_id, "employees", employee_id)

    doc_num = payload.document_number.strip()
    if doc_num and "•" not in doc_num:
        masked = f"•••• {doc_num[-4:]}" if len(doc_num) >= 4 else "••••"
    else:
        masked = doc_num

    uow = UnitOfWork(db, org_id)
    uow.add(
        '''INSERT INTO employee_documents (org_id, employee_id, document_type, title, document_number_masked,
        issue_date, expiry_date, status, file_url, attachment_id, notes, meta_json, created_by_user_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
        [org_id, employee_id, payload.document_type.upper().strip(), payload.title.strip(), masked,
         payload.issue_date, payload.expiry_date, payload.status, payload.file_url.strip(),
         payload.attachment_id, payload.notes.strip(), json.dumps(payload.meta_json), user_id]
    )
    uow.event("employee.document_added", entity_type="employees", entity_id=employee_id, payload={
        "document_type": payload.document_type,
        "title": payload.title,
        "expiry_date": payload.expiry_date,
    })
    res = await uow.commit()
    new_doc_id = res[0].last_insert_id
    doc_row = await db.one("SELECT * FROM employee_documents WHERE org_id = ? AND id = ?", [org_id, new_doc_id])
    d = dict(doc_row or {})
    temp_status, is_soon, is_exp, days = _derive_document_expiry_status(d.get("expiry_date"))
    d["temporal_status"] = temp_status
    d["is_expiring_soon"] = is_soon
    d["is_expired"] = is_exp
    d["days_remaining"] = days
    try:
        d["meta_json"] = json.loads(d.get("meta_json") or "{}")
    except Exception:
        d["meta_json"] = {}
    return d


async def delete_employee_document(
    db: TursoPipelineClient, org_id: int, employee_id: int, doc_id: int, user_id: int | None = None
) -> None:
    await verify_child(db, org_id, "employees", employee_id)
    doc = await verify_child(db, org_id, "employee_documents", doc_id)
    att_id = doc.get("attachment_id")
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM employee_documents WHERE org_id = ? AND employee_id = ? AND id = ?", [org_id, employee_id, doc_id])
    if att_id:
        uow.add("DELETE FROM attachments WHERE org_id = ? AND id = ?", [org_id, att_id])
    uow.event("employee.document_deleted", entity_type="employees", entity_id=employee_id, payload={"document_id": doc_id, "attachment_id": att_id})
    await uow.commit()


async def list_departments(db: TursoPipelineClient, org_id: int) -> list[dict[str, Any]]:
    rows = await db.query(
        "SELECT * FROM departments WHERE org_id = ? ORDER BY is_active DESC, name ASC",
        [org_id]
    )
    return [dict(r) for r in rows]



async def _shape_compensation(
    db: TursoPipelineClient, org_id: int, row: dict[str, Any], components: list[dict[str, Any]] | None = None
) -> dict[str, Any]:
    comp_id = int(row["id"])
    currency = normalize_currency(row.get("currency")) or await _org_currency(db, org_id)
    exponent = currency_exponent(currency)
    out = dict(row)
    out["rate"] = from_minor(int(row.get("rate_minor") or 0), exponent)
    out["overtime_rate"] = from_minor(int(row.get("overtime_rate_minor") or 0), exponent)
    out["standard_hours_per_day"] = float(row.get("standard_hours_per_day") or 8.0)
    out["standard_hours_per_week"] = float(row.get("standard_hours_per_week") or 40.0)
    out["pay_group_id"] = row.get("pay_group_id")
    out["status"] = str(row.get("status") or "ACTIVE")
    try:
        out["meta_json"] = json.loads(row.get("meta_json") or "{}")
    except Exception:
        out["meta_json"] = {}

    if components is None:
        components = await db.query(
            "SELECT * FROM compensation_components WHERE org_id = ? AND compensation_id = ? ORDER BY id ASC",
            [org_id, comp_id],
        )

    shaped_components = []
    for c in components:
        c_dict = dict(c)
        c_dict["amount"] = from_minor(int(c.get("amount_minor") or 0), exponent)
        c_dict["is_taxable"] = bool(c.get("is_taxable", 1))
        try:
            c_dict["meta_json"] = json.loads(c.get("meta_json") or "{}")
        except Exception:
            c_dict["meta_json"] = {}
        shaped_components.append(c_dict)
    out["components"] = shaped_components
    return out


async def list_compensations(db: TursoPipelineClient, org_id: int, employee_id: int) -> list[dict[str, Any]]:
    await verify_child(db, org_id, "employees", employee_id)
    rows = await db.query(
        "SELECT * FROM employee_compensation WHERE org_id = ? AND employee_id = ? ORDER BY effective_from DESC, id DESC",
        [org_id, employee_id],
    )
    if not rows:
        return []

    # ⚡ Bolt optimization: Bulk fetch all components in a single query to eliminate N+1 database roundtrips
    comp_ids = [r["id"] for r in rows]
    placeholders = ",".join("?" for _ in comp_ids)
    all_components = await db.query(
        f"SELECT * FROM compensation_components WHERE org_id = ? AND compensation_id IN ({placeholders}) ORDER BY id ASC",
        [org_id] + comp_ids,
    )

    components_by_comp_id: dict[int, list[dict[str, Any]]] = {}
    for c in all_components:
        components_by_comp_id.setdefault(c["compensation_id"], []).append(c)

    return [await _shape_compensation(db, org_id, row, components_by_comp_id.get(row["id"], [])) for row in rows]


async def get_active_compensation(
    db: TursoPipelineClient, org_id: int, employee_id: int, target_date: str | None = None
) -> dict[str, Any] | None:
    await verify_child(db, org_id, "employees", employee_id)
    ref_date = target_date or datetime.now(UTC).strftime("%Y-%m-%d")
    row = await db.one(
        '''SELECT * FROM employee_compensation
        WHERE org_id = ? AND employee_id = ? AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?)
        ORDER BY effective_from DESC, id DESC LIMIT 1''',
        [org_id, employee_id, ref_date, ref_date],
    )
    if not row:
        return None
    return await _shape_compensation(db, org_id, row)


async def _sync_employee_active_compensation(
    db: TursoPipelineClient, org_id: int, employee_id: int
) -> None:
    active_comp = await get_active_compensation(db, org_id, employee_id)
    emp_row = await db.one(
        "SELECT id, employment_type, pii_enc FROM employees WHERE org_id = ? AND id = ?",
        [org_id, employee_id],
    )
    if not emp_row:
        return

    vault = pii.vault()
    if active_comp:
        rate = active_comp["rate"]
        pay_type = (active_comp.get("pay_type") or "").lower()
        curr_emp_type = emp_row.get("employment_type")
        new_emp_type = curr_emp_type
        if pay_type == "hourly":
            if curr_emp_type in ("FULL_TIME", "PART_TIME"):
                new_emp_type = "HOURLY"
        elif pay_type in ("monthly_salary", "monthly_with_lop", "annual_salary"):
            if curr_emp_type == "HOURLY":
                new_emp_type = "FULL_TIME"

        if not vault.enabled:
            await db.execute(
                "UPDATE employees SET salary = ?, employment_type = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
                [rate, new_emp_type, org_id, employee_id],
            )
        else:
            token = emp_row.get("pii_enc")
            current = vault.open(token) if token else {}
            current["salary"] = rate
            new_token = vault.seal(current)
            await db.execute(
                "UPDATE employees SET pii_enc = ?, employment_type = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
                [new_token, new_emp_type, org_id, employee_id],
            )
    else:
        if not vault.enabled:
            await db.execute(
                "UPDATE employees SET salary = 0, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
                [org_id, employee_id],
            )
        else:
            token = emp_row.get("pii_enc")
            current = vault.open(token) if token else {}
            current["salary"] = 0
            new_token = vault.seal(current)
            await db.execute(
                "UPDATE employees SET pii_enc = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
                [new_token, org_id, employee_id],
            )


async def save_compensation(
    db: TursoPipelineClient,
    org_id: int,
    employee_id: int,
    payload: CompensationPayload,
    comp_id: int | None = None,
) -> dict[str, Any]:
    await verify_child(db, org_id, "employees", employee_id)
    if comp_id is not None:
        existing = await verify_child(db, org_id, "employee_compensation", comp_id)
        if existing.get("employee_id") != employee_id:
            raise HTTPException(status_code=404, detail="Resource not found")

    # Prevent invalid overlapping active agreements; auto-close previous open-ended agreement
    existing_comps = await db.query(
        "SELECT * FROM employee_compensation WHERE org_id = ? AND employee_id = ? AND id != ?",
        [org_id, employee_id, comp_id or 0],
    )
    new_from = payload.effective_from
    new_to = payload.effective_to
    for other in existing_comps:
        other_from = str(other["effective_from"])
        other_to = str(other["effective_to"]) if other.get("effective_to") else None

        if other_from == new_from:
            await db.execute("DELETE FROM compensation_components WHERE org_id = ? AND compensation_id = ?", [org_id, other["id"]])
            await db.execute("DELETE FROM employee_compensation WHERE org_id = ? AND id = ?", [org_id, other["id"]])
            continue

        if other_to is None and other_from < new_from and (new_to is None or new_to > other_from):
            prev_day = (datetime.strptime(new_from, "%Y-%m-%d") - timedelta(days=1)).strftime("%Y-%m-%d")
            await db.execute(
                "UPDATE employee_compensation SET effective_to = ? WHERE id = ? AND org_id = ?",
                [prev_day, other["id"], org_id],
            )
        else:
            overlaps = False
            if other_to is None:
                if new_to is None or new_to >= other_from:
                    overlaps = True
            else:
                if new_to is None:
                    if new_from <= other_to:
                        overlaps = True
                else:
                    if max(other_from, new_from) <= min(other_to, new_to):
                        overlaps = True
            if overlaps:
                raise HTTPException(
                    status_code=400,
                    detail=f"Pay agreement dates overlap with an existing agreement (effective {other_from} to {other_to or 'present'})",
                )

    currency = normalize_currency(payload.currency) or await _org_currency(db, org_id)
    exponent = currency_exponent(currency)

    rate_minor = payload.rate_minor if payload.rate_minor is not None else to_minor(payload.rate, exponent)
    overtime_rate_minor = (
        payload.overtime_rate_minor
        if payload.overtime_rate_minor is not None
        else to_minor(payload.overtime_rate, exponent)
    )
    if overtime_rate_minor == 0 and payload.overtime_multiplier > 0 and rate_minor > 0:
        if payload.pay_type in ("hourly", "HOURLY"):
            overtime_rate_minor = int(round(rate_minor * payload.overtime_multiplier))
        elif payload.pay_type in ("monthly_salary", "MONTHLY_SALARY", "monthly_with_lop", "MONTHLY_WITH_LOP"):
            hourly_equiv = rate_minor // 160 if rate_minor >= 160 else rate_minor
            overtime_rate_minor = int(round(hourly_equiv * payload.overtime_multiplier))
        elif payload.pay_type in ("daily", "DAILY"):
            daily_hourly = rate_minor // 8 if rate_minor >= 8 else rate_minor
            overtime_rate_minor = int(round(daily_hourly * payload.overtime_multiplier))
        elif payload.pay_type in ("annual_salary", "ANNUAL_SALARY"):
            annual_hours = (payload.standard_hours_per_week * 52.0) if payload.standard_hours_per_week > 0 else 2080.0
            overtime_rate_minor = int(round(rate_minor / annual_hours * payload.overtime_multiplier))

    values = [
        payload.pay_type,
        rate_minor,
        currency,
        overtime_rate_minor,
        payload.overtime_multiplier,
        payload.effective_from,
        payload.effective_to,
        payload.notes,
        json.dumps(payload.meta_json),
        payload.standard_hours_per_day,
        payload.standard_hours_per_week,
        payload.pay_group_id,
        payload.status,
    ]

    uow = UnitOfWork(db, org_id)
    if comp_id is None:
        uow.add(
            '''INSERT INTO employee_compensation (
                org_id, employee_id, pay_type, rate_minor, currency,
                overtime_rate_minor, overtime_multiplier, effective_from, effective_to,
                notes, meta_json, standard_hours_per_day, standard_hours_per_week,
                pay_group_id, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
            [org_id, employee_id, *values],
        )
        uow.event("compensation.created", entity_type="employee_compensation", entity_id=Latest("employee_compensation"),
                  payload={"employee_id": employee_id, "pay_type": payload.pay_type, "effective_from": payload.effective_from})
        results = await uow.commit()
        comp_id = int(results[0].last_insert_id)
    else:
        uow.add(
            '''UPDATE employee_compensation SET
                pay_type = ?, rate_minor = ?, currency = ?,
                overtime_rate_minor = ?, overtime_multiplier = ?,
                effective_from = ?, effective_to = ?, notes = ?,
                meta_json = ?, standard_hours_per_day = ?, standard_hours_per_week = ?,
                pay_group_id = ?, status = ?, updated_at = datetime('now')
            WHERE org_id = ? AND id = ? AND employee_id = ?''',
            [*values, org_id, comp_id, employee_id],
        )
        uow.event("compensation.updated", entity_type="employee_compensation", entity_id=comp_id,
                  payload={"employee_id": employee_id, "pay_type": payload.pay_type, "effective_from": payload.effective_from})
        uow.add("DELETE FROM compensation_components WHERE org_id = ? AND compensation_id = ?", [org_id, comp_id])
        await uow.commit()


    if payload.components:
        comp_uow = UnitOfWork(db, org_id)
        for comp in payload.components:
            comp_amt_minor = comp.amount_minor if comp.amount_minor is not None else to_minor(comp.amount, exponent)
            comp_uow.add(
                '''INSERT INTO compensation_components (
                    org_id, compensation_id, component_type, name, amount_minor,
                    percentage, frequency, is_taxable, meta_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                [org_id, comp_id, comp.component_type, comp.name, comp_amt_minor,
                 comp.percentage, comp.frequency, 1 if comp.is_taxable else 0, json.dumps(comp.meta_json)],
            )
        await comp_uow.commit()

    final_id = comp_id

    # Synchronize employees.salary and employment_type with current active compensation
    await _sync_employee_active_compensation(db, org_id, employee_id)

    row = await verify_child(db, org_id, "employee_compensation", int(final_id))
    return await _shape_compensation(db, org_id, row)


async def delete_compensation(db: TursoPipelineClient, org_id: int, employee_id: int, comp_id: int) -> None:
    await verify_child(db, org_id, "employees", employee_id)
    comp = await verify_child(db, org_id, "employee_compensation", comp_id)
    if comp.get("employee_id") != employee_id:
        raise HTTPException(status_code=404, detail="Resource not found")
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM compensation_components WHERE org_id = ? AND compensation_id = ?", [org_id, comp_id])
    uow.add("DELETE FROM employee_compensation WHERE org_id = ? AND id = ?", [org_id, comp_id])
    uow.event("compensation.deleted", entity_type="employee_compensation", entity_id=comp_id,
              payload={"employee_id": employee_id})
    await uow.commit()
    await _sync_employee_active_compensation(db, org_id, employee_id)


# -------------------- Pay Groups (Unified Engine) ------------------------

def _shape_pay_group(row: dict[str, Any]) -> dict[str, Any]:
    out = dict(row)
    out["standard_hours_per_day"] = float(row.get("standard_hours_per_day") or 8.0)
    out["standard_hours_per_week"] = float(row.get("standard_hours_per_week") or 40.0)
    try:
        out["meta_json"] = json.loads(row.get("meta_json") or "{}")
    except Exception:
        out["meta_json"] = {}
    return out


async def save_pay_group(
    db: TursoPipelineClient, org_id: int, payload: PayGroupPayload, group_id: int | None = None
) -> dict[str, Any]:
    uow = UnitOfWork(db, org_id)
    if group_id is None:
        uow.add(
            '''INSERT INTO pay_groups (
                org_id, name, frequency, standard_hours_per_day,
                standard_hours_per_week, description, meta_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?)''',
            [org_id, payload.name, payload.frequency, payload.standard_hours_per_day,
             payload.standard_hours_per_week, payload.description, json.dumps(payload.meta_json)],
        )
        uow.event("pay_group.created", entity_type="pay_groups", entity_id=Latest("pay_groups"),
                  payload={"name": payload.name, "frequency": payload.frequency})
        res = await uow.commit()
        group_id = int(res[0].last_insert_id)
    else:
        await verify_child(db, org_id, "pay_groups", group_id)
        uow.add(
            '''UPDATE pay_groups SET
                name = ?, frequency = ?, standard_hours_per_day = ?,
                standard_hours_per_week = ?, description = ?, meta_json = ?, updated_at = datetime('now')
            WHERE id = ? AND org_id = ?''',
            [payload.name, payload.frequency, payload.standard_hours_per_day,
             payload.standard_hours_per_week, payload.description, json.dumps(payload.meta_json),
             group_id, org_id],
        )
        uow.event("pay_group.updated", entity_type="pay_groups", entity_id=group_id,
                  payload={"name": payload.name, "frequency": payload.frequency})
        await uow.commit()
    row = await verify_child(db, org_id, "pay_groups", group_id)
    return _shape_pay_group(row)


async def list_pay_groups(db: TursoPipelineClient, org_id: int) -> list[dict[str, Any]]:
    rows = await db.query("SELECT * FROM pay_groups WHERE org_id = ? ORDER BY name ASC", [org_id])
    return [_shape_pay_group(r) for r in rows]


async def get_pay_group(db: TursoPipelineClient, org_id: int, group_id: int) -> dict[str, Any]:
    row = await verify_child(db, org_id, "pay_groups", group_id)
    return _shape_pay_group(row)


async def delete_pay_group(db: TursoPipelineClient, org_id: int, group_id: int) -> None:
    await verify_child(db, org_id, "pay_groups", group_id)
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM pay_groups WHERE id = ? AND org_id = ?", [group_id, org_id])
    uow.event("pay_group.deleted", entity_type="pay_groups", entity_id=group_id)
    await uow.commit()


# -------------------- Pay Rate Rules & Rate Resolution ------------------

def _shape_pay_rate_rule(row: dict[str, Any]) -> dict[str, Any]:
    out = dict(row)
    exp = currency_exponent(normalize_currency(row.get("currency")) or "₹")
    out["rate"] = from_minor(int(row.get("rate_minor") or 0), exp)
    out["overtime_rate"] = from_minor(int(row.get("overtime_rate_minor") or 0), exp)
    try:
        out["meta_json"] = json.loads(row.get("meta_json") or "{}")
    except Exception:
        out["meta_json"] = {}
    return out


async def save_pay_rate_rule(
    db: TursoPipelineClient, org_id: int, payload: PayRateRulePayload, rule_id: int | None = None
) -> dict[str, Any]:
    currency = normalize_currency(payload.currency) or await _org_currency(db, org_id)
    exp = currency_exponent(currency)
    rate_m = payload.rate_minor if payload.rate_minor is not None else to_minor(payload.rate, exp)
    ot_rate_m = (
        payload.overtime_rate_minor
        if payload.overtime_rate_minor is not None
        else to_minor(payload.overtime_rate, exp)
    )
    if ot_rate_m == 0 and rate_m > 0:
        ot_rate_m = int(round(rate_m * 1.5))

    uow = UnitOfWork(db, org_id)
    if rule_id is None:
        uow.add(
            '''INSERT INTO pay_rate_rules (
                org_id, rule_type, employee_id, project_id, location, role,
                rate_minor, overtime_rate_minor, currency, effective_from, effective_to,
                notes, meta_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
            [org_id, payload.rule_type, payload.employee_id, payload.project_id,
             payload.location, payload.role, rate_m, ot_rate_m, currency,
             payload.effective_from, payload.effective_to, payload.notes, json.dumps(payload.meta_json)],
        )
        uow.event("pay_rate_rule.created", entity_type="pay_rate_rules", entity_id=Latest("pay_rate_rules"),
                  payload={"rule_type": payload.rule_type, "employee_id": payload.employee_id, "project_id": payload.project_id})
        res = await uow.commit()
        rule_id = int(res[0].last_insert_id)
    else:
        await verify_child(db, org_id, "pay_rate_rules", rule_id)
        uow.add(
            '''UPDATE pay_rate_rules SET
                rule_type = ?, employee_id = ?, project_id = ?, location = ?, role = ?,
                rate_minor = ?, overtime_rate_minor = ?, currency = ?,
                effective_from = ?, effective_to = ?, notes = ?, meta_json = ?, updated_at = datetime('now')
            WHERE id = ? AND org_id = ?''',
            [payload.rule_type, payload.employee_id, payload.project_id, payload.location, payload.role,
             rate_m, ot_rate_m, currency, payload.effective_from, payload.effective_to,
             payload.notes, json.dumps(payload.meta_json), rule_id, org_id],
        )
        uow.event("pay_rate_rule.updated", entity_type="pay_rate_rules", entity_id=rule_id,
                  payload={"rule_type": payload.rule_type})
        await uow.commit()
    row = await verify_child(db, org_id, "pay_rate_rules", rule_id)
    return _shape_pay_rate_rule(row)


async def list_pay_rate_rules(
    db: TursoPipelineClient, org_id: int, employee_id: int | None = None, project_id: int | None = None,
    rule_type: str | None = None, is_active: bool | None = None
) -> list[dict[str, Any]]:
    sql = "SELECT * FROM pay_rate_rules WHERE org_id = ?"
    params: list[Any] = [org_id]
    if employee_id is not None:
        sql += " AND (employee_id = ? OR employee_id IS NULL)"
        params.append(employee_id)
    if project_id is not None:
        sql += " AND (project_id = ? OR project_id IS NULL)"
        params.append(project_id)
    if rule_type is not None:
        sql += " AND rule_type = ?"
        params.append(rule_type)
    if is_active is not None:
        sql += " AND is_active = ?"
        params.append(1 if is_active else 0)
    sql += " ORDER BY id DESC"
    rows = await db.query(sql, params)
    return [_shape_pay_rate_rule(r) for r in rows]


async def delete_pay_rate_rule(db: TursoPipelineClient, org_id: int, rule_id: int) -> None:
    await verify_child(db, org_id, "pay_rate_rules", rule_id)
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM pay_rate_rules WHERE id = ? AND org_id = ?", [rule_id, org_id])
    uow.event("pay_rate_rule.deleted", entity_type="pay_rate_rules", entity_id=rule_id)
    await uow.commit()


# Rate Precedence Resolution:
# 1. Worker + Project rate
# 2. Worker + Site rate
# 3. Worker Pay Agreement
# 4. Trade / Role rate
# 5. Organization default
async def resolve_worker_rate(
    db: TursoPipelineClient,
    org_id: int,
    employee_id: int,
    work_date: str = "",
    project_id: int | None = None,
    location: str = "",
    role: str = "",
    pay_basis: str = "",
) -> dict[str, Any]:
    if not work_date:
        work_date = datetime.now(UTC).strftime("%Y-%m-%d")

    # 1. Worker + Project rate
    if project_id is not None:
        rule = await db.one(
            '''SELECT * FROM pay_rate_rules WHERE org_id = ? AND employee_id = ? AND project_id = ?
            AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?)
            ORDER BY effective_from DESC LIMIT 1''',
            [org_id, employee_id, project_id, work_date, work_date],
        )
        if rule:
            return {
                "rate_minor": int(rule["rate_minor"]),
                "overtime_rate_minor": int(rule["overtime_rate_minor"]),
                "currency": rule["currency"],
                "rate_source": "WORKER_PROJECT_OVERRIDE",
                "source": "WORKER_PROJECT_OVERRIDE",
                "rule_used": f"Project override (project_id={project_id})",
                "rule": f"Project override (project_id={project_id})",
            }

    # 2. Worker + Site rate
    if location:
        rule = await db.one(
            '''SELECT * FROM pay_rate_rules WHERE org_id = ? AND employee_id = ? AND location = ?
            AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?)
            ORDER BY effective_from DESC LIMIT 1''',
            [org_id, employee_id, location, work_date, work_date],
        )
        if rule:
            return {
                "rate_minor": int(rule["rate_minor"]),
                "overtime_rate_minor": int(rule["overtime_rate_minor"]),
                "currency": rule["currency"],
                "rate_source": "WORKER_SITE_OVERRIDE",
                "source": "WORKER_SITE_OVERRIDE",
                "rule_used": f"Site override (location={location})",
                "rule": f"Site override (location={location})",
            }

    # 3. Worker Pay Agreement
    comp = await get_active_compensation(db, org_id, employee_id, target_date=work_date)
    if comp:
        return {
            "rate_minor": int(comp.get("rate_minor") or 0),
            "overtime_rate_minor": int(comp.get("overtime_rate_minor") or 0),
            "currency": comp.get("currency") or "₹",
            "rate_source": "PAY_AGREEMENT",
            "source": "PAY_AGREEMENT",
            "rule_used": f"Pay Agreement ({comp.get('pay_type')})",
            "rule": f"Pay Agreement ({comp.get('pay_type')})",
            "pay_type": comp.get("pay_type"),
            "standard_hours_per_day": float(comp.get("standard_hours_per_day") or 8.0),
            "standard_hours_per_week": float(comp.get("standard_hours_per_week") or 40.0),
            "meta_json": comp.get("meta_json") or {},
        }

    # 4. Trade / Role rate
    if role:
        rule = await db.one(
            '''SELECT * FROM pay_rate_rules WHERE org_id = ? AND employee_id IS NULL AND role = ?
            AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?)
            ORDER BY effective_from DESC LIMIT 1''',
            [org_id, role, work_date, work_date],
        )
        if rule:
            return {
                "rate_minor": int(rule["rate_minor"]),
                "overtime_rate_minor": int(rule["overtime_rate_minor"]),
                "currency": rule["currency"],
                "rate_source": "TRADE_ROLE_RATE",
                "source": "TRADE_ROLE_RATE",
                "rule_used": f"Role rate (role={role})",
                "rule": f"Role rate (role={role})",
            }

    # 5. Organization default fallback
    emp = await verify_child(db, org_id, "employees", employee_id)
    org_curr = await _org_currency(db, org_id)
    sal = float(emp.get("salary") or 0)
    exp = currency_exponent(org_curr)
    base_m = to_minor(sal, exp)
    org_row = await db.one("SELECT meta_json FROM orgs WHERE id = ?", [org_id])
    try:
        org_meta = json.loads((org_row or {}).get("meta_json") or "{}")
    except Exception:
        org_meta = {}
    std_h_day = float(org_meta.get("standard_hours_per_day") or 8.0)
    std_h_week = float(org_meta.get("standard_hours_per_week") or 40.0)
    return {
        "rate_minor": base_m,
        "overtime_rate_minor": int(round(base_m * 1.5)),
        "currency": org_curr,
        "rate_source": "ORGANIZATION_DEFAULT",
        "source": "ORGANIZATION_DEFAULT",
        "rule_used": "Default employee salary",
        "rule": "Default employee salary",
        "pay_type": "monthly_salary",
        "standard_hours_per_day": std_h_day,
        "standard_hours_per_week": std_h_week,
        "meta_json": org_meta,
    }


# -------------------- Employee Leaves & Unpaid Absences -----------------

def _shape_employee_leave(row: dict[str, Any]) -> dict[str, Any]:
    out = dict(row)
    out["days_count"] = float(row.get("days_count") or 1.0)
    out["hours_count"] = float(row.get("hours_count") or 8.0)
    try:
        out["meta_json"] = json.loads(row.get("meta_json") or "{}")
    except Exception:
        out["meta_json"] = {}
    return out


async def save_employee_leave(
    db: TursoPipelineClient, org_id: int, employee_id: int, payload: EmployeeLeavePayload, leave_id: int | None = None
) -> dict[str, Any]:
    await verify_child(db, org_id, "employees", employee_id)
    uow = UnitOfWork(db, org_id)
    if leave_id is None:
        uow.add(
            '''INSERT INTO employee_leaves (
                org_id, employee_id, leave_type, start_date, end_date,
                days_count, hours_count, status, reason, meta_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
            [org_id, employee_id, payload.leave_type, payload.start_date, payload.end_date,
             payload.days_count, payload.hours_count, payload.status, payload.reason,
             json.dumps(payload.meta_json)],
        )
        uow.event("leave.created", entity_type="employee_leaves", entity_id=Latest("employee_leaves"),
                  payload={"employee_id": employee_id, "leave_type": payload.leave_type, "days": payload.days_count})
        res = await uow.commit()
        leave_id = int(res[0].last_insert_id)
    else:
        await verify_child(db, org_id, "employee_leaves", leave_id)
        uow.add(
            '''UPDATE employee_leaves SET
                leave_type = ?, start_date = ?, end_date = ?, days_count = ?,
                hours_count = ?, status = ?, reason = ?, meta_json = ?, updated_at = datetime('now')
            WHERE id = ? AND org_id = ? AND employee_id = ?''',
            [payload.leave_type, payload.start_date, payload.end_date, payload.days_count,
             payload.hours_count, payload.status, payload.reason, json.dumps(payload.meta_json),
             leave_id, org_id, employee_id],
        )
        uow.event("leave.updated", entity_type="employee_leaves", entity_id=leave_id,
                  payload={"leave_type": payload.leave_type})
        await uow.commit()
    row = await verify_child(db, org_id, "employee_leaves", leave_id)
    return _shape_employee_leave(row)


async def list_employee_leaves(
    db: TursoPipelineClient, org_id: int, employee_id: int | None = None,
    status: str | None = None, start_date: str | None = None, end_date: str | None = None
) -> list[dict[str, Any]]:
    sql = "SELECT * FROM employee_leaves WHERE org_id = ?"
    params: list[Any] = [org_id]
    if employee_id is not None:
        sql += " AND employee_id = ?"
        params.append(employee_id)
    if status is not None:
        sql += " AND status = ?"
        params.append(status)
    if start_date is not None:
        sql += " AND end_date >= ?"
        params.append(start_date)
    if end_date is not None:
        sql += " AND start_date <= ?"
        params.append(end_date)
    sql += " ORDER BY start_date DESC"
    rows = await db.query(sql, params)
    return [_shape_employee_leave(r) for r in rows]


async def update_leave_status(
    db: TursoPipelineClient, org_id: int, user_id: int, leave_id: int, status: str
) -> dict[str, Any]:
    await verify_child(db, org_id, "employee_leaves", leave_id)
    uow = UnitOfWork(db, org_id)
    uow.add(
        "UPDATE employee_leaves SET status = ?, approved_by_user_id = ?, approved_date = datetime('now'), updated_at = datetime('now') WHERE id = ? AND org_id = ?",
        [status, user_id if status == "APPROVED" else None, leave_id, org_id]
    )
    uow.event("leave.status_changed", entity_type="employee_leaves", entity_id=leave_id, payload={"status": status})
    await uow.commit()
    row = await verify_child(db, org_id, "employee_leaves", leave_id)
    return _shape_employee_leave(row)



_ATTACHMENT_COLUMNS = "id, owner_type, owner_id, filename, mime_type, size_bytes, created_at"


async def add_attachment(
    db: TursoPipelineClient, org_id: int, owner_type: str, owner_id: int, *,
    filename: str, mime_type: str, size_bytes: int, content: bytes | None, storage_key: str | None,
) -> dict[str, Any]:
    uow = UnitOfWork(db, org_id)
    uow.add("INSERT INTO attachments (org_id, owner_type, owner_id, filename, mime_type, size_bytes, bytes, storage_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            [org_id, owner_type, owner_id, filename, mime_type, size_bytes, content, storage_key])
    uow.event("attachment.created", entity_type="attachments", entity_id=Latest("attachments"),
              payload={"owner_type": owner_type, "owner_id": owner_id, "size_bytes": size_bytes})
    results = await uow.commit()
    att_id = results[0].last_insert_id
    if owner_type == "employee":
        try:
            await db.execute(
                '''INSERT INTO employee_documents (org_id, employee_id, document_type, title, document_number_masked,
                   status, file_url, attachment_id, notes, meta_json, created_at, updated_at)
                   VALUES (?, ?, 'ATTACHMENT', ?, '', 'VERIFIED', ?, ?, ?, ?, datetime('now'), datetime('now'))''',
                [
                    org_id,
                    owner_id,
                    filename or "Attachment",
                    f"/api/v1/organizations/{org_id}/attachments/{att_id}/content",
                    att_id,
                    f"Attachment ({size_bytes} bytes)",
                    json.dumps({
                        "source": "attachment",
                        "filename": filename,
                        "mime_type": mime_type,
                        "size_bytes": size_bytes,
                    }),
                ],
            )
        except Exception:
            pass
    return (await db.one(f"SELECT {_ATTACHMENT_COLUMNS} FROM attachments WHERE id = ? AND org_id = ?", [att_id, org_id])) or {}


async def delete_attachment(db: TursoPipelineClient, org_id: int, attachment_id: int) -> dict[str, Any]:
    # Returns the deleted row so the caller can remove the stored object.
    row = await verify_child(db, org_id, "attachments", attachment_id)
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM attachments WHERE id = ? AND org_id = ?", [attachment_id, org_id])
    uow.add("DELETE FROM employee_documents WHERE org_id = ? AND attachment_id = ?", [org_id, attachment_id])
    uow.event("attachment.deleted", entity_type="attachments", entity_id=attachment_id)
    await uow.commit()
    return row


async def list_clients(db: TursoPipelineClient, org_id: int) -> list[dict[str, Any]]:
    return await db.query("SELECT * FROM clients WHERE org_id = ? ORDER BY created_at DESC, id DESC", [org_id])


RESERVED_CLIENT_META_KEYS = ("walk_in",)     # set by the system only (the retail walk-in customer), never by a client payload


def _client_meta(payload_meta: dict[str, Any], existing_meta_json: str | None) -> dict[str, Any]:
    """The meta_json to store: the payload's, minus the reserved keys, which keep whatever the stored row has (so a form that sends
    the whole record back cannot unflag the walk-in customer, and no other customer can be flagged as one)."""
    meta = {key: value for key, value in payload_meta.items() if key not in RESERVED_CLIENT_META_KEYS}
    try:
        stored = json.loads(existing_meta_json or "{}")
    except (TypeError, ValueError):
        stored = {}
    for key in RESERVED_CLIENT_META_KEYS:
        if isinstance(stored, dict) and key in stored:
            meta[key] = stored[key]
    return meta


async def save_client(db: TursoPipelineClient, org_id: int, payload: ClientPayload, client_id: int | None = None) -> dict[str, Any]:
    existing = await verify_child(db, org_id, "clients", client_id) if client_id is not None else None
    meta = _client_meta(payload.meta_json, existing.get("meta_json") if existing else None)
    # tax_id: an update that does not send the key keeps what is stored (see ClientPayload); a send, even "", replaces it.
    tax_id = str(existing.get("tax_id") or "") if existing and "tax_id" not in payload.model_fields_set else payload.tax_id
    values = [payload.name, payload.contact_name, payload.email, payload.phone, payload.address, payload.industry, payload.website, payload.notes, payload.status, json.dumps(meta), tax_id]
    uow = UnitOfWork(db, org_id)
    if client_id is None:
        uow.add('''INSERT INTO clients (org_id, name, contact_name, email, phone, address, industry, website, notes, status, meta_json, tax_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''', [org_id, *values])
        uow.event("client.created", entity_type="clients", entity_id=Latest("clients"))
    else:
        uow.add('''UPDATE clients SET name=?, contact_name=?, email=?, phone=?, address=?, industry=?, website=?, notes=?, status=?, meta_json=?, tax_id=?,
            updated_at=datetime('now') WHERE org_id = ? AND id = ?''', [*values, org_id, client_id])
        uow.event("client.updated", entity_type="clients", entity_id=client_id)
    results = await uow.commit()
    new_id = client_id if client_id is not None else results[0].last_insert_id
    return await verify_child(db, org_id, "clients", int(new_id))


async def delete_client(db: TursoPipelineClient, org_id: int, client_id: int) -> None:
    client = await verify_child(db, org_id, "clients", client_id)
    try:
        walk_in = bool(json.loads(client.get("meta_json") or "{}").get("walk_in"))
    except (TypeError, ValueError, AttributeError):
        walk_in = False
    if walk_in:
        raise HTTPException(status_code=409, detail=CLIENT_DELETE_WALK_IN)
    # Customer-account and goods history is kept for good (void entries included); a customer that has any is never hard-deleted.
    if await db.one("SELECT 1 AS x FROM account_entries WHERE org_id = ? AND client_id = ? LIMIT 1", [org_id, client_id]):
        raise HTTPException(status_code=409, detail=CLIENT_DELETE_HAS_ACCOUNT_ENTRIES)
    if await db.one("SELECT 1 AS x FROM goods_ledger_entries WHERE org_id = ? AND client_id = ? LIMIT 1", [org_id, client_id]):
        raise HTTPException(status_code=409, detail=CLIENT_DELETE_HAS_GOODS)
    uow = UnitOfWork(db, org_id)
    # The customer's default templates go with it (same guard as the delete below, so a refused delete keeps them).
    uow.add("DELETE FROM client_template_defaults WHERE org_id = ? AND client_id = ? "
            "AND NOT EXISTS (SELECT 1 FROM account_entries WHERE org_id = ? AND client_id = ?) "
            "AND NOT EXISTS (SELECT 1 FROM goods_ledger_entries WHERE org_id = ? AND client_id = ?)",
            [org_id, client_id, org_id, client_id, org_id, client_id])
    # Guarded in SQL as well, so an entry recorded between the checks above and the delete still blocks it.
    deleted = uow.add("DELETE FROM clients WHERE org_id = ? AND id = ? "
                      "AND NOT EXISTS (SELECT 1 FROM account_entries WHERE org_id = ? AND client_id = ?) "
                      "AND NOT EXISTS (SELECT 1 FROM goods_ledger_entries WHERE org_id = ? AND client_id = ?)",
                      [org_id, client_id, org_id, client_id, org_id, client_id])
    uow.event("client.deleted", entity_type="clients", entity_id=client_id, only_if_last_step_changed=True)
    results = await uow.commit()
    if results[deleted].affected_rows == 0:
        raise HTTPException(status_code=409, detail=CLIENT_DELETE_HAS_ACCOUNT_ENTRIES)


CLIENT_DELETE_WALK_IN = "The walk-in customer is a system customer and cannot be deleted"
CLIENT_DELETE_HAS_ACCOUNT_ENTRIES = "This customer has account entries (sales, payments, returns or an opening balance) and cannot be deleted"
CLIENT_DELETE_HAS_GOODS = "This customer has goods in the goods ledger and cannot be deleted"


async def list_projects(db: TursoPipelineClient, org_id: int, client_id: int | None = None) -> list[dict[str, Any]]:
    sql = "SELECT * FROM projects WHERE org_id = ?"
    args: list[Any] = [org_id]
    if client_id is not None:
        sql += " AND client_id = ?"
        args.append(client_id)
    return await db.query(sql + " ORDER BY created_at DESC, id DESC", args)


async def _org_exponent(db: TursoPipelineClient, org_id: int) -> int:
    """Decimal places of the organization's currency: the unit projects, milestones and expenses are kept in."""
    return currency_exponent(await _org_currency(db, org_id))


def _stage_project(uow: UnitOfWork, org_id: int, payload: ProjectPayload, project_id: int | None = None,
                   *, source: dict[str, Any] | None = None, exponent: int = 2) -> None:
    contract_minor = to_minor(payload.contract_value, exponent)
    values = [payload.client_id, payload.name, payload.tagline, from_minor(contract_minor, exponent), contract_minor, payload.status,
              payload.start_date, payload.end_date, json.dumps(payload.meta_json)]
    if project_id is None:
        uow.add('''INSERT INTO projects (org_id, client_id, name, tagline, contract_value, contract_value_minor, status, start_date, end_date, meta_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''', [org_id, *values])
        uow.event("project.created", entity_type="projects", entity_id=Latest("projects"), payload=source)
    else:
        uow.add('''UPDATE projects SET client_id=?, name=?, tagline=?, contract_value=?, contract_value_minor=?, status=?, start_date=?, end_date=?, meta_json=?,
            updated_at=datetime('now') WHERE id=? AND org_id=?''', [*values, project_id, org_id])
        uow.event("project.updated", entity_type="projects", entity_id=project_id)


async def save_project(db: TursoPipelineClient, org_id: int, payload: ProjectPayload, project_id: int | None = None) -> dict[str, Any]:
    if payload.client_id is not None:
        await verify_child(db, org_id, "clients", payload.client_id)
    uow = UnitOfWork(db, org_id)
    _stage_project(uow, org_id, payload, project_id, exponent=await _org_exponent(db, org_id))
    results = await uow.commit()
    new_id = project_id if project_id is not None else results[0].last_insert_id
    return await verify_child(db, org_id, "projects", int(new_id))


async def delete_project(db: TursoPipelineClient, org_id: int, project_id: int) -> None:
    await verify_child(db, org_id, "projects", project_id)
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM project_milestones WHERE project_id = ?", [project_id])
    uow.add("DELETE FROM project_expenses WHERE project_id = ?", [project_id])
    uow.add("UPDATE documents SET project_id = NULL WHERE org_id = ? AND project_id = ?", [org_id, project_id])
    uow.add("DELETE FROM projects WHERE org_id = ? AND id = ?", [org_id, project_id])
    uow.event("project.deleted", entity_type="projects", entity_id=project_id)
    await uow.commit()


async def list_milestones(db: TursoPipelineClient, org_id: int, project_id: int) -> list[dict[str, Any]]:
    await verify_child(db, org_id, "projects", project_id)
    return await db.query("SELECT * FROM project_milestones WHERE project_id = ? ORDER BY id", [project_id])


async def save_milestone(db: TursoPipelineClient, org_id: int, project_id: int, payload: MilestonePayload, milestone_id: int | None = None) -> dict[str, Any]:
    await verify_child(db, org_id, "projects", project_id)
    exponent = await _org_exponent(db, org_id)
    amount_minor = to_minor(payload.amount, exponent)
    values = [payload.title, payload.billing_percentage, from_minor(amount_minor, exponent), amount_minor, payload.status, payload.invoice_id,
              json.dumps(payload.meta_json)]
    uow = UnitOfWork(db, org_id)
    if milestone_id is None:
        uow.add('''INSERT INTO project_milestones (project_id, title, billing_percentage, amount, amount_minor, status, invoice_id, meta_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)''', [project_id, *values])
        uow.event("milestone.created", entity_type="project_milestones", entity_id=Latest("project_milestones"), payload={"project_id": project_id})
    else:
        await verify_child(db, org_id, "project_milestones", milestone_id)
        uow.add("UPDATE project_milestones SET title=?, billing_percentage=?, amount=?, amount_minor=?, status=?, invoice_id=?, meta_json=? WHERE id=? AND project_id=?", [*values, milestone_id, project_id])
        uow.event("milestone.updated", entity_type="project_milestones", entity_id=milestone_id, payload={"project_id": project_id})
    results = await uow.commit()
    new_id = milestone_id if milestone_id is not None else results[0].last_insert_id
    return await verify_child(db, org_id, "project_milestones", int(new_id))


async def delete_milestone(db: TursoPipelineClient, org_id: int, milestone_id: int, project_id: int | None = None) -> None:
    row = await verify_child(db, org_id, "project_milestones", milestone_id)
    if project_id is not None and int(row["project_id"]) != project_id:
        raise HTTPException(status_code=404, detail="Resource not found")
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM project_milestones WHERE id=?", [milestone_id])
    uow.event("milestone.deleted", entity_type="project_milestones", entity_id=milestone_id)
    await uow.commit()


async def list_expenses(db: TursoPipelineClient, org_id: int, project_id: int) -> list[dict[str, Any]]:
    await verify_child(db, org_id, "projects", project_id)
    return await db.query("SELECT * FROM project_expenses WHERE project_id = ? ORDER BY date_logged DESC, id DESC", [project_id])


async def save_expense(db: TursoPipelineClient, org_id: int, project_id: int, payload: ExpensePayload, expense_id: int | None = None) -> dict[str, Any]:
    await verify_child(db, org_id, "projects", project_id)
    exponent = await _org_exponent(db, org_id)
    amount_minor = to_minor(payload.amount, exponent)
    values = [payload.type, payload.description, from_minor(amount_minor, exponent), amount_minor, payload.date_logged, json.dumps(payload.meta_json)]
    uow = UnitOfWork(db, org_id)
    if expense_id is None:
        uow.add("INSERT INTO project_expenses (project_id, type, description, amount, amount_minor, date_logged, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?)", [project_id, *values])
        uow.event("expense.created", entity_type="project_expenses", entity_id=Latest("project_expenses"),
                  payload={"project_id": project_id, "amount": from_minor(amount_minor, exponent), "amount_minor": amount_minor})
    else:
        await verify_child(db, org_id, "project_expenses", expense_id)
        uow.add("UPDATE project_expenses SET type=?, description=?, amount=?, amount_minor=?, date_logged=?, meta_json=? WHERE id=? AND project_id=?", [*values, expense_id, project_id])
        uow.event("expense.updated", entity_type="project_expenses", entity_id=expense_id,
                  payload={"project_id": project_id, "amount": from_minor(amount_minor, exponent), "amount_minor": amount_minor})
    results = await uow.commit()
    new_id = expense_id if expense_id is not None else results[0].last_insert_id
    return await verify_child(db, org_id, "project_expenses", int(new_id))


async def delete_expense(db: TursoPipelineClient, org_id: int, expense_id: int, project_id: int | None = None) -> None:
    row = await verify_child(db, org_id, "project_expenses", expense_id)
    if project_id is not None and int(row["project_id"]) != project_id:
        raise HTTPException(status_code=404, detail="Resource not found")
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM project_expenses WHERE id=?", [expense_id])
    uow.event("expense.deleted", entity_type="project_expenses", entity_id=expense_id)
    await uow.commit()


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


def _table_subtotal_minor(table: CustomTablePayload, exponent: int) -> int:
    if table.amount_column_index is None or not (0 <= table.amount_column_index < len(table.headers)):
        return 0
    auto_amount = _has_auto_amount(table)
    subtotal = 0
    for row in table.rows:
        if auto_amount:
            subtotal += to_minor(_numeric_cell(row, table.quantity_column_index) * _numeric_cell(row, table.rate_column_index), exponent)
        elif len(row) > table.amount_column_index:
            subtotal += to_minor(_numeric_cell(row, table.amount_column_index), exponent)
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


def document_item_json_minor(payload: DocumentPayload, exponent: int) -> tuple[str, int]:
    """The stored line items and the subtotal in minor units (each line rounded once)."""
    if payload.custom_table is not None:
        tables = [payload.custom_table, *(payload.additional_tables or [])]
        subtotal = sum(_table_subtotal_minor(t, exponent) for t in tables)
        return json.dumps({
            "isCustomTable": True,
            **_table_to_dict(payload.custom_table),
            "additionalTables": [_table_to_dict(t) for t in payload.additional_tables] if payload.additional_tables else None,
        }), subtotal
    subtotal = 0
    items: list[dict[str, Any]] = []
    for item in payload.items:
        subtotal += line_total_minor(item.type, item.quantity, item.unit_price, exponent)
        entry = {"description": item.description, "quantity": item.quantity, "unitPrice": item.unit_price, "type": item.type}
        if item.item_id is not None:
            entry["itemId"] = item.item_id   # only when set, so documents without price-book items keep byte-identical items_json
        items.append(entry)
    return json.dumps(items), subtotal


def _stock_lines_from_payload(payload: DocumentPayload) -> list[dict[str, Any]]:
    """Price-book lines of a document payload, in the shape the stock hooks take (only 'standard' lines carry a quantity)."""
    if payload.custom_table is not None:
        return []
    return [{"item_id": item.item_id, "quantity": item.quantity} for item in payload.items
            if item.item_id is not None and item.type == "standard"]


def _stock_lines_from_items_json(items_json: str | None) -> list[dict[str, Any]]:
    try:
        stored = json.loads(items_json or "[]")
    except ValueError:
        return []
    if not isinstance(stored, list):   # a custom table is stored as an object and never carries item ids
        return []
    return [{"item_id": line.get("itemId"), "quantity": line.get("quantity")} for line in stored
            if isinstance(line, dict) and line.get("itemId") is not None and line.get("type", "standard") == "standard"]


def _stock_movement_date(issue_date: Any = None) -> str:
    """The invoice's issue date when it is a valid date, else today."""
    text = str(issue_date or "")[:10]
    try:
        return datetime.strptime(text, "%Y-%m-%d").date().isoformat()
    except ValueError:
        return datetime.now(UTC).date().isoformat()


def _stock_user_id() -> int | None:
    actor = current_actor()
    return actor.user_id if actor.actor_type == "user" else None


def document_item_json(payload: DocumentPayload, exponent: int = 2) -> tuple[str, float]:
    text, subtotal_minor = document_item_json_minor(payload, exponent)
    return text, from_minor(subtotal_minor, exponent)


def document_breakdown(subtotal_minor: int, payload: DocumentPayload, exponent: int):
    return compute_breakdown(
        subtotal_minor, exponent, discount_value=payload.discount_value, discount_is_percent=payload.discount_is_percent,
        tax_percent=payload.tax_percent, shipping_charges=payload.shipping_charges, adjustment=payload.adjustment,
        round_off=payload.round_off, retention_percent=payload.retention_percent)


def compute_document_totals(subtotal: float, payload: DocumentPayload, exponent: int = 2) -> tuple[float, float, float, float]:
    """Returns (tax, total, retention_amount, balance_due) as decimals, computed in exact minor units
    (see app/money.py). Must stay in lockstep with the Dart getters in lib/models/models.dart."""
    b = document_breakdown(to_minor(subtotal, exponent), payload, exponent)
    return from_minor(b.tax, exponent), from_minor(b.total, exponent), from_minor(b.retention, exponent), from_minor(b.balance, exponent)


# ---- Document lifecycle (ARCHITECTURE.md §10.4) -------------------------------------------------
PRE_ISSUE_STATUSES = frozenset({"draft", "open", "pending_approval"})
PAYMENT_DRIVEN_STATUSES = frozenset({"partially_paid", "paid", "paid_retention"})
PAYABLE_STATUSES = frozenset({"approved", "overdue", "partially_paid", "paid_retention"})
INVOICE_STATUSES = PRE_ISSUE_STATUSES | PAYMENT_DRIVEN_STATUSES | {"approved", "overdue", "void"}
QUOTE_STATUSES = PRE_ISSUE_STATUSES | {"approved", "rejected"}
STATUSES_BY_KIND = {"invoice": INVOICE_STATUSES, "quote": QUOTE_STATUSES}
# Manual transitions. Payment-driven statuses are reached only through recorded payments.
TRANSITIONS_BY_KIND: dict[str, dict[str, frozenset[str]]] = {
    "invoice": {
        "draft": frozenset({"open", "pending_approval", "approved"}),
        "open": frozenset({"draft", "pending_approval", "approved"}),
        "pending_approval": frozenset({"draft", "open", "approved"}),
        "approved": frozenset({"overdue", "void"}),
        "overdue": frozenset({"approved", "void"}),
        "partially_paid": frozenset(),
        "paid": frozenset(),
        "paid_retention": frozenset(),
        "void": frozenset(),
    },
    "quote": {
        "draft": frozenset({"open", "pending_approval", "approved", "rejected"}),
        "open": frozenset({"draft", "pending_approval", "approved", "rejected"}),
        "pending_approval": frozenset({"draft", "open", "approved", "rejected"}),
        "approved": frozenset(),
        "rejected": frozenset({"draft"}),
    },
}
_STATUS_ORDER = ["draft", "open", "pending_approval", "approved", "overdue", "partially_paid", "paid", "paid_retention", "void", "rejected"]
# Once an invoice is issued these can no longer change: void it and issue a new one instead.
_LOCKED_SCALARS = ("currency", "client_id", "project_id", "reference", "recipient", "client_email", "client_address", "tax_percent",
                   "discount_value", "discount_is_percent", "shipping_charges", "adjustment", "round_off", "retention_percent")


def _actor_may_manage() -> bool:
    """Owners and admins (and trusted internal calls) may issue, void and reject; agents never leave the pre-issue states."""
    actor = current_actor()
    if actor.actor_type == "agent":
        return False
    return actor.role is None or actor.role in MANAGE_ROLES


def allowed_transitions(kind: str, current: str, *, paid_total: float = 0.0, may_manage: bool = True) -> list[str]:
    if current not in STATUSES_BY_KIND[kind]:
        targets = set(PRE_ISSUE_STATUSES) | {"approved"}   # legacy value: allow repair into a clean state
    elif kind == "invoice" and current in PAYMENT_DRIVEN_STATUSES and paid_total <= 0:
        targets = {"approved"}                             # says paid but nothing was paid: allow repair
    else:
        targets = set(TRANSITIONS_BY_KIND[kind][current])
    if paid_total > 0:
        targets.discard("void")                            # a paid invoice needs a credit note, not a void
    if not may_manage:
        targets &= PRE_ISSUE_STATUSES
    return [status for status in _STATUS_ORDER if status in targets]


def check_transition(kind: str, current: str, target: str, *, paid_total: float = 0.0) -> None:
    if target == current:
        return
    if kind == "invoice" and target in PAYMENT_DRIVEN_STATUSES:
        raise HTTPException(status_code=422, detail="Invoice paid statuses are calculated from payments")
    if target in allowed_transitions(kind, current, paid_total=paid_total, may_manage=_actor_may_manage()):
        return
    if target in allowed_transitions(kind, current, paid_total=paid_total, may_manage=True):
        raise HTTPException(status_code=403, detail=f"Only an owner or admin can move a {kind} from {current} to {target}")
    raise HTTPException(status_code=422, detail=f"A {kind} cannot move from {current} to {target}")


def check_initial_status(kind: str, status: str) -> None:
    if status not in STATUSES_BY_KIND[kind]:
        raise HTTPException(status_code=422, detail=f"'{status}' is not a valid {kind} status")
    if status in PRE_ISSUE_STATUSES:
        return
    if status == "approved":
        if not _actor_may_manage():
            raise HTTPException(status_code=403, detail=f"Only an owner or admin can create an approved {kind}")
        return
    raise HTTPException(status_code=422, detail=f"A new {kind} cannot start as {status}")


def _differs(old: Any, new: Any) -> bool:
    if isinstance(old, (int, float)) and isinstance(new, (int, float)):
        return abs(float(old) - float(new)) > 1e-9
    return (old if old is not None else "") != (new if new is not None else "")


def issued_invoice_changes(previous: dict[str, Any], incoming: dict[str, Any], items_json: str) -> list[str]:
    """Names of the locked fields an edit would change on an already-issued invoice."""
    changed = [name for name in _LOCKED_SCALARS if _differs(previous.get(name), incoming.get(name))]
    if str(previous.get("issue_date") or "")[:10] != str(incoming.get("issue_date") or "")[:10]:
        changed.append("issue_date")
    try:
        if json.loads(previous.get("items_json") or "[]") != json.loads(items_json):
            changed.append("items")
    except ValueError:
        changed.append("items")
    return changed


async def document_transitions(db: TursoPipelineClient, org_id: int, document_id: int) -> dict[str, Any]:
    document = await verify_child(db, org_id, "documents", document_id)
    kind, current = str(document["kind"]), str(document.get("status") or "draft")
    paid = await _paid_minor(db, org_id, document_id) if kind == "invoice" else 0.0
    return {
        "kind": kind, "status": current,
        "allowed": allowed_transitions(kind, current, paid_total=paid, may_manage=_actor_may_manage()),
        "money_locked": kind == "invoice" and current not in PRE_ISSUE_STATUSES,
        "can_record_payment": kind == "invoice" and current in PAYABLE_STATUSES,
    }


def derive_invoice_state(total_minor: int, retention_minor: int, paid_minor: int, current_status: str) -> tuple[int, str]:
    # Balance due (minor units) and the payment-derived status, from what has been paid so far. Exact integer math.
    balance = max(0, total_minor - retention_minor - paid_minor)
    if paid_minor <= 0 and current_status in {"paid", "paid_retention", "partially_paid"}:
        status = "approved"
    elif paid_minor > 0 and balance == 0:
        status = "paid_retention" if retention_minor > 0 and paid_minor < total_minor else "paid"
    elif paid_minor > 0:
        status = "partially_paid"
    else:
        status = current_status
    return balance, status


async def _paid_minor(db: TursoPipelineClient, org_id: int, invoice_id: int) -> int:
    row = await db.one("SELECT COALESCE(SUM(amount_minor), 0) AS paid FROM invoice_payments WHERE org_id = ? AND invoice_id = ?", [org_id, invoice_id])
    return int(row["paid"] if row else 0)


async def _org_currency(db: TursoPipelineClient, org_id: int) -> str:
    row = await db.one("SELECT currency FROM orgs WHERE id = ?", [org_id])
    return normalize_currency((row or {}).get("currency")) or DEFAULT_CURRENCY


async def _employee_currency(db: TursoPipelineClient, org_id: int, employee_id: int) -> str:
    comp_row = await db.one(
        "SELECT currency FROM employee_compensation WHERE org_id = ? AND employee_id = ? "
        "ORDER BY effective_from DESC, id DESC LIMIT 1",
        [org_id, employee_id]
    )
    if comp_row and comp_row.get("currency"):
        code = normalize_currency(comp_row["currency"])
        if code:
            return code
    emp_row = await db.one("SELECT meta_json FROM employees WHERE org_id = ? AND id = ?", [org_id, employee_id])
    if emp_row and emp_row.get("meta_json"):
        try:
            meta = json.loads(emp_row["meta_json"])
            if meta.get("currency"):
                code = normalize_currency(meta["currency"])
                if code:
                    return code
        except Exception:
            pass
    return await _org_currency(db, org_id)


def _document_exponent(document: dict[str, Any]) -> int:
    return currency_exponent(normalize_currency(document.get("currency")))


def _placeholders(count: int) -> str:
    return ", ".join("?" * count)


async def _claim_reference(db: TursoPipelineClient, org_id: int, kind: str, requested: str) -> str:
    """The number a new document gets. A blank request is allocated from the organization's prefix and counter; a number the caller
    chose must not already be used by another document of the same kind in this organization."""
    requested = (requested or "").strip()
    if requested:
        if await db.one("SELECT 1 AS x FROM documents WHERE org_id = ? AND kind = ? AND reference = ?", [org_id, kind, requested]):
            raise HTTPException(status_code=409, detail=f"{kind.capitalize()} number {requested} is already in use")
        return requested
    prefix_column, counter_column = ("invoice_number_prefix", "next_invoice_number") if kind == "invoice" else ("quote_number_prefix", "next_quote_number")
    for _ in range(50):
        # One statement both reads and advances the counter, so two requests can never receive the same number.
        row = await db.one(
            f"UPDATE orgs SET {counter_column} = {counter_column} + 1 WHERE id = ? RETURNING {prefix_column} AS prefix, {counter_column} - 1 AS number", [org_id])
        if not row:
            raise HTTPException(status_code=404, detail="Organization not found")
        candidate = f"{row['prefix'] or ''}{int(row['number']):04d}"
        if not await db.one("SELECT 1 AS x FROM documents WHERE org_id = ? AND kind = ? AND reference = ?", [org_id, kind, candidate]):
            return candidate
    raise HTTPException(status_code=409, detail="Could not allocate a free document number; check the numbering settings")


async def _stage_document(
    uow: UnitOfWork, db: TursoPipelineClient, org_id: int, user_id: int, payload: DocumentPayload, document_id: int | None = None,
    *, move_stock: bool = True,
) -> None:
    mode = payload.meta_json.get("quote_pricing_mode")
    if mode is not None and mode not in ("priced", "rates_only"):
        raise HTTPException(status_code=422, detail="Unknown quote pricing mode")
    if payload.kind != "quote" and mode == "rates_only":
        raise HTTPException(status_code=422, detail="Rates-only mode is available only for quotes")
    source_rates_id = payload.meta_json.get("source_rates_quote_id")
    if source_rates_id is not None:
        if payload.kind != "invoice" or type(source_rates_id) is not int or source_rates_id <= 0:
            raise HTTPException(status_code=422, detail="Invalid rates-only source quote")
        source = await verify_child(db, org_id, "documents", source_rates_id)
        if source.get("kind") != "quote" or source.get("status") != "approved":
            raise HTTPException(status_code=422, detail="Source quote must be approved before creating an invoice")
        # Validate before allocating a reference or staging any writes.
        source_currency = normalize_currency(payload.currency) or normalize_currency(payload.meta_json.get("currency")) or await _org_currency(db, org_id)
        source_exponent = currency_exponent(source_currency)
        _, reviewed_subtotal = document_item_json_minor(payload, source_exponent)
        if document_breakdown(reviewed_subtotal, payload, source_exponent).total <= 0:
            raise HTTPException(status_code=422, detail="Review billed quantities and amounts before saving this rates-only invoice")
    if payload.client_id is not None:
        await verify_child(db, org_id, "clients", payload.client_id)
    if payload.project_id is not None:
        await verify_child(db, org_id, "projects", payload.project_id)
    previous: dict[str, Any] | None = None
    if document_id is not None:
        previous = await verify_child(db, org_id, "documents", document_id)
    reference = (payload.reference or "").strip()
    if previous is None:
        reference = await _claim_reference(db, org_id, payload.kind, reference)
    elif not reference:
        reference = str(previous.get("reference") or "")
    # A document keeps the currency it was created in; an explicit currency wins while it can still change.
    explicit = normalize_currency(payload.currency) or normalize_currency((payload.meta_json or {}).get("currency"))
    currency = explicit or normalize_currency((previous or {}).get("currency")) or await _org_currency(db, org_id)
    exponent = currency_exponent(currency)
    items_json, subtotal_minor = document_item_json_minor(payload, exponent)
    b = document_breakdown(subtotal_minor, payload, exponent)
    balance_minor = b.balance
    status = payload.status
    if previous is None:
        check_initial_status(payload.kind, payload.status)
    else:
        if previous.get("kind") != payload.kind:
            raise HTTPException(status_code=422, detail="Document kind cannot change")
        if payload.expected_updated_at is not None:
            current_version = previous.get("updated_at") or previous.get("created_at")
            if payload.expected_updated_at != current_version:
                raise HTTPException(status_code=409, detail="This document was changed by someone else. Reload it and try again.")
        previous_status = str(previous.get("status") or "draft")
        paid = await _paid_minor(db, org_id, document_id) if payload.kind == "invoice" else 0
        # Payment-driven statuses belong to the server: ignore whatever the client sent for them.
        requested = previous_status if previous_status in PAYMENT_DRIVEN_STATUSES else payload.status
        if requested != previous_status:
            check_transition(payload.kind, previous_status, requested, paid_total=paid)
        status = requested
        if payload.kind == "invoice":
            if previous_status not in PRE_ISSUE_STATUSES and previous_status in STATUSES_BY_KIND["invoice"]:
                incoming = {
                    "currency": currency, "client_id": payload.client_id, "project_id": payload.project_id, "reference": reference,
                    "recipient": payload.recipient, "client_email": payload.client_email, "client_address": payload.client_address,
                    "issue_date": payload.issue_date, "tax_percent": payload.tax_percent, "discount_value": payload.discount_value,
                    "discount_is_percent": int(payload.discount_is_percent), "shipping_charges": payload.shipping_charges,
                    "adjustment": payload.adjustment, "round_off": payload.round_off, "retention_percent": payload.retention_percent,
                }
                locked = issued_invoice_changes({**previous, "currency": previous.get("currency") or currency}, incoming, items_json)
                if locked:
                    raise HTTPException(
                        status_code=422,
                        detail=f"An issued invoice cannot change {', '.join(locked)}. Void it and issue a new invoice instead.")
            # Payments already recorded change the balance and the derived status.
            balance_minor, status = derive_invoice_state(b.total, b.retention, paid, status)
    total, retention_amount, balance_due = from_minor(b.total, exponent), from_minor(b.retention, exponent), from_minor(balance_minor, exponent)
    flat_discount = payload.discount_value if payload.discount_is_percent else from_minor(b.discount, exponent)
    values = [payload.client_id, payload.project_id, payload.kind, reference, payload.recipient, payload.client_email,
              payload.client_address, status, payload.issue_date, payload.due_date, payload.notes, payload.tax_percent,
              items_json, total, balance_due, payload.project, payload.payment_terms, payload.bank_details, payload.pdf_layout,
              payload.retention_percent, retention_amount, payload.retention_release_date, payload.retention_status,
              flat_discount, int(payload.discount_is_percent), from_minor(b.shipping, exponent), from_minor(b.adjustment, exponent),
              from_minor(b.round_off, exponent), json.dumps(payload.meta_json),
              # Minor-unit columns (the source of truth); the decimal columns above mirror them for existing clients.
              currency, b.subtotal, b.discount, b.tax, b.shipping, b.adjustment, b.round_off, b.total, b.retention, balance_minor]
    # Everything after the fixed prefix is appended at the END of `values` deliberately -- both
    # slices below (`values[15:]` / `values[16:]`) already read "from here to the end of the
    # list", so appended columns flow through without recounting any index in the middle of
    # this already-fragile positional splice.
    facts = {"kind": payload.kind, "reference": reference, "total": total, "total_minor": b.total, "currency": currency}
    if previous is None:
        uow.add(f'''INSERT INTO documents (org_id, client_id, project_id, kind, reference, recipient, client_email,
            client_address, status, issue_date, due_date, notes, tax_percent, items_json, total, balance_due, created_by_user_id,
            project, payment_terms, bank_details, pdf_layout, retention_percent, retention_amount, retention_release_date, retention_status,
            discount_value, discount_is_percent, shipping_charges, adjustment, round_off, meta_json,
            currency, subtotal_minor, discount_amount_minor, tax_amount_minor, shipping_charges_minor, adjustment_minor, round_off_minor,
            total_minor, retention_amount_minor, balance_due_minor)
            VALUES ({_placeholders(41)})''', [org_id, *values[:15], user_id, *values[15:]])
        uow.event("document.created", entity_type="documents", entity_id=Latest("documents"), payload=facts)
    else:
        uow.add('''UPDATE documents SET client_id=?, project_id=?, reference=?, recipient=?, client_email=?, client_address=?,
            status=?, issue_date=?, due_date=?, notes=?, tax_percent=?, items_json=?, total=?, balance_due=?, project=?, payment_terms=?,
            bank_details=?, pdf_layout=?, retention_percent=?, retention_amount=?, retention_release_date=?, retention_status=?,
            discount_value=?, discount_is_percent=?, shipping_charges=?, adjustment=?, round_off=?, meta_json=?,
            currency=?, subtotal_minor=?, discount_amount_minor=?, tax_amount_minor=?, shipping_charges_minor=?, adjustment_minor=?,
            round_off_minor=?, total_minor=?, retention_amount_minor=?, balance_due_minor=?, updated_at=datetime('now')
            WHERE org_id=? AND id=?''', [*values[:2], *values[3:16], *values[16:], org_id, document_id])
        uow.event("document.updated", entity_type="documents", entity_id=document_id, payload=facts)
        if previous.get("status") != status:
            uow.event("document.status_changed", entity_type="documents", entity_id=document_id,
                      payload={"from": previous.get("status"), "to": status})
    # Retail stock: an invoice leaving the pre-issue states (or created already issued) deducts its price-book lines. Staged AFTER
    # the document INSERT/UPDATE (callers read results[0].last_insert_id) and, for a new document, found by a lookup subselect.
    prior_status = None if previous is None else str(previous.get("status") or "draft")
    if (move_stock and payload.kind == "invoice" and status not in PRE_ISSUE_STATUSES and status != "void"
            and (prior_status is None or prior_status in PRE_ISSUE_STATUSES)):
        stock_lines = _stock_lines_from_payload(payload)
        if stock_lines:
            reference_ref = (StockReference("document", lookup=("documents", "reference", reference), where=(("kind", "invoice"),))
                             if document_id is None else StockReference("document", id=document_id))
            await stage_sale_deduction(uow, db, org_id, reference=reference_ref, lines=stock_lines,
                                       movement_date=_stock_movement_date(payload.issue_date), user_id=user_id)


async def save_document(db: TursoPipelineClient, org_id: int, user_id: int, payload: DocumentPayload, document_id: int | None = None) -> dict[str, Any]:
    uow = UnitOfWork(db, org_id)
    await _stage_document(uow, db, org_id, user_id, payload, document_id)
    results = await uow.commit()
    new_id = document_id if document_id is not None else results[0].last_insert_id
    return await verify_child(db, org_id, "documents", int(new_id))


async def set_document_status(db: TursoPipelineClient, org_id: int, document_id: int, status: str) -> dict[str, Any]:
    document = await verify_child(db, org_id, "documents", document_id)
    kind, current = str(document["kind"]), str(document.get("status") or "draft")
    if status not in STATUSES_BY_KIND[kind]:
        raise HTTPException(status_code=422, detail=f"'{status}' is not a valid {kind} status")
    paid = await _paid_minor(db, org_id, document_id) if kind == "invoice" else 0.0
    check_transition(kind, current, status, paid_total=paid)
    uow = UnitOfWork(db, org_id)
    if status == "void":
        uow.add("UPDATE documents SET status='void', balance_due=0, balance_due_minor=0, updated_at=datetime('now') WHERE id=? AND org_id=?", [document_id, org_id])
        # A voided milestone invoice frees the milestone to be billed again.
        uow.add("UPDATE project_milestones SET status='Pending', invoice_id=NULL WHERE invoice_id = ? "
                "AND project_id IN (SELECT id FROM projects WHERE org_id = ?)", [document_id, org_id])
    else:
        uow.add("UPDATE documents SET status=?, updated_at=datetime('now') WHERE id=? AND org_id=?", [status, document_id, org_id])
    if current != status:
        uow.event("document.status_changed", entity_type="documents", entity_id=document_id, payload={"from": current, "to": status})
        if status == "void":
            uow.event("document.voided", entity_type="documents", entity_id=document_id,
                      payload={"reference": document.get("reference"), "total": document.get("total")})
    if kind == "invoice" and current != status:
        # Retail stock: issuing deducts the price-book lines, voiding puts back exactly what was recorded (see retail_stock).
        if status == "approved" and current in PRE_ISSUE_STATUSES:
            stock_lines = _stock_lines_from_items_json(document.get("items_json"))
            if stock_lines:
                await stage_sale_deduction(uow, db, org_id, reference=StockReference("document", id=document_id), lines=stock_lines,
                                           movement_date=_stock_movement_date(document.get("issue_date")), user_id=_stock_user_id())
        elif status == "void":
            await stage_void_restore(uow, db, org_id, reference=StockReference("document", id=document_id),
                                     movement_date=datetime.now(UTC).date().isoformat(), user_id=_stock_user_id())
    await uow.commit()
    return await verify_child(db, org_id, "documents", document_id)


async def set_document_pdf(db: TursoPipelineClient, org_id: int, document_id: int, storage_key: str | None) -> dict[str, Any]:
    uow = UnitOfWork(db, org_id)
    uow.add("UPDATE documents SET storage_key=?, updated_at=datetime('now') WHERE id=? AND org_id=?", [storage_key, document_id, org_id])
    if storage_key:
        uow.event("document.pdf_generated", entity_type="documents", entity_id=document_id)
    await uow.commit()
    return await verify_child(db, org_id, "documents", document_id)


async def convert_quote_to_invoice(db: TursoPipelineClient, org_id: int, user_id: int, quote_id: int, payload: DocumentPayload) -> dict[str, Any]:
    quote = await verify_child(db, org_id, "documents", quote_id)
    if quote.get("kind") != "quote":
        raise HTTPException(status_code=422, detail="Only quotes can be converted")
    if quote.get("status") != "approved":
        raise HTTPException(status_code=422, detail="Quote must be approved before creating an invoice")
    if json.loads(quote.get("meta_json") or "{}").get("quote_pricing_mode") == "rates_only":
        raise HTTPException(status_code=422, detail="Rates-only quotes require reviewing billed quantities and amounts in the invoice editor")
    uow = UnitOfWork(db, org_id)
    await _stage_document(uow, db, org_id, user_id, payload)
    uow.add("UPDATE documents SET status='approved', updated_at=datetime('now') WHERE id=? AND org_id=?", [quote_id, org_id])
    uow.event("quote.converted_to_invoice", entity_type="documents", entity_id=quote_id, payload={"quote_status_from": quote.get("status")})
    results = await uow.commit()
    invoice = await verify_child(db, org_id, "documents", int(results[0].last_insert_id))
    return {"invoice": invoice, "quote": await verify_child(db, org_id, "documents", quote_id)}


async def create_project_from_quote(db: TursoPipelineClient, org_id: int, quote_id: int) -> dict[str, Any]:
    quote = await verify_child(db, org_id, "documents", quote_id)
    if quote.get("kind") != "quote":
        raise HTTPException(status_code=422, detail="Only quotes can create projects")
    if quote.get("status") != "approved":
        raise HTTPException(status_code=422, detail="Quote must be approved before creating a project")
    if json.loads(quote.get("meta_json") or "{}").get("quote_pricing_mode") == "rates_only":
        raise HTTPException(status_code=422, detail="Rates-only quotes have no fixed contract value; agree a project budget before creating a project from this quote")
    payload = ProjectPayload(
        client_id=quote.get("client_id"), name=quote.get("project") or f"{quote.get('recipient') or 'Client'} Project",
        tagline=f"Created from Quote {quote.get('reference') or quote_id}", contract_value=float(quote.get("total") or 0),
        status="Active", start_date=now_iso())
    uow = UnitOfWork(db, org_id)
    _stage_project(uow, org_id, payload, source={"quote_id": quote_id}, exponent=await _org_exponent(db, org_id))
    uow.add("UPDATE documents SET project_id=?, updated_at=datetime('now') WHERE id=? AND org_id=?", [LAST_INSERT, quote_id, org_id])
    uow.event("quote.converted_to_project", entity_type="documents", entity_id=quote_id)
    results = await uow.commit()
    project = await verify_child(db, org_id, "projects", int(results[0].last_insert_id))
    return {"project": project, "quote": await verify_child(db, org_id, "documents", quote_id)}


async def create_milestone_invoice(
    db: TursoPipelineClient, org_id: int, user_id: int, project_id: int, milestone_id: int, payload: DocumentPayload,
) -> dict[str, Any]:
    milestone = await verify_child(db, org_id, "project_milestones", milestone_id)
    if int(milestone["project_id"]) != project_id:
        raise HTTPException(status_code=404, detail="Milestone not found")
    uow = UnitOfWork(db, org_id)
    await _stage_document(uow, db, org_id, user_id, payload)
    uow.add("UPDATE project_milestones SET status='Invoiced', invoice_id=? WHERE id=?", [LAST_INSERT, milestone_id])
    uow.event("invoice.milestone_billed", entity_type="project_milestones", entity_id=milestone_id, payload={"project_id": project_id})
    results = await uow.commit()
    invoice = await verify_child(db, org_id, "documents", int(results[0].last_insert_id))
    return {"invoice": invoice, "milestone": await verify_child(db, org_id, "project_milestones", milestone_id)}


async def release_retention(db: TursoPipelineClient, org_id: int, user_id: int, invoice_id: int, payload: DocumentPayload) -> dict[str, Any]:
    original = await verify_child(db, org_id, "documents", invoice_id)
    if original.get("kind") != "invoice" or float(original.get("retention_amount") or 0) <= 0:
        raise HTTPException(status_code=422, detail="Invoice has no retention to release")
    uow = UnitOfWork(db, org_id)
    await _stage_document(uow, db, org_id, user_id, payload, move_stock=False)   # releasing retention is not a new sale
    uow.add("UPDATE documents SET retention_status='released', updated_at=datetime('now') WHERE id=? AND org_id=?", [invoice_id, org_id])
    uow.event("retention.released", entity_type="documents", entity_id=invoice_id,
              payload={"retention_amount": float(original.get("retention_amount") or 0)})
    results = await uow.commit()
    invoice = await verify_child(db, org_id, "documents", int(results[0].last_insert_id))
    return {"invoice": invoice, "original_invoice": await verify_child(db, org_id, "documents", invoice_id)}


async def get_invoice_summary(db: TursoPipelineClient, org_id: int) -> dict[str, float]:
    sql = """
        SELECT
            SUM(CASE WHEN status NOT IN ('paid', 'draft', 'void') THEN COALESCE(balance_due, 0) ELSE 0 END) as total_outstanding,
            SUM(CASE WHEN status NOT IN ('paid', 'draft', 'void') AND due_date IS NOT NULL AND date(substr(due_date, 1, 19)) < date('now') THEN COALESCE(balance_due, 0) ELSE 0 END) as overdue,
            SUM(CASE WHEN status NOT IN ('paid', 'draft', 'void') AND due_date IS NOT NULL AND date(substr(due_date, 1, 19)) = date('now') THEN COALESCE(balance_due, 0) ELSE 0 END) as due_today,
            SUM(CASE WHEN status NOT IN ('paid', 'draft', 'void') AND due_date IS NOT NULL AND date(substr(due_date, 1, 19)) > date('now') AND date(substr(due_date, 1, 19)) <= date('now', '+30 days') THEN COALESCE(balance_due, 0) ELSE 0 END) as due_within_30_days,
            SUM(CASE WHEN status = 'paid' AND issue_date IS NOT NULL AND updated_at IS NOT NULL AND CAST((julianday(substr(updated_at, 1, 19)) - julianday(substr(issue_date, 1, 19))) AS INTEGER) >= 0 THEN CAST((julianday(substr(updated_at, 1, 19)) - julianday(substr(issue_date, 1, 19))) AS INTEGER) ELSE 0 END) as total_days,
            SUM(CASE WHEN status = 'paid' AND issue_date IS NOT NULL AND updated_at IS NOT NULL AND CAST((julianday(substr(updated_at, 1, 19)) - julianday(substr(issue_date, 1, 19))) AS INTEGER) >= 0 THEN 1 ELSE 0 END) as paid_count
        FROM documents
        WHERE org_id = ? AND kind = 'invoice'
    """
    row = await db.one(sql, [org_id])

    paid_count = int(row.get("paid_count") or 0)
    total_days = float(row.get("total_days") or 0)

    return {
        "total_outstanding": float(row.get("total_outstanding") or 0),
        "due_today": float(row.get("due_today") or 0),
        "due_within_30_days": float(row.get("due_within_30_days") or 0),
        "overdue": float(row.get("overdue") or 0),
        "avg_days_to_pay": total_days / paid_count if paid_count else 0.0
    }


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
    exponent = _document_exponent(invoice)
    balance_minor, status = derive_invoice_state(
        int(invoice.get("total_minor") or 0), int(invoice.get("retention_amount_minor") or 0),
        await _paid_minor(db, org_id, invoice_id), str(invoice.get("status") or "draft"))
    uow = UnitOfWork(db, org_id)
    uow.add("UPDATE documents SET balance_due=?, balance_due_minor=?, status=?, updated_at=datetime('now') WHERE org_id=? AND id=?",
            [from_minor(balance_minor, exponent), balance_minor, status, org_id, invoice_id])
    if status != invoice.get("status"):
        uow.event("document.status_changed", entity_type="documents", entity_id=invoice_id, payload={"from": invoice.get("status"), "to": status})
    await uow.commit()
    return await verify_child(db, org_id, "documents", invoice_id)


async def add_payment(db: TursoPipelineClient, org_id: int, invoice_id: int, payload: PaymentPayload) -> dict[str, Any]:
    invoice = await verify_child(db, org_id, "documents", invoice_id)
    if invoice.get("kind") != "invoice":
        raise HTTPException(status_code=422, detail="Payments are only available for invoices")
    if invoice.get("status") not in PAYABLE_STATUSES:
        raise HTTPException(status_code=422, detail=f"Payments cannot be recorded on a {invoice.get('status')} invoice")
    exponent = _document_exponent(invoice)
    amount_minor = to_minor(payload.amount, exponent)
    if amount_minor <= 0:
        raise HTTPException(status_code=422, detail="The payment amount is too small for this currency")
    paid = await _paid_minor(db, org_id, invoice_id)
    total, retention = int(invoice.get("total_minor") or 0), int(invoice.get("retention_amount_minor") or 0)
    if amount_minor > max(0, total - retention - paid):
        raise HTTPException(status_code=422, detail="Payment amount exceeds the outstanding invoice amount")
    balance_minor, status = derive_invoice_state(total, retention, paid + amount_minor, str(invoice.get("status") or "draft"))
    uow = UnitOfWork(db, org_id)
    payment_step = uow.add(
        "INSERT INTO invoice_payments (org_id, invoice_id, amount, amount_minor, payment_date, method, notes, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [org_id, invoice_id, from_minor(amount_minor, exponent), amount_minor, payload.payment_date, payload.method, payload.notes, json.dumps(payload.meta_json)])
    uow.add("UPDATE documents SET balance_due=?, balance_due_minor=?, status=?, updated_at=datetime('now') WHERE org_id=? AND id=?",
            [from_minor(balance_minor, exponent), balance_minor, status, org_id, invoice_id])
    uow.event("payment.recorded", entity_type="documents", entity_id=invoice_id,
              payload={"amount": from_minor(amount_minor, exponent), "amount_minor": amount_minor, "currency": invoice.get("currency"), "method": payload.method})
    if status != invoice.get("status"):
        uow.event("document.status_changed", entity_type="documents", entity_id=invoice_id, payload={"from": invoice.get("status"), "to": status})
    results = await uow.commit()
    return await verify_child(db, org_id, "invoice_payments", int(results[payment_step].last_insert_id))


async def delete_payment(db: TursoPipelineClient, org_id: int, payment_id: int) -> None:
    payment = await verify_child(db, org_id, "invoice_payments", payment_id)
    invoice = await verify_child(db, org_id, "documents", int(payment["invoice_id"]))
    exponent = _document_exponent(invoice)
    paid = max(0, await _paid_minor(db, org_id, int(payment["invoice_id"])) - int(payment.get("amount_minor") or 0))
    balance_minor, status = derive_invoice_state(
        int(invoice.get("total_minor") or 0), int(invoice.get("retention_amount_minor") or 0), paid, str(invoice.get("status") or "draft"))
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM invoice_payments WHERE org_id=? AND id=?", [org_id, payment_id])
    uow.add("UPDATE documents SET balance_due=?, balance_due_minor=?, status=?, updated_at=datetime('now') WHERE org_id=? AND id=?",
            [from_minor(balance_minor, exponent), balance_minor, status, org_id, invoice["id"]])
    uow.event("payment.deleted", entity_type="documents", entity_id=int(invoice["id"]),
              payload={"amount": float(payment.get("amount") or 0), "amount_minor": int(payment.get("amount_minor") or 0)})
    if status != invoice.get("status"):
        uow.event("document.status_changed", entity_type="documents", entity_id=int(invoice["id"]), payload={"from": invoice.get("status"), "to": status})
    await uow.commit()


async def list_payments(db: TursoPipelineClient, org_id: int, invoice_id: int | None = None) -> list[dict[str, Any]]:
    if invoice_id is not None:
        await verify_child(db, org_id, "documents", invoice_id)
        return await db.query("SELECT * FROM invoice_payments WHERE org_id=? AND invoice_id=? ORDER BY payment_date DESC, id DESC", [org_id, invoice_id])
    return await db.query('''SELECT p.id, p.org_id, p.invoice_id, p.amount, p.amount_minor, p.payment_date, p.method, p.notes,
        d.currency, d.reference AS invoice_ref, d.recipient AS client_name FROM invoice_payments p JOIN documents d ON d.id=p.invoice_id
        WHERE p.org_id=? ORDER BY p.payment_date DESC, p.id DESC''', [org_id])


# The list leaves out the body (up to 64 KB a row): `has_body` says whether there is one, and GET .../letters/{id} returns the whole row.
LETTER_LIST_COLUMNS = (
    "id, org_id, employee_id, client_id, candidate_name, letter_type, issue_date, subject, signatory_name, signatory_title, details, "
    "meta_json, storage_key, created_by_user_id, created_at, updated_at, template_id, template_version, template_name, "
    "(body_html <> '') AS has_body")


def _letter_like(value: str) -> str:
    escaped = value.lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


async def list_letters(
    db: TursoPipelineClient, org_id: int, *, employee_id: int | None = None, client_id: int | None = None,
    letter_type: str | None = None, q: str | None = None, limit: int | None = None, offset: int = 0,
) -> list[dict[str, Any]]:
    """Newest first. Every filter is optional and they combine with AND; `q` matches the subject or the recipient's name, ignoring case.
    A bare list (no total), as before: with `limit` set a page shorter than `limit` is the last one."""
    sql, args = f"SELECT {LETTER_LIST_COLUMNS} FROM letters WHERE org_id = ?", [org_id]
    if employee_id is not None:
        sql += " AND employee_id = ?"
        args.append(employee_id)
    if client_id is not None:
        sql += " AND client_id = ?"
        args.append(client_id)
    if letter_type:
        sql += " AND letter_type = ?"
        args.append(letter_type)
    if q and q.strip():
        pattern = _letter_like(q.strip())
        sql += " AND (LOWER(subject) LIKE ? ESCAPE '\\' OR LOWER(candidate_name) LIKE ? ESCAPE '\\')"
        args += [pattern, pattern]
    sql += " ORDER BY created_at DESC, id DESC"
    if limit is not None:
        sql += " LIMIT ? OFFSET ?"
        args += [limit, offset]
    return await db.query(sql, args)


async def _letter_recipient(db: TursoPipelineClient, org_id: int, payload: LetterPayload) -> str:
    """Check the employee / customer belongs to this organization (404 otherwise) and return the name to store: the typed one, or the
    record's own name when none was typed."""
    name = payload.candidate_name
    if payload.employee_id is not None:
        record = await verify_child(db, org_id, "employees", payload.employee_id)
    elif payload.client_id is not None:
        record = await verify_child(db, org_id, "clients", payload.client_id)
    else:
        return name
    return name if name.strip() else str(record.get("name") or "")


def _letter_event_payload(payload: LetterPayload, **extra: Any) -> dict[str, Any]:
    event: dict[str, Any] = {"letter_type": payload.letter_type, **extra}
    if payload.template_id:
        event["template_id"] = payload.template_id
    return event


async def create_letter(db: TursoPipelineClient, org_id: int, user_id: int, payload: LetterPayload, storage_key: str | None) -> dict[str, Any]:
    candidate_name = await _letter_recipient(db, org_id, payload)
    uow = UnitOfWork(db, org_id)
    uow.add('''INSERT INTO letters (org_id, employee_id, client_id, candidate_name, letter_type, issue_date, subject,
        signatory_name, signatory_title, details, meta_json, body_html, template_id, template_version, template_name,
        storage_key, created_by_user_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''', [org_id, payload.employee_id, payload.client_id, candidate_name,
        payload.letter_type, payload.issue_date, payload.subject, payload.signatory_name, payload.signatory_title,
        payload.details, json.dumps(payload.meta_json), payload.body_html, payload.template_id, payload.template_version,
        payload.template_name, storage_key, user_id])
    uow.event("letter.created", entity_type="letters", entity_id=Latest("letters"), payload=_letter_event_payload(payload))
    results = await uow.commit()
    return await verify_child(db, org_id, "letters", int(results[0].last_insert_id))


async def update_letter(db: TursoPipelineClient, org_id: int, letter_id: int, payload: LetterPayload, storage_key: str | None) -> dict[str, Any]:
    """Replace everything a person can edit on a saved letter (last write wins; the table has no version counter). `storage_key` is the
    re-generated PDF's key, or None to keep the current one. The caller removes the replaced object once this has succeeded."""
    await verify_child(db, org_id, "letters", letter_id)
    candidate_name = await _letter_recipient(db, org_id, payload)
    uow = UnitOfWork(db, org_id)
    uow.add('''UPDATE letters SET employee_id = ?, client_id = ?, candidate_name = ?, letter_type = ?, issue_date = ?, subject = ?,
        signatory_name = ?, signatory_title = ?, details = ?, meta_json = ?, body_html = ?, template_id = ?, template_version = ?,
        template_name = ?, storage_key = COALESCE(?, storage_key), updated_at = datetime('now') WHERE id = ? AND org_id = ?''',
        [payload.employee_id, payload.client_id, candidate_name, payload.letter_type, payload.issue_date, payload.subject,
         payload.signatory_name, payload.signatory_title, payload.details, json.dumps(payload.meta_json), payload.body_html,
         payload.template_id, payload.template_version, payload.template_name, storage_key, letter_id, org_id])
    # Guarded: a letter deleted since the check above leaves no event behind.
    uow.event("letter.updated", entity_type="letters", entity_id=letter_id, only_if_last_step_changed=True,
              payload=_letter_event_payload(payload, pdf_replaced=storage_key is not None))
    results = await uow.commit()
    if results[0].affected_rows == 0:
        raise HTTPException(status_code=404, detail="Letter not found")
    return await verify_child(db, org_id, "letters", letter_id)


async def delete_letter(db: TursoPipelineClient, org_id: int, letter_id: int) -> dict[str, Any]:
    # Returns the deleted row so the caller can remove the stored PDF.
    letter = await verify_child(db, org_id, "letters", letter_id)
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM letters WHERE id=? AND org_id=?", [letter_id, org_id])
    uow.event("letter.deleted", entity_type="letters", entity_id=letter_id)
    await uow.commit()
    return letter


async def project_profitability(db: TursoPipelineClient, org_id: int, project_id: int) -> dict[str, Any]:
    """Comprehensive job costing & financial profitability analysis in minor currency units."""
    project = await db.one("SELECT * FROM projects WHERE org_id = ? AND id = ?", [org_id, project_id])
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")

    currency = await _org_currency(db, org_id)
    exponent = currency_exponent(currency)

    # 1. Scope / Contract Value
    contract_row = await db.one(
        """SELECT COALESCE(SUM(original_value_minor), 0) AS original_minor,
                  COALESCE(SUM(revised_value_minor), 0) AS revised_minor
           FROM contracts
           WHERE org_id = ? AND project_id = ? AND contract_type = 'CLIENT' AND status != 'TERMINATED'""",
        [org_id, project_id],
    )
    has_client_contracts = int((contract_row or {}).get("revised_minor") or 0) > 0 or int((contract_row or {}).get("original_minor") or 0) > 0
    if has_client_contracts:
        original_contract_value_minor = int((contract_row or {}).get("original_minor") or 0)
        revised_contract_value_minor = int((contract_row or {}).get("revised_minor") or 0)
    else:
        original_contract_value_minor = int(project.get("contract_value_minor") or 0)
        co_row = await db.one(
            """SELECT COALESCE(SUM(c.amount_minor), 0) AS co_total
               FROM contract_change_orders c
               JOIN contracts k ON k.id = c.contract_id
               WHERE k.org_id = ? AND k.project_id = ? AND c.status = 'APPROVED'""",
            [org_id, project_id],
        )
        co_amount = int((co_row or {}).get("co_total") or 0)
        revised_contract_value_minor = original_contract_value_minor + co_amount

    # 2. Revenue & Cash Realization
    # Only invoices in the organization's own currency count towards revenue
    inv_row = await db.one(
        """SELECT COALESCE(SUM(total_minor), 0) AS total_minor,
                  COALESCE(SUM(balance_due_minor), 0) AS balance_due_minor,
                  COALESCE(SUM(CASE WHEN retention_status = 'held' THEN retention_amount_minor ELSE 0 END), 0) AS retention_held_minor,
                  COUNT(*) AS count
           FROM documents
           WHERE org_id = ? AND project_id = ? AND kind = 'invoice' AND currency = ? AND status NOT IN ('draft', 'void')""",
        [org_id, project_id, currency],
    )
    revenue_minor = int((inv_row or {}).get("total_minor") or 0)
    outstanding_receivable_minor = int((inv_row or {}).get("balance_due_minor") or 0)
    retention_held_minor = int((inv_row or {}).get("retention_held_minor") or 0)
    invoices_count = int((inv_row or {}).get("count") or 0)

    # Cash collected via payments on those project invoices
    pay_row = await db.one(
        """SELECT COALESCE(SUM(p.amount_minor), 0) AS collected_minor
           FROM invoice_payments p
           JOIN documents d ON d.id = p.invoice_id
           WHERE d.org_id = ? AND d.project_id = ? AND d.kind = 'invoice' AND d.currency = ? AND d.status NOT IN ('draft', 'void')""",
        [org_id, project_id, currency],
    )
    cash_collected_minor = int((pay_row or {}).get("collected_minor") or 0)

    # 3. Multi-Source Costs
    # A. Labor costs from approved/locked timesheets
    ts_row = await db.one(
        """SELECT COALESCE(SUM(cost_amount_minor), 0) AS cost_minor,
                  COALESCE(SUM(billable_amount_minor), 0) AS billable_minor,
                  COALESCE(SUM(regular_hours), 0.0) AS regular_hours,
                  COALESCE(SUM(overtime_hours), 0.0) AS overtime_hours,
                  COALESCE(SUM(total_hours), 0.0) AS total_hours,
                  COUNT(*) AS count
           FROM timesheets
           WHERE org_id = ? AND project_id = ? AND status IN ('APPROVED', 'LOCKED')""",
        [org_id, project_id],
    )
    timesheet_labor_minor = int((ts_row or {}).get("cost_minor") or 0)
    timesheets_count = int((ts_row or {}).get("count") or 0)
    regular_hours = float((ts_row or {}).get("regular_hours") or 0.0)
    overtime_hours = float((ts_row or {}).get("overtime_hours") or 0.0)
    total_hours = float((ts_row or {}).get("total_hours") or 0.0)

    # Unbilled billable timesheets
    ts_unbilled = await db.one(
        """SELECT COALESCE(SUM(billable_amount_minor), 0) AS unbilled_minor
           FROM timesheets
           WHERE org_id = ? AND project_id = ? AND is_billable = 1 AND invoice_id IS NULL AND status IN ('APPROVED', 'LOCKED')""",
        [org_id, project_id],
    )
    unbilled_timesheets_minor = int((ts_unbilled or {}).get("unbilled_minor") or 0)

    # B. Direct project expenses (categorized)
    exp_rows = await db.query(
        """SELECT type, COALESCE(SUM(amount_minor), 0) AS total_minor, COUNT(*) AS count
           FROM project_expenses
           WHERE project_id = ?
           GROUP BY type""",
        [project_id],
    )
    direct_labor_expense_minor = 0
    materials_minor = 0
    equipment_minor = 0
    subcontractor_expense_minor = 0
    travel_minor = 0
    overhead_minor = 0
    other_minor = 0
    expenses_count = 0

    for er in exp_rows:
        t = str(er.get("type") or "").strip().lower()
        amt = int(er.get("total_minor") or 0)
        cnt = int(er.get("count") or 0)
        expenses_count += cnt

        if t in ("labor", "labour"):
            direct_labor_expense_minor += amt
        elif t in ("material", "materials", "supply", "supplies"):
            materials_minor += amt
        elif t in ("equipment", "machinery", "tools", "plant"):
            equipment_minor += amt
        elif t in ("subcontractor", "subcontracting", "subcontractors"):
            subcontractor_expense_minor += amt
        elif t in ("travel", "transport", "transportation", "mileage"):
            travel_minor += amt
        elif t in ("overhead", "office", "utilities", "admin", "rent"):
            overhead_minor += amt
        else:
            other_minor += amt

    # C. Employee Reimbursements linked to project
    reimb_rows = await db.query(
        """SELECT category, COALESCE(SUM(amount_minor), 0) AS total_minor, COUNT(*) AS count
           FROM employee_reimbursements
           WHERE org_id = ? AND project_id = ? AND status IN ('APPROVED', 'PAID')
           GROUP BY category""",
        [org_id, project_id],
    )
    reimbursements_minor = 0
    reimbursements_count = 0
    for rr in reimb_rows:
        amt = int(rr.get("total_minor") or 0)
        reimbursements_minor += amt
        reimbursements_count += int(rr.get("count") or 0)

    # D. Subcontractor Commitments (contracts of type SUBCONTRACTOR)
    subcon_row = await db.one(
        """SELECT COALESCE(SUM(revised_value_minor), 0) AS total_minor
           FROM contracts
           WHERE org_id = ? AND project_id = ? AND contract_type = 'SUBCONTRACTOR' AND status != 'TERMINATED'""",
        [org_id, project_id],
    )
    subcontractor_commitments_minor = int((subcon_row or {}).get("total_minor") or 0)

    # E. Unbilled Milestones
    milestone_unbilled = await db.one(
        """SELECT COALESCE(SUM(amount), 0.0) AS amount
           FROM project_milestones
           WHERE project_id = ? AND status = 'Completed' AND invoice_id IS NULL""",
        [project_id],
    )
    unbilled_milestones_minor = to_minor(float((milestone_unbilled or {}).get("amount") or 0.0), exponent)
    unbilled_work_minor = unbilled_timesheets_minor + unbilled_milestones_minor

    # Total Cost aggregation
    total_labor_minor = timesheet_labor_minor + direct_labor_expense_minor
    total_direct_expenses_minor = (
        direct_labor_expense_minor + materials_minor + equipment_minor +
        subcontractor_expense_minor + travel_minor + overhead_minor + other_minor
    )
    total_cost_minor = timesheet_labor_minor + total_direct_expenses_minor + reimbursements_minor

    # 4. Profit & Margins
    gross_profit_minor = revenue_minor - total_cost_minor
    gross_margin_percent = round((gross_profit_minor / revenue_minor * 100.0), 2) if revenue_minor > 0 else 0.0

    projected_profit_minor = revised_contract_value_minor - total_cost_minor
    projected_margin_percent = round((projected_profit_minor / revised_contract_value_minor * 100.0), 2) if revised_contract_value_minor > 0 else 0.0

    cost_burn_rate_percent = round((total_cost_minor / revised_contract_value_minor * 100.0), 2) if revised_contract_value_minor > 0 else 0.0
    invoiced_progress_percent = round((revenue_minor / revised_contract_value_minor * 100.0), 2) if revised_contract_value_minor > 0 else 0.0
    cash_realization_percent = round((cash_collected_minor / revenue_minor * 100.0), 2) if revenue_minor > 0 else 0.0

    is_over_budget = (total_cost_minor > revised_contract_value_minor) if revised_contract_value_minor > 0 else False
    is_at_risk = (
        is_over_budget or
        (cost_burn_rate_percent > 90.0) or
        (revenue_minor > 0 and gross_margin_percent < 10.0) or
        (revised_contract_value_minor > 0 and cost_burn_rate_percent > invoiced_progress_percent + 20.0)
    )

    cost_breakdown = {
        "labor_minor": total_labor_minor,
        "labor": from_minor(total_labor_minor, exponent),
        "timesheet_labor_minor": timesheet_labor_minor,
        "timesheet_labor": from_minor(timesheet_labor_minor, exponent),
        "direct_labor_expense_minor": direct_labor_expense_minor,
        "direct_labor_expense": from_minor(direct_labor_expense_minor, exponent),
        "materials_minor": materials_minor,
        "materials": from_minor(materials_minor, exponent),
        "equipment_minor": equipment_minor,
        "equipment": from_minor(equipment_minor, exponent),
        "subcontractor_minor": subcontractor_expense_minor,
        "subcontractor": from_minor(subcontractor_expense_minor, exponent),
        "reimbursements_minor": reimbursements_minor,
        "reimbursements": from_minor(reimbursements_minor, exponent),
        "travel_minor": travel_minor,
        "travel": from_minor(travel_minor, exponent),
        "overhead_minor": overhead_minor,
        "overhead": from_minor(overhead_minor, exponent),
        "other_minor": other_minor,
        "other": from_minor(other_minor, exponent),
        "total_minor": total_cost_minor,
        "total": from_minor(total_cost_minor, exponent),
    }

    labor_hours = {
        "regular_hours": round(regular_hours, 2),
        "overtime_hours": round(overtime_hours, 2),
        "total_hours": round(total_hours, 2),
    }

    return {
        "project_id": project_id,
        "project_name": project.get("name") or "",
        "currency": currency,
        # Legacy backward-compatible keys
        "revenue": from_minor(revenue_minor, exponent),
        "cost": from_minor(total_cost_minor, exponent),
        "profit": from_minor(gross_profit_minor, exponent),
        "revenue_minor": revenue_minor,
        "cost_minor": total_cost_minor,
        "profit_minor": gross_profit_minor,
        # Scope / Contracts
        "contract_value": from_minor(original_contract_value_minor, exponent),
        "contract_value_minor": original_contract_value_minor,
        "revised_contract_value": from_minor(revised_contract_value_minor, exponent),
        "revised_contract_value_minor": revised_contract_value_minor,
        # Revenue & Realization
        "cash_collected": from_minor(cash_collected_minor, exponent),
        "cash_collected_minor": cash_collected_minor,
        "outstanding_receivable": from_minor(outstanding_receivable_minor, exponent),
        "outstanding_receivable_minor": outstanding_receivable_minor,
        "retention_held": from_minor(retention_held_minor, exponent),
        "retention_held_minor": retention_held_minor,
        "unbilled_work": from_minor(unbilled_work_minor, exponent),
        "unbilled_work_minor": unbilled_work_minor,
        # Costs Breakdown
        "cost_breakdown": cost_breakdown,
        "labor_hours": labor_hours,
        "subcontractor_commitments": from_minor(subcontractor_commitments_minor, exponent),
        "subcontractor_commitments_minor": subcontractor_commitments_minor,
        # Metrics
        "gross_margin_percent": gross_margin_percent,
        "projected_profit": from_minor(projected_profit_minor, exponent),
        "projected_profit_minor": projected_profit_minor,
        "projected_margin_percent": projected_margin_percent,
        "cost_burn_rate_percent": cost_burn_rate_percent,
        "invoiced_progress_percent": invoiced_progress_percent,
        "cash_realization_percent": cash_realization_percent,
        # Alerts
        "is_over_budget": is_over_budget,
        "is_at_risk": is_at_risk,
        # Counts
        "invoices_count": invoices_count,
        "expenses_count": expenses_count,
        "timesheets_count": timesheets_count,
        "reimbursements_count": reimbursements_count,
    }


async def portfolio_profitability_summary(db: TursoPipelineClient, org_id: int) -> dict[str, Any]:
    """Portfolio-wide financial summary across all projects in the organization."""
    currency = await _org_currency(db, org_id)
    exponent = currency_exponent(currency)

    projects = await db.query(
        "SELECT id, name, status, contract_value_minor FROM projects WHERE org_id = ? ORDER BY name ASC",
        [org_id],
    )

    project_summaries = []
    portfolio_contract_minor = 0
    portfolio_revised_minor = 0
    portfolio_revenue_minor = 0
    portfolio_cost_minor = 0
    portfolio_cash_minor = 0
    at_risk_count = 0
    over_budget_count = 0
    active_count = 0

    # Fetch all project profitabilities concurrently to avoid N+1 sequential requests
    p_profs = await asyncio.gather(*(project_profitability(db, org_id, int(p["id"])) for p in projects))

    for p, p_prof in zip(projects, p_profs):
        if str(p.get("status") or "").lower() == "active":
            active_count += 1
        if p_prof["is_over_budget"]:
            over_budget_count += 1
        if p_prof["is_at_risk"]:
            at_risk_count += 1

        portfolio_contract_minor += p_prof["contract_value_minor"]
        portfolio_revised_minor += p_prof["revised_contract_value_minor"]
        portfolio_revenue_minor += p_prof["revenue_minor"]
        portfolio_cost_minor += p_prof["cost_minor"]
        portfolio_cash_minor += p_prof["cash_collected_minor"]

        project_summaries.append({
            "id": int(p["id"]),
            "name": str(p["name"]),
            "status": str(p.get("status") or "Active"),
            "currency": currency,
            "contract_value": p_prof["contract_value"],
            "contract_value_minor": p_prof["contract_value_minor"],
            "revised_contract_value": p_prof["revised_contract_value"],
            "revised_contract_value_minor": p_prof["revised_contract_value_minor"],
            "revenue": p_prof["revenue"],
            "revenue_minor": p_prof["revenue_minor"],
            "cost": p_prof["cost"],
            "cost_minor": p_prof["cost_minor"],
            "profit": p_prof["profit"],
            "profit_minor": p_prof["profit_minor"],
            "gross_margin_percent": p_prof["gross_margin_percent"],
            "cost_burn_rate_percent": p_prof["cost_burn_rate_percent"],
            "invoiced_progress_percent": p_prof["invoiced_progress_percent"],
            "cash_collected": p_prof["cash_collected"],
            "cash_collected_minor": p_prof["cash_collected_minor"],
            "is_over_budget": p_prof["is_over_budget"],
            "is_at_risk": p_prof["is_at_risk"],
        })

    portfolio_profit_minor = portfolio_revenue_minor - portfolio_cost_minor
    portfolio_margin = (
        round((portfolio_profit_minor / portfolio_revenue_minor * 100.0), 2)
        if portfolio_revenue_minor > 0 else 0.0
    )
    portfolio_burn = (
        round((portfolio_cost_minor / portfolio_revised_minor * 100.0), 2)
        if portfolio_revised_minor > 0 else 0.0
    )

    return {
        "currency": currency,
        "total_projects": len(projects),
        "active_projects": active_count,
        "at_risk_projects_count": at_risk_count,
        "over_budget_projects_count": over_budget_count,
        "portfolio_contract_value": from_minor(portfolio_contract_minor, exponent),
        "portfolio_contract_value_minor": portfolio_contract_minor,
        "portfolio_revised_contract_value": from_minor(portfolio_revised_minor, exponent),
        "portfolio_revised_contract_value_minor": portfolio_revised_minor,
        "portfolio_revenue": from_minor(portfolio_revenue_minor, exponent),
        "portfolio_revenue_minor": portfolio_revenue_minor,
        "portfolio_cost": from_minor(portfolio_cost_minor, exponent),
        "portfolio_cost_minor": portfolio_cost_minor,
        "portfolio_profit": from_minor(portfolio_profit_minor, exponent),
        "portfolio_profit_minor": portfolio_profit_minor,
        "portfolio_margin_percent": portfolio_margin,
        "portfolio_cash_collected": from_minor(portfolio_cash_minor, exponent),
        "portfolio_cash_collected_minor": portfolio_cash_minor,
        "portfolio_burn_rate_percent": portfolio_burn,
        "projects": project_summaries,
    }



async def dashboard(db: TursoPipelineClient, org_id: int) -> dict[str, Any]:
    currency = await _org_currency(db, org_id)
    exponent = currency_exponent(currency)

    batch_results = await db.query_all([
        (
            '''SELECT (SELECT COUNT(*) FROM employees WHERE org_id=?) AS employees,
        (SELECT COUNT(*) FROM documents WHERE org_id=? AND kind='quote') AS quotes,
        (SELECT COUNT(*) FROM documents WHERE org_id=? AND kind='invoice') AS invoices''',
            [org_id, org_id, org_id],
        ),
        (
            "SELECT * FROM documents WHERE org_id=? AND kind='invoice' AND retention_percent > 0 AND retention_status='held' AND status != 'void' ORDER BY retention_release_date",
            [org_id],
        ),
        (
            "SELECT COALESCE(SUM(e.amount_minor),0) AS total FROM project_expenses e JOIN projects p ON p.id=e.project_id WHERE p.org_id=?",
            [org_id],
        ),
        (
            '''SELECT p.id, p.name, p.contract_value_minor, p.status, COALESCE(inv.revenue,0) AS revenue_minor,
        COALESCE(exp.cost,0) AS cost_minor FROM projects p
        LEFT JOIN (SELECT project_id, SUM(total_minor) AS revenue FROM documents WHERE org_id=? AND kind='invoice' AND currency=? AND status NOT IN ('draft', 'void') GROUP BY project_id) inv ON inv.project_id=p.id
        LEFT JOIN (SELECT project_id, SUM(amount_minor) AS cost FROM project_expenses GROUP BY project_id) exp ON exp.project_id=p.id
        WHERE p.org_id=? ORDER BY p.name''',
            [org_id, currency, org_id],
        ),
        (
            '''SELECT
        COALESCE(SUM(CASE WHEN status NOT IN ('draft', 'void') THEN total ELSE 0 END), 0) AS total_invoiced,
        COALESCE(SUM(CASE WHEN status NOT IN ('draft', 'void') THEN balance_due ELSE 0 END), 0) AS total_outstanding,
        COALESCE(SUM(CASE WHEN status = 'paid_retention' AND retention_status = 'held' THEN retention_amount ELSE 0 END), 0) AS total_retention_locked,
        COALESCE(SUM(CASE WHEN status != 'void' AND strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now') THEN total ELSE 0 END), 0) AS month_billing
        FROM documents WHERE org_id = ? AND kind = 'invoice' ''',
            [org_id],
        ),
        (
            '''SELECT currency,
        COALESCE(SUM(total_minor), 0) AS total_invoiced_minor, COALESCE(SUM(balance_due_minor), 0) AS total_outstanding_minor
        FROM documents WHERE org_id = ? AND kind = 'invoice' AND status NOT IN ('draft', 'void') GROUP BY currency ORDER BY currency''',
            [org_id],
        ),
        (
            "SELECT * FROM documents WHERE org_id = ? ORDER BY created_at DESC, id DESC LIMIT 5",
            [org_id],
        ),
    ])

    counts = batch_results[0][0] if batch_results[0] else None
    retentions = batch_results[1]
    total_expenses = batch_results[2][0] if batch_results[2] else None
    profit_rows = batch_results[3]
    profitability = [
        {**row, "currency": currency, "profit_minor": row["revenue_minor"] - row["cost_minor"],
         "contract_value": from_minor(row["contract_value_minor"], exponent), "revenue": from_minor(row["revenue_minor"], exponent),
         "cost": from_minor(row["cost_minor"], exponent), "profit": from_minor(row["revenue_minor"] - row["cost_minor"], exponent)}
        for row in profit_rows]
    doc_aggregates = batch_results[4][0] if batch_results[4] else None
    by_currency = batch_results[5]
    recent_documents = batch_results[6]

    return {
        "stats": counts or {"employees": 0, "quotes": 0, "invoices": 0},
        "upcoming_retentions": retentions,
        "total_expenses": from_minor(int((total_expenses or {}).get("total") or 0), exponent),
        "total_expenses_minor": int((total_expenses or {}).get("total") or 0),
        "projects_profitability": profitability,
        "total_invoiced": float((doc_aggregates or {}).get("total_invoiced") or 0),
        "total_outstanding": float((doc_aggregates or {}).get("total_outstanding") or 0),
        "total_retention_locked": float((doc_aggregates or {}).get("total_retention_locked") or 0),
        "month_billing": float((doc_aggregates or {}).get("month_billing") or 0),
        "by_currency": by_currency,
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
    uow = UnitOfWork(db, org_id)
    for sql, args in _org_module_statements(org_id, modules):
        uow.add(sql, args)
    uow.event("org.modules_updated", entity_type="org_modules", entity_id=org_id, payload={"enabled_modules": sorted(modules)})
    await uow.commit()
    return await list_org_modules(db, org_id)


async def apply_preset(
    db: TursoPipelineClient, org_id: int, business_type: str,
    requested_modules: list[str] | None = None, dry_run: bool = False,
) -> dict[str, Any]:
    """Re-apply a business-type preset to an existing org (ARCHITECTURE.md
    §4.1): resets business_type, default due days / payment terms, the
    preset's default retention % and feature flags, and module visibility.
    Existing documents, payments and any unrelated meta_json keys are left
    untouched. With dry_run=True nothing is written and only the diff returns."""
    org = await db.one(
        "SELECT plan_id, meta_json, business_type, default_due_days, default_payment_terms FROM orgs WHERE id = ?", [org_id])
    if not org:
        raise HTTPException(status_code=404, detail="Organization not found")
    try:
        old_meta = json.loads(org.get("meta_json") or "{}")
    except ValueError:
        old_meta = {}
    if not isinstance(old_meta, dict):
        old_meta = {}
    old_features = old_meta.get("features") if isinstance(old_meta.get("features"), dict) else {}

    # The retention default and the known feature flags belong to the preset
    # being applied, so drop the previous preset's values; resolve_preset only
    # fills them in when absent. Custom feature keys and other meta survive.
    base_meta = dict(old_meta)
    base_meta.pop("default_retention_percent", None)
    base_meta["features"] = {k: v for k, v in old_features.items() if k not in KNOWN_FEATURE_FLAGS}
    resolved = resolve_preset(
        business_type, plan_id=str(org["plan_id"]), requested_modules=requested_modules, base_meta_json=base_meta)

    current_modules = set(await list_org_modules(db, org_id))
    new_features = resolved.meta_json.get("features", {})
    defaults_changed: dict[str, dict[str, Any]] = {}
    for name, before, after in (
        ("business_type", org.get("business_type"), resolved.business_type),
        ("default_due_days", org.get("default_due_days"), resolved.due_days),
        ("default_payment_terms", org.get("default_payment_terms"), resolved.payment_terms),
        ("default_retention_percent", old_meta.get("default_retention_percent"), resolved.meta_json["default_retention_percent"]),
    ):
        if before != after:
            defaults_changed[name] = {"from": before, "to": after}
    features_changed = {
        name: {"from": bool(old_features.get(name, False)), "to": bool(new_features.get(name, False))}
        for name in KNOWN_FEATURE_FLAGS
        if bool(old_features.get(name, False)) != bool(new_features.get(name, False))
    }
    changes = {
        "modules_enabled": sorted(resolved.modules - current_modules),
        "modules_disabled": sorted(current_modules - resolved.modules),
        "defaults_changed": defaults_changed,
        "features_changed": features_changed,
    }
    if dry_run:
        return {"dry_run": True, "business_type": resolved.business_type, **changes}

    uow = UnitOfWork(db, org_id)
    uow.add("UPDATE orgs SET business_type=?, default_due_days=?, default_payment_terms=?, meta_json=? WHERE id=?",
            [resolved.business_type, resolved.due_days, resolved.payment_terms, json.dumps(resolved.meta_json), org_id])
    for sql, args in _org_module_statements(org_id, resolved.modules):
        uow.add(sql, args)
    uow.event("org.preset_applied", entity_type="orgs", entity_id=org_id,
              payload={"business_type": resolved.business_type, "enabled_modules": sorted(resolved.modules), "changes": changes})
    await uow.commit()
    updated = await db.one("SELECT * FROM orgs WHERE id = ? AND status = 'active'", [org_id])
    if not updated:
        raise HTTPException(status_code=404, detail="Organization not found")
    return {**updated, "enabled_modules": await list_org_modules(db, org_id), "changes": changes}


async def list_tax_rates(db: TursoPipelineClient, org_id: int) -> list[dict[str, Any]]:
    return await db.query("SELECT * FROM tax_rates WHERE org_id = ? ORDER BY is_default DESC, name", [org_id])


async def save_tax_rate(db: TursoPipelineClient, org_id: int, payload: TaxRatePayload, tax_rate_id: int | None = None) -> dict[str, Any]:
    values = [payload.name, payload.percent, int(payload.is_default)]
    uow = UnitOfWork(db, org_id)
    if payload.is_default:
        uow.add("UPDATE tax_rates SET is_default = 0 WHERE org_id = ?", [org_id])
    insert_step = None
    if tax_rate_id is None:
        insert_step = uow.add("INSERT INTO tax_rates (org_id, name, percent, is_default) VALUES (?, ?, ?, ?)", [org_id, *values])
        uow.event("tax_rate.created", entity_type="tax_rates", entity_id=Latest("tax_rates"), payload={"percent": payload.percent})
    else:
        uow.add("UPDATE tax_rates SET name=?, percent=?, is_default=? WHERE org_id=? AND id=?", [*values, org_id, tax_rate_id])
        uow.event("tax_rate.updated", entity_type="tax_rates", entity_id=tax_rate_id, payload={"percent": payload.percent})
    results = await uow.commit()
    new_id = tax_rate_id if tax_rate_id is not None else results[insert_step].last_insert_id
    return await verify_child(db, org_id, "tax_rates", int(new_id))


async def delete_tax_rate(db: TursoPipelineClient, org_id: int, tax_rate_id: int) -> None:
    await verify_child(db, org_id, "tax_rates", tax_rate_id)
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM tax_rates WHERE org_id = ? AND id = ?", [org_id, tax_rate_id])
    uow.event("tax_rate.deleted", entity_type="tax_rates", entity_id=tax_rate_id)
    await uow.commit()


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


def _shape_timesheet(row: dict[str, Any], is_admin: bool = True) -> dict[str, Any]:
    out = dict(row)
    if isinstance(out.get("meta_json"), str):
        try:
            out["meta_json"] = json.loads(out["meta_json"])
        except Exception:
            out["meta_json"] = {}

    out["cost_rate"] = from_minor(out.get("cost_rate_minor") or 0, 2)
    out["cost_overtime_rate"] = from_minor(out.get("cost_overtime_rate_minor") or 0, 2)
    out["billing_rate"] = from_minor(out.get("billing_rate_minor") or 0, 2)
    out["billing_overtime_rate"] = from_minor(out.get("billing_overtime_rate_minor") or 0, 2)
    out["cost_amount"] = from_minor(out.get("cost_amount_minor") or 0, 2)
    out["billable_amount"] = from_minor(out.get("billable_amount_minor") or 0, 2)

    if not is_admin:
        out["cost_rate"] = None
        out["cost_rate_minor"] = None
        out["cost_overtime_rate"] = None
        out["cost_overtime_rate_minor"] = None
        out["cost_amount"] = None
        out["cost_amount_minor"] = None
        out["cost_pay_type"] = None

    return out


async def resolve_timesheet_rates(
    db: TursoPipelineClient,
    org_id: int,
    employee_id: int,
    work_date: str,
    total_hours: float,
    regular_hours: float | None = None,
    overtime_hours: float | None = None,
    billing_rate_minor: int | None = None,
    billing_overtime_rate_minor: int | None = None,
    is_billable: bool = True,
    project_id: int | None = None,
    location: str = "",
) -> tuple[int, str, int, int, int, float, float, int, int]:
    emp = await verify_child(db, org_id, "employees", employee_id)
    rate_res = await resolve_worker_rate(
        db, org_id, employee_id, work_date,
        project_id=project_id, location=location, role=emp.get("role") or "",
    )
    cost_rate_minor = rate_res["rate_minor"]
    cost_ot_rate_minor = rate_res["overtime_rate_minor"]
    pay_type = (rate_res.get("pay_type") or "hourly").lower()
    threshold = float(rate_res.get("standard_hours_per_day") or 8.0)

    if cost_rate_minor > 0:
        raw_cost_rate = cost_rate_minor
        if pay_type in ("monthly_salary", "monthly_with_lop"):
            std_hours_week = float(rate_res.get("standard_hours_per_week") or 40.0)
            monthly_hours = (std_hours_week * 52.0 / 12.0) if std_hours_week > 0 else 173.33
            cost_rate_minor = max(1, int(round(cost_rate_minor / monthly_hours)))
            if cost_ot_rate_minor >= raw_cost_rate * 0.5:
                cost_ot_rate_minor = max(1, int(round(cost_ot_rate_minor / monthly_hours)))
            elif cost_ot_rate_minor <= 0:
                cost_ot_rate_minor = int(round(cost_rate_minor * 1.5))
            cost_ot_rate_minor = max(cost_ot_rate_minor, cost_rate_minor)
        elif pay_type == "annual_salary":
            std_hours_week = float(rate_res.get("standard_hours_per_week") or 40.0)
            annual_hours = (std_hours_week * 52.0) if std_hours_week > 0 else 2080.0
            cost_rate_minor = max(1, int(round(cost_rate_minor / annual_hours)))
            if cost_ot_rate_minor >= raw_cost_rate * 0.5:
                cost_ot_rate_minor = max(1, int(round(cost_ot_rate_minor / annual_hours)))
            elif cost_ot_rate_minor <= 0:
                cost_ot_rate_minor = int(round(cost_rate_minor * 1.5))
            cost_ot_rate_minor = max(cost_ot_rate_minor, cost_rate_minor)
        elif pay_type in ("daily", "shift"):
            std_hours_day = float(rate_res.get("standard_hours_per_day") or 8.0)
            std_hours_day = std_hours_day if std_hours_day > 0 else 8.0
            cost_rate_minor = max(1, int(round(cost_rate_minor / std_hours_day)))
            if cost_ot_rate_minor >= raw_cost_rate * 0.5:
                cost_ot_rate_minor = max(1, int(round(cost_ot_rate_minor / std_hours_day)))
            elif cost_ot_rate_minor <= 0:
                cost_ot_rate_minor = int(round(cost_rate_minor * 1.5))
            cost_ot_rate_minor = max(cost_ot_rate_minor, cost_rate_minor)
        elif pay_type == "hourly":
            pass

    if regular_hours is not None and overtime_hours is not None:
        reg = max(0.0, float(regular_hours))
        ot = max(0.0, float(overtime_hours))
    else:
        tot = max(0.0, float(total_hours))
        if tot > threshold:
            reg = threshold
            ot = tot - threshold
        else:
            reg = tot
            ot = 0.0

    bill_rate = int(billing_rate_minor if billing_rate_minor is not None else 0)
    if billing_overtime_rate_minor is not None:
        bill_ot_rate = int(billing_overtime_rate_minor)
    else:
        bill_ot_rate = round(bill_rate * 1.5)

    sunday_factor = _sunday_cost_factor(rate_res, work_date)
    if sunday_factor != 1.0:
        # Sunday work is costed at the Sunday multiplier instead of regular/overtime rates, as payroll pays it.
        cost_amount_minor = round((reg + ot) * cost_rate_minor * sunday_factor)
    else:
        cost_amount_minor = round(reg * cost_rate_minor + ot * cost_ot_rate_minor)
    if is_billable:
        billable_amount_minor = round(reg * bill_rate + ot * bill_ot_rate)
    else:
        billable_amount_minor = 0

    return (
        cost_rate_minor, pay_type, cost_ot_rate_minor,
        bill_rate, bill_ot_rate,
        reg, ot,
        cost_amount_minor, billable_amount_minor
    )


async def save_timesheet(
    db: TursoPipelineClient,
    org_id: int,
    user_id: int,
    payload: TimesheetPayload,
    timesheet_id: int | None = None,
    is_admin: bool = True,
) -> dict[str, Any]:
    await verify_child(db, org_id, "employees", payload.employee_id)
    if payload.project_id is not None:
        await verify_child(db, org_id, "projects", payload.project_id)
    if payload.contract_id is not None:
        await verify_child(db, org_id, "contracts", payload.contract_id)

    existing = None
    if timesheet_id is not None:
        existing = await verify_child(db, org_id, "timesheets", timesheet_id)
        if existing["status"] == "LOCKED":
            raise HTTPException(status_code=400, detail="Locked timesheets cannot be modified")
        if existing["status"] == "APPROVED" and not is_admin:
            raise HTTPException(status_code=403, detail="Approved timesheets can only be edited by administrators")

    tot_hours = float(payload.total_hours or 0.0)
    if tot_hours <= 0.0 and payload.start_time and payload.end_time:
        try:
            sh, sm = map(int, payload.start_time.split(":")[:2])
            eh, em = map(int, payload.end_time.split(":")[:2])
            diff_m = (eh * 60 + em) - (sh * 60 + sm) - int(payload.break_minutes or 0)
            if diff_m < 0:
                diff_m += 24 * 60
            tot_hours = round(diff_m / 60.0, 2)
        except Exception:
            pass

    if existing and existing["status"] in ("SUBMITTED", "APPROVED", "LOCKED") and not is_admin:
        cost_rate_m = existing["cost_rate_minor"]
        pay_type = (existing.get("cost_pay_type") or "hourly").lower()
        cost_ot_m = existing["cost_overtime_rate_minor"]
        bill_rate_m = payload.billing_rate_minor if payload.billing_rate_minor is not None else existing["billing_rate_minor"]
        bill_ot_m = payload.billing_overtime_rate_minor if payload.billing_overtime_rate_minor is not None else existing["billing_overtime_rate_minor"]
        reg = payload.regular_hours if payload.regular_hours is not None else max(0.0, min(8.0, tot_hours))
        ot = payload.overtime_hours if payload.overtime_hours is not None else max(0.0, tot_hours - reg)

        if pay_type != "hourly" and cost_rate_m > 0:
            rate_res = await resolve_worker_rate(
                db, org_id, existing["employee_id"], existing["work_date"],
                project_id=existing.get("project_id"), location=existing.get("location") or "",
            )
            if cost_rate_m == rate_res["rate_minor"] and rate_res["rate_minor"] > 0:
                raw_rate = cost_rate_m
                if pay_type in ("monthly_salary", "monthly_with_lop"):
                    std_hours_week = float(rate_res.get("standard_hours_per_week") or 40.0)
                    monthly_hours = (std_hours_week * 52.0 / 12.0) if std_hours_week > 0 else 173.33
                    cost_rate_m = max(1, int(round(cost_rate_m / monthly_hours)))
                    if cost_ot_m >= raw_rate * 0.5:
                        cost_ot_m = max(1, int(round(cost_ot_m / monthly_hours)))
                    elif cost_ot_m <= 0:
                        cost_ot_m = int(round(cost_rate_m * 1.5))
                    cost_ot_m = max(cost_ot_m, cost_rate_m)
                elif pay_type == "annual_salary":
                    std_hours_week = float(rate_res.get("standard_hours_per_week") or 40.0)
                    annual_hours = (std_hours_week * 52.0) if std_hours_week > 0 else 2080.0
                    cost_rate_m = max(1, int(round(cost_rate_m / annual_hours)))
                    if cost_ot_m >= raw_rate * 0.5:
                        cost_ot_m = max(1, int(round(cost_ot_m / annual_hours)))
                    elif cost_ot_m <= 0:
                        cost_ot_m = int(round(cost_rate_m * 1.5))
                    cost_ot_m = max(cost_ot_m, cost_rate_m)
                elif pay_type in ("daily", "shift"):
                    std_hours_day = float(rate_res.get("standard_hours_per_day") or 8.0)
                    std_hours_day = std_hours_day if std_hours_day > 0 else 8.0
                    cost_rate_m = max(1, int(round(cost_rate_m / std_hours_day)))
                    if cost_ot_m >= raw_rate * 0.5:
                        cost_ot_m = max(1, int(round(cost_ot_m / std_hours_day)))
                    elif cost_ot_m <= 0:
                        cost_ot_m = int(round(cost_rate_m * 1.5))
                    cost_ot_m = max(cost_ot_m, cost_rate_m)

        cost_amount_m = round(reg * cost_rate_m + ot * cost_ot_m)
        sunday_factor = _sunday_cost_factor(
            await resolve_worker_rate(
                db, org_id, existing["employee_id"], existing["work_date"],
                project_id=existing.get("project_id"), location=existing.get("location") or "",
            ),
            existing["work_date"],
        )
        if sunday_factor != 1.0:
            cost_amount_m = round((reg + ot) * cost_rate_m * sunday_factor)
        bill_amount_m = round(reg * bill_rate_m + ot * bill_ot_m) if payload.is_billable else 0
    else:
        (
            cost_rate_m, pay_type, cost_ot_m,
            bill_rate_m, bill_ot_m,
            reg, ot,
            cost_amount_m, bill_amount_m
        ) = await resolve_timesheet_rates(
            db, org_id, payload.employee_id, payload.work_date, tot_hours,
            payload.regular_hours, payload.overtime_hours,
            payload.billing_rate_minor, payload.billing_overtime_rate_minor,
            payload.is_billable,
            project_id=payload.project_id,
            location=payload.location,
        )
        if is_admin and payload.cost_rate_minor is not None:
            cost_rate_m = payload.cost_rate_minor
            if payload.cost_overtime_rate_minor is not None:
                cost_ot_m = payload.cost_overtime_rate_minor
            else:
                cost_ot_m = round(cost_rate_m * 1.5)
            cost_amount_m = round(reg * cost_rate_m + ot * cost_ot_m)

    meta_str = json.dumps(payload.meta_json)
    uow = UnitOfWork(db, org_id)
    if timesheet_id is None:
        step = uow.add(
            '''INSERT INTO timesheets (
                org_id, employee_id, project_id, contract_id, work_date, start_time, end_time,
                break_minutes, total_hours, regular_hours, overtime_hours,
                is_billable, billing_category, cost_rate_minor, cost_pay_type,
                cost_overtime_rate_minor, billing_rate_minor, billing_overtime_rate_minor,
                cost_amount_minor, billable_amount_minor, notes, location,
                status, meta_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?)''',
            [
                org_id, payload.employee_id, payload.project_id, payload.contract_id, payload.work_date,
                payload.start_time, payload.end_time, payload.break_minutes,
                tot_hours, reg, ot, int(payload.is_billable),
                payload.billing_category, cost_rate_m, pay_type, cost_ot_m,
                bill_rate_m, bill_ot_m, cost_amount_m, bill_amount_m,
                payload.notes, payload.location, meta_str
            ],
        )
        uow.event("timesheet.created", entity_type="timesheets", entity_id=Latest("timesheets"),
                  payload={"employee_id": payload.employee_id, "project_id": payload.project_id, "contract_id": payload.contract_id, "work_date": payload.work_date, "total_hours": tot_hours})
        results = await uow.commit()
        new_id = results[step].last_insert_id
    else:
        uow.add(
            '''UPDATE timesheets SET
                employee_id=?, project_id=?, contract_id=?, work_date=?, start_time=?, end_time=?,
                break_minutes=?, total_hours=?, regular_hours=?, overtime_hours=?,
                is_billable=?, billing_category=?, cost_rate_minor=?, cost_pay_type=?,
                cost_overtime_rate_minor=?, billing_rate_minor=?, billing_overtime_rate_minor=?,
                cost_amount_minor=?, billable_amount_minor=?, notes=?, location=?,
                meta_json=?, updated_at=(datetime('now'))
            WHERE org_id=? AND id=?''',
            [
                payload.employee_id, payload.project_id, payload.contract_id, payload.work_date,
                payload.start_time, payload.end_time, payload.break_minutes,
                tot_hours, reg, ot, int(payload.is_billable),
                payload.billing_category, cost_rate_m, pay_type, cost_ot_m,
                bill_rate_m, bill_ot_m, cost_amount_m, bill_amount_m,
                payload.notes, payload.location, meta_str,
                org_id, timesheet_id
            ],
        )
        uow.event("timesheet.updated", entity_type="timesheets", entity_id=timesheet_id,
                  payload={"employee_id": payload.employee_id, "project_id": payload.project_id, "work_date": payload.work_date, "total_hours": tot_hours})
        await uow.commit()
        new_id = timesheet_id

    row = await verify_child(db, org_id, "timesheets", int(new_id))
    return _shape_timesheet(row, is_admin=is_admin)


async def submit_timesheets(db: TursoPipelineClient, org_id: int, user_id: int, timesheet_ids: list[int]) -> int:
    count = 0
    uow = UnitOfWork(db, org_id)
    for tid in timesheet_ids:
        row = await verify_child(db, org_id, "timesheets", tid)
        if row["status"] in ("DRAFT", "REJECTED"):
            uow.add(
                '''UPDATE timesheets SET status = 'SUBMITTED', submitted_at = (datetime('now')),
                   submitted_by_user_id = ?, updated_at = (datetime('now')) WHERE org_id = ? AND id = ?''',
                [user_id, org_id, tid]
            )
            uow.event("timesheet.submitted", entity_type="timesheets", entity_id=tid)
            count += 1
    if count > 0:
        await uow.commit()
    return count


async def approve_timesheets(db: TursoPipelineClient, org_id: int, user_id: int, timesheet_ids: list[int]) -> int:
    count = 0
    uow = UnitOfWork(db, org_id)
    for tid in timesheet_ids:
        row = await verify_child(db, org_id, "timesheets", tid)
        if row["status"] == "SUBMITTED":
            uow.add(
                '''UPDATE timesheets SET status = 'APPROVED', approved_at = (datetime('now')),
                   approved_by_user_id = ?, updated_at = (datetime('now')) WHERE org_id = ? AND id = ?''',
                [user_id, org_id, tid]
            )
            uow.event("timesheet.approved", entity_type="timesheets", entity_id=tid)
            count += 1
    if count > 0:
        await uow.commit()
    return count


async def reject_timesheets(db: TursoPipelineClient, org_id: int, user_id: int, timesheet_ids: list[int], reason: str) -> int:
    if not reason.strip():
        raise HTTPException(status_code=400, detail="Rejection reason is required")
    count = 0
    uow = UnitOfWork(db, org_id)
    for tid in timesheet_ids:
        row = await verify_child(db, org_id, "timesheets", tid)
        if row["status"] == "SUBMITTED":
            uow.add(
                '''UPDATE timesheets SET status = 'REJECTED', rejection_reason = ?,
                   updated_at = (datetime('now')) WHERE org_id = ? AND id = ?''',
                [reason.strip(), org_id, tid]
            )
            uow.event("timesheet.rejected", entity_type="timesheets", entity_id=tid, payload={"reason": reason.strip()})
            count += 1
    if count > 0:
        await uow.commit()
    return count


async def lock_timesheets(db: TursoPipelineClient, org_id: int, user_id: int, timesheet_ids: list[int]) -> int:
    count = 0
    uow = UnitOfWork(db, org_id)
    for tid in timesheet_ids:
        row = await verify_child(db, org_id, "timesheets", tid)
        if row["status"] == "APPROVED":
            uow.add(
                '''UPDATE timesheets SET status = 'LOCKED', updated_at = (datetime('now')) WHERE org_id = ? AND id = ?''',
                [org_id, tid]
            )
            uow.event("timesheet.locked", entity_type="timesheets", entity_id=tid)
            count += 1
    if count > 0:
        await uow.commit()
    return count


async def delete_timesheet(db: TursoPipelineClient, org_id: int, user_id: int, timesheet_id: int, is_admin: bool = True) -> None:
    row = await verify_child(db, org_id, "timesheets", timesheet_id)
    if row["status"] in ("APPROVED", "LOCKED") and not is_admin:
        raise HTTPException(status_code=403, detail="Cannot delete approved or locked timesheets")
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM timesheets WHERE org_id = ? AND id = ?", [org_id, timesheet_id])
    uow.event("timesheet.deleted", entity_type="timesheets", entity_id=timesheet_id)
    await uow.commit()


async def list_timesheets(
    db: TursoPipelineClient,
    org_id: int,
    employee_id: int | None = None,
    project_id: int | None = None,
    start_date: str | None = None,
    end_date: str | None = None,
    status: str | None = None,
    is_admin: bool = True,
) -> list[dict[str, Any]]:
    sql = '''SELECT t.*, e.name AS employee_name, e.employee_code, e.worker_type,
             COALESCE(p.name, '') AS project_name
             FROM timesheets t
             JOIN employees e ON e.id = t.employee_id
             LEFT JOIN projects p ON p.id = t.project_id
             WHERE t.org_id = ?'''
    params: list[Any] = [org_id]
    if employee_id is not None:
        sql += " AND t.employee_id = ?"
        params.append(employee_id)
    if project_id is not None:
        sql += " AND t.project_id = ?"
        params.append(project_id)
    if start_date is not None:
        sql += " AND t.work_date >= ?"
        params.append(start_date)
    if end_date is not None:
        sql += " AND t.work_date <= ?"
        params.append(end_date)
    if status is not None:
        sql += " AND t.status = ?"
        params.append(status)

    sql += " ORDER BY t.work_date DESC, t.id DESC"
    rows = await db.query(sql, params)
    return [_shape_timesheet(r, is_admin=is_admin) for r in rows]


async def get_timesheet(db: TursoPipelineClient, org_id: int, timesheet_id: int, is_admin: bool = True) -> dict[str, Any]:
    row = await verify_child(db, org_id, "timesheets", timesheet_id)
    meta = await db.one(
        '''SELECT e.name AS employee_name, e.employee_code, e.worker_type,
           COALESCE(p.name, '') AS project_name
           FROM timesheets t
           JOIN employees e ON e.id = t.employee_id
           LEFT JOIN projects p ON p.id = t.project_id
           WHERE t.id = ? AND t.org_id = ?''',
        [timesheet_id, org_id]
    )
    full = {**row, **(meta or {})}
    return _shape_timesheet(full, is_admin=is_admin)


async def get_timesheets_summary(
    db: TursoPipelineClient,
    org_id: int,
    employee_id: int | None = None,
    project_id: int | None = None,
    start_date: str | None = None,
    end_date: str | None = None,
    is_admin: bool = True,
) -> dict[str, Any]:
    sql = "SELECT * FROM timesheets WHERE org_id = ?"
    params: list[Any] = [org_id]
    if employee_id is not None:
        sql += " AND employee_id = ?"
        params.append(employee_id)
    if project_id is not None:
        sql += " AND project_id = ?"
        params.append(project_id)
    if start_date is not None:
        sql += " AND work_date >= ?"
        params.append(start_date)
    if end_date is not None:
        sql += " AND work_date <= ?"
        params.append(end_date)

    rows = await db.query(sql, params)
    total_hours = sum(float(r.get("total_hours") or 0) for r in rows)
    regular_hours = sum(float(r.get("regular_hours") or 0) for r in rows)
    overtime_hours = sum(float(r.get("overtime_hours") or 0) for r in rows)
    billable_hours = sum(float(r.get("total_hours") or 0) for r in rows if r.get("is_billable"))
    non_billable_hours = total_hours - billable_hours

    billable_amount_minor = sum(int(r.get("billable_amount_minor") or 0) for r in rows)
    cost_amount_minor = sum(int(r.get("cost_amount_minor") or 0) for r in rows)

    status_counts: dict[str, int] = {}
    for r in rows:
        st = str(r.get("status") or "DRAFT")
        status_counts[st] = status_counts.get(st, 0) + 1

    return {
        "entries_count": len(rows),
        "total_hours": round(total_hours, 2),
        "regular_hours": round(regular_hours, 2),
        "overtime_hours": round(overtime_hours, 2),
        "billable_hours": round(billable_hours, 2),
        "non_billable_hours": round(non_billable_hours, 2),
        "billable_amount": from_minor(billable_amount_minor, 2),
        "billable_amount_minor": billable_amount_minor,
        "cost_amount": from_minor(cost_amount_minor, 2) if is_admin else None,
        "cost_amount_minor": cost_amount_minor if is_admin else None,
        "status_breakdown": status_counts,
    }


# ─────────────────────────────────────────────────────────────
# Contracts & Contract Billing Engine (Phase 3)
# ─────────────────────────────────────────────────────────────

def _shape_contract(row: dict[str, Any], approved_change_orders_minor: int = 0) -> dict[str, Any]:
    currency = normalize_currency(row.get("currency") or DEFAULT_CURRENCY) or DEFAULT_CURRENCY
    exp = currency_exponent(currency)
    orig_minor = int(row.get("original_value_minor") or 0)
    revised_minor = orig_minor + approved_change_orders_minor
    meta = row.get("meta_json") or "{}"
    if isinstance(meta, str):
        try:
            meta = json.loads(meta)
        except Exception:
            meta = {}
    return {
        "id": row["id"],
        "org_id": row["org_id"],
        "project_id": row["project_id"],
        "client_id": row.get("client_id"),
        "contract_number": row.get("contract_number") or "",
        "title": row.get("title") or "",
        "contract_type": row.get("contract_type") or "CLIENT",
        "billing_model": row.get("billing_model") or "FIXED_PRICE",
        "original_value_minor": orig_minor,
        "original_value": from_minor(orig_minor, exp),
        "revised_value_minor": revised_minor,
        "revised_value": from_minor(revised_minor, exp),
        "approved_change_orders_minor": approved_change_orders_minor,
        "approved_change_orders": from_minor(approved_change_orders_minor, exp),
        "currency": currency,
        "retention_percent": float(row.get("retention_percent") or 0.0),
        "status": row.get("status") or "ACTIVE",
        "start_date": str(row.get("start_date") or ""),
        "end_date": str(row.get("end_date")) if row.get("end_date") else None,
        "payment_terms": row.get("payment_terms") or "",
        "billing_frequency": row.get("billing_frequency") or "MONTHLY",
        "notes": row.get("notes") or "",
        "meta_json": meta,
        "created_at": str(row.get("created_at") or ""),
        "updated_at": str(row.get("updated_at") or ""),
    }


def _shape_contract_item(row: dict[str, Any], currency: str = DEFAULT_CURRENCY) -> dict[str, Any]:
    exp = currency_exponent(normalize_currency(currency) or DEFAULT_CURRENCY)
    rate_m = int(row.get("unit_rate_minor") or 0)
    total_m = int(row.get("total_amount_minor") or 0)
    billed_m = int(row.get("billed_amount_minor") or 0)
    return {
        "id": row["id"],
        "org_id": row["org_id"],
        "contract_id": row["contract_id"],
        "item_number": row.get("item_number") or "",
        "description": row.get("description") or "",
        "item_type": row.get("item_type") or "FIXED",
        "unit_of_measure": row.get("unit_of_measure") or "UNITS",
        "quantity": float(row.get("quantity") or 1.0),
        "unit_rate_minor": rate_m,
        "unit_rate": from_minor(rate_m, exp),
        "total_amount_minor": total_m,
        "total_amount": from_minor(total_m, exp),
        "progress_percent": float(row.get("progress_percent") or 0.0),
        "billed_amount_minor": billed_m,
        "billed_amount": from_minor(billed_m, exp),
        "retention_applicable": bool(row.get("retention_applicable", 1)),
        "status": row.get("status") or "PENDING",
        "sort_order": int(row.get("sort_order") or 0),
        "created_at": str(row.get("created_at") or ""),
    }


def _shape_change_order(row: dict[str, Any], currency: str = DEFAULT_CURRENCY) -> dict[str, Any]:
    exp = currency_exponent(normalize_currency(currency) or DEFAULT_CURRENCY)
    amt_m = int(row.get("amount_minor") or 0)
    meta = row.get("meta_json") or "{}"
    if isinstance(meta, str):
        try:
            meta = json.loads(meta)
        except Exception:
            meta = {}
    return {
        "id": row["id"],
        "org_id": row["org_id"],
        "contract_id": row["contract_id"],
        "change_order_number": row.get("change_order_number") or "",
        "title": row.get("title") or "",
        "description": row.get("description") or "",
        "amount_minor": amt_m,
        "amount": from_minor(amt_m, exp),
        "time_extension_days": int(row.get("time_extension_days") or 0),
        "status": row.get("status") or "DRAFT",
        "requested_date": str(row.get("requested_date")) if row.get("requested_date") else None,
        "approved_date": str(row.get("approved_date")) if row.get("approved_date") else None,
        "approved_by_user_id": row.get("approved_by_user_id"),
        "effective_date": str(row.get("effective_date")) if row.get("effective_date") else None,
        "meta_json": meta,
        "created_at": str(row.get("created_at") or ""),
        "updated_at": str(row.get("updated_at") or ""),
    }


async def save_contract(
    db: TursoPipelineClient,
    org_id: int,
    payload: ContractPayload,
    contract_id: int | None = None,
) -> dict[str, Any]:
    project = await verify_child(db, org_id, "projects", payload.project_id)
    client_id = payload.client_id or project.get("client_id")
    if client_id is not None:
        await verify_child(db, org_id, "clients", client_id)

    contract_num = payload.contract_number.strip()
    dup_sql = "SELECT id FROM contracts WHERE org_id = ? AND contract_number = ? COLLATE NOCASE"
    dup_args: list[Any] = [org_id, contract_num]
    if contract_id is not None:
        dup_sql += " AND id != ?"
        dup_args.append(contract_id)
    existing_dup = await db.one(dup_sql, dup_args)
    if existing_dup:
        raise HTTPException(status_code=400, detail=f"Contract number '{contract_num}' already exists")

    currency = normalize_currency(payload.currency) or DEFAULT_CURRENCY
    meta_str = json.dumps(payload.meta_json)
    uow = UnitOfWork(db, org_id)

    if contract_id is None:
        step = uow.add(
            '''INSERT INTO contracts (
                org_id, project_id, client_id, contract_number, title,
                contract_type, billing_model, original_value_minor, revised_value_minor,
                currency, retention_percent, status, start_date, end_date,
                payment_terms, billing_frequency, notes, meta_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
            [
                org_id, payload.project_id, client_id, contract_num, payload.title,
                payload.contract_type, payload.billing_model, payload.original_value_minor, payload.original_value_minor,
                currency, payload.retention_percent, payload.status, payload.start_date, payload.end_date,
                payload.payment_terms, payload.billing_frequency, payload.notes, meta_str,
            ]
        )
        uow.event("contract.created", entity_type="contracts", entity_id=Latest("contracts"),
                  payload={"project_id": payload.project_id, "contract_number": contract_num, "billing_model": payload.billing_model})
        results = await uow.commit()
        contract_id = results[step].last_insert_id
    else:
        await verify_child(db, org_id, "contracts", contract_id)
        co_row = await db.one(
            "SELECT COALESCE(SUM(amount_minor), 0) as co_sum FROM contract_change_orders WHERE org_id = ? AND contract_id = ? AND status = 'APPROVED'",
            [org_id, contract_id]
        )
        co_sum = int(co_row["co_sum"]) if co_row else 0
        revised_m = payload.original_value_minor + co_sum

        uow.add(
            '''UPDATE contracts SET
                project_id=?, client_id=?, contract_number=?, title=?,
                contract_type=?, billing_model=?, original_value_minor=?, revised_value_minor=?,
                currency=?, retention_percent=?, status=?, start_date=?, end_date=?,
                payment_terms=?, billing_frequency=?, notes=?, meta_json=?, updated_at=(datetime('now'))
            WHERE org_id=? AND id=?''',
            [
                payload.project_id, client_id, contract_num, payload.title,
                payload.contract_type, payload.billing_model, payload.original_value_minor, revised_m,
                currency, payload.retention_percent, payload.status, payload.start_date, payload.end_date,
                payload.payment_terms, payload.billing_frequency, payload.notes, meta_str,
                org_id, contract_id,
            ]
        )
        uow.event("contract.updated", entity_type="contracts", entity_id=contract_id,
                  payload={"project_id": payload.project_id, "contract_number": contract_num, "billing_model": payload.billing_model})
        await uow.commit()

    return await get_contract(db, org_id, contract_id)


async def delete_contract(db: TursoPipelineClient, org_id: int, contract_id: int) -> None:
    await verify_child(db, org_id, "contracts", contract_id)
    active_inv = await db.one(
        "SELECT COUNT(*) as cnt FROM documents WHERE org_id = ? AND contract_id = ? AND status != 'void'",
        [org_id, contract_id]
    )
    if active_inv and int(active_inv["cnt"]) > 0:
        raise HTTPException(status_code=409, detail="Cannot delete contract with active billed invoices")

    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM contract_items WHERE org_id = ? AND contract_id = ?", [org_id, contract_id])
    uow.add("DELETE FROM contract_change_orders WHERE org_id = ? AND contract_id = ?", [org_id, contract_id])
    uow.add("DELETE FROM contracts WHERE org_id = ? AND id = ?", [org_id, contract_id])
    uow.event("contract.deleted", entity_type="contracts", entity_id=contract_id)
    await uow.commit()


async def list_contracts(
    db: TursoPipelineClient,
    org_id: int,
    project_id: int | None = None,
    status: str | None = None,
) -> list[dict[str, Any]]:
    sql = '''
        SELECT c.*,
            (SELECT COALESCE(SUM(amount_minor), 0) FROM contract_change_orders WHERE contract_id = c.id AND status = 'APPROVED') as approved_co_minor,
            p.name as project_name,
            cl.name as client_name
        FROM contracts c
        JOIN projects p ON p.id = c.project_id
        LEFT JOIN clients cl ON cl.id = c.client_id
        WHERE c.org_id = ?
    '''
    params: list[Any] = [org_id]
    if project_id is not None:
        sql += " AND c.project_id = ?"
        params.append(project_id)
    if status is not None:
        sql += " AND c.status = ?"
        params.append(status)
    sql += " ORDER BY c.created_at DESC, c.id DESC"

    rows = await db.query(sql, params)
    out = []
    for r in rows:
        co_m = int(r.get("approved_co_minor") or 0)
        item = _shape_contract(r, approved_change_orders_minor=co_m)
        item["project_name"] = r.get("project_name") or ""
        item["client_name"] = r.get("client_name") or ""
        out.append(item)
    return out


async def get_contract(db: TursoPipelineClient, org_id: int, contract_id: int) -> dict[str, Any]:
    row = await db.one(
        '''SELECT c.*,
            (SELECT COALESCE(SUM(amount_minor), 0) FROM contract_change_orders WHERE contract_id = c.id AND status = 'APPROVED') as approved_co_minor,
            p.name as project_name,
            cl.name as client_name
        FROM contracts c
        JOIN projects p ON p.id = c.project_id
        LEFT JOIN clients cl ON cl.id = c.client_id
        WHERE c.org_id = ? AND c.id = ?''',
        [org_id, contract_id]
    )
    if not row:
        raise HTTPException(status_code=404, detail="Contract not found")
    co_m = int(row.get("approved_co_minor") or 0)
    data = _shape_contract(row, approved_change_orders_minor=co_m)
    data["project_name"] = row.get("project_name") or ""
    data["client_name"] = row.get("client_name") or ""
    return data


async def save_contract_item(
    db: TursoPipelineClient,
    org_id: int,
    contract_id: int,
    payload: ContractItemPayload,
    item_id: int | None = None,
) -> dict[str, Any]:
    contract = await verify_child(db, org_id, "contracts", contract_id)
    total_m = payload.total_amount_minor
    if total_m is None:
        total_m = int(round(payload.quantity * payload.unit_rate_minor))

    uow = UnitOfWork(db, org_id)
    if item_id is None:
        step = uow.add(
            '''INSERT INTO contract_items (
                org_id, contract_id, item_number, description, item_type,
                unit_of_measure, quantity, unit_rate_minor, total_amount_minor,
                progress_percent, billed_amount_minor, retention_applicable,
                status, sort_order
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)''',
            [
                org_id, contract_id, payload.item_number, payload.description,
                payload.item_type, payload.unit_of_measure, payload.quantity,
                payload.unit_rate_minor, total_m, payload.progress_percent,
                int(payload.retention_applicable), payload.status, payload.sort_order,
            ]
        )
        uow.event("contract_item.created", entity_type="contract_items", entity_id=Latest("contract_items"),
                  payload={"contract_id": contract_id, "item_number": payload.item_number})
        results = await uow.commit()
        item_id = results[step].last_insert_id
    else:
        await verify_child(db, org_id, "contract_items", item_id)
        uow.add(
            '''UPDATE contract_items SET
                item_number=?, description=?, item_type=?, unit_of_measure=?,
                quantity=?, unit_rate_minor=?, total_amount_minor=?,
                progress_percent=?, retention_applicable=?, status=?, sort_order=?
            WHERE org_id=? AND id=?''',
            [
                payload.item_number, payload.description, payload.item_type,
                payload.unit_of_measure, payload.quantity, payload.unit_rate_minor,
                total_m, payload.progress_percent, int(payload.retention_applicable),
                payload.status, payload.sort_order, org_id, item_id,
            ]
        )
        uow.event("contract_item.updated", entity_type="contract_items", entity_id=item_id,
                  payload={"contract_id": contract_id, "item_number": payload.item_number})
        await uow.commit()

    row = await verify_child(db, org_id, "contract_items", item_id)
    return _shape_contract_item(row, contract.get("currency") or DEFAULT_CURRENCY)


async def delete_contract_item(db: TursoPipelineClient, org_id: int, item_id: int) -> None:
    item = await verify_child(db, org_id, "contract_items", item_id)
    if int(item.get("billed_amount_minor") or 0) > 0:
        raise HTTPException(status_code=409, detail="Cannot delete contract item that has already been billed")

    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM contract_items WHERE org_id = ? AND id = ?", [org_id, item_id])
    uow.event("contract_item.deleted", entity_type="contract_items", entity_id=item_id)
    await uow.commit()


async def list_contract_items(db: TursoPipelineClient, org_id: int, contract_id: int) -> list[dict[str, Any]]:
    contract = await verify_child(db, org_id, "contracts", contract_id)
    rows = await db.query(
        "SELECT * FROM contract_items WHERE org_id = ? AND contract_id = ? ORDER BY sort_order ASC, id ASC",
        [org_id, contract_id]
    )
    curr = contract.get("currency") or DEFAULT_CURRENCY
    return [_shape_contract_item(r, curr) for r in rows]


async def save_change_order(
    db: TursoPipelineClient,
    org_id: int,
    contract_id: int,
    payload: ChangeOrderPayload,
    change_order_id: int | None = None,
) -> dict[str, Any]:
    contract = await verify_child(db, org_id, "contracts", contract_id)
    co_num = payload.change_order_number.strip()
    dup_sql = "SELECT id FROM contract_change_orders WHERE org_id = ? AND contract_id = ? AND change_order_number = ? COLLATE NOCASE"
    dup_args: list[Any] = [org_id, contract_id, co_num]
    if change_order_id is not None:
        dup_sql += " AND id != ?"
        dup_args.append(change_order_id)
    existing_dup = await db.one(dup_sql, dup_args)
    if existing_dup:
        raise HTTPException(status_code=400, detail=f"Change order number '{co_num}' already exists on this contract")

    meta_str = json.dumps(payload.meta_json)
    uow = UnitOfWork(db, org_id)

    if change_order_id is None:
        step = uow.add(
            '''INSERT INTO contract_change_orders (
                org_id, contract_id, change_order_number, title, description,
                amount_minor, time_extension_days, status, requested_date,
                effective_date, meta_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
            [
                org_id, contract_id, co_num, payload.title, payload.description,
                payload.amount_minor, payload.time_extension_days, payload.status,
                payload.requested_date, payload.effective_date, meta_str,
            ]
        )
        uow.event("change_order.created", entity_type="contract_change_orders", entity_id=Latest("contract_change_orders"),
                  payload={"contract_id": contract_id, "change_order_number": co_num, "amount_minor": payload.amount_minor})
        results = await uow.commit()
        change_order_id = results[step].last_insert_id
    else:
        existing = await verify_child(db, org_id, "contract_change_orders", change_order_id)
        if existing["status"] in ("APPROVED", "CANCELLED"):
            raise HTTPException(status_code=400, detail=f"Change order with status {existing['status']} cannot be modified directly")

        uow.add(
            '''UPDATE contract_change_orders SET
                change_order_number=?, title=?, description=?, amount_minor=?,
                time_extension_days=?, status=?, requested_date=?, effective_date=?,
                meta_json=?, updated_at=(datetime('now'))
            WHERE org_id=? AND id=?''',
            [
                co_num, payload.title, payload.description, payload.amount_minor,
                payload.time_extension_days, payload.status, payload.requested_date,
                payload.effective_date, meta_str, org_id, change_order_id,
            ]
        )
        uow.event("change_order.updated", entity_type="contract_change_orders", entity_id=change_order_id,
                  payload={"contract_id": contract_id, "change_order_number": co_num, "amount_minor": payload.amount_minor})
        await uow.commit()

    row = await verify_child(db, org_id, "contract_change_orders", change_order_id)
    return _shape_change_order(row, contract.get("currency") or DEFAULT_CURRENCY)


async def update_change_order_status(
    db: TursoPipelineClient,
    org_id: int,
    change_order_id: int,
    new_status: str,
    user_id: int | None = None,
) -> dict[str, Any]:
    co = await verify_child(db, org_id, "contract_change_orders", change_order_id)
    contract_id = int(co["contract_id"])
    contract = await verify_child(db, org_id, "contracts", contract_id)

    curr_status = co["status"]
    if curr_status == new_status:
        return _shape_change_order(co, contract.get("currency") or DEFAULT_CURRENCY)

    valid_transitions = {
        "DRAFT": {"SUBMITTED", "APPROVED", "CANCELLED"},
        "SUBMITTED": {"APPROVED", "REJECTED", "CANCELLED"},
        "REJECTED": {"DRAFT", "CANCELLED"},
        "APPROVED": {"CANCELLED"},
        "CANCELLED": set(),
    }
    if new_status not in valid_transitions.get(curr_status, set()):
        raise HTTPException(status_code=400, detail=f"Cannot transition change order from {curr_status} to {new_status}")

    today_str = datetime.now(UTC).date().isoformat()
    uow = UnitOfWork(db, org_id)

    if new_status == "APPROVED":
        uow.add(
            "UPDATE contract_change_orders SET status = 'APPROVED', approved_date = ?, approved_by_user_id = ?, updated_at = (datetime('now')) WHERE org_id = ? AND id = ?",
            [today_str, user_id or current_actor().user_id, org_id, change_order_id]
        )
        event_name = "change_order.approved"
    elif new_status == "REJECTED":
        uow.add("UPDATE contract_change_orders SET status = 'REJECTED', updated_at = (datetime('now')) WHERE org_id = ? AND id = ?", [org_id, change_order_id])
        event_name = "change_order.rejected"
    elif new_status == "CANCELLED":
        uow.add("UPDATE contract_change_orders SET status = 'CANCELLED', updated_at = (datetime('now')) WHERE org_id = ? AND id = ?", [org_id, change_order_id])
        event_name = "change_order.cancelled"
    else:
        uow.add("UPDATE contract_change_orders SET status = ?, updated_at = (datetime('now')) WHERE org_id = ? AND id = ?", [new_status, org_id, change_order_id])
        event_name = "change_order.updated"

    uow.add(
        '''UPDATE contracts SET
            revised_value_minor = original_value_minor + (
                SELECT COALESCE(SUM(amount_minor), 0) FROM contract_change_orders
                WHERE contract_id = ? AND (
                    (id != ? AND status = 'APPROVED') OR
                    (id = ? AND ? = 'APPROVED')
                )
            ),
            updated_at = (datetime('now'))
        WHERE org_id = ? AND id = ?''',
        [contract_id, change_order_id, change_order_id, new_status, org_id, contract_id]
    )

    uow.event(event_name, entity_type="contract_change_orders", entity_id=change_order_id, payload={"contract_id": contract_id, "new_status": new_status})
    await uow.commit()

    updated_co = await verify_child(db, org_id, "contract_change_orders", change_order_id)
    return _shape_change_order(updated_co, contract.get("currency") or DEFAULT_CURRENCY)


async def delete_change_order(db: TursoPipelineClient, org_id: int, change_order_id: int) -> None:
    co = await verify_child(db, org_id, "contract_change_orders", change_order_id)
    if co["status"] == "APPROVED":
        raise HTTPException(status_code=400, detail="Approved change orders cannot be deleted. Transition to CANCELLED instead.")
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM contract_change_orders WHERE org_id = ? AND id = ?", [org_id, change_order_id])
    uow.event("change_order.deleted", entity_type="contract_change_orders", entity_id=change_order_id)
    await uow.commit()


async def list_change_orders(db: TursoPipelineClient, org_id: int, contract_id: int) -> list[dict[str, Any]]:
    contract = await verify_child(db, org_id, "contracts", contract_id)
    rows = await db.query(
        "SELECT * FROM contract_change_orders WHERE org_id = ? AND contract_id = ? ORDER BY id DESC",
        [org_id, contract_id]
    )
    curr = contract.get("currency") or DEFAULT_CURRENCY
    return [_shape_change_order(r, curr) for r in rows]


async def get_unbilled_work(db: TursoPipelineClient, org_id: int, contract_id: int) -> dict[str, Any]:
    contract = await get_contract(db, org_id, contract_id)
    project_id = contract["project_id"]
    curr = contract["currency"]
    exp = currency_exponent(curr)

    ts_rows = await db.query(
        '''SELECT t.*, e.name as employee_name
        FROM timesheets t
        JOIN employees e ON e.id = t.employee_id
        WHERE t.org_id = ? AND (t.contract_id = ? OR (t.contract_id IS NULL AND t.project_id = ?))
          AND t.status = 'APPROVED' AND t.invoice_id IS NULL AND t.is_billable = 1
        ORDER BY t.work_date ASC''',
        [org_id, contract_id, project_id]
    )
    shaped_ts = []
    for r in ts_rows:
        item = _shape_timesheet(r, is_admin=True)
        item["employee_name"] = r.get("employee_name") or ""
        shaped_ts.append(item)

    ms_rows = await db.query(
        '''SELECT m.* FROM project_milestones m
        WHERE m.project_id = ? AND (m.contract_id = ? OR m.contract_id IS NULL)
          AND m.status != 'Billed' AND m.invoice_id IS NULL
        ORDER BY m.id ASC''',
        [project_id, contract_id]
    )
    shaped_ms = []
    for m in ms_rows:
        amt_m = int(m.get("amount_minor") or 0)
        shaped_ms.append({
            "id": m["id"],
            "title": m.get("title") or "",
            "billing_percentage": float(m.get("billing_percentage") or 0.0),
            "amount_minor": amt_m,
            "amount": from_minor(amt_m, exp),
            "status": m.get("status") or "Pending",
        })

    ci_rows = await db.query(
        "SELECT * FROM contract_items WHERE org_id = ? AND contract_id = ? AND progress_percent > 0 ORDER BY sort_order ASC, id ASC",
        [org_id, contract_id]
    )
    shaped_ci = []
    for ci in ci_rows:
        tot_m = int(ci.get("total_amount_minor") or 0)
        billed_m = int(ci.get("billed_amount_minor") or 0)
        prog = float(ci.get("progress_percent") or 0.0)
        earned_m = int(round(tot_m * prog / 100.0))
        available_m = max(0, earned_m - billed_m)
        if available_m > 0:
            item = _shape_contract_item(ci, curr)
            item["available_billable_minor"] = available_m
            item["available_billable"] = from_minor(available_m, exp)
            shaped_ci.append(item)

    return {
        "contract": contract,
        "unbilled_timesheets": shaped_ts,
        "unbilled_milestones": shaped_ms,
        "unbilled_sov_items": shaped_ci,
    }


async def generate_contract_invoice(
    db: TursoPipelineClient,
    org_id: int,
    user_id: int,
    payload: GenerateContractInvoicePayload,
) -> dict[str, Any]:
    contract = await get_contract(db, org_id, payload.contract_id)
    project_id = int(contract["project_id"])
    client_id = contract.get("client_id")
    curr = contract.get("currency") or DEFAULT_CURRENCY
    exp = currency_exponent(curr)

    client = None
    if client_id:
        client = await verify_child(db, org_id, "clients", client_id)

    # 1. DUPLICATE BILLING PREVENTION
    if payload.timesheet_ids:
        placeholders = ",".join("?" for _ in payload.timesheet_ids)
        billed_ts = await db.query(
            f"SELECT source_id FROM invoice_line_sources WHERE org_id = ? AND source_type = 'timesheet' AND source_id IN ({placeholders})",
            [org_id, *payload.timesheet_ids]
        )
        if billed_ts:
            ids = [str(r["source_id"]) for r in billed_ts]
            raise HTTPException(status_code=409, detail=f"Timesheet(s) {', '.join(ids)} already invoiced")

    if payload.milestone_ids:
        placeholders = ",".join("?" for _ in payload.milestone_ids)
        billed_ms = await db.query(
            f"SELECT source_id FROM invoice_line_sources WHERE org_id = ? AND source_type = 'milestone' AND source_id IN ({placeholders})",
            [org_id, *payload.milestone_ids]
        )
        if billed_ms:
            ids = [str(r["source_id"]) for r in billed_ms]
            raise HTTPException(status_code=409, detail=f"Milestone(s) {', '.join(ids)} already invoiced")

    # 2. Build line items
    items: list[dict[str, Any]] = []
    source_records: list[tuple[str, int, int]] = []
    subtotal_minor = 0

    if payload.timesheet_ids:
        placeholders = ",".join("?" for _ in payload.timesheet_ids)
        ts_rows = await db.query(
            f'''SELECT t.*, e.name as employee_name FROM timesheets t
            JOIN employees e ON e.id = t.employee_id
            WHERE t.org_id = ? AND t.id IN ({placeholders})''',
            [org_id, *payload.timesheet_ids]
        )
        for ts in ts_rows:
            hours = float(ts.get("total_hours") or 0)
            rate_m = int(ts.get("billing_rate_minor") or 0)
            bill_amt_m = int(ts.get("billable_amount_minor") or 0)
            rate_dec = from_minor(rate_m, exp)
            desc = f"Labor: {ts['employee_name']} - {ts['work_date']} ({hours:g} hrs @ {curr}{rate_dec:.2f})"
            items.append({
                "description": desc,
                "quantity": hours,
                "unitPrice": rate_dec,
                "type": "standard",
                "source_type": "timesheet",
                "source_id": ts["id"],
            })
            source_records.append(("timesheet", ts["id"], bill_amt_m))
            subtotal_minor += bill_amt_m

    if payload.milestone_ids:
        placeholders = ",".join("?" for _ in payload.milestone_ids)
        ms_rows = await db.query(
            f"SELECT * FROM project_milestones WHERE project_id = ? AND id IN ({placeholders})",
            [project_id, *payload.milestone_ids]
        )
        for ms in ms_rows:
            amt_m = int(ms.get("amount_minor") or 0)
            amt_dec = from_minor(amt_m, exp)
            items.append({
                "description": f"Milestone: {ms['title']}",
                "quantity": 1.0,
                "unitPrice": amt_dec,
                "type": "standard",
                "source_type": "milestone",
                "source_id": ms["id"],
            })
            source_records.append(("milestone", ms["id"], amt_m))
            subtotal_minor += amt_m

    if payload.contract_item_ids:
        placeholders = ",".join("?" for _ in payload.contract_item_ids)
        ci_rows = await db.query(
            f"SELECT * FROM contract_items WHERE org_id = ? AND contract_id = ? AND id IN ({placeholders})",
            [org_id, payload.contract_id, *payload.contract_item_ids]
        )
        for ci in ci_rows:
            ci_id = ci["id"]
            tot_m = int(ci.get("total_amount_minor") or 0)
            billed_m = int(ci.get("billed_amount_minor") or 0)
            prog_override = payload.item_progress_percentages.get(str(ci_id)) or payload.item_progress_percentages.get(ci_id)
            current_prog = float(prog_override) if prog_override is not None else float(ci.get("progress_percent") or 0.0)
            earned_m = int(round(tot_m * current_prog / 100.0))
            bill_m = max(0, earned_m - billed_m)
            if bill_m > 0:
                bill_dec = from_minor(bill_m, exp)
                desc = f"Progress: {ci['item_number']} {ci['description']} (Progress: {current_prog:g}%)".strip()
                items.append({
                    "description": desc,
                    "quantity": 1.0,
                    "unitPrice": bill_dec,
                    "type": "standard",
                    "source_type": "sov_item",
                    "source_id": ci_id,
                })
                source_records.append(("sov_item", ci_id, bill_m))
                subtotal_minor += bill_m

    if not items:
        raise HTTPException(status_code=400, detail="No billable items selected to generate invoice")

    ret_pct = float(contract["retention_percent"]) if payload.apply_retention else 0.0
    ret_amt_minor = int(round(subtotal_minor * ret_pct / 100.0))
    total_minor = subtotal_minor
    total_dec = from_minor(total_minor, exp)
    ret_amt_dec = from_minor(ret_amt_minor, exp)
    balance_due_minor = total_minor - ret_amt_minor
    balance_due_dec = from_minor(balance_due_minor, exp)

    issue_date = payload.issue_date or datetime.now(UTC).date().isoformat()
    due_date = payload.due_date or issue_date
    ref = await _claim_reference(db, org_id, "invoice", "")
    items_json = json.dumps(items)

    recipient = client.get("name") or contract.get("client_name") or "" if client else (contract.get("client_name") or "")
    client_email = client.get("email") or "" if client else ""
    client_address = client.get("address") or "" if client else ""

    uow = UnitOfWork(db, org_id)
    step = uow.add(
        '''INSERT INTO documents (
            org_id, client_id, project_id, contract_id, kind, reference, recipient,
            client_email, client_address, status, issue_date, due_date, notes,
            items_json, total, total_minor, balance_due, balance_due_minor,
            retention_percent, retention_amount, retention_amount_minor, retention_status,
            currency, created_by_user_id
        ) VALUES (?, ?, ?, ?, 'invoice', ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'held', ?, ?)''',
        [
            org_id, client_id, project_id, payload.contract_id, ref, recipient,
            client_email, client_address, issue_date, due_date, payload.notes,
            items_json, total_dec, total_minor, balance_due_dec, balance_due_minor,
            ret_pct, ret_amt_dec, ret_amt_minor,
            curr, user_id,
        ]
    )

    for idx, (src_type, src_id, amt_m) in enumerate(source_records):
        uow.add(
            '''INSERT INTO invoice_line_sources (
                org_id, invoice_id, line_index, source_type, source_id, amount_minor
            ) VALUES (?, (SELECT id FROM documents WHERE org_id = ? AND reference = ?), ?, ?, ?, ?)''',
            [org_id, org_id, ref, idx, src_type, src_id, amt_m]
        )

    if payload.timesheet_ids:
        placeholders = ",".join("?" for _ in payload.timesheet_ids)
        uow.add(
            f'''UPDATE timesheets SET
                status = 'LOCKED',
                invoice_id = (SELECT id FROM documents WHERE org_id = ? AND reference = ?),
                billed_at = (datetime('now')),
                updated_at = (datetime('now'))
            WHERE org_id = ? AND id IN ({placeholders})''',
            [org_id, ref, org_id, *payload.timesheet_ids]
        )

    if payload.milestone_ids:
        placeholders = ",".join("?" for _ in payload.milestone_ids)
        uow.add(
            f'''UPDATE project_milestones SET
                status = 'Billed',
                invoice_id = (SELECT id FROM documents WHERE org_id = ? AND reference = ?)
            WHERE project_id = ? AND id IN ({placeholders})''',
            [org_id, ref, project_id, *payload.milestone_ids]
        )

    for ci_id in payload.contract_item_ids:
        prog_override = payload.item_progress_percentages.get(str(ci_id)) or payload.item_progress_percentages.get(ci_id)
        current_prog = float(prog_override) if prog_override is not None else None
        ci_amt_m = next((amt_m for (st, sid, amt_m) in source_records if st == "sov_item" and sid == ci_id), 0)
        if current_prog is not None:
            uow.add(
                '''UPDATE contract_items SET
                    billed_amount_minor = billed_amount_minor + ?,
                    progress_percent = ?,
                    status = CASE WHEN billed_amount_minor + ? >= total_amount_minor THEN 'BILLED' ELSE 'IN_PROGRESS' END
                WHERE org_id = ? AND id = ?''',
                [ci_amt_m, current_prog, ci_amt_m, org_id, ci_id]
            )
        else:
            uow.add(
                '''UPDATE contract_items SET
                    billed_amount_minor = billed_amount_minor + ?,
                    status = CASE WHEN billed_amount_minor + ? >= total_amount_minor THEN 'BILLED' ELSE 'IN_PROGRESS' END
                WHERE org_id = ? AND id = ?''',
                [ci_amt_m, ci_amt_m, org_id, ci_id]
            )

    uow.event("invoice.contract_billed", entity_type="documents", entity_id=Latest("documents"),
              payload={"contract_id": payload.contract_id, "reference": ref, "total_minor": total_minor, "items_count": len(items)})
    uow.event("document.created", entity_type="documents", entity_id=Latest("documents"),
              payload={"kind": "invoice", "reference": ref, "total": total_dec})

    results = await uow.commit()
    invoice_id = results[step].last_insert_id

    return await verify_child(db, org_id, "documents", int(invoice_id))


# ─────────────────────────────────────────────────────────────
# Subcontractor Cumulative Payment Applications
# ─────────────────────────────────────────────────────────────

def _shape_payment_application(row: dict[str, Any]) -> dict[str, Any]:
    meta = json.loads(row.get("meta_json") or "{}") if isinstance(row.get("meta_json"), str) else (row.get("meta_json") or {})
    lines = meta.get("lines", [])
    exp = currency_exponent(row.get("currency") or "AED")
    return {
        "id": int(row["id"]),
        "org_id": int(row["org_id"]),
        "project_id": int(row["project_id"]),
        "contract_id": int(row["contract_id"]) if row.get("contract_id") is not None else None,
        "application_number": int(row["application_number"]),
        "reference": str(row["reference"]),
        "issue_date": str(row["issue_date"]),
        "subject": str(row.get("subject") or ""),
        "attention": str(row.get("attention") or ""),
        "client_name": str(row.get("client_name") or ""),
        "client_address": str(row.get("client_address") or ""),
        "project_name": str(row.get("project_name") or ""),
        "retention_percent": float(row.get("retention_percent") or 10.0),
        "tax_percent": float(row.get("tax_percent") or 5.0),
        "contract_total_minor": int(row.get("contract_total_minor") or 0),
        "contract_total": from_minor(int(row.get("contract_total_minor") or 0), exp),
        "previous_work_minor": int(row.get("previous_work_minor") or 0),
        "previous_work": from_minor(int(row.get("previous_work_minor") or 0), exp),
        "current_work_minor": int(row.get("current_work_minor") or 0),
        "current_work": from_minor(int(row.get("current_work_minor") or 0), exp),
        "cumulative_work_minor": int(row.get("cumulative_work_minor") or 0),
        "cumulative_work": from_minor(int(row.get("cumulative_work_minor") or 0), exp),
        "retention_amount_minor": int(row.get("retention_amount_minor") or 0),
        "retention_amount": from_minor(int(row.get("retention_amount_minor") or 0), exp),
        "overall_current_minor": int(row.get("overall_current_minor") or 0),
        "overall_current": from_minor(int(row.get("overall_current_minor") or 0), exp),
        "tax_amount_minor": int(row.get("tax_amount_minor") or 0),
        "tax_amount": from_minor(int(row.get("tax_amount_minor") or 0), exp),
        "total_amount_minor": int(row.get("total_amount_minor") or 0),
        "total_amount": from_minor(int(row.get("total_amount_minor") or 0), exp),
        "currency": str(row.get("currency") or "AED"),
        "status": str(row.get("status") or "submitted"),
        "storage_key": row.get("storage_key"),
        "invoice_id": meta.get("invoice_id"),
        "invoice_reference": meta.get("invoice_reference"),
        "lines": lines,
        "payment_terms": meta.get("payment_terms", ""),
        "bank_details": meta.get("bank_details", ""),
        "meta_json": meta,
        "created_at": str(row.get("created_at") or ""),
        "updated_at": str(row.get("updated_at") or ""),
    }


async def get_next_payment_application_baseline(
    db: TursoPipelineClient,
    org_id: int,
    contract_id: int,
) -> dict[str, Any]:
    contract = await verify_child(db, org_id, "contracts", contract_id)
    project = await verify_child(db, org_id, "projects", contract["project_id"])
    client_id = contract.get("client_id") or project.get("client_id")
    client = await db.one("SELECT * FROM clients WHERE id = ? AND org_id = ?", [client_id, org_id]) if client_id else None
    org = await db.one("SELECT * FROM orgs WHERE id = ?", [org_id]) or {}

    prev_app = await db.one(
        "SELECT * FROM payment_applications WHERE org_id = ? AND contract_id = ? ORDER BY application_number DESC LIMIT 1",
        [org_id, contract_id]
    )

    if prev_app:
        next_app_num = int(prev_app["application_number"]) + 1
        prev_meta = json.loads(prev_app.get("meta_json") or "{}") if isinstance(prev_app.get("meta_json"), str) else (prev_app.get("meta_json") or {})
        prev_lines = {l.get("contract_item_id"): l for l in prev_meta.get("lines", []) if l.get("contract_item_id")}
        prev_lines_by_item_num = {str(l.get("item_number")): l for l in prev_meta.get("lines", []) if l.get("item_number")}
    else:
        next_app_num = 1
        prev_lines = {}
        prev_lines_by_item_num = {}

    year = datetime.now(UTC).year
    suggested_ref = f"NNT/{year}/{next_app_num:03d}"

    items = await db.query(
        "SELECT * FROM contract_items WHERE org_id = ? AND contract_id = ? ORDER BY sort_order, item_number, id",
        [org_id, contract_id]
    )

    lines = []
    for idx, item in enumerate(items):
        ci_id = item["id"]
        item_num = item["item_number"] or str(idx + 1)
        prev = prev_lines.get(ci_id) or prev_lines_by_item_num.get(item_num)
        prev_prog = float(prev.get("overall_progress_percent", 0.0)) if prev else 0.0
        prev_amt = int(prev.get("cumulative_amount_minor", 0)) if prev else 0

        tot_amt = int(item.get("total_amount_minor") or 0)
        lines.append({
            "contract_item_id": ci_id,
            "item_number": item_num,
            "description": item["description"],
            "quantity": item["quantity"],
            "unit_of_measure": item.get("unit_of_measure", "No"),
            "unit_price_minor": int(item.get("unit_rate_minor") or 0),
            "total_amount_minor": tot_amt,
            "previous_progress_percent": prev_prog,
            "current_progress_percent": 0.0,
            "overall_progress_percent": prev_prog,
            "previous_amount_minor": prev_amt,
            "current_amount_minor": 0,
            "cumulative_amount_minor": prev_amt,
        })

    client_name = client.get("name", "") if client else (contract.get("client_name") or "")
    client_addr = client.get("address", "") if client else ""
    currency = contract.get("currency") or "AED"
    retention_pct = float(contract.get("retention_percent") if contract.get("retention_percent") is not None else 10.0)

    default_terms = (
        "• 90% Payment is due within 30 days from payment Application.\n"
        "• 10% Retention upon final inspection & handover."
    )

    return {
        "contract_id": contract_id,
        "project_id": contract["project_id"],
        "project_name": project["name"],
        "client_name": client_name,
        "client_address": client_addr,
        "application_number": next_app_num,
        "reference": suggested_ref,
        "subject": contract.get("title") or "ELECTRICAL SUBCONTRACT WORK",
        "attention": client.get("contact_name", "") if client else "THE MANAGER",
        "retention_percent": retention_pct,
        "tax_percent": 5.0,
        "currency": currency,
        "lines": lines,
        "payment_terms": default_terms,
        "bank_details": org.get("bank_details") or "",
    }


async def save_payment_application(
    db: TursoPipelineClient,
    org_id: int,
    payload: PaymentApplicationPayload,
    user_id: int | None = None,
) -> dict[str, Any]:
    project = await verify_child(db, org_id, "projects", payload.project_id)
    if payload.contract_id is not None:
        await verify_child(db, org_id, "contracts", payload.contract_id)

    contract_total_m = sum(int(l.total_amount_minor) for l in payload.lines)
    previous_work_m = sum(int(l.previous_amount_minor) for l in payload.lines)
    current_work_m = sum(int(l.current_amount_minor) for l in payload.lines)
    cumulative_work_m = previous_work_m + current_work_m

    retention_m = int(round(current_work_m * (payload.retention_percent / 100.0)))
    overall_current_m = current_work_m - retention_m
    tax_m = int(round(overall_current_m * (payload.tax_percent / 100.0)))
    total_m = overall_current_m + tax_m

    meta = {
        **payload.meta_json,
        "lines": [l.model_dump() for l in payload.lines],
        "payment_terms": payload.payment_terms,
        "bank_details": payload.bank_details,
    }
    meta_str = json.dumps(meta)

    uow = UnitOfWork(db, org_id)
    step = uow.add(
        '''INSERT INTO payment_applications (
            org_id, project_id, contract_id, application_number, reference,
            issue_date, subject, attention, client_name, client_address,
            project_name, retention_percent, tax_percent,
            contract_total_minor, previous_work_minor, current_work_minor,
            cumulative_work_minor, retention_amount_minor, overall_current_minor,
            tax_amount_minor, total_amount_minor, currency, status, meta_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
        [
            org_id, payload.project_id, payload.contract_id, payload.application_number, payload.reference,
            payload.issue_date, payload.subject, payload.attention, payload.client_name, payload.client_address,
            payload.project_name, payload.retention_percent, payload.tax_percent,
            contract_total_m, previous_work_m, current_work_m,
            cumulative_work_m, retention_m, overall_current_m,
            tax_m, total_m, payload.currency, payload.status, meta_str
        ]
    )

    for line in payload.lines:
        if line.contract_item_id:
            uow.add(
                '''UPDATE contract_items SET
                    progress_percent = ?,
                    billed_amount_minor = billed_amount_minor + ?,
                    status = CASE WHEN billed_amount_minor + ? >= total_amount_minor THEN 'BILLED' ELSE 'IN_PROGRESS' END
                WHERE org_id = ? AND id = ?''',
                [line.overall_progress_percent, line.current_amount_minor, line.current_amount_minor, org_id, line.contract_item_id]
            )

    uow.event(
        "payment_application.created",
        entity_type="payment_applications",
        entity_id=Latest("payment_applications"),
        payload={
            "project_id": payload.project_id,
            "contract_id": payload.contract_id,
            "application_number": payload.application_number,
            "reference": payload.reference,
            "total_minor": total_m,
        }
    )

    results = await uow.commit()
    app_id = results[step].last_insert_id

    row = await db.one("SELECT * FROM payment_applications WHERE id = ? AND org_id = ?", [app_id, org_id])
    return _shape_payment_application(row)


async def update_payment_application(
    db: TursoPipelineClient,
    org_id: int,
    app_id: int,
    payload: PaymentApplicationPayload,
    user_id: int | None = None,
) -> dict[str, Any]:
    pay_app = await verify_child(db, org_id, "payment_applications", app_id)
    curr_status = str(pay_app.get("status") or "").lower()
    if curr_status not in ("draft", "submitted"):
        raise HTTPException(
            status_code=422,
            detail="Only draft or submitted payment applications can be edited",
        )

    project = await verify_child(db, org_id, "projects", payload.project_id)
    if payload.contract_id is not None:
        await verify_child(db, org_id, "contracts", payload.contract_id)

    contract_total_m = sum(int(l.total_amount_minor) for l in payload.lines)
    previous_work_m = sum(int(l.previous_amount_minor) for l in payload.lines)
    current_work_m = sum(int(l.current_amount_minor) for l in payload.lines)
    cumulative_work_m = previous_work_m + current_work_m

    retention_m = int(round(current_work_m * (payload.retention_percent / 100.0)))
    overall_current_m = current_work_m - retention_m
    tax_m = int(round(overall_current_m * (payload.tax_percent / 100.0)))
    total_m = overall_current_m + tax_m

    old_meta = json.loads(pay_app.get("meta_json") or "{}") if isinstance(pay_app.get("meta_json"), str) else (pay_app.get("meta_json") or {})
    meta = {
        **old_meta,
        **payload.meta_json,
        "lines": [l.model_dump() for l in payload.lines],
        "payment_terms": payload.payment_terms,
        "bank_details": payload.bank_details,
    }
    meta_str = json.dumps(meta)

    uow = UnitOfWork(db, org_id)
    uow.add(
        '''UPDATE payment_applications SET
            project_id = ?, contract_id = ?, application_number = ?, reference = ?,
            issue_date = ?, subject = ?, attention = ?, client_name = ?, client_address = ?,
            project_name = ?, retention_percent = ?, tax_percent = ?,
            contract_total_minor = ?, previous_work_minor = ?, current_work_minor = ?,
            cumulative_work_minor = ?, retention_amount_minor = ?, overall_current_minor = ?,
            tax_amount_minor = ?, total_amount_minor = ?, currency = ?, status = ?, meta_json = ?,
            updated_at = datetime('now')
        WHERE id = ? AND org_id = ?''',
        [
            payload.project_id, payload.contract_id, payload.application_number, payload.reference,
            payload.issue_date, payload.subject, payload.attention, payload.client_name, payload.client_address,
            payload.project_name, payload.retention_percent, payload.tax_percent,
            contract_total_m, previous_work_m, current_work_m,
            cumulative_work_m, retention_m, overall_current_m,
            tax_m, total_m, payload.currency, payload.status, meta_str,
            app_id, org_id
        ]
    )

    # Reconcile contract items billed amounts
    old_lines = old_meta.get("lines", [])
    old_billed_by_item: dict[int, int] = {}
    for l in old_lines:
        item_id = l.get("contract_item_id")
        if item_id:
            old_billed_by_item[item_id] = old_billed_by_item.get(item_id, 0) + int(l.get("current_amount_minor") or 0)

    new_billed_by_item: dict[int, tuple[int, float]] = {}
    for l in payload.lines:
        if l.contract_item_id:
            curr = new_billed_by_item.get(l.contract_item_id, (0, 0.0))
            new_billed_by_item[l.contract_item_id] = (
                curr[0] + int(l.current_amount_minor),
                l.overall_progress_percent,
            )

    all_item_ids = set(old_billed_by_item.keys()) | set(new_billed_by_item.keys())
    for item_id in all_item_ids:
        old_val = old_billed_by_item.get(item_id, 0)
        new_val, progress = new_billed_by_item.get(item_id, (0, 0.0))
        delta = new_val - old_val
        if delta != 0 or item_id in new_billed_by_item:
            uow.add(
                '''UPDATE contract_items SET
                    progress_percent = ?,
                    billed_amount_minor = billed_amount_minor + ?,
                    status = CASE WHEN billed_amount_minor + ? >= total_amount_minor THEN 'BILLED' ELSE 'IN_PROGRESS' END
                WHERE org_id = ? AND id = ?''',
                [progress, delta, delta, org_id, item_id]
            )

    uow.event(
        "payment_application.updated",
        entity_type="payment_applications",
        entity_id=app_id,
        payload={
            "project_id": payload.project_id,
            "contract_id": payload.contract_id,
            "application_number": payload.application_number,
            "reference": payload.reference,
            "total_minor": total_m,
        }
    )

    await uow.commit()
    row = await db.one("SELECT * FROM payment_applications WHERE id = ? AND org_id = ?", [app_id, org_id])
    return _shape_payment_application(row)


async def list_payment_applications(
    db: TursoPipelineClient,
    org_id: int,
    project_id: int | None = None,
    contract_id: int | None = None,
) -> list[dict[str, Any]]:
    sql = "SELECT * FROM payment_applications WHERE org_id = ?"
    params: list[Any] = [org_id]
    if project_id is not None:
        sql += " AND project_id = ?"
        params.append(project_id)
    if contract_id is not None:
        sql += " AND contract_id = ?"
        params.append(contract_id)
    sql += " ORDER BY application_number ASC, id ASC"

    rows = await db.query(sql, params)
    return [_shape_payment_application(r) for r in rows]


async def get_payment_application(
    db: TursoPipelineClient,
    org_id: int,
    app_id: int,
) -> dict[str, Any]:
    row = await db.one("SELECT * FROM payment_applications WHERE id = ? AND org_id = ?", [app_id, org_id])
    if not row:
        raise HTTPException(status_code=404, detail="Payment application not found")
    return _shape_payment_application(row)


async def convert_payment_application_to_invoice(
    db: TursoPipelineClient, org_id: int, user_id: int, app_id: int, payload: DocumentPayload
) -> dict[str, Any]:
    pay_app = await verify_child(db, org_id, "payment_applications", app_id)
    if pay_app.get("status") == "invoiced":
        raise HTTPException(status_code=409, detail="Payment application has already been invoiced")
    if pay_app.get("status") not in ("submitted", "certified"):
        raise HTTPException(status_code=422, detail="Only submitted or certified payment applications can be converted to an invoice")
    if payload.kind != "invoice":
        raise HTTPException(status_code=422, detail="Payload must specify kind='invoice'")

    # Link back to payment application in metadata
    meta = {
        **payload.meta_json,
        "payment_application_id": app_id,
        "payment_application_ref": pay_app.get("reference"),
    }
    payload.meta_json = meta
    if not payload.recipient and pay_app.get("client_name"):
        payload.recipient = pay_app.get("client_name")
    if not payload.project and pay_app.get("project_name"):
        payload.project = pay_app.get("project_name")

    uow = UnitOfWork(db, org_id)
    await _stage_document(uow, db, org_id, user_id, payload)
    update_step = uow.add(
        "UPDATE payment_applications SET status='invoiced', updated_at=datetime('now') WHERE id=? AND org_id=? AND status IN ('submitted', 'certified')",
        [app_id, org_id]
    )

    currency = normalize_currency(payload.currency) or await _org_currency(db, org_id)
    exponent = currency_exponent(currency)
    _, subtotal_minor = document_item_json_minor(payload, exponent)
    b = document_breakdown(subtotal_minor, payload, exponent)
    invoice_total = from_minor(b.total, exponent)

    uow.event(
        "payment_application.invoiced",
        entity_type="payment_applications",
        entity_id=app_id,
        payload={"invoice_reference": payload.reference, "invoice_total": invoice_total}
    )
    results = await uow.commit()

    if results[update_step].affected_rows == 0:
        raise HTTPException(status_code=409, detail="Payment application has already been invoiced")

    invoice_id = int(results[0].last_insert_id)
    await db.execute(
        "UPDATE payment_applications SET meta_json = json_set(meta_json, '$.invoice_id', ?, '$.invoice_reference', ?) WHERE id = ? AND org_id = ?",
        [invoice_id, payload.reference, app_id, org_id]
    )
    invoice = await verify_child(db, org_id, "documents", invoice_id)
    updated_app = await verify_child(db, org_id, "payment_applications", app_id)
    return {"invoice": invoice, "payment_application": _shape_payment_application(updated_app)}


async def update_payment_application_status(
    db: TursoPipelineClient,
    org_id: int,
    app_id: int,
    status: str,
    user_id: int | None = None,
) -> dict[str, Any]:
    pay_app = await verify_child(db, org_id, "payment_applications", app_id)
    curr_status = str(pay_app.get("status") or "").lower()
    target_status = status.strip().lower()

    if target_status not in ("draft", "submitted", "certified", "void"):
        raise HTTPException(
            status_code=422,
            detail=f"Invalid status: {status}. Allowed statuses are: draft, submitted, certified, void",
        )

    if target_status == "draft" and curr_status != "submitted":
        raise HTTPException(
            status_code=422,
            detail="Only submitted payment applications can be reverted to draft",
        )

    if curr_status == "invoiced":
        raise HTTPException(
            status_code=409,
            detail="Cannot change status of an invoiced payment application",
        )

    if curr_status == "void":
        raise HTTPException(
            status_code=400,
            detail="Cannot change status of a voided payment application",
        )

    if curr_status == target_status:
        return _shape_payment_application(pay_app)

    uow = UnitOfWork(db, org_id)
    uow.add(
        "UPDATE payment_applications SET status = ?, updated_at = (datetime('now')) WHERE org_id = ? AND id = ?",
        [target_status, org_id, app_id],
    )
    uow.event(
        "payment_application.updated",
        entity_type="payment_applications",
        entity_id=app_id,
        payload={"previous_status": curr_status, "new_status": target_status},
    )
    await uow.commit()
    updated_app = await verify_child(db, org_id, "payment_applications", app_id)
    return _shape_payment_application(updated_app)


# ─────────────────────────────────────────────────────────────
# Employee Financial Management (Phase 4):
# Advances, Loans, Reimbursements, and Financial Ledger
# ─────────────────────────────────────────────────────────────


def _calculate_loan_installment(principal_minor: int, annual_interest_rate: float, term_months: int) -> int:
    if annual_interest_rate <= 0 or term_months <= 0:
        return principal_minor // max(1, term_months)
    monthly_rate = (annual_interest_rate / 100.0) / 12.0
    factor = (1.0 + monthly_rate) ** term_months
    installment = principal_minor * (monthly_rate * factor) / (factor - 1.0)
    return round(installment)


async def _generate_advance_number(db: TursoPipelineClient, org_id: int) -> str:
    row = await db.one("SELECT COUNT(*) AS c FROM employee_advances WHERE org_id = ?", [org_id])
    cnt = int(row["c"]) if row else 0
    return f"ADV-{1001 + cnt}"


async def _generate_loan_number(db: TursoPipelineClient, org_id: int) -> str:
    row = await db.one("SELECT COUNT(*) AS c FROM employee_loans WHERE org_id = ?", [org_id])
    cnt = int(row["c"]) if row else 0
    return f"LN-{1001 + cnt}"


async def _generate_claim_number(db: TursoPipelineClient, org_id: int) -> str:
    row = await db.one("SELECT COUNT(*) AS c FROM employee_reimbursements WHERE org_id = ?", [org_id])
    cnt = int(row["c"]) if row else 0
    return f"EXP-{1001 + cnt}"


# --- Advances Domain ---

async def save_advance(
    db: TursoPipelineClient,
    org_id: int,
    employee_id: int,
    payload: AdvancePayload,
    advance_id: int | None = None,
    user_id: int | None = None,
) -> dict[str, Any]:
    await verify_child(db, org_id, "employees", employee_id)
    uow = UnitOfWork(db, org_id)

    meta = dict(payload.meta_json)
    if payload.currency:
        meta.setdefault("currency", payload.currency)
    if payload.request_date:
        meta.setdefault("request_date", payload.request_date)
    if payload.needed_by_date:
        meta.setdefault("needed_by_date", payload.needed_by_date)
    if payload.installments_count:
        meta.setdefault("installments_count", payload.installments_count)
    if payload.purpose:
        meta.setdefault("purpose", payload.purpose)

    curr = normalize_currency(payload.currency) or await _employee_currency(db, org_id, employee_id)

    if advance_id is None:
        adv_num = payload.advance_number or await _generate_advance_number(db, org_id)
        disbursed_dt = payload.disbursed_date if payload.status == "DISBURSED" else None
        step = uow.add(
            '''INSERT INTO employee_advances (
                org_id, employee_id, advance_number, advance_type, amount_minor,
                disbursed_date, status, approved_by_user_id, approved_date,
                repaid_amount_minor, recovery_method, notes, currency, meta_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)''',
            [
                org_id, employee_id, adv_num, payload.advance_type, payload.amount_minor,
                disbursed_dt, payload.status,
                user_id if payload.status in ("APPROVED", "DISBURSED") else None,
                datetime.now().strftime("%Y-%m-%d") if payload.status in ("APPROVED", "DISBURSED") else None,
                payload.recovery_method, payload.notes, curr, json.dumps(meta)
            ]
        )
        if payload.status == "DISBURSED":
            uow.add(
                '''INSERT INTO employee_ledger (
                    org_id, employee_id, entry_date, entry_type, amount_minor,
                    direction, reference_type, reference_id, notes, currency
                ) VALUES (?, ?, ?, 'ADVANCE_DISBURSEMENT', ?, 'DEBIT', 'advance',
                    LAST_INSERT_ROWID(), ?, ?)''',
                [
                    org_id, employee_id, disbursed_dt or datetime.now().strftime("%Y-%m-%d"),
                    payload.amount_minor, f"Advance #{adv_num} ({payload.advance_type}) disbursed", curr
                ]
            )
            uow.event("advance.disbursed", entity_type="employee_advances", entity_id=Latest("employee_advances"),
                      payload={"employee_id": employee_id, "amount_minor": payload.amount_minor, "advance_number": adv_num})

        uow.event("advance.created", entity_type="employee_advances", entity_id=Latest("employee_advances"),
                  payload={"employee_id": employee_id, "advance_number": adv_num, "amount_minor": payload.amount_minor})
        results = await uow.commit()
        adv_id = results[step].last_insert_id
    else:
        existing = await verify_child(db, org_id, "employee_advances", advance_id)
        if existing["status"] in ("DISBURSED", "REPAID") and existing["amount_minor"] != payload.amount_minor:
            raise HTTPException(status_code=400, detail="Disbursed or repaid advance amount cannot be changed")

        adv_num = payload.advance_number or existing["advance_number"]
        uow.add(
            '''UPDATE employee_advances SET
                advance_type = ?, amount_minor = ?, recovery_method = ?,
                notes = ?, currency = ?, meta_json = ?, updated_at = (datetime('now'))
            WHERE org_id = ? AND id = ?''',
            [
                payload.advance_type, payload.amount_minor, payload.recovery_method,
                payload.notes, curr, json.dumps(meta), org_id, advance_id
            ]
        )
        uow.event("advance.updated", entity_type="employee_advances", entity_id=advance_id,
                  payload={"employee_id": employee_id, "advance_number": adv_num, "amount_minor": payload.amount_minor})
        await uow.commit()
        adv_id = advance_id

    return await verify_child(db, org_id, "employee_advances", int(adv_id))


async def disburse_advance(
    db: TursoPipelineClient,
    org_id: int,
    advance_id: int,
    disbursed_date: str | None = None,
    user_id: int | None = None,
) -> dict[str, Any]:
    existing = await verify_child(db, org_id, "employee_advances", advance_id)
    if existing["status"] == "DISBURSED":
        raise HTTPException(status_code=400, detail="Advance has already been disbursed")
    if existing["status"] == "REPAID":
        raise HTTPException(status_code=400, detail="Advance is already marked repaid")
    if existing["status"] == "CANCELLED":
        raise HTTPException(status_code=400, detail="Cancelled advance cannot be disbursed")

    curr = normalize_currency(existing.get("currency")) or await _employee_currency(db, org_id, existing["employee_id"])
    dt = disbursed_date or datetime.now().strftime("%Y-%m-%d")
    uow = UnitOfWork(db, org_id)
    uow.add(
        '''UPDATE employee_advances SET
            status = 'DISBURSED', disbursed_date = ?, approved_by_user_id = ?,
            approved_date = COALESCE(approved_date, ?), updated_at = (datetime('now'))
        WHERE org_id = ? AND id = ?''',
        [dt, user_id, dt, org_id, advance_id]
    )
    uow.add(
        '''INSERT INTO employee_ledger (
            org_id, employee_id, entry_date, entry_type, amount_minor,
            direction, reference_type, reference_id, notes, currency
        ) VALUES (?, ?, ?, 'ADVANCE_DISBURSEMENT', ?, 'DEBIT', 'advance', ?, ?, ?)''',
        [
            org_id, existing["employee_id"], dt, existing["amount_minor"],
            advance_id, f"Advance #{existing['advance_number']} ({existing['advance_type']}) disbursed", curr
        ]
    )
    uow.event("advance.disbursed", entity_type="employee_advances", entity_id=advance_id,
              payload={"employee_id": existing["employee_id"], "amount_minor": existing["amount_minor"], "advance_number": existing["advance_number"]})
    await uow.commit()
    return await verify_child(db, org_id, "employee_advances", advance_id)


async def repay_advance(
    db: TursoPipelineClient,
    org_id: int,
    advance_id: int,
    payload: AdvanceRepayPayload,
    user_id: int | None = None,
) -> dict[str, Any]:
    existing = await verify_child(db, org_id, "employee_advances", advance_id)
    if existing["status"] != "DISBURSED":
        raise HTTPException(status_code=400, detail="Only disbursed advances can accept repayments")

    remaining = existing["amount_minor"] - existing["repaid_amount_minor"]
    if payload.amount_minor > remaining:
        raise HTTPException(status_code=400, detail=f"Repayment amount ({payload.amount_minor}) exceeds outstanding balance ({remaining})")

    curr = normalize_currency(existing.get("currency")) or await _employee_currency(db, org_id, existing["employee_id"])
    new_repaid = existing["repaid_amount_minor"] + payload.amount_minor
    new_status = "REPAID" if new_repaid >= existing["amount_minor"] else "DISBURSED"
    dt = payload.repayment_date or payload.repaid_date or datetime.now().strftime("%Y-%m-%d")

    uow = UnitOfWork(db, org_id)
    uow.add(
        '''UPDATE employee_advances SET
            repaid_amount_minor = ?, status = ?, updated_at = (datetime('now'))
        WHERE org_id = ? AND id = ?''',
        [new_repaid, new_status, org_id, advance_id]
    )
    uow.add(
        '''INSERT INTO employee_ledger (
            org_id, employee_id, entry_date, entry_type, amount_minor,
            direction, reference_type, reference_id, notes, currency
        ) VALUES (?, ?, ?, 'ADVANCE_REPAYMENT', ?, 'CREDIT', 'advance', ?, ?, ?)''',
        [
            org_id, existing["employee_id"], dt, payload.amount_minor,
            advance_id, payload.notes or f"Repayment on advance #{existing['advance_number']}", curr
        ]
    )
    uow.event("advance.repaid", entity_type="employee_advances", entity_id=advance_id,
              payload={"employee_id": existing["employee_id"], "repaid_minor": payload.amount_minor, "new_status": new_status})
    await uow.commit()
    return await verify_child(db, org_id, "employee_advances", advance_id)


async def delete_advance(db: TursoPipelineClient, org_id: int, advance_id: int) -> None:
    existing = await verify_child(db, org_id, "employee_advances", advance_id)
    if existing["status"] in ("DISBURSED", "REPAID"):
        raise HTTPException(status_code=400, detail="Disbursed or repaid advances cannot be deleted to preserve financial audit trail")

    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM employee_advances WHERE org_id = ? AND id = ?", [org_id, advance_id])
    uow.event("advance.deleted", entity_type="employee_advances", entity_id=advance_id,
              payload={"employee_id": existing["employee_id"], "advance_number": existing["advance_number"]})
    await uow.commit()


async def list_advances(
    db: TursoPipelineClient,
    org_id: int,
    employee_id: int | None = None,
    status: str | None = None,
) -> list[dict[str, Any]]:
    sql = (
        "SELECT a.*, e.name AS employee_name, e.employee_code "
        "FROM employee_advances a "
        "JOIN employees e ON e.id = a.employee_id "
        "WHERE a.org_id = ?"
    )
    params: list[Any] = [org_id]
    if employee_id is not None:
        sql += " AND a.employee_id = ?"
        params.append(employee_id)
    if status:
        sql += " AND a.status = ?"
        params.append(status)
    sql += " ORDER BY a.created_at DESC, a.id DESC"
    return await db.query(sql, params)


# --- Loans Domain ---

async def save_loan(
    db: TursoPipelineClient,
    org_id: int,
    employee_id: int,
    payload: LoanPayload,
    loan_id: int | None = None,
    user_id: int | None = None,
) -> dict[str, Any]:
    await verify_child(db, org_id, "employees", employee_id)
    uow = UnitOfWork(db, org_id)

    meta = dict(payload.meta_json)
    if payload.loan_type:
        meta.setdefault("loan_type", payload.loan_type)
    if payload.currency:
        meta.setdefault("currency", payload.currency)
    if payload.request_date:
        meta.setdefault("request_date", payload.request_date)
    if payload.start_deduction_date:
        meta.setdefault("start_deduction_date", payload.start_deduction_date)
    if payload.purpose:
        meta.setdefault("purpose", payload.purpose)

    monthly_emi = payload.monthly_installment_minor
    if monthly_emi is None or monthly_emi <= 0:
        monthly_emi = _calculate_loan_installment(payload.principal_minor, payload.interest_rate, payload.term_months)

    curr = normalize_currency(payload.currency) or await _employee_currency(db, org_id, employee_id)

    if loan_id is None:
        ln_num = payload.loan_number or await _generate_loan_number(db, org_id)
        disbursed_dt = payload.disbursed_date if payload.status == "ACTIVE" else None
        step = uow.add(
            '''INSERT INTO employee_loans (
                org_id, employee_id, loan_number, principal_minor, interest_rate,
                term_months, monthly_installment_minor, disbursed_date, status,
                total_repaid_minor, balance_minor, approved_by_user_id, approved_date,
                notes, currency, meta_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)''',
            [
                org_id, employee_id, ln_num, payload.principal_minor, payload.interest_rate,
                payload.term_months, monthly_emi, disbursed_dt, payload.status,
                payload.principal_minor,
                user_id if payload.status in ("APPROVED", "ACTIVE") else None,
                datetime.now().strftime("%Y-%m-%d") if payload.status in ("APPROVED", "ACTIVE") else None,
                payload.notes, curr, json.dumps(meta)
            ]
        )
        if payload.status == "ACTIVE":
            uow.add(
                '''INSERT INTO employee_ledger (
                    org_id, employee_id, entry_date, entry_type, amount_minor,
                    direction, reference_type, reference_id, notes, currency
                ) VALUES (?, ?, ?, 'LOAN_DISBURSEMENT', ?, 'DEBIT', 'loan',
                    LAST_INSERT_ROWID(), ?, ?)''',
                [
                    org_id, employee_id, disbursed_dt or datetime.now().strftime("%Y-%m-%d"),
                    payload.principal_minor, f"Company loan #{ln_num} principal disbursed", curr
                ]
            )
            uow.event("loan.disbursed", entity_type="employee_loans", entity_id=Latest("employee_loans"),
                      payload={"employee_id": employee_id, "principal_minor": payload.principal_minor, "loan_number": ln_num})

        uow.event("loan.created", entity_type="employee_loans", entity_id=Latest("employee_loans"),
                  payload={"employee_id": employee_id, "loan_number": ln_num, "principal_minor": payload.principal_minor})
        results = await uow.commit()
        l_id = results[step].last_insert_id
    else:
        existing = await verify_child(db, org_id, "employee_loans", loan_id)
        if existing["status"] in ("ACTIVE", "PAID_OFF") and existing["principal_minor"] != payload.principal_minor:
            raise HTTPException(status_code=400, detail="Active or repaid loan principal cannot be modified")

        ln_num = payload.loan_number or existing["loan_number"]
        uow.add(
            '''UPDATE employee_loans SET
                interest_rate = ?, term_months = ?, monthly_installment_minor = ?,
                notes = ?, currency = ?, meta_json = ?, updated_at = (datetime('now'))
            WHERE org_id = ? AND id = ?''',
            [
                payload.interest_rate, payload.term_months, monthly_emi,
                payload.notes, curr, json.dumps(meta), org_id, loan_id
            ]
        )
        uow.event("loan.updated", entity_type="employee_loans", entity_id=loan_id,
                  payload={"employee_id": employee_id, "loan_number": ln_num, "principal_minor": payload.principal_minor})
        await uow.commit()
        l_id = loan_id

    return await verify_child(db, org_id, "employee_loans", int(l_id))


async def disburse_loan(
    db: TursoPipelineClient,
    org_id: int,
    loan_id: int,
    disbursed_date: str | None = None,
    user_id: int | None = None,
) -> dict[str, Any]:
    existing = await verify_child(db, org_id, "employee_loans", loan_id)
    if existing["status"] == "ACTIVE":
        raise HTTPException(status_code=400, detail="Loan is already active and disbursed")
    if existing["status"] == "PAID_OFF":
        raise HTTPException(status_code=400, detail="Loan has already been paid off")
    if existing["status"] == "CANCELLED":
        raise HTTPException(status_code=400, detail="Cancelled loan cannot be disbursed")

    curr = normalize_currency(existing.get("currency")) or await _employee_currency(db, org_id, existing["employee_id"])
    dt = disbursed_date or datetime.now().strftime("%Y-%m-%d")
    uow = UnitOfWork(db, org_id)
    uow.add(
        '''UPDATE employee_loans SET
            status = 'ACTIVE', disbursed_date = ?, approved_by_user_id = ?,
            approved_date = COALESCE(approved_date, ?), balance_minor = principal_minor - total_repaid_minor,
            updated_at = (datetime('now'))
        WHERE org_id = ? AND id = ?''',
        [dt, user_id, dt, org_id, loan_id]
    )
    uow.add(
        '''INSERT INTO employee_ledger (
            org_id, employee_id, entry_date, entry_type, amount_minor,
            direction, reference_type, reference_id, notes, currency
        ) VALUES (?, ?, ?, 'LOAN_DISBURSEMENT', ?, 'DEBIT', 'loan', ?, ?, ?)''',
        [
            org_id, existing["employee_id"], dt, existing["principal_minor"],
            loan_id, f"Company loan #{existing['loan_number']} principal disbursed", curr
        ]
    )
    uow.event("loan.disbursed", entity_type="employee_loans", entity_id=loan_id,
              payload={"employee_id": existing["employee_id"], "principal_minor": existing["principal_minor"], "loan_number": existing["loan_number"]})
    await uow.commit()
    return await verify_child(db, org_id, "employee_loans", loan_id)


async def repay_loan(
    db: TursoPipelineClient,
    org_id: int,
    loan_id: int,
    payload: LoanRepayPayload,
    user_id: int | None = None,
) -> dict[str, Any]:
    existing = await verify_child(db, org_id, "employee_loans", loan_id)
    if existing["status"] != "ACTIVE":
        raise HTTPException(status_code=400, detail="Only active loans can accept repayments")

    if payload.amount_minor > existing["balance_minor"]:
        raise HTTPException(status_code=400, detail=f"Repayment amount ({payload.amount_minor}) exceeds outstanding balance ({existing['balance_minor']})")

    curr = normalize_currency(existing.get("currency")) or await _employee_currency(db, org_id, existing["employee_id"])
    new_balance = max(0, existing["balance_minor"] - payload.amount_minor)
    new_repaid = existing["total_repaid_minor"] + payload.amount_minor
    new_status = "PAID_OFF" if new_balance == 0 else "ACTIVE"
    dt = payload.repayment_date or payload.repaid_date or datetime.now().strftime("%Y-%m-%d")

    uow = UnitOfWork(db, org_id)
    uow.add(
        '''UPDATE employee_loans SET
            balance_minor = ?, total_repaid_minor = ?, status = ?, updated_at = (datetime('now'))
        WHERE org_id = ? AND id = ?''',
        [new_balance, new_repaid, new_status, org_id, loan_id]
    )
    uow.add(
        '''INSERT INTO employee_ledger (
            org_id, employee_id, entry_date, entry_type, amount_minor,
            direction, reference_type, reference_id, notes, currency
        ) VALUES (?, ?, ?, 'LOAN_REPAYMENT', ?, 'CREDIT', 'loan', ?, ?, ?)''',
        [
            org_id, existing["employee_id"], dt, payload.amount_minor,
            loan_id, payload.notes or f"EMI / Repayment on loan #{existing['loan_number']}", curr
        ]
    )
    uow.event("loan.repaid", entity_type="employee_loans", entity_id=loan_id,
              payload={"employee_id": existing["employee_id"], "repaid_minor": payload.amount_minor, "new_balance_minor": new_balance, "new_status": new_status})
    await uow.commit()
    return await verify_child(db, org_id, "employee_loans", loan_id)


async def delete_loan(db: TursoPipelineClient, org_id: int, loan_id: int) -> None:
    existing = await verify_child(db, org_id, "employee_loans", loan_id)
    if existing["status"] in ("ACTIVE", "PAID_OFF"):
        raise HTTPException(status_code=400, detail="Active or paid-off loans cannot be deleted to preserve financial audit trail")

    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM employee_loans WHERE org_id = ? AND id = ?", [org_id, loan_id])
    uow.event("loan.deleted", entity_type="employee_loans", entity_id=loan_id,
              payload={"employee_id": existing["employee_id"], "loan_number": existing["loan_number"]})
    await uow.commit()


async def list_loans(
    db: TursoPipelineClient,
    org_id: int,
    employee_id: int | None = None,
    status: str | None = None,
) -> list[dict[str, Any]]:
    sql = (
        "SELECT l.*, e.name AS employee_name, e.employee_code "
        "FROM employee_loans l "
        "JOIN employees e ON e.id = l.employee_id "
        "WHERE l.org_id = ?"
    )
    params: list[Any] = [org_id]
    if employee_id is not None:
        sql += " AND l.employee_id = ?"
        params.append(employee_id)
    if status:
        sql += " AND l.status = ?"
        params.append(status)
    sql += " ORDER BY l.created_at DESC, l.id DESC"
    return await db.query(sql, params)


# --- Reimbursements Domain ---

async def save_reimbursement(
    db: TursoPipelineClient,
    org_id: int,
    employee_id: int,
    payload: ReimbursementPayload,
    claim_id: int | None = None,
) -> dict[str, Any]:
    await verify_child(db, org_id, "employees", employee_id)
    if payload.project_id is not None:
        await verify_child(db, org_id, "projects", payload.project_id)
    if payload.contract_id is not None:
        await verify_child(db, org_id, "contracts", payload.contract_id)

    meta = dict(payload.meta_json)
    if payload.title:
        meta.setdefault("title", payload.title)
    if payload.currency:
        meta.setdefault("currency", payload.currency)

    curr = normalize_currency(payload.currency) or await _employee_currency(db, org_id, employee_id)

    uow = UnitOfWork(db, org_id)
    if claim_id is None:
        c_num = payload.claim_number or await _generate_claim_number(db, org_id)
        step = uow.add(
            '''INSERT INTO employee_reimbursements (
                org_id, employee_id, claim_number, expense_date, category,
                amount_minor, description, receipt_url, project_id, contract_id,
                is_billable, status, currency, meta_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?)''',
            [
                org_id, employee_id, c_num, payload.expense_date, payload.category,
                payload.amount_minor, payload.description, payload.receipt_url,
                payload.project_id, payload.contract_id, int(payload.is_billable),
                curr, json.dumps(meta)
            ]
        )
        uow.event("reimbursement.created", entity_type="employee_reimbursements", entity_id=Latest("employee_reimbursements"),
                  payload={"employee_id": employee_id, "claim_number": c_num, "amount_minor": payload.amount_minor, "category": payload.category})
        results = await uow.commit()
        ret_id = results[step].last_insert_id
    else:
        existing = await verify_child(db, org_id, "employee_reimbursements", claim_id)
        if existing["status"] in ("APPROVED", "PAID"):
            raise HTTPException(status_code=400, detail="Approved or paid reimbursement claims cannot be modified")

        c_num = payload.claim_number or existing["claim_number"]
        uow.add(
            '''UPDATE employee_reimbursements SET
                expense_date = ?, category = ?, amount_minor = ?, description = ?,
                receipt_url = ?, project_id = ?, contract_id = ?, is_billable = ?,
                currency = ?, meta_json = ?, updated_at = (datetime('now'))
            WHERE org_id = ? AND id = ?''',
            [
                payload.expense_date, payload.category, payload.amount_minor,
                payload.description, payload.receipt_url, payload.project_id,
                payload.contract_id, int(payload.is_billable), curr, json.dumps(meta),
                org_id, claim_id
            ]
        )
        uow.event("reimbursement.updated", entity_type="employee_reimbursements", entity_id=claim_id,
                  payload={"employee_id": employee_id, "claim_number": c_num, "amount_minor": payload.amount_minor})
        await uow.commit()
        ret_id = claim_id

    return await verify_child(db, org_id, "employee_reimbursements", int(ret_id))


async def submit_reimbursement(db: TursoPipelineClient, org_id: int, claim_id: int) -> dict[str, Any]:
    existing = await verify_child(db, org_id, "employee_reimbursements", claim_id)
    if existing["status"] not in ("DRAFT", "REJECTED"):
        raise HTTPException(status_code=400, detail=f"Claim in status {existing['status']} cannot be submitted")

    uow = UnitOfWork(db, org_id)
    uow.add(
        '''UPDATE employee_reimbursements SET
            status = 'SUBMITTED', rejection_reason = '', updated_at = (datetime('now'))
        WHERE org_id = ? AND id = ?''',
        [org_id, claim_id]
    )
    uow.event("reimbursement.submitted", entity_type="employee_reimbursements", entity_id=claim_id,
              payload={"employee_id": existing["employee_id"], "claim_number": existing["claim_number"]})
    await uow.commit()
    return await verify_child(db, org_id, "employee_reimbursements", claim_id)


async def approve_reimbursement(
    db: TursoPipelineClient,
    org_id: int,
    claim_id: int,
    user_id: int | None = None,
) -> dict[str, Any]:
    existing = await verify_child(db, org_id, "employee_reimbursements", claim_id)
    if existing["status"] != "SUBMITTED":
        raise HTTPException(status_code=400, detail=f"Only submitted claims can be approved (currently {existing['status']})")

    curr = normalize_currency(existing.get("currency")) or await _employee_currency(db, org_id, existing["employee_id"])
    today = datetime.now().strftime("%Y-%m-%d")
    uow = UnitOfWork(db, org_id)
    uow.add(
        '''UPDATE employee_reimbursements SET
            status = 'APPROVED', approved_by_user_id = ?, approved_date = ?,
            updated_at = (datetime('now'))
        WHERE org_id = ? AND id = ?''',
        [user_id, today, org_id, claim_id]
    )
    uow.add(
        '''INSERT INTO employee_ledger (
            org_id, employee_id, entry_date, entry_type, amount_minor,
            direction, reference_type, reference_id, notes, currency
        ) VALUES (?, ?, ?, 'REIMBURSEMENT_APPROVED', ?, 'CREDIT', 'reimbursement', ?, ?, ?)''',
        [
            org_id, existing["employee_id"], existing["expense_date"],
            existing["amount_minor"], claim_id,
            f"Approved expense claim #{existing['claim_number']} ({existing['category']})", curr
        ]
    )
    uow.event("reimbursement.approved", entity_type="employee_reimbursements", entity_id=claim_id,
              payload={"employee_id": existing["employee_id"], "claim_number": existing["claim_number"], "amount_minor": existing["amount_minor"]})
    await uow.commit()
    return await verify_child(db, org_id, "employee_reimbursements", claim_id)


async def reject_reimbursement(
    db: TursoPipelineClient,
    org_id: int,
    claim_id: int,
    reason: str,
) -> dict[str, Any]:
    existing = await verify_child(db, org_id, "employee_reimbursements", claim_id)
    if existing["status"] != "SUBMITTED":
        raise HTTPException(status_code=400, detail="Only submitted claims can be rejected")

    uow = UnitOfWork(db, org_id)
    uow.add(
        '''UPDATE employee_reimbursements SET
            status = 'REJECTED', rejection_reason = ?, updated_at = (datetime('now'))
        WHERE org_id = ? AND id = ?''',
        [reason, org_id, claim_id]
    )
    uow.event("reimbursement.rejected", entity_type="employee_reimbursements", entity_id=claim_id,
              payload={"employee_id": existing["employee_id"], "claim_number": existing["claim_number"], "reason": reason})
    await uow.commit()
    return await verify_child(db, org_id, "employee_reimbursements", claim_id)


async def pay_reimbursement(
    db: TursoPipelineClient,
    org_id: int,
    claim_id: int,
    payload: ReimbursementPayPayload,
    user_id: int | None = None,
) -> dict[str, Any]:
    existing = await verify_child(db, org_id, "employee_reimbursements", claim_id)
    if existing["status"] != "APPROVED":
        raise HTTPException(status_code=400, detail="Only approved claims can be marked paid")

    curr = normalize_currency(existing.get("currency")) or await _employee_currency(db, org_id, existing["employee_id"])
    dt = payload.paid_date or datetime.now().strftime("%Y-%m-%d")
    uow = UnitOfWork(db, org_id)
    uow.add(
        '''UPDATE employee_reimbursements SET
            status = 'PAID', payment_method = ?, paid_date = ?,
            updated_at = (datetime('now'))
        WHERE org_id = ? AND id = ?''',
        [payload.payment_method, dt, org_id, claim_id]
    )
    uow.add(
        '''INSERT INTO employee_ledger (
            org_id, employee_id, entry_date, entry_type, amount_minor,
            direction, reference_type, reference_id, notes, currency
        ) VALUES (?, ?, ?, 'REIMBURSEMENT_PAID', ?, 'DEBIT', 'reimbursement', ?, ?, ?)''',
        [
            org_id, existing["employee_id"], dt, existing["amount_minor"],
            claim_id, payload.notes or f"Paid reimbursement #{existing['claim_number']} via {payload.payment_method}", curr
        ]
    )
    uow.event("reimbursement.paid", entity_type="employee_reimbursements", entity_id=claim_id,
              payload={"employee_id": existing["employee_id"], "claim_number": existing["claim_number"], "amount_minor": existing["amount_minor"]})
    await uow.commit()
    return await verify_child(db, org_id, "employee_reimbursements", claim_id)


async def delete_reimbursement(db: TursoPipelineClient, org_id: int, claim_id: int) -> None:
    existing = await verify_child(db, org_id, "employee_reimbursements", claim_id)
    if existing["status"] in ("APPROVED", "PAID"):
        raise HTTPException(status_code=400, detail="Approved or paid reimbursement claims cannot be deleted to preserve financial audit trail")

    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM employee_reimbursements WHERE org_id = ? AND id = ?", [org_id, claim_id])
    uow.event("reimbursement.deleted", entity_type="employee_reimbursements", entity_id=claim_id,
              payload={"employee_id": existing["employee_id"], "claim_number": existing["claim_number"]})
    await uow.commit()


async def list_reimbursements(
    db: TursoPipelineClient,
    org_id: int,
    employee_id: int | None = None,
    status: str | None = None,
    project_id: int | None = None,
) -> list[dict[str, Any]]:
    sql = (
        "SELECT r.*, e.name AS employee_name, p.name AS project_name "
        "FROM employee_reimbursements r "
        "JOIN employees e ON e.id = r.employee_id "
        "LEFT JOIN projects p ON p.id = r.project_id "
        "WHERE r.org_id = ?"
    )
    params: list[Any] = [org_id]
    if employee_id is not None:
        sql += " AND r.employee_id = ?"
        params.append(employee_id)
    if status:
        sql += " AND r.status = ?"
        params.append(status)
    if project_id is not None:
        sql += " AND r.project_id = ?"
        params.append(project_id)
    sql += " ORDER BY r.expense_date DESC, r.id DESC"
    return await db.query(sql, params)


# --- Ledger & Financial Summary ---

async def list_employee_ledger(
    db: TursoPipelineClient,
    org_id: int,
    employee_id: int,
) -> list[dict[str, Any]]:
    await verify_child(db, org_id, "employees", employee_id)
    emp_currency = await _employee_currency(db, org_id, employee_id)
    rows = await db.query(
        "SELECT * FROM employee_ledger WHERE org_id = ? AND employee_id = ? ORDER BY entry_date ASC, id ASC",
        [org_id, employee_id]
    )
    # Compute running net balance:
    # DEBIT (+): Company disburse advance/loan, or pay reimbursement -> employee owes more / payable settled
    # CREDIT (-): Employee repay advance/loan, or company approves expense claim -> employee owes less / company owes employee
    # PAYOUT: Informational payroll disbursement -> does NOT alter employee debt receivable balance
    running = 0
    results: list[dict[str, Any]] = []
    for r in rows:
        amt = int(r["amount_minor"])
        if r["direction"] == "DEBIT":
            running += amt
        elif r["direction"] == "CREDIT":
            running -= amt
        entry = dict(r)
        entry["currency"] = normalize_currency(r.get("currency")) or emp_currency
        entry["balance_after_minor"] = running
        results.append(entry)
    return list(reversed(results))


async def get_employee_financial_summary(
    db: TursoPipelineClient,
    org_id: int,
    employee_id: int,
) -> dict[str, Any]:
    await verify_child(db, org_id, "employees", employee_id)

    adv_row = await db.one(
        "SELECT COALESCE(SUM(amount_minor - repaid_amount_minor), 0) AS total_adv, COUNT(*) AS cnt FROM employee_advances WHERE org_id = ? AND employee_id = ? AND status = 'DISBURSED'",
        [org_id, employee_id]
    )
    loan_row = await db.one(
        "SELECT COALESCE(SUM(balance_minor), 0) AS total_loan, COUNT(*) AS cnt FROM employee_loans WHERE org_id = ? AND employee_id = ? AND status = 'ACTIVE'",
        [org_id, employee_id]
    )
    reim_row = await db.one(
        "SELECT COALESCE(SUM(amount_minor), 0) AS total_reim, COUNT(*) AS cnt FROM employee_reimbursements WHERE org_id = ? AND employee_id = ? AND status = 'APPROVED'",
        [org_id, employee_id]
    )
    req_adv = await db.one("SELECT COUNT(*) AS c FROM employee_advances WHERE org_id = ? AND employee_id = ? AND status = 'REQUESTED'", [org_id, employee_id])
    req_loan = await db.one("SELECT COUNT(*) AS c FROM employee_loans WHERE org_id = ? AND employee_id = ? AND status = 'REQUESTED'", [org_id, employee_id])
    req_reim = await db.one("SELECT COUNT(*) AS c FROM employee_reimbursements WHERE org_id = ? AND employee_id = ? AND status = 'SUBMITTED'", [org_id, employee_id])

    tot_adv = int(adv_row["total_adv"]) if adv_row else 0
    tot_loan = int(loan_row["total_loan"]) if loan_row else 0
    tot_reim = int(reim_row["total_reim"]) if reim_row else 0

    return {
        "employee_id": employee_id,
        "total_advance_balance_minor": tot_adv,
        "active_advances_count": int(adv_row["cnt"]) if adv_row else 0,
        "total_loan_balance_minor": tot_loan,
        "active_loans_count": int(loan_row["cnt"]) if loan_row else 0,
        "total_pending_reimbursement_minor": tot_reim,
        "pending_reimbursements_count": int(reim_row["cnt"]) if reim_row else 0,
        "net_receivable_minor": (tot_adv + tot_loan) - tot_reim,
        "pending_requests_count": (int(req_adv["c"]) if req_adv else 0) + (int(req_loan["c"]) if req_loan else 0) + (int(req_reim["c"]) if req_reim else 0),
    }


# =========================================================================
#  Phase 5: Payroll Calculation Engine & Payslip System
# =========================================================================

_PAYROLL_SNAPSHOT_FIELDS = (
    "run_number", "title", "period_start", "period_end", "pay_date", "currency",
    "notes", "meta_json", "employee_ids_json", "status", "total_gross_minor",
    "total_deductions_minor", "total_reimbursements_minor", "total_net_minor",
    "employees_count", "approved_by_user_id", "approved_date", "paid_date",
    "payment_reference",
)


def _add_payroll_snapshot_guard(uow: UnitOfWork, org_id: int, run: dict[str, Any]) -> None:
    """Abort the atomic batch if this run changed since it was read.

    The conditional insert writes no row when the snapshot matches. A mismatch
    attempts a NULL event_type, violating its existing NOT NULL constraint and
    rolling back the entire transaction before any payroll mutation runs.
    """
    predicates = " AND ".join(f"{field} IS ?" for field in _PAYROLL_SNAPSHOT_FIELDS)
    uow.add(
        "INSERT INTO events (event_type) SELECT NULL WHERE NOT EXISTS "
        f"(SELECT 1 FROM payroll_runs WHERE id = ? AND org_id = ? AND {predicates})",
        [run["id"], org_id, *(run[field] for field in _PAYROLL_SNAPSHOT_FIELDS)],
    )


async def _commit_guarded_payroll(uow: UnitOfWork) -> None:
    try:
        await uow.commit(atomic=True)
    except Exception as exc:
        if "NOT NULL constraint failed: events.event_type" in str(exc):
            raise HTTPException(status_code=409, detail="Payroll run changed; refresh and retry") from exc
        raise

async def save_payroll_run(
    db: TursoPipelineClient,
    org_id: int,
    payload: PayrollRunPayload,
    run_id: int | None = None,
    user_id: int | None = None,
) -> dict[str, Any]:
    uow = UnitOfWork(db, org_id)
    if run_id is None:
        employee_ids = payload.employee_ids
        if employee_ids is not None:
            eligible = await eligible_employees(db, org_id, payload.period_start, payload.period_end)
            try:
                select_eligible_employees(eligible, employee_ids)
            except InvalidPayrollScope as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
        run_number = payload.run_number or f"PAY-{payload.period_start[:7]}-{secrets.token_hex(2).upper()}"
        step = uow.add(
            "INSERT INTO payroll_runs (org_id, run_number, title, period_start, period_end, pay_date, currency, notes, meta_json, employee_ids_json, status) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT')",
            [org_id, run_number, payload.title, payload.period_start, payload.period_end, payload.pay_date,
             payload.currency, payload.notes, json.dumps(payload.meta_json), encode_employee_ids(employee_ids)],
        )
        uow.event("payroll.run_created", entity_type="payroll_runs", entity_id=Latest("payroll_runs"), payload=payload.model_dump())
        results = await uow.commit()
        final_id = results[step].last_insert_id
        if final_id is None:
            row = await db.one("SELECT MAX(id) AS id FROM payroll_runs WHERE org_id = ?", [org_id])
            final_id = int(row["id"])
    else:
        existing = await verify_child(db, org_id, "payroll_runs", run_id)
        if existing["status"] in ("APPROVED", "PAID"):
            raise HTTPException(status_code=400, detail="Cannot modify an approved or paid payroll run")
        saved_ids = _decode_payroll_run_scope(existing)
        employee_ids = payload.employee_ids if "employee_ids" in payload.model_fields_set else saved_ids
        if employee_ids is not None:
            eligible = await eligible_employees(db, org_id, payload.period_start, payload.period_end)
            try:
                select_eligible_employees(eligible, employee_ids)
            except InvalidPayrollScope as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
        changed_inputs = (
            employee_ids != saved_ids
            or payload.period_start != existing["period_start"]
            or payload.period_end != existing["period_end"]
            or payload.pay_date != existing["pay_date"]
            or payload.currency != existing["currency"]
        )
        existing_meta = json.loads(existing["meta_json"] or "{}")
        run_meta = {**existing_meta, **payload.meta_json} if "meta_json" in payload.model_fields_set else existing_meta
        _add_payroll_snapshot_guard(uow, org_id, existing)
        if changed_inputs:
            run_meta = {key: value for key, value in run_meta.items() if key not in ("exceptions", "overrides")}
            uow.add("DELETE FROM payslips WHERE org_id = ? AND payroll_run_id = ?", [org_id, run_id])
        uow.add(
            "UPDATE payroll_runs SET title = ?, period_start = ?, period_end = ?, pay_date = ?, currency = ?, "
            "notes = ?, meta_json = ?, employee_ids_json = ?, "
            + ("status = 'DRAFT', total_gross_minor = 0, total_deductions_minor = 0, "
               "total_reimbursements_minor = 0, total_net_minor = 0, employees_count = 0, " if changed_inputs else "")
            + "updated_at = datetime('now') WHERE id = ? AND org_id = ?",
            [payload.title, payload.period_start, payload.period_end, payload.pay_date, payload.currency,
             payload.notes, json.dumps(run_meta), encode_employee_ids(employee_ids), run_id, org_id],
        )
        uow.event("payroll.run_updated", entity_type="payroll_runs", entity_id=run_id, payload=payload.model_dump())
        await _commit_guarded_payroll(uow)
        final_id = run_id

    row = await verify_child(db, org_id, "payroll_runs", final_id)
    return _shape_payroll_run(row)


def _decode_payroll_run_scope(row: dict[str, Any]) -> list[int] | None:
    try:
        return decode_employee_ids(row.get("employee_ids_json"))
    except InvalidPayrollScope as exc:
        raise HTTPException(status_code=500, detail="Invalid saved payroll employee selection") from exc


def _shape_payroll_run(row: dict[str, Any]) -> dict[str, Any]:
    d = dict(row)
    d["employee_ids"] = _decode_payroll_run_scope(d)
    d.pop("employee_ids_json", None)
    if d.get("meta_json"):
        try:
            meta = json.loads(d["meta_json"]) if isinstance(d["meta_json"], str) else d["meta_json"]
            d["exceptions"] = meta.get("exceptions", [])
            d["overrides"] = meta.get("overrides", [])
        except Exception:
            d["exceptions"] = []
            d["overrides"] = []
    else:
        d["exceptions"] = []
        d["overrides"] = []
    return d


async def list_payroll_runs(
    db: TursoPipelineClient,
    org_id: int,
    status: str | None = None,
) -> list[dict[str, Any]]:
    sql = "SELECT * FROM payroll_runs WHERE org_id = ?"
    params: list[Any] = [org_id]
    if status:
        sql += " AND status = ?"
        params.append(status)
    sql += " ORDER BY period_end DESC, id DESC"
    rows = await db.query(sql, params)
    return [_shape_payroll_run(r) for r in rows]


async def get_payroll_run(
    db: TursoPipelineClient,
    org_id: int,
    run_id: int,
) -> dict[str, Any]:
    row = await verify_child(db, org_id, "payroll_runs", run_id)
    return _shape_payroll_run(row)


# Names that mean "the base pay itself". An earning component with one of these names, or one flagged
# base_pay when it was created for a new employee, mirrors the agreement rate and is already paid through it.
_BASE_PAY_COMPONENT_NAMES = {
    "basic salary", "basic", "base salary", "basic pay", "base pay", "base rate", "salary",
    "monthly salary", "hourly rate", "daily rate",
}
# How the less common pay types are paid:
# - hybrid, commission: a fixed base per period (may be 0) plus overtime and the agreement's extra pay
#   components; commission is entered as components (a fixed amount, or a percentage of base pay).
# - piece_rate: rate x pieces, where each approved hour logged in the timesheet counts as one piece.
# - project_fixed: the fee is paid once, in the run whose period contains the agreement's end date.


def _is_sunday(work_date: Any) -> bool:
    try:
        return datetime.strptime(str(work_date)[:10], "%Y-%m-%d").weekday() == 6
    except ValueError:
        return False


def _sunday_cost_factor(rate_res: dict[str, Any], work_date: Any) -> float:
    """Labour cost multiplier for a Sunday worked under an agreement with a sunday_multiplier (1.0 otherwise)."""
    if rate_res.get("rate_source") != "PAY_AGREEMENT" or not _is_sunday(work_date):
        return 1.0
    meta = rate_res.get("meta_json") or {}
    if isinstance(meta, str):
        try:
            meta = json.loads(meta) if meta else {}
        except ValueError:
            meta = {}
    try:
        mult = float(meta.get("sunday_multiplier") or 0)
    except (TypeError, ValueError):
        mult = 0.0
    return mult if mult > 0 else 1.0


def _is_base_pay_component(component: dict[str, Any]) -> bool:
    meta = component.get("meta_json")
    if isinstance(meta, str):
        try:
            meta = json.loads(meta) if meta else {}
        except ValueError:
            meta = {}
    if isinstance(meta, dict) and meta.get("base_pay"):
        return True
    return (component.get("name") or "").strip().lower() in _BASE_PAY_COMPONENT_NAMES


async def calculate_payroll_run(
    db: TursoPipelineClient,
    org_id: int,
    run_id: int,
    payload: PayrollRunCalculatePayload | None = None,
    user_id: int | None = None,
) -> dict[str, Any]:
    run = await verify_child(db, org_id, "payroll_runs", run_id)
    if run["status"] in ("APPROVED", "PAID"):
        raise HTTPException(status_code=400, detail="Cannot recalculate an approved or paid payroll run")

    period_start = run["period_start"]
    period_end = run["period_end"]

    # Process Admin Overrides
    override_ids = set(payload.override_entry_ids) if payload and payload.override_entry_ids else set()
    override_reason = (payload.override_reason if payload else "").strip()
    overrides_list = []
    if override_ids:
        overrides_list.append({
            "user_id": user_id,
            "timestamp": datetime.now().isoformat(),
            "reason": override_reason or "Payroll Admin Override",
            "entry_ids": list(override_ids),
        })

    # Revalidate the saved selection before queueing any replacement writes.
    employee_ids = _decode_payroll_run_scope(run)
    eligible = await eligible_employees(db, org_id, period_start, period_end)
    try:
        employees = select_eligible_employees(eligible, employee_ids)
    except InvalidPayrollScope as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    tot_gross = 0
    tot_deductions = 0
    tot_reimbursements = 0
    tot_net = 0
    exceptions: list[dict[str, Any]] = []

    uow = UnitOfWork(db, org_id)
    _add_payroll_snapshot_guard(uow, org_id, run)
    uow.add("DELETE FROM payslips WHERE org_id = ? AND payroll_run_id = ?", [org_id, run_id])

    # Calculate expected working days (Mon-Fri) in the pay period
    try:
        start_dt = datetime.strptime(period_start, "%Y-%m-%d").date()
        end_dt = datetime.strptime(period_end, "%Y-%m-%d").date()
        cur_dt = start_dt
        period_workdays = 0
        while cur_dt <= end_dt:
            if cur_dt.weekday() < 5:
                period_workdays += 1
            cur_dt += timedelta(days=1)
    except Exception:
        period_workdays = 20

    # Bulk fetch data for all eligible employees to avoid N+1 queries
    # 1. Compensations
    comps = await db.query(
        "SELECT * FROM employee_compensation WHERE org_id = ? AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?) ORDER BY employee_id, effective_from DESC",
        [org_id, period_end, period_start],
    )
    comp_by_emp = {}
    for c in comps:
        if c["employee_id"] not in comp_by_emp:
            comp_by_emp[c["employee_id"]] = c

    # 2. Compensation components
    comp_ids = [c["id"] for c in comp_by_emp.values()]
    components_by_comp_id = {}
    if comp_ids:
        placeholders = ",".join("?" for _ in comp_ids)
        all_components = await db.query(
            f"SELECT * FROM compensation_components WHERE compensation_id IN ({placeholders})",
            comp_ids
        )
        for c in all_components:
            components_by_comp_id.setdefault(c["compensation_id"], []).append(c)

    # 3. Timesheets
    all_timesheets = await db.query(
        "SELECT * FROM timesheets WHERE org_id = ? AND work_date >= ? AND work_date <= ? ORDER BY employee_id, work_date ASC, id ASC",
        [org_id, period_start, period_end],
    )
    timesheets_by_emp = {}
    for t in all_timesheets:
        timesheets_by_emp.setdefault(t["employee_id"], []).append(t)

    # 4. Unpaid Leaves
    all_unpaid_leaves = await db.query(
        "SELECT * FROM employee_leaves WHERE org_id = ? AND status = 'APPROVED' AND leave_type = 'UNPAID' AND start_date <= ? AND end_date >= ?",
        [org_id, period_end, period_start],
    )
    leaves_by_emp = {}
    for l in all_unpaid_leaves:
        leaves_by_emp.setdefault(l["employee_id"], []).append(l)

    # 5. Advances
    all_advances = await db.query(
        "SELECT * FROM employee_advances WHERE org_id = ? AND status IN ('DISBURSED', 'PARTIALLY_REPAID') AND (amount_minor - repaid_amount_minor) > 0",
        [org_id],
    )
    advances_by_emp = {}
    for a in all_advances:
        advances_by_emp.setdefault(a["employee_id"], []).append(a)

    # 6. Loans
    all_loans = await db.query(
        "SELECT * FROM employee_loans WHERE org_id = ? AND status = 'ACTIVE' AND balance_minor > 0",
        [org_id],
    )
    loans_by_emp = {}
    for l in all_loans:
        loans_by_emp.setdefault(l["employee_id"], []).append(l)

    # 7. Reimbursements
    all_reimbursements = await db.query(
        "SELECT * FROM employee_reimbursements WHERE org_id = ? AND status = 'APPROVED' AND payment_method = 'PAYROLL'",
        [org_id],
    )
    reimbursements_by_emp = {}
    for r in all_reimbursements:
        reimbursements_by_emp.setdefault(r["employee_id"], []).append(r)

    for emp in employees:
        emp_id = emp["id"]

        # Compensation lookup (effective-dated)
        comp = comp_by_emp.get(emp_id)

        components: list[dict[str, Any]] = []
        comp_meta: dict[str, Any] = {}
        if comp:
            pay_type = (comp["pay_type"] or "monthly_salary").lower()
            base_rate_minor = int(comp["rate_minor"])
            if pay_type == "annual_salary":
                # Paid in twelve parts; the rest of the run treats it like a monthly salary.
                base_rate_minor = int(round(base_rate_minor / 12))
            overtime_rate_minor = int(comp["overtime_rate_minor"])
            std_hours_day = float(comp["standard_hours_per_day"] or 8.0)
            std_hours_week = float(comp["standard_hours_per_week"] or 40.0)
            if comp["meta_json"]:
                try:
                    comp_meta = json.loads(comp["meta_json"])
                except Exception:
                    comp_meta = {}
            components = components_by_comp_id.get(comp["id"], [])
        else:
            pay_type = "monthly_salary"
            base_rate_minor = int(round(float(emp["salary"] or 0) * 100))
            overtime_rate_minor = 0
            std_hours_day = 8.0
            std_hours_week = 40.0

        project_fee_due = True
        if pay_type == "project_fixed":
            fee_end = str((comp or {}).get("effective_to") or "")[:10]
            if not fee_end:
                project_fee_due = False
                exceptions.append({
                    "type": "PROJECT_FEE_NO_END_DATE",
                    "employee_id": emp_id,
                    "employee_name": emp["name"],
                    "message": (
                        f"{emp['name']} has a fixed project fee with no end date, so nothing is paid. "
                        "Set the agreement's end date; the fee is paid in the run that contains it."
                    ),
                    "pay_type": pay_type,
                })
            else:
                project_fee_due = period_start <= fee_end <= period_end

        # Fetch all timesheets in the period for this employee
        all_emp_timesheets = timesheets_by_emp.get(emp_id, [])

        # Classify approved/overridden vs unapproved
        payable_timesheets = [
            t for t in all_emp_timesheets
            if t["status"] in ("APPROVED", "LOCKED") or t["id"] in override_ids
        ]
        unapproved_timesheets = [
            t for t in all_emp_timesheets
            if t["status"] not in ("APPROVED", "LOCKED") and t["id"] not in override_ids
        ]

        # Special Sunday pay (agreement meta_json "sunday_multiplier"): approved Sunday work is paid at that
        # multiple of the normal rate instead of regular/overtime, so it is taken out of the normal calculation.
        sunday_mult = 0.0
        try:
            sunday_mult = float(comp_meta.get("sunday_multiplier") or 0)
        except (TypeError, ValueError):
            sunday_mult = 0.0
        sunday_timesheets: list[dict[str, Any]] = []
        if sunday_mult > 0:
            sunday_timesheets = [t for t in payable_timesheets if _is_sunday(t["work_date"])]
            sunday_ids = {t["id"] for t in sunday_timesheets}
            payable_timesheets = [t for t in payable_timesheets if t["id"] not in sunday_ids]

        # Check for unapproved hours exception
        if unapproved_timesheets:
            unapp_hrs = sum(float(t["total_hours"] or (float(t["regular_hours"]) + float(t["overtime_hours"]))) for t in unapproved_timesheets)
            if unapp_hrs > 0:
                exceptions.append({
                    "type": "UNAPPROVED_HOURS",
                    "employee_id": emp_id,
                    "employee_name": emp["name"],
                    "message": f"{emp['name']} has {unapp_hrs:.1f} submitted but unapproved hours.",
                    "hours": unapp_hrs,
                    "entry_ids": [t["id"] for t in unapproved_timesheets],
                })

        # Check for pending overtime exception
        unapp_ot = sum(float(t["overtime_hours"]) for t in unapproved_timesheets if float(t["overtime_hours"]) > 0)
        if unapp_ot > 0:
            exceptions.append({
                "type": "PENDING_OVERTIME",
                "employee_id": emp_id,
                "employee_name": emp["name"],
                "message": f"{emp['name']} has {unapp_ot:.1f} overtime hours pending approval.",
                "hours": unapp_ot,
                "entry_ids": [t["id"] for t in unapproved_timesheets if float(t["overtime_hours"]) > 0],
            })

        # Check missing hours for salaried employees
        payable_total_hours = sum(float(t["total_hours"] or (float(t["regular_hours"]) + float(t["overtime_hours"]))) for t in payable_timesheets)
        expected_period_hours = period_workdays * std_hours_day
        if pay_type in ("monthly_salary", "monthly_with_lop"):
            if payable_total_hours < expected_period_hours:
                missing_h = round(expected_period_hours - payable_total_hours, 1)
                exceptions.append({
                    "type": "MISSING_TIMESHEET_HOURS",
                    "employee_id": emp_id,
                    "employee_name": emp["name"],
                    "message": f"{emp['name']} has {missing_h:.1f} expected hours not accounted for.",
                    "missing_hours": missing_h,
                    "expected_hours": expected_period_hours,
                    "logged_hours": payable_total_hours,
                })

        # Calculate Payable Units & Earnings based on pay_type
        line_items: list[dict[str, Any]] = []
        basic_pay = 0
        ot_pay = 0
        total_reg_hours = 0.0
        total_ot_hours = 0.0

        if pay_type == "hourly":
            # Group payable timesheets by resolved rate / project
            for t in payable_timesheets:
                t_reg = float(t["regular_hours"])
                t_ot = float(t["overtime_hours"])
                total_reg_hours += t_reg
                total_ot_hours += t_ot

                # Resolve worker rate for this specific entry (tier 1: worker+project, tier 2: worker+site, etc.)
                rate_res = await resolve_worker_rate(
                    db, org_id, emp_id, project_id=t.get("project_id"), work_date=t["work_date"], pay_basis="hourly",
                )
                entry_rate_minor = rate_res["rate_minor"]
                entry_rate_source = rate_res["source"]
                entry_rate_rule = rate_res["rule"]

                if t_reg > 0:
                    reg_amount = int(round(t_reg * entry_rate_minor))
                    basic_pay += reg_amount
                    proj_label = f" (Project #{t['project_id']})" if t.get("project_id") else ""
                    line_items.append({
                        "category": "EARNING",
                        "name": f"Regular Hourly Wages{proj_label}",
                        "amount_minor": reg_amount,
                        "unit": "HOURS",
                        "quantity": t_reg,
                        "base_rate_minor": entry_rate_minor,
                        "multiplier": 1.0,
                        "effective_rate_minor": entry_rate_minor,
                        "rate_source": entry_rate_source,
                        "rule_used": entry_rate_rule,
                        "source_type": "timesheet",
                        "source_ids": [t["id"]],
                        "work_dates": [t["work_date"]],
                        "reference_type": None,
                        "reference_id": None,
                    })

                if t_ot > 0:
                    ot_mult = float(comp.get("overtime_multiplier") or 1.5) if comp and comp.get("overtime_multiplier") else 1.5
                    effective_ot_rate = int(round(entry_rate_minor * ot_mult))
                    entry_ot_amount = int(round(t_ot * effective_ot_rate))
                    ot_pay += entry_ot_amount
                    line_items.append({
                        "category": "EARNING",
                        "name": f"Overtime Pay ({t_ot:.1f} hrs @ {ot_mult}x)",
                        "amount_minor": entry_ot_amount,
                        "unit": "HOURS",
                        "quantity": t_ot,
                        "base_rate_minor": entry_rate_minor,
                        "multiplier": ot_mult,
                        "effective_rate_minor": effective_ot_rate,
                        "rate_source": entry_rate_source,
                        "rule_used": f"Overtime {ot_mult}x Multiplier",
                        "source_type": "timesheet",
                        "source_ids": [t["id"]],
                        "work_dates": [t["work_date"]],
                        "reference_type": None,
                        "reference_id": None,
                    })

        elif pay_type == "daily":
            # Configurable daily qualification
            daily_full_th = float(comp_meta.get("daily_full_threshold", 8.0))
            daily_half_th = float(comp_meta.get("daily_half_threshold", 4.0))
            daily_method = comp_meta.get("daily_method", "THRESHOLD").upper()

            # Group hours by date
            hours_by_date: dict[str, list[dict[str, Any]]] = {}
            for t in payable_timesheets:
                dt_str = t["work_date"]
                hours_by_date.setdefault(dt_str, []).append(t)

            total_days_earned = 0.0
            for dt_str, day_entries in hours_by_date.items():
                day_hours = sum(float(e["total_hours"] or (float(e["regular_hours"]) + float(e["overtime_hours"]))) for e in day_entries)
                total_reg_hours += day_hours
                if daily_method == "PROPORTIONAL":
                    total_days_earned += round(day_hours / std_hours_day, 3)
                else:
                    if day_hours >= daily_full_th:
                        total_days_earned += 1.0
                    elif day_hours >= daily_half_th:
                        total_days_earned += 0.5

            rate_res = await resolve_worker_rate(db, org_id, emp_id, pay_basis="daily")
            daily_rate = rate_res["rate_minor"]
            basic_pay = int(round(total_days_earned * daily_rate))
            line_items.append({
                "category": "EARNING",
                "name": f"Daily Wages ({total_days_earned:.1f} days @ {daily_full_th}h full / {daily_half_th}h half)",
                "amount_minor": basic_pay,
                "unit": "DAYS",
                "quantity": total_days_earned,
                "base_rate_minor": daily_rate,
                "multiplier": 1.0,
                "effective_rate_minor": daily_rate,
                "rate_source": rate_res["source"],
                "rule_used": f"Daily Qualification ({daily_method})",
                "source_type": "timesheet",
                "source_ids": [t["id"] for t in payable_timesheets],
                "work_dates": list(hours_by_date.keys()),
                "reference_type": None,
                "reference_id": None,
            })

        elif pay_type == "shift":
            # Paid per approved shift
            shifts_by_type: dict[str, list[dict[str, Any]]] = {}
            for t in payable_timesheets:
                meta = json.loads(t["meta_json"]) if t.get("meta_json") else {}
                st = meta.get("shift_type") or t.get("shift_type") or "STANDARD"
                st = st.upper()
                shifts_by_type.setdefault(st, []).append(t)
                total_reg_hours += float(t["total_hours"] or 8.0)

            shift_rates_cfg = comp_meta.get("shift_rates", {})
            for st, st_entries in shifts_by_type.items():
                s_count = len(st_entries)
                if st in shift_rates_cfg:
                    s_rate = int(shift_rates_cfg[st])
                elif st == "NIGHT" and "night_rate_minor" in comp_meta:
                    s_rate = int(comp_meta["night_rate_minor"])
                else:
                    s_rate = base_rate_minor
                st_pay = s_count * s_rate
                basic_pay += st_pay
                line_items.append({
                    "category": "EARNING",
                    "name": f"{st.capitalize()} Shift Wages ({s_count} shifts)",
                    "amount_minor": st_pay,
                    "unit": "SHIFTS",
                    "quantity": float(s_count),
                    "base_rate_minor": s_rate,
                    "multiplier": 1.0,
                    "effective_rate_minor": s_rate,
                    "rate_source": "SHIFT_RATE",
                    "rule_used": f"Shift Type {st}",
                    "source_type": "timesheet",
                    "source_ids": [t["id"] for t in st_entries],
                    "work_dates": [t["work_date"] for t in st_entries],
                    "reference_type": None,
                    "reference_id": None,
                })

        elif pay_type in ("monthly_timesheet_hours", "monthly_hourly_prorated") or comp_meta.get("prorate_by_hours") or comp_meta.get("calculate_by_hours"):
            # Salaried monthly base divided per hour, calculated based on number of approved timesheet hours
            hourly_equiv = base_rate_minor / (float(expected_period_hours) or 160.0)
            emp_reg_hours = sum(float(t["regular_hours"]) for t in payable_timesheets)
            emp_ot_hours = sum(float(t["overtime_hours"]) for t in payable_timesheets)
            total_reg_hours = emp_reg_hours
            total_ot_hours = emp_ot_hours

            basic_pay = int(round(emp_reg_hours * hourly_equiv))
            line_items.append({
                "category": "EARNING",
                "name": f"Monthly Salary by Hours ({emp_reg_hours:.1f} hrs @ {hourly_equiv/100:.2f}/hr of {expected_period_hours:.1f}h base)",
                "amount_minor": basic_pay,
                "unit": "HOURS",
                "quantity": emp_reg_hours,
                "base_rate_minor": int(round(hourly_equiv)),
                "multiplier": 1.0,
                "effective_rate_minor": int(round(hourly_equiv)),
                "rate_source": "MONTHLY_HOURLY_PRORATION",
                "rule_used": f"Monthly Base divided by {expected_period_hours:.1f} standard hours",
                "source_type": "timesheet",
                "source_ids": [t["id"] for t in payable_timesheets],
                "work_dates": [t["work_date"] for t in payable_timesheets],
                "reference_type": None,
                "reference_id": None,
            })

            # Overtime for monthly salaried workers
            if emp_ot_hours > 0:
                if overtime_rate_minor > 0:
                    ot_eff_rate = overtime_rate_minor
                    ot_mult = 1.0
                else:
                    ot_mult = float(comp.get("overtime_multiplier") or 1.5) if comp and comp.get("overtime_multiplier") else 1.5
                    ot_eff_rate = int(round(hourly_equiv * ot_mult))
                ot_pay = int(round(emp_ot_hours * ot_eff_rate))
                line_items.append({
                    "category": "EARNING",
                    "name": f"Overtime Pay ({emp_ot_hours:.1f} hrs @ {ot_mult}x)",
                    "amount_minor": ot_pay,
                    "unit": "HOURS",
                    "quantity": emp_ot_hours,
                    "base_rate_minor": overtime_rate_minor if overtime_rate_minor > 0 else int(round(hourly_equiv)),
                    "multiplier": ot_mult,
                    "effective_rate_minor": ot_eff_rate,
                    "rate_source": "AGREEMENT" if overtime_rate_minor > 0 else "DEFAULT_RULE",
                    "rule_used": f"Overtime {ot_mult}x Multiplier",
                    "source_type": "timesheet",
                    "source_ids": [t["id"] for t in payable_timesheets if float(t["overtime_hours"]) > 0],
                    "work_dates": [t["work_date"] for t in payable_timesheets if float(t["overtime_hours"]) > 0],
                    "reference_type": None,
                    "reference_id": None,
                })

        elif pay_type == "piece_rate":
            pieces = sum(
                float(t["total_hours"] or (float(t["regular_hours"]) + float(t["overtime_hours"])))
                for t in payable_timesheets
            )
            basic_pay = int(round(pieces * base_rate_minor))
            total_reg_hours = pieces
            line_items.append({
                "category": "EARNING",
                "name": f"Piece Rate ({pieces:g} pieces)",
                "amount_minor": basic_pay,
                "unit": "PIECES",
                "quantity": pieces,
                "base_rate_minor": base_rate_minor,
                "multiplier": 1.0,
                "effective_rate_minor": base_rate_minor,
                "rate_source": "AGREEMENT",
                "rule_used": "Piece Rate x Pieces",
                "source_type": "timesheet",
                "source_ids": [t["id"] for t in payable_timesheets],
                "work_dates": [t["work_date"] for t in payable_timesheets],
                "reference_type": None,
                "reference_id": None,
            })

        elif pay_type == "project_fixed":
            basic_pay = base_rate_minor if project_fee_due else 0
            if basic_pay:
                line_items.append({
                    "category": "EARNING",
                    "name": "Fixed Project Fee",
                    "amount_minor": basic_pay,
                    "unit": "FIXED",
                    "quantity": 1.0,
                    "base_rate_minor": basic_pay,
                    "multiplier": 1.0,
                    "effective_rate_minor": basic_pay,
                    "rate_source": "AGREEMENT",
                    "rule_used": "Project Fee Paid At End Date",
                    "source_type": "agreement",
                    "source_ids": [comp["id"]] if comp else [],
                    "work_dates": [],
                    "reference_type": None,
                    "reference_id": None,
                })

        else:
            # MONTHLY_SALARY, MONTHLY_WITH_LOP, ANNUAL_SALARY (per month), COMMISSION and HYBRID (fixed base)
            basic_pay = base_rate_minor
            line_items.append({
                "category": "EARNING",
                "name": "Basic Monthly Salary",
                "amount_minor": basic_pay,
                "unit": "FIXED",
                "quantity": 1.0,
                "base_rate_minor": basic_pay,
                "multiplier": 1.0,
                "effective_rate_minor": basic_pay,
                "rate_source": "AGREEMENT",
                "rule_used": "Monthly Base Salary",
                "source_type": "agreement",
                "source_ids": [comp["id"]] if comp else [],
                "work_dates": [],
                "reference_type": None,
                "reference_id": None,
            })

            # Overtime for salaried employees (if approved)
            emp_ot_hours = sum(float(t["overtime_hours"]) for t in payable_timesheets)
            total_reg_hours = sum(float(t["regular_hours"]) for t in payable_timesheets)
            total_ot_hours = emp_ot_hours
            if emp_ot_hours > 0:
                hourly_equiv = base_rate_minor / (float(period_workdays * std_hours_day) or 160.0)
                if overtime_rate_minor > 0:
                    ot_pay = int(round(emp_ot_hours * overtime_rate_minor))
                    ot_eff_rate = overtime_rate_minor
                    ot_mult = 1.0
                else:
                    ot_eff_rate = int(round(hourly_equiv * 1.5))
                    ot_pay = int(round(emp_ot_hours * ot_eff_rate))
                    ot_mult = 1.5
                line_items.append({
                    "category": "EARNING",
                    "name": f"Overtime Pay ({emp_ot_hours:.1f} hrs)",
                    "amount_minor": ot_pay,
                    "unit": "HOURS",
                    "quantity": emp_ot_hours,
                    "base_rate_minor": overtime_rate_minor if overtime_rate_minor > 0 else int(round(hourly_equiv)),
                    "multiplier": ot_mult,
                    "effective_rate_minor": ot_eff_rate,
                    "rate_source": "AGREEMENT" if overtime_rate_minor > 0 else "DEFAULT_RULE",
                    "rule_used": "Overtime 1.5x Multiplier" if overtime_rate_minor == 0 else "Overtime Agreement Rate",
                    "source_type": "timesheet",
                    "source_ids": [t["id"] for t in payable_timesheets if float(t["overtime_hours"]) > 0],
                    "work_dates": [t["work_date"] for t in payable_timesheets if float(t["overtime_hours"]) > 0],
                    "reference_type": None,
                    "reference_id": None,
                })

        if sunday_timesheets:
            sunday_hours = sum(
                float(t["total_hours"] or (float(t["regular_hours"]) + float(t["overtime_hours"])))
                for t in sunday_timesheets
            )
            sunday_dates = sorted({str(t["work_date"])[:10] for t in sunday_timesheets})
            if pay_type == "daily":
                sunday_unit, sunday_qty, sunday_base = "DAYS", float(len(sunday_dates)), float(base_rate_minor)
            elif pay_type == "shift":
                sunday_unit, sunday_qty, sunday_base = "SHIFTS", float(len(sunday_timesheets)), float(base_rate_minor)
            elif pay_type == "hourly":
                sunday_unit, sunday_qty, sunday_base = "HOURS", sunday_hours, float(base_rate_minor)
            else:
                # Salaried: Sunday hours are a premium on the hourly equivalent of the monthly pay.
                sunday_unit, sunday_qty = "HOURS", sunday_hours
                sunday_base = base_rate_minor / (float(period_workdays * std_hours_day) or 160.0)
            sunday_amount = int(round(sunday_qty * sunday_base * sunday_mult))
            ot_pay += sunday_amount
            line_items.append({
                "category": "EARNING",
                "name": f"Sunday Pay ({sunday_qty:g} {sunday_unit.lower()} @ {sunday_mult:g}x)",
                "amount_minor": sunday_amount,
                "unit": sunday_unit,
                "quantity": sunday_qty,
                "base_rate_minor": int(round(sunday_base)),
                "multiplier": sunday_mult,
                "effective_rate_minor": int(round(sunday_base * sunday_mult)),
                "rate_source": "AGREEMENT",
                "rule_used": f"Sunday {sunday_mult:g}x Multiplier",
                "source_type": "timesheet",
                "source_ids": [t["id"] for t in sunday_timesheets],
                "work_dates": sunday_dates,
                "reference_type": None,
                "reference_id": None,
            })

        # Allowances from compensation components
        allowances = 0
        for c in components:
            if c["component_type"] == "EARNING":
                if _is_base_pay_component(c):
                    continue
                amt = int(c["amount_minor"]) or int(round(basic_pay * float(c.get("percentage") or 0) / 100.0))
                allowances += amt
                line_items.append({
                    "category": "EARNING",
                    "name": c["name"],
                    "amount_minor": amt,
                    "unit": "FIXED",
                    "quantity": 1.0,
                    "base_rate_minor": amt,
                    "multiplier": 1.0,
                    "effective_rate_minor": amt,
                    "rate_source": "AGREEMENT_COMPONENT",
                    "rule_used": "Compensation Component",
                    "source_type": "component",
                    "source_ids": [c["id"]],
                    "work_dates": [],
                    "reference_type": "component",
                    "reference_id": c["id"],
                })

        gross = basic_pay + allowances + ot_pay

        # Deductions
        statutory = 0
        for c in components:
            if c["component_type"] == "DEDUCTION":
                amt = int(c["amount_minor"]) or int(round(basic_pay * float(c.get("percentage") or 0) / 100.0))
                statutory += amt
                line_items.append({
                    "category": "DEDUCTION",
                    "name": c["name"],
                    "amount_minor": amt,
                    "unit": "FIXED",
                    "quantity": 1.0,
                    "base_rate_minor": amt,
                    "multiplier": 1.0,
                    "effective_rate_minor": amt,
                    "rate_source": "AGREEMENT_COMPONENT",
                    "rule_used": "Statutory Deduction",
                    "source_type": "component",
                    "source_ids": [c["id"]],
                    "work_dates": [],
                    "reference_type": "component",
                    "reference_id": c["id"],
                })

        # Loss of Pay (LOP) for MONTHLY_WITH_LOP
        lop_ded = 0
        if pay_type == "monthly_with_lop":
            unpaid_leaves = leaves_by_emp.get(emp_id, [])
            total_unpaid_days = 0.0
            leave_source_ids = []
            for lv in unpaid_leaves:
                leave_source_ids.append(lv["id"])
                l_start = max(datetime.strptime(lv["start_date"], "%Y-%m-%d").date(), datetime.strptime(period_start, "%Y-%m-%d").date())
                l_end = min(datetime.strptime(lv["end_date"], "%Y-%m-%d").date(), datetime.strptime(period_end, "%Y-%m-%d").date())
                diff_days = (l_end - l_start).days + 1
                if diff_days > 0:
                    total_unpaid_days += float(min(diff_days, lv["days_count"]))

            if total_unpaid_days > 0:
                lop_divisor = float(comp_meta.get("lop_divisor") or period_workdays or 30)
                daily_deduction_rate = int(round(base_rate_minor / lop_divisor))
                lop_ded = int(round(total_unpaid_days * daily_deduction_rate))
                line_items.append({
                    "category": "DEDUCTION",
                    "name": f"Loss of Pay (LOP - {total_unpaid_days:.1f} days / Divisor: {int(lop_divisor)})",
                    "amount_minor": lop_ded,
                    "unit": "DAYS",
                    "quantity": total_unpaid_days,
                    "base_rate_minor": daily_deduction_rate,
                    "multiplier": 1.0,
                    "effective_rate_minor": daily_deduction_rate,
                    "rate_source": "AGREEMENT_LOP",
                    "rule_used": f"Configurable LOP Divisor ({int(lop_divisor)})",
                    "source_type": "leave",
                    "source_ids": leave_source_ids,
                    "work_dates": [],
                    "reference_type": "leave",
                    "reference_id": leave_source_ids[0] if leave_source_ids else None,
                })

            # Missing timesheet hours LOP deduction (if configured)
            if comp_meta.get("deduct_missing_hours") or comp_meta.get("lop_basis") == "HOURLY":
                missing_h = max(0.0, round(expected_period_hours - payable_total_hours, 1))
                if missing_h > 0:
                    hourly_equiv = base_rate_minor / (float(expected_period_hours) or 160.0)
                    missing_hrs_ded = int(round(missing_h * hourly_equiv))
                    lop_ded += missing_hrs_ded
                    line_items.append({
                        "category": "DEDUCTION",
                        "name": f"Loss of Pay - Missing Hours ({missing_h:.1f} hrs @ {hourly_equiv/100:.2f}/hr)",
                        "amount_minor": missing_hrs_ded,
                        "unit": "HOURS",
                        "quantity": missing_h,
                        "base_rate_minor": int(round(hourly_equiv)),
                        "multiplier": 1.0,
                        "effective_rate_minor": int(round(hourly_equiv)),
                        "rate_source": "MISSING_TIMESHEET_HOURS",
                        "rule_used": f"Missing Timesheet Hours ({missing_h:.1f}h of {expected_period_hours:.1f}h expected)",
                        "source_type": "timesheet",
                        "source_ids": [t["id"] for t in payable_timesheets],
                        "work_dates": [],
                        "reference_type": None,
                        "reference_id": None,
                    })

        # Advance repayments
        advances = advances_by_emp.get(emp_id, [])
        adv_ded = 0
        for adv in advances:
            rem = int(adv["amount_minor"]) - int(adv["repaid_amount_minor"])
            method = adv["recovery_method"]
            if method == "NEXT_PAYROLL":
                ded = rem
            elif method == "INSTALLMENTS":
                meta = json.loads(adv["meta_json"]) if adv["meta_json"] else {}
                inst = max(1, int(meta.get("installments_count", 1)))
                ded = min(rem, math.ceil(int(adv["amount_minor"]) / inst))
            else:
                ded = 0
            if ded > 0:
                adv_ded += ded
                line_items.append({
                    "category": "DEDUCTION",
                    "name": f"Advance Repayment ({adv['advance_number']})",
                    "amount_minor": ded,
                    "unit": "FIXED",
                    "quantity": 1.0,
                    "base_rate_minor": ded,
                    "multiplier": 1.0,
                    "effective_rate_minor": ded,
                    "rate_source": "ADVANCE_RECOVERY",
                    "rule_used": f"Recovery Method {method}",
                    "source_type": "advance",
                    "source_ids": [adv["id"]],
                    "work_dates": [],
                    "reference_type": "advance",
                    "reference_id": adv["id"],
                })

        # Loan EMI deductions
        loans = loans_by_emp.get(emp_id, [])
        loan_ded = 0
        for loan in loans:
            if not loan["disbursed_date"]:
                continue
            meta = json.loads(loan["meta_json"]) if loan["meta_json"] else {}
            if meta.get("start_deduction_date") and meta["start_deduction_date"] > period_end:
                continue
            ded = min(int(loan["balance_minor"]), int(loan["monthly_installment_minor"]))
            if ded > 0:
                loan_ded += ded
                line_items.append({
                    "category": "DEDUCTION",
                    "name": f"Loan Installment ({loan['loan_number']})",
                    "amount_minor": ded,
                    "unit": "FIXED",
                    "quantity": 1.0,
                    "base_rate_minor": ded,
                    "multiplier": 1.0,
                    "effective_rate_minor": ded,
                    "rate_source": "LOAN_RECOVERY",
                    "rule_used": "Loan Monthly Installment",
                    "source_type": "loan",
                    "source_ids": [loan["id"]],
                    "work_dates": [],
                    "reference_type": "loan",
                    "reference_id": loan["id"],
                })

        tot_ded = min(gross, statutory + lop_ded + adv_ded + loan_ded)

        # Reimbursements
        claims = reimbursements_by_emp.get(emp_id, [])
        reim = 0
        for claim in claims:
            amt = int(claim["amount_minor"])
            reim += amt
            line_items.append({
                "category": "REIMBURSEMENT",
                "name": f"Reimbursement ({claim['claim_number']}): {claim['description']}",
                "amount_minor": amt,
                "unit": "FIXED",
                "quantity": 1.0,
                "base_rate_minor": amt,
                "multiplier": 1.0,
                "effective_rate_minor": amt,
                "rate_source": "REIMBURSEMENT_CLAIM",
                "rule_used": "Approved Expense Claim",
                "source_type": "reimbursement",
                "source_ids": [claim["id"]],
                "work_dates": [],
                "reference_type": "reimbursement",
                "reference_id": claim["id"],
            })

        net = gross - tot_ded + reim

        ps_num = f"PS-{run['run_number']}-{emp_id}"

        uow.add(
            "INSERT INTO payslips (org_id, payroll_run_id, employee_id, payslip_number, period_start, period_end, pay_date, currency, "
            "basic_salary_minor, allowances_minor, overtime_pay_minor, gross_pay_minor, statutory_deductions_minor, "
            "advance_deduction_minor, loan_deduction_minor, other_deductions_minor, total_deductions_minor, reimbursements_minor, "
            "net_pay_minor, regular_hours, overtime_hours, status, line_items_json, notes, meta_json) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, '', '{}')",
            [org_id, run_id, emp_id, ps_num, period_start, period_end, run["pay_date"], run["currency"],
             basic_pay, allowances, ot_pay, gross, statutory, adv_ded, loan_ded, lop_ded, tot_ded, reim, net,
             total_reg_hours, total_ot_hours, json.dumps(line_items)],
        )

        tot_gross += gross
        tot_deductions += tot_ded
        tot_reimbursements += reim
        tot_net += net

    # Update payroll_runs with meta_json containing exceptions and overrides
    run_meta = json.loads(run["meta_json"]) if run.get("meta_json") else {}
    run_meta["exceptions"] = exceptions
    if overrides_list:
        existing_overrides = run_meta.get("overrides", [])
        existing_overrides.extend(overrides_list)
        run_meta["overrides"] = existing_overrides

    uow.add(
        "UPDATE payroll_runs SET status = 'CALCULATED', total_gross_minor = ?, total_deductions_minor = ?, "
        "total_reimbursements_minor = ?, total_net_minor = ?, employees_count = ?, meta_json = ?, updated_at = datetime('now') "
        "WHERE id = ? AND org_id = ?",
        [tot_gross, tot_deductions, tot_reimbursements, tot_net, len(employees), json.dumps(run_meta), run_id, org_id],
    )
    if override_ids:
        uow.event("payroll.override_used", entity_type="payroll_runs", entity_id=run_id,
                  payload={"user_id": user_id, "reason": override_reason, "affected_entry_ids": list(override_ids)})

    uow.event("payroll.run_calculated", entity_type="payroll_runs", entity_id=run_id,
              payload={"total_gross_minor": tot_gross, "total_net_minor": tot_net, "employees_count": len(employees),
                       "exceptions_count": len(exceptions)})
    await _commit_guarded_payroll(uow)

    row = await verify_child(db, org_id, "payroll_runs", run_id)
    return _shape_payroll_run(row)


async def approve_payroll_run(
    db: TursoPipelineClient,
    org_id: int,
    run_id: int,
    user_id: int | None = None,
) -> dict[str, Any]:
    run = await verify_child(db, org_id, "payroll_runs", run_id)
    if run["status"] != "CALCULATED":
        raise HTTPException(status_code=400, detail=f"Cannot approve payroll run in status '{run['status']}'; must be 'CALCULATED'")

    uow = UnitOfWork(db, org_id)
    _add_payroll_snapshot_guard(uow, org_id, run)
    uow.add(
        "UPDATE payroll_runs SET status = 'APPROVED', approved_by_user_id = ?, approved_date = datetime('now'), "
        "updated_at = datetime('now') WHERE id = ? AND org_id = ?",
        [user_id, run_id, org_id],
    )
    uow.add(
        "UPDATE payslips SET status = 'APPROVED', updated_at = datetime('now') WHERE payroll_run_id = ? AND org_id = ?",
        [run_id, org_id],
    )
    uow.event("payroll.run_approved", entity_type="payroll_runs", entity_id=run_id, payload={"run_number": run["run_number"]})
    await _commit_guarded_payroll(uow)

    row = await verify_child(db, org_id, "payroll_runs", run_id)
    return _shape_payroll_run(row)


async def pay_payroll_run(
    db: TursoPipelineClient,
    org_id: int,
    run_id: int,
    payload: PayrollPayPayload,
    user_id: int | None = None,
) -> dict[str, Any]:
    run = await verify_child(db, org_id, "payroll_runs", run_id)
    if run["status"] != "APPROVED":
        raise HTTPException(status_code=400, detail=f"Cannot disburse/pay payroll run in status '{run['status']}'; must be 'APPROVED'")

    paid_date = payload.paid_date or datetime.now().strftime("%Y-%m-%d")

    payslips = await db.query("SELECT * FROM payslips WHERE org_id = ? AND payroll_run_id = ?", [org_id, run_id])

    uow = UnitOfWork(db, org_id)
    _add_payroll_snapshot_guard(uow, org_id, run)
    uow.add(
        "UPDATE payroll_runs SET status = 'PAID', paid_date = ?, payment_reference = ?, notes = ?, "
        "updated_at = datetime('now') WHERE id = ? AND org_id = ?",
        [paid_date, payload.payment_reference, payload.notes, run_id, org_id],
    )
    uow.add(
        "UPDATE payslips SET status = 'PAID', updated_at = datetime('now') WHERE payroll_run_id = ? AND org_id = ?",
        [run_id, org_id],
    )

    for ps in payslips:
        emp_id = ps["employee_id"]
        line_items = json.loads(ps["line_items_json"]) if ps["line_items_json"] else []

        run_curr = normalize_currency(run.get("currency")) or await _org_currency(db, org_id)

        for item in line_items:
            ref_type = item.get("reference_type")
            ref_id = item.get("reference_id")
            amt = int(item.get("amount_minor", 0))

            if ref_type == "advance" and ref_id:
                # Update advance
                uow.add(
                    "UPDATE employee_advances SET repaid_amount_minor = repaid_amount_minor + ?, "
                    "status = CASE WHEN (repaid_amount_minor + ?) >= amount_minor THEN 'REPAID' ELSE 'PARTIALLY_REPAID' END, "
                    "updated_at = datetime('now') WHERE id = ? AND org_id = ?",
                    [amt, amt, ref_id, org_id],
                )
                uow.add(
                    "INSERT INTO employee_ledger (org_id, employee_id, entry_date, entry_type, amount_minor, direction, reference_type, reference_id, notes, currency) "
                    "VALUES (?, ?, ?, 'ADVANCE_REPAYMENT', ?, 'CREDIT', 'advance', ?, ?, ?)",
                    [org_id, emp_id, paid_date, amt, ref_id, f"Deducted in payroll {run['run_number']}", run_curr],
                )
            elif ref_type == "loan" and ref_id:
                # Update loan
                uow.add(
                    "UPDATE employee_loans SET total_repaid_minor = total_repaid_minor + ?, "
                    "balance_minor = MAX(0, balance_minor - ?), "
                    "status = CASE WHEN (balance_minor - ?) <= 0 THEN 'PAID_OFF' ELSE 'ACTIVE' END, "
                    "updated_at = datetime('now') WHERE id = ? AND org_id = ?",
                    [amt, amt, amt, ref_id, org_id],
                )
                uow.add(
                    "INSERT INTO employee_ledger (org_id, employee_id, entry_date, entry_type, amount_minor, direction, reference_type, reference_id, notes, currency) "
                    "VALUES (?, ?, ?, 'LOAN_REPAYMENT', ?, 'CREDIT', 'loan', ?, ?, ?)",
                    [org_id, emp_id, paid_date, amt, ref_id, f"EMI deducted in payroll {run['run_number']}", run_curr],
                )
            elif ref_type == "reimbursement" and ref_id:
                # Settle reimbursement
                uow.add(
                    "UPDATE employee_reimbursements SET status = 'PAID', paid_date = ?, "
                    "updated_at = datetime('now') WHERE id = ? AND org_id = ?",
                    [paid_date, ref_id, org_id],
                )
                uow.add(
                    "INSERT INTO employee_ledger (org_id, employee_id, entry_date, entry_type, amount_minor, direction, reference_type, reference_id, notes, currency) "
                    "VALUES (?, ?, ?, 'REIMBURSEMENT_PAID', ?, 'DEBIT', 'reimbursement', ?, ?, ?)",
                    [org_id, emp_id, paid_date, amt, ref_id, f"Paid in payroll {run['run_number']}", run_curr],
                )

        # Net pay payout ledger entry (Informational payout; direction PAYOUT does not alter employee debt balance)
        net_pay = int(ps["net_pay_minor"])
        if net_pay > 0:
            uow.add(
                "INSERT INTO employee_ledger (org_id, employee_id, entry_date, entry_type, amount_minor, direction, reference_type, reference_id, notes, currency) "
                "VALUES (?, ?, ?, 'PAYROLL_NET_PAY', ?, 'PAYOUT', 'payroll', ?, ?, ?)",
                [org_id, emp_id, paid_date, net_pay, ps["id"], f"Net salary payout for {run['title']}", run_curr],
            )

    uow.event("payroll.run_paid", entity_type="payroll_runs", entity_id=run_id,
              payload={"paid_date": paid_date, "payment_reference": payload.payment_reference})
    await _commit_guarded_payroll(uow)

    row = await verify_child(db, org_id, "payroll_runs", run_id)
    return _shape_payroll_run(row)


async def cancel_payroll_run(
    db: TursoPipelineClient,
    org_id: int,
    run_id: int,
    user_id: int | None = None,
) -> dict[str, Any]:
    run = await verify_child(db, org_id, "payroll_runs", run_id)
    if run["status"] == "PAID":
        raise HTTPException(status_code=400, detail="Cannot cancel an already paid payroll run")

    uow = UnitOfWork(db, org_id)
    _add_payroll_snapshot_guard(uow, org_id, run)
    uow.add(
        "UPDATE payroll_runs SET status = 'CANCELLED', updated_at = datetime('now') WHERE id = ? AND org_id = ?",
        [run_id, org_id],
    )
    uow.add(
        "UPDATE payslips SET status = 'CANCELLED', updated_at = datetime('now') WHERE payroll_run_id = ? AND org_id = ?",
        [run_id, org_id],
    )
    uow.event("payroll.run_cancelled", entity_type="payroll_runs", entity_id=run_id, payload={"run_number": run["run_number"]})
    await _commit_guarded_payroll(uow)

    row = await verify_child(db, org_id, "payroll_runs", run_id)
    return _shape_payroll_run(row)


async def delete_payroll_run(
    db: TursoPipelineClient,
    org_id: int,
    run_id: int,
    user_id: int | None = None,
) -> None:
    run = await verify_child(db, org_id, "payroll_runs", run_id)
    if run["status"] in ("APPROVED", "PAID"):
        raise HTTPException(status_code=400, detail="Cannot delete an approved or paid payroll run; cancel it first if not paid")

    uow = UnitOfWork(db, org_id)
    _add_payroll_snapshot_guard(uow, org_id, run)
    uow.add("DELETE FROM payslips WHERE payroll_run_id = ? AND org_id = ?", [run_id, org_id])
    uow.add("DELETE FROM payroll_runs WHERE id = ? AND org_id = ?", [run_id, org_id])
    uow.event("payroll.run_deleted", entity_type="payroll_runs", entity_id=run_id, payload={"run_number": run["run_number"]})
    await _commit_guarded_payroll(uow)


def _shape_payslip(row: dict[str, Any]) -> dict[str, Any]:
    d = dict(row)
    if d.get("line_items_json"):
        try:
            d["line_items"] = json.loads(d["line_items_json"]) if isinstance(d["line_items_json"], str) else d["line_items_json"]
        except Exception:
            d["line_items"] = []
    else:
        d["line_items"] = []
    return d


async def list_payslips(
    db: TursoPipelineClient,
    org_id: int,
    run_id: int | None = None,
    employee_id: int | None = None,
) -> list[dict[str, Any]]:
    sql = (
        "SELECT ps.*, e.name AS employee_name, e.employee_code, pr.title AS payroll_title "
        "FROM payslips ps "
        "JOIN employees e ON e.id = ps.employee_id "
        "JOIN payroll_runs pr ON pr.id = ps.payroll_run_id "
        "WHERE ps.org_id = ?"
    )
    params: list[Any] = [org_id]
    if run_id is not None:
        sql += " AND ps.payroll_run_id = ?"
        params.append(run_id)
    if employee_id is not None:
        sql += " AND ps.employee_id = ?"
        params.append(employee_id)
    sql += " ORDER BY ps.period_end DESC, ps.id DESC"
    rows = await db.query(sql, params)
    return [_shape_payslip(r) for r in rows]


async def get_payslip(
    db: TursoPipelineClient,
    org_id: int,
    payslip_id: int,
) -> dict[str, Any]:
    row = await db.one(
        "SELECT ps.*, e.name AS employee_name, e.employee_code, e.role AS employee_role, "
        "e.department, pr.title AS payroll_title, pr.run_number "
        "FROM payslips ps "
        "JOIN employees e ON e.id = ps.employee_id "
        "JOIN payroll_runs pr ON pr.id = ps.payroll_run_id "
        "WHERE ps.id = ? AND ps.org_id = ?",
        [payslip_id, org_id]
    )
    if not row:
        raise HTTPException(status_code=404, detail="Payslip not found")
    return _shape_payslip(row)


async def update_payslip(
    db: TursoPipelineClient,
    org_id: int,
    payslip_id: int,
    payload: PayslipUpdatePayload,
    user_id: int | None = None,
) -> dict[str, Any]:
    ps = await verify_child(db, org_id, "payslips", payslip_id)
    if ps["status"] in ("APPROVED", "PAID"):
        raise HTTPException(status_code=400, detail="Cannot edit a payslip in an approved or paid payroll run")

    uow = UnitOfWork(db, org_id)
    uow.add(
        "UPDATE payslips SET notes = ?, updated_at = datetime('now') WHERE id = ? AND org_id = ?",
        [payload.notes, payslip_id, org_id],
    )
    uow.event("payslip.updated", entity_type="payslips", entity_id=payslip_id, payload={"payslip_number": ps["payslip_number"]})
    await uow.commit()

    return await get_payslip(db, org_id, payslip_id)
