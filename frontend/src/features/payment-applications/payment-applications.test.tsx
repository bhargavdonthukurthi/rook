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

test("renders payment applications list page via router at /org/21/payment-applications", async () => {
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
  expect(screen.getByRole("link", { name: /\+ New Payment Application/i })).toBeVisible();
  expect(screen.getByText("Total Contracts Value")).toBeVisible();
  expect(screen.getByText("Cumulative Work Done")).toBeVisible();
});

test("router renders new payment application form at /org/21/payment-applications/new", async () => {
  server.use(
    http.get(`${base}/organizations/:org/projects`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/:org/payment-applications`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/:org/clients`, () => HttpResponse.json([])),
  );

  await coreSetup("/org/21/payment-applications/new", "member", [
    "invoices",
    "projects",
    "payment-applications",
  ]);

  expect(await screen.findByText("New Payment Application")).toBeVisible();
  expect(screen.getByText(/Scope of Work & Progress/i)).toBeVisible();
  expect(screen.getByText("SN")).toBeVisible();
  expect(screen.getByText("DESCRIPTION")).toBeVisible();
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
