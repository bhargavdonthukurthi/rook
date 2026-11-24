//! Saved document templates (quote / invoice / letter designs), the Rust twin of `backend/app/document_templates.py`.
//!
//! Every query is scoped by `org_id`; every write goes through an [`AtomicBatch`] together with its event. Updates are optimistic: the
//! caller sends the `version` it read and loses with 409 if the row changed since. Create, update and restore also write the new
//! `version` into `document_template_versions` in the same transaction (at most 50 per template, the oldest pruned in it).

use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Map, Value, json};
use uuid::Uuid;

use crate::{
    db::{
        atomic::{AtomicBatch, Committed, EntityRef},
        rows::{RowMap, get_i64, get_str, int, opt_text, query_one, query_rows, text},
    },
    error::AppError,
    org_context::OrgCtx,
    pyjson::dumps_compact,
    template_payloads::{ClientDefaultPayload, CreatePayload, UpdatePayload},
    template_validation::validate_template_schema,
    validation::Presence,
};

pub const MAX_TEMPLATES_PER_ORG: i64 = 100;
pub const MAX_VERSIONS_PER_TEMPLATE: i64 = 50;

pub const NAME_TAKEN: &str = "A template with this name already exists";
pub const LIMIT_REACHED: &str = "You can keep up to 100 templates. Delete one to add another.";
pub const STALE: &str = "This template was changed elsewhere; reload it and try again";
pub const NOT_FOUND: &str = "Resource not found";
pub const ID_TAKEN: &str = "A template with this id already exists";
pub const DEFAULT_RACE: &str =
    "Another template just became the default for this kind; reload and try again";
pub const KIND_MISMATCH: &str = "This template is for the other document type";
pub const CATEGORY_MISMATCH: &str = "This template is in another category";
pub const CLIENT_KINDS: [&str; 3] = ["quote", "invoice", "letter"];

const ORG_TABLE: &str = "document_templates";

fn column(row: &RowMap, key: &str) -> Value {
    row.get(key).cloned().unwrap_or(Value::Null)
}

fn load_json(text: Option<&str>) -> Option<Value> {
    text.filter(|t| !t.is_empty())
        .and_then(|t| serde_json::from_str::<Value>(t).ok())
}

fn version_of(row: &RowMap) -> i64 {
    match get_i64(row, "version") {
        Some(version) if version != 0 => version,
        _ => 1,
    }
}

/// `_size`: the stored canvas text in bytes (`{}` when empty).
fn size_of(schema_json: Option<&str>) -> i64 {
    schema_json
        .filter(|t| !t.is_empty())
        .unwrap_or("{}")
        .len() as i64
}

/// `_shape`: a template row as the API returns it.
pub fn shape(row: &RowMap) -> Value {
    let schema = match load_json(get_str(row, "schema_json")) {
        Some(schema @ Value::Object(_)) => schema,
        _ => json!({}),
    };
    let legacy = load_json(get_str(row, "legacy_json")).unwrap_or(Value::Null);
    json!({
        "id": column(row, "id"),
        "kind": column(row, "kind"),
        "name": column(row, "name"),
        "schema": schema,
        "legacy": legacy,
        "pdf_layout": column(row, "pdf_layout"),
        "category": column(row, "category"),
        "is_default": get_i64(row, "is_default").unwrap_or(0) != 0,
        "version": version_of(row),
        "created_at": column(row, "created_at"),
        "updated_at": column(row, "updated_at"),
    })
}

/// The fields of a stored template the write paths need.
struct Current {
    id: String,
    kind: String,
    name: String,
    version: i64,
    category: Option<String>,
    is_default: bool,
}

fn current_of(row: &RowMap) -> Current {
    Current {
        id: get_str(row, "id").unwrap_or("").to_string(),
        kind: get_str(row, "kind").unwrap_or("").to_string(),
        name: get_str(row, "name").unwrap_or("").to_string(),
        version: version_of(row),
        category: get_str(row, "category").map(|c| c.to_string()),
        is_default: get_i64(row, "is_default").unwrap_or(0) != 0,
    }
}

/// `_conflict`: the plain answer for a unique-constraint failure, by which index failed; `None` when the text is not one.
pub fn conflict_text(message: &str) -> Option<&'static str> {
    if !message.contains("UNIQUE constraint failed") {
        return None;
    }
    if message.contains("document_template_versions") {
        return Some(STALE); // two saves made the same version number: the second one lost
    }
    if message.contains("uq_document_templates_org_kind_name")
        || message.contains("document_templates.name")
    {
        return Some(NAME_TAKEN);
    }
    if message.contains("document_templates.id")
        || message.contains("sqlite_autoindex_document_templates")
    {
        return Some(ID_TAKEN);
    }
    if message.contains("uq_document_templates_default")
        || message.contains("document_templates.kind")
    {
        return Some(DEFAULT_RACE);
    }
    Some(STALE) // an unrecognised conflict still means "someone else got there first"
}

fn conflict_detail(err: &AppError) -> Option<&'static str> {
    match err {
        AppError::Database(inner) => conflict_text(&inner.to_string()),
        _ => None,
    }
}

/// `_commit`: atomic; a unique violation becomes a 409 with its own message, and losing the one-default-per-kind race is retried once
/// first (the whole transaction rolled back, so replaying it is safe).
async fn commit(
    db: &Connection,
    ctx: &OrgCtx,
    batch: &AtomicBatch,
    retry_default: bool,
) -> Result<Committed, AppError> {
    let attempts = if retry_default { 2 } else { 1 };
    for attempt in 0..attempts {
        match batch.commit(db, ctx.org_id, &ctx.actor).await {
            Ok(done) => return Ok(done),
            Err(err) => {
                let detail = match conflict_detail(&err) {
                    Some(detail) => detail,
                    None => return Err(err),
                };
                if detail == DEFAULT_RACE && attempt + 1 < attempts {
                    continue;
                }
                return Err(AppError::conflict(detail));
            }
        }
    }
    Err(AppError::Internal("unreachable".to_string()))
}

fn require_valid(schema: &Value) -> Result<(), AppError> {
    let problems = validate_template_schema(schema);
    if problems.is_empty() {
        Ok(())
    } else {
        Err(AppError::unprocessable(problems)) // plain strings, at most 10
    }
}

async fn fetch_row(db: &Connection, org_id: i64, template_id: &str) -> Result<RowMap, AppError> {
    let row = query_one(
        db,
        "SELECT * FROM document_templates WHERE org_id = ? AND id = ?",
        vec![int(org_id), text(template_id)],
    )
    .await?;
    row.ok_or_else(|| AppError::not_found(NOT_FOUND))
}

async fn fetch(db: &Connection, org_id: i64, template_id: &str) -> Result<Value, AppError> {
    Ok(shape(&fetch_row(db, org_id, template_id).await?))
}

async fn template_exists(db: &Connection, org_id: i64, template_id: &str) -> Result<bool, AppError> {
    Ok(query_one(
        db,
        "SELECT 1 AS n FROM document_templates WHERE org_id = ? AND id = ?",
        vec![int(org_id), text(template_id)],
    )
    .await?
    .is_some())
}

async fn check_name(
    db: &Connection,
    org_id: i64,
    kind: &str,
    name: &str,
    exclude_id: &str,
) -> Result<(), AppError> {
    let row = query_one(
        db,
        "SELECT id FROM document_templates WHERE org_id = ? AND kind = ? AND name = ? COLLATE NOCASE AND id <> ?",
        vec![int(org_id), text(kind), text(name), text(exclude_id)],
    )
    .await?;
    if row.is_some() {
        return Err(AppError::conflict(NAME_TAKEN));
    }
    Ok(())
}

/// After a lost compare-and-set: 404 if the template is gone, 409 if it simply moved on.
async fn lost_race(db: &Connection, org_id: i64, template_id: &str) -> AppError {
    match template_exists(db, org_id, template_id).await {
        Ok(true) => AppError::conflict(STALE),
        Ok(false) => AppError::not_found(NOT_FOUND),
        Err(err) => err,
    }
}

/// `_snapshot_step`: copy the template row, as it stands after the UPDATE queued just before it, into the history.
fn add_snapshot(batch: &mut AtomicBatch, ctx: &OrgCtx, template_id: &str, new_version: i64) {
    batch.add(
        "INSERT INTO document_template_versions (org_id, template_id, version_number, name, schema_json, legacy_json, pdf_layout, \
         size_bytes, created_by_user_id, created_at) \
         SELECT org_id, id, version, name, schema_json, legacy_json, pdf_layout, length(CAST(schema_json AS BLOB)), ?, datetime('now') \
         FROM document_templates WHERE org_id = ? AND id = ? AND version = ?",
        vec![
            int(ctx.actor.user_id),
            int(ctx.org_id),
            text(template_id),
            int(new_version),
        ],
    );
}

/// `_save_revision`: update + history row + prune + event as one atomic compare-and-set write on `current.version` (409 if it moved).
#[allow(clippy::too_many_arguments)]
async fn save_revision(
    db: &Connection,
    ctx: &OrgCtx,
    current: &Current,
    assignments: &[&str],
    mut args: Vec<LibsqlValue>,
    event_type: &str,
    name: &str,
    size_bytes: i64,
    extra: Vec<(&str, Value)>,
) -> Result<(), AppError> {
    let new_version = current.version + 1;
    let mut batch = AtomicBatch::new();
    batch.add(
        "DELETE FROM document_template_versions WHERE org_id = ? AND template_id = ? AND version_number <= ?",
        vec![
            int(ctx.org_id),
            text(&current.id),
            int(new_version - MAX_VERSIONS_PER_TEMPLATE),
        ],
    );
    let sql = format!(
        "UPDATE document_templates SET {}, version = version + 1, updated_at = datetime('now') \
         WHERE org_id = ? AND id = ? AND version = ?",
        assignments.join(", ")
    );
    args.push(int(ctx.org_id));
    args.push(text(&current.id));
    args.push(int(current.version));
    batch.add_required(&sql, args);
    add_snapshot(&mut batch, ctx, &current.id, new_version);
    let mut payload = Map::new();
    payload.insert("template_id".to_string(), json!(current.id));
    payload.insert("name".to_string(), json!(name));
    payload.insert("kind".to_string(), json!(current.kind));
    payload.insert("version".to_string(), json!(new_version));
    payload.insert("size_bytes".to_string(), json!(size_bytes));
    for (key, value) in extra {
        payload.insert(key.to_string(), value);
    }
    batch.event(
        event_type,
        Some(ORG_TABLE),
        EntityRef::None,
        Value::Object(payload),
        true,
    );
    let done = commit(db, ctx, &batch, false).await?;
    if done.aborted_at.is_some() {
        // Lost a race: someone saved (or deleted it) since our read.
        return Err(lost_race(db, ctx.org_id, &current.id).await);
    }
    Ok(())
}

pub async fn list_templates(db: &Connection, org_id: i64) -> Result<Value, AppError> {
    let rows = query_rows(
        db,
        "SELECT * FROM document_templates WHERE org_id = ? ORDER BY kind, name COLLATE NOCASE, id LIMIT ?",
        vec![int(org_id), int(MAX_TEMPLATES_PER_ORG)],
    )
    .await?;
    let data: Vec<Value> = rows.iter().map(shape).collect();
    Ok(json!({
        "data": data,
        "total": rows.len(),
        "limit": MAX_TEMPLATES_PER_ORG,
        "offset": 0,
    }))
}

pub async fn get_template(
    db: &Connection,
    org_id: i64,
    template_id: &str,
) -> Result<Value, AppError> {
    fetch(db, org_id, template_id).await
}

pub async fn create_template(
    db: &Connection,
    ctx: &OrgCtx,
    payload: &CreatePayload,
) -> Result<Value, AppError> {
    let org_id = ctx.org_id;
    require_valid(&payload.schema)?;
    let count = query_one(
        db,
        "SELECT COUNT(*) AS n FROM document_templates WHERE org_id = ?",
        vec![int(org_id)],
    )
    .await?;
    let count = count.as_ref().and_then(|row| get_i64(row, "n")).unwrap_or(0);
    if count >= MAX_TEMPLATES_PER_ORG {
        return Err(AppError::conflict(LIMIT_REACHED));
    }
    check_name(db, org_id, &payload.kind, &payload.name, "").await?;
    let template_id = match &payload.id {
        Some(id) => id.clone(),
        None => Uuid::new_v4().to_string(),
    };
    if template_exists(db, org_id, &template_id).await? {
        return Err(AppError::conflict(ID_TAKEN));
    }
    let schema_json = dumps_compact(&payload.schema);
    let size_bytes = size_of(Some(&schema_json));
    let category = payload.category.as_deref();

    let mut batch = AtomicBatch::new();
    // Never inherit stray history.
    batch.add(
        "DELETE FROM document_template_versions WHERE org_id = ? AND template_id = ?",
        vec![int(org_id), text(&template_id)],
    );
    if payload.is_default {
        batch.add(
            "UPDATE document_templates SET is_default = 0 WHERE org_id = ? AND kind = ? AND is_default = 1 AND COALESCE(category, '') = ?",
            vec![int(org_id), text(&payload.kind), text(category.unwrap_or(""))],
        );
    }
    batch.add(
        "INSERT INTO document_templates (org_id, id, kind, name, schema_json, pdf_layout, category, is_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        vec![
            int(org_id),
            text(&template_id),
            text(&payload.kind),
            text(&payload.name),
            text(&schema_json),
            opt_text(payload.pdf_layout.as_deref()),
            opt_text(category),
            int(if payload.is_default { 1 } else { 0 }),
        ],
    );
    batch.add(
        "INSERT INTO document_template_versions (org_id, template_id, version_number, name, schema_json, legacy_json, pdf_layout, \
         size_bytes, created_by_user_id, created_at) VALUES (?, ?, 1, ?, ?, NULL, ?, ?, ?, datetime('now'))",
        vec![
            int(org_id),
            text(&template_id),
            text(&payload.name),
            text(&schema_json),
            opt_text(payload.pdf_layout.as_deref()),
            int(size_bytes),
            int(ctx.actor.user_id),
        ],
    );
    batch.event(
        "document_template.created",
        Some(ORG_TABLE),
        EntityRef::None,
        json!({
            "template_id": template_id,
            "name": payload.name,
            "kind": payload.kind,
            "category": payload.category,
            "version": 1,
            "size_bytes": size_bytes,
        }),
        false,
    );
    commit(db, ctx, &batch, payload.is_default).await?;
    fetch(db, org_id, &template_id).await
}

pub async fn update_template(
    db: &Connection,
    ctx: &OrgCtx,
    template_id: &str,
    payload: &UpdatePayload,
) -> Result<Value, AppError> {
    let org_id = ctx.org_id;
    if let Some(schema) = &payload.schema {
        require_valid(schema)?;
    }
    let row = fetch_row(db, org_id, template_id).await?;
    let current = current_of(&row);
    if current.version != payload.version {
        return Err(AppError::conflict(STALE));
    }
    let name = match &payload.name {
        Some(name) => name.clone(),
        None => current.name.clone(),
    };
    if name.to_lowercase() != current.name.to_lowercase() {
        check_name(db, org_id, &current.kind, &name, template_id).await?;
    }
    let mut sets: Vec<&str> = vec!["name = ?"];
    let mut args: Vec<LibsqlValue> = vec![text(&name)];
    let mut schema_json: String = get_str(&row, "schema_json").unwrap_or("").to_string();
    if let Some(schema) = &payload.schema {
        // A saved canvas replaces the pre-canvas starter + overrides it was migrated from.
        schema_json = dumps_compact(schema);
        sets.push("schema_json = ?");
        sets.push("legacy_json = NULL");
        args.push(text(&schema_json));
    }
    if payload.pdf_layout.is_present() {
        sets.push("pdf_layout = ?");
        let layout = match &payload.pdf_layout {
            Presence::Set(layout) => Some(layout.as_str()),
            _ => None,
        };
        args.push(opt_text(layout));
    }
    let mut category = current.category.clone();
    if payload.category.is_present() {
        let wanted = match &payload.category {
            Presence::Set(value) => Some(value.clone()),
            _ => None,
        };
        if wanted != category {
            category = wanted;
            sets.push("category = ?");
            args.push(opt_text(category.as_deref()));
            if current.is_default {
                // A default belongs to its category: moving the template out of it gives the default up.
                sets.push("is_default = 0");
            }
        }
    }
    save_revision(
        db,
        ctx,
        &current,
        &sets,
        args,
        "document_template.updated",
        &name,
        size_of(Some(&schema_json)),
        vec![("category", json!(category))],
    )
    .await?;
    fetch(db, org_id, template_id).await
}

/// Deletion is permanent (the template and its version history). With `version`, the delete only happens if the template is still at
/// that version, so an admin cannot remove a template another admin has just edited.
pub async fn delete_template(
    db: &Connection,
    ctx: &OrgCtx,
    template_id: &str,
    version: Option<i64>,
) -> Result<(), AppError> {
    let org_id = ctx.org_id;
    let row = fetch_row(db, org_id, template_id).await?;
    if let Some(version) = version {
        if version_of(&row) != version {
            return Err(AppError::conflict(STALE));
        }
    }
    let (guard, guard_args): (&str, Vec<LibsqlValue>) = match version {
        Some(version) => (" AND version = ?", vec![int(version)]),
        None => ("", Vec::new()),
    };
    let scoped = |mut base: Vec<LibsqlValue>| {
        base.extend(guard_args.iter().cloned());
        base
    };
    let mut batch = AtomicBatch::new();
    batch.add(
        &format!(
            "DELETE FROM document_template_versions WHERE org_id = ? AND template_id = ? \
             AND EXISTS (SELECT 1 FROM document_templates WHERE org_id = ? AND id = ?{})",
            guard
        ),
        scoped(vec![
            int(org_id),
            text(template_id),
            int(org_id),
            text(template_id),
        ]),
    );
    batch.add(
        &format!(
            "DELETE FROM client_template_defaults WHERE org_id = ? AND template_id = ? \
             AND EXISTS (SELECT 1 FROM document_templates WHERE org_id = ? AND id = ?{})",
            guard
        ),
        scoped(vec![
            int(org_id),
            text(template_id),
            int(org_id),
            text(template_id),
        ]),
    );
    batch.add_required(
        &format!(
            "DELETE FROM document_templates WHERE org_id = ? AND id = ?{}",
            guard
        ),
        scoped(vec![int(org_id), text(template_id)]),
    );
    batch.event(
        "document_template.deleted",
        Some(ORG_TABLE),
        EntityRef::None,
        json!({
            "template_id": template_id,
            "name": get_str(&row, "name").unwrap_or(""),
            "kind": get_str(&row, "kind").unwrap_or(""),
            "version": version_of(&row),
            "size_bytes": size_of(get_str(&row, "schema_json")),
        }),
        true,
    );
    let done = commit(db, ctx, &batch, false).await?;
    if done.aborted_at.is_some() {
        return Err(lost_race(db, org_id, template_id).await);
    }
    Ok(())
}

/// Makes `template_id` the template new documents of `kind` (and of the template's category) start from; `None` clears the default of
/// (`kind`, `category`), uncategorised when `category` is `None`. Returns the org's templates. Atomic: a failure (or a template
/// deleted in between: 404) never leaves the kind without the default it had.
pub async fn set_default(
    db: &Connection,
    ctx: &OrgCtx,
    kind: &str,
    template_id: Option<&str>,
    category: Option<&str>,
    category_given: bool,
) -> Result<Value, AppError> {
    let org_id = ctx.org_id;
    let mut batch = AtomicBatch::new();
    match template_id {
        None => {
            batch.add(
                "UPDATE document_templates SET is_default = 0 WHERE org_id = ? AND kind = ? AND is_default = 1 AND COALESCE(category, '') = ?",
                vec![int(org_id), text(kind), text(category.unwrap_or(""))],
            );
            batch.event(
                "document_template.default_changed",
                Some(ORG_TABLE),
                EntityRef::None,
                json!({"kind": kind, "category": category, "template_id": Value::Null}),
                false,
            );
        }
        Some(template_id) => {
            let row = fetch_row(db, org_id, template_id).await?;
            let current = current_of(&row);
            if current.kind != kind {
                return Err(AppError::unprocessable(KIND_MISMATCH));
            }
            if category_given && category != current.category.as_deref() {
                return Err(AppError::unprocessable(CATEGORY_MISMATCH));
            }
            let scope = current.category.clone().unwrap_or_default();
            // The old default is cleared only while the target still exists, so a template deleted since the read changes nothing.
            batch.add(
                "UPDATE document_templates SET is_default = 0 WHERE org_id = ? AND kind = ? AND is_default = 1 AND COALESCE(category, '') = ? \
                 AND EXISTS (SELECT 1 FROM document_templates WHERE org_id = ? AND id = ? AND kind = ? AND COALESCE(category, '') = ?)",
                vec![
                    int(org_id),
                    text(kind),
                    text(&scope),
                    int(org_id),
                    text(template_id),
                    text(kind),
                    text(&scope),
                ],
            );
            batch.add_required(
                "UPDATE document_templates SET is_default = 1 WHERE org_id = ? AND id = ? AND kind = ? AND COALESCE(category, '') = ?",
                vec![int(org_id), text(template_id), text(kind), text(&scope)],
            );
            batch.event(
                "document_template.default_changed",
                Some(ORG_TABLE),
                EntityRef::None,
                json!({"kind": kind, "category": current.category, "template_id": template_id}),
                true,
            );
        }
    }
    let done = commit(db, ctx, &batch, true).await?;
    if done.aborted_at.is_some() {
        return Err(AppError::not_found(NOT_FOUND));
    }
    list_templates(db, org_id).await
}

/// How many documents (any status, quotes and invoices) were started from each template: `{data: {template_id: count}}`. A document
/// carries its template's id in `meta_json.template_ref`.
pub async fn usage_counts(db: &Connection, org_id: i64) -> Result<Value, AppError> {
    let rows = query_rows(
        db,
        "SELECT t.id AS template_id, COUNT(*) AS n FROM documents d \
         JOIN document_templates t ON t.org_id = d.org_id \
         AND t.id = (CASE WHEN json_valid(d.meta_json) THEN json_extract(d.meta_json, '$.template_ref') END) \
         WHERE d.org_id = ? GROUP BY t.id",
        vec![int(org_id)],
    )
    .await?;
    let mut data = Map::new();
    for row in &rows {
        if let Some(id) = get_str(row, "template_id") {
            data.insert(id.to_string(), json!(get_i64(row, "n").unwrap_or(0)));
        }
    }
    Ok(json!({ "data": data }))
}

// ---------------------------------------------------------------- per-customer default templates

/// `{defaults: {quote, invoice, letter}}`: the template id each document kind starts from for this customer, or null. The caller has
/// checked that the customer belongs to the organization.
pub async fn get_client_defaults(
    db: &Connection,
    org_id: i64,
    client_id: i64,
) -> Result<Value, AppError> {
    let rows = query_rows(
        db,
        "SELECT d.kind AS kind, d.template_id AS template_id FROM client_template_defaults d \
         JOIN document_templates t ON t.org_id = d.org_id AND t.id = d.template_id AND t.kind = d.kind \
         WHERE d.org_id = ? AND d.client_id = ?",
        vec![int(org_id), int(client_id)],
    )
    .await?;
    let mut defaults = Map::new();
    for kind in CLIENT_KINDS {
        defaults.insert(kind.to_string(), Value::Null);
    }
    for row in &rows {
        if let (Some(kind), Some(template_id)) = (get_str(row, "kind"), get_str(row, "template_id")) {
            defaults.insert(kind.to_string(), json!(template_id));
        }
    }
    Ok(json!({ "defaults": defaults }))
}

/// Sets (or, with a `None` template, clears) the customer's default template for `kind`. The caller has checked that the customer
/// belongs to the organization; the template must belong to it too (404) and be of `kind` (422). The write is guarded in SQL on both,
/// so a customer or template deleted in between is a 404 and writes no event.
pub async fn set_client_default(
    db: &Connection,
    ctx: &OrgCtx,
    client_id: i64,
    payload: &ClientDefaultPayload,
) -> Result<Value, AppError> {
    let org_id = ctx.org_id;
    let kind = payload.kind.as_str();
    let mut batch = AtomicBatch::new();
    match payload.template_id.as_deref() {
        None => {
            batch.add(
                "DELETE FROM client_template_defaults WHERE org_id = ? AND client_id = ? AND kind = ?",
                vec![int(org_id), int(client_id), text(kind)],
            );
            batch.event(
                "client.template_default_set",
                Some("clients"),
                EntityRef::Fixed(client_id),
                json!({"client_id": client_id, "kind": kind, "template_id": Value::Null}),
                true,
            );
            commit(db, ctx, &batch, false).await?;
        }
        Some(template_id) => {
            let row = fetch_row(db, org_id, template_id).await?;
            if get_str(&row, "kind") != Some(kind) {
                return Err(AppError::unprocessable(KIND_MISMATCH));
            }
            batch.add_required(
                "INSERT OR REPLACE INTO client_template_defaults (org_id, client_id, kind, template_id, updated_at) \
                 SELECT ?, ?, ?, ?, datetime('now') WHERE EXISTS (SELECT 1 FROM clients WHERE org_id = ? AND id = ?) \
                 AND EXISTS (SELECT 1 FROM document_templates WHERE org_id = ? AND id = ? AND kind = ?)",
                vec![
                    int(org_id),
                    int(client_id),
                    text(kind),
                    text(template_id),
                    int(org_id),
                    int(client_id),
                    int(org_id),
                    text(template_id),
                    text(kind),
                ],
            );
            batch.event(
                "client.template_default_set",
                Some("clients"),
                EntityRef::Fixed(client_id),
                json!({"client_id": client_id, "kind": kind, "template_id": template_id}),
                true,
            );
            let done = commit(db, ctx, &batch, false).await?;
            if done.aborted_at.is_some() {
                return Err(AppError::not_found(NOT_FOUND));
            }
        }
    }
    get_client_defaults(db, org_id, client_id).await
}

// ---------------------------------------------------------------- version history

/// The saved versions of a template, newest first, without their canvases.
pub async fn list_versions(
    db: &Connection,
    org_id: i64,
    template_id: &str,
) -> Result<Value, AppError> {
    fetch_row(db, org_id, template_id).await?;
    let rows = query_rows(
        db,
        "SELECT version_number, name, pdf_layout, size_bytes, created_at, created_by_user_id FROM document_template_versions \
         WHERE org_id = ? AND template_id = ? ORDER BY version_number DESC LIMIT ?",
        vec![
            int(org_id),
            text(template_id),
            int(MAX_VERSIONS_PER_TEMPLATE),
        ],
    )
    .await?;
    let data: Vec<Value> = rows
        .iter()
        .map(|row| {
            json!({
                "version": get_i64(row, "version_number").unwrap_or(0),
                "name": column(row, "name"),
                "pdf_layout": column(row, "pdf_layout"),
                "size_bytes": get_i64(row, "size_bytes").unwrap_or(0),
                "created_at": column(row, "created_at"),
                "created_by_user_id": column(row, "created_by_user_id"),
            })
        })
        .collect();
    Ok(json!({ "total": data.len(), "data": data }))
}

/// One saved version in the shape of the template itself, with that version's name, canvas and page layout; `is_current` says
/// whether it is the version the template is at now. `created_at` is the template's, `updated_at` is when this version was saved.
pub async fn get_version(
    db: &Connection,
    org_id: i64,
    template_id: &str,
    version: i64,
) -> Result<Value, AppError> {
    let row = query_one(
        db,
        "SELECT t.id, t.kind, t.category, t.is_default, t.version AS current_version, t.created_at AS template_created_at, \
         v.name, v.schema_json, v.legacy_json, v.pdf_layout, v.version_number, v.created_at AS saved_at \
         FROM document_templates t JOIN document_template_versions v ON v.org_id = t.org_id AND v.template_id = t.id \
         WHERE t.org_id = ? AND t.id = ? AND v.version_number = ?",
        vec![int(org_id), text(template_id), int(version)],
    )
    .await?;
    let mut row = match row {
        Some(row) => row,
        None => return Err(AppError::not_found(NOT_FOUND)),
    };
    let version_number = column(&row, "version_number");
    let created_at = column(&row, "template_created_at");
    let saved_at = column(&row, "saved_at");
    let is_current = get_i64(&row, "version_number") == get_i64(&row, "current_version");
    row.insert("version".to_string(), version_number);
    row.insert("created_at".to_string(), created_at);
    row.insert("updated_at".to_string(), saved_at);
    let mut shaped = shape(&row);
    if let Value::Object(map) = &mut shaped {
        map.insert("is_current".to_string(), Value::Bool(is_current));
    }
    Ok(shaped)
}

/// Makes an earlier version current again by saving its name, canvas and page layout as a NEW version (history is never rewritten).
/// `current_version` is the optimistic lock: the version the caller last saw the template at.
pub async fn restore_version(
    db: &Connection,
    ctx: &OrgCtx,
    template_id: &str,
    version: i64,
    current_version: i64,
) -> Result<Value, AppError> {
    let org_id = ctx.org_id;
    let row = fetch_row(db, org_id, template_id).await?;
    let current = current_of(&row);
    if current.version != current_version {
        return Err(AppError::conflict(STALE));
    }
    let target = query_one(
        db,
        "SELECT * FROM document_template_versions WHERE org_id = ? AND template_id = ? AND version_number = ?",
        vec![int(org_id), text(template_id), int(version)],
    )
    .await?;
    let target = match target {
        Some(target) => target,
        None => return Err(AppError::not_found(NOT_FOUND)),
    };
    let target_name = get_str(&target, "name").unwrap_or("").to_string();
    if target_name.to_lowercase() != current.name.to_lowercase() {
        check_name(db, org_id, &current.kind, &target_name, template_id).await?;
    }
    let sets = ["name = ?", "schema_json = ?", "legacy_json = ?", "pdf_layout = ?"];
    let args = vec![
        text(&target_name),
        opt_text(get_str(&target, "schema_json")),
        opt_text(get_str(&target, "legacy_json")),
        opt_text(get_str(&target, "pdf_layout")),
    ];
    save_revision(
        db,
        ctx,
        &current,
        &sets,
        args,
        "document_template.restored",
        &target_name,
        get_i64(&target, "size_bytes").unwrap_or(0),
        vec![("restored_from_version", json!(version))],
    )
    .await?;
    fetch(db, org_id, template_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(pairs: &[(&str, Value)]) -> RowMap {
        let mut map = RowMap::new();
        for (key, value) in pairs {
            map.insert((*key).to_string(), value.clone());
        }
        map
    }

    #[test]
    fn the_error_strings_are_the_python_ones() {
        assert_eq!(NAME_TAKEN, "A template with this name already exists");
        assert_eq!(
            LIMIT_REACHED,
            "You can keep up to 100 templates. Delete one to add another."
        );
        assert_eq!(STALE, "This template was changed elsewhere; reload it and try again");
        assert_eq!(NOT_FOUND, "Resource not found");
        assert_eq!(ID_TAKEN, "A template with this id already exists");
        assert_eq!(
            DEFAULT_RACE,
            "Another template just became the default for this kind; reload and try again"
        );
        assert_eq!(KIND_MISMATCH, "This template is for the other document type");
        assert_eq!(CATEGORY_MISMATCH, "This template is in another category");
        assert!(LIMIT_REACHED.contains(&MAX_TEMPLATES_PER_ORG.to_string()));
    }

    #[test]
    fn a_template_row_is_shaped_like_the_api() {
        let shaped = shape(&row(&[
            ("id", json!("t1")),
            ("kind", json!("quote")),
            ("name", json!("Studio")),
            ("schema_json", json!(r#"{"version":2,"rows":[]}"#)),
            ("legacy_json", Value::Null),
            ("pdf_layout", json!("letterhead")),
            ("category", Value::Null),
            ("is_default", json!(1)),
            ("version", json!(3)),
            ("created_at", json!("2026-01-01 00:00:00")),
            ("updated_at", json!("2026-01-02 00:00:00")),
        ]));
        assert_eq!(shaped["id"], "t1");
        assert_eq!(shaped["schema"], json!({"version": 2, "rows": []}));
        assert_eq!(shaped["legacy"], Value::Null);
        assert_eq!(shaped["is_default"], Value::Bool(true));
        assert_eq!(shaped["version"], 3);
        assert_eq!(shaped["category"], Value::Null);
        assert_eq!(shaped["pdf_layout"], "letterhead");
    }

    #[test]
    fn a_broken_or_non_object_canvas_reads_as_an_empty_object_and_a_legacy_starter_is_parsed() {
        let shaped = shape(&row(&[
            ("id", json!("t1")),
            ("schema_json", json!("[1,2]")),
            ("legacy_json", json!(r#"{"basePreset":"classic"}"#)),
        ]));
        assert_eq!(shaped["schema"], json!({}));
        assert_eq!(shaped["legacy"], json!({"basePreset": "classic"}));
        let broken = shape(&row(&[("schema_json", json!("{nope")), ("legacy_json", json!("{nope"))]));
        assert_eq!(broken["schema"], json!({}));
        assert_eq!(broken["legacy"], Value::Null);
    }

    #[test]
    fn a_missing_or_zero_version_reads_as_one() {
        assert_eq!(shape(&row(&[]))["version"], 1);
        assert_eq!(shape(&row(&[("version", json!(0))]))["version"], 1);
        assert_eq!(shape(&row(&[("is_default", json!(0))]))["is_default"], Value::Bool(false));
    }

    #[test]
    fn the_size_counts_the_stored_text_and_defaults_to_an_empty_object() {
        assert_eq!(size_of(None), 2);
        assert_eq!(size_of(Some("")), 2);
        assert_eq!(size_of(Some("{\"a\":1}")), 7);
    }

    #[test]
    fn unique_constraint_failures_map_to_their_own_message() {
        let unique = |detail: &str| format!("SQLite failure: `UNIQUE constraint failed: {}`", detail);
        assert_eq!(
            conflict_text(&unique("document_template_versions.org_id, document_template_versions.template_id, document_template_versions.version_number")),
            Some(STALE)
        );
        assert_eq!(
            conflict_text(&unique("index 'uq_document_templates_org_kind_name'")),
            Some(NAME_TAKEN)
        );
        assert_eq!(
            conflict_text(&unique("document_templates.org_id, document_templates.id")),
            Some(ID_TAKEN)
        );
        assert_eq!(
            conflict_text(&unique("index 'uq_document_templates_default_category'")),
            Some(DEFAULT_RACE)
        );
        assert_eq!(conflict_text(&unique("something_else.x")), Some(STALE));
        assert_eq!(conflict_text("no such table: document_templates"), None);
    }

    #[test]
    fn only_database_errors_can_be_conflicts() {
        assert_eq!(conflict_detail(&AppError::NotFound), None);
        assert_eq!(conflict_detail(&AppError::Internal("x".to_string())), None);
    }

    #[test]
    fn the_current_template_is_read_from_its_row() {
        let current = current_of(&row(&[
            ("id", json!("t1")),
            ("kind", json!("letter")),
            ("name", json!("Offer")),
            ("category", json!("offer")),
            ("is_default", json!(1)),
            ("version", json!(4)),
        ]));
        assert_eq!(current.id, "t1");
        assert_eq!(current.kind, "letter");
        assert_eq!(current.name, "Offer");
        assert_eq!(current.category.as_deref(), Some("offer"));
        assert!(current.is_default);
        assert_eq!(current.version, 4);
    }
}
