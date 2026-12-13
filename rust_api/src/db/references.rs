//! Find live relational references before permanent removal.
use crate::error::AppError;
use libsql::Connection;

/// Column names are fixed by the caller. Table names come from SQLite's own schema and are quoted.
pub async fn has_references(
    db: &Connection,
    org_id: i64,
    id: i64,
    columns: &[&str],
    ignored_tables: &[&str],
) -> Result<bool, AppError> {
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
    for table in names {
        if ignored_tables.contains(&table.as_str()) {
            continue;
        }
        let mut info = db
            .query("SELECT name FROM pragma_table_info(?)", [table.clone()])
            .await?;
        let mut fields = Vec::new();
        while let Some(row) = info.next().await? {
            fields.push(row.get::<String>(0)?);
        }
        drop(info);
        let scoped = fields.iter().any(|field| field == "org_id");
        for column in columns
            .iter()
            .filter(|column| fields.iter().any(|field| field == **column))
        {
            let quoted_table = table.replace('"', "\"\"");
            let quoted_column = column.replace('"', "\"\"");
            let sql = if scoped {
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
