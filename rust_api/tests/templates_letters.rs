//! Document templates, per-customer default templates, client `tax_id` and composed letters, end to end against an in-memory libsql
//! database (no Turso needed, so these are not `#[ignore]`d). The scenarios mirror backend/tests/test_document_templates.py,
//! test_template_categories_and_defaults.py, test_document_template_versions.py, test_client_tax_id.py and test_letters.py.
//! Run: `cargo test --test templates_letters`.

use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use jsonwebtoken::{EncodingKey, Header, encode};
use libsql::Value as LibsqlValue;
use rust_api::{
    auth::Claims,
    config::Config,
    db::{migrations, rows::query_rows},
    routes::create_router,
    state::AppState,
};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

const ORG_A: i64 = 1;
const ORG_B: i64 = 2;
const OWNER: i64 = 1;
const ADMIN: i64 = 2;
const MEMBER: i64 = 3;
const VIEWER: i64 = 4;
const CASHIER: i64 = 5;
const OUTSIDER: i64 = 6;
const B_OWNER: i64 = 7;
const A_CLIENT: i64 = 1;
const B_CLIENT: i64 = 2;
const A_EMPLOYEE: i64 = 1;

const SCHEMA: &[&str] = &[
    "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))",
    "INSERT INTO schema_migrations (version) VALUES (1)",
    "CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT, is_super_admin INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active')",
    "CREATE TABLE orgs (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', plan_id TEXT NOT NULL DEFAULT 'trial', meta_json TEXT NOT NULL DEFAULT '{}')",
    "CREATE TABLE org_members (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, user_id INTEGER NOT NULL, role TEXT NOT NULL, UNIQUE(org_id, user_id))",
    "CREATE TABLE org_modules (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, module_id TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, UNIQUE(org_id, module_id))",
    "CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, event_type TEXT NOT NULL, event_version INTEGER NOT NULL DEFAULT 1, \
     entity_type TEXT, entity_id INTEGER, payload_json TEXT NOT NULL DEFAULT '{}', actor_type TEXT NOT NULL DEFAULT 'user', actor_id INTEGER, \
     created_by_user_id INTEGER, idempotency_key TEXT, correlation_id TEXT, ip_address TEXT, user_agent TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))",
    "CREATE TABLE clients (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL, contact_name TEXT NOT NULL DEFAULT '', \
     email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', industry TEXT NOT NULL DEFAULT '', \
     website TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'Active', \
     created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')), meta_json TEXT NOT NULL DEFAULT '{}')",
    "CREATE TABLE employees (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, name TEXT NOT NULL)",
    "CREATE TABLE documents (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'quote', meta_json TEXT NOT NULL DEFAULT '{}')",
    "CREATE TABLE letters (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER, candidate_name TEXT NOT NULL DEFAULT '', \
     letter_type TEXT NOT NULL, issue_date TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '', signatory_name TEXT NOT NULL DEFAULT '', \
     signatory_title TEXT NOT NULL DEFAULT '', details TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '{}', storage_key TEXT, \
     created_by_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')))",
    "CREATE TABLE attachments (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, owner_type TEXT NOT NULL, owner_id INTEGER NOT NULL, \
     filename TEXT, mime_type TEXT, size_bytes INTEGER, bytes BLOB, storage_key TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))",
    "CREATE TABLE employee_documents (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, employee_id INTEGER, document_type TEXT, title TEXT, \
     document_number_masked TEXT, status TEXT, file_url TEXT, attachment_id INTEGER, notes TEXT, meta_json TEXT, created_at TEXT, updated_at TEXT)",
    "INSERT INTO users (id, username) VALUES (1, 'owner'), (2, 'admin'), (3, 'member'), (4, 'viewer'), (5, 'cashier'), (6, 'outsider'), (7, 'b_owner')",
    "INSERT INTO orgs (id, name) VALUES (1, 'Org A'), (2, 'Org B')",
    "INSERT INTO org_members (org_id, user_id, role) VALUES (1, 1, 'owner'), (1, 2, 'admin'), (1, 3, 'member'), (1, 4, 'viewer'), (1, 5, 'cashier'), (2, 7, 'owner')",
    "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (1, 'clients', 1), (1, 'letters', 1), (2, 'clients', 1), (2, 'letters', 1)",
    "INSERT INTO clients (id, org_id, name) VALUES (1, 1, 'A Client'), (2, 2, 'B Client')",
    "INSERT INTO employees (id, org_id, name) VALUES (1, 1, 'Asha Raman'), (2, 2, 'B Person')",
];

struct World {
    state: AppState,
}

fn token(user_id: i64) -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as usize;
    let claims = Claims {
        sub: user_id.to_string(),
        r#type: "access".to_string(),
        iat: now,
        exp: now + 3600,
    };
    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret("test_secret".as_bytes()),
    )
    .unwrap()
}

async fn world_with(enforce_modules: bool, oci_par_url: &str) -> World {
    let db = libsql::Builder::new_local(":memory:")
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();
    for sql in SCHEMA {
        conn.execute(sql, ()).await.unwrap();
    }
    let applied = migrations::run(&conn).await.unwrap();
    assert_eq!(applied, vec![39, 40, 41, 42, 43]);
    let config = Config {
        database_url: "".to_string(),
        database_token: "".to_string(),
        port: 8081,
        rust_log: "".to_string(),
        jwt_secret: "test_secret".to_string(),
        module_enforcement: if enforce_modules { "enforce" } else { "log" }.to_string(),
        oci_par_url: oci_par_url.to_string(),
        max_attachment_bytes: 5 * 1024 * 1024,
    };
    World {
        state: AppState {
            db: Arc::new(conn),
            config: Arc::new(config),
        },
    }
}

async fn world() -> World {
    world_with(false, "").await
}

impl World {
    async fn call(
        &self,
        method: &str,
        uri: &str,
        user: Option<i64>,
        body: Vec<u8>,
        content_type: Option<&str>,
    ) -> (StatusCode, Value) {
        let mut builder = Request::builder().method(method).uri(uri);
        if let Some(user) = user {
            builder = builder.header("Authorization", format!("Bearer {}", token(user)));
        }
        if let Some(content_type) = content_type {
            builder = builder.header("content-type", content_type);
        }
        let response = create_router(self.state.clone())
            .oneshot(builder.body(Body::from(body)).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let value = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).unwrap_or(Value::Null)
        };
        (status, value)
    }

    async fn get(&self, uri: &str, user: i64) -> (StatusCode, Value) {
        self.call("GET", uri, Some(user), Vec::new(), None).await
    }

    async fn send(&self, method: &str, uri: &str, user: i64, body: Value) -> (StatusCode, Value) {
        self.call(
            method,
            uri,
            Some(user),
            body.to_string().into_bytes(),
            Some("application/json"),
        )
        .await
    }

    async fn delete(&self, uri: &str, user: i64) -> (StatusCode, Value) {
        self.call("DELETE", uri, Some(user), Vec::new(), None).await
    }

    async fn rows(&self, sql: &str, args: Vec<LibsqlValue>) -> Vec<serde_json::Map<String, Value>> {
        query_rows(&self.state.db, sql, args).await.unwrap()
    }

    async fn execute(&self, sql: &str, args: Vec<LibsqlValue>) {
        self.state.db.execute(sql, args).await.unwrap();
    }

    async fn event_types(&self, like: &str) -> Vec<String> {
        self.rows(
            "SELECT event_type FROM events WHERE event_type LIKE ? ORDER BY id",
            vec![LibsqlValue::Text(like.to_string())],
        )
        .await
        .iter()
        .map(|row| row["event_type"].as_str().unwrap().to_string())
        .collect()
    }
}

fn canvas() -> Value {
    json!({
        "version": 2, "kind": "quote", "pageConfig": {"isPreprintedLetterhead": false}, "brandConfig": {},
        "rows": [{"id": "r1", "visible": true, "columns": [
            {"id": "c1", "widthPct": 100, "block": {"id": "b1", "type": "text"}}]}]
    })
}

fn t_url(org: i64, suffix: &str) -> String {
    format!("/api/v1/organizations/{}/document-templates{}", org, suffix)
}

fn c_url(org: i64, client: i64) -> String {
    format!(
        "/api/v1/organizations/{}/clients/{}/template-defaults",
        org, client
    )
}

async fn make(world: &World, org: i64, user: i64, extra: Value) -> Value {
    let mut body = json!({"kind": "quote", "name": "Studio", "schema": canvas()});
    for (key, value) in extra.as_object().unwrap() {
        body[key] = value.clone();
    }
    let (status, created) = world.send("POST", &t_url(org, ""), user, body).await;
    assert_eq!(status, StatusCode::OK, "{}", created);
    created
}

// ---------------------------------------------------------------- migrations

#[tokio::test]
async fn migrations_are_idempotent_and_tolerate_an_existing_column() {
    let world = world().await;
    assert!(migrations::run(&world.state.db).await.unwrap().is_empty());
    // The version row of 42 lost, the column already there: a no-op, not a failure.
    world
        .execute("DELETE FROM schema_migrations WHERE version = 42", vec![])
        .await;
    assert_eq!(migrations::run(&world.state.db).await.unwrap(), vec![42]);
    let rows = world
        .rows("SELECT version FROM schema_migrations WHERE version >= 39 ORDER BY version", vec![])
        .await;
    assert_eq!(rows.len(), 5);
    // Existing clients read an empty tax_id, existing letters an empty body.
    let client = world
        .rows("SELECT tax_id FROM clients WHERE id = 1", vec![])
        .await;
    assert_eq!(client[0]["tax_id"], "");
}

#[tokio::test]
async fn migrations_refuse_a_database_the_python_service_never_initialised() {
    let db = libsql::Builder::new_local(":memory:")
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();
    conn.execute("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT)", ())
        .await
        .unwrap();
    assert!(migrations::run(&conn).await.is_err());
}

#[tokio::test]
async fn migration_39_moves_the_old_meta_json_library() {
    let db = libsql::Builder::new_local(":memory:")
        .build()
        .await
        .unwrap();
    let conn = db.connect().unwrap();
    for sql in SCHEMA.iter().take(5) {
        conn.execute(*sql, ()).await.unwrap();
    }
    conn.execute("CREATE TABLE clients (id INTEGER PRIMARY KEY, org_id INTEGER, name TEXT)", ())
        .await
        .unwrap();
    conn.execute("CREATE TABLE letters (id INTEGER PRIMARY KEY, org_id INTEGER)", ())
        .await
        .unwrap();
    let library = json!({"keep": "me", "document_templates": {"v": 1, "defaultByKind": {"invoice": "t-1"}, "items": [
        {"id": "t-1", "name": "Mine", "kind": "invoice", "layoutSchemaV2": canvas(), "pdfLayout": "letterhead"},
        {"id": "t-2", "name": "Old", "kind": "quote", "basePreset": "classic_corporate"}]}});
    conn.execute(
        "INSERT INTO orgs (id, name, meta_json) VALUES (1, 'A', ?)",
        vec![LibsqlValue::Text(library.to_string())],
    )
    .await
    .unwrap();
    migrations::run(&conn).await.unwrap();
    let rows = query_rows(&conn, "SELECT id, is_default, legacy_json, pdf_layout FROM document_templates ORDER BY id", vec![])
        .await
        .unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["is_default"], 1);
    assert_eq!(rows[0]["pdf_layout"], "letterhead");
    assert!(rows[1]["legacy_json"].as_str().unwrap().contains("classic_corporate"));
    // The old key stays readable, and each moved template got its baseline history row (migration 40).
    let meta = query_rows(&conn, "SELECT meta_json FROM orgs WHERE id = 1", vec![]).await.unwrap();
    assert!(meta[0]["meta_json"].as_str().unwrap().contains("\"keep\""));
    let versions = query_rows(&conn, "SELECT COUNT(*) AS n FROM document_template_versions", vec![]).await.unwrap();
    assert_eq!(versions[0]["n"], 2);
}

// ---------------------------------------------------------------- templates: CRUD and roles

#[tokio::test]
async fn create_list_get_roundtrip_keeps_the_canvas() {
    let world = world().await;
    let created = make(&world, ORG_A, OWNER, json!({"name": "  Studio  ", "pdf_layout": "letterhead"})).await;
    assert_eq!(created["name"], "Studio");
    assert_eq!(created["schema"], canvas());
    assert_eq!(created["pdf_layout"], "letterhead");
    assert_eq!(created["version"], 1);
    assert_eq!(created["is_default"], false);
    assert_eq!(created["legacy"], Value::Null);
    let (status, listing) = world.get(&t_url(ORG_A, ""), VIEWER).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(listing["total"], 1);
    assert_eq!(listing["limit"], 100);
    assert_eq!(listing["offset"], 0);
    assert_eq!(listing["data"][0]["id"], created["id"]);
    let id = created["id"].as_str().unwrap();
    let (status, one) = world.get(&t_url(ORG_A, &format!("/{}", id)), VIEWER).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(one["schema"], canvas());
    assert_eq!(world.event_types("document_template.%").await, vec!["document_template.created"]);
}

#[tokio::test]
async fn a_client_supplied_id_is_kept_and_cannot_repeat() {
    let world = world().await;
    let created = make(&world, ORG_A, OWNER, json!({"id": "tpl-abc-123"})).await;
    assert_eq!(created["id"], "tpl-abc-123");
    let (status, body) = world
        .send("POST", &t_url(ORG_A, ""), OWNER, json!({"id": "tpl-abc-123", "kind": "quote", "name": "Other", "schema": canvas()}))
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["detail"], "A template with this id already exists");
}

#[tokio::test]
async fn members_and_viewers_read_but_only_owner_and_admin_write() {
    let world = world().await;
    let created = make(&world, ORG_A, OWNER, json!({})).await;
    let id = created["id"].as_str().unwrap().to_string();
    let body = json!({"kind": "quote", "name": "Nope", "schema": canvas()});
    for user in [MEMBER, VIEWER, CASHIER] {
        let (status, _) = world.send("POST", &t_url(ORG_A, ""), user, body.clone()).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "user {}", user);
        let (status, _) = world.delete(&t_url(ORG_A, &format!("/{}", id)), user).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }
    assert_eq!(world.get(&t_url(ORG_A, ""), MEMBER).await.0, StatusCode::OK);
    // The cashier is in none of the read roles either.
    assert_eq!(world.get(&t_url(ORG_A, ""), CASHIER).await.0, StatusCode::FORBIDDEN);
    assert_eq!(world.send("POST", &t_url(ORG_A, ""), ADMIN, body).await.0, StatusCode::OK);
}

#[tokio::test]
async fn authentication_and_membership_are_checked_first() {
    let world = world().await;
    let (status, body) = world.call("GET", &t_url(ORG_A, ""), None, Vec::new(), None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(body["detail"], "Authentication is required");
    let (status, body) = world.get(&t_url(ORG_A, ""), OUTSIDER).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["detail"], "Organization not found");
    // Another organization's owner cannot reach org A's collection.
    assert_eq!(world.get(&t_url(ORG_A, ""), B_OWNER).await.0, StatusCode::NOT_FOUND);
    // A deactivated account is refused.
    world.execute("UPDATE users SET status = 'disabled' WHERE id = 1", vec![]).await;
    let (status, body) = world.get(&t_url(ORG_A, ""), OWNER).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(body["detail"], "User account is unavailable");
}

#[tokio::test]
async fn a_platform_admin_acts_as_owner_in_any_organization() {
    let world = world().await;
    world.execute("UPDATE users SET is_super_admin = 1 WHERE id = 6", vec![]).await;
    assert_eq!(world.get(&t_url(ORG_A, ""), OUTSIDER).await.0, StatusCode::OK);
    assert_eq!(
        world.send("POST", &t_url(ORG_A, ""), OUTSIDER, json!({"kind": "quote", "name": "Root", "schema": canvas()})).await.0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn names_are_unique_per_kind_ignoring_case() {
    let world = world().await;
    make(&world, ORG_A, OWNER, json!({"name": "Classic"})).await;
    let (status, body) = world
        .send("POST", &t_url(ORG_A, ""), OWNER, json!({"kind": "quote", "name": "CLASSIC", "schema": canvas()}))
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["detail"], "A template with this name already exists");
    make(&world, ORG_A, OWNER, json!({"name": "Classic", "kind": "invoice"})).await;
}

#[tokio::test]
async fn update_changes_name_and_canvas_bumps_the_version_and_keeps_history() {
    let world = world().await;
    let created = make(&world, ORG_A, OWNER, json!({"pdf_layout": "letterhead"})).await;
    let id = created["id"].as_str().unwrap().to_string();
    let new_canvas = json!({"version": 2, "kind": "quote", "rows": []});
    let (status, updated) = world
        .send(
            "PUT",
            &t_url(ORG_A, &format!("/{}", id)),
            OWNER,
            json!({"version": 1, "name": "Renamed", "schema": new_canvas, "pdf_layout": null}),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{}", updated);
    assert_eq!(updated["name"], "Renamed");
    assert_eq!(updated["schema"], new_canvas);
    assert_eq!(updated["version"], 2);
    assert_eq!(updated["pdf_layout"], Value::Null);
    let (_, versions) = world.get(&t_url(ORG_A, &format!("/{}/versions", id)), VIEWER).await;
    assert_eq!(versions["total"], 2);
    assert_eq!(versions["data"][0]["version"], 2);
    assert_eq!(versions["data"][0]["name"], "Renamed");
    assert_eq!(versions["data"][1]["version"], 1);
}

#[tokio::test]
async fn a_stale_version_is_refused_and_leaves_the_row_alone() {
    let world = world().await;
    let created = make(&world, ORG_A, OWNER, json!({})).await;
    let path = t_url(ORG_A, &format!("/{}", created["id"].as_str().unwrap()));
    assert_eq!(world.send("PUT", &path, OWNER, json!({"version": 1, "name": "First"})).await.0, StatusCode::OK);
    let (status, body) = world.send("PUT", &path, OWNER, json!({"version": 1, "name": "Second"})).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["detail"], "This template was changed elsewhere; reload it and try again");
    assert_eq!(world.get(&path, OWNER).await.1["name"], "First");
    // Only one history row was added by the winning save (plus the baseline).
    let rows = world.rows("SELECT COUNT(*) AS n FROM document_template_versions", vec![]).await;
    assert_eq!(rows[0]["n"], 2);
}

#[tokio::test]
async fn one_default_per_kind_and_it_can_be_cleared() {
    let world = world().await;
    let first = make(&world, ORG_A, OWNER, json!({"name": "One"})).await;
    let second = make(&world, ORG_A, OWNER, json!({"name": "Two"})).await;
    let invoice = make(&world, ORG_A, OWNER, json!({"name": "Inv", "kind": "invoice"})).await;
    let default_url = t_url(ORG_A, "/defaults/quote");
    assert_eq!(world.send("PUT", &default_url, OWNER, json!({"template_id": first["id"]})).await.0, StatusCode::OK);
    world.send("PUT", &default_url, OWNER, json!({"template_id": second["id"]})).await;
    world.send("PUT", &t_url(ORG_A, "/defaults/invoice"), OWNER, json!({"template_id": invoice["id"]})).await;
    let (_, listing) = world.get(&t_url(ORG_A, ""), OWNER).await;
    let flag = |id: &Value| {
        listing["data"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| &t["id"] == id)
            .unwrap()["is_default"]
            .clone()
    };
    assert_eq!(flag(&first["id"]), false);
    assert_eq!(flag(&second["id"]), true);
    assert_eq!(flag(&invoice["id"]), true);
    let (status, cleared) = world.send("PUT", &default_url, OWNER, json!({"template_id": null})).await;
    assert_eq!(status, StatusCode::OK);
    assert!(cleared["data"].as_array().unwrap().iter().filter(|t| t["kind"] == "quote").all(|t| t["is_default"] == false));
    assert_eq!(
        world.event_types("document_template.default_changed").await.len(),
        4
    );
}

#[tokio::test]
async fn a_default_must_be_of_the_same_kind_category_and_exist() {
    let world = world().await;
    let invoice = make(&world, ORG_A, OWNER, json!({"kind": "invoice"})).await;
    let (status, body) = world
        .send("PUT", &t_url(ORG_A, "/defaults/quote"), OWNER, json!({"template_id": invoice["id"]}))
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["detail"], "This template is for the other document type");
    let (status, _) = world
        .send("PUT", &t_url(ORG_A, "/defaults/quote"), OWNER, json!({"template_id": "missing"}))
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let offer = make(&world, ORG_A, OWNER, json!({"name": "Offer", "kind": "letter", "category": "offer"})).await;
    let (status, body) = world
        .send("PUT", &t_url(ORG_A, "/defaults/letter"), OWNER, json!({"template_id": offer["id"], "category": "warning"}))
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["detail"], "This template is in another category");
    let (status, _) = world
        .send("PUT", &t_url(ORG_A, "/defaults/letter"), OWNER, json!({"template_id": offer["id"], "category": null}))
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _) = world
        .send("PUT", &t_url(ORG_A, "/defaults/letter"), OWNER, json!({"template_id": offer["id"], "category": "offer"}))
        .await;
    assert_eq!(status, StatusCode::OK);
    // A kind that is not quote / invoice / letter is a 422 on the path.
    let (status, _) = world.send("PUT", &t_url(ORG_A, "/defaults/receipt"), OWNER, json!({"template_id": null})).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn each_category_has_its_own_default_and_moving_a_default_out_of_its_category_gives_it_up() {
    let world = world().await;
    let plain = make(&world, ORG_A, OWNER, json!({"name": "Plain", "kind": "letter", "is_default": true})).await;
    let offer = make(&world, ORG_A, OWNER, json!({"name": "Offer", "kind": "letter", "category": "offer", "is_default": true})).await;
    let (_, listing) = world.get(&t_url(ORG_A, ""), OWNER).await;
    assert!(listing["data"].as_array().unwrap().iter().all(|t| t["is_default"] == true));
    let (status, moved) = world
        .send("PUT", &t_url(ORG_A, &format!("/{}", offer["id"].as_str().unwrap())), OWNER, json!({"version": 1, "category": "warning"}))
        .await;
    assert_eq!(status, StatusCode::OK, "{}", moved);
    assert_eq!(moved["category"], "warning");
    assert_eq!(moved["is_default"], false);
    let (_, still) = world.get(&t_url(ORG_A, &format!("/{}", plain["id"].as_str().unwrap())), OWNER).await;
    assert_eq!(still["is_default"], true);
}

#[tokio::test]
async fn creating_as_default_replaces_the_previous_default() {
    let world = world().await;
    let first = make(&world, ORG_A, OWNER, json!({"name": "One", "is_default": true})).await;
    let second = make(&world, ORG_A, OWNER, json!({"name": "Two", "is_default": true})).await;
    let (_, one) = world.get(&t_url(ORG_A, &format!("/{}", first["id"].as_str().unwrap())), OWNER).await;
    let (_, two) = world.get(&t_url(ORG_A, &format!("/{}", second["id"].as_str().unwrap())), OWNER).await;
    assert_eq!(one["is_default"], false);
    assert_eq!(two["is_default"], true);
}

#[tokio::test]
async fn deleting_removes_the_template_its_history_and_its_customer_defaults() {
    let world = world().await;
    let created = make(&world, ORG_A, OWNER, json!({"kind": "invoice", "is_default": true})).await;
    let id = created["id"].as_str().unwrap().to_string();
    let (status, _) = world
        .send("PUT", &c_url(ORG_A, A_CLIENT), OWNER, json!({"kind": "invoice", "template_id": id}))
        .await;
    assert_eq!(status, StatusCode::OK);
    let path = t_url(ORG_A, &format!("/{}", id));
    // `?version=` makes the delete refuse when the template has moved on.
    world.send("PUT", &path, OWNER, json!({"version": 1, "name": "Moved"})).await;
    let (status, body) = world.delete(&format!("{}?version=1", path), OWNER).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["detail"], "This template was changed elsewhere; reload it and try again");
    assert_eq!(world.delete(&format!("{}?version=0", path), OWNER).await.0, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(world.delete(&format!("{}?version=2", path), OWNER).await.0, StatusCode::NO_CONTENT);
    assert_eq!(world.get(&path, OWNER).await.0, StatusCode::NOT_FOUND);
    assert_eq!(world.delete(&path, OWNER).await.0, StatusCode::NOT_FOUND);
    let defaults = world.rows("SELECT COUNT(*) AS n FROM client_template_defaults", vec![]).await;
    assert_eq!(defaults[0]["n"], 0);
    let history = world.rows("SELECT COUNT(*) AS n FROM document_template_versions", vec![]).await;
    assert_eq!(history[0]["n"], 0);
    assert_eq!(
        world.event_types("document_template.deleted").await,
        vec!["document_template.deleted"]
    );
}

#[tokio::test]
async fn an_unversioned_delete_is_unconditional() {
    let world = world().await;
    let created = make(&world, ORG_A, OWNER, json!({})).await;
    let path = t_url(ORG_A, &format!("/{}", created["id"].as_str().unwrap()));
    assert_eq!(world.delete(&path, OWNER).await.0, StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn bad_bodies_are_422_with_a_detail() {
    let world = world().await;
    let cases = vec![
        json!({"kind": "receipt", "name": "x", "schema": canvas()}),
        json!({"kind": "quote", "name": "x", "schema": canvas(), "org_id": 9}),
        json!({"kind": "quote", "name": "   ", "schema": canvas()}),
        json!({"kind": "quote", "name": "x"}),
        json!({"kind": "quote", "name": "x", "schema": canvas(), "category": "has space"}),
        json!({"id": "bad id!", "kind": "quote", "name": "x", "schema": canvas()}),
    ];
    for body in cases {
        let (status, response) = world.send("POST", &t_url(ORG_A, ""), OWNER, body.clone()).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{}", body);
        assert!(response["detail"].is_array(), "{}", response);
    }
    let (status, _) = world.call("POST", &t_url(ORG_A, ""), Some(OWNER), b"{nope".to_vec(), Some("application/json")).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn an_invalid_canvas_is_a_422_with_plain_problem_strings() {
    let world = world().await;
    let mut bad = canvas();
    bad["version"] = json!(1);
    bad["rows"][0]["columns"][0]["widthPct"] = json!(3);
    let (status, response) = world
        .send("POST", &t_url(ORG_A, ""), OWNER, json!({"kind": "quote", "name": "Bad", "schema": bad}))
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let detail = response["detail"].as_array().unwrap();
    assert_eq!(detail[0], "version must be 2");
    assert!(detail.iter().all(|item| item.is_string()));
    assert_eq!(detail[1], "rows[0].columns[0].widthPct must be a number from 5 to 100");
    // An unsafe link is refused too.
    let mut unsafe_canvas = canvas();
    unsafe_canvas["pageConfig"]["backgroundStationeryUrl"] = json!("javascript:alert(1)");
    let (status, response) = world
        .send("POST", &t_url(ORG_A, ""), OWNER, json!({"kind": "quote", "name": "Unsafe", "schema": unsafe_canvas}))
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        response["detail"],
        json!(["pageConfig.backgroundStationeryUrl must be an http(s) link or a relative path"])
    );
}

#[tokio::test]
async fn the_canvas_size_limit_is_64_kb_and_an_organization_keeps_at_most_100_templates() {
    let world = world().await;
    let big = json!({"version": 2, "kind": "quote", "rows": [], "blob": vec!["x".repeat(1500); 50]});
    let (status, _) = world
        .send("POST", &t_url(ORG_A, ""), OWNER, json!({"kind": "quote", "name": "Big", "schema": big}))
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    for i in 0..100 {
        world
            .execute(
                "INSERT INTO document_templates (org_id, id, kind, name, schema_json) VALUES (1, ?, 'quote', ?, '{}')",
                vec![LibsqlValue::Text(format!("fill-{}", i)), LibsqlValue::Text(format!("Fill {}", i))],
            )
            .await;
    }
    let (status, body) = world
        .send("POST", &t_url(ORG_A, ""), OWNER, json!({"kind": "quote", "name": "One too many", "schema": canvas()}))
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(body["detail"].as_str().unwrap().contains("100"));
    // Another organization is not affected.
    assert_eq!(
        world.send("POST", &t_url(ORG_B, ""), B_OWNER, json!({"kind": "quote", "name": "Fine", "schema": canvas()})).await.0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn another_organizations_templates_are_invisible_and_untouchable() {
    let world = world().await;
    let mine = make(&world, ORG_A, OWNER, json!({"name": "Mine"})).await;
    let id = mine["id"].as_str().unwrap().to_string();
    let (_, listing) = world.get(&t_url(ORG_B, ""), B_OWNER).await;
    assert_eq!(listing["total"], 0);
    let path = t_url(ORG_B, &format!("/{}", id)); // org B's route with org A's template id
    assert_eq!(world.get(&path, B_OWNER).await.0, StatusCode::NOT_FOUND);
    assert_eq!(world.send("PUT", &path, B_OWNER, json!({"version": 1, "name": "Hijack"})).await.0, StatusCode::NOT_FOUND);
    assert_eq!(world.delete(&path, B_OWNER).await.0, StatusCode::NOT_FOUND);
    assert_eq!(
        world.send("PUT", &t_url(ORG_B, "/defaults/quote"), B_OWNER, json!({"template_id": id})).await.0,
        StatusCode::NOT_FOUND
    );
    let (_, still) = world.get(&t_url(ORG_A, &format!("/{}", id)), OWNER).await;
    assert_eq!(still["name"], "Mine");
    assert_eq!(still["version"], 1);
}

#[tokio::test]
async fn the_same_template_id_can_exist_in_two_organizations() {
    let world = world().await;
    make(&world, ORG_A, OWNER, json!({"id": "shared-id", "name": "A one"})).await;
    make(&world, ORG_B, B_OWNER, json!({"id": "shared-id", "name": "B one"})).await;
    let (_, b) = world.get(&t_url(ORG_B, "/shared-id"), B_OWNER).await;
    assert_eq!(b["name"], "B one");
}

#[tokio::test]
async fn usage_counts_the_documents_started_from_each_template_in_this_organization_only() {
    let world = world().await;
    let a = make(&world, ORG_A, OWNER, json!({"id": "used", "name": "Used"})).await;
    make(&world, ORG_A, OWNER, json!({"id": "unused", "name": "Unused"})).await;
    for (org, meta) in [(1, r#"{"template_ref":"used"}"#), (1, r#"{"template_ref":"used"}"#), (1, "not json"), (2, r#"{"template_ref":"used"}"#)] {
        world
            .execute(
                "INSERT INTO documents (org_id, kind, meta_json) VALUES (?, 'quote', ?)",
                vec![LibsqlValue::Integer(org), LibsqlValue::Text(meta.to_string())],
            )
            .await;
    }
    let (status, usage) = world.get(&t_url(ORG_A, "/usage"), VIEWER).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(usage, json!({"data": {a["id"].as_str().unwrap(): 2}}));
}

// ---------------------------------------------------------------- versions

#[tokio::test]
async fn versions_can_be_read_and_restored_as_a_new_version() {
    let world = world().await;
    let created = make(&world, ORG_A, OWNER, json!({"name": "Before"})).await;
    let id = created["id"].as_str().unwrap().to_string();
    let path = t_url(ORG_A, &format!("/{}", id));
    let changed = json!({"version": 2, "kind": "quote", "rows": []});
    world.send("PUT", &path, OWNER, json!({"version": 1, "name": "After", "schema": changed})).await;
    let (status, one) = world.get(&format!("{}/versions/1", path), VIEWER).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(one["name"], "Before");
    assert_eq!(one["schema"], canvas());
    assert_eq!(one["is_current"], false);
    assert_eq!(one["version"], 1);
    let (_, current) = world.get(&format!("{}/versions/2", path), VIEWER).await;
    assert_eq!(current["is_current"], true);
    // Restore needs the current version as an optimistic lock.
    let restore = format!("{}/versions/1/restore", path);
    let (status, body) = world.send("POST", &restore, OWNER, json!({"version": 1})).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["detail"], "This template was changed elsewhere; reload it and try again");
    assert_eq!(world.send("POST", &restore, MEMBER, json!({"version": 2})).await.0, StatusCode::FORBIDDEN);
    let (status, back) = world.send("POST", &restore, ADMIN, json!({"version": 2})).await;
    assert_eq!(status, StatusCode::OK, "{}", back);
    assert_eq!(back["name"], "Before");
    assert_eq!(back["schema"], canvas());
    assert_eq!(back["version"], 3);
    let (_, versions) = world.get(&format!("{}/versions", path), VIEWER).await;
    assert_eq!(versions["total"], 3);
    assert_eq!(world.event_types("document_template.restored").await.len(), 1);
}

#[tokio::test]
async fn version_lookups_refuse_unknown_and_invalid_numbers() {
    let world = world().await;
    let created = make(&world, ORG_A, OWNER, json!({})).await;
    let path = t_url(ORG_A, &format!("/{}", created["id"].as_str().unwrap()));
    assert_eq!(world.get(&format!("{}/versions/9", path), OWNER).await.0, StatusCode::NOT_FOUND);
    assert_eq!(world.get(&t_url(ORG_A, "/missing/versions"), OWNER).await.0, StatusCode::NOT_FOUND);
    assert_eq!(world.get(&t_url(ORG_A, "/missing/versions/1"), OWNER).await.0, StatusCode::NOT_FOUND);
    assert_eq!(world.get(&format!("{}/versions/0", path), OWNER).await.0, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(world.get(&format!("{}/versions/abc", path), OWNER).await.0, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(world.get(&format!("{}/versions", path), CASHIER).await.0, StatusCode::FORBIDDEN);
    for body in [json!({}), json!({"version": 0}), json!({"version": 1, "extra": 1})] {
        let (status, _) = world.send("POST", &format!("{}/versions/1/restore", path), OWNER, body).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    }
}

#[tokio::test]
async fn at_most_50_versions_are_kept_and_the_oldest_are_pruned() {
    let world = world().await;
    let created = make(&world, ORG_A, OWNER, json!({})).await;
    let path = t_url(ORG_A, &format!("/{}", created["id"].as_str().unwrap()));
    for version in 1..=54 {
        let (status, _) = world.send("PUT", &path, OWNER, json!({"version": version, "name": format!("Name {}", version)})).await;
        assert_eq!(status, StatusCode::OK);
    }
    let (_, versions) = world.get(&format!("{}/versions", path), OWNER).await;
    assert_eq!(versions["total"], 50);
    assert_eq!(versions["data"][0]["version"], 55);
    assert_eq!(world.get(&format!("{}/versions/5", path), OWNER).await.0, StatusCode::NOT_FOUND);
    assert_eq!(world.get(&format!("{}/versions/6", path), OWNER).await.0, StatusCode::OK);
}

// ---------------------------------------------------------------- per-customer defaults

#[tokio::test]
async fn a_customer_can_have_a_default_template_per_kind() {
    let world = world().await;
    let invoice = make(&world, ORG_A, OWNER, json!({"name": "Inv", "kind": "invoice"})).await;
    let (status, empty) = world.get(&c_url(ORG_A, A_CLIENT), VIEWER).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(empty, json!({"defaults": {"quote": null, "invoice": null, "letter": null}}));
    let (status, set) = world
        .send("PUT", &c_url(ORG_A, A_CLIENT), ADMIN, json!({"kind": "invoice", "template_id": invoice["id"]}))
        .await;
    assert_eq!(status, StatusCode::OK, "{}", set);
    assert_eq!(set["defaults"]["invoice"], invoice["id"]);
    assert_eq!(set["defaults"]["quote"], Value::Null);
    let (_, cleared) = world
        .send("PUT", &c_url(ORG_A, A_CLIENT), OWNER, json!({"kind": "invoice", "template_id": null}))
        .await;
    assert_eq!(cleared["defaults"]["invoice"], Value::Null);
    assert_eq!(
        world.event_types("client.template_default_set").await.len(),
        2
    );
}

#[tokio::test]
async fn customer_defaults_check_roles_kinds_templates_and_tenancy() {
    let world = world().await;
    let invoice = make(&world, ORG_A, OWNER, json!({"name": "Inv", "kind": "invoice"})).await;
    let quote = make(&world, ORG_A, OWNER, json!({"name": "Q"})).await;
    let body = json!({"kind": "invoice", "template_id": invoice["id"]});
    for user in [MEMBER, VIEWER, CASHIER] {
        assert_eq!(world.send("PUT", &c_url(ORG_A, A_CLIENT), user, body.clone()).await.0, StatusCode::FORBIDDEN);
    }
    assert_eq!(world.get(&c_url(ORG_A, A_CLIENT), MEMBER).await.0, StatusCode::OK);
    assert_eq!(world.get(&c_url(ORG_A, A_CLIENT), CASHIER).await.0, StatusCode::FORBIDDEN);
    let (status, wrong) = world
        .send("PUT", &c_url(ORG_A, A_CLIENT), OWNER, json!({"kind": "invoice", "template_id": quote["id"]}))
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(wrong["detail"], "This template is for the other document type");
    assert_eq!(
        world.send("PUT", &c_url(ORG_A, A_CLIENT), OWNER, json!({"kind": "invoice", "template_id": "no-such"})).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(world.send("PUT", &c_url(ORG_A, 987654), OWNER, body.clone()).await.0, StatusCode::NOT_FOUND);
    assert_eq!(world.get(&c_url(ORG_A, 987654), OWNER).await.0, StatusCode::NOT_FOUND);
    // Org B's customer through org A's URL, and org A's customer through org B's.
    assert_eq!(world.send("PUT", &c_url(ORG_A, B_CLIENT), OWNER, body.clone()).await.0, StatusCode::NOT_FOUND);
    assert_eq!(world.send("PUT", &c_url(ORG_B, A_CLIENT), B_OWNER, body.clone()).await.0, StatusCode::NOT_FOUND);
    assert_eq!(world.get(&c_url(ORG_B, A_CLIENT), B_OWNER).await.0, StatusCode::NOT_FOUND);
    for bad in [
        json!({"kind": "receipt", "template_id": invoice["id"]}),
        json!({"template_id": invoice["id"]}),
        json!({"kind": "invoice"}),
        json!({"kind": "invoice", "template_id": invoice["id"], "client_id": 5}),
        json!({"kind": "invoice", "template_id": "bad id!"}),
    ] {
        assert_eq!(world.send("PUT", &c_url(ORG_A, A_CLIENT), OWNER, bad.clone()).await.0, StatusCode::UNPROCESSABLE_ENTITY, "{}", bad);
    }
}

#[tokio::test]
async fn the_clients_module_must_be_on_when_enforcement_is_enforce() {
    let world = world_with(true, "").await;
    world.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = 1 AND module_id = 'clients'", vec![]).await;
    let (status, body) = world.get(&c_url(ORG_A, A_CLIENT), OWNER).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["detail"], "Your organization is not subscribed to the 'clients' module");
    // In "log" mode the same request only logs.
    let relaxed = world_with(false, "").await;
    relaxed.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = 1 AND module_id = 'clients'", vec![]).await;
    assert_eq!(relaxed.get(&c_url(ORG_A, A_CLIENT), OWNER).await.0, StatusCode::OK);
}

// ---------------------------------------------------------------- clients: tax_id

fn clients_url(org: i64) -> String {
    format!("/api/v1/organizations/{}/clients", org)
}

#[tokio::test]
async fn a_client_is_saved_with_a_trimmed_tax_id_and_returns_it() {
    let world = world().await;
    let (status, created) = world
        .send("POST", &clients_url(ORG_A), OWNER, json!({"name": "Tax Co", "tax_id": "  29ABCDE1234F1Z5  "}))
        .await;
    assert_eq!(status, StatusCode::OK, "{}", created);
    assert_eq!(created["tax_id"], "29ABCDE1234F1Z5");
    assert_eq!(created["org_id"], ORG_A);
    assert_eq!(created["status"], "Active");
    assert_eq!(created["meta_json"], json!({}));
    let (_, listed) = world.get(&clients_url(ORG_A), OWNER).await;
    let found = listed.as_array().unwrap().iter().find(|c| c["id"] == created["id"]).unwrap();
    assert_eq!(found["tax_id"], "29ABCDE1234F1Z5");
    // The seeded client (created before the feature) reads an empty string.
    let seeded = listed.as_array().unwrap().iter().find(|c| c["id"] == A_CLIENT).unwrap();
    assert_eq!(seeded["tax_id"], "");
    assert_eq!(world.event_types("client.created").await, vec!["client.created"]);
}

#[tokio::test]
async fn tax_id_is_limited_to_50_characters_after_trimming() {
    let world = world().await;
    let post = |tax_id: Value| {
        let world = &world;
        async move {
            world
                .send("POST", &clients_url(ORG_A), OWNER, json!({"name": "T", "tax_id": tax_id}))
                .await
                .0
        }
    };
    assert_eq!(post(json!("X".repeat(50))).await, StatusCode::OK);
    assert_eq!(post(json!(format!("  {}  ", "X".repeat(50)))).await, StatusCode::OK);
    assert_eq!(post(json!("X".repeat(51))).await, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(post(json!(123)).await, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn an_update_changes_clears_and_keeps_the_tax_id() {
    let world = world().await;
    let url = format!("{}/{}", clients_url(ORG_A), A_CLIENT);
    let (_, first) = world.send("PUT", &url, OWNER, json!({"name": "A Client", "tax_id": "TRN-1"})).await;
    assert_eq!(first["tax_id"], "TRN-1");
    // A payload that does not send the key (an older client sending the record back) leaves it alone.
    let (_, kept) = world.send("PUT", &url, OWNER, json!({"name": "A Client renamed"})).await;
    assert_eq!(kept["tax_id"], "TRN-1");
    assert_eq!(kept["name"], "A Client renamed");
    let (_, changed) = world.send("PUT", &url, OWNER, json!({"name": "A Client renamed", "tax_id": " TRN-2 "})).await;
    assert_eq!(changed["tax_id"], "TRN-2");
    let (status, cleared) = world.send("PUT", &url, OWNER, json!({"name": "A Client renamed", "tax_id": ""})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cleared["tax_id"], "");
    assert_eq!(world.event_types("client.updated").await.len(), 4);
}

#[tokio::test]
async fn tax_ids_do_not_cross_organizations_and_read_only_roles_cannot_write() {
    let world = world().await;
    let crossed = world
        .send("PUT", &format!("{}/{}", clients_url(ORG_A), B_CLIENT), OWNER, json!({"name": "x", "tax_id": "HIJACK"}))
        .await;
    assert_eq!(crossed.0, StatusCode::NOT_FOUND);
    let stored = world.rows("SELECT tax_id FROM clients WHERE id = 2", vec![]).await;
    assert_eq!(stored[0]["tax_id"], "");
    for user in [VIEWER, CASHIER] {
        let (status, _) = world
            .send("PUT", &format!("{}/{}", clients_url(ORG_A), A_CLIENT), user, json!({"name": "A Client", "tax_id": "NOPE"}))
            .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }
    // Every member who reads clients sees the tax id, the cashier included (RETAIL_READ_ROLES).
    world.send("PUT", &format!("{}/{}", clients_url(ORG_A), A_CLIENT), OWNER, json!({"name": "A Client", "tax_id": "SEEN-1"})).await;
    for user in [OWNER, ADMIN, MEMBER, VIEWER, CASHIER] {
        let (status, listed) = world.get(&clients_url(ORG_A), user).await;
        assert_eq!(status, StatusCode::OK, "user {}", user);
        assert_eq!(listed.as_array().unwrap().iter().find(|c| c["id"] == A_CLIENT).unwrap()["tax_id"], "SEEN-1");
    }
}

#[tokio::test]
async fn deleting_a_customer_clears_its_default_templates() {
    let world = world().await;
    let invoice = make(&world, ORG_A, OWNER, json!({"name": "Inv", "kind": "invoice"})).await;
    world.send("PUT", &c_url(ORG_A, A_CLIENT), OWNER, json!({"kind": "invoice", "template_id": invoice["id"]})).await;
    let (status, _) = world.delete(&format!("{}/{}", clients_url(ORG_A), A_CLIENT), OWNER).await;
    assert_eq!(status, StatusCode::OK);
    let rows = world.rows("SELECT COUNT(*) AS n FROM client_template_defaults", vec![]).await;
    assert_eq!(rows[0]["n"], 0);
    assert_eq!(world.event_types("client.deleted").await, vec!["client.deleted"]);
    // Another organization's customer is a 404, and nothing is deleted.
    assert_eq!(world.delete(&format!("{}/{}", clients_url(ORG_A), B_CLIENT), OWNER).await.0, StatusCode::NOT_FOUND);
    assert_eq!(world.rows("SELECT id FROM clients WHERE id = 2", vec![]).await.len(), 1);
}

// ---------------------------------------------------------------- letters

const PDF: &[u8] = b"%PDF-1.4 letter";

fn l_url(org: i64, suffix: &str) -> String {
    format!("/api/v1/organizations/{}/letters{}", org, suffix)
}

fn multipart_body(metadata: &Value, pdf: Option<&[u8]>) -> (Vec<u8>, String) {
    let boundary = "----rookTestBoundary";
    let mut body = Vec::new();
    body.extend_from_slice(
        format!(
            "--{}\r\nContent-Disposition: form-data; name=\"metadata\"\r\n\r\n{}\r\n",
            boundary, metadata
        )
        .as_bytes(),
    );
    if let Some(pdf) = pdf {
        body.extend_from_slice(
            format!(
                "--{}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"l.pdf\"\r\nContent-Type: application/pdf\r\n\r\n",
                boundary
            )
            .as_bytes(),
        );
        body.extend_from_slice(pdf);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{}--\r\n", boundary).as_bytes());
    (body, format!("multipart/form-data; boundary={}", boundary))
}

fn letter_meta(extra: Value) -> Value {
    let mut meta = json!({"letter_type": "offer", "issue_date": "2026-01-01"});
    for (key, value) in extra.as_object().unwrap() {
        meta[key] = value.clone();
    }
    meta
}

async fn save_letter(world: &World, org: i64, user: i64, extra: Value, pdf: Option<&[u8]>) -> (StatusCode, Value) {
    let (body, content_type) = multipart_body(&letter_meta(extra), pdf);
    world.call("POST", &l_url(org, ""), Some(user), body, Some(&content_type)).await
}

async fn edit_letter(world: &World, org: i64, user: i64, id: i64, extra: Value, pdf: Option<&[u8]>) -> (StatusCode, Value) {
    let (body, content_type) = multipart_body(&letter_meta(extra), pdf);
    world.call("PUT", &l_url(org, &format!("/{}", id)), Some(user), body, Some(&content_type)).await
}

fn composed() -> Value {
    json!({
        "letter_type": "experience", "subject": "Experience letter", "candidate_name": "Asha Raman", "signatory_name": "R. Menon",
        "body_html": "<p>This is to certify that <strong>Asha Raman</strong> worked with us.</p>",
        "template_id": "tpl-1", "template_version": 3, "template_name": "Experience (formal)"
    })
}

#[tokio::test]
async fn a_letter_saved_the_old_way_keeps_working_and_has_no_body() {
    let world = world().await;
    let (status, row) = save_letter(&world, ORG_A, MEMBER, json!({"candidate_name": "Old Way", "details": "text", "employee_id": A_EMPLOYEE}), Some(PDF)).await;
    assert_eq!(status, StatusCode::OK, "{}", row);
    assert_eq!(row["body_html"], "");
    assert_eq!(row["client_id"], Value::Null);
    assert_eq!(row["template_id"], Value::Null);
    assert_eq!(row["updated_at"], Value::Null);
    assert_eq!(row["created_by_user_id"], MEMBER);
    let (_, listed) = world.get(&l_url(ORG_A, ""), VIEWER).await;
    assert_eq!(listed[0]["has_body"], 0);
    assert!(listed[0].get("body_html").is_none());
}

#[tokio::test]
async fn a_composed_letter_keeps_body_recipient_template_and_author() {
    let world = world().await;
    let mut extra = composed();
    extra["client_id"] = json!(A_CLIENT);
    let (status, row) = save_letter(&world, ORG_A, MEMBER, extra, Some(PDF)).await;
    assert_eq!(status, StatusCode::OK, "{}", row);
    assert_eq!(row["body_html"], composed()["body_html"]);
    assert_eq!(row["client_id"], A_CLIENT);
    assert_eq!(row["employee_id"], Value::Null);
    assert_eq!(row["template_id"], "tpl-1");
    assert_eq!(row["template_version"], 3);
    assert_eq!(row["template_name"], "Experience (formal)");
    assert_eq!(row["org_id"], ORG_A);
    let id = row["id"].as_i64().unwrap();
    let (status, fetched) = world.get(&l_url(ORG_A, &format!("/{}", id)), VIEWER).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(fetched["body_html"], composed()["body_html"]);
    let (_, listed) = world.get(&l_url(ORG_A, ""), VIEWER).await;
    assert_eq!(listed[0]["has_body"], 1);
    let events = world
        .rows("SELECT entity_type, entity_id, payload_json, actor_id FROM events WHERE event_type = 'letter.created'", vec![])
        .await;
    assert_eq!(events[0]["entity_id"], id);
    assert_eq!(events[0]["entity_type"], "letters");
    assert_eq!(events[0]["actor_id"], MEMBER);
    let payload: Value = serde_json::from_str(events[0]["payload_json"].as_str().unwrap()).unwrap();
    assert_eq!(payload, json!({"letter_type": "experience", "template_id": "tpl-1"}));
}

#[tokio::test]
async fn the_name_is_filled_in_from_the_employee_or_customer_when_left_empty() {
    let world = world().await;
    let (_, by_employee) = save_letter(&world, ORG_A, MEMBER, json!({"employee_id": A_EMPLOYEE, "body_html": "<p>x</p>"}), Some(PDF)).await;
    assert_eq!(by_employee["candidate_name"], "Asha Raman");
    let (_, by_client) = save_letter(&world, ORG_A, MEMBER, json!({"client_id": A_CLIENT, "body_html": "<p>x</p>"}), Some(PDF)).await;
    assert_eq!(by_client["candidate_name"], "A Client");
    let (_, typed) = save_letter(&world, ORG_A, MEMBER, json!({"client_id": A_CLIENT, "candidate_name": "Attn: Accounts"}), Some(PDF)).await;
    assert_eq!(typed["candidate_name"], "Attn: Accounts");
}

#[tokio::test]
async fn the_employee_keeps_a_copy_of_the_pdf_on_their_file() {
    let world = world().await;
    let (_, row) = save_letter(&world, ORG_A, MEMBER, json!({"employee_id": A_EMPLOYEE, "candidate_name": "Asha"}), Some(PDF)).await;
    assert_eq!(row["storage_key"], Value::Null);
    let attachments = world
        .rows("SELECT owner_type, owner_id, filename, mime_type, size_bytes, bytes FROM attachments WHERE org_id = 1", vec![])
        .await;
    assert_eq!(attachments.len(), 1);
    assert_eq!(attachments[0]["owner_type"], "employee");
    assert_eq!(attachments[0]["owner_id"], A_EMPLOYEE);
    assert_eq!(attachments[0]["filename"], "offer.pdf");
    assert_eq!(attachments[0]["mime_type"], "application/pdf");
    assert_eq!(attachments[0]["size_bytes"], PDF.len() as i64);
    assert_eq!(world.event_types("attachment.created").await.len(), 1);
    let documents = world.rows("SELECT title, status, file_url FROM employee_documents", vec![]).await;
    assert_eq!(documents.len(), 1);
    assert_eq!(documents[0]["status"], "VERIFIED");
    assert!(documents[0]["file_url"].as_str().unwrap().ends_with("/content"));
    // A customer's letter has no employee file.
    save_letter(&world, ORG_A, MEMBER, json!({"client_id": A_CLIENT, "candidate_name": "Cust"}), Some(PDF)).await;
    assert_eq!(world.rows("SELECT id FROM attachments", vec![]).await.len(), 1);
}

#[tokio::test]
async fn invalid_letter_metadata_is_a_422_with_the_python_messages() {
    let world = world().await;
    let both = save_letter(&world, ORG_A, MEMBER, json!({"employee_id": A_EMPLOYEE, "client_id": A_CLIENT}), Some(PDF)).await;
    assert_eq!(both.0, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(both.1["detail"], "A letter is written to an employee or to a customer, not both");
    let nobody = save_letter(&world, ORG_A, MEMBER, json!({"body_html": "<p>Dear all</p>"}), Some(PDF)).await;
    assert!(nobody.1["detail"].as_str().unwrap().starts_with("Say who the letter is for"));
    let over = save_letter(&world, ORG_A, MEMBER, json!({"candidate_name": "Big", "body_html": "a".repeat(64 * 1024 + 1)}), Some(PDF)).await;
    assert_eq!(over.0, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(over.1["detail"].as_str().unwrap().starts_with("The letter is too long: at most 64 KB"));
    let meta = save_letter(&world, ORG_A, MEMBER, json!({"meta_json": {"blob": "x".repeat(17_000)}}), Some(PDF)).await;
    assert!(meta.1["detail"].as_str().unwrap().starts_with("meta_json must be at most 16384 bytes"));
    let version = save_letter(&world, ORG_A, MEMBER, json!({"candidate_name": "T", "template_version": 2}), Some(PDF)).await;
    assert_eq!(version.1["detail"], "A template version or name needs the template it belongs to");
    let kind = save_letter(&world, ORG_A, MEMBER, json!({"letter_type": "has space"}), Some(PDF)).await;
    assert_eq!(kind.1["detail"], "The letter type can only use letters and underscores, up to 40 characters");
    let unknown = save_letter(&world, ORG_A, MEMBER, json!({"surprise": 1}), Some(PDF)).await;
    assert_eq!(unknown.0, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(unknown.1["detail"], "Invalid letter metadata");
    let empty = save_letter(&world, ORG_A, MEMBER, json!({"candidate_name": "T"}), Some(b"")).await;
    assert_eq!(empty.0, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(empty.1["detail"], "Letter PDF is empty");
    // A blank template id is none, and the cap counts at-cap text as fine.
    let blank = save_letter(&world, ORG_A, MEMBER, json!({"candidate_name": "T", "template_id": "  ", "template_name": ""}), Some(PDF)).await;
    assert_eq!(blank.0, StatusCode::OK);
    assert_eq!(blank.1["template_id"], Value::Null);
    let at_cap = save_letter(&world, ORG_A, MEMBER, json!({"candidate_name": "Big", "body_html": "a".repeat(64 * 1024)}), Some(PDF)).await;
    assert_eq!(at_cap.0, StatusCode::OK);
    assert_eq!(world.rows("SELECT id FROM letters WHERE subject = 'x'", vec![]).await.len(), 0);
}

#[tokio::test]
async fn a_missing_part_or_a_non_multipart_request_is_a_422_and_a_broken_body_a_400() {
    let world = world().await;
    let (body, content_type) = multipart_body(&letter_meta(json!({})), None);
    let (status, response) = world.call("POST", &l_url(ORG_A, ""), Some(MEMBER), body, Some(&content_type)).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(response["detail"][0]["loc"], json!(["body", "file"]));
    let (status, response) = world.send("POST", &l_url(ORG_A, ""), MEMBER, letter_meta(json!({}))).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(response["detail"].as_array().unwrap().len(), 2);
    let (status, response) = world
        .call("POST", &l_url(ORG_A, ""), Some(MEMBER), b"garbage".to_vec(), Some("multipart/form-data; boundary=zzz"))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(response["detail"], "There was an error parsing the body");
}

#[tokio::test]
async fn another_organizations_employee_or_customer_cannot_be_used() {
    let world = world().await;
    for extra in [json!({"employee_id": A_EMPLOYEE}), json!({"client_id": A_CLIENT})] {
        let mut meta = composed();
        for (key, value) in extra.as_object().unwrap() {
            meta[key] = value.clone();
        }
        let (status, _) = save_letter(&world, ORG_B, B_OWNER, meta, Some(PDF)).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
    }
    assert!(world.rows("SELECT id FROM letters WHERE org_id = 2", vec![]).await.is_empty());
    assert!(world.rows("SELECT id FROM attachments", vec![]).await.is_empty());
    // And on edit.
    let (_, mine) = save_letter(&world, ORG_B, B_OWNER, composed(), Some(PDF)).await;
    let mut meta = composed();
    meta["client_id"] = json!(A_CLIENT);
    let (status, _) = edit_letter(&world, ORG_B, B_OWNER, mine["id"].as_i64().unwrap(), meta, None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (_, still) = world.get(&l_url(ORG_B, &format!("/{}", mine["id"])), B_OWNER).await;
    assert_eq!(still["client_id"], Value::Null);
}

#[tokio::test]
async fn one_organizations_letters_are_invisible_to_another() {
    let world = world().await;
    let mut extra = composed();
    extra["client_id"] = json!(A_CLIENT);
    let (_, a_letter) = save_letter(&world, ORG_A, MEMBER, extra, Some(PDF)).await;
    let id = a_letter["id"].as_i64().unwrap();
    let (_, listed) = world.get(&l_url(ORG_B, ""), B_OWNER).await;
    assert_eq!(listed, json!([]));
    for query in [format!("?client_id={}", A_CLIENT), format!("?employee_id={}", A_EMPLOYEE)] {
        let (_, found) = world.get(&format!("{}{}", l_url(ORG_B, ""), query), B_OWNER).await;
        assert_eq!(found, json!([]));
    }
    assert_eq!(world.get(&l_url(ORG_B, &format!("/{}", id)), B_OWNER).await.0, StatusCode::NOT_FOUND);
    assert_eq!(world.delete(&l_url(ORG_B, &format!("/{}", id)), B_OWNER).await.0, StatusCode::NOT_FOUND);
    assert_eq!(edit_letter(&world, ORG_B, B_OWNER, id, composed(), None).await.0, StatusCode::NOT_FOUND);
    let (_, still) = world.get(&l_url(ORG_A, &format!("/{}", id)), OWNER).await;
    assert_eq!(still["body_html"], composed()["body_html"]);
}

async fn seed_list(world: &World) -> Vec<Value> {
    let mut rows = Vec::new();
    rows.push(save_letter(world, ORG_A, MEMBER, json!({"letter_type": "experience", "subject": "Experience Letter", "employee_id": A_EMPLOYEE, "candidate_name": "Asha Raman", "body_html": "<p>e</p>"}), Some(PDF)).await.1);
    rows.push(save_letter(world, ORG_A, MEMBER, json!({"letter_type": "warning", "subject": "Formal Warning", "client_id": A_CLIENT, "candidate_name": "Rahul 100% Co"}), Some(PDF)).await.1);
    rows.push(save_letter(world, ORG_A, MEMBER, json!({"letter_type": "promotion", "subject": "Promotion & Role Change", "candidate_name": "snake_case Person"}), Some(PDF)).await.1);
    rows
}

fn ids(value: &Value) -> Vec<i64> {
    value.as_array().unwrap().iter().map(|r| r["id"].as_i64().unwrap()).collect()
}

#[tokio::test]
async fn the_list_is_a_bare_newest_first_list_with_filters_search_and_paging() {
    let world = world().await;
    let rows = seed_list(&world).await;
    let (exp, warn, promo) = (rows[0]["id"].as_i64().unwrap(), rows[1]["id"].as_i64().unwrap(), rows[2]["id"].as_i64().unwrap());
    let get = |query: String| {
        let world = &world;
        async move { world.get(&format!("{}{}", l_url(ORG_A, ""), query), VIEWER).await }
    };
    let (status, all) = get(String::new()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(ids(&all), vec![promo, warn, exp]);
    assert_eq!(ids(&get(format!("?employee_id={}", A_EMPLOYEE)).await.1), vec![exp]);
    assert_eq!(ids(&get(format!("?client_id={}", A_CLIENT)).await.1), vec![warn]);
    assert_eq!(ids(&get("?letter_type=promotion".to_string()).await.1), vec![promo]);
    assert_eq!(ids(&get("?letter_type=nothing".to_string()).await.1), Vec::<i64>::new());
    assert_eq!(ids(&get(format!("?client_id={}&letter_type=experience", A_CLIENT)).await.1), Vec::<i64>::new());
    // Search: subject or recipient, ignoring case; % and _ are literal.
    assert_eq!(ids(&get("?q=formal%20warn".to_string()).await.1), vec![warn]);
    assert_eq!(ids(&get("?q=ASHA".to_string()).await.1), vec![exp]);
    assert_eq!(ids(&get("?q=100%25".to_string()).await.1), vec![warn]);
    assert_eq!(ids(&get("?q=snake_case".to_string()).await.1), vec![promo]);
    assert_eq!(ids(&get("?q=".to_string()).await.1).len(), 3);
    // Paging.
    assert_eq!(ids(&get("?limit=2".to_string()).await.1), vec![promo, warn]);
    assert_eq!(ids(&get("?limit=2&offset=2".to_string()).await.1), vec![exp]);
    assert_eq!(ids(&get("?limit=2&offset=3".to_string()).await.1), Vec::<i64>::new());
    for bad in ["?limit=0", "?limit=501", "?offset=-1", "?limit=abc"] {
        assert_eq!(get(bad.to_string()).await.0, StatusCode::UNPROCESSABLE_ENTITY, "{}", bad);
    }
    assert!(all.as_array().unwrap().iter().all(|r| r.get("body_html").is_none()));
    assert_eq!(all[2]["has_body"], 1);
    assert_eq!(all[1]["has_body"], 0);
}

#[tokio::test]
async fn read_and_save_follow_the_roles_and_the_letters_module_gates_every_route() {
    let world = world().await;
    let (_, seeded) = save_letter(&world, ORG_A, OWNER, composed(), Some(PDF)).await;
    let id = seeded["id"].as_i64().unwrap();
    for (user, can_read, can_save) in [(OWNER, true, true), (ADMIN, true, true), (MEMBER, true, true), (VIEWER, true, false), (CASHIER, false, false)] {
        let read = world.get(&l_url(ORG_A, ""), user).await.0;
        let one = world.get(&l_url(ORG_A, &format!("/{}", id)), user).await.0;
        let wrote = save_letter(&world, ORG_A, user, composed(), Some(PDF)).await.0;
        assert_eq!((read == StatusCode::OK, one == StatusCode::OK, wrote == StatusCode::OK), (can_read, can_read, can_save), "user {}", user);
        assert!([StatusCode::OK, StatusCode::FORBIDDEN].contains(&read));
        assert!([StatusCode::OK, StatusCode::FORBIDDEN].contains(&wrote));
    }
    let strict = world_with(true, "").await;
    strict.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = 1 AND module_id = 'letters'", vec![]).await;
    let (status, body) = strict.get(&l_url(ORG_A, ""), OWNER).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["detail"], "Your organization is not subscribed to the 'letters' module");
}

#[tokio::test]
async fn only_an_owner_or_admin_can_edit_a_saved_letter_and_an_edit_replaces_the_fields() {
    let world = world().await;
    let mut first = composed();
    first["client_id"] = json!(A_CLIENT);
    let (_, row) = save_letter(&world, ORG_A, MEMBER, first, Some(PDF)).await;
    let id = row["id"].as_i64().unwrap();
    for (user, allowed) in [(OWNER, true), (ADMIN, true), (MEMBER, false), (VIEWER, false), (CASHIER, false)] {
        let mut meta = composed();
        meta["subject"] = json!("Changed");
        let (status, _) = edit_letter(&world, ORG_A, user, id, meta, None).await;
        assert_eq!(status, if allowed { StatusCode::OK } else { StatusCode::FORBIDDEN }, "user {}", user);
    }
    let before = world.rows("SELECT COALESCE(MAX(id), 0) AS n FROM events", vec![]).await[0]["n"].as_i64().unwrap();
    let changed = json!({
        "letter_type": "warning", "subject": "Warning", "candidate_name": "Asha R.", "signatory_name": "S. Iyer", "signatory_title": "HR",
        "details": "d", "body_html": "<p>Revised</p>", "employee_id": A_EMPLOYEE, "template_id": "tpl-2", "template_version": 1,
        "template_name": "Warning", "issue_date": "2026-02-02", "meta_json": {"k": 1}
    });
    let (status, out) = edit_letter(&world, ORG_A, ADMIN, id, changed, None).await;
    assert_eq!(status, StatusCode::OK, "{}", out);
    assert_eq!(out["id"], id);
    assert_eq!(out["body_html"], "<p>Revised</p>");
    assert_eq!(out["letter_type"], "warning");
    assert_eq!(out["employee_id"], A_EMPLOYEE);
    assert_eq!(out["client_id"], Value::Null); // the recipient was replaced, not merged
    assert_eq!(out["template_id"], "tpl-2");
    assert_eq!(out["issue_date"], "2026-02-02");
    assert_eq!(serde_json::from_str::<Value>(out["meta_json"].as_str().unwrap()).unwrap(), json!({"k": 1}));
    assert!(out["updated_at"].is_string());
    assert_eq!(out["created_at"], row["created_at"]);
    assert_eq!(out["created_by_user_id"], MEMBER);
    let events = world
        .rows("SELECT event_type, org_id, actor_id, entity_type, entity_id, payload_json FROM events WHERE id > ?", vec![LibsqlValue::Integer(before)])
        .await;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["event_type"], "letter.updated");
    assert_eq!(events[0]["org_id"], ORG_A);
    assert_eq!(events[0]["actor_id"], ADMIN);
    assert_eq!(events[0]["entity_id"], id);
    let payload: Value = serde_json::from_str(events[0]["payload_json"].as_str().unwrap()).unwrap();
    assert_eq!(payload, json!({"letter_type": "warning", "pdf_replaced": false, "template_id": "tpl-2"}));
}

#[tokio::test]
async fn an_edit_is_checked_before_anything_is_written() {
    let world = world().await;
    let (_, row) = save_letter(&world, ORG_A, MEMBER, composed(), Some(PDF)).await;
    let id = row["id"].as_i64().unwrap();
    let mut too_long = composed();
    too_long["body_html"] = json!("a".repeat(64 * 1024 + 1));
    let (status, body) = edit_letter(&world, ORG_A, ADMIN, id, too_long, None).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(body["detail"].as_str().unwrap().starts_with("The letter is too long"));
    let (status, body) = edit_letter(&world, ORG_A, ADMIN, id, composed(), Some(b"")).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["detail"], "Letter PDF is empty");
    // An unknown letter is a 404 even when the metadata is bad (FastAPI looks it up first).
    assert_eq!(edit_letter(&world, ORG_A, ADMIN, 999_999, composed(), None).await.0, StatusCode::NOT_FOUND);
    let mut bad = composed();
    bad["surprise"] = json!(1);
    assert_eq!(edit_letter(&world, ORG_A, ADMIN, 999_999, bad, None).await.0, StatusCode::NOT_FOUND);
    assert!(world.event_types("letter.updated").await.is_empty());
    // A PDF sent on an edit with no storage configured is accepted and dropped, as in FastAPI: the key stays as it was.
    let (status, kept) = edit_letter(&world, ORG_A, ADMIN, id, composed(), Some(b"%PDF-1.4 second")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(kept["storage_key"], row["storage_key"]);
}

#[tokio::test]
async fn deleting_a_letter_removes_the_row_and_records_the_event() {
    let world = world().await;
    for (user, allowed) in [(MEMBER, false), (VIEWER, false), (CASHIER, false), (ADMIN, true)] {
        let mut meta = composed();
        meta["client_id"] = json!(A_CLIENT);
        let (_, row) = save_letter(&world, ORG_A, OWNER, meta, Some(PDF)).await;
        let id = row["id"].as_i64().unwrap();
        let (status, _) = world.delete(&l_url(ORG_A, &format!("/{}", id)), user).await;
        assert_eq!(status, if allowed { StatusCode::NO_CONTENT } else { StatusCode::FORBIDDEN }, "user {}", user);
        let gone = world.get(&l_url(ORG_A, &format!("/{}", id)), OWNER).await.0;
        assert_eq!(gone, if allowed { StatusCode::NOT_FOUND } else { StatusCode::OK });
    }
    assert_eq!(world.event_types("letter.deleted").await, vec!["letter.deleted"]);
    assert_eq!(world.delete(&l_url(ORG_A, "/999999"), OWNER).await.0, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn with_object_storage_configured_a_pdf_upload_is_answered_501_and_nothing_is_written() {
    let world = world_with(false, "https://objectstorage.example/p/abc/").await;
    let (status, body) = save_letter(&world, ORG_A, MEMBER, composed(), Some(PDF)).await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
    assert!(body["detail"].as_str().unwrap().contains("not available in this service yet"));
    assert!(world.rows("SELECT id FROM letters", vec![]).await.is_empty());
    assert!(world.event_types("letter.%").await.is_empty());
    // Metadata errors are still reported first, and reads keep working.
    let bad = save_letter(&world, ORG_A, MEMBER, json!({"letter_type": "has space"}), Some(PDF)).await;
    assert_eq!(bad.0, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(world.get(&l_url(ORG_A, ""), VIEWER).await.0, StatusCode::OK);
    // An edit without a file needs no storage; one with a file does.
    world
        .execute(
            "INSERT INTO letters (org_id, candidate_name, letter_type, issue_date, subject, storage_key) VALUES (1, 'Seed', 'offer', '2026-01-01', 's', 'k')",
            vec![],
        )
        .await;
    let id = world.rows("SELECT id FROM letters", vec![]).await[0]["id"].as_i64().unwrap();
    assert_eq!(edit_letter(&world, ORG_A, ADMIN, id, composed(), None).await.0, StatusCode::OK);
    assert_eq!(edit_letter(&world, ORG_A, ADMIN, id, composed(), Some(PDF)).await.0, StatusCode::NOT_IMPLEMENTED);
}
