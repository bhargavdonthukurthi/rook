//! A small `multipart/form-data` reader (RFC 7578), enough for the letter upload: a `metadata` text field and a `file` part.
//!
//! Axum's own `Multipart` extractor needs the `multipart` feature, which pulls in the `multer` crate that is not in Cargo.lock. The
//! owner asked for no new crates while the service cannot be compiled here, so the body is read as bytes and split here. It handles
//! quoted and unquoted boundaries, a preamble, `name` / `filename` / `Content-Type`, binary part data that itself contains CRLF, and
//! rejects a body with no boundary or no terminating part. Swapping this for `axum::extract::Multipart` later is a local change in
//! `routes/letters.rs`.

#[derive(Debug, Clone, PartialEq)]
pub struct Part {
    pub name: String,
    pub filename: Option<String>,
    pub content_type: Option<String>,
    pub data: Vec<u8>,
}

/// Splits on `;` outside double quotes.
fn split_semicolons(text: &str) -> Vec<&str> {
    let mut pieces = Vec::new();
    let mut in_quotes = false;
    let mut escaped = false;
    let mut start = 0;
    for (index, c) in text.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        match c {
            '\\' if in_quotes => escaped = true,
            '"' => in_quotes = !in_quotes,
            ';' if !in_quotes => {
                pieces.push(&text[start..index]);
                start = index + 1;
            }
            _ => {}
        }
    }
    pieces.push(&text[start..]);
    pieces
}

fn unquote(value: &str) -> String {
    let value = value.trim();
    if value.len() >= 2 && value.starts_with('"') && value.ends_with('"') {
        let inner = &value[1..value.len() - 1];
        let mut out = String::with_capacity(inner.len());
        let mut chars = inner.chars();
        while let Some(c) = chars.next() {
            if c == '\\' {
                match chars.next() {
                    Some(next) => out.push(next),
                    None => out.push('\\'),
                }
            } else {
                out.push(c);
            }
        }
        out
    } else {
        value.to_string()
    }
}

/// The boundary of a `multipart/*` content type, if it is one.
pub fn boundary_of(content_type: &str) -> Option<String> {
    let pieces = split_semicolons(content_type);
    let main = pieces.first()?.trim().to_lowercase();
    if !main.starts_with("multipart/") {
        return None;
    }
    for piece in pieces.iter().skip(1) {
        if let Some((key, value)) = piece.split_once('=') {
            if key.trim().eq_ignore_ascii_case("boundary") {
                let boundary = unquote(value);
                if !boundary.is_empty() {
                    return Some(boundary);
                }
            }
        }
    }
    None
}

fn find(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || from > haystack.len() || haystack.len() - from < needle.len() {
        return None;
    }
    haystack[from..]
        .windows(needle.len())
        .position(|window| window == needle)
        .map(|index| index + from)
}

fn parse_part_headers(block: &[u8]) -> (Option<String>, Option<String>, Option<String>) {
    let text = String::from_utf8_lossy(block);
    let mut name = None;
    let mut filename = None;
    let mut content_type = None;
    for line in text.split("\r\n") {
        let (header, value) = match line.split_once(':') {
            Some(pair) => pair,
            None => continue,
        };
        let header = header.trim().to_lowercase();
        let value = value.trim();
        if header == "content-disposition" {
            for piece in split_semicolons(value).iter().skip(1) {
                if let Some((key, raw)) = piece.split_once('=') {
                    match key.trim().to_lowercase().as_str() {
                        "name" => name = Some(unquote(raw)),
                        "filename" => filename = Some(unquote(raw)),
                        _ => {}
                    }
                }
            }
        } else if header == "content-type" {
            content_type = Some(value.to_string());
        }
    }
    (name, filename, content_type)
}

/// The parts of a multipart body, in order. `Err` carries a short reason for a malformed body.
pub fn parse_multipart(content_type: &str, body: &[u8]) -> Result<Vec<Part>, String> {
    let boundary = boundary_of(content_type).ok_or_else(|| "missing multipart boundary".to_string())?;
    let delimiter = format!("--{}", boundary).into_bytes();
    let mut next_delimiter = b"\r\n".to_vec();
    next_delimiter.extend_from_slice(&delimiter);

    let mut position = find(body, &delimiter, 0).ok_or_else(|| "no multipart boundary in body".to_string())?;
    let mut parts = Vec::new();
    loop {
        let after = position + delimiter.len();
        if body.get(after..after + 2) == Some(b"--".as_slice()) {
            return Ok(parts); // the closing delimiter
        }
        let line_end = find(body, b"\r\n", after).ok_or_else(|| "truncated multipart body".to_string())?;
        let header_start = line_end + 2;
        let (headers, data_start) = if body.get(header_start..header_start + 2) == Some(b"\r\n".as_slice()) {
            (&body[header_start..header_start], header_start + 2) // a part with no headers
        } else {
            let header_end = find(body, b"\r\n\r\n", header_start)
                .ok_or_else(|| "truncated multipart headers".to_string())?;
            (&body[header_start..header_end], header_end + 4)
        };
        let data_end = find(body, &next_delimiter, data_start)
            .ok_or_else(|| "multipart body has no closing boundary".to_string())?;
        let (name, filename, content_type) = parse_part_headers(headers);
        if let Some(name) = name {
            parts.push(Part {
                name,
                filename,
                content_type,
                data: body[data_start..data_end].to_vec(),
            });
        }
        position = data_end + 2;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn form(boundary: &str, pieces: &[(&str, Option<&str>, Option<&str>, &[u8])]) -> Vec<u8> {
        let mut out = b"preamble ignored\r\n".to_vec();
        for (name, filename, content_type, data) in pieces {
            out.extend_from_slice(format!("--{}\r\n", boundary).as_bytes());
            let mut disposition = format!("Content-Disposition: form-data; name=\"{}\"", name);
            if let Some(filename) = filename {
                disposition.push_str(&format!("; filename=\"{}\"", filename));
            }
            out.extend_from_slice(disposition.as_bytes());
            out.extend_from_slice(b"\r\n");
            if let Some(content_type) = content_type {
                out.extend_from_slice(format!("Content-Type: {}\r\n", content_type).as_bytes());
            }
            out.extend_from_slice(b"\r\n");
            out.extend_from_slice(data);
            out.extend_from_slice(b"\r\n");
        }
        out.extend_from_slice(format!("--{}--\r\n", boundary).as_bytes());
        out
    }

    #[test]
    fn the_boundary_is_read_quoted_or_not() {
        assert_eq!(
            boundary_of("multipart/form-data; boundary=abc123").as_deref(),
            Some("abc123")
        );
        assert_eq!(
            boundary_of("multipart/form-data; boundary=\"a;b c\"").as_deref(),
            Some("a;b c")
        );
        assert_eq!(
            boundary_of("Multipart/Form-Data; charset=utf-8; BOUNDARY=x").as_deref(),
            Some("x")
        );
        assert_eq!(boundary_of("application/json"), None);
        assert_eq!(boundary_of("multipart/form-data"), None);
        assert_eq!(boundary_of("multipart/form-data; boundary="), None);
    }

    #[test]
    fn a_metadata_field_and_a_pdf_file_are_split() {
        let pdf: &[u8] = b"%PDF-1.4\r\nline two\r\n--not-the-boundary\r\n\x00\xff";
        let body = form(
            "XyZ",
            &[
                ("metadata", None, None, &br#"{"letter_type":"offer"}"#[..]),
                ("file", Some("l.pdf"), Some("application/pdf"), pdf),
            ],
        );
        let parts = parse_multipart("multipart/form-data; boundary=XyZ", &body).unwrap();
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0].name, "metadata");
        assert_eq!(parts[0].filename, None);
        assert_eq!(parts[0].data, br#"{"letter_type":"offer"}"#.to_vec());
        assert_eq!(parts[1].name, "file");
        assert_eq!(parts[1].filename.as_deref(), Some("l.pdf"));
        assert_eq!(parts[1].content_type.as_deref(), Some("application/pdf"));
        assert_eq!(parts[1].data, pdf.to_vec());
    }

    #[test]
    fn an_empty_file_part_is_kept_with_no_data() {
        let body = form("b", &[("file", Some("l.pdf"), Some("application/pdf"), &b""[..])]);
        let parts = parse_multipart("multipart/form-data; boundary=b", &body).unwrap();
        assert_eq!(parts.len(), 1);
        assert!(parts[0].data.is_empty());
    }

    #[test]
    fn a_part_without_headers_is_skipped_and_the_rest_still_read() {
        let mut body = b"--b\r\n\r\nno name\r\n".to_vec();
        body.extend_from_slice(b"--b\r\nContent-Disposition: form-data; name=\"metadata\"\r\n\r\n{}\r\n--b--\r\n");
        let parts = parse_multipart("multipart/form-data; boundary=b", &body).unwrap();
        assert_eq!(parts.len(), 1);
        assert_eq!(parts[0].name, "metadata");
        assert_eq!(parts[0].data, b"{}".to_vec());
    }

    #[test]
    fn a_body_with_no_closing_boundary_is_malformed() {
        let body = b"--b\r\nContent-Disposition: form-data; name=\"metadata\"\r\n\r\n{}".to_vec();
        assert!(parse_multipart("multipart/form-data; boundary=b", &body).is_err());
        assert!(parse_multipart("multipart/form-data; boundary=b", b"nothing here").is_err());
        assert!(parse_multipart("text/plain", b"--b--").is_err());
    }

    #[test]
    fn an_empty_form_has_no_parts() {
        let parts = parse_multipart("multipart/form-data; boundary=b", b"--b--\r\n").unwrap();
        assert!(parts.is_empty());
    }

    #[test]
    fn quoted_filenames_with_escapes_and_semicolons_are_read() {
        let body = b"--b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a;b \\\"c\\\".pdf\"\r\n\r\nx\r\n--b--\r\n".to_vec();
        let parts = parse_multipart("multipart/form-data; boundary=b", &body).unwrap();
        assert_eq!(parts[0].filename.as_deref(), Some("a;b \"c\".pdf"));
    }
}
