import json

import httpx
import pytest

from app.settings import Settings
from app.turso import TursoError, TursoPipelineClient

# These pin the request shape and error handling against the Hrana protocol
# using a mocked transport. They do NOT prove Turso itself rolls back -- that
# needs `python scripts/verify_turso_transactions.py` against a real database.

STATEMENTS = [
    ("INSERT INTO t (a) VALUES (?)", [1]),
    ("INSERT INTO t (a) VALUES (?)", [2]),
    ("INSERT INTO t (a) VALUES (?)", [3]),
]


def _client(transactional: bool, responder) -> tuple[TursoPipelineClient, list[dict]]:
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        seen.append(body)
        return httpx.Response(200, json=responder(body))

    settings = Settings(turso_url="https://db.example", turso_auth_token="tok", turso_transactional_batches=transactional)
    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return TursoPipelineClient(settings, client=http), seen


def _ok_batch(step_errors: list) -> dict:
    return {"results": [
        {"type": "ok", "response": {"type": "batch", "result": {"step_results": [], "step_errors": step_errors}}},
        {"type": "ok", "response": {"type": "close"}},
    ]}


def _ok_executes(body: dict) -> dict:
    return {"results": [{"type": "ok", "response": {"type": "execute", "result": {}}} for _ in body["requests"]]}


async def test_legacy_batch_sends_independent_execute_requests():
    client, seen = _client(False, _ok_executes)
    await client.batch(STATEMENTS)
    types = [r["type"] for r in seen[0]["requests"]]
    assert types == ["execute", "execute", "execute", "close"]
    assert not any(r.get("stmt", {}).get("sql") == "BEGIN" for r in seen[0]["requests"])


async def test_transactional_batch_wraps_statements_in_begin_commit_rollback():
    client, seen = _client(True, lambda body: _ok_batch([None] * 6))
    await client.batch(STATEMENTS)
    requests = seen[0]["requests"]
    assert [r["type"] for r in requests] == ["batch", "close"]
    steps = requests[0]["batch"]["steps"]
    assert [s["stmt"]["sql"] for s in steps] == ["BEGIN", *[sql for sql, _ in STATEMENTS], "COMMIT", "ROLLBACK"]
    assert "condition" not in steps[0]
    # each statement runs only if the step before it succeeded
    assert [s["condition"] for s in steps[1:4]] == [{"type": "ok", "step": 0}, {"type": "ok", "step": 1}, {"type": "ok", "step": 2}]
    # COMMIT only after the last statement; ROLLBACK only if COMMIT did not succeed
    assert steps[4]["condition"] == {"type": "ok", "step": 3}
    assert steps[5]["condition"] == {"type": "not", "cond": {"type": "ok", "step": 4}}
    assert steps[2]["stmt"]["args"] == [{"type": "integer", "value": "2"}]


async def test_transactional_batch_raises_when_a_statement_step_fails():
    errors = [None, None, {"message": "UNIQUE constraint failed: t.a"}, None, None, None]
    client, _ = _client(True, lambda body: _ok_batch(errors))
    with pytest.raises(TursoError, match="UNIQUE constraint failed"):
        await client.batch(STATEMENTS)


async def test_transactional_batch_raises_when_commit_fails():
    errors = [None, None, None, None, {"message": "database is locked"}, None]
    client, _ = _client(True, lambda body: _ok_batch(errors))
    with pytest.raises(TursoError, match="database is locked"):
        await client.batch(STATEMENTS)


async def test_single_statement_batch_skips_the_transaction_wrapper():
    client, seen = _client(True, _ok_executes)
    await client.batch(STATEMENTS[:1])
    assert [r["type"] for r in seen[0]["requests"]] == ["execute", "close"]


async def test_legacy_batch_returns_one_result_per_statement_with_the_inserted_ids():
    def responder(body: dict) -> dict:
        results = [{"type": "ok", "response": {"type": "execute", "result": {"affected_row_count": 1, "last_insert_rowid": str(100 + i)}}}
                   for i, _ in enumerate(body["requests"][:-1])]
        return {"results": [*results, {"type": "ok", "response": {"type": "close"}}]}

    client, _ = _client(False, responder)
    results = await client.batch(STATEMENTS)
    assert [(r.affected_rows, r.last_insert_id) for r in results] == [(1, 100), (1, 101), (1, 102)]


async def test_transactional_batch_returns_the_callers_step_results_not_begin_or_commit():
    step_results = [
        {"affected_row_count": 0},                                       # BEGIN
        {"affected_row_count": 1, "last_insert_rowid": "11"},
        {"affected_row_count": 1, "last_insert_rowid": "12"},
        {"affected_row_count": 1, "last_insert_rowid": "13"},
        {"affected_row_count": 0},                                       # COMMIT
        None,                                                            # ROLLBACK skipped
    ]
    body = {"results": [
        {"type": "ok", "response": {"type": "batch", "result": {"step_results": step_results, "step_errors": [None] * 6}}},
        {"type": "ok", "response": {"type": "close"}},
    ]}
    client, _ = _client(True, lambda request: body)
    results = await client.batch(STATEMENTS)
    assert [r.last_insert_id for r in results] == [11, 12, 13]


# ---------------------------------------------------------------- read snapshot

def _rows_batch(rows_per_step: list[list[list]]) -> dict:
    step_results = [{}]   # BEGIN
    for rows in rows_per_step:
        step_results.append({
            "cols": [{"name": "n"}, {"name": "label"}],
            "rows": [[{"type": "integer", "value": str(n)}, {"type": "text", "value": label}] for n, label in rows],
        })
    step_results += [{}, None]
    return {"results": [
        {"type": "ok", "response": {"type": "batch", "result": {"step_results": step_results, "step_errors": [None] * len(step_results)}}},
        {"type": "ok", "response": {"type": "close"}},
    ]}


async def test_query_all_reads_every_table_in_one_transaction_and_decodes_the_rows():
    client, seen = _client(False, lambda body: _rows_batch([[(1, "a"), (2, "b")], []]))
    result = await client.query_all([("SELECT n, label FROM x", []), ("SELECT n, label FROM y", [])])
    assert result == [[{"n": 1, "label": "a"}, {"n": 2, "label": "b"}], []]
    assert len(seen) == 1                                  # one round trip
    steps = seen[0]["requests"][0]["batch"]["steps"]
    sqls = [s["stmt"]["sql"] for s in steps]
    assert sqls == ["BEGIN", "SELECT n, label FROM x", "SELECT n, label FROM y", "COMMIT", "ROLLBACK"]
    assert steps[1]["condition"] == {"type": "ok", "step": 0}


async def test_query_all_raises_when_a_select_fails():
    def responder(body):
        errors = [None, {"message": "no such table: x"}, None, None, None]
        return {"results": [
            {"type": "ok", "response": {"type": "batch", "result": {"step_results": [], "step_errors": errors}}},
            {"type": "ok", "response": {"type": "close"}}]}
    client, _ = _client(False, responder)
    with pytest.raises(TursoError, match="no such table"):
        await client.query_all([("SELECT * FROM x", [])])


async def test_query_all_with_nothing_to_read_makes_no_request():
    client, seen = _client(False, _ok_executes)
    assert await client.query_all([]) == []
    assert seen == []


@pytest.mark.parametrize("data", [b"", b"a", b"ab", b"abc", b"\x00\xffabc", bytes(range(256))])
def test_binary_values_decode_whether_or_not_the_server_pads_its_base64(data):
    import base64
    padded = base64.b64encode(data).decode()
    for encoded in (padded, padded.rstrip("=")):       # a real libSQL server sends it unpadded
        assert TursoPipelineClient._decode_value({"type": "blob", "base64": encoded}) == data
