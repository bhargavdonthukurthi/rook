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

* `POST /api/v1/organizations/{org_id}/projects/{project_id}/expenses` (Create expense)
* `PUT /api/v1/organizations/{org_id}/projects/{project_id}/expenses/{expense_id}` (Update expense)
* `DELETE /api/v1/organizations/{org_id}/projects/{project_id}/expenses/{expense_id}` (Delete expense)
* `POST /api/v1/organizations/{org_id}/projects/{project_id}/milestones` (Create milestone)
* `PUT /api/v1/organizations/{org_id}/projects/{project_id}/milestones/{milestone_id}` (Update milestone)
* `DELETE /api/v1/organizations/{org_id}/projects/{project_id}/milestones/{milestone_id}` (Delete milestone)

* `POST /api/v1/organizations` (Create organization)
* `PUT /api/v1/organizations/{org_id}` (Update organization)
* `POST /api/v1/organizations/{org_id}/documents` (Create document)
* `PUT /api/v1/organizations/{org_id}/documents/{document_id}` (Update document)
* `DELETE /api/v1/organizations/{org_id}/documents/{document_id}` (Delete document)
* `POST /api/v1/organizations/{org_id}/employees` (Create employee)
* `PUT /api/v1/organizations/{org_id}/employees/{employee_id}` (Update employee)
* `DELETE /api/v1/organizations/{org_id}/employees/{employee_id}` (Delete employee)

* `POST /api/v1/organizations/{org_id}/timesheets` (Create timesheet)
* `GET /api/v1/organizations/{org_id}/timesheets` (List timesheets)
* `PUT /api/v1/organizations/{org_id}/timesheets/{timesheet_id}` (Update timesheet)
* `DELETE /api/v1/organizations/{org_id}/timesheets/{timesheet_id}` (Delete timesheet)
* `POST /api/v1/organizations/{org_id}/documents/{document_id}/payments` (Add payment)
* `GET /api/v1/organizations/{org_id}/documents/{document_id}/payments` (List payments)
