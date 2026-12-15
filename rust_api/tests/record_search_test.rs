use libsql::Builder;
use rust_api::db::record_search::{RecordSearch, page};

#[tokio::test]
async fn search_is_paged_literal_and_scoped_to_the_organization() {
    let db = Builder::new_local(":memory:").build().await.unwrap();
    let conn = db.connect().unwrap();
    conn.execute("CREATE TABLE clients (id INTEGER PRIMARY KEY, org_id INTEGER, name TEXT, phone TEXT, email TEXT, status TEXT, archived_at TEXT, contact_name TEXT DEFAULT '', meta_json TEXT DEFAULT '{}')", ()).await.unwrap();
    conn.execute("CREATE TABLE projects (id INTEGER PRIMARY KEY, org_id INTEGER, client_id INTEGER, name TEXT, status TEXT, archived_at TEXT, tagline TEXT DEFAULT '', contract_value_minor INTEGER DEFAULT 0, start_date TEXT DEFAULT '')", ()).await.unwrap();
    conn.execute("INSERT INTO clients (id, org_id, name, phone, email, status, archived_at) VALUES (1, 1, 'Aqua One', '123', 'one@example.test', 'Active', NULL), (2, 1, 'Aqua Two', '456', 'two@example.test', 'Active', NULL), (3, 2, 'Aqua Foreign', '789', 'foreign@example.test', 'Active', NULL), (4, 1, 'Aqua Archived', '', '', 'Active', '2026-01-01'), (5, 1, '100% Genuine', '', '', 'Active', NULL)", ()).await.unwrap();
    conn.execute("INSERT INTO projects (id, org_id, client_id, name, status, archived_at) VALUES (1, 1, 1, 'Aqua Site', 'Active', NULL), (2, 2, 3, 'Aqua Foreign Site', 'Active', NULL)", ()).await.unwrap();
    let result = page(
        &conn,
        1,
        "clients",
        RecordSearch {
            q: Some("Aqua".into()),
            limit: Some(1),
            offset: Some(1),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(result["total"], 2);
    assert_eq!(result["data"][0]["name"], "Aqua Two");
    let literal = page(
        &conn,
        1,
        "clients",
        RecordSearch {
            q: Some("%".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(literal["total"], 1);
    let selected = page(
        &conn,
        1,
        "clients",
        RecordSearch {
            id: Some(3),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(selected["total"], 0);
    let exact = page(
        &conn,
        1,
        "clients",
        RecordSearch {
            exact_name: Some(" aqua one ".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(exact["total"], 1);
    assert_eq!(exact["data"][0]["id"], 1);
    let no_partial = page(
        &conn,
        1,
        "clients",
        RecordSearch {
            exact_name: Some("Aqua".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(no_partial["total"], 0);
    conn.execute(
        "INSERT INTO clients (id, org_id, name, status) VALUES (6, 1, 'Aqua One', 'Active')",
        (),
    )
    .await
    .unwrap();
    let duplicate = page(
        &conn,
        1,
        "clients",
        RecordSearch {
            exact_name: Some("Aqua One".into()),
            limit: Some(1),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(duplicate["total"], 2);
    assert_eq!(duplicate["data"].as_array().unwrap().len(), 1);

    let projects = page(
        &conn,
        1,
        "projects",
        RecordSearch {
            q: Some("Aqua".into()),
            client_id: Some(1),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(projects["total"], 1);
    let search_with_clients = page(
        &conn,
        1,
        "projects",
        RecordSearch {
            q: Some("One".into()),
            search_client_name: true,
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(search_with_clients["total"], 1);
    let search_without_clients = page(
        &conn,
        1,
        "projects",
        RecordSearch {
            q: Some("One".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(search_without_clients["total"], 0);
    conn.execute("INSERT INTO clients (id, org_id, name, status, meta_json) VALUES (7, 1, 'System Walk-in', 'Active', '{\"walk_in\":true}'), (8, 1, 'System Legacy', 'Active', 'invalid-json')", ()).await.unwrap();
    let real = page(
        &conn,
        1,
        "clients",
        RecordSearch {
            q: Some("System".into()),
            exclude_walk_in: Some(true),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(real["total"], 1);
    assert_eq!(real["data"][0]["id"], 8);
}
