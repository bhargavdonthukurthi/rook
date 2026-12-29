# SoloHQ — Workforce, Timesheets & Payroll Architecture Audit (V2 Specification)

**Date:** 2026-12-28  
**Scope:** Read-only source-level audit of `rust_api/` (Axum 0.8 + Turso libSQL) and `frontend/` (React 19 + TypeScript + Tailwind 4) across Workforce, Employees, Compensation, Timesheets, Attendance/Leave, Project Costing, and Payroll.  
**Note on `docs/product/UI-UX-MASTER-CONTEXT.md`:** Not present in this repository; UI/UX guidance was taken from [`frontend/docs/design-standard.md`](../frontend/docs/design-standard.md), [`frontend/AGENTS.md`](../frontend/AGENTS.md), and [`AGENTS.md`](../AGENTS.md).

---

## 1. Executive Summary

### Direct Answers to Core Strategic Questions

1. **How capable is our existing workforce and payroll system?**
   Solid core for **monthly salaried, LOP-adjusted salaried, hourly, and daily-wage** workforces with effective-dated org policies (`org_workforce_policies`), worker policy inheritance (`INHERIT_ORG` / `OVERRIDE` / `LEGACY_PINNED`), multi-tier hourly rate overrides (`pay_rate_rules`), timesheet fingerprinting, payroll locking, employee loans/advances/reimbursements, and UAE WPS export.
2. **Which parts are already mature?**
   - Multi-tenant isolation (`OrgContext` + `org_id` scoping + `db::verify_child`).
   - Effective-dated org workforce policy versioning (`rust_api/src/db/workforce_policy.rs`) and server-authoritative timesheet regular/overtime split (`rust_api/src/db/timesheets.rs`).
   - Atomic payroll calculation, timesheet fingerprinting/locking on approval, atomic loan/advance/reimbursement settlement on payment, and payment-mistake reversal (`rust_api/src/db/payroll.rs`).
   - Safeguards blocking unimplemented pay modes (`compensation_payroll_block_reason` in `rust_api/src/db/employees.rs`) instead of silently miscalculating.
3. **Which parts only appear complete in the UI?**
   - **Pay Groups** (`pay_groups`): full CRUD UI and dropdown exist, but `frequency`, `standard_hours_per_day`, and `standard_hours_per_week` have **zero calculation consumers** (purely a grouping label).
   - **Unsupported pay types** (`commission`, `hybrid` in new-agreement UI; `monthly_timesheet_hours`, `monthly_hourly_prorated`, `shift`, `piece_rate`, `project_fixed` in legacy data/models): `payroll.rs` only has 3 branches (`hourly`, `daily`, and salaried `else`).
   - **Custom `daily` options** (`daily_method = PROPORTIONAL`, custom `daily_full_threshold` / `daily_half_threshold`): blocked in `employees.rs` and unimplemented in `payroll.rs`.
4. **Can the existing architecture support our target company types?**
   - **Company A (5-person professional services):** Yes, today.
   - **Company B (Construction contractor with 100s of workers):** Partially — supports multiple sites/projects, hourly/daily/monthly pay, and project/trade/site rate overrides, **but** lacks per-worker/per-group workweek schedules (5-day office vs 6-day site) and weekly/biweekly pay-period frequencies.
   - **Company C (Retail & services):** Not yet — lacks rotating schedules, per-worker rest days, shift-based pay, and commission calculation.
5. **What should we fix immediately?**
   - **Security/RBAC:** `member` role can currently create/edit/calculate payroll runs, update payslip notes, and mutate `pay_groups` and `pay_rate_rules` (`rust_api/src/routes/payroll.rs`).
   - **Settings form hydration drift:** `WorkforceSettingsSection` initializes from `organization.meta_json` (`workforceDefaults(organization)`) rather than `policyList.data.effective`, causing form values and the active policy version banner to drift.
   - **Overlapping compensation resolution UX:** Add a guided conflict-resolution flow instead of a passive warning banner.
   - **Hide unimplemented pay types** (`commission`, `hybrid`) from new agreement creation and simplify Pay Groups UI until functional.
6. **What should we defer?**
   - Country-specific statutory tax/PF/ESI/gratuity engines (Phase 5 — requires jurisdiction-specific legal validation).
   - Commission, project-fixed, shift, and piece-rate payroll engines (Phase 4).
   - Retro-pay / off-cycle adjustment runs (Phase 4).
7. **How much can we reuse?**
   ~80%+ of the existing schema, `OrgContext`, `UnitOfWork`, `resolve_workforce_policy`, `resolve_worker_rate`, `employee_ledger`, and shared React `ListPage`/`DetailPage`/`DataTable` primitives. No rewrite is needed.
8. **Are we overengineering any part of the system?**
   - **Workforce Settings UX:** Exposing `Effective Date for Policy Change` and `Policy history initialization` banners prominently to every 5-person business adds cognitive load for routine edits. Keep versioning under the hood, but collapse scheduling under an optional *"Schedule for a future date"* toggle.
   - **Unimplemented pay-type scaffolding:** Exposing `commission` and `hybrid` before calculation exists creates user confusion.
9. **How can we simplify UX while retaining maximum business control?**
   Use **progressive disclosure**: sensible org defaults for small businesses by default; expandable overrides (per-worker schedules, project/site rate rules, reusable component templates, pre-flight payroll readiness) when needed.

---

## 2. Current Architecture Diagram

```mermaid
flowchart LR
  subgraph FE["React Frontend (frontend/src/)"]
    WS["WorkforceSettingsSection"]
    EMP["Employees / CompensationPanel"]
    TS["WeekDialog / MonthlyPage / Portal"]
    PR["PayrollPage / RunPage / PayslipPage"]
  end

  subgraph API["Axum Routes (rust_api/src/routes/)"]
    RWP["workforce_policy.rs"]
    REMP["employees.rs"]
    RTS["timesheets.rs + employee_portal.rs"]
    RPR["payroll.rs + exports.rs"]
  end

  subgraph DB["Domain & DB Services (rust_api/src/db/)"]
    WP["workforce_policy.rs<br/>(resolve_workforce_policy)"]
    DE["employees.rs<br/>(save_compensation, leaves)"]
    DT["timesheets.rs<br/>(prepare_timesheet_save_with_policy)"]
    DP["payroll.rs<br/>(calculate, approve, pay, reverse)"]
    EF["employee_financials.rs<br/>(advances, loans, reimbursements, ledger)"]
  end

  subgraph SQL["Turso libSQL Tables"]
    T_ORG["orgs (meta_json, timezone)"]
    T_OWP["org_workforce_policies (v1..vn)"]
    T_EC["employee_compensation + components"]
    T_PRR["pay_rate_rules + pay_groups"]
    T_TS["timesheets + employee_leaves"]
    T_RUN["payroll_runs + payslips + employee_ledger"]
  end

  WS --> RWP --> WP --> T_OWP
  WS --> T_ORG
  EMP --> REMP --> DE --> T_EC
  TS --> RTS --> DT --> WP
  DT --> T_TS
  PR --> RPR --> DP --> WP
  DP --> EF --> T_RUN
```

---

## 3. Phase A — Complete Capability Matrix

| Capability | Database support | Backend support | Frontend support | Actual behavior | Implementation status | Source references |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Employees & workers** | `employees`, `departments`, `employee_documents`, `employee_assignments` | Full CRUD, PII split, termination, archive/restore, CSV/XLSX import, manager cycle check | Directory, Profile (`Overview`, `Employment`, `Compensation`, `Documents`, `Finance`) | Works end-to-end with `org_id` isolation and PII separation | **Fully implemented by source inspection** | `rust_api/src/db/employees.rs`, `rust_api/src/routes/employees.rs`, `frontend/src/features/employees/` |
| **Compensation agreements** | `employee_compensation`, `compensation_components` (Migration 94 adds policy basis cols) | Overlap check, `close_previous_open`, locked-payroll guard, unsupported-mode guard | `CompensationPanel` form + history + archive/restore | Works for supported modes; carries `LEGACY_PINNED` forward safely | **Fully implemented by source inspection** | `rust_api/src/db/employees.rs:2140-2600`, `frontend/src/features/employees/compensation-panel.tsx` |
| **Org workforce policies & versioning** | `org_workforce_policies` (Migration 94), `orgs.meta_json` fallback | `resolve_workforce_policy`, `save_org_workforce_policy_version`, `cancel`, `backfill` | `WorkforceSettingsSection` + version history table | Versioned & effective-dated; form still hydrates from `orgs.meta_json` | **Partially implemented** (form hydration drift) | `rust_api/src/db/workforce_policy.rs`, `frontend/src/features/settings/workforce-settings-section.tsx` |
| **Worker-specific overrides** | `working_hours_basis`, `overtime_rates_basis` (`INHERIT_ORG` / `OVERRIDE` / `LEGACY_PINNED`) | Resolves hours & OT multipliers/fixed rate per bundle | Toggle in `CompensationPanel` (`Use business defaults` vs `Worker-specific`) | Overrides hours & OT rates; **cannot** override workweek days or rest days | **Partially implemented** (no per-worker workweek days) | `rust_api/src/db/workforce_policy.rs:777-882`, `frontend/src/features/employees/compensation-panel.tsx` |
| **Workweek & working hours** | `org_workforce_policies` (`work_week_schedule`, `week_start_day`, `work_days_json`, caps) | Enforces workweek boundary & caps; blocks `week_start_day` transitions (D2) | Preset/day buttons, daily/weekly std & max caps | Functional org-wide; `toggleWorkday` auto-syncs weekly hours (since `a887d5d`) | **Fully implemented by source inspection** (org-level only) | `rust_api/src/db/workforce_policy.rs:1485-1525`, `frontend/src/features/settings/workforce-settings-section.tsx` |
| **Attendance & timesheets** | `timesheets` (hours, `start_time`/`end_time`, `break_minutes`, `rate_snapshot_json`, `meta_json`) | Server-authoritative regular/OT split, overlap check, cap enforcement, atomic week save | `DayView`, `WeekDialog`, `MonthlyPage`, `MyTimesheetPage` (portal) | Works end-to-end; no separate clock-in/out attendance table | **Fully implemented by source inspection** | `rust_api/src/db/timesheets.rs`, `rust_api/src/routes/employee_portal.rs`, `frontend/src/features/timesheets/` |
| **Leave & Loss of Pay (LOP)** | `employee_leaves` (`leave_type`, `days_count`, `status`) | Blocks range crossing policy versions; deducts approved `UNPAID` leave for `monthly_with_lop` | `LeaveDialog`, LOP divisor selector (`30`/`26`/`22`/`20`/workdays) | Works for `monthly_with_lop`; no leave accrual/balance engine | **Partially implemented** (no leave balance/accrual) | `rust_api/src/db/employees.rs:2816-3070`, `rust_api/src/db/payroll.rs:2116-2164` |
| **Overtime** | `org_workforce_policies` + `employee_compensation` (`overtime_calculation_mode`, multipliers) | `daily` / `weekly` / `both` split across multi-project rows; hourly & salaried OT pay | Live preview in `WeekDialog`; OT multiplier / fixed rate in Compensation | Daily/weekly/both work; `sunday_multiplier` & `weekend_overtime_multiplier` costing vs payroll differ | **Partially implemented** (weekend/Sunday payroll gap) | `rust_api/src/db/timesheets.rs:1388-1460`, `rust_api/src/db/payroll.rs:1862-2026` |
| **Project & site-specific costing** | `pay_rate_rules`, `employee_assignments.cost_rate_override_minor`, `contracts`, `contract_trade_rates` | `resolve_worker_rate` (Worker+Project → Worker+Site → Agreement → Trade → Project) | `PayRateRulesDialog`, timesheet `cost_amount_minor` & `billable_amount_minor` | Functional; **employee payable rate and internal project cost share `pay_rate_rules`** | **Partially implemented** (cost vs pay conflated) | `rust_api/src/db/timesheets.rs:1010-1250`, `rust_api/src/db/payroll.rs:1804-1845` |
| **Pay Groups** | `pay_groups` (`name`, `frequency`, `standard_hours_per_day`, `standard_hours_per_week`) | CRUD endpoints only (`list`, `get`, `save`, `delete`); FK check on `employee_compensation` | `PayGroupsManager` + dropdown in `CompensationPanel` | **Zero consumers** in timesheet or payroll calculation; labeled *"grouping label only"* | **Schema or enum only** (inactive UI label) | `rust_api/src/db/payroll.rs:39-185`, `frontend/src/features/employees/pay-groups-manager.tsx` |
| **Payroll runs & calculation** | `payroll_runs`, `payslips` | `eligible_employees`, D3 multi-version block, `hourly`/`daily`/salaried calc, fingerprints | `PayrollPage`, `RunPage`, `RunDialog` | Works for supported modes; `member` role allowed on create/edit/calculate | **Partially implemented** (RBAC gap; missing pay models) | `rust_api/src/db/payroll.rs:946-2539`, `rust_api/src/routes/payroll.rs:105-176` |
| **Payslips** | `payslips` (`*_minor`, `line_items_json`, `meta_json`) | List/get/update notes; immutable after `APPROVED`/`PAID` | `PayslipPage` with breakdown + print/PDF | Functional; `member` can call `update_payslip` on draft | **Fully implemented by source inspection** | `rust_api/src/db/payroll.rs:3386-3493`, `frontend/src/features/payroll/payslip-page.tsx` |
| **Loans & advances** | `employee_advances`, `employee_loans`, `employee_ledger` | Disburse, manual repay, auto-deduct in payroll with `DEDUCTION_CAPPED`, atomic balance verify on pay | Employee `Financial Hub` tab; settled automatically in `RunPage` | Works end-to-end with optimistic balance check on disbursement | **Fully implemented by source inspection** | `rust_api/src/db/employee_financials.rs`, `rust_api/src/db/payroll.rs:2167-3000` |
| **Benefits, allowances & deductions** | `compensation_components` (`EARNING`, `DEDUCTION`, `REIMBURSEMENT`, `BENEFIT`) | Fixed `amount_minor` or `%` of `basic_pay`; `DEDUCTION` capped to available gross | Inline component builder in `CompensationPanel` | `EARNING` & `DEDUCTION` work; `FREQUENCY` (`ONE_TIME` vs `RECURRING`) not filtered per run; `BENEFIT` ignored in calc | **Partially implemented** | `rust_api/src/db/payroll.rs:2029-2113` |
| **Payroll approval & payment** | `payroll_runs` (`APPROVED`, `PAID`, `REVERSED`, `CANCELLED`), `employee_ledger` | Fingerprint check on approve, locks timesheets, prevents overlapping paid runs, settles balances | `ApproveDialog`, `PayDialog`, `ReversePaymentDialog` | Strong atomicity and audit trail | **Fully implemented by source inspection** | `rust_api/src/db/payroll.rs:2549-3240` |
| **Historical corrections (retro-pay)** | None | Only `reverse_payroll_payment` (when `no_payment_sent: true`) | `Reverse payment record` dialog only | No adjustment/retro-pay run exists after real disbursement | **Not implemented** | `rust_api/src/db/payroll.rs:3078-3239` |
| **Workforce reports & exports** | `events`, `timesheets`, `payroll_runs`, `payslips` | `get_payroll_runs_summary`, `export_timesheets`, `export_payroll_run` (CSV & UAE WPS) | `PayrollReport`, `WorkforceReport`, `TimesheetsReportView`, `ExportDataPage` | Functional; CSV/WPS read persisted totals only | **Fully implemented by source inspection** | `rust_api/src/db/exports.rs:2747-3250`, `rust_api/src/db/payroll.rs:608-847` |
| **Permissions, audit & tenancy** | `org_members`, `events`, `audit_events` | `OrgContext`, `verify_child`, `tenancy_matrix_test` | Role-gated UI (`canManage`) | Strong tenant isolation; **RBAC gap**: `member` can mutate payroll runs, pay rate rules, pay groups, payslip notes | **Incorrect or inconsistent** (RBAC floor too low on payroll mutations) | `rust_api/src/routes/payroll.rs:111,136,162,294,322,347,395` |

---

## 4. Phase B — Workforce Settings & Policy Architecture

### Relationship Between Sources & Drift Analysis
1. **`org_workforce_policies` (Authoritative for date-scoped policy):** Stores sequential versions (`version_number`, `status` = `ACTIVE` | `CANCELLED` | `SUPERSEDED`, `effective_from`, `effective_to`). Queried by `resolve_workforce_policy` (`rust_api/src/db/workforce_policy.rs:662`).
2. **`orgs.meta_json` (Compatibility mirror):** `save_org_workforce_policy_version` writes to `orgs.meta_json` **only when `effective_from <= org_today`** (`workforce_policy.rs:1701`). Future-scheduled versions do not update `orgs.meta_json`.
3. **`policyList.data.effective` vs `WorkforceSettingsSection` form:**
   - **Confirmed Drift Bug:** `WorkforceSettingsSection` (`frontend/src/features/settings/workforce-settings-section.tsx:89-92, 163-166`) initializes React Hook Form via `workforceDefaults(organization)` from `useWorkspace()`, **not** from `policyList.data.effective`.
   - **Result:** If `organization` in workspace context is stale, or if a future policy version was saved, the top summary badges (`Version 2 · 6 working days · 40h/wk`) can disagree with the form inputs below or revert on reload.

### End-to-End Trace of a Workforce Setting
`WorkforceSettingsSection` (`useForm<WorkforceForm>`) → `POST /api/v1/organizations/{org_id}/workforce-policies` → `save_org_workforce_policy_version` (`workforce_policy.rs:1446`, enforces `week_start_day` unchanged, `effective_from` on workweek boundary, no locked payroll overlap, supersedes same-day active version) → `org_workforce_policies` (+ mirror to `orgs.meta_json` if `<= org_today`) → `resolve_workforce_policy(org_id, employee_id, as_of_date)` → `prepare_timesheet_save_with_policy` / `calculate_payroll_run_with_access` → `timesheets.meta_json.policy_snapshot` & `payslips.meta_json.policy_provenance`.

### Lifecycle Rules Observed
- **Immediate vs Scheduled:** Saving on `eff_str <= org_today` activates immediately and mirrors `orgs.meta_json`. Saving on `eff_str > org_today` schedules a future version (`SCHEDULED` lifecycle in `shape_org_policy_version`); only `SCHEDULED` versions can be cancelled (`cancel_org_workforce_policy_version:1815`).
- **Overlaps & Gaps:** Overlapping future versions return `409 Conflict`. Same-day active replacement (`eff_str <= org_today`) marks the prior same-day version `SUPERSEDED` (added in `a887d5d`). Dates before the earliest version fall back to `orgs.meta_json` (`LEGACY_ORG_SETTINGS_FALLBACK`).
- **Timezone:** `org_today_with_tz` (`rust_api/src/db/customer_accounts/context.rs:27`) computes org-local date, but `Cargo.toml` lacks `chrono-tz` (relies on fixed/parsed offset or UTC fallback).
- **Effects on Payroll:** Locked (`APPROVED`/`PAID`) payroll runs block backdated policy changes (`ensure_no_locked_payroll_overlap`). Draft/Calculated runs spanning >1 version are blocked (D3) until split-period math is implemented.

### Simpler Workforce Settings Proposal (Preserving Effective Dating & Auditability)
1. **Hydrate form from `policyList.data.effective`** (via `useEffect` reset when `policyList.data` loads if `!dirty`), eliminating drift.
2. **Collapse effective-dating by default:** Default `effective_from` to the current workweek boundary (or today for non-workweek changes) behind a collapsed **"Schedule this change for a future date"** toggle. Ordinary owners simply edit hours and click **Save changes**.
3. **Auto-initialize baseline v1** on first workforce setup/migration rather than forcing owners through a manual *"Preview initialization / Initialize policy history"* workflow.

---

## 5. Phase C — Compensation Agreement Audit

### Lifecycle & Safeguards (`rust_api/src/db/employees.rs:2140-2779`)
- **Creation & Editing:** `save_compensation` validates supported pay types, `effective_from <= effective_to`, and locked payroll overlap (`ensure_no_locked_payroll_overlap`). Unrelated edits (e.g., salary change) carry forward `working_hours_basis` and `overtime_rates_basis` verbatim.
- **Overlap Prevention:** Actively **prevented** on new saves (`ranges_overlap` at `employees.rs:2459`). If one open-ended prior row exists (`effective_to IS NULL`), the UI offers `close_previous_open = true`, which sets `effective_to = new_effective_from - 1 day`.
- **Gaps:** Allowed; during a gap, `resolve_workforce_policy` emits `MISSING_COMPENSATION_POLICY` and falls back to org defaults (with `0` base salary in payroll unless `employees.salary` legacy column is set).
- **Tie-Breaking:** Deterministic `ORDER BY effective_from DESC, id DESC LIMIT 1` (`employees.rs:2102`, `payroll.rs:1383`, `workforce_policy.rs:733`).
- **Immutability & Concurrency:** `APPROVED`/`PAID` payroll runs freeze `payslips` and block overlapping compensation edits (`409 Conflict`). However, **`save_compensation` has no optimistic concurrency token (`updated_at` / `version` check)** — two admins editing the same revision concurrently can last-write-wins overwrite each other.

### Unresolved Overlapping Agreement Conflict Banner & Safe Resolution Design
Currently, pre-existing overlapping rows (created before B8 enforcement) trigger `has_unresolved_conflicts` in `workforce_policy.rs:64` and display a static warning banner in Settings.

**Proposed Safe Resolution Experience:**
1. **Direct Entry Point:** Add a **"Review conflicts (N)"** button on the Settings banner and Employee Compensation tab that opens a dedicated **Conflict Resolution Drawer**.
2. **Side-by-Side Comparison:** Display both overlapping rows (`ID`, `pay_type`, `rate`, `effective_from`–`effective_to`, `working_hours_basis`, `updated_at`), highlighting the exact overlapping date range.
3. **Impact Assessment:** Query `payroll_runs` and `timesheets` overlapping the conflict window:
   - Identify **Draft/Calculated** runs that would change on recalculation.
   - Identify **Approved/Paid** runs — **block** any boundary edit that alters dates covered by locked payroll, or require explicit acknowledgement if only future/unpaid dates are adjusted.
4. **Explicit Resolution Options (never auto-close old):**
   - *Option A:* Close older agreement on `newer.effective_from - 1 day` (when older was superseded).
   - *Option B:* Adjust newer agreement's `effective_from` to `older.effective_to + 1 day`.
   - *Option C:* Archive/Cancel an erroneous duplicate revision (only if unreferenced by locked payroll).
5. **Auditability:** Require an explicit confirmation + audit reason recorded in `events` (`compensation.conflict_resolved`).

---

## 6. Phase D — Complete Pay-Model Capability Matrix

| Pay model | Accepted by API | Available in UI | Calculation formula (`payroll.rs`) | Required inputs | Overtime behavior | Proration behavior | Implemented status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`monthly_salary`** | Yes (`SUPPORTED_NEW_PAY_TYPES`) | Yes | `basic_pay = rate_minor` | `rate_minor` | `ot_hours * (fixed_ot_rate or (rate_minor / max(workdays * std_day, 160)) * ot_mult)` | **None** (pays full salary + emits `PARTIAL_PERIOD_PAY` warning) | **Implemented** (no auto-proration) |
| **`monthly_with_lop`** | Yes | Yes | `basic_pay = rate_minor`; deducts `unpaid_days * round(rate_minor / lop_divisor)` | `rate_minor`, `lop_divisor` (default `period_workdays`), `employee_leaves` | Same as `monthly_salary` | LOP deduction only; no join/exit proration | **Implemented** |
| **`annual_salary`** | Yes | Yes | `basic_pay = round(rate_minor / 12.0)` | `rate_minor` (annual) | Same as `monthly_salary` | **None** (full 1/12th + `PARTIAL_PERIOD_PAY` warning) | **Implemented** |
| **`hourly`** | Yes | Yes | `sum(reg_hrs * entry_rate)` + `sum(ot_hrs * eff_ot_rate)` | `rate_minor`, approved `timesheets` | Per-entry `overtime_hours * (resolved_ot_rate or entry_rate * ot_mult)` | Naturally prorated by logged hours | **Implemented** |
| **`daily`** | Yes (`THRESHOLD` only) | Yes | `days_count * rate_minor` (day `>= std_day` → `1.0`, `>= std_day/2` → `0.5`) | `rate_minor`, approved `timesheets` | **None** (daily OT not paid separately in `payroll.rs:1910-1948`) | By qualified days | **Partially implemented** (no OT; custom thresholds blocked) |
| **`commission`** | Yes (`SUPPORTED_NEW_PAY_TYPES`) | Yes (new form) | Falls into `else` salaried branch (`basic_pay = rate_minor`)! | `rate_minor` (no sales/commission link) | Treated like salaried OT | None | **Incorrect / Incomplete** (**Risk:** pays `rate_minor` as flat monthly salary!) |
| **`hybrid`** | Yes (`SUPPORTED_NEW_PAY_TYPES`) | Yes (new form) | Falls into `else` salaried branch (`basic_pay = rate_minor`)! | `rate_minor` (no commission/variable split) | Treated like salaried OT | None | **Incorrect / Incomplete** (**Risk:** ignores variable component) |
| **`monthly_hourly_prorated`** | Rejected on new; preserved on legacy | Hidden on new; readable on legacy | Blocked by `compensation_payroll_block_reason` before calc | — | Blocked | Blocked | **Schema / enum only** |
| **`monthly_timesheet_hours`** | Rejected on new; preserved on legacy | Hidden on new; readable on legacy | Blocked by `compensation_payroll_block_reason` | — | Blocked | Blocked | **Schema / enum only** |
| **`shift`** | Rejected on new; preserved on legacy | Hidden on new; readable on legacy | Blocked by `compensation_payroll_block_reason` | — | Blocked | Blocked | **Schema / enum only** |
| **`piece_rate`** | Rejected on new; preserved on legacy | Hidden on new; readable on legacy | Blocked by `compensation_payroll_block_reason` | — | Blocked | Blocked | **Schema / enum only** |
| **`project_fixed`** | Rejected on new; preserved on legacy | Hidden on new; readable on legacy | Blocked by `compensation_payroll_block_reason` | — | Blocked | Blocked | **Schema / enum only** |

### Critical Financial Correctness Risk & Fail-Closed Requirement
`commission` and `hybrid` are **accepted by `is_supported_new_pay_type`** (`employees.rs:208-218`, `frontend/src/features/employees/model.ts:544-552`) and are **not** blocked by `compensation_payroll_block_reason` — meaning `payroll.rs` silently falls through to the `else` salaried branch and pays `rate_minor` as a fixed monthly salary (while `timesheets.rs` blocks auto-costing for them).

**PO-Approved Rule (Fail-Closed):**
- Remove the generic `else` salaried catch-all branch in `rust_api/src/db/payroll.rs`. Every supported pay type (`monthly_salary`, `monthly_with_lop`, `annual_salary`, `hourly`, `daily`) must have an explicit calculation handler.
- Any unsupported pay type (including `commission` and `hybrid` on both **existing** and **new** agreements) must produce an explicit blocking error in payroll calculation — hiding options in the frontend alone is insufficient.
- Preserve existing historical/unsupported agreements read-only without deleting or coercing values.

### Business Rules Required Before Implementing `commission`, `project_fixed`, and `hybrid`
- **Commission:** Triggering event (invoice issued vs. payment collected/settled), commission base (net of tax/discounts/COGS), tier/flat %, clawback/reversal on credit note or refund, and `commission_ledger` entries linked 1:1 to `payroll_run_id` to prevent duplicate payouts.
- **Project-Fixed:** Milestone or project-completion trigger (`project_milestones.status = COMPLETED` or `effective_to`), partial/installment payouts, and `paid_in_payroll_run_id` idempotency lock so a fixed fee cannot be paid twice.
- **Hybrid:** Explicit separation of `base_salary_minor` + variable `commission` / `hourly` / `piece` rule, with separate line items on payslips.

---

## 7. Phase E — Scheduling & Pay-Group Architecture

### Current Support
- **Org workweeks, week start, rest days:** Fully supported at the **organization** level (`org_workforce_policies`), **not** per worker or per group.
- **Individual working hours:** Supported via `working_hours` override bundle (`standard_hours_per_day`, `standard_hours_per_week`, `overtime_calculation_mode`, `half_day_hours_threshold`).
- **Individual working days / rotating schedules / shift schedules:** **Not implemented** (`shifts.rs` is retail POS register shifts, not workforce shifts).
- **Holidays:** Timesheets have an `is_holiday` flag (for contract billing rates), **not** an org holiday calendar.
- **Payroll frequencies:** `payroll_runs` accepts arbitrary `period_start` / `period_end`, so weekly/biweekly runs can be created manually, **but** salaried OT (`max(workdays * std_day, 160)`), loan EMIs (`monthly_installment_minor`), and annual salary (`/ 12.0`) all assume **monthly** periods!
- **Pay Groups (`pay_groups`):** Confirmed **inactive UI label**. `frequency`, `standard_hours_per_day`, and `standard_hours_per_week` are never read by `timesheets.rs`, `workforce_policy.rs`, or `payroll.rs`.

### Target Company Scenarios
- **Company A (Small professional services):** 100% supported today.
- **Company B (Construction contractor):** Office vs site hourly/daily rates work via `pay_rate_rules`, **but** 5-day office vs 6-day site schedules cannot coexist in one org, and weekly payroll runs distort monthly loan EMIs and salaried OT denominators.
- **Company C (Retail & services):** Rotating rest days, shift schedules, and commissions are not supported today.

### Approved Five-Concept Architecture (No Unnecessary Abstraction)
Per Product-Owner review, separate **five independent business concepts** so schedule never dictates pay frequency, and project costing never silently alters worker pay:
1. **Organization Workforce Defaults:** Default policies inherited by employees (`org_workforce_policies`).
2. **Work Schedule:** Reusable schedule templates + per-worker overrides (`working days`, `hours`, `rest days`, `overtime rules`).
3. **Compensation:** Worker-owned base pay (`salary`, `hourly`/`daily` rates, `allowances`, `deductions`, configurable proration).
4. **Pay Cycle (`Pay Groups` promoted to functional):** `Monthly`, `Weekly`, `Biweekly`, `Semimonthly` — drives pay-run worker filtering and scales EMIs/denominators accurately.
5. **Project Costing:** Internal labor cost & cost allocation (`Employee Assignment` + effective-dated costing rules), completely separated from employee payable compensation and customer billing.

---

## 8. Phase F — Rule Precedence & Rate Provenance

### Actual Precedence Order (`resolve_worker_rate` in `timesheets.rs:1010-1250` & `payroll.rs`)
1. **Worker + Project** (`pay_rate_rules` where `employee_id = E AND project_id = P`)
2. **Worker + Site/Location** (`pay_rate_rules` where `employee_id = E AND location = L`)
3. **Worker Base Compensation Agreement** (`employee_compensation` active on `work_date`)
4. **Trade / Role Rate** (`pay_rate_rules` where `employee_id IS NULL AND role = R`)
5. **Project Rate** (`pay_rate_rules` where `employee_id IS NULL AND project_id = P`)

*(Note: `employee_assignments.cost_rate_override_minor` is also checked in `resolve_contract_billing_for_timesheet` / assignment costing.)*

### Four Distinct Monetary Concepts (Currently Partially Conflated)
1. **Employee Payable Compensation:** What the worker is owed on their payslip (governed by `employee_compensation` + hourly `pay_rate_rules`).
2. **Internal Labor Cost:** `timesheets.cost_amount_minor` used for project profitability.
3. **Project Cost Allocation:** Should reflect internal labor cost (burdened or unburdened), **not** necessarily override what a salaried worker is paid.
4. **Customer Billable Labor Rate:** `contracts` / `contract_trade_rates` → `timesheets.billable_amount_minor` (already cleanly separated).

**Risk:** Today, `pay_rate_rules` is used by **both** timesheet internal costing (`timesheets.rs`) **and** `hourly` employee payroll (`payroll.rs:1804`), meaning a project cost override silently alters the worker's paycheck.

### Proposed Transparent Rate Provenance
Attach a structured `rate_provenance` JSON object to both `timesheets.rate_snapshot_json` and `payslips.line_items_json[*]`:
```json
{
  "winning_source": "WORKER_PROJECT_OVERRIDE | PAY_AGREEMENT | ORG_DEFAULT | MANUAL_OVERRIDE",
  "rule_id": 42,
  "policy_version_id": 2,
  "effective_from": "2026-12-01",
  "inputs": { "base_rate_minor": 2000, "hours": 8.0, "multiplier": 1.5 },
  "manual_override": { "applied": false, "by_user_id": null, "reason": null }
}
```

---

## 9. Phase G — Payroll Engine Correctness

### Lifecycle & Calculation Audit (`rust_api/src/db/payroll.rs:1257-2539`)
- **Precision & Currency:** All money stored as integer `*_minor`; single currency per run enforced (`BadRequest` on worker/advance/loan/reimbursement currency mismatch).
- **Net Pay & Negative Net Pay Protection:** Deductions are allocated in order (`statutory` → `LOP` → `advance` → `loan`) capped at `available = gross.max(0)` (`payroll.rs:2290-2328`), emitting `DEDUCTION_CAPPED` exceptions. Net pay cannot go negative from deductions.
- **Duplicate / Overlapping Runs:** Prevented at **payment** time (`pay_payroll_run:2790-2807` blocks if another `PAID` run overlaps for any worker in the run). Draft/Calculated runs can still overlap in the DB until paid.
- **Concurrency & Idempotency:** Wrapped in `TransactionBehavior::Immediate`; `approve` verifies `timesheet_fingerprints`; `pay` verifies `source_balance_minor` on advances/loans and `status = 'APPROVED'` on reimbursements.

### Key Correctness Findings
1. **Salaried OT denominator (`payroll.rs:1990`):** Uses `((period_workdays * std_hours_day).max(160.0))`, which diverges from `timesheets.rs:1422` (`std_week * 52.0 / 12.0`) and fails for non-monthly (weekly/biweekly) pay runs.
2. **D3 Split-Period Block (`payroll.rs:1319-1336, 2583-2600`):** Currently **blocks** calculation and approval whenever `period_versions.len() > 1`.
3. **D2 Week-Start Transition Block (`workforce_policy.rs:1493`):** Blocks changing `week_start_day` (e.g., Mon → Sun).
4. **Daily OT & Weekend/Sunday Multipliers:** `daily` pay type ignores `overtime_hours`, and `weekend_overtime_multiplier` / `sunday_multiplier` are not applied in `payroll.rs` hourly/daily branches.
5. **Partial-Period Salaried Pay:** Emits `PARTIAL_PERIOD_PAY` warning, **but pays 100% of monthly salary** when an employee joins/exits mid-month.

### Proposed Split-Period Strategy (D2/D3) with Corrected Numerical Example
Instead of blocking multi-version periods:
- **Calendar-day split is NOT enough** for weekly overtime (`weekly` / `both` modes).
- **Configurable Proration Strategies:** Organizations must explicitly select a proration basis (`CALENDAR_DAYS`, `SCHEDULED_WORKING_DAYS`, `FIXED_DIVISOR`, or `SCHEDULED_WORKING_HOURS`).
- **Single-Denominator Rule (Critical Fix):** Never mix two different full-period denominators across sub-windows of the same payroll period (doing so would cause an unchanged salary across a schedule transition to produce less than 100% pay). Every sub-window must divide by the **total actual scheduled units across the entire period** (e.g., `9 + 16 = 25` actual scheduled workdays in the period).
- **Strategy:** Partition the pay period into **policy-homogeneous sub-windows** `[sub_start, sub_end]` per org policy version (and per compensation revision):
  - **Hourly / Daily:** Each timesheet snapshots its `work_date` regular/OT split against that week's policy; sum each sub-window's line items separately with provenance.
  - **Salaried (pro-rated across mid-period salary/policy change):** Weight each sub-window by `sub_units / total_period_units` using the organization's configured proration strategy.
- **Worked Example (Scheduled-Working-Days Strategy — Mid-month raise + schedule change):**
  - Period: `2026-12-01` to `2026-12-31`. Sub-window 1 (`Dec 1–13`, `Mon–Fri`) has **9** scheduled workdays; Sub-window 2 (`Dec 14–31`, `Mon–Sat`) has **16** scheduled workdays. Total actual scheduled workdays in the period = `9 + 16 = 25`.
  - *Invariant check (unchanged AED 10,000 salary):* `10,000 × (9/25) + 10,000 × (16/25) = AED 3,600 + AED 6,400 = AED 10,000.00` (zero phantom pay cut).
  - *With mid-period raise (`AED 10,000 → AED 12,000`):*
    - Current behavior: **Blocked** (`409 Conflict`: multi-version pay period).
    - Proposed behavior: Window 1 = `10,000 × (9 / 25) = AED 3,600.00`; Window 2 = `12,000 × (16 / 25) = AED 7,680.00`; Total Basic = **`AED 11,280.00`** (two auditable line items, single period denominator).

---

## 10. Phase H — Payroll Runs & Corrections

### Actual Payroll State Machine (`rust_api/src/db/payroll.rs`)

```mermaid
stateDiagram-v2
  [*] --> DRAFT: create_payroll_run
  DRAFT --> CALCULATED: calculate_payroll_run
  CALCULATED --> CALCULATED: calculate_payroll_run (recalculate)
  DRAFT --> CANCELLED: cancel_payroll_run
  CALCULATED --> CANCELLED: cancel_payroll_run
  CALCULATED --> APPROVED: approve_payroll_run (locks timesheets)
  APPROVED --> CANCELLED: cancel_payroll_run
  APPROVED --> PAID: pay_payroll_run (posts ledger, settles loans/advances/reims)
  PAID --> REVERSED: reverse_payroll_payment (owner only, no_payment_sent=true)
  CANCELLED --> [*]: delete_payroll_run (must archive first)
```

*(Note: `REVIEWED` and `FINALIZED` do not exist as separate statuses; `APPROVED` is the finalization/lock step.)*

### Immutability & Corrections Gap
- Once `APPROVED`, recalculation and editing are blocked.
- Once `PAID`, the only reversal is `reverse_payroll_payment` (`payroll.rs:3079`), which strictly requires `no_payment_sent: true` (undoing a mistaken click, **not** a real bank transfer).
- **No adjustment / retro-pay run exists** for backdated raises, missed OT, bonuses, or overpayments after real disbursement.

### Proposed Adjustment-Run Model
Add `run_type: 'REGULAR' | 'ADJUSTMENT'` and `parent_run_id: Option<i64>` on `payroll_runs`:
- Never mutates the original `PAID` run or its `payslips`.
- Computes **delta-only** line items (or explicit manual adjustment lines: `RETRO_PAY`, `MISSED_OVERTIME`, `BONUS`, `RECOVERY_CLAWBACK`) referencing the originating period/run.
- Enforces idempotency via `(parent_run_id, employee_id, adjustment_key)` so an adjustment cannot be applied twice.

---

## 11. Phase I — Timesheets & Operational Efficiency

- **Views:** `DayView`, `WeekDialog` (multi-project grid with live OT split preview), `MonthlyPage` (calendar + review queue), and `MyTimesheetPage` (employee portal + manager team approvals).
- **Friction Points:**
  - Managers must navigate to individual employee profiles to check missing compensation or `LEGACY_PINNED` status when a timesheet save fails.
  - No bulk week approval from `MonthlyPage` / `TimesheetsPage` filtered by project or department.
  - No safe schedule-based pre-fill for salaried staff (must click *"Fill first row"* per worker inside `WeekDialog`).
- **Safe Bulk Operations:** Add bulk-approve for `SUBMITTED` entries **only** when (a) caller has approval permission, (b) entries have no `cap_override` / policy warnings, and (c) entries match current policy token (never unconditionally bypassing exceptions).

---

## 12. Phase J — Payroll Pre-Flight, UI Simplification & Text Wireframes

All proposed layouts reuse `ListPage`, `DetailPage` / `RecordPage`, `DataTable`, `SummaryStrip`, `DetailPanel`, `FormDialog`, and `SettingsShell` without nested tabs or operational KPI cards.

### 1. Employee Listing (Desktop & Mobile)
- **Desktop:** `ListPage` → `ListHeader` (`+ New employee`, `View: Table | Cards`, header search) → `DataTable` (Name/Code, Role/Dept, Pay Basis badge, Agreement Status, Actions).
- **Mobile (375px):** `ListHeader` stacks search/filters; card list shows Name, Pay Basis badge, Status, and tap-to-open.

### 2. Employee Record Workspace
- **Desktop:** `RecordPage` header (Name, Code, Status badge, primary action `Terminate` / `Edit`) → flat `Tabs` (`Overview`, `Employment`, `Compensation & Pay`, `Documents`, `Financial Hub`).
- **Mobile:** Scrollable tab strip + single-column `DetailPanel` cards.

### 3. Compensation Agreement Editor
- **Desktop:** `FormDialog` (2-col `.field-grid`) → Base Pay (`pay_type`, `rate`, `currency`, `effective_from`/`to`) → Policy Inheritance (`Use business defaults` vs `Worker-specific` bundle) → Components (`EARNING` / `DEDUCTION`) → Progressive disclosure `<details>` (`Agreement status`, `Notes`; Pay Group hidden unless enabled).
- **Mobile:** Single-column stacked fields + sticky footer (`Cancel`, `Save revision`).

### 4. Workforce Settings
- **Desktop:** `SettingsShell` → `Business defaults` summary alert (`v2 · 6 days · 8h/d · 48h/wk`) → 3 clean cards (`Workweek Calendar`, `Hours & Caps`, `Overtime & Approvals`) → collapsed *"Schedule for a future date"* toggle → `Policy Version History` table.
- **Mobile:** Single-column cards, full-width workday toggle buttons, bottom save bar.

### 5. Timesheet Workspace
- **Desktop:** `ListPage` → `ListHeader` (`Week | Month | Day`, Worker/Project/Status filters, `+ Log timesheet`, `Mark leave`) → `DataTable` by worker/day → `WeekDialog` with live regular/OT split + rate-source badge.
- **Mobile:** Day/worker accordion cards; `WeekDialog` scrolls horizontally on the 7-day grid with sticky `Project` column.

### 6. Payroll Run Listing
- **Desktop:** `ListPage` → `ListHeader` (`+ New pay run`, `Refresh`, Status chips) → `Active pay run` callout → `DataTable` (Run #, Period, Employees, Net Pay, Status).
- **Mobile:** Stacked run cards with Status badge + `Continue` button.

### 7. Payroll Run Preparation & Review (Pre-Flight Unified Workspace)
- **Desktop:** `RecordPage` (`Path`: Draft → Calculated → Approved → Paid; contextual primary action `Calculate` / `Approve` / `Record Payment`) → **Readiness Checklist Panel** (Eligible workers, Missing/Conflicting agreements, Unapproved hours with safe *"Approve clean entries"* action, Leave/LOP, Loans/Advances, Blockers vs Warnings) → `Payslips` `DataTable`.
- **Mobile:** Collapsible Readiness Checklist accordion above Payslip cards.

### 8. Finalized Payroll Record (`APPROVED` / `PAID`)
- **Desktop:** `RecordPage` (read-only) → `HighlightsPanel` (Gross, Deductions, Reimbursements, Net) → `Exports` (`CSV`, `UAE WPS`) → `Payslips` table → Secondary `Create Adjustment Run` action (proposed Phase 4).
- **Mobile:** Vertical summary strip + stacked payslip list + export menu.

### 9. Payslip
- **Desktop:** `RecordPage` (`Print / Download PDF`, `Back to Pay Run`) → Earnings / Deductions / Reimbursements tables with **Rate Provenance** tooltip/subtext (`Rule used`, `Policy v2`) → Net Pay footer.
- **Mobile:** Stacked line-item groups with provenance tags.

### 10. Adjustment-Run Workflow (Proposed Phase 4)
- **Desktop:** Triggered from a `PAID` run (`Create Adjustment Run`) → `FormDialog` selecting affected workers + adjustment lines (`Retro Pay`, `Missed OT`, `Bonus`, `Recovery`) → calculates delta-only payslips → same `Approve → Pay` lifecycle linked to `parent_run_id`.
- **Mobile:** Single-column worker/line picker with clear `Original Paid` vs `Delta` summary.

---

## 13. Phase K — Benefits, Deductions & Country Compliance

1. **Generic Configurable Components (`compensation_components`):** Supports fixed `amount_minor` or `%` of `basic_pay` for `EARNING` and `DEDUCTION`. **Gaps:** `frequency = 'ONE_TIME'` is not tracked as already-paid across runs (risk of duplicate deduction/allowance!), `BENEFIT` components are not summed into employer-cost or payslips, and no min/max cap fields exist.
2. **Reusable Org Templates (Missing):** Every allowance/deduction must currently be typed manually per employee. Adding org-level component templates with optional caps/thresholds would simplify onboarding without claiming statutory compliance.
3. **Statutory Compliance (UAE & India):**
   - **UAE:** `employee_documents` tracks passport/visa/Emirates ID expiry; `exports.rs` generates **UAE WPS** CSV (`MOL` / `IBAN`). **Not implemented:** automated UAE End-of-Service Gratuity accrual/settlement calculation.
   - **India:** **Not implemented.** India PF (EPF 12% capped at ₹15,000 basic + EPS split), ESI (0.75% / 3.25% wage ceiling ₹21,000), Professional Tax (state slabs), and TDS (income tax regimes) require separate jurisdiction-validated calculation engines and cannot be safely modeled as flat `%` components.

---

## 14. Phase L — Security & Financial Integrity Findings

| Severity | Finding | Source reference | Impact & Remediation |
| :--- | :--- | :--- | :--- |
| **Critical / High** | **`member` role can mutate payroll runs, calculate payroll, edit payslip notes, and create/edit `pay_groups` & `pay_rate_rules`** | `rust_api/src/routes/payroll.rs:111, 136, 162, 294, 322, 347, 395` | Non-admin `member` can alter pay periods/worker scopes, trigger calculation (disclosing payroll totals), and alter hourly pay rate rules. **Remediation:** Restrict all payroll, pay-rate-rule, and pay-group mutations to `["owner", "admin"]`. |
| **High** | **`commission` & `hybrid` pay types fall through to salaried payroll calculation** | `rust_api/src/db/employees.rs:208-218`, `rust_api/src/db/payroll.rs:1949-1951` | Selecting `commission` or `hybrid` in UI produces a flat monthly salary payout in payroll instead of blocking or calculating variable pay. **Remediation:** Remove from `SUPPORTED_NEW_PAY_TYPES` until implemented. |
| **High** | **`ONE_TIME` compensation components are not marked consumed after a `PAID` run** | `rust_api/src/db/payroll.rs:2031-2113` | A `ONE_TIME` bonus or deduction on an ongoing compensation row is re-applied in every subsequent payroll run unless manually deleted. **Remediation:** Track settled one-time component IDs or filter by `effective_from`/settlement table. |
| **Medium** | **No optimistic concurrency lock on `save_compensation` / `save_payroll_run`** | `rust_api/src/db/employees.rs:2140`, `rust_api/src/db/payroll.rs:946` | Concurrent edits by two admins silently overwrite each other. **Remediation:** Require `expected_updated_at` / version token on updates. |
| **Medium** | **Internal costing (`pay_rate_rules`) and employee payable rate are coupled** | `rust_api/src/db/timesheets.rs:1024-1117`, `rust_api/src/db/payroll.rs:1804` | Project cost overrides alter worker paychecks for hourly workers. **Remediation:** Separate `cost_rate` vs `pay_rate` layers or make rule intent explicit. |
| **Low** | **Settings form hydrates from `orgs.meta_json` instead of `policyList.data.effective`** | `frontend/src/features/settings/workforce-settings-section.tsx:89-92` | Causes UI badge vs form mismatch after policy updates. **Remediation:** Sync form from `policyList.data.effective`. |
| **Product Improvement** | **No retro-pay / adjustment run after `PAID`** | `rust_api/src/db/payroll.rs:3078` | Owners cannot issue auditable post-payment corrections inside Rook. **Remediation:** Add `ADJUSTMENT` run type in Phase 4. |

---

## 15. Revised Dependency-Aware Implementation Roadmap (PO-Approved)

> **Governing Principle:** *Simple on the surface. Powerful underneath.* Small businesses (5-person onboarding: employee details, salary/hourly/daily rate, joining date, payment frequency, save) inherit org defaults; complex organizations configure custom schedules, site rates, and pay cycles without a separate workflow.
> **Strategic Sequencing:** Continue active **Invoice & Quotation** improvements in parallel while executing **Phase 1** immediately; defer advanced workforce expansion until the core document experience is mature.
> **Mandatory Verification Gate:** Every financial correctness fix must include **numerical regression tests**, **authorization tests**, **concurrency tests**, and **end-to-end payroll lifecycle verification**.

| Phase | Objective | Reuses | Key Changes (FE / BE / DB) | Security & Financial Impact | Dependencies | Est. Complexity |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Phase 0: Audit** | Establish baseline & risks | — | Documentation only (`WORKFORCE-PAYROLL-V2-AUDIT.md`) | — | None | Complete |
| **Phase 1: Financial Correctness & Security** *(Production Blocker)* | Fix RBAC, fail-closed explicit pay handlers, `ONE_TIME` component settlement, missing-agreement blockers, concurrency protection | `payroll.rs`, `employees.rs`, `routes/payroll.rs` | **BE:** Restrict `routes/payroll.rs` mutations (`create/edit/calc/pay_groups/pay_rate_rules/payslip notes`) to `owner`/`admin`; remove generic `else` salaried branch and fail closed on unsupported types (`commission`, `hybrid`, etc. on existing & new); mark `ONE_TIME` components settled; block missing agreements explicitly; add optimistic concurrency tokens (`expected_updated_at`). **FE:** Disable `commission`/`hybrid` on new forms. **DB:** `compensation_component_settlements` table. | Eliminates Critical RBAC & High financial miscalculation risks. | Phase 0 | **Medium** |
| **Phase 2: Simplification & Operational UX** | Settings hydration, conflict resolution, cleaner compensation editor, progressive disclosure, payroll readiness | `WorkforceSettingsSection`, `CompensationPanel`, `RunPage` | **FE:** Hydrate Settings from `policyList.data.effective`; collapse effective-date toggle for routine edits; guided side-by-side Agreement Conflict Resolver drawer; 5-field quick onboarding with progressive disclosure; pre-flight Readiness Checklist panel in `RunPage`. **BE:** Pre-flight readiness summary + conflict-resolution endpoint. | Eliminates UI/config drift and manual conflict confusion. | Phase 1 | **Medium** |
| **Phase 3: Workforce Architecture** | Five-concept separation: schedule templates, employee overrides, functional pay cycles, effective dating, separate costing vs compensation | `org_workforce_policies`, `pay_groups`, `pay_rate_rules` | **DB:** `org_schedules` table; activate `pay_groups.frequency` (`MONTHLY`/`WEEKLY`/`BIWEEKLY`/`SEMIMONTHLY`); separate `cost_rate` from payable `pay_rate`. **BE:** Per-worker schedule resolution; Pay Cycle filtering & scaling; separated costing vs worker pay resolution. **FE:** Schedule picker, Pay Cycle selector. | Enables Company B (construction) & multi-cycle/multi-schedule orgs cleanly. | Phase 1–2 | **High** |
| **Phase 4: Payroll Calculation Completeness** | Configurable automatic proration, single-denominator split-period calculation, daily OT, rest-day rules, pay-frequency correctness, rate provenance | `payroll.rs`, `timesheets.rs`, `payslips` | **BE:** Explicit proration strategies (`CALENDAR_DAYS`, `SCHEDULED_WORKING_DAYS`, `FIXED_DIVISOR`, `SCHEDULED_WORKING_HOURS`) with single-period denominator; split-period D2/D3 sub-windows; daily OT & weekend/Sunday multipliers; `rate_provenance` JSON on timesheets & payslips. **FE:** Proration strategy setting & provenance breakdown. | Guarantees exact math across mid-period raises, schedule changes, and non-monthly cycles. | Phase 3 | **High** |
| **Phase 5: Operational Scalability & Corrections** | Basic adjustment runs, bulk timesheets, reusable component templates, safe bulk approvals, project allocation | `payroll_runs`, `payslips`, `employee_ledger`, `MonthlyPage` | **DB:** `payroll_runs.run_type` (`REGULAR` \| `ADJUSTMENT`) + `parent_run_id` + idempotency key; org component templates. **BE:** Delta adjustment runs; safe bulk-approve (blocks exceptions/cap overrides); allocation posting. **FE:** Adjustment-run workflow & bulk tools. | Enables auditable post-payment corrections before broad adoption. | Phase 2–4 | **High** |
| **Phase 6: Advanced Workforce Capabilities** | Rotating shifts, `commission`, `piece_rate`, `project_fixed`, `hybrid`, `monthly_hourly_prorated` | `employee_compensation`, `payroll.rs` | **DB/BE/FE:** Shift scheduling, commission ledger (tied to invoices/collections + clawbacks), piece-rate units, milestone-locked `project_fixed`, and `hybrid` split rules. | Supports Company C (retail/shift/commission) & factory piece-work. | Phase 3–5 | **High** |
| **Phase 7: Country-Specific Compliance** | Jurisdiction-validated UAE, India & other statutory modules | `compensation_components`, `exports.rs` | Separate legally validated statutory calculation engines (India PF/ESI/PT/TDS; UAE Gratuity & WPS extensions). | Requires independent jurisdiction-specific legal validation. | Phase 4–6 | **High** |

---

## 16. Approved Product-Owner Decisions

| Decision | Approved Direction |
| :--- | :--- |
| **RBAC tightening** | **Approved immediately** — restrict `member` from payroll run/payslip/pay-group/pay-rate-rule mutations (Phase 1). |
| **`commission` & `hybrid`** | **Disable until correctly implemented** — block in backend calculation (fail closed, no `else` fallthrough) and hide on new forms (Phase 1). |
| **Pay Groups** | **Retain and make functional as Pay Cycles** — `Monthly`, `Weekly`, `Biweekly`, `Semimonthly` (Phase 3). |
| **Partial-period salary** | **Configurable automatic proration** — explicit strategy (`Calendar days`, `Scheduled working days`, `Fixed divisor`, `Scheduled working hours`) with single period denominator (Phase 4). |
| **Project costing vs worker pay** | **Separate completely** — internal labor cost & allocation must not silently alter employee payable pay (Phase 3). |
| **Implementation priority** | **Correctness before expansion** — Phase 1 financial correctness & security fixes first, alongside active Invoice & Quotation work. |

---

## 17. Deferred Features & Non-Goals

- **Non-goal:** Rewriting `rust_api/` or `frontend/` — incremental evolution on the existing modular monolith is safe and sufficient.
- **Deferred to Phase 6:** Rotating shifts, `piece_rate`, `commission`, `project_fixed`, `hybrid`, and `monthly_hourly_prorated`.
- **Deferred to Phase 7:** Country-specific statutory engines (India PF/ESI/PT/TDS, UAE automated End-of-Service Gratuity) and external biometric/hardware attendance sync.

---

**Audit status:** Complete and updated with Product-Owner review decisions (source-level inspection across `rust_api/` and `frontend/`).

**Implementation:** Not started.

**Runtime verification:** Not executed.

**Next step:** Execute Phase 1 (Financial correctness & security) with full numerical regression, authorization, concurrency, and end-to-end payroll lifecycle tests, while continuing active Invoice & Quotation improvements.
