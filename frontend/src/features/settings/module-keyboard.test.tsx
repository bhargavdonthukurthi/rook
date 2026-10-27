import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { screen, waitFor } from "@testing-library/react";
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
  const clients = await screen.findByRole("switch", { name: "Clients" });
  expect(clients).toHaveAttribute("aria-checked", "true");
  clients.focus();
  await user.keyboard(" ");
  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).not.toContain("clients");
  await waitFor(() => expect(clients).toHaveAttribute("aria-checked", "false"));
  clients.focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(updates).toHaveLength(2));
  expect(updates[1]).toContain("clients");
  expect(screen.getByRole("switch", { name: "Dashboard" })).toBeDisabled();
});
