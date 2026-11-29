"""CSV export helper: Excel-friendly framing, quoting, formula-injection protection, exact money."""
from __future__ import annotations

import asyncio
from decimal import Decimal

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.csv_export import csv_response, milli_to_decimal, minor_to_decimal, number_cell, phone_cell, safe_filename, sanitize_cell


def _client(filename="x.csv", header=("a", "b"), rows=()):
    app = FastAPI()

    @app.get("/csv")
    def _csv():
        return csv_response(filename, list(header), rows)

    return TestClient(app)


def test_response_headers_bom_crlf_and_content_type():
    res = _client("customers-2026-10-31.csv", ("Name", "Balance"), [["Asha", "10.00"], ["Ravi", "0.00"]]).get("/csv")
    assert res.status_code == 200
    assert res.headers["content-type"] == "text/csv; charset=utf-8"
    assert res.headers["content-disposition"] == 'attachment; filename="customers-2026-10-31.csv"'
    assert res.content.startswith(b"\xef\xbb\xbf")
    assert res.content.decode("utf-8-sig") == "Name,Balance\r\nAsha,10.00\r\nRavi,0.00\r\n"


def test_non_ascii_is_utf8():
    res = _client(rows=[["Zoë Ünal", "₹"]]).get("/csv")
    assert "Zoë Ünal,₹" in res.content.decode("utf-8")


def test_header_only_when_no_rows():
    assert _client(header=("a",), rows=[]).get("/csv").content.decode("utf-8-sig") == "a\r\n"


def test_rfc4180_quoting():
    assert sanitize_cell("a,b") == '"a,b"'
    assert sanitize_cell('say "hi"') == '"say ""hi"""'
    assert sanitize_cell("line1\nline2") == '"line1\nline2"'
    assert sanitize_cell("plain") == "plain"
    assert sanitize_cell(None) == ""


@pytest.mark.parametrize("cell", ["=1+1", "+SUM(A1)", "-2+3", "@cmd", "\tx", "\rx", '=HYPERLINK("http://evil","x")'])
def test_formula_prefixes_are_neutralised(cell):
    out = sanitize_cell(cell)
    assert out.lstrip('"').startswith("'" + cell[0])


def test_formula_injection_in_a_full_response():
    body = _client(rows=[["=cmd|' /C calc'!A0", "ok"]]).get("/csv").content.decode("utf-8-sig")
    assert body == "a,b\r\n'=cmd|' /C calc'!A0,ok\r\n"


def test_numbers_stay_numeric_negative_included():
    assert sanitize_cell(-250) == "-250"
    assert sanitize_cell(-2.5) == "-2.5"
    assert sanitize_cell(Decimal("-1.50")) == "-1.50"
    assert sanitize_cell(minor_to_decimal(-25000, "INR")) == "-250.00"
    assert sanitize_cell(number_cell("-3")) == "-3"
    assert sanitize_cell("-250.00") == "'-250.00"      # an untrusted string that merely looks numeric is still neutralised
    assert sanitize_cell(True) == "true"


def test_inner_formula_characters_and_a_leading_quote_are_left_alone():
    assert sanitize_cell("a=b") == "a=b"
    assert sanitize_cell("'=x") == "'=x"


@pytest.mark.parametrize("minor,currency,expected", [
    (12345, "INR", "123.45"), (5, "INR", "0.05"), (0, "USD", "0.00"), (-5, "USD", "-0.05"), (-12345, "₹", "-123.45"),
    (1234, "JPY", "1234"), (-1234, "JPY", "-1234"), (0, "JPY", "0"),
    (1234567, "KWD", "1234.567"), (5, "KWD", "0.005"), (-5, "BHD", "-0.005"), (1000, "OMR", "1.000"),
    (100, "XYZ", "1.00"), (100, None, "1.00"), (100, "$", "1.00"),
])
def test_minor_to_decimal_honours_currency_exponent(minor, currency, expected):
    assert minor_to_decimal(minor, currency) == expected


def test_minor_to_decimal_is_exact_for_huge_amounts():
    assert minor_to_decimal(900_719_925_474_099_301, "INR") == "9007199254740993.01"


@pytest.mark.parametrize("milli,expected", [(1500, "1.5"), (1000, "1"), (1, "0.001"), (-250, "-0.25"), (0, "0"), (12345, "12.345")])
def test_milli_to_decimal(milli, expected):
    assert milli_to_decimal(milli) == expected


@pytest.mark.parametrize("raw,expected", [
    ("customers-2026-10-31.csv", "customers-2026-10-31.csv"),
    ("../../etc/passwd", "passwd.csv"),
    ("", "export.csv"),
    ("report", "report.csv"),
])
def test_safe_filename(raw, expected):
    assert safe_filename(raw) == expected


def test_safe_filename_strips_quotes_newlines_and_non_ascii():
    name = safe_filename('a"b\r\nSet-Cookie: x.csv')
    assert all(ch not in name for ch in '"\r\n:; ')
    assert safe_filename("Zoë Ünal.csv").isascii()


def test_header_injection_through_filename_is_impossible():
    res = _client(filename='x"\r\nX-Evil: 1').get("/csv")
    assert "x-evil" not in {k.lower() for k in res.headers}
    assert "\r" not in res.headers["content-disposition"]


def test_async_rows_stream():
    async def rows():
        for i in range(3):
            yield [i, f"n{i}"]

    app = FastAPI()

    @app.get("/csv")
    def _csv():
        return csv_response("a.csv", ["i", "n"], rows())

    assert TestClient(app).get("/csv").content.decode("utf-8-sig") == "i,n\r\n0,n0\r\n1,n1\r\n2,n2\r\n"


def test_generators_are_consumed_lazily():
    seen = []

    def rows():
        for i in range(2):
            seen.append(i)
            yield [i]

    response = csv_response("a.csv", ["i"], rows())
    assert seen == []

    async def collect() -> bytes:
        out = b""
        async for chunk in response.body_iterator:
            out += chunk
        return out

    assert asyncio.run(collect()).decode("utf-8-sig") == "i\r\n0\r\n1\r\n"


# ------------------------------------------------------------------------------------------------------------ phone numbers

@pytest.mark.parametrize("phone", ["+91 98765 43210", "+1 (555) 010-0100", "+15550100", "+44-20-7946-0958"])
def test_a_plain_international_phone_is_written_as_a_text_literal_not_with_an_apostrophe(phone):
    out = sanitize_cell(phone_cell(phone))
    assert out == '"=""' + phone + '"""'                  # ="+91 98765 43210" inside RFC 4180 quotes: Excel shows the original text
    assert "'" not in out


@pytest.mark.parametrize("phone", ["555-0101", "98765 43210", "(555) 010-0100", "", None])
def test_other_clean_phones_are_left_exactly_as_they_were(phone):
    assert sanitize_cell(phone_cell(phone)) == ("" if phone is None else phone)


ATTACKS = ["+1+cmd|' /C calc'!A0", "=1+1", "+1\n", "+91 98765\n=1+1", "+SUM(1)", '+1"&HYPERLINK("x")', "+91 98765 43210;=1", "+", "++1",
           "-1+1", "@1", "+1\t", "+٣"]


@pytest.mark.parametrize("attack", ATTACKS)
def test_a_phone_field_that_is_not_a_plain_number_stays_neutralised(attack):
    assert type(phone_cell(attack)) is str                                   # never wrapped
    written = sanitize_cell(phone_cell(attack))
    assert '="' not in written.replace('""', "")                             # no text literal anywhere
    if attack.startswith(("=", "+", "-", "@", "\t", "\r")):
        assert written.lstrip('"').startswith("'")


def test_a_phone_cell_cannot_be_forged_into_a_payload():
    from app.csv_export import PhoneCell
    forged = PhoneCell('+1"&cmd')                                            # even a hand-made PhoneCell is re-checked when written
    assert sanitize_cell(forged) == '"\'+1""&cmd"'
