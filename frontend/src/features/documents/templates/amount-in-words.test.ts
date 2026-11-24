import { describe, expect, it } from "vitest";
import { amountInWords } from "./amount-in-words";

describe("amountInWords: Western grouping (AED, 2 decimals)", () => {
  const table: [number | bigint, string][] = [
    [0, "UAE Dirhams Zero Only"],
    [100, "UAE Dirhams One Only"],
    [2100, "UAE Dirhams Twenty One Only"],
    [10000, "UAE Dirhams One Hundred Only"],
    [10100, "UAE Dirhams One Hundred and One Only"],
    [100000, "UAE Dirhams One Thousand Only"],
    [100100, "UAE Dirhams One Thousand and One Only"],
    [125000, "UAE Dirhams One Thousand Two Hundred and Fifty Only"],
    [1234500, "UAE Dirhams Twelve Thousand Three Hundred and Forty Five Only"],
    [10000000, "UAE Dirhams One Hundred Thousand Only"],
    [100000000, "UAE Dirhams One Million Only"],
    [100005000, "UAE Dirhams One Million and Fifty Only"],
    [100100000, "UAE Dirhams One Million One Thousand Only"],
    [110000000, "UAE Dirhams One Million One Hundred Thousand Only"],
    [123456789000, "UAE Dirhams One Billion Two Hundred and Thirty Four Million Five Hundred and Sixty Seven Thousand Eight Hundred and Ninety Only"],
    // fils
    [1, "One Fils Only"],
    [50, "Fifty Fils Only"],
    [105, "UAE Dirhams One and Five Fils Only"],
    [125025, "UAE Dirhams One Thousand Two Hundred and Fifty and Twenty Five Fils Only"],
    [99, "Ninety Nine Fils Only"],
    [1999, "UAE Dirhams Nineteen and Ninety Nine Fils Only"],
  ];
  it.each(table)("%s", (minor, words) => {
    expect(amountInWords(minor, "AED")).toBe(words);
  });
});

describe("amountInWords: Indian grouping (INR)", () => {
  const table: [number | bigint, string][] = [
    [0, "Indian Rupees Zero Only"],
    [100, "Indian Rupees One Only"],
    [10000, "Indian Rupees One Hundred Only"],
    [100000, "Indian Rupees One Thousand Only"],
    [1234500, "Indian Rupees Twelve Thousand Three Hundred and Forty Five Only"],
    [10000000, "Indian Rupees One Lakh Only"],
    [10000500, "Indian Rupees One Lakh and Five Only"],
    [12345678, "Indian Rupees One Lakh Twenty Three Thousand Four Hundred and Fifty Six and Seventy Eight Paise Only"],
    [100000000, "Indian Rupees Ten Lakh Only"],
    [1000000000, "Indian Rupees One Crore Only"],
    [100000000000, "Indian Rupees One Hundred Crore Only"],
    [10000000000000, "Indian Rupees Ten Thousand Crore Only"],
    [100000000000000, "Indian Rupees One Lakh Crore Only"],
    [25, "Twenty Five Paise Only"],
    [100001, "Indian Rupees One Thousand and One Paise Only"],
  ];
  it.each(table)("%s", (minor, words) => {
    expect(amountInWords(minor, "INR")).toBe(words);
  });
  it("is exactly what the Western rules give for the same figure outside INR", () => {
    expect(amountInWords(10000000, "USD")).toBe("US Dollars One Hundred Thousand Only");
    expect(amountInWords(10000000, "INR")).toBe("Indian Rupees One Lakh Only");
  });
});

describe("amountInWords: other currencies and decimals", () => {
  it("spells the common currencies' unit names", () => {
    expect(amountInWords(12345, "USD")).toBe("US Dollars One Hundred and Twenty Three and Forty Five Cents Only");
    expect(amountInWords(100, "EUR")).toBe("Euros One Only");
    expect(amountInWords(1050, "GBP")).toBe("British Pounds Ten and Fifty Pence Only");
    expect(amountInWords(100, "SAR")).toBe("Saudi Riyals One Only");
    expect(amountInWords(7, "SAR")).toBe("Seven Halalas Only");
    expect(amountInWords(100, "QAR")).toBe("Qatari Riyals One Only");
  });
  it("uses three decimals for KWD, BHD and OMR", () => {
    expect(amountInWords(1250, "KWD")).toBe("Kuwaiti Dinars One and Two Hundred and Fifty Fils Only");
    expect(amountInWords(5, "KWD")).toBe("Five Fils Only");
    expect(amountInWords(1000, "BHD")).toBe("Bahraini Dinars One Only");
    expect(amountInWords(12345, "OMR")).toBe("Omani Rials Twelve and Three Hundred and Forty Five Baisa Only");
  });
  it("honours the exponent the totals are printed with", () => {
    // JOD is not in the app's exponent table (2 places); the caller's exponent decides, so words match the digits.
    expect(amountInWords(1250, "JOD", 3)).toBe("Jordanian Dinars One and Two Hundred and Fifty Fils Only");
    expect(amountInWords(1250, "JOD", 2)).toBe("Jordanian Dinars Twelve and Fifty Fils Only");
  });
  it("has no minor part for zero-decimal currencies", () => {
    expect(amountInWords(1500, "JPY")).toBe("Japanese Yen One Thousand Five Hundred Only");
    expect(amountInWords(0, "KRW")).toBe("South Korean Won Zero Only");
  });
  it("uses the ISO code and a fraction for a currency it does not know", () => {
    expect(amountInWords(125025, "XTS")).toBe("XTS One Thousand Two Hundred and Fifty and 25/100 Only");
    expect(amountInWords(7, "XTS")).toBe("XTS Zero and 07/100 Only");
    expect(amountInWords(100, "xts")).toBe("XTS One Only");
    expect(amountInWords(1234, "XTS", 3)).toBe("XTS One and 234/1000 Only");
  });
  it("accepts a currency symbol the app normalizes", () => {
    expect(amountInWords(100, "₹")).toBe("Indian Rupees One Only");
  });
});

describe("amountInWords: large values", () => {
  it("spells up to 999 trillion", () => {
    expect(amountInWords(999_999_999_999_999n * 100n, "USD")).toBe(
      "US Dollars Nine Hundred and Ninety Nine Trillion Nine Hundred and Ninety Nine Billion Nine Hundred and Ninety Nine Million Nine Hundred and Ninety Nine Thousand Nine Hundred and Ninety Nine Only",
    );
    expect(amountInWords(999_000_000_000_000n * 100n, "USD")).toBe("US Dollars Nine Hundred and Ninety Nine Trillion Only");
    expect(amountInWords(2_000_000_000_000 * 100, "USD")).toBe("US Dollars Two Trillion Only");
  });
  it("keeps full precision for a bigint total", () => {
    expect(amountInWords(12345678901234567n, "AED")).toBe(
      "UAE Dirhams One Hundred and Twenty Three Trillion Four Hundred and Fifty Six Billion Seven Hundred and Eighty Nine Million Twelve Thousand Three Hundred and Forty Five and Sixty Seven Fils Only",
    );
  });
  it("prints nothing from 1,000 trillion up", () => {
    expect(amountInWords(1_000_000_000_000_000n * 100n, "USD")).toBe("");
    expect(amountInWords(1_000_000_000_000_000n, "JPY")).toBe("");
    expect(amountInWords(9_007_199_254_740_991, "JPY")).toBe("");
  });
});

describe("amountInWords: refusals print nothing", () => {
  it.each([
    ["a negative amount", -100, "AED"],
    ["a fraction of a minor unit", 12.5, "AED"],
    ["NaN", Number.NaN, "AED"],
    ["Infinity", Number.POSITIVE_INFINITY, "AED"],
    ["an unsafe integer", 2 ** 60, "AED"],
    ["a missing currency", 100, ""],
    ["a malformed currency", 100, "DIRHAM"],
  ] as const)("%s", (_name, minor, currency) => {
    expect(amountInWords(minor, currency)).toBe("");
  });
  it("refuses a negative bigint and a silly exponent", () => {
    expect(amountInWords(-1n, "AED")).toBe("");
    expect(amountInWords(100, "AED", 9)).toBe("");
    expect(amountInWords(100, "AED", -1)).toBe("");
  });
});
