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
    storage::{detect_raster_image_mime, object_key},
};

const MAX_BRANDING_BYTES: usize = 5 * 1024 * 1024;

fn detect_branding_format(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    detect_raster_image_mime(bytes).or_else(|| {
        if bytes.starts_with(b"%PDF-") {
            Some(("application/pdf", "pdf"))
        } else {
            None
        }
    })
}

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
    let mut declared_content_type: Option<String> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?
    {
        if let Some(ct) = field.content_type() {
            declared_content_type = Some(ct.to_string());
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

    if content.len() > MAX_BRANDING_BYTES {
        return Err(AppError::UnprocessableEntity(
            "Branding asset must be at most 5 MB".to_string(),
        ));
    }

    if !state.storage.configured() {
        return Err(AppError::ServiceUnavailable(
            "Object storage is not configured".to_string(),
        ));
    }

    let (verified_content_type, verified_suffix) = match detect_branding_format(&content) {
        Some(detected) => detected,
        None => {
            return Err(AppError::UnprocessableEntity(
                if asset_type == "letterhead" {
                    "Unsupported file format for letterhead. Upload a PNG, JPEG, WebP, GIF, or PDF file."
                } else {
                    "Unsupported file format. Upload a PNG, JPEG, WebP, or GIF image."
                }
                .to_string(),
            ));
        }
    };

    let declared_is_pdf = declared_content_type.as_deref().is_some_and(|ct| {
        ct.split(';')
            .next()
            .unwrap_or("")
            .trim()
            .eq_ignore_ascii_case("application/pdf")
    });

    if asset_type != "letterhead" && (verified_content_type == "application/pdf" || declared_is_pdf)
    {
        return Err(AppError::UnprocessableEntity(
            "PDF files are only supported for letterhead. Upload a PNG, JPEG, WebP, or GIF image."
                .to_string(),
        ));
    }

    let key = object_key(
        ctx.org_id,
        &format!("branding-{}", asset_type),
        &asset_type,
        verified_suffix,
    );
    state
        .storage
        .upload(&key, content, verified_content_type)
        .await?;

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
    while prev_rows.next().await?.is_some() {}
    drop(prev_rows);

    // Update orgs column
    let mut uow = UnitOfWork::new(&conn, ctx.org_id);
    // Saved documents can reference earlier branding. Retain owned objects
    // until organization purge, including the profile's pre-migration asset.
    let mut retained_keys = vec![key.clone()];
    if let Some(old) = previous_url.as_deref().and_then(|url| state.storage.key_from_url(url)) {
        if old.starts_with(&format!("{}/", ctx.org_id)) && !old.split('/').any(|part| part == "." || part == "..") {
            retained_keys.push(old);
        }
    }
    for retained in retained_keys {
        uow.add(
            "INSERT OR IGNORE INTO org_branding_objects (org_id, object_key) VALUES (?, ?)",
            vec![LibsqlValue::Integer(ctx.org_id), LibsqlValue::Text(retained)],
        );
    }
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

    let org = find_by_id(&conn, ctx.org_id)
        .await?
        .ok_or(AppError::NotFound)?;
    Ok(Json(org))
}
