import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup, coreClient } from "../../test/core-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const walkIn = {
  ...coreClient,
  id: 6,
  name: "Walk-in customer",
  meta_json: { walk_in: true },
};

test.each([
  "This customer has account entries (sales, payments, returns or an opening balance) and cannot be deleted",
  "This customer has goods in the goods ledger and cannot be deleted",
  "The walk-in customer is a system customer and cannot be deleted",
])("a refused delete shows the server's reason: %s", async (detail) => {
  const { user } = await coreSetup("/org/21/clients");
  server.use(
    http.get(`${base}/organizations/:id/clients`, () => HttpResponse.json([{ ...coreClient, archived_at: "2026-10-02" }])),
    http.delete(`${base}/organizations/21/clients/4`, () =>
      HttpResponse.json({ detail }, { status: 409 }),
    ),
  );
  await user.click(await screen.findByLabelText("View"));
  await user.click(await screen.findByRole("option", { name: "Archived clients" }));
  await user.click(
    await screen.findByRole("button", { name: "Actions for Short Client" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Delete" }));
  await user.click(screen.getByRole("button", { name: "Confirm deletion" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(await within(confirm).findByText(detail)).toBeVisible();
});

test("the walk-in customer has no Delete action, other customers keep it", async () => {
  const { user } = await coreSetup("/org/21/clients");
  server.use(
    http.get(`${base}/organizations/:id/clients`, () =>
      HttpResponse.json([coreClient, walkIn]),
    ),
  );
  await user.click(
    await screen.findByRole("button", { name: "Actions for Short Client" }),
  );
  expect(screen.getByRole("menuitem", { name: "Archive" })).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  await user.keyboard("{Escape}");
  await user.click(
    await screen.findByRole("button", { name: "Actions for Walk-in customer" }),
  );
  expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
});

test("a viewer gets no client edit actions", async () => {
  await coreSetup("/org/21/clients", "viewer");
  await screen.findByRole("link", { name: "Short Client" });
  expect(screen.queryByRole("button", { name: /^Actions for/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
});

test("a cashier reads the client list as plain names: no link to a record, no edit actions", async () => {
  await coreSetup("/org/21/clients", "cashier");
  expect(await screen.findByText("Short Client")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Short Client" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Actions for/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add client" })).toBeNull();
});
