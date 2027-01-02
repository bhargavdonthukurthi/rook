pub mod analytics;
pub mod apikeys;
pub mod assignments;
pub mod automation;
pub mod budgets;
pub mod clients;
pub mod compliance;
pub mod contract_archives;
pub mod contracts;
pub mod custom_fields;
pub mod customer_accounts;
pub mod day_close;
pub mod document_imports;
pub mod document_templates;
pub mod documents;
pub mod employee_file_archives;
pub mod employee_financials;
pub mod employee_portal;
pub mod employees;
pub mod events;
pub mod expenses;
pub mod exports;
pub mod goods_ledger;
pub mod governance;
pub mod milestones;
pub mod organizations;
pub mod payment_applications;
pub mod payment_archives;
pub mod payments;
pub mod payroll;
pub mod payroll_setup_archives;
pub mod pii;
pub mod portal;
pub mod price_lists;
pub mod project_archives;
mod project_money;
pub mod project_repair;
pub mod projects;
pub mod record_search;
pub mod recurring;
pub mod references;
pub mod reports;
pub mod retail_items;
pub mod retail_stock;
pub mod row;
pub mod sales;
pub mod shifts;
pub mod statutory;
pub mod suppliers;
pub mod tax_rates;
pub mod template_archives;
pub mod tenant;
pub mod timesheets;
pub mod tx;
pub mod uow;
pub mod workflows;
pub mod workforce_policy;

pub use events::emit_event;
pub use row::row_to_json;
#[allow(unused_imports)]
pub use row::row_to_json_map;

pub async fn verify_child(
    db: &libsql::Connection,
    org_id: i64,
    table: &str,
    entity_id: i64,
) -> Result<serde_json::Value, crate::error::AppError> {
    const ALLOWED_TABLES: &[&str] = &[
        "employees",
        "clients",
        "projects",
        "documents",
        "letters",
        "attachments",
        "invoice_payments",
        "project_milestones",
        "project_expenses",
        "tax_rates",
        "employee_compensation",
        "compensation_components",
        "timesheets",
        "contracts",
        "contract_items",
        "contract_change_orders",
        "contract_trade_rates",
        "project_budgets",
        "project_assignments",
        "project_budget_lines",
        "project_documents",
        "employee_advances",
        "employee_loans",
        "employee_reimbursements",
        "employee_ledger",
        "payroll_runs",
        "payroll_adjustment_items",
        "compensation_component_settlements",
        "org_schedules",
        "org_schedule_versions",
        "org_workforce_policies",
        "payslips",
        "employee_documents",
        "employee_assignments",
        "departments",
        "pay_groups",
        "pay_rate_rules",
        "employee_leaves",
        "price_lists",
        "price_list_items",
        "items",
        "stock_movements",
        "account_entries",
        "goods_ledger_entries",
        "payment_applications",
        "suppliers",
        "purchase_entries",
    ];
    if !ALLOWED_TABLES.contains(&table) {
        return Err(crate::error::AppError::Internal(
            "Invalid table".to_string(),
        ));
    }

    let stmt = if table == "project_milestones" || table == "project_expenses" {
        db.prepare(&format!(
            "SELECT t.* FROM {} t JOIN projects p ON p.id = t.project_id WHERE t.id = ? AND p.org_id = ?",
            table
        ))
        .await
        ?
    } else {
        db.prepare(&format!(
            "SELECT * FROM {} WHERE id = ? AND org_id = ?",
            table
        ))
        .await?
    };

    let mut rows = stmt.query([entity_id, org_id]).await?;

    if let Some(r) = rows.next().await? {
        row_to_json(&r)
    } else {
        Err(crate::error::AppError::ResourceNotFound)
    }
}

use crate::error::AppError;
use std::collections::{HashMap, HashSet};
use std::sync::{
    OnceLock,
    atomic::{AtomicBool, Ordering},
};
use tokio::sync::RwLock;
use tracing::{info, warn};

static SCHEMA_COLUMN_CACHE_ENABLED: AtomicBool = AtomicBool::new(false);
static SCHEMA_COLUMN_CACHE: OnceLock<RwLock<HashMap<&'static str, HashSet<String>>>> =
    OnceLock::new();

pub fn enable_schema_column_cache() {
    SCHEMA_COLUMN_CACHE_ENABLED.store(true, Ordering::Relaxed);
}

fn schema_column_cache() -> &'static RwLock<HashMap<&'static str, HashSet<String>>> {
    SCHEMA_COLUMN_CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

pub async fn table_exists(db: &libsql::Connection, table: &str) -> Result<bool, AppError> {
    let mut rows = db
        .query(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
            [libsql::Value::Text(table.to_string())],
        )
        .await?;
    let exists = rows.next().await?.is_some();
    while rows.next().await?.is_some() {}
    Ok(exists)
}

pub async fn table_columns(
    db: &libsql::Connection,
    table: &'static str,
) -> Result<HashSet<String>, AppError> {
    const ALLOWED: &[&str] = &[
        "documents",
        "invoice_payments",
        "purchase_entries",
        "project_expenses",
        "expenses",
        "timesheets",
        "contracts",
    ];
    if !ALLOWED.contains(&table) {
        return Err(AppError::Internal("Invalid table".to_string()));
    }
    let use_cache = SCHEMA_COLUMN_CACHE_ENABLED.load(Ordering::Relaxed);
    if use_cache {
        let guard = schema_column_cache().read().await;
        if let Some(cols) = guard.get(table) {
            return Ok(cols.clone());
        }
    }

    let stmt = db.prepare(&format!("PRAGMA table_info({table})")).await?;
    let mut rows = stmt.query(()).await?;
    let mut cols = HashSet::new();
    while let Some(row) = rows.next().await? {
        if let Ok(libsql::Value::Text(name)) = row.get_value(1) {
            cols.insert(name);
        }
    }
    drop(rows);

    if use_cache {
        let mut guard = schema_column_cache().write().await;
        guard.insert(table, cols.clone());
    }
    Ok(cols)
}

pub fn append_pagination(
    sql: &mut String,
    args: &mut Vec<libsql::Value>,
    limit: Option<i64>,
    offset: Option<i64>,
) {
    if let Some(lim) = limit {
        sql.push_str(" LIMIT ?");
        args.push(libsql::Value::Integer(lim.clamp(1, 500)));
        if let Some(off) = offset {
            sql.push_str(" OFFSET ?");
            args.push(libsql::Value::Integer(off.max(0)));
        }
    } else if let Some(off) = offset {
        // SQLite requires LIMIT before OFFSET; -1 means unlimited rows.
        sql.push_str(" LIMIT -1 OFFSET ?");
        args.push(libsql::Value::Integer(off.max(0)));
    }
}

fn strip_null_object_keys(map: &mut serde_json::Map<String, serde_json::Value>) {
    let keys: Vec<String> = map
        .iter()
        .filter_map(|(k, v)| if v.is_null() { Some(k.clone()) } else { None })
        .collect();
    for k in keys {
        map.remove(&k);
    }
}

fn apply_rfc7396_merge(
    target: &mut serde_json::Map<String, serde_json::Value>,
    patch: &serde_json::Map<String, serde_json::Value>,
) {
    for (k, v) in patch {
        if v.is_null() {
            target.remove(k);
        } else if let serde_json::Value::Object(patch_obj) = v {
            match target.get_mut(k) {
                Some(serde_json::Value::Object(existing_obj)) => {
                    apply_rfc7396_merge(existing_obj, patch_obj);
                }
                _ => {
                    let mut fresh = serde_json::Map::new();
                    apply_rfc7396_merge(&mut fresh, patch_obj);
                    target.insert(k.clone(), serde_json::Value::Object(fresh));
                }
            }
        } else {
            target.insert(k.clone(), v.clone());
        }
    }
}

/// Applies RFC 7396 JSON Merge Patch semantics for partial (`PATCH`) updates:
/// - Omitted keys remain untouched from `existing`.
/// - Keys explicitly set to `null` delete the key (unless protected by the server).
/// - Nested JSON objects merge recursively.
pub fn merge_meta_patch(
    existing: Option<&serde_json::Value>,
    patch: Option<&serde_json::Value>,
    protected_keys: &[&str],
) -> serde_json::Value {
    let mut base = match existing {
        Some(serde_json::Value::Object(m)) => m.clone(),
        _ => serde_json::Map::new(),
    };
    let Some(serde_json::Value::Object(patch_map)) = patch else {
        return serde_json::Value::Object(base);
    };
    let mut sanitized_patch = patch_map.clone();
    for &key in protected_keys {
        sanitized_patch.remove(key);
    }
    apply_rfc7396_merge(&mut base, &sanitized_patch);
    serde_json::Value::Object(base)
}

/// Normalizes a full (`PUT`) `meta_json` object submission:
/// - Allows the caller to delete user-defined keys by omitting them or setting them to `null`.
/// - Preserves server-owned `protected_keys` from `existing` when omitted in `incoming`.
pub fn replace_meta_preserving(
    existing: Option<&serde_json::Value>,
    incoming: Option<&serde_json::Value>,
    protected_keys: &[&str],
) -> serde_json::Value {
    let mut result = match incoming {
        Some(serde_json::Value::Object(m)) => {
            let mut copy = m.clone();
            strip_null_object_keys(&mut copy);
            copy
        }
        None => match existing {
            Some(serde_json::Value::Object(m)) => m.clone(),
            _ => serde_json::Map::new(),
        },
        _ => serde_json::Map::new(),
    };
    if let Some(serde_json::Value::Object(prev)) = existing {
        for &key in protected_keys {
            if !result.contains_key(key)
                && let Some(val) = prev.get(key)
            {
                result.insert((*key).to_string(), val.clone());
            }
        }
    }
    serde_json::Value::Object(result)
}

pub async fn init_db(
    config: &crate::config::Config,
) -> Result<libsql::Database, Box<dyn std::error::Error>> {
    if config.database_url.starts_with("file:") {
        let file_path = config.database_url.trim_start_matches("file:");
        if let Some(parent) = std::path::Path::new(file_path)
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
        {
            std::fs::create_dir_all(parent)?;
        }
        info!("Initializing local SQLite database from '{}'", file_path);
        let db = libsql::Builder::new_local(file_path).build().await?;
        return Ok(db);
    }

    let is_remote_url = config.database_url.starts_with("libsql://")
        || config.database_url.starts_with("https://")
        || config.database_url.starts_with("http://");

    // Guardrail 3: Only run PRAGMA quick_check and auto-wipe when BOTH local_db_path
    // AND a remote sync URL are configured (embedded replica mode). Standalone local-only
    // databases or direct remote connections must NEVER auto-wipe.
    if let (Some(local_path), true) = (&config.local_db_path, is_remote_url) {
        if let Some(parent) = std::path::Path::new(local_path)
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
        {
            std::fs::create_dir_all(parent)?;
        }

        info!(
            "Initializing embedded replica with local path '{}' and remote url '{}'",
            local_path, config.database_url
        );

        let cleanup_stale_replica = |path: &str| {
            info!(
                "Removing stale replica files at '{}' and all sidecars for clean resync",
                path
            );
            let p = std::path::Path::new(path);
            let _ = std::fs::remove_file(p);
            if let (Some(parent), Some(file_name)) =
                (p.parent(), p.file_name().and_then(|f| f.to_str()))
            {
                let prefix = format!("{}-", file_name);
                if let Ok(entries) = std::fs::read_dir(parent) {
                    for entry in entries.flatten() {
                        if let Ok(name) = entry.file_name().into_string() {
                            if name.starts_with(&prefix) {
                                let _ = std::fs::remove_file(entry.path());
                            }
                        }
                    }
                }
            }
        };

        let create_and_verify_replica = |clean_first: bool| {
            let local_path = local_path.clone();
            let database_url = config.database_url.clone();
            let database_token = config.database_token.clone();
            async move {
                if clean_first {
                    cleanup_stale_replica(&local_path);
                }

                let db = libsql::Builder::new_remote_replica(
                    local_path.clone(),
                    database_url,
                    database_token,
                )
                .read_your_writes(true)
                .sync_interval(std::time::Duration::from_secs(120))
                .build()
                .await?;

                info!("Performing embedded replica sync on boot...");
                let sync_result = db.sync().await?;
                info!("Embedded replica sync completed: {:?}", sync_result);

                let conn = db.connect()?;
                conn.busy_timeout(std::time::Duration::from_secs(5))?;

                // Verification query: ensure local SQLite replica is structurally valid and readable
                let mut rows = conn.query("PRAGMA quick_check", ()).await?;
                if let Some(r) = rows.next().await? {
                    let status: String = r.get(0)?;
                    if status != "ok" {
                        return Err(AppError::Internal(format!(
                            "Replica quick_check failed: {}",
                            status
                        )));
                    }
                }
                while rows.next().await?.is_some() {}

                Ok::<libsql::Database, AppError>(db)
            }
        };

        let db = match create_and_verify_replica(false).await {
            Ok(db) => db,
            Err(err) => {
                warn!(
                    "Embedded replica verification failed: {}. Clearing stale replica files and rebuilding clean replica...",
                    err
                );
                create_and_verify_replica(true).await.map_err(|e| {
                    AppError::Internal(format!("Failed to rebuild clean replica: {}", e))
                })?
            }
        };

        Ok(db)
    } else {
        info!(
            "Connecting directly to remote Turso database at '{}'",
            config.database_url
        );
        let db =
            libsql::Builder::new_remote(config.database_url.clone(), config.database_token.clone())
                .build()
                .await?;

        Ok(db)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_merge_meta_patch_supports_explicit_null_deletion_and_protects_keys() {
        let existing = json!({
            "city": "Dubai",
            "category": "Materials",
            "bank_details": { "bank_name": "ADCB", "iban": "AE01" },
            "exceptions": [{ "type": "WARN" }]
        });
        let patch = json!({
            "city": null,
            "bank_details": { "iban": null, "swift": "ADCBAEAA" },
            "exceptions": null
        });
        let merged = merge_meta_patch(Some(&existing), Some(&patch), &["exceptions"]);
        assert!(merged.get("city").is_none());
        assert_eq!(merged["category"], json!("Materials"));
        assert_eq!(merged["bank_details"]["bank_name"], json!("ADCB"));
        assert!(merged["bank_details"].get("iban").is_none());
        assert_eq!(merged["bank_details"]["swift"], json!("ADCBAEAA"));
        assert_eq!(merged["exceptions"], json!([{ "type": "WARN" }]));
    }

    #[test]
    fn test_replace_meta_preserving_allows_user_omission_while_keeping_protected_keys() {
        let existing = json!({
            "display_name": "Acme",
            "custom_tag": "Old",
            "collection_status": "escalated"
        });
        let incoming = json!({
            "display_name": "Acme Updated",
            "null_field": null
        });
        let replaced =
            replace_meta_preserving(Some(&existing), Some(&incoming), &["collection_status"]);
        assert_eq!(replaced["display_name"], json!("Acme Updated"));
        assert!(replaced.get("custom_tag").is_none());
        assert!(replaced.get("null_field").is_none());
        assert_eq!(replaced["collection_status"], json!("escalated"));
    }
}
