use crate::db::emit_event;
use crate::error::AppError;
use libsql::{Connection, TransactionBehavior, Value as LibsqlValue};
use serde_json::Value;

#[derive(Clone, Debug)]
pub enum EntityId {
    Integer(i64),
    #[allow(dead_code)]
    Latest(&'static str),
}

pub trait IntoEntityId {
    fn into_entity_id(self) -> Option<EntityId>;
}

impl IntoEntityId for i64 {
    fn into_entity_id(self) -> Option<EntityId> {
        Some(EntityId::Integer(self))
    }
}

impl IntoEntityId for EntityId {
    fn into_entity_id(self) -> Option<EntityId> {
        Some(self)
    }
}

impl IntoEntityId for &'static str {
    fn into_entity_id(self) -> Option<EntityId> {
        Some(EntityId::Latest(self))
    }
}

impl<T: IntoEntityId> IntoEntityId for Option<T> {
    fn into_entity_id(self) -> Option<EntityId> {
        self.and_then(|x| x.into_entity_id())
    }
}

pub trait IntoEntityType {
    fn into_entity_type(self) -> Option<String>;
}

impl IntoEntityType for &str {
    fn into_entity_type(self) -> Option<String> {
        Some(self.to_string())
    }
}

impl IntoEntityType for Option<&str> {
    fn into_entity_type(self) -> Option<String> {
        self.map(|s| s.to_string())
    }
}

pub trait IntoPayload {
    fn into_payload(self) -> Option<Value>;
}

impl IntoPayload for Value {
    fn into_payload(self) -> Option<Value> {
        Some(self)
    }
}

impl IntoPayload for Option<Value> {
    fn into_payload(self) -> Option<Value> {
        self
    }
}

pub struct UnitOfWork<'a> {
    db: &'a Connection,
    org_id: i64,
    user_id: Option<i64>,
    steps: Vec<(String, Vec<LibsqlValue>)>,
    events: Vec<(String, Option<String>, Option<EntityId>, Option<Value>)>,
}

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

    #[allow(dead_code)]
    pub fn with_user(mut self, user_id: i64) -> Self {
        self.user_id = Some(user_id);
        self
    }

    pub fn add(&mut self, sql: impl Into<String>, args: Vec<LibsqlValue>) -> usize {
        let idx = self.steps.len();
        self.steps.push((sql.into(), args));
        idx
    }

    pub fn event(
        &mut self,
        event_type: &str,
        entity_type: impl IntoEntityType,
        entity_id: impl IntoEntityId,
        payload: impl IntoPayload,
    ) {
        self.events.push((
            event_type.to_string(),
            entity_type.into_entity_type(),
            entity_id.into_entity_id(),
            payload.into_payload(),
        ));
    }

    pub async fn commit(self) -> Result<i64, AppError> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .await?;
        let last_id = self.execute(&tx).await?;
        tx.commit().await?;
        Ok(last_id)
    }

    pub(crate) async fn commit_in_transaction(self) -> Result<i64, AppError> {
        let db = self.db;
        self.execute(db).await
    }

    async fn execute(self, db: &Connection) -> Result<i64, AppError> {
        let mut last_id: i64 = 0;

        for (sql, args) in self.steps {
            let stmt = db.prepare(&sql).await?;
            stmt.query(args).await?;
            let id = db.last_insert_rowid();
            if id > 0 {
                last_id = id;
            }
        }

        // Emit events via emit_event inside the same atomic transaction
        for (event_type, entity_type, entity_id_opt, payload) in self.events {
            let resolved_id = match entity_id_opt {
                Some(EntityId::Integer(id)) => id,
                Some(EntityId::Latest(_)) => last_id,
                None => last_id,
            };

            emit_event(
                db,
                self.org_id,
                &event_type,
                entity_type.as_deref().unwrap_or(""),
                resolved_id,
                payload.as_ref(),
                self.user_id,
            )
            .await?;
        }

        Ok(last_id)
    }
}
