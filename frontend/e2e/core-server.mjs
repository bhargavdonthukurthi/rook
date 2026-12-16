// Test-only fixture HTTP boundary: real browser fetch → MSW handler → response.
import { createServer } from "node:http";
const { Request, Headers, Response } = globalThis;
import { URL } from "node:url";
import { Buffer } from "node:buffer";
import { getResponse, http, HttpResponse } from "msw";
import { recordSearchFixture } from "./record-search-fixture.mjs";
const base = "http://127.0.0.1:4181/api/v1";
const tokens = {
  access_token: "browser-access",
  session_id: "browser-session",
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
    { id: 22, name: "Beta Workspace", slug: "beta", role: "viewer" },
  ],
};
const storedLogo = new Map();
const client = {
  id: 4,
  name: "Legal Client",
  status: "Active",
  email: "client@example.test",
  meta_json: { display_name: "Short Client", keep: 1 },
};
const project = {
  id: 5,
  org_id: 21,
  client_id: 4,
  name: "Site",
  tagline: "Scope",
  contract_value: 100,
  contract_value_minor: 100000,
  status: "Active",
  start_date: "2026-10-10",
  meta_json: { keep: 1 },
};
const invoice = {
  id: 6,
  kind: "invoice",
  reference: "INV-6",
  project_id: 5,
  project: "Site",
  status: "paid_retention",
  issue_date: "2026-10-10",
  currency: "USD",
  total: 20,
  total_minor: 2000,
  balance_due: 2,
  balance_due_minor: 200,
  retention_amount: 2,
  retention_status: "held",
  meta_json: { currency: "KWD" },
};
const handlers = [
  http.post(
    `${base}/organizations/:id/branding/logo`,
    async ({ params, request }) => {
      if (request.headers.get("authorization") !== "Bearer browser-access")
        return new HttpResponse(null, { status: 401 });
      const file = (await request.formData()).get("file");
      if (!file || file.size === 0)
        return new HttpResponse(null, { status: 422 });
      storedLogo.set(params.id, "https://storage.test/current/logo.png");
      return HttpResponse.json({
        id: Number(params.id),
        name: "Alpha Workspace",
        slug: "alpha",
        currency: "KWD",
        business_type: "custom",
        plan_id: "trial",
        logo_url: storedLogo.get(params.id),
        meta_json: { keep: 1 },
      });
    },
  ),
  http.get(`${base}/organizations/:id/clients/search`, ({ request }) => HttpResponse.json(recordSearchFixture(request, [client]))),
  http.get(`${base}/organizations/:id/projects/search`, ({ request }) => HttpResponse.json(recordSearchFixture(request, [project]))),
  http.get(`${base}/organizations/:id/clients`, () =>
    HttpResponse.json([client]),
  ),
  http.put(`${base}/organizations/:id/clients/4`, async ({ request }) =>
    HttpResponse.json({ ...client, ...(await request.json()) }),
  ),
  http.get(`${base}/organizations/:id/projects`, () =>
    HttpResponse.json([project]),
  ),
  http.get(`${base}/organizations/:id/projects/5`, () =>
    HttpResponse.json(project),
  ),
  http.get(`${base}/organizations/:id/projects/5/milestones`, () =>
    HttpResponse.json([
      {
        id: 7,
        project_id: 5,
        title: "Stage",
        billing_percentage: 25,
        amount: 24.999,
        amount_minor: 24999,
        status: "Pending",
        meta_json: { keep: 1 },
      },
    ]),
  ),
  http.get(`${base}/organizations/:id/projects/5/expenses`, () =>
    HttpResponse.json([
      {
        id: 8,
        project_id: 5,
        type: "Labor",
        description: "Workers",
        amount: 3.123,
        amount_minor: 3123,
        date_logged: "2026-10-10",
        meta_json: { keep: 1 },
      },
    ]),
  ),
  http.get(`${base}/organizations/:id/documents`, ({ request }) =>
    HttpResponse.json(
      new URL(request.url).searchParams.get("kind") === "invoice"
        ? [
            invoice,
            {
              ...invoice,
              id: 9,
              currency: "JPY",
              total_minor: 7,
              balance_due_minor: 0,
              meta_json: { currency: "USD" },
            },
          ]
        : [],
    ),
  ),
  http.get(`${base}/organizations/:id/api-keys/scopes`, () =>
    HttpResponse.json([{ scope: "clients:read", description: "Read clients" }]),
  ),
  http.get(`${base}/organizations/:id/api-keys`, () => HttpResponse.json([])),
  http.post(`${base}/organizations/:id/api-keys`, () =>
    HttpResponse.json({
      id: 2,
      name: "Browser key",
      scopes: ["clients:read"],
      key_prefix: "rook_",
      key: "show-once-browser-secret",
    }),
  ),
  http.put(`${base}/organizations/:id`, async ({ params, request }) =>
    HttpResponse.json({
      id: Number(params.id),
      slug: "alpha",
      currency: "KWD",
      business_type: "custom",
      plan_id: "trial",
      ...(await request.json()),
    }),
  ),

  http.get("http://127.0.0.1:4181/health", () =>
    HttpResponse.json({ status: "ok" }),
  ),
  http.post(`${base}/auth/login`, () =>
    HttpResponse.json(
      { ...identity, tokens },
      {
        headers: {
          "Set-Cookie":
            "solohq_refresh=browser-session.browser-secret; Path=/api/v1/auth; HttpOnly; SameSite=Lax",
        },
      },
    ),
  ),
  http.post(`${base}/auth/refresh`, ({ request }) => {
    const cookie = request.headers.get("cookie") ?? "";
    if (!cookie.includes("solohq_refresh=browser-session.browser-secret")) {
      return HttpResponse.json({ detail: "Invalid refresh token" }, { status: 401 });
    }
    return HttpResponse.json({ ...identity, tokens });
  }),
  http.get(`${base}/auth/me`, () => HttpResponse.json(identity)),
  http.post(
    `${base}/auth/logout`,
    () =>
      new HttpResponse(null, {
        status: 204,
        headers: {
          "Set-Cookie":
            "solohq_refresh=; Path=/api/v1/auth; HttpOnly; Max-Age=0; SameSite=Lax",
        },
      }),
  ),
  http.get(`${base}/deleted-organizations`, () => HttpResponse.json([])),
  http.get(`${base}/organizations/:id`, ({ params }) =>
    HttpResponse.json({
      id: Number(params.id),
      name: params.id === "21" ? "Alpha Workspace" : "Beta Workspace",
      slug: params.id === "21" ? "alpha" : "beta",
      currency: "KWD",
      business_type: "custom",
      plan_id: "trial",
      logo_url: storedLogo.get(params.id) ?? "",
      brand_color: "12467F",
      meta_json: { keep: 1 },
    }),
  ),
  http.get(`${base}/organizations/:id/modules`, () =>
    HttpResponse.json(["team", "projects", "clients", "invoices"]),
  ),
  http.get(`${base}/organizations/:id/members`, () =>
    HttpResponse.json([
      {
        user_id: 7,
        username: "owner",
        display_name: "Browser Owner",
        email: null,
        role: "owner",
        joined_at: "2026-01-01T00:00:00Z",
      },
      {
        user_id: 8,
        username: "member",
        display_name: "Browser Member",
        email: "member@example.test",
        role: "member",
        joined_at: "2026-01-02T00:00:00Z",
      },
    ]),
  ),
];
const server = createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "http://127.0.0.1:4174",
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Headers":
        "Authorization,Content-Type,Idempotency-Key,X-Requested-With",
      "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
    });
    res.end();
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const request = new Request(new URL(req.url, "http://127.0.0.1:4181"), {
    method: req.method,
    headers: new Headers(req.headers),
    body: body.length ? body : undefined,
  });
  const response =
    (await getResponse(handlers, request)) ??
    new Response("Unhandled test request", { status: 500 });
  res.statusCode = response.status;
  for (const [name, value] of response.headers) res.setHeader(name, value);
  res.setHeader("Access-Control-Allow-Origin", "http://127.0.0.1:4174");
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.end(Buffer.from(await response.arrayBuffer()));
});
server.listen(4181, "127.0.0.1");
