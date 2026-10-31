import { describe, it, expect } from "vitest";
import {
  computeLineProgress,
  computePaymentApplicationSummary,
  type PaymentApplicationLine,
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
