import type {
  AccountEntry,
  AccountLine,
  LinePayload,
  PaymentMethod,
} from "../../api/accounts";
import { sumMinor } from "../../domain/money";
import { formatQuantity, fromMilli, toMilli } from "../../domain/quantity";

/** Pure account logic shared by the screens, dialogs and PDF builders. No React, no I/O. */

export const methodLabels: Readonly<Record<PaymentMethod, string>> = {
  cash: "Cash",
  upi: "UPI",
  card: "Card",
  bank: "Bank transfer",
};
export const methodOptions = (
  Object.entries(methodLabels) as [PaymentMethod, string][]
).map(([value, label]) => ({ value, label }));
export function methodLabel(method: string | null): string {
  if (!method) return "";
  return Object.hasOwn(methodLabels, method)
    ? methodLabels[method as PaymentMethod]
    : method;
}

/** `YYYY-MM-DD` plus whole days, in UTC so a calendar date never shifts. */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Customer credit days (`clients.meta_json.credit_days`), else the organization default. */
export function creditDaysFor(
  clientMeta: Record<string, unknown> | undefined,
  orgDefault: unknown,
): number {
  for (const value of [clientMeta?.credit_days, orgDefault]) {
    const days = typeof value === "string" ? Number(value) : value;
    if (
      typeof days === "number" &&
      Number.isInteger(days) &&
      days >= 0 &&
      days <= 3650
    )
      return days;
  }
  return 0;
}

export function isWalkIn(meta: Record<string, unknown> | undefined): boolean {
  return meta?.walk_in === true;
}

/** A sale line amount from a quantity in thousandths and a unit price in minor units, rounded half up. */
export function lineAmountMinor(
  quantityMilli: number | null,
  unitPriceMinor: number | null,
): number {
  if (quantityMilli === null || unitPriceMinor === null) return 0;
  const product = BigInt(quantityMilli) * BigInt(unitPriceMinor);
  const negative = product < 0n;
  const absolute = negative ? -product : product;
  const rounded = (absolute + 500n) / 1000n;
  return Number(negative ? -rounded : rounded);
}

export type DraftLine = {
  description: string;
  quantity_milli: number | null;
  unit_price_minor: number | null;
  item_id: number | null;
  /** Name last filled by the item picker; the item link is dropped when the description is edited away from it. */
  picked_name: string;
};
export const emptyLine = (): DraftLine => ({
  description: "",
  quantity_milli: null,
  unit_price_minor: null,
  item_id: null,
  picked_name: "",
});
export function linesTotal(lines: readonly DraftLine[]): number {
  return sumMinor(
    lines.map((line) =>
      lineAmountMinor(line.quantity_milli, line.unit_price_minor),
    ),
  );
}
export function linePayloads(lines: readonly DraftLine[]): LinePayload[] {
  return lines.map((line) => {
    const payload: LinePayload = {
      description: line.description.trim(),
      quantity: fromMilli(line.quantity_milli ?? 0),
      unit_price_minor: line.unit_price_minor ?? 0,
    };
    if (line.item_id !== null) payload.item_id = line.item_id;
    return payload;
  });
}

export const isVoid = (entry: AccountEntry) => entry.status === "void";
export const isDebit = (entry: AccountEntry) => entry.direction === "DEBIT";
/** Sales and opening balances are the entries that get settled. */
export const isSettleable = (entry: AccountEntry) =>
  entry.entry_type === "SALE" || entry.entry_type === "OPENING";

/** Status registry key (domain `account_entry`) for the entry's type. */
export function entryTypeKey(entry: AccountEntry): string {
  return entry.entry_type.toLowerCase();
}
export const settlementKey = (entry: AccountEntry) => entry.settlement;

export function entryTitle(entry: AccountEntry): string {
  const base = entry.reference_no || "";
  switch (entry.entry_type) {
    case "SALE":
      return base ? `Sale ${base}` : "Sale";
    case "PAYMENT":
      return base ? `Payment ${base}` : "Payment";
    default:
      return base;
  }
}

/**
 * What a payment or return settled, from the server's `settles` list: "Settled S-000012 and S-000013, part of
 * S-000014". A debit counts as partly settled by this entry when the amount it took is below the debit's full amount
 * (the debit is looked up in the loaded entries; one outside the loaded range counts as fully settled).
 */
export function settlesText(
  entry: AccountEntry,
  all: readonly AccountEntry[],
): string {
  if (entry.settles.length === 0) return "";
  const byId = new Map(all.map((e) => [e.id, e]));
  const whole: string[] = [];
  const part: string[] = [];
  for (const settle of entry.settles) {
    const ref = settle.reference_no || `#${settle.entry_id}`;
    const target = byId.get(settle.entry_id);
    if (target && settle.amount_minor < target.amount_minor) part.push(ref);
    else whole.push(ref);
  }
  const join = (refs: string[]) =>
    refs.length <= 1
      ? (refs[0] ?? "")
      : `${refs.slice(0, -1).join(", ")} and ${refs[refs.length - 1]}`;
  const pieces: string[] = [];
  if (whole.length) pieces.push(`Settled ${join(whole)}`);
  if (part.length)
    pieces.push(
      whole.length ? `part of ${join(part)}` : `Part-settled ${join(part)}`,
    );
  return pieces.join(", ");
}

/** The coverage of a sale line in words (also used by the PDF). */
export function coverageText(line: AccountLine): string {
  if (line.coverage === "covered") return "Paid";
  if (line.coverage === "partial") return "Partly paid";
  return "";
}

/** Plain-language settlement for a sale or opening balance. */
export function settlementWord(entry: AccountEntry): string {
  if (entry.settlement === "settled") return "Paid";
  if (entry.settlement === "partly_settled") return "Partly paid";
  if (entry.settlement === "open") return "Open";
  return "";
}

/** Digits for a wa.me link when the stored phone carries an international prefix ("+965 ..."); otherwise none. */
export function whatsappDigits(phone: string): string {
  const trimmed = phone.trim();
  if (!trimmed.startsWith("+")) return "";
  const digits = trimmed.replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 15 ? digits : "";
}
export function whatsappLink(phone: string, message: string): string {
  const digits = whatsappDigits(phone);
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

/** Customer name for lists and headings: the display name when one is set, else the legal name. */
export function customerName(client: {
  name: string;
  meta_json: Record<string, unknown>;
}): string {
  const display = client.meta_json.display_name;
  return typeof display === "string" && display.trim()
    ? display.trim()
    : client.name;
}

/** A line quantity as shown on screens and PDFs: "2", "1.5", "0.25". */
export function quantityLabel(quantity: number): string {
  const milli = toMilli(quantity);
  return milli === null ? String(quantity) : formatQuantity(milli);
}
