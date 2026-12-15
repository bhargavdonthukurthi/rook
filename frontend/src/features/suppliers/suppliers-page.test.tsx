import { beforeAll, afterAll, afterEach, describe, test, expect, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { base, server, memoryStorage, identity } from "../../test/identity-fixtures";
import { coreOrg, coreProject } from "../../test/core-fixtures";
import { SessionStore } from "../../auth/session";
import { AuthProvider } from "../../auth/provider";
import { ToastProvider } from "../../design-system";
import { WorkspaceContext, type Workspace } from "../../app/workspace-context";
import type { Organization, Role } from "../../api/contracts";
import SuppliersPage from "./suppliers-page";
import SupplierDetailPage from "./supplier-detail-page";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

async function setup(role: Role = "owner", onDelete?: (id: number) => void) {
  let deletedIds: number[] = [];
  const baseSuppliers = [
    {
      id: 10,
      org_id: 21,
      name: "Unbilled Vendor Co",
      contact_name: "Sam",
      email: "sam@vendor.test",
      phone: "+971500000010",
      address: "Dubai",
      tax_id: "TRN-10",
      payment_terms_days: 30,
      payable_minor: 0,
      bill_count: 0,
      status: "active",
    },
    {
      id: 11,
      org_id: 21,
      name: "Billed Steel LLC",
      contact_name: "Rami",
      email: "rami@steel.test",
      phone: "+971500000011",
      address: "Sharjah",
      tax_id: "TRN-11",
      payment_terms_days: 45,
      payable_minor: 50000,
      bill_count: 2,
      status: "active",
    },
  ];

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
      HttpResponse.json(["suppliers", "inventory", "price_book"]),
    ),
    http.get(`${base}/organizations/:id/suppliers`, () => {
      const visible = baseSuppliers.filter((s) => !deletedIds.includes(s.id));
      return HttpResponse.json({
        data: visible,
        count: visible.length,
        total_payable_minor: visible.reduce((sum, s) => sum + s.payable_minor, 0),
      });
    }),
    http.post(`${base}/organizations/:id/suppliers/:supplierId/archive`, ({ params }) => {
      const supplier = baseSuppliers.find((row) => row.id === Number(params.supplierId))!;
      const id = Number(params.supplierId);
      deletedIds = [...deletedIds, id];
      onDelete?.(id);
      return HttpResponse.json({ ...supplier, archived_at: "2026-10-02" });
    }),
    http.delete(`${base}/organizations/:id/suppliers/:supplierId`, ({ params }) => {
      const id = Number(params.supplierId);
      deletedIds = [...deletedIds, id];
      onDelete?.(id);
      return HttpResponse.json({ deleted: true });
    }),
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
    modules: ["suppliers", "inventory", "price_book"],
  };

  const user = userEvent.setup();
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AuthProvider store={store} bootstrap={false}>
          <WorkspaceContext.Provider value={workspaceValue}>
            <MemoryRouter initialEntries={["/org/21/suppliers"]}>
              <SuppliersPage />
            </MemoryRouter>
          </WorkspaceContext.Provider>
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );

  return { user };
}

describe("SuppliersPage delete parity", () => {
  test("manager confirms archive and billed suppliers remain protected", async () => {
    const deleted: number[] = [];
    const { user } = await setup("owner", (id) => deleted.push(id));

    expect(await screen.findByText("Unbilled Vendor Co")).toBeInTheDocument();
    expect(screen.getByText("Billed Steel LLC")).toBeInTheDocument();

    // Active records offer archive, and retain billed history.
    await user.click(screen.getByRole("button", { name: "Actions for Billed Steel LLC" }));
    const billedMenu = await screen.findByRole("menu");
    expect(within(billedMenu).getByRole("menuitem", { name: /Archive supplier/i })).toBeVisible();
    expect(within(billedMenu).queryByRole("menuitem", { name: /Delete supplier/i })).toBeNull();
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "Actions for Unbilled Vendor Co" }));
    const unbilledMenu = await screen.findByRole("menu");
    await user.click(within(unbilledMenu).getByRole("menuitem", { name: /Archive supplier/i }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Confirm archive" }));

    await waitFor(() => expect(deleted).toEqual([10]));
    await waitFor(() =>
      expect(screen.queryByText("Unbilled Vendor Co")).not.toBeInTheDocument(),
    );
  });

  test("member cannot access supplier archive actions", async () => {
    await setup("member");
    expect(await screen.findByText("Unbilled Vendor Co")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Actions for Unbilled Vendor Co" }),
    ).not.toBeInTheDocument();
  });

  test("renders ListPage layout with a single DataTable search bar and hides create action for viewer", async () => {
    await setup("viewer");
    expect(await screen.findByText("Unbilled Vendor Co")).toBeInTheDocument();
    expect(screen.getAllByRole("searchbox")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /New supplier/i })).not.toBeInTheDocument();
  });
});

describe("SupplierDetailPage RecordPage & sensitive masking", () => {
  async function setupDetail(role: Role = "owner", withProjects = false) {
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
        HttpResponse.json(["suppliers", "inventory", "price_book", ...(withProjects ? ["projects"] : [])]),
      ),
      http.get(`${base}/organizations/:id/items`, () =>
        HttpResponse.json({ data: [], total: 0, limit: 200, offset: 0 }),
      ),
      http.get(`${base}/organizations/:id/suppliers/11/attachments`, () =>
        HttpResponse.json([]),
      ),
      http.get(`${base}/organizations/:id/suppliers/11`, () =>
        HttpResponse.json({
          supplier: {
            id: 11,
            org_id: 21,
            name: "Billed Steel LLC",
            contact_name: "Rami",
            email: "rami@steel.test",
            phone: "+971500000011",
            address: "Sharjah",
            tax_id: "100234567800003",
            payment_terms_days: 45,
            notes: "Bank Name: Emirates NBD\nIBAN: AE120260001012345678901",
            status: "active",
          },
          entries: [
            {
              id: 70,
              org_id: 21,
              supplier_id: 11,
              entry_type: "BILL",
              direction: "CREDIT",
              amount_minor: 50000,
              currency: "AED",
              entry_date: "2026-11-01",
              reference_no: "BILL-001",
              note: "Steel bars",
            },
          ],
          summary: {
            total_billed_minor: 50000,
            total_paid_minor: 0,
            balance_minor: 50000,
          },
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
      modules: ["suppliers", "inventory", "price_book", ...(withProjects ? ["projects"] : [])],
    };

    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <AuthProvider store={store} bootstrap={false}>
            <WorkspaceContext.Provider value={workspaceValue}>
              <MemoryRouter initialEntries={["/org/21/suppliers/11"]}>
                <Routes>
                  <Route path="/org/:orgId/suppliers/:supplierId" element={<SupplierDetailPage />} />
                </Routes>
              </MemoryRouter>
            </WorkspaceContext.Provider>
          </AuthProvider>
        </ToastProvider>
      </QueryClientProvider>,
    );
    return { user };
  }

  test("masks Tax ID and bank details until owner reveals them on Details tab", async () => {
    const { user } = await setupDetail("owner");
    expect(await screen.findByRole("heading", { level: 1, name: "Billed Steel LLC" })).toBeInTheDocument();
    expect(screen.getByText("BILL-001")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Details" }));
    expect(screen.queryByText("100234567800003")).not.toBeInTheDocument();
    expect(screen.queryByText("AE120260001012345678901")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Reveal tax ID" }));
    expect(screen.getByText("100234567800003")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Reveal bank details" }));
    expect(screen.getByText("AE120260001012345678901")).toBeInTheDocument();
  });

  test("non-manager cannot reveal masked tax or bank details", async () => {
    const { user } = await setupDetail("member");
    expect(await screen.findByRole("heading", { level: 1, name: "Billed Steel LLC" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Details" }));
    expect(screen.queryByRole("button", { name: "Reveal tax ID" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reveal bank details" })).not.toBeInTheDocument();
    expect(screen.getAllByText(/Only owners and admins can reveal them/i)).toHaveLength(2);
  });

  test("searches projects while recording a purchase bill", async () => {
    let query = "";
    server.use(http.get(`${base}/organizations/:id/projects/search`, ({ request }) => {
      query = new URL(request.url).searchParams.get("q") ?? "";
      const data = coreProject.name.toLowerCase().includes(query.toLowerCase()) ? [coreProject] : [];
      return HttpResponse.json({ data, total: data.length, limit: 50, offset: 0 });
    }));
    const { user } = await setupDetail("owner", true);
    await user.click((await screen.findAllByRole("button", { name: "Record purchase bill" }))[0]!);
    const dialog = screen.getByRole("dialog", { name: "Record purchase bill" });
    const project = within(dialog).getByRole("combobox", { name: "Link to project (job costing, optional)" });
    await user.click(project);
    await user.type(project, "Site");
    await waitFor(() => expect(query).toBe("Site"));
    await user.click(await screen.findByRole("option", { name: "Site" }));
    expect(project).toHaveValue("Site");
  });

});
