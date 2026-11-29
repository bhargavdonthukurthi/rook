from __future__ import annotations

from datetime import UTC, datetime

from .turso import TursoPipelineClient


# The module ids HomeShell's nav registry renders today -- kept here too so the
# migration backfill and the Flutter registry can't silently drift apart.
CURRENT_MODULE_IDS = [
    "dashboard", "projects", "clients", "quotes", "invoices",
    "payments", "employees", "team", "letters", "doc_stamper",
    # Retail modules (migration 29)
    "price_book", "customer_accounts", "inventory", "goods_ledger",
    # Sales register and analytics (migration 33)
    "sales",
]

RETAIL_MODULE_IDS = ("price_book", "customer_accounts", "inventory", "goods_ledger", "sales")

# The modules that existed when migration 6 backfilled org_modules. Migration 6 must not switch on modules that
# were added later: migration 29 gives existing orgs the retail modules switched OFF.
LEGACY_MODULE_IDS = [m for m in CURRENT_MODULE_IDS if m not in RETAIL_MODULE_IDS]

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


async def _backfill_employee_compensation(db: TursoPipelineClient) -> None:
    """Creates initial compensation records for existing employees with a salary."""
    from .money import DEFAULT_CURRENCY, currency_exponent, normalize_currency

    employees = await db.query(
        "SELECT e.id, e.org_id, e.salary, e.joining_date, o.currency AS org_currency "
        "FROM employees e LEFT JOIN orgs o ON o.id = e.org_id "
        "WHERE e.salary IS NOT NULL AND e.salary > 0 AND "
        "e.id NOT IN (SELECT DISTINCT employee_id FROM employee_compensation)"
    )
    for emp in employees:
        currency = normalize_currency(emp.get("org_currency")) or DEFAULT_CURRENCY
        scale = 10 ** currency_exponent(currency)
        rate_minor = int(round(float(emp["salary"]) * scale))
        eff_from = emp.get("joining_date") or datetime.now(UTC).strftime("%Y-%m-%d")
        res = await db.execute(
            "INSERT INTO employee_compensation (org_id, employee_id, pay_type, rate_minor, currency, overtime_rate_minor, overtime_multiplier, effective_from) "
            "VALUES (?, ?, 'monthly_salary', ?, ?, CAST(ROUND(? * 1.5) AS INTEGER), 1.5, ?)",
            [emp["org_id"], emp["id"], rate_minor, currency, rate_minor // 160 if rate_minor > 0 else 0, eff_from]
        )
        if res.last_insert_id:
            await db.execute(
                "INSERT INTO compensation_components (org_id, compensation_id, component_type, name, amount_minor, frequency) "
                "VALUES (?, ?, 'EARNING', 'Basic Salary', ?, 'RECURRING')",
                [emp["org_id"], res.last_insert_id, rate_minor]
            )


def _mask_identifier(value: str) -> str:
    text = (value or "").strip()
    if not text or "•" in text:
        return text
    return f"•••• {text[-4:]}" if len(text) >= 4 else "••••"


async def _backfill_employee_master_data(db: TursoPipelineClient) -> None:
    """Migration 23 backfill. Assumptions about legacy rows (none are required to hold):

    * ``name`` may be blank or a single word -> first/last split is best effort ("Employee" when blank).
    * ``employee_code`` may be blank or duplicated inside an org -> blanks get the next ``EMP-0001`` style number for
      that org; duplicates keep the first occurrence and later ones get a fresh number (required before the unique index).
    * ``manager_id`` may point at a missing employee, another org's employee or the employee itself -> cleared.
    * ``worker_type`` 'subcontractor' becomes 'contractor' with ``contractor_type`` 'subcontractor'.
    * ``department`` is free text -> each distinct name becomes an active department row.
    * Identity numbers are never copied: document records hold only a masked hint and the expiry date. The full values
      stay in the (optionally encrypted) employee PII columns.
    """
    from . import pii

    await db.execute(
        "UPDATE employees SET worker_type = 'contractor', contractor_type = 'subcontractor' WHERE worker_type = 'subcontractor'")
    await db.execute("UPDATE employees SET worker_type = 'employee' WHERE worker_type IS NULL OR worker_type NOT IN ('employee', 'contractor')")
    # Reporting lines that cannot be valid are cleared rather than trusted.
    await db.execute(
        "UPDATE employees SET manager_id = NULL WHERE manager_id IS NOT NULL AND (manager_id = id OR NOT EXISTS ("
        "SELECT 1 FROM employees m WHERE m.id = employees.manager_id AND m.org_id = employees.org_id))")

    employees = await db.query(
        "SELECT id, org_id, name, employee_code, role, department, manager_id, work_location, employment_type, joining_date, "
        "passport_number, passport_expiry, national_id, pii_enc FROM employees ORDER BY org_id, id")
    vault = pii.vault()
    used_codes: dict[int, set[str]] = {}
    next_number: dict[int, int] = {}
    for emp in employees:
        used_codes.setdefault(int(emp["org_id"]), set())
    for emp in employees:
        emp_id, org_id = int(emp["id"]), int(emp["org_id"])
        raw_name = (emp.get("name") or "").strip()
        parts = raw_name.split()
        first = parts[0] if parts else "Employee"
        last = " ".join(parts[1:])

        codes = used_codes[org_id]
        code = (emp.get("employee_code") or "").strip()
        if not code or code.upper() in codes:
            number = next_number.get(org_id, 1)
            while f"EMP-{number:04d}" in codes:
                number += 1
            code = f"EMP-{number:04d}"
            next_number[org_id] = number + 1
        codes.add(code.upper())
        await db.execute("UPDATE employees SET first_name = ?, last_name = ?, employee_code = ? WHERE id = ?", [first, last, code, emp_id])

        has_assignment = await db.one("SELECT id FROM employee_assignments WHERE org_id = ? AND employee_id = ? LIMIT 1", [org_id, emp_id])
        if not has_assignment:
            eff_from = (emp.get("joining_date") or datetime.now(UTC).strftime("%Y-%m-%d"))[:10]
            await db.execute(
                '''INSERT INTO employee_assignments (org_id, employee_id, job_title, department, manager_id, location, employment_type, effective_from, notes)
                VALUES (?, ?, ?, ?, (SELECT manager_id FROM employees WHERE id = ?), ?, ?, ?, 'Imported from the employee record')''',
                [org_id, emp_id, emp.get("role") or "", emp.get("department") or "", emp_id,
                 emp.get("work_location") or "", emp.get("employment_type") or "FULL_TIME", eff_from])

        identity = {"passport_number": emp.get("passport_number") or "", "national_id": emp.get("national_id") or ""}
        if emp.get("pii_enc"):
            try:
                opened = vault.open(emp["pii_enc"])
                identity = {k: opened.get(k) or "" for k in identity}
            except Exception:
                pass  # unreadable with the current key: the expiry-only record below is still useful
        has_docs = await db.one("SELECT id FROM employee_documents WHERE org_id = ? AND employee_id = ? LIMIT 1", [org_id, emp_id])
        if not has_docs:
            if identity["passport_number"] or emp.get("passport_expiry"):
                await db.execute(
                    '''INSERT INTO employee_documents (org_id, employee_id, document_type, title, document_number_masked, expiry_date, status, notes)
                    VALUES (?, ?, 'PASSPORT', 'Passport', ?, ?, 'UNVERIFIED', 'Imported from the employee record')''',
                    [org_id, emp_id, _mask_identifier(identity["passport_number"]), (emp.get("passport_expiry") or None)])
            if identity["national_id"]:
                await db.execute(
                    '''INSERT INTO employee_documents (org_id, employee_id, document_type, title, document_number_masked, status, notes)
                    VALUES (?, ?, 'NATIONAL_ID', 'National ID', ?, 'UNVERIFIED', 'Imported from the employee record')''',
                    [org_id, emp_id, _mask_identifier(identity["national_id"])])

        dept_name = (emp.get("department") or "").strip()
        if dept_name:
            await db.execute("INSERT OR IGNORE INTO departments (org_id, name) VALUES (?, ?)", [org_id, dept_name])


# Frozen copy of customer_accounts.REFERENCE_PREFIX as of migration 30 (a migration must not change when application code does).
_ACCOUNT_REFERENCE_PREFIX = {"SALE": "S-", "PAYMENT": "R-", "RETURN": "RT-", "REFUND": "RF-", "OPENING": "OB-", "ADJUSTMENT": "AD-"}


async def _renumber_duplicate_account_references(db: TursoPipelineClient) -> None:
    """Give every account entry that repeats an org's reference number a fresh one, so the unique index can be built.

    Deterministic: within a duplicated number the entry with the lowest id keeps it; the others, in id order, take the next free
    `<prefix><6 digits>` number of their organization (the prefix follows the entry type, e.g. S-000013), counting up from the
    highest number the prefix has in that organization. Safe to run again: with no duplicates it does nothing."""
    try:
        duplicated = await db.query(
            "SELECT org_id, reference_no FROM account_entries WHERE reference_no <> '' GROUP BY org_id, reference_no HAVING COUNT(*) > 1 "
            "ORDER BY org_id, reference_no")
    except Exception as exc:        # a database without the table has nothing to fix
        if "no such table" in str(exc).lower():
            return
        raise
    next_number: dict[tuple[int, str], int] = {}
    for group in duplicated:
        org_id, reference_no = int(group["org_id"]), group["reference_no"]
        rows = await db.query(
            "SELECT id, entry_type FROM account_entries WHERE org_id = ? AND reference_no = ? ORDER BY id", [org_id, reference_no])
        for row in rows[1:]:
            prefix = _ACCOUNT_REFERENCE_PREFIX.get(str(row["entry_type"]), "X-")
            key = (org_id, prefix)
            if key not in next_number:
                top = await db.one(
                    "SELECT MAX(CAST(SUBSTR(reference_no, ?) AS INTEGER)) AS n FROM account_entries WHERE org_id = ? "
                    "AND reference_no >= ? AND reference_no < ?",
                    [len(prefix) + 1, org_id, prefix, prefix[:-1] + chr(ord(prefix[-1]) + 1)])
                next_number[key] = int((top or {}).get("n") or 0)
            while True:
                next_number[key] += 1
                candidate = f"{prefix}{next_number[key]:06d}"
                if not await db.one("SELECT 1 AS x FROM account_entries WHERE org_id = ? AND reference_no = ?", [org_id, candidate]):
                    break
            await db.execute("UPDATE account_entries SET reference_no = ? WHERE org_id = ? AND id = ?", [candidate, org_id, int(row["id"])])


async def _allow_cashier_role(db: TursoPipelineClient) -> None:
    """org_members.role was created with CHECK(role IN ('owner','admin','member','viewer')); SQLite cannot alter a CHECK, so the
    table is rebuilt with the same definition plus 'cashier' (copy, drop, rename in ONE transaction: a failure leaves the
    original table untouched). A table whose CHECK already allows 'cashier' (or that has no role CHECK) is left alone, so
    re-running is safe. The DDL is derived from the live table so any extra columns a deployment has are kept."""
    import re
    table = await db.one("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'org_members'")
    ddl = str((table or {}).get("sql") or "")
    if not ddl or "cashier" in ddl or "check" not in ddl.lower():
        return
    relaxed, changed = re.subn(
        r"IN\s*\(\s*'owner'\s*,\s*'admin'\s*,\s*'member'\s*,\s*'viewer'\s*\)", "IN ('owner','admin','member','viewer','cashier')", ddl,
        count=1, flags=re.IGNORECASE)
    if not changed:
        raise RuntimeError("org_members has a CHECK constraint this migration does not recognise; the cashier role cannot be enabled")
    rebuilt = re.sub(r"^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[\"`\[]?org_members[\"`\]]?", "CREATE TABLE org_members_v34",
                     relaxed, count=1, flags=re.IGNORECASE)
    await db.atomic_batch([
        ("DROP TABLE IF EXISTS org_members_v34", []),
        (rebuilt, []),
        ("INSERT INTO org_members_v34 SELECT * FROM org_members", []),
        ("DROP TABLE org_members", []),
        ("ALTER TABLE org_members_v34 RENAME TO org_members", []),
        ("CREATE INDEX IF NOT EXISTS idx_org_members_user ON org_members(user_id)", []),
    ])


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
                for module_id in LEGACY_MODULE_IDS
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
    if 18 not in versions:
        # Workforce & Compensation foundation (Phase 1):
        # 1. Enhanced worker attributes on employees (worker type, code, employment type, manager, address, leaving date)
        # 2. Effective-dated employee compensation with minor-unit rates
        # 3. Modular compensation components (earnings, deductions, allowances)
        for statement in (
            "ALTER TABLE employees ADD COLUMN worker_type TEXT NOT NULL DEFAULT 'employee'",
            "ALTER TABLE employees ADD COLUMN employee_code TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employees ADD COLUMN employment_type TEXT NOT NULL DEFAULT 'FULL_TIME'",
            "ALTER TABLE employees ADD COLUMN manager_id INTEGER",
            "ALTER TABLE employees ADD COLUMN work_location TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employees ADD COLUMN address TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employees ADD COLUMN leaving_date TEXT",
        ):
            try:
                await db.execute(statement)
            except Exception as exc:
                if not _is_duplicate_column(exc):
                    raise

        await db.execute('''CREATE TABLE IF NOT EXISTS employee_compensation (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            pay_type TEXT NOT NULL DEFAULT 'monthly_salary', rate_minor INTEGER NOT NULL DEFAULT 0,
            currency TEXT NOT NULL DEFAULT '₹', overtime_rate_minor INTEGER NOT NULL DEFAULT 0,
            overtime_multiplier REAL NOT NULL DEFAULT 1.5, effective_from TEXT NOT NULL, effective_to TEXT,
            notes TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_employee_comp_lookup ON employee_compensation(org_id, employee_id, effective_from)")

        await db.execute('''CREATE TABLE IF NOT EXISTS compensation_components (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, compensation_id INTEGER NOT NULL,
            component_type TEXT NOT NULL, name TEXT NOT NULL, amount_minor INTEGER NOT NULL DEFAULT 0,
            percentage REAL NOT NULL DEFAULT 0, frequency TEXT NOT NULL DEFAULT 'RECURRING',
            is_taxable INTEGER NOT NULL DEFAULT 1, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_comp_components_comp ON compensation_components(org_id, compensation_id)")

        await _backfill_employee_compensation(db)
        await db.execute("INSERT INTO schema_migrations (version) VALUES (18)")
    if 19 not in versions:
        # Timesheets, Work Records & Rate Snapshots (Phase 2):
        # Operational work records bridging workers to projects, tracking hours, regular vs overtime,
        # and maintaining independent rate snapshots for worker labor cost vs client billing.
        await db.execute('''CREATE TABLE IF NOT EXISTS timesheets (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            project_id INTEGER, work_date TEXT NOT NULL, start_time TEXT, end_time TEXT,
            break_minutes INTEGER NOT NULL DEFAULT 0, total_hours REAL NOT NULL DEFAULT 0,
            regular_hours REAL NOT NULL DEFAULT 0, overtime_hours REAL NOT NULL DEFAULT 0,
            is_billable INTEGER NOT NULL DEFAULT 1, billing_category TEXT NOT NULL DEFAULT 'standard',
            cost_rate_minor INTEGER NOT NULL DEFAULT 0, cost_pay_type TEXT NOT NULL DEFAULT 'hourly',
            cost_overtime_rate_minor INTEGER NOT NULL DEFAULT 0, billing_rate_minor INTEGER NOT NULL DEFAULT 0,
            billing_overtime_rate_minor INTEGER NOT NULL DEFAULT 0, cost_amount_minor INTEGER NOT NULL DEFAULT 0,
            billable_amount_minor INTEGER NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '',
            location TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'DRAFT',
            submitted_at TEXT, submitted_by_user_id INTEGER, approved_at TEXT, approved_by_user_id INTEGER,
            rejection_reason TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_timesheets_org_date ON timesheets(org_id, work_date)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_timesheets_emp_date ON timesheets(org_id, employee_id, work_date)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_timesheets_proj_date ON timesheets(org_id, project_id, work_date)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_timesheets_status ON timesheets(org_id, status)")
        await db.execute("INSERT INTO schema_migrations (version) VALUES (19)")
    if 20 not in versions:
        # Contract Billing Engine, Change Orders & Duplicate Billing Prevention (Phase 3):
        # 1. Multi-model contracts (FIXED_PRICE, TIME_AND_MATERIALS, UNIT_PRICE, MILESTONE, PROGRESS_SOV, HYBRID)
        # 2. Schedule of values line items (contract_items)
        # 3. Change orders / variations (contract_change_orders)
        # 4. Invoicing source relationship tracking (invoice_line_sources) with unique constraints against duplicate billing
        # 5. Contract links on timesheets, project_milestones, and documents
        await db.execute('''CREATE TABLE IF NOT EXISTS contracts (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, project_id INTEGER NOT NULL,
            client_id INTEGER, contract_number TEXT NOT NULL, title TEXT NOT NULL,
            contract_type TEXT NOT NULL DEFAULT 'CLIENT', billing_model TEXT NOT NULL DEFAULT 'FIXED_PRICE',
            original_value_minor INTEGER NOT NULL DEFAULT 0, revised_value_minor INTEGER NOT NULL DEFAULT 0,
            currency TEXT NOT NULL DEFAULT '₹', retention_percent REAL NOT NULL DEFAULT 0.0,
            status TEXT NOT NULL DEFAULT 'ACTIVE', start_date TEXT NOT NULL, end_date TEXT,
            payment_terms TEXT NOT NULL DEFAULT '', billing_frequency TEXT NOT NULL DEFAULT 'MONTHLY',
            notes TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_contracts_org_proj ON contracts(org_id, project_id)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_contracts_org_status ON contracts(org_id, status)")

        await db.execute('''CREATE TABLE IF NOT EXISTS contract_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, contract_id INTEGER NOT NULL,
            item_number TEXT NOT NULL DEFAULT '', description TEXT NOT NULL,
            item_type TEXT NOT NULL DEFAULT 'FIXED', unit_of_measure TEXT NOT NULL DEFAULT 'UNITS',
            quantity REAL NOT NULL DEFAULT 1.0, unit_rate_minor INTEGER NOT NULL DEFAULT 0,
            total_amount_minor INTEGER NOT NULL DEFAULT 0, progress_percent REAL NOT NULL DEFAULT 0.0,
            billed_amount_minor INTEGER NOT NULL DEFAULT 0, retention_applicable INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'PENDING', sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_contract_items_lookup ON contract_items(org_id, contract_id)")

        await db.execute('''CREATE TABLE IF NOT EXISTS contract_change_orders (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, contract_id INTEGER NOT NULL,
            change_order_number TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
            amount_minor INTEGER NOT NULL DEFAULT 0, time_extension_days INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'DRAFT', requested_date TEXT, approved_date TEXT,
            approved_by_user_id INTEGER, effective_date TEXT, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_change_orders_lookup ON contract_change_orders(org_id, contract_id)")

        await db.execute('''CREATE TABLE IF NOT EXISTS invoice_line_sources (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, invoice_id INTEGER NOT NULL,
            line_index INTEGER NOT NULL DEFAULT 0, source_type TEXT NOT NULL, source_id INTEGER NOT NULL,
            amount_minor INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(org_id, source_type, source_id)
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_line_sources_invoice ON invoice_line_sources(org_id, invoice_id)")

        for statement in (
            "ALTER TABLE timesheets ADD COLUMN contract_id INTEGER",
            "ALTER TABLE timesheets ADD COLUMN invoice_id INTEGER",
            "ALTER TABLE timesheets ADD COLUMN billed_at TEXT",
            "ALTER TABLE project_milestones ADD COLUMN contract_id INTEGER",
            "ALTER TABLE documents ADD COLUMN contract_id INTEGER",
        ):
            try:
                await db.execute(statement)
            except Exception as exc:
                if not _is_duplicate_column(exc):
                    raise

        await db.execute("INSERT INTO schema_migrations (version) VALUES (20)")
    if 21 not in versions:
        # Employee Financial Management (Phase 4):
        # 1. Salary, site, and travel advances (employee_advances)
        # 2. Company loans and EMI schedules (employee_loans)
        # 3. Expense reimbursements and out-of-pocket claims (employee_reimbursements)
        # 4. Audit-grade financial transaction ledger (employee_ledger)
        await db.execute('''CREATE TABLE IF NOT EXISTS employee_advances (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            advance_number TEXT NOT NULL, advance_type TEXT NOT NULL DEFAULT 'SALARY',
            amount_minor INTEGER NOT NULL DEFAULT 0, disbursed_date TEXT,
            status TEXT NOT NULL DEFAULT 'REQUESTED', approved_by_user_id INTEGER,
            approved_date TEXT, repaid_amount_minor INTEGER NOT NULL DEFAULT 0,
            recovery_method TEXT NOT NULL DEFAULT 'NEXT_PAYROLL', notes TEXT NOT NULL DEFAULT '',
            meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_advances_org_emp ON employee_advances(org_id, employee_id)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_advances_org_status ON employee_advances(org_id, status)")

        await db.execute('''CREATE TABLE IF NOT EXISTS employee_loans (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            loan_number TEXT NOT NULL, principal_minor INTEGER NOT NULL DEFAULT 0,
            interest_rate REAL NOT NULL DEFAULT 0.0, term_months INTEGER NOT NULL DEFAULT 12,
            monthly_installment_minor INTEGER NOT NULL DEFAULT 0, disbursed_date TEXT,
            status TEXT NOT NULL DEFAULT 'REQUESTED', total_repaid_minor INTEGER NOT NULL DEFAULT 0,
            balance_minor INTEGER NOT NULL DEFAULT 0, approved_by_user_id INTEGER,
            approved_date TEXT, notes TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_loans_org_emp ON employee_loans(org_id, employee_id)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_loans_org_status ON employee_loans(org_id, status)")

        await db.execute('''CREATE TABLE IF NOT EXISTS employee_reimbursements (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            claim_number TEXT NOT NULL, expense_date TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'TRAVEL', amount_minor INTEGER NOT NULL DEFAULT 0,
            description TEXT NOT NULL DEFAULT '', receipt_url TEXT NOT NULL DEFAULT '',
            project_id INTEGER, contract_id INTEGER, is_billable INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'DRAFT', approved_by_user_id INTEGER,
            approved_date TEXT, rejection_reason TEXT NOT NULL DEFAULT '',
            payment_method TEXT NOT NULL DEFAULT 'PAYROLL', paid_date TEXT,
            meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_reimbursements_org_emp ON employee_reimbursements(org_id, employee_id, expense_date)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_reimbursements_org_status ON employee_reimbursements(org_id, status)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_reimbursements_org_proj ON employee_reimbursements(org_id, project_id)")

        await db.execute('''CREATE TABLE IF NOT EXISTS employee_ledger (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            entry_date TEXT NOT NULL, entry_type TEXT NOT NULL, amount_minor INTEGER NOT NULL DEFAULT 0,
            direction TEXT NOT NULL, reference_type TEXT NOT NULL DEFAULT '',
            reference_id INTEGER, notes TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_emp_ledger_emp_date ON employee_ledger(org_id, employee_id, entry_date)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_emp_ledger_ref ON employee_ledger(org_id, reference_type, reference_id)")

        await db.execute("INSERT INTO schema_migrations (version) VALUES (21)")
    if 22 not in versions:
        # Payroll Engine (Phase 5):
        # 1. Payroll runs (payroll_runs)
        # 2. Itemized employee payslips (payslips)
        await db.execute('''CREATE TABLE IF NOT EXISTS payroll_runs (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL,
            run_number TEXT NOT NULL, title TEXT NOT NULL,
            period_start TEXT NOT NULL, period_end TEXT NOT NULL, pay_date TEXT NOT NULL,
            currency TEXT NOT NULL DEFAULT '₹',
            total_gross_minor INTEGER NOT NULL DEFAULT 0,
            total_deductions_minor INTEGER NOT NULL DEFAULT 0,
            total_reimbursements_minor INTEGER NOT NULL DEFAULT 0,
            total_net_minor INTEGER NOT NULL DEFAULT 0,
            employees_count INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'DRAFT',
            approved_by_user_id INTEGER, approved_date TEXT,
            paid_date TEXT, payment_reference TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_payroll_runs_org ON payroll_runs(org_id, status)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_payroll_runs_period ON payroll_runs(org_id, period_start, period_end)")

        await db.execute('''CREATE TABLE IF NOT EXISTS payslips (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL,
            payroll_run_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            payslip_number TEXT NOT NULL,
            period_start TEXT NOT NULL, period_end TEXT NOT NULL, pay_date TEXT NOT NULL,
            currency TEXT NOT NULL DEFAULT '₹',
            basic_salary_minor INTEGER NOT NULL DEFAULT 0,
            allowances_minor INTEGER NOT NULL DEFAULT 0,
            overtime_pay_minor INTEGER NOT NULL DEFAULT 0,
            gross_pay_minor INTEGER NOT NULL DEFAULT 0,
            statutory_deductions_minor INTEGER NOT NULL DEFAULT 0,
            advance_deduction_minor INTEGER NOT NULL DEFAULT 0,
            loan_deduction_minor INTEGER NOT NULL DEFAULT 0,
            other_deductions_minor INTEGER NOT NULL DEFAULT 0,
            total_deductions_minor INTEGER NOT NULL DEFAULT 0,
            reimbursements_minor INTEGER NOT NULL DEFAULT 0,
            net_pay_minor INTEGER NOT NULL DEFAULT 0,
            regular_hours REAL NOT NULL DEFAULT 0.0,
            overtime_hours REAL NOT NULL DEFAULT 0.0,
            status TEXT NOT NULL DEFAULT 'DRAFT',
            line_items_json TEXT NOT NULL DEFAULT '[]',
            notes TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_payslips_run ON payslips(org_id, payroll_run_id)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_payslips_emp ON payslips(org_id, employee_id)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_payslips_period ON payslips(org_id, period_start, period_end)")

        await db.execute("INSERT INTO schema_migrations (version) VALUES (22)")
    if 23 not in versions:
        # Employee Master Data, Manager Hierarchy, Employment History & Structured Documents (Phase 6 upgrade):
        # 1. Structural employee profile columns
        for statement in (
            "ALTER TABLE employees ADD COLUMN first_name TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employees ADD COLUMN last_name TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employees ADD COLUMN middle_name TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employees ADD COLUMN preferred_name TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employees ADD COLUMN personal_email TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employees ADD COLUMN alternate_phone TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employees ADD COLUMN probation_end_date TEXT",
            "ALTER TABLE employees ADD COLUMN notice_start_date TEXT",
            "ALTER TABLE employees ADD COLUMN termination_date TEXT",
            "ALTER TABLE employees ADD COLUMN termination_reason TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employees ADD COLUMN contractor_type TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employees ADD COLUMN created_by_user_id INTEGER",
            "ALTER TABLE employees ADD COLUMN updated_by_user_id INTEGER",
        ):
            try:
                await db.execute(statement)
            except Exception as exc:
                if not _is_duplicate_column(exc):
                    raise

        # 2. Employment history & assignment tracking table (effective-dated)
        await db.execute('''CREATE TABLE IF NOT EXISTS employee_assignments (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            job_title TEXT NOT NULL DEFAULT '', department TEXT NOT NULL DEFAULT '',
            manager_id INTEGER, location TEXT NOT NULL DEFAULT '', employment_type TEXT NOT NULL DEFAULT 'FULL_TIME',
            effective_from TEXT NOT NULL, effective_to TEXT, notes TEXT NOT NULL DEFAULT '',
            created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_emp_assignments_lookup ON employee_assignments(org_id, employee_id, effective_from)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_emp_assignments_mgr ON employee_assignments(org_id, manager_id)")

        # 3. Structured employee documents table with verification status & expiry tracking
        await db.execute('''CREATE TABLE IF NOT EXISTS employee_documents (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            document_type TEXT NOT NULL, title TEXT NOT NULL,
            document_number_masked TEXT NOT NULL DEFAULT '', issue_date TEXT, expiry_date TEXT,
            status TEXT NOT NULL DEFAULT 'VERIFIED', file_url TEXT NOT NULL DEFAULT '',
            attachment_id INTEGER, notes TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_emp_docs_org_emp ON employee_documents(org_id, employee_id)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_emp_docs_expiry ON employee_documents(org_id, expiry_date)")

        # 4. Department registry (soft deactivation support)
        await db.execute('''CREATE TABLE IF NOT EXISTS departments (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL,
            code TEXT NOT NULL DEFAULT '', is_active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(org_id, name COLLATE NOCASE)
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_departments_org ON departments(org_id, is_active)")

        await _backfill_employee_master_data(db)
        await db.execute("INSERT INTO schema_migrations (version) VALUES (23)")
    if 24 not in versions:
        # Unified Multi-Model Pay Engine:
        # 1. Pay agreement extensions on employee_compensation
        for statement in (
            "ALTER TABLE employee_compensation ADD COLUMN standard_hours_per_day REAL NOT NULL DEFAULT 8.0",
            "ALTER TABLE employee_compensation ADD COLUMN standard_hours_per_week REAL NOT NULL DEFAULT 40.0",
            "ALTER TABLE employee_compensation ADD COLUMN pay_group_id INTEGER",
            "ALTER TABLE employee_compensation ADD COLUMN status TEXT NOT NULL DEFAULT 'ACTIVE'",
        ):
            try:
                await db.execute(statement)
            except Exception as exc:
                if not _is_duplicate_column(exc):
                    raise

        # 2. Pay Groups (schedules: WEEKLY, BIWEEKLY, SEMI_MONTHLY, MONTHLY)
        await db.execute('''CREATE TABLE IF NOT EXISTS pay_groups (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL,
            name TEXT NOT NULL, frequency TEXT NOT NULL DEFAULT 'MONTHLY',
            standard_hours_per_day REAL NOT NULL DEFAULT 8.0,
            standard_hours_per_week REAL NOT NULL DEFAULT 40.0,
            description TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_pay_groups_org ON pay_groups(org_id)")

        # 3. Pay Rate Rules (Rate Resolution for Worker+Project, Worker+Site, Trade/Role)
        await db.execute('''CREATE TABLE IF NOT EXISTS pay_rate_rules (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL,
            rule_type TEXT NOT NULL DEFAULT 'WORKER_PROJECT',
            employee_id INTEGER, project_id INTEGER, location TEXT NOT NULL DEFAULT '',
            role TEXT NOT NULL DEFAULT '', rate_minor INTEGER NOT NULL DEFAULT 0,
            overtime_rate_minor INTEGER NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT '₹',
            effective_from TEXT NOT NULL, effective_to TEXT,
            notes TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_pay_rate_rules_lookup ON pay_rate_rules(org_id, employee_id, project_id, effective_from)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_pay_rate_rules_role ON pay_rate_rules(org_id, role, effective_from)")

        # 4. Employee Leaves & Authorized Unpaid Absences (Loss of Pay source)
        await db.execute('''CREATE TABLE IF NOT EXISTS employee_leaves (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
            leave_type TEXT NOT NULL DEFAULT 'UNPAID',
            start_date TEXT NOT NULL, end_date TEXT NOT NULL,
            days_count REAL NOT NULL DEFAULT 1.0, hours_count REAL NOT NULL DEFAULT 8.0,
            status TEXT NOT NULL DEFAULT 'APPROVED',
            reason TEXT NOT NULL DEFAULT '', approved_by_user_id INTEGER, approved_date TEXT,
            meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_employee_leaves_org_emp ON employee_leaves(org_id, employee_id, start_date)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_employee_leaves_status ON employee_leaves(org_id, status)")

        await db.execute("INSERT INTO schema_migrations (version) VALUES (24)")
    if 25 not in versions:
        # Guarantee stamp_url and signature_url exist on orgs table
        for statement in (
            "ALTER TABLE orgs ADD COLUMN stamp_url TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE orgs ADD COLUMN signature_url TEXT NOT NULL DEFAULT ''",
        ):
            try:
                await db.execute(statement)
            except Exception as exc:
                if not _is_duplicate_column(exc):
                    raise
        await db.execute("INSERT INTO schema_migrations (version) VALUES (25)")
    if 26 not in versions:
        # Multi-currency support across employee financial tables (Task 1):
        # Explicit currency tracking for ledger, advances, loans, and reimbursements.
        for statement in (
            "ALTER TABLE employee_ledger ADD COLUMN currency TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employee_advances ADD COLUMN currency TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employee_loans ADD COLUMN currency TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employee_reimbursements ADD COLUMN currency TEXT NOT NULL DEFAULT ''",
        ):
            try:
                await db.execute(statement)
            except Exception as exc:
                if not _is_duplicate_column(exc):
                    raise
        await db.execute("INSERT INTO schema_migrations (version) VALUES (26)")
    if 27 not in versions:
        # Guarantee contractor_type exists on employees table
        try:
            await db.execute("ALTER TABLE employees ADD COLUMN contractor_type TEXT NOT NULL DEFAULT ''")
        except Exception as exc:
            if not _is_duplicate_column(exc):
                raise
        await db.execute("INSERT INTO schema_migrations (version) VALUES (27)")

    if 28 not in versions:
        # Null keeps the legacy all-eligible payroll behavior.
        try:
            await db.execute("ALTER TABLE payroll_runs ADD COLUMN employee_ids_json TEXT")
        except Exception as exc:
            if not _is_duplicate_column(exc):
                raise
        await db.execute("INSERT INTO schema_migrations (version) VALUES (28)")

    if 29 not in versions:
        # Retail modules: price book (items), inventory (stock movements), customer accounts (credit
        # ledger) and goods held for customers. Money is *_minor; quantities are *_milli (3 decimals).
        await db.execute('''CREATE TABLE IF NOT EXISTS items (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL,
            name TEXT NOT NULL, sku TEXT, barcode TEXT, unit TEXT NOT NULL DEFAULT 'each',
            category TEXT NOT NULL DEFAULT '',
            price_minor INTEGER NOT NULL DEFAULT 0, cost_price_minor INTEGER, tax_rate REAL,
            track_stock INTEGER NOT NULL DEFAULT 0, reorder_level_milli INTEGER,
            archived_at TEXT, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_items_org_name ON items(org_id, name COLLATE NOCASE)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_items_org_category ON items(org_id, category)")
        await db.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_items_org_sku ON items(org_id, sku COLLATE NOCASE) WHERE sku IS NOT NULL")
        await db.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_items_org_barcode ON items(org_id, barcode) WHERE barcode IS NOT NULL")

        await db.execute('''CREATE TABLE IF NOT EXISTS stock_movements (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, item_id INTEGER NOT NULL,
            quantity_milli INTEGER NOT NULL, reason TEXT NOT NULL,
            reference_type TEXT, reference_id INTEGER, unit_cost_minor INTEGER,
            note TEXT NOT NULL DEFAULT '', movement_date TEXT NOT NULL,
            created_by_user_id INTEGER, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_stock_movements_item ON stock_movements(org_id, item_id, id)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_stock_movements_date ON stock_movements(org_id, movement_date)")
        await db.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_movements_ref ON stock_movements(org_id, reference_type, reference_id, item_id, reason) "
            "WHERE reference_id IS NOT NULL"
        )

        await db.execute('''CREATE TABLE IF NOT EXISTS account_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, client_id INTEGER NOT NULL,
            entry_type TEXT NOT NULL, direction TEXT NOT NULL, amount_minor INTEGER NOT NULL DEFAULT 0,
            currency TEXT NOT NULL DEFAULT '', entry_date TEXT NOT NULL, due_date TEXT,
            reference_no TEXT NOT NULL DEFAULT '', method TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
            items_json TEXT NOT NULL DEFAULT '[]', related_entry_id INTEGER,
            status TEXT NOT NULL DEFAULT 'active', void_reason TEXT NOT NULL DEFAULT '', voided_at TEXT,
            created_by_user_id INTEGER, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_account_entries_client ON account_entries(org_id, client_id, entry_date, id)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_account_entries_ref ON account_entries(org_id, reference_no)")

        await db.execute('''CREATE TABLE IF NOT EXISTS goods_ledger_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, client_id INTEGER NOT NULL,
            direction TEXT NOT NULL, parent_entry_id INTEGER, description TEXT NOT NULL DEFAULT '',
            quantity_milli INTEGER NOT NULL, unit TEXT NOT NULL DEFAULT '', entry_date TEXT NOT NULL,
            ticket_ref TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
            created_by_user_id INTEGER, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_goods_ledger_client ON goods_ledger_entries(org_id, client_id, entry_date)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_goods_ledger_parent ON goods_ledger_entries(org_id, parent_entry_id)")

        # Existing orgs get the new modules switched OFF; owners turn them on in Settings > Modules.
        existing_orgs = await db.query("SELECT id FROM orgs")
        if existing_orgs:
            await db.batch([
                (
                    "INSERT OR IGNORE INTO org_modules (org_id, module_id, enabled) VALUES (?, ?, 0)",
                    [int(row["id"]), module_id],
                )
                for row in existing_orgs
                for module_id in RETAIL_MODULE_IDS
            ])
        await db.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (29)")      # OR IGNORE: two instances may race here

    if 30 not in versions:
        # Customer accounts: one bill/receipt number per organization (race-safe numbering; blank numbers are not constrained).
        # A database that already holds duplicate numbers (nothing enforced them before) is renumbered first, or the index would fail.
        await _renumber_duplicate_account_references(db)
        await db.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_account_entries_ref ON account_entries(org_id, reference_no) WHERE reference_no <> ''"
        )
        await db.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (30)")

    if 31 not in versions:
        # Migration 31: Subcontractor cumulative payment applications
        await db.execute('''CREATE TABLE IF NOT EXISTS payment_applications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            org_id INTEGER NOT NULL,
            project_id INTEGER NOT NULL,
            contract_id INTEGER,
            application_number INTEGER NOT NULL,
            reference TEXT NOT NULL,
            issue_date TEXT NOT NULL,
            subject TEXT NOT NULL,
            attention TEXT,
            client_name TEXT NOT NULL,
            client_address TEXT,
            project_name TEXT NOT NULL,
            retention_percent REAL NOT NULL DEFAULT 10.0,
            tax_percent REAL NOT NULL DEFAULT 5.0,
            contract_total_minor INTEGER NOT NULL DEFAULT 0,
            previous_work_minor INTEGER NOT NULL DEFAULT 0,
            current_work_minor INTEGER NOT NULL DEFAULT 0,
            cumulative_work_minor INTEGER NOT NULL DEFAULT 0,
            retention_amount_minor INTEGER NOT NULL DEFAULT 0,
            overall_current_minor INTEGER NOT NULL DEFAULT 0,
            tax_amount_minor INTEGER NOT NULL DEFAULT 0,
            total_amount_minor INTEGER NOT NULL DEFAULT 0,
            currency TEXT NOT NULL DEFAULT 'AED',
            status TEXT NOT NULL DEFAULT 'submitted' CHECK(status IN ('draft', 'submitted', 'certified', 'invoiced', 'void')),
            storage_key TEXT,
            lines_json TEXT NOT NULL DEFAULT '[]',
            payment_terms TEXT,
            bank_details TEXT,
            meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE INDEX IF NOT EXISTS idx_payment_applications_org_proj ON payment_applications(org_id, project_id, application_number)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_payment_applications_org_contract ON payment_applications(org_id, contract_id)")

        # Org-wide customer-account reads (payments list, dashboard overview) filter on type, status and a date range.
        await db.execute(
            "CREATE INDEX IF NOT EXISTS idx_account_entries_type_date ON account_entries(org_id, entry_type, status, entry_date)")
        await db.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (31)")

    if 32 not in versions:
        # Price lists (retail `price_book` module): named lists that override item prices. Items keep their base price_minor (the implicit
        # default list); an item without a row in a list falls back to it. A customer's default list is an additive nullable column
        # (clients.meta_json is replaced wholesale by PUT /clients, so a key there would be wiped by any client edit).
        await db.execute('''CREATE TABLE IF NOT EXISTS price_lists (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL,
            name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
            archived_at TEXT, meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_price_lists_org_name ON price_lists(org_id, name COLLATE NOCASE) WHERE archived_at IS NULL")

        await db.execute('''CREATE TABLE IF NOT EXISTS price_list_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, price_list_id INTEGER NOT NULL, item_id INTEGER NOT NULL,
            price_minor INTEGER NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_price_list_items_list_item ON price_list_items(org_id, price_list_id, item_id)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_price_list_items_item ON price_list_items(org_id, item_id)")

        try:
            await db.execute("ALTER TABLE clients ADD COLUMN price_list_id INTEGER")
        except Exception as exc:
            if not _is_duplicate_column(exc):
                raise
        await db.execute("CREATE INDEX IF NOT EXISTS idx_clients_price_list ON clients(org_id, price_list_id)")
        await db.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (32)")

    if 33 not in versions:
        # Sales module (register + analytics over SALE entries): existing orgs get it switched OFF; owners turn it on in Settings > Modules.
        existing_orgs = await db.query("SELECT id FROM orgs")
        if existing_orgs:
            await db.batch([
                (
                    "INSERT OR IGNORE INTO org_modules (org_id, module_id, enabled) VALUES (?, ?, 0)",
                    [int(row["id"]), "sales"],
                )
                for row in existing_orgs
            ])
        # No index here: the sales list and summary read one entry type over a date range, which migration 31's
        # (org_id, entry_type, status, entry_date) index already covers.
        await db.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (33)")

    if 34 not in versions:
        # Per-organization timezone (the retail "today"; existing organizations stay UTC, so nothing changes until an owner sets it)
        # and the `cashier` role (org_members' role CHECK is rebuilt to allow it).
        try:
            await db.execute("ALTER TABLE orgs ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC'")
        except Exception as exc:
            if not _is_duplicate_column(exc):
                raise
        await _allow_cashier_role(db)
        await db.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (34)")

    if 35 not in versions:
        # Optional sales tax (GST / VAT) on customer-account sales: four organization settings (all off / empty by default, so an org that
        # never enables it behaves exactly as before) and the tax part of each entry's amount. `account_sales_tax_rate` NULL = use the
        # organization's default tax rate (tax_rates.is_default). Existing entries keep tax_minor 0 and are never rewritten.
        for statement in (
            "ALTER TABLE orgs ADD COLUMN account_sales_tax_enabled INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE orgs ADD COLUMN account_sales_prices_include_tax INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE orgs ADD COLUMN account_sales_tax_rate REAL",
            "ALTER TABLE orgs ADD COLUMN account_sales_tax_label TEXT NOT NULL DEFAULT 'Tax'",
            "ALTER TABLE account_entries ADD COLUMN tax_minor INTEGER NOT NULL DEFAULT 0",
        ):
            try:
                await db.execute(statement)
            except Exception as exc:
                if not _is_duplicate_column(exc):
                    raise
        await db.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (35)")

    if 36 not in versions:
        # Daily cash close: one row per (organization, calendar day) with what the till should hold (expected), what was counted and
        # the variance. While status = 'closed' the day is LOCKED (customer-account entries dated that day cannot be recorded or voided;
        # day_close.ensure_day_open); 'reopened' keeps the record and lifts the lock. No row exists until an owner/admin closes a day,
        # so existing organizations behave exactly as before.
        await db.execute('''CREATE TABLE IF NOT EXISTS day_closes (
            id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, close_date TEXT NOT NULL,
            expected_json TEXT NOT NULL DEFAULT '{}', counted_json TEXT NOT NULL DEFAULT '{}', variance_json TEXT NOT NULL DEFAULT '{}',
            note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'closed' CHECK(status IN ('closed', 'reopened')),
            closed_by_user_id INTEGER, closed_at TEXT NOT NULL DEFAULT (datetime('now')),
            reopened_by_user_id INTEGER, reopened_at TEXT, reopen_reason TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )''')
        await db.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_day_closes_org_date ON day_closes(org_id, close_date)")
        await db.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (36)")

    if 37 not in versions:
        # Customer credit terms (docs/retail-api-contract.md, "Credit terms and limits") and configurable bill number prefixes ("Bill numbers").
        # Per-customer terms are NULLABLE columns on `clients`, not keys in `meta_json`, because a client edit replaces meta_json from its
        # payload. NULL = not set: the due date falls back to the legacy meta_json.credit_days, then the organization's default due days,
        # and there is no limit. Organization settings default to today's behaviour: policy 'off' and the fixed S- / R- / RT- prefixes.
        for statement in (
            "ALTER TABLE clients ADD COLUMN credit_days INTEGER",
            "ALTER TABLE clients ADD COLUMN credit_limit_minor INTEGER",
            "ALTER TABLE orgs ADD COLUMN credit_limit_policy TEXT NOT NULL DEFAULT 'off'",
            "ALTER TABLE orgs ADD COLUMN account_sale_prefix TEXT NOT NULL DEFAULT 'S-'",
            "ALTER TABLE orgs ADD COLUMN account_receipt_prefix TEXT NOT NULL DEFAULT 'R-'",
            "ALTER TABLE orgs ADD COLUMN account_return_prefix TEXT NOT NULL DEFAULT 'RT-'",
        ):
            try:
                await db.execute(statement)
            except Exception as exc:
                if not _is_duplicate_column(exc):
                    raise
        await db.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (37)")

    if 38 not in versions:
        # Migration 38: Ensure org-wide customer-account index exists for environments where migration 31 was applied before retail modules
        await db.execute(
            "CREATE INDEX IF NOT EXISTS idx_account_entries_type_date ON account_entries(org_id, entry_type, status, entry_date)"
        )
        await db.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (38)")

    if 39 not in versions:
        # Document templates get their own table (they used to live in orgs.meta_json.document_templates, capped at 16 KB for the whole
        # organization). One row per template: the canvas design is `schema_json` (layoutSchemaV2); a template saved before canvas designs
        # keeps its starter id + overrides in `legacy_json` until the app next saves it. `version` is the optimistic-concurrency counter.
        # A name is unique per (org, kind), case-insensitively, and each kind has at most one default.
        await db.execute('''CREATE TABLE IF NOT EXISTS document_templates (
            org_id INTEGER NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('quote', 'invoice', 'letter')),
            name TEXT NOT NULL, schema_json TEXT NOT NULL DEFAULT '{}', legacy_json TEXT, pdf_layout TEXT,
            is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0, 1)), version INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (org_id, id)
        )''')
        await db.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_document_templates_org_kind_name ON document_templates(org_id, kind, name COLLATE NOCASE)")
        await db.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_document_templates_default ON document_templates(org_id, kind) WHERE is_default = 1")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_document_templates_org_kind ON document_templates(org_id, kind, name)")
        await _move_meta_json_templates(db)
        await db.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (39)")

    if 40 not in versions:
        # Template version history: every create, update and restore of a document template also writes one row here (the template's new
        # `version`, its name, canvas, legacy starter, page layout and size), at most 50 per template (the oldest are pruned in the same
        # unit of work). Rows are never rewritten; a restore adds a new row. Deleting a template deletes its history with it. Templates
        # that already exist get a baseline row for their current version so the first save has something to go back to; INSERT OR IGNORE
        # keeps this idempotent.
        await db.execute('''CREATE TABLE IF NOT EXISTS document_template_versions (
            org_id INTEGER NOT NULL, template_id TEXT NOT NULL, version_number INTEGER NOT NULL, name TEXT NOT NULL,
            schema_json TEXT NOT NULL, legacy_json TEXT, pdf_layout TEXT, size_bytes INTEGER NOT NULL,
            created_by_user_id INTEGER, created_at TEXT NOT NULL,
            PRIMARY KEY (org_id, template_id, version_number)
        )''')
        await db.execute(
            "CREATE INDEX IF NOT EXISTS idx_document_template_versions_lookup ON document_template_versions(org_id, template_id, version_number DESC)")
        await db.execute(
            "INSERT OR IGNORE INTO document_template_versions (org_id, template_id, version_number, name, schema_json, legacy_json, pdf_layout, size_bytes, created_by_user_id, created_at) "
            "SELECT org_id, id, version, name, schema_json, legacy_json, pdf_layout, length(CAST(schema_json AS BLOB)), NULL, updated_at FROM document_templates")
        await db.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (40)")

    if 41 not in versions:
        # Template categories and per-customer default templates. `document_templates.category` is a nullable label (NULL = uncategorised,
        # which is every existing row); the one-default-per-kind index becomes one default per (kind, category) so a letter template can be
        # the default of each letter type. COALESCE makes all uncategorised templates of a kind share one slot, exactly as before. The old
        # index is dropped first; both statements are idempotent. `client_template_defaults` maps (customer, document kind) to a template:
        # no foreign keys (like the rest of the schema), the app clears a row when its template or customer is deleted.
        try:
            await db.execute("ALTER TABLE document_templates ADD COLUMN category TEXT")
        except Exception as exc:
            if not _is_duplicate_column(exc):
                raise
        await db.execute("DROP INDEX IF EXISTS uq_document_templates_default")
        await db.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_document_templates_default_category "
            "ON document_templates(org_id, kind, COALESCE(category, '')) WHERE is_default = 1")
        await db.execute('''CREATE TABLE IF NOT EXISTS client_template_defaults (
            org_id INTEGER NOT NULL, client_id INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('quote', 'invoice', 'letter')),
            template_id TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (org_id, client_id, kind)
        )''')
        await db.execute(
            "CREATE INDEX IF NOT EXISTS idx_client_template_defaults_template ON client_template_defaults(org_id, template_id)")
        await db.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (41)")

    if 42 not in versions:
        # The customer's tax registration number (GST / VAT / TRN), printed on documents next to the organization's own. A plain column,
        # not a key in `meta_json`, because a client edit replaces meta_json from its payload. '' = not set, so every existing client
        # prints exactly as before. ADD COLUMN has no IF NOT EXISTS: an already-added column is fine, anything else is a real failure.
        try:
            await db.execute("ALTER TABLE clients ADD COLUMN tax_id TEXT NOT NULL DEFAULT ''")
        except Exception as exc:
            if not _is_duplicate_column(exc):
                raise
        await db.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (42)")

    if 43 not in versions:
        # Composed letters. A saved letter keeps the final rich-text body (`body_html`, '' = a letter generated the old way, which
        # keeps its text in `details` / the PDF only), the customer it was written to (`client_id`, next to the existing
        # `employee_id`), a snapshot of the template it used (`template_id`, `template_version`, `template_name`; the design itself lives in
        # document_template_versions, or in meta_json when it fits) and `updated_at` (NULL = never edited). Plain columns, not keys in
        # `meta_json`: the body alone can pass its 16 KB cap, and the filters below need indexes. Every column is nullable or defaulted,
        # so every existing letter reads exactly as before. ADD COLUMN has no IF NOT EXISTS: an already-added column is fine, anything
        # else is a real failure. The indexes are org-first (every letter query is scoped by org_id).
        for statement in (
            "ALTER TABLE letters ADD COLUMN client_id INTEGER",
            "ALTER TABLE letters ADD COLUMN body_html TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE letters ADD COLUMN template_id TEXT",
            "ALTER TABLE letters ADD COLUMN template_version INTEGER",
            "ALTER TABLE letters ADD COLUMN template_name TEXT",
            "ALTER TABLE letters ADD COLUMN updated_at TEXT",
        ):
            try:
                await db.execute(statement)
            except Exception as exc:
                if not _is_duplicate_column(exc):
                    raise
        await db.execute("CREATE INDEX IF NOT EXISTS idx_letters_org_created ON letters(org_id, created_at, id)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_letters_org_employee ON letters(org_id, employee_id)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_letters_org_client ON letters(org_id, client_id)")
        await db.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (43)")



_TEMPLATE_KINDS = ("quote", "invoice", "letter")


async def _move_meta_json_templates(db: TursoPipelineClient) -> None:
    """Copy every org's `meta_json.document_templates` items into `document_templates`. Idempotent (an existing (org, id) row or a taken
    name is left alone) and non-destructive: the old key stays in `orgs.meta_json` so an older client keeps reading it."""
    import json

    for org in await db.query("SELECT id, meta_json FROM orgs WHERE meta_json LIKE '%document_templates%'"):
        try:
            library = (json.loads(org["meta_json"] or "{}") or {}).get("document_templates")
        except Exception:
            continue
        if not isinstance(library, dict) or library.get("v") != 1 or not isinstance(library.get("items"), list):
            continue
        defaults = library.get("defaultByKind") if isinstance(library.get("defaultByKind"), dict) else {}
        taken = {(r["kind"], str(r["name"]).lower()) for r in await db.query(
            "SELECT kind, name FROM document_templates WHERE org_id = ?", [org["id"]])}
        defaulted = {r["kind"] for r in await db.query(
            "SELECT kind FROM document_templates WHERE org_id = ? AND is_default = 1", [org["id"]])}
        for raw in library["items"][:100]:
            if not isinstance(raw, dict):
                continue
            tid, name, kind = raw.get("id"), raw.get("name"), raw.get("kind")
            if not (isinstance(tid, str) and tid.strip() and len(tid) <= 64 and isinstance(name, str) and name.strip() and kind in _TEMPLATE_KINDS):
                continue
            schema = raw.get("layoutSchemaV2")
            legacy = None
            if not isinstance(schema, dict):
                if not (isinstance(raw.get("basePreset"), str) or isinstance(raw.get("overrides"), dict)):
                    continue
                schema = {}
                legacy = json.dumps({"basePreset": raw.get("basePreset"), "overrides": raw.get("overrides")}, separators=(",", ":"))
            name = name.strip()[:60]
            unique, n = name, 2
            while (kind, unique.lower()) in taken:
                tail = f" ({n})"
                unique, n = name[: 60 - len(tail)] + tail, n + 1
            taken.add((kind, unique.lower()))
            is_default = 1 if defaults.get(kind) == tid and kind not in defaulted else 0
            if is_default:
                defaulted.add(kind)
            pdf_layout = raw.get("pdfLayout") if isinstance(raw.get("pdfLayout"), str) else None
            stamp = raw.get("updatedAt") if isinstance(raw.get("updatedAt"), str) and raw.get("updatedAt") else None
            await db.execute(
                "INSERT OR IGNORE INTO document_templates (org_id, id, kind, name, schema_json, legacy_json, pdf_layout, is_default, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))",
                [org["id"], tid, kind, unique, json.dumps(schema, separators=(",", ":")), legacy, pdf_layout, is_default, stamp])
