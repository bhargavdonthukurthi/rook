use axum::{
    Json,
    extract::{Multipart, Path, State},
};
use libsql::Value as LibsqlValue;
use serde_json::{Value as JsonValue, json};

use crate::{
    auth::OrgContext,
    db::{organizations::find_by_id, uow::UnitOfWork},
    error::AppError,
    state::AppState,
    storage::{delete_replaced_object, object_key},
};

pub async fn upload_branding_asset(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, asset_type)): Path<(i64, String)>,
    mut multipart: Multipart,
) -> Result<Json<JsonValue>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_manage() {
        return Err(AppError::Forbidden);
    }

    let column = match asset_type.as_str() {
        "letterhead" => "letterhead_url",
        "logo" => "logo_url",
        "signature" => "signature_url",
        "stamp" => "stamp_url",
        _ => {
            return Err(AppError::UnprocessableEntity(
                "asset_type must be one of ['letterhead', 'logo', 'signature', 'stamp']"
                    .to_string(),
            ));
        }
    };

    let mut file_data: Option<Vec<u8>> = None;
    let mut file_suffix = "png".to_string();
    let mut content_type = "image/png".to_string();

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?
    {
        if let Some(ct) = field.content_type() {
            content_type = ct.to_string();
        }
        if let Some(fname) = field.file_name() {
            if let Some(ext) = fname.rsplit('.').next() {
                if !ext.is_empty() {
                    file_suffix = ext.to_string();
                }
            }
        }
        let bytes = field
            .bytes()
            .await
            .map_err(|e| AppError::BadRequest(e.to_string()))?;
        if !bytes.is_empty() {
            file_data = Some(bytes.to_vec());
            break;
        }
    }

    let content = match file_data {
        Some(c) if !c.is_empty() => c,
        _ => {
            return Err(AppError::UnprocessableEntity(
                "Uploaded file is empty".to_string(),
            ));
        }
    };

    if !state.storage.configured() {
        return Err(AppError::ServiceUnavailable(
            "Object storage is not configured".to_string(),
        ));
    }

    let key = object_key(
        ctx.org_id,
        &format!("branding-{}", asset_type),
        &asset_type,
        &file_suffix,
    );
    state.storage.upload(&key, content, &content_type).await?;

    let storage_url = state.storage.url_for(&key);

    // Fetch previous url
    let q_prev = format!("SELECT {} FROM orgs WHERE id = ?", column);
    let mut prev_rows = conn
        .query(&q_prev, [LibsqlValue::Integer(ctx.org_id)])
        .await?;
    let previous_url = if let Some(r) = prev_rows.next().await? {
        r.get_value(0)?.as_text().map(|s| s.to_string())
    } else {
        None
    };

    // Update orgs column
    let mut uow = UnitOfWork::new(&conn, ctx.org_id);
    uow.add(
        format!(
            "UPDATE orgs SET {} = ?, updated_at = datetime('now') WHERE id = ?",
            column
        ),
        vec![
            LibsqlValue::Text(storage_url),
            LibsqlValue::Integer(ctx.org_id),
        ],
    );
    uow.event(
        "org.settings_changed",
        "orgs",
        ctx.org_id,
        json!({ "asset_type": asset_type }),
    );
    uow.commit().await?;

    // Delete previous file if in storage
    if let Some(ref prev) = previous_url {
        if let Some(old_key) = state.storage.key_from_url(prev) {
            delete_replaced_object(&state.storage, Some(&old_key), Some(&key)).await;
        }
    }

    let org = find_by_id(&conn, ctx.org_id)
        .await?
        .ok_or(AppError::NotFound)?;
    Ok(Json(org))
}
