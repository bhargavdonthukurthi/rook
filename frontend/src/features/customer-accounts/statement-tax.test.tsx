import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { screen } from "@testing-library/react";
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

test("a statement with tax says Tax charged; a sale expands to its lines, with no tax detail in the ledger", async () => {
  const { user } = await open(taxOrg, taxStatement);
  const highlights = screen.getByText("Tax charged").closest("div")!;
  expect(plain(highlights.textContent)).toContain(kwd(377));
  // The sale from lines expands to its three lines. The per-rate tax breakdown was removed from the ledger rows (2a329d83).
  await user.click(screen.getByRole("button", { name: /3 lines/ }));
  expect(screen.getByRole("list", { name: "Lines" })).toBeInTheDocument();
  expect(screen.queryByRole("list", { name: "Tax" })).toBeNull();
  // The single-total sale has no lines, so it has nothing to expand and no tax toggle either.
  expect(screen.queryByRole("button", { name: /^Tax/ })).toBeNull();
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
    screen.getByRole("button", { name: "Statement PDF" }),
  );
  await screen.findByRole("dialog", { name: "Statement of account" });
  expect(lastSpec().branding.details).toContain("GST No.: 29ABCDE1234F1Z5");
  expect(JSON.stringify(lastSpec().blocks)).toContain("TAX CHARGED");
  await user.click(screen.getByRole("button", { name: "Close dialog" }));
  await user.click(screen.getByRole("button", { name: "Receipt S-000022" }));
  await screen.findByRole("dialog", { name: "Sales receipt" });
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
