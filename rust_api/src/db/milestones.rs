use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

pub async fn list_by_project(db: &Connection, project_id: i64) -> Result<Vec<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM project_milestones WHERE project_id = ? ORDER BY id")
        .await?;
    let mut rows = stmt.query([LibsqlValue::Integer(project_id)]).await?;
    let mut milestones = Vec::new();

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
            "title".to_string(),
            row.get_value(2)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "billing_percentage".to_string(),
            (*(row.get_value(3)?.as_real().unwrap())).into(),
        );
        map.insert(
            "amount".to_string(),
            (*(row.get_value(4)?.as_real().unwrap())).into(),
        );
        map.insert(
            "status".to_string(),
            row.get_value(5)?.as_text().unwrap().to_string().into(),
        );

        let invoice_id = row.get_value(6)?;
        map.insert(
            "invoice_id".to_string(),
            if invoice_id.is_null() {
                Value::Null
            } else {
                (*invoice_id.as_integer().unwrap()).into()
            },
        );

        map.insert(
            "created_at".to_string(),
            row.get_value(7)?.as_text().unwrap().to_string().into(),
        );

        // Ensure migration columns exist
        if row.column_count() > 8 {
            let amount_minor = row.get_value(8)?;
            map.insert(
                "amount_minor".to_string(),
                if amount_minor.is_null() {
                    Value::Null
                } else {
                    (*amount_minor.as_integer().unwrap()).into()
                },
            );
        }

        if row.column_count() > 9 {
            let meta_json_str = row.get_value(9)?.as_text().unwrap().to_string();
            let meta_json: Value =
                serde_json::from_str(&meta_json_str).unwrap_or(serde_json::json!({}));
            map.insert("meta_json".to_string(), meta_json);
        }

        milestones.push(Value::Object(map));
    }

    Ok(milestones)
}
