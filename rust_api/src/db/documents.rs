use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

pub async fn list_by_org_and_kind(
    db: &Connection,
    org_id: i64,
    kind: &str,
    client_id: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = "SELECT * FROM documents WHERE org_id = ? AND kind = ?".to_string();
    let mut args = vec![
        LibsqlValue::Integer(org_id),
        LibsqlValue::Text(kind.to_string()),
    ];

    if let Some(cid) = client_id {
        sql.push_str(
            " AND (client_id = ? OR project_id IN (SELECT id FROM projects WHERE client_id = ?))",
        );
        args.push(LibsqlValue::Integer(cid));
        args.push(LibsqlValue::Integer(cid));
    }

    sql.push_str(" ORDER BY created_at DESC, id DESC");

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(args).await?;
    let mut documents = Vec::new();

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

        let pid = row.get_value(3)?;
        map.insert(
            "project_id".to_string(),
            if pid.is_null() {
                Value::Null
            } else {
                (*pid.as_integer().unwrap()).into()
            },
        );

        map.insert(
            "kind".to_string(),
            row.get_value(4)?.as_text().unwrap().to_string().into(),
        );

        let reference = row.get_value(5)?;
        map.insert(
            "reference".to_string(),
            if reference.is_null() {
                Value::Null
            } else {
                reference.as_text().unwrap().to_string().into()
            },
        );

        let recipient = row.get_value(6)?;
        map.insert(
            "recipient".to_string(),
            if recipient.is_null() {
                Value::Null
            } else {
                recipient.as_text().unwrap().to_string().into()
            },
        );

        map.insert(
            "client_email".to_string(),
            row.get_value(7)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "client_address".to_string(),
            row.get_value(8)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "status".to_string(),
            row.get_value(9)?.as_text().unwrap().to_string().into(),
        );

        let issue_date = row.get_value(10)?;
        map.insert(
            "issue_date".to_string(),
            if issue_date.is_null() {
                Value::Null
            } else {
                issue_date.as_text().unwrap().to_string().into()
            },
        );

        let due_date = row.get_value(11)?;
        map.insert(
            "due_date".to_string(),
            if due_date.is_null() {
                Value::Null
            } else {
                due_date.as_text().unwrap().to_string().into()
            },
        );

        map.insert(
            "notes".to_string(),
            row.get_value(12)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "tax_percent".to_string(),
            (*(row.get_value(13)?.as_real().unwrap())).into(),
        );

        let items_json_str = row.get_value(14)?.as_text().unwrap().to_string();
        let items_json: Value =
            serde_json::from_str(&items_json_str).unwrap_or(serde_json::json!([]));
        map.insert("items_json".to_string(), items_json);

        map.insert(
            "total".to_string(),
            (*(row.get_value(15)?.as_real().unwrap())).into(),
        );
        map.insert(
            "balance_due".to_string(),
            (*(row.get_value(16)?.as_real().unwrap())).into(),
        );

        let storage_key = row.get_value(17)?;
        map.insert(
            "storage_key".to_string(),
            if storage_key.is_null() {
                Value::Null
            } else {
                storage_key.as_text().unwrap().to_string().into()
            },
        );

        let created_by_user_id = row.get_value(18)?;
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
            row.get_value(19)?.as_text().unwrap().to_string().into(),
        );

        let updated_at = row.get_value(20)?;
        map.insert(
            "updated_at".to_string(),
            if updated_at.is_null() {
                Value::Null
            } else {
                updated_at.as_text().unwrap().to_string().into()
            },
        );

        map.insert(
            "project".to_string(),
            row.get_value(21)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "payment_terms".to_string(),
            row.get_value(22)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "bank_details".to_string(),
            row.get_value(23)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "pdf_layout".to_string(),
            row.get_value(24)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "retention_percent".to_string(),
            (*(row.get_value(25)?.as_real().unwrap())).into(),
        );
        map.insert(
            "retention_amount".to_string(),
            (*(row.get_value(26)?.as_real().unwrap())).into(),
        );

        let retention_release_date = row.get_value(27)?;
        map.insert(
            "retention_release_date".to_string(),
            if retention_release_date.is_null() {
                Value::Null
            } else {
                retention_release_date.as_text().unwrap().to_string().into()
            },
        );

        map.insert(
            "retention_status".to_string(),
            row.get_value(28)?.as_text().unwrap().to_string().into(),
        );

        // Ensure migration 11+ columns exist
        if row.column_count() > 29 {
            let meta_json_str = row.get_value(29)?.as_text().unwrap().to_string();
            let meta_json: Value =
                serde_json::from_str(&meta_json_str).unwrap_or(serde_json::json!({}));
            map.insert("meta_json".to_string(), meta_json);
        }

        if row.column_count() > 30 {
            let currency = row.get_value(30)?;
            map.insert(
                "currency".to_string(),
                if currency.is_null() {
                    Value::Null
                } else {
                    currency.as_text().unwrap().to_string().into()
                },
            );
        }

        if row.column_count() > 31 {
            let total_minor = row.get_value(31)?;
            map.insert(
                "total_minor".to_string(),
                if total_minor.is_null() {
                    Value::Null
                } else {
                    (*total_minor.as_integer().unwrap()).into()
                },
            );
        }

        if row.column_count() > 32 {
            let balance_due_minor = row.get_value(32)?;
            map.insert(
                "balance_due_minor".to_string(),
                if balance_due_minor.is_null() {
                    Value::Null
                } else {
                    (*balance_due_minor.as_integer().unwrap()).into()
                },
            );
        }

        if row.column_count() > 33 {
            let retention_amount_minor = row.get_value(33)?;
            map.insert(
                "retention_amount_minor".to_string(),
                if retention_amount_minor.is_null() {
                    Value::Null
                } else {
                    (*retention_amount_minor.as_integer().unwrap()).into()
                },
            );
        }

        documents.push(Value::Object(map));
    }

    Ok(documents)
}
