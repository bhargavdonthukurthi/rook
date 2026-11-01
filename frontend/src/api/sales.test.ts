import { describe, expect, it } from "vitest";
import { accountResources, ledgerResources } from "./accounts";
import { ApiError } from "./errors";
import {
  saleDetailSchema,
  saleRowSchema,
  salesPageSchema,
  salesSummarySchema,
} from "./sales";
import {
  cashSaleDetail,
  emptySummary,
  partlyPaidDetail,
  saleRows,
  salesPage,
  salesSummary,
  voidDetail,
} from "../test/sales-fixtures";

describe("sales wire shapes (docs/retail-api-contract.md, section Sales)", () => {
  it("parses the register page, every row shape and the empty page", () => {
    const page = salesPageSchema.parse(salesPage());
    expect(page.data).toHaveLength(saleRows.length);
    expect(page.data.map((sale) => sale.status)).toEqual([
      "paid",
      "unpaid",
      "partly_paid",
      "void",
    ]);
    expect(salesPageSchema.parse(salesPage([])).total).toBe(0);
  });

  it("keeps a null method and a null due date as null, and an empty items summary as an empty string", () => {
    const row = saleRowSchema.parse(saleRows[1]);
    expect(row.method).toBeNull();
    expect(row.due_date).toBe("2026-11-27");
    expect(row.items_summary).toBe("");
    expect(
      saleRowSchema.parse({ ...saleRows[1], due_date: null }).due_date,
    ).toBeNull();
  });

  it("rejects a status the contract does not define and a fractional amount", () => {
    expect(() =>
      saleRowSchema.parse({ ...saleRows[0], status: "refunded" }),
    ).toThrow();
    expect(() =>
      saleRowSchema.parse({ ...saleRows[0], amount_minor: 10.5 }),
    ).toThrow();
  });

  it("parses the detail: lines, payments that settled it, the linked payment and the void block", () => {
    const cash = saleDetailSchema.parse(cashSaleDetail);
    expect(cash.linked_payment?.reference_no).toBe("R-000004");
    expect(cash.settled_by[0]).toMatchObject({
      is_linked: true,
      amount_minor: 5500,
    });
    const partly = saleDetailSchema.parse(partlyPaidDetail);
    expect(partly.linked_payment).toBeNull();
    expect(partly.lines.map((line) => line.coverage)).toEqual([
      "partial",
      "open",
    ]);
    expect(partly.lines[1]!.quantity).toBe(1.5);
    expect(partly.settled_by[0]).toMatchObject({
      amount_minor: 6000,
      payment_amount_minor: 9000,
    });
    expect(saleDetailSchema.parse(voidDetail).void).toEqual({
      reason: "Wrong customer",
      voided_at: "2026-10-27 18:00:00",
    });
    expect(cash.void).toBeNull();
  });

  it("parses the summary with and without sales", () => {
    const summary = salesSummarySchema.parse(salesSummary);
    expect(summary.paid_minor + summary.credit_minor).toBe(
      summary.sales_total_minor,
    );
    expect(summary.top_items.by_revenue[1]!.item_id).toBeNull();
    expect(summary.margin?.coverage_percent).toBe(52.7);
    expect(salesSummarySchema.parse(emptySummary).by_method).toEqual([]);
    expect(() =>
      salesSummarySchema.parse({ ...salesSummary, by_day: [{ date: "x" }] }),
    ).toThrow();
  });
});

describe("error messages of the Sales routes", () => {
  const shown = (detail: string) => ApiError.from(422, { detail }).message;

  it("shows the contract's exact details", () => {
    for (const detail of [
      "from must be a date in YYYY-MM-DD format",
      "to must be a date in YYYY-MM-DD format",
      "from cannot be after to",
      "The date range cannot be longer than 366 days",
      "Too many sales in this range; choose a shorter date range",
      "to day 31 must be in range 1..28 for month 2 in year 2026",
      "from day 0 must be in range 1..31 for month 1 in year 2026",
    ])
      expect(shown(detail), detail).toBe(detail);
  });

  it("does not show other free text, and leaves the status messages alone", () => {
    expect(
      shown("to day 31 must be in range 1..28 for month 2 in year 2026 <b>"),
    ).toBe("Check the highlighted information.");
    expect(
      shown("The date range cannot be longer than 366 days. SELECT 1"),
    ).toBe("Check the highlighted information.");
    expect(ApiError.from(404, { detail: "Resource not found" }).message).toBe(
      "The requested record was not found.",
    );
  });
});

describe("what refreshes the register", () => {
  it("recording or voiding a sale and recording a payment all refresh the Sales queries", () => {
    expect(accountResources).toContain("sales");
    expect(ledgerResources).toContain("sales");
  });
});
