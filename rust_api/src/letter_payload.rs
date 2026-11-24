//! The `metadata` field of `POST/PUT /letters`, checked like `backend/app/schemas.py::LetterPayload`:
//! unknown keys refused, the 16 KB `meta_json` and 64 KB `body_html` caps (bytes), the `letter_type` pattern, who the letter is for, and
//! the template snapshot rules. As in `main.py::_letter_metadata`, a refusal from one of the payload's own checks (a `value_error`) is
//! passed on in plain words, anything else (broken JSON, an unknown field, a wrong type) is the generic "Invalid letter metadata".

use serde_json::{Map, Value};

use crate::{
    error::AppError,
    pyjson::{char_len, compact_len},
};

pub const LETTER_BODY_MAX_BYTES: usize = 64 * 1024;
pub const META_JSON_MAX_BYTES: usize = 16 * 1024;
pub const GENERIC_MESSAGE: &str = "Invalid letter metadata";
pub const LETTER_TYPE_MESSAGE: &str =
    "The letter type can only use letters and underscores, up to 40 characters";
pub const BOTH_RECIPIENTS_MESSAGE: &str =
    "A letter is written to an employee or to a customer, not both";
pub const NO_RECIPIENT_MESSAGE: &str =
    "Say who the letter is for: choose an employee or a customer, or type a name";
pub const TEMPLATE_NEEDED_MESSAGE: &str =
    "A template version or name needs the template it belongs to";

const FIELDS: [&str; 14] = [
    "meta_json",
    "employee_id",
    "client_id",
    "candidate_name",
    "letter_type",
    "issue_date",
    "subject",
    "signatory_name",
    "signatory_title",
    "details",
    "body_html",
    "template_id",
    "template_version",
    "template_name",
];

#[derive(Debug, Clone)]
pub struct LetterPayload {
    pub employee_id: Option<i64>,
    pub client_id: Option<i64>,
    pub candidate_name: String,
    pub letter_type: String,
    pub issue_date: String,
    pub subject: String,
    pub signatory_name: String,
    pub signatory_title: String,
    pub details: String,
    pub meta_json: Value,
    pub body_html: String,
    pub template_id: Option<String>,
    pub template_version: Option<i64>,
    pub template_name: Option<String>,
}

#[derive(Debug, PartialEq)]
pub enum MetadataError {
    /// A `value_error` of the payload: the plain message goes to the client (422).
    Plain(String),
    /// Anything else: "Invalid letter metadata" (422).
    Generic,
}

impl MetadataError {
    pub fn into_app_error(self) -> AppError {
        match self {
            MetadataError::Plain(message) => AppError::unprocessable(message),
            MetadataError::Generic => AppError::unprocessable(GENERIC_MESSAGE),
        }
    }
}

/// `^[A-Za-z_]{1,40}$` as Python's `re.match` reads it: `$` also matches before one trailing newline.
pub fn letter_type_ok(value: &str) -> bool {
    let core = value.strip_suffix('\n').unwrap_or(value);
    let length = char_len(core);
    length >= 1 && length <= 40 && core.chars().all(|c| c.is_ascii_alphabetic() || c == '_')
}

/// Errors collected the way Pydantic collects them: `generic` for every error that is not a `value_error`, `plain` for the
/// `value_error`s in field order (the first one is what the client sees).
#[derive(Default)]
struct Collected {
    generic: bool,
    plain: Vec<String>,
}

fn string_field(map: &Map<String, Value>, key: &str, errors: &mut Collected) -> Option<String> {
    match map.get(key) {
        None => Some(String::new()),
        Some(Value::String(text)) => Some(text.clone()),
        Some(_) => {
            errors.generic = true;
            None
        }
    }
}

fn int_field(map: &Map<String, Value>, key: &str, errors: &mut Collected) -> Option<i64> {
    match map.get(key) {
        None | Some(Value::Null) => None,
        Some(value) => match value.as_i64() {
            Some(number) => Some(number),
            None => {
                errors.generic = true;
                None
            }
        },
    }
}

/// `str | None` with the "blank is None" before-validator and a maximum length (counted after trimming).
fn blank_is_none_field(
    map: &Map<String, Value>,
    key: &str,
    max: usize,
    errors: &mut Collected,
) -> Option<String> {
    match map.get(key) {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                None
            } else if char_len(trimmed) > max {
                errors.generic = true;
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Some(_) => {
            errors.generic = true;
            None
        }
    }
}

pub fn parse_letter_metadata(text: &str) -> Result<LetterPayload, MetadataError> {
    let map = match serde_json::from_str::<Value>(text) {
        Ok(Value::Object(map)) => map,
        _ => return Err(MetadataError::Generic),
    };
    let mut errors = Collected::default();
    for key in map.keys() {
        if !FIELDS.contains(&key.as_str()) {
            errors.generic = true; // extra_forbidden
        }
    }

    let meta_json = match map.get("meta_json") {
        None => Some(Value::Object(Map::new())),
        Some(value @ Value::Object(_)) => {
            let size = compact_len(value);
            if size > META_JSON_MAX_BYTES {
                errors.plain.push(format!(
                    "meta_json must be at most {} bytes when serialized (got {})",
                    META_JSON_MAX_BYTES, size
                ));
                None
            } else {
                Some(value.clone())
            }
        }
        Some(_) => {
            errors.generic = true;
            None
        }
    };
    let employee_id = int_field(&map, "employee_id", &mut errors);
    let client_id = int_field(&map, "client_id", &mut errors);
    let candidate_name = string_field(&map, "candidate_name", &mut errors);

    let letter_type = match map.get("letter_type") {
        Some(Value::String(value)) => {
            if value.is_empty() {
                errors.generic = true; // string_too_short
                None
            } else if !letter_type_ok(value) {
                errors.plain.push(LETTER_TYPE_MESSAGE.to_string());
                None
            } else {
                Some(value.clone())
            }
        }
        _ => {
            errors.generic = true; // missing or not a string
            None
        }
    };
    let issue_date = match map.get("issue_date") {
        Some(Value::String(value)) => Some(value.clone()),
        _ => {
            errors.generic = true;
            None
        }
    };
    let subject = string_field(&map, "subject", &mut errors);
    let signatory_name = string_field(&map, "signatory_name", &mut errors);
    let signatory_title = string_field(&map, "signatory_title", &mut errors);
    let details = string_field(&map, "details", &mut errors);
    let body_html = match string_field(&map, "body_html", &mut errors) {
        Some(body) => {
            let size = body.len();
            if size > LETTER_BODY_MAX_BYTES {
                errors.plain.push(format!(
                    "The letter is too long: at most {} KB of text and formatting (this one is {} KB)",
                    LETTER_BODY_MAX_BYTES / 1024,
                    size / 1024 + 1
                ));
                None
            } else {
                Some(body)
            }
        }
        None => None,
    };
    let template_id = blank_is_none_field(&map, "template_id", 64, &mut errors);
    let template_version = match int_field(&map, "template_version", &mut errors) {
        Some(version) if version < 1 => {
            errors.generic = true; // greater_than_equal
            None
        }
        other => other,
    };
    let template_name = blank_is_none_field(&map, "template_name", 60, &mut errors);

    if errors.generic || !errors.plain.is_empty() {
        return Err(match errors.plain.into_iter().next() {
            Some(message) => MetadataError::Plain(message),
            None => MetadataError::Generic,
        });
    }
    let (
        Some(meta_json),
        Some(candidate_name),
        Some(letter_type),
        Some(issue_date),
        Some(subject),
        Some(signatory_name),
        Some(signatory_title),
        Some(details),
        Some(body_html),
    ) = (
        meta_json,
        candidate_name,
        letter_type,
        issue_date,
        subject,
        signatory_name,
        signatory_title,
        details,
        body_html,
    )
    else {
        return Err(MetadataError::Generic);
    };

    // The model validator (`_one_recipient`) runs only when every field passed.
    if employee_id.is_some() && client_id.is_some() {
        return Err(MetadataError::Plain(BOTH_RECIPIENTS_MESSAGE.to_string()));
    }
    if !body_html.trim().is_empty()
        && employee_id.is_none()
        && client_id.is_none()
        && candidate_name.trim().is_empty()
    {
        return Err(MetadataError::Plain(NO_RECIPIENT_MESSAGE.to_string()));
    }
    if template_id.is_none() && (template_version.is_some() || template_name.is_some()) {
        return Err(MetadataError::Plain(TEMPLATE_NEEDED_MESSAGE.to_string()));
    }

    Ok(LetterPayload {
        employee_id,
        client_id,
        candidate_name,
        letter_type,
        issue_date,
        subject,
        signatory_name,
        signatory_title,
        details,
        meta_json,
        body_html,
        template_id,
        template_version,
        template_name,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn base() -> Value {
        json!({"letter_type": "offer", "issue_date": "2026-01-01"})
    }

    fn with(extra: Value) -> String {
        let mut value = base();
        for (key, item) in extra.as_object().unwrap() {
            value[key] = item.clone();
        }
        value.to_string()
    }

    fn plain(text: &str) -> String {
        match parse_letter_metadata(text) {
            Err(MetadataError::Plain(message)) => message,
            other => panic!("expected a plain error, got {:?}", other),
        }
    }

    #[test]
    fn the_smallest_letter_is_accepted_with_empty_defaults() {
        let payload = parse_letter_metadata(&base().to_string()).unwrap();
        assert_eq!(payload.letter_type, "offer");
        assert_eq!(payload.issue_date, "2026-01-01");
        assert_eq!(payload.candidate_name, "");
        assert_eq!(payload.body_html, "");
        assert_eq!(payload.meta_json, json!({}));
        assert!(payload.employee_id.is_none() && payload.client_id.is_none());
        assert!(payload.template_id.is_none());
    }

    #[test]
    fn letter_types_follow_the_pattern() {
        for ok in ["experience", "salary_revision", "salaryRevision", "custom", "other"] {
            assert!(letter_type_ok(ok), "{}", ok);
        }
        assert!(letter_type_ok(&"a".repeat(40)));
        for bad in ["", "has space", "offer1", "a-b", "../etc"] {
            assert!(!letter_type_ok(bad), "{}", bad);
        }
        assert!(!letter_type_ok(&"x".repeat(41)));
        assert!(letter_type_ok("offer\n")); // Python's `$` accepts one trailing newline
    }

    #[test]
    fn a_bad_letter_type_is_a_plain_error_but_an_empty_one_is_generic() {
        assert_eq!(plain(&with(json!({"letter_type": "has space"}))), LETTER_TYPE_MESSAGE);
        assert_eq!(
            parse_letter_metadata(&with(json!({"letter_type": ""}))).unwrap_err(),
            MetadataError::Generic
        );
    }

    #[test]
    fn unknown_fields_broken_json_and_wrong_types_are_the_generic_message() {
        for text in [
            with(json!({"surprise": 1})),
            "{nope".to_string(),
            "[]".to_string(),
            with(json!({"subject": 5})),
            with(json!({"employee_id": "7"})),
            with(json!({"meta_json": []})),
            with(json!({"template_id": "t", "template_version": 0})),
            json!({"issue_date": "2026-01-01"}).to_string(),
            json!({"letter_type": "offer"}).to_string(),
        ] {
            assert_eq!(
                parse_letter_metadata(&text).unwrap_err(),
                MetadataError::Generic,
                "{}",
                text
            );
        }
        assert!(MetadataError::Generic.into_app_error().to_string().contains("422"));
    }

    #[test]
    fn the_body_is_capped_in_bytes_with_a_plain_message() {
        let at_cap = "a".repeat(LETTER_BODY_MAX_BYTES);
        assert!(parse_letter_metadata(&with(json!({"candidate_name": "Big", "body_html": at_cap}))).is_ok());
        let over = format!("{}a", "a".repeat(LETTER_BODY_MAX_BYTES));
        assert_eq!(
            plain(&with(json!({"candidate_name": "Big", "body_html": over}))),
            "The letter is too long: at most 64 KB of text and formatting (this one is 65 KB)"
        );
        // The cap counts bytes, not characters: 40,000 two-byte letters are 80 KB.
        let wide = "é".repeat(40_000);
        assert!(plain(&with(json!({"candidate_name": "Big", "body_html": wide})))
            .starts_with("The letter is too long"));
    }

    #[test]
    fn meta_json_is_capped_at_16_kb_with_a_plain_message() {
        let big = json!({"blob": "x".repeat(17_000)});
        let message = plain(&with(json!({"meta_json": big})));
        assert!(message.starts_with("meta_json must be at most 16384 bytes when serialized (got "));
        let ok = json!({"blob": "x".repeat(16_000)});
        assert!(parse_letter_metadata(&with(json!({"meta_json": ok}))).is_ok());
    }

    #[test]
    fn a_letter_is_for_one_kind_of_recipient() {
        assert_eq!(
            plain(&with(json!({"employee_id": 1, "client_id": 2}))),
            BOTH_RECIPIENTS_MESSAGE
        );
        assert!(plain(&with(json!({"body_html": "<p>Dear all</p>"}))).starts_with("Say who the letter is for"));
        // A free-text name alone is a recipient; a letter without a body (the old way) needs none.
        assert!(parse_letter_metadata(&with(json!({"body_html": "<p>x</p>", "candidate_name": "Whoever"}))).is_ok());
        assert!(parse_letter_metadata(&with(json!({"body_html": "<p>x</p>", "client_id": 3}))).is_ok());
        assert!(parse_letter_metadata(&base().to_string()).is_ok());
        assert!(plain(&with(json!({"body_html": "<p>x</p>", "candidate_name": "   "}))).starts_with("Say who"));
    }

    #[test]
    fn a_template_version_or_name_needs_a_template() {
        assert_eq!(
            plain(&with(json!({"candidate_name": "T", "template_version": 2}))),
            TEMPLATE_NEEDED_MESSAGE
        );
        assert_eq!(
            plain(&with(json!({"candidate_name": "T", "template_name": "Offer"}))),
            TEMPLATE_NEEDED_MESSAGE
        );
        let blank = parse_letter_metadata(&with(json!({"candidate_name": "T", "template_id": "  ", "template_name": ""}))).unwrap();
        assert!(blank.template_id.is_none() && blank.template_name.is_none());
        let full = parse_letter_metadata(&with(json!({
            "candidate_name": "T", "template_id": " tpl-1 ", "template_version": 3, "template_name": "Experience (formal)"
        })))
        .unwrap();
        assert_eq!(full.template_id.as_deref(), Some("tpl-1"));
        assert_eq!(full.template_version, Some(3));
        assert_eq!(full.template_name.as_deref(), Some("Experience (formal)"));
    }

    #[test]
    fn template_text_has_length_limits() {
        for case in [
            json!({"candidate_name": "T", "template_id": "x".repeat(65)}),
            json!({"candidate_name": "T", "template_id": "t", "template_name": "n".repeat(61)}),
        ] {
            assert_eq!(
                parse_letter_metadata(&with(case)).unwrap_err(),
                MetadataError::Generic
            );
        }
        assert!(parse_letter_metadata(&with(json!({"candidate_name": "T", "template_id": "x".repeat(64)}))).is_ok());
    }

    #[test]
    fn the_first_plain_error_in_field_order_wins() {
        // meta_json comes before letter_type and body_html in the model, so its message is the one reported.
        let big = json!({"blob": "x".repeat(17_000)});
        let text = with(json!({"meta_json": big, "letter_type": "bad type", "body_html": "a".repeat(LETTER_BODY_MAX_BYTES + 1)}));
        assert!(plain(&text).starts_with("meta_json must be at most"));
        // A generic error elsewhere does not hide a plain one.
        let text = with(json!({"letter_type": "bad type", "subject": 5}));
        assert_eq!(plain(&text), LETTER_TYPE_MESSAGE);
    }
}
