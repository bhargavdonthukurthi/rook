import { describe, expect, it } from "vitest";
import { ApiError } from "./errors";

const shown = (detail: string, status = 409) =>
  ApiError.from(status, { detail }).message;

describe("retail business-rule messages", () => {
  it("shows the fixed messages the retail routes return", () => {
    expect(shown("SKU or barcode is already used by another item")).toBe(
      "SKU or barcode is already used by another item",
    );
    expect(
      shown("This item has stock movements and cannot be deleted; archive it instead"),
    ).toContain("archive it instead");
    expect(shown("This entry is already void")).toBe("This entry is already void");
  });

  it("shows messages that carry one value (a SKU, a reference, a quantity)", () => {
    expect(shown("SKU 'ABC-1' is already used by another item")).toBe(
      "SKU 'ABC-1' is already used by another item",
    );
    expect(shown("Barcode '8901234' is already used by another item")).toBe(
      "Barcode '8901234' is already used by another item",
    );
    expect(shown("Reference number S-000012 is already in use")).toContain("S-000012");
    expect(shown("Cannot release 6000: only 4000 is still held")).toBe(
      "Cannot release 6000: only 4000 is still held",
    );
  });

  it("shows the other business-rule messages the retail routes can return", () => {
    for (const detail of [
      "A line amount is too large",
      "The total amount is too large",
      "The amount must be greater than 0",
      "due_date cannot be before entry_date",
      "from cannot be after to",
      "Nothing to update",
      "Quantity must be a number",
      "from must be a date in YYYY-MM-DD format",
      "date_to must be a date in YYYY-MM-DD format",
    ])
      expect(shown(detail, 422)).toBe(detail);
    expect(shown("Quantity of a stock-tracked item can have at most 3 decimal places", 422)).toContain("3 decimal");
  });

  it("does not widen the date message into free text", () => {
    const fallback = ApiError.from(422, {}).message;
    expect(shown("from must be a date in YYYY-MM-DD format; DROP TABLE", 422)).toBe(fallback);
    expect(shown("cost must be a date in YYYY-MM-DD format", 422)).toBe(fallback);
  });

  it("still hides anything else, including look-alikes with extra text", () => {
    const fallback = ApiError.from(409, {}).message;
    expect(shown("SKU 'x' is already used by another item; DROP TABLE")).toBe(fallback);
    expect(shown("Cannot release many: only some is still held")).toBe(fallback);
    expect(shown("Traceback (most recent call last): boom", 500)).not.toContain("Traceback");
  });
});

describe("hardening, cashier, timezone and tax messages", () => {
  it("shows the role, delete and currency rules exactly as the server words them", () => {
    for (const [detail, status] of [
      ["Only an owner or admin can refund money with a return", 403],
      ["Only an owner or admin can record a return without lines while stock is tracked", 403],
      ["Only an owner or admin can record a stock adjustment", 403],
      ["This customer has account entries (sales, payments, returns or an opening balance) and cannot be deleted", 409],
      ["This customer has goods in the goods ledger and cannot be deleted", 409],
      ["The walk-in customer is a system customer and cannot be deleted", 409],
      ["The currency cannot be changed once the organization has customer account entries or price-book items", 409],
      ["This item is used on sales or invoices and cannot be deleted; archive it instead", 409],
      ["This entry is already void", 409],
    ] as const)
      expect(shown(detail, status)).toBe(detail);
  });

  it("shows the cashier, timezone and tax messages", () => {
    for (const [detail, status] of [
      ["Your organization role cannot perform this action", 403],
      ["A cashier can only record entries dated today", 403],
      ["A cashier can only record a return by lines; ask an owner or admin to record it by amount", 403],
      ["Unknown timezone; use an IANA name such as Asia/Kolkata or America/New_York", 422],
      ["The tax rate must be between 0 and 100", 422],
      ["The tax label must be at most 20 characters", 422],
    ] as const)
      expect(shown(detail, status)).toBe(detail);
  });

  it("shows the module-not-subscribed message but not a look-alike", () => {
    expect(shown("Your organization is not subscribed to the 'price_book' module", 403)).toBe(
      "Your organization is not subscribed to the 'price_book' module",
    );
    const fallback = ApiError.from(403, {}).message;
    expect(shown("Your organization is not subscribed to the 'x; DROP' module", 403)).toBe(fallback);
  });

  it("shows the stock sign rule, as a string and as the validation-list entry FastAPI sends", () => {
    const text = "a purchase must add stock (a positive quantity); use an adjustment to take stock out";
    expect(shown(text, 422)).toBe(text);
    expect(shown(text.replace("purchase", "return"), 422)).toContain("a return must add stock");
    expect(
      shown(text.replace("a purchase", "an opening"), 422),
    ).toContain("an opening must add stock");
    const listed = ApiError.from(422, {
      detail: [{ type: "value_error", loc: ["body"], msg: `Value error, ${text}`, input: {} }],
    });
    expect(listed.message).toBe(text);
    const fallback = ApiError.from(422, {}).message;
    expect(shown("a sale must add stock (a positive quantity); use an adjustment to take stock out", 422)).toBe(fallback);
    expect(
      ApiError.from(422, {
        detail: [{ type: "value_error", loc: ["body"], msg: `Value error, ${text}; DROP`, input: {} }],
      }).message,
    ).toBe(fallback);
  });
});


describe("quantity, linked-entry, module-dependency and credit-terms messages", () => {
  it("shows the exact strings the backend sends", () => {
    for (const [text, status] of [
      ["Quantity must be a finite number", 422],
      ["Quantity is out of range", 422],
      ["related_entry_id belongs to another customer", 422],
      ["These credit terms were just changed; reload and try again", 409],
      [
        "A sale or payment for this day was just recorded or voided; review the totals and close the day again",
        409,
      ],
    ] as const)
      expect(shown(text, status)).toBe(text);
    const fallback = ApiError.from(422, {}).message;
    expect(shown("Quantity is out of range; see trace", 422)).toBe(fallback);
  });

  it("shows the module dependency message with its sorted list, but not a look-alike", () => {
    const one = "Module 'inventory' requires: ['price_book']";
    const two = "Module 'sales' requires: ['clients', 'customer_accounts']";
    expect(shown(one, 422)).toBe(one);
    expect(shown(two, 422)).toBe(two);
    const fallback = ApiError.from(422, {}).message;
    expect(shown("Module 'inventory' requires: []", 422)).toBe(fallback);
    expect(shown("Module 'x; DROP' requires: ['price_book']", 422)).toBe(fallback);
    expect(shown("Module 'inventory' requires: ['price_book'] and more", 422)).toBe(fallback);
  });
});

describe("export messages", () => {
  it("shows the 100,000-row limit of a CSV export as the server words it", () => {
    const text =
      "This export has more than 100,000 rows; narrow the filters and try again";
    expect(shown(text, 422)).toBe(text);
    expect(shown(`${text} (internal)`, 422)).toBe(ApiError.from(422, {}).message);
  });
});
