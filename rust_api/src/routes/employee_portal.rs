//! Worker self-service routes.
//!
//! * Managers invite a worker to create a login (`/employees/{id}/invite`).
//! * The invite link is opened without a session (`/auth/invites/{token}`), which is why those two routes sit
//!   outside the org-scoped tree and are listed as exempt in the tenancy matrix.
//! * A signed-in worker (role `employee`) reaches only the `/me/...` routes below, and only their own record:
//!   the worker id always comes from `employees.user_id`, never from the request.

use axum::{
    Json,
    extract::{Path, Query, State},
};
use chrono::{Datelike, Duration, NaiveDate};
use libsql::Value as LibsqlValue;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    auth::OrgContext,
    db::{
        employee_portal::{
            accept_invite, create_invite, direct_reports, invite_status, linked_employee,
            preview_invite, revoke_invite, team_approval_enabled,
        },
        row::row_to_json,
        timesheets::{
            approve_timesheets, list_timesheets_paginated, reject_timesheets, save_timesheet_week,
            submit_timesheets,
        },
        verify_child,
    },
    error::AppError,
    state::AppState,
};

/// Roles that may keep their own timesheet. Viewers and cashiers are read-only or counter-only.
const SELF_SERVICE_ROLES: [&str; 4] = ["owner", "admin", "member", "employee"];
/// A worker can open the current and the previous week only.
const MAX_RANGE_DAYS: i64 = 42;
/// Fields a worker may set on their own entry. Rates, contract links and metadata stay with managers.
const ENTRY_FIELDS: [&str; 10] = [
    "id",
    "row_index",
    "notes",
    "work_date",
    "project_id",
    "start_time",
    "end_time",
    "total_hours",
    "regular_hours",
    "overtime_hours",
];
/// Carried over from the stored row when a worker edits an entry they cannot set these on.
const PRESERVED_FIELDS: [&str; 6] = [
    "contract_id",
    "is_billable",
    "billing_category",
    "location",
    "break_minutes",
    "meta_json",
];
const RATE_FIELDS: [&str; 2] = ["cost_rate_minor", "billing_rate_minor"];

#[derive(Debug, Deserialize)]
pub struct InvitePayload {
    pub email: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AcceptPayload {
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct MyRangeQuery {
    pub start_date: String,
    pub end_date: String,
}

#[derive(Debug, Deserialize)]
pub struct MySubmitPayload {
    pub week_start: String,
}

pub async fn invite_employee_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
    Json(payload): Json<InvitePayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_manage()?;
    ctx.require_module(&conn, "employees").await?;
    let invite = create_invite(
        &conn,
        ctx.org_id,
        employee_id,
        ctx.user_id,
        payload.email.as_deref(),
    )
    .await?;
    Ok(Json(invite))
}

pub async fn employee_invite_status_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_manage()?;
    ctx.require_module(&conn, "employees").await?;
    Ok(Json(invite_status(&conn, ctx.org_id, employee_id).await?))
}

pub async fn revoke_employee_invite_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_manage()?;
    ctx.require_module(&conn, "employees").await?;
    Ok(Json(
        revoke_invite(&conn, ctx.org_id, employee_id, ctx.user_id).await?,
    ))
}

pub async fn preview_invite_handler(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    Ok(Json(preview_invite(&conn, &token).await?))
}

pub async fn accept_invite_handler(
    State(state): State<AppState>,
    Path(token): Path<String>,
    Json(payload): Json<AcceptPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    Ok(Json(accept_invite(&conn, &token, &payload.password).await?))
}

/// The caller's own worker record; every `/me` route starts here.
async fn my_employee(
    state: &AppState,
    ctx: &OrgContext,
) -> Result<(libsql::Connection, Value), AppError> {
    ctx.require_role(&SELF_SERVICE_ROLES)?;
    let conn = state.conn()?;
    ctx.require_timesheets(&conn).await?;
    let employee = linked_employee(&conn, ctx.org_id, ctx.user_id)
        .await?
        .ok_or_else(|| {
            AppError::CustomNotFound(
                "Your login is not linked to a worker record. Ask your manager.".to_string(),
            )
        })?;
    Ok((conn, employee))
}

fn employee_id_of(employee: &Value) -> i64 {
    employee.get("id").and_then(|v| v.as_i64()).unwrap_or(0)
}

fn parse_date(value: &str, what: &str) -> Result<NaiveDate, AppError> {
    NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .map_err(|_| AppError::BadRequest(format!("{what} must be a valid date (YYYY-MM-DD)")))
}

fn week_start_of(date: NaiveDate, week_start_day: u32) -> NaiveDate {
    let wd = i64::from(date.weekday().num_days_from_monday());
    let start_wd = i64::from(week_start_day % 7);
    let offset = (wd - start_wd).rem_euclid(7);
    date - Duration::days(offset)
}

/// Week starts a worker may edit: this week and last. Dates one day either side of UTC today are tried, so a
/// worker near midnight in another timezone is not locked out.
fn editable_weeks(today: NaiveDate, week_start_day: u32) -> Vec<NaiveDate> {
    let mut weeks = Vec::new();
    for offset in -1..=1 {
        let current = week_start_of(today + Duration::days(offset), week_start_day);
        for week in [current, current - Duration::days(7)] {
            if !weeks.contains(&week) {
                weeks.push(week);
            }
        }
    }
    weeks
}

fn check_editable_week(
    today: NaiveDate,
    week_start: &str,
    week_start_day: u32,
) -> Result<NaiveDate, AppError> {
    let start = parse_date(week_start, "week_start")?;
    let expected = week_start_day % 7;
    if start.weekday().num_days_from_monday() != expected {
        let day_label = match expected {
            6 => "Sunday",
            _ => "Monday",
        };
        return Err(AppError::BadRequest(format!(
            "week_start must be a {day_label}"
        )));
    }
    if !editable_weeks(today, expected).contains(&start) {
        return Err(AppError::CustomForbidden(
            "You can edit this week and last week only. Ask your manager to change older weeks."
                .to_string(),
        ));
    }
    Ok(start)
}

/// Standard day, week, and org workforce policy for overtime/caps resolved on the org-local date.
async fn work_standards(
    conn: &libsql::Connection,
    org_id: i64,
    employee_id: i64,
) -> Result<(f64, f64, crate::db::timesheets::OrgWorkforcePolicy), AppError> {
    let today = crate::db::customer_accounts::org_today(conn, org_id).await?;
    let resolved = crate::db::workforce_policy::resolve_workforce_policy(
        conn,
        org_id,
        Some(employee_id),
        &today,
        false,
    )
    .await?;
    let policy = crate::db::workforce_policy::resolved_to_org_policy(&resolved);
    Ok((
        resolved.working_hours.standard_hours_per_day,
        resolved.working_hours.standard_hours_per_week,
        policy,
    ))
}

pub async fn my_profile_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    let (conn, employee) = my_employee(&state, &ctx).await?;
    let (daily, weekly, policy) =
        work_standards(&conn, ctx.org_id, employee_id_of(&employee)).await?;
    let org_today = crate::db::customer_accounts::org_today_naive(&conn, ctx.org_id).await?;
    let mut org = conn
        .query(
            "SELECT name FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(ctx.org_id)],
        )
        .await?;
    let org_name: String = match org.next().await? {
        Some(row) => row.get(0)?,
        None => String::new(),
    };
    let weeks: Vec<String> = editable_weeks(org_today, policy.week_start_day)
        .into_iter()
        .map(|d| d.format("%Y-%m-%d").to_string())
        .collect();
    let reports = if team_approval_enabled(&conn, ctx.org_id).await? {
        direct_reports(&conn, ctx.org_id, employee_id_of(&employee))
            .await?
            .len()
    } else {
        0
    };
    Ok(Json(json!({
        "employee": employee,
        "team": { "enabled": reports > 0, "reports": reports },
        "organization": { "id": ctx.org_id, "name": org_name },
        "standards": {
            "daily": daily,
            "weekly": weekly,
            "work_week_schedule": policy.work_week_schedule,
            "week_start_day": policy.week_start_day,
            "work_days": policy.work_days_of_week,
            "max_daily": policy.max_daily,
            "max_weekly": policy.max_weekly,
            "max_enforcement": policy.max_enforcement,
            "allow_rest_day_logging": policy.allow_rest_day_logging,
            "overtime_mode": policy.overtime_mode,
            "overtime_multiplier": policy.ot_multiplier,
        },
        "editable_weeks": weeks,
    })))
}

/// Active projects a worker can log against: name only, no client or money.
pub async fn my_projects_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<Value>>, AppError> {
    let (conn, _employee) = my_employee(&state, &ctx).await?;
    if ctx.require_module(&conn, "projects").await.is_err() {
        return Ok(Json(Vec::new()));
    }
    let mut rows = conn
        .query(
            "SELECT id, name FROM projects WHERE org_id = ? AND lower(status) = 'active' ORDER BY name",
            [LibsqlValue::Integer(ctx.org_id)],
        )
        .await?;
    let mut projects = Vec::new();
    while let Some(row) = rows.next().await? {
        projects.push(row_to_json(&row)?);
    }
    Ok(Json(projects))
}

pub async fn my_timesheets_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<MyRangeQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let (conn, employee) = my_employee(&state, &ctx).await?;
    let start = parse_date(&query.start_date, "start_date")?;
    let end = parse_date(&query.end_date, "end_date")?;
    if end < start || (end - start).num_days() > MAX_RANGE_DAYS {
        return Err(AppError::BadRequest(format!(
            "The date range must be {MAX_RANGE_DAYS} days or fewer"
        )));
    }
    let rows = list_timesheets_paginated(
        &conn,
        ctx.org_id,
        Some(employee_id_of(&employee)),
        None,
        Some(&query.start_date),
        Some(&query.end_date),
        None,
        false,
        Some(500),
        None,
    )
    .await?;
    Ok(Json(rows))
}

pub async fn my_save_week_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let (conn, employee) = my_employee(&state, &ctx).await?;
    let week_start = payload
        .get("week_start")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let today_naive = crate::db::customer_accounts::org_today_naive(&conn, ctx.org_id).await?;
    let as_of =
        if week_start.len() == 10 && NaiveDate::parse_from_str(week_start, "%Y-%m-%d").is_ok() {
            week_start.to_string()
        } else {
            today_naive.format("%Y-%m-%d").to_string()
        };
    let resolved = crate::db::workforce_policy::resolve_workforce_policy(
        &conn,
        ctx.org_id,
        Some(employee_id_of(&employee)),
        &as_of,
        false,
    )
    .await?;
    check_editable_week(today_naive, week_start, resolved.workweek.week_start_day)?;
    // Rebuild the payload from the allowed fields only: the worker id is ours, and rates, contract links
    // and metadata cannot be supplied.
    let mut entries: Vec<Value> = Vec::new();
    for entry in payload
        .get("entries")
        .and_then(|v| v.as_array())
        .map(Vec::as_slice)
        .unwrap_or_default()
    {
        let mut clean = serde_json::Map::new();
        for key in ENTRY_FIELDS {
            if let Some(value) = entry.get(key) {
                clean.insert(key.to_string(), value.clone());
            }
        }
        let project = clean.get("project_id").and_then(|v| v.as_i64());
        match clean.get("id").and_then(|v| v.as_i64()) {
            Some(id) => {
                // An update replaces the whole row, so what the worker cannot set is carried over from it.
                // The save below checks that the entry is the worker's own.
                let existing = verify_child(&conn, ctx.org_id, "timesheets", id).await?;
                for key in PRESERVED_FIELDS {
                    if let Some(value) = existing.get(key).filter(|v| !v.is_null()) {
                        clean.insert(key.to_string(), value.clone());
                    }
                }
                // Rates follow the project: they are kept only while the worker stays on the same one.
                if existing.get("project_id").and_then(|v| v.as_i64()) == project {
                    for key in RATE_FIELDS {
                        if let Some(value) = existing.get(key).filter(|v| !v.is_null()) {
                            clean.insert(key.to_string(), value.clone());
                        }
                    }
                }
            }
            None => {
                clean.insert("is_billable".to_string(), json!(project.is_some()));
                clean.insert("billing_category".to_string(), json!("standard"));
            }
        }
        entries.push(Value::Object(clean));
    }
    let mut clean = json!({
        "employee_id": employee_id_of(&employee),
        "week_start": week_start,
        "entries": entries,
        "delete_ids": payload.get("delete_ids").cloned().unwrap_or(json!([])),
    });
    if let Some(tok) = payload
        .get("expected_policy_token")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
    {
        clean["expected_policy_token"] = json!(tok.trim());
    }
    // Never an administrator save: entries stay drafts until they are submitted and approved.
    let result = save_timesheet_week(&conn, ctx.org_id, ctx.user_id, &clean, false).await?;
    Ok(Json(result))
}

pub async fn my_submit_week_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<MySubmitPayload>,
) -> Result<Json<Value>, AppError> {
    let (conn, employee) = my_employee(&state, &ctx).await?;
    let today_naive = crate::db::customer_accounts::org_today_naive(&conn, ctx.org_id).await?;
    let as_of = if payload.week_start.len() == 10
        && NaiveDate::parse_from_str(&payload.week_start, "%Y-%m-%d").is_ok()
    {
        payload.week_start.clone()
    } else {
        today_naive.format("%Y-%m-%d").to_string()
    };
    let resolved = crate::db::workforce_policy::resolve_workforce_policy(
        &conn,
        ctx.org_id,
        Some(employee_id_of(&employee)),
        &as_of,
        false,
    )
    .await?;
    let start = check_editable_week(
        today_naive,
        &payload.week_start,
        resolved.workweek.week_start_day,
    )?;
    let end = (start + Duration::days(6)).format("%Y-%m-%d").to_string();
    let rows = list_timesheets_paginated(
        &conn,
        ctx.org_id,
        Some(employee_id_of(&employee)),
        None,
        Some(&payload.week_start),
        Some(&end),
        None,
        false,
        Some(500),
        None,
    )
    .await?;
    let ids: Vec<i64> = rows
        .iter()
        .filter(|row| {
            matches!(
                row.get("status").and_then(|v| v.as_str()),
                Some("DRAFT" | "REJECTED")
            )
        })
        .filter_map(|row| row.get("id").and_then(|v| v.as_i64()))
        .collect();
    if ids.is_empty() {
        return Err(AppError::BadRequest(
            "There are no draft hours to submit for this week".to_string(),
        ));
    }
    let submitted = submit_timesheets(&conn, ctx.org_id, ctx.user_id, &ids).await?;
    Ok(Json(json!({ "submitted": submitted })))
}

#[derive(Debug, Deserialize)]
pub struct TeamTimesheetQuery {
    pub start_date: String,
    pub end_date: String,
    pub status: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct TeamStatusPayload {
    pub status: String,
    pub timesheet_ids: Vec<i64>,
    pub rejection_reason: Option<String>,
}

const MAX_TEAM_IDS: usize = 200;

/// The worker's direct reports, when the organization lets team leads approve. Anyone else gets 403, so a
/// worker with no reports (or an organization with the setting off) learns nothing about other people.
async fn my_team(
    state: &AppState,
    ctx: &OrgContext,
) -> Result<(libsql::Connection, i64, Vec<Value>), AppError> {
    let (conn, employee) = my_employee(state, ctx).await?;
    if !team_approval_enabled(&conn, ctx.org_id).await? {
        return Err(AppError::CustomForbidden(
            "Team approval is turned off for this organization".to_string(),
        ));
    }
    let me = employee_id_of(&employee);
    let reports = direct_reports(&conn, ctx.org_id, me).await?;
    if reports.is_empty() {
        return Err(AppError::CustomForbidden(
            "Nobody reports to you".to_string(),
        ));
    }
    Ok((conn, me, reports))
}

pub async fn my_team_timesheets_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<TeamTimesheetQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let (conn, _me, reports) = my_team(&state, &ctx).await?;
    let start = parse_date(&query.start_date, "start_date")?;
    let end = parse_date(&query.end_date, "end_date")?;
    if end < start || (end - start).num_days() > MAX_RANGE_DAYS {
        return Err(AppError::BadRequest(format!(
            "The date range must be {MAX_RANGE_DAYS} days or fewer"
        )));
    }
    let mut rows = Vec::new();
    for report in &reports {
        let id = report.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        rows.extend(
            list_timesheets_paginated(
                &conn,
                ctx.org_id,
                Some(id),
                None,
                Some(&query.start_date),
                Some(&query.end_date),
                query.status.as_deref(),
                false,
                Some(500),
                None,
            )
            .await?,
        );
    }
    Ok(Json(rows))
}

pub async fn my_team_status_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<TeamStatusPayload>,
) -> Result<Json<Value>, AppError> {
    let (conn, me, reports) = my_team(&state, &ctx).await?;
    if payload.timesheet_ids.is_empty() || payload.timesheet_ids.len() > MAX_TEAM_IDS {
        return Err(AppError::BadRequest(format!(
            "Choose between 1 and {MAX_TEAM_IDS} timesheets"
        )));
    }
    let team: Vec<i64> = reports
        .iter()
        .filter_map(|r| r.get("id").and_then(|v| v.as_i64()))
        .collect();
    // Every id must belong to someone who reports to the caller. This also rules out approving your own hours.
    for id in &payload.timesheet_ids {
        let row = verify_child(&conn, ctx.org_id, "timesheets", *id).await?;
        let owner = row.get("employee_id").and_then(|v| v.as_i64());
        if owner == Some(me) || !owner.is_some_and(|o| team.contains(&o)) {
            return Err(AppError::CustomForbidden(
                "You can only review hours from people who report to you".to_string(),
            ));
        }
    }
    let updated = match payload.status.as_str() {
        "APPROVED" => {
            approve_timesheets(&conn, ctx.org_id, ctx.user_id, &payload.timesheet_ids).await?
        }
        "REJECTED" => {
            reject_timesheets(
                &conn,
                ctx.org_id,
                ctx.user_id,
                &payload.timesheet_ids,
                payload.rejection_reason.as_deref().unwrap_or(""),
            )
            .await?
        }
        other => {
            return Err(AppError::BadRequest(format!(
                "Team leads can approve or reject, not {other}"
            )));
        }
    };
    Ok(Json(
        json!({ "updated": updated, "status": payload.status }),
    ))
}
