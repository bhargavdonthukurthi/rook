//! Shared plumbing for `tests/tenancy_matrix_test.rs`: seeded tenants and actors, an in-process
//! router harness, the route-table parser and a few database fingerprinting helpers.
//!
//! Conventions mirror the other integration tests: a throw-away libsql file in the OS temp dir,
//! `migrate()` for the schema, hand-signed access tokens and `tower::ServiceExt::oneshot` against
//! `create_router`.
#![allow(dead_code)]

use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use jsonwebtoken::{EncodingKey, Header, encode};
use libsql::{Builder, Connection, Value as DbValue};
use rust_api::{
    auth::Claims, config::Config, migrations::migrate, modules::CANONICAL_MODULE_IDS,
    routes::create_router, state::AppState, storage::ObjectStorage,
};
use std::collections::BTreeSet;
use std::sync::{Arc, Once};
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

pub mod matrix;

pub use matrix::ORG_PREFIX;

pub const JWT_SECRET: &str = "test_jwt_secret_at_least_32_bytes_long";

static TEST_ENCRYPTION_SETUP: Once = Once::new();

fn configure_test_encryption() {
    TEST_ENCRYPTION_SETUP.call_once(|| {
        let configured = std::env::var("PII_ENCRYPTION_KEY")
            .or_else(|_| std::env::var("ROOK_PII_KEYS"))
            .is_ok_and(|value| !value.trim().is_empty());
        if !configured {
            // All harnesses initialize here before creating state or handling requests.
            // Keep one test-only key for the process so parallel fixtures never rotate it.
            unsafe {
                std::env::set_var("PII_ENCRYPTION_KEY", fernet::Fernet::generate_key());
            }
        }
    });
}

// ---------------------------------------------------------------------------------------------
// Actors
// ---------------------------------------------------------------------------------------------

/// Owner of org A.
pub const OWNER_A: i64 = 1;
/// Owner of org B.
pub const OWNER_B: i64 = 2;
/// Role holders inside org A (and members of nothing else).
pub const VIEWER_A: i64 = 3;
pub const MEMBER_A: i64 = 4;
pub const CASHIER_A: i64 = 5;
pub const ADMIN_A: i64 = 6;
/// A user who belongs to no organization at all.
pub const OUTSIDER: i64 = 7;

pub fn actor_for_role(role: &str) -> i64 {
    match role {
        "viewer" => VIEWER_A,
        "member" => MEMBER_A,
        "cashier" => CASHIER_A,
        "admin" => ADMIN_A,
        other => panic!("tenancy matrix: unknown role `{}`", other),
    }
}

pub fn token_for(user_id: i64) -> String {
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
        &EncodingKey::from_secret(JWT_SECRET.as_bytes()).unwrap(),
    )
    .unwrap()
}

// ---------------------------------------------------------------------------------------------
// Tenants
// ---------------------------------------------------------------------------------------------

/// One seeded organization and the ids of one record per tenant-owned table. Every name written
/// to the database starts with `tag`, so a leak shows up as the other tenant's tag in a response.
pub struct Tenant {
    pub org_id: i64,
    pub tag: &'static str,
    pub owner: i64,
    pub client: i64,
    pub project: i64,
    pub document: i64,
    pub letter: i64,
    pub item: i64,
    pub employee: i64,
    pub supplier: i64,
    pub tax_rate: i64,
    pub contract: i64,
    pub price_list: i64,
    pub attachment: i64,
    pub sale: i64,
    pub template: &'static str,
}

pub static TENANT_A: Tenant = Tenant {
    org_id: 1,
    tag: "TENANT-A",
    owner: OWNER_A,
    client: 101,
    project: 102,
    document: 103,
    letter: 104,
    item: 105,
    employee: 106,
    supplier: 107,
    tax_rate: 108,
    contract: 109,
    price_list: 110,
    attachment: 111,
    sale: 112,
    template: "tpl-a-1",
};

pub static TENANT_B: Tenant = Tenant {
    org_id: 2,
    tag: "TENANT-B",
    owner: OWNER_B,
    client: 201,
    project: 202,
    document: 203,
    letter: 204,
    item: 205,
    employee: 206,
    supplier: 207,
    tax_rate: 208,
    contract: 209,
    price_list: 210,
    attachment: 211,
    sale: 212,
    template: "tpl-b-1",
};

/// Placeholder values for a route template: `org_id` is the org in the URL, every other id comes
/// from `ids_from` (so a request can name org A in the path and org B's records in the ids).
pub fn tenant_vals(org_id: i64, ids_from: &Tenant) -> Vec<(&'static str, String)> {
    vec![
        ("org_id", org_id.to_string()),
        ("client_id", ids_from.client.to_string()),
        ("project_id", ids_from.project.to_string()),
        ("document_id", ids_from.document.to_string()),
        ("quote_id", ids_from.document.to_string()),
        ("letter_id", ids_from.letter.to_string()),
        ("item_id", ids_from.item.to_string()),
        ("employee_id", ids_from.employee.to_string()),
        ("supplier_id", ids_from.supplier.to_string()),
        ("tax_rate_id", ids_from.tax_rate.to_string()),
        ("contract_id", ids_from.contract.to_string()),
        ("price_list_id", ids_from.price_list.to_string()),
        ("attachment_id", ids_from.attachment.to_string()),
        ("entry_id", ids_from.sale.to_string()),
        ("account_entry_id", ids_from.sale.to_string()),
        ("user_id", ids_from.owner.to_string()),
        ("template_id", ids_from.template.to_string()),
    ]
}

fn default_value(placeholder: &str) -> &'static str {
    match placeholder {
        "close_date" => "2024-01-01",
        "kind" => "invoice",
        "asset_type" => "logo",
        "template_id" => "tpl-none",
        "job_id" => "job-none",
        _ => "1",
    }
}

/// Replaces every `{name}` in `template` with the matching value from `vals`, or a harmless
/// default when the name is not listed.
pub fn fill_path(template: &str, vals: &[(&str, String)]) -> String {
    let mut out = String::new();
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let close = open
            + rest[open..]
                .find('}')
                .expect("unclosed `{` in route template");
        let name = &rest[open + 1..close];
        match vals.iter().find(|(key, _)| *key == name) {
            Some((_, value)) => out.push_str(value),
            None => out.push_str(default_value(name)),
        }
        rest = &rest[close + 1..];
    }
    out.push_str(rest);
    out
}

/// Full URL for an `ORG_ROUTES`-style suffix: `org_id` goes into the path, ids come from
/// `ids_from`.
pub fn org_url(suffix: &str, org_id: i64, ids_from: &Tenant) -> String {
    let template = format!("{}{}", ORG_PREFIX, suffix);
    fill_path(&template, &tenant_vals(org_id, ids_from))
}

/// `ORG_ROUTES` with the destructive `DELETE /organizations/{org_id}` row moved last, so that a
/// broken guard on it cannot erase the fixture half-way through a matrix run.
pub fn ordered_org_routes() -> Vec<(&'static str, &'static str)> {
    let mut rows: Vec<(&'static str, &'static str)> = matrix::ORG_ROUTES.to_vec();
    rows.sort_by_key(|(method, suffix)| *method == "DELETE" && suffix.is_empty());
    rows
}

// ---------------------------------------------------------------------------------------------
// Route table
// ---------------------------------------------------------------------------------------------

/// Every `(METHOD, path)` registered by `create_router`, read from the source of
/// `src/routes/mod.rs` (axum 0.8 offers no way to list a built router's routes).
pub fn registered_routes() -> BTreeSet<(String, String)> {
    let src = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/src/routes/mod.rs"));
    parse_routes(src)
}

/// Scans `.route("<path>", <handlers>)` calls: the first string literal after `.route(` is the
/// path and every `get(`, `post(`, `put(`, `patch(` or `delete(` token in the rest of the call is
/// a method. Line comments are ignored.
pub fn parse_routes(src: &str) -> BTreeSet<(String, String)> {
    let without_comments: Vec<&str> = src
        .lines()
        .map(|line| match line.find("//") {
            Some(idx) => &line[..idx],
            None => line,
        })
        .collect();
    let text = without_comments.join("\n");

    let mut found: BTreeSet<(String, String)> = BTreeSet::new();
    let marker = ".route(";
    let mut rest: &str = &text;
    while let Some(pos) = rest.find(marker) {
        let after = &rest[pos + marker.len()..];

        // The call's own `(` is already consumed, so depth starts at 1.
        let mut depth = 1i32;
        let mut end = after.len();
        for (idx, ch) in after.char_indices() {
            if ch == '(' {
                depth += 1;
            } else if ch == ')' {
                depth -= 1;
                if depth == 0 {
                    end = idx;
                    break;
                }
            }
        }
        let args = &after[..end];

        let open = args
            .find('"')
            .expect("`.route(` call without a path literal");
        let close = open
            + 1
            + args[open + 1..]
                .find('"')
                .expect("unterminated route path literal");
        let path = &args[open + 1..close];
        let handlers = &args[close + 1..];

        for method in ["get", "post", "put", "patch", "delete"] {
            let needle = format!("{}(", method);
            let mut from = 0usize;
            while let Some(hit) = handlers[from..].find(&needle) {
                let abs = from + hit;
                let boundary = match handlers[..abs].chars().last() {
                    Some(prev) => !(prev.is_alphanumeric() || prev == '_'),
                    None => true,
                };
                if boundary {
                    found.insert((method.to_uppercase(), path.to_string()));
                }
                from = abs + needle.len();
            }
        }

        rest = &after[end..];
    }
    found
}

// ---------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------

pub struct Resp {
    pub status: StatusCode,
    pub text: String,
}

impl Resp {
    pub fn snippet(&self) -> String {
        truncate(&self.text, 160)
    }

    /// Router-level 404/405 responses carry no body; every application error carries `detail`.
    pub fn has_app_error_body(&self) -> bool {
        self.text.contains("\"detail\"")
    }
}

pub fn truncate(s: &str, max_chars: usize) -> String {
    s.chars().take(max_chars).collect()
}

pub struct Harness {
    pub state: AppState,
    pub app: Router,
}

async fn ensure_migrated_template_db() -> std::path::PathBuf {
    let schema_sig = include_str!("../../src/migrations/mod.rs").len();
    let template_path = std::env::temp_dir().join(format!("rook_test_template_{schema_sig}.db"));
    if template_path.exists()
        && std::fs::metadata(&template_path)
            .map(|m| m.len() > 0)
            .unwrap_or(false)
    {
        return template_path;
    }

    let staging_path = std::env::temp_dir().join(format!(
        "rook_test_template_{schema_sig}_{}.tmp",
        uuid::Uuid::new_v4()
    ));
    {
        let db = Builder::new_local(staging_path.to_str().unwrap())
            .build()
            .await
            .unwrap();
        let conn = db.connect().unwrap();
        migrate(&conn).await.unwrap();
    }
    if std::fs::rename(&staging_path, &template_path).is_err() {
        let _ = std::fs::remove_file(&staging_path);
    }
    template_path
}

impl Harness {
    pub async fn new() -> Self {
        configure_test_encryption();
        let template_path = ensure_migrated_template_db().await;
        let db_path =
            std::env::temp_dir().join(format!("test_tenancy_{}.db", uuid::Uuid::new_v4()));
        std::fs::copy(&template_path, &db_path).unwrap();
        let db = Builder::new_local(db_path.to_str().unwrap())
            .build()
            .await
            .unwrap();
        let conn = db.connect().unwrap();
        seed_all(&conn).await;

        let config = Config {
            database_url: "libsql://default.turso.io".to_string(),
            database_token: "test_token".to_string(),
            local_db_path: None,
            port: 8081,
            rust_log: "info".to_string(),
            jwt_secret: JWT_SECRET.to_string(),
            jwt_issuer: "solohq-api".to_string(),
            jwt_audience: "solohq-web".to_string(),
            oci_par_url: None,
            backup_encryption_key: None,
        };

        let state = AppState::new(
            Arc::new(db),
            Arc::new(config),
            Arc::new(ObjectStorage::new(None)),
        );
        let app = create_router(state.clone());
        Harness { state, app }
    }

    pub fn conn(&self) -> Connection {
        self.state.conn().unwrap()
    }

    /// Sends one request through the real router. `user` is the numeric user id to sign a token
    /// for (None = no Authorization header); `body` is raw JSON text.
    pub async fn call(
        &self,
        method: &str,
        path: &str,
        user: Option<i64>,
        body: Option<&str>,
    ) -> Resp {
        let mut builder = Request::builder().method(method).uri(path);
        if let Some(uid) = user {
            builder = builder.header("Authorization", format!("Bearer {}", token_for(uid)));
        }
        let req = match body {
            Some(b) => builder
                .header("Content-Type", "application/json")
                .body(Body::from(b.to_string()))
                .unwrap(),
            None => builder.body(Body::empty()).unwrap(),
        };

        let resp = self.app.clone().oneshot(req).await.unwrap();
        let status = resp.status();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        Resp {
            status,
            text: String::from_utf8_lossy(&bytes).into_owned(),
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------------------------

fn text(s: &str) -> DbValue {
    DbValue::Text(s.to_string())
}

fn int(n: i64) -> DbValue {
    DbValue::Integer(n)
}

async fn run(conn: &Connection, sql: &str, params: Vec<DbValue>) {
    if let Err(err) = conn.execute(sql, params).await {
        panic!("tenancy seed failed: {}\n  sql: {}", err, sql);
    }
}

async fn seed_all(conn: &Connection) {
    // (id, username, email) -- role assignment follows below.
    let users: [(i64, &str); 7] = [
        (OWNER_A, "tenancy_owner_a"),
        (OWNER_B, "tenancy_owner_b"),
        (VIEWER_A, "tenancy_viewer_a"),
        (MEMBER_A, "tenancy_member_a"),
        (CASHIER_A, "tenancy_cashier_a"),
        (ADMIN_A, "tenancy_admin_a"),
        (OUTSIDER, "tenancy_outsider"),
    ];
    for (id, username) in users {
        run(
            conn,
            "INSERT INTO users (id, username, email, display_name, password_hash, is_super_admin) \
             VALUES (?1, ?2, ?3, ?4, 'hash', 0)",
            vec![
                int(id),
                text(username),
                text(&format!("{}@tenancy.test", username)),
                text(username),
            ],
        )
        .await;
    }

    for tenant in [&TENANT_A, &TENANT_B] {
        run(
            conn,
            "INSERT INTO orgs (id, slug, name, currency, status, created_by_user_id) \
             VALUES (?1, ?2, ?3, 'USD', 'active', ?4)",
            vec![
                int(tenant.org_id),
                text(&format!("tenancy-{}", tenant.org_id)),
                text(&format!("{}-org", tenant.tag)),
                int(tenant.owner),
            ],
        )
        .await;
        // Every module on, and the milestone-billing feature flag, so that a 403 in the matrix
        // can only come from membership or role -- never from a disabled module.
        run(
            conn,
            "UPDATE orgs SET meta_json = ?1 WHERE id = ?2",
            vec![
                text(r#"{"features":{"milestone_billing":true}}"#),
                int(tenant.org_id),
            ],
        )
        .await;
        for module in CANONICAL_MODULE_IDS {
            run(
                conn,
                "INSERT OR REPLACE INTO org_modules (org_id, module_id, enabled) VALUES (?1, ?2, 1)",
                vec![int(tenant.org_id), text(module)],
            )
            .await;
        }
    }

    let members: [(i64, i64, &str); 6] = [
        (TENANT_A.org_id, OWNER_A, "owner"),
        (TENANT_A.org_id, VIEWER_A, "viewer"),
        (TENANT_A.org_id, MEMBER_A, "member"),
        (TENANT_A.org_id, CASHIER_A, "cashier"),
        (TENANT_A.org_id, ADMIN_A, "admin"),
        (TENANT_B.org_id, OWNER_B, "owner"),
    ];
    for (org_id, user_id, role) in members {
        run(
            conn,
            "INSERT INTO org_members (org_id, user_id, role) VALUES (?1, ?2, ?3)",
            vec![int(org_id), int(user_id), text(role)],
        )
        .await;
    }

    seed_tenant(conn, &TENANT_A).await;
    seed_tenant(conn, &TENANT_B).await;
}

async fn seed_tenant(conn: &Connection, tn: &Tenant) {
    let org = int(tn.org_id);
    let named = |suffix: &str| text(&format!("{}-{}", tn.tag, suffix));

    run(
        conn,
        "INSERT INTO clients (id, org_id, name) VALUES (?1, ?2, ?3)",
        vec![int(tn.client), org.clone(), named("client")],
    )
    .await;
    run(
        conn,
        "INSERT INTO projects (id, org_id, client_id, name, start_date) \
         VALUES (?1, ?2, ?3, ?4, '2024-01-01')",
        vec![
            int(tn.project),
            org.clone(),
            int(tn.client),
            named("project"),
        ],
    )
    .await;
    run(
        conn,
        "INSERT INTO documents (id, org_id, client_id, kind, reference, status) \
         VALUES (?1, ?2, ?3, 'invoice', ?4, 'draft')",
        vec![
            int(tn.document),
            org.clone(),
            int(tn.client),
            named("INV-1"),
        ],
    )
    .await;
    run(
        conn,
        "INSERT INTO letters (id, org_id, letter_type, issue_date, subject) \
         VALUES (?1, ?2, 'offer', '2024-01-01', ?3)",
        vec![int(tn.letter), org.clone(), named("letter")],
    )
    .await;
    run(
        conn,
        "INSERT INTO items (id, org_id, name) VALUES (?1, ?2, ?3)",
        vec![int(tn.item), org.clone(), named("item")],
    )
    .await;
    run(
        conn,
        "INSERT INTO employees (id, org_id, name) VALUES (?1, ?2, ?3)",
        vec![int(tn.employee), org.clone(), named("employee")],
    )
    .await;
    run(
        conn,
        "INSERT INTO suppliers (id, org_id, name) VALUES (?1, ?2, ?3)",
        vec![int(tn.supplier), org.clone(), named("supplier")],
    )
    .await;
    run(
        conn,
        "INSERT INTO tax_rates (id, org_id, name, percent) VALUES (?1, ?2, ?3, 5.0)",
        vec![int(tn.tax_rate), org.clone(), named("tax")],
    )
    .await;
    run(
        conn,
        "INSERT INTO contracts (id, org_id, project_id, contract_number, title, start_date) \
         VALUES (?1, ?2, ?3, ?4, ?5, '2024-01-01')",
        vec![
            int(tn.contract),
            org.clone(),
            int(tn.project),
            named("C-1"),
            named("contract"),
        ],
    )
    .await;
    run(
        conn,
        "INSERT INTO price_lists (id, org_id, name) VALUES (?1, ?2, ?3)",
        vec![int(tn.price_list), org.clone(), named("price-list")],
    )
    .await;
    run(
        conn,
        "INSERT INTO document_templates (org_id, id, kind, name) VALUES (?1, ?2, 'invoice', ?3)",
        vec![org.clone(), text(tn.template), named("template")],
    )
    .await;
    run(
        conn,
        "INSERT INTO attachments (id, org_id, owner_type, owner_id, entity_type, entity_id, filename) \
         VALUES (?1, ?2, 'employee', ?3, 'employee', ?3, ?4)",
        vec![
            int(tn.attachment),
            org.clone(),
            int(tn.employee),
            named("file.txt"),
        ],
    )
    .await;
    run(
        conn,
        "INSERT INTO account_entries \
         (id, org_id, client_id, entry_type, direction, amount_minor, currency, entry_date, reference_no) \
         VALUES (?1, ?2, ?3, 'SALE', 'DEBIT', 1000, 'USD', '2024-01-01', ?4)",
        vec![int(tn.sale), org, int(tn.client), named("S-1")],
    )
    .await;
}

// ---------------------------------------------------------------------------------------------
// Database fingerprints
// ---------------------------------------------------------------------------------------------

/// Tables whose rows are compared before/after a cross-tenant attack. Every one has an `org_id`
/// column and at least two columns (the fingerprint orders by the first two).
const FINGERPRINT_TABLES: &[&str] = &[
    "clients",
    "projects",
    "documents",
    "invoice_payments",
    "letters",
    "items",
    "stock_movements",
    "employees",
    "suppliers",
    "tax_rates",
    "contracts",
    "price_lists",
    "price_list_items",
    "document_templates",
    "attachments",
    "account_entries",
    "goods_ledger_entries",
    "recurring_schedules",
    "org_members",
    "org_modules",
];

/// Every row of `org_id` in the tenant-owned tables, plus the org row itself, as one string.
pub async fn fingerprint(conn: &Connection, org_id: i64) -> String {
    let mut out = String::new();
    for table in FINGERPRINT_TABLES {
        let sql = format!("SELECT * FROM {} WHERE org_id = ?1 ORDER BY 1, 2", table);
        let mut rows = conn
            .query(&sql, vec![int(org_id)])
            .await
            .unwrap_or_else(|err| panic!("fingerprint query failed for {}: {}", table, err));
        out.push_str(&format!("[{}]\n", table));
        while let Some(row) = rows.next().await.unwrap() {
            let json = rust_api::db::row_to_json(&row).unwrap();
            out.push_str(&json.to_string());
            out.push('\n');
        }
    }

    let mut rows = conn
        .query("SELECT * FROM orgs WHERE id = ?1", vec![int(org_id)])
        .await
        .unwrap();
    out.push_str("[orgs]\n");
    while let Some(row) = rows.next().await.unwrap() {
        out.push_str(&rust_api::db::row_to_json(&row).unwrap().to_string());
        out.push('\n');
    }
    out
}

/// The `users` row (password hash, token version, status ...) as a string.
pub async fn user_fingerprint(conn: &Connection, user_id: i64) -> String {
    let mut out = String::from("[users]\n");
    let mut rows = conn
        .query("SELECT * FROM users WHERE id = ?1", vec![int(user_id)])
        .await
        .unwrap();
    while let Some(row) = rows.next().await.unwrap() {
        out.push_str(&rust_api::db::row_to_json(&row).unwrap().to_string());
        out.push('\n');
    }
    out
}

/// Tables in `org_id` that hold a row whose `column` equals `value` (`table=count` strings).
pub async fn leaks_by_ref(
    conn: &Connection,
    org_id: i64,
    tables: &[&str],
    column: &str,
    value: i64,
) -> Vec<String> {
    let mut offenders = Vec::new();
    for table in tables {
        let sql = format!(
            "SELECT COUNT(*) FROM {} WHERE org_id = ?1 AND {} = ?2",
            table, column
        );
        let mut rows = conn
            .query(&sql, vec![int(org_id), int(value)])
            .await
            .unwrap_or_else(|err| panic!("reference query failed for {}: {}", table, err));
        let row = rows
            .next()
            .await
            .unwrap()
            .expect("COUNT(*) returned no row");
        let count: i64 = row.get(0).unwrap();
        if count > 0 {
            offenders.push(format!("{}.{}={} ({} rows)", table, column, value, count));
        }
    }
    offenders
}

/// First differing line of two fingerprints, for failure messages.
pub fn first_diff(before: &str, after: &str) -> String {
    for (old, new) in before.lines().zip(after.lines()) {
        if old != new {
            return format!("  - {}\n  + {}", truncate(old, 300), truncate(new, 300));
        }
    }
    format!(
        "  line count changed: {} -> {}",
        before.lines().count(),
        after.lines().count()
    )
}
