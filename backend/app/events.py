"""Domain-owned events (ARCHITECTURE.md §7.2, §10.2).

Every state change is written together with its event through a
``UnitOfWork``. With transactional batches enabled the change and its event
commit atomically; otherwise the statements run in order (stopping at the first
failure, as before) and the event is written last.
"""
from __future__ import annotations

import json
import re
import secrets
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any

from .turso import ExecuteResult, TursoPipelineClient

EVENT_TYPES = frozenset({
    # organization
    "org.created", "org.settings_changed", "org.modules_updated", "org.preset_applied",
    "org.member_added", "org.role_changed", "org.password_reset", "org.member_removed", "api_key.created", "api_key.revoked",
    # records
    "tax_rate.created", "tax_rate.updated", "tax_rate.deleted",
    "employee.created", "employee.updated", "employee.deleted",
    "employee.manager_changed", "employee.assignment_changed", "employee.notice_started",
    "employee.terminated", "employee.archived", "employee.restored",
    "employee.document_added", "employee.document_deleted",
    "department.created", "department.updated",
    "compensation.created", "compensation.updated", "compensation.deleted",
    "timesheet.created", "timesheet.updated", "timesheet.submitted", "timesheet.approved",
    "timesheet.rejected", "timesheet.locked", "timesheet.deleted",
    "contract.created", "contract.updated", "contract.deleted",
    "contract_item.created", "contract_item.updated", "contract_item.deleted",
    "change_order.created", "change_order.updated", "change_order.approved", "change_order.rejected", "change_order.cancelled", "change_order.deleted",
    "advance.created", "advance.updated", "advance.disbursed", "advance.repaid", "advance.deleted",
    "loan.created", "loan.updated", "loan.disbursed", "loan.repaid", "loan.deleted",
    "reimbursement.created", "reimbursement.updated", "reimbursement.submitted", "reimbursement.approved", "reimbursement.rejected", "reimbursement.paid", "reimbursement.deleted",
    "ledger.entry_created",
    "payroll.run_created", "payroll.run_updated", "payroll.run_calculated", "payroll.run_approved", "payroll.run_paid", "payroll.run_cancelled", "payroll.run_deleted", "payroll.override_used",
    "payslip.created", "payslip.updated", "payslip.deleted",
    "pay_group.created", "pay_group.updated", "pay_group.deleted",
    "pay_rate_rule.created", "pay_rate_rule.updated", "pay_rate_rule.deleted",
    "leave.created", "leave.updated", "leave.status_changed", "leave.deleted",
    "attachment.created", "attachment.deleted",
    "client.created", "client.updated", "client.deleted",
    "project.created", "project.updated", "project.deleted",
    "milestone.created", "milestone.updated", "milestone.deleted",
    "expense.created", "expense.updated", "expense.deleted",
    "letter.created", "letter.updated", "letter.deleted",
    # documents & money
    "document.created", "document.updated", "document.status_changed", "document.pdf_generated",
    "payment_application.created", "payment_application.updated", "payment_application.deleted", "payment_application.invoiced",
    "quote.converted_to_invoice", "quote.converted_to_project", "invoice.milestone_billed", "invoice.contract_billed",
    "payment.recorded", "payment.deleted", "retention.released", "document.voided",
    # authentication
    "auth.login_success", "auth.login_failed", "auth.logout", "auth.token_refreshed",
    # produced by the automation worker (Phase 12)
    "invoice.overdue", "retention.due", "budget.threshold_crossed",
    # a person's decision on a draft the worker prepared
    "notification_draft.approved", "notification_draft.dismissed",
    # operational baseline (Phase 13)
    "employee.pii_viewed", "org.exported", "org.deletion_requested", "org.deletion_cancelled", "org.purged",
    "backup.completed", "backup.failed",
    # retail: price book, inventory, customer accounts, goods held for customers
    "item.created", "item.updated", "item.archived", "item.restored", "item.deleted", "items.imported", "customers.imported",
    "stock.adjusted", "stock.deducted", "stock.restored",
    "account.sale_recorded", "account.payment_recorded", "account.return_recorded", "account.refund_recorded",
    "account.opening_balance_set", "account.adjusted", "account.entry_voided", "account.credit_terms_set",
    "goods.received", "goods.released", "goods.updated", "goods.deleted",
    # saved document templates (canvas designs; frontend template studio)
    "document_template.created", "document_template.updated", "document_template.deleted", "document_template.default_changed",
    "document_template.restored", "client.template_default_set",
    # retail: price lists (named lists that override item prices; a customer's default list)
    "price_list.created", "price_list.updated", "price_list.archived", "price_list.restored", "price_list.deleted",
    "price_list.items_updated", "price_list.customer_assigned",
    # retail: a CSV export of one screen's data (kind, row count, filter keys only)
    "data.exported",
    # retail: daily cash close (closing a day locks its account entries; reopening lifts the lock)
    "day.closed", "day.reopened",
})


@dataclass(frozen=True)
class Actor:
    """Who caused a change. Set once per request, read when events are written."""
    user_id: int | None = None
    actor_type: str = "user"  # user | agent | system
    ip_address: str | None = None
    user_agent: str | None = None
    correlation_id: str | None = None
    role: str | None = None  # role in the current organization; None = trusted internal call


_ACTOR: ContextVar[Actor | None] = ContextVar("rook_actor", default=None)


def new_correlation_id() -> str:
    return secrets.token_hex(8)


def set_actor(actor: Actor | None) -> None:
    _ACTOR.set(actor)


def current_actor() -> Actor:
    return _ACTOR.get() or Actor(user_id=None, actor_type="system")


class _LastInsert:
    def __repr__(self) -> str:
        return "LAST_INSERT"


# As a statement argument: "the id produced by the most recent INSERT step of this unit of work".
LAST_INSERT = _LastInsert()


@dataclass(frozen=True)
class Latest:
    """As an event entity id: the id of the newest row inserted into ``table`` by this unit of work."""
    table: str


# Tables with an org_id column whose ``Latest`` id is resolved inside the organization (add a table here when it is org-owned).
ORG_SCOPED_LATEST = frozenset({"items", "stock_movements", "account_entries", "goods_ledger_entries", "clients","day_closes"})
_INSERT_TABLE = re.compile(r"^\s*INSERT\s+(?:OR\s+\w+\s+)?INTO\s+(\w+)", re.I)
_EVENT_SQL = (
    "INSERT INTO events (org_id, event_type, event_version, entity_type, entity_id, payload_json, actor_type, actor_id, "
    "created_by_user_id, idempotency_key, correlation_id, ip_address, user_agent) "
    "VALUES (?, ?, 1, ?, {entity}, ?, ?, ?, ?, ?, ?, ?, ?)"
)


def _bind(sql: str, args: list[Any], *, subselect: bool, last_id: int | None) -> tuple[str, list[Any]]:
    """Resolve LAST_INSERT arguments: an inline subselect inside a transaction, the concrete id otherwise."""
    parts = sql.split("?")
    assert len(parts) == len(args) + 1, "placeholder / argument count mismatch"
    out_sql, out_args = parts[0], []
    for arg, tail in zip(args, parts[1:]):
        if arg is LAST_INSERT and subselect:
            out_sql += "(SELECT last_insert_rowid())" + tail
        else:
            out_sql += "?" + tail
            out_args.append(last_id if arg is LAST_INSERT else arg)
    return out_sql, out_args


def event_statement(
    org_id: int | None, event_type: str, *, entity_type: str | None = None, entity_id: Any = None,
    payload: dict[str, Any] | None = None, actor: Actor | None = None, idempotency_key: str | None = None,
    subselect: bool = True, ids_by_table: dict[str, int] | None = None,
) -> tuple[str, list[Any]]:
    if event_type not in EVENT_TYPES:
        raise ValueError(f"Unknown event type {event_type!r}: add it to events.EVENT_TYPES and ARCHITECTURE.md §10.2")
    actor = actor or current_actor()
    if isinstance(entity_id, Latest):
        if subselect and org_id is not None and entity_id.table in ORG_SCOPED_LATEST:
            # newest row of THIS organization, never another tenant's concurrent insert
            entity_sql, entity_args = f"(SELECT MAX(id) FROM {entity_id.table} WHERE org_id = ?)", [org_id]
        elif subselect:
            entity_sql, entity_args = f"(SELECT MAX(id) FROM {entity_id.table})", []
        else:
            entity_sql, entity_args = "?", [(ids_by_table or {}).get(entity_id.table)]
    else:
        entity_sql, entity_args = "?", [entity_id]
    user_id = actor.user_id if actor.actor_type == "user" else None
    args = [org_id, event_type, entity_type, *entity_args, json.dumps(payload or {}, default=str), actor.actor_type,
            actor.user_id, user_id, idempotency_key, actor.correlation_id, actor.ip_address, actor.user_agent]
    return _EVENT_SQL.format(entity=entity_sql), args


def _only_if_rows_changed(sql: str) -> str:
    """Turn ``INSERT ... VALUES (...)`` into ``INSERT ... SELECT ... WHERE changes() > 0``: SQLite's changes() is the row count of the
    statement just before it in the same batch."""
    head, tail = sql.split(" VALUES (", 1)
    tail = tail.rstrip()
    assert tail.endswith(")")
    return f"{head} SELECT {tail[:-1]} WHERE changes() > 0"


class UnitOfWork:
    def __init__(self, db: TursoPipelineClient, org_id: int | None) -> None:
        self.db = db
        self.org_id = org_id
        self._steps: list[tuple[str, list[Any]]] = []
        self._events: list[dict[str, Any]] = []

    def add(self, sql: str, args: list[Any] | tuple[Any, ...] = ()) -> int:
        self._steps.append((sql, list(args)))
        return len(self._steps) - 1

    def event(self, event_type: str, *, entity_type: str | None = None, entity_id: Any = None,
              payload: dict[str, Any] | None = None, only_if_last_step_changed: bool = False) -> None:
        """Queue an event. With ``only_if_last_step_changed`` the event is written only if the last queued step changed a row,
        so a compare-and-set update that lost a race leaves no event behind (works the same in transactional and plain mode).
        Valid only for the first event of a unit of work, or after other guarded events (a guarded event that follows a guarded one
        fires exactly when the first did, because changes() then counts the first event's own insert)."""
        if event_type not in EVENT_TYPES:
            raise ValueError(f"Unknown event type {event_type!r}: add it to events.EVENT_TYPES and ARCHITECTURE.md §10.2")
        if only_if_last_step_changed and (not self._steps or any(not queued["guarded"] for queued in self._events)):
            raise ValueError("only_if_last_step_changed needs a step and may only follow other guarded events")
        self._events.append({"event_type": event_type, "entity_type": entity_type, "entity_id": entity_id, "payload": payload,
                             "guarded": only_if_last_step_changed})

    async def commit(self, *, atomic: bool = False) -> list[ExecuteResult]:
        """Write every step, then every event. Returns one result per ``add()``ed step."""
        actor = current_actor()
        if atomic or getattr(self.db, "transactional_batches", False):
            statements = [_bind(sql, args, subselect=True, last_id=None) for sql, args in self._steps]
            for ev in self._events:
                fields = {k: v for k, v in ev.items() if k != "guarded"}
                sql, args = event_statement(self.org_id, actor=actor, subselect=True, **fields)
                statements.append((_only_if_rows_changed(sql) if ev.get("guarded") else sql, args))
            results = await (self.db.atomic_batch(statements) if atomic else self.db.batch(statements))
            return list(results)[: len(self._steps)]

        results: list[ExecuteResult] = []
        last_id: int | None = None
        ids_by_table: dict[str, int] = {}
        for sql, args in self._steps:
            bound_sql, bound_args = _bind(sql, args, subselect=False, last_id=last_id)
            result = await self.db.execute(bound_sql, bound_args)
            results.append(result)
            match = _INSERT_TABLE.match(sql)
            if match and result.last_insert_id is not None:
                last_id = result.last_insert_id
                ids_by_table[match.group(1)] = last_id
        for ev in self._events:
            if ev.get("guarded") and results and results[-1].affected_rows == 0:
                continue
            fields = {k: v for k, v in ev.items() if k != "guarded"}
            sql, args = event_statement(self.org_id, actor=actor, subselect=False, ids_by_table=ids_by_table, **fields)
            await self.db.execute(sql, args)
        return results


async def record_event(
    db: TursoPipelineClient, *, org_id: int | None, event_type: str, entity_type: str | None = None,
    entity_id: int | None = None, payload: dict[str, Any] | None = None, created_by_user_id: int | None = None,
    ip_address: str | None = None, user_agent: str | None = None,
) -> None:
    """Stand-alone event write, for things with no other state change to commit with (authentication).
    Explicit arguments override the request's actor."""
    base = current_actor()
    explicit_user = created_by_user_id is not None
    actor = Actor(
        user_id=created_by_user_id if explicit_user else base.user_id,
        actor_type="user" if explicit_user else base.actor_type,
        ip_address=ip_address if ip_address is not None else base.ip_address,
        user_agent=user_agent if user_agent is not None else base.user_agent,
        correlation_id=base.correlation_id,
    )
    sql, args = event_statement(org_id, event_type, entity_type=entity_type, entity_id=entity_id, payload=payload, actor=actor)
    await db.execute(sql, args)