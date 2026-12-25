# Workforce-Policy Inheritance Redesign & Correctness-Repair Plan (Stage 2)

**Status:** PLANNING ONLY — awaiting review and domain decisions before implementation.  
**Date:** 2026-12-25  
**Scope:** Two strictly separated tracks in one canonical document:
- **Track A:** Effective-dated workforce-policy inheritance and owner experience.
- **Track B:** Evidence-backed calculation, safety, and correctness repairs.

**Hard constraints for this stage:** No application code, tests, styles, configuration, dependencies, schemas, migrations, or production data were modified or executed. No production records were accessed.

---

## 1. Executive Assessment & Evidence Confidence

### 1.1 Source Baseline & Re-Verification Corrections
Stage 1 findings were re-checked directly against the current repository (`rust_api/` and `frontend/`). Two factual updates surfaced during Stage 2 re-verification:
1. **Latest database migration is `93`**, not `90` ([migrations/mod.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/migrations/mod.rs#L4734-L4830); `CLAUDE.md` is stale at 90). Any new additive migrations in Track A/B must start at **94+** after confirming head again at implementation time.
2. **No IANA timezone crate exists in `rust_api/Cargo.toml`** ([Cargo.toml](file:///home/bhargav/Documents/GitHub/rook/rust_api/Cargo.toml#L1-L47) contains `chrono = "0.4.45"` only). Fixing `org_today()` to honor `orgs.timezone` therefore requires an explicit platform decision on dependency approval (e.g., `chrono-tz`) vs. a scoped alternative — do not assume an IANA library is already available.
3. **Additional payroll-scope invalidation gap confirmed:** In `save_payroll_run_in_transaction()` ([payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L967)), `changed_inputs` checks only `period_start`, `period_end`, and `currency` — it omits `employee_ids` changes, allowing a `CALCULATED` run whose employee scope changes to keep stale payslips/totals. (This regressed relative to the earlier Python design in [2026-10-22-timesheets-monthly-review-design.md](file:///home/bhargav/Documents/GitHub/rook/docs/superpowers/specs/2026-10-22-timesheets-monthly-review-design.md).)
4. **Additional weekly-cap archive leak confirmed:** `weekly_totals_excluding()` ([timesheets.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/timesheets.rs#L1757-L1784)) has no `archived_at IS NULL` (or active+processed) filter, unlike `logged_hours_excluding()` ([timesheets.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/timesheets.rs#L1740)).

### 1.2 Evidence Classification of Major Findings

| Finding | Classification | Source Evidence / Reason |
| :--- | :--- | :--- |
| New agreements default to `8h/day, 40h/wk` (no inheritance flag) | **Confirmed source mismatch** (vs. target direction) | [migrations/mod.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/migrations/mod.rs#L1136-L1137), [employees.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/employees.rs#L191-L196), [employees/model.ts](file:///home/bhargav/Documents/GitHub/rook/frontend/src/features/employees/model.ts#L590-L591) |
| `pay_groups` hour/frequency columns have zero calculation consumers | **Confirmed source mismatch** (UI copy implies behavior) | [payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L16-L161), [pay-groups-manager.tsx](file:///home/bhargav/Documents/GitHub/rook/frontend/src/features/employees/pay-groups-manager.tsx#L140-L245); only FK/archive checks reference `pay_group_id` |
| `previewWeek()` / `weekOperations()` cap regular hours by `std_weekly` even in `daily` mode | **Confirmed source mismatch** | [timesheets/model.ts](file:///home/bhargav/Documents/GitHub/rook/frontend/src/features/timesheets/model.ts#L536-L590) vs. [timesheets.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/timesheets.rs#L1375-L1383) |
| Backend trusts client-supplied `regular_hours` + `overtime_hours` verbatim | **Confirmed source mismatch** | [timesheets.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/timesheets.rs#L2243-L2270) |
| `prepare_timesheet_save_with_policy` discards `sunday_multiplier` & `weekend_ot_multiplier` from `cost_amount_minor` | **Confirmed source mismatch** | [timesheets.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/timesheets.rs#L1388-L1404) overwritten at [timesheets.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/timesheets.rs#L2352-L2355) |
| `monthly_timesheet_hours`, `monthly_hourly_prorated`, `shift`, `piece_rate`, `project_fixed` fall into wrong branches | **Confirmed source mismatch** | Only 3 branches (`hourly`, `daily`, `else` monthly fixed) exist in [payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L1522-L1878); costing falls through in [timesheets.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/timesheets.rs#L1311-L1372) |
| `monthly_timesheet_hours` and `monthly_hourly_prorated` share identical UI intent & `meta_json.prorate_by_hours = true` | **Supported alias / shared formula** (both unimplemented in payroll) | [employees/model.ts](file:///home/bhargav/Documents/GitHub/rook/frontend/src/features/employees/model.ts#L524-L525), [employees/model.ts](file:///home/bhargav/Documents/GitHub/rook/frontend/src/features/employees/model.ts#L620-L622) |
| String `lop_divisor` (`"30"`, `"26"`, `"22"`, `"20"`) silently ignored by `as_f64()` | **Confirmed source mismatch** | [employees/model.ts](file:///home/bhargav/Documents/GitHub/rook/frontend/src/features/employees/model.ts#L618) vs. [payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L1847-L1850) |
| Payroll hourly calculation passes `location: None` to `resolve_worker_rate` | **Confirmed source mismatch** | [payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L1545) |
| `standards()` uses strict `numeric()` for `std_daily`/`std_weekly` while `workforcePatch()` saves multipliers as strings | **Confirmed source mismatch** | [timesheets/model.ts](file:///home/bhargav/Documents/GitHub/rook/frontend/src/features/timesheets/model.ts#L168-L222) vs. [schemas.ts](file:///home/bhargav/Documents/GitHub/rook/frontend/src/features/settings/schemas.ts#L707-L716) |
| `save_compensation` does not enforce non-overlapping dates or close prior open revisions | **Confirmed source mismatch** | [employees.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/employees.rs#L1920-L2133) vs. `compensationWindow()` text in [employees/model.ts](file:///home/bhargav/Documents/GitHub/rook/frontend/src/features/employees/model.ts#L436-L464) |
| `org_today()` ignores `orgs.timezone`; multiple SQL/Rust paths use UTC; FE uses browser timezone | **Confirmed source mismatch** | [context.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/customer_accounts/context.rs#L3-L15), [dates.ts](file:///home/bhargav/Documents/GitHub/rook/frontend/src/domain/dates.ts#L28-L60) |
| `employee_ids_json`: omitted clears scope to `NULL`; malformed fails open to `NULL`; `changed_inputs` omits scope change | **Confirmed source mismatch** | [payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L898-L967), [payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L1141-L1145) |
| `inconsistent archived_at` & `id DESC` tie-breaking across comp & rule selectors | **Confirmed source mismatch** | [employees.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/employees.rs#L584), [employees.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/employees.rs#L1897), [payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L1182), [employee_portal.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/routes/employee_portal.rs#L226), [timesheets.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/timesheets.rs#L1028) |
| Overtime hourly basis differs across FE (`160`), TS (`std_week*52/12`), Payroll (`max(workdays*std_daily, 160)`) | **Confirmed source mismatch** + **Domain decision required** | [employees/model.ts](file:///home/bhargav/Documents/GitHub/rook/frontend/src/features/employees/model.ts#L552-L558), [timesheets.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/timesheets.rs#L1320-L1344), [payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L1716-L1717) |
| `daily` payroll ignores `daily_method`, custom thresholds, OT, and org `half_day_threshold` (when `comp` exists) | **Confirmed source mismatch** + **Domain decision required** | [payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L1637-L1676) |
| `member` role can mutate `pay_groups`, `pay_rate_rules`, and create/edit/calculate payroll runs | **Domain decision required** (explicitly not changed here) | [routes/payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/routes/payroll.rs#L110-L166), [routes/payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/routes/payroll.rs#L314-L386) |
| Whether existing worker rows with `40h/wk` were intentional overrides or unintended defaults | **Unsupported conclusion** | No creation-source, prior-revision link, or org-policy history exists in source |
| Whether live/production payroll runs have incorrect historical payouts | **Unsupported conclusion** | No production data inspected; do not claim financial error without record-level evidence |
| End-to-end runtime behavior of current tests/UI/migrations | **Runtime verification required** | No tests/builds/migrations executed in Stage 1 or Stage 2 |

### 1.3 Existing Verification Artifact Status
Inspected [.verification/latest/summary.md](file:///home/bhargav/Documents/GitHub/rook/.verification/latest/summary.md) and [.verification/latest/failures.md](file:///home/bhargav/Documents/GitHub/rook/.verification/latest/failures.md):
- **Run ID:** `20261225_112144_1dd2b0d4` · **Profile:** `frontend` (partial subset) · **Commit:** `61b99b0d (dirty)` · **Timestamp:** `2026-12-25T05:51:44.584419+00:00`
- **Overall Result:** **FAILED**
  - `frontend-unit` (`cd frontend && pnpm test`): **FAILED (exit 124 — timed out after 300s)**.
  - Passing checks in that partial run (ESLint, `tsc --noEmit`, benchmark input tests, fixture CORS, Vite build, Storybook build) do **not** constitute a passing frontend or full verification run.
  - No backend, security, migration, or browser verification run is recorded as `latest`.

---

## 2. Track A — Workforce-Policy Inheritance & Owner Experience Design

> **Owner-facing principle:** *“Workers use business defaults unless an owner explicitly sets a different, effective-dated arrangement.”*

### 2.1 Domain Separation & Policy Ownership Model
Rook must keep seven concerns strictly separated — never conflate them into one “pay settings” blob:
1. **Base compensation / pay basis** (worker-owned; never inherited except optional UI default currency).
2. **Working-hours & overtime policy** (org default with eligible explicit worker override bundles).
3. **Organization entry / safety limits** (org-controlled only; cannot be weakened per worker).
4. **Approval rules** (org-controlled only).
5. **Project / trade / site rate overrides** (`pay_rate_rules` & `employee_assignments.cost_rate_override_minor`; cost layer, separate from base policy).
6. **Customer billing terms** (`contracts`, `contract_trade_rates`; separate commercial contract terms, including their own `standard_hours_per_day_milli` and `half_day_threshold_milli`).
7. **Pay-group scheduling / grouping** (`pay_groups`; descriptive cohort reference only, no policy cascade).

#### Override Bundles (Grouped — Not Free-Form Per-Field)
Define **two eligible grouped override bundles** for v1 so coupled invariants cannot drift into incoherent half-inherited rows:
- **`working_hours` bundle:** `{ standard_hours_per_day, standard_hours_per_week, overtime_calculation_mode, half_day_hours_threshold }`.
  - *Why grouped:* If an org changes from 5×8=40 (`daily`) to 6×8=48 (`weekly`), inheriting only `std_daily` while keeping a pinned `40` weekly produces silent unintended overtime; similarly `half_day_hours_threshold` must stay `<= standard_hours_per_day`.
  - *Legitimate differences allowed:* A 6-day workweek with `std_daily = 8`, `std_weekly = 40` is **valid with a warning requiring explanation** (NOT a hard error), because a 40h regular threshold with 6th-day overtime is a legitimate contract/policy pattern.
- **`overtime_rates` bundle:** `{ overtime_mode: 'multiplier' | 'fixed', overtime_multiplier, overtime_rate_minor, weekend_overtime_multiplier, sunday_multiplier }`.
  - *Why grouped & separate from `working_hours`:* An owner can keep business standard hours (e.g., 8/48) while granting one worker a contractual fixed OT hourly rate or custom multiplier, without pinning their hours threshold. Note: `weekend_overtime_multiplier` and `sunday_multiplier` payroll semantics require Decision D4 before exposing them as payroll promises.

#### Complete Field Matrix

| Field | Domain | Owner / Source | Inheritable or Org-Controlled | Override Eligible | Validation | Effective-Date Basis | Consumers | Read / Write Permission |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `pay_type`, `rate_minor`, `currency`, `components`, `lop_divisor` | Base compensation | `employee_compensation` | Worker-owned | Always worker | `rate_minor > 0`; valid ISO currency; `effective_from <= effective_to` | Org-local `YYYY-MM-DD` (compensation revision) | Timesheet costing, Payroll, Payslips, Exports | Read/Write: `owner`/`admin` only (never exposed to time-entry roles) |
| `work_week_schedule`, `week_start_day`, `work_days_of_week` | Workweek calendar | Org policy version | Org-controlled (v1) | **Deferred** (v2 if rotating crews require it) | ≥1 workday; `week_start_day ∈ {0, 6}` | Org-local `YYYY-MM-DD`, workweek-boundary rule (§2.3) | Week grid headers, rest-day flags, Leave counts, Payroll `period_workdays`, Contract monthly day count | Read: all back-office + portal own summary. Write: `owner`/`admin` |
| `standard_hours_per_day` | `working_hours` bundle | Org default → Worker bundle | **Inheritable** | **Yes** (`working_hours`) | `0 < v <= max_hours_per_day <= 24` | Org-local `YYYY-MM-DD` (workweek boundary) | WeekDialog, MyTimesheet, Monthly expected, OT split, Daily credit, Hourly conversion | Read: non-salary view for all permitted time-entry roles. Write: `owner`/`admin` |
| `standard_hours_per_week` | `working_hours` bundle | Org default → Worker bundle | **Inheritable** | **Yes** (`working_hours`) | `0 < v <= 168`; if `max_weekly > 0` then `v <= max_weekly`; warn if `v < work_days.len * std_daily` | Org-local `YYYY-MM-DD` (workweek boundary) | WeekDialog, MyTimesheet, Monthly expected, Weekly/Both OT split, Monthly hourly equiv | Read/Write: same as above |
| `overtime_calculation_mode` | `working_hours` bundle | Org default → Worker bundle | **Inheritable** | **Yes** (`working_hours`) | `daily` \| `weekly` \| `both` | Org-local `YYYY-MM-DD` (workweek boundary) | Timesheet preview & save OT split | Read/Write: same as above |
| `half_day_hours_threshold` | `working_hours` bundle | Org default → Worker bundle | **Inheritable** | **Yes** (`working_hours`) | `0 < v <= std_daily` | Org-local `YYYY-MM-DD` (workweek boundary) | Daily-wage payroll credit | Read/Write: same as above |
| `overtime_multiplier` | `overtime_rates` bundle | Org default → Worker bundle | **Inheritable** | **Yes** (`overtime_rates`) | `1.0 <= v <= 5.0` | Org-local `YYYY-MM-DD` | Timesheet costing, Payroll OT (when no fixed rate) | Read (rate multiplier): `owner`/`admin` (confirm if employee sees multiplier without salary; default omit). Write: `owner`/`admin` |
| `overtime_rate_minor` (fixed) | `overtime_rates` bundle | Worker bundle only | Worker-only option inside `overtime_rates` | **Yes** (`overtime_rates`) | `>= 0` (must match comp currency) | Org-local `YYYY-MM-DD` | Timesheet costing, Payroll OT | Read/Write: `owner`/`admin` only (restricted financial data) |
| `weekend_overtime_multiplier`, `sunday_multiplier` | `overtime_rates` bundle | Org default → Worker bundle | **Inheritable** | **Yes** (`overtime_rates`, pending D4) | `>= 1.0 && <= 5.0` (blank = none for `sunday_multiplier`) | Org-local `YYYY-MM-DD` | Track B repair determines exact costing/payroll scope (D4) | Read/Write: `owner`/`admin` |
| `max_hours_per_day`, `max_hours_per_week` | Org safety limits | Org policy version | **Org-controlled** | **No** | `0 < max_daily <= 24`; `0 <= max_weekly <= 168`; `>= org std` | Org-local `YYYY-MM-DD` (immediate or week boundary — see D5) | Timesheet save validation, MyTimesheet | Read: permitted time-entry roles. Write: `owner`/`admin` |
| `max_hours_enforcement`, `allow_rest_day_logging` | Org safety limits | Org policy version | **Org-controlled** | **No** | `hard_block` \| `admin_override`; boolean | Org-local `YYYY-MM-DD` | Timesheet save validation, MyTimesheet | Read: permitted time-entry roles. Write: `owner`/`admin` |
| `team_lead_approval`, `require_timesheet_approval_for_payroll` | Approval rules | Org policy version | **Org-controlled** | **No** | Boolean | Live / policy version at approval or calc | Portal team approval, Payroll override guard | Read: back-office / portal flags. Write: `owner`/`admin` |
| `pay_rate_rules`, `cost_rate_override_minor` | Project/trade/site cost override | Separate tables | Not inherited | Scoped override | Non-overlapping effective dates (Track B) | `work_date` | Timesheet costing, Payroll hourly | Existing: `member` can write `pay_rate_rules` (flagged D8) |
| `contract_trade_rates.*` | Customer billing | Contract tables | Not inherited | Contract commercial | Separate from employee policy | `work_date` | Timesheet `billable_amount_minor`, invoicing | Existing contract permissions |
| `pay_groups.*` | Scheduling/grouping | `pay_groups` table | Not inherited | Cohort label | Name/frequency only | None | Cohort reference only (unused hour fields deprecated in §2.5) | Existing: `member` can write (flagged D8) |

---

### 2.2 Explicit Policy Intent Model
Every bundle (`working_hours` and `overtime_rates`) on an effective-dated worker arrangement carries an explicit **intent state** — **never inferred by comparing numbers against today's org default**:

| State | Meaning | Storage Rule (conceptual — schema finalized in Slice A1) | Resolution Behavior |
| :--- | :--- | :--- | :--- |
| **`INHERIT_ORG`** | Explicitly tracks the organization's effective policy for the target `work_date`. | Worker row stores **no overriding policy values** for that bundle (null/absent override payload). | Always resolves against the effective org policy version on `work_date`. If org changes from 8/48 to 8/40 later, worker automatically receives 8/40 from the new effective date onward. |
| **`OVERRIDE`** | Explicitly sets owner-chosen, effective-dated worker values for that bundle. | Worker override record stores concrete bundle values + `effective_from` + optional `effective_to` + optional reason/note. | Resolves the pinned override values on dates within `[effective_from, effective_to]`. Org default changes do **not** overwrite it (only emit conflict warnings if an override exceeds a new org safety cap). |
| **`LEGACY_PINNED`** | Migrated pre-inheritance agreement whose original intent (default vs. intentional override) **cannot be proven**. | Retains the row's exact existing concrete values (`standard_hours_per_day`, `standard_hours_per_week`, `overtime_multiplier`, `overtime_rate_minor`, `sunday_multiplier`). | Resolves those exact pinned values (preserving 100% continuity). Marked *"Legacy — review basis"* in owner UI. **Never auto-converted to `INHERIT_ORG` or labeled an intentional override.** |

#### State Transitions (All Explicit, Audited)
- **Create new employee agreement:** Defaults to **`INHERIT_ORG`** for both `working_hours` and `overtime_rates`. Creating an `OVERRIDE` requires toggling *"Set worker-specific schedule/overtime"* and entering values (with optional reason note).
- **Revise salary / components / currency only (unrelated change):**
  - `INHERIT_ORG` → stays `INHERIT_ORG`.
  - `OVERRIDE` → **carries forward** active `OVERRIDE` bundle unchanged.
  - `LEGACY_PINNED` → **carries forward** exact `LEGACY_PINNED` values unchanged (does **not** silently reset to `8/40` or switch to `INHERIT_ORG`).
- **Owner switches `LEGACY_PINNED` → `INHERIT_ORG`:** Creates an effective-dated revision (or explicitly confirmed policy change) with `INHERIT_ORG`; old `LEGACY_PINNED` row closes on `effective_from - 1 day`. Emits audit event with before/after provenance.
- **Owner switches `LEGACY_PINNED` → `OVERRIDE`:** Confirms current (or edited) values are intentional with effective date; closes prior row on `effective_from - 1 day`.
- **Owner ends an `OVERRIDE` (sets `effective_to` or switches back to `INHERIT_ORG`):** For dates `> effective_to` (with no newer override covering them), resolution **automatically resumes `INHERIT_ORG`** using the effective org policy on that date.
- **Missing org policy or missing compensation record:** Returns an explicit **`MISSING_POLICY`** / **`DEFAULT_FALLBACK`** warning with clear source attribution — **never silently materializes a fresh persisted 40-hour override row**.

*Why state belongs per bundle (not per field):* Two small bundles (`working_hours` and `overtime_rates`) avoid partial-bundle incoherence (e.g., inheriting `std_daily = 10` while pinning `half_day = 4` or `std_weekly = 40`) while keeping owner copy simple (*"Business defaults"* vs. *"Worker-specific"*).

---

### 2.3 Effective-Dated Organization & Worker Policies

#### Date Model & Boundary Semantics
- **Calendar unit:** Organization-local `YYYY-MM-DD` (governed by `orgs.timezone`). Never UTC `date('now')` or browser timezone for effective-date comparisons.
- **Window semantics:** **Closed-inclusive** `[effective_from, effective_to]`, with `effective_to = NULL` meaning ongoing — matching existing Rook convention across `employee_compensation`, `pay_rate_rules`, `timesheets`, and `payroll_runs`.
- **Version identity:** Every org policy version receives a monotonic integer `policy_version_id` (plus sequential `version_number` per org for human-readable display, e.g., `Org policy v3`). Every worker compensation/override row retains its immutable `id` (and revision chain reference when superseded).
- **Overlaps & gaps:**
  - **Hard error** on creating/updating two active (non-archived, non-cancelled) org policy versions or two worker compensation/override revisions whose `[effective_from, effective_to]` overlap.
  - **Gaps:** For **org policy**, no gap is allowed after the initial version (every org with workforce enabled has an active version covering `>= earliest_effective_from`; dates before the earliest version return an explicit `PRE_POLICY_HISTORY` / legacy fallback state). For **worker overrides**, a gap naturally falls back to `INHERIT_ORG` (explicitly NOT an error). For **base compensation**, a gap produces a `MISSING_COMPENSATION` warning (not silent `8/40` override).
- **Stable selection & tie-breaking:** Do **not** apply a blanket `archived_at IS NULL` filter across every resolver. Distinguish four separate query intents: (1) **new agreement / active picker eligibility** (exclude `archived_at IS NOT NULL` and `CANCELLED`); (2) **historical work-date selection** (an agreement archived today with `effective_to` clamped to the archive date may still legitimately apply to past work dates — see existing contract test `archived_compensation_keeps_historical_pay_and_cannot_be_deleted` in [domain5_test.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/tests/domain5_test.rs#L2909-L2969)); (3) **stored snapshot explanation / replay** (always resolves the referenced row by ID regardless of `archived_at`); and (4) **cancellation vs. archival** (`CANCELLED` excludes unstarted/withdrawn future changes from resolution; `archived_at` hides retired records from current pickers without erasing past-date provenance). Future resolver repairs must formalize those lifecycle semantics before changing historical queries. Deterministic tie-breaking (`ORDER BY effective_from DESC, id DESC LIMIT 1`) applies to all date-range selectors.
- **Archive vs. Cancel semantics:**
  - **Scheduled future change (`effective_from > org_today`):** Cancel/withdraw sets status `CANCELLED` (excluded from resolution, retained for audit). Cannot silently disappear.
  - **Active/past version:** Never hard-deleted. Ending an active override sets `effective_to` (cannot truncate earlier than any locked/paid payroll boundary). Archiving a superseded legacy row must **not** erase it from historical provenance queries that reference its `id` (use `archived_at` for UI clutter hiding only when unreferenced by active dates).

#### Workweek-Boundary Rule (v1)
- **Working-hours policy (`working_hours` bundle & org `work_week_schedule` / `week_start_day` / `work_days_of_week`):** Changes must land on a **workweek boundary** (`effective_from` falls on `week_start_day`) for v1, **or** the user sees a clear validation error stating the two nearest valid boundary dates — **never silently snapped**.
- **Which calendar defines the boundary when `week_start_day` itself changes (e.g., Mon → Sun):**
  - The boundary is checked against the **currently active (prior) org policy's `week_start_day`** (closing the final prior week cleanly before opening the new week).
  - **Transition interval handling (Domain Decision D2 — blocked in v1):** Changing from Mon-start to Sun-start creates either a **6-day short week** (Mon–Sat, ending the day before the new Sunday start) or an **8-day long week**. Owner confirmation is **not** a substitute for a defined transition calculation rule. For v1, **block** `week_start_day` transitions that produce a short/long week with a clear explanation of the unsupported transition interval until transition-week overtime semantics are explicitly decided. Do **not** silently choose daily-only overtime, prorate thresholds, or snap effective dates.
- **Permitted effective-date changes vs. unsupported calculation combinations:**
  - *Permitted in v1:* Org `working_hours` changes aligned to the active `week_start_day` that do not change `week_start_day` or split an in-progress pay period; midweek compensation-only changes (rate/salary/allowances that do not alter the weekly OT threshold — existing `PARTIAL_PERIOD_PAY` warning remains until proration rules are decided separately).
  - *Blocked in v1 until decided:* `week_start_day` changes creating non-7-day transition weeks (**D2**); pay periods spanning >1 org policy version where calculation semantics across versions are undefined (**D3**).
- **Pay period spanning multiple policy versions (Domain Decision D3 — blocked in v1):**
  - *Hours/OT split:* Each week stays cleanly under one policy version under the v1 boundary rule when `week_start_day` is unchanged.
  - *Payroll `period_workdays`, `half_day_threshold`, and salaried OT basis across >1 org version inside one pay period:* **Do not** silently choose period-start, period-end, daily-only, or blended formulas — and do **not** treat an owner confirmation checkbox as a substitute for a defined calculation rule. For v1, block payroll calculation on a pay period spanning multiple org policy versions with a clear explanation naming the conflicting version boundary date(s) until **D3** is explicitly decided.
- **Earlier edits interacting with scheduled future overrides:**
  - If an owner edits/inserts an earlier org policy version or earlier worker revision whose window runs up to a scheduled future override (e.g., override scheduled for `2027-02-01`), **never silently modify or delete the scheduled future row**.
  - Reject if dates overlap; otherwise auto-show an impact notice: *"A future worker override starting 2027-02-01 remains scheduled and will take precedence from that date onward."* If an earlier org change lowers `max_hours_per_day` / `max_hours_per_week` below a scheduled future worker override, show a **blocking warning / conflict** requiring owner review of that scheduled override.
- **Backdating restrictions:**
  - Hard-block any org policy or worker `working_hours`/`overtime_rates`/compensation mutation whose effective range overlaps an `APPROVED` or `PAID` payroll run for affected workers. (Requires explicit adjustment/reversal workflow — see §5.)
  - For unbilled `APPROVED` / `CLIENT_SIGNED` / `DRAFT` timesheets not yet locked in payroll, warn with the exact count of affected entries and keep existing stored snapshots intact unless the user explicitly chooses a recalculation action.

---

### 2.4 Single Server-Owned Policy Resolution Contract
Do **not** build a generic expression/rules engine. Define one deterministic, date-parameterized Rust resolver function (shared by preview endpoints, timesheet save, `employee_portal`, and payroll) returning a strongly typed DTO.

#### Conceptual Resolved Shape (no final SQL/OpenAPI yet)
```
ResolvedWorkforcePolicy {
  org_id,
  employee_id,                 // nullable for org-only views
  as_of_date: "YYYY-MM-DD",    // org-local calendar date
  policy_token: string,        // deterministic opaque version stamp (org version id + comp/override id + updated_at hash)
  org_policy_version_id,       // nullable if legacy pre-version org
  org_policy_version_number,   // nullable
  compensation_id,             // OMITTED from non-salary / time-entry response!
  effective_window: { from, to },
  workweek: { schedule, week_start_day, work_days_of_week, source: "ORG_POLICY" | "LEGACY_FALLBACK" },
  safety_limits: { max_daily, max_weekly, max_enforcement, allow_rest_day_logging, source: "ORG_POLICY" },
  approvals: { team_lead_approval, require_timesheet_approval_for_payroll },
  working_hours: {
    standard_hours_per_day,
    standard_hours_per_week,
    overtime_calculation_mode,
    half_day_hours_threshold,
    source: "INHERIT_ORG" | "OVERRIDE" | "LEGACY_PINNED" | "MISSING_FALLBACK",
    source_id,                 // org_policy_version_id or override/comp ref (opaque for restricted roles)
    effective_from,
    effective_to
  },
  overtime_rates: {            // OMITTED (or rate_minor omitted) on non-salary role view!
    ...                        // multipliers/fixed rate only when caller has can_manage()
  },
  warnings: [                  // machine code + safe human text (no salary/rate leakage!)
    // e.g. LEGACY_POLICY_REVIEW, SCHEDULED_DAYS_EXCEED_WEEKLY_THRESHOLD,
    //      MISSING_COMPENSATION_POLICY, MIXED_POLICY_VERSIONS_IN_WEEK,
    //      OVERRIDE_EXCEEDS_ORG_CAP, FALLBACK_DEFAULT_USED
  ]
}
```

#### Non-Salary Explanation Shape (Privacy Boundary)
For `member`, `viewer`, and `employee` (portal `/me/profile` and timesheet preview), the endpoint returns **only**:
- `workweek`, `safety_limits`, `working_hours` (numbers + `source` label such as `"Business default"` / `"Worker schedule"` / `"Legacy schedule"` + `effective_window` + `policy_token` + safe `warnings`).
- **Explicitly excluded:** `rate_minor`, `salary`, `overtime_rate_minor`, `overtime_multiplier` (unless product explicitly approves showing OT multiplier to workers in D7), `components`, `pay_type`, financial `notes`, `compensation_id` financial metadata.

#### Preview, Save, Multi-Project Aggregation & Stale-Version Protocol
- **Preview request scope:** Add a read-only week/period preview call keyed by `(org_id, employee_id, start_date, end_date)` (and in-memory unsaved draft rows when previewing live OT split in `WeekDialog`), returning per-day/per-row `regular_hours`/`overtime_hours`, `policy_token`, `mixed_versions: bool`, and `warnings`.
- **Server-authoritative split calculation:** On `POST /timesheets`, `PUT /timesheets/{id}`, `POST /timesheets/week`, and `/me/timesheets/week`, the server **computes** `regular_hours`/`overtime_hours` from the authoritative resolved policy for each `work_date` (ignoring or validating client-supplied splits — client split may only be accepted if it matches server computation or under an explicit admin-only override with audit reason).
- **Multi-project weekly aggregation:** Aggregate all rows for `(employee_id, week_window)` in chronological order (then row order/id) so weekly regular hours are consumed once across all projects on that date and week.
- **Edited-row replacement semantics:** Inside the immediate write transaction (`save_timesheet` / `save_timesheet_week`), build `exclude_ids` from every row being updated or deleted in the request **before** summing existing DB hours/weekly regular hours, so old and new hours are **never** double-counted. Apply `archived_at IS NULL OR processed` consistently (fixes `weekly_totals_excluding` leak!).
- **Cache keys:** Include `(sessionKey, generation, orgId, "workforce-policy", employeeId, startDate, endDate)` in TanStack Query keys. Clear on org switch/logout per [frontend/AGENTS.md](file:///home/bhargav/Documents/GitHub/rook/frontend/AGENTS.md) rule 14. Invalidate on org policy save, compensation/override save/archive, and timesheet save.
- **Stale-version checking & recovery:**
  - Every `WeekDialog` / `CompensationDialog` captures `expected_policy_token` when loaded.
  - On submit, the server compares `expected_policy_token` against the live token inside the immediate write transaction.
  - If mismatched → return **`409 Conflict`** with structured payload `{ code: "POLICY_CHANGED", current_policy_token, changed_summary }` (no salary leakage!).
  - **UI recovery preserves all entered hours/fields** (never wipes the dialog form!), displays an `InlineAlert` showing what changed (*"Workweek hours changed from 48h to 40h (v3, effective 2026-12-28)"*), re-runs preview with the new policy, and asks the user to review and re-confirm save.

---

### 2.5 Pay Groups Clarification
- **Current role:** Pure grouping/reference tag (`employee_compensation.pay_group_id` → `pay_groups`). Neither `frequency` nor `standard_hours_per_day` / `standard_hours_per_week` is read anywhere in calculation, preview, portal, or exports.
- **v1 decision:** **Keep scheduling/grouping-only.** Do **not** build a 3rd policy inheritance tier (`org → pay_group → worker`).
- **Presentation & deprecation plan (non-destructive):**
  - Keep `pay_groups` table, existing rows, and `employee_compensation.pay_group_id` intact (zero data loss, zero broken foreign references).
  - In `PayGroupsManager` and `CompensationDialog`, change copy from implying active calculation (*"Shared pay frequencies and standard hours selectable on any compensation agreement"*) to accurate grouping copy (*"Payroll group label (for organization only — does not control working hours or overtime)"*).
  - Mark `pay_groups.standard_hours_per_day` and `standard_hours_per_week` visually as **Inactive / Legacy reference** in edit forms (read-only if unchanged on existing groups; omitted/hidden on new group creation). Do not drop SQL columns until a future contract phase confirms zero external callers.
  - Fix `CompensationDialog` option label from `"Default / none"` to `"No pay group"` so owners never confuse it with policy inheritance.

---

## 3. Historical Protection & Safe Legacy Migration

### 3.1 Historical Protection Matrix by Lifecycle

| Record / Artifact | Dynamic vs. Snapshotted Inputs | Edit / Recalc Allowed? | Authorization & Warnings | Audit Trail | Original Values Retained | Provenance Displayed |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Unsaved preview** | Dynamic (resolved for entered dates) | Yes | Role-scoped (no salary for non-admin) | None | N/A | Live `source` + `policy_version` + `as_of_date` |
| **Draft / Rejected / Submitted timesheet** | `hours` persisted; caps live; policy split resolved at write time & snapshotted (`policy_snapshot`) | Yes (edit/resubmit; `employee`: this/last week only) | `409` stale-policy review if open dialog outdated; warns if re-evaluating old snapshot | `timesheet.updated` (+ policy version id) | Old `meta_json.policy_snapshot` preserved until explicit re-save under new policy | Shows saved policy source/version; flags if current org policy differs |
| **Approved / Client-signed timesheet (unbilled, not in locked payroll)** | Billing snapshot refreshed on approve; `cost_*` & `policy_snapshot` preserved | Admin edit resets to `DRAFT` (clears approval & signature); non-admin blocked | `owner`/`admin` only; warning that approval & signature reset | `timesheet.approval_reset` (+ retain previous snapshot in audit payload before overwriting!) | Prior `rate_snapshot_json` & `policy_snapshot` copied into audit/history event before reset | Original snapshot preserved; warns if marked reset |
| **Locked or billed timesheet** | Fully snapshotted | **No** | Blocked (`403`) | Existing lock/invoice trail | All stored columns untouched | Original provenance only; if missing on legacy rows, display `"Not recorded (legacy entry)"` |
| **Existing rate/cost/policy snapshots** | Static | Never overwritten by migration or org settings edits | N/A | Immutable once locked/approved | Exact stored JSON & `*_minor` values | Label missing fields honestly — never synthesize retrospective source tags |
| **Draft / Calculated payroll** | Recalculates from effective-dated policy/comp/rate rules on **explicit** `Calculate` only (never on read/export/agreement edit) | Yes (`calculate`, `PUT`, `cancel`, `archive`) | Warns on policy change or mixed versions; invalidates payslips if `employee_ids` OR dates OR currency change | `payroll.run_calculated` + `policy_version_id` & `compensation_id` per payslip | Previous run totals/events retained in `events`; active draft replaced atomically | Displays exact version/agreement source used at calculation time |
| **Approved payroll** | Fully snapshotted (locks covered timesheets) | **No** (`calculate`/`PUT` blocked); `pay` or `cancel` only | `owner`/`admin`; approve checks both `timesheet_fingerprints` **and** `policy_token` changed since calculate! | `payroll.run_approved` | All payslip lines & snapshots frozen | Original provenance frozen |
| **Paid payroll** | Fully snapshotted + ledger postings | **No** (`reverse-payment` only if no payment was sent outside Rook) | `owner` only, requires `no_payment_sent: true` + reason | `payroll.run_paid`, `payroll.payment_reversed` | All original payslips + reversal ledger entries preserved | Original provenance frozen |
| **Reversed / Cancelled payroll** | Frozen | **No** (cancelled deletable only after archive; reversed retained) | `owner`/`admin` archive | Existing events | All retained | Original provenance frozen |
| **Payslips & CSV/WPS exports** | Reads persisted columns & snapshots only | Read-only (no recalculation on read/export!) | Existing masking (`owner`/`admin` for cost/PII/WPS) | Export audit event (`deliver_export`) | Exact persisted amounts | Existing CSV/WPS columns unchanged for compatibility; optional additive provenance column only in future opted-in version |

**Known gap explicitly identified (do not claim it exists):** Rook currently has **no post-payment payroll adjustment / off-cycle retro-pay workflow** when money was actually transferred outside Rook. `reverse_payroll_payment` only reverses *mistaken records where no transfer occurred* ([payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L2714-L2720)). If an owner discovers a paid-period policy error after real disbursement, the current gap must be documented honestly; off-cycle adjustment runs are out of scope for v1 and remain a future capability.

### 3.2 Source-Based Preservation Argument & Future Verification Strategy
- **Why history stays safe:** `LOCKED`/billed timesheets and `APPROVED`/`PAID`/`REVERSED` payroll runs have zero runtime reads of `orgs.meta_json` or `employee_compensation`. Under Track A, migration is purely additive and pins all existing agreements to `LEGACY_PINNED` with their exact stored values. Only *new* agreements (or explicit owner switches to `INHERIT_ORG`/`OVERRIDE`) participate in dynamic org-default resolution.
- **Future before/after test strategy (NOT executed in Stage 2):** Capture golden snapshot fixtures (exact `timesheets`, `rate_snapshot_json`, `payroll_runs`, `payslips`, CSV/WPS exports) before Track A cutover for: (1) legacy 40h worker in 48h org, (2) approved/paid payroll run, (3) hourly + monthly + daily workers, (4) billed locked timesheet. Re-run after migration + org default change (`48h -> 44h`) and assert byte-identical outputs on all historical records, plus confirm legacy salary-only revision preserves `40h` `LEGACY_PINNED`.

### 3.3 Safe Legacy Migration (Expand → Backfill → Dual-Read → Cutover → Optional Contract)
*(Design only — no migration SQL written or executed; latest existing migration is `93`.)*

1. **Expand (additive schema, migrations `94+`):**
   - Add effective-dated `org_workforce_policies` table (storing org-local `effective_from`, `effective_to`, `version_number`, `status`, typed workforce columns, `created_by`, `created_at`, `notes`, `meta_json`). Keep `orgs.meta_json` untouched for backward compatibility.
   - Add nullable additive policy-intent columns/fields on `employee_compensation` (e.g., `working_hours_basis` `'INHERIT_ORG' | 'OVERRIDE' | 'LEGACY_PINNED'`, `overtime_rates_basis`, nullable override columns or separate `employee_policy_overrides` reference) — **keeping** existing `standard_hours_per_day` / `standard_hours_per_week` columns intact during expand/dual-read.
   - Add nullable provenance references (`org_policy_version_id`, `policy_source`, `policy_token`) on `timesheets.meta_json` / `payslips.meta_json` (additive keys only).
2. **Compatibility with existing callers:** Old API payloads omitting policy-basis fields continue to work:
   - New `POST /compensations` from updated UI sends explicit `working_hours_basis: 'INHERIT_ORG'` (default).
   - Legacy callers omitting basis fields keep safe compatibility rules (see Slice A2 — never silently create a fake `40h` override when creating a new row; either inherit via opt-in API version or preserve existing row's `LEGACY_PINNED` on `PUT`).
3. **Idempotent bounded backfill (chunked by `org_id`, rerunnable):**
   - For every org with no `org_workforce_policies` row: seed **v1** from current `orgs.meta_json` (parsing strings/numbers identically to `policy_from_meta_json`, defaulting missing keys without inventing 40h if `work_days_of_week` implies 48h). Set `effective_from` to earliest recorded `timesheets.work_date` / `employees.joining_date` / `orgs.created_at` (org-local) — marked `source = 'backfill_from_org_meta'`.
   - For every existing `employee_compensation` row where `working_hours_basis IS NULL`: classify as **`LEGACY_PINNED`** (retaining exact stored `standard_hours_per_day`, `standard_hours_per_week`, `overtime_multiplier`, `overtime_rate_minor`, `sunday_multiplier`). **Zero `40 -> 48` conversions.**
   - **Never** touch `timesheets`, `payslips`, `payroll_runs`, `employee_ledger`, or existing `rate_snapshot_json` / `policy_snapshot`.
4. **Dry-run report contract (for developer execution later — no PII, no salary/rate values):**
   - Counts: `orgs_seeded`, `orgs_missing_explicit_hours_meta`, `compensations_marked_legacy_pinned`, `compensations_with_40h_in_non_40h_org` (IDs only, for owner review!).
   - Anomalies: `overlapping_compensation_windows` (employee_id + comp_ids only), `same_effective_from_duplicates`, `invalid_date_strings`, `std_hours_exceeding_org_max`, `unimplemented_pay_type_counts_by_type`, `malformed_payroll_employee_ids_json_run_ids`.
   - Zero employee names, emails, bank fields, salaries, rates, or notes in log output.
5. **Activation / cutover:** Feature-flagged read path (`use_versioned_workforce_policy`) validated in staging/local tests before enabling. Keep `orgs.meta_json` mirrored on org policy writes only during the dual-read window.
6. **Rollback / forward recovery:** Additive columns and new table mean rolling back the app binary simply resumes reading `orgs.meta_json` + concrete `employee_compensation` columns unchanged. No destructive `DROP` occurs in v1. If backfill discovers bad dates/overlaps, fix forward via explicit owner review — never auto-delete rows.
7. **Auditability:** Emit one summary event per org (`workforce_policy.backfill_completed`) containing counts and correlation ID only.

---

## 4. Owner-Facing Screen Designs (Existing Design System)

Uses existing components verified in [design-system/index.ts](file:///home/bhargav/Documents/GitHub/rook/frontend/src/design-system/index.ts) and layouts (`SettingsShell`, `SettingsCard`, `SettingsFormActions`, `FormSection`, `InlineAlert`, `Badge`, `StatusBadge`, `Button`, `ButtonGroup`, `DataTable`, `DetailGrid`, `DetailPanel`, `Dialog`, `RHFField`, `RHFSelect`, `RHFCheckbox`, `RHFTextarea`, `DateField`, `DateText`, `MoneyText`, `CurrencyAmount`, `Tabs`, `FormErrorSummary`, `UnsavedChangesGuard`, `LoadingState`, `ErrorState`). All routes preserve `min-h-*` padding (no fixed heights), standard Tailwind/token spacing, logical layout properties for RTL, `dir="ltr"` via `MoneyText`/`CurrencyAmount` for money/codes, and `>=48px` coarse-pointer targets.

### 4.1 Business Defaults — Settings → Timesheets & Payroll (`settings/workforce`)
- **Top summary (`InlineAlert` tone `info`):** *"Business defaults apply to all workers using Business defaults. Workers with explicit overrides or legacy pinned agreements keep their own hours until updated."*
- **Current policy card (`SettingsCard`):** Shows active version badge (e.g., `Version 3 · Active since 28 Dec 2026`), workweek (`Mon–Sat · Starts Mon`), standard hours (`8h/day · 48h/wk · Daily OT`), safety limits (`Max 12h/day · 60h/wk · Strict block`), approval rules. *No expensive full-table worker count decoration on initial render;* link *"View scheduled & past versions"* to an embedded `DataTable` listing effective windows and status badges (`Active`, `Scheduled`, `Superseded`).
- **Schedule policy change flow (inside `FormDialog` / section):**
  - Explicit **Effective from** `DateField` (org-local `YYYY-MM-DD`), validating workweek boundary (shows nearest valid boundary dates as helper links; never silently snaps!).
  - If `week_start_day` changes into a non-7-day transition week: **blocks** saving with a clear explanation of the unsupported transition interval (owner confirmation cannot substitute for a defined calculation rule until **D2** is settled).
  - Shows affected-cap conflict warning if existing scheduled worker overrides exceed a proposed lower `max_hours_per_day`/`max_hours_per_week`.
  - **Roles:** `owner`/`admin` can edit; `member`/`viewer` see read-only policy (`fieldset disabled`) — keeping `allowed` aligned with current registry access unless restricted later.
  - **States:** Loading skeleton, load error with retry, empty scheduled-changes hint, validation summary (`FormErrorSummary`), `UnsavedChangesGuard`.

### 4.2 Employee Pay Agreement (`CompensationDialog` & `CompensationPanel`)
- **No critical hours fields buried under `<details>More options</details>`:** Move **Working hours & overtime** into its own top-level `FormSection` right below **Pay**!
- **Pay section:** Explicit **Pay basis** (`pay_type`) with honest unit label (`per month`, `per hour`, `per day`, `per year`) and **Track B safeguard banner** on unimplemented/partial modes (never promise unsupported proration).
- **Working hours & overtime section:**
  - Explicit radio/segmented choice (`ButtonGroup`):
    - **Use business defaults** (`INHERIT_ORG`) — displays read-only resolved preview: *"Currently 8h/day, 48h/week, Daily OT (Org v3, effective 28 Dec 2026). Updates automatically when business defaults change."*
    - **Set worker-specific hours** (`OVERRIDE`) — reveals `standard_hours_per_day`, `standard_hours_per_week`, `overtime_calculation_mode`, `half_day_hours_threshold`, optional reason note, and side-by-side **Business vs. Worker comparison** line (e.g., `Business: 8h/day · 48h/wk → Worker: 8h/day · 40h/wk · -8h/wk`).
    - When editing a **`LEGACY_PINNED`** row: shows amber `InlineAlert` (*"Legacy agreement: 8h/day, 40h/week was saved before business-default tracking. Keeping these hours preserves past behavior. Choose 'Use business defaults' only if you want this worker to follow 8h/day, 48h/week going forward."*). Unrelated salary edits keep **`LEGACY_PINNED`** selected by default!
  - Separate toggle for **Overtime rate**: *Use business default multiplier* (`INHERIT_ORG`) vs. *Set custom multiplier or fixed rate* (`OVERRIDE`) vs. *Legacy pinned*.
  - If `work_days.len * std_daily > std_weekly` (e.g., 6 × 8 = 48 vs. 40): inline amber warning (*"40h/week is below 48h scheduled (6 days × 8h). Hours above 40h will count as overtime. Add a brief note explaining this contractual threshold."*) — allows save after confirmation, NOT a hard block.
- **More options (non-policy only):** `Pay group` dropdown labeled `"No pay group"` (with helper copy: *"Grouping label only — does not control hours or overtime"*), `Agreement status`.
- **Add revision (new row from existing):** Offers *"Revise compensation (carry forward current policy)"* pre-filling the current agreement's intent & policy bundle instead of wiping to hardcoded `8`/`40`!
- **States:** Responsive single-column grid `<768px`, two-column `md:grid-cols-2`, keyboard tab order across `ButtonGroup`, RTL-safe `MoneyText`, loading/error state for org policy fetch (blocks save rather than silently falling back to `8`/`40`!).

### 4.3 Timesheets (`WeekDialog` & `MyTimesheetPage`)
- **Footer / summary strip:** Displays exact resolved split (`40h regular + 8h overtime`), `Badge` with source (`Business default · v3` or `Worker schedule · since 1 Jan` or `Legacy schedule`), and applicable `as_of_date` window.
- **Mixed-version week banner:** When an entered week crosses a transition boundary or contains rows previously saved under an older snapshot, shows an `InlineAlert` explaining which dates use which version — never silently re-splits locked/approved rows.
- **Stale-preview recovery (`409 POLICY_CHANGED`):** Preserves **every typed cell and note**, surfaces an inline alert summarizing the updated hours/mode, refreshes the preview read-only, and enables explicit **Review & Save** confirmation.
- **Restricted-role view (`member` / `viewer` / `employee`):** Shows the **exact same working-hours policy & split** the server enforces, sourced from the non-salary explanation DTO — **zero salary, rate, component, or financial note exposure**.

### 4.4 Payroll (`RunPage`, `PayslipPage`, Exports)
- **Pay run details (`DetailGrid`):** Adds `Org policy version(s)` and flag if multiple versions fell within the period.
- **Payslip Audit Trace tab (`PayslipPage`):** Displays persisted `policy_source`, `org_policy_version_number`, `compensation_id` (reference), `standard_hours_per_day`, `standard_hours_per_week`, `overtime_calculation_mode` from `payslips.meta_json` — or honestly displays `"Policy source not recorded (legacy run)"` when absent. PDF continues excluding internal audit trace.
- **Recalculation boundary:** Clear helper text that `Calculate` uses the effective-dated policy & agreement for the pay period and **never** runs automatically on page view or agreement save.
- **Exports:** Existing CSV/WPS column structure remains 100% backward-compatible.

---

## 5. Track B — Evidence-Backed Correctness-Repair Backlog

Each defect is tracked independently — **no single monolithic “payroll fix” slice**.

### 5.1 Individual Defect Register

| ID | Defect & Exact Source Path | Status | Minimal Reproducible Fixture (to write later) | Current vs. Expected | Affected Records / Ops | Severity | Smallest Proposed Repair | Historical Compat | Track A Dep | Focused Acceptance |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **B1** | **Unimplemented pay modes fall into wrong branches** ([payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L1522-L1878), [timesheets.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/timesheets.rs#L1311-L1372)) | Confirmed + Domain decision (D6) | Worker with `monthly_timesheet_hours`, `rate_minor = 1000000`, 0h approved timesheet | Current: pays full `1000000` in payroll; TS costing treats `1000000` as hourly rate. Expected: block misleading **new** configuration, preserve existing records, and put new/draft calculations that would hit an unsupported fallback into a **blocking review state** | Compensation creation, TS costing, Payroll calc | **Critical** | Safeguard first: reject new creation/selection of unimplemented modes; preserve existing agreements & approved/paid history untouched; place draft payroll calculations hitting an unsupported mode into a **blocking review state** (warning alone must not imply the fallback formula is supported). Do NOT silently map or rewrite `pay_type` | Existing approved/paid results remain completely intact; draft calculations block instead of silently miscalculating | Independent (precede A) | New unimplemented mode rejected; existing rows stay readable; draft calc blocks with clear message; approved/paid untouched |
| **B2** | **Daily-mode preview applies weekly regular-hours cap** ([timesheets/model.ts](file:///home/bhargav/Documents/GitHub/rook/frontend/src/features/timesheets/model.ts#L536-L590)) | Confirmed | Org `mon_sat`, `std_daily=8, std_weekly=40`, `overtime_mode='daily'`, 6×8h logged | Current: `40h reg + 8h OT`. Expected: **`48h reg + 0h OT`** in `daily` mode (unless rest day; rest-day rule verified per D2/D4) | WeekDialog preview & saved payload | **High** | Remove `s.weekly` clamping from `daily` branch in `previewWeek()` and `weekOperations()`; match backend `resolve_timesheet_rates_with_policy` (`daily` = daily only, `weekly` = weekly only, `both` = stricter) | Saved rows unchanged; new/edited previews match policy | Shares logic with A3 resolver | Unit test matrix for `daily`, `weekly`, `both` × `40h`/`48h` |
| **B3** | **Backend trusts client `regular_hours`/`overtime_hours` verbatim** ([timesheets.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/timesheets.rs#L2243-L2270)) | Confirmed | `POST /timesheets` with `total_hours=8, regular_hours=0, overtime_hours=8` on normal workday | Current: saves `0/8` verbatim. Expected: server computes split from resolved policy (or rejects mismatch) | All timesheet writes | **High** | Server computes split inside `prepare_timesheet_save_with_policy` from active policy/week aggregation; reject arbitrary client mismatch (unless future explicit override exists) | Existing rows untouched; only new/edited saves affected | Requires Track A resolver (A3) | Mismatched client split cannot override server policy; `reg + ot == total` invariant enforced |
| **B4** | **`prepare_timesheet_save_with_policy` drops `sunday_multiplier` & `weekend_ot_multiplier` from persisted cost** ([timesheets.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/timesheets.rs#L1388-L1404), [timesheets.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/timesheets.rs#L2352-L2355)) | Confirmed + Domain decision (D4) | Worker with `sunday_multiplier = 2.0`, 8h Sunday entry | Current: `resolve_timesheet_rates_with_policy` applies 2×, then line 2352 recomputes 1× and overwrites `cost_amount_minor`. Expected: preserve resolved factor when no assignment/manual override replaces it | Timesheet `cost_amount_minor`, project profitability | **High** | Reuse `rates.cost_amount_minor` (converted to integer milli math) instead of overwriting unless assignment/manual cost override applies; document payroll `sunday_multiplier` gap under D4 | Existing locked/saved rows untouched; new/edited saves only | Independent (costing); D4 gates payroll | Sunday 8h entry saves 2× cost; manual override still takes precedence |
| **B5** | **String `lop_divisor` silently ignored** ([payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L1847-L1850)) | Confirmed | `monthly_with_lop`, `meta_json.lop_divisor = "30"`, 2 unpaid leave days in 22-workday month | Current: divides by `22` (ignores `"30"`). Expected: divides by `30` (keep `"period_workdays"` / invalid falling back to `period_workdays`) | `monthly_with_lop` draft/recalculated payroll | **High** | Parse both JSON number and numeric string (reuse `meta_f64` helper) and normalize `"period_workdays"` explicitly | Paid/approved runs untouched; draft recalc changes outcome (owner review notice) | Independent (precede A) | `"30"` → `/30`; `26` → `/26`; `"period_workdays"` → `/period_workdays` |
| **B6** | **Payroll hourly calculation drops `location`** ([payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L1545)) | Confirmed | Worker with active `SITE_OVERRIDE` rule for `"Site A"` and timesheet `location="Site A"` | Current: TS costing uses site rate; payroll passes `None` and ignores site rule. Expected: pass `t.get("location").and_then(Value::as_str)` | Hourly payroll runs with site overrides | **High** | Pass timesheet's persisted `location` into `resolve_worker_rate` in `calculate_payroll_run` (verify empty string handled identically to `None`) | Paid/approved runs untouched; draft recalc matches TS costing | Independent (precede A) | Hourly site-override rule matches between timesheet cost & payroll line item |
| **B7** | **Numeric-string inconsistency (`standards()` vs `workforcePatch()` vs `meta_f64`)** ([timesheets/model.ts](file:///home/bhargav/Documents/GitHub/rook/frontend/src/features/timesheets/model.ts#L168-L222), [schemas.ts](file:///home/bhargav/Documents/GitHub/rook/frontend/src/features/settings/schemas.ts#L707-L716)) | Confirmed | `orgs.meta_json` with `"standard_hours_per_week": "48"` | Current: FE `standards()` returns `40`; BE `meta_f64()` returns `48`. Expected: both parse finite numbers and numeric strings identically; `workforcePatch()` writes numbers for multipliers too | Settings save, FE preview | **Medium** | Switch `std_daily`/`std_weekly` in `standards()` to `numericOrString()`; serialize multipliers as numbers in `workforcePatch()` | Zero history impact | Independent (precede A) | `"48"` and `48` produce identical FE/BE values; invalid strings fall back safely with warning |
| **B8** | **Overlapping agreements & inconsistent `archived_at` / tie-break selectors** ([employees.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/employees.rs#L1920-L2133), [employees.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/employees.rs#L1897), [payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L1182), [employee_portal.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/routes/employee_portal.rs#L226), [timesheets.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/timesheets.rs#L1028), [timesheets.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/timesheets.rs#L1767)) | Confirmed + Lifecycle semantics decision | Two overlapping `employee_compensation` rows; archived agreement covering a past date (protected by [domain5_test.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/tests/domain5_test.rs#L2909-L2969)); archived draft timesheet | Current: BE allows overlaps; `calculate_payroll_run` lacks `id DESC`; `weekly_totals_excluding` counts archived drafts; archive vs. cancel semantics differ across readers. Expected: hard error on new overlaps; **explicitly distinguish** new-agreement eligibility, historical work-date selection, stored snapshot replay, and cancellation vs. archival before altering any `archived_at` filter; consistent `effective_from DESC, id DESC` | Comp CRUD, rate lookup, weekly caps, payroll | **High** | First document lifecycle rules per query intent (do **not** add a blanket `archived_at IS NULL` that breaks past-date provenance); add overlap validation on `save_compensation` (see D9), add deterministic `id DESC` tie-break, and exclude archived unapproved drafts from `weekly_totals_excluding` | Existing overlapping legacy rows remain readable (reported in dry-run); archived historical agreements remain valid for past work dates per existing contract | Precedes / foundation for A | Overlapping `POST` rejected `409`; archived past-date provenance retained; withdrawn/cancelled excluded; deterministic tie-break |
| **B9** | **Organization timezone ignored (`org_today()` returns UTC)** ([context.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/customer_accounts/context.rs#L3-L15), multiple UTC `date('now')` / `Utc::now()` & browser `localCalendarDate()`) | Confirmed + Platform decision (D1) | Org `Asia/Kolkata`, `2026-12-25T20:00Z` (`2026-12-26` local) | Current: BE uses `2026-12-25`; browser in US uses `2026-12-25`; IST browser uses `2026-12-26`. Expected: all workforce date defaults & `effective_from` checks use org-local `YYYY-MM-DD` | Compensation active lookup, portal editable weeks, archive `effective_to`, default `paid_date`, FE forms | **Medium-High** | Implement real `org_today(db, org_id)` using `orgs.timezone` (once D1 picks timezone library); replace workforce `Utc::now()`/`date('now')` calls and switch FE defaults to `today(organization)` | Does not rewrite stored dates; affects "today" comparisons forward | Needed for Track A effective-date accuracy | Midnight rollover test across UTC vs. `Asia/Kolkata` and `America/New_York` |
| **B10** | **`employee_ids_json` omission, empty array, malformed JSON, and missing `changed_inputs` invalidation** ([payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L898-L967), [payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L1141-L1145)) | Confirmed | (a) `PUT` draft run omitting `employee_ids`; (b) malformed `employee_ids_json = "{bad"`; (c) changing `employee_ids` on `CALCULATED` run | Current: (a) silently widens to ALL; (b) silently widens to ALL; (c) leaves old payslips approvable. Expected: (a) preserve existing scope on omission (explicit `null` widens); (b) fail closed `409`/`500`; (c) invalidate payslips/totals to `DRAFT` | Draft/Calculated payroll runs | **Critical** | Use tri-state field presence (`omitted` vs `null` vs `array`), reject `[]`/non-positive IDs, fail closed on corrupt JSON, include `employee_ids` in `changed_inputs` | Prevents accidental mass payroll widening; existing valid runs unaffected | Independent (precede A) | Omitted preserves; `null` resets; `[]` → `400`; corrupt JSON fails closed; scope change clears payslips |
| **B11** | **Divergent overtime-rate conversion bases (`160` vs `std_week*52/12` vs `max(workdays*std_daily, 160)`)** ([employees/model.ts](file:///home/bhargav/Documents/GitHub/rook/frontend/src/features/employees/model.ts#L552-L558), [timesheets.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/timesheets.rs#L1320-L1344), [payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L1716-L1717)) | Confirmed + Domain decision (D5) | Monthly worker `160000`, `std_week=48`, 26 workdays × 8h = 208h | Current: FE preview `/160` (`1000`), TS costing `/208` (`769`), Payroll `/208` (`769`) — and in a 20-day Feb month Payroll clamps to `/160` (`1000`). Expected: one canonical divisor across FE/TS/Payroll | Monthly/annual OT rate preview, TS costing, payroll OT | **Medium** | Decide canonical formula (D5: e.g., `std_week * 52 / 12` vs `period_workdays * std_daily`) and share via resolver/backend helper | Approved/paid runs untouched; draft recalc may shift OT cents | Pair with Track A resolver | FE preview, TS costing, and Payroll compute identical base hourly OT rate |
| **B12** | **`daily` payroll ignores `daily_method`, custom thresholds, OT, and org `half_day_threshold` (when `comp` exists)** ([payroll.rs](file:///home/bhargav/Documents/GitHub/rook/rust_api/src/db/payroll.rs#L1637-L1676)) | Confirmed + Domain decision (D6) | Daily worker with `PROPORTIONAL`, `daily_full_threshold=10`, or 2h OT | Current: always threshold `std_day/2`, no OT, ignores org `half_day_threshold`. Expected: match agreed domain rules (D6) | Daily-wage payroll runs | **Medium** | Separate slice after D6: honor `working_hours.half_day_hours_threshold` immediately in Track A; implement `PROPORTIONAL`/custom thresholds/OT only once D6 defines them, and temporarily disable/label unimplemented options in UI | Existing paid runs untouched | `half_day` joins Track A; rest separate | Unit tests per chosen `daily` method |

### 5.2 Pay-Mode Classification & Temporary Safeguards

| `pay_type` | Classification | Safe Temporary Action (Track B Slice B1 — no formula change!) | Future Implementation Note |
| :--- | :--- | :--- | :--- |
| `monthly_salary` | **Fully supported** (OT divisor divergence tracked in B11) | Keep active; fix B11 once D5 decided | None beyond B11 |
| `hourly` | **Fully supported** (missing `location` tracked in B6) | Keep active; fix B6 | None beyond B6 |
| `monthly_with_lop` | **Partially supported** (string `lop_divisor` bug B5) | Keep active; fix B5 | Consider normalizing `lop_divisor` representation |
| `annual_salary` | **Partially supported** (OT divisor divergence B11) | Keep active; fix B11 | None beyond B11 |
| `daily` | **Partially supported** (ignores `daily_method`, custom thresholds, OT — B12) | Keep active; hide/disable `PROPORTIONAL` & custom threshold inputs (preserving stored values on existing rows!), note *"Threshold mode only; no OT in payroll"* | Implement in separate slice after D6 |
| `monthly_timesheet_hours` | **UI-promised behavior missing** (pays full fixed monthly; TS costing treats as hourly!) | **Block new selection** in UI & API; preserve existing agreements & approved/paid records; place **new/draft payroll calculations** hitting this mode into a **blocking review state** (warning alone must not imply the fixed-monthly fallback is supported); **never rewrite `pay_type`** | Implement real proration formula separately with D6 |
| `monthly_hourly_prorated` | **Supported alias** of `monthly_timesheet_hours` (both unimplemented!) | Same safeguard as above (block new selection + blocking review state for draft calculations); do not merge/rename stored value yet | Share single future implementation with `monthly_timesheet_hours` |
| `shift` | **UI-promised behavior missing** (pays fixed monthly; ignores shift count & `night_shift_rate`) | Block new selection; preserve existing agreements & approved/paid records; **blocking review state** on new/draft calculations (do not rely on warning alone) | Separate future slice |
| `piece_rate` | **UI-promised behavior missing** (pays fixed monthly + computes OT!) | Block new selection; preserve existing agreements & approved/paid records; **blocking review state** on new/draft calculations | Separate future slice |
| `project_fixed` | **UI-promised behavior missing** (pays every period, ignores `effective_to`, computes OT!) | Block new selection; preserve existing agreements & approved/paid records; **blocking review state** on new/draft calculations | Separate future slice |
| `commission` | **Domain semantics unresolved** (`%` applies to base pay, not sales; pays OT) | Keep visible only with explicit helper copy (*"Percentage components apply to base pay, not sales revenue"*) | Define sales-commission linkage separately if needed |
| `hybrid` | **Domain semantics unresolved** (behaves identically to fixed monthly + components + OT) | Keep readable with honest description matching actual formula | Define separately if distinct behavior required |

**Strict non-goals:** Do **not** silently map unsupported modes to `monthly_salary`, hide existing records, rewrite stored `pay_type`, enable new formulas retroactively, or change calculations purely from UI label edits.

### 5.3 Separation of Repairs from Migration Effects

*(Do not assume parsing, selector, multiplier, or scope repairs cannot alter draft or new calculation outcomes — every category states its exact activation boundary.)*

| Category | Repairs | Activation Point | New Writes vs. Explicit Draft Recalc | Existing Saved / Approved / Paid Records | Original Outputs & Provenance | Review Messaging When Draft Result May Change |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Input & lifecycle safety guards** | **B10** (`employee_ids_json` tri-state, strict validation, fail-closed decode, `changed_inputs` invalidation, `CANCELLED` edit/calc guard) | Immediately on deploy | Applies to new `POST`/`PUT` and explicit `Calculate`/`Approve` calls; malformed stored rows fail closed without repairing silently | Approved, paid, reversed, cancelled runs untouched; valid drafts preserve results unless scope actually changes | Existing snapshots & events preserved; `payroll.run_updated` records scope-change flag | Clear error on empty/malformed/foreign IDs; existing invalidation resets changed `CALCULATED` run to `DRAFT` |
| **Unsupported-mode safeguards** | **B1** (reject new unimplemented modes; blocking review state for draft calculations using them) | Immediately on deploy | Blocks new agreement selection and blocks draft calculation hitting unsupported fallback | Existing agreements readable (no `pay_type` rewrite); approved/paid runs untouched | Historical payslips & provenance unchanged | Explicit blocking message naming the unsupported pay basis (never a passive warning implying fallback is valid) |
| **Parsing & selector repairs** | **B7** (numeric-string parsing in `standards()`/`workforcePatch()`), **B8** (overlap rejection, lifecycle-scoped selection, deterministic `id DESC`, `weekly_totals_excluding` archive filter) | Immediately on deploy (**can change preview/draft outcomes** where string hours, ties, or archived drafts previously altered results!) | New previews/writes and explicit draft recalculations pick up consistent parsing and selection | Already saved timesheets and approved/paid payroll remain untouched; archived historical agreements continue serving past-date queries until lifecycle rules finalize | Original snapshots untouched; audit any newly rejected overlap | Surface notice on preview/recalc when a legacy string value, tie-break, or excluded archived draft changes computed totals |
| **Costing & payroll formula repairs** | **B4** (`sunday_multiplier` / `weekend_ot_multiplier` costing preservation), **B5** (string `lop_divisor`), **B6** (hourly `location` rule), **B11** (canonical OT divisor), **B12** (`daily` rules) | Per-slice deploy after required decisions (D4/D5/D6) | Applies **only** to newly saved/edited timesheets and **explicitly recalculated** draft payroll runs (never via ordinary reads, exports, or agreement edits) | Approved/paid/locked/billed records untouched | Original stored `cost_*`, `rate_snapshot_json`, and payslips remain immutable | Show `"Calculation rule updated"` review notice on draft recalculation where amounts may differ from prior draft |
| **Resolver-dependent repairs** | **B2** (`daily` mode preview parity), **B3** (server-authoritative OT split), **B9** (org-local `YYYY-MM-DD` date basis across resolver/UI) | Activated with Track A resolver (`policy_token` + preview endpoint) | Applies to new previews/writes and explicit draft recalculations after feature flag cutover | Existing saved timesheet splits and approved/paid payroll untouched | Original `policy_snapshot` preserved; new rows record `org_policy_version_id` | Preview shows active source/version; `409 POLICY_CHANGED` preserves typed inputs and prompts review |

---

## 6. Shared Dependencies & Unresolved Essential Decisions

| ID | Decision Needed | Options | Recommendation | Blocks |
| :--- | :--- | :--- | :--- | :--- |
| **D1** | **Backend IANA timezone strategy** (`rust_api/Cargo.toml` has no tz crate) | (A) Approve adding `chrono-tz` (or `jiff`); (B) Store validated fixed UTC offset (fails DST zones) | **(A)** Approve single lightweight crate (`chrono-tz`) for real IANA handling in `org_today()` | B9, A1, A3 |
| **D2** | **`week_start_day` transition week OT handling** (e.g., Mon→Sun 6-day final week) | (A) Block non-7-day `week_start_day` transitions in v1 until OT rules are explicitly defined; (B) Define prorated weekly OT threshold; (C) Define daily-only OT for transition week | **(A) Block in v1 with clear explanation** — owner confirmation is not a substitute for defined arithmetic | A1, A3, A5 |
| **D3** | **Pay period spanning >1 org policy version** (monthly run with mid-month week-boundary change) | (A) Block payroll calculation on multi-version pay periods in v1 until cross-version rules are decided; (B) Define per-date workdays/daily credit + explicit monthly OT basis rule | **(A) Block in v1 with clear boundary-date explanation** — do not silently choose period-end or blended formulas | A3, A6 |
| **D4** | **`sunday_multiplier` & `weekend_ot_multiplier` semantics in payroll** | (A) Apply in timesheet costing only (fix B4 overwrite) and explicitly document payroll exclusion; (B) Extend payroll calculation to apply multipliers for hourly/daily/salaried | Confirm intended business contract before touching payroll math; fix B4 costing overwrite independently | B4 (payroll part), A1 |
| **D5** | **Canonical OT hourly divisor for monthly/annual salary (B11)** | (A) `std_week * 52 / 12` (annualized constant, matches TS costing); (B) `period_workdays * std_daily` (exact month calendar, no `max(160)` clamp); (C) fixed `160` | **(A)** `std_week * 52 / 12` (stable month-to-month, matches TS costing & FE annual formula) — confirm for target markets | B11, A3 |
| **D6** | **Unimplemented pay modes & `daily` mode rules** | (A) Ship B1 safeguards now, defer implementing `monthly_timesheet_hours`, `shift`, `piece_rate`, `project_fixed`, and `daily` `PROPORTIONAL` until requested; (B) Implement selected modes first | **(A)** Prevent misleading configs now without turning this into a payroll-engine rewrite | B1 (future), B12 |
| **D7** | **Non-salary visibility of `overtime_multiplier` (not `rate_minor`)** | (A) Omit all rate multipliers from non-admin views (strict); (B) Expose `overtime_multiplier` only (no monetary rates) to `employee`/`member` | **(A)** Omit multipliers for v1 unless portal workers specifically need them | A3, A7 |
| **D8** | **`member` write access to `pay_rate_rules`, `pay_groups`, and draft payroll** | (A) Restrict `pay_rate_rules`/`pay_groups` writes (and optionally draft payroll calc) to `owner`/`admin`; (B) Keep existing access | **Flagged for explicit product decision — do not silently change authorization** | Separate security follow-up |
| **D9** | **When creating a new revision (`POST /compensations`) with overlapping open prior row** | (A) Hard-error `409` requiring owner to set `effective_to` first; (B) Offer explicit UI option *"End previous open agreement on <date - 1>"* executed atomically | **(B)** Explicit opt-in checkbox inside atomic transaction (never silent mutation on bare API `POST`) | B8, A5 |

---

## 7. Small Dependency-Ordered Implementation Roadmap

Every slice has one outcome, explicit exclusions, and focused tests.

| Slice | Track | One Outcome | Main Files / Tables | Dependencies | Rollout / Exclusions | Focused Tests & `scripts/verify.sh` Profiles |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **B10** | B | Fail-closed `employee_ids_json` preservation, validation, `CANCELLED` lifecycle guard, & invalidation | `rust_api/src/db/payroll.rs`, `frontend/src/features/payroll/model.ts`, `run-page.tsx`, `run-dialogs.tsx` *(minimal corrupt-scope display)* | None | Excludes policy changes | Omitted preserves, `null` resets, `[]`/bad/foreign rejects, reordered set no-ops, corrupt JSON fails closed, scope edit clears payslips, `CANCELLED`/`APPROVED`/`PAID`/`REVERSED` protected. (`quick`, `backend`, `security`, `frontend`) |
| **B1** | B | Safeguards for unimplemented pay modes + blocking draft calc review state | `employees/model.ts`, `compensation-panel.tsx`, `payroll.rs`, `employees.rs` | None | Excludes implementing formulas or rewriting existing rows | New unimplemented mode blocked; existing rows readable; draft calc blocks (not warning-only); approved/paid untouched. (`quick`, `backend`, `frontend`) |
| **B7** | B | Consistent numeric & numeric-string parsing | `timesheets/model.ts`, `settings/schemas.ts` | None | Excludes schema changes | `"48"` and `48` match FE/BE (note: may shift previews where string hours previously fell back to default). (`quick`, `frontend`) |
| **B8** | B | Document lifecycle semantics, non-overlapping comp dates, deterministic tie-break, & `weekly_totals_excluding` archive filter | `employees.rs`, `payroll.rs`, `timesheets.rs`, `employee_portal.rs` | D9 | Existing overlaps readable; **do not** blindly drop archived past-date agreements | Overlap `409`; past-date archived comp provenance retained; cancelled excluded; deterministic `id DESC`. (`quick`, `backend`) |
| **B5** | B | Parse string `lop_divisor` values | `payroll.rs` | None | New/recalculated drafts only | `"30"`, `"26"`, `22`, `"period_workdays"`. (`quick`, `backend`) |
| **B6** | B | Pass timesheet `location` to payroll hourly rate lookup | `payroll.rs` | B8 | New/recalculated drafts only | Site rule matches TS cost & payroll. (`quick`, `backend`) |
| **B4** | B | Stop overwriting `sunday_multiplier` / `weekend_ot_multiplier` cost | `timesheets.rs` | None | Costing only (payroll per D4) | Sunday 2× persists; manual override wins. (`quick`, `backend`) |
| **B9** | B | Real org-local `org_today()` using `orgs.timezone` | `Cargo.toml`, `customer_accounts/context.rs`, `employees.rs`, `payroll.rs`, `employee_portal.rs`, `dates.ts` callers | **D1** | No stored date rewrites | Midnight rollover across UTC/IST/EST. (`quick`, `backend`, `frontend`) |
| **A1** | A | Additive schema (`94+`): `org_workforce_policies` + worker policy-basis cols | `rust_api/src/migrations/mod.rs` | D1, D2 | Expand only; dual-read off; no drops | Migration idempotency (`db_init_test`), rollback check. (`quick`, `migration`, `backend`) |
| **A2** | A | Idempotent chunked backfill + dry-run report CLI/helper | `rust_api/src/db/` + dry-run command | A1 | Zero `40→48` conversions; zero PII logs; historical snapshots untouched | Dry-run counts, idempotent rerun, `LEGACY_PINNED` preservation. (`quick`, `migration`, `backend`) |
| **A3** | A | Single server-owned policy resolver + preview API + non-salary DTO | `rust_api/src/db/workforce_policy.rs` (new), `routes/`, `tenancy_support/matrix.rs` | A1, B8, B9, D2–D5, D7 | No generic rules engine; register new routes in tenancy matrix | Inheritance, override, legacy, gap, non-salary leak, tenancy tests. (`quick`, `backend`, `security`) |
| **A4** | A + B2/B3 | Server-authoritative timesheet OT split + `policy_token` `409` concurrency check + `daily` mode fix | `timesheets.rs`, `routes/timesheets.rs`, `employee_portal.rs`, `timesheets/model.ts` | A3 | Existing locked/saved rows untouched; replace-row excludes old IDs | `daily`/`weekly`/`both`, multi-project, edit double-count guard, stale-token `409`. (`quick`, `backend`, `frontend`) |
| **A5** | A | Owner UI: Business defaults effective-dated versions & Employee Pay agreement top-level hours section + pay-group clarification | `workforce-settings-section.tsx`, `compensation-panel.tsx`, `pay-groups-manager.tsx`, `api/` | A3, A4, D2, D9 | No buried hours fields; no 3rd `pay_groups` tier; no formula promises | Component/a11y/RTL/375px+1280px tests; carry-forward on salary revision. (`quick`, `frontend`, `browser`) |
| **A6** | A | Timesheets & Payroll provenance UI (source badges, stale-preview recovery, payslip trace) | `week-dialog.tsx`, `my-timesheet-page.tsx`, `run-page.tsx`, `payslip-page.tsx` | A4, A5, D3 | Exports keep compatible columns | Stale `409` preserves typed input; legacy shows `"Not recorded"`. (`quick`, `frontend`, `browser`) |
| **B11** | B | Canonical OT hourly divisor parity across FE/TS/Payroll | `employees/model.ts`, `timesheets.rs`, `payroll.rs` | D5, A3 | New/recalculated drafts only | Exact parity across monthly/annual fixtures. (`quick`, `backend`, `frontend`) |
| **B12** | B | `daily` mode custom thresholds / `PROPORTIONAL` / OT *(optional, after D6)* | `payroll.rs`, `compensation-panel.tsx` | D6 | Separate slice; do not block Track A | Per-method unit fixtures. (`quick`, `backend`, `frontend`) |

---

## 8. Acceptance Scenarios & Future Verification Commands

### 8.1 Required Acceptance Scenarios

| # | Scenario | Expected Behavior / Unresolved Decision |
| :--- | :--- | :--- |
| 1 | Org `8h/day, 48h/week`; new worker created | Defaults to `INHERIT_ORG`; resolves `8/48` with source `Business default` and org version ID. No hardcoded `40` written. |
| 2 | Explicit worker `40h/week` override | Stored as `OVERRIDE` with effective window; resolves `8/40` (`Worker schedule`), shows comparison `-8h/wk` vs. business `48h/wk`. |
| 3 | `daily` vs. `weekly` vs. `both` OT modes | `mon_sat`, `8/40`, 6×8h=48h: `daily` → **48 reg / 0 OT**; `weekly` → **40 reg / 8 OT**; `both` → **40 reg / 8 OT**. FE preview equals BE saved row. |
| 4 | Multiple project rows in one week | Weekly regular budget is consumed once across all projects combined; row edit excludes replaced row IDs inside immediate tx (no double-count). |
| 5 | Legacy `40h` agreement preserved | Backfilled as `LEGACY_PINNED` (`8/40`), unchanged by org `48h` default; UI prompts owner review without claiming it was intentional. |
| 6 | Salary-only revision on legacy/override worker | Carries `LEGACY_PINNED` (or `OVERRIDE`) policy bundle forward verbatim; does **not** reset to `8/40` or switch to `INHERIT_ORG`. |
| 7 | Override ends (`effective_to` reached) | Dates `<= effective_to` resolve `OVERRIDE`; dates `> effective_to` automatically resume `INHERIT_ORG` using effective org policy on each date. |
| 8 | Org default changes (`48 → 44`) with explicit overrides present | `INHERIT_ORG` workers adopt `44` from new effective date; `OVERRIDE` & `LEGACY_PINNED` workers keep their pinned values; warning only if a pinned value exceeds new org safety max. |
| 9 | `week_start_day` change (e.g., Mon→Sun) | Checked against prior policy's `week_start_day`; **blocked in v1** with clear explanation of the unsupported short/long transition week until **D2** defines calculation semantics (never silently snaps or relies on confirmation alone). |
| 10 | Scheduled future override after earlier revision | Earlier revision cannot overlap; scheduled future override remains untouched and surfaces a review notice; conflicts with lowered org safety cap warn explicitly. |
| 11 | Midperiod rate change | Base rate change allowed midweek; payroll shows `PARTIAL_PERIOD_PAY` warning (no invented proration formula); hourly rate resolves per `work_date`. |
| 12 | Backdated change touching `APPROVED`/`PAID` payroll | **Hard-blocked (`409`)** with message naming the locked period; existing paid payroll unchanged (explicit gap noted for real-transfer retro adjustments). |
| 13 | Dialog open during org/worker policy update | Save submits `expected_policy_token`; server returns `409 POLICY_CHANGED`; UI preserves all entered hours/fields, updates preview, requires explicit re-confirm. |
| 14 | Restricted-role preview (`member` / `viewer` / `employee`) | Preview & save split match exact effective worker policy; response contains **no** `salary`, `rate_minor`, `overtime_rate_minor`, `components`, or financial notes. |
| 15 | Legacy numeric-string vs. number policy (`"48"` vs `48`, `"30"` vs `30`, `"abc"`) | Valid strings parsed identically in FE and BE; invalid strings fall back safely with explicit warning, never crash or silently become `40h` override. |
| 16 | Rest-day multiplier & location-specific rate | Sunday multiplier persists in `timesheets.cost_amount_minor` (not overwritten); hourly payroll passes `location` and matches site override rule. **Payroll `sunday_multiplier` = Decision D4.** |
| 17 | Unsupported pay-mode safeguard | Creating new `monthly_timesheet_hours`, `monthly_hourly_prorated`, `shift`, `piece_rate`, or `project_fixed` is blocked; existing rows remain visible without `pay_type` rewrite; new/draft calculations hitting an unsupported mode enter a **blocking review state** (warning alone insufficient); approved/paid history stays intact. |
| 18 | Payroll `employee_ids_json` omission / empty / malformed / edit | Omitted preserves scope; explicit `null` widens; `[]` rejects; corrupt JSON fails closed; changing scope on `CALCULATED` run clears payslips/totals to `DRAFT`. |
| 19 | Historical paid payroll & exports after migration | Golden before/after fixtures show byte-identical `payroll_runs`, `payslips`, `timesheets` (`LOCKED`/billed), CSV, and WPS outputs. |
| 20 | Mobile (`375px`), desktop (`1280px`), keyboard, RTL | No horizontal clipping/fixed heights; `ButtonGroup` keyboard-navigable; `MoneyText`/`CurrencyAmount` render `dir="ltr"`; logical spacing mirrors cleanly in RTL. |

### 8.2 Explicit Scope Exclusions
- No statutory/legal compliance engine or country-specific labor-law claims.
- No overnight shift-timestamp redesign (`start_time`/`end_time` HH:MM single-`work_date` limitation retained).
- No 3rd `pay_groups` inheritance layer.
- No global search or report-engine redesign.
- No new unrelated modules or dependencies (only `D1` requests explicit approval for one IANA timezone crate).
- No silent authorization changes (`member` permissions flagged as Decision `D8`).
- No production data inspection or claims of verified production payroll error.

### 8.3 Future Developer Verification Commands (Confirmed in `scripts/verification/registry.py`)
Do **not** execute until slices are implemented; confirmed profiles in [registry.py](file:///home/bhargav/Documents/GitHub/rook/scripts/verification/registry.py#L280-L335):
```bash
scripts/verify.sh quick       # policy-sync, deployment-selection, version-bump, rust-fmt, rust-check, frontend-lint, frontend-typecheck, frontend-benchmarks, frontend-cors
scripts/verify.sh backend     # deployment-selection, rust-check, rust-test (cargo test --all-targets)
scripts/verify.sh frontend    # frontend-lint, frontend-typecheck, frontend-benchmarks, frontend-cors, frontend-unit, frontend-build, frontend-storybook
scripts/verify.sh security    # rust-check, rust-security (auth, tenancy_matrix, capability_auth, compliance suites)
scripts/verify.sh migration   # rust-check, rust-migration (db_init_test, module_contract_test, idempotency), rust-backup
```
*(Note: `.verification/latest` shows `frontend-unit` previously timed out at 300s on commit `61b99b0d (dirty)`; diagnose that baseline timeout separately before relying on `frontend` as a green gate.)*

---

Stage 2 design and correctness-repair planning only — no implementation performed.  
Verification: PENDING (to be executed by developer after implementation).
