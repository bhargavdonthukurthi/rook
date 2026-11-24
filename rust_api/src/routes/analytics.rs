use axum::{
    Json,
    extract::{Query, State},
};
use serde::Deserialize;
use serde_json::Value as JsonValue;

use crate::auth::OrgContext;
use crate::db::analytics;
use crate::error::AppError;
use crate::state::AppState;

pub async fn get_dashboard(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<JsonValue>, AppError> {
    ctx.require_role(&["owner", "admin", "member", "viewer", "cashier"])?;
    ctx.require_modules(&state.db, &["dashboard"]).await?;

    let dash = analytics::dashboard(&state.db, ctx.org_id).await?;
    Ok(Json(dash))
}

#[derive(Debug, Deserialize, Default)]
pub struct EventsQuery {
    pub event_type: Option<String>,
    pub created_by_user_id: Option<i64>,
    pub since: Option<String>,
    pub until: Option<String>,
    pub limit: Option<usize>,
}

pub async fn list_events(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<EventsQuery>,
) -> Result<Json<Vec<JsonValue>>, AppError> {
    ctx.require_role(&["owner", "admin"])?;

    let events = analytics::list_events(
        &state.db,
        ctx.org_id,
        params.event_type.as_deref(),
        params.created_by_user_id,
        params.since.as_deref(),
        params.until.as_deref(),
        params.limit.unwrap_or(200),
    )
    .await?;

    Ok(Json(events))
}
