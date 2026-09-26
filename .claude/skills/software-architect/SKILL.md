---
name: software-architect
description: Master software architecture skill for enterprise multi-tenant systems. Enforces Domain-Driven Design (DDD), Architectural Decision Records (ADRs), Dual-Zone Schema patterns, event-driven outbox patterns, modular monolith boundaries, and evolutionary architecture.
---

# Master Software Architect Skill

Governs high-level system design, domain boundaries, data isolation, extensibility envelopes, and evolutionary architecture for enterprise multi-tenant SaaS platforms.

---

## 1. Domain-Driven Design (DDD) & System Boundaries

### Bounded Contexts & Decoupled Modules
* **Separation of Concerns**: Decompose the system into cohesive, independently evolvable modules:
  * **Identity & Access Management (IAM)**: Users, Organizations, Memberships, Roles (`owner`, `admin`, `member`, `viewer`).
  * **Commercial & Billing**: Quotes, Invoices, Milestone Claims, Retention Withholding, Payments, Tax Rates.
  * **Project & Contract Management**: Projects, Milestones, Site Expenses, Budgets.
  * **HR & Workforce (Optional Module)**: Employees, Roster, Salary Records, Formal Letters.
  * **Document Signing & Stamping**: Digital seal placement, PDF composition.
* **Context Invariants**:
  * An Aggregate Root (e.g. `Invoice`, `Organization`) enforces all internal business invariants (e.g., `balanceDue = total - retentionAmount - sum(payments)`).
  * Never bypass the Aggregate Root to modify child records directly without recalculating aggregate totals.

---

## 2. The Dual-Zone Schema Pattern (Stripe/Shopify Extensibility)

Every primary business entity must implement a **Dual-Zone Data Model**:

```
┌────────────────────────────────────────────────────────────────────────┐
│                        DUAL-ZONE TABLE PATTERN                         │
├───────────────────────────────────┬────────────────────────────────────┤
│   ZONE 1: STRICT INDEXED BASE     │     ZONE 2: OPEN METADATA          │
│   (Relational / Fast Query / FK)  │     (Flexible JSON Envelope)       │
├───────────────────────────────────┼────────────────────────────────────┤
│ • Primary & Tenant Keys (id, org) │ • meta_json: {                     │
│ • State & Status (status, kind)   │     "po_number": "PO-8812",        │
│ • Financial Totals & Math         │     "custom_attributes": {...},    │
│ • Universal Timestamps & Audit    │     "ai_extracted_fields": {...}   │
│                                   │   }                                │
└───────────────────────────────────┴────────────────────────────────────┘
```

### Architectural Principles of the Dual-Zone Model
1. **Zero-Migration Evolution**: New industry-specific fields or AI-extracted metadata live in `meta_json` without requiring DDL database migrations.
2. **Virtual Generated Columns for Hot Filters**:
   * If a JSON field requires frequent filtering, create a SQLite/Turso generated column or Postgres expression index:
     ```sql
     ALTER TABLE documents ADD COLUMN po_number TEXT GENERATED ALWAYS AS (json_extract(meta_json, '$.po_number')) VIRTUAL;
     CREATE INDEX idx_documents_po_number ON documents(org_id, po_number);
     ```
3. **Immutability of Invariants**: Core financial math (gross totals, tax sums, retention withholdings, payment balances) must remain typed relational columns. Never bury core financial balances in untyped JSON.

---

## 3. Multi-Tenant Isolation & Security Partitioning

1. **Mandatory Tenant Scoping (`org_id`)**:
   * Every query, insert, update, and delete on tenant-scoped tables must explicitly include `org_id = :org_id`.
   * Never rely on client-provided `org_id` parameters without cryptographic token verification in the auth middleware (`Session` / JWT claim verification).
2. **Safe Module Soft-Toggles (Zero Data Loss)**:
   * Disabling a module (e.g., turning off `projects` or `letters`) **must never delete data**.
   * It only suppresses the module in the UI navigation and rejects new write requests via entitlement checks (`403 Forbidden: Module 'X' is not enabled for this organization`).
   * Re-enabling the module instantly restores all existing records intact.

---

## 4. Centralized Event Bus & Transactional Outbox Pattern

All state-altering actions must emit structured, immutable domain events into an append-only event stream (`events` table):

```
┌─────────────────┐       ┌─────────────────┐       ┌────────────────────────┐
│ Business Action │ ──►   │ Single Database │  ──►  │ Event Stream (events)  │
│ (Create Invoice)│       │   Transaction   │       │ • entity_type: document│
└─────────────────┘       └─────────────────┘       │ • event: doc.created   │
                                                    │ • payload: {...}       │
                                                    └───────────┬────────────┘
                                                                │
                                     ┌──────────────────────────┴────────────┐
                                     ▼                                       ▼
                            [Audit Logging View]                    [AI Agent & Webhook]
```

### Event Contract
* `event_type`: Dot-separated noun-verb string (`invoice.created`, `payment.recorded`, `org.modules_updated`).
* `entity_type`: Table/domain entity name (`documents`, `organizations`, `invoice_payments`).
* `entity_id`: Primary key of the affected entity.
* `payload`: Structured JSON snapshot of the state mutation.
* `created_by_user_id`: Actor identity for complete traceability.

---

## 5. Architectural Decision Records (ADR) Standard

When introducing significant structural changes, document the decision using the standard ADR format:
1. **Title**: Short noun phrase (e.g. *ADR 004: Dual-Zone Schema with SQLite Virtual Columns*).
2. **Context**: What is the problem, motivation, and constraint?
3. **Decision**: What architectural pattern or technology is selected?
4. **Consequences**:
   * *Positive*: Velocity, backward compatibility, performance gains.
   * *Negative / Trade-offs*: Increased memory usage, JSON serialization overhead.
5. **Compliance**: How will this decision be verified and enforced in code reviews/tests?
