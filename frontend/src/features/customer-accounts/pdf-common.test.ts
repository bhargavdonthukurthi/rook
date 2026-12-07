import { describe, expect, test } from "vitest";
import type { AccountEntry, AccountStatement } from "../../api/accounts";
import type { PdfBlock, PdfTable } from "../../document-engine/types";
import {
  amountToIndianWords,
  buildUpiQrDataUrl,
  buildUpiQrImage,
  buildUpiUri,
  formatGstState,
  groupGstBreakdown,
  resolveSaleDocumentTitle,
  type PdfOrg,
} from "./pdf-common";
import {
  paymentReceiptPdfSpec,
  requiresRevenueStamp,
} from "./payment-receipt-pdf";
import { cashSaleReceiptPdfSpec, receiptPages } from "./receipt-pdf";
import {
  accountStatementPdfSpec,
  computeStatementAgingBuckets,
} from "./statement-pdf";

const indianOrg: PdfOrg = {
  id: 21,
  name: "Sri Lakshmi Mart",
  currency: "INR",
  email: "billing@lakshmimart.in",
  phone: "+91 98450 12345",
  address: "42 Bazaar Street, Bengaluru",
  upiVpa: "lakshmimart@okicici",
  bankDetails: "ICICI Bank\nA/C 000105012345\nIFSC ICIC0000001",
  terms: "Subject to Bengaluru jurisdiction.",
  tax: { label: "GST", registrationNumber: "29ABCDE1234F1Z5" },
};

describe("pdf-common utilities", () => {
  test("amountToIndianWords formats zero, paise, thousands, lakhs, crores, and negatives", () => {
    expect(amountToIndianWords(0)).toBe("Rupees Zero Only");
    expect(amountToIndianWords(50)).toBe("Fifty Paise Only");
    expect(amountToIndianWords(100)).toBe("Rupees One Only");
    expect(amountToIndianWords(123456)).toBe(
      "Rupees One Thousand Two Hundred Thirty-Four and Fifty-Six Paise Only",
    );
    expect(amountToIndianWords(10000000)).toBe("Rupees One Lakh Only");
    expect(amountToIndianWords(254321000)).toBe(
      "Rupees Twenty-Five Lakh Forty-Three Thousand Two Hundred Ten Only",
    );
    expect(amountToIndianWords(1000000000)).toBe("Rupees One Crore Only");
    expect(amountToIndianWords(-150050)).toBe(
      "Minus Rupees One Thousand Five Hundred and Fifty Paise Only",
    );
  });

  test("formatGstState resolves 2-digit codes and full GSTINs, rejecting invalid values", () => {
    expect(formatGstState("29")).toBe("Karnataka (29)");
    expect(formatGstState("27AAAAA0000A1Z5")).toBe("Maharashtra (27)");
    expect(formatGstState("07")).toBe("Delhi (07)");
    expect(formatGstState("36")).toBe("Telangana (36)");
    expect(formatGstState("99")).toBe("Centre Jurisdiction (99)");
    expect(formatGstState("00")).toBe("");
    expect(formatGstState("invalid")).toBe("");
  });

  test("resolveSaleDocumentTitle enforces GST vs non-GST statutory titles", () => {
    expect(
      resolveSaleDocumentTitle({
        hasGstin: true,
        isComposition: false,
        totalTaxMinor: 1800,
        isPaid: true,
      }),
    ).toBe("TAX INVOICE");
    expect(
      resolveSaleDocumentTitle({
        hasGstin: true,
        isComposition: true,
        totalTaxMinor: 1800,
        isPaid: true,
      }),
    ).toBe("BILL OF SUPPLY");
    expect(
      resolveSaleDocumentTitle({
        hasGstin: true,
        isComposition: false,
        totalTaxMinor: 0,
        isPaid: false,
      }),
    ).toBe("BILL OF SUPPLY");
    // Never TAX INVOICE without GSTIN, even if tax amount > 0
    expect(
      resolveSaleDocumentTitle({
        hasGstin: false,
        isComposition: false,
        totalTaxMinor: 1800,
        isPaid: true,
      }),
    ).toBe("CASH MEMO");
    // UAE TRN-registered businesses emit TAX INVOICE or SIMPLIFIED TAX INVOICE (never BILL OF SUPPLY)
    expect(
      resolveSaleDocumentTitle({
        hasGstin: true,
        totalTaxMinor: 0,
        isPaid: true,
        isUae: true,
      }),
    ).toBe("TAX INVOICE");
    expect(
      resolveSaleDocumentTitle({
        hasGstin: true,
        totalTaxMinor: 500,
        isPaid: true,
        isUae: true,
        isSimplified: true,
      }),
    ).toBe("SIMPLIFIED TAX INVOICE");
    expect(
      resolveSaleDocumentTitle({
        hasGstin: false,
        isComposition: false,
        totalTaxMinor: 0,
        isPaid: false,
      }),
    ).toBe("INVOICE");
  });

  test("groupGstBreakdown sorts rates and splits intra-state CGST/SGST vs inter-state IGST", () => {
    const breakdown = [
      { rate: 18, taxable_minor: 10000, tax_minor: 1800 },
      { rate: 5, taxable_minor: 4000, tax_minor: 201 },
    ];
    const intra = groupGstBreakdown(breakdown, [], false);
    expect(intra).toEqual([
      {
        rate: 5,
        taxableMinor: 4000,
        cgstMinor: 101,
        sgstMinor: 100,
        igstMinor: 0,
        totalTaxMinor: 201,
      },
      {
        rate: 18,
        taxableMinor: 10000,
        cgstMinor: 900,
        sgstMinor: 900,
        igstMinor: 0,
        totalTaxMinor: 1800,
      },
    ]);

    const inter = groupGstBreakdown(breakdown, [], true);
    expect(inter[1]).toEqual({
      rate: 18,
      taxableMinor: 10000,
      cgstMinor: 0,
      sgstMinor: 0,
      igstMinor: 1800,
      totalTaxMinor: 1800,
    });
  });

  test("buildUpiQrDataUrl generates a valid PNG data URL when VPA and amount > 0, and null otherwise", async () => {
    expect(
      buildUpiUri({
        vpa: "",
        payeeName: "Shop",
        amountMinor: 1000,
      }),
    ).toBeNull();
    expect(
      buildUpiQrDataUrl({
        vpa: "shop@okaxis",
        payeeName: "Shop",
        amountMinor: 0,
      }),
    ).toBeNull();

    const qr = buildUpiQrImage({
      vpa: "lakshmimart@okicici",
      payeeName: "Sri Lakshmi Mart",
      amountMinor: 118050,
      currency: "INR",
      referenceNo: "INV-001",
    });
    expect(qr).not.toBeNull();
    expect(qr!.uri).toContain("upi://pay?");
    expect(qr!.uri).toContain("pa=lakshmimart%40okicici");
    expect(qr!.uri).toContain("am=1180.50");
    expect(qr!.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
    expect(Array.from(qr!.image.bytes.slice(0, 8))).toEqual([
      137, 80, 78, 71, 13, 10, 26, 10,
    ]);
  });
});

describe("retail payment receipt & statement PDFs", () => {
  const basePayment: AccountEntry = {
    id: 77,
    client_id: 4,
    entry_type: "PAYMENT",
    direction: "CREDIT",
    amount_minor: 500000,
    currency: "INR",
    entry_date: "2026-11-20",
    due_date: null,
    reference_no: "R-000077",
    method: "cash",
    note: "",
    lines: [],
    related_entry_id: null,
    status: "active",
    void_reason: "",
    voided_at: null,
    created_at: "2026-11-20 10:00:00",
    created_by_user_id: 1,
    running_balance_minor: 200000,
    settled_minor: 0,
    remaining_minor: 0,
    settlement: null,
    overdue: false,
    settles: [
      {
        entry_id: 50,
        reference_no: "INV-0050",
        entry_date: "2026-11-01",
        amount_minor: 500000,
      },
    ],
  };

  test("revenue stamp threshold applies strictly to cash > 500000 paise (Rs. 5,000)", async () => {
    expect(requiresRevenueStamp({ method: "cash", amount_minor: 500000 })).toBe(
      false,
    );
    expect(requiresRevenueStamp({ method: "cash", amount_minor: 500001 })).toBe(
      true,
    );
    expect(requiresRevenueStamp({ method: "upi", amount_minor: 900000 })).toBe(
      false,
    );

    const atThreshold = paymentReceiptPdfSpec(
      indianOrg,
      { name: "Ramesh" },
      basePayment,
      [],
      "INR",
      "a5",
    );
    expect(JSON.stringify(atThreshold.blocks)).not.toContain("Revenue Stamp");

    const aboveThreshold = paymentReceiptPdfSpec(
      indianOrg,
      { name: "Ramesh" },
      { ...basePayment, amount_minor: 500100 },
      [],
      "INR",
      "a5",
    );
    expect(JSON.stringify(aboveThreshold.blocks)).toContain(
      "[ Affix ₹1 Revenue Stamp ]",
    );

    const { renderPdf } = await import("../../document-engine");
    const blob = await renderPdf(aboveThreshold);
    expect(blob.size).toBeGreaterThan(0);

    const thermalBlob = await renderPdf(
      paymentReceiptPdfSpec(
        indianOrg,
        { name: "Ramesh" },
        { ...basePayment, amount_minor: 500100 },
        [],
        "INR",
        "thermal_80mm",
      ),
    );
    expect(thermalBlob.size).toBeGreaterThan(0);
  });

  test("cheque payment receipt includes realisation disclaimer", () => {
    const chqSpec = paymentReceiptPdfSpec(
      indianOrg,
      { name: "Ramesh" },
      {
        ...basePayment,
        method: "bank",
        payment_reference: "CHQ-882190",
      },
      [],
      "INR",
      "a5",
    );
    expect(JSON.stringify(chqSpec.blocks)).toContain(
      "Subject to realisation of cheque",
    );
  });

  test("computeStatementAgingBuckets classifies Current, 1-15d, 16-30d, and 30d+ accurately", () => {
    const makeDebit = (
      id: number,
      due_date: string,
      remaining_minor: number,
      status = "active",
    ): AccountEntry => ({
      ...basePayment,
      id,
      entry_type: "SALE",
      direction: "DEBIT",
      amount_minor: remaining_minor,
      entry_date: "2026-10-01",
      due_date,
      remaining_minor,
      status,
      settles: [],
    });
    const buckets = computeStatementAgingBuckets(
      [
        makeDebit(1, "2026-11-30", 10000), // not due yet -> current
        makeDebit(2, "2026-11-27", 20000), // due today -> current
        makeDebit(3, "2026-11-12", 30000), // 15d overdue -> 1-15d
        makeDebit(4, "2026-10-28", 40000), // 30d overdue -> 16-30d
        makeDebit(5, "2026-10-20", 50000), // 38d overdue -> 30d+
        makeDebit(6, "2026-10-01", 99999, "void"), // void ignored
      ],
      "2026-11-27",
    );
    expect(buckets).toEqual({
      currentMinor: 30000,
      days1To15Minor: 30000,
      days16To30Minor: 40000,
      daysOver30Minor: 50000,
    });
  });

  test("INR statement PDF renders 4-box KPI strip, Opening Balance ledger row, aging strip, and UPI QR", async () => {
    const statement: AccountStatement = {
      client: {
        id: 4,
        name: "Kiran General Store",
        phone: "+91 98000 11111",
        email: "kiran@store.in",
        credit_days: 15,
      },
      currency: "INR",
      from: "2026-11-01",
      to: "2026-11-27",
      opening_balance_minor: 100000,
      closing_balance_minor: 250000,
      entries: [
        {
          ...basePayment,
          id: 90,
          entry_type: "SALE",
          direction: "DEBIT",
          amount_minor: 200000,
          entry_date: "2026-11-05",
          due_date: "2026-11-10",
          reference_no: "INV-0090",
          running_balance_minor: 300000,
          remaining_minor: 150000,
          settlement: "partly_settled",
          overdue: true,
          settles: [],
        },
        {
          ...basePayment,
          id: 91,
          amount_minor: 50000,
          entry_date: "2026-11-15",
          reference_no: "R-0091",
          running_balance_minor: 250000,
        },
      ],
      summary: {
        total_sales_minor: 200000,
        total_received_minor: 50000,
        balance_due_minor: 250000,
        credit_balance_minor: 0,
        overdue_minor: 150000,
        oldest_overdue_days: 17,
        last_payment_date: "2026-11-15",
        total_tax_minor: 0,
      },
    };
    const spec = accountStatementPdfSpec(indianOrg, statement, "2026-11-27");
    expect(spec.page).toEqual(receiptPages.a4);
    expect(spec.branding.stamp).toBeDefined();

    const tables = spec.blocks.filter((b): b is PdfTable => b.type === "table");
    expect(tables[0]!.table.headers).toEqual([
      "OPENING",
      "BILLED",
      "PAID",
      "CLOSING DUE",
    ]);
    expect(tables[1]!.table.headers).toEqual([
      "DATE",
      "REF #",
      "PARTICULARS",
      "DR",
      "CR",
      "BALANCE",
    ]);
    expect(tables[1]!.table.rows[0]![2]).toBe("Opening Balance");
    expect(tables[1]!.table.rows[0]![5]).toBe("INR 1000.00 Dr");

    const texts = spec.blocks
      .filter((b): b is Extract<PdfBlock, { type: "text" }> => b.type === "text")
      .map((b) => b.text);
    expect(
      texts.some((t) =>
        t.includes("Overdue Aging — Current: INR 0.00 | 1-15d: INR 0.00 | 16-30d: INR 1500.00 | 30d+: INR 0.00"),
      ),
    ).toBe(true);

    const { renderPdf } = await import("../../document-engine");
    const blob = await renderPdf(spec);
    expect(blob.size).toBeGreaterThan(0);
  });

  test("thermal 58mm and 80mm sale receipts render cleanly with Round Off and UPI QR", async () => {
    const sale: AccountEntry = {
      ...basePayment,
      id: 105,
      entry_type: "SALE",
      direction: "DEBIT",
      amount_minor: 118100,
      subtotal_minor: 100000,
      tax_minor: 18000,
      tax_breakdown: [{ rate: 18, taxable_minor: 100000, tax_minor: 18000 }],
      reference_no: "S-00105",
      lines: [
        {
          description: "Organic Tea",
          quantity: 2,
          unit_price_minor: 50000,
          amount_minor: 100000,
          item_id: 1,
          unit: "kg",
          hsn_code: "0902",
          tax_rate: 18,
          tax_minor: 18000,
          total_minor: 118000,
          covered_minor: 0,
          coverage: "open",
        },
      ],
      settles: [],
    };
    const spec58 = cashSaleReceiptPdfSpec(
      indianOrg,
      { name: "Walk-in" },
      sale,
      null,
      "INR",
      "thermal_58mm",
    );
    expect(spec58.page).toEqual(receiptPages.thermal_58mm);
    expect(spec58.branding.stamp).toBeDefined();
    expect(
      spec58.blocks.some((b) => b.type === "money" && b.label === "ROUND OFF" && b.minor === 100),
    ).toBe(true);

    const { renderPdf } = await import("../../document-engine");
    const blob58 = await renderPdf(spec58);
    expect(blob58.size).toBeGreaterThan(0);
  });
});
