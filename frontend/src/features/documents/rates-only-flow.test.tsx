import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, within, waitFor, act } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { chooseOption } from "../../test/select";

const quote = {
  id: 8,
  org_id: 21,
  kind: "quote",
  reference: "Q-RATES",
  recipient: "Client Eight",
  status: "approved",
  issue_date: "2026-10-27",
  currency: "AED",
  total_minor: 0,
  items_json:
    '[{"description":"Cable tray","quantity":1000,"unitPrice":23.76}]',
  meta_json: { quote_pricing_mode: "rates_only", unknown: { keep: 1 } },
};
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  localStorage.clear();
});
afterAll(() => server.close());
function handlers(row: Record<string, unknown> = quote) {
  server.use(
    http.get(`${base}/organizations/21/documents/8`, () =>
      HttpResponse.json(row),
    ),
    http.get(`${base}/organizations/21/documents`, () =>
      HttpResponse.json([row]),
    ),
    http.get(`${base}/organizations/21/documents/8/transitions`, () =>
      HttpResponse.json({
        kind: "quote",
        status: row.status,
        allowed: [],
        money_locked: false,
        can_record_payment: false,
      }),
    ),
    http.get(`${base}/organizations/21/tax-rates`, () => HttpResponse.json([])),
  );
}
test("rates-only detail suppresses total, retains rates and requires invoice review", async () => {
  handlers();
  const { user } = await coreSetup("/org/21/quotes/8");
  await screen.findByRole("heading", { name: "Q-RATES" });
  const summary = screen.getByRole("region", { name: "Q-RATES summary" });
  expect(within(summary).getByText("Rates only")).toBeVisible();
  expect(within(summary).queryByText("AED 0.00")).toBeNull();
  // Line items moved to the Related tab of the record page.
  await user.click(screen.getByRole("tab", { name: "Related" }));
  expect(screen.getByText("Cable tray")).toBeVisible();
  expect(screen.queryByRole("columnheader", { name: "Amount" })).toBeNull();
  expect(
    screen.getByRole("button", { name: "Create project from quote" }),
  ).toBeEnabled();
  await user.click(
    screen.getByRole("button", { name: "Create project from quote" }),
  );
  const projectDialog = screen.getByRole("dialog", {
    name: "Create project from quote",
  });
  expect(within(projectDialog).getByText("Trade rate card")).toBeVisible();
  await user.click(within(projectDialog).getByRole("button", { name: "Cancel" }));
  await user.click(screen.getByRole("button", { name: "Convert to invoice" }));
  const dialog = screen.getByRole("dialog", {
    name: "Convert quote to invoice",
  });
  expect(
    within(dialog).getByRole("button", { name: "Review & Edit" }),
  ).toBeEnabled();
  expect(
    within(dialog).queryByRole("button", { name: "Convert Now" }),
  ).toBeNull();
});
test("zero-priced quotes still display their saved monetary total", async () => {
  handlers({ ...quote, meta_json: { quote_pricing_mode: "priced" } });
  await coreSetup("/org/21/quotes/8");
  await screen.findByRole("heading", { name: "Q-RATES" });
  const summary = screen.getByRole("region", { name: "Q-RATES summary" });
  expect(within(summary).getByText("AED 0.00")).toBeVisible();
  expect(within(summary).queryByText("Rates only")).toBeNull();
});
test("quote list shows rates-only instead of a zero monetary value", async () => {
  handlers();
  const { router } = await coreSetup("/org/21/quotes/8");
  await screen.findByRole("heading", { name: "Q-RATES" });
  server.use(
    http.get(`${base}/organizations/21/documents`, () =>
      HttpResponse.json([quote]),
    ),
  );
  await act(async () => {
    await router.navigate("/org/21/quotes");
  });
  const link = await screen.findByRole("link", { name: "Q-RATES" });
  const row = link.closest("tr")!;
  expect(within(row).getByText("Rates only")).toBeVisible();
  expect(within(row).queryByText("AED 0.00")).toBeNull();
});
test("editing an existing quote explicitly persists pricing intent and keeps reference quantities", async () => {
  handlers({ ...quote, status: "draft", meta_json: { unknown: { keep: 1 } } });
  let payload: Record<string, unknown> | undefined;
  server.use(
    http.put(`${base}/organizations/21/documents/8`, async ({ request }) => {
      payload = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({
        ...quote,
        ...payload,
        status: "draft",
        updated_at: "v2",
      });
    }),
  );
  const { user } = await coreSetup("/org/21/quotes/8/edit");
  await chooseOption(
    user,
    await screen.findByRole("combobox", { name: "Quote pricing" }),
    "Rates only",
  );
  // "Rates only" is now also an option label of the Quote pricing select, so scope to the live total.
  expect(
    within(screen.getByRole("group", { name: "Document total" })).getByText(
      "Rates only",
      { exact: true },
    ),
  ).toBeVisible();
  expect(screen.queryByRole("region", { name: "Document totals" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() =>
    expect(payload?.meta_json).toMatchObject({
      quote_pricing_mode: "rates_only",
      unknown: { keep: 1 },
    }),
  );
  expect(payload?.items).toEqual([
    expect.objectContaining({ quantity: 1000, unit_price: 23.76 }),
  ]);
});
