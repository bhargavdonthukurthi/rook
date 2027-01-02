use chrono::Utc;
use libsql::{Connection, Value as LibsqlValue};
use rand::Rng;
use serde_json::{Value as JsonValue, json};
use std::collections::{HashMap, HashSet};

use crate::{
    db::{row_to_json, uow::UnitOfWork},
    error::AppError,
    modules::{
        BASE_MODULE_IDS, CANONICAL_MODULE_IDS, KNOWN_FEATURE_FLAGS, module_dependencies,
        normalize_module_id, preset_modules,
    },
};

pub const CURRENT_MODULE_IDS: [&str; 19] = CANONICAL_MODULE_IDS;
pub const DEFAULT_PLAN_ID: &str = "trial";

pub fn public_org_fields(org: &mut JsonValue) {
    const FIELDS: &[&str] = &[
        "id",
        "slug",
        "name",
        "tagline",
        "industry",
        "address",
        "phone",
        "email",
        "website",
        "tax_id",
        "registration_number",
        "founded_year",
        "company_size",
        "logo_url",
        "bank_details",
        "currency",
        "status",
        "created_by_user_id",
        "created_at",
        "updated_at",
        "stamp_url",
        "signature_url",
        "letterhead_url",
        "name_arabic",
        "brand_color",
        "default_pdf_template",
        "quote_number_prefix",
        "invoice_number_prefix",
        "next_quote_number",
        "next_invoice_number",
        "default_payment_terms",
        "default_due_days",
        "fiscal_year_start_month",
        "business_type",
        "plan_id",
        "meta_json",
        "enabled_modules",
        "deletion_requested_at",
        "deletion_requested_by",
        "timezone",
        "account_sales_tax_enabled",
        "account_sales_prices_include_tax",
        "account_sales_tax_rate",
        "account_sales_tax_label",
        "credit_limit_policy",
        "account_sale_prefix",
        "account_receipt_prefix",
        "account_return_prefix",
    ];
    if let Some(fields) = org.as_object_mut() {
        fields.retain(|name, _| FIELDS.contains(&name.as_str()));
    }
}

pub fn role_rank(role: &str) -> i32 {
    match role {
        "viewer" | "employee" => 1,
        "cashier" => 2,
        "member" => 3,
        "admin" => 4,
        "owner" => 5,
        _ => 0,
    }
}

pub fn check_role_grant(actor_role: &str, new_role: &str) -> Result<(), AppError> {
    if actor_role != "owner" && role_rank(new_role) >= role_rank(actor_role) {
        return Err(AppError::CustomForbidden(
            "You cannot grant a role equal to or higher than your own".to_string(),
        ));
    }
    Ok(())
}

async fn current_manager_role(
    db: &Connection,
    org_id: i64,
    actor_id: i64,
    is_super_admin: bool,
) -> Result<String, AppError> {
    if is_super_admin {
        return Ok("owner".to_string());
    }
    let mut rows = db
        .query(
            "SELECT role FROM org_members WHERE org_id = ? AND user_id = ?",
            [LibsqlValue::Integer(org_id), LibsqlValue::Integer(actor_id)],
        )
        .await?;
    let role = match rows.next().await? {
        Some(row) => row.get::<String>(0)?,
        None => return Err(AppError::Forbidden),
    };
    if !matches!(role.as_str(), "owner" | "admin") {
        return Err(AppError::Forbidden);
    }
    Ok(role)
}

pub async fn validate_assignable_member_role(
    db: &Connection,
    org_id: i64,
    role: &str,
) -> Result<(), AppError> {
    let normalized = role.trim();
    if normalized == "employee" {
        return Err(AppError::UnprocessableEntity(
            "The employee self-service role can only be assigned through linked worker onboarding, not generic team membership."
                .to_string(),
        ));
    }
    if !matches!(
        normalized,
        "owner" | "admin" | "member" | "cashier" | "viewer"
    ) {
        return Err(AppError::UnprocessableEntity(format!(
            "Unsupported role: '{normalized}'. Allowed roles are owner, admin, member, cashier, and viewer."
        )));
    }
    if normalized == "cashier" {
        // Use the canonical authorization resolver (`org_modules` -> `orgs.enabled_modules` -> `business_type` presets).
        let enabled: Vec<String> = crate::auth::active_modules_for_org(db, org_id)
            .await?
            .into_iter()
            .collect();
        if !crate::modules::supports_cashier_role(&enabled) {
            return Err(AppError::UnprocessableEntity(
                "The cashier role requires an enabled counter workflow (Sales, Customer Accounts, or Goods Ledger) with all of its dependencies."
                    .to_string(),
            ));
        }
    }
    Ok(())
}

pub async fn check_member_change(
    db: &Connection,
    org_id: i64,
    actor_role: &str,
    target_user_id: i64,
    new_role: Option<&str>,
    removing: bool,
) -> Result<Option<String>, AppError> {
    let mut rows = db
        .query(
            "SELECT role FROM org_members WHERE org_id = ? AND user_id = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(target_user_id),
            ],
        )
        .await?;

    let target_role = if let Some(r) = rows.next().await? {
        r.get_value(0)?.as_text().map(|s| s.to_string())
    } else {
        None
    };

    if let Some(ref r) = target_role {
        if actor_role != "owner" && role_rank(r) >= role_rank(actor_role) {
            return Err(AppError::CustomForbidden(
                "You cannot manage a member whose role is equal to or higher than yours"
                    .to_string(),
            ));
        }
    }

    if let Some(nr) = new_role {
        check_role_grant(actor_role, nr)?;
        if target_role.as_deref() != Some(nr) {
            validate_assignable_member_role(db, org_id, nr).await?;
        }
    }

    if let Some(ref r) = target_role {
        if r == "owner" && (removing || (new_role.is_some() && new_role != Some("owner"))) {
            let mut count_rows = db
                .query(
                    "SELECT COUNT(*) FROM org_members WHERE org_id = ? AND role = 'owner'",
                    [LibsqlValue::Integer(org_id)],
                )
                .await?;
            let owner_count = if let Some(cr) = count_rows.next().await? {
                cr.get_value(0)?.as_integer().copied().unwrap_or(0)
            } else {
                0
            };

            if owner_count <= 1 {
                return Err(AppError::Conflict(
                    "An organization must keep at least one owner".to_string(),
                ));
            }
        }
    }

    Ok(target_role)
}

pub fn slugify(name: &str) -> String {
    let mut base = String::new();
    let mut last_was_dash = false;
    for c in name.to_lowercase().chars() {
        if c.is_alphanumeric() {
            base.push(c);
            last_was_dash = false;
        } else if !last_was_dash {
            base.push('-');
            last_was_dash = true;
        }
    }
    let base = base.trim_matches('-');
    let base = if base.is_empty() { "org" } else { base };
    let hex_stamp = format!("{:x}", Utc::now().timestamp_millis());
    format!("{}-{}", base, hex_stamp)
}

pub fn resolve_module_selection(
    requested: &[String],
    plan_id: &str,
) -> Result<HashSet<String>, AppError> {
    let mut normalized = Vec::with_capacity(requested.len());
    let mut unknown = Vec::new();
    for r in requested {
        let canonical = normalize_module_id(r);
        if !CANONICAL_MODULE_IDS.contains(&canonical) {
            unknown.push(r.clone());
        } else {
            normalized.push(canonical.to_string());
        }
    }
    if !unknown.is_empty() {
        unknown.sort();
        return Err(AppError::UnprocessableEntity(format!(
            "Unknown module id(s): {:?}",
            unknown
        )));
    }

    // Plan tier validation is handled at the billing entitlement layer when enforced;
    // keep `plan_id` accepted cleanly without locking non-trial workspaces out of modules.
    let _ = plan_id;

    let mut selected: HashSet<String> = normalized.into_iter().collect();
    for base in BASE_MODULE_IDS {
        selected.insert(base.to_string());
    }

    for mod_id in CANONICAL_MODULE_IDS {
        if selected.contains(mod_id) {
            let mut missing = Vec::new();
            for need in module_dependencies(mod_id) {
                if !selected.contains(*need) {
                    missing.push(*need);
                }
            }
            if !missing.is_empty() {
                missing.sort();
                return Err(AppError::UnprocessableEntity(format!(
                    "Module '{}' requires: {:?}",
                    mod_id, missing
                )));
            }
        }
    }

    Ok(selected)
}

pub struct ResolvedPreset {
    pub business_type: String,
    pub modules: HashSet<String>,
    pub due_days: i64,
    pub payment_terms: String,
    pub meta_json: JsonValue,
}

pub fn resolve_preset(
    business_type: &str,
    plan_id: &str,
    requested_modules: Option<&[String]>,
    due_days_override: Option<i64>,
    payment_terms_override: Option<&str>,
    base_meta_json: Option<&JsonValue>,
) -> Result<ResolvedPreset, AppError> {
    let default_modules = preset_modules(business_type);
    let (def_due_days, def_payment_terms, def_retention, def_features) = match business_type {
        "subcontractor" => (
            30,
            "Net 30 Days. 5% Retention withheld until practical completion.",
            5.0,
            vec![("milestone_billing", true), ("seal_stamping", true)],
        ),
        "agency" => (
            15,
            "50% Advance on project kickoff, 50% upon final delivery.",
            0.0,
            vec![],
        ),
        "professional" => (
            14,
            "Payment due within 14 days of invoice date.",
            0.0,
            vec![("seal_stamping", true)],
        ),
        "retail" => (0, "Due upon receipt.", 0.0, vec![]),
        _ => (15, "", 0.0, vec![]),
    };

    let modules_to_resolve: Vec<String> = if let Some(req) = requested_modules {
        req.to_vec()
    } else {
        default_modules.iter().map(|s| s.to_string()).collect()
    };

    let resolved_modules = resolve_module_selection(&modules_to_resolve, plan_id)?;

    let mut meta = match base_meta_json {
        Some(JsonValue::Object(m)) => m.clone(),
        _ => serde_json::Map::new(),
    };

    if !meta.contains_key("default_retention_percent") {
        meta.insert(
            "default_retention_percent".to_string(),
            json!(def_retention),
        );
    }

    let mut features = match meta.get("features") {
        Some(JsonValue::Object(f)) => f.clone(),
        _ => serde_json::Map::new(),
    };

    for (name, val) in def_features {
        if !features.contains_key(name) {
            features.insert(name.to_string(), json!(val));
        }
    }
    meta.insert("features".to_string(), JsonValue::Object(features));

    Ok(ResolvedPreset {
        business_type: business_type.to_string(),
        modules: resolved_modules,
        due_days: due_days_override.unwrap_or(def_due_days),
        payment_terms: payment_terms_override
            .map(|s| s.to_string())
            .unwrap_or_else(|| def_payment_terms.to_string()),
        meta_json: JsonValue::Object(meta),
    })
}

pub async fn decorate_org(db: &Connection, org: &mut JsonValue) -> Result<(), AppError> {
    if let JsonValue::Object(map) = org {
        let tax_enabled = match map.get("account_sales_tax_enabled") {
            Some(JsonValue::Bool(b)) => *b,
            Some(JsonValue::Number(n)) => n.as_i64() == Some(1),
            _ => false,
        };
        map.insert(
            "account_sales_tax_enabled".to_string(),
            JsonValue::Bool(tax_enabled),
        );

        let prices_inc_tax = match map.get("account_sales_prices_include_tax") {
            Some(JsonValue::Bool(b)) => *b,
            Some(JsonValue::Number(n)) => n.as_i64() == Some(1),
            _ => false,
        };
        map.insert(
            "account_sales_prices_include_tax".to_string(),
            JsonValue::Bool(prices_inc_tax),
        );

        let label = match map.get("account_sales_tax_label") {
            Some(JsonValue::String(s)) if !s.trim().is_empty() => s.clone(),
            _ => "Tax".to_string(),
        };
        map.insert(
            "account_sales_tax_label".to_string(),
            JsonValue::String(label),
        );

        let rate = map.get("account_sales_tax_rate").and_then(|v| v.as_f64());
        let default_rate = if let Some(r) = rate {
            Some(r)
        } else if let Some(org_id) = map.get("id").and_then(|v| v.as_i64()) {
            match db
                .query(
                    "SELECT percent FROM tax_rates WHERE org_id = ? AND is_default = 1 ORDER BY id LIMIT 1",
                    [LibsqlValue::Integer(org_id)],
                )
                .await
            {
                Ok(mut tr_rows) => {
                    if let Ok(Some(tr_row)) = tr_rows.next().await {
                        tr_row.get_value(0).ok().and_then(|v| v.as_real().copied())
                    } else {
                        None
                    }
                }
                Err(_) => None,
            }
        } else {
            None
        };

        if let Some(dr) = default_rate {
            if let Some(num) = serde_json::Number::from_f64(dr) {
                map.insert(
                    "account_sales_default_tax_rate".to_string(),
                    JsonValue::Number(num),
                );
            } else {
                map.insert(
                    "account_sales_default_tax_rate".to_string(),
                    JsonValue::Null,
                );
            }
        } else {
            map.insert(
                "account_sales_default_tax_rate".to_string(),
                JsonValue::Null,
            );
        }
    }
    Ok(())
}

pub async fn find_by_id(db: &Connection, org_id: i64) -> Result<Option<JsonValue>, AppError> {
    let mut rows = db
        .query(
            "SELECT * FROM orgs WHERE id = ? AND status = 'active'",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;

    if let Some(row) = rows.next().await? {
        let mut org = row_to_json(&row)?;
        public_org_fields(&mut org);
        decorate_org(db, &mut org).await?;
        Ok(Some(org))
    } else {
        Ok(None)
    }
}

pub async fn list_org_modules(db: &Connection, org_id: i64) -> Result<Vec<String>, AppError> {
    let mut rows = db
        .query(
            "SELECT module_id FROM org_modules WHERE org_id = ? AND enabled = 1",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;

    let mut seen = HashSet::new();
    let mut modules = Vec::new();
    while let Some(r) = rows.next().await? {
        if let Some(id) = r.get_value(0)?.as_text() {
            let canonical = normalize_module_id(id);
            if seen.insert(canonical.to_string()) {
                modules.push(canonical.to_string());
            }
        }
    }
    Ok(modules)
}

pub async fn update_org_modules(
    db: &Connection,
    org_id: i64,
    requested_modules: &[String],
) -> Result<Vec<String>, AppError> {
    let org = find_by_id(db, org_id).await?.ok_or(AppError::NotFound)?;
    let plan_id = org
        .get("plan_id")
        .and_then(|v| v.as_str())
        .unwrap_or(DEFAULT_PLAN_ID);

    let resolved = resolve_module_selection(requested_modules, plan_id)?;

    let mut uow = UnitOfWork::new(db, org_id);
    for m in CURRENT_MODULE_IDS {
        let enabled = if resolved.contains(m) { 1 } else { 0 };
        uow.add(
            "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (?, ?, ?) \
             ON CONFLICT(org_id, module_id) DO UPDATE SET enabled = excluded.enabled",
            vec![
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(m.to_string()),
                LibsqlValue::Integer(enabled),
            ],
        );
    }

    let mut sorted_modules: Vec<String> = resolved.into_iter().collect();
    sorted_modules.sort();

    uow.event(
        "org.modules_updated",
        "org_modules",
        org_id,
        json!({ "enabled_modules": sorted_modules }),
    );
    uow.commit().await?;

    list_org_modules(db, org_id).await
}

pub async fn apply_preset(
    db: &Connection,
    org_id: i64,
    business_type: &str,
    requested_modules: Option<&[String]>,
    dry_run: bool,
) -> Result<JsonValue, AppError> {
    let org = find_by_id(db, org_id).await?.ok_or(AppError::NotFound)?;
    let plan_id = org
        .get("plan_id")
        .and_then(|v| v.as_str())
        .unwrap_or(DEFAULT_PLAN_ID);

    let old_meta = org.get("meta_json").cloned().unwrap_or(json!({}));
    let mut base_meta = match old_meta {
        JsonValue::Object(m) => m,
        _ => serde_json::Map::new(),
    };
    base_meta.remove("default_retention_percent");

    let old_features = match base_meta.get("features") {
        Some(JsonValue::Object(f)) => f.clone(),
        _ => serde_json::Map::new(),
    };
    let mut cleaned_features = serde_json::Map::new();
    for (k, v) in old_features.iter() {
        if !KNOWN_FEATURE_FLAGS.contains(&k.as_str()) {
            cleaned_features.insert(k.clone(), v.clone());
        }
    }
    base_meta.insert("features".to_string(), JsonValue::Object(cleaned_features));

    let base_meta_val = JsonValue::Object(base_meta);
    let resolved = resolve_preset(
        business_type,
        plan_id,
        requested_modules,
        None,
        None,
        Some(&base_meta_val),
    )?;

    let current_list = list_org_modules(db, org_id).await?;
    let current_set: HashSet<String> = current_list.into_iter().collect();

    let mut modules_enabled: Vec<String> =
        resolved.modules.difference(&current_set).cloned().collect();
    modules_enabled.sort();

    let mut modules_disabled: Vec<String> =
        current_set.difference(&resolved.modules).cloned().collect();
    modules_disabled.sort();

    let mut defaults_changed = HashMap::new();
    if org.get("business_type").and_then(|v| v.as_str()) != Some(&resolved.business_type) {
        defaults_changed.insert(
            "business_type",
            json!({
                "from": org.get("business_type"),
                "to": resolved.business_type
            }),
        );
    }
    if org.get("default_due_days").and_then(|v| v.as_i64()) != Some(resolved.due_days) {
        defaults_changed.insert(
            "default_due_days",
            json!({
                "from": org.get("default_due_days"),
                "to": resolved.due_days
            }),
        );
    }
    if org.get("default_payment_terms").and_then(|v| v.as_str()) != Some(&resolved.payment_terms) {
        defaults_changed.insert(
            "default_payment_terms",
            json!({
                "from": org.get("default_payment_terms"),
                "to": resolved.payment_terms
            }),
        );
    }

    let mut features_changed = HashMap::new();
    let new_features = resolved
        .meta_json
        .get("features")
        .and_then(|v| v.as_object());
    for flag in KNOWN_FEATURE_FLAGS {
        let before = old_features
            .get(flag)
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let after = new_features
            .and_then(|f| f.get(flag))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if before != after {
            features_changed.insert(
                flag,
                json!({
                    "from": before,
                    "to": after
                }),
            );
        }
    }

    let changes = json!({
        "modules_enabled": modules_enabled,
        "modules_disabled": modules_disabled,
        "defaults_changed": defaults_changed,
        "features_changed": features_changed
    });

    if dry_run {
        return Ok(json!({
            "dry_run": true,
            "business_type": resolved.business_type,
            "modules_enabled": modules_enabled,
            "modules_disabled": modules_disabled,
            "defaults_changed": defaults_changed,
            "features_changed": features_changed
        }));
    }

    let mut uow = UnitOfWork::new(db, org_id);
    uow.add(
        "UPDATE orgs SET business_type=?, default_due_days=?, default_payment_terms=?, meta_json=?, updated_at=datetime('now') WHERE id=?",
        vec![
            LibsqlValue::Text(resolved.business_type.clone()),
            LibsqlValue::Integer(resolved.due_days),
            LibsqlValue::Text(resolved.payment_terms.clone()),
            LibsqlValue::Text(serde_json::to_string(&resolved.meta_json).unwrap_or_else(|_| "{}".to_string())),
            LibsqlValue::Integer(org_id),
        ],
    );

    for m in CURRENT_MODULE_IDS {
        let enabled = if resolved.modules.contains(m) { 1 } else { 0 };
        uow.add(
            "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (?, ?, ?) \
             ON CONFLICT(org_id, module_id) DO UPDATE SET enabled = excluded.enabled",
            vec![
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(m.to_string()),
                LibsqlValue::Integer(enabled),
            ],
        );
    }

    let mut sorted_resolved: Vec<String> = resolved.modules.into_iter().collect();
    sorted_resolved.sort();

    uow.event(
        "org.preset_applied",
        "orgs",
        org_id,
        json!({
            "business_type": resolved.business_type,
            "enabled_modules": sorted_resolved,
            "changes": changes
        }),
    );
    uow.commit().await?;

    let updated = find_by_id(db, org_id).await?.ok_or(AppError::NotFound)?;
    let mut updated_obj = match updated {
        JsonValue::Object(m) => m,
        _ => serde_json::Map::new(),
    };
    updated_obj.insert(
        "enabled_modules".to_string(),
        json!(list_org_modules(db, org_id).await?),
    );
    updated_obj.insert("changes".to_string(), changes);

    Ok(JsonValue::Object(updated_obj))
}

pub async fn list_members(db: &Connection, org_id: i64) -> Result<Vec<JsonValue>, AppError> {
    let mut rows = db
        .query(
            "SELECT u.id as user_id, u.username, u.display_name, u.email, m.role, m.joined_at \
             FROM org_members m JOIN users u ON u.id=m.user_id WHERE m.org_id=? ORDER BY m.joined_at",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;

    let mut members = Vec::new();
    while let Some(r) = rows.next().await? {
        members.push(row_to_json(&r)?);
    }
    Ok(members)
}

pub async fn add_member(
    db: &Connection,
    org_id: i64,
    actor_role: &str,
    invited_by: i64,
    is_super_admin: bool,
    email: &str,
    display_name: &str,
    role: &str,
    password: Option<&str>,
    create_hr_employee: bool,
    department: Option<&str>,
    employee_role: Option<&str>,
    salary: Option<f64>,
) -> Result<JsonValue, AppError> {
    check_role_grant(actor_role, role)?;
    validate_assignable_member_role(db, org_id, role).await?;
    let clean_email = email.trim().to_lowercase();
    let clean_name = if display_name.trim().is_empty() {
        clean_email.split('@').next().unwrap_or("User").to_string()
    } else {
        display_name.trim().to_string()
    };

    // Hash outside the write transaction, then re-read the account and permissions inside it.
    let mut rows = db
        .query(
            "SELECT id FROM users WHERE email = ? COLLATE NOCASE LIMIT 1",
            [LibsqlValue::Text(clean_email.clone())],
        )
        .await?;
    let exists = rows.next().await?.is_some();
    drop(rows);
    let password_hash = if exists {
        None
    } else {
        let raw_password = password
            .filter(|p| !p.trim().is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                let mut bytes = [0u8; 16];
                rand::thread_rng().fill(&mut bytes);
                base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, bytes)
            });
        static HASH_SLOTS: std::sync::OnceLock<std::sync::Arc<tokio::sync::Semaphore>> =
            std::sync::OnceLock::new();
        let permit = HASH_SLOTS
            .get_or_init(|| std::sync::Arc::new(tokio::sync::Semaphore::new(4)))
            .clone()
            .acquire_owned()
            .await
            .map_err(|e| AppError::Internal(format!("Password hashing unavailable: {e}")))?;
        Some(
            tokio::task::spawn_blocking(move || {
                let _permit = permit;
                bcrypt::hash(raw_password, bcrypt::DEFAULT_COST)
            })
            .await
            .map_err(|e| AppError::Internal(format!("Password hashing task failed: {e}")))?
            .map_err(|e| AppError::Internal(format!("Failed to hash password: {e}")))?,
        )
    };
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let live_role = current_manager_role(&tx, org_id, invited_by, is_super_admin).await?;
    check_role_grant(&live_role, role)?;
    // Revalidate workspace eligibility inside the write transaction (covers both existing and new accounts).
    validate_assignable_member_role(&tx, org_id, role).await?;
    let mut rows = tx
        .query(
            "SELECT id FROM users WHERE email = ? COLLATE NOCASE LIMIT 1",
            [LibsqlValue::Text(clean_email.clone())],
        )
        .await?;
    let existing = rows.next().await?.map(|r| r.get::<i64>(0)).transpose()?;
    drop(rows);
    let user_id = if let Some(uid) = existing {
        let target = check_member_change(&tx, org_id, &live_role, uid, Some(role), false).await?;
        if target.is_some() {
            tx.execute(
                "UPDATE org_members SET role = ? WHERE org_id = ? AND user_id = ?",
                [
                    LibsqlValue::Text(role.to_string()),
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(uid),
                ],
            )
            .await?;
        } else {
            crate::entitlements::enforce_quota(
                &tx,
                org_id,
                crate::entitlements::QuotaResource::Users,
            )
            .await?;
            tx.execute(
                "INSERT INTO org_members (org_id, user_id, role, invited_by) VALUES (?, ?, ?, ?)",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(uid),
                    LibsqlValue::Text(role.to_string()),
                    LibsqlValue::Integer(invited_by),
                ],
            )
            .await?;
        }
        uid
    } else {
        let hash = password_hash.ok_or_else(|| {
            AppError::Conflict("Account changed while adding the member. Try again.".into())
        })?;
        let base: String = clean_email
            .split('@')
            .next()
            .unwrap_or("user")
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        let base = if base.is_empty() { "user" } else { &base };
        let mut username = base.to_string();
        let mut suffix = 1;
        loop {
            let mut rows = tx
                .query(
                    "SELECT id FROM users WHERE username = ? COLLATE NOCASE LIMIT 1",
                    [LibsqlValue::Text(username.clone())],
                )
                .await?;
            let exists = rows.next().await?.is_some();
            drop(rows);
            if !exists {
                break;
            }
            suffix += 1;
            username = format!("{base}{suffix}");
        }
        tx.execute("INSERT INTO users (username, email, display_name, password_hash, status) VALUES (?, ?, ?, ?, 'active')", [LibsqlValue::Text(username), LibsqlValue::Text(clean_email.clone()), LibsqlValue::Text(clean_name.clone()), LibsqlValue::Text(hash)]).await?;
        let uid = tx.last_insert_rowid();
        tx.execute(
            "INSERT INTO org_members (org_id, user_id, role, invited_by) VALUES (?, ?, ?, ?)",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(uid),
                LibsqlValue::Text(role.to_string()),
                LibsqlValue::Integer(invited_by),
            ],
        )
        .await?;
        uid
    };
    if create_hr_employee {
        let mut rows = tx.query("SELECT id FROM employees WHERE org_id = ? AND (email = ? COLLATE NOCASE OR name = ? COLLATE NOCASE) LIMIT 1", [LibsqlValue::Integer(org_id), LibsqlValue::Text(clean_email.clone()), LibsqlValue::Text(clean_name.clone())]).await?;
        let exists = rows.next().await?.is_some();
        drop(rows);
        if !exists {
            tx.execute("INSERT INTO employees (org_id, name, email, role, department, salary, status) VALUES (?, ?, ?, ?, ?, ?, 'Active')", [LibsqlValue::Integer(org_id), LibsqlValue::Text(clean_name.clone()), LibsqlValue::Text(clean_email.clone()), LibsqlValue::Text(employee_role.unwrap_or(role).to_string()), LibsqlValue::Text(department.unwrap_or("").to_string()), LibsqlValue::Real(salary.unwrap_or(0.0))]).await?;
        }
    }
    crate::db::events::emit_event(
        &tx,
        org_id,
        "org.member_added",
        "users",
        user_id,
        Some(&json!({ "role": role })),
        Some(invited_by),
    )
    .await?;
    tx.commit().await?;

    Ok(json!({
        "user_id": user_id,
        "email": clean_email,
        "display_name": clean_name,
        "role": role
    }))
}

pub async fn set_member_role(
    db: &Connection,
    org_id: i64,
    actor_id: i64,
    is_super_admin: bool,
    user_id: i64,
    new_role: &str,
) -> Result<JsonValue, AppError> {
    set_member_role_with_audit(
        db,
        org_id,
        actor_id,
        is_super_admin,
        user_id,
        new_role,
        None,
    )
    .await
}

pub async fn set_member_role_with_audit(
    db: &Connection,
    org_id: i64,
    actor_id: i64,
    is_super_admin: bool,
    user_id: i64,
    new_role: &str,
    audit_ctx: Option<&crate::audit::AuditContext>,
) -> Result<JsonValue, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let actor_role = current_manager_role(&tx, org_id, actor_id, is_super_admin).await?;
    let prev_role = match check_member_change(
        &tx,
        org_id,
        &actor_role,
        user_id,
        Some(new_role),
        false,
    )
    .await?
    {
        Some(r) => r,
        None => return Err(AppError::NotFound),
    };
    tx.execute(
        "UPDATE org_members SET role = ? WHERE org_id = ? AND user_id = ?",
        [
            LibsqlValue::Text(new_role.to_string()),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(user_id),
        ],
    )
    .await?;
    if let Some(actx) = audit_ctx {
        let diff = crate::audit::diff_json_fields(
            Some(&json!({ "role": prev_role })),
            Some(&json!({ "role": new_role })),
            &[("role", "internal")],
            &[],
        );
        let ev = crate::audit::AuditEvent::from_context(
            actx,
            "org.role_changed",
            crate::audit::AuditCategory::Organization,
            "users",
            Some(user_id),
        )
        .with_changes(diff)
        .with_metadata(json!({ "role": new_role }));
        crate::audit::persist_audit_event(&tx, &ev).await?;
    } else {
        crate::db::events::emit_event(
            &tx,
            org_id,
            "org.role_changed",
            "users",
            user_id,
            Some(&json!({ "role": new_role })),
            Some(actor_id),
        )
        .await?;
    }
    tx.commit().await?;

    Ok(json!({ "status": "ok", "role": new_role }))
}

pub async fn reset_member_password(
    db: &Connection,
    org_id: i64,
    actor_role: &str,
    user_id: i64,
    new_password: Option<&str>,
    is_super_admin: bool,
) -> Result<JsonValue, AppError> {
    let target = check_member_change(db, org_id, actor_role, user_id, None, false).await?;
    if target.is_none() {
        return Err(AppError::NotFound);
    }

    if !is_super_admin {
        let mut elsewhere = db
            .query(
                "SELECT COUNT(*) FROM org_members WHERE user_id = ? AND org_id != ?",
                [LibsqlValue::Integer(user_id), LibsqlValue::Integer(org_id)],
            )
            .await?;
        let count = if let Some(r) = elsewhere.next().await? {
            r.get_value(0)?.as_integer().copied().unwrap_or(0)
        } else {
            0
        };
        if count > 0 {
            return Err(AppError::CustomForbidden(
                "This account belongs to other organizations. Ask the user to reset their own password.".to_string(),
            ));
        }
    }

    let password_str = match new_password {
        Some(p) if !p.trim().is_empty() => p.to_string(),
        _ => {
            let mut bytes = [0u8; 16];
            rand::thread_rng().fill(&mut bytes);
            base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, bytes)
        }
    };

    let hash = bcrypt::hash(&password_str, bcrypt::DEFAULT_COST)
        .map_err(|e| AppError::Internal(format!("Failed to hash password: {}", e)))?;

    let mut uow = UnitOfWork::new(db, org_id);
    uow.add(
        "UPDATE users SET password_hash = ?, token_version = token_version + 1, updated_at = datetime('now') WHERE id = ?",
        vec![LibsqlValue::Text(hash), LibsqlValue::Integer(user_id)],
    );
    uow.add(
        "UPDATE auth_sessions SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL",
        vec![LibsqlValue::Integer(user_id)],
    );
    uow.event("org.password_reset", "users", user_id, json!({}));
    uow.commit().await?;

    Ok(json!({
        "user_id": user_id,
        "new_password": password_str
    }))
}

pub async fn remove_member(
    db: &Connection,
    org_id: i64,
    actor_id: i64,
    is_super_admin: bool,
    user_id: i64,
) -> Result<(), AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let actor_role = current_manager_role(&tx, org_id, actor_id, is_super_admin).await?;
    if check_member_change(&tx, org_id, &actor_role, user_id, None, true)
        .await?
        .is_none()
    {
        return Err(AppError::NotFound);
    }
    tx.execute(
        "DELETE FROM org_members WHERE org_id = ? AND user_id = ?",
        [LibsqlValue::Integer(org_id), LibsqlValue::Integer(user_id)],
    )
    .await?;
    tx.execute(
        "UPDATE api_keys SET revoked_at = datetime('now') WHERE org_id = ? AND created_by_user_id = ? AND revoked_at IS NULL",
        [LibsqlValue::Integer(org_id), LibsqlValue::Integer(user_id)],
    ).await?;
    crate::db::events::emit_event(
        &tx,
        org_id,
        "org.member_removed",
        "users",
        user_id,
        Some(&json!({})),
        Some(actor_id),
    )
    .await?;
    tx.commit().await?;

    Ok(())
}

#[derive(Debug, Clone)]
pub struct OrgInput {
    pub name: String,
    pub business_type: String,
    pub enabled_modules: Option<Vec<String>>,
    pub timezone: Option<String>,
    pub tagline: String,
    pub industry: String,
    pub address: String,
    pub phone: String,
    pub email: String,
    pub website: String,
    pub tax_id: String,
    pub registration_number: String,
    pub founded_year: String,
    pub company_size: String,
    pub logo_url: String,
    pub stamp_url: String,
    pub signature_url: String,
    pub bank_details: String,
    pub currency: String,
    pub letterhead_url: String,
    pub name_arabic: String,
    pub brand_color: String,
    pub default_pdf_template: String,
    pub quote_number_prefix: String,
    pub invoice_number_prefix: String,
    pub next_quote_number: Option<i64>,
    pub next_invoice_number: Option<i64>,
    pub default_payment_terms: Option<String>,
    pub default_due_days: Option<i64>,
    pub fiscal_year_start_month: i64,
    pub meta_json: Option<JsonValue>,
    pub account_sales_tax_enabled: Option<bool>,
    pub account_sales_prices_include_tax: Option<bool>,
    pub account_sales_tax_rate: Option<f64>,
    pub account_sales_tax_label: Option<String>,
    pub credit_limit_policy: Option<String>,
    pub account_sale_prefix: Option<String>,
    pub account_receipt_prefix: Option<String>,
    pub account_return_prefix: Option<String>,
}

pub async fn create_organization(
    db: &Connection,
    user_id: i64,
    input: &OrgInput,
) -> Result<JsonValue, AppError> {
    let next_quote_number = input.next_quote_number.unwrap_or(1);
    let next_invoice_number = input.next_invoice_number.unwrap_or(1);
    if next_quote_number < 1 || next_invoice_number < 1 {
        return Err(AppError::UnprocessableEntity(
            "Document sequence numbers must be at least 1".to_string(),
        ));
    }
    let slug = slugify(&input.name);
    let resolved = resolve_preset(
        &input.business_type,
        DEFAULT_PLAN_ID,
        input.enabled_modules.as_deref(),
        input.default_due_days,
        input.default_payment_terms.as_deref(),
        input.meta_json.as_ref(),
    )?;

    let org_id: i64 = {
        let mut rng = rand::thread_rng();
        rng.gen_range(1..=(1i64 << 52))
    };
    let timezone = input.timezone.as_deref().unwrap_or("UTC");

    db.execute(
        "INSERT INTO orgs (id, slug, name, tagline, industry, address, phone, email, website, \
         tax_id, registration_number, founded_year, company_size, logo_url, stamp_url, signature_url, bank_details, currency, \
         letterhead_url, name_arabic, brand_color, default_pdf_template, quote_number_prefix, invoice_number_prefix, \
         next_quote_number, next_invoice_number, default_payment_terms, default_due_days, fiscal_year_start_month, created_by_user_id, \
         business_type, plan_id, meta_json, timezone) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(slug),
            LibsqlValue::Text(input.name.clone()),
            LibsqlValue::Text(input.tagline.clone()),
            LibsqlValue::Text(input.industry.clone()),
            LibsqlValue::Text(input.address.clone()),
            LibsqlValue::Text(input.phone.clone()),
            LibsqlValue::Text(input.email.clone()),
            LibsqlValue::Text(input.website.clone()),
            LibsqlValue::Text(input.tax_id.clone()),
            LibsqlValue::Text(input.registration_number.clone()),
            LibsqlValue::Text(input.founded_year.clone()),
            LibsqlValue::Text(input.company_size.clone()),
            LibsqlValue::Text(input.logo_url.clone()),
            LibsqlValue::Text(input.stamp_url.clone()),
            LibsqlValue::Text(input.signature_url.clone()),
            LibsqlValue::Text(input.bank_details.clone()),
            LibsqlValue::Text(input.currency.clone()),
            LibsqlValue::Text(input.letterhead_url.clone()),
            LibsqlValue::Text(input.name_arabic.clone()),
            LibsqlValue::Text(input.brand_color.clone()),
            LibsqlValue::Text(input.default_pdf_template.clone()),
            LibsqlValue::Text(input.quote_number_prefix.clone()),
            LibsqlValue::Text(input.invoice_number_prefix.clone()),
            LibsqlValue::Integer(next_quote_number),
            LibsqlValue::Integer(next_invoice_number),
            LibsqlValue::Text(resolved.payment_terms),
            LibsqlValue::Integer(resolved.due_days),
            LibsqlValue::Integer(input.fiscal_year_start_month),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Text(resolved.business_type.clone()),
            LibsqlValue::Text(DEFAULT_PLAN_ID.to_string()),
            LibsqlValue::Text(serde_json::to_string(&resolved.meta_json).unwrap_or_else(|_| "{}".to_string())),
            LibsqlValue::Text(timezone.to_string()),
        ],
    )
    .await?;

    let mut uow = UnitOfWork::new(db, org_id);
    uow.add(
        "INSERT INTO org_members (org_id, user_id, role, invited_by) VALUES (?, ?, 'owner', ?)",
        vec![
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(user_id),
            LibsqlValue::Integer(user_id),
        ],
    );
    uow.add(
        "UPDATE users SET default_org_id = ? WHERE id = ? AND default_org_id IS NULL",
        vec![LibsqlValue::Integer(org_id), LibsqlValue::Integer(user_id)],
    );
    for m in CURRENT_MODULE_IDS {
        let enabled = if resolved.modules.contains(m) { 1 } else { 0 };
        uow.add(
            "INSERT INTO org_modules (org_id, module_id, enabled) VALUES (?, ?, ?) \
             ON CONFLICT(org_id, module_id) DO UPDATE SET enabled = excluded.enabled",
            vec![
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(m.to_string()),
                LibsqlValue::Integer(enabled),
            ],
        );
    }
    uow.event(
        "org.created",
        "orgs",
        org_id,
        json!({ "business_type": resolved.business_type }),
    );
    uow.commit().await?;

    find_by_id(db, org_id).await?.ok_or(AppError::NotFound)
}

pub async fn update_organization(
    db: &Connection,
    org_id: i64,
    input: &OrgInput,
) -> Result<JsonValue, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let db = &tx;
    let current = find_by_id(db, org_id).await?.ok_or(AppError::NotFound)?;
    let next_number = |field: &str, requested: Option<i64>| -> Result<i64, AppError> {
        let next = current
            .get(field)
            .and_then(JsonValue::as_i64)
            .ok_or_else(|| AppError::Internal(format!("Organization is missing {field}")))?;
        let requested = requested.unwrap_or(next);
        if requested < 1 {
            return Err(AppError::UnprocessableEntity(format!(
                "{field} must be at least 1"
            )));
        }
        if requested < next {
            return Err(AppError::Conflict(format!(
                "{field} cannot be lower than {next}; refresh the organization settings"
            )));
        }
        Ok(requested)
    };
    let next_quote_number = next_number("next_quote_number", input.next_quote_number)?;
    let next_invoice_number = next_number("next_invoice_number", input.next_invoice_number)?;
    let old_currency = current
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if old_currency != input.currency {
        let mut entries_rows = db
            .query(
                "SELECT 1 FROM account_entries WHERE org_id = ? LIMIT 1",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        let has_entries = entries_rows.next().await?.is_some();

        let mut items_rows = db
            .query(
                "SELECT 1 FROM items WHERE org_id = ? LIMIT 1",
                [LibsqlValue::Integer(org_id)],
            )
            .await?;
        let has_items = items_rows.next().await?.is_some();

        if has_entries || has_items {
            return Err(AppError::Conflict(
                "The currency cannot be changed once the organization has customer account entries or price-book items".to_string(),
            ));
        }
    }

    let meta_json_str = input
        .meta_json
        .as_ref()
        .map(|m| serde_json::to_string(m).unwrap_or_else(|_| "{}".to_string()))
        .or_else(|| current.get("meta_json").map(|v| v.to_string()))
        .unwrap_or_else(|| "{}".to_string());

    let mut uow = UnitOfWork::new(db, org_id);
    uow.add(
        "UPDATE orgs SET name=?, tagline=?, industry=?, address=?, phone=?, email=?, website=?, \
         tax_id=?, registration_number=?, founded_year=?, company_size=?, logo_url=?, stamp_url=?, signature_url=?, bank_details=?, currency=?, \
         letterhead_url=?, name_arabic=?, brand_color=?, default_pdf_template=?, quote_number_prefix=?, invoice_number_prefix=?, \
         next_quote_number=?, next_invoice_number=?, default_payment_terms=?, default_due_days=?, fiscal_year_start_month=?, \
         meta_json=?, timezone=COALESCE(?, timezone), updated_at=datetime('now') WHERE id = ?",
        vec![
            LibsqlValue::Text(input.name.clone()),
            LibsqlValue::Text(input.tagline.clone()),
            LibsqlValue::Text(input.industry.clone()),
            LibsqlValue::Text(input.address.clone()),
            LibsqlValue::Text(input.phone.clone()),
            LibsqlValue::Text(input.email.clone()),
            LibsqlValue::Text(input.website.clone()),
            LibsqlValue::Text(input.tax_id.clone()),
            LibsqlValue::Text(input.registration_number.clone()),
            LibsqlValue::Text(input.founded_year.clone()),
            LibsqlValue::Text(input.company_size.clone()),
            LibsqlValue::Text(input.logo_url.clone()),
            LibsqlValue::Text(input.stamp_url.clone()),
            LibsqlValue::Text(input.signature_url.clone()),
            LibsqlValue::Text(input.bank_details.clone()),
            LibsqlValue::Text(input.currency.clone()),
            LibsqlValue::Text(input.letterhead_url.clone()),
            LibsqlValue::Text(input.name_arabic.clone()),
            LibsqlValue::Text(input.brand_color.clone()),
            LibsqlValue::Text(input.default_pdf_template.clone()),
            LibsqlValue::Text(input.quote_number_prefix.clone()),
            LibsqlValue::Text(input.invoice_number_prefix.clone()),
            LibsqlValue::Integer(next_quote_number),
            LibsqlValue::Integer(next_invoice_number),
            LibsqlValue::Text(input.default_payment_terms.clone().unwrap_or_default()),
            LibsqlValue::Integer(input.default_due_days.unwrap_or(30)),
            LibsqlValue::Integer(input.fiscal_year_start_month),
            LibsqlValue::Text(meta_json_str),
            input
                .timezone
                .as_ref()
                .map(|tz| LibsqlValue::Text(tz.clone()))
                .unwrap_or(LibsqlValue::Null),
            LibsqlValue::Integer(org_id),
        ],
    );

    if let Some(enabled) = input.account_sales_tax_enabled {
        uow.add(
            "UPDATE orgs SET account_sales_tax_enabled = ? WHERE id = ?",
            vec![
                LibsqlValue::Integer(if enabled { 1 } else { 0 }),
                LibsqlValue::Integer(org_id),
            ],
        );
    }
    if let Some(inc_tax) = input.account_sales_prices_include_tax {
        uow.add(
            "UPDATE orgs SET account_sales_prices_include_tax = ? WHERE id = ?",
            vec![
                LibsqlValue::Integer(if inc_tax { 1 } else { 0 }),
                LibsqlValue::Integer(org_id),
            ],
        );
    }
    if let Some(ref label) = input.account_sales_tax_label {
        uow.add(
            "UPDATE orgs SET account_sales_tax_label = ? WHERE id = ?",
            vec![
                LibsqlValue::Text(label.clone()),
                LibsqlValue::Integer(org_id),
            ],
        );
    }
    if let Some(rate) = input.account_sales_tax_rate {
        uow.add(
            "UPDATE orgs SET account_sales_tax_rate = ? WHERE id = ?",
            vec![LibsqlValue::Real(rate), LibsqlValue::Integer(org_id)],
        );
    }
    if let Some(ref policy) = input.credit_limit_policy {
        uow.add(
            "UPDATE orgs SET credit_limit_policy = ? WHERE id = ?",
            vec![
                LibsqlValue::Text(policy.clone()),
                LibsqlValue::Integer(org_id),
            ],
        );
    }
    if let Some(ref pref) = input.account_sale_prefix {
        uow.add(
            "UPDATE orgs SET account_sale_prefix = ? WHERE id = ?",
            vec![
                LibsqlValue::Text(pref.clone()),
                LibsqlValue::Integer(org_id),
            ],
        );
    }
    if let Some(ref pref) = input.account_receipt_prefix {
        uow.add(
            "UPDATE orgs SET account_receipt_prefix = ? WHERE id = ?",
            vec![
                LibsqlValue::Text(pref.clone()),
                LibsqlValue::Integer(org_id),
            ],
        );
    }
    if let Some(ref pref) = input.account_return_prefix {
        uow.add(
            "UPDATE orgs SET account_return_prefix = ? WHERE id = ?",
            vec![
                LibsqlValue::Text(pref.clone()),
                LibsqlValue::Integer(org_id),
            ],
        );
    }

    uow.event("org.settings_changed", "orgs", org_id, json!({}));
    uow.commit_in_transaction().await?;
    let result = find_by_id(db, org_id).await?.ok_or(AppError::NotFound)?;
    tx.commit().await?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subcontractor_preset_enables_milestone_billing_and_seal_stamping() {
        let resolved = resolve_preset("subcontractor", "free", None, None, None, None).unwrap();
        assert_eq!(
            resolved.meta_json["features"]["milestone_billing"],
            json!(true)
        );
        assert_eq!(resolved.meta_json["features"]["seal_stamping"], json!(true));
    }
}
