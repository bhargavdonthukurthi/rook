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
        except Exception:
            pass
        try:
            await db.execute("ALTER TABLE orgs ADD COLUMN signature_url TEXT NOT NULL DEFAULT ''")
        except Exception:
            pass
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
            except Exception:
                pass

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
            except Exception:
                pass
        await db.execute("INSERT INTO schema_migrations (version) VALUES (7)")
    if 8 not in versions:
        try:
            await db.execute("ALTER TABLE attachments ADD COLUMN storage_key TEXT")
        except Exception:
            pass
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
            except Exception:
                pass
        await db.execute("INSERT INTO schema_migrations (version) VALUES (9)")
    if 10 not in versions:
        try:
            await db.execute("ALTER TABLE employees ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'")
        except Exception:
            pass
        await db.execute("INSERT INTO schema_migrations (version) VALUES (10)")


