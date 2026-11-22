use crate::error::AppError;
use libsql::{Row, Value as LibsqlValue};
use serde_json::{Map, Value as JsonValue, json};

/// Converts a `libsql::Row` into a dynamic `serde_json::Value::Object`.
/// Inspects column names dynamically and converts values based on `libsql::Value` types,
/// handling `NULL`s gracefully without fragile positional `.unwrap()` lookups.
/// Automatically parses JSON string columns (e.g., `meta_json`, `items_json`, `enabled_modules`).
pub fn row_to_json(row: &Row) -> Result<JsonValue, AppError> {
    let map = row_to_json_map(row)?;
    Ok(JsonValue::Object(map))
}

/// Converts a `libsql::Row` into a `serde_json::Map<String, serde_json::Value>`.
pub fn row_to_json_map(row: &Row) -> Result<Map<String, JsonValue>, AppError> {
    let col_count = row.column_count();
    let mut map = Map::with_capacity(col_count as usize);

    for i in 0..col_count {
        let col_name = match row.column_name(i) {
            Some(name) => name.to_string(),
            None => format!("column_{}", i),
        };

        let val = row.get_value(i)?;
        let json_val = match val {
            LibsqlValue::Null => JsonValue::Null,
            LibsqlValue::Integer(n) => JsonValue::Number(n.into()),
            LibsqlValue::Real(f) => serde_json::Number::from_f64(f)
                .map(JsonValue::Number)
                .unwrap_or(JsonValue::Null),
            LibsqlValue::Text(s) => {
                if col_name.ends_with("_json") || col_name == "enabled_modules" {
                    if s.trim().is_empty() {
                        if col_name == "enabled_modules"
                            || col_name == "items_json"
                            || col_name == "lines_json"
                        {
                            json!([])
                        } else {
                            json!({})
                        }
                    } else {
                        serde_json::from_str::<JsonValue>(&s).unwrap_or_else(|_| {
                            if col_name == "enabled_modules"
                                || col_name == "items_json"
                                || col_name == "lines_json"
                            {
                                json!([])
                            } else {
                                json!({})
                            }
                        })
                    }
                } else {
                    JsonValue::String(s)
                }
            }
            LibsqlValue::Blob(b) => match String::from_utf8(b) {
                Ok(s) => JsonValue::String(s),
                Err(e) => json!(e.into_bytes()),
            },
        };

        map.insert(col_name, json_val);
    }

    Ok(map)
}

#[cfg(test)]
mod tests {
    use super::*;
    use libsql::Builder;

    #[tokio::test]
    async fn test_row_to_json_dynamic_mapping() {
        let db = Builder::new_local(":memory:").build().await.unwrap();
        let conn = db.connect().unwrap();

        conn.execute(
            "CREATE TABLE test_table (
                id INTEGER PRIMARY KEY,
                name TEXT,
                score REAL,
                nullable_col TEXT,
                meta_json TEXT,
                enabled_modules TEXT,
                extra_col TEXT
            )",
            (),
        )
        .await
        .unwrap();

        conn.execute(
            "INSERT INTO test_table (id, name, score, nullable_col, meta_json, enabled_modules, extra_col)
             VALUES (42, 'Rook', 99.5, NULL, '{\"tier\": \"gold\"}', '[\"projects\", \"clients\"]', 'arbitrary')",
            (),
        )
        .await
        .unwrap();

        let mut rows = conn
            .query("SELECT * FROM test_table WHERE id = 42", ())
            .await
            .unwrap();
        let row = rows.next().await.unwrap().unwrap();

        let json = row_to_json(&row).unwrap();
        assert_eq!(json["id"], 42);
        assert_eq!(json["name"], "Rook");
        assert_eq!(json["score"], 99.5);
        assert!(json["nullable_col"].is_null());
        assert_eq!(json["meta_json"]["tier"], "gold");
        assert_eq!(json["enabled_modules"][0], "projects");
        assert_eq!(json["enabled_modules"][1], "clients");
        assert_eq!(json["extra_col"], "arbitrary");
    }

    #[tokio::test]
    async fn test_row_to_json_handles_empty_and_invalid_json() {
        let db = Builder::new_local(":memory:").build().await.unwrap();
        let conn = db.connect().unwrap();

        conn.execute(
            "CREATE TABLE test_json (
                id INTEGER PRIMARY KEY,
                meta_json TEXT,
                enabled_modules TEXT
            )",
            (),
        )
        .await
        .unwrap();

        conn.execute(
            "INSERT INTO test_json (id, meta_json, enabled_modules) VALUES (1, '', '')",
            (),
        )
        .await
        .unwrap();
        conn.execute(
            "INSERT INTO test_json (id, meta_json, enabled_modules) VALUES (2, 'invalid-json', 'invalid-modules')",
            (),
        )
        .await
        .unwrap();

        let mut rows = conn
            .query("SELECT * FROM test_json ORDER BY id ASC", ())
            .await
            .unwrap();

        let row1 = rows.next().await.unwrap().unwrap();
        let json1 = row_to_json(&row1).unwrap();
        assert_eq!(json1["meta_json"], json!({}));
        assert_eq!(json1["enabled_modules"], json!([]));

        let row2 = rows.next().await.unwrap().unwrap();
        let json2 = row_to_json(&row2).unwrap();
        assert_eq!(json2["meta_json"], json!({}));
        assert_eq!(json2["enabled_modules"], json!([]));
    }
}
