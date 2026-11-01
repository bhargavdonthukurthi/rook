const messages: Record<number, string> = {
  0: "Unable to connect. Check your connection and try again.",
  400: "Check the entered information.",
  401: "Your session has expired. Sign in again.",
  403: "You do not have permission to perform this action.",
  404: "The requested record was not found.",
  409: "This action conflicts with the current record. Reload and try again.",
  422: "Check the highlighted information.",
  429: "Too many requests. Wait a moment and try again.",
  502: "The server returned an unexpected response. Try again.",
  503: "The service is temporarily unavailable. Try again later.",
};
// Exact public messages only. Never render arbitrary detail/msg/input/context or provider exceptions.
const publicDetails = new Set([
  "An organization must keep at least one owner",
  "You cannot grant a role equal to or higher than your own",
  "You cannot manage a member whose role is equal to or higher than yours",
  "This account belongs to other organizations. Ask the user to reset their own password.",
  "No account found for this email. Ask an admin to add you to an organization first.",
  "User account is inactive",
  // Retail modules (price book, inventory, customer accounts, goods held): fixed, PII-free business-rule messages.
  "SKU or barcode is already used by another item",
  "A SKU or barcode in this file was taken by another change; nothing was imported",
  "This item has stock movements and cannot be deleted; archive it instead",
  "This item does not track stock; turn on stock tracking for it first",
  "The stock filter needs the inventory module",
  "Quantity of a stock-tracked item can have at most 3 decimal places",
  "This customer already has an opening balance; void it first to enter a new one",
  "This entry is already void",
  "paid_now_minor cannot be more than the sale total",
  "Could not allocate a free reference number; try again",
  "Description and unit cannot change once goods have been released",
  "Goods that have releases cannot be deleted; delete the releases first",
  "Nothing to update",
  "A line amount is too large",
  "The total amount is too large",
  "The amount must be greater than 0",
  "due_date cannot be before entry_date",
  "from cannot be after to",
  // Sales register (module sales): date range limits of GET /sales/summary.
  "The date range cannot be longer than 366 days",
  "Too many sales in this range; choose a shorter date range",
  // CSV exports (GET .../export): the 100,000-row limit.
  "This export has more than 100,000 rows; narrow the filters and try again",
  "Quantity must be a number",
  // Price lists (module price_book): fixed business-rule messages.
  "A price list with this name already exists",
  "This price list is archived; restore it to change its prices",
  "An archived price list cannot be assigned to a customer",
  "This price list is assigned to customers; unassign them or archive it instead",
  // Hardening: role-gated money and stock actions, and records that cannot be deleted or re-currencied.
  "Only an owner or admin can refund money with a return",
  "Only an owner or admin can record a return without lines while stock is tracked",
  "Only an owner or admin can record a stock adjustment",
  "This customer has account entries (sales, payments, returns or an opening balance) and cannot be deleted",
  "This customer has goods in the goods ledger and cannot be deleted",
  "The walk-in customer is a system customer and cannot be deleted",
  "The currency cannot be changed once the organization has customer account entries or price-book items",
  "This item is used on sales or invoices and cannot be deleted; archive it instead",
  // Cashier role and organization timezone.
  "Your organization role cannot perform this action",
  "A cashier can only record entries dated today",
  "A cashier can only record a return by lines; ask an owner or admin to record it by amount",
  "Unknown timezone; use an IANA name such as Asia/Kolkata or America/New_York",
  // Sales tax settings and lines.
  "The tax rate must be between 0 and 100",
  "The tax label must be at most 20 characters",
  // Customer credit limit (sale refused under the "block" policy) and its settings; bill number prefixes.
  "This sale would take the customer over their credit limit",
  "The credit limit policy must be off, warn or block",
  "The walk-in customer has no credit terms",
  "A bill number prefix must be 1 to 10 characters",
  "A bill number prefix can only use letters, numbers, - and /",
  "A bill number prefix must end with a letter, - or /",
  "The sales, receipt and return prefixes must all be different",
  "RF-, OB- and AD- are reserved for refunds, opening balances and adjustments",
  // Daily close: the day lock and the close rules (docs/retail-api-contract.md, "Reports and day close").
  "This day is closed; ask an owner or admin to reopen it",
  "This day is already closed",
  "This day is not closed",
  "You can only close today or an earlier day",
  "Enter the counted amount for at least one payment method",
  "A cashier can only see today's totals",
  // Closing a day while a sale or payment changed the figures (409): the person reviews and closes again.
  "A sale or payment for this day was just recorded or voided; review the totals and close the day again",
  // Quantity and stock rules, linked entries, and credit-terms writes (compare-and-set conflict, 409).
  "Quantity must be a finite number",
  "Quantity is out of range",
  "related_entry_id belongs to another customer",
  "These credit terms were just changed; reload and try again",
]);
// The sign rule of a stock movement. FastAPI reports it as a validation list entry ("Value error, a purchase must ..."),
// so the same anchored pattern is also applied to the `msg` of a 422 list entry (see ApiError.from).
const STOCK_SIGN =
  /^(?:Value error, )?an? (?:opening|purchase|return) must add stock \(a positive quantity\); use an adjustment to take stock out$/;
// Retail messages that carry one value (a SKU, a reference number, a quantity). Anchored patterns, never free text.
const publicDetailPatterns = [
  /^(SKU|Barcode) '[^'\n]{1,100}' is already used by another item$/,
  /^Reference number [A-Za-z0-9-]{1,40} is already in use$/,
  /^Cannot release \d+: only \d+ is still held$/,
  /^(from|to|date_from|date_to|as_of|date) must be a date in YYYY-MM-DD format$/,
  // A well-formed but impossible date: "to day 31 must be in range 1..28 for month 2 in year 2026".
  /^(from|to) (?:day|month|year) -?\d{1,6} must be in range \d{1,6}\.\.\d{1,6}(?: for month \d{1,2} in year \d{1,6})?$/,
  // "Your organization is not subscribed to the 'price_book' module": the module id is a short snake_case word.
  /^Your organization is not subscribed to the '[a-z][a-z_]{0,39}' module$/,
  // Module dependency: "Module 'inventory' requires: ['price_book']" (a sorted list of short snake_case module ids).
  /^Module '[a-z][a-z_]{0,39}' requires: \['[a-z][a-z_]{0,39}'(?:, '[a-z][a-z_]{0,39}')*\]$/,
  // Stock movement sign: "a purchase must add stock (a positive quantity); use an adjustment to take stock out".
  STOCK_SIGN,
];
/** The `msg` of a 422 validation-list entry that is the stock sign rule, else undefined. Nothing else is read from the list. */
function stockSignMessage(detail: unknown): string | undefined {
  if (!Array.isArray(detail)) return undefined;
  for (const entry of detail)
    if (
      entry &&
      typeof entry === "object" &&
      typeof (entry as { msg?: unknown }).msg === "string" &&
      STOCK_SIGN.test((entry as { msg: string }).msg)
    )
      return (entry as { msg: string }).msg;
  return undefined;
}
export class ApiError extends Error {
  readonly status: number;
  readonly fieldErrors: Readonly<Record<string, string>>;
  constructor(
    status: number,
    message?: string,
    fields: Record<string, string> = {},
    options?: ErrorOptions,
  ) {
    super(
      message ?? messages[status] ?? "The request failed. Please try again.",
      options,
    );
    this.name = "ApiError";
    this.status = status;
    this.fieldErrors = Object.freeze(fields);
  }
  static from(status: number, data: unknown): ApiError {
    const detail =
      data && typeof data === "object" && "detail" in data
        ? data.detail
        : undefined;
    const fields: Record<string, string> = {};
    if (status === 422 && Array.isArray(detail))
      for (const entry of detail) {
        if (!entry || !Array.isArray(entry.loc) || entry.loc[0] !== "body")
          continue;
        const parts = entry.loc.slice(1);
        if (
          !parts.length ||
          parts.some(
            (p: unknown) =>
              !(
                /^[a-zA-Z_][a-zA-Z_\d]*$/.test(String(p)) ||
                (typeof p === "number" && Number.isSafeInteger(p) && p >= 0)
              ) ||
              ["__proto__", "prototype", "constructor"].includes(String(p)),
          )
        )
          continue;
        const field = parts.join(".");
        fields[field] =
          entry.type === "missing"
            ? "This field is required."
            : entry.type === "string_too_short"
              ? "Enter a longer value."
              : entry.type === "string_too_long"
                ? "Enter a shorter value."
                : "Check this value.";
      }
    const text = typeof detail === "string" ? detail : stockSignMessage(detail);
    return new ApiError(
      status,
      text !== undefined &&
        (publicDetails.has(text) ||
          publicDetailPatterns.some((pattern) => pattern.test(text)))
        ? text.replace(/^Value error, /, "")
        : undefined,
      fields,
    );
  }
}
export function safeMessage(error: unknown): string {
  return error instanceof ApiError
    ? error.message
    : "Unable to complete this action. Please try again.";
}
export function staleRequest(): DOMException {
  return new DOMException("This request is no longer active.", "AbortError");
}
export function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
