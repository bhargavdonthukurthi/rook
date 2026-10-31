import { z } from "zod";
import type { CreditTermsPayload } from "../../api/accounts";

/**
 * Credit terms of one customer (docs/retail-api-contract.md, "Credit terms and limits"): the form's text and money fields,
 * and the patch the server takes. Days are typed as text so "empty" (use the organization's default) stays distinct from 0;
 * an empty limit means "No limit" (0 is a real limit: no credit at all).
 */
export const MAX_CREDIT_DAYS = 3650;
export const DAYS_MESSAGE = `Enter a whole number of days from 0 to ${MAX_CREDIT_DAYS}, or leave it empty.`;

export const creditTermsFormSchema = z.object({
  credit_days: z
    .string()
    .trim()
    .refine(
      (value) =>
        value === "" ||
        (/^\d{1,4}$/.test(value) && Number(value) <= MAX_CREDIT_DAYS),
      DAYS_MESSAGE,
    ),
  credit_limit_minor: z
    .number()
    .int()
    .nonnegative("Enter an amount of zero or more, or leave it empty.")
    .nullable(),
});
export type CreditTermsForm = z.infer<typeof creditTermsFormSchema>;

export type StoredTerms = {
  credit_days?: number | null;
  credit_limit_minor?: number | null;
};

export function creditTermsDefaults(terms: StoredTerms): CreditTermsForm {
  return {
    credit_days:
      terms.credit_days === null || terms.credit_days === undefined
        ? ""
        : String(terms.credit_days),
    credit_limit_minor: terms.credit_limit_minor ?? null,
  };
}

/** Only the keys that changed (the server keeps a key that is not sent; null clears it). Empty = nothing to save. */
export function creditTermsPatch(
  before: CreditTermsForm,
  after: CreditTermsForm,
): CreditTermsPayload {
  const patch: CreditTermsPayload = {};
  if (after.credit_days.trim() !== before.credit_days.trim())
    patch.credit_days =
      after.credit_days.trim() === "" ? null : Number(after.credit_days);
  if (after.credit_limit_minor !== before.credit_limit_minor)
    patch.credit_limit_minor = after.credit_limit_minor;
  return patch;
}

/** "1 day" / "30 days". */
export function daysText(days: number): string {
  return days === 1 ? "1 day" : `${days} days`;
}

/** The organization's limit policy; an older server that does not send it reads as "off". */
export function creditPolicyOf(organization: {
  credit_limit_policy?: string | null;
}): "off" | "warn" | "block" {
  const policy = organization.credit_limit_policy;
  return policy === "warn" || policy === "block" ? policy : "off";
}
