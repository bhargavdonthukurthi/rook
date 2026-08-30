---
name: saas-fastapi-backend
description: Trigger when writing, refactoring, or reviewing Python FastAPI code for SaaS backends, including async SQLAlchemy, Pydantic v2 schemas, multi-tenant middleware, JWT/OAuth2 authentication, and API routing.
---

# FastAPI SaaS Engineering Skill

## Core Principles
1. **Async-First**: Use `async`/`await` for all I/O, database sessions, and network calls.
2. **Strict Typing**: Enforce Python 3.11+ type hints, Pydantic v2 models, and strict response models.
3. **Multi-Tenancy**: Enforce tenant context extraction (`tenant_id` from JWT or subdomain) in every request dependency. Never allow cross-tenant data leaks.
4. **Dependency Injection**: Use FastAPI's `Depends` for database sessions, current user, tenant scope, and permissions.

## Directory Convention
```text
app/
├── api/
│   ├── v1/
│   │   ├── endpoints/
│   │   └── router.py
│   └── deps.py          # Auth, DB, and Tenant dependencies
├── core/
│   ├── config.py        # pydantic-settings
│   ├── database.py      # Async SQLAlchemy engine & sessionmaker
│   └── security.py      # Password hashing, JWT creation & verification
├── models/              # SQLAlchemy ORM models (TenantMixin included)
├── schemas/             # Pydantic v2 DTOs (Request, Response, Filter)
├── services/            # Business logic layer
└── main.py
```

Every endpoint depends on a tenant-scoping dependency from `api/deps.py` before touching `models/` — never filter by `tenant_id` ad hoc inside a route handler.

<!--
TODO (content not yet supplied): the skill description also promises concrete
async SQLAlchemy session/query patterns, Pydantic v2 schema examples,
multi-tenant middleware code, and JWT/OAuth2 flow implementation. Only the
core principles and directory convention above were provided — add worked
examples before relying on this skill to cover those areas.
-->
