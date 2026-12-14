import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { captureDownloads, exportRoute } from "../../test/export-fixtures";
import type { Role } from "../../api/contracts";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  server.resetHandlers();
});
afterAll(() => server.close());

const modules = ["clients", "projects", "invoices", "payments", "customer_accounts"];
const accountPayment = {
  id: 31,
  client_id: 4,
  client_name: "Ravi Traders",
  amount_minor: 2500,
  currency: "KWD",
  entry_date: "2026-10-12",
  method: "upi",
  reference_no: "R-000031",
  note: "",
  related_entry_id: null,
  settles: [],
};

async function open(path: string, role: Role = "owner") {
  cleanup();
  server.use(
    http.get(`${base}/organizations/21/payments`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/21/customer-accounts/payments`, () =>
      HttpResponse.json({ data: [accountPayment], total: 1, limit: 50, offset: 0 }),
    ),
  );
  const route = await coreSetup(path, role, modules);
  await screen.findByRole("heading", { name: "Payments", level: 1 });
  return route;
}

test("Payments received offers Export to the read roles, labelled for customer payments while invoices are listed too", async () => {
  for (const role of ["owner", "admin", "member", "viewer"] as const) {
    await open("/org/21/payments", role);
    expect(
      await screen.findByRole("button", { name: "Export customer payments" }),
      role,
    ).toBeVisible();
  }
});

test("the account-only source labels the button plainly and exports the method filter the server understands", async () => {
  const requests: URL[] = [];
  const saved = captureDownloads();
  const { user } = await open("/org/21/payments?source=accounts&method=UPI");
  server.use(exportRoute("customer-accounts/payments/export", requests));
  await user.click(await screen.findByRole("button", { name: "Export" }));
  await screen.findByText("Export ready.");
  expect(requests).toHaveLength(1);
  expect(requests[0]!.pathname).toBe(
    "/api/v1/organizations/21/customer-accounts/payments/export",
  );
  expect(Object.fromEntries(requests[0]!.searchParams)).toEqual({ method: "upi" });
  expect(saved[0]!.name).toMatch(/^payments-received-\d{4}-\d{2}-\d{2}\.csv$/);
});

test("with no method filter the export carries no parameters", async () => {
  const requests: URL[] = [];
  captureDownloads();
  const { user } = await open("/org/21/payments");
  server.use(exportRoute("customer-accounts/payments/export", requests));
  await user.click(await screen.findByRole("button", { name: "Export customer payments" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect([...requests[0]!.searchParams.keys()]).toEqual([]);
});

test("the invoices-only source exports invoice payments, while merged source omits customer export on invoice-only methods", async () => {
  const requests: URL[] = [];
  captureDownloads();
  const { user } = await open("/org/21/payments?source=invoices");
  server.use(exportRoute("payments/export", requests));
  await user.click(await screen.findByRole("button", { name: "Export" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0]!.pathname).toBe("/api/v1/organizations/21/payments/export");

  await open("/org/21/payments?source=all&method=Check");
  expect(screen.queryByRole("button", { name: /^Export/ })).toBeNull();
});
