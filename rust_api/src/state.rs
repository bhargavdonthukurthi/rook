use libsql::Connection;
use std::sync::Arc;

#[derive(Clone)]
pub struct AppState {
    // Why Arc<Connection>? libsql::Connection is cheap to clone but shares the underlying sqlite handle.
    // However, when passing it through axum State, Arc makes it explicit and thread-safe.
    pub db: Arc<Connection>,
}
