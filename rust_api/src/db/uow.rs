use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

#[allow(dead_code)]
pub enum EntityId {
    Integer(i64),
    // Representing Python's `Latest("clients")` pattern
    Latest(String),
}

pub type UowEvent = (
    String,
    Option<String>,
    Option<EntityId>,
    Option<Value>,
    bool,
);

pub struct UnitOfWork<'a> {
    db: &'a Connection,
    org_id: i64,
    user_id: Option<i64>,
    steps: Vec<(String, Vec<LibsqlValue>)>,
    events: Vec<UowEvent>,
}

#[allow(dead_code)]
impl<'a> UnitOfWork<'a> {
    pub fn new(db: &'a Connection, org_id: i64) -> Self {
        Self {
            db,
            org_id,
            user_id: None,
            steps: Vec::new(),
            events: Vec::new(),
        }
    }

    pub fn with_user(mut self, user_id: i64) -> Self {
        self.user_id = Some(user_id);
        self
    }

    pub fn add(&mut self, sql: String, args: Vec<LibsqlValue>) {
        self.steps.push((sql, args));
    }

    pub fn event(
        &mut self,
        event_type: &str,
        entity_type: Option<&str>,
        entity_id: Option<EntityId>,
        payload: Option<Value>,
        only_if_last_step_changed: bool,
    ) {
        self.events.push((
            event_type.to_string(),
            entity_type.map(|s| s.to_string()),
            entity_id,
            payload,
            only_if_last_step_changed,
        ));
    }

    pub async fn commit(self) -> Result<(), AppError> {
        let mut last_insert_id: Option<i64> = None;

        for (sql, args) in self.steps {
            let stmt = self.db.prepare(&sql).await?;
            let mut rows = stmt.query(args).await?;
            if let Ok(Some(row)) = rows.next().await
                && let Ok(json) = row_to_json(&row)
                && let Some(id) = json.get("id").and_then(|v| v.as_i64())
            {
                last_insert_id = Some(id);
            }
        }

        // Emit events with SQLite migration 6 schema via emit_event
        for (event_type, entity_type, entity_id_opt, payload, _only_if_changed) in self.events {
            let resolved_id = match entity_id_opt {
                Some(EntityId::Integer(id)) => id,
                Some(EntityId::Latest(_)) => last_insert_id.unwrap_or(0),
                None => last_insert_id.unwrap_or(0),
            };

            emit_event(
                self.db,
                self.org_id,
                &event_type,
                entity_type.as_deref().unwrap_or(""),
                resolved_id,
                payload.as_ref(),
                self.user_id,
            )
            .await?;
        }

        Ok(())
    }
}
