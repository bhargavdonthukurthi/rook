import { render, configure } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { SessionStore } from "../auth/session";
import { ToastProvider } from "../design-system";
import { AuthProvider } from "../auth/provider";
import { createAppRoutes } from "../app/router";
import { base, identity, memoryStorage, server } from "./identity-fixtures";
import type { Role } from "../api/contracts";
export const coreOrg = {
  id: 21,
  name: "Alpha",
  slug: "alpha",
  currency: "KWD",
  business_type: "agency",
  plan_id: "trial",
  logo_url: "logo-kept",
  signature_url: "signature-kept",
  quote_number_prefix: "Q-",
  invoice_number_prefix: "INV-",
  next_quote_number: 18,
  next_invoice_number: 9,
  default_due_days: 15,
  fiscal_year_start_month: 1,
  meta_json: { unknown: { keep: 1 }, standard_hours_per_day: 7 },
  brand_color: "12467F",
};
export const coreClient = {
  id: 4,
  name: "Legal Client",
  contact_name: "Contact",
  email: "client@example.test",
  phone: "123",
  address: "Address",
  industry: "Build",
  website: "",
  notes: "Notes",
  status: "Active",
  meta_json: {
    display_name: "Short Client",
    salutation: "The Manager",
    keep: 1,
  },
};
export const coreProject = {
  id: 5,
  org_id: 21,
  client_id: 4,
  name: "Site",
  tagline: "Scope",
  contract_value: 100,
  contract_value_minor: 100000,
  status: "Active",
  start_date: "2026-10-10",
  end_date: null,
  meta_json: { priority: "Medium", po_number: "PO", keep: 1 },
};
export const coreInvoice = {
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
  meta_json: {},
};
export const coreMilestone = {
  id: 7,
  project_id: 5,
  title: "Stage",
  billing_percentage: 25,
  amount: 24.999,
  amount_minor: 24999,
  status: "Pending",
  invoice_id: null,
  meta_json: { keep: 1 },
};
export const coreExpense = {
  id: 8,
  project_id: 5,
  type: "Labor",
  description: "Workers",
  amount: 3.123,
  amount_minor: 3123,
  date_logged: "2026-10-10",
  meta_json: { keep: 1 },
};
// Keep search fixtures in sync with each test's mutable list handler.
async function searchFixture(request: Request) {
  const url = new URL(request.url);
  const params = url.searchParams;
  const response = await fetch(`${url.origin}${url.pathname.replace(/\/search$/, "")}`);
  if (!response.ok) return new HttpResponse(null, { status: response.status });
  const rows = await response.json() as Array<{ id: number; name: string; status?: string; archived_at?: string | null; client_id?: number; email?: string; phone?: string; contact_name?: string; tagline?: string; meta_json?: { display_name?: string; walk_in?: boolean } }>;
  const q = (params.get("q") ?? "").toLowerCase();
  const id = params.get("id");
  const exactName = params.get("exact_name")?.trim().toLowerCase();
  const ids = params.get("ids")?.split(",");
  const status = params.get("status");
  const clientId = params.get("client_id");
  const filtered = rows.filter((row) => (params.get("exclude_walk_in") !== "true" || row.meta_json?.walk_in !== true) && (!exactName || [row.name, row.meta_json?.display_name].some((value) => value?.trim().toLowerCase() === exactName)) && (!id || String(row.id) === id) && (!ids || ids.includes(String(row.id))) && (!status || row.status === status) && (!clientId || String(row.client_id) === clientId) && (params.get("include_archived") === "true" || (!!row.archived_at === (params.get("archived") === "true"))) && (!q || [row.name, row.email, row.phone, row.contact_name, row.tagline, row.status, row.meta_json?.display_name].some((value) => value?.toLowerCase().includes(q))));
  const limit = Number(params.get("limit") || 25);
  const offset = Number(params.get("offset") || 0);
  return HttpResponse.json({ data: filtered.slice(offset, offset + limit), total: filtered.length, limit, offset });
}
configure({ asyncUtilTimeout: 10000 });
export async function coreSetup(
  path: string,
  role: Role = "owner",
  modules = ["clients", "projects", "invoices", "quotes"],
  organization: Record<string, unknown> = coreOrg,
) {
  server.use(
    http.get(`${base}/auth/me`, () =>
      HttpResponse.json({
        ...identity,
        organizations: identity.organizations.map((o) => ({
          ...o,
          role: o.id === 21 ? role : o.role,
        })),
      }),
    ),
    http.get(`${base}/organizations/:id`, ({ params }) =>
      HttpResponse.json({ ...organization, id: Number(params.id) }),
    ),
    http.get(`${base}/organizations/:id/modules`, () =>
      HttpResponse.json(modules),
    ),
    http.get(`${base}/organizations/:id/clients/search`, ({ request }) => searchFixture(request)),
    http.get(`${base}/organizations/:id/clients`, () =>
      HttpResponse.json([coreClient]),
    ),
    // One customer (the statement and the sale dialog read credit days and the display name from it).
    http.get(`${base}/organizations/:id/clients/:clientId/overview`, () =>
      HttpResponse.json({ client: coreClient, projects: [], documents: [] }),
    ),
    http.get(`${base}/organizations/:id/projects/search`, ({ request }) => searchFixture(request)),
    http.get(`${base}/organizations/:id/projects`, () =>
      HttpResponse.json([coreProject]),
    ),
    http.get(`${base}/organizations/:id/projects/5`, () =>
      HttpResponse.json(coreProject),
    ),
    http.get(`${base}/organizations/:id/projects/5/milestones`, () =>
      HttpResponse.json([coreMilestone]),
    ),
    http.get(`${base}/organizations/:id/projects/5/expenses`, () =>
      HttpResponse.json([coreExpense]),
    ),
    http.get(`${base}/organizations/:id/projects/5/documents`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:id/contracts/:contractId/trade-rates`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:id/projects/5/budget`, () =>
      HttpResponse.json({
        budget: {
          id: 1,
          org_id: 21,
          project_id: 5,
          currency: "AED",
          original_cost_minor: 0,
          revised_cost_minor: 0,
          notes: "",
        },
        lines: [],
        summary: {
          currency: "AED",
          labour_cost_minor: 0,
          site_cost_minor: 0,
          client_supplied_count: 0,
          approved_variation_delta_minor: 0,
          original_cost_minor: 0,
          revised_cost_minor: 0,
          has_budget: false,
        },
      }),
    ),
    http.get(`${base}/organizations/:id/documents`, ({ request }) =>
      HttpResponse.json(
        new URL(request.url).searchParams.get("kind") === "invoice"
          ? [coreInvoice]
          : [],
      ),
    ),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const storage = memoryStorage();
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage,
    queryClient,
    google: async () => null,
  });
  await store.login("owner", "pass");
  await store.refreshOrgs();
  const router = createMemoryRouter(createAppRoutes(), {
    initialEntries: [path],
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AuthProvider store={store} bootstrap={false}>
          <RouterProvider router={router} />
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), queryClient, store, storage, router };
}
