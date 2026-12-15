use crate::{auth::OrgContext, db::contract_archives, error::AppError, state::AppState};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use serde_json::Value;

pub async fn list(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, kind)): Path<(i64, String)>,
    Query(query): Query<crate::db::references::ArchiveQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    ctx.require_role(&["owner"])?;
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    Ok(Json(
        contract_archives::list(&conn, ctx.org_id, &kind, query).await?,
    ))
}
async fn set(
    state: AppState,
    ctx: OrgContext,
    kind: String,
    id: i64,
    archive: bool,
) -> Result<StatusCode, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    contract_archives::set(&conn, ctx.org_id, ctx.user_id, &kind, id, archive).await?;
    Ok(StatusCode::NO_CONTENT)
}
pub async fn archive(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, kind, id)): Path<(i64, String, i64)>,
) -> Result<StatusCode, AppError> {
    set(state, ctx, kind, id, true).await
}
pub async fn restore(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, kind, id)): Path<(i64, String, i64)>,
) -> Result<StatusCode, AppError> {
    set(state, ctx, kind, id, false).await
}
pub async fn delete(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, kind, id)): Path<(i64, String, i64)>,
) -> Result<StatusCode, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    ctx.require_module(&conn, "projects").await?;
    contract_archives::delete(&conn, ctx.org_id, ctx.user_id, &kind, id).await?;
    Ok(StatusCode::NO_CONTENT)
}
