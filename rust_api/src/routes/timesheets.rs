use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    auth::OrgContext,
    db::timesheets::{
        approve_timesheets, client_sign_timesheets, delete_timesheet, get_timesheet,
        get_timesheets_summary, import_timesheets, list_timesheets_paginated, lock_timesheets,
        reject_timesheets, save_timesheet, save_timesheet_week, submit_timesheets,
        waive_timesheet_signatures,
    },
    error::AppError,
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct TimesheetFilterQuery {
    pub employee_id: Option<i64>,
    pub project_id: Option<i64>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub status: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct TimesheetsSummaryQuery {
    pub employee_id: Option<i64>,
    pub project_id: Option<i64>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub status: Option<String>,
    pub history: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct TimesheetStatusPayload {
    pub status: String,
    pub timesheet_ids: Vec<i64>,
    pub rejection_reason: Option<String>,
}

pub async fn list_timesheets_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<TimesheetFilterQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_timesheets(&conn).await?;
    let is_admin = matches!(ctx.role.as_str(), "owner" | "admin");
    let rows = list_timesheets_paginated(
        &conn,
        ctx.org_id,
        query.employee_id,
        query.project_id,
        query.start_date.as_deref(),
        query.end_date.as_deref(),
        query.status.as_deref(),
        is_admin,
        query.limit,
        query.offset,
    )
    .await?;
    Ok(Json(rows))
}

pub async fn create_timesheet_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    ctx.require_timesheets(&conn).await?;
    let is_admin = matches!(ctx.role.as_str(), "owner" | "admin");
    let res = save_timesheet(&conn, ctx.org_id, ctx.user_id, &payload, None, is_admin).await?;
    Ok(Json(res))
}

pub async fn get_timesheets_summary_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<TimesheetsSummaryQuery>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_timesheets(&conn).await?;
    let is_admin = matches!(ctx.role.as_str(), "owner" | "admin");
    let res = get_timesheets_summary(
        &conn,
        ctx.org_id,
        query.employee_id,
        query.project_id,
        query.start_date.as_deref(),
        query.end_date.as_deref(),
        query.status.as_deref(),
        query.history.as_deref(),
        is_admin,
    )
    .await?;
    Ok(Json(res))
}

pub async fn get_timesheet_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, timesheet_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_timesheets(&conn).await?;
    let is_admin = matches!(ctx.role.as_str(), "owner" | "admin");
    let res = get_timesheet(&conn, ctx.org_id, timesheet_id, is_admin).await?;
    Ok(Json(res))
}

pub async fn update_timesheet_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, timesheet_id)): Path<(i64, i64)>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    ctx.require_timesheets(&conn).await?;
    let is_admin = matches!(ctx.role.as_str(), "owner" | "admin");
    let res = save_timesheet(
        &conn,
        ctx.org_id,
        ctx.user_id,
        &payload,
        Some(timesheet_id),
        is_admin,
    )
    .await?;
    Ok(Json(res))
}

pub async fn delete_timesheet_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, timesheet_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    ctx.require_timesheets(&conn).await?;
    let is_admin = matches!(ctx.role.as_str(), "owner" | "admin");
    delete_timesheet(&conn, ctx.org_id, ctx.user_id, timesheet_id, is_admin).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn list_archived_timesheets_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<ArchivedTimesheetQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    ctx.require_role(&["owner"])?;
    let conn = state.conn()?;
    ctx.require_timesheets(&conn).await?;
    Ok(Json(
        crate::db::timesheets::list_archived_timesheets(
            &conn,
            ctx.org_id,
            query.q.as_deref(),
            query.limit,
            query.offset,
        )
        .await?,
    ))
}

#[derive(Debug, Deserialize, Default)]
pub struct ArchivedTimesheetQuery {
    q: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

pub async fn archive_timesheet_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, timesheet_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    ctx.require_role(&["owner", "admin", "member"])?;
    let conn = state.conn()?;
    ctx.require_timesheets(&conn).await?;
    let is_admin = matches!(ctx.role.as_str(), "owner" | "admin");
    Ok(Json(
        crate::db::timesheets::set_timesheet_archived(
            &conn,
            ctx.org_id,
            ctx.user_id,
            timesheet_id,
            true,
            is_admin,
        )
        .await?,
    ))
}

pub async fn restore_timesheet_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, timesheet_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    ctx.require_role(&["owner", "admin"])?;
    let conn = state.conn()?;
    ctx.require_timesheets(&conn).await?;
    Ok(Json(
        crate::db::timesheets::set_timesheet_archived(
            &conn,
            ctx.org_id,
            ctx.user_id,
            timesheet_id,
            false,
            true,
        )
        .await?,
    ))
}

pub async fn update_timesheet_status_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<TimesheetStatusPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    ctx.require_timesheets(&conn).await?;
    let is_admin = matches!(ctx.role.as_str(), "owner" | "admin");

    let count = match payload.status.as_str() {
        "SUBMITTED" => {
            submit_timesheets(&conn, ctx.org_id, ctx.user_id, &payload.timesheet_ids).await?
        }
        "APPROVED" => {
            if !is_admin {
                return Err(AppError::CustomForbidden(
                    "Only administrators can approve timesheets".to_string(),
                ));
            }
            approve_timesheets(&conn, ctx.org_id, ctx.user_id, &payload.timesheet_ids).await?
        }
        "REJECTED" => {
            if !is_admin {
                return Err(AppError::CustomForbidden(
                    "Only administrators can reject timesheets".to_string(),
                ));
            }
            let reason = payload.rejection_reason.as_deref().unwrap_or("");
            reject_timesheets(
                &conn,
                ctx.org_id,
                ctx.user_id,
                &payload.timesheet_ids,
                reason,
            )
            .await?
        }
        "LOCKED" => {
            if !is_admin {
                return Err(AppError::CustomForbidden(
                    "Only administrators can lock timesheets".to_string(),
                ));
            }
            lock_timesheets(&conn, ctx.org_id, ctx.user_id, &payload.timesheet_ids).await?
        }
        _ => {
            return Err(AppError::BadRequest(format!(
                "Unsupported status transition to {}",
                payload.status
            )));
        }
    };

    Ok(Json(json!({
        "updated": count,
        "status": payload.status,
    })))
}

pub async fn preview_timesheet_week_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    ctx.require_timesheets(&conn).await?;
    let res = crate::db::timesheets::preview_timesheet_week(&conn, ctx.org_id, &payload).await?;
    Ok(Json(res))
}

pub async fn save_timesheet_week_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    ctx.require_timesheets(&conn).await?;
    let is_admin = matches!(ctx.role.as_str(), "owner" | "admin");
    let res = save_timesheet_week(&conn, ctx.org_id, ctx.user_id, &payload, is_admin).await?;
    Ok(Json(res))
}

pub async fn import_timesheets_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    ctx.require_timesheets(&conn).await?;
    let is_admin = matches!(ctx.role.as_str(), "owner" | "admin");
    let res = import_timesheets(&conn, ctx.org_id, ctx.user_id, &payload, is_admin).await?;
    Ok(Json(res))
}

#[derive(Debug, Deserialize)]
pub struct ClientSignTimesheetsPayload {
    pub timesheet_ids: Vec<i64>,
    pub client_signed_by: String,
    #[serde(default)]
    pub attachment_id: Option<i64>,
    #[serde(default)]
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct WaiveSignaturePayload {
    pub timesheet_ids: Vec<i64>,
    pub reason: String,
}

pub async fn client_sign_timesheets_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<ClientSignTimesheetsPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_edit()?;
    ctx.require_timesheets(&conn).await?;
    let res = client_sign_timesheets(
        &conn,
        ctx.org_id,
        ctx.user_id,
        &payload.timesheet_ids,
        &payload.client_signed_by,
        payload.attachment_id,
        payload.notes.as_deref(),
    )
    .await?;
    Ok(Json(res))
}

pub async fn waive_timesheet_signatures_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<WaiveSignaturePayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_manage()?;
    ctx.require_timesheets(&conn).await?;
    let res = waive_timesheet_signatures(
        &conn,
        ctx.org_id,
        ctx.user_id,
        &payload.timesheet_ids,
        &payload.reason,
    )
    .await?;
    Ok(Json(res))
}
