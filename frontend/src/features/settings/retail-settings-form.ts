import { z } from "zod";
import type { Organization } from "../../api/contracts";
import type { OrganizationPayload } from "../../api/generated";

/**
 * Two retail settings of the organization (docs/retail-api-contract.md, "Credit terms and limits" and "Bill numbers"): the
 * credit-limit policy, and the prefixes of the numbers sales bills, payment receipts and returns get. The validation
 * messages are the server's own, word for word, so the same text shows whether the check ran here or on the server.
 */

// ---------------------------------------------------------------------------------------------------------- credit policy

export const creditPolicyValues = ["off", "warn", "block"] as const;
export type CreditPolicyValue = (typeof creditPolicyValues)[number];
export const creditPolicyLabels: Record<CreditPolicyValue, string> = {
  off: "Off",
  warn: "Warn",
  block: "Block",
};
export const creditPolicyDescriptions: Record<CreditPolicyValue, string> = {
  off: "Credit limits are not checked. A limit you set on a customer is shown, but it never affects a sale.",
  warn: "A sale that takes a customer over their credit limit is recorded, and the person selling is told.",
  block:
    "A sale that takes a customer over their credit limit is refused. An owner or admin can allow a single sale anyway.",
};

export const creditPolicyFormSchema = z.object({
  policy: z.enum(creditPolicyValues),
});
export type CreditPolicyForm = z.infer<typeof creditPolicyFormSchema>;

export function creditPolicyDefaults(org: Organization): CreditPolicyForm {
  const policy = org.credit_limit_policy;
  return { policy: policy === "warn" || policy === "block" ? policy : "off" };
}

/** What the retail settings send through the organization update; the server keeps every field that is not sent. */
export type RetailSettingsPatch = {
  credit_limit_policy?: CreditPolicyValue;
  account_sale_prefix?: string;
  account_receipt_prefix?: string;
  account_return_prefix?: string;
};
export type RetailOrganizationPatch = Partial<OrganizationPayload> &
  RetailSettingsPatch;

export function creditPolicyPatch(
  before: CreditPolicyForm,
  after: CreditPolicyForm,
): RetailSettingsPatch {
  return after.policy === before.policy ? {} : { credit_limit_policy: after.policy };
}

// ------------------------------------------------------------------------------------------------------------ bill numbers

export const PREFIX_MAX = 10;
/** The prefix boxes take a few characters more than the limit, so a too-long prefix can be typed and the message explains it (rather than being cut off silently). */
export const PREFIX_INPUT_MAX = PREFIX_MAX + 5;
/** The server pads each number to six digits (`S-000123`). */
export const NUMBER_DIGITS = 6;
export const SAMPLE_NUMBER = 123;
export const DEFAULT_PREFIXES = { sale: "S-", receipt: "R-", return: "RT-" } as const;
export const PREFIX_LENGTH = `A bill number prefix must be 1 to ${PREFIX_MAX} characters`;
export const PREFIX_CHARACTERS =
  "A bill number prefix can only use letters, numbers, - and /";
export const PREFIX_ENDING = "A bill number prefix must end with a letter, - or /";
export const PREFIX_DIFFERENT =
  "The sales, receipt and return prefixes must all be different";
export const PREFIX_RESERVED =
  "RF-, OB- and AD- are reserved for refunds, opening balances and adjustments";
const RESERVED = ["RF-", "OB-", "AD-"];

/** The first thing wrong with one prefix, in the server's words, or null. */
export function prefixProblem(value: string): string | null {
  const text = value.trim();
  if (text.length < 1 || text.length > PREFIX_MAX) return PREFIX_LENGTH;
  if (!/^[A-Za-z0-9/-]+$/.test(text)) return PREFIX_CHARACTERS;
  if (/\d$/.test(text)) return PREFIX_ENDING;
  if (RESERVED.includes(text.toUpperCase())) return PREFIX_RESERVED;
  return null;
}

const prefixField = z.string().superRefine((value, ctx) => {
  const problem = prefixProblem(value);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});
export const billNumbersFormSchema = z
  .object({ sale: prefixField, receipt: prefixField, return: prefixField })
  .superRefine((value, ctx) => {
    const keys = ["sale", "receipt", "return"] as const;
    const seen = new Map<string, string>();
    for (const key of keys) {
      const prefix = value[key].trim().toUpperCase();
      if (prefixProblem(value[key]) !== null) continue;
      if (seen.has(prefix))
        ctx.addIssue({ code: "custom", path: [key], message: PREFIX_DIFFERENT });
      else seen.set(prefix, key);
    }
  });
export type BillNumbersForm = z.infer<typeof billNumbersFormSchema>;

export function billNumbersDefaults(org: Organization): BillNumbersForm {
  const text = (value: unknown, fallback: string) =>
    typeof value === "string" && value !== "" ? value : fallback;
  return {
    sale: text(org.account_sale_prefix, DEFAULT_PREFIXES.sale),
    receipt: text(org.account_receipt_prefix, DEFAULT_PREFIXES.receipt),
    return: text(org.account_return_prefix, DEFAULT_PREFIXES.return),
  };
}

/** An example of a number with this prefix, padded the way the server pads it: `S-000123`. */
export function previewNumber(prefix: string): string {
  return `${prefix.trim()}${String(SAMPLE_NUMBER).padStart(NUMBER_DIGITS, "0")}`;
}

/** Only the prefixes that changed (trimmed, as the server stores them). Empty = nothing to save. */
export function billNumbersPatch(
  before: BillNumbersForm,
  after: BillNumbersForm,
): RetailSettingsPatch {
  const patch: RetailSettingsPatch = {};
  if (after.sale.trim() !== before.sale.trim())
    patch.account_sale_prefix = after.sale.trim();
  if (after.receipt.trim() !== before.receipt.trim())
    patch.account_receipt_prefix = after.receipt.trim();
  if (after.return.trim() !== before.return.trim())
    patch.account_return_prefix = after.return.trim();
  return patch;
}
