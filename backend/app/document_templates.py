"""Saved document templates (quote / invoice / letter designs) kept in their own table instead of `orgs.meta_json`.

A template is a canvas design (`schema`, the frontend's layoutSchemaV2) plus a name and kind. Reads are open to every member; writes need
owner/admin (the `editTemplates` permission). Every query is scoped by `org_id`; every write goes through a UnitOfWork with its event.
Updates are optimistic: the caller sends the `version` it read and loses with 409 if the row changed since. A document never links to a
template (it copies the canvas), so deleting or editing a template changes no document.
"""
from __future__ import annotations

import json
import re
import uuid
from typing import Any, Literal

from fastapi import HTTPException
from pydantic import ConfigDict, Field, field_validator

from .events import UnitOfWork
from .schemas import APIModel
from .turso import TursoPipelineClient

TemplateKind = Literal["quote", "invoice", "letter"]
MAX_TEMPLATES_PER_ORG = 100
SCHEMA_MAX_BYTES = 64 * 1024
NAME_MAX = 60
ID_PATTERN = r"^[A-Za-z0-9_-]{1,64}$"

NAME_TAKEN = "A template with this name already exists"
LIMIT_REACHED = f"You can keep up to {MAX_TEMPLATES_PER_ORG} templates. Delete one to add another."
STALE = "This template was changed elsewhere; reload it and try again"
NOT_FOUND = "Resource not found"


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
        "pdf_layout": row.get("pdf_layout"), "is_default": bool(row.get("is_default")), "version": int(row.get("version") or 1),
        "created_at": row.get("created_at"), "updated_at": row.get("updated_at"),
    }


async def _fetch(db: TursoPipelineClient, org_id: int, template_id: str) -> dict[str, Any]:
    row = await db.one("SELECT * FROM document_templates WHERE org_id = ? AND id = ?", [org_id, template_id])
    if not row:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return _shape(row)


async def _check_name(db: TursoPipelineClient, org_id: int, kind: str, name: str, *, exclude_id: str = "") -> None:
    row = await db.one(
        "SELECT id FROM document_templates WHERE org_id = ? AND kind = ? AND name = ? COLLATE NOCASE AND id <> ?",
        [org_id, kind, name, exclude_id])
    if row:
        raise HTTPException(status_code=409, detail=NAME_TAKEN)


def _unique(exc: Exception) -> bool:
    return "UNIQUE constraint failed" in str(exc)


async def list_templates(db: TursoPipelineClient, org_id: int) -> dict[str, Any]:
    rows = await db.query(
        "SELECT * FROM document_templates WHERE org_id = ? ORDER BY kind, name COLLATE NOCASE, id LIMIT ?", [org_id, MAX_TEMPLATES_PER_ORG])
    return {"data": [_shape(r) for r in rows], "total": len(rows), "limit": MAX_TEMPLATES_PER_ORG, "offset": 0}


async def get_template(db: TursoPipelineClient, org_id: int, template_id: str) -> dict[str, Any]:
    return await _fetch(db, org_id, template_id)


async def create_template(db: TursoPipelineClient, org_id: int, payload: DocumentTemplateCreatePayload) -> dict[str, Any]:
    count = await db.one("SELECT COUNT(*) AS n FROM document_templates WHERE org_id = ?", [org_id])
    if int((count or {}).get("n") or 0) >= MAX_TEMPLATES_PER_ORG:
        raise HTTPException(status_code=409, detail=LIMIT_REACHED)
    await _check_name(db, org_id, payload.kind, payload.name)
    template_id = payload.id or str(uuid.uuid4())
    if await db.one("SELECT id FROM document_templates WHERE org_id = ? AND id = ?", [org_id, template_id]):
        raise HTTPException(status_code=409, detail="A template with this id already exists")
    uow = UnitOfWork(db, org_id)
    if payload.is_default:
        uow.add("UPDATE document_templates SET is_default = 0 WHERE org_id = ? AND kind = ? AND is_default = 1", [org_id, payload.kind])
    uow.add("INSERT INTO document_templates (org_id, id, kind, name, schema_json, pdf_layout, is_default) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [org_id, template_id, payload.kind, payload.name, json.dumps(payload.schema_, separators=(",", ":")),
             payload.pdf_layout, 1 if payload.is_default else 0])
    uow.event("document_template.created", entity_type="document_templates", entity_id=None,
              payload={"template_id": template_id, "name": payload.name, "kind": payload.kind})
    try:
        await uow.commit()
    except Exception as exc:
        if _unique(exc):
            raise HTTPException(status_code=409, detail=NAME_TAKEN) from exc
        raise
    return await _fetch(db, org_id, template_id)


async def update_template(db: TursoPipelineClient, org_id: int, template_id: str, payload: DocumentTemplateUpdatePayload) -> dict[str, Any]:
    current = await _fetch(db, org_id, template_id)
    if current["version"] != payload.version:
        raise HTTPException(status_code=409, detail=STALE)
    name = payload.name if payload.name is not None else current["name"]
    if name.lower() != current["name"].lower():
        await _check_name(db, org_id, current["kind"], name, exclude_id=template_id)
    sets, args = ["name = ?"], [name]
    if payload.schema_ is not None:
        # A saved canvas replaces the pre-canvas starter + overrides it was migrated from.
        sets += ["schema_json = ?", "legacy_json = NULL"]
        args.append(json.dumps(payload.schema_, separators=(",", ":")))
    if "pdf_layout" in payload.model_fields_set:
        sets.append("pdf_layout = ?")
        args.append(payload.pdf_layout)
    uow = UnitOfWork(db, org_id)
    uow.add(f"UPDATE document_templates SET {', '.join(sets)}, version = version + 1, updated_at = datetime('now') "
            "WHERE org_id = ? AND id = ? AND version = ?", [*args, org_id, template_id, payload.version])
    uow.event("document_template.updated", entity_type="document_templates", entity_id=None, only_if_last_step_changed=True,
              payload={"template_id": template_id, "name": name, "kind": current["kind"]})
    try:
        results = await uow.commit()
    except Exception as exc:
        if _unique(exc):
            raise HTTPException(status_code=409, detail=NAME_TAKEN) from exc
        raise
    if results[0].affected_rows == 0:                       # lost a race: someone saved between our read and write
        raise HTTPException(status_code=409, detail=STALE)
    return await _fetch(db, org_id, template_id)


async def delete_template(db: TursoPipelineClient, org_id: int, template_id: str) -> None:
    current = await _fetch(db, org_id, template_id)
    uow = UnitOfWork(db, org_id)
    uow.add("DELETE FROM document_templates WHERE org_id = ? AND id = ?", [org_id, template_id])
    uow.event("document_template.deleted", entity_type="document_templates", entity_id=None,
              payload={"template_id": template_id, "name": current["name"], "kind": current["kind"]})
    await uow.commit()


async def set_default(db: TursoPipelineClient, org_id: int, kind: str, template_id: str | None) -> dict[str, Any]:
    """Makes `template_id` the template new documents of `kind` start from; `None` clears it. Returns the org's templates."""
    if template_id is not None:
        current = await _fetch(db, org_id, template_id)
        if current["kind"] != kind:
            raise HTTPException(status_code=422, detail="This template is for the other document type")
    uow = UnitOfWork(db, org_id)
    uow.add("UPDATE document_templates SET is_default = 0 WHERE org_id = ? AND kind = ? AND is_default = 1", [org_id, kind])
    if template_id is not None:
        uow.add("UPDATE document_templates SET is_default = 1 WHERE org_id = ? AND id = ? AND kind = ?", [org_id, template_id, kind])
    uow.event("document_template.default_changed", entity_type="document_templates", entity_id=None,
              payload={"kind": kind, "template_id": template_id})
    await uow.commit()
    return await list_templates(db, org_id)
