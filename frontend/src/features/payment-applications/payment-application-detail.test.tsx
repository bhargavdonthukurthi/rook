import { beforeAll, afterAll, afterEach, describe, test, expect, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { base, server, memoryStorage, identity } from "../../test/identity-fixtures";
import { coreOrg } from "../../test/core-fixtures";
import { SessionStore } from "../../auth/session";
import { AuthProvider } from "../../auth/provider";
import { ToastProvider } from "../../design-system";
import { WorkspaceContext, type Workspace } from "../../app/workspace-context";
import type { Organization, Role } from "../../api/contracts";
import type { PaymentApplicationRecord } from "../../domain/payment-application";
import PaymentApplicationDetailPage from "./payment-application-detail-page";

vi.mock("../../api/render-branded", () => ({
  renderBrandedPdf: vi.fn(async () => new Blob(["pdf"], { type: "application/pdf" })),
  saveLocalPdf: vi.fn(async () => {}),
}));

vi.mock("../../api/render-document-pdf", () => ({
  renderDocumentPdf: vi.fn(async () => new Blob(["pdf"], { type: "application/pdf" })),
}));

const mockApp: PaymentApplicationRecord = {
  id: 1,
  org_id: 21,
  project_id: 5,
  contract_id: 1,
  application_number: 1,
  reference: "APP-001",
  issue_date: "2026-10-15",
  subject: "Subcontract Payment App 1",
  attention: "The Project Manager",
  client_name: "Apex Properties",
  client_address: "123 Construction Blvd",
  project_name: "Tower Phase 1",
  retention_percent: 10,
  tax_percent: 5,
  contract_total_minor: 50000000,
  contract_total: 500000,
  previous_work_minor: 0,
  previous_work: 0,
  current_work_minor: 10000000,
  current_work: 100000,
  cumulative_work_minor: 10000000,
  cumulative_work: 100000,
  retention_amount_minor: 1000000,
  retention_amount: 10000,
  overall_current_minor: 9000000,
  overall_current: 90000,
  tax_amount_minor: 450000,
  tax_amount: 4500,
  total_amount_minor: 9450000,
  total_amount: 94500,
  currency: "USD",
  status: "submitted",
  lines: [
    {
      contract_item_id: 1,
      item_number: "1",
      description: "HVAC Ductwork",
      quantity: 10,
      unit_of_measure: "NOS",
      unit_price_minor: 5000000,
      total_amount_minor: 50000000,
      previous_progress_percent: 0,
      current_progress_percent: 20,
      overall_progress_percent: 20,
      previous_amount_minor: 0,
      current_amount_minor: 10000000,
      cumulative_amount_minor: 10000000,
    },
  ],
  payment_terms: "30 days net",
  bank_details: "Wire to Bank Alpha, Account 123456",
  created_at: "2026-10-15T10:00:00Z",
  updated_at: "2026-10-15T10:00:00Z",
};

const mockInvoicedApp = {
  ...mockApp,
  id: 2,
  application_number: 2,
  reference: "APP-002",
  status: "invoiced" as const,
};

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

export async function renderWithProviders(
  ui: React.ReactElement,
  {
    route = "/payment-applications/1",
    role = "owner" as Role,
    organization = {
      ...coreOrg,
      currency: "USD",
      invoice_number_prefix: "INV-",
      next_invoice_number: 101,
      default_due_days: 30,
    } as unknown as Organization,
    app = mockApp,
    onConvert,
    onStatusUpdate,
  }: {
    route?: string;
    role?: Role;
    organization?: Organization;
    app?: PaymentApplicationRecord;
    onConvert?: (body: Record<string, unknown>) => void;
    onStatusUpdate?: (status: string) => void;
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
    http.get(`${base}/organizations/:id/payment-applications/:appId`, ({ params }) => {
      const appId = Number(params.appId);
      if (appId === 2) {
        return HttpResponse.json(mockInvoicedApp);
      }
      return HttpResponse.json({ ...app, id: appId });
    }),
    http.post(`${base}/organizations/:id/payment-applications/:appId/status`, async ({ request, params }) => {
      const body = (await request.json()) as { status: string };
      onStatusUpdate?.(body.status);
      return HttpResponse.json({ ...app, id: Number(params.appId), status: body.status });
    }),
    http.post(
      `${base}/organizations/:id/payment-applications/:appId/convert-to-invoice`,
      async ({ request, params }) => {
        const body = (await request.json()) as Record<string, unknown>;
        onConvert?.(body);
        return HttpResponse.json({
          invoice: {
            id: 42,
            reference: (body.reference as string) || "INV-2026-001",
            kind: "invoice",
            total: 94500,
          },
          payment_application: {
            ...app,
            id: Number(params.appId),
            status: "invoiced",
          },
        });
      },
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
      { path: "/payment-applications/:id", element: ui },
      { path: "/payment-applications/:id/edit", element: <div data-testid="edit-claim-view">Edit Claim View</div> },
      { path: "/payment-applications", element: <div>Payment Applications List</div> },
      { path: "/org/:orgId/invoices/:invoiceId", element: <div data-testid="invoice-detail-view">Invoice Detail View</div> },
      { path: "/invoices/:invoiceId", element: <div data-testid="invoice-detail-view">Invoice Detail View</div> },
      { path: "*", element: ui },
    ],
    { initialEntries: [route] },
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

  return { ...utils, user, queryClient, store, router };
}

describe("PaymentApplicationDetailPage", () => {
  test("renders payment application detail view with Generate Tax Invoice button", async () => {
    await renderWithProviders(<PaymentApplicationDetailPage />, {
      route: "/payment-applications/1",
    });

    expect(await screen.findByRole("heading", { name: /PAYMENT APPLICATION/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Generate Tax Invoice/i })).toBeInTheDocument();
  });

  test("renders header, badges, actions toolbar, counterparty details, table, and summary card", async () => {
    await renderWithProviders(<PaymentApplicationDetailPage />, {
      route: "/payment-applications/1",
    });

    // Back link
    expect(await screen.findByRole("link", { name: /Payment Applications/i })).toBeInTheDocument();

    // Title and badges
    expect(await screen.findByRole("heading", { name: /PAYMENT APPLICATION #1/i })).toBeInTheDocument();
    expect(screen.getAllByText("APP-001").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Submitted").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("list", { name: /Payment application progress/i })).toBeInTheDocument();

    // Action buttons
    expect(screen.getByRole("link", { name: /Edit Claim/i }).getAttribute("href")).toMatch(
      /payment-applications\/1\/edit$/,
    );
    expect(screen.getByRole("button", { name: /Mark Certified/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Generate Tax Invoice/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Preview PDF/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Download PDF/i })).toBeInTheDocument();

    // Client & Project details
    expect(screen.getAllByText("Apex Properties").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Tower Phase 1").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("123 Construction Blvd")).toBeInTheDocument();
    expect(screen.getByText("Subcontract Payment App 1")).toBeInTheDocument();

    // Embedded table and summary card
    expect(screen.getByTestId("payment-application-table")).toBeInTheDocument();
    expect(screen.getByText("HVAC Ductwork")).toBeInTheDocument();
    const summaryCard = screen.getByTestId("payment-application-summary-card");
    expect(summaryCard).toBeInTheDocument();
    expect(summaryCard).toHaveTextContent(/Total Claim Due/i);
  });

  test("clicking Mark Certified transitions status to certified", async () => {
    let sentStatus = "";
    const { user } = await renderWithProviders(<PaymentApplicationDetailPage />, {
      route: "/payment-applications/1",
      onStatusUpdate: (st) => {
        sentStatus = st;
      },
    });

    const certButton = await screen.findByRole("button", { name: /Mark Certified/i });
    await user.click(certButton);

    await waitFor(() => {
      expect(sentStatus).toBe("certified");
    });
  });

  test("clicking Generate Tax Invoice opens ConvertInvoiceDialog and converts to tax invoice", async () => {
    let capturedPayload: Record<string, unknown> | null = null;
    const { user } = await renderWithProviders(<PaymentApplicationDetailPage />, {
      route: "/payment-applications/1",
      onConvert: (body) => {
        capturedPayload = body;
      },
    });

    const generateBtn = await screen.findByRole("button", { name: /Generate Tax Invoice/i });
    await user.click(generateBtn);

    // Verify dialog content
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText(/Invoice Reference/i)).toHaveValue("");
    expect(screen.getByLabelText(/Issue Date/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Due Date/i)).toBeInTheDocument();

    // Submit dialog form
    const submitBtn = screen.getByRole("button", { name: /Generate Invoice/i });
    await user.click(submitBtn);

    await waitFor(() => {
      expect(capturedPayload).not.toBeNull();
      expect(capturedPayload?.kind).toBe("invoice");
      expect(capturedPayload).not.toHaveProperty("reference");
    });

    // Should navigate to created invoice
    expect(await screen.findByTestId("invoice-detail-view")).toBeInTheDocument();
  });

  test("uses an explicitly entered invoice reference", async () => {
    let capturedPayload: Record<string, unknown> | null = null;
    const { user } = await renderWithProviders(<PaymentApplicationDetailPage />, {
      route: "/payment-applications/1",
      onConvert: (body) => {
        capturedPayload = body;
      },
    });

    await user.click(await screen.findByRole("button", { name: /Generate Tax Invoice/i }));
    await user.type(screen.getByLabelText(/Invoice Reference/i), "CUSTOM-42");
    await user.click(screen.getByRole("button", { name: /Generate Invoice/i }));

    await waitFor(() => {
      expect(capturedPayload?.reference).toBe("CUSTOM-42");
    });
  });

  test("renders linked tax invoice banner when status is invoiced", async () => {
    await renderWithProviders(<PaymentApplicationDetailPage />, {
      route: "/payment-applications/2",
    });

    expect(await screen.findByText(/Linked Tax Invoice/i)).toBeInTheDocument();
    expect(screen.getByText(/INV-\.\.\./i)).toBeInTheDocument();

    const viewInvoiceLink = screen.getByRole("link", { name: /View Invoice/i });
    expect(viewInvoiceLink.getAttribute("href")).toMatch(/invoices/);

    // Generate Tax Invoice should be disabled
    const genBtn = screen.getByRole("button", { name: /Generate Tax Invoice/i });
    expect(genBtn).toBeDisabled();
  });

  test("handles PDF preview and download buttons", async () => {
    const { user } = await renderWithProviders(<PaymentApplicationDetailPage />, {
      route: "/payment-applications/1",
    });

    const previewBtn = await screen.findByRole("button", { name: /Preview PDF/i });
    await user.click(previewBtn);

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toBeInTheDocument();
    expect(
      screen.getByText(/Classic invoice layout with organization branding and letterhead/i),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(dialog.querySelector('object[type="application/pdf"]')).toBeInTheDocument();
    });

    const closeBtn = screen.getByRole("button", { name: "Close" });
    await user.click(closeBtn);

    const downloadBtn = screen.getByRole("button", { name: /Download PDF/i });
    await user.click(downloadBtn);
  });

  test("masks sensitive bank details by default and allows owner reveal", async () => {
    const { user } = await renderWithProviders(<PaymentApplicationDetailPage />, {
      route: "/payment-applications/1",
      role: "owner",
      app: {
        ...mockApp,
        bank_details:
          "Account Name : NIKITH NOVA LLC Account No: 144622145200011 IBAN: AE620030014462214920001 Bank Name : ADCB",
      },
    });

    await screen.findByRole("heading", { name: /PAYMENT APPLICATION #1/i });
    expect(screen.getByText("NIKITH NOVA LLC")).toBeInTheDocument();
    expect(screen.getByText("ADCB")).toBeInTheDocument();
    expect(screen.queryByText("144622145200011")).not.toBeInTheDocument();
    expect(screen.queryByText("AE620030014462214920001")).not.toBeInTheDocument();

    const revealBtn = screen.getByRole("button", { name: /Reveal bank details/i });
    await user.click(revealBtn);

    expect(screen.getByText("144622145200011")).toBeInTheDocument();
    expect(screen.getByText("AE620030014462214920001")).toBeInTheDocument();
  });

  test("hides reveal button from non-manager roles and switches to Related tab", async () => {
    const { user } = await renderWithProviders(<PaymentApplicationDetailPage />, {
      route: "/payment-applications/2",
      role: "member",
    });

    await screen.findByRole("heading", { name: /PAYMENT APPLICATION #2/i });
    expect(screen.queryByRole("button", { name: /Reveal bank details/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Related/i }));
    expect(await screen.findByText(/Tax Invoice INV-/i)).toBeInTheDocument();
  });

  test("clicking Void Claim confirms and transitions status to void", async () => {
    let sentStatus = "";
    const { user } = await renderWithProviders(<PaymentApplicationDetailPage />, {
      route: "/payment-applications/1",
      onStatusUpdate: (st) => {
        sentStatus = st;
      },
    });

    const voidBtn = await screen.findByRole("button", { name: /Void Claim/i });
    await user.click(voidBtn);

    const dialog = await screen.findByRole("alertdialog");
    await user.click(
      dialog.querySelector("button:last-child") ??
        screen.getByRole("button", { name: /Void payment application/i }),
    );

    await waitFor(() => {
      expect(sentStatus).toBe("void");
    });
  });

  test("disables certification and invoicing and hides void/edit actions when voided", async () => {
    await renderWithProviders(<PaymentApplicationDetailPage />, {
      route: "/payment-applications/1",
      app: { ...mockApp, status: "void" },
    });

    await screen.findByRole("heading", { name: /PAYMENT APPLICATION #1/i });
    expect(screen.getByText("Void")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Edit Claim/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Void Claim/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Mark Certified/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Generate Tax Invoice/i })).toBeDisabled();
  });

  test("disables submit, certification, and invoicing when completed work or total amount is zero", async () => {
    await renderWithProviders(<PaymentApplicationDetailPage />, {
      route: "/payment-applications/1",
      app: {
        ...mockApp,
        status: "draft",
        current_work_minor: 0,
        total_amount_minor: 0,
      },
    });

    await screen.findByText("Zero-value payment application");
    expect(screen.getByRole("button", { name: /Submit Claim/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Mark Certified/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Generate Tax Invoice/i })).toBeDisabled();
  });
});
