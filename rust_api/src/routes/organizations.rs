use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    audit::AuditContext,
    auth::{CurrentUser, OrgContext, organizations_for_user},
    db::organizations::{
        OrgInput, add_member as db_add_member, apply_preset as db_apply_preset,
        create_organization as db_create_organization, find_by_id, list_members as db_list_members,
        list_org_modules as db_list_org_modules, remove_member as db_remove_member,
        reset_member_password as db_reset_member_password,
        set_member_role_with_audit as db_set_member_role,
        update_org_modules as db_update_org_modules, update_organization as db_update_organization,
    },
    error::AppError,
    state::AppState,
};

fn default_business_type() -> String {
    "custom".to_string()
}

fn default_currency() -> String {
    "₹".to_string()
}

fn default_brand_color() -> String {
    "0F3284".to_string()
}

fn default_pdf_template() -> String {
    "letterhead".to_string()
}

fn default_quote_prefix() -> String {
    "Q-".to_string()
}

fn default_invoice_prefix() -> String {
    "INV-".to_string()
}

fn default_one() -> i64 {
    1
}

fn default_member_role() -> String {
    "member".to_string()
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct OrganizationPayload {
    pub name: String,
    #[serde(default = "default_business_type")]
    pub business_type: String,
    #[serde(default)]
    pub enabled_modules: Option<Vec<String>>,
    #[serde(default)]
    pub timezone: Option<String>,
    #[serde(default)]
    pub tagline: String,
    #[serde(default)]
    pub industry: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub website: String,
    #[serde(default)]
    pub tax_id: String,
    #[serde(default)]
    pub registration_number: String,
    #[serde(default)]
    pub founded_year: String,
    #[serde(default)]
    pub company_size: String,
    #[serde(default)]
    pub logo_url: String,
    #[serde(default)]
    pub stamp_url: String,
    #[serde(default)]
    pub signature_url: String,
    #[serde(default)]
    pub bank_details: String,
    #[serde(default = "default_currency")]
    pub currency: String,
    #[serde(default)]
    pub letterhead_url: String,
    #[serde(default)]
    pub name_arabic: String,
    #[serde(default = "default_brand_color")]
    pub brand_color: String,
    #[serde(default = "default_pdf_template")]
    pub default_pdf_template: String,
    #[serde(default = "default_quote_prefix")]
    pub quote_number_prefix: String,
    #[serde(default = "default_invoice_prefix")]
    pub invoice_number_prefix: String,
    #[serde(default)]
    pub next_quote_number: Option<i64>,
    #[serde(default)]
    pub next_invoice_number: Option<i64>,
    #[serde(default)]
    pub default_payment_terms: Option<String>,
    #[serde(default)]
    pub default_due_days: Option<i64>,
    #[serde(default = "default_one")]
    pub fiscal_year_start_month: i64,
    #[serde(default)]
    pub meta_json: Option<Value>,
    #[serde(default)]
    pub account_sales_tax_enabled: Option<bool>,
    #[serde(default)]
    pub account_sales_prices_include_tax: Option<bool>,
    #[serde(default)]
    pub account_sales_tax_rate: Option<f64>,
    #[serde(default)]
    pub account_sales_tax_label: Option<String>,
    #[serde(default)]
    pub credit_limit_policy: Option<String>,
    #[serde(default)]
    pub account_sale_prefix: Option<String>,
    #[serde(default)]
    pub account_receipt_prefix: Option<String>,
    #[serde(default)]
    pub account_return_prefix: Option<String>,
}

impl OrganizationPayload {
    pub fn to_org_input(&self) -> OrgInput {
        let btype = match self.business_type.to_lowercase().as_str() {
            "general" | "none" | "" => "custom".to_string(),
            other => other.to_string(),
        };

        OrgInput {
            name: self.name.clone(),
            business_type: btype,
            enabled_modules: self.enabled_modules.clone(),
            timezone: self.timezone.clone(),
            tagline: self.tagline.clone(),
            industry: self.industry.clone(),
            address: self.address.clone(),
            phone: self.phone.clone(),
            email: self.email.clone(),
            website: self.website.clone(),
            tax_id: self.tax_id.clone(),
            registration_number: self.registration_number.clone(),
            founded_year: self.founded_year.clone(),
            company_size: self.company_size.clone(),
            logo_url: self.logo_url.clone(),
            stamp_url: self.stamp_url.clone(),
            signature_url: self.signature_url.clone(),
            bank_details: self.bank_details.clone(),
            currency: self.currency.clone(),
            letterhead_url: self.letterhead_url.clone(),
            name_arabic: self.name_arabic.clone(),
            brand_color: self.brand_color.clone(),
            default_pdf_template: self.default_pdf_template.clone(),
            quote_number_prefix: self.quote_number_prefix.clone(),
            invoice_number_prefix: self.invoice_number_prefix.clone(),
            next_quote_number: self.next_quote_number,
            next_invoice_number: self.next_invoice_number,
            default_payment_terms: self.default_payment_terms.clone(),
            default_due_days: self.default_due_days,
            fiscal_year_start_month: self.fiscal_year_start_month,
            meta_json: self.meta_json.clone(),
            account_sales_tax_enabled: self.account_sales_tax_enabled,
            account_sales_prices_include_tax: self.account_sales_prices_include_tax,
            account_sales_tax_rate: self.account_sales_tax_rate,
            account_sales_tax_label: self.account_sales_tax_label.clone(),
            credit_limit_policy: self.credit_limit_policy.clone(),
            account_sale_prefix: self.account_sale_prefix.clone(),
            account_receipt_prefix: self.account_receipt_prefix.clone(),
            account_return_prefix: self.account_return_prefix.clone(),
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct MemberPayload {
    pub display_name: String,
    pub email: String,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default = "default_member_role")]
    pub role: String,
    #[serde(default = "default_true")]
    pub create_hr_employee: bool,
    #[serde(default)]
    pub department: Option<String>,
    #[serde(default)]
    pub employee_role: Option<String>,
    #[serde(default)]
    pub salary: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateMemberRolePayload {
    pub role: String,
}

#[derive(Debug, Deserialize)]
pub struct ResetPasswordPayload {
    #[serde(default)]
    pub password: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ModuleUpdatePayload {
    pub enabled_modules: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct ApplyPresetPayload {
    pub business_type: String,
    #[serde(default)]
    pub enabled_modules: Option<Vec<String>>,
    #[serde(default)]
    pub dry_run: bool,
}

// ---------------------------------------------------------------------------
// Organizations CRUD Handlers
// ---------------------------------------------------------------------------

pub async fn list_organizations(
    State(state): State<AppState>,
    user: CurrentUser,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    if let Some(org_id) = user.api_key_org_id {
        let mut rows = conn.query(
            "SELECT o.id, o.slug, o.name, COALESCE(m.role, 'viewer') AS role FROM orgs o LEFT JOIN org_members m ON m.org_id = o.id AND m.user_id = ? WHERE o.id = ? AND o.status = 'active'",
            [libsql::Value::Integer(user.user_id), libsql::Value::Integer(org_id)],
        ).await?;
        let mut orgs = Vec::new();
        while let Some(row) = rows.next().await? {
            orgs.push(crate::db::row_to_json(&row)?);
        }
        return Ok(Json(orgs));
    }
    let orgs = organizations_for_user(&conn, user.user_id, user.is_super_admin).await?;
    Ok(Json(orgs))
}

pub async fn create_organization(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<OrganizationPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    if payload.name.trim().is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Organization name cannot be empty".to_string(),
        ));
    }
    let input = payload.to_org_input();
    let org = db_create_organization(&conn, user.user_id, &input).await?;
    Ok(Json(org))
}

pub async fn get_organization(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    let org = find_by_id(&conn, ctx.org_id).await?;
    match org {
        Some(data) => Ok(Json(data)),
        None => Err(AppError::NotFound),
    }
}

pub async fn update_organization(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<OrganizationPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_manage() {
        return Err(AppError::Forbidden);
    }
    let input = payload.to_org_input();
    let org = db_update_organization(&conn, ctx.org_id, &input).await?;
    crate::auth::invalidate_org_context_for_org(ctx.org_id);
    Ok(Json(org))
}

// ---------------------------------------------------------------------------
// Member Management Handlers
// ---------------------------------------------------------------------------

pub async fn list_members(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<Value>>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_read() {
        return Err(AppError::Forbidden);
    }
    let members = db_list_members(&conn, ctx.org_id).await?;
    Ok(Json(members))
}

pub async fn add_member(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<MemberPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_manage() {
        return Err(AppError::Forbidden);
    }
    let res = db_add_member(
        &conn,
        ctx.org_id,
        &ctx.role,
        ctx.user_id,
        ctx.is_super_admin,
        &payload.email,
        &payload.display_name,
        &payload.role,
        payload.password.as_deref(),
        payload.create_hr_employee,
        payload.department.as_deref(),
        payload.employee_role.as_deref(),
        payload.salary,
    )
    .await?;
    crate::auth::invalidate_org_context_for_org(ctx.org_id);
    Ok(Json(res))
}

pub async fn update_member_role(
    State(state): State<AppState>,
    audit_ctx: AuditContext,
    ctx: OrgContext,
    Path((_org_id, user_id)): Path<(i64, i64)>,
    Json(payload): Json<UpdateMemberRolePayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_manage() {
        return Err(AppError::Forbidden);
    }
    let actx = audit_ctx.with_org_context(&ctx, None);
    let res = db_set_member_role(
        &conn,
        ctx.org_id,
        ctx.user_id,
        ctx.is_super_admin,
        user_id,
        &payload.role,
        Some(&actx),
    )
    .await?;
    crate::auth::invalidate_org_context_for_org(ctx.org_id);
    Ok(Json(res))
}

pub async fn reset_member_password(
    State(state): State<AppState>,
    ctx: OrgContext,
    user: CurrentUser,
    Path((_org_id, user_id)): Path<(i64, i64)>,
    Json(payload): Json<ResetPasswordPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_manage() {
        return Err(AppError::Forbidden);
    }
    let res = db_reset_member_password(
        &conn,
        ctx.org_id,
        &ctx.role,
        user_id,
        payload.password.as_deref(),
        user.is_super_admin,
    )
    .await?;
    crate::auth::invalidate_org_context_for_org(ctx.org_id);
    Ok(Json(res))
}

pub async fn remove_member(
    State(state): State<AppState>,
    ctx: OrgContext,
    Path((_org_id, user_id)): Path<(i64, i64)>,
) -> Result<StatusCode, AppError> {
    let conn = state.conn()?;
    if !ctx.can_manage() {
        return Err(AppError::Forbidden);
    }
    db_remove_member(&conn, ctx.org_id, ctx.user_id, ctx.is_super_admin, user_id).await?;
    crate::auth::invalidate_org_context_for_org(ctx.org_id);
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// Module & Preset Handlers
// ---------------------------------------------------------------------------

pub async fn get_org_modules(
    State(state): State<AppState>,
    ctx: OrgContext,
) -> Result<Json<Vec<String>>, AppError> {
    let conn = state.conn()?;
    let modules = db_list_org_modules(&conn, ctx.org_id).await?;
    Ok(Json(modules))
}

pub async fn update_org_modules(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<ModuleUpdatePayload>,
) -> Result<Json<Vec<String>>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_manage() {
        return Err(AppError::Forbidden);
    }
    let modules = db_update_org_modules(&conn, ctx.org_id, &payload.enabled_modules).await?;
    crate::auth::invalidate_org_context_for_org(ctx.org_id);
    Ok(Json(modules))
}

pub async fn apply_preset(
    State(state): State<AppState>,
    ctx: OrgContext,
    Json(payload): Json<ApplyPresetPayload>,
) -> Result<Json<Value>, AppError> {
    let conn = state.conn()?;
    if !ctx.can_manage() {
        return Err(AppError::Forbidden);
    }
    let res = db_apply_preset(
        &conn,
        ctx.org_id,
        &payload.business_type,
        payload.enabled_modules.as_deref(),
        payload.dry_run,
    )
    .await?;
    crate::auth::invalidate_org_context_for_org(ctx.org_id);
    Ok(Json(res))
}
