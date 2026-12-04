import { beforeAll, afterAll, afterEach, describe, test, expect, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { base, server, memoryStorage, identity } from "../../test/identity-fixtures";
import { coreOrg } from "../../test/core-fixtures";
import { SessionStore } from "../../auth/session";
import { AuthProvider } from "../../auth/provider";
import { ToastProvider } from "../../design-system";
import { WorkspaceContext, type Workspace } from "../../app/workspace-context";
import type { Organization, Role } from "../../api/contracts";
import SuppliersPage from "./suppliers-page";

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
  test("manager confirms and deletes an unbilled supplier while billed supplier delete is disabled", async () => {
    const deleted: number[] = [];
    const { user } = await setup("owner", (id) => deleted.push(id));

    expect(await screen.findByText("Unbilled Vendor Co")).toBeInTheDocument();
    expect(screen.getByText("Billed Steel LLC")).toBeInTheDocument();

    // Billed supplier has disabled delete action.
    await user.click(screen.getByRole("button", { name: "Actions for Billed Steel LLC" }));
    const billedMenu = await screen.findByRole("menu");
    expect(within(billedMenu).getByRole("menuitem", { name: /Delete supplier/i })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.keyboard("{Escape}");

    // Unbilled supplier can be deleted after confirmation.
    await user.click(screen.getByRole("button", { name: "Actions for Unbilled Vendor Co" }));
    const unbilledMenu = await screen.findByRole("menu");
    await user.click(within(unbilledMenu).getByRole("menuitem", { name: /Delete supplier/i }));

    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Delete Unbilled Vendor Co?")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Confirm deletion" }));

    await waitFor(() => expect(deleted).toEqual([10]));
    await waitFor(() =>
      expect(screen.queryByText("Unbilled Vendor Co")).not.toBeInTheDocument(),
    );
  });

  test("member cannot access supplier delete row actions", async () => {
    await setup("member");
    expect(await screen.findByText("Unbilled Vendor Co")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Actions for Unbilled Vendor Co" }),
    ).not.toBeInTheDocument();
  });
});
