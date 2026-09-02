import json

from app.domain import document_item_json
from app.schemas import DocumentPayload


def test_standard_line_items_are_totalled_server_side() -> None:
    payload = DocumentPayload.model_validate({
        "kind": "invoice", "issue_date": "2026-01-01T00:00:00Z", "tax_percent": 10,
        "items": [{"description": "Design", "quantity": 2, "unit_price": 125.5, "type": "standard"},
                  {"description": "Note", "type": "descriptionOnly"}],
    })
    encoded, subtotal = document_item_json(payload)
    assert subtotal == 251
    assert json.loads(encoded)[0]["unitPrice"] == 125.5


def test_custom_table_subtotal_uses_configured_amount_column() -> None:
    payload = DocumentPayload.model_validate({
        "kind": "quote", "issue_date": "2026-01-01T00:00:00Z",
        "custom_table": {"headers": ["Name", "Amount"], "rows": [["A", "₹100.25"], ["B", "24.75"]], "amount_column_index": 1},
    })
    encoded, subtotal = document_item_json(payload)
    assert subtotal == 125
    assert json.loads(encoded)["isCustomTable"] is True


def test_custom_table_sizing_fields_round_trip() -> None:
    payload = DocumentPayload.model_validate({
        "kind": "quote", "issue_date": "2026-01-01T00:00:00Z",
        "custom_table": {
            "headers": ["Name", "Amount"], "rows": [["A", "100"]],
            "amount_column_index": 1, "column_widths": [120.0, 80.0], "row_heights": [40.0],
        },
    })
    encoded, _ = document_item_json(payload)
    decoded = json.loads(encoded)
    assert decoded["columnWidths"] == [120.0, 80.0]
    assert decoded["rowHeights"] == [40.0]


def test_custom_table_sizing_fields_default_to_null() -> None:
    payload = DocumentPayload.model_validate({
        "kind": "quote", "issue_date": "2026-01-01T00:00:00Z",
        "custom_table": {"headers": ["Name", "Amount"], "rows": [["A", "100"]], "amount_column_index": 1},
    })
    encoded, _ = document_item_json(payload)
    decoded = json.loads(encoded)
    assert decoded["columnWidths"] is None
    assert decoded["rowHeights"] is None


def test_custom_table_multi_block_fields_round_trip() -> None:
    payload = DocumentPayload.model_validate({
        "kind": "quote", "issue_date": "2026-01-01T00:00:00Z",
        "custom_table": {
            "headers": ["Name", "Amount"], "rows": [["A", "100"]],
            "amount_column_index": 1, "label": "Materials", "show_subtotal": True, "show_total": False,
        },
        "additional_tables": [
            {"headers": ["Name", "Amount"], "rows": [["B", "50"]], "amount_column_index": 1,
             "label": "Labor", "show_subtotal": True, "show_total": True},
        ],
    })
    encoded, subtotal = document_item_json(payload)
    decoded = json.loads(encoded)
    assert decoded["label"] == "Materials"
    assert decoded["showSubtotal"] is True
    assert decoded["showTotal"] is False
    assert len(decoded["additionalTables"]) == 1
    assert decoded["additionalTables"][0]["label"] == "Labor"
    assert decoded["additionalTables"][0]["showTotal"] is True
    assert subtotal == 150


def test_custom_table_subtotal_sums_across_additional_tables() -> None:
    payload = DocumentPayload.model_validate({
        "kind": "invoice", "issue_date": "2026-01-01T00:00:00Z",
        "custom_table": {"headers": ["Name", "Amount"], "rows": [["A", "100"], ["B", "50"]], "amount_column_index": 1},
        "additional_tables": [
            {"headers": ["Name", "Amount"], "rows": [["C", "25"]], "amount_column_index": 1},
            {"headers": ["Name", "Amount"], "rows": [["D", "10"], ["E", "5"]], "amount_column_index": 1},
        ],
    })
    _, subtotal = document_item_json(payload)
    assert subtotal == 190


def test_custom_table_multi_block_fields_default_for_backward_compat() -> None:
    payload = DocumentPayload.model_validate({
        "kind": "quote", "issue_date": "2026-01-01T00:00:00Z",
        "custom_table": {"headers": ["Name", "Amount"], "rows": [["A", "100"]], "amount_column_index": 1},
    })
    encoded, _ = document_item_json(payload)
    decoded = json.loads(encoded)
    assert decoded["label"] is None
    assert decoded["showSubtotal"] is True
    assert decoded["showTotal"] is True
    assert decoded["additionalTables"] is None


import pytest
from fastapi import HTTPException
from app.settings import Settings
from app.turso import TursoPipelineClient


@pytest.mark.asyncio
async def test_turso_client_raises_503_when_unconfigured() -> None:
    settings = Settings(turso_url="", turso_auth_token="")
    client = TursoPipelineClient(settings)
    assert not client.configured
    with pytest.raises(HTTPException) as exc_info:
        await client.query("SELECT 1")
    assert exc_info.value.status_code == 503
    await client.close()

