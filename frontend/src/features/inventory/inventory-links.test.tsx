import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import type { Role } from "../../api/contracts";
import {
  modules,
  movement,
  openStock,
  paged,
  rice,
} from "../../test/inventory-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const lastList = (requests: URL[]) =>
  requests.filter((url) => url.searchParams.get("limit") === "20").at(-1)!
    .searchParams;

test("the Low stock and Negative stock tiles are filter toggles that use the same stock parameter as the dropdown", async () => {
  const { user, requests, router } = await openStock();
  await screen.findByRole("link", { name: "Rice" });
  const low = screen.getByRole("button", { name: "Show only low stock items" });
  const negative = screen.getByRole("button", {
    name: "Show only negative stock items",
  });
  expect(low).toHaveAttribute("aria-pressed", "false");
  expect(negative).toHaveAttribute("aria-pressed", "false");

  await user.click(low);
  await waitFor(() => expect(lastList(requests).get("stock")).toBe("low"));
  expect(router.state.location.search).toContain("stock=low");
  expect(low).toHaveAttribute("aria-pressed", "true");
  expect(negative).toHaveAttribute("aria-pressed", "false");
  // The dropdown and the filter chip show the same state.
  await user.click(screen.getByRole("button", { name: "Filters" }));
  expect(
    (screen.getByLabelText("Stock level") as HTMLInputElement).value,
  ).toBe("Low stock");
  await user.click(screen.getByRole("button", { name: "Done" }));

  await user.click(negative);
  await waitFor(() => expect(lastList(requests).get("stock")).toBe("negative"));
  expect(low).toHaveAttribute("aria-pressed", "false");
  expect(negative).toHaveAttribute("aria-pressed", "true");

  // Pressing the active tile clears the filter.
  await user.click(negative);
  await waitFor(() => expect(lastList(requests).has("stock")).toBe(false));
  expect(negative).toHaveAttribute("aria-pressed", "false");
  expect(router.state.location.search).not.toContain("stock=");
});

test("tracked and not-tracked items are a two-option switch bound to ?view=untracked", async () => {
  const { user, router, requests } = await openStock();
  await screen.findByRole("link", { name: "Rice" });
  const group = screen.getByRole("group", { name: "Items to show" });
  const tracked = within(group).getByRole("button", { name: "Tracked items" });
  const untracked = within(group).getByRole("button", {
    name: "Not tracked yet (2)",
  });
  expect(tracked).toHaveAttribute("aria-pressed", "true");
  expect(untracked).toHaveAttribute("aria-pressed", "false");

  await user.click(untracked);
  await waitFor(() =>
    expect(router.state.location.search).toContain("view=untracked"),
  );
  await waitFor(() =>
    expect(lastList(requests).get("track_stock")).toBe("false"),
  );
  expect(untracked).toHaveAttribute("aria-pressed", "true");
  expect(tracked).toHaveAttribute("aria-pressed", "false");

  // A stock-level tile leaves the untracked view (those items have no levels).
  await user.click(
    screen.getByRole("button", { name: "Show only low stock items" }),
  );
  await waitFor(() =>
    expect(router.state.location.search).not.toContain("view="),
  );
  expect(tracked).toHaveAttribute("aria-pressed", "true");

  await user.click(untracked);
  await user.click(tracked);
  await waitFor(() =>
    expect(router.state.location.search).not.toContain("view="),
  );
});

test("a viewer is told why there is nothing to change on the stock page", async () => {
  await openStock("viewer");
  await screen.findByRole("link", { name: "Rice" });
  expect(
    screen.getByText(/You can view stock but not change it\./),
  ).toBeVisible();
});

test("an owner is not shown the view-only hint", async () => {
  await openStock("owner");
  await screen.findByRole("link", { name: "Rice" });
  expect(screen.queryByText(/but not change it/)).toBeNull();
});

async function openItem(role: Role, orgModules: string[]) {
  const setup = await coreSetup("/org/21/inventory/1", role, orgModules);
  server.use(
    http.get(`${base}/organizations/21/items/1`, () => HttpResponse.json(rice)),
    http.get(`${base}/organizations/21/stock-movements`, () =>
      HttpResponse.json(
        paged(
          [
            movement(3, {
              quantity_milli: -1000,
              reason: "sale",
              reference_type: "account_entry",
              reference_id: 12,
              movement_date: "2026-10-07",
            }),
            movement(2, {
              quantity_milli: -500,
              reason: "sale",
              reference_type: "document",
              reference_id: 7,
              movement_date: "2026-10-06",
            }),
          ],
          2,
        ),
      ),
    ),
  );
  await setup.queryClient.invalidateQueries();
  return setup;
}

test("the item page has an Edit item link to the price book and a sale reference opens the sale when Sales is on", async () => {
  await openItem("owner", [...modules, "sales"]);
  expect(await screen.findByRole("heading", { name: "Rice" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Edit item" })).toHaveAttribute(
    "href",
    "/org/21/price_book?table.q=SKU-1",
  );
  const table = await screen.findByRole("table", { name: "Stock movements" });
  expect(within(table).getByRole("link", { name: "Account entry 12" })).toHaveAttribute(
    "href",
    "/org/21/sales/12",
  );
  // An invoice reference carries no customer or sale to open, so it stays text.
  expect(within(table).getByText("Document 7")).toBeVisible();
  expect(within(table).queryByRole("link", { name: "Document 7" })).toBeNull();
});

test("without the Sales module a movement reference stays plain text", async () => {
  await openItem("owner", modules);
  const table = await screen.findByRole("table", { name: "Stock movements" });
  expect(within(table).getByText("Account entry 12")).toBeVisible();
  expect(
    within(table).queryByRole("link", { name: "Account entry 12" }),
  ).toBeNull();
});

test("a viewer sees no Edit item and is told the page is view-only", async () => {
  await openItem("viewer", modules);
  await screen.findByRole("heading", { name: "Rice" });
  expect(screen.queryByRole("link", { name: "Edit item" })).toBeNull();
  expect(
    screen.getByText(/You can view this item's stock but not change it\./),
  ).toBeVisible();
});
