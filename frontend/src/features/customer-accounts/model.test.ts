import { describe, expect, it } from "vitest";
import { statusLabel } from "../../design-system";
import {
  BACKEND_SUPPORTS_STRUCTURED_DISCOUNTS,
  addDays,
  coverageText,
  creditDaysFor,
  customerName,
  isWalkIn,
  lineAmountMinor,
  lineIsComplete,
  linePayloads,
  linesTotal,
  quantityLabel,
  rangeForPreset,
  serializeLinePayloads,
  settlesText,
  sortAccounts,
  whatsappLink,
  emptyLine,
} from "./model";
import {
  MAX_MONEY_MINOR,
  MAX_QUANTITY_MILLI,
  paymentFormSchema,
  refundFormSchemaFor,
  serializeSalePayload,
} from "./schemas";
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
    ).toBe("Paid S-000001, part of S-000002");
  });
  it("joins several whole bills with 'and'", () => {
    const entry = {
      ...payment,
      settles: [
        {
          entry_id: 1,
          reference_no: "S-000012",
          entry_date: "2026-09-01",
          amount_minor: 10000,
        },
        {
          entry_id: 1,
          reference_no: "S-000013",
          entry_date: "2026-09-01",
          amount_minor: 10000,
        },
        {
          entry_id: 3,
          reference_no: "S-000014",
          entry_date: "2026-09-12",
          amount_minor: 100,
        },
      ],
    } as unknown as AccountEntry;
    expect(settlesText(entry, statementEntries)).toBe(
      "Paid S-000012 and S-000013, part of S-000014",
    );
  });
  it("says nothing for entries that settle nothing and treats an unloaded bill as settled in full", () => {
    expect(settlesText(paidSale as unknown as AccountEntry, [])).toBe("");
    const outside = {
      ...payment,
      settles: [
        {
          entry_id: 999,
          reference_no: "S-000001",
          entry_date: "2026-01-01",
          amount_minor: 5,
        },
      ],
    } as unknown as AccountEntry;
    expect(settlesText(outside, [])).toBe("Paid S-000001");
    expect(
      settlesText(
        { ...outside, settles: [{ ...outside.settles[0]!, amount_minor: 5 }] },
        [{ ...openSale, id: 999 } as unknown as AccountEntry],
      ),
    ).toBe("Partly paid S-000001");
  });
});

describe("amounts", () => {
  it("rounds a line amount half up from thousandths without floating point", () => {
    expect(lineAmountMinor(2000, 3500)).toBe(7000);
    expect(lineAmountMinor(1500, 4666)).toBe(6999);
    expect(lineAmountMinor(333, 1000)).toBe(333);
    expect(lineAmountMinor(1, 500)).toBe(1); // 0.5 rounds up
    expect(lineAmountMinor(null, 500)).toBe(500); // a blank quantity is 1
    expect(lineAmountMinor(2000, null)).toBe(0);
  });
  it("totals lines and builds the payload with decimal quantities and the item link", () => {
    const lines = [
      {
        description: " Rice ",
        quantity_milli: 1500,
        unit_price_minor: 2000,
        item_id: 7,
        picked_name: "Rice",
      },
      {
        description: "Tea",
        quantity_milli: 1000,
        unit_price_minor: 500,
        item_id: null,
        picked_name: "",
      },
    ];
    expect(linesTotal(lines)).toBe(3500);
    expect(linePayloads(lines)).toEqual([
      {
        description: "Rice",
        quantity: 1.5,
        unit_price_minor: 2000,
        item_id: 7,
      },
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
    expect(
      customerName({ name: "Legal", meta_json: { display_name: " Short " } }),
    ).toBe("Short");
    expect(customerName({ name: "Legal", meta_json: {} })).toBe("Legal");
    expect(isWalkIn({ walk_in: true })).toBe(true);
    expect(isWalkIn({ walk_in: "yes" })).toBe(false);
  });
  it("addresses WhatsApp only when the phone has an international prefix", () => {
    expect(whatsappLink("+965 5555 1234", "Hi there")).toBe(
      "https://wa.me/96555551234?text=Hi%20there",
    );
    expect(whatsappLink("5555 1234", "Hi")).toBe("https://wa.me/?text=Hi");
    expect(whatsappLink("+12", "Hi")).toBe("https://wa.me/?text=Hi");
  });
  it("describes line coverage", () => {
    const [covered, partial, open] =
      partlyPaidSale.lines as unknown as Parameters<typeof coverageText>[0][];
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
    expect(
      schema.safeParse(filled({ mode: "total", amount_minor: 1 })).success,
    ).toBe(true);
    expect(
      schema.safeParse(filled({ mode: "total", amount_minor: 0 })).success,
    ).toBe(false);
  });
  it("requires a method only when something is paid now, and never more than the total", () => {
    const total = filled({ mode: "total", amount_minor: 1000 });
    expect(
      schema.safeParse({ ...total, paid_now_minor: 1000, method: "" }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ ...total, paid_now_minor: 1001, method: "cash" })
        .success,
    ).toBe(false);
    expect(
      schema.safeParse({ ...total, paid_now_minor: 1000, method: "cash" })
        .success,
    ).toBe(true);
    expect(
      schema.safeParse({ ...total, paid_now_minor: null, method: "" }).success,
    ).toBe(true);
  });
  it("rejects a due date before the sale date", () => {
    expect(
      schema.safeParse(
        filled({ mode: "total", amount_minor: 5, due_date: "2026-10-01" }),
      ).success,
    ).toBe(false);
  });
  it("builds the cash-sale payload from the form", () => {
    const value = filled({
      mode: "total",
      amount_minor: 2500,
      paid_now_minor: 2500,
      method: "upi",
      note: " hi ",
    });
    expect(entryTotal(value)).toBe(2500);
    expect(salePayload(value)).toEqual({
      entry_date: "2026-10-30",
      due_date: "2026-11-14",
      note: "hi",
      amount_minor: 2500,
      paid_now_minor: 2500,
      method: "upi",
    });
    expect(salePayload({ ...value, paid_now_minor: null })).not.toHaveProperty(
      "method",
    );
  });
  it("capability gate omits monetary discount fields when false and sends raw prices + structured discounts when true", () => {
    expect(BACKEND_SUPPORTS_STRUCTURED_DISCOUNTS).toBe(false);
    const discountedForm = filled({
      mode: "lines",
      outlet: "  Counter 1 ",
      salesperson: " Asha ",
      vehicle: " KA-01 ",
      payment_reference: " UTR-1 ",
      is_interstate: true,
      bill_discount_value: 10,
      bill_discount_is_percent: true,
      paid_now_minor: 8550,
      method: "upi",
      lines: [
        {
          ...emptyLine(),
          description: " Basmati Rice ",
          sku: " RICE-5 ",
          unit: " kg ",
          hsn_code: " 1006 ",
          quantity_milli: 1000,
          unit_price_minor: 10000,
          discount_value: 5,
          discount_is_percent: true,
        },
      ],
    });

    // Flag = false: omits all four monetary discount fields, retains effective discounted unit price, sends non-monetary structured fields
    const currentPayload = salePayload(discountedForm);
    expect(currentPayload).not.toHaveProperty("bill_discount_value");
    expect(currentPayload).not.toHaveProperty("bill_discount_is_percent");
    expect(currentPayload.lines?.[0]).not.toHaveProperty("discount_value");
    expect(currentPayload.lines?.[0]).not.toHaveProperty("discount_is_percent");
    expect(currentPayload).toMatchObject({
      outlet: "Counter 1",
      salesperson: "Asha",
      vehicle: "KA-01",
      payment_reference: "UTR-1",
      is_interstate: true,
      lines: [
        {
          description: "Basmati Rice [HSN 1006]",
          sku: "RICE-5",
          unit: "kg",
          hsn_code: "1006",
          quantity: 1,
          // 10000 - 5% = 9500, then -10% bill = 8550
          unit_price_minor: 8550,
        },
      ],
    });

    // Flag = true: sends raw unit prices and all four structured discount fields without baked-in reductions
    const futurePayload = serializeSalePayload(discountedForm, {
      supportsStructuredDiscounts: true,
    });
    expect(futurePayload).toMatchObject({
      bill_discount_value: 10,
      bill_discount_is_percent: true,
      lines: [
        {
          unit_price_minor: 10000,
          discount_value: 5,
          discount_is_percent: true,
        },
      ],
    });

    // Single-total mode respects both flag states as well
    const totalForm = filled({
      mode: "total",
      amount_minor: 10000,
      bill_discount_value: 5,
      bill_discount_is_percent: true,
    });
    const currentTotal = serializeSalePayload(totalForm, {
      supportsStructuredDiscounts: false,
    });
    expect(currentTotal.amount_minor).toBe(9500);
    expect(currentTotal).not.toHaveProperty("bill_discount_value");
    const futureTotal = serializeSalePayload(totalForm, {
      supportsStructuredDiscounts: true,
    });
    expect(futureTotal.amount_minor).toBe(10000);
    expect(futureTotal).toMatchObject({
      bill_discount_value: 5,
      bill_discount_is_percent: true,
    });

    // Direct line serializer check for 5% line discount
    expect(
      serializeLinePayloads(
        [
          {
            ...emptyLine(),
            description: "Tea",
            quantity_milli: 1000,
            unit_price_minor: 10000,
            discount_value: 5,
            discount_is_percent: true,
          },
        ],
        null,
        0,
        false,
      )[0]?.unit_price_minor,
    ).toBe(9500);
  });
  it("needs a customer only when the dialog picks one", () => {
    const value = filled({ mode: "total", amount_minor: 5 });
    expect(saleFormSchema(true).safeParse(value).success).toBe(false);
    expect(
      saleFormSchema(true).safeParse({ ...value, client_id: "4" }).success,
    ).toBe(true);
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

describe("amounts that do not fit a safe integer", () => {
  it("is null instead of throwing, for one line and for the sum", () => {
    expect(lineAmountMinor(1_000_000, 9e13)).toBeNull();
    expect(
      lineAmountMinor(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
    ).toBeNull();
    expect(lineAmountMinor(1000, Number.NaN)).toBeNull();
    const huge = {
      ...emptyLine(),
      description: "x",
      quantity_milli: 1000,
      unit_price_minor: Number.MAX_SAFE_INTEGER,
    };
    expect(linesTotal([huge])).toBe(Number.MAX_SAFE_INTEGER);
    expect(linesTotal([huge, huge])).toBeNull();
    expect(linesTotal([{ ...huge, quantity_milli: 1_000_000 }])).toBeNull();
    expect(
      entryTotal({
        mode: "lines",
        lines: [{ ...huge, quantity_milli: 1_000_000 }],
        amount_minor: null,
      }),
    ).toBeNull();
  });
  it("a complete line has a description and a price; the quantity may stay blank", () => {
    expect(lineIsComplete(emptyLine())).toBe(false);
    expect(lineIsComplete({ ...emptyLine(), description: "Tea" })).toBe(false);
    expect(
      lineIsComplete({
        ...emptyLine(),
        description: "Tea",
        unit_price_minor: 0,
      }),
    ).toBe(true);
  });
});

describe("sale form limits", () => {
  const valid = (lines: Partial<ReturnType<typeof emptyLine>>[], extra = {}) =>
    saleFormSchema(false).safeParse({
      ...saleDefaults("2026-10-30", "2026-10-30"),
      client_id: "4",
      lines: lines.map((line) => ({ ...emptyLine(), ...line })),
      ...extra,
    });
  const messages = (result: ReturnType<typeof valid>) =>
    result.success
      ? []
      : result.error.issues.map(
          (issue) => `${issue.path.join(".")}: ${issue.message}`,
        );

  it("treats a blank quantity as one: a typed item and price is a complete line", () => {
    expect(valid([{ description: "Tea", unit_price_minor: 500 }]).success).toBe(
      true,
    );
    const payload = salePayload(
      valid([{ description: "Tea", unit_price_minor: 500 }]).data!,
    );
    expect(payload.lines).toEqual([
      { description: "Tea", quantity: 1, unit_price_minor: 500 },
    ]);
  });
  it("still asks for a quantity above zero when one is typed", () => {
    expect(
      messages(
        valid([
          { description: "Tea", quantity_milli: 0, unit_price_minor: 500 },
        ]),
      ),
    ).toEqual(["lines.0.quantity_milli: Enter a quantity greater than zero."]);
  });
  it("bounds the quantity, the price and the line amount with plain messages", () => {
    expect(
      messages(
        valid([
          {
            description: "Tea",
            quantity_milli: MAX_QUANTITY_MILLI + 1,
            unit_price_minor: 5,
          },
        ]),
      ),
    ).toEqual(["lines.0.quantity_milli: That quantity is too large."]);
    expect(
      messages(
        valid([
          {
            description: "Tea",
            quantity_milli: 1000,
            unit_price_minor: MAX_MONEY_MINOR + 1,
          },
        ]),
      ),
    ).toEqual(["lines.0.unit_price_minor: That price is too large."]);
    // Each is within its own limit, but together they are far past a safe amount: a message, not a crash.
    expect(
      messages(
        valid([
          {
            description: "Tea",
            quantity_milli: MAX_QUANTITY_MILLI,
            unit_price_minor: 9e12,
          },
        ]),
      ),
    ).toEqual([
      "lines.0.unit_price_minor: This line comes to too much. Check the quantity and price.",
      "lines: The total is too large. Check the amounts.",
    ]);
    // A line over the money limit but still a safe integer: the line message only.
    expect(
      messages(
        valid([
          {
            description: "Tea",
            quantity_milli: 1_000_000,
            unit_price_minor: 9e12,
          },
        ]),
      ),
    ).toEqual([
      "lines.0.unit_price_minor: This line comes to too much. Check the quantity and price.",
    ]);
  });
  it("bounds the plain total, the paid amount and the single-amount dialogs", () => {
    expect(
      messages(valid([], { mode: "total", amount_minor: MAX_MONEY_MINOR + 1 })),
    ).toEqual(["amount_minor: That amount is too large."]);
    expect(
      paymentFormSchema.safeParse({
        entry_date: "2026-10-30",
        amount_minor: MAX_MONEY_MINOR + 1,
        method: "cash",
        note: "",
      }).success,
    ).toBe(false);
  });
});

describe("refund cap", () => {
  const form = (amount: number) => ({
    entry_date: "2026-10-30",
    amount_minor: amount,
    method: "cash",
    note: "",
  });
  const cap = {
    maxMinor: 5000,
    message: "A refund cannot be more than the credit.",
  };
  it("stops a refund above the credit with the given words, and lets one up to it through", () => {
    const schema = refundFormSchemaFor(cap);
    expect(schema.safeParse(form(5000)).success).toBe(true);
    const over = schema.safeParse(form(5001));
    expect(over.success).toBe(false);
    expect(over.error?.issues[0]).toMatchObject({
      path: ["amount_minor"],
      message: cap.message,
    });
    expect(refundFormSchemaFor(null).safeParse(form(999999)).success).toBe(
      true,
    );
  });
});

describe("statement date presets", () => {
  it("opens the range on the right unless a past month ends it, so the totals stay current", () => {
    expect(rangeForPreset("this_month", "2026-10-30")).toEqual({
      from: "2026-10-01",
      to: "",
    });
    expect(rangeForPreset("last_month", "2026-10-30")).toEqual({
      from: "2026-09-01",
      to: "2026-09-30",
    });
    expect(rangeForPreset("last_month", "2026-01-15")).toEqual({
      from: "2025-12-01",
      to: "2025-12-31",
    });
    expect(rangeForPreset("last_month", "2024-03-10")).toEqual({
      from: "2024-02-01",
      to: "2024-02-29",
    });
    expect(rangeForPreset("last_90_days", "2026-10-30")).toEqual({
      from: "2026-08-01",
      to: "",
    });
    expect(rangeForPreset("all_time", "2026-10-30")).toEqual({
      from: "",
      to: "",
    });
  });
});

describe("sortAccounts", () => {
  const row = (
    id: number,
    name: string,
    balance: number,
    overdue: number,
    last: string | null,
  ) => ({
    client_id: id,
    name,
    balance_minor: balance,
    overdue_minor: overdue,
    last_payment_date: last,
  });
  const rows = [
    row(1, "Bravo", 500, 0, "2026-09-01"),
    row(2, "alpha", 900, 300, null),
    row(3, "Charlie", 500, 100, "2026-10-01"),
  ];
  const ids = (sorted: typeof rows) => sorted.map((r) => r.client_id);
  it("sorts by name, balance owed, overdue and last payment, both ways, with a stable tie-break", () => {
    expect(ids(sortAccounts(rows, { id: "name", desc: false }))).toEqual([
      2, 1, 3,
    ]);
    expect(ids(sortAccounts(rows, { id: "name", desc: true }))).toEqual([
      3, 1, 2,
    ]);
    expect(ids(sortAccounts(rows, { id: "balance", desc: false }))).toEqual([
      1, 3, 2,
    ]);
    expect(ids(sortAccounts(rows, { id: "balance", desc: true }))).toEqual([
      2, 1, 3,
    ]);
    expect(ids(sortAccounts(rows, { id: "overdue", desc: true }))).toEqual([
      2, 3, 1,
    ]);
  });
  it("puts a customer who never paid last in either direction", () => {
    expect(
      ids(sortAccounts(rows, { id: "last_payment", desc: false })),
    ).toEqual([1, 3, 2]);
    expect(ids(sortAccounts(rows, { id: "last_payment", desc: true }))).toEqual(
      [3, 1, 2],
    );
  });
  it("does not change the rows it was given", () => {
    const copy = [...rows];
    sortAccounts(rows, { id: "name", desc: true });
    expect(rows).toEqual(copy);
  });
});
