// Test-only fixture HTTP boundary for the payment applications e2e suite:
// real browser fetch -> fixture responses for the payment-application workflows.
import { createServer } from "node:http";
import { Buffer } from "node:buffer";
const { URL } = await import("node:url");

const API_PORT = Number(globalThis.process?.env?.PA_SERVER_PORT ?? 4193);
const WEB_PORT = 4180;
// Local review harnesses may serve the app on neighbouring loopback ports.
const isLoopback = (origin) =>
  /^https?:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin ?? "");
const ALLOWED_ORIGINS = new Set([`http://127.0.0.1:${WEB_PORT}`, "http://127.0.0.1:4181"]);
const ORIGIN = `http://127.0.0.1:${WEB_PORT}`;
const base = "/api/v1";

const tokens = {
  access_token: "browser-access",
  refresh_token: "browser-refresh",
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
  organizations: [{ id: 21, name: "Alpha Workspace", slug: "alpha", role: "owner" }],
};

const org = {
  id: 21,
  name: "Alpha Workspace",
  slug: "alpha",
  currency: "AED",
  business_type: "custom",
  plan_id: "trial",
  brand_color: "12467F",
  meta_json: {},
};

const lines = [
  {
    contract_item_id: 1,
    item_number: "1",
    description: "HVAC Ductwork",
    quantity: 10,
    unit_of_measure: "NOS",
    unit_price_minor: 100000,
    total_amount_minor: 1000000,
    previous_progress_percent: 40,
    current_progress_percent: 20,
    overall_progress_percent: 60,
    previous_amount_minor: 400000,
    current_amount_minor: 200000,
    cumulative_amount_minor: 600000,
  },
  {
    contract_item_id: 2,
    item_number: "2",
    description: "Chilled Water Piping",
    quantity: 50,
    unit_of_measure: "M",
    unit_price_minor: 20000,
    total_amount_minor: 1000000,
    previous_progress_percent: 10,
    current_progress_percent: 0,
    overall_progress_percent: 10,
    previous_amount_minor: 100000,
    current_amount_minor: 0,
    cumulative_amount_minor: 100000,
  },
];

const record = {
  id: 99,
  org_id: 21,
  project_id: 5,
  contract_id: 1,
  application_number: 3,
  reference: "APP-099",
  issue_date: "2026-11-01",
  subject: "Existing Subcontract Claim",
  attention: "Chief Engineer",
  client_name: "Legal Client",
  client_address: "123 Construction Blvd",
  project_name: "Site Alpha",
  retention_percent: 10,
  tax_percent: 5,
  contract_total_minor: 2000000,
  contract_total: 20000,
  previous_work_minor: 500000,
  previous_work: 5000,
  current_work_minor: 200000,
  current_work: 2000,
  cumulative_work_minor: 700000,
  cumulative_work: 7000,
  retention_amount_minor: 20000,
  retention_amount: 200,
  overall_current_minor: 180000,
  overall_current: 1800,
  tax_amount_minor: 9000,
  tax_amount: 90,
  total_amount_minor: 189000,
  total_amount: 1890,
  currency: "AED",
  status: "draft",
  storage_key: null,
  invoice_id: null,
  invoice_reference: null,
  lines,
  payment_terms: "Existing Terms",
  bank_details: "Existing Bank",
  created_at: "2026-11-01T10:00:00Z",
  updated_at: "2026-11-01T10:00:00Z",
};

const baseline = {
  contract_id: 1,
  project_id: 5,
  project_name: "Site Alpha",
  client_name: "Legal Client",
  client_address: "123 Construction Blvd",
  application_number: 4,
  reference: "APP-CTR-004",
  subject: "Electrical Subcontract Package Claim 4",
  attention: "The Manager",
  retention_percent: 10,
  tax_percent: 5,
  currency: "AED",
  lines: JSON.parse(JSON.stringify(lines)),
  payment_terms: "30 days net from baseline",
  bank_details: "Wire to Bank Alpha, Account 987654321",
};

const client = {
  id: 4,
  name: "Legal Client",
  contact_name: "Jane Contact",
  email: "jane@example.test",
  phone: "+971500000000",
  address: "123 Construction Blvd",
  industry: "Construction",
  website: "",
  notes: "",
  status: "Active",
  credit_days: 30,
  credit_limit_minor: null,
  meta_json: {},
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const project = {
  id: 5,
  org_id: 21,
  client_id: 4,
  name: "Site Alpha",
  tagline: "",
  contract_value: 50000,
  contract_value_minor: 5000000,
  status: "Active",
  start_date: "2026-01-01",
  end_date: null,
  meta_json: {},
};

const contract = {
  id: 1,
  org_id: 21,
  project_id: 5,
  client_id: 4,
  contract_number: "CTR-2026-001",
  title: "Electrical Subcontract Package",
  contract_type: "CLIENT",
  billing_model: "PROGRESS_SOV",
  currency: "AED",
  original_value_minor: 50000000,
  revised_value_minor: 50000000,
  approved_change_orders_minor: 0,
  retention_percent: 10,
  status: "ACTIVE",
  start_date: "2026-01-01",
  end_date: null,
  payment_terms: "30 days net",
  billing_frequency: "MONTHLY",
  notes: "",
  meta_json: {},
};

// Every clients fetch returns genuinely different data (a growing list), so a
// refetch-on-focus cannot be absorbed by TanStack structural sharing.
let clientsHits = 0;

async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

const routes = [
  ["GET", "/health", () => ({ status: 200, body: { status: "ok" } })],
  ["POST", `${base}/auth/login`, () => ({
    status: 200,
    headers: {
      "Set-Cookie":
        "solohq_refresh=browser-session.browser-secret; Path=/api/v1/auth; HttpOnly; SameSite=Lax",
    },
    body: { ...identity, tokens },
  })],
  ["POST", `${base}/auth/refresh`, (req) => {
    const cookie = req.headers.cookie ?? "";
    if (!cookie.includes("solohq_refresh=browser-session.browser-secret")) {
      return { status: 401, body: { detail: "Invalid refresh token" } };
    }
    return { status: 200, body: { tokens } };
  }],
  ["GET", `${base}/auth/me`, () => ({ status: 200, body: identity })],
  ["POST", `${base}/auth/logout`, () => ({
    status: 204,
    headers: {
      "Set-Cookie":
        "solohq_refresh=; Path=/api/v1/auth; HttpOnly; Max-Age=0; SameSite=Lax",
    },
    body: null,
  })],
  ["GET", `${base}/deleted-organizations`, () => ({ status: 200, body: [] })],
  ["GET", `${base}/organizations/21`, () => ({ status: 200, body: org })],
  [
    "GET",
    `${base}/organizations/21/modules`,
    () => ({ status: 200, body: ["team", "projects", "clients", "billing", "payment-applications", "doc_stamper", "letters"] }),
  ],
  [
    "GET",
    `${base}/organizations/21/clients`,
    () => ({
      status: 200,
      body: [
        client,
        {
          ...client,
          id: 100,
          name: `Late Client ${clientsHits}`,
          updated_at: `2026-11-02T00:00:${String(clientsHits++ % 60).padStart(2, "0")}Z`,
        },
      ],
    }),
  ],
  ["GET", `${base}/organizations/21/projects`, () => ({ status: 200, body: [project] })],
  ["GET", `${base}/organizations/21/contracts`, () => ({ status: 200, body: [contract] })],
  [
    "GET",
    `${base}/organizations/21/payment-applications`,
    () => ({ status: 200, body: [record] }),
  ],
  [
    "GET",
    `${base}/organizations/21/payment-applications/99`,
    () => ({ status: 200, body: record }),
  ],
  [
    "GET",
    `${base}/organizations/21/contracts/1/payment-applications/next-baseline`,
    () => ({ status: 200, body: baseline }),
  ],
  [
    "PUT",
    `${base}/organizations/21/payment-applications/99`,
    async (req) => ({
      status: 200,
      body: { ...record, ...(await readJson(req)), id: 99, org_id: 21 },
    }),
  ],
  [
    "POST",
    `${base}/organizations/21/payment-applications`,
    async (req) => ({
      status: 200,
      body: { ...record, ...(await readJson(req)), id: 100, org_id: 21 },
    }),
  ],
  [
    "POST",
    `${base}/organizations/21/payment-applications/99/status`,
    () => ({ status: 200, body: { ...record, status: "certified" } }),
  ],
];

const server = createServer(async (req, res) => {
  const reqOrigin = req.headers.origin;
  res.setHeader(
    "Access-Control-Allow-Origin",
    reqOrigin && (ALLOWED_ORIGINS.has(reqOrigin) || isLoopback(reqOrigin))
      ? reqOrigin
      : ORIGIN,
  );
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Access-Control-Allow-Headers", "Authorization,Content-Type,Idempotency-Key,X-Requested-With");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  const url = new URL(req.url, `http://127.0.0.1:${API_PORT}`);
  const route = routes.find(([m, p]) => m === req.method && p === url.pathname);
  if (!route) {
    // Unknown GETs get an empty object so dashboard probes fail softly without
    // blocking the payment-application flows under test.
    if (req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
      return;
    }
    res.writeHead(500, { "Content-Type": "text/plain" });
    res.end(`Unhandled test request: ${req.method} ${url.pathname}`);
    return;
  }
  const { status, body, headers } = await route[2](req);
  res.writeHead(status, { "Content-Type": "application/json", ...(headers ?? {}) });
  res.end(body === null ? undefined : JSON.stringify(body));
});
server.listen(API_PORT, "127.0.0.1", () =>
  console.log(`payment-applications fixture API on ${API_PORT}`),
);
