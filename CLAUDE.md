# CLAUDE.md
## Guidance for Claude Code (claude.ai/code)

### Role & Division of Labor
* **Claude's Primary Role**: **Backend Engineering (FastAPI, Turso libSQL, Storage, Migrations, AI Tool Schemas)**.
* **Frontend Companion**: **Gemini (Antigravity CLI)** owns the Flutter client (`lib/`).
* **Master Architectural Authority**: Always adhere to [`ARCHITECTURE.md`](./ARCHITECTURE.md). Do not introduce ad-hoc schema changes or break client contracts without consulting it.

---

## 1. Core Backend Responsibilities & Phase 1 Execution

### A. Database Migration 9 (`backend/app/migrations.py`)
Implement sequential migration 9 in `migrate(db)`:
```python
if 9 not in versions:
    # 1. Add business_type and meta_json to orgs
    for stmt in (
        "ALTER TABLE orgs ADD COLUMN business_type TEXT NOT NULL DEFAULT 'general'",
        "ALTER TABLE orgs ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
        "ALTER TABLE clients ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
        "ALTER TABLE projects ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
        "ALTER TABLE documents ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
        "ALTER TABLE invoice_payments ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
    ):
        try:
            await db.execute(stmt)
        except Exception:
            pass
    await db.execute("INSERT INTO schema_migrations (version) VALUES (9)")
```

### B. Pydantic Schemas (`backend/app/schemas.py`)
1. In `OrganizationPayload`:
   * Add `business_type: str | None = "general"`
   * Add `meta_json: dict[str, Any] = Field(default_factory=dict)`
   * Add `enabled_modules: list[str] | None = None`
2. In `ClientPayload`, `ProjectPayload`, `DocumentPayload`, `PaymentPayload`:
   * Add `meta_json: dict[str, Any] = Field(default_factory=dict)`
3. Add `ModuleUpdatePayload`:
   ```python
   class ModuleUpdatePayload(BaseModel):
       enabled_modules: list[str]
   ```

### C. Business Presets Engine (`backend/app/domain.py`)
In `create_organization`:
Define the default module sets and terms based on `payload.business_type`:
* **`subcontractor`**:
  * Modules: `["dashboard", "projects", "clients", "quotes", "invoices", "payments", "doc_stamper"]`
  * `default_due_days`: 30
  * `default_payment_terms`: `"Net 30 Days. 5% Retention withheld until practical completion."`
  * `meta_json`: `{"default_retention_percent": 5.0}`
* **`agency`**:
  * Modules: `["dashboard", "projects", "clients", "quotes", "invoices", "payments", "team", "employees"]`
  * `default_due_days`: 15
  * `default_payment_terms`: `"50% Advance on project kickoff, 50% upon final delivery."`
* **`professional`**:
  * Modules: `["dashboard", "clients", "quotes", "invoices", "payments", "letters", "doc_stamper", "team"]`
  * `default_due_days`: 14
  * `default_payment_terms`: `"Payment due within 14 days of invoice date."`
* **`retail`**:
  * Modules: `["dashboard", "clients", "invoices", "payments", "team", "price_book", "customer_accounts", "sales"]` (`inventory` and `goods_ledger` are optional add-ons; `inventory` needs `price_book`, `customer_accounts` and `goods_ledger` need `clients`, `sales` needs `customer_accounts`)
  * `default_due_days`: 0
  * `default_payment_terms`: `"Due upon receipt."`
* **`custom`**:
  * Use `payload.enabled_modules` if provided, otherwise fallback to `CURRENT_MODULE_IDS`.

Insert the enabled modules into `org_modules` (`enabled = 1` for selected, `enabled = 0` for others) so all rows exist and can be soft-toggled.

### D. Module Management Endpoints (`backend/app/main.py`)
Add `PUT /api/v1/organizations/{org_id}/modules`:
```python
@app.put("/api/v1/organizations/{org_id}/modules", tags=["organizations"])
async def update_org_modules(
    org_id: int, 
    payload: ModuleUpdatePayload, 
    request: Request, 
    user: dict[str, Any] = Depends(current_user)
) -> list[str]:
    db = db_for(request)
    await domain.require_org(db, user, org_id, domain.MANAGE_ROLES)
    return await domain.update_org_modules(db, org_id, payload.enabled_modules)
```
In `domain.update_org_modules`:
* Mark modules in `payload.enabled_modules` as `enabled = 1`.
* Mark modules in `CURRENT_MODULE_IDS` not in the list as `enabled = 0`.
* Record event `org.modules_updated` in the `events` table.
* Return list of currently enabled module IDs.

### E. Later migrations and the retail modules
Migrations continue past 9 (the list is in `backend/app/migrations.py`; the current one is **43**). Treat sections A to D as the Phase 1 plan; `ARCHITECTURE.md` is the reference for the current state.
* There are **15 registered modules** (`CURRENT_MODULE_IDS`). Retail adds `price_book`, `customer_accounts`, `inventory`, `goods_ledger` (migration 29) and `sales` (33). Existing orgs get them switched off; dependencies are in `domain.MODULE_REQUIRES`.
* Migrations 30 to 37: unique reference numbers and indexes (30, 31), price lists (32), org `timezone` and the `cashier` role, which rebuilds `org_members` (34), optional sales tax (35), `day_closes` for the daily cash close (36), customer credit terms, the credit-limit policy and bill-number prefixes (37). Migration 38 re-ensures the org-wide `account_entries` index, 39 creates the `document_templates` table, 40 adds its version history `document_template_versions`, 41 adds the template `category`, a per-category default and `client_template_defaults`, 42 adds `clients.tax_id` (see `ARCHITECTURE.md` §10.8), and 43 adds the composed-letter columns on `letters` (see `ARCHITECTURE.md` §10.9).
* The `cashier` role is in none of `READ_ROLES`, `EDIT_ROLES`, `MANAGE_ROLES`; retail routes opt in through `ORG_ROLES`, `RETAIL_READ_ROLES` and `COUNTER_ROLES` (`ARCHITECTURE.md` §10.1).
* Retail lists return the paged envelope `{data, total, limit, offset}`; money is `*_minor`, stock and goods quantities are `*_milli`. Contract: `docs/retail-api-contract.md`. Runbook: `docs/retail-runbook.md`.

---

## 2. Development Commands

```bash
# Navigate to backend
cd backend

# Create & activate virtual environment
python3 -m venv .venv && source .venv/bin/activate

# Install dependencies
pip install -r requirements.txt

# Run local API server (hot reload on port 8000)
uvicorn app.main:app --reload --port 8000

# Run test suite
pytest
```

---

## 3. Configuration & Security

* Environment variables reside in `backend/.env`:
  `TURSO_URL`, `TURSO_AUTH_TOKEN`, `OCI_PAR_URL`, `JWT_SECRET`, `FIREBASE_PROJECT_ID`.
* Multi-tenancy is enforced per request via `require_org` and `verify_child` against the authenticated session user.
* Cross-tenant leakage is a P0 security bug: Never query tenant data without `WHERE org_id = ?`.
