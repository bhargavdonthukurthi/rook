import { beforeAll, afterAll, afterEach, test, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";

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
