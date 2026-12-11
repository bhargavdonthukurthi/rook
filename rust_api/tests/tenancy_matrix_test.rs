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
            let url = org_url(suffix, own.org_id, own);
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
