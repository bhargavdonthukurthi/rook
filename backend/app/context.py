"""Request context: the one place an org-scoped route learns who is calling,
in which organization, with which role, and which modules that organization
may use (ARCHITECTURE.md §10.1).

Every route whose path contains ``{org_id}`` must declare
``ctx: OrgContext = Depends(org_context(...))``; a test fails if one doesn't.
"""
from __future__ import annotations

import dataclasses
from dataclasses import dataclass, field
from typing import Any, Callable

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from . import apikeys, auth, domain, events
from .observability import log_event
from .scopes import required_scope
from .settings import Settings
from .storage import ObjectStorage
from .turso import TursoPipelineClient

security = HTTPBearer(auto_error=False)


import time

_USER_CACHE: dict[int, tuple[dict[str, Any], float]] = {}
_MEMBERSHIP_CACHE: dict[tuple[int, int], tuple[dict[str, Any] | None, float]] = {}
AUTH_CACHE_TTL = 30.0  # seconds


def clear_auth_cache() -> None:
    _USER_CACHE.clear()
    _MEMBERSHIP_CACHE.clear()


async def get_cached_user(db: TursoPipelineClient, settings: Settings, user_id: int) -> dict[str, Any]:
    if settings.environment.strip().lower() not in {"test"}:
        now = time.monotonic()
        cached = _USER_CACHE.get(user_id)
        if cached is not None and now < cached[1]:
            return dict(cached[0])
    user = await domain.get_user(db, user_id)
    if settings.environment.strip().lower() not in {"test"}:
        _USER_CACHE[user_id] = (dict(user), time.monotonic() + AUTH_CACHE_TTL)
    return user


async def get_cached_membership(db: TursoPipelineClient, settings: Settings, user_id: int, org_id: int) -> dict[str, Any] | None:
    if settings.environment.strip().lower() not in {"test"}:
        now = time.monotonic()
        key = (user_id, org_id)
        cached = _MEMBERSHIP_CACHE.get(key)
        if cached is not None and now < cached[1]:
            return dict(cached[0]) if cached[0] is not None else None
    row = await db.one(
        "SELECT o.plan_id AS plan_id, m.role AS role FROM orgs o "
        "LEFT JOIN org_members m ON m.org_id = o.id AND m.user_id = ? "
        "WHERE o.id = ? AND o.status = 'active'",
        [user_id, org_id],
    )
    if settings.environment.strip().lower() not in {"test"}:
        _MEMBERSHIP_CACHE[(user_id, org_id)] = (dict(row) if row else None, time.monotonic() + AUTH_CACHE_TTL)
    return row


def db_for(request: Request) -> TursoPipelineClient:
    return request.app.state.db


def storage_for(request: Request) -> ObjectStorage:
    return request.app.state.storage


def settings_for(request: Request) -> Settings:
    return request.app.state.settings


@dataclass(frozen=True)
class Principal:
    """Who is calling: a signed-in person, or an agent using an API key."""
    kind: str  # "user" | "agent"
    user: dict[str, Any]
    key: dict[str, Any] | None = None

    @property
    def ref(self) -> str:
        return f"agent:{self.key['id']}" if self.kind == "agent" and self.key else f"user:{self.user['id']}"


async def resolve_principal(
    request: Request, credentials: HTTPAuthorizationCredentials | None = None, *, enforce_limits: bool = True,
) -> Principal:
    if credentials is None:
        credentials = await security(request)
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(status_code=401, detail="Authentication is required")
    db, settings = db_for(request), settings_for(request)
    token = credentials.credentials
    ip_address = request.client.host if request.client else None
    user_agent = request.headers.get("user-agent")
    correlation_id = request.headers.get("x-request-id") or events.new_correlation_id()
    if token.startswith(apikeys.KEY_PREFIX):
        key = await apikeys.authenticate_key(db, token)
        if key is None:
            raise HTTPException(status_code=401, detail="Invalid or expired API key")
        if enforce_limits:
            apikeys.RATE_LIMITER.check(int(key["id"]), settings.agent_rate_limit_per_minute)
        # Agents act for the organization, accountable to the person who created the key.
        user = {"id": int(key.get("created_by_user_id") or 0), "username": f"agent:{key['name']}", "display_name": key["name"],
                "email": None, "is_super_admin": 0, "principal": "agent", "api_key_id": int(key["id"])}
        principal = Principal("agent", user, key)
        actor = events.Actor(user_id=int(key["id"]), actor_type="agent", ip_address=ip_address, user_agent=user_agent,
                             correlation_id=correlation_id, role="member")
    else:
        user_id = auth.decode_access_token(settings, token)
        user = await get_cached_user(db, settings, user_id)
        principal = Principal("user", user)
        actor = events.Actor(user_id=int(user["id"]), actor_type="user", ip_address=ip_address, user_agent=user_agent,
                             correlation_id=correlation_id)
    events.set_actor(actor)
    request.state.principal = principal
    return principal


async def current_user(request: Request, credentials: HTTPAuthorizationCredentials | None = Depends(security)) -> dict[str, Any]:
    """The authenticated caller: a person, or an agent holding an API key."""
    return (await resolve_principal(request, credentials)).user


async def current_human(request: Request, credentials: HTTPAuthorizationCredentials | None = Depends(security)) -> dict[str, Any]:
    """Like current_user, but API keys are refused (account-level endpoints are for people)."""
    principal = await resolve_principal(request, credentials)
    if principal.kind == "agent":
        raise HTTPException(status_code=403, detail="API keys cannot use this endpoint")
    return principal.user


async def require_super_admin(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if int(user.get("is_super_admin") or 0) != 1:
        raise HTTPException(status_code=403, detail="Platform administrator access is required")
    return user


@dataclass
class OrgContext:
    org_id: int
    user: dict[str, Any]
    role: str
    plan_id: str
    db: TursoPipelineClient
    settings: Settings
    actor_type: str = "user"
    _modules: frozenset[str] | None = field(default=None, repr=False)

    async def enabled_modules(self) -> frozenset[str]:
        """Modules the org has switched on (plus the always-on base modules). Loaded lazily and cached."""
        if self._modules is None:
            rows = await self.db.query("SELECT module_id FROM org_modules WHERE org_id = ? AND enabled = 1", [self.org_id])
            self._modules = frozenset(str(row["module_id"]) for row in rows) | domain.BASE_MODULE_IDS
        return self._modules

    async def require_module(self, module_id: str, *, strict: bool = False) -> None:
        """Visibility (org_modules.enabled) AND entitlement (plan) must both allow the module (§6.3).
        Outside `enforce` mode a denial is only logged, unless `strict` (used where the API already enforced it)."""
        enabled = await self.enabled_modules()
        entitled = domain.entitled_modules(self.plan_id) | domain.BASE_MODULE_IDS
        if module_id in enabled and module_id in entitled:
            return
        if strict or self.settings.module_enforcement == "enforce":
            raise HTTPException(status_code=403, detail=f"Your organization is not subscribed to the '{module_id}' module")
        log_event("module.access_denied_shadow", {
            "org_id": self.org_id, "module": module_id,
            "reason": "not_enabled" if module_id not in enabled else "not_entitled",
        }, severity="warning")


def org_context(
    roles: set[str] = domain.READ_ROLES,
    modules: tuple[str, ...] = (),
    strict_modules: bool = False,
) -> Callable[..., Any]:
    """Build the dependency for one route: membership, role and (optionally) module checks in one place."""

    async def dependency(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> OrgContext:
        db = db_for(request)
        settings = settings_for(request)
        row = await get_cached_membership(db, settings, user["id"], org_id)
        principal: Principal = request.state.principal
        if principal.kind == "agent":
            key = principal.key or {}
            if not row or int(key.get("org_id") or 0) != org_id:
                raise HTTPException(status_code=404, detail="Organization not found")   # keys never reveal other organizations
            route = request.scope.get("route")
            scope = required_scope(request.method, getattr(route, "path", ""))
            if scope is None or scope not in key.get("scopes", []):
                raise HTTPException(status_code=403, detail="This API key is not allowed to call this endpoint")
            role = "member"
        else:
            is_super_admin = int(user.get("is_super_admin") or 0) == 1
            if not row or (not row.get("role") and not is_super_admin):
                raise HTTPException(status_code=404, detail="Organization not found")
            role = "owner" if is_super_admin else str(row["role"])
        if role not in roles:
            raise HTTPException(status_code=403, detail="Your organization role cannot perform this action")
        events.set_actor(dataclasses.replace(events.current_actor(), role=role))
        ctx = OrgContext(org_id=org_id, user=user, role=role, plan_id=str(row["plan_id"]), db=db, settings=settings_for(request))
        for module_id in modules:
            await ctx.require_module(module_id, strict=strict_modules)
        return ctx

    dependency.is_org_context = True  # type: ignore[attr-defined]
    return dependency
