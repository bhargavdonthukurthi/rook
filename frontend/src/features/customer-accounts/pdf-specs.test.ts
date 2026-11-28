/* eslint-disable local/feature-policy -- document template colors in test assertions are user-configured branding data */
import { describe, expect, it } from "vitest";
import type { AccountEntry } from "../../api/accounts";
import type { PdfTable } from "../../document-engine/types";
import {
  cashSale,
  cashSalePayment,
  payment,
  statementEntries,
  statementResponse,
} from "../../test/account-fixtures";
import {
  cashSaleReceiptPdfSpec,
  paymentReceiptPdfSpec,
  receiptPages,
} from "./receipt-pdf";
import {
  accountStatementPdfSpec,
  entryDetails,
  entryStatus,
} from "./statement-pdf";

const org = {
  id: 21,
  name: "Alpha Traders",
  currency: "KWD",
  email: "shop@alpha.test",
  phone: "555",
};
const tables = (blocks: { type: string }[]) =>
  blocks.filter((b): b is PdfTable => b.type === "table");

describe("account statement PDF spec", () => {
  const spec = accountStatementPdfSpec(org, statementResponse, "2026-10-30");
  it("carries the organization branding and the saved currency", () => {
    expect(spec.title).toBe("STATEMENT OF ACCOUNT");
    expect(spec.orgId).toBe(21);
    expect(spec.branding).toMatchObject({
      orgId: 21,
      name: "ALPHA TRADERS",
      details: ["shop@alpha.test", "555"],
    });
    expect(spec.blocks[0]).toEqual({ type: "text", text: "Date: 2026-10-30" });
    expect(JSON.stringify(spec.blocks)).toContain("Legal Client");
  });
  it("summarises the saved server figures without recomputing them", () => {
    const [summary] = tables(spec.blocks);
    expect(summary!.table.headers).toContain("BALANCE DUE");
    expect(summary!.table.rows[0]).toEqual([
      "KWD 17.000",
      "KWD 17.000",
      "KWD 37.500",
      "KWD 20.500",
      "KWD 0.000",
    ]);
  });
  it("lists every entry with debit, credit, running balance and status; voided rows carry no amounts", () => {
    const entries = tables(spec.blocks)[1]!.table;
    expect(entries.rows).toHaveLength(statementEntries.length);
    const row = (ref: string) => entries.rows.find((r) => r[1] === ref)!;
    expect(row("S-000002")).toEqual([
      "2026-09-12",
      "S-000002",
      expect.stringContaining(
        "Sugar x 1 [Paid]; Flour x 1.5 [Partly paid]; Tea x 2",
      ),
      "KWD 20.000",
      "",
      "KWD 12.000",
      "Partly paid (KWD 12.000 left) - OVERDUE",
    ]);
    expect(row("R-000001")[2]).toContain("Paid S-000001, part of S-000002");
    expect(row("R-000001").slice(3, 6)).toEqual([
      "",
      "KWD 18.000",
      "KWD -8.000",
    ]);
    const voided = row("S-000004");
    expect(voided.slice(3, 7)).toEqual(["", "", "", "VOID"]);
    expect(voided[2]).toContain("VOID: Wrong customer");
  });
  it("ends with the balance due and shows a credit balance as credit", () => {
    expect(spec.blocks.at(-1)).toEqual({
      type: "money",
      label: "BALANCE DUE",
      minor: 17000,
      currency: "KWD",
      boxed: true,
    });
    const credit = accountStatementPdfSpec(
      org,
      { ...statementResponse, closing_balance_minor: -2000 },
      "2026-10-30",
    );
    expect(credit.blocks.at(-1)).toMatchObject({
      label: "CREDIT ON ACCOUNT",
      minor: 2000,
    });
  });
  it("states the period and the balance brought forward for a date range", () => {
    const ranged = accountStatementPdfSpec(
      org,
      {
        ...statementResponse,
        from: "2026-10-01",
        to: "2026-10-31",
        opening_balance_minor: 9000,
      },
      "2026-10-30",
    );
    const text = JSON.stringify(ranged.blocks);
    expect(text).toContain("Period: 2026-10-01 to 2026-10-31");
    expect(text).toContain("Balance brought forward: KWD 9.000");
  });
  it("describes a single entry", () => {
    const sale = statementEntries[0] as AccountEntry;
    expect(entryDetails(sale, statementEntries)).toContain(
      "Rice 5kg x 2 [Paid]",
    );
    expect(entryStatus(sale, "KWD")).toBe("Paid");
    expect(entryStatus(payment as unknown as AccountEntry, "KWD")).toBe("");
  });
});

describe("receipt PDF specs", () => {
  const customer = { name: "Short Client", phone: "+965 5555 1234" };
  const pay = payment as unknown as AccountEntry;
  it("builds a payment receipt on A4 by default with what it settled", () => {
    const spec = paymentReceiptPdfSpec(
      org,
      customer,
      pay,
      statementEntries,
      "KWD",
    );
    expect(spec.title).toBe("PAYMENT RECEIPT");
    expect(spec.reference).toBe("R-000001");
    expect(spec.page).toEqual(receiptPages.a4);
    expect(spec.blocks).toContainEqual({
      type: "money",
      label: "AMOUNT RECEIVED",
      minor: 18000,
      currency: "KWD",
      boxed: true,
    });
    const applied = tables(spec.blocks)[0]!.table;
    expect(applied.rows).toEqual([
      ["S-000001", "2026-09-01", "KWD 10.000"],
      ["S-000002", "2026-09-12", "KWD 8.000"],
    ]);
    const text = JSON.stringify(spec.blocks);
    expect(text).toContain("Paid S-000001, part of S-000002");
    expect(text).toContain("Paid by: UPI");
    expect(text).toContain("Credit on account after this entry: KWD 8.000");
  });
  it("offers A4 and says credit is kept when a payment settled nothing", () => {
    const spec = paymentReceiptPdfSpec(
      org,
      customer,
      { ...pay, settles: [] },
      [],
      "KWD",
      "a4",
    );
    expect(spec.page).toEqual(receiptPages.a4);
    expect(JSON.stringify(spec.blocks)).toContain("Kept as credit");
  });
  it("builds a cash sale receipt with lines, total and paid", () => {
    const sale = {
      ...cashSale,
      lines: [
        {
          description: "Tea",
          quantity: 2,
          unit_price_minor: 1000,
          amount_minor: 2000,
          item_id: null,
          covered_minor: 2000,
          coverage: "covered",
        },
      ],
    } as unknown as AccountEntry;
    const spec = cashSaleReceiptPdfSpec(
      org,
      customer,
      sale,
      cashSalePayment as unknown as AccountEntry,
      "KWD",
    );
    expect(spec.title).toBe("CASH SALE RECEIPT");
    expect(spec.reference).toBe("S-000005");
    expect(tables(spec.blocks)[0]!.table.rows).toEqual([
      ["Tea", "2", "KWD 1.000", "KWD 2.000"],
    ]);
    expect(spec.blocks).toContainEqual({
      type: "money",
      label: "SALE TOTAL",
      minor: 2500,
      currency: "KWD",
    });
    expect(spec.blocks).toContainEqual({
      type: "money",
      label: "PAID (CASH)",
      minor: 2500,
      currency: "KWD",
      boxed: true,
    });
    expect(JSON.stringify(spec.blocks)).toContain("SOLD TO:");
  });
  it("shows what is left on account when a cash sale was only part paid", () => {
    const part = {
      ...cashSalePayment,
      amount_minor: 1000,
    } as unknown as AccountEntry;
    const spec = cashSaleReceiptPdfSpec(
      org,
      customer,
      cashSale as unknown as AccountEntry,
      part,
      "KWD",
    );
    expect(JSON.stringify(spec.blocks)).toContain(
      "Left on account for this sale: KWD 1.500",
    );
  });
  it("renders standard A4 sales & payment receipts through Document Template schemas while preserving Payment Receipt allocation layout", async () => {
    const { designSchema } = await import("../documents/templates/template-model");
    const { renderSaleReceiptFromTemplate, renderPaymentReceiptFromTemplate } =
      await import("./receipt-template");
    const customSchema = designSchema("standard_sales_receipt");
    customSchema.brandConfig.accentColor = "#0F766E";

    const creditSaleSpec = renderSaleReceiptFromTemplate({
      schema: customSchema,
      org: { ...org, tax: { label: "GST", registrationNumber: "29ABCDE1234F1Z5" } },
      customer: { name: "Acme Retail", phone: "9876543210" },
      sale: {
        ...cashSale,
        reference_no: "S-000099",
        amount_minor: 15000,
        settled_minor: 0,
      } as unknown as AccountEntry,
      payment: null,
      currency: "INR",
    });
    expect(creditSaleSpec.page).toEqual(receiptPages.a4);
    expect(creditSaleSpec.branding.color).toBe("#0F766E");
    expect(creditSaleSpec.blocks).toContainEqual({
      type: "money",
      label: "BALANCE DUE",
      minor: 15000,
      currency: "INR",
      boxed: true,
    });

    const paymentSpec = renderPaymentReceiptFromTemplate({
      schema: customSchema,
      org,
      customer,
      payment: {
        ...pay,
        method: "cash",
        amount_minor: 600_000,
      } as unknown as AccountEntry,
      entries: statementEntries,
      currency: "INR",
    });
    expect(paymentSpec.title).toBe("PAYMENT RECEIPT");
    expect(paymentSpec.page).toEqual(receiptPages.a4);
    expect(paymentSpec.branding.color).toBe("#0F766E");
    const paymentJson = JSON.stringify(paymentSpec.blocks);
    expect(paymentJson).toContain("TOWARDS");
    expect(paymentJson).toContain("S-000001");
    expect(paymentJson).toContain("PREVIOUS");
    expect(paymentJson).toContain("CLOSING");
    expect(paymentJson).toContain("[ Affix ₹1 Revenue Stamp ]");
  });
});
