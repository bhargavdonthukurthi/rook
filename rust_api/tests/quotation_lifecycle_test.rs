use std::sync::Arc;

use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use libsql::Value as LibsqlValue;
use rust_api::{
    auth::make_access_token, config::Config, migrations, routes::create_router, state::AppState,
    storage::ObjectStorage,
};
use serde_json::{Value, json};
use tower::ServiceExt;

async fn read_json(resp: axum::response::Response) -> (StatusCode, Value) {
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let val = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, val)
}

async fn setup_quote_db() -> (AppState, String, String) {
    unsafe {
        std::env::set_var("ENVIRONMENT", "test");
        std::env::remove_var("RESEND_API_KEY");
        std::env::remove_var("POSTMARK_SERVER_TOKEN");
    }
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("quote_lifecycle.db");
    let db = libsql::Builder::new_local(db_path.to_str().unwrap())
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();
    migrations::migrate(&conn).await.unwrap();

    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, status) VALUES
         (1, 'owner1', 'owner1@org1.test', 'Owner One', 'hash', 'active'),
         (2, 'owner2', 'owner2@org2.test', 'Owner Two', 'hash', 'active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO orgs (id, slug, name, email, currency, status) VALUES
         (1, 'org-one', 'Org One LLC', 'sales@org1.test', 'AED', 'active'),
         (2, 'org-two', 'Org Two LLC', 'sales@org2.test', 'AED', 'active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES
         (1, 1, 'owner'),
         (2, 2, 'owner')",
        (),
    )
    .await
    .unwrap();
    for org_id in [1_i64, 2_i64] {
        for module in ["quotes", "invoices", "clients"] {
            conn.execute(
                "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (?, ?, 1)",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Text(module.to_string()),
                ],
            )
            .await
            .unwrap();
        }
    }
    conn.execute(
        "INSERT INTO clients (id, org_id, name, email) VALUES (1, 1, 'Acme Client', 'buyer@acme.test')",
        (),
    )
    .await
    .unwrap();

    let config = Config {
        database_url: "libsql://default.turso.io".to_string(),
        database_token: "test_token".to_string(),
        local_db_path: None,
        port: 8081,
        rust_log: "info".to_string(),
        jwt_secret: "test-secret-key-for-quote-lifecycle-0123456789".to_string(),
        jwt_issuer: "solohq-api".to_string(),
        jwt_audience: "solohq-web".to_string(),
        oci_par_url: None,
        backup_encryption_key: None,
    };
    let token1 = make_access_token(&config, 1, 1).unwrap();
    let token2 = make_access_token(&config, 2, 1).unwrap();

    std::mem::forget(dir);
    let state = AppState::new(
        Arc::new(db),
        Arc::new(config),
        Arc::new(ObjectStorage::new(None)),
    );
    (state, token1, token2)
}

#[tokio::test]
async fn draft_save_conflict_preserves_internal_approval_and_success_invalidates_it() {
    let (state, token, _) = setup_quote_db().await;
    let app = create_router(state.clone());

    let create_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "quote",
                "client_id": 1,
                "status": "draft",
                "currency": "AED",
                "items": [{"description": "Approval evidence", "quantity": 1, "unitPrice": 100.0}]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, quote) = read_json(app.clone().oneshot(create_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let quote_id = quote["id"].as_i64().unwrap();
    let conn = state.conn().unwrap();
    conn.execute(
        "INSERT INTO quote_internal_approvals \
         (org_id, document_id, revision_number, decision, approver_user_id, required_role, note) \
         VALUES (1, ?, 1, 'approved', 1, 'owner', 'preserve on conflict')",
        [LibsqlValue::Integer(quote_id)],
    )
    .await
    .unwrap();

    let get_req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/1/documents/{quote_id}"))
        .header("authorization", format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();
    let (get_status, current) = read_json(app.clone().oneshot(get_req).await.unwrap()).await;
    assert_eq!(get_status, StatusCode::OK);
    let timestamp = current
        .get("updated_at")
        .and_then(|v| v.as_str())
        .or_else(|| current.get("created_at").and_then(|v| v.as_str()))
        .unwrap_or("");
    let success_req = Request::builder()
        .method("PUT")
        .uri(format!("/api/v1/organizations/1/documents/{quote_id}"))
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "quote",
                "client_id": 1,
                "status": "draft",
                "currency": "AED",
                "expected_updated_at": timestamp,
                "items": [{"description": "Approved draft changed", "quantity": 1, "unitPrice": 100.0}]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, body) = read_json(app.clone().oneshot(success_req).await.unwrap()).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "successful draft edit failed: {body}"
    );
    let mut rows = conn
        .query(
            "SELECT COUNT(*) FROM quote_internal_approvals WHERE org_id = 1 AND document_id = ?",
            [LibsqlValue::Integer(quote_id)],
        )
        .await
        .unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        0
    );

    conn.execute(
        "INSERT INTO quote_internal_approvals \
         (org_id, document_id, revision_number, decision, approver_user_id, required_role, note) \
         VALUES (1, ?, 1, 'approved', 1, 'owner', 'preserve on conflict')",
        [LibsqlValue::Integer(quote_id)],
    )
    .await
    .unwrap();
    let stale_req = Request::builder()
        .method("PUT")
        .uri(format!("/api/v1/organizations/1/documents/{quote_id}"))
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "quote",
                "client_id": 1,
                "status": "draft",
                "currency": "AED",
                "expected_updated_at": "1999-01-01 00:00:00",
                "items": [{"description": "Stale edit", "quantity": 1, "unitPrice": 100.0}]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(stale_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::CONFLICT);
    let mut rows = conn
        .query(
            "SELECT COUNT(*) FROM quote_internal_approvals WHERE org_id = 1 AND document_id = ?",
            [LibsqlValue::Integer(quote_id)],
        )
        .await
        .unwrap();
    assert_eq!(
        rows.next().await.unwrap().unwrap().get::<i64>(0).unwrap(),
        1
    );
}

#[tokio::test]
async fn cross_currency_quote_requires_internal_approval() {
    let (state, owner_token, _) = setup_quote_db().await;
    let conn = state.conn().unwrap();
    conn.execute("UPDATE orgs SET currency = 'USD' WHERE id = 1", ())
        .await
        .unwrap();
    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, status) \
         VALUES (3, 'admin1', 'admin1@org1.test', 'Admin One', 'hash', 'active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 3, 'admin')",
        (),
    )
    .await
    .unwrap();
    let admin_token = make_access_token(&state.config, 3, 1).unwrap();

    let app = create_router(state.clone());
    let policy_req = Request::builder()
        .method("PUT")
        .uri("/api/v1/organizations/1/quotes/approval-policy")
        .header("authorization", format!("Bearer {owner_token}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({"enabled": true, "threshold_minor": 50_000, "required_role": "owner"})
                .to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(policy_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    let create_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("authorization", format!("Bearer {admin_token}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "quote",
                "client_id": 1,
                "status": "draft",
                "currency": "AED",
                "items": [{"description": "Cross-currency quote", "quantity": 1, "unitPrice": 100.0}]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, quote) = read_json(app.clone().oneshot(create_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let quote_id = quote["id"].as_i64().unwrap();

    let issue_req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/1/quotes/{quote_id}/issue"))
        .header("authorization", format!("Bearer {admin_token}"))
        .body(Body::empty())
        .unwrap();
    let (status, _) = read_json(app.oneshot(issue_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::CONFLICT);
}

#[tokio::test]
async fn end_to_end_quotation_lifecycle_revisions_persistent_portal_and_conversion() {
    let (state, token1, token2) = setup_quote_db().await;
    let app = create_router(state.clone());

    // 1. Create draft quotation
    let create_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("authorization", format!("Bearer {token1}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "quote",
                "client_id": 1,
                "recipient": "Acme Client",
                "client_email": "buyer@acme.test",
                "status": "draft",
                "currency": "AED",
                "tax_percent": 5.0,
                "items": [{"description": "Design Phase", "quantity": 1, "unitPrice": 1000.0}]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, q1) = read_json(app.clone().oneshot(create_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let q1_id = q1["id"].as_i64().unwrap();
    assert_eq!(q1["revision_number"], 1);

    // 2. Issue Revision 1
    let issue_req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/1/quotes/{q1_id}/issue"))
        .header("authorization", format!("Bearer {token1}"))
        .body(Body::empty())
        .unwrap();
    let (status, q1_issued) = read_json(app.clone().oneshot(issue_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(q1_issued["status"], "open");
    assert!(q1_issued["issued_at"].as_str().is_some());
    let quote_ref = q1_issued["reference"].as_str().unwrap().to_string();

    // 3. Issued quotation cannot be silently modified via PUT /documents/{id}
    let tamper_req = Request::builder()
        .method("PUT")
        .uri(format!("/api/v1/organizations/1/documents/{q1_id}"))
        .header("authorization", format!("Bearer {token1}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "quote",
                "client_id": 1,
                "status": "open",
                "items": [{"description": "Tampered", "quantity": 1, "unitPrice": 1.0}]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(tamper_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::CONFLICT);

    // 4. Create portal link; creating a second link revokes the first so at most 1 active link exists
    let link_req = |allow_pay: bool| {
        Request::builder()
            .method("POST")
            .uri("/api/v1/organizations/1/share-links")
            .header("authorization", format!("Bearer {token1}"))
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "entity_type": "document",
                    "entity_id": q1_id,
                    "allow_payment": allow_pay,
                    "expires_in_days": 30
                })
                .to_string(),
            ))
            .unwrap()
    };
    let (status, link1) = read_json(app.clone().oneshot(link_req(false)).await.unwrap()).await;
    assert_eq!(status, StatusCode::CREATED);
    let token_a = link1["portal_path"]
        .as_str()
        .unwrap()
        .strip_prefix("/portal/")
        .unwrap()
        .to_string();

    let (status, link2) = read_json(app.clone().oneshot(link_req(false)).await.unwrap()).await;
    assert_eq!(status, StatusCode::CREATED);
    let portal_token = link2["portal_path"]
        .as_str()
        .unwrap()
        .strip_prefix("/portal/")
        .unwrap()
        .to_string();
    assert_ne!(token_a, portal_token);

    // Old link is revoked (404)
    let old_portal_req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/public/portal/{token_a}"))
        .body(Body::empty())
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(old_portal_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // 5. Customer requests changes on Revision 1
    let change_req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/public/portal/{portal_token}/respond"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "decision": "changes_requested",
                "responder_name": "Alice Buyer",
                "expected_document_id": q1_id,
                "idempotency_key": "revision-1-request-changes",
                "responder_email": "buyer@acme.test",
                "reason": "Please include Phase 2 installation"
            })
            .to_string(),
        ))
        .unwrap();
    let (status, resp1) = read_json(app.clone().oneshot(change_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp1["decision"], "changes_requested");
    assert_eq!(resp1["approval_round"], 1);
    assert_eq!(resp1["revision_number"], 1);

    // 6. Create Revision 2 (draft) -> Portal must still serve Revision 1 and NOT expose draft Revision 2
    let rev2_req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/1/quotes/{q1_id}/revisions"))
        .header("authorization", format!("Bearer {token1}"))
        .header("content-type", "application/json")
        .body(Body::from(json!({ "reason": "Added Phase 2" }).to_string()))
        .unwrap();
    let (status, q2_draft) = read_json(app.clone().oneshot(rev2_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::CREATED);
    let q2_id = q2_draft["id"].as_i64().unwrap();
    assert_eq!(q2_draft["revision_number"], 2);
    assert_eq!(q2_draft["status"], "draft");

    let portal_while_draft = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/public/portal/{portal_token}"))
        .body(Body::empty())
        .unwrap();
    let (status, portal_v1) =
        read_json(app.clone().oneshot(portal_while_draft).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(portal_v1["document"]["id"], q1_id);
    assert_eq!(portal_v1["document"]["revision_number"], 1);

    // Edit draft Revision 2 with updated line item
    let edit_rev2 = Request::builder()
        .method("PUT")
        .uri(format!("/api/v1/organizations/1/documents/{q2_id}"))
        .header("authorization", format!("Bearer {token1}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "quote",
                "client_id": 1,
                "reference": quote_ref,
                "recipient": "Acme Client",
                "client_email": "buyer@acme.test",
                "status": "draft",
                "currency": "AED",
                "tax_percent": 5.0,
                "items": [
                    {"description": "Design Phase", "quantity": 1, "unitPrice": 1000.0},
                    {"description": "Phase 2 Installation", "quantity": 1, "unitPrice": 500.0}
                ]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, body) = read_json(app.clone().oneshot(edit_rev2).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK, "edit Revision 2 failed: {body}");

    // 7. Issue Revision 2 -> Revision 1 becomes superseded, and the SAME portal_token serves Revision 2
    let issue_rev2 = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/1/quotes/{q2_id}/issue"))
        .header("authorization", format!("Bearer {token1}"))
        .body(Body::empty())
        .unwrap();
    let (status, q2_issued) = read_json(app.clone().oneshot(issue_rev2).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(q2_issued["status"], "open");
    assert_eq!(q2_issued["revision_number"], 2);

    let portal_after_issue = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/public/portal/{portal_token}"))
        .body(Body::empty())
        .unwrap();
    let (status, portal_v2) =
        read_json(app.clone().oneshot(portal_after_issue).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(portal_v2["document"]["id"], q2_id);
    assert_eq!(portal_v2["document"]["revision_number"], 2);
    assert_eq!(portal_v2["quote_responses"].as_array().unwrap().len(), 1);

    // 8. Customer declines Revision 2, then Org reopens Revision 2, then Customer accepts Revision 2
    let decline_req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/public/portal/{portal_token}/respond"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "decision": "rejected",
                "responder_name": "Alice Buyer",
                "expected_document_id": q2_id,
                "idempotency_key": "revision-2-decline",
                "reason": "Need budget sign-off"
            })
            .to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(decline_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    let reopen_req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/1/quotes/{q2_id}/reopen"))
        .header("authorization", format!("Bearer {token1}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "reason": "Budget approved" }).to_string(),
        ))
        .unwrap();
    let (status, reopened) = read_json(app.clone().oneshot(reopen_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(reopened["status"], "open");

    let accept_req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/public/portal/{portal_token}/respond"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "decision": "accepted",
                "responder_name": "Alice Buyer",
                "expected_document_id": q2_id,
                "idempotency_key": "revision-2-accept-after-reopen",
                "responder_email": "buyer@acme.test"
            })
            .to_string(),
        ))
        .unwrap();
    let (status, accepted) = read_json(app.clone().oneshot(accept_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(accepted["status"], "approved");
    assert_eq!(accepted["approval_round"], 3);
    assert!(
        accepted["receipt_number"]
            .as_str()
            .unwrap()
            .starts_with("ACK-")
    );

    // 9. Receipt endpoint returns confirmation receipt
    let receipt_req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/public/portal/{portal_token}/receipt"))
        .body(Body::empty())
        .unwrap();
    let (status, receipt) = read_json(app.clone().oneshot(receipt_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(receipt["receipt_number"], accepted["receipt_number"]);
    assert_eq!(receipt["revision_number"], 2);

    // 10. Compare revisions 1 vs 2 and check revision history
    let cmp_req = Request::builder()
        .method("GET")
        .uri(format!(
            "/api/v1/organizations/1/quotes/{q2_id}/revisions/compare?from=1&to=2"
        ))
        .header("authorization", format!("Bearer {token1}"))
        .body(Body::empty())
        .unwrap();
    let (status, cmp) = read_json(app.clone().oneshot(cmp_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cmp["subtotal_delta_minor"], 50_000); // +500.00 AED in minor units

    // 11. Superseded Revision 1 cannot be converted; Approved Revision 2 converts with source_quote_revision=2
    let conv_body = json!({
        "kind": "invoice",
        "client_id": 1,
        "recipient": "Acme Client",
        "status": "draft",
        "currency": "AED",
        "tax_percent": 5.0,
        "items": [{"description": "Design Phase", "quantity": 1, "unitPrice": 1000.0}]
    });
    let conv_v1 = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/quotes/{q1_id}/convert-to-invoice"
        ))
        .header("authorization", format!("Bearer {token1}"))
        .header("content-type", "application/json")
        .body(Body::from(conv_body.to_string()))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(conv_v1).await.unwrap()).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    let conv_v2 = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/1/quotes/{q2_id}/convert-to-invoice"
        ))
        .header("authorization", format!("Bearer {token1}"))
        .header("content-type", "application/json")
        .body(Body::from(conv_body.to_string()))
        .unwrap();
    let (status, conv_res) = read_json(app.clone().oneshot(conv_v2).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(conv_res["invoice"]["source_quote_revision"], 2);

    // 12. Quotation analytics & cross-tenant isolation
    let analytics_req = Request::builder()
        .method("GET")
        .uri("/api/v1/organizations/1/quotes/analytics")
        .header("authorization", format!("Bearer {token1}"))
        .body(Body::empty())
        .unwrap();
    let (status, analytics) = read_json(app.clone().oneshot(analytics_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(analytics["total_quotations"], 1);
    assert_eq!(analytics["approved_count"], 1);
    assert_eq!(analytics["converted_count"], 1);
    assert_eq!(analytics["total_customer_responses"], 3);

    // Org 2 cannot read Org 1 revisions
    let cross_req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/1/quotes/{q2_id}/revisions"))
        .header("authorization", format!("Bearer {token2}"))
        .body(Body::empty())
        .unwrap();
    let (status, _) = read_json(app.oneshot(cross_req).await.unwrap()).await;
    assert!(status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn portal_otp_verification_and_permissions_enforce_gates() {
    let (state, token1, _) = setup_quote_db().await;
    let app = create_router(state.clone());

    let create_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/documents")
        .header("authorization", format!("Bearer {token1}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "quote",
                "client_id": 1,
                "recipient": "Acme Client",
                "client_email": "buyer@acme.test",
                "status": "open",
                "currency": "AED",
                "tax_percent": 5.0,
                "items": [{"description": "Audit", "quantity": 1, "unitPrice": 2000.0}]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, q) = read_json(app.clone().oneshot(create_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let q_id = q["id"].as_i64().unwrap();

    let link_req = Request::builder()
        .method("POST")
        .uri("/api/v1/organizations/1/share-links")
        .header("authorization", format!("Bearer {token1}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "entity_type": "document",
                "entity_id": q_id,
                "require_otp": true,
                "allowed_email": "buyer@acme.test",
                "permissions": {
                    "can_accept": false,
                    "can_decline": true,
                    "can_request_changes": true,
                    "can_download_pdf": true
                }
            })
            .to_string(),
        ))
        .unwrap();
    let (status, link) = read_json(app.clone().oneshot(link_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::CREATED);
    let portal_token = link["portal_path"]
        .as_str()
        .unwrap()
        .strip_prefix("/portal/")
        .unwrap()
        .to_string();

    // Locked portal does NOT expose document line items
    let locked_req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/public/portal/{portal_token}"))
        .body(Body::empty())
        .unwrap();
    let (status, locked) = read_json(app.clone().oneshot(locked_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(locked["otp_required"], true);
    assert_eq!(locked["otp_verified"], false);
    assert!(locked.get("document").is_none());

    // Wrong email for OTP request -> 403
    let bad_email_otp = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/public/portal/{portal_token}/otp/request"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "email": "stranger@evil.test" }).to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(bad_email_otp).await.unwrap()).await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Request OTP for buyer@acme.test (dev_sandbox sends it)
    let otp_req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/public/portal/{portal_token}/otp/request"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "email": "buyer@acme.test" }).to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(otp_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    // Wrong code -> 401
    let bad_verify = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/public/portal/{portal_token}/otp/verify"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "email": "buyer@acme.test", "code": "000000" }).to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(bad_verify).await.unwrap()).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Set a known challenge code directly in DB to verify OTP unlock + permission enforcement
    let conn = state.conn().unwrap();
    let known_hash = rust_api::db::portal::hash_share_token(&format!(
        "{}:{}:{}",
        link["id"].as_i64().unwrap(),
        "buyer@acme.test",
        "123456"
    ));
    conn.execute(
        "UPDATE portal_otp_challenges SET code_hash = ?, attempts = 0 WHERE share_link_id = ?",
        [
            LibsqlValue::Text(known_hash),
            LibsqlValue::Integer(link["id"].as_i64().unwrap()),
        ],
    )
    .await
    .unwrap();

    let good_verify = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/public/portal/{portal_token}/otp/verify"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "email": "buyer@acme.test", "code": "123456" }).to_string(),
        ))
        .unwrap();
    let (status, verified) = read_json(app.clone().oneshot(good_verify).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let otp_sess = verified["otp_session_token"].as_str().unwrap();

    // Unlocked portal returns document
    let unlocked_req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/public/portal/{portal_token}"))
        .header("x-portal-otp-session", otp_sess)
        .body(Body::empty())
        .unwrap();
    let (status, unlocked) = read_json(app.clone().oneshot(unlocked_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(unlocked["otp_verified"], true);
    assert_eq!(unlocked["document"]["id"], q_id);

    // can_accept: false blocks accepted with 403
    let forbidden_accept = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/public/portal/{portal_token}/respond"))
        .header("x-portal-otp-session", otp_sess)
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "decision": "accepted",
                "responder_name": "Alice",
                "expected_document_id": q_id,
                "idempotency_key": "otp-permission-denied-accept"
            })
            .to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.oneshot(forbidden_accept).await.unwrap()).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn phase_abc_lifecycle_invariants_commercial_approval_manual_decision_and_concurrency() {
    let (state, token1, _token2) = setup_quote_db().await;
    let app = create_router(state.clone());
    let conn = state.conn().unwrap();
    let org1 = 1_i64;
    let owner_token = token1;

    // Seed an admin member (user 3) in org 1 to verify role-based approval hierarchy
    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, status) \
         VALUES (3, 'admin1', 'admin1@org1.test', 'Admin One', 'hash', 'active')",
        (),
    )
    .await
    .unwrap();
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (?, 3, 'admin')",
        [LibsqlValue::Integer(org1)],
    )
    .await
    .unwrap();
    let admin_token = make_access_token(&state.config, 3, 1).unwrap();

    // 1. Configure optional internal approval policy (owner required >= 50,000 minor)
    let policy_req = Request::builder()
        .method("PUT")
        .uri(format!(
            "/api/v1/organizations/{org1}/quotes/approval-policy"
        ))
        .header("authorization", format!("Bearer {owner_token}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "enabled": true, "threshold_minor": 50_000, "required_role": "owner" })
                .to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(policy_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    // 2. Create a high-value draft quote (100,000 minor)
    let create_req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/{org1}/documents"))
        .header("authorization", format!("Bearer {admin_token}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "quote",
                "client_id": 1,
                "status": "draft",
                "currency": "AED",
                "items": [{ "description": "MEP Fitout", "quantity": 1, "unit_price": 1000 }]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, created) = read_json(app.clone().oneshot(create_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let q_id = created["id"].as_i64().unwrap();

    // PUT /documents/{id} cannot bypass issue_quote_revision from draft -> open
    let put_bypass = Request::builder()
        .method("PUT")
        .uri(format!("/api/v1/organizations/{org1}/documents/{q_id}"))
        .header("authorization", format!("Bearer {owner_token}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "quote",
                "client_id": 1,
                "status": "open",
                "currency": "AED",
                "items": [{ "description": "MEP Fitout", "quantity": 1, "unit_price": 1000 }]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(put_bypass).await.unwrap()).await;
    assert_eq!(status, StatusCode::CONFLICT);

    // Non-owner admin is blocked from issuing above threshold until owner approves
    let admin_issue = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/{org1}/quotes/{q_id}/issue"))
        .header("authorization", format!("Bearer {admin_token}"))
        .body(Body::empty())
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(admin_issue).await.unwrap()).await;
    assert_eq!(status, StatusCode::CONFLICT);

    // Owner internally approves, then admin can issue
    let owner_approve = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/{org1}/quotes/{q_id}/internal-approve"
        ))
        .header("authorization", format!("Bearer {owner_token}"))
        .header("content-type", "application/json")
        .body(Body::from(json!({ "note": "Margin verified" }).to_string()))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(owner_approve).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    let admin_issue2 = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/{org1}/quotes/{q_id}/issue"))
        .header("authorization", format!("Bearer {admin_token}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "expires_at": "2020-01-01T00:00:00Z" }).to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(admin_issue2).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    // 3. Issued quote CANNOT revert to draft via PATCH /documents/{id}/status
    let revert_req = Request::builder()
        .method("PATCH")
        .uri(format!(
            "/api/v1/organizations/{org1}/documents/{q_id}/status"
        ))
        .header("authorization", format!("Bearer {owner_token}"))
        .header("content-type", "application/json")
        .body(Body::from(json!({ "status": "draft" }).to_string()))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(revert_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::CONFLICT);

    // 4. Create portal link on Rev 1, then test commercial update + manual decision
    let share_req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/{org1}/share-links"))
        .header("authorization", format!("Bearer {owner_token}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "entity_type": "document", "entity_id": q_id }).to_string(),
        ))
        .unwrap();
    let (status, share) = read_json(app.clone().oneshot(share_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::CREATED);
    let portal_token = share["portal_path"]
        .as_str()
        .unwrap()
        .rsplit('/')
        .next()
        .unwrap();

    // Update commercial stage, owner & overdue follow-up
    let comm_req = Request::builder()
        .method("PATCH")
        .uri(format!(
            "/api/v1/organizations/{org1}/quotes/{q_id}/commercial"
        ))
        .header("authorization", format!("Bearer {owner_token}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "commercial_stage": "under_negotiation",
                "assigned_user_id": 3,
                "next_follow_up_at": "2020-01-01",
                "internal_notes": "Following up on milestone schedule"
            })
            .to_string(),
        ))
        .unwrap();
    let (status, comm_doc) = read_json(app.clone().oneshot(comm_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(comm_doc["commercial_stage"], "under_negotiation");
    assert_eq!(comm_doc["assigned_user_id"], 3);

    // Record manual WhatsApp approval -> approved quote MUST remain approved even if expires_at is past!
    let manual_req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/{org1}/quotes/{q_id}/manual-decision"
        ))
        .header("authorization", format!("Bearer {admin_token}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "decision": "accepted",
                "decision_source": "whatsapp",
                "responder_name": "Tariq",
                "reason": "Confirmed on WhatsApp"
            })
            .to_string(),
        ))
        .unwrap();
    let (status, man_doc) = read_json(app.clone().oneshot(manual_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(man_doc["status"], "approved");

    // Worker run must NOT expire an already-approved quote!
    let (_exp, _fu, _soon) =
        rust_api::worker::detect_quote_followups_and_expiry(&conn, chrono::Utc::now())
            .await
            .unwrap();
    let check_req = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/organizations/{org1}/documents/{q_id}"))
        .header("authorization", format!("Bearer {owner_token}"))
        .body(Body::empty())
        .unwrap();
    let (status, after_worker) = read_json(app.clone().oneshot(check_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(after_worker["status"], "approved");

    // 5. Create q2, issue Rev 1 + share link, customer requests changes, create & issue Rev 2, then WITHDRAW Rev 2
    // -> persistent portal must return 404 (must NOT fall back to Rev 1!)
    let q2_req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/{org1}/documents"))
        .header("authorization", format!("Bearer {owner_token}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "quote",
                "client_id": 1,
                "status": "draft",
                "currency": "AED",
                "items": [{ "description": "Phase 2", "quantity": 1, "unit_price": 200 }]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, q2) = read_json(app.clone().oneshot(q2_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let q2_id = q2["id"].as_i64().unwrap();

    let issue_q2 = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/{org1}/quotes/{q2_id}/issue"))
        .header("authorization", format!("Bearer {owner_token}"))
        .body(Body::empty())
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(issue_q2).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    let share_q2 = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/{org1}/share-links"))
        .header("authorization", format!("Bearer {owner_token}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "entity_type": "document", "entity_id": q2_id }).to_string(),
        ))
        .unwrap();
    let (status, s2) = read_json(app.clone().oneshot(share_q2).await.unwrap()).await;
    assert_eq!(status, StatusCode::CREATED);
    let portal_token_q2 = s2["portal_path"]
        .as_str()
        .unwrap()
        .rsplit('/')
        .next()
        .unwrap();

    let chg_req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/public/portal/{portal_token_q2}/respond"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "decision": "changes_requested",
                "responder_name": "Tariq",
                "expected_document_id": q2_id,
                "idempotency_key": "phase-abc-request-changes",
                "reason": "Update phase 2"
            })
            .to_string(),
        ))
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(chg_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    let rev2_req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/{org1}/quotes/{q2_id}/revisions"
        ))
        .header("authorization", format!("Bearer {owner_token}"))
        .header("content-type", "application/json")
        .body(Body::from(json!({ "reason": "Scope change" }).to_string()))
        .unwrap();
    let (status, rev2) = read_json(app.clone().oneshot(rev2_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::CREATED);
    let rev2_id = rev2["id"].as_i64().unwrap();

    let issue2_req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/{org1}/quotes/{rev2_id}/issue"
        ))
        .header("authorization", format!("Bearer {owner_token}"))
        .body(Body::empty())
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(issue2_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    let withdraw_req = Request::builder()
        .method("POST")
        .uri(format!(
            "/api/v1/organizations/{org1}/quotes/{rev2_id}/withdraw"
        ))
        .header("authorization", format!("Bearer {owner_token}"))
        .header("content-type", "application/json")
        .body(Body::from(json!({ "reason": "Cancelled" }).to_string()))
        .unwrap();
    let (status, wd) = read_json(app.clone().oneshot(withdraw_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(wd["status"], "withdrawn");

    // Portal MUST return 404 (not Rev 1!)
    let portal_after_wd = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/public/portal/{portal_token_q2}"))
        .body(Body::empty())
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(portal_after_wd).await.unwrap()).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let _ = portal_token;

    // 6. Concurrent customer portal responses race test on a fresh issued quote
    let q3_req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/{org1}/documents"))
        .header("authorization", format!("Bearer {owner_token}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "kind": "quote",
                "client_id": 1,
                "status": "draft",
                "currency": "AED",
                "items": [{ "description": "Consulting", "quantity": 1, "unit_price": 100 }]
            })
            .to_string(),
        ))
        .unwrap();
    let (status, q3) = read_json(app.clone().oneshot(q3_req).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let q3_id = q3["id"].as_i64().unwrap();

    let issue3 = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/{org1}/quotes/{q3_id}/issue"))
        .header("authorization", format!("Bearer {owner_token}"))
        .body(Body::empty())
        .unwrap();
    let (status, _) = read_json(app.clone().oneshot(issue3).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);

    let share3 = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/organizations/{org1}/share-links"))
        .header("authorization", format!("Bearer {owner_token}"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "entity_type": "document", "entity_id": q3_id }).to_string(),
        ))
        .unwrap();
    let (status, s3) = read_json(app.clone().oneshot(share3).await.unwrap()).await;
    assert_eq!(status, StatusCode::CREATED);
    let tok3 = s3["portal_path"]
        .as_str()
        .unwrap()
        .rsplit('/')
        .next()
        .unwrap();

    let r_a = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/public/portal/{tok3}/respond"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "decision": "accepted",
                "responder_name": "Buyer A",
                "expected_document_id": q3_id,
                "idempotency_key": "concurrent-buyer-a-accept"
            })
            .to_string(),
        ))
        .unwrap();
    let r_b = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/public/portal/{tok3}/respond"))
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "decision": "rejected",
                "responder_name": "Buyer B",
                "expected_document_id": q3_id,
                "idempotency_key": "concurrent-buyer-b-decline"
            })
            .to_string(),
        ))
        .unwrap();
    let (res_a, res_b) = tokio::join!(app.clone().oneshot(r_a), app.oneshot(r_b));
    let (sa, _) = read_json(res_a.unwrap()).await;
    let (sb, _) = read_json(res_b.unwrap()).await;
    let mut statuses = [sa.as_u16(), sb.as_u16()];
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 409]);
}
