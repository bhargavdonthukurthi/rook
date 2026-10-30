import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { bag, registerItemList, rice } from "../../test/item-fixtures";
import { chooseOption, optionLabels } from "../../test/select";
import { STANDARD_UNITS, STARTER_CATEGORIES } from "./item-options";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const modules = ["clients", "price_book"];
const SUGGEST = `${base}/organizations/21/items/suggest-sku`;

/** Capture the body of the next item create request. */
function captureCreate() {
  const captured: { body?: Record<string, unknown> } = {};
  server.use(
    http.post(`${base}/organizations/21/items`, async ({ request }) => {
      captured.body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...bag, id: 9, ...captured.body });
    }),
  );
  return captured;
}

async function openAdd(role: "owner" | "member" = "owner") {
  const setup = await coreSetup("/org/21/price_book", role, modules);
  await screen.findByText(rice.name);
  await setup.user.click(screen.getByRole("button", { name: "Add item" }));
  const dialog = await screen.findByRole("dialog");
  return { ...setup, dialog };
}

test("the category list holds the categories items use first, then every starter category, each once", async () => {
  registerItemList([rice, bag]);
  const { user, dialog } = await openAdd();
  const labels = await optionLabels(
    user,
    within(dialog).getByLabelText(/^Category/),
  );
  // Used by items: Groceries and Supplies. Groceries is also a starter name and is not listed twice.
  expect(labels.slice(0, 2)).toEqual(["Groceries", "Supplies"]);
  expect(labels).toHaveLength(STARTER_CATEGORIES.length + 1);
  expect(labels).toEqual(expect.arrayContaining([...STARTER_CATEGORIES]));
  expect(new Set(labels).size).toBe(labels.length);
});

test("a shop with no items still sees the starter categories", async () => {
  registerItemList([]);
  const setup = await coreSetup("/org/21/price_book", "owner", modules);
  await setup.user.click(
    (await screen.findAllByRole("button", { name: "Add item" }))[0]!,
  );
  const dialog = await screen.findByRole("dialog");
  const labels = await optionLabels(
    setup.user,
    within(dialog).getByLabelText(/^Category/),
  );
  expect(labels).toEqual([...STARTER_CATEGORIES]);
});

test("a category that is not in the list is created from the typed text, sent as typed, and can be cleared", async () => {
  registerItemList([rice]);
  const captured = captureCreate();
  const { user, dialog } = await openAdd();
  const category = within(dialog).getByLabelText(/^Category/);
  await user.type(category, "Garden tools");
  await user.click(
    await within(dialog).findByRole("option", {
      name: 'Create "Garden tools"',
    }),
  );
  expect(category).toHaveDisplayValue("Garden tools");
  // Clearable: the selection can be removed again.
  await user.click(
    within(dialog).getByRole("button", { name: "Clear selection" }),
  );
  expect(category).toHaveDisplayValue("");
  await user.type(category, "Garden tools");
  await user.click(
    await within(dialog).findByRole("option", {
      name: 'Create "Garden tools"',
    }),
  );
  await user.type(within(dialog).getByLabelText(/^Name/), "Spade");
  await user.type(within(dialog).getByLabelText(/^Price/), "2");
  await user.click(within(dialog).getByRole("button", { name: "Save item" }));
  await waitFor(() => expect(captured.body).toBeDefined());
  expect(captured.body).toMatchObject({
    name: "Spade",
    category: "Garden tools",
    unit: "each",
  });
});

test("the unit list offers the standard units and the units items already use, and the stored value is the short text", async () => {
  registerItemList([rice, { ...bag, id: 4, name: "Cloth", unit: "roll" }]);
  const captured = captureCreate();
  const { user, dialog } = await openAdd();
  const unit = within(dialog).getByLabelText(/^Unit/);
  expect(unit).toHaveDisplayValue("Each");
  const labels = await optionLabels(user, unit);
  expect(labels.slice(0, STANDARD_UNITS.length)).toEqual(
    STANDARD_UNITS.map((standard) => standard.label),
  );
  // "bag" and "each" are standard units already; "roll" is only used by an item.
  expect(labels.slice(STANDARD_UNITS.length)).toEqual(["roll"]);

  await chooseOption(user, unit, "Kilogram (kg)");
  expect(unit).toHaveDisplayValue("Kilogram (kg)");
  await user.type(within(dialog).getByLabelText(/^Name/), "Flour");
  await user.type(within(dialog).getByLabelText(/^Price/), "1");
  await user.click(within(dialog).getByRole("button", { name: "Save item" }));
  await waitFor(() => expect(captured.body).toBeDefined());
  expect(captured.body).toMatchObject({ unit: "kg" });
});

test("a unit that is not in the list is created from the typed text; a common spelling maps to the standard unit", async () => {
  registerItemList([rice]);
  const captured = captureCreate();
  const { user, dialog } = await openAdd();
  const unit = within(dialog).getByLabelText(/^Unit/);
  await user.click(unit);
  await user.clear(unit);
  await user.type(unit, "bunch");
  await user.click(
    await within(dialog).findByRole("option", { name: 'Create "bunch"' }),
  );
  expect(unit).toHaveDisplayValue("bunch");
  await user.type(within(dialog).getByLabelText(/^Name/), "Spinach");
  await user.type(within(dialog).getByLabelText(/^Price/), "1");
  await user.click(within(dialog).getByRole("button", { name: "Save item" }));
  await waitFor(() => expect(captured.body).toBeDefined());
  expect(captured.body).toMatchObject({ unit: "bunch" });
});

test("typing a common unit word creates the standard stored unit", async () => {
  registerItemList([rice]);
  const { user, dialog } = await openAdd();
  const unit = within(dialog).getByLabelText(/^Unit/);
  await user.click(unit);
  await user.clear(unit);
  await user.type(unit, "Kilogram");
  await user.click(
    await within(dialog).findByRole("option", { name: 'Create "Kilogram"' }),
  );
  expect(unit).toHaveDisplayValue("Kilogram (kg)");
});

test("an item with an unlisted unit keeps it selectable when edited", async () => {
  registerItemList([{ ...rice, unit: "roll" }]);
  const { user } = await coreSetup("/org/21/price_book", "owner", modules);
  await user.click(
    await screen.findByRole("button", { name: `Edit ${rice.name}` }),
  );
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByLabelText(/^Unit/)).toHaveDisplayValue("roll");
});

test("Generate fills the SKU from the suggestion for the chosen category, and the SKU stays editable or empty", async () => {
  registerItemList([rice]);
  const asked: URLSearchParams[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.get(SUGGEST, async ({ request }) => {
      asked.push(new URL(request.url).searchParams);
      await gate;
      return HttpResponse.json({ sku: "HAR-0001" });
    }),
  );
  const captured = captureCreate();
  const { user, dialog } = await openAdd();
  expect(
    within(dialog).getByText(/Leave empty if you do not use SKUs/),
  ).toBeVisible();
  await chooseOption(
    user,
    within(dialog).getByLabelText(/^Category/),
    "Hardware",
  );
  await user.type(within(dialog).getByLabelText(/^Name/), "Nails");
  const generate = within(dialog).getByRole("button", { name: "Generate" });
  const sku = within(dialog).getByLabelText(/^SKU/);
  await user.click(generate);
  // Busy while the suggestion is on its way.
  await waitFor(() => expect(generate).toBeDisabled());
  expect(generate).toHaveAttribute("aria-busy", "true");
  release();
  await waitFor(() => expect(sku).toHaveValue("HAR-0001"));
  expect(generate).toBeEnabled();
  expect(asked[0]?.get("category")).toBe("Hardware");
  expect(asked[0]?.get("name")).toBe("Nails");

  await user.type(sku, "X");
  expect(sku).toHaveValue("HAR-0001X");
  await user.clear(sku);
  await user.type(within(dialog).getByLabelText(/^Price/), "2");
  await user.click(within(dialog).getByRole("button", { name: "Save item" }));
  await waitFor(() => expect(captured.body).toBeDefined());
  // Emptied again: no SKU is sent.
  expect(captured.body).toMatchObject({ sku: null });
});

test("without a category the suggestion request carries none", async () => {
  registerItemList([rice]);
  const asked: URLSearchParams[] = [];
  server.use(
    http.get(SUGGEST, ({ request }) => {
      asked.push(new URL(request.url).searchParams);
      return HttpResponse.json({ sku: "ITM-0001" });
    }),
  );
  const { user, dialog } = await openAdd();
  await user.click(within(dialog).getByRole("button", { name: "Generate" }));
  await waitFor(() =>
    expect(within(dialog).getByLabelText(/^SKU/)).toHaveValue("ITM-0001"),
  );
  expect(asked[0]?.has("category")).toBe(false);
});

test("a generated SKU that another item took meanwhile is a 409 on the SKU field, and Generate offers the next one", async () => {
  registerItemList([rice]);
  const suggestions = ["GRO-0001", "GRO-0002"];
  server.use(
    http.get(SUGGEST, () =>
      HttpResponse.json({ sku: suggestions.shift() ?? "GRO-0099" }),
    ),
    http.post(`${base}/organizations/21/items`, async ({ request }) => {
      const body = (await request.json()) as { sku: string };
      if (body.sku === "GRO-0001")
        return HttpResponse.json(
          { detail: "SKU 'GRO-0001' is already used by another item" },
          { status: 409 },
        );
      return HttpResponse.json({ ...bag, id: 9, ...body });
    }),
  );
  const { user, dialog } = await openAdd();
  await chooseOption(
    user,
    within(dialog).getByLabelText(/^Category/),
    "Groceries",
  );
  await user.type(within(dialog).getByLabelText(/^Name/), "Salt");
  await user.type(within(dialog).getByLabelText(/^Price/), "1");
  const sku = within(dialog).getByLabelText(/^SKU/);
  await user.click(within(dialog).getByRole("button", { name: "Generate" }));
  await waitFor(() => expect(sku).toHaveValue("GRO-0001"));
  await user.click(within(dialog).getByRole("button", { name: "Save item" }));
  expect(
    await within(dialog).findByText("Another item already uses this SKU"),
  ).toBeVisible();
  expect(sku).toHaveAttribute("aria-invalid", "true");

  await user.click(within(dialog).getByRole("button", { name: "Generate" }));
  await waitFor(() => expect(sku).toHaveValue("GRO-0002"));
  expect(
    within(dialog).queryByText("Another item already uses this SKU"),
  ).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "Save item" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("a failed suggestion shows the problem on the SKU field and leaves the form usable", async () => {
  registerItemList([rice]);
  server.use(
    http.get(SUGGEST, () =>
      HttpResponse.json({ detail: "boom" }, { status: 503 }),
    ),
  );
  const { user, dialog } = await openAdd();
  await user.click(within(dialog).getByRole("button", { name: "Generate" }));
  await waitFor(() =>
    expect(within(dialog).getByLabelText(/^SKU/)).toHaveAttribute(
      "aria-invalid",
      "true",
    ),
  );
  expect(within(dialog).getByRole("button", { name: "Generate" })).toBeEnabled();
});

test("viewers cannot add items, so they never reach the form or the SKU suggestion", async () => {
  registerItemList([rice]);
  let suggested = 0;
  server.use(
    http.get(SUGGEST, () => {
      suggested += 1;
      return HttpResponse.json({ sku: "ITM-0001" });
    }),
  );
  await coreSetup("/org/21/price_book", "viewer", modules);
  await screen.findByText(rice.name);
  expect(screen.queryByRole("button", { name: "Add item" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
  expect(screen.queryByRole("button", { name: "Generate" })).toBeNull();
  expect(suggested).toBe(0);
});
