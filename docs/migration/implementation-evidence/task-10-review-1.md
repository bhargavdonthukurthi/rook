### Spec Compliance

- ❌ Issues found: the new dashboard does not meet the mandatory ≥48px coarse-pointer target requirement (`frontend/AGENTS.md:21`, rule15): its shortcut and read-destination links render at 20px high (`frontend/src/features/dashboard/dashboard-page.tsx:345`, `:366`, `:407`, `:410`). The committed benchmark sampler also requires an ephemeral plan-scratch input instead of the preserved provenance, so the promised reproducibility does not survive scratch deletion (`frontend/scripts/benchmark-releases.mjs:338–345`). See Important findings R1 and R2.
- ✅ The verifiable local Task10 scope is otherwise implemented: actual typed dashboard API and lazy guarded route (`frontend/src/api/dashboard.ts:4–40`; `frontend/src/app/router.tsx:127–148`); separate saved-currency groups, UTC-created-month/draft-inclusive monthly billing and distinct locked/matured predicates (`frontend/src/features/dashboard/model.ts:13–59`); fixed organization-currency goal (`frontend/src/features/dashboard/dashboard-page.tsx:265–328`); actual shared table, money/date/status and loading/error presentation (`frontend/src/features/dashboard/dashboard-page.tsx:52–155`, `:458–477`). No backend/schema/Flutter source change appears in the supplied package.
- ✅ Default org-root navigation resolves after workspace data and modules load, with source-ordered module visibility, retained aliases and Team fallback; direct disabled/unknown pages return to the workspace root (`frontend/src/app/workspace.tsx:100–108`, `:166–204`; `frontend/src/app/workspace-landing.test.tsx:14–73`). Login/create/restore/picker consumers point to that root (`frontend/src/auth/login-page.tsx:29–57`; `frontend/src/features/organizations/create-page.tsx:51`; `deleted-panel.tsx:34`; `picker-page.tsx:41`).
- ✅ Local validation/evidence is scoped honestly: final native comparisons have real screenshot assertions with no update flag, and final full results are distinguished from prior failures/creation-only outputs (`frontend/e2e/integration.spec.ts:80–104`; `frontend/playwright.integration.config.ts:7`; `docs/migration/implementation-evidence/artifacts/task10/browser-landing-final.log:1–21`; `full-suite-final.log:1–14`; `docs/migration/implementation-evidence/task-10-report.md:65–89`). The 38 inventory and 54 parity rows retain pending live acceptance rather than promote fixture coverage to certification (`docs/migration/migration-inventory.csv:2–39`; `docs/migration/functional-parity.csv:2–55`).
- ⚠️ Cannot verify from this task diff: whole-branch correctness of all previously migrated workflows/producer reports, all original source actions across Tasks1–9, or completion of controller whole-branch review. The reconciliation references those producer reviews; this gate does not independently re-audit them (`docs/migration/implementation-evidence/task-10-report.md:91–99`). Controller should carry those accepted reports and this review into the separate branch gate.
- ⚠️ Cannot verify here, deliberately user-owned: actual password/Google/refresh/multitab/tenant/role behavior, current deployed-backend compatibility, PII omission preservation, legacy compensation exponents, employee-file relationships, compensation atomicity, downstream payroll/finance persistence, uncertain-write real effects, OCI/file/PDF fidelity, actual historical draft ownership, screen readers/devices, hosting/CDN/SW behavior and authenticated cross-framework performance. These remain concrete acceptance gates in `docs/migration/FINAL_READINESS.md:15–28`; local fixtures do not discharge them. No credentials or live test writes were requested.
- ⚠️ Remote GitHub Actions and cross-platform zero-pixel baseline behavior were not run in this review; retain that gate (`.github/workflows/ci.yml:61–98`; `frontend/e2e/integration.spec.ts-snapshots/README.md:1`). Existing backend/Flutter jobs are retained in diff context; no old suites were repeated.
- ⚠️ Anonymous metrics are bounded evidence, not complete performance acceptance: Flutter native LCP, INP, real API latency and full-process memory are unavailable, and its fresh SDK-resolved transient dependencies differ from the historical lock (`docs/migration/BENCHMARK_RESULTS.md:7–25`). The documents disclose this accurately and make no speed-improvement claim.

### Strengths

- The financial implementation respects the actual producer rather than the legacy mixed scalars. `groupedInvoiceMetrics` uses stored minors and exact status/UTC predicates, while `maturedRetentions` remains separate; tests distinguish issue date from creation month, month boundary, draft/void/quote exclusions and 0/2/3-exponent currencies (`frontend/src/features/dashboard/model.ts:13–59`; `model.test.ts:5–70`). Focused unchanged producer inspection of `backend/app/domain.py:2845–2903` confirmed those predicates. Failed full invoice reads leave authoritative dashboard KPIs usable and do not display a false monthly/held zero (`dashboard-page.tsx:149–156`, `:230–244`, `:269–281`; `dashboard.test.tsx:191–218`). The extra full-list cost and scalar-display difference are disclosed (`docs/migration/FINAL_READINESS.md:7`).
- The draft bridge has a meaningful ownership boundary: no storage content before attestation, exact key plus org/document/kind match, schema/size/table checks, current-context guards, no old-key deletion and no server autosave (`frontend/src/domain/legacy-draft.ts:30–97`; `frontend/src/features/documents/document-editor.tsx:451–521`). Both browser envelope kinds and cancellation/rejection are covered (`frontend/e2e/integration.spec.ts:124–230`); the old format's absent user ID remains an explicit limitation (`docs/migration/FINAL_READINESS.md:9`).
- Critical POST changes add one opaque key to the existing request rather than alter DTOs or introduce an application retry loop (`frontend/src/api/billing.ts:98–281`; `documents.ts:35–130`; `critical-posts.test.ts:54–71`). Focused unchanged inspection of `frontend/src/api/client.ts:73–168` and `backend/app/idempotency.py:32–100` confirms the key is reused within one send/re-authentication closure and the backend capability actually exists. The real current-role/concurrency boundary is retained in `docs/migration/FINAL_READINESS.md:11`, rather than described as exactly once.
- Weekly-delete receipts now belong to the context-owned page, retain successful IDs across dialog closure and replace earlier failed receipts on subsequent success (`frontend/src/features/timesheets/timesheets-page.tsx:70`, `:93–94`, `:512–537`, `:609–632`; `timesheets.test.tsx:622–699`). The report correctly revises the old unproven replay/404 diagnosis to observed feedback loss (`docs/migration/implementation-evidence/task-10-report.md:27`).
- The native evidence checks layout geometry, actual configured UI, exact screenshots, axe, mobile focus restoration and zoom; final desktop-light/mobile-dark images visibly show the requested compact overview and two-column desktop arrangement (`frontend/e2e/integration.spec.ts:3–121`; final baseline PNGs). Raw final benchmark distributions contain exactly 10 cold and 10 warm samples per framework; arithmetic checks matched raw navigation and Script CDP byte totals, and the durable resolved-lock hash matched recorded provenance (`docs/migration/implementation-evidence/artifacts/task10/benchmark-final/distributions.json:1`; `samples.json:1`; `artifact-hashes.json:1`).

### Issues

#### Critical (Must Fix)

- None found in the reviewed task scope.

#### Important (Should Fix)

- **R1 — Make new dashboard action links usable on touch screens.** `frontend/src/features/dashboard/dashboard-page.tsx:345–347`, `:366–370`, `:407–410` render naked `Link` elements. Shared coarse/mobile target sizing applies only to `.button`, `.icon-button`, `.input`, `.nav-link`, and `.sort-button` (`frontend/src/design-system/tokens.css:740–750`), so these links do not receive the required 48px minimum. A focused Chrome156 probe against the final configured artifact, viewport390×844 with `isMobile:true, hasTouch:true`, confirmed `(pointer: coarse)` and 20px heights for New invoice, New quote, Record payment, Manage clients, Open projects, Add employee, View all invoices, View all quotes and Team & Accounts. The shortcut rows also have only the shared 8px gap, increasing adjacent-target selection risk. This is an explicit frontend accessibility requirement and local integration defect, not an unverified real-device concern. Use a shared link/button variant or another shared accessible action primitive with ≥48px coarse targets, including the equivalent letters/stamper/viewer actions; add a geometry assertion with actual touch emulation. Re-review any affected visual baselines and compare without the update flag.

- **R2 — Remove the benchmark's required scratch-only input.** `frontend/scripts/benchmark-releases.mjs:338–345` always reads `.superpowers/sdd/2026-10-10-solohq-react-migration/artifacts/task10/flutter-build-context/resolved-pubspec.lock`. A clean checkout or the planned scratch deletion does not contain that input, even though its durable copy is preserved in `docs/migration/implementation-evidence/artifacts/task10/flutter-build-context/resolved-pubspec.lock`. The documented commands build the two release artifacts and invoke the sampler, but never restore/create this particular scratch provenance file (`frontend/README.md:47–56`; `docs/migration/BENCHMARK_RESULTS.md:21–23`). Thus a successful 40-navigation run and rollback still fail while writing hashes, before `samples.json`/`distributions.json` are persisted (`benchmark-releases.mjs:325–354`). This blocks the explicitly promised reproducible evidence after scratch cleanup. Resolve provenance from an explicit caller-supplied/current-build context, with a documented durable archival option for the accepted artifact; validate required inputs before starting expensive samples. Do not silently label a newly rebuilt Flutter artifact with an unrelated historical lock. A focused clean-input/path test is sufficient; repeating all 40 measurements solely for this path repair is unnecessary.

#### Minor (Nice to Have)

- **R3 — Retain the already-disclosed bundle/tooling debt.** The final configured build still emits the >500kB chunk warning (`docs/migration/implementation-evidence/artifacts/task10/build-landing-accepted.log:135–138`), and Storybook reports chunk and plugin-timing advisories (`storybook-final-accepted.log:177–200`). These are disclosed rather than hidden (`docs/migration/implementation-evidence/task-10-report.md:89`); they do not invalidate passing exits or justify unrelated optimization in this task. Keep them in the final branch debt/readiness report and avoid calling all tool output pristine. The anonymous measurements do not answer representative authenticated lazy-engine costs.

### Checks and review boundaries

- Immutable review target: BASE `f7ff15e9aa972b61a39a3ad24db2053a3d03886b`, HEAD `247b824b57a7064f92ca039bebbf24dbb8538c26`, supplied package `review-f7ff15e9..247b824b.diff`. Reviewed in bounded passes, separating authored runtime/scripts/tests/docs from generated/raw provenance. No Git diff regeneration, checkout/index/HEAD mutation, subagent dispatch, backend process, external service action or reported suite rerun.
- Named unchanged checks: dashboard predicate/source-order risk → `backend/app/domain.py:2845–2903`, `lib/screens/home_shell.dart:90–157`; legacy serializer/date/envelope/schema compatibility risk → `lib/services/draft_store.dart:17–43`, `lib/models/models.dart:2287–2330`, `frontend/src/domain/document.ts:21–76`, `:175–194`, `draft-store.ts:46–121`, `custom-table.ts:4–25`; same-key transport/real middleware risk → `frontend/src/api/client.ts:73–168`, `backend/app/idempotency.py:32–100`; touch-target inheritance risk → `frontend/src/design-system/tokens.css:625–629`, `:740–750`. Workspace and timesheet hunks ended mid-function/omitted owning wrappers, so focused source context was read at `frontend/src/app/workspace.tsx:28–85` and `frontend/src/features/timesheets/timesheets-page.tsx:55–62` to confirm session/generation/org keyed remount ownership. No broader unchanged-code crawl.
- Evidence inspection, not rerun: final full579/68files, native16/no-update, lint, CORS5 and covering29 logs were located at their reported durable paths. Raw benchmark arithmetic checked sample counts and equality of raw navigation/CDP Script-byte vectors against stored distributions; final artifact entry hash matched the probe build. Viewed final desktop-light/mobile-dark dashboard baseline PNGs. Earlier failed/assertion/creation-only results remain separately labelled.
- Focused R1 probe: initial sandbox-only attempt could not reach its local servers; the authorized escalated localhost-only probe succeeded. The servers and browser were stopped afterward. It wrote no checkout files, used test-only local fixture identity and made no live backend/provider requests. This is the only browser validation newly executed by this reviewer.

Reproduction of the successful R1 probe (run from `frontend`; prepend the existing Node/pnpm runtime PATH if needed):

```bash
node --input-type=module <<'JS'
import {spawn} from 'node:child_process';
import {chromium} from '@playwright/test';
const children = [
  spawn(process.execPath,['e2e/integration-server.mjs'],{stdio:'inherit'}),
  spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--outDir','dist-integration','--host','127.0.0.1','--port','4178','--strictPort'],{stdio:'inherit'})
];
let browser;
try {
  for (const url of ['http://127.0.0.1:4182/health','http://127.0.0.1:4178']) {
    let ok=false;
    for(let i=0;i<60;i++) {
      try { ok=(await fetch(url)).ok; } catch {}
      if(ok) break;
      await new Promise(r=>setTimeout(r,100));
    }
    if(!ok) throw Error('Probe server unavailable');
  }
  browser=await chromium.launch({headless:true,executablePath:'/tmp/rook-migration-browsers/chromium-1248/chrome-linux64/chrome'});
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const page=await context.newPage();
  await page.goto('http://127.0.0.1:4178/org/21/dashboard');
  await page.getByLabel('Email or username').fill('owner');
  await page.getByLabel(/^Password/).fill('password');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.getByRole('heading',{name:'Command Center'}).waitFor();
  console.log(JSON.stringify(await page.evaluate(()=>({
    coarse:matchMedia('(pointer: coarse)').matches,
    links:[...document.querySelectorAll('main a')]
      .filter(a=>['New invoice','New quote','Record payment','Manage clients','Open projects','Add employee','Edit Org Details','View all invoices','View all quotes','Team & Accounts'].includes(a.textContent.trim()))
      .map(a=>({name:a.textContent.trim(),height:a.getBoundingClientRect().height,width:a.getBoundingClientRect().width,className:a.className}))
  })),null,2));
} finally {
  if(browser) await browser.close();
  for(const child of children) child.kill('SIGTERM');
}
JS
```

Observed output (`coarse:true`; all listed className values empty):

| Link | Height px | Width px |
|---|---:|---:|
| Edit Org Details | 48 | 102.109375 |
| New invoice | 20 | 80.859375 |
| New quote | 20 | 71.703125 |
| Record payment | 20 | 108.421875 |
| Manage clients | 20 | 100.375 |
| Open projects | 20 | 93.046875 |
| Add employee | 20 | 95.171875 |
| View all invoices | 20 | 324 |
| View all quotes | 20 | 324 |
| Team & Accounts | 20 | 324 |

Probe artifact: `/assets/index-CapETLdD.js`, SHA256 `fb42b5a54bb1f47a910a504e909b435a069384ecfbe10e1df274f6ded4a4f49e`, matching retained final benchmark provenance. Do not use broad suites to reproduce R1; add a focused actual coarse-pointer target assertion and cover the shared primitive fix.

### Assessment

**Task quality:** Needs fixes.

**Reasoning:** The local integration is substantial, source-backed and unusually careful about financial predicates, ownership and evidence limits. Two bounded defects remain in required local deliverables: mobile action targets and scratch-independent benchmark reproduction. They can be repaired without backend changes or live acceptance; user-owned readiness gates and the separate whole-branch review remain open.
