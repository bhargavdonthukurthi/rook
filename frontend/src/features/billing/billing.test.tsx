import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, within, waitFor, act } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreOrg, coreSetup, coreMilestone } from "../../test/core-fixtures";
const contract = {
  id: 1,
  org_id: 21,
  project_id: 5,
  contract_number: "CNT-01",
  title: "Primary",
  currency: "KWD",
  original_value_minor: 100000,
  revised_value_minor: 105000,
  approved_change_orders_minor: 5000,
  retention_percent: 10,
  start_date: "2026-10-10",
  meta_json: { keep: { x: 1 } },
};
const item = {
  id: 2,
  org_id: 21,
  contract_id: 1,
  item_number: "01.01",
  description: "Foundation",
  quantity: 1,
  unit_rate_minor: 10000,
  total_amount_minor: 10000,
  billed_amount_minor: 2000,
  progress_percent: 50,
};
const quote = {
  id: 9,
  org_id: 21,
  client_id: 4,
  project_id: 5,
  kind: "quote",
  reference: "Q9",
  recipient: "Customer",
  status: "approved",
  issue_date: "2026-10-10",
  currency: "KWD",
  items_json: '[{"description":"Works","quantity":1,"unitPrice":12}]',
  meta_json: { keep: 1 },
  updated_at: "v1",
};
function handlers() {
  server.use(
    http.get(`${base}/organizations/21/contracts`, () =>
      HttpResponse.json([contract]),
    ),
    http.get(`${base}/organizations/21/contracts/1/items`, () =>
      HttpResponse.json([item]),
    ),
    http.get(`${base}/organizations/21/contracts/1/change-orders`, () =>
      HttpResponse.json([
        {
          id: 3,
          org_id: 21,
          contract_id: 1,
          change_order_number: "CO-01",
          title: "Variation",
          amount_minor: 5000,
          status: "DRAFT",
          meta_json: { keep: 1 },
        },
      ]),
    ),
    http.get(`${base}/organizations/21/contracts/1/unbilled-work`, () =>
      HttpResponse.json({
        contract,
        unbilled_timesheets: [],
        unbilled_milestones: [{ ...coreMilestone }],
        unbilled_sov_items: [{ ...item, available_billable_minor: 3000 }],
      }),
    ),
    http.get(`${base}/organizations/21/projects/5/profitability`, () =>
      HttpResponse.json({
        project_id: 5,
        currency: "KWD",
        revenue_minor: 10000,
        cost_minor: 3000,
        profit_minor: 7000,
      }),
    ),
    http.get(`${base}/organizations/21/documents/9`, () =>
      HttpResponse.json(quote),
    ),
    http.get(`${base}/organizations/21/documents/9/transitions`, () =>
      HttpResponse.json({
        kind: "quote",
        status: "approved",
        allowed: [],
        money_locked: false,
        can_record_payment: false,
      }),
    ),
    http.get(`${base}/organizations/21/tax-rates`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/21/documents/:id/transitions`, () =>
      HttpResponse.json({
        kind: "invoice",
        status: "draft",
        allowed: ["approved"],
        money_locked: false,
        can_record_payment: false,
      }),
    ),
  );
}
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  localStorage.clear();
});
afterAll(() => server.close());
test("contract SOV editor preserves fields and approved status transaction updates totals", async () => {
  handlers();
  let body: Record<string, unknown> | undefined;
  server.use(
    http.put(
      `${base}/organizations/21/contracts/1/items/2`,
      async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...item, ...body });
      },
    ),
  );
  // Contracts, SOV and claims moved into the project's Contracts tab; row actions are Edit + kebab.
  const { user } = await coreSetup("/org/21/projects/5?tab=contracts");
  await user.click(
    await screen.findByRole("button", { name: /^Edit SOV item/ }),
  );
  const dialog = screen.getByRole("dialog");
  const progress = within(dialog).getByLabelText("Progress percent");
  await user.clear(progress);
  await user.type(progress, "75");
  await user.click(
    within(dialog).getByRole("button", { name: "Save SOV item" }),
  );
  await waitFor(() =>
    expect(body).toMatchObject({
      progress_percent: 75,
      total_amount_minor: 10000,
      status: "IN_PROGRESS",
    }),
  );
  expect(screen.getByRole("heading", { name: "Contracts" })).toBeVisible();
});
test("contract claim uses preselected sources and server invoice identity", async () => {
  handlers();
  let body: unknown;
  server.use(
    http.post(
      `${base}/organizations/21/contracts/1/generate-invoice`,
      async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({
          ...quote,
          id: 20,
          kind: "invoice",
          reference: "INV20",
        });
      },
    ),
  );
  server.use(
    http.get(`${base}/organizations/21/documents/20`, () =>
      HttpResponse.json({
        ...quote,
        id: 20,
        kind: "invoice",
        reference: "INV20",
      }),
    ),
  );
  const { user } = await coreSetup("/org/21/projects/5?tab=contracts");
  await user.click(
    await screen.findByRole("button", { name: "Bill unbilled work" }),
  );
  await within(screen.getByRole("dialog")).findByLabelText("Foundation");
  await user.click(
    screen.getByRole("button", { name: "Generate progress invoice" }),
  );
  await waitFor(() =>
    expect(body).toMatchObject({
      contract_id: 1,
      milestone_ids: [7],
      contract_item_ids: [2],
      item_progress_percentages: { 2: 50 },
      apply_retention: true,
    }),
  );
  await screen.findByRole("heading", { name: "INV20" });
});
test("review editor saves once, keeps identity across edits and retries quote link only", async () => {
  handlers();
  let creates = 0,
    updates = 0,
    links = 0;
  let invoice: Record<string, unknown> = {};
  server.use(
    http.post(`${base}/organizations/21/documents`, async ({ request }) => {
      creates++;
      const body = (await request.json()) as Record<string, unknown>;
      invoice = {
        ...quote,
        ...body,
        items_json: JSON.stringify(body.items ?? []),
        id: 30,
        kind: "invoice",
        reference: "INV30",
        updated_at: "v2",
      };
      return HttpResponse.json(invoice);
    }),
    http.put(`${base}/organizations/21/documents/30`, async ({ request }) => {
      updates++;
      invoice = {
        ...invoice,
        ...((await request.json()) as Record<string, unknown>),
        updated_at: "v3",
      };
      return HttpResponse.json(invoice);
    }),
    http.get(`${base}/organizations/21/documents/30`, () =>
      HttpResponse.json(invoice),
    ),
    http.patch(`${base}/organizations/21/documents/9/status`, () => {
      links++;
      return links === 1
        ? HttpResponse.json({ detail: "Denied link" }, { status: 403 })
        : HttpResponse.json({ ...quote, status: "approved" });
    }),
  );
  const { user } = await coreSetup("/org/21/quotes/9");
  await user.click(
    await screen.findByRole("button", { name: "Convert to invoice" }),
  );
  await user.click(screen.getByRole("button", { name: "Review & Edit" }));
  await user.click(await screen.findByRole("button", { name: "Save draft" }));
  await screen.findByText("Document saved.");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(updates).toBe(1));
  await user.click(
    screen.getByRole("button", { name: "Finish & link invoice" }),
  );
  await screen.findByText(/Invoice INV30 is saved/);
  await user.click(screen.getByRole("button", { name: "Retry link only" }));
  await screen.findByRole("heading", { name: "INV30" });
  expect(creates).toBe(1);
  expect(updates).toBe(1);
  expect(links).toBe(2);
});
test("viewer and disabled modules expose no financial mutations", async () => {
  handlers();
  await coreSetup("/org/21/projects/5?tab=contracts", "viewer", ["projects"]);
  await screen.findByRole("heading", { name: "Contracts" });
  await screen.findByRole("heading", { name: /Schedule of Values/ });
  expect(screen.queryByRole("button", { name: /^Add contract/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Add SOV item/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Edit SOV item/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Actions for / })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Bill unbilled work" }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Invoice milestone" }),
  ).toBeNull();
});

test("linked source identity clears invoice and draft when switching quote IDs", async () => {
  handlers();
  server.use(
    http.get(`${base}/organizations/21/documents/10`, () =>
      HttpResponse.json({
        ...quote,
        id: 10,
        reference: "Q10",
        recipient: "Second customer",
      }),
    ),
  );
  const { user, router } = await coreSetup("/org/21/invoices/linked/quote/9");
  await screen.findByLabelText(/^Client name/);
  await user.clear(screen.getByLabelText(/^Client name/));
  await user.type(screen.getByLabelText(/^Client name/), "Source A unsaved");
  await waitFor(() =>
    expect(
      Object.keys(localStorage).some((k) => k.includes("solohq.draft")),
    ).toBe(true),
  );
  await act(async () => {
    await router.navigate("/org/21/invoices/linked/quote/10");
  });
  await user.click(await screen.findByRole("button", { name: "Leave page" }));
  await waitFor(() =>
    expect(screen.getByLabelText(/^Client name/)).toHaveValue(
      "Second customer",
    ),
  );
  expect(
    screen.queryByRole("button", { name: "Restore local draft" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Finish & link invoice" }),
  ).toBeDisabled();
});
test("dedicated conversion preserves committed invoice when follow-up status fails and retries only status", async () => {
  handlers();
  let creates = 0,
    links = 0;
  const invoice = { ...quote, id: 31, kind: "invoice", reference: "INV31" };
  server.use(
    http.post(
      `${base}/organizations/21/quotes/9/convert-to-invoice`,
      async ({ request }) => {
        creates++;
        expect(await request.json()).toMatchObject({
          kind: "invoice",
          currency: "KWD",
          meta_json: { keep: 1 },
        });
        return HttpResponse.json({ invoice, quote });
      },
    ),
    http.patch(`${base}/organizations/21/documents/9/status`, () => {
      links++;
      return links === 1
        ? HttpResponse.json({ detail: "Status failed" }, { status: 503 })
        : HttpResponse.json(quote);
    }),
    http.get(`${base}/organizations/21/documents/31`, () =>
      HttpResponse.json(invoice),
    ),
  );
  const { user } = await coreSetup("/org/21/quotes/9");
  await user.click(
    await screen.findByRole("button", { name: "Convert to invoice" }),
  );
  await user.click(screen.getByRole("button", { name: "Convert Now" }));
  await screen.findByText(/Invoice INV31 is saved/);
  await user.click(
    screen.getByRole("button", { name: "Retry quote status only" }),
  );
  await screen.findByRole("heading", { name: "INV31" });
  expect(creates).toBe(1);
  expect(links).toBe(2);
});
test("member can review but cannot call manage-only dedicated conversion", async () => {
  handlers();
  const { user } = await coreSetup("/org/21/quotes/9", "member");
  await user.click(
    await screen.findByRole("button", { name: "Convert to invoice" }),
  );
  expect(screen.getByRole("button", { name: "Review & Edit" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Convert Now" })).toBeNull();
});
test("mixed contract profitability does not format inherited mixed minors as organization money", async () => {
  handlers();
  server.use(
    http.get(`${base}/organizations/21/contracts`, () =>
      HttpResponse.json([{ ...contract, currency: "JPY" }]),
    ),
  );
  const { user } = await coreSetup("/org/21/projects/5?tab=financials");
  await screen.findByText(
    /Financial aggregates and derived health metrics are unavailable/,
  );
  expect(screen.queryByText("Gross profit")).toBeNull();
  await user.click(screen.getByRole("tab", { name: "Contracts" }));
  expect(await screen.findByText(/Original \(JPY\)/)).toBeVisible();
});
test("milestone normal editor links latest saved ID without a dedicated create call", async () => {
  handlers();
  let saved: Record<string, unknown> = {};
  let links: unknown;
  server.use(
    http.post(`${base}/organizations/21/documents`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      saved = {
        ...quote,
        ...body,
        id: 32,
        kind: "invoice",
        reference: "INV32",
        updated_at: "v2",
      };
      expect(body).toMatchObject({ project_id: 5, retention_percent: 10 });
      return HttpResponse.json(saved);
    }),
    http.put(
      `${base}/organizations/21/projects/5/milestones/7`,
      async ({ request }) => {
        links = await request.json();
        return HttpResponse.json({
          ...coreMilestone,
          status: "Invoiced",
          invoice_id: 32,
        });
      },
    ),
    http.get(`${base}/organizations/21/documents/32`, () =>
      HttpResponse.json(saved),
    ),
  );
  const { user, router } = await coreSetup("/org/21/quotes/9");
  server.use(
    http.get(`${base}/organizations/21/projects/5/milestones`, () =>
      HttpResponse.json([{ ...coreMilestone, status: "Approved" }]),
    ),
  );
  await act(async () => {
    await router.navigate("/org/21/invoices/linked/milestone/7?projectId=5");
  });
  await user.click(await screen.findByRole("button", { name: "Save draft" }));
  await screen.findByText("Document saved.");
  await user.click(
    screen.getByRole("button", { name: "Finish & link invoice" }),
  );
  await screen.findByRole("heading", { name: "INV32" });
  expect(links).toMatchObject({
    invoice_id: 32,
    status: "Invoiced",
    amount: 24.999,
    meta_json: { keep: 1 },
  });
});
test("retention normal editor commits claim first then retries only original-document release update", async () => {
  handlers();
  const original = {
    ...quote,
    id: 8,
    kind: "invoice",
    status: "paid_retention",
    reference: "INV8",
    retention_percent: 10,
    retention_amount_minor: 1000,
    retention_amount: 1,
    retention_release_date: "2025-10-10",
    retention_status: "held",
  };
  let creates = 0,
    updates = 0;
  let saved: Record<string, unknown> = {};
  server.use(
    http.get(`${base}/organizations/21/documents/8`, () =>
      HttpResponse.json(original),
    ),
    http.post(`${base}/organizations/21/documents`, async ({ request }) => {
      creates++;
      const body = (await request.json()) as Record<string, unknown>;
      expect(body).toMatchObject({
        reference: "RET-INV8",
        retention_percent: 0,
        meta_json: { keep: 1 },
      });
      saved = {
        ...original,
        ...body,
        id: 33,
        kind: "invoice",
        updated_at: "v2",
      };
      return HttpResponse.json(saved);
    }),
    http.put(`${base}/organizations/21/documents/8`, async ({ request }) => {
      updates++;
      expect(await request.json()).toMatchObject({
        retention_status: "released",
        expected_updated_at: "v1",
      });
      if (updates === 1) original.retention_status = "released";
      return updates === 1
        ? HttpResponse.json({ detail: "Original locked" }, { status: 409 })
        : HttpResponse.json({ ...original, retention_status: "released" });
    }),
    http.get(`${base}/organizations/21/documents/33`, () =>
      HttpResponse.json(saved),
    ),
  );
  const { user } = await coreSetup(
    "/org/21/invoices/linked/retention/8",
    "owner",
    undefined,
    { ...coreOrg, meta_json: { ...coreOrg.meta_json, features: { milestone_billing: true } } },
  );
  await user.click(await screen.findByRole("button", { name: "Save draft" }));
  await screen.findByText("Document saved.");
  await user.click(
    screen.getByRole("button", { name: "Finish & link invoice" }),
  );
  await screen.findByText(/Invoice RET-INV8 is saved/);
  await user.click(screen.getByRole("button", { name: "Retry link only" }));
  await screen.findByRole("heading", { name: "RET-INV8" });
  expect(creates).toBe(1);
  expect(updates).toBe(2);
});
test("late progress invoice response cannot navigate away from a different record route", async () => {
  handlers();
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  let started = false;
  server.use(
    http.post(
      `${base}/organizations/21/contracts/1/generate-invoice`,
      async () => {
        started = true;
        await gate;
        return HttpResponse.json({
          ...quote,
          id: 34,
          kind: "invoice",
          reference: "INV34",
        });
      },
    ),
  );
  const { user, router } = await coreSetup("/org/21/projects/5?tab=contracts");
  await user.click(
    await screen.findByRole("button", { name: "Bill unbilled work" }),
  );
  await within(screen.getByRole("dialog")).findByLabelText("Foundation");
  await user.click(
    screen.getByRole("button", { name: "Generate progress invoice" }),
  );
  await waitFor(() => expect(started).toBe(true));
  await act(async () => {
    await router.navigate("/org/21/quotes/9");
  });
  await screen.findByRole("heading", { name: "Q9" });
  await act(async () => {
    release();
  });
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/org/21/quotes/9"),
  );
});
test("unbilled timesheets preserve backend contract-currency interpretation and source hours", async () => {
  handlers();
  server.use(
    http.get(`${base}/organizations/21/contracts/1/unbilled-work`, () =>
      HttpResponse.json({
        contract,
        unbilled_timesheets: [
          {
            id: 4,
            employee_name: "Worker",
            work_date: "2026-10-10",
            total_hours: 2,
            billing_rate_minor: 2000,
            billable_amount_minor: 4000,
            notes: "Labor",
          },
        ],
        unbilled_milestones: [],
        unbilled_sov_items: [],
      }),
    ),
  );
  const { user } = await coreSetup("/org/21/projects/5?tab=contracts");
  await user.click(
    await screen.findByRole("button", { name: "Bill unbilled work" }),
  );
  await within(screen.getByRole("dialog")).findByText(/2 hours/);
  expect(
    within(screen.getByRole("dialog")).getByText(
      /Backend claim interprets these source minors in KWD/,
    ),
  ).toBeVisible();
  expect(
    within(screen.getByRole("dialog")).queryByText(
      /reliable combined preview is unavailable/,
    ),
  ).not.toBeInTheDocument();
});

// Review1: background source reads must not erase the committed target.
test("saved linked invoice survives source503 retry and a second save updates the same ID", async () => {
  handlers();
  let reads = 0,
    creates = 0,
    updates = 0,
    links = 0,
    fail = false;
  let invoice: Record<string, unknown> = {};
  server.use(
    http.get(`${base}/organizations/21/documents/9`, () => {
      reads++;
      return fail
        ? HttpResponse.json({ detail: "Source unavailable" }, { status: 503 })
        : HttpResponse.json(quote);
    }),
    http.post(`${base}/organizations/21/documents`, async ({ request }) => {
      creates++;
      const body = (await request.json()) as Record<string, unknown>;
      invoice = {
        ...quote,
        ...body,
        id: 35,
        kind: "invoice",
        reference: "INV35",
        items_json: JSON.stringify(body.items ?? []),
        updated_at: "v2",
      };
      fail = true;
      return HttpResponse.json(invoice);
    }),
    http.put(`${base}/organizations/21/documents/35`, async ({ request }) => {
      updates++;
      invoice = {
        ...invoice,
        ...((await request.json()) as Record<string, unknown>),
        updated_at: "v3",
      };
      return HttpResponse.json(invoice);
    }),
    http.get(`${base}/organizations/21/documents/35`, () =>
      HttpResponse.json(invoice),
    ),
    http.patch(`${base}/organizations/21/documents/9/status`, () => {
      links++;
      if (links === 1) {
        fail = true;
        return HttpResponse.json(
          { detail: "Link unavailable" },
          { status: 503 },
        );
      }
      return HttpResponse.json(quote);
    }),
  );
  const { user } = await coreSetup("/org/21/invoices/linked/quote/9");
  await user.click(await screen.findByRole("button", { name: "Save draft" }));
  await screen.findByText(/Latest saved invoice: INV35/);
  await screen.findByText(/Background source refresh failed/);
  expect(reads).toBeGreaterThan(1);
  expect(screen.getByRole("button", { name: "Save draft" })).toBeVisible();
  fail = false;
  await user.click(
    screen.getByRole("button", { name: "Retry source refresh" }),
  );
  await waitFor(() =>
    expect(
      screen.queryByText(/Background source refresh failed/),
    ).not.toBeInTheDocument(),
  );
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(updates).toBe(1));
  await screen.findByText("Document saved.");
  await user.click(
    screen.getByRole("button", { name: "Finish & link invoice" }),
  );
  await screen.findByText(/Invoice INV35 is saved/);
  await screen.findByText(/Background source refresh failed/);
  fail = false;
  await user.click(
    screen.getByRole("button", { name: "Retry source refresh" }),
  );
  await waitFor(() =>
    expect(
      screen.queryByText(/Background source refresh failed/),
    ).not.toBeInTheDocument(),
  );
  expect(screen.getByText(/Invoice INV35 is saved/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Retry link only" }));
  await screen.findByRole("heading", { name: "INV35" });
  expect(creates).toBe(1);
  expect(links).toBe(2);
});
test.each(["Pending", "Invoiced", "Billed"])(
  "fresh linked milestone route blocks %s source",
  async (status) => {
    handlers();
    const { router } = await coreSetup("/org/21/quotes/9");
    server.use(
      http.get(`${base}/organizations/21/projects/5/milestones`, () =>
        HttpResponse.json([
          {
            ...coreMilestone,
            status,
            invoice_id: status === "Pending" ? null : 32,
          },
        ]),
      ),
    );
    await act(async () => {
      await router.navigate("/org/21/invoices/linked/milestone/7?projectId=5");
    });
    await screen.findByText(/Milestone is not Approved/);
    expect(
      screen.queryByRole("button", { name: "Save draft" }),
    ).not.toBeInTheDocument();
    if (status !== "Pending")
      expect(
        screen.getByRole("link", { name: "Open existing invoice" }),
      ).toHaveAttribute("href", "/org/21/invoices/32");
  },
);

test.each([
  [
    "released",
    {
      status: "paid",
      retention_status: "released",
      retention_percent: 10,
      retention_release_date: "2025-01-01",
    },
  ],
  [
    "immature",
    {
      status: "paid_retention",
      retention_status: "held",
      retention_percent: 10,
      retention_release_date: "2099-01-01",
    },
  ],
  [
    "unpaid",
    {
      status: "sent",
      retention_status: "held",
      retention_percent: 10,
      retention_release_date: "2025-01-01",
    },
  ],
  [
    "zero percent",
    {
      status: "paid",
      retention_status: "held",
      retention_percent: 0,
      retention_release_date: "2025-01-01",
    },
  ],
])("fresh retention route blocks %s source", async (_name, fields) => {
  handlers();
  server.use(
    http.get(`${base}/organizations/21/documents/8`, () =>
      HttpResponse.json({
        ...quote,
        id: 8,
        kind: "invoice",
        reference: "INV8",
        ...fields,
      }),
    ),
  );
  await coreSetup(
    "/org/21/invoices/linked/retention/8",
    "owner",
    undefined,
    { ...coreOrg, meta_json: { ...coreOrg.meta_json, features: { milestone_billing: true } } },
  );
  await screen.findByText(/Retention is not eligible for release/);
  expect(
    screen.queryByRole("button", { name: "Save draft" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: "Open source invoice" }),
  ).toHaveAttribute("href", "/org/21/invoices/8");
});
test("retention release route is unavailable when progressive billing capability is disabled", async () => {
  handlers();
  await coreSetup("/org/21/invoices/linked/retention/8");
  expect(
    await screen.findByText("This page is unavailable in your workspace."),
  ).toBeVisible();
});
test("fresh milestone entry waits for refetch instead of using previously Approved cache", async () => {
  handlers();
  const { user, router } = await coreSetup("/org/21/quotes/9");
  server.use(
    http.get(`${base}/organizations/21/projects/5/milestones`, () =>
      HttpResponse.json([{ ...coreMilestone, status: "Approved" }]),
    ),
  );
  await act(async () => {
    await router.navigate("/org/21/projects/5?tab=milestones");
  });
  // The Invoice link now lives in the milestone row's kebab menu.
  await user.click(
    await screen.findByRole("button", { name: "Actions for Stage" }),
  );
  await screen.findByRole("menuitem", { name: "Invoice" });
  await user.keyboard("{Escape}");
  server.use(
    http.get(`${base}/organizations/21/projects/5/milestones`, () =>
      HttpResponse.json([
        { ...coreMilestone, status: "Invoiced", invoice_id: 32 },
      ]),
    ),
  );
  await user.click(screen.getByRole("button", { name: "Actions for Stage" }));
  await user.click(screen.getByRole("menuitem", { name: "Invoice" }));
  await screen.findByText(/Milestone is not Approved/);
  expect(
    screen.queryByRole("button", { name: "Save draft" }),
  ).not.toBeInTheDocument();
});

test("completed source link keeps the target receipt while refresh delays navigation", async () => {
  handlers();
  let linked = false,
    creates = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let invoice: Record<string, unknown> = {};
  server.use(
    http.get(`${base}/organizations/21/documents/9`, async () => {
      if (linked) await gate;
      return HttpResponse.json(quote);
    }),
    http.post(`${base}/organizations/21/documents`, async ({ request }) => {
      creates++;
      const body = (await request.json()) as Record<string, unknown>;
      invoice = {
        ...quote,
        ...body,
        id: 36,
        kind: "invoice",
        reference: "INV36",
        updated_at: "v2",
      };
      return HttpResponse.json(invoice);
    }),
    http.patch(`${base}/organizations/21/documents/9/status`, () => {
      linked = true;
      return HttpResponse.json(quote);
    }),
    http.get(`${base}/organizations/21/documents/36`, () =>
      HttpResponse.json(invoice),
    ),
  );
  const { user } = await coreSetup("/org/21/invoices/linked/quote/9");
  await user.click(await screen.findByRole("button", { name: "Save draft" }));
  await screen.findByText("Document saved.");
  await user.click(
    screen.getByRole("button", { name: "Finish & link invoice" }),
  );
  try {
    await waitFor(() => expect(linked).toBe(true));
    await screen.findByText(/Source link is complete/);
    expect(
      screen.queryByRole("button", { name: "Save draft" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open saved invoice" }),
    ).toHaveAttribute("href", "/org/21/invoices/36");
  } finally {
    await act(async () => release());
  }
  await screen.findByRole("heading", { name: "INV36" });
  expect(creates).toBe(1);
});
test("contract rows use Edit plus a kebab: change-order transitions confirm first, Archive is last and a server error stays in the dialog", async () => {
  handlers();
  let statusBody: unknown;
  let deletes = 0;
  server.use(
    http.post(
      `${base}/organizations/21/contracts/1/change-orders/3/status`,
      async ({ request }) => {
        statusBody = await request.json();
        return HttpResponse.json({
          id: 3,
          org_id: 21,
          contract_id: 1,
          change_order_number: "CO-01",
          title: "Variation",
          amount_minor: 5000,
          status: "SUBMITTED",
          meta_json: { keep: 1 },
        });
      },
    ),
    http.post(`${base}/organizations/21/contract-record-archives/changes/3/archive`, () => {
      deletes++;
      return HttpResponse.json({ detail: "locked" }, { status: 409 });
    }),
  );
  const { user } = await coreSetup("/org/21/projects/5?tab=contracts");
  expect(
    await screen.findByRole("button", { name: "Edit change order CO-01" }),
  ).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "Actions for change order CO-01" }),
  );
  const items = within(screen.getByRole("menu")).getAllByRole("menuitem");
  expect(items.map((item) => item.textContent)).toEqual([
    "Submit",
    "Approve",
    "Cancel change order",
    "Archive",
  ]);
  await user.click(screen.getByRole("menuitem", { name: "Submit" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(confirm).toHaveTextContent("Set change order SUBMITTED");
  await user.click(
    within(confirm).getByRole("button", { name: "Confirm change" }),
  );
  await waitFor(() => expect(statusBody).toEqual({ status: "SUBMITTED" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await user.click(
    screen.getByRole("button", { name: "Actions for change order CO-01" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Archive" }));
  const deleteDialog = await screen.findByRole("alertdialog");
  await user.click(
    within(deleteDialog).getByRole("button", { name: "Confirm change" }),
  );
  await within(deleteDialog).findByText(/conflicts with the current record/);
  expect(deletes).toBe(1);
});
test("SOV and change-order tables are embedded tables with a sticky first column and no search or rows-per-page chrome", async () => {
  handlers();
  await coreSetup("/org/21/projects/5?tab=contracts");
  // The table wrapper is not a named landmark; its scroll region is "<label> table" and its parent is the sticky wrapper.
  const sov = (await screen.findByRole("table", { name: "SOV CNT-01" })).closest("section")!;
  expect(sov).toHaveClass("data-table-embedded");
  expect(sov.parentElement).toHaveClass("sticky-first-column");
  expect(within(sov).queryByRole("searchbox")).toBeNull();
  expect(within(sov).queryByLabelText("Rows per page")).toBeNull();
  expect(
    screen.getByRole("table", { name: "Change orders CNT-01" }).closest("section")
      ?.parentElement,
  ).toHaveClass("sticky-first-column");
  expect(await screen.findByText(/Total SOV allocated/)).toBeVisible();
});
test("claim dialog is a large dialog without nested page chrome", async () => {
  handlers();
  const { user } = await coreSetup("/org/21/projects/5?tab=contracts");
  await user.click(
    await screen.findByRole("button", { name: "Bill unbilled work" }),
  );
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByLabelText("Foundation");
  expect(dialog).toHaveClass("dialog-lg");
  expect(dialog.querySelector(".page-form")).toBeNull();
  expect(
    within(dialog).getByRole("button", { name: "Generate progress invoice" }),
  ).toBeEnabled();
});

test("contract and variation dialogs hide advanced fields by default and variation sends budget_delta_minor", async () => {
  handlers();
  let savedCo: Record<string, unknown> | undefined;
  server.use(
    http.post(`${base}/organizations/21/contracts/1/change-orders`, async ({ request }) => {
      savedCo = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({
        id: 77,
        org_id: 21,
        contract_id: 1,
        ...savedCo,
        status: "DRAFT",
      });
    }),
  );
  const { user } = await coreSetup("/org/21/projects/5?tab=contracts", "owner");
  await user.click(await screen.findByRole("button", { name: /^Add contract/ }));
  const cDlg = await screen.findByRole("dialog", { name: "Add contract" });
  expect(within(cDlg).queryByLabelText("Payment terms")).toBeNull();
  await user.click(within(cDlg).getByRole("button", { name: "Show advanced options" }));
  expect(within(cDlg).getByLabelText("Payment terms")).toBeVisible();
  await user.click(within(cDlg).getByRole("button", { name: "Cancel" }));

  await user.click(await screen.findByRole("button", { name: /^Add change order/ }));
  const coDlg = await screen.findByRole("dialog", { name: "Add change order" });
  expect(within(coDlg).queryByLabelText("Time extension days")).toBeNull();
  await user.type(within(coDlg).getByLabelText(/^Title/), "Extra Ducting");
  await user.clear(within(coDlg).getByLabelText(/^Contract value change/));
  await user.type(within(coDlg).getByLabelText(/^Contract value change/), "-10");
  await user.clear(within(coDlg).getByLabelText(/^Budget cost impact/));
  await user.type(within(coDlg).getByLabelText(/^Budget cost impact/), "-5");
  await user.click(within(coDlg).getByRole("button", { name: "Show advanced details" }));
  expect(within(coDlg).getByLabelText("Time extension days")).toBeVisible();
  await user.click(within(coDlg).getByRole("button", { name: "Save change order" }));
  await waitFor(() => expect(savedCo).toBeDefined());
  expect(savedCo).toMatchObject({
    title: "Extra Ducting",
    amount_minor: -10000,
    budget_delta_minor: -5000,
    status: "DRAFT",
  });
});

test("daily contract unblocks billing, exposes holiday toggles, and separates signed vs waived timesheets", async () => {
  const dailyContract = {
    ...contract,
    id: 1,
    billing_model: "DAILY",
    status: "ACTIVE",
    bill_unworked_public_holidays: true,
    bill_worked_holiday_premium: true,
  };
  server.use(
    http.get(`${base}/organizations/21/contracts`, () =>
      HttpResponse.json([dailyContract]),
    ),
    http.get(`${base}/organizations/21/contracts/1/items`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/21/contracts/1/change-orders`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/21/contracts/1/unbilled-work`, () =>
      HttpResponse.json({
        contract: dailyContract,
        unbilled_timesheets: [
          {
            id: 11,
            work_date: "2026-04-06",
            employee_name: "Tariq Mason",
            trade: "Mason",
            total_hours: 8,
            regular_hours: 8,
            overtime_hours: 0,
            billable_amount_minor: 40000,
            client_signed_at: "2026-04-07T09:00:00Z",
            client_signed_by: "Site Eng",
            signature_waived: false,
            signature_waived_at: null,
          },
          {
            id: 12,
            work_date: "2026-04-07",
            employee_name: "Ravi Electrician",
            trade: "Electrician",
            total_hours: 8,
            regular_hours: 8,
            overtime_hours: 0,
            billable_amount_minor: 50000,
            client_signed_at: null,
            client_signed_by: null,
            signature_waived: true,
            signature_waived_at: "2026-04-08T09:00:00Z",
          },
        ],
        unbilled_milestones: [],
        unbilled_sov_items: [],
      }),
    ),
  );
  const { user } = await coreSetup("/org/21/projects/5?tab=contracts", "owner");
  const billBtn = await screen.findByRole("button", { name: "Bill unbilled work" });
  expect(billBtn).toBeEnabled();
  await user.click(billBtn);

  const claimDlg = await screen.findByRole("dialog");
  expect(await within(claimDlg).findByText("Client-signed & waived timesheets")).toBeVisible();
  expect(within(claimDlg).getByText("Client signed")).toBeVisible();
  expect(within(claimDlg).getByText("Signature waived")).toBeVisible();
  await user.click(within(claimDlg).getByRole("button", { name: "Cancel" }));

  await user.click(await screen.findByRole("button", { name: /^Add contract/ }));
  const cDlg = await screen.findByRole("dialog", { name: "Add contract" });
  await user.click(within(cDlg).getByRole("button", { name: "Show advanced options" }));
  expect(
    within(cDlg).getByRole("checkbox", { name: /Bill unworked public holidays/i }),
  ).toBeChecked();
  expect(
    within(cDlg).getByRole("checkbox", { name: /Apply contract holiday rate premium/i }),
  ).toBeChecked();
});
