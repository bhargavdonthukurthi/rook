use std::collections::BTreeMap;
use std::io;

use libsql::Connection;

fn quoted(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

async fn count(conn: &Connection, sql: &str) -> Result<i64, libsql::Error> {
    let mut rows = conn.query(sql, ()).await?;
    let value = rows
        .next()
        .await?
        .ok_or(libsql::Error::QueryReturnedNoRows)?;
    let count = value.get::<i64>(0)?;
    while rows.next().await?.is_some() {}
    Ok(count)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let url = std::env::var("ROOK_AUDIT_DATABASE_URL")
        .map_err(|_| io::Error::other("ROOK_AUDIT_DATABASE_URL is required"))?;
    let db = if let Some(path) = url.strip_prefix("file:") {
        if !std::path::Path::new(path).is_file() {
            return Err(io::Error::other("Audit database file does not exist").into());
        }
        libsql::Builder::new_local(path)
            .flags(libsql::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .build()
            .await?
    } else if url.starts_with("libsql://") || url.starts_with("https://") {
        let token = std::env::var("ROOK_AUDIT_AUTH_TOKEN")
            .map_err(|_| io::Error::other("ROOK_AUDIT_AUTH_TOKEN is required"))?;
        libsql::Builder::new_remote(url, token).build().await?
    } else {
        return Err(io::Error::other("Audit target must be file:, libsql://, or https://").into());
    };
    let conn = db.connect()?;
    conn.execute("PRAGMA query_only = ON", ()).await?;
    let mut rows = conn
        .query(
            "SELECT m.name FROM sqlite_master m WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' \
             AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) WHERE name = 'org_id') ORDER BY m.name",
            (),
        )
        .await?;
    let mut tables = Vec::new();
    while let Some(row) = rows.next().await? {
        tables.push(row.get::<String>(0)?);
    }
    drop(rows);
    let mut orphan_org_rows = BTreeMap::new();
    for table in tables {
        let sql = format!(
            "SELECT COUNT(*) FROM {} t WHERE t.org_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM orgs o WHERE o.id = t.org_id)",
            quoted(&table)
        );
        orphan_org_rows.insert(table, count(&conn, &sql).await?);
    }
    let checks = [
        (
            "orphan_project_expenses",
            "SELECT COUNT(*) FROM project_expenses e WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = e.project_id)",
        ),
        (
            "orphan_project_milestones",
            "SELECT COUNT(*) FROM project_milestones m WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = m.project_id)",
        ),
        (
            "invalid_recurring_projects",
            "SELECT COUNT(*) FROM recurring_schedules s WHERE s.project_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = s.project_id AND p.org_id = s.org_id)",
        ),
        (
            "invalid_recurring_clients",
            "SELECT COUNT(*) FROM recurring_schedules s WHERE NOT EXISTS (SELECT 1 FROM clients c WHERE c.id = s.client_id AND c.org_id = s.org_id)",
        ),
        (
            "invalid_document_projects",
            "SELECT COUNT(*) FROM documents d WHERE d.project_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = d.project_id AND p.org_id = d.org_id)",
        ),
        (
            "invalid_document_clients",
            "SELECT COUNT(*) FROM documents d WHERE d.client_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM clients c WHERE c.id = d.client_id AND c.org_id = d.org_id)",
        ),
        (
            "invalid_project_clients",
            "SELECT COUNT(*) FROM projects p WHERE p.client_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM clients c WHERE c.id = p.client_id AND c.org_id = p.org_id)",
        ),
        (
            "invalid_account_clients",
            "SELECT COUNT(*) FROM account_entries e WHERE NOT EXISTS (SELECT 1 FROM clients c WHERE c.id = e.client_id AND c.org_id = e.org_id)",
        ),
        (
            "invalid_user_default_orgs",
            "SELECT COUNT(*) FROM users u WHERE u.default_org_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM orgs o WHERE o.id = u.default_org_id)",
        ),
    ];
    let mut references = BTreeMap::new();
    for (name, sql) in checks {
        references.insert(name, count(&conn, sql).await?);
    }
    println!(
        "{}",
        serde_json::to_string_pretty(&serde_json::json!({
            "orphan_org_rows": orphan_org_rows,
            "invalid_references": references,
            "object_storage_checked": false,
        }))?
    );
    Ok(())
}
