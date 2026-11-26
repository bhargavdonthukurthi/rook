import { useEffect } from "react";
import { useForm, useWatch, type Control } from "react-hook-form";
import { InlineAlert, MoneyText, RHFCheckbox } from "../../design-system";
import { useCreditCheck } from "../../api/accounts";
import { entryTotals, type TaxContext } from "./model";
import type { SaleForm } from "./schemas";
import { useDebounced } from "./use-debounced";

/** How long typing must pause before the credit check is sent. */
const CHECK_DELAY_MS = 300;

/**
 * What the notice tells the sale dialog: is Save blocked by the credit limit, did an owner / admin allow it anyway, and is the
 * answer still on its way (`checking`: only for a role that cannot override under "block", so Save waits for the check).
 */
export type CreditState = {
  blocked: boolean;
  override: boolean;
  checking: boolean;
};
export const NO_CREDIT_BLOCK: CreditState = {
  blocked: false,
  override: false,
  checking: false,
};

/**
 * The credit-limit notice under the sale summary (docs/retail-api-contract.md, "Credit terms and limits"). It watches the
 * form for the part of the sale NOT paid now, asks the server (debounced) what that does to the customer's balance, and
 * says so in plain words. `warn`: a notice only. `block`: Save is refused for everyone but an owner or admin, who get an
 * "Allow this sale anyway" box that sends `override_credit_limit`. The server decides in the end, so a slow or failed check
 * never blocks the button on its own.
 */
export function CreditNotice({
  control,
  tax,
  currency,
  customerId,
  customerName,
  policy,
  canOverride,
  onChange,
}: {
  control: Control<SaleForm>;
  tax: TaxContext | null;
  currency: string;
  /** The customer being sold to; null before one is picked, and for the walk-in customer (who has no credit). */
  customerId: number | null;
  customerName: string;
  policy: "warn" | "block";
  canOverride: boolean;
  onChange: (state: CreditState) => void;
}) {
  const [mode, lines, amount, paidNow, rate, billDiscount, billDiscIsPercent] =
    useWatch({
      control,
      name: [
        "mode",
        "lines",
        "amount_minor",
        "paid_now_minor",
        "tax_rate_milli",
        "bill_discount_value",
        "bill_discount_is_percent",
      ],
    });
  const totals = entryTotals(
    {
      mode: mode ?? "lines",
      lines: lines ?? [],
      amount_minor: amount ?? null,
      tax_rate_milli: rate ?? null,
      bill_discount_value: billDiscount ?? null,
      bill_discount_is_percent: billDiscIsPercent !== false,
    },
    tax,
  );
  const onCredit = Math.max(0, (totals?.total_minor ?? 0) - (paidNow ?? 0));
  const settled = useDebounced(onCredit, CHECK_DELAY_MS);
  const check = useCreditCheck(customerId, settled);
  // Only an answer for the amount on screen counts; a customer without a limit has `limit_minor` null.
  const over =
    customerId !== null &&
    settled === onCredit &&
    check.data !== undefined &&
    check.data.limit_minor !== null &&
    check.data.over_by_minor > 0
      ? check.data
      : null;
  const blocked = over !== null && policy === "block";
  // The 300 ms wait and the request itself: until the answer for this amount is in, the sale may still turn out to be over the limit.
  const waiting =
    customerId !== null &&
    onCredit > 0 &&
    (settled !== onCredit || check.isFetching);
  const checking = policy === "block" && !canOverride && waiting;

  // The owner / admin's "allow anyway" box is its own tiny form: it is not part of the sale.
  const allow = useForm<{ allow: boolean }>({
    defaultValues: { allow: false },
  });
  const allowed = useWatch({ control: allow.control, name: "allow" });
  const override = blocked && canOverride && allowed;
  // The tick belongs to one customer and one overage: another customer or amount starts unticked.
  const overBy = over?.over_by_minor ?? null;
  const { reset: resetAllow } = allow;
  useEffect(() => {
    resetAllow({ allow: false });
  }, [customerId, overBy, resetAllow]);
  useEffect(() => {
    onChange({ blocked, override, checking });
  }, [blocked, override, checking, onChange]);
  useEffect(() => () => onChange(NO_CREDIT_BLOCK), [onChange]);

  if (over === null) return null;
  const sentence = (
    <>
      This sale takes {customerName || "the customer"} over their credit limit
      by <MoneyText minor={over.over_by_minor} currency={currency} />.
    </>
  );
  if (!blocked)
    return (
      <InlineAlert tone="warning" title="Over credit limit">
        {sentence} The sale will still be recorded.
      </InlineAlert>
    );
  // The checkbox sits outside the alert, so changing it never re-announces the alert.
  return (
    <>
      <InlineAlert
        tone={canOverride ? "warning" : "error"}
        title="Over credit limit"
      >
        {sentence}{" "}
        {canOverride
          ? "Tick the box to allow it, or take part of it as Paid now."
          : "Take part of it as Paid now, or ask an owner or admin to allow it. Saving is turned off until then."}
      </InlineAlert>
      {canOverride && (
        <RHFCheckbox
          control={allow.control}
          name="allow"
          label="Allow this sale anyway"
          hint="Records the sale over the limit and notes the override in the activity log."
        />
      )}
    </>
  );
}
