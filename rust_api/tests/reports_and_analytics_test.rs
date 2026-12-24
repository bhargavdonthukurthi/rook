use libsql::{Builder, Connection};
use rust_api::db::{analytics, customer_accounts, documents, payment_applications, reports};
use rust_api::error::AppError;
use rust_api::migrations::migrate;
use serde_json::json;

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
async fn dashboard_profitability_ignores_other_organizations_expenses() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();
    conn.execute("INSERT INTO orgs (id, slug, name, currency) VALUES (1, 'one', 'One', 'USD'), (2, 'two', 'Two', 'USD')", ()).await.unwrap();
    conn.execute("INSERT INTO projects (id, org_id, name, start_date) VALUES (1, 1, 'Alpha', '2026-01-01'), (2, 1, 'Empty', '2026-01-01'), (3, 2, 'Other', '2026-01-01')", ()).await.unwrap();
    conn.execute(
        "INSERT INTO project_expenses (project_id, amount_minor) VALUES (1, 1234), (3, 99999)",
        (),
    )
    .await
    .unwrap();
    let dashboard = analytics::dashboard(&conn, 1).await.unwrap();
    let projects = dashboard["projects_profitability"].as_array().unwrap();
    assert_eq!(projects.len(), 2);
    assert_eq!(projects[0]["cost"], 12.34);
    assert_eq!(projects[1]["cost"], 0.0);
}

#[tokio::test]
async fn payment_listing_batches_client_histories_without_changing_settlements() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency) VALUES (1, 'one', 'One', 'USD'), (2, 'two', 'Two', 'USD')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO clients (id, org_id, name) VALUES (1, 1, 'First'), (2, 1, 'Second'), (3, 2, 'Other')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO account_entries (id, org_id, client_id, entry_type, direction, amount_minor, currency, entry_date, related_entry_id, status) VALUES \
         (1, 1, 1, 'SALE', 'DEBIT', 1000, 'USD', '2026-01-01', NULL, 'active'), \
         (2, 1, 1, 'PAYMENT', 'CREDIT', 300, 'USD', '2026-01-02', 1, 'active'), \
         (3, 1, 2, 'SALE', 'DEBIT', 900, 'USD', '2026-01-01', NULL, 'active'), \
         (4, 1, 2, 'PAYMENT', 'CREDIT', 400, 'USD', '2026-01-03', NULL, 'active'), \
         (5, 2, 3, 'PAYMENT', 'CREDIT', 500, 'USD', '2026-01-04', NULL, 'active')",
        (),
    )
    .await
    .unwrap();

    let page = customer_accounts::list_account_payments(&conn, 1, 10, 0, None, None, None, None)
        .await
        .unwrap();
    let payments = page["data"].as_array().unwrap();
    assert_eq!(payments.len(), 2);
    for payment in payments {
        let client_id = payment["client_id"].as_i64().unwrap();
        let id = payment["id"].as_i64().unwrap();
        let entries = customer_accounts::client_entries(&conn, 1, client_id)
            .await
            .unwrap();
        let statement = customer_accounts::compute_statement(&entries, "2026-12-11");
        let expected = statement.entries.iter().find(|e| e["id"] == id).unwrap();
        assert_eq!(payment["settles"], expected["settles"]);
    }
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

#[tokio::test]
async fn test_tax_summary_separates_india_gst_and_uae_vat_201() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, currency, meta_json) VALUES (1, 'india-org', 'India Shop', 'active', 'INR', '{\"country\":\"IN\"}')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, currency, meta_json) VALUES (2, 'uae-org', 'UAE Shop', 'active', 'AED', '{\"country\":\"AE\"}')",
        (),
    )
    .await
    .unwrap();

    let in_tax = reports::tax_summary(&conn, 1, Some("2026-05-01"), Some("2026-05-31"))
        .await
        .unwrap();
    assert_eq!(in_tax["tax_regime"], "india");
    assert!(in_tax["vat_201"].is_null());

    let ae_tax = reports::tax_summary(&conn, 2, Some("2026-05-01"), Some("2026-05-31"))
        .await
        .unwrap();
    assert_eq!(ae_tax["tax_regime"], "uae");
    assert!(ae_tax["vat_201"].is_object());
}

#[tokio::test]
async fn test_stock_valuation_handles_large_quantities_and_negative_stock() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, currency) VALUES (1, 'stock-org', 'Stock Org', 'active', 'INR')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO items (id, org_id, name, category, unit, price_minor, cost_price_minor, track_stock) \
         VALUES (1, 1, 'Bulk Item', 'Metals', 'pcs', 20000, 10000, 1), \
                (2, 1, 'Negative Item', 'Metals', 'pcs', 5000, 2000, 1), \
                (3, 1, 'Uncosted Item', 'Metals', 'pcs', 3000, NULL, 1)",
        (),
    )
    .await
    .unwrap();

    // 5,000,000,000 pcs (5_000_000_000_000 milli) * 10,000 minor would overflow i64 before division if not computed in i128.
    conn.execute(
        "INSERT INTO stock_movements (org_id, item_id, quantity_milli, reason, movement_date) \
         VALUES (1, 1, 5000000000000, 'opening', '2026-05-01'), \
                (1, 2, -2500, 'sale', '2026-05-02'), \
                (1, 3, 10000, 'opening', '2026-05-02')",
        (),
    )
    .await
    .unwrap();

    let report = reports::stock_valuation(&conn, 1, "item", true, None, 0)
        .await
        .unwrap();
    assert_eq!(
        report["totals"]["stock_value_minor"],
        50_000_000_000_000_i64
    );
    assert_eq!(report["totals"]["negative_count"], 1);
    assert_eq!(report["totals"]["items_without_cost"], 1);
}

#[tokio::test]
async fn test_dashboard_excludes_draft_and_void_from_billing_and_cashflow() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, currency) VALUES (1, 'sub-org', 'Sub Org', 'active', 'AED')",
        (),
    )
    .await
    .unwrap();

    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    conn.execute(
        "INSERT INTO documents (org_id, kind, reference, status, issue_date, due_date, total_minor, balance_due_minor, currency) \
         VALUES (1, 'invoice', 'INV-DRAFT', 'draft', ?, ?, 999999000, 999999000, 'AED'), \
                (1, 'invoice', 'INV-VOID', 'void', ?, ?, 500000, 500000, 'AED'), \
                (1, 'invoice', 'INV-LIVE', 'approved', ?, ?, 150000, 150000, 'AED')",
        [
            today.as_str(),
            today.as_str(),
            today.as_str(),
            today.as_str(),
            today.as_str(),
            today.as_str(),
        ],
    )
    .await
    .unwrap();

    let dash = analytics::dashboard(&conn, 1).await.unwrap();
    assert_eq!(dash["month_billing"], 1500.0);
    let upcoming_invoices = dash["upcoming_7d"].as_array().unwrap();
    assert_eq!(upcoming_invoices.len(), 1);
    assert_eq!(upcoming_invoices[0]["reference"], "INV-LIVE");
}

#[tokio::test]
async fn test_walkin_account_with_balance_matches_across_list_overview_and_aging() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, currency) VALUES (1, 'retail-walkin', 'Retail Shop', 'active', 'INR')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO clients (id, org_id, name, phone, status, meta_json) \
         VALUES (1, 1, 'Walk-in Cash', '', 'Active', '{\"walk_in\":true}'), \
                (2, 1, 'Walk-in Credit', '9999999999', 'Active', '{\"walk_in\":true}')",
        (),
    )
    .await
    .unwrap();

    // Walk-in customer with an unpaid overdue SALE entry
    conn.execute(
        "INSERT INTO account_entries (org_id, client_id, entry_type, direction, amount_minor, currency, entry_date, due_date, status) \
         VALUES (1, 2, 'SALE', 'DEBIT', 45000, 'INR', '2026-01-01', '2026-01-10', 'active')",
        (),
    )
    .await
    .unwrap();

    let list = customer_accounts::list_customer_accounts(
        &conn, 1, None, false, false, false, 50, 0, false, None,
    )
    .await
    .unwrap();
    let list_rows = list["data"].as_array().unwrap();
    assert_eq!(list_rows.len(), 1);
    assert_eq!(list_rows[0]["client_id"], 2);
    assert_eq!(list["summary"]["overdue_accounts_count"], 1);

    let overview = customer_accounts::get_customer_accounts_overview(&conn, 1, 7)
        .await
        .unwrap();
    assert_eq!(overview["totals"]["owed_minor"], 45000);
    assert_eq!(overview["totals"]["overdue_accounts_count"], 1);

    let aging = reports::aging(&conn, 1, None, None, None, None, Some(50), 0)
        .await
        .unwrap();
    assert_eq!(aging["total"], 1);
    assert_eq!(aging["totals"]["total_minor"], 45000);
}

#[tokio::test]
async fn test_zero_value_payment_application_and_excessive_document_are_rejected() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, currency) VALUES (1, 'sub-payapp', 'Sub PayApp', 'active', 'AED')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, status) VALUES (1, 'owner1', 'owner@test.local', 'Owner', 'hash', 'active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO clients (id, org_id, name, status) VALUES (1, 1, 'Client A', 'Active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, status, start_date, contract_value_minor) VALUES (1, 1, 1, 'Site A', 'Active', '2026-01-01', 1000000)",
        (),
    )
    .await
    .unwrap();

    let submit_zero_payload: payment_applications::PaymentApplicationPayload =
        serde_json::from_value(json!({
            "project_id": 1,
            "application_number": 1,
            "reference": "PA-ZERO-SUBMIT",
            "issue_date": "2026-01-15",
            "client_name": "Client A",
            "project_name": "Site A",
            "status": "submitted",
            "currency": "AED",
            "lines": []
        }))
        .unwrap();
    let res =
        payment_applications::save_payment_application(&conn, 1, 1, submit_zero_payload).await;
    assert!(matches!(res, Err(AppError::UnprocessableEntity(_))));

    // Draft zero-value can save, but certifying or converting it is rejected
    let draft_zero_payload: payment_applications::PaymentApplicationPayload =
        serde_json::from_value(json!({
            "project_id": 1,
            "application_number": 1,
            "reference": "PA-ZERO-DRAFT",
            "issue_date": "2026-01-15",
            "client_name": "Client A",
            "project_name": "Site A",
            "status": "draft",
            "currency": "AED",
            "lines": []
        }))
        .unwrap();
    let saved_draft =
        payment_applications::save_payment_application(&conn, 1, 1, draft_zero_payload)
            .await
            .unwrap();
    let pa_id = saved_draft["id"].as_i64().unwrap();
    assert!(matches!(
        payment_applications::update_payment_application_status(&conn, 1, pa_id, 1, "certified")
            .await,
        Err(AppError::UnprocessableEntity(_))
    ));

    let inv_payload: documents::DocumentPayload = serde_json::from_value(json!({
        "kind": "invoice",
        "client_id": 1,
        "project_id": 1,
        "reference": "INV-ZERO-CONV",
        "currency": "AED",
        "items": [{ "description": "Zero", "quantity": 1.0, "unit_price": 0.0, "type": "standard" }]
    }))
    .unwrap();
    assert!(matches!(
        payment_applications::convert_payment_application_to_invoice(
            &conn,
            1,
            pa_id,
            1,
            inv_payload
        )
        .await,
        Err(AppError::UnprocessableEntity(_))
    ));

    // Document upper bound rejects > MAX_MINOR
    let huge_doc: documents::DocumentPayload = serde_json::from_value(json!({
        "kind": "invoice",
        "client_id": 1,
        "reference": "INV-HUGE",
        "currency": "AED",
        "items": [{ "description": "Huge", "quantity": 1.0, "unit_price": 9999999999999.0, "type": "standard" }]
    }))
    .unwrap();
    assert!(matches!(
        documents::save_document(&conn, 1, huge_doc, None, 1).await,
        Err(AppError::UnprocessableEntity(_))
    ));
}

#[tokio::test]
async fn dashboard_legacy_totals_use_organization_currency_and_exponent() {
    let conn = create_memory_db().await;
    migrate(&conn).await.unwrap();
    conn.execute("INSERT INTO orgs (id, slug, name, currency) VALUES (1, 'yen', 'Yen', 'JPY'), (2, 'dinar', 'Dinar', 'KWD')", ()).await.unwrap();
    conn.execute("INSERT INTO documents (org_id, kind, reference, status, total_minor, balance_due_minor, currency) VALUES (1, 'invoice', 'JPY-1', 'approved', 1234, 1234, 'JPY'), (1, 'invoice', 'USD-1', 'approved', 999999, 999999, 'USD'), (2, 'invoice', 'KWD-1', 'approved', 1234, 1234, 'KWD')", ()).await.unwrap();
    let yen = analytics::dashboard(&conn, 1).await.unwrap();
    assert_eq!(yen["total_invoiced"], 1234.0);
    assert_eq!(yen["total_outstanding"], 1234.0);
    assert_eq!(yen["by_currency"].as_array().unwrap().len(), 2);
    let dinar = analytics::dashboard(&conn, 2).await.unwrap();
    assert_eq!(dinar["total_invoiced"], 1.234);
}
