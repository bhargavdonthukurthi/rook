"""The tool definitions an agent can call, generated from the live OpenAPI schema and filtered by scope."""
from __future__ import annotations

from typing import Any

from .scopes import ROUTE_SCOPES


def _collect_refs(node: Any, found: set[str]) -> None:
    if isinstance(node, dict):
        ref = node.get("$ref")
        if isinstance(ref, str) and ref.startswith("#/components/schemas/"):
            found.add(ref.rsplit("/", 1)[-1])
        for value in node.values():
            _collect_refs(value, found)
    elif isinstance(node, list):
        for item in node:
            _collect_refs(item, found)


def build_tools(openapi: dict[str, Any], allowed_scopes: set[str] | None) -> dict[str, Any]:
    """`allowed_scopes=None` means every agent-reachable tool. The organization id is implied by the key, so it is not a parameter."""
    tools: list[dict[str, Any]] = []
    referenced: set[str] = set()
    for (method, path), scope in sorted(ROUTE_SCOPES.items(), key=lambda item: (item[0][1], item[0][0])):
        if allowed_scopes is not None and scope not in allowed_scopes:
            continue
        operation = openapi.get("paths", {}).get(path, {}).get(method.lower())
        if not operation:
            continue
        parameters = [p for p in operation.get("parameters", []) if p.get("name") != "org_id"]
        body = operation.get("requestBody", {}).get("content", {}).get("application/json", {}).get("schema")
        tool = {
            "name": operation["operationId"], "description": operation.get("summary", ""),
            "method": method, "path": path, "scope": scope, "parameters": parameters, "request_body": body,
            "idempotency": "Send an Idempotency-Key header to make retries safe" if method == "POST" else None,
        }
        _collect_refs(tool, referenced)
        tools.append(tool)
    schemas = openapi.get("components", {}).get("schemas", {})
    definitions: dict[str, Any] = {}
    queue = sorted(referenced)
    while queue:
        name = queue.pop()
        if name in definitions or name not in schemas:
            continue
        definitions[name] = schemas[name]
        nested: set[str] = set()
        _collect_refs(schemas[name], nested)
        queue.extend(sorted(nested - set(definitions)))
    return {"tools": tools, "definitions": definitions}
