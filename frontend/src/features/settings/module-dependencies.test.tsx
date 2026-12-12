import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

async function openModules(initial: string[], status = 200) {
  let modules = initial;
  const updates: string[][] = [];
  const { user, queryClient } = await coreSetup("/org/21/settings/modules");
  server.use(
    http.get(`${base}/organizations/21/modules`, () =>
      HttpResponse.json(modules),
    ),
    http.put(`${base}/organizations/21/modules`, async ({ request }) => {
      const body = (await request.json()) as { enabled_modules: string[] };
      updates.push(body.enabled_modules);
      if (status !== 200)
        return HttpResponse.json(
          { detail: "Module 'inventory' requires: ['price_book']" },
          { status },
        );
      modules = body.enabled_modules;
      return HttpResponse.json(modules);
    }),
  );
  await queryClient.invalidateQueries();
  await user.click(
    await screen.findByText(/Advanced: Industry presets & individual modules/i),
  );
  await screen.findByRole("switch", { name: "Inventory" });
  return { user, updates };
}

test("turning Inventory on also turns Price book on and says so", async () => {
  const { user, updates } = await openModules(["dashboard", "team", "clients"]);
  await waitFor(() =>
    expect(screen.getByRole("switch", { name: "Inventory" })).toHaveAttribute(
      "aria-checked",
      "false",
    ),
  );
  await user.click(screen.getByRole("switch", { name: "Inventory" }));
  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).toEqual(
    expect.arrayContaining(["inventory", "price_book", "clients"]),
  );
  expect(
    await screen.findByText(
      "Inventory needs Price book, so Price book was turned on too.",
    ),
  ).toBeVisible();
  await waitFor(() =>
    expect(screen.getByRole("switch", { name: "Price book" })).toHaveAttribute(
      "aria-checked",
      "true",
    ),
  );
});

test("turning Inventory on when Price book is already on adds no notice", async () => {
  const { user, updates } = await openModules([
    "dashboard",
    "team",
    "price_book",
  ]);
  await user.click(screen.getByRole("switch", { name: "Inventory" }));
  await waitFor(() => expect(updates).toHaveLength(1));
  expect(screen.queryByText(/was turned on too/)).toBeNull();
});

test("Price book cannot be turned off while Inventory is on", async () => {
  const { user, updates } = await openModules([
    "dashboard",
    "team",
    "price_book",
    "inventory",
  ]);
  await user.click(screen.getByRole("switch", { name: "Price book" }));
  expect(
    await screen.findByText(
      "Price book cannot be turned off while Inventory is on. Turn it off first.",
    ),
  ).toBeVisible();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(updates).toHaveLength(0);
  expect(screen.getByRole("switch", { name: "Price book" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
});

test("Clients cannot be turned off while Customer accounts or Goods held is on", async () => {
  const { user, updates } = await openModules([
    "dashboard",
    "team",
    "clients",
    "customer_accounts",
    "goods_ledger",
  ]);
  await user.click(screen.getByRole("switch", { name: "Clients" }));
  expect(
    await screen.findByText(
      "Clients cannot be turned off while Customer accounts and Goods held are on. Turn them off first.",
    ),
  ).toBeVisible();
  expect(updates).toHaveLength(0);
});

test("Price book can be turned off after Inventory is off", async () => {
  const { user, updates } = await openModules([
    "dashboard",
    "team",
    "price_book",
  ]);
  await user.click(screen.getByRole("switch", { name: "Price book" }));
  await user.click(await screen.findByRole("button", { name: "Hide module" }));
  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).not.toContain("price_book");
});

test("a 422 from the server explains the dependency rules instead of a generic error", async () => {
  const { user } = await openModules(["dashboard", "team", "clients"], 422);
  await user.click(screen.getByRole("switch", { name: "Goods held" }));
  // The UI rules allow this (Clients is on) but the server refuses it.
  expect(
    await screen.findByText(/Some of these modules depend on each other/),
  ).toBeVisible();
});

test("Solution bundle card enables workflow modules and Optional Features toggle updates meta_json", async () => {
  const savedBodies: Record<string, unknown>[] = [];
  let modules = ["dashboard", "team"];
  const updates: string[][] = [];
  const { user, queryClient } = await coreSetup("/org/21/settings/modules");
  server.use(
    http.get(`${base}/organizations/21/modules`, () =>
      HttpResponse.json(modules),
    ),
    http.put(`${base}/organizations/21/modules`, async ({ request }) => {
      modules = ((await request.json()) as { enabled_modules: string[] })
        .enabled_modules;
      updates.push(modules);
      return HttpResponse.json(modules);
    }),
    http.put(`${base}/organizations/21`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      savedBodies.push(body);
      return HttpResponse.json({ id: 21, ...body });
    }),
  );
  await queryClient.invalidateQueries();
  const invoicingSwitch = await screen.findByRole("switch", {
    name: "Invoicing & Quotes",
  });
  await user.click(invoicingSwitch);
  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).toEqual(
    expect.arrayContaining(["clients", "quotes", "invoices", "payments"]),
  );

  const retentionSwitch = screen.getByRole("switch", {
    name: "Retention & Progress Billing",
  });
  await user.click(retentionSwitch);
  await waitFor(() => expect(savedBodies).toHaveLength(1));
  const features = (
    savedBodies[0]?.meta_json as { features?: Record<string, boolean> } | undefined
  )?.features;
  expect(features?.milestone_billing).toBe(true);
});
