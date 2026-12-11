use chrono::{Duration, NaiveDate, Utc};
use libsql::{Builder, Connection};
use serde_json::Value as JsonValue;
use std::path::PathBuf;

use rust_api::migrations::{CURRENT_MODULE_IDS, RETAIL_MODULE_IDS, migrate};
use rust_api::worker::{
    DEFAULT_BUDGET_THRESHOLDS, DEFAULT_OVERDUE_THRESHOLDS, acquire_lease, default_heartbeat_path,
    detect_budget_thresholds, detect_overdue_invoices, detect_retention_due, expire_stale_drafts,
    format_minor, holder_id, purge_expired_orgs, release_lease, run_consumer, run_once,
    touch_heartbeat,
};

async fn create_memory_db() -> Connection {
    let db = Builder::new_local(":memory:").build().await.unwrap();
    db.connect().unwrap()
}

// ---------------------------------------------------------------------- 1. Migrations Tests
#[tokio::test]
async fn test_schema_migrations_runner_and_idempotence() {
    let conn = create_memory_db().await;

    // First migration run on an empty database
    migrate(&conn)
        .await
        .expect("Initial migration must succeed");

    let mut rows = conn
        .query("SELECT COUNT(*) FROM schema_migrations", ())
        .await
        .unwrap();
    let count: i64 = rows
        .next()
        .await
        .unwrap()
        .unwrap()
        .get_value(0)
        .unwrap()
        .as_integer()
        .copied()
        .unwrap();
    assert_eq!(count, 60, "All 60 schema migrations must be applied");

    // Second run must be completely idempotent (no errors, no duplicates)
    migrate(&conn)
        .await
        .expect("Subsequent migration run must be idempotent");

    let mut rows2 = conn
        .query("SELECT COUNT(*) FROM schema_migrations", ())
        .await
        .unwrap();
    let count2: i64 = rows2
        .next()
        .await
        .unwrap()
        .unwrap()
        .get_value(0)
        .unwrap()
        .as_integer()
        .copied()
        .unwrap();
    assert_eq!(count2, 60, "Migration count remains 60");

    // Verify key tables exist
    let tables = [
        "users",
        "orgs",
        "org_modules",
        "events",
        "notification_drafts",
        "event_consumers",
        "worker_leases",
        "documents",
        "document_import_jobs",
        "price_lists",
        "price_list_items",
        "account_entries",
        "items",
        "day_closes",
        "document_templates",
        "email_deliveries",
        "document_follow_ups",
        "document_share_links",
        "quote_responses",
        "payment_allocations",
        "online_payment_sessions",
    ];

    for table in tables {
        let q = format!("SELECT 1 FROM {} LIMIT 1", table);
        let res = conn.query(&q, ()).await;
        assert!(res.is_ok(), "Table {} should exist and be queryable", table);
    }
}

#[tokio::test]
async fn test_migration_backfill_for_pre_existing_org() {
    let conn = create_memory_db().await;

    // Simulate pre-existing database before migration 9 by running migration 1 manually
    conn.execute(
        r#"CREATE TABLE users (
            id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
            email TEXT, display_name TEXT NOT NULL DEFAULT '', password_hash TEXT NOT NULL,
            is_super_admin INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active',
            token_version INTEGER NOT NULL DEFAULT 1,
            default_org_id INTEGER, last_login_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        r#"CREATE TABLE orgs (
            id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
            tagline TEXT, industry TEXT, address TEXT, phone TEXT, email TEXT, website TEXT, tax_id TEXT,
            registration_number TEXT, founded_year TEXT, company_size TEXT, logo_url TEXT,
            bank_details TEXT NOT NULL DEFAULT '', currency TEXT NOT NULL DEFAULT 'USD', status TEXT NOT NULL DEFAULT 'active',
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )"#,
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency) VALUES (1, 'legacy-co', 'Legacy Co', 'INR')",
        (),
    )
    .await
    .unwrap();

    // Now run full migrations
    migrate(&conn).await.unwrap();

    // Verify migration 9 backfilled business_type, plan_id, meta_json
    let mut rows = conn
        .query(
            "SELECT business_type, plan_id, meta_json FROM orgs WHERE id = 1",
            (),
        )
        .await
        .unwrap();
    let row = rows.next().await.unwrap().unwrap();
    let b_type = row
        .get_value(0)
        .unwrap()
        .as_text()
        .map(|s| s.to_string())
        .unwrap();
    let plan = row
        .get_value(1)
        .unwrap()
        .as_text()
        .map(|s| s.to_string())
        .unwrap();
    let meta = row
        .get_value(2)
        .unwrap()
        .as_text()
        .map(|s| s.to_string())
        .unwrap();

    assert_eq!(b_type, "custom");
    assert_eq!(plan, "trial");
    assert_eq!(meta, "{}");

    // Verify module backfills
    let mut mod_rows = conn
        .query(
            "SELECT module_id, enabled FROM org_modules WHERE org_id = 1",
            (),
        )
        .await
        .unwrap();
    let mut modules = std::collections::HashMap::new();
    while let Some(r) = mod_rows.next().await.unwrap() {
        let m = r.get_value(0).unwrap().as_text().unwrap().to_string();
        let e = r.get_value(1).unwrap().as_integer().copied().unwrap();
        modules.insert(m, e);
    }

    assert_eq!(modules.len(), CURRENT_MODULE_IDS.len());
    for m in CURRENT_MODULE_IDS {
        if RETAIL_MODULE_IDS.contains(&m) {
            assert_eq!(modules.get(m).copied(), Some(0));
        } else {
            assert_eq!(modules.get(m).copied(), Some(1));
        }
    }
}

// ---------------------------------------------------------------------- 2. Worker Leases Tests
#[tokio::test]
async fn test_worker_leases_lifecycle() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();

    let now = Utc::now();

    // 1. Holder "worker-A" acquires lease
    let acquired = acquire_lease(&conn, "worker-A", now, 600).await.unwrap();
    assert!(acquired, "Worker-A should successfully acquire the lease");

    // 2. Holder "worker-B" tries while lease is active
    let blocked = acquire_lease(&conn, "worker-B", now + Duration::seconds(10), 600)
        .await
        .unwrap();
    assert!(!blocked, "Worker-B must be rejected while lease is held");

    // 3. Holder "worker-A" renews its own lease
    let renewed = acquire_lease(&conn, "worker-A", now + Duration::seconds(20), 600)
        .await
        .unwrap();
    assert!(renewed, "Worker-A should renew its active lease");

    // 4. Non-holder "worker-B" attempts to release lease (should have no effect)
    release_lease(&conn, "worker-B").await.unwrap();
    let still_blocked = acquire_lease(&conn, "worker-B", now + Duration::seconds(30), 600)
        .await
        .unwrap();
    assert!(!still_blocked, "Worker-B still cannot acquire");

    // 5. Worker-A releases lease
    release_lease(&conn, "worker-A").await.unwrap();

    // 6. Worker-B can now acquire lease immediately
    let acquired_b = acquire_lease(&conn, "worker-B", now + Duration::seconds(40), 600)
        .await
        .unwrap();
    assert!(acquired_b, "Worker-B acquires the released lease");

    // 7. Expired lease takeover test
    let expired_now = now + Duration::seconds(1000);
    let taken_over = acquire_lease(&conn, "worker-C", expired_now, 600)
        .await
        .unwrap();
    assert!(taken_over, "Worker-C can take over an expired lease");
}

// ---------------------------------------------------------------------- 3. Detectors Tests
#[tokio::test]
async fn test_detect_overdue_invoices() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();

    // Setup active org with enabled invoices module
    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, currency) VALUES (1, 'org-1', 'Org 1', 'active', 'USD')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (1, 'invoices', 1)",
        (),
    )
    .await
    .unwrap();

    let today = NaiveDate::from_ymd_opt(2026, 3, 15).unwrap();

    // Insert 3 documents:
    // 1: 1 day overdue (due 2026-03-14)
    // 2: 7 days overdue (due 2026-03-08)
    // 3: 0 days overdue (due 2026-03-15) - not reached threshold
    conn.execute(
        "INSERT INTO documents (id, org_id, kind, reference, status, due_date, balance_due_minor, currency) \
         VALUES (101, 1, 'invoice', 'INV-101', 'approved', '2026-03-14', 50000, 'USD')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO documents (id, org_id, kind, reference, status, due_date, balance_due_minor, currency) \
         VALUES (102, 1, 'invoice', 'INV-102', 'approved', '2026-03-08', 75000, 'USD')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO documents (id, org_id, kind, reference, status, due_date, balance_due_minor, currency) \
         VALUES (103, 1, 'invoice', 'INV-103', 'approved', '2026-03-15', 30000, 'USD')",
        (),
    )
    .await
    .unwrap();

    // Run detector with thresholds [1, 7, 14, 30]
    let detected = detect_overdue_invoices(&conn, today, &DEFAULT_OVERDUE_THRESHOLDS)
        .await
        .unwrap();
    assert_eq!(detected, 2, "INV-101 and INV-102 should be detected");

    // Verify events were emitted in `events`
    let mut rows = conn
        .query(
            "SELECT entity_id, idempotency_key, payload_json FROM events WHERE event_type = 'invoice.overdue' ORDER BY entity_id",
            (),
        )
        .await
        .unwrap();

    let row1 = rows.next().await.unwrap().unwrap();
    assert_eq!(row1.get_value(0).unwrap().as_integer().copied(), Some(101));
    assert_eq!(
        row1.get_value(1).unwrap().as_text().unwrap(),
        "invoice.overdue:101:1"
    );
    let payload1: JsonValue =
        serde_json::from_str(row1.get_value(2).unwrap().as_text().unwrap()).unwrap();
    assert_eq!(payload1["days_overdue"], 1);
    assert_eq!(payload1["threshold_days"], 1);

    let row2 = rows.next().await.unwrap().unwrap();
    assert_eq!(row2.get_value(0).unwrap().as_integer().copied(), Some(102));
    assert_eq!(
        row2.get_value(1).unwrap().as_text().unwrap(),
        "invoice.overdue:102:7"
    );
    let payload2: JsonValue =
        serde_json::from_str(row2.get_value(2).unwrap().as_text().unwrap()).unwrap();
    assert_eq!(payload2["days_overdue"], 7);
    assert_eq!(payload2["threshold_days"], 7);

    // Re-running detector must not emit duplicates for same thresholds
    let detected_dup = detect_overdue_invoices(&conn, today, &DEFAULT_OVERDUE_THRESHOLDS)
        .await
        .unwrap();
    assert_eq!(detected_dup, 0, "No duplicate events should be emitted");
}

#[tokio::test]
async fn test_detect_retention_due() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, currency) VALUES (1, 'org-ret', 'Retention Org', 'active', 'USD')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (1, 'invoices', 1)",
        (),
    )
    .await
    .unwrap();

    let today = NaiveDate::from_ymd_opt(2026, 3, 20).unwrap();

    // Document 201: retention due today, held, with amount
    conn.execute(
        "INSERT INTO documents (id, org_id, kind, reference, status, retention_status, retention_release_date, retention_amount_minor, currency) \
         VALUES (201, 1, 'invoice', 'INV-RET-1', 'approved', 'held', '2026-03-20', 12500, 'USD')",
        (),
    )
    .await
    .unwrap();

    // Document 202: retention due in future (2026-03-25)
    conn.execute(
        "INSERT INTO documents (id, org_id, kind, reference, status, retention_status, retention_release_date, retention_amount_minor, currency) \
         VALUES (202, 1, 'invoice', 'INV-RET-2', 'approved', 'held', '2026-03-25', 10000, 'USD')",
        (),
    )
    .await
    .unwrap();

    let detected = detect_retention_due(&conn, today).await.unwrap();
    assert_eq!(detected, 1, "Only INV-RET-1 is due today or earlier");

    let mut rows = conn
        .query(
            "SELECT entity_id, idempotency_key FROM events WHERE event_type = 'retention.due'",
            (),
        )
        .await
        .unwrap();
    let row = rows.next().await.unwrap().unwrap();
    assert_eq!(row.get_value(0).unwrap().as_integer().copied(), Some(201));
    assert_eq!(
        row.get_value(1).unwrap().as_text().unwrap(),
        "retention.due:201"
    );

    // Idempotent
    let dup = detect_retention_due(&conn, today).await.unwrap();
    assert_eq!(dup, 0);
}

#[tokio::test]
async fn test_detect_budget_thresholds() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, currency) VALUES (1, 'org-bgt', 'Budget Org', 'active', 'USD')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (1, 'projects', 1)",
        (),
    )
    .await
    .unwrap();

    // Project 301: contract value 100,000 minor ($1,000)
    conn.execute(
        "INSERT INTO projects (id, org_id, name, status, start_date, contract_value_minor) \
         VALUES (301, 1, 'Tower Construction', 'Active', '2026-01-01', 100000)",
        (),
    )
    .await
    .unwrap();

    // Add expense of 85,000 minor (85% spent -> crosses 80% threshold)
    conn.execute(
        "INSERT INTO project_expenses (id, project_id, amount_minor, type, date_logged) \
         VALUES (1, 301, 85000, 'Materials', '2026-03-10')",
        (),
    )
    .await
    .unwrap();

    let count = detect_budget_thresholds(&conn, &DEFAULT_BUDGET_THRESHOLDS)
        .await
        .unwrap();
    assert_eq!(count, 1, "Project 301 crossed 80% threshold");

    let mut rows = conn
        .query(
            "SELECT entity_id, idempotency_key, payload_json FROM events WHERE event_type = 'budget.threshold_crossed'",
            (),
        )
        .await
        .unwrap();
    let row = rows.next().await.unwrap().unwrap();
    assert_eq!(row.get_value(0).unwrap().as_integer().copied(), Some(301));
    assert_eq!(
        row.get_value(1).unwrap().as_text().unwrap(),
        "budget.threshold_crossed:301:80"
    );

    let dup = detect_budget_thresholds(&conn, &DEFAULT_BUDGET_THRESHOLDS)
        .await
        .unwrap();
    assert_eq!(dup, 0);
}

// ---------------------------------------------------------------------- 4. Consumer & Drafts
#[tokio::test]
async fn test_event_consumer_and_draft_generation() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, currency) VALUES (1, 'org-consumer', 'Consumer Org', 'active', 'USD')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (1, 'invoices', 1)",
        (),
    )
    .await
    .unwrap();

    // Document and overdue event
    conn.execute(
        "INSERT INTO documents (id, org_id, kind, reference, status, due_date, balance_due_minor, currency, recipient, client_email) \
         VALUES (401, 1, 'invoice', 'INV-401', 'approved', '2026-03-01', 60000, 'USD', 'Client Corp', 'billing@clientcorp.com')",
        (),
    )
    .await
    .unwrap();

    let today = NaiveDate::from_ymd_opt(2026, 3, 15).unwrap();
    detect_overdue_invoices(&conn, today, &DEFAULT_OVERDUE_THRESHOLDS)
        .await
        .unwrap();

    // Run event consumer
    let drafts_created = run_consumer(&conn, 50).await.unwrap();
    assert_eq!(drafts_created, 1, "Should create 1 notification draft");

    // Check notification draft in table
    let mut draft_rows = conn
        .query(
            "SELECT org_id, channel, recipient, title, status, entity_id FROM notification_drafts WHERE entity_id = 401",
            (),
        )
        .await
        .unwrap();
    let draft = draft_rows.next().await.unwrap().unwrap();
    assert_eq!(draft.get_value(0).unwrap().as_integer().copied(), Some(1));
    assert_eq!(draft.get_value(1).unwrap().as_text().unwrap(), "email");
    assert_eq!(
        draft.get_value(2).unwrap().as_text().unwrap(),
        "billing@clientcorp.com"
    );
    let title = draft
        .get_value(3)
        .unwrap()
        .as_text()
        .map(|s| s.to_string())
        .unwrap();
    assert!(title.contains("INV-401"));
    assert_eq!(draft.get_value(4).unwrap().as_text().unwrap(), "pending");

    // Verify event consumer advanced its cursor
    let mut cursor_rows = conn
        .query(
            "SELECT last_event_id FROM event_consumers WHERE consumer = 'notification_drafts'",
            (),
        )
        .await
        .unwrap();
    let cursor = cursor_rows.next().await.unwrap().unwrap();
    let last_id = cursor.get_value(0).unwrap().as_integer().copied().unwrap();
    assert!(last_id > 0);

    // Subsequent consumer run should process 0 new drafts
    let drafts_created_2 = run_consumer(&conn, 50).await.unwrap();
    assert_eq!(drafts_created_2, 0);
}

// ---------------------------------------------------------------------- 5. Draft Expiration
#[tokio::test]
async fn test_expire_stale_drafts() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, currency) VALUES (1, 'org-exp', 'Exp Org', 'active', 'USD')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO documents (id, org_id, kind, reference, status, due_date, balance_due_minor, currency) \
         VALUES (501, 1, 'invoice', 'INV-501', 'approved', '2026-03-01', 50000, 'USD')",
        (),
    )
    .await
    .unwrap();

    // Create a pending draft for this invoice
    conn.execute(
        "INSERT INTO notification_drafts (id, org_id, kind, channel, recipient, title, body, status, entity_type, entity_id, dedupe_key, created_at) \
         VALUES (1, 1, 'invoice_reminder', 'email', 'cust@example.com', 'Overdue INV-501', 'body', 'pending', 'documents', 501, 'draft-key-1', datetime('now'))",
        (),
    )
    .await
    .unwrap();

    // Mark invoice as paid
    conn.execute(
        "UPDATE documents SET status = 'paid', balance_due_minor = 0 WHERE id = 501",
        (),
    )
    .await
    .unwrap();

    // Expire drafts
    let expired_count = expire_stale_drafts(&conn, Utc::now()).await.unwrap();
    assert_eq!(expired_count, 1, "Pending draft should be expired");

    let mut rows = conn
        .query("SELECT status FROM notification_drafts WHERE id = 1", ())
        .await
        .unwrap();
    let status = rows
        .next()
        .await
        .unwrap()
        .unwrap()
        .get_value(0)
        .unwrap()
        .as_text()
        .unwrap()
        .to_string();
    assert_eq!(status, "expired");
}

// ---------------------------------------------------------------------- 6. Tenant Purge
#[tokio::test]
async fn test_purge_expired_orgs() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();

    // Org 1: active (should not be purged)
    conn.execute(
        "INSERT INTO orgs (id, slug, name, status) VALUES (1, 'active-org', 'Active Org', 'active')",
        (),
    )
    .await
    .unwrap();

    // Org 2: deleted 40 days ago (older than 30 days -> should be purged)
    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, deletion_requested_at) VALUES (2, 'deleted-old', 'Deleted Old Org', 'pending_deletion', datetime('now', '-40 days'))",
        (),
    )
    .await
    .unwrap();

    // Org 3: deleted 5 days ago (should not be purged yet)
    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, deletion_requested_at) VALUES (3, 'deleted-recent', 'Deleted Recent Org', 'pending_deletion', datetime('now', '-5 days'))",
        (),
    )
    .await
    .unwrap();

    // Insert child record for org 2
    conn.execute(
        "INSERT INTO clients (id, org_id, name) VALUES (20, 2, 'Purged Client')",
        (),
    )
    .await
    .unwrap();

    let purged = purge_expired_orgs(&conn, Utc::now(), 30).await.unwrap();
    assert_eq!(purged, 1, "Only org 2 should be purged");

    let mut rows = conn
        .query("SELECT id FROM orgs ORDER BY id", ())
        .await
        .unwrap();
    let mut remaining = Vec::new();
    while let Some(r) = rows.next().await.unwrap() {
        remaining.push(r.get_value(0).unwrap().as_integer().copied().unwrap());
    }
    assert_eq!(remaining, vec![1, 3]);

    // Verify child record was removed
    let mut client_rows = conn
        .query("SELECT COUNT(*) FROM clients WHERE org_id = 2", ())
        .await
        .unwrap();
    let client_count: i64 = client_rows
        .next()
        .await
        .unwrap()
        .unwrap()
        .get_value(0)
        .unwrap()
        .as_integer()
        .copied()
        .unwrap();
    assert_eq!(client_count, 0);

    // Pending deletion list must parse SQLite datetime('now') and compute non-null purge_after
    conn.execute(
        "INSERT INTO users (id, username, email, password_hash) VALUES (99, 'tenant_owner', 'owner@tenant.test', 'hash')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (3, 99, 'owner')",
        (),
    )
    .await
    .unwrap();
    let pending = rust_api::db::tenant::list_pending_deletion(&conn, 99, false, 30)
        .await
        .unwrap();
    assert_eq!(pending.len(), 1);
    assert!(pending[0]["purge_after"].is_string());

    // Project child tables + idempotency_keys must also purge when RFC3339 timestamp is expired
    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, deletion_requested_at) VALUES (4, 'rfc-old', 'RFC Old', 'pending_deletion', '2020-01-01T00:00:00Z')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO projects (id, org_id, name, start_date) VALUES (40, 4, 'Purge Project', '2020-01-01')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO project_milestones (project_id, title, amount) VALUES (40, 'M1', 1000)",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO idempotency_keys (org_id, principal, idem_key, method, path, request_hash) VALUES (4, 'u1', 'k1', 'POST', '/test', 'h1')",
        (),
    )
    .await
    .unwrap();

    let purged_rfc = purge_expired_orgs(&conn, Utc::now(), 30).await.unwrap();
    assert_eq!(purged_rfc, 1);

    let mut ms_rows = conn
        .query(
            "SELECT COUNT(*) FROM project_milestones WHERE project_id = 40",
            (),
        )
        .await
        .unwrap();
    assert_eq!(
        ms_rows
            .next()
            .await
            .unwrap()
            .unwrap()
            .get_value(0)
            .unwrap()
            .as_integer()
            .copied()
            .unwrap(),
        0
    );
    let mut idem_rows = conn
        .query("SELECT COUNT(*) FROM idempotency_keys WHERE org_id = 4", ())
        .await
        .unwrap();
    assert_eq!(
        idem_rows
            .next()
            .await
            .unwrap()
            .unwrap()
            .get_value(0)
            .unwrap()
            .as_integer()
            .copied()
            .unwrap(),
        0
    );
}

// ---------------------------------------------------------------------- 7. Single Pass Runner
#[tokio::test]
async fn test_worker_run_once() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();

    let holder = "test-worker-pass";
    let now = Utc::now();

    let summary = run_once(&conn, holder, now, 600).await.unwrap();
    assert_eq!(summary["leased"], true);
    assert_eq!(summary["overdue"], 0);
    assert_eq!(summary["retention_due"], 0);
    assert_eq!(summary["budget"], 0);
    assert_eq!(summary["drafts_created"], 0);
    assert_eq!(summary["drafts_expired"], 0);
    assert_eq!(summary["orgs_purged"], 0);

    // Second worker attempting concurrently gets leased: false
    let summary_blocked = run_once(&conn, "second-worker", now, 600).await.unwrap();
    assert_eq!(summary_blocked["leased"], false);
}

// ---------------------------------------------------------------------- 8. Utilities
#[test]
fn test_worker_utilities() {
    assert_eq!(format_minor(12500, Some("USD")), "USD 125.00");
    assert_eq!(format_minor(50, Some("EUR")), "EUR 0.50");
    assert_eq!(format_minor(100000, None), "USD 1000.00");

    let hid = holder_id();
    assert!(hid.contains(':'), "Holder ID must contain ':' (host:pid)");

    let tmp_heartbeat = PathBuf::from("/tmp/test-rook-worker-heartbeat");
    let touch_res = touch_heartbeat(Some(&tmp_heartbeat));
    assert!(touch_res.is_ok());
    assert!(tmp_heartbeat.exists());
    let _ = std::fs::remove_file(tmp_heartbeat);

    let default_hb = default_heartbeat_path();
    assert!(!default_hb.as_os_str().is_empty());
}

#[tokio::test]
async fn test_reminder_worker_skips_missing_email_and_deduplicates_pending_reminders() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, currency) VALUES (1, 'org-rem', 'Reminder Org', 'active', 'AED')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (1, 'invoices', 1)",
        (),
    )
    .await
    .unwrap();

    // Invoice 601 has no email; Invoice 602 has a valid email
    conn.execute(
        "INSERT INTO documents (id, org_id, kind, reference, status, due_date, balance_due_minor, currency, recipient, client_email) \
         VALUES (601, 1, 'invoice', 'INV-601', 'approved', '2026-03-01', 50000, 'AED', 'No Email Client', ''), \
                (602, 1, 'invoice', 'INV-602', 'approved', '2026-03-01', 75000, 'AED', 'Email Client', 'pay@example.com')",
        (),
    )
    .await
    .unwrap();

    let day7 = NaiveDate::from_ymd_opt(2026, 3, 8).unwrap();
    detect_overdue_invoices(&conn, day7, &DEFAULT_OVERDUE_THRESHOLDS)
        .await
        .unwrap();
    let created_first = run_consumer(&conn, 50).await.unwrap();
    assert_eq!(
        created_first, 1,
        "Only INV-602 should queue an email reminder"
    );

    // Cross the next threshold while first draft is still pending -> should not duplicate
    let day15 = NaiveDate::from_ymd_opt(2026, 3, 16).unwrap();
    detect_overdue_invoices(&conn, day15, &DEFAULT_OVERDUE_THRESHOLDS)
        .await
        .unwrap();
    let created_second = run_consumer(&conn, 50).await.unwrap();
    assert_eq!(
        created_second, 0,
        "Pending reminder should not be duplicated"
    );

    let mut rows = conn
        .query("SELECT COUNT(*) FROM notification_drafts WHERE org_id = 1 AND kind = 'invoice_reminder'", ())
        .await
        .unwrap();
    let cnt = rows
        .next()
        .await
        .unwrap()
        .unwrap()
        .get_value(0)
        .unwrap()
        .as_integer()
        .copied()
        .unwrap();
    assert_eq!(cnt, 1);
}
