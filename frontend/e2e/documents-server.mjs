// Test-only HTTP fixtures for the real built document UI; never imported by production.
import { createServer } from "node:http";
import { Buffer } from "node:buffer";
import { URL } from "node:url";
const { Request, Headers, Response, structuredClone } = globalThis;
import { getResponse, http, HttpResponse } from "msw";
import { recordSearchFixture } from "./record-search-fixture.mjs";
const origin = "http://127.0.0.1:4183",
  base = `${origin}/api/v1`;
const tokens = {
  access_token: "fixture-docs",
  refresh_token: undefined,
  session_id: "fixture-session",
  token_type: "bearer",
  expires_in: 900,
};
export let role = "owner",
  next = 10,
  pdfAttempts = 0,
  writes = 0,
  statuses = 0;
const identity = () => ({
  user: {
    id: 7,
    username: role,
    display_name: "Fixture User",
    email: null,
    is_super_admin: 0,
  },
  organizations: [
    { id: 21, name: "Alpha", slug: "alpha", role },
    { id: 22, name: "Beta", slug: "beta", role: "viewer" },
  ],
});
const org = (id) => ({
  id,
  name: id === 21 ? "Alpha" : "Beta",
  slug: id === 21 ? "alpha" : "beta",
  currency: "KWD",
  business_type: "agency",
  plan_id: "trial",
  brand_color: "12467F",
  name_arabic: "ألفا",
  default_due_days: 15,
  default_pdf_template: "modern",
  logo_url: id === 21 ? "https://assets.fixture/logo.gif" : "",
  meta_json: { default_retention_percent: 5 },
});
export const records = new Map([
  [
    8,
    {
      id: 8,
      org_id: 21,
      client_id: 4,
      kind: "invoice",
      status: "draft",
      reference: "INV8",
      recipient: "Legal Client",
      issue_date: "2026-10-10",
      due_date: "2026-10-25",
      currency: "KWD",
      items_json: JSON.stringify([
        {
          description: "Work",
          quantity: 2,
          unitPrice: 3.123,
          type: "standard",
        },
      ]),
      total_minor: 6246,
      balance_due_minor: 6246,
      meta_json: { unknown: "keep" },
      updated_at: "v1",
    },
  ],
  [
    9,
    {
      id: 9,
      org_id: 21,
      kind: "quote",
      storage_key: "fixture-denied",
      status: "rejected",
      reference: "Q9",
      recipient: "Quote Client",
      issue_date: "2026-10-10",
      currency: "JPY",
      items_json: "[]",
      total_minor: 7,
      balance_due_minor: 7,
      meta_json: { currency: "KWD" },
      updated_at: "v1",
    },
  ],
]);
let payments = [];
const originals = structuredClone(records);
const denied = () => HttpResponse.json({ detail: "Denied" }, { status: 403 });
export const handlers = [
  http.get(`${origin}/health`, () => HttpResponse.json({ ok: true })),
  http.get(`${origin}/testing/counts`, () =>
    HttpResponse.json({
      writes,
      statuses,
      pdfAttempts,
      records: [...records.values()],
    }),
  ),
  http.post(`${base}/auth/login`, async ({ request }) => {
    records.clear();
    for (const [id, row] of structuredClone(originals)) records.set(id, row);
    next = 10;
    pdfAttempts = 0;
    writes = 0;
    statuses = 0;
    payments = [];
    const email = (await request.json()).email;
    role = ["member", "viewer"].includes(email) ? email : "owner";
    return HttpResponse.json(
      { ...identity(), tokens },
      {
        headers: {
          "Set-Cookie":
            "solohq_refresh=fixture-session.fixture-secret; Path=/api/v1/auth; HttpOnly; SameSite=Lax",
        },
      },
    );
  }),
  http.get(`${base}/auth/me`, () => HttpResponse.json(identity())),
  http.post(`${base}/auth/refresh`, ({ request }) => {
    const cookie = request.headers.get("cookie") ?? "";
    if (!cookie.includes("solohq_refresh=fixture-session.fixture-secret")) {
      return HttpResponse.json({ detail: "Invalid refresh token" }, { status: 401 });
    }
    return HttpResponse.json({ tokens });
  }),
  http.get(`${base}/organizations/:id/modules`, ({ params }) =>
    HttpResponse.json(
      Number(params.id) === 21
        ? ["clients", "projects", "invoices", "quotes", "payments"]
        : ["clients"],
    ),
  ),
  http.get(`${base}/organizations/:id`, ({ params }) =>
    HttpResponse.json(org(Number(params.id))),
  ),
  http.get(`${base}/organizations/:id/clients/search`, ({ request }) => HttpResponse.json(recordSearchFixture(request, [{ id: 4, name: "Legal Client", email: "client@example.test", address: "Address", status: "Active", meta_json: { display_name: "Short Client", salutation: "The Manager" } }]))),
  http.get(`${base}/organizations/:id/projects/search`, ({ request }) => HttpResponse.json(recordSearchFixture(request, []))),
  http.get(`${base}/organizations/:id/clients`, () =>
    HttpResponse.json([
      {
        id: 4,
        name: "Legal Client",
        email: "client@example.test",
        address: "Address",
        status: "Active",
        meta_json: { display_name: "Short Client", salutation: "The Manager" },
      },
    ]),
  ),
  http.get(`${base}/organizations/:id/projects`, () => HttpResponse.json([])),
  http.get(`${base}/organizations/:id/tax-rates`, () =>
    HttpResponse.json([{ id: 1, name: "VAT", percent: 5, is_default: 1 }]),
  ),
  http.get(`${base}/organizations/:id/document-templates`, () =>
    HttpResponse.json({ data: [] }),
  ),
  http.get(`${base}/organizations/:id/documents`, ({ request, params }) =>
    HttpResponse.json(
      [...records.values()].filter(
        (r) =>
          r.org_id === Number(params.id) &&
          r.kind === new URL(request.url).searchParams.get("kind"),
      ),
    ),
  ),
  http.get(
    `${base}/organizations/:id/documents/:doc/transitions`,
    ({ params }) => {
      const r = records.get(Number(params.doc));
      return HttpResponse.json({
        kind: r.kind,
        status: r.status,
        money_locked:
          r.kind === "invoice" &&
          !["draft", "open", "pending_approval"].includes(r.status),
        can_record_payment:
          r.kind === "invoice" &&
          ["approved", "overdue", "partially_paid", "paid_retention"].includes(
            r.status,
          ),
        allowed:
          role === "member"
            ? ["draft", "open", "pending_approval"].filter(
                (s) => s !== r.status,
              )
            : r.status === "rejected"
              ? ["draft"]
              : ["draft", "open", "pending_approval"].includes(r.status)
                ? ["draft", "open", "pending_approval", "approved"].filter(
                    (s) => s !== r.status,
                  )
                : r.status === "approved"
                  ? ["overdue", "void"]
                  : [],
      });
    },
  ),
  http.get(`${base}/organizations/:id/documents/:doc`, ({ params }) =>
    HttpResponse.json(records.get(Number(params.doc))),
  ),
  http.post(
    `${base}/organizations/:id/documents`,
    async ({ request, params }) =>
      save(await request.json(), Number(params.id), next++),
  ),
  http.put(
    `${base}/organizations/:id/documents/:doc`,
    async ({ request, params }) =>
      save(await request.json(), Number(params.id), Number(params.doc)),
  ),
  http.patch(
    `${base}/organizations/:id/documents/:doc/status`,
    async ({ request, params }) => {
      if (role === "member") return denied();
      statuses++;
      const r = records.get(Number(params.doc));
      r.status = (await request.json()).status;
      r.updated_at = `v${++writes}`;
      return HttpResponse.json(r);
    },
  ),
  http.get(`${base}/organizations/:id/documents/:doc/pdf`, () => denied()),
  http.post(
    `${base}/organizations/:id/documents/:doc/pdf`,
    async ({ request, params }) => {
      pdfAttempts++;
      const blob = (await request.formData()).get("file");
      if (!blob || blob.type !== "application/pdf")
        return HttpResponse.json({ detail: "PDF required" }, { status: 422 });
      if (pdfAttempts === 1)
        return HttpResponse.json({ detail: "Storage failed" }, { status: 503 });
      const r = records.get(Number(params.doc));
      r.storage_key = "fixture-doc-pdf";
      return HttpResponse.json(r);
    },
  ),
  http.get(`${base}/organizations/:id/invoices/:doc/payments`, () =>
    HttpResponse.json(payments),
  ),
  http.get(`${base}/organizations/:id/payments`, () =>
    HttpResponse.json(
      payments.map((p) => ({
        ...p,
        currency: "KWD",
        invoice_ref: "INV8",
        client_name: "Legal Client",
      })),
    ),
  ),
  http.post(
    `${base}/organizations/:id/invoices/:doc/payments`,
    async ({ request, params }) => {
      const p = await request.json(),
        r = records.get(Number(params.doc));
      const minor = Math.round(p.amount * 1000);
      if (minor > r.balance_due_minor)
        return HttpResponse.json({ detail: "Too much" }, { status: 422 });
      const payment = {
        id: 1,
        org_id: Number(params.id),
        invoice_id: r.id,
        ...p,
        amount_minor: minor,
      };
      payments = [payment];
      r.balance_due_minor -= minor;
      r.status = r.balance_due_minor ? "partially_paid" : "paid";
      return HttpResponse.json(payment);
    },
  ),
  http.delete(`${base}/organizations/:id/payments/:payment`, () => {
    if (role === "member") return denied();
    for (const p of payments) {
      const r = records.get(p.invoice_id);
      r.balance_due_minor += p.amount_minor;
      r.status = "approved";
    }
    payments = [];
    return new HttpResponse(null, { status: 204 });
  }),
];
export function save(p, orgId, id) {
  writes++;
  const previous = records.get(id);
  if (previous && p.expected_updated_at !== previous.updated_at)
    return HttpResponse.json({ detail: "Conflict" }, { status: 409 });
  if (
    role === "member" &&
    !["draft", "open", "pending_approval"].includes(p.status)
  )
    return denied();
  const raw = p.custom_table
    ? {
        isCustomTable: true,
        headers: p.custom_table.headers,
        rows: p.custom_table.rows,
        ...Object.fromEntries(
          Object.entries(p.custom_table)
            .filter(([k]) => !["headers", "rows"].includes(k))
            .map(([k, v]) => [
              k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()),
              v,
            ]),
        ),
        additionalTables: p.additional_tables?.map((t) =>
          Object.fromEntries(
            Object.entries(t).map(([k, v]) => [
              k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()),
              v,
            ]),
          ),
        ),
      }
    : p.items.map((i) => ({ ...i, unitPrice: i.unit_price }));
  const subtotal = p.custom_table
    ? 6000
    : p.items.reduce(
        (sum, i) =>
          sum +
          Math.round(
            (i.type === "descriptionOnly"
              ? 0
              : i.type === "flatFee"
                ? i.unit_price
                : i.quantity * i.unit_price) * 1000,
          ),
        0,
      );
  const r = {
    ...previous,
    ...p,
    id,
    org_id: orgId,
    reference: p.reference || `${p.kind === "quote" ? "Q" : "INV"}${id}`,
    items_json: JSON.stringify(raw),
    subtotal_minor: subtotal,
    total_minor: subtotal,
    balance_due_minor: subtotal,
    updated_at: `v${writes}`,
  };
  records.set(id, r);
  return HttpResponse.json(r);
}
createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "http://127.0.0.1:4176",
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Headers": "Authorization,Content-Type,Idempotency-Key,X-Requested-With",
      "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    });
    res.end();
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const request = new Request(new URL(req.url, origin), {
    method: req.method,
    headers: new Headers(req.headers),
    body: body.length ? body : undefined,
  });
  const response =
    (await getResponse(handlers, request)) ??
    new Response("Unhandled test request", { status: 500 });
  res.statusCode = response.status;
  for (const [k, v] of response.headers) res.setHeader(k, v);
  res.setHeader("Access-Control-Allow-Origin", "http://127.0.0.1:4176");
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(4183, "127.0.0.1");
