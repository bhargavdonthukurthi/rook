# Task 2 — Authentication, typed API, organization shell and team

Implemented on `codex/solohq-react-migration`, base `4a8031245fdfe4270c665572d37bd01935dc9082`. Scope is `frontend/` only. Existing Flutter, backend, schema, deployment, provider configuration and controller-owned migration documents are unchanged. This report is an ignored local orchestration artifact. No subagents/reviewers were spawned by this implementer. No whole-migration acceptance claim is made.

## Source comparison and delivered workflows

Read Task 2 brief first, then Task 2 source notes, Task 1 shared-interface report and implementer instructions. Read repository AGENTS/CHATGPT/ARCHITECTURE, frontend policy and approved migration architecture/design. Inspected Flutter `auth_service`, `session`, `api_client`, database organization/team adapters, auth gate/login/org picker/create/deleted-org/team/home shell, Firebase public configuration and error sanitizer. Inspected backend main auth/org/team/module routes, request schemas, auth rotation, context, domain presets/membership/password restrictions, organization serialization and tenant restoration.

`frontend/openapi.snapshot.json` is an exact copy of the approved local `docs/migration/openapi.snapshot.json`; both SHA256 hashes are `6ff68b9e3ce54da732b9ca7fbbb50f2e0b9a89520b037bc131faa2132ece76cc`. `scripts/generate-api.mjs` generates/Prettier-formats typed request DTOs in `src/api/generated.ts`; `pnpm generate:api` reproduces them. Broad dictionary responses in the snapshot are validated by explicit Zod adapters based on backend source rather than fabricated response interfaces.

Delivered:

- `src/api/{client,errors,contracts,generated,organizations,team}`: real fetch-only JSON, multipart and authenticated blob transport, abort propagation, runtime response schemas, safe status/422 field errors and bounded authentication retry. Body/context are captured before delivery, including multipart entries. Auth retry never changes the original request tenant or submitted JSON.
- `src/auth/{session,provider,google,login-page,permissions,form-errors}`: bootstrap/password login/logout, configured lazy Firebase popup and backend exchange, silent provider cancellation, explicit storage-failure feedback, atomic rotating refresh/session pair, session/user/generation/org query keys, cross-tab locking, stale-response rejection and role-boundary invalidation.
- `src/features/organizations/{presets,picker-page,create-page,deleted-panel}`: validated active membership selection, preset/module/company creation, recently deleted listing/reload/error and real restore followed by `/auth/me` revalidation. Restored/created IDs become active only after they appear in authoritative memberships. Account-level operations use a captured session context with null org.
- `src/features/team/{schemas,member-dialogs,team-page}`: actual member add (including optional new password/HR profile fields), change role, supplied/generated password reset and confirmed removal. One DataTable supports full-array client sorting/filtering/pagination with URL state. The same screen serves `/org/:orgId/team` and `/org/:orgId/settings/team`.
- `src/app/{router,workspace,workspace-context,module-registry,main}`: authenticated routing and URL membership validation before scoped reads; module/profile loading/error/retry states; real org switch/theme/account shell. Missing/invalid API configuration renders the honest Setup entry with no requests. All other module URLs explicitly report pending React migration and expose no business mutations.
- Shared `InlineAlert` with actual login/organization/team/copy feedback consumers; all-tone Foundation story, unit behavior test and semantic token styling. Shared Task 1 component signatures remain unchanged.
- Test-only MSW fixtures and targeted production-preview browser harness. Exact Firebase `13.0.0` and dev-only MSW `3.0.3` are locked. Only esbuild builds are allowed; Firebase util/protobuf build hooks explicitly remain disabled.

## Source-specific behavior retained

Backend refresh returns only `{tokens}` and revokes the old refresh session before issuing a new `session_id` plus refresh/access token. Refresh single-flight persists the NEW refresh/session pair atomically; access tokens remain in memory. Delayed old-token 401s reuse an already rotated access token. There is one authentication retry, no infinite refresh and no automatic business mutation retries. Logout clears identity/cache/storage/requests immediately and attempts revocation of the latest persisted pair, including rotations from another tab.

Saved and URL org IDs are checked against `/auth/me`; foreign IDs are never selected and foreign URLs never make scoped reads. Every tenant request/query captures session lineage, user, generation and org. Switch/logout cancel requests and clear Query caches; workspace trees keyed by lineage/generation/org destroy revealed values and unsaved in-memory forms. This does **not** delete Flutter storage or unrelated future persisted per-tenant business drafts. A refresh occurring during a same-account org change may safely retain the rotated pair while the old business request is discarded. Logout/new-login epoch changes reject late refresh/identity completion.

Role policy matches backend rank restrictions: only owners grant/manage equal-or-higher roles; admins can manage/grant only lower ranks. Last owner cannot be removed/demoted. Owners may self-demote/remove when another owner remains; admins cannot manage themselves because their rank is equal. Role/removal mutations refresh authoritative identity; role/membership changes invalidate old contexts and reset mounted UI. Server validation still arbitrates concurrent last-owner changes and global-account multi-org password resets. Password reset results are local dialog state, not cache/persistence, and disappear on close/switch/logout. Null identity/member emails remain null or display “Not provided”; no identity is invented.

Validation preserves source constraints: login is email-or-username min1/max200, not an EmailStr; member email min3/max254, no new `.email()` validator; organization email remains an unrestricted backend string. Reset password is blank (server-generated) or min8/max1024. New company currency sends supported codes rather than symbol-only formatting. Preset defaults follow backend-authoritative definitions, including custom’s registered timesheets/payroll. Team is always enabled; onboarding preserves Flutter’s dashboard core checkbox behavior.

Navigation retains Flutter’s timesheets OR employees OR projects and payroll OR employees aliases. They are visibility aliases, not authorization grants: actual future route adapters must follow backend route module checks. Profile/module request failures show retry feedback instead of rendering arbitrary entitled modules. The shell never calls pending feature mutation APIs.

Raw backend `detail/msg/input/context`, passwords/tokens/provider exception text are not displayed or logged. Safe exact public denial messages and status-specific generic messages are used; 422 field paths/types map to safe messages and do not expose echoed inputs. Invalid successful JSON/schema responses become 502; connectivity errors remain status0. JSON without a schema returns `unknown` at the transport boundary.

## Shared interfaces for later tasks

```ts
// src/api/client.ts
RequestContext = Readonly<{
  sessionKey: string; generation: number; userId: number | null; orgId: number | null;
}>;
new ApiClient(baseUrl: string, auth?: AuthTransport);
api.request<T>(path, { context?, method?, body?, schema: z.ZodType<T>, signal?, query?, ... }): Promise<T>;
api.request(path, { response: 'blob', context?, signal?, ... }): Promise<Blob>;
api.request(path, { response: 'void', context?, signal?, ... }): Promise<void>;
api.request(path, optionsWithoutSchema?): Promise<unknown>;
api.cancelAll(): void;
apiBase(base): string; // appends /api/v1 once; rejects credentials/query/hash/non-http(s)

// src/api/errors.ts
ApiError extends Error { readonly status; readonly fieldErrors; }
safeMessage(error): string;
isAbort(error): boolean;
staleRequest(): DOMException; // name AbortError

// src/auth/session.ts and provider.tsx
new SessionStore({ baseUrl, storage, queryClient, google?, lock? });
store.api: ApiClient;
store.getSnapshot(): SessionState;
store.subscribe(listener): unsubscribe;
store.capture(orgId?): RequestContext; // provided org must be valid AND selected
store.isCurrent(context): boolean;
store.bootstrap(): Promise<void>;
store.login(email, password): Promise<void>;
store.googleLogin(): Promise<void>;
store.logout(): Promise<void>;
store.switchOrg(orgId): void;
store.refresh(context?): Promise<string>; // bounded transport hook
store.refreshOrgs(activate?): Promise<void>;
queryKey(context, resource, ...dependencies): readonly unknown[];
AuthProvider({ store, children, bootstrap?: boolean }); // bootstrap defaults true
useAuth(): { store, session };
browserPersistence(): { storage, lock? };

// SessionState status = bootstrapping | anonymous | authenticated | error
// user: User|null; organizations: readonly OrgRef[]; orgId:number|null;
// sessionKey, generation, safe error?, storageWarning?
// Persist only AUTH_STORAGE_KEY='solohq.auth.v1' refresh pair+lineage;
// ORG_STORAGE_KEY='solohq.org.v1' is revalidated preference.

// src/app/workspace-context.tsx
useWorkspace(): { context, organization, modules: readonly string[], role };
// Children only mount after validated selection/profile/modules.

// src/design-system/inline-alert.tsx (also exported from shared index)
InlineAlert({tone?:'error'|'success'|'info'|'warning',title?,children,action?});
// error → assertive alert; others → polite status. No transient timers.
```

`organizationsApi` and `teamApi` accept `(api, context, ...)`; `orgPath(context)` builds tenant paths from the captured org. Later features should keep adapters in `src/api`, use runtime response schemas and `queryKey`, and never infer permission from navigation/badge tone.

## TDD and verification evidence

Runtime: Node `24.19.0`, pnpm `11.25.0`, bundled runtime PATH from brief, `/tmp/solohq-pnpm-store`. Chromium `/tmp/rook-migration-browsers/chromium-1234/chrome-linux64/chrome`. Network/dependency and Git writes used authorized escalations; no production/provider writes.

1. Initial transport/session RED: 8 tests failed against valid empty runtime stubs. Seven reported missing login/Google behavior; the dependent in-flight-login gate timed out while the stub never sent a request (with an expected stub assertion rejection). Real implementation made focused GREEN8/8.
2. Supplemental delayed401 RED: old-token response arriving after rotation triggered 2 refreshes instead of1. Reuse-current-access-token fix made it GREEN. Real multipart verification initially exposed jsdom FormData vs Node fetch realm mismatch; transport test uses Node environment’s real FormData/Blob/fetch, with no production workaround.
3. Organization/team UI RED9/9 against valid pending route stub. Implemented all workflows; first pass5/9 GREEN. Remaining test failures were jsdom media-query support and required label exactness. Test-only media-query fixture and regex label queries corrected these without changing actual source validation. Corrected UI+InlineAlert GREEN10/10.
4. InlineAlert RED: no alert/status/action against empty valid component. Implementation gives assertive errors and polite success; real consumers and story added.
5. Focused integration GREEN26/26 includes UI11, session13, transport2: restore/create revalidation, all4 team APIs,422 dialog retained safely, multi-org reset denial, owner self-demotion→viewer controls removed, stale profile/module completion, retryable bootstrap503 and cross-tab serialized refresh.
6. Cross-tab logout RED: revoked `session-first` instead of externally rotated `external-session`; fixed by snapshotting latest persisted pair before local cleanup. Mutation-body RED: authentication retry submitted changed draft; fixed snapshotting serialized JSON/multipart values at request start. Focused session GREEN15/15.
7. Malformed successful JSON RED: error status0 rather than502; fixed safe response decoding. Typed transport overloads now enforce schema for typed JSON.
8. Browser first run4 failures: exact password label query included a required marker. Corrected locator. Fresh configured production-preview browser run **4/4 passed in10.1s**, 390/1440 light/dark: real login→picker→team, last-owner controls, add-dialog cancel/focus, compact navigation focus/Escape, viewer switch/form clearing and logout. **0 axe violations** on tested team surface; no document horizontal overflow. Screenshots locally inspected at390 dark and1440 light. Narrow entity table uses the existing shared horizontal-scroll container; actions remain reachable by horizontal scrolling.

Final required verification:

- `pnpm --dir frontend test`: **63/63 passed,9 files**,6.06s. No skipped tests/unhandled errors.
- `pnpm --dir frontend build`: **exit0**, strict `tsc --noEmit` and production Vite build,705ms Vite phase.
- `pnpm --dir frontend lint`: **exit0,0 warnings**. Initially the separate ignored `dist-identity` browser output was accidentally linted; adding it to artifact ignore restored source-only lint. Source lint had also caught Node URL/Buffer imports and the control-character regex, corrected before final checks.
- `VITE_API_BASE_URL=http://127.0.0.1:4181 pnpm --dir frontend exec vite build --outDir dist-identity`, then `SOLOHQ_CHROMIUM_PATH=... pnpm --dir frontend test:e2e:identity`: **4/4 passed**. Both browser/API servers bind loopback; fixture HTTP delegates to MSW; MSW is never bootstrapped/imported by production app code.
- Snapshot hash comparison matches. Production bundle text check found no fixture browser token, mockServiceWorker or RED stub marker. `git diff --check` exits0.

Full suite ran once at completion; iterations used focused test files. Final lint was repeated only to correct artifact-ignore/codegen-tooling errors. Existing Task1 foundation e2e selection stays separate; full Storybook/foundation browser suite was not unnecessarily repeated. New InlineAlert story is included in strict TypeScript build, but no fresh full Storybook build is claimed.

## Live gates and limitations

Live staging password login, Google popup/provider configuration/exchange, real tenant/team data and cross-tab tests against a deployed rotating backend are **pending**. No authorized staging credentials or configured provider deployment was available. Fixture compatibility/browser checks are not staging or production acceptance. Google is explicitly unavailable when public Firebase settings are absent, and no Firebase business account is created by frontend code.

Browser-readable refresh persistence retains XSS exposure as an explicit backend-compatible boundary; it is not an HttpOnly improvement. Web Locks serialize origin-local refresh, while unsupported browsers use tab-local storage. Flutter credential/draft keys are neither migrated nor deleted. No persistent server-cache storage. Storage failures leave the current tab usable but cannot guarantee persisted sign-out across a browser that refuses storage writes; the user receives persistence feedback.

The baseline ESLint10/jsx-a11y peer declaration mismatch remains as Task1 documented; executed lint passes. Browser wrappers emit nonfatal FORCE_COLOR/NO_COLOR warnings. Disabled Firebase util/protobuf install hooks and exact dependencies have successful TS/Vite/browser evidence for the used app/auth APIs, not every Firebase product.

Future business screens, settings/module mutation UI, financial/PDF/import workflows and whole-migration acceptance remain pending. No backend/Flutter tests, live deployment, provider writes, production cutover or performance-improvement claims belong to this scoped frontend task.

## Commit/self-review

Only `frontend/` is staged/committed. Controller plan correction remains unstaged. Snapshot/DTO generation, runtime schemas, scoped adapters, cancellation/cache/form boundaries and real all4 team actions reviewed. Final staged diff check and commit SHA are recorded below after the authorized scoped Git write.

- Commit: `f39de49f3fd41a7bc42bd4ae0b6b1f16634717c1` — `feat(frontend): connect auth organization and team workflows`.
- `git diff --cached --check` passed before commit. Post-commit name inspection confirms all47 committed paths are under `frontend/`.
- Post-commit `git status --short` contains only the controller's unstaged `docs/superpowers/plans/2026-10-10-solohq-react-migration.md` change. This local SDD report is intentionally outside the scoped frontend commit.
