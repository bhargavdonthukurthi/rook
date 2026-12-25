use libsql::Builder;
use rust_api::db::record_search::{RecordSearch, page};

#[tokio::test]
async fn search_is_paged_literal_and_scoped_to_the_organization() {
    let db = Builder::new_local(":memory:").build().await.unwrap();
    let conn = db.connect().unwrap();
    conn.execute("CREATE TABLE clients (id INTEGER PRIMARY KEY, org_id INTEGER, name TEXT, phone TEXT, email TEXT, status TEXT, archived_at TEXT, contact_name TEXT DEFAULT '', tax_id TEXT DEFAULT '', meta_json TEXT DEFAULT '{}')", ()).await.unwrap();
    conn.execute("CREATE TABLE projects (id INTEGER PRIMARY KEY, org_id INTEGER, client_id INTEGER, name TEXT, status TEXT, archived_at TEXT, tagline TEXT DEFAULT '', contract_value_minor INTEGER DEFAULT 0, start_date TEXT DEFAULT '', meta_json TEXT DEFAULT '{}')", ()).await.unwrap();
    conn.execute("CREATE TABLE custom_field_definitions (id INTEGER PRIMARY KEY, org_id INTEGER, entity_type TEXT, field_key TEXT, label TEXT, field_type TEXT, required INTEGER DEFAULT 0, options_json TEXT DEFAULT '[]', created_by_user_id INTEGER, created_at TEXT DEFAULT '')", ()).await.unwrap();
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

#[tokio::test]
async fn projects_search_matches_business_meta_and_defined_text_select_custom_fields_safely() {
    let db = Builder::new_local(":memory:").build().await.unwrap();
    let conn = db.connect().unwrap();
    conn.execute("CREATE TABLE clients (id INTEGER PRIMARY KEY, org_id INTEGER, name TEXT, phone TEXT, email TEXT, status TEXT, archived_at TEXT, contact_name TEXT DEFAULT '', tax_id TEXT DEFAULT '', meta_json TEXT DEFAULT '{}')", ()).await.unwrap();
    conn.execute("CREATE TABLE projects (id INTEGER PRIMARY KEY, org_id INTEGER, client_id INTEGER, name TEXT, status TEXT, archived_at TEXT, tagline TEXT DEFAULT '', contract_value_minor INTEGER DEFAULT 0, start_date TEXT DEFAULT '', meta_json TEXT DEFAULT '{}')", ()).await.unwrap();
    conn.execute("CREATE TABLE custom_field_definitions (id INTEGER PRIMARY KEY, org_id INTEGER, entity_type TEXT, field_key TEXT, label TEXT, field_type TEXT, required INTEGER DEFAULT 0, options_json TEXT DEFAULT '[]', created_by_user_id INTEGER, created_at TEXT DEFAULT '')", ()).await.unwrap();

    // Org 1 defines text, select, number, date, boolean. Org 2 defines a foreign text key.
    conn.execute(
        "INSERT INTO custom_field_definitions (id, org_id, entity_type, field_key, label, field_type, options_json) VALUES \
         (1, 1, 'project', 'permit_no', 'Permit Number', 'text', '[]'), \
         (2, 1, 'project', 'site_zone', 'Zone', 'select', '[\"North Sector\",\"South Sector\"]'), \
         (3, 1, 'project', 'floors', 'Floors', 'number', '[]'), \
         (4, 1, 'project', 'handover_date', 'Handover', 'date', '[]'), \
         (5, 1, 'project', 'hazmat', 'Hazmat', 'boolean', '[]'), \
         (6, 2, 'project', 'foreign_note', 'Foreign', 'text', '[]')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, status, meta_json) VALUES \
         (1, 1, NULL, 'Tower A', 'Active', '{\"po_number\":\"PO_77%\",\"site_address\":\"Marina Walk\",\"custom_fields\":{\"permit_no\":\"PRM-901\",\"site_zone\":\"North Sector\",\"floors\":12,\"handover_date\":\"2027-01-15\",\"hazmat\":true,\"unknown_key\":\"HIDDENVAL\",\"foreign_note\":\"LEAKED\"}}'), \
         (2, 1, NULL, 'Tower B', 'Active', '{\"po_number\":\"PO-88\",\"custom_fields\":{\"permit_no\":\"PRM-901\"}}'), \
         (3, 1, NULL, 'Bad JSON 1', 'Active', '{broken'), \
         (4, 1, NULL, 'Bad JSON 2', 'Active', NULL), \
         (5, 1, NULL, 'Bad CF Shape', 'Active', '{\"custom_fields\":[\"not-an-object\",123]}'), \
         (6, 1, NULL, 'Wrong CF Type', 'Active', '{\"po_number\":123,\"site_address\":true,\"custom_fields\":{\"permit_no\":999,\"site_zone\":[\"North Sector\"]}}'), \
         (7, 2, NULL, 'Foreign Tower', 'Active', '{\"custom_fields\":{\"foreign_note\":\"LEAKED\"}}')",
        (),
    )
    .await
    .unwrap();

    // po_number with literal _ and %, site_address, defined text and select custom fields match.
    for (needle, expected_total, expected_id) in [
        ("PO_77%", 1, 1),
        ("Marina Walk", 1, 1),
        ("North Sector", 1, 1),
    ] {
        let res = page(
            &conn,
            1,
            "projects",
            RecordSearch {
                q: Some(needle.into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(
            res["total"], expected_total,
            "unexpected total for {needle}"
        );
        assert_eq!(
            res["data"][0]["id"], expected_id,
            "unexpected id for {needle}"
        );
    }

    // Multiple matching projects return exact total and honor pagination without duplicates.
    let paged = page(
        &conn,
        1,
        "projects",
        RecordSearch {
            q: Some("PRM-901".into()),
            limit: Some(1),
            offset: Some(1),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(paged["total"], 2);
    assert_eq!(paged["data"].as_array().unwrap().len(), 1);
    assert_eq!(paged["data"][0]["id"], 2);

    // Literal wildcard escaping: POX77% must NOT match PO_77%.
    let escaped = page(
        &conn,
        1,
        "projects",
        RecordSearch {
            q: Some("POX77%".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(escaped["total"], 0);

    // Unknown keys, non-text/select types (number/date/boolean), and foreign-org definitions must NOT match.
    for excluded in ["HIDDENVAL", "2027-01-15", "LEAKED", "12", "true"] {
        let res = page(
            &conn,
            1,
            "projects",
            RecordSearch {
                q: Some(excluded.into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(res["total"], 0, "excluded value matched: {excluded}");
    }
}

#[tokio::test]
async fn projects_discrete_select_and_boolean_custom_field_filters() {
    let db = Builder::new_local(":memory:").build().await.unwrap();
    let conn = db.connect().unwrap();
    conn.execute("CREATE TABLE clients (id INTEGER PRIMARY KEY, org_id INTEGER, name TEXT, phone TEXT, email TEXT, status TEXT, archived_at TEXT, contact_name TEXT DEFAULT '', tax_id TEXT DEFAULT '', meta_json TEXT DEFAULT '{}')", ()).await.unwrap();
    conn.execute("CREATE TABLE projects (id INTEGER PRIMARY KEY, org_id INTEGER, client_id INTEGER, name TEXT, status TEXT, archived_at TEXT, tagline TEXT DEFAULT '', contract_value_minor INTEGER DEFAULT 0, start_date TEXT DEFAULT '', meta_json TEXT DEFAULT '{}')", ()).await.unwrap();
    conn.execute("CREATE TABLE custom_field_definitions (id INTEGER PRIMARY KEY, org_id INTEGER, entity_type TEXT, field_key TEXT, label TEXT, field_type TEXT, required INTEGER DEFAULT 0, options_json TEXT DEFAULT '[]', created_by_user_id INTEGER, created_at TEXT DEFAULT '')", ()).await.unwrap();

    conn.execute(
        "INSERT INTO custom_field_definitions (id, org_id, entity_type, field_key, label, field_type, options_json) VALUES \
         (1, 1, 'project', 'zone', 'Site Zone', 'select', '[\"East, North\",\"South_100%\",\"West\\\\Gate\"]'), \
         (2, 1, 'project', 'hazmat', 'Hazmat', 'boolean', '[]'), \
         (3, 1, 'project', 'floors', 'Floors', 'number', '[]'), \
         (4, 2, 'project', 'foreign_flag', 'Foreign', 'boolean', '[]')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, status, meta_json) VALUES \
         (1, 1, NULL, 'Alpha', 'Active', '{\"custom_fields\":{\"zone\":\"East, North\",\"hazmat\":true}}'), \
         (2, 1, NULL, 'Beta', 'Active', '{\"custom_fields\":{\"zone\":\"South_100%\",\"hazmat\":false}}'), \
         (3, 1, NULL, 'Gamma', 'Active', '{\"custom_fields\":{\"zone\":\"West\\\\Gate\",\"hazmat\":0}}'), \
         (4, 1, NULL, 'Delta', 'Active', '{\"custom_fields\":{\"zone\":\"Retired Option\",\"hazmat\":\"false\"}}'), \
         (5, 1, NULL, 'Broken', 'Active', '{broken'), \
         (6, 1, NULL, 'NullMeta', 'Active', NULL), \
         (7, 2, NULL, 'ForeignProj', 'Active', '{\"custom_fields\":{\"foreign_flag\":true}}')",
        (),
    )
    .await
    .unwrap();

    // Repeated select params OR within field; comma, _, %, and backslash remain literal.
    let multi = page(
        &conn,
        1,
        "projects",
        RecordSearch {
            raw_cf_params: vec![
                ("cf.zone".into(), "East, North".into()),
                ("cf.zone".into(), "West\\Gate".into()),
                ("cf.zone".into(), "East, North".into()), // duplicate deduplicated
            ],
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(multi["total"], 2);

    // Boolean false matches ONLY JSON false (id=2), NOT 0 (id=3), "false" (id=4), missing, or malformed.
    let bool_false = page(
        &conn,
        1,
        "projects",
        RecordSearch {
            raw_cf_params: vec![("cf.hazmat".into(), "false".into())],
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(bool_false["total"], 1);
    assert_eq!(bool_false["data"][0]["id"], 2);

    // AND across select + boolean.
    let combined = page(
        &conn,
        1,
        "projects",
        RecordSearch {
            raw_cf_params: vec![
                ("cf.zone".into(), "East, North".into()),
                ("cf.hazmat".into(), "true".into()),
            ],
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(combined["total"], 1);
    assert_eq!(combined["data"][0]["id"], 1);

    // Historical select value: Slice 3 q search STILL matches it, while Slice 4 typed filter rejects it.
    let hist_search = page(
        &conn,
        1,
        "projects",
        RecordSearch {
            q: Some("Retired Option".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(hist_search["total"], 1);
    assert_eq!(hist_search["data"][0]["id"], 4);

    let hist_typed = page(
        &conn,
        1,
        "projects",
        RecordSearch {
            raw_cf_params: vec![("cf.zone".into(), "Retired Option".into())],
            ..Default::default()
        },
    )
    .await;
    assert!(hist_typed.is_err());

    // Repeated/conflicting boolean rejected; invalid boolean token rejected.
    for bad_bool in [
        vec![
            ("cf.hazmat".into(), "true".into()),
            ("cf.hazmat".into(), "false".into()),
        ],
        vec![("cf.hazmat".into(), "yes".into())],
    ] {
        assert!(
            page(
                &conn,
                1,
                "projects",
                RecordSearch {
                    raw_cf_params: bad_bool,
                    ..Default::default()
                },
            )
            .await
            .is_err()
        );
    }

    // Over-limit select values (>20 including duplicates) rejected.
    let over_limit: Vec<(String, String)> = (0..21)
        .map(|_| ("cf.zone".into(), "East, North".into()))
        .collect();
    assert!(
        page(
            &conn,
            1,
            "projects",
            RecordSearch {
                raw_cf_params: over_limit,
                ..Default::default()
            },
        )
        .await
        .is_err()
    );

    // Unknown, foreign-org, wrong-type, and unsupported operators all produce the exact same uniform unavailable error.
    let mut errs = Vec::new();
    for bad_key in [
        vec![("cf.deleted_key".into(), "x".into())],
        vec![("cf.foreign_flag".into(), "true".into())],
        vec![("cf.floors".into(), "1".into())],
        vec![("cf_min.zone".into(), "1".into())],
        vec![("cf_unknown.floors".into(), "1".into())],
    ] {
        let err = page(
            &conn,
            1,
            "projects",
            RecordSearch {
                raw_cf_params: bad_key,
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        errs.push(format!("{err}"));
    }
    assert!(errs.iter().all(|e| e == &errs[0]));
}

#[tokio::test]
async fn projects_number_and_date_custom_field_range_filters() {
    let db = Builder::new_local(":memory:").build().await.unwrap();
    let conn = db.connect().unwrap();
    conn.execute("CREATE TABLE clients (id INTEGER PRIMARY KEY, org_id INTEGER, name TEXT, phone TEXT, email TEXT, status TEXT, archived_at TEXT, contact_name TEXT DEFAULT '', tax_id TEXT DEFAULT '', meta_json TEXT DEFAULT '{}')", ()).await.unwrap();
    conn.execute("CREATE TABLE projects (id INTEGER PRIMARY KEY, org_id INTEGER, client_id INTEGER, name TEXT, status TEXT, archived_at TEXT, tagline TEXT DEFAULT '', contract_value_minor INTEGER DEFAULT 0, start_date TEXT DEFAULT '', meta_json TEXT DEFAULT '{}')", ()).await.unwrap();
    conn.execute("CREATE TABLE custom_field_definitions (id INTEGER PRIMARY KEY, org_id INTEGER, entity_type TEXT, field_key TEXT, label TEXT, field_type TEXT, required INTEGER DEFAULT 0, options_json TEXT DEFAULT '[]', created_by_user_id INTEGER, created_at TEXT DEFAULT '')", ()).await.unwrap();

    conn.execute(
        "INSERT INTO custom_field_definitions (id, org_id, entity_type, field_key, label, field_type, options_json) VALUES \
         (1, 1, 'project', 'delta', 'Delta', 'number', '[]'), \
         (2, 1, 'project', 'handover', 'Handover', 'date', '[]'), \
         (3, 1, 'project', 'hazmat', 'Hazmat', 'boolean', '[]')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, status, meta_json) VALUES \
         (1, 1, NULL, 'Neg', 'Active', '{\"custom_fields\":{\"delta\":-5.5,\"handover\":\"2024-02-29\",\"hazmat\":true}}'), \
         (2, 1, NULL, 'Zero', 'Active', '{\"custom_fields\":{\"delta\":0,\"handover\":\"2026-06-15\",\"hazmat\":false}}'), \
         (3, 1, NULL, 'High', 'Active', '{\"custom_fields\":{\"delta\":10,\"handover\":\"2026-12-31\",\"hazmat\":true}}'), \
         (4, 1, NULL, 'WrongTypes', 'Active', '{\"custom_fields\":{\"delta\":\"0\",\"handover\":\"2026-02-31\"}}'), \
         (5, 1, NULL, 'BoolNum', 'Active', '{\"custom_fields\":{\"delta\":false,\"handover\":\"2026-06-15T00:00:00Z\"}}'), \
         (6, 1, NULL, 'Broken', 'Active', '{broken')",
        (),
    )
    .await
    .unwrap();

    // Inclusive number range matching legitimate 0 and -5.5, ignoring "0" and false.
    let num_range = page(
        &conn,
        1,
        "projects",
        RecordSearch {
            raw_cf_params: vec![
                ("cf_min.delta".into(), "-5.5".into()),
                ("cf_max.delta".into(), "0".into()),
            ],
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(num_range["total"], 2);

    // Date range matching valid leap day 2024-02-29 and 2026-06-15, ignoring impossible 2026-02-31 and timestamp.
    let date_range = page(
        &conn,
        1,
        "projects",
        RecordSearch {
            raw_cf_params: vec![
                ("cf_from.handover".into(), "2024-02-29".into()),
                ("cf_to.handover".into(), "2026-06-15".into()),
            ],
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(date_range["total"], 2);

    // Broad range 0001-01-01..=9999-12-31 must match ONLY real Gregorian dates.
    conn.execute(
        "INSERT INTO projects (id, org_id, client_id, name, status, meta_json) VALUES \
         (7, 1, NULL, 'InvalidLeap', 'Active', '{\"custom_fields\":{\"handover\":\"2025-02-29\"}}'), \
         (8, 1, NULL, 'Feb30', 'Active', '{\"custom_fields\":{\"handover\":\"2026-02-30\"}}'), \
         (9, 1, NULL, 'Apr31', 'Active', '{\"custom_fields\":{\"handover\":\"2026-04-31\"}}'), \
         (10, 1, NULL, 'ZeroMonth', 'Active', '{\"custom_fields\":{\"handover\":\"2026-00-10\"}}'), \
         (11, 1, NULL, 'Month13', 'Active', '{\"custom_fields\":{\"handover\":\"2026-13-01\"}}'), \
         (12, 1, NULL, 'ZeroDay', 'Active', '{\"custom_fields\":{\"handover\":\"2026-01-00\"}}'), \
         (13, 1, NULL, 'Year0000', 'Active', '{\"custom_fields\":{\"handover\":\"0000-01-01\"}}'), \
         (14, 1, NULL, 'NonLeapCentury', 'Active', '{\"custom_fields\":{\"handover\":\"1900-02-29\"}}'), \
         (15, 1, NULL, 'LeapCentury', 'Active', '{\"custom_fields\":{\"handover\":\"2000-02-29\"}}'), \
         (16, 1, NULL, 'Trailing', 'Active', '{\"custom_fields\":{\"handover\":\"2026-06-15 \"}}'), \
         (17, 1, NULL, 'WrongTypeNum', 'Active', '{\"custom_fields\":{\"handover\":20260615}}')",
        (),
    )
    .await
    .unwrap();
    let all_valid_dates = page(
        &conn,
        1,
        "projects",
        RecordSearch {
            raw_cf_params: vec![
                ("cf_from.handover".into(), "0001-01-01".into()),
                ("cf_to.handover".into(), "9999-12-31".into()),
            ],
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(all_valid_dates["total"], 4); // ids 1 (2024-02-29), 2 (2026-06-15), 3 (2026-12-31), 15 (2000-02-29)
    let matched_ids: Vec<i64> = all_valid_dates["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["id"].as_i64().unwrap())
        .collect();
    assert_eq!(matched_ids.len(), 4);
    for expected in [1, 2, 3, 15] {
        assert!(
            matched_ids.contains(&expected),
            "missing valid date project {expected}"
        );
    }

    // Invalid number/date inputs, duplicate boundaries, reversed ranges, and type/operator mismatches rejected.
    for bad in [
        vec![("cf_min.delta".into(), "NaN".into())],
        vec![("cf_min.delta".into(), "10abc".into())],
        vec![
            ("cf_min.delta".into(), "10".into()),
            ("cf_max.delta".into(), "5".into()),
        ],
        vec![
            ("cf_min.delta".into(), "1".into()),
            ("cf_min.delta".into(), "1".into()),
        ],
        vec![("cf_from.handover".into(), "0000-01-01".into())],
        vec![("cf_from.handover".into(), "2026-02-31".into())],
        vec![("cf_from.handover".into(), "2026-06-15T00:00:00Z".into())],
        vec![
            ("cf_from.handover".into(), "2026-12-31".into()),
            ("cf_to.handover".into(), "2026-01-01".into()),
        ],
        vec![("cf_min.hazmat".into(), "1".into())],
        vec![("cf_from.delta".into(), "2026-01-01".into())],
    ] {
        assert!(
            page(
                &conn,
                1,
                "projects",
                RecordSearch {
                    raw_cf_params: bad,
                    ..Default::default()
                },
            )
            .await
            .is_err()
        );
    }
}

#[tokio::test]
async fn clients_search_matches_tax_id_and_handles_malformed_display_name() {
    let db = Builder::new_local(":memory:").build().await.unwrap();
    let conn = db.connect().unwrap();
    conn.execute("CREATE TABLE clients (id INTEGER PRIMARY KEY, org_id INTEGER, name TEXT, phone TEXT, email TEXT, status TEXT, archived_at TEXT, contact_name TEXT DEFAULT '', tax_id TEXT DEFAULT '', meta_json TEXT DEFAULT '{}')", ()).await.unwrap();
    conn.execute(
        "INSERT INTO clients (id, org_id, name, status, tax_id, meta_json) VALUES \
         (1, 1, 'Gulf Co', 'Active', 'TRN-100200300', '{\"display_name\":\"Gulf Trading\"}'), \
         (2, 1, 'Broken Co', 'Active', '', '{broken'), \
         (3, 2, 'Foreign Co', 'Active', 'TRN-100200300', '{}')",
        (),
    )
    .await
    .unwrap();
    let found = page(
        &conn,
        1,
        "clients",
        RecordSearch {
            q: Some("100200300".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(found["total"], 1);
    assert_eq!(found["data"][0]["id"], 1);
}

#[tokio::test]
async fn documents_advanced_filters_validate_currency_kind_and_overdue_days() {
    let db = Builder::new_local(":memory:").build().await.unwrap();
    let conn = db.connect().unwrap();
    rust_api::migrations::migrate(&conn).await.unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency) VALUES (1, 'one', 'One', 'AED')",
        (),
    )
    .await
    .unwrap();
    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let overdue_40 = rust_api::db::customer_accounts::add_days(&today, -40);
    let overdue_5 = rust_api::db::customer_accounts::add_days(&today, -5);
    conn.execute(
        "INSERT INTO documents (id, org_id, kind, reference, status, issue_date, due_date, currency, total_minor, balance_due_minor, retention_percent, retention_status, meta_json) VALUES \
         (1, 1, 'invoice', 'INV-1', 'approved', ?, ?, 'AED', 10000, 10000, 10, 'held', '{\"po_number\":\"PO-A\"}'), \
         (2, 1, 'invoice', 'INV-2', 'approved', ?, ?, 'AED', 20000, 20000, 0, 'held', '{\"po_number\":\"PO-B\"}'), \
         (3, 1, 'invoice', 'INV-3', 'draft', ?, ?, 'AED', 15000, 15000, 0, 'held', '{}'), \
         (4, 1, 'invoice', 'INV-4', 'paid', ?, ?, 'AED', 15000, 0, 0, 'held', '{}'), \
         (5, 1, 'quote', 'QT-1', 'open', ?, NULL, 'AED', 10000, 0, 0, 'held', '{\"po_number\":\"PO-A\"}')",
        [
            today.as_str(),
            overdue_40.as_str(),
            today.as_str(),
            overdue_5.as_str(),
            today.as_str(),
            overdue_40.as_str(),
            today.as_str(),
            overdue_40.as_str(),
            today.as_str(),
        ],
    )
    .await
    .unwrap();

    // Amount range without currency must fail validation (422).
    let no_cur = rust_api::db::documents::list_by_org_and_kind_filtered(
        &conn,
        1,
        "invoice",
        None,
        None,
        None,
        rust_api::db::documents::DocumentAdvancedFilters {
            total_min_minor: Some(5000),
            ..Default::default()
        },
        None,
        None,
        true,
    )
    .await;
    assert!(no_cur.is_err());

    // Overdue >= 30 days returns only INV-1 (excludes 5-day, draft, paid).
    let overdue = rust_api::db::documents::list_by_org_and_kind_filtered(
        &conn,
        1,
        "invoice",
        None,
        None,
        None,
        rust_api::db::documents::DocumentAdvancedFilters {
            overdue_min_days: Some(30),
            ..Default::default()
        },
        None,
        None,
        true,
    )
    .await
    .unwrap();
    assert_eq!(overdue.len(), 1);
    assert_eq!(overdue[0]["id"], 1);

    // Retention status on quote rejected.
    let bad_kind = rust_api::db::documents::list_by_org_and_kind_filtered(
        &conn,
        1,
        "quote",
        None,
        None,
        None,
        rust_api::db::documents::DocumentAdvancedFilters {
            retention_status: Some("held"),
            ..Default::default()
        },
        None,
        None,
        true,
    )
    .await;
    assert!(bad_kind.is_err());

    // Currency-scoped total range + PO number.
    let scoped = rust_api::db::documents::list_by_org_and_kind_filtered(
        &conn,
        1,
        "invoice",
        None,
        None,
        Some("PO-A"),
        rust_api::db::documents::DocumentAdvancedFilters {
            currency: Some("aed"),
            total_min_minor: Some(10000),
            total_max_minor: Some(10000),
            ..Default::default()
        },
        None,
        None,
        true,
    )
    .await
    .unwrap();
    assert_eq!(scoped.len(), 1);
    assert_eq!(scoped[0]["id"], 1);
}

#[tokio::test]
async fn payments_and_employees_filters_respect_boundaries_and_privacy() {
    let db = Builder::new_local(":memory:").build().await.unwrap();
    let conn = db.connect().unwrap();
    rust_api::migrations::migrate(&conn).await.unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency) VALUES (1, 'one', 'One', 'AED'), (2, 'two', 'Two', 'AED')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO documents (id, org_id, kind, reference, status, issue_date, currency, total_minor, balance_due_minor) VALUES \
         (1, 1, 'invoice', 'INV-1', 'approved', '2026-01-01', 'AED', 10000, 0)",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO invoice_payments (id, org_id, invoice_id, amount, amount_minor, payment_date, method) VALUES \
         (1, 1, 1, 50, 5000, '2026-10-10', 'Bank Transfer'), \
         (2, 1, 1, 50, 5000, '2026-10-25', 'Cash')",
        (),
    )
    .await
    .unwrap();

    let dated = rust_api::db::payments::list_payments(
        &conn,
        1,
        None,
        Some("2026-10-15"),
        Some("2026-10-30"),
    )
    .await
    .unwrap();
    assert_eq!(dated.len(), 1);
    assert_eq!(dated[0]["id"], 2);
    assert!(
        rust_api::db::payments::list_payments(&conn, 1, None, Some("0000-01-01"), None)
            .await
            .is_err()
    );
    assert!(
        rust_api::db::payments::list_payments(
            &conn,
            1,
            None,
            Some("2026-10-30"),
            Some("2026-10-10"),
        )
        .await
        .is_err()
    );

    // Employees search matches ordinary visible fields only; never salary, national_id, or passport_number.
    conn.execute(
        "INSERT INTO employees (id, org_id, name, email, role, department, employee_code, salary, national_id, passport_number, status) VALUES \
         (1, 1, 'Nadia Ali', 'nadia@example.test', 'Site Engineer', 'Operations', 'EMP-42', 99999, 'NID-SECRET', 'PASS-SECRET', 'Active'), \
         (2, 2, 'Nadia Foreign', 'other@example.test', 'Engineer', 'Operations', 'EMP-99', 10000, '', '', 'Active')",
        (),
    )
    .await
    .unwrap();
    let emp = rust_api::db::employees::list_employees(&conn, 1, None, Some("emp-42"), false)
        .await
        .unwrap();
    assert_eq!(emp.len(), 1);
    assert_eq!(emp[0]["id"], 1);
    for secret in ["NID-SECRET", "PASS-SECRET", "99999"] {
        let hidden = rust_api::db::employees::list_employees(&conn, 1, None, Some(secret), false)
            .await
            .unwrap();
        assert_eq!(hidden.len(), 0, "restricted value matched: {secret}");
    }
}
