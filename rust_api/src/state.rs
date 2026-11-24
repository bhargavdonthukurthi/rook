use crate::config::Config;
use crate::storage::ObjectStorage;
use libsql::{Connection, Database};
use std::sync::Arc;

#[derive(Clone)]
pub struct AppState {
    pub db: Arc<Database>,
    // Store config in state so auth middleware has access to JWT secret
    pub config: Arc<Config>,
    pub storage: Arc<ObjectStorage>,
}

impl AppState {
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
