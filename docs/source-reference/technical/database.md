# Database runtime

## Connection modes

`init_db` opens `file:` URLs as local databases. With a remote HTTP(S) or
libSQL URL and `LOCAL_DB_PATH`, it builds an embedded replica with
read-your-writes enabled and a 120-second synchronization interval, performs
an initial sync and SQLite `quick_check`, and retries with local replica files
and sidecars removed if initial verification fails. This cleanup branch is
specific to the remote replica configuration. Without that combination, the
remaining branch opens a direct remote connection.

`AppState::conn` opens a connection with a five-second busy timeout. Actual
request and background-task connection usage must be checked at each call site.

## Migrations

The API invokes `migrate` at startup. The runner creates and reads
`schema_migrations`, then runs numbered blocks whose versions are not present.
At this snapshot the source contains migration blocks through version 71.
Many operations use `CREATE ... IF NOT EXISTS` or `execute_ignore_dup`, which
suppresses errors whose text indicates duplicate or already-existing objects.
Individual migration transaction boundaries and effective schema constraints
must be checked in their own blocks; this summary does not claim that every
migration is atomic or that every applied database is identical.

## Tenant lookups and transactions

`verify_child` only accepts its allowlisted table names and looks up a child
within an organization. For milestones and expenses it joins through the
parent project; for the other listed tables it filters the child row by
`org_id`. Missing rows return `ResourceNotFound`. Other lookup functions may
enforce tenant ownership separately.

`UnitOfWork::commit` executes queued SQL and events in an immediate transaction
and commits them together. `commit_in_transaction` executes against its
existing connection and relies on the caller's surrounding transaction. Not
all writes use `UnitOfWork`, so atomicity must be established per operation.
The complete schema, indexes, constraints and data lifecycles remain pending.

## Evidence

- [Database initialization and child verification](../../../rust_api/src/db/mod.rs),
  [connection factory](../../../rust_api/src/state.rs),
  [unit of work](../../../rust_api/src/db/uow.rs), and
  [migration runner](../../../rust_api/src/migrations/mod.rs).
- Backend migration and transaction tests have not been run in this
  environment because Cargo is unavailable.