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
  "Quantity must be a number",
]);
// Retail messages that carry one value (a SKU, a reference number, a quantity). Anchored patterns, never free text.
const publicDetailPatterns = [
  /^(SKU|Barcode) '[^'\n]{1,100}' is already used by another item$/,
  /^Reference number [A-Za-z0-9-]{1,40} is already in use$/,
  /^Cannot release \d+: only \d+ is still held$/,
  /^(from|to|date_from|date_to) must be a date in YYYY-MM-DD format$/,
];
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
    return new ApiError(
      status,
      typeof detail === "string" &&
        (publicDetails.has(detail) ||
          publicDetailPatterns.some((pattern) => pattern.test(detail)))
        ? detail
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
