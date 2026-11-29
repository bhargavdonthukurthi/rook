"""Structure check for a saved document template canvas (the frontend's layoutSchemaV2), run on create and update.

Lenient on purpose: unknown keys are always allowed (a newer web app may add fields an older server has never heard of), and only
the fields listed here are type-checked. It exists to keep obviously broken or unsafe canvases (wrong shape, runaway nesting, huge
strings, `javascript:` links, big embedded images) out of the library, never to second-guess a design the editor can produce:
`tests/fixtures/template_designs.json` holds every built-in design and `test_document_template_versions.py` asserts each one passes.
"""
from __future__ import annotations

import re
from typing import Any

# Keep these two lists in step with frontend/src/features/documents/templates/types/template-schema.ts
# (DOCUMENT_KINDS at the top of the file; the block `type` literals / `templateBlockSchema` near the end of the block definitions).
SCHEMA_KINDS = (
    "quote", "tax_invoice", "ipc_payment_app", "purchase_order", "delivery_note",
    "subcontract_agreement", "completion_certificate", "offer_letter", "noc_letter",
)
BLOCK_TYPES = (
    "company_header", "document_title", "party_card", "key_value_grid", "rich_text_section", "dynamic_table", "waterfall_totals",
    "signature_matrix", "bank_details", "payment_terms", "text", "image", "divider", "spacer",
)
PAGE_SIZES = ("A4", "LETTER")
URL_KEYS = frozenset({"url", "backgroundStationeryUrl", "backgroundWatermarkUrl"})   # plus any key ending in "Url"

MAX_ROWS = 200
MAX_COLUMNS = 6
MAX_DEPTH = 12                  # nesting of objects/lists, the schema itself being level 1
MAX_HTML_CHARS = 20000          # `contentHtml`
MAX_STRING_CHARS = 2000         # every other string
MAX_DATA_URL_CHARS = 20 * 1024
MAX_PROBLEMS = 10

_SCHEME = re.compile(r"^([a-z][a-z0-9+.\-]*):")
_DATA_IMAGE = re.compile(r"^data:image/[a-z0-9.+\-]+[;,]")


class _Problems:
    def __init__(self) -> None:
        self.items: list[str] = []

    @property
    def full(self) -> bool:
        return len(self.items) >= MAX_PROBLEMS

    def add(self, message: str) -> None:
        if not self.full:
            self.items.append(message)


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _depth(value: Any) -> int:
    deepest, stack = 0, [(value, 1)]
    while stack:
        node, level = stack.pop()
        if isinstance(node, dict):
            children = node.values()
        elif isinstance(node, list):
            children = node
        else:
            continue
        deepest = max(deepest, level)
        if deepest > MAX_DEPTH:
            return deepest
        stack.extend((child, level + 1) for child in children)
    return deepest


def _url_problem(text: str) -> str | None:
    value = text.strip()
    if not value:
        return None
    probe = re.sub(r"[\x00-\x20]", "", value).lower()           # browsers ignore tabs and newlines inside a scheme
    if probe.startswith("data:"):
        if not _DATA_IMAGE.match(probe):
            return "is a data: link that is not an image"
        if len(value) > MAX_DATA_URL_CHARS:
            return f"is an embedded image larger than {MAX_DATA_URL_CHARS // 1024} KB"
        return None
    scheme = _SCHEME.match(probe)
    if scheme and scheme.group(1) not in ("http", "https"):
        return "must be an http(s) link or a relative path"
    if len(value) > MAX_STRING_CHARS:
        return f"is longer than {MAX_STRING_CHARS} characters"
    return None


def _walk_strings(value: Any, path: str, key: str | None, problems: _Problems) -> None:
    if problems.full:
        return
    if isinstance(value, dict):
        for child_key, child in value.items():
            _walk_strings(child, f"{path}.{child_key}" if path else str(child_key), str(child_key), problems)
    elif isinstance(value, list):
        for index, child in enumerate(value):
            _walk_strings(child, f"{path}[{index}]", key, problems)
    elif isinstance(value, str):
        if key is not None and (key in URL_KEYS or key.endswith("Url")):
            issue = _url_problem(value)
            if issue:
                problems.add(f"{path} {issue}")
        else:
            limit = MAX_HTML_CHARS if key == "contentHtml" else MAX_STRING_CHARS
            if len(value) > limit:
                problems.add(f"{path} is longer than {limit} characters")
    elif key is not None and (key in URL_KEYS or key.endswith("Url")) and value is not None:
        problems.add(f"{path} must be text")


def _check_page_config(page: Any, problems: _Problems) -> None:
    if not isinstance(page, dict):
        problems.add("pageConfig must be an object")
        return
    size = page.get("size")
    if size is not None and size not in PAGE_SIZES:
        problems.add(f"pageConfig.size must be one of {', '.join(PAGE_SIZES)}")
    if "isPreprintedLetterhead" in page and not isinstance(page["isPreprintedLetterhead"], bool):
        problems.add("pageConfig.isPreprintedLetterhead must be true or false")
    if "watermark" in page and page["watermark"] is not None and not isinstance(page["watermark"], dict):
        problems.add("pageConfig.watermark must be an object")
    margins = page.get("marginsMm")
    if margins is not None:
        if not isinstance(margins, dict):
            problems.add("pageConfig.marginsMm must be an object")
        else:
            for side, amount in margins.items():
                if not _is_number(amount) or not 0 <= amount <= 50:
                    problems.add(f"pageConfig.marginsMm.{side} must be a number from 0 to 50")


def _check_rows(rows: Any, problems: _Problems) -> None:
    if not isinstance(rows, list):
        problems.add("rows must be a list")
        return
    if len(rows) > MAX_ROWS:
        problems.add(f"rows can hold at most {MAX_ROWS} rows (got {len(rows)})")
    for r, row in enumerate(rows[:MAX_ROWS]):
        if problems.full:
            return
        where = f"rows[{r}]"
        if not isinstance(row, dict):
            problems.add(f"{where} must be an object")
            continue
        for flag in ("visible", "pageBreakBefore"):
            if flag in row and not isinstance(row[flag], bool):
                problems.add(f"{where}.{flag} must be true or false")
        columns = row.get("columns")
        if not isinstance(columns, list) or not 1 <= len(columns) <= MAX_COLUMNS:
            problems.add(f"{where}.columns must be a list of 1 to {MAX_COLUMNS} columns")
            continue
        for c, column in enumerate(columns):
            spot = f"{where}.columns[{c}]"
            if not isinstance(column, dict):
                problems.add(f"{spot} must be an object")
                continue
            if not _is_number(column.get("widthPct")) or not 5 <= column["widthPct"] <= 100:
                problems.add(f"{spot}.widthPct must be a number from 5 to 100")
            block = column.get("block")
            if not isinstance(block, dict):
                problems.add(f"{spot}.block must be an object")
            elif block.get("type") not in BLOCK_TYPES:
                problems.add(f"{spot}.block.type is not a known block type")


def validate_template_schema(schema: Any) -> list[str]:
    """Returns plain-language problems (at most 10; empty means the canvas is acceptable)."""
    if not isinstance(schema, dict):
        return ["schema must be an object"]
    problems = _Problems()
    if _depth(schema) > MAX_DEPTH:
        return [f"schema is nested more than {MAX_DEPTH} levels deep"]
    version = schema.get("version")
    if type(version) is not int or version != 2:
        problems.add("version must be 2")
    if schema.get("kind") not in SCHEMA_KINDS:
        problems.add(f"kind must be one of {', '.join(SCHEMA_KINDS)}")
    if "pageConfig" in schema:
        _check_page_config(schema["pageConfig"], problems)
    if "brandConfig" in schema and not isinstance(schema["brandConfig"], dict):
        problems.add("brandConfig must be an object")
    for key in ("signers", "fields"):
        if key in schema and not isinstance(schema[key], list):
            problems.add(f"{key} must be a list")
    if "rows" not in schema:
        problems.add("rows is required")
    else:
        _check_rows(schema["rows"], problems)
    _walk_strings(schema, "", None, problems)
    return problems.items
