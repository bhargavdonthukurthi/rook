use crate::audit::{AuditCategory, AuditContext, AuditEvent, persist_audit_event};
use crate::db::row::row_to_json;
use crate::db::tx::run_immediate_tx;
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Debug, Default, Deserialize)]
pub struct AuditEventQuery {
    pub cursor: Option<i64>,
    pub limit: Option<i64>,
    pub action: Option<String>,
    pub category: Option<String>,
    pub outcome: Option<String>,
    pub resource_type: Option<String>,
    pub resource_id: Option<i64>,
    pub actor_id: Option<i64>,
    pub since: Option<String>,
    pub until: Option<String>,
}

pub async fn list_audit_events_paginated(
    conn: &Connection,
    org_id: i64,
    q: &AuditEventQuery,
) -> Result<Value, AppError> {
    let limit = q.limit.unwrap_or(50).clamp(1, 100);
    let fetch_limit = limit + 1;

    let mut sql = String::from(
        "SELECT e.id, e.org_id, e.event_type, e.entity_type, e.entity_id, e.payload_json, \
                e.created_by_user_id, u.display_name AS actor_name, e.ip_address, e.user_agent, \
                e.request_id, e.correlation_id, e.actor_type, e.session_id, e.source, \
                e.category, e.outcome, e.changes_json, e.schema_version, e.created_at \
         FROM events e \
         LEFT JOIN users u ON u.id = e.created_by_user_id \
         WHERE e.org_id = ?",
    );
    let mut args = vec![LibsqlValue::Integer(org_id)];

    if let Some(cursor) = q.cursor.filter(|&c| c > 0) {
        sql.push_str(" AND e.id < ?");
        args.push(LibsqlValue::Integer(cursor));
    }
    if let Some(action) = q.action.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND e.event_type = ?");
        args.push(LibsqlValue::Text(action.to_string()));
    }
    if let Some(cat) = q
        .category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        sql.push_str(" AND e.category = ?");
        args.push(LibsqlValue::Text(cat.to_string()));
    }
    if let Some(out) = q
        .outcome
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        sql.push_str(" AND e.outcome = ?");
        args.push(LibsqlValue::Text(out.to_string()));
    }
    if let Some(rt) = q
        .resource_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        sql.push_str(" AND e.entity_type = ?");
        args.push(LibsqlValue::Text(rt.to_string()));
    }
    if let Some(rid) = q.resource_id {
        sql.push_str(" AND e.entity_id = ?");
        args.push(LibsqlValue::Integer(rid));
    }
    if let Some(aid) = q.actor_id {
        sql.push_str(" AND e.created_by_user_id = ?");
        args.push(LibsqlValue::Integer(aid));
    }
    if let Some(since) = q.since.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND substr(e.created_at, 1, 10) >= ?");
        args.push(LibsqlValue::Text(since.to_string()));
    }
    if let Some(until) = q.until.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND substr(e.created_at, 1, 10) <= ?");
        args.push(LibsqlValue::Text(until.to_string()));
    }

    sql.push_str(" ORDER BY e.id DESC LIMIT ?");
    args.push(LibsqlValue::Integer(fetch_limit));

    let mut rows = conn.query(&sql, args).await?;
    let mut items = Vec::new();
    while let Some(r) = rows.next().await? {
        let mut j = row_to_json(&r)?;
        if let Some(obj) = j.as_object_mut() {
            let changes_parsed = obj
                .get("changes_json")
                .and_then(|v| v.as_str())
                .and_then(|s| serde_json::from_str::<Value>(s).ok())
                .unwrap_or(Value::Null);
            let payload_parsed = obj
                .get("payload_json")
                .and_then(|v| v.as_str())
                .and_then(|s| serde_json::from_str::<Value>(s).ok())
                .unwrap_or_else(|| json!({}));
            obj.insert("changes".to_string(), changes_parsed);
            obj.insert("metadata".to_string(), payload_parsed);
        }
        items.push(j);
    }

    let has_more = items.len() > limit as usize;
    if has_more {
        items.truncate(limit as usize);
    }
    let next_cursor = if has_more {
        items
            .last()
            .and_then(|v| v.get("id").and_then(|id| id.as_i64()))
    } else {
        None
    };

    Ok(json!({
        "data": items,
        "next_cursor": next_cursor,
        "has_more": has_more,
    }))
}

#[derive(Debug, Deserialize)]
pub struct LegalDocumentInput {
    pub document_type: String,
    pub version: String,
    pub locale: Option<String>,
    pub jurisdiction: Option<String>,
    pub title: Option<String>,
    pub content_reference: String,
    pub content_hash: String,
    pub status: Option<String>,
    pub effective_at: Option<String>,
}

pub async fn upsert_legal_document(
    conn: &Connection,
    admin_user_id: i64,
    input: &LegalDocumentInput,
) -> Result<Value, AppError> {
    let doc_type = input.document_type.trim().to_string();
    let version = input.version.trim().to_string();
    let locale = input
        .locale
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("en")
        .to_string();
    let jurisdiction = input
        .jurisdiction
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("global")
        .to_string();
    let content_ref = input.content_reference.trim().to_string();
    let content_hash = input.content_hash.trim().to_string();
    let title = input.title.as_deref().unwrap_or("").trim().to_string();
    let status = input
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("draft")
        .to_string();

    if doc_type.is_empty()
        || version.is_empty()
        || content_ref.is_empty()
        || content_hash.is_empty()
    {
        return Err(AppError::BadRequest(
            "document_type, version, content_reference, and content_hash are required".to_string(),
        ));
    }
    if !matches!(status.as_str(), "draft" | "published") {
        return Err(AppError::BadRequest(
            "status must be 'draft' or 'published'".to_string(),
        ));
    }

    let effective_at = input.effective_at.clone();
    run_immediate_tx(conn, 3, move |tx| {
        let doc_type = doc_type.clone();
        let version = version.clone();
        let locale = locale.clone();
        let jurisdiction = jurisdiction.clone();
        let content_ref = content_ref.clone();
        let content_hash = content_hash.clone();
        let title = title.clone();
        let status = status.clone();
        let effective_at = effective_at.clone();
        Box::pin(async move {
            let mut existing_rows = tx
                .query(
                    "SELECT id, status FROM legal_documents \
                     WHERE document_type = ?1 AND version = ?2 AND locale = ?3 AND jurisdiction = ?4 LIMIT 1",
                    [
                        LibsqlValue::Text(doc_type.clone()),
                        LibsqlValue::Text(version.clone()),
                        LibsqlValue::Text(locale.clone()),
                        LibsqlValue::Text(jurisdiction.clone()),
                    ],
                )
                .await?;
            if let Some(row) = existing_rows.next().await? {
                let existing_id = row.get::<i64>(0)?;
                let existing_status = row.get::<String>(1)?;
                if existing_status == "published" {
                    return Err(AppError::Conflict(
                        "Published legal document versions are immutable".to_string(),
                    ));
                }
                tx.execute(
                    "UPDATE legal_documents \
                     SET title = ?1, content_reference = ?2, content_hash = ?3, status = ?4, \
                         effective_at = ?5, \
                         published_at = CASE WHEN ?4 = 'published' THEN datetime('now') ELSE published_at END \
                     WHERE id = ?6 AND status = 'draft'",
                    [
                        LibsqlValue::Text(title),
                        LibsqlValue::Text(content_ref),
                        LibsqlValue::Text(content_hash),
                        LibsqlValue::Text(status),
                        match effective_at {
                            Some(e) => LibsqlValue::Text(e),
                            None => LibsqlValue::Null,
                        },
                        LibsqlValue::Integer(existing_id),
                    ],
                )
                .await?;
                let mut out = tx
                    .query(
                        "SELECT * FROM legal_documents WHERE id = ?",
                        [LibsqlValue::Integer(existing_id)],
                    )
                    .await?;
                return row_to_json(&out.next().await?.unwrap());
            }

            tx.execute(
                "INSERT INTO legal_documents \
                 (document_type, version, locale, jurisdiction, title, content_reference, content_hash, status, effective_at, published_at, created_by_user_id) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, CASE WHEN ?8 = 'published' THEN datetime('now') ELSE NULL END, ?10)",
                [
                    LibsqlValue::Text(doc_type),
                    LibsqlValue::Text(version),
                    LibsqlValue::Text(locale),
                    LibsqlValue::Text(jurisdiction),
                    LibsqlValue::Text(title),
                    LibsqlValue::Text(content_ref),
                    LibsqlValue::Text(content_hash),
                    LibsqlValue::Text(status),
                    match effective_at {
                        Some(e) => LibsqlValue::Text(e),
                        None => LibsqlValue::Null,
                    },
                    LibsqlValue::Integer(admin_user_id),
                ],
            )
            .await?;
            let id = tx.last_insert_rowid();
            let mut out = tx
                .query(
                    "SELECT * FROM legal_documents WHERE id = ?",
                    [LibsqlValue::Integer(id)],
                )
                .await?;
            row_to_json(&out.next().await?.unwrap())
        })
    })
    .await
}

pub async fn list_published_legal_documents(conn: &Connection) -> Result<Vec<Value>, AppError> {
    let mut rows = conn
        .query(
            "SELECT id, document_type, version, locale, jurisdiction, title, content_reference, \
                    content_hash, status, published_at, effective_at, created_at \
             FROM legal_documents WHERE status = 'published' ORDER BY published_at DESC, id DESC",
            (),
        )
        .await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

pub async fn record_legal_acceptance(
    conn: &Connection,
    audit_ctx: &AuditContext,
    legal_document_id: i64,
    user_id: i64,
    org_id: Option<i64>,
    acceptance_scope: &str,
    document_hash: &str,
) -> Result<Value, AppError> {
    if !matches!(acceptance_scope, "user" | "organization") {
        return Err(AppError::BadRequest(
            "acceptance_scope must be 'user' or 'organization'".to_string(),
        ));
    }
    if acceptance_scope == "organization" && org_id.is_none() {
        return Err(AppError::BadRequest(
            "org_id is required for organization acceptance".to_string(),
        ));
    }
    let hash_owned = document_hash.trim().to_string();
    let scope_owned = acceptance_scope.to_string();
    let ctx_clone = audit_ctx.clone();

    run_immediate_tx(conn, 3, move |tx| {
        let hash_owned = hash_owned.clone();
        let scope_owned = scope_owned.clone();
        let ctx_inner = ctx_clone.clone();
        Box::pin(async move {
            let mut doc_rows = tx
                .query(
                    "SELECT id, status, content_hash, document_type, version FROM legal_documents WHERE id = ? LIMIT 1",
                    [LibsqlValue::Integer(legal_document_id)],
                )
                .await?;
            let doc = match doc_rows.next().await? {
                Some(r) => row_to_json(&r)?,
                None => {
                    return Err(AppError::CustomNotFound(
                        "Legal document not found".to_string(),
                    ));
                }
            };
            if doc.get("status").and_then(|v| v.as_str()) != Some("published") {
                return Err(AppError::BadRequest(
                    "Only published legal documents can be accepted".to_string(),
                ));
            }
            let expected_hash = doc.get("content_hash").and_then(|v| v.as_str()).unwrap_or("");
            if expected_hash != hash_owned {
                return Err(AppError::Conflict(
                    "Provided document_hash does not match the published legal document".to_string(),
                ));
            }

            tx.execute(
                "INSERT INTO legal_acceptances \
                 (legal_document_id, user_id, org_id, acceptance_scope, acceptance_method, document_hash, request_id) \
                 VALUES (?1, ?2, ?3, ?4, 'explicit_ui', ?5, ?6)",
                [
                    LibsqlValue::Integer(legal_document_id),
                    LibsqlValue::Integer(user_id),
                    match org_id {
                        Some(oid) => LibsqlValue::Integer(oid),
                        None => LibsqlValue::Null,
                    },
                    LibsqlValue::Text(scope_owned.clone()),
                    LibsqlValue::Text(hash_owned.clone()),
                    match ctx_inner.request_id.as_deref() {
                        Some(rid) => LibsqlValue::Text(rid.to_string()),
                        None => LibsqlValue::Null,
                    },
                ],
            )
            .await?;
            let acc_id = tx.last_insert_rowid();

            let mut ev_ctx = ctx_inner.with_user(user_id, None);
            ev_ctx.org_id = org_id;
            let ev = AuditEvent::from_context(
                &ev_ctx,
                "privacy.legal.accepted",
                AuditCategory::Privacy,
                "legal_acceptance",
                Some(acc_id),
            )
            .with_metadata(json!({
                "legal_document_id": legal_document_id,
                "document_type": doc.get("document_type"),
                "version": doc.get("version"),
                "acceptance_scope": scope_owned,
                "document_hash": hash_owned,
            }));
            persist_audit_event(tx, &ev).await?;

            let mut out = tx
                .query(
                    "SELECT * FROM legal_acceptances WHERE id = ?",
                    [LibsqlValue::Integer(acc_id)],
                )
                .await?;
            row_to_json(&out.next().await?.unwrap())
        })
    })
    .await
}

pub async fn list_org_legal_acceptances(
    conn: &Connection,
    org_id: i64,
) -> Result<Vec<Value>, AppError> {
    let mut rows = conn
        .query(
            "SELECT la.*, ld.document_type, ld.version, ld.title, u.display_name AS actor_name \
             FROM legal_acceptances la \
             JOIN legal_documents ld ON ld.id = la.legal_document_id \
             LEFT JOIN users u ON u.id = la.user_id \
             WHERE la.org_id = ?1 \
             ORDER BY la.id DESC LIMIT 200",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

#[derive(Debug, Deserialize)]
pub struct ConsentInput {
    pub purpose: String,
    pub policy_version: Option<String>,
    pub status: String,
    pub org_id: Option<i64>,
}

pub async fn record_user_consent(
    conn: &Connection,
    audit_ctx: &AuditContext,
    user_id: i64,
    input: &ConsentInput,
) -> Result<Value, AppError> {
    let purpose = input.purpose.trim().to_string();
    let status = input.status.trim().to_string();
    let policy_version = input
        .policy_version
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("1")
        .to_string();
    if purpose.is_empty() || !matches!(status.as_str(), "granted" | "withdrawn") {
        return Err(AppError::BadRequest(
            "purpose and status ('granted' | 'withdrawn') are required".to_string(),
        ));
    }
    let org_id = input.org_id;
    let ctx_clone = audit_ctx.clone();

    run_immediate_tx(conn, 3, move |tx| {
        let purpose = purpose.clone();
        let status = status.clone();
        let policy_version = policy_version.clone();
        let ctx_inner = ctx_clone.clone();
        Box::pin(async move {
            tx.execute(
                "INSERT INTO consent_records \
                 (subject_type, subject_id, org_id, purpose, policy_version, status, source, actor_user_id, request_id) \
                 VALUES ('user', ?1, ?2, ?3, ?4, ?5, 'web', ?1, ?6)",
                [
                    LibsqlValue::Integer(user_id),
                    match org_id {
                        Some(oid) => LibsqlValue::Integer(oid),
                        None => LibsqlValue::Null,
                    },
                    LibsqlValue::Text(purpose.clone()),
                    LibsqlValue::Text(policy_version.clone()),
                    LibsqlValue::Text(status.clone()),
                    match ctx_inner.request_id.as_deref() {
                        Some(rid) => LibsqlValue::Text(rid.to_string()),
                        None => LibsqlValue::Null,
                    },
                ],
            )
            .await?;
            let id = tx.last_insert_rowid();

            let mut ev_ctx = ctx_inner.with_user(user_id, None);
            ev_ctx.org_id = org_id;
            let action = if status == "granted" {
                "privacy.consent.recorded"
            } else {
                "privacy.consent.withdrawn"
            };
            let ev = AuditEvent::from_context(
                &ev_ctx,
                action,
                AuditCategory::Privacy,
                "consent_record",
                Some(id),
            )
            .with_metadata(json!({
                "purpose": purpose,
                "policy_version": policy_version,
                "status": status,
            }));
            persist_audit_event(tx, &ev).await?;

            let mut out = tx
                .query(
                    "SELECT * FROM consent_records WHERE id = ?",
                    [LibsqlValue::Integer(id)],
                )
                .await?;
            row_to_json(&out.next().await?.unwrap())
        })
    })
    .await
}

pub async fn list_user_consents(conn: &Connection, user_id: i64) -> Result<Value, AppError> {
    let mut rows = conn
        .query(
            "SELECT * FROM consent_records WHERE subject_type = 'user' AND subject_id = ?1 \
             ORDER BY id DESC LIMIT 200",
            [LibsqlValue::Integer(user_id)],
        )
        .await?;
    let mut history = Vec::new();
    let mut current = serde_json::Map::new();
    while let Some(r) = rows.next().await? {
        let j = row_to_json(&r)?;
        if let Some(purpose) = j.get("purpose").and_then(|v| v.as_str())
            && !current.contains_key(purpose)
        {
            current.insert(
                purpose.to_string(),
                j.get("status").cloned().unwrap_or(Value::Null),
            );
        }
        history.push(j);
    }
    Ok(json!({
        "current": Value::Object(current),
        "history": history,
    }))
}
