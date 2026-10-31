"""Customer credit terms and bill number prefixes for the retail module `customer_accounts` (docs/retail-api-contract.md, sections
"Credit terms and limits" and "Bill numbers").

Credit terms
* Per customer, two NULLABLE columns on `clients` (migration 37): `credit_days` (the default payment period of a sale's due date) and
  `credit_limit_minor` (the most the customer may owe, org currency). NULL = not set. They are columns, not `meta_json` keys, because
  `save_client` replaces meta_json from its payload.
* Per organization, `orgs.credit_limit_policy`: `off` (limits are ignored), `warn` (a sale over the limit succeeds and says so) or
  `block` (a sale over the limit is refused with 409 unless an owner/admin overrides it).
* A limit of 0 means "no credit"; NULL means "no limit". The check is on what the customer WOULD owe after the sale: the current
  balance (org currency, other currencies never mix) plus the part of the sale not paid now; equal to the limit is allowed.

Bill numbers
* Per organization, three prefixes (`account_sale_prefix`, `account_receipt_prefix`, `account_return_prefix`; defaults S- / R- / RT-)
  used by `customer_accounts._next_reference`. Refunds, opening balances and adjustments keep their fixed RF- / OB- / AD-.

Pure helpers plus small reads of the organization row; the only write is `set_terms`. Everything is WHERE org_id = ?.
"""
from __future__ import annotations

import re
from typing import Any

from fastapi import HTTPException
from pydantic import Field, model_validator

from .events import UnitOfWork
from .schemas import APIModel
from .turso import TursoPipelineClient

MAX_MINOR = 10**13            # the same bound as customer_accounts.MAX_MINOR (every figure survives a JavaScript client)
MAX_DAYS = 3650
POLICIES = ("off", "warn", "block")
DEFAULT_POLICY = "off"

OVER_LIMIT = "This sale would take the customer over their credit limit"
POLICY_INVALID = "The credit limit policy must be off, warn or block"
WALK_IN_NO_TERMS = "The walk-in customer has no credit terms"
TERMS_CHANGED = "These credit terms were just changed; reload and try again"

# Bill numbers: kind -> (orgs column, default prefix, label used in messages)
PREFIX_COLUMNS = {"SALE": "account_sale_prefix", "PAYMENT": "account_receipt_prefix", "RETURN": "account_return_prefix"}
DEFAULT_PREFIXES = {"SALE": "S-", "PAYMENT": "R-", "RETURN": "RT-"}
RESERVED_PREFIXES = ("RF-", "OB-", "AD-")       # refunds, opening balances, adjustments: fixed, never configurable
PREFIX_MAX = 10
PREFIX_LENGTH = f"A bill number prefix must be 1 to {PREFIX_MAX} characters"
PREFIX_CHARACTERS = "A bill number prefix can only use letters, numbers, - and /"
PREFIX_ENDING = "A bill number prefix must end with a letter, - or /"
PREFIX_DIFFERENT = "The sales, receipt and return prefixes must all be different"
PREFIX_RESERVED = "RF-, OB- and AD- are reserved for refunds, opening balances and adjustments"
_PREFIX_RE = re.compile(r"^[A-Za-z0-9/-]+$")


# --------------------------------------------------------------------------------------------------------------------- terms

class CreditTermsPayload(APIModel):
    """`credit_days` 0-3650 and `credit_limit_minor` >= 0; each can be null to clear it. A key that is not sent stays as it is."""
    credit_days: int | None = Field(default=None, ge=0, le=MAX_DAYS)
    credit_limit_minor: int | None = Field(default=None, ge=0, le=MAX_MINOR)

    @model_validator(mode="after")
    def _something_sent(self) -> "CreditTermsPayload":
        if not self.model_fields_set & {"credit_days", "credit_limit_minor"}:
            raise ValueError("send credit_days, credit_limit_minor or both")
        return self


def stored_terms(client: dict[str, Any]) -> dict[str, int | None]:
    """The two stored terms of a `clients` row (None = not set)."""
    out: dict[str, int | None] = {}
    for key in ("credit_days", "credit_limit_minor"):
        value = client.get(key)
        out[key] = None if value is None else int(value)
    return out


def over_by_minor(limit_minor: int | None, balance_minor: int, credit_amount_minor: int) -> int:
    """How far the customer would be over their limit after taking `credit_amount_minor` more on credit (0 = not over; equal is fine)."""
    if limit_minor is None:
        return 0
    return max(0, int(balance_minor) + int(credit_amount_minor) - int(limit_minor))


def terms_view(terms: dict[str, int | None], balance_minor: int) -> dict[str, Any]:
    """credit_days, credit_limit_minor (each null when unset), credit_used_minor (what they owe now, never negative),
    credit_available_minor (null without a limit; may exceed the limit when the customer is in credit) and over_limit (false without a limit)."""
    limit = terms["credit_limit_minor"]
    return {
        "credit_days": terms["credit_days"], "credit_limit_minor": limit, "credit_used_minor": max(0, int(balance_minor)),
        "credit_available_minor": None if limit is None else max(0, limit - int(balance_minor)),
        "over_limit": limit is not None and int(balance_minor) > limit,
    }


def customer_fields(client: dict[str, Any], balance_minor: int) -> dict[str, Any]:
    """The additive credit keys of a customer object (statement `client`, list row): nothing at all for a customer with no terms set,
    so their responses are exactly what they always were; the `terms_view` keys once either term is set."""
    terms = stored_terms(client)
    if terms["credit_days"] is None and terms["credit_limit_minor"] is None:
        return {}
    return terms_view(terms, balance_minor)


def check(limit_minor: int | None, balance_minor: int, amount_minor: int, policy: str) -> dict[str, Any]:
    """The credit-check answer: what the balance would be after taking `amount_minor` on credit and whether the policy lets it through.
    `allowed` ignores overrides (an owner/admin can still override a `block`)."""
    over = over_by_minor(limit_minor, balance_minor, amount_minor)
    return {"limit_minor": limit_minor, "balance_minor": int(balance_minor), "balance_after_minor": int(balance_minor) + int(amount_minor),
            "over_by_minor": over, "policy": policy, "allowed": not (policy == "block" and over > 0)}


async def load_policy(db: TursoPipelineClient, org_id: int) -> str:
    row = await db.one("SELECT credit_limit_policy FROM orgs WHERE id = ?", [org_id])
    policy = str((row or {}).get("credit_limit_policy") or DEFAULT_POLICY)
    return policy if policy in POLICIES else DEFAULT_POLICY


async def set_terms(db: TursoPipelineClient, org_id: int, client: dict[str, Any], payload: CreditTermsPayload) -> dict[str, int | None]:
    """Store the terms and record `account.credit_terms_set` with the before and after values. Returns the stored terms.

    Only the keys the request carried are written, and each is a compare-and-set against the value that was read (`col IS ?`, so NULL
    compares too): two PUTs that race on the same key cannot silently lose an update, the loser gets 409 TERMS_CHANGED and no event is
    recorded; a PUT of one key never rewrites the other. (The `before` / `after` of a key the request did not carry is the snapshot
    that was read.)"""
    before = stored_terms(client)
    after = dict(before)
    sent = [key for key in ("credit_days", "credit_limit_minor") if key in payload.model_fields_set]
    for key in sent:
        after[key] = getattr(payload, key)
    uow = UnitOfWork(db, org_id)
    step = uow.add(
        f"UPDATE clients SET {', '.join(f'{key} = ?' for key in sent)}, updated_at = datetime('now') WHERE org_id = ? AND id = ? "
        + "".join(f"AND {key} IS ? " for key in sent),
        [*(after[key] for key in sent), org_id, int(client["id"]), *(before[key] for key in sent)])
    uow.event("account.credit_terms_set", entity_type="clients", entity_id=int(client["id"]),
              payload={"client_id": int(client["id"]), "before": before, "after": after}, only_if_last_step_changed=True)
    results = await uow.commit(atomic=True)
    if results[step].affected_rows == 0:
        raise HTTPException(status_code=409, detail=TERMS_CHANGED)
    return after


# ----------------------------------------------------------------------------------------------------------- bill numbers

def validate_prefix(value: str) -> str:
    """A clean prefix or 422 with a plain message. Letters, digits, '-' and '/', 1-10 characters, ending with a non-digit (so the
    sequences S-1 and S-10 can never be read as the prefix 'S-1' followed by a number)."""
    text = str(value).strip()
    if not 1 <= len(text) <= PREFIX_MAX:
        raise HTTPException(status_code=422, detail=PREFIX_LENGTH)
    if not _PREFIX_RE.match(text):
        raise HTTPException(status_code=422, detail=PREFIX_CHARACTERS)
    if text[-1].isdigit():
        raise HTTPException(status_code=422, detail=PREFIX_ENDING)
    if text.upper() in RESERVED_PREFIXES:
        raise HTTPException(status_code=422, detail=PREFIX_RESERVED)
    return text


async def reference_prefixes(db: TursoPipelineClient, org_id: int) -> dict[str, str]:
    """The organization's prefixes by entry type (SALE, PAYMENT, RETURN); the defaults for anything unset."""
    row = await db.one("SELECT account_sale_prefix, account_receipt_prefix, account_return_prefix FROM orgs WHERE id = ?", [org_id]) or {}
    return {kind: str(row.get(column) or DEFAULT_PREFIXES[kind]) for kind, column in PREFIX_COLUMNS.items()}


async def prefix_for(db: TursoPipelineClient, org_id: int, kind: str) -> str:
    return (await reference_prefixes(db, org_id))[kind]


_PAYLOAD_FIELDS = {"SALE": "account_sale_prefix", "PAYMENT": "account_receipt_prefix", "RETURN": "account_return_prefix"}


async def settings_changes(db: TursoPipelineClient, org_id: int, payload: Any) -> dict[str, Any]:
    """The orgs columns an organization update really changes among the credit policy and the three prefixes: only the fields the request
    carried and did not null, validated, and only those whose value differs from the stored one (a client that sends the whole
    organization back, as the Settings pages do, changes nothing and records nothing); {} when none. The three prefixes must stay
    different from each other after the change."""
    sent = payload.model_fields_set
    changes: dict[str, Any] = {}
    if "credit_limit_policy" in sent and payload.credit_limit_policy is not None:
        policy = str(payload.credit_limit_policy).strip().lower()
        if policy not in POLICIES:
            raise HTTPException(status_code=422, detail=POLICY_INVALID)
        if policy != await load_policy(db, org_id):
            changes["credit_limit_policy"] = policy
    prefixes = {kind: getattr(payload, field) for kind, field in _PAYLOAD_FIELDS.items() if field in sent and getattr(payload, field) is not None}
    if prefixes:
        stored = await reference_prefixes(db, org_id)
        effective = dict(stored)
        for kind, value in prefixes.items():
            effective[kind] = validate_prefix(value)
        if len({prefix.upper() for prefix in effective.values()}) != len(effective):
            raise HTTPException(status_code=422, detail=PREFIX_DIFFERENT)
        changes.update({PREFIX_COLUMNS[kind]: prefix for kind, prefix in effective.items() if prefix != stored[kind]})
    return changes
