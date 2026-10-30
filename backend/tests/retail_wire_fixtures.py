"""Regenerate the retail wire fixtures: real backend responses for every retail route the frontend calls.

The frontend test `frontend/src/test/retail-wire.test.ts` drives the real frontend adapters and form payload builders and
records every request they send in `frontend/src/test/retail-wire/requests.json` (sentinel ids 910000-910007 stand for the org
and the rows below). This script replays those requests, in a scenario that builds real data, against the real FastAPI app
on an in-memory database, requires each one to answer with the status the test expects, and writes each response body to
`frontend/src/test/retail-wire/<name>.json`. The same test then parses those bodies with the frontend's zod schemas.

Regenerate (after changing a backend response, an adapter or a payload builder):

    cd frontend && WIRE_RECORD=1 npx pnpm@12.14.0 exec vitest run src/test/retail-wire.test.ts   # requests.json
    cd ../backend && python tests/retail_wire_fixtures.py                                        # response files
    cd ../frontend && npx pnpm@12.14.0 exec vitest run src/test/retail-wire.test.ts              # check them

Dates and amounts are fixed and timestamps are normalised, so the output is stable between runs.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
BACKEND = HERE.parent
OUT = BACKEND.parent / "frontend" / "src" / "test" / "retail-wire"

# Same isolation as conftest.py: never reach real services, whatever backend/.env says.
for _name in ("OCI_PAR_URL", "TURSO_URL", "TURSO_AUTH_TOKEN", "AXIOM_TOKEN", "AXIOM_DATASET", "AXIOM_EDGE_URL", "FIREBASE_PROJECT_ID"):
    os.environ[_name] = ""
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(BACKEND))

from api_world import make_world  # noqa: E402
from app import customer_accounts, goods_ledger, org_time  # noqa: E402

logging.disable(logging.WARNING)   # the app logs every request; keep the console for this script's own output

TODAY = "2026-03-01"
STAMP = "2026-03-01T00:00:00Z"
TIMESTAMP_KEYS = {"created_at", "updated_at", "archived_at", "voided_at"}
SENTINELS = {"ORG": 910000, "CLIENT": 910001, "ENTRY": 910002, "ITEM": 910003, "ITEM_PLAIN": 910004, "GOODS": 910005, "CLIENT_EMPTY": 910006, "GOODS_SPARE": 910007, "DOCUMENT": 910008, "PRICE_LIST": 910009, "PRICE_LIST_SPARE": 910010, "SALE": 910011}


def normalise(value: Any) -> Any:
    """Fixed timestamps (the real ones are the wall clock) and org id (random per run); everything else is untouched."""
    if isinstance(value, dict):
        return {k: (STAMP if k in TIMESTAMP_KEYS and isinstance(v, str) else 1 if k == "org_id" else normalise(v)) for k, v in value.items()}
    if isinstance(value, list):
        return [normalise(v) for v in value]
    return value


class Replay:
    def __init__(self, world, requests: dict[str, dict[str, Any]]) -> None:
        self.world = world
        self.requests = requests
        self.used: set[str] = set()
        self.ids: dict[str, int] = {"ORG": world.a.org_id}

    def _swap(self, value: Any) -> Any:
        reverse = {SENTINELS[key]: real for key, real in self.ids.items()}
        if isinstance(value, bool):
            return value
        if isinstance(value, int):
            return reverse.get(value, value)
        if isinstance(value, dict):
            return {k: self._swap(v) for k, v in value.items()}
        if isinstance(value, list):
            return [self._swap(v) for v in value]
        return value

    def _swap_text(self, text: str) -> str:
        reverse = {str(SENTINELS[key]): str(real) for key, real in self.ids.items()}
        return "/".join(reverse.get(part, part) for part in text.split("/"))

    async def send(self, name: str, **ids: int) -> Any:
        """Replay request `name` with the sentinel ids bound to real rows; require the status the frontend test expects."""
        self.ids.update(ids)
        self.used.add(name)
        request = self.requests[name]
        path = self._swap_text(request["path"])
        query = {k: ("" if v is None else self._swap_text(str(v)) if k.endswith("_id") else v) for k, v in request["query"].items()}
        kwargs: dict[str, Any] = {"params": query}
        if request["body"] is not None:
            kwargs["json"] = self._swap(request["body"])
        response = await self.world.request(request["method"], path, self.world.a.owner_id, **kwargs)
        assert response.status_code == request["expect"], f"{name}: expected {request['expect']}, got {response.status_code}: {response.text}"
        if response.status_code == 204:
            return None
        body = response.json()
        (OUT / f"{name}.json").write_text(json.dumps(normalise(body), indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        return body

    async def raw(self, method: str, suffix: str, body: dict[str, Any] | None = None) -> Any:
        """Setup call that is not one of the recorded scenarios."""
        response = await self.world.request(method, f"/api/v1/organizations/{self.ids['ORG']}{suffix}", self.world.a.owner_id, json=body)
        assert response.status_code < 300, f"{method} {suffix}: {response.status_code} {response.text}"
        return response.json() if response.content else None


async def scenario(world, requests: dict[str, dict[str, Any]]) -> Replay:
    org = world.a.org_id
    # The shared world seeds retail rows for its other tests; start from an empty shop so ids and totals are small.
    for table in ("stock_movements", "goods_ledger_entries", "account_entries", "items"):
        await world.db.execute(f"DELETE FROM {table} WHERE org_id = ?", [org])
    r = Replay(world, requests)

    ravi = await r.raw("POST", "/clients", {"name": "Ravi", "phone": "+96550000001", "email": "ravi@example.com"})
    meera = await r.raw("POST", "/clients", {"name": "Meera"})
    client, empty = ravi["id"], meera["id"]

    # --- price book + inventory ---------------------------------------------------------------------------------
    item = (await r.send("items-create"))["id"]
    plain = (await r.send("items-create-plain"))["id"]
    await r.send("items-create-409", ITEM=item)
    await r.send("stock-record", ITEM=item)
    await r.send("stock-record-out", ITEM=item)
    await r.send("stock-record-422", ITEM=plain, ITEM_PLAIN=plain)
    await r.send("items-update", ITEM=item)
    await r.send("items-archive", ITEM=item)
    await r.send("items-restore", ITEM=item)
    await r.send("items-delete", ITEM_PLAIN=plain)
    await r.send("items-delete-409", ITEM=item)
    old = await r.raw("POST", "/items", {"name": "Old lamp", "price_minor": 900, "barcode": "6001"})
    await r.raw("POST", f"/items/{old['id']}/archive")

    await r.send("items-import-dry-run")
    await r.send("items-import-dry-run-errors")
    await r.send("items-import-422")
    await r.send("items-import-commit")

    # --- customer accounts --------------------------------------------------------------------------------------
    ids = {"CLIENT": client, "ITEM": item, "CLIENT_EMPTY": empty}
    await r.send("accounts-opening", **ids)
    sale = (await r.send("accounts-sale", **ids))["sale"]["id"]
    await r.send("accounts-sale-cash", **ids)
    voidable = (await r.send("accounts-sale-total", **ids))["sale"]["id"]
    await r.send("accounts-payment", **ids)
    await r.send("accounts-return", **ids)
    await r.send("accounts-return-refund", **ids)
    await r.send("accounts-adjustment", **ids)
    await r.send("accounts-refund", **ids)
    await r.send("accounts-void", ENTRY=voidable, **ids)
    await r.send("accounts-void-409", ENTRY=voidable, **ids)
    await r.send("accounts-opening-409", **ids)
    await r.send("accounts-sale-422", **ids)
    await r.send("accounts-payment-422", **ids)
    await r.send("accounts-walk-in", **ids)
    await r.send("accounts-preview", **ids)
    await r.send("accounts-statement-all", **ids)
    await r.send("accounts-statement-range", **ids)
    await r.send("accounts-statement-empty", **ids)
    await r.send("accounts-list", **ids)

    # --- retail dashboard overview, money received, price lists and the sales register (read what the scenario built) ---
    await r.send("accounts-overview", **ids)
    await r.send("accounts-payments", **ids)
    await r.send("accounts-payments-filtered", **ids)
    price_list = (await r.send("price-lists-create", **ids))["id"]
    ids["PRICE_LIST"] = price_list
    spare_list = (await r.raw("POST", "/price-lists", {"name": "Staff"}))["id"]
    await r.send("price-lists-update", **ids)
    await r.send("price-lists-get", **ids)
    await r.send("price-lists-items-dry-run", **ids)
    await r.send("price-lists-items-422", **ids)
    await r.send("price-lists-items-commit", **ids)
    await r.send("price-lists-items", **ids)
    await r.send("items-list-priced", **ids)
    await r.send("price-lists-assign", **ids)
    await r.send("price-lists-assignments", **ids)
    await r.send("price-lists-delete-409", **ids)
    await r.send("price-lists-archive", **ids)
    await r.send("price-lists-restore", **ids)
    await r.send("price-lists-list", **ids)
    await r.send("price-lists-unassign", **ids)
    await r.send("price-lists-delete", PRICE_LIST_SPARE=spare_list, **ids)
    await r.send("sales-list", **ids)
    await r.send("sales-list-all", **ids)
    await r.send("sales-summary", **ids)
    await r.send("sales-detail", SALE=sale, **ids)

    # --- invoices with price-book lines (an issued invoice deducts stock, voiding it puts it back) -----------------
    document = (await r.send("documents-invoice-create", **ids))["id"]
    await r.send("documents-invoice-void", DOCUMENT=document, **ids)

    # --- goods ledger -------------------------------------------------------------------------------------------
    goods = (await r.send("goods-receive", CLIENT=client))["id"]
    spare = (await r.raw("POST", "/goods-ledger/receipts", {"client_id": client, "description": "Spare crate", "quantity_milli": 1000, "unit": "box", "entry_date": "2026-02-02"}))["id"]
    await r.send("goods-release", GOODS=goods)
    await r.send("goods-update", GOODS=goods)
    await r.send("goods-release-409", GOODS=goods)
    await r.send("goods-update-409", GOODS=goods)
    await r.send("goods-remove-409", GOODS=goods)
    await r.send("goods-remove", GOODS_SPARE=spare)
    await r.send("goods-list", CLIENT=client, GOODS=goods)
    await r.send("goods-list-all")
    await r.send("goods-summary")

    # --- reads that depend on everything above ------------------------------------------------------------------
    await r.send("stock-movements", ITEM=item)
    await r.send("stock-movements-purchase")
    await r.send("stock-summary")
    await r.send("items-list")
    await r.send("items-list-low")
    await r.send("items-exact-sku")
    await r.send("items-exact-barcode-archived")
    await r.send("items-categories")
    await r.send("items-suggest-sku")
    await r.send("items-get", ITEM=item)
    return r


async def main() -> None:
    requests = json.loads((OUT / "requests.json").read_text(encoding="utf-8"))
    customer_accounts._today = lambda: TODAY      # overdue flags and default dates must not depend on the wall clock
    goods_ledger._today = lambda: TODAY
    org_time.utc_now = lambda: datetime(2026, 3, 1, 12, 0, tzinfo=UTC)      # "today" for the overview, sales and payments reads
    world = await make_world()
    try:
        replay = await scenario(world, requests)
    finally:
        await world.client.aclose()
        await world.db.close()
    missing = sorted(set(requests) - replay.used)
    assert not missing, f"requests.json has scenarios this script does not replay: {missing}"
    print(f"wrote {len(replay.used)} scenarios to {OUT}")


if __name__ == "__main__":
    asyncio.run(main())
