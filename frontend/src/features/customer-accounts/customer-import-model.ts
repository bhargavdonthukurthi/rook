import {
  CUSTOMER_IMPORT_BATCH_SIZE,
  type CustomerImportAction,
  type CustomerImportReport,
  type CustomerImportRow,
} from "../../api/customer-import";
import { parseMoneyInput } from "../../domain/decimal-text";
import { exponentForCurrency } from "../../domain/money";

/**
 * Pure logic behind the "Import customers" dialog: column matching, row parsing (with the same checks the server makes,
 * so most problems show before anything is sent), batching and report merging. Same shape as the item import's model
 * (features keep their own copy: no cross-feature imports of screen internals).
 */

export const customerFieldKeys = [
  "name",
  "phone",
  "email",
  "address",
  "balance",
  "date",
  "due_date",
  "credit_days",
  "credit_limit",
] as const;
export type CustomerFieldKey = (typeof customerFieldKeys)[number];
export type CustomerColumnMapping = Record<CustomerFieldKey, number | null>;

export const customerFields: readonly {
  key: CustomerFieldKey;
  label: string;
  required: boolean;
  synonyms: readonly string[];
}[] = [
  {
    key: "name",
    label: "Name",
    required: true,
    synonyms: [
      "name",
      "customer",
      "customer name",
      "client",
      "client name",
      "party",
      "party name",
      "account name",
      "full name",
    ],
  },
  {
    key: "phone",
    label: "Phone",
    required: false,
    synonyms: [
      "phone",
      "phone number",
      "phone no",
      "mobile",
      "mobile number",
      "mobile no",
      "contact",
      "contact number",
      "telephone",
      "tel",
      "cell",
      "whatsapp",
    ],
  },
  {
    key: "email",
    label: "Email",
    required: false,
    synonyms: ["email", "email address", "e mail", "mail"],
  },
  {
    key: "address",
    label: "Address",
    required: false,
    synonyms: [
      "address",
      "billing address",
      "street address",
      "address line 1",
      "address 1",
      "street",
      "location",
    ],
  },
  {
    key: "balance",
    label: "Previous balance",
    required: false,
    synonyms: [
      "balance",
      "previous balance",
      "opening balance",
      "outstanding",
      "outstanding amount",
      "amount due",
      "due amount",
      "balance due",
      "amount owed",
      "pending",
      "pending amount",
      "dues",
      "khata",
      "receivable",
      "amount",
    ],
  },
  {
    key: "date",
    label: "Date of the balance",
    required: false,
    synonyms: [
      "date",
      "date of the balance",
      "date of balance",
      "balance date",
      "opening date",
      "as of",
      "as of date",
      "balance as of",
    ],
  },
  {
    key: "due_date",
    label: "Due date",
    required: false,
    synonyms: ["due date", "due on", "pay by", "payment due", "due by"],
  },
  {
    key: "credit_days",
    label: "Credit days",
    required: false,
    synonyms: [
      "credit days",
      "credit period",
      "credit term",
      "credit terms",
      "terms",
      "payment terms",
      "payment days",
    ],
  },
  {
    key: "credit_limit",
    label: "Credit limit",
    required: false,
    synonyms: ["credit limit", "limit", "credit amount", "maximum credit"],
  },
];

const normalizeHeader = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Match each field to the first column whose heading is a known synonym; a column is used once. */
export function matchCustomerColumns(
  headers: readonly string[],
): CustomerColumnMapping {
  const mapping = Object.fromEntries(
    customerFieldKeys.map((key) => [key, null]),
  ) as CustomerColumnMapping;
  const taken = new Set<number>();
  const normalized = headers.map(normalizeHeader);
  for (const field of customerFields) {
    const index = normalized.findIndex(
      (heading, column) =>
        !taken.has(column) && field.synonyms.includes(heading),
    );
    if (index >= 0) {
      mapping[field.key] = index;
      taken.add(index);
    }
  }
  return mapping;
}

export type CustomerImportFileRow = {
  /** 1-based spreadsheet row number (the heading row is row 1). */
  rowNumber: number;
  name: string;
  phone: string;
  /** Minor units; null when the row has no (or an unusable) balance, 0 counts as none. */
  balanceMinor: number | null;
  /** Whole days; null when the row has none. */
  creditDays: number | null;
  /** Minor units (0 = no credit); null when the row has none. */
  creditLimitMinor: number | null;
  /** What goes to the server; null when the row cannot be sent (see `errors`). */
  payload: CustomerImportRow | null;
  errors: { field: string; message: string }[];
};

const CREDIT_DAYS_MAX = 3650;
/** "30" and "30 days" are whole days from 0 to 3650. */
export function parseCreditDays(
  raw: string,
): { days: number } | { error: string } {
  const match = /^(\d{1,4})(?:\s*days?)?$/i.exec(raw.trim());
  const days = match ? Number(match[1]) : NaN;
  if (!Number.isInteger(days) || days > CREDIT_DAYS_MAX)
    return { error: `Use a whole number of days from 0 to ${CREDIT_DAYS_MAX}` };
  return { days };
}

/** The largest balance the server takes (10^13 minor units). */
const MAX_MINOR = 10 ** 13;
const NAME_MAX = 200;
const PHONE_MAX = 40;
const EMAIL_MAX = 200;
const ADDRESS_MAX = 500;

/** Amount text from a spreadsheet to minor units, exactly (commas and Indian grouping are read by the domain parser). */
export function parseBalance(
  raw: string,
  exponent: number,
): { minor: number } | { error: string } {
  const text = raw.trim().replace(/^(?:[A-Za-z]{1,3}\.?|[$€£₹¥])\s*/, "");
  const parsed = parseMoneyInput(text, exponent, true);
  if (!parsed.ok) return { error: parsed.hint };
  if ("ambiguous" in parsed) return { error: parsed.hint };
  if (parsed.minor === null) return { error: "Enter an amount" };
  if (parsed.minor < 0) return { error: "A balance cannot be negative" };
  if (parsed.minor > MAX_MINOR) return { error: "That amount is too large" };
  return { minor: parsed.minor };
}

const pad = (value: number, size: number) => String(value).padStart(size, "0");

function validDate(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    year < 1900 ||
    year > 2200 ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return null;
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

const DATE_HINT = "Write the date as YYYY-MM-DD, for example 2026-03-31";

/**
 * A date cell as YYYY-MM-DD. Accepts 2026-03-31 (a time after it is ignored), and 31/03/2026, 31-03-2026 or 31.03.2026
 * only when the day and month cannot be mixed up (one of them is above 12, or both are the same). Nothing is guessed.
 */
export function parseFileDate(
  raw: string,
): { date: string } | { error: string } {
  const text = raw.trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/.exec(text);
  if (iso) {
    const date = validDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    return date ? { date } : { error: DATE_HINT };
  }
  const other = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text);
  if (other) {
    const first = Number(other[1]);
    const second = Number(other[2]);
    const year = Number(other[3]);
    const dayFirst = first > 12 || first === second;
    const monthFirst = second > 12;
    if (dayFirst || monthFirst) {
      const date = dayFirst
        ? validDate(year, second, first)
        : validDate(year, first, second);
      if (date) return { date };
    }
  }
  return { error: DATE_HINT };
}

const foldName = (value: string) =>
  [...value].map((ch) => (ch < "\x80" ? ch.toLowerCase() : ch)).join("");
export const phoneDigits = (value: string) => value.replace(/\D/g, "");

/**
 * Turn the data rows (everything under the heading row) into API rows. Rows with nothing in any mapped column are
 * ignored. Amounts in the file are major units and become minor units here, never through floating point. A name or
 * phone number that appears twice in the file marks the later row (the first one stays), as the server does.
 */
export function buildCustomerRows(
  dataRows: readonly (readonly string[])[],
  mapping: CustomerColumnMapping,
  currency: string,
): CustomerImportFileRow[] {
  const exponent = exponentForCurrency(currency);
  const cell = (row: readonly string[], key: CustomerFieldKey) => {
    const column = mapping[key];
    return column === null ? "" : (row[column] ?? "").trim();
  };
  const rows: CustomerImportFileRow[] = [];
  const seenName = new Map<string, number>();
  const seenPhone = new Map<string, number>();
  dataRows.forEach((row, offset) => {
    if (customerFieldKeys.every((key) => cell(row, key) === "")) return;
    const rowNumber = offset + 2;
    const errors: CustomerImportFileRow["errors"] = [];
    const name = cell(row, "name");
    if (!name) errors.push({ field: "name", message: "Name is required" });
    else if (name.length > NAME_MAX)
      errors.push({
        field: "name",
        message: `Name is longer than ${NAME_MAX} characters`,
      });
    const payload: CustomerImportRow = { name };

    const phone = cell(row, "phone");
    if (phone.length > PHONE_MAX)
      errors.push({
        field: "phone",
        message: `Phone is longer than ${PHONE_MAX} characters`,
      });
    else if (phone) payload.phone = phone;
    const email = cell(row, "email");
    if (email.length > EMAIL_MAX)
      errors.push({
        field: "email",
        message: `Email is longer than ${EMAIL_MAX} characters`,
      });
    else if (email) payload.email = email;
    const address = cell(row, "address");
    if (address.length > ADDRESS_MAX)
      errors.push({
        field: "address",
        message: `Address is longer than ${ADDRESS_MAX} characters`,
      });
    else if (address) payload.address = address;

    let balanceMinor: number | null = null;
    const balanceText = cell(row, "balance");
    if (balanceText) {
      const balance = parseBalance(balanceText, exponent);
      if ("error" in balance)
        errors.push({
          field: "balance",
          message: `Previous balance: ${balance.error}`,
        });
      else {
        balanceMinor = balance.minor;
        if (balance.minor > 0) payload.opening_balance_minor = balance.minor;
      }
    }
    const dateText = cell(row, "date");
    if (dateText) {
      const parsed = parseFileDate(dateText);
      if ("error" in parsed)
        errors.push({
          field: "date",
          message: `Date of the balance: ${parsed.error}`,
        });
      else payload.opening_date = parsed.date;
    }
    const dueText = cell(row, "due_date");
    if (dueText) {
      const parsed = parseFileDate(dueText);
      if ("error" in parsed)
        errors.push({
          field: "due_date",
          message: `Due date: ${parsed.error}`,
        });
      else payload.due_date = parsed.date;
    }
    let creditDays: number | null = null;
    const daysText = cell(row, "credit_days");
    if (daysText) {
      const parsed = parseCreditDays(daysText);
      if ("error" in parsed)
        errors.push({
          field: "credit_days",
          message: `Credit days: ${parsed.error}`,
        });
      else {
        creditDays = parsed.days;
        payload.credit_days = parsed.days;
      }
    }
    // The limit is money like the balance (commas, a currency symbol); unlike a balance, 0 is a real limit ("no credit").
    let creditLimitMinor: number | null = null;
    const limitText = cell(row, "credit_limit");
    if (limitText) {
      const parsed = parseBalance(limitText, exponent);
      if ("error" in parsed)
        errors.push({
          field: "credit_limit",
          message: `Credit limit: ${parsed.error.replace("A balance", "A limit")}`,
        });
      else {
        creditLimitMinor = parsed.minor;
        payload.credit_limit_minor = parsed.minor;
      }
    }
    if (
      payload.opening_date &&
      payload.due_date &&
      payload.due_date < payload.opening_date
    )
      errors.push({
        field: "due_date",
        message: "The due date cannot be before the date of the balance",
      });

    if (name) {
      const key = foldName(name);
      const earlier = seenName.get(key);
      if (earlier !== undefined)
        errors.push({
          field: "name",
          message: `Same name as row ${earlier}. Each customer can appear once`,
        });
      else seenName.set(key, rowNumber);
    }
    const digits = phoneDigits(phone);
    if (digits) {
      const earlier = seenPhone.get(digits);
      if (earlier !== undefined)
        errors.push({
          field: "phone",
          message: `Same phone number as row ${earlier}. Each customer can appear once`,
        });
      else seenPhone.set(digits, rowNumber);
    }
    rows.push({
      rowNumber,
      name,
      phone,
      balanceMinor,
      creditDays,
      creditLimitMinor,
      payload: errors.length === 0 ? payload : null,
      errors,
    });
  });
  return rows;
}

export function chunkRows<T>(
  values: readonly T[],
  size = CUSTOMER_IMPORT_BATCH_SIZE,
): T[][] {
  const batches: T[][] = [];
  for (let start = 0; start < values.length; start += size)
    batches.push(values.slice(start, start + size));
  return batches;
}

/** The server's warning that a matched customer already has a previous balance, in plain words. */
const SERVER_NOTES: Readonly<Record<string, string>> = {
  "This customer already has a previous balance; the balance in this row was not added":
    "Already has a previous balance, so the balance in this row will not be added",
};
/** Plain words for a server note, or null for a message that is not one of the known ones (never shown as it is). */
export function plainServerNote(message: string): string | null {
  return SERVER_NOTES[message] ?? null;
}

/** What a row error reads when the server's wording is not one of the known ones (FastAPI / pydantic text never reaches the user). */
export const GENERIC_ROW_ERROR = "Check this value";
/** The server's exact row errors (docs/retail-api-contract.md, "Customer import") in plain words. Anchored; N is a position in the batch, so it is left out. */
const SERVER_ERRORS: readonly (readonly [RegExp, string])[] = [
  [
    /^Duplicate phone number in this file \(also row \d+\)$/,
    "Same phone number as another row in the file",
  ],
  [
    /^Duplicate name in this file \(also row \d+\)$/,
    "Same name as another row in the file",
  ],
  [
    /^Matches the same existing customer as row \d+$/,
    "Matches the same existing customer as another row in the file",
  ],
  [
    /^due_date cannot be before opening_date$/,
    "The due date cannot be before the date of the balance",
  ],
  [/^must be a date in YYYY-MM-DD format$/, "Use a date such as 2026-03-31"],
  [
    /^This day is closed; ask an owner or admin to reopen it$/,
    "This day is closed; ask an owner or admin to reopen it",
  ],
  [
    /^credit_days must be a whole number from 0 to 3650$/,
    "Credit days must be a whole number from 0 to 3650",
  ],
  [
    /^credit_limit_minor must be a whole number$/,
    "The credit limit must be a whole amount",
  ],
  [
    /^credit_limit_minor cannot be negative$/,
    "The credit limit cannot be negative",
  ],
  [/^credit_limit_minor is too large$/, "The credit limit is too large"],
];
/** Plain words for a server row error; anything unknown (FastAPI's generic text included) becomes `GENERIC_ROW_ERROR`. */
export function plainServerError(message: string): string {
  for (const [pattern, plain] of SERVER_ERRORS)
    if (pattern.test(message)) return plain;
  return GENERIC_ROW_ERROR;
}

export type MergedCustomerReport = {
  created: number;
  updated: number;
  skipped: number;
  balances: number;
  balanceTotalMinor: number;
  /** Customers that get credit days and / or a credit limit written (0 unless some row carries one). */
  termsSet: number;
  /** Indexes are positions in the full list of rows that were sent, not within a batch. */
  errors: { index: number; field: string; message: string }[];
  warnings: { index: number; field: string; message: string }[];
  results: Map<number, { action: CustomerImportAction; balanceAdded: boolean }>;
};

/** Combine per-batch dry-run reports (batches of `size` rows, in order) into one report with global indexes. */
export function mergeCustomerReports(
  reports: readonly CustomerImportReport[],
  size = CUSTOMER_IMPORT_BATCH_SIZE,
): MergedCustomerReport {
  const merged: MergedCustomerReport = {
    created: 0,
    updated: 0,
    skipped: 0,
    balances: 0,
    balanceTotalMinor: 0,
    termsSet: 0,
    errors: [],
    warnings: [],
    results: new Map(),
  };
  reports.forEach((report, batch) => {
    merged.created += report.created;
    merged.updated += report.updated;
    merged.skipped += report.skipped;
    merged.balances += report.balances;
    merged.balanceTotalMinor += report.balance_total_minor;
    merged.termsSet += report.terms_set ?? 0;
    for (const error of report.errors)
      merged.errors.push({ ...error, index: batch * size + error.index });
    for (const warning of report.warnings)
      merged.warnings.push({ ...warning, index: batch * size + warning.index });
    for (const result of report.results)
      merged.results.set(batch * size + result.index, {
        action: result.action,
        balanceAdded: result.balance_added,
      });
  });
  return merged;
}

/** A downloadable starting point; headings are the names the importer matches automatically. */
export const customerTemplateCsv = [
  "Name,Phone,Email,Address,Previous balance,Date of the balance,Due date,Credit days,Credit limit",
  "Ravi Kumar,98765 43210,ravi@example.com,12 Market Road,1250.50,2026-03-31,2026-04-30,30,5000.00",
  "Meena Stores,99999 11111,,,0,,,,",
].join("\r\n");
