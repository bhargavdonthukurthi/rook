use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use libsql::Builder;
use rust_api::{
    auth::make_access_token,
    config::Config,
    migrations::migrate,
    routes::create_router,
    state::AppState,
    storage::ObjectStorage,
};
use serde_json::{Value, json};
use std::sync::Arc;
use tower::ServiceExt;

async fn setup_import_test_state() -> AppState {
    let db_path = std::env::temp_dir().join(format!(
        "test_document_imports_{}.db",
        uuid::Uuid::new_v4()
    ));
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

    AppState {
        db: Arc::new(db),
        config: Arc::new(config),
        storage: Arc::new(ObjectStorage::new(None)),
    }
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
                    boundary,
                    "boq.csv",
                    "text/csv",
                    csv_bytes,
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
                    .uri(format!("/api/v1/organizations/1/document-imports/{}", job_id))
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
                .uri(format!("/api/v1/organizations/2/document-imports/{}", job_id))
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
