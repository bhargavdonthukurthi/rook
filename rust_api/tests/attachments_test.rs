use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};
use http_body_util::BodyExt;
use jsonwebtoken::{EncodingKey, Header, encode};
use libsql::Builder;
use rust_api::{
    auth::Claims, config::Config, migrations::migrate, routes::create_router, state::AppState,
    storage::ObjectStorage,
};
use serde_json::Value;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

fn create_token(user_id: &str) -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as usize;

    let claims = Claims {
        sub: user_id.to_string(),
        r#type: "access".to_string(),
        iss: "solohq-api".to_string(),
        aud: "solohq-web".to_string(),
        jti: uuid::Uuid::new_v4().to_string(),
        token_version: 1,
        iat: now,
        exp: now + 3600,
        sid: None,
    };

    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret("test_jwt_secret_at_least_32_bytes_long".as_bytes()).unwrap(),
    )
    .unwrap()
}

async fn read_json(resp: axum::response::Response) -> (StatusCode, Value) {
    let status = resp.status();
    let body = resp
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes()
        .to_vec();
    let json: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    (status, json)
}

fn build_multipart_file(
    field_name: &str,
    file_name: &str,
    content_type: &str,
    data: &[u8],
) -> (String, Vec<u8>) {
    let boundary = "---------------------------boundary123456789";
    let mut body = Vec::new();

    let header = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"{field_name}\"; filename=\"{file_name}\"\r\nContent-Type: {content_type}\r\n\r\n"
    );
    body.extend_from_slice(header.as_bytes());
    body.extend_from_slice(data);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    (format!("multipart/form-data; boundary={boundary}"), body)
}

async fn setup_test_app() -> (AppState, i64, i64, String) {
    let db_path = std::env::temp_dir().join(format!("test_attach_{}.db", uuid::Uuid::new_v4()));
    let db = Builder::new_local(db_path.to_str().unwrap())
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();

    migrate(&conn).await.unwrap();

    // Create owner user
    conn.execute(
        "INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin) VALUES (1, 'owner_user', 'owner@example.com', 'Owner', 'hash', 0)",
        (),
    )
    .await
    .unwrap();

    // Create org 1
    conn.execute(
        "INSERT INTO orgs (id, slug, name, currency, status, created_by_user_id) VALUES (1, 'test-corp', 'Test Corp', '₹', 'active', 1)",
        (),
    )
    .await
    .unwrap();

    // Add user 1 as owner of org 1
    conn.execute(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 1, 'owner')",
        (),
    )
    .await
    .unwrap();

    // Enable employees module
    conn.execute(
        "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (1, 'employees', 1)",
        (),
    )
    .await
    .unwrap();

    // Seed employee 1
    conn.execute(
        "INSERT INTO employees (id, org_id, name, email, department, role, status) VALUES (1, 1, 'John Doe', 'john@example.com', 'Engineering', 'Site Engineer', 'ACTIVE')",
        (),
    )
    .await
    .unwrap();

    let cfg = Config {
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

    let state = AppState::new(
        Arc::new(db),
        Arc::new(cfg),
        Arc::new(ObjectStorage::new(None)),
    );

    let token = create_token("1");
    (state, 1, 1, token)
}

#[tokio::test]
async fn test_upload_list_and_download_attachment() {
    let (state, org_id, emp_id, token) = setup_test_app().await;
    let router = create_router(state.clone());

    let file_bytes = b"%PDF-1.4 sample pdf binary data";
    let (ct, body) = build_multipart_file("file", "contract.pdf", "application/pdf", file_bytes);

    // 1. Upload attachment
    let req = Request::post(format!(
        "/api/v1/organizations/{}/employees/{}/attachments",
        org_id, emp_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .header("content-type", ct)
    .body(Body::from(body))
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    let (status, json) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    let att_id = json["id"].as_i64().expect("attachment id");
    assert_eq!(json["filename"], "contract.pdf");
    assert_eq!(json["size_bytes"], file_bytes.len() as i64);

    // 2. List attachments
    let req = Request::get(format!(
        "/api/v1/organizations/{}/employees/{}/attachments",
        org_id, emp_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    let (status, list) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    let arr = list.as_array().expect("attachments array");
    assert_eq!(arr.len(), 1);
    assert_eq!(arr[0]["id"], att_id);
    assert_eq!(arr[0]["filename"], "contract.pdf");

    // 3. List documents - attachment should be linked into employee_documents
    let req = Request::get(format!(
        "/api/v1/organizations/{}/employees/{}/documents",
        org_id, emp_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    let (status, docs) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    let doc_arr = docs.as_array().expect("documents array");
    assert_eq!(doc_arr.len(), 1);
    assert_eq!(doc_arr[0]["attachment_id"], att_id);
    assert_eq!(doc_arr[0]["title"], "contract.pdf");
    assert_eq!(doc_arr[0]["document_type"], "ATTACHMENT");

    // 4. Download attachment content
    let req = Request::get(format!(
        "/api/v1/organizations/{}/attachments/{}/content",
        org_id, att_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers().get(header::CONTENT_TYPE).unwrap(),
        "application/pdf"
    );
    assert_eq!(
        resp.headers().get(header::CONTENT_DISPOSITION).unwrap(),
        "attachment; filename=\"contract.pdf\""
    );
    let downloaded_bytes = resp.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&downloaded_bytes[..], file_bytes);

    // 5. Archive the linked document and file, then delete them in that order.
    let doc_id = doc_arr[0]["id"].as_i64().unwrap();
    for (kind, id) in [("documents", doc_id), ("attachments", att_id)] {
        let req = Request::post(format!(
            "/api/v1/organizations/{}/employee-file-archives/{}/{}/archive",
            org_id, kind, id
        ))
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
        assert_eq!(
            router.clone().oneshot(req).await.unwrap().status(),
            StatusCode::NO_CONTENT
        );
    }
    let req = Request::delete(format!(
        "/api/v1/organizations/{}/employees/{}/documents/{}",
        org_id, emp_id, doc_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();
    assert_eq!(
        router.clone().oneshot(req).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    let req = Request::delete(format!(
        "/api/v1/organizations/{}/attachments/{}",
        org_id, att_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::NO_CONTENT);

    // 6. Verify gone
    let req = Request::get(format!(
        "/api/v1/organizations/{}/attachments/{}/content",
        org_id, att_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);

    let req = Request::get(format!(
        "/api/v1/organizations/{}/employees/{}/attachments",
        org_id, emp_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    let (_, remaining) = read_json(resp).await;
    assert_eq!(remaining.as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn test_attachment_payload_too_large() {
    let (state, org_id, emp_id, token) = setup_test_app().await;
    let router = create_router(state);

    // 5MB + 1 byte
    let large_bytes = vec![0u8; 5 * 1024 * 1024 + 1];
    let (ct, body) = build_multipart_file(
        "file",
        "too_large.dat",
        "application/octet-stream",
        &large_bytes,
    );

    let req = Request::post(format!(
        "/api/v1/organizations/{}/employees/{}/attachments",
        org_id, emp_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .header("content-type", ct)
    .body(Body::from(body))
    .unwrap();

    let resp = router.oneshot(req).await.unwrap();
    let (status, json) = read_json(resp).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(
        json["detail"].as_str().unwrap(),
        "Attachments are limited to 5 MB"
    );
}

#[tokio::test]
async fn test_attachment_rbac_and_tenancy() {
    let (state, org_id, emp_id, _owner_token) = setup_test_app().await;

    // Seed viewer user 2
    state
        .execute(
            "INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin) VALUES (2, 'viewer_user', 'viewer@example.com', 'Viewer', 'hash', 0)",
            (),
        )
        .await
        .unwrap();
    state
        .execute(
            "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 2, 'viewer')",
            (),
        )
        .await
        .unwrap();

    let viewer_token = create_token("2");
    let router = create_router(state);

    let (ct, body) = build_multipart_file("file", "doc.txt", "text/plain", b"hello");

    // Viewer cannot upload attachment (requires member/edit)
    let req = Request::post(format!(
        "/api/v1/organizations/{}/employees/{}/attachments",
        org_id, emp_id
    ))
    .header("authorization", format!("Bearer {}", viewer_token))
    .header("content-type", ct)
    .body(Body::from(body))
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn test_attachment_content_disposition_sanitization() {
    let (state, org_id, emp_id, token) = setup_test_app().await;
    let router = create_router(state);

    let (ct, body) = build_multipart_file(
        "file",
        "../../evil;\nX-Inject: 1_report.pdf",
        "application/pdf",
        b"%PDF-1.4\n",
    );

    let req = Request::post(format!(
        "/api/v1/organizations/{}/employees/{}/attachments",
        org_id, emp_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .header("content-type", ct)
    .body(Body::from(body))
    .unwrap();

    let resp = router.clone().oneshot(req).await.unwrap();
    let (status, created) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    let att_id = created["id"].as_i64().unwrap();

    let req = Request::get(format!(
        "/api/v1/organizations/{}/attachments/{}/content",
        org_id, att_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();

    let resp = router.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let cd = resp
        .headers()
        .get("content-disposition")
        .unwrap()
        .to_str()
        .unwrap();
    assert!(!cd.contains('\r'));
    assert!(!cd.contains('\n'));
    assert!(!cd.contains(".."));
    assert!(cd.starts_with("attachment; filename=\""));
    assert!(cd.ends_with('"'));
    let fname_param = cd
        .strip_prefix("attachment; filename=\"")
        .unwrap()
        .strip_suffix('"')
        .unwrap();
    assert!(!fname_param.contains(';'));
}

#[tokio::test]
async fn test_archived_document_and_file_can_be_deleted_with_storage_cleanup() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let (mut state, org_id, emp_id, token) = setup_test_app().await;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let seen = Arc::new(tokio::sync::Mutex::new(Vec::<String>::new()));
    let seen_bg = Arc::clone(&seen);
    let deletes = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let deletes_bg = Arc::clone(&deletes);

    let server_task = tokio::spawn(async move {
        while let Ok((mut sock, _)) = listener.accept().await {
            let seen_req = Arc::clone(&seen_bg);
            let deletes_req = Arc::clone(&deletes_bg);
            tokio::spawn(async move {
                let mut buf = vec![0u8; 8192];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                if n > 0 {
                    let head = String::from_utf8_lossy(&buf[..n]);
                    if let Some(first_line) = head.lines().next() {
                        seen_req.lock().await.push(first_line.to_string());
                    }
                }
                let fail = n > 0
                    && String::from_utf8_lossy(&buf[..n]).starts_with("DELETE ")
                    && deletes_req.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0;
                let reply: &[u8] = if fail {
                    b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                } else {
                    b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                };
                let _ = sock.write_all(reply).await;
            });
        }
    });

    state.storage = Arc::new(ObjectStorage::new(Some(format!("http://{}", addr))));
    let router = create_router(state);

    let (ct, body) = build_multipart_file("file", "visa.pdf", "application/pdf", b"%PDF-visa");
    let req = Request::post(format!(
        "/api/v1/organizations/{}/employees/{}/attachments",
        org_id, emp_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .header("content-type", ct)
    .body(Body::from(body))
    .unwrap();
    let resp = router.clone().oneshot(req).await.unwrap();
    let (status, created) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    let att_id = created["id"].as_i64().unwrap();

    let req = Request::get(format!(
        "/api/v1/organizations/{}/employees/{}/documents",
        org_id, emp_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();
    let resp = router.clone().oneshot(req).await.unwrap();
    let (status, docs) = read_json(resp).await;
    assert_eq!(status, StatusCode::OK);
    let doc_id = docs.as_array().unwrap()[0]["id"].as_i64().unwrap();

    for (kind, id) in [("documents", doc_id), ("attachments", att_id)] {
        let req = Request::post(format!(
            "/api/v1/organizations/{}/employee-file-archives/{}/{}/archive",
            org_id, kind, id
        ))
        .header("authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
        assert_eq!(
            router.clone().oneshot(req).await.unwrap().status(),
            StatusCode::NO_CONTENT
        );
    }
    let req = Request::delete(format!(
        "/api/v1/organizations/{}/employees/{}/documents/{}",
        org_id, emp_id, doc_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();
    let resp = router.clone().oneshot(req).await.unwrap();
    assert!(resp.status().is_success());

    // Deleting the document preserves its file until the file is deleted explicitly.
    let req = Request::delete(format!(
        "/api/v1/organizations/{}/attachments/{}",
        org_id, att_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();
    assert_eq!(
        router.clone().oneshot(req).await.unwrap().status(),
        StatusCode::INTERNAL_SERVER_ERROR
    );
    let restore = Request::post(format!(
        "/api/v1/organizations/{}/employee-file-archives/attachments/{}/restore",
        org_id, att_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();
    assert_eq!(
        router.clone().oneshot(restore).await.unwrap().status(),
        StatusCode::CONFLICT
    );
    let list = Request::get(format!(
        "/api/v1/organizations/{}/employee-file-archives/attachments",
        org_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();
    let (_, pending) = read_json(router.clone().oneshot(list).await.unwrap()).await;
    assert_eq!(pending[0]["deletion_pending"], true);
    let retry = Request::delete(format!(
        "/api/v1/organizations/{}/attachments/{}",
        org_id, att_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();
    assert_eq!(
        router.clone().oneshot(retry).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );

    // Attachment content endpoint must now 404.
    let req = Request::get(format!(
        "/api/v1/organizations/{}/attachments/{}/content",
        org_id, att_id
    ))
    .header("authorization", format!("Bearer {}", token))
    .body(Body::empty())
    .unwrap();
    let resp = router.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);

    let recorded = seen.lock().await.clone();
    assert!(
        recorded.iter().any(|l| l.starts_with("PUT ")),
        "expected storage PUT, got {:?}",
        recorded
    );
    assert!(
        recorded.iter().any(|l| l.starts_with("DELETE ")),
        "expected storage DELETE on file removal, got {:?}",
        recorded
    );

    server_task.abort();
}
