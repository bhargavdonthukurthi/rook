# Security Review

Review date: 2026-12-11

Scope: active Rust backend (`rust_api/`) and React frontend (`frontend/`).
This is a point-in-time review, not a guarantee that no other issues exist.

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | 🟡 MEDIUM | [rust_api/src/auth.rs](rust_api/src/auth.rs#L1222) | 1222 | `require_any_module` checks whether an organization has a module enabled, but does not check API-key scopes. The credit-check route can therefore return client credit limits, balances, and policy to a key lacking a relevant sales/customer-accounts scope. | 9/10 |
| 2 | 🟡 MEDIUM | [rust_api/src/main.rs](rust_api/src/main.rs#L186-L190) | 186-190 | Request tracing logs the full URI, including capability tokens in public portal paths and webhook secrets supplied in query parameters. Log readers could recover and replay those credentials. | 9/10 |

## Recommended remediation

1. Make `require_any_module` enforce that an API key has a relevant scope for at least one requested module, or explicitly enforce the required `sales:read` / `customer_accounts:read` scope on the credit-check route.
2. Log route templates or redact capability-bearing path segments and sensitive query parameters. Require webhook secrets in headers rather than query strings.
