"""Invoice stock integration: an issued invoice deducts its price-book lines (retail inventory module), a void restores them.

Also unit tests for app/retail_stock.py, the helper shared with customer-account sales (reference type `account_entry`).
"""
from __future__ import annotations

import json

import pytest
from fastapi import HTTPException

from app import domain, events
from app.events import UnitOfWork
from app.migrations import migrate
from app.retail_stock import (
    StockReference, quantity_to_milli, stage_return_restock, stage_sale_deduction, stage_void_restore,
)
from app.schemas import DocumentPayload, OrganizationPayload, PaymentPayload
from fake_turso import FakeTursoClient


# ---------------------------------------------------------------- helpers

async def _org(db, user_id: int, name: str) -> int:
    await db.execute("INSERT OR IGNORE INTO users (id, username, password_hash) VALUES (?, ?, 'x')", [user_id, f"user{user_id}"])
    org = await domain.create_organization(
        db, {"id": user_id, "is_super_admin": 0}, OrganizationPayload.model_validate({"name": name, "business_type": "custom"}))
    return int(org["id"])


async def _item(db, org_id: int, name: str, *, track: int = 1) -> int:
    result = await db.execute("INSERT INTO items (org_id, name, track_stock) VALUES (?, ?, ?)", [org_id, name, track])
    return int(result.last_insert_id)


def _line(item_id: int | None, quantity: float = 1, *, price: float = 100, description: str = "Goods", **extra) -> dict:
    line = {"description": description, "quantity": quantity, "unit_price": price, **extra}
    if item_id is not None:
        line["item_id"] = item_id
    return line


def _payload(lines: list[dict], *, status: str = "draft", reference: str = "INV-1", kind: str = "invoice",
             issue_date: str = "2026-03-10T00:00:00Z", **extra) -> DocumentPayload:
    return DocumentPayload.model_validate({"kind": kind, "issue_date": issue_date, "items": lines, "reference": reference,
                                           "status": status, **extra})


async def _movements(db, org_id: int, *, item_id: int | None = None) -> list[dict]:
    sql, args = "SELECT * FROM stock_movements WHERE org_id = ?", [org_id]
    if item_id is not None:
        sql, args = sql + " AND item_id = ?", [*args, item_id]
    return await db.query(sql + " ORDER BY id", args)


async def _on_hand(db, org_id: int, item_id: int) -> int:
    return sum(int(m["quantity_milli"]) for m in await _movements(db, org_id, item_id=item_id))


async def _events(db, event_type: str) -> list[dict]:
    return await db.query("SELECT * FROM events WHERE event_type = ? ORDER BY id", [event_type])


@pytest.fixture
async def shop(db):
    """Org A (inventory on) with a tracked item, an untracked item, and a second org B that owns another tracked item."""
    org_a = await _org(db, 1, "Shop A")
    org_b = await _org(db, 2, "Shop B")
    return {
        "db": db, "org": org_a, "user": 1,
        "tracked": await _item(db, org_a, "Tracked"), "tracked2": await _item(db, org_a, "Tracked two"),
        "untracked": await _item(db, org_a, "Service", track=0),
        "org_b": org_b, "foreign": await _item(db, org_b, "Foreign tracked"),
    }


async def _issue(shop, lines: list[dict], **kwargs) -> dict:
    return await domain.save_document(shop["db"], shop["org"], shop["user"], _payload(lines, status="approved", **kwargs))


# ---------------------------------------------------------------- issuing through save_document

async def test_creating_an_approved_invoice_deducts_once_and_returns_the_document(shop):
    db = shop["db"]
    invoice = await _issue(shop, [_line(shop["tracked"], 2.5)], reference="INV-77")
    assert invoice["kind"] == "invoice" and invoice["reference"] == "INV-77" and invoice["status"] == "approved"
    movements = await _movements(db, shop["org"])
    assert len(movements) == 1
    movement = movements[0]
    assert (movement["item_id"], movement["quantity_milli"], movement["reason"]) == (shop["tracked"], -2500, "sale")
    assert (movement["reference_type"], movement["reference_id"]) == ("document", invoice["id"])
    assert movement["movement_date"] == "2026-03-10" and movement["created_by_user_id"] == shop["user"]
    deducted = await _events(db, "stock.deducted")
    assert len(deducted) == 1 and deducted[0]["org_id"] == shop["org"]
    assert json.loads(deducted[0]["payload_json"])["items"] == [{"item_id": shop["tracked"], "quantity_milli": -2500}]


async def test_lines_for_the_same_item_aggregate_into_one_movement(shop):
    await _issue(shop, [_line(shop["tracked"], 1.1), _line(shop["tracked"], 2.2), _line(shop["tracked2"], 4)])
    movements = await _movements(shop["db"], shop["org"])
    by_item = {m["item_id"]: m["quantity_milli"] for m in movements}
    assert by_item == {shop["tracked"]: -3300, shop["tracked2"]: -4000} and len(movements) == 2
    assert len(await _events(shop["db"], "stock.deducted")) == 1


async def test_a_draft_invoice_and_draft_edits_move_no_stock(shop):
    db = shop["db"]
    draft = await domain.save_document(db, shop["org"], shop["user"], _payload([_line(shop["tracked"], 3)]))
    assert await _movements(db, shop["org"]) == []
    await domain.save_document(db, shop["org"], shop["user"], _payload([_line(shop["tracked"], 9)], notes="edited"), draft["id"])
    await domain.save_document(db, shop["org"], shop["user"], _payload([_line(shop["tracked"], 9)], status="open"), draft["id"])
    assert await _movements(db, shop["org"]) == []


async def test_issuing_a_draft_by_editing_it_deducts_the_edited_quantities_exactly_once(shop):
    db = shop["db"]
    draft = await domain.save_document(db, shop["org"], shop["user"], _payload([_line(shop["tracked"], 3)]))
    issued = await domain.save_document(db, shop["org"], shop["user"], _payload([_line(shop["tracked"], 5)], status="approved"), draft["id"])
    assert issued["status"] == "approved"
    movements = await _movements(db, shop["org"])
    assert [(m["quantity_milli"], m["reference_id"]) for m in movements] == [(-5000, draft["id"])]
    # saving the issued invoice again (same content) is not a new issue
    await domain.save_document(db, shop["org"], shop["user"], _payload([_line(shop["tracked"], 5)], status="approved"), draft["id"])
    assert len(await _movements(db, shop["org"])) == 1 and len(await _events(db, "stock.deducted")) == 1


async def test_an_invoice_issued_through_pending_approval_deducts_once(shop):
    db = shop["db"]
    draft = await domain.save_document(db, shop["org"], shop["user"], _payload([_line(shop["tracked"], 2)], status="pending_approval"))
    assert await _movements(db, shop["org"]) == []
    await domain.save_document(db, shop["org"], shop["user"], _payload([_line(shop["tracked"], 2)], status="approved"), draft["id"])
    assert await _on_hand(db, shop["org"], shop["tracked"]) == -2000


# ---------------------------------------------------------------- issuing through set_document_status

async def test_set_document_status_to_approved_deducts_once(shop):
    db = shop["db"]
    draft = await domain.save_document(db, shop["org"], shop["user"], _payload([_line(shop["tracked"], 1.25), _line(shop["tracked2"], 2)]))
    approved = await domain.set_document_status(db, shop["org"], draft["id"], "approved")
    assert approved["status"] == "approved"
    assert {m["item_id"]: m["quantity_milli"] for m in await _movements(db, shop["org"])} == {shop["tracked"]: -1250, shop["tracked2"]: -2000}
    assert all(m["reference_id"] == draft["id"] and m["reference_type"] == "document" for m in await _movements(db, shop["org"]))
    # repeating the same status, or going overdue and back to approved, never deducts again
    await domain.set_document_status(db, shop["org"], draft["id"], "approved")
    await domain.set_document_status(db, shop["org"], draft["id"], "overdue")
    await domain.set_document_status(db, shop["org"], draft["id"], "approved")
    assert len(await _movements(db, shop["org"])) == 2 and len(await _events(db, "stock.deducted")) == 1


async def test_moving_between_pre_issue_statuses_moves_no_stock(shop):
    db = shop["db"]
    draft = await domain.save_document(db, shop["org"], shop["user"], _payload([_line(shop["tracked"], 1)]))
    for status in ("open", "pending_approval", "draft"):
        await domain.set_document_status(db, shop["org"], draft["id"], status)
    assert await _movements(db, shop["org"]) == []


# ---------------------------------------------------------------- quotes

async def test_quotes_never_move_stock_but_converting_one_to_an_issued_invoice_does_once(shop):
    db = shop["db"]
    quote = await domain.save_document(db, shop["org"], shop["user"], _payload([_line(shop["tracked"], 4)], kind="quote", reference="Q-1"))
    await domain.set_document_status(db, shop["org"], quote["id"], "approved")
    assert await _movements(db, shop["org"]) == []
    result = await domain.convert_quote_to_invoice(
        db, shop["org"], shop["user"], quote["id"], _payload([_line(shop["tracked"], 4)], status="approved", reference="INV-FROM-Q"))
    invoice = result["invoice"]
    assert invoice["kind"] == "invoice" and invoice["reference"] == "INV-FROM-Q" and result["quote"]["id"] == quote["id"]
    movements = await _movements(db, shop["org"])
    assert [(m["quantity_milli"], m["reference_id"]) for m in movements] == [(-4000, invoice["id"])]


async def test_an_approved_quote_created_directly_moves_no_stock(shop):
    await domain.save_document(shop["db"], shop["org"], shop["user"],
                               _payload([_line(shop["tracked"], 4)], kind="quote", status="approved", reference="Q-2"))
    assert await _movements(shop["db"], shop["org"]) == []


async def test_a_quote_and_an_invoice_sharing_a_number_deduct_against_the_invoice(shop):
    db = shop["db"]
    quote = await domain.save_document(db, shop["org"], shop["user"], _payload([_line(shop["tracked"], 1)], kind="quote", reference="0001"))
    invoice = await _issue(shop, [_line(shop["tracked"], 2)], reference="0001")
    assert [m["reference_id"] for m in await _movements(db, shop["org"])] == [invoice["id"]] and invoice["id"] != quote["id"]


# ---------------------------------------------------------------- what is ignored

async def test_untracked_items_unlinked_lines_and_foreign_items_move_nothing(shop):
    db = shop["db"]
    invoice = await _issue(shop, [_line(shop["untracked"], 5), _line(None, 7), _line(shop["foreign"], 3), _line(987654, 1)])
    assert invoice["status"] == "approved"
    assert await _movements(db, shop["org"]) == [] and await _movements(db, shop["org_b"]) == []
    assert await _events(db, "stock.deducted") == []


async def test_a_foreign_item_next_to_a_real_one_only_deducts_the_real_one(shop):
    await _issue(shop, [_line(shop["foreign"], 3), _line(shop["tracked"], 1)])
    assert [(m["item_id"], m["quantity_milli"]) for m in await _movements(shop["db"], shop["org"])] == [(shop["tracked"], -1000)]
    assert await _movements(shop["db"], shop["org_b"]) == []


async def test_non_standard_lines_do_not_move_stock(shop):
    await _issue(shop, [_line(shop["tracked"], 4, type="flatFee"), _line(shop["tracked"], 4, type="descriptionOnly")])
    assert await _movements(shop["db"], shop["org"]) == []


async def test_nothing_moves_when_the_inventory_module_is_off(shop):
    db = shop["db"]
    await db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'inventory'", [shop["org"]])
    draft = await domain.save_document(db, shop["org"], shop["user"], _payload([_line(shop["tracked"], 2)]))
    await domain.set_document_status(db, shop["org"], draft["id"], "approved")
    await _issue(shop, [_line(shop["tracked"], 2)], reference="INV-2")
    assert await _movements(db, shop["org"]) == []


# ---------------------------------------------------------------- quantities

@pytest.mark.parametrize("quantity", [1.0005, 0.0001, 2.12345])
async def test_more_than_three_decimals_on_a_tracked_line_is_a_422_and_nothing_is_saved(shop, quantity):
    db = shop["db"]
    with pytest.raises(HTTPException) as exc:
        await _issue(shop, [_line(shop["tracked"], quantity)])
    assert exc.value.status_code == 422
    assert await db.one("SELECT 1 AS x FROM documents WHERE org_id = ?", [shop["org"]]) is None
    assert await _movements(db, shop["org"]) == []


async def test_a_four_decimal_quantity_on_an_untracked_line_or_a_draft_is_fine(shop):
    db = shop["db"]
    await _issue(shop, [_line(shop["untracked"], 1.0005)])
    await domain.save_document(db, shop["org"], shop["user"], _payload([_line(shop["tracked"], 1.0005)], reference="INV-D"))
    assert await _movements(db, shop["org"]) == []


async def test_a_failing_issue_through_set_document_status_changes_nothing(shop):
    db = shop["db"]
    draft = await domain.save_document(db, shop["org"], shop["user"], _payload([_line(shop["tracked"], 1.0005)]))
    with pytest.raises(HTTPException) as exc:
        await domain.set_document_status(db, shop["org"], draft["id"], "approved")
    assert exc.value.status_code == 422
    assert (await db.one("SELECT status FROM documents WHERE id = ?", [draft["id"]]))["status"] == "draft"


# ---------------------------------------------------------------- items_json

async def test_items_json_is_byte_identical_without_an_item_id(shop):
    invoice = await _issue(shop, [_line(None, 2, price=50, description="Plain")])
    expected = json.dumps([{"description": "Plain", "quantity": 2.0, "unitPrice": 50.0, "type": "standard"}])
    assert invoice["items_json"] == expected and "itemId" not in invoice["items_json"]


async def test_items_json_carries_item_id_only_on_linked_lines(shop):
    invoice = await _issue(shop, [_line(shop["tracked"], 1), _line(None, 1)])
    stored = json.loads(invoice["items_json"])
    assert stored[0]["itemId"] == shop["tracked"] and "itemId" not in stored[1]


async def test_the_camel_case_alias_is_accepted_and_item_id_must_be_positive(shop):
    invoice = await _issue(shop, [{"description": "Camel", "quantity": 1, "unit_price": 10, "itemId": shop["tracked"]}])
    assert json.loads(invoice["items_json"])[0]["itemId"] == shop["tracked"]
    assert [m["quantity_milli"] for m in await _movements(shop["db"], shop["org"])] == [-1000]
    with pytest.raises(Exception):
        _payload([_line(0, 1)])


# ---------------------------------------------------------------- void

async def test_voiding_restores_exactly_what_was_deducted(shop):
    db = shop["db"]
    invoice = await _issue(shop, [_line(shop["tracked"], 2.75), _line(shop["tracked2"], 1)])
    await domain.set_document_status(db, shop["org"], invoice["id"], "void")
    movements = await _movements(db, shop["org"])
    restores = [m for m in movements if m["reason"] == "void_restore"]
    assert {m["item_id"]: m["quantity_milli"] for m in restores} == {shop["tracked"]: 2750, shop["tracked2"]: 1000}
    assert all((m["reference_type"], m["reference_id"]) == ("document", invoice["id"]) for m in restores)
    assert await _on_hand(db, shop["org"], shop["tracked"]) == 0 and await _on_hand(db, shop["org"], shop["tracked2"]) == 0
    assert len(await _events(db, "stock.restored")) == 1


async def test_voiding_restores_even_when_inventory_was_switched_off_afterwards(shop):
    db = shop["db"]
    invoice = await _issue(shop, [_line(shop["tracked"], 6)])
    await db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'inventory'", [shop["org"]])
    await domain.set_document_status(db, shop["org"], invoice["id"], "void")
    assert await _on_hand(db, shop["org"], shop["tracked"]) == 0


async def test_voiding_restores_even_when_the_item_stopped_tracking_stock(shop):
    db = shop["db"]
    invoice = await _issue(shop, [_line(shop["tracked"], 6)])
    await db.execute("UPDATE items SET track_stock = 0 WHERE id = ?", [shop["tracked"]])
    await domain.set_document_status(db, shop["org"], invoice["id"], "void")
    assert await _on_hand(db, shop["org"], shop["tracked"]) == 0


async def test_voiding_an_invoice_that_never_moved_stock_writes_nothing(shop):
    db = shop["db"]
    invoice = await _issue(shop, [_line(None, 1)])
    await domain.set_document_status(db, shop["org"], invoice["id"], "void")
    assert await _movements(db, shop["org"]) == [] and await _events(db, "stock.restored") == []


async def test_a_void_refused_because_of_a_payment_restores_nothing(shop):
    db = shop["db"]
    invoice = await _issue(shop, [_line(shop["tracked"], 2)])
    await domain.add_payment(db, shop["org"], invoice["id"], PaymentPayload.model_validate({"amount": 10, "payment_date": "2026-03-11"}))
    with pytest.raises(HTTPException) as exc:
        await domain.set_document_status(db, shop["org"], invoice["id"], "void")
    assert exc.value.status_code == 422
    assert [m["reason"] for m in await _movements(db, shop["org"])] == ["sale"]


async def test_the_restore_is_skipped_when_it_was_already_recorded(shop):
    db = shop["db"]
    invoice = await _issue(shop, [_line(shop["tracked"], 2)])
    await domain.set_document_status(db, shop["org"], invoice["id"], "void")
    uow = UnitOfWork(db, shop["org"])
    await stage_void_restore(uow, db, shop["org"], reference=StockReference("document", id=invoice["id"]),
                             movement_date="2026-04-01", user_id=1)
    await uow.commit()
    assert [m["reason"] for m in await _movements(db, shop["org"])] == ["sale", "void_restore"]


# ---------------------------------------------------------------- failure handling and tenancy

async def test_a_partial_failure_in_a_non_transactional_run_never_double_deducts(shop):
    db = shop["db"]
    draft = await domain.save_document(db, shop["org"], shop["user"], _payload([_line(shop["tracked"], 2)]))
    real_execute = db.execute

    async def failing_execute(sql, args=()):
        if sql.lstrip().startswith("INSERT INTO events") and "stock.deducted" in list(args):
            raise RuntimeError("connection dropped")
        return await real_execute(sql, args)

    db.execute = failing_execute
    try:
        with pytest.raises(RuntimeError):
            await domain.set_document_status(db, shop["org"], draft["id"], "approved")
    finally:
        db.execute = real_execute
    # the document and its movement landed before the event write failed ...
    assert len(await _movements(db, shop["org"])) == 1
    # ... and neither a retry nor re-staging the same reference can deduct a second time
    await domain.set_document_status(db, shop["org"], draft["id"], "approved")
    uow = UnitOfWork(db, shop["org"])
    await stage_sale_deduction(uow, db, shop["org"], reference=StockReference("document", id=draft["id"]),
                               lines=[{"item_id": shop["tracked"], "quantity": 2}], movement_date="2026-03-10", user_id=1)
    await uow.commit()
    assert await _on_hand(db, shop["org"], shop["tracked"]) == -2000


async def test_a_failure_before_the_movement_leaves_a_retry_free_of_double_counting(shop):
    db = shop["db"]
    draft = await domain.save_document(db, shop["org"], shop["user"], _payload([_line(shop["tracked"], 2)]))
    real_execute = db.execute

    async def failing_execute(sql, args=()):
        if "INTO stock_movements" in sql:
            raise RuntimeError("connection dropped")
        return await real_execute(sql, args)

    db.execute = failing_execute
    try:
        with pytest.raises(RuntimeError):
            await domain.set_document_status(db, shop["org"], draft["id"], "approved")
    finally:
        db.execute = real_execute
    await domain.set_document_status(db, shop["org"], draft["id"], "approved")
    assert len(await _movements(db, shop["org"])) <= 1


async def test_issue_create_and_void_work_in_transactional_batches():
    db = FakeTursoClient(transactional=True)
    await migrate(db)
    try:
        org = await _org(db, 1, "Tx Shop")
        item = await _item(db, org, "Tx item")
        created = await _issue({"db": db, "org": org, "user": 1}, [_line(item, 1)], reference="INV-TX")
        assert [m["reference_id"] for m in await _movements(db, org)] == [created["id"]]
        draft = await domain.save_document(db, org, 1, _payload([_line(item, 2)]))
        assert await _on_hand(db, org, item) == -1000
        await domain.set_document_status(db, org, draft["id"], "approved")
        assert await _on_hand(db, org, item) == -3000
        await domain.set_document_status(db, org, draft["id"], "void")
        assert await _on_hand(db, org, item) == -1000
    finally:
        await db.close()


async def test_a_cross_tenant_item_id_never_creates_a_movement_in_either_org(shop):
    await _issue(shop, [_line(shop["foreign"], 2)])
    assert await _movements(shop["db"], shop["org"]) == [] and await _movements(shop["db"], shop["org_b"]) == []


async def test_release_retention_is_not_a_sale(shop):
    db = shop["db"]
    original = await _issue(shop, [_line(shop["tracked"], 1)], reference="INV-RET", retention_percent=10)
    before = len(await _movements(db, shop["org"]))
    await domain.release_retention(db, shop["org"], shop["user"], original["id"],
                                   _payload([_line(shop["tracked"], 1)], status="approved", reference="INV-RET-R", retention_percent=0))
    assert len(await _movements(db, shop["org"])) == before


# ---------------------------------------------------------------- retail_stock unit tests (account-entry references)

@pytest.fixture(params=["plain", "transactional"])
async def stockdb(request):
    db = FakeTursoClient(transactional=request.param == "transactional")
    await migrate(db)
    org = await _org(db, 1, "Unit shop")
    other = await _org(db, 2, "Other shop")
    client = (await db.execute("INSERT INTO clients (org_id, name) VALUES (?, 'Customer')", [org])).last_insert_id
    ctx = {
        "db": db, "org": org, "client": int(client), "a": await _item(db, org, "A"), "b": await _item(db, org, "B"),
        "c": await _item(db, org, "C"), "off": await _item(db, org, "Off", track=0), "foreign": await _item(db, other, "Foreign"),
    }
    yield ctx
    await db.close()


def _entry_insert(uow: UnitOfWork, org: int, client: int, reference_no: str) -> None:
    uow.add("INSERT INTO account_entries (org_id, client_id, entry_type, direction, amount_minor, entry_date, reference_no) "
            "VALUES (?, ?, 'SALE', 'DEBIT', 100, '2026-03-10', ?)", [org, client, reference_no])


async def test_a_sale_entry_found_by_lookup_gets_every_movement_even_after_other_inserts(stockdb):
    db, org = stockdb["db"], stockdb["org"]
    uow = UnitOfWork(db, org)
    _entry_insert(uow, org, stockdb["client"], "S-000001")
    await stage_sale_deduction(
        uow, db, org, reference=StockReference("account_entry", lookup=("account_entries", "reference_no", "S-000001")),
        lines=[{"item_id": stockdb["a"], "quantity": 2}, {"item_id": stockdb["b"], "quantity": 0.5}, {"item_id": stockdb["c"], "quantity": 3}],
        movement_date="2026-03-10", user_id=7)
    await uow.commit()
    entry_id = (await db.one("SELECT id FROM account_entries WHERE reference_no = 'S-000001'"))["id"]
    movements = await _movements(db, org)
    assert len(movements) == 3
    assert {m["reference_id"] for m in movements} == {entry_id}
    assert {m["reference_type"] for m in movements} == {"account_entry"} and {m["reason"] for m in movements} == {"sale"}
    assert {m["item_id"]: m["quantity_milli"] for m in movements} == {stockdb["a"]: -2000, stockdb["b"]: -500, stockdb["c"]: -3000}
    assert {m["created_by_user_id"] for m in movements} == {7}
    assert len(await _events(db, "stock.deducted")) == 1


async def test_a_lookup_that_matches_nothing_inserts_nothing(stockdb):
    db, org = stockdb["db"], stockdb["org"]
    uow = UnitOfWork(db, org)
    await stage_sale_deduction(
        uow, db, org, reference=StockReference("account_entry", lookup=("account_entries", "reference_no", "S-MISSING")),
        lines=[{"item_id": stockdb["a"], "quantity": 2}], movement_date="2026-03-10", user_id=None)
    await uow.commit()
    assert await _movements(db, org) == []


async def test_a_lookup_never_matches_another_orgs_row(stockdb):
    db, org = stockdb["db"], stockdb["org"]
    other = (await db.one("SELECT id FROM orgs WHERE id != ?", [org]))["id"]
    other_client = (await db.execute("INSERT INTO clients (org_id, name) VALUES (?, 'Theirs')", [other])).last_insert_id
    await db.execute("INSERT INTO account_entries (org_id, client_id, entry_type, direction, entry_date, reference_no) "
                     "VALUES (?, ?, 'SALE', 'DEBIT', '2026-03-10', 'S-SHARED')", [other, other_client])
    uow = UnitOfWork(db, org)
    await stage_sale_deduction(
        uow, db, org, reference=StockReference("account_entry", lookup=("account_entries", "reference_no", "S-SHARED")),
        lines=[{"item_id": stockdb["a"], "quantity": 1}], movement_date="2026-03-10", user_id=None)
    await uow.commit()
    assert await _movements(db, org) == []


async def test_a_known_id_reference_and_a_repeated_call_do_not_double(stockdb):
    db, org = stockdb["db"], stockdb["org"]
    entry = (await db.execute(
        "INSERT INTO account_entries (org_id, client_id, entry_type, direction, entry_date) VALUES (?, ?, 'SALE', 'DEBIT', '2026-03-10')",
        [org, stockdb["client"]])).last_insert_id
    for _ in range(2):
        uow = UnitOfWork(db, org)
        await stage_sale_deduction(uow, db, org, reference=StockReference("account_entry", id=int(entry)),
                                   lines=[{"item_id": stockdb["a"], "quantity": 2}], movement_date="2026-03-10", user_id=1)
        await uow.commit()
    assert [m["quantity_milli"] for m in await _movements(db, org)] == [-2000]


async def test_returns_restock_with_a_positive_quantity_and_the_restored_event(stockdb):
    db, org = stockdb["db"], stockdb["org"]
    uow = UnitOfWork(db, org)
    _entry_insert(uow, org, stockdb["client"], "RET-1")
    await stage_return_restock(
        uow, db, org, reference=StockReference("account_entry", lookup=("account_entries", "reference_no", "RET-1")),
        lines=[{"item_id": stockdb["a"], "quantity": 1.5}, {"item_id": stockdb["a"], "quantity": 0.25}], movement_date="2026-03-11", user_id=1)
    await uow.commit()
    movements = await _movements(db, org)
    assert [(m["reason"], m["quantity_milli"]) for m in movements] == [("return", 1750)]
    assert len(await _events(db, "stock.restored")) == 1 and await _events(db, "stock.deducted") == []


async def test_void_restore_reverses_sale_and_return_rows_once(stockdb):
    db, org = stockdb["db"], stockdb["org"]
    entry = int((await db.execute(
        "INSERT INTO account_entries (org_id, client_id, entry_type, direction, entry_date) VALUES (?, ?, 'SALE', 'DEBIT', '2026-03-10')",
        [org, stockdb["client"]])).last_insert_id)
    reference = StockReference("account_entry", id=entry)
    uow = UnitOfWork(db, org)
    await stage_sale_deduction(uow, db, org, reference=reference, lines=[{"item_id": stockdb["a"], "quantity": 5}, {"item_id": stockdb["b"], "quantity": 2}],
                               movement_date="2026-03-10", user_id=1)
    await uow.commit()
    # a return recorded against the same reference nets against the sale for item a
    await db.execute("INSERT INTO stock_movements (org_id, item_id, quantity_milli, reason, reference_type, reference_id, movement_date) "
                     "VALUES (?, ?, 1000, 'return', 'account_entry', ?, '2026-03-12')", [org, stockdb["a"], entry])
    for _ in range(2):
        uow = UnitOfWork(db, org)
        await stage_void_restore(uow, db, org, reference=reference, movement_date="2026-03-13", user_id=1)
        await uow.commit()
    restores = [m for m in await _movements(db, org) if m["reason"] == "void_restore"]
    assert {m["item_id"]: m["quantity_milli"] for m in restores} == {stockdb["a"]: 4000, stockdb["b"]: 2000} and len(restores) == 2
    assert await _on_hand(db, org, stockdb["a"]) == 0 and await _on_hand(db, org, stockdb["b"]) == 0
    assert len(await _events(db, "stock.restored")) == 1


async def test_void_restore_with_a_lookup_reference(stockdb):
    db, org = stockdb["db"], stockdb["org"]
    uow = UnitOfWork(db, org)
    _entry_insert(uow, org, stockdb["client"], "S-9")
    lookup = StockReference("account_entry", lookup=("account_entries", "reference_no", "S-9"))
    await stage_sale_deduction(uow, db, org, reference=lookup, lines=[{"item_id": stockdb["a"], "quantity": 3}], movement_date="2026-03-10", user_id=1)
    await uow.commit()
    uow = UnitOfWork(db, org)
    await stage_void_restore(uow, db, org, reference=lookup, movement_date="2026-03-11", user_id=1)
    await uow.commit()
    assert await _on_hand(db, org, stockdb["a"]) == 0
    # unknown references and references with no movements are harmless
    uow = UnitOfWork(db, org)
    await stage_void_restore(uow, db, org, reference=StockReference("account_entry", lookup=("account_entries", "reference_no", "nope")),
                             movement_date="2026-03-11", user_id=1)
    await stage_void_restore(uow, db, org, reference=StockReference("account_entry", id=424242), movement_date="2026-03-11", user_id=1)
    await uow.commit()
    assert len(await _movements(db, org)) == 2


async def test_untracked_foreign_empty_and_zero_lines_are_ignored(stockdb):
    db, org = stockdb["db"], stockdb["org"]
    uow = UnitOfWork(db, org)
    await stage_sale_deduction(
        uow, db, org, reference=StockReference("account_entry", id=1),
        lines=[{"item_id": stockdb["off"], "quantity": 1}, {"item_id": stockdb["foreign"], "quantity": 1}, {"item_id": None, "quantity": 1},
               {"quantity": 1}, {"item_id": stockdb["a"], "quantity": 0}, {"item_id": "junk", "quantity": 1}, {"item_id": True, "quantity": 1}],
        movement_date="2026-03-10", user_id=None)
    await uow.commit()
    assert await _movements(db, org) == [] and await _events(db, "stock.deducted") == []


async def test_the_hooks_do_nothing_when_inventory_is_off(stockdb):
    db, org = stockdb["db"], stockdb["org"]
    await db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = 'inventory'", [org])
    uow = UnitOfWork(db, org)
    await stage_sale_deduction(uow, db, org, reference=StockReference("account_entry", id=1),
                               lines=[{"item_id": stockdb["a"], "quantity": 1}], movement_date="2026-03-10", user_id=None)
    await stage_return_restock(uow, db, org, reference=StockReference("account_entry", id=2),
                               lines=[{"item_id": stockdb["a"], "quantity": 1}], movement_date="2026-03-10", user_id=None)
    await uow.commit()
    assert await _movements(db, org) == []


async def test_more_than_three_decimals_is_a_422_before_anything_is_staged(stockdb):
    db, org = stockdb["db"], stockdb["org"]
    uow = UnitOfWork(db, org)
    with pytest.raises(HTTPException) as exc:
        await stage_sale_deduction(uow, db, org, reference=StockReference("account_entry", id=1),
                                   lines=[{"item_id": stockdb["a"], "quantity": 1}, {"item_id": stockdb["a"], "quantity": 0.0005}],
                                   movement_date="2026-03-10", user_id=None)
    assert exc.value.status_code == 422
    assert uow._steps == []


async def test_an_unsupported_lookup_is_refused(stockdb):
    db, org = stockdb["db"], stockdb["org"]
    for lookup in (("orgs", "id", 1), ("account_entries", "reference_no; DROP TABLE items", "x")):
        with pytest.raises(ValueError):
            await stage_sale_deduction(UnitOfWork(db, org), db, org, reference=StockReference("account_entry", lookup=lookup),
                                       lines=[{"item_id": stockdb["a"], "quantity": 1}], movement_date="2026-03-10", user_id=None)


@pytest.mark.parametrize("quantity,expected", [
    (1, 1000), (0.5, 500), (2.25, 2250), (0.001, 1), (0.1 + 0.2, 300), (1.1 + 2.2, 3300), (-1.5, -1500), ("2.5", 2500), (0, 0),
    (1234.567, 1234567),
])
def test_quantity_to_milli(quantity, expected):
    assert quantity_to_milli(quantity) == expected


@pytest.mark.parametrize("quantity", [0.0005, 1.0001, 0.1234, "abc", None])
def test_quantity_to_milli_rejects_more_than_three_decimals_and_junk(quantity):
    with pytest.raises(HTTPException) as exc:
        quantity_to_milli(quantity)
    assert exc.value.status_code == 422


def test_events_module_is_untouched_by_the_hooks():
    assert {"stock.adjusted", "stock.deducted", "stock.restored"} <= events.EVENT_TYPES
