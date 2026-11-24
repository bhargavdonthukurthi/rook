use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde_json::Value;

use crate::{
    auth::OrgContext,
    db::expenses::{
        ExpensePayload, delete_expense as db_delete_expense, list_by_project, save_expense,
    },
    error::AppError,
    state::AppState,
};

pub async fn list_expenses(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    ctx.require_any_module(&state.db, &["projects", "expenses"])
        .await?;

    // Verify project belongs to ctx.org_id (matching FastAPI verify_child)
    if crate::db::projects::find_by_id(&state.db, ctx.org_id, project_id)
        .await?
        .is_none()
    {
        return Err(AppError::ResourceNotFound);
    }

    let expenses = list_by_project(&state.db, project_id).await?;
    Ok(Json(expenses))
}

pub async fn create_expense(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id)): Path<(i64, i64)>,
    Json(payload): Json<ExpensePayload>,
) -> Result<Json<Value>, AppError> {
    ctx.require_module(&state.db, "projects").await?;
    ctx.require_edit()?;
    let expense = save_expense(
        &state.db,
        ctx.org_id,
        project_id,
        payload,
        None,
        ctx.user_id,
    )
    .await?;
    Ok(Json(expense))
}

pub async fn update_expense(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id, expense_id)): Path<(i64, i64, i64)>,
    Json(payload): Json<ExpensePayload>,
) -> Result<Json<Value>, AppError> {
    ctx.require_module(&state.db, "projects").await?;
    ctx.require_edit()?;
    let expense = save_expense(
        &state.db,
        ctx.org_id,
        project_id,
        payload,
        Some(expense_id),
        ctx.user_id,
    )
    .await?;
    Ok(Json(expense))
}

pub async fn delete_expense(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, _project_id, expense_id)): Path<(i64, i64, i64)>,
) -> Result<StatusCode, AppError> {
    ctx.require_module(&state.db, "projects").await?;
    ctx.require_manage()?;
    db_delete_expense(&state.db, ctx.org_id, expense_id, ctx.user_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn delete_expense_by_id(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, expense_id)): Path<(i64, i64)>,
) -> Result<StatusCode, AppError> {
    ctx.require_module(&state.db, "projects").await?;
    ctx.require_manage()?;
    db_delete_expense(&state.db, ctx.org_id, expense_id, ctx.user_id).await?;
    Ok(StatusCode::NO_CONTENT)
}
