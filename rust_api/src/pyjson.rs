//! Python-compatible JSON text, so a size cap or a stored column means the same thing in both services.
//!
//! FastAPI measures and stores a canvas with `json.dumps(value, separators=(",", ":"))`, whose default `ensure_ascii=True` writes every
//! character outside printable ASCII as `\uXXXX` (a surrogate pair above U+FFFF). `serde_json` writes those characters raw, so the
//! same canvas is shorter in Rust: this module closes that gap. Known remaining differences (floats such as `1e16`) are listed in
//! docs/rust-parity-templates-letters.md.

use serde_json::Value;

/// `json.dumps(value, separators=(",", ":"))`.
pub fn dumps_compact(value: &Value) -> String {
    let raw = serde_json::to_string(value).unwrap_or_else(|_| "null".to_string());
    escape_non_printable(&raw)
}

/// Size in bytes of `dumps_compact(value)`, what the 16 KB / 64 KB caps count.
pub fn compact_len(value: &Value) -> usize {
    dumps_compact(value).len()
}

// serde_json has already escaped quotes, backslashes and control characters, so what is left outside ' '..='~' is raw non-ASCII text
// (or DEL, which Python also escapes).
fn escape_non_printable(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if (' '..='~').contains(&ch) {
            out.push(ch);
        } else {
            let mut units = [0u16; 2];
            let encoded = ch.encode_utf16(&mut units);
            for unit in encoded.iter() {
                out.push_str(&format!("\\u{:04x}", *unit));
            }
        }
    }
    out
}

/// Number of characters (Python `len(str)`), not bytes.
pub fn char_len(text: &str) -> usize {
    text.chars().count()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn plain_ascii_is_unchanged_and_compact() {
        let value = json!({"a": 1, "b": [true, null, "x y"]});
        assert_eq!(dumps_compact(&value), r#"{"a":1,"b":[true,null,"x y"]}"#);
    }

    #[test]
    fn non_ascii_is_escaped_like_python() {
        assert_eq!(dumps_compact(&json!("é")), r#""é""#);
        assert_eq!(dumps_compact(&json!("😀")), r#""😀""#);
        assert_eq!(dumps_compact(&json!("\u{7f}")), r#""\u007f""#);
    }

    #[test]
    fn quotes_and_control_characters_keep_their_json_escapes() {
        assert_eq!(dumps_compact(&json!("a\"b\\c\nd")), r#""a\"b\\c\nd""#);
    }

    #[test]
    fn the_length_counts_the_escaped_text() {
        // Two-byte "é" is six bytes once escaped: the cap is stricter than the raw UTF-8 size.
        assert_eq!(compact_len(&json!("é")), 8);
        assert_eq!(char_len("é😀"), 2);
    }
}
