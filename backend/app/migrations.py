from __future__ import annotations

from .turso import TursoPipelineClient


# The module ids HomeShell's nav registry renders today -- kept here too so the
# migration backfill and the Flutter registry can't silently drift apart.
CURRENT_MODULE_IDS = [
    "dashboard", "projects", "clients", "quotes", "invoices",
    "payments", "employees", "team", "letters", "doc_stamper",
]

# These statements describe the current Flutter-owned schema. CREATE IF NOT
# EXISTS makes the first backend deployment safe for a populated Turso DB.
CURRENT_SCHEMA = [
    '''CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        email TEXT COLLATE NOCASE, display_name TEXT NOT NULL DEFAULT '', password_hash TEXT NOT NULL,
        is_super_admin INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active',
        default_org_id INTEGER, last_login_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )''',
    '''CREATE TABLE IF NOT EXISTS orgs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
        tagline TEXT, industry TEXT, address TEXT, phone TEXT, email TEXT, website TEXT, tax_id TEXT,
        registration_number TEXT, founded_year TEXT, company_size TEXT, logo_url TEXT,
        bank_details TEXT NOT NULL DEFAULT '', currency TEXT NOT NULL DEFAULT '₹', status TEXT NOT NULL DEFAULT 'active',
        created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )''',
    '''CREATE TABLE IF NOT EXISTS org_members (
        id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('owner','admin','member','viewer')), invited_by INTEGER,
        joined_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(org_id, user_id)
    )''',
    '''CREATE TABLE IF NOT EXISTS employees (
        id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL, email TEXT,
        phone TEXT NOT NULL DEFAULT '', role TEXT, department TEXT, salary REAL, joining_date TEXT,
        status TEXT DEFAULT 'Active', date_of_birth TEXT, nationality TEXT, national_id TEXT,
        passport_number TEXT, passport_expiry TEXT, meta_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )''',
    '''CREATE TABLE IF NOT EXISTS clients (
        id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL,
        contact_name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
        address TEXT NOT NULL DEFAULT '', industry TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'Active',
        created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )''',
    '''CREATE TABLE IF NOT EXISTS projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, client_id INTEGER, name TEXT NOT NULL,
        tagline TEXT NOT NULL DEFAULT '', contract_value REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'Active',
        start_date TEXT NOT NULL, end_date TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )''',
    '''CREATE TABLE IF NOT EXISTS project_milestones (
        id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '',
        billing_percentage REAL NOT NULL DEFAULT 0, amount REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'Pending', invoice_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )''',
    '''CREATE TABLE IF NOT EXISTS project_expenses (
        id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, type TEXT NOT NULL DEFAULT 'Labor',
        description TEXT NOT NULL DEFAULT '', amount REAL NOT NULL DEFAULT 0,
        date_logged TEXT NOT NULL DEFAULT (datetime('now'))
    )''',
    '''CREATE TABLE IF NOT EXISTS documents (
        id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, client_id INTEGER, project_id INTEGER,
        kind TEXT NOT NULL CHECK(kind IN ('quote','invoice')), reference TEXT, recipient TEXT,
        client_email TEXT NOT NULL DEFAULT '', client_address TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'draft',
        issue_date TEXT, due_date TEXT, notes TEXT NOT NULL DEFAULT '', tax_percent REAL NOT NULL DEFAULT 0,
        items_json TEXT NOT NULL DEFAULT '[]', total REAL NOT NULL DEFAULT 0, balance_due REAL NOT NULL DEFAULT 0,
        storage_key TEXT, created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT, project TEXT NOT NULL DEFAULT '', payment_terms TEXT NOT NULL DEFAULT '',
        bank_details TEXT NOT NULL DEFAULT '', pdf_layout TEXT NOT NULL DEFAULT 'letterhead',
        retention_percent REAL NOT NULL DEFAULT 0, retention_amount REAL NOT NULL DEFAULT 0,
        retention_release_date TEXT, retention_status TEXT NOT NULL DEFAULT 'held'
    )''',
    '''CREATE TABLE IF NOT EXISTS invoice_payments (
        id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, invoice_id INTEGER NOT NULL,
        amount REAL NOT NULL, payment_date TEXT NOT NULL, method TEXT NOT NULL DEFAULT 'Bank Transfer',
        notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )''',
    '''CREATE TABLE IF NOT EXISTS letters (
        id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER,
        candidate_name TEXT NOT NULL DEFAULT '', letter_type TEXT NOT NULL, issue_date TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '', signatory_name TEXT NOT NULL DEFAULT '',
        signatory_title TEXT NOT NULL DEFAULT '', details TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
        storage_key TEXT, created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )''',
    '''CREATE TABLE IF NOT EXISTS attachments (
        id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, owner_type TEXT NOT NULL, owner_id INTEGER NOT NULL,
        filename TEXT, mime_type TEXT, size_bytes INTEGER, bytes BLOB, storage_key TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )''',
    "CREATE INDEX IF NOT EXISTS idx_org_members_user ON org_members(user_id)",
    "CREATE INDEX IF NOT EXISTS idx_documents_org_kind ON documents(org_id, kind)",
    "CREATE INDEX IF NOT EXISTS idx_employees_org ON employees(org_id)",
    "CREATE INDEX IF NOT EXISTS idx_clients_org ON clients(org_id)",
    "CREATE INDEX IF NOT EXISTS idx_projects_org ON projects(org_id)",
    "CREATE INDEX IF NOT EXISTS idx_attachments_owner ON attachments(org_id, owner_type, owner_id)",
]


def _is_duplicate_column(exc: Exception) -> bool:
    """`ALTER TABLE ... ADD COLUMN` has no IF NOT EXISTS, so re-running on a
    database that already has the column is expected. Anything else (auth,
    network, syntax, missing table) is a real failure and must not be marked
    as an applied migration."""
    return "duplicate column name" in str(exc).lower()


async def _backfill_money_minor(db: TursoPipelineClient) -> None:
    """Fill the currency and minor-unit columns of documents and payments that predate them, from the decimals already stored."""
    from .money import DEFAULT_CURRENCY, currency_exponent, normalize_currency

    pairs = await db.query(
        "SELECT DISTINCT d.org_id AS org_id, "
        "CASE WHEN json_valid(d.meta_json) THEN COALESCE(json_extract(d.meta_json, '$.currency'), '') ELSE '' END AS doc_currency, "
        "o.currency AS org_currency FROM documents d LEFT JOIN orgs o ON o.id = d.org_id WHERE d.currency = ''")
    for row in pairs:
        code = normalize_currency(row["doc_currency"]) or normalize_currency(row["org_currency"]) or DEFAULT_CURRENCY
        await db.execute(
            "UPDATE documents SET currency = ? WHERE currency = '' AND org_id = ? AND "
            "(CASE WHEN json_valid(meta_json) THEN COALESCE(json_extract(meta_json, '$.currency'), '') ELSE '' END) = ?",
            [code, row["org_id"], row["doc_currency"]])
    for row in await db.query("SELECT DISTINCT currency FROM documents"):
        scale = 10 ** currency_exponent(row["currency"])
        await db.execute(
            f"UPDATE documents SET total_minor = CAST(ROUND(total * {scale}) AS INTEGER), "
            f"balance_due_minor = CAST(ROUND(balance_due * {scale}) AS INTEGER), "
            f"retention_amount_minor = CAST(ROUND(retention_amount * {scale}) AS INTEGER), "
            f"shipping_charges_minor = CAST(ROUND(shipping_charges * {scale}) AS INTEGER), "
            f"adjustment_minor = CAST(ROUND(adjustment * {scale}) AS INTEGER), "
            f"round_off_minor = CAST(ROUND(round_off * {scale}) AS INTEGER) WHERE currency = ?", [row["currency"]])
        await db.execute(
            f"UPDATE invoice_payments SET amount_minor = CAST(ROUND(amount * {scale}) AS INTEGER) "
            "WHERE invoice_id IN (SELECT id FROM documents WHERE currency = ?)", [row["currency"]])
    # Payments whose invoice is gone: fall back to two decimals.
    await db.execute("UPDATE invoice_payments SET amount_minor = CAST(ROUND(amount * 100) AS INTEGER) WHERE amount_minor = 0 AND amount != 0")


async def _backfill_project_money_minor(db: TursoPipelineClient) -> None:
    """Fill the minor-unit columns of projects, milestones and expenses from the decimals already stored. These amounts have no
    currency of their own; they are in the organization's currency."""
    from .money import DEFAULT_CURRENCY, currency_exponent, normalize_currency

    for row in await db.query("SELECT DISTINCT currency FROM orgs"):
        scale = 10 ** currency_exponent(normalize_currency(row["currency"]) or DEFAULT_CURRENCY)
        org_ids = "SELECT id FROM orgs WHERE currency = ?"
        await db.execute(
            f"UPDATE projects SET contract_value_minor = CAST(ROUND(contract_value * {scale}) AS INTEGER) WHERE org_id IN ({org_ids})", [row["currency"]])
        project_ids = f"SELECT id FROM projects WHERE org_id IN ({org_ids})"
        await db.execute(
            f"UPDATE project_expenses SET amount_minor = CAST(ROUND(amount * {scale}) AS INTEGER) WHERE project_id IN ({project_ids})", [row["currency"]])
        await db.execute(
            f"UPDATE project_milestones SET amount_minor = CAST(ROUND(amount * {scale}) AS INTEGER) WHERE project_id IN ({project_ids})", [row["currency"]])


async def migrate(db: TursoPipelineClient) -> None:
    await db.execute("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))")
    applied = await db.query("SELECT version FROM schema_migrations")
    versions = {int(row["version"]) for row in applied}
    if 1 not in versions:
        await db.batch([(statement, ()) for statement in CURRENT_SCHEMA])
        await db.execute("INSERT INTO schema_migrations (version) VALUES (1)")
    if 2 not in versions:
        await db.execute('''CREATE TABLE IF NOT EXISTS auth_sessions (
            id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, token_hash TEXT NOT NULL,
            expires_at TEXT NOT NULL, revoked_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id)")
        await db.execute("INSERT INTO schema_migrations (version) VALUES (2)")
    if 3 not in versions:
        try:
            await db.execute("ALTER TABLE orgs ADD COLUMN stamp_url TEXT NOT NULL DEFAULT ''")
        except Exception as exc:
            if not _is_duplicate_column(exc):
                raise
        try:
            await db.execute("ALTER TABLE orgs ADD COLUMN signature_url TEXT NOT NULL DEFAULT ''")
        except Exception as exc:
            if not _is_duplicate_column(exc):
                raise
        await db.execute("INSERT INTO schema_migrations (version) VALUES (3)")
    if 4 not in versions:
        await db.execute('''CREATE TABLE IF NOT EXISTS oauth_codes (
            id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, code_hash TEXT NOT NULL,
            expires_at TEXT NOT NULL, used_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("INSERT INTO schema_migrations (version) VALUES (4)")
    if 5 not in versions:
        await db.execute('''CREATE TABLE IF NOT EXISTS auth_otps (
            id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL COLLATE NOCASE, otp_code TEXT NOT NULL,
            expires_at TEXT NOT NULL, used_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_auth_otps_email ON auth_otps(email)")
        await db.execute("INSERT INTO schema_migrations (version) VALUES (5)")
    if 6 not in versions:
        # Org branding + general-preferences columns.
        for statement in (
            "ALTER TABLE orgs ADD COLUMN letterhead_url TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE orgs ADD COLUMN name_arabic TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE orgs ADD COLUMN brand_color TEXT NOT NULL DEFAULT '0F3284'",
            "ALTER TABLE orgs ADD COLUMN default_pdf_template TEXT NOT NULL DEFAULT 'letterhead'",
            "ALTER TABLE orgs ADD COLUMN quote_number_prefix TEXT NOT NULL DEFAULT 'Q-'",
            "ALTER TABLE orgs ADD COLUMN invoice_number_prefix TEXT NOT NULL DEFAULT 'INV-'",
            "ALTER TABLE orgs ADD COLUMN next_quote_number INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE orgs ADD COLUMN next_invoice_number INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE orgs ADD COLUMN default_payment_terms TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE orgs ADD COLUMN default_due_days INTEGER NOT NULL DEFAULT 15",
            "ALTER TABLE orgs ADD COLUMN fiscal_year_start_month INTEGER NOT NULL DEFAULT 1",
        ):
            try:
                await db.execute(statement)
            except Exception as exc:
                if not _is_duplicate_column(exc):
                    raise

        # Per-module entitlements -- the pricing/packaging unit for the SaaS pivot.
        await db.execute('''CREATE TABLE IF NOT EXISTS org_modules (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, module_id TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(org_id, module_id)
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_org_modules_org ON org_modules(org_id)")

        # Backfill every existing org with every current module enabled, so this
        # migration is invisible to existing usage -- scaffolding, not a feature flip.
        existing_orgs = await db.query("SELECT id FROM orgs")
        if existing_orgs:
            await db.batch([
                (
                    "INSERT OR IGNORE INTO org_modules (org_id, module_id, enabled) VALUES (?, ?, 1)",
                    [int(row["id"]), module_id],
                )
                for row in existing_orgs
                for module_id in CURRENT_MODULE_IDS
            ])

        # Shared event log: notifications substrate, AI substrate, and audit/security log.
        await db.execute('''CREATE TABLE IF NOT EXISTS events (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, event_type TEXT NOT NULL,
            entity_type TEXT, entity_id INTEGER, payload_json TEXT NOT NULL DEFAULT '{}',
            created_by_user_id INTEGER, ip_address TEXT, user_agent TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_events_org_created ON events(org_id, created_at)")

        # Reusable named tax rates, replacing raw per-document percentages.
        await db.execute('''CREATE TABLE IF NOT EXISTS tax_rates (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL,
            percent REAL NOT NULL DEFAULT 0, is_default INTEGER NOT NULL DEFAULT 0,
            meta_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_tax_rates_org ON tax_rates(org_id)")

        await db.execute("INSERT INTO schema_migrations (version) VALUES (6)")
    if 7 not in versions:
        # Discount/shipping/adjustment/round-off columns for the richer totals panel.
        for statement in (
            "ALTER TABLE documents ADD COLUMN discount_value REAL NOT NULL DEFAULT 0",
            "ALTER TABLE documents ADD COLUMN discount_is_percent INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE documents ADD COLUMN shipping_charges REAL NOT NULL DEFAULT 0",
            "ALTER TABLE documents ADD COLUMN adjustment REAL NOT NULL DEFAULT 0",
            "ALTER TABLE documents ADD COLUMN round_off REAL NOT NULL DEFAULT 0",
        ):
            try:
                await db.execute(statement)
            except Exception as exc:
                if not _is_duplicate_column(exc):
                    raise
        await db.execute("INSERT INTO schema_migrations (version) VALUES (7)")
    if 8 not in versions:
        try:
            await db.execute("ALTER TABLE attachments ADD COLUMN storage_key TEXT")
        except Exception as exc:
            if not _is_duplicate_column(exc):
                raise
        await db.execute("INSERT INTO schema_migrations (version) VALUES (8)")
    if 9 not in versions:
        # Business-type presets, module entitlement, and the meta_json
        # extensibility envelope. `ADD COLUMN ... DEFAULT` backfills every
        # existing row with that literal on its own -- no separate UPDATE
        # loop needed, unlike migration 6's org_modules backfill (that one
        # inserted new rows into a different table). business_type defaults
        # to 'custom', not 'general': every archetype below is a real,
        # defined preset, and 'custom' (all modules, no preset applied) is
        # the correct landing spot for an org that predates this column.
        # org_modules itself is deliberately untouched -- every existing org
        # already has its rows, and this migration must not disturb them.
        for statement in (
            "ALTER TABLE orgs ADD COLUMN business_type TEXT NOT NULL DEFAULT 'custom'",
            "ALTER TABLE orgs ADD COLUMN plan_id TEXT NOT NULL DEFAULT 'trial'",
            "ALTER TABLE orgs ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
            "ALTER TABLE clients ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
            "ALTER TABLE projects ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
            "ALTER TABLE documents ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
            "ALTER TABLE invoice_payments ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
        ):
            try:
                await db.execute(statement)
            except Exception as exc:
                if not _is_duplicate_column(exc):
                    raise
        await db.execute("INSERT INTO schema_migrations (version) VALUES (9)")
    if 10 not in versions:
        try:
            await db.execute("ALTER TABLE employees ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'")
        except Exception as exc:
            if not _is_duplicate_column(exc):
                raise
        await db.execute("INSERT INTO schema_migrations (version) VALUES (10)")
    if 11 not in versions:
        for statement in (
            "ALTER TABLE project_milestones ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
            "ALTER TABLE project_expenses ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
            "ALTER TABLE attachments ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
        ):
            try:
                await db.execute(statement)
            except Exception as exc:
                if not _is_duplicate_column(exc):
                    raise
        await db.execute("INSERT INTO schema_migrations (version) VALUES (11)")
    if 12 not in versions:
        # Event envelope v2 (ARCHITECTURE.md §7.2): who acted, how events correlate, and consumer cursors.
        for statement in (
            "ALTER TABLE events ADD COLUMN event_version INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE events ADD COLUMN actor_type TEXT NOT NULL DEFAULT 'user'",
            "ALTER TABLE events ADD COLUMN actor_id INTEGER",
            "ALTER TABLE events ADD COLUMN idempotency_key TEXT",
            "ALTER TABLE events ADD COLUMN correlation_id TEXT",
        ):
            try:
                await db.execute(statement)
            except Exception as exc:
                if not _is_duplicate_column(exc):
                    raise
        await db.execute("UPDATE events SET actor_id = created_by_user_id WHERE actor_id IS NULL AND created_by_user_id IS NOT NULL")
        await db.execute('''CREATE TABLE IF NOT EXISTS event_consumers (
            consumer TEXT PRIMARY KEY, last_event_id INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_events_type_id ON events(event_type, id)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_events_entity ON events(entity_type, entity_id)")
        await db.execute("INSERT INTO schema_migrations (version) VALUES (12)")
    if 13 not in versions:
        # API keys for agents and the idempotency store (ARCHITECTURE.md §10.5).
        await db.execute('''CREATE TABLE IF NOT EXISTS api_keys (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL,
            key_prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, scopes_json TEXT NOT NULL DEFAULT '[]',
            created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            last_used_at TEXT, expires_at TEXT, revoked_at TEXT
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_api_keys_org ON api_keys(org_id)")
        await db.execute('''CREATE TABLE IF NOT EXISTS idempotency_keys (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, principal TEXT NOT NULL, idem_key TEXT NOT NULL,
            method TEXT NOT NULL, path TEXT NOT NULL, request_hash TEXT NOT NULL, status_code INTEGER, response_json TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(org_id, principal, idem_key)
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_idempotency_created ON idempotency_keys(created_at)")
        await db.execute("INSERT INTO schema_migrations (version) VALUES (13)")
    if 14 not in versions:
        # Money as integer minor units + a currency per document (ARCHITECTURE.md §10.3). The decimal columns stay as mirrors.
        for statement in (
            "ALTER TABLE documents ADD COLUMN currency TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE documents ADD COLUMN subtotal_minor INTEGER",
            "ALTER TABLE documents ADD COLUMN discount_amount_minor INTEGER",
            "ALTER TABLE documents ADD COLUMN tax_amount_minor INTEGER",
            "ALTER TABLE documents ADD COLUMN shipping_charges_minor INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE documents ADD COLUMN adjustment_minor INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE documents ADD COLUMN round_off_minor INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE documents ADD COLUMN total_minor INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE documents ADD COLUMN retention_amount_minor INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE documents ADD COLUMN balance_due_minor INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE invoice_payments ADD COLUMN amount_minor INTEGER NOT NULL DEFAULT 0",
        ):
            try:
                await db.execute(statement)
            except Exception as exc:
                if not _is_duplicate_column(exc):
                    raise
        await _backfill_money_minor(db)
        await db.execute("CREATE INDEX IF NOT EXISTS idx_documents_currency ON documents(org_id, currency)")
        await db.execute("INSERT INTO schema_migrations (version) VALUES (14)")
    if 15 not in versions:
        # Automation worker (ARCHITECTURE.md §10.6): a single-instance lease, approval-gated drafts, and detector-event dedupe.
        await db.execute('''CREATE TABLE IF NOT EXISTS worker_leases (
            name TEXT PRIMARY KEY, holder TEXT NOT NULL, expires_at TEXT NOT NULL, heartbeat_at TEXT NOT NULL
        )''')
        await db.execute('''CREATE TABLE IF NOT EXISTS notification_drafts (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, kind TEXT NOT NULL,
            entity_type TEXT, entity_id INTEGER, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
            recipient TEXT NOT NULL DEFAULT '', channel TEXT NOT NULL DEFAULT 'email',
            status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','dismissed','expired')),
            source_event_id INTEGER, dedupe_key TEXT NOT NULL, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_by_user_id INTEGER, decided_at TEXT,
            UNIQUE(org_id, dedupe_key)
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_notification_drafts_org_status ON notification_drafts(org_id, status, id)")
        await db.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_events_idempotency ON events(org_id, event_type, idempotency_key) WHERE idempotency_key IS NOT NULL")
        await db.execute("INSERT INTO schema_migrations (version) VALUES (15)")
    if 16 not in versions:
        # Operational baseline (ARCHITECTURE.md §11): encrypted employee PII, org soft delete, backup bookkeeping.
        for statement in (
            "ALTER TABLE employees ADD COLUMN pii_enc TEXT",
            "ALTER TABLE orgs ADD COLUMN deletion_requested_at TEXT",
            "ALTER TABLE orgs ADD COLUMN deletion_requested_by INTEGER",
        ):
            try:
                await db.execute(statement)
            except Exception as exc:
                if not _is_duplicate_column(exc):
                    raise
        await db.execute('''CREATE TABLE IF NOT EXISTS backup_runs (
            id INTEGER PRIMARY KEY AUTOINCREMENT, object_key TEXT NOT NULL, size_bytes INTEGER NOT NULL DEFAULT 0,
            row_counts_json TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'ok', error TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
        )''')
        await db.execute("INSERT INTO schema_migrations (version) VALUES (16)")
    if 17 not in versions:
        # Projects, milestones and expenses in integer minor units (ARCHITECTURE.md §10.3); the decimal columns stay as mirrors.
        for statement in (
            "ALTER TABLE projects ADD COLUMN contract_value_minor INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE project_milestones ADD COLUMN amount_minor INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE project_expenses ADD COLUMN amount_minor INTEGER NOT NULL DEFAULT 0",
        ):
            try:
                await db.execute(statement)
            except Exception as exc:
                if not _is_duplicate_column(exc):
                    raise
        await _backfill_project_money_minor(db)
        await db.execute("INSERT INTO schema_migrations (version) VALUES (17)")
