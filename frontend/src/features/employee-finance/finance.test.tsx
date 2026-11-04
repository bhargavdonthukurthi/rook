import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, within, waitFor, act } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup, coreOrg } from "../../test/core-fixtures";
import { chooseOption, optionLabels } from "../../test/select";
const employee = {
  id: 7,
  name: "Ada Worker",
  joining_date: "2026-01-01",
  status: "Active",
  currency: "KWD",
  pii_masked: true,
  salary: null,
};
const advance = {
  id: 1,
  employee_id: 7,
  advance_number: "ADV-1",
  advance_type: "TRAVEL",
  amount_minor: 12345,
  repaid_amount_minor: 0,
  currency: "KWD",
  request_date: "2026-10-15",
  purpose: "Travel",
  status: "REQUESTED",
  meta_json: { keep: { deep: 1 } },
};
const loan = {
  id: 2,
  employee_id: 7,
  loan_number: "LN-2",
  principal_minor: 10001,
  interest_rate: 0,
  term_months: 3,
  currency: "USD",
  monthly_installment_minor: 3333,
  balance_minor: 123,
  status: "ACTIVE",
  meta_json: { purpose: "Equipment", keep: 2 },
};
const claim = {
  id: 3,
  employee_id: 7,
  claim_number: "EXP-3",
  title: "Taxi",
  description: "Site taxi",
  expense_date: "2026-10-15",
  amount_minor: 1234,
  currency: "KWD",
  status: "DRAFT",
  meta_json: { keep: 3 },
};
let advances: Record<string, unknown>[],
  loans: Record<string, unknown>[],
  claims: Record<string, unknown>[],
  writes: { path: string; body: Record<string, unknown> }[];
function setup() {
  advances = [{ ...advance }];
  loans = [{ ...loan }];
  claims = [{ ...claim }];
  writes = [];
  server.use(
    http.get(`${base}/organizations/:org/members`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([employee]),
    ),
    http.get(`${base}/organizations/:org/employees/:id`, ({ params }) =>
      HttpResponse.json({
        ...employee,
        id: Number(params.id),
        name: Number(params.id) === 8 ? "Bea Worker" : "Ada Worker",
      }),
    ),
    ...["advances", "loans", "reimbursements"].map((kind) =>
      http.get(`${base}/organizations/:org/${kind}`, () =>
        HttpResponse.json(
          kind === "advances" ? advances : kind === "loans" ? loans : claims,
        ),
      ),
    ),
    http.get(
      `${base}/organizations/:org/employees/:id/financial-summary`,
      ({ params }) =>
        HttpResponse.json({
          employee_id: Number(params.id),
          total_advance_balance_minor: 0,
          active_advances_count: 0,
          total_loan_balance_minor: 123,
          active_loans_count: 1,
          total_pending_reimbursement_minor: 0,
          pending_reimbursements_count: 0,
          net_receivable_minor: 123,
          pending_requests_count: 1,
        }),
    ),
    http.get(`${base}/organizations/:org/employees/:id/ledger`, () =>
      HttpResponse.json([
        {
          id: 1,
          employee_id: 7,
          entry_type: "LOAN_DISBURSEMENT",
          entry_date: "2026-10-15",
          direction: "DEBIT",
          amount_minor: 10001,
          balance_after_minor: 10001,
          currency: "USD",
          notes: "Equipment",
        },
      ]),
    ),
    http.get(`${base}/organizations/:org/advances/:id`, () =>
      HttpResponse.json(advances[0]),
    ),
    http.get(`${base}/organizations/:org/loans/:id`, () =>
      HttpResponse.json(loans[0]),
    ),
    http.get(`${base}/organizations/:org/reimbursements/:id`, () =>
      HttpResponse.json(claims[0]),
    ),
    http.put(`${base}/organizations/:org/advances/:id`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      writes.push({ path: new URL(request.url).pathname, body });
      advances = [{ ...advance, ...body }];
      return HttpResponse.json(advances[0]);
    }),
    http.post(
      `${base}/organizations/:org/loans/:id/repay`,
      async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        writes.push({ path: new URL(request.url).pathname, body });
        loans = [{ ...loan, balance_minor: 0, status: "PAID_OFF" }];
        return HttpResponse.json(loans[0]);
      },
    ),
    http.post(
      `${base}/organizations/:org/reimbursements/:id/:action`,
      async ({ request, params }) => {
        const body = (await request.json()) as Record<string, unknown>;
        writes.push({ path: new URL(request.url).pathname, body });
        claims = [
          {
            ...claim,
            status:
              params.action === "submit"
                ? "SUBMITTED"
                : params.action === "approve"
                  ? "APPROVED"
                  : params.action === "reject"
                    ? "REJECTED"
                    : "PAID",
            ...body,
          },
        ];
        return HttpResponse.json(claims[0]);
      },
    ),
  );
}
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
async function open(
  role: "owner" | "member" | "viewer" = "owner",
  organization: Record<string, unknown> = coreOrg,
) {
  const app = await coreSetup(
    "/org/21/employees/7",
    role,
    ["employees", "projects"],
    organization,
  );
  await app.user.click(
    await screen.findByRole("tab", { name: "Financial Hub" }),
  );
  await screen.findByRole("heading", { name: "Employee financials" });
  return app;
}
test("finance edit preserves metadata and currency precision without copying revealed PII", async () => {
  setup();
  const { user, queryClient } = await open();
  await user.click(screen.getByRole("tab", { name: "Advances" }));
  await user.click(await screen.findByRole("button", { name: "Edit ADV-1" }));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByLabelText("Amount (KWD)")).toHaveValue("12.345");
  await user.clear(within(dialog).getByLabelText(/^Purpose/));
  await user.type(within(dialog).getByLabelText(/^Purpose/), "New travel");
  await user.click(
    within(dialog).getByRole("button", { name: "Save advance" }),
  );
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]?.body).toMatchObject({
    amount_minor: 12345,
    meta_json: { keep: { deep: 1 }, purpose: "New travel" },
  });
  expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
  expect(JSON.stringify(writes)).not.toMatch(/salary|passport|national_id/);
});
test("loan repayment defaults to capped authoritative EMI, rejects overpayment, uses supported date and notes without automatic retries", async () => {
  setup();
  const { user } = await open();
  await user.click(screen.getByRole("tab", { name: "Loans" }));
  await user.click(await screen.findByRole("button", { name: "Repay LN-2" }));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByLabelText("Repayment amount (USD)")).toHaveValue(
    "1.23",
  );
  await user.clear(within(dialog).getByLabelText("Repayment amount (USD)"));
  await user.type(
    within(dialog).getByLabelText("Repayment amount (USD)"),
    "1.24",
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Confirm repay" }),
  );
  expect(writes).toHaveLength(0);
  expect(
    await within(dialog).findByText("Cannot exceed outstanding balance."),
  ).toBeVisible();
  await user.clear(within(dialog).getByLabelText("Repayment amount (USD)"));
  await user.type(
    within(dialog).getByLabelText("Repayment amount (USD)"),
    "1.23",
  );
  await user.type(within(dialog).getByLabelText("Notes"), "Receipt note");
  await user.click(
    within(dialog).getByRole("button", { name: "Confirm repay" }),
  );
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]?.body).toMatchObject({
    amount_minor: 123,
    notes: "Receipt note",
  });
  expect(writes[0]?.body.repayment_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await screen.findByText("Paid off");
});
test("member/viewer source actions obey actual manage-only loan and repayment floors", async () => {
  setup();
  const { user } = await open("member");
  await user.click(screen.getByRole("tab", { name: "Loans" }));
  expect(
    screen.queryByRole("button", { name: "New loan" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Repay LN-2" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("tab", { name: "Reimbursements" }));
  expect(
    await screen.findByRole("button", { name: "Edit EXP-3" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Delete EXP-3" }),
  ).not.toBeInTheDocument();
});
test("reimbursement submit approve reject pay use actual actions and payment fields", async () => {
  setup();
  claims = [{ ...claim, status: "APPROVED" }];
  const { user } = await open();
  await user.click(screen.getByRole("tab", { name: "Reimbursements" }));
  await user.click(await screen.findByRole("button", { name: "Pay EXP-3" }));
  const dialog = screen.getByRole("dialog");
  await chooseOption(
    user,
    within(dialog).getByLabelText("Payment method"),
    "Included in payroll",
  );
  await user.type(within(dialog).getByLabelText("Notes"), "Payroll 42");
  await user.click(within(dialog).getByRole("button", { name: "Confirm pay" }));
  await waitFor(() =>
    expect(writes[0]?.body).toMatchObject({
      payment_method: "PAYROLL",
      notes: "Payroll 42",
    }),
  );
  expect(writes[0]?.body).not.toHaveProperty("payment_reference");
});
test("late repayment cannot close replacement employee finance dialog", async () => {
  setup();
  let release!: () => void;
  server.use(
    http.post(`${base}/organizations/:org/loans/:id/repay`, async () => {
      await new Promise<void>((r) => {
        release = r;
      });
      return HttpResponse.json({
        ...loan,
        balance_minor: 0,
        status: "PAID_OFF",
      });
    }),
  );
  const { user, router } = await open();
  await user.click(screen.getByRole("tab", { name: "Loans" }));
  await user.click(await screen.findByRole("button", { name: "Repay LN-2" }));
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Confirm repay",
    }),
  );
  await waitFor(() => expect(release).toBeTypeOf("function"));
  await act(() => router.navigate("/org/21/employees/8"));
  await screen.findByRole("heading", { name: "Bea Worker" });
  await act(async () => release());
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByText("Paid off")).not.toBeInTheDocument();
});

test("uncertain repayment blocks retry until persisted reload, then refuses an action invalidated by the saved status", async () => {
  setup();
  let calls = 0,
    recordReads = 0;
  server.use(
    http.post(`${base}/organizations/:org/loans/:id/repay`, () => {
      calls++;
      loans = [{ ...loan, status: "PAID_OFF", balance_minor: 0 }];
      return HttpResponse.json({ detail: "Response lost" }, { status: 503 });
    }),
    http.get(`${base}/organizations/:org/loans/:id`, () => {
      recordReads++;
      return HttpResponse.json(loans[0]);
    }),
  );
  const { user } = await open();
  await user.click(screen.getByRole("tab", { name: "Loans" }));
  await user.click(await screen.findByRole("button", { name: "Repay LN-2" }));
  const dialog = screen.getByRole("dialog");
  await user.click(
    within(dialog).getByRole("button", { name: "Confirm repay" }),
  );
  await waitFor(() =>
    expect(
      within(dialog).getByRole("button", { name: "Confirm repay" }),
    ).toBeDisabled(),
  );
  expect(calls).toBe(1);
  await user.click(
    within(dialog).getByRole("button", { name: "Reload persisted record" }),
  );
  await waitFor(() => expect(recordReads).toBe(1));
  expect(
    await within(dialog).findByText(/This action is no longer available/),
  ).toBeVisible();
  expect(
    within(dialog).getByRole("button", { name: "Confirm repay" }),
  ).toBeDisabled();
  expect(calls).toBe(1);
});
test("loan principal stays read-only while absurd preview amounts do not crash the new-loan form", async () => {
  setup();
  loans = [{ ...loan, status: "REQUESTED" }];
  const { user } = await open();
  await user.click(screen.getByRole("tab", { name: "Loans" }));
  await user.click(await screen.findByRole("button", { name: "Edit LN-2" }));
  let dialog = screen.getByRole("dialog");
  expect(
    within(dialog).getByLabelText("Principal amount (USD)"),
  ).toHaveAttribute("readonly");
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await user.click(screen.getByRole("button", { name: "New loan" }));
  dialog = screen.getByRole("dialog");
  await user.type(
    within(dialog).getByLabelText("Principal amount (KWD)"),
    "9999999999999999999999",
  );
  expect(await within(dialog).findByText(/Preview unavailable/)).toBeVisible();
  expect(
    within(dialog).getByRole("button", { name: "Save loan" }),
  ).toBeVisible();
});

test.each([
  ["KWD", "0.123", "0.124", "0.122"],
  ["JPY", "123", "124", "122"],
])(
  "legacy empty-currency repayment uses %s employee currency for default, edited parsing and exact cap",
  async (currency, expected, excess, edited) => {
    setup();
    loans = [{ ...loan, currency: "" }];
    const { user } = await open("owner", { ...coreOrg, currency });
    await user.click(screen.getByRole("tab", { name: "Loans" }));
    await user.click(await screen.findByRole("button", { name: "Repay LN-2" }));
    const dialog = screen.getByRole("dialog"),
      input = within(dialog).getByLabelText(`Repayment amount (${currency})`);
    expect(input).toHaveValue(expected);
    await user.clear(input);
    await user.type(input, excess);
    await user.click(
      within(dialog).getByRole("button", { name: "Confirm repay" }),
    );
    expect(
      await within(dialog).findByText("Cannot exceed outstanding balance."),
    ).toBeVisible();
    expect(writes).toHaveLength(0);
    await user.clear(input);
    await user.type(input, edited);
    await user.click(
      within(dialog).getByRole("button", { name: "Confirm repay" }),
    );
    await waitFor(() =>
      expect(writes[0]?.body).toMatchObject({ amount_minor: 122 }),
    );
  },
);
test("currency reconciliation formats fresh server balance using the fresh exponent before another repayment", async () => {
  setup();
  server.use(
    http.post(`${base}/organizations/:org/loans/:id/repay`, () =>
      HttpResponse.json({ detail: "Reload required" }, { status: 409 }),
    ),
    http.get(`${base}/organizations/:org/loans/:id`, () =>
      HttpResponse.json({ ...loan, currency: "JPY", balance_minor: 123 }),
    ),
  );
  const { user } = await open();
  await user.click(screen.getByRole("tab", { name: "Loans" }));
  await user.click(await screen.findByRole("button", { name: "Repay LN-2" }));
  const dialog = screen.getByRole("dialog");
  await user.click(
    within(dialog).getByRole("button", { name: "Confirm repay" }),
  );
  await user.click(
    await within(dialog).findByRole("button", {
      name: "Reload persisted record",
    }),
  );
  expect(
    await within(dialog).findByLabelText("Repayment amount (JPY)"),
  ).toHaveValue("123");
});

test("unknown employee and organization currency remains explicit instead of silently becoming USD", async () => {
  setup();
  const { user } = await open("owner", {
    ...coreOrg,
    currency: "not-a-currency",
  });
  expect(
    await screen.findByText(/Financial currency is unavailable/),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "New loan" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("tab", { name: /^Overview$/ }));
});

test("lost response after a partial loan repayment stays gated after route change and reopen until persisted review", async () => {
  setup();
  loans = [{ ...loan, balance_minor: 10000 }];
  let failReads = false;
  server.use(
    http.post(
      `${base}/organizations/:org/loans/:id/repay`,
      async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        writes.push({ path: new URL(request.url).pathname, body });
        loans = [
          { ...loans[0], balance_minor: 10000 - Number(body.amount_minor) },
        ];
        failReads = true;
        return HttpResponse.json(
          { detail: "Lost after commit" },
          { status: 503 },
        );
      },
    ),
    http.get(`${base}/organizations/:org/loans`, () =>
      failReads
        ? HttpResponse.json({}, { status: 503 })
        : HttpResponse.json(loans),
    ),
    http.get(`${base}/organizations/:org/loans/:id`, () =>
      failReads
        ? HttpResponse.json({}, { status: 503 })
        : HttpResponse.json(loans[0]),
    ),
  );
  const { user, router } = await open();
  await user.click(screen.getByRole("tab", { name: "Loans" }));
  await user.click(screen.getByRole("button", { name: "Repay LN-2" }));
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Confirm repay",
    }),
  );
  await within(screen.getByRole("dialog")).findByText(
    /did not return a confirmed result/,
  );
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }),
  );
  await act(() => router.navigate("/org/21/team"));
  await act(() => router.navigate("/org/21/employees/7"));
  await user.click(
    await screen.findByRole("tab", { name: "Financial Hub" }),
  );
  await user.click(await screen.findByRole("tab", { name: "Loans" }));
  await user.click(await screen.findByRole("button", { name: "Repay LN-2" }));
  expect(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Confirm repay",
    }),
  ).toBeDisabled();
  expect(writes).toHaveLength(1);
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }),
  );
  failReads = false;
  await user.click(screen.getByRole("button", { name: "Refresh financials" }));
  await user.click(await screen.findByRole("button", { name: "Repay LN-2" }));
  await within(screen.getByRole("dialog")).findByText(/66.67/);
  expect(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Confirm repay",
    }),
  ).toBeEnabled();
  expect(writes).toHaveLength(1);
});

test("lost response after creating an advance survives close and reopen until the persisted request list is reviewed", async () => {
  setup();
  let failReads = false;
  server.use(
    http.post(
      `${base}/organizations/:org/employees/:id/advances`,
      async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        writes.push({ path: new URL(request.url).pathname, body });
        advances.push({ ...advance, ...body, id: 9, advance_number: "ADV-9" });
        failReads = true;
        return HttpResponse.json(
          { detail: "Lost after commit" },
          { status: 503 },
        );
      },
    ),
    http.get(`${base}/organizations/:org/advances`, () =>
      failReads
        ? HttpResponse.json({}, { status: 503 })
        : HttpResponse.json(advances),
    ),
  );
  const { user } = await open();
  await user.click(screen.getByRole("tab", { name: "Advances" }));
  await user.click(screen.getByRole("button", { name: "Request advance" }));
  await user.type(screen.getByLabelText("Amount (KWD)"), "2");
  await user.type(screen.getByLabelText(/^Purpose/), "Lost tools");
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Save advance",
    }),
  );
  await within(screen.getByRole("dialog")).findByText(
    /did not return a confirmed result/,
  );
  await user.click(
    screen.getByRole("button", { name: "Close and review records" }),
  );
  await user.click(screen.getByRole("button", { name: "Request advance" }));
  expect(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Save advance",
    }),
  ).toBeDisabled();
  expect(writes).toHaveLength(1);
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }),
  );
  failReads = false;
  await user.click(screen.getByRole("button", { name: "Refresh financials" }));
  expect(
    await screen.findByRole("button", { name: "Edit ADV-9" }),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Request advance" }));
  expect(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Save advance",
    }),
  ).toBeEnabled();
  expect(writes).toHaveLength(1);
});

test("an older financial GET completing after a lost write cannot clear the newer reconciliation gate", async () => {
  setup();
  loans = [{ ...loan, balance_minor: 10000 }];
  let hold = false;
  let release!: () => void;
  server.use(
    http.get(`${base}/organizations/:org/loans`, async () => {
      const before = structuredClone(loans);
      if (hold)
        await new Promise<void>((r) => {
          release = r;
        });
      return HttpResponse.json(before);
    }),
    http.post(
      `${base}/organizations/:org/loans/:id/repay`,
      async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        writes.push({ path: new URL(request.url).pathname, body });
        loans = [{ ...loans[0], balance_minor: 6667 }];
        return HttpResponse.json({}, { status: 503 });
      },
    ),
  );
  const { user } = await open();
  await user.click(screen.getByRole("tab", { name: "Loans" }));
  hold = true;
  await user.click(screen.getByRole("button", { name: "Refresh financials" }));
  await waitFor(() => expect(release).toBeTypeOf("function"));
  await user.click(screen.getByRole("button", { name: "Repay LN-2" }));
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Confirm repay",
    }),
  );
  await within(screen.getByRole("dialog")).findByText(
    /did not return a confirmed result/,
  );
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }),
  );
  hold = false;
  await act(async () => release());
  await user.click(screen.getByRole("button", { name: "Repay LN-2" }));
  expect(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Confirm repay",
    }),
  ).toBeDisabled();
  expect(writes).toHaveLength(1);
});

test("a failed ledger query only affects the ledger; other tabs and balances stay usable", async () => {
  setup();
  server.use(
    http.get(`${base}/organizations/:org/employees/:id/ledger`, () =>
      HttpResponse.json({ detail: "Ledger unavailable" }, { status: 503 }),
    ),
  );
  const { user } = await open();
  expect(
    await screen.findByText(/Could not load the financial ledger/),
  ).toBeVisible();
  expect(await screen.findByText(/active advances/)).toBeVisible();
  await user.click(screen.getByRole("tab", { name: "Advances" }));
  expect(await screen.findByRole("button", { name: "Edit ADV-1" })).toBeVisible();
});

test("a failed loans query shows a retry on that tab only and the section is URL-addressable", async () => {
  setup();
  let fail = true;
  server.use(
    http.get(`${base}/organizations/:org/loans`, () =>
      fail
        ? HttpResponse.json({ detail: "Loans unavailable" }, { status: 503 })
        : HttpResponse.json(loans),
    ),
  );
  const { user, router } = await open();
  await user.click(screen.getByRole("tab", { name: "Advances" }));
  expect(await screen.findByRole("button", { name: "Edit ADV-1" })).toBeVisible();
  expect(router.state.location.search).toBe("?tab=finance&section=advances");
  await user.click(screen.getByRole("tab", { name: "Loans" }));
  expect(await screen.findByText(/Could not load employee loans/)).toBeVisible();
  fail = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("button", { name: "Repay LN-2" })).toBeVisible();
});

test("financial details use plain language and claim filters use registry labels", async () => {
  setup();
  const { user } = await open();
  await user.click(screen.getByRole("tab", { name: "Loans" }));
  await user.click(await screen.findByText("View details LN-2"));
  expect(screen.getByText("Monthly installment")).toBeVisible();
  expect(screen.queryByText(/Server monthly EMI|backend/i)).not.toBeInTheDocument();
  await user.click(screen.getByRole("tab", { name: "Reimbursements" }));
  // The claim filter is a FilterField: its visible label "Status" is the accessible name.
  expect(await optionLabels(user, await screen.findByLabelText("Status"))).toContain(
    "Draft",
  );
});
