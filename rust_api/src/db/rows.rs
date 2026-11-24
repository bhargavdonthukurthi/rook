//! Small helpers shared by the template and letter queries: read a row by column NAME (not position, so a later `ALTER TABLE ... ADD
//! COLUMN` never shifts anything), and build bound arguments.

use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Map, Number, Value};

use crate::error::AppError;

pub type RowMap = Map<String, Value>;

pub fn to_json(value: LibsqlValue) -> Value {
    match value {
        LibsqlValue::Null => Value::Null,
        LibsqlValue::Integer(number) => Value::from(number),
        LibsqlValue::Real(number) => Number::from_f64(number)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        LibsqlValue::Text(text) => Value::String(text),
        // None of the columns read through this module holds a BLOB (attachment bytes are never selected).
        LibsqlValue::Blob(_) => Value::Null,
    }
}

pub fn row_to_map(row: &libsql::Row) -> Result<RowMap, AppError> {
    let mut map = Map::new();
    for index in 0..row.column_count() {
        let name = row.column_name(index).unwrap_or_default().to_string();
        map.insert(name, to_json(row.get_value(index)?));
    }
    Ok(map)
}

pub async fn query_rows(
    db: &Connection,
    sql: &str,
    args: Vec<LibsqlValue>,
) -> Result<Vec<RowMap>, AppError> {
    let mut rows = db.query(sql, args).await?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().await? {
        out.push(row_to_map(&row)?);
    }
    Ok(out)
}

pub async fn query_one(
    db: &Connection,
    sql: &str,
    args: Vec<LibsqlValue>,
) -> Result<Option<RowMap>, AppError> {
    let mut rows = db.query(sql, args).await?;
    match rows.next().await? {
        Some(row) => Ok(Some(row_to_map(&row)?)),
        None => Ok(None),
    }
}

pub fn text(value: &str) -> LibsqlValue {
    LibsqlValue::Text(value.to_string())
}

pub fn opt_text(value: Option<&str>) -> LibsqlValue {
    match value {
        Some(text) => LibsqlValue::Text(text.to_string()),
        None => LibsqlValue::Null,
    }
}

pub fn int(value: i64) -> LibsqlValue {
    LibsqlValue::Integer(value)
}

pub fn opt_int(value: Option<i64>) -> LibsqlValue {
    match value {
        Some(number) => LibsqlValue::Integer(number),
        None => LibsqlValue::Null,
    }
}

/// `domain.verify_child`: a row of `table` that belongs to the organization, or 404 `Resource not found` (never another tenant's row).
/// Only the tables the template and letter routes check are listed; the SQL stays literal so nothing is ever interpolated.
pub async fn verify_child(
    db: &Connection,
    org_id: i64,
    table: &str,
    id: i64,
) -> Result<RowMap, AppError> {
    let sql = match table {
        "clients" => "SELECT * FROM clients WHERE id = ? AND org_id = ?",
        "employees" => "SELECT * FROM employees WHERE id = ? AND org_id = ?",
        "letters" => "SELECT * FROM letters WHERE id = ? AND org_id = ?",
        _ => return Err(AppError::Internal(format!("Invalid table {}", table))),
    };
    match query_one(db, sql, vec![int(id), int(org_id)]).await? {
        Some(row) => Ok(row),
        None => Err(AppError::not_found("Resource not found")),
    }
}

pub fn get_str<'a>(map: &'a RowMap, key: &str) -> Option<&'a str> {
    map.get(key).and_then(|value| value.as_str())
}

pub fn get_i64(map: &RowMap, key: &str) -> Option<i64> {
    map.get(key).and_then(|value| value.as_i64())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn libsql_values_become_json() {
        assert_eq!(to_json(LibsqlValue::Null), Value::Null);
        assert_eq!(to_json(LibsqlValue::Integer(7)), Value::from(7));
        assert_eq!(to_json(LibsqlValue::Real(1.5)), Value::from(1.5));
        assert_eq!(to_json(LibsqlValue::Real(f64::NAN)), Value::Null);
        assert_eq!(to_json(LibsqlValue::Text("a".into())), Value::from("a"));
        assert_eq!(to_json(LibsqlValue::Blob(vec![1])), Value::Null);
    }

    #[test]
    fn argument_builders_map_options_to_null() {
        assert!(matches!(opt_text(None), LibsqlValue::Null));
        assert!(matches!(opt_text(Some("x")), LibsqlValue::Text(_)));
        assert!(matches!(opt_int(None), LibsqlValue::Null));
        assert!(matches!(opt_int(Some(3)), LibsqlValue::Integer(3)));
    }

    #[test]
    fn getters_read_by_name() {
        let mut map = RowMap::new();
        map.insert("a".to_string(), Value::from("x"));
        map.insert("n".to_string(), Value::from(4));
        assert_eq!(get_str(&map, "a"), Some("x"));
        assert_eq!(get_i64(&map, "n"), Some(4));
        assert_eq!(get_str(&map, "n"), None);
        assert_eq!(get_i64(&map, "missing"), None);
    }
}
