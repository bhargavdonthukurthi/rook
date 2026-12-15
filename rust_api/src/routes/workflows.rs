use axum::{
    Json,
    extract::{Path, State},
};
use serde_json::Value;

use crate::{
    auth::OrgContext,
    db::documents::DocumentPayload,
    db::workflows::{
        QuoteToProjectPayload, create_milestone_invoice as db_create_milestone_invoice,
        create_project_from_quote as db_create_project_from_quote,
    },
    error::AppError,
    state::AppState,
};

pub async fn quote_to_project(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, quote_id)): Path<(i64, i64)>,
    body: Option<Json<QuoteToProjectPayload>>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_module(&conn, "quotes").await?;
    ctx.require_module(&conn, "projects").await?;
    ctx.require_edit()?;
    let payload = body.map(|Json(p)| p).unwrap_or_default();
    let res =
        db_create_project_from_quote(&conn, ctx.org_id, ctx.user_id, quote_id, payload).await?;
    Ok(Json(res))
}

pub async fn milestone_invoice(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, project_id, milestone_id)): Path<(i64, i64, i64)>,
    Json(payload): Json<DocumentPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_progressive_billing(&conn).await?;
    ctx.require_edit()?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let res = db_create_milestone_invoice(
        &tx,
        ctx.org_id,
        ctx.user_id,
        project_id,
        milestone_id,
        payload,
    )
    .await?;
    tx.commit().await?;
    Ok(Json(res))
}
