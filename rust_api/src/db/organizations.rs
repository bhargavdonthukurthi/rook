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

pub async fn save_organization(
    db: &Connection,
    org_id: Option<i64>,
    payload: crate::routes::organizations::OrganizationPayload,
    user_id: i64,
) -> Result<Value, AppError> {
    let meta_json_str = serde_json::to_string(&payload.meta_json).unwrap_or("{}".to_string());
    let enabled_modules_str =
        serde_json::to_string(&payload.enabled_modules).unwrap_or("[]".to_string());

    let mut args = vec![
        LibsqlValue::Text(payload.name.clone()),
        LibsqlValue::Text(payload.tagline.unwrap_or_default()),
        LibsqlValue::Text(payload.industry.unwrap_or_default()),
        LibsqlValue::Text(payload.address.unwrap_or_default()),
        LibsqlValue::Text(payload.phone.unwrap_or_default()),
        LibsqlValue::Text(payload.email.unwrap_or_default()),
        LibsqlValue::Text(payload.website.unwrap_or_default()),
        LibsqlValue::Text(payload.tax_id.unwrap_or_default()),
        LibsqlValue::Text(payload.registration_number.unwrap_or_default()),
        LibsqlValue::Text(payload.founded_year.unwrap_or_default()),
        LibsqlValue::Text(payload.company_size.unwrap_or_default()),
        LibsqlValue::Text(payload.logo_url.unwrap_or_default()),
        LibsqlValue::Text(payload.bank_details.unwrap_or_default()),
        LibsqlValue::Text(payload.currency.unwrap_or_else(|| "₹".to_string())),
        LibsqlValue::Text(payload.status.unwrap_or_else(|| "active".to_string())),
        LibsqlValue::Text(meta_json_str),
        LibsqlValue::Text(
            payload
                .business_type
                .unwrap_or_else(|| "custom".to_string()),
        ),
        LibsqlValue::Text(enabled_modules_str),
    ];

    let final_id;

    if let Some(id) = org_id {
        args.push(LibsqlValue::Integer(id));
        let stmt = db.prepare(r#"
            UPDATE orgs SET
                name=?, tagline=?, industry=?, address=?, phone=?, email=?, website=?, tax_id=?,
                registration_number=?, founded_year=?, company_size=?, logo_url=?, bank_details=?,
                currency=?, status=?, meta_json=?, business_type=?, enabled_modules=?, updated_at=datetime('now')
            WHERE id=? RETURNING id
        "#).await?;
        stmt.query(args).await?;
        final_id = id;

        let uuid = uuid::Uuid::new_v4().to_string();
        db.prepare("INSERT INTO events (id, org_id, created_by_user_id, event_type, entity_type, entity_id) VALUES (?, ?, ?, ?, ?, ?)")
            .await?.query([
                LibsqlValue::Text(uuid),
                LibsqlValue::Integer(id),
                LibsqlValue::Integer(user_id),
                LibsqlValue::Text("org.updated".to_string()),
                LibsqlValue::Text("orgs".to_string()),
                LibsqlValue::Integer(id),
            ]).await?;
    } else {
        // We need a slug for inserting
        let slug = payload.name.to_lowercase().replace(" ", "-");

        let mut insert_args = vec![LibsqlValue::Text(slug), LibsqlValue::Integer(user_id)];
        insert_args.extend(args);

        let stmt = db.prepare(r#"
            INSERT INTO orgs (
                slug, created_by_user_id, name, tagline, industry, address, phone, email, website, tax_id,
                registration_number, founded_year, company_size, logo_url, bank_details, currency, status,
                meta_json, business_type, enabled_modules
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            RETURNING id
        "#).await?;
        let mut rows = stmt.query(insert_args).await?;

        if let Some(row) = rows.next().await? {
            final_id = *(row.get_value(0)?.as_integer().unwrap());
        } else {
            return Err(AppError::Internal("Insert failed to return ID".to_string()));
        }

        // Ensure user is made owner in memberships
        db.prepare("INSERT INTO memberships (org_id, user_id, role, status) VALUES (?, ?, 'owner', 'active')")
            .await?.query([LibsqlValue::Integer(final_id), LibsqlValue::Integer(user_id)]).await?;

        let uuid = uuid::Uuid::new_v4().to_string();
        db.prepare("INSERT INTO events (id, org_id, created_by_user_id, event_type, entity_type, entity_id) VALUES (?, ?, ?, ?, ?, ?)")
            .await?.query([
                LibsqlValue::Text(uuid),
                LibsqlValue::Integer(final_id),
                LibsqlValue::Integer(user_id),
                LibsqlValue::Text("org.created".to_string()),
                LibsqlValue::Text("orgs".to_string()),
                LibsqlValue::Integer(final_id),
            ]).await?;
    }

    let org = find_by_id(db, final_id).await?;
    match org {
        Some(data) => Ok(data),
        None => Err(AppError::Internal(
            "Failed to fetch back saved org".to_string(),
        )),
    }
}
