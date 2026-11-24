# Rust parity: document templates, customer template defaults, client `tax_id`, composed letters

Scope (owner decision): only the endpoints created or changed for the React document-template work get a Rust (`rust_api/`) equivalent.
The FastAPI service stays the source of truth: `backend/app/routes_document_templates.py`, `document_templates.py`,
`template_validation.py`, `main.py` (letters, attachments), `domain.py`, `schemas.py`, `migrations.py` (39 to 43), `events.py`.
Contract: `ARCHITECTURE.md` §10.8, §10.9 and `docs/retail-api-contract.md`.

**Nothing in this change has been compiled or run.** There is no Rust toolchain on the machine and the owner asked us not to install
one. Everything was desk-checked against the existing `rust_api` style; the list of things that may not compile is in section 4.

No Python, `frontend/` or `lib/` file was touched. Python bugs found: section 6.

## 1. Route table

All paths are under `/api/v1/organizations/{org_id}`. "Roles / modules" is what `org_context.rs::authorize` enforces (the Rust twin of
`context.org_context`): user row (401), membership (404), role (403), then modules (403 only when `MODULE_ENFORCEMENT=enforce`, otherwise a
`module.access_denied_shadow` log line, exactly like Python's default `log` mode).

| FastAPI route | Rust handler | Roles / modules | Status |
| --- | --- | --- | --- |
| `GET /document-templates` | `routes::document_templates::list_document_templates` | READ | done |
| `POST /document-templates` | `create_document_template` | MANAGE | done |
| `GET /document-templates/usage` | `get_document_template_usage` | READ | done |
| `PUT /document-templates/defaults/{kind}` | `set_document_template_default` | MANAGE | done |
| `GET /document-templates/{template_id}` | `get_document_template` | READ | done |
| `PUT /document-templates/{template_id}` | `update_document_template` | MANAGE | done |
| `DELETE /document-templates/{template_id}?version=` | `delete_document_template` (204) | MANAGE | done |
| `GET /document-templates/{template_id}/versions` | `list_document_template_versions` | READ | done |
| `GET /document-templates/{template_id}/versions/{version}` | `get_document_template_version` | READ | done |
| `POST /document-templates/{template_id}/versions/{version}/restore` | `restore_document_template_version` | MANAGE | done |
| `GET /clients/{client_id}/template-defaults` | `get_client_template_defaults` | READ + module `clients` | done |
| `PUT /clients/{client_id}/template-defaults` | `set_client_template_default` | MANAGE + module `clients` | done |
| `GET /clients` (+ `tax_id`) | `routes::clients::list_clients` | ORG roles (cashier too) + `clients` | done (now authorized; full row incl. `tax_id`) |
| `POST /clients` (+ `tax_id`) | `create_client` | EDIT + `clients` | done |
| `PUT /clients/{client_id}` (+ `tax_id`, keep-if-absent) | `update_client` | EDIT + `clients` | done |
| `DELETE /clients/{client_id}` (clears customer template defaults) | `delete_client` | MANAGE + `clients` | partial: defaults cleanup and 404 added; the Python 409 guards (walk-in customer, account entries, goods) are not ported |
| `GET /letters` | `routes::letters::list_letters` | READ + `letters` | done |
| `GET /letters/{letter_id}` | `get_letter` | READ + `letters` | done |
| `POST /letters` (multipart) | `create_letter` | EDIT + `letters` | partial: works while object storage is not configured; **501 `TODO(storage)` when `OCI_PAR_URL` is set** |
| `PUT /letters/{letter_id}` (multipart) | `update_letter` | MANAGE + `letters` | partial: same; an edit without a file always works |
| `DELETE /letters/{letter_id}` (204) | `delete_letter` | MANAGE + `letters` | partial: row + event only, the PDF object is not removed (orphan, harmless) |
| `GET /letters/{letter_id}/pdf` | none | | TODO (needs the storage client) |
| `DELETE /attachments/{id}` guard (keep the object while a same-org letter points at it) | none | | FastAPI only until attachments are ported; the Rust letter routes are consistent with it (they never remove an object, and never create an object that an attachment could share) |
| Migrations 39, 40, 41, 42, 43 | `db::migrations::run` (startup) | | done |

Routing: while `OCI_PAR_URL` is set, keep `POST` and `PUT /letters` (and `/letters/{id}/pdf`, attachments) on FastAPI. Everything else above
can be served by Rust. The existing nginx example in `rust_api/README.md` routes the whole `/api/v1/organizations/` prefix to Rust; with this change
that includes the new paths, so add a more specific `location` for the letter writes if storage is configured.

## 2. What was added or changed (`rust_api/` only, plus this file and the README)

New: `src/db/migrations.rs`, `src/org_context.rs`, `src/db/atomic.rs`, `src/db/rows.rs`, `src/db/document_templates.rs`,
`src/db/letters.rs`, `src/routes/document_templates.rs`, `src/routes/letters.rs`, `src/template_validation.rs`, `src/template_payloads.rs`,
`src/letter_payload.rs`, `src/multipart.rs`, `src/validation.rs`, `src/pyjson.rs`, `tests/templates_letters.rs`.

Changed: `src/error.rs` (new `AppError::Api { status, detail }` variant + helpers; existing variants untouched), `src/config.rs`
(`module_enforcement`, `oci_par_url`, `max_attachment_bytes`), `src/db/clients.rs` and `src/routes/clients.rs` (tax_id, authorization,
named columns, full row on create/update, events through the atomic batch), `src/routes/mod.rs`, `src/main.rs`, `src/lib.rs`, `src/db/mod.rs`,
`Cargo.toml` (tokio feature `sync`), `tests/integration.rs` (the `Config` literal gets the three new fields), `.env.example`, `README.md`.

Crates: **no new crate.** The only manifest change is the `sync` feature of the existing `tokio` dependency (for the write lock).
`Cargo.lock` does not change. Two things that would have needed a crate were done by hand instead: `multipart/form-data` parsing
(axum's `multipart` feature pulls in `multer`, which is not in `Cargo.lock`; see `src/multipart.rs`) and regexes (id, category and
letter-type patterns are plain character checks). No HTTP client crate is in `Cargo.lock` (`reqwest` is absent), so there is no object storage client.

## 3. Differences from FastAPI

Behavior that is deliberately or unavoidably different. Everything not listed here matches: routes, JSON shapes, status codes, error strings,
role and module rules, `WHERE org_id = ?` scoping, event names and payloads, and the 100 / 50 / 64 KB / 16 KB / 5 MB caps.

1. **Letter PDFs and object storage.** No storage client. With `OCI_PAR_URL` set, a save or edit carrying a PDF is `501` (after authorization,
   metadata validation and the empty-PDF check, nothing written). Delete leaves the object behind. Without `OCI_PAR_URL` the letter is saved
   with `storage_key = NULL` and, for an employee letter, the employee's copy is stored in `attachments.bytes`, exactly as Python does when
   storage is not configured.
2. **Atomicity of rolled-back compare-and-set.** Python queues all steps and relies on `changes() > 0` guards in SQL, so when the optimistic
   update loses, the prune `DELETE` of a template update still commits. Rust runs one transaction and rolls the whole unit back as soon as the
   compare-and-set step changes no row (`AtomicBatch::add_required`), then answers 404 or 409 as Python does. The visible result is the same
   (nothing but possibly an old, already-prunable history row differs).
3. **Validation errors.** FastAPI's own 422 body is a list of Pydantic error dicts with `input`/`ctx`/`url`. Rust returns the same
   `{"detail": [{"type", "loc", "msg"}]}` shape with Pydantic v2 wording but without `input`, `ctx`, `url`. Canvas problems (a list of plain
   strings, at most 10) and every plain-string 409/422/404 detail are byte-identical. Lax coercions are not reproduced: `"5"` for an integer
   field, `1`/`0` for a boolean, `"true"` strings are refused here and accepted by Pydantic. Path ids that are not integers (`{org_id}`,
   `{letter_id}`, `{client_id}`) are axum's plain 400 instead of FastAPI's 422; `{kind}`, `{version}` and the query parameters are 422 like FastAPI.
4. **Multipart errors.** Not a multipart request: 422 with both `metadata` and `file` missing (as FastAPI). A malformed multipart body: 400
   `There was an error parsing the body` (as Starlette).
5. **JSON text.** Canvas sizes and stored canvases use Python's `json.dumps(..., separators=(",", ":"))` including `ensure_ascii` escaping (`pyjson.rs`), so
   the 64 KB / 16 KB caps and `size_bytes` agree with Python byte for byte. Known gap: floats printed in exponent form differ (`1e16` vs
   `1e+16`); object key order in stored text is alphabetical (serde_json without `preserve_order`) instead of insertion order, which changes
   the order in which problems are reported only when more than one canvas string is invalid. `letters.meta_json` is stored compact; Python
   stores `json.dumps` with spaces. Every reader parses it, so only the raw text differs.
6. **Authorization has no cache** (Python caches the user and membership for 30 s) and no API-key path: `ro_` keys are refused with 401 by the
   existing `CurrentUser` extractor (the template routes are human-only in Python too; letters and clients are not, so key clients must stay on FastAPI).
   `ip_address` of an event is always NULL (the sidecar is not served with `ConnectInfo`).
7. **Clients.** `DELETE /clients/{id}` now answers 404 for an unknown or foreign id and deletes the customer's `client_template_defaults` rows
   but still lacks Python's 409 guards. `create/update` return the full row (they used to return `{id, org_id, name}`) with `meta_json` parsed (as
   the existing list did; FastAPI returns the raw string) and `tax_id` always a string. The reserved `walk_in` meta key is not preserved on update.
   A `tax_id` sent as JSON `null` keeps the stored value (Python: 422).
8. **Letter type pattern.** `^[A-Za-z_]{1,40}$` is implemented as Python's `re.match` reads it, so a value with one trailing newline passes (see 6).

## 4. Unverified-compile risks

Nothing was compiled. In order of how likely each is to need a fix:

1. **`libsql::Transaction` API** (`src/db/atomic.rs`): `Connection::transaction()`, `Transaction::{commit, rollback}` (both consume `self`), `execute`
   through `Deref<Target = Connection>`, and `Connection::last_insert_rowid()` read through the same deref after each step. If `Transaction`
   does not deref, use the methods on the transaction directly. On a remote (Hrana) connection `last_insert_rowid` must reflect the statement just
   run: if it does not, the event `entity_id` of a create (`letter.created`, `client.created`, `attachment.created`) and the returned letter/client id
   are wrong. A fallback is `SELECT last_insert_rowid()` inside the transaction.
2. **Shared connection + interactive transactions.** `AppState` holds one `Arc<Connection>`. Writes take a process-wide `tokio::sync::Mutex`
   (`WRITE_LOCK`) so two atomic units never interleave, but reads and the older stub routes use the same connection and can run inside another request's open
   transaction. Moving to a connection per request (`Database::connect()`) would remove the hazard; it needs `AppState` to carry the `Database`.
3. **`Send` of handler futures.** Handlers hold `libsql::Transaction` and a `tokio::sync::MutexGuard` across `.await`. Both should be `Send`; if axum
   reports `the trait Handler<_, _> is not implemented`, that is the first place to look.
4. **Axum 0.8 router.** Static sibling segments next to a parameter (`/document-templates/usage`, `/document-templates/defaults/{kind}` next to
   `/document-templates/{template_id}` and `/{template_id}/versions`) rely on matchit 0.8 priority and backtracking. `Router::merge` of the letters
   sub-router with a `DefaultBodyLimit::max` layer (16 MB) and the `Bytes` extractor reading the body.
5. **Deref coercions inside `Some(...)` and tuples** in a few tests and in `size_of(Some(&schema_json))`, `Some(b"")`, `Some(&content_type)`.
6. **`json!` with expression keys** (`json!({"data": {id_expr: 2}})` in `tests/templates_letters.rs`).
7. **Async closures returning `async move` blocks** in two tests (`get` in the letter list test, `post` in the tax_id test).
8. **Edition 2024** (the crate's edition): let-else with a 9-tuple pattern in `letter_payload.rs`, `if let` temporaries, `gen` is not used as an identifier.
9. **Dead-code warnings.** `main.rs` re-declares the module tree (`mod ...;`) instead of using the library crate, so items only used from tests warn in the
   binary build. `cargo clippy -- -D warnings` was already failing before this change (`db/uow.rs` is an unused stub with unused variables).
10. **Tests that actually run.** `tests/templates_letters.rs` uses an in-memory libsql database (no Turso), so it is not `#[ignore]`d. It was desk-checked but never run: expect a first round of fixes there.

## 5. How to verify when a Rust toolchain exists

```bash
cd rust_api
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
cargo test --test templates_letters     # the end-to-end scenarios on an in-memory libsql database
```

`clippy -D warnings` will first need the pre-existing warnings fixed (section 7). Then, against a throwaway Turso/libsql database that the Python
service has migrated to at least version 38 (`MODULE_ENFORCEMENT=enforce` makes the module checks answer 403):

1. Start Rust (`cargo run`) and check the log line `applied schema migrations [39, 40, 41, 42, 43]` (or `already applied` if Python ran first).
2. Run Python's own suites against Rust by pointing a client at it: `backend/tests/test_document_templates.py`, `test_template_categories_and_defaults.py`,
   `test_document_template_versions.py`, `test_client_tax_id.py`, `test_letters.py` use an in-process FastAPI app, so port a few cases to curl: create/stale
   update/restore a template, set a customer default, `PUT /clients/{id}` without `tax_id`, save a letter with no `OCI_PAR_URL`.
3. Confirm the 501 path (`OCI_PAR_URL` set) and that `POST /letters` stays routed to FastAPI in that case.

## 6. Python findings (not changed; reported only)

* `LETTER_TYPE_PATTERN.match(value)` with `$` accepts a trailing newline (`"offer\n"`), which would then be stored as the letter type. `re.fullmatch` or
  `\Z` would close it. Low impact (the field comes from the template category id picked in the UI).
* None of the template routes, validators or events disagree with `ARCHITECTURE.md` §10.8/§10.9.

## 7. Pre-existing problems found in `rust_api` (not part of this change, except where noted)

* **P0, cross-tenant read/write: the older Rust routes do no membership check at all** (`organizations`, `projects`, `expenses`, `milestones`, `documents`, `employees`,
  and `DELETE /projects`): any valid JWT can read any `org_id`. The routes changed here now call `org_context::authorize`; the others should too before
  the sidecar is routed to in production.
* The event inserts in `db/projects.rs` write a UUID string into `events.id`, which is `INTEGER PRIMARY KEY AUTOINCREMENT` (a datatype mismatch on a real
  schema) and omit `event_version`/`actor_*`. The client routes were moved to `AtomicBatch`, which writes the same columns as Python.
* `AppError::NotFound` always says `Organization not found`, so a missing project answers with the wrong message.
* `Dockerfile` pins `rust:1.77`, the crate is `edition = "2024"` (needs 1.85+).
* `README.md` tells you to use a read-only Turso token; the write endpoints (and now the startup migrations) need a writable one.
