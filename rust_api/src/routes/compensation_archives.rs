use crate::{
    auth::OrgContext,
    db::{emit_event, row_to_json},
    error::AppError,
    state::AppState,
};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde_json::{Value, json};

pub async fn list(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<Value>>, AppError> {
    ctx.require_role(&["owner"])?;
    let conn = state.conn()?;
    ctx.require_module(&conn, "employees").await?;
    let mut rows = conn.query("SELECT c.id, c.effective_from, c.effective_to, e.name AS employee_name FROM employee_compensation c JOIN employees e ON e.org_id = c.org_id AND e.id = c.employee_id WHERE c.org_id = ? AND c.archived_at IS NOT NULL ORDER BY c.archived_at DESC, c.id DESC", [ctx.org_id]).await?;
    let mut result = Vec::new();
    while let Some(row) = rows.next().await? {
        result.push(row_to_json(&row)?);
    }
    Ok(Json(result))
}
async fn set(
    state: AppState,
    ctx: OrgContext,
    id: i64,
    archive: bool,
) -> Result<StatusCode, AppError> {
    ctx.require_role(&["owner", "admin"])?;
    let conn = state.conn()?;
    ctx.require_module(&conn, "employees").await?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut rows = tx
        .query(
            "SELECT archived_at FROM employee_compensation WHERE org_id = ? AND id = ?",
            [ctx.org_id, id],
        )
        .await?;
    let row = rows.next().await?.ok_or(AppError::ResourceNotFound)?;
    let current = row.get::<Option<String>>(0)?.is_some();
    drop(rows);
    if current == archive {
        return Err(AppError::Conflict(
            "Record is already in the requested state.".into(),
        ));
    }
    let sql = if archive {
        "UPDATE employee_compensation SET archived_at = datetime('now'), effective_to = CASE WHEN effective_to IS NULL OR effective_to > date('now') THEN date('now') ELSE effective_to END, updated_at = datetime('now') WHERE org_id = ? AND id = ?"
    } else {
        "UPDATE employee_compensation SET archived_at = NULL, updated_at = datetime('now') WHERE org_id = ? AND id = ?"
    };
    tx.execute(sql, [ctx.org_id, id]).await?;
    emit_event(
        &tx,
        ctx.org_id,
        if archive {
            "employee.compensation_archived"
        } else {
            "employee.compensation_restored"
        },
        "employee_compensation",
        id,
        Some(&json!({})),
        Some(ctx.user_id),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
pub async fn archive(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, id)): Path<(i64, i64)>,
) -> Result<StatusCode, AppError> {
    set(state, ctx, id, true).await
}
pub async fn restore(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org, id)): Path<(i64, i64)>,
) -> Result<StatusCode, AppError> {
    set(state, ctx, id, false).await
}
