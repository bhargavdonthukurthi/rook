from __future__ import annotations

import json
import re
import secrets
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException

import bcrypt

from .events import LAST_INSERT, Latest, UnitOfWork, current_actor, record_event  # noqa: F401  (record_event re-exported)
from .migrations import CURRENT_MODULE_IDS
from . import pii
from .money import DEFAULT_CURRENCY, compute_breakdown, currency_exponent, from_minor, line_total_minor, normalize_currency, to_minor
from .schemas import (
    ClientPayload, CustomTablePayload, DocumentPayload, EmployeePayload, ExpensePayload, LetterPayload,
    MilestonePayload, OrganizationPayload, PaymentPayload, ProjectPayload, TaxRatePayload,
)
from .turso import TursoPipelineClient


READ_ROLES = {"owner", "admin", "member", "viewer"}
EDIT_ROLES = {"owner", "admin", "member"}
MANAGE_ROLES = {"owner", "admin"}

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
        modules=("dashboard", "clients", "invoices", "payments", "team"),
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
    disallowed = set(requested) - BASE_MODULE_IDS - entitled_modules(plan_id)
    if disallowed:
        raise HTTPException(status_code=403, detail=f"Your plan does not include module(s): {sorted(disallowed)}")
    return set(requested) | BASE_MODULE_IDS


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


ROLE_RANK = {"viewer": 1, "member": 2, "admin": 3, "owner": 4}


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
        await require_org(db, user, org_id)
    org = await db.one("SELECT * FROM orgs WHERE id = ? AND status = 'active'", [org_id])
    if not org:
        raise HTTPException(status_code=404, detail="Organization not found")
    return org


async def update_organization(db: TursoPipelineClient, user: dict[str, Any], org_id: int, payload: OrganizationPayload) -> dict[str, Any]:
    await require_org(db, user, org_id, MANAGE_ROLES)
    uow = UnitOfWork(db, org_id)
    uow.add('''UPDATE orgs SET name=?, tagline=?, industry=?, address=?, phone=?, email=?, website=?,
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
    uow.event("org.settings_changed", entity_type="orgs", entity_id=org_id)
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
    rows = await db.query("SELECT * FROM employees WHERE org_id = ? ORDER BY created_at DESC, id DESC", [org_id])
    return [pii.shape_employee(row, pii.vault()) for row in rows]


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
        # A field the client left out, or sent back masked, keeps its stored value.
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


async def save_employee(db: TursoPipelineClient, org_id: int, payload: EmployeePayload, employee_id: int | None = None) -> dict[str, Any]:
    existing = await verify_child(db, org_id, "employees", employee_id) if employee_id is not None else None
    try:
        salary, national_id, passport_number, date_of_birth, pii_enc = _employee_pii_columns(payload, existing)
    except pii.PiiUnavailable:
        raise HTTPException(status_code=503, detail="Stored personal data cannot be decrypted; check PII_ENCRYPTION_KEY")
    values = [payload.name, payload.email, payload.phone, payload.role, payload.department, salary, payload.joining_date,
              payload.status, date_of_birth, payload.nationality, national_id, passport_number, payload.passport_expiry,
              json.dumps(payload.meta_json), pii_enc]
    uow = UnitOfWork(db, org_id)
    if employee_id is None:
        uow.add('''INSERT INTO employees (org_id, name, email, phone, role, department, salary, joining_date,
            status, date_of_birth, nationality, national_id, passport_number, passport_expiry, meta_json, pii_enc)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''', [org_id, *values])
        uow.event("employee.created", entity_type="employees", entity_id=Latest("employees"))
    else:
        uow.add('''UPDATE employees SET name=?, email=?, phone=?, role=?, department=?, salary=?, joining_date=?, status=?,
            date_of_birth=?, nationality=?, national_id=?, passport_number=?, passport_expiry=?, meta_json=?, pii_enc=?, updated_at=datetime('now')
            WHERE org_id = ? AND id = ?''', [*values, org_id, employee_id])
        uow.event("employee.updated", entity_type="employees", entity_id=employee_id)
    results = await uow.commit()
    new_id = employee_id if employee_id is not None else results[0].last_insert_id
    return pii.shape_employee(await verify_child(db, org_id, "employees", int(new_id)), pii.vault())


async def delete_employee(db: TursoPipelineClient, org_id: int, employee_id: int) -> None:
    await verify_child(db, org_id, "employees", employee_id)
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM attachments WHERE org_id = ? AND owner_type = 'employee' AND owner_id = ?", [org_id, employee_id])
    uow.add("DELETE FROM employees WHERE org_id = ? AND id = ?", [org_id, employee_id])
    uow.event("employee.deleted", entity_type="employees", entity_id=employee_id)
    await uow.commit()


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
    return (await db.one(f"SELECT {_ATTACHMENT_COLUMNS} FROM attachments WHERE id = ? AND org_id = ?", [results[0].last_insert_id, org_id])) or {}


async def delete_attachment(db: TursoPipelineClient, org_id: int, attachment_id: int) -> dict[str, Any]:
    # Returns the deleted row so the caller can remove the stored object.
    row = await verify_child(db, org_id, "attachments", attachment_id)
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM attachments WHERE id = ? AND org_id = ?", [attachment_id, org_id])
    uow.event("attachment.deleted", entity_type="attachments", entity_id=attachment_id)
    await uow.commit()
    return row


async def list_clients(db: TursoPipelineClient, org_id: int) -> list[dict[str, Any]]:
    return await db.query("SELECT * FROM clients WHERE org_id = ? ORDER BY created_at DESC, id DESC", [org_id])


async def save_client(db: TursoPipelineClient, org_id: int, payload: ClientPayload, client_id: int | None = None) -> dict[str, Any]:
    values = [payload.name, payload.contact_name, payload.email, payload.phone, payload.address, payload.industry, payload.website, payload.notes, payload.status, json.dumps(payload.meta_json)]
    uow = UnitOfWork(db, org_id)
    if client_id is None:
        uow.add('''INSERT INTO clients (org_id, name, contact_name, email, phone, address, industry, website, notes, status, meta_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''', [org_id, *values])
        uow.event("client.created", entity_type="clients", entity_id=Latest("clients"))
    else:
        await verify_child(db, org_id, "clients", client_id)
        uow.add('''UPDATE clients SET name=?, contact_name=?, email=?, phone=?, address=?, industry=?, website=?, notes=?, status=?, meta_json=?,
            updated_at=datetime('now') WHERE org_id = ? AND id = ?''', [*values, org_id, client_id])
        uow.event("client.updated", entity_type="clients", entity_id=client_id)
    results = await uow.commit()
    new_id = client_id if client_id is not None else results[0].last_insert_id
    return await verify_child(db, org_id, "clients", int(new_id))


async def delete_client(db: TursoPipelineClient, org_id: int, client_id: int) -> None:
    await verify_child(db, org_id, "clients", client_id)
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM clients WHERE org_id = ? AND id = ?", [org_id, client_id])
    uow.event("client.deleted", entity_type="clients", entity_id=client_id)
    await uow.commit()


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
        items.append({"description": item.description, "quantity": item.quantity, "unitPrice": item.unit_price, "type": item.type})
    return json.dumps(items), subtotal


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
) -> None:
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
    if quote.get("status") == "rejected":
        raise HTTPException(status_code=422, detail="A rejected quote cannot be converted")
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
    await _stage_document(uow, db, org_id, user_id, payload)
    uow.add("UPDATE documents SET retention_status='released', updated_at=datetime('now') WHERE id=? AND org_id=?", [invoice_id, org_id])
    uow.event("retention.released", entity_type="documents", entity_id=invoice_id,
              payload={"retention_amount": float(original.get("retention_amount") or 0)})
    results = await uow.commit()
    invoice = await verify_child(db, org_id, "documents", int(results[0].last_insert_id))
    return {"invoice": invoice, "original_invoice": await verify_child(db, org_id, "documents", invoice_id)}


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


async def list_letters(db: TursoPipelineClient, org_id: int) -> list[dict[str, Any]]:
    return await db.query("SELECT * FROM letters WHERE org_id=? ORDER BY created_at DESC, id DESC", [org_id])


async def create_letter(db: TursoPipelineClient, org_id: int, user_id: int, payload: LetterPayload, storage_key: str | None) -> dict[str, Any]:
    if payload.employee_id is not None:
        await verify_child(db, org_id, "employees", payload.employee_id)
    uow = UnitOfWork(db, org_id)
    uow.add('''INSERT INTO letters (org_id, employee_id, candidate_name, letter_type, issue_date, subject,
        signatory_name, signatory_title, details, meta_json, storage_key, created_by_user_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''', [org_id, payload.employee_id, payload.candidate_name,
        payload.letter_type, payload.issue_date, payload.subject, payload.signatory_name, payload.signatory_title,
        payload.details, json.dumps(payload.meta_json), storage_key, user_id])
    uow.event("letter.created", entity_type="letters", entity_id=Latest("letters"), payload={"letter_type": payload.letter_type})
    results = await uow.commit()
    return await verify_child(db, org_id, "letters", int(results[0].last_insert_id))


async def delete_letter(db: TursoPipelineClient, org_id: int, letter_id: int) -> dict[str, Any]:
    # Returns the deleted row so the caller can remove the stored PDF.
    letter = await verify_child(db, org_id, "letters", letter_id)
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM letters WHERE id=? AND org_id=?", [letter_id, org_id])
    uow.event("letter.deleted", entity_type="letters", entity_id=letter_id)
    await uow.commit()
    return letter


async def project_profitability(db: TursoPipelineClient, org_id: int, project_id: int) -> dict[str, Any]:
    """Revenue (issued invoices in the organization's currency), cost (logged expenses) and profit, exact in minor units."""
    currency = await _org_currency(db, org_id)
    exponent = currency_exponent(currency)
    revenue = await db.one(
        "SELECT COALESCE(SUM(total_minor),0) AS total FROM documents WHERE org_id=? AND project_id=? AND kind='invoice' AND currency=? AND status NOT IN ('draft', 'void')",
        [org_id, project_id, currency])
    costs = await db.one("SELECT COALESCE(SUM(amount_minor),0) AS total FROM project_expenses WHERE project_id=?", [project_id])
    revenue_minor, cost_minor = int((revenue or {}).get("total") or 0), int((costs or {}).get("total") or 0)
    return {"currency": currency, "revenue": from_minor(revenue_minor, exponent), "cost": from_minor(cost_minor, exponent),
            "profit": from_minor(revenue_minor - cost_minor, exponent), "revenue_minor": revenue_minor, "cost_minor": cost_minor,
            "profit_minor": revenue_minor - cost_minor}


async def dashboard(db: TursoPipelineClient, org_id: int) -> dict[str, Any]:
    counts = await db.one('''SELECT (SELECT COUNT(*) FROM employees WHERE org_id=?) AS employees,
        (SELECT COUNT(*) FROM documents WHERE org_id=? AND kind='quote') AS quotes,
        (SELECT COUNT(*) FROM documents WHERE org_id=? AND kind='invoice') AS invoices''', [org_id, org_id, org_id])
    retentions = await db.query("SELECT * FROM documents WHERE org_id=? AND kind='invoice' AND retention_percent > 0 AND retention_status='held' AND status != 'void' ORDER BY retention_release_date", [org_id])
    currency = await _org_currency(db, org_id)
    exponent = currency_exponent(currency)
    total_expenses = await db.one("SELECT COALESCE(SUM(e.amount_minor),0) AS total FROM project_expenses e JOIN projects p ON p.id=e.project_id WHERE p.org_id=?", [org_id])
    # Whole numbers in minor units; only invoices in the organization's own currency count towards a project's revenue,
    # because amounts in different currencies cannot be added.
    profit_rows = await db.query('''SELECT p.id, p.name, p.contract_value_minor, p.status, COALESCE(inv.revenue,0) AS revenue_minor,
        COALESCE(exp.cost,0) AS cost_minor FROM projects p
        LEFT JOIN (SELECT project_id, SUM(total_minor) AS revenue FROM documents WHERE org_id=? AND kind='invoice' AND currency=? AND status NOT IN ('draft', 'void') GROUP BY project_id) inv ON inv.project_id=p.id
        LEFT JOIN (SELECT project_id, SUM(amount_minor) AS cost FROM project_expenses GROUP BY project_id) exp ON exp.project_id=p.id
        WHERE p.org_id=? ORDER BY p.name''', [org_id, currency, org_id])
    profitability = [
        {**row, "currency": currency, "profit_minor": row["revenue_minor"] - row["cost_minor"],
         "contract_value": from_minor(row["contract_value_minor"], exponent), "revenue": from_minor(row["revenue_minor"], exponent),
         "cost": from_minor(row["cost_minor"], exponent), "profit": from_minor(row["revenue_minor"] - row["cost_minor"], exponent)}
        for row in profit_rows]

    # Pre-calculated aggregates so clients avoid downloading entire document tables
    doc_aggregates = await db.one('''SELECT
        COALESCE(SUM(CASE WHEN status NOT IN ('draft', 'void') THEN total ELSE 0 END), 0) AS total_invoiced,
        COALESCE(SUM(CASE WHEN status NOT IN ('draft', 'void') THEN balance_due ELSE 0 END), 0) AS total_outstanding,
        COALESCE(SUM(CASE WHEN status = 'paid_retention' AND retention_status = 'held' THEN retention_amount ELSE 0 END), 0) AS total_retention_locked,
        COALESCE(SUM(CASE WHEN status != 'void' AND strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now') THEN total ELSE 0 END), 0) AS month_billing
        FROM documents WHERE org_id = ? AND kind = 'invoice' ''', [org_id])

    # Amounts in different currencies must never be added together: report each currency on its own.
    by_currency = await db.query('''SELECT currency,
        COALESCE(SUM(total_minor), 0) AS total_invoiced_minor, COALESCE(SUM(balance_due_minor), 0) AS total_outstanding_minor
        FROM documents WHERE org_id = ? AND kind = 'invoice' AND status NOT IN ('draft', 'void') GROUP BY currency ORDER BY currency''', [org_id])

    recent_documents = await db.query(
        "SELECT * FROM documents WHERE org_id = ? ORDER BY created_at DESC, id DESC LIMIT 5",
        [org_id],
    )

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
