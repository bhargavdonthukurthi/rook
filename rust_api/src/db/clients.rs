use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use crate::routes::clients::ClientPayload;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Value, json};

async fn clients_has_tax_id(db: &Connection) -> Result<bool, AppError> {
    let mut rows = db.query("PRAGMA table_info(clients)", ()).await?;
    let mut found = false;
    while let Some(row) = rows.next().await? {
        if row.get::<String>(1).ok().as_deref() == Some("tax_id") {
            found = true;
        }
    }
    Ok(found)
}

pub async fn list_by_org(db: &Connection, org_id: i64) -> Result<Vec<Value>, AppError> {
    list_by_org_paginated(db, org_id, None, None, None).await
}

pub async fn list_by_org_paginated(
    db: &Connection,
    org_id: i64,
    search: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = "SELECT * FROM clients WHERE org_id = ?".to_string();
    let mut args = vec![LibsqlValue::Integer(org_id)];
    if let Some(q) = search.map(str::trim).filter(|s| !s.is_empty()) {
        let like = format!("%{}%", q.to_lowercase());
        if clients_has_tax_id(db).await? {
            sql.push_str(
                " AND (LOWER(name) LIKE ? OR LOWER(contact_name) LIKE ? OR LOWER(email) LIKE ? \
                 OR LOWER(phone) LIKE ? OR LOWER(COALESCE(tax_id, '')) LIKE ? \
                 OR LOWER(COALESCE(json_extract(meta_json, '$.display_name'), '')) LIKE ?)",
            );
            for _ in 0..6 {
                args.push(LibsqlValue::Text(like.clone()));
            }
        } else {
            sql.push_str(
                " AND (LOWER(name) LIKE ? OR LOWER(contact_name) LIKE ? OR LOWER(email) LIKE ? \
                 OR LOWER(phone) LIKE ? \
                 OR LOWER(COALESCE(json_extract(meta_json, '$.display_name'), '')) LIKE ?)",
            );
            for _ in 0..5 {
                args.push(LibsqlValue::Text(like.clone()));
            }
        }
    }
    sql.push_str(" ORDER BY created_at DESC, id DESC");
    crate::db::append_pagination(&mut sql, &mut args, limit, offset);
    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(args).await?;
    let mut clients = Vec::new();

    while let Some(row) = rows.next().await? {
        clients.push(row_to_json(&row)?);
    }

    Ok(clients)
}

pub async fn find_by_id(
    db: &Connection,
    org_id: i64,
    client_id: i64,
) -> Result<Option<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM clients WHERE org_id = ? AND id = ?")
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ])
        .await?;

    if let Some(row) = rows.next().await? {
        Ok(Some(row_to_json(&row)?))
    } else {
        Ok(None)
    }
}

pub async fn save_client(
    db: &Connection,
    org_id: i64,
    payload: ClientPayload,
    client_id: Option<i64>,
    user_id: i64,
) -> Result<Value, AppError> {
    let existing = if let Some(id) = client_id {
        let row = find_by_id(db, org_id, id)
            .await?
            .ok_or(AppError::ResourceNotFound)?;
        if row.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::Conflict(
                "Restore this client before editing it.".into(),
            ));
        }
        Some(row)
    } else {
        None
    };

    let incoming_meta = if payload.meta_json.is_object() {
        Some(&payload.meta_json)
    } else {
        None
    };
    let merged_meta = crate::db::replace_meta_preserving(
        existing.as_ref().and_then(|e| e.get("meta_json")),
        incoming_meta,
        &[
            "collection_status",
            "next_follow_up_date",
            "collection_note",
            "walk_in",
        ],
    );
    let tax_id = {
        let direct = payload.tax_id.trim();
        if !direct.is_empty() {
            direct.to_string()
        } else {
            merged_meta
                .get("tax_id")
                .or_else(|| merged_meta.get("trn"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .unwrap_or("")
                .to_string()
        }
    };
    let meta_json_str = serde_json::to_string(&merged_meta).unwrap_or_else(|_| "{}".to_string());

    let has_tax_id = clients_has_tax_id(db).await?;
    let mut args = vec![
        LibsqlValue::Text(payload.name.clone()),
        LibsqlValue::Text(payload.contact_name.clone()),
        LibsqlValue::Text(payload.email.clone()),
        LibsqlValue::Text(payload.phone.clone()),
        LibsqlValue::Text(payload.address.clone()),
        LibsqlValue::Text(payload.industry.clone()),
        LibsqlValue::Text(payload.website.clone()),
    ];
    if has_tax_id {
        args.push(LibsqlValue::Text(tax_id));
    }
    args.push(LibsqlValue::Text(payload.notes.clone()));
    args.push(LibsqlValue::Text(payload.status.clone()));
    args.push(LibsqlValue::Text(meta_json_str));

    let final_id;

    if let Some(id) = client_id {
        // UPDATE
        args.push(LibsqlValue::Integer(org_id));
        args.push(LibsqlValue::Integer(id));

        let sql = if has_tax_id {
            "UPDATE clients SET name=?, contact_name=?, email=?, phone=?, address=?, industry=?, \
             website=?, tax_id=?, notes=?, status=?, meta_json=?, updated_at=datetime('now') \
             WHERE org_id = ? AND id = ?"
        } else {
            "UPDATE clients SET name=?, contact_name=?, email=?, phone=?, address=?, industry=?, \
             website=?, notes=?, status=?, meta_json=?, updated_at=datetime('now') \
             WHERE org_id = ? AND id = ?"
        };
        db.execute(sql, args).await?;
        final_id = id;
    } else {
        // INSERT
        let mut insert_args = vec![LibsqlValue::Integer(org_id)];
        insert_args.extend(args);

        let sql = if has_tax_id {
            "INSERT INTO clients (org_id, name, contact_name, email, phone, address, industry, website, tax_id, notes, status, meta_json) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        } else {
            "INSERT INTO clients (org_id, name, contact_name, email, phone, address, industry, website, notes, status, meta_json) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        };
        db.execute(sql, insert_args).await?;
        final_id = db.last_insert_rowid();
    }

    // Domain Event emission (matching migration 6 schema)
    let event_type = if client_id.is_none() {
        "client.created"
    } else {
        "client.updated"
    };

    let event_payload = serde_json::json!({
        "name": payload.name,
        "email": payload.email,
        "status": payload.status,
    });

    emit_event(
        db,
        org_id,
        event_type,
        "clients",
        final_id,
        Some(&event_payload),
        Some(user_id),
    )
    .await?;

    // Refetch to return full mapped shape
    match find_by_id(db, org_id, final_id).await? {
        Some(client) => Ok(client),
        None => Err(AppError::Internal(
            "Failed to read back saved client".to_string(),
        )),
    }
}

pub async fn delete_client(
    db: &Connection,
    org_id: i64,
    client_id: i64,
    user_id: i64,
) -> Result<(), AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let client = find_by_id(&tx, org_id, client_id)
        .await?
        .ok_or(AppError::ResourceNotFound)?;
    if client.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::BadRequest(
            "Archive this client before deleting it.".into(),
        ));
    }
    let mut walk_in = tx.query("SELECT 1 FROM clients WHERE org_id = ? AND id = ? AND json_valid(meta_json) AND json_extract(meta_json, '$.walk_in') = 1", [org_id, client_id]).await?;
    if walk_in.next().await?.is_some() {
        return Err(AppError::Conflict(
            "The walk-in customer cannot be deleted.".into(),
        ));
    }
    drop(walk_in);
    if crate::db::references::has_references(
        &tx,
        org_id,
        client_id,
        &["client_id"],
        &["customer_account_summary", "customer_account_dirty"],
    )
    .await?
    {
        return Err(AppError::Conflict("This client has linked records and cannot be deleted. Keep it archived to preserve its history.".into()));
    }
    if crate::db::governance::has_active_legal_hold_tx(&tx, org_id, "clients", Some(client_id))
        .await?
    {
        return Err(AppError::Conflict(
            "This client is under an active legal hold and cannot be deleted.".into(),
        ));
    }
    tx.execute(
        "DELETE FROM clients WHERE org_id = ? AND id = ?",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(client_id),
        ],
    )
    .await?;

    // Domain event
    emit_event(
        &tx,
        org_id,
        "client.deleted",
        "clients",
        client_id,
        None,
        Some(user_id),
    )
    .await?;
    tx.commit().await?;

    Ok(())
}

pub async fn set_client_archived(
    db: &Connection,
    org_id: i64,
    client_id: i64,
    user_id: i64,
    archived: bool,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut system_rows = tx.query("SELECT 1 FROM clients WHERE org_id = ? AND id = ? AND json_valid(meta_json) AND json_extract(meta_json, '$.walk_in') = 1", [org_id, client_id]).await?;
    if system_rows.next().await?.is_some() {
        return Err(AppError::Conflict(
            "The walk-in customer cannot be archived.".into(),
        ));
    }
    drop(system_rows);
    let changed = tx.execute(if archived { "UPDATE clients SET archived_at = datetime('now'), updated_at = datetime('now') WHERE org_id = ? AND id = ? AND archived_at IS NULL" } else { "UPDATE clients SET archived_at = NULL, updated_at = datetime('now') WHERE org_id = ? AND id = ? AND archived_at IS NOT NULL" }, [org_id, client_id]).await?;
    if changed != 1 {
        return Err(AppError::Conflict(
            "Client not found or already in the requested state.".into(),
        ));
    }
    emit_event(
        &tx,
        org_id,
        if archived {
            "client.archived"
        } else {
            "client.restored"
        },
        "clients",
        client_id,
        None,
        Some(user_id),
    )
    .await?;
    tx.commit().await?;
    find_by_id(db, org_id, client_id)
        .await?
        .ok_or(AppError::ResourceNotFound)
}

pub async fn import_clients(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    payload: Value,
) -> Result<Value, AppError> {
    let dry_run = payload
        .get("dry_run")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let rows = payload
        .get("rows")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if rows.is_empty() || rows.len() > 500 {
        return Err(AppError::UnprocessableEntity(
            "Client import accepts 1 to 500 rows per request".to_string(),
        ));
    }
    let duplicates = payload
        .get("duplicates")
        .and_then(|v| v.as_str())
        .unwrap_or("update");

    let get_str = |r: &Value, k: &str| -> String {
        r.get(k)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string()
    };

    struct ValidClientRow {
        idx: usize,
        name: String,
        display_name: String,
        contact_name: String,
        email: String,
        phone: String,
        industry: String,
        website: String,
        tax_id: String,
        address: String,
        notes: String,
        status: String,
    }

    let mut errors: Vec<Value> = Vec::new();
    let mut results: Vec<Value> = Vec::new();
    let mut validated: Vec<Option<ValidClientRow>> = Vec::with_capacity(rows.len());

    for (idx, r) in rows.iter().enumerate() {
        let name = get_str(r, "name");
        if name.is_empty() {
            errors.push(json!({
                "index": idx,
                "field": "name",
                "message": "Client name is required",
            }));
            results.push(json!({ "index": idx, "action": "error", "client_id": Value::Null }));
            validated.push(None);
            continue;
        }
        let status_raw = get_str(r, "status");
        let status = if status_raw.eq_ignore_ascii_case("inactive") {
            "Inactive".to_string()
        } else {
            "Active".to_string()
        };
        validated.push(Some(ValidClientRow {
            idx,
            name,
            display_name: get_str(r, "display_name"),
            contact_name: get_str(r, "contact_name"),
            email: get_str(r, "email"),
            phone: get_str(r, "phone"),
            industry: get_str(r, "industry"),
            website: get_str(r, "website"),
            tax_id: get_str(r, "tax_id"),
            address: get_str(r, "address"),
            notes: get_str(r, "notes"),
            status,
        }));
    }

    let mut by_name: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    let mut by_tax: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    let mut existing_meta: std::collections::HashMap<i64, Value> = std::collections::HashMap::new();

    let mut ex_rows = db
        .query(
            "SELECT id, name, tax_id, meta_json FROM clients WHERE org_id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    while let Some(r) = ex_rows.next().await? {
        let j = row_to_json(&r)?;
        let id = j.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let nl = j
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase();
        let tl = j
            .get("tax_id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase();
        let meta_val = match j.get("meta_json") {
            Some(Value::String(s)) => {
                serde_json::from_str::<Value>(s).unwrap_or_else(|_| json!({}))
            }
            Some(v) if v.is_object() => v.clone(),
            _ => json!({}),
        };
        if !nl.is_empty() {
            by_name.entry(nl).or_insert(id);
        }
        if !tl.is_empty() {
            by_tax.entry(tl).or_insert(id);
        }
        existing_meta.insert(id, meta_val);
    }

    let mut created = 0_i64;
    let mut updated = 0_i64;
    let mut skipped = 0_i64;
    let will_commit = !dry_run && errors.is_empty();
    let mut tx_opt = if will_commit {
        Some(
            db.transaction_with_behavior(libsql::TransactionBehavior::Immediate)
                .await?,
        )
    } else {
        None
    };

    for item in validated.into_iter().flatten() {
        let matched = (!item.tax_id.is_empty())
            .then(|| by_tax.get(&item.tax_id.to_lowercase()).copied())
            .flatten()
            .or_else(|| by_name.get(&item.name.to_lowercase()).copied());

        let patch = if item.display_name.is_empty() {
            json!({})
        } else {
            json!({ "display_name": item.display_name })
        };

        if let Some(eid) = matched {
            if duplicates == "skip" {
                skipped += 1;
                results.push(json!({ "index": item.idx, "action": "skip", "client_id": eid }));
                continue;
            }
            if let Some(tx) = tx_opt.as_ref() {
                let prev = existing_meta
                    .get(&eid)
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                let merged = crate::db::merge_meta_patch(Some(&prev), Some(&patch), &[]);
                tx.execute(
                    "UPDATE clients SET name=?, contact_name=?, email=?, phone=?, address=?, \
                     industry=?, website=?, tax_id=?, notes=?, status=?, meta_json=?, updated_at=datetime('now') \
                     WHERE org_id=? AND id=?",
                    [
                        LibsqlValue::Text(item.name.clone()),
                        LibsqlValue::Text(item.contact_name.clone()),
                        LibsqlValue::Text(item.email.clone()),
                        LibsqlValue::Text(item.phone.clone()),
                        LibsqlValue::Text(item.address.clone()),
                        LibsqlValue::Text(item.industry.clone()),
                        LibsqlValue::Text(item.website.clone()),
                        LibsqlValue::Text(item.tax_id.clone()),
                        LibsqlValue::Text(item.notes.clone()),
                        LibsqlValue::Text(item.status.clone()),
                        LibsqlValue::Text(merged.to_string()),
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(eid),
                    ],
                )
                .await?;
                existing_meta.insert(eid, merged);
            }
            updated += 1;
            results.push(json!({ "index": item.idx, "action": "update", "client_id": eid }));
        } else {
            let cid = if let Some(tx) = tx_opt.as_ref() {
                tx.execute(
                    "INSERT INTO clients (org_id, name, contact_name, email, phone, address, industry, website, tax_id, notes, status, meta_json) \
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    [
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Text(item.name.clone()),
                        LibsqlValue::Text(item.contact_name.clone()),
                        LibsqlValue::Text(item.email.clone()),
                        LibsqlValue::Text(item.phone.clone()),
                        LibsqlValue::Text(item.address.clone()),
                        LibsqlValue::Text(item.industry.clone()),
                        LibsqlValue::Text(item.website.clone()),
                        LibsqlValue::Text(item.tax_id.clone()),
                        LibsqlValue::Text(item.notes.clone()),
                        LibsqlValue::Text(item.status.clone()),
                        LibsqlValue::Text(patch.to_string()),
                    ],
                )
                .await?;
                let new_id = tx.last_insert_rowid();
                by_name.insert(item.name.to_lowercase(), new_id);
                if !item.tax_id.is_empty() {
                    by_tax.insert(item.tax_id.to_lowercase(), new_id);
                }
                existing_meta.insert(new_id, patch);
                Some(new_id)
            } else {
                None
            };
            created += 1;
            results.push(json!({ "index": item.idx, "action": "create", "client_id": cid }));
        }
    }

    if let Some(tx) = tx_opt.take() {
        emit_event(
            &tx,
            org_id,
            "client.imported",
            "clients",
            org_id,
            Some(&json!({ "created": created, "updated": updated, "skipped": skipped })),
            user_id,
        )
        .await?;
        tx.commit().await?;
    }

    Ok(json!({
        "dry_run": dry_run,
        "created": created,
        "updated": updated,
        "skipped": skipped,
        "errors": errors,
        "warnings": [],
        "results": results,
    }))
}
