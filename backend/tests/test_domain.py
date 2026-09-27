import json

from app.domain import compute_document_totals, document_item_json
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
            "boxed_total": True,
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
    assert decoded["boxedTotal"] is True
    assert len(decoded["additionalTables"]) == 1
    assert decoded["additionalTables"][0]["label"] == "Labor"
    assert decoded["additionalTables"][0]["showTotal"] is True
    assert decoded["additionalTables"][0]["boxedTotal"] is False
    assert subtotal == 150


def test_custom_table_styling_and_merge_fields_round_trip() -> None:
    payload = DocumentPayload.model_validate({
        "kind": "quote", "issue_date": "2026-01-01T00:00:00Z",
        "custom_table": {
            "headers": ["Name", "Amount"], "rows": [["A", "100"]],
            "amount_column_index": 1,
            "font_size": 9.5,
            "cell_padding": 4.0,
            "orientation": "landscape",
            "center_merged_cells": False,
        },
    })
    encoded, _ = document_item_json(payload)
    decoded = json.loads(encoded)
    assert decoded["fontSize"] == 9.5
    assert decoded["cellPadding"] == 4.0
    assert decoded["orientation"] == "landscape"
    assert decoded["centerMergedCells"] is False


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
    assert decoded["boxedTotal"] is False
    assert decoded["additionalTables"] is None


def test_compute_document_totals_backward_compat_when_new_fields_are_zero() -> None:
    payload = DocumentPayload.model_validate({
        "kind": "invoice", "issue_date": "2026-01-01T00:00:00Z", "tax_percent": 10,
    })
    tax, total, retention_amount, balance_due = compute_document_totals(200, payload)
    assert tax == 20
    assert total == 220
    assert retention_amount == 0
    assert balance_due == 220


def test_compute_document_totals_applies_percent_discount_before_tax() -> None:
    payload = DocumentPayload.model_validate({
        "kind": "invoice", "issue_date": "2026-01-01T00:00:00Z", "tax_percent": 10,
        "discount_value": 10, "discount_is_percent": True,
    })
    tax, total, _, _ = compute_document_totals(200, payload)
    assert tax == 18
    assert total == 198


def test_compute_document_totals_applies_flat_discount() -> None:
    payload = DocumentPayload.model_validate({
        "kind": "quote", "issue_date": "2026-01-01T00:00:00Z",
        "discount_value": 30, "discount_is_percent": False,
    })
    _, total, _, _ = compute_document_totals(100, payload)
    assert total == 70


def test_compute_document_totals_adds_shipping_adjustment_and_round_off() -> None:
    payload = DocumentPayload.model_validate({
        "kind": "quote", "issue_date": "2026-01-01T00:00:00Z",
        "shipping_charges": 15, "adjustment": -5, "round_off": 0.25,
    })
    _, total, _, _ = compute_document_totals(100, payload)
    assert total == 110.25


def test_custom_table_auto_amount_computes_from_quantity_and_rate() -> None:
    payload = DocumentPayload.model_validate({
        "kind": "quote", "issue_date": "2026-01-01T00:00:00Z",
        "custom_table": {
            "headers": ["#", "Item", "Quantity", "Rate", "Amount"],
            "rows": [["1", "Widget", "3", "10", "999"], ["2", "Gadget", "2", "5.5", "0"]],
            "amount_column_index": 4, "quantity_column_index": 2, "rate_column_index": 3,
        },
    })
    _, subtotal = document_item_json(payload)
    assert subtotal == 41


def test_custom_table_auto_amount_falls_back_when_only_one_column_set() -> None:
    payload = DocumentPayload.model_validate({
        "kind": "quote", "issue_date": "2026-01-01T00:00:00Z",
        "custom_table": {
            "headers": ["Item", "Quantity", "Amount"],
            "rows": [["Widget", "3", "50"]],
            "amount_column_index": 2, "quantity_column_index": 1,
        },
    })
    _, subtotal = document_item_json(payload)
    assert subtotal == 50


def test_custom_table_auto_amount_falls_back_when_same_column() -> None:
    payload = DocumentPayload.model_validate({
        "kind": "quote", "issue_date": "2026-01-01T00:00:00Z",
        "custom_table": {
            "headers": ["Item", "Rate", "Amount"],
            "rows": [["Widget", "10", "50"]],
            "amount_column_index": 2, "quantity_column_index": 1, "rate_column_index": 1,
        },
    })
    _, subtotal = document_item_json(payload)
    assert subtotal == 50


def test_custom_table_auto_amount_treats_blank_cell_as_zero() -> None:
    payload = DocumentPayload.model_validate({
        "kind": "quote", "issue_date": "2026-01-01T00:00:00Z",
        "custom_table": {
            "headers": ["Item", "Quantity", "Rate", "Amount"],
            "rows": [["Widget", "", "10", ""]],
            "amount_column_index": 3, "quantity_column_index": 1, "rate_column_index": 2,
        },
    })
    _, subtotal = document_item_json(payload)
    assert subtotal == 0


def test_compute_document_totals_retention_applies_to_fully_loaded_total() -> None:
    payload = DocumentPayload.model_validate({
        "kind": "invoice", "issue_date": "2026-01-01T00:00:00Z",
        "shipping_charges": 100, "retention_percent": 10,
    })
    _, total, retention_amount, balance_due = compute_document_totals(100, payload)
    assert total == 200
    assert retention_amount == 20
    assert balance_due == 180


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

