---
name: fullstack-saas-architect
description: Trigger when designing, developing, or reviewing full-stack multi-tenant SaaS applications, Python FastAPI async backends, Flutter mobile/web frontends with Clean Architecture, end-to-end system designs (Stripe billing, RBAC, RLS), design systems (tokens, typography, 8pt grid, WCAG 2.1 AA), and responsive UI implementations.
---

# Full-Stack SaaS Engineering & UI/UX Master Skill

For Flutter-specific theming/design-token implementation details, see the sibling [flutter-ui-design-engineer](../flutter-ui-design-engineer/SKILL.md) skill.

---

## Part 1: System Architecture & Multi-Tenancy

### 1. Multi-Tenant Data Isolation Strategy
- **Shared DB, Shared Schema (Row-Level Security / RLS)**: Recommended for standard B2B/B2C SaaS. Enforce `tenant_id` on all tables combined with Postgres Row-Level Security policies or application-level middleware.
- **Shared DB, Separate Schema**: Used for enterprise tiers requiring isolated namespaces without multiplying database infrastructure.
- **Database-per-Tenant**: For strict compliance requirements (HIPAA, FedRAMP, SOC2 Type II).

### 2. Core SaaS Infrastructure Matrix
| Layer | Recommended Pattern / Tooling |
|---|---|
| **Authentication & RBAC** | JWT with tenant payload, OAuth2, Casbin/Pydantic role checks |
| **Billing & Entitlements** | Stripe Billing + Webhook-driven customer subscription sync |
| **Async Tasks & Queues** | Redis + Celery / ARQ for background jobs & webhooks |
| **Rate Limiting** | Redis token-bucket per `tenant_id` and client IP (`slowapi`) |
| **Observability** | OpenTelemetry, Prometheus metrics, structured JSON logging |

---

## Part 2: Python FastAPI Multi-Tenant Backend

### 1. Core Engineering Principles
- **Async-First**: All endpoint handlers, database queries, and external HTTP calls must use non-blocking `async`/`await`.
- **Strict Typing**: Python 3.11+ type hints, Pydantic v2 schemas for request validation and response serialization.
- **Dependency Injection**: Use FastAPI `Depends` for DB sessions, tenant extraction, auth, and permission checks.

### 2. Directory Structure
```text
backend/
├── app/
│   ├── api/
│   │   ├── v1/
│   │   │   ├── endpoints/
│   │   │   └── router.py
│   │   └── deps.py          # Current user, DB session, tenant context
│   ├── core/
│   │   ├── config.py        # pydantic-settings
│   │   ├── database.py      # Async SQLAlchemy engine & sessionmaker
│   │   └── security.py      # Password hashing, JWT creation/verification
│   ├── models/              # SQLAlchemy ORM models (TenantMixin)
│   ├── schemas/             # Pydantic v2 DTOs (Request, Response, Filter)
│   ├── services/            # Business logic and third-party integrations
│   └── main.py
```

---

## Part 3: Flutter Frontend (Clean Architecture)

```text
lib/
├── core/
│   ├── constants/
│   ├── errors/          # Custom Failures and Exceptions
│   ├── network/         # Dio client, auth & token refresh interceptors
│   └── theme/           # App themes, design tokens, color extensions
├── features/
│   └── <feature_name>/
│       ├── data/
│       │   ├── datasources/
│       │   ├── models/
│       │   └── repositories/
│       ├── domain/
│       │   ├── entities/
│       │   └── repositories/
│       └── presentation/
│           ├── controllers/   # BLoC / Riverpod StateNotifier
│           ├── screens/
│           └── widgets/
└── main.dart
```

Each `features/<feature_name>/` module is self-contained across all three layers (`data` → `domain` → `presentation`); shared cross-feature code belongs in `core/`, never the other way around.


## Part 4: Billing & Stripe Integration

### Subscription Webhook Handler
Sync state safely to avoid missed webhooks by relying on idempotency keys and transactional logic:
```python
@router.post("/webhook")
async def stripe_webhook(request: Request, db: AsyncSession = Depends(get_db)):
    payload = await request.body()
    sig_header = request.headers.get("stripe-signature")
    try:
        event = stripe.Webhook.construct_event(payload, sig_header, STRIPE_WEBHOOK_SECRET)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid payload")

    if event.type == "customer.subscription.updated":
        sub = event.data.object
        await services.billing.update_tenant_subscription(db, sub.customer, sub.status)

    return {"status": "success"}
```

## Part 5: Design Systems & Accessibility
- **8pt Grid**: All margins, paddings, and layout constraints must be multiples of 8 (e.g. 8, 16, 24, 32). Use multiples of 4 for tighter inner-element spacing.
- **Typography Scale**: Use a fluid scale (e.g., 1.25 Modular Scale). Headline: 32px, Subtitle: 20px, Body: 16px, Caption: 12px.
- **WCAG 2.1 AA**:
  - Ensure minimum 4.5:1 text contrast.
  - All interactive elements must have a minimum `48x48dp` touch target bounding box.
  - Keyboard focus rings must be highly visible and contrast with backgrounds.
