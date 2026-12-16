//! Worker self-service: invite -> accept -> sign in as an `employee` -> keep your own timesheet.
//! Runs the real router over the seeded tenancy harness (org A owns employee 106, org B owns 206).

mod tenancy_support;

use axum::http::StatusCode;
use chrono::{Datelike, Duration, Utc};
use serde_json::{Value, json};
use tenancy_support::{Harness, MEMBER_A, OWNER_A, TENANT_A, TENANT_B};

const ORG: &str = "/api/v1/organizations/1";

fn json_of(text: &str) -> Value {
    serde_json::from_str(text).unwrap_or(Value::Null)
}

fn monday(offset_weeks: i64) -> String {
    let today = Utc::now().date_naive();
    let monday = today - Duration::days(i64::from(today.weekday().num_days_from_monday()));
    (monday + Duration::days(7 * offset_weeks))
        .format("%Y-%m-%d")
        .to_string()
}

async fn invite(h: &Harness, employee: i64, email: &str) -> String {
    let res = h
        .call(
            "POST",
            &format!("{ORG}/employees/{employee}/invite"),
            Some(OWNER_A),
            Some(&json!({ "email": email }).to_string()),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.text);
    json_of(&res.text)["token"].as_str().unwrap().to_string()
}

async fn user_id(h: &Harness, email: &str) -> i64 {
    let conn = h.conn();
    let mut rows = conn
        .query(
            "SELECT id FROM users WHERE email = ? COLLATE NOCASE",
            [email.to_string()],
        )
        .await
        .unwrap();
    rows.next().await.unwrap().unwrap().get(0).unwrap()
}

/// Invites employee 106, accepts, and returns the new login's user id.
async fn onboard(h: &Harness, email: &str) -> i64 {
    let token = invite(h, TENANT_A.employee, email).await;
    let res = h
        .call(
            "POST",
            &format!("/api/v1/auth/invites/{token}/accept"),
            None,
            Some(&json!({ "password": "a-long-enough-password" }).to_string()),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.text);
    user_id(h, email).await
}

#[tokio::test]
async fn invites_are_manager_only_and_tenant_scoped() {
    let h = Harness::new().await;
    let own = format!("{ORG}/employees/{}/invite", TENANT_A.employee);
    let body = json!({ "email": "ivy@example.com" }).to_string();

    let member = h.call("POST", &own, Some(MEMBER_A), Some(&body)).await;
    assert_eq!(member.status, StatusCode::FORBIDDEN);

    let foreign = format!("{ORG}/employees/{}/invite", TENANT_B.employee);
    let res = h.call("POST", &foreign, Some(OWNER_A), Some(&body)).await;
    assert_eq!(res.status, StatusCode::NOT_FOUND);

    let bad = h
        .call(
            "POST",
            &own,
            Some(OWNER_A),
            Some(&json!({ "email": "not-an-email" }).to_string()),
        )
        .await;
    assert_eq!(bad.status, StatusCode::UNPROCESSABLE_ENTITY);

    let status = h.call("GET", &own, Some(OWNER_A), None).await;
    assert_eq!(json_of(&status.text)["status"], "none");
    invite(&h, TENANT_A.employee, "ivy@example.com").await;
    let status = h.call("GET", &own, Some(OWNER_A), None).await;
    assert_eq!(json_of(&status.text)["status"], "pending");
    assert!(
        !status.text.contains("token"),
        "status must not leak the token"
    );
}

#[tokio::test]
async fn an_invite_works_once_and_a_new_one_replaces_the_old() {
    let h = Harness::new().await;
    let first = invite(&h, TENANT_A.employee, "ivy@example.com").await;
    let second = invite(&h, TENANT_A.employee, "ivy@example.com").await;

    let old = h
        .call("GET", &format!("/api/v1/auth/invites/{first}"), None, None)
        .await;
    assert_eq!(old.status, StatusCode::NOT_FOUND);
    let preview = h
        .call("GET", &format!("/api/v1/auth/invites/{second}"), None, None)
        .await;
    assert_eq!(preview.status, StatusCode::OK);
    assert_eq!(json_of(&preview.text)["has_login"], false);

    let short = h
        .call(
            "POST",
            &format!("/api/v1/auth/invites/{second}/accept"),
            None,
            Some(&json!({ "password": "short" }).to_string()),
        )
        .await;
    assert_eq!(short.status, StatusCode::BAD_REQUEST);

    let ok = h
        .call(
            "POST",
            &format!("/api/v1/auth/invites/{second}/accept"),
            None,
            Some(&json!({ "password": "a-long-enough-password" }).to_string()),
        )
        .await;
    assert_eq!(ok.status, StatusCode::OK, "{}", ok.text);
    let again = h
        .call(
            "POST",
            &format!("/api/v1/auth/invites/{second}/accept"),
            None,
            Some(&json!({ "password": "a-long-enough-password" }).to_string()),
        )
        .await;
    assert_eq!(again.status, StatusCode::NOT_FOUND);

    // The worker can now sign in with the password they chose.
    let login_req = axum::http::Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login")
        .header("Content-Type", "application/json")
        .header("Origin", "https://nikithtechservice.com")
        .header("X-Requested-With", "solohq")
        .body(axum::body::Body::from(
            json!({ "email": "ivy@example.com", "password": "a-long-enough-password" }).to_string(),
        ))
        .unwrap();
    let login_resp = tower::ServiceExt::oneshot(h.app.clone(), login_req)
        .await
        .unwrap();
    assert_eq!(login_resp.status(), StatusCode::OK);

    let status = h
        .call(
            "GET",
            &format!("{ORG}/employees/{}/invite", TENANT_A.employee),
            Some(OWNER_A),
            None,
        )
        .await;
    assert_eq!(json_of(&status.text)["status"], "linked");
    let reinvite = h
        .call(
            "POST",
            &format!("{ORG}/employees/{}/invite", TENANT_A.employee),
            Some(OWNER_A),
            Some("{}"),
        )
        .await;
    assert_eq!(reinvite.status, StatusCode::CONFLICT);
}

#[tokio::test]
async fn an_invite_cannot_take_over_an_existing_login() {
    let h = Harness::new().await;
    // The email of the org B owner already has a login (seeded user 2).
    let conn = h.conn();
    conn.execute(
        "UPDATE users SET email = 'taken@example.com' WHERE id = 2",
        (),
    )
    .await
    .unwrap();
    let token = invite(&h, TENANT_A.employee, "taken@example.com").await;
    let preview = h
        .call("GET", &format!("/api/v1/auth/invites/{token}"), None, None)
        .await;
    assert_eq!(json_of(&preview.text)["has_login"], true);
    let wrong = h
        .call(
            "POST",
            &format!("/api/v1/auth/invites/{token}/accept"),
            None,
            Some(&json!({ "password": "a-long-enough-password" }).to_string()),
        )
        .await;
    assert_eq!(wrong.status, StatusCode::UNAUTHORIZED);
    let mut rows = conn
        .query("SELECT user_id FROM employees WHERE id = 106", ())
        .await
        .unwrap();
    let linked: Option<i64> = rows.next().await.unwrap().unwrap().get(0).unwrap();
    assert_eq!(linked, None, "a failed accept must not link anything");
}

#[tokio::test]
async fn a_worker_keeps_only_their_own_timesheet() {
    let h = Harness::new().await;
    let worker = onboard(&h, "ivy@example.com").await;

    // The worker has no access to the manager side of the organization.
    for path in ["employees", "timesheets", "payroll-runs", "projects"] {
        let res = h
            .call("GET", &format!("{ORG}/{path}"), Some(worker), None)
            .await;
        assert_eq!(res.status, StatusCode::FORBIDDEN, "{path}: {}", res.text);
    }
    let me = h
        .call("GET", &format!("{ORG}/me"), Some(worker), None)
        .await;
    assert_eq!(me.status, StatusCode::OK, "{}", me.text);
    assert_eq!(json_of(&me.text)["employee"]["id"], TENANT_A.employee);
    assert_eq!(json_of(&me.text)["standards"]["daily"], 8.0);
    assert_eq!(json_of(&me.text)["organization"]["name"], "TENANT-A-org");

    let week = monday(0);
    let day = |offset: i64| {
        (Utc::now().date_naive()
            - Duration::days(i64::from(
                Utc::now().date_naive().weekday().num_days_from_monday(),
            ))
            + Duration::days(offset))
        .format("%Y-%m-%d")
        .to_string()
    };
    let save = |week: &str, employee_id: i64, hours: f64| {
        json!({
            "week_start": week,
            "employee_id": employee_id,
            "entries": [{
                "work_date": day(0), "total_hours": hours,
                "billing_rate_minor": 9_999_999, "cost_rate_minor": 1, "meta_json": { "x": 1 },
            }],
        })
        .to_string()
    };
    // The worker id in the body is ignored: the entry lands on the worker's own record.
    let res = h
        .call(
            "POST",
            &format!("{ORG}/me/timesheets/week"),
            Some(worker),
            Some(&save(&week, TENANT_A.employee + 1, 6.0)),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.text);
    let entry = &json_of(&res.text)["entries"][0];
    assert_eq!(entry["employee_id"], TENANT_A.employee);
    assert_eq!(entry["status"], "DRAFT");
    assert_ne!(
        entry["billing_rate_minor"], 9_999_999,
        "rates cannot be set by a worker"
    );

    // Only this week and last week (with +/- 1 UTC day tolerance for timezones) can be edited, and only from a Monday.
    for (week, expected) in [
        (monday(-1), StatusCode::OK),
        (monday(-3), StatusCode::FORBIDDEN),
        (monday(2), StatusCode::FORBIDDEN),
        (day(1), StatusCode::BAD_REQUEST),
    ] {
        let res = h
            .call(
                "POST",
                &format!("{ORG}/me/timesheets/week"),
                Some(worker),
                Some(&json!({ "week_start": week, "entries": [], "delete_ids": [] }).to_string()),
            )
            .await;
        assert_eq!(res.status, expected, "{week}: {}", res.text);
    }

    let submit = h
        .call(
            "POST",
            &format!("{ORG}/me/timesheets/submit"),
            Some(worker),
            Some(&json!({ "week_start": week }).to_string()),
        )
        .await;
    assert_eq!(submit.status, StatusCode::OK, "{}", submit.text);
    assert_eq!(json_of(&submit.text)["submitted"], 1);

    let mine = h
        .call(
            "GET",
            &format!("{ORG}/me/timesheets?start_date={week}&end_date={}", day(6)),
            Some(worker),
            None,
        )
        .await;
    let rows = json_of(&mine.text);
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["status"], "SUBMITTED");
    assert!(
        rows[0]
            .get("cost_rate_minor")
            .is_none_or(|v| v.is_null() || v == 0)
    );

    // A manager sees and can approve what the worker submitted.
    let manager = h
        .call(
            "GET",
            &format!("{ORG}/timesheets?employee_id={}", TENANT_A.employee),
            Some(OWNER_A),
            None,
        )
        .await;
    assert_eq!(json_of(&manager.text).as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn a_login_without_a_worker_record_gets_a_clear_answer() {
    let h = Harness::new().await;
    // Org A's viewer is a member with no linked worker.
    let res = h
        .call("GET", &format!("{ORG}/me"), Some(MEMBER_A), None)
        .await;
    assert_eq!(res.status, StatusCode::NOT_FOUND, "{}", res.text);
}

#[tokio::test]
async fn a_worker_is_refused_on_every_route_except_their_own() {
    let h = Harness::new().await;
    let worker = onboard(&h, "ivy@example.com").await;
    let mut checked = 0;
    for (method, suffix) in tenancy_support::ordered_org_routes() {
        let is_own = suffix == "/me" || suffix.starts_with("/me/");
        let path = tenancy_support::org_url(suffix, TENANT_A.org_id, &TENANT_A);
        let body = (method != "GET" && method != "DELETE").then_some("{}");
        let res = h.call(method, &path, Some(worker), body).await;
        if is_own {
            assert_ne!(
                res.status,
                StatusCode::FORBIDDEN,
                "{method} {suffix}: {}",
                res.text
            );
        } else {
            assert_eq!(
                res.status,
                StatusCode::FORBIDDEN,
                "{method} {suffix}: {}",
                res.text
            );
            checked += 1;
        }
    }
    assert!(checked > 100, "only {checked} routes were checked");
}

#[tokio::test]
async fn editing_an_entry_keeps_what_only_managers_can_set() {
    let h = Harness::new().await;
    let worker = onboard(&h, "ivy@example.com").await;
    let week = monday(0);
    let uri = format!("{ORG}/me/timesheets/week");
    let first = h
        .call(
            "POST",
            &uri,
            Some(worker),
            Some(
                &json!({
                    "week_start": week,
                    "entries": [{ "work_date": week, "total_hours": 4.0, "project_id": TENANT_A.project }],
                })
                .to_string(),
            ),
        )
        .await;
    assert_eq!(first.status, StatusCode::OK, "{}", first.text);
    let entry = json_of(&first.text)["entries"][0].clone();
    let id = entry["id"].as_i64().unwrap();
    assert_eq!(entry["is_billable"], 1);

    // A manager adds a contract note the worker cannot set.
    h.conn()
        .execute(
            "UPDATE timesheets SET meta_json = '{\"approved_by_site\":true}', location = 'Dock 4' WHERE id = ?",
            [id],
        )
        .await
        .unwrap();

    let second = h
        .call(
            "POST",
            &uri,
            Some(worker),
            Some(
                &json!({
                    "week_start": week,
                    "entries": [{
                        "id": id, "work_date": week, "total_hours": 5.0,
                        "project_id": TENANT_A.project, "meta_json": {}, "location": "elsewhere",
                    }],
                })
                .to_string(),
            ),
        )
        .await;
    assert_eq!(second.status, StatusCode::OK, "{}", second.text);
    let updated = json_of(&second.text)["entries"][0].clone();
    assert_eq!(updated["total_hours"], 5.0);
    assert_eq!(updated["location"], "Dock 4");
    assert_eq!(updated["meta_json"]["approved_by_site"], true);
}

async fn exec(h: &Harness, sql: &str) {
    h.conn().execute(sql, ()).await.unwrap();
}

#[tokio::test]
async fn a_team_lead_reviews_only_their_own_reports() {
    let h = Harness::new().await;
    let lead = onboard(&h, "lead@example.com").await;
    let lead_employee = TENANT_A.employee;
    let week = monday(0);
    let start = format!("start_date={week}&end_date={week}");

    // Reports: 301 reports to the lead; 302 does not. 303 is in another organization.
    exec(&h, &format!("INSERT INTO employees (id, org_id, name, manager_id) VALUES (301, 1, 'Report', {lead_employee})")).await;
    exec(
        &h,
        "INSERT INTO employees (id, org_id, name) VALUES (302, 1, 'Stranger')",
    )
    .await;
    exec(
        &h,
        "INSERT INTO employees (id, org_id, name) VALUES (303, 2, 'Foreign')",
    )
    .await;
    for (id, org, emp) in [
        (9001, 1, 301),
        (9002, 1, 302),
        (9003, 2, 303),
        (9004, 1, lead_employee),
    ] {
        exec(&h, &format!("INSERT INTO timesheets (id, org_id, employee_id, work_date, total_hours, status) VALUES ({id}, {org}, {emp}, '{week}', 8, 'SUBMITTED')")).await;
    }
    let list = format!("{ORG}/me/team/timesheets?{start}");
    let status = format!("{ORG}/me/team/timesheets/status");
    let act = |ids: Value, status: &str| {
        json!({ "status": status, "timesheet_ids": ids, "rejection_reason": "Wrong project" })
            .to_string()
    };

    // Off by default.
    let res = h.call("GET", &list, Some(lead), None).await;
    assert_eq!(res.status, StatusCode::FORBIDDEN, "{}", res.text);
    assert_eq!(
        json_of(
            &h.call("GET", &format!("{ORG}/me"), Some(lead), None)
                .await
                .text
        )["team"]["enabled"],
        false
    );

    exec(
        &h,
        "UPDATE orgs SET meta_json = '{\"team_lead_approval\":true}' WHERE id = 1",
    )
    .await;
    let me = h.call("GET", &format!("{ORG}/me"), Some(lead), None).await;
    assert_eq!(json_of(&me.text)["team"]["enabled"], true);
    assert_eq!(json_of(&me.text)["team"]["reports"], 1);

    // Sees only the report's hours, never their own or anyone else's.
    let res = h.call("GET", &list, Some(lead), None).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.text);
    let rows = json_of(&res.text);
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["employee_id"], 301);

    // Cannot touch a stranger, a foreign tenant, or their own hours - and nothing changes.
    for id in [9002, 9003, 9004] {
        let res = h
            .call(
                "POST",
                &status,
                Some(lead),
                Some(&act(json!([9001, id]), "APPROVED")),
            )
            .await;
        let expected = if id == 9003 {
            StatusCode::NOT_FOUND
        } else {
            StatusCode::FORBIDDEN
        };
        assert_eq!(res.status, expected, "{id}: {}", res.text);
    }
    let still: Value = json_of(
        &h.call(
            "GET",
            &format!("{ORG}/timesheets?employee_id=301"),
            Some(OWNER_A),
            None,
        )
        .await
        .text,
    );
    assert_eq!(still[0]["status"], "SUBMITTED");

    // Only approve and reject; reject needs a reason.
    let res = h
        .call(
            "POST",
            &status,
            Some(lead),
            Some(&act(json!([9001]), "LOCKED")),
        )
        .await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
    let res = h
        .call(
            "POST",
            &status,
            Some(lead),
            Some(&json!({ "status": "REJECTED", "timesheet_ids": [9001] }).to_string()),
        )
        .await;
    assert!(res.status.is_client_error(), "{}", res.text);

    let res = h
        .call(
            "POST",
            &status,
            Some(lead),
            Some(&act(json!([9001]), "REJECTED")),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.text);
    exec(
        &h,
        "UPDATE timesheets SET status = 'SUBMITTED' WHERE id = 9001",
    )
    .await;
    let res = h
        .call(
            "POST",
            &status,
            Some(lead),
            Some(&act(json!([9001]), "APPROVED")),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.text);
    let done = json_of(&h.call("GET", &list, Some(lead), None).await.text);
    assert_eq!(done[0]["status"], "APPROVED");

    // A worker with nobody reporting to them is refused.
    exec(&h, "UPDATE employees SET manager_id = NULL WHERE id = 301").await;
    let res = h.call("GET", &list, Some(lead), None).await;
    assert_eq!(res.status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn terminated_worker_cannot_access_portal() {
    let h = Harness::new().await;
    let worker = onboard(&h, "terminated@example.com").await;
    let termination = json!({
        "leaving_date": "2026-12-01",
        "termination_reason": "End of employment"
    })
    .to_string();
    let result = h
        .call(
            "POST",
            &format!("{ORG}/employees/{}/terminate", TENANT_A.employee),
            Some(OWNER_A),
            Some(&termination),
        )
        .await;
    assert_eq!(result.status, StatusCode::OK, "{}", result.text);
    let response = h
        .call(
            "GET",
            &format!("{ORG}/me/timesheets?start_date=2026-12-01&end_date=2026-12-07"),
            Some(worker),
            None,
        )
        .await;
    assert_ne!(response.status, StatusCode::OK);
}

#[tokio::test]
async fn uae_sun_thu_org_accepts_sunday_week_start_and_enforces_caps() {
    let h = Harness::new().await;
    let worker = onboard(&h, "gulf.worker@example.com").await;
    exec(
        &h,
        "UPDATE orgs SET meta_json = '{\"country\":\"AE\",\"work_week_schedule\":\"sun_thu\",\"max_hours_per_day\":10,\"max_hours_enforcement\":\"hard_block\"}' WHERE id = 1",
    )
    .await;

    let me = json_of(
        &h.call("GET", &format!("{ORG}/me"), Some(worker), None)
            .await
            .text,
    );
    assert_eq!(me["standards"]["work_week_schedule"], "sun_thu");
    assert_eq!(me["standards"]["week_start_day"], 6);
    assert_eq!(me["standards"]["max_daily"], 10.0);
    let sun_week = me["editable_weeks"][0].as_str().unwrap().to_string();
    let sun_date = chrono::NaiveDate::parse_from_str(&sun_week, "%Y-%m-%d").unwrap();
    assert_eq!(sun_date.weekday(), chrono::Weekday::Sun);

    // Over-cap 11h returns 422 CAP_EXCEEDED cleanly.
    let over = h
        .call(
            "POST",
            &format!("{ORG}/me/timesheets/week"),
            Some(worker),
            Some(
                &json!({
                    "week_start": sun_week,
                    "entries": [{ "work_date": sun_week, "total_hours": 11.0, "row_index": 0 }],
                    "delete_ids": []
                })
                .to_string(),
            ),
        )
        .await;
    assert_eq!(
        over.status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "{}",
        over.text
    );
    assert_eq!(json_of(&over.text)["detail"]["code"], "CAP_EXCEEDED");

    // Within-cap 8h on Sunday saves and submits.
    let ok = h
        .call(
            "POST",
            &format!("{ORG}/me/timesheets/week"),
            Some(worker),
            Some(
                &json!({
                    "week_start": sun_week,
                    "entries": [{ "work_date": sun_week, "total_hours": 8.0, "row_index": 0 }],
                    "delete_ids": []
                })
                .to_string(),
            ),
        )
        .await;
    assert_eq!(ok.status, StatusCode::OK, "{}", ok.text);
    let submit = h
        .call(
            "POST",
            &format!("{ORG}/me/timesheets/submit"),
            Some(worker),
            Some(&json!({ "week_start": sun_week }).to_string()),
        )
        .await;
    assert_eq!(submit.status, StatusCode::OK, "{}", submit.text);
}
