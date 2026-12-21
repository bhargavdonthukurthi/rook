import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
export const base = "http://api.test/api/v1";
export const tokens = {
  access_token: "access-first",
  session_id: "session-first",
  token_type: "bearer",
  expires_in: 900,
};
export const rotated = {
  ...tokens,
  access_token: "access-second",
  session_id: "session-second",
};
export const identity = {
  user: {
    id: 7,
    username: "owner",
    display_name: "A User",
    email: null,
    is_super_admin: 0,
  },
  organizations: [
    { id: 21, slug: "alpha", name: "Alpha", role: "owner" },
    { id: 22, slug: "beta", name: "Beta", role: "viewer" },
  ],
};
export const server = setupServer(
  http.get(`${base}/organizations/:id/letters/drafts`, () => HttpResponse.json([])),
  http.post(`${base}/organizations/:id/letters/drafts`, () => HttpResponse.json({ id: 900, revision: 1 })),
  http.put(`${base}/organizations/:id/letters/drafts/:draftId`, async ({ request, params }) => {
    const body = await request.json() as { revision: number };
    return HttpResponse.json({ id: Number(params.draftId), revision: body.revision + 1 });
  }),
  http.post(`${base}/organizations/:id/letters/drafts/:draftId/complete`, async ({ request, params }) => {
    const body = await request.json() as { letter_id: number };
    return HttpResponse.json({ id: Number(params.draftId), letter_id: body.letter_id });
  }),
  // A organization with no saved document templates (the document form reads the list before it starts a new document).
  http.get(`${base}/organizations/:id/document-templates`, () =>
    HttpResponse.json({ data: [], total: 0, limit: 100, offset: 0 }),
  ),
  // A customer with no default template (the document form asks once a customer is picked).
  http.get(`${base}/organizations/:id/clients/:cid/template-defaults`, () =>
    HttpResponse.json({ defaults: { quote: null, invoice: null, letter: null } }),
  ),
  http.get(`${base}/organizations/:id/contracts`, () => HttpResponse.json([])),
  http.get(
    `${base}/organizations/:id/projects/:projectId/profitability`,
    ({ params }) =>
      HttpResponse.json({
        project_id: Number(params.projectId),
        currency: "KWD",
        revenue_minor: 0,
        cost_minor: 0,
        profit_minor: 0,
      }),
  ),
  http.get(`${base}/organizations/:id/projects/profitability-summary`, () =>
    HttpResponse.json({
      currency: "KWD",
      total_projects: 0,
      active_projects: 0,
      at_risk_projects_count: 0,
      over_budget_projects_count: 0,
      portfolio_contract_value_minor: 0,
      portfolio_revised_contract_value_minor: 0,
      portfolio_revenue_minor: 0,
      portfolio_cost_minor: 0,
      portfolio_profit_minor: 0,
      portfolio_cash_collected_minor: 0,
      portfolio_margin_percent: 0,
      portfolio_burn_rate_percent: 0,
      projects: [],
    }),
  ),
  http.post(`${base}/auth/login`, () =>
    HttpResponse.json({ ...identity, tokens }),
  ),
  http.post(`${base}/auth/refresh`, () =>
    HttpResponse.json({ tokens: rotated }),
  ),
  http.get(`${base}/auth/me`, () => HttpResponse.json(identity)),
  http.post(
    `${base}/auth/logout`,
    () => new HttpResponse(null, { status: 204 }),
  ),
  http.get(`${base}/organizations/:id/members`, () => HttpResponse.json([])),
  http.get(`${base}/organizations/:id/employees`, () => HttpResponse.json([])),
  http.get(
    `${base}/organizations/:id/employees/:empId/assignments`,
    () => HttpResponse.json([]),
  ),
  http.get(
    `${base}/organizations/:id/employees/:empId/documents`,
    () => HttpResponse.json([]),
  ),
  http.get(
    `${base}/organizations/:id/employees/:empId/attachments`,
    () => HttpResponse.json([]),
  ),
  http.get(
    `${base}/organizations/:id/employees/:empId/compensations`,
    () => HttpResponse.json([]),
  ),
  http.get(
    `${base}/organizations/:id/employees/:empId/financial-summary`,
    () =>
      HttpResponse.json({
        total_advances_minor: 0,
        total_loans_minor: 0,
        total_reimbursements_minor: 0,
        net_balance_minor: 0,
        currency: "AED",
      }),
  ),
  http.get(
    `${base}/organizations/:id/employees/:empId/ledger`,
    () => HttpResponse.json([]),
  ),
  http.get(
    `${base}/organizations/:id/employees/:empId/advances`,
    () => HttpResponse.json([]),
  ),
  http.get(
    `${base}/organizations/:id/employees/:empId/loans`,
    () => HttpResponse.json([]),
  ),
  http.get(
    `${base}/organizations/:id/employees/:empId/reimbursements`,
    () => HttpResponse.json([]),
  ),
  http.get(`${base}/organizations/:id/pay-groups`, () => HttpResponse.json([])),
  http.get(`${base}/deleted-organizations`, () => HttpResponse.json([])),
);

let activeServerListeners = 0;
const originalServerListen = server.listen.bind(server);
const originalServerClose = server.close.bind(server);

server.listen = ((options?: Parameters<typeof originalServerListen>[0]) => {
  activeServerListeners++;
  if (activeServerListeners === 1) {
    return originalServerListen({ onUnhandledFrame: "error", ...options });
  }
}) as typeof server.listen;

server.close = (() => {
  activeServerListeners--;
  if (activeServerListeners <= 0) {
    activeServerListeners = 0;
    return originalServerClose();
  }
}) as typeof server.close;
export function memoryStorage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
    removeItem: (key: string) => {
      entries.delete(key);
    },
    entries,
  };
}
export function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
