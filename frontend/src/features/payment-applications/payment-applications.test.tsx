import { beforeAll, afterAll, afterEach, test, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { ApiClient, type RequestContext } from "../../api/client";
import { paymentApplicationsApi } from "../../api/payment-applications";

const mockContext: RequestContext = Object.freeze({
  sessionKey: "s",
  generation: 1,
  userId: 7,
  orgId: 21,
});

const mockApi = new ApiClient("http://api.test", {
  token: () => "token",
  current: () => true,
  refresh: async () => "token",
  unauthorized: () => undefined,
});

vi.mock("../../api/render-branded", () => ({
  renderBrandedPdf: async () => new Blob(["pdf"], { type: "application/pdf" }),
  saveLocalPdf: async () => {},
}));

vi.mock("../../api/render-document-pdf", () => ({
  renderDocumentPdf: async () => new Blob(["pdf"], { type: "application/pdf" }),
}));

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

test("renders payment application generator with 11-column spreadsheet and exact initial NNT math", async () => {
  server.use(
    http.get(`${base}/organizations/:org/projects`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/:org/payment-applications`, () => HttpResponse.json([])),
  );

  await coreSetup("/org/21/payment-applications", "member", [
    "invoices",
    "projects",
    "payment-applications",
  ]);

  // Page header
  expect(await screen.findByText("Subcontractor Payment Applications")).toBeVisible();

  // 11-Column table headers
  expect(screen.getByText("SN")).toBeVisible();
  expect(screen.getByText("DESCRIPTION")).toBeVisible();
  expect(screen.getByText("QTY")).toBeVisible();
  expect(screen.getByText("UNIT PRICE")).toBeVisible();
  expect(screen.getByText(/TOTAL \(/)).toBeVisible();
  expect(screen.getByText("PREV WORK %")).toBeVisible();
  expect(screen.getByText("CURR WORK %")).toBeVisible();
  expect(screen.getByText("OVERALL %")).toBeVisible();
  expect(screen.getByText(/PREV \(/)).toBeVisible();
  expect(screen.getByText(/CURR \(/)).toBeVisible();
  expect(screen.getByText("CUMULATIVE")).toBeVisible();

  // Initial calculation summary matching NNT sample figures
  expect(screen.getAllByText(/52,246\.00/).length).toBeGreaterThanOrEqual(1); // Subtotal of current month
  expect(screen.getByText(/-5,224\.60/)).toBeVisible(); // Retention 10%
  expect(screen.getByText(/\+2,351\.07/)).toBeVisible(); // VAT 5%
  expect(screen.getByText(/49,372\.47/)).toBeVisible(); // Total claim
});

test("modifying line progress updates calculations dynamically and flags over-claims", async () => {
  server.use(
    http.get(`${base}/organizations/:org/projects`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/:org/payment-applications`, () => HttpResponse.json([])),
  );

  const { user } = await coreSetup("/org/21/payment-applications", "member", [
    "invoices",
    "projects",
    "payment-applications",
  ]);

  expect(await screen.findByText("Subcontractor Payment Applications")).toBeVisible();

  // Find the first line's current % input (initial value 50)
  const currentInputs = screen.getAllByRole("spinbutton");
  const firstCurrPctInput = currentInputs.find((input) => (input as HTMLInputElement).value === "50");
  expect(firstCurrPctInput).toBeDefined();

  // Change from 50% to 100%
  if (firstCurrPctInput) {
    await user.clear(firstCurrPctInput);
    await user.type(firstCurrPctInput, "100");
  }

  // The previous total claim should have updated
  expect(screen.queryByText(/49,372\.47/)).not.toBeInTheDocument();

  // Change to 150% (exceeding 100%)
  if (firstCurrPctInput) {
    await user.clear(firstCurrPctInput);
    await user.type(firstCurrPctInput, "150");
  }

  // Should show over-claim warning alert
  expect(
    await screen.findByText(/One or more lines exceed 100% total progress/),
  ).toBeVisible();
});

test("paymentApplicationsApi.convertToInvoice calls convert endpoint with invoice payload", async () => {
  let requestedUrl = "";
  let sentBody: unknown = null;
  server.use(
    http.post("*/organizations/:org/payment-applications/:appId/convert-to-invoice", async ({ request }) => {
      requestedUrl = request.url;
      sentBody = await request.json();
      return HttpResponse.json({
        invoice: { id: 42, reference: "INV-2026-001", kind: "invoice", total: 37800 },
        payment_application: { id: 1, status: "invoiced" }
      });
    })
  );

  const res = await paymentApplicationsApi.convertToInvoice(mockApi, mockContext, 1, {
    kind: "invoice",
    reference: "INV-2026-001",
    total: 37800,
  });

  expect(res.invoice.id).toBe(42);
  expect(res.payment_application.status).toBe("invoiced");
  expect(requestedUrl).toContain("/organizations/21/payment-applications/1/convert-to-invoice");
  expect(sentBody).toEqual({
    kind: "invoice",
    reference: "INV-2026-001",
    total: 37800,
  });
});

test("paymentApplicationsApi.updateStatus calls status endpoint with status payload", async () => {
  let requestedUrl = "";
  let sentBody: unknown = null;
  server.use(
    http.post("*/organizations/:org/payment-applications/:appId/status", async ({ request }) => {
      requestedUrl = request.url;
      sentBody = await request.json();
      return HttpResponse.json({
        id: 1,
        status: "certified",
      });
    })
  );

  const res = await paymentApplicationsApi.updateStatus(mockApi, mockContext, 1, "certified");
  expect(res.status).toBe("certified");
  expect(sentBody).toEqual({ status: "certified" });
  expect(requestedUrl).toContain("/organizations/21/payment-applications/1/status");
});
