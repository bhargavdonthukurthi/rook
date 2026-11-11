use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

pub async fn list_by_document(
    db: &Connection,
    org_id: i64,
    invoice_id: i64,
) -> Result<Vec<Value>, AppError> {
    let stmt = db.prepare("SELECT * FROM invoice_payments WHERE org_id=? AND invoice_id=? ORDER BY payment_date DESC, id DESC").await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(invoice_id),
        ])
        .await?;
    let mut payments = Vec::new();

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
            "invoice_id".to_string(),
            (*(row.get_value(2)?.as_integer().unwrap())).into(),
        );
        map.insert(
            "amount".to_string(),
            (*(row.get_value(3)?.as_real().unwrap())).into(),
        );
        map.insert(
            "payment_date".to_string(),
            row.get_value(4)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "method".to_string(),
            row.get_value(5)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "notes".to_string(),
            row.get_value(6)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "created_at".to_string(),
            row.get_value(7)?.as_text().unwrap().to_string().into(),
        );

        if row.column_count() > 8 {
            let meta_json_str = row.get_value(8)?.as_text().unwrap().to_string();
            let meta_json: Value =
                serde_json::from_str(&meta_json_str).unwrap_or(serde_json::json!({}));
            map.insert("meta_json".to_string(), meta_json);
        }
        if row.column_count() > 9 {
            let amount_minor = row.get_value(9)?;
            map.insert(
                "amount_minor".to_string(),
                if amount_minor.is_null() {
                    Value::Null
                } else {
                    (*amount_minor.as_integer().unwrap()).into()
                },
            );
        }

        payments.push(Value::Object(map));
    }

    Ok(payments)
}

pub async fn find_by_id(
    db: &Connection,
    org_id: i64,
    payment_id: i64,
) -> Result<Option<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM invoice_payments WHERE org_id=? AND id=?")
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(payment_id),
        ])
        .await?;
    if let Some(row) = rows.next().await? {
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
            "invoice_id".to_string(),
            (*(row.get_value(2)?.as_integer().unwrap())).into(),
        );
        map.insert(
            "amount".to_string(),
            (*(row.get_value(3)?.as_real().unwrap())).into(),
        );
        map.insert(
            "payment_date".to_string(),
            row.get_value(4)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "method".to_string(),
            row.get_value(5)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "notes".to_string(),
            row.get_value(6)?.as_text().unwrap().to_string().into(),
        );
        map.insert(
            "created_at".to_string(),
            row.get_value(7)?.as_text().unwrap().to_string().into(),
        );

        if row.column_count() > 8 {
            let meta_json_str = row.get_value(8)?.as_text().unwrap().to_string();
            let meta_json: Value =
                serde_json::from_str(&meta_json_str).unwrap_or(serde_json::json!({}));
            map.insert("meta_json".to_string(), meta_json);
        }
        if row.column_count() > 9 {
            let amount_minor = row.get_value(9)?;
            map.insert(
                "amount_minor".to_string(),
                if amount_minor.is_null() {
                    Value::Null
                } else {
                    (*amount_minor.as_integer().unwrap()).into()
                },
            );
        }
        Ok(Some(Value::Object(map)))
    } else {
        Ok(None)
    }
}

pub async fn save_payment(
    db: &Connection,
    org_id: i64,
    invoice_id: i64,
    payload: crate::routes::payments::PaymentPayload,
    user_id: i64,
) -> Result<Value, AppError> {
    let meta_json_str = serde_json::to_string(&payload.meta_json).unwrap_or("{}".to_string());

    let amount = payload.amount.unwrap_or(0.0);
    let amount_minor: i64 = (amount * 100.0).round() as i64;

    let args = vec![
        LibsqlValue::Integer(org_id),
        LibsqlValue::Integer(invoice_id),
        LibsqlValue::Real(amount),
        LibsqlValue::Text(payload.payment_date.clone()),
        LibsqlValue::Text(
            payload
                .method
                .clone()
                .unwrap_or_else(|| "Bank Transfer".to_string()),
        ),
        LibsqlValue::Text(payload.notes.clone().unwrap_or_default()),
        LibsqlValue::Text(meta_json_str),
        LibsqlValue::Integer(amount_minor),
    ];

    let stmt = db
        .prepare(
            r#"
        INSERT INTO invoice_payments (
            org_id, invoice_id, amount, payment_date, method, notes, meta_json, amount_minor
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
    "#,
        )
        .await?;
    let mut rows = stmt.query(args).await?;

    let final_id;
    if let Some(row) = rows.next().await? {
        final_id = *(row.get_value(0)?.as_integer().unwrap());
    } else {
        return Err(AppError::Internal("Insert failed to return ID".to_string()));
    }

    let uuid = uuid::Uuid::new_v4().to_string();
    let event_stmt = db.prepare("INSERT INTO events (id, org_id, created_by_user_id, event_type, entity_type, entity_id) VALUES (?, ?, ?, ?, ?, ?)").await?;
    event_stmt
        .query([
            LibsqlValue::Text(uuid),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text("invoice.payment_added".to_string()), // Using same domain event mapped in python
            LibsqlValue::Text("invoice_payments".to_string()),
            LibsqlValue::Integer(final_id),
        ])
        .await?;

    let payment = find_by_id(db, org_id, final_id).await?;
    match payment {
        Some(data) => Ok(data),
        None => Err(AppError::Internal(
            "Failed to fetch back saved payment".to_string(),
        )),
    }
}
