"""API keys, agent scopes, rate limiting, tool definitions and idempotency (ARCHITECTURE.md §10.5)."""
from __future__ import annotations

import asyncio
import hashlib
import re

import pytest

import api_world
from app import apikeys, main
from app.scopes import ROUTE_SCOPES, SCOPES
from test_tenancy_matrix import ROUTES

INVOICE = {"kind": "invoice", "issue_date": "2026-02-01T00:00:00Z", "items": [{"description": "Work", "quantity": 1, "unit_price": 100}]}


@pytest.fixture(autouse=True)
def _fresh_rate_limiter():
    apikeys.RATE_LIMITER.reset()
    yield
    apikeys.RATE_LIMITER.reset()


def base(org) -> str:
    return f"/api/v1/organizations/{org.org_id}"


async def make_key(world, scopes, *, name="test agent", expires_in_days=None) -> dict:
    response = await world.request("POST", base(world.a) + "/api-keys", world.a.admin_id,
                                   json={"name": name, "scopes": scopes, "expires_in_days": expires_in_days})
    assert response.status_code == 200, response.text
    return response.json()


async def as_key(world, method, path, key, **kwargs):
    return await world.request_with_key(method, base(world.a) + path, key["key"] if isinstance(key, dict) else key, **kwargs)


async def events_since(world, before):
    return await world.db.query("SELECT * FROM events WHERE id > ? ORDER BY id", [before])


async def last_event_id(world) -> int:
    return (await world.db.one("SELECT COALESCE(MAX(id), 0) AS n FROM events"))["n"]


# ---------------------------------------------------------------- key lifecycle

async def test_a_new_key_is_shown_once_and_only_its_hash_is_stored(world):
    created = await make_key(world, ["clients:read"], name="ci")
    assert created["key"].startswith("rk_live_") and created["key_prefix"] == created["key"][:12]
    stored = await world.db.one("SELECT * FROM api_keys WHERE id = ?", [created["id"]])
    assert stored["key_hash"] == hashlib.sha256(created["key"].encode()).hexdigest()
    assert created["key"] not in "".join(str(v) for v in stored.values())
    listed = (await world.request("GET", base(world.a) + "/api-keys", world.a.admin_id)).json()
    entry = next(k for k in listed if k["id"] == created["id"])
    assert "key" not in entry and "key_hash" not in entry and entry["scopes"] == ["clients:read"] and entry["key_prefix"] == created["key"][:12]


async def test_key_creation_is_validated(world):
    for body in ({"name": "x", "scopes": ["nope:read"]}, {"name": "x", "scopes": []}, {"name": "", "scopes": ["clients:read"]},
                 {"name": "x", "scopes": ["clients:read"], "expires_in_days": 0}):
        response = await world.request("POST", base(world.a) + "/api-keys", world.a.admin_id, json=body)
        assert response.status_code == 422, body


async def test_an_organization_has_a_limit_on_active_keys(world):
    existing = (await world.db.one("SELECT COUNT(*) AS n FROM api_keys WHERE org_id = ? AND revoked_at IS NULL", [world.a.org_id]))["n"]
    for _ in range(apikeys.MAX_ACTIVE_KEYS_PER_ORG - existing):
        await make_key(world, ["org:read"])
    response = await world.request("POST", base(world.a) + "/api-keys", world.a.admin_id, json={"name": "one too many", "scopes": ["org:read"]})
    assert response.status_code == 422 and "at most" in response.text


async def test_a_revoked_key_stops_working_and_revoking_twice_is_fine(world):
    key = await make_key(world, ["clients:read"])
    assert (await as_key(world, "GET", "/clients", key)).status_code == 200
    assert (await world.request("DELETE", f"{base(world.a)}/api-keys/{key['id']}", world.a.admin_id)).status_code == 204
    assert (await as_key(world, "GET", "/clients", key)).status_code == 401
    assert (await world.request("DELETE", f"{base(world.a)}/api-keys/{key['id']}", world.a.admin_id)).status_code == 204
    assert (await world.request("DELETE", f"{base(world.a)}/api-keys/999999", world.a.admin_id)).status_code == 404


async def test_an_expired_key_is_rejected(world):
    key = await make_key(world, ["clients:read"], expires_in_days=1)
    assert (await as_key(world, "GET", "/clients", key)).status_code == 200
    await world.db.execute("UPDATE api_keys SET expires_at = '2000-01-01 00:00:00' WHERE id = ?", [key["id"]])
    assert (await as_key(world, "GET", "/clients", key)).status_code == 401


async def test_last_used_is_recorded_and_only_refreshed_when_stale(world):
    key = await make_key(world, ["clients:read"])
    assert (await world.db.one("SELECT last_used_at FROM api_keys WHERE id = ?", [key["id"]]))["last_used_at"] is None
    await as_key(world, "GET", "/clients", key)
    first = (await world.db.one("SELECT last_used_at FROM api_keys WHERE id = ?", [key["id"]]))["last_used_at"]
    assert first
    await world.db.execute("UPDATE api_keys SET last_used_at = '2999-01-01 00:00:00' WHERE id = ?", [key["id"]])
    await as_key(world, "GET", "/clients", key)
    assert (await world.db.one("SELECT last_used_at FROM api_keys WHERE id = ?", [key["id"]]))["last_used_at"] == "2999-01-01 00:00:00"
    await world.db.execute("UPDATE api_keys SET last_used_at = '2000-01-01 00:00:00' WHERE id = ?", [key["id"]])
    await as_key(world, "GET", "/clients", key)
    assert (await world.db.one("SELECT last_used_at FROM api_keys WHERE id = ?", [key["id"]]))["last_used_at"] > "2020"


async def test_keys_a_person_created_stop_working_when_they_leave_the_organization(world):
    key = await make_key(world, ["clients:read"])          # created by the org A admin
    assert (await world.request("DELETE", f"{base(world.a)}/members/{world.a.admin_id}", world.a.owner_id)).status_code == 204
    assert (await as_key(world, "GET", "/clients", key)).status_code == 401


# ---------------------------------------------------------------- authentication

@pytest.mark.parametrize("token", ["rk_live_" + "x" * 43, "rk_live_", "rk_test_abc"])
async def test_garbage_keys_are_rejected(world, token):
    assert (await as_key(world, "GET", "/clients", token)).status_code == 401


async def test_a_key_only_works_inside_its_own_organization(world):
    response = await world.request_with_key("GET", base(world.b) + "/clients", world.a.api_key)
    assert response.status_code == 404
    assert "Org A" not in response.text and "Org B" not in response.text


async def test_a_key_cannot_use_account_level_endpoints(world):
    for method, path in (("GET", "/api/v1/auth/me"), ("GET", "/api/v1/organizations"), ("POST", "/api/v1/organizations")):
        response = await world.request_with_key(method, path, world.a.api_key, **({"json": {"name": "x"}} if method == "POST" else {}))
        assert response.status_code == 403, path


# ---------------------------------------------------------------- scopes

async def test_a_key_can_only_use_the_scopes_it_was_given(world):
    key = await make_key(world, ["clients:read"])
    assert (await as_key(world, "GET", "/clients", key)).status_code == 200
    assert (await as_key(world, "POST", "/clients", key, json={"name": "Nope"})).status_code == 403
    assert (await as_key(world, "GET", "/projects", key)).status_code == 403


async def test_even_a_key_with_every_scope_cannot_reach_human_only_routes(world):
    a = world.a
    human_only = [
        ("GET", "/members", None), ("POST", "/members", {"display_name": "X", "email": "x@example.com", "role": "member"}),
        ("PUT", "/modules", {"enabled_modules": ["dashboard"]}), ("POST", "/apply-preset", {"business_type": "retail"}),
        ("PUT", "", {"name": "Renamed"}), ("GET", "/api-keys", None), ("POST", "/api-keys", {"name": "x", "scopes": ["org:read"]}),
        ("DELETE", f"/api-keys/{a.api_key_id}", None), ("GET", "/events", None), ("GET", "/employees", None), ("GET", "/letters", None),
        ("DELETE", f"/clients/{a.client_id}", None), ("DELETE", f"/payments/{a.payment_id}", None),
        ("PATCH", f"/documents/{a.draft_invoice_id}/status", {"status": "open"}),
        ("POST", f"/quotes/{a.quote_id}/convert-to-invoice", INVOICE), ("GET", "/tax-rates", None),
    ]
    for method, path, body in human_only:
        response = await as_key(world, method, path, a.api_key, **({"json": body} if body is not None else {}))
        assert response.status_code == 403, f"{method} {path} -> {response.status_code}"


def test_every_agent_route_exists_needs_only_member_rights_and_never_deletes():
    matrix = {(r.method, r.template): r for r in ROUTES}
    for (method, template), scope in ROUTE_SCOPES.items():
        assert (method, template) in matrix, f"agent route no longer exists: {method} {template}"
        assert scope in SCOPES, scope
        assert matrix[(method, template)].role in ("viewer", "member"), f"agents must not reach admin routes: {method} {template}"
        assert method != "DELETE", f"agents must not delete: {template}"


# ---------------------------------------------------------------- what an agent does

async def test_an_agents_changes_are_attributed_to_the_agent(world):
    key = await make_key(world, ["clients:write"])
    before = await last_event_id(world)
    response = await as_key(world, "POST", "/clients", key, json={"name": "Made by agent"})
    assert response.status_code == 200
    (event,) = await events_since(world, before)
    assert (event["event_type"], event["actor_type"], event["actor_id"], event["created_by_user_id"], event["org_id"]) == \
        ("client.created", "agent", key["id"], None, world.a.org_id)
    assert event["ip_address"] and event["correlation_id"]


async def test_an_agent_can_draft_documents_but_never_issue_them(world):
    key = await make_key(world, ["documents:draft", "documents:read"])
    draft = await as_key(world, "POST", "/documents", key, json={**INVOICE, "status": "draft"})
    assert draft.status_code == 200
    assert draft.json()["created_by_user_id"] == world.a.admin_id       # accountable to the person who made the key
    issued = await as_key(world, "POST", "/documents", key, json={**INVOICE, "status": "approved"})
    assert issued.status_code == 403
    edit = {**INVOICE, "reference": "edited", "status": "approved"}
    assert (await as_key(world, "PUT", f"/documents/{draft.json()['id']}", key, json=edit)).status_code == 403
    assert (await as_key(world, "PUT", f"/documents/{draft.json()['id']}", key, json={**INVOICE, "reference": "edited"})).status_code == 200
    transitions = (await as_key(world, "GET", f"/documents/{draft.json()['id']}/transitions", key)).json()
    assert "approved" not in transitions["allowed"]


async def test_an_agent_can_record_a_payment_only_on_an_issued_invoice(world):
    key = await make_key(world, ["payments:record", "documents:draft"])
    payment = {"amount": 10, "payment_date": "2026-02-02"}
    on_draft = await as_key(world, "POST", f"/invoices/{world.a.draft_invoice_id}/payments", key, json=payment)
    assert on_draft.status_code == 422
    before = await last_event_id(world)
    on_issued = await as_key(world, "POST", f"/invoices/{world.a.invoice_id}/payments", key, json=payment)
    assert on_issued.status_code == 200
    recorded = [e for e in await events_since(world, before) if e["event_type"] == "payment.recorded"]
    assert recorded and recorded[0]["actor_type"] == "agent" and recorded[0]["actor_id"] == key["id"]


# ---------------------------------------------------------------- rate limit

async def test_a_key_is_rate_limited_but_others_are_not(world, monkeypatch):
    monkeypatch.setattr(api_world.SETTINGS, "agent_rate_limit_per_minute", 3)
    key = await make_key(world, ["org:read"])
    statuses = [(await as_key(world, "GET", "", key)).status_code for _ in range(5)]
    assert statuses == [200, 200, 200, 429, 429]
    limited = await as_key(world, "GET", "", key)
    assert limited.headers["retry-after"].isdigit()
    assert (await world.request_with_key("GET", base(world.a), world.a.api_key)).status_code == 200      # a different key
    assert (await world.request("GET", base(world.a), world.a.owner_id)).status_code == 200              # people are not limited


async def test_the_rate_limit_can_be_switched_off(world, monkeypatch):
    monkeypatch.setattr(api_world.SETTINGS, "agent_rate_limit_per_minute", 0)
    for _ in range(10):
        assert (await world.request_with_key("GET", base(world.a), world.a.api_key)).status_code == 200


# ---------------------------------------------------------------- tools

async def test_operation_ids_are_stable_readable_and_unique():
    ids = [operation["operationId"] for path in main.app.openapi()["paths"].values() for operation in path.values()]
    assert len(ids) == len(set(ids))
    assert all(re.fullmatch(r"[a-z][a-z0-9_]*", i) for i in ids), [i for i in ids if not re.fullmatch(r"[a-z][a-z0-9_]*", i)]
    assert {"list_clients", "create_client", "get_document", "record_payment"} <= set(ids)


async def test_the_tool_list_is_filtered_by_the_keys_scopes(world):
    without_org_read = await make_key(world, ["clients:read", "clients:write"])
    assert (await as_key(world, "GET", "/agent-tools", without_org_read)).status_code == 403      # listing tools needs org:read
    key = await make_key(world, ["org:read", "clients:read", "clients:write"])
    tools = (await as_key(world, "GET", "/agent-tools", key)).json()
    names = {t["name"] for t in tools["tools"]}
    assert names == {"get_organization", "get_org_modules", "agent_tools", "list_clients", "get_client_overview", "create_client", "update_client"}
    create = next(t for t in tools["tools"] if t["name"] == "create_client")
    assert create["method"] == "POST" and create["scope"] == "clients:write" and "Idempotency-Key" in create["idempotency"]
    assert all(p["name"] != "org_id" for t in tools["tools"] for p in t["parameters"])
    assert "ClientPayload" in tools["definitions"] and "properties" in tools["definitions"]["ClientPayload"]


async def test_a_person_sees_every_tool_or_filters_by_scope(world):
    everything = (await world.request("GET", base(world.a) + "/agent-tools", world.a.viewer_id)).json()
    assert len(everything["tools"]) == len(ROUTE_SCOPES)
    only = (await world.request("GET", base(world.a) + "/agent-tools?scopes=payments:record", world.a.viewer_id)).json()
    assert {t["name"] for t in only["tools"]} == {"record_payment"}


# ---------------------------------------------------------------- idempotency

async def _client_count(world) -> int:
    return (await world.db.one("SELECT COUNT(*) AS n FROM clients WHERE org_id = ?", [world.a.org_id]))["n"]


async def test_a_repeated_request_with_the_same_key_is_replayed_not_repeated(world):
    before = await _client_count(world)
    headers = {"Idempotency-Key": "abc-123"}
    first = await world.request("POST", base(world.a) + "/clients", world.a.member_id, json={"name": "Once"}, headers=headers)
    second = await world.request("POST", base(world.a) + "/clients", world.a.member_id, json={"name": "Once"}, headers=headers)
    assert first.status_code == second.status_code == 200
    assert first.json() == second.json()
    assert "idempotent-replay" not in first.headers and second.headers["idempotent-replay"] == "true"
    assert await _client_count(world) == before + 1


async def test_the_same_key_with_a_different_body_is_rejected(world):
    headers = {"Idempotency-Key": "abc-123"}
    await world.request("POST", base(world.a) + "/clients", world.a.member_id, json={"name": "One"}, headers=headers)
    changed = await world.request("POST", base(world.a) + "/clients", world.a.member_id, json={"name": "Two"}, headers=headers)
    assert changed.status_code == 422 and "different request" in changed.text


async def test_a_failed_request_is_not_remembered(world):
    headers = {"Idempotency-Key": "retry-me"}
    bad = await world.request("POST", base(world.a) + "/clients", world.a.member_id, json={"name": ""}, headers=headers)
    assert bad.status_code == 422
    good = await world.request("POST", base(world.a) + "/clients", world.a.member_id, json={"name": "Fixed"}, headers=headers)
    assert good.status_code == 200
    assert (await world.db.query("SELECT status_code FROM idempotency_keys WHERE idem_key = 'retry-me'"))[0]["status_code"] == 200


async def test_a_request_still_in_flight_answers_409(world):
    body = {"name": "Slow"}
    headers = {"Idempotency-Key": "slow-1"}
    first = await world.request("POST", base(world.a) + "/clients", world.a.member_id, json=body, headers=headers)
    stored = await world.db.one("SELECT request_hash FROM idempotency_keys WHERE idem_key = 'slow-1'")
    await world.db.execute("UPDATE idempotency_keys SET status_code = NULL, response_json = NULL WHERE idem_key = 'slow-1'")
    again = await world.request("POST", base(world.a) + "/clients", world.a.member_id, json=body, headers=headers)
    assert first.status_code == 200 and again.status_code == 409 and stored["request_hash"]


async def test_simultaneous_duplicates_create_only_one_record(world):
    before = await _client_count(world)
    call = lambda: world.request("POST", base(world.a) + "/clients", world.a.member_id, json={"name": "Race"}, headers={"Idempotency-Key": "race-1"})
    responses = await asyncio.gather(call(), call(), call())
    assert {r.status_code for r in responses} <= {200, 409}
    assert any(r.status_code == 200 for r in responses)
    assert await _client_count(world) == before + 1


async def test_keys_are_private_to_the_caller_and_the_organization(world):
    headers = {"Idempotency-Key": "shared"}
    a_member = await world.request("POST", base(world.a) + "/clients", world.a.member_id, json={"name": "Same"}, headers=headers)
    a_admin = await world.request("POST", base(world.a) + "/clients", world.a.admin_id, json={"name": "Same"}, headers=headers)
    b_member = await world.request("POST", base(world.b) + "/clients", world.b.member_id, json={"name": "Same"}, headers=headers)
    agent = await world.request_with_key("POST", base(world.a) + "/clients", world.a.api_key, json={"name": "Same"}, headers=headers)
    ids = {r.json()["id"] for r in (a_member, a_admin, b_member, agent)}
    assert len(ids) == 4


async def test_without_the_header_every_request_creates_a_record(world):
    before = await _client_count(world)
    for _ in range(2):
        await world.request("POST", base(world.a) + "/clients", world.a.member_id, json={"name": "Dup"})
    assert await _client_count(world) == before + 2


async def test_agents_can_retry_safely_and_a_payment_is_recorded_once(world):
    payment = {"amount": 10, "payment_date": "2026-02-02"}
    headers = {"Idempotency-Key": "pay-1"}
    path = f"{base(world.a)}/invoices/{world.a.invoice_id}/payments"
    before = (await world.db.one("SELECT COUNT(*) AS n FROM invoice_payments WHERE invoice_id = ?", [world.a.invoice_id]))["n"]
    first = await world.request_with_key("POST", path, world.a.api_key, json=payment, headers=headers)
    second = await world.request_with_key("POST", path, world.a.api_key, json=payment, headers=headers)
    assert first.status_code == second.status_code == 200 and first.json() == second.json()
    assert (await world.db.one("SELECT COUNT(*) AS n FROM invoice_payments WHERE invoice_id = ?", [world.a.invoice_id]))["n"] == before + 1


async def test_key_creation_responses_are_never_stored(world):
    headers = {"Idempotency-Key": "make-key"}
    body = {"name": "twice", "scopes": ["org:read"]}
    first = await world.request("POST", base(world.a) + "/api-keys", world.a.admin_id, json=body, headers=headers)
    second = await world.request("POST", base(world.a) + "/api-keys", world.a.admin_id, json=body, headers=headers)
    assert first.json()["key"] != second.json()["key"]
    assert await world.db.query("SELECT id FROM idempotency_keys WHERE idem_key = 'make-key'") == []


async def test_an_oversized_key_is_rejected(world):
    response = await world.request("POST", base(world.a) + "/clients", world.a.member_id, json={"name": "x"}, headers={"Idempotency-Key": "k" * 201})
    assert response.status_code == 422


def test_a_stored_success_with_no_body_replays_without_a_body():
    from app.idempotency import _replay
    response = _replay({"request_hash": "h", "status_code": 204, "response_json": ""}, "h")
    assert response.status_code == 204 and response.body == b"" and response.headers["idempotent-replay"] == "true"


async def test_idempotency_keys_are_kept_for_two_weeks_not_two_days(world, monkeypatch):
    """A client that was offline for several days can still retry without creating a duplicate."""
    from app import idempotency
    monkeypatch.setattr(idempotency.secrets, "randbelow", lambda n: 0)      # prune on every request instead of one in twenty
    base = f"/api/v1/organizations/{world.a.org_id}"
    body = {"name": "Retry Client"}
    first = await world.request("POST", base + "/clients", world.a.owner_id, json=body, headers={"Idempotency-Key": "offline-1"})
    assert first.status_code == 200
    await world.db.execute("UPDATE idempotency_keys SET created_at = datetime('now', '-10 days')")
    # Any later idempotent request prunes expired keys; a 10-day-old one must survive it.
    await world.request("POST", base + "/clients", world.a.owner_id, json={"name": "Other"}, headers={"Idempotency-Key": "other-1"})
    replay = await world.request("POST", base + "/clients", world.a.owner_id, json=body, headers={"Idempotency-Key": "offline-1"})
    assert replay.status_code == 200 and replay.json()["id"] == first.json()["id"]
    await world.db.execute("UPDATE idempotency_keys SET created_at = datetime('now', '-15 days') WHERE idem_key = 'offline-1'")
    await world.request("POST", base + "/clients", world.a.owner_id, json={"name": "Third"}, headers={"Idempotency-Key": "third-1"})
    assert await world.db.one("SELECT 1 AS x FROM idempotency_keys WHERE idem_key = 'offline-1'") is None
