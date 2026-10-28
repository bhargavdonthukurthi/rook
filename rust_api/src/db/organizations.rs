use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

pub async fn find_by_id(db: &Connection, org_id: i64) -> Result<Option<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM orgs WHERE id = ? AND status = 'active'")
        .await?;

    // Pass as LibsqlValue explicit array
    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;

    if let Some(row) = rows.next().await? {
        let mut map = serde_json::Map::new();

        // Dereference i64 explicitly before converting to Value
        map.insert(
            "id".to_string(),
            (*row.get_value(0)?.as_integer().unwrap()).into(),
        );
        map.insert(
            "slug".to_string(),
            row.get_value(1)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "name".to_string(),
            row.get_value(2)?.as_text().unwrap().to_string().into(),
        );

        let tagline = row.get_value(3)?;
        map.insert(
            "tagline".to_string(),
            if tagline.is_null() {
                Value::Null
            } else {
                tagline.as_text().unwrap().to_string().into()
            },
        );

        let industry = row.get_value(4)?;
        map.insert(
            "industry".to_string(),
            if industry.is_null() {
                Value::Null
            } else {
                industry.as_text().unwrap().to_string().into()
            },
        );

        let address = row.get_value(5)?;
        map.insert(
            "address".to_string(),
            if address.is_null() {
                Value::Null
            } else {
                address.as_text().unwrap().to_string().into()
            },
        );

        let phone = row.get_value(6)?;
        map.insert(
            "phone".to_string(),
            if phone.is_null() {
                Value::Null
            } else {
                phone.as_text().unwrap().to_string().into()
            },
        );

        let email = row.get_value(7)?;
        map.insert(
            "email".to_string(),
            if email.is_null() {
                Value::Null
            } else {
                email.as_text().unwrap().to_string().into()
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

        let tax_id = row.get_value(9)?;
        map.insert(
            "tax_id".to_string(),
            if tax_id.is_null() {
                Value::Null
            } else {
                tax_id.as_text().unwrap().to_string().into()
            },
        );

        let registration_number = row.get_value(10)?;
        map.insert(
            "registration_number".to_string(),
            if registration_number.is_null() {
                Value::Null
            } else {
                registration_number.as_text().unwrap().to_string().into()
            },
        );

        let founded_year = row.get_value(11)?;
        map.insert(
            "founded_year".to_string(),
            if founded_year.is_null() {
                Value::Null
            } else {
                founded_year.as_text().unwrap().to_string().into()
            },
        );

        let company_size = row.get_value(12)?;
        map.insert(
            "company_size".to_string(),
            if company_size.is_null() {
                Value::Null
            } else {
                company_size.as_text().unwrap().to_string().into()
            },
        );

        let logo_url = row.get_value(13)?;
        map.insert(
            "logo_url".to_string(),
            if logo_url.is_null() {
                Value::Null
            } else {
                logo_url.as_text().unwrap().to_string().into()
            },
        );

        map.insert(
            "bank_details".to_string(),
            row.get_value(14)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "currency".to_string(),
            row.get_value(15)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "status".to_string(),
            row.get_value(16)?.as_text().unwrap().to_string().into(),
        );

        let created_by_user_id = row.get_value(17)?;
        map.insert(
            "created_by_user_id".to_string(),
            if created_by_user_id.is_null() {
                Value::Null
            } else {
                (*created_by_user_id.as_integer().unwrap()).into()
            },
        );

        map.insert(
            "created_at".to_string(),
            row.get_value(18)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "updated_at".to_string(),
            row.get_value(19)?.as_text().unwrap().to_string().into(),
        );

        let meta_json_str = row.get_value(20)?.as_text().unwrap().to_string();
        let meta_json: Value =
            serde_json::from_str(&meta_json_str).unwrap_or(serde_json::json!({}));
        map.insert("meta_json".to_string(), meta_json);

        map.insert(
            "business_type".to_string(),
            row.get_value(21)?.as_text().unwrap().to_string().into(),
        );

        let enabled_modules_str = row.get_value(22)?.as_text().unwrap().to_string();
        let enabled_modules: Value =
            serde_json::from_str(&enabled_modules_str).unwrap_or(serde_json::json!([]));
        map.insert("enabled_modules".to_string(), enabled_modules);

        Ok(Some(Value::Object(map)))
    } else {
        Ok(None)
    }
}
