// @vitest-environment node
import { test, expect } from "vitest";
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { renderPdf } from "../../document-engine";
import { paymentApplicationSpec } from "./payment-application-spec";
import type { PaymentApplicationRecord } from "../../domain/payment-application";

const sampleApp: PaymentApplicationRecord = {
  id: 1,
  org_id: 1,
  project_id: 10,
  contract_id: 5,
  application_number: 1,
  reference: "NNT/2026/008",
  issue_date: "2026-09-25",
  subject: "ELECTRICAL SUBCONTRACT WORK",
  attention: "THE MANAGER",
  client_name: "M /S M.A.G. international electromechanical",
  client_address: "P.B. box no.120960, Dubai\nUnited Arab Emirates",
  project_name: "MAG G+15 AL FURJON",
  retention_percent: 10,
  tax_percent: 5,
  currency: "AED",
  status: "submitted",
  contract_total_minor: 10393200,
  contract_total: 103932.0,
  previous_work_minor: 0,
  previous_work: 0.0,
  current_work_minor: 5224600,
  current_work: 52246.0,
  cumulative_work_minor: 5224600,
  cumulative_work: 52246.0,
  retention_amount_minor: 522460,
  retention_amount: 5224.6,
  overall_current_minor: 4702140,
  overall_current: 47021.4,
  tax_amount_minor: 235107,
  tax_amount: 2351.07,
  total_amount_minor: 4937247,
  total_amount: 49372.47,
  created_at: "2026-09-25T10:00:00Z",
  updated_at: "2026-09-25T10:00:00Z",
  lines: [
    {
      item_number: "1",
      description: "ELECTRICAL ROOM (10th - 15th) Floor",
      quantity: 6,
      unit_of_measure: "NOS",
      unit_price_minor: 340000,
      total_amount_minor: 2040000,
      previous_progress_percent: 0,
      current_progress_percent: 50,
      overall_progress_percent: 50,
      previous_amount_minor: 0,
      current_amount_minor: 1020000,
      cumulative_amount_minor: 1020000,
    },
    {
      item_number: "2",
      description: "TEL ROOM & W/M ROOM",
      quantity: 13,
      unit_of_measure: "NOS",
      unit_price_minor: 230000,
      total_amount_minor: 2990000,
      previous_progress_percent: 0,
      current_progress_percent: 70,
      overall_progress_percent: 70,
      previous_amount_minor: 0,
      current_amount_minor: 2093000,
      cumulative_amount_minor: 2093000,
    },
    {
      item_number: "3",
      description: "CABLE TREY AND TRUNKING",
      quantity: "L/S",
      unit_of_measure: "L/S",
      unit_price_minor: 800000,
      total_amount_minor: 800000,
      previous_progress_percent: 0,
      current_progress_percent: 5,
      overall_progress_percent: 5,
      previous_amount_minor: 0,
      current_amount_minor: 40000,
      cumulative_amount_minor: 40000,
    },
    {
      item_number: "4",
      description: "PARKING LIGHT FIXING",
      quantity: 160,
      unit_of_measure: "NOS",
      unit_price_minor: 3500,
      total_amount_minor: 560000,
      previous_progress_percent: 0,
      current_progress_percent: 20,
      overall_progress_percent: 20,
      previous_amount_minor: 0,
      current_amount_minor: 70000,
      cumulative_amount_minor: 70000,
    },
    {
      item_number: "5",
      description: "Outdoor unit connection",
      quantity: 144,
      unit_of_measure: "NOS",
      unit_price_minor: 27800,
      total_amount_minor: 4003200,
      previous_progress_percent: 0,
      current_progress_percent: 50,
      overall_progress_percent: 50,
      previous_amount_minor: 0,
      current_amount_minor: 2001600,
      cumulative_amount_minor: 2001600,
    },
  ],
  payment_terms:
    "• 90% Payment is due within 30 days from payment Application.\n• 10% Retention upon final inspection & handover.",
  bank_details:
    "Direct Transfer of funds can also be made to our account which is furnished below:\nAccount Name: NIKITH NOVA TECHNICAL SERVICES LLC\nAccount No: 14462214520001\nIBAN: AE62 0030 0144 6221 4920 001\nBank: Commercial Bank of Dubai (CBD)",
};

const org = {
  id: 1,
  name: "NIKITH NOVA TECHNICAL SERVICES L.L.C",
  name_arabic: "نيكيث نوفا الفنية ذ.م.م",
  brand_color: ["#", "1e3a8a"].join(""),
  currency: "AED",
  phone: "0542545456, 0507985449",
  email: "info@nikithtechservice.com",
  address: "Dubai - U.A.E",
};

test("generates complete 11-column payment application PDF spec with classic invoice layout", () => {
  const spec = paymentApplicationSpec(org, sampleApp);

  expect(spec.orgId).toBe(1);
  expect(spec.title).toBe("PAYMENT APPLICATION#01");
  expect(spec.reference).toBe("NNT/2026/008");
  expect(spec.page).toEqual({
    chrome: "classic",
    margin: 30,
    top: 120,
    bottom: 60,
  });
  expect(spec.titleStrip).toEqual({
    left: "Ref: NNT/2026/008",
    title: "PAYMENT APPLICATION#01",
    right: "Date: September 25, 2026",
    align: "center",
    underline: true,
  });
  expect(spec.tableStyle).toEqual({
    header: "plain",
    grid: "classic",
    density: "standard",
    bannerRows: true,
    bannerFill: "grey100",
  });
  expect(spec.branding.arabicName).toBe("نيكيث نوفا الفنية ذ.م.م");
  expect(spec.branding.contactLine).toContain("Dubai - U.A.E");

  // Verify recipient & scope blocks exist
  const textBlocks = spec.blocks
    .filter((b) => b.type === "text")
    .map((b) => (b as { text: string }).text);
  expect(textBlocks).toContain("To:");
  expect(
    textBlocks.some((t) =>
      t.includes("M /S M.A.G. international electromechanical"),
    ),
  ).toBe(true);
  expect(textBlocks.some((t) => t.includes("Project: MAG G+15 AL FURJON"))).toBe(true);
  expect(
    textBlocks.some((t) => t.includes("Subject: ELECTRICAL SUBCONTRACT WORK")),
  ).toBe(true);

  // Verify 11-column table
  const tableBlock = spec.blocks.find((b) => b.type === "table");
  expect(tableBlock).toBeDefined();
  if (tableBlock && tableBlock.type === "table") {
    expect(tableBlock.table.headers).toHaveLength(11);
    expect(tableBlock.table.headers).toEqual([
      "SN",
      "DESCRIPTION",
      "QTY",
      "UNIT\nPRICE",
      "TOTAL\n(AED)",
      "PREV\nWORK %",
      "CURR\nWORK %",
      "OVERALL\n%",
      "PREVIOUS\n(AED)",
      "CURRENT\n(AED)",
      "CUMULATIVE\n(AED)",
    ]);

    // Check line items exist in rows
    expect(tableBlock.table.rows.length).toBeGreaterThanOrEqual(5 + 9); // 5 line items + total + 8 summary rows
    const firstRow = tableBlock.table.rows[0]!;
    expect(firstRow[0]).toBe("1");
    expect(firstRow[1]).toBe("ELECTRICAL ROOM (10th - 15th) Floor");
    expect(firstRow[6]).toBe("50%"); // Current Work Done %
    expect(firstRow[9]).toBe("10,200.00"); // Current AED

    // Check summary calculation rows inside the grid
    const summaryTexts = tableBlock.table.rows.map((r) => r.join(" "));
    expect(summaryTexts.some((r) => r.includes("A") && r.includes("PREVIOUS WORK DONE AMOUNT"))).toBe(true);
    expect(summaryTexts.some((r) => r.includes("B") && r.includes("CURRENT WORK DONE AMOUNT") && r.includes("52,246.00"))).toBe(true);
    expect(summaryTexts.some((r) => r.includes("RETENTION 10%") && r.includes("5,224.60"))).toBe(true);
    expect(summaryTexts.some((r) => r.includes("OVERALL AMOUNT OF CURRENT MONTH") && r.includes("47,021.40"))).toBe(true);
    expect(summaryTexts.some((r) => r.includes("VAT 5%") && r.includes("2,351.07"))).toBe(true);
    expect(summaryTexts.some((r) => r.includes("TOTAL") && r.includes("49,372.47"))).toBe(true);
  }

  // Verify classic ruled certificate summary below table
  const moneyBlocks = spec.blocks.filter((b) => b.type === "money");
  expect(moneyBlocks).toHaveLength(5);
  expect(moneyBlocks.at(-1)).toMatchObject({
    type: "money",
    label: "Total Claim Due",
    minor: 4937247,
    currency: "AED",
    ruled: "final",
  });

  // Verify classic framed bank box; the payment terms never print (owner decision).
  const bankBox = spec.blocks.find((b) => b.type === "box");
  expect(bankBox).toBeDefined();
  const bankContent =
    bankBox && bankBox.type === "box"
      ? `${bankBox.intro ?? ""}\n${bankBox.rows.map((r) => `${r.label ?? ""}: ${r.value}`).join("\n")}`
      : "";
  expect(bankContent).toContain("AE62 0030 0144 6221 4920 001");
  expect(textBlocks.some((t) => /payment terms/i.test(t))).toBe(false);
  expect(textBlocks.some((t) => t.includes("90% Payment is due within 30 days"))).toBe(false);
  expect(textBlocks.some((t) => t.includes("Retention upon final inspection"))).toBe(false);
  expect(bankContent).not.toMatch(/payment terms|90% Payment is due/i);
});

test("a payment application with no terms of its own prints no default terms either", () => {
  const spec = paymentApplicationSpec(org, { ...sampleApp, payment_terms: "" });
  const printed = spec.blocks
    .filter((b) => b.type === "text")
    .map((b) => (b as { text: string }).text)
    .join("\n");
  expect(printed).not.toMatch(/payment terms|commercial & payment|retention upon final/i);
});

test("renders valid binary PDF document bytes without layout errors", async () => {
  const spec = paymentApplicationSpec(org, sampleApp);
  spec.fonts = {
    regular: new Uint8Array(await readFile("../assets/fonts/Inter.ttf")),
    arabic: new Uint8Array(await readFile("../assets/NotoNaskhArabic-Regular.ttf")),
  };
  spec.shaper = {
    measure: (text: string, size: number) => text.length * size * 0.6,
    rasterize: async () => ({
      image: {
        format: "png" as const,
        bytes: new Uint8Array(
          Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=",
            "base64",
          ),
        ),
      },
      width: 20,
      height: 10,
      baselineFromTop: 8,
      offsetX: 0,
    }),
  };

  const blob = await renderPdf(spec);
  expect(blob.size).toBeGreaterThan(1000);

  const arrayBuffer = await blob.arrayBuffer();
  const pdfDoc = await PDFDocument.load(arrayBuffer);
  expect(pdfDoc.getPageCount()).toBeGreaterThanOrEqual(1);
});
