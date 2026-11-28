use libsql::{Builder, Connection};
use rust_api::db::{analytics, reports};
use rust_api::migrations::migrate;

async fn create_memory_db() -> Connection {
    let db = Builder::new_local(":memory:").build().await.unwrap();
    db.connect().unwrap()
}

#[tokio::test]
async fn test_dashboard_retention_locked_uses_minor_units() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, currency) VALUES (1, 'org-dash', 'Dash Org', 'active', 'USD')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO documents (id, org_id, kind, reference, status, retention_status, retention_amount, retention_amount_minor, total_minor, balance_due_minor, currency) \
         VALUES (10, 1, 'invoice', 'INV-10', 'paid_retention', 'held', 250.0, 25000, 100000, 0, 'USD')",
        (),
    )
    .await
    .unwrap();

    let dash = analytics::dashboard(&conn, 1).await.unwrap();
    assert_eq!(dash["total_retention_locked"], 250.0);
}

#[tokio::test]
async fn test_reports_sales_by_and_tax_summary_handle_camel_case_and_sqlite_bools() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, currency) VALUES (1, 'org-rep', 'Reports Org', 'active', 'USD')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO clients (id, org_id, name, status) VALUES (1, 1, 'Walk-in', 'active')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO items (id, org_id, name, category, cost_price_minor) \
         VALUES (5, 1, 'Widget A', 'Hardware', 400)",
        (),
    )
    .await
    .unwrap();

    // Cash sale with camelCase items_json and no meta_json.tax.breakdown
    conn.execute(
        "INSERT INTO account_entries (id, org_id, client_id, entry_type, direction, amount_minor, tax_minor, currency, entry_date, items_json, meta_json, status) \
         VALUES (100, 1, 1, 'SALE', 'DEBIT', 1180, 180, 'USD', '2026-05-10', \
         '[{\"itemId\":5,\"description\":\"Widget A\",\"quantity\":1,\"amountMinor\":1180,\"taxMinor\":180,\"taxRate\":18.0}]', \
         '{\"tax\":{\"inclusive\":false}}', 'active')",
        (),
    )
    .await
    .unwrap();

    // Linked cash payment so EXISTS(...) returns 1
    conn.execute(
        "INSERT INTO account_entries (id, org_id, client_id, entry_type, direction, amount_minor, currency, entry_date, related_entry_id, method, status) \
         VALUES (101, 1, 1, 'PAYMENT', 'CREDIT', 1180, 'USD', '2026-05-10', 100, 'cash', 'active')",
        (),
    )
    .await
    .unwrap();

    let by_item = reports::sales_by(
        &conn,
        1,
        "item",
        Some("2026-05-01"),
        Some("2026-05-31"),
        None,
        0,
        true,
    )
    .await
    .unwrap();
    let item_groups = by_item["data"].as_array().unwrap();
    assert_eq!(item_groups.len(), 1);
    assert_eq!(item_groups[0]["label"], "Widget A");
    assert_eq!(item_groups[0]["revenue_minor"], 1000);
    assert_eq!(item_groups[0]["tax_minor"], 180);

    let by_method = reports::sales_by(
        &conn,
        1,
        "method",
        Some("2026-05-01"),
        Some("2026-05-31"),
        None,
        0,
        true,
    )
    .await
    .unwrap();
    let method_groups = by_method["data"].as_array().unwrap();
    assert_eq!(method_groups.len(), 1);
    assert_eq!(method_groups[0]["key"], "cash");

    let tax = reports::tax_summary(&conn, 1, Some("2026-05-01"), Some("2026-05-31"))
        .await
        .unwrap();
    let by_rate = tax["by_rate"].as_array().unwrap();
    assert_eq!(by_rate.len(), 1);
    assert_eq!(by_rate[0]["rate"], 18.0);
    assert_eq!(by_rate[0]["sales_taxable_minor"], 1180);
    assert_eq!(by_rate[0]["sales_tax_minor"], 180);
}
