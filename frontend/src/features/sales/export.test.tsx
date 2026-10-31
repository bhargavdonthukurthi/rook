import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { coreSetup } from "../../test/core-fixtures";
import { base, server } from "../../test/identity-fixtures";
import {
  salesModules,
  salesOrg,
  serveSales,
} from "../../test/sales-fixtures";
import {
  captureDownloads,
  exportRoute,
} from "../../test/export-fixtures";
import type { Role } from "../../api/contracts";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
// Only the clock is frozen (2026-10-30, local noon): timers, promises and msw stay real.
beforeEach(() =>
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 30, 12, 0, 0) }),
);
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
  server.resetHandlers();
});
afterAll(() => server.close());

async function open(path: string, role: Role) {
  cleanup();
  const requests = serveSales();
  server.use(
    http.get(`${base}/organizations/:id/items`, () =>
      HttpResponse.json({ data: [], total: 0, limit: 8, offset: 0 }),
    ),
  );
  const route = await coreSetup(path, role, salesModules, salesOrg);
  serveSales({}, requests);
  await screen.findByRole("table", { name: "Sales" });
  return route;
}

test("the sales register offers Export to every read role and never to a cashier", async () => {
  for (const [role, shown] of [
    ["owner", true],
    ["admin", true],
    ["member", true],
    ["viewer", true],
    ["cashier", false],
  ] as const) {
    await open("/org/21/sales", role);
    expect(!!screen.queryByRole("button", { name: "Export" }), role).toBe(
      shown,
    );
  }
});

test("Export sends the register's own filters: status, customer, search and sort, with no paging", async () => {
  const requests: URL[] = [];
  const saved = captureDownloads();
  const { user } = await open(
    "/org/21/sales?status=overdue&client=6&table.q=ravi&table.sort=amount:desc",
    "owner",
  );
  server.use(exportRoute("sales/export", requests));
  await user.click(screen.getByRole("button", { name: "Export" }));
  await screen.findByText("Export ready.");
  expect(requests).toHaveLength(1);
  expect(requests[0]!.pathname).toBe("/api/v1/organizations/21/sales/export");
  expect(Object.fromEntries(requests[0]!.searchParams)).toEqual({
    overdue: "true",
    client_id: "6",
    q: "ravi",
    sort: "amount_desc",
  });
  expect(saved[0]!.name).toMatch(/^sales-\d{4}-\d{2}-\d{2}\.csv$/);
});

test("with no filter chosen the export covers every sale including voided ones, newest first", async () => {
  const requests: URL[] = [];
  captureDownloads();
  const { user } = await open("/org/21/sales", "member");
  server.use(exportRoute("sales/export", requests));
  await user.click(screen.getByRole("button", { name: "Export" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(Object.fromEntries(requests[0]!.searchParams)).toEqual({
    include_void: "true",
    sort: "date_desc",
  });
});

test("a status filter is passed as that status", async () => {
  const requests: URL[] = [];
  captureDownloads();
  const { user } = await open("/org/21/sales?status=partly_paid", "viewer");
  server.use(exportRoute("sales/export", requests));
  await user.click(screen.getByRole("button", { name: "Export" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0]!.searchParams.get("status")).toBe("partly_paid");
  expect(requests[0]!.searchParams.has("include_void")).toBe(false);
});
