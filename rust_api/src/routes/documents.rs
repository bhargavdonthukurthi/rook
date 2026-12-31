use axum::{
    Json,
    body::Body,
    extract::{Multipart, Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::Response,
};
use libsql::Value as LibsqlValue;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::{
    audit::{AuditCategory, AuditContext, AuditEvent, diff_json_fields, persist_audit_event},
    auth::OrgContext,
    db::{
        documents::{
            DocumentPageFilters, DocumentPayload, ManualQuoteDecisionPayload, QuoteApprovalPolicy,
            QuoteCommercialPayload, compare_quote_revisions as db_compare_quote_revisions,
            convert_quote_to_invoice as db_convert_quote,
            create_quote_revision as db_create_quote_revision,
            document_transitions as db_document_transitions, ensure_document_reference, find_by_id,
            find_by_id_with_client, fetch_org_bank_details, get_quote_analytics as db_get_quote_analytics,
            get_quote_approval_policy as db_get_quote_approval_policy,
            internal_decide_quote as db_internal_decide_quote,
            issue_quote_revision_with_role as db_issue_quote_revision,
            list_by_org_and_kind_filtered, list_document_page, list_quote_revisions as db_list_quote_revisions,
            pdf_matches_reference, record_manual_quote_decision as db_record_manual_quote_decision,
            reopen_quote_for_round as db_reopen_quote_for_round, save_document_with_modules,
            set_document_status, update_quote_approval_policy as db_update_quote_approval_policy,
            update_quote_commercial as db_update_quote_commercial,
            withdraw_quote as db_withdraw_quote,
        },
        uow::UnitOfWork,
    },
    error::AppError,
    state::AppState,
    storage::{delete_replaced_object, object_key},
};

#[derive(Deserialize)]
pub struct DocumentQueryWithKind {
    pub kind: Option<String>,
    pub client_id: Option<i64>,
    #[serde(default)]
    pub q: Option<String>,
    #[serde(default)]
    pub po_number: Option<String>,
    pub currency: Option<String>,
    pub total_min_minor: Option<i64>,
    pub total_max_minor: Option<i64>,
    pub balance_min_minor: Option<i64>,
    pub balance_max_minor: Option<i64>,
    pub due_from: Option<String>,
    pub due_to: Option<String>,
    pub overdue_min_days: Option<i64>,
    pub retention_status: Option<String>,
    pub archived: Option<bool>,
    pub status: Option<String>,
    pub client_name: Option<String>,
    pub issue_from: Option<String>,
    pub issue_to: Option<String>,
    pub sort: Option<String>,
    pub desc: Option<bool>,
    pub paged: Option<bool>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub summary: Option<bool>,
    pub page_v1: Option<bool>,
    pub customer_options: Option<bool>,
    pub allocation_client_id: Option<i64>,
    pub financial_summary: Option<bool>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub descending: Option<bool>,
    pub today: Option<String>,
}

#[derive(Deserialize)]
pub struct StatusPayload {
    pub status: String,
}

pub(crate) fn document_module(kind: &str) -> &'static str {
    if kind == "quote" {
        "quotes"
    } else {
        "invoices"
    }
}

fn normalize_custom_table_object(
    mut table: serde_json::Map<String, Value>,
    is_root: bool,
) -> Value {
    // Frontend `tablePayload()` sends snake_case fields while DB `items_json` stores camelCase (`CustomTable`).
    const KEY_ALIASES: [(&str, &str); 12] = [
        ("amount_column_index", "amountColumnIndex"),
        ("quantity_column_index", "quantityColumnIndex"),
        ("rate_column_index", "rateColumnIndex"),
        ("column_widths", "columnWidths"),
        ("row_heights", "rowHeights"),
        ("show_subtotal", "showSubtotal"),
        ("show_total", "showTotal"),
        ("boxed_total", "boxedTotal"),
        ("font_size", "fontSize"),
        ("cell_padding", "cellPadding"),
        ("center_merged_cells", "centerMergedCells"),
        ("hide_headers", "hideHeaders"),
    ];
    for (snake, camel) in KEY_ALIASES {
        if let Some(val) = table.remove(snake)
            && !table.contains_key(camel)
        {
            table.insert(camel.to_string(), val);
        }
    }
    if is_root {
        table.insert("isCustomTable".to_string(), Value::Bool(true));
        if let Some(Value::Array(extra)) = table
            .remove("additional_tables")
            .or_else(|| table.remove("additionalTables"))
        {
            let normalized_extra: Vec<Value> = extra
                .into_iter()
                .filter_map(|v| match v {
                    Value::Object(m) => Some(normalize_custom_table_object(m, false)),
                    _ => None,
                })
                .collect();
            table.insert(
                "additionalTables".to_string(),
                Value::Array(normalized_extra),
            );
        }
    }
    Value::Object(table)
}

pub(crate) fn value_to_payload(mut val: Value) -> Result<DocumentPayload, AppError> {
    let mut meta = match val.get("meta_json").cloned() {
        Some(Value::Object(m)) => m,
        None | Some(Value::Null) => serde_json::Map::new(),
        Some(_) => return Err(AppError::UnprocessableEntity("Document metadata must be an object.".into())),
    };

    let extra_keys = [
        "discount_value",
        "discount_is_percent",
        "retention_percent",
        "retention_status",
        "retention_release_date",
        "shipping_charges",
        "adjustment",
        "round_off",
        "expected_updated_at",
        "currency",
        "project",
        "payment_terms",
        "bank_details",
        "pdf_layout",
        "quote_pricing_mode",
        "source_rates_quote_id",
    ];
    for key in extra_keys {
        if let Some(v) = val.get(key) {
            meta.insert(key.to_string(), v.clone());
        } else if let Some(v) = meta.get(key)
            && let Some(obj) = val.as_object_mut()
            && !obj.contains_key(key)
        {
            obj.insert(key.to_string(), v.clone());
        }
    }

    if let Some(obj) = val.as_object_mut() {
        obj.insert("meta_json".to_string(), Value::Object(meta));
        // Frontend sends `{ items: [], custom_table: {...}, additional_tables: [...] }` for BOQ tables;
        // folding `custom_table` + `additional_tables` into `items_json` prevents `items: []` from wiping them.
        let custom_table = obj
            .remove("custom_table")
            .or_else(|| obj.remove("customTable"));
        let additional_tables = obj
            .remove("additional_tables")
            .or_else(|| obj.remove("additionalTables"));
        let items = obj.remove("items").or_else(|| obj.remove("lines"));
        if !obj.contains_key("items_json") {
            if let Some(Value::Object(mut table_obj)) = custom_table {
                if let Some(Value::Array(extra)) = additional_tables {
                    table_obj.insert("additionalTables".to_string(), Value::Array(extra));
                }
                obj.insert(
                    "items_json".to_string(),
                    normalize_custom_table_object(table_obj, true),
                );
            } else if let Some(items) = items {
                obj.insert("items_json".to_string(), items);
            }
        }
    }

    serde_json::from_value(val).map_err(|e| AppError::UnprocessableEntity(e.to_string()))
}

pub async fn list_documents(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<DocumentQueryWithKind>,

) -> Result<axum::response::Response, AppError> {
    use axum::response::IntoResponse;

    let conn = state.conn()?;
    if !ctx.can_read() {
        return Err(AppError::Forbidden);
    }

    let kind = match query.kind {
        Some(ref k) if k == "quote" || k == "invoice" || k == "credit_note" => k.as_str(),
        _ => {
            return Err(AppError::UnprocessableEntity(
                "kind must be quote or invoice".to_string(),
            ));
        }
    };

    ctx.require_module(&conn, document_module(kind)).await?;


    if query.financial_summary.unwrap_or(false) {
        let summary = crate::db::documents::financial_summary(&conn, ctx.org_id, kind).await?;
        return Ok(Json(summary).into_response());
    }

    if let Some(client_id) = query.allocation_client_id {
        ctx.require_invoice_payments(&conn).await?;
        if kind != "invoice" || client_id <= 0 {
            return Err(AppError::UnprocessableEntity("Select a customer for invoice allocation.".to_string()));
        }
        crate::db::verify_child(&conn, ctx.org_id, "clients", client_id).await?;
        let result = crate::db::documents::list_allocation_invoices(&conn, ctx.org_id, client_id, query.q.as_deref().unwrap_or(""), query.offset.unwrap_or(0)).await?;
        return Ok(Json(result).into_response());
    }

    if query.customer_options.unwrap_or(false) {
        let name = "CASE WHEN json_valid(meta_json) THEN CASE WHEN json_type(meta_json, '$.client_display_name') = 'text' THEN COALESCE(NULLIF(trim(json_extract(meta_json, '$.client_display_name')), ''), trim(COALESCE(recipient, ''))) ELSE trim(COALESCE(recipient, '')) END ELSE trim(COALESCE(recipient, '')) END";
        let archived = query.archived.unwrap_or(false);
        let archive_clause = if archived { "archived_at IS NOT NULL" } else { "archived_at IS NULL" };
        let search = query.q.as_deref().unwrap_or("").trim().to_lowercase();
        let sql = format!("SELECT DISTINCT {name} AS customer FROM documents WHERE org_id = ? AND kind = ? AND {archive_clause} AND {name} != '' AND instr(lower({name}), ?) > 0 ORDER BY customer COLLATE NOCASE LIMIT 50");
        let mut rows = conn.query(&sql, [LibsqlValue::Integer(ctx.org_id), LibsqlValue::Text(kind.to_string()), LibsqlValue::Text(search)]).await?;
        let mut customers = Vec::new();
        while let Some(row) = rows.next().await? { customers.push(row.get::<String>(0)?); }
        drop(rows);
        let mut retention_rows = conn.query("SELECT 1 FROM documents WHERE org_id = ? AND kind = ? AND (COALESCE(retention_amount, 0) > 0 OR COALESCE(retention_amount_minor, 0) > 0 OR status = 'paid_retention') LIMIT 1", [LibsqlValue::Integer(ctx.org_id), LibsqlValue::Text(kind.to_string())]).await?;
        let has_retention_history = retention_rows.next().await?.is_some();
        while retention_rows.next().await?.is_some() {}
        return Ok(Json(json!({ "customers": customers, "has_retention_history": has_retention_history })).into_response());
    }

    if query.page_v1.unwrap_or(false) {
        let filters = DocumentPageFilters {
            status: query.status,
            client_name: query.client_name,
            date_from: query.date_from,
            date_to: query.date_to,
            search: query.q,
            archived: query.archived.unwrap_or(false),
            sort: query.sort,
            descending: query.descending.unwrap_or(false),
            today: query.today,
            limit: query.limit.unwrap_or(20),
            offset: query.offset.unwrap_or(0),
        };
        return Ok(Json(list_document_page(&conn, ctx.org_id, kind, &filters).await?).into_response());
    }


    let filters = crate::db::documents::DocumentAdvancedFilters {
        currency: query.currency.as_deref(),
        total_min_minor: query.total_min_minor,
        total_max_minor: query.total_max_minor,
        balance_min_minor: query.balance_min_minor,
        balance_max_minor: query.balance_max_minor,
        due_from: query.due_from.as_deref(),
        due_to: query.due_to.as_deref(),
        overdue_min_days: query.overdue_min_days,
        retention_status: query.retention_status.as_deref(),
        archived: query.archived,
        status: query.status.as_deref(),
        client_name: query.client_name.as_deref(),
        issue_from: query.issue_from.as_deref(),
        issue_to: query.issue_to.as_deref(),
        sort: query.sort.as_deref(),
        desc: query.desc,
    };
    if query.paged.unwrap_or(false) {
        let page = crate::db::documents::list_by_org_and_kind_paged(
            &conn,
            ctx.org_id,
            kind,
            query.client_id,
            query.q.as_deref(),
            query.po_number.as_deref(),
            filters,
            query.limit.unwrap_or(50),
            query.offset.unwrap_or(0),
            query.summary.unwrap_or(false),
        )
        .await?;
        return Ok(Json(page).into_response());
    }

    let documents = list_by_org_and_kind_filtered(
        &conn,
        ctx.org_id,
        kind,
        query.client_id,
        query.q.as_deref(),
        query.po_number.as_deref(),
        filters,
        query.limit,
        query.offset,
        query.summary.unwrap_or(false),
    )
    .await?;

    Ok(Json(documents).into_response())

}

pub async fn get_document(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, document_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_read() {
        return Err(AppError::Forbidden);
    }

    let document = match find_by_id_with_client(&conn, ctx.org_id, document_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };

    let kind = document
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("invoice");
    ctx.require_module(&conn, document_module(kind)).await?;

    Ok(Json(document))
}

async fn manage_archived_document(
    state: AppState,
    ctx: OrgContext,
    document_id: i64,
    operation: &str,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_manage()?;
    let document = find_by_id(&conn, ctx.org_id, document_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    let kind = document
        .get("kind")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::Internal("Document is missing its kind".into()))?;
    ctx.require_module(&conn, document_module(kind)).await?;
    if operation == "delete" {
        crate::db::documents::delete_document(&conn, ctx.org_id, document_id, ctx.user_id).await?;
        Ok(Json(serde_json::json!({"status": "deleted"})))
    } else {
        Ok(Json(
            crate::db::documents::set_document_archived(
                &conn,
                ctx.org_id,
                document_id,
                ctx.user_id,
                operation == "archive",
            )
            .await?,
        ))
    }
}
pub async fn archive_document(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, document_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    manage_archived_document(state, ctx, document_id, "archive").await
}
pub async fn restore_document(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, document_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    manage_archived_document(state, ctx, document_id, "restore").await
}
pub async fn remove_document(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, document_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    manage_archived_document(state, ctx, document_id, "delete").await
}

pub async fn create_document(
    State(state): State<AppState>,
    ctx: OrgContext,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_edit() {
        return Err(AppError::Forbidden);
    }

    let key = headers.get("idempotency-key").map(|value| {
        let key = value.to_str().map_err(|_| AppError::UnprocessableEntity("Idempotency-Key must be 1-200 characters".to_string()))?.trim();
        if key.is_empty() || key.len() > 200 {
            return Err(AppError::UnprocessableEntity("Idempotency-Key must be 1-200 characters".to_string()));
        }
        Ok(key.to_string())
    }).transpose()?;
    let path = format!("/organizations/{}/documents", ctx.org_id);
    let principal = format!("user:{}", ctx.user_id);
    let request_hash = if key.is_some() {
        let mut hasher = Sha256::new();
        hasher.update(format!("POST\n{}\n{}", path, raw).as_bytes());
        Some(format!("{:x}", hasher.finalize()))
    } else { None };
    let payload = value_to_payload(raw)?;

    if payload.kind != "quote" && payload.kind != "invoice" && payload.kind != "credit_note" {
        return Err(AppError::UnprocessableEntity(
            "kind must be quote or invoice".to_string(),
        ));
    }

    ctx.require_module(&conn, document_module(&payload.kind))
        .await?;
    if payload.kind == "invoice" && payload.meta_json.as_object().is_some_and(|meta| {
        meta.get("retention_release_for_invoice_id").and_then(Value::as_i64).is_some()
            || meta.get("is_retention_release").and_then(Value::as_bool) == Some(true)
    }) {
        ctx.require_progressive_billing(&conn).await?;
    }

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    if let (Some(key), Some(hash)) = (key.as_deref(), request_hash.as_deref())
        && let Some(previous) = crate::db::customer_accounts::lookup_idempotency_key(&tx, ctx.org_id, &principal, key, hash).await?
    {
        tx.commit().await?;
        return Ok(Json(previous));
    }
    let doc = save_document_with_modules(
        &tx,
        ctx.org_id,
        payload,
        None,
        ctx.user_id,
        ctx.can_manage(),
        Some(&ctx.enabled_modules),
    )
    .await?;
    if let (Some(key), Some(hash)) = (key, request_hash) {
        tx.execute(
            "INSERT INTO idempotency_keys (org_id, principal, idem_key, method, path, request_hash, status_code, response_json) VALUES (?, ?, ?, 'POST', ?, ?, 200, ?)",
            [LibsqlValue::Integer(ctx.org_id), LibsqlValue::Text(principal), LibsqlValue::Text(key), LibsqlValue::Text(path), LibsqlValue::Text(hash), LibsqlValue::Text(doc.to_string())],
        ).await?;
    }
    tx.commit().await?;

    Ok(Json(doc))
}

pub async fn update_document(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, document_id)): Path<(i64, i64)>,
    Json(raw): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_edit() {
        return Err(AppError::Forbidden);
    }

    let previous = match find_by_id(&conn, ctx.org_id, document_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };

    let kind = previous
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("invoice");
    ctx.require_module(&conn, document_module(kind)).await?;

    let payload = value_to_payload(raw)?;

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let doc = match save_document_with_modules(
        &tx,
        ctx.org_id,
        payload,
        Some(document_id),
        ctx.user_id,
        ctx.can_manage(),
        Some(&ctx.enabled_modules),
    )
    .await
    {
        Ok(doc) => doc,
        Err(err) => {
            tracing::error!(error = %err, "document save failed");
            return Err(err);
        }
    };
    tx.commit().await?;

    Ok(Json(doc))
}

pub async fn update_document_status(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Path((_org_id, document_id)): Path<(i64, i64)>,
    Json(payload): Json<StatusPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_manage() {
        return Err(AppError::Forbidden);
    }

    let document = match find_by_id(&conn, ctx.org_id, document_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };

    let kind = document
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("invoice");
    ctx.require_module(&conn, document_module(kind)).await?;

    if kind == "invoice"
        && crate::db::documents::normalize_status(&payload.status) == "approved"
        && document.get("meta_json").and_then(Value::as_object).is_some_and(|meta| {
            meta.get("retention_release_for_invoice_id").and_then(Value::as_i64).is_some()
                || meta.get("is_retention_release").and_then(Value::as_bool) == Some(true)
        })
    {
        ctx.require_progressive_billing(&conn).await?;
    }
    let issuing = matches!(kind, "invoice" | "credit_note")
        && crate::db::documents::PRE_ISSUE_STATUSES.contains(&document.get("status").and_then(Value::as_str).unwrap_or("draft"))
        && crate::db::documents::normalize_status(&payload.status) == "approved";
    let checked_key = if issuing {
        let key = document.get("storage_key").and_then(Value::as_str).filter(|key| !key.trim().is_empty());
        if let Some(key) = key {
            drop(state.storage.download_response(key).await?);
        }
        key.map(str::to_owned)
    } else {
        None
    };

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    if issuing {
        let locked = find_by_id(&tx, ctx.org_id, document_id).await?.ok_or(AppError::ResourceNotFound)?;
        if locked.get("storage_key").and_then(Value::as_str).filter(|key| !key.trim().is_empty()) != checked_key.as_deref() {
            return Err(AppError::Conflict("The saved PDF changed while issuing. Reload and try again.".to_string()));
        }
    }
    let doc = set_document_status(
        &tx,
        ctx.org_id,
        document_id,
        &payload.status,
        ctx.user_id,
        ctx.can_manage(),
    )
    .await?;
    let actx = audit_ctx.with_org_context(&ctx, None);
    let new_status = doc
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or(&payload.status);
    let action = if kind == "invoice" && new_status == "approved" {
        "document.invoice.issued"
    } else if kind == "invoice" && new_status == "void" {
        "document.invoice.voided"
    } else {
        "document.status.updated"
    };
    let diff = diff_json_fields(Some(&document), Some(&doc), &[("status", "internal")], &[]);
    let ev = AuditEvent::from_context(
        &actx,
        action,
        AuditCategory::Financial,
        "documents",
        Some(document_id),
    )
    .with_changes(diff)
    .with_metadata(json!({
        "kind": kind,
        "total_minor": doc.get("total_minor"),
    }));
    persist_audit_event(&tx, &ev).await?;
    tx.commit().await?;

    Ok(Json(doc))
}

pub async fn prepare_document_reference(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, document_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_edit()?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let doc = find_by_id(&tx, ctx.org_id, document_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if doc.get("archived_at").is_some_and(|value| !value.is_null()) {
        return Err(AppError::Conflict(
            "Restore this document before changing it.".into(),
        ));
    }
    let kind = doc
        .get("kind")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::Internal("Document is missing its kind".to_string()))?;
    ctx.require_module(&tx, document_module(kind)).await?;
    if kind == "invoice"
        && crate::db::documents::PRE_ISSUE_STATUSES.contains(&doc.get("status").and_then(Value::as_str).unwrap_or("draft"))
        && doc.get("bank_details").and_then(Value::as_str).is_none_or(|value| value.trim().is_empty())
    {
        let bank = fetch_org_bank_details(&tx, ctx.org_id).await?;
        if !bank.trim().is_empty() {
            tx.execute(
                "UPDATE documents SET bank_details = ?, updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE org_id = ? AND id = ?",
                [LibsqlValue::Text(bank), LibsqlValue::Integer(ctx.org_id), LibsqlValue::Integer(document_id)],
            ).await?;
        }
    }
    ensure_document_reference(&tx, ctx.org_id, document_id, Some(ctx.user_id)).await?;
    let result = find_by_id_with_client(&tx, ctx.org_id, document_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    tx.commit().await?;
    Ok(Json(result))
}

pub async fn get_document_transitions(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, document_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_read() {
        return Err(AppError::Forbidden);
    }

    let document = match find_by_id(&conn, ctx.org_id, document_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };

    let kind = document
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("invoice");
    ctx.require_module(&conn, document_module(kind)).await?;

    let transitions =
        db_document_transitions(&conn, ctx.org_id, document_id, ctx.can_manage()).await?;

    Ok(Json(transitions))
}

pub async fn convert_quote_to_invoice(
    State(state): State<AppState>,
    ctx: OrgContext,
    headers: HeaderMap,
    Path((_org_id, quote_id)): Path<(i64, i64)>,
    Json(raw): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_manage() {
        return Err(AppError::Forbidden);
    }
    ctx.require_module(&conn, "quotes").await?;
    ctx.require_module(&conn, "invoices").await?;

    let key = headers.get("idempotency-key").map(|value| {
        let key = value.to_str().map_err(|_| AppError::UnprocessableEntity("Idempotency-Key must be 1-200 characters".to_string()))?.trim();
        if key.is_empty() || key.len() > 200 {
            return Err(AppError::UnprocessableEntity("Idempotency-Key must be 1-200 characters".to_string()));
        }
        Ok(key.to_string())
    }).transpose()?;
    let path = format!("/organizations/{}/quotes/{}/convert-to-invoice", ctx.org_id, quote_id);
    let principal = format!("user:{}", ctx.user_id);
    let request_hash = if key.is_some() {
        let mut hasher = Sha256::new();
        hasher.update(format!("POST\n{}\n{}", path, raw).as_bytes());
        Some(format!("{:x}", hasher.finalize()))
    } else { None };
    let payload = value_to_payload(raw)?;
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    if let (Some(key), Some(hash)) = (key.as_deref(), request_hash.as_deref())
        && let Some(previous) = crate::db::customer_accounts::lookup_idempotency_key(&tx, ctx.org_id, &principal, key, hash).await?
    {
        tx.commit().await?;
        return Ok(Json(previous));
    }
    let res = db_convert_quote(&tx, ctx.org_id, ctx.user_id, quote_id, payload).await?;
    if let (Some(key), Some(hash)) = (key, request_hash) {
        tx.execute(
            "INSERT INTO idempotency_keys (org_id, principal, idem_key, method, path, request_hash, status_code, response_json) VALUES (?, ?, ?, 'POST', ?, ?, 200, ?)",
            [LibsqlValue::Integer(ctx.org_id), LibsqlValue::Text(principal), LibsqlValue::Text(key), LibsqlValue::Text(path), LibsqlValue::Text(hash), LibsqlValue::Text(res.to_string())],
        ).await?;
    }
    tx.commit().await?;
    Ok(Json(res))
}

#[derive(Debug, Deserialize, Default)]
pub struct InvoiceCreditNotesQuery {
    before_id: Option<i64>,
}

/// Bounded, tenant-scoped history for an invoice. The cursor keeps later inserts
/// from shifting or duplicating previously loaded pages.
pub async fn list_invoice_credit_notes(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, invoice_id)): Path<(i64, i64)>,
    Query(query): Query<InvoiceCreditNotesQuery>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_read()?;
    ctx.require_module(&conn, "invoices").await?;
    if query.before_id.is_some_and(|id| id <= 0) {
        return Err(AppError::UnprocessableEntity("Invalid credit-note page cursor.".into()));
    }
    let invoice = find_by_id(&conn, ctx.org_id, invoice_id).await?.ok_or(AppError::ResourceNotFound)?;
    if invoice.get("kind").and_then(Value::as_str) != Some("invoice") {
        return Err(AppError::ResourceNotFound);
    }
    let mut rows = conn.query(
        "SELECT id, reference, status, issue_date, total_minor, currency, archived_at FROM documents WHERE org_id = ?1 AND kind = 'credit_note' AND credited_document_id = ?2 AND (?3 IS NULL OR id < ?3) ORDER BY id DESC LIMIT 51",
        [LibsqlValue::Integer(ctx.org_id), LibsqlValue::Integer(invoice_id), query.before_id.map(LibsqlValue::Integer).unwrap_or(LibsqlValue::Null)],
    ).await?;
    let mut data = Vec::new();
    while let Some(row) = rows.next().await? { data.push(crate::db::row_to_json(&row)?); }
    let has_more = data.len() > 50;
    data.truncate(50);
    let next_before = if has_more { data.last().and_then(|row| row.get("id")).and_then(Value::as_i64) } else { None };
    Ok(Json(json!({ "data": data, "next_before": next_before })))
}

pub async fn create_credit_note(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, invoice_id)): Path<(i64, i64)>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_edit() {
        return Err(AppError::Forbidden);
    }
    ctx.require_module(&conn, "invoices").await?;

    let payload = body.map(|b| b.0).unwrap_or_else(|| serde_json::json!({}));
    if payload.get("status").and_then(|v| v.as_str()) == Some("approved") && !ctx.can_manage() {
        return Err(AppError::Forbidden);
    }

    let key = crate::routes::idempotency::write_key(&headers, ctx.user_id, format!("/organizations/{}/invoices/{invoice_id}/credit-notes", ctx.org_id), &payload)?;
    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    if let Some(previous) = crate::routes::idempotency::replay(&tx, ctx.org_id, key.as_ref()).await? {
        tx.commit().await?;
        return Ok(Json(previous));
    }
    let doc = crate::db::documents::create_credit_note_for_invoice(
        &tx,
        ctx.org_id,
        ctx.user_id,
        ctx.can_manage(),
        Some(&ctx.enabled_modules),
        invoice_id,
        payload,
    )
    .await?;
    crate::routes::idempotency::remember(&tx, ctx.org_id, key.as_ref(), &doc).await?;
    tx.commit().await?;

    Ok(Json(doc))
}

pub async fn upload_document_pdf(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, document_id)): Path<(i64, i64)>,
    mut multipart: Multipart,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_edit() {
        return Err(AppError::Forbidden);
    }

    let document = match find_by_id(&conn, ctx.org_id, document_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };
    if document
        .get("archived_at")
        .is_some_and(|value| !value.is_null())
    {
        return Err(AppError::Conflict(
            "Restore this document before changing its PDF.".into(),
        ));
    }

    let kind = document
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("invoice");
    ctx.require_module(&conn, document_module(kind)).await?;

    let mut file_data: Option<Vec<u8>> = None;
    let mut content_type = "application/pdf".to_string();
    let mut expected_reference: Option<String> = None;
    let mut expected_updated_at: Option<String> = None;
    let mut expected_content_revision: Option<i64> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?
    {
        if field.name() == Some("reference") {
            expected_reference = Some(
                field
                    .text()
                    .await
                    .map_err(|e| AppError::BadRequest(e.to_string()))?,
            );
            continue;
        }
        if field.name() == Some("expected_updated_at") {
            expected_updated_at = Some(field.text().await.map_err(|e| AppError::BadRequest(e.to_string()))?);
            continue;
        }
        if field.name() == Some("expected_content_revision") {
            let value = field.text().await.map_err(|e| AppError::BadRequest(e.to_string()))?;
            expected_content_revision = Some(value.parse::<i64>().ok().filter(|value| *value > 0)
                .ok_or_else(|| AppError::UnprocessableEntity("Invalid document revision.".to_string()))?);
            continue;
        }
        if let Some(ct) = field.content_type() {
            content_type = ct.to_string();
        }
        let bytes = field
            .bytes()
            .await
            .map_err(|e| AppError::BadRequest(e.to_string()))?;
        if !bytes.is_empty() {
            file_data = Some(bytes.to_vec());
        }
    }

    let content = match file_data {
        Some(c) if !c.is_empty() => c,
        _ => {
            return Err(AppError::UnprocessableEntity(
                "PDF upload is empty".to_string(),
            ));
        }
    };

    let reference = document
        .get("reference")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let expected_reference = expected_reference.ok_or_else(|| {
        AppError::UnprocessableEntity("PDF upload requires its document reference".to_string())
    })?;
    if ((kind == "quote" && document.get("issued_at").and_then(Value::as_str).is_none_or(|value| value.trim().is_empty()))
        || (matches!(kind, "invoice" | "credit_note") && crate::db::documents::PRE_ISSUE_STATUSES.contains(&document.get("status").and_then(Value::as_str).unwrap_or("draft"))))
        && expected_content_revision.is_none()
    {
        return Err(AppError::UnprocessableEntity(
            "Reload the document before creating its PDF.".to_string(),
        ));
    }
    if expected_reference != reference {
        return Err(AppError::Conflict(
            "The document reference changed. Regenerate the PDF and try again".to_string(),
        ));
    }
    if !state.storage.configured() {
        return Err(AppError::ServiceUnavailable(
            "PDF storage is unavailable; no PDF was saved. Try again when storage is configured".to_string(),
        ));
    }
    if matches!(kind, "quote" | "invoice" | "credit_note")
        && let Some(snapshot) = document.get("issued_pdf_storage_key").and_then(Value::as_str).filter(|key| !key.trim().is_empty())
    {
        let (existing, _) = state.storage.download(snapshot).await?;
        if existing == content {
            return Ok(Json(document));
        }
        return Err(AppError::Conflict(
            "The issued document PDF is locked. Create a new document to change it.".to_string(),
        ));
    }
    let already_issued = (kind == "quote" && document.get("issued_at").and_then(Value::as_str).is_some_and(|value| !value.trim().is_empty()))
        || (matches!(kind, "invoice" | "credit_note") && !crate::db::documents::PRE_ISSUE_STATUSES.contains(&document.get("status").and_then(Value::as_str).unwrap_or("draft")));
    if already_issued
        && let Some(existing_key) = document.get("storage_key").and_then(Value::as_str).filter(|key| !key.trim().is_empty())
    {
        let (existing, _) = state.storage.download(existing_key).await?;
        if existing == content {
            return Ok(Json(document));
        }
        return Err(AppError::Conflict("The issued document PDF is locked. Create a new document to change it.".to_string()));
    }
    if let Some(expected) = expected_updated_at.as_deref()
        && document.get("updated_at").and_then(Value::as_str).or_else(|| document.get("created_at").and_then(Value::as_str)) != Some(expected)
    {
        return Err(AppError::Conflict("The document changed while its PDF was being prepared. Reload and try again.".to_string()));
    }
    if let Some(expected) = expected_content_revision
        && document.get("content_revision").and_then(Value::as_i64) != Some(expected)
    {
        return Err(AppError::Conflict("The document changed while its PDF was being prepared. Reload and try again.".to_string()));
    }
    let ref_str = if reference.is_empty() {
        document_id.to_string()
    } else {
        reference.to_string()
    };

    let key = if state.storage.configured() {
        let k = object_key(ctx.org_id, kind, &ref_str, "pdf");
        state.storage.upload(&k, content, &content_type).await?;
        Some(k)
    } else {
        None
    };

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let current = find_by_id(&tx, ctx.org_id, document_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if current
        .get("reference")
        .and_then(Value::as_str)
        .unwrap_or("")
        != expected_reference
    {
        tx.rollback().await?;
        if let Some(ref uploaded) = key {
            delete_replaced_object(&state.storage, Some(uploaded), None).await;
        }
        return Err(AppError::Conflict(
            "The document reference changed. Regenerate the PDF and try again".to_string(),
        ));
    }
    if let Some(expected) = expected_updated_at.as_deref()
        && current.get("updated_at").and_then(Value::as_str).or_else(|| current.get("created_at").and_then(Value::as_str)) != Some(expected)
    {
        tx.rollback().await?;
        if let Some(ref uploaded) = key {
            delete_replaced_object(&state.storage, Some(uploaded), None).await;
        }
        return Err(AppError::Conflict("The document changed while its PDF was being prepared. Reload and try again.".to_string()));
    }
    if let Some(expected) = expected_content_revision
        && current.get("content_revision").and_then(Value::as_i64) != Some(expected)
    {
        tx.rollback().await?;
        if let Some(ref uploaded) = key {
            delete_replaced_object(&state.storage, Some(uploaded), None).await;
        }
        return Err(AppError::Conflict("The document changed while its PDF was being prepared. Reload and try again.".to_string()));
    }
    let issued_document = (kind == "quote" && current.get("issued_at").and_then(Value::as_str).is_some_and(|value| !value.trim().is_empty()))
        || (matches!(kind, "invoice" | "credit_note") && !crate::db::documents::PRE_ISSUE_STATUSES.contains(&current.get("status").and_then(Value::as_str).unwrap_or("draft")));
    if issued_document && current.get("issued_pdf_storage_key").and_then(Value::as_str).is_some_and(|value| !value.trim().is_empty()) {
        tx.rollback().await?;
        if let Some(ref uploaded) = key {
            delete_replaced_object(&state.storage, Some(uploaded), None).await;
        }
        return Err(AppError::Conflict(
            "The issued document PDF is locked. Create a new document to change it.".to_string(),
        ));
    }
    if issued_document && current.get("storage_key").and_then(Value::as_str).is_some_and(|value| !value.trim().is_empty()) {
        tx.rollback().await?;
        if let Some(ref uploaded) = key {
            delete_replaced_object(&state.storage, Some(uploaded), None).await;
        }
        return Err(AppError::Conflict("The issued document PDF is locked. Create a new document to change it.".to_string()));
    }
    let previous_key = current
        .get("storage_key")
        .and_then(Value::as_str)
        .map(str::to_string);
    let existing_issued_key = current
        .get("issued_pdf_storage_key")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .map(str::to_string);
    let mut uow = UnitOfWork::new(&tx, ctx.org_id);
    uow.add(
        "UPDATE documents SET storage_key = ?, pdf_reference = ?, issued_pdf_storage_key = CASE WHEN ? THEN ? ELSE issued_pdf_storage_key END, updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE id = ? AND org_id = ?",
        vec![
            key.as_ref()
                .map(|k| LibsqlValue::Text(k.clone()))
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(expected_reference),
            LibsqlValue::Integer(if issued_document { 1 } else { 0 }),
            key.as_ref()
                .map(|k| LibsqlValue::Text(k.clone()))
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(document_id),
            LibsqlValue::Integer(ctx.org_id),
        ],
    );
    if key.is_some() {
        uow.event(
            "document.pdf_generated",
            "documents",
            document_id,
            serde_json::json!({}),
        );
    }
    uow.commit_in_transaction().await?;
    tx.commit().await?;

    if let Some(ref old) = previous_key
        && existing_issued_key.as_deref() != Some(old.as_str())
    {
        delete_replaced_object(&state.storage, Some(old), key.as_deref()).await;
    }

    let updated = find_by_id(&conn, ctx.org_id, document_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    Ok(Json(updated))
}

pub async fn get_document_pdf(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, document_id)): Path<(i64, i64)>,
) -> Result<Response, AppError> {
    let conn = state.conn()?;
    if !ctx.can_read() {
        return Err(AppError::Forbidden);
    }

    let document = match find_by_id(&conn, ctx.org_id, document_id).await? {
        Some(doc) => doc,
        None => return Err(AppError::ResourceNotFound),
    };

    let kind = document
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("invoice");
    ctx.require_module(&conn, document_module(kind)).await?;

    let issued_quote_key = if matches!(kind, "quote" | "invoice" | "credit_note") {
        document.get("issued_pdf_storage_key").and_then(Value::as_str).filter(|key| !key.trim().is_empty())
    } else {
        None
    };
    let storage_key = match issued_quote_key.or_else(|| document.get("storage_key").and_then(Value::as_str)) {
        Some(k) if !k.is_empty() => k,
        _ => {
            return Err(AppError::CustomNotFound(
                "Document PDF not found".to_string(),
            ));
        }
    };
    if issued_quote_key.is_none() && !pdf_matches_reference(&document) {
        return Err(AppError::Conflict(
            "The document reference changed. Regenerate the PDF before downloading it".to_string(),
        ));
    }

    let (bytes, content_type) = state.storage.download(storage_key).await?;

    let reference = document
        .get("reference")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("document");

    let filename = format!("{}.pdf", reference);

    let response = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_str(&format!("attachment; filename=\"{}\"", filename))
                .unwrap_or_else(|_| HeaderValue::from_static("attachment")),
        )
        .body(Body::from(bytes))
        .map_err(|e| AppError::Internal(e.to_string()))?;

    Ok(response)
}

#[derive(Deserialize, Default)]
pub struct QuoteReasonPayload {
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Deserialize, Default)]
pub struct IssueQuotePayload {
    #[serde(default)]
    pub expires_at: Option<String>,
}

#[derive(Deserialize)]
pub struct CompareRevisionsQuery {
    pub from: i64,
    pub to: i64,
}

pub async fn create_quote_revision(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, quote_id)): Path<(i64, i64)>,
    body: Option<Json<QuoteReasonPayload>>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let conn = state.conn()?;
    ctx.require_edit()?;
    ctx.require_module(&conn, "quotes").await?;
    let reason = body.and_then(|b| b.0.reason);
    let rev = db_create_quote_revision(&conn, ctx.org_id, ctx.user_id, quote_id, reason.as_deref())
        .await?;
    Ok((StatusCode::CREATED, Json(rev)))
}

pub async fn issue_quote_revision(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, quote_id)): Path<(i64, i64)>,
    body: Option<Json<IssueQuotePayload>>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_manage()?;
    ctx.require_module(&conn, "quotes").await?;
    let current = find_by_id(&conn, ctx.org_id, quote_id).await?.ok_or(AppError::ResourceNotFound)?;
    let checked_key = if current.get("kind").and_then(Value::as_str) == Some("quote")
        && current.get("issued_at").and_then(Value::as_str).is_none_or(|value| value.trim().is_empty())
    {
        let key = current.get("storage_key").and_then(Value::as_str).filter(|key| !key.trim().is_empty());
        if let Some(key) = key {
            drop(state.storage.download_response(key).await?);
        }
        key.map(str::to_owned)
    } else {
        None
    };
    let expires_at = body.and_then(|b| b.0.expires_at);
    let issued = db_issue_quote_revision(
        &conn,
        ctx.org_id,
        ctx.user_id,
        &ctx.role,
        quote_id,
        expires_at.as_deref(),
        checked_key.as_deref(),
    )
    .await?;
    Ok(Json(issued))
}

pub async fn reopen_quote(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, quote_id)): Path<(i64, i64)>,
    body: Option<Json<QuoteReasonPayload>>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_manage()?;
    ctx.require_module(&conn, "quotes").await?;
    let reason = body.and_then(|b| b.0.reason);
    let reopened =
        db_reopen_quote_for_round(&conn, ctx.org_id, ctx.user_id, quote_id, reason.as_deref())
            .await?;
    Ok(Json(reopened))
}

pub async fn list_quote_revisions(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, quote_id)): Path<(i64, i64)>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_read()?;
    ctx.require_module(&conn, "quotes").await?;
    let data = db_list_quote_revisions(&conn, ctx.org_id, quote_id).await?;
    Ok(Json(data))
}

pub async fn compare_quote_revisions(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, quote_id)): Path<(i64, i64)>,
    Query(q): Query<CompareRevisionsQuery>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_read()?;
    ctx.require_module(&conn, "quotes").await?;
    let diff = db_compare_quote_revisions(&conn, ctx.org_id, quote_id, q.from, q.to).await?;
    Ok(Json(diff))
}

pub async fn get_quote_analytics(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_read()?;
    ctx.require_module(&conn, "quotes").await?;
    let analytics = db_get_quote_analytics(&conn, ctx.org_id).await?;
    Ok(Json(analytics))
}

pub async fn get_quote_approval_policy(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<QuoteApprovalPolicy>, AppError> {
    let conn = state.conn()?;
    ctx.require_read()?;
    ctx.require_module(&conn, "quotes").await?;
    let policy = db_get_quote_approval_policy(&conn, ctx.org_id).await?;
    Ok(Json(policy))
}

pub async fn update_quote_approval_policy(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<QuoteApprovalPolicy>,
) -> Result<Json<QuoteApprovalPolicy>, AppError> {
    let conn = state.conn()?;
    ctx.require_manage()?;
    ctx.require_module(&conn, "quotes").await?;
    let updated = db_update_quote_approval_policy(&conn, ctx.org_id, ctx.user_id, payload).await?;
    Ok(Json(updated))
}

#[derive(Deserialize, Default)]
pub struct InternalApprovalNotePayload {
    pub note: Option<String>,
}

pub async fn internal_approve_quote(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, quote_id)): Path<(i64, i64)>,
    body: Option<Json<InternalApprovalNotePayload>>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_manage()?;
    ctx.require_module(&conn, "quotes").await?;
    let note = body.and_then(|b| b.0.note);
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    let doc = db_internal_decide_quote(
        &tx,
        ctx.org_id,
        ctx.user_id,
        &ctx.role,
        quote_id,
        "approved",
        note.as_deref(),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(doc))
}

pub async fn internal_reject_quote(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, quote_id)): Path<(i64, i64)>,
    body: Option<Json<InternalApprovalNotePayload>>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_manage()?;
    ctx.require_module(&conn, "quotes").await?;
    let note = body.and_then(|b| b.0.note);
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    let doc = db_internal_decide_quote(
        &tx,
        ctx.org_id,
        ctx.user_id,
        &ctx.role,
        quote_id,
        "rejected",
        note.as_deref(),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(doc))
}

pub async fn withdraw_quote(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, quote_id)): Path<(i64, i64)>,
    body: Option<Json<QuoteReasonPayload>>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_manage()?;
    ctx.require_module(&conn, "quotes").await?;
    let reason = body.and_then(|b| b.0.reason);
    let doc =
        db_withdraw_quote(&conn, ctx.org_id, ctx.user_id, quote_id, reason.as_deref()).await?;
    Ok(Json(doc))
}

pub async fn record_manual_quote_decision(
    State(state): State<AppState>,
    ctx: OrgContext,
    headers: HeaderMap,
    Path((_org_id, quote_id)): Path<(i64, i64)>,
    Json(payload): Json<ManualQuoteDecisionPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_manage()?;
    ctx.require_module(&conn, "quotes").await?;
    let key = crate::routes::idempotency::write_key(&headers, ctx.user_id, format!("/organizations/{}/quotes/{quote_id}/manual-decision", ctx.org_id), &payload)?;
    let tx = conn.transaction_with_behavior(libsql::TransactionBehavior::Immediate).await?;
    if let Some(previous) = crate::routes::idempotency::replay(&tx, ctx.org_id, key.as_ref()).await? {
        tx.commit().await?;
        return Ok(Json(previous));
    }
    let doc = db_record_manual_quote_decision(&tx, ctx.org_id, ctx.user_id, quote_id, payload).await?;
    crate::routes::idempotency::remember(&tx, ctx.org_id, key.as_ref(), &doc).await?;
    tx.commit().await?;
    Ok(Json(doc))
}

pub async fn update_quote_commercial(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, quote_id)): Path<(i64, i64)>,
    Json(payload): Json<QuoteCommercialPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    ctx.require_edit()?;
    ctx.require_module(&conn, "quotes").await?;
    let doc = db_update_quote_commercial(&conn, ctx.org_id, ctx.user_id, quote_id, payload).await?;
    Ok(Json(doc))
}
