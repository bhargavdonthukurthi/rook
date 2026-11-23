#!/usr/bin/env python3
"""
Generate a complete, production-grade Postman Collection (v2.1.0)
for the entire Rook API (185+ endpoints across all business domains).
"""

import json
import re
import sys
from pathlib import Path

# Add backend to sys.path
repo_root = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(repo_root / "backend"))

from app.main import app

def resolve_schema(s, components, depth=0):
    if depth > 4 or not isinstance(s, dict):
        return {}
    if "$ref" in s:
        ref_name = s["$ref"].split("/")[-1]
        return resolve_schema(components.get(ref_name, {}), components, depth + 1)
    stype = s.get("type")
    if stype == "object" or "properties" in s:
        props = s.get("properties", {})
        res = {}
        for k, v in props.items():
            res[k] = resolve_schema(v, components, depth + 1)
        return res
    elif stype == "array":
        items = s.get("items", {})
        return [resolve_schema(items, components, depth + 1)]
    elif stype == "string":
        if "example" in s:
            return s["example"]
        if "default" in s:
            return s["default"]
        fmt = s.get("format")
        if fmt == "date-time":
            return "2026-11-23T12:00:00Z"
        if fmt == "date":
            return "2026-11-23"
        title = s.get("title", "")
        if "email" in title.lower():
            return "user@example.com"
        if "password" in title.lower():
            return "password123"
        return s.get("title", "string")
    elif stype == "integer":
        return s.get("default", 1)
    elif stype == "number":
        return s.get("default", 100.0)
    elif stype == "boolean":
        return s.get("default", True)
    return {}

# Realistic sample bodies for common models
REALISTIC_SAMPLES = {
    "login": {
        "email": "admin@example.com",
        "password": "password123"
    },
    "refresh": {
        "session_id": "sess_123456",
        "refresh_token": "refr_123456"
    },
    "logout": {
        "session_id": "sess_123456"
    },
    "firebase_exchange": {
        "id_token": "YOUR_FIREBASE_ID_TOKEN"
    },
    "create_organization": {
        "name": "Acme Construction Ltd",
        "business_type": "subcontracting",
        "currency": "₹",
        "timezone": "Asia/Kolkata",
        "email": "contact@acme.com",
        "phone": "+91 9876543210",
        "tax_id": "GSTIN-29AAAAA0000A1Z5"
    },
    "apply_preset": {
        "business_type": "subcontracting",
        "dry_run": False
    },
    "add_member": {
        "email": "engineer@acme.com",
        "display_name": "Ravi Kumar",
        "role": "member",
        "password": "password123",
        "create_hr_employee": True,
        "department": "Engineering"
    },
    "update_member_role": {
        "role": "admin"
    },
    "reset_member_password": {
        "password": "new_password_123"
    },
    "create_client": {
        "name": "Apex Towers Corp",
        "email": "procurement@apextowers.com",
        "phone": "+91 9876500000",
        "address": "45 MG Road, Bangalore",
        "tax_id": "GSTIN-29BBBBB0000B1Z6"
    },
    "create_project": {
        "name": "Tower C Civil Works",
        "client_id": 1,
        "budget": 7500000.0,
        "start_date": "2026-11-23",
        "currency": "₹",
        "notes": "Main structural framework"
    },
    "create_milestone": {
        "title": "Substructure Completion",
        "amount": 1500000.0,
        "due_date": "2026-12-31",
        "status": "pending"
    },
    "create_expense": {
        "category": "materials",
        "amount": 350000.0,
        "description": "Ready-mix concrete delivery",
        "date": "2026-11-23"
    },
    "create_contract": {
        "title": "Tower C Civil Main Contract",
        "client_id": 1,
        "total_value": 7500000.0,
        "payment_terms": "net_30",
        "retention_rate": 5.0
    },
    "create_contract_item": {
        "description": "Earthwork & Excavation",
        "scheduled_value": 800000.0,
        "item_order": 1
    },
    "create_change_order": {
        "title": "Additional Pile Reinforcement",
        "amount": 250000.0,
        "reason": "Soil testing required deeper penetration"
    },
    "create_payment_application": {
        "contract_id": 1,
        "period_end": "2026-11-30",
        "items": [
            {
                "contract_item_id": 1,
                "work_completed": 400000.0,
                "materials_stored": 50000.0
            }
        ]
    },
    "create_quote": {
        "type": "quote",
        "client_id": 1,
        "notes": "Estimate valid for 30 days",
        "items": [
            {
                "description": "Architectural Design Phase",
                "quantity": 1,
                "unit_price": 150000.0
            }
        ]
    },
    "create_invoice": {
        "type": "invoice",
        "client_id": 1,
        "project_id": 1,
        "items": [
            {
                "description": "Milestone 1 Civil Foundations",
                "quantity": 1,
                "unit_price": 500000.0
            }
        ]
    },
    "record_payment": {
        "amount": 500000.0,
        "method": "bank_transfer",
        "reference": "UTR-9823412",
        "notes": "Full payment received for INV-001"
    },
    "retention_release": {
        "amount": 25000.0,
        "notes": "Partial retention release upon defect clearance"
    },
    "create_employee": {
        "first_name": "Kavita",
        "last_name": "Sharma",
        "email": "kavita.s@acme.com",
        "role": "Site Engineer",
        "department": "Civil",
        "date_of_joining": "2026-11-01",
        "status": "active"
    },
    "create_timesheet": {
        "employee_id": 1,
        "project_id": 1,
        "work_date": "2026-11-23",
        "regular_hours": 8.0,
        "overtime_hours": 1.5,
        "notes": "Site inspection and quality audit"
    },
    "create_payroll_run": {
        "start_date": "2026-11-01",
        "end_date": "2026-11-30",
        "payment_date": "2026-12-01"
    },
    "create_tax_rate": {
        "name": "GST 18%",
        "rate": 18.0,
        "is_compound": False,
        "is_active": True
    },
    "test_observability_event": {
        "event_name": "test.ping",
        "payload": {
            "source": "postman",
            "message": "Axiom live telemetry verification"
        }
    }
}

def categorize_endpoint(method, path):
    """Assign an endpoint to one of the 22 structured Postman folders."""
    p = path.lower()
    
    if p.startswith("/health") or p == "/ready" or "/observability" in p:
        return "02. System & Health"
    if p.startswith("/api/v1/auth") or "/auth/" in p:
        return "01. Authentication & Identity"
    if "/members" in p:
        return "04. Members & Roles"
    if "/clients" in p:
        return "05. Clients"
    if "/milestones" in p or "/expenses" in p:
        return "07. Project Sub-Resources (Expenses & Milestones)"
    if "/projects" in p:
        return "06. Projects"
    if "/contracts" in p or "/change-orders" in p or "unbilled-work" in p:
        return "08. Contracts & Change Orders"
    if "/payment-applications" in p:
        return "09. Payment Applications"
    if "/payments" in p or "retention-release" in p:
        return "11. Payments & Retention"
    if "/documents" in p or "/quotes" in p or "/invoices" in p:
        return "10. Documents & Invoicing"
    if "/attachments" in p:
        return "12. Attachments & Storage"
    if any(k in p for k in ["/compensations", "/leaves", "/loans", "/advances", "/reimbursements", "/payroll-runs", "/payslips", "/pay-groups", "/pay-rate-rules"]):
        return "14. Employee Financials & Payroll"
    if "/employees" in p or "/departments" in p:
        return "13. Workforce & HR"
    if any(k in p for k in ["/price-lists", "/price_lists", "/items", "/stock-movements", "/inventory"]):
        return "15. Retail & POS (Price Books & Items)"
    if any(k in p for k in ["/customer-accounts", "/goods-ledger", "/day-close", "/sales"]):
        return "16. Retail & POS (Customer Accounts & Ledger)"
    if "/document-templates" in p or "/branding" in p:
        return "17. Document Templates & Branding"
    if "/tax-rates" in p:
        return "18. Tax Rates"
    if "/letters" in p:
        return "19. Official Letters"
    if any(k in p for k in ["/reports", "/export", "/backups"]):
        return "20. Reports & Exports"
    if "/api-keys" in p or "/agent-tools" in p:
        return "21. Agent Tools & API Keys"
    if "/workflows" in p or "/automation" in p or "/notification-drafts" in p:
        return "22. Workflows & Automation"
    if "/organizations" in p:
        return "03. Organizations & Multi-Tenancy"
        
    return "23. Miscellaneous"

def clean_name(operation_id, summary, method, path):
    if summary and len(summary) > 3:
        return summary
    # derive from path and method
    sub = path.split("/")[-1]
    sub = sub.replace("{", "").replace("}", "").replace("-", " ").replace("_", " ").title()
    return f"{method.upper()} {sub}"

def build_postman_item(method, path, op, components):
    summary = op.get("summary", "")
    description = op.get("description", "")
    op_id = op.get("operationId", "")
    
    # Path processing: replace {org_id} with {{orgId}}
    norm_path = path.replace("{org_id}", "{{orgId}}")
    
    # Identify path variables e.g. {client_id} -> :client_id
    path_vars = re.findall(r'\{([^}]+)\}', norm_path)
    url_vars = []
    
    raw_path = norm_path
    for pv in path_vars:
        raw_path = raw_path.replace(f"{{{pv}}}", f":{pv}")
        url_vars.append({
            "key": pv,
            "value": "1",
            "description": f"Identifier for {pv.replace('_', ' ')}"
        })
        
    # Split path segments for Postman
    # Remove leading slash
    segments = [s for s in raw_path.strip("/").split("/") if s]
    
    url_obj = {
        "raw": f"{{{{baseUrl}}}}/{raw_path.lstrip('/')}",
        "host": ["{{baseUrl}}"],
        "path": segments
    }
    if url_vars:
        url_obj["variable"] = url_vars
        
    # Query parameters
    query_params = []
    for param in op.get("parameters", []):
        if param.get("in") == "query":
            pname = param.get("name")
            pdesc = param.get("description", "")
            preq = param.get("required", False)
            pdefault = param.get("schema", {}).get("default", "")
            query_params.append({
                "key": pname,
                "value": str(pdefault),
                "description": pdesc,
                "disabled": not preq
            })
    if query_params:
        url_obj["query"] = query_params

    # Headers
    headers = [
        {
            "key": "Accept",
            "value": "application/json",
            "type": "text"
        }
    ]
    
    # Body
    body_obj = None
    req_body = op.get("requestBody", {})
    if req_body:
        content = req_body.get("content", {})
        if "application/json" in content:
            headers.append({
                "key": "Content-Type",
                "value": "application/json",
                "type": "text"
            })
            schema_ref = content["application/json"].get("schema", {})
            
            # Check for realistic sample overrides
            matched_sample = None
            for key, sample in REALISTIC_SAMPLES.items():
                if key in op_id.lower() or key in path.lower() or key in summary.lower():
                    matched_sample = sample
                    break
            
            if matched_sample:
                sample_data = matched_sample
            else:
                sample_data = resolve_schema(schema_ref, components)
                
            body_obj = {
                "mode": "raw",
                "raw": json.dumps(sample_data, indent=2),
                "options": {
                    "raw": {
                        "language": "json"
                    }
                }
            }
        elif "multipart/form-data" in content:
            body_obj = {
                "mode": "formdata",
                "formdata": [
                    {
                        "key": "file",
                        "type": "file",
                        "description": "File upload payload (max 5MB ceiling)"
                    }
                ]
            }

    name = clean_name(op_id, summary, method, path)
    
    # Markdown documentation
    full_desc = f"### {name}\n\n"
    if summary:
        full_desc += f"**Summary**: {summary}\n\n"
    if description:
        full_desc += f"{description}\n\n"
        
    full_desc += f"- **Method**: `{method.upper()}`\n"
    full_desc += f"- **Endpoint**: `{path}`\n"
    if url_vars:
        full_desc += "\n#### Path Variables:\n"
        for uv in url_vars:
            full_desc += f"- `{uv['key']}`: {uv['description']}\n"
    if query_params:
        full_desc += "\n#### Query Parameters:\n"
        for qp in query_params:
            full_desc += f"- `{qp['key']}`: {qp['description']}\n"

    req_item = {
        "name": name,
        "request": {
            "method": method.upper(),
            "header": headers,
            "url": url_obj,
            "description": full_desc.strip()
        }
    }
    if body_obj:
        req_item["request"]["body"] = body_obj
        
    # Inject automatic token extraction for login
    if path == "/api/v1/auth/login" and method.lower() == "post":
        req_item["event"] = [
            {
                "listen": "test",
                "script": {
                    "exec": [
                        "if (pm.response.code === 200) {",
                        "    var data = pm.response.json();",
                        "    if (data.access_token) {",
                        "        pm.collectionVariables.set(\"token\", data.access_token);",
                        "        console.log(\"Saved JWT access_token to collection variable {{token}}\");",
                        "    }",
                        "}"
                    ],
                    "type": "text/javascript"
                }
            }
        ]
        
    return req_item

def main():
    openapi = app.openapi()
    components = openapi.get("components", {}).get("schemas", {})
    paths = openapi.get("paths", {})
    
    # Add alias /healthz if not present
    if "/health" in paths and "/healthz" not in paths:
        paths["/healthz"] = {
            "get": {
                "summary": "Health Check (Kubernetes /healthz alias)",
                "description": "Returns status ok if the server is healthy.",
                "operationId": "healthz_check",
                "tags": ["system"],
                "responses": {"200": {"description": "Service is healthy"}}
            }
        }
        
    # Group items by folder
    folders = {}
    total_endpoints = 0
    
    for path, methods in sorted(paths.items()):
        if path in ["/docs", "/redoc", "/docs/oauth2-redirect", "/api/v1/openapi.json"]:
            continue
            
        for method, op in methods.items():
            if method.lower() not in ["get", "post", "put", "delete", "patch"]:
                continue
                
            folder_name = categorize_endpoint(method, path)
            if folder_name not in folders:
                folders[folder_name] = []
                
            item = build_postman_item(method, path, op, components)
            folders[folder_name].append(item)
            total_endpoints += 1
            
    # Build Postman collection structure
    collection = {
        "info": {
            "_postman_id": "7b58c541-119c-48c2-a89a-4c28f39c0e7b",
            "name": "Rook API (100% Rust Backend)",
            "description": (
                "# Rook Multi-Tenant SaaS Platform API\n\n"
                "Comprehensive Postman collection covering 100% of the migrated Rust API endpoints.\n\n"
                "### Features:\n"
                "- **Automatic Authentication**: Executing `01. Authentication & Identity -> Login` extracts the JWT access token and updates `{{token}}` automatically.\n"
                "- **Collection Variables**: `{{baseUrl}}` (default `http://localhost:8081`), `{{token}}`, `{{orgId}}` (default `1`).\n"
                "- **Multi-Tenant Safety**: Organization routes bind directly to `{{orgId}}`.\n"
                "- **Complete Coverage**: All 22 business domains and subresources.\n"
            ),
            "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"
        },
        "auth": {
            "type": "bearer",
            "bearer": [
                {
                    "key": "token",
                    "value": "{{token}}",
                    "type": "string"
                }
            ]
        },
        "variable": [
            {
                "key": "baseUrl",
                "value": "http://localhost:8081",
                "type": "string"
            },
            {
                "key": "token",
                "value": "",
                "type": "string"
            },
            {
                "key": "orgId",
                "value": "1",
                "type": "string"
            }
        ],
        "item": []
    }
    
    for fname in sorted(folders.keys()):
        collection["item"].append({
            "name": fname,
            "item": folders[fname],
            "description": f"Endpoints for {fname}"
        })
        
    out_path = repo_root / "rook_postman_collection.json"
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(collection, f, indent=2)
        
    print(f"✓ Generated Postman Collection with {total_endpoints} endpoints across {len(folders)} folders!")
    print(f"✓ Saved to: {out_path}")

if __name__ == "__main__":
    main()
