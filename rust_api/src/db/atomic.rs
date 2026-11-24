//! The Rust twin of `backend/app/events.py::UnitOfWork.commit(atomic=True)`: queue the write statements and their events, then run them
//! in ONE transaction. Compared with the FastAPI version:
//!
//! * a step queued with `add_required` that changes no row (a compare-and-set that lost its race) rolls the whole transaction back and
//!   is reported through `Committed::aborted_at`, instead of the later steps being guarded by `changes() > 0` in SQL;
//! * an event queued as `guarded` is written only if the step before it changed a row, like `only_if_last_step_changed`;
//! * the event row has the same columns and values as `events.event_statement`.
//!
//! All Rust connections share one `libsql::Connection` (see `AppState`), so interactive transactions are serialised with a process-wide
//! async lock: two atomic units never interleave their statements on the shared stream. Plain reads from other requests are not
//! blocked (see the risk list in docs/rust-parity-templates-letters.md).

use std::sync::OnceLock;

use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;
use tokio::sync::Mutex;

use crate::{error::AppError, org_context::Actor, pyjson::dumps_compact};

static WRITE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn write_lock() -> &'static Mutex<()> {
    WRITE_LOCK.get_or_init(|| Mutex::new(()))
}

/// Same columns, in the same order, as `events._EVENT_SQL` (twelve bound values; `event_version` is the literal 1).
pub const EVENT_SQL: &str = "INSERT INTO events (org_id, event_type, event_version, entity_type, entity_id, payload_json, actor_type, \
     actor_id, created_by_user_id, idempotency_key, correlation_id, ip_address, user_agent) \
     VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";

/// The entity an event is about.
#[derive(Debug, Clone)]
pub enum EntityRef {
    None,
    Fixed(i64),
    /// The row id produced by the INSERT queued as step `n` (Python's `Latest("table")`).
    InsertedBy(usize),
}

#[derive(Clone)]
struct Step {
    sql: String,
    args: Vec<LibsqlValue>,
    require_change: bool,
}

#[derive(Clone)]
struct QueuedEvent {
    event_type: String,
    entity_type: Option<String>,
    entity: EntityRef,
    payload: Value,
    guarded: bool,
}

#[derive(Clone, Default)]
pub struct AtomicBatch {
    steps: Vec<Step>,
    events: Vec<QueuedEvent>,
}

#[derive(Debug)]
pub struct Committed {
    /// Rows changed by each step that ran.
    pub affected: Vec<u64>,
    /// `last_insert_rowid()` after each step that ran.
    pub last_insert_ids: Vec<i64>,
    /// The `add_required` step that changed nothing; the transaction was rolled back and nothing was written.
    pub aborted_at: Option<usize>,
}

impl AtomicBatch {
    pub fn new() -> Self {
        Self::default()
    }

    /// Queue a statement; returns its step index.
    pub fn add(&mut self, sql: &str, args: Vec<LibsqlValue>) -> usize {
        self.steps.push(Step {
            sql: sql.to_string(),
            args,
            require_change: false,
        });
        self.steps.len() - 1
    }

    /// Queue a statement that must change a row, or the whole unit is rolled back.
    pub fn add_required(&mut self, sql: &str, args: Vec<LibsqlValue>) -> usize {
        self.steps.push(Step {
            sql: sql.to_string(),
            args,
            require_change: true,
        });
        self.steps.len() - 1
    }

    pub fn event(
        &mut self,
        event_type: &str,
        entity_type: Option<&str>,
        entity: EntityRef,
        payload: Value,
        guarded: bool,
    ) {
        self.events.push(QueuedEvent {
            event_type: event_type.to_string(),
            entity_type: entity_type.map(|kind| kind.to_string()),
            entity,
            payload,
            guarded,
        });
    }

    pub fn step_count(&self) -> usize {
        self.steps.len()
    }

    pub async fn commit(
        &self,
        db: &Connection,
        org_id: i64,
        actor: &Actor,
    ) -> Result<Committed, AppError> {
        let _guard = write_lock().lock().await;
        let tx = db.transaction().await?;
        let mut affected: Vec<u64> = Vec::with_capacity(self.steps.len());
        let mut last_insert_ids: Vec<i64> = Vec::with_capacity(self.steps.len());

        for (index, step) in self.steps.iter().enumerate() {
            let changed = match tx.execute(step.sql.as_str(), step.args.clone()).await {
                Ok(changed) => changed,
                Err(err) => {
                    let _ = tx.rollback().await;
                    return Err(AppError::Database(err));
                }
            };
            affected.push(changed);
            last_insert_ids.push(tx.last_insert_rowid());
            if step.require_change && changed == 0 {
                tx.rollback().await?;
                return Ok(Committed {
                    affected,
                    last_insert_ids,
                    aborted_at: Some(index),
                });
            }
        }

        let last_changed = affected.last().copied().unwrap_or(1);
        for event in &self.events {
            if event.guarded && last_changed == 0 {
                continue;
            }
            let args = event_params(event, org_id, actor, &last_insert_ids);
            if let Err(err) = tx.execute(EVENT_SQL, args).await {
                let _ = tx.rollback().await;
                return Err(AppError::Database(err));
            }
        }

        tx.commit().await?;
        Ok(Committed {
            affected,
            last_insert_ids,
            aborted_at: None,
        })
    }
}

fn event_params(
    event: &QueuedEvent,
    org_id: i64,
    actor: &Actor,
    last_insert_ids: &[i64],
) -> Vec<LibsqlValue> {
    let entity_id = match &event.entity {
        EntityRef::None => LibsqlValue::Null,
        EntityRef::Fixed(id) => LibsqlValue::Integer(*id),
        EntityRef::InsertedBy(step) => match last_insert_ids.get(*step) {
            Some(id) => LibsqlValue::Integer(*id),
            None => LibsqlValue::Null,
        },
    };
    let entity_type = match &event.entity_type {
        Some(kind) => LibsqlValue::Text(kind.clone()),
        None => LibsqlValue::Null,
    };
    let correlation_id = match &actor.correlation_id {
        Some(id) => LibsqlValue::Text(id.clone()),
        None => LibsqlValue::Null,
    };
    let user_agent = match &actor.user_agent {
        Some(agent) => LibsqlValue::Text(agent.clone()),
        None => LibsqlValue::Null,
    };
    vec![
        LibsqlValue::Integer(org_id),
        LibsqlValue::Text(event.event_type.clone()),
        entity_type,
        entity_id,
        LibsqlValue::Text(dumps_compact(&event.payload)),
        LibsqlValue::Text("user".to_string()),
        LibsqlValue::Integer(actor.user_id),
        LibsqlValue::Integer(actor.user_id),
        LibsqlValue::Null, // idempotency_key
        correlation_id,
        LibsqlValue::Null, // ip_address (the sidecar is not served with ConnectInfo)
        user_agent,
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn actor() -> Actor {
        Actor {
            user_id: 9,
            role: "admin".to_string(),
            correlation_id: Some("corr-1".to_string()),
            user_agent: None,
        }
    }

    #[test]
    fn the_event_sql_has_one_value_per_bound_argument() {
        // 13 columns, `event_version` is the literal 1, so 12 placeholders.
        assert_eq!(EVENT_SQL.matches('?').count(), 12);
        let event = QueuedEvent {
            event_type: "letter.created".to_string(),
            entity_type: Some("letters".to_string()),
            entity: EntityRef::InsertedBy(0),
            payload: json!({"letter_type": "offer"}),
            guarded: false,
        };
        let args = event_params(&event, 5, &actor(), &[42]);
        assert_eq!(args.len(), 12);
        assert!(matches!(args[0], LibsqlValue::Integer(5)));
        assert!(matches!(args[3], LibsqlValue::Integer(42)));
        assert!(matches!(&args[4], LibsqlValue::Text(text) if text == r#"{"letter_type":"offer"}"#));
        assert!(matches!(args[6], LibsqlValue::Integer(9)));
        assert!(matches!(args[7], LibsqlValue::Integer(9)));
        assert!(matches!(args[10], LibsqlValue::Null));
        assert!(matches!(args[11], LibsqlValue::Null));
    }

    #[test]
    fn entity_references_resolve() {
        let make = |entity: EntityRef| QueuedEvent {
            event_type: "x".to_string(),
            entity_type: None,
            entity,
            payload: json!({}),
            guarded: false,
        };
        assert!(matches!(
            event_params(&make(EntityRef::None), 1, &actor(), &[])[3],
            LibsqlValue::Null
        ));
        assert!(matches!(
            event_params(&make(EntityRef::Fixed(7)), 1, &actor(), &[])[3],
            LibsqlValue::Integer(7)
        ));
        assert!(matches!(
            event_params(&make(EntityRef::InsertedBy(3)), 1, &actor(), &[1])[3],
            LibsqlValue::Null
        ));
    }

    #[test]
    fn steps_are_numbered_in_queue_order() {
        let mut batch = AtomicBatch::new();
        assert_eq!(batch.add("DELETE FROM a", vec![]), 0);
        assert_eq!(batch.add_required("UPDATE a SET x = 1", vec![]), 1);
        assert_eq!(batch.step_count(), 2);
        assert!(!batch.steps[0].require_change);
        assert!(batch.steps[1].require_change);
    }
}
