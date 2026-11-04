import { expect, test } from "vitest";
import {
  accountMethodCode,
  accountMethodLabel,
  accountReceivedRow,
  invoiceReceivedRow,
  mergeReceived,
  receivedTotals,
} from "./received-model";
import type { AccountPayment } from "../../api/account-payments";
import type { PaymentRow } from "./model";

const invoice = (id: number, date: string, minor = 1000, currency = "KWD") =>
  invoiceReceivedRow(
    {
      id,
      invoice_id: id,
      amount: minor / 1000,
      amount_minor: minor,
      payment_date: date,
      method: "Cash",
      notes: "",
      currency,
      invoice_ref: `INV-${id}`,
      client_name: "Client",
      meta_json: {},
    } as PaymentRow,
    "KWD",
  );
const account = (id: number, date: string, minor = 500, currency = "KWD") =>
  accountReceivedRow(
    {
      id,
      client_id: 1,
      client_name: "Ravi",
      amount_minor: minor,
      currency,
      entry_date: date,
      method: "upi",
      reference_no: `R-${id}`,
      note: "",
      related_entry_id: null,
      settles: [],
    } as AccountPayment,
    "KWD",
  );

test("merging orders newest first and puts customer-account payments first on the same day", () => {
  const rows = mergeReceived(
    [invoice(1, "2026-10-10"), invoice(2, "2026-10-12")],
    [account(7, "2026-10-10"), account(8, "2026-10-10")],
    false,
  );
  expect(rows.map((r) => r.key)).toEqual([
    "invoice-2",
    "account-8",
    "account-7",
    "invoice-1",
  ]);
});

test("while more account pages exist, invoice rows on or before the oldest loaded account day are held back", () => {
  const invoices = [invoice(1, "2026-10-12"), invoice(2, "2026-10-05"), invoice(3, "2026-10-01")];
  const loaded = [account(7, "2026-10-10"), account(8, "2026-10-05")];
  expect(mergeReceived(invoices, loaded, true).map((r) => r.key)).toEqual([
    "invoice-1",
    "account-7",
    "account-8",
  ]);
  // Once the account list is complete every invoice row is placed.
  expect(mergeReceived(invoices, loaded, false)).toHaveLength(5);
});

test("method labels line up between the two sources", () => {
  expect(accountMethodLabel("bank")).toBe("Bank Transfer");
  expect(accountMethodLabel("UPI")).toBe("UPI");
  expect(accountMethodLabel("")).toBe("Other");
  expect(accountMethodCode("Bank Transfer")).toBe("bank");
  expect(accountMethodCode("Check")).toBeNull();
});

test("totals are per currency and rows with an unknown currency are counted separately", () => {
  const totals = receivedTotals([
    invoice(1, "2026-10-10", 1500),
    account(7, "2026-10-10", 2500),
    account(8, "2026-10-09", 1234, "USD"),
    account(9, "2026-10-08", 99, "??"),
  ]);
  expect(totals.groups).toEqual([
    { currency: "KWD", total: 4000, count: 2 },
    { currency: "USD", total: 1234, count: 1 },
  ]);
  expect(totals.unrecognised).toBe(1);
});
