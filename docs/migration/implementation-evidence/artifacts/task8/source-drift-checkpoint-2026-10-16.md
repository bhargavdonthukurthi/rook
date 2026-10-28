# Read-only source drift checkpoint — 16 October 2026
Shared main observed SHA: 7c0fa7f5874256632d1ff6124ad279f3cc84ee8d. Migration code HEAD at check: 363a9a1d1c02060ee58c8ff58c92b2388808bde4. Audited source anchor860ee25b. No checkout/merge/rebase/backend/Flutter mutation.

Command: git diff -w --stat 860ee25b..main -- backend/app lib/screens/home_shell.dart

```diff
 backend/app/context.py      | 53 ++++++++++++++++++++++++++++-----
 backend/app/domain.py       | 72 +++++++++++++++++++++++++++++----------------
 backend/app/main.py         | 10 ++++++-
 backend/app/settings.py     |  8 ++++-
 lib/screens/home_shell.dart | 32 ++++++++++++++++++--
 5 files changed, 138 insertions(+), 37 deletions(-)
```

Command: git diff -w 860ee25b..main -- backend/app/context.py backend/app/domain.py backend/app/main.py backend/app/settings.py lib/screens/home_shell.dart

```diff
diff --git a/backend/app/context.py b/backend/app/context.py
index f47b9224..40fa68ab 100644
--- a/backend/app/context.py
+++ b/backend/app/context.py
@@ -24,6 +24,48 @@ from .turso import TursoPipelineClient
 security = HTTPBearer(auto_error=False)
 
 
+import time
+
+_USER_CACHE: dict[int, tuple[dict[str, Any], float]] = {}
+_MEMBERSHIP_CACHE: dict[tuple[int, int], tuple[dict[str, Any] | None, float]] = {}
+AUTH_CACHE_TTL = 30.0  # seconds
+
+
+def clear_auth_cache() -> None:
+    _USER_CACHE.clear()
+    _MEMBERSHIP_CACHE.clear()
+
+
+async def get_cached_user(db: TursoPipelineClient, settings: Settings, user_id: int) -> dict[str, Any]:
+    if settings.environment.strip().lower() not in {"test"}:
+        now = time.monotonic()
+        cached = _USER_CACHE.get(user_id)
+        if cached is not None and now < cached[1]:
+            return dict(cached[0])
+    user = await domain.get_user(db, user_id)
+    if settings.environment.strip().lower() not in {"test"}:
+        _USER_CACHE[user_id] = (dict(user), time.monotonic() + AUTH_CACHE_TTL)
+    return user
+
+
+async def get_cached_membership(db: TursoPipelineClient, settings: Settings, user_id: int, org_id: int) -> dict[str, Any] | None:
+    if settings.environment.strip().lower() not in {"test"}:
+        now = time.monotonic()
+        key = (user_id, org_id)
+        cached = _MEMBERSHIP_CACHE.get(key)
+        if cached is not None and now < cached[1]:
+            return dict(cached[0]) if cached[0] is not None else None
+    row = await db.one(
+        "SELECT o.plan_id AS plan_id, m.role AS role FROM orgs o "
+        "LEFT JOIN org_members m ON m.org_id = o.id AND m.user_id = ? "
+        "WHERE o.id = ? AND o.status = 'active'",
+        [user_id, org_id],
+    )
+    if settings.environment.strip().lower() not in {"test"}:
+        _MEMBERSHIP_CACHE[(user_id, org_id)] = (dict(row) if row else None, time.monotonic() + AUTH_CACHE_TTL)
+    return row
+
+
 def db_for(request: Request) -> TursoPipelineClient:
     return request.app.state.db
 
@@ -73,7 +115,8 @@ async def resolve_principal(
         actor = events.Actor(user_id=int(key["id"]), actor_type="agent", ip_address=ip_address, user_agent=user_agent,
                              correlation_id=correlation_id, role="member")
     else:
-        user = await domain.get_user(db, auth.decode_access_token(settings, token))
+        user_id = auth.decode_access_token(settings, token)
+        user = await get_cached_user(db, settings, user_id)
         principal = Principal("user", user)
         actor = events.Actor(user_id=int(user["id"]), actor_type="user", ip_address=ip_address, user_agent=user_agent,
                              correlation_id=correlation_id)
@@ -143,13 +186,9 @@ def org_context(
 
     async def dependency(org_id: int, request: Request, user: dict[str, Any] = Depends(current_user)) -> OrgContext:
         db = db_for(request)
+        settings = settings_for(request)
+        row = await get_cached_membership(db, settings, user["id"], org_id)
         principal: Principal = request.state.principal
-        row = await db.one(
-            "SELECT o.plan_id AS plan_id, m.role AS role FROM orgs o "
-            "LEFT JOIN org_members m ON m.org_id = o.id AND m.user_id = ? "
-            "WHERE o.id = ? AND o.status = 'active'",
-            [user["id"], org_id],
-        )
         if principal.kind == "agent":
             key = principal.key or {}
             if not row or int(key.get("org_id") or 0) != org_id:
diff --git a/backend/app/domain.py b/backend/app/domain.py
index 76a7890a..997ae352 100644
--- a/backend/app/domain.py
+++ b/backend/app/domain.py
@@ -2843,43 +2843,65 @@ async def portfolio_profitability_summary(db: TursoPipelineClient, org_id: int)
 
 
 async def dashboard(db: TursoPipelineClient, org_id: int) -> dict[str, Any]:
-    counts = await db.one('''SELECT (SELECT COUNT(*) FROM employees WHERE org_id=?) AS employees,
-        (SELECT COUNT(*) FROM documents WHERE org_id=? AND kind='quote') AS quotes,
-        (SELECT COUNT(*) FROM documents WHERE org_id=? AND kind='invoice') AS invoices''', [org_id, org_id, org_id])
-    retentions = await db.query("SELECT * FROM documents WHERE org_id=? AND kind='invoice' AND retention_percent > 0 AND retention_status='held' AND status != 'void' ORDER BY retention_release_date", [org_id])
     currency = await _org_currency(db, org_id)
     exponent = currency_exponent(currency)
-    total_expenses = await db.one("SELECT COALESCE(SUM(e.amount_minor),0) AS total FROM project_expenses e JOIN projects p ON p.id=e.project_id WHERE p.org_id=?", [org_id])
-    # Whole numbers in minor units; only invoices in the organization's own currency count towards a project's revenue,
-    # because amounts in different currencies cannot be added.
-    profit_rows = await db.query('''SELECT p.id, p.name, p.contract_value_minor, p.status, COALESCE(inv.revenue,0) AS revenue_minor,
+
+    batch_results = await db.query_all([
+        (
+            '''SELECT (SELECT COUNT(*) FROM employees WHERE org_id=?) AS employees,
+        (SELECT COUNT(*) FROM documents WHERE org_id=? AND kind='quote') AS quotes,
+        (SELECT COUNT(*) FROM documents WHERE org_id=? AND kind='invoice') AS invoices''',
+            [org_id, org_id, org_id],
+        ),
+        (
+            "SELECT * FROM documents WHERE org_id=? AND kind='invoice' AND retention_percent > 0 AND retention_status='held' AND status != 'void' ORDER BY retention_release_date",
+            [org_id],
+        ),
+        (
+            "SELECT COALESCE(SUM(e.amount_minor),0) AS total FROM project_expenses e JOIN projects p ON p.id=e.project_id WHERE p.org_id=?",
+            [org_id],
+        ),
+        (
+            '''SELECT p.id, p.name, p.contract_value_minor, p.status, COALESCE(inv.revenue,0) AS revenue_minor,
         COALESCE(exp.cost,0) AS cost_minor FROM projects p
         LEFT JOIN (SELECT project_id, SUM(total_minor) AS revenue FROM documents WHERE org_id=? AND kind='invoice' AND currency=? AND status NOT IN ('draft', 'void') GROUP BY project_id) inv ON inv.project_id=p.id
         LEFT JOIN (SELECT project_id, SUM(amount_minor) AS cost FROM project_expenses GROUP BY project_id) exp ON exp.project_id=p.id
-        WHERE p.org_id=? ORDER BY p.name''', [org_id, currency, org_id])
-    profitability = [
-        {**row, "currency": currency, "profit_minor": row["revenue_minor"] - row["cost_minor"],
-         "contract_value": from_minor(row["contract_value_minor"], exponent), "revenue": from_minor(row["revenue_minor"], exponent),
-         "cost": from_minor(row["cost_minor"], exponent), "profit": from_minor(row["revenue_minor"] - row["cost_minor"], exponent)}
-        for row in profit_rows]
-
-    # Pre-calculated aggregates so clients avoid downloading entire document tables
-    doc_aggregates = await db.one('''SELECT
+        WHERE p.org_id=? ORDER BY p.name''',
+            [org_id, currency, org_id],
+        ),
+        (
+            '''SELECT
         COALESCE(SUM(CASE WHEN status NOT IN ('draft', 'void') THEN total ELSE 0 END), 0) AS total_invoiced,
         COALESCE(SUM(CASE WHEN status NOT IN ('draft', 'void') THEN balance_due ELSE 0 END), 0) AS total_outstanding,
         COALESCE(SUM(CASE WHEN status = 'paid_retention' AND retention_status = 'held' THEN retention_amount ELSE 0 END), 0) AS total_retention_locked,
         COALESCE(SUM(CASE WHEN status != 'void' AND strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now') THEN total ELSE 0 END), 0) AS month_billing
-        FROM documents WHERE org_id = ? AND kind = 'invoice' ''', [org_id])
-
-    # Amounts in different currencies must never be added together: report each currency on its own.
-    by_currency = await db.query('''SELECT currency,
+        FROM documents WHERE org_id = ? AND kind = 'invoice' ''',
+            [org_id],
+        ),
+        (
+            '''SELECT currency,
         COALESCE(SUM(total_minor), 0) AS total_invoiced_minor, COALESCE(SUM(balance_due_minor), 0) AS total_outstanding_minor
-        FROM documents WHERE org_id = ? AND kind = 'invoice' AND status NOT IN ('draft', 'void') GROUP BY currency ORDER BY currency''', [org_id])
-
-    recent_documents = await db.query(
+        FROM documents WHERE org_id = ? AND kind = 'invoice' AND status NOT IN ('draft', 'void') GROUP BY currency ORDER BY currency''',
+            [org_id],
+        ),
+        (
             "SELECT * FROM documents WHERE org_id = ? ORDER BY created_at DESC, id DESC LIMIT 5",
             [org_id],
-    )
+        ),
+    ])
+
+    counts = batch_results[0][0] if batch_results[0] else None
+    retentions = batch_results[1]
+    total_expenses = batch_results[2][0] if batch_results[2] else None
+    profit_rows = batch_results[3]
+    profitability = [
+        {**row, "currency": currency, "profit_minor": row["revenue_minor"] - row["cost_minor"],
+         "contract_value": from_minor(row["contract_value_minor"], exponent), "revenue": from_minor(row["revenue_minor"], exponent),
+         "cost": from_minor(row["cost_minor"], exponent), "profit": from_minor(row["revenue_minor"] - row["cost_minor"], exponent)}
+        for row in profit_rows]
+    doc_aggregates = batch_results[4][0] if batch_results[4] else None
+    by_currency = batch_results[5]
+    recent_documents = batch_results[6]
 
     return {
         "stats": counts or {"employees": 0, "quotes": 0, "invoices": 0},
diff --git a/backend/app/main.py b/backend/app/main.py
index abda9b88..0ac8a492 100644
--- a/backend/app/main.py
+++ b/backend/app/main.py
@@ -79,7 +79,14 @@ app = FastAPI(title="Rook API", version="1.0.0", openapi_url="/api/v1/openapi.js
               generate_unique_id_function=lambda route: route.name)
 app.router.route_class = IdempotentRoute   # must be set before any route is declared
 
-origins = get_settings().cors_origin_list
+DEFAULT_ALLOWED_ORIGINS = {
+    "https://nikithtechservice.com",
+    "https://www.nikithtechservice.com",
+    "https://rook-web.pages.dev",
+}
+
+configured_origins = set(get_settings().cors_origin_list)
+origins = list(configured_origins | DEFAULT_ALLOWED_ORIGINS)
 if not origins or "*" in get_settings().cors_origins or get_settings().environment == "development":
     origins = ["*"]
 
@@ -87,6 +94,7 @@ app.add_middleware(AxiomLoggingMiddleware)
 app.add_middleware(
     CORSMiddleware,
     allow_origins=origins,
+    allow_origin_regex=r"^https?://([a-zA-Z0-9-]+\.)*(nikithtechservice\.com|pages\.dev)(:\d+)?$",
     allow_credentials=True if "*" not in origins else False,
     allow_methods=["*"],
     allow_headers=["*"],
diff --git a/backend/app/settings.py b/backend/app/settings.py
index 092c4ff5..07410a30 100644
--- a/backend/app/settings.py
+++ b/backend/app/settings.py
@@ -46,7 +46,13 @@ class Settings(BaseSettings):
     jwt_algorithm: str = "HS256"
     access_token_minutes: int = 15
     refresh_token_days: int = 30
-    cors_origins: str = "http://localhost:3000,http://localhost:8080"
+    cors_origins: str = (
+        "https://nikithtechservice.com,"
+        "https://www.nikithtechservice.com,"
+        "https://rook-web.pages.dev,"
+        "http://localhost:3000,"
+        "http://localhost:8080"
+    )
     firebase_project_id: str = ""
     max_attachment_bytes: int = 5 * 1024 * 1024
     axiom_token: str = ""
diff --git a/lib/screens/home_shell.dart b/lib/screens/home_shell.dart
index 251f2c2b..18310c61 100644
--- a/lib/screens/home_shell.dart
+++ b/lib/screens/home_shell.dart
@@ -123,10 +123,16 @@ class _HomeShellState extends State<HomeShell> {
       }).toList();
 
   int? _lastOrgId;
+  final Set<String> _loadedModuleIds = {'dashboard'};
 
   @override
   void initState() {
     super.initState();
+    if (_index < _items.length) {
+      _loadedModuleIds.add(_items[_index].moduleId);
+    } else {
+      _loadedModuleIds.add('dashboard');
+    }
     _lastOrgId = Session.orgId;
     auth.addListener(_onAuthChanged);
     modulesNotifier.addListener(_loadModules);
@@ -143,6 +149,8 @@ class _HomeShellState extends State<HomeShell> {
   void _onAuthChanged() {
     if (_lastOrgId != Session.orgId) {
       _lastOrgId = Session.orgId;
+      _loadedModuleIds.clear();
+      _loadedModuleIds.add('dashboard');
       _loadModules();
       if (mounted) setState(() {});
     }
@@ -156,6 +164,9 @@ class _HomeShellState extends State<HomeShell> {
         _enabledModuleIds = modules;
         _items = _filterItems(modules);
         if (_index >= _items.length) _index = 0;
+        if (_index < _items.length) {
+          _loadedModuleIds.add(_items[_index].moduleId);
+        }
       });
     } catch (_) {
       // Keep the optimistic "everything enabled" default on failure -- a
@@ -171,7 +182,12 @@ class _HomeShellState extends State<HomeShell> {
   /// modules count as "primary".
   static const _mobilePrimaryIds = ['dashboard', 'invoices', 'clients', 'projects'];
 
-  void _select(int i) => setState(() => _index = i);
+  void _select(int i) {
+    if (i >= 0 && i < _items.length) {
+      _loadedModuleIds.add(_items[i].moduleId);
+    }
+    setState(() => _index = i);
+  }
 
   /// Navigate by module id instead of a raw index -- safe against the nav
   /// list being filtered by entitlements, unlike a hardcoded position.
@@ -271,7 +287,12 @@ class _HomeShellState extends State<HomeShell> {
                 key: ValueKey(Session.orgId),
                 child: IndexedStack(
                   index: index,
-                  children: [for (final item in items) _buildScreen(item)],
+                  children: [
+                    for (final item in items)
+                      _loadedModuleIds.contains(item.moduleId)
+                          ? _buildScreen(item)
+                          : const SizedBox.shrink(),
+                  ],
                 ),
               ),
             ),
@@ -301,7 +322,12 @@ class _HomeShellState extends State<HomeShell> {
         key: ValueKey(Session.orgId),
         child: IndexedStack(
           index: index,
-          children: [for (final item in items) _buildScreen(item)],
+          children: [
+            for (final item in items)
+              _loadedModuleIds.contains(item.moduleId)
+                  ? _buildScreen(item)
+                  : const SizedBox.shrink(),
+          ],
         ),
       ),
       bottomNavigationBar: _MobileBottomBar(
```

Migration backend/lib tree comparison exit0 (0 identical).

Observed behavior drift: main context adds30s user/membership caches except test environment; dashboard batches unchanged-result queries; CORS adds fixed origins and pages.dev/domain regex; Flutter shell lazily mounts visited modules. These are source observations, not runtime/security certification. No financial/payroll/letter API route/schema changes observed in this scoped diff. Task10 must recheck the then-current shared main SHA and any later changes, explicitly pin tested backend/source, keep live revoked-permission/tenant and CORS acceptance pending. Benchmarks against branch Flutter must say pinned audited source, not claim measurement of latest deployed/main Flutter.
