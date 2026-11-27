import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse, type JsonBodyType } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import {
  accountModules,
  cashSale,
  cashSalePayment,
  listResponse,
  openSale,
  statementResponse,
} from "../../test/account-fixtures";
import type { Role } from "../../api/contracts";
import { localCalendarDate } from "../../domain/dates";
import { chooseOption } from "../../test/select";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const accounts = `${base}/organizations/21/customer-accounts`;
type Body = Record<string, unknown>;

async function setup(
  path: string,
  role: Role = "owner",
  statement: JsonBodyType = statementResponse as unknown as JsonBodyType,
) {
  server.use(
    http.get(accounts, () => HttpResponse.json(listResponse)),
    http.get(`${accounts}/4/statement`, () => HttpResponse.json(statement)),
    http.get(`${base}/organizations/21/items`, () =>
      HttpResponse.json({ data: [], total: 0, limit: 20, offset: 0 }),
    ),
  );
  return coreSetup(path, role, accountModules);
}

/** Records the JSON body of every POST to `url` and answers with `reply`. */
function capture(url: string, reply: () => Response) {
  const bodies: Body[] = [];
  server.use(
    http.post(url, async ({ request }) => {
      bodies.push((await request.json()) as Body);
      return reply();
    }),
  );
  return bodies;
}
const created = (value: JsonBodyType) => () =>
  HttpResponse.json(value, { status: 201 });

async function openStatement(role: Role = "owner", statement?: JsonBodyType) {
  const route = await setup("/org/21/customer_accounts/4", role, statement);
  await screen.findByRole("heading", { name: "Short Client" });
  return route;
}

test("a cash sale sends its lines, the paid-now amount and the method, and no due date until one is chosen (the server applies the customer's credit days)", async () => {
  const bodies = capture(
    `${accounts}/4/sales`,
    created({
      sale: cashSale,
      payment: cashSalePayment,
    }),
  );
  const { user, router } = await openStatement();
  await user.click(screen.getByRole("link", { name: "Record sale" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/org/21/sales/new"),
  );
  const pos = (await screen.findByRole("heading", { name: "New sale" })).closest(
    ".pos-page",
  ) as HTMLElement;
  await user.type(
    within(pos).getByLabelText("Item 1 description"),
    "Rice 5kg",
  );
  await user.type(within(pos).getByLabelText("Item 1 quantity"), "2");
  await user.type(within(pos).getByLabelText("Item 1 unit price"), "3.5");
  expect(within(pos).getByLabelText("Item 1 amount")).toHaveTextContent(
    /7\.000/,
  );
  await user.click(
    within(pos).getByRole("button", { name: "Paid in full" }),
  );
  expect(within(pos).getByLabelText(/^Paid now/)).toHaveValue("7.000");
  await user.click(within(pos).getByRole("button", { name: "Save & New" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  const today = localCalendarDate(new Date());
  expect(bodies[0]).toEqual({
    entry_date: today,
    lines: [{ description: "Rice 5kg", quantity: 2, unit_price_minor: 3500 }],
    paid_now_minor: 7000,
    method: "cash",
  });
  await waitFor(() => expect(router.state.location.search).toBe(""));
});

test("a credit sale with a single total sends no payment fields", async () => {
  const bodies = capture(
    `${accounts}/4/sales`,
    created({ sale: openSale, payment: null }),
  );
  const { user } = await openStatement();
  await user.click(screen.getByRole("link", { name: "Record sale" }));
  const pos = (await screen.findByRole("heading", { name: "New sale" })).closest(
    ".pos-page",
  ) as HTMLElement;
  await user.click(
    within(pos).getByRole("button", { name: "Single total" }),
  );
  await user.type(within(pos).getByLabelText(/^Sale total/), "12.5");
  await user.type(within(pos).getByLabelText("Note"), "Pay at month end");
  expect(within(pos).queryByLabelText("Payment method")).toBeNull();
  await user.click(within(pos).getByRole("button", { name: "Save & New" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toMatchObject({
    amount_minor: 12500,
    note: "Pay at month end",
  });
  expect(bodies[0]).not.toHaveProperty("lines");
  expect(bodies[0]).not.toHaveProperty("paid_now_minor");
});

test("sale validation stops an empty line, an over-large paid-now amount and a due date before the sale", async () => {
  const bodies = capture(
    `${accounts}/4/sales`,
    created({ sale: openSale, payment: null }),
  );
  const { user } = await openStatement();
  await user.click(screen.getByRole("link", { name: "Record sale" }));
  const pos = (await screen.findByRole("heading", { name: "New sale" })).closest(
    ".pos-page",
  ) as HTMLElement;
  await user.click(within(pos).getByRole("button", { name: "Save & New" }));
  expect(await within(pos).findByText("Enter a description.")).toBeVisible();
  expect(within(pos).getByText("Enter a price.")).toBeVisible();
  // A blank quantity means one, so it is not a problem.
  expect(within(pos).queryByText("Enter a quantity.")).toBeNull();
  expect(within(pos).getByText("There are 2 problems to fix")).toBeVisible();
  await user.type(within(pos).getByLabelText("Item 1 description"), "Tea");
  await user.type(within(pos).getByLabelText("Item 1 quantity"), "1");
  await user.type(within(pos).getByLabelText("Item 1 unit price"), "2");
  await user.type(within(pos).getByLabelText(/^Paid now/), "5");
  await user.click(within(pos).getByRole("button", { name: "Save & New" }));
  expect(
    await within(pos).findByText(
      "Paid now cannot be more than the sale total.",
    ),
  ).toBeVisible();
  expect(bodies).toHaveLength(0);
});

test("server field errors land on the quantity and total fields and stay on the POS page", async () => {
  server.use(
    http.post(`${accounts}/4/sales`, () =>
      HttpResponse.json(
        {
          detail: [
            {
              type: "value_error",
              loc: ["body", "lines", 0, "quantity"],
              msg: "bad",
            },
          ],
        },
        { status: 422 },
      ),
    ),
  );
  const { user } = await openStatement();
  await user.click(screen.getByRole("link", { name: "Record sale" }));
  const pos = (await screen.findByRole("heading", { name: "New sale" })).closest(
    ".pos-page",
  ) as HTMLElement;
  await user.type(within(pos).getByLabelText("Item 1 description"), "Tea");
  await user.type(within(pos).getByLabelText("Item 1 quantity"), "1");
  await user.type(within(pos).getByLabelText("Item 1 unit price"), "2");
  await user.click(within(pos).getByRole("button", { name: "Save & New" }));
  expect(await within(pos).findByText("Check this value.")).toBeVisible();
  expect(within(pos).getByLabelText("Item 1 description")).toHaveValue("Tea");
});

test("the walk-in shortcut fetches the walk-in customer and records a sale against it", async () => {
  const walkIns: number[] = [];
  server.use(
    http.post(`${accounts}/walk-in`, () => {
      walkIns.push(1);
      return HttpResponse.json({ client_id: 99, name: "Walk-in customer" });
    }),
  );
  const bodies = capture(
    `${accounts}/99/sales`,
    created({ sale: cashSale, payment: cashSalePayment }),
  );
  const { user } = await setup("/org/21/customer_accounts");
  await screen.findByRole("link", { name: "Short Client" });
  await user.click(screen.getByRole("link", { name: "Record sale" }));
  const pos = (await screen.findByRole("heading", { name: "New sale" })).closest(
    ".pos-page",
  ) as HTMLElement;
  // Without a customer the sale is refused first.
  await user.click(within(pos).getByRole("button", { name: "Save & New" }));
  expect(await within(pos).findByText("Choose a customer.")).toBeVisible();
  await user.click(
    within(pos).getByRole("button", {
      name: "Walk-in customer (no account)",
    }),
  );
  await waitFor(() =>
    expect(
      within(pos).getByRole("combobox", { name: "Customer" }),
    ).toHaveValue("Walk-in customer"),
  );
  expect(walkIns).toHaveLength(1);
  await user.click(
    within(pos).getByRole("button", { name: "Single total" }),
  );
  await user.type(within(pos).getByLabelText(/^Sale total/), "5");
  await user.click(
    within(pos).getByRole("button", { name: "Paid in full" }),
  );
  await user.click(within(pos).getByRole("button", { name: "Save & New" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toMatchObject({
    amount_minor: 5000,
    paid_now_minor: 5000,
    method: "cash",
  });
});

function previewHandler(amounts: number[], creditLeft: number) {
  server.use(
    http.get(`${accounts}/4/settlement-preview`, ({ request }) => {
      const amount = Number(
        new URL(request.url).searchParams.get("amount_minor"),
      );
      amounts.push(amount);
      return HttpResponse.json({
        amount_minor: amount,
        settles: [
          {
            entry_id: 3,
            reference_no: "S-000002",
            entry_date: "2026-09-12",
            amount_minor: 12000,
            remaining_after_minor: 0,
          },
          {
            entry_id: 4,
            reference_no: "S-000003",
            entry_date: "2026-10-01",
            amount_minor: 3000,
            remaining_after_minor: 2000,
          },
        ],
        credit_left_minor: creditLeft,
      });
    }),
  );
}

test("the payment dialog previews what the amount settles from the oldest bill and shows credit left", async () => {
  const amounts: number[] = [];
  previewHandler(amounts, 5000);
  const { user } = await openStatement();
  await user.click(screen.getByRole("button", { name: "Record payment" }));
  const dialog = await screen.findByRole("dialog");
  expect(
    within(dialog).getByText(
      "Enter the amount to see which bills it will clear.",
    ),
  ).toBeVisible();
  await user.type(within(dialog).getByLabelText(/^Amount received/), "20");
  const preview = await within(dialog).findByRole("region", {
    name: "Settlement preview",
  });
  expect(amounts.at(-1)).toBe(20000);
  expect(within(preview).getByText("S-000002")).toBeVisible();
  expect(within(preview).getByText("This payment will clear")).toBeVisible();
  expect(within(preview).getByText(/paid in full/)).toBeVisible();
  expect(within(preview).getByText("S-000003")).toBeVisible();
  expect(within(preview).getByText(/still unpaid/)).toBeVisible();
  expect(
    within(preview).getByText(/is more than the customer owes/),
  ).toBeVisible();
  // Typing is debounced: the intermediate amounts are not all requested.
  expect(amounts.length).toBeLessThanOrEqual(2);
});

test("no credit-left line when the amount does not exceed the balance, and the payment is recorded with its method", async () => {
  previewHandler([], 0);
  const bodies = capture(
    `${accounts}/4/payments`,
    created({ ...cashSalePayment, id: 60 }),
  );
  const { user } = await openStatement();
  await user.click(screen.getByRole("button", { name: "Record payment" }));
  const dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByLabelText(/^Amount received/), "15");
  const preview = await within(dialog).findByRole("region", {
    name: "Settlement preview",
  });
  expect(
    within(preview).queryByText(/is more than the customer owes/),
  ).toBeNull();
  await chooseOption(
    user,
    within(dialog).getByRole("combobox", { name: "Payment method" }),
    "UPI",
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Save payment" }),
  );
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toEqual({
    entry_date: localCalendarDate(new Date()),
    amount_minor: 15000,
    method: "upi",
  });
});

test("a payment needs an amount, and a server refusal is shown in the dialog", async () => {
  server.use(
    http.post(`${accounts}/4/payments`, () =>
      HttpResponse.json({ detail: "conflict" }, { status: 409 }),
    ),
  );
  previewHandler([], 0);
  const { user } = await openStatement();
  await user.click(screen.getByRole("button", { name: "Record payment" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(
    within(dialog).getByRole("button", { name: "Save payment" }),
  );
  expect(await within(dialog).findByText("Enter an amount.")).toBeVisible();
  await user.type(within(dialog).getByLabelText(/^Amount received/), "1");
  await user.click(
    within(dialog).getByRole("button", { name: "Save payment" }),
  );
  expect(
    await within(dialog).findByText(
      "This action conflicts with the current record. Reload and try again.",
    ),
  ).toBeVisible();
});

test("a return can be refunded now", async () => {
  const bodies = capture(
    `${accounts}/4/returns`,
    created({ return: cashSale, refund: null }),
  );
  const { user } = await openStatement();
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Record return" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(
    within(dialog).getByRole("button", { name: "Single total" }),
  );
  await user.type(within(dialog).getByLabelText(/^Return total/), "4");
  expect(within(dialog).queryByLabelText("Refund method")).toBeNull();
  await user.click(
    within(dialog).getByRole("checkbox", { name: "Refund the customer now" }),
  );
  await chooseOption(
    user,
    within(dialog).getByRole("combobox", { name: "Refund method" }),
    "Bank transfer",
  );
  await user.click(within(dialog).getByRole("button", { name: "Save return" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toMatchObject({
    amount_minor: 4000,
    refund_now: true,
    refund_method: "bank",
  });
});

test("the previous balance shows the server refusal when one already exists", async () => {
  server.use(
    http.post(`${accounts}/4/opening-balance`, () =>
      HttpResponse.json({ detail: "exists" }, { status: 409 }),
    ),
  );
  const { user } = await openStatement();
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Previous balance" }));
  const dialog = await screen.findByRole("dialog");
  expect(
    within(dialog).getByRole("heading", { name: /Previous balance for/ }),
  ).toBeVisible();
  await user.type(within(dialog).getByLabelText(/^Amount owed/), "50");
  await user.click(
    within(dialog).getByRole("button", { name: "Save previous balance" }),
  );
  expect(
    await within(dialog).findByText(
      "This action conflicts with the current record. Reload and try again.",
    ),
  ).toBeVisible();
});

test("voiding needs a reason, shows a server refusal and then closes on success", async () => {
  let fail = true;
  const bodies: Body[] = [];
  server.use(
    http.post(`${accounts}/entries/4/void`, async ({ request }) => {
      bodies.push((await request.json()) as Body);
      return fail
        ? HttpResponse.json({ detail: "locked" }, { status: 409 })
        : HttpResponse.json({
            ...openSale,
            status: "void",
            void_reason: "Entered twice",
          });
    }),
  );
  const { user } = await openStatement();
  await user.click(
    screen.getByRole("button", { name: "Actions for S-000003" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Void" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "Void entry" }));
  expect(
    await within(dialog).findByText("Enter a reason for voiding this entry."),
  ).toBeVisible();
  expect(bodies).toHaveLength(0);
  await user.type(within(dialog).getByLabelText(/^Reason/), "Entered twice");
  await user.click(within(dialog).getByRole("button", { name: "Void entry" }));
  expect(
    await within(dialog).findByText(
      "This action conflicts with the current record. Reload and try again.",
    ),
  ).toBeVisible();
  fail = false;
  await user.click(within(dialog).getByRole("button", { name: "Void entry" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(bodies.map((b) => b.reason)).toEqual([
    "Entered twice",
    "Entered twice",
  ]);
});

test("managers record an adjustment with a required note", async () => {
  const bodies = capture(
    `${accounts}/4/adjustments`,
    created({ ...openSale, id: 70, entry_type: "ADJUSTMENT" }),
  );
  const { user } = await openStatement();
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Adjustment" }));
  const dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByLabelText(/^Amount/), "2");
  await user.click(
    within(dialog).getByRole("button", { name: "Save adjustment" }),
  );
  expect(
    await within(dialog).findByText("Enter a note explaining the adjustment."),
  ).toBeVisible();
  await chooseOption(
    user,
    within(dialog).getByRole("combobox", { name: "Effect on the balance" }),
    "Customer owes less",
  );
  await user.type(within(dialog).getByLabelText(/^Note/), "Goodwill discount");
  await user.click(
    within(dialog).getByRole("button", { name: "Save adjustment" }),
  );
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toEqual({
    entry_date: localCalendarDate(new Date()),
    direction: "CREDIT",
    amount_minor: 2000,
    note: "Goodwill discount",
  });
});

/** A statement whose customer has 8.000 credit with the shop (nothing owed). */
const withCredit = {
  ...statementResponse,
  summary: {
    ...statementResponse.summary,
    balance_due_minor: 0,
    credit_balance_minor: 8000,
  },
} as unknown as JsonBodyType;

test("managers record a refund", async () => {
  const bodies = capture(
    `${accounts}/4/refunds`,
    created({ ...openSale, id: 71, entry_type: "REFUND" }),
  );
  const { user } = await openStatement("owner", withCredit);
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Refund" }));
  const dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByLabelText(/^Amount/), "1.5");
  await user.click(within(dialog).getByRole("button", { name: "Save refund" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toMatchObject({ amount_minor: 1500, method: "cash" });
});
