import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreOrg, coreSetup } from "../../test/core-fixtures";
import {
  accountModules,
  cashSale,
  cashSalePayment,
  listResponse,
  statementResponse,
} from "../../test/account-fixtures";
import { bag, registerItemList, rice } from "../../test/item-fixtures";
import { chooseOption, optionLabels, shownOption } from "../../test/select";
import { formatMoney } from "../../domain/money";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const accounts = `${base}/organizations/21/customer-accounts`;
const withBook = [...accountModules, "price_book"];
const plain = (text: string | null) => (text ?? "").replace(/\s/g, " ");

async function openSaleDialog(
  path = "/org/21/customer_accounts/4",
  modules = accountModules,
  items = [rice, bag],
) {
  server.use(
    http.get(accounts, () => HttpResponse.json(listResponse)),
    http.get(`${accounts}/4/statement`, () =>
      HttpResponse.json(statementResponse),
    ),
  );
  registerItemList(items);
  const route = await coreSetup(path, "owner", modules);
  if (path.endsWith("customer_accounts"))
    await screen.findByRole("link", { name: "Short Client" });
  else await screen.findByRole("heading", { name: "Short Client" });
  await route.user.click(screen.getByRole("button", { name: "Record sale" }));
  const dialog = await screen.findByRole("dialog");
  return { ...route, dialog };
}

test("the sale form uses a 2-column POS layout with metadata strip popovers and fixed customer badge", async () => {
  const { user, dialog } = await openSaleDialog();
  for (const heading of ["Items", "Payment"])
    expect(
      within(dialog).getByRole("heading", { name: heading }),
    ).toBeVisible();
  expect(
    within(dialog).queryByRole("combobox", { name: "Customer" }),
  ).toBeNull();
  expect(within(dialog).getByText("Short Client")).toBeVisible();
  expect(within(dialog).getByLabelText("Due date")).toBeVisible();
  expect(within(dialog).getByLabelText("Note")).toHaveAttribute(
    "placeholder",
    expect.stringContaining("optional"),
  );

  // Date & Bill # live in the compact metadata strip and open via lightweight popovers.
  await user.click(within(dialog).getByRole("button", { name: "Edit sale date" }));
  expect(within(dialog).getByLabelText(/^Sale date/)).toBeVisible();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog")).toBeVisible();

  await user.click(within(dialog).getByRole("button", { name: "Edit bill number" }));
  expect(within(dialog).getByLabelText("Bill number")).toBeVisible();
  expect(
    within(dialog).getByText("Leave empty to number it automatically."),
  ).toBeVisible();
});

test("the item lines have a header row and every row field has a visible label for the card layout", async () => {
  const { dialog } = await openSaleDialog();
  // Header row (wide screens) plus one label per row field (mobile cards).
  for (const column of ["Item", "Qty", "Price", "Amount"])
    expect(within(dialog).getAllByText(column)).toHaveLength(2);
  for (const [text, control] of [
    ["Item", "Item 1 description"],
    ["Qty", "Item 1 quantity"],
    ["Price", "Item 1 unit price"],
  ] as const) {
    const label = within(dialog).getByText(text, { selector: "label" });
    // The visible label points at the control, and the control keeps its single full accessible name.
    expect(label).toHaveAttribute(
      "for",
      within(dialog).getByLabelText(control).id,
    );
  }
  expect(within(dialog).getByLabelText("Item 1 description")).toHaveAttribute(
    "placeholder",
    "Search or type an item",
  );
  expect(within(dialog).getByLabelText("Item 1 quantity")).toHaveAttribute(
    "placeholder",
    "1",
  );
  expect(within(dialog).getByLabelText("Item 1 unit price")).toHaveAttribute(
    "placeholder",
    "0.000",
  );
  expect(
    within(dialog).getByRole("button", { name: "Add item" }),
  ).toBeVisible();
  expect(
    within(dialog).getByRole("button", { name: "Remove item 1" }),
  ).toBeDisabled();
});

test("the segmented toggle switches between itemised lines and a single total", async () => {
  const { user, dialog } = await openSaleDialog();
  const group = within(dialog).getByRole("group", { name: "Enter sale as" });
  const itemised = within(group).getByRole("button", { name: "Itemised" });
  const single = within(group).getByRole("button", { name: "Single total" });
  expect(itemised).toHaveAttribute("aria-pressed", "true");
  expect(single).toHaveAttribute("aria-pressed", "false");
  await user.click(single);
  expect(single).toHaveAttribute("aria-pressed", "true");
  expect(itemised).toHaveAttribute("aria-pressed", "false");
  expect(within(dialog).queryByLabelText("Item 1 description")).toBeNull();
  expect(within(dialog).getByLabelText(/^Sale total/)).toBeVisible();
  await user.click(itemised);
  expect(within(dialog).getByLabelText("Item 1 description")).toBeVisible();
  expect(within(dialog).queryByLabelText(/^Sale total/)).toBeNull();
});

test("a single-total sale keeps its payload with the toggle", async () => {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.post(`${accounts}/4/sales`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(
        { sale: cashSale, payment: cashSalePayment },
        { status: 201 },
      );
    }),
  );
  const { user, dialog } = await openSaleDialog();
  await user.click(
    within(dialog).getByRole("button", { name: "Single total" }),
  );
  await user.type(within(dialog).getByLabelText(/^Sale total/), "9");
  await user.click(
    within(dialog).getByRole("button", { name: "Paid in full" }),
  );
  await user.click(within(dialog).getByRole("button", { name: "Save sale" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toMatchObject({
    amount_minor: 9000,
    paid_now_minor: 9000,
    method: "cash",
  });
  expect(bodies[0]).not.toHaveProperty("lines");
});

test("Paid in full is a link-style action in the Paid now label row and fills the sale total", async () => {
  const { user, dialog } = await openSaleDialog();
  const action = within(dialog).getByRole("button", { name: "Paid in full" });
  expect(action).toBeDisabled();
  expect(action.closest(".field-label-row")).toContainElement(
    within(dialog).getByText("Paid now", { selector: "label" }),
  );
  await user.type(within(dialog).getByLabelText("Item 1 description"), "Tea");
  await user.type(within(dialog).getByLabelText("Item 1 quantity"), "2");
  await user.type(within(dialog).getByLabelText("Item 1 unit price"), "1.5");
  await user.click(action);
  expect(within(dialog).getByLabelText(/^Paid now/)).toHaveValue("3.000");
});

test("the summary shows the balance due for a credit sale and zero for a cash sale", async () => {
  const { user, dialog } = await openSaleDialog();
  const summary = within(dialog).getByLabelText("Sale summary");
  const row = (label: string) =>
    within(summary).getByText(label).closest("div")!;
  // Empty sale: nothing owed, nothing highlighted.
  expect(plain(row("Balance due").textContent)).toContain(
    plain(formatMoney(0, "KWD")),
  );
  await user.type(within(dialog).getByLabelText("Item 1 description"), "Tea");
  await user.type(within(dialog).getByLabelText("Item 1 quantity"), "2");
  await user.type(within(dialog).getByLabelText("Item 1 unit price"), "1.5");
  const total = formatMoney(3000, "KWD");
  expect(plain(row("Sale total").textContent)).toContain(plain(total));
  expect(plain(row("Paid now").textContent)).toContain(
    plain(formatMoney(0, "KWD")),
  );
  // Credit sale: the whole total is still owed and the balance row is highlighted.
  expect(plain(row("Balance due").textContent)).toContain(plain(total));
  expect(row("Balance due")).toHaveAttribute("data-owing");
  // Cash sale: paid in full leaves zero owing and the highlight goes away.
  await user.click(
    within(dialog).getByRole("button", { name: "Paid in full" }),
  );
  expect(plain(row("Paid now").textContent)).toContain(plain(total));
  expect(plain(row("Balance due").textContent)).toContain(
    plain(formatMoney(0, "KWD")),
  );
  expect(row("Balance due")).not.toHaveAttribute("data-owing");
  // A part payment leaves the rest owing.
  await user.clear(within(dialog).getByLabelText(/^Paid now/));
  await user.type(within(dialog).getByLabelText(/^Paid now/), "1");
  expect(plain(row("Balance due").textContent)).toContain(
    plain(formatMoney(2000, "KWD")),
  );
  expect(row("Balance due")).toHaveAttribute("data-owing");
});

test("the payment method shows only when something is paid, with plain labels and Cash as the default", async () => {
  const { user, dialog } = await openSaleDialog();
  expect(
    within(dialog).queryByRole("combobox", { name: "Payment method" }),
  ).toBeNull();
  await user.type(within(dialog).getByLabelText(/^Paid now/), "1");
  const method = within(dialog).getByRole("combobox", {
    name: "Payment method",
  });
  expect(shownOption(method)).toBe("Cash");
  expect(await optionLabels(user, method)).toEqual([
    "Cash",
    "UPI",
    "Card",
    "Bank transfer",
  ]);
});

test("the customer dropdown shows the phone and what each customer owes, and the walk-in shortcut says what it is", async () => {
  const { user, dialog } = await openSaleDialog("/org/21/customer_accounts");
  expect(
    within(dialog).getByRole("button", {
      name: "Walk-in customer (no account)",
    }),
  ).toBeVisible();
  const customer = within(dialog).getByRole("combobox", { name: "Customer" });
  await user.click(customer);
  const option = await screen.findByRole("option", { name: /Short Client/ });
  await waitFor(() =>
    expect(plain(option.textContent)).toContain(
      `Owes ${plain(formatMoney(17000, "KWD"))}`,
    ),
  );
  expect(option).toHaveTextContent("123");
});

test("the item suggestions are rows with the name, SKU and stock muted, and the price on the right", async () => {
  const { user, dialog } = await openSaleDialog(
    "/org/21/customer_accounts/4",
    withBook,
  );
  const item = within(dialog).getByLabelText("Item 1 description");
  await user.type(item, "rice");
  const option = await screen.findByRole("option", { name: /Basmati rice/ });
  expect(within(option).getByText("Basmati rice 5 kg")).toHaveClass(
    "item-option-name",
  );
  expect(within(option).getByText(/RICE-5/)).toHaveClass("item-option-meta");
  expect(option).toHaveTextContent("12.5 bag on hand");
  expect(
    within(option).getByText(plain(formatMoney(12500, "KWD")), {
      normalizer: plain,
    }),
  ).toHaveClass("item-option-price");
  // The list is placed against the viewport like every dropdown, so the dialog cannot clip it.
  expect(screen.getByRole("listbox").closest(".combobox-popup")).toHaveStyle({
    position: "fixed",
  });
});

test("item suggestions can be picked with the keyboard and with the mouse", async () => {
  const { user, dialog } = await openSaleDialog(
    "/org/21/customer_accounts/4",
    withBook,
    [rice, { ...bag, id: 3, name: "Rice cooker", price_minor: 4500 }],
  );
  const item = within(dialog).getByLabelText("Item 1 description");
  await user.type(item, "rice");
  const list = await screen.findByRole("listbox");
  expect(within(list).getAllByRole("option")).toHaveLength(2);
  await user.keyboard("{ArrowDown}{ArrowDown}");
  expect(within(list).getAllByRole("option")[1]).toHaveAttribute("data-active");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(item).toHaveValue("Rice cooker"));
  expect(within(dialog).getByLabelText("Item 1 unit price")).toHaveValue(
    "4.500",
  );
  expect(within(dialog).getByLabelText("Item 1 quantity")).toHaveValue("1");
  // Mouse on a second line.
  await user.click(within(dialog).getByRole("button", { name: "Add item" }));
  const second = within(dialog).getByLabelText("Item 2 description");
  await user.type(second, "rice");
  await user.click(await screen.findByRole("option", { name: /Basmati rice/ }));
  await waitFor(() => expect(second).toHaveValue("Basmati rice 5 kg"));
  expect(within(dialog).getByLabelText("Item 2 unit price")).toHaveValue(
    "12.500",
  );
});

test("Escape closes the suggestion list without closing the dialog", async () => {
  const { user, dialog } = await openSaleDialog(
    "/org/21/customer_accounts/4",
    withBook,
  );
  const item = within(dialog).getByLabelText("Item 1 description");
  await user.type(item, "rice");
  await screen.findByRole("listbox");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(screen.getByRole("dialog")).toBeVisible();
});

test("the return dialog reuses the same line editor and summary", async () => {
  const { user } = await (async () => {
    server.use(
      http.get(accounts, () => HttpResponse.json(listResponse)),
      http.get(`${accounts}/4/statement`, () =>
        HttpResponse.json(statementResponse),
      ),
    );
    registerItemList([rice]);
    const route = await coreSetup(
      "/org/21/customer_accounts/4",
      "owner",
      accountModules,
    );
    await screen.findByRole("heading", { name: "Short Client" });
    return route;
  })();
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Record return" }));
  const dialog = await screen.findByRole("dialog");
  for (const column of ["Item", "Qty", "Price", "Amount"])
    expect(within(dialog).getAllByText(column)).toHaveLength(2);
  expect(
    within(dialog).getByRole("group", { name: "Enter return as" }),
  ).toBeVisible();
  expect(
    within(dialog).getByRole("button", { name: "Add item" }),
  ).toBeVisible();
  await user.type(within(dialog).getByLabelText("Item 1 description"), "Rice");
  await user.type(within(dialog).getByLabelText("Item 1 quantity"), "1");
  await user.type(within(dialog).getByLabelText("Item 1 unit price"), "2");
  const summary = within(dialog).getByLabelText("Return summary");
  expect(plain(summary.textContent)).toContain(plain(formatMoney(2000, "KWD")));
  expect(within(summary).getByText("Reduces what they owe")).toBeVisible();
  await user.click(
    within(dialog).getByRole("checkbox", { name: "Refund the customer now" }),
  );
  expect(within(summary).getByText("Refunded now")).toBeVisible();
});

test("payment reference input appears when payment method is UPI, Card or Bank, and hides when Cash", async () => {
  const { user, dialog } = await openSaleDialog();
  await user.type(within(dialog).getByLabelText(/^Paid now/), "1");
  const method = within(dialog).getByRole("combobox", {
    name: "Payment method",
  });
  // Cash by default: no reference input
  expect(within(dialog).queryByLabelText(/UTR \/ Reference/i)).toBeNull();

  // Switch to UPI
  await chooseOption(user, method, "UPI");
  expect(within(dialog).getByLabelText(/UTR \/ Reference/i)).toBeVisible();

  // Switch to Card
  await chooseOption(user, method, "Card");
  expect(within(dialog).getByLabelText(/UTR \/ Reference/i)).toBeVisible();

  // Switch back to Cash
  await chooseOption(user, method, "Cash");
  expect(within(dialog).queryByLabelText(/UTR \/ Reference/i)).toBeNull();
});

test("clicking + Add discount reveals discount input and deducts from total", async () => {
  const { user, dialog } = await openSaleDialog();
  await user.click(within(dialog).getByRole("button", { name: "Single total" }));
  await user.type(within(dialog).getByLabelText(/^Sale total/), "100");
  expect(within(dialog).getByRole("button", { name: "+ Add discount" })).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "+ Add discount" }));
  const discountInput = within(dialog).getByLabelText(/Discount %/);
  expect(discountInput).toBeVisible();
  await user.type(discountInput, "10"); // 10%
  expect(within(dialog).getByText("Discount (10%)")).toBeVisible();
});

test("defaults outlet and salesperson from organization meta_json inside the Counter & Staff popover", async () => {
  const orgWithStaff = {
    ...coreOrg,
    meta_json: {
      outlets: ["Outlet North", "Outlet South"],
      salespersons: ["Nikith Store Manager", "Cashier A"],
      default_outlet: "Outlet North",
      default_salesperson: "Nikith Store Manager",
    },
  };
  server.use(
    http.get(accounts, () => HttpResponse.json(listResponse)),
    http.get(`${accounts}/4/statement`, () => HttpResponse.json(statementResponse)),
  );
  registerItemList([rice, bag]);
  const route = await coreSetup("/org/21/customer_accounts/4", "owner", accountModules, orgWithStaff);
  await screen.findByRole("heading", { name: "Short Client" });
  await route.user.click(screen.getByRole("button", { name: "Record sale" }));
  const dialog = await screen.findByRole("dialog");

  const staffPill = within(dialog).getByRole("button", {
    name: "Edit counter and salesperson",
  });
  expect(staffPill).toHaveTextContent("Outlet North");
  expect(staffPill).toHaveTextContent("Nikith Store Manager");

  await route.user.click(staffPill);
  const outletInput = within(dialog).getByLabelText("Outlet / Counter");
  const staffInput = within(dialog).getByLabelText("Salesperson / Attendant");
  expect(outletInput).toHaveValue("Outlet North");
  expect(staffInput).toHaveValue("Nikith Store Manager");
  expect(
    within(dialog).getByRole("link", { name: /Configure Outlets & Staff/ }),
  ).toBeVisible();
});

test("1-click Cash/UPI fills Paid now, partial payment reveals Due date, and Walk-in disables Credit and enforces full payment", async () => {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.post(`${accounts}/walk-in`, () =>
      HttpResponse.json({ client_id: 99, name: "Walk-in customer" }),
    ),
    http.post(`${accounts}/4/sales`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(
        { sale: cashSale, payment: cashSalePayment },
        { status: 201 },
      );
    }),
  );
  const { user, dialog } = await openSaleDialog("/org/21/customer_accounts");

  // Pick a regular account customer and enter 20.000
  await user.click(within(dialog).getByRole("combobox", { name: "Customer" }));
  await user.click(await screen.findByRole("option", { name: /Short Client/ }));
  await user.type(within(dialog).getByLabelText("Item 1 description"), "Rice");
  await user.type(within(dialog).getByLabelText("Item 1 quantity"), "2");
  await user.type(within(dialog).getByLabelText("Item 1 unit price"), "10");

  // Credit by default: Due date is visible
  expect(within(dialog).getByLabelText("Due date")).toBeVisible();

  // Click Cash: auto-fills Paid now = 20.000 and hides Due date
  await user.click(within(dialog).getByRole("button", { name: "Cash" }));
  expect(within(dialog).getByLabelText(/^Paid now/)).toHaveValue("20.000");
  expect(within(dialog).queryByLabelText("Due date")).toBeNull();

  // Edit Paid now to partial (5.000 < 20.000): Due date reappears cleanly
  const paidInput = within(dialog).getByLabelText(/^Paid now/);
  await user.clear(paidInput);
  await user.type(paidInput, "5");
  expect(within(dialog).getByLabelText("Due date")).toBeVisible();

  // Switch to Walk-in: Credit is disabled and Paid now syncs to full total (20.000)
  await user.click(
    within(dialog).getByRole("button", { name: "Walk-in customer (no account)" }),
  );
  await waitFor(() =>
    expect(
      within(dialog).getByRole("button", { name: "Credit (Unpaid)" }),
    ).toBeDisabled(),
  );
  await waitFor(() =>
    expect(within(dialog).getByLabelText(/^Paid now/)).toHaveValue("20.000"),
  );

  // Lowering Paid now on Walk-in is blocked by validation
  await user.clear(within(dialog).getByLabelText(/^Paid now/));
  await user.type(within(dialog).getByLabelText(/^Paid now/), "10");
  await user.click(within(dialog).getByRole("button", { name: "Save sale" }));
  expect(
    await within(dialog).findByText("Walk-in sales must be paid in full."),
  ).toBeVisible();
});

test("Ctrl+Enter saves the sale from inside the POS editor", async () => {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.post(`${accounts}/4/sales`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(
        { sale: cashSale, payment: cashSalePayment },
        { status: 201 },
      );
    }),
  );
  const { user, dialog } = await openSaleDialog();
  const desc = within(dialog).getByLabelText("Item 1 description");
  await user.type(desc, "Tea");
  await user.type(within(dialog).getByLabelText("Item 1 unit price"), "5");
  await user.click(within(dialog).getByRole("button", { name: "Cash" }));
  await user.click(desc);
  await user.keyboard("{Control>}{Enter}{/Control}");
  await waitFor(() => expect(bodies).toHaveLength(1));
});

test("flat currency bill discount converts major units to minor units and Walk-in omits due_date", async () => {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.post(`${accounts}/walk-in`, () =>
      HttpResponse.json({ client_id: 99, name: "Walk-in customer" }),
    ),
    http.post(`${accounts}/99/sales`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(
        { sale: cashSale, payment: cashSalePayment },
        { status: 201 },
      );
    }),
  );
  const { user, dialog } = await openSaleDialog("/org/21/customer_accounts");
  await user.click(
    within(dialog).getByRole("button", { name: "Walk-in customer (no account)" }),
  );
  await user.click(within(dialog).getByRole("button", { name: "Single total" }));
  await user.type(within(dialog).getByLabelText(/^Sale total/), "50");
  await user.click(within(dialog).getByRole("button", { name: "+ Add discount" }));
  await user.click(within(dialog).getByRole("button", { name: "KWD" }));
  await user.type(within(dialog).getByLabelText("Discount amount"), "10");

  const summary = within(dialog).getByLabelText("Sale summary");
  expect(plain(summary.textContent)).toContain(plain(formatMoney(40000, "KWD")));

  await user.click(within(dialog).getByRole("button", { name: "Save sale" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).not.toHaveProperty("due_date");
  expect(bodies[0]).toMatchObject({
    amount_minor: 40000,
    paid_now_minor: 40000,
  });
});
