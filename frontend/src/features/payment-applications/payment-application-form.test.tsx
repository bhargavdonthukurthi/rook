import { beforeAll, afterAll, afterEach, describe, test, expect, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { base, server, memoryStorage, identity } from "../../test/identity-fixtures";
import { coreOrg, coreClient, coreProject } from "../../test/core-fixtures";
import { SessionStore } from "../../auth/session";
import { AuthProvider } from "../../auth/provider";
import { ToastProvider } from "../../design-system";
import { WorkspaceContext, type Workspace } from "../../app/workspace-context";
import type { Organization, Role } from "../../api/contracts";
import { chooseOption } from "../../test/select";
import PaymentApplicationFormPage from "./payment-application-form-page";

vi.mock("../../api/render-branded", () => ({
  renderBrandedPdf: vi.fn(async () => new Blob(["pdf"], { type: "application/pdf" })),
  saveLocalPdf: vi.fn(async () => {}),
}));

vi.mock("../../api/render-document-pdf", () => ({
  renderDocumentPdf: vi.fn(async () => new Blob(["pdf"], { type: "application/pdf" })),
}));

const mockContract = {
  id: 1,
  org_id: 21,
  project_id: 5,
  client_id: 4,
  contract_number: "CTR-2026-001",
  title: "Electrical Subcontract Package",
  contract_type: "CLIENT",
  billing_model: "PROGRESS_SOV",
  currency: "USD",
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

const mockBaseline = {
  contract_id: 1,
  project_id: 5,
  project_name: "Site Alpha",
  client_name: "Legal Client",
  client_address: "123 Construction Blvd",
  application_number: 2,
  reference: "APP-CTR-002",
  subject: "Electrical Subcontract Package Claim 2",
  attention: "The Manager",
  retention_percent: 10,
  tax_percent: 5,
  currency: "USD",
  lines: [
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
  ],
  payment_terms: "30 days net from baseline",
  bank_details: "Wire to Bank Alpha, Account 987654321",
};

const mockExistingApp = {
  id: 99,
  org_id: 21,
  project_id: 5,
  contract_id: 1,
  application_number: 3,
  reference: "APP-099",
  issue_date: "2026-11-01",
  subject: "Existing Subcontract Claim",
  attention: "Chief Engineer",
  client_name: "Existing Client Corp",
  client_address: "789 Industry Road",
  project_name: "Existing Tower",
  retention_percent: 10,
  tax_percent: 5,
  contract_total_minor: 1000000,
  contract_total: 10000,
  previous_work_minor: 400000,
  previous_work: 4000,
  current_work_minor: 200000,
  current_work: 2000,
  cumulative_work_minor: 600000,
  cumulative_work: 6000,
  retention_amount_minor: 20000,
  retention_amount: 200,
  overall_current_minor: 180000,
  overall_current: 1800,
  tax_amount_minor: 9000,
  tax_amount: 90,
  total_amount_minor: 189000,
  total_amount: 1890,
  currency: "USD",
  status: "draft" as const,
  lines: mockBaseline.lines,
  payment_terms: "Existing Terms",
  bank_details: "Existing Bank",
  created_at: "2026-11-01T10:00:00Z",
  updated_at: "2026-11-01T10:00:00Z",
};

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

export async function renderWithProviders(
  ui: React.ReactElement,
  {
    initialEntries = ["/payment-applications/new"],
    role = "owner" as Role,
    organization = {
      ...coreOrg,
      currency: "USD",
      bank_details: "Org Default Wire: CityBank IBAN12345",
      default_payment_terms: "Org Default: 45 Days Net",
    } as unknown as Organization,
    application = mockExistingApp as Record<string, unknown>,
  } = {},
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
      HttpResponse.json(["invoices", "projects", "payment-applications"]),
    ),
    http.get(`${base}/organizations/:id/clients`, () =>
      HttpResponse.json([coreClient]),
    ),
    http.get(`${base}/organizations/:id/projects`, () =>
      HttpResponse.json([coreProject]),
    ),
    http.get(`${base}/organizations/:id/contracts`, () =>
      HttpResponse.json([mockContract]),
    ),
    http.get(
      `${base}/organizations/:id/contracts/1/payment-applications/next-baseline`,
      () => HttpResponse.json(mockBaseline),
    ),
    http.get(
      `${base}/organizations/:id/payment-applications/99`,
      () => HttpResponse.json(application),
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
  await store.refreshOrgs(21);
  const mockContext = store.capture(21);
  const workspaceValue: Workspace = {
    context: mockContext,
    organization,
    role,
    modules: ["invoices", "projects", "payment-applications"],
  };

  const user = userEvent.setup();
  const router = createMemoryRouter(
    [
      { path: "/payment-applications/new", element: ui },
      { path: "/payment-applications/:id/edit", element: ui },
      { path: "/payment-applications", element: <div>Payment Applications List</div> },
      { path: "/org/21/payment-applications", element: <div>Payment Applications List</div> },
      { path: "*", element: ui },
    ],
    { initialEntries },
  );

  const utils = render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AuthProvider store={store} bootstrap={false}>
          <WorkspaceContext.Provider value={workspaceValue}>
            <RouterProvider router={router} />
          </WorkspaceContext.Provider>
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );

  return { user, queryClient, store, router, ...utils };
}

describe("PaymentApplicationFormPage", () => {
  test("renders full-screen payment application editor with client and project inputs", async () => {
    await renderWithProviders(<PaymentApplicationFormPage />);
    expect(await screen.findByText("New Payment Application")).toBeInTheDocument();
    expect(screen.getByLabelText(/Application Reference/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Save as Draft/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Submit Claim/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Discard/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Preview PDF/i })).toBeInTheDocument();
  });

  test("loads organization default payment terms and inherits bank details like invoice", async () => {
    const { user } = await renderWithProviders(<PaymentApplicationFormPage />);
    expect(await screen.findByText("New Payment Application")).toBeInTheDocument();
    expect(screen.getByDisplayValue(/Org Default: 45 Days Net/i)).toBeInTheDocument();
    expect(
      screen.getByText(/Bank details \(Inherited from Organization Settings\)/i),
    ).toBeInTheDocument();

    await user.click(
      screen.getByText(/Bank details \(Inherited from Organization Settings\)/i),
    );
    expect(
      screen.getByText(/Using shared Organization Settings bank details automatically/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Org Default Wire: CityBank IBAN12345/i)).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /Override for this application/i }),
    );
    expect(
      screen.getByText(/Custom bank details for this payment application/i),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /Reset to shared bank details/i }),
    );
    expect(
      screen.getByText(/Using shared Organization Settings bank details automatically/i),
    ).toBeInTheDocument();
  });

  test("selecting client autofills contact info and renders client card", async () => {
    const { user } = await renderWithProviders(<PaymentApplicationFormPage />);
    expect(await screen.findByText("New Payment Application")).toBeInTheDocument();

    const clientSelect = screen.getByLabelText(/^Client$/i);
    await chooseOption(user, clientSelect, "Legal Client");

    // Client card should display client info
    expect(await screen.findByTestId("payment-apps-client-card")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Client Name/i)).toHaveValue("Legal Client");
    expect(screen.getByLabelText(/^Client Address/i)).toHaveValue("Address");
  });

  test("selecting contract fetches nextBaseline and updates form values and lines", async () => {
    const { user } = await renderWithProviders(<PaymentApplicationFormPage />);
    expect(await screen.findByText("New Payment Application")).toBeInTheDocument();

    const contractSelect = screen.getByLabelText(/Contract/i);
    await chooseOption(user, contractSelect, /Electrical Subcontract/i);

    // Wait for next baseline updates
    await waitFor(() => {
      expect(screen.getByDisplayValue("APP-CTR-002")).toBeInTheDocument();
    });

    expect(screen.getByDisplayValue("Site Alpha")).toBeInTheDocument();
    expect(screen.getByDisplayValue("HVAC Ductwork")).toBeInTheDocument();
    expect(screen.getByDisplayValue("30 days net from baseline")).toBeInTheDocument();
  });

  test("flags over-claims when lines exceed 100% and disables submit claim", async () => {
    const { user } = await renderWithProviders(<PaymentApplicationFormPage />);
    expect(await screen.findByText("New Payment Application")).toBeInTheDocument();

    const contractSelect = screen.getByLabelText(/Contract/i);
    await chooseOption(user, contractSelect, /Electrical Subcontract/i);

    await waitFor(() => {
      expect(screen.getByDisplayValue("APP-CTR-002")).toBeInTheDocument();
    });

    // The line has 40% prev work. Let's enter 70% current work (40 + 70 = 110%)
    const currPctInput = screen.getByLabelText(/Current work percent for line 1/i);
    await user.clear(currPctInput);
    await user.type(currPctInput, "70");

    // Over-claim alert should be visible
    expect(await screen.findByText(/One or more lines exceed 100% total progress/i)).toBeInTheDocument();

    // Submit Claim button should be disabled
    const submitBtn = screen.getByRole("button", { name: /Submit Claim/i });
    expect(submitBtn).toBeDisabled();
  });

  test("saves application as draft calling paymentApplicationsApi.create with status draft", async () => {
    let sentPayload: unknown = null;
    server.use(
      http.post(`${base}/organizations/:id/payment-applications`, async ({ request }) => {
        sentPayload = await request.json();
        return HttpResponse.json({
          ...mockExistingApp,
          id: 123,
          status: "draft",
        });
      }),
    );

    const { user } = await renderWithProviders(<PaymentApplicationFormPage />);
    expect(await screen.findByText("New Payment Application")).toBeInTheDocument();

    await chooseOption(user, screen.getByLabelText(/^Client$/i), "Legal Client");
    await chooseOption(user, screen.getByLabelText(/^Project$/i), "Site");

    const saveDraftBtn = screen.getByRole("button", { name: /Save as Draft/i });
    await user.click(saveDraftBtn);

    await waitFor(() => {
      expect(sentPayload).not.toBeNull();
    });

    const payload = sentPayload as Record<string, unknown>;
    expect(payload.status).toBe("draft");
    expect(payload.project_id).toBe(5);
    expect(payload.client_name).toBe("Legal Client");
    expect(payload.reference).toBeDefined();
    expect(await screen.findByText("Payment Applications List")).toBeInTheDocument();
  });

  test("submits application claim calling paymentApplicationsApi.create with status submitted", async () => {
    let sentPayload: unknown = null;
    server.use(
      http.post(`${base}/organizations/:id/payment-applications`, async ({ request }) => {
        sentPayload = await request.json();
        return HttpResponse.json({
          ...mockExistingApp,
          id: 124,
          status: "submitted",
        });
      }),
    );

    const { user } = await renderWithProviders(<PaymentApplicationFormPage />);
    expect(await screen.findByText("New Payment Application")).toBeInTheDocument();

    await chooseOption(user, screen.getByLabelText(/^Client$/i), "Legal Client");
    await chooseOption(user, screen.getByLabelText(/^Project$/i), "Site");

    const submitBtn = screen.getByRole("button", { name: /Submit Claim/i });
    await user.click(submitBtn);

    await waitFor(() => {
      expect(sentPayload).not.toBeNull();
    });

    const payload = sentPayload as Record<string, unknown>;
    expect(payload.status).toBe("submitted");
    expect(await screen.findByText("Payment Applications List")).toBeInTheDocument();
  });

  test("discard button navigates back to /payment-applications", async () => {
    const { user } = await renderWithProviders(<PaymentApplicationFormPage />);
    expect(await screen.findByText("New Payment Application")).toBeInTheDocument();

    const discardBtn = screen.getByRole("button", { name: /Discard/i });
    await user.click(discardBtn);

    expect(await screen.findByText("Payment Applications List")).toBeInTheDocument();
  });

  test("renders edit mode and saves via PUT endpoint", async () => {
    let putCalled = false;
    let putPayload: unknown = null;
    server.use(
      http.put(`${base}/organizations/:id/payment-applications/:appId`, async ({ request, params }) => {
        if (params.appId === "99") {
          putCalled = true;
          putPayload = await request.json();
          return HttpResponse.json({
            ...mockExistingApp,
            id: 99,
            subject: "Updated Claim Subject",
          });
        }
        return HttpResponse.json({ error: "Not found" }, { status: 404 });
      }),
    );

    const { user } = await renderWithProviders(<PaymentApplicationFormPage />, {
      initialEntries: ["/payment-applications/99/edit"],
    });

    expect(await screen.findByText("Edit Payment Application")).toBeInTheDocument();
    expect(await screen.findByDisplayValue("APP-099")).toBeInTheDocument();

    const saveDraftBtn = screen.getByRole("button", { name: /Save as Draft/i });
    await user.click(saveDraftBtn);

    await waitFor(() => {
      expect(putCalled).toBe(true);
    });
    expect((putPayload as Record<string, unknown>).status).toBe("draft");
    expect(await screen.findByText("Payment Applications List")).toBeInTheDocument();
  });

  test("automatically fetches and applies baseline when contractId is in query parameters", async () => {
    await renderWithProviders(<PaymentApplicationFormPage />, {
      initialEntries: ["/payment-applications/new?contractId=1"],
    });

    expect(await screen.findByText("New Payment Application")).toBeInTheDocument();
    expect(await screen.findByDisplayValue("APP-CTR-002")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Electrical Subcontract Package Claim 2")).toBeInTheDocument();
  });

  test("user edits survive a clients refetch after the baseline loaded", async () => {
    const { user, queryClient } = await renderWithProviders(
      <PaymentApplicationFormPage />,
      { initialEntries: ["/payment-applications/new?contractId=1"] },
    );
    expect(await screen.findByDisplayValue("APP-CTR-002")).toBeInTheDocument();

    // Type edits exactly like a user: clear the field, then type the new value.
    const referenceInput = screen.getByLabelText(/Application Reference/i);
    await user.clear(referenceInput);
    await user.type(referenceInput, "APP-MANUAL-9");
    const currPctInput = screen.getByLabelText(/Current work percent for line 1/i);
    await user.clear(currPctInput);
    await user.type(currPctInput, "55");

    // The clients list refetches with genuinely changed data (structural sharing
    // cannot absorb it). The baseline must not be re-applied.
    server.use(
      http.get(`${base}/organizations/:id/clients`, () =>
        HttpResponse.json([
          coreClient,
          {
            ...coreClient,
            id: 40,
            name: "Late Added Client",
            updated_at: "2026-11-02T00:00:00Z",
          },
        ]),
      ),
    );
    await act(async () => {
      await queryClient.invalidateQueries();
    });

    expect(screen.getByDisplayValue("APP-MANUAL-9")).toBeInTheDocument();
    expect(screen.getByLabelText(/Current work percent for line 1/i)).toHaveValue("55");
    expect(screen.getByDisplayValue("Site Alpha")).toBeInTheDocument();
  });

  test("certified applications are locked from editing", async () => {
    await renderWithProviders(<PaymentApplicationFormPage />, {
      initialEntries: ["/payment-applications/99/edit"],
      application: { ...mockExistingApp, status: "certified" },
    });

    expect(
      await screen.findByText(/can no longer be edited/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Save as Draft/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Submit Claim/i }),
    ).not.toBeInTheDocument();
    // The schedule-of-values grid renders read-only (no editable cells).
    expect(
      screen.queryByLabelText(/Current work percent for line 1/i),
    ).not.toBeInTheDocument();
  });
});
