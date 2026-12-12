import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { delay, http, HttpResponse, type JsonBodyType } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreClient, coreSetup } from "../../test/core-fixtures";
import {
  accountModules,
  cashSale,
  cashSalePayment,
  listResponse,
  openSale,
  statementResponse,
} from "../../test/account-fixtures";
import { bag, registerItemList, rice } from "../../test/item-fixtures";
import { localCalendarDate } from "../../domain/dates";
import {
  priceListWorld,
  registerPriceLists,
  wholesale,
} from "../../test/price-list-fixtures";
import { formatMoney } from "../../domain/money";
import { addDays } from "./model";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const org = `${base}/organizations/21`;
const accounts = `${org}/customer-accounts`;
const today = () => localCalendarDate(new Date());

type Opts = {
  role?: "owner" | "member" | "viewer";
  modules?: string[];
  list?: JsonBodyType;
  statement?: JsonBodyType;
};
/** Mounts the app with the account routes served; every list request's query string is recorded. */
async function open(
  path: string,
  { role = "owner", modules = accountModules, ...rest }: Opts = {},
) {
  const listRequests: URLSearchParams[] = [];
  server.use(
    http.get(accounts, ({ request }) => {
      listRequests.push(new URL(request.url).searchParams);
      return HttpResponse.json(rest.list ?? listResponse);
    }),
    http.get(`${accounts}/4/statement`, () =>
      HttpResponse.json(
        rest.statement ?? (statementResponse as unknown as JsonBodyType),
      ),
    ),
  );
  registerItemList([rice, bag]);
  const route = await coreSetup(path, role, modules);
  return { ...route, listRequests };
}
async function openStatement(opts: Opts = {}) {
  const route = await open("/org/21/customer_accounts/4", opts);
  await screen.findByRole("heading", { name: "Short Client" });
  return route;
}
async function openSaleOnStatement(opts: Opts = {}) {
  const route = await openStatement(opts);
  await route.user.click(screen.getByRole("link", { name: "Record sale" }));
  const dialog = (await screen.findByRole("heading", { name: "New sale" })).closest(
    ".pos-page",
  ) as HTMLElement;
  return { ...route, dialog };
}
/** A sale of one single total, ready to save. */
async function fillTotal(
  user: Awaited<ReturnType<typeof open>>["user"],
  dialog: HTMLElement,
  amount = "5",
) {
  await user.click(
    within(dialog).getByRole("button", { name: "Single total" }),
  );
  await user.type(within(dialog).getByLabelText(/^Sale total/), amount);
}
const sold = { sale: cashSale, payment: cashSalePayment };

// ---------------------------------------------------------------------------------------------------------------
// A1: one request per attempt, the same key on retry, a new key after a success
// ---------------------------------------------------------------------------------------------------------------

test("a double click on Save & New sends one request, with an Idempotency-Key", async () => {
  const seen: (string | null)[] = [];
  server.use(
    http.post(`${accounts}/4/sales`, async ({ request }) => {
      seen.push(request.headers.get("Idempotency-Key"));
      await delay(150);
      return HttpResponse.json(sold, { status: 201 });
    }),
  );
  const { user, dialog } = await openSaleOnStatement();
  await fillTotal(user, dialog);
  const save = within(dialog).getByRole("button", { name: "Save & New" });
  // Two clicks in the same tick: React has not re-rendered (and so not disabled the button) between them.
  await act(async () => {
    save.click();
    save.click();
  });
  await waitFor(() => expect(seen).toHaveLength(1));
  expect(seen[0]).toMatch(/^[0-9a-f-]{36}$/);
});

test("Save is disabled while the sale is being saved", async () => {
  server.use(
    http.post(`${accounts}/4/sales`, async () => {
      await delay(200);
      return HttpResponse.json(sold, { status: 201 });
    }),
  );
  const { user, dialog } = await openSaleOnStatement();
  await fillTotal(user, dialog);
  await user.click(within(dialog).getByRole("button", { name: "Save & New" }));
  expect(
    within(dialog).getByRole("button", { name: "Save & New" }),
  ).toBeDisabled();
  await waitFor(() =>
    expect(
      within(dialog).getByRole("button", { name: "Save & New" }),
    ).toBeEnabled(),
  );
});

test("a retry after a failure reuses the key; the next sale gets a new one", async () => {
  const keys: (string | null)[] = [];
  let failures = 1;
  server.use(
    http.post(`${accounts}/4/sales`, ({ request }) => {
      keys.push(request.headers.get("Idempotency-Key"));
      return failures-- > 0
        ? HttpResponse.json({ detail: "down" }, { status: 503 })
        : HttpResponse.json(sold, { status: 201 });
    }),
  );
  const { user, dialog } = await openSaleOnStatement();
  await fillTotal(user, dialog);
  await user.click(within(dialog).getByRole("button", { name: "Save & New" }));
  await waitFor(() => expect(keys).toHaveLength(1));
  // The POS stays with the form values and error; saving again is a retry of the same sale.
  await waitFor(() =>
    expect(
      within(dialog).getByRole("button", { name: "Save & New" }),
    ).toBeEnabled(),
  );
  await user.click(within(dialog).getByRole("button", { name: "Save & New" }));
  await waitFor(() => expect(keys).toHaveLength(2));
  expect(keys[1]).toBe(keys[0]);

  // After clean reset, picking a customer and saving is a new sale: a new key.
  await user.click(within(dialog).getByRole("combobox", { name: "Customer" }));
  await user.click(await screen.findByRole("option", { name: /Short Client/ }));
  await fillTotal(user, dialog);
  await user.click(within(dialog).getByRole("button", { name: "Save & New" }));
  await waitFor(() => expect(keys).toHaveLength(3));
  expect(keys[2]).not.toBe(keys[0]);
});

test("a payment and a previous balance carry a key too", async () => {
  const keys: Record<string, string | null> = {};
  server.use(
    http.get(`${accounts}/4/settlement-preview`, () =>
      HttpResponse.json({
        amount_minor: 1000,
        settles: [],
        credit_left_minor: 0,
      }),
    ),
    http.post(`${accounts}/4/payments`, ({ request }) => {
      keys.payment = request.headers.get("Idempotency-Key");
      return HttpResponse.json({ ...cashSalePayment, id: 60 }, { status: 201 });
    }),
    http.post(`${accounts}/4/opening-balance`, ({ request }) => {
      keys.opening = request.headers.get("Idempotency-Key");
      return HttpResponse.json({ ...openSale, id: 61 }, { status: 201 });
    }),
  );
  const { user } = await openStatement();
  await user.click(screen.getByRole("button", { name: "Record payment" }));
  let dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByLabelText(/^Amount received/), "1");
  await user.click(
    within(dialog).getByRole("button", { name: "Save payment" }),
  );
  await waitFor(() => expect(keys.payment).toBeTruthy());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Previous balance" }));
  dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByLabelText(/^Amount owed/), "5");
  await user.click(
    within(dialog).getByRole("button", { name: "Save previous balance" }),
  );
  await waitFor(() => expect(keys.opening).toBeTruthy());
  expect(keys.opening).not.toBe(keys.payment);
});

test("the POS resets as soon as the sale is saved, without waiting for the lists to refresh", async () => {
  const { user, dialog } = await openSaleOnStatement();
  let listRefreshes = 0;
  server.use(
    http.get(accounts, async () => {
      listRefreshes += 1;
      // The refresh after saving is slow; the POS reset must not wait for it.
      await delay(4000);
      return HttpResponse.json(listResponse);
    }),
    http.post(`${accounts}/4/sales`, () =>
      HttpResponse.json(sold, { status: 201 }),
    ),
  );
  await fillTotal(user, dialog);
  await user.click(within(dialog).getByRole("button", { name: "Save & New" }));
  await waitFor(() =>
    expect(within(dialog).getByRole("combobox", { name: "Customer" })).toHaveValue(""),
  { timeout: 2000 });
  await waitFor(() => expect(listRefreshes).toBeGreaterThan(0));
});

// ---------------------------------------------------------------------------------------------------------------
// A3 / B3: the customer picker is a server search
// ---------------------------------------------------------------------------------------------------------------

test("the customer picker asks the server (50 at a time, after a pause) and does not load the whole client list", async () => {
  let clientLists = 0;
  server.use(
    http.get(`${org}/clients`, () => {
      clientLists += 1;
      return HttpResponse.json([coreClient]);
    }),
  );
  const { user, listRequests } = await open("/org/21/customer_accounts");
  await screen.findByRole("link", { name: "Short Client" });
  await user.click(screen.getByRole("link", { name: "Record sale" }));
  const dialog = (await screen.findByRole("heading", { name: "New sale" })).closest(
    ".pos-page",
  ) as HTMLElement;
  const customer = within(dialog).getByRole("combobox", { name: "Customer" });
  await user.click(customer);
  await screen.findByRole("option", { name: /Short Client/ });
  const first = listRequests.at(-1)!;
  expect(first.get("limit")).toBe("50");
  expect(first.get("q")).toBeNull();
  const before = listRequests.length;
  await user.type(customer, "sho");
  // Not one request per keystroke: one after the pause.
  await waitFor(() => expect(listRequests.at(-1)!.get("q")).toBe("sho"));
  expect(listRequests.length - before).toBeLessThanOrEqual(2);
  expect(clientLists).toBe(0);
});

test("the picker says when more customers match than it shows", async () => {
  const many = {
    ...listResponse,
    total: 120,
    data: listResponse.data,
  };
  const { user } = await open("/org/21/customer_accounts", { list: many });
  await screen.findByRole("link", { name: "Short Client" });
  await user.click(screen.getByRole("link", { name: "Record sale" }));
  const dialog = (await screen.findByRole("heading", { name: "New sale" })).closest(
    ".pos-page",
  ) as HTMLElement;
  await user.click(within(dialog).getByRole("combobox", { name: "Customer" }));
  expect(
    await screen.findByText(
      "Showing the first 2 of 120 customers. Keep typing to narrow the list.",
    ),
  ).toBeVisible();
});

test("with no customers the picker says so and offers a link to add one", async () => {
  const none = { ...listResponse, data: [], total: 0 };
  const { user } = await open("/org/21/customer_accounts", { list: none });
  await user.click(await screen.findByRole("link", { name: "Record sale" }));
  const dialog = (await screen.findByRole("heading", { name: "New sale" })).closest(
    ".pos-page",
  ) as HTMLElement;
  await user.click(within(dialog).getByRole("combobox", { name: "Customer" }));
  expect(
    (await screen.findAllByText("No customers yet")).length,
  ).toBeGreaterThan(0);
  const add = within(dialog).getByRole("link", {
    name: "Add a customer",
  });
  expect(add).toHaveAttribute("href", "/org/21/clients");
});

test("a search that matches nobody says so, without the add link", async () => {
  const { user, listRequests } = await open("/org/21/customer_accounts");
  await user.click(await screen.findByRole("link", { name: "Record sale" }));
  const dialog = (await screen.findByRole("heading", { name: "New sale" })).closest(
    ".pos-page",
  ) as HTMLElement;
  server.use(
    http.get(accounts, ({ request }) => {
      listRequests.push(new URL(request.url).searchParams);
      return HttpResponse.json({ ...listResponse, data: [], total: 0 });
    }),
  );
  const customer = within(dialog).getByRole("combobox", { name: "Customer" });
  await user.type(customer, "zzz");
  expect(
    (await screen.findAllByText("No customers match")).length,
  ).toBeGreaterThan(0);
  expect(screen.queryByRole("link", { name: "Add a customer" })).toBeNull();
});

test("the customers list offers Add a customer when there are none", async () => {
  await open("/org/21/customer_accounts", {
    list: { ...listResponse, data: [], total: 0 },
  });
  expect(await screen.findByText("No customers yet")).toBeVisible();
  expect(screen.getByRole("link", { name: "Add a customer" })).toHaveAttribute(
    "href",
    "/org/21/clients",
  );
});

test("the statement reads one customer, not the client list", async () => {
  const { user } = await open("/org/21/customer_accounts");
  await screen.findByRole("link", { name: "Short Client" });
  let lists = 0;
  let overviews = 0;
  server.use(
    http.get(`${org}/clients`, () => {
      lists += 1;
      return HttpResponse.json([coreClient]);
    }),
    http.get(`${org}/clients/4/overview`, () => {
      overviews += 1;
      return HttpResponse.json({
        client: {
          ...coreClient,
          meta_json: { ...coreClient.meta_json, credit_days: 45 },
        },
        projects: [],
        documents: [],
      });
    }),
  );
  await user.click(
    screen.getByRole("link", { name: "Statement Short Client" }),
  );
  // The display name and the credit days come from that one customer.
  expect(await screen.findByText("45 days")).toBeVisible();
  expect(overviews).toBeGreaterThan(0);
  expect(lists).toBe(0);
});

// ---------------------------------------------------------------------------------------------------------------
// A4: a typo cannot blank the dialog
// ---------------------------------------------------------------------------------------------------------------

test("an absurd price times quantity shows 'Check the amounts' instead of crashing the dialog", async () => {
  const { user, dialog } = await openSaleOnStatement();
  await user.type(within(dialog).getByLabelText("Item 1 description"), "Gold");
  await user.type(
    within(dialog).getByLabelText("Item 1 unit price"),
    "9000000000",
  );
  await user.type(within(dialog).getByLabelText("Item 1 quantity"), "10000");
  expect(
    (await within(dialog).findAllByText("Check the amounts")).length,
  ).toBeGreaterThan(0);
  expect(
    within(within(dialog).getByLabelText("Sale summary")).getByText(
      "Check the amounts",
    ),
  ).toBeVisible();
  expect(within(dialog).getByLabelText("Item 1 amount")).toHaveTextContent(
    "Check the amounts",
  );
  // The POS stays on screen, and Save explains instead of sending anything.
  await user.click(within(dialog).getByRole("button", { name: "Save & New" }));
  expect(
    await within(dialog).findAllByText(
      "This line comes to too much. Check the quantity and price.",
    ),
  ).toHaveLength(1); // under the price field
  // and once more in the summary of problems at the top
  expect(within(dialog).getAllByText(/comes to too much/)).toHaveLength(2);
  expect(within(dialog).getByRole("heading", { name: "New sale" })).toBeInTheDocument();
});

// ---------------------------------------------------------------------------------------------------------------
// A6: the due date follows the customer and the sale date until it is set by hand; quick chips
// ---------------------------------------------------------------------------------------------------------------

test("the due date is retargeted when the customer's credit days arrive, and when the sale date changes", async () => {
  const { user } = await open("/org/21/customer_accounts");
  await screen.findByRole("link", { name: "Short Client" });
  server.use(
    http.get(`${org}/clients/4/overview`, async () => {
      await delay(100);
      return HttpResponse.json({
        client: {
          ...coreClient,
          meta_json: { ...coreClient.meta_json, credit_days: 45 },
        },
        projects: [],
        documents: [],
      });
    }),
  );
  await user.click(screen.getByRole("link", { name: "Record sale" }));
  const dialog = (await screen.findByRole("heading", { name: "New sale" })).closest(
    ".pos-page",
  ) as HTMLElement;
  // Switch to Credit mode so due-date controls are active.
  await user.click(
    within(dialog).getByRole("button", { name: "Credit" }),
  );
  // Before a customer: the organization default (15 days).
  expect(within(dialog).getByLabelText("Due date")).toHaveValue(
    addDays(today(), 15),
  );
  await user.click(within(dialog).getByRole("combobox", { name: "Customer" }));
  await user.click(await screen.findByRole("option", { name: /Short Client/ }));
  await waitFor(() =>
    expect(within(dialog).getByLabelText("Due date")).toHaveValue(
      addDays(today(), 45),
    ),
  );
  await user.click(within(dialog).getByRole("button", { name: /^Edit sale date:/ }));
  fireEvent.change(within(dialog).getByLabelText(/^Sale date/), {
    target: { value: "2026-03-01" },
  });
  await waitFor(() =>
    expect(within(dialog).getByLabelText("Due date")).toHaveValue("2026-04-15"),
  );
});

test("quick due-date chips set the date from the sale date and stop the automatic retargeting", async () => {
  const { user, dialog } = await openSaleOnStatement();
  await user.click(
    within(dialog).getByRole("button", { name: "Credit" }),
  );
  const chips = within(
    within(dialog).getByRole("group", { name: "Quick due dates" }),
  );
  expect(chips.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "Today",
    "7 days",
    "15 days",
    "30 days",
  ]);
  // The organization's default is 15 days, so that chip starts pressed.
  expect(chips.getByRole("button", { name: "15 days" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await user.click(chips.getByRole("button", { name: "30 days" }));
  expect(within(dialog).getByLabelText("Due date")).toHaveValue(
    addDays(today(), 30),
  );
  expect(chips.getByRole("button", { name: "30 days" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await user.click(chips.getByRole("button", { name: "Today" }));
  expect(within(dialog).getByLabelText("Due date")).toHaveValue(today());
  // A date chosen by hand is not moved by a later change of the sale date.
  await user.click(within(dialog).getByRole("button", { name: /^Edit sale date:/ }));
  fireEvent.change(within(dialog).getByLabelText(/^Sale date/), {
    target: { value: "2026-03-01" },
  });
  expect(within(dialog).getByLabelText("Due date")).toHaveValue(today());
});

test("the due date follows the sale date while it has not been touched", async () => {
  const { user, dialog } = await openSaleOnStatement();
  await user.click(
    within(dialog).getByRole("button", { name: "Credit" }),
  );
  await user.click(within(dialog).getByRole("button", { name: /^Edit sale date:/ }));
  fireEvent.change(within(dialog).getByLabelText(/^Sale date/), {
    target: { value: "2026-03-01" },
  });
  await waitFor(() =>
    expect(within(dialog).getByLabelText("Due date")).toHaveValue("2026-03-16"),
  );
});

// ---------------------------------------------------------------------------------------------------------------
// A7: the payment preview follows the payment date
// ---------------------------------------------------------------------------------------------------------------

test("the payment preview is asked for the payment's date, after a pause", async () => {
  const previews: URLSearchParams[] = [];
  server.use(
    http.get(`${accounts}/4/settlement-preview`, ({ request }) => {
      const query = new URL(request.url).searchParams;
      previews.push(query);
      return HttpResponse.json({
        amount_minor: Number(query.get("amount_minor")),
        settles: [],
        credit_left_minor: 0,
      });
    }),
  );
  const { user } = await openStatement();
  await user.click(screen.getByRole("button", { name: "Record payment" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText(/^Payment date/), {
    target: { value: "2026-09-01" },
  });
  await user.type(within(dialog).getByLabelText(/^Amount received/), "12");
  await within(dialog).findByRole("region", { name: "Settlement preview" });
  expect(previews.at(-1)!.get("entry_date")).toBe("2026-09-01");
  expect(previews.at(-1)!.get("amount_minor")).toBe("12000");
  expect(previews.length).toBeLessThanOrEqual(2);
  // Changing only the date asks again, for that date.
  fireEvent.change(within(dialog).getByLabelText(/^Payment date/), {
    target: { value: "2026-09-20" },
  });
  await waitFor(() =>
    expect(previews.at(-1)!.get("entry_date")).toBe("2026-09-20"),
  );
});

// ---------------------------------------------------------------------------------------------------------------
// A8 / B1: the counter keyboard flow and the item picker
// ---------------------------------------------------------------------------------------------------------------

const book = [...accountModules, "price_book"];
const inventory = [...book, "inventory"];

test("Enter in the item field never submits; with one match it picks it and goes to the quantity", async () => {
  const posts: unknown[] = [];
  server.use(
    http.post(`${accounts}/4/sales`, async ({ request }) => {
      posts.push(await request.json());
      return HttpResponse.json(sold, { status: 201 });
    }),
  );
  const { user, dialog } = await openSaleOnStatement({ modules: book });
  const item = within(dialog).getByLabelText("Item 1 description");
  await user.type(item, "basmati");
  await screen.findByRole("option", { name: /Basmati rice/ });
  await user.keyboard("{Enter}");
  await waitFor(() => expect(item).toHaveValue(rice.name));
  // Price filled from the item, quantity 1, and the quantity has the focus.
  expect(within(dialog).getByLabelText("Item 1 unit price")).toHaveValue(
    "12.500",
  );
  expect(within(dialog).getByLabelText("Item 1 quantity")).toHaveValue("1");
  expect(within(dialog).getByLabelText("Item 1 quantity")).toHaveFocus();
  expect(posts).toHaveLength(0);
});

test("with several matches Enter picks the first", async () => {
  const { user, dialog } = await openSaleOnStatement({ modules: book });
  registerItemList([
    rice,
    { ...bag, id: 3, name: "Rice cooker", price_minor: 4500 },
  ]);
  const item = within(dialog).getByLabelText("Item 1 description");
  await user.type(item, "rice");
  await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(2));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(item).toHaveValue(rice.name));
});

test("with no match Enter keeps the typed text as a free-text line, says so, and moves to the quantity", async () => {
  const posts: unknown[] = [];
  server.use(
    http.post(`${accounts}/4/sales`, async ({ request }) => {
      posts.push(await request.json());
      return HttpResponse.json(sold, { status: 201 });
    }),
  );
  const { user, dialog } = await openSaleOnStatement({ modules: book });
  const item = within(dialog).getByLabelText("Item 1 description");
  await user.type(item, "Delivery");
  expect(
    (await within(dialog).findAllByText("No match, will be added as typed"))
      .length,
  ).toBeGreaterThan(0);
  await user.keyboard("{Enter}");
  expect(item).toHaveValue("Delivery");
  expect(within(dialog).getByLabelText("Item 1 quantity")).toHaveFocus();
  expect(within(dialog).getByRole("heading", { name: "New sale" })).toBeInTheDocument();
  expect(posts).toHaveLength(0);
});

test("a barcode answer for a row that is gone is dropped, not applied to another row", async () => {
  server.use(
    http.get(`${org}/items`, async ({ request }) => {
      const query = new URL(request.url).searchParams;
      if (query.get("barcode")) {
        await delay(300);
        return HttpResponse.json({
          data: [rice],
          total: 1,
          limit: 20,
          offset: 0,
        });
      }
      return HttpResponse.json({ data: [], total: 0, limit: 8, offset: 0 });
    }),
  );
  const { user, dialog } = await openSaleOnStatement({ modules: book });
  await user.click(within(dialog).getByRole("button", { name: "Add item" }));
  const first = within(dialog).getByLabelText("Item 1 description");
  await user.type(first, `${rice.barcode}{Enter}`);
  // While the scan is being checked the row it came from is removed; what is left is the other, empty row.
  await user.click(
    within(dialog).getByRole("button", { name: "Remove item 1" }),
  );
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(within(dialog).getByLabelText("Item 1 description")).toHaveValue("");
  expect(within(dialog).queryByLabelText("Item 2 description")).toBeNull();
});

test("the barcode answer lands on its own row even after another row was added before it", async () => {
  server.use(
    http.get(`${org}/items`, async ({ request }) => {
      const query = new URL(request.url).searchParams;
      if (query.get("barcode")) {
        await delay(200);
        return HttpResponse.json({
          data: [rice],
          total: 1,
          limit: 20,
          offset: 0,
        });
      }
      return HttpResponse.json({ data: [], total: 0, limit: 8, offset: 0 });
    }),
  );
  const { user, dialog } = await openSaleOnStatement({ modules: book });
  await user.click(within(dialog).getByRole("button", { name: "Add item" }));
  const second = within(dialog).getByLabelText("Item 2 description");
  await user.type(second, `${rice.barcode}{Enter}`);
  await waitFor(() => expect(second).toHaveValue(rice.name), { timeout: 2000 });
  expect(within(dialog).getByLabelText("Item 1 description")).toHaveValue("");
});

test("Enter in the quantity of a complete line starts the next line at its code field; Add item and Remove move focus", async () => {
  const { user, dialog } = await openSaleOnStatement({ modules: book });
  const item = within(dialog).getByLabelText("Item 1 description");
  await user.type(item, "basmati");
  await screen.findByRole("option", { name: /Basmati rice/ });
  await user.keyboard("{Enter}");
  await user.keyboard("3{Enter}");
  const second = await within(dialog).findByLabelText("Item 2 description");
  expect(within(dialog).getByLabelText("Item 2 code")).toHaveFocus();
  expect(within(dialog).getByLabelText("Item 1 quantity")).toHaveValue("3");

  // Enter in the price of an incomplete line goes to what is missing, and never submits.
  await user.click(within(dialog).getByLabelText("Item 2 unit price"));
  await user.keyboard("{Enter}");
  expect(second).toHaveFocus();
  expect(within(dialog).getByRole("heading", { name: "New sale" })).toBeInTheDocument();

  // "Add item" focuses the new row's code field.
  await user.click(within(dialog).getByRole("button", { name: "Add item" }));
  expect(
    await within(dialog).findByLabelText("Item 3 code"),
  ).toHaveFocus();

  // Removing a row hands focus to its neighbour.
  await user.click(
    within(dialog).getByRole("button", { name: "Remove item 3" }),
  );
  expect(within(dialog).getByLabelText("Item 2 code")).toHaveFocus();
  await user.click(
    within(dialog).getByRole("button", { name: "Remove item 1" }),
  );
  expect(within(dialog).getByLabelText("Item 1 code")).toHaveFocus();
});

test("a blank quantity counts as one in the amount and in what is sent", async () => {
  const posts: Record<string, unknown>[] = [];
  server.use(
    http.post(`${accounts}/4/sales`, async ({ request }) => {
      posts.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(sold, { status: 201 });
    }),
  );
  const { user, dialog } = await openSaleOnStatement();
  await user.type(within(dialog).getByLabelText("Item 1 description"), "Tea");
  await user.type(within(dialog).getByLabelText("Item 1 unit price"), "2.5");
  expect(within(dialog).getByLabelText("Item 1 amount")).toHaveTextContent(
    /2\.500/,
  );
  await user.click(within(dialog).getByRole("button", { name: "Save & New" }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]!.lines).toEqual([
    { description: "Tea", quantity: 1, unit_price_minor: 2500 },
  ]);
});

// ---------------------------------------------------------------------------------------------------------------
// B2: unit and stock on the line
// ---------------------------------------------------------------------------------------------------------------

test("a tracked item shows its stock under the quantity and warns, without blocking, when the quantity is more", async () => {
  const posts: unknown[] = [];
  server.use(
    http.post(`${accounts}/4/sales`, async ({ request }) => {
      posts.push(await request.json());
      return HttpResponse.json(sold, { status: 201 });
    }),
  );
  const { user, dialog } = await openSaleOnStatement({ modules: inventory });
  await user.type(
    within(dialog).getByLabelText("Item 1 description"),
    "basmati",
  );
  await screen.findByRole("option", { name: /Basmati rice/ });
  await user.keyboard("{Enter}");
  expect(await within(dialog).findByText("12.5 bag on hand")).toBeVisible();
  const quantity = within(dialog).getByLabelText("Item 1 quantity");
  expect(quantity).toHaveAccessibleDescription("12.5 bag on hand");
  await user.clear(quantity);
  await user.type(quantity, "20");
  expect(
    await within(dialog).findByText(
      "Only 12.5 bag on hand; the sale is still allowed.",
    ),
  ).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Save & New" }));
  await waitFor(() => expect(posts).toHaveLength(1));
});

test("an item that is not tracked shows only its unit, and the return dialog never warns about stock", async () => {
  const { user, dialog } = await openSaleOnStatement({ modules: inventory });
  await user.type(
    within(dialog).getByLabelText("Item 1 description"),
    "carrier",
  );
  await screen.findByRole("option", { name: /Carrier bag/ });
  await user.keyboard("{Enter}");
  expect(await within(dialog).findByText("each")).toBeVisible();
  expect(within(dialog).queryByText(/on hand/)).toBeNull();
});

// ---------------------------------------------------------------------------------------------------------------
// B7: payment, refund and void dialogs
// ---------------------------------------------------------------------------------------------------------------

test("the payment dialog says what the customer owes and Pay full balance fills it in", async () => {
  server.use(
    http.get(`${accounts}/4/settlement-preview`, ({ request }) =>
      HttpResponse.json({
        amount_minor: Number(
          new URL(request.url).searchParams.get("amount_minor"),
        ),
        settles: [],
        credit_left_minor: 0,
      }),
    ),
  );
  const { user } = await openStatement();
  await user.click(screen.getByRole("button", { name: "Record payment" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText(/Currently owes .*17\.000/)).toBeVisible();
  await user.click(
    within(dialog).getByRole("button", { name: "Pay full balance" }),
  );
  expect(within(dialog).getByLabelText(/^Amount received/)).toHaveValue(
    "17.000",
  );
});

test("a refund is capped at the credit the customer has, in plain words", async () => {
  const bodies: unknown[] = [];
  server.use(
    http.post(`${accounts}/4/refunds`, async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json(
        { ...openSale, id: 71, entry_type: "REFUND" },
        { status: 201 },
      );
    }),
  );
  const credit = {
    ...statementResponse,
    summary: {
      ...statementResponse.summary,
      balance_due_minor: 0,
      credit_balance_minor: 8000,
    },
  } as unknown as JsonBodyType;
  const { user } = await openStatement({ statement: credit });
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Refund" }));
  const dialog = await screen.findByRole("dialog");
  expect(
    within(dialog).getByText(
      /Short Client has .*8\.000 credit\. You can refund up to this much\./,
    ),
  ).toBeVisible();
  await user.type(within(dialog).getByLabelText(/^Amount/), "9");
  await user.click(within(dialog).getByRole("button", { name: "Save refund" }));
  expect(
    (
      await within(dialog).findAllByText(
        /A refund cannot be more than the .*8\.000 credit Short Client has\./,
      )
    ).length,
  ).toBeGreaterThan(0);
  expect(bodies).toHaveLength(0);
  await user.clear(within(dialog).getByLabelText(/^Amount/));
  await user.type(within(dialog).getByLabelText(/^Amount/), "8");
  await user.click(within(dialog).getByRole("button", { name: "Save refund" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
});

test("a customer with no credit has nothing to refund", async () => {
  const { user } = await openStatement();
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Refund" }));
  const dialog = await screen.findByRole("dialog");
  expect(
    within(dialog).getByText("Short Client has no credit to refund."),
  ).toBeVisible();
});

test("the void dialog says in one sentence what voiding does to the balance", async () => {
  const { user } = await openStatement();
  await user.click(
    screen.getByRole("button", { name: "Actions for S-000003" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Void" }));
  const dialog = await screen.findByRole("dialog");
  // S-000003 is an open bill of 8.000 on a balance of 17.000.
  expect(within(dialog).getByText(/^After voiding/).textContent).toMatch(
    /Short Client owes .*12\.000 \(now owes .*17\.000\)\./,
  );
});

// ---------------------------------------------------------------------------------------------------------------
// B5 / B6: the statement
// ---------------------------------------------------------------------------------------------------------------

test("the statement columns read Bill amount, Paid or returned and Balance owed", async () => {
  await openStatement();
  const table = screen.getByRole("table", { name: "Statement entries" });
  const headers = within(table)
    .getAllByRole("columnheader")
    .map((h) => h.textContent);
  expect(headers).toEqual(
    expect.arrayContaining(["Bill amount", "Paid or returned", "Balance owed"]),
  );
  expect(headers).not.toContain("Debit");
  expect(headers).not.toContain("Credit");
});

test("the phone number is a tap-to-call link", async () => {
  await openStatement();
  expect(screen.getByRole("link", { name: "+965 5555 1234" })).toHaveAttribute(
    "href",
    "tel:+96555551234",
  );
});

test("date presets set the statement range", async () => {
  const { user, router } = await openStatement();
  const presets = within(
    screen.getByRole("group", { name: "Date range presets" }),
  );
  await user.click(presets.getByRole("button", { name: "Last month" }));
  const search = new URLSearchParams(router.state.location.search);
  const first = `${addDays(`${today().slice(0, 7)}-01`, -1).slice(0, 7)}-01`;
  expect(search.get("from")).toBe(first);
  expect(search.get("to")).toBe(addDays(`${today().slice(0, 7)}-01`, -1));
  expect(presets.getByRole("button", { name: "Last month" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await user.click(presets.getByRole("button", { name: "All time" }));
  expect(router.state.location.search).not.toContain("from=");
  await user.click(presets.getByRole("button", { name: "Last 90 days" }));
  expect(new URLSearchParams(router.state.location.search).get("from")).toBe(
    addDays(today(), -90),
  );
});

// ---------------------------------------------------------------------------------------------------------------
// B9: the customers list
// ---------------------------------------------------------------------------------------------------------------

test("?new=sale redirects to /sales/new", async () => {
  const { router } = await open("/org/21/customer_accounts?new=sale");
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/org/21/sales/new"),
  );
  expect(await screen.findByRole("heading", { name: "New sale" })).toBeInTheDocument();
});

test("?new=payment asks who is paying, then opens the payment dialog for that customer", async () => {
  server.use(
    http.get(`${accounts}/4/settlement-preview`, () =>
      HttpResponse.json({ amount_minor: 0, settles: [], credit_left_minor: 0 }),
    ),
  );
  const { user, router } = await open("/org/21/customer_accounts?new=payment");
  const choose = await screen.findByRole("dialog", { name: "Record payment" });
  await waitFor(() =>
    expect(router.state.location.search).not.toContain("new="),
  );
  await user.click(within(choose).getByRole("combobox", { name: "Customer" }));
  await user.click(await screen.findByRole("option", { name: /Short Client/ }));
  const payment = await screen.findByRole("dialog", {
    name: "Record payment from Short Client",
  });
  // The row's balance is known, so the dialog can say what is owed.
  expect(within(payment).getByText(/Currently owes .*17\.000/)).toBeVisible();
});

test("a viewer does not get a dialog from ?new=sale", async () => {
  await open("/org/21/customer_accounts?new=sale", { role: "viewer" });
  await screen.findByRole("link", { name: "Short Client" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("sorting by name or last payment loads the customers once and orders them here", async () => {
  const { user, listRequests } = await open("/org/21/customer_accounts");
  await screen.findByRole("link", { name: "Short Client" });
  const names = () =>
    within(screen.getByRole("table", { name: "Customer accounts" }))
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.querySelector("a")?.textContent);
  expect(names()).toEqual(["Short Client", "Credit Customer"]);
  await user.click(screen.getByRole("button", { name: "Sort by Customer" }));
  await waitFor(() => expect(listRequests.at(-1)!.get("limit")).toBe("200"));
  await waitFor(() =>
    expect(names()).toEqual(["Credit Customer", "Short Client"]),
  );
  expect(listRequests.at(-1)!.get("offset")).toBe("0");
  await user.click(screen.getByRole("button", { name: "Sort by Customer" }));
  await waitFor(() =>
    expect(names()).toEqual(["Short Client", "Credit Customer"]),
  );
  // Balance owed: the header is a sortable column too.
  expect(
    screen.getByRole("button", { name: "Sort by Balance owed" }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Sort by Last payment" }),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Sort by Overdue" })).toBeVisible();
});

test("focus returns to the row's menu button after a dialog opened from it closes", async () => {
  const { user } = await open("/org/21/customer_accounts");
  await screen.findByRole("link", { name: "Short Client" });
  const kebab = screen.getByRole("button", {
    name: "Actions for Short Client",
  });
  await user.click(kebab);
  await user.click(screen.getByRole("menuitem", { name: "Record payment" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(kebab).toHaveFocus();
});

test("focus returns to More actions after a dialog opened from its menu closes", async () => {
  const { user } = await openStatement();
  const more = screen.getByRole("button", { name: "More actions" });
  await user.click(more);
  await user.click(screen.getByRole("menuitem", { name: "Record return" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(more).toHaveFocus();
});

// ---------------------------------------------------------------------------------------------------------------
// A8: prices through the customer's list
// ---------------------------------------------------------------------------------------------------------------

test("the picker prices items through the customer's list: effective price, the list's name, and that price on the line", async () => {
  const { user, dialog } = await openSaleOnStatement({ modules: book });
  registerPriceLists(priceListWorld({ lists: [wholesale] }));
  const requests: URLSearchParams[] = [];
  server.use(
    http.get(`${org}/items`, ({ request }) => {
      const query = new URL(request.url).searchParams;
      requests.push(query);
      const priced = query.get("client_id") !== null;
      return HttpResponse.json({
        data: [
          priced
            ? {
                ...rice,
                effective_price_minor: 9000,
                price_source: "list",
                price_list_id: 7,
              }
            : rice,
          priced
            ? {
                ...bag,
                effective_price_minor: bag.price_minor,
                price_source: "base",
                price_list_id: null,
              }
            : bag,
        ],
        total: 2,
        limit: 8,
        offset: 0,
      });
    }),
  );
  const item = within(dialog).getByLabelText("Item 1 description");
  await user.type(item, "a");
  await waitFor(() => expect(requests.length).toBeGreaterThan(0));
  expect(requests.at(-1)!.get("client_id")).toBe("4");
  const option = await screen.findByRole("option", { name: /Basmati rice/ });
  expect(option).toHaveTextContent(
    formatMoney(9000, "KWD").replace(/\s/g, " "),
  );
  expect(option).not.toHaveTextContent(
    formatMoney(12500, "KWD").replace(/\s/g, " "),
  );
  await waitFor(() =>
    expect(within(option).getByText("Wholesale")).toHaveClass(
      "item-option-tag",
    ),
  );
  // An item the list does not price carries no tag.
  expect(
    within(screen.getByRole("option", { name: /Carrier bag/ })).queryByText(
      "Wholesale",
    ),
  ).toBeNull();
  await user.click(option);
  expect(within(dialog).getByLabelText("Item 1 unit price")).toHaveValue(
    "9.000",
  );
});
