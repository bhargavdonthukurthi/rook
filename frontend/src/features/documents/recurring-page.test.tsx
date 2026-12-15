import { beforeAll, afterAll, afterEach, describe, test, expect } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { http, HttpResponse } from "msw";
import userEvent from "@testing-library/user-event";
import { base, server, memoryStorage, identity } from "../../test/identity-fixtures";
import { coreOrg, coreClient, coreProject } from "../../test/core-fixtures";
import { SessionStore } from "../../auth/session";
import { AuthProvider } from "../../auth/provider";
import { ToastProvider } from "../../design-system";
import { WorkspaceContext, type Workspace } from "../../app/workspace-context";
import type { Organization, Role } from "../../api/contracts";
import RecurringInvoicesPage from "./recurring-page";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => server.close());

async function setup(role: Role = "owner", modules = ["invoices", "clients"]) {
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
      HttpResponse.json({ ...coreOrg, id: Number(params.id) }),
    ),
    http.get(`${base}/organizations/:id/modules`, () =>
      HttpResponse.json(modules),
    ),
    http.get(`${base}/organizations/:id/clients`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/:id/recurring-invoices`, () =>
      HttpResponse.json({
        data: [
          {
            id: 4,
            org_id: 21,
            client_id: 2,
            client_name: "Acme LLC",
            title: "Monthly Support Retainer",
            frequency: "monthly",
            next_run_date: "2026-12-15",
            due_days: 15,
            active: true,
            lines_json: [
              { description: "Retainer", quantity: 1, unit_price_minor: 150000 },
            ],
          },
        ],
      }),
    ),
  );

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage: memoryStorage(),
    queryClient,
    google: async () => null,
  });
  await store.login("owner", "pass");
  await store.refreshOrgs(21);
  const context = store.capture(21);
  const workspaceValue: Workspace = {
    context,
    organization: { ...coreOrg, currency: "AED" } as unknown as Organization,
    role,
    modules,
  };

  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AuthProvider store={store} bootstrap={false}>
          <WorkspaceContext.Provider value={workspaceValue}>
            <MemoryRouter initialEntries={["/org/21/invoices/recurring"]}>
              <RecurringInvoicesPage />
            </MemoryRouter>
          </WorkspaceContext.Provider>
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe("RecurringInvoicesPage ListPage migration", () => {
  test("renders ListPage + ListHeader + single DataTable search bar for editor roles", async () => {
    await setup("owner");
    expect(await screen.findByText("Monthly Support Retainer")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Recurring Invoices & Retainers" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /New schedule/i })).toBeInTheDocument();
    expect(screen.getAllByRole("searchbox")).toHaveLength(1);
  });

  test("hides mutation actions for viewer role", async () => {
    await setup("viewer");
    expect(await screen.findByText("Monthly Support Retainer")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /New schedule/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Create draft/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Delete Monthly Support Retainer/i })).not.toBeInTheDocument();
  });
});


test("saves a recurring schedule with the selected client and project", async () => {
  let saved: Record<string, unknown> | undefined;
  server.use(
    http.get(`${base}/organizations/:id/clients/search`, () => HttpResponse.json({ data: [coreClient], total: 1, limit: 50, offset: 0 })),
    http.get(`${base}/organizations/:id/projects/search`, () => HttpResponse.json({ data: [coreProject], total: 1, limit: 50, offset: 0 })),
    http.post(`${base}/organizations/:id/recurring-invoices`, async ({ request }) => { saved = await request.json() as Record<string, unknown>; return HttpResponse.json({ data: [] }); }),
  );
  const user = userEvent.setup();
  await setup("owner", ["invoices", "clients", "projects"]);
  await user.click(await screen.findByRole("button", { name: /New schedule/i }));
  const dialog = screen.getByRole("dialog");
  await user.click(within(dialog).getByRole("combobox", { name: "Client" }));
  await user.click(await screen.findByRole("option", { name: "Legal Client" }));
  await user.click(within(dialog).getByRole("combobox", { name: "Project (optional)" }));
  await user.click(await screen.findByRole("option", { name: "Site" }));
  await user.type(within(dialog).getByLabelText(/^Schedule title/), "Maintenance");
  await user.type(within(dialog).getByLabelText(/^Unit price/), "100");
  await user.click(within(dialog).getByRole("button", { name: "Save schedule" }));
  await waitFor(() => expect(saved).toMatchObject({ client_id: 4, project_id: 5, title: "Maintenance" }));
});
