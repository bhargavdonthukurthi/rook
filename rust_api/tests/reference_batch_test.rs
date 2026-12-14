use libsql::Builder;
use rust_api::db::references::{ReferenceCatalog, invoice_source_ids};

#[tokio::test]
async fn batch_reference_checks_match_individual_checks_and_isolate_tenants() {
    let db = Builder::new_local(":memory:").build().await.unwrap();
    let conn = db.connect().unwrap();
    conn.execute(
        "CREATE TABLE scoped (org_id INTEGER, milestone_id INTEGER)",
        (),
    )
    .await
    .unwrap();
    conn.execute("CREATE TABLE unscoped (milestone_id INTEGER)", ())
        .await
        .unwrap();
    conn.execute(
        "CREATE TABLE invoice_line_sources (org_id INTEGER, source_type TEXT, source_id INTEGER)",
        (),
    )
    .await
    .unwrap();
    conn.execute("INSERT INTO scoped VALUES (1, 1), (2, 2)", ())
        .await
        .unwrap();
    conn.execute("INSERT INTO unscoped VALUES (3)", ())
        .await
        .unwrap();
    conn.execute("INSERT INTO invoice_line_sources VALUES (1, 'milestone', 4), (2, 'milestone', 5), (1, 'other', 6)", ()).await.unwrap();
    let catalog = ReferenceCatalog::load(&conn).await.unwrap();
    let ids = [1, 2, 3, 4, 5, 6];
    let batch = catalog
        .referenced_ids(&conn, 1, &ids, &["milestone_id"])
        .await
        .unwrap();
    for id in ids {
        assert_eq!(
            batch.contains(&id),
            catalog
                .has_references(&conn, 1, id, &["milestone_id"], &[])
                .await
                .unwrap()
        );
    }
    let sources = invoice_source_ids(&conn, 1, "milestone", &ids)
        .await
        .unwrap();
    assert!(sources.contains(&4));
    assert!(!sources.contains(&5));
    assert!(!sources.contains(&6));
}
