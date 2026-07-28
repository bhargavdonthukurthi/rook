from __future__ import annotations

import hashlib
import json
import secrets
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlencode

import bcrypt
import httpx
import jwt
from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware


from . import auth, domain
from .migrations import migrate
from .schemas import (
    ClientPayload, DocumentPayload, EmployeePayload, ExpensePayload, LetterPayload,
    LoginRequest, LogoutRequest, MemberInvitePayload, MemberPayload, MilestonePayload, OAuthCodeExchange,
    OTPRequest, OTPVerifyRequest, OrganizationPayload, PaymentPayload, ProjectPayload, RefreshRequest, StatusPayload,
    UpdateMemberRolePayload,
)


from .settings import Settings, get_settings
from .storage import ObjectStorage
from .turso import TursoPipelineClient


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    db = TursoPipelineClient(settings)
    storage = ObjectStorage(settings)
    app.state.settings = settings
    app.state.db = db
    app.state.storage = storage
    if db.configured:
        await migrate(db)
    yield
    await db.close()
    await storage.close()


app = FastAPI(title="Rook API", version="1.0.0", openapi_url="/api/v1/openapi.json", lifespan=lifespan)

origins = get_settings().cors_origin_list
if not origins or "*" in get_settings().cors_origins or get_settings().environment == "development":
    origins = ["*"]

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True if "*" not in origins else False,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(ProxyHeadersMiddleware, trusted_hosts="*")
security = HTTPBearer(auto_error=False)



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
    safe = "".join(char if char.isalnum() or char in "_-" else "_" for char in reference).strip("_") or "document"
    return f"{org_id}/{kind}/{safe}_{secrets.token_hex(6)}.{suffix}"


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
    user = await auth.authenticate_password(db, payload.username, payload.password)
    if not user:
        raise HTTPException(status_code=401, detail="Invalid username or password")
    return {"tokens": await auth.issue_tokens(settings, db, int(user["id"])), "user": domain.serialize_user(user),
            "organizations": await domain.organizations_for_user(db, user)}


@app.post("/api/v1/auth/otp/request", tags=["auth"])
async def request_otp(payload: OTPRequest, request: Request) -> dict[str, str]:
    db, settings = db_for(request), settings_for(request)
    await auth.request_otp_code(db, settings, payload.email)
    return {"message": f"Verification code sent to {payload.email}"}


@app.post("/api/v1/auth/otp/verify", tags=["auth"])
async def verify_otp(payload: OTPVerifyRequest, request: Request) -> dict[str, Any]:
    db, settings = db_for(request), settings_for(request)
    user = await auth.verify_otp_code(db, settings, payload.email, payload.otp)
    return {"tokens": await auth.issue_tokens(settings, db, int(user["id"])), "user": domain.serialize_user(user),
            "organizations": await domain.organizations_for_user(db, user)}



@app.post("/api/v1/auth/refresh", tags=["auth"])
async def refresh(payload: RefreshRequest, request: Request) -> dict[str, Any]:
    return {"tokens": await auth.rotate_refresh_token(settings_for(request), db_for(request), payload.session_id, payload.refresh_token)}


@app.post("/api/v1/auth/logout", status_code=204, tags=["auth"])
async def logout(payload: LogoutRequest, request: Request, _: dict[str, Any] = Depends(current_user)) -> Response:
    await db_for(request).execute("UPDATE auth_sessions SET revoked_at = datetime('now') WHERE id = ?", [payload.session_id])
    return Response(status_code=204)


@app.get("/api/v1/auth/me", tags=["auth"])
async def me(request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    return {"user": domain.serialize_user(user), "organizations": await domain.organizations_for_user(db_for(request), user)}


@app.get("/api/v1/auth/zoho/start", tags=["auth"])
async def zoho_start(request: Request, return_uri: str) -> RedirectResponse:
    settings = settings_for(request)
    if not settings.zoho_client_id or not settings.zoho_client_secret or not settings.zoho_redirect_uri:
        raise HTTPException(status_code=503, detail="Zoho sign-in is not configured")
    if return_uri not in settings.oauth_return_uri_list:
        raise HTTPException(status_code=400, detail="Unapproved OAuth return URI")
    state = jwt.encode({"type": "zoho_state", "return_uri": return_uri, "nonce": secrets.token_urlsafe(16),
                        "exp": datetime.now(UTC) + timedelta(minutes=10)}, settings.jwt_secret, algorithm=settings.jwt_algorithm)
    params = {"scope": "profile", "client_id": settings.zoho_client_id, "response_type": "code",
              "redirect_uri": settings.zoho_redirect_uri, "access_type": "offline", "state": state}
    return RedirectResponse(f"{settings.zoho_accounts_url.rstrip('/')}/oauth/v2/auth?{urlencode(params)}")


@app.get("/api/v1/auth/zoho/callback", tags=["auth"])
async def zoho_callback(request: Request, code: str, state: str) -> RedirectResponse:
    settings, db = settings_for(request), db_for(request)
    try:
        signed_state = jwt.decode(state, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
        if signed_state.get("type") != "zoho_state":
            raise jwt.InvalidTokenError("invalid state")
        return_uri = str(signed_state["return_uri"])
    except (jwt.PyJWTError, KeyError) as exc:
        raise HTTPException(status_code=400, detail="Invalid or expired OAuth state") from exc
    if return_uri not in settings.oauth_return_uri_list:
        raise HTTPException(status_code=400, detail="Unapproved OAuth return URI")
    async with httpx.AsyncClient(timeout=20.0) as client:
        token_response = await client.post(f"{settings.zoho_accounts_url.rstrip('/')}/oauth/v2/token", data={
            "code": code, "client_id": settings.zoho_client_id, "client_secret": settings.zoho_client_secret,
            "redirect_uri": settings.zoho_redirect_uri, "grant_type": "authorization_code"})
        if token_response.status_code != 200:
            raise HTTPException(status_code=401, detail="Zoho code exchange failed")
        access_token = token_response.json().get("access_token")
        profile_response = await client.get(f"{settings.zoho_accounts_url.rstrip('/')}/oauth/v2/userinfo", headers={"Authorization": f"Zoho-oauthtoken {access_token}"})
    if profile_response.status_code != 200:
        raise HTTPException(status_code=401, detail="Zoho profile lookup failed")
    profile = profile_response.json()
    email = str(profile.get("email") or "").strip()
    if not email:
        raise HTTPException(status_code=401, detail="Zoho profile has no email address")
    user = await db.one("SELECT * FROM users WHERE email = ? COLLATE NOCASE LIMIT 1", [email])
    if not user:
        base = re_username(email)
        username = base
        count = 1
        while await db.one("SELECT id FROM users WHERE username = ? COLLATE NOCASE LIMIT 1", [username]):
            count += 1
            username = f"{base}{count}"
        password_hash = bcrypt.hashpw(secrets.token_urlsafe(32).encode(), bcrypt.gensalt()).decode()
        inserted = await db.execute("INSERT INTO users (username, email, display_name, password_hash, status) VALUES (?, ?, ?, ?, 'active')",
                                    [username, email, profile.get("display_name") or profile.get("name") or username, password_hash])
        user = await db.one("SELECT * FROM users WHERE id = ?", [inserted.last_insert_id])
    if not user or user.get("status") != "active":
        raise HTTPException(status_code=401, detail="User account is unavailable")
    one_time_code = secrets.token_urlsafe(40)
    await db.execute("INSERT INTO oauth_codes (id, user_id, code_hash, expires_at) VALUES (?, ?, ?, ?)",
                     [one_time_code, user["id"], hashlib.sha256(one_time_code.encode()).hexdigest(), (datetime.now(UTC) + timedelta(minutes=2)).isoformat()])
    sep = "&" if "?" in return_uri else "?"
    return RedirectResponse(f"{return_uri}{sep}{urlencode({'code': one_time_code})}")


def re_username(email: str) -> str:
    result = "".join(char for char in email.split("@", 1)[0].lower() if char.isalnum() or char in "_-")
    return result or "zoho_user"


@app.post("/api/v1/auth/zoho/exchange", tags=["auth"])
async def zoho_exchange(payload: OAuthCodeExchange, request: Request) -> dict[str, Any]:
    db, settings = db_for(request), settings_for(request)
    record = await db.one("SELECT * FROM oauth_codes WHERE id = ?", [payload.code])
    if not record or record.get("used_at") or record.get("code_hash") != hashlib.sha256(payload.code.encode()).hexdigest():
        raise HTTPException(status_code=401, detail="Invalid OAuth code")
    if datetime.fromisoformat(str(record["expires_at"]).replace("Z", "+00:00")) <= datetime.now(UTC):
        raise HTTPException(status_code=401, detail="OAuth code expired")
    await db.execute("UPDATE oauth_codes SET used_at = datetime('now') WHERE id = ?", [payload.code])
    user = await domain.get_user(db, int(record["user_id"]))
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
    return await domain.update_organization(db_for(request), user, org_id, payload)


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

    username = payload.username.strip()
    if not username:
        name_part = clean_email.split("@")[0]
        username = "".join(c for c in name_part if c.isalnum() or c in "_-") or "user"

    existing_user = await db.one("SELECT * FROM users WHERE email = ? COLLATE NOCASE OR username = ? COLLATE NOCASE LIMIT 1", [clean_email, username])
    if existing_user:
        user_id = int(existing_user["id"])
    else:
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

    return {"user_id": user_id, "username": username, "email": clean_email, "display_name": clean_name, "role": payload.role}


@app.put("/api/v1/organizations/{org_id}/members/{user_id}/role", tags=["organizations"])
async def update_member_role(org_id: int, user_id: int, payload: UpdateMemberRolePayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    await db.execute("UPDATE org_members SET role = ? WHERE org_id = ? AND user_id = ?", [payload.role, org_id, user_id])
    return {"status": "ok", "role": payload.role}


@app.delete("/api/v1/organizations/{org_id}/members/{user_id}", status_code=204, tags=["organizations"])
async def remove_member(org_id: int, user_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> None:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    await db.execute("DELETE FROM org_members WHERE org_id = ? AND user_id = ?", [org_id, user_id])



# ----- Employees, attachments, clients ------------------------------------

@app.get("/api/v1/organizations/{org_id}/employees", tags=["employees"])
async def employees(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> list[dict[str, Any]]:
    await domain.require_org(db_for(request), user, org_id)
    return await domain.list_employees(db_for(request), org_id)


@app.post("/api/v1/organizations/{org_id}/employees", tags=["employees"])
async def create_employee(org_id: int, payload: EmployeePayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await domain.require_org(db_for(request), user, org_id, domain.EDIT_ROLES)
    return await domain.save_employee(db_for(request), org_id, payload)


@app.put("/api/v1/organizations/{org_id}/employees/{employee_id}", tags=["employees"])
async def update_employee(org_id: int, employee_id: int, payload: EmployeePayload, request: Request, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    await domain.require_org(db_for(request), user, org_id, domain.EDIT_ROLES)
    await domain.verify_child(db_for(request), org_id, "employees", employee_id)
    return await domain.save_employee(db_for(request), org_id, payload, employee_id)


@app.delete("/api/v1/organizations/{org_id}/employees/{employee_id}", status_code=204, tags=["employees"])
async def delete_employee(org_id: int, employee_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> Response:
    await domain.require_org(db_for(request), user, org_id, domain.MANAGE_ROLES)
    await domain.delete_employee(db_for(request), org_id, employee_id)
    return Response(status_code=204)


@app.get("/api/v1/organizations/{org_id}/employees/{employee_id}/attachments", tags=["attachments"])
async def attachments(org_id: int, employee_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> list[dict[str, Any]]:
    db = db_for(request)
    await domain.require_org(db, user, org_id)
    await domain.verify_child(db, org_id, "employees", employee_id)
    return await db.query("SELECT id, owner_type, owner_id, filename, mime_type, size_bytes, created_at FROM attachments WHERE org_id=? AND owner_type='employee' AND owner_id=? ORDER BY created_at DESC, id DESC", [org_id, employee_id])


@app.post("/api/v1/organizations/{org_id}/employees/{employee_id}/attachments", tags=["attachments"])
async def upload_attachment(org_id: int, employee_id: int, request: Request, file: UploadFile = File(...), user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db, settings = db_for(request), settings_for(request)
    await domain.require_org(db, user, org_id, domain.EDIT_ROLES)
    await domain.verify_child(db, org_id, "employees", employee_id)
    content = await file.read(settings.max_attachment_bytes + 1)
    if len(content) > settings.max_attachment_bytes:
        raise HTTPException(status_code=413, detail="Attachments are limited to 5 MB")
    result = await db.execute("INSERT INTO attachments (org_id, owner_type, owner_id, filename, mime_type, size_bytes, bytes) VALUES (?, 'employee', ?, ?, ?, ?, ?)",
                              [org_id, employee_id, file.filename or "attachment", file.content_type or "application/octet-stream", len(content), content])
    return (await db.one("SELECT id, owner_type, owner_id, filename, mime_type, size_bytes, created_at FROM attachments WHERE id=?", [result.last_insert_id])) or {}


@app.get("/api/v1/organizations/{org_id}/attachments/{attachment_id}/content", tags=["attachments"])
async def attachment_content(org_id: int, attachment_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> Response:
    db = db_for(request)
    await domain.require_org(db, user, org_id)
    row = await domain.verify_child(db, org_id, "attachments", attachment_id)
    data = await db.one("SELECT bytes FROM attachments WHERE id=? AND org_id=?", [attachment_id, org_id])
    return Response(content=(data or {}).get("bytes") or b"", media_type=row.get("mime_type") or "application/octet-stream", headers={"Content-Disposition": f'attachment; filename="{row.get("filename") or "attachment"}"'})


@app.delete("/api/v1/organizations/{org_id}/attachments/{attachment_id}", status_code=204, tags=["attachments"])
async def delete_attachment(org_id: int, attachment_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> Response:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    await domain.verify_child(db, org_id, "attachments", attachment_id)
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
    await domain.require_org(db_for(request), user, org_id, domain.EDIT_ROLES)
    return await domain.add_payment(db_for(request), org_id, invoice_id, payload)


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
            await db.execute("INSERT INTO attachments (org_id, owner_type, owner_id, filename, mime_type, size_bytes, bytes) VALUES (?, 'employee', ?, ?, ?, ?, ?)",
                             [org_id, payload.employee_id, f"{payload.letter_type}.pdf", file.content_type or "application/pdf", len(content), content])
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
