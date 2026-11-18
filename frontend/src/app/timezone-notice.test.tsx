import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../test/identity-fixtures";
import { coreSetup, coreOrg } from "../test/core-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
  window.localStorage.clear();
});
afterAll(() => server.close());

const NOTICE = "Your organization timezone is UTC. Set it so daily totals match your day.";
const zone = (name: string) => {
  const real = Intl.DateTimeFormat.prototype.resolvedOptions;
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(
    function (this: Intl.DateTimeFormat) {
      return { ...real.call(this), timeZone: name };
    },
  );
};
const retail = { ...coreOrg, business_type: "retail", timezone: "UTC" };
const modules = ["dashboard", "clients", "customer_accounts", "price_book"];
function quietOverview() {
  server.use(
    http.get(`${base}/organizations/:id/customer-accounts/overview`, () =>
      HttpResponse.json({}, { status: 500 }),
    ),
    http.get(`${base}/organizations/:id/tax-rates`, () => HttpResponse.json([])),
  );
}

test("an owner on the retail dashboard is told the organization timezone is UTC while the device is elsewhere", async () => {
  zone("Asia/Kolkata");
  quietOverview();
  await coreSetup("/org/21", "owner", modules, retail);
  expect(await screen.findByText(NOTICE)).toBeVisible();
  expect(screen.getByRole("link", { name: "Set timezone" })).toHaveAttribute("href", "/org/21/settings/profile");
});

test("Not now hides it for this organization and the choice is remembered in this browser", async () => {
  zone("Asia/Kolkata");
  quietOverview();
  const { user } = await coreSetup("/org/21", "owner", modules, retail);
  await screen.findByText(NOTICE);
  await user.click(screen.getByRole("button", { name: "Not now" }));
  expect(screen.queryByText(NOTICE)).toBeNull();
  expect(Object.keys(window.localStorage).some((key) => key.startsWith("solohq-timezone-notice-dismissed:"))).toBe(true);
});

test("a blocked localStorage does not break the notice", async () => {
  zone("Asia/Kolkata");
  quietOverview();
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  const { user } = await coreSetup("/org/21", "owner", modules, retail);
  await screen.findByText(NOTICE);
  await user.click(screen.getByRole("button", { name: "Not now" }));
  expect(screen.queryByText(NOTICE)).toBeNull();
});

test("not shown to a viewer", async () => {
  zone("Asia/Kolkata");
  quietOverview();
  await coreSetup("/org/21", "viewer", modules, retail);
  await screen.findByRole("heading", { name: "Dashboard" });
  expect(screen.queryByText(NOTICE)).toBeNull();
});

test("the Settings profile shows the same notice without a link back to itself", async () => {
  zone("Asia/Kolkata");
  quietOverview();
  await coreSetup("/org/21/settings/profile", "owner", modules, retail);
  expect(await screen.findByText(/Your organization timezone is UTC/)).toBeVisible();
  expect(screen.queryByRole("link", { name: "Set timezone" })).toBeNull();
});

test("not shown once the organization timezone is set", async () => {
  zone("Asia/Kolkata");
  quietOverview();
  await coreSetup("/org/21", "owner", modules, { ...retail, timezone: "Asia/Kolkata" });
  await screen.findByRole("heading", { name: "Dashboard" });
  expect(screen.queryByText(NOTICE)).toBeNull();
});

test("not shown when the device is on UTC too", async () => {
  zone("UTC");
  quietOverview();
  await coreSetup("/org/21", "owner", modules, retail);
  await screen.findByRole("heading", { name: "Dashboard" });
  expect(screen.queryByText(NOTICE)).toBeNull();
});
