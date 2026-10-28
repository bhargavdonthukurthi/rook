use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

pub async fn list_by_project(db: &Connection, project_id: i64) -> Result<Vec<Value>, AppError> {
    let stmt = db.prepare("SELECT * FROM project_expenses WHERE project_id = ? ORDER BY date_logged DESC, id DESC").await?;
    let mut rows = stmt.query([LibsqlValue::Integer(project_id)]).await?;
    let mut expenses = Vec::new();

    while let Some(row) = rows.next().await? {
        let mut map = serde_json::Map::new();

        map.insert(
            "id".to_string(),
            (*(row.get_value(0)?.as_integer().unwrap())).into(),
        );
        map.insert(
            "project_id".to_string(),
            (*(row.get_value(1)?.as_integer().unwrap())).into(),
        );
        map.insert(
            "type".to_string(),
            row.get_value(2)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "description".to_string(),
            row.get_value(3)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "amount".to_string(),
            (*(row.get_value(4)?.as_real().unwrap())).into(),
        );
        map.insert(
            "date_logged".to_string(),
            row.get_value(5)?.as_text().unwrap().to_string().into(),
        );

        // Ensure migration columns exist
        if row.column_count() > 6 {
            let amount_minor = row.get_value(6)?;
            map.insert(
                "amount_minor".to_string(),
                if amount_minor.is_null() {
                    Value::Null
                } else {
                    (*amount_minor.as_integer().unwrap()).into()
                },
            );
        }

        if row.column_count() > 7 {
            let meta_json_str = row.get_value(7)?.as_text().unwrap().to_string();
            let meta_json: Value =
                serde_json::from_str(&meta_json_str).unwrap_or(serde_json::json!({}));
            map.insert("meta_json".to_string(), meta_json);
        }

        expenses.push(Value::Object(map));
    }

    Ok(expenses)
}
