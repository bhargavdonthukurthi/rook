import { describe, expect, it } from "vitest";
import {
  barRects,
  hasMargin,
  hasReceipt,
  isOverdue,
  lineCoverageLabel,
  listParams,
  paymentEntry,
  rangeIsReversed,
  rangeParams,
  readClientId,
  readPaymentMethod,
  readRange,
  readSaleDate,
  readStatusFilter,
  saleDateRangeIsReversed,
  saleEntry,
  salePaymentMethods,
  sharePercent,
  sortParam,
} from "./model";
import { saleDetailSchema, saleRowSchema } from "../../api/sales";
import {
  cashSaleDetail,
  cashSaleRow,
  partlyPaidRow,
  salesSummary,
  unpaidRow,
  voidRow,
} from "../../test/sales-fixtures";

const range = (query: string) => readRange(new URLSearchParams(query));

describe("date ranges", () => {
  it("defaults to this month and ignores unknown values", () => {
    expect(range("")).toEqual({ key: "month", from: "", to: "" });
    expect(range("range=forever").key).toBe("month");
  });

  it("maps each preset to inclusive dates ending today", () => {
    const today = "2026-10-30";
    expect(rangeParams(range("range=today"), today)).toEqual({
      date_from: "2026-10-30",
      date_to: "2026-10-30",
    });
    expect(rangeParams(range("range=7d"), today)).toEqual({
      date_from: "2026-10-24",
      date_to: "2026-10-30",
    });
    expect(rangeParams(range(""), today)).toEqual({
      date_from: "2026-10-01",
      date_to: "2026-10-30",
    });
    expect(rangeParams(range("range=last_month"), today)).toEqual({
      date_from: "2026-09-01",
      date_to: "2026-09-30",
    });
  });

  it("handles month and year edges", () => {
    // 7 days across a month boundary, last month in January (December of the year before), and a leap February.
    expect(rangeParams(range("range=7d"), "2026-03-03")).toEqual({
      date_from: "2026-02-25",
      date_to: "2026-03-03",
    });
    expect(rangeParams(range("range=last_month"), "2026-01-15")).toEqual({
      date_from: "2025-12-01",
      date_to: "2025-12-31",
    });
    expect(rangeParams(range("range=last_month"), "2024-03-10")).toEqual({
      date_from: "2024-02-01",
      date_to: "2024-02-29",
    });
  });

  it("keeps only the valid dates of a custom range and flags a reversed one", () => {
    expect(range("range=custom&from=2026-10-05&to=nope")).toEqual({
      key: "custom",
      from: "2026-10-05",
      to: "",
    });
    expect(range("range=custom&from=2026-02-31").from).toBe("");
    expect(
      rangeParams(range("range=custom&from=2026-10-05"), "2026-10-30"),
    ).toEqual({
      date_from: "2026-10-05",
      date_to: undefined,
    });
    expect(
      rangeIsReversed(range("range=custom&from=2026-10-20&to=2026-10-10")),
    ).toBe(true);
    expect(
      rangeIsReversed(range("range=custom&from=2026-10-10&to=2026-10-10")),
    ).toBe(false);
    // Dates in the URL only count for a custom range.
    expect(range("from=2026-10-05&to=2026-10-10")).toEqual({
      key: "month",
      from: "",
      to: "",
    });
  });
});

describe("register query", () => {
  const base = {
    clientId: null,
    q: "",
    sorting: [],
    limit: 50,
    offset: 0,
  };

  it("maps the status buttons to the server's parameters", () => {
    expect(listParams({ ...base, status: "all" })).toEqual({
      include_void: true,
      sort: "date_desc",
      limit: 50,
      offset: 0,
    });
    expect(listParams({ ...base, status: "paid" })).toMatchObject({
      status: "paid",
    });
    expect(listParams({ ...base, status: "partly_paid" })).toMatchObject({
      status: "partly_paid",
    });
    expect(listParams({ ...base, status: "unpaid" })).toMatchObject({
      status: "unpaid",
    });
    expect(listParams({ ...base, status: "void" })).toMatchObject({
      status: "void",
    });
    const overdue = listParams({ ...base, status: "overdue" });
    expect(overdue).toMatchObject({ overdue: true });
    expect(overdue).not.toHaveProperty("status");
    expect(overdue).not.toHaveProperty("include_void");
  });

  it("adds the customer and a trimmed search only when present", () => {
    const params = listParams({
      ...base,
      status: "all",
      clientId: 6,
      q: "  ravi ",
    });
    expect(params).toMatchObject({ client_id: 6, q: "ravi" });
    expect(listParams({ ...base, status: "all", q: "   " })).not.toHaveProperty(
      "q",
    );
  });

  it("sorts by date or amount, newest first without a choice", () => {
    expect(sortParam([])).toBe("date_desc");
    expect(sortParam([{ id: "date", desc: false }])).toBe("date_asc");
    expect(sortParam([{ id: "date", desc: true }])).toBe("date_desc");
    expect(sortParam([{ id: "amount", desc: true }])).toBe("amount_desc");
    expect(sortParam([{ id: "amount", desc: false }])).toBe("amount_asc");
    expect(sortParam([{ id: "unknown", desc: false }])).toBe("date_desc");
  });

  it("reads the status and customer filters leniently", () => {
    expect(readStatusFilter(new URLSearchParams("status=unpaid"))).toBe(
      "unpaid",
    );
    expect(readStatusFilter(new URLSearchParams("status=bogus"))).toBe("all");
    expect(readClientId(new URLSearchParams("client=6"))).toBe(6);
    for (const bad of [
      "client=0",
      "client=-2",
      "client=abc",
      "client=1.5",
      "client=",
    ])
      expect(readClientId(new URLSearchParams(bad)), bad).toBeNull();
  });
});

describe("view helpers", () => {
  const row = (patch: object) =>
    saleRowSchema.parse({ ...cashSaleRow, ...patch });

  it("shows the overdue badge only while something is still open", () => {
    expect(isOverdue(saleRowSchema.parse(partlyPaidRow))).toBe(true);
    expect(isOverdue(row({ overdue: true, status: "paid" }))).toBe(false);
    expect(isOverdue(row({ overdue: true, status: "void" }))).toBe(false);
    expect(isOverdue(saleRowSchema.parse(unpaidRow))).toBe(false);
  });

  it("offers a receipt for every non-void sale (cash, partial, or credit)", () => {
    expect(hasReceipt(saleRowSchema.parse(cashSaleRow))).toBe(true);
    expect(hasReceipt(saleRowSchema.parse(unpaidRow))).toBe(true);
    expect(hasReceipt(saleRowSchema.parse(partlyPaidRow))).toBe(true);
    expect(hasReceipt(row({ status: "void" }))).toBe(false);
  });

  it("computes a whole-percent share clamped to 0..100", () => {
    expect(sharePercent(11500, 28490)).toBe(40);
    expect(sharePercent(0, 100)).toBe(0);
    expect(sharePercent(10, 0)).toBe(0);
    expect(sharePercent(300, 100)).toBe(100);
    expect(sharePercent(-5, 100)).toBe(0);
  });

  it("shows margin only when some sold line has a known cost", () => {
    expect(hasMargin(salesSummary)).toBe(true);
    expect(
      hasMargin({
        margin: {
          ...salesSummary.margin,
          coverage_percent: 0,
          known_cost_revenue_minor: 0,
        },
      }),
    ).toBe(false);
  });

  it("says plainly whether a line is paid", () => {
    expect(lineCoverageLabel({ coverage: "covered" })).toBe("Paid");
    expect(lineCoverageLabel({ coverage: "partial" })).toBe("Part paid");
    expect(lineCoverageLabel({ coverage: "open" })).toBe("Not paid");
  });
});

describe("bars", () => {
  it("scales to the busiest day, keeps zero days flat and gives a tiny day a visible bar", () => {
    const bars = barRects(
      [{ total_minor: 0 }, { total_minor: 1 }, { total_minor: 10000 }],
      300,
      100,
    );
    expect(bars).toHaveLength(3);
    expect(bars[0]!.height).toBe(0);
    expect(bars[1]!.height).toBe(2);
    expect(bars[2]!.height).toBe(100);
    expect(bars[2]!.y).toBe(0);
    // Left to right, inside the plot.
    expect(bars[0]!.x).toBeLessThan(bars[1]!.x);
    expect(bars[2]!.x + bars[2]!.width).toBeLessThanOrEqual(300);
  });

  it("draws nothing for no sales at all", () => {
    expect(barRects([{ total_minor: 0 }], 300, 100)[0]!.height).toBe(0);
    expect(barRects([], 300, 100)).toEqual([]);
  });
});

describe("receipt adapters", () => {
  it("rebuilds the sale and its payment as the account entries the receipt builder reads", () => {
    const detail = saleDetailSchema.parse(cashSaleDetail);
    const sale = saleEntry(detail);
    expect(sale).toMatchObject({
      id: 12,
      entry_type: "SALE",
      direction: "DEBIT",
      amount_minor: 5500,
      reference_no: "S-000012",
      status: "active",
      related_entry_id: 41,
    });
    expect(sale.lines).toHaveLength(2);
    expect(paymentEntry(detail)).toMatchObject({
      id: 41,
      entry_type: "PAYMENT",
      direction: "CREDIT",
      amount_minor: 5500,
      method: "upi",
      related_entry_id: 12,
    });
  });

  it("marks a void sale void and gives a credit sale no payment", () => {
    expect(saleEntry(saleRowSchema.parse(voidRow)).status).toBe("void");
    const credit = saleEntry(saleRowSchema.parse(unpaidRow));
    expect(credit.related_entry_id).toBeNull();
    expect(credit.lines).toEqual([]);
    expect(
      paymentEntry(
        saleDetailSchema.parse({ ...cashSaleDetail, linked_payment: null }),
      ),
    ).toBeNull();
  });
});

describe("register date and payment-method filters", () => {
  const base = {
    status: "all" as const,
    clientId: null,
    q: "",
    sorting: [],
    limit: 50,
    offset: 0,
  };

  it("reads valid dates and rejects malformed ones", () => {
    expect(
      readSaleDate(new URLSearchParams("date_from=2026-10-20"), "date_from"),
    ).toBe("2026-10-20");
    expect(
      readSaleDate(new URLSearchParams("date_from=2026-02-31"), "date_from"),
    ).toBe("");
    expect(
      readSaleDate(new URLSearchParams("date_from=bad-date"), "date_from"),
    ).toBe("");
  });

  it("accepts all six backend-supported payment methods case-insensitively", () => {
    expect(salePaymentMethods).toEqual([
      "cash",
      "upi",
      "card",
      "bank",
      "cheque",
      "other",
    ]);
    for (const method of salePaymentMethods) {
      expect(
        readPaymentMethod(new URLSearchParams(`method=${method.toUpperCase()}`)),
      ).toBe(method);
    }
    expect(readPaymentMethod(new URLSearchParams("method=crypto"))).toBeNull();
  });

  it("sends valid date ranges and payment_method, and omits reversed ranges", () => {
    expect(
      listParams({
        ...base,
        dateFrom: "2026-10-20",
        dateTo: "2026-10-28",
        paymentMethod: "cheque",
      }),
    ).toMatchObject({
      date_from: "2026-10-20",
      date_to: "2026-10-28",
      payment_method: "cheque",
    });

    expect(saleDateRangeIsReversed("2026-10-29", "2026-10-20")).toBe(true);
    expect(saleDateRangeIsReversed("2026-10-20", "2026-10-20")).toBe(false);
    const reversed = listParams({
      ...base,
      dateFrom: "2026-10-29",
      dateTo: "2026-10-20",
    });
    expect(reversed).not.toHaveProperty("date_from");
    expect(reversed).not.toHaveProperty("date_to");
  });
});
