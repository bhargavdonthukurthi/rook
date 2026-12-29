use crate::audit::{AuditCategory, AuditContext, AuditEvent, persist_audit_event};
use crate::db::row::row_to_json;
use crate::db::tx::run_immediate_tx;
use crate::error::AppError;
use libsql::{Connection, Transaction, Value as LibsqlValue};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

#[derive(Debug, Deserialize)]
pub struct RetentionPolicyInput {
    pub resource_type: String,
    pub retention_period: i64,
    pub retention_unit: String,
    pub retention_trigger: String,
    pub disposition: String,
    pub jurisdiction: Option<String>,
}

pub async fn create_retention_policy(
    conn: &Connection,
    audit_ctx: &AuditContext,
    org_id: i64,
    user_id: i64,
    input: &RetentionPolicyInput,
) -> Result<Value, AppError> {
    let resource_type = input.resource_type.trim().to_string();
    let unit = input.retention_unit.trim().to_string();
    let trigger = input.retention_trigger.trim().to_string();
    let disposition = input.disposition.trim().to_string();
    let jurisdiction = input
        .jurisdiction
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("global")
        .to_string();

    if resource_type.is_empty()
        || trigger.is_empty()
        || input.retention_period <= 0
        || !matches!(unit.as_str(), "days" | "months" | "years")
        || !matches!(
            disposition.as_str(),
            "delete" | "anonymize" | "archive" | "manual_review"
        )
    {
        return Err(AppError::BadRequest(
            "Invalid retention policy parameters".to_string(),
        ));
    }

    let period = input.retention_period;
    let ctx_clone = audit_ctx.clone();
    run_immediate_tx(conn, 3, move |tx| {
        let resource_type = resource_type.clone();
        let unit = unit.clone();
        let trigger = trigger.clone();
        let disposition = disposition.clone();
        let jurisdiction = jurisdiction.clone();
        let ctx_inner = ctx_clone.clone();
        Box::pin(async move {
            let mut org_rows = tx
                .query(
                    "SELECT purge_started_at FROM orgs WHERE id = ?1 LIMIT 1",
                    [LibsqlValue::Integer(org_id)],
                )
                .await?;
            if let Some(r) = org_rows.next().await?
                && r.get::<Option<String>>(0)?.is_some_and(|s| !s.is_empty())
            {
                return Err(AppError::Conflict(
                    "Cannot create legal hold after organization purge has started".to_string(),
                ));
            }
            tx.execute(
                "INSERT INTO retention_policies \
                 (scope_type, org_id, jurisdiction, resource_type, retention_period, retention_unit, retention_trigger, disposition, created_by_user_id) \
                 VALUES ('organization', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Text(jurisdiction),
                    LibsqlValue::Text(resource_type.clone()),
                    LibsqlValue::Integer(period),
                    LibsqlValue::Text(unit),
                    LibsqlValue::Text(trigger),
                    LibsqlValue::Text(disposition.clone()),
                    LibsqlValue::Integer(user_id),
                ],
            )
            .await?;
            let id = tx.last_insert_rowid();
            let ev = AuditEvent::from_context(
                &ctx_inner,
                "governance.retention_policy.created",
                AuditCategory::Governance,
                "retention_policy",
                Some(id),
            )
            .with_metadata(json!({
                "resource_type": resource_type,
                "retention_period": period,
                "disposition": disposition,
            }));
            persist_audit_event(tx, &ev).await?;

            let mut out = tx
                .query(
                    "SELECT * FROM retention_policies WHERE id = ?",
                    [LibsqlValue::Integer(id)],
                )
                .await?;
            row_to_json(&out.next().await?.unwrap())
        })
    })
    .await
}

pub async fn list_retention_policies(
    conn: &Connection,
    org_id: i64,
) -> Result<Vec<Value>, AppError> {
    let mut rows = conn
        .query(
            "SELECT * FROM retention_policies WHERE (org_id = ?1 OR scope_type = 'platform') AND status = 'active' ORDER BY id DESC",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

/// Evaluates retention candidates in dry-run mode only. Never deletes or mutates data.
pub async fn dry_run_retention(conn: &Connection, org_id: i64) -> Result<Value, AppError> {
    let policies = list_retention_policies(conn, org_id).await?;
    let active_holds = list_legal_holds(conn, org_id, Some("active")).await?;
    let has_org_hold = active_holds
        .iter()
        .any(|h| h.get("scope").and_then(|v| v.as_str()) == Some("organization"));

    let mut summary = Vec::new();
    for pol in &policies {
        let rt = pol
            .get("resource_type")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let period = pol
            .get("retention_period")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let unit = pol
            .get("retention_unit")
            .and_then(|v| v.as_str())
            .unwrap_or("days");
        let modifier = format!("-{period} {unit}");

        let candidate_count: i64 = if has_org_hold {
            0
        } else {
            match rt {
                "employee_documents" => {
                    let mut r = conn
                        .query(
                            "SELECT COUNT(*) FROM employee_documents ed \
                             WHERE ed.org_id = ?1 AND datetime(ed.created_at) <= datetime('now', ?2) \
                               AND NOT EXISTS (SELECT 1 FROM legal_holds lh WHERE lh.org_id = ?1 AND lh.status = 'active' AND lh.resource_type = 'employee_documents' AND (lh.resource_id IS NULL OR lh.resource_id = ed.id))",
                            [LibsqlValue::Integer(org_id), LibsqlValue::Text(modifier)],
                        )
                        .await?;
                    r.next()
                        .await?
                        .and_then(|row| row.get::<i64>(0).ok())
                        .unwrap_or(0)
                }
                "events" => {
                    let mut r = conn
                        .query(
                            "SELECT COUNT(*) FROM events WHERE org_id = ?1 AND datetime(created_at) <= datetime('now', ?2)",
                            [LibsqlValue::Integer(org_id), LibsqlValue::Text(modifier)],
                        )
                        .await?;
                    r.next()
                        .await?
                        .and_then(|row| row.get::<i64>(0).ok())
                        .unwrap_or(0)
                }
                _ => 0,
            }
        };

        summary.push(json!({
            "policy_id": pol.get("id"),
            "resource_type": rt,
            "disposition": pol.get("disposition"),
            "candidate_count": candidate_count,
            "blocked_by_org_hold": has_org_hold,
            "auto_deletion_enabled": false,
        }));
    }

    Ok(json!({
        "dry_run": true,
        "auto_deletion_enabled": false,
        "active_holds_count": active_holds.len(),
        "results": summary,
    }))
}

#[derive(Debug, Deserialize)]
pub struct LegalHoldInput {
    pub resource_type: String,
    pub resource_id: Option<i64>,
    pub scope: Option<String>,
    pub reason: String,
}

pub async fn create_legal_hold(
    conn: &Connection,
    audit_ctx: &AuditContext,
    org_id: i64,
    user_id: i64,
    input: &LegalHoldInput,
) -> Result<Value, AppError> {
    let resource_type = input.resource_type.trim().to_string();
    let reason = input.reason.trim().to_string();
    let scope = input
        .scope
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("record")
        .to_string();
    if resource_type.is_empty()
        || reason.is_empty()
        || !matches!(scope.as_str(), "record" | "organization")
        || !matches!(
            resource_type.as_str(),
            "employee"
                | "employees"
                | "client"
                | "clients"
                | "user"
                | "users"
                | "document"
                | "documents"
                | "employee_documents"
                | "organization"
        )
    {
        return Err(AppError::BadRequest(
            "Valid resource_type, reason, and scope ('record'|'organization') are required"
                .to_string(),
        ));
    }
    if scope == "record" && input.resource_id.is_none() {
        return Err(AppError::BadRequest(
            "resource_id is required for record-scoped legal holds".to_string(),
        ));
    }

    let rid = input.resource_id;
    let ctx_clone = audit_ctx.clone();
    run_immediate_tx(conn, 3, move |tx| {
        let resource_type = resource_type.clone();
        let reason = reason.clone();
        let scope = scope.clone();
        let ctx_inner = ctx_clone.clone();
        Box::pin(async move {
            let mut org_rows = tx
                .query(
                    "SELECT purge_started_at FROM orgs WHERE id = ?1 LIMIT 1",
                    [LibsqlValue::Integer(org_id)],
                )
                .await?;
            if let Some(r) = org_rows.next().await?
                && r.get::<Option<String>>(0)?.is_some_and(|s| !s.is_empty())
            {
                return Err(AppError::Conflict(
                    "Cannot create legal hold after organization purge has started".to_string(),
                ));
            }
            tx.execute(
                "INSERT INTO legal_holds (org_id, resource_type, resource_id, scope, reason, status, created_by_user_id) \
                 VALUES (?1, ?2, ?3, ?4, ?5, 'active', ?6)",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Text(resource_type.clone()),
                    match rid {
                        Some(id) => LibsqlValue::Integer(id),
                        None => LibsqlValue::Null,
                    },
                    LibsqlValue::Text(scope.clone()),
                    LibsqlValue::Text(reason.clone()),
                    LibsqlValue::Integer(user_id),
                ],
            )
            .await?;
            let id = tx.last_insert_rowid();
            let ev = AuditEvent::from_context(
                &ctx_inner,
                "governance.legal_hold.created",
                AuditCategory::Governance,
                "legal_hold",
                Some(id),
            )
            .with_metadata(json!({
                "resource_type": resource_type,
                "resource_id": rid,
                "scope": scope,
            }));
            persist_audit_event(tx, &ev).await?;

            let mut out = tx
                .query(
                    "SELECT * FROM legal_holds WHERE id = ?",
                    [LibsqlValue::Integer(id)],
                )
                .await?;
            row_to_json(&out.next().await?.unwrap())
        })
    })
    .await
}

pub async fn release_legal_hold(
    conn: &Connection,
    audit_ctx: &AuditContext,
    org_id: i64,
    user_id: i64,
    hold_id: i64,
    release_reason: &str,
) -> Result<Value, AppError> {
    let reason = release_reason.trim().to_string();
    if reason.is_empty() {
        return Err(AppError::BadRequest(
            "release_reason is required".to_string(),
        ));
    }
    let ctx_clone = audit_ctx.clone();
    run_immediate_tx(conn, 3, move |tx| {
        let reason = reason.clone();
        let ctx_inner = ctx_clone.clone();
        Box::pin(async move {
            let updated = tx
                .execute(
                    "UPDATE legal_holds \
                     SET status = 'released', released_at = datetime('now'), released_by_user_id = ?1, release_reason = ?2 \
                     WHERE id = ?3 AND org_id = ?4 AND status = 'active'",
                    [
                        LibsqlValue::Integer(user_id),
                        LibsqlValue::Text(reason.clone()),
                        LibsqlValue::Integer(hold_id),
                        LibsqlValue::Integer(org_id),
                    ],
                )
                .await?;
            if updated == 0 {
                return Err(AppError::CustomNotFound(
                    "Active legal hold not found".to_string(),
                ));
            }
            let ev = AuditEvent::from_context(
                &ctx_inner,
                "governance.legal_hold.released",
                AuditCategory::Governance,
                "legal_hold",
                Some(hold_id),
            )
            .with_metadata(json!({"release_reason": reason}));
            persist_audit_event(tx, &ev).await?;

            let mut out = tx
                .query(
                    "SELECT * FROM legal_holds WHERE id = ?",
                    [LibsqlValue::Integer(hold_id)],
                )
                .await?;
            row_to_json(&out.next().await?.unwrap())
        })
    })
    .await
}

pub async fn list_legal_holds(
    conn: &Connection,
    org_id: i64,
    status_filter: Option<&str>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = String::from("SELECT * FROM legal_holds WHERE org_id = ?1");
    let mut args = vec![LibsqlValue::Integer(org_id)];
    if let Some(st) = status_filter.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND status = ?2");
        args.push(LibsqlValue::Text(st.to_string()));
    }
    sql.push_str(" ORDER BY id DESC LIMIT 200");
    let mut rows = conn.query(&sql, args).await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

/// Must be called INSIDE `TransactionBehavior::Immediate` right before any deletion/erasure (§2.14).
pub async fn has_active_legal_hold_tx(
    tx: &Transaction,
    org_id: i64,
    resource_type: &str,
    resource_id: Option<i64>,
) -> Result<bool, AppError> {
    let mut rows = tx
        .query(
            "SELECT EXISTS(
                SELECT 1 FROM legal_holds
                WHERE org_id = ?1 AND status = 'active'
                  AND (scope = 'organization'
                       OR (resource_type = ?2 AND (resource_id IS NULL OR resource_id = ?3)))
            )",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(resource_type.to_string()),
                match resource_id {
                    Some(id) => LibsqlValue::Integer(id),
                    None => LibsqlValue::Integer(-1),
                },
            ],
        )
        .await?;
    Ok(rows
        .next()
        .await?
        .and_then(|r| r.get::<i64>(0).ok())
        .is_some_and(|v| v != 0))
}

#[derive(Debug, Deserialize)]
pub struct CreateDsarInput {
    pub subject_type: String,
    pub subject_id: i64,
    pub request_type: String,
    pub due_at: Option<String>,
}

pub async fn create_dsar(
    conn: &Connection,
    audit_ctx: &AuditContext,
    org_id: i64,
    user_id: i64,
    input: &CreateDsarInput,
) -> Result<Value, AppError> {
    let st = input.subject_type.trim().to_string();
    let rt = input.request_type.trim().to_string();
    if !matches!(st.as_str(), "user" | "employee" | "client")
        || !matches!(
            rt.as_str(),
            "access" | "export" | "correction" | "erasure" | "restriction" | "consent_withdrawal"
        )
    {
        return Err(AppError::BadRequest(
            "Invalid subject_type or request_type".to_string(),
        ));
    }
    let sid = input.subject_id;
    let due_at = input.due_at.clone();
    let ctx_clone = audit_ctx.clone();
    run_immediate_tx(conn, 3, move |tx| {
        let st = st.clone();
        let rt = rt.clone();
        let due_at = due_at.clone();
        let ctx_inner = ctx_clone.clone();
        Box::pin(async move {
            let mut org_rows = tx
                .query(
                    "SELECT purge_started_at FROM orgs WHERE id = ?1 LIMIT 1",
                    [LibsqlValue::Integer(org_id)],
                )
                .await?;
            if let Some(r) = org_rows.next().await?
                && r.get::<Option<String>>(0)?.is_some_and(|s| !s.is_empty())
            {
                return Err(AppError::Conflict(
                    "Cannot create legal hold after organization purge has started".to_string(),
                ));
            }
            tx.execute(
                "INSERT INTO data_subject_requests \
                 (org_id, subject_type, subject_id, request_type, status, due_at, created_by_user_id) \
                 VALUES (?1, ?2, ?3, ?4, 'requested', COALESCE(?5, datetime('now', '+30 day')), ?6)",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Text(st.clone()),
                    LibsqlValue::Integer(sid),
                    LibsqlValue::Text(rt.clone()),
                    match due_at {
                        Some(d) => LibsqlValue::Text(d),
                        None => LibsqlValue::Null,
                    },
                    LibsqlValue::Integer(user_id),
                ],
            )
            .await?;
            let id = tx.last_insert_rowid();
            let ev = AuditEvent::from_context(
                &ctx_inner,
                "privacy.dsar.created",
                AuditCategory::Privacy,
                "data_subject_request",
                Some(id),
            )
            .with_metadata(json!({
                "subject_type": st,
                "subject_id": sid,
                "request_type": rt,
            }));
            persist_audit_event(tx, &ev).await?;

            let mut out = tx
                .query(
                    "SELECT * FROM data_subject_requests WHERE id = ?",
                    [LibsqlValue::Integer(id)],
                )
                .await?;
            row_to_json(&out.next().await?.unwrap())
        })
    })
    .await
}

pub async fn list_dsars(conn: &Connection, org_id: i64) -> Result<Vec<Value>, AppError> {
    let mut rows = conn
        .query(
            "SELECT * FROM data_subject_requests WHERE org_id = ?1 ORDER BY id DESC LIMIT 200",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

fn is_valid_dsar_transition(from: &str, to: &str) -> bool {
    matches!(
        (from, to),
        ("requested", "identity_verification_pending")
            | ("requested", "verified")
            | ("requested", "rejected")
            | ("requested", "cancelled")
            | ("identity_verification_pending", "verified")
            | ("identity_verification_pending", "rejected")
            | ("identity_verification_pending", "cancelled")
            | ("verified", "under_review")
            | ("verified", "approved")
            | ("verified", "rejected")
            | ("under_review", "approved")
            | ("under_review", "rejected")
            | ("approved", "processing")
            | ("approved", "cancelled")
            | ("processing", "completed")
            | ("processing", "partially_completed")
            | ("processing", "failed")
    )
}

pub async fn transition_dsar(
    conn: &Connection,
    audit_ctx: &AuditContext,
    org_id: i64,
    dsar_id: i64,
    target_status: &str,
    resolution: Option<&str>,
) -> Result<Value, AppError> {
    let target = target_status.trim().to_string();
    let res_text = resolution.map(|s| s.trim().to_string());
    let ctx_clone = audit_ctx.clone();

    run_immediate_tx(conn, 3, move |tx| {
        let target = target.clone();
        let res_text = res_text.clone();
        let ctx_inner = ctx_clone.clone();
        Box::pin(async move {
            let mut rows = tx
                .query(
                    "SELECT status FROM data_subject_requests WHERE id = ?1 AND org_id = ?2 LIMIT 1",
                    [LibsqlValue::Integer(dsar_id), LibsqlValue::Integer(org_id)],
                )
                .await?;
            let current = match rows.next().await? {
                Some(r) => r.get::<String>(0)?,
                None => {
                    return Err(AppError::CustomNotFound(
                        "Data subject request not found".to_string(),
                    ));
                }
            };
            if !is_valid_dsar_transition(&current, &target) {
                return Err(AppError::Conflict(format!(
                    "Invalid DSAR transition from '{current}' to '{target}'"
                )));
            }

            tx.execute(
                "UPDATE data_subject_requests \
                 SET status = ?1, \
                     verified_at = CASE WHEN ?1 = 'verified' THEN COALESCE(verified_at, datetime('now')) ELSE verified_at END, \
                     completed_at = CASE WHEN ?1 IN ('completed','partially_completed','rejected','cancelled') THEN datetime('now') ELSE completed_at END, \
                     resolution = COALESCE(?2, resolution) \
                 WHERE id = ?3 AND org_id = ?4",
                [
                    LibsqlValue::Text(target.clone()),
                    match res_text {
                        Some(r) => LibsqlValue::Text(r),
                        None => LibsqlValue::Null,
                    },
                    LibsqlValue::Integer(dsar_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await?;

            let ev = AuditEvent::from_context(
                &ctx_inner,
                "privacy.dsar.transitioned",
                AuditCategory::Privacy,
                "data_subject_request",
                Some(dsar_id),
            )
            .with_metadata(json!({"from": current, "to": target}));
            persist_audit_event(tx, &ev).await?;

            let mut out = tx
                .query(
                    "SELECT * FROM data_subject_requests WHERE id = ?",
                    [LibsqlValue::Integer(dsar_id)],
                )
                .await?;
            row_to_json(&out.next().await?.unwrap())
        })
    })
    .await
}

/// Generates a subject-scoped JSON export (never includes credentials, raw secrets, or unrelated 3rd-party PII).
/// Requires DSAR to be in `approved` or `processing` state.
pub async fn export_dsar_bundle(
    conn: &Connection,
    audit_ctx: &AuditContext,
    org_id: i64,
    dsar_id: i64,
) -> Result<Value, AppError> {
    let mut rows = conn
        .query(
            "SELECT * FROM data_subject_requests WHERE id = ?1 AND org_id = ?2 LIMIT 1",
            [LibsqlValue::Integer(dsar_id), LibsqlValue::Integer(org_id)],
        )
        .await?;
    let dsar = match rows.next().await? {
        Some(r) => row_to_json(&r)?,
        None => {
            return Err(AppError::CustomNotFound(
                "Data subject request not found".to_string(),
            ));
        }
    };
    let status = dsar.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if !matches!(status, "approved" | "processing" | "completed") {
        return Err(AppError::Conflict(
            "DSAR must be verified and approved before generating or downloading an export"
                .to_string(),
        ));
    }
    let subject_type = dsar
        .get("subject_type")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let subject_id = dsar.get("subject_id").and_then(|v| v.as_i64()).unwrap_or(0);

    let subject_data = match subject_type {
        "employee" => {
            let mut r = conn
                .query(
                    "SELECT id, org_id, name, email, phone, role, department, joining_date, status, nationality, created_at \
                     FROM employees WHERE id = ?1 AND org_id = ?2 LIMIT 1",
                    [LibsqlValue::Integer(subject_id), LibsqlValue::Integer(org_id)],
                )
                .await?;
            match r.next().await? {
                Some(row) => row_to_json(&row)?,
                None => Value::Null,
            }
        }
        "client" => {
            let mut r = conn
                .query(
                    "SELECT id, org_id, name, contact_name, email, phone, address, tax_id, status, created_at \
                     FROM clients WHERE id = ?1 AND org_id = ?2 LIMIT 1",
                    [LibsqlValue::Integer(subject_id), LibsqlValue::Integer(org_id)],
                )
                .await?;
            match r.next().await? {
                Some(row) => row_to_json(&row)?,
                None => Value::Null,
            }
        }
        "user" => {
            let mut r = conn
                .query(
                    "SELECT u.id, u.username, u.email, u.display_name, u.created_at \
                     FROM users u JOIN org_members m ON m.user_id = u.id \
                     WHERE u.id = ?1 AND m.org_id = ?2 LIMIT 1",
                    [
                        LibsqlValue::Integer(subject_id),
                        LibsqlValue::Integer(org_id),
                    ],
                )
                .await?;
            match r.next().await? {
                Some(row) => row_to_json(&row)?,
                None => Value::Null,
            }
        }
        _ => Value::Null,
    };

    let ev = AuditEvent::from_context(
        audit_ctx,
        "privacy.dsar.exported",
        AuditCategory::Privacy,
        "data_subject_request",
        Some(dsar_id),
    )
    .with_metadata(json!({"subject_type": subject_type, "subject_id": subject_id}));
    persist_audit_event(conn, &ev).await?;

    Ok(json!({
        "manifest": {
            "dsar_id": dsar_id,
            "org_id": org_id,
            "subject_type": subject_type,
            "subject_id": subject_id,
            "generated_at": chrono::Utc::now().to_rfc3339(),
            "excludes_credentials_and_third_party_pii": true,
        },
        "subject": subject_data,
    }))
}

/// Executes controlled DSAR erasure/anonymization inside `TransactionBehavior::Immediate`,
/// verifying active legal holds inside the transaction and preserving financial/payroll integrity.
pub async fn execute_dsar_erasure(
    conn: &Connection,
    audit_ctx: &AuditContext,
    org_id: i64,
    dsar_id: i64,
) -> Result<Value, AppError> {
    let ctx_clone = audit_ctx.clone();
    run_immediate_tx(conn, 3, move |tx| {
        let ctx_inner = ctx_clone.clone();
        Box::pin(async move {
            let mut rows = tx
                .query(
                    "SELECT subject_type, subject_id, request_type, status FROM data_subject_requests WHERE id = ?1 AND org_id = ?2 LIMIT 1",
                    [LibsqlValue::Integer(dsar_id), LibsqlValue::Integer(org_id)],
                )
                .await?;
            let dsar = match rows.next().await? {
                Some(r) => row_to_json(&r)?,
                None => {
                    return Err(AppError::CustomNotFound(
                        "Data subject request not found".to_string(),
                    ));
                }
            };
            if dsar.get("request_type").and_then(|v| v.as_str()) != Some("erasure") {
                return Err(AppError::BadRequest(
                    "DSAR is not an erasure request".to_string(),
                ));
            }
            if dsar.get("status").and_then(|v| v.as_str()) != Some("approved") {
                return Err(AppError::Conflict(
                    "DSAR must be in 'approved' state before erasure".to_string(),
                ));
            }
            let subject_type = dsar
                .get("subject_type")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let subject_id = dsar.get("subject_id").and_then(|v| v.as_i64()).unwrap_or(0);

            if has_active_legal_hold_tx(tx, org_id, subject_type, Some(subject_id)).await? {
                return Err(AppError::Conflict(
                    "Erasure blocked by active legal hold".to_string(),
                ));
            }

            let (final_status, resolution) = match subject_type {
                "client" => {
                    // Check if issued invoices exist; preserve financial amounts while anonymizing contact fields
                    let mut inv_rows = tx
                        .query(
                            "SELECT EXISTS(SELECT 1 FROM documents WHERE org_id = ?1 AND client_id = ?2 AND kind = 'invoice' AND status != 'draft')",
                            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(subject_id)],
                        )
                        .await?;
                    let has_issued = inv_rows
                        .next()
                        .await?
                        .and_then(|r| r.get::<i64>(0).ok())
                        .is_some_and(|v| v != 0);
                    let anon_label = format!("Anonymized Client #{subject_id}");
                    tx.execute(
                        "UPDATE clients SET name = ?1, contact_name = '', email = '', phone = '', address = '', notes = '', updated_at = datetime('now') WHERE id = ?2 AND org_id = ?3",
                        [
                            LibsqlValue::Text(anon_label),
                            LibsqlValue::Integer(subject_id),
                            LibsqlValue::Integer(org_id),
                        ],
                    )
                    .await?;
                    let mut draft_rows = tx.query(
                        "SELECT EXISTS(SELECT 1 FROM proforma_drafts WHERE org_id = ?1 AND client_id = ?2) OR EXISTS(SELECT 1 FROM proforma_pdf_uploads WHERE org_id = ?1 AND client_id = ?2 AND state != 'collision') OR EXISTS(SELECT 1 FROM customer_credit_receipts WHERE org_id = ?1 AND client_id = ?2)",
                        [LibsqlValue::Integer(org_id), LibsqlValue::Integer(subject_id)],
                    ).await?;
                    let has_proformas = draft_rows.next().await?.ok_or_else(|| AppError::Internal("Could not inspect proforma snapshots.".into()))?.get::<i64>(0)? != 0;
                    drop(draft_rows);
                    if has_issued || has_proformas {
                        (
                            "partially_completed",
                            "Client contact fields anonymized; financial or proforma records remain and require review.",
                        )
                    } else {
                        ("completed", "Client personal fields anonymized.")
                    }
                }
                "employee" => {
                    let anon_label = format!("Anonymized Employee #{subject_id}");
                    tx.execute(
                        "UPDATE employees SET name = ?1, first_name = '', last_name = '', middle_name = '', preferred_name = '', email = '', phone = '', personal_email = '', alternate_phone = '', address = '', salary = NULL, pii_enc = NULL, national_id = '', passport_number = '', date_of_birth = NULL, meta_json = '{}', updated_at = datetime('now') WHERE id = ?2 AND org_id = ?3",
                        [
                            LibsqlValue::Text(anon_label),
                            LibsqlValue::Integer(subject_id),
                            LibsqlValue::Integer(org_id),
                        ],
                    )
                    .await?;
                    (
                        "partially_completed",
                        "Employee personal PII erased/anonymized; historical payroll ledger amounts retained.",
                    )
                }
                _ => (
                    "partially_completed",
                    "User erasure requires manual review for multi-org/audit obligations.",
                ),
            };

            tx.execute(
                "UPDATE data_subject_requests SET status = ?1, completed_at = datetime('now'), resolution = ?2 WHERE id = ?3 AND org_id = ?4",
                [
                    LibsqlValue::Text(final_status.to_string()),
                    LibsqlValue::Text(resolution.to_string()),
                    LibsqlValue::Integer(dsar_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await?;

            let ev = AuditEvent::from_context(
                &ctx_inner,
                "privacy.dsar.erased",
                AuditCategory::Privacy,
                "data_subject_request",
                Some(dsar_id),
            )
            .with_metadata(json!({
                "subject_type": subject_type,
                "subject_id": subject_id,
                "status": final_status,
            }));
            persist_audit_event(tx, &ev).await?;

            let mut out = tx
                .query(
                    "SELECT * FROM data_subject_requests WHERE id = ?",
                    [LibsqlValue::Integer(dsar_id)],
                )
                .await?;
            row_to_json(&out.next().await?.unwrap())
        })
    })
    .await
}

fn hmac_sha256_hex(key: &[u8], msg: &[u8]) -> String {
    const BLOCK_SIZE: usize = 64;
    let mut k_pad = [0u8; BLOCK_SIZE];
    if key.len() > BLOCK_SIZE {
        let digest = Sha256::digest(key);
        k_pad[..32].copy_from_slice(&digest);
    } else {
        k_pad[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; BLOCK_SIZE];
    let mut opad = [0x5cu8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= k_pad[i];
        opad[i] ^= k_pad[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(msg);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    format!("{:x}", outer.finalize())
}

fn compute_events_root_hash(events: &[Value], prev_root: Option<&str>) -> String {
    let mut hasher = Sha256::new();
    if let Some(pr) = prev_root {
        hasher.update(pr.as_bytes());
    }
    for ev in events {
        let canonical = json!({
            "id": ev.get("id"),
            "org_id": ev.get("org_id"),
            "event_type": ev.get("event_type"),
            "entity_type": ev.get("entity_type"),
            "entity_id": ev.get("entity_id"),
            "payload_json": ev.get("payload_json"),
            "changes_json": ev.get("changes_json"),
            "created_by_user_id": ev.get("created_by_user_id"),
            "outcome": ev.get("outcome"),
            "created_at": ev.get("created_at"),
        });
        if let Ok(s) = serde_json::to_string(&canonical) {
            hasher.update(s.as_bytes());
            hasher.update(b"\n");
        }
    }
    format!("{:x}", hasher.finalize())
}

pub async fn create_audit_checkpoint(
    conn: &Connection,
    org_id: i64,
    signing_key: &str,
    signing_key_id: &str,
) -> Result<Value, AppError> {
    if signing_key.trim().is_empty() {
        return Err(AppError::ServiceUnavailable(
            "AUDIT_SIGNING_KEY is not configured".to_string(),
        ));
    }
    let key_owned = signing_key.to_string();
    let key_id_owned = signing_key_id.to_string();

    run_immediate_tx(conn, 3, move |tx| {
        let key_owned = key_owned.clone();
        let key_id_owned = key_id_owned.clone();
        Box::pin(async move {
            let mut prev_rows = tx
                .query(
                    "SELECT id, last_event_id, root_hash FROM audit_checkpoints WHERE org_id = ?1 ORDER BY id DESC LIMIT 1",
                    [LibsqlValue::Integer(org_id)],
                )
                .await?;
            let (prev_id, after_id, prev_root) = match prev_rows.next().await? {
                Some(r) => (
                    Some(r.get::<i64>(0)?),
                    r.get::<i64>(1)?,
                    Some(r.get::<String>(2)?),
                ),
                None => (None, 0i64, None),
            };

            let mut ev_rows = tx
                .query(
                    "SELECT id, org_id, event_type, entity_type, entity_id, payload_json, changes_json, created_by_user_id, outcome, created_at \
                     FROM events WHERE org_id = ?1 AND id > ?2 ORDER BY id ASC LIMIT 1000",
                    [LibsqlValue::Integer(org_id), LibsqlValue::Integer(after_id)],
                )
                .await?;
            let mut events = Vec::new();
            while let Some(r) = ev_rows.next().await? {
                events.push(row_to_json(&r)?);
            }
            if events.is_empty() {
                return Err(AppError::BadRequest(
                    "No new audit events to checkpoint".to_string(),
                ));
            }
            let first_id = events.first().unwrap().get("id").unwrap().as_i64().unwrap();
            let last_id = events.last().unwrap().get("id").unwrap().as_i64().unwrap();
            let count = events.len() as i64;
            let root_hash = compute_events_root_hash(&events, prev_root.as_deref());
            let sig_payload = format!("v1|{org_id}|{first_id}|{last_id}|{count}|{root_hash}");
            let signature = hmac_sha256_hex(key_owned.as_bytes(), sig_payload.as_bytes());

            tx.execute(
                "INSERT INTO audit_checkpoints \
                 (org_id, first_event_id, last_event_id, event_count, canonical_version, hash_algorithm, root_hash, previous_checkpoint_id, signing_key_id, signature) \
                 VALUES (?1, ?2, ?3, ?4, 1, 'sha256', ?5, ?6, ?7, ?8)",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(first_id),
                    LibsqlValue::Integer(last_id),
                    LibsqlValue::Integer(count),
                    LibsqlValue::Text(root_hash),
                    match prev_id {
                        Some(pid) => LibsqlValue::Integer(pid),
                        None => LibsqlValue::Null,
                    },
                    LibsqlValue::Text(key_id_owned),
                    LibsqlValue::Text(signature),
                ],
            )
            .await?;
            let cp_id = tx.last_insert_rowid();
            let mut out = tx
                .query(
                    "SELECT * FROM audit_checkpoints WHERE id = ?",
                    [LibsqlValue::Integer(cp_id)],
                )
                .await?;
            row_to_json(&out.next().await?.unwrap())
        })
    })
    .await
}

pub async fn verify_audit_checkpoint(
    conn: &Connection,
    org_id: i64,
    checkpoint_id: i64,
    signing_key: &str,
) -> Result<Value, AppError> {
    let mut rows = conn
        .query(
            "SELECT * FROM audit_checkpoints WHERE id = ?1 AND org_id = ?2 LIMIT 1",
            [
                LibsqlValue::Integer(checkpoint_id),
                LibsqlValue::Integer(org_id),
            ],
        )
        .await?;
    let cp = match rows.next().await? {
        Some(r) => row_to_json(&r)?,
        None => {
            return Err(AppError::CustomNotFound(
                "Audit checkpoint not found".to_string(),
            ));
        }
    };
    let first_id = cp
        .get("first_event_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let last_id = cp
        .get("last_event_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let expected_count = cp.get("event_count").and_then(|v| v.as_i64()).unwrap_or(0);
    let expected_root = cp.get("root_hash").and_then(|v| v.as_str()).unwrap_or("");
    let expected_sig = cp.get("signature").and_then(|v| v.as_str()).unwrap_or("");
    let prev_id = cp.get("previous_checkpoint_id").and_then(|v| v.as_i64());

    let prev_root = if let Some(pid) = prev_id {
        let mut pr = conn
            .query(
                "SELECT root_hash FROM audit_checkpoints WHERE id = ?1 AND org_id = ?2 LIMIT 1",
                [LibsqlValue::Integer(pid), LibsqlValue::Integer(org_id)],
            )
            .await?;
        pr.next().await?.and_then(|r| r.get::<String>(0).ok())
    } else {
        None
    };

    let mut ev_rows = conn
        .query(
            "SELECT id, org_id, event_type, entity_type, entity_id, payload_json, changes_json, created_by_user_id, outcome, created_at \
             FROM events WHERE org_id = ?1 AND id >= ?2 AND id <= ?3 ORDER BY id ASC",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(first_id),
                LibsqlValue::Integer(last_id),
            ],
        )
        .await?;
    let mut events = Vec::new();
    while let Some(r) = ev_rows.next().await? {
        events.push(row_to_json(&r)?);
    }

    let count_matches = events.len() as i64 == expected_count;
    let computed_root = compute_events_root_hash(&events, prev_root.as_deref());
    let root_matches: bool = computed_root
        .as_bytes()
        .ct_eq(expected_root.as_bytes())
        .into();
    let sig_payload = format!("v1|{org_id}|{first_id}|{last_id}|{expected_count}|{expected_root}");
    let computed_sig = hmac_sha256_hex(signing_key.as_bytes(), sig_payload.as_bytes());
    let sig_matches: bool = computed_sig
        .as_bytes()
        .ct_eq(expected_sig.as_bytes())
        .into();

    Ok(json!({
        "checkpoint_id": checkpoint_id,
        "valid": count_matches && root_matches && sig_matches,
        "count_matches": count_matches,
        "root_hash_matches": root_matches,
        "signature_matches": sig_matches,
        "observed_event_count": events.len(),
        "expected_event_count": expected_count,
    }))
}

pub async fn list_audit_checkpoints(
    conn: &Connection,
    org_id: i64,
) -> Result<Vec<Value>, AppError> {
    let mut rows = conn
        .query(
            "SELECT * FROM audit_checkpoints WHERE org_id = ?1 ORDER BY id DESC LIMIT 100",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

/// Enqueues a durable object-storage deletion intent inside an `Immediate` DB transaction.
pub async fn enqueue_storage_deletion_intent_tx(
    tx: &Transaction,
    org_id: i64,
    object_key: &str,
    reason: &str,
) -> Result<(), AppError> {
    let key = object_key.trim();
    if key.is_empty() {
        return Ok(());
    }
    tx.execute(
        "INSERT INTO storage_deletion_intents (org_id, object_key, reason, status) \
         VALUES (?1, ?2, ?3, 'pending')",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(key.to_string()),
            LibsqlValue::Text(reason.to_string()),
        ],
    )
    .await?;
    Ok(())
}

/// Idempotently reconciles pending/failed object-storage deletion intents in bounded batches,
/// respecting active legal holds before calling external object storage.
pub async fn reconcile_storage_deletion_intents(
    conn: &Connection,
    storage: &crate::storage::ObjectStorage,
    batch_limit: i64,
) -> Result<Value, AppError> {
    if !storage.configured() {
        return Ok(json!({ "skipped": true, "deleted": 0, "held": 0, "failed": 0 }));
    }
    let limit = batch_limit.clamp(1, 200);
    let mut rows = conn
        .query(
            "SELECT id, org_id, object_key FROM storage_deletion_intents \
             WHERE status IN ('pending', 'failed') AND attempts < 10 \
             ORDER BY id ASC LIMIT ?1",
            [LibsqlValue::Integer(limit)],
        )
        .await?;
    let mut items = Vec::new();
    while let Some(r) = rows.next().await? {
        items.push((r.get::<i64>(0)?, r.get::<i64>(1)?, r.get::<String>(2)?));
    }

    let mut deleted = 0usize;
    let mut held = 0usize;
    let mut failed = 0usize;
    for (id, org_id, key) in items {
        let mut hold_rows = conn
            .query(
                "SELECT EXISTS(SELECT 1 FROM legal_holds WHERE org_id = ?1 AND status = 'active' AND (scope = 'organization' OR resource_type = 'attachments'))",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        let has_hold = hold_rows
            .next()
            .await?
            .and_then(|r| r.get::<i64>(0).ok())
            .is_some_and(|v| v != 0);
        if has_hold {
            conn.execute(
                "UPDATE storage_deletion_intents SET status = 'skipped_legal_hold', completed_at = datetime('now') WHERE id = ?1",
                [LibsqlValue::Integer(id)],
            )
            .await?;
            held += 1;
            continue;
        }

        let tenant_prefix = format!("{org_id}/");
        let import_prefix = format!("orgs/{org_id}/");
        if !(key.starts_with(&tenant_prefix) || key.starts_with(&import_prefix))
            || key.split('/').any(|p| p == "." || p == "..")
        {
            conn.execute(
                "UPDATE storage_deletion_intents SET status = 'failed', attempts = 10, last_error = 'Invalid tenant key' WHERE id = ?1",
                [LibsqlValue::Integer(id)],
            )
            .await?;
            failed += 1;
            continue;
        }

        match storage.delete(&key).await {
            Ok(()) => {
                conn.execute(
                    "UPDATE storage_deletion_intents SET status = 'deleted', attempts = attempts + 1, completed_at = datetime('now') WHERE id = ?1",
                    [LibsqlValue::Integer(id)],
                )
                .await?;
                deleted += 1;
            }
            Err(err) => {
                conn.execute(
                    "UPDATE storage_deletion_intents SET status = 'failed', attempts = attempts + 1, last_error = ?1 WHERE id = ?2",
                    [LibsqlValue::Text(err.to_string()), LibsqlValue::Integer(id)],
                )
                .await?;
                failed += 1;
            }
        }
    }

    Ok(json!({ "deleted": deleted, "held": held, "failed": failed }))
}

/// Idempotently mirrors pending or failed audit checkpoints to external object storage
/// in bounded batches, using deterministic keys and SHA-256 payload checksums.
/// The database `audit_checkpoints` table remains authoritative.
pub async fn mirror_audit_checkpoints(
    conn: &Connection,
    storage: &crate::storage::ObjectStorage,
    batch_limit: i64,
) -> Result<Value, AppError> {
    if !storage.configured() {
        return Ok(json!({ "skipped": true, "mirrored": 0, "failed": 0 }));
    }
    let limit = batch_limit.clamp(1, 200);
    let mut rows = conn
        .query(
            "SELECT id, org_id, first_event_id, last_event_id, event_count, canonical_version, \
             hash_algorithm, root_hash, previous_checkpoint_id, signing_key_id, \
             signature, created_at, mirror_object_key, mirror_sha256 \
             FROM audit_checkpoints \
             WHERE mirror_status IN ('pending', 'failed') AND mirror_attempts < 10 \
             ORDER BY id ASC LIMIT ?1",
            [LibsqlValue::Integer(limit)],
        )
        .await?;

    struct PendingCp {
        id: i64,
        org_id: i64,
        first_event_id: i64,
        last_event_id: i64,
        event_count: i64,
        canonical_version: i64,
        hash_algorithm: String,
        root_hash: String,
        previous_checkpoint_id: Option<i64>,
        signing_key_id: String,
        signature: String,
        created_at: String,
        existing_key: Option<String>,
        existing_sha256: Option<String>,
    }

    let mut items = Vec::new();
    while let Some(r) = rows.next().await? {
        items.push(PendingCp {
            id: r.get(0)?,
            org_id: r.get(1)?,
            first_event_id: r.get(2)?,
            last_event_id: r.get(3)?,
            event_count: r.get(4)?,
            canonical_version: r.get(5)?,
            hash_algorithm: r.get(6)?,
            root_hash: r.get(7)?,
            previous_checkpoint_id: r.get(8)?,
            signing_key_id: r.get(9)?,
            signature: r.get(10)?,
            created_at: r.get(11)?,
            existing_key: r.get(12)?,
            existing_sha256: r.get(13)?,
        });
    }
    drop(rows);

    let mut mirrored = 0usize;
    let mut failed = 0usize;
    for item in items {
        let key = format!(
            "{}/audit-checkpoints/cp-{}-v{}.json",
            item.org_id, item.id, item.canonical_version
        );
        if let Some(prev_key) = item.existing_key.as_deref()
            && prev_key != key
        {
            conn.execute(
                "UPDATE audit_checkpoints SET mirror_status = 'failed', mirror_attempts = 10, \
                 mirror_last_error = 'Conflicting mirror_object_key' \
                 WHERE id = ?1 AND mirror_status != 'mirrored'",
                [LibsqlValue::Integer(item.id)],
            )
            .await?;
            failed += 1;
            continue;
        }

        let payload = json!({
            "id": item.id,
            "org_id": item.org_id,
            "first_event_id": item.first_event_id,
            "last_event_id": item.last_event_id,
            "event_count": item.event_count,
            "canonical_version": item.canonical_version,
            "hash_algorithm": item.hash_algorithm,
            "root_hash": item.root_hash,
            "previous_checkpoint_id": item.previous_checkpoint_id,
            "signing_key_id": item.signing_key_id,
            "signature": item.signature,
            "created_at": item.created_at,
        });
        let bytes = serde_json::to_vec(&payload)
            .map_err(|e| AppError::Internal(format!("Checkpoint serialization failed: {e}")))?;
        let digest = Sha256::digest(&bytes);
        let sha256_hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();

        if let Some(prev_sha) = item.existing_sha256.as_deref()
            && prev_sha != sha256_hex
        {
            conn.execute(
                "UPDATE audit_checkpoints SET mirror_status = 'failed', mirror_attempts = 10, \
                 mirror_last_error = 'Conflicting checkpoint payload checksum' \
                 WHERE id = ?1 AND mirror_status != 'mirrored'",
                [LibsqlValue::Integer(item.id)],
            )
            .await?;
            failed += 1;
            continue;
        }

        match storage
            .upload_if_absent(&key, bytes, "application/json")
            .await
        {
            Ok(crate::storage::UploadIfAbsentOutcome::Created) => {
                conn.execute(
                    "UPDATE audit_checkpoints \
                     SET mirror_status = 'mirrored', mirror_object_key = ?1, mirror_sha256 = ?2, \
                         mirror_attempts = mirror_attempts + 1, mirror_last_error = NULL, \
                         mirrored_at = datetime('now') \
                     WHERE id = ?3 AND mirror_status != 'mirrored'",
                    [
                        LibsqlValue::Text(key),
                        LibsqlValue::Text(sha256_hex),
                        LibsqlValue::Integer(item.id),
                    ],
                )
                .await?;
                mirrored += 1;
            }
            Ok(crate::storage::UploadIfAbsentOutcome::AlreadyExists) => {
                match storage.download(&key).await {
                    Ok((existing_bytes, _)) => {
                        let existing_digest = Sha256::digest(&existing_bytes);
                        let existing_sha: String =
                            existing_digest.iter().map(|b| format!("{b:02x}")).collect();
                        if existing_sha == sha256_hex {
                            conn.execute(
                                "UPDATE audit_checkpoints \
                                 SET mirror_status = 'mirrored', mirror_object_key = ?1, mirror_sha256 = ?2, \
                                     mirror_attempts = mirror_attempts + 1, mirror_last_error = NULL, \
                                     mirrored_at = datetime('now') \
                                 WHERE id = ?3 AND mirror_status != 'mirrored'",
                                [
                                    LibsqlValue::Text(key),
                                    LibsqlValue::Text(sha256_hex),
                                    LibsqlValue::Integer(item.id),
                                ],
                            )
                            .await?;
                            mirrored += 1;
                        } else {
                            tracing::error!(
                                checkpoint_id = item.id,
                                org_id = item.org_id,
                                "audit_checkpoint_mirror_checksum_conflict"
                            );
                            conn.execute(
                                "UPDATE audit_checkpoints \
                                 SET mirror_status = 'failed', mirror_attempts = 10, \
                                     mirror_last_error = 'Conflicting object already exists in storage (checksum mismatch)' \
                                 WHERE id = ?1 AND mirror_status != 'mirrored'",
                                [LibsqlValue::Integer(item.id)],
                            )
                            .await?;
                            failed += 1;
                        }
                    }
                    Err(err) => {
                        let err_msg: String = err
                            .to_string()
                            .chars()
                            .filter(|c| !c.is_control())
                            .take(300)
                            .collect();
                        conn.execute(
                            "UPDATE audit_checkpoints \
                             SET mirror_status = 'failed', mirror_attempts = mirror_attempts + 1, \
                                 mirror_last_error = ?1 \
                             WHERE id = ?2 AND mirror_status != 'mirrored'",
                            [LibsqlValue::Text(err_msg), LibsqlValue::Integer(item.id)],
                        )
                        .await?;
                        failed += 1;
                    }
                }
            }
            Err(err) => {
                let err_msg: String = err
                    .to_string()
                    .chars()
                    .filter(|c| !c.is_control())
                    .take(300)
                    .collect();
                conn.execute(
                    "UPDATE audit_checkpoints \
                     SET mirror_status = 'failed', mirror_attempts = mirror_attempts + 1, \
                         mirror_last_error = ?1 \
                     WHERE id = ?2 AND mirror_status != 'mirrored'",
                    [LibsqlValue::Text(err_msg), LibsqlValue::Integer(item.id)],
                )
                .await?;
                let mut att_rows = conn
                    .query(
                        "SELECT mirror_attempts FROM audit_checkpoints WHERE id = ?1",
                        [LibsqlValue::Integer(item.id)],
                    )
                    .await?;
                if let Some(ar) = att_rows.next().await?
                    && ar.get::<i64>(0).unwrap_or(0) >= 10
                {
                    tracing::error!(
                        checkpoint_id = item.id,
                        org_id = item.org_id,
                        attempts = 10,
                        "audit_checkpoint_mirror_exhausted"
                    );
                }
                failed += 1;
            }
        }
    }

    Ok(json!({ "mirrored": mirrored, "failed": failed }))
}

/// Returns operational mirror health counts (pending, failed, exhausted, mirrored).
pub async fn audit_checkpoint_mirror_health(
    conn: &Connection,
    org_id: Option<i64>,
) -> Result<Value, AppError> {
    let (sql, params) = if let Some(oid) = org_id {
        (
            "SELECT \
             COALESCE(SUM(CASE WHEN mirror_status = 'pending' THEN 1 ELSE 0 END), 0), \
             COALESCE(SUM(CASE WHEN mirror_status = 'failed' AND mirror_attempts < 10 THEN 1 ELSE 0 END), 0), \
             COALESCE(SUM(CASE WHEN mirror_status = 'failed' AND mirror_attempts >= 10 THEN 1 ELSE 0 END), 0), \
             COALESCE(SUM(CASE WHEN mirror_status = 'mirrored' THEN 1 ELSE 0 END), 0) \
             FROM audit_checkpoints WHERE org_id = ?1",
            vec![LibsqlValue::Integer(oid)],
        )
    } else {
        (
            "SELECT \
             COALESCE(SUM(CASE WHEN mirror_status = 'pending' THEN 1 ELSE 0 END), 0), \
             COALESCE(SUM(CASE WHEN mirror_status = 'failed' AND mirror_attempts < 10 THEN 1 ELSE 0 END), 0), \
             COALESCE(SUM(CASE WHEN mirror_status = 'failed' AND mirror_attempts >= 10 THEN 1 ELSE 0 END), 0), \
             COALESCE(SUM(CASE WHEN mirror_status = 'mirrored' THEN 1 ELSE 0 END), 0) \
             FROM audit_checkpoints",
            vec![],
        )
    };
    let mut rows = conn.query(sql, params).await?;
    let r = rows
        .next()
        .await?
        .ok_or_else(|| AppError::Internal("Mirror health query failed".into()))?;
    Ok(json!({
        "pending": r.get::<i64>(0)?,
        "failed_retrying": r.get::<i64>(1)?,
        "exhausted": r.get::<i64>(2)?,
        "mirrored": r.get::<i64>(3)?
    }))
}

/// Resets an exhausted/failed audit checkpoint mirror back to `pending` so operators can recover it.
pub async fn retry_audit_checkpoint_mirror(
    conn: &Connection,
    org_id: i64,
    checkpoint_id: i64,
) -> Result<Value, AppError> {
    let status = {
        let mut rows = conn
            .query(
                "SELECT mirror_status FROM audit_checkpoints WHERE id = ?1 AND org_id = ?2",
                [
                    LibsqlValue::Integer(checkpoint_id),
                    LibsqlValue::Integer(org_id),
                ],
            )
            .await?;
        let Some(r) = rows.next().await? else {
            return Err(AppError::ResourceNotFound);
        };
        r.get::<String>(0)?
    };
    if status == "mirrored" {
        return Ok(json!({ "id": checkpoint_id, "mirror_status": "mirrored", "retried": false }));
    }
    conn.execute(
        "UPDATE audit_checkpoints \
         SET mirror_status = 'pending', mirror_attempts = 0, mirror_last_error = NULL \
         WHERE id = ?1 AND org_id = ?2 AND mirror_status != 'mirrored'",
        [
            LibsqlValue::Integer(checkpoint_id),
            LibsqlValue::Integer(org_id),
        ],
    )
    .await?;
    Ok(json!({ "id": checkpoint_id, "mirror_status": "pending", "retried": true }))
}
