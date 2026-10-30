import { describe, expect, it } from "vitest";
import type { AccountEntry } from "../../api/accounts";
import type { PdfBlock, PdfTable } from "../../document-engine/types";
import {
  cashSale,
  cashSalePayment,
  statementResponse,
} from "../../test/account-fixtures";
import {
  inclusiveSale,
  taxCashStatement,
  taxedCashPayment,
  taxedCashSale,
  taxStatement,
} from "../../test/tax-fixtures";
import { cashSaleReceiptPdfSpec } from "./receipt-pdf";
import { accountStatementPdfSpec } from "./statement-pdf";

const plainOrg = {
  id: 21,
  name: "Alpha Traders",
  currency: "KWD",
  email: "shop@alpha.test",
  phone: "555",
};
const taxOrg = {
  ...plainOrg,
  tax: { label: "GST", registrationNumber: "29ABCDE1234F1Z5" },
};
const customer = { name: "Short Client", phone: "+965 5555 1234" };
const tables = (blocks: { type: string }[]) =>
  blocks.filter((b): b is PdfTable => b.type === "table");
const sale = taxedCashSale as unknown as AccountEntry;
const paid = taxedCashPayment as unknown as AccountEntry;
const money = (spec: { blocks: PdfBlock[] }) =>
  spec.blocks.flatMap((block) =>
    block.type === "money" ? [[block.label, block.minor]] : [],
  );

describe("cash sale receipt with tax", () => {
  const spec = cashSaleReceiptPdfSpec(taxOrg, customer, sale, paid, "KWD");
  it("shows the subtotal, the tax of each rate (name and rate) and the total", () => {
    expect(money(spec)).toEqual([
      ["SUBTOTAL", 1336],
      ["GST 0%", 0],
      ["GST 5%", 17],
      ["GST 18%", 180],
      ["SALE TOTAL", 1533],
      ["PAID (CASH)", 1533],
    ]);
  });
  it("heads the receipt with the shop's registration number, labelled with the tax name", () => {
    expect(spec.branding.details).toEqual([
      "shop@alpha.test",
      "555",
      "GST No.: 29ABCDE1234F1Z5",
    ]);
  });
  it("adds each line's rate next to its amount", () => {
    expect(tables(spec.blocks)[0]!.table.headers).toEqual([
      "ITEM",
      "QTY",
      "RATE",
      "TAX %",
      "AMOUNT",
    ]);
    expect(tables(spec.blocks)[0]!.table.rows).toEqual([
      ["Rice", "2", "KWD 0.500", "18%", "KWD 1.000"],
      ["B", "1", "KWD 0.333", "5%", "KWD 0.333"],
      ["C", "0.5", "KWD 0.005", "0%", "KWD 0.003"],
    ]);
  });
  it("says so when the prices already contained the tax", () => {
    const inclusive = cashSaleReceiptPdfSpec(
      taxOrg,
      customer,
      inclusiveSale as unknown as AccountEntry,
      { ...paid, amount_minor: 1336 },
      "KWD",
    );
    expect(tables(inclusive.blocks)[0]!.table.headers[2]).toBe(
      "RATE (INCL. TAX)",
    );
    expect(money(inclusive).slice(0, 5)).toEqual([
      ["SUBTOTAL", 1167],
      ["GST 0% (INCLUDED)", 0],
      ["GST 5% (INCLUDED)", 16],
      ["GST 18% (INCLUDED)", 153],
      ["SALE TOTAL", 1336],
    ]);
  });
  it("leaves the registration line out when the shop has none", () => {
    const none = cashSaleReceiptPdfSpec(
      { ...taxOrg, tax: { label: "VAT", registrationNumber: "" } },
      customer,
      sale,
      paid,
      "KWD",
    );
    expect(none.branding.details).toEqual(["shop@alpha.test", "555"]);
    expect(money(none)[1]![0]).toBe("VAT 0%");
  });
});

describe("a receipt without tax is untouched", () => {
  const untaxed = cashSale as unknown as AccountEntry;
  const untaxedPayment = cashSalePayment as unknown as AccountEntry;
  it("is the same document whatever the organization says about tax", () => {
    const without = cashSaleReceiptPdfSpec(
      plainOrg,
      customer,
      untaxed,
      untaxedPayment,
      "KWD",
    );
    const withTaxName = cashSaleReceiptPdfSpec(
      taxOrg,
      customer,
      untaxed,
      untaxedPayment,
      "KWD",
    );
    expect(JSON.stringify(withTaxName)).toBe(JSON.stringify(without));
    expect(JSON.stringify(without)).not.toMatch(/SUBTOTAL|GST|TAX/);
  });
  it("an entry carrying a zero-tax record still counts as taxed only when it has a breakdown", () => {
    const zero = {
      ...untaxed,
      tax_minor: 0,
      subtotal_minor: untaxed.amount_minor,
    } as AccountEntry;
    expect(
      JSON.stringify(
        cashSaleReceiptPdfSpec(taxOrg, customer, zero, untaxedPayment, "KWD"),
      ),
    ).toBe(
      JSON.stringify(
        cashSaleReceiptPdfSpec(
          plainOrg,
          customer,
          untaxed,
          untaxedPayment,
          "KWD",
        ),
      ),
    );
  });
});

describe("statement PDF with tax", () => {
  const spec = accountStatementPdfSpec(taxOrg, taxStatement, "2026-10-30");
  it("adds Tax charged to the summary only when tax was charged", () => {
    const [summary] = tables(spec.blocks);
    expect(summary!.table.headers).toEqual([
      "BALANCE DUE",
      "OVERDUE",
      "TOTAL SALES",
      "TAX CHARGED",
      "TOTAL RECEIVED",
      "CREDIT ON ACCOUNT",
    ]);
    expect(summary!.table.rows[0]).toEqual([
      "KWD 2.713",
      "KWD 0.000",
      "KWD 2.713",
      "KWD 0.377",
      "KWD 0.000",
      "KWD 0.000",
    ]);
  });
  it("puts the registration number under the shop name, using the statement's own tax name", () => {
    expect(spec.branding.details).toEqual([
      "shop@alpha.test",
      "555",
      "GST No.: 29ABCDE1234F1Z5",
    ]);
  });
  it("describes the tax of each taxed entry in its details", () => {
    const entries = tables(spec.blocks)[1]!.table.rows;
    expect(entries[0]![2]).toContain(
      "Subtotal KWD 1.336; GST 0% KWD 0.000, 5% KWD 0.017, 18% KWD 0.180",
    );
    expect(entries[1]![2]).toContain("Subtotal KWD 1.000; GST 18% KWD 0.180");
    // Debit is what is owed: the tax is in it.
    expect(entries[0]![3]).toBe("KWD 1.533");
  });
  it("is the same cash sale statement with the payment that settled it", () => {
    const cash = accountStatementPdfSpec(taxOrg, taxCashStatement, "2026-10-30");
    expect(tables(cash.blocks)[0]!.table.rows[0]![3]).toBe("KWD 0.197");
  });
  it("is exactly the old statement when nothing was taxed, tax name or not", () => {
    const withBlock = {
      ...statementResponse,
      tax: taxStatement.tax,
      summary: { ...statementResponse.summary, total_tax_minor: 0 },
    };
    expect(
      JSON.stringify(accountStatementPdfSpec(taxOrg, withBlock, "2026-10-30")),
    ).toBe(
      JSON.stringify(
        accountStatementPdfSpec(plainOrg, statementResponse, "2026-10-30"),
      ),
    );
  });
});
