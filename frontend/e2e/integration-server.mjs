// Local fixture boundary only. Never imported by src or used by a production build.
import { URL } from "node:url";
import { Buffer } from "node:buffer";
import { createServer } from "node:http";
let organization = {
  id: 21,
  name: "Alpha Workspace",
  slug: "alpha",
  currency: "KWD",
  business_type: "agency",
  plan_id: "trial",
  brand_color: "12467F",
  meta_json: { keep: 1 },
};
const tokens = {
  access_token: "browser-access",
  refresh_token: "browser-refresh",
  session_id: "integration",
  token_type: "bearer",
  expires_in: 900,
};
const identity = {
  user: {
    id: 7,
    username: "owner",
    display_name: "Browser Owner",
    email: null,
    is_super_admin: 0,
  },
  organizations: [
    { id: 21, name: "Alpha Workspace", slug: "alpha", role: "owner" },
    { id: 22, name: "Beta Workspace", slug: "beta", role: "owner" },
  ],
};
const invoice = {
  id: 6,
  org_id: 21,
  kind: "invoice",
  reference: "INV-6",
  recipient: "Legal Client",
  status: "paid_retention",
  issue_date: "2026-10-10",
  created_at: "2026-10-10 10:00:00",
  currency: "KWD",
  total: 123.456,
  total_minor: 123456,
  balance_due: 12.345,
  balance_due_minor: 12345,
  retention_amount_minor: 10000,
  retention_amount: 10,
  retention_percent: 10,
  retention_status: "held",
  retention_release_date: "2026-10-01",
  meta_json: {},
};
const dashboard = {
  stats: { employees: 3, quotes: 2, invoices: 1 },
  total_expenses_minor: 1234,
  by_currency: [
    {
      currency: "KWD",
      total_invoiced_minor: 123456,
      total_outstanding_minor: 12345,
    },
  ],
  projects_profitability: [
    {
      id: 5,
      name: "Site",
      status: "Active",
      currency: "KWD",
      contract_value_minor: 500000,
      revenue_minor: 123456,
      cost_minor: 1234,
      profit_minor: 122222,
    },
  ],
  upcoming_retentions: [invoice],
  recent_documents: [invoice],
};
createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", req.headers.origin || "*");
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Authorization,Content-Type,Idempotency-Key,X-Requested-With",
  );
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  const path = new URL(req.url, "http://localhost").pathname;
  let value;
  if (path === "/health") value = { ok: true };
  else if (path.endsWith("/auth/login")) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const login = JSON.parse(Buffer.concat(chunks));
    res.setHeader(
      "Set-Cookie",
      "solohq_refresh=integration.secret; Path=/api/v1/auth; HttpOnly; SameSite=Lax",
    );
    value = {
      ...identity,
      organizations: identity.organizations.map((org) => ({
        ...org,
        role: login.email === "viewer" ? "viewer" : "owner",
      })),
      tokens,
    };
  } else if (path.endsWith("/auth/refresh")) {
    const cookie = req.headers.cookie ?? "";
    if (!cookie.includes("solohq_refresh=integration.secret")) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "Invalid refresh token" }));
      return;
    }
    value = { tokens };
  } else if (path.endsWith("/auth/logout")) {
    res.setHeader(
      "Set-Cookie",
      "solohq_refresh=; Path=/api/v1/auth; HttpOnly; Max-Age=0; SameSite=Lax",
    );
    res.writeHead(204);
    res.end();
    return;
  } else if (path.endsWith("/auth/me")) value = identity;
  else if (req.headers.authorization !== "Bearer browser-access") {
    res.writeHead(401);
    res.end();
    return;
  } else if (/^\/api\/v1\/organizations\/(21|22)$/.test(path)) {
    if (req.method === "PUT") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      organization = { ...organization, ...JSON.parse(Buffer.concat(chunks)) };
    }
    value = path.endsWith("/22")
      ? { ...organization, id: 22, name: "Beta Workspace" }
      : organization;
  } else if (path.endsWith("/modules"))
    value = path.includes("/22/")
      ? ["employees", "letters"]
      : [
          "dashboard",
          "projects",
          "clients",
          "quotes",
          "invoices",
          "payments",
          "employees",
          "letters",
          "doc_stamper",
        ];
  else if (path.endsWith("/notification-drafts"))
    value = [
      {
        id: 41,
        kind: "invoice_follow_up",
        title: "Review invoice follow-up",
        body: "Review this saved draft before contacting the client.",
        recipient: "client@example.test",
        channel: "email",
        status: "pending",
      },
    ];
  else if (path.endsWith("/dashboard")) value = dashboard;
  else if (path.endsWith("/documents")) value = [invoice];
  else if (path.endsWith("/document-templates")) value = { data: [] };
  else if (
    path.endsWith("/deleted-organizations") ||
    /\/(clients|projects|tax-rates|employees)$/.test(path)
  )
    value = [];
  else {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ detail: "Fixture route unavailable" }));
    return;
  }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(value));
}).listen(4182, "127.0.0.1");
