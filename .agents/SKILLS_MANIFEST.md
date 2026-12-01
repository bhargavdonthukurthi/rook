# Rook Master Skills Manifest for ChatGPT & AI Coding Agents

This document aggregates all 14 specialized architectural, financial, backend, and frontend skills for the Rook multi-tenant SaaS platform.

## Table of Contents

- [ai-agent-copilot](#ai-agent-copilot)
- [api-system-architect](#api-system-architect)
- [database-architect](#database-architect)
- [design-taste-frontend](#design-taste-frontend)
- [financial-billing-engine](#financial-billing-engine)
- [flutter-clean-architecture](#flutter-clean-architecture) (legacy: FastAPI/Flutter; backend is Rust now)
- [flutter-ui-design-engineer](#flutter-ui-design-engineer) (legacy: FastAPI/Flutter; backend is Rust now)
- [flutter-ui-expert](#flutter-ui-expert) (legacy: FastAPI/Flutter; backend is Rust now)
- [fullstack-saas-architect](#fullstack-saas-architect) (legacy: FastAPI/Flutter; backend is Rust now)
- [pdf-document-engineering](#pdf-document-engineering) (legacy: FastAPI/Flutter; backend is Rust now)
- [saas-fastapi-backend](#saas-fastapi-backend) (legacy: FastAPI/Flutter; backend is Rust now)
- [software-architect](#software-architect)
- [ui-ux-design-system](#ui-ux-design-system)
- [ui-ux-pro-max](#ui-ux-pro-max)

---

<a name="ai-agent-copilot"></a>

# Skill: ai-agent-copilot

---
name: ai-agent-copilot
description: Architectural skill for AI Copilot, MCP tool calling interfaces, background event subscriptions, and Human-in-the-Loop financial safety guardrails.
---

# AI Copilot & Event Automations Architecture

Governs autonomous background agents, in-app voice/chat copilots, Model Context Protocol (MCP) tool execution, and safety guardrails in the Rook operating system.

---

## 1. The Tripartite AI Architecture

```
┌────────────────────────────────────────────────────────────────────────┐
│                        THE TRIPARTITE AI SYSTEM                        │
├────────────────────┬────────────────────┬──────────────────────────────┤
│ 1. THE HANDS       │ 2. THE EYES        │ 3. THE CONSCIENCE            │
│ (Atomic Tools)     │ (The Event Bus)    │ (Human-in-the-Loop)          │
├────────────────────┼────────────────────┼──────────────────────────────┤
│ Deterministic      │ Centralized audit  │ Confirmation barriers on     │
│ Pydantic v2 tools  │ stream (`events`)  │ financial mutation; AI only  │
│ for entity action  │ triggering alerts  │ drafts, human approves       │
└────────────────────┴────────────────────┴──────────────────────────────┘
```

---

## 2. The Hands: Atomic Tool Contracts (MCP / Function Calling)

Every action an AI agent can execute must be **atomic, idempotent, and strictly typed**:

1. **Rule of Atomicity**: Tools perform exactly one state mutation (e.g. `create_client`, `draft_quote`, `record_payment`). Never offer generic polymorphic tools like `manage_everything()`.
2. **Schema Rigor**:
   * All parameters must have non-null types and descriptive docstrings explaining acceptable ranges and units.
   * Dates must accept ISO 8601 UTC strings (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SSZ`).
   * Financial amounts must be floats/decimals $\ge 0$.

---

## 3. The Eyes: Event Stream Subscriptions & Proactive Automations

Background agents listen asynchronously to the append-only `events` table:

| Trigger Event | Automation Triggered | Action Drafted |
|---|---|---|
| `invoice.overdue_7d` | Invoices unpaid 7 days past `due_date` | Pre-drafts polite follow-up email/WhatsApp for 1-click review. |
| `project.handover` | Reaching completion milestone | Generates Retention Release Claim for held retention balance. |
| `expense.logged` | Job expenses exceed 85% of milestone | Fires budget threshold push alert to project manager. |
| `quote.approved` | Client digitally accepts quote | Converts quote to active Project and pre-fills Milestone 1 invoice. |

---

## 4. The Conscience: Human-in-the-Loop Financial Guardrails

1. **Drafting vs. Irreversible Execution**:
   * The AI can freely **extract, parse, draft, and propose** data into `draft` status.
   * The AI can **never** unilaterally transmit legal invoices to counterparties, disburse payments, or delete historical ledgers without human review.
2. **Confirmation UI**:
   * When an agent drafts a document (e.g. from an uploaded bill photo or voice transcript), the UI presents a comparison diff:
     * *Extracted Fields*: Client, Date, Line Items, Tax, Total.
     * *Actions*: `[Edit]`, `[Reject]`, `[Confirm & Issue Invoice]`.

---

<a name="api-system-architect"></a>

# Skill: api-system-architect

---
name: api-system-architect
description: API design and contract architecture skill. Enforces RESTful maturity, OpenAPI/Pydantic v2 schemas, idempotency key patterns, RFC 7807 problem details error handling, cursor pagination, and deterministic AI agent tool interfaces.
---

# API System Architect Skill

Comprehensive architecture guidelines for designing robust, deterministic, AI-ready RESTful APIs and MCP tool contracts.

---

## 1. RESTful Resource Design & Naming Conventions

1. **Nouns, Not Verbs**:
   * Good: `POST /api/v1/organizations/{org_id}/invoices`
   * Bad: `POST /api/v1/createInvoice`
2. **Resource Nesting**:
   * Nest sub-resources when they strictly cannot exist without the parent:
     * `GET /api/v1/organizations/{org_id}/projects/{project_id}/milestones`
   * Do not nest deeper than 2 levels; use top-level filtered endpoints instead:
     * Good: `GET /api/v1/organizations/{org_id}/milestones?project_id=42`
3. **HTTP Methods & Semantic Status Codes**:
   * `GET`: Safe, idempotent. Returns `200 OK`.
   * `POST`: Creates a resource. Returns `201 Created` with `Location` header or resource body.
   * `PUT`: Replaces an entire resource or collection. Returns `200 OK`.
   * `PATCH`: Partial state update. Returns `200 OK`.
   * `DELETE`: Removes a resource. Returns `204 No Content` or `200 OK`.

---

## 2. Idempotency Key Pattern for Financial Mutations

Payment recordings, invoice issuance, and external settlements must support the `Idempotency-Key` header:

```
Client ──► POST /payments (Header: Idempotency-Key: "uuid-1234") ──► Server
                                                                        │
                                      ┌─────────────────────────────────┴────────────────────────┐
                                      ▼                                                          ▼
                           [Key seen in cache/DB?]                                    [Key not seen]
                           Return cached response                                     Process transaction &
                           immediately (Status: 200)                                  persist key with result
```

* Prevents duplicate charges when mobile or web clients experience transient network timeouts and retry.
* Store idempotency keys with a 24-hour TTL in Redis or Turso table.

---

## 3. RFC 7807 Problem Details Error Responses

All API errors (4xx and 5xx) must follow the RFC 7807 Problem Details format:

```json
{
  "type": "https://api.rook.io/errors/validation-failed",
  "title": "Validation Error",
  "status": 422,
  "detail": "Retention percent cannot exceed 20.0% for Subcontractor archetype.",
  "instance": "/api/v1/organizations/4/invoices",
  "code": "RETENTION_LIMIT_EXCEEDED",
  "invalid_params": [
    {
      "field": "retention_percent",
      "reason": "Must be between 0.0 and 20.0"
    }
  ]
}
```

---

## 4. Cursor-Based Pagination & Filtering

Avoid offset pagination (`OFFSET 1000`) for large financial ledgers or event streams:
* Use **Cursor Pagination** using an opaque base64 cursor encoding the last record's `(created_at, id)`:
  ```json
  {
    "items": [...],
    "pagination": {
      "next_cursor": "ZXlKaGJHY2lPaUpTVXpJMU5pSXNJbXRwWkNJNk...",
      "has_more": true,
      "page_size": 25
    }
  }
  ```
* Standard Query Parameters:
  * `limit`: Number of items per page (default: 20, max: 100).
  * `since` / `until`: ISO 8601 UTC date filters (`2026-09-01T00:00:00Z`).
  * `status`: Filter by enum status (e.g. `status=paid&status=partially_paid`).

---

## 5. AI Agent Tool Calling (MCP) Contract Readiness

Every API endpoint intended for AI Copilot or background agent invocation must adhere to deterministic tool contracts:
1. **Pydantic v2 Schema Typing**: Explicit types, non-null defaults, and descriptive field docstrings:
   ```python
   class CreateMilestonePayload(BaseModel):
       title: str = Field(description="Milestone title, e.g. 'Rough-in 100%'")
       billing_percentage: float = Field(ge=0.0, le=100.0, description="Percentage of contract value to claim")
       amount: float = Field(gt=0.0, description="Calculated currency amount for this milestone")
   ```
2. **Zero Ambiguity Inputs**: No unstructured freeform objects (`dict[str, Any]` without documented schema); use typed sub-models.
3. **Atomic Operations**: AI tools must perform one distinct atomic action (e.g. `issue_invoice`, `record_payment`) rather than complex multi-step ambiguous bulk actions.

---

<a name="database-architect"></a>

# Skill: database-architect

---
name: database-architect
description: Database architecture and data modeling skill. Enforces hybrid relational-JSON schemas (SQLite/Turso generated columns), multi-tenant indexing strategies, zero-downtime expand-contract migrations, and optimistic concurrency control.
---

# Database Architect Skill

Specialized architectural guidance for modern relational and hybrid SQL+JSON data platforms (Turso libSQL, SQLite, PostgreSQL).

---

## 1. Hybrid Relational-JSON Data Modeling

### The Strict Core vs. Flexible Envelope Rule
* **Core Relational Attributes**: Keys, foreign relations, universal lifecycle states, and financial amounts that participate in SQL aggregate calculations (`SUM`, `AVG`, `MIN`, `MAX`) must be stored in typed, native columns (`INTEGER`, `REAL`, `TEXT`).
* **Open Metadata Envelope (`meta_json`)**: Industry-specific fields, third-party webhook payloads, and AI extraction tags belong in an extensible `TEXT` / `JSONB` column named `meta_json`.

### Indexing JSON Attributes via Generated Columns
When a field inside `meta_json` becomes a frequent filter or join target, promote it to a **Virtual Generated Column** with an index:

```sql
-- 1. Add virtual column extracting JSON path without duplicating on-disk storage
ALTER TABLE documents 
ADD COLUMN po_number TEXT GENERATED ALWAYS AS (json_extract(meta_json, '$.po_number')) VIRTUAL;

-- 2. Create multi-tenant composite index
CREATE INDEX idx_documents_po_number ON documents(org_id, po_number);
```

---

## 2. Multi-Tenant Indexing Hierarchy

In a shared-database multi-tenant system, **every index must be tenant-aware**:

1. **The Golden Rule**: The tenant key (`org_id`) must almost always be the **leading column** in compound indexes:
   * Good: `CREATE INDEX idx_invoices_lookup ON documents(org_id, status, created_at);`
   * Bad: `CREATE INDEX idx_invoices_status ON documents(status);`
2. **Equality Before Range**:
   * Order composite index columns: `(Tenant Key, Equality Filter, Range Filter / Sort Column)`.
   * Example query: `WHERE org_id = 4 AND status = 'unpaid' ORDER BY created_at DESC;`
   * Optimal index: `CREATE INDEX idx_docs_filter_sort ON documents(org_id, status, created_at DESC);`
3. **Covering Indexes**:
   * For ultra-high-frequency dashboard KPIs, construct covering indexes so queries never touch disk table rows:
     ```sql
     CREATE INDEX idx_invoice_kpis ON documents(org_id, status, total, balance_due);
     ```

---

## 3. Zero-Downtime Migration Pattern (Expand-Contract)

Never execute destructive DDL (e.g. dropping columns or renaming columns) in a single deployment:

```
┌────────────────────────────────────────────────────────────────────────┐
│                        EXPAND-CONTRACT PATTERN                         │
├────────────────────┬────────────────────┬──────────────────────────────┤
│ 1. EXPAND (Deploy) │ 2. MIGRATE (Async) │ 3. CONTRACT (Final Deploy)   │
├────────────────────┼────────────────────┼──────────────────────────────┤
│ • Add new column   │ • Backfill data    │ • Remove deprecated column   │
│ • App writes both  │   from old column  │   from app code              │
│   old & new        │   to new column    │ • Drop deprecated column     │
│ • App reads old    │ • Verify parity    │   via safe migration         │
└────────────────────┴────────────────────┴──────────────────────────────┘
```

* Always use `CREATE TABLE IF NOT EXISTS` and `ALTER TABLE ... ADD COLUMN` in transactional migration scripts.
* Test all migration scripts against both empty databases and existing populated production databases.

---

## 4. Concurrency Control & Optimistic Locking

To prevent "lost updates" when two users (or an AI agent and a human user) edit an invoice or project simultaneously:
1. Every primary record maintains `updated_at` (or integer `version`).
2. Updates must include the previous timestamp in the `WHERE` clause:
   ```sql
   UPDATE documents 
   SET status = 'paid', balance_due = 0, updated_at = datetime('now')
   WHERE id = :id AND org_id = :org_id AND updated_at = :expected_updated_at;
   ```
3. If `rows_affected == 0`, throw `409 Conflict: The document was modified by another session. Please refresh and review before saving.`

---

## 5. Event Store Architecture

The `events` table serves as the immutable audit log and domain event bus:

```sql
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    org_id INTEGER NOT NULL,
    event_type TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id INTEGER NOT NULL,
    payload TEXT NOT NULL DEFAULT '{}',
    created_by_user_id INTEGER,
    ip_address TEXT,
    user_agent TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_events_lookup 
ON events(org_id, event_type, created_at DESC);
```

* **Append-Only**: No updates or deletes are ever permitted on `events`.
* **Idempotent Consumers**: Webhooks and AI event processors track the last processed `id` to ensure exactly-once semantics.

---

<a name="design-taste-frontend"></a>

# Skill: design-taste-frontend

---
name: design-taste-frontend
description: Anti-AI-slop design skill for modern B2B SaaS. Enforces high-density, crisp business UIs, clean 1px border dividers, no generic bloated cards, complete UI states (ideal, empty, loading shimmer, error), and professional restraint.
---

# Design Taste Frontend: High-Density, Craft-Focused Business UI

Anti-AI-slop design guide. Transforms generic, bloated consumer-template interfaces into crisp, high-density, professional enterprise tools.

---

## 1. The Anti-AI Slop Tenets

1. **No Bloated, Floating Cards**:
   * AI generators love nesting 5 rounded cards with 24px blurred drop shadows inside each other.
   * **Rule**: Favor flat, clean surfaces separated by crisp 1px borders (`#E2E8F0` in light, `#1E293B` in dark) or subtle contrasting background fills. Keep drop shadows extremely restrained (`blurRadius: 4, offset: Offset(0, 1)`).
2. **High Information Density**:
   * Business users work with data (invoices, retention ledgers, employee hours, contract sums). Excessive whitespace forces endless scrolling and obscures critical comparisons.
   * Provide compact list tiles, tight table row heights (36px–44px), and clear inline status chips.
3. **Restrained Iconography & Color**:
   * Avoid juvenile multi-color cartoon icons and generic stock 3D renders.
   * Use clean line icons (e.g., Lucide Icons or Material Symbols) at consistent optical weights (16px to 20px).
   * Color is reserved for semantic state (green for paid/released, amber for pending/held, red for overdue/rejected).
4. **Tabular Figures for Financial Numbers**:
   * Always format currencies, quantities, and dates with monospace/tabular figure features:
     ```dart
     TextStyle(
       fontFeatures: const [FontFeature.tabularFigures()],
       fontWeight: FontWeight.w600,
     )
     ```
   * Align currency amounts and totals to the **Right**; align text and descriptions to the **Left**; align dates and status tags to the **Center**.

---

## 2. The Complete 4-State UI Matrix

Never ship a view that only accounts for the "happy path". Every screen and component must explicitly implement all 4 states:

### A. Ideal State (Populated Data)
* Crisp typography, localized number formatting (e.g. `NumberFormat.currency`), and clean divider separation.
* Secondary actions accessible via hover menus or trailing action buttons without cluttering primary rows.

### B. Loading State (Zero Layout Shift Shimmer)
* Never use a single generic `CircularProgressIndicator()` in the middle of a blank screen.
* Use skeleton shimmer blocks that match the exact shape, height, and layout of the eventual content (headers, cards, table rows).
* Prevents Cumulative Layout Shift (CLS) when data arrives.

### C. Empty State (Zero Data)
* Do not show an empty white void or a raw "No data found".
* Required elements:
  1. A subtle, tasteful icon (e.g. Lucide `folderOpen` or `receipt`).
  2. A clear, reassuring headline (e.g. *"No invoices created yet"*).
  3. A 1-sentence explanation of what will appear here.
  4. A single prominent Call-to-Action button (e.g. *"Create First Invoice"*).

### D. Error State (Failure / Network Disconnect)
* User-friendly explanation of what went wrong (without exposing raw stack traces to end users).
* Actionable recovery button (*"Try Again"*, *"Check Connection"*).
* Optional collapsible technical details for debugging.

---

## 3. Micro-Copy & Form Polish

* **Input Placeholders vs Labels**: Always provide persistent field labels above inputs; never rely solely on disappearing hint text.
* **Inline Validation**: Place validation error text directly below the invalid input immediately upon blur or submission, highlighting the input border in error red.
* **Confirmation Dialogs**: Destructive actions (deleting an invoice, voiding a milestone) must use a modal dialog with explicit button labels (e.g. *"Delete Invoice"*, not *"OK"*).

---

<a name="financial-billing-engine"></a>

# Skill: financial-billing-engine

---
name: financial-billing-engine
description: Specialized financial mathematics, invoicing, tax calculation, retention withholding, payment allocation, and multi-currency accounting precision skill.
---

# Financial Billing Engine & Accounting Precision

Master guidelines for financial computations, construction retention withholding, tax calculation models, and multi-currency ledgers across Flutter and Python.

---

## 1. Universal Financial Calculation Sequence

All financial totals must be evaluated in a strictly ordered, deterministic pipeline across both frontend (Dart) and backend (Python):

```
┌────────────────────────────────────────────────────────────────────────┐
│                      FINANCIAL CALCULATION ORDER                       │
├────────────────────────────────────────────────────────────────────────┤
│ 1. Line Items Subtotal = Sum(quantity × unit_price)                    │
│ 2. Discount Amount     = Percentage (subtotal × %) OR Fixed Amount     │
│ 3. Taxable Base        = Subtotal - Discount Amount                    │
│ 4. Tax Amount          = Taxable Base × (tax_percent / 100)            │
│ 5. Gross Total         = Taxable Base + Tax + Shipping + Adjustment    │
│ 6. Retention Held      = Gross Total × (retention_percent / 100)       │
│ 7. Balance Due Now     = Gross Total - Retention Held                  │
│ 8. Outstanding Balance = Balance Due Now - Sum(payments_received)      │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Retention Withholding Mechanics (Subcontractor Domain)

1. **The Retention Contract**:
   * General Contractors withhold a percentage (typically 5% to 10%) from each progress claim until project practical completion.
   * On the invoice:
     * `total` (Gross Total): Full value of work performed.
     * `retention_percent`: Percentage withheld (e.g. 5.0).
     * `retention_amount`: Calculated as `total * (retention_percent / 100)`.
     * `balance_due`: Initial cash receivable = `total - retention_amount`.
     * `retention_status`: Initial state is `'held'`.
     * `retention_release_date`: Typically project completion date + Defects Liability Period (365 days).
2. **Retention Release Flow**:
   * Upon reaching practical completion or warranty expiration, a dedicated **Retention Release Claim** is generated to invoice the accumulated held retention balance.

---

## 3. Tax Calculation Models & Rounding

1. **Tax Exclusive (Standard B2B)**:
   * Line items represent prices *before* tax.
   * Tax is computed on the discounted subtotal: `tax = (subtotal - discount) * (tax_rate / 100)`.
2. **Rounding Rules**:
   * Round to 2 decimal places using "Half to Even" (Banker's rounding) or consistent standard arithmetic rounding (`round(x, 2)`).
   * Calculate tax on the subtotal sum rather than rounding individual lines to prevent accumulating rounding penny drift ($0.01 discrepancy).
3. **Round Off Line Item**:
   * If a commercial document requires integer cash settlement, an explicit `round_off` adjustment field must capture the fraction (e.g., `-0.40` or `+0.35`) so mathematical equations balance perfectly.

---

## 4. Payment Allocation & Balance Tracking

1. **Status Transitions**:
   * `draft`: Work-in-progress, no ledger impact.
   * `unpaid`: Issued to client, full `balance_due` outstanding.
   * `partially_paid`: Received payments > 0 but < `balance_due`.
   * `paid`: All cash due now has been settled (`balance_due <= 0`).
   * `paid_retention`: Cash settled, but retention remains `'held'`.
   * `void`: Canceled claim, balance zeroed out.
2. **Payment Allocation Invariant**:
   * `sum(payments.amount) <= total - retention_amount`.
   * If an incoming payment exceeds the remaining cash due, throw validation error or record the surplus as an unallocated customer credit note.

---

## 5. Multi-Currency Hygiene & Safe Symbols

* Store currency codes as ISO 4217 strings (`INR`, `USD`, `EUR`, `GBP`, `AED`, `SAR`).
* Safe PDF display: Standard PDF fonts (Helvetica) do not include glyphs for symbols like `₹`, `₽`, `₺`. Always sanitize currency symbols in PDF generation (`₹` $\to$ `Rs.`, `AED` $\to$ `AED `).

---

<a name="flutter-clean-architecture"></a>

# Skill: flutter-clean-architecture (legacy: FastAPI/Flutter; backend is Rust now)

---
name: flutter-clean-architecture
description: Trigger when designing, developing, or refactoring Flutter applications, state management (Bloc/Riverpod), repository patterns, network clients (Dio), offline caching, and responsive SaaS dashboards.
---

# Flutter Clean Architecture Skill

## Core Architecture Layers
1. **Presentation Layer**: Widgets, Screens, and State Notifiers/Blocs. Presentation must NOT make direct API calls or contain database logic.
2. **Domain Layer**: Pure Dart entities and abstract repository contracts. Free of UI and framework dependencies.
3. **Data Layer**: Concrete repository implementations, Data Sources (Remote via Dio, Local via Isar/Hive/SharedPreferences), and Model DTOs with JSON serialization (`freezed` or `json_serializable`).

## Directory Structure
```text
lib/
├── core/
│   ├── constants/
│   ├── errors/          # Custom Failures and Exceptions
│   ├── network/         # Dio client, interceptors (JWT refresh, auth headers)
│   └── theme/           # App themes and design tokens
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

A repository implementation in `data/repositories/` always returns the `domain/entities/` type, mapping away any DTO/JSON model — the `domain` layer must never import from `data`.

<!--
TODO (content not yet supplied): the skill description also promises concrete
Bloc/Riverpod state-notifier patterns, Dio client/interceptor code, and
offline-caching (Isar/Hive) recipes. Only the layer definitions and directory
structure above were provided — add worked examples before relying on this
skill to cover those areas.
-->

---

<a name="flutter-ui-design-engineer"></a>

# Skill: flutter-ui-design-engineer (legacy: FastAPI/Flutter; backend is Rust now)

---
name: flutter-ui-design-engineer
description: Trigger when implementing pixel-perfect Flutter UI designs, custom themes (ThemeData), Material 3 / Cupertino styling, responsive layouts (LayoutBuilder, MediaQuery), animations, and micro-interactions.
---

# Flutter UI Design Engineer Skill

## 1. Design Token Implementation in Flutter

Always encapsulate design tokens inside `ThemeData` and custom `ThemeExtension` rather than hardcoding colors and dimensions inside widgets:

```dart
// Custom Color Scheme Extension
@immutable
class AppSemanticColors extends ThemeExtension<AppSemanticColors> {
  final Color cardBackground;
  final Color subtleBorder;
  final Color textMuted;

  const AppSemanticColors({
    required this.cardBackground,
    required this.subtleBorder,
    required this.textMuted,
  });

  @override
  AppSemanticColors copyWith({Color? cardBackground, Color? subtleBorder, Color? textMuted}) {
    return AppSemanticColors(
      cardBackground: cardBackground ?? this.cardBackground,
      subtleBorder: subtleBorder ?? this.subtleBorder,
      textMuted: textMuted ?? this.textMuted,
    );
  }

  @override
  AppSemanticColors lerp(ThemeExtension<AppSemanticColors>? other, double t) {
    if (other is! AppSemanticColors) return this;
    return AppSemanticColors(
      cardBackground: Color.lerp(cardBackground, other.cardBackground, t)!,
      subtleBorder: Color.lerp(subtleBorder, other.subtleBorder, t)!,
      textMuted: Color.lerp(textMuted, other.textMuted, t)!,
    );
  }
}
```

Register the extension on `ThemeData.extensions`, and read it via `Theme.of(context).extension<AppSemanticColors>()` — never reach for a raw `Color(0xFF...)` literal inside a widget's `build()` method.

<!--
TODO (content not yet supplied): the skill description also promises coverage of
Material 3 / Cupertino styling, responsive layouts (LayoutBuilder, MediaQuery),
and animations/micro-interactions. Only the design-token section above was
provided so far — add worked examples for those areas before relying on this
skill to cover them.
-->

---

<a name="flutter-ui-expert"></a>

# Skill: flutter-ui-expert (legacy: FastAPI/Flutter; backend is Rust now)

---
name: flutter-ui-expert
description: Flutter layout constraint and UI architecture mastery skill. Prevents RenderFlex overflow errors, ensures safe dialog constraints, builds responsive desktop vs mobile layouts (LayoutBuilder), avoids keyboard crashes, and guarantees buttery-smooth rendering.
---

# Flutter UI Expert: Layout Constraint Mastery & UI Architecture

Senior Flutter engineering skill focusing on constraint correctness, zero-overflow rendering, responsive desktop/web/mobile adaptation, and stateful widget hygiene.

---

## 1. Constraint Mastery: Zero `RenderFlex` Overflows

### The Golden Rule of Flutter Layout
> **Constraints go down. Sizes go up. Parent sets position.**

### Common Crash Scenarios & Defenses
1. **Unbounded Flex inside Scrollables**:
   * *Anti-Pattern*: Putting `Expanded` or `Spacer` directly inside a vertical `ListView` or `SingleChildScrollView`.
   * *Crash*: `RenderFlex children have non-zero flex but incoming height constraints are unbounded.`
   * *Fix*: Remove `Expanded` and use fixed sizing, or set `shrinkWrap: true` with bounded parent, or use a `CustomScrollView` with slivers.
2. **Intrinsic Flex inside `AlertDialog`**:
   * *Anti-Pattern*: Putting a `Column(children: [Expanded(...)])` or dynamic `ListView` inside `AlertDialog.content`.
   * *Crash*: Dialog has no bounded height by default, triggering an immediate layout assertion failure.
   * *Fix*: Always wrap dialog content in a bounded `SizedBox`:
     ```dart
     AlertDialog(
       content: SizedBox(
         width: 500,
         height: MediaQuery.of(context).size.height * 0.6,
         child: MyScrollableContent(),
       ),
     )
     ```
3. **Horizontal Text Overflows in Rows**:
   * *Anti-Pattern*: `Row(children: [Text(longTitle), TrailingWidget()])`
   * *Crash*: `A RenderFlex overflowed by XX pixels on the right.`
   * *Fix*: Always wrap dynamic text in `Expanded` or `Flexible` with an ellipsis overflow:
     ```dart
     Row(
       children: [
         Expanded(
           child: Text(
             longTitle,
             maxLines: 1,
             overflow: TextOverflow.ellipsis,
           ),
         ),
         const SizedBox(width: 8),
         TrailingWidget(),
       ],
     )
     ```

---

## 2. Responsive Multi-Platform Layouts

Rook targets Web, Desktop (macOS/Windows/Linux), and Mobile (iOS/Android). Views must dynamically adapt across breakpoints:

### Breakpoint Matrix
| Form Factor | Viewport Width | Navigation Mode | Content Layout |
|---|---|---|---|
| **Mobile** | `< 640px` | Bottom Navigation Bar + Bottom Sheet | Single column, full-width cards, modal sub-screens |
| **Tablet** | `640px – 1024px` | Collapsible Navigation Rail | 2-column cards, hybrid modal sheets |
| **Desktop / Web** | `> 1024px` | Persistent Navigation Rail / Drawer | Split-screen master-detail views, side-by-side forms |

### Component-Level Responsiveness with `LayoutBuilder`
Do not rely exclusively on `MediaQuery.of(context).size.width` for inner widgets. Use `LayoutBuilder` so the widget adapts to the width of its *immediate parent container* (e.g. when nested inside split panes or drawer margins):
```dart
LayoutBuilder(
  builder: (context, constraints) {
    if (constraints.maxWidth > 800) {
      return _buildDesktopDualPane();
    }
    return _buildMobileSingleColumn();
  },
)
```

---

## 3. Keyboard Avoidance & Input Usability

1. **Forms**:
   * Always wrap form screens with `SingleChildScrollView` and set:
     ```dart
     SingleChildScrollView(
       keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
       padding: const EdgeInsets.all(16),
       child: Form(...),
     )
     ```
2. **Bottom Sheets**:
   * When showing bottom sheets containing `TextField` inputs, set `isScrollControlled: true` and pad bottom with keyboard insets:
     ```dart
     showModalBottomSheet(
       context: context,
       isScrollControlled: true,
       builder: (context) => Padding(
         padding: EdgeInsets.only(
           bottom: MediaQuery.of(context).viewInsets.bottom,
         ),
         child: MyBottomSheetForm(),
       ),
     );
     ```

---

## 4. Widget Decomposition & Rebuild Optimization

* **Never create giant 1000-line monolithic `build()` methods** with multiple private `_buildRow()`, `_buildSection()` helper methods. Helper methods do not create separate element nodes; whenever any state changes, the entire enclosing widget re-runs all helper functions.
* **Extract into dedicated `StatelessWidget` / `StatefulWidget` classes**: Extracted widgets gain their own `BuildContext` and can be marked `const`, allowing Flutter's render engine to short-circuit rebuilds completely.

---

<a name="fullstack-saas-architect"></a>

# Skill: fullstack-saas-architect (legacy: FastAPI/Flutter; backend is Rust now)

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

<!--
TODO (content not yet supplied): the skill description also promises Stripe
billing implementation detail, concrete RBAC/Casbin policy examples, and a
design-system section (typography scale, 8pt spacing grid, WCAG 2.1 AA
contrast/focus rules). Only Parts 1-3 above were provided — add worked
examples for those areas before relying on this skill to cover them.
-->

---

<a name="pdf-document-engineering"></a>

# Skill: pdf-document-engineering (legacy: FastAPI/Flutter; backend is Rust now)

---
name: pdf-document-engineering
description: High-fidelity multi-page PDF generation in Dart, custom tables, multi-currency safe rendering, page break management, and DocStamper vector/raster compositing.
---

# PDF Document Engineering & DocStamper Architecture

Specialized engineering rules for constructing print-ready, multi-page business documents, quotes, tax invoices, and legal HR letters in Flutter (`pdf` / `printing` packages).

---

## 1. Character Encoding & Font Crash Prevention

### The WinAnsi Encoding Limitation
Standard Base-14 PDF fonts (`Helvetica`, `Times-Roman`, `Courier`) only support standard **WinAnsi (Windows-1252)** encoding:
* **The Crash**: Attempting to draw unsupported glyphs (e.g. `₹` Indian Rupee, `•` bullet point, `’` smart quotes, `…` ellipsis) in Base-14 fonts throws an unhandled exception or renders corrupt characters.
* **The Fix: Glyph Sanitization Pipeline**:
  ```dart
  static String safeCurrencySymbol(String currency) {
    return currency
        .replaceAll('₹', 'Rs.')
        .replaceAll('₽', 'RUB')
        .replaceAll('₺', 'TRY')
        .replaceAll('₴', 'UAH')
        .replaceAll('₸', 'KZT');
  }

  static String safeText(String text) {
    return text
        .replaceAll('•', '·')      // Replace bullet with WinAnsi middle dot
        .replaceAll('–', '-')      // En-dash to hyphen
        .replaceAll('—', '--')     // Em-dash
        .replaceAll('’', "'")      // Smart apostrophe
        .replaceAll('“', '"')      // Smart quotes
        .replaceAll('”', '"')
        .replaceAll('…', '...')    // Ellipsis
        .replaceAll('\u00A0', ' '); // Non-breaking space
  }
  ```
* **Arabic & RTL Support**:
  * For Arabic text (e.g., company names in UAE/Saudi Arabia), load a bundled TTF font (e.g. `NotoNaskhArabic-Regular.ttf`) dynamically into `pw.Font.ttf(...)`.

---

## 2. Multi-Page Pagination & Page-Break Protection

1. **The Orphaned Block Problem**:
   * Critical blocks like Bank Transfer Details or Grand Totals can awkwardly split across two pages if they start near the bottom of a page.
2. **Defensive Page Breaks (`pw.NewPage`)**:
   * Estimate the block's required vertical height and invoke `pw.NewPage(freeSpace: ...)` to push the entire block onto a fresh page if insufficient room remains:
     ```dart
     // Estimate bank table height (header + rows + padding)
     final requiredHeight = 60.0 + bankDetails.split('\n').length * 22.0;
     pw.NewPage(freeSpace: requiredHeight);
     pw.Container(
       padding: const pw.EdgeInsets.all(16),
       child: bankDetailsTable,
     );
     ```

---

## 3. Custom Table Layout & Alignment Matrix

* **Column Sizing**:
  * Serial Number (`#`, `S.No`): Fixed 35–40pt.
  * Description / Scope: Flex column (`FlexColumnWidth(5)` or `FixedColumnWidth(260)`).
  * Quantity: Fixed 55–60pt.
  * Unit Rate: Fixed 70–80pt.
  * Amount / Total: Fixed 80–90pt.
* **Cell Alignment**:
  * Financial Amounts & Numbers $\to$ `Alignment.centerRight`
  * Serial Numbers & Quantities $\to$ `Alignment.center`
  * Descriptions & Scope of Work $\to$ `Alignment.centerLeft`

---

## 4. DocStamper & Digital Signature Engine

### PDF Rasterization & Overlay Compositing
To allow interactive placement of digital company stamps and authorized signatures:
1. Rasterize input PDF pages at **150 DPI** using `Printing.raster(docBytes, dpi: 150)`.
2. Extract page dimensions in PDF points (`595.0 × 842.0` for A4).
3. Position vector SVG stamp or raster PNG signature using normalized relative coordinates `(stampX, stampY)`:
   ```dart
   final sW = placement.relativeStampWidth * pageWidth;
   final sH = placement.relativeStampHeight * pageHeight;
   final sX = placement.stampX * pageWidth;
   final sY = placement.stampY * pageHeight;

   pw.Stack(
     children: [
       pw.Image(bgImage, fit: pw.BoxFit.fill),
       pw.Positioned(
         left: sX,
         top: sY,
         child: pw.SvgImage(svg: stampSvg, width: sW, height: sH),
       ),
     ],
   );
   ```
4. Re-compile and export the signed, stamped document via `pdf.save()`.

---

<a name="saas-fastapi-backend"></a>

# Skill: saas-fastapi-backend (legacy: FastAPI/Flutter; backend is Rust now)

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

---

<a name="software-architect"></a>

# Skill: software-architect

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

---

<a name="ui-ux-design-system"></a>

# Skill: ui-ux-design-system

---
name: ui-ux-design-system
description: Trigger when discussing, reviewing, or designing user interfaces, design systems, design tokens (typography, color scales, spacing, shadows), component hierarchy, responsive layouts, accessibility (WCAG 2.1 AA), and UX wireframes.
---

# UI/UX & Design Systems Skill

## 1. Design Token Specifications

### 8pt Spacing Grid
All margins, paddings, and layout dimensions must align to the 8pt/4pt rhythm:
- `xxs`: 2px | `xs`: 4px | `sm`: 8px | `md`: 16px | `lg`: 24px | `xl`: 32px | `2xl`: 48px | `3xl`: 64px

### Typography Scale (Fluid Modular Scale 1.25)
- **Display**: 36px–44px / Line-height 1.15 / Bold (700)
- **Heading 1**: 28px–32px / Line-height 1.2 / SemiBold (600)
- **Heading 2**: 22px–24px / Line-height 1.25 / SemiBold (600)
- **Heading 3**: 18px–20px / Line-height 1.3 / Medium (500)
- **Body Regular**: 15px–16px / Line-height 1.5 / Regular (400)
- **Body Small / Caption**: 12px–13px / Line-height 1.4 / Regular (400)

### Color Hierarchy & Accessibility
- **WCAG 2.1 AA Standard**: Minimum 4.5:1 contrast ratio for normal text, 3:1 for large text and interactive UI elements.
- **Semantic Palettes**:
  - `Primary`: Brand accent for primary CTAs and active states.
  - `Neutral / Surface`: Dark text (`#111827`), Subtle text (`#6B7280`), Card surfaces (`#FFFFFF` / `#1F2937`), Backgrounds (`#F9FAFB` / `#111827`).
  - `Feedback`: Success (Emerald), Warning (Amber), Error (Rose), Info (Sky).

---

## 2. Component State Matrix

Every interactive component spec must document all 6 UI states:
1. **Default / Rest**: Standard resting appearance.
2. **Hover / Pointer Focus**: Subtle surface elevation or 5–10% brightness shift.
3. **Active / Pressed**: Scaled down slightly (e.g., `scale(0.98)`) or deeper shade.
4. **Focused (Keyboard)**: High-visibility focus ring (2px solid primary accent with 2px offset).
5. **Loading / Skeleton**: Shimmer animation or embedded spinner without shifting element layout dimensions.
6. **Disabled**: Opacity reduced to 40–50%, `pointer-events: none`, no cursor change.

---

## 3. Empty & Error States

- **Empty State**: Clear illustration/icon + headline explaining what's missing + concise description + single prominent CTA to populate data.
- **Form Error State**: Inline error messages directly underneath the invalid input (never top-of-form only) with clear remediation instructions.

---

## 4. Anti-Patterns to Avoid
- Never use pure black (`#000000`) for text on pure white (`#FFFFFF`); use `#111827` or `#1E293B` to avoid visual vibration.
- Never rely on color alone to convey status (always pair color with an icon or text label).
- Avoid layout shift (CLS) during loading; reserve fixed aspect ratio containers for images and asynchronous widgets.

---

<a name="ui-ux-pro-max"></a>

# Skill: ui-ux-pro-max

---
name: ui-ux-pro-max
description: Master UI/UX design intelligence skill. Enforces 8pt grid, 60-30-10 color balance rule, WCAG 2.1 AA accessibility (minimum 48x48dp touch targets), typography hierarchy, semantic palettes, and design tokens for Flutter and web.
---

# UI/UX Pro Max Design Intelligence

A comprehensive design intelligence skill for building accessible, visually balanced, enterprise-grade user interfaces in Flutter and web applications.

---

## 1. The 60-30-10 Color Balancing Rule

Every screen and view must adhere to the 60-30-10 chromatic balance:
* **60% Dominant Surface (Neutral)**: The foundation background, canvas, and main card surfaces (`#FFFFFF` in light mode, `#0F172A` / `#111827` in dark mode).
* **30% Structural Secondary (Subtle Structure)**: Sidebars, navigation rails, table headers, container borders (1px `#E2E8F0` / `#1E293B`), chips, card outlines, and secondary text (`#64748B` / `#94A3B8`).
* **10% Accent (High-Intent Action)**: Primary CTA buttons, active selection tabs, focus rings, progress claim indicators, and key metric badges. Never paint large background areas with the primary accent color.

---

## 2. 8pt Spatial & Layout Grid System

All margins, paddings, sizing, and layout constraints must align strictly to the 8pt/4pt rhythm:

| Token | Dimension | Common Use Case |
|---|---|---|
| `space-xxs` | 2px | Hairline dividers, subtle offsets |
| `space-xs` | 4px | Compact badge padding, icon-text gap |
| `space-sm` | 8px | Button inner vertical padding, input gap, chip spacing |
| `space-md` | 16px | Standard card inner padding, list item horizontal padding |
| `space-lg` | 24px | Section gaps, modal padding, dialog margins |
| `space-xl` | 32px | Page header bottom margin, major content block separation |
| `space-2xl` | 48px | Minimum touch target bounding box, hero vertical spacing |
| `space-3xl` | 64px | Full-page desktop layout gutters |

---

## 3. WCAG 2.1 AA Accessibility Standards

1. **Touch Target Size**:
   * All clickable elements (buttons, icon buttons, list tiles, checkboxes, switches) must have a minimum interactive bounds of **48 × 48 dp**.
   * Wrap smaller visual icons in `IconButton` or `SizedBox(width: 48, height: 48)` or use Flutter's `materialTapTargetSize: MaterialTapTargetSize.padded`.
2. **Contrast Ratios**:
   * Normal text (< 18pt regular): Minimum **4.5:1** contrast ratio against its background.
   * Large text (≥ 18pt regular or ≥ 14pt bold) and active UI icons: Minimum **3.0:1** contrast ratio.
3. **Non-Color Conveyance**:
   * Never rely on color alone to indicate status (e.g. green for paid, red for overdue).
   * Always combine color with a clear text label and/or distinct icon (e.g., Check icon + "Paid", Alert icon + "Overdue").
4. **Keyboard & Focus Navigation**:
   * Every interactive element must display a visible focus indicator when selected via keyboard or accessibility navigation.

---

## 4. Typography Hierarchy & Modular Scale

Maintain strict hierarchy so the eye naturally parses document flow:

* **Display / Hero**: `32px–40px` (Weight: 700, Line-height: 1.15) — Analytics KPIs, big metric counters.
* **Heading 1 / Page Title**: `24px–28px` (Weight: 600, Line-height: 1.25) — Screen top headers.
* **Heading 2 / Section Title**: `18px–20px` (Weight: 600, Line-height: 1.3) — Card titles, table group headers.
* **Heading 3 / Subsection**: `15px–16px` (Weight: 600, Line-height: 1.35) — List tile titles, form group labels.
* **Body Regular**: `14px–15px` (Weight: 400, Line-height: 1.5) — Primary content, form input text, table cell values.
* **Caption / Meta**: `11px–12.5px` (Weight: 400 or 500, Line-height: 1.4) — Timestamps, subtitle hints, secondary descriptors.

---

## 5. Flutter Implementation Pattern

Always source tokens through `Theme.of(context)` or custom `ThemeExtension`:
* Use `Color.withValues(alpha: ...)` instead of deprecated `.withOpacity(...)`.
* Never use hardcoded raw colors (e.g. `Color(0xFF2196F3)`) inside screen widgets.
* Support high dynamic contrast in both Light and Dark themes.

---

