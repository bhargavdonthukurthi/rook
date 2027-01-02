use libsql::{Connection, Value as LibsqlValue};
use serde_json::json;

use crate::error::AppError;

pub fn is_duplicate_column(err: &libsql::Error) -> bool {
    let msg = err.to_string().to_lowercase();
    msg.contains("duplicate column") || msg.contains("already exists") || msg.contains("duplicate")
}

pub async fn execute_ignore_dup(conn: &Connection, sql: &str) -> Result<(), AppError> {
    if let Err(err) = conn.execute(sql, ()).await {
        if !is_duplicate_column(&err) {
            return Err(AppError::Database(err));
        }
    }

    Ok(())
}

async fn table_exists(conn: &Connection, table: &str) -> Result<bool, AppError> {
    let mut rows = conn
        .query(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
            [LibsqlValue::Text(table.to_string())],
        )
        .await?;
    let found = rows.next().await?.is_some();
    while rows.next().await?.is_some() {}
    Ok(found)
}

async fn table_has_columns(
    conn: &Connection,
    table: &str,
    required: &[&str],
) -> Result<bool, AppError> {
    let mut rows = conn
        .query(&format!("PRAGMA table_info({})", table), ())
        .await?;
    let mut cols = std::collections::HashSet::new();
    while let Some(row) = rows.next().await? {
        if let Ok(name) = row.get::<String>(1) {
            cols.insert(name);
        }
    }
    Ok(required.iter().all(|c| cols.contains(*c)))
}

pub const CURRENT_MODULE_IDS: [&str; 19] = crate::modules::CANONICAL_MODULE_IDS;

pub const RETAIL_MODULE_IDS: [&str; 6] = [
    "price_book",
    "customer_accounts",
    "inventory",
    "goods_ledger",
    "sales",
    "suppliers",
];

pub const LEGACY_MODULE_IDS: [&str; 10] = [
    "dashboard",
    "projects",
    "clients",
    "quotes",
    "invoices",
    "payments",
    "employees",
    "team",
    "letters",
    "doc_stamper",
];

pub async fn migrate(conn: &Connection) -> Result<(), AppError> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        (),
    )
    .await?;

    let mut rows = conn
        .query("SELECT version FROM schema_migrations", ())
        .await?;
    let mut versions = std::collections::HashSet::new();
    while let Some(r) = rows.next().await? {
        if let Ok(v) = r.get_value(0) {
            if let Some(num) = v.as_integer() {
                versions.insert(*num);
            }
        }
    }

    // Migration 1: Base Flutter-owned schema
    if !versions.contains(&1) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                email TEXT COLLATE NOCASE, display_name TEXT NOT NULL DEFAULT '', password_hash TEXT NOT NULL,
                is_super_admin INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active',
                default_org_id INTEGER, last_login_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS orgs (
                id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
                tagline TEXT, industry TEXT, address TEXT, phone TEXT, email TEXT, website TEXT, tax_id TEXT,
                registration_number TEXT, founded_year TEXT, company_size TEXT, logo_url TEXT,
                bank_details TEXT NOT NULL DEFAULT '', currency TEXT NOT NULL DEFAULT '₹', status TEXT NOT NULL DEFAULT 'active',
                created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS org_members (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
                role TEXT NOT NULL CHECK(role IN ('owner','admin','member','viewer')), invited_by INTEGER,
                joined_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(org_id, user_id)
            )"#,
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS employees (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL, email TEXT,
                phone TEXT NOT NULL DEFAULT '', role TEXT, department TEXT, salary REAL, joining_date TEXT,
                status TEXT DEFAULT 'Active', date_of_birth TEXT, nationality TEXT, national_id TEXT,
                passport_number TEXT, passport_expiry TEXT, meta_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS clients (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL,
                contact_name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
                address TEXT NOT NULL DEFAULT '', industry TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '',
                notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'Active',
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS projects (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, client_id INTEGER, name TEXT NOT NULL,
                tagline TEXT NOT NULL DEFAULT '', contract_value REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'Active',
                start_date TEXT NOT NULL, end_date TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS project_milestones (
                id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '',
                billing_percentage REAL NOT NULL DEFAULT 0, amount REAL NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'Pending', invoice_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS project_expenses (
                id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, type TEXT NOT NULL DEFAULT 'Labor',
                description TEXT NOT NULL DEFAULT '', amount REAL NOT NULL DEFAULT 0,
                date_logged TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS documents (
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
            )"#,
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS invoice_payments (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, invoice_id INTEGER NOT NULL,
                amount REAL NOT NULL, payment_date TEXT NOT NULL, method TEXT NOT NULL DEFAULT 'Bank Transfer',
                notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS letters (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER,
                candidate_name TEXT NOT NULL DEFAULT '', letter_type TEXT NOT NULL, issue_date TEXT NOT NULL,
                subject TEXT NOT NULL DEFAULT '', signatory_name TEXT NOT NULL DEFAULT '',
                signatory_title TEXT NOT NULL DEFAULT '', details TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
                storage_key TEXT, created_by_user_id INTEGER,
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS attachments (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL,
                owner_type TEXT NOT NULL DEFAULT '', owner_id INTEGER NOT NULL DEFAULT 0,
                entity_type TEXT NOT NULL DEFAULT '', entity_id INTEGER NOT NULL DEFAULT 0,
                filename TEXT NOT NULL DEFAULT '', mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
                content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
                size_bytes INTEGER NOT NULL DEFAULT 0, bytes BLOB, data BLOB,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;

        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (1)",
            (),
        )
        .await?;
    }

    // Migration 2: Auth sessions
    if !versions.contains(&2) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS auth_sessions (
                id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, token_hash TEXT NOT NULL,
                expires_at TEXT NOT NULL, revoked_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (2)",
            (),
        )
        .await?;
    }

    // Migration 3: Org stamps and signatures
    if !versions.contains(&3) {
        execute_ignore_dup(
            conn,
            "ALTER TABLE orgs ADD COLUMN stamp_url TEXT NOT NULL DEFAULT ''",
        )
        .await?;
        execute_ignore_dup(
            conn,
            "ALTER TABLE orgs ADD COLUMN signature_url TEXT NOT NULL DEFAULT ''",
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (3)",
            (),
        )
        .await?;
    }

    // Migration 4: OAuth codes
    if !versions.contains(&4) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS oauth_codes (
                id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, code_hash TEXT NOT NULL,
                expires_at TEXT NOT NULL, used_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (4)",
            (),
        )
        .await?;
    }

    // Migration 5: Auth OTPs
    if !versions.contains(&5) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS auth_otps (
                id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL COLLATE NOCASE, otp_code TEXT NOT NULL,
                expires_at TEXT NOT NULL, used_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_auth_otps_email ON auth_otps(email)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (5)",
            (),
        )
        .await?;
    }

    // Migration 6: Org modules, Branding, Events, Tax Rates
    if !versions.contains(&6) {
        for stmt in [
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
        ] {
            execute_ignore_dup(conn, stmt).await?;
        }

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS org_modules (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, module_id TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1, meta_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(org_id, module_id)
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_org_modules_org ON org_modules(org_id)",
            (),
        )
        .await?;

        // Backfill legacy modules for existing orgs
        let mut orgs_rows = conn.query("SELECT id FROM orgs", ()).await?;
        let mut org_ids = Vec::new();
        while let Some(r) = orgs_rows.next().await? {
            if let Ok(v) = r.get_value(0) {
                if let Some(id) = v.as_integer() {
                    org_ids.push(*id);
                }
            }
        }
        for org_id in org_ids {
            for m in LEGACY_MODULE_IDS {
                conn.execute(
                    "INSERT OR IGNORE INTO org_modules (org_id, module_id, enabled) VALUES (?, ?, 1)",
                    [LibsqlValue::Integer(org_id), LibsqlValue::Text(m.to_string())],
                )
                .await?;
            }
        }

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, event_type TEXT NOT NULL,
                entity_type TEXT, entity_id INTEGER, payload_json TEXT NOT NULL DEFAULT '{}',
                created_by_user_id INTEGER, ip_address TEXT, user_agent TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_events_org_created ON events(org_id, created_at)",
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS tax_rates (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL,
                percent REAL NOT NULL DEFAULT 0, is_default INTEGER NOT NULL DEFAULT 0,
                meta_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_tax_rates_org ON tax_rates(org_id)",
            (),
        )
        .await?;

        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (6)",
            (),
        )
        .await?;
    }

    // Migration 7: Richer totals panel
    if !versions.contains(&7) {
        for stmt in [
            "ALTER TABLE documents ADD COLUMN discount_value REAL NOT NULL DEFAULT 0",
            "ALTER TABLE documents ADD COLUMN discount_is_percent INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE documents ADD COLUMN shipping_charges REAL NOT NULL DEFAULT 0",
            "ALTER TABLE documents ADD COLUMN adjustment REAL NOT NULL DEFAULT 0",
            "ALTER TABLE documents ADD COLUMN round_off REAL NOT NULL DEFAULT 0",
        ] {
            execute_ignore_dup(conn, stmt).await?;
        }
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (7)",
            (),
        )
        .await?;
    }

    // Migration 8: Attachment and Letter storage key
    if !versions.contains(&8) {
        execute_ignore_dup(conn, "ALTER TABLE attachments ADD COLUMN storage_key TEXT").await?;
        execute_ignore_dup(
            conn,
            "ALTER TABLE attachments ADD COLUMN owner_type TEXT NOT NULL DEFAULT ''",
        )
        .await?;
        execute_ignore_dup(
            conn,
            "ALTER TABLE attachments ADD COLUMN owner_id INTEGER NOT NULL DEFAULT 0",
        )
        .await?;
        execute_ignore_dup(
            conn,
            "ALTER TABLE attachments ADD COLUMN mime_type TEXT NOT NULL DEFAULT 'application/octet-stream'",
        )
        .await?;
        execute_ignore_dup(conn, "ALTER TABLE attachments ADD COLUMN bytes BLOB").await?;
        execute_ignore_dup(conn, "ALTER TABLE letters ADD COLUMN storage_key TEXT").await?;
        execute_ignore_dup(
            conn,
            "ALTER TABLE letters ADD COLUMN created_by_user_id INTEGER",
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (8)",
            (),
        )
        .await?;
    }

    // Migration 9: Presets and meta_json
    if !versions.contains(&9) {
        for stmt in [
            "ALTER TABLE orgs ADD COLUMN business_type TEXT NOT NULL DEFAULT 'custom'",
            "ALTER TABLE orgs ADD COLUMN plan_id TEXT NOT NULL DEFAULT 'trial'",
            "ALTER TABLE orgs ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
            "ALTER TABLE clients ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
            "ALTER TABLE projects ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
            "ALTER TABLE documents ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
            "ALTER TABLE invoice_payments ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
        ] {
            execute_ignore_dup(conn, stmt).await?;
        }
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (9)",
            (),
        )
        .await?;
    }

    // Migration 10: Employees meta_json
    if !versions.contains(&10) {
        execute_ignore_dup(
            conn,
            "ALTER TABLE employees ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (10)",
            (),
        )
        .await?;
    }

    // Migration 11: Milestones and expenses meta_json
    if !versions.contains(&11) {
        for stmt in [
            "ALTER TABLE project_milestones ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
            "ALTER TABLE project_expenses ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
            "ALTER TABLE attachments ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
        ] {
            execute_ignore_dup(conn, stmt).await?;
        }
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (11)",
            (),
        )
        .await?;
    }

    // Migration 12: Event envelope v2 & event consumers
    if !versions.contains(&12) {
        for stmt in [
            "ALTER TABLE events ADD COLUMN event_version INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE events ADD COLUMN actor_type TEXT NOT NULL DEFAULT 'user'",
            "ALTER TABLE events ADD COLUMN actor_id INTEGER",
            "ALTER TABLE events ADD COLUMN idempotency_key TEXT",
            "ALTER TABLE events ADD COLUMN correlation_id TEXT",
        ] {
            execute_ignore_dup(conn, stmt).await?;
        }
        conn.execute(
            "UPDATE events SET actor_id = created_by_user_id WHERE actor_id IS NULL AND created_by_user_id IS NOT NULL",
            (),
        )
        .await?;
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS event_consumers (
                consumer TEXT PRIMARY KEY, last_event_id INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_events_type_id ON events(event_type, id)",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_events_entity ON events(entity_type, entity_id)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (12)",
            (),
        )
        .await?;
    }

    // Migration 13: API keys & Idempotency store
    if !versions.contains(&13) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS api_keys (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL,
                key_prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, scopes_json TEXT NOT NULL DEFAULT '[]',
                created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
                last_used_at TEXT, expires_at TEXT, revoked_at TEXT
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_api_keys_org ON api_keys(org_id)",
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS idempotency_keys (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, principal TEXT NOT NULL, idem_key TEXT NOT NULL,
                method TEXT NOT NULL, path TEXT NOT NULL, request_hash TEXT NOT NULL, status_code INTEGER, response_json TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(org_id, principal, idem_key)
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_idempotency_created ON idempotency_keys(created_at)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (13)",
            (),
        )
        .await?;
    }

    // Migration 14: Minor unit money on documents
    if !versions.contains(&14) {
        for stmt in [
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
        ] {
            execute_ignore_dup(conn, stmt).await?;
        }
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_currency ON documents(org_id, currency)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (14)",
            (),
        )
        .await?;
    }

    // Migration 15: Worker leases and notification drafts
    if !versions.contains(&15) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS worker_leases (
                name TEXT PRIMARY KEY, holder TEXT NOT NULL, expires_at TEXT NOT NULL, heartbeat_at TEXT NOT NULL
            )"#,
            (),
        )
        .await?;
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS notification_drafts (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, kind TEXT NOT NULL,
                entity_type TEXT, entity_id INTEGER, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
                recipient TEXT NOT NULL DEFAULT '', channel TEXT NOT NULL DEFAULT 'email',
                status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','dismissed','expired')),
                source_event_id INTEGER, dedupe_key TEXT NOT NULL, meta_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_by_user_id INTEGER, decided_at TEXT,
                UNIQUE(org_id, dedupe_key)
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_notification_drafts_org_status ON notification_drafts(org_id, status, id)",
            (),
        )
        .await?;
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_events_idempotency ON events(org_id, event_type, idempotency_key) WHERE idempotency_key IS NOT NULL",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (15)",
            (),
        )
        .await?;
    }

    // Migration 16: Employee PII, org soft deletion, backup runs
    if !versions.contains(&16) {
        execute_ignore_dup(conn, "ALTER TABLE employees ADD COLUMN pii_enc TEXT").await?;
        execute_ignore_dup(
            conn,
            "ALTER TABLE orgs ADD COLUMN deletion_requested_at TEXT",
        )
        .await?;
        execute_ignore_dup(
            conn,
            "ALTER TABLE orgs ADD COLUMN deletion_requested_by INTEGER",
        )
        .await?;
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS backup_runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT, object_key TEXT NOT NULL, size_bytes INTEGER NOT NULL DEFAULT 0,
                row_counts_json TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'ok', error TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (16)",
            (),
        )
        .await?;
    }

    // Migration 17: Projects, milestones, expenses minor units
    if !versions.contains(&17) {
        for stmt in [
            "ALTER TABLE projects ADD COLUMN contract_value_minor INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE project_milestones ADD COLUMN amount_minor INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE project_expenses ADD COLUMN amount_minor INTEGER NOT NULL DEFAULT 0",
        ] {
            execute_ignore_dup(conn, stmt).await?;
        }
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (17)",
            (),
        )
        .await?;
    }

    // Migration 18: Employee compensation & components
    if !versions.contains(&18) {
        for stmt in [
            "ALTER TABLE employees ADD COLUMN worker_type TEXT NOT NULL DEFAULT 'employee'",
            "ALTER TABLE employees ADD COLUMN employee_code TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employees ADD COLUMN employment_type TEXT NOT NULL DEFAULT 'FULL_TIME'",
            "ALTER TABLE employees ADD COLUMN manager_id INTEGER",
            "ALTER TABLE employees ADD COLUMN work_location TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employees ADD COLUMN address TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employees ADD COLUMN leaving_date TEXT",
        ] {
            execute_ignore_dup(conn, stmt).await?;
        }

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS employee_compensation (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
                pay_type TEXT NOT NULL DEFAULT 'monthly_salary', rate_minor INTEGER NOT NULL DEFAULT 0,
                currency TEXT NOT NULL DEFAULT '₹', overtime_rate_minor INTEGER NOT NULL DEFAULT 0,
                overtime_multiplier REAL NOT NULL DEFAULT 1.5, effective_from TEXT NOT NULL, effective_to TEXT,
                notes TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_employee_comp_lookup ON employee_compensation(org_id, employee_id, effective_from)",
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS compensation_components (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, compensation_id INTEGER NOT NULL,
                component_type TEXT NOT NULL, name TEXT NOT NULL, amount_minor INTEGER NOT NULL DEFAULT 0,
                percentage REAL NOT NULL DEFAULT 0, frequency TEXT NOT NULL DEFAULT 'RECURRING',
                is_taxable INTEGER NOT NULL DEFAULT 1, meta_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_comp_components_comp ON compensation_components(org_id, compensation_id)",
            (),
        )
        .await?;

        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (18)",
            (),
        )
        .await?;
    }

    // Migration 19: Timesheets & work records
    if !versions.contains(&19) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS timesheets (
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
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_timesheets_org_date ON timesheets(org_id, work_date)",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_timesheets_emp_date ON timesheets(org_id, employee_id, work_date)",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_timesheets_proj_date ON timesheets(org_id, project_id, work_date)",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_timesheets_status ON timesheets(org_id, status)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (19)",
            (),
        )
        .await?;
    }

    // Migration 20: Contracts, Schedule of values, Change orders
    if !versions.contains(&20) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS contracts (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, project_id INTEGER NOT NULL,
                client_id INTEGER, contract_number TEXT NOT NULL, title TEXT NOT NULL,
                contract_type TEXT NOT NULL DEFAULT 'CLIENT', billing_model TEXT NOT NULL DEFAULT 'FIXED_PRICE',
                original_value_minor INTEGER NOT NULL DEFAULT 0, revised_value_minor INTEGER NOT NULL DEFAULT 0,
                currency TEXT NOT NULL DEFAULT '₹', retention_percent REAL NOT NULL DEFAULT 0.0,
                status TEXT NOT NULL DEFAULT 'ACTIVE', start_date TEXT NOT NULL, end_date TEXT,
                payment_terms TEXT NOT NULL DEFAULT '', billing_frequency TEXT NOT NULL DEFAULT 'MONTHLY',
                notes TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_contracts_org_proj ON contracts(org_id, project_id)",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_contracts_org_status ON contracts(org_id, status)",
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS contract_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, contract_id INTEGER NOT NULL,
                item_number TEXT NOT NULL DEFAULT '', description TEXT NOT NULL,
                item_type TEXT NOT NULL DEFAULT 'FIXED', unit_of_measure TEXT NOT NULL DEFAULT 'UNITS',
                quantity REAL NOT NULL DEFAULT 1.0, unit_rate_minor INTEGER NOT NULL DEFAULT 0,
                total_amount_minor INTEGER NOT NULL DEFAULT 0, progress_percent REAL NOT NULL DEFAULT 0.0,
                billed_amount_minor INTEGER NOT NULL DEFAULT 0, retention_applicable INTEGER NOT NULL DEFAULT 1,
                status TEXT NOT NULL DEFAULT 'PENDING', sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_contract_items_lookup ON contract_items(org_id, contract_id)",
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS contract_change_orders (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, contract_id INTEGER NOT NULL,
                change_order_number TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
                amount_minor INTEGER NOT NULL DEFAULT 0, time_extension_days INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'DRAFT', requested_date TEXT, approved_date TEXT,
                approved_by_user_id INTEGER, effective_date TEXT, meta_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_change_orders_lookup ON contract_change_orders(org_id, contract_id)",
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS invoice_line_sources (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, invoice_id INTEGER NOT NULL,
                line_index INTEGER NOT NULL DEFAULT 0, source_type TEXT NOT NULL, source_id INTEGER NOT NULL,
                amount_minor INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(org_id, source_type, source_id)
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_line_sources_invoice ON invoice_line_sources(org_id, invoice_id)",
            (),
        )
        .await?;

        for stmt in [
            "ALTER TABLE timesheets ADD COLUMN contract_id INTEGER",
            "ALTER TABLE timesheets ADD COLUMN invoice_id INTEGER",
            "ALTER TABLE timesheets ADD COLUMN billed_at TEXT",
            "ALTER TABLE project_milestones ADD COLUMN contract_id INTEGER",
            "ALTER TABLE documents ADD COLUMN contract_id INTEGER",
        ] {
            execute_ignore_dup(conn, stmt).await?;
        }
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (20)",
            (),
        )
        .await?;
    }

    // Migration 21: Employee financial management (advances, loans, reimbursements, ledger)
    if !versions.contains(&21) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS employee_advances (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
                advance_number TEXT NOT NULL, advance_type TEXT NOT NULL DEFAULT 'SALARY',
                amount_minor INTEGER NOT NULL DEFAULT 0, disbursed_date TEXT,
                status TEXT NOT NULL DEFAULT 'REQUESTED', approved_by_user_id INTEGER,
                approved_date TEXT, repaid_amount_minor INTEGER NOT NULL DEFAULT 0,
                recovery_method TEXT NOT NULL DEFAULT 'NEXT_PAYROLL', notes TEXT NOT NULL DEFAULT '',
                meta_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_advances_org_emp ON employee_advances(org_id, employee_id)",
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS employee_loans (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
                loan_number TEXT NOT NULL, principal_minor INTEGER NOT NULL DEFAULT 0,
                interest_rate REAL NOT NULL DEFAULT 0.0, term_months INTEGER NOT NULL DEFAULT 12,
                monthly_installment_minor INTEGER NOT NULL DEFAULT 0, disbursed_date TEXT,
                status TEXT NOT NULL DEFAULT 'REQUESTED', total_repaid_minor INTEGER NOT NULL DEFAULT 0,
                balance_minor INTEGER NOT NULL DEFAULT 0, approved_by_user_id INTEGER,
                approved_date TEXT, notes TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_loans_org_emp ON employee_loans(org_id, employee_id)",
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS employee_reimbursements (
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
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_reimbursements_org_emp ON employee_reimbursements(org_id, employee_id, expense_date)",
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS employee_ledger (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
                entry_date TEXT NOT NULL, entry_type TEXT NOT NULL, amount_minor INTEGER NOT NULL DEFAULT 0,
                direction TEXT NOT NULL, reference_type TEXT NOT NULL DEFAULT '',
                reference_id INTEGER, notes TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_emp_ledger_emp_date ON employee_ledger(org_id, employee_id, entry_date)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (21)",
            (),
        )
        .await?;
    }

    // Migration 22: Payroll engine (payroll_runs & payslips)
    if !versions.contains(&22) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS payroll_runs (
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
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_payroll_runs_org ON payroll_runs(org_id, status)",
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS payslips (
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
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_payslips_run ON payslips(org_id, payroll_run_id)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (22)",
            (),
        )
        .await?;
    }

    // Migration 23: Master data, hierarchy, documents, departments
    if !versions.contains(&23) {
        for stmt in [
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
        ] {
            execute_ignore_dup(conn, stmt).await?;
        }

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS employee_assignments (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
                job_title TEXT NOT NULL DEFAULT '', department TEXT NOT NULL DEFAULT '',
                manager_id INTEGER, location TEXT NOT NULL DEFAULT '', employment_type TEXT NOT NULL DEFAULT 'FULL_TIME',
                effective_from TEXT NOT NULL, effective_to TEXT, notes TEXT NOT NULL DEFAULT '',
                created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS employee_documents (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
                document_type TEXT NOT NULL, title TEXT NOT NULL,
                document_number_masked TEXT NOT NULL DEFAULT '', issue_date TEXT, expiry_date TEXT,
                status TEXT NOT NULL DEFAULT 'VERIFIED', file_url TEXT NOT NULL DEFAULT '',
                attachment_id INTEGER, notes TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
                created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS departments (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL,
                code TEXT NOT NULL DEFAULT '', is_active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(org_id, name COLLATE NOCASE)
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (23)",
            (),
        )
        .await?;
    }

    // Migration 24: Pay groups, pay rate rules, leaves
    if !versions.contains(&24) {
        for stmt in [
            "ALTER TABLE employee_compensation ADD COLUMN standard_hours_per_day REAL NOT NULL DEFAULT 8.0",
            "ALTER TABLE employee_compensation ADD COLUMN standard_hours_per_week REAL NOT NULL DEFAULT 40.0",
            "ALTER TABLE employee_compensation ADD COLUMN pay_group_id INTEGER",
            "ALTER TABLE employee_compensation ADD COLUMN status TEXT NOT NULL DEFAULT 'ACTIVE'",
        ] {
            execute_ignore_dup(conn, stmt).await?;
        }

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS pay_groups (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL,
                name TEXT NOT NULL, frequency TEXT NOT NULL DEFAULT 'MONTHLY',
                standard_hours_per_day REAL NOT NULL DEFAULT 8.0,
                standard_hours_per_week REAL NOT NULL DEFAULT 40.0,
                description TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS pay_rate_rules (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL,
                rule_type TEXT NOT NULL DEFAULT 'WORKER_PROJECT',
                employee_id INTEGER, project_id INTEGER, location TEXT NOT NULL DEFAULT '',
                role TEXT NOT NULL DEFAULT '', rate_minor INTEGER NOT NULL DEFAULT 0,
                overtime_rate_minor INTEGER NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT '₹',
                effective_from TEXT NOT NULL, effective_to TEXT,
                notes TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS employee_leaves (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
                leave_type TEXT NOT NULL DEFAULT 'UNPAID',
                start_date TEXT NOT NULL, end_date TEXT NOT NULL,
                days_count REAL NOT NULL DEFAULT 1.0, hours_count REAL NOT NULL DEFAULT 8.0,
                status TEXT NOT NULL DEFAULT 'APPROVED',
                reason TEXT NOT NULL DEFAULT '', approved_by_user_id INTEGER, approved_date TEXT,
                meta_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (24)",
            (),
        )
        .await?;
    }

    // Migration 25: Guarantee stamp_url and signature_url exist
    if !versions.contains(&25) {
        execute_ignore_dup(
            conn,
            "ALTER TABLE orgs ADD COLUMN stamp_url TEXT NOT NULL DEFAULT ''",
        )
        .await?;
        execute_ignore_dup(
            conn,
            "ALTER TABLE orgs ADD COLUMN signature_url TEXT NOT NULL DEFAULT ''",
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (25)",
            (),
        )
        .await?;
    }

    // Migration 26: Multi-currency across employee financial tables
    if !versions.contains(&26) {
        for stmt in [
            "ALTER TABLE employee_ledger ADD COLUMN currency TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employee_advances ADD COLUMN currency TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employee_loans ADD COLUMN currency TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE employee_reimbursements ADD COLUMN currency TEXT NOT NULL DEFAULT ''",
        ] {
            execute_ignore_dup(conn, stmt).await?;
        }
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (26)",
            (),
        )
        .await?;
    }

    // Migration 27: Contractor type
    if !versions.contains(&27) {
        execute_ignore_dup(
            conn,
            "ALTER TABLE employees ADD COLUMN contractor_type TEXT NOT NULL DEFAULT ''",
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (27)",
            (),
        )
        .await?;
    }

    // Migration 28: Payroll employee_ids_json
    if !versions.contains(&28) {
        execute_ignore_dup(
            conn,
            "ALTER TABLE payroll_runs ADD COLUMN employee_ids_json TEXT",
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (28)",
            (),
        )
        .await?;
    }

    // Migration 29: Retail modules (items, stock_movements, account_entries, goods_ledger_entries)
    if !versions.contains(&29) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS items (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL,
                name TEXT NOT NULL, sku TEXT, barcode TEXT, unit TEXT NOT NULL DEFAULT 'each',
                category TEXT NOT NULL DEFAULT '',
                price_minor INTEGER NOT NULL DEFAULT 0, cost_price_minor INTEGER, tax_rate REAL,
                track_stock INTEGER NOT NULL DEFAULT 0, reorder_level_milli INTEGER,
                archived_at TEXT, meta_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_items_org_name ON items(org_id, name COLLATE NOCASE)",
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS stock_movements (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, item_id INTEGER NOT NULL,
                quantity_milli INTEGER NOT NULL, reason TEXT NOT NULL,
                reference_type TEXT, reference_id INTEGER, unit_cost_minor INTEGER,
                note TEXT NOT NULL DEFAULT '', movement_date TEXT NOT NULL,
                created_by_user_id INTEGER, meta_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_stock_movements_item ON stock_movements(org_id, item_id, id)",
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS account_entries (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, client_id INTEGER NOT NULL,
                entry_type TEXT NOT NULL, direction TEXT NOT NULL, amount_minor INTEGER NOT NULL DEFAULT 0,
                currency TEXT NOT NULL DEFAULT '', entry_date TEXT NOT NULL, due_date TEXT,
                reference_no TEXT NOT NULL DEFAULT '', method TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
                items_json TEXT NOT NULL DEFAULT '[]', related_entry_id INTEGER,
                status TEXT NOT NULL DEFAULT 'active', void_reason TEXT NOT NULL DEFAULT '', voided_at TEXT,
                created_by_user_id INTEGER, meta_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_account_entries_client ON account_entries(org_id, client_id, entry_date, id)",
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS goods_ledger_entries (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, client_id INTEGER NOT NULL,
                direction TEXT NOT NULL, parent_entry_id INTEGER, description TEXT NOT NULL DEFAULT '',
                quantity_milli INTEGER NOT NULL, unit TEXT NOT NULL DEFAULT '', entry_date TEXT NOT NULL,
                ticket_ref TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
                created_by_user_id INTEGER, meta_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_goods_ledger_client ON goods_ledger_entries(org_id, client_id, entry_date)",
            (),
        )
        .await?;

        // Backfill retail modules as disabled (0) for existing orgs
        let mut orgs_rows = conn.query("SELECT id FROM orgs", ()).await?;
        let mut org_ids = Vec::new();
        while let Some(r) = orgs_rows.next().await? {
            if let Ok(v) = r.get_value(0) {
                if let Some(id) = v.as_integer() {
                    org_ids.push(*id);
                }
            }
        }
        for org_id in org_ids {
            for m in RETAIL_MODULE_IDS {
                conn.execute(
                    "INSERT OR IGNORE INTO org_modules (org_id, module_id, enabled) VALUES (?, ?, 0)",
                    [LibsqlValue::Integer(org_id), LibsqlValue::Text(m.to_string())],
                )
                .await?;
            }
        }

        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (29)",
            (),
        )
        .await?;
    }

    // Migration 30: Unique reference numbers on account entries
    if !versions.contains(&30) {
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_account_entries_ref ON account_entries(org_id, reference_no) WHERE reference_no <> ''",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (30)",
            (),
        )
        .await?;
    }

    // Migration 31: Subcontractor payment applications
    if !versions.contains(&31) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS payment_applications (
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
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_payment_applications_org_proj ON payment_applications(org_id, project_id, application_number)",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_account_entries_type_date ON account_entries(org_id, entry_type, status, entry_date)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (31)",
            (),
        )
        .await?;
    }

    // Migration 32: Price lists and customer assignment
    if !versions.contains(&32) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS price_lists (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL,
                name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
                archived_at TEXT, meta_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_price_lists_org_name ON price_lists(org_id, name COLLATE NOCASE) WHERE archived_at IS NULL",
            (),
        )
        .await?;

        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS price_list_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, price_list_id INTEGER NOT NULL, item_id INTEGER NOT NULL,
                price_minor INTEGER NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_price_list_items_list_item ON price_list_items(org_id, price_list_id, item_id)",
            (),
        )
        .await?;

        execute_ignore_dup(conn, "ALTER TABLE clients ADD COLUMN price_list_id INTEGER").await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_clients_price_list ON clients(org_id, price_list_id)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (32)",
            (),
        )
        .await?;
    }

    // Migration 33: Sales module entitlement
    if !versions.contains(&33) {
        let mut orgs_rows = conn.query("SELECT id FROM orgs", ()).await?;
        let mut org_ids = Vec::new();
        while let Some(r) = orgs_rows.next().await? {
            if let Ok(v) = r.get_value(0) {
                if let Some(id) = v.as_integer() {
                    org_ids.push(*id);
                }
            }
        }
        for org_id in org_ids {
            conn.execute(
                "INSERT OR IGNORE INTO org_modules (org_id, module_id, enabled) VALUES (?, 'sales', 0)",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        }
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (33)",
            (),
        )
        .await?;
    }

    // Migration 34: Org timezone and Cashier role
    if !versions.contains(&34) {
        execute_ignore_dup(
            conn,
            "ALTER TABLE orgs ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC'",
        )
        .await?;

        // Rebuild org_members table atomically to allow 'cashier' role in check constraint
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS org_members_v34 (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
                role TEXT NOT NULL CHECK(role IN ('owner','admin','member','cashier','viewer')), invited_by INTEGER,
                joined_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(org_id, user_id)
            )"#,
            (),
        )
        .await?;

        tx.execute(
            "INSERT OR IGNORE INTO org_members_v34 (id, org_id, user_id, role, invited_by, joined_at) \
             SELECT id, org_id, user_id, role, invited_by, joined_at FROM org_members",
            (),
        )
        .await?;

        tx.execute("DROP TABLE org_members", ()).await?;
        tx.execute("ALTER TABLE org_members_v34 RENAME TO org_members", ())
            .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_org_members_user ON org_members(user_id)",
            (),
        )
        .await?;

        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (34)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 35: Sales tax settings and tax_minor
    if !versions.contains(&35) {
        for stmt in [
            "ALTER TABLE orgs ADD COLUMN account_sales_tax_enabled INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE orgs ADD COLUMN account_sales_prices_include_tax INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE orgs ADD COLUMN account_sales_tax_rate REAL",
            "ALTER TABLE orgs ADD COLUMN account_sales_tax_label TEXT NOT NULL DEFAULT 'Tax'",
            "ALTER TABLE account_entries ADD COLUMN tax_minor INTEGER NOT NULL DEFAULT 0",
        ] {
            execute_ignore_dup(conn, stmt).await?;
        }
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (35)",
            (),
        )
        .await?;
    }

    // Migration 36: Day closes (calendar lock)
    if !versions.contains(&36) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS day_closes (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, close_date TEXT NOT NULL,
                expected_json TEXT NOT NULL DEFAULT '{}', counted_json TEXT NOT NULL DEFAULT '{}', variance_json TEXT NOT NULL DEFAULT '{}',
                note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'closed' CHECK(status IN ('closed', 'reopened')),
                closed_by_user_id INTEGER, closed_at TEXT NOT NULL DEFAULT (datetime('now')),
                reopened_by_user_id INTEGER, reopened_at TEXT, reopen_reason TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_day_closes_org_date ON day_closes(org_id, close_date)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (36)",
            (),
        )
        .await?;
    }

    // Migration 37: Credit terms and bill prefixes
    if !versions.contains(&37) {
        for stmt in [
            "ALTER TABLE clients ADD COLUMN credit_days INTEGER",
            "ALTER TABLE clients ADD COLUMN credit_limit_minor INTEGER",
            "ALTER TABLE orgs ADD COLUMN credit_limit_policy TEXT NOT NULL DEFAULT 'off'",
            "ALTER TABLE orgs ADD COLUMN account_sale_prefix TEXT NOT NULL DEFAULT 'S-'",
            "ALTER TABLE orgs ADD COLUMN account_receipt_prefix TEXT NOT NULL DEFAULT 'R-'",
            "ALTER TABLE orgs ADD COLUMN account_return_prefix TEXT NOT NULL DEFAULT 'RT-'",
        ] {
            execute_ignore_dup(conn, stmt).await?;
        }
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (37)",
            (),
        )
        .await?;
    }

    // Migration 38: Customer-account org-wide index
    if !versions.contains(&38) {
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_account_entries_type_date ON account_entries(org_id, entry_type, status, entry_date)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (38)",
            (),
        )
        .await?;
    }

    // Migration 39: Document templates canvas schema
    if !versions.contains(&39) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS document_templates (
                org_id INTEGER NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('quote', 'invoice', 'letter')),
                name TEXT NOT NULL, schema_json TEXT NOT NULL DEFAULT '{}', legacy_json TEXT, pdf_layout TEXT,
                is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0, 1)), version INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                PRIMARY KEY (org_id, id)
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_document_templates_org_kind_name ON document_templates(org_id, kind, name COLLATE NOCASE)",
            (),
        )
        .await?;
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_document_templates_default ON document_templates(org_id, kind) WHERE is_default = 1",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_document_templates_org_kind ON document_templates(org_id, kind, name)",
            (),
        )
        .await?;

        // Move meta_json templates if any org has them
        let mut org_rows = conn
            .query(
                "SELECT id, meta_json FROM orgs WHERE meta_json LIKE '%document_templates%'",
                (),
            )
            .await?;
        while let Some(r) = org_rows.next().await? {
            let oid = r.get_value(0)?.as_integer().copied().unwrap_or(0);
            let meta_str = r
                .get_value(1)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            if let Ok(meta_val) = serde_json::from_str::<serde_json::Value>(&meta_str) {
                if let Some(items) = meta_val
                    .get("document_templates")
                    .and_then(|t| t.get("items"))
                    .and_then(|a| a.as_array())
                {
                    for item in items {
                        let id = item.get("id").and_then(|s| s.as_str()).unwrap_or("");
                        let kind = item.get("kind").and_then(|s| s.as_str()).unwrap_or("");
                        let name = item.get("name").and_then(|s| s.as_str()).unwrap_or("");
                        if !id.is_empty()
                            && !name.is_empty()
                            && ["quote", "invoice", "letter"].contains(&kind)
                        {
                            let schema = item.get("layoutSchemaV2").cloned().unwrap_or(json!({}));
                            let _ = conn.execute(
                                "INSERT OR IGNORE INTO document_templates (org_id, id, kind, name, schema_json, is_default, version) \
                                 VALUES (?, ?, ?, ?, ?, 0, 1)",
                                [
                                    LibsqlValue::Integer(oid),
                                    LibsqlValue::Text(id.to_string()),
                                    LibsqlValue::Text(kind.to_string()),
                                    LibsqlValue::Text(name.to_string()),
                                    LibsqlValue::Text(serde_json::to_string(&schema).unwrap_or_else(|_| "{}".to_string())),
                                ],
                            ).await;
                        }
                    }
                }
            }
        }

        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (39)",
            (),
        )
        .await?;
    }

    if !versions.contains(&40) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS document_template_versions (
                org_id INTEGER NOT NULL,
                template_id TEXT NOT NULL,
                version_number INTEGER NOT NULL,
                name TEXT NOT NULL,
                schema_json TEXT NOT NULL,
                legacy_json TEXT,
                pdf_layout TEXT,
                size_bytes INTEGER NOT NULL,
                created_by_user_id INTEGER,
                created_at TEXT NOT NULL,
                PRIMARY KEY (org_id, template_id, version_number)
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_document_template_versions_lookup ON document_template_versions(org_id, template_id, version_number DESC)",
            (),
        )
        .await?;
        let _ = conn.execute(
            r#"INSERT OR IGNORE INTO document_template_versions (
                org_id, template_id, version_number, name, schema_json, legacy_json, pdf_layout, size_bytes, created_by_user_id, created_at
            ) SELECT org_id, id, version, name, schema_json, legacy_json, pdf_layout, length(CAST(schema_json AS BLOB)), NULL, updated_at FROM document_templates"#,
            (),
        )
        .await;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (40)",
            (),
        )
        .await?;
    }

    if !versions.contains(&41) {
        execute_ignore_dup(
            conn,
            "ALTER TABLE document_templates ADD COLUMN category TEXT",
        )
        .await?;
        let _ = conn
            .execute("DROP INDEX IF EXISTS uq_document_templates_default", ())
            .await;
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_document_templates_default_category ON document_templates(org_id, kind, COALESCE(category, '')) WHERE is_default = 1",
            (),
        )
        .await?;
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS client_template_defaults (
                org_id INTEGER NOT NULL,
                client_id INTEGER NOT NULL,
                kind TEXT NOT NULL CHECK(kind IN ('quote', 'invoice', 'letter')),
                template_id TEXT NOT NULL,
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                PRIMARY KEY (org_id, client_id, kind)
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_client_template_defaults_template ON client_template_defaults(org_id, template_id)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (41)",
            (),
        )
        .await?;
    }

    if !versions.contains(&42) {
        execute_ignore_dup(
            conn,
            "ALTER TABLE clients ADD COLUMN tax_id TEXT NOT NULL DEFAULT ''",
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (42)",
            (),
        )
        .await?;
    }

    if !versions.contains(&43) {
        for stmt in [
            "ALTER TABLE letters ADD COLUMN client_id INTEGER",
            "ALTER TABLE letters ADD COLUMN body_html TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE letters ADD COLUMN template_id TEXT",
            "ALTER TABLE letters ADD COLUMN template_version INTEGER",
            "ALTER TABLE letters ADD COLUMN template_name TEXT",
            "ALTER TABLE letters ADD COLUMN updated_at TEXT",
        ] {
            execute_ignore_dup(conn, stmt).await?;
        }
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_letters_org_created ON letters(org_id, created_at, id)",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_letters_org_employee ON letters(org_id, employee_id)",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_letters_org_client ON letters(org_id, client_id)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (43)",
            (),
        )
        .await?;
    }

    if !versions.contains(&44) {
        // Additive, idempotent backfill of `timesheets`, `payroll`, and `payment_applications`.
        // Preserves existing rows and never overwrites explicit `enabled = 0` choices.
        let mut org_cols_rows = conn.query("PRAGMA table_info(orgs)", ()).await?;
        let mut has_business_type = false;
        let mut has_enabled_modules = false;
        while let Some(col_row) = org_cols_rows.next().await? {
            if let Some(col_name) = col_row.get_value(1)?.as_text() {
                if col_name == "business_type" {
                    has_business_type = true;
                } else if col_name == "enabled_modules" {
                    has_enabled_modules = true;
                }
            }
        }
        let btype_expr = if has_business_type {
            "COALESCE(business_type, 'custom')"
        } else {
            "'custom'"
        };
        let emod_expr = if has_enabled_modules {
            "enabled_modules"
        } else {
            "NULL"
        };
        let sql = format!("SELECT id, {btype_expr}, {emod_expr} FROM orgs");
        let mut org_rows = conn.query(&sql, ()).await?;
        let mut org_list: Vec<(i64, String, Option<String>)> = Vec::new();
        while let Some(r) = org_rows.next().await? {
            let oid = r.get_value(0)?.as_integer().copied().unwrap_or(0);
            if oid <= 0 {
                continue;
            }
            let btype = r
                .get_value(1)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_else(|| "custom".to_string());
            let emods = r.get_value(2)?.as_text().map(|s| s.to_string());
            org_list.push((oid, btype, emods));
        }

        for (oid, btype, emods_str) in org_list {
            let mut existing: std::collections::HashMap<String, i64> =
                std::collections::HashMap::new();
            {
                let mut mrows = conn
                    .query(
                        "SELECT module_id, enabled FROM org_modules WHERE org_id = ?",
                        [LibsqlValue::Integer(oid)],
                    )
                    .await?;
                while let Some(mr) = mrows.next().await? {
                    if let Some(mid) = mr.get_value(0)?.as_text() {
                        let en = mr.get_value(1)?.as_integer().copied().unwrap_or(0);
                        existing.insert(mid.to_string(), en);
                    }
                }
            }

            let legacy_list: Option<Vec<String>> = emods_str
                .as_deref()
                .and_then(|s| serde_json::from_str::<Vec<String>>(s).ok());
            let preset = crate::modules::preset_modules(&btype);
            let is_enabled = |target: &str| -> bool {
                if let Some(val) = existing.get(target) {
                    return *val == 1;
                }
                if target == "payment_applications"
                    && let Some(val) = existing.get("payment-applications")
                {
                    return *val == 1;
                }
                if !existing.is_empty() {
                    return false;
                }
                if let Some(ref list) = legacy_list {
                    return list
                        .iter()
                        .any(|item| crate::modules::normalize_module_id(item) == target);
                }
                preset.contains(&target)
            };

            if !existing.contains_key("timesheets") {
                let ts_enabled = if is_enabled("employees") || is_enabled("projects") {
                    1
                } else {
                    0
                };
                conn.execute(
                    "INSERT OR IGNORE INTO org_modules (org_id, module_id, enabled) VALUES (?, 'timesheets', ?)",
                    [LibsqlValue::Integer(oid), LibsqlValue::Integer(ts_enabled)],
                )
                .await?;
            }

            if !existing.contains_key("payroll") {
                let pay_enabled = if is_enabled("employees") { 1 } else { 0 };
                conn.execute(
                    "INSERT OR IGNORE INTO org_modules (org_id, module_id, enabled) VALUES (?, 'payroll', ?)",
                    [LibsqlValue::Integer(oid), LibsqlValue::Integer(pay_enabled)],
                )
                .await?;
            }

            if !existing.contains_key("payment_applications") {
                let pa_enabled =
                    if let Some(&legacy_kebab_val) = existing.get("payment-applications") {
                        if legacy_kebab_val == 1 { 1 } else { 0 }
                    } else if let Some(ref list) = legacy_list {
                        if list.iter().any(|item| {
                            crate::modules::normalize_module_id(item) == "payment_applications"
                        }) || (is_enabled("projects") && is_enabled("invoices"))
                        {
                            1
                        } else {
                            0
                        }
                    } else {
                        let has_pa_records = {
                            let mut pr = conn
                                .query(
                                    "SELECT 1 FROM payment_applications WHERE org_id = ? LIMIT 1",
                                    [LibsqlValue::Integer(oid)],
                                )
                                .await?;
                            pr.next().await?.is_some()
                        };
                        let has_projects_and_invoices =
                            is_enabled("projects") && is_enabled("invoices");
                        let uninit_subcontractor = existing.is_empty() && btype == "subcontractor";
                        if has_pa_records || has_projects_and_invoices || uninit_subcontractor {
                            1
                        } else {
                            0
                        }
                    };
                conn.execute(
                    "INSERT OR IGNORE INTO org_modules (org_id, module_id, enabled) VALUES (?, 'payment_applications', ?)",
                    [LibsqlValue::Integer(oid), LibsqlValue::Integer(pa_enabled)],
                )
                .await?;
            }
        }

        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (44)",
            (),
        )
        .await?;
    }

    // Migration 45: Allow `receipt` templates in `document_templates` and `client_template_defaults`.
    if !versions.contains(&45) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS document_templates_v45 (
                org_id INTEGER NOT NULL,
                id TEXT NOT NULL,
                kind TEXT NOT NULL CHECK(kind IN ('quote', 'invoice', 'letter', 'receipt')),
                name TEXT NOT NULL,
                schema_json TEXT NOT NULL DEFAULT '{}',
                legacy_json TEXT,
                pdf_layout TEXT,
                is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0, 1)),
                version INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                category TEXT,
                PRIMARY KEY (org_id, id)
            )"#,
            (),
        )
        .await?;
        tx.execute(
            r#"INSERT OR IGNORE INTO document_templates_v45 (
                org_id, id, kind, name, schema_json, legacy_json, pdf_layout,
                is_default, version, created_at, updated_at, category
            )
            SELECT org_id, id, kind, name, schema_json, legacy_json, pdf_layout,
                   is_default, version, created_at, updated_at, category
            FROM document_templates"#,
            (),
        )
        .await?;
        tx.execute("DROP TABLE document_templates", ()).await?;
        tx.execute(
            "ALTER TABLE document_templates_v45 RENAME TO document_templates",
            (),
        )
        .await?;
        tx.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_document_templates_org_kind_name ON document_templates(org_id, kind, name COLLATE NOCASE)",
            (),
        )
        .await?;
        tx.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_document_templates_default_category ON document_templates(org_id, kind, COALESCE(category, '')) WHERE is_default = 1",
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_document_templates_org_kind ON document_templates(org_id, kind, name)",
            (),
        )
        .await?;

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS client_template_defaults_v45 (
                org_id INTEGER NOT NULL,
                client_id INTEGER NOT NULL,
                kind TEXT NOT NULL CHECK(kind IN ('quote', 'invoice', 'letter', 'receipt')),
                template_id TEXT NOT NULL,
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                PRIMARY KEY (org_id, client_id, kind)
            )"#,
            (),
        )
        .await?;
        tx.execute(
            r#"INSERT OR IGNORE INTO client_template_defaults_v45 (
                org_id, client_id, kind, template_id, updated_at
            )
            SELECT org_id, client_id, kind, template_id, updated_at
            FROM client_template_defaults"#,
            (),
        )
        .await?;
        tx.execute("DROP TABLE client_template_defaults", ())
            .await?;
        tx.execute(
            "ALTER TABLE client_template_defaults_v45 RENAME TO client_template_defaults",
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_client_template_defaults_template ON client_template_defaults(org_id, template_id)",
            (),
        )
        .await?;

        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (45)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    if !versions.contains(&46) {
        execute_ignore_dup(
            conn,
            "ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1",
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (46)",
            (),
        )
        .await?;
    }

    if !versions.contains(&47) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS suppliers (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                phone TEXT,
                email TEXT,
                tax_id TEXT,
                payment_terms_days INTEGER NOT NULL DEFAULT 30,
                address TEXT,
                notes TEXT,
                status TEXT NOT NULL DEFAULT 'Active',
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_suppliers_org ON suppliers(org_id, name)",
            (),
        )
        .await?;
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS purchase_entries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                supplier_id INTEGER NOT NULL,
                entry_type TEXT NOT NULL CHECK(entry_type IN ('BILL', 'PAYMENT')),
                direction TEXT NOT NULL CHECK(direction IN ('CREDIT', 'DEBIT')),
                amount_minor INTEGER NOT NULL,
                currency TEXT NOT NULL,
                entry_date TEXT NOT NULL,
                due_date TEXT,
                reference_no TEXT NOT NULL,
                method TEXT,
                note TEXT NOT NULL DEFAULT '',
                items_json TEXT NOT NULL DEFAULT '[]',
                created_by_user_id INTEGER,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_purchase_entries_org_supplier ON purchase_entries(org_id, supplier_id, entry_date, id)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO org_modules (org_id, module_id, enabled) SELECT id, 'suppliers', 0 FROM orgs",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (47)",
            (),
        )
        .await?;
    }

    if !versions.contains(&48) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS pos_shifts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL,
                outlet TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'closed')),
                opening_float_minor INTEGER NOT NULL DEFAULT 0,
                closing_cash_minor INTEGER,
                expected_cash_minor INTEGER,
                variance_minor INTEGER,
                note TEXT NOT NULL DEFAULT '',
                opened_at TEXT NOT NULL DEFAULT (datetime('now')),
                closed_at TEXT
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_pos_shifts_org_status ON pos_shifts(org_id, status, opened_at)",
            (),
        )
        .await?;
        execute_ignore_dup(
            conn,
            "ALTER TABLE purchase_entries ADD COLUMN project_id INTEGER",
        )
        .await?;
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS recurring_schedules (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                client_id INTEGER NOT NULL,
                project_id INTEGER,
                title TEXT NOT NULL,
                frequency TEXT NOT NULL DEFAULT 'monthly' CHECK(frequency IN ('weekly', 'monthly', 'quarterly')),
                next_run_date TEXT NOT NULL,
                due_days INTEGER NOT NULL DEFAULT 30,
                tax_rate REAL NOT NULL DEFAULT 0,
                lines_json TEXT NOT NULL DEFAULT '[]',
                note TEXT NOT NULL DEFAULT '',
                active INTEGER NOT NULL DEFAULT 1,
                last_run_at TEXT,
                created_by_user_id INTEGER,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_recurring_schedules_org ON recurring_schedules(org_id, active, next_run_date)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (48)",
            (),
        )
        .await?;
    }

    // Migration 49: Composite indexes for dashboard & document-list hot paths
    if !versions.contains(&49) {
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_org_kind_created ON documents(org_id, kind, created_at DESC, id DESC)",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_org_kind_status_date ON documents(org_id, kind, status, issue_date)",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_org_retention ON documents(org_id, kind, retention_status, retention_release_date) WHERE retention_percent > 0",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (49)",
            (),
        )
        .await?;
    }

    // Migration 50: Composite indexes on account_entries for retail dashboard & customer accounts
    if !versions.contains(&50) {
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_account_entries_org_status ON account_entries(org_id, status, client_id)",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_account_entries_org_status_date ON account_entries(org_id, status, entry_date)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (50)",
            (),
        )
        .await?;
    }

    // Migration 51: Asynchronous document import jobs for multi-format upload -> review -> draft creation
    if !versions.contains(&51) {
        conn.execute(
            "CREATE TABLE IF NOT EXISTS document_import_jobs (
                id TEXT PRIMARY KEY,
                org_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL,
                source_name TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                file_size_bytes INTEGER NOT NULL DEFAULT 0,
                storage_key TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','processing','ready','committed','failed')),
                document_kind TEXT NOT NULL DEFAULT 'invoice' CHECK(document_kind IN ('invoice','quote')),
                parsed_payload_json TEXT,
                error_message TEXT,
                committed_document_id INTEGER,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_document_import_jobs_org_status ON document_import_jobs(org_id, status, created_at)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (51)",
            (),
        )
        .await?;
    }

    // Migration 52: Structured address metadata on suppliers
    if !versions.contains(&52) {
        execute_ignore_dup(
            conn,
            "ALTER TABLE suppliers ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (52)",
            (),
        )
        .await?;
    }

    // Migration 53: Outbound email deliveries, follow-up timeline, and org email config
    if !versions.contains(&53) {
        conn.execute(
            "CREATE TABLE IF NOT EXISTS email_deliveries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                entity_type TEXT NOT NULL,
                entity_id INTEGER NOT NULL,
                draft_id INTEGER,
                recipient_email TEXT NOT NULL,
                subject TEXT NOT NULL DEFAULT '',
                provider TEXT NOT NULL DEFAULT 'platform',
                provider_message_id TEXT,
                status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sent','delivered','bounced','failed')),
                error_message TEXT,
                sent_at TEXT,
                delivered_at TEXT,
                created_by_user_id INTEGER,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_email_deliveries_entity ON email_deliveries(org_id, entity_type, entity_id, created_at DESC)",
            (),
        )
        .await?;
        conn.execute(
            "CREATE TABLE IF NOT EXISTS document_follow_ups (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                document_id INTEGER NOT NULL,
                channel TEXT NOT NULL DEFAULT 'email',
                note TEXT NOT NULL DEFAULT '',
                follow_up_at TEXT NOT NULL DEFAULT (datetime('now')),
                created_by_user_id INTEGER,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_document_follow_ups_doc ON document_follow_ups(org_id, document_id, created_at DESC)",
            (),
        )
        .await?;
        execute_ignore_dup(
            conn,
            "ALTER TABLE orgs ADD COLUMN email_settings_json TEXT NOT NULL DEFAULT '{}'",
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (53)",
            (),
        )
        .await?;
    }

    // Migration 54: Customer portal share links, quote responses, credit_note document kind, and VAT metadata
    if !versions.contains(&54) {
        conn.execute(
            "CREATE TABLE IF NOT EXISTS document_share_links (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                token_hash TEXT NOT NULL UNIQUE,
                entity_type TEXT NOT NULL CHECK(entity_type IN ('document','statement')),
                entity_id INTEGER NOT NULL,
                allow_payment INTEGER NOT NULL DEFAULT 0,
                expires_at TEXT,
                revoked_at TEXT,
                last_viewed_at TEXT,
                created_by_user_id INTEGER,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_share_links_entity ON document_share_links(org_id, entity_type, entity_id)",
            (),
        )
        .await?;
        conn.execute(
            "CREATE TABLE IF NOT EXISTS quote_responses (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                document_id INTEGER NOT NULL,
                decision TEXT NOT NULL CHECK(decision IN ('accepted','rejected')),
                responder_name TEXT NOT NULL DEFAULT '',
                responder_email TEXT NOT NULL DEFAULT '',
                reason TEXT NOT NULL DEFAULT '',
                responder_ip TEXT,
                responded_at TEXT NOT NULL DEFAULT (datetime('now'))
            )",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_quote_responses_doc ON quote_responses(org_id, document_id, responded_at DESC)",
            (),
        )
        .await?;

        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS documents_v54 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                client_id INTEGER,
                project_id INTEGER,
                contract_id INTEGER,
                kind TEXT NOT NULL CHECK(kind IN ('quote','invoice','credit_note')),
                credited_document_id INTEGER,
                reference TEXT,
                recipient TEXT,
                client_email TEXT NOT NULL DEFAULT '',
                client_address TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'draft',
                issue_date TEXT,
                due_date TEXT,
                notes TEXT NOT NULL DEFAULT '',
                tax_percent REAL NOT NULL DEFAULT 0,
                prices_include_tax INTEGER NOT NULL DEFAULT 0,
                tax_summary_json TEXT NOT NULL DEFAULT '{}',
                payment_link_url TEXT,
                items_json TEXT NOT NULL DEFAULT '[]',
                currency TEXT NOT NULL DEFAULT '',
                subtotal_minor INTEGER,
                discount_value REAL NOT NULL DEFAULT 0,
                discount_is_percent INTEGER NOT NULL DEFAULT 1,
                discount_amount_minor INTEGER,
                tax_amount_minor INTEGER,
                shipping_charges REAL NOT NULL DEFAULT 0,
                shipping_charges_minor INTEGER NOT NULL DEFAULT 0,
                adjustment REAL NOT NULL DEFAULT 0,
                adjustment_minor INTEGER NOT NULL DEFAULT 0,
                round_off REAL NOT NULL DEFAULT 0,
                round_off_minor INTEGER NOT NULL DEFAULT 0,
                total REAL NOT NULL DEFAULT 0,
                total_minor INTEGER NOT NULL DEFAULT 0,
                balance_due REAL NOT NULL DEFAULT 0,
                balance_due_minor INTEGER NOT NULL DEFAULT 0,
                storage_key TEXT,
                created_by_user_id INTEGER,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT,
                project TEXT NOT NULL DEFAULT '',
                payment_terms TEXT NOT NULL DEFAULT '',
                bank_details TEXT NOT NULL DEFAULT '',
                pdf_layout TEXT NOT NULL DEFAULT 'letterhead',
                retention_percent REAL NOT NULL DEFAULT 0,
                retention_amount REAL NOT NULL DEFAULT 0,
                retention_amount_minor INTEGER NOT NULL DEFAULT 0,
                retention_release_date TEXT,
                retention_status TEXT NOT NULL DEFAULT 'held',
                meta_json TEXT NOT NULL DEFAULT '{}'
            )"#,
            (),
        )
        .await?;
        tx.execute(
            "INSERT OR IGNORE INTO documents_v54 (
                id, org_id, client_id, project_id, contract_id, kind, reference, recipient,
                client_email, client_address, status, issue_date, due_date, notes, tax_percent,
                items_json, currency, subtotal_minor, discount_value, discount_is_percent,
                discount_amount_minor, tax_amount_minor, shipping_charges, shipping_charges_minor,
                adjustment, adjustment_minor, round_off, round_off_minor, total, total_minor,
                balance_due, balance_due_minor, storage_key, created_by_user_id, created_at,
                updated_at, project, payment_terms, bank_details, pdf_layout, retention_percent,
                retention_amount, retention_amount_minor, retention_release_date, retention_status,
                meta_json
            )
            SELECT
                id, org_id, client_id, project_id, contract_id, kind, reference, recipient,
                client_email, client_address, status, issue_date, due_date, notes, tax_percent,
                items_json, currency, subtotal_minor, discount_value, discount_is_percent,
                discount_amount_minor, tax_amount_minor, shipping_charges, shipping_charges_minor,
                adjustment, adjustment_minor, round_off, round_off_minor, total, total_minor,
                balance_due, balance_due_minor, storage_key, created_by_user_id, created_at,
                updated_at, project, payment_terms, bank_details, pdf_layout, retention_percent,
                retention_amount, retention_amount_minor, retention_release_date, retention_status,
                meta_json
            FROM documents",
            (),
        )
        .await?;
        tx.execute("DROP TABLE documents", ()).await?;
        tx.execute("ALTER TABLE documents_v54 RENAME TO documents", ())
            .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_currency ON documents(org_id, currency)",
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_org_kind_created ON documents(org_id, kind, created_at DESC, id DESC)",
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_org_kind_status_date ON documents(org_id, kind, status, issue_date)",
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_org_retention ON documents(org_id, kind, retention_status, retention_release_date) WHERE retention_percent > 0",
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_credited ON documents(org_id, credited_document_id) WHERE credited_document_id IS NOT NULL",
            (),
        )
        .await?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (54)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 55: Multi-invoice payment allocations & online checkout sessions
    if !versions.contains(&55) {
        conn.execute(
            "CREATE TABLE IF NOT EXISTS payment_allocations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                payment_id INTEGER NOT NULL,
                invoice_id INTEGER NOT NULL,
                amount_minor INTEGER NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_payment_allocations_payment ON payment_allocations(org_id, payment_id)",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_payment_allocations_invoice ON payment_allocations(org_id, invoice_id)",
            (),
        )
        .await?;
        conn.execute(
            "CREATE TABLE IF NOT EXISTS online_payment_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                invoice_id INTEGER NOT NULL,
                provider TEXT NOT NULL DEFAULT 'stripe',
                external_session_id TEXT NOT NULL UNIQUE,
                checkout_url TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','completed','expired','failed')),
                amount_minor INTEGER NOT NULL,
                currency TEXT NOT NULL DEFAULT 'AED',
                completed_at TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_online_pay_sessions_inv ON online_payment_sessions(org_id, invoice_id)",
            (),
        )
        .await?;
        for stmt in [
            "ALTER TABLE invoice_payments ADD COLUMN unapplied_minor INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE invoice_payments ADD COLUMN payment_group_id TEXT",
        ] {
            execute_ignore_dup(conn, stmt).await?;
        }
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (55)",
            (),
        )
        .await?;
    }

    // Migration 56: Input VAT columns on supplier purchase_entries for UAE VAT 201 recovery
    if !versions.contains(&56) {
        for stmt in [
            "ALTER TABLE purchase_entries ADD COLUMN tax_minor INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE purchase_entries ADD COLUMN tax_rate REAL NOT NULL DEFAULT 0",
            "ALTER TABLE purchase_entries ADD COLUMN tax_category TEXT NOT NULL DEFAULT 'standard'",
        ] {
            execute_ignore_dup(conn, stmt).await?;
        }
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (56)",
            (),
        )
        .await?;
    }

    // Migration 57: link a worker (employee row) to a login (users row)
    if !versions.contains(&57) {
        execute_ignore_dup(conn, "ALTER TABLE employees ADD COLUMN user_id INTEGER").await?;
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_employees_org_user ON employees(org_id, user_id) WHERE user_id IS NOT NULL",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (57)",
            (),
        )
        .await?;
    }

    // Migration 58: one-time invites that let a worker create their own login
    if !versions.contains(&58) {
        conn.execute(
            r#"CREATE TABLE IF NOT EXISTS employee_invites (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
                email TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_by INTEGER,
                expires_at TEXT NOT NULL, accepted_at TEXT, revoked_at TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_employee_invites_employee ON employee_invites(org_id, employee_id)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (58)",
            (),
        )
        .await?;
    }

    // Migration 59: allow the 'employee' role in org_members (rebuilt atomically, as in migration 34)
    if !versions.contains(&59) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS org_members_v59 (
                id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
                role TEXT NOT NULL CHECK(role IN ('owner','admin','member','cashier','viewer','employee')), invited_by INTEGER,
                joined_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(org_id, user_id)
            )"#,
            (),
        )
        .await?;
        tx.execute(
            "INSERT OR IGNORE INTO org_members_v59 (id, org_id, user_id, role, invited_by, joined_at)              SELECT id, org_id, user_id, role, invited_by, joined_at FROM org_members",
            (),
        )
        .await?;
        tx.execute("DROP TABLE org_members", ()).await?;
        tx.execute("ALTER TABLE org_members_v59 RENAME TO org_members", ())
            .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_org_members_user ON org_members(user_id)",
            (),
        )
        .await?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (59)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 60: Dual-Zone meta_json expression index for document PO number lookups
    if !versions.contains(&60) {
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_org_po_number ON documents(org_id, json_extract(meta_json, '$.po_number')) WHERE json_extract(meta_json, '$.po_number') IS NOT NULL",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (60)",
            (),
        )
        .await?;
    }

    // Migration 61: Persist reimbursement payment references.
    if !versions.contains(&61) {
        execute_ignore_dup(
            conn,
            "ALTER TABLE employee_reimbursements ADD COLUMN payment_reference TEXT NOT NULL DEFAULT ''",
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (61)",
            (),
        )
        .await?;
    }

    // Migration 62: Tenant project and expense lookups for dashboard profitability.
    if !versions.contains(&62) {
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_projects_org_name ON projects(org_id, name)",
            (),
        )
        .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_project_expenses_project ON project_expenses(project_id)",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (62)",
            (),
        )
        .await?;
    }

    // Migration 63: Prevent restoration once irreversible storage cleanup begins.
    if !versions.contains(&63) {
        execute_ignore_dup(conn, "ALTER TABLE orgs ADD COLUMN purge_started_at TEXT").await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (63)",
            (),
        )
        .await?;
    }

    // Migration 64: Cross-organization worker lookup for outstanding invoice due dates.
    if !versions.contains(&64) {
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_worker_due ON documents(due_date, org_id) WHERE kind = 'invoice' AND balance_due_minor > 0",
            (),
        )
        .await?;
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (64)",
            (),
        )
        .await?;
    }

    // Migration 65: Track projects needing budget evaluation between worker polls.
    if !versions.contains(&65) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        for sql in [
            "CREATE TABLE IF NOT EXISTS worker_budget_pending (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL UNIQUE)",
            "CREATE TABLE IF NOT EXISTS worker_budget_state (id INTEGER PRIMARY KEY CHECK(id = 1), thresholds TEXT NOT NULL)",
            "INSERT OR IGNORE INTO worker_budget_pending (project_id) SELECT id FROM projects",
            "CREATE TRIGGER IF NOT EXISTS worker_budget_project_insert AFTER INSERT ON projects BEGIN INSERT OR IGNORE INTO worker_budget_pending (project_id) VALUES (NEW.id); END",
            "CREATE TRIGGER IF NOT EXISTS worker_budget_project_update AFTER UPDATE OF org_id, name, status, contract_value_minor ON projects BEGIN INSERT OR IGNORE INTO worker_budget_pending (project_id) VALUES (NEW.id); END",
            "CREATE TRIGGER IF NOT EXISTS worker_budget_project_delete AFTER DELETE ON projects BEGIN DELETE FROM worker_budget_pending WHERE project_id = OLD.id; END",
            "CREATE TRIGGER IF NOT EXISTS worker_budget_expense_insert AFTER INSERT ON project_expenses BEGIN INSERT OR IGNORE INTO worker_budget_pending (project_id) SELECT id FROM projects WHERE id = NEW.project_id; END",
            "CREATE TRIGGER IF NOT EXISTS worker_budget_expense_update AFTER UPDATE OF project_id, amount_minor ON project_expenses BEGIN INSERT OR IGNORE INTO worker_budget_pending (project_id) SELECT id FROM projects WHERE id = OLD.project_id OR id = NEW.project_id; END",
            "CREATE TRIGGER IF NOT EXISTS worker_budget_expense_delete AFTER DELETE ON project_expenses BEGIN INSERT OR IGNORE INTO worker_budget_pending (project_id) SELECT id FROM projects WHERE id = OLD.project_id; END",
            "CREATE TRIGGER IF NOT EXISTS worker_budget_module_insert AFTER INSERT ON org_modules WHEN NEW.module_id = 'projects' BEGIN INSERT OR IGNORE INTO worker_budget_pending (project_id) SELECT id FROM projects WHERE org_id = NEW.org_id; END",
            "CREATE TRIGGER IF NOT EXISTS worker_budget_module_update AFTER UPDATE OF org_id, module_id, enabled ON org_modules WHEN OLD.module_id = 'projects' OR NEW.module_id = 'projects' BEGIN INSERT OR IGNORE INTO worker_budget_pending (project_id) SELECT id FROM projects WHERE org_id = OLD.org_id OR org_id = NEW.org_id; END",
            "CREATE TRIGGER IF NOT EXISTS worker_budget_module_delete AFTER DELETE ON org_modules WHEN OLD.module_id = 'projects' BEGIN INSERT OR IGNORE INTO worker_budget_pending (project_id) SELECT id FROM projects WHERE org_id = OLD.org_id; END",
            "CREATE TRIGGER IF NOT EXISTS worker_budget_org_insert AFTER INSERT ON orgs BEGIN INSERT OR IGNORE INTO worker_budget_pending (project_id) SELECT id FROM projects WHERE org_id = NEW.id; END",
            "CREATE TRIGGER IF NOT EXISTS worker_budget_org_update AFTER UPDATE OF status ON orgs BEGIN INSERT OR IGNORE INTO worker_budget_pending (project_id) SELECT id FROM projects WHERE org_id = NEW.id; END",
        ] {
            tx.execute(sql, ()).await?;
        }
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (65)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 66: Rebuildable customer-account summaries and invalidation queue.
    if !versions.contains(&66) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        for sql in [
            "CREATE TABLE IF NOT EXISTS customer_account_summary (org_id INTEGER NOT NULL, client_id INTEGER NOT NULL, computed_date TEXT NOT NULL, next_due_date TEXT, balance_minor INTEGER NOT NULL, overdue_minor INTEGER NOT NULL, over_limit INTEGER NOT NULL, walk_in INTEGER NOT NULL, search_text TEXT NOT NULL, name_lower TEXT NOT NULL, data_json TEXT NOT NULL, PRIMARY KEY (org_id, client_id))",
            "CREATE TABLE IF NOT EXISTS customer_account_dirty (org_id INTEGER NOT NULL, client_id INTEGER NOT NULL, PRIMARY KEY (org_id, client_id))",
            "CREATE INDEX IF NOT EXISTS idx_customer_summary_order ON customer_account_summary(org_id, balance_minor DESC, name_lower, client_id)",
            "CREATE INDEX IF NOT EXISTS idx_customer_summary_next_due ON customer_account_summary(org_id, next_due_date)",
            "CREATE INDEX IF NOT EXISTS idx_customer_summary_overdue ON customer_account_summary(org_id, computed_date) WHERE overdue_minor > 0",
            "INSERT OR IGNORE INTO customer_account_dirty SELECT org_id, id FROM clients",
            "CREATE TRIGGER IF NOT EXISTS customer_summary_client_insert AFTER INSERT ON clients BEGIN INSERT OR IGNORE INTO customer_account_dirty VALUES (NEW.org_id, NEW.id); END",
            "CREATE TRIGGER IF NOT EXISTS customer_summary_client_update AFTER UPDATE ON clients BEGIN DELETE FROM customer_account_summary WHERE org_id = OLD.org_id AND client_id = OLD.id; DELETE FROM customer_account_dirty WHERE org_id = OLD.org_id AND client_id = OLD.id; INSERT OR IGNORE INTO customer_account_dirty VALUES (NEW.org_id, NEW.id); END",
            "CREATE TRIGGER IF NOT EXISTS customer_summary_client_delete AFTER DELETE ON clients BEGIN DELETE FROM customer_account_summary WHERE org_id = OLD.org_id AND client_id = OLD.id; DELETE FROM customer_account_dirty WHERE org_id = OLD.org_id AND client_id = OLD.id; END",
            "CREATE TRIGGER IF NOT EXISTS customer_summary_entry_insert AFTER INSERT ON account_entries BEGIN INSERT OR IGNORE INTO customer_account_dirty SELECT org_id, id FROM clients WHERE org_id = NEW.org_id AND id = NEW.client_id; END",
            "CREATE TRIGGER IF NOT EXISTS customer_summary_entry_update AFTER UPDATE ON account_entries BEGIN INSERT OR IGNORE INTO customer_account_dirty SELECT org_id, id FROM clients WHERE (org_id = OLD.org_id AND id = OLD.client_id) OR (org_id = NEW.org_id AND id = NEW.client_id); END",
            "CREATE TRIGGER IF NOT EXISTS customer_summary_entry_delete AFTER DELETE ON account_entries BEGIN INSERT OR IGNORE INTO customer_account_dirty SELECT org_id, id FROM clients WHERE org_id = OLD.org_id AND id = OLD.client_id; END",
            "CREATE TRIGGER IF NOT EXISTS customer_summary_currency_update AFTER UPDATE OF currency ON orgs WHEN OLD.currency IS NOT NEW.currency BEGIN INSERT OR IGNORE INTO customer_account_dirty SELECT org_id, id FROM clients WHERE org_id = NEW.id; END",
        ] {
            tx.execute(sql, ()).await?;
        }
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (66)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 67: Schedule only invoice reminder thresholds that can become due.
    if !versions.contains(&67) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        for sql in [
            "CREATE TABLE IF NOT EXISTS worker_invoice_pending (id INTEGER PRIMARY KEY AUTOINCREMENT, document_id INTEGER NOT NULL UNIQUE, next_check_day INTEGER)",
            "CREATE TABLE IF NOT EXISTS worker_invoice_state (id INTEGER PRIMARY KEY CHECK(id = 1), thresholds TEXT NOT NULL, last_day INTEGER NOT NULL)",
            "CREATE INDEX IF NOT EXISTS idx_worker_invoice_next ON worker_invoice_pending(next_check_day, id)",
            "INSERT OR IGNORE INTO worker_invoice_pending (document_id, next_check_day) SELECT id, -9223372036854775808 FROM documents WHERE kind = 'invoice'",
            "CREATE TRIGGER IF NOT EXISTS worker_invoice_insert AFTER INSERT ON documents WHEN NEW.kind = 'invoice' BEGIN INSERT OR IGNORE INTO worker_invoice_pending (document_id, next_check_day) VALUES (NEW.id, -9223372036854775808); END",
            "CREATE TRIGGER IF NOT EXISTS worker_invoice_update AFTER UPDATE OF id, org_id, kind, status, due_date, balance_due_minor, currency, reference ON documents BEGIN DELETE FROM worker_invoice_pending WHERE document_id = OLD.id; INSERT OR IGNORE INTO worker_invoice_pending (document_id, next_check_day) SELECT NEW.id, -9223372036854775808 WHERE NEW.kind = 'invoice'; END",
            "CREATE TRIGGER IF NOT EXISTS worker_invoice_delete AFTER DELETE ON documents BEGIN DELETE FROM worker_invoice_pending WHERE document_id = OLD.id; END",
            "CREATE TRIGGER IF NOT EXISTS worker_invoice_org_insert AFTER INSERT ON orgs BEGIN UPDATE worker_invoice_pending SET next_check_day = -9223372036854775808 WHERE document_id IN (SELECT id FROM documents WHERE org_id = NEW.id AND kind = 'invoice'); END",
            "CREATE TRIGGER IF NOT EXISTS worker_invoice_org_update AFTER UPDATE OF status, meta_json ON orgs BEGIN UPDATE worker_invoice_pending SET next_check_day = -9223372036854775808 WHERE document_id IN (SELECT id FROM documents WHERE org_id = NEW.id AND kind = 'invoice'); END",
            "CREATE TRIGGER IF NOT EXISTS worker_invoice_module_insert AFTER INSERT ON org_modules WHEN NEW.module_id = 'invoices' BEGIN UPDATE worker_invoice_pending SET next_check_day = -9223372036854775808 WHERE document_id IN (SELECT id FROM documents WHERE org_id = NEW.org_id AND kind = 'invoice'); END",
            "CREATE TRIGGER IF NOT EXISTS worker_invoice_module_update AFTER UPDATE OF org_id, module_id, enabled ON org_modules WHEN OLD.module_id = 'invoices' OR NEW.module_id = 'invoices' BEGIN UPDATE worker_invoice_pending SET next_check_day = -9223372036854775808 WHERE document_id IN (SELECT id FROM documents WHERE (org_id = OLD.org_id OR org_id = NEW.org_id) AND kind = 'invoice'); END",
            "CREATE TRIGGER IF NOT EXISTS worker_invoice_module_delete AFTER DELETE ON org_modules WHEN OLD.module_id = 'invoices' BEGIN UPDATE worker_invoice_pending SET next_check_day = -9223372036854775808 WHERE document_id IN (SELECT id FROM documents WHERE org_id = OLD.org_id AND kind = 'invoice'); END",
        ] {
            tx.execute(sql, ()).await?;
        }
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (67)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 68: Preserve the credit-note sequence independently of retained documents.
    if !versions.contains(&68) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE orgs ADD COLUMN next_credit_note_number INTEGER NOT NULL DEFAULT 1",
        )
        .await?;
        tx.execute(
            r#"UPDATE orgs SET next_credit_note_number = MAX(
                next_credit_note_number,
                1 + MIN(9223372036854775806, COALESCE((
                    SELECT MAX(CAST(SUBSTR(ref, 4) AS INTEGER)) FROM (
                        SELECT reference AS ref FROM documents
                        WHERE org_id = orgs.id AND kind = 'credit_note'
                        UNION ALL
                        SELECT CASE WHEN json_valid(payload_json)
                                    THEN json_extract(payload_json, '$.reference') END AS ref
                        FROM events WHERE org_id = orgs.id AND entity_type = 'documents'
                          AND (event_type = 'credit_note.created' OR
                               (event_type = 'document.created' AND
                                CASE WHEN json_valid(payload_json)
                                     THEN json_extract(payload_json, '$.kind') END = 'credit_note'))
                    )
                    WHERE ref GLOB 'CN-*' AND SUBSTR(ref, 4) <> ''
                      AND SUBSTR(ref, 4) NOT GLOB '*[^0-9]*'
                ), 0))
            )"#,
            (),
        )
        .await?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (68)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 69: Keep account references reserved after an entry is deleted.
    if !versions.contains(&69) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute(
            "CREATE TABLE IF NOT EXISTS account_reference_reservations (
                org_id INTEGER NOT NULL,
                reference_no TEXT NOT NULL,
                PRIMARY KEY (org_id, reference_no)
            )",
            (),
        )
        .await?;
        tx.execute(
            "INSERT OR IGNORE INTO account_reference_reservations (org_id, reference_no)
             SELECT org_id, reference_no FROM account_entries
             WHERE reference_no IS NOT NULL AND reference_no <> ''",
            (),
        )
        .await?;
        tx.execute(
            r#"INSERT OR IGNORE INTO account_reference_reservations (org_id, reference_no)
               SELECT org_id, ref FROM (
                   SELECT org_id, CASE WHEN json_valid(payload_json)
                       THEN json_extract(payload_json, '$.reference_no') END AS ref
                   FROM events WHERE entity_type = 'account_entries'
               ) WHERE org_id IS NOT NULL AND typeof(ref) = 'text' AND ref <> ''"#,
            (),
        )
        .await?;
        tx.execute(
            "CREATE TRIGGER IF NOT EXISTS reserve_account_reference_insert
             AFTER INSERT ON account_entries
             WHEN NEW.reference_no IS NOT NULL AND NEW.reference_no <> ''
             BEGIN
                 INSERT OR IGNORE INTO account_reference_reservations (org_id, reference_no)
                 VALUES (NEW.org_id, NEW.reference_no);
             END",
            (),
        )
        .await?;
        tx.execute(
            "CREATE TRIGGER IF NOT EXISTS reserve_account_reference_update
             AFTER UPDATE OF reference_no ON account_entries
             WHEN NEW.reference_no IS NOT NULL AND NEW.reference_no <> ''
             BEGIN
                 INSERT OR IGNORE INTO account_reference_reservations (org_id, reference_no)
                 VALUES (NEW.org_id, NEW.reference_no);
             END",
            (),
        )
        .await?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (69)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    if !versions.contains(&70) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        execute_ignore_dup(&tx, "ALTER TABLE documents ADD COLUMN pdf_reference TEXT").await?;
        tx.execute(
            "UPDATE documents SET pdf_reference = reference WHERE storage_key IS NOT NULL AND pdf_reference IS NULL",
            (),
        )
        .await?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (70)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Older databases may have retained numbered documents predating their counters.
    if !versions.contains(&71) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        for (kind, prefix_col, counter_col) in [
            ("quote", "quote_number_prefix", "next_quote_number"),
            ("invoice", "invoice_number_prefix", "next_invoice_number"),
        ] {
            tx.execute(
                &format!(
                    "UPDATE orgs SET {counter_col} = MAX({counter_col}, COALESCE((
                        SELECT MAX(CAST(SUBSTR(d.ref, LENGTH(orgs.{prefix_col}) + 1) AS INTEGER) + 1)
                        FROM (
                            SELECT org_id, kind, reference AS ref FROM documents WHERE org_id = orgs.id
                            UNION ALL
                            SELECT org_id,
                                CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.kind') END,
                                CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.reference') END
                            FROM events WHERE org_id = orgs.id AND entity_type = 'documents'
                                AND event_type IN ('document.created', 'document.updated', 'document.reference_assigned')
                        ) d WHERE d.org_id = orgs.id AND d.kind = ? AND typeof(d.ref) = 'text'
                        AND SUBSTR(d.ref, 1, LENGTH(orgs.{prefix_col})) = orgs.{prefix_col}
                        AND SUBSTR(d.ref, LENGTH(orgs.{prefix_col}) + 1) <> ''
                        AND SUBSTR(d.ref, LENGTH(orgs.{prefix_col}) + 1) NOT GLOB '*[^0-9]*'
                        AND CAST(SUBSTR(d.ref, LENGTH(orgs.{prefix_col}) + 1) AS INTEGER) < 9223372036854775807
                    ), 1)) WHERE {counter_col} >= 1"
                ),
                [kind],
            )
            .await?;
        }
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (71)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    if !versions.contains(&72) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        execute_ignore_dup(&tx, "ALTER TABLE projects ADD COLUMN archived_at TEXT").await?;
        execute_ignore_dup(&tx, "ALTER TABLE clients ADD COLUMN archived_at TEXT").await?;
        execute_ignore_dup(&tx, "ALTER TABLE suppliers ADD COLUMN archived_at TEXT").await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE employees ADD COLUMN archived_previous_status TEXT",
        )
        .await?;
        execute_ignore_dup(&tx, "ALTER TABLE timesheets ADD COLUMN archived_at TEXT").await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE employee_advances ADD COLUMN archived_at TEXT",
        )
        .await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE employee_loans ADD COLUMN archived_at TEXT",
        )
        .await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE employee_reimbursements ADD COLUMN archived_at TEXT",
        )
        .await?;
        execute_ignore_dup(&tx, "ALTER TABLE payroll_runs ADD COLUMN archived_at TEXT").await?;
        execute_ignore_dup(&tx, "ALTER TABLE letters ADD COLUMN archived_at TEXT").await?;
        execute_ignore_dup(&tx, "ALTER TABLE documents ADD COLUMN archived_at TEXT").await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE goods_ledger_entries ADD COLUMN archived_at TEXT",
        )
        .await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE recurring_schedules ADD COLUMN archived_at TEXT",
        )
        .await?;
        execute_ignore_dup(&tx, "ALTER TABLE tax_rates ADD COLUMN archived_at TEXT").await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE project_milestones ADD COLUMN archived_at TEXT",
        )
        .await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE project_expenses ADD COLUMN archived_at TEXT",
        )
        .await?;
        execute_ignore_dup(&tx, "ALTER TABLE contracts ADD COLUMN archived_at TEXT").await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE contract_items ADD COLUMN archived_at TEXT",
        )
        .await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE contract_change_orders ADD COLUMN archived_at TEXT",
        )
        .await?;
        execute_ignore_dup(&tx, "ALTER TABLE pay_groups ADD COLUMN archived_at TEXT").await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE pay_rate_rules ADD COLUMN archived_at TEXT",
        )
        .await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE employee_compensation ADD COLUMN archived_at TEXT",
        )
        .await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE employee_documents ADD COLUMN archived_at TEXT",
        )
        .await?;
        execute_ignore_dup(&tx, "ALTER TABLE attachments ADD COLUMN archived_at TEXT").await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE attachments ADD COLUMN deletion_started_at TEXT",
        )
        .await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE invoice_payments ADD COLUMN archived_at TEXT",
        )
        .await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE document_templates ADD COLUMN archived_at TEXT",
        )
        .await?;
        tx.execute("CREATE TABLE IF NOT EXISTS payment_reversals (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, payment_id INTEGER NOT NULL, invoice_id INTEGER NOT NULL, amount_minor INTEGER NOT NULL, currency TEXT NOT NULL, payment_json TEXT NOT NULL, allocations_json TEXT NOT NULL DEFAULT '[]', reversed_by_user_id INTEGER, reversed_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(org_id, payment_id))", ()).await?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (72)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 73: Backfill clients.tax_id from meta_json where dropped by earlier payloads, and add index.
    if !versions.contains(&73) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        if table_exists(&tx, "clients").await? {
            execute_ignore_dup(
                &tx,
                "ALTER TABLE clients ADD COLUMN tax_id TEXT NOT NULL DEFAULT ''",
            )
            .await?;
            tx.execute(
                r#"UPDATE clients
                   SET tax_id = COALESCE(
                       NULLIF(TRIM(json_extract(meta_json, '$.tax_id')), ''),
                       NULLIF(TRIM(json_extract(meta_json, '$.trn')), ''),
                       ''
                   )
                   WHERE TRIM(COALESCE(tax_id, '')) = ''
                     AND json_valid(meta_json)
                     AND COALESCE(
                         NULLIF(TRIM(json_extract(meta_json, '$.tax_id')), ''),
                         NULLIF(TRIM(json_extract(meta_json, '$.trn')), '')
                     ) IS NOT NULL"#,
                (),
            )
            .await?;
            tx.execute(
                "CREATE INDEX IF NOT EXISTS idx_clients_org_tax_id ON clients(org_id, tax_id) WHERE tax_id <> ''",
                (),
            )
            .await?;
        }
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (73)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 74: Supplier meta_json/status on purchase_entries, meta_json on recurring_schedules,
    // and Dual-Zone expression indexes on hot meta_json fields.
    if !versions.contains(&74) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        if table_exists(&tx, "purchase_entries").await? {
            execute_ignore_dup(
                &tx,
                "ALTER TABLE purchase_entries ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
            )
            .await?;
            execute_ignore_dup(
                &tx,
                "ALTER TABLE purchase_entries ADD COLUMN status TEXT NOT NULL DEFAULT 'POSTED'",
            )
            .await?;
        }
        if table_exists(&tx, "recurring_schedules").await? {
            execute_ignore_dup(
                &tx,
                "ALTER TABLE recurring_schedules ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'",
            )
            .await?;
        }
        if table_exists(&tx, "suppliers").await? {
            tx.execute(
                "CREATE INDEX IF NOT EXISTS idx_suppliers_org_category ON suppliers(org_id, CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.category') END) WHERE json_valid(meta_json) AND json_extract(meta_json, '$.category') IS NOT NULL",
                (),
            )
            .await?;
        }
        if table_exists(&tx, "items").await? {
            tx.execute(
                "CREATE INDEX IF NOT EXISTS idx_items_org_item_type ON items(org_id, CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.item_type') END) WHERE json_valid(meta_json) AND json_extract(meta_json, '$.item_type') IS NOT NULL",
                (),
            )
            .await?;
        }
        if table_exists(&tx, "clients").await? {
            tx.execute(
                "CREATE INDEX IF NOT EXISTS idx_clients_org_display_name ON clients(org_id, CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.display_name') END) WHERE json_valid(meta_json) AND json_extract(meta_json, '$.display_name') IS NOT NULL",
                (),
            )
            .await?;
        }
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (74)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 75: Unified company & petty cash expenses table + backfill from orgs.meta_json.daily_expenses and project_expenses.
    if !versions.contains(&75) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS expenses (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                source TEXT NOT NULL DEFAULT 'general' CHECK(source IN ('day_close', 'project', 'general')),
                category TEXT NOT NULL DEFAULT 'other',
                amount_minor INTEGER NOT NULL,
                currency TEXT NOT NULL DEFAULT 'USD',
                expense_date TEXT NOT NULL,
                payment_method TEXT NOT NULL DEFAULT 'cash',
                project_id INTEGER,
                supplier_id INTEGER,
                tax_minor INTEGER NOT NULL DEFAULT 0,
                vehicle TEXT NOT NULL DEFAULT '',
                staff TEXT NOT NULL DEFAULT '',
                note TEXT NOT NULL DEFAULT '',
                attachment_id INTEGER,
                status TEXT NOT NULL DEFAULT 'POSTED' CHECK(status IN ('POSTED', 'VOID')),
                meta_json TEXT NOT NULL DEFAULT '{}',
                created_by_user_id INTEGER,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_expenses_org_date ON expenses(org_id, expense_date, id)",
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_expenses_org_source ON expenses(org_id, source, expense_date)",
            (),
        )
        .await?;
        if table_exists(&tx, "orgs").await? {
            tx.execute(
                r#"INSERT INTO expenses (
                    org_id, source, category, amount_minor, currency, expense_date,
                    payment_method, vehicle, staff, note, meta_json, created_at
                )
                SELECT
                    o.id,
                    'day_close',
                    COALESCE(json_extract(je.value, '$.category'), 'other'),
                    CAST(COALESCE(json_extract(je.value, '$.amount_minor'), 0) AS INTEGER),
                    COALESCE(NULLIF(TRIM(o.currency), ''), 'USD'),
                    COALESCE(json_extract(je.value, '$.date'), date('now')),
                    'cash',
                    COALESCE(json_extract(je.value, '$.vehicle'), ''),
                    COALESCE(json_extract(je.value, '$.staff'), ''),
                    COALESCE(json_extract(je.value, '$.note'), ''),
                    json_object('legacy_id', json_extract(je.value, '$.id')),
                    COALESCE(json_extract(je.value, '$.created_at'), datetime('now'))
                FROM orgs o
                JOIN json_each(CASE WHEN json_valid(o.meta_json) THEN o.meta_json ELSE '{}' END, '$.daily_expenses') je
                WHERE json_valid(o.meta_json)
                  AND json_type(CASE WHEN json_valid(o.meta_json) THEN o.meta_json ELSE '{}' END, '$.daily_expenses') = 'array'
                  AND CAST(COALESCE(json_extract(je.value, '$.amount_minor'), 0) AS INTEGER) > 0
                  AND NOT EXISTS (
                      SELECT 1 FROM expenses e
                      WHERE e.org_id = o.id
                        AND e.source = 'day_close'
                        AND json_extract(e.meta_json, '$.legacy_id') = json_extract(je.value, '$.id')
                  )"#,
                (),
            )
            .await?;
        }
        if table_exists(&tx, "project_expenses").await?
            && table_exists(&tx, "projects").await?
            && table_exists(&tx, "orgs").await?
            && table_has_columns(&tx, "project_expenses", &["type", "date_logged", "amount"])
                .await?
        {
            tx.execute(
                r#"INSERT INTO expenses (
                    org_id, source, category, amount_minor, currency, expense_date,
                    payment_method, project_id, note, meta_json, created_at
                )
                SELECT
                    p.org_id,
                    'project',
                    COALESCE(pe.type, 'Labor'),
                    COALESCE(pe.amount_minor, CAST(ROUND(COALESCE(pe.amount, 0) * 100.0) AS INTEGER)),
                    COALESCE(NULLIF(TRIM(o.currency), ''), 'USD'),
                    COALESCE(NULLIF(pe.date_logged, ''), date('now')),
                    'bank',
                    pe.project_id,
                    COALESCE(pe.description, ''),
                    json_object('legacy_project_expense_id', pe.id),
                    COALESCE(NULLIF(pe.date_logged, ''), datetime('now'))
                FROM project_expenses pe
                JOIN projects p ON p.id = pe.project_id
                JOIN orgs o ON o.id = p.org_id
                WHERE NOT EXISTS (
                    SELECT 1 FROM expenses e
                    WHERE e.org_id = p.org_id
                      AND e.source = 'project'
                      AND json_extract(e.meta_json, '$.legacy_project_expense_id') = pe.id
                )"#,
                (),
            )
            .await?;
        }
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (75)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Repair metadata indexes installed before malformed JSON was guarded. Backups preserve raw
    // legacy values, so writes and restores must not fail merely because metadata is invalid.
    if !versions.contains(&76) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        if table_exists(&tx, "suppliers").await? {
            tx.execute("DROP INDEX IF EXISTS idx_suppliers_org_category", ())
                .await?;
            tx.execute("CREATE INDEX idx_suppliers_org_category ON suppliers(org_id, CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.category') END) WHERE CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.category') END IS NOT NULL", ()).await?;
        }
        if table_exists(&tx, "items").await? {
            tx.execute("DROP INDEX IF EXISTS idx_items_org_item_type", ())
                .await?;
            tx.execute("CREATE INDEX idx_items_org_item_type ON items(org_id, CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.item_type') END) WHERE CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.item_type') END IS NOT NULL", ()).await?;
        }
        if table_exists(&tx, "clients").await? {
            tx.execute("DROP INDEX IF EXISTS idx_clients_org_display_name", ())
                .await?;
            tx.execute("CREATE INDEX idx_clients_org_display_name ON clients(org_id, CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.display_name') END) WHERE CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.display_name') END IS NOT NULL", ()).await?;
        }
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (76)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 77: Phase 1 labour-only conversion, trade rate card, LPO/LOA authorization,
    // simple project budget header, and project documents.
    if !versions.contains(&77) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;

        if table_exists(&tx, "projects").await? {
            for stmt in [
                "ALTER TABLE projects ADD COLUMN source_quote_id INTEGER",
                "ALTER TABLE projects ADD COLUMN currency TEXT NOT NULL DEFAULT ''",
                "ALTER TABLE projects ADD COLUMN scope_text TEXT NOT NULL DEFAULT ''",
                "ALTER TABLE projects ADD COLUMN lpo_reference TEXT NOT NULL DEFAULT ''",
                "ALTER TABLE projects ADD COLUMN authorized_at TEXT",
                "ALTER TABLE projects ADD COLUMN authorized_by_user_id INTEGER",
            ] {
                execute_ignore_dup(&tx, stmt).await?;
            }

            if table_exists(&tx, "orgs").await? {
                tx.execute(
                    "UPDATE projects SET currency = COALESCE(
                        (SELECT NULLIF(TRIM(o.currency), '') FROM orgs o WHERE o.id = projects.org_id),
                        'AED'
                    ) WHERE TRIM(COALESCE(currency, '')) = ''",
                    (),
                )
                .await?;
            }

            // Backfill source_quote_id only for the earliest project per (org_id, quote_id)
            // so pre-existing duplicate conversions never violate the partial unique index.
            tx.execute(
                r#"UPDATE projects
                SET source_quote_id = CAST(json_extract(meta_json, '$.source.quote_id') AS INTEGER)
                WHERE source_quote_id IS NULL
                  AND json_valid(meta_json)
                  AND json_type(meta_json, '$.source.quote_id') IN ('integer', 'real')
                  AND CAST(json_extract(meta_json, '$.source.quote_id') AS INTEGER) > 0
                  AND id = (
                      SELECT MIN(p2.id)
                      FROM projects p2
                      WHERE p2.org_id = projects.org_id
                        AND json_valid(p2.meta_json)
                        AND CAST(json_extract(p2.meta_json, '$.source.quote_id') AS INTEGER)
                            = CAST(json_extract(projects.meta_json, '$.source.quote_id') AS INTEGER)
                  )"#,
                (),
            )
            .await?;

            tx.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_org_source_quote
                 ON projects(org_id, source_quote_id)
                 WHERE source_quote_id IS NOT NULL",
                (),
            )
            .await?;
        }

        if table_exists(&tx, "contracts").await? {
            for stmt in [
                "ALTER TABLE contracts ADD COLUMN source_quote_id INTEGER",
                "ALTER TABLE contracts ADD COLUMN tax_percent_milli INTEGER NOT NULL DEFAULT 0",
                "ALTER TABLE contracts ADD COLUMN retention_percent_milli INTEGER NOT NULL DEFAULT 0",
                "ALTER TABLE contracts ADD COLUMN estimated_value_minor INTEGER",
                "ALTER TABLE contracts ADD COLUMN lpo_cap_minor INTEGER",
                "ALTER TABLE contracts ADD COLUMN authorization_method TEXT NOT NULL DEFAULT ''",
                "ALTER TABLE contracts ADD COLUMN authorization_ref TEXT NOT NULL DEFAULT ''",
                "ALTER TABLE contracts ADD COLUMN authorized_at TEXT",
                "ALTER TABLE contracts ADD COLUMN authorized_by_user_id INTEGER",
                "ALTER TABLE contracts ADD COLUMN signed_at TEXT",
                "ALTER TABLE contracts ADD COLUMN signed_by_user_id INTEGER",
                "ALTER TABLE contracts ADD COLUMN signed_attachment_id INTEGER",
                "ALTER TABLE contracts ADD COLUMN lump_sum_billing_source TEXT NOT NULL DEFAULT 'MILESTONES'",
            ] {
                execute_ignore_dup(&tx, stmt).await?;
            }
            tx.execute(
                "UPDATE contracts
                 SET retention_percent_milli = CAST(ROUND(COALESCE(retention_percent, 0) * 1000.0) AS INTEGER)
                 WHERE retention_percent_milli = 0 AND COALESCE(retention_percent, 0) > 0",
                (),
            )
            .await?;
        }

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS contract_trade_rates (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                contract_id INTEGER NOT NULL,
                trade TEXT NOT NULL,
                billing_unit TEXT NOT NULL DEFAULT 'HOURLY' CHECK(billing_unit IN ('HOURLY', 'DAILY', 'MONTHLY')),
                normal_rate_minor INTEGER NOT NULL DEFAULT 0,
                overtime_rate_minor INTEGER NOT NULL DEFAULT 0,
                holiday_rate_minor INTEGER NOT NULL DEFAULT 0,
                holiday_ot_rate_minor INTEGER NOT NULL DEFAULT 0,
                extra_day_rate_minor INTEGER NOT NULL DEFAULT 0,
                minimum_hours_milli INTEGER NOT NULL DEFAULT 0,
                standard_hours_per_day_milli INTEGER NOT NULL DEFAULT 8000,
                part_day_rule TEXT NOT NULL DEFAULT 'PRO_RATA_HOURS' CHECK(part_day_rule IN ('PRO_RATA_HOURS', 'HALF_OR_FULL_DAY', 'FULL_DAY_MINIMUM')),
                half_day_threshold_milli INTEGER NOT NULL DEFAULT 4000,
                currency TEXT NOT NULL DEFAULT 'AED',
                archived_at TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_contract_trade_rates_lookup ON contract_trade_rates(org_id, contract_id, archived_at)",
            (),
        )
        .await?;

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS project_budgets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                project_id INTEGER NOT NULL,
                source_quote_id INTEGER,
                currency TEXT NOT NULL DEFAULT 'AED',
                original_cost_minor INTEGER NOT NULL DEFAULT 0,
                revised_cost_minor INTEGER NOT NULL DEFAULT 0,
                notes TEXT NOT NULL DEFAULT '',
                created_by_user_id INTEGER,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        tx.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_project_budgets_org_proj ON project_budgets(org_id, project_id)",
            (),
        )
        .await?;

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS project_documents (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                project_id INTEGER NOT NULL,
                contract_id INTEGER,
                doc_type TEXT NOT NULL DEFAULT 'OTHER' CHECK(doc_type IN ('LPO', 'LOA', 'SIGNED_CONTRACT', 'SIGNED_TIMESHEET', 'OTHER')),
                title TEXT NOT NULL,
                reference TEXT NOT NULL DEFAULT '',
                attachment_id INTEGER,
                notes TEXT NOT NULL DEFAULT '',
                uploaded_by_user_id INTEGER,
                archived_at TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_project_documents_lookup ON project_documents(org_id, project_id, archived_at)",
            (),
        )
        .await?;

        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (77)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 78: Phase 2 simple project budget lines and variation budget delta / single-apply tracking.
    if !versions.contains(&78) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS project_budget_lines (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                budget_id INTEGER NOT NULL,
                project_id INTEGER NOT NULL,
                line_type TEXT NOT NULL DEFAULT 'LABOUR' CHECK(line_type IN ('LABOUR', 'SITE_COST')),
                trade TEXT NOT NULL DEFAULT '',
                description TEXT NOT NULL DEFAULT '',
                headcount INTEGER NOT NULL DEFAULT 1,
                planned_hours_milli INTEGER NOT NULL DEFAULT 0,
                cost_rate_minor INTEGER NOT NULL DEFAULT 0,
                original_amount_minor INTEGER NOT NULL DEFAULT 0,
                revised_amount_minor INTEGER NOT NULL DEFAULT 0,
                provided_by TEXT NOT NULL DEFAULT 'OUR_COMPANY' CHECK(provided_by IN ('OUR_COMPANY', 'CLIENT')),
                sort_order INTEGER NOT NULL DEFAULT 0,
                archived_at TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_project_budget_lines_lookup ON project_budget_lines(org_id, project_id, archived_at)",
            (),
        )
        .await?;

        if table_exists(&tx, "contract_change_orders").await? {
            for stmt in [
                "ALTER TABLE contract_change_orders ADD COLUMN budget_delta_minor INTEGER NOT NULL DEFAULT 0",
                "ALTER TABLE contract_change_orders ADD COLUMN applied_to_totals INTEGER NOT NULL DEFAULT 0",
                "ALTER TABLE contract_change_orders ADD COLUMN applied_at TEXT",
                "ALTER TABLE contract_change_orders ADD COLUMN reversed_at TEXT",
                "ALTER TABLE contract_change_orders ADD COLUMN reversed_by_user_id INTEGER",
            ] {
                execute_ignore_dup(&tx, stmt).await?;
            }

            tx.execute(
                "UPDATE contract_change_orders
                 SET applied_to_totals = 1,
                     applied_at = COALESCE(applied_at, approved_date, updated_at, datetime('now'))
                 WHERE status = 'APPROVED' AND COALESCE(applied_to_totals, 0) = 0",
                (),
            )
            .await?;
        }

        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (78)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 79: Phase 3 project crew assignments, contract holiday billing settings,
    // integer timesheet precision, client sign-off / legacy waiver, and rate snapshots.
    if !versions.contains(&79) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS project_assignments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                project_id INTEGER NOT NULL,
                employee_id INTEGER NOT NULL,
                trade TEXT NOT NULL DEFAULT '',
                start_date TEXT NOT NULL,
                end_date TEXT,
                contract_trade_rate_id INTEGER,
                cost_rate_override_minor INTEGER,
                billing_rate_override_minor INTEGER,
                status TEXT NOT NULL DEFAULT 'ACTIVE',
                notes TEXT NOT NULL DEFAULT '',
                archived_at TEXT,
                created_by_user_id INTEGER,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        for idx in [
            "CREATE INDEX IF NOT EXISTS idx_proj_assign_org_proj ON project_assignments(org_id, project_id)",
            "CREATE INDEX IF NOT EXISTS idx_proj_assign_org_emp ON project_assignments(org_id, employee_id)",
        ] {
            tx.execute(idx, ()).await?;
        }

        if table_exists(&tx, "contracts").await? {
            for stmt in [
                "ALTER TABLE contracts ADD COLUMN bill_unworked_public_holidays INTEGER NOT NULL DEFAULT 1",
                "ALTER TABLE contracts ADD COLUMN bill_worked_holiday_premium INTEGER NOT NULL DEFAULT 1",
            ] {
                execute_ignore_dup(&tx, stmt).await?;
            }
        }

        if table_exists(&tx, "timesheets").await? {
            for stmt in [
                "ALTER TABLE timesheets ADD COLUMN trade TEXT NOT NULL DEFAULT ''",
                "ALTER TABLE timesheets ADD COLUMN assignment_id INTEGER",
                "ALTER TABLE timesheets ADD COLUMN is_holiday INTEGER NOT NULL DEFAULT 0",
                "ALTER TABLE timesheets ADD COLUMN day_status TEXT NOT NULL DEFAULT 'WORKED'",
                "ALTER TABLE timesheets ADD COLUMN total_hours_milli INTEGER NOT NULL DEFAULT 0",
                "ALTER TABLE timesheets ADD COLUMN regular_hours_milli INTEGER NOT NULL DEFAULT 0",
                "ALTER TABLE timesheets ADD COLUMN overtime_hours_milli INTEGER NOT NULL DEFAULT 0",
                "ALTER TABLE timesheets ADD COLUMN minimum_hours_applied_milli INTEGER NOT NULL DEFAULT 0",
                "ALTER TABLE timesheets ADD COLUMN billing_holiday_rate_minor INTEGER NOT NULL DEFAULT 0",
                "ALTER TABLE timesheets ADD COLUMN cost_holiday_rate_minor INTEGER NOT NULL DEFAULT 0",
                "ALTER TABLE timesheets ADD COLUMN client_signed_at TEXT",
                "ALTER TABLE timesheets ADD COLUMN client_signed_by TEXT NOT NULL DEFAULT ''",
                "ALTER TABLE timesheets ADD COLUMN client_signed_recorded_by_user_id INTEGER",
                "ALTER TABLE timesheets ADD COLUMN client_signature_attachment_id INTEGER",
                "ALTER TABLE timesheets ADD COLUMN signature_waived_at TEXT",
                "ALTER TABLE timesheets ADD COLUMN signature_waived_by_user_id INTEGER",
                "ALTER TABLE timesheets ADD COLUMN signature_waiver_reason TEXT NOT NULL DEFAULT ''",
                "ALTER TABLE timesheets ADD COLUMN rate_snapshot_json TEXT NOT NULL DEFAULT '{}'",
            ] {
                execute_ignore_dup(&tx, stmt).await?;
            }

            tx.execute(
                "UPDATE timesheets
                 SET total_hours_milli = CAST(ROUND(COALESCE(total_hours, 0.0) * 1000.0) AS INTEGER),
                     regular_hours_milli = CAST(ROUND(COALESCE(regular_hours, 0.0) * 1000.0) AS INTEGER),
                     overtime_hours_milli = CAST(ROUND(COALESCE(overtime_hours, 0.0) * 1000.0) AS INTEGER)
                 WHERE total_hours_milli = 0
                   AND (COALESCE(total_hours, 0.0) != 0.0
                     OR COALESCE(regular_hours, 0.0) != 0.0
                     OR COALESCE(overtime_hours, 0.0) != 0.0)",
                (),
            )
            .await?;

            // Preserve legacy APPROVED unbilled timesheets as APPROVED (unwaived, unsigned) with an initial rate snapshot.
            tx.execute(
                "UPDATE timesheets
                 SET rate_snapshot_json = json_object(
                     'version', 1,
                     'backfilled', 1,
                     'billing_rate_minor', COALESCE(billing_rate_minor, 0),
                     'billing_overtime_rate_minor', COALESCE(billing_overtime_rate_minor, 0),
                     'cost_rate_minor', COALESCE(cost_rate_minor, 0),
                     'cost_overtime_rate_minor', COALESCE(cost_overtime_rate_minor, 0),
                     'billable_amount_minor', COALESCE(billable_amount_minor, 0),
                     'cost_amount_minor', COALESCE(cost_amount_minor, 0)
                 )
                 WHERE status IN ('APPROVED', 'LOCKED')
                   AND COALESCE(NULLIF(TRIM(rate_snapshot_json), ''), '{}') = '{}'",
                (),
            )
            .await?;
        }

        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (79)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 80: Phase 4 expense linkage columns & profitability/timesheet lookup indexes (schema/index only).
    if !versions.contains(&80) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;

        if table_exists(&tx, "project_expenses").await? {
            for stmt in [
                "ALTER TABLE project_expenses ADD COLUMN source_timesheet_id INTEGER",
                "ALTER TABLE project_expenses ADD COLUMN source_payroll_run_id INTEGER",
            ] {
                execute_ignore_dup(&tx, stmt).await?;
            }
            for idx in [
                "CREATE INDEX IF NOT EXISTS idx_project_expenses_proj_arch ON project_expenses(project_id, archived_at)",
                "CREATE INDEX IF NOT EXISTS idx_project_expenses_source_ts ON project_expenses(source_timesheet_id)",
                "CREATE INDEX IF NOT EXISTS idx_project_expenses_source_pr ON project_expenses(source_payroll_run_id)",
            ] {
                tx.execute(idx, ()).await?;
            }
        }

        if table_exists(&tx, "expenses").await? {
            for stmt in [
                "ALTER TABLE expenses ADD COLUMN source_timesheet_id INTEGER",
                "ALTER TABLE expenses ADD COLUMN source_payroll_run_id INTEGER",
            ] {
                execute_ignore_dup(&tx, stmt).await?;
            }
            for idx in [
                "CREATE INDEX IF NOT EXISTS idx_expenses_org_proj_status ON expenses(org_id, project_id, status)",
                "CREATE INDEX IF NOT EXISTS idx_expenses_source_ts ON expenses(org_id, source_timesheet_id)",
                "CREATE INDEX IF NOT EXISTS idx_expenses_source_pr ON expenses(org_id, source_payroll_run_id)",
            ] {
                tx.execute(idx, ()).await?;
            }
        }

        if table_exists(&tx, "timesheets").await? {
            tx.execute(
                "CREATE INDEX IF NOT EXISTS idx_timesheets_org_proj_status ON timesheets(org_id, project_id, status)",
                (),
            )
            .await?;
        }

        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (80)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 81: Auth session family tracking, rotation linkage, and absolute lifetime.
    if !versions.contains(&81) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;

        if table_exists(&tx, "auth_sessions").await? {
            for stmt in [
                "ALTER TABLE auth_sessions ADD COLUMN family_id TEXT",
                "ALTER TABLE auth_sessions ADD COLUMN replaced_by TEXT",
                "ALTER TABLE auth_sessions ADD COLUMN family_expires_at TEXT",
                "ALTER TABLE auth_sessions ADD COLUMN last_used_at TEXT",
                "ALTER TABLE auth_sessions ADD COLUMN revocation_reason TEXT",
            ] {
                execute_ignore_dup(&tx, stmt).await?;
            }
            for idx in [
                "CREATE INDEX IF NOT EXISTS idx_auth_sessions_family ON auth_sessions(family_id)",
                "CREATE INDEX IF NOT EXISTS idx_auth_sessions_token_hash ON auth_sessions(token_hash)",
                "CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at)",
            ] {
                tx.execute(idx, ()).await?;
            }
        }

        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (81)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 82: Structured audit attribution on `events` (preserving legacy/unknown
    // defaults for historical rows) and logical session forensics metadata on `auth_sessions`.
    if !versions.contains(&82) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;

        if table_exists(&tx, "events").await? {
            for stmt in [
                "ALTER TABLE events ADD COLUMN request_id TEXT",
                "ALTER TABLE events ADD COLUMN correlation_id TEXT",
                "ALTER TABLE events ADD COLUMN actor_type TEXT NOT NULL DEFAULT 'legacy_unknown'",
                "ALTER TABLE events ADD COLUMN session_id TEXT",
                "ALTER TABLE events ADD COLUMN source TEXT NOT NULL DEFAULT 'legacy'",
                "ALTER TABLE events ADD COLUMN category TEXT NOT NULL DEFAULT 'legacy'",
                "ALTER TABLE events ADD COLUMN outcome TEXT NOT NULL DEFAULT 'unknown'",
                "ALTER TABLE events ADD COLUMN changes_json TEXT",
                "ALTER TABLE events ADD COLUMN schema_version INTEGER NOT NULL DEFAULT 0",
            ] {
                execute_ignore_dup(&tx, stmt).await?;
            }
            for idx in [
                "CREATE INDEX IF NOT EXISTS idx_events_org_created_id ON events(org_id, created_at, id)",
                "CREATE INDEX IF NOT EXISTS idx_events_org_action ON events(org_id, event_type, id)",
                "CREATE INDEX IF NOT EXISTS idx_events_org_entity ON events(org_id, entity_type, entity_id, id)",
                "CREATE INDEX IF NOT EXISTS idx_events_actor_created ON events(created_by_user_id, created_at, id)",
            ] {
                tx.execute(idx, ()).await?;
            }
        }

        if table_exists(&tx, "auth_sessions").await? {
            for stmt in [
                "ALTER TABLE auth_sessions ADD COLUMN created_ip_address TEXT",
                "ALTER TABLE auth_sessions ADD COLUMN last_seen_ip_address TEXT",
                "ALTER TABLE auth_sessions ADD COLUMN created_user_agent TEXT",
                "ALTER TABLE auth_sessions ADD COLUMN last_seen_user_agent TEXT",
                "ALTER TABLE auth_sessions ADD COLUMN device_label TEXT",
            ] {
                execute_ignore_dup(&tx, stmt).await?;
            }
        }

        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (82)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 83: Versioned legal documents (non-null locale/jurisdiction), append-only
    // legal acceptances, and append-only purpose-specific consent history.
    if !versions.contains(&83) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS legal_documents (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_type TEXT NOT NULL,
                version TEXT NOT NULL,
                locale TEXT NOT NULL DEFAULT 'en',
                jurisdiction TEXT NOT NULL DEFAULT 'global',
                title TEXT NOT NULL DEFAULT '',
                content_reference TEXT NOT NULL,
                content_hash TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','retired')),
                published_at TEXT,
                effective_at TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                created_by_user_id INTEGER,
                UNIQUE(document_type, version, locale, jurisdiction)
            )"#,
            (),
        )
        .await?;

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS legal_acceptances (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                legal_document_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL,
                org_id INTEGER,
                acceptance_scope TEXT NOT NULL CHECK(acceptance_scope IN ('user','organization')),
                acceptance_method TEXT NOT NULL DEFAULT 'explicit_ui',
                accepted_at TEXT NOT NULL DEFAULT (datetime('now')),
                document_hash TEXT NOT NULL,
                request_id TEXT
            )"#,
            (),
        )
        .await?;

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS consent_records (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                subject_type TEXT NOT NULL,
                subject_id INTEGER NOT NULL,
                org_id INTEGER,
                purpose TEXT NOT NULL,
                policy_version TEXT NOT NULL DEFAULT '1',
                status TEXT NOT NULL CHECK(status IN ('granted','withdrawn')),
                recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
                source TEXT NOT NULL DEFAULT 'web',
                actor_user_id INTEGER,
                request_id TEXT
            )"#,
            (),
        )
        .await?;

        for idx in [
            "CREATE INDEX IF NOT EXISTS idx_legal_docs_status ON legal_documents(document_type, status, effective_at)",
            "CREATE INDEX IF NOT EXISTS idx_legal_acc_user ON legal_acceptances(user_id, legal_document_id)",
            "CREATE INDEX IF NOT EXISTS idx_legal_acc_org ON legal_acceptances(org_id, legal_document_id)",
            "CREATE INDEX IF NOT EXISTS idx_consent_subject_purpose ON consent_records(subject_type, subject_id, purpose, id)",
        ] {
            tx.execute(idx, ()).await?;
        }

        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (83)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 84: P2 Governance — retention policies, legal holds, data subject requests,
    // signed audit checkpoints, and storage deletion intents.
    if !versions.contains(&84) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS retention_policies (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                scope_type TEXT NOT NULL CHECK(scope_type IN ('platform','organization')),
                org_id INTEGER,
                jurisdiction TEXT NOT NULL DEFAULT 'global',
                resource_type TEXT NOT NULL,
                retention_period INTEGER NOT NULL,
                retention_unit TEXT NOT NULL CHECK(retention_unit IN ('days','months','years')),
                retention_trigger TEXT NOT NULL,
                disposition TEXT NOT NULL CHECK(disposition IN ('delete','anonymize','archive','manual_review')),
                policy_version INTEGER NOT NULL DEFAULT 1,
                status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                created_by_user_id INTEGER
            )"#,
            (),
        )
        .await?;

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS legal_holds (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                resource_type TEXT NOT NULL,
                resource_id INTEGER,
                scope TEXT NOT NULL DEFAULT 'record' CHECK(scope IN ('record','organization')),
                reason TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','released')),
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                created_by_user_id INTEGER NOT NULL,
                released_at TEXT,
                released_by_user_id INTEGER,
                release_reason TEXT
            )"#,
            (),
        )
        .await?;

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS data_subject_requests (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                subject_type TEXT NOT NULL CHECK(subject_type IN ('user','employee','client')),
                subject_id INTEGER NOT NULL,
                request_type TEXT NOT NULL CHECK(request_type IN ('access','export','correction','erasure','restriction','consent_withdrawal')),
                status TEXT NOT NULL DEFAULT 'requested' CHECK(status IN (
                    'requested','identity_verification_pending','verified','under_review',
                    'approved','processing','partially_completed','completed','rejected','cancelled','failed'
                )),
                requested_at TEXT NOT NULL DEFAULT (datetime('now')),
                verified_at TEXT,
                assigned_to_user_id INTEGER,
                due_at TEXT,
                completed_at TEXT,
                resolution TEXT,
                failure_reason TEXT,
                export_object_key TEXT,
                export_expires_at TEXT,
                created_by_user_id INTEGER
            )"#,
            (),
        )
        .await?;

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS audit_checkpoints (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                first_event_id INTEGER NOT NULL,
                last_event_id INTEGER NOT NULL,
                event_count INTEGER NOT NULL,
                canonical_version INTEGER NOT NULL DEFAULT 1,
                hash_algorithm TEXT NOT NULL DEFAULT 'sha256',
                root_hash TEXT NOT NULL,
                previous_checkpoint_id INTEGER,
                signing_key_id TEXT NOT NULL,
                signature TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS storage_deletion_intents (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                object_key TEXT NOT NULL,
                reason TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','deleted','skipped_legal_hold','failed')),
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                completed_at TEXT
            )"#,
            (),
        )
        .await?;

        for idx in [
            "CREATE INDEX IF NOT EXISTS idx_retention_org_res ON retention_policies(org_id, resource_type, status)",
            "CREATE INDEX IF NOT EXISTS idx_legal_holds_org_active ON legal_holds(org_id, status, resource_type, resource_id)",
            "CREATE INDEX IF NOT EXISTS idx_dsar_org_status ON data_subject_requests(org_id, status, requested_at)",
            "CREATE INDEX IF NOT EXISTS idx_audit_cp_org_last ON audit_checkpoints(org_id, last_event_id)",
            "CREATE INDEX IF NOT EXISTS idx_storage_del_org_status ON storage_deletion_intents(org_id, status)",
        ] {
            tx.execute(idx, ()).await?;
        }

        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (84)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 85: Sargable auth_sessions family index + legacy family_id backfill,
    // and durable external mirror tracking columns on audit_checkpoints.
    if !versions.contains(&85) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;

        if table_exists(&tx, "auth_sessions").await? {
            tx.execute(
                "UPDATE auth_sessions SET family_id = id WHERE family_id IS NULL OR family_id = ''",
                (),
            )
            .await?;
            tx.execute(
                "CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_family_active \
                 ON auth_sessions(user_id, family_id, revoked_at, expires_at)",
                (),
            )
            .await?;
        }

        if table_exists(&tx, "audit_checkpoints").await? {
            for stmt in [
                "ALTER TABLE audit_checkpoints ADD COLUMN mirror_status TEXT NOT NULL DEFAULT 'pending'",
                "ALTER TABLE audit_checkpoints ADD COLUMN mirror_object_key TEXT",
                "ALTER TABLE audit_checkpoints ADD COLUMN mirror_sha256 TEXT",
                "ALTER TABLE audit_checkpoints ADD COLUMN mirror_attempts INTEGER NOT NULL DEFAULT 0",
                "ALTER TABLE audit_checkpoints ADD COLUMN mirror_last_error TEXT",
                "ALTER TABLE audit_checkpoints ADD COLUMN mirrored_at TEXT",
            ] {
                execute_ignore_dup(&tx, stmt).await?;
            }
            tx.execute(
                "CREATE INDEX IF NOT EXISTS idx_audit_cp_mirror ON audit_checkpoints(mirror_status, mirror_attempts, id)",
                (),
            )
            .await?;
        }

        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (85)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 86: Quotation Lifecycle, Revision Engine, Persistent Portal Links,
    // Approval Rounds & Portal Email OTP Verification.
    if !versions.contains(&86) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;

        if table_exists(&tx, "documents").await? {
            for stmt in [
                "ALTER TABLE documents ADD COLUMN quote_family_id INTEGER",
                "ALTER TABLE documents ADD COLUMN revision_number INTEGER NOT NULL DEFAULT 1",
                "ALTER TABLE documents ADD COLUMN supersedes_document_id INTEGER",
                "ALTER TABLE documents ADD COLUMN is_latest_revision INTEGER NOT NULL DEFAULT 1",
                "ALTER TABLE documents ADD COLUMN quote_expires_at TEXT",
                "ALTER TABLE documents ADD COLUMN issued_at TEXT",
                "ALTER TABLE documents ADD COLUMN issued_pdf_storage_key TEXT",
                "ALTER TABLE documents ADD COLUMN source_quote_revision INTEGER",
            ] {
                execute_ignore_dup(&tx, stmt).await?;
            }
            tx.execute(
                "UPDATE documents SET quote_family_id = id \
                 WHERE kind = 'quote' AND quote_family_id IS NULL",
                (),
            )
            .await?;
            tx.execute(
                "CREATE INDEX IF NOT EXISTS idx_documents_quote_family \
                 ON documents(org_id, quote_family_id, revision_number)",
                (),
            )
            .await?;
        }

        if table_exists(&tx, "document_share_links").await? {
            for stmt in [
                "ALTER TABLE document_share_links ADD COLUMN quote_family_id INTEGER",
                "ALTER TABLE document_share_links ADD COLUMN portal_permissions_json TEXT NOT NULL DEFAULT '{}'",
                "ALTER TABLE document_share_links ADD COLUMN require_otp INTEGER NOT NULL DEFAULT 0",
                "ALTER TABLE document_share_links ADD COLUMN allowed_email TEXT",
            ] {
                execute_ignore_dup(&tx, stmt).await?;
            }
            tx.execute(
                "UPDATE document_share_links \
                 SET quote_family_id = ( \
                     SELECT d.quote_family_id FROM documents d \
                     WHERE d.org_id = document_share_links.org_id \
                       AND d.id = document_share_links.entity_id \
                       AND d.kind = 'quote' \
                 ) \
                 WHERE entity_type = 'document' AND quote_family_id IS NULL",
                (),
            )
            .await?;
            tx.execute(
                "UPDATE document_share_links SET revoked_at = datetime('now') \
                 WHERE entity_type = 'document' AND revoked_at IS NULL \
                   AND id NOT IN ( \
                       SELECT MAX(id) FROM document_share_links \
                       WHERE entity_type = 'document' AND revoked_at IS NULL \
                       GROUP BY org_id, entity_type, entity_id \
                   )",
                (),
            )
            .await?;
            tx.execute(
                "UPDATE document_share_links SET revoked_at = datetime('now') \
                 WHERE quote_family_id IS NOT NULL AND revoked_at IS NULL \
                   AND id NOT IN ( \
                       SELECT MAX(id) FROM document_share_links \
                       WHERE quote_family_id IS NOT NULL AND revoked_at IS NULL \
                       GROUP BY org_id, quote_family_id \
                   )",
                (),
            )
            .await?;
            tx.execute(
                "CREATE INDEX IF NOT EXISTS idx_share_links_quote_family \
                 ON document_share_links(org_id, quote_family_id)",
                (),
            )
            .await?;
            tx.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS uq_active_doc_share_link \
                 ON document_share_links(org_id, entity_type, entity_id) \
                 WHERE revoked_at IS NULL AND entity_type = 'document'",
                (),
            )
            .await?;
            tx.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS uq_active_quote_family_share_link \
                 ON document_share_links(org_id, quote_family_id) \
                 WHERE revoked_at IS NULL AND quote_family_id IS NOT NULL",
                (),
            )
            .await?;
        }

        if table_exists(&tx, "quote_responses").await? {
            tx.execute(
                "CREATE TABLE IF NOT EXISTS quote_responses_v86 (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    org_id INTEGER NOT NULL,
                    document_id INTEGER NOT NULL,
                    decision TEXT NOT NULL CHECK(decision IN ('accepted','rejected','changes_requested')),
                    responder_name TEXT NOT NULL DEFAULT '',
                    responder_email TEXT NOT NULL DEFAULT '',
                    reason TEXT NOT NULL DEFAULT '',
                    responder_ip TEXT,
                    responded_at TEXT NOT NULL DEFAULT (datetime('now')),
                    revision_number INTEGER NOT NULL DEFAULT 1,
                    approval_round INTEGER NOT NULL DEFAULT 1,
                    receipt_number TEXT,
                    otp_verified INTEGER NOT NULL DEFAULT 0
                )",
                (),
            )
            .await?;
            tx.execute(
                "INSERT INTO quote_responses_v86 \
                 (id, org_id, document_id, decision, responder_name, responder_email, reason, responder_ip, responded_at) \
                 SELECT id, org_id, document_id, decision, responder_name, responder_email, reason, responder_ip, responded_at \
                 FROM quote_responses",
                (),
            )
            .await?;
            tx.execute("DROP TABLE quote_responses", ()).await?;
            tx.execute(
                "ALTER TABLE quote_responses_v86 RENAME TO quote_responses",
                (),
            )
            .await?;
            tx.execute(
                "CREATE INDEX IF NOT EXISTS idx_quote_responses_doc \
                 ON quote_responses(org_id, document_id, responded_at DESC)",
                (),
            )
            .await?;
            tx.execute(
                "CREATE INDEX IF NOT EXISTS idx_quote_responses_doc_rev \
                 ON quote_responses(org_id, document_id, revision_number)",
                (),
            )
            .await?;
        }

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS portal_otp_challenges (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                share_link_id INTEGER NOT NULL,
                email TEXT NOT NULL,
                code_hash TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                verified_at TEXT,
                session_token_hash TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_portal_otp_link \
             ON portal_otp_challenges(share_link_id, email, created_at)",
            (),
        )
        .await?;

        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (86)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 87: Quotation commercial pipeline, manual decisions, internal approvals & transition history.
    if !versions.contains(&87) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;

        if table_exists(&tx, "documents").await? {
            for col_sql in [
                "ALTER TABLE documents ADD COLUMN commercial_stage TEXT",
                "ALTER TABLE documents ADD COLUMN assigned_user_id INTEGER",
                "ALTER TABLE documents ADD COLUMN next_follow_up_at TEXT",
                "ALTER TABLE documents ADD COLUMN internal_notes TEXT",
                "ALTER TABLE documents ADD COLUMN withdrawn_at TEXT",
                "ALTER TABLE documents ADD COLUMN withdrawn_reason TEXT",
            ] {
                execute_ignore_dup(&tx, col_sql).await?;
            }
            tx.execute(
                "CREATE INDEX IF NOT EXISTS idx_documents_quote_followup \
                 ON documents(org_id, kind, next_follow_up_at)",
                (),
            )
            .await?;
        }
        if table_exists(&tx, "quote_responses").await? {
            for col_sql in [
                "ALTER TABLE quote_responses ADD COLUMN decision_source TEXT NOT NULL DEFAULT 'portal'",
                "ALTER TABLE quote_responses ADD COLUMN recorded_by_user_id INTEGER",
                "ALTER TABLE quote_responses ADD COLUMN evidence_attachment_id INTEGER",
            ] {
                execute_ignore_dup(&tx, col_sql).await?;
            }
        }

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS quote_status_transitions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                document_id INTEGER NOT NULL,
                from_status TEXT NOT NULL,
                to_status TEXT NOT NULL,
                transition_kind TEXT NOT NULL DEFAULT 'lifecycle',
                actor_user_id INTEGER,
                actor_name TEXT NOT NULL DEFAULT '',
                reason TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_quote_transitions_doc \
             ON quote_status_transitions(org_id, document_id, id DESC)",
            (),
        )
        .await?;

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS quote_internal_approvals (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                document_id INTEGER NOT NULL,
                revision_number INTEGER NOT NULL DEFAULT 1,
                decision TEXT NOT NULL CHECK(decision IN ('approved','rejected')),
                approver_user_id INTEGER NOT NULL,
                required_role TEXT NOT NULL DEFAULT 'admin',
                note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_quote_internal_approvals_doc \
             ON quote_internal_approvals(org_id, document_id, revision_number, id DESC)",
            (),
        )
        .await?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (87)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 88: Organization email templates.
    if !versions.contains(&88) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS email_templates (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                scope_type TEXT NOT NULL CHECK(scope_type IN ('system','organization')),
                template_key TEXT NOT NULL,
                category TEXT NOT NULL,
                purpose TEXT NOT NULL,
                supported INTEGER NOT NULL DEFAULT 1,
                subject_template TEXT NOT NULL DEFAULT '',
                preheader_template TEXT NOT NULL DEFAULT '',
                message_template TEXT NOT NULL DEFAULT '',
                html_template TEXT NOT NULL DEFAULT '',
                text_template TEXT NOT NULL DEFAULT '',
                active INTEGER NOT NULL DEFAULT 1,
                version INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(org_id, template_key)
            )"#,
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_email_templates_org_scope \
             ON email_templates(org_id, scope_type, category, template_key)",
            (),
        )
        .await?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (88)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 89: Email template instances, immutable versions, organization defaults,
    // and historical sent-content metadata.
    if !versions.contains(&89) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS email_template_instances (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                purpose TEXT NOT NULL,
                category TEXT NOT NULL,
                compatible_document_types_json TEXT NOT NULL DEFAULT '[]',
                system_template_key TEXT,
                status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived','deleted')),
                is_system INTEGER NOT NULL DEFAULT 0,
                current_version_id INTEGER,
                created_by_user_id INTEGER,
                updated_by_user_id INTEGER,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
            (),
        )
        .await?;
        tx.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_email_template_instances_org_name \
             ON email_template_instances(org_id, name)",
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_email_template_instances_org_purpose \
             ON email_template_instances(org_id, purpose, status)",
            (),
        )
        .await?;

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS email_template_versions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                template_id INTEGER NOT NULL,
                version_number INTEGER NOT NULL,
                subject TEXT NOT NULL DEFAULT '',
                preheader TEXT NOT NULL DEFAULT '',
                message TEXT NOT NULL DEFAULT '',
                cta_label TEXT NOT NULL DEFAULT '',
                closing_content TEXT NOT NULL DEFAULT '',
                variable_refs_json TEXT NOT NULL DEFAULT '[]',
                created_by_user_id INTEGER,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(org_id, template_id, version_number)
            )"#,
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_email_template_versions_template \
             ON email_template_versions(org_id, template_id, version_number DESC)",
            (),
        )
        .await?;

        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS email_template_defaults (
                org_id INTEGER NOT NULL,
                purpose TEXT NOT NULL,
                template_id INTEGER NOT NULL,
                updated_by_user_id INTEGER,
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                PRIMARY KEY(org_id, purpose)
            )"#,
            (),
        )
        .await?;

        if table_exists(&tx, "email_deliveries").await? {
            for stmt in [
                "ALTER TABLE email_deliveries ADD COLUMN template_id INTEGER",
                "ALTER TABLE email_deliveries ADD COLUMN template_version INTEGER",
                "ALTER TABLE email_deliveries ADD COLUMN rendered_subject TEXT",
                "ALTER TABLE email_deliveries ADD COLUMN rendered_html_enc TEXT",
                "ALTER TABLE email_deliveries ADD COLUMN rendered_text_enc TEXT",
                "ALTER TABLE email_deliveries ADD COLUMN sender_identity TEXT",
                "ALTER TABLE email_deliveries ADD COLUMN attachment_refs_json TEXT",
                "ALTER TABLE email_deliveries ADD COLUMN snapshot_redaction_json TEXT",
            ] {
                execute_ignore_dup(&tx, stmt).await?;
            }
        }

        // Seed system template instances for all supported fixed templates.
        let system_templates = [
            (
                "quotation_issued",
                "quotation",
                "customer",
                "Quotation Issued",
            ),
            (
                "revised_quotation",
                "quotation",
                "customer",
                "Revised Quotation",
            ),
            ("invoice_issued", "billing", "customer", "Invoice Issued"),
            ("credit_note", "billing", "customer", "Credit Note"),
            (
                "customer_statement",
                "billing",
                "customer",
                "Customer Statement",
            ),
            ("overdue_payment", "billing", "customer", "Overdue Payment"),
            (
                "quote_approval_notification",
                "quotation",
                "portal",
                "Quotation Approval Notification",
            ),
            (
                "quote_rejection_notification",
                "quotation",
                "portal",
                "Quotation Rejection Notification",
            ),
            (
                "quote_changes_notification",
                "quotation",
                "portal",
                "Changes Requested Notification",
            ),
            ("portal_otp", "quotation", "portal", "Portal OTP"),
            (
                "generic_document",
                "general",
                "customer",
                "Generic Document",
            ),
            (
                "notification_draft",
                "general",
                "customer",
                "Notification Draft",
            ),
            ("provider_test", "general", "account", "Provider Test"),
        ];
        for (key, purpose, category, name) in system_templates {
            let affected = tx
                .execute(
                    "INSERT OR IGNORE INTO email_template_instances \
                 (org_id,name,description,purpose,category,system_template_key,is_system,status) \
                 VALUES (0,?, ?, ?, ?, ?, 1, 'active')",
                    [
                        LibsqlValue::Text(name.to_string()),
                        LibsqlValue::Text(format!("System default for {name}")),
                        LibsqlValue::Text(purpose.to_string()),
                        LibsqlValue::Text(category.to_string()),
                        LibsqlValue::Text(key.to_string()),
                    ],
                )
                .await?;
            if affected > 0 {
                let template_id = tx.last_insert_rowid();
                let (subject, preheader, message) =
                    crate::email::renderer::system_template_defaults(
                        crate::email::renderer::EmailTemplateId::parse_key(key)
                            .expect("all seeded template keys must parse"),
                    );
                tx.execute(
                    "INSERT OR IGNORE INTO email_template_versions \
                     (org_id,template_id,version_number,subject,preheader,message,variable_refs_json) \
                     VALUES (0,?,1,?,?,?,?)",
                    [
                        LibsqlValue::Integer(template_id),
                        LibsqlValue::Text(subject),
                        LibsqlValue::Text(preheader),
                        LibsqlValue::Text(message),
                        LibsqlValue::Text("[]".to_string()),
                    ],
                )
                .await?;
                tx.execute(
                    "UPDATE email_template_instances SET current_version_id = ? WHERE id = ?",
                    [
                        LibsqlValue::Integer(tx.last_insert_rowid()),
                        LibsqlValue::Integer(template_id),
                    ],
                )
                .await?;
            }
        }
        for purpose in [
            "quotation",
            "billing",
            "account_security",
            "payroll",
            "general",
        ] {
            tx.execute(
                "INSERT OR IGNORE INTO email_template_defaults \
                 (org_id,purpose,template_id) \
                 SELECT 0, ?, id FROM email_template_instances \
                 WHERE org_id = 0 AND purpose = ? AND is_system = 1 AND status = 'active' \
                 ORDER BY id LIMIT 1",
                [
                    LibsqlValue::Text(purpose.to_string()),
                    LibsqlValue::Text(purpose.to_string()),
                ],
            )
            .await?;
        }

        // Migrate existing Migration 88 organization overrides into organization-owned
        // instances and immutable version records.
        if table_exists(&tx, "email_templates").await? {
            let mut rows = tx
                .query(
                    "SELECT org_id, template_key, category, purpose, subject_template, preheader_template, message_template, COALESCE(version,1) \
                     FROM email_templates WHERE scope_type = 'organization'",
                    (),
                )
                .await?;
            let mut overrides = Vec::new();
            while let Some(row) = rows.next().await? {
                overrides.push((
                    row.get::<i64>(0)?,
                    row.get::<String>(1)?,
                    row.get::<String>(2)?,
                    row.get::<String>(3)?,
                    row.get::<String>(4)?,
                    row.get::<String>(5)?,
                    row.get::<String>(6)?,
                    row.get::<i64>(7)?,
                ));
            }
            drop(rows);
            for (org_id, key, category, purpose, subject, preheader, message, version) in overrides
            {
                let name = key
                    .replace('_', " ")
                    .split_whitespace()
                    .map(|word| {
                        let mut chars = word.chars();
                        match chars.next() {
                            None => String::new(),
                            Some(first) => first.to_uppercase().chain(chars).collect(),
                        }
                    })
                    .collect::<Vec<_>>()
                    .join(" ");
                tx.execute(
                    "INSERT OR IGNORE INTO email_template_instances \
                     (org_id,name,description,purpose,category,system_template_key,is_system,status) \
                     VALUES (?, ?, 'Migrated from Migration 88 override', ?, ?, ?, 0, 'active')",
                    [
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Text(name.clone()),
                        LibsqlValue::Text(purpose.clone()),
                        LibsqlValue::Text(category.clone()),
                        LibsqlValue::Text(key.clone()),
                    ],
                )
                .await?;
                let instance_id = tx
                    .query(
                        "SELECT id FROM email_template_instances WHERE org_id = ? AND name = ?",
                        [LibsqlValue::Integer(org_id), LibsqlValue::Text(name)],
                    )
                    .await?
                    .next()
                    .await?
                    .map(|row| row.get::<i64>(0).unwrap_or(0))
                    .unwrap_or(0);
                if instance_id > 0 {
                    tx.execute(
                        "INSERT OR IGNORE INTO email_template_versions \
                         (org_id,template_id,version_number,subject,preheader,message,variable_refs_json) \
                         VALUES (?, ?, ?, ?, ?, ?, '[]')",
                        [
                            LibsqlValue::Integer(org_id),
                            LibsqlValue::Integer(instance_id),
                            LibsqlValue::Integer(version.max(1)),
                            LibsqlValue::Text(subject),
                            LibsqlValue::Text(preheader),
                            LibsqlValue::Text(message),
                        ],
                    )
                    .await?;
                    let version_id = tx.last_insert_rowid();
                    tx.execute(
                        "UPDATE email_template_instances SET current_version_id = ? WHERE id = ?",
                        [
                            LibsqlValue::Integer(version_id),
                            LibsqlValue::Integer(instance_id),
                        ],
                    )
                    .await?;
                    tx.execute(
                        "INSERT OR IGNORE INTO email_template_defaults \
                         (org_id,purpose,template_id) VALUES (?, ?, ?)",
                        [
                            LibsqlValue::Integer(org_id),
                            LibsqlValue::Text(purpose),
                            LibsqlValue::Integer(instance_id),
                        ],
                    )
                    .await?;
                }
            }
        }

        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (89)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    if !versions.contains(&90) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        if table_exists(&tx, "document_share_links").await? {
            execute_ignore_dup(
                &tx,
                "ALTER TABLE document_share_links ADD COLUMN token_enc TEXT",
            )
            .await?;
        }
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (90)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    if !versions.contains(&91) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute(
            "CREATE TABLE IF NOT EXISTS custom_field_definitions ( \
                id INTEGER PRIMARY KEY AUTOINCREMENT, \
                org_id INTEGER NOT NULL, \
                entity_type TEXT NOT NULL, \
                field_key TEXT NOT NULL, \
                label TEXT NOT NULL, \
                field_type TEXT NOT NULL, \
                required INTEGER NOT NULL DEFAULT 0, \
                options_json TEXT NOT NULL DEFAULT '[]', \
                created_by_user_id INTEGER, \
                created_at TEXT NOT NULL DEFAULT (datetime('now')), \
                UNIQUE (org_id, entity_type, field_key) \
            )",
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_custom_field_defs_org_entity \
             ON custom_field_definitions (org_id, entity_type)",
            (),
        )
        .await?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (91)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    if !versions.contains(&92) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute(
            "CREATE TABLE IF NOT EXISTS quote_response_idempotency ( \
                id INTEGER PRIMARY KEY AUTOINCREMENT, \
                org_id INTEGER NOT NULL, \
                share_link_id INTEGER NOT NULL, \
                idempotency_key TEXT NOT NULL, \
                request_hash TEXT NOT NULL, \
                document_id INTEGER NOT NULL, \
                response_receipt_json TEXT NOT NULL, \
                created_at TEXT NOT NULL DEFAULT (datetime('now')), \
                UNIQUE (org_id, share_link_id, idempotency_key) \
            )",
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_quote_resp_idem_lookup \
             ON quote_response_idempotency (org_id, share_link_id, idempotency_key)",
            (),
        )
        .await?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (92)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 93: business document drafts and idempotent finalization.
    if !versions.contains(&93) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        if table_exists(&tx, "letters").await? {
            execute_ignore_dup(&tx, "ALTER TABLE letters ADD COLUMN request_key TEXT").await?;
            execute_ignore_dup(&tx, "ALTER TABLE letters ADD COLUMN request_hash TEXT").await?;
            tx.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_letters_request_key ON letters(org_id, created_by_user_id, request_key) WHERE request_key IS NOT NULL", ()).await?;
        }
        tx.execute("CREATE TABLE IF NOT EXISTS letter_drafts (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '', document_json TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, created_by INTEGER NOT NULL, finalized_letter_id INTEGER, archived_at TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')), created_at TEXT NOT NULL DEFAULT (datetime('now')))", ()).await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE letter_drafts ADD COLUMN finalized_letter_id INTEGER",
        )
        .await?;
        execute_ignore_dup(&tx, "ALTER TABLE letter_drafts ADD COLUMN archived_at TEXT").await?;
        execute_ignore_dup(&tx, "ALTER TABLE letter_drafts ADD COLUMN request_key TEXT").await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE letter_drafts ADD COLUMN request_hash TEXT",
        )
        .await?;
        tx.execute("CREATE INDEX IF NOT EXISTS idx_letter_drafts_org_updated ON letter_drafts(org_id, updated_at DESC, id DESC)", ()).await?;
        tx.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_letter_drafts_request_key ON letter_drafts(org_id, created_by, request_key) WHERE request_key IS NOT NULL", ()).await?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (93)",
            (),
        )
        .await?;
        tx.commit().await?;
    }

    // Migration 94: additive effective-dated org workforce policies and worker policy intent.
    // Preserves all existing compensation, timesheet, payroll, and snapshot records untouched.
    if !versions.contains(&94) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute(
            r#"CREATE TABLE IF NOT EXISTS org_workforce_policies (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL,
                version_number INTEGER NOT NULL,
                status TEXT NOT NULL DEFAULT 'ACTIVE',
                effective_from TEXT NOT NULL,
                effective_to TEXT,
                work_week_schedule TEXT NOT NULL DEFAULT 'mon_fri',
                week_start_day INTEGER NOT NULL DEFAULT 0,
                work_days_json TEXT NOT NULL DEFAULT '[0,1,2,3,4]',
                standard_hours_per_day REAL NOT NULL DEFAULT 8.0,
                standard_hours_per_week REAL NOT NULL DEFAULT 40.0,
                overtime_calculation_mode TEXT NOT NULL DEFAULT 'daily',
                half_day_hours_threshold REAL NOT NULL DEFAULT 4.0,
                overtime_multiplier REAL NOT NULL DEFAULT 1.5,
                weekend_overtime_multiplier REAL NOT NULL DEFAULT 1.5,
                max_hours_per_day REAL NOT NULL DEFAULT 24.0,
                max_hours_per_week REAL NOT NULL DEFAULT 0.0,
                max_hours_enforcement TEXT NOT NULL DEFAULT 'hard_block',
                allow_rest_day_logging INTEGER NOT NULL DEFAULT 1,
                team_lead_approval INTEGER NOT NULL DEFAULT 0,
                require_timesheet_approval_for_payroll INTEGER NOT NULL DEFAULT 0,
                source TEXT NOT NULL DEFAULT 'owner_update',
                notes TEXT NOT NULL DEFAULT '',
                created_by_user_id INTEGER,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(org_id, version_number)
            )"#,
            (),
        )
        .await?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_org_workforce_policies_lookup \
             ON org_workforce_policies(org_id, status, effective_from, effective_to)",
            (),
        )
        .await?;
        if table_exists(&tx, "employee_compensation").await? {
            for col_sql in [
                "ALTER TABLE employee_compensation ADD COLUMN working_hours_basis TEXT",
                "ALTER TABLE employee_compensation ADD COLUMN overtime_rates_basis TEXT",
                "ALTER TABLE employee_compensation ADD COLUMN policy_reason TEXT",
                "ALTER TABLE employee_compensation ADD COLUMN org_policy_version_id INTEGER",
                "ALTER TABLE employee_compensation ADD COLUMN half_day_hours_threshold REAL",
                "ALTER TABLE employee_compensation ADD COLUMN overtime_calculation_mode TEXT",
                "ALTER TABLE employee_compensation ADD COLUMN weekend_overtime_multiplier REAL",
            ] {
                execute_ignore_dup(&tx, col_sql).await?;
            }
        }
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (94)",
            (),
        )
        .await?;
        tx.commit().await?;
    }
    if !versions.contains(&95) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS compensation_component_settlements (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
                component_id INTEGER NOT NULL REFERENCES compensation_components(id) ON DELETE CASCADE,
                payroll_run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
                payslip_id INTEGER NOT NULL REFERENCES payslips(id) ON DELETE CASCADE,
                employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
                settled_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(org_id, component_id)
            );
            CREATE INDEX IF NOT EXISTS idx_comp_settlements_run
                ON compensation_component_settlements(org_id, payroll_run_id);",
        )
        .await?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (95)",
            (),
        )
        .await?;
        tx.commit().await?;
    }
    if !versions.contains(&96) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS org_schedules (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                work_week_schedule TEXT NOT NULL DEFAULT 'mon_fri',
                week_start_day INTEGER NOT NULL DEFAULT 0,
                work_days_of_week_json TEXT NOT NULL DEFAULT '[0,1,2,3,4]',
                standard_hours_per_day REAL NOT NULL DEFAULT 8.0,
                standard_hours_per_week REAL NOT NULL DEFAULT 40.0,
                overtime_calculation_mode TEXT NOT NULL DEFAULT 'daily',
                half_day_hours_threshold REAL NOT NULL DEFAULT 4.0,
                overtime_multiplier REAL NOT NULL DEFAULT 1.5,
                weekend_overtime_multiplier REAL NOT NULL DEFAULT 1.5,
                allow_rest_day_logging INTEGER NOT NULL DEFAULT 1,
                is_default INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE INDEX IF NOT EXISTS idx_org_schedules_org ON org_schedules(org_id);",
        )
        .await?;
        if table_exists(&tx, "org_workforce_policies").await? {
            execute_ignore_dup(
                &tx,
                "ALTER TABLE org_workforce_policies ADD COLUMN proration_strategy TEXT NOT NULL DEFAULT 'NONE'",
            )
            .await?;
        }
        if table_exists(&tx, "employee_compensation").await? {
            execute_ignore_dup(
                &tx,
                "ALTER TABLE employee_compensation ADD COLUMN schedule_id INTEGER REFERENCES org_schedules(id)",
            )
            .await?;
        }
        if table_exists(&tx, "payroll_runs").await? {
            execute_ignore_dup(
                &tx,
                "ALTER TABLE payroll_runs ADD COLUMN pay_group_id INTEGER REFERENCES pay_groups(id)",
            )
            .await?;
        }
        if table_exists(&tx, "pay_rate_rules").await? {
            execute_ignore_dup(
                &tx,
                "ALTER TABLE pay_rate_rules ADD COLUMN rate_scope TEXT NOT NULL DEFAULT 'BOTH'",
            )
            .await?;
        }
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (96)",
            (),
        )
        .await?;
        tx.commit().await?;
    }
    if !versions.contains(&97) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS payroll_adjustment_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
                adjustment_run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
                parent_run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
                payslip_id INTEGER NOT NULL REFERENCES payslips(id) ON DELETE CASCADE,
                employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
                adjustment_key TEXT NOT NULL,
                item_type TEXT NOT NULL DEFAULT 'RETRO_PAY',
                amount_minor INTEGER NOT NULL DEFAULT 0,
                settled_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(org_id, parent_run_id, employee_id, adjustment_key)
            );
            CREATE INDEX IF NOT EXISTS idx_payroll_adj_run
                ON payroll_adjustment_items(org_id, adjustment_run_id);",
        )
        .await?;
        if table_exists(&tx, "payroll_runs").await? {
            for col_sql in [
                "ALTER TABLE payroll_runs ADD COLUMN run_type TEXT NOT NULL DEFAULT 'REGULAR'",
                "ALTER TABLE payroll_runs ADD COLUMN parent_run_id INTEGER REFERENCES payroll_runs(id)",
                "ALTER TABLE payroll_runs ADD COLUMN adjustment_reason TEXT NOT NULL DEFAULT ''",
            ] {
                execute_ignore_dup(&tx, col_sql).await?;
            }
        }
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (97)",
            (),
        )
        .await?;
        tx.commit().await?;
    }
    if !versions.contains(&98) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS org_schedule_versions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
                schedule_id INTEGER NOT NULL REFERENCES org_schedules(id) ON DELETE CASCADE,
                version_number INTEGER NOT NULL DEFAULT 1,
                status TEXT NOT NULL DEFAULT 'ACTIVE',
                effective_from TEXT NOT NULL,
                effective_to TEXT,
                work_week_schedule TEXT NOT NULL DEFAULT 'mon_fri',
                week_start_day INTEGER NOT NULL DEFAULT 0,
                work_days_of_week_json TEXT NOT NULL DEFAULT '[0,1,2,3,4]',
                standard_hours_per_day REAL NOT NULL DEFAULT 8.0,
                standard_hours_per_week REAL NOT NULL DEFAULT 40.0,
                overtime_calculation_mode TEXT NOT NULL DEFAULT 'daily',
                half_day_hours_threshold REAL NOT NULL DEFAULT 4.0,
                overtime_multiplier REAL NOT NULL DEFAULT 1.5,
                weekend_overtime_multiplier REAL NOT NULL DEFAULT 1.5,
                allow_rest_day_logging INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE INDEX IF NOT EXISTS idx_org_schedule_versions_lookup
                ON org_schedule_versions(org_id, schedule_id, effective_from);",
        )
        .await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE org_schedules ADD COLUMN archived_at TEXT",
        )
        .await?;
        tx.execute_batch(
            "INSERT INTO org_schedule_versions (
                org_id, schedule_id, version_number, status, effective_from, effective_to,
                work_week_schedule, week_start_day, work_days_of_week_json,
                standard_hours_per_day, standard_hours_per_week, overtime_calculation_mode,
                half_day_hours_threshold, overtime_multiplier, weekend_overtime_multiplier,
                allow_rest_day_logging
            )
            SELECT s.org_id, s.id, 1, 'ACTIVE', '1970-01-01', NULL,
                   s.work_week_schedule, s.week_start_day, s.work_days_of_week_json,
                   s.standard_hours_per_day, s.standard_hours_per_week, s.overtime_calculation_mode,
                   s.half_day_hours_threshold, s.overtime_multiplier, s.weekend_overtime_multiplier,
                   s.allow_rest_day_logging
            FROM org_schedules s
            WHERE NOT EXISTS (
                SELECT 1 FROM org_schedule_versions v WHERE v.schedule_id = s.id AND v.org_id = s.org_id
            );",
        )
        .await?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (98)",
            (),
        )
        .await?;
        tx.commit().await?;
    }
    if !versions.contains(&99) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS password_reset_tokens (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                token_hash TEXT NOT NULL UNIQUE,
                expires_at TEXT NOT NULL,
                used_at TEXT,
                requested_ip TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user
                ON password_reset_tokens(user_id, created_at);
            CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_hash
                ON password_reset_tokens(token_hash);",
        )
        .await?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (99)",
            (),
        )
        .await?;
        tx.commit().await?;
    }
    // Reconcile pre-production branches that used versions 95–98 for other migrations.
    // These operations are additive and idempotent; 109 is recorded only after all four complete.
    if !versions.contains(&109) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS compensation_component_settlements (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
                component_id INTEGER NOT NULL REFERENCES compensation_components(id) ON DELETE CASCADE,
                payroll_run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
                payslip_id INTEGER NOT NULL REFERENCES payslips(id) ON DELETE CASCADE,
                employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
                settled_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(org_id, component_id)
            );
            CREATE INDEX IF NOT EXISTS idx_comp_settlements_run
                ON compensation_component_settlements(org_id, payroll_run_id);",
        )
        .await?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (95)",
            (),
        )
        .await?;
        tx.commit().await?;
    }
    if !versions.contains(&109) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS org_schedules (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                work_week_schedule TEXT NOT NULL DEFAULT 'mon_fri',
                week_start_day INTEGER NOT NULL DEFAULT 0,
                work_days_of_week_json TEXT NOT NULL DEFAULT '[0,1,2,3,4]',
                standard_hours_per_day REAL NOT NULL DEFAULT 8.0,
                standard_hours_per_week REAL NOT NULL DEFAULT 40.0,
                overtime_calculation_mode TEXT NOT NULL DEFAULT 'daily',
                half_day_hours_threshold REAL NOT NULL DEFAULT 4.0,
                overtime_multiplier REAL NOT NULL DEFAULT 1.5,
                weekend_overtime_multiplier REAL NOT NULL DEFAULT 1.5,
                allow_rest_day_logging INTEGER NOT NULL DEFAULT 1,
                is_default INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE INDEX IF NOT EXISTS idx_org_schedules_org ON org_schedules(org_id);",
        )
        .await?;
        if table_exists(&tx, "org_workforce_policies").await? {
            execute_ignore_dup(
                &tx,
                "ALTER TABLE org_workforce_policies ADD COLUMN proration_strategy TEXT NOT NULL DEFAULT 'NONE'",
            )
            .await?;
        }
        if table_exists(&tx, "employee_compensation").await? {
            execute_ignore_dup(
                &tx,
                "ALTER TABLE employee_compensation ADD COLUMN schedule_id INTEGER REFERENCES org_schedules(id)",
            )
            .await?;
        }
        if table_exists(&tx, "payroll_runs").await? {
            execute_ignore_dup(
                &tx,
                "ALTER TABLE payroll_runs ADD COLUMN pay_group_id INTEGER REFERENCES pay_groups(id)",
            )
            .await?;
        }
        if table_exists(&tx, "pay_rate_rules").await? {
            execute_ignore_dup(
                &tx,
                "ALTER TABLE pay_rate_rules ADD COLUMN rate_scope TEXT NOT NULL DEFAULT 'BOTH'",
            )
            .await?;
        }
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (96)",
            (),
        )
        .await?;
        tx.commit().await?;
    }
    if !versions.contains(&109) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS payroll_adjustment_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
                adjustment_run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
                parent_run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
                payslip_id INTEGER NOT NULL REFERENCES payslips(id) ON DELETE CASCADE,
                employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
                adjustment_key TEXT NOT NULL,
                item_type TEXT NOT NULL DEFAULT 'RETRO_PAY',
                amount_minor INTEGER NOT NULL DEFAULT 0,
                settled_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(org_id, parent_run_id, employee_id, adjustment_key)
            );
            CREATE INDEX IF NOT EXISTS idx_payroll_adj_run
                ON payroll_adjustment_items(org_id, adjustment_run_id);",
        )
        .await?;
        if table_exists(&tx, "payroll_runs").await? {
            for col_sql in [
                "ALTER TABLE payroll_runs ADD COLUMN run_type TEXT NOT NULL DEFAULT 'REGULAR'",
                "ALTER TABLE payroll_runs ADD COLUMN parent_run_id INTEGER REFERENCES payroll_runs(id)",
                "ALTER TABLE payroll_runs ADD COLUMN adjustment_reason TEXT NOT NULL DEFAULT ''",
            ] {
                execute_ignore_dup(&tx, col_sql).await?;
            }
        }
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (97)",
            (),
        )
        .await?;
        tx.commit().await?;
    }
    if !versions.contains(&109) {
        let tx = conn
            .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
            .await?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS org_schedule_versions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
                schedule_id INTEGER NOT NULL REFERENCES org_schedules(id) ON DELETE CASCADE,
                version_number INTEGER NOT NULL DEFAULT 1,
                status TEXT NOT NULL DEFAULT 'ACTIVE',
                effective_from TEXT NOT NULL,
                effective_to TEXT,
                work_week_schedule TEXT NOT NULL DEFAULT 'mon_fri',
                week_start_day INTEGER NOT NULL DEFAULT 0,
                work_days_of_week_json TEXT NOT NULL DEFAULT '[0,1,2,3,4]',
                standard_hours_per_day REAL NOT NULL DEFAULT 8.0,
                standard_hours_per_week REAL NOT NULL DEFAULT 40.0,
                overtime_calculation_mode TEXT NOT NULL DEFAULT 'daily',
                half_day_hours_threshold REAL NOT NULL DEFAULT 4.0,
                overtime_multiplier REAL NOT NULL DEFAULT 1.5,
                weekend_overtime_multiplier REAL NOT NULL DEFAULT 1.5,
                allow_rest_day_logging INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE INDEX IF NOT EXISTS idx_org_schedule_versions_lookup
                ON org_schedule_versions(org_id, schedule_id, effective_from);",
        )
        .await?;
        execute_ignore_dup(
            &tx,
            "ALTER TABLE org_schedules ADD COLUMN archived_at TEXT",
        )
        .await?;
        tx.execute_batch(
            "INSERT INTO org_schedule_versions (
                org_id, schedule_id, version_number, status, effective_from, effective_to,
                work_week_schedule, week_start_day, work_days_of_week_json,
                standard_hours_per_day, standard_hours_per_week, overtime_calculation_mode,
                half_day_hours_threshold, overtime_multiplier, weekend_overtime_multiplier,
                allow_rest_day_logging
            )
            SELECT s.org_id, s.id, 1, 'ACTIVE', '1970-01-01', NULL,
                   s.work_week_schedule, s.week_start_day, s.work_days_of_week_json,
                   s.standard_hours_per_day, s.standard_hours_per_week, s.overtime_calculation_mode,
                   s.half_day_hours_threshold, s.overtime_multiplier, s.weekend_overtime_multiplier,
                   s.allow_rest_day_logging
            FROM org_schedules s
            WHERE NOT EXISTS (
                SELECT 1 FROM org_schedule_versions v WHERE v.schedule_id = s.id AND v.org_id = s.org_id
            );",
        )
        .await?;
        tx.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (98)",
            (),
        )
        .await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (109)", ()).await?;
        tx.commit().await?;
    }

    // Keep approval history when a quotation draft is edited.
    if !versions.contains(&110) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        execute_ignore_dup(&tx, "ALTER TABLE quote_internal_approvals ADD COLUMN invalidated_at TEXT").await?;
        execute_ignore_dup(&tx, "ALTER TABLE quote_internal_approvals ADD COLUMN invalidated_by_user_id INTEGER").await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (110)", ()).await?;
        tx.commit().await?;
    }

    // A monotonic content revision ties rendered PDFs to the exact saved document.
    if !versions.contains(&111) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        execute_ignore_dup(&tx, "ALTER TABLE documents ADD COLUMN content_revision INTEGER NOT NULL DEFAULT 1").await?;
        tx.execute("CREATE INDEX IF NOT EXISTS idx_documents_org_kind_archive_created ON documents(org_id, kind, archived_at, created_at DESC, id DESC)", ()).await?;
        tx.execute(
            "CREATE TRIGGER IF NOT EXISTS documents_content_revision AFTER UPDATE OF \
             client_id, project_id, contract_id, reference, recipient, client_email, client_address, \
             status, issue_date, due_date, notes, tax_percent, items_json, total, balance_due, meta_json, \
             project, payment_terms, bank_details, pdf_layout, retention_percent, retention_amount, \
             retention_release_date, retention_status, discount_value, discount_is_percent, shipping_charges, \
             adjustment, round_off, currency, subtotal_minor, discount_amount_minor, tax_amount_minor, \
             shipping_charges_minor, adjustment_minor, round_off_minor, total_minor, retention_amount_minor, \
             balance_due_minor, prices_include_tax, tax_summary_json ON documents BEGIN \
             UPDATE documents SET content_revision = content_revision + 1, \
             pdf_reference = CASE WHEN (NEW.kind = 'invoice' AND NEW.status IN ('draft', 'open', 'pending_approval')) \
             OR (NEW.kind = 'quote' AND (NEW.issued_at IS NULL OR trim(NEW.issued_at) = '')) \
             THEN NULL ELSE pdf_reference END WHERE org_id = NEW.org_id AND id = NEW.id; END",
            (),
        ).await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (111)", ()).await?;
        tx.commit().await?;
    }


    // Recurring line prices retain the currency in effect when the schedule was created.
    if !versions.contains(&112) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        execute_ignore_dup(&tx, "ALTER TABLE recurring_schedules ADD COLUMN currency TEXT").await?;
        execute_ignore_dup(&tx, "ALTER TABLE recurring_schedules ADD COLUMN schedule_day INTEGER").await?;
        tx.execute("UPDATE recurring_schedules SET currency = (SELECT currency FROM orgs WHERE orgs.id = recurring_schedules.org_id) WHERE currency IS NULL OR trim(currency) = ''", ()).await?;
        tx.execute("UPDATE recurring_schedules SET schedule_day = CAST(substr(next_run_date, 9, 2) AS INTEGER) WHERE schedule_day IS NULL", ()).await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (112)", ()).await?;
        tx.commit().await?;
    }

    // Draft credit note PDFs are invalidated when their document content changes.
    if !versions.contains(&113) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        tx.execute("CREATE TRIGGER IF NOT EXISTS credit_note_content_invalidates_pdf AFTER UPDATE OF client_id, project_id, contract_id, reference, recipient, client_email, client_address, status, issue_date, due_date, notes, tax_percent, items_json, total, balance_due, meta_json, project, payment_terms, bank_details, pdf_layout, retention_percent, retention_amount, retention_release_date, retention_status, discount_value, discount_is_percent, shipping_charges, adjustment, round_off, currency, subtotal_minor, discount_amount_minor, tax_amount_minor, shipping_charges_minor, adjustment_minor, round_off_minor, total_minor, retention_amount_minor, balance_due_minor, prices_include_tax, tax_summary_json ON documents WHEN NEW.kind = 'credit_note' AND NEW.status IN ('draft', 'open', 'pending_approval') BEGIN UPDATE documents SET pdf_reference = NULL WHERE org_id = NEW.org_id AND id = NEW.id; END", ()).await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (113)", ()).await?;
        tx.commit().await?;
    }

    // Retention release claims are reserved while a draft exists, and closed
    // on void or deletion. History is retained for financial auditability.
    if !versions.contains(&114) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        tx.execute("CREATE TABLE IF NOT EXISTS retention_release_claims (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, source_invoice_id INTEGER NOT NULL, release_invoice_id INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active', 'cancelled')), created_at TEXT NOT NULL DEFAULT (datetime('now')), closed_at TEXT)", ()).await?;
        tx.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_retention_claim_source_active ON retention_release_claims(org_id, source_invoice_id) WHERE state = 'active'", ()).await?;
        tx.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_retention_claim_release_active ON retention_release_claims(org_id, release_invoice_id) WHERE state = 'active'", ()).await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (114)", ()).await?;
        tx.commit().await?;
    }

    // A send claim survives crashes so a reminder cannot be retried blindly.
    if !versions.contains(&115) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        execute_ignore_dup(&tx, "ALTER TABLE notification_drafts ADD COLUMN send_state TEXT").await?;
        execute_ignore_dup(&tx, "ALTER TABLE notification_drafts ADD COLUMN send_attempted_at TEXT").await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (115)", ()).await?;
        tx.commit().await?;
    }

    // Monotonic schedule revisions protect edits and manual generation from stale views.
    if !versions.contains(&116) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        execute_ignore_dup(&tx, "ALTER TABLE recurring_schedules ADD COLUMN revision INTEGER NOT NULL DEFAULT 1").await?;
        tx.execute("CREATE TRIGGER IF NOT EXISTS recurring_schedule_revision AFTER UPDATE OF client_id, project_id, title, frequency, next_run_date, due_days, tax_rate, lines_json, note, active, last_run_at, archived_at, currency, schedule_day ON recurring_schedules BEGIN UPDATE recurring_schedules SET revision = revision + 1 WHERE org_id = NEW.org_id AND id = NEW.id; END", ()).await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (116)", ()).await?;
        tx.commit().await?;
    }

    // A new follow-up cycle can reuse the same date without reusing an old reminder.
    if !versions.contains(&117) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        execute_ignore_dup(&tx, "ALTER TABLE documents ADD COLUMN follow_up_revision INTEGER NOT NULL DEFAULT 0").await?;
        tx.execute("CREATE TRIGGER IF NOT EXISTS document_follow_up_revision AFTER UPDATE OF next_follow_up_at ON documents WHEN NEW.next_follow_up_at IS NOT OLD.next_follow_up_at BEGIN UPDATE documents SET follow_up_revision = follow_up_revision + 1 WHERE org_id = NEW.org_id AND id = NEW.id; END", ()).await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (117)", ()).await?;
        tx.commit().await?;
    }

    // Proforma drafts are snapshots, never receivables or posted invoices.
    if !versions.contains(&118) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        execute_ignore_dup(&tx, "ALTER TABLE orgs ADD COLUMN next_proforma_number INTEGER NOT NULL DEFAULT 1").await?;
        tx.execute("CREATE TABLE IF NOT EXISTS proforma_drafts (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, source_invoice_id INTEGER NOT NULL, client_id INTEGER, reference TEXT NOT NULL, currency TEXT NOT NULL, total_minor INTEGER NOT NULL, source_revision INTEGER NOT NULL, snapshot_json TEXT NOT NULL, created_by_user_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), archived_at TEXT, UNIQUE(org_id, reference))", ()).await?;
        tx.execute("CREATE INDEX IF NOT EXISTS idx_proforma_drafts_source ON proforma_drafts(org_id, source_invoice_id, id DESC)", ()).await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (118)", ()).await?;
        tx.commit().await?;
    }

    // Issued proformas retain a separate immutable PDF and do not post receivables.
    if !versions.contains(&119) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        execute_ignore_dup(&tx, "ALTER TABLE proforma_drafts ADD COLUMN issued_at TEXT").await?;
        execute_ignore_dup(&tx, "ALTER TABLE proforma_drafts ADD COLUMN issued_pdf_storage_key TEXT").await?;
        execute_ignore_dup(&tx, "ALTER TABLE proforma_drafts ADD COLUMN issued_pdf_sha256 TEXT").await?;
        tx.execute("CREATE TABLE IF NOT EXISTS proforma_pdf_uploads (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, proforma_id INTEGER NOT NULL, client_id INTEGER, object_key TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending', 'attached', 'collision')), created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(org_id, object_key))", ()).await?;
        tx.execute("CREATE INDEX IF NOT EXISTS idx_proforma_pdf_uploads_org ON proforma_pdf_uploads(org_id, state, id)", ()).await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (119)", ()).await?;
        tx.commit().await?;
    }

    // A proforma may be linked to its unchanged source draft exactly once.
    if !versions.contains(&120) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        execute_ignore_dup(&tx, "ALTER TABLE proforma_drafts ADD COLUMN converted_invoice_id INTEGER").await?;
        tx.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_proforma_converted_invoice ON proforma_drafts(org_id, converted_invoice_id) WHERE converted_invoice_id IS NOT NULL", ()).await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (120)", ()).await?;
        tx.commit().await?;
    }

    // Reserve each proforma email attempt before contacting an external provider.
    if !versions.contains(&121) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        tx.execute("CREATE TABLE IF NOT EXISTS proforma_email_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, proforma_id INTEGER NOT NULL, created_by_user_id INTEGER NOT NULL, request_key TEXT NOT NULL, request_hash TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending', 'sent', 'uncertain')), created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(org_id, request_key))", ()).await?;
        tx.execute("CREATE INDEX IF NOT EXISTS idx_proforma_email_attempts_record ON proforma_email_attempts(org_id, proforma_id, id DESC)", ()).await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (121)", ()).await?;
        tx.commit().await?;
    }

    // Advance receipts and their invoice applications are separate financial events.
    if !versions.contains(&122) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        tx.execute("CREATE TABLE IF NOT EXISTS customer_credit_receipts (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, client_id INTEGER NOT NULL, currency TEXT NOT NULL, amount_minor INTEGER NOT NULL CHECK(amount_minor > 0), received_date TEXT NOT NULL, method TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', created_by_user_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), reversed_at TEXT, reversed_by_user_id INTEGER)", ()).await?;
        tx.execute("CREATE INDEX IF NOT EXISTS idx_credit_receipts_customer ON customer_credit_receipts(org_id, client_id, currency, id DESC)", ()).await?;
        tx.execute("CREATE TABLE IF NOT EXISTS customer_credit_applications (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, credit_id INTEGER NOT NULL, invoice_id INTEGER NOT NULL, amount_minor INTEGER NOT NULL CHECK(amount_minor > 0), created_by_user_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), reversed_at TEXT, reversed_by_user_id INTEGER)", ()).await?;
        tx.execute("CREATE INDEX IF NOT EXISTS idx_credit_applications_credit ON customer_credit_applications(org_id, credit_id, reversed_at)", ()).await?;
        tx.execute("CREATE INDEX IF NOT EXISTS idx_credit_applications_invoice ON customer_credit_applications(org_id, invoice_id, reversed_at)", ()).await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (122)", ()).await?;
        tx.commit().await?;
    }

    // Debit notes are additional receivables using the invoice engine, linked to an issued invoice.
    if !versions.contains(&123) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        execute_ignore_dup(&tx, "ALTER TABLE orgs ADD COLUMN next_debit_note_number INTEGER NOT NULL DEFAULT 1").await?;
        execute_ignore_dup(&tx, "ALTER TABLE documents ADD COLUMN debit_note_source_id INTEGER").await?;
        tx.execute("CREATE INDEX IF NOT EXISTS idx_debit_note_source ON documents(org_id, debit_note_source_id, id DESC)", ()).await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (123)", ()).await?;
        tx.commit().await?;
    }

    // Preserve the origin of customer credit and record refunds independently.
    if !versions.contains(&124) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        execute_ignore_dup(&tx, "ALTER TABLE customer_credit_receipts ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'cash'").await?;
        execute_ignore_dup(&tx, "ALTER TABLE customer_credit_receipts ADD COLUMN source_document_id INTEGER").await?;
        execute_ignore_dup(&tx, "ALTER TABLE customer_credit_receipts ADD COLUMN legacy_payment_id INTEGER").await?;
        tx.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_credit_note_receipt ON customer_credit_receipts(org_id, source_document_id) WHERE source_kind = 'credit_note' AND source_document_id IS NOT NULL", ()).await?;
        tx.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_credit_legacy_payment ON customer_credit_receipts(org_id, legacy_payment_id) WHERE legacy_payment_id IS NOT NULL", ()).await?;
        tx.execute("CREATE TABLE IF NOT EXISTS customer_credit_refunds (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, credit_id INTEGER NOT NULL, amount_minor INTEGER NOT NULL CHECK(amount_minor > 0), refund_date TEXT NOT NULL, method TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', created_by_user_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), reversed_at TEXT, reversed_by_user_id INTEGER)", ()).await?;
        tx.execute("CREATE INDEX IF NOT EXISTS idx_credit_refunds_credit ON customer_credit_refunds(org_id, credit_id, reversed_at)", ()).await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (124)", ()).await?;
        tx.commit().await?;
    }

    // Keep recurring-worker progress across runs without changing schedule data.
    if !versions.contains(&125) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        tx.execute("CREATE TABLE IF NOT EXISTS recurring_worker_cursor (id INTEGER PRIMARY KEY CHECK(id = 1), last_schedule_id INTEGER NOT NULL DEFAULT 0)", ()).await?;
        tx.execute("INSERT OR IGNORE INTO recurring_worker_cursor (id, last_schedule_id) VALUES (1, 0)", ()).await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (125)", ()).await?;
        tx.commit().await?;
    }

    // Support customer statement history and per-invoice payment aggregation.
    if !versions.contains(&126) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        tx.execute("CREATE INDEX IF NOT EXISTS idx_documents_statement_customer ON documents(org_id, client_id, kind, issue_date DESC, id DESC)", ()).await?;
        tx.execute("CREATE INDEX IF NOT EXISTS idx_invoice_payments_org_invoice ON invoice_payments(org_id, invoice_id)", ()).await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (126)", ()).await?;
        tx.commit().await?;
    }

    // A server-owned draft snapshot lets rendered documents retain company details.
    if !versions.contains(&127) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        execute_ignore_dup(&tx, "ALTER TABLE documents ADD COLUMN company_snapshot_json TEXT").await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (127)", ()).await?;
        tx.commit().await?;
    }

    // Track retained branding objects for the existing organization purge.
    if !versions.contains(&128) {
        let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
        tx.execute("CREATE TABLE IF NOT EXISTS org_branding_objects (org_id INTEGER NOT NULL, object_key TEXT NOT NULL, PRIMARY KEY (org_id, object_key))", ()).await?;
        tx.execute("INSERT OR IGNORE INTO schema_migrations (version) VALUES (128)", ()).await?;
        tx.commit().await?;
    }

    Ok(())
}

fn is_missing_column_or_table(err: &libsql::Error) -> bool {
    let msg = err.to_string().to_lowercase();
    msg.contains("no such column") || msg.contains("no such table")
}

async fn execute_ignore_missing(conn: &Connection, sql: &str) -> Result<(), AppError> {
    if let Err(err) = conn.execute(sql, ()).await
        && !is_missing_column_or_table(&err)
    {
        return Err(AppError::Database(err));
    }
    Ok(())
}

/// Reverses Migration 77 while preserving all pre-existing project and contract rows.
pub async fn migrate_down_77(conn: &Connection) -> Result<(), AppError> {
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;

    for sql in [
        "DROP INDEX IF EXISTS idx_project_documents_lookup",
        "DROP TABLE IF EXISTS project_documents",
        "DROP INDEX IF EXISTS idx_project_budgets_org_proj",
        "DROP TABLE IF EXISTS project_budgets",
        "DROP INDEX IF EXISTS idx_contract_trade_rates_lookup",
        "DROP TABLE IF EXISTS contract_trade_rates",
        "DROP INDEX IF EXISTS idx_projects_org_source_quote",
    ] {
        tx.execute(sql, ()).await?;
    }

    if table_exists(&tx, "contracts").await? {
        for col in [
            "source_quote_id",
            "tax_percent_milli",
            "retention_percent_milli",
            "estimated_value_minor",
            "lpo_cap_minor",
            "authorization_method",
            "authorization_ref",
            "authorized_at",
            "authorized_by_user_id",
            "signed_at",
            "signed_by_user_id",
            "signed_attachment_id",
            "lump_sum_billing_source",
        ] {
            execute_ignore_missing(&tx, &format!("ALTER TABLE contracts DROP COLUMN {col}"))
                .await?;
        }
    }

    if table_exists(&tx, "projects").await? {
        for col in [
            "source_quote_id",
            "currency",
            "scope_text",
            "lpo_reference",
            "authorized_at",
            "authorized_by_user_id",
        ] {
            execute_ignore_missing(&tx, &format!("ALTER TABLE projects DROP COLUMN {col}")).await?;
        }
    }

    tx.execute("DELETE FROM schema_migrations WHERE version = 77", ())
        .await?;
    tx.commit().await?;
    Ok(())
}

/// Reverses Migration 78 while preserving all pre-existing contracts, change orders, and budgets.
pub async fn migrate_down_78(conn: &Connection) -> Result<(), AppError> {
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;

    for sql in [
        "DROP INDEX IF EXISTS idx_project_budget_lines_lookup",
        "DROP TABLE IF EXISTS project_budget_lines",
    ] {
        tx.execute(sql, ()).await?;
    }

    if table_exists(&tx, "contract_change_orders").await? {
        for col in [
            "budget_delta_minor",
            "applied_to_totals",
            "applied_at",
            "reversed_at",
            "reversed_by_user_id",
        ] {
            execute_ignore_missing(
                &tx,
                &format!("ALTER TABLE contract_change_orders DROP COLUMN {col}"),
            )
            .await?;
        }
    }

    tx.execute("DELETE FROM schema_migrations WHERE version = 78", ())
        .await?;
    tx.commit().await?;
    Ok(())
}

/// Reverses Migration 79 while preserving pre-existing projects, contracts, and timesheets.
pub async fn migrate_down_79(conn: &Connection) -> Result<(), AppError> {
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;

    for sql in [
        "DROP INDEX IF EXISTS idx_proj_assign_org_proj",
        "DROP INDEX IF EXISTS idx_proj_assign_org_emp",
        "DROP TABLE IF EXISTS project_assignments",
    ] {
        tx.execute(sql, ()).await?;
    }

    if table_exists(&tx, "contracts").await? {
        for col in [
            "bill_unworked_public_holidays",
            "bill_worked_holiday_premium",
        ] {
            execute_ignore_missing(&tx, &format!("ALTER TABLE contracts DROP COLUMN {col}"))
                .await?;
        }
    }

    if table_exists(&tx, "timesheets").await? {
        for col in [
            "trade",
            "assignment_id",
            "is_holiday",
            "day_status",
            "total_hours_milli",
            "regular_hours_milli",
            "overtime_hours_milli",
            "minimum_hours_applied_milli",
            "billing_holiday_rate_minor",
            "cost_holiday_rate_minor",
            "client_signed_at",
            "client_signed_by",
            "client_signed_recorded_by_user_id",
            "client_signature_attachment_id",
            "signature_waived_at",
            "signature_waived_by_user_id",
            "signature_waiver_reason",
            "rate_snapshot_json",
        ] {
            execute_ignore_missing(&tx, &format!("ALTER TABLE timesheets DROP COLUMN {col}"))
                .await?;
        }
    }

    tx.execute("DELETE FROM schema_migrations WHERE version = 79", ())
        .await?;
    tx.commit().await?;
    Ok(())
}

/// Reverses Migration 80 while preserving all pre-existing project, expense, and timesheet rows.
pub async fn migrate_down_80(conn: &Connection) -> Result<(), AppError> {
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;

    for sql in [
        "DROP INDEX IF EXISTS idx_project_expenses_proj_arch",
        "DROP INDEX IF EXISTS idx_project_expenses_source_ts",
        "DROP INDEX IF EXISTS idx_project_expenses_source_pr",
        "DROP INDEX IF EXISTS idx_expenses_org_proj_status",
        "DROP INDEX IF EXISTS idx_expenses_source_ts",
        "DROP INDEX IF EXISTS idx_expenses_source_pr",
        "DROP INDEX IF EXISTS idx_timesheets_org_proj_status",
    ] {
        tx.execute(sql, ()).await?;
    }

    for tbl in ["project_expenses", "expenses"] {
        if table_exists(&tx, tbl).await? {
            for col in ["source_timesheet_id", "source_payroll_run_id"] {
                execute_ignore_missing(&tx, &format!("ALTER TABLE {tbl} DROP COLUMN {col}"))
                    .await?;
            }
        }
    }

    tx.execute("DELETE FROM schema_migrations WHERE version = 80", ())
        .await?;
    tx.commit().await?;
    Ok(())
}

/// Reverses Migration 81 while preserving all pre-existing auth_sessions rows.
pub async fn migrate_down_81(conn: &Connection) -> Result<(), AppError> {
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;

    for sql in [
        "DROP INDEX IF EXISTS idx_auth_sessions_family",
        "DROP INDEX IF EXISTS idx_auth_sessions_token_hash",
        "DROP INDEX IF EXISTS idx_auth_sessions_expires",
    ] {
        tx.execute(sql, ()).await?;
    }

    if table_exists(&tx, "auth_sessions").await? {
        for col in [
            "family_id",
            "replaced_by",
            "family_expires_at",
            "last_used_at",
            "revocation_reason",
        ] {
            execute_ignore_missing(&tx, &format!("ALTER TABLE auth_sessions DROP COLUMN {col}"))
                .await?;
        }
    }

    tx.execute("DELETE FROM schema_migrations WHERE version = 81", ())
        .await?;
    tx.commit().await?;
    Ok(())
}
