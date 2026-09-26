---
name: api-system-architect
description: API design and contract architecture skill. Enforces RESTful maturity, OpenAPI/Pydantic v2 schemas, idempotency key patterns, RFC 7807 problem details error handling, cursor pagination, and deterministic AI agent tool interfaces.
---

# API System Architect Skill

Comprehensive architecture guidelines for designing robust, deterministic, AI-ready RESTful APIs and MCP tool contracts.

---

## 1. RESTful Resource Design & Naming Conventions

1. **Nouns, Not Verbs**:
   * Good: `POST /api/v1/organizations/{org_id}/invoices`
   * Bad: `POST /api/v1/createInvoice`
2. **Resource Nesting**:
   * Nest sub-resources when they strictly cannot exist without the parent:
     * `GET /api/v1/organizations/{org_id}/projects/{project_id}/milestones`
   * Do not nest deeper than 2 levels; use top-level filtered endpoints instead:
     * Good: `GET /api/v1/organizations/{org_id}/milestones?project_id=42`
3. **HTTP Methods & Semantic Status Codes**:
   * `GET`: Safe, idempotent. Returns `200 OK`.
   * `POST`: Creates a resource. Returns `201 Created` with `Location` header or resource body.
   * `PUT`: Replaces an entire resource or collection. Returns `200 OK`.
   * `PATCH`: Partial state update. Returns `200 OK`.
   * `DELETE`: Removes a resource. Returns `204 No Content` or `200 OK`.

---

## 2. Idempotency Key Pattern for Financial Mutations

Payment recordings, invoice issuance, and external settlements must support the `Idempotency-Key` header:

```
Client ──► POST /payments (Header: Idempotency-Key: "uuid-1234") ──► Server
                                                                        │
                                      ┌─────────────────────────────────┴────────────────────────┐
                                      ▼                                                          ▼
                           [Key seen in cache/DB?]                                    [Key not seen]
                           Return cached response                                     Process transaction &
                           immediately (Status: 200)                                  persist key with result
```

* Prevents duplicate charges when mobile or web clients experience transient network timeouts and retry.
* Store idempotency keys with a 24-hour TTL in Redis or Turso table.

---

## 3. RFC 7807 Problem Details Error Responses

All API errors (4xx and 5xx) must follow the RFC 7807 Problem Details format:

```json
{
  "type": "https://api.rook.io/errors/validation-failed",
  "title": "Validation Error",
  "status": 422,
  "detail": "Retention percent cannot exceed 20.0% for Subcontractor archetype.",
  "instance": "/api/v1/organizations/4/invoices",
  "code": "RETENTION_LIMIT_EXCEEDED",
  "invalid_params": [
    {
      "field": "retention_percent",
      "reason": "Must be between 0.0 and 20.0"
    }
  ]
}
```

---

## 4. Cursor-Based Pagination & Filtering

Avoid offset pagination (`OFFSET 1000`) for large financial ledgers or event streams:
* Use **Cursor Pagination** using an opaque base64 cursor encoding the last record's `(created_at, id)`:
  ```json
  {
    "items": [...],
    "pagination": {
      "next_cursor": "ZXlKaGJHY2lPaUpTVXpJMU5pSXNJbXRwWkNJNk...",
      "has_more": true,
      "page_size": 25
    }
  }
  ```
* Standard Query Parameters:
  * `limit`: Number of items per page (default: 20, max: 100).
  * `since` / `until`: ISO 8601 UTC date filters (`2026-09-01T00:00:00Z`).
  * `status`: Filter by enum status (e.g. `status=paid&status=partially_paid`).

---

## 5. AI Agent Tool Calling (MCP) Contract Readiness

Every API endpoint intended for AI Copilot or background agent invocation must adhere to deterministic tool contracts:
1. **Pydantic v2 Schema Typing**: Explicit types, non-null defaults, and descriptive field docstrings:
   ```python
   class CreateMilestonePayload(BaseModel):
       title: str = Field(description="Milestone title, e.g. 'Rough-in 100%'")
       billing_percentage: float = Field(ge=0.0, le=100.0, description="Percentage of contract value to claim")
       amount: float = Field(gt=0.0, description="Calculated currency amount for this milestone")
   ```
2. **Zero Ambiguity Inputs**: No unstructured freeform objects (`dict[str, Any]` without documented schema); use typed sub-models.
3. **Atomic Operations**: AI tools must perform one distinct atomic action (e.g. `issue_invoice`, `record_payment`) rather than complex multi-step ambiguous bulk actions.
