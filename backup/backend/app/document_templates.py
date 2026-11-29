"""Saved document templates (quote / invoice / letter designs) kept in their own table instead of `orgs.meta_json`.

A template is a canvas design (`schema`, the frontend's layoutSchemaV2) plus a name and kind. Reads are open to every member; writes need
owner/admin (the `editTemplates` permission). Every query is scoped by `org_id`; every write goes through a UnitOfWork with its event.
Updates are optimistic: the caller sends the `version` it read and loses with 409 if the row changed since. A document never links to a
template (it copies the canvas), so deleting or editing a template changes no document.

Every create, update and restore also writes the template's new `version` into `document_template_versions` in the same atomic batch
(at most 50 per template, the oldest pruned in that batch); a restore adds a NEW row, history is never rewritten, and deleting a template
deletes its history with it. Writes that must not half-apply (default switches, version writes, deletes) commit with `atomic=True`
because `TURSO_TRANSACTIONAL_BATCHES` is off by default, and every step that depends on an earlier compare-and-set is guarded in SQL.

A template may carry a `category` (a short label; NULL = uncategorised): the default is one per (kind, category), so each letter type can
have its own. `usage_counts` counts the documents that were started from each template (`documents.meta_json.template_ref`). A customer
can have a default template per document kind (`client_template_defaults`); deleting the template or the customer clears those rows.
"""
from __future__ import annotations

import json
import re
import uuid
from typing import Any, Literal

from fastapi import HTTPException
from pydantic import ConfigDict, Field, field_validator

from .events import UnitOfWork, current_actor
from .schemas import APIModel
from .template_validation import validate_template_schema
from .turso import TursoPipelineClient

TemplateKind = Literal["quote", "invoice", "letter"]
MAX_TEMPLATES_PER_ORG = 100
MAX_VERSIONS_PER_TEMPLATE = 50
SCHEMA_MAX_BYTES = 64 * 1024
NAME_MAX = 60
ID_PATTERN = r"^[A-Za-z0-9_-]{1,64}$"
CATEGORY_PATTERN = r"^[A-Za-z0-9_-]{1,40}$"

NAME_TAKEN = "A template with this name already exists"
LIMIT_REACHED = f"You can keep up to {MAX_TEMPLATES_PER_ORG} templates. Delete one to add another."
STALE = "This template was changed elsewhere; reload it and try again"
NOT_FOUND = "Resource not found"
ID_TAKEN = "A template with this id already exists"
DEFAULT_RACE = "Another template just became the default for this kind; reload and try again"
KIND_MISMATCH = "This template is for the other document type"
CATEGORY_MISMATCH = "This template is in another category"
CLIENT_KINDS = ("quote", "invoice", "letter")


def _check_schema(value: dict[str, Any]) -> dict[str, Any]:
    size = len(json.dumps(value, separators=(",", ":")).encode("utf-8"))
    if size > SCHEMA_MAX_BYTES:
        raise ValueError(f"schema must be at most {SCHEMA_MAX_BYTES} bytes when serialized (got {size})")
    return value


def _trim(value: Any) -> Any:
    return value.strip() if isinstance(value, str) else value


class DocumentTemplateCreatePayload(APIModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    # The app makes ids itself (so "Save as new" can reference a template before the round trip); the server makes one when omitted.
    id: str | None = Field(default=None, pattern=ID_PATTERN)
    kind: TemplateKind
    name: str = Field(min_length=1, max_length=NAME_MAX)
    schema_: dict[str, Any] = Field(alias="schema")
    pdf_layout: str | None = Field(default=None, max_length=40)
    category: str | None = Field(default=None, pattern=CATEGORY_PATTERN)
    is_default: bool = False

    @field_validator("name", mode="before")
    @classmethod
    def _trim_name(cls, value: Any) -> Any:
        return _trim(value)

    @field_validator("schema_")
    @classmethod
    def _size(cls, value: dict[str, Any]) -> dict[str, Any]:
        return _check_schema(value)


class DocumentTemplateUpdatePayload(APIModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    version: int = Field(ge=1)
    name: str | None = Field(default=None, min_length=1, max_length=NAME_MAX)
    schema_: dict[str, Any] | None = Field(default=None, alias="schema")
    pdf_layout: str | None = Field(default=None, max_length=40)       # sent as null to clear; omitted to keep
    category: str | None = Field(default=None, pattern=CATEGORY_PATTERN)   # sent as null to clear; omitted to keep

    @field_validator("name", mode="before")
    @classmethod
    def _trim_name(cls, value: Any) -> Any:
        return _trim(value)

    @field_validator("schema_")
    @classmethod
    def _size(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        return _check_schema(value) if value is not None else value


class DocumentTemplateDefaultPayload(APIModel):
    template_id: str | None = Field(pattern=ID_PATTERN)             # required: an explicit null clears the kind's default
    # The category the default applies to. Omitted: the template's own category when setting, "uncategorised" when clearing. Given while
    # setting, it must be the template's own category (422 otherwise).
    category: str | None = Field(default=None, pattern=CATEGORY_PATTERN)


class ClientTemplateDefaultPayload(APIModel):
    model_config = ConfigDict(extra="forbid")

    kind: TemplateKind
    template_id: str | None = Field(pattern=ID_PATTERN)             # required: an explicit null clears the customer's default for the kind


class DocumentTemplateRestorePayload(APIModel):
    model_config = ConfigDict(extra="forbid")

    version: int = Field(ge=1)                                       # the template's CURRENT version, for the optimistic lock


def _load(text: Any) -> Any:
    try:
        return json.loads(text) if text else None
    except Exception:
        return None


def _shape(row: dict[str, Any]) -> dict[str, Any]:
    schema = _load(row.get("schema_json"))
    return {
        "id": row["id"], "kind": row["kind"], "name": row["name"],
        "schema": schema if isinstance(schema, dict) else {}, "legacy": _load(row.get("legacy_json")),
        "pdf_layout": row.get("pdf_layout"), "category": row.get("category"), "is_default": bool(row.get("is_default")),
        "version": int(row.get("version") or 1),
        "created_at": row.get("created_at"), "updated_at": row.get("updated_at"),
    }


def _dump(schema: dict[str, Any]) -> str:
    return json.dumps(schema, separators=(",", ":"))


def _size(schema_json: Any) -> int:
    return len(str(schema_json or "{}").encode("utf-8"))


def _actor_user_id() -> int | None:
    actor = current_actor()
    return actor.user_id if actor.actor_type == "user" else None


def _require_valid(schema: dict[str, Any]) -> None:
    problems = validate_template_schema(schema)
    if problems:
        raise HTTPException(status_code=422, detail=problems)         # plain strings, at most 10


async def _fetch_row(db: TursoPipelineClient, org_id: int, template_id: str) -> dict[str, Any]:
    row = await db.one("SELECT * FROM document_templates WHERE org_id = ? AND id = ?", [org_id, template_id])
    if not row:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return row


async def _fetch(db: TursoPipelineClient, org_id: int, template_id: str) -> dict[str, Any]:
    return _shape(await _fetch_row(db, org_id, template_id))


async def _check_name(db: TursoPipelineClient, org_id: int, kind: str, name: str, *, exclude_id: str = "") -> None:
    row = await db.one(
        "SELECT id FROM document_templates WHERE org_id = ? AND kind = ? AND name = ? COLLATE NOCASE AND id <> ?",
        [org_id, kind, name, exclude_id])
    if row:
        raise HTTPException(status_code=409, detail=NAME_TAKEN)


def _conflict(exc: Exception) -> str | None:
    """The plain answer for a unique-constraint failure, by which index failed (SQLite names the columns; libSQL/Turso is expected to
    word it the same way, with a prefix: unverified against a real Turso database), or None when `exc` is not one."""
    text = str(exc)
    if "UNIQUE constraint failed" not in text:
        return None
    if "document_template_versions" in text:
        return STALE                                                    # two saves made the same version number: the second one lost
    if "uq_document_templates_org_kind_name" in text or "document_templates.name" in text:
        return NAME_TAKEN
    if "document_templates.id" in text or "sqlite_autoindex_document_templates" in text:
        return ID_TAKEN
    if "uq_document_templates_default" in text or "document_templates.kind" in text:
        return DEFAULT_RACE
    return STALE                                                        # an unrecognised conflict still means "someone else got there first"


async def _commit(uow: UnitOfWork, *, retry_default: bool = False) -> list[Any]:
    """Commit atomically. A unique violation becomes a 409 with its own plain message; losing the one-default-per-kind race is retried once
    first (the whole batch rolled back, so replaying it is safe)."""
    attempts = 2 if retry_default else 1
    for attempt in range(attempts):
        try:
            return await uow.commit(atomic=True)
        except Exception as exc:
            detail = _conflict(exc)
            if detail is None:
                raise
            if detail == DEFAULT_RACE and attempt + 1 < attempts:
                continue
            raise HTTPException(status_code=409, detail=detail) from exc
    raise AssertionError("unreachable")


def _snapshot_step(uow: UnitOfWork, org_id: int, template_id: str, new_version: int) -> None:
    """Queue the INSERT that copies the template row, as it stands after the UPDATE queued just before it, into the history. It runs only
    if that UPDATE changed a row (`changes() > 0`), so a save that lost the optimistic lock leaves no history row behind."""
    uow.add(
        "INSERT INTO document_template_versions (org_id, template_id, version_number, name, schema_json, legacy_json, pdf_layout, "
        "size_bytes, created_by_user_id, created_at) "
        "SELECT org_id, id, version, name, schema_json, legacy_json, pdf_layout, length(CAST(schema_json AS BLOB)), ?, datetime('now') "
        "FROM document_templates WHERE org_id = ? AND id = ? AND version = ? AND changes() > 0",
        [_actor_user_id(), org_id, template_id, new_version])


async def _save_revision(
    db: TursoPipelineClient, org_id: int, current: dict[str, Any], assignments: list[str], args: list[Any], *, event_type: str,
    name: str, size_bytes: int, extra: dict[str, Any] | None = None,
) -> None:
    """Update + history row + prune + event as one atomic, compare-and-set write on `current['version']` (409 if it moved)."""
    template_id, expected = current["id"], current["version"]
    new_version = expected + 1
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM document_template_versions WHERE org_id = ? AND template_id = ? AND version_number <= ?",
            [org_id, template_id, new_version - MAX_VERSIONS_PER_TEMPLATE])
    updated = uow.add(
        f"UPDATE document_templates SET {', '.join(assignments)}, version = version + 1, updated_at = datetime('now') "
        "WHERE org_id = ? AND id = ? AND version = ?", [*args, org_id, template_id, expected])
    _snapshot_step(uow, org_id, template_id, new_version)
    uow.event(event_type, entity_type="document_templates", entity_id=None, only_if_last_step_changed=True,
              payload={"template_id": template_id, "name": name, "kind": current["kind"], "version": new_version,
                       "size_bytes": size_bytes, **(extra or {})})
    results = await _commit(uow)
    if results[updated].affected_rows == 0:                              # lost a race: someone saved (or deleted it) since our read
        if not await db.one("SELECT 1 AS n FROM document_templates WHERE org_id = ? AND id = ?", [org_id, template_id]):
            raise HTTPException(status_code=404, detail=NOT_FOUND)
        raise HTTPException(status_code=409, detail=STALE)


async def list_templates(db: TursoPipelineClient, org_id: int) -> dict[str, Any]:
    rows = await db.query(
        "SELECT * FROM document_templates WHERE org_id = ? ORDER BY kind, name COLLATE NOCASE, id LIMIT ?", [org_id, MAX_TEMPLATES_PER_ORG])
    return {"data": [_shape(r) for r in rows], "total": len(rows), "limit": MAX_TEMPLATES_PER_ORG, "offset": 0}


async def get_template(db: TursoPipelineClient, org_id: int, template_id: str) -> dict[str, Any]:
    return await _fetch(db, org_id, template_id)


async def create_template(db: TursoPipelineClient, org_id: int, payload: DocumentTemplateCreatePayload) -> dict[str, Any]:
    _require_valid(payload.schema_)
    count = await db.one("SELECT COUNT(*) AS n FROM document_templates WHERE org_id = ?", [org_id])
    if int((count or {}).get("n") or 0) >= MAX_TEMPLATES_PER_ORG:
        raise HTTPException(status_code=409, detail=LIMIT_REACHED)
    await _check_name(db, org_id, payload.kind, payload.name)
    template_id = payload.id or str(uuid.uuid4())
    if await db.one("SELECT id FROM document_templates WHERE org_id = ? AND id = ?", [org_id, template_id]):
        raise HTTPException(status_code=409, detail=ID_TAKEN)
    schema_json = _dump(payload.schema_)
    size_bytes = _size(schema_json)
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM document_template_versions WHERE org_id = ? AND template_id = ?", [org_id, template_id])   # never inherit stray history
    if payload.is_default:
        uow.add("UPDATE document_templates SET is_default = 0 WHERE org_id = ? AND kind = ? AND is_default = 1 AND COALESCE(category, '') = ?",
                [org_id, payload.kind, payload.category or ""])
    uow.add("INSERT INTO document_templates (org_id, id, kind, name, schema_json, pdf_layout, category, is_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            [org_id, template_id, payload.kind, payload.name, schema_json, payload.pdf_layout, payload.category, 1 if payload.is_default else 0])
    uow.add("INSERT INTO document_template_versions (org_id, template_id, version_number, name, schema_json, legacy_json, pdf_layout, "
            "size_bytes, created_by_user_id, created_at) VALUES (?, ?, 1, ?, ?, NULL, ?, ?, ?, datetime('now'))",
            [org_id, template_id, payload.name, schema_json, payload.pdf_layout, size_bytes, _actor_user_id()])
    uow.event("document_template.created", entity_type="document_templates", entity_id=None,
              payload={"template_id": template_id, "name": payload.name, "kind": payload.kind, "category": payload.category,
                       "version": 1, "size_bytes": size_bytes})
    await _commit(uow, retry_default=payload.is_default)
    return await _fetch(db, org_id, template_id)


async def update_template(db: TursoPipelineClient, org_id: int, template_id: str, payload: DocumentTemplateUpdatePayload) -> dict[str, Any]:
    if payload.schema_ is not None:
        _require_valid(payload.schema_)
    row = await _fetch_row(db, org_id, template_id)
    current = _shape(row)
    if current["version"] != payload.version:
        raise HTTPException(status_code=409, detail=STALE)
    name = payload.name if payload.name is not None else current["name"]
    if name.lower() != current["name"].lower():
        await _check_name(db, org_id, current["kind"], name, exclude_id=template_id)
    sets, args = ["name = ?"], [name]
    schema_json = row.get("schema_json")
    if payload.schema_ is not None:
        # A saved canvas replaces the pre-canvas starter + overrides it was migrated from.
        schema_json = _dump(payload.schema_)
        sets += ["schema_json = ?", "legacy_json = NULL"]
        args.append(schema_json)
    if "pdf_layout" in payload.model_fields_set:
        sets.append("pdf_layout = ?")
        args.append(payload.pdf_layout)
    category = current["category"]
    if "category" in payload.model_fields_set and payload.category != category:
        category = payload.category
        sets.append("category = ?")
        args.append(category)
        if current["is_default"]:
            sets.append("is_default = 0")            # a default belongs to its category: moving the template out of it gives the default up
    await _save_revision(db, org_id, current, sets, args, event_type="document_template.updated", name=name, size_bytes=_size(schema_json),
                         extra={"category": category})
    return await _fetch(db, org_id, template_id)


async def delete_template(db: TursoPipelineClient, org_id: int, template_id: str, version: int | None = None) -> None:
    """Deletion is permanent (the template and its version history). With `version`, the delete only happens if the template is still at
    that version, so an admin cannot remove a template another admin has just edited."""
    row = await _fetch_row(db, org_id, template_id)
    if version is not None and int(row.get("version") or 1) != version:
        raise HTTPException(status_code=409, detail=STALE)
    guard, guard_args = (" AND version = ?", [version]) if version is not None else ("", [])
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM document_template_versions WHERE org_id = ? AND template_id = ? "
            f"AND EXISTS (SELECT 1 FROM document_templates WHERE org_id = ? AND id = ?{guard})",
            [org_id, template_id, org_id, template_id, *guard_args])
    uow.add("DELETE FROM client_template_defaults WHERE org_id = ? AND template_id = ? "
            f"AND EXISTS (SELECT 1 FROM document_templates WHERE org_id = ? AND id = ?{guard})",
            [org_id, template_id, org_id, template_id, *guard_args])
    deleted = uow.add(f"DELETE FROM document_templates WHERE org_id = ? AND id = ?{guard}", [org_id, template_id, *guard_args])
    uow.event("document_template.deleted", entity_type="document_templates", entity_id=None, only_if_last_step_changed=True,
              payload={"template_id": template_id, "name": row["name"], "kind": row["kind"],
                       "version": int(row.get("version") or 1), "size_bytes": _size(row.get("schema_json"))})
    results = await _commit(uow)
    if results[deleted].affected_rows == 0:
        if not await db.one("SELECT 1 AS n FROM document_templates WHERE org_id = ? AND id = ?", [org_id, template_id]):
            raise HTTPException(status_code=404, detail=NOT_FOUND)
        raise HTTPException(status_code=409, detail=STALE)


async def set_default(
    db: TursoPipelineClient, org_id: int, kind: str, template_id: str | None, category: str | None = None, category_given: bool = False,
) -> dict[str, Any]:
    """Makes `template_id` the template new documents of `kind` (and of the template's category) start from; `None` clears the default of
    (`kind`, `category`), uncategorised when `category` is None. Returns the org's templates.
    Atomic: a failure (or a template deleted in between: 404) never leaves the kind without the default it had."""
    uow = UnitOfWork(db, org_id)
    target: int | None = None
    if template_id is None:
        uow.add("UPDATE document_templates SET is_default = 0 WHERE org_id = ? AND kind = ? AND is_default = 1 AND COALESCE(category, '') = ?",
                [org_id, kind, category or ""])
        uow.event("document_template.default_changed", entity_type="document_templates", entity_id=None,
                  payload={"kind": kind, "category": category, "template_id": None})
    else:
        current = await _fetch(db, org_id, template_id)
        if current["kind"] != kind:
            raise HTTPException(status_code=422, detail=KIND_MISMATCH)
        if category_given and category != current["category"]:
            raise HTTPException(status_code=422, detail=CATEGORY_MISMATCH)
        scope = current["category"] or ""
        # The old default is cleared only while the target still exists, so a template deleted since the read changes nothing.
        uow.add("UPDATE document_templates SET is_default = 0 WHERE org_id = ? AND kind = ? AND is_default = 1 AND COALESCE(category, '') = ? "
                "AND EXISTS (SELECT 1 FROM document_templates WHERE org_id = ? AND id = ? AND kind = ? AND COALESCE(category, '') = ?)",
                [org_id, kind, scope, org_id, template_id, kind, scope])
        target = uow.add("UPDATE document_templates SET is_default = 1 WHERE org_id = ? AND id = ? AND kind = ? AND COALESCE(category, '') = ?",
                         [org_id, template_id, kind, scope])
        uow.event("document_template.default_changed", entity_type="document_templates", entity_id=None, only_if_last_step_changed=True,
                  payload={"kind": kind, "category": current["category"], "template_id": template_id})
    results = await _commit(uow, retry_default=True)
    if target is not None and results[target].affected_rows == 0:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return await list_templates(db, org_id)


async def usage_counts(db: TursoPipelineClient, org_id: int) -> dict[str, Any]:
    """How many documents (any status, quotes and invoices) were started from each template: `{data: {template_id: count}}`. A document
    carries its template's id in `meta_json.template_ref` (display only: the document holds its own copy of the canvas). Templates that no
    document uses, ids of templates that no longer exist and another organization's documents are all absent. One aggregate query that
    reads `meta_json` of every document of the organization (a JSON scan: see docs/retail-runbook.md known limits)."""
    rows = await db.query(
        "SELECT t.id AS template_id, COUNT(*) AS n FROM documents d "
        "JOIN document_templates t ON t.org_id = d.org_id "
        "AND t.id = (CASE WHEN json_valid(d.meta_json) THEN json_extract(d.meta_json, '$.template_ref') END) "
        "WHERE d.org_id = ? GROUP BY t.id", [org_id])
    return {"data": {str(r["template_id"]): int(r["n"]) for r in rows}}


# ---------------------------------------------------------------- per-customer default templates

async def get_client_defaults(db: TursoPipelineClient, org_id: int, client_id: int) -> dict[str, Any]:
    """`{defaults: {quote, invoice, letter}}`: the template id each document kind starts from for this customer, or null. The caller has
    checked that the customer belongs to the organization. A row whose template is gone (never expected: deletes clear them) reads as null."""
    rows = await db.query(
        "SELECT d.kind AS kind, d.template_id AS template_id FROM client_template_defaults d "
        "JOIN document_templates t ON t.org_id = d.org_id AND t.id = d.template_id AND t.kind = d.kind "
        "WHERE d.org_id = ? AND d.client_id = ?", [org_id, client_id])
    defaults: dict[str, str | None] = {kind: None for kind in CLIENT_KINDS}
    for row in rows:
        defaults[row["kind"]] = row["template_id"]
    return {"defaults": defaults}


async def set_client_default(
    db: TursoPipelineClient, org_id: int, client_id: int, kind: str, template_id: str | None,
) -> dict[str, Any]:
    """Sets (or, with `template_id` None, clears) the customer's default template for `kind`. The caller has checked that the customer
    belongs to the organization; the template must belong to it too (404) and be of `kind` (422). The write is guarded in SQL on both,
    so a customer or template deleted in between is a 404 and writes no event. Clearing a default that is not set changes nothing."""
    uow = UnitOfWork(db, org_id)
    if template_id is None:
        uow.add("DELETE FROM client_template_defaults WHERE org_id = ? AND client_id = ? AND kind = ?", [org_id, client_id, kind])
        uow.event("client.template_default_set", entity_type="clients", entity_id=client_id, only_if_last_step_changed=True,
                  payload={"client_id": client_id, "kind": kind, "template_id": None})
        await _commit(uow)
    else:
        current = await _fetch(db, org_id, template_id)
        if current["kind"] != kind:
            raise HTTPException(status_code=422, detail=KIND_MISMATCH)
        saved = uow.add(
            "INSERT OR REPLACE INTO client_template_defaults (org_id, client_id, kind, template_id, updated_at) "
            "SELECT ?, ?, ?, ?, datetime('now') WHERE EXISTS (SELECT 1 FROM clients WHERE org_id = ? AND id = ?) "
            "AND EXISTS (SELECT 1 FROM document_templates WHERE org_id = ? AND id = ? AND kind = ?)",
            [org_id, client_id, kind, template_id, org_id, client_id, org_id, template_id, kind])
        uow.event("client.template_default_set", entity_type="clients", entity_id=client_id, only_if_last_step_changed=True,
                  payload={"client_id": client_id, "kind": kind, "template_id": template_id})
        results = await _commit(uow)
        if results[saved].affected_rows == 0:
            raise HTTPException(status_code=404, detail=NOT_FOUND)
    return await get_client_defaults(db, org_id, client_id)


# ---------------------------------------------------------------- version history

async def list_versions(db: TursoPipelineClient, org_id: int, template_id: str) -> dict[str, Any]:
    """The saved versions of a template, newest first, without their canvases."""
    await _fetch_row(db, org_id, template_id)
    rows = await db.query(
        "SELECT version_number, name, pdf_layout, size_bytes, created_at, created_by_user_id FROM document_template_versions "
        "WHERE org_id = ? AND template_id = ? ORDER BY version_number DESC LIMIT ?", [org_id, template_id, MAX_VERSIONS_PER_TEMPLATE])
    data = [{"version": int(r["version_number"]), "name": r["name"], "pdf_layout": r["pdf_layout"], "size_bytes": int(r["size_bytes"]),
             "created_at": r["created_at"], "created_by_user_id": r["created_by_user_id"]} for r in rows]
    return {"data": data, "total": len(data)}


async def get_version(db: TursoPipelineClient, org_id: int, template_id: str, version: int) -> dict[str, Any]:
    """One saved version in the shape of the template itself, with that version's name, canvas and page layout; `is_current` says
    whether it is the version the template is at now. `created_at` is the template's, `updated_at` is when this version was saved."""
    row = await db.one(
        "SELECT t.id, t.kind, t.category, t.is_default, t.version AS current_version, t.created_at AS template_created_at, "
        "v.name, v.schema_json, v.legacy_json, v.pdf_layout, v.version_number, v.created_at AS saved_at "
        "FROM document_templates t JOIN document_template_versions v ON v.org_id = t.org_id AND v.template_id = t.id "
        "WHERE t.org_id = ? AND t.id = ? AND v.version_number = ?", [org_id, template_id, version])
    if not row:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    shaped = _shape({**row, "version": row["version_number"], "created_at": row["template_created_at"], "updated_at": row["saved_at"]})
    return {**shaped, "is_current": int(row["version_number"]) == int(row["current_version"])}


async def restore_version(db: TursoPipelineClient, org_id: int, template_id: str, version: int, current_version: int) -> dict[str, Any]:
    """Makes an earlier version current again by saving its name, canvas and page layout as a NEW version (history is never rewritten).
    `current_version` is the optimistic lock: the version the caller last saw the template at."""
    row = await _fetch_row(db, org_id, template_id)
    current = _shape(row)
    if current["version"] != current_version:
        raise HTTPException(status_code=409, detail=STALE)
    target = await db.one("SELECT * FROM document_template_versions WHERE org_id = ? AND template_id = ? AND version_number = ?",
                          [org_id, template_id, version])
    if not target:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    if target["name"].lower() != current["name"].lower():
        await _check_name(db, org_id, current["kind"], target["name"], exclude_id=template_id)
    await _save_revision(
        db, org_id, current, ["name = ?", "schema_json = ?", "legacy_json = ?", "pdf_layout = ?"],
        [target["name"], target["schema_json"], target["legacy_json"], target["pdf_layout"]],
        event_type="document_template.restored", name=target["name"], size_bytes=int(target["size_bytes"]),
        extra={"restored_from_version": int(version)})
    return await _fetch(db, org_id, template_id)
