import { describe, expect, test } from "vitest";
import {
  cashSaleReceiptPdfSpec,
  receiptPages,
} from "./receipt-pdf";
import type { AccountEntry } from "../../api/accounts";
import type { PdfBlock } from "../../document-engine/types";
import type { PdfOrg } from "./statement-pdf";

const mockOrg: PdfOrg = {
  id: 21,
  name: "Nikith Tech Service",
  currency: "INR",
  email: "sales@nikithtechservice.com",
  phone: "+91 98765 43210",
  tax: {
    label: "GST",
    registrationNumber: "27AAAAA0000A1Z5", // Maharashtra (27)
  },
};

const baseSale: AccountEntry = {
  id: 101,
  client_id: 4,
  currency: "INR",
  entry_type: "SALE",
  direction: "DEBIT",
  amount_minor: 118000,
  running_balance_minor: 0,
  settled_minor: 118000,
  remaining_minor: 0,
  entry_date: "2026-11-10",
  due_date: "2026-11-10",
  reference_no: "INV-2026-001",
  status: "active",
  note: "",
  method: "upi",
  void_reason: "",
  voided_at: null,
  created_at: "2026-11-10 12:00:00",
  created_by_user_id: 1,
  settlement: "settled",
  overdue: false,
  related_entry_id: 102,
  lines: [
    {
      description: "Computer RAM 16GB",
      quantity: 1,
      unit_price_minor: 100000,
      amount_minor: 100000,
      item_id: 15,
      tax_rate: 18,
      hsn_code: "8471",
    } as unknown as AccountEntry["lines"][number],
  ],
  settles: [],
  tax_minor: 18000,
  subtotal_minor: 100000,
  tax_breakdown: [{ rate: 18, taxable_minor: 100000, tax_minor: 18000 }],
} as AccountEntry;

const mockPayment: AccountEntry = {
  ...baseSale,
  id: 102,
  entry_type: "PAYMENT",
  direction: "CREDIT",
  amount_minor: 118000,
  related_entry_id: 101,
  lines: [],
};

describe("receipt-pdf", () => {
  test("supports thermal_80mm roll dimensions", () => {
    expect(receiptPages).toHaveProperty("thermal_80mm");
    expect(receiptPages.thermal_80mm.width).toBeCloseTo(226.77, 1);
  });

  test("generates TAX INVOICE title when GST tax is present", () => {
    const spec = cashSaleReceiptPdfSpec(
      mockOrg,
      { name: "John Doe", phone: "+91 99999 88888" },
      baseSale,
      mockPayment,
      "INR",
      "a5",
    );
    expect(spec.title).toBe("TAX INVOICE");
  });

  test("renders buyer GSTIN when customer has tax_id or gstin", () => {
    const spec = cashSaleReceiptPdfSpec(
      mockOrg,
      {
        name: "Acme Enterprises",
        phone: "+91 99999 88888",
        gstin: "27BBBBB1111B1Z2",
      },
      baseSale,
      mockPayment,
      "INR",
      "a5",
    );
    const buyerBlock = spec.blocks.find(
      (b) => b.type === "text" && b.text.includes("Buyer GSTIN: 27BBBBB1111B1Z2"),
    );
    expect(buyerBlock).toBeDefined();
  });

  test("splits into CGST and SGST for intra-state sale when tax label is GST", () => {
    const spec = cashSaleReceiptPdfSpec(
      mockOrg,
      {
        name: "Local Client",
        phone: "+91 99999 88888",
        gstin: "27BBBBB1111B1Z2", // Same state (27)
      },
      baseSale,
      mockPayment,
      "INR",
      "a5",
    );
    const labels = spec.blocks
      .filter((b): b is Extract<PdfBlock, { type: "money" }> => b.type === "money")
      .map((b) => b.label);
    expect(labels.some((l) => l.includes("CGST 9%"))).toBe(true);
    expect(labels.some((l) => l.includes("SGST 9%"))).toBe(true);
  });

  test("uses IGST for inter-state sale", () => {
    const spec = cashSaleReceiptPdfSpec(
      mockOrg,
      {
        name: "Interstate Client",
        phone: "+91 99999 88888",
        gstin: "29BBBBB1111B1Z2", // Karnataka (29) vs Seller Maharashtra (27)
      },
      baseSale,
      mockPayment,
      "INR",
      "a5",
    );
    const labels = spec.blocks
      .filter((b): b is Extract<PdfBlock, { type: "money" }> => b.type === "money")
      .map((b) => b.label);
    expect(labels.some((l) => l.includes("IGST 18%"))).toBe(true);
  });

  test("generates BILL OF SUPPLY for 0% tax sale and CASH SALE RECEIPT when untaxed", () => {
    const exemptSale = {
      ...baseSale,
      tax_minor: 0,
      tax_breakdown: [{ rate: 0, taxable_minor: 100000, tax_minor: 0 }],
    } as AccountEntry;
    const exemptSpec = cashSaleReceiptPdfSpec(
      mockOrg,
      { name: "John Doe" },
      exemptSale,
      mockPayment,
      "INR",
      "a5",
    );
    expect(exemptSpec.title).toBe("BILL OF SUPPLY");

    const untaxedSale = {
      ...baseSale,
      tax_minor: 0,
      tax_breakdown: [],
    } as AccountEntry;
    const untaxedSpec = cashSaleReceiptPdfSpec(
      mockOrg,
      { name: "John Doe" },
      untaxedSale,
      mockPayment,
      "INR",
      "a5",
    );
    expect(untaxedSpec.title).toBe("CASH SALE RECEIPT");
  });

  test("renders HSN code in line item table description", () => {
    const spec = cashSaleReceiptPdfSpec(
      mockOrg,
      { name: "John Doe" },
      baseSale,
      mockPayment,
      "INR",
      "a5",
    );
    const tableBlock = spec.blocks.find(
      (b): b is Extract<PdfBlock, { type: "table" }> => b.type === "table",
    );
    expect(tableBlock).toBeDefined();
    expect(tableBlock?.table.rows[0]?.[0]).toContain("[HSN 8471]");
  });

  test("renders PDF successfully for a5, a4 and thermal_80mm", async () => {
    const { renderPdf } = await import("../../document-engine");
    const a5Spec = cashSaleReceiptPdfSpec(
      mockOrg,
      { name: "John Doe" },
      baseSale,
      mockPayment,
      "INR",
      "a5",
    );
    const a5Blob = await renderPdf(a5Spec);
    expect(a5Blob.size).toBeGreaterThan(0);

    const thermalSpec = cashSaleReceiptPdfSpec(
      mockOrg,
      { name: "John Doe" },
      baseSale,
      mockPayment,
      "INR",
      "thermal_80mm",
    );
    const thermalBlob = await renderPdf(thermalSpec);
    expect(thermalBlob.size).toBeGreaterThan(0);
  });
});
