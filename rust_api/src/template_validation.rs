//! Structure check for a saved document template canvas (the frontend's layoutSchemaV2), run on create and update.
//!
//! A port of `backend/app/template_validation.py`, problem string for problem string. Lenient on purpose: unknown keys are always
//! allowed and only the fields listed here are type-checked. Keep `SCHEMA_KINDS` / `BLOCK_TYPES` in step with the Python lists (and
//! with `frontend/src/features/documents/templates/types/template-schema.ts`).

use serde_json::Value;

use crate::pyjson::char_len;

pub const SCHEMA_KINDS: [&str; 9] = [
    "quote",
    "tax_invoice",
    "ipc_payment_app",
    "purchase_order",
    "delivery_note",
    "subcontract_agreement",
    "completion_certificate",
    "offer_letter",
    "noc_letter",
];

pub const BLOCK_TYPES: [&str; 16] = [
    "company_header",
    "document_title",
    "party_card",
    "key_value_grid",
    "rich_text_section",
    "dynamic_table",
    "waterfall_totals",
    "signature_matrix",
    "bank_details",
    "payment_terms",
    "text",
    "image",
    "divider",
    "spacer",
    "page_break",
    "custom_table",
];

pub const PAGE_SIZES: [&str; 2] = ["A4", "LETTER"];
const URL_KEYS: [&str; 3] = ["url", "backgroundStationeryUrl", "backgroundWatermarkUrl"]; // plus any key ending in "Url"

pub const MAX_ROWS: usize = 200;
pub const MAX_COLUMNS: usize = 6;
pub const MAX_DEPTH: usize = 12; // nesting of objects/lists, the schema itself being level 1
pub const MAX_HTML_CHARS: usize = 20000; // `contentHtml`
pub const MAX_STRING_CHARS: usize = 2000; // every other string
pub const MAX_DATA_URL_CHARS: usize = 20 * 1024;
pub const MAX_PROBLEMS: usize = 10;

#[derive(Default)]
struct Problems {
    items: Vec<String>,
}

impl Problems {
    fn full(&self) -> bool {
        self.items.len() >= MAX_PROBLEMS
    }

    fn add(&mut self, message: String) {
        if !self.full() {
            self.items.push(message);
        }
    }
}

fn number_between(value: &Value, low: f64, high: f64) -> bool {
    // serde_json's Number is never a bool, like Python's `_is_number`.
    match value.as_f64() {
        Some(amount) => amount >= low && amount <= high,
        None => false,
    }
}

fn depth(value: &Value) -> usize {
    let mut deepest = 0;
    let mut stack: Vec<(&Value, usize)> = vec![(value, 1)];
    while let Some((node, level)) = stack.pop() {
        match node {
            Value::Object(map) => {
                deepest = deepest.max(level);
                if deepest > MAX_DEPTH {
                    return deepest;
                }
                for child in map.values() {
                    stack.push((child, level + 1));
                }
            }
            Value::Array(items) => {
                deepest = deepest.max(level);
                if deepest > MAX_DEPTH {
                    return deepest;
                }
                for child in items {
                    stack.push((child, level + 1));
                }
            }
            _ => {}
        }
    }
    deepest
}

// `^data:image/[a-z0-9.+\-]+[;,]` on the lower-cased probe.
fn is_data_image(probe: &str) -> bool {
    let rest = match probe.strip_prefix("data:image/") {
        Some(rest) => rest,
        None => return false,
    };
    let mut count = 0;
    let mut next: Option<char> = None;
    for c in rest.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '+' || c == '-' {
            count += 1;
        } else {
            next = Some(c);
            break;
        }
    }
    count >= 1 && (next == Some(';') || next == Some(','))
}

// `^([a-z][a-z0-9+.\-]*):` on the lower-cased probe: the scheme, if there is one.
fn scheme_of(probe: &str) -> Option<&str> {
    let mut end = 0;
    let mut first = true;
    for (index, c) in probe.char_indices() {
        let allowed = if first {
            c.is_ascii_lowercase()
        } else {
            c.is_ascii_lowercase() || c.is_ascii_digit() || c == '+' || c == '.' || c == '-'
        };
        if allowed {
            first = false;
            end = index + c.len_utf8();
            continue;
        }
        if c == ':' && !first {
            return Some(&probe[..end]);
        }
        return None;
    }
    None
}

fn url_problem(text: &str) -> Option<String> {
    let value = text.trim();
    if value.is_empty() {
        return None;
    }
    // Browsers ignore tabs and newlines inside a scheme.
    let probe: String = value
        .chars()
        .filter(|c| *c > ' ')
        .collect::<String>()
        .to_lowercase();
    if probe.starts_with("data:") {
        if !is_data_image(&probe) {
            return Some("is a data: link that is not an image".to_string());
        }
        if char_len(value) > MAX_DATA_URL_CHARS {
            return Some(format!(
                "is an embedded image larger than {} KB",
                MAX_DATA_URL_CHARS / 1024
            ));
        }
        return None;
    }
    if let Some(scheme) = scheme_of(&probe) {
        if scheme != "http" && scheme != "https" {
            return Some("must be an http(s) link or a relative path".to_string());
        }
    }
    if char_len(value) > MAX_STRING_CHARS {
        return Some(format!("is longer than {} characters", MAX_STRING_CHARS));
    }
    None
}

fn is_url_key(key: &str) -> bool {
    URL_KEYS.contains(&key) || key.ends_with("Url")
}

fn walk_strings(value: &Value, path: &str, key: Option<&str>, problems: &mut Problems) {
    if problems.full() {
        return;
    }
    match value {
        Value::Object(map) => {
            for (child_key, child) in map {
                let child_path = if path.is_empty() {
                    child_key.clone()
                } else {
                    format!("{}.{}", path, child_key)
                };
                walk_strings(child, &child_path, Some(child_key.as_str()), problems);
            }
        }
        Value::Array(items) => {
            for (index, child) in items.iter().enumerate() {
                let child_path = format!("{}[{}]", path, index);
                walk_strings(child, &child_path, key, problems);
            }
        }
        Value::String(text) => {
            if let Some(k) = key {
                if is_url_key(k) {
                    if let Some(issue) = url_problem(text) {
                        problems.add(format!("{} {}", path, issue));
                    }
                    return;
                }
            }
            let limit = if key == Some("contentHtml") {
                MAX_HTML_CHARS
            } else {
                MAX_STRING_CHARS
            };
            if char_len(text) > limit {
                problems.add(format!("{} is longer than {} characters", path, limit));
            }
        }
        other => {
            if let Some(k) = key {
                if is_url_key(k) && !other.is_null() {
                    problems.add(format!("{} must be text", path));
                }
            }
        }
    }
}

fn check_page_config(page: &Value, problems: &mut Problems) {
    let page = match page.as_object() {
        Some(page) => page,
        None => {
            problems.add("pageConfig must be an object".to_string());
            return;
        }
    };
    let size_ok = match page.get("size") {
        None | Some(Value::Null) => true,
        Some(Value::String(size)) => PAGE_SIZES.contains(&size.as_str()),
        Some(_) => false,
    };
    if !size_ok {
        problems.add(format!(
            "pageConfig.size must be one of {}",
            PAGE_SIZES.join(", ")
        ));
    }
    if let Some(flag) = page.get("isPreprintedLetterhead") {
        if !flag.is_boolean() {
            problems.add("pageConfig.isPreprintedLetterhead must be true or false".to_string());
        }
    }
    if let Some(watermark) = page.get("watermark") {
        if !watermark.is_null() && !watermark.is_object() {
            problems.add("pageConfig.watermark must be an object".to_string());
        }
    }
    if let Some(margins) = page.get("marginsMm") {
        if !margins.is_null() {
            match margins.as_object() {
                None => problems.add("pageConfig.marginsMm must be an object".to_string()),
                Some(sides) => {
                    for (side, amount) in sides {
                        if !number_between(amount, 0.0, 50.0) {
                            problems.add(format!(
                                "pageConfig.marginsMm.{} must be a number from 0 to 50",
                                side
                            ));
                        }
                    }
                }
            }
        }
    }
}

fn check_rows(rows: &Value, problems: &mut Problems) {
    let rows = match rows.as_array() {
        Some(rows) => rows,
        None => {
            problems.add("rows must be a list".to_string());
            return;
        }
    };
    if rows.len() > MAX_ROWS {
        problems.add(format!(
            "rows can hold at most {} rows (got {})",
            MAX_ROWS,
            rows.len()
        ));
    }
    for (r, row) in rows.iter().take(MAX_ROWS).enumerate() {
        if problems.full() {
            return;
        }
        let place = format!("rows[{}]", r);
        let row = match row.as_object() {
            Some(row) => row,
            None => {
                problems.add(format!("{} must be an object", place));
                continue;
            }
        };
        for flag in ["visible", "pageBreakBefore"] {
            if let Some(value) = row.get(flag) {
                if !value.is_boolean() {
                    problems.add(format!("{}.{} must be true or false", place, flag));
                }
            }
        }
        let columns = match row.get("columns").and_then(|c| c.as_array()) {
            Some(columns) if (1..=MAX_COLUMNS).contains(&columns.len()) => columns,
            _ => {
                problems.add(format!(
                    "{}.columns must be a list of 1 to {} columns",
                    place, MAX_COLUMNS
                ));
                continue;
            }
        };
        for (c, column) in columns.iter().enumerate() {
            let spot = format!("{}.columns[{}]", place, c);
            let column = match column.as_object() {
                Some(column) => column,
                None => {
                    problems.add(format!("{} must be an object", spot));
                    continue;
                }
            };
            let width_ok = match column.get("widthPct") {
                Some(width) => number_between(width, 5.0, 100.0),
                None => false,
            };
            if !width_ok {
                problems.add(format!("{}.widthPct must be a number from 5 to 100", spot));
            }
            match column.get("block") {
                Some(Value::Object(block)) => {
                    let known = match block.get("type").and_then(|t| t.as_str()) {
                        Some(kind) => BLOCK_TYPES.contains(&kind),
                        None => false,
                    };
                    if !known {
                        problems.add(format!("{}.block.type is not a known block type", spot));
                    }
                }
                _ => problems.add(format!("{}.block must be an object", spot)),
            }
        }
    }
}

/// Plain-language problems (at most 10; empty means the canvas is acceptable).
pub fn validate_template_schema(schema: &Value) -> Vec<String> {
    let object = match schema.as_object() {
        Some(object) => object,
        None => return vec!["schema must be an object".to_string()],
    };
    if depth(schema) > MAX_DEPTH {
        return vec![format!(
            "schema is nested more than {} levels deep",
            MAX_DEPTH
        )];
    }
    let mut problems = Problems::default();
    // `type(version) is int and version == 2`: 2.0 and true are refused.
    let version_ok = match object.get("version") {
        Some(version) => version.as_i64() == Some(2),
        None => false,
    };
    if !version_ok {
        problems.add("version must be 2".to_string());
    }
    let kind_ok = match object.get("kind").and_then(|k| k.as_str()) {
        Some(kind) => SCHEMA_KINDS.contains(&kind),
        None => false,
    };
    if !kind_ok {
        problems.add(format!("kind must be one of {}", SCHEMA_KINDS.join(", ")));
    }
    if let Some(page) = object.get("pageConfig") {
        check_page_config(page, &mut problems);
    }
    if let Some(brand) = object.get("brandConfig") {
        if !brand.is_object() {
            problems.add("brandConfig must be an object".to_string());
        }
    }
    for key in ["signers", "fields"] {
        if let Some(value) = object.get(key) {
            if !value.is_array() {
                problems.add(format!("{} must be a list", key));
            }
        }
    }
    match object.get("rows") {
        None => problems.add("rows is required".to_string()),
        Some(rows) => check_rows(rows, &mut problems),
    }
    walk_strings(schema, "", None, &mut problems);
    problems.items
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn canvas() -> Value {
        json!({
            "version": 2, "kind": "quote", "pageConfig": {"isPreprintedLetterhead": false}, "brandConfig": {},
            "rows": [{"id": "r1", "visible": true, "columns": [
                {"id": "c1", "widthPct": 100, "block": {"id": "b1", "type": "text"}}]}]
        })
    }

    #[test]
    fn the_test_canvas_from_the_python_suite_is_accepted() {
        assert!(validate_template_schema(&canvas()).is_empty());
    }

    // Every block type the web app can put on a canvas must be accepted, or saving that template is refused. The editor added
    // `page_break` (Break to a new page) and `custom_table` after this list was written.
    #[test]
    fn every_block_type_the_editor_can_place_is_accepted() {
        for kind in [
            "company_header", "document_title", "party_card", "key_value_grid", "rich_text_section", "dynamic_table",
            "custom_table", "waterfall_totals", "signature_matrix", "bank_details", "payment_terms", "text", "image",
            "divider", "spacer", "page_break",
        ] {
            let mut schema = canvas();
            schema["rows"][0]["columns"][0]["block"]["type"] = json!(kind);
            assert!(validate_template_schema(&schema).is_empty(), "{kind} should be accepted");
        }
        let mut unknown = canvas();
        unknown["rows"][0]["columns"][0]["block"]["type"] = json!("hologram");
        assert!(!validate_template_schema(&unknown).is_empty());
    }

    #[test]
    fn a_non_object_is_refused() {
        assert_eq!(
            validate_template_schema(&json!([1])),
            vec!["schema must be an object".to_string()]
        );
    }

    #[test]
    fn version_must_be_the_integer_two() {
        for bad in [json!(2.0), json!(true), json!("2"), json!(3), Value::Null] {
            let mut schema = canvas();
            schema["version"] = bad;
            assert_eq!(validate_template_schema(&schema)[0], "version must be 2");
        }
        let mut missing = canvas();
        missing.as_object_mut().unwrap().remove("version");
        assert_eq!(validate_template_schema(&missing)[0], "version must be 2");
    }

    #[test]
    fn kind_must_be_a_known_schema_kind() {
        let mut schema = canvas();
        schema["kind"] = json!("memo");
        let problems = validate_template_schema(&schema);
        assert!(problems[0].starts_with("kind must be one of quote, tax_invoice"));
    }

    #[test]
    fn rows_are_required_and_must_be_a_list() {
        let mut schema = canvas();
        schema.as_object_mut().unwrap().remove("rows");
        assert_eq!(validate_template_schema(&schema), vec!["rows is required"]);
        schema["rows"] = json!({});
        assert_eq!(validate_template_schema(&schema), vec!["rows must be a list"]);
    }

    #[test]
    fn empty_rows_are_fine() {
        let mut schema = canvas();
        schema["rows"] = json!([]);
        assert!(validate_template_schema(&schema).is_empty());
    }

    #[test]
    fn a_row_needs_one_to_six_columns() {
        let mut schema = canvas();
        schema["rows"][0]["columns"] = json!([]);
        assert_eq!(
            validate_template_schema(&schema),
            vec!["rows[0].columns must be a list of 1 to 6 columns"]
        );
        let column = json!({"widthPct": 10, "block": {"type": "text"}});
        schema["rows"][0]["columns"] = json!([column, column, column, column, column, column, column]);
        assert_eq!(
            validate_template_schema(&schema),
            vec!["rows[0].columns must be a list of 1 to 6 columns"]
        );
        schema["rows"][0]["columns"] = json!([column, column, column, column, column, column]);
        assert!(validate_template_schema(&schema).is_empty());
    }

    #[test]
    fn width_pct_is_a_number_from_5_to_100() {
        for (width, ok) in [
            (json!(4.9), false),
            (json!(5), true),
            (json!(100), true),
            (json!(100.5), false),
            (json!("50"), false),
            (json!(true), false),
        ] {
            let mut schema = canvas();
            schema["rows"][0]["columns"][0]["widthPct"] = width;
            assert_eq!(validate_template_schema(&schema).is_empty(), ok);
        }
        let mut schema = canvas();
        schema["rows"][0]["columns"][0]
            .as_object_mut()
            .unwrap()
            .remove("widthPct");
        assert_eq!(
            validate_template_schema(&schema),
            vec!["rows[0].columns[0].widthPct must be a number from 5 to 100"]
        );
    }

    #[test]
    fn a_block_must_be_an_object_of_a_known_type() {
        let mut schema = canvas();
        schema["rows"][0]["columns"][0]["block"] = json!({"type": "hologram"});
        assert_eq!(
            validate_template_schema(&schema),
            vec!["rows[0].columns[0].block.type is not a known block type"]
        );
        schema["rows"][0]["columns"][0]["block"] = json!("text");
        assert_eq!(
            validate_template_schema(&schema),
            vec!["rows[0].columns[0].block must be an object"]
        );
    }

    #[test]
    fn row_flags_must_be_booleans() {
        let mut schema = canvas();
        schema["rows"][0]["visible"] = json!("yes");
        schema["rows"][0]["pageBreakBefore"] = json!(1);
        assert_eq!(
            validate_template_schema(&schema),
            vec![
                "rows[0].visible must be true or false",
                "rows[0].pageBreakBefore must be true or false"
            ]
        );
    }

    #[test]
    fn at_most_200_rows() {
        let mut schema = canvas();
        let row = schema["rows"][0].clone();
        schema["rows"] = Value::Array(vec![row; 201]);
        assert_eq!(
            validate_template_schema(&schema),
            vec!["rows can hold at most 200 rows (got 201)"]
        );
    }

    #[test]
    fn page_config_is_checked() {
        let mut schema = canvas();
        schema["pageConfig"] = json!({
            "size": "A3", "isPreprintedLetterhead": "no", "watermark": 5,
            "marginsMm": {"top": 51, "left": "x", "right": 10}
        });
        let problems = validate_template_schema(&schema);
        assert!(problems.contains(&"pageConfig.size must be one of A4, LETTER".to_string()));
        assert!(
            problems.contains(&"pageConfig.isPreprintedLetterhead must be true or false".to_string())
        );
        assert!(problems.contains(&"pageConfig.watermark must be an object".to_string()));
        assert!(
            problems.contains(&"pageConfig.marginsMm.top must be a number from 0 to 50".to_string())
        );
        assert!(
            problems.contains(&"pageConfig.marginsMm.left must be a number from 0 to 50".to_string())
        );
        assert!(!problems.iter().any(|p| p.contains("marginsMm.right")));
        schema["pageConfig"] = json!("A4");
        assert_eq!(
            validate_template_schema(&schema),
            vec!["pageConfig must be an object"]
        );
    }

    #[test]
    fn brand_config_signers_and_fields_have_shapes() {
        let mut schema = canvas();
        schema["brandConfig"] = json!([]);
        schema["signers"] = json!({});
        schema["fields"] = json!("x");
        assert_eq!(
            validate_template_schema(&schema),
            vec![
                "brandConfig must be an object",
                "signers must be a list",
                "fields must be a list"
            ]
        );
    }

    #[test]
    fn nesting_deeper_than_twelve_levels_is_refused() {
        let mut deep = json!("leaf");
        for _ in 0..12 {
            deep = json!({ "k": deep });
        }
        let mut schema = canvas();
        schema["deep"] = deep;
        assert_eq!(
            validate_template_schema(&schema),
            vec!["schema is nested more than 12 levels deep"]
        );
    }

    #[test]
    fn urls_must_be_http_relative_or_embedded_images() {
        let mut schema = canvas();
        schema["pageConfig"]["backgroundStationeryUrl"] = json!("javascript:alert(1)");
        assert_eq!(
            validate_template_schema(&schema),
            vec!["pageConfig.backgroundStationeryUrl must be an http(s) link or a relative path"]
        );
        schema["pageConfig"]["backgroundStationeryUrl"] = json!("JaVa\tScRiPt:alert(1)");
        assert_eq!(validate_template_schema(&schema).len(), 1);
        for ok in ["https://x.test/a.png", "/static/a.png", "a/b.png", "", "data:image/png;base64,AAAA"] {
            schema["pageConfig"]["backgroundStationeryUrl"] = json!(ok);
            assert!(validate_template_schema(&schema).is_empty(), "{}", ok);
        }
        schema["pageConfig"]["backgroundStationeryUrl"] = json!("data:text/html;base64,AAAA");
        assert_eq!(
            validate_template_schema(&schema),
            vec!["pageConfig.backgroundStationeryUrl is a data: link that is not an image"]
        );
        let big = format!("data:image/png;base64,{}", "A".repeat(MAX_DATA_URL_CHARS));
        schema["pageConfig"]["backgroundStationeryUrl"] = json!(big);
        assert_eq!(
            validate_template_schema(&schema),
            vec!["pageConfig.backgroundStationeryUrl is an embedded image larger than 20 KB"]
        );
    }

    #[test]
    fn url_keys_match_by_suffix_and_must_be_text() {
        let mut schema = canvas();
        schema["rows"][0]["columns"][0]["block"]["logoUrl"] = json!("ftp://x");
        schema["url"] = json!(5);
        let problems = validate_template_schema(&schema);
        assert!(problems.contains(
            &"rows[0].columns[0].block.logoUrl must be an http(s) link or a relative path"
                .to_string()
        ));
        assert!(problems.contains(&"url must be text".to_string()));
        schema["url"] = Value::Null;
        assert!(!validate_template_schema(&schema)
            .iter()
            .any(|p| p.starts_with("url ")));
    }

    #[test]
    fn strings_are_capped_but_content_html_gets_more_room() {
        let mut schema = canvas();
        schema["note"] = json!("x".repeat(MAX_STRING_CHARS + 1));
        assert_eq!(
            validate_template_schema(&schema),
            vec!["note is longer than 2000 characters"]
        );
        schema["note"] = json!("x".repeat(MAX_STRING_CHARS));
        schema["contentHtml"] = json!("x".repeat(MAX_HTML_CHARS));
        assert!(validate_template_schema(&schema).is_empty());
        schema["contentHtml"] = json!("x".repeat(MAX_HTML_CHARS + 1));
        assert_eq!(
            validate_template_schema(&schema),
            vec!["contentHtml is longer than 20000 characters"]
        );
    }

    #[test]
    fn the_string_cap_counts_characters_not_bytes() {
        let mut schema = canvas();
        schema["note"] = json!("é".repeat(MAX_STRING_CHARS));
        assert!(validate_template_schema(&schema).is_empty());
    }

    #[test]
    fn only_ten_problems_are_reported() {
        let mut schema = canvas();
        schema["version"] = json!(1);
        let bad_column = json!({"widthPct": 1, "block": {"type": "nope"}});
        schema["rows"] = json!([{"columns": [bad_column.clone(), bad_column.clone(), bad_column.clone(),
            bad_column.clone(), bad_column.clone(), bad_column]}]);
        let problems = validate_template_schema(&schema);
        assert_eq!(problems.len(), MAX_PROBLEMS);
        assert_eq!(problems[0], "version must be 2");
    }
}
