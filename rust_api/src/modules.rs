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
