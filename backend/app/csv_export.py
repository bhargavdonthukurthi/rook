"""CSV exports that open correctly in Excel (retail data exports).

``csv_response`` turns a header and rows into a streaming ``text/csv; charset=utf-8`` attachment:

* a UTF-8 byte-order mark first, so Excel reads non-ASCII names as UTF-8 instead of the local code page;
* CRLF line endings and RFC 4180 quoting (a cell with a comma, quote, CR or LF is quoted, quotes are doubled);
* spreadsheet-formula injection protection (OWASP "CSV injection"): a *text* cell whose first character is ``=``, ``+``,
  ``-``, ``@``, TAB or CR is prefixed with a single quote, so Excel shows it as text instead of evaluating it.
  Numbers are written as numbers: ``int``, ``float`` and ``Decimal`` cells and the strings made by ``minor_to_decimal`` /
  ``milli_to_decimal`` / ``number_cell`` are trusted, because a negative balance such as ``-250.00`` must stay numeric.
* phone numbers (``phone_cell``): a value that is ONLY digits, spaces, ``(``, ``)``, ``-`` and an optional leading ``+`` is written as the
  spreadsheet text literal ``="+91 98765 43210"``, which Excel shows as exactly ``+91 98765 43210`` (the apostrophe prefix would show
  ``'+91 ...``). The strict pattern is what makes this safe: such a value cannot contain a quote, a letter or an operator, so it can
  never carry a payload. Anything else in a phone column (``+1+cmd|...``, ``=1+1``) keeps the apostrophe neutralisation.

Money is never a float: ``minor_to_decimal`` formats integer minor units with the currency's exponent (money.py): 0, 2 or 3 decimals.
"""
from __future__ import annotations

import re
from collections.abc import AsyncIterable, AsyncIterator, Iterable, Iterator, Sequence
from decimal import Decimal
from typing import Any

from fastapi.responses import StreamingResponse

from .money import currency_exponent, normalize_currency

BOM = "﻿"
EOL = "\r\n"
FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")
_UNSAFE_FILENAME = re.compile(r"[^A-Za-z0-9._-]+")


class NumberCell(str):
    """A formatted number that is trusted as numeric: never given the formula-injection prefix."""
    __slots__ = ()


def number_cell(text: str) -> NumberCell:
    return NumberCell(text)


_PHONE_RE = re.compile(r"\+?[0-9][0-9 ()\-]*")


class PhoneCell(str):
    """A phone number that matched ``_PHONE_RE``: written as a text literal so a leading ``+`` survives a spreadsheet."""
    __slots__ = ()


def phone_cell(value: Any) -> Any:
    """A `PhoneCell` when `value` is a plain phone number (strict full match, so no payload fits), else the value unchanged (and so
    neutralised like any other text, and "" stays ""). Only a leading ``+`` needs this: digits-first numbers are not formulas."""
    text = "" if value is None else str(value)
    if text.startswith("+") and _PHONE_RE.fullmatch(text):
        return PhoneCell(text)
    return value


def minor_to_decimal(minor: int, currency: str | None) -> str:
    """Integer minor units as an exact decimal string for the currency, e.g. 12345 INR -> '123.45', 1234567 KWD -> '1234.567'.

    ``currency`` may be an ISO code or the symbol an organization stores; unknown values use two decimals.
    """
    exponent = currency_exponent(normalize_currency(currency) or currency)
    value = int(minor)
    sign = "-" if value < 0 else ""
    digits = abs(value)
    if exponent == 0:
        return NumberCell(f"{sign}{digits}")
    whole, fraction = divmod(digits, 10 ** exponent)
    return NumberCell(f"{sign}{whole}.{fraction:0{exponent}d}")


def milli_to_decimal(milli: int) -> str:
    """Thousandths (stock and goods quantities, ``*_milli``) as an exact decimal with trailing zeros dropped, e.g. 1500 -> '1.5'."""
    value = int(milli)
    sign = "-" if value < 0 else ""
    whole, fraction = divmod(abs(value), 1000)
    if not fraction:
        return NumberCell(f"{sign}{whole}")
    return NumberCell(f"{sign}{whole}.{fraction:03d}".rstrip("0"))


def safe_filename(filename: str) -> str:
    """An ASCII-only name that cannot break out of the header or the download folder."""
    name = str(filename or "").replace("\\", "/").rsplit("/", 1)[-1]
    name = name.encode("ascii", "ignore").decode("ascii")
    name = _UNSAFE_FILENAME.sub("-", name).strip(".-") or "export"
    return name if name.lower().endswith(".csv") else f"{name}.csv"


def sanitize_cell(value: Any) -> str:
    """One cell as text, neutralising spreadsheet formulas and applying RFC 4180 quoting."""
    if value is None:
        return ""
    if isinstance(value, bool):
        text = "true" if value else "false"
    elif isinstance(value, (int, float, Decimal)):
        text = str(value)
    else:
        text = str(value)
        if isinstance(value, PhoneCell) and _PHONE_RE.fullmatch(text):      # re-checked here: a PhoneCell can never carry anything else
            text = f'="{text}"'
        elif not isinstance(value, NumberCell) and text.startswith(FORMULA_PREFIXES):
            text = "'" + text
    if any(ch in text for ch in (",", '"', "\r", "\n")):
        text = '"' + text.replace('"', '""') + '"'
    return text


def format_row(cells: Sequence[Any]) -> str:
    return ",".join(sanitize_cell(cell) for cell in cells) + EOL


def _lines(header: Sequence[str], rows: Iterable[Sequence[Any]]) -> Iterator[bytes]:
    yield (BOM + format_row(header)).encode("utf-8")
    for row in rows:
        yield format_row(row).encode("utf-8")


async def _alines(header: Sequence[str], rows: AsyncIterable[Sequence[Any]]) -> AsyncIterator[bytes]:
    yield (BOM + format_row(header)).encode("utf-8")
    async for row in rows:
        yield format_row(row).encode("utf-8")


def csv_response(filename: str, header: list[str], rows: Iterable[Sequence[Any]] | AsyncIterable[Sequence[Any]]) -> StreamingResponse:
    """A streaming CSV download. ``rows`` may be a list, a generator or an async generator."""
    body = _alines(header, rows) if isinstance(rows, AsyncIterable) else _lines(header, rows)
    return StreamingResponse(
        body,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{safe_filename(filename)}"', "Cache-Control": "no-store"},
    )
