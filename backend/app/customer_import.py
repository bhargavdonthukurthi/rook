"""Customer import (retail `customer_accounts` module): move an existing credit book into Rook in one go.

Contract: docs/retail-api-contract.md ("Customer import"). A row is a customer, and optionally what that customer owes today (an
OPENING debit through the same code as `POST /customer-accounts/{client_id}/opening-balance`: one per customer, reference `OB-`).
Every query is scoped by `org_id`; a committed request is ONE atomic unit of work (all rows or none), with its events.
"""
from __future__ import annotations

import json
import re
from typing import Any, Literal

from fastapi import HTTPException
from pydantic import Field, ValidationError, ValidationInfo, field_validator

from . import customer_accounts as accounts
from . import credit_terms, day_close
from .events import LAST_INSERT, Latest, UnitOfWork, _only_if_rows_changed, event_statement
from .schemas import APIModel
from .turso import TursoPipelineClient

IMPORT_MAX_ROWS = 500
ALREADY_HAS_OPENING = "This customer already has a previous balance; the balance in this row was not added"
CREDIT_DAYS_INVALID = "credit_days must be a whole number from 0 to 3650"
CREDIT_LIMIT_INVALID = "credit_limit_minor must be a whole number"
CREDIT_LIMIT_NEGATIVE = "credit_limit_minor cannot be negative"
CREDIT_LIMIT_LARGE = "credit_limit_minor is too large"
_NON_DIGITS = re.compile(r"\D")
_EXPORTED_PHONE = re.compile(r'="(\+?[0-9][0-9 ()\-]*)"')      # csv_export.phone_cell's text literal
_TERMS = ("credit_days", "credit_limit_minor")


class CustomerImportRow(APIModel):
    name: str = Field(min_length=1, max_length=200)
    phone: str | None = Field(default=None, max_length=40)
    email: str | None = Field(default=None, max_length=200)
    address: str | None = Field(default=None, max_length=500)
    opening_balance_minor: int | None = Field(default=None, ge=0, le=accounts.MAX_MINOR)
    opening_date: str | None = None
    due_date: str | None = None
    credit_days: int | None = None
    credit_limit_minor: int | None = None

    @field_validator("credit_days", mode="before")
    @classmethod
    def _valid_days(cls, value: Any) -> Any:
        if value is None or (isinstance(value, str) and not value.strip()):
            return None
        if isinstance(value, bool) or not isinstance(value, (int, float, str)):
            raise ValueError(CREDIT_DAYS_INVALID)
        try:
            number = float(value)
            days = int(number)
        except (TypeError, ValueError, OverflowError):
            raise ValueError(CREDIT_DAYS_INVALID) from None
        if days != number or not 0 <= days <= credit_terms.MAX_DAYS:
            raise ValueError(CREDIT_DAYS_INVALID)
        return days

    @field_validator("credit_limit_minor", mode="before")
    @classmethod
    def _valid_limit(cls, value: Any) -> Any:
        if value is None or (isinstance(value, str) and not value.strip()):
            return None
        if isinstance(value, bool) or not isinstance(value, (int, float, str)):
            raise ValueError(CREDIT_LIMIT_INVALID)
        try:
            number = float(value)
            limit = int(number)
        except (TypeError, ValueError, OverflowError):
            raise ValueError(CREDIT_LIMIT_INVALID) from None
        if limit != number:
            raise ValueError(CREDIT_LIMIT_INVALID)
        if limit < 0:
            raise ValueError(CREDIT_LIMIT_NEGATIVE)
        if limit > credit_terms.MAX_MINOR:
            raise ValueError(CREDIT_LIMIT_LARGE)
        return limit

    @field_validator("name", "phone", "email", "address", mode="before")
    @classmethod
    def _trim(cls, value: Any, info: ValidationInfo) -> Any:
        if not isinstance(value, str):
            return value
        value = value.strip()
        if info.field_name == "phone":          # a phone from our own CSV export (="+91 98765 43210"): the number inside, not the wrapper
            wrapped = _EXPORTED_PHONE.fullmatch(value)
            if wrapped:
                return wrapped.group(1)
        return value

    @field_validator("opening_date", "due_date", mode="before")
    @classmethod
    def _valid_date(cls, value: Any) -> Any:
        if value is None or (isinstance(value, str) and not value.strip()):
            return None
        if not isinstance(value, str):
            return value
        try:
            return accounts._check_date(value)
        except ValueError:
            raise ValueError("must be a date in YYYY-MM-DD format") from None      # also for 2026-02-31, in plain words


class CustomerImportPayload(APIModel):
    # Rows stay raw objects so that one bad row becomes a per-row error in the report instead of failing the whole request.
    rows: list[dict[str, Any]] = Field(
        min_length=1, max_length=IMPORT_MAX_ROWS,
        json_schema_extra={"items": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "minLength": 1, "maxLength": 200},
                "phone": {"anyOf": [{"type": "string", "maxLength": 40}, {"type": "null"}]},
                "email": {"anyOf": [{"type": "string", "maxLength": 200}, {"type": "null"}]},
                "address": {"anyOf": [{"type": "string", "maxLength": 500}, {"type": "null"}]},
                "opening_balance_minor": {"anyOf": [{"type": "integer", "minimum": 0, "maximum": accounts.MAX_MINOR}, {"type": "null"}]},
                "opening_date": {"anyOf": [{"type": "string"}, {"type": "null"}]},
                "due_date": {"anyOf": [{"type": "string"}, {"type": "null"}]},
                "credit_days": {"anyOf": [{"type": "integer", "minimum": 0, "maximum": credit_terms.MAX_DAYS}, {"type": "null"}]},
                "credit_limit_minor": {"anyOf": [{"type": "integer", "minimum": 0, "maximum": credit_terms.MAX_MINOR}, {"type": "null"}]},
            },
            "required": ["name"],
        }},
    )
    dry_run: bool = True
    duplicates: Literal["skip", "update"] = "skip"


def _fold(value: str) -> str:
    """The key two names are compared by: trimmed, every run of whitespace one space ('Ravi  Kumar' = 'Ravi Kumar'), and case-folded
    the way SQLite's NOCASE collation does (ASCII only), as the item import does."""
    return "".join(ch.lower() if ch < "\x80" else ch for ch in " ".join(value.split()))


def _digits(value: Any) -> str:
    return _NON_DIGITS.sub("", str(value or ""))


def _row_errors(index: int, exc: ValidationError) -> list[dict[str, Any]]:
    out = []
    for err in exc.errors():
        field = ".".join(str(part) for part in err.get("loc", ()))
        out.append({"index": index, "field": field, "message": str(err.get("msg", "Invalid value")).removeprefix("Value error, ")})
    return out


_FILLABLE = ("phone", "email", "address")


async def import_customers(db: TursoPipelineClient, org_id: int, user_id: int | None, payload: CustomerImportPayload) -> dict[str, Any]:
    """Validate (always) and, unless `dry_run`, write a batch of customers and their opening balances atomically. With any row error
    and `dry_run` false nothing is written and a 422 carries the report."""
    errors: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []
    parsed: list[CustomerImportRow | None] = []
    for index, raw in enumerate(payload.rows):
        try:
            parsed.append(CustomerImportRow.model_validate(raw))
        except ValidationError as exc:
            parsed.append(None)
            errors += _row_errors(index, exc)

    today = await accounts._org_today(db, org_id)
    currency, default_days = await accounts._org_settings(db, org_id)

    # The customers that can be matched: every one of this org except the system walk-in customer.
    by_phone: dict[str, dict[str, Any]] = {}
    by_name: dict[str, dict[str, Any]] = {}
    # SELECT *: the due date of a matched customer's balance follows that customer's credit days, whichever column holds them.
    for client in await db.query("SELECT * FROM clients WHERE org_id = ? ORDER BY id", [org_id]):
        if accounts._is_walk_in(client):
            continue
        digits = _digits(client.get("phone"))
        if digits:
            by_phone.setdefault(digits, client)
        by_name.setdefault(_fold(str(client["name"])), client)
    has_opening = {int(r["client_id"]) for r in await db.query(
        "SELECT DISTINCT client_id FROM account_entries WHERE org_id = ? AND entry_type = 'OPENING' AND status = 'active'", [org_id])}

    closed_days: dict[str, bool] = {}              # a closed day takes no new entries, as in the single opening-balance route

    async def day_is_closed(day: str) -> bool:
        if day not in closed_days:
            try:
                await day_close.ensure_day_open(db, org_id, day)
                closed_days[day] = False
            except HTTPException:
                closed_days[day] = True
        return closed_days[day]

    seen_phone: dict[str, int] = {}
    seen_name: dict[str, int] = {}
    claimed: dict[int, int] = {}                 # existing customer id -> the first row that matched it
    plan: list[dict[str, Any]] = []
    for index, row in enumerate(parsed):
        if row is None:
            plan.append({"action": "error"})
            continue
        before = len(errors)
        digits = _digits(row.phone)
        key = _fold(row.name)
        if digits:
            if digits in seen_phone:
                errors.append({"index": index, "field": "phone", "message": f"Duplicate phone number in this file (also row {seen_phone[digits]})"})
            seen_phone.setdefault(digits, index)
        if key in seen_name:
            errors.append({"index": index, "field": "name", "message": f"Duplicate name in this file (also row {seen_name[key]})"})
        seen_name.setdefault(key, index)
        match = by_phone.get(digits) if digits else None
        if match is None:
            match = by_name.get(key)
        if match is not None:
            owner = claimed.setdefault(int(match["id"]), index)
            if owner != index:
                errors.append({"index": index, "field": "name", "message": f"Matches the same existing customer as row {owner}"})
        amount = row.opening_balance_minor or 0
        entry_date = row.opening_date or today
        if amount and row.due_date and row.due_date < entry_date:
            errors.append({"index": index, "field": "due_date", "message": "due_date cannot be before opening_date"})
        if amount and not (match is not None and int(match["id"]) in has_opening) and await day_is_closed(entry_date):
            errors.append({"index": index, "field": "opening_date", "message": day_close.DAY_CLOSED})
        if len(errors) > before:
            plan.append({"action": "error", "match": match})
            continue
        fills: list[str] = []
        if match is not None and payload.duplicates == "update":
            fills = [f for f in _FILLABLE if getattr(row, f) and not str(match.get(f) or "").strip()]
        # Credit terms are columns of `clients` (never meta_json). A new customer gets what the row carries; a matched one only with
        # duplicates="update" and only where its value is NULL (a set value, even 0, is never overwritten).
        wanted = {k: getattr(row, k) for k in _TERMS if getattr(row, k) is not None}
        terms = wanted if match is None else ({k: v for k, v in wanted.items() if match.get(k) is None} if payload.duplicates == "update" else {})
        add_balance = bool(amount)
        if add_balance and match is not None and int(match["id"]) in has_opening:
            add_balance = False
            warnings.append({"index": index, "field": "opening_balance_minor", "message": ALREADY_HAS_OPENING})
        action = "create" if match is None else ("update" if fills or terms else "skip")
        plan.append({"action": action, "match": match, "fills": fills, "balance": add_balance, "amount": amount, "date": entry_date,
                     "terms": terms})

    errors.sort(key=lambda e: e["index"])
    counts = {"create": 0, "update": 0, "skip": 0}
    balances = 0
    balance_total = 0
    for step in plan:
        if step["action"] in counts:
            counts[step["action"]] += 1
            if step["balance"]:
                balances += 1
                balance_total += step["amount"]
    carries_terms = any(p is not None and any(getattr(p, k) is not None for k in _TERMS) for p in parsed)
    terms_set = sum(1 for step in plan if step.get("terms"))
    results: list[dict[str, Any]] = [
        {"index": i, "action": step["action"],
         "client_id": int(step["match"]["id"]) if step.get("match") is not None and step["action"] in ("update", "skip") else None,
         "balance_added": bool(step.get("balance"))}
        for i, step in enumerate(plan)]
    report = {"dry_run": payload.dry_run, "created": counts["create"], "updated": counts["update"], "skipped": counts["skip"],
              "balances": balances, "balance_total_minor": balance_total, "errors": errors, "warnings": warnings, "results": results}
    if carries_terms:                                 # additive: a request with no terms answers exactly as before
        report["terms_set"] = terms_set
    if payload.dry_run:
        return report
    if errors:
        raise HTTPException(status_code=422, detail={**report, "dry_run": False})

    prefix = accounts.REFERENCE_PREFIX["OPENING"]

    async def attempt() -> tuple[list[Any], dict[int, int]]:
        uow = UnitOfWork(db, org_id)
        numbers = iter(())
        if balances:                                         # one run of consecutive OB- numbers for the whole request
            first = int((await accounts._next_reference(db, org_id, prefix))[len(prefix):])
            numbers = iter(range(first, first + balances))
        client_steps: dict[int, int] = {}

        def created_events(step: dict[str, Any]) -> None:
            """Right after a new customer's insert (and its balance entry): the newest client row of this org is that customer."""
            uow.add(*event_statement(org_id, "client.created", entity_type="clients", entity_id=Latest("clients"),
                                     payload={"source": "import"}))
            if step["terms"]:
                after = {"credit_days": None, "credit_limit_minor": None, **step["terms"]}
                uow.add(*event_statement(org_id, "account.credit_terms_set", entity_type="clients", entity_id=Latest("clients"),
                                         payload={"client_id": None, "before": {"credit_days": None, "credit_limit_minor": None},
                                                  "after": after, "source": "import"}))

        for index, step in enumerate(plan):
            row = parsed[index]
            assert row is not None
            match = step["match"]
            if step["action"] == "create":
                client_steps[index] = uow.add(
                    "INSERT INTO clients (org_id, name, email, phone, address, status, meta_json) VALUES (?, ?, ?, ?, ?, 'Active', '{}')",
                    [org_id, row.name, row.email or "", row.phone or "", row.address or ""])
                client_ref: Any = LAST_INSERT
                existing: dict[str, Any] = dict(step["terms"])      # the new customer's terms: the opening balance is due by their credit_days
                if step["terms"]:
                    uow.add("UPDATE clients SET credit_days = ?, credit_limit_minor = ?, updated_at = datetime('now') "
                            "WHERE org_id = ? AND id = ?", [step["terms"].get("credit_days"), step["terms"].get("credit_limit_minor"),
                                                            org_id, LAST_INSERT])
            else:
                client_ref = int(match["id"])
                existing = match
                if step["fills"]:
                    sets = ", ".join(f"{f} = CASE WHEN COALESCE({f}, '') = '' THEN ? ELSE {f} END" for f in step["fills"])
                    uow.add(f"UPDATE clients SET {sets}, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
                            [*(getattr(row, f) for f in step["fills"]), org_id, client_ref])
                    uow.add(*event_statement(org_id, "client.updated", entity_type="clients", entity_id=client_ref,
                                             payload={"source": "import", "fields": step["fills"]}))
                if step["terms"]:
                    after = credit_terms.stored_terms(match)
                    after.update(step["terms"])
                    # Only the keys the row carries, and only while the stored value is still NULL: an import can fill a blank term but
                    # can never raise, lower or clear a limit that is set (not even one set since the customers were read).
                    keys = list(step["terms"])
                    sets = ", ".join(f"{k} = CASE WHEN {k} IS NULL THEN ? ELSE {k} END" for k in keys)
                    uow.add(f"UPDATE clients SET {sets}, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
                            [*(step["terms"][k] for k in keys), org_id, client_ref])
                    existing = {**match, **step["terms"]}                  # the effective terms: the balance is due by the new credit_days
                    uow.add(*event_statement(org_id, "account.credit_terms_set", entity_type="clients", entity_id=client_ref,
                                             payload={"client_id": client_ref, "before": credit_terms.stored_terms(match), "after": after,
                                                      "source": "import"}))
            if step["balance"]:
                ref = f"{prefix}{next(numbers):06d}"
                due = row.due_date or accounts._default_due_date(step["date"], existing, default_days)
                accounts._stage_entry(
                    uow, org_id, client_ref, "OPENING", direction="DEBIT", amount_minor=step["amount"], currency=currency,
                    entry_date=step["date"], due_date=due, reference_no=ref, method="", note="", stored_lines=[], user_id=user_id,
                    unless_active_opening=step["action"] != "create")
                if step["action"] == "create":
                    created_events(step)
                guard = step["action"] != "create"
                sql, args = event_statement(
                    org_id, "account.opening_balance_set", entity_type="account_entries", entity_id=Latest("account_entries"),
                    payload=accounts._event_payload(client_ref if guard else None, "OPENING", step["amount"], ref, currency=currency,
                                                    due_date=due))
                if guard:
                    # An existing customer: the insert is conditional (one active opening per customer), so the event is too.
                    sql = _only_if_rows_changed(sql)
                uow.add(sql, args)
            elif step["action"] == "create":
                created_events(step)
        summary = {"created": counts["create"], "updated": counts["update"], "skipped": counts["skip"], "balances": balances,
                   "balance_total_minor": balance_total, "rows": len(plan), "duplicates": payload.duplicates}
        if carries_terms:
            summary["terms_set"] = terms_set
        uow.event("customers.imported", entity_type="clients", payload=summary)
        return await uow.commit(atomic=True), client_steps

    committed, client_steps = await accounts._with_reference_retry(attempt)
    for index, step in client_steps.items():
        results[index]["client_id"] = int(committed[step].last_insert_id)
    return {**report, "dry_run": False, "results": results}
