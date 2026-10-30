import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { AuthProvider } from "../../auth/provider";
import { WorkspaceContext } from "../../app/workspace-context";
import type { Role } from "../../api/contracts";
import { ToastProvider } from "../../design-system";
import { base, server } from "../../test/identity-fixtures";
import { coreOrg, coreSetup } from "../../test/core-fixtures";
import { registerItemList } from "../../test/item-fixtures";
import {
  oldList,
  priceListWorld,
  registerPriceLists,
  staff,
  wholesale,
} from "../../test/price-list-fixtures";
import { chooseOption, optionLabels, shownOption } from "../../test/select";
import { PriceListSelect } from "./price-list-select";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

/** Mount the select the way a customer screen would: inside a workspace, with the value its parent read. */
async function mountSelect(options: {
  value: number | null;
  role?: Role;
  modules?: string[];
  disabled?: boolean;
  lists?: typeof wholesale[];
}) {
  const modules = options.modules ?? ["clients", "price_book", "customer_accounts"];
  registerItemList([]);
  const world = registerPriceLists(
    priceListWorld({
      lists: options.lists ?? [wholesale, staff, oldList],
      assignments: [
        { client_id: 4, client_name: "Legal Client", price_list_id: options.value },
      ],
    }),
  );
  // The app loads with the price book so its workspace exists; the host below gets the modules under test.
  const app = await coreSetup(
    "/org/21/price_book/price-lists",
    options.role ?? "owner",
    ["clients", "price_book", "customer_accounts"],
  );
  await screen.findByText("Wholesale");
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: (
          <WorkspaceContext.Provider
            value={{
              context: app.store.capture(21),
              organization: coreOrg,
              role: options.role ?? "owner",
              modules,
            }}
          >
            <div data-testid="host">
              <PriceListSelect
                clientId={4}
                value={options.value}
                disabled={options.disabled}
              />
            </div>
          </WorkspaceContext.Provider>
        ),
      },
    ],
    { initialEntries: ["/"] },
  );
  render(
    <QueryClientProvider client={app.queryClient}>
      <ToastProvider>
        <AuthProvider store={app.store} bootstrap={false}>
          <RouterProvider router={router} />
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { ...app, world, host: () => screen.getByTestId("host") };
}

test("offers Standard and every active list, never an archived one, and shows the customer's current list", async () => {
  const { user, host } = await mountSelect({ value: 7 });
  const control = await within(host()).findByRole("combobox", { name: "Price list" });
  await waitFor(() => expect(shownOption(control)).toBe("Wholesale"));
  expect(await optionLabels(user, control)).toEqual([
    "Standard (base prices)",
    "Staff",
    "Wholesale",
  ]);
});

test("choosing a list saves it for the customer and keeps showing it", async () => {
  const { user, host, world } = await mountSelect({ value: null });
  const control = await within(host()).findByRole("combobox", { name: "Price list" });
  await waitFor(() => expect(shownOption(control)).toBe("Standard (base prices)"));
  await chooseOption(user, control, "Wholesale");
  await waitFor(() => expect(world.assignments[0]?.price_list_id).toBe(7));
  const put = world.requests.find((r) => r.method === "PUT" && r.path.endsWith("/price-list"));
  expect(put?.path).toBe("/customer-accounts/4/price-list");
  expect(put?.body).toEqual({ price_list_id: 7 });
  expect(await screen.findByText("Price list updated.")).toBeVisible();
  // The parent still passes null, yet the saved choice stays on screen.
  expect(shownOption(control)).toBe("Wholesale");
});

test("choosing Standard sends null so the customer goes back to base prices", async () => {
  const { user, host, world } = await mountSelect({ value: 7 });
  const control = await within(host()).findByRole("combobox", { name: "Price list" });
  await waitFor(() => expect(shownOption(control)).toBe("Wholesale"));
  await chooseOption(user, control, "Standard (base prices)");
  await waitFor(() => expect(world.assignments[0]?.price_list_id).toBeNull());
  expect(
    world.requests.find((r) => r.method === "PUT" && r.path.endsWith("/price-list"))?.body,
  ).toEqual({ price_list_id: null });
});

test("a refused change goes back to the previous list and says why", async () => {
  const { user, host } = await mountSelect({ value: 7 });
  server.use(
    http.put(`${base}/organizations/:id/customer-accounts/:client/price-list`, () =>
      HttpResponse.json(
        { detail: "An archived price list cannot be assigned to a customer" },
        { status: 409 },
      ),
    ),
  );
  const control = await within(host()).findByRole("combobox", { name: "Price list" });
  await waitFor(() => expect(shownOption(control)).toBe("Wholesale"));
  await chooseOption(user, control, "Staff");
  expect(
    await screen.findByText("An archived price list cannot be assigned to a customer"),
  ).toBeVisible();
  await waitFor(() => expect(shownOption(control)).toBe("Wholesale"));
});

test("a customer still on an archived list sees it named as archived", async () => {
  const { host } = await mountSelect({ value: 9 });
  const control = await within(host()).findByRole("combobox", { name: "Price list" });
  await waitFor(() => expect(shownOption(control)).toBe("Old prices (archived)"));
});

test("viewers, and a disabled select, see the list name as text", async () => {
  const viewer = await mountSelect({ value: 7, role: "viewer" });
  expect(await within(viewer.host()).findByText("Wholesale")).toBeVisible();
  expect(within(viewer.host()).queryByRole("combobox")).toBeNull();
});

test("a disabled select shows the name as text and cannot be changed", async () => {
  const { host } = await mountSelect({ value: null, disabled: true });
  expect(await within(host()).findByText("Standard (base prices)")).toBeVisible();
  expect(within(host()).queryByRole("combobox")).toBeNull();
});

test("without the price book module it renders nothing", async () => {
  const { host } = await mountSelect({
    value: null,
    modules: ["clients", "customer_accounts"],
  });
  expect(host()).toBeEmptyDOMElement();
});
