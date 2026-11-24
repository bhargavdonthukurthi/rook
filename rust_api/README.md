# Rust API Incremental Migration

This is a Rust (Axum) service designed to incrementally migrate endpoints from the FastAPI backend. It runs alongside the Python app and handles specific routes routed via Nginx.

## Local Development

1. Create an environment file:
   ```bash
   cp .env.example .env
   ```
2. Set your `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.
3. Run the service:
   ```bash
   cargo run
   ```

## Creating a Read-Only Turso Token

To create a read-only token for this service, run this Turso CLI command against your database:

```bash
turso db tokens create <database-name> --read-only
```

## Nginx Routing

To route the migrated path to this Rust service while keeping the rest pointing to Python, update your `nginx.conf`:

```nginx
location /api/v1/organizations/ {
    proxy_pass http://localhost:8081;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_addrs;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Request-ID $request_id;
}

# Python fallback for everything else
location /api/ {
    proxy_pass http://localhost:8000;
    # ...
}
```

## Migrated Endpoints

Currently, the following read-only endpoints are served by this Rust API:

* `GET /api/v1/organizations/{org_id}`
* `GET /api/v1/organizations/{org_id}/clients`
* `GET /api/v1/organizations/{org_id}/projects`
* `GET /api/v1/organizations/{org_id}/projects/{project_id}/expenses`
* `GET /api/v1/organizations/{org_id}/projects/{project_id}/milestones`

* `POST /api/v1/organizations/{org_id}/clients` (Write endpoint with Domain Event emission)

* `PUT /api/v1/organizations/{org_id}/clients/{client_id}` (Update client)
* `DELETE /api/v1/organizations/{org_id}/clients/{client_id}` (Delete client)
* `POST /api/v1/organizations/{org_id}/projects` (Create project)
* `GET /api/v1/organizations/{org_id}/projects/{project_id}` (Get project)
* `PUT /api/v1/organizations/{org_id}/projects/{project_id}` (Update project)
* `DELETE /api/v1/organizations/{org_id}/projects/{project_id}` (Delete project)
* `GET /api/v1/organizations/{org_id}/projects/profitability-summary` (Project profitability summary)

### Document templates, customer template defaults, client `tax_id` and composed letters

Rust parity for the React document-template work (FastAPI source of truth: `backend/app/routes_document_templates.py`,
`document_templates.py`, `template_validation.py` and the letter routes in `main.py`). Authorization is the Rust twin of
`org_context` (membership, role, module); see [docs/rust-parity-templates-letters.md](../docs/rust-parity-templates-letters.md) for the
route table, the exact differences from FastAPI and the unverified-compile risks.

* `GET|POST /api/v1/organizations/{org_id}/document-templates` (list `{data,total,limit,offset}`; create, owner/admin)
* `GET /api/v1/organizations/{org_id}/document-templates/usage`
* `PUT /api/v1/organizations/{org_id}/document-templates/defaults/{kind}` (set or clear the default of a kind and category)
* `GET|PUT|DELETE /api/v1/organizations/{org_id}/document-templates/{template_id}` (optimistic `version`; `DELETE ?version=N`)
* `GET /api/v1/organizations/{org_id}/document-templates/{template_id}/versions`
* `GET /api/v1/organizations/{org_id}/document-templates/{template_id}/versions/{version}`
* `POST /api/v1/organizations/{org_id}/document-templates/{template_id}/versions/{version}/restore`
* `GET|PUT /api/v1/organizations/{org_id}/clients/{client_id}/template-defaults` (module `clients`)
* `tax_id` on the existing clients routes: `GET|POST /clients`, `PUT /clients/{client_id}` (and `DELETE /clients/{client_id}` now also clears the customer's default templates)
* `GET|POST /api/v1/organizations/{org_id}/letters` (list with `employee_id`, `client_id`, `letter_type`, `q`, `limit`, `offset`; save is multipart `metadata` + `file`)
* `GET|PUT|DELETE /api/v1/organizations/{org_id}/letters/{letter_id}` (edit and delete: owner/admin)

Not served here: `GET /letters/{id}/pdf`, the attachment routes (incl. the `DELETE /attachments/{id}` guard that keeps a PDF a letter still
points at) and object-storage upload. **While `OCI_PAR_URL` is set, `POST` and `PUT /letters` that carry a PDF answer 501 (`TODO(storage)`):
keep those two routes on the Python service.** If you route the whole `/api/v1/organizations/` prefix here, the new paths above are served by Rust;
route `/letters` writes back to FastAPI in that case.

At startup the service applies schema migrations 39 to 43 (templates, template versions, category + customer defaults, `clients.tax_id`,
letters columns) when `schema_migrations` does not list them yet. The database token must therefore allow writes (the read-only token
above is no longer enough), and the Python service must have created the baseline schema first. Extra environment variables:
`MODULE_ENFORCEMENT` (`log` default, or `enforce`), `OCI_PAR_URL` (empty = storage not configured), `MAX_ATTACHMENT_BYTES` (default 5242880).
