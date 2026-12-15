//! Find live relational references before permanent removal.
use crate::error::AppError;
use libsql::Connection;
use std::collections::HashSet;

#[derive(Debug, Default, serde::Deserialize)]
pub struct ArchiveQuery {
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub q: Option<String>,
}

/// Per-request schema snapshot. Callers still check references within the delete transaction.
/// Keeping discovery request-local avoids stale global caches across migrations or databases.
pub struct ReferenceCatalog {
    tables: Vec<(String, bool, Vec<String>)>,
}

impl ReferenceCatalog {
    pub async fn load(db: &Connection) -> Result<Self, AppError> {
        let mut tables = db
            .query(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
                (),
            )
            .await?;
        let mut names = Vec::new();
        while let Some(row) = tables.next().await? {
            names.push(row.get::<String>(0)?);
        }
        drop(tables);
        let mut result = Vec::with_capacity(names.len());
        for table in names {
            let mut info = db
                .query("SELECT name FROM pragma_table_info(?)", [table.clone()])
                .await?;
            let mut fields = Vec::new();
            while let Some(row) = info.next().await? {
                fields.push(row.get::<String>(0)?);
            }
            let scoped = fields.iter().any(|field| field == "org_id");
            result.push((table, scoped, fields));
        }
        Ok(Self { tables: result })
    }

    /// Fetch all referenced IDs in a page with one query per reference column.
    pub async fn referenced_ids(
        &self,
        db: &Connection,
        org_id: i64,
        ids: &[i64],
        columns: &[&str],
    ) -> Result<HashSet<i64>, AppError> {
        let mut found = HashSet::new();
        for chunk in ids.chunks(100) {
            let placeholders = vec!["?"; chunk.len()].join(",");
            for (table, scoped, fields) in &self.tables {
                for column in columns
                    .iter()
                    .filter(|column| fields.iter().any(|field| field == **column))
                {
                    let table = table.replace('"', "\"\"");
                    let column = column.replace('"', "\"\"");
                    let scope = if *scoped { " AND org_id = ?" } else { "" };
                    let sql = format!(
                        "SELECT DISTINCT CAST(\"{column}\" AS INTEGER) FROM \"{table}\" WHERE \"{column}\" IN ({placeholders}){scope}"
                    );
                    let mut args: Vec<libsql::Value> =
                        chunk.iter().copied().map(libsql::Value::Integer).collect();
                    if *scoped {
                        args.push(libsql::Value::Integer(org_id));
                    }
                    let mut rows = db.query(&sql, args).await?;
                    while let Some(row) = rows.next().await? {
                        found.insert(row.get::<i64>(0)?);
                    }
                }
            }
        }
        Ok(found)
    }

    pub async fn has_references(
        &self,
        db: &Connection,
        org_id: i64,
        id: i64,
        columns: &[&str],
        ignored_tables: &[&str],
    ) -> Result<bool, AppError> {
        for (table, scoped, fields) in &self.tables {
            if ignored_tables.contains(&table.as_str()) {
                continue;
            }
            for column in columns
                .iter()
                .filter(|column| fields.iter().any(|field| field == **column))
            {
                let quoted_table = table.replace('"', "\"\"");
                let quoted_column = column.replace('"', "\"\"");
                let sql = if *scoped {
                    format!(
                        "SELECT 1 FROM \"{quoted_table}\" WHERE \"{quoted_column}\" = ? AND org_id = ? LIMIT 1"
                    )
                } else {
                    format!(
                        "SELECT 1 FROM \"{quoted_table}\" WHERE \"{quoted_column}\" = ? AND ? IS NOT NULL LIMIT 1"
                    )
                };
                let mut rows = db.query(&sql, [id, org_id]).await?;
                if rows.next().await?.is_some() {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }
}

pub async fn has_references(
    db: &Connection,
    org_id: i64,
    id: i64,
    columns: &[&str],
    ignored_tables: &[&str],
) -> Result<bool, AppError> {
    ReferenceCatalog::load(db)
        .await?
        .has_references(db, org_id, id, columns, ignored_tables)
        .await
}

/// Invoice source IDs are polymorphic and cannot be found through foreign-key column names.
pub async fn has_invoice_source(
    db: &Connection,
    org_id: i64,
    source_type: &str,
    id: i64,
) -> Result<bool, AppError> {
    let mut rows = db.query(
        "SELECT 1 FROM invoice_line_sources WHERE org_id = ? AND source_type = ? AND source_id = ? LIMIT 1",
        [libsql::Value::Integer(org_id), libsql::Value::Text(source_type.to_string()), libsql::Value::Integer(id)],
    ).await?;
    Ok(rows.next().await?.is_some())
}

/// Fetch polymorphic invoice references for a page of archived records.
pub async fn invoice_source_ids(
    db: &Connection,
    org_id: i64,
    source_type: &str,
    ids: &[i64],
) -> Result<HashSet<i64>, AppError> {
    let mut found = HashSet::new();
    for chunk in ids.chunks(100) {
        let placeholders = vec!["?"; chunk.len()].join(",");
        let sql = format!(
            "SELECT DISTINCT source_id FROM invoice_line_sources WHERE org_id = ? AND source_type = ? AND source_id IN ({placeholders})"
        );
        let mut args = vec![
            libsql::Value::Integer(org_id),
            libsql::Value::Text(source_type.to_string()),
        ];
        args.extend(chunk.iter().copied().map(libsql::Value::Integer));
        let mut rows = db.query(&sql, args).await?;
        while let Some(row) = rows.next().await? {
            found.insert(row.get::<i64>(0)?);
        }
    }
    Ok(found)
}
