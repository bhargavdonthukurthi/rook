from __future__ import annotations

import json
import secrets
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any

import bcrypt
from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.exception_handlers import http_exception_handler, request_validation_exception_handler
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware


from . import auth, domain
from .migrations import migrate
from .observability import AxiomLoggingMiddleware, get_observability, log_event, logger
from .schemas import (
    ClientPayload, DocumentPayload, EmployeePayload, ExpensePayload, FirebaseExchangeRequest, LetterPayload,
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


app = FastAPI(title="Rook API", version="1.0.0", openapi_url="/api/v1/openapi.json", lifespan=lifespan)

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
security = HTTPBearer(auto_error=False)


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



def db_for(request: Request) -> TursoPipelineClient:
    return request.app.state.db


def storage_for(request: Request) -> ObjectStorage:
    return request.app.state.storage


def settings_for(request: Request) -> Settings:
    return request.app.state.settings


async def current_user(request: Request, credentials: HTTPAuthorizationCredentials | None = Depends(security)) -> dict[str, Any]:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(status_code=401, detail="Authentication is required")
    db = db_for(request)
    settings = settings_for(request)
    user_id = auth.decode_access_token(settings, credentials.credentials)
    return await domain.get_user(db, user_id)


def object_key(org_id: int, kind: str, reference: str, suffix: str = "pdf") -> str:
    clean_suffix = "".join(char if char.isalnum() else "" for char in suffix.lstrip(".")).lower() or "bin"
    clean_kind = "".join(char if char.isalnum() or char in "_-" else "_" for char in kind).strip("_") or "files"
    safe = "".join(char if char.isalnum() or char in "_-" else "_" for char in reference).strip("_") or "document"
    return f"{org_id}/{clean_kind}/{safe}_{secrets.token_hex(6)}.{clean_suffix}"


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
    return {"tokens": await auth.rotate_refresh_token(settings_for(request), db_for(request), payload.session_id, payload.refresh_token)}


@app.post("/api/v1/auth/logout", status_code=204, tags=["auth"])
async def logout(payload: LogoutRequest, request: Request, _: dict[str, Any] = Depends(current_user)) -> Response:
    await db_for(request).execute("UPDATE auth_sessions SET revoked_at = datetime('now') WHERE id = ?", [payload.session_id])
    log_event("auth.logout", {"session_id": payload.session_id})
    return Response(status_code=204)


@app.post("/api/v1/observability/test-event", tags=["system"])
async def test_observability_event(payload: dict[str, Any], request: Request) -> dict[str, str]:
    event_name = str(payload.get("event_name", "custom.test_event"))
    severity = str(payload.get("severity", "info"))
    data = payload.get("data", {})
    if not isinstance(data, dict):
        data = {"value": data}
    log_event(event_name, data, severity=severity)
    return {"status": "dispatched", "event_name": event_name}


@app.get("/api/v1/observability/test-error", tags=["system"])
async def test_observability_error() -> None:
    raise RuntimeError("Intentional test 500 error for Axiom observability verification")


@app.get("/api/v1/auth/me", tags=["auth"])
async def me(request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    return {"user": domain.serialize_user(user), "organizations": await domain.organizations_for_user(db_for(request), user)}


@app.post("/api/v1/auth/firebase/exchange", tags=["auth"])
async def firebase_exchange(payload: FirebaseExchangeRequest, request: Request) -> dict[str, Any]:
    db, settings = db_for(request), settings_for(request)
    claims = auth.verify_firebase_token(settings, payload.id_token)
    email = str(claims.get("email") or "").strip()
    if not email:
        raise HTTPException(status_code=401, detail="Firebase identity has no email address")
    user = await db.one("SELECT * FROM users WHERE email = ? COLLATE NOCASE LIMIT 1", [email])
    if not user:
        raise HTTPException(status_code=404, detail="No account found for this email. Ask an admin to add you to an organization first.")
    if user.get("status") != "active":
        raise HTTPException(status_code=403, detail="User account is inactive")
    return {"tokens": await auth.issue_tokens(settings, db, int(user["id"])), "user": domain.serialize_user(user),
            "organizations": await domain.organizations_for_user(db, user)}


# ----- Organizations and members ------------------------------------------

@app.get("/api/v1/organizations", tags=["organizations"])
async def organizations(request: Request, user: dict[str, Any] = Depends(current_user)) -> list[dict[str, Any]]:
    return await domain.organizations_for_user(db_for(request), user)


@app.post("/api/v1/organizations", tags=["organizations"])
async def create_organization(payload: OrganizationPayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    return await domain.create_organization(db_for(request), user, payload)


@app.get("/api/v1/organizations/{org_id}", tags=["organizations"])
async def organization(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    return await domain.get_organization(db_for(request), user, org_id)


@app.put("/api/v1/organizations/{org_id}", tags=["organizations"])
async def update_organization(org_id: int, payload: OrganizationPayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db = db_for(request)
    result = await domain.update_organization(db, user, org_id, payload)
    ip_address, user_agent = client_info(request)
    await domain.record_event(db, org_id=org_id, event_type="org.settings_changed", entity_type="orgs", entity_id=org_id,
        created_by_user_id=int(user["id"]), ip_address=ip_address, user_agent=user_agent)
    return result


@app.get("/api/v1/organizations/{org_id}/members", tags=["organizations"])
async def members(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> list[dict[str, Any]]:
    await domain.require_org(db_for(request), user, org_id, domain.READ_ROLES)
    return await db_for(request).query('''SELECT u.id as user_id, u.username, u.display_name, u.email, m.role, m.joined_at
        FROM org_members m JOIN users u ON u.id=m.user_id WHERE m.org_id=? ORDER BY m.joined_at''', [org_id])


@app.post("/api/v1/organizations/{org_id}/members", tags=["organizations"])
async def add_member(org_id: int, payload: MemberPayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)

    clean_email = payload.email.strip().lower()
    clean_name = payload.display_name.strip()
    if not clean_name:
        clean_name = clean_email.split("@")[0].capitalize()

    existing_user = await db.one("SELECT * FROM users WHERE email = ? COLLATE NOCASE LIMIT 1", [clean_email])
    if existing_user:
        user_id = int(existing_user["id"])
    else:
        base = "".join(c for c in clean_email.split("@")[0] if c.isalnum() or c in "_-") or "user"
        username = base
        suffix = 1
        while await db.one("SELECT id FROM users WHERE username = ? COLLATE NOCASE LIMIT 1", [username]):
            suffix += 1
            username = f"{base}{suffix}"
        raw_password = payload.password if payload.password else secrets.token_urlsafe(16)
        password_hash = bcrypt.hashpw(raw_password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")
        res = await db.execute(
            "INSERT INTO users (username, email, display_name, password_hash, status) VALUES (?, ?, ?, ?, 'active')",
            [username, clean_email, clean_name, password_hash],
        )
        user_id = res.last_insert_id

    membership = await db.one("SELECT * FROM org_members WHERE org_id = ? AND user_id = ?", [org_id, user_id])
    if membership:
        await db.execute("UPDATE org_members SET role = ? WHERE org_id = ? AND user_id = ?", [payload.role, org_id, user_id])
    else:
        await db.execute("INSERT INTO org_members (org_id, user_id, role, invited_by) VALUES (?, ?, ?, ?)", [org_id, user_id, payload.role, user["id"]])

    if payload.create_hr_employee:
        emp = await db.one("SELECT * FROM employees WHERE org_id = ? AND (email = ? COLLATE NOCASE OR name = ? COLLATE NOCASE) LIMIT 1", [org_id, clean_email, clean_name])
        if not emp:
            await db.execute(
                "INSERT INTO employees (org_id, name, email, role, department, salary, status) VALUES (?, ?, ?, ?, ?, ?, 'Active')",
                [org_id, clean_name, clean_email, payload.employee_role or payload.role.capitalize(), payload.department, payload.salary],
            )

    ip_address, user_agent = client_info(request)
    await domain.record_event(db, org_id=org_id, event_type="org.member_added", entity_type="users", entity_id=user_id,
        payload={"role": payload.role}, created_by_user_id=int(user["id"]), ip_address=ip_address, user_agent=user_agent)
    return {"user_id": user_id, "email": clean_email, "display_name": clean_name, "role": payload.role}


@app.put("/api/v1/organizations/{org_id}/members/{user_id}/role", tags=["organizations"])
async def update_member_role(org_id: int, user_id: int, payload: UpdateMemberRolePayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    await db.execute("UPDATE org_members SET role = ? WHERE org_id = ? AND user_id = ?", [payload.role, org_id, user_id])
    ip_address, user_agent = client_info(request)
    await domain.record_event(db, org_id=org_id, event_type="org.role_changed", entity_type="users", entity_id=user_id,
        payload={"role": payload.role}, created_by_user_id=int(user["id"]), ip_address=ip_address, user_agent=user_agent)
    return {"status": "ok", "role": payload.role}


@app.put("/api/v1/organizations/{org_id}/members/{user_id}/password", tags=["organizations"])
async def reset_member_password(org_id: int, user_id: int, payload: ResetPasswordPayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    membership = await db.one("SELECT * FROM org_members WHERE org_id = ? AND user_id = ?", [org_id, user_id])
    if not membership:
        raise HTTPException(status_code=404, detail="User is not a member of this organization")
    new_password = payload.password or secrets.token_urlsafe(16)
    password_hash = bcrypt.hashpw(new_password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")
    await db.execute("UPDATE users SET password_hash = ? WHERE id = ?", [password_hash, user_id])
    ip_address, user_agent = client_info(request)
    await domain.record_event(db, org_id=org_id, event_type="org.password_reset", entity_type="users", entity_id=user_id,
        created_by_user_id=int(user["id"]), ip_address=ip_address, user_agent=user_agent)
    return {"user_id": user_id, "new_password": new_password}


@app.delete("/api/v1/organizations/{org_id}/members/{user_id}", status_code=204, tags=["organizations"])
async def remove_member(org_id: int, user_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> None:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    await db.execute("DELETE FROM org_members WHERE org_id = ? AND user_id = ?", [org_id, user_id])
    ip_address, user_agent = client_info(request)
    await domain.record_event(db, org_id=org_id, event_type="org.member_removed", entity_type="users", entity_id=user_id,
        created_by_user_id=int(user["id"]), ip_address=ip_address, user_agent=user_agent)


# ----- Module entitlements ---------------------------------------------------

@app.get("/api/v1/organizations/{org_id}/modules", tags=["organizations"])
async def org_modules(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> list[str]:
    await domain.require_org(db_for(request), user, org_id)
    return await domain.list_org_modules(db_for(request), org_id)


@app.put("/api/v1/organizations/{org_id}/modules", tags=["organizations"])
async def update_org_modules(org_id: int, payload: ModuleUpdatePayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> list[str]:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    result = await domain.update_org_modules(db, org_id, payload.enabled_modules)
    ip_address, user_agent = client_info(request)
    await domain.record_event(db, org_id=org_id, event_type="org.modules_updated", entity_type="org_modules",
        entity_id=org_id, payload={"enabled_modules": result}, created_by_user_id=int(user["id"]),
        ip_address=ip_address, user_agent=user_agent)
    return result


# ----- Tax rates -------------------------------------------------------------

@app.get("/api/v1/organizations/{org_id}/tax-rates", tags=["settings"])
async def tax_rates(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> list[dict[str, Any]]:
    await domain.require_org(db_for(request), user, org_id)
    return await domain.list_tax_rates(db_for(request), org_id)


@app.post("/api/v1/organizations/{org_id}/tax-rates", tags=["settings"])
async def create_tax_rate(org_id: int, payload: TaxRatePayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await domain.require_org(db_for(request), user, org_id, domain.EDIT_ROLES)
    return await domain.save_tax_rate(db_for(request), org_id, payload)


@app.put("/api/v1/organizations/{org_id}/tax-rates/{tax_rate_id}", tags=["settings"])
async def update_tax_rate(org_id: int, tax_rate_id: int, payload: TaxRatePayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await domain.require_org(db_for(request), user, org_id, domain.EDIT_ROLES)
    return await domain.save_tax_rate(db_for(request), org_id, payload, tax_rate_id)


@app.delete("/api/v1/organizations/{org_id}/tax-rates/{tax_rate_id}", status_code=204, tags=["settings"])
async def delete_tax_rate(org_id: int, tax_rate_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> Response:
    await domain.require_org(db_for(request), user, org_id, domain.MANAGE_ROLES)
    await domain.delete_tax_rate(db_for(request), org_id, tax_rate_id)
    return Response(status_code=204)


# ----- Branding uploads -------------------------------------------------------

_BRANDING_COLUMNS = {"logo": "logo_url", "stamp": "stamp_url", "signature": "signature_url", "letterhead": "letterhead_url"}


@app.post("/api/v1/organizations/{org_id}/branding/{asset_type}", tags=["settings"])
async def upload_branding_asset(org_id: int, asset_type: str, request: Request, file: UploadFile = File(...), user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if asset_type not in _BRANDING_COLUMNS:
        raise HTTPException(status_code=422, detail=f"asset_type must be one of {sorted(_BRANDING_COLUMNS)}")
    db, storage = db_for(request), storage_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    content = await file.read()
    if not content:
        raise HTTPException(status_code=422, detail="Uploaded file is empty")
    if not storage.configured:
        raise HTTPException(status_code=503, detail="Object storage is not configured")
    key = object_key(org_id, f"branding-{asset_type}", asset_type, suffix=(file.filename or "png").rsplit(".", 1)[-1])
    await storage.upload(key, content, file.content_type or "image/png")
    column = _BRANDING_COLUMNS[asset_type]
    url = storage.url_for(key)
    await db.execute(f"UPDATE orgs SET {column} = ?, updated_at = datetime('now') WHERE id = ?", [url, org_id])
    ip_address, user_agent = client_info(request)
    await domain.record_event(db, org_id=org_id, event_type="org.settings_changed", entity_type="orgs", entity_id=org_id,
        payload={"asset_type": asset_type}, created_by_user_id=int(user["id"]), ip_address=ip_address, user_agent=user_agent)
    return await domain.get_organization(db, user, org_id)


# ----- Audit log --------------------------------------------------------------

@app.get("/api/v1/organizations/{org_id}/events", tags=["settings"])
async def events(
    org_id: int, request: Request,
    event_type: str | None = None, created_by_user_id: int | None = None,
    since: str | None = None, until: str | None = None, limit: int = 200,
    user: dict[str, Any] = Depends(current_user),
) -> list[dict[str, Any]]:
    await domain.require_org(db_for(request), user, org_id, domain.MANAGE_ROLES)
    return await domain.list_events(db_for(request), org_id, event_type=event_type, created_by_user_id=created_by_user_id,
        since=since, until=until, limit=limit)


# ----- Employees, attachments, clients ------------------------------------

@app.get("/api/v1/organizations/{org_id}/employees", tags=["employees"])
async def employees(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> list[dict[str, Any]]:
    db = db_for(request)
    await domain.require_org(db, user, org_id)
    await domain.require_module(db, org_id, "employees")
    return await domain.list_employees(db, org_id)


@app.post("/api/v1/organizations/{org_id}/employees", tags=["employees"])
async def create_employee(org_id: int, payload: EmployeePayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.EDIT_ROLES)
    await domain.require_module(db, org_id, "employees")
    return await domain.save_employee(db, org_id, payload)


@app.put("/api/v1/organizations/{org_id}/employees/{employee_id}", tags=["employees"])
async def update_employee(org_id: int, employee_id: int, payload: EmployeePayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.EDIT_ROLES)
    await domain.require_module(db, org_id, "employees")
    await domain.verify_child(db, org_id, "employees", employee_id)
    return await domain.save_employee(db, org_id, payload, employee_id)


@app.delete("/api/v1/organizations/{org_id}/employees/{employee_id}", status_code=204, tags=["employees"])
async def delete_employee(org_id: int, employee_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> Response:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    await domain.require_module(db, org_id, "employees")
    await domain.delete_employee(db, org_id, employee_id)
    return Response(status_code=204)


@app.get("/api/v1/organizations/{org_id}/employees/{employee_id}/attachments", tags=["attachments"])
async def attachments(org_id: int, employee_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> list[dict[str, Any]]:
    db = db_for(request)
    await domain.require_org(db, user, org_id)
    await domain.verify_child(db, org_id, "employees", employee_id)
    return await db.query("SELECT id, owner_type, owner_id, filename, mime_type, size_bytes, created_at FROM attachments WHERE org_id=? AND owner_type='employee' AND owner_id=? ORDER BY created_at DESC, id DESC", [org_id, employee_id])


@app.post("/api/v1/organizations/{org_id}/employees/{employee_id}/attachments", tags=["attachments"])
async def upload_attachment(org_id: int, employee_id: int, request: Request, file: UploadFile = File(...), user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db, storage, settings = db_for(request), storage_for(request), settings_for(request)
    await domain.require_org(db, user, org_id, domain.EDIT_ROLES)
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

    result = await db.execute(
        "INSERT INTO attachments (org_id, owner_type, owner_id, filename, mime_type, size_bytes, bytes, storage_key) VALUES (?, 'employee', ?, ?, ?, ?, ?, ?)",
        [org_id, employee_id, file.filename or "attachment", file.content_type or "application/octet-stream", len(content), stored_bytes, storage_key],
    )
    return (await db.one("SELECT id, owner_type, owner_id, filename, mime_type, size_bytes, created_at FROM attachments WHERE id=?", [result.last_insert_id])) or {}


@app.get("/api/v1/organizations/{org_id}/attachments/{attachment_id}/content", tags=["attachments"])
async def attachment_content(org_id: int, attachment_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> Response:
    db, storage = db_for(request), storage_for(request)
    await domain.require_org(db, user, org_id)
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
async def delete_attachment(org_id: int, attachment_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> Response:
    db, storage = db_for(request), storage_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    row = await domain.verify_child(db, org_id, "attachments", attachment_id)
    storage_key = row.get("storage_key")
    if storage_key and storage.configured:
        try:
            await storage.delete(str(storage_key))
        except Exception:
            pass
    await db.execute("DELETE FROM attachments WHERE id=? AND org_id=?", [attachment_id, org_id])
    return Response(status_code=204)


@app.get("/api/v1/organizations/{org_id}/clients", tags=["clients"])
async def clients(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> list[dict[str, Any]]:
    await domain.require_org(db_for(request), user, org_id)
    return await domain.list_clients(db_for(request), org_id)


@app.post("/api/v1/organizations/{org_id}/clients", tags=["clients"])
async def create_client(org_id: int, payload: ClientPayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await domain.require_org(db_for(request), user, org_id, domain.EDIT_ROLES)
    return await domain.save_client(db_for(request), org_id, payload)


@app.put("/api/v1/organizations/{org_id}/clients/{client_id}", tags=["clients"])
async def update_client(org_id: int, client_id: int, payload: ClientPayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await domain.require_org(db_for(request), user, org_id, domain.EDIT_ROLES)
    await domain.verify_child(db_for(request), org_id, "clients", client_id)
    return await domain.save_client(db_for(request), org_id, payload, client_id)


@app.delete("/api/v1/organizations/{org_id}/clients/{client_id}", status_code=204, tags=["clients"])
async def delete_client(org_id: int, client_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> Response:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    await domain.verify_child(db, org_id, "clients", client_id)
    await db.execute("DELETE FROM clients WHERE org_id=? AND id=?", [org_id, client_id])
    return Response(status_code=204)


@app.get("/api/v1/organizations/{org_id}/clients/{client_id}/overview", tags=["clients"])
async def client_overview(org_id: int, client_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db = db_for(request)
    await domain.require_org(db, user, org_id)
    client = await domain.verify_child(db, org_id, "clients", client_id)
    return {"client": client, "projects": await domain.list_projects(db, org_id, client_id), "documents": await domain.list_documents(db, org_id, "quote", client_id) + await domain.list_documents(db, org_id, "invoice", client_id)}


# ----- Projects ------------------------------------------------------------

@app.get("/api/v1/organizations/{org_id}/projects", tags=["projects"])
async def projects(org_id: int, request: Request, client_id: int | None = None, user: dict[str, Any] = Depends(current_user)) -> list[dict[str, Any]]:
    await domain.require_org(db_for(request), user, org_id)
    return await domain.list_projects(db_for(request), org_id, client_id)


@app.post("/api/v1/organizations/{org_id}/projects", tags=["projects"])
async def create_project(org_id: int, payload: ProjectPayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await domain.require_org(db_for(request), user, org_id, domain.EDIT_ROLES)
    return await domain.save_project(db_for(request), org_id, payload)


@app.get("/api/v1/organizations/{org_id}/projects/{project_id}", tags=["projects"])
async def project(org_id: int, project_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db = db_for(request)
    await domain.require_org(db, user, org_id)
    return await domain.verify_child(db, org_id, "projects", project_id)


@app.put("/api/v1/organizations/{org_id}/projects/{project_id}", tags=["projects"])
async def update_project(org_id: int, project_id: int, payload: ProjectPayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.EDIT_ROLES)
    await domain.verify_child(db, org_id, "projects", project_id)
    return await domain.save_project(db, org_id, payload, project_id)


@app.delete("/api/v1/organizations/{org_id}/projects/{project_id}", status_code=204, tags=["projects"])
async def delete_project(org_id: int, project_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> Response:
    await domain.require_org(db_for(request), user, org_id, domain.MANAGE_ROLES)
    await domain.delete_project(db_for(request), org_id, project_id)
    return Response(status_code=204)


@app.get("/api/v1/organizations/{org_id}/projects/{project_id}/milestones", tags=["projects"])
async def milestones(org_id: int, project_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> list[dict[str, Any]]:
    await domain.require_org(db_for(request), user, org_id)
    return await domain.list_milestones(db_for(request), org_id, project_id)


@app.post("/api/v1/organizations/{org_id}/projects/{project_id}/milestones", tags=["projects"])
async def create_milestone(org_id: int, project_id: int, payload: MilestonePayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await domain.require_org(db_for(request), user, org_id, domain.EDIT_ROLES)
    return await domain.save_milestone(db_for(request), org_id, project_id, payload)


@app.put("/api/v1/organizations/{org_id}/projects/{project_id}/milestones/{milestone_id}", tags=["projects"])
async def update_milestone(org_id: int, project_id: int, milestone_id: int, payload: MilestonePayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await domain.require_org(db_for(request), user, org_id, domain.EDIT_ROLES)
    return await domain.save_milestone(db_for(request), org_id, project_id, payload, milestone_id)


@app.delete("/api/v1/organizations/{org_id}/projects/{project_id}/milestones/{milestone_id}", status_code=204, tags=["projects"])
async def delete_milestone(org_id: int, project_id: int, milestone_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> Response:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    await domain.verify_child(db, org_id, "project_milestones", milestone_id)
    await db.execute("DELETE FROM project_milestones WHERE id=? AND project_id=?", [milestone_id, project_id])
    return Response(status_code=204)


@app.delete("/api/v1/organizations/{org_id}/milestones/{milestone_id}", status_code=204, tags=["projects"])
async def delete_milestone_by_id(org_id: int, milestone_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> Response:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    await domain.verify_child(db, org_id, "project_milestones", milestone_id)
    await db.execute("DELETE FROM project_milestones WHERE id=?", [milestone_id])
    return Response(status_code=204)


@app.get("/api/v1/organizations/{org_id}/projects/{project_id}/expenses", tags=["projects"])
async def expenses(org_id: int, project_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> list[dict[str, Any]]:
    await domain.require_org(db_for(request), user, org_id)
    return await domain.list_expenses(db_for(request), org_id, project_id)


@app.post("/api/v1/organizations/{org_id}/projects/{project_id}/expenses", tags=["projects"])
async def create_expense(org_id: int, project_id: int, payload: ExpensePayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await domain.require_org(db_for(request), user, org_id, domain.EDIT_ROLES)
    return await domain.save_expense(db_for(request), org_id, project_id, payload)


@app.put("/api/v1/organizations/{org_id}/projects/{project_id}/expenses/{expense_id}", tags=["projects"])
async def update_expense(org_id: int, project_id: int, expense_id: int, payload: ExpensePayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await domain.require_org(db_for(request), user, org_id, domain.EDIT_ROLES)
    return await domain.save_expense(db_for(request), org_id, project_id, payload, expense_id)


@app.delete("/api/v1/organizations/{org_id}/projects/{project_id}/expenses/{expense_id}", status_code=204, tags=["projects"])
async def delete_expense(org_id: int, project_id: int, expense_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> Response:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    await domain.verify_child(db, org_id, "project_expenses", expense_id)
    await db.execute("DELETE FROM project_expenses WHERE id=? AND project_id=?", [expense_id, project_id])
    return Response(status_code=204)


@app.delete("/api/v1/organizations/{org_id}/expenses/{expense_id}", status_code=204, tags=["projects"])
async def delete_expense_by_id(org_id: int, expense_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> Response:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    await domain.verify_child(db, org_id, "project_expenses", expense_id)
    await db.execute("DELETE FROM project_expenses WHERE id=?", [expense_id])
    return Response(status_code=204)


@app.get("/api/v1/organizations/{org_id}/projects/{project_id}/profitability", tags=["projects"])
async def project_profitability(org_id: int, project_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, float]:
    db = db_for(request)
    await domain.require_org(db, user, org_id)
    await domain.verify_child(db, org_id, "projects", project_id)
    revenue = await db.one("SELECT COALESCE(SUM(total),0) AS total FROM documents WHERE org_id=? AND project_id=? AND kind='invoice' AND status!='draft'", [org_id, project_id])
    costs = await db.one("SELECT COALESCE(SUM(e.amount),0) AS total FROM project_expenses e WHERE e.project_id=?", [project_id])
    value = float((revenue or {}).get("total") or 0)
    cost = float((costs or {}).get("total") or 0)
    return {"revenue": value, "cost": cost, "profit": value - cost}


# ----- Quotes, invoices, payments, PDFs -----------------------------------

@app.get("/api/v1/organizations/{org_id}/documents", tags=["documents"])
async def documents(org_id: int, kind: str, request: Request, client_id: int | None = None, user: dict[str, Any] = Depends(current_user)) -> list[dict[str, Any]]:
    if kind not in {"quote", "invoice"}:
        raise HTTPException(status_code=422, detail="kind must be quote or invoice")
    await domain.require_org(db_for(request), user, org_id)
    return await domain.list_documents(db_for(request), org_id, kind, client_id)


@app.post("/api/v1/organizations/{org_id}/documents", tags=["documents"])
async def create_document(org_id: int, payload: DocumentPayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await domain.require_org(db_for(request), user, org_id, domain.EDIT_ROLES)
    return await domain.save_document(db_for(request), org_id, int(user["id"]), payload)


@app.get("/api/v1/organizations/{org_id}/documents/{document_id}", tags=["documents"])
async def document(org_id: int, document_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db = db_for(request)
    await domain.require_org(db, user, org_id)
    return await domain.verify_child(db, org_id, "documents", document_id)


@app.put("/api/v1/organizations/{org_id}/documents/{document_id}", tags=["documents"])
async def update_document(org_id: int, document_id: int, payload: DocumentPayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.EDIT_ROLES)
    await domain.verify_child(db, org_id, "documents", document_id)
    return await domain.save_document(db, org_id, int(user["id"]), payload, document_id)


@app.patch("/api/v1/organizations/{org_id}/documents/{document_id}/status", tags=["documents"])
async def update_document_status(org_id: int, document_id: int, payload: StatusPayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    document_row = await domain.verify_child(db, org_id, "documents", document_id)
    if document_row.get("kind") == "invoice" and payload.status in {"paid", "paid_retention", "partially_paid"}:
        raise HTTPException(status_code=422, detail="Invoice paid statuses are calculated from payments")
    await db.execute("UPDATE documents SET status=?, updated_at=datetime('now') WHERE id=? AND org_id=?", [payload.status, document_id, org_id])
    return await domain.verify_child(db, org_id, "documents", document_id)


@app.post("/api/v1/organizations/{org_id}/documents/{document_id}/pdf", tags=["files"])
async def upload_document_pdf(org_id: int, document_id: int, request: Request, file: UploadFile = File(...), user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db, storage = db_for(request), storage_for(request)
    await domain.require_org(db, user, org_id, domain.EDIT_ROLES)
    document_row = await domain.verify_child(db, org_id, "documents", document_id)
    data = await file.read()
    if not data:
        raise HTTPException(status_code=422, detail="PDF upload is empty")
    key = object_key(org_id, str(document_row["kind"]), str(document_row.get("reference") or document_id)) if storage.configured else None
    if storage.configured and key:
        await storage.upload(key, data, file.content_type or "application/pdf")
    try:
        await db.execute("UPDATE documents SET storage_key=?, updated_at=datetime('now') WHERE id=? AND org_id=?", [key, document_id, org_id])
    except Exception:
        if key:
            await storage.delete(key)
        raise
    return await domain.verify_child(db, org_id, "documents", document_id)


@app.get("/api/v1/organizations/{org_id}/documents/{document_id}/pdf", tags=["files"])
async def document_pdf(org_id: int, document_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> Response:
    db, storage = db_for(request), storage_for(request)
    await domain.require_org(db, user, org_id)
    document_row = await domain.verify_child(db, org_id, "documents", document_id)
    if not document_row.get("storage_key"):
        raise HTTPException(status_code=404, detail="Document PDF not found")
    content, content_type = await storage.download(str(document_row["storage_key"]))
    return Response(content=content, media_type=content_type, headers={"Content-Disposition": f'attachment; filename="{document_row.get("reference") or "document"}.pdf"'})


@app.post("/api/v1/organizations/{org_id}/quotes/{quote_id}/convert-to-invoice", tags=["workflows"])
async def convert_quote(org_id: int, quote_id: int, payload: DocumentPayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if payload.kind != "invoice":
        raise HTTPException(status_code=422, detail="Conversion payload must be an invoice")
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    quote = await domain.verify_child(db, org_id, "documents", quote_id)
    if quote.get("kind") != "quote":
        raise HTTPException(status_code=422, detail="Only quotes can be converted")
    invoice = await domain.save_document(db, org_id, int(user["id"]), payload)
    await db.execute("UPDATE documents SET status='approved', updated_at=datetime('now') WHERE id=? AND org_id=?", [quote_id, org_id])
    return {"invoice": invoice, "quote": await domain.verify_child(db, org_id, "documents", quote_id)}


@app.post("/api/v1/organizations/{org_id}/quotes/{quote_id}/create-project", tags=["workflows"])
async def quote_to_project(org_id: int, quote_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.EDIT_ROLES)
    quote = await domain.verify_child(db, org_id, "documents", quote_id)
    if quote.get("kind") != "quote":
        raise HTTPException(status_code=422, detail="Only quotes can create projects")
    payload = ProjectPayload(client_id=quote.get("client_id"), name=quote.get("project") or f"{quote.get('recipient') or 'Client'} Project",
                             tagline=f"Created from Quote {quote.get('reference') or quote_id}", contract_value=float(quote.get("total") or 0),
                             status="Active", start_date=now_date())
    project_row = await domain.save_project(db, org_id, payload)
    await db.execute("UPDATE documents SET project_id=?, updated_at=datetime('now') WHERE id=? AND org_id=?", [project_row["id"], quote_id, org_id])
    return {"project": project_row, "quote": await domain.verify_child(db, org_id, "documents", quote_id)}


def now_date() -> str:
    return datetime.now(UTC).isoformat()


@app.post("/api/v1/organizations/{org_id}/projects/{project_id}/milestones/{milestone_id}/invoice", tags=["workflows"])
async def milestone_invoice(org_id: int, project_id: int, milestone_id: int, payload: DocumentPayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if payload.kind != "invoice" or payload.project_id != project_id:
        raise HTTPException(status_code=422, detail="Milestone invoice must target this project")
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.EDIT_ROLES)
    milestone = await domain.verify_child(db, org_id, "project_milestones", milestone_id)
    if int(milestone["project_id"]) != project_id:
        raise HTTPException(status_code=404, detail="Milestone not found")
    invoice = await domain.save_document(db, org_id, int(user["id"]), payload)
    await db.execute("UPDATE project_milestones SET status='Invoiced', invoice_id=? WHERE id=?", [invoice["id"], milestone_id])
    return {"invoice": invoice, "milestone": await domain.verify_child(db, org_id, "project_milestones", milestone_id)}


@app.post("/api/v1/organizations/{org_id}/invoices/{invoice_id}/retention-release", tags=["workflows"])
async def retention_release(org_id: int, invoice_id: int, payload: DocumentPayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if payload.kind != "invoice" or payload.retention_percent != 0:
        raise HTTPException(status_code=422, detail="Retention release must be a zero-retention invoice")
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.EDIT_ROLES)
    original = await domain.verify_child(db, org_id, "documents", invoice_id)
    if original.get("kind") != "invoice" or float(original.get("retention_amount") or 0) <= 0:
        raise HTTPException(status_code=422, detail="Invoice has no retention to release")
    invoice = await domain.save_document(db, org_id, int(user["id"]), payload)
    await db.execute("UPDATE documents SET retention_status='released', updated_at=datetime('now') WHERE id=? AND org_id=?", [invoice_id, org_id])
    return {"invoice": invoice, "original_invoice": await domain.verify_child(db, org_id, "documents", invoice_id)}


@app.get("/api/v1/organizations/{org_id}/invoices/{invoice_id}/payments", tags=["payments"])
async def invoice_payments(org_id: int, invoice_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> list[dict[str, Any]]:
    await domain.require_org(db_for(request), user, org_id)
    return await domain.list_payments(db_for(request), org_id, invoice_id)


@app.post("/api/v1/organizations/{org_id}/invoices/{invoice_id}/payments", tags=["payments"])
async def record_payment(org_id: int, invoice_id: int, payload: PaymentPayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.EDIT_ROLES)
    result = await domain.add_payment(db, org_id, invoice_id, payload)
    ip_address, user_agent = client_info(request)
    await domain.record_event(db, org_id=org_id, event_type="payment.recorded", entity_type="documents", entity_id=invoice_id,
        payload={"amount": payload.amount, "method": payload.method}, created_by_user_id=int(user["id"]),
        ip_address=ip_address, user_agent=user_agent)
    return result


@app.delete("/api/v1/organizations/{org_id}/payments/{payment_id}", status_code=204, tags=["payments"])
async def remove_payment(org_id: int, payment_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> Response:
    await domain.require_org(db_for(request), user, org_id, domain.MANAGE_ROLES)
    await domain.delete_payment(db_for(request), org_id, payment_id)
    return Response(status_code=204)


@app.get("/api/v1/organizations/{org_id}/payments", tags=["payments"])
async def all_payments(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> list[dict[str, Any]]:
    await domain.require_org(db_for(request), user, org_id)
    return await domain.list_payments(db_for(request), org_id)


# ----- Letters and analytics ----------------------------------------------

@app.get("/api/v1/organizations/{org_id}/letters", tags=["letters"])
async def letters(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> list[dict[str, Any]]:
    await domain.require_org(db_for(request), user, org_id)
    return await domain.list_letters(db_for(request), org_id)


@app.post("/api/v1/organizations/{org_id}/letters", tags=["letters"])
async def upload_letter(org_id: int, request: Request, metadata: str = Form(...), file: UploadFile = File(...), user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db, storage = db_for(request), storage_for(request)
    await domain.require_org(db, user, org_id, domain.EDIT_ROLES)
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
            await db.execute(
                "INSERT INTO attachments (org_id, owner_type, owner_id, filename, mime_type, size_bytes, bytes, storage_key) VALUES (?, 'employee', ?, ?, ?, ?, ?, ?)",
                [org_id, payload.employee_id, f"{payload.letter_type}.pdf", file.content_type or "application/pdf", len(content), None if key else content, key],
            )
        return letter
    except Exception:
        if key:
            await storage.delete(key)
        raise


@app.get("/api/v1/organizations/{org_id}/letters/{letter_id}/pdf", tags=["letters"])
async def letter_pdf(org_id: int, letter_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> Response:
    db, storage = db_for(request), storage_for(request)
    await domain.require_org(db, user, org_id)
    letter = await domain.verify_child(db, org_id, "letters", letter_id)
    if not letter.get("storage_key"):
        raise HTTPException(status_code=404, detail="Letter PDF not found")
    content, content_type = await storage.download(str(letter["storage_key"]))
    return Response(content=content, media_type=content_type, headers={"Content-Disposition": f'attachment; filename="letter_{letter_id}.pdf"'})


@app.delete("/api/v1/organizations/{org_id}/letters/{letter_id}", status_code=204, tags=["letters"])
async def delete_letter(org_id: int, letter_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> Response:
    db, storage = db_for(request), storage_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    letter = await domain.verify_child(db, org_id, "letters", letter_id)
    await db.execute("DELETE FROM letters WHERE id=? AND org_id=?", [letter_id, org_id])
    if letter.get("storage_key"):
        await storage.delete(str(letter["storage_key"]))
    return Response(status_code=204)


@app.get("/api/v1/organizations/{org_id}/dashboard", tags=["analytics"])
async def dashboard(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await domain.require_org(db_for(request), user, org_id)
    return await domain.dashboard(db_for(request), org_id)


@app.get("/api/v1/organizations/{org_id}/invoices/summary", tags=["analytics"])
async def invoice_summary(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, float]:
    db = db_for(request)
    await domain.require_org(db, user, org_id)
    invoices = await domain.list_documents(db, org_id, "invoice")
    today = datetime.now(UTC).date()
    in_30 = today + timedelta(days=30)
    outstanding = due_today = due_30 = overdue = total_days = 0.0
    paid_count = 0
    for invoice in invoices:
        status_value = str(invoice.get("status") or "draft")
        if status_value not in {"paid", "draft"}:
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
