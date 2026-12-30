pub mod zip;

pub const BOM: &[u8] = b"\xef\xbb\xbf";
pub const CRLF: &str = "\r\n";

pub fn phone_cell(value: &str) -> String {
    sanitize_cell(value, false)
}

/// Cleans filename for Content-Disposition attachment header
pub fn safe_filename(filename: &str) -> String {
    let name = filename.replace('\\', "/");
    let base = name.rsplit('/').next().unwrap_or("export");
    let mut cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-' {
                c
            } else {
                '-'
            }
        })
        .collect();
    cleaned = cleaned.trim_matches(|c| c == '.' || c == '-').to_string();
    if cleaned.is_empty() {
        cleaned = "export".to_string();
    }
    if !cleaned.to_lowercase().ends_with(".csv") && !cleaned.to_lowercase().ends_with(".xml") {
        format!("{}.csv", cleaned)
    } else {
        cleaned
    }
}

/// Minor units to decimal string based on currency exponent
pub fn minor_to_decimal(minor: i64, currency: Option<&str>) -> String {
    // Existing ledger minor units use the document engine's currency scale. Do not
    // reinterpret stored balances using a different ISO exponent when exporting.
    let normalized = currency.unwrap_or("").to_uppercase();
    let exponent = crate::db::documents::currency_exponent(Some(&normalized));

    let sign = if minor < 0 { "-" } else { "" };
    let abs_val = minor.abs();

    if exponent == 0 {
        format!("{}{}", sign, abs_val)
    } else {
        let factor = 10_i64.pow(exponent as u32);
        let whole = abs_val / factor;
        let frac = abs_val % factor;
        format!("{}{}.{:0width$}", sign, whole, frac, width = exponent as usize)
    }
}

/// Thousandths (milli) to decimal string, trimming trailing zeros
pub fn milli_to_decimal(milli: i64) -> String {
    let sign = if milli < 0 { "-" } else { "" };
    let abs_val = milli.abs();
    let whole = abs_val / 1000;
    let frac = abs_val % 1000;

    if frac == 0 {
        format!("{}{}", sign, whole)
    } else {
        let frac_str = format!("{:03}", frac);
        let trimmed = frac_str.trim_end_matches('0');
        format!("{}{}.{}", sign, whole, trimmed)
    }
}

/// Checks if phone number matches strict phone pattern (+? digits, spaces, parens, hyphens)
pub fn is_strict_phone(text: &str) -> bool {
    if text.is_empty() {
        return false;
    }
    let chars: Vec<char> = text.chars().collect();
    let start_idx = if chars[0] == '+' { 1 } else { 0 };
    if start_idx >= chars.len() || !chars[start_idx].is_ascii_digit() {
        return false;
    }
    for c in &chars[start_idx..] {
        if !c.is_ascii_digit() && *c != ' ' && *c != '(' && *c != ')' && *c != '-' {
            return false;
        }
    }
    true
}

/// Sanitizes a single cell against CSV formula injection and RFC 4180 quotes
pub fn sanitize_cell(value: &str, is_trusted_number: bool) -> String {
    if value.is_empty() {
        return String::new();
    }

    let mut text = value.to_string();

    if !is_trusted_number {
        if value.starts_with('+') && is_strict_phone(value) {
            text = format!("=\"{}\"", value);
        } else if value.starts_with(['=', '+', '-', '@', '\t', '\r']) {
            text = format!("'{}", value);
        }
    }

    if text.contains([',', '"', '\r', '\n']) {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text
    }
}

pub fn format_row(cells: &[String]) -> String {
    cells.join(",") + CRLF
}

pub fn build_csv(header: &[&str], rows: &[Vec<String>]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(BOM);

    let header_cells: Vec<String> = header.iter().map(|h| sanitize_cell(h, false)).collect();
    out.extend_from_slice(format_row(&header_cells).as_bytes());

    for row in rows {
        out.extend_from_slice(format_row(row).as_bytes());
    }

    out
}

fn escape_xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn fmt_tally_date(date_str: &str) -> String {
    if date_str.len() >= 10 {
        date_str[..10].replace('-', "")
    } else {
        String::new()
    }
}

/// Build standard Tally Prime XML import envelope for Sales & Credit Note vouchers
pub fn build_tally_sales_xml(
    company_name: &str,
    currency: &str,
    sales_records: &[serde_json::Value],
) -> String {
    build_tally_sales_xml_for_regime(company_name, currency, None, sales_records)
}

pub fn is_uae_tax_regime(country: Option<&str>, currency: &str) -> bool {
    matches!(
        country.map(|c| c.trim().to_ascii_uppercase()).as_deref(),
        Some("AE") | Some("ARE") | Some("UAE") | Some("UNITED ARAB EMIRATES")
    ) || currency.trim().eq_ignore_ascii_case("AED")
}

pub fn build_tally_sales_xml_for_regime(
    company_name: &str,
    default_currency: &str,
    country: Option<&str>,
    sales_records: &[serde_json::Value],
) -> String {
    let safe_company = escape_xml(if company_name.is_empty() {
        "SoloHQ Organization"
    } else {
        company_name
    });

    let mut vouchers_xml = Vec::new();

    for r in sales_records {
        if r.get("status").and_then(|s| s.as_str()) == Some("void") {
            continue;
        }

        let rec_currency = r
            .get("currency")
            .and_then(|s| s.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(default_currency);
        let is_uae = is_uae_tax_regime(country, rec_currency);

        let raw_date = r.get("entry_date").and_then(|s| s.as_str()).unwrap_or("");
        let tally_date = fmt_tally_date(raw_date);
        let ref_no = escape_xml(r.get("reference_no").and_then(|s| s.as_str()).unwrap_or(""));
        let client_name = escape_xml(
            r.get("client_name")
                .and_then(|s| s.as_str())
                .unwrap_or("Cash Customer"),
        );
        let customer_trn = escape_xml(
            r.get("customer_tax_id")
                .and_then(|s| s.as_str())
                .unwrap_or(""),
        );
        let note = escape_xml(r.get("note").and_then(|s| s.as_str()).unwrap_or(""));
        let is_cash = r
            .get("is_cash_sale")
            .and_then(|b| b.as_bool())
            .unwrap_or(false);
        let is_credit_note = r.get("entry_type").and_then(|s| s.as_str()) == Some("RETURN")
            || r.get("kind").and_then(|s| s.as_str()) == Some("credit_note");

        let party_ledger = if !is_cash {
            client_name.clone()
        } else if client_name != "Cash Customer" {
            format!("Cash - {}", client_name)
        } else {
            "Cash".to_string()
        };

        let total_minor = r.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let tax_minor = r.get("tax_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let subtotal_minor = r
            .get("subtotal_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(total_minor - tax_minor);
        let round_diff_minor = total_minor - (subtotal_minor + tax_minor);

        let total_str = minor_to_decimal(total_minor, Some(rec_currency));
        let subtotal_str = minor_to_decimal(subtotal_minor, Some(rec_currency));
        let tax_str = minor_to_decimal(tax_minor, Some(rec_currency));

        let meta_interstate = r
            .get("meta_json")
            .and_then(|m| {
                m.get("is_interstate")
                    .and_then(|v| v.as_bool())
                    .or_else(|| {
                        m.as_str().and_then(|s| {
                            serde_json::from_str::<serde_json::Value>(s)
                                .ok()
                                .and_then(|v| v.get("is_interstate").and_then(|b| b.as_bool()))
                        })
                    })
            })
            .unwrap_or(false);
        let raw_note = r.get("note").and_then(|s| s.as_str()).unwrap_or("");
        let is_interstate = meta_interstate || raw_note.to_lowercase().contains("inter-state");

        let mut ledgers_xml = Vec::new();
        let (party_pos, sales_pos, party_amt, sales_amt) = if is_credit_note {
            ("No", "Yes", total_str.clone(), format!("-{}", subtotal_str))
        } else {
            ("Yes", "No", format!("-{}", total_str), subtotal_str.clone())
        };

        ledgers_xml.push(format!(
            "            <ALLLEDGERENTRIES.LIST>\n              <LEDGERNAME>{}</LEDGERNAME>\n              <ISDEEMEDPOSITIVE>{}</ISDEEMEDPOSITIVE>\n              <LEDGERFROMITEM>No</LEDGERFROMITEM>\n              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>\n              <ISPARTYLEDGER>Yes</ISPARTYLEDGER>\n              <AMOUNT>{}</AMOUNT>\n            </ALLLEDGERENTRIES.LIST>",
            party_ledger, party_pos, party_amt
        ));

        let sales_ledger = if is_uae && tax_minor == 0 {
            "Zero Rated Sales"
        } else if is_credit_note {
            "Sales Returns"
        } else {
            "Sales Account"
        };

        ledgers_xml.push(format!(
            "            <ALLLEDGERENTRIES.LIST>\n              <LEDGERNAME>{}</LEDGERNAME>\n              <ISDEEMEDPOSITIVE>{}</ISDEEMEDPOSITIVE>\n              <LEDGERFROMITEM>No</LEDGERFROMITEM>\n              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>\n              <ISPARTYLEDGER>No</ISPARTYLEDGER>\n              <AMOUNT>{}</AMOUNT>\n            </ALLLEDGERENTRIES.LIST>",
            sales_ledger, sales_pos, sales_amt
        ));

        if tax_minor > 0 {
            let tax_sign = if is_credit_note { "-" } else { "" };
            if is_uae {
                ledgers_xml.push(format!(
                    "            <ALLLEDGERENTRIES.LIST>\n              <LEDGERNAME>Output VAT 5%</LEDGERNAME>\n              <ISDEEMEDPOSITIVE>{}</ISDEEMEDPOSITIVE>\n              <LEDGERFROMITEM>No</LEDGERFROMITEM>\n              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>\n              <ISPARTYLEDGER>No</ISPARTYLEDGER>\n              <AMOUNT>{}{}</AMOUNT>\n            </ALLLEDGERENTRIES.LIST>",
                    sales_pos, tax_sign, tax_str
                ));
            } else if is_interstate {
                ledgers_xml.push(format!(
                    "            <ALLLEDGERENTRIES.LIST>\n              <LEDGERNAME>Output IGST</LEDGERNAME>\n              <ISDEEMEDPOSITIVE>{}</ISDEEMEDPOSITIVE>\n              <LEDGERFROMITEM>No</LEDGERFROMITEM>\n              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>\n              <ISPARTYLEDGER>No</ISPARTYLEDGER>\n              <AMOUNT>{}{}</AMOUNT>\n            </ALLLEDGERENTRIES.LIST>",
                    sales_pos, tax_sign, tax_str
                ));
            } else {
                let cgst_minor = tax_minor / 2;
                let sgst_minor = tax_minor - cgst_minor;
                let cgst_str = minor_to_decimal(cgst_minor, Some(rec_currency));
                let sgst_str = minor_to_decimal(sgst_minor, Some(rec_currency));
                ledgers_xml.push(format!(
                    "            <ALLLEDGERENTRIES.LIST>\n              <LEDGERNAME>Output CGST</LEDGERNAME>\n              <ISDEEMEDPOSITIVE>{}</ISDEEMEDPOSITIVE>\n              <LEDGERFROMITEM>No</LEDGERFROMITEM>\n              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>\n              <ISPARTYLEDGER>No</ISPARTYLEDGER>\n              <AMOUNT>{}{}</AMOUNT>\n            </ALLLEDGERENTRIES.LIST>",
                    sales_pos, tax_sign, cgst_str
                ));
                ledgers_xml.push(format!(
                    "            <ALLLEDGERENTRIES.LIST>\n              <LEDGERNAME>Output SGST</LEDGERNAME>\n              <ISDEEMEDPOSITIVE>{}</ISDEEMEDPOSITIVE>\n              <LEDGERFROMITEM>No</LEDGERFROMITEM>\n              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>\n              <ISPARTYLEDGER>No</ISPARTYLEDGER>\n              <AMOUNT>{}{}</AMOUNT>\n            </ALLLEDGERENTRIES.LIST>",
                    sales_pos, tax_sign, sgst_str
                ));
            }
        }

        if round_diff_minor != 0 {
            let signed_diff = if is_credit_note {
                -round_diff_minor
            } else {
                round_diff_minor
            };
            let pos = if signed_diff < 0 { "Yes" } else { "No" };
            let abs_str = minor_to_decimal(signed_diff.abs(), Some(rec_currency));
            let val_str = if signed_diff < 0 {
                format!("-{}", abs_str)
            } else {
                abs_str
            };
            ledgers_xml.push(format!(
                "            <ALLLEDGERENTRIES.LIST>\n              <LEDGERNAME>Round Off</LEDGERNAME>\n              <ISDEEMEDPOSITIVE>{}</ISDEEMEDPOSITIVE>\n              <LEDGERFROMITEM>No</LEDGERFROMITEM>\n              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>\n              <ISPARTYLEDGER>No</ISPARTYLEDGER>\n              <AMOUNT>{}</AMOUNT>\n            </ALLLEDGERENTRIES.LIST>",
                pos, val_str
            ));
        }

        let ledgers_content = ledgers_xml.join("\n");
        let sale_id = r.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let vch_type = if is_credit_note {
            "Credit Note"
        } else if r.get("kind").and_then(|s| s.as_str()) == Some("debit_note") {
            "Debit Note"
        } else {
            "Sales"
        };
        let trn_tag = if customer_trn.is_empty() {
            String::new()
        } else if is_uae {
            format!(
                "\n            <VATTINNUMBER>{}</VATTINNUMBER>",
                customer_trn
            )
        } else {
            format!("\n            <PARTYGSTIN>{}</PARTYGSTIN>", customer_trn)
        };

        let voucher = format!(
            "        <TALLYMESSAGE xmlns:UDF=\"TallyUDF\">\n          <VOUCHER VCHTYPE=\"{vch_type}\" ACTION=\"Create\" OBJVIEW=\"Invoice Voucher View\">\n            <DATE>{tally_date}</DATE>\n            <GUID>SOLOHQ-{sale_id}-{tally_date}</GUID>\n            <VOUCHERTYPENAME>{vch_type}</VOUCHERTYPENAME>\n            <VOUCHERNUMBER>{ref_no}</VOUCHERNUMBER>\n            <REFERENCE>{ref_no}</REFERENCE>\n            <PARTYLEDGERNAME>{party_ledger}</PARTYLEDGERNAME>\n            <BASICBASEPARTYNAME>{client_name}</BASICBASEPARTYNAME>{trn_tag}\n            <PERSISTEDVIEW>Invoice Voucher View</PERSISTEDVIEW>\n            <NARRATION>{note}</NARRATION>\n{ledgers_content}\n          </VOUCHER>\n        </TALLYMESSAGE>"
        );
        vouchers_xml.push(voucher);
    }

    let all_vouchers = vouchers_xml.join("\n");
    format!(
        "<ENVELOPE>\n  <HEADER>\n    <TALLYREQUEST>Import Data</TALLYREQUEST>\n  </HEADER>\n  <BODY>\n    <IMPORTDATA>\n      <REQUESTDESC>\n        <REPORTNAME>Vouchers</REPORTNAME>\n        <STATICVARIABLES>\n          <SVCURRENTCOMPANY>{}</SVCURRENTCOMPANY>\n        </STATICVARIABLES>\n      </REQUESTDESC>\n      <REQUESTDATA>\n{}\n      </REQUESTDATA>\n    </IMPORTDATA>\n  </BODY>\n</ENVELOPE>",
        safe_company, all_vouchers
    )
}
