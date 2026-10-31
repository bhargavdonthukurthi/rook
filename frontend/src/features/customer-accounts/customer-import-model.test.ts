import { describe, expect, test } from "vitest";
import {
  buildCustomerRows,
  chunkRows,
  customerTemplateCsv,
  matchCustomerColumns,
  mergeCustomerReports,
  parseBalance,
  parseCreditDays,
  parseFileDate,
  plainServerError,
  plainServerNote,
  type CustomerColumnMapping,
} from "./customer-import-model";
import type { CustomerImportReport } from "../../api/customer-import";

const full = (
  overrides: Partial<CustomerColumnMapping> = {},
): CustomerColumnMapping => ({
  name: 0,
  phone: null,
  email: null,
  address: null,
  balance: null,
  date: null,
  due_date: null,
  credit_days: null,
  credit_limit: null,
  ...overrides,
});

describe("matchCustomerColumns", () => {
  test("matches common headings regardless of case and punctuation", () => {
    expect(
      matchCustomerColumns([
        "Customer Name",
        "Mobile No.",
        "E-mail",
        "Address",
        "Outstanding",
        "As of",
        "Due on",
        "Notes",
      ]),
    ).toEqual({
      name: 0,
      phone: 1,
      email: 2,
      address: 3,
      balance: 4,
      date: 5,
      due_date: 6,
      credit_days: null,
      credit_limit: null,
    });
  });

  test("matches credit days and the credit limit by their common headings", () => {
    for (const heading of [
      "Credit days",
      "Credit Period",
      "Terms",
      "Payment terms",
    ])
      expect(matchCustomerColumns(["Name", heading]).credit_days).toBe(1);
    for (const heading of ["Credit limit", "Limit"])
      expect(matchCustomerColumns(["Name", heading]).credit_limit).toBe(1);
    const both = matchCustomerColumns([
      "Name",
      "Credit limit",
      "Credit days",
      "Due date",
    ]);
    expect([both.credit_limit, both.credit_days, both.due_date]).toEqual([
      1, 2, 3,
    ]);
  });

  test("tells the due date apart from the balance date and uses a column once", () => {
    const mapping = matchCustomerColumns([
      "Name",
      "Date",
      "Due date",
      "Balance",
    ]);
    expect([mapping.date, mapping.due_date, mapping.balance]).toEqual([
      1, 2, 3,
    ]);
    const unknown = matchCustomerColumns(["Foo", "Bar"]);
    expect(Object.values(unknown).every((value) => value === null)).toBe(true);
  });

  test("the downloadable template's headings are all matched", () => {
    const headings = customerTemplateCsv.split("\r\n")[0]!.split(",");
    const mapping = matchCustomerColumns(headings);
    expect(Object.values(mapping)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });
});

describe("parseBalance", () => {
  test("reads amounts exactly, with grouping commas and a currency symbol or code", () => {
    expect(parseBalance("1,234.50", 2)).toEqual({ minor: 123450 });
    expect(parseBalance("12,34,567", 2)).toEqual({ minor: 123456700 });
    expect(parseBalance("₹ 99", 2)).toEqual({ minor: 9900 });
    expect(parseBalance("Rs. 0.10", 2)).toEqual({ minor: 10 });
    expect(parseBalance("12.500", 3)).toEqual({ minor: 12500 });
    expect(parseBalance("1250", 0)).toEqual({ minor: 1250 });
  });

  test("never guesses: too many decimals, negatives, ambiguous commas and nonsense are refused", () => {
    expect("error" in parseBalance("1.005", 2)).toBe(true);
    expect("error" in parseBalance("10.5", 0)).toBe(true);
    expect(parseBalance("-5", 2)).toEqual({
      error: "A balance cannot be negative",
    });
    expect("error" in parseBalance("abc", 2)).toBe(true);
    expect("error" in parseBalance("1,5,00,0", 2)).toBe(true);
    expect("error" in parseBalance("99999999999999999999", 2)).toBe(true);
  });
});

describe("parseFileDate", () => {
  test("accepts YYYY-MM-DD (a time after it is ignored)", () => {
    expect(parseFileDate("2026-03-31")).toEqual({ date: "2026-03-31" });
    expect(parseFileDate("2026-3-1")).toEqual({ date: "2026-03-01" });
    expect(parseFileDate("2026-03-31 00:00:00")).toEqual({
      date: "2026-03-31",
    });
  });

  test("accepts day/month/year forms only when they cannot be mixed up", () => {
    expect(parseFileDate("31/03/2026")).toEqual({ date: "2026-03-31" });
    expect(parseFileDate("03/31/2026")).toEqual({ date: "2026-03-31" });
    expect(parseFileDate("05.05.2026")).toEqual({ date: "2026-05-05" });
    expect("error" in parseFileDate("03/04/2026")).toBe(true);
  });

  test("rejects impossible dates and other text", () => {
    for (const text of [
      "2026-02-31",
      "31/02/2026",
      "yesterday",
      "2026/03/31",
      "1/1/26",
    ])
      expect(parseFileDate(text)).toEqual({
        error: "Write the date as YYYY-MM-DD, for example 2026-03-31",
      });
  });
});

describe("buildCustomerRows", () => {
  const mapping = full({
    phone: 1,
    email: 2,
    address: 3,
    balance: 4,
    date: 5,
    due_date: 6,
  });

  test("sends only what is filled in, with the balance as exact minor units", () => {
    const rows = buildCustomerRows(
      [
        [
          "Ravi",
          "98765 43210",
          "r@example.com",
          "Lane 4",
          "1,250.50",
          "2026-03-31",
          "2026-04-30",
        ],
        ["Meena", "", "", "", "0", "", ""],
        ["Sita", "", "", "", "", "", ""],
      ],
      mapping,
      "USD",
    );
    expect(rows.map((r) => r.payload)).toEqual([
      {
        name: "Ravi",
        phone: "98765 43210",
        email: "r@example.com",
        address: "Lane 4",
        opening_balance_minor: 125050,
        opening_date: "2026-03-31",
        due_date: "2026-04-30",
      },
      { name: "Meena" },
      { name: "Sita" },
    ]);
    expect(rows.map((r) => r.balanceMinor)).toEqual([125050, 0, null]);
    expect(rows.map((r) => r.rowNumber)).toEqual([2, 3, 4]);
  });

  test("uses the currency's decimals (KWD has three)", () => {
    const [row] = buildCustomerRows(
      [["Ali", "", "", "", "2.5"]],
      mapping,
      "KWD",
    );
    expect(row?.payload?.opening_balance_minor).toBe(2500);
  });

  test("blank rows are skipped and problems carry the spreadsheet row number in plain words", () => {
    const rows = buildCustomerRows(
      [
        ["Good"],
        ["", "", "", "", "", "", ""],
        ["", "123"],
        ["Neg", "", "", "", "-5"],
        ["Bad date", "", "", "", "5", "tomorrow"],
        ["Due first", "", "", "", "5", "2026-04-10", "2026-04-01"],
        ["x".repeat(201)],
      ],
      mapping,
      "USD",
    );
    expect(rows.map((r) => r.rowNumber)).toEqual([2, 4, 5, 6, 7, 8]);
    expect(rows[1]?.errors).toEqual([
      { field: "name", message: "Name is required" },
    ]);
    expect(rows[2]?.errors[0]).toEqual({
      field: "balance",
      message: "Previous balance: A balance cannot be negative",
    });
    expect(rows[3]?.errors[0]?.field).toBe("date");
    expect(rows[4]?.errors).toEqual([
      {
        field: "due_date",
        message: "The due date cannot be before the date of the balance",
      },
    ]);
    expect(rows[5]?.errors[0]?.message).toBe(
      "Name is longer than 200 characters",
    );
    expect(rows.filter((r) => r.payload)).toHaveLength(1);
  });

  test("a name or phone number that appears twice marks the later row, naming the earlier spreadsheet row", () => {
    const rows = buildCustomerRows(
      [
        ["Ravi", "98765-43210"],
        ["RAVI", ""],
        ["Someone", "(98765) 43210"],
        ["Unique", "11111"],
      ],
      mapping,
      "USD",
    );
    expect(rows[0]?.errors).toEqual([]);
    expect(rows[1]?.errors).toEqual([
      {
        field: "name",
        message: "Same name as row 2. Each customer can appear once",
      },
    ]);
    expect(rows[2]?.errors).toEqual([
      {
        field: "phone",
        message: "Same phone number as row 2. Each customer can appear once",
      },
    ]);
    expect(rows[3]?.payload).not.toBeNull();
  });
});

describe("batching and report merging", () => {
  test("chunkRows splits into batches of at most 500", () => {
    expect(
      chunkRows(Array.from({ length: 1201 }, (_, i) => i)).map((b) => b.length),
    ).toEqual([500, 500, 201]);
  });

  test("mergeCustomerReports maps batch-relative indexes to global ones and sums counts and balances", () => {
    const report = (
      over: Partial<CustomerImportReport>,
    ): CustomerImportReport => ({
      dry_run: true,
      created: 0,
      updated: 0,
      skipped: 0,
      balances: 0,
      balance_total_minor: 0,
      errors: [],
      warnings: [],
      results: [],
      ...over,
    });
    const merged = mergeCustomerReports([
      report({
        created: 2,
        balances: 2,
        balance_total_minor: 300,
        results: [
          { index: 0, action: "create", client_id: null, balance_added: true },
        ],
      }),
      report({
        skipped: 1,
        balances: 0,
        errors: [{ index: 3, field: "name", message: "x" }],
        warnings: [{ index: 1, field: "opening_balance_minor", message: "y" }],
        results: [
          { index: 0, action: "skip", client_id: 9, balance_added: false },
        ],
      }),
    ]);
    expect([
      merged.created,
      merged.skipped,
      merged.balances,
      merged.balanceTotalMinor,
    ]).toEqual([2, 1, 2, 300]);
    expect(merged.errors.map((e) => e.index)).toEqual([503]);
    expect(merged.warnings.map((e) => e.index)).toEqual([501]);
    expect(merged.results.get(0)).toEqual({
      action: "create",
      balanceAdded: true,
    });
    expect(merged.results.get(500)).toEqual({
      action: "skip",
      balanceAdded: false,
    });
  });

  test("only the server's known note is shown, in plain words", () => {
    expect(
      plainServerNote(
        "This customer already has a previous balance; the balance in this row was not added",
      ),
    ).toBe(
      "Already has a previous balance, so the balance in this row will not be added",
    );
    expect(plainServerNote("whatever else")).toBeNull();
  });

  test("a server row error is shown in plain words, and unknown or generic wording becomes 'Check this value'", () => {
    expect(plainServerError("Duplicate phone number in this file (also row 3)")).toBe(
      "Same phone number as another row in the file",
    );
    expect(plainServerError("due_date cannot be before opening_date")).toBe(
      "The due date cannot be before the date of the balance",
    );
    expect(plainServerError("credit_limit_minor cannot be negative")).toBe(
      "The credit limit cannot be negative",
    );
    for (const generic of [
      "String should have at least 1 character",
      "Extra inputs are not permitted",
      "Input should be a valid integer",
      "",
    ])
      expect(plainServerError(generic)).toBe("Check this value");
  });
});

describe("credit terms", () => {
  const mapping = full({ credit_days: 1, credit_limit: 2 });

  test("credit days are whole days from 0 to 3650, '30 days' included", () => {
    expect(parseCreditDays("30")).toEqual({ days: 30 });
    expect(parseCreditDays("0")).toEqual({ days: 0 });
    expect(parseCreditDays(" 45 Days ")).toEqual({ days: 45 });
    expect(parseCreditDays("3650")).toEqual({ days: 3650 });
    for (const bad of ["3651", "-1", "1.5", "abc", "1,5", "12345"])
      expect(parseCreditDays(bad)).toEqual({
        error: "Use a whole number of days from 0 to 3650",
      });
  });

  test("the limit is money in the currency's decimals; 0 is a real limit and is sent", () => {
    const rows = buildCustomerRows(
      [
        ["A", "30", "5,000.50"],
        ["B", "", "0"],
        ["C", "0", ""],
        ["D", "", ""],
      ],
      mapping,
      "USD",
    );
    expect(rows.map((r) => r.payload)).toEqual([
      { name: "A", credit_days: 30, credit_limit_minor: 500050 },
      { name: "B", credit_limit_minor: 0 },
      { name: "C", credit_days: 0 },
      { name: "D" },
    ]);
    expect(rows.map((r) => [r.creditDays, r.creditLimitMinor])).toEqual([
      [30, 500050],
      [null, 0],
      [0, null],
      [null, null],
    ]);
    const [kwd] = buildCustomerRows([["A", "", "2.5"]], mapping, "KWD");
    expect(kwd?.payload?.credit_limit_minor).toBe(2500);
  });

  test("bad terms are row problems in plain words", () => {
    const rows = buildCustomerRows(
      [
        ["A", "4000", ""],
        ["B", "", "-5"],
        ["C", "", "1.005"],
      ],
      mapping,
      "USD",
    );
    expect(rows[0]?.errors).toEqual([
      {
        field: "credit_days",
        message: "Credit days: Use a whole number of days from 0 to 3650",
      },
    ]);
    expect(rows[1]?.errors).toEqual([
      {
        field: "credit_limit",
        message: "Credit limit: A limit cannot be negative",
      },
    ]);
    expect(rows[2]?.errors[0]?.field).toBe("credit_limit");
    expect(rows.every((r) => r.payload === null)).toBe(true);
  });

  test("mergeCustomerReports sums terms_set, which is absent from a report without terms", () => {
    const base = {
      dry_run: true,
      created: 1,
      updated: 0,
      skipped: 0,
      balances: 0,
      balance_total_minor: 0,
      errors: [],
      warnings: [],
      results: [],
    };
    expect(
      mergeCustomerReports([
        { ...base, terms_set: 2 },
        base,
        { ...base, terms_set: 1 },
      ]).termsSet,
    ).toBe(3);
    expect(mergeCustomerReports([base]).termsSet).toBe(0);
  });
});
