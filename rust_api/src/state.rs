use crate::config::Config;
use crate::storage::ObjectStorage;
use libsql::Connection;
use std::sync::Arc;

#[derive(Clone)]
pub struct AppState {
    pub db: Arc<Connection>,
    // Store config in state so auth middleware has access to JWT secret
    pub config: Arc<Config>,
    pub storage: Arc<ObjectStorage>,
}
