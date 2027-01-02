use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    audit::AuditContext,
    auth::OrgContext,
    db::employees::{
        CompensationPayload, EmployeeDocumentPayload, EmployeeLeavePayload, EmployeePayload,
        EmployeeTerminatePayload, archive_employee, delete_compensation, delete_employee,
        delete_employee_document, get_active_compensation, get_employee, get_employee_pii,
        import_employees, list_compensations, list_departments, list_employee_assignments,
        list_employee_documents, list_employee_leaves, list_employees as db_list_employees,
        restore_employee, save_compensation, save_employee, save_employee_document,
        save_employee_leave, terminate_employee, update_leave_status,
    },
    error::AppError,
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct EmployeeListQuery {
    pub status: Option<String>,
    pub q: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct ArchivedEmployeesQuery {
    q: Option<String>,
    offset: Option<i64>,
}

pub async fn archived_employees(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<ArchivedEmployeesQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    ctx.require_read()?;
    let conn = state.conn()?;
    ctx.require_module(&conn, "employees").await?;
    let term = query
        .q
        .unwrap_or_default()
        .trim()
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    let pattern = format!("%{term}%");
    let mut rows = conn.query(
        "SELECT id, name FROM employees WHERE org_id = ? AND status = 'Archived' AND name LIKE ? ESCAPE '\\' ORDER BY name COLLATE NOCASE, id LIMIT 101 OFFSET ?",
        (ctx.org_id, pattern, query.offset.unwrap_or(0).max(0)),
    ).await?;
    let mut records = Vec::new();
    while let Some(row) = rows.next().await? {
        records.push(json!({"id": row.get::<i64>(0)?, "name": row.get::<String>(1)?}));
    }
    Ok(Json(records))
}

#[derive(Debug, Deserialize)]
pub struct ActiveCompQuery {
    pub date: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct LeavesQuery {
    pub employee_id: Option<i64>,
    pub status: Option<String>,
    /// Only leaves that end on or after this date.
    pub start_date: Option<String>,
    /// Only leaves that start on or before this date.
    pub end_date: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct EmployeeLookupQuery {
    pub q: Option<String>,
    pub id: Option<i64>,
}

/// Slim worker lookup for report filters (no compensation, no PII, no correlated counts).
pub async fn lookup_employees(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<EmployeeLookupQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "employees").await?;

    let mut sql =
        String::from("SELECT id, name, employee_code, status FROM employees WHERE org_id = ?");
    let mut args = vec![libsql::Value::Integer(ctx.org_id)];

    if let Some(id) = query.id {
        sql.push_str(" AND id = ?");
        args.push(libsql::Value::Integer(id));
    }
    if let Some(q) = query.q.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let escaped = q
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let pattern = format!("%{escaped}%");
        sql.push_str(" AND (name LIKE ? ESCAPE '\\' OR employee_code LIKE ? ESCAPE '\\')");
        args.push(libsql::Value::Text(pattern.clone()));
        args.push(libsql::Value::Text(pattern));
    }
    sql.push_str(" ORDER BY name COLLATE NOCASE, id LIMIT 50");

    let mut rows = conn.query(&sql, args).await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        let id: i64 = r.get(0)?;
        let name: String = r.get(1)?;
        let employee_code: Option<String> = r.get(2)?;
        let status: String = r.get(3)?;
        out.push(json!({
            "id": id,
            "name": name,
            "employee_code": employee_code.unwrap_or_default(),
            "status": status,
        }));
    }
    Ok(Json(out))
}

pub async fn list_employees(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<EmployeeListQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "employees").await?;
    let can_view_comp = matches!(ctx.role.as_str(), "owner" | "admin");
    let employees = db_list_employees(
        &conn,
        ctx.org_id,
        query.status.as_deref(),
        query.q.as_deref(),
        can_view_comp,
    )
    .await?;
    Ok(Json(employees))
}

#[derive(Debug, Deserialize)]
pub struct LeaveStatusUpdatePayload {
    pub status: String,
}

fn has_restricted_bank_meta(meta: &Value) -> bool {
    meta.as_object().is_some_and(|obj| {
        crate::db::pii::PII_BANK_META_KEYS.iter().any(|k| {
            obj.get(*k)
                .and_then(Value::as_str)
                .is_some_and(|v| !v.trim().is_empty())
        })
    })
}

fn ensure_member_cannot_mutate_restricted_fields(
    payload: &EmployeePayload,
    before: Option<&Value>,
) -> Result<(), AppError> {
    let status_restricted = matches!(payload.status.trim(), "Terminated" | "Archived")
        && before.and_then(|b| b.get("status").and_then(Value::as_str))
            != Some(payload.status.trim());
    let salary_restricted = match before {
        None => payload.salary.is_some(),
        Some(b) => {
            payload.salary.is_some() && b.get("salary").and_then(Value::as_f64) != payload.salary
        }
    };
    let pii_restricted = !payload.national_id.trim().is_empty()
        || !payload.passport_number.trim().is_empty()
        || payload
            .date_of_birth
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
        || has_restricted_bank_meta(&payload.meta_json);

    if status_restricted || salary_restricted || pii_restricted {
        return Err(AppError::CustomForbidden(
            "Only owners or admins can modify employee salary, sensitive PII, banking details, or terminal status."
                .to_string(),
        ));
    }
    Ok(())
}

pub async fn create_employee(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<EmployeePayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    ctx.require_module(&conn, "employees").await?;
    crate::entitlements::enforce_quota(
        &conn,
        ctx.org_id,
        crate::entitlements::QuotaResource::Employees,
    )
    .await?;
    let can_manage = matches!(ctx.role.as_str(), "owner" | "admin");
    if !can_manage {
        ensure_member_cannot_mutate_restricted_fields(&payload, None)?;
    }
    let emp = save_employee(
        &conn,
        ctx.org_id,
        Some(ctx.user_id),
        payload,
        None,
        can_manage,
    )
    .await?;
    Ok(Json(emp))
}

pub async fn get_employee_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "employees").await?;
    let can_view_comp = matches!(ctx.role.as_str(), "owner" | "admin");
    let emp = get_employee(&conn, ctx.org_id, employee_id, false, can_view_comp).await?;
    Ok(Json(emp))
}

pub async fn update_employee(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
    Json(payload): Json<EmployeePayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    ctx.require_module(&conn, "employees").await?;
    let can_manage = matches!(ctx.role.as_str(), "owner" | "admin");
    let before = get_employee(&conn, ctx.org_id, employee_id, false, true).await?;
    if !can_manage {
        ensure_member_cannot_mutate_restricted_fields(&payload, Some(&before))?;
    }
    let salary_changed =
        payload.salary.is_some() && before.get("salary").and_then(|v| v.as_f64()) != payload.salary;
    let emp = save_employee(
        &conn,
        ctx.org_id,
        Some(ctx.user_id),
        payload,
        Some(employee_id),
        can_manage,
    )
    .await?;
    let actx = audit_ctx.with_org_context(&ctx, None);
    let diff = crate::audit::diff_json_fields(
        Some(&json!({
            "role": before.get("role"),
            "status": before.get("status"),
            "salary": if salary_changed { json!("before") } else { json!("unchanged") },
        })),
        Some(&json!({
            "role": emp.get("role"),
            "status": emp.get("status"),
            "salary": if salary_changed { json!("after") } else { json!("unchanged") },
        })),
        &[
            ("role", "internal"),
            ("status", "internal"),
            ("salary", "restricted"),
        ],
        &["salary"],
    );
    let action = if salary_changed {
        "employee.salary.updated"
    } else {
        "employee.updated"
    };
    let ev = crate::audit::AuditEvent::from_context(
        &actx,
        action,
        crate::audit::AuditCategory::HrPayroll,
        "employees",
        Some(employee_id),
    )
    .with_changes(diff);
    let _ = crate::audit::persist_audit_event(&conn, &ev).await;
    Ok(Json(emp))
}

pub async fn get_employee_pii_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    let emp = get_employee_pii(&conn, ctx.org_id, employee_id, Some(ctx.user_id)).await?;
    Ok(Json(emp))
}

pub async fn terminate_employee_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
    Json(payload): Json<EmployeeTerminatePayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    let res =
        terminate_employee(&conn, ctx.org_id, Some(ctx.user_id), employee_id, payload).await?;
    Ok(Json(res))
}

pub async fn archive_employee_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    let res = archive_employee(&conn, ctx.org_id, Some(ctx.user_id), employee_id).await?;
    Ok(Json(res))
}

pub async fn restore_employee_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    let res = restore_employee(&conn, ctx.org_id, Some(ctx.user_id), employee_id).await?;
    Ok(Json(res))
}

pub async fn delete_employee_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    delete_employee(&conn, ctx.org_id, Some(ctx.user_id), employee_id).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn list_departments_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "employees").await?;
    let depts = list_departments(&conn, ctx.org_id).await?;
    Ok(Json(depts))
}

pub async fn list_employee_assignments_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "employees").await?;
    let asg = list_employee_assignments(&conn, ctx.org_id, employee_id).await?;
    Ok(Json(asg))
}

pub async fn list_employee_documents_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "employees").await?;
    let docs = list_employee_documents(&conn, ctx.org_id, employee_id, 30).await?;
    Ok(Json(docs))
}

pub async fn create_employee_document_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
    Json(payload): Json<EmployeeDocumentPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    ctx.require_module(&conn, "employees").await?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let doc =
        save_employee_document(&tx, ctx.org_id, Some(ctx.user_id), employee_id, payload).await?;
    tx.commit().await?;
    Ok(Json(doc))
}

pub async fn delete_employee_document_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id, doc_id)): Path<(i64, i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    if let Some(key) =
        delete_employee_document(&conn, ctx.org_id, Some(ctx.user_id), employee_id, doc_id).await?
        && state.storage.configured()
    {
        let _ = state.storage.delete(&key).await;
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn list_compensations_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    crate::db::verify_child(&conn, ctx.org_id, "employees", employee_id).await?;
    let comps = list_compensations(&conn, ctx.org_id, employee_id).await?;
    Ok(Json(comps))
}

pub async fn create_compensation_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
    Json(payload): Json<CompensationPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    crate::db::verify_child(&conn, ctx.org_id, "employees", employee_id).await?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let comp = save_compensation(
        &tx,
        ctx.org_id,
        employee_id,
        payload,
        None,
        Some(ctx.user_id),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(comp))
}

pub async fn get_active_compensation_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
    Query(query): Query<ActiveCompQuery>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    crate::db::verify_child(&conn, ctx.org_id, "employees", employee_id).await?;
    let comp =
        get_active_compensation(&conn, ctx.org_id, employee_id, query.date.as_deref()).await?;
    Ok(Json(comp.unwrap_or(json!({}))))
}

pub async fn update_compensation_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id, comp_id)): Path<(i64, i64, i64)>,
    Json(payload): Json<CompensationPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    crate::db::verify_child(&conn, ctx.org_id, "employees", employee_id).await?;
    crate::db::verify_child(&conn, ctx.org_id, "employee_compensation", comp_id).await?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let comp = save_compensation(
        &tx,
        ctx.org_id,
        employee_id,
        payload,
        Some(comp_id),
        Some(ctx.user_id),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(comp))
}

pub async fn delete_compensation_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id, comp_id)): Path<(i64, i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    crate::db::verify_child(&conn, ctx.org_id, "employees", employee_id).await?;
    crate::db::verify_child(&conn, ctx.org_id, "employee_compensation", comp_id).await?;
    delete_compensation(&conn, ctx.org_id, Some(ctx.user_id), employee_id, comp_id).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn list_leaves_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<LeavesQuery>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "employees").await?;
    let leaves = list_employee_leaves(
        &conn,
        ctx.org_id,
        query.employee_id,
        query.status.as_deref(),
        query.start_date.as_deref(),
        query.end_date.as_deref(),
    )
    .await?;
    Ok(Json(leaves))
}

pub async fn create_employee_leave_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
    Json(payload): Json<EmployeeLeavePayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    ctx.require_module(&conn, "employees").await?;
    let leave = save_employee_leave(
        &conn,
        ctx.org_id,
        Some(ctx.user_id),
        employee_id,
        payload,
        None,
    )
    .await?;
    Ok(Json(leave))
}

pub async fn update_leave_status_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, leave_id)): Path<(i64, i64)>,
    Json(payload): Json<LeaveStatusUpdatePayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    let res = update_leave_status(
        &conn,
        ctx.org_id,
        Some(ctx.user_id),
        leave_id,
        &payload.status,
    )
    .await?;
    Ok(Json(res))
}

pub async fn get_employee_attachments_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, employee_id)): Path<(i64, i64)>,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member", "viewer"])?;
    ctx.require_module(&conn, "employees").await?;
    crate::db::verify_child(&conn, ctx.org_id, "employees", employee_id).await?;
    let mut rows = conn
        .query(
            "SELECT id, owner_type, owner_id, filename, mime_type, size_bytes, created_at FROM attachments WHERE org_id=? AND owner_type='employee' AND owner_id=? AND archived_at IS NULL ORDER BY created_at DESC, id DESC",
            [ctx.org_id, employee_id],
        )
        .await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(crate::db::row_to_json(&r)?);
    }
    Ok(Json(out))
}

pub async fn import_employees_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin", "member"])?;
    ctx.require_module(&conn, "employees").await?;
    let res = import_employees(&conn, ctx.org_id, Some(ctx.user_id), payload).await?;
    Ok(Json(res))
}

pub async fn list_compensation_conflicts_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    let conflicts = crate::db::employees::list_compensation_conflicts(&conn, ctx.org_id).await?;
    Ok(Json(conflicts))
}

pub async fn resolve_compensation_conflict_handler(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_role(&["owner", "admin"])?;
    ctx.require_module(&conn, "employees").await?;
    let res = crate::db::employees::resolve_compensation_conflict(
        &conn,
        ctx.org_id,
        Some(ctx.user_id),
        &payload,
    )
    .await?;
    Ok(Json(res))
}
