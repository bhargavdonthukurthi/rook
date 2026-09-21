from __future__ import annotations

import secrets
from typing import Any

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from . import auth, domain
from .settings import Settings
from .storage import ObjectStorage
from .turso import TursoPipelineClient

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
    clean_suffix = "".join(char if char.isalnum() else "" for char in suffix.lstrip(".")).lower() or "bin"
    clean_kind = "".join(char if char.isalnum() or char in "_-" else "_" for char in kind).strip("_") or "files"
    safe = "".join(char if char.isalnum() or char in "_-" else "_" for char in reference).strip("_") or "document"
    return f"{org_id}/{clean_kind}/{safe}_{secrets.token_hex(6)}.{clean_suffix}"


def client_info(request: Request) -> tuple[str | None, str | None]:
    return (request.client.host if request.client else None, request.headers.get("user-agent"))
