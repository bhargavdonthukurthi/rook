//! Worker self-service: invites that let an employee create their own login, and the lookup that ties a
//! login (`users`) to a worker record (`employees.user_id`). Every query carries `org_id`.

use chrono::{Duration, Utc};
use libsql::{Connection, Value as LibsqlValue};
use rand::Rng;
use serde_json::{Value as JsonValue, json};
use sha2::{Digest, Sha256};

use crate::{
    auth::authenticate_password,
    db::{events::emit_event, row::row_to_json, uow::UnitOfWork, verify_child},
    error::AppError,
};

pub const INVITE_TTL_DAYS: i64 = 7;
pub const EMPLOYEE_ROLE: &str = "employee";
const MIN_PASSWORD_LEN: usize = 10;

fn hash_token(token: &str) -> String {
    format!("{:x}", Sha256::digest(token.as_bytes()))
}

fn new_token() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill(&mut bytes);
    base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, bytes)
}

fn text<'a>(row: &'a JsonValue, key: &str) -> &'a str {
    row.get(key).and_then(|v| v.as_str()).unwrap_or("")
}

fn has_login(employee: &JsonValue) -> bool {
    employee
        .get("user_id")
        .and_then(|v| v.as_i64())
        .is_some_and(|id| id > 0)
}

/// The worker record a login is linked to in this organization, if any.
pub async fn linked_employee(
    db: &Connection,
    org_id: i64,
    user_id: i64,
) -> Result<Option<JsonValue>, AppError> {
    let mut rows = db
        .query(
            "SELECT id, name, email, role, department, status, joining_date FROM employees \
             WHERE org_id = ? AND user_id = ? AND COALESCE(status, 'Active') NOT IN ('Terminated', 'Archived') LIMIT 1",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(user_id)],
        )
        .await?;
    match rows.next().await? {
        Some(row) => Ok(Some(row_to_json(&row)?)),
        None => Ok(None),
    }
}

/// Creates a fresh invite (revoking any pending one) and returns the one-time token. Only its hash is stored.
pub async fn create_invite(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    created_by: i64,
    email_override: Option<&str>,
) -> Result<JsonValue, AppError> {
    let employee = verify_child(db, org_id, "employees", employee_id).await?;
    if matches!(text(&employee, "status"), "Terminated" | "Archived") {
        return Err(AppError::BadRequest(
            "Restore the employee before creating a worker login.".to_string(),
        ));
    }
    if has_login(&employee) {
        return Err(AppError::Conflict(
            "This worker already has a login".to_string(),
        ));
    }
    let raw_email = email_override
        .filter(|e| !e.trim().is_empty())
        .unwrap_or_else(|| text(&employee, "email"));
    if raw_email.trim().is_empty() {
        return Err(AppError::BadRequest(
            "Add an email address for this worker before inviting them".to_string(),
        ));
    }
    let email = crate::email::validate_email_address(raw_email)?;

    let token = new_token();
    let expires_at = (Utc::now() + Duration::days(INVITE_TTL_DAYS))
        .format("%Y-%m-%d %H:%M:%S")
        .to_string();
    let mut uow = UnitOfWork::new(db, org_id).with_user(created_by);
    uow.add(
        "UPDATE employee_invites SET revoked_at = datetime('now') \
         WHERE org_id = ? AND employee_id = ? AND accepted_at IS NULL AND revoked_at IS NULL",
        vec![
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(employee_id),
        ],
    );
    uow.add(
        "INSERT INTO employee_invites (org_id, employee_id, email, token_hash, created_by, expires_at) \
         VALUES (?, ?, ?, ?, ?, ?)",
        vec![
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(employee_id),
            LibsqlValue::Text(email.clone()),
            LibsqlValue::Text(hash_token(&token)),
            LibsqlValue::Integer(created_by),
            LibsqlValue::Text(expires_at.clone()),
        ],
    );
    uow.event(
        "employee.invited",
        "employees",
        employee_id,
        json!({ "email": email }),
    );
    let invite_id = uow.commit().await?;
    Ok(json!({
        "invite_id": invite_id,
        "employee_id": employee_id,
        "email": email,
        "expires_at": expires_at,
        "token": token,
    }))
}

/// Login state of one worker for the manager screen. Never returns the token.
pub async fn invite_status(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
) -> Result<JsonValue, AppError> {
    let employee = verify_child(db, org_id, "employees", employee_id).await?;
    if has_login(&employee) {
        return Ok(json!({ "status": "linked", "employee_id": employee_id }));
    }
    let mut rows = db
        .query(
            "SELECT email, expires_at, accepted_at, revoked_at, \
                    (expires_at < datetime('now')) AS expired \
             FROM employee_invites WHERE org_id = ? AND employee_id = ? ORDER BY id DESC LIMIT 1",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(employee_id),
            ],
        )
        .await?;
    let Some(row) = rows.next().await? else {
        return Ok(json!({ "status": "none", "employee_id": employee_id }));
    };
    let invite = row_to_json(&row)?;
    let status = if invite.get("revoked_at").is_some_and(|v| !v.is_null()) {
        "revoked"
    } else if invite.get("accepted_at").is_some_and(|v| !v.is_null()) {
        "accepted"
    } else if invite.get("expired").and_then(|v| v.as_i64()) == Some(1) {
        "expired"
    } else {
        "pending"
    };
    Ok(json!({
        "status": status,
        "employee_id": employee_id,
        "email": text(&invite, "email"),
        "expires_at": text(&invite, "expires_at"),
    }))
}

pub async fn revoke_invite(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    actor_id: i64,
) -> Result<JsonValue, AppError> {
    verify_child(db, org_id, "employees", employee_id).await?;
    let revoked = db
        .execute(
            "UPDATE employee_invites SET revoked_at = datetime('now') \
             WHERE org_id = ? AND employee_id = ? AND accepted_at IS NULL AND revoked_at IS NULL",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(employee_id),
            ],
        )
        .await?;
    if revoked > 0 {
        emit_event(
            db,
            org_id,
            "employee.invite_revoked",
            "employees",
            employee_id,
            None,
            Some(actor_id),
        )
        .await?;
    }
    Ok(json!({ "revoked": revoked }))
}

struct OpenInvite {
    id: i64,
    org_id: i64,
    employee_id: i64,
    email: String,
    org_name: String,
    employee_name: String,
}

async fn open_invite(db: &Connection, token: &str) -> Result<OpenInvite, AppError> {
    let mut rows = db
        .query(
            "SELECT i.id, i.org_id, i.employee_id, i.email, o.name AS org_name, e.name AS employee_name \
             FROM employee_invites i \
             JOIN orgs o ON o.id = i.org_id \
             JOIN employees e ON e.id = i.employee_id AND e.org_id = i.org_id \
             WHERE i.token_hash = ? AND i.accepted_at IS NULL AND i.revoked_at IS NULL \
               AND i.expires_at >= datetime('now') AND o.status = 'active' AND e.user_id IS NULL AND COALESCE(e.status, 'Active') NOT IN ('Terminated', 'Archived')",
            [LibsqlValue::Text(hash_token(token))],
        )
        .await?;
    let Some(row) = rows.next().await? else {
        return Err(AppError::CustomNotFound(
            "This invite is no longer valid. Ask your manager for a new one.".to_string(),
        ));
    };
    let invite = row_to_json(&row)?;
    let int = |key: &str| invite.get(key).and_then(|v| v.as_i64()).unwrap_or(0);
    Ok(OpenInvite {
        id: int("id"),
        org_id: int("org_id"),
        employee_id: int("employee_id"),
        email: text(&invite, "email").to_string(),
        org_name: text(&invite, "org_name").to_string(),
        employee_name: text(&invite, "employee_name").to_string(),
    })
}

async fn user_exists(db: &Connection, email: &str) -> Result<bool, AppError> {
    let mut rows = db
        .query(
            "SELECT 1 FROM users WHERE email = ? COLLATE NOCASE LIMIT 1",
            [LibsqlValue::Text(email.to_string())],
        )
        .await?;
    Ok(rows.next().await?.is_some())
}

/// What the invite page shows before the worker sets a password.
pub async fn preview_invite(db: &Connection, token: &str) -> Result<JsonValue, AppError> {
    let invite = open_invite(db, token).await?;
    Ok(json!({
        "organization": invite.org_name,
        "employee": invite.employee_name,
        "email": invite.email,
        "has_login": user_exists(db, &invite.email).await?,
    }))
}

/// Accepts an invite. A new person picks a password; someone who already has a login proves it with their
/// current password instead, so an invite can never take over an existing account.
pub async fn accept_invite(
    db: &Connection,
    token: &str,
    password: &str,
) -> Result<JsonValue, AppError> {
    let invite = open_invite(db, token).await?;
    let existing_id = if user_exists(db, &invite.email).await? {
        match authenticate_password(db, &invite.email, password).await? {
            Some(user) => Some(user.get("id").and_then(|v| v.as_i64()).unwrap_or(0)),
            None => {
                return Err(AppError::Unauthorized(
                    "That email already has a login: enter its current password to link it"
                        .to_string(),
                ));
            }
        }
    } else {
        if password.chars().count() < MIN_PASSWORD_LEN {
            return Err(AppError::BadRequest(format!(
                "Choose a password of at least {MIN_PASSWORD_LEN} characters"
            )));
        }
        None
    };
    let new_hash = match existing_id {
        Some(_) => None,
        None => Some(
            bcrypt::hash(password, bcrypt::DEFAULT_COST)
                .map_err(|e| AppError::Internal(format!("Failed to hash password: {e}")))?,
        ),
    };

    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let user_id = match (existing_id, new_hash) {
        (Some(id), _) => id,
        (None, hash) => {
            let username = unique_username(&tx, &invite.email).await?;
            tx.execute(
                "INSERT INTO users (username, email, display_name, password_hash, status) \
                 VALUES (?, ?, ?, ?, 'active')",
                [
                    LibsqlValue::Text(username),
                    LibsqlValue::Text(invite.email.clone()),
                    LibsqlValue::Text(invite.employee_name.clone()),
                    LibsqlValue::Text(hash.unwrap_or_default()),
                ],
            )
            .await?;
            tx.last_insert_rowid()
        }
    };

    let mut member = tx
        .query(
            "SELECT role FROM org_members WHERE org_id = ? AND user_id = ?",
            [
                LibsqlValue::Integer(invite.org_id),
                LibsqlValue::Integer(user_id),
            ],
        )
        .await?;
    let current_role: Option<String> = match member.next().await? {
        Some(row) => Some(row.get(0)?),
        None => None,
    };
    drop(member);
    match current_role.as_deref() {
        Some(EMPLOYEE_ROLE) => {}
        Some(_) => {
            return Err(AppError::Conflict(
                "This login already belongs to your organization with another role".to_string(),
            ));
        }
        None => {
            tx.execute(
                "INSERT INTO org_members (org_id, user_id, role, invited_by) \
                 SELECT org_id, ?, 'employee', created_by FROM employee_invites WHERE id = ?",
                [
                    LibsqlValue::Integer(user_id),
                    LibsqlValue::Integer(invite.id),
                ],
            )
            .await?;
        }
    }
    let linked = tx
        .execute(
            "UPDATE employees SET user_id = ?, updated_at = datetime('now') \
             WHERE org_id = ? AND id = ? AND user_id IS NULL",
            [
                LibsqlValue::Integer(user_id),
                LibsqlValue::Integer(invite.org_id),
                LibsqlValue::Integer(invite.employee_id),
            ],
        )
        .await?;
    if linked == 0 {
        return Err(AppError::Conflict(
            "This worker was linked to a login in the meantime".to_string(),
        ));
    }
    tx.execute(
        "UPDATE employee_invites SET accepted_at = datetime('now') WHERE id = ?",
        [LibsqlValue::Integer(invite.id)],
    )
    .await?;
    tx.commit().await?;

    emit_event(
        db,
        invite.org_id,
        "employee.invite_accepted",
        "employees",
        invite.employee_id,
        None,
        Some(user_id),
    )
    .await?;
    crate::auth::invalidate_org_context_for_org(invite.org_id);
    Ok(json!({
        "email": invite.email,
        "organization": invite.org_name,
    }))
}

async fn unique_username(tx: &libsql::Transaction, email: &str) -> Result<String, AppError> {
    let base: String = email
        .split('@')
        .next()
        .unwrap_or("user")
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    let base = if base.is_empty() {
        "user".to_string()
    } else {
        base
    };
    let mut username = base.clone();
    let mut suffix = 1;
    loop {
        let mut rows = tx
            .query(
                "SELECT id FROM users WHERE username = ? COLLATE NOCASE LIMIT 1",
                [LibsqlValue::Text(username.clone())],
            )
            .await?;
        if rows.next().await?.is_none() {
            return Ok(username);
        }
        suffix += 1;
        username = format!("{base}{suffix}");
    }
}

/// Whether the organization lets a team lead approve their own team's hours (`meta_json.team_lead_approval`).
pub async fn team_approval_enabled(db: &Connection, org_id: i64) -> Result<bool, AppError> {
    let mut rows = db
        .query(
            "SELECT meta_json FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let Some(row) = rows.next().await? else {
        return Ok(false);
    };
    let text: String = row.get(0).unwrap_or_default();
    let meta: JsonValue = serde_json::from_str(&text).unwrap_or(JsonValue::Null);
    Ok(meta.get("team_lead_approval").and_then(|v| v.as_bool()) == Some(true))
}

/// The workers who report directly to this worker (`employees.manager_id`), never including themselves.
pub async fn direct_reports(
    db: &Connection,
    org_id: i64,
    manager_employee_id: i64,
) -> Result<Vec<JsonValue>, AppError> {
    let mut rows = db
        .query(
            "SELECT id, name, status FROM employees \
             WHERE org_id = ? AND manager_id = ? AND id != ? ORDER BY name",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(manager_employee_id),
                LibsqlValue::Integer(manager_employee_id),
            ],
        )
        .await?;
    let mut reports = Vec::new();
    while let Some(row) = rows.next().await? {
        reports.push(row_to_json(&row)?);
    }
    Ok(reports)
}
