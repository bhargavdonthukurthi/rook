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


## Database Async Queries (SQLAlchemy Example)
```python
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.future import select

async def get_invoice(db: AsyncSession, invoice_id: int, tenant_id: int) -> Invoice | None:
    query = select(Invoice).where(Invoice.id == invoice_id, Invoice.tenant_id == tenant_id)
    result = await db.execute(query)
    return result.scalars().first()
```

## Pydantic v2 Schemas
```python
from pydantic import BaseModel, Field, ConfigDict

class InvoiceCreate(BaseModel):
    client_id: int
    amount: float = Field(gt=0)
    notes: str = ""

class InvoiceResponse(InvoiceCreate):
    id: int
    status: str

    model_config = ConfigDict(from_attributes=True)
```

## Multi-Tenant Dependency & JWT Auth
```python
from fastapi import Depends, HTTPException, Security
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
import jwt

security = HTTPBearer()

async def get_current_user_and_tenant(credentials: HTTPAuthorizationCredentials = Security(security)):
    token = credentials.credentials
    try:
        payload = jwt.decode(token, "SECRET_KEY", algorithms=["HS256"])
        return {"user_id": payload.get("sub"), "tenant_id": payload.get("tenant_id")}
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="Invalid auth credentials")

async def get_db_session(ctx: dict = Depends(get_current_user_and_tenant)):
    # Example logic returning a session scoped or verified for ctx['tenant_id']
    pass
```
