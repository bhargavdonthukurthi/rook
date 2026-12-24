//! Tenancy safety net for the Rust API (the successor of the Python tenancy matrix test).
//!
//! Cross-tenant leakage is a P0 bug class, so this file drives the REAL router in-process and
//! proves, for every org-scoped route, that:
//!
//! 1. the route table is fully catalogued: every `{org_id}` route registered in
//!    `src/routes/mod.rs` has a matrix row (or an exemption with a reason);
//! 2. anonymous callers get 401 everywhere;
//! 3. users who are not members of an org are refused (403/404) on every route of that org;
//! 4. another tenant's child ids (clients, projects, documents, items, employees ...) are not
//!    readable or modifiable through your own org path, and the victim's rows stay byte-identical;
//! 5. request bodies that reference another tenant's records are refused;
//! 6. documented role floors hold on a sampled set of routes;
//! 7. list/export endpoints never contain another tenant's rows.
//!
//! See `tests/README-tenancy.md` for how to add a route row and how to run it:
//! `cargo test --test tenancy_matrix_test`.

mod tenancy_support;

use axum::http::StatusCode;
use std::collections::BTreeSet;
use tenancy_support::matrix::{self, Auth, Expect};
use tenancy_support::{
    ADMIN_A, CASHIER_A, Harness, MEMBER_A, ORG_PREFIX, OUTSIDER, OWNER_A, OWNER_B, TENANT_A,
    TENANT_B, Tenant, VIEWER_A, actor_for_role, fill_path, fingerprint, first_diff, leaks_by_ref,
    ordered_org_routes, org_url, registered_routes, tenant_vals, user_fingerprint,
};

/// `(attacker user, attacker's tenant, victim tenant)` for both directions.
fn attack_pairs() -> [(i64, &'static Tenant, &'static Tenant); 2] {
    [
        (OWNER_A, &TENANT_A, &TENANT_B),
        (OWNER_B, &TENANT_B, &TENANT_A),
    ]
}

#[tokio::test]
async fn letter_drafts_are_isolated_and_reject_stale_updates() {
    let harness = Harness::new().await;
    let root = org_url("/letters/drafts", TENANT_A.org_id, &TENANT_A);
    let created = harness
        .call(
            "POST",
            &root,
            Some(OWNER_A),
            Some(r#"{"title":"Draft","document":{"body":"private"}}"#),
        )
        .await;
    assert_eq!(created.status, StatusCode::OK, "{}", created.text);
    let json: serde_json::Value = serde_json::from_str(&created.text).unwrap();
    let id = json["id"].as_i64().unwrap();
    let url = format!("{root}/{id}");
    let changed = harness
        .call(
            "PUT",
            &url,
            Some(OWNER_A),
            Some(r#"{"title":"Changed","document":{"body":"updated"},"revision":1}"#),
        )
        .await;
    assert_eq!(changed.status, StatusCode::OK, "{}", changed.text);
    let stale = harness
        .call(
            "PUT",
            &url,
            Some(OWNER_A),
            Some(r#"{"title":"Stale","document":{},"revision":1}"#),
        )
        .await;
    assert_eq!(stale.status, StatusCode::CONFLICT);
    let foreign = format!(
        "{}/{id}",
        org_url("/letters/drafts", TENANT_B.org_id, &TENANT_B)
    );
    let denied = harness.call("GET", &foreign, Some(OWNER_B), None).await;
    assert_eq!(denied.status, StatusCode::NOT_FOUND);
    let loaded = harness.call("GET", &url, Some(OWNER_A), None).await;
    assert!(loaded.text.contains("updated"));
    harness.conn().execute("INSERT INTO letters (id, org_id, letter_type, issue_date, subject, created_by_user_id) VALUES (?, ?, 'custom', '2026-01-01', 'Final', ?)", (98766_i64, TENANT_A.org_id, OWNER_A)).await.unwrap();
    let completion = format!("{url}/complete");
    let body = r#"{"letter_id":98766,"revision":2}"#;
    // The legacy endpoint cannot finalize an unrelated letter after creation.
    let rejected = harness
        .call("POST", &completion, Some(OWNER_A), Some(body))
        .await;
    assert_eq!(rejected.status, StatusCode::CONFLICT, "{}", rejected.text);
    let still_active = harness.call("GET", &url, Some(OWNER_A), None).await;
    assert_eq!(still_active.status, StatusCode::OK, "{}", still_active.text);

    // Finalize the current revision atomically through the multipart creation API.
    use tower::ServiceExt;
    let metadata = r#"{"candidate_name":"Ada","letter_type":"custom","issue_date":"2026-01-01","subject":"Final","signatory_name":"","signatory_title":"","details":""}"#;
    let multipart = format!(
        "--boundary\r\nContent-Disposition: form-data; name=\"metadata\"\r\n\r\n{metadata}\r\n--boundary\r\nContent-Disposition: form-data; name=\"draft_id\"\r\n\r\n{id}\r\n--boundary\r\nContent-Disposition: form-data; name=\"draft_revision\"\r\n\r\n2\r\n--boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"letter.pdf\"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.7\r\n--boundary--\r\n"
    );
    let request = axum::http::Request::builder()
        .method("POST")
        .uri(org_url("/letters", TENANT_A.org_id, &TENANT_A))
        .header(
            "Authorization",
            format!("Bearer {}", tenancy_support::token_for(OWNER_A)),
        )
        .header("Content-Type", "multipart/form-data; boundary=boundary")
        .header("Idempotency-Key", "finalize-isolated-draft")
        .body(axum::body::Body::from(multipart))
        .unwrap();
    let response = harness.app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = {
        use http_body_util::BodyExt;
        response.into_body().collect().await.unwrap().to_bytes()
    };
    assert_eq!(
        status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&bytes)
    );
    let finalized: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let body = serde_json::json!({ "letter_id": finalized["id"], "revision": 2 }).to_string();
    // The legacy endpoint now only confirms an already-established association.
    let completed = harness
        .call("POST", &completion, Some(OWNER_A), Some(&body))
        .await;
    assert_eq!(completed.status, StatusCode::OK, "{}", completed.text);
    let retry = harness
        .call("POST", &completion, Some(OWNER_A), Some(&body))
        .await;
    assert_eq!(retry.status, StatusCode::OK);
    let list = harness.call("GET", &root, Some(OWNER_A), None).await;
    assert!(!list.text.contains("Changed"));
    let another = harness
        .call(
            "POST",
            &root,
            Some(OWNER_A),
            Some(r#"{"title":"Cleanup","document":{}}"#),
        )
        .await;
    let another_json: serde_json::Value = serde_json::from_str(&another.text).unwrap();
    let another_url = format!("{root}/{}", another_json["id"].as_i64().unwrap());
    assert_eq!(
        harness
            .call("DELETE", &another_url, Some(OWNER_A), None)
            .await
            .status,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        harness
            .call(
                "POST",
                &format!("{another_url}/archive"),
                Some(OWNER_A),
                None
            )
            .await
            .status,
        StatusCode::OK
    );
    assert!(
        harness
            .call("GET", &format!("{root}?archived=true"), Some(OWNER_A), None)
            .await
            .text
            .contains("Cleanup")
    );
    assert_eq!(
        harness
            .call(
                "POST",
                &format!("{another_url}/restore"),
                Some(OWNER_A),
                None
            )
            .await
            .status,
        StatusCode::OK
    );
    assert_eq!(
        harness
            .call(
                "POST",
                &format!("{another_url}/archive"),
                Some(OWNER_A),
                None
            )
            .await
            .status,
        StatusCode::OK
    );
    assert_eq!(
        harness
            .call("DELETE", &another_url, Some(OWNER_A), None)
            .await
            .status,
        StatusCode::NO_CONTENT
    );
}

#[tokio::test]
async fn finalized_composer_documents_cannot_be_overwritten() {
    let harness = Harness::new().await;
    let conn = harness.conn();
    conn.execute("INSERT INTO letters (id, org_id, letter_type, issue_date, subject, meta_json) VALUES (?, ?, 'custom', '2026-01-01', 'Original', ?)", (98765_i64, TENANT_A.org_id, r#"{"composer":{"template_snapshot":{}}}"#)).await.unwrap();
    let url = format!("{}/98765", org_url("/letters", TENANT_A.org_id, &TENANT_A));
    use tower::ServiceExt;
    let request = axum::http::Request::builder()
        .method("PUT")
        .uri(&url)
        .header(
            "Authorization",
            format!("Bearer {}", tenancy_support::token_for(OWNER_A)),
        )
        .header("Content-Type", "multipart/form-data; boundary=empty")
        .body(axum::body::Body::from("--empty--\r\n"))
        .unwrap();
    let response = harness.app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);
}

#[tokio::test]
async fn letter_creation_retries_return_the_same_record() {
    use axum::{body::Body, http::Request};
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    let harness = Harness::new().await;
    let url = org_url("/letters", TENANT_A.org_id, &TENANT_A);
    let metadata = r#"{"candidate_name":"Ada","letter_type":"custom","issue_date":"2026-01-01","subject":"Test","signatory_name":"","signatory_title":"","details":""}"#;
    let send = |metadata: &str| {
        let body = format!(
            "--boundary\r\nContent-Disposition: form-data; name=\"metadata\"\r\n\r\n{metadata}\r\n--boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"letter.pdf\"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.7\r\n--boundary--\r\n"
        );
        let req = Request::builder()
            .method("POST")
            .uri(&url)
            .header(
                "Authorization",
                format!("Bearer {}", tenancy_support::token_for(OWNER_A)),
            )
            .header("Content-Type", "multipart/form-data; boundary=boundary")
            .header("Idempotency-Key", "retry-test")
            .body(Body::from(body))
            .unwrap();
        harness.app.clone().oneshot(req)
    };
    let first = send(metadata).await.unwrap();
    assert_eq!(first.status(), StatusCode::OK);
    let first_body = first.into_body().collect().await.unwrap().to_bytes();
    let second = send(metadata).await.unwrap();
    assert_eq!(second.status(), StatusCode::OK);
    let second_body = second.into_body().collect().await.unwrap().to_bytes();
    let first_json: serde_json::Value = serde_json::from_slice(&first_body).unwrap();
    let second_json: serde_json::Value = serde_json::from_slice(&second_body).unwrap();
    assert_eq!(first_json["id"], second_json["id"]);
    let changed = send(&metadata.replace("Test", "Changed")).await.unwrap();
    assert_eq!(changed.status(), StatusCode::CONFLICT);
}

fn assert_no_failures(title: &str, checked: usize, failures: &[String]) {
    assert!(
        failures.is_empty(),
        "{}: {} of {} checks failed (first 60 shown):\n{}",
        title,
        failures.len(),
        checked,
        failures
            .iter()
            .take(60)
            .cloned()
            .collect::<Vec<String>>()
            .join("\n")
    );
}

fn check_table_row(
    catalogued: &BTreeSet<(String, String)>,
    table: &str,
    method: &str,
    suffix: &str,
    problems: &mut Vec<String>,
) {
    let bare = suffix.split('?').next().unwrap_or("");
    let key = (method.to_string(), format!("{}{}", ORG_PREFIX, bare));
    if !catalogued.contains(&key) {
        problems.push(format!(
            "{} row `{} {}` does not match any route in ORG_ROUTES",
            table, method, suffix
        ));
    }
}

// ---------------------------------------------------------------------------------------------
// 1. Route coverage
// ---------------------------------------------------------------------------------------------

#[test]
fn route_table_is_fully_catalogued() {
    let registered = registered_routes();
    let mut catalogued: BTreeSet<(String, String)> = BTreeSet::new();
    let mut problems: Vec<String> = Vec::new();

    for (method, suffix) in matrix::ORG_ROUTES {
        let key = (method.to_string(), format!("{}{}", ORG_PREFIX, suffix));
        if !catalogued.insert(key.clone()) {
            problems.push(format!("duplicate ORG_ROUTES row: {} {}", key.0, key.1));
        }
    }
    for (method, path, _auth, reason) in matrix::EXEMPT_ROUTES {
        if path.contains("{org_id}") {
            problems.push(format!(
                "EXEMPT_ROUTES row {} {} is org-scoped; move it to ORG_ROUTES",
                method, path
            ));
        }
        if reason.trim().is_empty() {
            problems.push(format!(
                "EXEMPT_ROUTES row {} {} has no reason",
                method, path
            ));
        }
        let key = (method.to_string(), path.to_string());
        if !catalogued.insert(key.clone()) {
            problems.push(format!("duplicate matrix row: {} {}", key.0, key.1));
        }
    }

    for (method, path) in &registered {
        if path.contains("{org_id}") && !path.starts_with(ORG_PREFIX) {
            problems.push(format!(
                "route {} {} is org-scoped but outside the `{}` prefix the matrix understands",
                method, path, ORG_PREFIX
            ));
        }
    }
    for missing in registered.difference(&catalogued) {
        problems.push(format!(
            "NEW ROUTE WITHOUT A TENANCY MATRIX ROW: {} {}  (add it to ORG_ROUTES, or to \
             EXEMPT_ROUTES with a reason, in tests/tenancy_support/matrix.rs)",
            missing.0, missing.1
        ));
    }
    for stale in catalogued.difference(&registered) {
        problems.push(format!(
            "STALE MATRIX ROW (no such route in src/routes/mod.rs): {} {}",
            stale.0, stale.1
        ));
    }

    let org_rows: BTreeSet<(String, String)> = matrix::ORG_ROUTES
        .iter()
        .map(|(m, s)| (m.to_string(), format!("{}{}", ORG_PREFIX, s)))
        .collect();
    for (method, suffix, _, _) in matrix::CROSS_ID_ROWS {
        check_table_row(&org_rows, "CROSS_ID_ROWS", method, suffix, &mut problems);
    }
    for (method, suffix, _) in matrix::CROSS_REF_ROWS {
        check_table_row(&org_rows, "CROSS_REF_ROWS", method, suffix, &mut problems);
    }
    for (method, suffix, _, _) in matrix::ROLE_FLOOR_ROWS {
        check_table_row(&org_rows, "ROLE_FLOOR_ROWS", method, suffix, &mut problems);
    }

    assert!(
        problems.is_empty(),
        "tenancy route table is out of sync with src/routes/mod.rs:\n{}",
        problems.join("\n")
    );
}

// ---------------------------------------------------------------------------------------------
// 2. Unauthenticated
// ---------------------------------------------------------------------------------------------

#[tokio::test]
async fn anonymous_requests_get_401_on_every_authenticated_route() {
    let h = Harness::new().await;
    let mut failures: Vec<String> = Vec::new();
    let mut checked = 0usize;

    for (method, suffix) in ordered_org_routes() {
        let url = org_url(suffix, TENANT_A.org_id, &TENANT_A);
        let resp = h.call(method, &url, None, None).await;
        checked += 1;
        if resp.status != StatusCode::UNAUTHORIZED {
            failures.push(format!(
                "{} {} -> {} (wanted 401) body: {}",
                method,
                url,
                resp.status,
                resp.snippet()
            ));
        }
    }

    for (method, path, auth, _reason) in matrix::EXEMPT_ROUTES {
        if *auth != Auth::Bearer {
            continue;
        }
        let url = fill_path(path, &[]);
        let resp = h.call(method, &url, None, None).await;
        checked += 1;
        if resp.status != StatusCode::UNAUTHORIZED {
            failures.push(format!(
                "{} {} (user-scoped) -> {} (wanted 401) body: {}",
                method,
                url,
                resp.status,
                resp.snippet()
            ));
        }
    }

    assert_no_failures("anonymous requests", checked, &failures);
}

// ---------------------------------------------------------------------------------------------
// 3. Foreign org
// ---------------------------------------------------------------------------------------------

#[tokio::test]
async fn non_members_are_refused_on_every_org_route() {
    let h = Harness::new().await;
    let mut failures: Vec<String> = Vec::new();
    let mut checked = 0usize;

    // (target org, callers that are NOT members of it)
    let scenarios: [(&Tenant, Vec<(&str, i64)>); 2] = [
        (
            &TENANT_A,
            vec![("owner of org B", OWNER_B), ("user with no org", OUTSIDER)],
        ),
        (
            &TENANT_B,
            vec![
                ("owner of org A", OWNER_A),
                ("admin of org A", ADMIN_A),
                ("member of org A", MEMBER_A),
                ("viewer of org A", VIEWER_A),
                ("cashier of org A", CASHIER_A),
                ("user with no org", OUTSIDER),
            ],
        ),
    ];

    for (target, callers) in scenarios.iter() {
        for (method, suffix) in ordered_org_routes() {
            let url = org_url(suffix, target.org_id, target);
            for (who, user) in callers.iter() {
                let resp = h.call(method, &url, Some(*user), None).await;
                checked += 1;
                let refused =
                    resp.status == StatusCode::NOT_FOUND || resp.status == StatusCode::FORBIDDEN;
                if !refused || !resp.has_app_error_body() {
                    failures.push(format!(
                        "{} {} as {} -> {} (wanted 403/404 from the app) body: {}",
                        method,
                        url,
                        who,
                        resp.status,
                        resp.snippet()
                    ));
                }
                if resp.text.contains(target.tag) {
                    failures.push(format!(
                        "{} {} as {} leaked {} data: {}",
                        method,
                        url,
                        who,
                        target.tag,
                        resp.snippet()
                    ));
                }
            }
        }
    }

    // Nothing above may have changed either tenant.
    let conn = h.conn();
    for tenant in [&TENANT_A, &TENANT_B] {
        let fp = fingerprint(&conn, tenant.org_id).await;
        assert!(
            fp.contains(&format!("{}-client", tenant.tag)),
            "{} fixture lost its client row during the non-member run",
            tenant.tag
        );
    }

    assert_no_failures("non-member requests", checked, &failures);
}

// ---------------------------------------------------------------------------------------------
// 4. Foreign child ids
// ---------------------------------------------------------------------------------------------

#[tokio::test]
async fn other_tenants_child_ids_are_unreachable_and_unmodified() {
    let h = Harness::new().await;
    let conn = h.conn();
    let mut failures: Vec<String> = Vec::new();
    let mut checked = 0usize;

    for (user, attacker, victim) in attack_pairs() {
        let mut current = format!(
            "{}{}",
            fingerprint(&conn, victim.org_id).await,
            user_fingerprint(&conn, victim.owner).await
        );

        for (method, suffix, body, expect) in matrix::CROSS_ID_ROWS {
            // The caller's own org in the path, the victim's record ids in the placeholders.
            let url = org_url(suffix, attacker.org_id, victim);
            let resp = h.call(method, &url, Some(user), *body).await;
            checked += 1;
            let label = format!(
                "{} {} (ids of {} via {})",
                method, url, victim.tag, attacker.tag
            );

            let status_ok = match expect {
                Expect::NotFound => resp.status == StatusCode::NOT_FOUND,
                Expect::Refused => resp.status.is_client_error(),
                Expect::NoEffect => !resp.status.is_server_error(),
            };
            if !status_ok {
                failures.push(format!(
                    "{} -> {} (wanted {:?}) body: {}",
                    label,
                    resp.status,
                    expect,
                    resp.snippet()
                ));
            }
            if resp.text.contains(victim.tag) {
                failures.push(format!(
                    "{} LEAKED {} data: {}",
                    label,
                    victim.tag,
                    resp.snippet()
                ));
            }

            if *method != "GET" {
                let now = format!(
                    "{}{}",
                    fingerprint(&conn, victim.org_id).await,
                    user_fingerprint(&conn, victim.owner).await
                );
                if now != current {
                    failures.push(format!(
                        "{} MODIFIED {} data (status {}):\n{}",
                        label,
                        victim.tag,
                        resp.status,
                        first_diff(&current, &now)
                    ));
                    current = now;
                }
            }
        }
    }

    assert_no_failures("cross-tenant child ids", checked, &failures);
}

// ---------------------------------------------------------------------------------------------
// 5. Foreign references in request bodies
// ---------------------------------------------------------------------------------------------

#[tokio::test]
async fn bodies_that_reference_other_tenants_records_are_refused() {
    let h = Harness::new().await;
    let conn = h.conn();
    let mut failures: Vec<String> = Vec::new();
    let mut checked = 0usize;

    for (user, attacker, victim) in attack_pairs() {
        for (method, suffix, body) in matrix::CROSS_REF_ROWS {
            let url = org_url(suffix, attacker.org_id, attacker);
            let payload = body
                .replace("@CLIENT@", &victim.client.to_string())
                .replace("@PROJECT@", &victim.project.to_string())
                .replace("@OWN_CLIENT@", &attacker.client.to_string())
                .replace("@OWN_PROJECT@", &attacker.project.to_string());
            let resp = h
                .call(method, &url, Some(user), Some(payload.as_str()))
                .await;
            checked += 1;
            if !resp.status.is_client_error() {
                failures.push(format!(
                    "{} {} body {} -> {} (wanted 4xx) response: {}",
                    method,
                    url,
                    payload,
                    resp.status,
                    resp.snippet()
                ));
            }
            if resp.text.contains(victim.tag) {
                failures.push(format!(
                    "{} {} leaked {} data: {}",
                    method,
                    url,
                    victim.tag,
                    resp.snippet()
                ));
            }
        }

        let mut dangling = leaks_by_ref(
            &conn,
            attacker.org_id,
            &[
                "projects",
                "documents",
                "contracts",
                "recurring_schedules",
                "account_entries",
                "goods_ledger_entries",
                "letters",
            ],
            "client_id",
            victim.client,
        )
        .await;
        dangling.extend(
            leaks_by_ref(
                &conn,
                attacker.org_id,
                &["documents", "contracts", "recurring_schedules"],
                "project_id",
                victim.project,
            )
            .await,
        );
        checked += 1;
        if !dangling.is_empty() {
            failures.push(format!(
                "org of {} now holds rows pointing at {}'s records: {}",
                attacker.tag,
                victim.tag,
                dangling.join(", ")
            ));
        }
    }

    assert_no_failures("cross-tenant body references", checked, &failures);
}

#[tokio::test]
async fn recurring_invoice_validates_optional_project() {
    let h = Harness::new().await;
    let url = org_url("/recurring-invoices", TENANT_A.org_id, &TENANT_A);
    for (project, expected) in [
        ("null".to_string(), StatusCode::CREATED),
        (TENANT_A.project.to_string(), StatusCode::CREATED),
        (TENANT_B.project.to_string(), StatusCode::NOT_FOUND),
        ("999999".to_string(), StatusCode::NOT_FOUND),
    ] {
        let body = format!(
            r#"{{"client_id":{},"project_id":{},"title":"x","next_run_date":"2030-01-01","lines":[{{"description":"d","quantity":1,"unit_price_minor":100}}]}}"#,
            TENANT_A.client, project
        );
        let resp = h.call("POST", &url, Some(OWNER_A), Some(&body)).await;
        assert_eq!(
            resp.status,
            expected,
            "project {project}: {}",
            resp.snippet()
        );
    }
    let conn = h.conn();
    let mut rows = conn
        .query(
            "SELECT COUNT(*) FROM recurring_schedules WHERE org_id = 1",
            (),
        )
        .await
        .unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        2
    );
}

#[tokio::test]
async fn recurring_invoice_rejects_legacy_foreign_project_on_generation() {
    let h = Harness::new().await;
    let conn = h.conn();
    conn.execute(
        "INSERT INTO recurring_schedules (id, org_id, client_id, project_id, title, next_run_date) VALUES (900, 1, 101, 202, 'legacy', '2030-01-01')",
        (),
    )
    .await
    .unwrap();
    let url = org_url(
        "/recurring-invoices/900/generate",
        TENANT_A.org_id,
        &TENANT_A,
    );
    let resp = h.call("POST", &url, Some(OWNER_A), None).await;
    assert_eq!(resp.status, StatusCode::NOT_FOUND, "{}", resp.snippet());
    let mut rows = conn
        .query(
            "SELECT COUNT(*) FROM documents WHERE org_id = 1 AND project_id = 202",
            (),
        )
        .await
        .unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        0
    );
}

#[tokio::test]
async fn recurring_invoice_uses_document_sequence_and_currency() {
    let h = Harness::new().await;
    let conn = h.conn();
    conn.execute(
        "UPDATE orgs SET currency = 'KWD', next_invoice_number = 8 WHERE id = 1",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        r#"INSERT INTO recurring_schedules
           (id, org_id, client_id, title, next_run_date, due_days, tax_rate, lines_json)
           VALUES (900, 1, 101, 'Retainer', '2030-01-01', 30, 10,
                   '[{"description":"Service","quantity":2,"unit_price_minor":12345}]')"#,
        (),
    )
    .await
    .unwrap();
    let url = org_url(
        "/recurring-invoices/900/generate",
        TENANT_A.org_id,
        &TENANT_A,
    );
    for (reference, issue_date) in [("INV-0008", "2030-01-01"), ("INV-0009", "2030-02-01")] {
        let resp = h.call("POST", &url, Some(OWNER_A), None).await;
        assert_eq!(resp.status, StatusCode::CREATED, "{}", resp.snippet());
        let body: serde_json::Value = serde_json::from_str(&resp.text).unwrap();
        assert_eq!(body["reference_no"], "");
        let id = body["document_id"].as_i64().unwrap();
        let mut rows = conn
            .query(
                "SELECT reference, currency, total_minor, issue_date FROM documents WHERE org_id = 1 AND id = ?",
                [id],
            )
            .await
            .unwrap();
        let row = rows.next().await.unwrap().unwrap();
        assert_eq!(row.get::<String>(0).unwrap(), "");
        assert_eq!(row.get::<String>(1).unwrap(), "KWD");
        assert_eq!(row.get::<i64>(2).unwrap(), 27159);
        assert_eq!(row.get::<String>(3).unwrap(), issue_date);
        while rows.next().await.unwrap().is_some() {}
        let prepare_url = org_url(
            &format!("/documents/{id}/reference"),
            TENANT_A.org_id,
            &TENANT_A,
        );
        let prepared = h.call("POST", &prepare_url, Some(OWNER_A), None).await;
        assert!(prepared.status.is_success(), "{}", prepared.snippet());
        let prepared: serde_json::Value = serde_json::from_str(&prepared.text).unwrap();
        assert_eq!(prepared["reference"], reference);
    }
}

#[tokio::test]
async fn recurring_invoice_failure_does_not_advance_schedule_or_sequence() {
    let h = Harness::new().await;
    let conn = h.conn();
    conn.execute("UPDATE orgs SET next_invoice_number = 8 WHERE id = 1", ())
        .await
        .unwrap();
    conn.execute(
        r#"INSERT INTO recurring_schedules
           (id, org_id, client_id, title, next_run_date, lines_json)
           VALUES (900, 1, 101, 'Retainer', '2030-01-01',
                   '[{"description":"Service","quantity":1,"unit_price_minor":100}]')"#,
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "CREATE TRIGGER fail_recurring_event BEFORE INSERT ON events WHEN NEW.event_type = 'recurring.invoice_generated' BEGIN SELECT RAISE(ABORT, 'test failure'); END",
        (),
    )
    .await
    .unwrap();
    let url = org_url(
        "/recurring-invoices/900/generate",
        TENANT_A.org_id,
        &TENANT_A,
    );
    let resp = h.call("POST", &url, Some(OWNER_A), None).await;
    assert_eq!(
        resp.status,
        StatusCode::INTERNAL_SERVER_ERROR,
        "{}",
        resp.snippet()
    );
    let mut rows = conn
        .query(
            "SELECT next_invoice_number, (SELECT next_run_date FROM recurring_schedules WHERE org_id = 1 AND id = 900), (SELECT COUNT(*) FROM documents WHERE org_id = 1 AND reference = 'INV-0008') FROM orgs WHERE id = 1",
            (),
        )
        .await
        .unwrap();
    let row = rows.next().await.unwrap().unwrap();
    assert_eq!(row.get::<i64>(0).unwrap(), 8);
    assert_eq!(row.get::<String>(1).unwrap(), "2030-01-01");
    assert_eq!(row.get::<i64>(2).unwrap(), 0);
    while rows.next().await.unwrap().is_some() {}
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn customer_payment_numbering_is_atomic() {
    let h = Harness::new().await;
    let conn = h.conn();
    conn.execute(
        "CREATE TRIGGER fail_payment_event BEFORE INSERT ON events WHEN NEW.event_type = 'account.payment_recorded' BEGIN SELECT RAISE(ABORT, 'test failure'); END",
        (),
    )
    .await
    .unwrap();
    let url = org_url(
        "/customer-accounts/{client_id}/payments",
        TENANT_A.org_id,
        &TENANT_A,
    );
    let body = r#"{"entry_date":"2030-01-01","amount_minor":100,"method":"cash"}"#;
    let failed = h.call("POST", &url, Some(OWNER_A), Some(body)).await;
    assert_eq!(
        failed.status,
        StatusCode::INTERNAL_SERVER_ERROR,
        "{}",
        failed.snippet()
    );
    let mut rows = conn
        .query(
            "SELECT COUNT(*) FROM account_entries WHERE org_id = 1 AND entry_type = 'PAYMENT'",
            (),
        )
        .await
        .unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        0
    );
    while rows.next().await.unwrap().is_some() {}
    conn.execute("DROP TRIGGER fail_payment_event", ())
        .await
        .unwrap();

    let (first, second) = tokio::join!(
        h.call("POST", &url, Some(OWNER_A), Some(body)),
        h.call("POST", &url, Some(OWNER_A), Some(body))
    );
    assert!(first.status.is_success(), "{}", first.snippet());
    assert!(second.status.is_success(), "{}", second.snippet());
    let mut rows = conn
        .query(
            "SELECT reference_no FROM account_entries WHERE org_id = 1 AND entry_type = 'PAYMENT' ORDER BY reference_no",
            (),
        )
        .await
        .unwrap();
    let mut refs = Vec::new();
    while let Some(row) = rows.next().await.unwrap() {
        refs.push(row.get::<String>(0).unwrap());
    }
    assert_eq!(refs, ["R-000001", "R-000002"]);
    conn.execute(
        "DELETE FROM account_entries WHERE org_id = 1 AND reference_no = 'R-000002'",
        (),
    )
    .await
    .unwrap();
    let reused = r#"{"entry_date":"2030-01-01","amount_minor":100,"method":"cash","reference_no":"R-000002"}"#;
    let response = h.call("POST", &url, Some(OWNER_A), Some(reused)).await;
    assert_eq!(
        response.status,
        StatusCode::CONFLICT,
        "{}",
        response.snippet()
    );
    let response = h.call("POST", &url, Some(OWNER_A), Some(body)).await;
    assert!(response.status.is_success(), "{}", response.snippet());
    let value: serde_json::Value = serde_json::from_str(&response.text).unwrap();
    assert_eq!(value["reference_no"], "R-000003");
}

#[tokio::test]
async fn sku_suggestions_use_imported_and_deleted_item_history() {
    let h = Harness::new().await;
    let conn = h.conn();
    let import_url = org_url("/items/import", TENANT_A.org_id, &TENANT_A);
    let body = r#"{"rows":[{"name":"Wood A","category":"Lumber","price_minor":100},{"name":"Wood B","category":"Lumber","price_minor":100}]}"#;
    let response = h.call("POST", &import_url, Some(OWNER_A), Some(body)).await;
    assert!(response.status.is_success(), "{}", response.snippet());
    conn.execute(
        "DELETE FROM items WHERE org_id = 1 AND category = 'Lumber'",
        (),
    )
    .await
    .unwrap();
    let suggest_url = format!(
        "{}?category=Lumber",
        org_url("/items/suggest-sku", TENANT_A.org_id, &TENANT_A)
    );
    let response = h.call("GET", &suggest_url, Some(OWNER_A), None).await;
    assert!(response.status.is_success(), "{}", response.snippet());
    let result: serde_json::Value = serde_json::from_str(&response.text).unwrap();
    assert_eq!(result["sku"], "LUM-0003");
}

#[tokio::test]
async fn payment_application_numbers_remain_unique_after_deletion() {
    let h = Harness::new().await;
    let conn = h.conn();
    let baseline_url = org_url(
        "/contracts/{contract_id}/payment-applications/next-baseline",
        TENANT_A.org_id,
        &TENANT_A,
    );
    let response = h.call("GET", &baseline_url, Some(OWNER_A), None).await;
    assert!(response.status.is_success(), "{}", response.snippet());
    let baseline: serde_json::Value = serde_json::from_str(&response.text).unwrap();
    assert_eq!(baseline["application_number"], 1);
    assert!(baseline["reference"].as_str().unwrap().ends_with("/001"));
    let url = org_url("/payment-applications", TENANT_A.org_id, &TENANT_A);
    let payload = serde_json::json!({
        "project_id": TENANT_A.project,
        "contract_id": TENANT_A.contract,
        "application_number": 1,
        "reference": baseline["reference"],
        "issue_date": "2030-01-01",
        "client_name": "Client",
        "project_name": "Project",
        "status": "draft"
    });
    let body = payload.to_string();
    let response = h.call("POST", &url, Some(OWNER_A), Some(&body)).await;
    assert!(response.status.is_success(), "{}", response.snippet());
    conn.execute("DELETE FROM payment_applications WHERE org_id = 1", ())
        .await
        .unwrap();
    let response = h.call("POST", &url, Some(OWNER_A), Some(&body)).await;
    assert_eq!(
        response.status,
        StatusCode::CONFLICT,
        "{}",
        response.snippet()
    );
    let response = h.call("GET", &baseline_url, Some(OWNER_A), None).await;
    assert!(response.status.is_success(), "{}", response.snippet());
    let baseline: serde_json::Value = serde_json::from_str(&response.text).unwrap();
    assert_eq!(baseline["application_number"], 2);
    assert!(baseline["reference"].as_str().unwrap().ends_with("/002"));
}

#[tokio::test]
async fn payroll_run_numbers_are_sequential_within_period() {
    let h = Harness::new().await;
    let conn = h.conn();
    let url = org_url("/payroll-runs", TENANT_A.org_id, &TENANT_A);
    let body = r#"{"title":"January payroll","period_start":"2030-01-01","period_end":"2030-01-31","pay_date":"2030-02-01","currency":"USD"}"#;
    let response = h.call("POST", &url, Some(OWNER_A), Some(body)).await;
    assert!(response.status.is_success(), "{}", response.snippet());
    let result: serde_json::Value = serde_json::from_str(&response.text).unwrap();
    assert_eq!(result["run_number"], "PAY-2030-01-0001");
    conn.execute(
        "DELETE FROM payroll_runs WHERE org_id = 1 AND run_number = 'PAY-2030-01-0001'",
        (),
    )
    .await
    .unwrap();
    let duplicate = r#"{"title":"January payroll","period_start":"2030-01-01","period_end":"2030-01-31","pay_date":"2030-02-01","currency":"USD","run_number":"PAY-2030-01-0001"}"#;
    let response = h.call("POST", &url, Some(OWNER_A), Some(duplicate)).await;
    assert_eq!(
        response.status,
        StatusCode::CONFLICT,
        "{}",
        response.snippet()
    );
    let response = h.call("POST", &url, Some(OWNER_A), Some(body)).await;
    assert!(response.status.is_success(), "{}", response.snippet());
    let result: serde_json::Value = serde_json::from_str(&response.text).unwrap();
    assert_eq!(result["run_number"], "PAY-2030-01-0002");
}

#[tokio::test]
async fn employee_codes_survive_edits_and_deletion() {
    let h = Harness::new().await;
    let conn = h.conn();
    let url = org_url("/employees", TENANT_A.org_id, &TENANT_A);
    let body = r#"{"name":"New employee"}"#;
    let response = h.call("POST", &url, Some(OWNER_A), Some(body)).await;
    assert!(response.status.is_success(), "{}", response.snippet());
    let result: serde_json::Value = serde_json::from_str(&response.text).unwrap();
    assert_eq!(result["employee_code"], "EMP-0001");
    let id = result["id"].as_i64().unwrap();
    let edit_url = format!("{url}/{id}");
    let response = h.call("PUT", &edit_url, Some(OWNER_A), Some(body)).await;
    assert!(response.status.is_success(), "{}", response.snippet());
    let result: serde_json::Value = serde_json::from_str(&response.text).unwrap();
    assert_eq!(result["employee_code"], "EMP-0001");

    let edited = r#"{"name":"New employee","employee_code":"emp-0042"}"#;
    let response = h.call("PUT", &edit_url, Some(OWNER_A), Some(edited)).await;
    assert!(response.status.is_success(), "{}", response.snippet());
    conn.execute("DELETE FROM employees WHERE org_id = 1 AND id = ?", [id])
        .await
        .unwrap();
    let duplicate = r#"{"name":"Another employee","employee_code":"emp-0001"}"#;
    let response = h.call("POST", &url, Some(OWNER_A), Some(duplicate)).await;
    assert_eq!(
        response.status,
        StatusCode::CONFLICT,
        "{}",
        response.snippet()
    );
    let response = h.call("POST", &url, Some(OWNER_A), Some(body)).await;
    assert!(response.status.is_success(), "{}", response.snippet());
    let result: serde_json::Value = serde_json::from_str(&response.text).unwrap();
    assert_eq!(result["employee_code"], "EMP-0043");
}

#[tokio::test]
async fn employee_financial_references_are_not_reused_after_deletion() {
    let h = Harness::new().await;
    let conn = h.conn();
    for (route, table, field, prefix, payload) in [
        (
            "/employees/{employee_id}/advances",
            "employee_advances",
            "advance_number",
            "ADV-",
            serde_json::json!({"amount_minor":100,"currency":"USD"}),
        ),
        (
            "/employees/{employee_id}/loans",
            "employee_loans",
            "loan_number",
            "LN-",
            serde_json::json!({"principal_minor":100,"currency":"USD"}),
        ),
        (
            "/employees/{employee_id}/reimbursements",
            "employee_reimbursements",
            "claim_number",
            "EXP-",
            serde_json::json!({"expense_date":"2030-01-01","amount_minor":100,"currency":"USD"}),
        ),
    ] {
        let url = org_url(route, TENANT_A.org_id, &TENANT_A);
        let body = payload.to_string();
        let response = h.call("POST", &url, Some(OWNER_A), Some(&body)).await;
        assert!(response.status.is_success(), "{}", response.snippet());
        let result: serde_json::Value = serde_json::from_str(&response.text).unwrap();
        assert_eq!(result[field], format!("{prefix}1"));
        conn.execute(&format!("DELETE FROM {table} WHERE org_id = 1"), ())
            .await
            .unwrap();
        let mut duplicate = payload.clone();
        duplicate[field] = serde_json::json!(format!("{prefix}1"));
        let duplicate = duplicate.to_string();
        let response = h.call("POST", &url, Some(OWNER_A), Some(&duplicate)).await;
        assert_eq!(
            response.status,
            StatusCode::CONFLICT,
            "{}",
            response.snippet()
        );
        let response = h.call("POST", &url, Some(OWNER_A), Some(&body)).await;
        assert!(response.status.is_success(), "{}", response.snippet());
        let result: serde_json::Value = serde_json::from_str(&response.text).unwrap();
        assert_eq!(result[field], format!("{prefix}2"));
    }
}

#[tokio::test]
async fn supplier_references_survive_deletion_and_remain_tenant_scoped() {
    let h = Harness::new().await;
    let conn = h.conn();
    let bills = org_url("/suppliers/{supplier_id}/bills", TENANT_A.org_id, &TENANT_A);
    let bill = r#"{"entry_date":"2030-01-01","amount_minor":100,"paid_now_minor":50}"#;
    let response = h.call("POST", &bills, Some(OWNER_A), Some(bill)).await;
    assert!(response.status.is_success(), "{}", response.snippet());

    conn.execute("DELETE FROM purchase_entries WHERE org_id = 1", ())
        .await
        .unwrap();
    let duplicate = r#"{"entry_date":"2030-01-01","amount_minor":100,"reference_no":"PB-00001"}"#;
    let response = h.call("POST", &bills, Some(OWNER_A), Some(duplicate)).await;
    assert_eq!(
        response.status,
        StatusCode::CONFLICT,
        "{}",
        response.snippet()
    );
    let response = h.call("POST", &bills, Some(OWNER_A), Some(bill)).await;
    assert!(response.status.is_success(), "{}", response.snippet());
    let mut rows = conn
        .query(
            "SELECT reference_no FROM purchase_entries WHERE org_id = 1 ORDER BY reference_no",
            (),
        )
        .await
        .unwrap();
    let mut references = Vec::new();
    while let Some(row) = rows.next().await.unwrap() {
        references.push(row.get::<String>(0).unwrap());
    }
    assert_eq!(references, ["PB-00002", "PP-00002"]);

    let other_bills = org_url("/suppliers/{supplier_id}/bills", TENANT_B.org_id, &TENANT_B);
    let response = h
        .call("POST", &other_bills, Some(OWNER_B), Some(bill))
        .await;
    assert!(response.status.is_success(), "{}", response.snippet());
    let mut rows = conn
        .query(
            "SELECT reference_no FROM purchase_entries WHERE org_id = 2 AND entry_type = 'BILL'",
            (),
        )
        .await
        .unwrap();
    assert_eq!(
        rows.next()
            .await
            .unwrap()
            .unwrap()
            .get::<String>(0)
            .unwrap(),
        "PB-00001"
    );
}

#[tokio::test]
async fn customer_adjustment_numbering_rolls_back_with_event_failure() {
    let h = Harness::new().await;
    let conn = h.conn();
    for (route, body, event, kind, expected) in [
        (
            "/customer-accounts/{client_id}/opening-balance",
            r#"{"entry_date":"2030-01-01","amount_minor":100}"#,
            "account.opening_balance_set",
            "OPENING",
            "OB-000001",
        ),
        (
            "/customer-accounts/{client_id}/adjustments",
            r#"{"entry_date":"2030-01-01","amount_minor":100,"direction":"DEBIT","note":"correction"}"#,
            "account.adjusted",
            "ADJUSTMENT",
            "AD-000001",
        ),
        (
            "/customer-accounts/{client_id}/refunds",
            r#"{"entry_date":"2030-01-01","amount_minor":100,"method":"cash"}"#,
            "account.refund_recorded",
            "REFUND",
            "RF-000001",
        ),
    ] {
        conn.execute(
            &format!("CREATE TRIGGER fail_account_event BEFORE INSERT ON events WHEN NEW.event_type = '{event}' BEGIN SELECT RAISE(ABORT, 'test failure'); END"),
            (),
        )
        .await
        .unwrap();
        let url = org_url(route, TENANT_A.org_id, &TENANT_A);
        let failed = h.call("POST", &url, Some(OWNER_A), Some(body)).await;
        assert_eq!(
            failed.status,
            StatusCode::INTERNAL_SERVER_ERROR,
            "{kind}: {}",
            failed.snippet()
        );
        let mut rows = conn
            .query(
                "SELECT COUNT(*) FROM account_entries WHERE org_id = 1 AND entry_type = ?",
                [kind],
            )
            .await
            .unwrap();
        assert_eq!(
            rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
            0
        );
        while rows.next().await.unwrap().is_some() {}
        conn.execute("DROP TRIGGER fail_account_event", ())
            .await
            .unwrap();
        let success = h.call("POST", &url, Some(OWNER_A), Some(body)).await;
        assert!(success.status.is_success(), "{kind}: {}", success.snippet());
        let mut rows = conn
            .query(
                "SELECT reference_no FROM account_entries WHERE org_id = 1 AND entry_type = ?",
                [kind],
            )
            .await
            .unwrap();
        assert_eq!(
            rows.next()
                .await
                .unwrap()
                .unwrap()
                .get::<String>(0)
                .unwrap(),
            expected
        );
        while rows.next().await.unwrap().is_some() {}
    }
}

#[tokio::test]
async fn document_numbering_rolls_back_and_rejects_duplicate_edits() {
    let h = Harness::new().await;
    let conn = h.conn();
    conn.execute(
        "UPDATE orgs SET next_invoice_number = 8, next_quote_number = 8 WHERE id = 1",
        (),
    )
    .await
    .unwrap();
    let url = org_url("/documents", TENANT_A.org_id, &TENANT_A);
    for (kind, prefix, counter) in [
        ("invoice", "INV-", "next_invoice_number"),
        ("quote", "Q-", "next_quote_number"),
    ] {
        let body = format!(
            r#"{{"kind":"{kind}","client_id":101,"status":"draft","items":[{{"description":"Service","quantity":1,"unitPrice":1}}]}}"#
        );
        conn.execute(
            "CREATE TRIGGER fail_document_event BEFORE INSERT ON events WHEN NEW.event_type = 'document.created' BEGIN SELECT RAISE(ABORT, 'test failure'); END",
            (),
        )
        .await
        .unwrap();
        let fail_body = body.replace(r#""status":"draft""#, r#""status":"approved""#);
        let failed = h.call("POST", &url, Some(OWNER_A), Some(&fail_body)).await;
        assert_eq!(
            failed.status,
            StatusCode::INTERNAL_SERVER_ERROR,
            "{kind}: {}",
            failed.snippet()
        );
        let mut rows = conn
            .query(&format!("SELECT {counter} FROM orgs WHERE id = 1"), ())
            .await
            .unwrap();
        assert_eq!(
            rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
            8
        );
        while rows.next().await.unwrap().is_some() {}
        conn.execute("DROP TRIGGER fail_document_event", ())
            .await
            .unwrap();

        let first = h.call("POST", &url, Some(OWNER_A), Some(&body)).await;
        assert!(first.status.is_success(), "{kind}: {}", first.snippet());
        let first: serde_json::Value = serde_json::from_str(&first.text).unwrap();
        assert_eq!(first["reference"], "");
        let second = h.call("POST", &url, Some(OWNER_A), Some(&body)).await;
        assert!(second.status.is_success(), "{kind}: {}", second.snippet());
        let second: serde_json::Value = serde_json::from_str(&second.text).unwrap();
        assert_eq!(second["reference"], "");
        for (document, number) in [(&first, 8), (&second, 9)] {
            let prepare_url = format!("{}/{}/reference", url, document["id"].as_i64().unwrap());
            let prepared = h.call("POST", &prepare_url, Some(OWNER_A), None).await;
            assert!(prepared.status.is_success(), "{}", prepared.snippet());
            let prepared: serde_json::Value = serde_json::from_str(&prepared.text).unwrap();
            assert_eq!(prepared["reference"], format!("{prefix}{number:04}"));
        }

        let update_url = format!("{}/{}", url, second["id"].as_i64().unwrap());
        let duplicate_body = format!(
            r#"{{"kind":"{kind}","client_id":101,"status":"draft","reference":"{prefix}0008"}}"#
        );
        let duplicate = h
            .call("PUT", &update_url, Some(OWNER_A), Some(&duplicate_body))
            .await;
        assert_eq!(
            duplicate.status,
            StatusCode::CONFLICT,
            "{}",
            duplicate.snippet()
        );
        let unchanged_body = format!(
            r#"{{"kind":"{kind}","client_id":101,"status":"draft","reference":"{prefix}0009"}}"#
        );
        let unchanged = h
            .call("PUT", &update_url, Some(OWNER_A), Some(&unchanged_body))
            .await;
        assert!(unchanged.status.is_success(), "{}", unchanged.snippet());
        let manual_body = format!(
            r#"{{"kind":"{kind}","client_id":101,"status":"draft","reference":"{prefix}0044"}}"#
        );
        let manual = h
            .call("POST", &url, Some(OWNER_A), Some(&manual_body))
            .await;
        assert!(manual.status.is_success(), "{}", manual.snippet());
        let manual: serde_json::Value = serde_json::from_str(&manual.text).unwrap();
        conn.execute(
            "DELETE FROM documents WHERE org_id = 1 AND id = ?",
            [manual["id"].as_i64().unwrap()],
        )
        .await
        .unwrap();
        let reused = h
            .call("POST", &url, Some(OWNER_A), Some(&manual_body))
            .await;
        assert_eq!(reused.status, StatusCode::CONFLICT, "{}", reused.snippet());
        let next = h.call("POST", &url, Some(OWNER_A), Some(&body)).await;
        assert!(next.status.is_success(), "{}", next.snippet());
        let next: serde_json::Value = serde_json::from_str(&next.text).unwrap();
        assert_eq!(next["reference"], "");
        let prepare_url = format!("{}/{}/reference", url, next["id"].as_i64().unwrap());
        let prepared = h.call("POST", &prepare_url, Some(OWNER_A), None).await;
        assert!(prepared.status.is_success(), "{}", prepared.snippet());
        let prepared: serde_json::Value = serde_json::from_str(&prepared.text).unwrap();
        assert_eq!(prepared["reference"], format!("{prefix}0045"));
    }
}

#[tokio::test]
async fn document_sequence_skips_historical_references_after_prefix_change() {
    let h = Harness::new().await;
    let url = org_url("/documents", TENANT_A.org_id, &TENANT_A);
    let body = r#"{"kind":"quote","reference":"CUSTOM-0001"}"#;
    let created = h.call("POST", &url, Some(OWNER_A), Some(body)).await;
    assert!(created.status.is_success(), "{}", created.snippet());
    let created: serde_json::Value = serde_json::from_str(&created.text).unwrap();
    let conn = h.conn();
    conn.execute(
        "DELETE FROM documents WHERE org_id = 1 AND id = ?",
        [created["id"].as_i64().unwrap()],
    )
    .await
    .unwrap();
    conn.execute(
        "UPDATE orgs SET quote_number_prefix='CUSTOM-', next_quote_number=1 WHERE id=1",
        (),
    )
    .await
    .unwrap();
    let draft = h
        .call("POST", &url, Some(OWNER_A), Some(r#"{"kind":"quote"}"#))
        .await;
    assert!(draft.status.is_success(), "{}", draft.snippet());
    let draft: serde_json::Value = serde_json::from_str(&draft.text).unwrap();
    let prepare = format!("{}/{}/reference", url, draft["id"].as_i64().unwrap());
    let prepared = h.call("POST", &prepare, Some(OWNER_A), None).await;
    assert!(prepared.status.is_success(), "{}", prepared.snippet());
    let prepared: serde_json::Value = serde_json::from_str(&prepared.text).unwrap();
    assert_eq!(prepared["reference"], "CUSTOM-0002");
}

#[tokio::test]
async fn organization_settings_cannot_rewind_document_sequences() {
    let h = Harness::new().await;
    let org = org_url("", TENANT_A.org_id, &TENANT_A);
    let original = h.call("GET", &org, Some(OWNER_A), None).await;
    assert!(original.status.is_success(), "{}", original.snippet());
    let original: serde_json::Value = serde_json::from_str(&original.text).unwrap();
    let original = serde_json::json!({
        "name": original["name"],
        "currency": original["currency"],
        "next_quote_number": original["next_quote_number"],
        "next_invoice_number": original["next_invoice_number"]
    });
    let documents = org_url("/documents", TENANT_A.org_id, &TENANT_A);
    let draft = h
        .call(
            "POST",
            &documents,
            Some(OWNER_A),
            Some(r#"{"kind":"quote"}"#),
        )
        .await;
    assert!(draft.status.is_success(), "{}", draft.snippet());
    let draft: serde_json::Value = serde_json::from_str(&draft.text).unwrap();
    let prepare = format!("{}/{}/reference", documents, draft["id"].as_i64().unwrap());
    let response = h.call("POST", &prepare, Some(OWNER_A), None).await;
    assert!(response.status.is_success(), "{}", response.snippet());
    let stale = h
        .call("PUT", &org, Some(OWNER_A), Some(&original.to_string()))
        .await;
    assert_eq!(stale.status, StatusCode::CONFLICT, "{}", stale.snippet());
    let mut partial = original;
    partial.as_object_mut().unwrap().remove("next_quote_number");
    partial
        .as_object_mut()
        .unwrap()
        .remove("next_invoice_number");
    let update = h
        .call("PUT", &org, Some(OWNER_A), Some(&partial.to_string()))
        .await;
    assert!(update.status.is_success(), "{}", update.snippet());
    let result: serde_json::Value = serde_json::from_str(&update.text).unwrap();
    assert_eq!(result["next_quote_number"], 2);
}

#[tokio::test]
async fn sharing_a_draft_numbers_it_and_rejects_a_stale_pdf() {
    let h = Harness::new().await;
    let conn = h.conn();
    conn.execute("UPDATE orgs SET next_quote_number = 1 WHERE id = 1", ())
        .await
        .unwrap();
    let documents = org_url("/documents", TENANT_A.org_id, &TENANT_A);
    let draft = h
        .call(
            "POST",
            &documents,
            Some(OWNER_A),
            Some(r#"{"kind":"quote","client_id":101,"status":"draft"}"#),
        )
        .await;
    assert!(draft.status.is_success(), "{}", draft.snippet());
    let draft: serde_json::Value = serde_json::from_str(&draft.text).unwrap();
    assert_eq!(draft["reference"], "");
    let id = draft["id"].as_i64().unwrap();
    conn.execute(
        "UPDATE documents SET storage_key = 'draft.pdf', pdf_reference = '' WHERE org_id = 1 AND id = ?",
        [id],
    )
    .await
    .unwrap();
    let links = org_url("/share-links", TENANT_A.org_id, &TENANT_A);
    let payload = format!(r#"{{"entity_type":"document","entity_id":{id}}}"#);
    unsafe {
        std::env::set_var("PUBLIC_APP_URL", "https://app.example.test");
    }
    let share = h.call("POST", &links, Some(OWNER_A), Some(&payload)).await;
    assert_eq!(share.status, StatusCode::CREATED, "{}", share.snippet());
    let share: serde_json::Value = serde_json::from_str(&share.text).unwrap();
    let token = share["portal_path"]
        .as_str()
        .unwrap()
        .rsplit('/')
        .next()
        .unwrap();
    let pdf = h
        .call("GET", &format!("{documents}/{id}/pdf"), Some(OWNER_A), None)
        .await;
    assert_eq!(pdf.status, StatusCode::CONFLICT, "{}", pdf.snippet());
    let unissued_response_body = serde_json::json!({
        "decision": "accepted",
        "responder_name": "Customer",
        "expected_document_id": id,
        "idempotency_key": "unissued-draft-response"
    })
    .to_string();
    let unissued_respond = h
        .call(
            "POST",
            &format!("/api/v1/public/portal/{token}/respond"),
            None,
            Some(&unissued_response_body),
        )
        .await;
    assert_eq!(
        unissued_respond.status,
        StatusCode::NOT_FOUND,
        "{}",
        unissued_respond.snippet()
    );
    let issue_url = org_url(&format!("/quotes/{id}/issue"), TENANT_A.org_id, &TENANT_A);
    let issued = h.call("POST", &issue_url, Some(OWNER_A), None).await;
    assert!(issued.status.is_success(), "{}", issued.snippet());
    let issued_response_body = serde_json::json!({
        "decision": "accepted",
        "responder_name": "Customer",
        "expected_document_id": id,
        "idempotency_key": "issued-draft-response"
    })
    .to_string();
    let respond = h
        .call(
            "POST",
            &format!("/api/v1/public/portal/{token}/respond"),
            None,
            Some(&issued_response_body),
        )
        .await;
    assert!(respond.status.is_success(), "{}", respond.snippet());
    let mut rows = conn
        .query(
            "SELECT reference, status FROM documents WHERE org_id = 1 AND id = ?",
            [id],
        )
        .await
        .unwrap();
    let row = rows.next().await.unwrap().unwrap();
    assert_eq!(row.get::<String>(0).unwrap(), "Q-0001");
    assert_eq!(row.get::<String>(1).unwrap(), "approved");
}

#[tokio::test]
async fn credit_note_sequence_survives_deletion_and_manual_references() {
    let h = Harness::new().await;
    let conn = h.conn();
    conn.execute(
        "UPDATE documents SET status = 'approved', total = 1000, total_minor = 100000 WHERE id IN (103, 203)",
        (),
    )
    .await
    .unwrap();
    let url = org_url("/invoices/103/credit-notes", TENANT_A.org_id, &TENANT_A);
    let body =
        r#"{"status":"draft","items":[{"description":"Credit","quantity":1,"unitPrice":1}]}"#;
    for (payload, expected) in [
        (body, "CN-0001"),
        (
            r#"{"status":"draft","reference":"CN-0042","items":[{"description":"Credit","quantity":1,"unitPrice":1}]}"#,
            "CN-0042",
        ),
        (body, "CN-0043"),
    ] {
        let response = h.call("POST", &url, Some(OWNER_A), Some(payload)).await;
        assert!(response.status.is_success(), "{}", response.snippet());
        let value: serde_json::Value = serde_json::from_str(&response.text).unwrap();
        assert_eq!(value["reference"], expected);
    }
    conn.execute(
        "DELETE FROM documents WHERE org_id = 1 AND kind = 'credit_note' AND reference = 'CN-0043'",
        (),
    )
    .await
    .unwrap();
    let response = h.call("POST", &url, Some(OWNER_A), Some(body)).await;
    assert!(response.status.is_success(), "{}", response.snippet());
    let value: serde_json::Value = serde_json::from_str(&response.text).unwrap();
    assert_eq!(value["reference"], "CN-0044");
    let oversized = r#"{"status":"draft","reference":"CN-9223372036854775807","items":[{"description":"Credit","quantity":1,"unitPrice":1}]}"#;
    let response = h.call("POST", &url, Some(OWNER_A), Some(oversized)).await;
    assert_eq!(
        response.status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "{}",
        response.snippet()
    );
    let response = h.call("POST", &url, Some(OWNER_A), Some(body)).await;
    assert!(response.status.is_success(), "{}", response.snippet());
    let value: serde_json::Value = serde_json::from_str(&response.text).unwrap();
    assert_eq!(value["reference"], "CN-0045");

    let other_url = org_url("/invoices/203/credit-notes", TENANT_B.org_id, &TENANT_B);
    let response = h.call("POST", &other_url, Some(OWNER_B), Some(body)).await;
    assert!(response.status.is_success(), "{}", response.snippet());
    let value: serde_json::Value = serde_json::from_str(&response.text).unwrap();
    assert_eq!(value["reference"], "CN-0001");
}

// ---------------------------------------------------------------------------------------------
// 6. Role floors
// ---------------------------------------------------------------------------------------------

#[tokio::test]
async fn sampled_role_floors_hold() {
    let h = Harness::new().await;
    let mut failures: Vec<String> = Vec::new();
    let mut checked = 0usize;

    // Positive controls: the fixture works, so the 403s below are real role refusals.
    let clients = org_url("/clients", TENANT_A.org_id, &TENANT_A);
    for (who, user) in [("owner", OWNER_A), ("member", MEMBER_A)] {
        let payload = format!(r#"{{"name":"CONTROL-{}"}}"#, who);
        let resp = h
            .call("POST", &clients, Some(user), Some(payload.as_str()))
            .await;
        assert!(
            resp.status.is_success(),
            "positive control failed: {} could not POST /clients ({} {}); the role matrix below \
             would be meaningless",
            who,
            resp.status,
            resp.snippet()
        );
    }

    for (method, suffix, body, denied) in matrix::ROLE_FLOOR_ROWS {
        let url = org_url(suffix, TENANT_A.org_id, &TENANT_A);
        for role in denied.iter() {
            let resp = h
                .call(method, &url, Some(actor_for_role(role)), *body)
                .await;
            checked += 1;
            if resp.status != StatusCode::FORBIDDEN {
                failures.push(format!(
                    "{} {} as {} -> {} (wanted 403) body: {}",
                    method,
                    url,
                    role,
                    resp.status,
                    resp.snippet()
                ));
            }
        }
    }

    assert_no_failures("role floors", checked, &failures);
}

// ---------------------------------------------------------------------------------------------
// 7. List and export isolation
// ---------------------------------------------------------------------------------------------

#[tokio::test]
async fn list_and_export_endpoints_never_contain_other_tenants_rows() {
    let h = Harness::new().await;
    let mut failures: Vec<String> = Vec::new();
    let mut checked = 0usize;

    let routes: Vec<(&str, &str)> = ordered_org_routes()
        .into_iter()
        .filter(|(method, suffix)| {
            *method == "GET"
                && !suffix.contains('{')
                // SSE event streams stay open indefinitely; their tenant isolation is tested via streaming in document_imports_test.
                && *suffix != "/document-imports/events"
        })
        .collect();

    for (user, own, other) in attack_pairs() {
        for (method, suffix) in routes.iter() {
            let mut url = org_url(suffix, own.org_id, own);
            if *suffix == "/custom-fields" {
                url.push_str("?entity_type=project");
            }
            let resp = h.call(method, &url, Some(user), None).await;
            checked += 1;
            if resp.text.contains(other.tag) {
                failures.push(format!(
                    "{} {} as owner of {} contains {} data: {}",
                    method,
                    url,
                    own.tag,
                    other.tag,
                    resp.snippet()
                ));
            }
        }

        // Control: the list route works and shows the caller's own rows.
        let url = org_url("/clients", own.org_id, own);
        let resp = h.call("GET", &url, Some(user), None).await;
        assert!(
            resp.status == StatusCode::OK && resp.text.contains(&format!("{}-client", own.tag)),
            "control failed: GET {} -> {} {}",
            url,
            resp.status,
            resp.snippet()
        );
    }

    assert!(!routes.is_empty(), "no parameterless GET routes found");
    assert_no_failures("list/export isolation", checked, &failures);
}

// ---------------------------------------------------------------------------------------------
// 8. User-scoped (non-org) routes
// ---------------------------------------------------------------------------------------------

#[tokio::test]
async fn user_scoped_routes_only_show_the_callers_orgs() {
    let h = Harness::new().await;
    let conn = h.conn();

    // org C is pending deletion and owned by user A only
    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency, status, created_by_user_id) \
         VALUES (3, 'tenancy-3', 'TENANT-C-org', 'USD', 'pending_deletion', 1)",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (3, 1, 'owner')",
        (),
    )
    .await
    .unwrap();

    for (user, own, other) in attack_pairs() {
        let resp = h
            .call("GET", "/api/v1/organizations", Some(user), None)
            .await;
        assert_eq!(
            resp.status,
            StatusCode::OK,
            "GET /organizations: {}",
            resp.snippet()
        );
        assert!(
            resp.text.contains(&format!("{}-org", own.tag)),
            "owner of {} does not see its own org: {}",
            own.tag,
            resp.snippet()
        );
        assert!(
            !resp.text.contains(&format!("{}-org", other.tag)),
            "GET /organizations as owner of {} lists {}: {}",
            own.tag,
            other.tag,
            resp.snippet()
        );
    }

    // org C is invisible to, and not restorable by, anyone but its owner
    let listed = h
        .call("GET", "/api/v1/deleted-organizations", Some(OWNER_B), None)
        .await;
    assert!(
        !listed.text.contains("TENANT-C"),
        "owner of org B can see org C in deleted-organizations: {}",
        listed.snippet()
    );
    let restore = h
        .call(
            "POST",
            "/api/v1/deleted-organizations/3/restore",
            Some(OWNER_B),
            None,
        )
        .await;
    assert!(
        restore.status == StatusCode::NOT_FOUND || restore.status == StatusCode::FORBIDDEN,
        "owner of org B got {} restoring org C: {}",
        restore.status,
        restore.snippet()
    );
    let mut rows = conn
        .query("SELECT status FROM orgs WHERE id = 3", ())
        .await
        .unwrap();
    let row = rows.next().await.unwrap().expect("org C vanished");
    let status: String = row.get(0).unwrap();
    assert_eq!(status, "pending_deletion", "org C changed state");

    // Control: its real owner does see it.
    let own_list = h
        .call("GET", "/api/v1/deleted-organizations", Some(OWNER_A), None)
        .await;
    assert!(
        own_list.text.contains("TENANT-C"),
        "control failed: owner of org C cannot list it: {} {}",
        own_list.status,
        own_list.snippet()
    );

    // sanity: tenant_vals covers every placeholder the matrix paths use for ids
    let vals = tenant_vals(1, &TENANT_A);
    assert!(vals.iter().any(|(name, _)| *name == "client_id"));
}
