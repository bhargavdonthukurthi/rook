"""Tally Prime XML export generator for sales vouchers.

Produces standard Tally XML compliant with Tally.ERP 9 and Tally Prime XML import specification.
Allows Indian and global businesses to import sales vouchers directly into Tally with zero manual entry.
"""
from __future__ import annotations

import re
from decimal import Decimal
from typing import Any
from xml.sax.saxutils import escape


def _fmt_date(date_str: str | None) -> str:
    """Format YYYY-MM-DD to YYYYMMDD for Tally."""
    if not date_str:
        return ""
    return str(date_str)[:10].replace("-", "")


def _extract_tag(note: str | None, tag: str) -> str:
    """Extract a tag like 'Outlet: North' or 'Salesperson: Alice' from a sale note."""
    if not note:
        return ""
    pattern = re.compile(rf"(?:^|·|\s){tag}:\s*([^·]+)", re.IGNORECASE)
    match = pattern.search(note)
    return match.group(1).strip() if match else ""


def build_tally_sales_xml(
    company_name: str,
    currency: str,
    sales_records: list[dict[str, Any]],
) -> str:
    """Build a complete Tally XML import envelope for Sales vouchers."""
    safe_company = escape(company_name or "SoloHQ Organization")
    vouchers_xml: list[str] = []

    for r in sales_records:
        if r.get("status") == "void":
            continue

        raw_date = r.get("entry_date") or ""
        tally_date = _fmt_date(raw_date)
        ref_no = escape(str(r.get("reference_no") or ""))
        client_name = escape(str(r.get("client_name") or "Cash Customer"))
        note = escape(str(r.get("note") or ""))
        is_cash = bool(r.get("is_cash_sale"))
        party_ledger = client_name if not is_cash else (f"Cash - {client_name}" if client_name != "Cash Customer" else "Cash")

        total_minor = int(r.get("amount_minor") or 0)
        total_amt = Decimal(total_minor) / Decimal(100)

        tax_minor = int(r.get("tax_minor") or 0)
        tax_amt = Decimal(tax_minor) / Decimal(100)

        subtotal_minor = int(r.get("subtotal_minor") or (total_minor - tax_minor))
        subtotal_amt = Decimal(subtotal_minor) / Decimal(100)

        # Check for Inter-State GST tag
        raw_note = str(r.get("note") or "")
        is_interstate = bool(re.search(r"Inter-State", raw_note, re.IGNORECASE))

        # Ledger entries
        ledgers_xml: list[str] = []

        # 1. Party Ledger (Debtor/Cash): Debit (represented in Tally as negative amount)
        ledgers_xml.append(f"""            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>{party_ledger}</LEDGERNAME>
              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
              <LEDGERFROMITEM>No</LEDGERFROMITEM>
              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>
              <ISPARTYLEDGER>Yes</ISPARTYLEDGER>
              <AMOUNT>-{total_amt:.2f}</AMOUNT>
            </ALLLEDGERENTRIES.LIST>""")

        # 2. Sales Account: Credit (positive amount in Tally)
        ledgers_xml.append(f"""            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Sales Account</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <LEDGERFROMITEM>No</LEDGERFROMITEM>
              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>
              <ISPARTYLEDGER>No</ISPARTYLEDGER>
              <AMOUNT>{subtotal_amt:.2f}</AMOUNT>
            </ALLLEDGERENTRIES.LIST>""")

        # 3. Tax Ledgers (CGST + SGST or IGST)
        if tax_minor > 0:
            if is_interstate:
                ledgers_xml.append(f"""            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Output IGST</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <LEDGERFROMITEM>No</LEDGERFROMITEM>
              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>
              <ISPARTYLEDGER>No</ISPARTYLEDGER>
              <AMOUNT>{tax_amt:.2f}</AMOUNT>
            </ALLLEDGERENTRIES.LIST>""")
            else:
                cgst_amt = (Decimal(tax_minor // 2) / Decimal(100)).quantize(Decimal("0.01"))
                sgst_amt = (tax_amt - cgst_amt).quantize(Decimal("0.01"))
                ledgers_xml.append(f"""            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Output CGST</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <LEDGERFROMITEM>No</LEDGERFROMITEM>
              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>
              <ISPARTYLEDGER>No</ISPARTYLEDGER>
              <AMOUNT>{cgst_amt:.2f}</AMOUNT>
            </ALLLEDGERENTRIES.LIST>""")
                ledgers_xml.append(f"""            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Output SGST</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <LEDGERFROMITEM>No</LEDGERFROMITEM>
              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>
              <ISPARTYLEDGER>No</ISPARTYLEDGER>
              <AMOUNT>{sgst_amt:.2f}</AMOUNT>
            </ALLLEDGERENTRIES.LIST>""")

        # 4. Round-off adjustment if taxable + tax != total
        calculated_total = subtotal_amt + tax_amt
        diff = (total_amt - calculated_total).quantize(Decimal("0.01"))
        if diff != Decimal("0.00"):
            pos = "Yes" if diff < 0 else "No"
            round_amt = abs(diff)
            ledgers_xml.append(f"""            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>Round Off</LEDGERNAME>
              <ISDEEMEDPOSITIVE>{pos}</ISDEEMEDPOSITIVE>
              <LEDGERFROMITEM>No</LEDGERFROMITEM>
              <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>
              <ISPARTYLEDGER>No</ISPARTYLEDGER>
              <AMOUNT>{round_amt:.2f}</AMOUNT>
            </ALLLEDGERENTRIES.LIST>""")

        ledgers_content = "\n".join(ledgers_xml)

        voucher = f"""        <TALLYMESSAGE xmlns:UDF="TallyUDF">
          <VOUCHER VCHTYPE="Sales" ACTION="Create" OBJVIEW="Invoice Voucher View">
            <DATE>{tally_date}</DATE>
            <GUID>SOLOHQ-{r.get('id')}-{tally_date}</GUID>
            <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
            <VOUCHERNUMBER>{ref_no}</VOUCHERNUMBER>
            <REFERENCE>{ref_no}</REFERENCE>
            <PARTYLEDGERNAME>{party_ledger}</PARTYLEDGERNAME>
            <BASICBASEPARTYNAME>{client_name}</BASICBASEPARTYNAME>
            <PERSISTEDVIEW>Invoice Voucher View</PERSISTEDVIEW>
            <NARRATION>{note}</NARRATION>
{ledgers_content}
          </VOUCHER>
        </TALLYMESSAGE>"""
        vouchers_xml.append(voucher)

    all_vouchers = "\n".join(vouchers_xml)

    return f"""<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Import Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>Vouchers</REPORTNAME>
        <STATICVARIABLES>
          <SVCURRENTCOMPANY>{safe_company}</SVCURRENTCOMPANY>
        </STATICVARIABLES>
      </REQUESTDESC>
      <REQUESTDATA>
{all_vouchers}
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>
"""
