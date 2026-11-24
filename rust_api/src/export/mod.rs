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
    let exponent = match currency.unwrap_or("").to_uppercase().as_str() {
        "BHD" | "JOD" | "KWD" | "OMR" | "TND" => 3,
        "JPY" | "KRW" | "VND" | "CLP" | "PYG" | "UGX" | "RWF" => 0,
        _ => 2,
    };

    let sign = if minor < 0 { "-" } else { "" };
    let abs_val = minor.abs();

    if exponent == 0 {
        format!("{}{}", sign, abs_val)
    } else {
        let factor = 10_i64.pow(exponent as u32);
        let whole = abs_val / factor;
        let frac = abs_val % factor;
        format!("{}{}.{:0width$}", sign, whole, frac, width = exponent)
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

/// Build standard Tally Prime XML import envelope for Sales vouchers
pub fn build_tally_sales_xml(
    company_name: &str,
    _currency: &str,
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

        let raw_date = r.get("entry_date").and_then(|s| s.as_str()).unwrap_or("");
        let tally_date = fmt_tally_date(raw_date);
        let ref_no = escape_xml(r.get("reference_no").and_then(|s| s.as_str()).unwrap_or(""));
        let client_name = escape_xml(
            r.get("client_name")
                .and_then(|s| s.as_str())
                .unwrap_or("Cash Customer"),
        );
        let note = escape_xml(r.get("note").and_then(|s| s.as_str()).unwrap_or(""));
        let is_cash = r
            .get("is_cash_sale")
            .and_then(|b| b.as_bool())
            .unwrap_or(false);

        let party_ledger = if !is_cash {
            client_name.clone()
        } else if client_name != "Cash Customer" {
            format!("Cash - {}", client_name)
        } else {
            "Cash".to_string()
        };

        let total_minor = r.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let total_amt = (total_minor as f64) / 100.0;

        let tax_minor = r.get("tax_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let tax_amt = (tax_minor as f64) / 100.0;

        let subtotal_minor = r
            .get("subtotal_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(total_minor - tax_minor);
        let subtotal_amt = (subtotal_minor as f64) / 100.0;

        let raw_note = r.get("note").and_then(|s| s.as_str()).unwrap_or("");
        let is_interstate = raw_note.to_lowercase().contains("inter-state");

        let mut ledgers_xml = Vec::new();

        // 1. Party Ledger (Debtor/Cash): Debit (negative in Tally)
        ledgers_xml.push(format!(
            "            <ALLLEDGERENTRIES.LIST>\n              <LEDGERNAME>{}</LEDGERNAME>\n              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>\n              <LEDGERFROMITEM>No</LEDGERFROMITEM>\n              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>\n              <ISPARTYLEDGER>Yes</ISPARTYLEDGER>\n              <AMOUNT>-{:.2}</AMOUNT>\n            </ALLLEDGERENTRIES.LIST>",
            party_ledger, total_amt
        ));

        // 2. Sales Account: Credit (positive in Tally)
        ledgers_xml.push(format!(
            "            <ALLLEDGERENTRIES.LIST>\n              <LEDGERNAME>Sales Account</LEDGERNAME>\n              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>\n              <LEDGERFROMITEM>No</LEDGERFROMITEM>\n              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>\n              <ISPARTYLEDGER>No</ISPARTYLEDGER>\n              <AMOUNT>{:.2}</AMOUNT>\n            </ALLLEDGERENTRIES.LIST>",
            subtotal_amt
        ));

        // 3. Tax Ledgers
        if tax_minor > 0 {
            if is_interstate {
                ledgers_xml.push(format!(
                    "            <ALLLEDGERENTRIES.LIST>\n              <LEDGERNAME>Output IGST</LEDGERNAME>\n              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>\n              <LEDGERFROMITEM>No</LEDGERFROMITEM>\n              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>\n              <ISPARTYLEDGER>No</ISPARTYLEDGER>\n              <AMOUNT>{:.2}</AMOUNT>\n            </ALLLEDGERENTRIES.LIST>",
                    tax_amt
                ));
            } else {
                let cgst_minor = tax_minor / 2;
                let sgst_minor = tax_minor - cgst_minor;
                let cgst_amt = (cgst_minor as f64) / 100.0;
                let sgst_amt = (sgst_minor as f64) / 100.0;
                ledgers_xml.push(format!(
                    "            <ALLLEDGERENTRIES.LIST>\n              <LEDGERNAME>Output CGST</LEDGERNAME>\n              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>\n              <LEDGERFROMITEM>No</LEDGERFROMITEM>\n              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>\n              <ISPARTYLEDGER>No</ISPARTYLEDGER>\n              <AMOUNT>{:.2}</AMOUNT>\n            </ALLLEDGERENTRIES.LIST>",
                    cgst_amt
                ));
                ledgers_xml.push(format!(
                    "            <ALLLEDGERENTRIES.LIST>\n              <LEDGERNAME>Output SGST</LEDGERNAME>\n              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>\n              <LEDGERFROMITEM>No</LEDGERFROMITEM>\n              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>\n              <ISPARTYLEDGER>No</ISPARTYLEDGER>\n              <AMOUNT>{:.2}</AMOUNT>\n            </ALLLEDGERENTRIES.LIST>",
                    sgst_amt
                ));
            }
        }

        // 4. Round Off adjustment if needed
        let calculated = subtotal_amt + tax_amt;
        let diff = ((total_amt - calculated) * 100.0).round() / 100.0;
        if diff.abs() >= 0.005 {
            let pos = if diff < 0.0 { "Yes" } else { "No" };
            let round_amt = diff.abs();
            ledgers_xml.push(format!(
                "            <ALLLEDGERENTRIES.LIST>\n              <LEDGERNAME>Round Off</LEDGERNAME>\n              <ISDEEMEDPOSITIVE>{}</ISDEEMEDPOSITIVE>\n              <LEDGERFROMITEM>No</LEDGERFROMITEM>\n              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>\n              <ISPARTYLEDGER>No</ISPARTYLEDGER>\n              <AMOUNT>{:.2}</AMOUNT>\n            </ALLLEDGERENTRIES.LIST>",
                pos, round_amt
            ));
        }

        let ledgers_content = ledgers_xml.join("\n");
        let sale_id = r.get("id").and_then(|v| v.as_i64()).unwrap_or(0);

        let voucher = format!(
            "        <TALLYMESSAGE xmlns:UDF=\"TallyUDF\">\n          <VOUCHER VCHTYPE=\"Sales\" ACTION=\"Create\" OBJVIEW=\"Invoice Voucher View\">\n            <DATE>{}</DATE>\n            <GUID>SOLOHQ-{}-{}</GUID>\n            <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>\n            <VOUCHERNUMBER>{}</VOUCHERNUMBER>\n            <REFERENCE>{}</REFERENCE>\n            <PARTYLEDGERNAME>{}</PARTYLEDGERNAME>\n            <BASICBASEPARTYNAME>{}</BASICBASEPARTYNAME>\n            <PERSISTEDVIEW>Invoice Voucher View</PERSISTEDVIEW>\n            <NARRATION>{}</NARRATION>\n{}\n          </VOUCHER>\n        </TALLYMESSAGE>",
            tally_date,
            sale_id,
            tally_date,
            ref_no,
            ref_no,
            party_ledger,
            client_name,
            note,
            ledgers_content
        );
        vouchers_xml.push(voucher);
    }

    let all_vouchers = vouchers_xml.join("\n");
    format!(
        "<ENVELOPE>\n  <HEADER>\n    <TALLYREQUEST>Import Data</TALLYREQUEST>\n  </HEADER>\n  <BODY>\n    <IMPORTDATA>\n      <REQUESTDESC>\n        <REPORTNAME>Vouchers</REPORTNAME>\n        <STATICVARIABLES>\n          <SVCURRENTCOMPANY>{}</SVCURRENTCOMPANY>\n        </STATICVARIABLES>\n      </REQUESTDESC>\n      <REQUESTDATA>\n{}\n      </REQUESTDATA>\n    </IMPORTDATA>\n  </BODY>\n</ENVELOPE>",
        safe_company, all_vouchers
    )
}
