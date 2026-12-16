// Test-only fixture HTTP boundary: real browser fetch → MSW handler → response.
import { createServer } from "node:http";
const { Request, Headers, Response } = globalThis;
import { URL } from "node:url";
import { Buffer } from "node:buffer";
import { getResponse, http, HttpResponse } from "msw";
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
const handlers = [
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
      currency: "AED",
      business_type: "custom",
      plan_id: "trial",
      brand_color: "12467F",
      meta_json: "{}",
    }),
  ),
  http.get(`${base}/organizations/:id/modules`, () =>
    HttpResponse.json(["team", "projects", "employees"]),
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
