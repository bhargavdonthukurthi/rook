import { beforeAll, afterAll, afterEach, expect, test, describe } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { bag, registerItemList, rice } from "../../test/item-fixtures";
import { formatMoney } from "../../domain/money";
import { chooseOption } from "../../test/select";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const savedDoc = {
  id: 8,
  org_id: 21,
  client_id: 4,
  project_id: null,
  kind: "invoice",
  reference: "INV8",
  recipient: "Legal Client",
  status: "draft",
  issue_date: "2026-10-10",
  due_date: "2026-10-25",
  currency: "KWD",
  items_json: "[]",
  total_minor: 0,
  balance_due_minor: 0,
  meta_json: {},
  updated_at: "v1",
};

function editorHandlers(captured: { payload?: Record<string, unknown> }) {
  server.use(
    http.get(`${base}/organizations/21/tax-rates`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/21/documents/8/transitions`, () =>
      HttpResponse.json({
        kind: "invoice",
        status: "draft",
        allowed: [],
        money_locked: false,
        can_record_payment: false,
      }),
    ),
    http.post(`${base}/organizations/21/documents`, async ({ request }) => {
      captured.payload = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...savedDoc, ...captured.payload });
    }),
  );
}

const withBook = ["clients", "projects", "invoices", "quotes", "price_book"];
const lineItems = (payload?: Record<string, unknown>) =>
  (payload?.items ?? []) as Record<string, unknown>[];

describe("item picker in the document editor", () => {
  test("search shows price, SKU and on-hand; picking fills description, rate and the item link", async () => {
    const captured: { payload?: Record<string, unknown> } = {};
    editorHandlers(captured);
    registerItemList([rice, bag]);
    const { user } = await coreSetup(
      "/org/21/invoices/new?clientId=4",
      "owner",
      [...withBook, "inventory"],
    );
    const description = await screen.findByLabelText("Item 1 description");
    expect(description).toHaveAttribute("role", "combobox");
    await user.type(description, "rice");
    const option = await screen.findByRole("option", { name: /Basmati rice/ });
    expect(option).toHaveTextContent(
      formatMoney(12500, "KWD").replace(/\s/g, " "),
    );
    expect(option).toHaveTextContent("RICE-5");
    expect(option).toHaveTextContent("12.5 bag on hand");
    // The other item does not match the search.
    expect(screen.queryByRole("option", { name: /Carrier bag/ })).toBeNull();
    await user.click(option);

    expect(description).toHaveValue(rice.name);
    // KWD has three decimals; the price is written as exact decimal text from minor units.
    expect(screen.getByLabelText("Item 1 rate")).toHaveValue("12.500");
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(captured.payload).toBeDefined());
    expect(lineItems(captured.payload)[0]).toEqual({
      description: rice.name,
      quantity: 1,
      unit_price: 12.5,
      type: "standard",
      item_id: 1,
    });
  });

  test("Enter on a scanned barcode picks the exact match immediately", async () => {
    const captured: { payload?: Record<string, unknown> } = {};
    editorHandlers(captured);
    const requests = registerItemList([rice, bag]);
    const { user } = await coreSetup(
      "/org/21/invoices/new?clientId=4",
      "owner",
      withBook,
    );
    const description = await screen.findByLabelText("Item 1 description");
    await user.type(description, `${rice.barcode}{Enter}`);
    await waitFor(() => expect(description).toHaveValue(rice.name));
    expect(requests.some((q) => q.get("barcode") === rice.barcode)).toBe(true);
    expect(screen.getByLabelText("Item 1 rate")).toHaveValue("12.500");
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(captured.payload).toBeDefined());
    expect(lineItems(captured.payload)[0]).toMatchObject({ item_id: 1 });
  });

  test("an unknown barcode is reported and the text stays as typed", async () => {
    editorHandlers({});
    registerItemList([rice]);
    const { user } = await coreSetup(
      "/org/21/invoices/new?clientId=4",
      "owner",
      withBook,
    );
    const description = await screen.findByLabelText("Item 1 description");
    await user.type(description, "9990001112223{Enter}");
    expect(
      (await screen.findAllByText("No item has the barcode 9990001112223."))
        .length,
    ).toBeGreaterThan(0);
    expect(description).toHaveValue("9990001112223");
  });

  test("free text still works: Enter moves on, and no item link is sent", async () => {
    const captured: { payload?: Record<string, unknown> } = {};
    editorHandlers(captured);
    registerItemList([rice]);
    const { user } = await coreSetup(
      "/org/21/invoices/new?clientId=4",
      "owner",
      withBook,
    );
    const description = await screen.findByLabelText("Item 1 description");
    await user.type(description, "Site visit{Enter}");
    // The grid's own Enter handling ran: focus went to the next cell instead of picking something.
    expect(screen.getByLabelText("Item 1 quantity")).toHaveFocus();
    await user.click(screen.getByLabelText("Item 1 rate"));
    await user.clear(screen.getByLabelText("Item 1 rate"));
    await user.type(screen.getByLabelText("Item 1 rate"), "40");
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(captured.payload).toBeDefined());
    const [line] = lineItems(captured.payload);
    expect(line).toMatchObject({ description: "Site visit", unit_price: 40 });
    expect(line).not.toHaveProperty("item_id");
  });

  test("typing over a picked line turns it back into free text", async () => {
    const captured: { payload?: Record<string, unknown> } = {};
    editorHandlers(captured);
    registerItemList([rice]);
    const { user } = await coreSetup(
      "/org/21/invoices/new?clientId=4",
      "owner",
      withBook,
    );
    const description = await screen.findByLabelText("Item 1 description");
    await user.type(description, "rice");
    await user.click(
      await screen.findByRole("option", { name: /Basmati rice/ }),
    );
    await user.type(description, " (special)");
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(captured.payload).toBeDefined());
    const [line] = lineItems(captured.payload);
    expect(line).toMatchObject({ description: `${rice.name} (special)` });
    expect(line).not.toHaveProperty("item_id");
  });

  test("a document in another currency gets the item but not its price", async () => {
    const captured: { payload?: Record<string, unknown> } = {};
    editorHandlers(captured);
    registerItemList([rice]);
    const { user } = await coreSetup(
      "/org/21/invoices/new?clientId=4",
      "owner",
      withBook,
    );
    const description = await screen.findByLabelText("Item 1 description");
    await chooseOption(user, screen.getByLabelText("Currency"), /USD/);
    await user.type(description, "rice");
    await user.click(
      await screen.findByRole("option", { name: /Basmati rice/ }),
    );
    expect(description).toHaveValue(rice.name);
    expect(screen.getByLabelText("Item 1 rate")).toHaveValue("0");
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(captured.payload).toBeDefined());
    expect(lineItems(captured.payload)[0]).toMatchObject({
      item_id: 1,
      unit_price: 0,
    });
  });

  test("without the price_book module the description is a plain field and never calls the items API", async () => {
    editorHandlers({});
    let calls = 0;
    server.use(
      http.get(`${base}/organizations/21/items`, () => {
        calls += 1;
        return HttpResponse.json({ data: [], total: 0, limit: 8, offset: 0 });
      }),
    );
    const { user } = await coreSetup("/org/21/invoices/new?clientId=4");
    const description = await screen.findByLabelText("Item 1 description");
    expect(description).not.toHaveAttribute("role", "combobox");
    await user.type(description, "rice{Enter}");
    expect(calls).toBe(0);
  });

  test("keyboard: arrows move through results and Enter picks the active one", async () => {
    editorHandlers({});
    registerItemList([rice, { ...bag, id: 3, name: "Rice cooker" }]);
    const { user } = await coreSetup(
      "/org/21/invoices/new?clientId=4",
      "owner",
      withBook,
    );
    const description = await screen.findByLabelText("Item 1 description");
    await user.type(description, "rice");
    const list = await screen.findByRole("listbox");
    expect(within(list).getAllByRole("option")).toHaveLength(2);
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(description).toHaveAttribute(
      "aria-activedescendant",
      within(list).getAllByRole("option")[1]!.id,
    );
    await user.keyboard("{Enter}");
    await waitFor(() => expect(description).toHaveValue("Rice cooker"));
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  });

  test("searchMode='code' searches numeric/text SKU & barcode instantaneously and Enter picks top match into Qty", async () => {
    const numericItem = {
      ...bag,
      id: 42,
      name: "Cement 50kg",
      sku: "10125",
      barcode: "8901234567890",
      price_minor: 35000,
    };
    editorHandlers({});
    registerItemList([rice, numericItem]);
    const { user } = await coreSetup(
      "/org/21/sales/new",
      "owner",
      [...withBook, "customer_accounts", "sales"],
    );
    const code = await screen.findByLabelText("Item 1 code");
    await user.type(code, "10125");
    const option = await screen.findByRole("option", { name: /10125 — Cement 50kg/ });
    expect(option).toBeVisible();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.getByLabelText("Item 1 description")).toHaveValue("Cement 50kg"),
    );
    expect(screen.getByLabelText("Item 1 quantity")).toHaveFocus();
  });
});
