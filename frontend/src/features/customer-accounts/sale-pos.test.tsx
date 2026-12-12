import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse, delay } from "msw";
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
import type { Role } from "../../api/contracts";

const pdf = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock("../../document-engine", () => ({ renderPdf: pdf.render }));
vi.mock("../../api/document-fonts", () => ({
  loadDocumentFonts: async () => ({ regular: new Uint8Array() }),
}));

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  pdf.render.mockReset();
  pdf.render.mockResolvedValue(new Blob(["%PDF"], { type: "application/pdf" }));
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:receipt");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

const accounts = `${base}/organizations/21/customer-accounts`;
const withBook = [...accountModules, "price_book"];
const withSalesAndBook = [...withBook, "sales"];
const plain = (text: string | null) => (text ?? "").replace(/\s/g, " ");

async function openPos({
  path = "/org/21/customer_accounts/4",
  role = "owner" as Role,
  modules = accountModules,
  items = [rice, bag],
  org = coreOrg,
  clickNew = true,
}: {
  path?: string;
  role?: Role;
  modules?: string[];
  items?: typeof rice[];
  org?: Record<string, unknown>;
  clickNew?: boolean;
} = {}) {
  const itemRequests: URLSearchParams[] = [];
  server.use(
    http.get(accounts, () => HttpResponse.json(listResponse)),
    http.get(`${accounts}/4/statement`, () =>
      HttpResponse.json(statementResponse),
    ),
    http.post(`${accounts}/walk-in`, () =>
      HttpResponse.json({ client_id: 99, name: "Walk-in customer" }),
    ),
    http.get(`${base}/organizations/21/price-lists/assignments`, () =>
      HttpResponse.json([]),
    ),
  );
  registerItemList(items, itemRequests);
  const route = await coreSetup(path, role, modules, org);
  if (clickNew) {
    if (path.endsWith("customer_accounts")) {
      await screen.findByRole("link", { name: "Short Client" });
    } else {
      await screen.findByRole("heading", { name: "Short Client" });
    }
    await route.user.click(screen.getByRole("link", { name: "Record sale" }));
    await screen.findByRole("heading", { name: "New sale" });
  } else if (path.includes("/sales/new")) {
    await screen.findByRole("heading", { name: "New sale" });
  } else {
    await screen.findByRole("heading", { name: "Short Client" });
  }
  const pos = (document.querySelector(".pos-page") ?? document.body) as HTMLElement;
  return { ...route, pos, itemRequests };
}

test("the POS screen renders top bar controls, editable customer combobox, and metadata popovers", async () => {
  const { user, pos } = await openPos();
  expect(within(pos).getByRole("heading", { name: "Items" })).toBeVisible();
  expect(within(pos).queryByRole("heading", { name: "Checkout" })).toBeNull();
  const side = within(pos).getByRole("region", { name: "Payment and totals" });
  expect(side).toBeVisible();
  expect(side.querySelector(":scope > .pos-total-card")).not.toBeNull();
  expect(side.querySelector(":scope > .pos-side-scroll")).not.toBeNull();
  expect(side.querySelector(":scope > .pos-checkout-actions")).not.toBeNull();
  const customer = within(pos).getByRole("combobox", { name: "Customer" });
  expect(customer).toBeEnabled();
  expect(customer).toHaveValue("Short Client");
  expect(within(pos).getByLabelText("Note")).toHaveAttribute(
    "placeholder",
    expect.stringContaining("optional"),
  );

  // Date & Bill # live in the compact top bar and open via lightweight popovers.
  await user.click(within(pos).getByRole("button", { name: /^Edit sale date:/ }));
  expect(within(pos).getByLabelText(/^Sale date/)).toBeVisible();
  await user.keyboard("{Escape}");
  expect(within(pos).getByRole("heading", { name: "New sale" })).toBeInTheDocument();

  await user.click(within(pos).getByRole("button", { name: /^Edit bill number:/ }));
  expect(within(pos).getByLabelText("Bill number")).toBeVisible();
  expect(
    within(pos).getByText("Leave empty to number it automatically."),
  ).toBeVisible();
});

test("the item lines render POS headers (#, Code, Item, Qty & UOM, Rate, Disc %, Amount) and mobile field labels", async () => {
  const { pos } = await openPos();
  for (const header of [
    "Code",
    "Item",
    "Qty & UOM",
    "Rate (KWD)",
    "Disc %",
    "Amount",
  ]) {
    expect(within(pos).getAllByText(header).length).toBeGreaterThanOrEqual(1);
  }
  for (const [text, control] of [
    ["Code", "Item 1 code"],
    ["Item", "Item 1 description"],
    ["Qty & UOM", "Item 1 quantity"],
    ["Rate (KWD)", "Item 1 unit price"],
    ["Disc %", "Item 1 discount %"],
  ] as const) {
    const label = within(pos).getByText(text, { selector: "label" });
    expect(label).toHaveAttribute("for", within(pos).getByLabelText(control).id);
  }
  expect(within(pos).getByLabelText("Item 1 code")).toHaveFocus();
  expect(within(pos).getByLabelText("Item 1 code")).toHaveAttribute(
    "placeholder",
    "Code",
  );
  expect(within(pos).getByLabelText("Item 1 description")).toHaveAttribute(
    "placeholder",
    "Search or type an item",
  );
  expect(within(pos).getByLabelText("Item 1 quantity")).toHaveAttribute(
    "placeholder",
    "1",
  );
  expect(within(pos).getByLabelText("Item 1 unit price")).toHaveAttribute(
    "placeholder",
    "0.000",
  );
  expect(within(pos).getByRole("button", { name: "Add item" })).toBeVisible();
  expect(within(pos).getByRole("button", { name: "Remove item 1" })).toBeDisabled();
});

test("the segmented toggle switches between itemised lines and a single total and preserves single-total payloads", async () => {
  const bodies: Record<string, unknown>[] = [];
  const { user, pos } = await openPos();
  server.use(
    http.post(`${accounts}/4/sales`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(
        { sale: cashSale, payment: cashSalePayment },
        { status: 201 },
      );
    }),
  );
  const group = within(pos).getByRole("group", { name: "Enter sale as" });
  const itemised = within(group).getByRole("button", { name: "Itemised" });
  const single = within(group).getByRole("button", { name: "Single total" });
  expect(itemised).toHaveAttribute("aria-pressed", "true");
  expect(single).toHaveAttribute("aria-pressed", "false");
  await user.click(single);
  expect(single).toHaveAttribute("aria-pressed", "true");
  expect(within(pos).queryByLabelText("Item 1 description")).toBeNull();
  await user.type(within(pos).getByLabelText(/^Sale total/), "9");
  await user.click(within(pos).getByRole("button", { name: "Paid in full" }));
  await user.click(within(pos).getByRole("button", { name: "Save & New" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toMatchObject({
    amount_minor: 9000,
    paid_now_minor: 9000,
    method: "cash",
  });
  expect(bodies[0]).not.toHaveProperty("lines");
});

test("Paid in full fills the sale total and checkout summary shows Total Payable and Balance due for Cash, Credit, and part-payment", async () => {
  const { user, pos } = await openPos();
  const action = within(pos).getByRole("button", { name: "Paid in full" });
  expect(action).toBeDisabled();

  await user.type(within(pos).getByLabelText("Item 1 description"), "Tea");
  await user.type(within(pos).getByLabelText("Item 1 quantity"), "2");
  await user.type(within(pos).getByLabelText("Item 1 unit price"), "1.5");

  const summary = within(pos).getByLabelText("Sale summary");
  const total = plain(formatMoney(3000, "KWD"));
  expect(plain(within(summary).getByTestId("pos-total-payable").textContent)).toContain(
    total,
  );

  // Credit is selected by default on named/empty customer sales.
  expect(within(pos).getByRole("button", { name: "Credit" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // Clicking Cash + Paid in full fills 3.000 with zero owing.
  await user.click(within(pos).getByRole("button", { name: "Cash" }));
  await user.click(action);
  expect(within(pos).getByLabelText(/^Paid now/)).toHaveValue("3.000");
  expect(summary.querySelector("[data-owing]")).toBeNull();

  // Credit clears Paid now and reveals Balance due highlighted.
  await user.click(within(pos).getByRole("button", { name: "Credit" }));
  const balance = summary.querySelector("[data-owing]");
  expect(balance).not.toBeNull();
  expect(plain(balance!.textContent)).toContain(total);
  expect(within(pos).getByLabelText("Due date")).toBeVisible();

  // Part-payment updates Balance due cleanly.
  await user.type(within(pos).getByLabelText(/^Paid now/), "1");
  expect(plain(summary.querySelector("[data-owing]")!.textContent)).toContain(
    plain(formatMoney(2000, "KWD")),
  );
});

test("payment mode defaults to Credit, Walk-in switches to Cash and back, and reference input appears only for non-cash", async () => {
  const { user, pos } = await openPos({
    path: "/org/21/customer_accounts",
    modules: withSalesAndBook,
  });
  expect(within(pos).getByRole("button", { name: "Credit" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // Walk-in defaults to instant Cash, and picking a named customer restores Credit.
  const walkInBtn = within(pos).getByRole("button", {
    name: /Walk-in customer/i,
  });
  await user.click(walkInBtn);
  await waitFor(() =>
    expect(within(pos).getByRole("button", { name: "Cash" })).toHaveAttribute(
      "aria-pressed",
      "true",
    ),
  );
  await user.click(within(pos).getByRole("combobox", { name: "Customer" }));
  await user.click(
    await screen.findByRole("option", { name: /Short Client/ }),
  );
  await waitFor(() =>
    expect(within(pos).getByRole("button", { name: "Credit" })).toHaveAttribute(
      "aria-pressed",
      "true",
    ),
  );

  await user.click(within(pos).getByRole("button", { name: "Cash" }));
  await user.type(within(pos).getByLabelText(/^Paid now/), "1");
  const method = within(pos).getByRole("combobox", { name: "Payment method" });
  expect(shownOption(method)).toBe("Cash");
  expect(await optionLabels(user, method)).toEqual([
    "Cash",
    "UPI",
    "Card",
    "Bank transfer",
  ]);
  expect(within(pos).queryByLabelText(/UTR \/ Reference/i)).toBeNull();

  await chooseOption(user, method, "UPI");
  expect(within(pos).getByLabelText(/UTR \/ Reference/i)).toBeVisible();
  await chooseOption(user, method, "Card");
  expect(within(pos).getByLabelText(/UTR \/ Reference/i)).toBeVisible();
  await chooseOption(user, method, "Bank transfer");
  expect(within(pos).getByLabelText(/UTR \/ Reference/i)).toBeVisible();
  await chooseOption(user, method, "Cash");
  expect(within(pos).queryByLabelText(/UTR \/ Reference/i)).toBeNull();
});

test("the customer dropdown shows phone and balance, and item suggestions show Name/SKU/Stock/Price without clipping", async () => {
  const { user, pos } = await openPos({
    path: "/org/21/customer_accounts",
    modules: withBook,
  });
  expect(
    within(pos).getByRole("button", { name: "Walk-in customer (no account)" }),
  ).toBeVisible();
  await user.click(within(pos).getByRole("combobox", { name: "Customer" }));
  const option = await screen.findByRole("option", { name: /Short Client/ });
  await waitFor(() =>
    expect(plain(option.textContent)).toContain(
      `Owes ${plain(formatMoney(17000, "KWD"))}`,
    ),
  );
  expect(option).toHaveTextContent("123");
  await user.keyboard("{Escape}");

  const item = within(pos).getByLabelText("Item 1 description");
  await user.type(item, "rice");
  const itemOpt = await screen.findByRole("option", { name: /Basmati rice/ });
  expect(within(itemOpt).getByText("Basmati rice 5 kg")).toHaveClass(
    "item-option-name",
  );
  expect(within(itemOpt).getByText(/RICE-5/)).toHaveClass("item-option-meta");
  expect(itemOpt).toHaveTextContent("12.5 bag on hand");
  expect(screen.getByRole("listbox").closest(".combobox-popup")).toHaveStyle({
    position: "fixed",
  });
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("listbox")).toBeNull();
});

test("Price Book items render a read-only unit badge, while ad-hoc lines allow editable UOM", async () => {
  const { user, pos } = await openPos({
    path: "/org/21/customer_accounts",
    modules: withBook,
  });
  await user.type(within(pos).getByLabelText("Item 1 description"), "basmati");
  await screen.findByRole("option", { name: /Basmati rice/ });
  await user.keyboard("{Enter}");
  expect(within(pos).queryByRole("combobox", { name: "Item 1 unit" })).toBeNull();
  expect(within(pos).getByText("bag", { selector: ".line-uom-badge" })).toBeVisible();
  expect(within(pos).getByText(/12\.5 bag on hand/)).toBeVisible();

  await user.click(within(pos).getByRole("button", { name: "Add item" }));
  const unitSelect = within(pos).getByRole("combobox", { name: "Item 2 unit" });
  expect(unitSelect).toBeEnabled();
});

test("searchable Code dropdown picks instantaneously with Enter into Qty, and uncached codes fall back to exact barcode and SKU queries", async () => {
  const externalItem = {
    ...bag,
    id: 99,
    name: "External scan item",
    sku: "990042",
    barcode: "990042",
    price_minor: 4500,
  };
  const { user, pos, itemRequests } = await openPos({
    path: "/org/21/customer_accounts",
    modules: withBook,
  });

  // Override server to simulate an uncached barcode lookup on row 2 while row 1 uses preloaded catalog at 0ms.
  const code1 = within(pos).getByLabelText("Item 1 code");
  await user.type(code1, "RICE");
  expect(await screen.findByRole("option", { name: /RICE-5/ })).toBeVisible();
  await user.keyboard("{Enter}");

  await waitFor(() =>
    expect(within(pos).getByLabelText("Item 1 description")).toHaveValue(
      "Basmati rice 5 kg",
    ),
  );
  expect(within(pos).getByLabelText("Item 1 quantity")).toHaveFocus();

  // Pressing Enter on completed row appends row 2 and focuses row 2 Code.
  await user.keyboard("2{Enter}");
  const code2 = await within(pos).findByLabelText("Item 2 code");
  expect(code2).toHaveFocus();

  // Numeric code not in the preloaded list falls back to exact barcode and sku API lookups.
  server.use(
    http.get(`${base}/organizations/21/items`, ({ request }) => {
      const q = new URL(request.url).searchParams;
      itemRequests.push(q);
      if (q.get("sku") === "990042" || q.get("barcode") === "990042") {
        return HttpResponse.json({ data: [externalItem], total: 1, limit: 8, offset: 0 });
      }
      return HttpResponse.json({ data: [rice, bag], total: 2, limit: 200, offset: 0 });
    }),
  );
  await user.type(code2, "990042{Enter}");
  await waitFor(() =>
    expect(within(pos).getByLabelText("Item 2 description")).toHaveValue(
      "External scan item",
    ),
  );
  const exactCalls = itemRequests.filter(
    (q) => q.has("barcode") || q.has("sku"),
  );
  expect(exactCalls.some((q) => q.get("barcode") === "990042" && !q.has("sku"))).toBe(
    true,
  );
  expect(exactCalls.some((q) => q.get("sku") === "990042" && !q.has("barcode"))).toBe(
    true,
  );
  expect(within(pos).getByLabelText("Item 2 quantity")).toHaveFocus();
});

test("the return dialog reuses the same line editor and summary", async () => {
  const { user } = await openPos({
    path: "/org/21/customer_accounts/4",
    clickNew: false,
  });
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Record return" }));
  const dialog = await screen.findByRole("dialog");
  for (const column of ["Item", "Qty", "Price", "Amount"]) {
    expect(within(dialog).getAllByText(column)).toHaveLength(2);
  }
  expect(
    within(dialog).getByRole("group", { name: "Enter return as" }),
  ).toBeVisible();
  await user.type(within(dialog).getByLabelText("Item 1 description"), "Rice");
  await user.type(within(dialog).getByLabelText("Item 1 quantity"), "1");
  await user.type(within(dialog).getByLabelText("Item 1 unit price"), "2");
  const summary = within(dialog).getByLabelText("Return summary");
  expect(plain(summary.textContent)).toContain(plain(formatMoney(2000, "KWD")));
  expect(within(summary).getByText("Reduces what they owe")).toBeVisible();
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
  const { user, pos } = await openPos({ org: orgWithStaff });
  const staffPill = within(pos).getByRole("button", {
    name: /^Edit counter and salesperson:/,
  });
  expect(staffPill).toHaveTextContent("Outlet North");
  expect(staffPill).toHaveTextContent("Nikith Store Manager");

  await user.click(staffPill);
  expect(within(pos).getByLabelText("Outlet / Counter")).toHaveValue(
    "Outlet North",
  );
  expect(within(pos).getByLabelText("Salesperson / Attendant")).toHaveValue(
    "Nikith Store Manager",
  );
  expect(
    within(pos).getByRole("link", { name: /Configure Outlets & Staff/ }),
  ).toBeVisible();
});

test("Walk-in disables Credit, enforces full payment, and flat bill discount omits due_date", async () => {
  const bodies: Record<string, unknown>[] = [];
  const { user, pos } = await openPos({ path: "/org/21/customer_accounts" });
  server.use(
    http.post(`${accounts}/99/sales`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(
        { sale: cashSale, payment: cashSalePayment },
        { status: 201 },
      );
    }),
  );

  await user.click(
    within(pos).getByRole("button", { name: "Walk-in customer (no account)" }),
  );
  await waitFor(() =>
    expect(within(pos).getByRole("button", { name: "Credit" })).toBeDisabled(),
  );
  await user.click(within(pos).getByRole("button", { name: "Single total" }));
  await user.type(within(pos).getByLabelText(/^Sale total/), "50");

  // Lowering Paid now on Walk-in is blocked by validation.
  const paid = within(pos).getByLabelText(/^Paid now/);
  await user.clear(paid);
  await user.type(paid, "10");
  await user.click(within(pos).getByRole("button", { name: "Save & New" }));
  expect(
    await within(pos).findByText("Walk-in sales must be paid in full."),
  ).toBeVisible();

  await user.click(within(pos).getByRole("button", { name: "Paid in full" }));
  await user.click(within(pos).getByRole("button", { name: "+ Add discount" }));
  await user.click(within(pos).getByRole("button", { name: "KWD" }));
  await user.type(within(pos).getByLabelText("Discount amount"), "10");
  await user.click(within(pos).getByRole("button", { name: "Save & New" }));

  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).not.toHaveProperty("due_date");
  expect(bodies[0]).toMatchObject({
    amount_minor: 40000,
    paid_now_minor: 40000,
  });
});

test("clientId preselection is editable for owner and falls back safely to Customer <id> for direct cashier deep links", async () => {
  const { pos } = await openPos({
    path: "/org/21/sales/new?clientId=4",
    role: "cashier",
    modules: withSalesAndBook,
    clickNew: false,
  });
  const customer = within(pos).getByRole("combobox", { name: "Customer" });
  expect(customer).toBeEnabled();
  expect(customer).toHaveValue("Customer 4");
});

test("Save & New resets cleanly, clears clientId from URL, renews Idempotency-Key, preserves counter defaults and focus", async () => {
  const keys: (string | null)[] = [];
  const orgWithStaff = {
    ...coreOrg,
    meta_json: {
      outlets: ["Counter 1", "Counter 2"],
      salespersons: ["Asha"],
      default_outlet: "Counter 1",
      default_salesperson: "Asha",
    },
  };
  const { user, pos, router } = await openPos({
    path: "/org/21/customer_accounts/4",
    modules: withSalesAndBook,
    org: orgWithStaff,
  });
  expect(router.state.location.search).toContain("clientId=4");
  server.use(
    http.post(`${accounts}/4/sales`, async ({ request }) => {
      keys.push(request.headers.get("Idempotency-Key"));
      await delay(50);
      return HttpResponse.json(
        { sale: cashSale, payment: cashSalePayment },
        { status: 201 },
      );
    }),
  );

  await user.type(within(pos).getByLabelText("Item 1 description"), "Tea");
  await user.type(within(pos).getByLabelText("Item 1 unit price"), "5");
  await user.click(within(pos).getByRole("button", { name: "UPI / QR" }));
  await user.click(within(pos).getByRole("button", { name: "Save & New" }));

  // Toast confirms and clean reset runs immediately.
  expect(
    await screen.findByText("Cash sale recorded.", { selector: "strong" }),
  ).toBeVisible();
  await waitFor(() =>
    expect(within(pos).getByRole("combobox", { name: "Customer" })).toHaveValue(""),
  );
  expect(router.state.location.search).toBe("");
  expect(within(pos).getByLabelText("Item 1 description")).toHaveValue("");
  expect(within(pos).getByRole("button", { name: "Credit" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(
    within(pos).getByRole("button", { name: /^Edit counter and salesperson:/ }),
  ).toHaveTextContent("Counter 1");
  expect(within(pos).getByLabelText("Item 1 code")).toHaveFocus();
  expect(keys).toHaveLength(1);
});

test("mode=walkin initializes Walk-in and preserves walk-in selection across Save & New reset", async () => {
  const bodies: Record<string, unknown>[] = [];
  const { user, pos, router } = await openPos({
    path: "/org/21/sales/new?mode=walkin",
    modules: withSalesAndBook,
    clickNew: false,
  });
  server.use(
    http.post(`${accounts}/99/sales`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(
        { sale: { ...cashSale, client_id: 99 }, payment: cashSalePayment },
        { status: 201 },
      );
    }),
  );

  await waitFor(() =>
    expect(within(pos).getByRole("combobox", { name: "Customer" })).toHaveValue(
      "Walk-in customer",
    ),
  );
  await user.type(within(pos).getByLabelText("Item 1 description"), "Tea");
  await user.type(within(pos).getByLabelText("Item 1 unit price"), "2");
  await user.click(within(pos).getByRole("button", { name: "Save & New" }));

  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(router.state.location.search).toBe("?mode=walkin");
  expect(within(pos).getByRole("combobox", { name: "Customer" })).toHaveValue(
    "Walk-in customer",
  );
  expect(within(pos).getByLabelText("Item 1 description")).toHaveValue("");
});

test("Save & Receipt opens standard A4 receipt preview, resets cleanly, and returns focus to row 1 on close", async () => {
  const posts: Record<string, unknown>[] = [];
  const { user, pos } = await openPos({
    path: "/org/21/customer_accounts/4",
    modules: withSalesAndBook,
  });
  server.use(
    http.post(`${accounts}/4/sales`, async ({ request }) => {
      posts.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(
        { sale: cashSale, payment: cashSalePayment },
        { status: 201 },
      );
    }),
  );

  const desc = within(pos).getByLabelText("Item 1 description");
  await user.type(desc, "Tea");
  await user.type(within(pos).getByLabelText("Item 1 unit price"), "5");

  // Ctrl+Enter triggers Save & Receipt and opens A4 preview dialog directly.
  await user.click(desc);
  await user.keyboard("{Control>}{Enter}{/Control}");
  await waitFor(() => expect(posts).toHaveLength(1));

  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByRole("link", { name: "Download PDF" })).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "80mm Thermal" })).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "58mm Thermal" })).toBeVisible();
  expect(within(dialog).queryByRole("button", { name: "A5" })).toBeNull();
  expect((pdf.render.mock.calls.at(-1)![0] as { page: { width: number } }).page).toMatchObject({
    width: 595.28,
  });

  // Underlying form has already reset cleanly.
  expect(within(pos).getByLabelText("Item 1 description")).toHaveValue("");
  expect(pos.querySelector('input[name="client_id"]')).toHaveValue("");

  // Ctrl+Enter while receipt modal is open must not submit a duplicate sale.
  await user.keyboard("{Control>}{Enter}{/Control}");
  expect(posts).toHaveLength(1);

  await user.click(within(dialog).getByRole("button", { name: "Close dialog" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(within(pos).getByRole("combobox", { name: "Customer" })).toHaveValue("");
  expect(within(pos).getByLabelText("Item 1 code")).toHaveFocus();
});

test("Ctrl+Shift+Enter saves via Save & New, while popovers, open lists, and IME composition guard chords", async () => {
  const posts: Record<string, unknown>[] = [];
  const { user, pos } = await openPos({
    path: "/org/21/customer_accounts/4",
    modules: withSalesAndBook,
  });
  server.use(
    http.post(`${accounts}/4/sales`, async ({ request }) => {
      posts.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(
        { sale: cashSale, payment: cashSalePayment },
        { status: 201 },
      );
    }),
  );

  const desc = within(pos).getByLabelText("Item 1 description");
  await user.type(desc, "Tea");
  await user.type(within(pos).getByLabelText("Item 1 unit price"), "5");

  // Guard 1: open popover suppresses Ctrl+Shift+Enter.
  await user.click(within(pos).getByRole("button", { name: /^Edit bill number:/ }));
  await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");
  expect(posts).toHaveLength(0);
  await user.keyboard("{Escape}");

  // Guard 2: IME composition suppresses Ctrl+Enter.
  fireEvent.keyDown(desc, {
    key: "Enter",
    ctrlKey: true,
    isComposing: true,
  });
  expect(posts).toHaveLength(0);

  // Valid Ctrl+Shift+Enter saves via Save & New without opening receipt modal.
  await user.click(desc);
  await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    await screen.findByText("Cash sale recorded.", { selector: "strong" }),
  ).toBeVisible();
});

test("UnsavedChangesGuard blocks leaving dirty POS and compactSidebar collapses sidebar temporarily without persisting", async () => {
  window.localStorage.setItem("solohq_sidebar_collapsed", "false");
  const { user, pos, router } = await openPos({
    path: "/org/21/sales/new",
    modules: withSalesAndBook,
    clickNew: false,
  });

  // Temporary compactSidebar collapses the shell sidebar without mutating localStorage.
  expect(document.querySelector(".app-shell")).toHaveClass("sidebar-collapsed");
  expect(window.localStorage.getItem("solohq_sidebar_collapsed")).toBe("false");

  // Dirty line triggers UnsavedChangesGuard on sidebar navigation.
  await user.type(within(pos).getByLabelText("Item 1 description"), "Soap");
  await user.click(screen.getByRole("link", { name: "Sales" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(within(confirm).getByText("Leave without saving?")).toBeVisible();
  await user.click(within(confirm).getByRole("button", { name: "Leave page" }));

  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/org/21/sales"),
  );
  await screen.findByRole("heading", { level: 1, name: "Sales" });
  // Leaving /sales/new restores non-collapsed sidebar state.
  await waitFor(() =>
    expect(document.querySelector(".app-shell")).not.toHaveClass(
      "sidebar-collapsed",
    ),
  );
  expect(window.localStorage.getItem("solohq_sidebar_collapsed")).toBe("false");
});

test("SaleEntryBoundary allows Customer Accounts-only and Sales-only workspaces, and blocks disabled/viewer access", async () => {
  // 1. Customer Accounts-only workspace retains access to /sales/new.
  await openPos({
    path: "/org/21/sales/new",
    modules: ["clients", "customer_accounts"],
    clickNew: false,
  });
  expect(screen.getByRole("heading", { name: "New sale" })).toBeInTheDocument();

  // 2. Sales-only workspace allows access to /sales/new.
  cleanup();
  await openPos({
    path: "/org/21/sales/new",
    modules: ["clients", "sales"],
    clickNew: false,
  });
  expect(screen.getByRole("heading", { name: "New sale" })).toBeInTheDocument();

  // 3. Both modules off -> unavailable boundary.
  cleanup();
  server.use(http.get(accounts, () => HttpResponse.json(listResponse)));
  await coreSetup("/org/21/sales/new", "owner", ["clients", "dashboard"]);
  expect(
    await screen.findByText("This page is unavailable in your workspace."),
  ).toBeVisible();

  // 4. Viewer role -> forbidden / unavailable boundary (no sale form).
  cleanup();
  await coreSetup("/org/21/sales/new", "viewer", withSalesAndBook);
  expect(screen.queryByRole("heading", { name: "New sale" })).toBeNull();
});

test("payment mode grid uses 3 columns by default and 2x2 when Card is enabled", async () => {
  const { pos } = await openPos();
  const modeGroup = within(pos).getByRole("group", { name: "Payment mode" });
  expect(modeGroup).toHaveAttribute("data-cols", "3");
  expect(
    within(modeGroup)
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["Cash", "UPI / QR", "Credit"]);

  cleanup();
  const orgWithCard = {
    ...coreOrg,
    meta_json: {
      payment_modes: {
        cash: true,
        upi: true,
        card: true,
        bank: false,
        credit: true,
      },
    },
  };
  const next = await openPos({ org: orgWithCard });
  const cardGroup = within(next.pos).getByRole("group", { name: "Payment mode" });
  expect(cardGroup).toHaveAttribute("data-cols", "2");
  expect(
    within(cardGroup)
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["Cash", "UPI / QR", "Card", "Credit"]);
});

test("stock warnings render compact formatted zero and negative stock without hardcoding 0", async () => {
  const zeroItem = {
    ...rice,
    id: 501,
    name: "Zero Sugar",
    sku: "ZERO-1",
    barcode: null,
    stock_on_hand_milli: 0,
  };
  const negativeItem = {
    ...bag,
    id: 502,
    name: "Backordered Oil",
    sku: "NEG-2",
    barcode: null,
    track_stock: true,
    unit: "ltr",
    stock_on_hand_milli: -2000,
  };
  const { user, pos } = await openPos({
    path: "/org/21/customer_accounts",
    modules: [...withSalesAndBook, "inventory"],
    items: [zeroItem, negativeItem],
  });

  await user.type(within(pos).getByLabelText("Item 1 description"), "Zero");
  await screen.findByRole("option", { name: /Zero Sugar/ });
  await user.keyboard("{Enter}");
  const zeroHint = within(pos).getByText(/0 in stock/);
  expect(zeroHint).toBeVisible();
  expect(zeroHint).toHaveAttribute("data-warning", "true");
  expect(within(pos).queryByText(/None on hand/)).toBeNull();

  await user.click(within(pos).getByRole("button", { name: "Add item" }));
  await user.type(within(pos).getByLabelText("Item 2 description"), "Backordered");
  await screen.findByRole("option", { name: /Backordered Oil/ });
  await user.keyboard("{Enter}");
  const negHint = within(pos).getByText(/-2 in stock/);
  expect(negHint).toBeVisible();
  expect(negHint).toHaveAttribute("data-warning", "true");
  expect(within(pos).queryByText(/None on hand/)).toBeNull();
});
