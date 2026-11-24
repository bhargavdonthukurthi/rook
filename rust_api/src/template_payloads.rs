//! Request bodies of the document-template routes, parsed like `backend/app/document_templates.py`'s Pydantic payloads
//! (`extra="forbid"`, `populate_by_name=True` so `schema` and `schema_` both work, trimmed names, the 64 KB canvas cap, id /
//! category patterns). Keys that are sent as `null` are told apart from keys that are not sent (`model_fields_set`).

use serde_json::{Map, Value};

use crate::{
    error::AppError,
    pyjson::compact_len,
    validation::{
        FieldErrors, Presence, forbid_extra, int_at_least, literal, nullable_str, nullable_token,
        param_error, parse_object, required_int_at_least, required_nullable_token, required_str,
    },
};

pub const TEMPLATE_KINDS: [&str; 3] = ["quote", "invoice", "letter"];
pub const ID_MAX: usize = 64;
pub const CATEGORY_MAX: usize = 40;
pub const NAME_MAX: usize = 60;
pub const PDF_LAYOUT_MAX: usize = 40;
pub const SCHEMA_MAX_BYTES: usize = 64 * 1024;

#[derive(Debug)]
pub struct CreatePayload {
    pub id: Option<String>,
    pub kind: String,
    pub name: String,
    pub schema: Value,
    pub pdf_layout: Option<String>,
    pub category: Option<String>,
    pub is_default: bool,
}

#[derive(Debug)]
pub struct UpdatePayload {
    pub version: i64,
    pub name: Option<String>,
    pub schema: Option<Value>,
    /// Sent as null to clear, absent to keep.
    pub pdf_layout: Presence<String>,
    /// Sent as null to clear, absent to keep.
    pub category: Presence<String>,
}

#[derive(Debug)]
pub struct DefaultPayload {
    /// `None` = an explicit null: clear the default.
    pub template_id: Option<String>,
    pub category: Presence<String>,
}

#[derive(Debug)]
pub struct ClientDefaultPayload {
    pub kind: String,
    pub template_id: Option<String>,
}

#[derive(Debug)]
pub struct RestorePayload {
    pub version: i64,
}

/// `_check_schema`: the serialized canvas is at most 64 KB (counted the way Python's `json.dumps` writes it).
fn schema_value(value: &Value, errors: &mut FieldErrors) -> Option<Value> {
    if !value.is_object() {
        errors.push("dict_type", &["schema"], "Input should be a valid dictionary");
        return None;
    }
    let size = compact_len(value);
    if size > SCHEMA_MAX_BYTES {
        errors.push(
            "value_error",
            &["schema"],
            &format!(
                "Value error, schema must be at most {} bytes when serialized (got {})",
                SCHEMA_MAX_BYTES, size
            ),
        );
        return None;
    }
    Some(value.clone())
}

fn schema_key(map: &Map<String, Value>) -> Option<&Value> {
    map.get("schema").or_else(|| map.get("schema_"))
}

fn bool_field(
    map: &Map<String, Value>,
    key: &str,
    default: bool,
    errors: &mut FieldErrors,
) -> bool {
    match map.get(key) {
        None => default,
        Some(Value::Bool(flag)) => *flag,
        Some(_) => {
            errors.push(
                "bool_type",
                &[key],
                "Input should be a valid boolean",
            );
            default
        }
    }
}

pub fn parse_create(body: &[u8]) -> Result<CreatePayload, AppError> {
    let map = parse_object(body)?;
    let mut errors = FieldErrors::new();
    forbid_extra(
        &map,
        &["id", "kind", "name", "schema", "schema_", "pdf_layout", "category", "is_default"],
        &mut errors,
    );
    let id = nullable_token(&map, "id", ID_MAX, &mut errors).value();
    let kind = match map.get("kind") {
        None => {
            errors.missing("kind");
            None
        }
        Some(value) => literal(value, "kind", &TEMPLATE_KINDS, &mut errors),
    };
    let name = required_str(&map, "name", 1, NAME_MAX, true, &mut errors);
    let schema = match schema_key(&map) {
        None => {
            errors.missing("schema");
            None
        }
        Some(value) => schema_value(value, &mut errors),
    };
    let pdf_layout = nullable_str(&map, "pdf_layout", 0, PDF_LAYOUT_MAX, false, &mut errors).value();
    let category = nullable_token(&map, "category", CATEGORY_MAX, &mut errors).value();
    let is_default = bool_field(&map, "is_default", false, &mut errors);
    errors.into_result()?;
    match (kind, name, schema) {
        (Some(kind), Some(name), Some(schema)) => Ok(CreatePayload {
            id,
            kind,
            name,
            schema,
            pdf_layout,
            category,
            is_default,
        }),
        _ => Err(AppError::unprocessable("Invalid template")),
    }
}

pub fn parse_update(body: &[u8]) -> Result<UpdatePayload, AppError> {
    let map = parse_object(body)?;
    let mut errors = FieldErrors::new();
    forbid_extra(
        &map,
        &["version", "name", "schema", "schema_", "pdf_layout", "category"],
        &mut errors,
    );
    let version = required_int_at_least(&map, "version", 1, &mut errors);
    let name = nullable_str(&map, "name", 1, NAME_MAX, true, &mut errors).value();
    let schema = match schema_key(&map) {
        None | Some(Value::Null) => None,
        Some(value) => schema_value(value, &mut errors),
    };
    let pdf_layout = nullable_str(&map, "pdf_layout", 0, PDF_LAYOUT_MAX, false, &mut errors);
    let category = nullable_token(&map, "category", CATEGORY_MAX, &mut errors);
    errors.into_result()?;
    match version {
        Some(version) => Ok(UpdatePayload {
            version,
            name,
            schema,
            pdf_layout,
            category,
        }),
        None => Err(AppError::unprocessable("Invalid template")),
    }
}

pub fn parse_default(body: &[u8]) -> Result<DefaultPayload, AppError> {
    let map = parse_object(body)?;
    let mut errors = FieldErrors::new();
    forbid_extra(&map, &["template_id", "category"], &mut errors);
    let template_id = required_nullable_token(&map, "template_id", ID_MAX, &mut errors);
    let category = nullable_token(&map, "category", CATEGORY_MAX, &mut errors);
    errors.into_result()?;
    match template_id {
        Some(template_id) => Ok(DefaultPayload {
            template_id,
            category,
        }),
        None => Err(AppError::unprocessable("Invalid default")),
    }
}

pub fn parse_client_default(body: &[u8]) -> Result<ClientDefaultPayload, AppError> {
    let map = parse_object(body)?;
    let mut errors = FieldErrors::new();
    forbid_extra(&map, &["kind", "template_id"], &mut errors);
    let kind = match map.get("kind") {
        None => {
            errors.missing("kind");
            None
        }
        Some(value) => literal(value, "kind", &TEMPLATE_KINDS, &mut errors),
    };
    let template_id = required_nullable_token(&map, "template_id", ID_MAX, &mut errors);
    errors.into_result()?;
    match (kind, template_id) {
        (Some(kind), Some(template_id)) => Ok(ClientDefaultPayload { kind, template_id }),
        _ => Err(AppError::unprocessable("Invalid default")),
    }
}

pub fn parse_restore(body: &[u8]) -> Result<RestorePayload, AppError> {
    let map = parse_object(body)?;
    let mut errors = FieldErrors::new();
    forbid_extra(&map, &["version"], &mut errors);
    let version = required_int_at_least(&map, "version", 1, &mut errors);
    errors.into_result()?;
    match version {
        Some(version) => Ok(RestorePayload { version }),
        None => Err(AppError::unprocessable("Invalid restore")),
    }
}

/// The `{kind}` path segment of `PUT .../defaults/{kind}`: `Literal["quote", "invoice", "letter"]`.
pub fn parse_kind_path(kind: &str) -> Result<String, AppError> {
    if TEMPLATE_KINDS.contains(&kind) {
        Ok(kind.to_string())
    } else {
        Err(param_error(
            "path",
            "kind",
            "literal_error",
            "Input should be 'quote', 'invoice' or 'letter'",
        ))
    }
}

/// A `{version}` path segment or `?version=` query value: an integer of at least 1 (422 otherwise).
pub fn parse_version_param(section: &str, raw: &str) -> Result<i64, AppError> {
    let value = match raw.trim().parse::<i64>() {
        Ok(value) => value,
        Err(_) => {
            return Err(param_error(
                section,
                "version",
                "int_parsing",
                "Input should be a valid integer, unable to parse string as an integer",
            ));
        }
    };
    let mut errors = FieldErrors::new();
    match int_at_least(&Value::from(value), "version", 1, &mut errors) {
        Some(version) => Ok(version),
        None => Err(param_error(
            section,
            "version",
            "greater_than_equal",
            "Input should be greater than or equal to 1",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn canvas() -> Value {
        json!({"version": 2, "kind": "quote", "rows": []})
    }

    fn body(value: Value) -> Vec<u8> {
        value.to_string().into_bytes()
    }

    fn detail_types(error: AppError) -> Vec<String> {
        match error {
            AppError::Api { detail, .. } => detail
                .as_array()
                .unwrap()
                .iter()
                .map(|item| item["type"].as_str().unwrap().to_string())
                .collect(),
            other => panic!("not an API error: {other}"),
        }
    }

    #[test]
    fn a_create_body_is_trimmed_and_defaults_apply() {
        let payload = parse_create(&body(json!({
            "kind": "quote", "name": "  Studio  ", "schema": canvas()
        })))
        .unwrap();
        assert_eq!(payload.name, "Studio");
        assert_eq!(payload.kind, "quote");
        assert_eq!(payload.id, None);
        assert_eq!(payload.pdf_layout, None);
        assert_eq!(payload.category, None);
        assert!(!payload.is_default);
    }

    #[test]
    fn a_create_body_keeps_a_client_id_category_and_layout() {
        let payload = parse_create(&body(json!({
            "id": "tpl-abc-123", "kind": "letter", "name": "Offer", "schema": canvas(),
            "pdf_layout": "letterhead", "category": "offer-letter", "is_default": true
        })))
        .unwrap();
        assert_eq!(payload.id.as_deref(), Some("tpl-abc-123"));
        assert_eq!(payload.category.as_deref(), Some("offer-letter"));
        assert_eq!(payload.pdf_layout.as_deref(), Some("letterhead"));
        assert!(payload.is_default);
    }

    #[test]
    fn the_schema_alias_with_a_trailing_underscore_is_accepted() {
        assert!(parse_create(&body(json!({"kind": "quote", "name": "x", "schema_": canvas()}))).is_ok());
    }

    #[test]
    fn create_refuses_unknown_keys_kinds_names_and_a_missing_schema() {
        let cases = [
            json!({"kind": "quote", "name": "x", "schema": canvas(), "org_id": 9}),
            json!({"kind": "receipt", "name": "x", "schema": canvas()}),
            json!({"kind": "quote", "name": "   ", "schema": canvas()}),
            json!({"kind": "quote", "name": "x".repeat(61), "schema": canvas()}),
            json!({"kind": "quote", "name": "x"}),
            json!({"kind": "quote", "name": "x", "schema": []}),
            json!({"name": "x", "schema": canvas()}),
            json!({"id": "bad id!", "kind": "quote", "name": "x", "schema": canvas()}),
            json!({"kind": "quote", "name": "x", "schema": canvas(), "pdf_layout": "x".repeat(41)}),
            json!({"kind": "quote", "name": "x", "schema": canvas(), "is_default": "yes"}),
        ];
        for case in cases {
            assert!(parse_create(&body(case.clone())).is_err(), "{}", case);
        }
    }

    #[test]
    fn a_bad_category_is_refused_and_forty_characters_are_fine() {
        let too_long = "x".repeat(41);
        let bad_values: Vec<&str> = vec!["", "has space", "dot.dot", too_long.as_str(), "café", "a/b"];
        for bad in bad_values {
            let result = parse_create(&body(json!({"kind": "letter", "name": "x", "schema": canvas(), "category": bad})));
            assert!(result.is_err(), "{}", bad);
        }
        let ok = parse_create(&body(json!({"kind": "letter", "name": "x", "schema": canvas(), "category": "A_b-9".repeat(8)})));
        assert_eq!(ok.unwrap().category.unwrap().len(), 40);
    }

    #[test]
    fn the_canvas_cap_is_64_kb_of_python_json() {
        let chunk = "x".repeat(1500);
        let big = json!({"version": 2, "kind": "quote", "rows": [], "blob": vec![chunk.clone(); SCHEMA_MAX_BYTES / 1500 + 1]});
        let error = parse_create(&body(json!({"kind": "quote", "name": "Big", "schema": big}))).unwrap_err();
        assert_eq!(detail_types(error), vec!["value_error"]);
        let near = json!({"version": 2, "kind": "quote", "rows": [], "blob": vec![chunk; SCHEMA_MAX_BYTES / 1500 - 1]});
        assert!(compact_len(&near) < SCHEMA_MAX_BYTES);
        assert!(parse_create(&body(json!({"kind": "quote", "name": "Near", "schema": near}))).is_ok());
    }

    #[test]
    fn non_ascii_text_counts_as_escaped_bytes_against_the_cap() {
        // 12,000 "é" are 24 KB raw but 72 KB as Python writes them (six bytes each).
        let wide = json!({"version": 2, "kind": "quote", "rows": [], "t": "é".repeat(12_000)});
        assert!(parse_create(&body(json!({"kind": "quote", "name": "W", "schema": wide}))).is_err());
    }

    #[test]
    fn an_update_tells_null_from_absent() {
        let payload = parse_update(&body(json!({"version": 3, "pdf_layout": null}))).unwrap();
        assert_eq!(payload.version, 3);
        assert_eq!(payload.name, None);
        assert!(payload.schema.is_none());
        assert_eq!(payload.pdf_layout, Presence::Null);
        assert_eq!(payload.category, Presence::Absent);
        let payload = parse_update(&body(json!({"version": 1, "name": " New ", "category": "offer", "schema": canvas()}))).unwrap();
        assert_eq!(payload.name.as_deref(), Some("New"));
        assert_eq!(payload.category, Presence::Set("offer".to_string()));
        assert!(payload.schema.is_some());
    }

    #[test]
    fn an_update_needs_a_version_and_refuses_extras() {
        for case in [
            json!({"name": "x"}),
            json!({"version": 0}),
            json!({"version": 1, "name": "  "}),
            json!({"version": 1, "extra": 1}),
            json!({"version": 1, "category": "bad cat"}),
        ] {
            assert!(parse_update(&body(case.clone())).is_err(), "{}", case);
        }
    }

    #[test]
    fn a_default_needs_the_template_id_key_even_when_it_is_null() {
        let cleared = parse_default(&body(json!({"template_id": null}))).unwrap();
        assert_eq!(cleared.template_id, None);
        assert_eq!(cleared.category, Presence::Absent);
        let named = parse_default(&body(json!({"template_id": "t1", "category": null}))).unwrap();
        assert_eq!(named.template_id.as_deref(), Some("t1"));
        assert_eq!(named.category, Presence::Null);
        assert!(parse_default(&body(json!({}))).is_err());
        assert!(parse_default(&body(json!({"template_id": "bad id!"}))).is_err());
        assert!(parse_default(&body(json!({"template_id": "t1", "kind": "quote"}))).is_err());
    }

    #[test]
    fn a_client_default_needs_kind_and_template_id() {
        let ok = parse_client_default(&body(json!({"kind": "invoice", "template_id": null}))).unwrap();
        assert_eq!(ok.kind, "invoice");
        assert_eq!(ok.template_id, None);
        for case in [
            json!({"kind": "receipt", "template_id": "t"}),
            json!({"template_id": "t"}),
            json!({"kind": "invoice"}),
            json!({"kind": "invoice", "template_id": "t", "client_id": 5}),
            json!({"kind": "invoice", "template_id": "bad id!"}),
        ] {
            assert!(parse_client_default(&body(case.clone())).is_err(), "{}", case);
        }
    }

    #[test]
    fn a_restore_needs_a_current_version() {
        assert_eq!(parse_restore(&body(json!({"version": 2}))).unwrap().version, 2);
        for case in [json!({}), json!({"version": 0}), json!({"version": 1, "extra": 1})] {
            assert!(parse_restore(&body(case.clone())).is_err(), "{}", case);
        }
    }

    #[test]
    fn the_kind_path_segment_is_a_literal() {
        assert_eq!(parse_kind_path("letter").unwrap(), "letter");
        assert!(parse_kind_path("receipt").is_err());
        assert!(parse_kind_path("").is_err());
    }

    #[test]
    fn version_parameters_are_integers_of_at_least_one() {
        assert_eq!(parse_version_param("path", "7").unwrap(), 7);
        for bad in ["0", "-1", "abc", "", "1.5"] {
            assert!(parse_version_param("path", bad).is_err(), "{}", bad);
        }
    }
}
