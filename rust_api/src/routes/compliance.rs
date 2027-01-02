use crate::audit::AuditContext;
use crate::auth::{CurrentUser, OrgContext};
use crate::db::compliance::{
    AuditEventQuery, ConsentInput, LegalDocumentInput, list_audit_events_paginated,
    list_org_legal_acceptances, list_published_legal_documents, list_user_consents,
    record_legal_acceptance, record_user_consent, upsert_legal_document,
};
use crate::db::governance::{
    CreateDsarInput, LegalHoldInput, RetentionPolicyInput, create_audit_checkpoint, create_dsar,
    create_legal_hold, create_retention_policy, dry_run_retention, execute_dsar_erasure,
    export_dsar_bundle, list_audit_checkpoints, list_dsars, list_legal_holds,
    list_retention_policies, release_legal_hold, transition_dsar, verify_audit_checkpoint,
};
use crate::error::AppError;
use crate::state::AppState;
use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::Deserialize;
use serde_json::{Value, json};

fn require_audit_read(ctx: &OrgContext) -> Result<(), AppError> {
    ctx.require_manage()?;
    if let Some(ref scopes) = ctx.api_key_scopes {
        if !scopes.contains("admin") && !scopes.contains("audit:read") {
            return Err(AppError::Forbidden);
        }
    }
    Ok(())
}

pub async fn list_org_audit_events(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<AuditEventQuery>,
) -> Result<Json<Value>, AppError> {
    require_audit_read(&ctx)?;
    let conn = state.conn()?;
    let page = list_audit_events_paginated(&conn, ctx.org_id, &query).await?;
    Ok(Json(page))
}

pub async fn admin_list_legal_documents(
    State(state): State<AppState>,
    _admin: crate::admin_auth::PlatformAdminContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let docs = list_published_legal_documents(&conn).await?;
    Ok(Json(json!({ "documents": docs })))
}

pub async fn admin_upsert_legal_document(
    State(state): State<AppState>,
    admin: crate::admin_auth::PlatformAdminContext,
    Json(payload): Json<LegalDocumentInput>,
) -> Result<Json<Value>, AppError> {
    admin.require_tenant_write()?;
    let conn = state.conn()?;
    let doc = upsert_legal_document(&conn, admin.user_id, &payload).await?;
    Ok(Json(doc))
}

pub async fn get_published_legal_documents(
    State(state): State<AppState>,
    _user: CurrentUser,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let docs = list_published_legal_documents(&conn).await?;
    Ok(Json(json!({ "documents": docs })))
}

#[derive(Debug, Deserialize)]
pub struct AcceptLegalRequest {
    pub org_id: Option<i64>,
    pub acceptance_scope: String,
    pub document_hash: String,
}

async fn require_org_membership(
    conn: &libsql::Connection,
    org_id: i64,
    user_id: i64,
    is_super_admin: bool,
    require_manager: bool,
) -> Result<(), AppError> {
    if is_super_admin {
        return Ok(());
    }
    let mut rows = conn
        .query(
            "SELECT role FROM org_members WHERE org_id = ?1 AND user_id = ?2 LIMIT 1",
            [
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(user_id),
            ],
        )
        .await?;
    let role = match rows.next().await? {
        Some(r) => r.get::<String>(0)?,
        None => return Err(AppError::Forbidden),
    };
    if require_manager && !matches!(role.as_str(), "owner" | "admin") {
        return Err(AppError::Forbidden);
    }
    Ok(())
}

pub async fn accept_legal_document(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    user: CurrentUser,
    Path(doc_id): Path<i64>,
    Json(payload): Json<AcceptLegalRequest>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    if payload.acceptance_scope == "organization" {
        let org_id = payload.org_id.ok_or_else(|| {
            AppError::BadRequest("org_id is required for organization acceptance".to_string())
        })?;
        require_org_membership(&conn, org_id, user.user_id, user.is_super_admin, true).await?;
    } else if let Some(org_id) = payload.org_id {
        require_org_membership(&conn, org_id, user.user_id, user.is_super_admin, false).await?;
    }

    let record = record_legal_acceptance(
        &conn,
        &audit_ctx,
        doc_id,
        user.user_id,
        payload.org_id,
        &payload.acceptance_scope,
        &payload.document_hash,
    )
    .await?;
    Ok(Json(record))
}

pub async fn list_org_acceptances(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    let acceptances = list_org_legal_acceptances(&conn, ctx.org_id).await?;
    Ok(Json(json!({ "acceptances": acceptances })))
}

pub async fn post_consent(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    user: CurrentUser,
    Json(payload): Json<ConsentInput>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    if let Some(org_id) = payload.org_id {
        require_org_membership(&conn, org_id, user.user_id, user.is_super_admin, false).await?;
    }
    let record = record_user_consent(&conn, &audit_ctx, user.user_id, &payload).await?;
    Ok(Json(record))
}

pub async fn get_consents(
    State(state): State<AppState>,
    user: CurrentUser,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let result = list_user_consents(&conn, user.user_id).await?;
    Ok(Json(result))
}

// --- P2 Governance Routes ---

fn audit_signing_key() -> (String, String) {
    let key = std::env::var("AUDIT_SIGNING_KEY")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_default();
    let key_id = std::env::var("AUDIT_SIGNING_KEY_ID")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "v1-default".to_string());
    (key, key_id)
}

pub async fn get_retention_policies(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    let policies = list_retention_policies(&conn, ctx.org_id).await?;
    Ok(Json(
        json!({ "policies": policies, "auto_deletion_enabled": false }),
    ))
}

pub async fn post_retention_policy(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Json(payload): Json<RetentionPolicyInput>,
) -> Result<Json<Value>, AppError> {
    ctx.require_role(&["owner"])?;
    let conn = state.conn()?;
    let actx = audit_ctx.with_org_context(&ctx, None);
    let policy = create_retention_policy(&conn, &actx, ctx.org_id, ctx.user_id, &payload).await?;
    Ok(Json(policy))
}

pub async fn get_retention_dry_run(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    let result = dry_run_retention(&conn, ctx.org_id).await?;
    Ok(Json(result))
}

pub async fn get_legal_holds(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    let holds = list_legal_holds(&conn, ctx.org_id, None).await?;
    Ok(Json(json!({ "holds": holds })))
}

pub async fn post_legal_hold(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Json(payload): Json<LegalHoldInput>,
) -> Result<Json<Value>, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    let actx = audit_ctx.with_org_context(&ctx, None);
    let hold = create_legal_hold(&conn, &actx, ctx.org_id, ctx.user_id, &payload).await?;
    Ok(Json(hold))
}

#[derive(Debug, Deserialize)]
pub struct ReleaseLegalHoldRequest {
    pub release_reason: String,
}

pub async fn post_release_legal_hold(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Path((_org_id, hold_id)): Path<(i64, i64)>,
    Json(payload): Json<ReleaseLegalHoldRequest>,
) -> Result<Json<Value>, AppError> {
    ctx.require_role(&["owner"])?;
    let conn = state.conn()?;
    let actx = audit_ctx.with_org_context(&ctx, None);
    let hold = release_legal_hold(
        &conn,
        &actx,
        ctx.org_id,
        ctx.user_id,
        hold_id,
        &payload.release_reason,
    )
    .await?;
    Ok(Json(hold))
}

pub async fn get_dsars(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    let requests = list_dsars(&conn, ctx.org_id).await?;
    Ok(Json(json!({ "requests": requests })))
}

pub async fn post_dsar(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Json(payload): Json<CreateDsarInput>,
) -> Result<Json<Value>, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    let actx = audit_ctx.with_org_context(&ctx, None);
    let req = create_dsar(&conn, &actx, ctx.org_id, ctx.user_id, &payload).await?;
    Ok(Json(req))
}

#[derive(Debug, Deserialize)]
pub struct TransitionDsarRequest {
    pub status: String,
    pub resolution: Option<String>,
}

pub async fn post_dsar_transition(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Path((_org_id, dsar_id)): Path<(i64, i64)>,
    Json(payload): Json<TransitionDsarRequest>,
) -> Result<Json<Value>, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    let actx = audit_ctx.with_org_context(&ctx, None);
    let req = transition_dsar(
        &conn,
        &actx,
        ctx.org_id,
        dsar_id,
        &payload.status,
        payload.resolution.as_deref(),
    )
    .await?;
    Ok(Json(req))
}

pub async fn post_dsar_export(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Path((_org_id, dsar_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    let actx = audit_ctx.with_org_context(&ctx, None);
    let bundle = export_dsar_bundle(&conn, &actx, ctx.org_id, dsar_id).await?;
    Ok(Json(bundle))
}

pub async fn post_dsar_erasure(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Path((_org_id, dsar_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    ctx.require_role(&["owner"])?;
    let conn = state.conn()?;
    let actx = audit_ctx.with_org_context(&ctx, None);
    let req = execute_dsar_erasure(&conn, &actx, ctx.org_id, dsar_id).await?;
    Ok(Json(req))
}

pub async fn get_audit_checkpoints(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    let checkpoints = list_audit_checkpoints(&conn, ctx.org_id).await?;
    Ok(Json(json!({ "checkpoints": checkpoints })))
}

pub async fn post_audit_checkpoint(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    ctx.require_manage()?;
    let (key, key_id) = audit_signing_key();
    let conn = state.conn()?;
    let cp = create_audit_checkpoint(&conn, ctx.org_id, &key, &key_id).await?;
    if state.storage.configured()
        && let Err(err) =
            crate::db::governance::mirror_audit_checkpoints(&conn, &state.storage, 5).await
    {
        tracing::warn!(error = %err, "Best-effort checkpoint mirror failed; worker will retry");
    }
    Ok(Json(cp))
}

pub async fn get_verify_audit_checkpoint(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, checkpoint_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    ctx.require_manage()?;
    let (key, _) = audit_signing_key();
    if key.is_empty() {
        return Err(AppError::ServiceUnavailable(
            "AUDIT_SIGNING_KEY is not configured".to_string(),
        ));
    }
    let conn = state.conn()?;
    let res = verify_audit_checkpoint(&conn, ctx.org_id, checkpoint_id, &key).await?;
    Ok(Json(res))
}

pub async fn post_retry_audit_checkpoint_mirror(
    State(state): State<AppState>,
    ctx: OrgContext,
    audit_ctx: AuditContext,
    Path((_org_id, checkpoint_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    ctx.require_manage()?;
    let conn = state.conn()?;
    let mut res =
        crate::db::governance::retry_audit_checkpoint_mirror(&conn, ctx.org_id, checkpoint_id)
            .await?;
    let ev = crate::audit::AuditEvent::from_context(
        &audit_ctx.with_org_context(&ctx, None),
        "security.audit_checkpoint.mirror_retried",
        crate::audit::AuditCategory::Security,
        "audit_checkpoint",
        Some(checkpoint_id),
    );
    if let Err(err) = crate::audit::persist_audit_event(&conn, &ev).await {
        crate::audit::record_audit_persist_failure(&ev.action, &err);
    }
    if state.storage.configured()
        && let Ok(mirror_res) =
            crate::db::governance::mirror_audit_checkpoints(&conn, &state.storage, 5).await
    {
        res["mirror_result"] = mirror_res;
    }
    Ok(Json(res))
}
