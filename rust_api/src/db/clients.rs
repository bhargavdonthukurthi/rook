use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

pub async fn list_by_org(db: &Connection, org_id: i64) -> Result<Vec<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM clients WHERE org_id = ? ORDER BY created_at DESC, id DESC")
        .await?;
    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;
    let mut clients = Vec::new();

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
        map.insert(
            "name".to_string(),
            row.get_value(2)?.as_text().unwrap().to_string().into(),
        );

        let contact_name = row.get_value(3)?;
        map.insert(
            "contact_name".to_string(),
            if contact_name.is_null() {
                Value::Null
            } else {
                contact_name.as_text().unwrap().to_string().into()
            },
        );

        let email = row.get_value(4)?;
        map.insert(
            "email".to_string(),
            if email.is_null() {
                Value::Null
            } else {
                email.as_text().unwrap().to_string().into()
            },
        );

        let phone = row.get_value(5)?;
        map.insert(
            "phone".to_string(),
            if phone.is_null() {
                Value::Null
            } else {
                phone.as_text().unwrap().to_string().into()
            },
        );

        let address = row.get_value(6)?;
        map.insert(
            "address".to_string(),
            if address.is_null() {
                Value::Null
            } else {
                address.as_text().unwrap().to_string().into()
            },
        );

        let industry = row.get_value(7)?;
        map.insert(
            "industry".to_string(),
            if industry.is_null() {
                Value::Null
            } else {
                industry.as_text().unwrap().to_string().into()
            },
        );

        let website = row.get_value(8)?;
        map.insert(
            "website".to_string(),
            if website.is_null() {
                Value::Null
            } else {
                website.as_text().unwrap().to_string().into()
            },
        );

        let notes = row.get_value(9)?;
        map.insert(
            "notes".to_string(),
            if notes.is_null() {
                Value::Null
            } else {
                notes.as_text().unwrap().to_string().into()
            },
        );

        map.insert(
            "status".to_string(),
            row.get_value(10)?.as_text().unwrap().to_string().into(),
        );

        map.insert(
            "created_at".to_string(),
            row.get_value(11)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "updated_at".to_string(),
            row.get_value(12)?.as_text().unwrap().to_string().into(),
        );

        let meta_json_str = row.get_value(13)?.as_text().unwrap().to_string();
        let meta_json: Value =
            serde_json::from_str(&meta_json_str).unwrap_or(serde_json::json!({}));
        map.insert("meta_json".to_string(), meta_json);

        clients.push(Value::Object(map));
    }

    Ok(clients)
}
