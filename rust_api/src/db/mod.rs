pub mod analytics;
pub mod apikeys;
pub mod automation;
pub mod clients;
pub mod contracts;
pub mod customer_accounts;
pub mod day_close;
pub mod document_templates;
pub mod documents;
pub mod employee_financials;
pub mod employees;
pub mod events;
pub mod expenses;
pub mod exports;
pub mod goods_ledger;
pub mod milestones;
pub mod organizations;
pub mod payment_applications;
pub mod payments;
pub mod payroll;
pub mod pii;
pub mod price_lists;
pub mod projects;
pub mod reports;
pub mod retail_items;
pub mod retail_stock;
pub mod row;
pub mod sales;
pub mod tax_rates;
pub mod tenant;
pub mod timesheets;
pub mod uow;
pub mod workflows;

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
        "employee_advances",
        "employee_loans",
        "employee_reimbursements",
        "employee_ledger",
        "payroll_runs",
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
use tracing::{info, warn};

pub async fn init_db(
    config: &crate::config::Config,
) -> Result<libsql::Connection, Box<dyn std::error::Error>> {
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
        let conn = db.connect()?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        return Ok(conn);
    }

    if let Some(local_path) = &config.local_db_path {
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
            info!("Removing stale replica files at '{}' for clean resync", path);
            let _ = std::fs::remove_file(path);
            let _ = std::fs::remove_file(format!("{}-wal", path));
            let _ = std::fs::remove_file(format!("{}-shm", path));
            let _ = std::fs::remove_file(format!("{}-info", path));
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

                // Verification query: ensure local SQLite can actually read from replica
                let mut rows = conn.query("SELECT 1 FROM sqlite_master LIMIT 1", ()).await?;
                let _ = rows.next().await?;

                Ok::<libsql::Connection, AppError>(conn)
            }
        };

        let conn = match create_and_verify_replica(false).await {
            Ok(conn) => conn,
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

        Ok(conn)
    } else {
        info!(
            "Connecting directly to remote Turso database at '{}'",
            config.database_url
        );
        let db =
            libsql::Builder::new_remote(config.database_url.clone(), config.database_token.clone())
                .build()
                .await?;

        let conn = db.connect()?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        Ok(conn)
    }
}
