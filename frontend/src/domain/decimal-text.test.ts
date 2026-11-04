import { describe, expect, test } from "vitest";
import { normalizeNumberText, parseMoneyInput } from "./decimal-text";
import { parseQuantityInput } from "./quantity";

type Case = [text: string, expected: number | null | "ambiguous" | "rejected"];

function moneyOutcome(text: string, exponent: number, negative = false) {
  const result = parseMoneyInput(text, exponent, negative);
  if (!result.ok) return "rejected";
  return "ambiguous" in result ? "ambiguous" : result.minor;
}
function quantityOutcome(text: string, negative = false) {
  const result = parseQuantityInput(text, negative);
  if (!result.ok) return "rejected";
  return "ambiguous" in result ? "ambiguous" : result.milli;
}

describe("normalizeNumberText", () => {
  test.each([
    ["١٢٣", "123"],
    ["۱۲۳", "123"],
    ["١٢٫٥٠", "12.50"],
    ["١٬٢٣٤", "1,234"],
    ["1 234", "1234"],
    ["1 234", "1234"],
    ["−5", "-5"],
    ["12.5", "12.5"],
  ])("%s becomes %s", (raw, expected) =>
    expect(normalizeNumberText(raw)).toBe(expected),
  );
});

describe("money text with two decimals (INR, USD)", () => {
  const table: Case[] = [
    ["", null],
    [".", null],
    [",", null],
    ["12", 1200],
    ["12.5", 1250],
    ["12.50", 1250],
    ["0.29", 29],
    [".5", 50],
    ["12.", 1200],
    // A decimal comma: one comma, one or two digits after it, no dot.
    ["12,50", 1250],
    ["12,5", 1250],
    ["1,5", 150],
    ["1,05", 105],
    ["1234,5", 123450],
    [",5", 50],
    // A comma group of exactly three digits is a thousands separator.
    ["1,234", 123400],
    ["12,345", 1234500],
    ["123,456", 12345600],
    ["1,234,567", 123456700],
    ["1,234.50", 123450],
    ["1,234,567.89", 123456789],
    // Indian grouping.
    ["12,34,567", 123456700],
    ["1,00,000", 10000000],
    ["12,34,567.25", 123456725],
    // A trailing comma or a short last group is a number still being typed.
    ["12,", 1200],
    ["1,234,", 123400],
    ["1,234,5", "ambiguous"],
    ["12,34,5", "ambiguous"],
    // Not understood.
    ["1,2345", "rejected"],
    ["1,23,4", "ambiguous"],
    ["1,2,345", "rejected"],
    ["1,234.5,6", "ambiguous"],
    ["1.234,50", "ambiguous"],
    ["1.2.3", "rejected"],
    ["12.345", "rejected"],
    ["abc", "rejected"],
    ["12a", "rejected"],
    ["-5", "rejected"],
    ["1e5", "rejected"],
    // Other scripts.
    ["١٢٫٥٠", 1250],
    ["۱۲,۵۰", 1250],
    ["١٬٢٣٤", 123400],
    // Too large for a safe integer.
    ["90071992547409.92", "rejected"],
    ["9".repeat(20), "rejected"],
  ];
  test.each(table)("%s", (text, expected) =>
    expect(moneyOutcome(text, 2)).toBe(expected),
  );
  test("a negative amount is read only when allowed", () => {
    expect(moneyOutcome("-5.5", 2, true)).toBe(-550);
    expect(moneyOutcome("-12,50", 2, true)).toBe(-1250);
    expect(moneyOutcome("-", 2, true)).toBe(null);
    expect(moneyOutcome("-0", 2, true)).toBe(0);
  });
});

describe("money text with three decimals (KWD)", () => {
  const table: Case[] = [
    ["1.005", 1005],
    ["12,5", 12500],
    ["12,50", 12500],
    ["1,234.500", 1234500],
    // Three digits after a lone comma could be thousands or decimals: nothing is guessed.
    ["12,500", "ambiguous"],
    ["1,234", "ambiguous"],
    ["1,234,567", 1234567000],
    ["1.2345", "rejected"],
  ];
  test.each(table)("%s", (text, expected) =>
    expect(moneyOutcome(text, 3)).toBe(expected),
  );
});

describe("money text without decimals (JPY)", () => {
  const table: Case[] = [
    ["1500", 1500],
    ["1,500", 1500],
    ["12,345,678", 12345678],
    ["1,5", "ambiguous"],
    ["1.5", "rejected"],
    ["1.", "rejected"],
  ];
  test.each(table)("%s", (text, expected) =>
    expect(moneyOutcome(text, 0)).toBe(expected),
  );
});

describe("quantity text (three decimals)", () => {
  const table: Case[] = [
    ["", null],
    ["2", 2000],
    ["1.5", 1500],
    ["0.001", 1],
    ["3.", 3000],
    [".5", 500],
    ["1,5", 1500],
    ["1,25", 1250],
    ["2,5", 2500],
    ["1234,567", 1234567],
    [",25", 250],
    // The same three digits after one comma: thousands or decimals, so the person is asked.
    ["1,500", "ambiguous"],
    ["12,345", "ambiguous"],
    ["1,500,000", 1500000000],
    ["1,250.125", 1250125],
    ["12,34,567", 1234567000],
    ["1.2345", "rejected"],
    ["1,2345", "rejected"],
    ["abc", "rejected"],
    ["-1", "rejected"],
    ["٢٫٥", 2500],
    ["۲,۵", 2500],
    ["9".repeat(20), "rejected"],
  ];
  test.each(table)("%s", (text, expected) =>
    expect(quantityOutcome(text)).toBe(expected),
  );
  test("a negative quantity is read only when allowed", () => {
    expect(quantityOutcome("-1,5", true)).toBe(-1500);
    expect(quantityOutcome("-1.5", true)).toBe(-1500);
  });
});

describe("the reason given for a rejected or ambiguous text", () => {
  test("names what is wrong in plain words", () => {
    expect(parseMoneyInput("12.345", 2, false)).toEqual({
      ok: false,
      hint: "At most 2 decimals can be typed here.",
    });
    expect(parseMoneyInput("abc", 2, false)).toEqual({
      ok: false,
      hint: "Only digits, a comma and a decimal point can be typed here.",
    });
    expect(parseMoneyInput("-1", 2, false)).toEqual({
      ok: false,
      hint: "A negative number cannot be entered here.",
    });
    expect(parseMoneyInput("1.2.3", 2, false)).toEqual({
      ok: false,
      hint: "Use only one decimal point.",
    });
    expect(parseMoneyInput("9".repeat(20), 2, false)).toEqual({
      ok: false,
      hint: "That amount is too large.",
    });
    expect(parseQuantityInput("1.2345")).toEqual({
      ok: false,
      hint: "At most 3 decimals can be typed here.",
    });
  });
  test("an ambiguous text says both readings and keeps no value", () => {
    const result = parseQuantityInput("1,500");
    expect(result).toMatchObject({ ok: true, milli: null, ambiguous: true });
    expect(result.hint).toBe(
      "1,500 could be 1.5 or 1500. Type 1.5 or 1500 without the comma.",
    );
    expect(parseMoneyInput("12,500", 3, false).hint).toBe(
      "12,500 could be 12.5 or 12500. Type 12.5 or 12500 without the comma.",
    );
  });
});
