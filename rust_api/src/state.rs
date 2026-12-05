use crate::config::Config;
use crate::storage::ObjectStorage;
use libsql::{Connection, Database};
use serde::Serialize;
use std::sync::Arc;
use tokio::sync::broadcast;

#[derive(Debug, Clone, Serialize)]
pub struct DocumentImportEvent {
    pub org_id: i64,
    pub job_id: String,
    pub status: String,
    pub document_kind: String,
    pub source_name: String,
    pub error_message: Option<String>,
    pub committed_document_id: Option<i64>,
}

#[derive(Clone)]
pub struct AppState {
    pub db: Arc<Database>,
    // Store config in state so auth middleware has access to JWT secret
    pub config: Arc<Config>,
    pub storage: Arc<ObjectStorage>,
    pub import_events: broadcast::Sender<DocumentImportEvent>,
}

impl AppState {
    pub fn new(db: Arc<Database>, config: Arc<Config>, storage: Arc<ObjectStorage>) -> Self {
        Self {
            db,
            config,
            storage,
            import_events: Self::new_import_events_channel(),
        }
    }

    pub fn new_import_events_channel() -> broadcast::Sender<DocumentImportEvent> {
        let (tx, _) = broadcast::channel(256);
        tx
    }

    pub fn emit_import_event(&self, event: DocumentImportEvent) {
        let _ = self.import_events.send(event);
    }
    pub fn conn(&self) -> Result<Connection, libsql::Error> {
        let conn = self.db.connect()?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        Ok(conn)
    }

    pub async fn query(
        &self,
        stmt: &str,
        params: impl libsql::params::IntoParams,
    ) -> Result<libsql::Rows, libsql::Error> {
        let conn = self.conn()?;
        conn.query(stmt, params).await
    }

    pub async fn execute(
        &self,
        stmt: &str,
        params: impl libsql::params::IntoParams,
    ) -> Result<u64, libsql::Error> {
        let conn = self.conn()?;
        conn.execute(stmt, params).await
    }
}
