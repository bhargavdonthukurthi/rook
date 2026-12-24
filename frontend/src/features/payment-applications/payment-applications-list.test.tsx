import { beforeAll, afterAll, afterEach, describe, test, expect, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { render } from "@testing-library/react";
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
import type { PaymentApplicationRecord } from "../../domain/payment-application";
import PaymentApplicationsListPage from "./payment-applications-list-page";

vi.mock("../../api/render-branded", () => ({
  renderBrandedPdf: vi.fn(async () => new Blob(["pdf"], { type: "application/pdf" })),
  saveLocalPdf: vi.fn(async () => {}),
}));

vi.mock("../../api/render-document-pdf", () => ({
  renderDocumentPdf: vi.fn(async () => new Blob(["pdf"], { type: "application/pdf" })),
}));

const mockApplications: PaymentApplicationRecord[] = [
  {
    id: 101,
    org_id: 21,
    project_id: 5,
    contract_id: 1,
    application_number: 1,
    reference: "APP-001",
    issue_date: "2026-10-15",
    subject: "Subcontract Payment App 1",
    client_name: "Apex Properties",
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
    status: "draft",
    lines: [],
    created_at: "2026-10-15T10:00:00Z",
    updated_at: "2026-10-15T10:00:00Z",
  },
  {
    id: 102,
    org_id: 21,
    project_id: 6,
    contract_id: 2,
    application_number: 2,
    reference: "APP-002",
    issue_date: "2026-10-20",
    subject: "Subcontract Payment App 2",
    client_name: "Beacon Corp",
    project_name: "Metro Station",
    retention_percent: 10,
    tax_percent: 5,
    contract_total_minor: 80000000,
    contract_total: 800000,
    previous_work_minor: 10000000,
    previous_work: 100000,
    current_work_minor: 15000000,
    current_work: 150000,
    cumulative_work_minor: 25000000,
    cumulative_work: 250000,
    retention_amount_minor: 2500000,
    retention_amount: 25000,
    overall_current_minor: 22500000,
    overall_current: 225000,
    tax_amount_minor: 1125000,
    tax_amount: 11250,
    total_amount_minor: 23625000,
    total_amount: 236250,
    currency: "USD",
    status: "submitted",
    lines: [],
    created_at: "2026-10-20T10:00:00Z",
    updated_at: "2026-10-20T10:00:00Z",
  },
  {
    id: 103,
    org_id: 21,
    project_id: 7,
    contract_id: 3,
    application_number: 3,
    reference: "APP-003",
    issue_date: "2026-10-25",
    subject: "Subcontract Payment App 3",
    client_name: "Crestview Holdings",
    project_name: "Civic Center",
    retention_percent: 10,
    tax_percent: 5,
    contract_total_minor: 30000000,
    contract_total: 300000,
    previous_work_minor: 5000000,
    previous_work: 50000,
    current_work_minor: 10000000,
    current_work: 100000,
    cumulative_work_minor: 15000000,
    cumulative_work: 150000,
    retention_amount_minor: 1500000,
    retention_amount: 15000,
    overall_current_minor: 13500000,
    overall_current: 135000,
    tax_amount_minor: 675000,
    tax_amount: 6750,
    total_amount_minor: 14175000,
    total_amount: 141750,
    currency: "USD",
    status: "certified",
    lines: [],
    created_at: "2026-10-25T10:00:00Z",
    updated_at: "2026-10-25T10:00:00Z",
  },
];

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

export async function renderWithProviders(
  ui: React.ReactElement,
  {
    initialEntries = ["/payment-applications"],
    role = "owner" as Role,
    organization = { ...coreOrg, currency: "USD" } as unknown as Organization,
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
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AuthProvider store={store} bootstrap={false}>
          <WorkspaceContext.Provider value={workspaceValue}>
            <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
          </WorkspaceContext.Provider>
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );

  return { ...utils, user, queryClient, store };
}

describe("PaymentApplicationsListPage", () => {
  test("renders payment applications list page with metrics and table", async () => {
    server.use(
      http.get(`${base}/organizations/:org/payment-applications`, () =>
        HttpResponse.json(mockApplications),
      ),
    );

    await renderWithProviders(<PaymentApplicationsListPage />);

    // Wait for data to load
    expect(await screen.findByText("APP-001")).toBeInTheDocument();

    // Page title
    expect(
      screen.getByText("Subcontractor Payment Applications"),
    ).toBeInTheDocument();

    // CTA Button / Link
    const newButton = screen.getByRole("link", {
      name: /New Payment Application/i,
    });
    expect(newButton).toBeInTheDocument();
    expect(newButton.getAttribute("href")).toMatch(/payment-applications\/new$/);

    // App # and Reference are links to detail page
    const appNumLink = screen.getByRole("link", { name: "#1" });
    expect(appNumLink).toHaveAttribute("href", "/org/21/payment-applications/101");
    const refLink = screen.getByRole("link", { name: "APP-001" });
    expect(refLink).toHaveAttribute("href", "/org/21/payment-applications/101");

    // Top KPI metrics
    const summaryStrip = screen.getByRole("group", {
      name: "Payment applications summary",
    });
    expect(within(summaryStrip).getByText("Total Contracts Value")).toBeInTheDocument();
    expect(within(summaryStrip).getByText("Cumulative Work Done")).toBeInTheDocument();
    expect(within(summaryStrip).getByText("Retention Withheld")).toBeInTheDocument();
    expect(within(summaryStrip).getByText("Pending Approval")).toBeInTheDocument();

    // Metric figures
    expect(within(summaryStrip).getByText(/1,600,000\.00/)).toBeInTheDocument(); // 1.6M total contracts
    expect(within(summaryStrip).getByText(/500,000\.00/)).toBeInTheDocument(); // 500k cumulative work
    expect(within(summaryStrip).getByText(/50,000\.00/)).toBeInTheDocument(); // 50k retention
    expect(within(summaryStrip).getByText(/236,250\.00/)).toBeInTheDocument(); // 236.25k pending approval

    // Table headers
    expect(screen.getByRole("columnheader", { name: "App #" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Reference" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Project" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Client" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Date" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Claim Amount" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Status" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Actions" })).toBeInTheDocument();

    // Table rows
    expect(screen.getByText("Tower Phase 1")).toBeInTheDocument();
    expect(screen.getByText("Apex Properties")).toBeInTheDocument();
    expect(screen.getByText("APP-002")).toBeInTheDocument();
    expect(screen.getByText("Metro Station")).toBeInTheDocument();
    expect(screen.getByText("APP-003")).toBeInTheDocument();
    expect(screen.getByText("Civic Center")).toBeInTheDocument();
  });

  test("filters rows when switching quick status tabs and Filters status select", async () => {
    server.use(
      http.get(`${base}/organizations/:org/payment-applications`, () =>
        HttpResponse.json(mockApplications),
      ),
    );

    const { user } = await renderWithProviders(<PaymentApplicationsListPage />);

    // Wait for data to load
    expect(await screen.findByText("APP-001")).toBeInTheDocument();

    // Verify quick tabs exist without counts and Invoiced lives inside Filters
    expect(screen.getByRole("tab", { name: "All" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Draft" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Submitted" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Certified" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /^Invoiced/i })).not.toBeInTheDocument();

    // Filter to Draft
    await user.click(screen.getByRole("tab", { name: "Draft" }));
    const table = screen.getByRole("table");
    expect(within(table).getByText("APP-001")).toBeInTheDocument();
    expect(within(table).queryByText("APP-002")).not.toBeInTheDocument();
    expect(within(table).queryByText("APP-003")).not.toBeInTheDocument();

    // Filter to Submitted
    await user.click(screen.getByRole("tab", { name: "Submitted" }));
    expect(within(table).queryByText("APP-001")).not.toBeInTheDocument();
    expect(within(table).getByText("APP-002")).toBeInTheDocument();
    expect(within(table).queryByText("APP-003")).not.toBeInTheDocument();

    // Filter to Certified
    await user.click(screen.getByRole("tab", { name: "Certified" }));
    expect(within(table).queryByText("APP-001")).not.toBeInTheDocument();
    expect(within(table).queryByText("APP-002")).not.toBeInTheDocument();
    expect(within(table).getByText("APP-003")).toBeInTheDocument();

    // Filter to Invoiced via Filters -> Status
    await user.click(screen.getByRole("button", { name: "Filters" }));
    await user.selectOptions(screen.getByLabelText("Status"), "invoiced");
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(
      screen.getByRole("button", { name: "Remove filter Status: Invoiced" }),
    ).toBeInTheDocument();

    // Back to All
    await user.click(screen.getByRole("tab", { name: "All" }));
    expect(within(table).getByText("APP-001")).toBeInTheDocument();
    expect(within(table).getByText("APP-002")).toBeInTheDocument();
    expect(within(table).getByText("APP-003")).toBeInTheDocument();
  });

  test("search filter filters by Reference, Client, or Project", async () => {
    server.use(
      http.get(`${base}/organizations/:org/payment-applications`, () =>
        HttpResponse.json(mockApplications),
      ),
    );

    const { user } = await renderWithProviders(<PaymentApplicationsListPage />);

    // Wait for data to load
    expect(await screen.findByText("APP-001")).toBeInTheDocument();

    const searchInput = screen.getByRole("searchbox");
    const table = screen.getByRole("table");

    // Search by Reference
    await user.type(searchInput, "APP-002");
    expect(within(table).queryByText("APP-001")).not.toBeInTheDocument();
    expect(within(table).getByText("APP-002")).toBeInTheDocument();
    expect(within(table).queryByText("APP-003")).not.toBeInTheDocument();

    // Search by Client
    await user.clear(searchInput);
    await user.type(searchInput, "Apex");
    expect(within(table).getByText("APP-001")).toBeInTheDocument();
    expect(within(table).queryByText("APP-002")).not.toBeInTheDocument();

    // Search by Project
    await user.clear(searchInput);
    await user.type(searchInput, "Civic");
    expect(within(table).queryByText("APP-001")).not.toBeInTheDocument();
    expect(within(table).getByText("APP-003")).toBeInTheDocument();
  });

  test("action buttons View and PDF are present and interact correctly", async () => {
    server.use(
      http.get(`${base}/organizations/:org/payment-applications`, () =>
        HttpResponse.json(mockApplications),
      ),
    );

    const { user } = await renderWithProviders(<PaymentApplicationsListPage />);

    // Wait for data to load
    expect(await screen.findByText("APP-001")).toBeInTheDocument();

    const viewButtons = screen.getAllByRole("button", { name: /View/i });
    expect(viewButtons.length).toBeGreaterThanOrEqual(3);

    const pdfButtons = screen.getAllByRole("button", { name: /PDF/i });
    expect(pdfButtons.length).toBeGreaterThanOrEqual(3);

    // Clicking View opens the preview dialog
    await user.click(viewButtons[0]!);
    expect(
      await screen.findByText(/Classic invoice layout with organization branding and letterhead/i),
    ).toBeInTheDocument();

    // Close dialog
    const closeBtn = screen.getByRole("button", { name: /^Close$/i });
    await user.click(closeBtn);
  });

  test("filters voided payment applications via Filters status select and removable chip", async () => {
    const withVoid: PaymentApplicationRecord[] = [
      ...mockApplications,
      {
        ...mockApplications[0]!,
        id: 104,
        application_number: 4,
        reference: "APP-004",
        status: "void",
      },
    ];
    server.use(
      http.get(`${base}/organizations/:org/payment-applications`, () =>
        HttpResponse.json(withVoid),
      ),
    );

    const { user } = await renderWithProviders(<PaymentApplicationsListPage />);

    expect(await screen.findByText("APP-004")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Filters" }));
    await user.selectOptions(screen.getByLabelText("Status"), "void");
    await user.click(screen.getByRole("button", { name: "Done" }));
    const table = screen.getByRole("table");
    expect(within(table).getByText("APP-004")).toBeInTheDocument();
    expect(within(table).queryByText("APP-001")).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Remove filter Status: Void" }),
    );
    expect(within(table).getByText("APP-001")).toBeInTheDocument();
  });
});
