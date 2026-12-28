# SoloHQ — Workforce & Payroll V2 Final Remediation & Closure Report

**Audit & Implementation Method:** Full source implementation across `rust_api/` and `frontend/` plus regression test additions in `rust_api/tests/domain5_test.rs`.  
**Automated Test Execution:** Not executed (`Verification: PENDING` per `AGENTS.md` verification policy; awaiting developer authorization/execution of `scripts/verify.sh`).  
**Runtime Verification:** Not executed.  
**Final Closure Status:** **NOT CLOSED — REMEDIATION REQUIRED** *(Code & test implementation for Phases 1–5 is complete; closure requires executing `scripts/verify.sh backend` and `scripts/verify.sh frontend` and confirming zero failures).*

---

## 1. Phase 1–5 Acceptance Traceability Matrix (Updated)

| Phase / Requirement | DB Support | Backend Support | API Contract | Frontend Integration | Test Coverage | Runtime Verification | Status | Source References |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **P1: Payroll RBAC tightening (`owner`/`admin`)** | — | `ctx.require_role(&["owner", "admin"])` on 7 payroll/payslip/pay-group/rate-rule mutation routes | 403 for `member`/`viewer`/`cashier` | Role-gated actions | `matrix.rs`, `domain5_test.rs` | Pending | **IMPLEMENTED BUT UNVERIFIED** | [`routes/payroll.rs`](../../rust_api/src/routes/payroll.rs#L105-L396) |
| **P1: Disable `commission`/`hybrid` + fail-closed `payroll.rs`** | Existing rows preserved | Removed from `SUPPORTED_NEW_PAY_TYPES`; explicit `else if` salaried dispatch + `else` `BadRequest` | 400 on new/calc | Removed from `SUPPORTED_NEW_PAY_TYPES` | `domain5_test.rs`, `model.test.ts`, `workforce.test.tsx` | Pending | **IMPLEMENTED BUT UNVERIFIED** | [`employees.rs`](../../rust_api/src/db/employees.rs#L202-L243), [`payroll.rs`](../../rust_api/src/db/payroll.rs#L2110-L2295) |
| **P1: `ONE_TIME` component settlement** | Migration 95 `compensation_component_settlements` | Excluded once settled; settled in `pay_payroll_run`; released in `reverse_payroll_payment` | 409 on double-pay | Preserved | `phase1_to_5_financial_and_security_regression` | Pending | **IMPLEMENTED BUT UNVERIFIED** | [`migrations/mod.rs`](../../rust_api/src/migrations/mod.rs#L4900-L4925), [`payroll.rs`](../../rust_api/src/db/payroll.rs#L1500-L1535) |
| **P1: Optimistic concurrency (`expected_updated_at`)** | `updated_at` | Checked in `save_compensation` & `save_payroll_run_in_transaction` | 409 Conflict on stale token | Sent from `compensationPayload` & `RunDialog` | `phase1_to_5_financial_and_security_regression` | Pending | **IMPLEMENTED BUT UNVERIFIED** | [`employees/model.ts`](../../frontend/src/features/employees/model.ts#L860-L865), [`run-dialogs.tsx`](../../frontend/src/features/payroll/run-dialogs.tsx#L102-L115) |
| **P2: Workforce Settings hydration & collapsed effective date** | `org_workforce_policies` | `list_workforce_policies_handler` returns `effective` | `workforcePoliciesListSchema` | Hydrated from `policyList.data.effective`; `scheduleFuture` toggle | Existing settings tests | Pending | **IMPLEMENTED BUT UNVERIFIED** | [`workforce-settings-section.tsx`](../../frontend/src/features/settings/workforce-settings-section.tsx#L159-L206) |
| **P2: Agreement conflict resolution** | `employee_compensation` | `list_compensation_conflicts`, `resolve_compensation_conflict` | `GET/POST /employees/compensation-conflicts*` | Side-by-side `FormDialog` in Settings | `matrix.rs` | Pending | **IMPLEMENTED BUT UNVERIFIED** | [`employees.rs`](../../rust_api/src/db/employees.rs#L3455-L3744), [`workforce-settings-section.tsx`](../../frontend/src/features/settings/workforce-settings-section.tsx#L1014-L1183) |
| **P2: Payroll pre-flight readiness** | Queries active comps & timesheets | `get_payroll_run_readiness` | `GET /payroll-runs/{run_id}/readiness` | Readiness banner in `RunOwner` | `matrix.rs` | Pending | **IMPLEMENTED BUT UNVERIFIED** | [`payroll.rs`](../../rust_api/src/db/payroll.rs#L3848-L4010), [`run-page.tsx`](../../frontend/src/features/payroll/run-page.tsx#L444-L509) |
| **P3: Schedule templates & revisions (`org_schedule_versions`)** | Migrations 96 & 98 (`org_schedules`, `org_schedule_versions`, `archived_at`, `schedule_id`) | Versioned `save_org_schedule`, archive-safe `delete_org_schedule`, date-scoped `resolve_workforce_policy`, archived-assignment rejection | `GET/POST/PUT/DELETE /org-schedules*` | Schedule Templates UI in Settings + selector in `CompensationDialog` | `phase1_to_5_financial_and_security_regression`, `matrix.rs` | Pending | **IMPLEMENTED BUT UNVERIFIED** | [`migrations/mod.rs`](../../rust_api/src/migrations/mod.rs#L5003-L5063), [`workforce_policy.rs`](../../rust_api/src/db/workforce_policy.rs#L812-L855) |
| **P3: Pay Cycles (`pay_group_id` + `frequency`)** | Migration 96 `payroll_runs.pay_group_id` | Filtered eligibility, fail-closed frequency check, monthly loan dedup across weekly/biweekly runs | `pay_group_id` in run payload | `Pay cycle` selector in `RunDialog` & `CompensationDialog` | Existing `pay_groups` tests | Pending | **IMPLEMENTED BUT UNVERIFIED** | [`payroll.rs`](../../rust_api/src/db/payroll.rs#L1655-L1705), [`run-dialogs.tsx`](../../frontend/src/features/payroll/run-dialogs.tsx#L171-L188) |
| **P3: Costing vs Pay separation (`rate_scope`)** | Migration 96 `pay_rate_rules.rate_scope` | Defaults new rules to `COST`; `resolve_worker_rate_with_scope(..., "COST" vs "PAY")`; returns `rate_scope` | `rate_scope` in `save_pay_rate_rule` | `Rate purpose` selector + confirmation checkbox in `PayRateRulesDialog` | Existing `timesheets` tests | Pending | **IMPLEMENTED BUT UNVERIFIED** | [`pay-rate-rules-dialog.tsx`](../../frontend/src/features/payroll/pay-rate-rules-dialog.tsx#L274-L295), [`timesheets.rs`](../../rust_api/src/db/timesheets.rs#L1031-L1145) |
| **P4: Proration, D3 split-period, daily OT & provenance** | Migration 96 `proration_strategy` | 5 strategies, single-denominator split + remainder reconciliation, daily OT, `rate_provenance` | `proration_strategy` in policy API | Selector in Workforce Settings + expandable provenance in `PayslipPage` | Existing tests | Pending | **IMPLEMENTED BUT UNVERIFIED** | [`payroll.rs`](../../rust_api/src/db/payroll.rs#L2360-L2535), [`payslip-page.tsx`](../../frontend/src/features/payroll/payslip-page.tsx#L467-L522) |
| **P5: Adjustment Runs (`ADJUSTMENT`)** | Migration 97 `run_type`, `parent_run_id`, `payroll_adjustment_items` | Delta calc, `UNIQUE` settlement, parent reversal guard, mandatory reason | `run_type`, `parent_run_id`, `adjustment_items` | `Create adjustment run` workflow + parent banner in `RunPage` | `phase1_to_5_financial_and_security_regression` | Pending | **IMPLEMENTED BUT UNVERIFIED** | [`payroll.rs`](../../rust_api/src/db/payroll.rs#L1420-L1622), [`run-page.tsx`](../../frontend/src/features/payroll/run-page.tsx#L848-L952) |
| **P5: Safe Bulk Approve Timesheets** | `timesheets` | `safe_bulk_approve_timesheets_handler` (max 200, dedup, `SUBMITTED` only) | `POST /timesheets/bulk-approve` | Wired into `WeekConfirm` in `TimesheetsPage` with skipped-reason summary | `phase1_to_5_financial_and_security_regression`, `matrix.rs` | Pending | **IMPLEMENTED BUT UNVERIFIED** | [`routes/timesheets.rs`](../../rust_api/src/routes/timesheets.rs#L384-L442), [`timesheets-page.tsx`](../../frontend/src/features/timesheets/timesheets-page.tsx#L1484-L1495) |
| **P6–P7: Commission, Hybrid, Shifts, Statutory** | — | Blocked / deferred | — | Hidden / disabled | — | — | **INTENTIONALLY DEFERRED** | [`WORKFORCE-PAYROLL-V2-AUDIT.md`](./WORKFORCE-PAYROLL-V2-AUDIT.md#L438-L443) |

---

## 2. Modified Files & Migrations Summary

- **Migrations:** `95` (`compensation_component_settlements`), `96` (`org_schedules`, `proration_strategy`, `schedule_id`, `pay_group_id`, `rate_scope`), `97` (`run_type`, `parent_run_id`, `adjustment_reason`, `payroll_adjustment_items`), `98` (`org_schedule_versions`, `org_schedules.archived_at`).
- **Backend (`rust_api/`):** `src/migrations/mod.rs`, `src/db/employees.rs`, `src/db/payroll.rs`, `src/db/workforce_policy.rs`, `src/db/timesheets.rs`, `src/routes/employees.rs`, `src/routes/payroll.rs`, `src/routes/workforce_policy.rs`, `src/routes/timesheets.rs`, `src/routes/mod.rs`, `tests/tenancy_support/matrix.rs`, `tests/domain5_test.rs`.
- **Frontend (`frontend/`):** `src/api/employees.ts`, `src/api/payroll.ts`, `src/api/workforce-policy.ts`, `src/api/timesheets.ts`, `src/features/employees/model.ts`, `src/features/employees/compensation-panel.tsx`, `src/features/employees/model.test.ts`, `src/features/employees/workforce.test.tsx`, `src/features/settings/schemas.ts`, `src/features/settings/workforce-settings-section.tsx`, `src/features/payroll/model.ts`, `src/features/payroll/run-dialogs.tsx`, `src/features/payroll/run-page.tsx`, `src/features/payroll/pay-rate-rules-dialog.tsx`, `src/features/payroll/payslip-page.tsx`, `src/features/timesheets/timesheets-page.tsx`.

---

## 3. Verification Handoff

Run the repository-approved verification commands to close Phases 1–5 and return focus to Invoice & Quotation:

```bash
scripts/verify.sh backend
scripts/verify.sh frontend
```
