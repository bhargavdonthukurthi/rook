# Rook: Master Product & Architecture Specification
## The Modular, Business-Adaptive & AI-Ready Operating System for Small Companies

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
* **Claude (Claude Code)**: Owns the **Backend & Data Engineering** (`backend/`). Responsible for FastAPI routers, Turso libSQL migrations, Pydantic schemas, data integrity, and AI tool contracts. Refer to [`CLAUDE.md`](./CLAUDE.md).
* **Gemini (Antigravity CLI)**: Owns the **Frontend & UI/UX Engineering** (`lib/`). Responsible for Flutter Material 3 implementation, responsive multi-platform views, zero-overflow constraint safety, Onboarding Wizard, Settings Module Manager, and PDF generation. Refer to [`GEMINI.md`](./GEMINI.md).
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
   * *Team & Accounts* (who has an app login: Owner, Admin, Member, Viewer) belongs to the Base Engine.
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
  * Milestone progress billing enabled.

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
  * Official seal stamping enabled.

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
* **Active Modules**: `dashboard`, `clients`, `invoices`, `payments`.
* **Hidden Modules**: `quotes`, `projects`, `employees`, `letters`, `doc_stamper`, `team`.
* **Pre-Configured Defaults**:
  * `default_due_days`: 0
  * `default_payment_terms`: `"Due upon receipt."`

---

### Archetype 5: Custom Setup
* All 10 modules enabled by default with open toggle controls for multi-discipline firms.

---

### 4.1 Archetypes Are Reapplicable Templates, Not a Permanent Identity
`business_type` is a label captured at onboarding for analytics and to pick a starting template — it is never read by billing, permissions, or document logic at runtime. The only thing that reads it is the **preset**, and a preset can be re-applied at any time from Settings, not just at signup:
* Re-applying a preset (e.g. "Apply Agency Preset") previews the exact changes first — which modules would turn on/off, which `default_*` fields on `orgs` would change — before the admin confirms.
* It only ever changes **go-forward defaults**. It never rewrites `total`, `retention_percent`, or any other field already stamped onto an existing `document` row.
* A business that doesn't fit one archetype (e.g. does subcontracting *and* retail counter sales) is not a special case to design around later — it's `custom`, today, on day one: all modules enabled, no preset applied, every default independently editable. Custom is a first-class starting point, not a fallback for people who "did onboarding wrong."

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
* **New Column**: `plan_id TEXT NOT NULL DEFAULT 'trial'` (forward-compatible entitlement hook — see §6.3. No billing provider is wired up yet; this column exists so adding one later is a policy change, not a schema migration.)
* **New Column**: `meta_json TEXT NOT NULL DEFAULT '{}'` (stores onboarding state, custom branding properties, module preferences; capped and audited — see §5.3).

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

### 6.1 The 10 Registered Modules
| Module ID | Module Label | Screen Component | Domain Purpose |
| :--- | :--- | :--- | :--- |
| `dashboard` | Dashboard | `DashboardScreen` | Cashflow metrics, overdue AR aging, retention release alerts. |
| `projects` | Projects | `ProjectsScreen` | Milestone progress, site expenses, real-time job profitability. |
| `clients` | Clients | `ClientsScreen` | Customer CRM, billing addresses, project history. |
| `quotes` | Quotes | `QuoteListScreen` | Estimates, proposals, quote-to-project & quote-to-invoice conversion. |
| `invoices` | Invoices | `InvoiceListScreen` | Progress invoices, retention withholding, tax calculations, PDF generator. |
| `payments` | Payments | `PaymentsScreen` | Settlement logging, invoice allocation, balance due calculation. |
| `employees` | Employees | `EmployeesScreen` | Staff roster, salaries, nationality, passport expiry tracking. |
| `team` | Team & Accounts | `TeamScreen` | App user logins, permissions (`owner`, `admin`, `member`, `viewer`). |
| `letters` | Letters | `LettersScreen` | HR letter generation (Offer, Experience, Relieving, Appraisal). |
| `doc_stamper` | Doc Stamper | `DocStamperScreen` | Digital company seal and signature placement on uploaded PDFs. |

### 6.2 Module State Management in Flutter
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
* **Entitlement** (derived from `orgs.plan_id` via a `PLAN_MODULE_MAP`, the same shape as `CURRENT_MODULE_IDS`) — "is this org's plan *allowed* to use this module at all?" `PUT /api/v1/organizations/{org_id}/modules` must reject enabling a module outside the caller's plan, even though every org's `plan_id` is `'trial'` today and every plan maps to every module. The check existing from day one — rather than being bolted on once billing becomes real — is what makes "charge for modules later" a change to `PLAN_MODULE_MAP`, not a rebuild of the entitlement model while it's live under real orgs.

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
Every backend route adheres to strict Pydantic schemas, enabling standard Model Context Protocol (MCP) or LLM function calling:
* `create_client`: `POST /api/v1/organizations/{org_id}/clients`
* `draft_quote`: `POST /api/v1/organizations/{org_id}/documents` (`kind='quote'`)
* `convert_quote`: `POST /api/v1/organizations/{org_id}/quotes/{quote_id}/convert-to-invoice`
* `log_expense`: `POST /api/v1/organizations/{org_id}/projects/{project_id}/expenses`
* `record_payment`: `POST /api/v1/organizations/{org_id}/invoices/{invoice_id}/payments`
* `release_retention`: `POST /api/v1/organizations/{org_id}/invoices/{invoice_id}/retention-release`

### 7.2 The Event Bus (The "Eyes")
Every user and automated action emits a record to the `events` table:
```sql
events (org_id, event_type, entity_type, entity_id, payload_json, created_by_user_id, created_at)
```
Background AI agents subscribe to this stream:
* **Overdue Follow-up**: Detects `invoice.overdue_by_7_days` $\to$ drafts a polite WhatsApp/email reminder for 1-click human approval.
* **Retention Alert**: Detects project handover date $\to$ alerts contractor: *"Oak Street retention of $4,500 is due for release. Click here to generate the release invoice."*
* **Budget Warning**: Compares logged expenses against milestone contract value $\to$ alerts if expense exceeds 85% of budget.

### 7.3 Human-in-the-Loop Guardrails
Financial integrity is strictly preserved:
* The AI **extracts, drafts, and suggests**.
* The human **confirms and signs**.
* No invoice, quote, or legal document is transmitted to a client without explicit user confirmation.

---

## 8. Phased Implementation Roadmap

```mermaid
flowchart TD
    P1["Phase 1: Backend Base & Extensible Schema (Claude)"] --> P2["Phase 2: Interactive Onboarding & Presets Wizard (Gemini)"]
    P2 --> P3["Phase 3: Settings Module Manager (Gemini)"]
    P3 --> P4["Phase 4: Core Entity Loop Hardening (Full Stack)"]
    P4 --> P5["Phase 5: AI Tools & Event Automations (Claude & Gemini)"]
```

### **Phase 1: Backend Foundation & Extensible Schema (Primary: Claude)**
1. **Migration 9 (`backend/app/migrations.py`)**:
   * Add `business_type TEXT NOT NULL DEFAULT 'custom'`, `plan_id TEXT NOT NULL DEFAULT 'trial'`, and `meta_json TEXT NOT NULL DEFAULT '{}'` to `orgs`.
   * Add `meta_json TEXT NOT NULL DEFAULT '{}'` to `clients`, `projects`, `documents`, and `invoice_payments`.
   * **Backfill existing orgs explicitly** — the same pattern Migration 6 already used for `org_modules` (see §9's Migration Safety row): every org that exists before this migration runs must end up with `business_type = 'custom'` and its `enabled_modules` left exactly as `org_modules` already has them. The migration must be invisible to current usage, not just safe for new signups.
2. **Pydantic Schemas (`backend/app/schemas.py`)**:
   * Add `business_type: str | None`, `plan_id: str | None`, and `meta_json: dict[str, Any]` across payloads.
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
