use axum::{
    Json,
    extract::{Path, State},
};
use serde_json::Value;

use crate::{
    auth::OrgContext,
    db::documents::DocumentPayload,
    db::workflows::{
        create_milestone_invoice as db_create_milestone_invoice,
        create_project_from_quote as db_create_project_from_quote,
    },
    error::AppError,
    state::AppState,
};

pub async fn quote_to_project(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, quote_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    ctx.require_module(&state.db, "quotes").await?;
    ctx.require_module(&state.db, "projects").await?;
    ctx.require_edit()?;
    let res = db_create_project_from_quote(&state.db, ctx.org_id, ctx.user_id, quote_id).await?;
    Ok(Json(res))
}

pub async fn milestone_invoice(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id, milestone_id)): Path<(i64, i64, i64)>,
    Json(payload): Json<DocumentPayload>,
) -> Result<Json<Value>, AppError> {
    ctx.require_module(&state.db, "projects").await?;
    ctx.require_module(&state.db, "invoices").await?;
    ctx.require_edit()?;
    let res = db_create_milestone_invoice(
        &state.db,
        ctx.org_id,
        ctx.user_id,
        project_id,
        milestone_id,
        payload,
    )
    .await?;
    Ok(Json(res))
}
