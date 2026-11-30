use libsql::Builder;
use rust_api::auth::OrgContext;
use rust_api::db::organizations::resolve_module_selection;
use rust_api::migrations::migrate;
use rust_api::modules::{
    CANONICAL_MODULE_IDS, module_dependencies, normalize_module_id, preset_modules,
};
use std::collections::{HashMap, HashSet};

#[test]
fn canonical_registry_has_19_unique_modules_and_valid_presets() {
    assert_eq!(CANONICAL_MODULE_IDS.len(), 19);
    let set: HashSet<&str> = CANONICAL_MODULE_IDS.iter().copied().collect();
    assert_eq!(set.len(), 19);
    assert!(set.contains("timesheets"));
    assert!(set.contains("payroll"));
    assert!(set.contains("payment_applications"));
    assert!(!set.contains("payment-applications"));
    assert_eq!(
        normalize_module_id("payment-applications"),
        "payment_applications"
    );

    assert_eq!(
        preset_modules("retail"),
        &[
            "dashboard",
            "clients",
            "invoices",
            "payments",
            "team",
            "price_book",
            "customer_accounts",
            "sales",
            "suppliers",
        ]
    );
    assert!(preset_modules("subcontractor").contains(&"payment_applications"));
    assert_eq!(preset_modules("custom"), &CANONICAL_MODULE_IDS);
    assert_eq!(
        OrgContext::preset_modules("subcontractor"),
        preset_modules("subcontractor")
    );

    // All preset module sets satisfy dependency rules
    for btype in [
        "subcontractor",
        "agency",
        "professional",
        "retail",
        "custom",
    ] {
        let req: Vec<String> = preset_modules(btype)
            .iter()
            .map(|s| s.to_string())
            .collect();
        resolve_module_selection(&req, "trial").expect("preset satisfies dependencies");
    }

    // Dependency checks
    assert_eq!(module_dependencies("timesheets"), &["employees"]);
    assert_eq!(module_dependencies("payroll"), &["employees"]);
    assert_eq!(
        module_dependencies("payment_applications"),
        &["projects", "invoices"]
    );
    assert!(resolve_module_selection(&["payment_applications".into()], "trial").is_err());
    assert!(resolve_module_selection(&["timesheets".into()], "trial").is_err());
    assert!(resolve_module_selection(&["payroll".into()], "trial").is_err());
    assert!(
        resolve_module_selection(
            &[
                "payment-applications".into(),
                "projects".into(),
                "invoices".into()
            ],
            "trial"
        )
        .is_ok()
    );
}

async fn setup_pre_v44_db() -> (libsql::Database, libsql::Connection) {
    let db_path = std::env::temp_dir().join(format!("test_v44_{}.db", uuid::Uuid::new_v4()));
    let db = Builder::new_local(db_path.to_str().unwrap())
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();

    // Run schema up to v43 by running full migrate first, then rolling back schema_migrations >= 44 and rows created by 44
    // Wait: to test pre-v44 state cleanly, run migrate, delete version 44 marker and the 3 backfilled module ids.
    migrate(&conn).await.unwrap();
    conn.execute("DELETE FROM schema_migrations WHERE version >= 44", ())
        .await
        .unwrap();
    conn.execute(
        "DELETE FROM org_modules WHERE module_id IN ('timesheets', 'payroll', 'payment_applications', 'payment-applications')",
        (),
    )
    .await
    .unwrap();
    (db, conn)
}

async fn read_org_modules_map(conn: &libsql::Connection, org_id: i64) -> HashMap<String, i64> {
    let mut rows = conn
        .query(
            "SELECT module_id, enabled FROM org_modules WHERE org_id = ?",
            [libsql::Value::Integer(org_id)],
        )
        .await
        .unwrap();
    let mut map = HashMap::new();
    while let Some(r) = rows.next().await.unwrap() {
        let m = r.get_value(0).unwrap().as_text().unwrap().to_string();
        let e = r.get_value(1).unwrap().as_integer().copied().unwrap();
        map.insert(m, e);
    }
    map
}

#[tokio::test]
async fn test_v44_backfill_matrix_and_idempotency() {
    let (_db, conn) = setup_pre_v44_db().await;

    // Org 1: Empty org_modules + business_type = retail (must NOT get payment_applications or timesheets/payroll)
    conn.execute(
        "INSERT INTO orgs (id, slug, name, business_type, currency, status) VALUES (1, 'retail-empty', 'Retail Shop', 'retail', 'INR', 'active')",
        (),
    )
    .await
    .unwrap();

    // Org 2: Retail org with explicit org_modules (invoices=1, clients=1, projects=0) -> NO payment_applications!
    conn.execute(
        "INSERT INTO orgs (id, slug, name, business_type, currency, status) VALUES (2, 'retail-mods', 'Retail Explicit', 'retail', 'INR', 'active')",
        (),
    )
    .await
    .unwrap();
    for (mid, en) in [
        ("dashboard", 1),
        ("clients", 1),
        ("invoices", 1),
        ("payments", 1),
        ("sales", 1),
        ("projects", 0),
        ("employees", 0),
    ] {
        conn.execute(
            "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (2, ?, ?)",
            [libsql::Value::Text(mid.into()), libsql::Value::Integer(en)],
        )
        .await
        .unwrap();
    }

    // Org 3: Professional org with invoices=1, projects=0 -> NO payment_applications!
    conn.execute(
        "INSERT INTO orgs (id, slug, name, business_type, currency, status) VALUES (3, 'prof-org', 'Law Firm', 'professional', 'USD', 'active')",
        (),
    )
    .await
    .unwrap();
    for (mid, en) in [
        ("dashboard", 1),
        ("clients", 1),
        ("invoices", 1),
        ("quotes", 1),
        ("letters", 1),
    ] {
        conn.execute(
            "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (3, ?, ?)",
            [libsql::Value::Text(mid.into()), libsql::Value::Integer(en)],
        )
        .await
        .unwrap();
    }

    // Org 4: Agency org with projects=1, employees=1, invoices=1 -> gets timesheets=1, payroll=1, payment_applications=1
    conn.execute(
        "INSERT INTO orgs (id, slug, name, business_type, currency, status) VALUES (4, 'agency-org', 'Creative Co', 'agency', 'USD', 'active')",
        (),
    )
    .await
    .unwrap();
    for (mid, en) in [
        ("dashboard", 1),
        ("projects", 1),
        ("employees", 1),
        ("invoices", 1),
    ] {
        conn.execute(
            "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (4, ?, ?)",
            [libsql::Value::Text(mid.into()), libsql::Value::Integer(en)],
        )
        .await
        .unwrap();
    }

    // Org 5: Subcontractor org with explicit disabled payment-applications=0 and explicit timesheets=0 -> MUST NOT overwrite!
    conn.execute(
        "INSERT INTO orgs (id, slug, name, business_type, currency, status) VALUES (5, 'sub-disabled', 'Sub Disabled', 'subcontractor', 'INR', 'active')",
        (),
    )
    .await
    .unwrap();
    for (mid, en) in [
        ("dashboard", 1),
        ("projects", 1),
        ("invoices", 1),
        ("timesheets", 0),
        ("payment-applications", 0),
    ] {
        conn.execute(
            "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (5, ?, ?)",
            [libsql::Value::Text(mid.into()), libsql::Value::Integer(en)],
        )
        .await
        .unwrap();
    }

    // Org 6: Org with existing payment_applications row in DB even without projects module row -> gets payment_applications=1
    conn.execute(
        "INSERT INTO orgs (id, slug, name, business_type, currency, status) VALUES (6, 'has-pa-row', 'Legacy Claims', 'custom', 'USD', 'active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (6, 'invoices', 1)",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO payment_applications (org_id, project_id, application_number, reference, issue_date, subject, client_name, project_name) VALUES (6, 1, 1, 'PA-1', '2026-01-31', 'Claim 1', 'Client A', 'Project A')",
        (),
    )
    .await
    .unwrap();

    // Run v44 migration
    migrate(&conn).await.unwrap();
    // Run again to verify idempotency
    migrate(&conn).await.unwrap();

    let m1 = read_org_modules_map(&conn, 1).await;
    assert_eq!(m1.get("timesheets"), Some(&0));
    assert_eq!(m1.get("payroll"), Some(&0));
    assert_eq!(m1.get("payment_applications"), Some(&0));
    // Does not silently grant projects, invoices, or employees
    assert!(!m1.contains_key("projects"));
    assert!(!m1.contains_key("employees"));

    let m2 = read_org_modules_map(&conn, 2).await;
    assert_eq!(m2.get("timesheets"), Some(&0));
    assert_eq!(m2.get("payroll"), Some(&0));
    assert_eq!(m2.get("payment_applications"), Some(&0));
    assert_eq!(m2.get("projects"), Some(&0));

    let m3 = read_org_modules_map(&conn, 3).await;
    assert_eq!(m3.get("payment_applications"), Some(&0));
    assert_eq!(m3.get("timesheets"), Some(&0));
    assert_eq!(m3.get("payroll"), Some(&0));

    let m4 = read_org_modules_map(&conn, 4).await;
    assert_eq!(m4.get("timesheets"), Some(&1));
    assert_eq!(m4.get("payroll"), Some(&1));
    assert_eq!(m4.get("payment_applications"), Some(&1));

    let m5 = read_org_modules_map(&conn, 5).await;
    assert_eq!(m5.get("timesheets"), Some(&0));
    assert_eq!(m5.get("payment-applications"), Some(&0));
    assert_eq!(m5.get("payment_applications"), Some(&0));

    let m6 = read_org_modules_map(&conn, 6).await;
    assert_eq!(m6.get("payment_applications"), Some(&1));
}
