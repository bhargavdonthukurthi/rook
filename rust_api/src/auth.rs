use axum::{
    Json,
    extract::{FromRef, FromRequestParts, Path},
    http::{StatusCode, request::Parts},
    response::{IntoResponse, Response},
};
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode};
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;

use crate::{db::row_to_json, error::AppError, state::AppState};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Claims {
    pub sub: String,
    pub r#type: String, // Python: `type: "access"`
    pub exp: usize,
    #[serde(default)]
    pub iat: usize,
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct CurrentUser {
    pub user_id: i64,
    pub is_super_admin: bool,
    pub _user_id: i64,
}

impl<S> FromRequestParts<S> for CurrentUser
where
    S: Send + Sync,
    AppState: FromRef<S>,
{
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let app_state = AppState::from_ref(state);
        let auth_header = parts
            .headers
            .get("Authorization")
            .and_then(|header| header.to_str().ok());

        let token = match auth_header {
            Some(header) if header.len() > 7 && header[..7].eq_ignore_ascii_case("bearer ") => {
                header[7..].trim()
            }
            _ => {
                return Err((
                    StatusCode::UNAUTHORIZED,
                    Json(json!({"detail": "Authentication is required"})),
                )
                    .into_response());
            }
        };

        if token.is_empty() {
            return Err((
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "Authentication is required"})),
            )
                .into_response());
        }

        if token.starts_with("ro_") {
            return Err((
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "API keys not yet supported in Rust sidecar"})),
            )
                .into_response());
        }

        let key = DecodingKey::from_secret(app_state.config.jwt_secret.as_bytes());
        let mut validation = Validation::new(Algorithm::HS256);
        validation.set_required_spec_claims(&["exp", "sub", "type"]);
        validation.validate_aud = false;
        validation.leeway = 60; // 1 minute leeway

        let token_data = decode::<Claims>(token, &key, &validation).map_err(|_| {
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "Invalid or expired access token"})),
            )
                .into_response()
        })?;

        if token_data.claims.r#type != "access" {
            return Err((
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "Invalid or expired access token"})),
            )
                .into_response());
        }

        let user_id = token_data.claims.sub.parse::<i64>().map_err(|_| {
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "Invalid or expired access token"})),
            )
                .into_response()
        })?;

        // Verify user account exists and is active in users table (matching FastAPI get_user)
        let stmt = app_state
            .db
            .prepare("SELECT is_super_admin, status FROM users WHERE id = ?1")
            .await
            .map_err(|err| {
                tracing::error!("Database prepare error verifying user account: {:?}", err);
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({"detail": "Internal server error"})),
                )
                    .into_response()
            })?;

        let mut rows = stmt
            .query([LibsqlValue::Integer(user_id)])
            .await
            .map_err(|err| {
                tracing::error!("Database query error verifying user account: {:?}", err);
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({"detail": "Internal server error"})),
                )
                    .into_response()
            })?;

        let (is_super_admin, status) = match rows.next().await {
            Ok(Some(row)) => {
                let user_json = row_to_json(&row).map_err(|err| {
                    tracing::error!("Error mapping user row to json: {:?}", err);
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({"detail": "Internal server error"})),
                    )
                        .into_response()
                })?;
                let is_super_admin = user_json
                    .get("is_super_admin")
                    .and_then(|v| v.as_i64())
                    .map(|i| i == 1)
                    .unwrap_or(false);
                let status = user_json
                    .get("status")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                (is_super_admin, status)
            }
            Ok(None) => {
                return Err((
                    StatusCode::UNAUTHORIZED,
                    Json(json!({"detail": "User account is unavailable"})),
                )
                    .into_response());
            }
            Err(err) => {
                tracing::error!("Database row read error verifying user account: {:?}", err);
                return Err((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({"detail": "Internal server error"})),
                )
                    .into_response());
            }
        };

        if status != "active" {
            return Err((
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "User account is unavailable"})),
            )
                .into_response());
        }

        Ok(CurrentUser {
            user_id,
            is_super_admin,
            _user_id: user_id,
        })
    }
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct OrgMembership {
    pub role: String,
    pub plan_id: String,
    pub is_super_admin: bool,
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct OrgContext {
    pub org_id: i64,
    pub user_id: i64,
    pub role: String,
    pub plan_id: String,
    pub is_super_admin: bool,
}

#[allow(dead_code)]
impl OrgContext {
    pub fn new(
        org_id: i64,
        user_id: i64,
        role: String,
        plan_id: String,
        is_super_admin: bool,
    ) -> Self {
        Self {
            org_id,
            user_id,
            role,
            plan_id,
            is_super_admin,
        }
    }

    pub fn is_owner(&self) -> bool {
        self.role == "owner"
    }

    pub fn is_admin(&self) -> bool {
        self.role == "admin"
    }

    pub fn is_member(&self) -> bool {
        self.role == "member"
    }

    pub fn is_viewer(&self) -> bool {
        self.role == "viewer"
    }

    pub fn can_manage(&self) -> bool {
        matches!(self.role.as_str(), "owner" | "admin")
    }

    pub fn can_edit(&self) -> bool {
        matches!(self.role.as_str(), "owner" | "admin" | "member")
    }

    pub fn can_read(&self) -> bool {
        matches!(self.role.as_str(), "owner" | "admin" | "member" | "viewer")
    }

    pub fn can_see_cost(&self) -> bool {
        self.can_edit()
    }

    pub fn has_role(&self, role: &str) -> bool {
        self.role == role
    }

    pub fn require_role(&self, allowed: &[&str]) -> Result<(), AppError> {
        if allowed.contains(&self.role.as_str()) {
            Ok(())
        } else {
            Err(AppError::Forbidden)
        }
    }

    pub fn require_manage(&self) -> Result<(), AppError> {
        if self.can_manage() {
            Ok(())
        } else {
            Err(AppError::Forbidden)
        }
    }

    pub fn require_edit(&self) -> Result<(), AppError> {
        if self.can_edit() {
            Ok(())
        } else {
            Err(AppError::Forbidden)
        }
    }

    /// Base modules that are always enabled for any organization.
    pub const BASE_MODULES: &'static [&'static str] = &["team"];

    /// Resolves default modules for a given business type preset.
    pub fn preset_modules(business_type: &str) -> &'static [&'static str] {
        match business_type {
            "subcontractor" => &[
                "dashboard",
                "projects",
                "clients",
                "quotes",
                "invoices",
                "payments",
                "doc_stamper",
                "team",
            ],
            "agency" => &[
                "dashboard",
                "projects",
                "clients",
                "quotes",
                "invoices",
                "payments",
                "team",
                "employees",
            ],
            "professional" => &[
                "dashboard",
                "clients",
                "quotes",
                "invoices",
                "payments",
                "letters",
                "doc_stamper",
                "team",
            ],
            "retail" => &[
                "dashboard",
                "clients",
                "invoices",
                "payments",
                "team",
                "price_book",
                "customer_accounts",
                "sales",
            ],
            _ => &[
                "dashboard",
                "projects",
                "clients",
                "quotes",
                "invoices",
                "payments",
                "employees",
                "team",
                "letters",
                "doc_stamper",
                "price_book",
                "customer_accounts",
                "inventory",
                "goods_ledger",
                "sales",
            ],
        }
    }

    /// Checks if a module is enabled for this organization.
    /// Inspects `org_modules` table or `orgs.enabled_modules` / default business type presets.
    pub async fn is_module_enabled(
        &self,
        db: &Connection,
        module_name: &str,
    ) -> Result<bool, AppError> {
        // Base modules are always enabled
        if Self::BASE_MODULES.contains(&module_name) {
            return Ok(true);
        }

        // 1. Try checking org_modules table first
        let org_modules_query =
            "SELECT enabled FROM org_modules WHERE org_id = ?1 AND module_id = ?2";
        if let Ok(stmt) = db.prepare(org_modules_query).await
            && let Ok(mut rows) = stmt
                .query([
                    LibsqlValue::Integer(self.org_id),
                    LibsqlValue::Text(module_name.to_string()),
                ])
                .await
            && let Ok(Some(row)) = rows.next().await
            && let Ok(json) = row_to_json(&row)
        {
            return Ok(json
                .get("enabled")
                .and_then(|v| v.as_i64())
                .map(|i| i == 1)
                .unwrap_or(false));
        }

        // Check if org has ANY rows in org_modules
        let count_query = "SELECT COUNT(*) AS cnt FROM org_modules WHERE org_id = ?1";
        if let Ok(count_stmt) = db.prepare(count_query).await
            && let Ok(mut count_rows) = count_stmt.query([LibsqlValue::Integer(self.org_id)]).await
            && let Ok(Some(row)) = count_rows.next().await
            && let Ok(json) = row_to_json(&row)
            && let Some(cnt) = json.get("cnt").and_then(|v| v.as_i64())
            && cnt > 0
        {
            // Rows exist in org_modules, but this module wasn't found -> not enabled
            return Ok(false);
        }

        // 2. Fallback to orgs table (resilient SELECT * with dynamic row mapping)
        let org_stmt = db.prepare("SELECT * FROM orgs WHERE id = ?1").await?;
        let mut org_rows = org_stmt.query([LibsqlValue::Integer(self.org_id)]).await?;

        if let Some(row) = org_rows.next().await? {
            let org_json = row_to_json(&row)?;

            // If enabled_modules column is present and not null
            if let Some(val) = org_json.get("enabled_modules")
                && let Some(modules) = val.as_array()
            {
                return Ok(modules.iter().any(|m| m.as_str() == Some(module_name)));
            }

            // Fallback to business_type preset
            let btype = org_json
                .get("business_type")
                .and_then(|v| v.as_str())
                .unwrap_or("custom");

            return Ok(Self::preset_modules(btype).contains(&module_name));
        }

        Err(AppError::NotFound)
    }

    /// Enforces that a module is enabled. Returns 403 Forbidden with
    /// `{"detail": "Module '<module>' is not enabled"}` if not enabled.
    pub async fn require_module(&self, db: &Connection, module_name: &str) -> Result<(), AppError> {
        if self.is_module_enabled(db, module_name).await? {
            Ok(())
        } else {
            Err(AppError::ModuleNotEnabled(module_name.to_string()))
        }
    }

    /// Enforces that at least one of the given modules is enabled.
    pub async fn require_any_module(
        &self,
        db: &Connection,
        modules: &[&str],
    ) -> Result<(), AppError> {
        for module in modules {
            if self.is_module_enabled(db, module).await? {
                return Ok(());
            }
        }
        let fallback_module = modules.first().copied().unwrap_or("unknown");
        Err(AppError::ModuleNotEnabled(fallback_module.to_string()))
    }
}

pub fn extract_org_id(params: &HashMap<String, String>, uri_path: &str) -> Option<i64> {
    if let Some(id) = params.get("org_id").and_then(|v| v.parse::<i64>().ok()) {
        return Some(id);
    }
    // Fallback: search uri_path for /organizations/{org_id}
    let segments: Vec<&str> = uri_path.split('/').filter(|s| !s.is_empty()).collect();
    for window in segments.windows(2) {
        if window[0] == "organizations" {
            return window[1].parse::<i64>().ok();
        }
    }
    None
}

pub async fn check_org_membership(
    db: &Connection,
    user_id: i64,
    is_super_admin: bool,
    org_id: i64,
) -> Result<Option<OrgMembership>, libsql::Error> {
    // Query org status and membership
    let query_with_plan = "SELECT m.role, o.plan_id FROM orgs o LEFT JOIN org_members m ON m.org_id = o.id AND m.user_id = ?1 WHERE o.id = ?2 AND o.status = 'active'";
    let query_fallback = "SELECT m.role, 'trial' AS plan_id FROM orgs o LEFT JOIN org_members m ON m.org_id = o.id AND m.user_id = ?1 WHERE o.id = ?2 AND o.status = 'active'";

    let mut rows = match db.prepare(query_with_plan).await {
        Ok(stmt) => {
            match stmt
                .query([LibsqlValue::Integer(user_id), LibsqlValue::Integer(org_id)])
                .await
            {
                Ok(r) => r,
                Err(_) => {
                    let fallback_stmt = db.prepare(query_fallback).await?;
                    fallback_stmt
                        .query([LibsqlValue::Integer(user_id), LibsqlValue::Integer(org_id)])
                        .await?
                }
            }
        }
        Err(_) => {
            let stmt = db.prepare(query_fallback).await?;
            stmt.query([LibsqlValue::Integer(user_id), LibsqlValue::Integer(org_id)])
                .await?
        }
    };

    if let Some(row) = rows.next().await? {
        let row_json = row_to_json(&row).map_err(|e| {
            tracing::error!("Error mapping membership row to json: {:?}", e);
            libsql::Error::Misuse(e.to_string())
        })?;

        let plan_id = row_json
            .get("plan_id")
            .and_then(|v| v.as_str())
            .unwrap_or("trial")
            .to_string();

        if is_super_admin {
            // Super admins always act as owner in any active org (matching FastAPI: role = "owner" if is_super_admin else ...)
            return Ok(Some(OrgMembership {
                role: "owner".to_string(),
                plan_id,
                is_super_admin: true,
            }));
        }

        if let Some(role_val) = row_json.get("role")
            && !role_val.is_null()
        {
            let role = role_val.as_str().unwrap_or("viewer").to_string();
            return Ok(Some(OrgMembership {
                role,
                plan_id,
                is_super_admin: false,
            }));
        }

        // Neither member nor super admin
        Ok(None)
    } else {
        // Org does not exist or status != 'active'
        Ok(None)
    }
}

#[allow(dead_code)]
pub async fn check_is_super_admin(db: &Connection, user_id: i64) -> bool {
    let stmt = match db
        .prepare("SELECT is_super_admin FROM users WHERE id = ?1 AND status = 'active'")
        .await
    {
        Ok(s) => s,
        Err(_) => return false,
    };
    let mut rows = match stmt.query([LibsqlValue::Integer(user_id)]).await {
        Ok(r) => r,
        Err(_) => return false,
    };
    match rows.next().await {
        Ok(Some(row)) => {
            if let Ok(json) = row_to_json(&row) {
                json.get("is_super_admin")
                    .and_then(|v| v.as_i64())
                    .map(|i| i == 1)
                    .unwrap_or(false)
            } else {
                false
            }
        }
        _ => false,
    }
}

impl<S> FromRequestParts<S> for OrgContext
where
    S: Send + Sync,
    AppState: FromRef<S>,
{
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let app_state = AppState::from_ref(state);
        let user = CurrentUser::from_request_parts(parts, state).await?;

        // Extract org_id from path
        let path_params =
            match Path::<HashMap<String, String>>::from_request_parts(parts, state).await {
                Ok(Path(params)) => params,
                Err(_) => HashMap::new(),
            };

        let org_id = match extract_org_id(&path_params, parts.uri.path()) {
            Some(id) => id,
            None => {
                return Err((
                    StatusCode::NOT_FOUND,
                    Json(json!({"detail": "Organization not found"})),
                )
                    .into_response());
            }
        };

        let membership =
            check_org_membership(&app_state.db, user.user_id, user.is_super_admin, org_id)
                .await
                .map_err(|err| {
                    tracing::error!("Database error checking org membership: {:?}", err);
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({"detail": "Internal server error"})),
                    )
                        .into_response()
                })?;

        match membership {
            Some(m) => Ok(OrgContext {
                org_id,
                user_id: user.user_id,
                role: m.role,
                plan_id: m.plan_id,
                is_super_admin: m.is_super_admin,
            }),
            None => Err((
                StatusCode::NOT_FOUND,
                Json(json!({"detail": "Organization not found"})),
            )
                .into_response()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_org_context_role_helpers_owner() {
        let ctx = OrgContext::new(1, 42, "owner".to_string(), "pro".to_string(), false);
        assert!(ctx.is_owner());
        assert!(!ctx.is_admin());
        assert!(!ctx.is_member());
        assert!(!ctx.is_viewer());
        assert!(ctx.can_manage());
        assert!(ctx.can_edit());
        assert!(ctx.can_read());
        assert!(ctx.can_see_cost());
        assert!(ctx.has_role("owner"));
        assert!(ctx.require_manage().is_ok());
        assert!(ctx.require_edit().is_ok());
        assert!(ctx.require_role(&["owner", "admin"]).is_ok());
        assert_eq!(ctx.plan_id, "pro");
        assert!(!ctx.is_super_admin);
    }

    #[test]
    fn test_org_context_role_helpers_admin() {
        let ctx = OrgContext::new(1, 42, "admin".to_string(), "trial".to_string(), false);
        assert!(!ctx.is_owner());
        assert!(ctx.is_admin());
        assert!(!ctx.is_member());
        assert!(!ctx.is_viewer());
        assert!(ctx.can_manage());
        assert!(ctx.can_edit());
        assert!(ctx.can_read());
        assert!(ctx.can_see_cost());
        assert!(ctx.require_manage().is_ok());
        assert!(ctx.require_edit().is_ok());
    }

    #[test]
    fn test_org_context_role_helpers_member() {
        let ctx = OrgContext::new(1, 42, "member".to_string(), "trial".to_string(), false);
        assert!(!ctx.is_owner());
        assert!(!ctx.is_admin());
        assert!(ctx.is_member());
        assert!(!ctx.is_viewer());
        assert!(!ctx.can_manage());
        assert!(ctx.can_edit());
        assert!(ctx.can_read());
        assert!(ctx.can_see_cost());
        assert!(ctx.require_manage().is_err());
        assert!(ctx.require_edit().is_ok());
    }

    #[test]
    fn test_org_context_role_helpers_viewer() {
        let ctx = OrgContext::new(1, 42, "viewer".to_string(), "trial".to_string(), false);
        assert!(!ctx.is_owner());
        assert!(!ctx.is_admin());
        assert!(!ctx.is_member());
        assert!(ctx.is_viewer());
        assert!(!ctx.can_manage());
        assert!(!ctx.can_edit());
        assert!(ctx.can_read());
        assert!(!ctx.can_see_cost());
        assert!(ctx.require_manage().is_err());
        assert!(ctx.require_edit().is_err());
        assert!(ctx.require_role(&["viewer"]).is_ok());
        assert!(ctx.require_role(&["owner", "admin"]).is_err());
    }

    #[test]
    fn test_extract_org_id_from_map() {
        let mut map = HashMap::new();
        map.insert("org_id".to_string(), "123".to_string());
        assert_eq!(extract_org_id(&map, "/any/path"), Some(123));

        let mut invalid_map = HashMap::new();
        invalid_map.insert("org_id".to_string(), "not_a_number".to_string());
        assert_eq!(extract_org_id(&invalid_map, "/other/path"), None);
    }

    #[test]
    fn test_extract_org_id_from_path_fallback() {
        let empty_map = HashMap::new();
        assert_eq!(
            extract_org_id(&empty_map, "/api/v1/organizations/456/clients"),
            Some(456)
        );
        assert_eq!(
            extract_org_id(&empty_map, "/api/v1/organizations/789"),
            Some(789)
        );
        assert_eq!(
            extract_org_id(&empty_map, "/api/v1/organizations/invalid"),
            None
        );
        assert_eq!(extract_org_id(&empty_map, "/healthz"), None);
    }

    #[tokio::test]
    async fn test_require_module_base_and_entitlements() {
        let db = libsql::Builder::new_local(":memory:")
            .build()
            .await
            .unwrap();
        let conn = db.connect().unwrap();

        conn.execute(
            "CREATE TABLE orgs (
                id INTEGER PRIMARY KEY,
                enabled_modules TEXT,
                business_type TEXT
            )",
            (),
        )
        .await
        .unwrap();

        conn.execute(
            "INSERT INTO orgs (id, enabled_modules, business_type)
             VALUES (1, '[\"projects\", \"clients\"]', 'custom')",
            (),
        )
        .await
        .unwrap();

        let ctx = OrgContext::new(1, 42, "owner".to_string(), "trial".to_string(), false);

        // Base module "team" always enabled
        assert!(ctx.require_module(&conn, "team").await.is_ok());

        // Enabled module "projects"
        assert!(ctx.require_module(&conn, "projects").await.is_ok());

        // Enabled module "clients"
        assert!(ctx.require_module(&conn, "clients").await.is_ok());

        // Disabled module "timesheets"
        let err = ctx.require_module(&conn, "timesheets").await.unwrap_err();
        match err {
            AppError::ModuleNotEnabled(m) => assert_eq!(m, "timesheets"),
            other => panic!("Expected ModuleNotEnabled, got {:?}", other),
        }

        // require_any_module with one enabled and one disabled
        assert!(
            ctx.require_any_module(&conn, &["timesheets", "projects"])
                .await
                .is_ok()
        );

        // require_any_module with none enabled
        assert!(
            ctx.require_any_module(&conn, &["timesheets", "expenses"])
                .await
                .is_err()
        );
    }
}
