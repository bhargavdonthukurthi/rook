use crate::db::{emit_event, row_to_json};
use crate::error::AppError;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[allow(dead_code)]
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct DocumentPayload {
    pub kind: String,
    pub client_id: Option<i64>,
    pub project_id: Option<i64>,
    pub reference: Option<String>,
    pub recipient: Option<String>,
    #[serde(default)]
    pub client_email: String,
    #[serde(default)]
    pub client_address: String,
    #[serde(default = "default_status")]
    pub status: String,
    pub issue_date: Option<String>,
    pub due_date: Option<String>,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub tax_percent: f64,
    #[serde(default)]
    pub items_json: Value,
    #[serde(default)]
    pub total: f64,
    #[serde(default)]
    pub balance_due: f64,
    #[serde(default)]
    pub meta_json: Value,
}

#[allow(dead_code)]
fn default_status() -> String {
    "draft".to_string()
}

pub async fn list_by_org_and_kind(
    db: &Connection,
    org_id: i64,
    kind: &str,
    client_id: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = "SELECT * FROM documents WHERE org_id = ? AND kind = ?".to_string();
    let mut args = vec![
        LibsqlValue::Integer(org_id),
        LibsqlValue::Text(kind.to_string()),
    ];

    if let Some(cid) = client_id {
        sql.push_str(
            " AND (client_id = ? OR project_id IN (SELECT id FROM projects WHERE client_id = ?))",
        );
        args.push(LibsqlValue::Integer(cid));
        args.push(LibsqlValue::Integer(cid));
    }

    sql.push_str(" ORDER BY created_at DESC, id DESC");

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(args).await?;
    let mut documents = Vec::new();

    while let Some(row) = rows.next().await? {
        documents.push(row_to_json(&row)?);
    }

    Ok(documents)
}

#[allow(dead_code)]
pub async fn find_by_id(
    db: &Connection,
    org_id: i64,
    document_id: i64,
) -> Result<Option<Value>, AppError> {
    let stmt = db
        .prepare("SELECT * FROM documents WHERE org_id = ? AND id = ?")
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(document_id),
        ])
        .await?;

    if let Some(row) = rows.next().await? {
        Ok(Some(row_to_json(&row)?))
    } else {
        Ok(None)
    }
}

#[allow(dead_code)]
pub async fn save_document(
    db: &Connection,
    org_id: i64,
    payload: DocumentPayload,
    document_id: Option<i64>,
    user_id: i64,
) -> Result<Value, AppError> {
    if let Some(cid) = payload.client_id
        && crate::db::clients::find_by_id(db, org_id, cid)
            .await?
            .is_none()
    {
        return Err(AppError::ResourceNotFound);
    }

    if let Some(pid) = payload.project_id
        && crate::db::projects::find_by_id(db, org_id, pid)
            .await?
            .is_none()
    {
        return Err(AppError::ResourceNotFound);
    }

    let meta_json_str =
        serde_json::to_string(&payload.meta_json).unwrap_or_else(|_| "{}".to_string());
    let items_json_str =
        serde_json::to_string(&payload.items_json).unwrap_or_else(|_| "[]".to_string());

    let client_id_val = match payload.client_id {
        Some(id) => LibsqlValue::Integer(id),
        None => LibsqlValue::Null,
    };
    let project_id_val = match payload.project_id {
        Some(id) => LibsqlValue::Integer(id),
        None => LibsqlValue::Null,
    };
    let ref_val = match payload.reference {
        Some(r) => LibsqlValue::Text(r),
        None => LibsqlValue::Null,
    };
    let recipient_val = match payload.recipient {
        Some(r) => LibsqlValue::Text(r),
        None => LibsqlValue::Null,
    };
    let issue_date_val = match payload.issue_date {
        Some(d) => LibsqlValue::Text(d),
        None => LibsqlValue::Null,
    };
    let due_date_val = match payload.due_date {
        Some(d) => LibsqlValue::Text(d),
        None => LibsqlValue::Null,
    };

    let final_id;

    if let Some(id) = document_id {
        if find_by_id(db, org_id, id).await?.is_none() {
            return Err(AppError::ResourceNotFound);
        }

        let stmt = db
            .prepare(
                "UPDATE documents SET client_id=?, project_id=?, reference=?, recipient=?, client_email=?, \
                 client_address=?, status=?, issue_date=?, due_date=?, notes=?, tax_percent=?, \
                 items_json=?, total=?, balance_due=?, meta_json=?, updated_at=datetime('now') \
                 WHERE org_id=? AND id=? RETURNING id",
            )
            .await?;
        let mut rows = stmt
            .query([
                client_id_val,
                project_id_val,
                ref_val,
                recipient_val,
                LibsqlValue::Text(payload.client_email.clone()),
                LibsqlValue::Text(payload.client_address.clone()),
                LibsqlValue::Text(payload.status.clone()),
                issue_date_val,
                due_date_val,
                LibsqlValue::Text(payload.notes.clone()),
                LibsqlValue::Real(payload.tax_percent),
                LibsqlValue::Text(items_json_str),
                LibsqlValue::Real(payload.total),
                LibsqlValue::Real(payload.balance_due),
                LibsqlValue::Text(meta_json_str),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(id),
            ])
            .await?;

        if let Some(row) = rows.next().await? {
            let row_json = row_to_json(&row)?;
            final_id = row_json.get("id").and_then(|v| v.as_i64()).unwrap_or(id);
        } else {
            final_id = id;
        }
    } else {
        let stmt = db
            .prepare(
                "INSERT INTO documents (org_id, client_id, project_id, kind, reference, recipient, client_email, \
                 client_address, status, issue_date, due_date, notes, tax_percent, items_json, total, balance_due, \
                 created_by_user_id, meta_json) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
            )
            .await?;
        let mut rows = stmt
            .query([
                LibsqlValue::Integer(org_id),
                client_id_val,
                project_id_val,
                LibsqlValue::Text(payload.kind.clone()),
                ref_val,
                recipient_val,
                LibsqlValue::Text(payload.client_email.clone()),
                LibsqlValue::Text(payload.client_address.clone()),
                LibsqlValue::Text(payload.status.clone()),
                issue_date_val,
                due_date_val,
                LibsqlValue::Text(payload.notes.clone()),
                LibsqlValue::Real(payload.tax_percent),
                LibsqlValue::Text(items_json_str),
                LibsqlValue::Real(payload.total),
                LibsqlValue::Real(payload.balance_due),
                LibsqlValue::Integer(user_id),
                LibsqlValue::Text(meta_json_str),
            ])
            .await?;

        if let Some(row) = rows.next().await? {
            let row_json = row_to_json(&row)?;
            final_id = row_json
                .get("id")
                .and_then(|v| v.as_i64())
                .ok_or_else(|| AppError::Internal("Insert failed to return ID".to_string()))?;
        } else {
            return Err(AppError::Internal("Insert failed to return ID".to_string()));
        }
    }

    let event_type = if document_id.is_none() {
        "document.created"
    } else {
        "document.updated"
    };

    let event_payload = serde_json::json!({
        "kind": payload.kind,
        "total": payload.total,
        "status": payload.status,
    });

    emit_event(
        db,
        org_id,
        event_type,
        "documents",
        final_id,
        Some(&event_payload),
        Some(user_id),
    )
    .await?;

    match find_by_id(db, org_id, final_id).await? {
        Some(doc) => Ok(doc),
        None => Err(AppError::Internal(
            "Failed to read back saved document".to_string(),
        )),
    }
}

#[allow(dead_code)]
pub async fn delete_document(
    db: &Connection,
    org_id: i64,
    document_id: i64,
    user_id: i64,
) -> Result<(), AppError> {
    if find_by_id(db, org_id, document_id).await?.is_none() {
        return Err(AppError::ResourceNotFound);
    }

    let stmt = db
        .prepare("DELETE FROM documents WHERE org_id = ? AND id = ?")
        .await?;
    stmt.query([
        LibsqlValue::Integer(org_id),
        LibsqlValue::Integer(document_id),
    ])
    .await?;

    emit_event(
        db,
        org_id,
        "document.deleted",
        "documents",
        document_id,
        None,
        Some(user_id),
    )
    .await?;

    Ok(())
}
