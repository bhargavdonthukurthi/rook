use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::Deserialize;

use crate::{
    auth::OrgContext,
    db::custom_fields::{
        CreateCustomFieldPayload, CustomFieldDefinition, create_definition, entity_module,
        list_definitions,
    },
    error::AppError,
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct ListCustomFieldsQuery {
    pub entity_type: String,
}

pub async fn list_custom_fields(
    State(state): State<AppState>,
    ctx: OrgContext,
    Query(query): Query<ListCustomFieldsQuery>,
) -> Result<Json<Vec<CustomFieldDefinition>>, AppError> {
    let conn = state.conn()?;
    ctx.require_read()?;
    let entity_type = query.entity_type.trim().to_ascii_lowercase();
    let module = entity_module(&entity_type)?;
    ctx.require_module(&conn, module).await?;
    let defs = list_definitions(&conn, ctx.org_id, &entity_type).await?;
    Ok(Json(defs))
}

pub async fn create_custom_field(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path(_org_id): Path<i64>,
    Json(payload): Json<CreateCustomFieldPayload>,
) -> Result<Json<CustomFieldDefinition>, AppError> {
    let conn = state.conn()?;
    ctx.require_manage()?;
    let entity_type = payload.entity_type.trim().to_ascii_lowercase();
    let module = entity_module(&entity_type)?;
    ctx.require_module(&conn, module).await?;
    let created = create_definition(&conn, ctx.org_id, ctx.user_id, payload).await?;
    Ok(Json(created))
}
