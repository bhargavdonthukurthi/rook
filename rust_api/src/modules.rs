//! Canonical module registry, dependency graph, and business-type presets.
//! Shared across `db::organizations`, `auth`, `capabilities`, and `migrations`.

pub const CANONICAL_MODULE_IDS: [&str; 19] = [
    "dashboard",
    "projects",
    "clients",
    "quotes",
    "invoices",
    "payments",
    "price_book",
    "customer_accounts",
    "sales",
    "inventory",
    "goods_ledger",
    "suppliers",
    "employees",
    "timesheets",
    "payroll",
    "letters",
    "payment_applications",
    "doc_stamper",
    "team",
];

pub const BASE_MODULE_IDS: [&str; 1] = ["team"];
pub const KNOWN_FEATURE_FLAGS: [&str; 2] = ["milestone_billing", "seal_stamping"];

/// Maps legacy module IDs (e.g. `"payment-applications"`) to their canonical snake_case ID.
pub fn normalize_module_id(module_id: &str) -> &str {
    match module_id {
        "payment-applications" => "payment_applications",
        other => other,
    }
}

/// Direct prerequisites for enabling a module.
pub fn module_dependencies(module_id: &str) -> &'static [&'static str] {
    match normalize_module_id(module_id) {
        "inventory" => &["price_book"],
        "customer_accounts" => &["clients"],
        "goods_ledger" => &["clients"],
        "sales" => &["customer_accounts"],
        "timesheets" => &["employees"],
        "payroll" => &["employees"],
        "payment_applications" => &["projects", "invoices"],
        _ => &[],
    }
}

pub const SUBCONTRACTOR_PRESET_MODULES: [&str; 9] = [
    "dashboard",
    "projects",
    "clients",
    "quotes",
    "invoices",
    "payments",
    "payment_applications",
    "doc_stamper",
    "team",
];

pub const AGENCY_PRESET_MODULES: [&str; 8] = [
    "dashboard",
    "projects",
    "clients",
    "quotes",
    "invoices",
    "payments",
    "team",
    "employees",
];

pub const PROFESSIONAL_PRESET_MODULES: [&str; 8] = [
    "dashboard",
    "clients",
    "quotes",
    "invoices",
    "payments",
    "letters",
    "doc_stamper",
    "team",
];

pub const RETAIL_PRESET_MODULES: [&str; 9] = [
    "dashboard",
    "clients",
    "invoices",
    "payments",
    "team",
    "price_book",
    "customer_accounts",
    "sales",
    "suppliers",
];

/// Returns true when `module_id` and all of its transitive dependencies are enabled.
pub fn has_module_with_dependencies(enabled_modules: &[String], module_id: &str) -> bool {
    let mut stack = vec![normalize_module_id(module_id)];
    let mut visited = Vec::new();
    while let Some(current) = stack.pop() {
        if visited.contains(&current) {
            continue;
        }
        visited.push(current);
        let is_enabled = BASE_MODULE_IDS.contains(&current)
            || enabled_modules
                .iter()
                .any(|m| normalize_module_id(m.as_str()) == current);
        if !is_enabled {
            return false;
        }
        for dep in module_dependencies(current) {
            stack.push(normalize_module_id(dep));
        }
    }
    true
}

/// Counter workflows that qualify a workspace for the `cashier` role.
/// Clients-only, price-book-only, and inventory-only workspaces do NOT qualify.
pub const CASHIER_QUALIFYING_MODULES: [&str; 3] = ["sales", "customer_accounts", "goods_ledger"];

/// Returns true when the workspace has at least one dependency-valid counter workflow enabled.
pub fn supports_cashier_role(enabled_modules: &[String]) -> bool {
    CASHIER_QUALIFYING_MODULES
        .iter()
        .any(|m| has_module_with_dependencies(enabled_modules, m))
}

/// Canonical default modules for a business type preset.
pub fn preset_modules(business_type: &str) -> &'static [&'static str] {
    match business_type {
        "subcontractor" => &SUBCONTRACTOR_PRESET_MODULES,
        "agency" => &AGENCY_PRESET_MODULES,
        "professional" => &PROFESSIONAL_PRESET_MODULES,
        "retail" => &RETAIL_PRESET_MODULES,
        _ => &CANONICAL_MODULE_IDS,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mods(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn cashier_role_requires_dependency_valid_counter_workflow() {
        assert!(!supports_cashier_role(&mods(&SUBCONTRACTOR_PRESET_MODULES)));
        assert!(!supports_cashier_role(&mods(&AGENCY_PRESET_MODULES)));
        assert!(!supports_cashier_role(&mods(&PROFESSIONAL_PRESET_MODULES)));
        assert!(!supports_cashier_role(&mods(&["clients"])));
        assert!(!supports_cashier_role(&mods(&["price_book", "inventory"])));
        assert!(!supports_cashier_role(&mods(&["sales"])));
        assert!(!supports_cashier_role(&mods(&[
            "sales",
            "customer_accounts"
        ])));
        assert!(supports_cashier_role(&mods(&[
            "customer_accounts",
            "clients"
        ])));
        assert!(supports_cashier_role(&mods(&["goods_ledger", "clients"])));
        assert!(supports_cashier_role(&mods(&RETAIL_PRESET_MODULES)));
    }
}
