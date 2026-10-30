"""Routes for the retail 'accounts' module (see docs/retail-api-contract.md). Included from main.py."""
from __future__ import annotations

from fastapi import APIRouter

from .idempotency import IdempotentRoute

# Same route class and operation-id convention as the app itself (the handler's name).
router = APIRouter(route_class=IdempotentRoute, generate_unique_id_function=lambda route: route.name)
