import { describe, expect, test } from "vitest";
import {
  cashSaleReceiptPdfSpec,
  deliveryChallanPdfSpec,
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
    const texts = [
      ...spec.blocks
        .filter((b): b is Extract<PdfBlock, { type: "text" }> => b.type === "text")
        .map((b) => b.text),
      ...spec.blocks
        .filter((b): b is Extract<PdfBlock, { type: "columns" }> => b.type === "columns")
        .flatMap((col) =>
          col.cells.flatMap((c) =>
            c.blocks
              .filter((b): b is Extract<PdfBlock, { type: "text" }> => b.type === "text")
              .map((b) => b.text),
          ),
        ),
    ];
    expect(texts.some((t) => t.includes("Buyer GSTIN: 27BBBBB1111B1Z2"))).toBe(
      true,
    );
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

  test("generates BILL OF SUPPLY for 0% tax / composition / GSTIN untaxed sale, and CASH MEMO / INVOICE when no GSTIN", () => {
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

    const untaxedWithGstin = {
      ...baseSale,
      tax_minor: 0,
      tax_breakdown: [],
    } as AccountEntry;
    const registeredNoTaxSpec = cashSaleReceiptPdfSpec(
      mockOrg,
      { name: "John Doe" },
      untaxedWithGstin,
      mockPayment,
      "INR",
      "a5",
    );
    expect(registeredNoTaxSpec.title).toBe("BILL OF SUPPLY");

    const orgNoGstin: PdfOrg = { ...mockOrg, tax: undefined };
    const paidNoGstinSpec = cashSaleReceiptPdfSpec(
      orgNoGstin,
      { name: "John Doe" },
      untaxedWithGstin,
      mockPayment,
      "INR",
      "a5",
    );
    expect(paidNoGstinSpec.title).toBe("CASH MEMO");

    const creditNoGstinSpec = cashSaleReceiptPdfSpec(
      orgNoGstin,
      { name: "John Doe" },
      untaxedWithGstin,
      null,
      "INR",
      "a5",
    );
    expect(creditNoGstinSpec.title).toBe("INVOICE");
  });

  test("renders CGST Rule 46 itemized columns (including HSN & UQC), GST breakup, and Indian words on A5/A4", () => {
    const spec = cashSaleReceiptPdfSpec(
      mockOrg,
      { name: "John Doe" },
      baseSale,
      mockPayment,
      "INR",
      "a5",
    );
    const tables = spec.blocks.filter(
      (b): b is Extract<PdfBlock, { type: "table" }> => b.type === "table",
    );
    expect(tables[0]?.table.headers).toEqual([
      "#",
      "Item & SKU",
      "HSN",
      "Qty + UQC",
      "Rate",
      "Disc",
      "Taxable",
      "GST %",
      "Amount",
    ]);
    expect(tables[0]?.table.rows[0]?.[2]).toBe("8471");
    expect(tables[1]?.table.label).toBe("GST BREAKUP");
    expect(tables[1]?.table.headers).toEqual([
      "GST %",
      "TAXABLE VALUE",
      "CGST",
      "SGST",
      "TOTAL TAX",
    ]);
    const texts = spec.blocks
      .filter((b): b is Extract<PdfBlock, { type: "text" }> => b.type === "text")
      .map((b) => b.text);
    expect(texts).toContain("Original for Recipient");
    expect(
      texts.some((t) =>
        t.includes("Amount in words: Rupees One Thousand One Hundred Eighty Only"),
      ),
    ).toBe(true);
  });

  test("renders PDF successfully for a5, a4, thermal_80mm, and thermal_58mm", async () => {
    const { renderPdf } = await import("../../document-engine");
    const orgWithQr: PdfOrg = {
      ...mockOrg,
      address: "12 MG Road, Bengaluru",
      upiVpa: "nikith@okicici",
      bankDetails: "HDFC Bank\nA/C 1234567890\nIFSC HDFC0001234",
      terms: "Goods once sold will not be taken back.",
    };
    for (const size of ["a5", "a4", "thermal_80mm", "thermal_58mm"] as const) {
      const spec = cashSaleReceiptPdfSpec(
        orgWithQr,
        { name: "John Doe", gstin: "29BBBBB1111B1Z2" },
        baseSale,
        mockPayment,
        "INR",
        size,
      );
      const blob = await renderPdf(spec);
      expect(blob.size, size).toBeGreaterThan(0);
    }
  });

  test("generates Delivery Challan spec under Rule 55 with vehicle and HSN", () => {
    const saleWithVehicle: AccountEntry = {
      ...baseSale,
      note: "Outlet: Main Counter · Salesperson: Rajesh · Vehicle: Tata Ace (MH-12-AB-1234)",
    };
    const spec = deliveryChallanPdfSpec(
      mockOrg,
      {
        name: "Acme Constructions",
        phone: "+91 98888 77777",
        gstin: "27CCCC1234C1Z9",
      },
      saleWithVehicle,
      "INR",
      { vehicle: "Tata Ace (MH-12-AB-1234)" },
      "a4",
    );

    expect(spec.title).toBe("DELIVERY CHALLAN / PACKING SLIP");
    expect(spec.reference).toBe("DC-INV-2026-001");

    const texts = spec.blocks
      .filter((b): b is Extract<PdfBlock, { type: "text" }> => b.type === "text")
      .map((b) => b.text);

    expect(texts.some((t) => t.includes("Rule 55 of CGST Rules, 2017"))).toBe(true);
    expect(texts.some((t) => t.includes("Tata Ace (MH-12-AB-1234)"))).toBe(true);
    expect(texts.some((t) => t.includes("Acme Constructions"))).toBe(true);
    expect(texts.some((t) => t.includes("27CCCC1234C1Z9"))).toBe(true);

    const tables = spec.blocks.filter(
      (b): b is Extract<PdfBlock, { type: "table" }> => b.type === "table",
    );
    expect(tables.length).toBeGreaterThanOrEqual(1);
    const itemTable = tables[0]!;
    expect(itemTable.table.headers).toContain("HSN");
    expect(itemTable.table.rows[0]?.[1]).toBe("Computer RAM 16GB");
    expect(itemTable.table.rows[0]?.[2]).toBe("8471");

    // Dual signature acknowledgement
    expect(texts.some((t) => t.includes("Receiver Signature"))).toBe(true);
    expect(texts.some((t) => t.includes("Authorized Signatory"))).toBe(true);
  });

  test("prefers structured fields over note fallbacks, respects explicit is_interstate=false, and avoids duplicate HSN markers", () => {
    const structuredSale: AccountEntry = {
      ...baseSale,
      outlet: "Main Counter",
      salesperson: "Asha",
      payment_reference: "UTR-9988",
      is_interstate: false,
      note: "Outlet: Old Counter · Salesperson: Old Staff",
      lines: [
        {
          description: "Steel Bolt [HSN 7318]",
          quantity: 1.25,
          unit_price_minor: 1000,
          amount_minor: 1250,
          item_id: 22,
          sku: "BLT-10",
          unit: "kg",
          hsn_code: "7318",
          tax_rate: 18,
          covered_minor: 1250,
          coverage: "covered",
        },
      ],
    };
    const spec = cashSaleReceiptPdfSpec(
      mockOrg,
      {
        name: "Interstate Buyer",
        gstin: "29BBBBB1111B1Z2", // Different state prefix (29 vs 27), but explicit is_interstate: false must win
      },
      structuredSale,
      mockPayment,
      "INR",
      "a5",
    );
    const texts = [
      ...spec.blocks
        .filter((b): b is Extract<PdfBlock, { type: "text" }> => b.type === "text")
        .map((b) => b.text),
      ...spec.blocks
        .filter((b): b is Extract<PdfBlock, { type: "columns" }> => b.type === "columns")
        .flatMap((col) =>
          col.cells.flatMap((c) =>
            c.blocks
              .filter((b): b is Extract<PdfBlock, { type: "text" }> => b.type === "text")
              .map((b) => b.text),
          ),
        ),
    ];
    expect(texts).toContain("Outlet: Main Counter");
    expect(texts).toContain("Salesperson: Asha");
    expect(texts).toContain("Payment Ref / UTR: UTR-9988");

    const moneyLabels = spec.blocks
      .filter((b): b is Extract<PdfBlock, { type: "money" }> => b.type === "money")
      .map((b) => b.label);
    expect(moneyLabels.some((l) => l.includes("CGST 9%"))).toBe(true);
    expect(moneyLabels.some((l) => l.includes("SGST 9%"))).toBe(true);
    expect(moneyLabels.some((l) => l.includes("IGST"))).toBe(false);

    const tableBlock = spec.blocks.find(
      (b): b is Extract<PdfBlock, { type: "table" }> => b.type === "table",
    );
    const row = tableBlock?.table.rows[0];
    expect(row?.[1]).toBe("Steel Bolt [HSN 7318] (BLT-10)");
    expect(row?.[1]?.match(/\[HSN 7318\]/g)).toHaveLength(1);
    expect(row?.[2]).toBe("7318");
    expect(row?.[3]).toBe("1.25 KGS");
  });

  test("falls back to note tags when structured fields are absent", () => {
    const legacySale: AccountEntry = {
      ...baseSale,
      note: "Outlet: Legacy Counter · Salesperson: Ravi · Ref: CHQ-12",
      is_interstate: null,
    };
    const spec = cashSaleReceiptPdfSpec(
      mockOrg,
      { name: "Legacy Client" },
      legacySale,
      mockPayment,
      "INR",
      "a5",
    );
    const texts = [
      ...spec.blocks
        .filter((b): b is Extract<PdfBlock, { type: "text" }> => b.type === "text")
        .map((b) => b.text),
      ...spec.blocks
        .filter((b): b is Extract<PdfBlock, { type: "columns" }> => b.type === "columns")
        .flatMap((col) =>
          col.cells.flatMap((c) =>
            c.blocks
              .filter((b): b is Extract<PdfBlock, { type: "text" }> => b.type === "text")
              .map((b) => b.text),
          ),
        ),
    ];
    expect(texts).toContain("Outlet: Legacy Counter");
    expect(texts).toContain("Salesperson: Ravi");
    expect(texts).toContain("Payment Ref / UTR: CHQ-12");
  });

  test("renders Delivery Challan PDF successfully via document engine", async () => {
    const { renderPdf } = await import("../../document-engine");
    const spec = deliveryChallanPdfSpec(
      mockOrg,
      { name: "Fast Logistics", phone: "+91 91111 22222" },
      baseSale,
      "INR",
      { vehicle: "Ashok Leyland Dost" },
      "a4",
    );
    const blob = await renderPdf(spec);
    expect(blob.size).toBeGreaterThan(0);
  });

  test("UAE organization receipts emit VAT and Buyer TRN with zero GST/CGST/SGST/IGST/GSTIN", () => {
    const uaeOrg: PdfOrg = {
      id: 99,
      name: "Emirates Mart LLC",
      currency: "AED",
      meta_json: { country: "AE" },
      tax: { label: "GST", registrationNumber: "100123456789012" },
    };
    const uaeSale: AccountEntry = {
      ...baseSale,
      amount_minor: 10500,
      subtotal_minor: 10000,
      tax_minor: 500,
      tax_breakdown: [{ rate: 5, taxable_minor: 10000, tax_minor: 500 }],
      lines: [
        {
          description: "Arabic Coffee 500g",
          quantity: 1,
          unit_price_minor: 10000,
          amount_minor: 10000,
          item_id: null,
          tax_rate: 5,
          tax_minor: 500,
          covered_minor: 10000,
          coverage: "covered",
        },
      ],
    };
    const spec = cashSaleReceiptPdfSpec(
      uaeOrg,
      { name: "Gulf Trading", tax_id: "100998877665544" },
      uaeSale,
      { ...mockPayment, amount_minor: 10500 },
      "AED",
      "a4",
    );
    const serialized = JSON.stringify(spec);
    expect(serialized).toContain("VAT");
    expect(serialized).toContain("Buyer TRN: 100998877665544");
    expect(serialized).not.toMatch(/\b(GST|CGST|SGST|IGST|GSTIN)\b/i);
  });

  test("UAE Delivery Note omits Rule 55 CGST, HSN column, and uses Buyer TRN", () => {
    const uaeOrg: PdfOrg = {
      id: 99,
      name: "Emirates Mart LLC",
      currency: "AED",
      meta_json: { country: "AE" },
      tax: { label: "GST", registrationNumber: "100123456789012" },
    };
    const uaeSale: AccountEntry = {
      ...baseSale,
      lines: [
        {
          description: "HVAC Duct",
          quantity: 2,
          unit_price_minor: 5000,
          amount_minor: 10000,
          item_id: null,
          hsn_code: "7308",
          covered_minor: 10000,
          coverage: "covered",
        },
      ],
    };
    const spec = deliveryChallanPdfSpec(
      uaeOrg,
      { name: "Marina Contracting", tax_id: "100555666777888" },
      uaeSale,
      "AED",
      { vehicle: "DXB-A-4411" },
      "a4",
    );
    const serialized = JSON.stringify(spec);
    expect(spec.title).toBe("DELIVERY NOTE / PACKING SLIP");
    expect(serialized).toContain("Buyer TRN: 100555666777888");
    expect(serialized).not.toMatch(/\b(Rule 55|CGST|GSTIN|HSN|GST rules)\b/i);
  });
});
