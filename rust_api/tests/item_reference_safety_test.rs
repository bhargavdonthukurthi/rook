use libsql::Builder;
use rust_api::db::retail_items::delete_item;

#[tokio::test]
async fn item_deletion_checks_exact_structured_references_and_fails_closed() {
    let db = Builder::new_local(":memory:").build().await.unwrap();
    let conn = db.connect().unwrap();
    for sql in [
        "CREATE TABLE items (id INTEGER PRIMARY KEY, org_id INTEGER, name TEXT, archived_at TEXT)",
        "CREATE TABLE stock_movements (org_id INTEGER, item_id INTEGER)",
        "CREATE TABLE price_list_items (org_id INTEGER, item_id INTEGER)",
        "CREATE TABLE account_entries (org_id INTEGER, items_json TEXT)",
        "CREATE TABLE documents (org_id INTEGER, items_json TEXT)",
        "CREATE TABLE events (id INTEGER PRIMARY KEY, org_id INTEGER, event_type TEXT, entity_type TEXT, entity_id INTEGER, payload_json TEXT, created_by_user_id INTEGER)",
    ] {
        conn.execute(sql, ()).await.unwrap();
    }
    conn.execute("INSERT INTO items VALUES (1, 1, 'One', '2026-01-01'), (12, 1, 'Twelve', '2026-01-01'), (2, 1, 'Two', '2026-01-01'), (3, 1, 'Three', '2026-01-01')", ()).await.unwrap();
    conn.execute(
        "INSERT INTO documents VALUES (1, '[{\"itemId\":12}]'), (2, '[{\"itemId\":2}]')",
        (),
    )
    .await
    .unwrap();
    assert!(
        delete_item(&conn, 1, 7, 1).await.is_ok(),
        "item 12 must not block item 1"
    );
    assert!(
        delete_item(&conn, 1, 7, 2).await.is_ok(),
        "another organization must not block deletion"
    );
    assert!(delete_item(&conn, 1, 7, 12).await.is_err());
    conn.execute(
        "INSERT INTO account_entries VALUES (1, '[{\"item_id\":3}]')",
        (),
    )
    .await
    .unwrap();
    assert!(delete_item(&conn, 1, 7, 3).await.is_err());
    conn.execute("DELETE FROM account_entries", ())
        .await
        .unwrap();
    conn.execute(
        "INSERT INTO account_entries VALUES (1, 'not valid json')",
        (),
    )
    .await
    .unwrap();
    assert!(delete_item(&conn, 1, 7, 3).await.is_err());
}
