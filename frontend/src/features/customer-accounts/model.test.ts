import { describe, expect, it } from "vitest";
import { statusLabel } from "../../design-system";
import {
  addDays,
  coverageText,
  creditDaysFor,
  customerName,
  isWalkIn,
  lineAmountMinor,
  linePayloads,
  linesTotal,
  quantityLabel,
  settlesText,
  whatsappLink,
} from "./model";
import {
  entryTotal,
  salePayload,
  saleDefaults,
  saleFormSchema,
} from "./schemas";
import {
  cashSale,
  openSale,
  partlyPaidSale,
  payment,
  paidSale,
  statementEntries,
} from "../../test/account-fixtures";
import type { AccountEntry } from "../../api/accounts";

describe("settlesText", () => {
  it("names whole bills first and the partly settled one as 'part of'", () => {
    expect(
      settlesText(payment as unknown as AccountEntry, statementEntries),
    ).toBe("Settled S-000001, part of S-000002");
  });
  it("joins several whole bills with 'and'", () => {
    const entry = {
      ...payment,
      settles: [
        { entry_id: 1, reference_no: "S-000012", entry_date: "2026-09-01", amount_minor: 10000 },
        { entry_id: 1, reference_no: "S-000013", entry_date: "2026-09-01", amount_minor: 10000 },
        { entry_id: 3, reference_no: "S-000014", entry_date: "2026-09-12", amount_minor: 100 },
      ],
    } as unknown as AccountEntry;
    expect(settlesText(entry, statementEntries)).toBe(
      "Settled S-000012 and S-000013, part of S-000014",
    );
  });
  it("says nothing for entries that settle nothing and treats an unloaded bill as settled in full", () => {
    expect(settlesText(paidSale as unknown as AccountEntry, [])).toBe("");
    const outside = {
      ...payment,
      settles: [{ entry_id: 999, reference_no: "S-000001", entry_date: "2026-01-01", amount_minor: 5 }],
    } as unknown as AccountEntry;
    expect(settlesText(outside, [])).toBe("Settled S-000001");
    expect(settlesText({ ...outside, settles: [{ ...outside.settles[0]!, amount_minor: 5 }] }, [{ ...openSale, id: 999 } as unknown as AccountEntry])).toBe(
      "Part-settled S-000001",
    );
  });
});

describe("amounts", () => {
  it("rounds a line amount half up from thousandths without floating point", () => {
    expect(lineAmountMinor(2000, 3500)).toBe(7000);
    expect(lineAmountMinor(1500, 4666)).toBe(6999);
    expect(lineAmountMinor(333, 1000)).toBe(333);
    expect(lineAmountMinor(1, 500)).toBe(1); // 0.5 rounds up
    expect(lineAmountMinor(null, 500)).toBe(0);
  });
  it("totals lines and builds the payload with decimal quantities and the item link", () => {
    const lines = [
      { description: " Rice ", quantity_milli: 1500, unit_price_minor: 2000, item_id: 7, picked_name: "Rice" },
      { description: "Tea", quantity_milli: 1000, unit_price_minor: 500, item_id: null, picked_name: "" },
    ];
    expect(linesTotal(lines)).toBe(3500);
    expect(linePayloads(lines)).toEqual([
      { description: "Rice", quantity: 1.5, unit_price_minor: 2000, item_id: 7 },
      { description: "Tea", quantity: 1, unit_price_minor: 500 },
    ]);
  });
  it("labels quantities with trimmed decimals", () => {
    expect(quantityLabel(2)).toBe("2");
    expect(quantityLabel(1.5)).toBe("1.5");
    expect(quantityLabel(0.25)).toBe("0.25");
  });
});

describe("dates and customers", () => {
  it("adds days to a calendar date without timezone drift", () => {
    expect(addDays("2026-01-31", 30)).toBe("2026-03-02");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-10-30", 0)).toBe("2026-10-30");
  });
  it("prefers the customer's credit days, then the organization default", () => {
    expect(creditDaysFor({ credit_days: 45 }, 15)).toBe(45);
    expect(creditDaysFor({ credit_days: "30" }, 15)).toBe(30);
    expect(creditDaysFor({}, 15)).toBe(15);
    expect(creditDaysFor({ credit_days: -3 }, 15)).toBe(15);
    expect(creditDaysFor(undefined, undefined)).toBe(0);
  });
  it("uses the display name and recognises the walk-in customer", () => {
    expect(customerName({ name: "Legal", meta_json: { display_name: " Short " } })).toBe("Short");
    expect(customerName({ name: "Legal", meta_json: {} })).toBe("Legal");
    expect(isWalkIn({ walk_in: true })).toBe(true);
    expect(isWalkIn({ walk_in: "yes" })).toBe(false);
  });
  it("addresses WhatsApp only when the phone has an international prefix", () => {
    expect(whatsappLink("+965 5555 1234", "Hi there")).toBe("https://wa.me/96555551234?text=Hi%20there");
    expect(whatsappLink("5555 1234", "Hi")).toBe("https://wa.me/?text=Hi");
    expect(whatsappLink("+12", "Hi")).toBe("https://wa.me/?text=Hi");
  });
  it("describes line coverage", () => {
    const [covered, partial, open] = partlyPaidSale.lines as unknown as Parameters<typeof coverageText>[0][];
    expect(coverageText(covered!)).toBe("Paid");
    expect(coverageText(partial!)).toBe("Partly paid");
    expect(coverageText(open!)).toBe("");
  });
});

describe("sale form schema", () => {
  const schema = saleFormSchema(false);
  const filled = (patch: Partial<ReturnType<typeof saleDefaults>>) => ({
    ...saleDefaults("2026-10-30", "2026-11-14"),
    ...patch,
  });
  it("needs lines or a total", () => {
    expect(schema.safeParse(filled({})).success).toBe(false);
    expect(schema.safeParse(filled({ mode: "total", amount_minor: 1 })).success).toBe(true);
    expect(schema.safeParse(filled({ mode: "total", amount_minor: 0 })).success).toBe(false);
  });
  it("requires a method only when something is paid now, and never more than the total", () => {
    const total = filled({ mode: "total", amount_minor: 1000 });
    expect(schema.safeParse({ ...total, paid_now_minor: 1000, method: "" }).success).toBe(false);
    expect(schema.safeParse({ ...total, paid_now_minor: 1001, method: "cash" }).success).toBe(false);
    expect(schema.safeParse({ ...total, paid_now_minor: 1000, method: "cash" }).success).toBe(true);
    expect(schema.safeParse({ ...total, paid_now_minor: null, method: "" }).success).toBe(true);
  });
  it("rejects a due date before the sale date", () => {
    expect(
      schema.safeParse(filled({ mode: "total", amount_minor: 5, due_date: "2026-10-01" })).success,
    ).toBe(false);
  });
  it("builds the cash-sale payload from the form", () => {
    const value = filled({ mode: "total", amount_minor: 2500, paid_now_minor: 2500, method: "upi", note: " hi " });
    expect(entryTotal(value)).toBe(2500);
    expect(salePayload(value)).toEqual({
      entry_date: "2026-10-30",
      due_date: "2026-11-14",
      note: "hi",
      amount_minor: 2500,
      paid_now_minor: 2500,
      method: "upi",
    });
    expect(salePayload({ ...value, paid_now_minor: null })).not.toHaveProperty("method");
  });
  it("needs a customer only when the dialog picks one", () => {
    const value = filled({ mode: "total", amount_minor: 5 });
    expect(saleFormSchema(true).safeParse(value).success).toBe(false);
    expect(saleFormSchema(true).safeParse({ ...value, client_id: "4" }).success).toBe(true);
  });
});

it("keeps fixture cash sale and payment linked", () => {
  expect(cashSale.related_entry_id).toBe(cashSalePaymentId());
});
function cashSalePaymentId() {
  return statementEntries.find((e) => e.reference_no === "R-000002")!.id;
}

describe("account_entry status registry", () => {
  it("labels entry types, settlement states and overdue, and falls back for unknown values", () => {
    expect(statusLabel("account_entry", "sale")).toBe("Sale");
    expect(statusLabel("account_entry", "partly_settled")).toBe("Partly paid");
    expect(statusLabel("account_entry", "settled")).toBe("Paid");
    expect(statusLabel("account_entry", "open")).toBe("Open");
    expect(statusLabel("account_entry", "overdue")).toBe("Overdue");
    expect(statusLabel("account_entry", "void")).toBe("Void");
    expect(statusLabel("account_entry", "mystery")).toBe("Unknown (mystery)");
  });
});
