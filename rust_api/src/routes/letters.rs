//! Letter routes (backend/app/main.py, "Letters and analytics"): list, read, save (multipart), edit (multipart), delete. All need the
//! `letters` module. Reads: `READ_ROLES`; save: `EDIT_ROLES`; edit and delete: `MANAGE_ROLES` (an issued letter is a record).
//!
//! TODO(storage): the Rust service has no object-storage client (no HTTP client crate is in Cargo.lock to talk to the OCI pre-authenticated
//! request URL). While `OCI_PAR_URL` is configured, a save or edit that carries a PDF therefore answers 501 and must be served by the FastAPI
//! service (route `POST/PUT /letters` there); without it (storage not configured, as in Python's tests) the letter is saved without an object,
//! exactly as FastAPI does. A delete removes the row and its event but cannot remove the stored object (an orphaned object is harmless).

use std::collections::HashMap;

use axum::{
    Json,
    body::Bytes,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use serde_json::Value;

use crate::{
    auth::CurrentUser,
    db::{
        letters::{self, ListFilters},
        rows::verify_child,
    },
    error::AppError,
    letter_payload::parse_letter_metadata,
    multipart::{Part, parse_multipart},
    org_context::{EDIT_ROLES, MANAGE_ROLES, READ_ROLES, authorize},
    pyjson::char_len,
    state::AppState,
    validation::{FieldErrors, param_error},
};

pub const STORAGE_UNAVAILABLE: &str =
    "Saving a letter PDF to object storage is not available in this service yet; use the main API for this request";
pub const EMPTY_PDF: &str = "Letter PDF is empty";

/// Largest body the letter routes accept (a PDF plus its metadata). Python has no limit of its own; axum's default is 2 MB.
pub const LETTER_REQUEST_LIMIT_BYTES: usize = 16 * 1024 * 1024;

fn integer_query(
    query: &HashMap<String, String>,
    name: &str,
    min: Option<i64>,
    max: Option<i64>,
) -> Result<Option<i64>, AppError> {
    let raw = match query.get(name) {
        Some(raw) => raw,
        None => return Ok(None),
    };
    let value = match raw.trim().parse::<i64>() {
        Ok(value) => value,
        Err(_) => {
            return Err(param_error(
                "query",
                name,
                "int_parsing",
                "Input should be a valid integer, unable to parse string as an integer",
            ));
        }
    };
    if let Some(min) = min {
        if value < min {
            return Err(param_error(
                "query",
                name,
                "greater_than_equal",
                &format!("Input should be greater than or equal to {}", min),
            ));
        }
    }
    if let Some(max) = max {
        if value > max {
            return Err(param_error(
                "query",
                name,
                "less_than_equal",
                &format!("Input should be less than or equal to {}", max),
            ));
        }
    }
    Ok(Some(value))
}

fn text_query(
    query: &HashMap<String, String>,
    name: &str,
    max: usize,
) -> Result<Option<String>, AppError> {
    match query.get(name) {
        None => Ok(None),
        Some(value) if char_len(value) > max => Err(param_error(
            "query",
            name,
            "string_too_long",
            &format!("String should have at most {} characters", max),
        )),
        Some(value) => Ok(Some(value.clone())),
    }
}

/// `GET /letters` query: `employee_id`, `client_id`, `letter_type` (<= 40), `q` (<= 100), `limit` (1..=500), `offset` (>= 0).
pub fn parse_list_filters(query: &HashMap<String, String>) -> Result<ListFilters, AppError> {
    Ok(ListFilters {
        employee_id: integer_query(query, "employee_id", None, None)?,
        client_id: integer_query(query, "client_id", None, None)?,
        letter_type: text_query(query, "letter_type", 40)?,
        q: text_query(query, "q", 100)?,
        limit: integer_query(query, "limit", Some(1), Some(500))?,
        offset: integer_query(query, "offset", Some(0), None)?.unwrap_or(0),
    })
}

/// A saved letter's form: the `metadata` text field and, optionally, the `file` part.
struct LetterForm {
    metadata: Option<String>,
    file: Option<Part>,
}

fn read_form(headers: &HeaderMap, body: &[u8]) -> Result<LetterForm, AppError> {
    let content_type = headers
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    if crate::multipart::boundary_of(content_type).is_none() {
        // Not a multipart request at all: both fields are missing, as FastAPI says.
        return Ok(LetterForm {
            metadata: None,
            file: None,
        });
    }
    let parts = match parse_multipart(content_type, body) {
        Ok(parts) => parts,
        Err(_) => {
            return Err(AppError::api(
                StatusCode::BAD_REQUEST,
                "There was an error parsing the body",
            ));
        }
    };
    let metadata = parts
        .iter()
        .find(|part| part.name == "metadata")
        .map(|part| String::from_utf8_lossy(&part.data).into_owned());
    let file = parts.into_iter().find(|part| part.name == "file");
    Ok(LetterForm { metadata, file })
}

fn missing_fields(form: &LetterForm, file_required: bool) -> Result<(), AppError> {
    let mut errors = FieldErrors::new();
    if form.metadata.is_none() {
        errors.missing("metadata");
    }
    if file_required && form.file.is_none() {
        errors.missing("file");
    }
    errors.into_result()
}

fn storage_unavailable() -> AppError {
    // TODO(storage): upload through the OCI PAR URL once an HTTP client crate is available.
    AppError::api(StatusCode::NOT_IMPLEMENTED, STORAGE_UNAVAILABLE)
}

pub async fn list_letters(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(org_id): Path<i64>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Result<Json<Vec<Value>>, AppError> {
    authorize(&state, &user, org_id, READ_ROLES, &["letters"], &headers).await?;
    let filters = parse_list_filters(&query)?;
    Ok(Json(
        letters::list_letters(&state.db, org_id, &filters).await?,
    ))
}

pub async fn get_letter(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, letter_id)): Path<(i64, i64)>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    authorize(&state, &user, org_id, READ_ROLES, &["letters"], &headers).await?;
    Ok(Json(letters::get_letter(&state.db, org_id, letter_id).await?))
}

pub async fn create_letter(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(org_id): Path<i64>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AppError> {
    let ctx = authorize(&state, &user, org_id, EDIT_ROLES, &["letters"], &headers).await?;
    let form = read_form(&headers, &body)?;
    missing_fields(&form, true)?;
    let metadata = form.metadata.unwrap_or_default();
    let file = match form.file {
        Some(file) => file,
        None => return Err(AppError::unprocessable(EMPTY_PDF)),
    };
    let payload = parse_letter_metadata(&metadata).map_err(|err| err.into_app_error())?;
    if file.data.is_empty() {
        return Err(AppError::unprocessable(EMPTY_PDF));
    }
    if state.config.storage_configured() {
        return Err(storage_unavailable());
    }
    // Storage is not configured: like FastAPI, the letter is saved with no object key.
    let letter = letters::create_letter(&state.db, &ctx, &payload, None).await?;
    if let Some(employee_id) = payload.employee_id {
        if file.data.len() <= state.config.max_attachment_bytes {
            let mime_type = file
                .content_type
                .clone()
                .unwrap_or_else(|| "application/pdf".to_string());
            letters::add_employee_attachment(
                &state.db,
                &ctx,
                employee_id,
                &format!("{}.pdf", payload.letter_type),
                &mime_type,
                file.data,
            )
            .await?;
        }
    }
    Ok(Json(letter))
}

/// Edit a saved letter (owner or admin). The metadata replaces the editable fields; a `file` is the re-generated PDF and replaces the
/// stored one. Last write wins.
pub async fn update_letter(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, letter_id)): Path<(i64, i64)>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AppError> {
    let ctx = authorize(&state, &user, org_id, MANAGE_ROLES, &["letters"], &headers).await?;
    let form = read_form(&headers, &body)?;
    missing_fields(&form, false)?;
    // FastAPI looks the letter up before it reads the metadata, so an unknown letter is a 404 even for bad metadata.
    verify_child(&state.db, org_id, "letters", letter_id).await?;
    let metadata = form.metadata.unwrap_or_default();
    let payload = parse_letter_metadata(&metadata).map_err(|err| err.into_app_error())?;
    if let Some(file) = &form.file {
        if file.data.is_empty() {
            return Err(AppError::unprocessable(EMPTY_PDF));
        }
        if state.config.storage_configured() {
            return Err(storage_unavailable());
        }
        // Storage is not configured: FastAPI drops the PDF too (no key), and the current storage_key stays.
    }
    Ok(Json(
        letters::update_letter(&state.db, &ctx, letter_id, &payload, None).await?,
    ))
}

pub async fn delete_letter(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((org_id, letter_id)): Path<(i64, i64)>,
    headers: HeaderMap,
) -> Result<StatusCode, AppError> {
    let ctx = authorize(&state, &user, org_id, MANAGE_ROLES, &["letters"], &headers).await?;
    // TODO(storage): FastAPI also removes the PDF object unless a same-organization attachment still points at it.
    letters::delete_letter(&state.db, &ctx, letter_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn query(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(key, value)| (key.to_string(), value.to_string()))
            .collect()
    }

    #[test]
    fn an_empty_query_has_no_filters() {
        let filters = parse_list_filters(&query(&[])).unwrap();
        assert!(filters.employee_id.is_none() && filters.client_id.is_none());
        assert!(filters.letter_type.is_none() && filters.q.is_none());
        assert!(filters.limit.is_none());
        assert_eq!(filters.offset, 0);
    }

    #[test]
    fn filters_are_read_from_the_query() {
        let filters = parse_list_filters(&query(&[
            ("employee_id", "5"),
            ("client_id", "6"),
            ("letter_type", "offer"),
            ("q", "formal warn"),
            ("limit", "2"),
            ("offset", "2"),
        ]))
        .unwrap();
        assert_eq!(filters.employee_id, Some(5));
        assert_eq!(filters.client_id, Some(6));
        assert_eq!(filters.letter_type.as_deref(), Some("offer"));
        assert_eq!(filters.q.as_deref(), Some("formal warn"));
        assert_eq!(filters.limit, Some(2));
        assert_eq!(filters.offset, 2);
    }

    #[test]
    fn limit_and_offset_are_range_checked_like_the_python_query_params() {
        for bad in [("limit", "0"), ("limit", "501"), ("offset", "-1"), ("limit", "x"), ("employee_id", "1.5")] {
            assert!(parse_list_filters(&query(&[bad])).is_err(), "{:?}", bad);
        }
        assert!(parse_list_filters(&query(&[("limit", "500")])).is_ok());
        assert!(parse_list_filters(&query(&[("limit", "1"), ("offset", "0")])).is_ok());
    }

    #[test]
    fn text_filters_have_length_limits() {
        let (x40, x41) = ("x".repeat(40), "x".repeat(41));
        let (x100, x101) = ("x".repeat(100), "x".repeat(101));
        assert!(parse_list_filters(&query(&[("letter_type", x41.as_str())])).is_err());
        assert!(parse_list_filters(&query(&[("letter_type", x40.as_str())])).is_ok());
        assert!(parse_list_filters(&query(&[("q", x101.as_str())])).is_err());
        assert!(parse_list_filters(&query(&[("q", x100.as_str())])).is_ok());
        // An empty `q` is a valid, ignored filter.
        assert!(parse_list_filters(&query(&[("q", "")])).is_ok());
    }

    fn headers_with(content_type: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert("content-type", content_type.parse().unwrap());
        headers
    }

    #[test]
    fn a_non_multipart_request_is_missing_both_fields() {
        let form = read_form(&headers_with("application/json"), b"{}").unwrap();
        assert!(form.metadata.is_none() && form.file.is_none());
        assert!(missing_fields(&form, true).is_err());
        assert!(missing_fields(&form, false).is_err());
    }

    #[test]
    fn a_multipart_request_yields_metadata_and_file() {
        let body = b"--b\r\nContent-Disposition: form-data; name=\"metadata\"\r\n\r\n{\"a\":1}\r\n--b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"l.pdf\"\r\nContent-Type: application/pdf\r\n\r\n%PDF\r\n--b--\r\n";
        let form = read_form(&headers_with("multipart/form-data; boundary=b"), body).unwrap();
        assert_eq!(form.metadata.as_deref(), Some("{\"a\":1}"));
        let file = form.file.as_ref().unwrap();
        assert_eq!(file.data, b"%PDF".to_vec());
        assert!(missing_fields(&form, true).is_ok());
    }

    #[test]
    fn the_file_is_optional_for_an_edit_but_the_metadata_never_is() {
        let body = b"--b\r\nContent-Disposition: form-data; name=\"metadata\"\r\n\r\n{}\r\n--b--\r\n";
        let form = read_form(&headers_with("multipart/form-data; boundary=b"), body).unwrap();
        assert!(missing_fields(&form, false).is_ok());
        assert!(missing_fields(&form, true).is_err());
        let empty = read_form(&headers_with("multipart/form-data; boundary=b"), b"--b--\r\n").unwrap();
        assert!(missing_fields(&empty, false).is_err());
    }

    #[test]
    fn a_broken_multipart_body_is_a_400() {
        let result = read_form(&headers_with("multipart/form-data; boundary=b"), b"garbage");
        match result {
            Err(AppError::Api { status, .. }) => assert_eq!(status, StatusCode::BAD_REQUEST),
            _ => panic!("expected a 400"),
        }
    }

    #[test]
    fn the_storage_answer_is_a_501() {
        match storage_unavailable() {
            AppError::Api { status, .. } => assert_eq!(status, StatusCode::NOT_IMPLEMENTED),
            _ => panic!("expected a 501"),
        }
    }
}
