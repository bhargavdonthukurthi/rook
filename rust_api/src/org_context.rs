//! Who is calling, in which organization, with which role, and which modules that organization may use: the Rust twin of
//! `backend/app/context.py::org_context` (ARCHITECTURE.md §10.1). `CurrentUser` only proves the JWT; every route that takes an
//! `{org_id}` and is ported for the template / letter work calls [`authorize`] first, in the same order FastAPI does:
//! user row (401) -> membership (404) -> role (403) -> modules (403, or a log line unless `MODULE_ENFORCEMENT=enforce`).

use std::collections::HashSet;

use axum::http::HeaderMap;
use tracing::warn;
use uuid::Uuid;

use crate::{
    auth::CurrentUser,
    db::rows::{get_i64, get_str, int, query_one, query_rows},
    error::AppError,
    state::AppState,
};

pub const READ_ROLES: &[&str] = &["owner", "admin", "member", "viewer"];
pub const EDIT_ROLES: &[&str] = &["owner", "admin", "member"];
pub const MANAGE_ROLES: &[&str] = &["owner", "admin"];
pub const CASHIER_ROLE: &str = "cashier";
/// Every role an organization member can have. The cashier is in none of READ / EDIT / MANAGE (ARCHITECTURE.md §10.1 rule 7).
pub const ORG_ROLES: &[&str] = &["owner", "admin", "member", "viewer", "cashier"];
pub const RETAIL_READ_ROLES: &[&str] = ORG_ROLES;

/// Base modules are never switched off (`domain.BASE_MODULE_IDS`).
pub const BASE_MODULE_IDS: &[&str] = &["team"];

/// `migrations.CURRENT_MODULE_IDS`: every plan ("trial" is the only one today) is entitled to all of them.
pub const CURRENT_MODULE_IDS: &[&str] = &[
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
];

pub const ROLE_DENIED: &str = "Your organization role cannot perform this action";
pub const ORG_NOT_FOUND: &str = "Organization not found";
pub const USER_UNAVAILABLE: &str = "User account is unavailable";

/// Who caused a change (Python's `events.Actor`), read when an event is written.
#[derive(Debug, Clone)]
pub struct Actor {
    pub user_id: i64,
    pub role: String,
    pub correlation_id: Option<String>,
    pub user_agent: Option<String>,
}

#[derive(Debug, Clone)]
pub struct OrgCtx {
    pub org_id: i64,
    pub role: String,
    pub plan_id: String,
    pub actor: Actor,
}

pub fn is_manager(role: &str) -> bool {
    MANAGE_ROLES.contains(&role)
}

pub fn role_allowed(role: &str, roles: &[&str]) -> bool {
    roles.contains(&role)
}

/// `domain.entitled_modules`: an unknown plan id fails closed (no modules), the base modules are always allowed.
pub fn plan_entitles(plan_id: &str, module_id: &str) -> bool {
    BASE_MODULE_IDS.contains(&module_id) || (plan_id == "trial" && CURRENT_MODULE_IDS.contains(&module_id))
}

#[derive(Debug, PartialEq)]
pub enum ModuleDecision {
    Allowed,
    /// Refused with 403.
    Denied,
    /// Not allowed, but only logged (`MODULE_ENFORCEMENT=log`): the reason for the log line.
    Shadow(&'static str),
}

pub fn decide_module(
    enabled: &HashSet<String>,
    plan_id: &str,
    module_id: &str,
    enforce: bool,
) -> ModuleDecision {
    let is_enabled = enabled.contains(module_id) || BASE_MODULE_IDS.contains(&module_id);
    let entitled = plan_entitles(plan_id, module_id);
    if is_enabled && entitled {
        return ModuleDecision::Allowed;
    }
    if enforce {
        return ModuleDecision::Denied;
    }
    ModuleDecision::Shadow(if is_enabled { "not_entitled" } else { "not_enabled" })
}

/// The role to act with, or `None` when the caller does not belong to the organization (a platform admin is an owner everywhere).
pub fn effective_role(is_super_admin: bool, member_role: Option<&str>) -> Option<String> {
    let stored = member_role.filter(|role| !role.is_empty());
    if stored.is_none() && !is_super_admin {
        return None;
    }
    if is_super_admin {
        return Some("owner".to_string());
    }
    stored.map(|role| role.to_string())
}

pub fn actor_from_headers(user_id: i64, role: &str, headers: &HeaderMap) -> Actor {
    let header_text = |name: &str| {
        headers
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(|value| value.to_string())
            .filter(|value| !value.is_empty())
    };
    let correlation_id = header_text("x-request-id").or_else(|| {
        let id = Uuid::new_v4().simple().to_string();
        Some(id[..16].to_string())
    });
    Actor {
        user_id,
        role: role.to_string(),
        correlation_id,
        user_agent: header_text("user-agent"),
    }
}

pub async fn authorize(
    state: &AppState,
    user: &CurrentUser,
    org_id: i64,
    roles: &[&str],
    modules: &[&str],
    headers: &HeaderMap,
) -> Result<OrgCtx, AppError> {
    let db = &*state.db;

    // domain.get_user: the account must exist and be active.
    let account = query_one(
        db,
        "SELECT id, is_super_admin, status FROM users WHERE id = ?",
        vec![int(user._user_id)],
    )
    .await?;
    let account = match account {
        Some(account) if get_str(&account, "status") == Some("active") => account,
        _ => return Err(AppError::unauthorized(USER_UNAVAILABLE)),
    };
    let is_super_admin = get_i64(&account, "is_super_admin").unwrap_or(0) == 1;

    // context.get_cached_membership (no cache here): an inactive or missing organization is a 404, never revealed.
    let membership = query_one(
        db,
        "SELECT o.plan_id AS plan_id, m.role AS role FROM orgs o \
         LEFT JOIN org_members m ON m.org_id = o.id AND m.user_id = ? \
         WHERE o.id = ? AND o.status = 'active'",
        vec![int(user._user_id), int(org_id)],
    )
    .await?;
    let membership = match membership {
        Some(row) => row,
        None => return Err(AppError::not_found(ORG_NOT_FOUND)),
    };
    let role = match effective_role(is_super_admin, get_str(&membership, "role")) {
        Some(role) => role,
        None => return Err(AppError::not_found(ORG_NOT_FOUND)),
    };
    if !role_allowed(&role, roles) {
        return Err(AppError::forbidden(ROLE_DENIED));
    }
    let plan_id = get_str(&membership, "plan_id").unwrap_or("trial").to_string();

    if !modules.is_empty() {
        let rows = query_rows(
            db,
            "SELECT module_id FROM org_modules WHERE org_id = ? AND enabled = 1",
            vec![int(org_id)],
        )
        .await?;
        let enabled: HashSet<String> = rows
            .iter()
            .filter_map(|row| get_str(row, "module_id").map(|id| id.to_string()))
            .collect();
        let enforce = state.config.module_enforcement == "enforce";
        for module_id in modules {
            match decide_module(&enabled, &plan_id, module_id, enforce) {
                ModuleDecision::Allowed => {}
                ModuleDecision::Denied => {
                    return Err(AppError::forbidden(&format!(
                        "Your organization is not subscribed to the '{}' module",
                        module_id
                    )));
                }
                ModuleDecision::Shadow(reason) => {
                    warn!(
                        org_id = org_id,
                        module = *module_id,
                        reason = reason,
                        "module.access_denied_shadow"
                    );
                }
            }
        }
    }

    let actor = actor_from_headers(user._user_id, &role, headers);
    Ok(OrgCtx {
        org_id,
        role,
        plan_id,
        actor,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn the_role_sets_match_domain_py() {
        for role in ["owner", "admin", "member", "viewer"] {
            assert!(role_allowed(role, READ_ROLES));
        }
        assert!(role_allowed("member", EDIT_ROLES));
        assert!(!role_allowed("viewer", EDIT_ROLES));
        assert!(role_allowed("admin", MANAGE_ROLES));
        assert!(!role_allowed("member", MANAGE_ROLES));
    }

    #[test]
    fn the_cashier_is_in_none_of_read_edit_manage() {
        for roles in [READ_ROLES, EDIT_ROLES, MANAGE_ROLES] {
            assert!(!role_allowed(CASHIER_ROLE, roles));
        }
        assert!(role_allowed(CASHIER_ROLE, ORG_ROLES));
        assert!(role_allowed(CASHIER_ROLE, RETAIL_READ_ROLES));
        assert!(!is_manager(CASHIER_ROLE));
        assert!(is_manager("owner"));
    }

    #[test]
    fn a_platform_admin_is_an_owner_and_a_stranger_is_not_found() {
        assert_eq!(effective_role(true, None).as_deref(), Some("owner"));
        assert_eq!(effective_role(true, Some("viewer")).as_deref(), Some("owner"));
        assert_eq!(effective_role(false, Some("member")).as_deref(), Some("member"));
        assert_eq!(effective_role(false, None), None);
        assert_eq!(effective_role(false, Some("")), None);
    }

    #[test]
    fn plans_fail_closed_and_base_modules_are_always_entitled() {
        assert!(plan_entitles("trial", "clients"));
        assert!(plan_entitles("trial", "letters"));
        assert!(!plan_entitles("typo", "clients"));
        assert!(plan_entitles("typo", "team"));
        assert!(!plan_entitles("trial", "not_a_module"));
    }

    #[test]
    fn module_decisions_follow_enforcement_mode() {
        let mut enabled = HashSet::new();
        enabled.insert("clients".to_string());
        assert_eq!(decide_module(&enabled, "trial", "clients", true), ModuleDecision::Allowed);
        assert_eq!(decide_module(&enabled, "trial", "letters", true), ModuleDecision::Denied);
        assert_eq!(
            decide_module(&enabled, "trial", "letters", false),
            ModuleDecision::Shadow("not_enabled")
        );
        assert_eq!(
            decide_module(&enabled, "typo", "clients", false),
            ModuleDecision::Shadow("not_entitled")
        );
        assert_eq!(decide_module(&enabled, "trial", "team", true), ModuleDecision::Allowed);
    }

    #[test]
    fn the_actor_takes_the_request_id_and_user_agent_from_the_headers() {
        let mut headers = HeaderMap::new();
        headers.insert("x-request-id", HeaderValue::from_static("abc-123"));
        headers.insert("user-agent", HeaderValue::from_static("curl/8"));
        let actor = actor_from_headers(7, "admin", &headers);
        assert_eq!(actor.user_id, 7);
        assert_eq!(actor.role, "admin");
        assert_eq!(actor.correlation_id.as_deref(), Some("abc-123"));
        assert_eq!(actor.user_agent.as_deref(), Some("curl/8"));
        let bare = actor_from_headers(7, "admin", &HeaderMap::new());
        assert_eq!(bare.correlation_id.map(|id| id.len()), Some(16));
        assert_eq!(bare.user_agent, None);
    }
}
