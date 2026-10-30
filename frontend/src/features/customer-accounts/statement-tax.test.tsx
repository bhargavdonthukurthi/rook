import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { accountModules, statementResponse } from "../../test/account-fixtures";
import {
  noTaxOrg,
  taxCashStatement,
  taxOrg,
  taxStatement,
} from "../../test/tax-fixtures";
import { formatMoney } from "../../domain/money";
import type { PdfDocumentSpec } from "../../document-engine/types";

const pdf = vi.hoisted(() => ({ render: vi.fn() }));
// Only the native PDF work is replaced; the route, session, API and spec builders are real.
vi.mock("../../document-engine", () => ({ renderPdf: pdf.render }));
vi.mock("../../api/document-fonts", () => ({
  loadDocumentFonts: async () => ({ regular: new Uint8Array() }),
}));

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  pdf.render.mockReset();
  pdf.render.mockResolvedValue(new Blob(["%PDF"], { type: "application/pdf" }));
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:receipt");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
});
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

const plain = (text: string | null) => (text ?? "").replace(/\s/g, " ");
const kwd = (minor: number) => plain(formatMoney(minor, "KWD"));
const lastSpec = () => pdf.render.mock.calls.at(-1)![0] as PdfDocumentSpec;

async function open(
  org: Record<string, unknown>,
  statement: object,
) {
  server.use(
    http.get(`${base}/organizations/21/customer-accounts/4/statement`, () =>
      HttpResponse.json(statement),
    ),
  );
  const route = await coreSetup(
    "/org/21/customer_accounts/4",
    "owner",
    accountModules,
    org,
  );
  await screen.findByRole("heading", { name: "Short Client" });
  return route;
}

test("a statement with tax says Tax charged, and a sale expands to its tax", async () => {
  const { user } = await open(taxOrg, taxStatement);
  const highlights = screen.getByText("Tax charged").closest("div")!;
  expect(plain(highlights.textContent)).toContain(kwd(377));
  // The sale from lines: three lines, then the tax detail below them.
  await user.click(screen.getByRole("button", { name: /3 lines/ }));
  const detail = screen.getByRole("list", { name: "Tax" });
  const rows = within(detail)
    .getAllByRole("listitem")
    .map((item) => plain(item.textContent));
  expect(rows[0]).toContain("Subtotal");
  expect(rows[0]).toContain(kwd(1336));
  expect(rows.some((row) => row.includes("GST 5%") && row.includes(kwd(17)))).toBe(true);
  expect(rows.some((row) => row.includes("GST 18%") && row.includes(kwd(180)))).toBe(true);
  expect(rows.at(-1)).toContain("Total");
  expect(rows.at(-1)).toContain(kwd(1533));
  // The single-total sale has no lines: its toggle is the tax itself.
  await user.click(screen.getByRole("button", { name: /^Tax/ }));
  const totals = screen.getAllByRole("list", { name: "Tax" });
  expect(totals).toHaveLength(2);
  expect(plain(totals[1]!.textContent)).toContain(kwd(1000));
  expect(plain(totals[1]!.textContent)).toContain(kwd(1180));
});

test("a statement without tax shows no Tax charged and no tax toggle", async () => {
  await open(noTaxOrg, statementResponse);
  expect(screen.queryByText("Tax charged")).toBeNull();
  expect(screen.queryByRole("list", { name: "Tax" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Tax/ })).toBeNull();
});

test("the statement PDF and the cash sale receipt carry the tax and the registration number", async () => {
  const { user } = await open(taxOrg, taxCashStatement);
  await user.click(
    screen.getByRole("button", { name: "Download or share statement" }),
  );
  await screen.findByRole("dialog", { name: "Statement of account" });
  expect(lastSpec().branding.details).toContain("GST No.: 29ABCDE1234F1Z5");
  expect(JSON.stringify(lastSpec().blocks)).toContain("TAX CHARGED");
  await user.click(screen.getByRole("button", { name: "Close dialog" }));
  await user.click(screen.getByRole("button", { name: "Receipt S-000022" }));
  await screen.findByRole("dialog", { name: "Cash sale receipt" });
  const blocks = lastSpec().blocks.filter((b) => b.type === "money") as {
    label: string;
    minor: number;
  }[];
  expect(blocks.map((b) => b.label)).toEqual([
    "SUBTOTAL",
    "GST 0%",
    "GST 5%",
    "GST 18%",
    "SALE TOTAL",
    "PAID (CASH)",
  ]);
  expect(lastSpec().branding.details).toContain("GST No.: 29ABCDE1234F1Z5");
});
