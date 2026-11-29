import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import type { Role } from "../../api/contracts";
import { chooseOption, optionLabels } from "../../test/select";
import { movement, openStock, rice, summary } from "../../test/inventory-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const MOVEMENTS = `${base}/organizations/21/stock-movements`;
const itemField = (dialog: HTMLElement) => within(dialog).getByLabelText(/^Item/);
const reasonField = (dialog: HTMLElement) => within(dialog).getByLabelText(/^Reason/);

async function openDialog(role: Role = "owner") {
  const setup = await openStock(role, [rice]);
  await setup.user.click(await screen.findByRole("button", { name: "Add stock" }));
  const dialog = await screen.findByRole("dialog", { name: "Add stock" });
  await chooseOption(setup.user, itemField(dialog), "Rice");
  await within(dialog).findByText(/On hand now/);
  await setup.user.type(within(dialog).getByLabelText(/^Quantity/), "3");
  return { ...setup, dialog };
}

test("a member can record opening, purchase and return but not an adjustment (owners and admins can)", async () => {
  const member = await openDialog("member");
  expect(await optionLabels(member.user, reasonField(member.dialog))).toEqual([
    "Opening stock (what you already have)",
    "Purchase / received from supplier",
    "Customer return",
  ]);
});

test.each(["owner", "admin"] as const)("an %s sees the Adjustment reason", async (role) => {
  const { user, dialog } = await openDialog(role);
  expect(await optionLabels(user, reasonField(dialog))).toContain("Adjustment (count correction)");
});

test("a viewer gets no Add stock button and no value column; a cashier gets Add stock without value", async () => {
  for (const [role, canAdd] of [
    ["cashier", true],
    ["viewer", false],
  ] as const) {
    const { queryClient } = await openStock(role, [{ ...rice, cost_price_minor: null }]);
    server.use(
      http.get(`${base}/organizations/21/stock/summary`, () =>
        HttpResponse.json({ ...summary, stock_value_minor: null, archived_stock_value_minor: null }),
      ),
    );
    await queryClient.invalidateQueries();
    await screen.findByText("Rice");
    await screen.findByRole("region", { name: "Tracked items" });
    expect(Boolean(screen.queryByRole("button", { name: "Add stock" }))).toBe(canAdd);
    expect(screen.queryByRole("region", { name: "Stock value" })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Value" })).toBeNull();
    expect(screen.getByRole("columnheader", { name: "On hand" })).toBeVisible();
    document.body.replaceChildren();
  }
});

test("an owner sees the Stock value tile and Value column; a null value from the server hides the tile instead of showing zero", async () => {
  const { queryClient } = await openStock("owner", [rice]);
  const tile = await screen.findByRole("region", { name: "Stock value" });
  await waitFor(() => expect(tile).toHaveTextContent(/123[.,]456/));
  expect(screen.getByRole("columnheader", { name: "Value" })).toBeVisible();
  server.use(
    http.get(`${base}/organizations/21/stock/summary`, () =>
      HttpResponse.json({ ...summary, stock_value_minor: null }),
    ),
  );
  await queryClient.invalidateQueries();
  await waitFor(() => expect(screen.queryByRole("region", { name: "Stock value" })).toBeNull());
  expect(screen.getByRole("region", { name: "Tracked items" })).toBeVisible();
});

function keysSeen() {
  const keys: (string | null)[] = [];
  return keys;
}

test("a double click sends one request", async () => {
  const keys = keysSeen();
  server.use(
    http.post(MOVEMENTS, async ({ request }) => {
      keys.push(request.headers.get("Idempotency-Key"));
      await new Promise((resolve) => setTimeout(resolve, 150));
      return HttpResponse.json(movement(20), { status: 201 });
    }),
  );
  const { user, dialog } = await openDialog();
  const save = within(dialog).getByRole("button", { name: "Record movement" });
  await Promise.all([user.dblClick(save)]);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add stock" })).toBeNull());
  expect(keys).toHaveLength(1);
  expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
});

test("a retry after a failure reuses the same Idempotency-Key", async () => {
  const keys = keysSeen();
  server.use(
    http.post(MOVEMENTS, ({ request }) => {
      keys.push(request.headers.get("Idempotency-Key"));
      return keys.length === 1
        ? HttpResponse.json({ detail: "boom" }, { status: 503 })
        : HttpResponse.json(movement(21), { status: 201 });
    }),
  );
  const { user, dialog } = await openDialog();
  const save = () => within(dialog).getByRole("button", { name: "Record movement" });
  await user.click(save());
  await waitFor(() => expect(keys).toHaveLength(1));
  await waitFor(() => expect(save()).toBeEnabled());
  await user.click(save());
  await waitFor(() => expect(keys).toHaveLength(2));
  expect(keys[1]).toBe(keys[0]);
});

test("the next dialog after a success uses a new key", async () => {
  const keys = keysSeen();
  server.use(
    http.post(MOVEMENTS, ({ request }) => {
      keys.push(request.headers.get("Idempotency-Key"));
      return HttpResponse.json(movement(22), { status: 201 });
    }),
  );
  const first = await openDialog();
  await first.user.click(within(first.dialog).getByRole("button", { name: "Record movement" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add stock" })).toBeNull());
  await first.user.click(await screen.findByRole("button", { name: "Add stock" }));
  const dialog = await screen.findByRole("dialog", { name: "Add stock" });
  await chooseOption(first.user, itemField(dialog), "Rice");
  await within(dialog).findByText(/On hand now/);
  await first.user.type(within(dialog).getByLabelText(/^Quantity/), "2");
  await first.user.click(within(dialog).getByRole("button", { name: "Record movement" }));
  await waitFor(() => expect(keys).toHaveLength(2));
  expect(keys[1]).not.toBe(keys[0]);
});

test("the server's role and sign messages are shown as written", async () => {
  server.use(
    http.post(MOVEMENTS, () =>
      HttpResponse.json({ detail: "Only an owner or admin can record a stock adjustment" }, { status: 403 }),
    ),
  );
  const { user, dialog } = await openDialog();
  await user.click(within(dialog).getByRole("button", { name: "Record movement" }));
  expect(await within(dialog).findByText("Only an owner or admin can record a stock adjustment")).toBeVisible();
});
