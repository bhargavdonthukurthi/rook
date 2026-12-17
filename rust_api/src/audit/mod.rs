use crate::auth::OrgContext;
use crate::client_ip::extract_client_ip;
use crate::error::AppError;
use axum::extract::{ConnectInfo, FromRequestParts};
use axum::http::request::Parts;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use uuid::Uuid;

static AUDIT_PERSIST_FAILURES: AtomicU64 = AtomicU64::new(0);

/// Records a sanitized structured warning and increments the audit persistence failure metric.
pub fn record_audit_persist_failure(action: &str, err: &AppError) {
    let total = AUDIT_PERSIST_FAILURES.fetch_add(1, Ordering::Relaxed) + 1;
    let err_summary: String = err
        .to_string()
        .chars()
        .filter(|c| !c.is_control())
        .take(200)
        .collect();
    tracing::warn!(
        action = %action,
        total_failures = total,
        error = %err_summary,
        "audit_persist_failed"
    );
}

pub fn audit_persist_failure_count() -> u64 {
    AUDIT_PERSIST_FAILURES.load(Ordering::Relaxed)
}

const MAX_USER_AGENT_LEN: usize = 256;
const MAX_CHANGES_JSON_BYTES: usize = 16 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActorType {
    User,
    System,
    Worker,
    ServiceAccount,
    Integration,
    Anonymous,
    PlatformAdmin,
    LegacyUnknown,
}

impl ActorType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::System => "system",
            Self::Worker => "worker",
            Self::ServiceAccount => "service_account",
            Self::Integration => "integration",
            Self::Anonymous => "anonymous",
            Self::PlatformAdmin => "platform_admin",
            Self::LegacyUnknown => "legacy_unknown",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuditSource {
    Web,
    Api,
    Worker,
    ScheduledTask,
    Integration,
    Admin,
    Legacy,
}

impl AuditSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Web => "web",
            Self::Api => "api",
            Self::Worker => "worker",
            Self::ScheduledTask => "scheduled_task",
            Self::Integration => "integration",
            Self::Admin => "admin",
            Self::Legacy => "legacy",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuditCategory {
    Auth,
    Security,
    Organization,
    Financial,
    HrPayroll,
    Privacy,
    Governance,
    Business,
    Legacy,
}

impl AuditCategory {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Auth => "auth",
            Self::Security => "security",
            Self::Organization => "organization",
            Self::Financial => "financial",
            Self::HrPayroll => "hr_payroll",
            Self::Privacy => "privacy",
            Self::Governance => "governance",
            Self::Business => "business",
            Self::Legacy => "legacy",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuditOutcome {
    Success,
    Failure,
    Denied,
    Cancelled,
    Unknown,
}

impl AuditOutcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Success => "success",
            Self::Failure => "failure",
            Self::Denied => "denied",
            Self::Cancelled => "cancelled",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Debug, Clone)]
pub struct AuditContext {
    pub request_id: Option<String>,
    pub correlation_id: Option<String>,
    pub actor_id: Option<i64>,
    pub actor_type: ActorType,
    pub org_id: Option<i64>,
    pub session_id: Option<String>,
    pub ip_address: Option<String>,
    pub user_agent: Option<String>,
    pub source: AuditSource,
}

impl AuditContext {
    pub fn from_parts(parts: &Parts) -> Self {
        let ip_address = parts
            .extensions
            .get::<crate::client_ip::ResolvedClientIp>()
            .map(|r| r.0)
            .unwrap_or_else(|| {
                let peer = parts
                    .extensions
                    .get::<ConnectInfo<SocketAddr>>()
                    .map(|info| info.0);
                extract_client_ip(&parts.headers, peer)
            })
            .map(|ip| ip.to_string());
        let user_agent = parts
            .headers
            .get(axum::http::header::USER_AGENT)
            .and_then(|v| v.to_str().ok())
            .and_then(sanitize_user_agent);

        let request_id = parts
            .headers
            .get("x-request-id")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| Uuid::parse_str(s).is_ok())
            .map(str::to_string)
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        let correlation_id = parts
            .headers
            .get("x-correlation-id")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| Uuid::parse_str(s).is_ok())
            .map(str::to_string);

        let source = if parts
            .headers
            .get("x-requested-with")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.eq_ignore_ascii_case("solohq"))
        {
            AuditSource::Web
        } else {
            AuditSource::Api
        };

        Self {
            request_id: Some(request_id),
            correlation_id,
            actor_id: None,
            actor_type: ActorType::Anonymous,
            org_id: None,
            session_id: None,
            ip_address,
            user_agent,
            source,
        }
    }

    pub fn with_org_context(mut self, ctx: &OrgContext, session_id: Option<String>) -> Self {
        self.org_id = Some(ctx.org_id);
        self.actor_id = Some(ctx.user_id);
        self.session_id = session_id;
        self.actor_type = if ctx.api_key_scopes.is_some() {
            ActorType::ServiceAccount
        } else if ctx.is_super_admin {
            ActorType::PlatformAdmin
        } else {
            ActorType::User
        };
        self
    }

    pub fn with_user(mut self, user_id: i64, session_id: Option<String>) -> Self {
        self.actor_id = Some(user_id);
        self.actor_type = ActorType::User;
        self.session_id = session_id;
        self
    }

    pub fn worker(org_id: Option<i64>) -> Self {
        Self {
            request_id: Some(Uuid::new_v4().to_string()),
            correlation_id: None,
            actor_id: None,
            actor_type: ActorType::Worker,
            org_id,
            session_id: None,
            ip_address: None,
            user_agent: None,
            source: AuditSource::Worker,
        }
    }

    pub fn system(org_id: Option<i64>) -> Self {
        Self {
            request_id: Some(Uuid::new_v4().to_string()),
            correlation_id: None,
            actor_id: None,
            actor_type: ActorType::System,
            org_id,
            session_id: None,
            ip_address: None,
            user_agent: None,
            source: AuditSource::ScheduledTask,
        }
    }
}

impl<S> FromRequestParts<S> for AuditContext
where
    S: Send + Sync,
{
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        Ok(Self::from_parts(parts))
    }
}

pub fn sanitize_user_agent(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_USER_AGENT_LEN)
        .collect();
    let trimmed = cleaned.trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FieldChange {
    pub field: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changed: Option<bool>,
    pub classification: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub redacted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AuditChanges {
    pub schema_version: u32,
    pub changes: Vec<FieldChange>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
}

/// Computes field-level diffs between `before` and `after` JSON objects using an explicit
/// `(field_name, classification)` allowlist. Values for `redacted_fields` are never stored.
pub fn diff_json_fields(
    before: Option<&Value>,
    after: Option<&Value>,
    allowlist: &[(&str, &str)],
    redacted_fields: &[&str],
) -> Option<AuditChanges> {
    let before_obj = before.and_then(Value::as_object);
    let after_obj = after.and_then(Value::as_object);
    let mut changes = Vec::new();

    for &(field, classification) in allowlist {
        let b_val = before_obj.and_then(|m| m.get(field));
        let a_val = after_obj.and_then(|m| m.get(field));

        let same = match (b_val, a_val) {
            (None, None) => true,
            (Some(x), Some(y)) => x == y,
            _ => false,
        };
        if same {
            continue;
        }

        if redacted_fields.contains(&field) || classification == "restricted" {
            changes.push(FieldChange {
                field: field.to_string(),
                before: None,
                after: None,
                changed: Some(true),
                classification: classification.to_string(),
                redacted: true,
            });
        } else {
            changes.push(FieldChange {
                field: field.to_string(),
                before: b_val.cloned(),
                after: a_val.cloned(),
                changed: None,
                classification: classification.to_string(),
                redacted: false,
            });
        }
    }

    if changes.is_empty() {
        return None;
    }

    let mut out = AuditChanges {
        schema_version: 1,
        changes,
        truncated: false,
    };

    if let Ok(serialized) = serde_json::to_string(&out)
        && serialized.len() > MAX_CHANGES_JSON_BYTES
    {
        out.truncated = true;
        while out.changes.len() > 1 {
            out.changes.pop();
            if serde_json::to_string(&out)
                .map(|s| s.len() <= MAX_CHANGES_JSON_BYTES)
                .unwrap_or(false)
            {
                break;
            }
        }
        if serde_json::to_string(&out)
            .map(|s| s.len() > MAX_CHANGES_JSON_BYTES)
            .unwrap_or(true)
            && !out.changes.is_empty()
        {
            out.changes[0].before = None;
            out.changes[0].after = None;
            out.changes[0].changed = Some(true);
            while serde_json::to_string(&out)
                .map(|s| s.len() > MAX_CHANGES_JSON_BYTES)
                .unwrap_or(true)
                && !out.changes[0].field.is_empty()
            {
                let f = &mut out.changes[0].field;
                let target_len = f.len().saturating_sub(256);
                let mut idx = target_len.min(f.len());
                while idx > 0 && !f.is_char_boundary(idx) {
                    idx -= 1;
                }
                f.truncate(idx);
            }
        }
    }

    Some(out)
}

#[derive(Debug, Clone)]
pub struct AuditEvent {
    pub org_id: Option<i64>,
    pub actor_id: Option<i64>,
    pub actor_type: ActorType,
    pub session_id: Option<String>,
    pub request_id: Option<String>,
    pub correlation_id: Option<String>,
    pub source: AuditSource,
    pub action: String,
    pub category: AuditCategory,
    pub resource_type: Option<String>,
    pub resource_id: Option<i64>,
    pub outcome: AuditOutcome,
    pub changes: Option<AuditChanges>,
    pub metadata: Value,
    pub ip_address: Option<String>,
    pub user_agent: Option<String>,
    pub schema_version: i64,
}

impl AuditEvent {
    pub fn from_context(
        ctx: &AuditContext,
        action: impl Into<String>,
        category: AuditCategory,
        resource_type: impl Into<String>,
        resource_id: Option<i64>,
    ) -> Self {
        Self {
            org_id: ctx.org_id,
            actor_id: ctx.actor_id,
            actor_type: ctx.actor_type,
            session_id: ctx.session_id.clone(),
            request_id: ctx.request_id.clone(),
            correlation_id: ctx.correlation_id.clone(),
            source: ctx.source,
            action: action.into(),
            category,
            resource_type: Some(resource_type.into()),
            resource_id,
            outcome: AuditOutcome::Success,
            changes: None,
            metadata: serde_json::json!({}),
            ip_address: ctx.ip_address.clone(),
            user_agent: ctx.user_agent.clone(),
            schema_version: 1,
        }
    }

    pub fn with_outcome(mut self, outcome: AuditOutcome) -> Self {
        self.outcome = outcome;
        self
    }

    pub fn with_changes(mut self, changes: Option<AuditChanges>) -> Self {
        self.changes = changes;
        self
    }

    pub fn with_metadata(mut self, metadata: Value) -> Self {
        self.metadata = metadata;
        self
    }
}

pub async fn persist_audit_event(db: &Connection, event: &AuditEvent) -> Result<(), AppError> {
    let payload_str = serde_json::to_string(&event.metadata).unwrap_or_else(|_| "{}".to_string());
    let changes_str = event
        .changes
        .as_ref()
        .and_then(|c| serde_json::to_string(c).ok());

    db.execute(
        "INSERT INTO events (
            org_id, event_type, entity_type, entity_id, payload_json, created_by_user_id,
            ip_address, user_agent, request_id, correlation_id, actor_type, session_id,
            source, category, outcome, changes_json, schema_version
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            opt_int(event.org_id),
            LibsqlValue::Text(event.action.clone()),
            opt_text(event.resource_type.as_deref()),
            opt_int(event.resource_id),
            LibsqlValue::Text(payload_str),
            opt_int(event.actor_id),
            opt_text(event.ip_address.as_deref()),
            opt_text(event.user_agent.as_deref()),
            opt_text(event.request_id.as_deref()),
            opt_text(event.correlation_id.as_deref()),
            LibsqlValue::Text(event.actor_type.as_str().to_string()),
            opt_text(event.session_id.as_deref()),
            LibsqlValue::Text(event.source.as_str().to_string()),
            LibsqlValue::Text(event.category.as_str().to_string()),
            LibsqlValue::Text(event.outcome.as_str().to_string()),
            opt_text(changes_str.as_deref()),
            LibsqlValue::Integer(event.schema_version),
        ],
    )
    .await?;

    Ok(())
}

fn opt_int(val: Option<i64>) -> LibsqlValue {
    match val {
        Some(v) => LibsqlValue::Integer(v),
        None => LibsqlValue::Null,
    }
}

fn opt_text(val: Option<&str>) -> LibsqlValue {
    match val {
        Some(v) if !v.is_empty() => LibsqlValue::Text(v.to_string()),
        _ => LibsqlValue::Null,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn diff_json_fields_redacts_restricted_and_distinguishes_null() {
        let before = json!({
            "role": "member",
            "salary": 50000,
            "bank_account_number": "1234567890",
            "notes": null
        });
        let after = json!({
            "role": "admin",
            "salary": 65000,
            "bank_account_number": "9876543210",
            "notes": "Promoted"
        });
        let allowlist = &[
            ("role", "internal"),
            ("salary", "confidential"),
            ("bank_account_number", "restricted"),
            ("notes", "internal"),
            ("missing_field", "internal"),
        ];
        let diff = diff_json_fields(
            Some(&before),
            Some(&after),
            allowlist,
            &["salary", "bank_account_number"],
        )
        .expect("diff should exist");

        assert_eq!(diff.changes.len(), 4);
        let role_change = diff.changes.iter().find(|c| c.field == "role").unwrap();
        assert_eq!(role_change.before, Some(json!("member")));
        assert_eq!(role_change.after, Some(json!("admin")));
        assert!(!role_change.redacted);

        let bank_change = diff
            .changes
            .iter()
            .find(|c| c.field == "bank_account_number")
            .unwrap();
        assert!(bank_change.redacted);
        assert_eq!(bank_change.changed, Some(true));
        assert_eq!(bank_change.before, None);
        assert_eq!(bank_change.after, None);

        let notes_change = diff.changes.iter().find(|c| c.field == "notes").unwrap();
        assert_eq!(notes_change.before, Some(Value::Null));
        assert_eq!(notes_change.after, Some(json!("Promoted")));
    }

    #[test]
    fn sanitize_user_agent_strips_control_chars_and_truncates() {
        let raw = format!("Mozilla/5.0\r\n\x00 {}", "a".repeat(300));
        let clean = sanitize_user_agent(&raw).unwrap();
        assert!(!clean.contains('\r'));
        assert!(!clean.contains('\n'));
        assert!(!clean.contains('\0'));
        assert!(clean.len() <= MAX_USER_AGENT_LEN);
    }

    #[test]
    fn diff_json_fields_enforces_16kb_limit_for_unicode_oversized_names_and_nested_values() {
        // 1. Single-field oversized multi-byte Unicode value (> 16 KiB UTF-8)
        let unicode_big = "🔒".repeat(5000); // 20,000 UTF-8 bytes
        let diff_unicode = diff_json_fields(
            Some(&json!({"notes": "old"})),
            Some(&json!({"notes": unicode_big})),
            &[("notes", "internal")],
            &[],
        )
        .unwrap();
        assert!(diff_unicode.truncated);
        let serialized_u = serde_json::to_string(&diff_unicode).unwrap();
        assert!(serialized_u.len() <= MAX_CHANGES_JSON_BYTES);
        assert_eq!(diff_unicode.changes[0].changed, Some(true));

        // 2. Oversized field name (> 16 KiB) with multi-byte chars
        let long_field = "أ".repeat(9000); // 18,000 UTF-8 bytes
        let diff_field = diff_json_fields(
            Some(&json!({long_field.clone(): "a"})),
            Some(&json!({long_field.clone(): "b"})),
            &[(long_field.as_str(), "internal")],
            &[],
        )
        .unwrap();
        assert!(diff_field.truncated);
        let serialized_f = serde_json::to_string(&diff_field).unwrap();
        assert!(serialized_f.len() <= MAX_CHANGES_JSON_BYTES);

        // 3. Deeply nested structure (> 16 KiB)
        let nested_big = json!({
            "items": (0..400).map(|i| json!({"idx": i, "payload": "x".repeat(40)})).collect::<Vec<_>>()
        });
        let diff_nested = diff_json_fields(
            Some(&json!({"meta": {}})),
            Some(&json!({"meta": nested_big})),
            &[("meta", "internal")],
            &[],
        )
        .unwrap();
        assert!(diff_nested.truncated);
        let serialized_n = serde_json::to_string(&diff_nested).unwrap();
        assert!(serialized_n.len() <= MAX_CHANGES_JSON_BYTES);

        // 4. Boundary condition: just under 16 KiB is not truncated
        let fits = "a".repeat(15 * 1024);
        let diff_fits = diff_json_fields(
            Some(&json!({"notes": "a"})),
            Some(&json!({"notes": fits})),
            &[("notes", "internal")],
            &[],
        )
        .unwrap();
        assert!(!diff_fits.truncated);
        assert!(serde_json::to_string(&diff_fits).unwrap().len() <= MAX_CHANGES_JSON_BYTES);
    }

    #[test]
    fn record_audit_persist_failure_increments_counter() {
        let before = audit_persist_failure_count();
        record_audit_persist_failure("auth.login_failed", &AppError::BadRequest("err".into()));
        assert_eq!(audit_persist_failure_count(), before + 1);
    }
}
