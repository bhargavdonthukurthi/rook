import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

test("module switch is named, keyboard operable, and keeps core modules disabled", async () => {
  let modules = ["dashboard", "clients", "team"];
  const updates: string[][] = [];
  const { user, queryClient } = await coreSetup("/org/21/settings/modules");
  server.use(
    http.get(`${base}/organizations/21/modules`, () =>
      HttpResponse.json(modules),
    ),
    http.put(`${base}/organizations/21/modules`, async ({ request }) => {
      const body = (await request.json()) as { enabled_modules: string[] };
      modules = body.enabled_modules;
      updates.push(modules);
      return HttpResponse.json(modules);
    }),
  );
  await queryClient.invalidateQueries();
  await user.click(
    await screen.findByText(/Advanced: Industry presets & individual modules/i),
  );
  const clients = await screen.findByRole("switch", { name: "Clients" });
  expect(clients).toHaveAttribute("aria-checked", "true");
  clients.focus();
  await user.keyboard(" ");
  // Hiding a module is confirmed first; nothing is sent until the user agrees.
  const confirm = await screen.findByRole("alertdialog", {
    name: "Hide Clients?",
  });
  expect(confirm).toHaveTextContent(/all of its data is kept/);
  expect(updates).toHaveLength(0);
  await user.click(
    within(confirm).getByRole("button", { name: "Hide module" }),
  );
  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).not.toContain("clients");
  await waitFor(() => expect(clients).toHaveAttribute("aria-checked", "false"));
  clients.focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(updates).toHaveLength(2));
  expect(updates[1]).toContain("clients");
  expect(screen.getByRole("switch", { name: "Dashboard" })).toBeDisabled();
});

test("cancelling the hide confirmation keeps the module on and sends nothing", async () => {
  const updates: string[][] = [];
  const { user, queryClient } = await coreSetup("/org/21/settings/modules");
  server.use(
    http.get(`${base}/organizations/21/modules`, () =>
      HttpResponse.json(["dashboard", "clients", "team"]),
    ),
    http.put(`${base}/organizations/21/modules`, async ({ request }) => {
      updates.push(
        ((await request.json()) as { enabled_modules: string[] })
          .enabled_modules,
      );
      return HttpResponse.json(updates[0]);
    }),
  );
  await queryClient.invalidateQueries();
  await user.click(
    await screen.findByText(/Advanced: Industry presets & individual modules/i),
  );
  const clients = await screen.findByRole("switch", { name: "Clients" });
  await user.click(clients);
  const confirm = await screen.findByRole("alertdialog", {
    name: "Hide Clients?",
  });
  await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(clients).toHaveAttribute("aria-checked", "true");
  expect(updates).toHaveLength(0);
});

test("core modules show a visible Always on hint and are locked", async () => {
  const { user, queryClient } = await coreSetup("/org/21/settings/modules");
  server.use(
    http.get(`${base}/organizations/21/modules`, () =>
      HttpResponse.json(["dashboard", "clients", "team"]),
    ),
  );
  await queryClient.invalidateQueries();
  await user.click(
    await screen.findByText(/Advanced: Industry presets & individual modules/i),
  );
  const dashboard = await screen.findByRole("switch", { name: "Dashboard" });
  expect(dashboard).toBeDisabled();
  expect(dashboard).toHaveAccessibleDescription(/Always on$/);
  expect(within(dashboard).getByText("Always on")).toBeVisible();
  expect(
    within(screen.getByRole("switch", { name: "Clients" })).queryByText(
      "Always on",
    ),
  ).toBeNull();
});

test("a viewer sees why module switches are disabled", async () => {
  const { user } = await coreSetup("/org/21/settings/modules", "viewer");
  expect(
    await screen.findByText(
      "Only organization owners and administrators can change apps and features.",
    ),
  ).toBeVisible();
  expect(
    screen.getByRole("switch", { name: "Invoicing & Quotes" }),
  ).toBeDisabled();
  await user.click(
    screen.getByText(/Advanced: Industry presets & individual modules/i),
  );
  expect(screen.getByRole("switch", { name: "Clients" })).toBeDisabled();
});
