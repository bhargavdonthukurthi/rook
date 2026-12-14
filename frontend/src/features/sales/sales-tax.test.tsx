import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { coreSetup } from "../../test/core-fixtures";
import { base, server } from "../../test/identity-fixtures";
import {
  cashSaleDetail,
  salesModules,
  salesOrg,
  salesSummary,
  serveSales,
  type SalesServe,
} from "../../test/sales-fixtures";
import {
  noTaxOrg,
  noTaxSummary,
  serveTax,
  taxOrg,
  taxSaleDetail,
  taxSaleRow,
  taxSummary,
} from "../../test/tax-fixtures";
import type { PdfDocumentSpec } from "../../document-engine/types";

const pdf = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock("../../document-engine", () => ({ renderPdf: pdf.render }));
vi.mock("../../api/document-fonts", () => ({
  loadDocumentFonts: async () => ({ regular: new Uint8Array() }),
}));

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 30, 12, 0, 0) });
  pdf.render.mockReset();
  pdf.render.mockResolvedValue(new Blob(["%PDF"], { type: "application/pdf" }));
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:receipt");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

async function open(
  path: string,
  org: Record<string, unknown>,
  serve: SalesServe = {},
) {
  const requests = serveSales(serve);
  server.use(
    http.get(`${base}/organizations/:id/items`, () =>
      HttpResponse.json({ data: [], total: 0, limit: 8, offset: 0 }),
    ),
  );
  const route = await coreSetup(path, "owner", salesModules, org);
  serveSales(serve, requests);
  return { ...route, requests };
}
/** The summary has arrived once the Sales tile shows its total. */
const summaryLoaded = async () =>
  within(await screen.findByRole("region", { name: "Sales this month" })).findByText(
    /28\.490/,
  );
const lastSpec = () => pdf.render.mock.calls.at(-1)![0] as PdfDocumentSpec;
const panel = async (name: string | RegExp) =>
  (await screen.findByRole("heading", { name })).closest("section")!;

test("with tax on the strip gains a Tax collected tile and the insights a Tax by rate panel", async () => {
  await open("/org/21/sales", taxOrg, { summary: () => taxSummary });
  await summaryLoaded();
  const tile = await screen.findByRole("region", { name: "Tax collected" });
  expect(within(tile).getByText(/0\.197/)).toBeVisible();
  expect(within(tile).getByText("3 rates")).toBeVisible();
  // Margin is shown too: five tiles.
  expect(document.querySelector(".sales-kpis")).toHaveAttribute("data-tiles", "5");
  const panelSection = await panel("Tax by rate");
  const rows = within(panelSection).getAllByRole("row").slice(1);
  expect(rows).toHaveLength(3);
  expect(rows[0]).toHaveTextContent("0%");
  expect(rows[1]).toHaveTextContent("5%");
  expect(rows[1]).toHaveTextContent(/0\.333/);
  expect(rows[1]).toHaveTextContent(/0\.017/);
  expect(rows[2]).toHaveTextContent("18%");
  expect(rows[2]).toHaveTextContent(/1\.000/);
  expect(rows[2]).toHaveTextContent(/0\.180/);
});

test("tax on but nothing taxed in the range: the tile reads zero and the panel says no tax was charged", async () => {
  await open("/org/21/sales", taxOrg, { summary: () => noTaxSummary });
  await summaryLoaded();
  const tile = await screen.findByRole("region", { name: "Tax collected" });
  expect(within(tile).getByText(/0\.000/)).toBeVisible();
  expect(within(tile).getByText("0 rates")).toBeVisible();
  expect(
    await screen.findByText("No tax was charged in this period."),
  ).toBeVisible();
});

test("tax off and none charged: no tile, no panel and the same four-tile strip as before", async () => {
  await open("/org/21/sales", noTaxOrg, { summary: () => noTaxSummary });
  await summaryLoaded();
  expect(screen.queryByRole("region", { name: "Tax collected" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Tax by rate" })).toBeNull();
  expect(document.querySelector(".sales-kpis")).toHaveAttribute("data-tiles", "4");
});

test("an older server without the tax fields reads as no tax", async () => {
  await open("/org/21/sales", salesOrg, { summary: () => salesSummary });
  await summaryLoaded();
  expect(screen.queryByRole("region", { name: "Tax collected" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Tax by rate" })).toBeNull();
});

test("tax charged earlier still shows after tax was switched off", async () => {
  await open("/org/21/sales", noTaxOrg, { summary: () => taxSummary });
  await summaryLoaded();
  expect(
    await screen.findByRole("region", { name: "Tax collected" }),
  ).toBeVisible();
  expect(await screen.findByRole("heading", { name: "Tax by rate" })).toBeVisible();
});

test("the sale detail shows each line's tax and Subtotal / tax per rate / bill amount in the totals", async () => {
  await open("/org/21/sales/22", taxOrg, serveTax);
  await screen.findByRole("heading", { level: 1, name: "S-000022" });
  const lines = within(await panel("Items")).getAllByRole("row");
  expect(lines[0]).toHaveTextContent("Tax");
  expect(lines[1]).toHaveTextContent("Rice");
  expect(lines[1]).toHaveTextContent(/18% · .*0\.180/);
  expect(lines[2]).toHaveTextContent(/5% · .*0\.017/);
  expect(lines[3]).toHaveTextContent(/0% · .*0\.000/);
  const taxBreakdown = within(await panel("Tax breakdown"));
  expect(taxBreakdown.getByText("Subtotal").nextElementSibling).toHaveTextContent(/1\.336/);
  expect(taxBreakdown.getByText("GST 0%").nextElementSibling).toHaveTextContent(/0\.000/);
  expect(taxBreakdown.getByText("GST 5%").nextElementSibling).toHaveTextContent(/0\.017/);
  expect(taxBreakdown.getByText("GST 18%").nextElementSibling).toHaveTextContent(/0\.180/);
  expect(screen.getByText("Bill amount").nextElementSibling).toHaveTextContent(/1\.533/);
});

test("the sale detail's receipt shows the subtotal, tax per rate and the registration number", async () => {
  const { user } = await open("/org/21/sales/22", taxOrg, serveTax);
  await user.click(await screen.findByRole("button", { name: "Receipt" }));
  await screen.findByRole("dialog", { name: "Sales receipt" });
  const labels = lastSpec()
    .blocks.filter((b) => b.type === "money")
    .map((b) => (b as { label: string }).label);
  expect(labels).toEqual([
    "SUBTOTAL",
    "GST 0%",
    "GST 5%",
    "GST 18%",
    "SALE TOTAL",
    "PAID (CASH)",
  ]);
  expect(lastSpec().branding.details).toContain("GST No.: 29ABCDE1234F1Z5");
});

test("the register row of a taxed sale still lists its tax-inclusive amount (what is owed)", async () => {
  await open("/org/21/sales", taxOrg, {
    summary: () => taxSummary,
    list: () => ({ data: [taxSaleRow], total: 1, limit: 50, offset: 0 }),
  });
  const table = within(await screen.findByRole("table", { name: "Sales" }));
  const row = table.getAllByRole("row")[1]!;
  expect(row).toHaveTextContent("S-000022");
  expect(row).toHaveTextContent(/1\.533/);
});

test("a sale detail without tax is unchanged: no Tax column, no Subtotal", async () => {
  await open("/org/21/sales/12", noTaxOrg, {
    detail: () => cashSaleDetail,
  });
  await screen.findByRole("heading", { level: 1, name: "S-000012" });
  const lines = within(await panel("Items")).getAllByRole("row");
  expect(
    within(lines[0]!).queryByRole("columnheader", { name: "Tax" }),
  ).toBeNull();
  expect(screen.queryByRole("heading", { name: "Tax breakdown" })).toBeNull();
  expect(screen.queryByText("Subtotal")).toBeNull();
});

test("a part-covered line is measured against what is owed for it, tax included", async () => {
  await open("/org/21/sales/22", taxOrg, {
    detail: () => ({
      ...taxSaleDetail,
      status: "partly_paid",
      lines: taxSaleDetail.lines.map((line, index) =>
        index === 0
          ? { ...line, covered_minor: 1000, coverage: "partial" }
          : { ...line, covered_minor: 0, coverage: "open" },
      ),
    }),
  });
  await screen.findByRole("heading", { level: 1, name: "S-000022" });
  const lines = within(await panel("Items")).getAllByRole("row");
  // The rice line is 1.000 plus 18 % tax: 1.180 is what the customer owes for it.
  expect(lines[1]).toHaveTextContent(/Part paid \(.*1\.000 of .*1\.180\)/);
});
