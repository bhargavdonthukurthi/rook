"""Routes for saved document templates (see document_templates.py). Included from main.py. Human-only: no API-key scope."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Path, Query, Request, Response

from . import document_templates, domain
from .context import OrgContext, current_user, db_for, org_context
from .document_templates import (
    ClientTemplateDefaultPayload, DocumentTemplateCreatePayload, DocumentTemplateDefaultPayload, DocumentTemplateRestorePayload,
    DocumentTemplateUpdatePayload, TemplateKind)
from .idempotency import IdempotentRoute

router = APIRouter(route_class=IdempotentRoute, generate_unique_id_function=lambda route: route.name)

BASE = "/api/v1/organizations/{org_id}/document-templates"
READ = org_context(roles=domain.READ_ROLES)            # every member needs the default template to start a document
MANAGE = org_context(roles=domain.MANAGE_ROLES)        # owner/admin, like the frontend's `editTemplates` permission
CLIENT_BASE = "/api/v1/organizations/{org_id}/clients/{client_id}/template-defaults"
CLIENT_READ = org_context(roles=domain.READ_ROLES, modules=("clients",))        # as GET /clients/{id}/overview: the cashier is not in READ_ROLES
CLIENT_MANAGE = org_context(roles=domain.MANAGE_ROLES, modules=("clients",))    # choosing a customer's templates is document configuration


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


# Static paths ("usage", "defaults") before /{template_id} so they are never read as an id.
@router.get(BASE + "/usage", tags=["document_templates"])
async def get_document_template_usage(
    org_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(READ),
) -> dict[str, Any]:
    return await document_templates.usage_counts(db_for(request), org_id)


@router.put(BASE + "/defaults/{kind}", tags=["document_templates"])
async def set_document_template_default(
    org_id: int, kind: TemplateKind, payload: DocumentTemplateDefaultPayload, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(MANAGE),
) -> dict[str, Any]:
    return await document_templates.set_default(
        db_for(request), org_id, kind, payload.template_id, payload.category, "category" in payload.model_fields_set)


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
    org_id: int, template_id: str, request: Request, version: int | None = Query(default=None, ge=1),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(MANAGE),
) -> Response:
    # Permanent: the template and its version history go. `?version=N` makes the delete refuse (409) if the template has moved on.
    await document_templates.delete_template(db_for(request), org_id, template_id, version)
    return Response(status_code=204)


@router.get(BASE + "/{template_id}/versions", tags=["document_templates"])
async def list_document_template_versions(
    org_id: int, template_id: str, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(READ),
) -> dict[str, Any]:
    return await document_templates.list_versions(db_for(request), org_id, template_id)


@router.get(BASE + "/{template_id}/versions/{version}", tags=["document_templates"])
async def get_document_template_version(
    org_id: int, template_id: str, request: Request, version: int = Path(ge=1),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(READ),
) -> dict[str, Any]:
    return await document_templates.get_version(db_for(request), org_id, template_id, version)


@router.post(BASE + "/{template_id}/versions/{version}/restore", tags=["document_templates"])
async def restore_document_template_version(
    org_id: int, template_id: str, payload: DocumentTemplateRestorePayload, request: Request, version: int = Path(ge=1),
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(MANAGE),
) -> dict[str, Any]:
    return await document_templates.restore_version(db_for(request), org_id, template_id, version, payload.version)


@router.get(CLIENT_BASE, tags=["document_templates"])
async def get_client_template_defaults(
    org_id: int, client_id: int, request: Request, user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(CLIENT_READ),
) -> dict[str, Any]:
    db = db_for(request)
    await domain.verify_child(db, org_id, "clients", client_id)
    return await document_templates.get_client_defaults(db, org_id, client_id)


@router.put(CLIENT_BASE, tags=["document_templates"])
async def set_client_template_default(
    org_id: int, client_id: int, payload: ClientTemplateDefaultPayload, request: Request,
    user: dict[str, Any] = Depends(current_user), ctx: OrgContext = Depends(CLIENT_MANAGE),
) -> dict[str, Any]:
    db = db_for(request)
    await domain.verify_child(db, org_id, "clients", client_id)
    return await document_templates.set_client_default(db, org_id, client_id, payload.kind, payload.template_id)
