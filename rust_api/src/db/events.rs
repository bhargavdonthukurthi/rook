use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value as JsonValue;

/// Emits a domain event to the `events` table adhering to SQLite migration 6 schema:
/// `id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, event_type TEXT NOT NULL,
///  entity_type TEXT, entity_id INTEGER, payload_json TEXT NOT NULL DEFAULT '{}',
///  created_by_user_id INTEGER, ...`
///
/// NOTE:
/// - Never passes UUID text into `id` (SQLite handles auto-increment integer ID).
/// - Always writes to `payload_json`.
pub async fn emit_event(
    db: &Connection,
    org_id: i64,
    event_type: &str,
    entity_type: &str,
    entity_id: i64,
    payload_json: Option<&JsonValue>,
    created_by_user_id: Option<i64>,
) -> Result<(), AppError> {
    emit_event_full(
        db,
        Some(org_id),
        event_type,
        Some(entity_type),
        Some(entity_id),
        payload_json,
        created_by_user_id,
    )
    .await
}

pub async fn emit_event_full(
    db: &Connection,
    org_id: Option<i64>,
    event_type: &str,
    entity_type: Option<&str>,
    entity_id: Option<i64>,
    payload_json: Option<&JsonValue>,
    created_by_user_id: Option<i64>,
) -> Result<(), AppError> {
    let payload_str = match payload_json {
        Some(v) => serde_json::to_string(v).unwrap_or_else(|_| "{}".to_string()),
        None => "{}".to_string(),
    };

    let org_id_val = match org_id {
        Some(oid) => LibsqlValue::Integer(oid),
        None => LibsqlValue::Null,
    };

    let entity_type_val = match entity_type {
        Some(et) => LibsqlValue::Text(et.to_string()),
        None => LibsqlValue::Null,
    };

    let entity_id_val = match entity_id {
        Some(eid) => LibsqlValue::Integer(eid),
        None => LibsqlValue::Null,
    };

    let user_id_val = match created_by_user_id {
        Some(uid) => LibsqlValue::Integer(uid),
        None => LibsqlValue::Null,
    };

    let stmt = db
        .prepare(
            "INSERT INTO events (org_id, event_type, entity_type, entity_id, payload_json, created_by_user_id) \
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .await?;

    stmt.query([
        org_id_val,
        LibsqlValue::Text(event_type.to_string()),
        entity_type_val,
        entity_id_val,
        LibsqlValue::Text(payload_str),
        user_id_val,
    ])
    .await?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use libsql::Builder;
    use serde_json::json;

    #[tokio::test]
    async fn test_emit_event_schema_conformance() {
        let db = Builder::new_local(":memory:").build().await.unwrap();
        let conn = db.connect().unwrap();

        // Exact migration 6 schema
        conn.execute(
            "CREATE TABLE events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                org_id INTEGER,
                event_type TEXT NOT NULL,
                entity_type TEXT,
                entity_id INTEGER,
                payload_json TEXT NOT NULL DEFAULT '{}',
                created_by_user_id INTEGER,
                ip_address TEXT,
                user_agent TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )",
            (),
        )
        .await
        .unwrap();

        let payload = json!({"action": "create", "details": "test"});
        emit_event(
            &conn,
            1,
            "test.created",
            "test_entity",
            100,
            Some(&payload),
            Some(42),
        )
        .await
        .unwrap();

        let mut rows = conn
            .query("SELECT id, org_id, event_type, entity_type, entity_id, payload_json, created_by_user_id FROM events", ())
            .await
            .unwrap();

        let row = rows.next().await.unwrap().unwrap();
        let id_val = row.get_value(0).unwrap();
        let org_id_val = row.get_value(1).unwrap();
        let event_type_val = row.get_value(2).unwrap();
        let entity_type_val = row.get_value(3).unwrap();
        let entity_id_val = row.get_value(4).unwrap();
        let payload_json_val = row.get_value(5).unwrap();
        let user_id_val = row.get_value(6).unwrap();

        assert_eq!(id_val.as_integer(), Some(&1));
        assert_eq!(org_id_val.as_integer(), Some(&1));
        assert_eq!(
            event_type_val.as_text().map(|s| s.as_str()),
            Some("test.created")
        );
        assert_eq!(
            entity_type_val.as_text().map(|s| s.as_str()),
            Some("test_entity")
        );
        assert_eq!(entity_id_val.as_integer(), Some(&100));
        assert_eq!(
            payload_json_val.as_text().map(|s| s.as_str()),
            Some("{\"action\":\"create\",\"details\":\"test\"}")
        );
        assert_eq!(user_id_val.as_integer(), Some(&42));
    }
}
