use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

pub async fn list_by_org(
    db: &Connection,
    org_id: i64,
    client_id: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = "SELECT * FROM projects WHERE org_id = ?".to_string();
    let mut args = vec![LibsqlValue::Integer(org_id)];

    if let Some(cid) = client_id {
        sql.push_str(" AND client_id = ?");
        args.push(LibsqlValue::Integer(cid));
    }

    sql.push_str(" ORDER BY created_at DESC, id DESC");

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(args).await?;
    let mut projects = Vec::new();

    while let Some(row) = rows.next().await? {
        let mut map = serde_json::Map::new();

        map.insert(
            "id".to_string(),
            (*(row.get_value(0)?.as_integer().unwrap())).into(),
        );
        map.insert(
            "org_id".to_string(),
            (*(row.get_value(1)?.as_integer().unwrap())).into(),
        );

        let cid = row.get_value(2)?;
        map.insert(
            "client_id".to_string(),
            if cid.is_null() {
                Value::Null
            } else {
                (*cid.as_integer().unwrap()).into()
            },
        );

        map.insert(
            "name".to_string(),
            row.get_value(3)?.as_text().unwrap().to_string().into(),
        );

        let tagline = row.get_value(4)?;
        map.insert(
            "tagline".to_string(),
            if tagline.is_null() {
                Value::Null
            } else {
                tagline.as_text().unwrap().to_string().into()
            },
        );

        let contract_value = row.get_value(5)?;
        map.insert(
            "contract_value".to_string(),
            if contract_value.is_null() {
                Value::Null
            } else {
                (*contract_value.as_real().unwrap()).into()
            },
        );

        let status = row.get_value(6)?;
        map.insert(
            "status".to_string(),
            if status.is_null() {
                Value::Null
            } else {
                status.as_text().unwrap().to_string().into()
            },
        );

        let start_date = row.get_value(7)?;
        map.insert(
            "start_date".to_string(),
            if start_date.is_null() {
                Value::Null
            } else {
                start_date.as_text().unwrap().to_string().into()
            },
        );

        let end_date = row.get_value(8)?;
        map.insert(
            "end_date".to_string(),
            if end_date.is_null() {
                Value::Null
            } else {
                end_date.as_text().unwrap().to_string().into()
            },
        );

        map.insert(
            "created_at".to_string(),
            row.get_value(9)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "updated_at".to_string(),
            row.get_value(10)?.as_text().unwrap().to_string().into(),
        );

        // Ensure migration 11+ columns exist or fallback safely (meta_json, custom_status, currency, contract_value_minor)
        if row.column_count() > 11 {
            let meta_json_str = row.get_value(11)?.as_text().unwrap().to_string();
            let meta_json: Value =
                serde_json::from_str(&meta_json_str).unwrap_or(serde_json::json!({}));
            map.insert("meta_json".to_string(), meta_json);
        }

        if row.column_count() > 12 {
            let custom_status = row.get_value(12)?;
            map.insert(
                "custom_status".to_string(),
                if custom_status.is_null() {
                    Value::Null
                } else {
                    custom_status.as_text().unwrap().to_string().into()
                },
            );
        }

        if row.column_count() > 13 {
            let currency = row.get_value(13)?;
            map.insert(
                "currency".to_string(),
                if currency.is_null() {
                    Value::Null
                } else {
                    currency.as_text().unwrap().to_string().into()
                },
            );
        }

        if row.column_count() > 14 {
            let contract_value_minor = row.get_value(14)?;
            map.insert(
                "contract_value_minor".to_string(),
                if contract_value_minor.is_null() {
                    Value::Null
                } else {
                    (*contract_value_minor.as_integer().unwrap()).into()
                },
            );
        }

        projects.push(Value::Object(map));
    }

    Ok(projects)
}
