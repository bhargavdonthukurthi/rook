use crate::{auth::OrgContext, db::employee_file_archives, error::AppError, state::AppState};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde_json::Value;

pub async fn list(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, kind)): Path<(i64, String)>,
) -> Result<Json<Vec<Value>>, AppError> {
    ctx.require_role(&["owner"])?;
    let conn = state.conn()?;
    ctx.require_module(&conn, "employees").await?;
    Ok(Json(
        employee_file_archives::list(&conn, ctx.org_id, &kind).await?,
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
    ctx.require_module(&conn, "employees").await?;
    employee_file_archives::set(&conn, ctx.org_id, ctx.user_id, &kind, id, archive).await?;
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
    ctx.require_module(&conn, "employees").await?;
    if kind == "attachments" {
        employee_file_archives::delete_attachment(
            &conn,
            &state.storage,
            ctx.org_id,
            ctx.user_id,
            id,
        )
        .await?;
    } else {
        employee_file_archives::delete(&conn, ctx.org_id, Some(ctx.user_id), &kind, id, None)
            .await?;
    }
    Ok(StatusCode::NO_CONTENT)
}
