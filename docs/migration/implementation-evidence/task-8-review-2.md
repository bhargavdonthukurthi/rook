### Finding Verdicts

- **Metadata-only advance installments** — **ADDRESSED**. `frontend/src/features/employee-finance/model.ts:232–238` independently falls back to metadata when the optional top-level property is absent. `model.test.ts:205–230` parses an actual metadata-only DTO, verifies count6 and preserves both payload count fields plus unrelated nested metadata.
- **Financial uncertain-write close/reopen reconciliation** — **ADDRESSED for the reviewed failure paths; new shared lifecycle regression below blocks acceptance**. `finance-dialog.tsx:66–68,149–163,461–462,565–584` begins/settles a context-scoped owner and initializes reopened dialogs from its required state. `hooks.ts:32–51` acknowledges a collection read only at the captured owner version. `finance.test.tsx:443–628` covers lost partial repayment across a route change, lost create across close/reopen, and an older GET arriving after a newer failed write. The new owner implementation nevertheless loses its registration under React subscription replay, as demonstrated below.
- **Weekly committed IDs and failed-refresh close/switch/reopen** — **ADDRESSED for the reviewed failure paths; new shared lifecycle regression below blocks acceptance**. `timesheets/week-dialog.tsx:144–170,284–291` retains safe receipts before disposable-lifetime checks and refuses to mount an editor from cached rows while recovery is required. Full employee/week reads acknowledge the captured version (`timesheets/hooks.ts:17–41`). `timesheets.test.tsx:533–627` covers close, worker switch, week switch and route change and checks exactly one Tuesday POST after retry. The registry replay defect below undermines this mechanism in the affected React lifecycle.

### New Breakage in the Fix Diff

- **Important — subscription replay detaches a still-live recovery owner and drops its pending/required state on the next render.** `frontend/src/features/employee-finance/recovery.ts:34–47` prunes a resolved owner as soon as its last subscription cleanup runs, but `subscribe` never restores that owner to the registry. React StrictMode's development effect replay performs subscribe → cleanup → subscribe on the same mounted hook. The second subscription therefore attaches to an object that `findWriteRecovery` cannot find. A subsequent begin/settled updates this detached object, while `useWriteRecovery` calls `writeRecovery` again on render (`recovery.ts:148–157`) and creates a clean replacement with `required=false` and empty receipts. Production's StrictMode wrapper does not itself perform development replay; this confirmed failure applies to the development runtime and the reproduced cleanup/reconnect lifecycle, not a claim that production builds double-run effects. The app enables StrictMode in unchanged `frontend/src/app/main.tsx:64`. The public registry probe and actual React StrictMode probe below both reproduce lost registration/state. Fix owner pruning/reconnection so a subscribed or reconnecting owner remains discoverable, and add a StrictMode lifecycle regression test that begins a write after effect replay and preserves required state/receipts across a render and close/reopen. No new Critical issue found.

### Out-of-Scope Observations

- **Deferred Minor — unchanged same-ID weekly delete replay/receipt lifetime.** The fix report correctly discloses that `frontend/src/features/timesheets/timesheets-page.tsx:552–632` still keeps deletion receipts/done locally. After successful deletion plus failed list refresh, close/reopen can resend cached IDs and lose the original success receipts. This path is outside the fix diff and outside the original save-identity finding, so it does not extend this fix loop. Existing `backend/app/domain.py:3388–3400` verifies each exact ID first and returns404 if already deleted; this is feedback/reconciliation consistency, not a demonstrated duplicate create or deletion of replacement records. Record it in the controller's deferred-minor ledger for final branch review.
- **Unchanged gates:** live backend/provider/storage/security/performance acceptance and inherited source/currency/backend limits remain pending. The full477 and earlier browser matrix remain historical. No new live or exactly-once guarantee is established by memory-only recovery.

### Checks and retained evidence

- Read the 1,568-line supplied immutable `363a9a1d..a54e377b` fix diff in two bounded content passes, plus the fix report and scoped re-review template. A locator pass derived file:line references only. No Git commands, source/index/HEAD mutations, subagents or reported-suite repeats. This report is the only repository/worktree write.
- Located and read actual `artifacts/task8/fix1/covering-accepted.log`:63/63 in seven files; `ready-final-focused.log`:20/20 after the sole readiness amendment; `build-configured-final.log`:strict/configured app build passed with the retained >500kB advisory; `lint-final.log`:no warning/error output; `native.log`:6/6 targeted recovery cases across desktop/mobile. These runs cover the reported scenarios but do not cover subscription replay. Vitest environment/isolation advice remains informational noise; runtime performance is unverified.
- Named focused new risk check: recovery registry cleanup/reconnection under the actual React `useSyncExternalStore` lifecycle. Ran the exact in-memory command below from `/home/bhargav/.codex/worktrees/solohq-react-migration/rook/frontend`. It loads the actual new recovery module, reproduces the hook's registry/subscription sequence, and uses the installed React/ReactDOM/JSDOM. It writes no source/tests and runs no suite. Vite cache was directed to `/tmp`; WebSocket/HMR were disabled. Exit0 and exact output are retained here.

```bash
/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node --input-type=module <<'JS'
import { createServer } from './node_modules/vite/dist/node/index.js';
import { JSDOM } from 'jsdom';
import React, { act, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
const dom=new JSDOM('<div id="root"></div>');
globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const vite=await createServer({configFile:false,root:process.cwd(),cacheDir:'/tmp/task8-review-vite-cache',server:{middlewareMode:true,hmr:false,ws:false},optimizeDeps:{noDiscovery:true,include:[]},esbuild:{jsx:'automatic'}});
try {
 const {writeRecovery,findWriteRecovery}=await vite.ssrLoadModule('/src/features/employee-finance/recovery.ts');
 const c={sessionKey:'review',userId:7,generation:1,orgId:21};
 const store={isCurrent:()=>true,subscribe:()=>()=>{},getSnapshot:()=>({sessionKey:'review',user:{id:7},generation:1,orgId:21})};
 let renderedOwner;
 function Owner(){const recovery=writeRecovery(store,c,'week:7:2026-10-12');renderedOwner=recovery;const state=useSyncExternalStore(recovery.subscribe,recovery.snapshot,recovery.snapshot);return React.createElement('span',null,JSON.stringify(state));}
 const root=createRoot(document.getElementById('root'));
 await act(async()=>root.render(React.createElement(React.StrictMode,null,React.createElement(Owner))));
 const registeredAfterMount=!!findWriteRecovery(store,c,'week:7:2026-10-12');
 await act(async()=>{renderedOwner.begin();renderedOwner.settled([{operation:{kind:'save',label:'Tuesday'},ok:true,id:42}]);});
 console.log(JSON.stringify({registeredAfterMount,renderedState:JSON.parse(document.querySelector('span').textContent)}));
 await act(async()=>root.unmount());
} finally {await vite.close();dom.window.close();}
JS
```

```json
{"registeredAfterMount":false,"renderedState":{"version":0,"pending":false,"required":false,"receipts":[]}}
```

- An earlier smaller actual-module probe directly performed subscribe → cleanup → resubscribe → begin → settled and returned `{"ownerRequired":true,"registered":false,"replacementRequired":false}`. Its first Vite initialization also emitted a sandbox EPERM warning for the default WebSocket port; the successful final probe above explicitly disables WebSockets and produces clean output. That warning did not prevent module execution and is not treated as application breakage.

### Verdict

**Spec compliance: Issues found. Task quality: Needs fixes.**

**Fix round: Original three reviewed failure paths addressed; new Important registry lifetime regression remains open.** The corrected metadata/default and retained-owner mechanisms match the requested fixes, but the confirmed subscription lifecycle loss defeats recovery state and must be corrected before accepting the fix round. The analogous unchanged delete404 observation is deferred and non-blocking.

**Report path:** `/home/bhargav/.codex/worktrees/solohq-react-migration/rook/.superpowers/sdd/2026-10-10-solohq-react-migration/task-8-review-2.md`.
