# Rook: Master Product & Architecture Specification
## The Modular, Business-Adaptive & AI-Ready Operating System for Small Companies

## Status (2026-12-01): the backend is Rust

* The backend is **`rust_api/`** (Rust, Axum 0.8, libsql/Turso, about 48k lines). It is the only backend. The client is the React web app in **`frontend/`** (React 19, Vite, TypeScript, Tailwind 4, TanStack Query, Radix; pnpm).
* The Python/FastAPI backend and the Flutter/Dart client are **archived** under the git tag `archive/python-flutter-20261201` (their sources lived in `backup/`) and are not built or tested any more.
* This document was written while the backend was Python and the client was Flutter, so the text below still names Python modules, Pydantic, pytest and Dart files. **The behaviour it describes (roles, module rules, money units, API shapes, events, lifecycle rules) is still the contract**; only the implementation moved. Use the table to find the Rust equivalent. Section notes marked "Implementation now in Rust" point back here. Remaining mentions of Flutter and Dart are historical.
* Facts that changed: the latest schema migration is **48** (`rust_api/src/migrations/mod.rs`; the numbering continues the Python sequence, 44 to 48 are Rust-era: 44 module backfill for `timesheets`/`payroll`/`payment_applications`, 45 `document_templates` rebuild, 46 `users.token_version`, 47 `suppliers`, 48 `pos_shifts`); there are **19** registered modules (`rust_api/src/modules.rs`), not 15; the test command is `cargo test --all-targets` in `rust_api/`; the web client is run with `pnpm` from `frontend/` (see [`CLAUDE.md`](./CLAUDE.md)).

### Python name to Rust location

| Python (as named in this document) | Rust location |
| :--- | :--- |
| `backend/app/main.py` (routes, `PUT .../modules`, app startup) | `rust_api/src/routes/*.rs` (one file per area); router `routes::create_router` in `rust_api/src/routes/mod.rs`; startup in `rust_api/src/main.rs` |
| `backend/app/domain.py` (domain logic) | `rust_api/src/db/*.rs` (one file per area: `documents`, `payments`, `organizations`, `clients`, `projects`, `payroll`, `retail_*`, ...) |
| `domain.MODULE_REQUIRES`, `CURRENT_MODULE_IDS`, presets | `rust_api/src/modules.rs` (`CANONICAL_MODULE_IDS`, `module_dependencies`, `preset_modules`); `CURRENT_MODULE_IDS` is an alias in `rust_api/src/migrations/mod.rs` |
| `backend/app/migrations.py` | `rust_api/src/migrations/mod.rs` (one `migrate()`, each step guarded by `schema_migrations`) |
| `backend/app/schemas.py` (Pydantic) | serde request/response structs next to the handlers in `rust_api/src/routes/*.rs` |
| `org_context` / `OrgContext`, `READ_ROLES`/`EDIT_ROLES`/`MANAGE_ROLES`, `domain.can_see_cost` | `OrgContext` extractor and `require_module`/`require_read`/`require_edit`/`require_manage`/`require_counter`/`can_see_cost` in `rust_api/src/auth.rs`; `db::verify_child` in `rust_api/src/db/mod.rs` |
| `app/scopes.py`, API keys, `Idempotency-Key` | `rust_api/src/db/apikeys.rs`, `api_key_scopes` in `rust_api/src/auth.rs`; idempotency records in `rust_api/src/db/customer_accounts.rs` |
| `backend/app/money.py` | `rust_api/src/db/documents.rs` (`to_minor`, `from_minor`, `pct_milli`, `percent_of`, `line_total_minor`) |
| `app/sale_tax.py` | `rust_api/src/db/customer_accounts.rs`, `rust_api/src/db/sales.rs`; settings in `rust_api/src/db/organizations.rs` |
| `app/org_time.py` (organization timezone) | no separate module; timezone is used in `rust_api/src/db/organizations.rs` and `rust_api/src/db/customer_accounts.rs` (unverified) |
| `app/events.py`, `UnitOfWork` | `rust_api/src/db/events.rs` (`emit_event`), `rust_api/src/db/uow.rs` |
| `app/automation.py`, `app/worker.py` (`python -m app.worker`) | `rust_api/src/db/automation.rs`, `rust_api/src/worker/mod.rs`, binary `rust_api/src/bin/worker.rs` (`cargo run --bin worker`; compose service `rust_worker`) |
| `app/backup.py`, `scripts/run_backup.py`, `scripts/restore_backup.py` | `rust_api/src/backup/mod.rs` (dump, seal/unseal, run, prune); no restore script or binary found (unverified) |
| `app/tenant.py` (export, soft delete, purge) | `rust_api/src/db/tenant.rs`, `rust_api/src/routes/tenant.rs` |
| `routes_document_templates.py`, `document_templates.py` | `rust_api/src/routes/document_templates.rs`, `rust_api/src/db/document_templates.rs` |
| `app/template_validation.py` | no dedicated module found in `rust_api/src` (unverified where validation now lives) |
| PII encryption (`encrypt_employee_pii.py`, Fernet) | `rust_api/src/db/pii.rs` (`fernet` crate) |
| object storage (OCI PAR) | `rust_api/src/storage/mod.rs` |
| `backend/tests/` (pytest), `tests/test_libsql_integration.py` | `rust_api/tests/*.rs`; run `cargo test --all-targets` |
| other `backend/scripts/*.py` (audit and money-fixture scripts) | not ported (unverified) |
| `lib/` (Flutter screens, `money.dart`, `home_shell.dart`, `test/money_parity_test.dart`) | removed; the web client is `frontend/src/` (`features/`, `api/`, `design-system/`, `domain/`) |

Other stale documents outside this file (not updated here): `docs/OPERATIONS.md` (Python commands), parts of `docs/retail-runbook.md` and `docs/migration/`.

---

---

## 1. Executive Vision & Market Reality

### 1.1 The Enterprise Gap: Why Rook Exists
Small businesses, subcontractors, and boutique agencies (2 to 50 people) operate in an underserved market:
* **The Enterprise Giants (Oracle, Salesforce, SAP, Ivalua, Procore)** are engineered for 10,000-person corporations. They cost $50,000+ per year, require 6-month consulting implementations, and overwhelm non-technical users with 5,000 menus and bloated forms.
* **Generic Invoicing Apps (Wave, FreshBooks, Invoice2go, QuickBooks Simple)** are too shallow. They do not handle construction retention withholding, progress milestone claims against contracts, job-cost profitability, or official document stamping.
* **The Reality**: 95% of small trade contractors, agencies, and service shops run their operations on **messy Excel spreadsheets, WhatsApp messages, Word doc invoices, and paper bills in glove compartments**.

### 1.2 The Rook Solution
Rook is an **all-in-one, modular business operating system** providing:
1. **3-Minute Day-One Onboarding**: Set up company name, currency, and business type in 3 taps.
2. **Business-Adaptive Pipelines**: The software adapts its navigation, document flows, and financial terms based on the company's business type (e.g. Subcontracting vs. Agency vs. Retail).
3. **Pluggable & Clutter-Free**: Small shops only see the 4–5 modules they actually use daily. Everything else is safely toggled off.
4. **AI-Ready Foundation**: Clean, deterministic APIs (MCP/tools) and a centralized event bus allow autonomous AI agents and voice/chat copilots to run flawlessly on top.

---

## 2. Division of Labor & Tool Ecosystem

To maximize development velocity and specialized intelligence:
* **Claude (Claude Code)**: Owns the **Backend & Data Engineering** (`rust_api/`; originally the Python `backend/`). Responsible for Axum routes, Turso libSQL migrations, request/response structs (originally Pydantic schemas), data integrity, and AI tool contracts. Refer to [`CLAUDE.md`](./CLAUDE.md).
* **Gemini (Antigravity CLI)**: Owns the **Frontend & UI/UX Engineering** (`frontend/`, React; originally the Flutter client in `lib/`). Responsible for the React implementation, responsive views, the design system, Onboarding Wizard, Settings Module Manager, and PDF generation. Refer to [`GEMINI.md`](./GEMINI.md).
* **Single Source of Truth**: This document (`ARCHITECTURE.md`) governs both agents. Neither agent shall introduce schema changes, alter API contracts, or build ad-hoc abstractions without aligning with this master specification.

---

## 3. Core Architectural Tenets

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                            AI WORKFLOW LAYER                                │
│       • In-App Copilot (Voice / Chat)     • Background Event Automations    │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │ (Atomic Tool Calls & Event Bus)
┌──────────────────────────────────────▼──────────────────────────────────────┐
│                         PLUGGABLE MODULE REGISTRY                           │
│  [Clients] [Invoices & Payments] [Quotes] [Projects] [HR] [Doc Stamper]     │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │ (Soft Toggles & Entitlement Checks)
┌──────────────────────────────────────▼──────────────────────────────────────┐
│                              THE BASE ENGINE                                │
│  • Tenant & Multi-Org Partitioning    • Team & Role-Based Access Control    │
│  • Dynamic Module Entitlements        • Centralized Event Stream (`events`) │
│  • Extensible Data Envelope (`meta_json`) on all primary tables              │
└─────────────────────────────────────────────────────────────────────────────┘
```

1. **The Base is Immutable**: Multi-tenancy, authentication, organization branding, role-based access control, the module registry, and the event stream form the permanent foundation.
2. **Operational Capabilities are Pluggable**: Invoicing, Quotes, Projects, HR, and Doc Stamper are independent modules that can be activated or deactivated per organization.
3. **HR is an Optional Module, Not The Base**:
   * *Team & Accounts* (who has an app login: Owner, Admin, Member, Viewer, Cashier) belongs to the Base Engine. It is registered as the `team` module but is **non-toggleable**: always enabled and never hidden by a preset (§6.1), because an owner must always be able to invite and manage logins.
   * *HR & People* (Employee roster, salaries, passport/ID tracking, and HR letter templates) is an optional module that solo contractors or small shops can disable to eliminate UI clutter.
4. **Safe Soft-Toggles (Zero Data Loss)**: Disabling a module hides it completely from the UI navigation, but preserves all database records intact. Re-enabling the module instantly restores the data.
5. **Infinite Extensibility (The Stripe/Shopify Model)**: Every primary table uses a **Hybrid Relational + JSON Metadata** model (`meta_json`). Core financial math is strictly typed and indexed; custom industry fields and AI-extracted data live freely in JSON.
6. **AI-First by Design**: Every backend action is exposed as an atomic, deterministic function compatible with AI tool calling (MCP / function calling), and every state change emits an event into a centralized event bus.

---

## 4. Business Archetype Presets & Deep Domain Workflows

Different industries operate on fundamentally different document pipelines. Rook eliminates irrelevant steps based on the business type:

```
┌────────────────────────────────────────────────────────────────────────┐
│                      UNIVERSAL OPERATIONAL STAGES                      │
├───────────────────┬───────────────────┬────────────────┬───────────────┤
│   1. AGREEMENT    │   2. EXECUTION    │   3. BILLING   │ 4. SETTLEMENT │
│  (Quote / Scope)  │ (Work/Goods/Time) │(Invoice/Claims)│ (Cashflow)    │
└───────────────────┴───────────────────┴────────────────┴───────────────┘
```

---

### Archetype 1: Subcontracting & Construction
* **Target Audience**: Trade contractors, electrical/plumbing subcontractors, HVAC, civil fit-out, engineering fabrication.
* **The Real-World Dynamic**:
  * Work is done under General Contractors (GCs) or developers.
  * Billing occurs in **Progress Milestone Claims** as site work completes.
  * **Retention Withholding**: GCs legally withhold 5% to 10% of each invoice until practical completion, with the remaining balance locked for a 12-month Defects Liability Period (DLP).
  * **Doc Stamping**: Site measurement sheets, compliance certs, and progress bills require official company seal and signature.
* **The Process Chain**:
  ```
  [Quote / Tender] ──► [Project & GC Work Order] ──► [Log Site Materials & Expenses]
                               │
                               ├─► Milestone 1 (Rough-in 100%) ──► [Progress Invoice 1] (Less 5% Retention)
                               ├─► Milestone 2 (Testing 50%)   ──► [Progress Invoice 2] (Less 5% Retention)
                               │                                          │
                               │                                          ▼
                               │                                   [Doc Stamper] (Seal & sign claim)
                               │                                          │
                               │                                          ▼
                               │                                   [Progress Payment Received]
                               ▼ (Practical Completion / 12-Mo Warranty)
                      [Retention Release Invoice] (Releases held retention balance)
                               │
                               ▼
                      [Final Settlement]
  ```
* **Active Modules**: `dashboard`, `projects`, `clients`, `quotes`, `invoices`, `payments`, `doc_stamper`.
* **Hidden Modules**: `employees`, `letters` (unnecessary clutter for trade crews).
* **Pre-Configured Defaults**:
  * `default_due_days`: 30
  * `default_payment_terms`: `"Net 30 Days. 5% Retention withheld until practical completion."`
  * `retention_percent`: 5.0
  * `retention_status`: `'held'`
  * `features.milestone_billing`: true (stored in `orgs.meta_json.features`, see §4.2).

---

### Archetype 2: Digital Agencies & IT Consultancies
* **Target Audience**: Software dev shops, marketing agencies, UI/UX design studios, SEO firms.
* **The Real-World Dynamic**:
  * Selling expertise, deliverables, sprints, and ongoing retainers.
  * Upfront commitment: Standard **50% Advance on Kickoff, 50% on Final Delivery**.
  * Transition to **Monthly Recurring Retainers** for ongoing maintenance.
* **The Process Chain**:
  ```
  [Proposal / Scope Quote]
          │ (Client Signs)
          ▼
  [50% Kickoff Advance Invoice] ──► [Advance Payment Received]
          │
          ▼
  [Client Project Initialized] (Deliverables, sprints & milestones)
          │ (Final Sign-off)
          ▼
  [Final 50% Balance Invoice] ──► [Payment Received]
          │
          ▼
  [Monthly Recurring Retainer] (Auto-bills monthly for maintenance/support)
  ```
* **Active Modules**: `dashboard`, `projects`, `clients`, `quotes`, `invoices`, `payments`, `team`, `employees`.
* **Hidden Modules**: `doc_stamper`, Retention withholding.
* **Pre-Configured Defaults**:
  * `default_due_days`: 15
  * `default_payment_terms`: `"50% Advance on project kickoff, 50% upon final delivery."`
  * `retention_percent`: 0.0

---

### Archetype 3: Professional Services
* **Target Audience**: Law firms, accounting practices, tax advisors, corporate secretarial, audit firms.
* **The Real-World Dynamic**:
  * High compliance, formal engagement letters, hourly or fixed retainer billing.
  * Stamping and certifying official audit notes, resolutions, and declarations.
* **The Process Chain**:
  ```
  [Client Intake & KYC]
          │
          ▼
  [Formal Engagement Letter] ──► [Doc Stamper] (Official seal & signature applied)
          │
          ▼
  [Tax Invoice / Advisory Fee]
          │
          ▼
  [Payment Received]
  ```
* **Active Modules**: `dashboard`, `clients`, `quotes`, `invoices`, `payments`, `letters`, `doc_stamper`, `team`.
* **Hidden Modules**: `projects`, `milestones`, Retention withholding.
* **Pre-Configured Defaults**:
  * `default_due_days`: 14
  * `default_payment_terms`: `"Payment due within 14 days of invoice date."`
  * `features.seal_stamping`: true (see §4.2).

---

### Archetype 4: Direct Sales & Quick Retail
* **Target Audience**: Counter sales, walk-in repair shops, print shops, direct B2B supply.
* **The Real-World Dynamic**:
  * Speed is paramount. No quotes, no sales orders, no project tracking.
  * Customer purchases goods or services on the spot.
* **The Process Chain**:
  ```
  [Direct Invoice / Quick Sale] ──► [Instant Payment (Cash / UPI / Card)] ──► [Thermal Print / WhatsApp PDF]
  ```
  (Today's web app produces A4/A5 PDF receipts and statements that can be shared; thermal printing is not built. Retail user docs: `docs/retail-user-guide.md`, `docs/retail-cashier-quick-card.md`; operations: `docs/retail-runbook.md`.)
* **Active Modules**: `dashboard`, `clients`, `invoices`, `payments`, plus the retail modules `price_book`, `customer_accounts` (credit sales and statements) and `sales` (the sales register and KPIs). `inventory` (stock) and `goods_ledger` (goods held for customers) are offered but left off by the preset. See §6.1.
* **Hidden Modules**: `quotes`, `projects`, `employees`, `letters`, `doc_stamper`.
* **Pre-Configured Defaults**:
  * `default_due_days`: 0
  * `default_payment_terms`: `"Due upon receipt."`

---

### Archetype 5: Custom Setup
* All 15 modules enabled by default with open toggle controls for multi-discipline firms.
* **Pre-Configured Defaults**: `default_due_days`: 15, `default_payment_terms`: empty, `retention_percent`: 0.0, no feature flags.

---

### 4.1 Archetypes Are Reapplicable Templates, Not a Permanent Identity
`business_type` is a label captured at onboarding for analytics and to pick a starting template — it is never read by billing, permissions, or document logic at runtime. The only thing that reads it is the **preset**, and a preset can be re-applied at any time from Settings, not just at signup:
* Re-applying a preset (e.g. "Apply Agency Preset") previews the exact changes first — which modules would turn on/off, which `default_*` fields on `orgs` would change — before the admin confirms. The API supports this as `POST .../apply-preset` with `dry_run: true`, which returns the diff (`modules_enabled`, `modules_disabled`, `defaults_changed`, `features_changed`) and writes nothing.
* It only ever changes **go-forward defaults**. It never rewrites `total`, `retention_percent`, or any other field already stamped onto an existing `document` row.
* A business that doesn't fit one archetype (e.g. does subcontracting *and* retail counter sales) is not a special case to design around later — it's `custom`, today, on day one: all modules enabled, no preset applied, every default independently editable. Custom is a first-class starting point, not a fallback for people who "did onboarding wrong."

### 4.2 Preset Feature Flags
Some archetype behaviours are not modules (e.g. milestone progress billing, official seal stamping on letters). They are boolean flags under `orgs.meta_json.features`, set by the preset and freely editable afterwards. Code reads them only through one helper (`org_feature(org, "milestone_billing")`); a missing key means `false`. Flags never change stored documents (§4.1).

---

## 5. The Extensible Data Architecture: Stripe/Shopify Model

To ensure the backend holds true for **$N$ future modules** without breaking or running schema migrations, every primary table incorporates a **Dual-Zone Schema**.

```
┌────────────────────────────────────────────────────────────────────────┐
│                        UNIVERSAL TABLE ANATOMY                         │
├───────────────────────────────────┬────────────────────────────────────┤
│   STRICT INDEXED BASE (Fast SQL)  │    OPEN METADATA (Infinite Scope)  │
├───────────────────────────────────┼────────────────────────────────────┤
│ • id, org_id                      │ • meta_json: {                     │
│ • status, total, balance_due      │     "work_order_no": "WO-9912",    │
│ • dates (created_at, due_date)    │     "site_supervisor": "David",    │
│ • relational keys (client_id)     │     "safety_cert_id": "SAF-401",   │
│                                   │     "custom_tags": ["urgent"]      │
│                                   │   }                                │
└───────────────────────────────────┴────────────────────────────────────┘
```

### 5.1 Dual-Zone Table Schemas

#### 1. `orgs` (Organizations)
* **Strict Columns**: `id`, `slug`, `name`, `currency`, `brand_color`, `tax_id`, `created_at`, `updated_at`.
* **New Column**: `business_type TEXT NOT NULL DEFAULT 'custom'` (`subcontractor`, `agency`, `professional`, `retail`, `custom`). Defaults to `custom`, not a bare `'general'` that no archetype defines — every org, including ones that existed before this column did, must land on a real, defined archetype. See §8 Phase 1 for the required backfill.
* **New Column**: `plan_id TEXT NOT NULL DEFAULT 'trial'` (forward-compatible entitlement hook — see §6.3. No billing provider is wired up yet; this column exists so adding one later is a policy change, not a schema migration.) **Server-assigned only**: it is never accepted from client payloads (`extra="forbid"`), otherwise an org admin could upgrade their own entitlement through the ordinary org-update endpoint.
* **New Column**: `meta_json TEXT NOT NULL DEFAULT '{}'` (stores onboarding state, custom branding properties, module preferences; capped and audited — see §5.3).
* **Retail columns**: `timezone TEXT NOT NULL DEFAULT 'UTC'` (migration 34, §10.1 rule 8) and the sales-tax settings `account_sales_tax_enabled`, `account_sales_prices_include_tax`, `account_sales_tax_rate`, `account_sales_tax_label` (migration 35, §6.1), the `day_closes` table (migration 36) and, in migration 37, `clients.credit_days`, `clients.credit_limit_minor`, `orgs.credit_limit_policy` and the bill-number prefixes `account_sale_prefix`, `account_receipt_prefix`, `account_return_prefix`.

#### 2. `org_modules` (Entitlements Registry)
* **Strict Columns**: `id`, `org_id`, `module_id`, `enabled` (1/0), `created_at`.
* **Metadata Column**: `meta_json TEXT NOT NULL DEFAULT '{}'` (module-specific settings, e.g. custom retention rates, numbering prefixes).

#### 3. `clients` (Customers & Counterparties)
* **Strict Columns**: `id`, `org_id`, `name`, `contact_name`, `email`, `phone`, `status`, `created_at`.
* **New Column**: `meta_json TEXT NOT NULL DEFAULT '{}'` (tax exemption numbers, contractor license IDs, custom CRM tags).

#### 4. `projects` (Contracts & Jobs)
* **Strict Columns**: `id`, `org_id`, `client_id`, `name`, `contract_value`, `status`, `start_date`, `end_date`.
* **New Column**: `meta_json TEXT NOT NULL DEFAULT '{}'` (site supervisor name, geofence coordinates, GC work order #, trade classification).

#### 5. `documents` (Quotes & Invoices)
* **Strict Columns**: `id`, `org_id`, `client_id`, `project_id`, `kind`, `reference`, `total`, `balance_due`, `status`, `retention_percent`, `retention_amount`, `retention_status`.
* **New Column**: `meta_json TEXT NOT NULL DEFAULT '{}'` (GC purchase order reference, site address, delivery challan details, HSN/SAC codes, AI extraction metadata).

#### 6. `invoice_payments` (Settlement Records)
* **Strict Columns**: `id`, `org_id`, `invoice_id`, `amount`, `payment_date`, `method`.
* **New Column**: `meta_json TEXT NOT NULL DEFAULT '{}'` (bank transaction reference, cheque clearing date, gateway payload).

#### 7. Other primary tables
`employees` (Migration 10) and `letters` already carry `meta_json`. `project_milestones`, `project_expenses` and `attachments` gained it in Migration 11 (Phase 6). Deliberately excluded: `users`, `org_members`, `auth_sessions` and `events` (identity, security and audit tables must stay strictly typed).

### 5.2 Turso / SQLite Generated Columns & Instant Indexing
In SQLite/libSQL, if any field inside `meta_json` requires high-speed searching or filtering in the future, SQLite allows defining a **Virtual Generated Column** with a standard B-tree index without any data migration:
```sql
-- Create an index directly on a JSON field with zero storage overhead:
CREATE INDEX idx_documents_work_order ON documents(json_extract(meta_json, '$.work_order_no'));
```

### 5.3 Data Integrity Guardrails on `meta_json`
"Infinitely flexible" is a schema property, not a license to skip validation entirely — a field this open is exactly where a buggy AI-extraction loop or a client bug would do the most silent damage:
* **Size cap, not shape validation**: every `meta_json` write is rejected above ~16KB serialized. This is deliberately the *only* check — validating the JSON's internal shape would defeat the point of the field being open-ended.
* **Every write is audited for free**: `meta_json` mutations go through the same domain functions that already call `record_event()` (§7.2). No new logging mechanism is needed — an anomalous or bulk mutation is traceable through the existing audit log, the same one the Security section already reads.

---

## 6. Module Lifecycle & Runtime Reactivity

### 6.1 The 15 Registered Modules
| Module ID | Module Label | Screen Component | Domain Purpose |
| :--- | :--- | :--- | :--- |
| `dashboard` | Dashboard | `DashboardScreen` | Cashflow metrics, overdue AR aging, retention release alerts. |
| `projects` | Projects | `ProjectsScreen` | Milestone progress, site expenses, real-time job profitability. |
| `clients` | Clients | `ClientsScreen` | Customer CRM, billing addresses, project history. |
| `quotes` | Quotes | `QuoteListScreen` | Estimates, proposals, quote-to-project & quote-to-invoice conversion. |
| `invoices` | Invoices | `InvoiceListScreen` | Progress invoices, retention withholding, tax calculations, PDF generator. |
| `payments` | Payments | `PaymentsScreen` | Settlement logging, invoice allocation, balance due calculation. |
| `employees` | Employees | `EmployeesScreen` | Staff roster, salaries, nationality, passport expiry tracking. |
| `team` | Team & Accounts | `TeamScreen` | **Base module — always enabled, not toggleable.** App user logins, permissions (`owner`, `admin`, `member`, `viewer`, `cashier`). |
| `letters` | Letters | `LettersScreen` | HR letter generation (Offer, Experience, Relieving, Appraisal) and saved composed letters (§10.9). |
| `doc_stamper` | Doc Stamper | `DocStamperScreen` | Digital company seal and signature placement on uploaded PDFs. |
| `price_book` | Price book | React only | Items with one base selling price, SKU/barcode, unit, category, optional cost and tax rate; CSV/Excel import; item picker for sales and invoice lines; named price lists (Wholesale, Staff, ...) that override the base price per item and can be assigned to a customer. |
| `customer_accounts` | Customer accounts | React only | Per-customer credit ledger: sales (including cash sales), payments, returns, refunds, opening balances. Payments settle sales **oldest first**, derived at read time; due dates and overdue; statement PDF, share, receipts. Needs `clients`. |
| `inventory` | Inventory | React only | One-location stock: append-only movements, stock on hand derived by SUM, deduction on sale entries and issued invoices, restore on void. Needs `price_book`. |
| `goods_ledger` | Goods held | React only | Goods the shop holds for customers: receipts and releases with a derived held balance. Needs `clients`. |
| `sales` | Sales | React only | One register of every sale across customers (cash sales included) with KPIs: totals, paid vs on credit, by day, by payment method, top items and customers, estimated margin. Read only: sales are still recorded in Customer accounts. Needs `customer_accounts`. |

**Status 2026-12-01:** `rust_api/src/modules.rs` registers **19** modules: the 15 above plus `suppliers`, `timesheets`, `payroll` and `payment_applications` (the table was not extended; "Screen Component" names below are the removed Flutter screens, the React equivalents live under `frontend/src/features/`). Presets (`subcontractor`, `agency`, `professional`, `retail`, `custom`) are in the same file; the retail preset also includes `suppliers`, and the subcontractor preset includes `payment_applications`.

Fourteen modules (of the original 15) are toggleable; `team` is the fifteenth and is force-enabled by the server on every write to `org_modules` (create, `PUT .../modules`, `apply-preset`), regardless of what the client sends.

**Module dependencies** (`modules::module_dependencies` in `rust_api/src/modules.rs`, formerly `domain.MODULE_REQUIRES`; it also requires `employees` for `timesheets` and `payroll`, and `projects` plus `invoices` for `payment_applications`; enforced wherever a module set is chosen, 422 otherwise): `inventory` requires `price_book`; `customer_accounts` and `goods_ledger` require `clients`; `sales` requires `customer_accounts`. Migration 29 adds the retail modules to existing orgs **switched off**, and migration 33 does the same for `sales`; owners enable them in Settings.

**Retail data and lists.** Quantities in stock and goods are integer thousandths (`*_milli`); money is `*_minor` in the org currency. The retail lists use a paged envelope `{data, total, limit, offset}` (new convention; older lists return bare arrays). Stock movements and customer-account entries are append-only; stock on hand and settlement are derived, never cached. The API contract is `docs/retail-api-contract.md`; the operator runbook is `docs/retail-runbook.md`.

**Price lists** (migration 32). `price_lists` (name unique per organization among non-archived lists, case-insensitive) and `price_list_items` (one override price per list and item) hold fixed prices in the organization currency; an item with no row in a list falls back to its base `items.price_minor`, so there is no percentage engine. A customer's default list is the nullable column `clients.price_list_id` (not `clients.meta_json`, which `PUT /clients` replaces wholesale). The backend never reprices a sale: the client resolves prices (`price_list_id` / `client_id` on `GET /items`) and sends the unit prices. A list a customer uses cannot be deleted (archive it instead).

**Retail rules worth knowing.** The organization currency cannot change once the organization has any account entry or item (409). Customer-account reference numbers (`S-`, `R-`, `RT-`, `RF-`, `OB-`, `AD-`) are unique per organization (migration 30). The organization export and the purge cover the retail tables, price lists included.

**Optional sales tax (retail).** An organization may switch on GST/VAT for customer-account sales (`orgs.account_sales_tax_enabled`, `account_sales_prices_include_tax`, `account_sales_tax_rate`, `account_sales_tax_label`; migration 35; changed through `PUT /organizations/{id}`). It reuses the existing representation: rates are percents as floats (`tax_rates.percent`, `items.tax_rate`), the default is the sales override else the `tax_rates` default row, the registration number is `orgs.tax_id`, and percentages use `money.percent_of`'s integer arithmetic. Tax is worked out per line (half up, exclusive or inclusive) in `app/sale_tax.py`; an entry's `amount_minor` is the total owed including tax (exclusive), so settlement is unchanged, and `account_entries.tax_minor` holds the tax part. Off by default and then byte-identical to before (no new keys, nothing written). Web screens: Settings > Taxes & VAT > Sales tax edits the settings (owners and admins), the Record sale and return dialogs have a Tax % per line, receipt and statement PDFs print the tax, and Reports > Tax and the Sales page "Tax collected" tile read it. Rules and fields: `docs/retail-api-contract.md`, "Sales tax".

### 6.2 Module State Management in Flutter
> **Historical:** the Flutter client is removed. The React app drives navigation from `GET /api/v1/organizations/{org_id}/modules` the same way; the contract below (server toggles, instant navigation update, no reload) still applies.

In `lib/screens/home_shell.dart`, navigation items are dynamically filtered using `Database.getEnabledModules()`:
```dart
List<_NavItem> get _items => _allItems.where((i) => _enabledModuleIds.contains(i.moduleId)).toList();
```
When an administrator toggles a module in **Settings $\to$ Modules & Features**:
1. An API call updates `org_modules` via `PUT /api/v1/organizations/{org_id}/modules`.
2. A local event/notifier updates `_enabledModuleIds` in `_HomeShellState`.
3. The navigation rail (desktop) and bottom navigation bar (mobile) update **instantly without requiring an app reload or re-login**.

### 6.3 Entitlement vs. Visibility
`org_modules.enabled` and `orgs.plan_id` answer two different questions, and the module-management endpoint must check both, not just one:
* **Visibility** (`org_modules.enabled`) — "does this org *want* to see this module?" A pure UX preference. This is the soft-toggle described in §3's "Safe Soft-Toggles" tenet and stays exactly as designed: freely settable by any org admin, never destructive.
* **Entitlement** (derived from `orgs.plan_id` via a `PLAN_MODULE_MAP`, the same shape as `CURRENT_MODULE_IDS`) — "is this org's plan *allowed* to use this module at all?" `PUT /api/v1/organizations/{org_id}/modules` must reject enabling a module outside the caller's plan, even though every org's `plan_id` is `'trial'` today and every plan maps to every module. **Enforcement point:** both checks run server-side on every module-scoped route through the request-context layer (§10.1), not only in the UI. A disabled or non-entitled module returns 403 from the API. The check existing from day one — rather than being bolted on once billing becomes real — is what makes "charge for modules later" a change to `PLAN_MODULE_MAP`, not a rebuild of the entitlement model while it's live under real orgs.

---

## 7. AI-First Workflow & Agent Architecture

```
                  ┌─────────────────────────────────────────┐
                  │            AI AGENT / COPILOT           │
                  └────────────────────┬────────────────────┘
                                       │
            ┌──────────────────────────┴──────────────────────────┐
            │ (Tool Calling)                                      │ (Event Subscription)
            ▼                                                     ▼
┌───────────────────────┐                             ┌───────────────────────┐
│     ATOMIC TOOLS      │                             │      EVENT BUS        │
│ • create_client()     │                             │ • quote.created       │
│ • draft_quote()       │                             │ • invoice.overdue     │
│ • log_expense()       │                             │ • retention.due       │
│ • record_payment()    │                             │ • milestone.completed │
└───────────────────────┘                             └───────────────────────┘
```

### 7.1 Tool-Ready API Endpoints (The "Hands")
Every backend route adheres to strict typed request/response schemas (serde structs in `rust_api/src/routes/*.rs`; originally Pydantic), enabling standard Model Context Protocol (MCP) or LLM function calling:
* `create_client`: `POST /api/v1/organizations/{org_id}/clients`
* `draft_quote`: `POST /api/v1/organizations/{org_id}/documents` (`kind='quote'`)
* `convert_quote`: `POST /api/v1/organizations/{org_id}/quotes/{quote_id}/convert-to-invoice`
* `log_expense`: `POST /api/v1/organizations/{org_id}/projects/{project_id}/expenses`
* `record_payment`: `POST /api/v1/organizations/{org_id}/invoices/{invoice_id}/payments`
* `release_retention`: `POST /api/v1/organizations/{org_id}/invoices/{invoice_id}/retention-release`

### 7.2 The Event Bus (The "Eyes")
Every state change emits a record to the `events` table. Emission is owned by the **domain layer**, never by route handlers, and is written in the same atomic batch as the change it describes (§10.2). Envelope v2:
```sql
events (id, org_id, event_type, event_version, entity_type, entity_id, payload_json,
        actor_type, actor_id, created_by_user_id, idempotency_key, correlation_id,
        ip_address, user_agent, created_at)
-- actor_type: 'user' | 'agent' | 'system'
-- consumers keep a cursor: event_consumers (consumer TEXT PRIMARY KEY, last_event_id INTEGER)
```
Event names are `entity.verb_past_tense` (`document.created`, `payment.recorded`, `retention.released`). The full catalogue lives in §10.2 and is the contract that automations and agents build against.

Background AI agents subscribe to this stream:
* **Overdue Follow-up**: Detects `invoice.overdue_by_7_days` $\to$ drafts a polite WhatsApp/email reminder for 1-click human approval.
* **Retention Alert**: Detects project handover date $\to$ alerts contractor: *"Oak Street retention of $4,500 is due for release. Click here to generate the release invoice."*
* **Budget Warning**: Compares logged expenses against milestone contract value $\to$ alerts if expense exceeds 85% of budget.

### 7.3 Human-in-the-Loop Guardrails
Financial integrity is strictly preserved:
* The AI **extracts, drafts, and suggests**.
* The human **confirms and signs**.
* No invoice, quote, or legal document is transmitted to a client without explicit user confirmation.
* This is enforced in code, not just policy: an `agent` actor can create and edit documents only in `draft`, and moving a document out of `draft` requires a `user` actor (§10.4, §10.5).

---

## 8. Phased Implementation Roadmap

> **Historical roadmap.** File names in the phase lists (`backend/app/*.py`, `lib/screens/*.dart`) refer to the archived Python/Flutter implementation; see the mapping table at the top. The phases are complete.

```mermaid
flowchart TD
    P1["Phase 1: Backend Base & Extensible Schema (Claude)"] --> P2["Phase 2: Interactive Onboarding & Presets Wizard (Gemini)"]
    P2 --> P3["Phase 3: Settings Module Manager (Gemini)"]
    P3 --> P4["Phase 4: Core Entity Loop Hardening (Full Stack)"]
    P4 --> P5["Phase 5: AI Tools & Event Automations (Claude & Gemini)"]
    P5 --> P6["Phase 6: Spec Alignment & Cheap Fixes"]
    P6 --> P7["Phase 7: Request Context & Tenancy Test Matrix"]
    P7 --> P8["Phase 8: Domain-Owned Events & Outbox"]
    P6 --> P10["Phase 10: Money Model (minor units)"]
    P8 --> P9["Phase 9: Document Lifecycle State Machine"]
    P8 --> P11["Phase 11: Agent Identity & Idempotency"]
    P8 --> P12["Phase 12: Automation Worker"]
    P13["Phase 13: Operational Baseline (any time)"]
```

### **Phase 1: Backend Foundation & Extensible Schema (Primary: Claude)**
1. **Migration 9 (`backend/app/migrations.py`)**:
   * Add `business_type TEXT NOT NULL DEFAULT 'custom'`, `plan_id TEXT NOT NULL DEFAULT 'trial'`, and `meta_json TEXT NOT NULL DEFAULT '{}'` to `orgs`.
   * Add `meta_json TEXT NOT NULL DEFAULT '{}'` to `clients`, `projects`, `documents`, and `invoice_payments`.
   * **Backfill existing orgs explicitly** — the same pattern Migration 6 already used for `org_modules` (see §9's Migration Safety row): every org that exists before this migration runs must end up with `business_type = 'custom'` and its `enabled_modules` left exactly as `org_modules` already has them. The migration must be invisible to current usage, not just safe for new signups.
2. **Pydantic Schemas (`backend/app/schemas.py`)**:
   * Add `business_type` (constrained to the five archetypes) and `meta_json: dict[str, Any]` across payloads. `plan_id` is intentionally **not** a payload field (§5.1).
   * Add a size validator on `meta_json` (reject serialized payloads above ~16KB — see §5.3).
   * Add `ModuleUpdatePayload` (`enabled_modules: list[str]`).
3. **Module Management Endpoints (`backend/app/main.py`)**:
   * Implement `PUT /api/v1/organizations/{org_id}/modules` (`MANAGE_ROLES` authorization). Per §6.3, this must check entitlement (`enabled_modules` requested are within the org's `plan_id` via `PLAN_MODULE_MAP`) as well as writing visibility — not just accept the list at face value.
4. **Domain Logic (`backend/app/domain.py`)**:
   * Update `create_organization` to seed modules and business defaults based on `business_type`.
   * Expose the same preset-seeding logic as a callable, idempotent "apply preset" operation (not just something that runs once at creation) — Phase 3's re-apply action (below) depends on this being reusable, per §4.1.

### **Phase 2: Redesigned Organization Setup Wizard (Primary: Gemini)**
1. **Interactive 3-Step Setup (`lib/screens/create_org_screen.dart`)**:
   * **Step 1: Business Type Selector**: Polished visual cards for Subcontracting, Digital Agency, Professional Services, Direct Sales, and Custom.
   * **Step 2: Recommended Modules Review**: Visual checklist pre-configured by the selected preset with custom toggle switches.
   * **Step 3: Company Details & Currency**: Company name, currency picker (₹, $, €, £, AED, SAR), and tax setup.
2. Wire creation payload to `Database.createOrg()` passing `business_type`, `meta_json`, and initial `enabled_modules`.

### **Phase 3: In-App "Modules & Features" Settings Panel (Primary: Gemini)**
1. Create `lib/screens/settings/modules_section.dart`.
2. Replace placeholder in `lib/screens/settings/settings_screen.dart` with the live module manager.
3. Allow administrators to toggle any module their plan entitles them to, on or off, at will (§6.3 — the backend rejects the rest, but the UI should make entitled-vs-not visually obvious rather than relying on the rejection).
4. Add live reactivity so `HomeShell` navigation updates immediately when modules change.
5. Add a "Re-apply preset" action per §4.1: pick an archetype, preview the exact module and default-field changes it would make, confirm before applying. Never touches existing documents.

### **Phase 4: Core Entity Loop Hardening & Verification (Full Stack)**
1. Audit and verify the primary commercial loop: **Clients $\to$ Invoices $\to$ Payments $\to$ PDF**.
2. Verify zero-overflow responsive layouts on mobile, tablet, and desktop viewports.
3. Test soft-toggling of modules to confirm zero data loss upon deactivation/reactivation.

### **Phase 5: AI Tools & Event Automations (Full Stack)**
1. Formalize OpenAPI function calling specs for all core operations.
2. Verify event emission into the `events` table for all state changes.
3. Lay the foundation for in-app voice/chat actions and proactive retention/overdue reminders.

### **Phase 6: Spec Alignment & Cheap Fixes (Claude, Gemini for UI)**
1. The server force-enables the base `team` module on every `org_modules` write (§6.1).
2. `apply-preset` accepts `dry_run` and returns the diff without writing (§4.1); Settings shows it before confirming.
3. Presets carry feature flags (§4.2), stored in `orgs.meta_json.features`.
4. Migration 11 adds `meta_json` to `project_milestones`, `project_expenses`, `attachments` (§5.1).

### **Phase 7: Request Context & Tenancy Test Matrix (Claude)**
Implement §10.1: one dependency resolves org, membership, role, module visibility and plan entitlement for every org-scoped route. Add the cross-tenant, role and disabled-module test matrix, plus a test that fails when an org-scoped route lacks the dependency.

### **Phase 8: Domain-Owned Events & Outbox (Claude)**
Implement §10.2: unit-of-work commits state change and event atomically (requires transactional batches enabled in production), envelope v2, consumer cursors, and full catalogue coverage of mutating routes.

### **Phase 9: Document Lifecycle State Machine (Claude, Gemini for UI)**
Implement §10.4: an inventory of existing statuses first, then an enforced transition table, money fields locked after issue, void-and-reissue, and the agent draft gate.

### **Phase 10: Money Model (Claude, Gemini)**
Implement §10.3 as an expand/contract migration: minor-unit columns and per-document currency, dual-write, client switch-over, then stop writing the legacy REAL columns.

### **Phase 11: Agent Identity & Idempotency (Claude)**
Implement §10.5: scoped API keys, `Idempotency-Key` replay, stable operation ids and a generated tools spec.

### **Phase 12: Automation Worker (Claude)**
Implement §10.6: a separate worker process running detectors that emit system events and create approval-gated drafts.

### **Phase 13: Operational Baseline (Claude, Gemini, operator)**
Implement §11: backups and restore drills, staging, PII encryption, tenant export and offboarding, and the offline-sync spike.

---

## 9. Verification & Acceptance Criteria

| Area | Success Metric | Verification Method |
| :--- | :--- | :--- |
| **Multi-Tenancy** | Zero data leakage between organizations | Test requests with cross-org IDs return 404/403 |
| **Extensibility** | Any custom JSON can be written/read | Store and retrieve arbitrary `meta_json` on clients, invoices, and orgs |
| **Soft Toggling** | Disabling a module hides it without data loss | Disable "Doc Stamper", verify nav removes it, re-enable and verify existing docs remain |
| **Preset Defaults** | Correct terms pre-fill upon org creation | Create Subcontractor org $\to$ verify Retention is 5% and terms are Net 30 |
| **Migration Safety** | Existing orgs are unaffected by Migration 9 | Run Migration 9 against a pre-Phase-1 org $\to$ verify `business_type='custom'` and `enabled_modules` unchanged from before the migration |
| **Entitlement** | A plan's disallowed modules can't be enabled | Call `PUT .../modules` requesting a module outside the org's `plan_id` mapping $\to$ verify it's rejected, not silently accepted |
| **Preset Reapplication** | Re-applying a preset never mutates history | Apply a preset, create an invoice, re-apply a different preset $\to$ verify the existing invoice's stored fields are untouched |
| **Metadata Guardrail** | Oversized `meta_json` is rejected, not truncated silently | POST a >16KB `meta_json` payload $\to$ verify a 422, not a silently truncated write |
| **UI Stability** | Zero `RenderFlex` overflow errors | Test all screens on 360dp mobile and 1440dp desktop viewports |
| **Request Context** | Every org-scoped route enforces membership, role, module and entitlement | Matrix test: outsider gets 403/404, viewer cannot mutate, disabled module gets 403; coverage test fails if a route lacks the dependency |
| **Event Coverage** | Every mutating route emits its catalogued event atomically with the change | Catalogue-completeness test; failed write leaves neither row nor event |
| **Lifecycle** | Illegal status transitions are rejected and issued money fields are immutable | Table-driven transition tests: illegal move returns 422; editing an issued document's totals returns 422 |
| **Money** | Amounts are exact and currency-aware | Round-trip integer minor units for 0-, 2- and 3-decimal currencies; totals identical between server and Dart fixtures |
| **Idempotency** | A retried create never duplicates | Same `Idempotency-Key` and body replays the stored response; same key with a different body returns 422 |
| **Agent Gate** | An agent can draft but never issue | Agent-key request moving a document out of `draft` is rejected |
| **Tenant Export** | An owner can export all of an org's data | Export archive contains every table's rows for that org and none from another |
| **Backup Restore** | Backups are restorable within target | Quarterly drill restores to a scratch database and passes a row-count and checksum check |

---

## 10. Platform Architecture Decisions

Each subsection is a decision record. **Status** says whether it is implemented; §12 tracks implementation.

### 10.1 Request Context (Status: implemented in Phase 7)
> **Implementation now in Rust:** see the mapping table at the top; `OrgContext` in `rust_api/src/auth.rs`. The behaviour described here is still the contract.

**Problem.** Every org-scoped route repeats `org_id`, the user and a manual `require_org` call. Module and plan checks exist on only a few routes, so disabled or non-entitled modules stay reachable through the API.

**Decision.** One FastAPI dependency, `org_context(module=None, roles=READ_ROLES)`, returns an `OrgContext(org_id, user, role, plan_id, enabled_modules, actor, db)`. It resolves membership, enforces the role, module visibility and plan entitlement (§6.3), and force-includes the base `team` module. Routes that serve several modules (documents, by `kind`) call `ctx.require_module(...)` once the kind is known.

**Rules.**
1. No org-scoped route takes a bare `org_id: int` with a manual check. A test introspects every route containing `{org_id}` and fails if the dependency is missing.
2. Queries stay tenant-scoped (`WHERE org_id = ?`, `verify_child`); the context adds a check, it does not replace one.
3. All database access for an org goes through `ctx.db`, so a future per-tenant database router (§10.7) is a change in one place.
4. **Module enforcement rollout.** *(Rust: `OrgContext::require_module` always enforces and returns `ModuleNotEnabled` for a disabled module; no `MODULE_ENFORCEMENT` shadow mode was found in `rust_api/src` (unverified beyond a search). The paragraph below describes the Python-era rollout.)* `MODULE_ENFORCEMENT` is `log` by default: a request to a disabled or non-entitled module is logged (`module.access_denied_shadow`) but allowed, because some clients still call modules an org has switched off. Set it to `enforce` once the logs are clean. The employees routes are always enforced. `GET .../clients/{id}/overview` already returns only what the org's enabled modules cover.
5. **Member management rules.** Roles rank viewer < cashier < member < admin < owner. A non-owner can manage only members ranked strictly below them and can grant only roles ranked strictly below their own; only an owner can create, promote, demote, remove or reset an owner; an organization always keeps at least one owner. A password can be reset only for an account that belongs to this organization and no other (user accounts are global, so otherwise adding someone's email as a member would hand over their account).
6. An organization whose `status` is not `active` is invisible to the API (404), even to its members.
7. **The cashier role** (migration 34). A counter person: it is deliberately in none of `READ_ROLES`, `EDIT_ROLES`, `MANAGE_ROLES`, so every route stays closed to it unless it opts in through the retail sets in `domain.py` (`ORG_ROLES` for the organization and module reads, `RETAIL_READ_ROLES` for retail reads, `COUNTER_ROLES` for what the counter does: sales, payments, returns by lines, goods in and out). A cashier may only record entries dated today in the organization's timezone, never refunds, amount-only returns, stock movements, item or price edits, opening balances, adjustments or voids. `domain.can_see_cost(role)` is the single rule for cost, margin and stock value: hidden (null, key kept) from the cashier and the viewer. `org_members.role` carries a CHECK constraint; migration 34 rebuilds the table to allow `cashier`. The full route table is in `docs/retail-api-contract.md` ("Roles and the cashier").
8. **Organization timezone** (migration 34). `orgs.timezone` (IANA name, default `UTC`) decides what "today" means for every retail date (overdue, today's / this month's figures, default entry and movement dates). All retail code reads the clock through `app/org_time.py` (`org_today`, `today_for_org`); invoice and payroll dates are not affected. The web app sets it on the create-organization page (the browser's zone is the default) and in Settings > Organization Profile (Business details & regional preferences > Timezone); owners and admins see a "Set timezone" notice while it is still UTC and the browser's zone is not.

### 10.2 Domain-Owned Events & Outbox (Status: implemented in Phase 8)
> **Implementation now in Rust:** see the mapping table at the top; `rust_api/src/db/events.rs` and `rust_api/src/db/uow.rs`; whether the outbox/atomic-batch semantics below are identical in Rust is unverified. The behaviour described here is still the contract.

**Problem.** Events were recorded by route handlers on a minority of mutating routes, in a separate call from the change, so they could be missing or disagree with the data.

**Decision.**
1. Domain functions own event emission, never routes (`app/events.py`, `UnitOfWork`). A unit of work collects a change's statements and its events. With transactional batches enabled (`TURSO_TRANSACTIONAL_BATCHES=true`, §11) they commit as one atomic batch: if the event cannot be written, the change is not either. With them disabled, the statements run in order and stop at the first failure (as before) and the events are written last, so a crash between the two can lose an event.
2. Envelope v2 (§7.2): `event_version`, `actor_type` (`user`/`agent`/`system`), `actor_id`, `idempotency_key`, `correlation_id`. The acting user, IP, user agent and a per-request correlation id are set once when the request authenticates and travel in a context variable, so domain functions do not each take an actor parameter. Calls with no request (jobs, scripts, tests) are attributed to the `system` actor.
3. Consumers track a cursor in `event_consumers(consumer, last_event_id)`; delivery is at-least-once, so handlers must be idempotent. Indexes on `(event_type, id)` and `(entity_type, entity_id)`.
4. Payloads carry facts (ids, statuses, before/after amounts), never PII or secrets: tests assert that passwords, emails and employee identity fields never appear in an event. Events are immutable; only a retention job may purge old ones.
5. Emitting a name that is not in `events.EVENT_TYPES` is an error, and a test fails if any mutating route does not declare and record a catalogued event, so the catalogue below is enforced, not aspirational.
6. Derived state written in the same change (a payment's effect on the invoice balance and status) is computed before the write and committed in the same batch. Only the authentication routes still write outside a domain function.

**Catalogue (event names are the contract).**
* Retail: `item.created|updated|archived|restored|deleted`, `items.imported` (its payload also carries `opening_stock_set` when rows had opening stock), `customers.imported` (counts only; also `terms_set` when credit terms were imported), `stock.adjusted|deducted|restored`, `account.sale_recorded|payment_recorded|return_recorded|refund_recorded|opening_balance_set|adjusted|entry_voided|credit_terms_set`, `goods.received|released|updated|deleted`, `price_list.created|updated|archived|restored|deleted|items_updated|customer_assigned`, `document_template.created|updated|restored|deleted|default_changed` (saved document templates, §10.8; created, updated and restored carry the template id, kind, name, the new `version` and `size_bytes`, never the canvas; restored also carries `restored_from_version`; created, updated and default_changed also carry the template's `category`), `client.template_default_set` (a customer's default template for one document kind was set or cleared; entity `clients`, payload `client_id`, `kind`, `template_id` (null when cleared), ids only; clearing a default that was not set writes no event), `data.exported` (a CSV export of one screen: kind, row count and filter names only; written although the export only reads), `day.closed|reopened` (the daily cash close and its reopening; the reopen reason is kept in the payload, so it must not hold personal data).
* Organization: `org.created`, `org.settings_changed`, `org.modules_updated`, `org.preset_applied`, `org.member_added`, `org.role_changed`, `org.password_reset`, `org.member_removed`.
* Records: `client.*`, `project.*`, `milestone.*`, `expense.*`, `employee.*`, `tax_rate.*` with `created`, `updated`, `deleted`; `letter.created`, `letter.updated`, `letter.deleted`; `attachment.created`, `attachment.deleted`.
* Documents: `document.created`, `document.updated`, `document.status_changed`, `document.pdf_generated`; `quote.converted_to_invoice`, `quote.converted_to_project`; `invoice.milestone_billed`. (`document.voided` arrives with the lifecycle work, Phase 9.)
* Money: `payment.recorded`, `payment.deleted`, `retention.released`.
* Authentication: `auth.login_success`, `auth.login_failed`, `auth.logout`, `auth.token_refreshed`.
* System detectors (Phase 12): `invoice.overdue`, `retention.due`, `budget.threshold_crossed`.

### 10.3 Money Model (Status: implemented in Phase 10, expand phase)
> **Implementation now in Rust:** see the mapping table at the top; `rust_api/src/db/documents.rs` (`to_minor`, `pct_milli`, `percent_of`); `backend/app/money.py`, `lib/utils/money.dart`, the money-fixtures script and the Dart parity test no longer exist. The behaviour described here is still the contract.

**Problem.** Amounts were floats rounded to 2 decimals by a `money()` helper, with no currency on the document; a currency with 0 or 3 decimals could not be represented, sums accumulated binary noise, and payment checks needed a one-cent tolerance.

**Model (`backend/app/money.py`, mirrored by `lib/utils/money.dart`).**
* Each document has a `currency` (ISO 4217; resolved from the request, then `meta_json.currency`, then the document's previous value, then the org's currency, symbols such as `₹` being mapped to codes). It is fixed once an invoice is issued. Decimal places come from a currency table: AED, INR, USD, EUR, GBP, SAR and most others = 2; JPY, KRW, VND = 0; KWD, BHD, OMR = 3.
* Amounts are stored as integer minor units in `*_minor` columns: `subtotal`, `discount_amount`, `tax_amount`, `shipping_charges`, `adjustment`, `round_off`, `total`, `retention_amount`, `balance_due` on `documents`, and `amount_minor` on `invoice_payments`.
* Each money input becomes minor units once (half away from zero); each line, and each custom-table row, is rounded once; sums are exact integer arithmetic.
* Percentages (discount, tax, retention) are held in thousandths of a percent (inputs beyond three decimals are rounded) and applied with integer half-away-from-zero math. The Dart side uses `BigInt` for this so Flutter web stays exact.
* Payments compare in minor units: no tolerance, and a payment that rounds to zero is rejected. A balance of one minor unit is not settled.
* One document has one currency. The dashboard reports `by_currency` (invoiced and outstanding per currency) and never adds across currencies; exchange rates are out of scope.

**Migration (expand/contract).** Migration 14 adds the columns and backfills legacy rows from the decimals already stored, using each row's currency exponent (currency from `meta_json.currency`, else the org's, else INR). The breakdown columns that cannot be derived exactly (`subtotal`, `discount_amount`, `tax_amount`) stay NULL on legacy rows until the document is next saved. The REAL columns remain as mirrors, written as `minor / 10^exponent`, so existing clients keep working; the API returns both forms.

**Server and app agree by construction.** `backend/scripts/generate_money_fixtures.py` writes `test/fixtures/money_cases.json`; the Python tests fail if it is stale and `test/money_parity_test.dart` runs the same cases through the Dart code.

**Behaviour changes to know about.** Per-line rounding and thousandths percentages can move a total by a minor unit compared with the old subtotal-level rounding; the one-cent payment tolerance is gone.

**Also in minor units (migration 17).** Project contract values, milestone amounts and expenses keep `*_minor` columns (in the organization's currency) beside their decimal mirrors; the dashboard and per-project profitability add them as integers, count only invoices in the organization's own currency towards a project's revenue, and the budget alert compares `spent * 100 >= threshold * contract` in whole numbers. The PDF's gross total is the document's own total rather than a re-sum of its rounded parts, and a document created elsewhere (an API client) shows the symbol of the currency the server recorded.

**Still decimal, deliberately.** Salary (sealed inside the encrypted PII blob and never summed), the org-level legacy totals on the dashboard (`total_invoiced` etc., sums of already-rounded mirrors; use `by_currency` for anything that must be exact), and the REAL mirror columns themselves, which keep being written so older app builds keep working. Stop writing them only after every client reads `*_minor`.

### 10.4 Document Lifecycle (Status: implemented in Phase 9)
> **Implementation now in Rust:** see the mapping table at the top; `allowed_transitions` / `check_transition` in `rust_api/src/db/documents.rs`. The behaviour described here is still the contract.

**Problem.** `status` was a free-form string, so any transition was accepted (a paid invoice could be reopened and edited, an invoice could be created as `paid` with nothing paid, a quote could be `overdue`), and there was no natural point for an agent to stop.

**Statuses.** Invoice: `draft`, `open`, `pending_approval` (the *pre-issue* states, all editable), `approved` (issued, payable), `overdue` (a manual marker on an issued invoice), `partially_paid`, `paid`, `paid_retention` (payment-driven), `void` (terminal). Quote: `draft`, `open`, `pending_approval`, `approved` (terminal), `rejected`. `open` means sent to the client; `pending_approval` means waiting for internal approval.

**Transitions (manual).**
| Kind | From | May move to |
| :--- | :--- | :--- |
| Invoice | `draft` / `open` / `pending_approval` | the other two pre-issue states, or `approved` |
| Invoice | `approved` | `overdue`, `void` |
| Invoice | `overdue` | `approved`, `void` |
| Invoice | `partially_paid`, `paid`, `paid_retention`, `void` | nothing (payment-driven states change only by recording or removing payments) |
| Quote | `draft` / `open` / `pending_approval` | the other two, `approved`, `rejected` |
| Quote | `rejected` | `draft` |
| Quote | `approved` | nothing (set by conversion or approval) |

**Rules (enforced in `domain.py`, mirrored by `GET .../documents/{id}/transitions`).**
1. Only these transitions are accepted, on both the status endpoint and document save; anything else is 422. Status values are validated by the schema, so an unknown string is rejected at the door.
2. A new document can start only in a pre-issue state; starting as `approved` needs an owner or admin.
3. Issuing (`approved`), `overdue`, `void` and `rejected` need an owner or admin; agents never leave the pre-issue states (§7.3, §10.5).
4. Payment-driven statuses are set only from recorded payments, never by a client. An edit that sends a different status for a payment-driven invoice is ignored for that field.
5. Once an invoice leaves the pre-issue states its client, project, reference, recipient, contact details, issue date, items, tax, discount, shipping, adjustment, round-off and retention percentage are immutable (422 naming the fields). Notes, due date, payment terms, bank details, PDF layout, retention schedule and `meta_json` stay editable. Corrections are done by voiding and reissuing. Credit notes are deferred: adding a `kind` requires rebuilding the `documents` table because of its CHECK constraint.
6. Payments can be recorded only on `approved`, `overdue`, `partially_paid` and `paid_retention` invoices.
7. Voiding needs an invoice with no payments. It zeroes the balance, frees any milestone it billed (back to `Pending`), and emits `document.status_changed` and `document.voided`. Voided invoices are excluded from invoiced, outstanding, revenue and retention totals.
8. Rows that hold a status the table does not know, or a payment-driven status with no payments, can be repaired by an owner or admin into a clean state (`draft`, `open`, `pending_approval` or `approved`); a report of such rows comes from `scripts/audit_document_statuses.py`.
9. Every transition emits `document.status_changed` with `from` and `to`.

### 10.5 Agent Identity & Idempotency (Status: implemented in Phase 11)
> **Implementation now in Rust:** see the mapping table at the top; `rust_api/src/db/apikeys.rs`, `api_key_scopes` in `rust_api/src/auth.rs`. The behaviour described here is still the contract.

1. **Keys.** An owner or admin creates a key (`POST .../api-keys` with a name, scopes and an optional expiry). The plaintext `rk_live_...` value is returned once; only its SHA-256 hash is stored (`api_keys`). Keys are bound to one organization, can be revoked (`DELETE .../api-keys/{id}`), expire if given a lifetime, stop working when the person who created them leaves the organization, and are capped at 20 active per organization. A key is sent as `Authorization: Bearer rk_live_...`.
2. **Identity.** A key request runs as `actor_type='agent'` with the key id as the actor; events, the audit log and rate limits use that identity. Records an agent creates carry the key creator's user id as the accountable person. Keys never reveal other organizations (a key used against another org gets 404) and cannot use account-level endpoints (`/auth/me`, `/organizations`).
3. **Scopes** (`app/scopes.py`) are resource-and-action pairs: `org:read`, `dashboard:read`, `clients:read|write`, `projects:read|write`, `documents:read|draft`, `payments:read|record`. Every org route not listed there is human-only, so agents can never manage members, modules, settings, API keys, employees or letters, can never delete anything, and can never issue, void or reject a document (they create and edit drafts, and record payments on issued invoices). A test asserts that no agent-reachable route needs more than member rights.
4. **Rate limit.** 120 requests per minute per key (`AGENT_RATE_LIMIT_PER_MINUTE`, 0 disables), answered with 429 and `Retry-After`. It is held in memory, which is correct for one API process; move it to shared storage before running several.
5. **Idempotency.** Any org-scoped `POST` accepts an `Idempotency-Key` header (up to 200 characters). The first request runs and its successful response is stored (`idempotency_keys`); a repeat with the same key and identical body returns that response with `Idempotent-Replay: true`, a different body returns 422, and a request still running returns 409. Keys are private to the caller and organization, failed requests are not remembered, records older than 14 days are purged (long enough for an offline client to retry safely), and API-key creation is never stored because its response holds a secret.
6. **Tool contract.** Operation ids are the handler names (`list_clients`, `create_client`, `record_payment`, ...), unique and stable. `GET .../agent-tools` returns the tools a key may call with their JSON schemas, filtered by its scopes (people see all, and can filter with `?scopes=`); the organization id is implied by the key.

Example:
```
curl -H "Authorization: Bearer rk_live_..." -H "Idempotency-Key: 9f2c-invoice-17" \
     -H "Content-Type: application/json" \
     -d '{"kind":"invoice","issue_date":"2026-10-01T00:00:00Z","items":[{"description":"Design","quantity":1,"unit_price":500}]}' \
     https://<host>/api/v1/organizations/<org_id>/documents
```

### 10.6 Automation Worker (Status: implemented in Phase 12)
> **Implementation now in Rust:** see the mapping table at the top; `rust_api/src/worker/mod.rs`, `rust_api/src/db/automation.rs`, `rust_api/src/bin/worker.rs`; the "`python -m app.worker`" command below is now `cargo run --bin worker` (compose service `rust_worker`). The behaviour described here is still the contract.

**Shape.** A separate process (`python -m app.worker`, its own `worker` compose service, same image, no published port). `app/automation.py` holds the logic and `app/worker.py` the loop: one pass every `WORKER_POLL_SECONDS` (default 300), then a heartbeat file that the container healthcheck reads. A pass that raises is logged and the loop continues.

**Single instance.** A row in `worker_leases` (`WORKER_LEASE_SECONDS`, default 900) is taken with a conditional update; a second worker finds the lease held and does nothing. The holder renews on every pass and releases on shutdown; a crashed worker's lease simply expires.

**Detectors** emit *system* events (`actor_type='system'`, no user, a correlation id per pass) once per dedupe key, stored in the event's `idempotency_key` and enforced by a unique index on `(org_id, event_type, idempotency_key)`. They skip suspended organizations and organizations whose relevant module is off, and their payloads carry facts only (no names or emails).
| Event | Looks at | Dedupe key | Fires when |
| :--- | :--- | :--- | :--- |
| `invoice.overdue` | issued invoices with a balance (`approved`, `overdue`, `partially_paid`) | `invoice.overdue:{id}:{days}` | days past `due_date` reach the highest of `OVERDUE_REMINDER_DAYS` (default 1, 7, 14) not yet reported |
| `retention.due` | held retention on issued invoices | `retention.due:{id}` | `retention_release_date` has arrived |
| `budget.threshold_crossed` | active projects with a contract value | `budget.threshold_crossed:{project_id}:{percent}` | logged expenses reach the highest of `BUDGET_ALERT_PERCENTS` (default 80, 100) not yet reported |

**Consumer.** `notification_drafts` reads the three event types through its cursor in `event_consumers` and inserts a pending row in `notification_drafts` (`invoice_reminder`, `retention_alert`, `budget_alert`) keyed `event:{id}`, so redelivery is harmless. No draft is made for an invoice that was settled or voided after the event, and a pending reminder is marked `expired` once its invoice is paid or voided.

**People decide.** `GET .../notification-drafts` (owner, admin, member; pending by default) and `POST .../notification-drafts/{id}/approve|dismiss` (owner, admin; `409` if already decided). Both decisions record `notification_draft.approved` / `.dismissed` as the person. The routes are human-only: API keys cannot see or decide drafts. **The worker never sends anything externally** (§7.3); approving records a decision for a person to act on, and the sending step is a later, separate feature.

**Known limits.** `overdue` stays a manual status; the worker does not change it. Deciding a draft is a compare-and-set: if two people decide at once the first stands, the second gets a 409, and only the winner records an event (the event is written conditionally in the same batch). Polling, not push: a new overdue invoice is noticed on the next pass.

### 10.7 Deferred: Database Per Tenant
Turso supports many databases, which would give stronger isolation, trivial export and offboarding, and no noisy neighbours. The costs are running each migration across every database, cross-tenant admin queries and connection routing. Revisit at roughly 100 organizations or the first compliance requirement; §10.1's `ctx.db` is the seam that keeps that change local.

### 10.8 Document templates (Status: implemented in the React web app; the document-editor integration was still being finished when this was written)
> **Implementation now in Rust:** see the mapping table at the top; `rust_api/src/routes/document_templates.rs`, `rust_api/src/db/document_templates.rs`; template validation location unverified. The behaviour described here is still the contract.

**Library (migration 39).** Saved templates live in their own table, `document_templates`, one row per template: `(org_id, id)` primary key (`id` is a client- or server-made string of at most 64 characters, so ids that existed in `meta_json` carried over unchanged), `kind` (`quote`, `invoice` or `letter`), `name`, `schema_json` (the canvas, `layoutSchemaV2`), `legacy_json` (the starter id and overrides of a template saved before canvas designs, until the app next saves it; the web app opens such a template as a canvas), `pdf_layout`, `is_default`, `version`, `created_at`, `updated_at`. Indexes: a name is unique per `(org_id, kind)` case-insensitively, and a partial unique index allows at most one default per `(org_id, kind)`. They used to sit in `orgs.meta_json.document_templates`, which shares the 16 KB `meta_json` cap with the rest of the organization settings (§5.3) and held only 3 to 5 full designs.

Endpoints, under `/api/v1/organizations/{org_id}/document-templates` (`backend/app/routes_document_templates.py`, logic in `document_templates.py`): `GET` (list, every member role), `GET /{id}`, `POST`, `PUT /{id}`, `DELETE /{id}`, `PUT /defaults/{kind}` with `{template_id}` (`null` clears). Writes are owner and admin only (`MANAGE_ROLES`, the frontend's `editTemplates` permission), every query is scoped by `org_id` (another organization's id is a 404), and each change writes `document_template.created|updated|deleted|default_changed`. Limits: `schema` at most 64 KB serialized (422), at most 100 templates per organization (409), name 1 to 60 characters. Updates are optimistic: `PUT /{id}` carries the `version` that was read and a stale one is a 409 instead of a silent overwrite; a successful save that sends a `schema` also clears `legacy_json`. Creating or defaulting a template unsets the previous default of its kind. Document snapshots are unchanged: a document still keeps its own copy of the canvas in its 16 KB `meta_json`.

**Data move.** Migration 39 copies every `meta_json.document_templates` item into the table (ids, names, canvases, page layouts, defaults and `updatedAt` kept; a clashing name within a kind gets " (2)"; unusable items are skipped) and is idempotent. It leaves the old key in `orgs.meta_json`, which nothing reads any more; it can be removed in a later migration once no client older than this change is in use.

**Frontend.** `frontend/src/api/document-templates.ts` lists the rows (`useDocumentTemplates`) and turns them into a `TemplateLibrary`; the screens keep working on a whole library, and saving sends only the difference (`planSave`: deletes, edits with the loaded `version`, creates, default changes). The pure model is `frontend/src/features/documents/templates/template-model.ts`. A name is unique per kind (case-insensitive) and at most 60 characters; the model allows 100 templates (`MAX_TEMPLATES`, as the backend). The old 14 KB budget and 8-template cap are gone.

**Documents get a copy, not a link.** Choosing a template (or starting a new document from the default one) copies the resolved design into the document: `documents.meta_json.template_customization` (the full resolved config), the document's `pdf_layout`, the document-level `hide_table_headers` and `show_subtotal`, and `meta_json.template_ref` (the library template's id, for display only). Editing, renaming or deleting a template therefore changes no existing document. "Customise this document" edits only that copy, and "Reset to template" copies the source in again.

**The preview is the PDF.** The editor draws `documentPdfSpec(org, previewDraft(org, kind, value))` with `createDocumentPdf` into an iframe: the same spec builder a real document uses, over a sample document whose client and lines are labelled sample data. The organization's own details are real and a blank one prints nothing; nothing about the organization is invented. There is no HTML imitation of the page.

**Not templated.** Customer statements, receipts and the client invoice statement do not use templates. Their PDF builders do not know the brand, so `withOrgBranding` (`frontend/src/api/org-pdf-branding.ts`) adds the organization's brand colour and logo to the spec before it is rendered, and leaves a spec that already carries a colour, a logo or a letterhead alone.

**Organization document style on those PDFs (additive; no default invoice template, no change).** `resolveDocumentStyle(org, library)` (`frontend/src/features/documents/document-style.ts`, hook `useDocumentStyle`, which reads the library `useDocumentTemplates` already loads) turns the organization's DEFAULT INVOICE template into a small style: its company-header look (`align`, sizes, `color`, `logoPosition`, `logoSize`, `offsetTopMm`), `pageConfig.footerText` (company variables only; a line that holds only document or client values is dropped), whether it asks for the letterhead page (`wantsLetterhead`: its layout is Letterhead, or its design is flagged pre-printed), `headerOnLetterhead`, its accent colour and its label language. An organization with no default invoice template gets the empty style, so every output is the same object as before (an organization whose default page layout is Letterhead but that has no template is deliberately not styled: `letterhead` is the column default). `withOrgBranding(spec, org, context, current, signal, style?)` applies it to a spec that has none of its own: `branding.header`, `footerNote`, and the letterhead page (read through `readOrgLetterhead` in `api/letterhead-asset.ts`, which `createDocumentPdf` shares for the file conversion and the reserved space: top 105, bottom 60, margin 30 at least; `headerOnLetterhead: "print"` sets `page.headerOverBackground` and keeps the logo, otherwise the logo is left off the stationery; a design flagged pre-printed sets `page.preprinted` even when the file cannot be read). The accent colour is used only when the organization has no brand colour. It applies to portrait A4 documents only: customer account statements, the client invoice statement, A4 receipts and delivery challans, payment applications and payslips (`withDocumentStyle`, header, footer and letterhead; payslips and payment applications add no logo or colour), and HR letters (`withStyleText`, header look and footer line only: their letterhead stays the letter's own PDF page layout choice). Thermal 80 mm and A5 receipts never get a header look, footer line or letterhead. Statements and receipts are not translated when the template's label language is Arabic or both: the label dictionary covers canvas documents only.

**Company header and letterhead (additive; designs without the new fields print exactly as before).** One model and one rule file serve both the PDF and the editor canvas, so the canvas shows what the PDF prints:
- `templates/header-model.ts`: `resolveHeader({ organization, settings, brand })` is the only place that knows which organization field fills each element (`name`, `name_arabic`, `tagline`, `address`, `email`, `phone`, `tax_id`, `registration_number`, `logo_url`), gated by the header block's own switch with the brand switch as fallback, never inventing a value. `headerDetailLines` gives the detail lines in the PDF order; `HEADER_FIELD_SOURCES` names each element's field and a plain label for "Where this comes from" and "Not set" hints; `resolveHeaderStyle` turns the dropdowns into points (`HEADER_SIZES`: name 11/14/18, details 8/9/11, logo 56x28, 80x40, 120x60).
- New optional `CompanyHeaderBlock.settings`: `align` (`left`, `center`, `right`), `nameSize`, `detailSize`, `logoSize` (`small`, `medium`, `large`), `color` (`accent`, `dark`, `muted`; `muted` also greys the details), `logoPosition` (`above`, `left`, `right`), `offsetTopMm` (0 to 60, moves the header down; the content flows below it). Absent means the original look: left, 14 pt name in the brand colour, 9 pt details, logo above at most 80 x 40 pt, no offset. The document-engine `PdfBranding.header` is only set when a design chooses at least one of these; the renderer draws the original header otherwise.
- New optional `pageConfig.headerOnLetterhead` (`hide`, `print`). Absent and `hide` keep today's rule: a letterhead page or pre-printed stationery prints no company name, details or logo. `print` prints the header on top of it (first page only; later pages keep the title line), sets `page.headerOverBackground`, and for stationery turns off `page.preprinted`, so the 35 mm clear space applies only with `hide`. A taller header pushes the body down; the "Branding leaves insufficient printable space." guard is unchanged.
- `templates/letterhead-rules.ts`: `wantsLetterhead({ pageConfig, pdfLayout, orgDefaultLayout? })` (the document's layout is Letterhead, or its design is flagged pre-printed; `createDocumentPdf` uses it to decide whether to load the letterhead file) and `headerPrintsOnLetterhead(pageConfig, letterheadInEffect)` (always true without a letterhead; with one, true only for `print`). `schema-to-pdf.ts` passes the pre-printed flag as "in effect"; a letterhead file that is present is handled by the engine background rule and `headerOverBackground`.
- Tests: `header-model.test.ts` (compared with the previous detail-line code for several organization shapes), `letterhead-rules.test.ts` (characterises the previous inline decision), `header-letterhead-pdf.test.ts` (spec-level wiring and defaults), `document-engine/renderer-header.test.ts` (content-stream checks of alignment, sizes, colour, logo position, offset, letterhead, Arabic via the shaper; needs no `pdftotext`) and the schema tests in `types/template-schema.test.ts`.

**Document template versions and validation (migration 40).** Every create, update and restore of a template also writes a row into `document_template_versions` in the same atomic batch (`UnitOfWork.commit(atomic=True)`, which does not depend on `TURSO_TRANSACTIONAL_BATCHES`): `(org_id, template_id, version_number)` primary key, `name`, `schema_json`, `legacy_json`, `pdf_layout`, `size_bytes` (the canvas as stored, in bytes), `created_by_user_id`, `created_at`, plus an index on `(org_id, template_id, version_number DESC)`. `version_number` is the template's new `version`. The migration is idempotent and gives every existing template one baseline row for its current version. The table is in `tenant.ORG_TABLES`, so it is exported (ordered by template and version) and purged with the organization.
- Routes (same router and roles: reads `READ_ROLES`, writes `MANAGE_ROLES`; a cashier gets 403 like every other template route; no API-key scope, so agents get 403; another organization's template id is a 404): `GET /{id}/versions` returns `{data: [{version, name, pdf_layout, size_bytes, created_at, created_by_user_id}], total}`, newest first, without canvases; `GET /{id}/versions/{version}` returns the template shape (`id`, `kind`, `name`, `schema`, `legacy`, `pdf_layout`, `is_default`, `version`, `created_at` of the template, `updated_at` = when that version was saved) plus `is_current`; `POST /{id}/versions/{version}/restore` with body `{version: <the template's CURRENT version>}` saves that version's name, canvas, legacy starter and page layout as a NEW version (history is never rewritten) and returns the updated template. An unknown template or version (including a pruned one) is 404.
- Limits: at most 50 versions per template; the same batch deletes the oldest (`version_number <= new - 50`). A save that loses the optimistic lock writes no version row and no event: the history insert and the event are guarded with `changes() > 0` on the compare-and-set `UPDATE`.
- Error strings (409 unless stated; plain `detail` text): `This template was changed elsewhere; reload it and try again` (a stale `version` on update, restore or delete, a lost race inside the batch, or two saves that produced the same version number), `A template with this name already exists` (also when a restore would bring back a name another template of the kind now uses), `A template with this id already exists`, `Another template just became the default for this kind; reload and try again`, `You can keep up to 100 templates. Delete one to add another.`; 404 `Resource not found`; 422 `This template is for the other document type`.
- Delete: `DELETE /{id}?version=N` deletes only if the template is still at version N (otherwise 409, the stale string, and nothing changes); without `version` it behaves as before. **Deletion is permanent: the template and its whole version history are deleted with it, and there is no undo.** A decision about soft-deleting templates is pending with the owner.
- Defaults are atomic: creating a template as default, `PUT /defaults/{kind}` and the version writes commit as one batch, so a failure never leaves a kind without the default it had. `PUT /defaults/{kind}` clears the old default only while the target still exists and answers 404 (no event) if it was deleted in between. A unique-index failure is classified by the index named in the database error (name, id, one-default-per-kind, version number) and answered with the strings above; losing the one-default race is retried once before the 409. libSQL/Turso is expected to word a unique violation like SQLite ("UNIQUE constraint failed: table.column, ..."), which is what the classifier reads; that is unverified against a real Turso database, and an unrecognised unique violation is answered with the stale string.
- Validation (`backend/app/template_validation.py`, run on create and on update when a `schema` is sent; `legacy_json` and a rename are not re-validated): the schema must be an object with `version` 2, a `kind` from the nine canvas kinds, `rows` a list of at most 200 rows, each row an object whose `columns` is a list of 1 to 6 objects with `widthPct` 5 to 100 and a `block` object whose `type` is one of the 14 block types; `pageConfig`, when present, an object with `size` `A4` or `LETTER` and `marginsMm` values numbers from 0 to 50; strings at most 2000 characters (`contentHtml` 20000); url-like keys (`url`, `backgroundStationeryUrl`, `backgroundWatermarkUrl`, and any key ending in `Url`) accept only http(s) links, relative paths, empty text or a `data:image/*` link of at most 20 KB (so `javascript:` and every other scheme is refused, also when disguised with spaces or tabs); nesting at most 12 levels. The kind and block lists are copied from `frontend/src/features/documents/templates/types/template-schema.ts` and must be updated with it. **Unknown keys are allowed** (forward compatibility) and only the fields above are type-checked. A violation is a 422 whose `detail` is a plain list of strings, at most 10. Every built-in design the frontend can produce passes: `backend/tests/fixtures/template_designs.json` holds them (written from `DESIGN_DEFS` and `createDefaultTemplateSchema`) and `test_document_template_versions.py` checks each one and saves each through the API.

**Template categories, usage counts and per-customer default templates (migration 41).**
- Category: `document_templates.category` is a nullable label (1 to 40 characters of `A-Za-z0-9_-`; NULL = uncategorised, which is every template that existed before). It is accepted on `POST` and `PUT /{id}` (on update `null` clears it and an omitted field keeps it) and returned by the list, `GET /{id}` and `GET /{id}/versions/{version}` (there it is the template's current category: the history rows do not store one, and a restore leaves the category alone). A name stays unique per `(org_id, kind)` whatever the category. The default is now one per `(org_id, kind, category)`: migration 41 replaces the partial unique index `uq_document_templates_default (org_id, kind)` with `uq_document_templates_default_category ON (org_id, kind, COALESCE(category, '')) WHERE is_default = 1`, so all uncategorised templates of a kind still share one slot and nothing changes for them. The motive is letters: one default per letter type (`offer`, `warning`, ...).
- Defaults: `PUT /defaults/{kind}` takes `{template_id, category?}`. Setting a default replaces the default of the template's own (kind, category) only. `category` omitted means the template's own category; given, it must equal it (422 `This template is in another category`; `null` means uncategorised). Clearing (`template_id: null`) clears the default of the named category, or of the uncategorised slot when `category` is omitted. Creating a template with `is_default` replaces only the default of its own category. Moving a default template to another category through `PUT /{id}` gives its default flag up (it never displaces another category's default); set it again with `PUT /defaults/{kind}`.
- Usage: `GET /document-templates/usage` (`READ_ROLES`; declared before `/{template_id}`) returns `{"data": {"<template_id>": <count>}}`: documents of the organization (quotes and invoices, every status including void) whose `meta_json.template_ref` is that template's id. Templates with no document, ids of templates that no longer exist, malformed `meta_json` and other organizations' documents are absent. One aggregate query joining `documents` to `document_templates` (`json_valid` guards `json_extract`). Letters are not counted (the `letters` table does not carry `template_ref`).
- Customer defaults: table `client_template_defaults (org_id, client_id, kind IN ('quote','invoice','letter'), template_id, updated_at)`, primary key `(org_id, client_id, kind)`, no foreign keys (like the rest of the schema), in `tenant.ORG_TABLES` (exported, ordered by customer and kind, purged with the organization). `GET /clients/{client_id}/template-defaults` (`READ_ROLES`, clients module on, so a cashier gets 403 like `/clients/{id}/overview`) returns `{"defaults": {"quote": "<id>"|null, "invoice": ..., "letter": ...}}`. `PUT` (body `{"kind", "template_id"|null}`, `MANAGE_ROLES`, clients module on) sets or, with `null`, clears the customer's default for that kind and returns the same `{defaults}`. The customer must belong to the organization (404), the template must belong to it (404) and be of that kind (422 `This template is for the other document type`); the write is guarded in SQL on both, so a customer or template deleted in between is a 404 with no event. Deleting a template deletes every customer default that points to it in the same atomic batch (not when the delete is refused by the `?version=N` guard); deleting a customer deletes its defaults in the same unit of work as the customer (not when the delete is refused). Both routes are human-only (no API-key scope). Setting a default chooses which template the app offers first; documents still copy the design (no link).
- Error strings added: 422 `This template is in another category`. Reused: 422 `This template is for the other document type`, 404 `Resource not found`.
- Not verified against a real Turso database: the expression index (`COALESCE(category, '')`), `INSERT OR REPLACE ... SELECT ... WHERE EXISTS`, and the wording of a unique violation on an expression index (SQLite says `UNIQUE constraint failed: index 'uq_document_templates_default_category'`; the classifier reads the index name, which still matches `uq_document_templates_default`).

**Print content of a canvas document (additive; a design without the new fields prints as before, except where noted).** Optional `pageConfig` fields, all edited in the Document tab and validated by `pageConfigSchema` (`templates/types/template-schema.ts`):
- `printCustomFields` (boolean, absent means on): the document's additional details (`meta_json.custom_fields`, read with `extraFields`) print as an "Additional details" block of `label: value` lines, after the last key-value block (else before the notes, else before the signatures); empty values are skipped and a document with none prints nothing extra. Before this field they never printed on a canvas document (only the fixed-section path printed them). The sample preview has no additional details, so it shows no block.
- Payment terms and notes print only where the template has a terms or notes block. A design with a terms (`payment_terms`, or a free text section named terms) or a notes section (free text named notes or remarks) prints what the document holds for it, even when the block's own body is empty; a design without one prints nothing for it, however much the document holds, and a hidden block stays hidden. `schemaToPdfBlocks` adds no extra notes or terms block (the earlier "Commercial & Payment Terms" fallback is removed). The built-in Interim payment application design has no terms block, and the payment application PDF (`payment-application-spec.ts`) prints no payment terms; templates already saved from that design keep their own blocks. The fixed-section PDF (a document with no canvas design) is unchanged.
- `footerText` (string, at most 200, absent means none; `{{variables}}` allowed and resolved with the document's values): `schemaToPdfBlocks` returns it as `footerText` and `schemaPdfSpec` (`features/documents/pdf.ts`) passes it to the engine as `footerNote`, printed beside "Page X of Y" on every page. It wins over `tmpl.footerNote`, which still applies when `footerText` is absent. This replaces the earlier "no PDF code reads `footerNote`" gap: the engine (`renderer.ts`) always did, and canvas documents had no way to set it.
- `labelLanguage` (`en`, `ar` or `both`, absent means `en`): the language of the fixed labels the app prints itself ("Date:", "Retention release:", the bank detail labels, "Bank Details", the rates-only introduction, "Additional details"). All of them live in one module, `templates/label-dictionary.ts` (key to `{en, ar}`; `both` prints "Date / التاريخ"); the Arabic wording is not native-reviewed (flagged in the file header). User-typed text (titles, column headings, notes, terms, totals line labels) is never translated, and the engine's "Page X of Y" is English. Arabic is drawn by the existing raster shaper; `specNeedsShaping` already walks the whole spec, so an Arabic label alone switches it on.
- Variables: a text or subtitle line whose every `{{variable}}` resolved to empty is dropped from the PDF (so "Valuation period:" no longer prints alone); lines with no variable are untouched. `{{custom.<label>}}` resolves a document's additional detail by its label (lower case, runs of non-letters and non-digits become `_`, any script), empty when the document has no such label. `doc.valuation_period`, `doc.contract_ref`, `project.plot_number` and `project.consultant` read `meta_json` keys no editor writes: they still resolve for old templates but are left out of the "Insert variable" list (`PICKER_VARIABLES`).
- Controls that changed nothing in the PDF are no longer offered, and their stored values are kept: the secondary tint colour, the English and Arabic font families and the totals block's Currency (the PDF uses the document's currency).
- The title strip follows the document title block's `layoutStyle` on every page style, not only the classic chrome. `center_title_ref_left_date_right` prints the reference at the left margin, the title centred (bold 15 pt, brand colour on the standard page, black on the classic page; with a 60 pt rule under it unless `underline: false`) and the date at the right margin on one line, with the block's own `referenceLabel`, `dateLabel` and `dateFormat` (`iso` default, or `long`); it replaces the title and reference line and the separate date line. `center_title_only` prints the title centred alone (underline only when asked). The strip is on the first page only; later pages keep their usual title line. On the standard page the two left layouts (`left_title_badge_right`, the layout every migrated and default design carries, and `left_title_only`) and a block with no layout keep the single title line with the reference beside it, byte for byte as before; on the classic page every layout prints the strip. The inspector offers Title layout, Underline and Date format on every page style.

**Tax paperwork on printed documents (migration 42; additive, every default prints as before).** Authoritative tax numbers stay in their source modules (the saved document total and tax amount, the client row); the document only displays them.
- `clients.tax_id` (`TEXT NOT NULL DEFAULT ''`, at most 50 characters after trimming; `ClientPayload.tax_id`, returned by every client read; a `PUT` that does not send the key keeps the stored value). The React document editor copies it into the document when a saved client is picked and the user may edit it there: it lives in `documents.meta_json.client_tax_id` (a snapshot, like the client's name and address, so a later change to the client does not rewrite an issued document) and in the draft as `DocumentDraft.clientTaxId`. Merge field `{{client.tax_id}}` ("Client tax number").
- `PartyCardBlock.showTaxId` (absent means on, client cards only): a client card prints `<organization tax label>: <number>` (the design's `brandConfig.trnLabel`, as the organization's own number is labelled) as the last detail line when the document holds a number; an empty number prints nothing.
- `WaterfallTotalsBlock.showAmountInWords` (the existing toggle, now honoured by the PDF; on only when exactly `true`): a line "Amount in words: <currency> <words> Only" under the totals, from the document total in integer minor units (`templates/amount-in-words.ts`: Indian grouping for INR, Western otherwise, "and" before the last group, unit names for the currencies the app knows, the ISO code and a `25/100` fraction for any other). Nothing is printed for a total that is not positive. The words are English; only the "Amount in words" label follows the document's label language.
- `WaterfallTotalsBlock.taxDisplay` (`single` default, or `cgst_sgst`): the tax line prints as two lines, `CGST (x%)` and `SGST (x%)` at half the document's rate each, splitting the document's own tax amount (never recomputed): CGST takes the ceiling half and SGST the rest, so the two always add up to the printed tax. This is the retail receipt's rule (`splitGstTax`). The backend daybook and Tally exports use the floor half for CGST instead, so on an odd amount they differ from the receipt and from this line by one minor unit.

**Block typography (additive; a design without `textStyle` prints byte for byte as before).** Text-bearing blocks carry an optional `textStyle` (`TextStyle`: `fontFamily` `inter|helvetica|times|courier`, `fontSize` 6 to 48 pt, `bold`, `italic`, `underline`, `color` `#RRGGBB`, `align` `left|center|right|justify`, `lineHeight` 1 to 2.5 times the size, `spaceBeforePt` and `spaceAfterPt` 0 to 60, `letterSpacingPt` -1 to 5, `uppercase`); a rich text section has `headingStyle` and `bodyStyle`, a table `headerTextStyle` and `bodyTextStyle`, and `brandConfig.fontFamily` is the document default. `schemaToPdfBlocks` hands each style to the `PdfBlock`s it makes (`style` on text, rich, money, bullets and box blocks, `headerStyle` and `bodyStyle` on tables; `uppercase` is applied to the text there, never to Arabic) and the document default to `PdfDocumentSpec.fontFamily` (`pdf.ts`). The engine (`document-engine/renderer.ts`, helpers in `text-style.ts`; the ranges are shared through the library-free `text-style-limits.ts`) clamps instead of failing, prints the standard fonts (Helvetica, Times, Courier with real bold and italic faces) without any font file, falls back to the document font for a string a standard font cannot encode (rupee sign, Arabic), draws letter spacing as `Tc`, underline as a rule, and records the extents it really drew in the layout report. Which blocks honour which keys, the semantics (a `fontSize` is absolute, `spaceAfterPt` replaces the default gap) and the limits are in `docs/document-engine-spec.md` section A1; the editor's controls are the block inspector's "Text style" group. Tests: `document-engine/renderer-typography.test.ts` (operators: `Tf`, `rg`, `Tc`, skew, rules, baselines), `templates/schema-to-pdf-typography.test.ts` (mapping, uppercase, ranges), `templates/block-inspector-typography.test.tsx` (controls, keys, reset, names). Not covered: the company header, the title strip, the page label and footer note; no document-wide font control in the editor yet.

**Page view, the PDF as the editor.** The template editor opens in Page view: the centre pane shows the real rendered PDF pages (pdf.js bitmaps) with an invisible layer of clickable regions taken from the engine's layout report (`document-engine/layout-report.ts`: block, row, table row, header, title and footer rectangles in points from the top left, produced by `renderPdfWithLayout`, `renderDocumentPdfWithLayout` and `createDocumentPdfWithLayout`; every PdfBlock made from a schema block carries `sourceId` and `rowId`). What is drawn is exactly what prints, so the editor cannot disagree with the PDF. The "Editing view" toggle (Page view or Classic canvas, remembered per user in localStorage) keeps the HTML canvas available. Rendering runs in a Web Worker (`render-client.ts`, protocol version 2, fonts and assets sent once by fingerprint, warm-up when the editor opens) with a main-thread fallback; edits wait 80 ms (150 to 300 ms for typing), the visible pages are drawn first, and a removed or added block is dimmed or ghosted at once while the new PDF renders (`pendingIds`, `stale`). `window.__pageViewTimings` (set `localStorage.pvTimings` to `1`) records each render's phases. Code: `features/documents/templates/page-view/`. Known limits: the Classic canvas does not show text styles, and edit-to-pixels is about 250 to 500 ms against about 20 ms on the canvas.

**Page controls (additive; a design without the new `pageConfig` keys prints byte for byte as before; the Document tab's "Page" group edits them).** `paperSize` (`a4`, `a5`, `a3`, `letter`, `legal`; wins over the older `size`, which stays `A4` / `LETTER` because the backend validates it as such; landscape swaps the sides; one table, `templates/page-settings.ts`, serves the PDF mapping and the editor sheet); `marginsMm` honoured per side (the left margin is the engine margin, a different right margin goes to `page.marginRight`; the backend still caps each side at 50 mm); `pageNumbers` (`footer_left`, `footer_center`, `footer_right`, `none`) and `pageNumberFormat` (`page_of`, `page_only`) for both page chromes (`none` removes only the label); `pageBackground` (`#RRGGBB`, filled behind everything on every page); `pageBorder` (`{widthPt, color, insetMm}`, a frame on every page). New block `page_break` (`minRemainingMm` optional: break only when less room than that is left) and row flag `keepTogether` (the row moves to the next page rather than split, when it fits on one; decided by extra layout passes in the engine). Full table and ranges: `docs/document-engine-spec.md` A2. The backend validator ignores these keys and still checks `size` and `marginsMm` (0 to 50).

**Block box style (additive; a design without `boxStyle` prints byte for byte as before; spec section A3).** Every block except `page_break` can carry `boxStyle` (`BoxStyle`: `paddingMm` 0 to 30 as one number or four sides, `borderWidthPt` 0 to 6, `borderColor` and `backgroundColor` as `#RRGGBB`, `borderStyle` solid|dashed, `borderSides` any of top|right|bottom|left, `marginBeforeMm` and `marginAfterMm` 0 to 30), validated by `boxStyleSchema` (`templates/types/template-schema.ts`) with the ranges shared with the engine (`document-engine/box-style-limits.ts`); it lives in the template canvas like `textStyle`, so there is no backend or migration change. The PDF honours it on the twelve content blocks (the key is accepted but ignored on the company header, a divider and a spacer). `schemaToPdfBlocks` wraps the blocks of one design block in a single engine `frame` (`PdfFrame`, additive in `document-engine/types.ts`) only when the style is non-empty; `renderer.ts` narrows the text column by padding plus border while the frame is open, writes the fill into a content stream reserved before the children (so it lies under them), draws the border last, keeps a frame that fits on one page whole (the `keepGroup` measure-and-retry pass) and otherwise draws a frame part with its padding on every page it covers, and handles a frame inside `columns` cells (`PdfCellFrame`). The layout report gets one block region per page for the whole frame, so the Page view needs no change; the classic canvas does not draw it. Editor: the inspector's "Box" group (`templates/box-style-section.tsx`). Verified by operator-level tests only (no rasteriser).

**Table cell formatting and column dragging (additive; a design without the new keys prints byte for byte as before).** A `custom_table` block can carry `cellStyles[rowId][columnId]`, `rowStyles[rowId]`, `columnStyles[columnId]` and `tableCellStyle` (`CellStyle`: `fill`, `color` as `#RRGGBB`, `bold`, `italic`, `align` left|center|right, `valign` top|middle|bottom, `colSpan` 1 to 6; cell > row > column > table); a `dynamic_table` block carries `columnStyles[columnId]` (no `valign` or `colSpan`). They live in the template canvas (validated client-side by `templates/types/template-schema.ts`; no code in `rust_api/` mentions these keys, and how the server treats unknown canvas keys was not re-verified), reach the engine as the positional `PdfTable.cellStyles` / `rowStyles` / `columnStyles` through `templates/table-cell-styles.ts` (a `colSpan` becomes `<<` merge markers), and are edited in the block inspector's "Cell formatting" / "Column formatting" group. Selecting such a table in Page view also shows drag handles on its column boundaries (changes the two neighbouring `widthPct` values, one undo step per drag, not on touch screens). Details: `docs/document-engine-spec.md` A4.

**Known gaps.** Only the standard fonts are offered besides Inter (per block through `textStyle.fontFamily`, or for the whole design through `brandConfig.fontFamily`); the template's older `pageConfig.fontFamilyEn` and `fontFamilyAr` (still stored) are not used, and Plus Jakarta Sans and Roboto would need font files bundled. Watermark and stationery picture URLs in `pageConfig` are read by the editor sheet only; the PDF prints the text watermark and the letterhead file from Branding & Assets.

### 10.9 Saved letters (Status: implemented in the backend, the API layer and the React compose screen; the compose screen has not been run in a real browser or against the real backend)
> **Implementation now in Rust:** see the mapping table at the top; `rust_api/src/routes/letters.rs`. The behaviour described here is still the contract.


A letter is saved by `POST /letters` (multipart: `metadata` JSON + the generated PDF `file`) and kept in the `letters` table. Letters saved the old way (a form, no body) read and write exactly as before; migration 43 only adds columns.

- **Fields.** `employee_id` or `client_id` (never both; a typed `candidate_name` alone is also a recipient, and when the name is left empty it is filled from the employee or customer record), `letter_type`, `issue_date`, `subject`, `signatory_name`, `signatory_title`, `details`, `meta_json` (16 KB cap, as everywhere), and for composed letters `body_html` (the final rich text, at most 64 KB counted in UTF-8 bytes), `template_id`, `template_version`, `template_name` (a snapshot of the template used; the design itself is in `document_template_versions`, and the frontend may also put the schema in `meta_json` when it fits), `storage_key` (the PDF) and `created_by_user_id`. `updated_at` is NULL until the letter is first edited. They are plain columns, not `meta_json` keys: a realistic two-page body plus a 5 KB template schema already uses 11 to 14 KB of the 16 KB cap, and the filters need indexes (`idx_letters_org_created`, `idx_letters_org_employee`, `idx_letters_org_client`, all org-first).
- **Validation.** `letter_type` is letters and underscores, 1 to 40 characters (a template category id such as `salary_revision`, `custom`, or the older `salaryRevision`). A version or name without a template id, both recipient ids, a body with no recipient at all, and a body over 64 KB are refused with a plain 422 message (`detail` is a string). An unknown field or broken JSON keeps the message `Invalid letter metadata`. An employee or customer of another organization is a 404 and nothing is stored (the uploaded PDF is removed again).
- **Routes (module `letters`; human only, no agent scope; the cashier role has no access).** `GET /letters` (read roles) is still a bare list, newest first, so existing callers do not change; it accepts `employee_id`, `client_id`, `letter_type`, `q` (subject or recipient, case-insensitive, `%` and `_` literal) and optional `limit` (1 to 500) / `offset`, and leaves out `body_html` (it returns `has_body`); a page shorter than `limit` is the last. `GET /letters/{id}` (read roles) returns the whole row. `POST /letters` (owner, admin, member). `PUT /letters/{id}` (owner and admin only: an issued letter is a record) takes the same multipart form with the `file` optional: the metadata replaces every editable field, a `file` is the re-generated PDF and replaces the stored one, last write wins (no version counter), and the old PDF is removed unless it is also the copy on the employee's file. `GET /letters/{id}/pdf` and `DELETE /letters/{id}` (owner and admin) are unchanged.
- **Events.** `letter.created` (payload `letter_type`, plus `template_id` when set), `letter.updated` (the same, plus `pdf_replaced`; written only if the row was still there) and `letter.deleted`.
- **Compose screen (React, `frontend/src/features/letters/compose/`).** Route `/org/:id/letters/compose` inside the `letters` module boundary; query `template` (an own template id, a starter id, or a letter type such as `offer`, which means that type's default template, else its built-in starter), `employeeId`, `clientId` and `letter` (a saved letter id to re-open). Two panes (one at 768 px and below, with a Compose / Preview switch): the form on the left, the real PDF on the right (`createDocumentPdf`, redrawn 600 ms after the last edit, with the page count). The template is never changed: the salutation, body, subject and reference are per-letter overrides applied to a clone of its canvas (`applyLetterOverrides`), and the letter's values reach `{{variables}}` through the optional `extraContext` argument of `documentPdfSpec` / `createDocumentPdf` (`resolveLetterVariables`, merged over the document's own context; absent, every other document prints exactly as before). Save posts the multipart create with the PDF, `letter_type` (the template's category or `custom`), the recipient (`employee_id`, `client_id` or a typed `candidate_name`), `body_html` (the body as written, with its `{{variables}}`, so a re-opened letter stays editable), the template snapshot (`template_id`, `template_version` for an own template, `template_name`) and `meta_json.composer` (`v: 1`, the `LetterValues`, the recipient, the salutation and the template key). The employee's document id is never stored: it is read again from the employee record when a letter is re-opened. For an employee the server attaches the PDF to the employee file (the screen refreshes the attachments list). A letter whose template was deleted re-opens its saved text on the starter layout of its type with a notice. Roles: `can(role, "saveLetters")` (owner, admin, member) for saving, `canManage` for updating (`PUT`) and deleting; a viewer can write, download and share. Unsaved edits are guarded on leaving. The saved list on the Letters page shows composed letters with Open in composer and, for owners and admins, Delete.
- **Retention.** A saved letter is kept until an owner or admin deletes it. There is no automatic expiry. Deleting it records `letter.deleted` and removes the stored PDF, unless an `attachments` row of the same organization still points at that object (the copy the original save put on the employee's file), in which case the object is kept so that attachment stays readable, the same guard as `PUT`; the reverse holds too: deleting that attachment (`DELETE /attachments/{id}`) removes the attachment row but keeps the object while a `letters` row of the same organization still points at it; purging an organization removes its letters and PDFs, and the organization export includes the letters with their bodies.

---
## 11. Non-Functional Requirements

| Area | Requirement |
| :--- | :--- |
| **Backups & recovery** | Turso point-in-time recovery plus a nightly logical export to object storage (30-day retention). Targets: RPO 1 hour, RTO 4 hours. A restore drill runs quarterly against a scratch database. |
| **Environments** | Local, staging (deployed from `develop`, its own Turso branch and compose project) and production (from `main`). Migrations always run in staging first. |
| **CI gates** | Rust backend tests (`cargo check --all-targets`, `cargo test --all-targets`) and the React gates (`pnpm lint`, `pnpm test`, `pnpm build`, Storybook build; Playwright on pull requests) must pass before any deploy. `cargo fmt`/`clippy` run as an advisory job. (Previously: Python tests, Flutter analyze and tests.) |
| **Transactions** | Production runs with transactional batches enabled once verified against Turso; §10.2 atomicity depends on it. |
| **Secrets** | Only in CI secrets and the server `.env`; nothing sensitive in the repository. A rotation runbook covers the JWT secret (invalidates sessions) and the Turso token. |
| **Edge & network** | Traffic is proxied by Cloudflare; the origin accepts only Cloudflare ranges; the real client address comes from `CF-Connecting-IP`; the API port is never published; nginx rate-limits authentication endpoints; the API docs page is not public. |
| **PII** | National ID, passport number, date of birth and salary are encrypted at the application layer (key in `PII_ENCRYPTION_KEY`), masked in list responses, and revealed only through an explicit permission that emits `employee.pii_viewed`. |
| **Tenant lifecycle** | Owners can export all of an org's data. Deleting an org is a soft delete with a 30-day grace period, then a purge job. |
| **Offline** | Field crews may have poor connectivity. A spike will define queue-and-sync for append-only entities first (expenses, site photos), using `expected_updated_at` for conflict detection; invoices stay online-only. |
| **Observability** | Structured logs to Axiom; alerts on elevated 5xx rate and on authentication-exchange failures; targets: p95 API latency under 500 ms. |
| **Performance** | Each Turso statement is an HTTP round trip, so multi-statement operations must use batches and dashboard endpoints must use aggregate queries. |

---

## 12. Implementation Status (as of 2026-09-30)

This table is updated at every release. "Implemented" means covered by tests (originally `backend/tests/`; now `rust_api/tests/` and the frontend test suites). **Note 2026-12-01:** the rows were written against the Python/Flutter implementation; file names (`app/worker.py`, `app/backup.py`, `app/tenant.py`, ...) map to Rust per the table at the top, the "shadow mode" module-enforcement row does not apply to Rust (see §10.1 rule 4), and the retail rows now also exist as the Rust implementation (latest migration 48).

| Capability | Status | Notes |
| :--- | :--- | :--- |
| Tenant scoping (`org_id`, membership) | Implemented | 475-test matrix over every org-scoped route: anonymous, non-member, role floor, foreign ids in paths and bodies, modules |
| Request context layer (§10.1) | Implemented | `org_context` dependency on all 66 org-scoped routes; a test fails if a new route lacks it |
| Member management rules | Implemented | Role hierarchy, last-owner protection, no cross-org password reset (fixed account-takeover path) |
| Module registry & `PUT .../modules` | Implemented | `team` is a force-enabled base module (Phase 6) |
| Server-side module enforcement | Implemented, shadow mode | All module routes check visibility and entitlement; `MODULE_ENFORCEMENT=log` by default, employees and the retail routes (`strict_modules=True`) strict |
| Plan entitlement | Enforced in the request context | Every plan is still `trial` (all modules) |
| Business presets & `apply-preset` | Implemented | `dry_run` preview and preset feature flags in place (Phase 6) |
| `meta_json` extensibility envelope | Implemented | 12 tables with size cap; milestones, expenses, attachments added in Migration 11 |
| Event stream | Implemented | Every mutating route records a catalogued event via the domain layer, with actor, IP and correlation id. Atomic with the change once transactional batches are enabled in production |
| Event consumers / automation worker | Implemented | `app/worker.py` + `app/automation.py`: lease, three detectors, draft consumer with cursor, approve/dismiss routes, `worker` compose service. Review screen in Settings -> Notifications (approve, dismiss, open in email, copy). Verified with a fake clock only; not yet run against real Turso or in Docker |
| Money | Implemented | Integer minor units + per-document currency, dual-written with REAL mirrors (migrations 14 and 17: documents, payments, projects, milestones, expenses), payments exact, profitability and budget alerts in whole numbers, dashboard grouped by currency, Dart parity via shared fixtures, PDF total from the document total. Salary and the legacy REAL columns remain by design (§10.3) |
| Document numbering | Implemented | The server assigns invoice and quote numbers from the organization's prefix and counter (one `UPDATE ... RETURNING`, safe under concurrency, never reused); a hand-typed number cannot repeat within an organization and kind. The invoice and quote forms, quote conversion and milestone billing all use it |
| Invoice creation flow | Implemented | New invoice starts from organization defaults (due days, terms, retention, bank details), named tax rates, client/project pickers without duplicate fields, an options panel that opens only when used, honest `Save draft` / `Save & issue` (members: `Submit for approval`) with confirmation, a locked state with void/duplicate for issued invoices, Duplicate on an invoice and New invoice on a client. Verified by widget tests with a faked server, not by running the app |
| Verified against a real libSQL server | Partly | `ROOK_TEST_LIBSQL_URL` runs the `db`-based tests and `tests/test_libsql_integration.py` against `ghcr.io/tursodatabase/libsql-server` (same HTTP protocol as Turso): transactional batches roll back, `UPDATE ... RETURNING`, `INSERT OR IGNORE`, the partial unique index, `changes()`-guarded events, snapshot reads and backup/restore all pass. It found and fixed one real bug (unpadded base64 for binary columns). Not Turso Cloud itself, and not the Docker images or the GitHub workflows |
| Document lifecycle | Implemented | Enforced transition table, money lock after issue, `void`/`rejected`, allowed-transitions endpoint, Flutter menus driven by it. Existing rows are not rewritten; run the audit script to find any that violate the rules |
| Agent identity & idempotency | Implemented | Scoped, revocable API keys; `Idempotency-Key` replay; per-key rate limit; scope-filtered tools endpoint. Management screen in Settings -> Integrations & API (create with scope picker, key shown once, revoke) |
| Transactional batches | Implemented, disabled | Off until verified against a real Turso database; event atomicity (§10.2) depends on it |
| Auth rate limiting | Implemented | nginx, per real client IP |
| Firebase sign-in resilience | Implemented | Async, time-bounded; 503 on provider trouble |
| Optimistic concurrency (documents) | Implemented | Optional `expected_updated_at`, 409 on stale |
| Backups | Implemented, not yet enabled | Worker takes an encrypted nightly logical backup with 30-day retention (`app/backup.py`); `scripts/run_backup.py`, `scripts/restore_backup.py` for the drill. Off until `BACKUP_ENCRYPTION_KEY` is set; no restore drill has been run yet |
| Staging environment | Implemented, not deployed | `docker-compose.staging.yml`, `deploy-staging.yml` (needs `STAGING_BACKEND_ENV`, `STAGING_API_BASE_URL` secrets and a Turso database) |
| PII encryption | Implemented, off until keyed | `employees.pii_enc` (Fernet, rotatable); masking (`PII_MASKING`) and `GET .../employees/{id}/pii` exist and the employee screens now handle masked records (reveal button, read-only hidden fields, hidden fields never written back), and letters now fetch the real ID numbers (or print nothing for people who may not see them); roll out in the order given in `docs/OPERATIONS.md` §4 (new app build first, then `PII_MASKING=true`); `scripts/encrypt_employee_pii.py` seals existing rows |
| Tenant export & offboarding | Implemented | Owner export, slug-confirmed soft delete, restore within 30 days, worker purge (`app/tenant.py`). Flutter: Settings -> Data & Export (export to JSON, delete with slug confirmation) and a Restore panel on the organization picker and create screens |
| API docs gating | Implemented | Docs, redoc and OpenAPI schema off unless development/test (or `ENABLE_API_DOCS`); nginx also returns 404 for them |
| Secret rotation, restore drill, alerts | Runbook only | `docs/OPERATIONS.md`; Axiom monitors and the drill are operator tasks |
| Offline sync | Proposal | `docs/offline-sync-spike.md`; the server side it needs (14-day idempotency keys) is in place. Not built |
| Retail modules (`price_book` incl. price lists, `customer_accounts`, `inventory`, `goods_ledger`, `sales`) | Implemented in the React web app (migrations 29 to 37); not in Flutter | Cashier role and per-organization timezone (migration 34; web screens: the create-organization page and Settings > Organization Profile), optional sales tax (migration 35; web screens: Settings > Taxes & VAT > Sales tax, a Tax % per line, tax on receipt and statement PDFs, Reports > Tax), reports and the daily close with its day lock (migration 36), customer credit terms, the credit-limit policy and bill-number prefixes (migration 37), customer import and CSV exports. Tests: sqlite fake and wire fixtures (`frontend/src/test/retail-wire/`). **Not yet verified:** migrations 30 and 34 against real Turso; the retail Playwright specs (`frontend/e2e/retail-*.spec.ts`, `frontend/playwright.retail.config.ts`, 19 tests) are wired into CI (`.github/workflows/ci.yml`, run on pull requests) but have never been run, because browsers were blocked on the authoring machine; load behaviour (the customer list, overview, aging report and exports read every active entry of an organization per call). Runbook: `docs/retail-runbook.md`; users: `docs/retail-user-guide.md` |
