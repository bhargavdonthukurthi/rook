//! Request-body checks that answer like FastAPI/Pydantic: a 422 whose `detail` is a list of `{type, loc, msg}` items.
//!
//! Axum's own `Json` extractor answers a bad body with a plain-text 400/422, which no client of the FastAPI service expects, and cannot
//! tell "key absent" from "key sent as null" (Pydantic's `model_fields_set`, which the template and client payloads rely on). So the
//! handlers in this feature read the body as bytes and walk the JSON with the helpers below. Messages follow Pydantic v2's wording;
//! `input` / `ctx` / `url` members of a Pydantic error are not reproduced (documented in docs/rust-parity-templates-letters.md).

use serde_json::{Map, Value, json};

use crate::error::AppError;
use crate::pyjson::char_len;

/// A key in a JSON object: not sent, sent as `null`, or sent with a value.
#[derive(Debug, Clone, PartialEq)]
pub enum Presence<T> {
    Absent,
    Null,
    Set(T),
}

impl<T> Presence<T> {
    pub fn is_present(&self) -> bool {
        !matches!(self, Presence::Absent)
    }

    /// The value, with `Absent` and `Null` both as `None`.
    pub fn value(self) -> Option<T> {
        match self {
            Presence::Set(value) => Some(value),
            _ => None,
        }
    }
}

#[derive(Default)]
pub struct FieldErrors {
    items: Vec<Value>,
}

impl FieldErrors {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    pub fn push(&mut self, kind: &str, loc: &[&str], msg: &str) {
        let mut location: Vec<Value> = vec![Value::String("body".to_string())];
        for part in loc {
            location.push(Value::String((*part).to_string()));
        }
        self.items
            .push(json!({ "type": kind, "loc": location, "msg": msg }));
    }

    pub fn missing(&mut self, key: &str) {
        self.push("missing", &[key], "Field required");
    }

    pub fn into_result(self) -> Result<(), AppError> {
        if self.items.is_empty() {
            Ok(())
        } else {
            Err(AppError::unprocessable(Value::Array(self.items)))
        }
    }

    pub fn items(&self) -> &[Value] {
        &self.items
    }
}

/// A one-item 422 on the whole body (`loc: ["body"]`).
fn body_error(kind: &str, msg: &str) -> AppError {
    AppError::unprocessable(json!([{ "type": kind, "loc": ["body"], "msg": msg }]))
}

/// The request body as a JSON object (`422 missing` / `json_invalid` / `model_attributes_type` otherwise).
pub fn parse_object(body: &[u8]) -> Result<Map<String, Value>, AppError> {
    if body.iter().all(|byte| byte.is_ascii_whitespace()) {
        return Err(body_error("missing", "Field required"));
    }
    match serde_json::from_slice::<Value>(body) {
        Ok(Value::Object(map)) => Ok(map),
        Ok(_) => Err(body_error(
            "model_attributes_type",
            "Input should be a valid dictionary or object to extract fields from",
        )),
        Err(_) => Err(body_error("json_invalid", "JSON decode error")),
    }
}

/// A 422 on one path / query parameter (`loc: ["path", name]`), like FastAPI's own parameter validation.
pub fn param_error(section: &str, name: &str, kind: &str, msg: &str) -> AppError {
    AppError::unprocessable(json!([{ "type": kind, "loc": [section, name], "msg": msg }]))
}

/// `extra="forbid"`: every key that is not one of `allowed` is an error.
pub fn forbid_extra(map: &Map<String, Value>, allowed: &[&str], errors: &mut FieldErrors) {
    for key in map.keys() {
        if !allowed.contains(&key.as_str()) {
            errors.push("extra_forbidden", &[key.as_str()], "Extra inputs are not permitted");
        }
    }
}

/// `^[A-Za-z0-9_-]{1,max}$`
pub fn is_token(text: &str, max: usize) -> bool {
    let length = char_len(text);
    length >= 1
        && length <= max
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub fn pattern_message(max: usize) -> String {
    format!("String should match pattern '^[A-Za-z0-9_-]{{1,{}}}$'", max)
}

/// A required string with a length range, trimmed first when `trim` (Pydantic's `mode="before"` strip validator).
pub fn required_str(
    map: &Map<String, Value>,
    key: &str,
    min: usize,
    max: usize,
    trim: bool,
    errors: &mut FieldErrors,
) -> Option<String> {
    match map.get(key) {
        None => {
            errors.missing(key);
            None
        }
        Some(value) => string_with_length(value, key, min, max, trim, errors),
    }
}

/// An optional (nullable) string with a length range; tells absent from null.
pub fn nullable_str(
    map: &Map<String, Value>,
    key: &str,
    min: usize,
    max: usize,
    trim: bool,
    errors: &mut FieldErrors,
) -> Presence<String> {
    match map.get(key) {
        None => Presence::Absent,
        Some(Value::Null) => Presence::Null,
        Some(value) => match string_with_length(value, key, min, max, trim, errors) {
            Some(text) => Presence::Set(text),
            None => Presence::Absent,
        },
    }
}

fn string_with_length(
    value: &Value,
    key: &str,
    min: usize,
    max: usize,
    trim: bool,
    errors: &mut FieldErrors,
) -> Option<String> {
    let raw = match value.as_str() {
        Some(raw) => raw,
        None => {
            errors.push("string_type", &[key], "Input should be a valid string");
            return None;
        }
    };
    let text = if trim { raw.trim() } else { raw };
    let length = char_len(text);
    if length < min {
        let unit = if min == 1 { "character" } else { "characters" };
        errors.push(
            "string_too_short",
            &[key],
            &format!("String should have at least {} {}", min, unit),
        );
        return None;
    }
    if length > max {
        errors.push(
            "string_too_long",
            &[key],
            &format!("String should have at most {} characters", max),
        );
        return None;
    }
    Some(text.to_string())
}

/// A nullable string that must match `^[A-Za-z0-9_-]{1,max}$`.
pub fn nullable_token(
    map: &Map<String, Value>,
    key: &str,
    max: usize,
    errors: &mut FieldErrors,
) -> Presence<String> {
    match map.get(key) {
        None => Presence::Absent,
        Some(Value::Null) => Presence::Null,
        Some(value) => match token_value(value, key, max, errors) {
            Some(text) => Presence::Set(text),
            None => Presence::Absent,
        },
    }
}

/// A required (key must be sent) nullable token: `{"template_id": null}` is a valid way to say "clear".
pub fn required_nullable_token(
    map: &Map<String, Value>,
    key: &str,
    max: usize,
    errors: &mut FieldErrors,
) -> Option<Option<String>> {
    match map.get(key) {
        None => {
            errors.missing(key);
            None
        }
        Some(Value::Null) => Some(None),
        Some(value) => token_value(value, key, max, errors).map(Some),
    }
}

fn token_value(value: &Value, key: &str, max: usize, errors: &mut FieldErrors) -> Option<String> {
    match value.as_str() {
        None => {
            errors.push("string_type", &[key], "Input should be a valid string");
            None
        }
        Some(text) if is_token(text, max) => Some(text.to_string()),
        Some(_) => {
            errors.push(
                "string_pattern_mismatch",
                &[key],
                &pattern_message(max),
            );
            None
        }
    }
}

/// A required integer of at least `min`.
pub fn required_int_at_least(
    map: &Map<String, Value>,
    key: &str,
    min: i64,
    errors: &mut FieldErrors,
) -> Option<i64> {
    match map.get(key) {
        None => {
            errors.missing(key);
            None
        }
        Some(value) => int_at_least(value, key, min, errors),
    }
}

pub fn int_at_least(
    value: &Value,
    key: &str,
    min: i64,
    errors: &mut FieldErrors,
) -> Option<i64> {
    match value.as_i64() {
        None => {
            errors.push("int_type", &[key], "Input should be a valid integer");
            None
        }
        Some(number) if number < min => {
            errors.push(
                "greater_than_equal",
                &[key],
                &format!("Input should be greater than or equal to {}", min),
            );
            None
        }
        Some(number) => Some(number),
    }
}

/// `Literal["quote", "invoice", "letter"]`
pub fn literal(
    value: &Value,
    key: &str,
    allowed: &[&str],
    errors: &mut FieldErrors,
) -> Option<String> {
    match value.as_str() {
        Some(text) if allowed.contains(&text) => Some(text.to_string()),
        _ => {
            let quoted: Vec<String> = allowed.iter().map(|a| format!("'{}'", a)).collect();
            let listing = match quoted.split_last() {
                Some((last, rest)) if !rest.is_empty() => {
                    format!("{} or {}", rest.join(", "), last)
                }
                Some((last, _)) => last.clone(),
                None => String::new(),
            };
            errors.push(
                "literal_error",
                &[key],
                &format!("Input should be {}", listing),
            );
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn detail_of(error: AppError) -> Value {
        match error {
            AppError::Api { detail, .. } => detail,
            other => panic!("not an API error: {other}"),
        }
    }

    #[test]
    fn tokens_are_ascii_letters_digits_underscore_and_hyphen() {
        assert!(is_token("tpl-abc_123", 64));
        assert!(is_token(&"a".repeat(64), 64));
        for bad in ["", "has space", "dot.dot", "café", "a/b"] {
            assert!(!is_token(bad, 64), "{}", bad);
        }
        assert!(!is_token(&"a".repeat(65), 64));
        assert!(is_token(&"A_b-9".repeat(8), 40));
        assert!(!is_token(&"a".repeat(41), 40));
    }

    #[test]
    fn an_empty_body_is_missing_and_a_non_object_is_refused() {
        let detail = detail_of(parse_object(b"").unwrap_err());
        assert_eq!(detail[0]["type"], "missing");
        assert_eq!(detail[0]["loc"], json!(["body"]));
        let detail = detail_of(parse_object(b"[1]").unwrap_err());
        assert_eq!(detail[0]["type"], "model_attributes_type");
        let detail = detail_of(parse_object(b"{nope").unwrap_err());
        assert_eq!(detail[0]["type"], "json_invalid");
        assert!(parse_object(br#"{"a": 1}"#).is_ok());
    }

    #[test]
    fn extra_keys_are_forbidden() {
        let map = parse_object(br#"{"kind":"quote","org_id":9}"#).unwrap();
        let mut errors = FieldErrors::new();
        forbid_extra(&map, &["kind"], &mut errors);
        assert_eq!(errors.items().len(), 1);
        assert_eq!(errors.items()[0]["loc"], json!(["body", "org_id"]));
        assert_eq!(errors.items()[0]["type"], "extra_forbidden");
    }

    #[test]
    fn strings_are_trimmed_then_length_checked() {
        let map = parse_object(br#"{"name":"  Studio  ","blank":"   ","long":"xxxxxxxxxxxx","n":5}"#).unwrap();
        let mut errors = FieldErrors::new();
        assert_eq!(
            required_str(&map, "name", 1, 60, true, &mut errors).as_deref(),
            Some("Studio")
        );
        assert!(required_str(&map, "blank", 1, 60, true, &mut errors).is_none());
        assert!(required_str(&map, "long", 1, 5, false, &mut errors).is_none());
        assert!(required_str(&map, "n", 1, 5, false, &mut errors).is_none());
        assert!(required_str(&map, "absent", 1, 5, false, &mut errors).is_none());
        let types: Vec<&str> = errors
            .items()
            .iter()
            .map(|item| item["type"].as_str().unwrap())
            .collect();
        assert_eq!(
            types,
            vec!["string_too_short", "string_too_long", "string_type", "missing"]
        );
    }

    #[test]
    fn nullable_fields_tell_absent_from_null() {
        let map = parse_object(br#"{"a":null,"b":"x"}"#).unwrap();
        let mut errors = FieldErrors::new();
        assert_eq!(nullable_str(&map, "a", 0, 40, false, &mut errors), Presence::Null);
        assert_eq!(
            nullable_str(&map, "b", 0, 40, false, &mut errors),
            Presence::Set("x".to_string())
        );
        assert_eq!(nullable_str(&map, "c", 0, 40, false, &mut errors), Presence::Absent);
        assert!(errors.is_empty());
        assert!(Presence::<String>::Null.is_present());
        assert!(!Presence::<String>::Absent.is_present());
        assert_eq!(Presence::Set(1).value(), Some(1));
        assert_eq!(Presence::<i32>::Null.value(), None);
    }

    #[test]
    fn a_required_nullable_token_accepts_null_but_not_absence() {
        let map = parse_object(br#"{"t":null,"u":"bad id!"}"#).unwrap();
        let mut errors = FieldErrors::new();
        assert_eq!(required_nullable_token(&map, "t", 64, &mut errors), Some(None));
        assert!(errors.is_empty());
        assert_eq!(required_nullable_token(&map, "u", 64, &mut errors), None);
        assert_eq!(required_nullable_token(&map, "v", 64, &mut errors), None);
        assert_eq!(errors.items().len(), 2);
        assert_eq!(errors.items()[0]["type"], "string_pattern_mismatch");
        assert_eq!(errors.items()[1]["type"], "missing");
    }

    #[test]
    fn versions_are_integers_of_at_least_one() {
        let map = parse_object(br#"{"a":1,"b":0,"c":"1","d":1.5}"#).unwrap();
        let mut errors = FieldErrors::new();
        assert_eq!(required_int_at_least(&map, "a", 1, &mut errors), Some(1));
        assert_eq!(required_int_at_least(&map, "b", 1, &mut errors), None);
        assert_eq!(required_int_at_least(&map, "c", 1, &mut errors), None);
        assert_eq!(required_int_at_least(&map, "d", 1, &mut errors), None);
        assert_eq!(errors.items().len(), 3);
        assert_eq!(errors.items()[0]["type"], "greater_than_equal");
        assert_eq!(errors.items()[1]["type"], "int_type");
    }

    #[test]
    fn literals_list_the_allowed_values_like_pydantic() {
        let mut errors = FieldErrors::new();
        assert_eq!(
            literal(&json!("quote"), "kind", &["quote", "invoice", "letter"], &mut errors).as_deref(),
            Some("quote")
        );
        assert!(literal(&json!("receipt"), "kind", &["quote", "invoice", "letter"], &mut errors).is_none());
        assert_eq!(
            errors.items()[0]["msg"],
            "Input should be 'quote', 'invoice' or 'letter'"
        );
    }

    #[test]
    fn collected_errors_become_a_422_detail_list() {
        let mut errors = FieldErrors::new();
        errors.missing("name");
        match errors.into_result() {
            Err(AppError::Api { status, detail }) => {
                assert_eq!(status, axum::http::StatusCode::UNPROCESSABLE_ENTITY);
                assert_eq!(detail[0]["msg"], "Field required");
                assert_eq!(detail[0]["loc"], json!(["body", "name"]));
            }
            _ => panic!("expected a 422"),
        }
        assert!(FieldErrors::new().into_result().is_ok());
    }
}
