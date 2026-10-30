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
