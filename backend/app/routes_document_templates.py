"""Routes for saved document templates (see document_templates.py). Included from main.py. Human-only: no API-key scope."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Request, Response

from . import document_templates, domain
from .context import OrgContext, current_user, db_for, org_context
from .document_templates import (
    DocumentTemplateCreatePayload, DocumentTemplateDefaultPayload, DocumentTemplateUpdatePayload, TemplateKind)
from .idempotency import IdempotentRoute

router = APIRouter(route_class=IdempotentRoute, generate_unique_id_function=lambda route: route.name)

BASE = "/api/v1/organizations/{org_id}/document-templates"
READ = org_context(roles=domain.READ_ROLES)            # every member needs the default template to start a document
MANAGE = org_context(roles=domain.MANAGE_ROLES)        # owner/admin, like the frontend's `editTemplates` permission


@router.get(BASE, tags=["document_templates"])
async def list_document_templates(
    org_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(READ),
) -> dict[str, Any]:
    return await document_templates.list_templates(db_for(request), org_id)


@router.post(BASE, tags=["document_templates"])
async def create_document_template(
    org_id: int, payload: DocumentTemplateCreatePayload, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(MANAGE),
) -> dict[str, Any]:
    return await document_templates.create_template(db_for(request), org_id, payload)


# Static path before /{template_id} so "defaults" is never read as an id.
@router.put(BASE + "/defaults/{kind}", tags=["document_templates"])
async def set_document_template_default(
    org_id: int, kind: TemplateKind, payload: DocumentTemplateDefaultPayload, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(MANAGE),
) -> dict[str, Any]:
    return await document_templates.set_default(db_for(request), org_id, kind, payload.template_id)


@router.get(BASE + "/{template_id}", tags=["document_templates"])
async def get_document_template(
    org_id: int, template_id: str, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(READ),
) -> dict[str, Any]:
    return await document_templates.get_template(db_for(request), org_id, template_id)


@router.put(BASE + "/{template_id}", tags=["document_templates"])
async def update_document_template(
    org_id: int, template_id: str, payload: DocumentTemplateUpdatePayload, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(MANAGE),
) -> dict[str, Any]:
    return await document_templates.update_template(db_for(request), org_id, template_id, payload)


@router.delete(BASE + "/{template_id}", tags=["document_templates"])
async def delete_document_template(
    org_id: int, template_id: str, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(MANAGE),
) -> Response:
    await document_templates.delete_template(db_for(request), org_id, template_id)
    return Response(status_code=204)
