import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { coreSetup } from "../../test/core-fixtures";
import { base, server } from "../../test/identity-fixtures";
import {
  salesModules,
  salesOrg,
  salesSummary,
  serveSales,
} from "../../test/sales-fixtures";
import { salesSummarySchema } from "../../api/sales";
import { hasMargin } from "./model";
import type { Role } from "../../api/contracts";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() =>
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 30, 12, 0, 0) }),
);
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

async function open(role: Role, margin: unknown) {
  const requests = serveSales({ summary: () => ({ ...salesSummary, margin }) });
  server.use(
    http.get(`${base}/organizations/:id/items`, () =>
      HttpResponse.json({ data: [], total: 0, limit: 8, offset: 0 }),
    ),
  );
  const setup = await coreSetup("/org/21/sales", role, salesModules, salesOrg);
  serveSales({ summary: () => ({ ...salesSummary, margin }) }, requests);
  return setup;
}

test("the summary schema accepts a null margin (cashier and viewer)", () => {
  expect(salesSummarySchema.parse({ ...salesSummary, margin: null }).margin).toBeNull();
});

test("hasMargin is false for a null margin", () => {
  expect(hasMargin({ margin: null })).toBe(false);
});

test("a cashier's sales page shows the other tiles, no margin tile and no margin note, and still records sales", async () => {
  await open("cashier", null);
  expect(await screen.findByRole("region", { name: "Sales this month" })).toBeVisible();
  expect(screen.getByRole("region", { name: "Today" })).toBeVisible();
  expect(screen.getByRole("region", { name: "Paid vs on credit" })).toBeVisible();
  expect(screen.queryByRole("region", { name: "Margin (estimate)" })).toBeNull();
  expect(screen.queryByText(/current cost price/)).toBeNull();
  expect(screen.getAllByRole("button", { name: /New sale|Record sale/ }).length).toBeGreaterThan(0);
});

test("a viewer's sales page hides the margin tile too and cannot record a sale", async () => {
  await open("viewer", null);
  await screen.findByRole("region", { name: "Sales this month" });
  expect(screen.queryByRole("region", { name: "Margin (estimate)" })).toBeNull();
  expect(screen.queryByRole("button", { name: /New sale|Record sale/ })).toBeNull();
});

test("a member still sees the margin tile", async () => {
  await open("member", salesSummary.margin);
  expect(await screen.findByRole("region", { name: "Margin (estimate)" })).toBeVisible();
});
