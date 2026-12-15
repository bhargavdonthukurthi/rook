use libsql::Builder;
use rust_api::db::{documents, payments};

#[tokio::test]
async fn financial_aggregates_do_not_turn_database_errors_into_zero() {
    let db = Builder::new_local(":memory:").build().await.unwrap();
    let conn = db.connect().unwrap();
    assert!(documents::get_paid_minor(&conn, 1, 1).await.is_err());
    assert!(payments::get_paid_minor(&conn, 1, 1).await.is_err());
    assert!(documents::get_credited_minor(&conn, 1, 1).await.is_err());
    assert!(
        documents::get_total_active_credit_minor(&conn, 1, 1, None)
            .await
            .is_err()
    );
    conn.execute(
        "CREATE TABLE invoice_payments (org_id INTEGER, invoice_id INTEGER, amount_minor INTEGER)",
        (),
    )
    .await
    .unwrap();
    conn.execute("CREATE TABLE documents (id INTEGER, org_id INTEGER, kind TEXT, credited_document_id INTEGER, status TEXT, total_minor INTEGER)", ()).await.unwrap();
    conn.execute(
        "INSERT INTO invoice_payments VALUES (1, 1, 1250), (2, 1, 9999)",
        (),
    )
    .await
    .unwrap();
    conn.execute("INSERT INTO documents VALUES (2, 1, 'credit_note', 1, 'approved', 300), (3, 2, 'credit_note', 1, 'approved', 900)", ()).await.unwrap();
    assert_eq!(documents::get_paid_minor(&conn, 1, 1).await.unwrap(), 1250);
    assert_eq!(
        documents::get_credited_minor(&conn, 1, 1).await.unwrap(),
        300
    );
    assert_eq!(
        documents::get_total_active_credit_minor(&conn, 1, 1, Some(2))
            .await
            .unwrap(),
        0
    );
}
