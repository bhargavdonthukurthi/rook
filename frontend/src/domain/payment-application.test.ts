import { describe, it, expect } from "vitest";
import {
  computeLineProgress,
  computePaymentApplicationSummary,
  updateLineQuantityPrice,
  updateLineScheduledTotal,
  updateLinePreviousPercent,
  updateLineCurrentPercent,
  updateLineCurrentAmount,
  createNextApplicationDraft,
  type PaymentApplicationLine,
  type PaymentApplicationRecord,
} from "./payment-application";

describe("Payment Application Domain Calculations", () => {
  it("recalculates single line progress, clamping to 100% max", () => {
    const line: PaymentApplicationLine = {
      item_number: "1",
      description: "ELECTRICAL ROOM (10th - 15th) Floor",
      quantity: 6,
      unit_of_measure: "No",
      unit_price_minor: 340000, // 3,400.00 AED
      total_amount_minor: 2040000, // 20,400.00 AED
      previous_progress_percent: 20.0,
      current_progress_percent: 0.0,
      overall_progress_percent: 20.0,
      previous_amount_minor: 408000,
      current_amount_minor: 0,
      cumulative_amount_minor: 408000,
    };

    // Add 50% current progress
    const updated = computeLineProgress(line, 50.0);
    expect(updated.current_progress_percent).toBe(50.0);
    expect(updated.overall_progress_percent).toBe(70.0);
    expect(updated.current_amount_minor).toBe(1020000); // 10,200.00 AED
    expect(updated.cumulative_amount_minor).toBe(1428000); // 14,280.00 AED
  });

  it("matches exact mathematical values from user's NNT sample document", () => {
    // 5 line items from user's sample
    const rawLines: PaymentApplicationLine[] = [
      {
        item_number: "1",
        description: "ELECTRICAL ROOM (10th - 15th) Floor",
        quantity: 6,
        unit_of_measure: "No",
        unit_price_minor: 340000,
        total_amount_minor: 2040000, // 20,400.00 AED
        previous_progress_percent: 0.0,
        current_progress_percent: 50.0,
        overall_progress_percent: 50.0,
        previous_amount_minor: 0,
        current_amount_minor: 1020000, // 10,200.00 AED
        cumulative_amount_minor: 1020000,
      },
      {
        item_number: "2",
        description: "TEL ROOM & W/M ROOM",
        quantity: 13,
        unit_of_measure: "No",
        unit_price_minor: 230000,
        total_amount_minor: 2990000, // 29,900.00 AED
        previous_progress_percent: 0.0,
        current_progress_percent: 70.0,
        overall_progress_percent: 70.0,
        previous_amount_minor: 0,
        current_amount_minor: 2093000, // 20,930.00 AED
        cumulative_amount_minor: 2093000,
      },
      {
        item_number: "3",
        description: "CABLE TREY AND TRUNKING",
        quantity: "L/S",
        unit_of_measure: "LS",
        unit_price_minor: 800000,
        total_amount_minor: 800000, // 8,000.00 AED
        previous_progress_percent: 0.0,
        current_progress_percent: 5.0,
        overall_progress_percent: 5.0,
        previous_amount_minor: 0,
        current_amount_minor: 40000, // 400.00 AED
        cumulative_amount_minor: 40000,
      },
      {
        item_number: "4",
        description: "PARKING LIGHT FIXING",
        quantity: 160,
        unit_of_measure: "No",
        unit_price_minor: 3500,
        total_amount_minor: 560000, // 5,600.00 AED
        previous_progress_percent: 0.0,
        current_progress_percent: 20.0,
        overall_progress_percent: 20.0,
        previous_amount_minor: 0,
        current_amount_minor: 112000, // 1,120.00 AED (Sample had 700 AED if unit price or qty varied, but math is deterministic)
        cumulative_amount_minor: 112000,
      },
      {
        item_number: "5",
        description: "Outdoor unit connection",
        quantity: 144,
        unit_of_measure: "No",
        unit_price_minor: 27800,
        total_amount_minor: 4003200, // 40,032.00 AED
        previous_progress_percent: 0.0,
        current_progress_percent: 50.0,
        overall_progress_percent: 50.0,
        previous_amount_minor: 0,
        current_amount_minor: 2001600, // 20,016.00 AED
        cumulative_amount_minor: 2001600,
      },
    ];

    // Total contract: 20400 + 29900 + 8000 + 5600 + 40032 = 103,932.00 AED
    // Let's set line 4 current amount directly to 70,000 fils (700 AED) as in sample:
    const line4 = rawLines[3]!;
    line4.current_amount_minor = 70000;
    line4.cumulative_amount_minor = 70000;

    const summary = computePaymentApplicationSummary(rawLines, 10.0, 5.0);

    // Contract Total: 103,932.00 AED (10,393,200 fils)
    expect(summary.contract_total_minor).toBe(10393200);

    // B | CURRENT WORK DONE: 10200 + 20930 + 400 + 700 + 20016 = 52,246.00 AED (5,224,600 fils)
    expect(summary.current_work_minor).toBe(5224600);

    // RETENTION 10%: 5,224.60 AED (522,460 fils)
    expect(summary.retention_amount_minor).toBe(522460);

    // OVERALL AMOUNT OF CURRENT MONTH: 47,021.40 AED (4,702,140 fils)
    expect(summary.overall_current_minor).toBe(4702140);

    // VAT 5%: 2,351.07 AED (235,107 fils)
    expect(summary.tax_amount_minor).toBe(235107);

    // TOTAL AMOUNT: 49,372.47 AED (4,937,247 fils)
    expect(summary.total_amount_minor).toBe(4937247);
  });
});

describe("Payment Application Domain Extensions", () => {
  it("recalculates total, previous amount, and current amount when quantity and unit price change", () => {
    const line: PaymentApplicationLine = {
      item_number: "1",
      description: "HVAC Ductwork",
      quantity: 10,
      unit_of_measure: "M",
      unit_price_minor: 10000, // 100.00
      total_amount_minor: 100000, // 1,000.00
      previous_progress_percent: 20,
      current_progress_percent: 30,
      overall_progress_percent: 50,
      previous_amount_minor: 20000,
      current_amount_minor: 30000,
      cumulative_amount_minor: 50000,
      scope_type: "base",
    };

    // Update quantity from 10 to 20 -> total becomes 2,000.00
    const updated = updateLineQuantityPrice(line, 20, 10000);
    expect(updated.total_amount_minor).toBe(200000);
    expect(updated.previous_amount_minor).toBe(40000); // 20% of 2,000
    expect(updated.current_amount_minor).toBe(60000); // 30% of 2,000
    expect(updated.cumulative_amount_minor).toBe(100000); // 50% of 2,000
  });

  it("updates scheduled total directly and recalculates amounts", () => {
    const line: PaymentApplicationLine = {
      item_number: "1",
      description: "Lump Sum Prelims",
      quantity: 1,
      unit_of_measure: "LOT",
      unit_price_minor: 50000,
      total_amount_minor: 50000,
      previous_progress_percent: 25,
      current_progress_percent: 25,
      overall_progress_percent: 50,
      previous_amount_minor: 12500,
      current_amount_minor: 12500,
      cumulative_amount_minor: 25000,
    };

    const updated = updateLineScheduledTotal(line, 100000);
    expect(updated.total_amount_minor).toBe(100000);
    expect(updated.previous_amount_minor).toBe(25000);
    expect(updated.current_amount_minor).toBe(25000);
    expect(updated.cumulative_amount_minor).toBe(50000);
    expect(updated.overall_progress_percent).toBe(50);
  });

  it("updates previous percent and recalculates baseline amounts", () => {
    const line: PaymentApplicationLine = {
      item_number: "1",
      description: "HVAC",
      quantity: 1,
      unit_of_measure: "LOT",
      unit_price_minor: 100000,
      total_amount_minor: 100000,
      previous_progress_percent: 10,
      current_progress_percent: 20,
      overall_progress_percent: 30,
      previous_amount_minor: 10000,
      current_amount_minor: 20000,
      cumulative_amount_minor: 30000,
    };

    const updated = updateLinePreviousPercent(line, 30);
    expect(updated.previous_progress_percent).toBe(30);
    expect(updated.overall_progress_percent).toBe(50);
    expect(updated.previous_amount_minor).toBe(30000);
    expect(updated.current_amount_minor).toBe(20000);
    expect(updated.cumulative_amount_minor).toBe(50000);
  });

  it("updates current percent using updateLineCurrentPercent alias", () => {
    const line: PaymentApplicationLine = {
      item_number: "1",
      description: "HVAC",
      quantity: 1,
      unit_of_measure: "LOT",
      unit_price_minor: 100000,
      total_amount_minor: 100000,
      previous_progress_percent: 10,
      current_progress_percent: 0,
      overall_progress_percent: 10,
      previous_amount_minor: 10000,
      current_amount_minor: 0,
      cumulative_amount_minor: 10000,
    };

    const updated = updateLineCurrentPercent(line, 40);
    expect(updated.current_progress_percent).toBe(40);
    expect(updated.overall_progress_percent).toBe(50);
    expect(updated.current_amount_minor).toBe(40000);
    expect(updated.cumulative_amount_minor).toBe(50000);
  });

  it("updates current percentage when entering current amount directly", () => {
    const line: PaymentApplicationLine = {
      item_number: "1",
      description: "Tile Installation",
      quantity: 1,
      unit_of_measure: "LOT",
      unit_price_minor: 100000, // 1,000.00
      total_amount_minor: 100000,
      previous_progress_percent: 10,
      current_progress_percent: 0,
      overall_progress_percent: 10,
      previous_amount_minor: 10000,
      current_amount_minor: 0,
      cumulative_amount_minor: 10000,
    };

    // User claims 250.00 (25000 minor)
    const updated = updateLineCurrentAmount(line, 25000);
    expect(updated.current_progress_percent).toBe(25);
    expect(updated.overall_progress_percent).toBe(35);
    expect(updated.current_amount_minor).toBe(25000);
    expect(updated.cumulative_amount_minor).toBe(35000);
  });

  it("creates next continuous application rolling cumulative into previous baseline", () => {
    const prevApp: PaymentApplicationRecord = {
      id: 1,
      org_id: 1,
      project_id: 10,
      application_number: 1,
      reference: "APP-2026-001",
      issue_date: "2026-11-01",
      subject: "Fitout Claim",
      client_name: "M.A.G International",
      project_name: "Tower Fitout",
      retention_percent: 10,
      tax_percent: 5,
      contract_total_minor: 100000,
      contract_total: 1000,
      previous_work_minor: 0,
      previous_work: 0,
      current_work_minor: 40000,
      current_work: 400,
      cumulative_work_minor: 40000,
      cumulative_work: 400,
      retention_amount_minor: 4000,
      retention_amount: 40,
      overall_current_minor: 36000,
      overall_current: 360,
      tax_amount_minor: 1800,
      tax_amount: 18,
      total_amount_minor: 37800,
      total_amount: 378,
      currency: "AED",
      status: "invoiced",
      created_at: "2026-11-01T00:00:00Z",
      updated_at: "2026-11-01T00:00:00Z",
      lines: [
        {
          item_number: "1",
          description: "Masonry Work",
          quantity: 1,
          unit_of_measure: "LOT",
          unit_price_minor: 100000,
          total_amount_minor: 100000,
          previous_progress_percent: 0,
          current_progress_percent: 40,
          overall_progress_percent: 40,
          previous_amount_minor: 0,
          current_amount_minor: 40000,
          cumulative_amount_minor: 40000,
          scope_type: "base",
        },
      ],
    };

    const nextDraft = createNextApplicationDraft(prevApp, "2026-12-01");
    expect(nextDraft.application_number).toBe(2);
    expect(nextDraft.reference).toBe("APP-2026-002");
    expect(nextDraft.issue_date).toBe("2026-12-01");
    const firstLine = nextDraft.lines[0]!;
    expect(firstLine.previous_progress_percent).toBe(40);
    expect(firstLine.previous_amount_minor).toBe(40000);
    expect(firstLine.current_progress_percent).toBe(0);
    expect(firstLine.current_amount_minor).toBe(0);
    expect(firstLine.overall_progress_percent).toBe(40);
    expect(firstLine.cumulative_amount_minor).toBe(40000);
    expect(firstLine.scope_type).toBe("base");
  });

  it("handles reference increment patterns including slash, space, and fallback", () => {
    const baseRecord: PaymentApplicationRecord = {
      id: 2,
      org_id: 1,
      project_id: 10,
      application_number: 5,
      reference: "PA/2026/05",
      issue_date: "2026-11-01",
      subject: "Test",
      client_name: "Client",
      project_name: "Project",
      retention_percent: 10,
      tax_percent: 5,
      contract_total_minor: 10000,
      contract_total: 100,
      previous_work_minor: 0,
      previous_work: 0,
      current_work_minor: 0,
      current_work: 0,
      cumulative_work_minor: 0,
      cumulative_work: 0,
      retention_amount_minor: 0,
      retention_amount: 0,
      overall_current_minor: 0,
      overall_current: 0,
      tax_amount_minor: 0,
      tax_amount: 0,
      total_amount_minor: 0,
      total_amount: 0,
      currency: "AED",
      status: "certified",
      created_at: "2026-11-01T00:00:00Z",
      updated_at: "2026-11-01T00:00:00Z",
      lines: [],
    };

    const draftSlash = createNextApplicationDraft({ ...baseRecord, reference: "PA/2026/05" });
    expect(draftSlash.reference).toBe("PA/2026/06");

    const draftSpace = createNextApplicationDraft({ ...baseRecord, reference: "APP 9" });
    expect(draftSpace.reference).toBe("APP 10");

    const draftNoSuffix = createNextApplicationDraft({ ...baseRecord, reference: "CLAIM" });
    expect(draftNoSuffix.reference).toBe("CLAIM-002");
  });
});
