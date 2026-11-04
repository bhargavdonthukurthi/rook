import { beforeAll, afterAll, afterEach, test, expect, vi } from "vitest";
import { screen, waitFor, act } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server, gate } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { documentsApi } from "../../api/documents";
const record = (id: number) => ({
  id,
  org_id: 21,
  kind: "invoice",
  reference: `INV${id}`,
  recipient: "Client",
  status: "approved",
  issue_date: "2026-10-10",
  currency: "KWD",
  items_json: "[]",
  total_minor: id === 8 ? 6246 : 10000,
  balance_due_minor: id === 8 ? 6246 : 10000,
  storage_key: `invoice-${id}.pdf`,
  meta_json: {},
  updated_at: "v1",
});
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  localStorage.clear();
  vi.restoreAllMocks();
});
afterAll(() => server.close());
function handlers() {
  server.use(
    http.get(`${base}/organizations/21/documents/:id`, ({ params }) =>
      HttpResponse.json(record(Number(params.id))),
    ),
    http.get(`${base}/organizations/21/documents/:id/transitions`, () =>
      HttpResponse.json({
        kind: "invoice",
        status: "approved",
        allowed: ["void"],
        money_locked: true,
        can_record_payment: true,
      }),
    ),
    http.get(`${base}/organizations/21/invoices/:id/payments`, () =>
      HttpResponse.json([]),
    ),
  );
}
test("cached invoice navigation closes a pristine payment dialog and resets defaults on B and back to A", async () => {
  handlers();
  let payment: { id: string; body: unknown } | undefined;
  server.use(
    http.post(
      `${base}/organizations/21/invoices/:id/payments`,
      async ({ params, request }) => {
        payment = { id: String(params.id), body: await request.json() };
        return HttpResponse.json({
          id: 1,
          invoice_id: Number(params.id),
          amount: 10,
          amount_minor: 10000,
          payment_date: "2026-10-10",
          method: "Bank Transfer",
          notes: "",
        });
      },
    ),
  );
  const { user, router } = await coreSetup("/org/21/invoices/9", "owner", [
    "invoices",
    "payments",
  ]);
  await screen.findByRole("heading", { name: "INV9" });
  await act(() => router.navigate("/org/21/invoices/8"));
  await user.click(
    await screen.findByRole("button", { name: "Record payment" }),
  );
  expect(screen.getByLabelText("Payment amount")).toHaveValue("6.246");
  await act(() => router.navigate("/org/21/invoices/9"));
  await screen.findByRole("heading", {
    name: "INV9",
    hidden: true,
  });
  expect(screen.queryByRole("dialog", { name: "Record payment" })).toBeNull();
  await act(() => router.navigate(-1));
  await user.click(
    await screen.findByRole("button", { name: "Record payment" }),
  );
  expect(screen.getByLabelText("Payment amount")).toHaveValue("6.246");
  await user.click(screen.getByRole("button", { name: "Close dialog" }));
  await act(() => router.navigate("/org/21/invoices/9"));
  await user.click(
    await screen.findByRole("button", { name: "Record payment" }),
  );
  expect(screen.getByLabelText("Payment amount")).toHaveValue("10.000");
  expect(screen.getByLabelText("Payment notes")).toHaveValue("");
  await user.click(screen.getByRole("button", { name: "Save payment" }));
  await waitFor(() =>
    expect(payment).toMatchObject({ id: "9", body: { amount: 10, notes: "" } }),
  );
});
test("a stored PDF for A resolving after cached navigation to B cannot open under B", async () => {
  handlers();
  const release = gate<void>(),
    finished = gate<void>();
  let requested = false;
  server.use(
    http.get(`${base}/organizations/21/documents/8/pdf`, async () => {
      requested = true;
      await release.promise;
      return new HttpResponse("%PDF-fixture", {
        headers: { "Content-Type": "application/pdf" },
      });
    }),
  );
  const original = documentsApi.downloadPdf;
  vi.spyOn(documentsApi, "downloadPdf").mockImplementation(async (...args) => {
    try {
      return await original(...args);
    } finally {
      finished.resolve();
    }
  });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:old-invoice");
  const { user, router } = await coreSetup("/org/21/invoices/9", "owner", [
    "invoices",
    "payments",
  ]);
  await screen.findByRole("heading", { name: "INV9" });
  await act(() => router.navigate("/org/21/invoices/8"));
  await user.click(await screen.findByRole("button", { name: "View PDF" }));
  await waitFor(() => expect(requested).toBe(true));
  await act(() => router.navigate("/org/21/invoices/9"));
  await screen.findByRole("heading", { name: "INV9" });
  await act(async () => {
    release.resolve();
    await finished.promise;
  });
  expect(screen.queryByRole("dialog", { name: "Saved PDF" })).toBeNull();
  expect(screen.queryByTitle("Document PDF")).toBeNull();
  expect(screen.getByRole("button", { name: "View PDF" })).toBeEnabled();
});
