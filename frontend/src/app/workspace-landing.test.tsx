import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { coreSetup } from "../test/core-fixtures";
import { base, server } from "../test/identity-fixtures";
import { intendedDestination } from "../auth/login-page";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());
const destinations: [string[], string, string][] = [
  [["letters", "employees"], "Employees", "employees"],
  [["clients", "projects"], "Projects", "projects"],
  [[], "Team & Accounts", "team"],
];
test.each(destinations)(
  "org root with %j opens authorized %s in source order",
  async (modules, heading, route) => {
    let dashboardReads = 0;
    server.use(
      http.get(`${base}/organizations/:id/employees`, () =>
        HttpResponse.json([]),
      ),
      http.get(`${base}/organizations/:id/members`, () =>
        HttpResponse.json([]),
      ),
      http.get(`${base}/organizations/:id/dashboard`, () => {
        dashboardReads++;
        return HttpResponse.json({});
      }),
    );
    const { router } = await coreSetup("/org/21", "owner", modules);
    expect(await screen.findByRole("heading", { name: heading })).toBeVisible();
    expect(router.state.location.pathname).toBe(`/org/21/${route}`);
    expect(dashboardReads).toBe(0);
  },
);
// A switched-off module and an unknown address are different states now (design-standard 5):
// the former keeps "Page unavailable", the latter is a real 404.
test.each([
  ["dashboard", "Page unavailable"],
  ["unknown-child", "Page not found"],
])(
  "explicit %s denial can return to an available workspace without a loop",
  async (path, title) => {
    let dashboardReads = 0;
    server.use(
      http.get(`${base}/organizations/:id/employees`, () =>
        HttpResponse.json([]),
      ),
      http.get(`${base}/organizations/:id/dashboard`, () => {
        dashboardReads++;
        return HttpResponse.json({});
      }),
    );
    const { user, router } = await coreSetup(`/org/21/${path}`, "owner", [
      "employees",
      "letters",
    ]);
    expect(await screen.findByRole("heading", { name: title })).toBeVisible();
    await user.click(screen.getByRole("link", { name: "Return to workspace" }));
    expect(
      await screen.findByRole("heading", { name: "Employees" }),
    ).toBeVisible();
    expect(router.state.location.pathname).toBe("/org/21/employees");
    expect(dashboardReads).toBe(0);
  },
);
test("login retains a membership-validated organization root for module-aware landing", () => {
  expect(intendedDestination("/org/22", [{ id: 22 }])).toBe("/org/22");
  expect(intendedDestination("/org/99", [{ id: 22 }])).toBeNull();
});
