use libsql::{Connection, Value as LibsqlValue, Builder};
use serde_json::Value;
use crate::error::AppError;

pub enum EntityId {
    Integer(i64),
    // Representing Python's `Latest("clients")` pattern
    Latest(String),
}

pub struct UnitOfWork<'a> {
    db: &'a Connection,
    org_id: i64,
    steps: Vec<(String, Vec<LibsqlValue>)>,
    events: Vec<(String, Option<String>, Option<EntityId>, Option<Value>, bool)>,
}

impl<'a> UnitOfWork<'a> {
    pub fn new(db: &'a Connection, org_id: i64) -> Self {
        Self {
            db,
            org_id,
            steps: Vec::new(),
            events: Vec::new(),
        }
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
        // Since we are using libSQL, we should ideally use Batch Execution.
        // For Phase 3 migrating a single mutating endpoint, we will execute them sequentially
        // as a simplistic transaction replacement (if local dev), or sequentially.

        let mut last_insert_id = None;
        let mut last_changes = 0;

        for (sql, args) in self.steps {
            let mut stmt = self.db.prepare(&sql).await?;
            let res = stmt.query(args).await?;
            // Unfortunately libsql API in Rust doesn't currently easily return `last_insert_rowid()`
            // from the statement directly, but we can query it if needed or assume we're doing a RETURNING block.
            // For now, let's keep it simple.
        }

        // We would map and insert events here.

        Ok(())
    }
}
