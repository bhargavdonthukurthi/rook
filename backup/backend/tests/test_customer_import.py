"""Customer import with opening balances: dry run vs commit, matching, skip vs update, balances, duplicates, atomicity, roles, tenancy."""
from __future__ import annotations

import json

import pytest

from app import customer_accounts, customer_import

TODAY = "2026-03-01"
ALREADY = customer_import.ALREADY_HAS_OPENING


@pytest.fixture(autouse=True)
def fixed_today(monkeypatch):
    monkeypatch.setattr(customer_accounts, "_today", lambda: TODAY)


def url(org) -> str:
    return f"/api/v1/organizations/{org.org_id}/customer-accounts/import"


async def do_import(world, org, rows, *, user=None, **options):
    return await world.request("POST", url(org), user or org.owner_id, json={"rows": rows, **options})


def row(name, **fields):
    return {"name": name, **fields}


async def count_clients(world, org) -> int:
    return (await world.db.one("SELECT COUNT(*) AS n FROM clients WHERE org_id = ?", [org.org_id]))["n"]


async def count_entries(world, org) -> int:
    return (await world.db.one("SELECT COUNT(*) AS n FROM account_entries WHERE org_id = ?", [org.org_id]))["n"]


async def client_by_name(world, org, name):
    return await world.db.one("SELECT * FROM clients WHERE org_id = ? AND name = ?", [org.org_id, name])


async def openings(world, org, client_id):
    return await world.db.query(
        "SELECT * FROM account_entries WHERE org_id = ? AND client_id = ? AND entry_type = 'OPENING' ORDER BY id", [org.org_id, client_id])


async def events(world, org, event_type):
    return await world.db.query("SELECT * FROM events WHERE org_id = ? AND event_type = ? ORDER BY id", [org.org_id, event_type])


async def seed_customer(world, org, name, phone="", email="", address=""):
    result = await world.db.execute(
        "INSERT INTO clients (org_id, name, phone, email, address) VALUES (?, ?, ?, ?, ?)", [org.org_id, name, phone, email, address])
    return int(result.last_insert_id)


# ---------------------------------------------------------------- dry run

async def test_dry_run_is_the_default_and_writes_nothing(world):
    existing = await seed_customer(world, world.a, "Meena Stores", "98765 43210")
    clients, entries = await count_clients(world, world.a), await count_entries(world, world.a)
    rows = [row("Ravi Kumar", phone="99999 11111", opening_balance_minor=125000), row("meena stores", opening_balance_minor=5000),
            row("No Balance")]
    response = await do_import(world, world.a, rows)
    assert response.status_code == 200, response.text
    report = response.json()
    assert report["dry_run"] is True
    assert (report["created"], report["updated"], report["skipped"], report["balances"], report["balance_total_minor"]) == (2, 0, 1, 2, 130000)
    assert report["errors"] == [] and report["warnings"] == []
    assert [(r["index"], r["action"], r["client_id"], r["balance_added"]) for r in report["results"]] == [
        (0, "create", None, True), (1, "skip", existing, True), (2, "create", None, False)]
    assert await count_clients(world, world.a) == clients and await count_entries(world, world.a) == entries
    assert await events(world, world.a, "customers.imported") == []


async def test_dry_run_reports_each_bad_row_and_still_counts_the_good_ones(world):
    rows = [row("Good", opening_balance_minor=100), {"name": ""}, {"name": "Neg", "opening_balance_minor": -5},
            {"name": "Frac", "opening_balance_minor": 10.5}, {"name": "Bad date", "opening_balance_minor": 5, "opening_date": "2026-02-31"},
            {"name": "Due first", "opening_balance_minor": 5, "opening_date": "2026-02-10", "due_date": "2026-02-01"},
            {"name": "Extra", "colour": "red"}, row("x" * 201), {"name": "Phone", "phone": "1" * 41}]
    report = (await do_import(world, world.a, rows)).json()
    assert report["created"] == 1
    by_index = {}
    for err in report["errors"]:
        by_index.setdefault(err["index"], []).append(err)
        assert set(err) == {"index", "field", "message"} and err["message"]
    assert sorted(by_index) == [1, 2, 3, 4, 5, 6, 7, 8]
    assert by_index[1][0]["field"] == "name" and by_index[2][0]["field"] == "opening_balance_minor"
    assert by_index[3][0]["field"] == "opening_balance_minor"
    assert by_index[4][0]["field"] == "opening_date" and by_index[4][0]["message"] == "must be a date in YYYY-MM-DD format"
    assert by_index[5][0] == {"index": 5, "field": "due_date", "message": "due_date cannot be before opening_date"}
    assert by_index[6][0]["field"] == "colour" and by_index[7][0]["field"] == "name" and by_index[8][0]["field"] == "phone"
    assert [r["action"] for r in report["results"]] == ["create"] + ["error"] * 8


# ---------------------------------------------------------------- commit: creating customers and balances

async def test_commit_creates_customers_with_one_opening_entry_each(world):
    rows = [row("Ravi Kumar", phone=" 99999 11111 ", email="ravi@example.com", address="Lane 4", opening_balance_minor=125050,
                opening_date="2025-12-31", due_date="2026-01-31"),
            row("Sita", opening_balance_minor=7000), row("Plain Customer", phone="88888 22222")]
    response = await do_import(world, world.a, rows, dry_run=False)
    assert response.status_code == 200, response.text
    report = response.json()
    assert report["dry_run"] is False and (report["created"], report["balances"], report["balance_total_minor"]) == (3, 2, 132050)
    ids = [r["client_id"] for r in report["results"]]
    assert all(ids) and len(set(ids)) == 3
    ravi = await client_by_name(world, world.a, "Ravi Kumar")
    assert (ravi["id"], ravi["phone"], ravi["email"], ravi["address"], ravi["status"], ravi["org_id"]) == \
        (ids[0], "99999 11111", "ravi@example.com", "Lane 4", "Active", world.a.org_id)
    (entry,) = await openings(world, world.a, ids[0])
    assert (entry["direction"], entry["amount_minor"], entry["entry_date"], entry["due_date"], entry["status"], entry["org_id"]) == \
        ("DEBIT", 125050, "2025-12-31", "2026-01-31", "active", world.a.org_id)
    assert entry["created_by_user_id"] == world.a.owner_id and entry["currency"]
    (sita,) = await openings(world, world.a, ids[1])
    assert sita["entry_date"] == TODAY                                        # default: today in the org timezone
    assert await openings(world, world.a, ids[2]) == []
    refs = sorted(e["reference_no"] for e in (entry, sita))
    assert refs == ["OB-000001", "OB-000002"]                                 # one consecutive run of reference numbers
    statement = (await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/customer-accounts/{ids[0]}/statement", world.a.owner_id)).json()
    assert statement["summary"]["balance_due_minor"] == 125050


async def test_the_default_due_date_follows_the_org_terms(world):
    await world.db.execute("UPDATE orgs SET default_due_days = 10 WHERE id = ?", [world.a.org_id])
    report = (await do_import(world, world.a, [row("Terms", opening_balance_minor=100, opening_date="2026-01-01")], dry_run=False)).json()
    (entry,) = await openings(world, world.a, report["results"][0]["client_id"])
    assert entry["due_date"] == "2026-01-11"


async def test_a_zero_balance_adds_nothing(world):
    report = (await do_import(world, world.a, [row("Zero", opening_balance_minor=0), row("Null", opening_balance_minor=None)], dry_run=False)).json()
    assert (report["created"], report["balances"]) == (2, 0)
    assert await openings(world, world.a, report["results"][0]["client_id"]) == []


async def test_reference_numbers_continue_after_existing_ones(world):
    first = (await do_import(world, world.a, [row("One", opening_balance_minor=1)], dry_run=False)).json()
    second = (await do_import(world, world.a, [row("Two", opening_balance_minor=1), row("Three", opening_balance_minor=1)], dry_run=False)).json()
    refs = [(await openings(world, world.a, r["client_id"]))[0]["reference_no"] for r in first["results"] + second["results"]]
    assert refs == ["OB-000001", "OB-000002", "OB-000003"]


# ---------------------------------------------------------------- matching, skip and update

async def test_matching_by_phone_digits_then_by_name(world):
    by_phone = await seed_customer(world, world.a, "Old Name", "(98765) 43210")
    by_name = await seed_customer(world, world.a, "Hari Traders")
    report = (await do_import(world, world.a, [row("Whatever", phone="9876543210"), row("HARI traders", phone="77777 00000")])).json()
    assert [(r["action"], r["client_id"]) for r in report["results"]] == [("skip", by_phone), ("skip", by_name)]
    assert (report["created"], report["updated"], report["skipped"]) == (0, 0, 2)


async def test_phone_wins_over_name_when_they_point_at_different_customers(world):
    a = await seed_customer(world, world.a, "Alpha", "11111 11111")
    await seed_customer(world, world.a, "Beta", "22222 22222")
    report = (await do_import(world, world.a, [row("Beta", phone="11111 11111")])).json()
    assert report["results"][0]["client_id"] == a


async def test_skip_leaves_matches_untouched_but_can_still_add_a_first_balance(world):
    cid = await seed_customer(world, world.a, "Meena", "", "", "")
    rows = [row("Meena", phone="55555 66666", email="m@example.com", address="New lane", opening_balance_minor=4200)]
    report = (await do_import(world, world.a, rows, dry_run=False, duplicates="skip")).json()
    assert (report["created"], report["updated"], report["skipped"], report["balances"]) == (0, 0, 1, 1)
    assert report["results"][0] == {"index": 0, "action": "skip", "client_id": cid, "balance_added": True}
    got = await world.db.one("SELECT phone, email, address FROM clients WHERE id = ?", [cid])
    assert (got["phone"], got["email"], got["address"]) == ("", "", "")        # untouched
    (entry,) = await openings(world, world.a, cid)
    assert entry["amount_minor"] == 4200
    assert await events(world, world.a, "client.updated") == []
    assert len(await events(world, world.a, "account.opening_balance_set")) == 1


async def test_duplicates_default_is_skip(world):
    cid = await seed_customer(world, world.a, "Meena")
    await do_import(world, world.a, [row("Meena", phone="123456")], dry_run=False)
    assert (await world.db.one("SELECT phone FROM clients WHERE id = ?", [cid]))["phone"] == ""


async def test_update_fills_blank_contact_fields_and_never_overwrites(world):
    cid = await seed_customer(world, world.a, "Meena", phone="11111 11111", email="", address="Old address")
    rows = [row("Meena", phone="99999 99999", email="meena@example.com", address="Other address")]
    report = (await do_import(world, world.a, rows, dry_run=False, duplicates="update")).json()
    assert (report["created"], report["updated"], report["skipped"]) == (0, 1, 0)
    assert report["results"][0]["action"] == "update" and report["results"][0]["client_id"] == cid
    got = await world.db.one("SELECT name, phone, email, address FROM clients WHERE id = ?", [cid])
    assert (got["name"], got["phone"], got["email"], got["address"]) == ("Meena", "11111 11111", "meena@example.com", "Old address")
    (event,) = await events(world, world.a, "client.updated")
    assert json.loads(event["payload_json"]) == {"source": "import", "fields": ["email"]} and event["entity_id"] == cid


async def test_update_with_nothing_to_fill_counts_as_skipped(world):
    await seed_customer(world, world.a, "Meena", "11111 11111", "m@example.com", "Lane")
    report = (await do_import(world, world.a, [row("Meena", phone="22222 22222", email="x@example.com", address="Y")], duplicates="update")).json()
    assert (report["updated"], report["skipped"]) == (0, 1) and report["results"][0]["action"] == "skip"


async def test_existing_previous_balance_is_a_warning_not_an_error(world):
    cid = await seed_customer(world, world.a, "Meena", "11111 11111")
    first = (await do_import(world, world.a, [row("Meena", opening_balance_minor=3000)], dry_run=False)).json()
    assert first["balances"] == 1
    again = await do_import(world, world.a, [row("Meena", opening_balance_minor=9999), row("Fresh", opening_balance_minor=10)], dry_run=False)
    assert again.status_code == 200, again.text
    report = again.json()
    assert report["errors"] == [] and report["warnings"] == [{"index": 0, "field": "opening_balance_minor", "message": ALREADY}]
    assert (report["created"], report["skipped"], report["balances"], report["balance_total_minor"]) == (1, 1, 1, 10)
    assert report["results"][0]["balance_added"] is False
    (entry,) = await openings(world, world.a, cid)
    assert entry["amount_minor"] == 3000                                      # the first one stands
    assert len(await events(world, world.a, "account.opening_balance_set")) == 2


async def test_a_voided_previous_balance_can_be_replaced(world):
    cid = await seed_customer(world, world.a, "Meena")
    await do_import(world, world.a, [row("Meena", opening_balance_minor=3000)], dry_run=False)
    (entry,) = await openings(world, world.a, cid)
    await world.db.execute("UPDATE account_entries SET status = 'void' WHERE id = ?", [entry["id"]])
    report = (await do_import(world, world.a, [row("Meena", opening_balance_minor=4000)], dry_run=False)).json()
    assert report["balances"] == 1 and report["warnings"] == []
    assert [e["amount_minor"] for e in await openings(world, world.a, cid)] == [3000, 4000]


# ---------------------------------------------------------------- duplicates inside the file, walk-in

async def test_duplicates_inside_the_file_are_row_errors(world):
    rows = [row("Ravi", phone="98765 43210"), row("Someone", phone="98765-43210"), row("RAVI"), row("Unique")]
    report = (await do_import(world, world.a, rows)).json()
    assert [(e["index"], e["field"], e["message"]) for e in report["errors"]] == [
        (1, "phone", "Duplicate phone number in this file (also row 0)"), (2, "name", "Duplicate name in this file (also row 0)")]
    assert report["created"] == 2 and [r["action"] for r in report["results"]] == ["create", "error", "error", "create"]
    response = await do_import(world, world.a, rows, dry_run=False)
    assert response.status_code == 422 and response.json()["detail"]["errors"] == report["errors"]


async def test_two_rows_matching_the_same_existing_customer_are_an_error(world):
    await seed_customer(world, world.a, "Meena", "98765 43210")
    report = (await do_import(world, world.a, [row("Meena"), row("Other name", phone="98765 43210")])).json()
    assert [(e["index"], e["message"]) for e in report["errors"]] == [(1, "Matches the same existing customer as row 0")]


async def test_the_walk_in_customer_is_never_matched(world):
    walk_in = (await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/customer-accounts/walk-in", world.a.owner_id)).json()
    before = await world.db.one("SELECT * FROM clients WHERE id = ?", [walk_in["client_id"]])
    report = (await do_import(world, world.a, [row(walk_in["name"], opening_balance_minor=500)], dry_run=False, duplicates="update")).json()
    assert report["created"] == 1 and report["results"][0]["client_id"] != walk_in["client_id"]
    assert await world.db.one("SELECT * FROM clients WHERE id = ?", [walk_in["client_id"]]) == before
    assert await openings(world, world.a, walk_in["client_id"]) == []


# ---------------------------------------------------------------- all or nothing, limits, events

async def test_a_commit_with_any_bad_row_writes_nothing(world):
    clients, entries, events_before = await count_clients(world, world.a), await count_entries(world, world.a), len(await events(world, world.a, "client.created"))
    response = await do_import(world, world.a, [row("Good", opening_balance_minor=100), {"name": ""}], dry_run=False)
    assert response.status_code == 422
    detail = response.json()["detail"]
    assert detail["dry_run"] is False and detail["created"] == 1 and detail["errors"][0]["index"] == 1
    assert await count_clients(world, world.a) == clients and await count_entries(world, world.a) == entries
    assert len(await events(world, world.a, "client.created")) == events_before
    assert await events(world, world.a, "customers.imported") == []


async def test_the_row_cap_is_500(world):
    rows = [row(f"Customer {i}") for i in range(500)]
    assert (await do_import(world, world.a, rows)).status_code == 200
    assert (await do_import(world, world.a, [*rows, row("one too many")])).status_code == 422
    assert (await do_import(world, world.a, [])).status_code == 422
    assert (await world.request("POST", url(world.a), world.a.owner_id, json={"rows": rows, "dryrun": False})).status_code == 422
    assert (await world.request("POST", url(world.a), world.a.owner_id, json={"rows": ["not an object"]})).status_code == 422


async def test_a_full_batch_commits(world):
    rows = [row(f"Customer {i}", phone=f"90000 {i:05d}", opening_balance_minor=i + 1) for i in range(500)]
    report = (await do_import(world, world.a, rows, dry_run=False)).json()
    assert (report["created"], report["balances"], report["balance_total_minor"]) == (500, 500, sum(range(1, 501)))
    assert (await world.db.one("SELECT COUNT(*) AS n FROM account_entries WHERE org_id = ? AND entry_type = 'OPENING'", [world.a.org_id]))["n"] == 500


async def test_events_one_summary_without_personal_data_plus_the_per_record_events(world):
    before = {t: len(await events(world, world.a, t)) for t in ("client.created", "account.opening_balance_set")}
    rows = [row("Private Person", phone="98765 43210", email="p@example.com", opening_balance_minor=777), row("Second"), row("Third", opening_balance_minor=3)]
    report = (await do_import(world, world.a, rows, dry_run=False)).json()
    (summary,) = await events(world, world.a, "customers.imported")
    payload = json.loads(summary["payload_json"])
    assert payload == {"created": 3, "updated": 0, "skipped": 0, "balances": 2, "balance_total_minor": 780, "rows": 3, "duplicates": "skip"}
    assert summary["actor_id"] == world.a.owner_id and summary["org_id"] == world.a.org_id
    for text in ("Private", "98765", "p@example.com"):
        assert text not in summary["payload_json"]
    created = await events(world, world.a, "client.created")
    assert len(created) == before["client.created"] + 3
    assert [e["entity_id"] for e in created[-3:]] == [r["client_id"] for r in report["results"]]
    opened = await events(world, world.a, "account.opening_balance_set")
    assert len(opened) == before["account.opening_balance_set"] + 2
    entry_ids = [(await openings(world, world.a, report["results"][i]["client_id"]))[0]["id"] for i in (0, 2)]
    assert [e["entity_id"] for e in opened[-2:]] == entry_ids


async def test_commit_on_a_transactional_database(tx_world):
    world = tx_world
    report = (await do_import(world, world.a, [row("Tx", opening_balance_minor=50), row("Tx two")], dry_run=False)).json()
    assert (report["created"], report["balances"]) == (2, 1)


# ---------------------------------------------------------------- roles, tenancy, modules

@pytest.mark.parametrize("role,status", [("viewer", 403), ("cashier", 403), ("member", 200), ("admin", 200), ("owner", 200)])
async def test_roles(world, role, status):
    for dry_run in (True, False):
        response = await do_import(world, world.a, [row(f"By {role} {dry_run}")], user=world.a.user_for(role), dry_run=dry_run)
        assert response.status_code == status, response.text


async def test_a_non_member_is_refused(world):
    assert (await do_import(world, world.a, [row("x")], user=world.b.owner_id)).status_code == 404      # an organization you are not in does not exist
    assert (await do_import(world, world.a, [row("x")], user=world.nobody_id)).status_code == 404
    assert (await world.client.post(url(world.a), json={"rows": [row("x")]})).status_code in (401, 403)


@pytest.mark.parametrize("module", ["customer_accounts", "clients"])
async def test_both_modules_are_required(world, module):
    await world.db.execute("UPDATE org_modules SET enabled = 0 WHERE org_id = ? AND module_id = ?", [world.a.org_id, module])
    response = await do_import(world, world.a, [row("x")])
    assert response.status_code == 403 and module in response.text


async def test_import_never_matches_or_touches_another_orgs_customers(world):
    other = await seed_customer(world, world.b, "Shared Name", "98765 43210")
    report = (await do_import(world, world.a, [row("Shared Name", phone="98765 43210", opening_balance_minor=100)],
                              dry_run=False, duplicates="update")).json()
    assert report["created"] == 1 and report["results"][0]["client_id"] != other
    assert (await world.db.one("SELECT org_id, email, address FROM clients WHERE id = ?", [other]))["org_id"] == world.b.org_id
    assert await openings(world, world.b, other) == [] and await events(world, world.b, "customers.imported") == []
    mine = await client_by_name(world, world.a, "Shared Name")
    assert mine["org_id"] == world.a.org_id
    assert (await openings(world, world.a, mine["id"]))[0]["org_id"] == world.a.org_id
    assert len(await events(world, world.a, "customers.imported")) == 1


# ---------------------------------------------------------------- day close and the customer's own credit days

async def test_a_balance_dated_in_a_closed_day_is_a_row_error_and_a_reopened_day_is_fine(world):
    await world.db.execute("INSERT INTO day_closes (org_id, close_date, status) VALUES (?, '2025-12-31', 'closed')", [world.a.org_id])
    rows = [row("Locked", opening_balance_minor=100, opening_date="2025-12-31"), row("Open day", opening_balance_minor=100, opening_date="2026-01-01"),
            row("No balance, closed date", opening_date="2025-12-31")]
    report = (await do_import(world, world.a, rows)).json()
    assert report["errors"] == [{"index": 0, "field": "opening_date", "message": "This day is closed; ask an owner or admin to reopen it"}]
    assert report["created"] == 2
    assert (await do_import(world, world.a, rows, dry_run=False)).status_code == 422
    await world.db.execute("UPDATE day_closes SET status = 'reopened' WHERE org_id = ?", [world.a.org_id])
    assert (await do_import(world, world.a, rows, dry_run=False)).status_code == 200


async def test_a_matched_customers_balance_is_due_by_their_own_credit_days(world):
    cid = await seed_customer(world, world.a, "Meena")
    await world.db.execute("UPDATE clients SET credit_days = 7 WHERE id = ?", [cid])
    await world.db.execute("UPDATE orgs SET default_due_days = 30 WHERE id = ?", [world.a.org_id])
    report = (await do_import(world, world.a, [row("Meena", opening_balance_minor=100, opening_date="2026-01-01"),
                                               row("Stranger", opening_balance_minor=100, opening_date="2026-01-01")], dry_run=False)).json()
    assert report["balances"] == 2
    assert (await openings(world, world.a, cid))[0]["due_date"] == "2026-01-08"                       # the customer's own terms
    assert (await openings(world, world.a, report["results"][1]["client_id"]))[0]["due_date"] == "2026-01-31"   # the shop's default


# ---------------------------------------------------------------- credit terms (columns of clients, migration 37)

async def terms_of(world, client_id):
    return await world.db.one("SELECT credit_days, credit_limit_minor, meta_json FROM clients WHERE id = ?", [client_id])


async def test_credit_terms_are_written_to_the_columns_of_new_customers_with_audit_events(world):
    rows = [row("With both", credit_days=30, credit_limit_minor=500000, opening_balance_minor=100), row("Days only", credit_days="7"),
            row("Zero limit", credit_limit_minor=0), row("Blank", credit_days="", credit_limit_minor=None), row("None at all")]
    dry = (await do_import(world, world.a, rows)).json()
    assert dry["terms_set"] == 3 and (await client_by_name(world, world.a, "With both")) is None
    report = (await do_import(world, world.a, rows, dry_run=False)).json()
    assert (report["created"], report["terms_set"]) == (5, 3)
    got = [await terms_of(world, r["client_id"]) for r in report["results"]]
    assert [(g["credit_days"], g["credit_limit_minor"]) for g in got] == [(30, 500000), (7, None), (None, 0), (None, None), (None, None)]
    assert all(g["meta_json"] == "{}" for g in got)                            # never meta_json
    events_ = await events(world, world.a, "account.credit_terms_set")
    assert [e["entity_id"] for e in events_] == [report["results"][i]["client_id"] for i in (0, 1, 2)]
    assert json.loads(events_[0]["payload_json"])["after"] == {"credit_days": 30, "credit_limit_minor": 500000}
    (summary,) = await events(world, world.a, "customers.imported")
    assert json.loads(summary["payload_json"])["terms_set"] == 3
    assert len(await openings(world, world.a, report["results"][0]["client_id"])) == 1       # the balance still works with terms


async def test_no_terms_in_the_request_leaves_the_report_and_event_without_terms_keys(world):
    report = (await do_import(world, world.a, [row("Plain", credit_days=None)], dry_run=False)).json()
    assert "terms_set" not in report
    (summary,) = await events(world, world.a, "customers.imported")
    assert "terms_set" not in json.loads(summary["payload_json"])
    assert await events(world, world.a, "account.credit_terms_set") == []


async def test_update_sets_terms_only_where_they_are_null_and_skip_leaves_terms_alone(world):
    blank = await seed_customer(world, world.a, "Blank")
    partial = await seed_customer(world, world.a, "Partial")
    full = await seed_customer(world, world.a, "Full")
    await world.db.execute("UPDATE clients SET credit_days = 10 WHERE id = ?", [partial])
    await world.db.execute("UPDATE clients SET credit_days = 0, credit_limit_minor = 0 WHERE id = ?", [full])
    rows = [row("Blank", credit_days=30, credit_limit_minor=900), row("Partial", credit_days=99, credit_limit_minor=800),
            row("Full", credit_days=45, credit_limit_minor=700)]
    skipped = (await do_import(world, world.a, rows, dry_run=False, duplicates="skip")).json()
    assert skipped["terms_set"] == 0 and skipped["skipped"] == 3
    assert (await terms_of(world, blank))["credit_days"] is None
    report = (await do_import(world, world.a, rows, dry_run=False, duplicates="update")).json()
    assert (report["updated"], report["skipped"], report["terms_set"]) == (2, 1, 2)
    assert [r["action"] for r in report["results"]] == ["update", "update", "skip"]
    got = {c: await terms_of(world, c) for c in (blank, partial, full)}
    assert (got[blank]["credit_days"], got[blank]["credit_limit_minor"]) == (30, 900)
    assert (got[partial]["credit_days"], got[partial]["credit_limit_minor"]) == (10, 800)          # the set 10 stays
    assert (got[full]["credit_days"], got[full]["credit_limit_minor"]) == (0, 0)                  # a set 0 is a real value
    changed = await events(world, world.a, "account.credit_terms_set")
    assert [json.loads(e["payload_json"])["after"] for e in changed] == [
        {"credit_days": 30, "credit_limit_minor": 900}, {"credit_days": 10, "credit_limit_minor": 800}]
    assert json.loads(changed[1]["payload_json"])["before"] == {"credit_days": 10, "credit_limit_minor": None}


async def test_credit_term_validation_messages(world):
    rows = [row("a", credit_days=-1), row("b", credit_days=3651), row("c", credit_days=1.5), row("d", credit_days="abc"),
            row("e", credit_limit_minor=-5), row("f", credit_limit_minor=1.5), row("g", credit_limit_minor=10**13 + 1),
            row("h", credit_days=3650, credit_limit_minor=10**13), row("i", credit_days=True)]
    report = (await do_import(world, world.a, rows)).json()
    assert [(e["index"], e["field"], e["message"]) for e in report["errors"]] == [
        (0, "credit_days", "credit_days must be a whole number from 0 to 3650"), (1, "credit_days", "credit_days must be a whole number from 0 to 3650"),
        (2, "credit_days", "credit_days must be a whole number from 0 to 3650"), (3, "credit_days", "credit_days must be a whole number from 0 to 3650"),
        (4, "credit_limit_minor", "credit_limit_minor cannot be negative"), (5, "credit_limit_minor", "credit_limit_minor must be a whole number"),
        (6, "credit_limit_minor", "credit_limit_minor is too large"), (8, "credit_days", "credit_days must be a whole number from 0 to 3650")]
    assert report["created"] == 1


async def test_the_walk_in_customer_never_gets_terms(world):
    walk_in = (await world.request("POST", f"/api/v1/organizations/{world.a.org_id}/customer-accounts/walk-in", world.a.owner_id)).json()
    report = (await do_import(world, world.a, [row(walk_in["name"], credit_days=5, credit_limit_minor=9)], dry_run=False, duplicates="update")).json()
    assert report["results"][0]["client_id"] != walk_in["client_id"]                    # a different, new customer
    got = await terms_of(world, walk_in["client_id"])
    assert (got["credit_days"], got["credit_limit_minor"]) == (None, None)


# ---------------------------------------------------------------- imported credit days drive the opening balance's due date

async def test_a_new_customers_balance_is_due_by_the_credit_days_of_their_own_row(world):
    await world.db.execute("UPDATE orgs SET default_due_days = 30 WHERE id = ?", [world.a.org_id])
    rows = [row("Slow payer", credit_days=45, opening_balance_minor=100, opening_date="2026-01-01"),
            row("Explicit due", credit_days=45, opening_balance_minor=100, opening_date="2026-01-01", due_date="2026-01-05"),
            row("Zero days", credit_days=0, opening_balance_minor=100, opening_date="2026-01-01"),
            row("No terms", opening_balance_minor=100, opening_date="2026-01-01")]
    report = (await do_import(world, world.a, rows, dry_run=False)).json()
    due = [(await openings(world, world.a, r["client_id"]))[0]["due_date"] for r in report["results"]]
    assert due == ["2026-02-15", "2026-01-05", "2026-01-01", "2026-01-31"]       # +45, the row's own due_date wins, +0, the shop default


async def test_a_matched_customers_blank_credit_days_come_from_the_row_for_the_balance_due_date(world):
    await world.db.execute("UPDATE orgs SET default_due_days = 30 WHERE id = ?", [world.a.org_id])
    blank = await seed_customer(world, world.a, "Blank days")
    set_ = await seed_customer(world, world.a, "Set days")
    await world.db.execute("UPDATE clients SET credit_days = 7 WHERE id = ?", [set_])
    rows = [row("Blank days", credit_days=45, opening_balance_minor=100, opening_date="2026-01-01"),
            row("Set days", credit_days=45, opening_balance_minor=100, opening_date="2026-01-01")]
    assert (await do_import(world, world.a, rows, dry_run=False, duplicates="update")).status_code == 200
    assert (await openings(world, world.a, blank))[0]["due_date"] == "2026-02-15"      # the NULL was filled with 45, the balance follows it
    assert (await openings(world, world.a, set_))[0]["due_date"] == "2026-01-08"       # the stored 7 is never replaced
    assert (await terms_of(world, set_))["credit_days"] == 7


async def test_an_import_never_raises_lowers_or_clears_a_limit_that_is_set(world):
    cid = await seed_customer(world, world.a, "Capped")
    await world.db.execute("UPDATE clients SET credit_limit_minor = 1000 WHERE id = ?", [cid])
    for body in (row("Capped", credit_limit_minor=10**9), row("Capped", credit_limit_minor=5), row("Capped", credit_limit_minor=None, credit_days=3)):
        assert (await do_import(world, world.a, [body], dry_run=False, duplicates="update")).status_code == 200
        assert (await terms_of(world, cid))["credit_limit_minor"] == 1000
    # a limit set after the customers were read is still never overwritten (the write is `only where NULL`)
    await world.db.execute("UPDATE clients SET credit_limit_minor = NULL, credit_days = NULL WHERE id = ?", [cid])
    plan = await do_import(world, world.a, [row("Capped", credit_limit_minor=700)], duplicates="update")
    assert plan.json()["terms_set"] == 1


# ---------------------------------------------------------------- names compare without caring about inner whitespace

async def test_names_that_differ_only_in_whitespace_or_case_are_the_same_customer(world):
    cid = await seed_customer(world, world.a, "Ravi Kumar")
    report = (await do_import(world, world.a, [row("  ravi   KUMAR\t")])).json()
    assert report["results"][0]["action"] == "skip" and report["results"][0]["client_id"] == cid and report["created"] == 0
    inside = (await do_import(world, world.a, [row("Asha Rao"), row("Asha   Rao"), row(" asha rao ")])).json()
    assert [(e["index"], e["message"]) for e in inside["errors"]] == [(1, "Duplicate name in this file (also row 0)"),
                                                                     (2, "Duplicate name in this file (also row 0)")]
