use std::collections::HashSet;
use std::io;

use axum::body::Bytes;
use chrono::{Duration, Utc};
use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Value as JsonValue, json};
use tokio::sync::mpsc;

use crate::db::events::emit_event_full;
use crate::db::exports;
use crate::db::row::row_to_json;
use crate::error::AppError;
use crate::export::zip::{StreamingZipWriter, sanitize_zip_path};
use crate::export::{build_csv, sanitize_cell};
use crate::state::AppState;

pub async fn export_org(
    conn: &Connection,
    org_id: i64,
    include_files: bool,
    user_id: Option<i64>,
) -> Result<JsonValue, AppError> {
    let mut org_rows = conn
        .query(
            "SELECT * FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;

    let org = org_rows.next().await?.ok_or_else(|| AppError::NotFound)?;

    let mut data = serde_json::Map::new();
    let mut organization = row_to_json(&org)?;
    crate::db::organizations::public_org_fields(&mut organization);
    data.insert("organization".to_string(), organization);

    let tables = [
        "org_modules",
        "clients",
        "suppliers",
        "purchase_entries",
        "projects",
        "project_assignments",
        "project_budgets",
        "project_budget_lines",
        "project_documents",
        "contracts",
        "contract_trade_rates",
        "documents",
        "proforma_drafts",
        "proforma_pdf_uploads",
        "proforma_email_attempts",
        "invoice_payments",
        "customer_credit_receipts",
        "customer_credit_applications",
        "customer_credit_refunds",
        "payment_reversals",
        "payment_applications",
        "payment_allocations",
        "letters",
        "tax_rates",
        "items",
        "stock_movements",
        "account_entries",
        "goods_ledger_entries",
        "notification_drafts",
        "attachments",
        "api_keys",
        "events",
        "price_lists",
        "price_list_items",
        "day_closes",
        "pos_shifts",
        "document_templates",
        "client_template_defaults",
        "recurring_schedules",
        "document_follow_ups",
        "document_share_links",
        "email_deliveries",
        "employees",
        "employee_assignments",
        "employee_compensation",
        "compensation_components",
        "employee_documents",
        "employee_advances",
        "employee_loans",
        "employee_reimbursements",
        "employee_ledger",
        "employee_leaves",
        "departments",
        "pay_groups",
        "pay_rate_rules",
        "timesheets",
        "payroll_runs",
        "payslips",
    ];

    let mut row_counts = serde_json::Map::new();

    for table in tables {
        let sql = format!("SELECT * FROM {} WHERE org_id = ? ORDER BY id", table);
        let mut rows = match conn.query(&sql, [LibsqlValue::Integer(org_id)]).await {
            Ok(r) => r,
            Err(_) => continue,
        };

        let mut list = Vec::new();
        while let Some(r) = rows.next().await? {
            let mut j_row = row_to_json(&r)?;
            if table == "api_keys" {
                if let Some(obj) = j_row.as_object_mut() {
                    obj.remove("key_hash");
                }
            } else if table == "attachments" {
                if let Some(obj) = j_row.as_object_mut() {
                    obj.remove("bytes");
                    obj.remove("data");
                }
            } else if table == "employees" {
                if let Some(obj) = j_row.as_object_mut() {
                    obj.remove("pii_enc");
                }
            }
            list.push(j_row);
        }
        row_counts.insert(table.to_string(), json!(list.len()));
        data.insert(table.to_string(), json!(list));
    }

    // Contract items & change orders
    for (name, sql) in [
        (
            "contract_items",
            "SELECT t.* FROM contract_items t JOIN contracts c ON c.id = t.contract_id WHERE c.org_id = ? ORDER BY t.id",
        ),
        (
            "contract_change_orders",
            "SELECT t.* FROM contract_change_orders t JOIN contracts c ON c.id = t.contract_id WHERE c.org_id = ? ORDER BY t.id",
        ),
    ] {
        if let Ok(mut r_iter) = conn.query(sql, [LibsqlValue::Integer(org_id)]).await {
            let mut list = Vec::new();
            while let Some(r) = r_iter.next().await? {
                list.push(row_to_json(&r)?);
            }
            row_counts.insert(name.to_string(), json!(list.len()));
            data.insert(name.to_string(), json!(list));
        }
    }

    // Project milestones & expenses
    let pm_rows = conn
        .query(
            "SELECT t.* FROM project_milestones t JOIN projects p ON p.id = t.project_id WHERE p.org_id = ? ORDER BY t.id",
            [LibsqlValue::Integer(org_id)],
        )
        .await;
    if let Ok(mut r_iter) = pm_rows {
        let mut list = Vec::new();
        while let Some(r) = r_iter.next().await? {
            list.push(row_to_json(&r)?);
        }
        row_counts.insert("project_milestones".to_string(), json!(list.len()));
        data.insert("project_milestones".to_string(), json!(list));
    }

    let pe_rows = conn
        .query(
            "SELECT t.* FROM project_expenses t JOIN projects p ON p.id = t.project_id WHERE p.org_id = ? ORDER BY t.id",
            [LibsqlValue::Integer(org_id)],
        )
        .await;
    if let Ok(mut r_iter) = pe_rows {
        let mut list = Vec::new();
        while let Some(r) = r_iter.next().await? {
            list.push(row_to_json(&r)?);
        }
        row_counts.insert("project_expenses".to_string(), json!(list.len()));
        data.insert("project_expenses".to_string(), json!(list));
    }

    // Org members
    let mut mem_rows = conn
        .query(
            "SELECT m.user_id, m.role, m.joined_at, u.username, u.email, u.display_name \
             FROM org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? ORDER BY m.id",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;

    let mut members = Vec::new();
    while let Some(r) = mem_rows.next().await? {
        members.push(row_to_json(&r)?);
    }
    row_counts.insert("members".to_string(), json!(members.len()));
    data.insert("members".to_string(), json!(members));

    let now_str = Utc::now().to_rfc3339();

    let event_payload = json!({
        "rows": row_counts,
        "include_files": include_files
    });

    emit_event_full(
        conn,
        Some(org_id),
        "org.exported",
        Some("orgs"),
        Some(org_id),
        Some(&event_payload),
        user_id,
    )
    .await?;

    let mut envelope = serde_json::Map::new();
    envelope.insert("format".to_string(), json!("rook-org-export-v1"));
    envelope.insert("exported_at".to_string(), json!(now_str));
    envelope.insert("row_counts".to_string(), json!(row_counts));
    for (k, v) in data {
        envelope.insert(k, v);
    }

    Ok(JsonValue::Object(envelope))
}

async fn query_table_json_list(
    conn: &Connection,
    table: &str,
    org_id: i64,
) -> Result<Vec<JsonValue>, AppError> {
    let sql = format!("SELECT * FROM {} WHERE org_id = ? ORDER BY id", table);
    let mut rows = match conn.query(&sql, [LibsqlValue::Integer(org_id)]).await {
        Ok(r) => r,
        Err(_) => return Ok(Vec::new()),
    };
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

async fn write_bundle_csv(
    zip: &mut StreamingZipWriter,
    zip_name: &str,
    dataset_key: &str,
    res: exports::ExportResult,
    exported_datasets: &mut Vec<String>,
) -> Result<(), AppError> {
    zip.write_bytes_entry(zip_name, &res.content)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    exported_datasets.push(format!("{}:{}", dataset_key, res.rows_count));
    Ok(())
}

pub async fn stream_org_bundle_zip(
    state: AppState,
    org_id: i64,
    user_id: i64,
    datasets: Vec<String>,
    date_from: Option<String>,
    date_to: Option<String>,
    include_files: bool,
    tx: mpsc::Sender<Result<Bytes, io::Error>>,
) -> Result<(), AppError> {
    let conn = state.conn()?;
    let mut org_rows = conn
        .query(
            "SELECT * FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let org_row = org_rows.next().await?.ok_or(AppError::NotFound)?;
    let mut organization = row_to_json(&org_row)?;
    crate::db::organizations::public_org_fields(&mut organization);

    let all_requested = datasets.is_empty() || datasets.iter().any(|d| d == "all");
    let wanted: HashSet<String> = datasets
        .iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let wants = |name: &str| all_requested || wanted.contains(name);

    let df = date_from.as_deref();
    let dt = date_to.as_deref();

    let mut zip = StreamingZipWriter::new(tx);
    let mut exported_datasets: Vec<String> = Vec::new();

    if wants("settings") {
        let mut settings_obj = serde_json::Map::new();
        settings_obj.insert("organization".to_string(), organization.clone());
        for tbl in [
            "org_modules",
            "tax_rates",
            "departments",
            "pay_groups",
            "pay_rate_rules",
            "document_templates",
        ] {
            let rows = query_table_json_list(&conn, tbl, org_id).await?;
            settings_obj.insert(tbl.to_string(), JsonValue::Array(rows));
        }
        let mut mem_rows = conn
            .query(
                "SELECT m.user_id, m.role, m.joined_at, u.username, u.email, u.display_name \
                 FROM org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? ORDER BY m.id",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        let mut members = Vec::new();
        while let Some(r) = mem_rows.next().await? {
            members.push(row_to_json(&r)?);
        }
        settings_obj.insert("members".to_string(), JsonValue::Array(members));
        let json_bytes = serde_json::to_vec_pretty(&JsonValue::Object(settings_obj))
            .map_err(|e| AppError::Internal(e.to_string()))?;
        zip.write_bytes_entry("json/organization.json", &json_bytes)
            .await
            .map_err(|e| AppError::Internal(e.to_string()))?;
        exported_datasets.push("settings".to_string());
    }

    let manifest = json!({
        "format": "rook-bundle-v1",
        "org_id": org_id,
        "org_name": organization.get("name").and_then(|v| v.as_str()).unwrap_or(""),
        "currency": organization.get("currency").and_then(|v| v.as_str()).unwrap_or("USD"),
        "exported_at": Utc::now().to_rfc3339(),
        "date_from": df,
        "date_to": dt,
        "include_files": include_files,
        "datasets": if all_requested { vec!["all".to_string()] } else { datasets.clone() },
    });
    let manifest_bytes =
        serde_json::to_vec_pretty(&manifest).map_err(|e| AppError::Internal(e.to_string()))?;
    zip.write_bytes_entry("manifest.json", &manifest_bytes)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;

    let pii_vault = crate::db::pii::PiiVault::default();

    if wants("clients") {
        if let Ok(res) = exports::export_clients(&conn, org_id, None).await {
            write_bundle_csv(
                &mut zip,
                "csv/clients.csv",
                "clients",
                res,
                &mut exported_datasets,
            )
            .await?;
        }
    }
    if wants("suppliers") {
        if let Ok(res) = exports::export_suppliers(&conn, org_id, None).await {
            write_bundle_csv(
                &mut zip,
                "csv/suppliers.csv",
                "suppliers",
                res,
                &mut exported_datasets,
            )
            .await?;
        }
    }
    if wants("purchases") {
        if let Ok(res) = exports::export_purchases(&conn, org_id, None, df, dt).await {
            write_bundle_csv(
                &mut zip,
                "csv/purchases.csv",
                "purchases",
                res,
                &mut exported_datasets,
            )
            .await?;
        }
    }
    if wants("items") {
        if let Ok(res) = exports::export_items(
            &conn, org_id, true, true, None, None, None, None, false, None, None,
        )
        .await
        {
            write_bundle_csv(
                &mut zip,
                "csv/items.csv",
                "items",
                res,
                &mut exported_datasets,
            )
            .await?;
        }
    }
    if wants("invoices") {
        if let Ok(res) = exports::export_documents(&conn, org_id, "invoice", None, df, dt).await {
            write_bundle_csv(
                &mut zip,
                "csv/invoices.csv",
                "invoices",
                res,
                &mut exported_datasets,
            )
            .await?;
        }
    }
    if wants("quotes") {
        if let Ok(res) = exports::export_documents(&conn, org_id, "quote", None, df, dt).await {
            write_bundle_csv(
                &mut zip,
                "csv/quotes.csv",
                "quotes",
                res,
                &mut exported_datasets,
            )
            .await?;
        }
    }
    if wants("credit_notes") {
        if let Ok(res) = exports::export_documents(&conn, org_id, "credit_note", None, df, dt).await
        {
            write_bundle_csv(
                &mut zip,
                "csv/credit_notes.csv",
                "credit_notes",
                res,
                &mut exported_datasets,
            )
            .await?;
        }
    }
    if wants("payments") {
        if let Ok(res) = exports::export_invoice_payments(&conn, org_id, df, dt).await {
            write_bundle_csv(
                &mut zip,
                "csv/payments.csv",
                "payments",
                res,
                &mut exported_datasets,
            )
            .await?;
        }
    }
    if wants("sales") {
        if let Ok(res) = exports::export_sales(
            &conn, org_id, df, dt, None, None, None, false, false, None, None,
        )
        .await
        {
            write_bundle_csv(
                &mut zip,
                "csv/sales.csv",
                "sales",
                res,
                &mut exported_datasets,
            )
            .await?;
        }
    }
    if wants("projects") {
        if let Ok(res) = exports::export_projects(&conn, org_id).await {
            write_bundle_csv(
                &mut zip,
                "csv/projects.csv",
                "projects",
                res,
                &mut exported_datasets,
            )
            .await?;
        }
    }
    if wants("employees") {
        if let Ok(res) = exports::export_employees(&conn, org_id, &pii_vault, true).await {
            write_bundle_csv(
                &mut zip,
                "csv/employees.csv",
                "employees",
                res,
                &mut exported_datasets,
            )
            .await?;
        }
    }
    if wants("timesheets") {
        if let Ok(res) =
            exports::export_timesheets(&conn, org_id, None, None, df, dt, None, true).await
        {
            write_bundle_csv(
                &mut zip,
                "csv/timesheets.csv",
                "timesheets",
                res,
                &mut exported_datasets,
            )
            .await?;
        }
    }
    if wants("payroll") {
        if let Ok(res) = exports::export_payroll_runs_summary(&conn, org_id).await {
            write_bundle_csv(
                &mut zip,
                "csv/payroll_runs.csv",
                "payroll_runs",
                res,
                &mut exported_datasets,
            )
            .await?;
        }
        if let Ok(mut run_rows) = conn
            .query(
                "SELECT id, run_number FROM payroll_runs WHERE org_id = ? ORDER BY id DESC LIMIT 200",
                [LibsqlValue::Integer(org_id)],
            )
            .await
        {
            let mut runs = Vec::new();
            while let Some(r) = run_rows.next().await? {
                let id = r.get_value(0).ok().and_then(|v| v.as_integer().copied()).unwrap_or(0);
                let rn = r.get_value(1).ok().and_then(|v| v.as_text().map(|s| s.to_string())).unwrap_or_default();
                if id > 0 {
                    runs.push((id, rn));
                }
            }
            for (run_id, run_no) in runs {
                if let Ok(res) =
                    exports::export_payroll_run(&conn, org_id, run_id, "csv", &pii_vault, true)
                        .await
                {
                    let safe_rn = sanitize_zip_path(if run_no.is_empty() { "run" } else { &run_no });
                    let entry = format!("csv/payroll/{}.csv", safe_rn);
                    write_bundle_csv(&mut zip, &entry, &format!("payroll_{}", run_id), res, &mut exported_datasets).await?;
                }
            }
        }
    }
    if wants("events") {
        if let Ok(res) = exports::export_events(&conn, org_id, None, df, dt).await {
            write_bundle_csv(
                &mut zip,
                "csv/audit_events.csv",
                "events",
                res,
                &mut exported_datasets,
            )
            .await?;
        }
    }

    let mut files_count = 0_usize;
    if include_files {
        let mut last_id = 0_i64;
        let mut file_index_rows: Vec<Vec<String>> = Vec::new();
        loop {
            let mut att_rows = match conn
                .query(
                    "SELECT id, owner_type, owner_id, filename, mime_type, size_bytes, storage_key, created_at \
                     FROM attachments WHERE org_id = ? AND id > ? ORDER BY id ASC LIMIT 100",
                    [LibsqlValue::Integer(org_id), LibsqlValue::Integer(last_id)],
                )
                .await
            {
                Ok(r) => r,
                Err(_) => break,
            };

            let mut batch = Vec::new();
            while let Some(r) = att_rows.next().await? {
                batch.push(row_to_json(&r)?);
            }
            if batch.is_empty() {
                break;
            }

            for att in batch {
                let att_id = att.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                if att_id > last_id {
                    last_id = att_id;
                }
                let owner_type = att
                    .get("owner_type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("misc");
                let owner_id = att.get("owner_id").and_then(|v| v.as_i64()).unwrap_or(0);
                let filename = att
                    .get("filename")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or("attachment.bin");
                let storage_key = att
                    .get("storage_key")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty());
                let zip_entry = sanitize_zip_path(&format!(
                    "files/{}/{}/{}_{}",
                    owner_type, owner_id, att_id, filename
                ));

                let mut status_label = "archived";
                if let Some(key) = storage_key
                    && state.storage.configured()
                {
                    match state.storage.download_response(key).await {
                        Ok(mut resp) => {
                            let mut entry = zip
                                .begin_entry(&zip_entry)
                                .await
                                .map_err(|e| AppError::Internal(e.to_string()))?;
                            while let Some(chunk) = resp
                                .chunk()
                                .await
                                .map_err(|e| AppError::Internal(e.to_string()))?
                            {
                                entry
                                    .write_chunk(&mut zip, &chunk)
                                    .await
                                    .map_err(|e| AppError::Internal(e.to_string()))?;
                            }
                            entry
                                .finish(&mut zip)
                                .await
                                .map_err(|e| AppError::Internal(e.to_string()))?;
                            files_count += 1;
                        }
                        Err(_) => {
                            status_label = "missing_remote";
                        }
                    }
                } else {
                    let mut blob_rows = conn
                        .query(
                            "SELECT bytes, data FROM attachments WHERE id = ? AND org_id = ?",
                            [LibsqlValue::Integer(att_id), LibsqlValue::Integer(org_id)],
                        )
                        .await?;
                    let blob_data = if let Some(b_row) = blob_rows.next().await? {
                        match b_row.get_value(0) {
                            Ok(LibsqlValue::Blob(b)) if !b.is_empty() => Some(b.clone()),
                            _ => match b_row.get_value(1) {
                                Ok(LibsqlValue::Blob(b)) if !b.is_empty() => Some(b.clone()),
                                _ => None,
                            },
                        }
                    } else {
                        None
                    };
                    if let Some(bytes) = blob_data {
                        zip.write_bytes_entry(&zip_entry, &bytes)
                            .await
                            .map_err(|e| AppError::Internal(e.to_string()))?;
                        files_count += 1;
                    } else {
                        status_label = "empty";
                    }
                }

                file_index_rows.push(vec![
                    sanitize_cell(&att_id.to_string(), true),
                    sanitize_cell(owner_type, false),
                    sanitize_cell(&owner_id.to_string(), true),
                    sanitize_cell(filename, false),
                    sanitize_cell(&zip_entry, false),
                    sanitize_cell(
                        att.get("mime_type").and_then(|v| v.as_str()).unwrap_or(""),
                        false,
                    ),
                    sanitize_cell(
                        &att.get("size_bytes")
                            .and_then(|v| v.as_i64())
                            .unwrap_or(0)
                            .to_string(),
                        true,
                    ),
                    sanitize_cell(status_label, false),
                    sanitize_cell(
                        att.get("created_at").and_then(|v| v.as_str()).unwrap_or(""),
                        false,
                    ),
                ]);
            }
        }

        if !file_index_rows.is_empty() {
            let file_manifest = build_csv(
                &[
                    "Attachment ID",
                    "Owner Type",
                    "Owner ID",
                    "Original Filename",
                    "Archive Path",
                    "MIME Type",
                    "Size Bytes",
                    "Status",
                    "Created At",
                ],
                &file_index_rows,
            );
            zip.write_bytes_entry("files/manifest.csv", &file_manifest)
                .await
                .map_err(|e| AppError::Internal(e.to_string()))?;
        }
    }

    let event_payload = json!({
        "format": "zip-bundle-v1",
        "datasets": exported_datasets,
        "files_archived": files_count,
        "include_files": include_files,
    });
    let _ = emit_event_full(
        &conn,
        Some(org_id),
        "org.exported",
        Some("orgs"),
        Some(org_id),
        Some(&event_payload),
        Some(user_id),
    )
    .await;

    zip.finish()
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    Ok(())
}

pub async fn request_deletion(
    conn: &Connection,
    org_id: i64,
    user_id: i64,
    confirm_slug: &str,
    grace_days: i64,
) -> Result<JsonValue, AppError> {
    request_deletion_with_audit(conn, org_id, user_id, confirm_slug, grace_days, None).await
}

pub async fn request_deletion_with_audit(
    conn: &Connection,
    org_id: i64,
    user_id: i64,
    confirm_slug: &str,
    grace_days: i64,
    audit_ctx: Option<&crate::audit::AuditContext>,
) -> Result<JsonValue, AppError> {
    let mut rows = conn
        .query(
            "SELECT id, slug, status FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;

    let (slug, status) = if let Some(r) = rows.next().await? {
        (
            r.get_value(1)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default(),
            r.get_value(2)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default(),
        )
    } else {
        return Err(AppError::NotFound);
    };

    if status != "active" {
        return Err(AppError::NotFound);
    }

    if confirm_slug.trim().to_lowercase() != slug.to_lowercase() {
        return Err(AppError::UnprocessableEntity(
            "Type the organization's slug to confirm deletion".to_string(),
        ));
    }

    let now = Utc::now();
    let purge_after = (now + Duration::days(grace_days)).to_rfc3339();

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    tx.execute(
        "UPDATE orgs SET status = 'pending_deletion', deletion_requested_at = datetime('now'), \
         deletion_requested_by = ?, updated_at = datetime('now') WHERE id = ?",
        [LibsqlValue::Integer(user_id), LibsqlValue::Integer(org_id)],
    )
    .await?;

    tx.execute(
        "UPDATE api_keys SET revoked_at = datetime('now') WHERE org_id = ? AND revoked_at IS NULL",
        [LibsqlValue::Integer(org_id)],
    )
    .await?;

    let event_payload = json!({
        "purge_after": purge_after,
        "grace_days": grace_days
    });

    if let Some(actx) = audit_ctx {
        let ev = crate::audit::AuditEvent::from_context(
            actx,
            "org.deletion_requested",
            crate::audit::AuditCategory::Governance,
            "orgs",
            Some(org_id),
        )
        .with_metadata(event_payload);
        crate::audit::persist_audit_event(&tx, &ev).await?;
    } else {
        emit_event_full(
            &tx,
            Some(org_id),
            "org.deletion_requested",
            Some("orgs"),
            Some(org_id),
            Some(&event_payload),
            Some(user_id),
        )
        .await?;
    }
    tx.commit().await?;

    Ok(json!({
        "status": "pending_deletion",
        "org_id": org_id,
        "purge_after": purge_after
    }))
}

pub async fn list_pending_deletion(
    conn: &Connection,
    user_id: i64,
    is_super_admin: bool,
    grace_days: i64,
) -> Result<Vec<JsonValue>, AppError> {
    let mut rows = if is_super_admin {
        conn.query(
            "SELECT id, slug, name, deletion_requested_at FROM orgs WHERE status = 'pending_deletion' ORDER BY id",
            (),
        )
        .await?
    } else {
        conn.query(
            "SELECT o.id, o.slug, o.name, o.deletion_requested_at FROM orgs o \
             JOIN org_members m ON m.org_id = o.id \
             WHERE o.status = 'pending_deletion' AND m.user_id = ? AND m.role = 'owner' ORDER BY o.id",
            [LibsqlValue::Integer(user_id)],
        )
        .await?
    };

    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        let mut row_j = row_to_json(&r)?;
        let del_req = row_j.get("deletion_requested_at").and_then(|s| s.as_str());
        let purge_after = del_req.and_then(|s| {
            let trimmed = s.trim();
            let parsed = chrono::DateTime::parse_from_rfc3339(trimmed)
                .map(|dt| dt.with_timezone(&Utc))
                .ok()
                .or_else(|| {
                    chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S")
                        .ok()
                        .map(|ndt| ndt.and_utc())
                });
            parsed.map(|dt| (dt + Duration::days(grace_days)).to_rfc3339())
        });
        if let Some(obj) = row_j.as_object_mut() {
            obj.insert("purge_after".to_string(), json!(purge_after));
        }
        out.push(row_j);
    }
    Ok(out)
}

pub async fn restore_org(
    conn: &Connection,
    user_id: i64,
    is_super_admin: bool,
    deleted_org_id: i64,
) -> Result<JsonValue, AppError> {
    restore_org_with_audit(conn, user_id, is_super_admin, deleted_org_id, None).await
}

pub async fn restore_org_with_audit(
    conn: &Connection,
    user_id: i64,
    is_super_admin: bool,
    deleted_org_id: i64,
    audit_ctx: Option<&crate::audit::AuditContext>,
) -> Result<JsonValue, AppError> {
    let pending = list_pending_deletion(conn, user_id, is_super_admin, 0).await?;
    let is_allowed = pending
        .iter()
        .any(|p| p.get("id").and_then(|v| v.as_i64()) == Some(deleted_org_id));

    if !is_allowed {
        return Err(AppError::NotFound);
    }

    let tx = conn
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let updated = tx.execute(
        "UPDATE orgs SET status = 'active', deletion_requested_at = NULL, \
         deletion_requested_by = NULL, updated_at = datetime('now') WHERE id = ? AND status = 'pending_deletion' AND purge_started_at IS NULL",
        [LibsqlValue::Integer(deleted_org_id)],
    )
    .await?;
    if updated == 0 {
        return Err(AppError::Conflict(
            "Organization purge has already started".to_string(),
        ));
    }

    if let Some(actx) = audit_ctx {
        let mut ctx_owned = actx.clone();
        ctx_owned.org_id = Some(deleted_org_id);
        let ev = crate::audit::AuditEvent::from_context(
            &ctx_owned,
            "org.deletion_cancelled",
            crate::audit::AuditCategory::Governance,
            "orgs",
            Some(deleted_org_id),
        );
        crate::audit::persist_audit_event(&tx, &ev).await?;
    } else {
        emit_event_full(
            &tx,
            Some(deleted_org_id),
            "org.deletion_cancelled",
            Some("orgs"),
            Some(deleted_org_id),
            None,
            Some(user_id),
        )
        .await?;
    }
    tx.commit().await?;

    Ok(json!({
        "status": "active",
        "org_id": deleted_org_id
    }))
}
