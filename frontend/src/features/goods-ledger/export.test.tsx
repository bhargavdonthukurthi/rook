import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import {
  captureDownloads,
  exportRoute,
  fileFor,
} from "../../test/export-fixtures";
import type { Role } from "../../api/contracts";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  server.resetHandlers();
});
afterAll(() => server.close());

const GOODS = `${base}/organizations/21/goods-ledger`;
const MODULES = ["clients", "goods_ledger"];

async function open(path: string, role: Role = "owner") {
  cleanup();
  server.use(
    http.get(`${GOODS}/summary`, () =>
      HttpResponse.json({ data: [], total_open_holdings: 0 }),
    ),
    http.get(GOODS, () =>
      HttpResponse.json({ data: [], total: 0, limit: 20, offset: 0 }),
    ),
  );
  const route = await coreSetup(path, role, MODULES);
  await screen.findByRole("heading", { name: "Goods held", level: 1 });
  return route;
}

test("the goods page offers Export to the read roles and never to a cashier", async () => {
  for (const [role, shown] of [
    ["owner", true],
    ["admin", true],
    ["member", true],
    ["viewer", true],
    ["cashier", false],
  ] as const) {
    await open("/org/21/goods_ledger", role);
    expect(!!screen.queryByRole("button", { name: "Export" }), role).toBe(
      shown,
    );
  }
});

test("Export carries the status, customer and search of the page", async () => {
  const requests: URL[] = [];
  const saved = captureDownloads();
  const { user } = await open(
    "/org/21/goods_ledger?status=all&customer=4&table.q=rice",
  );
  server.use(exportRoute("goods-ledger/export", requests));
  await user.click(screen.getByRole("button", { name: "Export" }));
  await screen.findByText("Export ready.");
  expect(requests[0]!.pathname).toBe(
    "/api/v1/organizations/21/goods-ledger/export",
  );
  expect(Object.fromEntries(requests[0]!.searchParams)).toEqual({
    status: "all",
    client_id: "4",
    q: "rice",
  });
  expect(saved[0]!.name).toBe(fileFor("goods-held"));
});

test("the default view exports what is held", async () => {
  const requests: URL[] = [];
  captureDownloads();
  const { user } = await open("/org/21/goods_ledger", "viewer");
  server.use(exportRoute("goods-ledger/export", requests));
  await user.click(screen.getByRole("button", { name: "Export" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(Object.fromEntries(requests[0]!.searchParams)).toEqual({
    status: "held",
  });
});

test("with the Held over 30 days filter on, Export is off and says why: the export cannot apply it", async () => {
  const requests: URL[] = [];
  captureDownloads();
  await open("/org/21/goods_ledger?older=1", "owner");
  server.use(exportRoute("goods-ledger/export", requests));
  const button = screen.getByRole("button", { name: "Export" });
  expect(button).toBeDisabled();
  expect(button).toHaveAccessibleDescription(
    "Clear the Held over 30 days filter to export",
  );
  expect(requests).toEqual([]);
});
