use crate::{db::row_to_json, error::AppError};
use libsql::{Connection, Value as SqlValue};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Debug, Default, Deserialize)]
pub struct RecordSearch {
    pub q: Option<String>,
    pub exact_name: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub id: Option<i64>,
    pub ids: Option<String>,
    pub client_id: Option<i64>,
    pub archived: Option<bool>,
    pub include_archived: Option<bool>,
    pub exclude_walk_in: Option<bool>,
    pub status: Option<String>,
    pub sort: Option<String>,
    pub desc: Option<bool>,
    #[serde(skip)]
    pub search_client_name: bool,
}

pub async fn page(
    db: &Connection,
    org: i64,
    kind: &str,
    params: RecordSearch,
) -> Result<Value, AppError> {
    let (table, columns) = match kind {
        "clients" => (
            "clients",
            "name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\' OR contact_name LIKE ? ESCAPE '\\' OR status LIKE ? ESCAPE '\\' OR (CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.display_name') END) LIKE ? ESCAPE '\\'",
        ),
        "projects" => (
            "projects",
            "name LIKE ? ESCAPE '\\' OR tagline LIKE ? ESCAPE '\\' OR status LIKE ? ESCAPE '\\'",
        ),
        _ => return Err(AppError::NotFound),
    };
    let mut where_sql = String::from("org_id = ?");
    let mut args = vec![SqlValue::Integer(org)];
    if !params.include_archived.unwrap_or(false) {
        where_sql.push_str(if params.archived.unwrap_or(false) {
            " AND archived_at IS NOT NULL"
        } else {
            " AND archived_at IS NULL"
        });
    }
    if kind == "clients" && params.exclude_walk_in.unwrap_or(false) {
        where_sql.push_str(" AND (CASE WHEN json_valid(meta_json) THEN json_type(meta_json, '$.walk_in') END) IS NOT 'true'");
    }
    if let Some(id) = params.id {
        where_sql.push_str(" AND id = ?");
        args.push(SqlValue::Integer(id));
    }
    if let Some(ids) = params.ids {
        let values = ids
            .split(',')
            .map(str::parse::<i64>)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| AppError::BadRequest("Invalid record IDs".into()))?;
        if values.is_empty() || values.len() > 100 || values.iter().any(|id| *id <= 0) {
            return Err(AppError::BadRequest(
                "Choose between 1 and 100 valid IDs".into(),
            ));
        }
        let placeholders = vec!["?"; values.len()].join(",");
        where_sql.push_str(&format!(" AND id IN ({placeholders})"));
        args.extend(values.into_iter().map(SqlValue::Integer));
    }
    if kind == "projects"
        && let Some(id) = params.client_id
    {
        where_sql.push_str(" AND client_id = ?");
        args.push(SqlValue::Integer(id));
    }
    if kind == "clients"
        && let Some(name) = params
            .exact_name
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty())
    {
        where_sql.push_str(" AND (LOWER(TRIM(name)) = LOWER(?) OR LOWER(TRIM(CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.display_name') END)) = LOWER(?))");
        args.push(SqlValue::Text(name.to_string()));
        args.push(SqlValue::Text(name.to_string()));
    }
    if let Some(status) = params.status.filter(|s| !s.is_empty()) {
        where_sql.push_str(" AND status = ?");
        args.push(SqlValue::Text(status));
    }
    if let Some(q) = params
        .q
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        let escaped = q
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let pattern = format!("%{escaped}%");
        where_sql.push_str(&format!(" AND ({columns}"));
        let client_name = kind == "projects" && params.search_client_name;
        if client_name {
            where_sql.push_str(" OR EXISTS (SELECT 1 FROM clients c WHERE c.id = projects.client_id AND c.org_id = projects.org_id AND (c.name LIKE ? ESCAPE '\\' OR (CASE WHEN json_valid(c.meta_json) THEN json_extract(c.meta_json, '$.display_name') END) LIKE ? ESCAPE '\\'))");
        }
        where_sql.push(')');
        let count = if kind == "clients" {
            6
        } else if client_name {
            5
        } else {
            3
        };
        for _ in 0..count {
            args.push(SqlValue::Text(pattern.clone()));
        }
    }
    let order = match (kind, params.sort.as_deref()) {
        (_, Some("created_at")) => "created_at",
        ("clients", Some("name")) => {
            "COALESCE(NULLIF(TRIM(CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.display_name') END), ''), name) COLLATE NOCASE"
        }
        ("clients", Some("contact_name")) => "contact_name COLLATE NOCASE",
        ("clients", Some("email")) => "email COLLATE NOCASE",
        ("clients", Some("phone")) => "phone COLLATE NOCASE",
        ("clients", Some("status")) => "status COLLATE NOCASE",
        ("projects", Some("tagline")) => "tagline COLLATE NOCASE",
        ("projects", Some("start_date")) => "start_date",
        ("projects", Some("status")) => "status COLLATE NOCASE",
        ("projects", Some("contract_value")) => "contract_value_minor",
        _ => "name COLLATE NOCASE",
    };
    let direction = if params.desc.unwrap_or(false) {
        "DESC"
    } else {
        "ASC"
    };
    let limit = params.limit.unwrap_or(25).clamp(1, 100);
    let offset = params.offset.unwrap_or(0).max(0);
    let mut count = db
        .query(
            &format!("SELECT COUNT(*) FROM {table} WHERE {where_sql}"),
            args.clone(),
        )
        .await?;
    let total = count
        .next()
        .await?
        .ok_or_else(|| AppError::Internal("Search count missing".into()))?
        .get::<i64>(0)?;
    drop(count);
    args.push(SqlValue::Integer(limit));
    args.push(SqlValue::Integer(offset));
    let sql = format!(
        "SELECT * FROM {table} WHERE {where_sql} ORDER BY {order} {direction}, id {direction} LIMIT ? OFFSET ?"
    );
    let mut rows = db.query(&sql, args).await?;
    let mut data = Vec::new();
    while let Some(row) = rows.next().await? {
        data.push(row_to_json(&row)?);
    }
    Ok(json!({"data": data, "total": total, "limit": limit, "offset": offset}))
}
