use crate::db::row_to_json;
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

pub async fn find_by_id(db: &Connection, org_id: i64) -> Result<Option<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM orgs WHERE id = ? AND status = 'active'")
        .await?;

    let mut rows = stmt.query([LibsqlValue::Integer(org_id)]).await?;

    if let Some(row) = rows.next().await? {
        Ok(Some(row_to_json(&row)?))
    } else {
        Ok(None)
    }
}
