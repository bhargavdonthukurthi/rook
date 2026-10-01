from __future__ import annotations

import json
import secrets
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any

import bcrypt
from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.exception_handlers import http_exception_handler, request_validation_exception_handler
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware


from . import agent_tools as tools_builder
from . import apikeys, auth, automation, domain, pii, tenant
from .context import OrgContext, current_human, current_user, db_for, org_context, require_super_admin, security, settings_for, storage_for
from .idempotency import IdempotentRoute
from .migrations import migrate
from .observability import AxiomLoggingMiddleware, get_observability, log_event, logger
from .schemas import (
    ApiKeyPayload, ApplyPresetPayload, ClientPayload, DocumentPayload, EmployeePayload, ExpensePayload, FirebaseExchangeRequest, LetterPayload,
    LoginRequest, LogoutRequest, MemberInvitePayload, MemberPayload, MilestonePayload, ModuleUpdatePayload,
    OrganizationPayload, PaymentPayload, ProjectPayload, RefreshRequest, ResetPasswordPayload, StatusPayload,
    TaxRatePayload, UpdateMemberRolePayload,
)


from .settings import Settings, ensure_safe_jwt_secret, get_settings
from .storage import ObjectStorage
from .turso import TursoPipelineClient


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    ensure_safe_jwt_secret(settings)
    db = TursoPipelineClient(settings)
    storage = ObjectStorage(settings)
    observability = get_observability(settings)
    app.state.settings = settings
    app.state.db = db
    app.state.storage = storage
    app.state.observability = observability
    vault = pii.configure(settings)
    if not vault.enabled and settings.environment.strip().lower() not in {"development", "test"}:
        logger.warning("PII_ENCRYPTION_KEY is not set: employee personal data is stored unencrypted")
    if observability.is_configured:
        logger.info(f"Observability active: shipping events to Axiom dataset '{observability.dataset}'")
    else:
        logger.info("Observability in local fallback mode (AXIOM_TOKEN or AXIOM_DATASET not set)")
    if db.configured:
        await migrate(db)
    yield
    await observability.close()
    await db.close()
    await storage.close()


# Stable operation ids (the handler's name) are what agents and generated clients call tools by.
def _docs_enabled() -> bool:
    settings = get_settings()
    if settings.enable_api_docs is not None:
        return settings.enable_api_docs
    return settings.environment.strip().lower() in {"development", "test"}


# The interactive docs and the raw schema describe every route; production serves neither (set ENABLE_API_DOCS=true to override).
_DOCS = _docs_enabled()
app = FastAPI(title="Rook API", version="1.0.0", openapi_url="/api/v1/openapi.json" if _DOCS else None,
              docs_url="/docs" if _DOCS else None, redoc_url="/redoc" if _DOCS else None, lifespan=lifespan,
              generate_unique_id_function=lambda route: route.name)
app.router.route_class = IdempotentRoute   # must be set before any route is declared

origins = get_settings().cors_origin_list
if not origins or "*" in get_settings().cors_origins or get_settings().environment == "development":
    origins = ["*"]

app.add_middleware(AxiomLoggingMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True if "*" not in origins else False,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(ProxyHeadersMiddleware, trusted_hosts="*")


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception) -> Response:
    if isinstance(exc, HTTPException):
        return await http_exception_handler(request, exc)
    if isinstance(exc, RequestValidationError):
        return await request_validation_exception_handler(request, exc)

    import traceback

    tb = traceback.format_exc()
    request.state.error_message = str(exc)
    request.state.error_type = type(exc).__name__
    request.state.error_traceback = tb

    log_event(
        "unhandled_exception",
        {
            "method": request.method,
            "path": request.url.path,
            "client_host": request.client.host if request.client else None,
            "status_code": 500,
            "error": str(exc),
            "error_type": type(exc).__name__,
            "traceback": tb,
        },
        severity="error",
    )
    return JSONResponse(
        status_code=500,
        content={"detail": "Internal server error"},
    )



def object_key(org_id: int, kind: str, reference: str, suffix: str = "pdf") -> str:
    clean_suffix = "".join(char if char.isalnum() else "" for char in suffix.lstrip(".")).lower() or "bin"
    clean_kind = "".join(char if char.isalnum() or char in "_-" else "_" for char in kind).strip("_") or "files"
    safe = "".join(char if char.isalnum() or char in "_-" else "_" for char in reference).strip("_") or "document"
    return f"{org_id}/{clean_kind}/{safe}_{secrets.token_hex(6)}.{clean_suffix}"


async def _delete_replaced_object(storage: ObjectStorage, old_key: Any, *, keep: str | None) -> None:
    """After a file has been replaced, remove the one it replaced. Best effort: an orphaned object is harmless, a failed upload is not."""
    if not old_key or old_key == keep or not storage.configured:
        return
    try:
        await storage.delete(str(old_key))
    except Exception:
        logger.warning("could not delete replaced object %s", old_key)


def client_info(request: Request) -> tuple[str | None, str | None]:
    return (request.client.host if request.client else None, request.headers.get("user-agent"))


@app.get("/health", tags=["system"])
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/ready", tags=["system"])
async def ready(request: Request) -> dict[str, str]:
    db = db_for(request)
    if not db.configured:
        raise HTTPException(status_code=503, detail="Turso is not configured")
    await db.one("SELECT 1 AS healthy")
    return {"status": "ready"}


# ----- Authentication ------------------------------------------------------

@app.post("/api/v1/auth/login", tags=["auth"])
async def login(payload: LoginRequest, request: Request) -> dict[str, Any]:
    db, settings = db_for(request), settings_for(request)
    ip_address, user_agent = client_info(request)
    user = await auth.authenticate_password(db, payload.email, payload.password)
    if not user:
        await domain.record_event(db, org_id=None, event_type="auth.login_failed",
            payload={"email": payload.email}, ip_address=ip_address, user_agent=user_agent)
        log_event("auth.login_failed", {"email": payload.email, "ip": ip_address}, severity="warning")
        raise HTTPException(status_code=401, detail="Invalid username or password")
    await domain.record_event(db, org_id=None, event_type="auth.login_success", created_by_user_id=int(user["id"]),
        ip_address=ip_address, user_agent=user_agent)
    log_event("auth.login_success", {"user_id": int(user["id"]), "email": payload.email, "ip": ip_address})
    return {"tokens": await auth.issue_tokens(settings, db, int(user["id"])), "user": domain.serialize_user(user),
            "organizations": await domain.organizations_for_user(db, user)}


@app.post("/api/v1/auth/refresh", tags=["auth"])
async def refresh(payload: RefreshRequest, request: Request) -> dict[str, Any]:
    db = db_for(request)
    tokens = await auth.rotate_refresh_token(settings_for(request), db, payload.session_id, payload.refresh_token)
    session = await db.one("SELECT user_id FROM auth_sessions WHERE id = ?", [tokens["session_id"]])
    ip_address, user_agent = client_info(request)
    await domain.record_event(db, org_id=None, event_type="auth.token_refreshed",
        created_by_user_id=int(session["user_id"]) if session else None, ip_address=ip_address, user_agent=user_agent)
    return {"tokens": tokens}


@app.post("/api/v1/auth/logout", status_code=204, tags=["auth"])
async def logout(payload: LogoutRequest, request: Request, _: dict[str, Any] = Depends(current_human)) -> Response:
    db = db_for(request)
    await db.execute("UPDATE auth_sessions SET revoked_at = datetime('now') WHERE id = ?", [payload.session_id])
    await domain.record_event(db, org_id=None, event_type="auth.logout")
    log_event("auth.logout", {"session_id": payload.session_id})
    return Response(status_code=204)


@app.post("/api/v1/observability/test-event", tags=["system"])
async def test_observability_event(payload: dict[str, Any], request: Request, _: dict[str, Any] = Depends(require_super_admin)) -> dict[str, str]:
    event_name = str(payload.get("event_name", "custom.test_event"))
    severity = str(payload.get("severity", "info"))
    data = payload.get("data", {})
    if not isinstance(data, dict):
        data = {"value": data}
    log_event(event_name, data, severity=severity)
    return {"status": "dispatched", "event_name": event_name}


@app.get("/api/v1/observability/test-error", tags=["system"])
async def test_observability_error(_: dict[str, Any] = Depends(require_super_admin)) -> None:
    raise RuntimeError("Intentional test 500 error for Axiom observability verification")


@app.get("/api/v1/auth/me", tags=["auth"])
async def me(request: Request, user: dict[str, Any] = Depends(current_human)) -> dict[str, Any]:
    return {"user": domain.serialize_user(user), "organizations": await domain.organizations_for_user(db_for(request), user)}


@app.post("/api/v1/auth/firebase/exchange", tags=["auth"])
async def firebase_exchange(payload: FirebaseExchangeRequest, request: Request) -> dict[str, Any]:
    db, settings = db_for(request), settings_for(request)
    stage = "verify"
    try:
        claims = await auth.verify_firebase_token(settings, payload.id_token)
        email = str(claims.get("email") or "").strip()
        if not email:
            raise HTTPException(status_code=401, detail="Firebase identity has no email address")
        stage = "lookup"
        user = await db.one("SELECT * FROM users WHERE email = ? COLLATE NOCASE LIMIT 1", [email])
        if not user:
            raise HTTPException(status_code=404, detail="No account found for this email. Ask an admin to add you to an organization first.")
        if user.get("status") != "active":
            raise HTTPException(status_code=403, detail="User account is inactive")
        stage = "issue_tokens"
        tokens = await auth.issue_tokens(settings, db, int(user["id"]))
        ip_address, user_agent = client_info(request)
        await domain.record_event(db, org_id=None, event_type="auth.login_success", payload={"method": "firebase"},
            created_by_user_id=int(user["id"]), ip_address=ip_address, user_agent=user_agent)
        stage = "serialize"
        return {"tokens": tokens, "user": domain.serialize_user(user),
                "organizations": await domain.organizations_for_user(db, user)}
    except HTTPException:
        raise
    except Exception as exc:
        log_event("auth.firebase_exchange_failed", {"stage": stage, "error_type": type(exc).__name__}, severity="error")
        raise


# ----- Organizations and members ------------------------------------------

@app.get("/api/v1/organizations", tags=["organizations"])
async def organizations(request: Request, user: dict[str, Any] = Depends(current_human)) -> list[dict[str, Any]]:
    return await domain.organizations_for_user(db_for(request), user)


@app.post("/api/v1/organizations", tags=["organizations"])
async def create_organization(payload: OrganizationPayload, request: Request, user: dict[str, Any] = Depends(current_human)) -> dict[str, Any]:
    return await domain.create_organization(db_for(request), user, payload)


@app.get("/api/v1/organizations/{org_id}", tags=["organizations"])
async def get_organization(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES))) -> dict[str, Any]:
    return await domain.get_organization(db_for(request), user, org_id)


@app.put("/api/v1/organizations/{org_id}", tags=["organizations"])
async def update_organization(org_id: int, payload: OrganizationPayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES))) -> dict[str, Any]:
    return await domain.update_organization(db_for(request), user, org_id, payload)


@app.get("/api/v1/organizations/{org_id}/export", tags=["tenant"])
async def export_organization(org_id: int, request: Request, include_files: bool = Query(default=False), user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles={"owner"}))) -> Response:
    """Everything the organization owns, as one JSON document (owner only; audited)."""
    export = await tenant.export_org(db_for(request), org_id, include_files=include_files)
    return Response(content=tenant.export_bytes(export), media_type="application/json",
                    headers={"Content-Disposition": f'attachment; filename="rook-org-{org_id}-export.json"', "Cache-Control": "no-store"})


@app.delete("/api/v1/organizations/{org_id}", tags=["tenant"])
async def delete_organization(org_id: int, request: Request, confirm: str = Query(default=""), user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles={"owner"}))) -> dict[str, Any]:
    """Soft delete: the organization disappears at once and is purged after the grace period unless an owner restores it."""
    return await tenant.request_deletion(db_for(request), org_id, int(user["id"]), confirm, settings_for(request).org_deletion_grace_days)


@app.get("/api/v1/deleted-organizations", tags=["tenant"])
async def list_deleted_organizations(request: Request, user: dict[str, Any] = Depends(current_human)) -> list[dict[str, Any]]:
    return await tenant.list_pending_deletion(db_for(request), user, settings_for(request).org_deletion_grace_days)


@app.post("/api/v1/deleted-organizations/{deleted_org_id}/restore", tags=["tenant"])
async def restore_deleted_organization(deleted_org_id: int, request: Request, user: dict[str, Any] = Depends(current_human)) -> dict[str, Any]:
    return await tenant.restore_org(db_for(request), user, deleted_org_id)


@app.get("/api/v1/organizations/{org_id}/members", tags=["organizations"])
async def members(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES))) -> list[dict[str, Any]]:
    return await db_for(request).query('''SELECT u.id as user_id, u.username, u.display_name, u.email, m.role, m.joined_at
        FROM org_members m JOIN users u ON u.id=m.user_id WHERE m.org_id=? ORDER BY m.joined_at''', [org_id])


@app.post("/api/v1/organizations/{org_id}/members", tags=["organizations"])
async def add_member(org_id: int, payload: MemberPayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES))) -> dict[str, Any]:
    return await domain.add_member(db_for(request), org_id, ctx.role, int(user["id"]), payload)


@app.put("/api/v1/organizations/{org_id}/members/{user_id}/role", tags=["organizations"])
async def update_member_role(org_id: int, user_id: int, payload: UpdateMemberRolePayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES))) -> dict[str, Any]:
    return await domain.set_member_role(db_for(request), org_id, ctx.role, user_id, payload.role)


@app.put("/api/v1/organizations/{org_id}/members/{user_id}/password", tags=["organizations"])
async def reset_member_password(org_id: int, user_id: int, payload: ResetPasswordPayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES))) -> dict[str, Any]:
    return await domain.reset_member_password(
        db_for(request), org_id, ctx.role, user_id, payload.password, is_super_admin=int(user.get("is_super_admin") or 0) == 1)


@app.delete("/api/v1/organizations/{org_id}/members/{user_id}", status_code=204, tags=["organizations"])
async def remove_member(org_id: int, user_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES))) -> None:
    await domain.remove_member(db_for(request), org_id, ctx.role, user_id)


# ----- Module entitlements ---------------------------------------------------

@app.get("/api/v1/organizations/{org_id}/modules", tags=["organizations"])
async def get_org_modules(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES))) -> list[str]:
    return await domain.list_org_modules(db_for(request), org_id)


@app.put("/api/v1/organizations/{org_id}/modules", tags=["organizations"])
async def update_org_modules(org_id: int, payload: ModuleUpdatePayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES))) -> list[str]:
    return await domain.update_org_modules(db_for(request), org_id, payload.enabled_modules)


@app.post("/api/v1/organizations/{org_id}/apply-preset", tags=["organizations"])
async def apply_preset(org_id: int, payload: ApplyPresetPayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES))) -> dict[str, Any]:
    return await domain.apply_preset(db_for(request), org_id, payload.business_type, payload.enabled_modules, payload.dry_run)


# ----- API keys & agent tools ------------------------------------------------

@app.get("/api/v1/organizations/{org_id}/api-keys/scopes", tags=["api-keys"])
async def list_api_key_scopes(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES))) -> list[dict[str, str]]:
    return apikeys.scope_catalogue()


@app.get("/api/v1/organizations/{org_id}/api-keys", tags=["api-keys"])
async def list_api_keys(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES))) -> list[dict[str, Any]]:
    return await apikeys.list_api_keys(db_for(request), org_id)


@app.post("/api/v1/organizations/{org_id}/api-keys", tags=["api-keys"])
async def create_api_key(org_id: int, payload: ApiKeyPayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES))) -> dict[str, Any]:
    return await apikeys.create_api_key(db_for(request), org_id, int(user["id"]), payload.name, payload.scopes, payload.expires_in_days)


@app.delete("/api/v1/organizations/{org_id}/api-keys/{key_id}", status_code=204, tags=["api-keys"])
async def revoke_api_key(org_id: int, key_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES))) -> Response:
    await apikeys.revoke_api_key(db_for(request), org_id, key_id)
    return Response(status_code=204)


@app.get("/api/v1/organizations/{org_id}/agent-tools", tags=["agents"])
async def agent_tools(org_id: int, request: Request, scopes: list[str] | None = Query(default=None), user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES))) -> dict[str, Any]:
    """The tools (endpoints) an agent may call, with their schemas. A key sees only what its scopes allow."""
    principal = request.state.principal
    allowed = set(principal.key["scopes"]) if principal.kind == "agent" else None
    if scopes:
        allowed = set(scopes) if allowed is None else allowed & set(scopes)
    return tools_builder.build_tools(request.app.openapi(), allowed)


# ----- Drafts prepared by the automation worker (people decide; nothing is sent from here) -----------

@app.get("/api/v1/organizations/{org_id}/notification-drafts", tags=["automation"])
async def list_notification_drafts(org_id: int, request: Request, status: str | None = Query(default="pending"), limit: int = Query(default=100, ge=1, le=500), user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles={"owner", "admin", "member"}))) -> list[dict[str, Any]]:
    return await automation.list_drafts(db_for(request), org_id, status or None, limit)


@app.post("/api/v1/organizations/{org_id}/notification-drafts/{draft_id}/approve", tags=["automation"])
async def approve_notification_draft(org_id: int, draft_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES))) -> dict[str, Any]:
    return await automation.decide_draft(db_for(request), org_id, int(user["id"]), draft_id, "approved")


@app.post("/api/v1/organizations/{org_id}/notification-drafts/{draft_id}/dismiss", tags=["automation"])
async def dismiss_notification_draft(org_id: int, draft_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES))) -> dict[str, Any]:
    return await automation.decide_draft(db_for(request), org_id, int(user["id"]), draft_id, "dismissed")


# ----- Tax rates -------------------------------------------------------------

@app.get("/api/v1/organizations/{org_id}/tax-rates", tags=["settings"])
async def tax_rates(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES))) -> list[dict[str, Any]]:
    return await domain.list_tax_rates(db_for(request), org_id)


@app.post("/api/v1/organizations/{org_id}/tax-rates", tags=["settings"])
async def create_tax_rate(org_id: int, payload: TaxRatePayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES))) -> dict[str, Any]:
    return await domain.save_tax_rate(db_for(request), org_id, payload)


@app.put("/api/v1/organizations/{org_id}/tax-rates/{tax_rate_id}", tags=["settings"])
async def update_tax_rate(org_id: int, tax_rate_id: int, payload: TaxRatePayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES))) -> dict[str, Any]:
    return await domain.save_tax_rate(db_for(request), org_id, payload, tax_rate_id)


@app.delete("/api/v1/organizations/{org_id}/tax-rates/{tax_rate_id}", status_code=204, tags=["settings"])
async def delete_tax_rate(org_id: int, tax_rate_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES))) -> Response:
    await domain.delete_tax_rate(db_for(request), org_id, tax_rate_id)
    return Response(status_code=204)


# ----- Branding uploads -------------------------------------------------------

@app.post("/api/v1/organizations/{org_id}/branding/{asset_type}", tags=["settings"])
async def upload_branding_asset(org_id: int, asset_type: str, request: Request, file: UploadFile = File(...), user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES))) -> dict[str, Any]:
    if asset_type not in domain.BRANDING_COLUMNS:
        raise HTTPException(status_code=422, detail=f"asset_type must be one of {sorted(domain.BRANDING_COLUMNS)}")
    db, storage = db_for(request), storage_for(request)
    content = await file.read()
    if not content:
        raise HTTPException(status_code=422, detail="Uploaded file is empty")
    if not storage.configured:
        raise HTTPException(status_code=503, detail="Object storage is not configured")
    key = object_key(org_id, f"branding-{asset_type}", asset_type, suffix=(file.filename or "png").rsplit(".", 1)[-1])
    previous_url = (await db.one(f"SELECT {domain.BRANDING_COLUMNS[asset_type]} AS url FROM orgs WHERE id = ?", [org_id]) or {}).get("url")
    await storage.upload(key, content, file.content_type or "image/png")
    await domain.set_org_asset(db, org_id, asset_type, storage.url_for(key))
    await _delete_replaced_object(storage, storage.key_from_url(previous_url), keep=key)
    return await domain.get_organization(db, user, org_id)


# ----- Audit log --------------------------------------------------------------

@app.get("/api/v1/organizations/{org_id}/events", tags=["settings"])
async def events(
    org_id: int, request: Request,
    event_type: str | None = None, created_by_user_id: int | None = None,
    since: str | None = None, until: str | None = None, limit: int = 200,
    user: dict[str, Any] = Depends(current_user),
    ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES)),
) -> list[dict[str, Any]]:
    return await domain.list_events(db_for(request), org_id, event_type=event_type, created_by_user_id=created_by_user_id,
        since=since, until=until, limit=limit)


# ----- Employees, attachments, clients ------------------------------------

@app.get("/api/v1/organizations/{org_id}/employees", tags=["employees"])
async def employees(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES, modules=('employees',), strict_modules=True))) -> list[dict[str, Any]]:
    db = db_for(request)
    return await domain.list_employees(db, org_id)


@app.post("/api/v1/organizations/{org_id}/employees", tags=["employees"])
async def create_employee(org_id: int, payload: EmployeePayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=('employees',), strict_modules=True))) -> dict[str, Any]:
    db = db_for(request)
    return await domain.save_employee(db, org_id, payload)


@app.put("/api/v1/organizations/{org_id}/employees/{employee_id}", tags=["employees"])
async def update_employee(org_id: int, employee_id: int, payload: EmployeePayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=('employees',), strict_modules=True))) -> dict[str, Any]:
    db = db_for(request)
    await domain.verify_child(db, org_id, "employees", employee_id)
    return await domain.save_employee(db, org_id, payload, employee_id)


@app.get("/api/v1/organizations/{org_id}/employees/{employee_id}/pii", tags=["employees"])
async def get_employee_pii(org_id: int, employee_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES, modules=('employees',), strict_modules=True))) -> dict[str, Any]:
    """The unmasked record (salary, national id, passport number, date of birth). Owner/admin only; audited."""
    return await domain.get_employee_pii(db_for(request), org_id, employee_id)


@app.delete("/api/v1/organizations/{org_id}/employees/{employee_id}", status_code=204, tags=["employees"])
async def delete_employee(org_id: int, employee_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES, modules=('employees',), strict_modules=True))) -> Response:
    db = db_for(request)
    await domain.delete_employee(db, org_id, employee_id)
    return Response(status_code=204)


@app.get("/api/v1/organizations/{org_id}/employees/{employee_id}/attachments", tags=["attachments"])
async def attachments(org_id: int, employee_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES, modules=('employees',)))) -> list[dict[str, Any]]:
    db = db_for(request)
    await domain.verify_child(db, org_id, "employees", employee_id)
    return await db.query("SELECT id, owner_type, owner_id, filename, mime_type, size_bytes, created_at FROM attachments WHERE org_id=? AND owner_type='employee' AND owner_id=? ORDER BY created_at DESC, id DESC", [org_id, employee_id])


@app.post("/api/v1/organizations/{org_id}/employees/{employee_id}/attachments", tags=["attachments"])
async def upload_attachment(org_id: int, employee_id: int, request: Request, file: UploadFile = File(...), user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=('employees',)))) -> dict[str, Any]:
    db, storage, settings = db_for(request), storage_for(request), settings_for(request)
    await domain.verify_child(db, org_id, "employees", employee_id)
    content = await file.read(settings.max_attachment_bytes + 1)
    if len(content) > settings.max_attachment_bytes:
        raise HTTPException(status_code=413, detail="Attachments are limited to 5 MB")

    storage_key = None
    stored_bytes = None
    if storage.configured:
        suffix = (file.filename or "bin").rsplit(".", 1)[-1]
        storage_key = object_key(org_id, "attachments", f"emp_{employee_id}_{file.filename}", suffix=suffix)
        await storage.upload(storage_key, content, file.content_type or "application/octet-stream")
    else:
        stored_bytes = content

    return await domain.add_attachment(
        db, org_id, "employee", employee_id, filename=file.filename or "attachment",
        mime_type=file.content_type or "application/octet-stream", size_bytes=len(content),
        content=stored_bytes, storage_key=storage_key)


@app.get("/api/v1/organizations/{org_id}/attachments/{attachment_id}/content", tags=["attachments"])
async def attachment_content(org_id: int, attachment_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES, modules=('employees',)))) -> Response:
    db, storage = db_for(request), storage_for(request)
    row = await domain.verify_child(db, org_id, "attachments", attachment_id)
    storage_key = row.get("storage_key")
    if storage_key and storage.configured:
        data, mime = await storage.download(str(storage_key))
        return Response(content=data, media_type=mime or row.get("mime_type") or "application/octet-stream",
                        headers={"Content-Disposition": f'attachment; filename="{row.get("filename") or "attachment"}"'})
    data = await db.one("SELECT bytes FROM attachments WHERE id=? AND org_id=?", [attachment_id, org_id])
    return Response(content=(data or {}).get("bytes") or b"", media_type=row.get("mime_type") or "application/octet-stream",
                    headers={"Content-Disposition": f'attachment; filename="{row.get("filename") or "attachment"}"'})


@app.delete("/api/v1/organizations/{org_id}/attachments/{attachment_id}", status_code=204, tags=["attachments"])
async def delete_attachment(org_id: int, attachment_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES, modules=('employees',)))) -> Response:
    db, storage = db_for(request), storage_for(request)
    row = await domain.delete_attachment(db, org_id, attachment_id)
    storage_key = row.get("storage_key")
    if storage_key and storage.configured:
        try:
            await storage.delete(str(storage_key))
        except Exception:
            pass
    return Response(status_code=204)


@app.get("/api/v1/organizations/{org_id}/clients", tags=["clients"])
async def list_clients(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES, modules=('clients',)))) -> list[dict[str, Any]]:
    return await domain.list_clients(db_for(request), org_id)


@app.post("/api/v1/organizations/{org_id}/clients", tags=["clients"])
async def create_client(org_id: int, payload: ClientPayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=('clients',)))) -> dict[str, Any]:
    return await domain.save_client(db_for(request), org_id, payload)


@app.put("/api/v1/organizations/{org_id}/clients/{client_id}", tags=["clients"])
async def update_client(org_id: int, client_id: int, payload: ClientPayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=('clients',)))) -> dict[str, Any]:
    await domain.verify_child(db_for(request), org_id, "clients", client_id)
    return await domain.save_client(db_for(request), org_id, payload, client_id)


@app.delete("/api/v1/organizations/{org_id}/clients/{client_id}", status_code=204, tags=["clients"])
async def delete_client(org_id: int, client_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES, modules=('clients',)))) -> Response:
    await domain.delete_client(db_for(request), org_id, client_id)
    return Response(status_code=204)


@app.get("/api/v1/organizations/{org_id}/clients/{client_id}/overview", tags=["clients"])
async def get_client_overview(org_id: int, client_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES, modules=('clients',)))) -> dict[str, Any]:
    db = db_for(request)
    client = await domain.verify_child(db, org_id, "clients", client_id)
    enabled = await ctx.enabled_modules()
    documents: list[dict[str, Any]] = []
    for kind, module_id in (("quote", "quotes"), ("invoice", "invoices")):
        if module_id in enabled:
            documents += await domain.list_documents(db, org_id, kind, client_id)
    projects = await domain.list_projects(db, org_id, client_id) if "projects" in enabled else []
    return {"client": client, "projects": projects, "documents": documents}


# ----- Projects ------------------------------------------------------------

@app.get("/api/v1/organizations/{org_id}/projects", tags=["projects"])
async def list_projects(org_id: int, request: Request, client_id: int | None = None, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES, modules=('projects',)))) -> list[dict[str, Any]]:
    return await domain.list_projects(db_for(request), org_id, client_id)


@app.post("/api/v1/organizations/{org_id}/projects", tags=["projects"])
async def create_project(org_id: int, payload: ProjectPayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=('projects',)))) -> dict[str, Any]:
    return await domain.save_project(db_for(request), org_id, payload)


@app.get("/api/v1/organizations/{org_id}/projects/{project_id}", tags=["projects"])
async def get_project(org_id: int, project_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES, modules=('projects',)))) -> dict[str, Any]:
    db = db_for(request)
    return await domain.verify_child(db, org_id, "projects", project_id)


@app.put("/api/v1/organizations/{org_id}/projects/{project_id}", tags=["projects"])
async def update_project(org_id: int, project_id: int, payload: ProjectPayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=('projects',)))) -> dict[str, Any]:
    db = db_for(request)
    await domain.verify_child(db, org_id, "projects", project_id)
    return await domain.save_project(db, org_id, payload, project_id)


@app.delete("/api/v1/organizations/{org_id}/projects/{project_id}", status_code=204, tags=["projects"])
async def delete_project(org_id: int, project_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES, modules=('projects',)))) -> Response:
    await domain.delete_project(db_for(request), org_id, project_id)
    return Response(status_code=204)


@app.get("/api/v1/organizations/{org_id}/projects/{project_id}/milestones", tags=["projects"])
async def list_milestones(org_id: int, project_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES, modules=('projects',)))) -> list[dict[str, Any]]:
    return await domain.list_milestones(db_for(request), org_id, project_id)


@app.post("/api/v1/organizations/{org_id}/projects/{project_id}/milestones", tags=["projects"])
async def create_milestone(org_id: int, project_id: int, payload: MilestonePayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=('projects',)))) -> dict[str, Any]:
    return await domain.save_milestone(db_for(request), org_id, project_id, payload)


@app.put("/api/v1/organizations/{org_id}/projects/{project_id}/milestones/{milestone_id}", tags=["projects"])
async def update_milestone(org_id: int, project_id: int, milestone_id: int, payload: MilestonePayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=('projects',)))) -> dict[str, Any]:
    return await domain.save_milestone(db_for(request), org_id, project_id, payload, milestone_id)


@app.delete("/api/v1/organizations/{org_id}/projects/{project_id}/milestones/{milestone_id}", status_code=204, tags=["projects"])
async def delete_milestone(org_id: int, project_id: int, milestone_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES, modules=('projects',)))) -> Response:
    await domain.delete_milestone(db_for(request), org_id, milestone_id, project_id=project_id)
    return Response(status_code=204)


@app.delete("/api/v1/organizations/{org_id}/milestones/{milestone_id}", status_code=204, tags=["projects"])
async def delete_milestone_by_id(org_id: int, milestone_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES, modules=('projects',)))) -> Response:
    await domain.delete_milestone(db_for(request), org_id, milestone_id)
    return Response(status_code=204)


@app.get("/api/v1/organizations/{org_id}/projects/{project_id}/expenses", tags=["projects"])
async def list_expenses(org_id: int, project_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES, modules=('projects',)))) -> list[dict[str, Any]]:
    return await domain.list_expenses(db_for(request), org_id, project_id)


@app.post("/api/v1/organizations/{org_id}/projects/{project_id}/expenses", tags=["projects"])
async def create_expense(org_id: int, project_id: int, payload: ExpensePayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=('projects',)))) -> dict[str, Any]:
    return await domain.save_expense(db_for(request), org_id, project_id, payload)


@app.put("/api/v1/organizations/{org_id}/projects/{project_id}/expenses/{expense_id}", tags=["projects"])
async def update_expense(org_id: int, project_id: int, expense_id: int, payload: ExpensePayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=('projects',)))) -> dict[str, Any]:
    return await domain.save_expense(db_for(request), org_id, project_id, payload, expense_id)


@app.delete("/api/v1/organizations/{org_id}/projects/{project_id}/expenses/{expense_id}", status_code=204, tags=["projects"])
async def delete_expense(org_id: int, project_id: int, expense_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES, modules=('projects',)))) -> Response:
    await domain.delete_expense(db_for(request), org_id, expense_id, project_id=project_id)
    return Response(status_code=204)


@app.delete("/api/v1/organizations/{org_id}/expenses/{expense_id}", status_code=204, tags=["projects"])
async def delete_expense_by_id(org_id: int, expense_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES, modules=('projects',)))) -> Response:
    await domain.delete_expense(db_for(request), org_id, expense_id)
    return Response(status_code=204)


@app.get("/api/v1/organizations/{org_id}/projects/{project_id}/profitability", tags=["projects"])
async def get_project_profitability(org_id: int, project_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES, modules=('projects',)))) -> dict[str, Any]:
    db = db_for(request)
    await domain.verify_child(db, org_id, "projects", project_id)
    return await domain.project_profitability(db, org_id, project_id)


# ----- Quotes, invoices, payments, PDFs -----------------------------------

def document_module(kind: object) -> str:
    return "quotes" if kind == "quote" else "invoices"


@app.get("/api/v1/organizations/{org_id}/documents", tags=["documents"])
async def list_documents(org_id: int, kind: str, request: Request, client_id: int | None = None, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES))) -> list[dict[str, Any]]:
    if kind not in {"quote", "invoice"}:
        raise HTTPException(status_code=422, detail="kind must be quote or invoice")
    await ctx.require_module(document_module(kind))
    return await domain.list_documents(db_for(request), org_id, kind, client_id)


@app.post("/api/v1/organizations/{org_id}/documents", tags=["documents"])
async def create_document(org_id: int, payload: DocumentPayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES))) -> dict[str, Any]:
    await ctx.require_module(document_module(payload.kind))
    return await domain.save_document(db_for(request), org_id, int(user["id"]), payload)


@app.get("/api/v1/organizations/{org_id}/documents/{document_id}", tags=["documents"])
async def get_document(org_id: int, document_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES))) -> dict[str, Any]:
    db = db_for(request)
    row = await domain.verify_child(db, org_id, "documents", document_id)
    await ctx.require_module(document_module(row.get("kind")))
    return row


@app.put("/api/v1/organizations/{org_id}/documents/{document_id}", tags=["documents"])
async def update_document(org_id: int, document_id: int, payload: DocumentPayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES))) -> dict[str, Any]:
    db = db_for(request)
    previous = await domain.verify_child(db, org_id, "documents", document_id)
    await ctx.require_module(document_module(previous.get("kind")))
    return await domain.save_document(db, org_id, int(user["id"]), payload, document_id)


@app.patch("/api/v1/organizations/{org_id}/documents/{document_id}/status", tags=["documents"])
async def update_document_status(org_id: int, document_id: int, payload: StatusPayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES))) -> dict[str, Any]:
    db = db_for(request)
    document_row = await domain.verify_child(db, org_id, "documents", document_id)
    await ctx.require_module(document_module(document_row.get("kind")))
    return await domain.set_document_status(db, org_id, document_id, payload.status)


@app.get("/api/v1/organizations/{org_id}/documents/{document_id}/transitions", tags=["documents"])
async def get_document_transitions(org_id: int, document_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES))) -> dict[str, Any]:
    result = await domain.document_transitions(db_for(request), org_id, document_id)
    await ctx.require_module(document_module(result["kind"]))
    return result


@app.post("/api/v1/organizations/{org_id}/documents/{document_id}/pdf", tags=["files"])
async def upload_document_pdf(org_id: int, document_id: int, request: Request, file: UploadFile = File(...), user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES))) -> dict[str, Any]:
    db, storage = db_for(request), storage_for(request)
    document_row = await domain.verify_child(db, org_id, "documents", document_id)
    await ctx.require_module(document_module(document_row.get("kind")))
    data = await file.read()
    if not data:
        raise HTTPException(status_code=422, detail="PDF upload is empty")
    key = object_key(org_id, str(document_row["kind"]), str(document_row.get("reference") or document_id)) if storage.configured else None
    if storage.configured and key:
        await storage.upload(key, data, file.content_type or "application/pdf")
    try:
        saved = await domain.set_document_pdf(db, org_id, document_id, key)
    except Exception:
        if key:
            await storage.delete(key)
        raise
    await _delete_replaced_object(storage, document_row.get("storage_key"), keep=key)
    return saved


@app.get("/api/v1/organizations/{org_id}/documents/{document_id}/pdf", tags=["files"])
async def document_pdf(org_id: int, document_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES))) -> Response:
    db, storage = db_for(request), storage_for(request)
    document_row = await domain.verify_child(db, org_id, "documents", document_id)
    await ctx.require_module(document_module(document_row.get("kind")))
    if not document_row.get("storage_key"):
        raise HTTPException(status_code=404, detail="Document PDF not found")
    content, content_type = await storage.download(str(document_row["storage_key"]))
    return Response(content=content, media_type=content_type, headers={"Content-Disposition": f'attachment; filename="{document_row.get("reference") or "document"}.pdf"'})


@app.post("/api/v1/organizations/{org_id}/quotes/{quote_id}/convert-to-invoice", tags=["workflows"])
async def convert_quote(org_id: int, quote_id: int, payload: DocumentPayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES, modules=('quotes', 'invoices')))) -> dict[str, Any]:
    if payload.kind != "invoice":
        raise HTTPException(status_code=422, detail="Conversion payload must be an invoice")
    return await domain.convert_quote_to_invoice(db_for(request), org_id, int(user["id"]), quote_id, payload)


@app.post("/api/v1/organizations/{org_id}/quotes/{quote_id}/create-project", tags=["workflows"])
async def quote_to_project(org_id: int, quote_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=('quotes', 'projects')))) -> dict[str, Any]:
    return await domain.create_project_from_quote(db_for(request), org_id, quote_id)


@app.post("/api/v1/organizations/{org_id}/projects/{project_id}/milestones/{milestone_id}/invoice", tags=["workflows"])
async def milestone_invoice(org_id: int, project_id: int, milestone_id: int, payload: DocumentPayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=('projects', 'invoices')))) -> dict[str, Any]:
    if payload.kind != "invoice" or payload.project_id != project_id:
        raise HTTPException(status_code=422, detail="Milestone invoice must target this project")
    return await domain.create_milestone_invoice(db_for(request), org_id, int(user["id"]), project_id, milestone_id, payload)


@app.post("/api/v1/organizations/{org_id}/invoices/{invoice_id}/retention-release", tags=["workflows"])
async def retention_release(org_id: int, invoice_id: int, payload: DocumentPayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=('invoices',)))) -> dict[str, Any]:
    if payload.kind != "invoice" or payload.retention_percent != 0:
        raise HTTPException(status_code=422, detail="Retention release must be a zero-retention invoice")
    return await domain.release_retention(db_for(request), org_id, int(user["id"]), invoice_id, payload)


@app.get("/api/v1/organizations/{org_id}/invoices/{invoice_id}/payments", tags=["payments"])
async def list_invoice_payments(org_id: int, invoice_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES, modules=('payments',)))) -> list[dict[str, Any]]:
    return await domain.list_payments(db_for(request), org_id, invoice_id)


@app.post("/api/v1/organizations/{org_id}/invoices/{invoice_id}/payments", tags=["payments"])
async def record_payment(org_id: int, invoice_id: int, payload: PaymentPayload, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=('payments',)))) -> dict[str, Any]:
    return await domain.add_payment(db_for(request), org_id, invoice_id, payload)


@app.delete("/api/v1/organizations/{org_id}/payments/{payment_id}", status_code=204, tags=["payments"])
async def remove_payment(org_id: int, payment_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES, modules=('payments',)))) -> Response:
    await domain.delete_payment(db_for(request), org_id, payment_id)
    return Response(status_code=204)


@app.get("/api/v1/organizations/{org_id}/payments", tags=["payments"])
async def list_payments(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES, modules=('payments',)))) -> list[dict[str, Any]]:
    return await domain.list_payments(db_for(request), org_id)


# ----- Letters and analytics ----------------------------------------------

@app.get("/api/v1/organizations/{org_id}/letters", tags=["letters"])
async def letters(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES, modules=('letters',)))) -> list[dict[str, Any]]:
    return await domain.list_letters(db_for(request), org_id)


@app.post("/api/v1/organizations/{org_id}/letters", tags=["letters"])
async def upload_letter(org_id: int, request: Request, metadata: str = Form(...), file: UploadFile = File(...), user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.EDIT_ROLES, modules=('letters',)))) -> dict[str, Any]:
    db, storage = db_for(request), storage_for(request)
    try:
        payload = LetterPayload.model_validate_json(metadata)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Invalid letter metadata") from exc
    content = await file.read()
    if not content:
        raise HTTPException(status_code=422, detail="Letter PDF is empty")
    key = object_key(org_id, "letters", f"{payload.letter_type}_{payload.candidate_name}") if storage.configured else None
    if storage.configured and key:
        await storage.upload(key, content, file.content_type or "application/pdf")
    try:
        letter = await domain.create_letter(db, org_id, int(user["id"]), payload, key)
        if payload.employee_id is not None and len(content) <= settings_for(request).max_attachment_bytes:
            await domain.add_attachment(
                db, org_id, "employee", payload.employee_id, filename=f"{payload.letter_type}.pdf",
                mime_type=file.content_type or "application/pdf", size_bytes=len(content),
                content=None if key else content, storage_key=key)
        return letter
    except Exception:
        if key:
            await storage.delete(key)
        raise


@app.get("/api/v1/organizations/{org_id}/letters/{letter_id}/pdf", tags=["letters"])
async def letter_pdf(org_id: int, letter_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES, modules=('letters',)))) -> Response:
    db, storage = db_for(request), storage_for(request)
    letter = await domain.verify_child(db, org_id, "letters", letter_id)
    if not letter.get("storage_key"):
        raise HTTPException(status_code=404, detail="Letter PDF not found")
    content, content_type = await storage.download(str(letter["storage_key"]))
    return Response(content=content, media_type=content_type, headers={"Content-Disposition": f'attachment; filename="letter_{letter_id}.pdf"'})


@app.delete("/api/v1/organizations/{org_id}/letters/{letter_id}", status_code=204, tags=["letters"])
async def delete_letter(org_id: int, letter_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.MANAGE_ROLES, modules=('letters',)))) -> Response:
    db, storage = db_for(request), storage_for(request)
    letter = await domain.delete_letter(db, org_id, letter_id)
    if letter.get("storage_key"):
        await storage.delete(str(letter["storage_key"]))
    return Response(status_code=204)


@app.get("/api/v1/organizations/{org_id}/dashboard", tags=["analytics"])
async def get_dashboard(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES, modules=('dashboard',)))) -> dict[str, Any]:
    return await domain.dashboard(db_for(request), org_id)


@app.get("/api/v1/organizations/{org_id}/invoices/summary", tags=["analytics"])
async def get_invoice_summary(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(org_context(roles=domain.READ_ROLES, modules=('invoices',)))) -> dict[str, float]:
    db = db_for(request)
    invoices = await domain.list_documents(db, org_id, "invoice")
    today = datetime.now(UTC).date()
    in_30 = today + timedelta(days=30)
    outstanding = due_today = due_30 = overdue = total_days = 0.0
    paid_count = 0
    for invoice in invoices:
        status_value = str(invoice.get("status") or "draft")
        if status_value not in {"paid", "draft", "void"}:
            balance = float(invoice.get("balance_due") or 0)
            outstanding += balance
            if invoice.get("due_date"):
                due = datetime.fromisoformat(str(invoice["due_date"]).replace("Z", "+00:00")).date()
                if due < today:
                    overdue += balance
                elif due == today:
                    due_today += balance
                elif due <= in_30:
                    due_30 += balance
        if status_value == "paid" and invoice.get("issue_date") and invoice.get("updated_at"):
            days = (datetime.fromisoformat(str(invoice["updated_at"]).replace("Z", "+00:00")) - datetime.fromisoformat(str(invoice["issue_date"]).replace("Z", "+00:00"))).days
            if days >= 0:
                total_days += days
                paid_count += 1
    return {"total_outstanding": outstanding, "due_today": due_today, "due_within_30_days": due_30,
            "overdue": overdue, "avg_days_to_pay": total_days / paid_count if paid_count else 0.0}
