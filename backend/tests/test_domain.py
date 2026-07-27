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
