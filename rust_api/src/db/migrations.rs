//! Migrations 39 to 43, the schema the document-template and composed-letter endpoints need. The SQL is the same as
//! `backend/app/migrations.py` (39 document_templates, 40 document_template_versions, 41 category + per-customer defaults,
//! 42 clients.tax_id, 43 letters columns + indexes), run at startup only for versions `schema_migrations` does not list yet, with the
//! version row inserted last (`INSERT OR IGNORE`, so two instances may race). `ADD COLUMN` tolerates "duplicate column name", like
//! Python's `_is_duplicate_column`. The Python service keeps its own runner: every statement is idempotent, so both can share a database.
//!
//! This module never creates the baseline schema: if `schema_migrations` lacks version 1 the Python service has not initialised the
//! database yet, and nothing is touched.

use std::collections::HashSet;

use libsql::Connection;
use serde_json::{Value, json};
use tracing::info;

use crate::{
    db::rows::{get_i64, get_str, int, query_rows},
    error::AppError,
    pyjson::{char_len, dumps_compact},
};

pub const FIRST_VERSION: i64 = 39;
pub const LATEST_VERSION: i64 = 43;

const TEMPLATE_KINDS: [&str; 3] = ["quote", "invoice", "letter"];

/// A statement and whether a "duplicate column name" failure means "already done".
type Statement = (&'static str, bool);

const MIGRATION_39: &[Statement] = &[
    (
        "CREATE TABLE IF NOT EXISTS document_templates (
            org_id INTEGER NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('quote', 'invoice', 'letter')),
            name TEXT NOT NULL, schema_json TEXT NOT NULL DEFAULT '{}', legacy_json TEXT, pdf_layout TEXT,
            is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0, 1)), version INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (org_id, id)
        )",
        false,
    ),
    (
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_document_templates_org_kind_name ON document_templates(org_id, kind, name COLLATE NOCASE)",
        false,
    ),
    (
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_document_templates_default ON document_templates(org_id, kind) WHERE is_default = 1",
        false,
    ),
    (
        "CREATE INDEX IF NOT EXISTS idx_document_templates_org_kind ON document_templates(org_id, kind, name)",
        false,
    ),
];

const MIGRATION_40: &[Statement] = &[
    (
        "CREATE TABLE IF NOT EXISTS document_template_versions (
            org_id INTEGER NOT NULL, template_id TEXT NOT NULL, version_number INTEGER NOT NULL, name TEXT NOT NULL,
            schema_json TEXT NOT NULL, legacy_json TEXT, pdf_layout TEXT, size_bytes INTEGER NOT NULL,
            created_by_user_id INTEGER, created_at TEXT NOT NULL,
            PRIMARY KEY (org_id, template_id, version_number)
        )",
        false,
    ),
    (
        "CREATE INDEX IF NOT EXISTS idx_document_template_versions_lookup ON document_template_versions(org_id, template_id, version_number DESC)",
        false,
    ),
    (
        "INSERT OR IGNORE INTO document_template_versions (org_id, template_id, version_number, name, schema_json, legacy_json, pdf_layout, size_bytes, created_by_user_id, created_at) \
         SELECT org_id, id, version, name, schema_json, legacy_json, pdf_layout, length(CAST(schema_json AS BLOB)), NULL, updated_at FROM document_templates",
        false,
    ),
];

const MIGRATION_41: &[Statement] = &[
    ("ALTER TABLE document_templates ADD COLUMN category TEXT", true),
    ("DROP INDEX IF EXISTS uq_document_templates_default", false),
    (
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_document_templates_default_category \
         ON document_templates(org_id, kind, COALESCE(category, '')) WHERE is_default = 1",
        false,
    ),
    (
        "CREATE TABLE IF NOT EXISTS client_template_defaults (
            org_id INTEGER NOT NULL, client_id INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('quote', 'invoice', 'letter')),
            template_id TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (org_id, client_id, kind)
        )",
        false,
    ),
    (
        "CREATE INDEX IF NOT EXISTS idx_client_template_defaults_template ON client_template_defaults(org_id, template_id)",
        false,
    ),
];

const MIGRATION_42: &[Statement] = &[(
    "ALTER TABLE clients ADD COLUMN tax_id TEXT NOT NULL DEFAULT ''",
    true,
)];

const MIGRATION_43: &[Statement] = &[
    ("ALTER TABLE letters ADD COLUMN client_id INTEGER", true),
    ("ALTER TABLE letters ADD COLUMN body_html TEXT NOT NULL DEFAULT ''", true),
    ("ALTER TABLE letters ADD COLUMN template_id TEXT", true),
    ("ALTER TABLE letters ADD COLUMN template_version INTEGER", true),
    ("ALTER TABLE letters ADD COLUMN template_name TEXT", true),
    ("ALTER TABLE letters ADD COLUMN updated_at TEXT", true),
    (
        "CREATE INDEX IF NOT EXISTS idx_letters_org_created ON letters(org_id, created_at, id)",
        false,
    ),
    (
        "CREATE INDEX IF NOT EXISTS idx_letters_org_employee ON letters(org_id, employee_id)",
        false,
    ),
    (
        "CREATE INDEX IF NOT EXISTS idx_letters_org_client ON letters(org_id, client_id)",
        false,
    ),
];

/// `_is_duplicate_column`: `ADD COLUMN` has no IF NOT EXISTS, so an already-added column is expected on a re-run.
pub fn is_duplicate_column(message: &str) -> bool {
    message.to_lowercase().contains("duplicate column name")
}

pub fn statements_for(version: i64) -> &'static [Statement] {
    match version {
        39 => MIGRATION_39,
        40 => MIGRATION_40,
        41 => MIGRATION_41,
        42 => MIGRATION_42,
        43 => MIGRATION_43,
        _ => &[],
    }
}

async fn run_statement(db: &Connection, statement: &Statement) -> Result<(), AppError> {
    let (sql, tolerate_duplicate_column) = *statement;
    match db.execute(sql, ()).await {
        Ok(_) => Ok(()),
        Err(err) => {
            if tolerate_duplicate_column && is_duplicate_column(&err.to_string()) {
                Ok(())
            } else {
                Err(AppError::Database(err))
            }
        }
    }
}

async fn applied_versions(db: &Connection) -> Result<HashSet<i64>, AppError> {
    let rows = query_rows(db, "SELECT version FROM schema_migrations", vec![]).await?;
    Ok(rows
        .iter()
        .filter_map(|row| get_i64(row, "version"))
        .collect())
}

/// Applies the versions in `FIRST_VERSION..=LATEST_VERSION` that are not recorded yet; returns the ones it applied.
pub async fn run(db: &Connection) -> Result<Vec<i64>, AppError> {
    let applied = applied_versions(db).await?;
    if !applied.contains(&1) {
        return Err(AppError::Internal(
            "schema_migrations has no baseline (version 1): start the Python service once to create the schema".to_string(),
        ));
    }
    let mut done = Vec::new();
    for version in FIRST_VERSION..=LATEST_VERSION {
        if applied.contains(&version) {
            continue;
        }
        for statement in statements_for(version) {
            run_statement(db, statement).await?;
        }
        if version == 39 {
            move_meta_json_templates(db).await?;
        }
        db.execute(
            &format!(
                "INSERT OR IGNORE INTO schema_migrations (version) VALUES ({})",
                version
            ),
            (),
        )
        .await?;
        info!("applied schema migration {}", version);
        done.push(version);
    }
    Ok(done)
}

// ---------------------------------------------------------------- migration 39: move orgs.meta_json.document_templates

/// One template row copied out of an organization's `meta_json.document_templates` library.
#[derive(Debug, PartialEq)]
pub struct MovedTemplate {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub schema_json: String,
    pub legacy_json: Option<String>,
    pub pdf_layout: Option<String>,
    pub is_default: bool,
    pub updated_at: Option<String>,
}

fn non_blank_str<'a>(value: Option<&'a Value>) -> Option<&'a str> {
    match value.and_then(|v| v.as_str()) {
        Some(text) if !text.trim().is_empty() => Some(text),
        _ => None,
    }
}

/// `_move_meta_json_templates` for one organization, without the database: which rows to insert, given the (kind, lower-cased name)
/// pairs and the kinds that already have a default. Both sets are updated as rows are planned, like Python's `taken` / `defaulted`.
pub fn plan_meta_json_templates(
    meta_json: &str,
    taken: &mut HashSet<(String, String)>,
    defaulted: &mut HashSet<String>,
) -> Vec<MovedTemplate> {
    let text = if meta_json.is_empty() { "{}" } else { meta_json };
    let meta: Value = match serde_json::from_str(text) {
        Ok(meta) => meta,
        Err(_) => return Vec::new(),
    };
    let library = match meta.get("document_templates").and_then(|l| l.as_object()) {
        Some(library) => library,
        None => return Vec::new(),
    };
    if library.get("v").and_then(|v| v.as_i64()) != Some(1) {
        return Vec::new();
    }
    let items = match library.get("items").and_then(|i| i.as_array()) {
        Some(items) => items,
        None => return Vec::new(),
    };
    let defaults = library.get("defaultByKind").and_then(|d| d.as_object());

    let mut planned = Vec::new();
    for raw in items.iter().take(100) {
        let raw = match raw.as_object() {
            Some(raw) => raw,
            None => continue,
        };
        let id = match non_blank_str(raw.get("id")) {
            Some(id) if char_len(id) <= 64 => id.to_string(),
            _ => continue,
        };
        let name = match non_blank_str(raw.get("name")) {
            Some(name) => name,
            None => continue,
        };
        let kind = match raw.get("kind").and_then(|k| k.as_str()) {
            Some(kind) if TEMPLATE_KINDS.contains(&kind) => kind.to_string(),
            _ => continue,
        };
        let (schema_json, legacy_json) = match raw.get("layoutSchemaV2") {
            Some(schema @ Value::Object(_)) => (dumps_compact(schema), None),
            _ => {
                let has_preset = raw.get("basePreset").map(|v| v.is_string()).unwrap_or(false);
                let has_overrides = raw.get("overrides").map(|v| v.is_object()).unwrap_or(false);
                if !has_preset && !has_overrides {
                    continue;
                }
                let legacy = json!({
                    "basePreset": raw.get("basePreset").cloned().unwrap_or(Value::Null),
                    "overrides": raw.get("overrides").cloned().unwrap_or(Value::Null),
                });
                ("{}".to_string(), Some(dumps_compact(&legacy)))
            }
        };
        let name: String = name.trim().chars().take(60).collect();
        let mut unique = name.clone();
        let mut counter = 2;
        while taken.contains(&(kind.clone(), unique.to_lowercase())) {
            let tail = format!(" ({})", counter);
            let keep = 60usize.saturating_sub(char_len(&tail));
            let head: String = name.chars().take(keep).collect();
            unique = format!("{}{}", head, tail);
            counter += 1;
        }
        taken.insert((kind.clone(), unique.to_lowercase()));
        let wanted_default = defaults
            .and_then(|d| d.get(kind.as_str()))
            .and_then(|v| v.as_str())
            == Some(id.as_str());
        let is_default = wanted_default && !defaulted.contains(&kind);
        if is_default {
            defaulted.insert(kind.clone());
        }
        let pdf_layout = raw
            .get("pdfLayout")
            .and_then(|v| v.as_str())
            .map(|v| v.to_string());
        let updated_at = match raw.get("updatedAt").and_then(|v| v.as_str()) {
            Some(stamp) if !stamp.is_empty() => Some(stamp.to_string()),
            _ => None,
        };
        planned.push(MovedTemplate {
            id,
            kind,
            name: unique,
            schema_json,
            legacy_json,
            pdf_layout,
            is_default,
            updated_at,
        });
    }
    planned
}

/// Copies every org's library into `document_templates`. Idempotent (an existing (org, id) row or a taken name is left alone) and
/// non-destructive: the old key stays in `orgs.meta_json`.
async fn move_meta_json_templates(db: &Connection) -> Result<(), AppError> {
    let orgs = query_rows(
        db,
        "SELECT id, meta_json FROM orgs WHERE meta_json LIKE '%document_templates%'",
        vec![],
    )
    .await?;
    for org in orgs {
        let org_id = match get_i64(&org, "id") {
            Some(id) => id,
            None => continue,
        };
        let existing = query_rows(
            db,
            "SELECT kind, name FROM document_templates WHERE org_id = ?",
            vec![int(org_id)],
        )
        .await?;
        let mut taken: HashSet<(String, String)> = existing
            .iter()
            .map(|row| {
                (
                    get_str(row, "kind").unwrap_or("").to_string(),
                    get_str(row, "name").unwrap_or("").to_lowercase(),
                )
            })
            .collect();
        let defaulted_rows = query_rows(
            db,
            "SELECT kind FROM document_templates WHERE org_id = ? AND is_default = 1",
            vec![int(org_id)],
        )
        .await?;
        let mut defaulted: HashSet<String> = defaulted_rows
            .iter()
            .map(|row| get_str(row, "kind").unwrap_or("").to_string())
            .collect();
        let planned = plan_meta_json_templates(
            get_str(&org, "meta_json").unwrap_or(""),
            &mut taken,
            &mut defaulted,
        );
        for row in planned {
            db.execute(
                "INSERT OR IGNORE INTO document_templates (org_id, id, kind, name, schema_json, legacy_json, pdf_layout, is_default, updated_at) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))",
                vec![
                    int(org_id),
                    libsql::Value::Text(row.id),
                    libsql::Value::Text(row.kind),
                    libsql::Value::Text(row.name),
                    libsql::Value::Text(row.schema_json),
                    row.legacy_json
                        .map(libsql::Value::Text)
                        .unwrap_or(libsql::Value::Null),
                    row.pdf_layout
                        .map(libsql::Value::Text)
                        .unwrap_or(libsql::Value::Null),
                    int(if row.is_default { 1 } else { 0 }),
                    row.updated_at
                        .map(libsql::Value::Text)
                        .unwrap_or(libsql::Value::Null),
                ],
            )
            .await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn canvas() -> Value {
        json!({"version": 2, "kind": "quote", "rows": []})
    }

    fn plan(meta: &Value) -> Vec<MovedTemplate> {
        plan_meta_json_templates(
            &meta.to_string(),
            &mut HashSet::new(),
            &mut HashSet::new(),
        )
    }

    #[test]
    fn every_version_from_39_to_43_has_statements_and_nothing_else_does() {
        for version in FIRST_VERSION..=LATEST_VERSION {
            assert!(!statements_for(version).is_empty(), "{}", version);
        }
        assert!(statements_for(38).is_empty());
        assert!(statements_for(44).is_empty());
    }

    #[test]
    fn only_add_column_statements_tolerate_a_duplicate_column() {
        for version in FIRST_VERSION..=LATEST_VERSION {
            for (sql, tolerant) in statements_for(version) {
                assert_eq!(*tolerant, sql.starts_with("ALTER TABLE"), "{}", sql);
            }
        }
    }

    #[test]
    fn migration_42_and_43_add_the_columns_python_adds() {
        let sql_42: Vec<&str> = statements_for(42).iter().map(|s| s.0).collect();
        assert_eq!(sql_42, vec!["ALTER TABLE clients ADD COLUMN tax_id TEXT NOT NULL DEFAULT ''"]);
        let sql_43: String = statements_for(43).iter().map(|s| s.0).collect::<Vec<_>>().join("\n");
        for column in ["client_id INTEGER", "body_html TEXT NOT NULL DEFAULT ''", "template_id TEXT",
                       "template_version INTEGER", "template_name TEXT", "updated_at TEXT"] {
            assert!(sql_43.contains(column), "{}", column);
        }
        for index in ["idx_letters_org_created", "idx_letters_org_employee", "idx_letters_org_client"] {
            assert!(sql_43.contains(index), "{}", index);
        }
    }

    #[test]
    fn migration_41_replaces_the_default_index_with_a_per_category_one() {
        let sql: Vec<&str> = statements_for(41).iter().map(|s| s.0).collect();
        assert!(sql.contains(&"DROP INDEX IF EXISTS uq_document_templates_default"));
        assert!(sql.iter().any(|s| s.contains("uq_document_templates_default_category")
            && s.contains("COALESCE(category, '')")
            && s.contains("WHERE is_default = 1")));
        assert!(sql.iter().any(|s| s.contains("client_template_defaults")
            && s.contains("PRIMARY KEY (org_id, client_id, kind)")));
    }

    #[test]
    fn duplicate_column_errors_are_recognised() {
        assert!(is_duplicate_column("SQLite failure: `duplicate column name: tax_id`"));
        assert!(is_duplicate_column("Duplicate Column Name"));
        assert!(!is_duplicate_column("no such table: clients"));
    }

    #[test]
    fn the_library_is_moved_unchanged_and_bad_items_are_skipped() {
        let meta = json!({"keep": "me", "document_templates": {"v": 1,
            "defaultByKind": {"invoice": "t-1", "quote": "t-gone"},
            "items": [
                {"id": "t-1", "name": "Mine", "kind": "invoice", "layoutSchemaV2": canvas(), "pdfLayout": "letterhead",
                 "updatedAt": "2026-10-01T00:00:00Z"},
                {"id": "t-2", "name": "Old", "kind": "quote", "basePreset": "classic_corporate",
                 "overrides": {"accentColor": "#112233"}},
                {"id": "", "name": "bad", "kind": "quote"},
                {"id": "t-4", "name": "x", "kind": "memo"}
            ]}});
        let rows = plan(&meta);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].id, "t-1");
        assert!(rows[0].is_default);
        assert_eq!(rows[0].pdf_layout.as_deref(), Some("letterhead"));
        assert_eq!(rows[0].updated_at.as_deref(), Some("2026-10-01T00:00:00Z"));
        assert_eq!(rows[0].legacy_json, None);
        assert_eq!(rows[1].id, "t-2");
        assert!(!rows[1].is_default);
        assert_eq!(rows[1].schema_json, "{}");
        let legacy: Value = serde_json::from_str(rows[1].legacy_json.as_deref().unwrap()).unwrap();
        assert_eq!(legacy, json!({"basePreset": "classic_corporate", "overrides": {"accentColor": "#112233"}}));
    }

    #[test]
    fn clashing_names_are_renamed_and_the_first_default_of_a_kind_wins() {
        let meta = json!({"document_templates": {"v": 1, "defaultByKind": {"quote": "a"}, "items": [
            {"id": "a", "name": "Same", "kind": "quote", "layoutSchemaV2": canvas()},
            {"id": "b", "name": "same", "kind": "quote", "layoutSchemaV2": canvas()},
            {"id": "c", "name": "SAME", "kind": "quote", "layoutSchemaV2": canvas()},
            {"id": "d", "name": "Same", "kind": "invoice", "layoutSchemaV2": canvas()}]}});
        let rows = plan(&meta);
        let names: Vec<&str> = rows.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(names, vec!["Same", "same (2)", "SAME (3)", "Same"]);
        assert_eq!(rows.iter().filter(|r| r.is_default).count(), 1);
        assert!(rows[0].is_default);
    }

    #[test]
    fn existing_rows_block_names_and_defaults() {
        let mut taken = HashSet::new();
        taken.insert(("quote".to_string(), "mine".to_string()));
        let mut defaulted = HashSet::new();
        defaulted.insert("quote".to_string());
        let meta = json!({"document_templates": {"v": 1, "defaultByKind": {"quote": "a"},
            "items": [{"id": "a", "name": "Mine", "kind": "quote", "layoutSchemaV2": canvas()}]}});
        let rows = plan_meta_json_templates(&meta.to_string(), &mut taken, &mut defaulted);
        assert_eq!(rows[0].name, "Mine (2)");
        assert!(!rows[0].is_default);
    }

    #[test]
    fn long_names_are_cut_to_60_characters_with_room_for_the_suffix() {
        let long = "n".repeat(80);
        let meta = json!({"document_templates": {"v": 1, "items": [
            {"id": "a", "name": long, "kind": "quote", "layoutSchemaV2": canvas()},
            {"id": "b", "name": long, "kind": "quote", "layoutSchemaV2": canvas()}]}});
        let rows = plan(&meta);
        assert_eq!(char_len(&rows[0].name), 60);
        assert_eq!(char_len(&rows[1].name), 60);
        assert!(rows[1].name.ends_with(" (2)"));
    }

    #[test]
    fn libraries_that_are_not_version_1_or_not_a_list_are_ignored() {
        assert!(plan(&json!({"document_templates": {"v": 2, "items": []}})).is_empty());
        assert!(plan(&json!({"document_templates": {"v": 1, "items": "x"}})).is_empty());
        assert!(plan(&json!({"other": 1})).is_empty());
        assert!(plan_meta_json_templates("{broken", &mut HashSet::new(), &mut HashSet::new()).is_empty());
        assert!(plan_meta_json_templates("", &mut HashSet::new(), &mut HashSet::new()).is_empty());
    }

    #[test]
    fn at_most_100_items_are_read() {
        let items: Vec<Value> = (0..120)
            .map(|i| json!({"id": format!("t-{}", i), "name": format!("N{}", i), "kind": "quote", "layoutSchemaV2": canvas()}))
            .collect();
        let rows = plan(&json!({"document_templates": {"v": 1, "items": items}}));
        assert_eq!(rows.len(), 100);
    }

    #[test]
    fn the_canvas_is_stored_in_python_json_form() {
        let schema = json!({"version": 2, "kind": "quote", "rows": [], "title": "é"});
        let rows = plan(&json!({"document_templates": {"v": 1, "items": [
            {"id": "a", "name": "A", "kind": "quote", "layoutSchemaV2": schema}]}}));
        assert!(rows[0].schema_json.contains(r"é"));
    }
}
