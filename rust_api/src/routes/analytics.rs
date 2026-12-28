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

#[derive(Debug, Deserialize, Default)]
pub struct DashboardQuery {
    pub scope: Option<String>,
}

pub async fn get_dashboard(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(params): Query<DashboardQuery>,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_modules(&conn, &["dashboard"]).await?;

    let scope = params
        .scope
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("report");
    let dash = match scope {
        "operational" => analytics::dashboard_operational(&conn, ctx.org_id).await?,
        "report" => analytics::dashboard(&conn, ctx.org_id).await?,
        other => {
            return Err(AppError::UnprocessableEntity(format!(
                "Invalid dashboard scope '{other}'. Expected 'operational' or 'report'."
            )));
        }
    };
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
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;

    let events = analytics::list_events(
        &conn,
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
