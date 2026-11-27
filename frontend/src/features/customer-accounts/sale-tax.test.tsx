import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import {
  accountModules,
  cashSale,
  cashSalePayment,
  listResponse,
  statementResponse,
} from "../../test/account-fixtures";
import { bag, registerItemList, rice } from "../../test/item-fixtures";
import { noTaxOrg, taxOrg, taxOrgInclusive } from "../../test/tax-fixtures";
import { formatMoney } from "../../domain/money";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const accounts = `${base}/organizations/21/customer-accounts`;
const plain = (text: string | null) => (text ?? "").replace(/\s/g, " ");
const kwd = (minor: number) => plain(formatMoney(minor, "KWD"));

/** Opens the POS sale page (or the return dialog) from customer 4's statement for an organization record. */
async function openDialog(
  org: Record<string, unknown>,
  modules = accountModules,
  kind: "sale" | "return" = "sale",
) {
  server.use(
    http.get(accounts, () => HttpResponse.json(listResponse)),
    http.get(`${accounts}/4/statement`, () =>
      HttpResponse.json(statementResponse),
    ),
  );
  registerItemList([rice, bag]);
  const route = await coreSetup("/org/21/customer_accounts/4", "owner", modules, org);
  await screen.findByRole("heading", { name: "Short Client" });
  if (kind === "sale") {
    await route.user.click(screen.getByRole("link", { name: "Record sale" }));
    const dialog = (await screen.findByRole("heading", { name: "New sale" })).closest(
      ".pos-page",
    ) as HTMLElement;
    return { ...route, dialog };
  }
  await route.user.click(screen.getByRole("button", { name: "More actions" }));
  await route.user.click(
    screen.getByRole("menuitem", { name: "Record return" }),
  );
  const dialog = await screen.findByRole("dialog");
  return { ...route, dialog };
}

type User = Awaited<ReturnType<typeof openDialog>>["user"];

/** Types one line: description, quantity, price and (when given) the Tax % of line `n`. */
async function typeLine(
  user: User,
  dialog: HTMLElement,
  n: number,
  line: { name: string; qty: string; price: string; tax?: string },
) {
  await user.type(within(dialog).getByLabelText(`Item ${n} description`), line.name);
  await user.type(within(dialog).getByLabelText(`Item ${n} quantity`), line.qty);
  await user.type(within(dialog).getByLabelText(`Item ${n} unit price`), line.price);
  if (line.tax !== undefined)
    await user.type(within(dialog).getByLabelText(`Item ${n} tax rate`), line.tax);
}

/** backend/tests/test_sale_tax.py `mixed_lines`: 1000 at the default 18 %, 333 at 5 %, 3 (0.5 x 5 = 2.5 rounds up) at 0 %. */
async function typeMixedLines(user: User, dialog: HTMLElement) {
  await typeLine(user, dialog, 1, { name: "Rice", qty: "2", price: "0.5" });
  await user.click(within(dialog).getByRole("button", { name: "Add item" }));
  await typeLine(user, dialog, 2, { name: "B", qty: "1", price: "0.333", tax: "5" });
  await user.click(within(dialog).getByRole("button", { name: "Add item" }));
  await typeLine(user, dialog, 3, { name: "C", qty: "0.5", price: "0.005", tax: "0" });
}

const summaryRow = (dialog: HTMLElement, label: string) =>
  plain(
    within(within(dialog).getByLabelText("Sale summary"))
      .getByText(label)
      .closest("div")!.textContent,
  );

test("tax off: no Tax % field, the Price column keeps its name, the summary and the request are exactly as before", async () => {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.post(`${accounts}/4/sales`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ sale: cashSale, payment: cashSalePayment }, { status: 201 });
    }),
  );
  const { user, dialog } = await openDialog(noTaxOrg);
  expect(within(dialog).queryByLabelText("Item 1 tax rate")).toBeNull();
  expect(within(dialog).queryByText("Tax %")).toBeNull();
  expect(within(dialog).getAllByText("Rate (KWD)")).toHaveLength(2);
  await typeLine(user, dialog, 1, { name: "Tea", qty: "2", price: "1.5" });
  const summary = within(dialog).getByLabelText("Sale summary");
  expect(within(summary).queryByText("Subtotal")).toBeNull();
  expect(within(summary).getByText("Total Payable")).toBeVisible();
  expect(within(summary).getByText("Balance due")).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Save & New" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(JSON.stringify(bodies[0])).not.toContain("tax");
});

test("tax on, added on top: each line has a Tax % (default shown), and the summary shows subtotal, tax and total as the contract computes them", async () => {
  const { user, dialog } = await openDialog(taxOrg);
  expect(within(dialog).getAllByText("Tax %")).toHaveLength(2);
  // The organization default is the placeholder of an untouched field.
  expect(within(dialog).getByLabelText("Item 1 tax rate")).toHaveAttribute(
    "placeholder",
    "18",
  );
  await typeMixedLines(user, dialog);
  const summary = within(dialog).getByLabelText("Sale summary");
  expect(plain(summary.textContent)).toContain(`Subtotal ${kwd(1336)}`);
  expect(plain(summary.textContent)).toContain(`GST ${kwd(197)}`);
  expect(plain(within(summary).getByTestId("pos-total-payable").textContent)).toContain(
    kwd(1533),
  );
  expect(summaryRow(dialog, "Balance due")).toContain(kwd(1533));
  // Paid in full pays the total with the tax in it.
  await user.click(within(dialog).getByRole("button", { name: "Paid in full" }));
  expect(within(dialog).getByLabelText(/^Paid now/)).toHaveValue("1.533");
  expect(plain(summary.textContent)).toContain(`Paid${kwd(1533)}`);
});

test("tax on, added on top: the request carries the rate of every line, the default included, and Paid now may be the tax-inclusive total", async () => {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.post(`${accounts}/4/sales`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ sale: cashSale, payment: cashSalePayment }, { status: 201 });
    }),
  );
  const { user, dialog } = await openDialog(taxOrg);
  await typeMixedLines(user, dialog);
  await user.click(within(dialog).getByRole("button", { name: "Paid in full" }));
  await user.click(within(dialog).getByRole("button", { name: "Save & New" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toMatchObject({
    paid_now_minor: 1533,
    lines: [
      { description: "Rice", quantity: 2, unit_price_minor: 500, tax_rate: 18 },
      { description: "B", quantity: 1, unit_price_minor: 333, tax_rate: 5 },
      { description: "C", quantity: 0.5, unit_price_minor: 5, tax_rate: 0 },
    ],
  });
});

test("paying more than the tax-inclusive total is refused before the request", async () => {
  let posts = 0;
  server.use(
    http.post(`${accounts}/4/sales`, () => {
      posts += 1;
      return HttpResponse.json({}, { status: 201 });
    }),
  );
  const { user, dialog } = await openDialog(taxOrg);
  await typeLine(user, dialog, 1, { name: "Tea", qty: "1", price: "1" });
  // 1.000 + 18 % = 1.180: 1.181 is too much.
  await user.type(within(dialog).getByLabelText(/^Paid now/), "1.181");
  await user.click(within(dialog).getByRole("button", { name: "Save & New" }));
  expect(
    await within(dialog).findAllByText("Paid now cannot be more than the sale total."),
  ).not.toHaveLength(0);
  expect(posts).toBe(0);
});

test("a rate over 100 is refused with the server's wording, and nothing is sent", async () => {
  let posts = 0;
  server.use(
    http.post(`${accounts}/4/sales`, () => {
      posts += 1;
      return HttpResponse.json({}, { status: 201 });
    }),
  );
  const { user, dialog } = await openDialog(taxOrg);
  await typeLine(user, dialog, 1, { name: "Tea", qty: "1", price: "1", tax: "101" });
  await user.click(within(dialog).getByRole("button", { name: "Save & New" }));
  expect(
    await within(dialog).findAllByText("The tax rate must be between 0 and 100"),
  ).not.toHaveLength(0);
  expect(posts).toBe(0);
});

test("tax on, prices include tax: the Rate column says so, the total does not grow and the tax is the part inside it", async () => {
  const { user, dialog } = await openDialog(taxOrgInclusive);
  expect(within(dialog).getAllByText("Rate (KWD) (incl.)")).toHaveLength(2);
  await typeLine(user, dialog, 1, { name: "Tea", qty: "1", price: "1" });
  const summary = within(dialog).getByLabelText("Sale summary");
  // 1.000 containing 18 %: 0.153 of tax, 0.847 before tax.
  expect(plain(summary.textContent)).toContain(`Subtotal ${kwd(847)}`);
  expect(plain(summary.textContent)).toContain(`GST ${kwd(153)}`);
  expect(plain(within(summary).getByTestId("pos-total-payable").textContent)).toContain(
    kwd(1000),
  );
});

test("a sale entered as a single total has one Tax % (default 18) and sends it", async () => {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.post(`${accounts}/4/sales`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ sale: cashSale, payment: cashSalePayment }, { status: 201 });
    }),
  );
  const { user, dialog } = await openDialog(taxOrg);
  await user.click(within(dialog).getByRole("button", { name: "Single total" }));
  const rate = within(dialog).getByLabelText("Tax %");
  expect(rate).toHaveAttribute("placeholder", "18");
  await user.type(within(dialog).getByLabelText(/^Sale total/), "1");
  const summary = within(dialog).getByLabelText("Sale summary");
  expect(plain(within(summary).getByTestId("pos-total-payable").textContent)).toContain(kwd(1180));
  await user.type(rate, "5");
  expect(plain(within(summary).getByTestId("pos-total-payable").textContent)).toContain(kwd(1050));
  expect(plain(summary.textContent)).toContain(`GST ${kwd(50)}`);
  await user.click(within(dialog).getByRole("button", { name: "Save & New" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toMatchObject({ amount_minor: 1000, tax_rate: 5 });
  expect(bodies[0]).not.toHaveProperty("lines");
});

test("a picked item brings its own tax rate into the line (editable); an item without one leaves the default", async () => {
  const { user, dialog } = await openDialog(taxOrg, [...accountModules, "price_book"]);
  const first = within(dialog).getByLabelText("Item 1 description");
  await user.type(first, "rice");
  await user.click(await screen.findByRole("option", { name: /Basmati rice/ }));
  await waitFor(() => expect(first).toHaveValue("Basmati rice 5 kg"));
  // The rice item is taxed at 5 %; the organization default (18) does not apply.
  expect(within(dialog).getByLabelText("Item 1 tax rate")).toHaveValue("5");
  const summary = within(dialog).getByLabelText("Sale summary");
  expect(plain(summary.textContent)).toContain(`GST ${kwd(625)}`);
  await user.click(within(dialog).getByRole("button", { name: "Add item" }));
  const second = within(dialog).getByLabelText("Item 2 description");
  await user.type(second, "carrier");
  await user.click(await screen.findByRole("option", { name: /Carrier bag/ }));
  await waitFor(() => expect(second).toHaveValue("Carrier bag"));
  const rate = within(dialog).getByLabelText("Item 2 tax rate");
  expect(rate).toHaveValue("");
  expect(rate).toHaveAttribute("placeholder", "18");
  // 0 is a rate of its own (zero-rated), not "blank".
  await user.type(rate, "0");
  expect(plain(summary.textContent)).toContain(`GST ${kwd(625)}`);
});

test("the return dialog has the same Tax % per line, and says amount-only returns carry no tax breakdown", async () => {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.post(`${accounts}/4/returns`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ return: cashSale, refund: null }, { status: 201 });
    }),
  );
  const { user, dialog } = await openDialog(taxOrg, accountModules, "return");
  expect(within(dialog).getByLabelText("Item 1 tax rate")).toHaveAttribute(
    "placeholder",
    "18",
  );
  await typeLine(user, dialog, 1, { name: "Tea", qty: "1", price: "1" });
  const summary = within(dialog).getByLabelText("Return summary");
  expect(plain(summary.textContent)).toContain(kwd(1180));
  expect(within(summary).getByText("GST 18%")).toBeVisible();
  expect(within(dialog).queryByText(/Amount-only returns/)).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "Save return" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toMatchObject({
    lines: [{ description: "Tea", unit_price_minor: 1000, tax_rate: 18 }],
  });
});

test("an amount-only return shows the plain note, sends no rate and sums the amount as it is", async () => {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.post(`${accounts}/4/returns`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ return: cashSale, refund: null }, { status: 201 });
    }),
  );
  const { user, dialog } = await openDialog(taxOrg, accountModules, "return");
  await user.click(within(dialog).getByRole("button", { name: "Single total" }));
  expect(
    within(dialog).getByText("Amount-only returns carry no tax breakdown."),
  ).toBeVisible();
  await user.type(within(dialog).getByLabelText(/^Return total/), "2");
  const summary = within(dialog).getByLabelText("Return summary");
  expect(within(summary).queryByText("Subtotal")).toBeNull();
  expect(plain(summary.textContent)).toContain(kwd(2000));
  await user.click(within(dialog).getByRole("button", { name: "Save return" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toEqual(expect.objectContaining({ amount_minor: 2000 }));
  expect(JSON.stringify(bodies[0])).not.toContain("tax");
});

test("the return dialog of an organization without tax has no Tax % and no note", async () => {
  const { dialog } = await openDialog(noTaxOrg, accountModules, "return");
  expect(within(dialog).queryByLabelText("Item 1 tax rate")).toBeNull();
  expect(within(dialog).queryByText(/tax/i)).toBeNull();
});
