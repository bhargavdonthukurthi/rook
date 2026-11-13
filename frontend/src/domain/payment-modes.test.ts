import { describe, it, expect } from "vitest";
import {
  DEFAULT_PAYMENT_CONFIG,
  parsePaymentConfig,
  writePaymentConfig,
} from "./payment-modes";

describe("payment-modes domain", () => {
  it("defaults to cash, upi, and credit enabled with cash as default method", () => {
    const config = parsePaymentConfig(null);
    expect(config).toEqual(DEFAULT_PAYMENT_CONFIG);
    expect(config.cash).toBe(true);
    expect(config.upi).toBe(true);
    expect(config.credit).toBe(true);
    expect(config.card).toBe(false);
    expect(config.default_method).toBe("cash");
  });

  it("parses stored payment config correctly", () => {
    const meta = {
      payment_modes: {
        cash: true,
        upi: true,
        card: true,
        bank: true,
        credit: false,
        default_method: "upi",
        upi_id: "store@okhdfcbank",
      },
    };
    const config = parsePaymentConfig(meta);
    expect(config.card).toBe(true);
    expect(config.bank).toBe(true);
    expect(config.credit).toBe(false);
    expect(config.default_method).toBe("upi");
    expect(config.upi_id).toBe("store@okhdfcbank");
  });

  it("writes patch updates without losing existing metadata", () => {
    const meta = { some_other_key: 123 };
    const updated = writePaymentConfig(meta, { card: true, default_method: "card" });
    expect((updated as Record<string, unknown>).some_other_key).toBe(123);
    const parsed = parsePaymentConfig(updated);
    expect(parsed.card).toBe(true);
    expect(parsed.default_method).toBe("card");
    expect(parsed.cash).toBe(true); // preserved
  });
});
