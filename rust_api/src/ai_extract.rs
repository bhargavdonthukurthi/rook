use crate::config::Config;
use crate::db::document_imports::detect_amount_column;
use crate::db::documents::{currency_exponent, custom_table_subtotal_minor, to_minor};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STANDARD};
use serde_json::{Value, json};
use std::time::Duration;

const GEMINI_TIMEOUT_SECS: u64 = 60;

#[derive(Debug, Clone)]
pub struct GeminiExtractorConfig {
    pub api_key: String,
    pub model: String,
    pub base_url: String,
}

impl GeminiExtractorConfig {
    pub fn from_config(config: &Config) -> Option<Self> {
        let api_key = config.gemini_api_key()?;
        Some(Self {
            api_key,
            model: config.gemini_model(),
            base_url: config.gemini_api_base_url(),
        })
    }
}

pub fn canonical_media_mime(source_name: &str, supplied_mime: &str) -> Option<&'static str> {
    let ext = source_name
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "pdf" => return Some("application/pdf"),
        "png" => return Some("image/png"),
        "jpg" | "jpeg" => return Some("image/jpeg"),
        "webp" => return Some("image/webp"),
        _ => {}
    }

    let mime = supplied_mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match mime.as_str() {
        "application/pdf" => Some("application/pdf"),
        "image/png" => Some("image/png"),
        "image/jpeg" => Some("image/jpeg"),
        "image/webp" => Some("image/webp"),
        _ => None,
    }
}

fn extraction_prompt(document_kind: &str) -> String {
    format!(
        "You are an accounting and construction BOQ document extractor. Extract structured data from this {document_kind} document into the exact JSON schema.\n\
         Rules:\n\
         1. Preserve every table section in document order. If the document has multiple BOQ sections or payment application tables, emit one entry per table in `tables`.\n\
         2. Keep table column headers accurate and preserve exact row text. Ensure every row has the exact same length as `headers`.\n\
         3. Represent full-width section banner rows inside a table as [\"Banner Title\", \"<<\", \"<<\", ...] padded with \"<<\" to the header column count.\n\
         4. Represent vertically merged repeated cells (such as shared Rate or Zone cells spanning multiple rows) using \"^^\" in the merged continuation rows.\n\
         5. Preserve compound quantity text (such as \"22+17\") verbatim as strings; do not evaluate or rewrite them.\n\
         6. Set `amount_column_index` to the zero-based index of the line total / amount column.\n\
         7. Set `hide_headers` to true only for continuation tables whose columns match the previous table and omit repeating the table header.\n\
         8. Set `reported_grand_total` to the printed pre-tax subtotal/net work-done total if clearly visible, otherwise null.\n\
         9. Set `client_name_hint` to the recipient/bill-to company name, `reference_hint` to the invoice/quote/payment-application reference (e.g. \"PAY-APP-02\"), `currency` to the 3-letter ISO code (e.g. \"AED\"), and `document_title` to the main header (e.g. \"PAYMENT APPLICATION\")."
    )
}

fn response_schema() -> Value {
    json!({
        "type": "OBJECT",
        "properties": {
            "reference_hint": { "type": "STRING", "nullable": true },
            "client_name_hint": { "type": "STRING", "nullable": true },
            "currency": { "type": "STRING", "nullable": true },
            "document_title": { "type": "STRING", "nullable": true },
            "reported_grand_total": { "type": "NUMBER", "nullable": true },
            "tables": {
                "type": "ARRAY",
                "items": {
                    "type": "OBJECT",
                    "properties": {
                        "label": { "type": "STRING" },
                        "headers": {
                            "type": "ARRAY",
                            "items": { "type": "STRING" }
                        },
                        "rows": {
                            "type": "ARRAY",
                            "items": {
                                "type": "ARRAY",
                                "items": { "type": "STRING" }
                            }
                        },
                        "amount_column_index": { "type": "INTEGER", "nullable": true },
                        "hide_headers": { "type": "BOOLEAN", "nullable": true }
                    },
                    "required": ["label", "headers", "rows"]
                }
            }
        },
        "required": ["tables"]
    })
}

pub fn build_gemini_request_body(mime_type: &str, bytes: &[u8], document_kind: &str) -> Value {
    let encoded = BASE64_STANDARD.encode(bytes);
    json!({
        "contents": [
            {
                "parts": [
                    {
                        "inlineData": {
                            "mimeType": mime_type,
                            "data": encoded
                        }
                    },
                    {
                        "text": extraction_prompt(document_kind)
                    }
                ]
            }
        ],
        "generationConfig": {
            "temperature": 0.0,
            "responseMimeType": "application/json",
            "responseSchema": response_schema()
        }
    })
}

fn strip_code_fences(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```json") {
        rest.trim().strip_suffix("```").unwrap_or(rest).trim()
    } else if let Some(rest) = trimmed.strip_prefix("```") {
        rest.trim().strip_suffix("```").unwrap_or(rest).trim()
    } else {
        trimmed
    }
}

fn opt_trimmed_string(val: Option<&Value>) -> Option<String> {
    val.and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn normalize_currency_code(raw: Option<String>) -> Option<String> {
    raw.map(|c| c.to_ascii_uppercase())
        .filter(|c| c.len() == 3 && c.bytes().all(|b| b.is_ascii_uppercase()))
}

pub fn normalize_extracted_payload(
    source_name: &str,
    document_kind: &str,
    raw: Value,
) -> Result<Value, String> {
    let raw_tables = raw
        .get("tables")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "Extractor response did not contain a 'tables' array.".to_string())?;

    let mut normalized_tables: Vec<Value> = Vec::new();
    for (idx, item) in raw_tables.iter().enumerate() {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let Some(headers_val) = obj.get("headers").and_then(|v| v.as_array()) else {
            continue;
        };
        let headers: Vec<String> = headers_val
            .iter()
            .enumerate()
            .map(|(col_i, h)| {
                let s = h.as_str().unwrap_or("").trim();
                if s.is_empty() {
                    format!("Column {}", col_i + 1)
                } else {
                    s.to_string()
                }
            })
            .collect();
        if headers.is_empty() {
            continue;
        }
        let width = headers.len();

        let Some(rows_val) = obj.get("rows").and_then(|v| v.as_array()) else {
            continue;
        };
        let mut rows: Vec<Vec<String>> = Vec::new();
        for row_val in rows_val {
            let Some(cells) = row_val.as_array() else {
                continue;
            };
            let mut row: Vec<String> = cells
                .iter()
                .take(width)
                .map(|c| match c {
                    Value::String(s) => s.trim().to_string(),
                    Value::Number(n) => n.to_string(),
                    Value::Bool(b) => b.to_string(),
                    _ => String::new(),
                })
                .collect();
            row.resize(width, String::new());
            rows.push(row);
        }
        if rows.is_empty() {
            continue;
        }

        let explicit_amount_col = obj
            .get("amount_column_index")
            .and_then(|v| v.as_i64())
            .and_then(|n| usize::try_from(n).ok())
            .filter(|&i| i < width);
        let amount_col = explicit_amount_col.or_else(|| detect_amount_column(&headers));
        let label =
            opt_trimmed_string(obj.get("label")).unwrap_or_else(|| format!("Section {}", idx + 1));
        let hide_headers = obj
            .get("hide_headers")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        normalized_tables.push(json!({
            "label": label,
            "headers": headers,
            "rows": rows,
            "amount_column_index": amount_col,
            "quantity_column_index": Value::Null,
            "rate_column_index": Value::Null,
            "show_subtotal": amount_col.is_some(),
            "show_total": false,
            "hide_headers": hide_headers
        }));
    }

    if normalized_tables.is_empty() {
        return Err(
            "AI extractor could not find any non-empty tables in this document.".to_string(),
        );
    }

    if let Some(last) = normalized_tables.last_mut().and_then(|v| v.as_object_mut()) {
        last.insert("show_total".to_string(), Value::Bool(true));
    }

    let primary = normalized_tables.remove(0);
    let additional = normalized_tables;

    let currency = normalize_currency_code(opt_trimmed_string(raw.get("currency")));
    let exponent = currency_exponent(currency.as_deref());

    let mut subtotal_probe = primary.clone();
    if !additional.is_empty()
        && let Some(obj) = subtotal_probe.as_object_mut()
    {
        obj.insert(
            "additionalTables".to_string(),
            Value::Array(additional.clone()),
        );
    }
    let computed_total_minor = custom_table_subtotal_minor(&subtotal_probe, exponent);

    let reported_total_minor = raw
        .get("reported_grand_total")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite())
        .map(|n| to_minor(n, exponent));

    let reconciliation = json!({
        "computed_total_minor": computed_total_minor,
        "reported_total_minor": reported_total_minor,
        "matches": reported_total_minor.map(|r| r == computed_total_minor)
    });

    let mut out = json!({
        "kind": document_kind,
        "source_name": source_name,
        "extraction_status": "extracted_ai",
        "reference_hint": opt_trimmed_string(raw.get("reference_hint")),
        "client_name_hint": opt_trimmed_string(raw.get("client_name_hint")),
        "currency": currency,
        "document_title": opt_trimmed_string(raw.get("document_title")),
        "reconciliation": reconciliation,
        "items": [],
        "custom_table": primary
    });
    if !additional.is_empty()
        && let Some(obj) = out.as_object_mut()
    {
        obj.insert("additional_tables".to_string(), Value::Array(additional));
    }
    Ok(out)
}

pub async fn extract_with_gemini(
    cfg: &GeminiExtractorConfig,
    source_name: &str,
    supplied_mime: &str,
    document_kind: &str,
    bytes: &[u8],
) -> Result<Value, String> {
    let media_mime = canonical_media_mime(source_name, supplied_mime).ok_or_else(|| {
        format!(
            "Unsupported media type for AI extraction: {}",
            supplied_mime
        )
    })?;

    let endpoint = format!(
        "{}/models/{}:generateContent",
        cfg.base_url.trim_end_matches('/'),
        cfg.model
    );
    let request_body = build_gemini_request_body(media_mime, bytes, document_kind);
    let body_bytes = serde_json::to_vec(&request_body)
        .map_err(|e| format!("Failed to serialize AI extraction request: {}", e))?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(GEMINI_TIMEOUT_SECS))
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {}", e))?;

    let resp = client
        .post(&endpoint)
        .header("Content-Type", "application/json")
        .header("x-goog-api-key", &cfg.api_key)
        .body(body_bytes)
        .send()
        .await
        .map_err(|e| format!("AI extractor request failed: {}", e))?;

    let status = resp.status();
    let resp_bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed to read AI extractor response: {}", e))?;

    if !status.is_success() {
        let preview = String::from_utf8_lossy(&resp_bytes);
        let snippet: String = preview.chars().take(240).collect();
        return Err(format!(
            "AI extractor returned HTTP {}: {}",
            status.as_u16(),
            snippet
        ));
    }

    let envelope: Value = serde_json::from_slice(&resp_bytes)
        .map_err(|e| format!("Invalid JSON envelope from AI extractor: {}", e))?;

    let text_part = envelope
        .get("candidates")
        .and_then(|c| c.as_array())
        .and_then(|arr| arr.first())
        .and_then(|cand| cand.get("content"))
        .and_then(|content| content.get("parts"))
        .and_then(|parts| parts.as_array())
        .and_then(|arr| {
            arr.iter()
                .find_map(|p| p.get("text").and_then(|t| t.as_str()))
        })
        .ok_or_else(|| "AI extractor response did not contain candidate JSON text.".to_string())?;

    let parsed: Value = serde_json::from_str(strip_code_fences(text_part))
        .map_err(|e| format!("AI extractor output was not valid JSON: {}", e))?;

    normalize_extracted_payload(source_name, document_kind, parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_extracted_payload_handles_multi_table_reconciliation_and_keeps_expressions() {
        let raw = json!({
            "reference_hint": "PAY-APP-02",
            "client_name_hint": "Carwan Electrical Works LLC",
            "currency": "aed",
            "document_title": "PAYMENT APPLICATION",
            "reported_grand_total": 2000.50,
            "tables": [
                {
                    "label": "22. GI BOX FIXING",
                    "headers": ["SN", "Scope", "Qty", "Rate", "Amount"],
                    "rows": [
                        ["22. SECTION", "<<", "<<", "<<", "<<"],
                        ["1", "Ground Floor", "22+17", "^^", "1,500.50"]
                    ],
                    "amount_column_index": 4,
                    "hide_headers": false
                },
                {
                    "label": "23. TRUNKING",
                    "headers": ["SN", "Scope", "Qty", "Rate", "Total"],
                    "rows": [
                        ["2", "First Floor", "1", "500", "500.00"]
                    ],
                    "hide_headers": true
                }
            ]
        });

        let out = normalize_extracted_payload("villa.pdf", "invoice", raw).unwrap();
        assert_eq!(out["extraction_status"], "extracted_ai");
        assert_eq!(out["reference_hint"], "PAY-APP-02");
        assert_eq!(out["currency"], "AED");
        assert_eq!(out["document_title"], "PAYMENT APPLICATION");
        assert_eq!(out["reconciliation"]["computed_total_minor"], 200_050);
        assert_eq!(out["reconciliation"]["reported_total_minor"], 200_050);
        assert_eq!(out["reconciliation"]["matches"], true);
        assert_eq!(out["custom_table"]["show_total"], false);
        assert_eq!(out["additional_tables"][0]["amount_column_index"], 4);
        assert_eq!(out["additional_tables"][0]["show_total"], true);
        assert_eq!(out["additional_tables"][0]["hide_headers"], true);
    }

    #[test]
    fn canonical_media_mime_identifies_pdf_and_images() {
        assert_eq!(
            canonical_media_mime("bill.PDF", "application/octet-stream"),
            Some("application/pdf")
        );
        assert_eq!(
            canonical_media_mime("scan.jpeg", "image/jpeg"),
            Some("image/jpeg")
        );
        assert_eq!(
            canonical_media_mime("sheet.xlsx", "application/octet-stream"),
            None
        );
    }
}
