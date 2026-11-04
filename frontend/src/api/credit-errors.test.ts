import { describe, expect, it } from "vitest";
import { ApiError } from "./errors";
import { creditCheckSchema, creditTermsSchema } from "./accounts";

const shown = (detail: string, status = 409) =>
  ApiError.from(status, { detail }).message;

describe("credit limit and bill number messages", () => {
  it("shows the refusal of a sale over the limit and the settings messages exactly", () => {
    for (const [detail, status] of [
      ["This sale would take the customer over their credit limit", 409],
      ["The credit limit policy must be off, warn or block", 422],
      ["The walk-in customer has no credit terms", 422],
      ["A bill number prefix must be 1 to 10 characters", 422],
      ["A bill number prefix can only use letters, numbers, - and /", 422],
      ["A bill number prefix must end with a letter, - or /", 422],
      ["The sales, receipt and return prefixes must all be different", 422],
      ["RF-, OB- and AD- are reserved for refunds, opening balances and adjustments", 422],
    ] as const)
      expect(shown(detail, status)).toBe(detail);
  });

  it("does not widen the whitelist into free text", () => {
    const fallback = ApiError.from(409, {}).message;
    expect(shown("This sale would take Anita over their credit limit")).toBe(fallback);
    expect(shown("This sale would take the customer over their credit limit; DROP")).toBe(fallback);
  });
});

describe("credit responses", () => {
  it("parses the credit check, with a missing limit read as null", () => {
    expect(
      creditCheckSchema.parse({
        limit_minor: null, balance_minor: 5, balance_after_minor: 15, over_by_minor: 0, policy: "warn", allowed: true,
      }),
    ).toMatchObject({ limit_minor: null, over_by_minor: 0, allowed: true });
    expect(
      creditCheckSchema.parse({
        limit_minor: 100, balance_minor: 90, balance_after_minor: 130, over_by_minor: 30, policy: "block", allowed: false,
      }).allowed,
    ).toBe(false);
    expect(() => creditCheckSchema.parse({ limit_minor: 1, balance_minor: 0, balance_after_minor: 0, over_by_minor: 0, policy: "strict", allowed: true })).toThrow();
  });

  it("parses the terms the server returns, cleared terms included", () => {
    expect(
      creditTermsSchema.parse({
        client_id: 4, credit_days: null, credit_limit_minor: null, credit_used_minor: 0, credit_available_minor: null, over_limit: false,
      }),
    ).toEqual({
      client_id: 4, credit_days: null, credit_limit_minor: null, credit_used_minor: 0, credit_available_minor: null, over_limit: false,
    });
  });
});
