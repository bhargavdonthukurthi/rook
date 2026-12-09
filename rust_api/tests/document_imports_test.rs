use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use libsql::Builder;
use rust_api::{
    auth::make_access_token, config::Config, migrations::migrate, routes::create_router,
    state::AppState, storage::ObjectStorage,
};
use serde_json::{Value, json};
use std::sync::Arc;
use tower::ServiceExt;

async fn setup_import_test_state() -> AppState {
    let db_path =
        std::env::temp_dir().join(format!("test_document_imports_{}.db", uuid::Uuid::new_v4()));
    let db = Builder::new_local(db_path.to_str().unwrap())
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();
    migrate(&conn).await.unwrap();

    conn.execute(
        "INSERT INTO users (id, username, email, password_hash, is_super_admin, status, token_version) VALUES
            (1, 'owner1', 'owner@org1.test', 'hash', 0, 'active', 1),
            (2, 'viewer1', 'viewer@org1.test', 'hash', 0, 'active', 1),
            (3, 'owner2', 'owner@org2.test', 'hash', 0, 'active', 1)",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO orgs (id, slug, name, status, plan_id, currency, business_type, meta_json) VALUES
            (1, 'org1', 'Org One', 'active', 'pro', 'AED', 'subcontractor', '{\"features\":{\"milestone_billing\":true}}'),
            (2, 'org2', 'Org Two', 'active', 'pro', 'USD', 'agency', '{}')",
        (),
    )
    .await
    .unwrap();

    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES
            (1, 1, 'owner'),
            (1, 2, 'viewer'),
            (2, 3, 'owner')",
        (),
    )
    .await
    .unwrap();

    for mod_id in ["invoices", "quotes", "clients", "projects", "team"] {
        conn.execute(
            "INSERT OR IGNORE INTO org_modules (org_id, module_id, enabled) VALUES (1, ?, 1)",
            [mod_id],
        )
        .await
        .unwrap();
        conn.execute(
            "INSERT OR IGNORE INTO org_modules (org_id, module_id, enabled) VALUES (2, ?, 1)",
            [mod_id],
        )
        .await
        .unwrap();
    }

    conn.execute(
        "INSERT INTO clients (id, org_id, name, email) VALUES (10, 1, 'Carwan LLC', 'ap@carwan.test')",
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
        jwt_secret: "test_jwt_secret_at_least_32_bytes_long".to_string(),
        jwt_issuer: "solohq-api".to_string(),
        jwt_audience: "solohq-web".to_string(),
        oci_par_url: None,
        backup_encryption_key: None,
    };

    AppState::new(
        Arc::new(db),
        Arc::new(config),
        Arc::new(ObjectStorage::new(None)),
    )
}

fn token_for(state: &AppState, user_id: i64) -> String {
    make_access_token(&state.config, user_id, 1).unwrap()
}

fn multipart_body(boundary: &str, filename: &str, content_type: &str, data: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\nContent-Type: {content_type}\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(data);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

#[tokio::test]
async fn test_csv_import_job_lifecycle_tenant_isolation_and_draft_commit() {
    let state = setup_import_test_state().await;
    let app = create_router(state.clone());
    let owner1 = token_for(&state, 1);
    let viewer1 = token_for(&state, 2);
    let owner2 = token_for(&state, 3);

    // Viewer cannot create an import job.
    let boundary = "----rook-import-boundary";
    let csv_bytes = b"SN,Scope,Amount\n1,GI Box Fixing,1500.00\n2,Trunking,500.50\n";
    let forbidden_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/document-imports")
                .header("Authorization", format!("Bearer {}", viewer1))
                .header(
                    "Content-Type",
                    format!("multipart/form-data; boundary={}", boundary),
                )
                .body(Body::from(multipart_body(
                    boundary, "boq.csv", "text/csv", csv_bytes,
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(forbidden_resp.status(), StatusCode::FORBIDDEN);

    // Unsupported extension is rejected cleanly with 422.
    let invalid_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/document-imports")
                .header("Authorization", format!("Bearer {}", owner1))
                .header(
                    "Content-Type",
                    format!("multipart/form-data; boundary={}", boundary),
                )
                .body(Body::from(multipart_body(
                    boundary,
                    "script.exe",
                    "application/x-msdownload",
                    b"MZ",
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(invalid_resp.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // Owner uploads CSV -> 202 Accepted immediately.
    let create_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/document-imports?kind=invoice")
                .header("Authorization", format!("Bearer {}", owner1))
                .header(
                    "Content-Type",
                    format!("multipart/form-data; boundary={}", boundary),
                )
                .body(Body::from(multipart_body(
                    boundary,
                    "pc03_scope.csv",
                    "text/csv",
                    csv_bytes,
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create_resp.status(), StatusCode::ACCEPTED);
    let created_job: Value =
        serde_json::from_slice(&create_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let job_id = created_job["id"].as_str().unwrap().to_string();
    assert_eq!(created_job["status"], "queued");

    // Wait briefly for in-process Tokio task to transition job to 'ready'.
    let mut ready_job = Value::Null;
    for _ in 0..25 {
        let poll_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!(
                        "/api/v1/organizations/1/document-imports/{}",
                        job_id
                    ))
                    .header("Authorization", format!("Bearer {}", owner1))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(poll_resp.status(), StatusCode::OK);
        let body: Value =
            serde_json::from_slice(&poll_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        if body["status"] == "ready" {
            ready_job = body;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(ready_job["status"], "ready");
    assert_eq!(
        ready_job["parsed_payload"]["custom_table"]["amount_column_index"],
        2
    );

    // Cross-tenant access from Org 2 returns 404.
    let foreign_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!(
                    "/api/v1/organizations/2/document-imports/{}",
                    job_id
                ))
                .header("Authorization", format!("Bearer {}", owner2))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(foreign_resp.status(), StatusCode::NOT_FOUND);

    // Commit job to a Draft invoice (even if caller attempts status: "approved", forced to "draft").
    let commit_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/document-imports/{}/commit",
                    job_id
                ))
                .header("Authorization", format!("Bearer {}", owner1))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "client_id": 10,
                        "currency": "AED",
                        "tax_percent": 0.0,
                        "status": "approved"
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(commit_resp.status(), StatusCode::CREATED);
    let committed: Value =
        serde_json::from_slice(&commit_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(committed["job"]["status"], "committed");
    assert_eq!(committed["document"]["status"], "draft");
    assert_eq!(committed["document"]["total"], 2000.5);

    // Re-committing returns 409 Conflict.
    let recommit_resp = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/document-imports/{}/commit",
                    job_id
                ))
                .header("Authorization", format!("Bearer {}", owner1))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(recommit_resp.status(), StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_gemini_extractor_populates_multi_table_job_and_commits_draft() {
    use axum::{Router, extract::Request as AxumRequest, routing::post};
    use rust_api::{
        ai_extract::GeminiExtractorConfig,
        db::document_imports::{create_job, find_job, process_job_bytes_with_extractor},
    };

    let mock_router = Router::new().route(
        "/v1beta/models/gemini-2.5-flash:generateContent",
        post(|req: AxumRequest| async move {
            let api_key = req
                .headers()
                .get("x-goog-api-key")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            if api_key != "test-gemini-key" {
                return (
                    StatusCode::UNAUTHORIZED,
                    axum::Json(json!({ "error": "invalid api key" })),
                );
            }
            let body_bytes = req.into_body().collect().await.unwrap().to_bytes();
            let body_json: Value = serde_json::from_slice(&body_bytes).unwrap();
            let inline_mime = body_json["contents"][0]["parts"][0]["inlineData"]["mimeType"]
                .as_str()
                .unwrap_or("");
            assert_eq!(inline_mime, "application/pdf");

            let extracted = json!({
                "reference_hint": "PAY-APP-02",
                "client_name_hint": "Carwan LLC",
                "currency": "AED",
                "document_title": "PAYMENT APPLICATION",
                "reported_grand_total": 2000.50,
                "tables": [
                    {
                        "label": "22. GI BOX FIXING",
                        "headers": ["SN", "Scope", "Qty", "Rate", "Amount"],
                        "rows": [
                            ["22. SECTION", "<<", "<<", "<<", "<<"],
                            ["1", "Ground Floor", "22+17", "^^", "1,500.50"]
                        ],
                        "amount_column_index": 4,
                        "hide_headers": false
                    },
                    {
                        "label": "23. TRUNKING",
                        "headers": ["SN", "Scope", "Qty", "Rate", "Amount"],
                        "rows": [
                            ["2", "First Floor", "1", "500", "500.00"]
                        ],
                        "amount_column_index": 4,
                        "hide_headers": true
                    }
                ]
            });

            (
                StatusCode::OK,
                axum::Json(json!({
                    "candidates": [
                        {
                            "content": {
                                "parts": [
                                    { "text": serde_json::to_string(&extracted).unwrap() }
                                ]
                            }
                        }
                    ]
                })),
            )
        }),
    );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server_handle = tokio::spawn(async move {
        axum::serve(listener, mock_router).await.unwrap();
    });

    let state = setup_import_test_state().await;
    let conn = state.conn().unwrap();
    let job_id = uuid::Uuid::new_v4().to_string();
    create_job(
        &conn,
        1,
        1,
        &job_id,
        "villa_pc03.pdf",
        "application/pdf",
        10,
        "orgs/1/imports/villa_pc03.pdf",
        "invoice",
    )
    .await
    .unwrap();

    let cfg = GeminiExtractorConfig {
        api_key: "test-gemini-key".to_string(),
        model: "gemini-2.5-flash".to_string(),
        base_url: format!("http://{}/v1beta", addr),
    };

    process_job_bytes_with_extractor(
        &conn,
        Some(&cfg),
        1,
        &job_id,
        "villa_pc03.pdf",
        "application/pdf",
        "invoice",
        b"%PDF-1.7".to_vec(),
    )
    .await;

    let ready_job = find_job(&conn, 1, &job_id).await.unwrap().unwrap();
    assert_eq!(ready_job["status"], "ready");
    assert_eq!(
        ready_job["parsed_payload"]["extraction_status"],
        "extracted_ai"
    );
    assert_eq!(ready_job["parsed_payload"]["reference_hint"], "PAY-APP-02");
    assert_eq!(
        ready_job["parsed_payload"]["reconciliation"]["matches"],
        true
    );
    assert_eq!(
        ready_job["parsed_payload"]["additional_tables"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    // Commit extracted job via HTTP route -> creates draft invoice preserving total & additional tables.
    let app = create_router(state.clone());
    let owner1 = token_for(&state, 1);
    let commit_resp = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/api/v1/organizations/1/document-imports/{}/commit",
                    job_id
                ))
                .header("Authorization", format!("Bearer {}", owner1))
                .header("Content-Type", "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "client_id": 10,
                        "currency": "AED",
                        "tax_percent": 0.0
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(commit_resp.status(), StatusCode::CREATED);
    let committed: Value =
        serde_json::from_slice(&commit_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(committed["document"]["status"], "draft");
    assert_eq!(committed["document"]["total"], 2000.5);

    // Verify failed upstream API marks job as failed with a clear message.
    let bad_job_id = uuid::Uuid::new_v4().to_string();
    create_job(
        &conn,
        1,
        1,
        &bad_job_id,
        "bad.pdf",
        "application/pdf",
        10,
        "orgs/1/imports/bad.pdf",
        "invoice",
    )
    .await
    .unwrap();
    let bad_cfg = GeminiExtractorConfig {
        api_key: "wrong-key".to_string(),
        ..cfg
    };
    process_job_bytes_with_extractor(
        &conn,
        Some(&bad_cfg),
        1,
        &bad_job_id,
        "bad.pdf",
        "application/pdf",
        "invoice",
        b"%PDF-1.7".to_vec(),
    )
    .await;
    let failed_job = find_job(&conn, 1, &bad_job_id).await.unwrap().unwrap();
    assert_eq!(failed_job["status"], "failed");
    assert!(
        failed_job["error_message"]
            .as_str()
            .unwrap()
            .contains("401")
    );

    server_handle.abort();
}

#[tokio::test]
async fn test_sse_stream_pushes_import_status_and_enforces_tenant_isolation() {
    let state = setup_import_test_state().await;
    let app = create_router(state.clone());
    let owner1 = token_for(&state, 1);
    let owner2 = token_for(&state, 3);

    // Connect org 1 SSE stream.
    let sse_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/api/v1/organizations/1/document-imports/events")
                .header("Authorization", format!("Bearer {}", owner1))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(sse_resp.status(), StatusCode::OK);
    let content_type = sse_resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(content_type.contains("text/event-stream"));
    assert_eq!(
        sse_resp
            .headers()
            .get("x-accel-buffering")
            .and_then(|v| v.to_str().ok()),
        Some("no")
    );

    let mut body = sse_resp.into_body();
    // Read initial "connected" SSE frame.
    let first_frame = tokio::time::timeout(std::time::Duration::from_secs(2), body.frame())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let first_text = String::from_utf8_lossy(first_frame.data_ref().unwrap()).to_string();
    assert!(first_text.contains("event: connected"));

    // Trigger an import in Org 2 first -> Org 1 stream must NOT receive Org 2 events.
    let boundary = "----rook-sse-boundary";
    let csv_bytes = b"Item,Amount\nLine A,100.00\n";
    let org2_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/2/document-imports?kind=invoice")
                .header("Authorization", format!("Bearer {}", owner2))
                .header(
                    "Content-Type",
                    format!("multipart/form-data; boundary={}", boundary),
                )
                .body(Body::from(multipart_body(
                    boundary, "org2.csv", "text/csv", csv_bytes,
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(org2_resp.status(), StatusCode::ACCEPTED);

    // Trigger an import in Org 1 -> Org 1 stream must receive processing + ready events for org1.csv only.
    let org1_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/organizations/1/document-imports?kind=invoice")
                .header("Authorization", format!("Bearer {}", owner1))
                .header(
                    "Content-Type",
                    format!("multipart/form-data; boundary={}", boundary),
                )
                .body(Body::from(multipart_body(
                    boundary, "org1.csv", "text/csv", csv_bytes,
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(org1_resp.status(), StatusCode::ACCEPTED);
    let org1_job: Value =
        serde_json::from_slice(&org1_resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let org1_job_id = org1_job["id"].as_str().unwrap().to_string();

    let mut collected = String::new();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(3);
    while tokio::time::Instant::now() < deadline {
        let remaining = deadline - tokio::time::Instant::now();
        if let Ok(Some(Ok(frame))) = tokio::time::timeout(remaining, body.frame()).await
            && let Some(bytes) = frame.data_ref()
        {
            collected.push_str(&String::from_utf8_lossy(bytes));
            if collected.contains("\"status\":\"ready\"") && collected.contains(&org1_job_id) {
                break;
            }
        }
    }
    assert!(
        collected.contains(&org1_job_id) && collected.contains("\"status\":\"ready\""),
        "expected org 1 ready SSE event, got: {}",
        collected
    );
    assert!(
        !collected.contains("org2.csv"),
        "org 1 SSE stream leaked org 2 event: {}",
        collected
    );

    // Filtering by a foreign job_id returns 404.
    let foreign_sse = app
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!(
                    "/api/v1/organizations/2/document-imports/events?job_id={}",
                    org1_job_id
                ))
                .header("Authorization", format!("Bearer {}", owner2))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(foreign_sse.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_stale_import_jobs_are_failed_and_clients_are_notified() {
    let state = setup_import_test_state().await;
    let conn = state.conn().unwrap();

    // (id, status, age in minutes)
    let jobs = [
        ("stale-queued", "queued", 30),
        ("stale-processing", "processing", 30),
        ("fresh-processing", "processing", 1),
        ("old-ready", "ready", 300),
        ("old-committed", "committed", 300),
    ];
    for (id, status, age_minutes) in jobs {
        conn.execute(
            "INSERT INTO document_import_jobs (id, org_id, user_id, source_name, mime_type, storage_key, status, updated_at)
             VALUES (?, 1, 1, 'bill.csv', 'text/csv', 'orgs/1/imports/x', ?, datetime('now', ?))",
            libsql::params![id, status, format!("-{age_minutes} minutes")],
        )
        .await
        .unwrap();
    }

    let mut events = state.import_events.subscribe();
    let swept = rust_api::db::document_imports::sweep_stale_jobs(&state)
        .await
        .unwrap();
    assert_eq!(swept, 2);

    let status_of = |id: &'static str| {
        let conn = state.conn().unwrap();
        async move {
            let mut rows = conn
                .query(
                    "SELECT status, error_message FROM document_import_jobs WHERE id = ?",
                    [id],
                )
                .await
                .unwrap();
            let row = rows.next().await.unwrap().unwrap();
            (
                row.get::<String>(0).unwrap(),
                row.get::<Option<String>>(1).unwrap(),
            )
        }
    };
    for id in ["stale-queued", "stale-processing"] {
        let (status, error) = status_of(id).await;
        assert_eq!(status, "failed", "{id}");
        assert!(error.unwrap().contains("Upload the file again"));
    }
    assert_eq!(status_of("fresh-processing").await.0, "processing");
    assert_eq!(status_of("old-ready").await.0, "ready");
    assert_eq!(status_of("old-committed").await.0, "committed");

    // Clients watching the SSE stream are told, scoped to the owning org.
    let mut notified = Vec::new();
    while let Ok(event) = events.try_recv() {
        assert_eq!(event.org_id, 1);
        assert_eq!(event.status, "failed");
        notified.push(event.job_id);
    }
    notified.sort();
    assert_eq!(notified, ["stale-processing", "stale-queued"]);

    // A second sweep finds nothing left to fail.
    assert_eq!(
        rust_api::db::document_imports::sweep_stale_jobs(&state)
            .await
            .unwrap(),
        0
    );
}
