/** What the backend answers (409) when a template was saved by someone else after the caller loaded it. */
const TEMPLATE_STALE_DETAIL =
  "This template was changed elsewhere; reload it and try again";
/** What a person reads for that 409; the template editor offers "Reload latest" and "Save my copy" for it. */
export const TEMPLATE_CHANGED_MESSAGE =
  "This template was changed by someone else.";
/** What the backend answers (422) when a default is set for a category the template is not in. */
const TEMPLATE_CATEGORY_DETAIL = "This template is in another category";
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
  "This document is unavailable. Please contact the sender.",
  "Open and save this draft again to capture company details before issuing.",
  "Add at least one line item with a description before issuing.",
  "Add at least one line item with a description and a positive total before issuing.",
  "Review saved document amounts before opening this report.",
  "Review the saved document currency before opening this report.",
  "Tax can have at most 3 decimal places.",
  "Retention can have at most 3 decimal places.",
  "Percentage discount can have at most 3 decimal places.",
  "Item tax rate can have at most 3 decimal places.",
  "Tax rate can have at most 3 decimal places.",
  "The document's discount or tax allocation exceeds the supported limit.",
  "A fixed discount requires a nonzero document subtotal. Use an adjustment if needed.",
  "Share-link access settings need review before sending.",
  "Share-link permissions are invalid. Review the link in Share.",
  "This quotation's validity date needs review. Please contact the sender.",
  "Review the link's verification setting before saving.",
  "This portal link has expired or its expiry needs review.",
  "This statement is unavailable. Please contact the sender.",
  "Review the recurring schedule's payment due days before generating an invoice.",
  "Review the recurring schedule's tax rate before generating an invoice.",
  "Approve or complete this milestone before creating its invoice.",
  "The saved invoice needs review before creating a full credit note.",
  "Restore this project before billing a milestone.",
  "Use the milestone's assigned contract when creating its invoice.",
  "The quotation changed while preparing the project. Reload and try again.",
  "The saved document items need review before exporting.",
  "Review the saved quotation total before issuing.",
  "Review saved quotation pricing and totals before opening this report.",
  "Review the saved quotation currency before issuing.",
  "Review the saved quotation pricing mode before issuing.",
  "Review the saved quotation pricing mode before editing.",
  "Document metadata must be an object.",
  "Unknown quote pricing mode",
  "Review the saved quotation pricing mode before creating a revision.",
  "The saved quotation items need review before creating a revision.",
  "The saved quotation details need review before creating a revision.",
  "The document's financial amounts exceed the supported limit.",
  "Review the post-tax adjustments and their amounts.",
  "Rates-only quotations cannot include post-tax adjustments.",
  "Review the project currency before saving this amount.",
  "Project amount exceeds the supported limit.",
  "Set a valid organization currency before importing major-unit prices.",
  "Review the saved post-tax adjustments before exporting.",
  "Review the saved quotation pricing mode before comparing revisions.",
  "Review the saved quotation pricing mode before conversion.",
  "Review the saved quotation pricing mode before sharing.",
  "Review the saved quotation pricing mode before recording a decision.",
  "This quotation is unavailable. Please contact the sender.",
  "Review the organization currency before issuing this quotation.",
  "Search supports up to eight words and 256 bytes.",
  "This document's tax treatment needs accounting review before export.",
  "This online payment needs manual review.",
  "This payment is already linked to different customer credit. Review its history.",
  "Online checkout is unavailable for this currency until its payment scale is reviewed.",
  "Select and confirm the customer for this online payment surplus.",
  "The online payment currency or amount needs manual review.",
  "This document needs accounting export review. Use the document CSV and reconcile it before importing.",
  "Commercial details changed elsewhere. Reload the latest details before saving.",
  "The saved proforma no longer calculates to the same total. Review the source document before converting.",
  "The saved proforma financial breakdown changed. Review the source document before converting.",
  "This proforma is for a retention release. Review its source invoice and create the release through the retention workflow.",
  "A retention release cannot be copied while its original invoice is active. Review the original release before creating another.",
  "Issue and restore this proforma before emailing it.",
  "The issued proforma PDF is unavailable.",
  "An email attempt is still in progress. Check its status before trying again.",
  "A previous email may have been sent. Check delivery activity and confirm before starting a new attempt.",
  "This email may have been sent. Check delivery activity before starting a new attempt.",
  "The email outcome is uncertain. Check delivery activity and your mail provider before sending again.",
  "PDF storage is unavailable; no PDF was saved. Try again when storage is configured",
  "The issued quotation PDF is locked. Create a quotation revision to change it.",
  "The document changed while its PDF was being prepared. Reload and try again.",
  "Generate and save the quotation PDF before issuing this revision.",
  "This quotation revision has already been issued. Reopen it or create a revision.",
  "Internal approval is only available for an active, unissued quotation.",
  "Only the latest quotation revision can be issued.",
  "Issue the document before sharing it with a customer.",
  "Issue the invoice before sending it to a customer.",
  "A saved PDF is required before sending this document.",
  "Restore the document before sending it to a customer.",
  "Restore the document before sharing it with a customer.",
  "Reload the quotation before creating its PDF.",
  "Reload the document before creating its PDF.",
  "The issued document PDF is locked. Create a new document to change it.",
  "Generate and save the invoice PDF before issuing it.",
  "Issued invoices cannot be edited. Use a credit note or create a new invoice.",
  "Use the invoice issue action after saving its PDF.",
  "Create the invoice as a draft before issuing it.",
  "Set the quotation validity date before generating its PDF.",
  "Enter a valid quotation validity date.",
  "Item discount must be between 0 and 100 percent",
  "Item discounts can have at most 3 decimal places",
  "This Idempotency-Key was already used with a different request",
  "Payments can only be recorded on an active issued invoice with an outstanding balance",
  "Payments can only be allocated to active issued invoices with outstanding balances",
  "Payment amount must be at least one minor currency unit",
  "Each allocation must be at least one minor currency unit",
  "Allocate the entire payment; reusable customer advances are not yet available.",
  "Allocate the entire payment here; record any additional amount as a customer advance.",
  "Review the active retention release before reversing this application.",
  "The available credit changed. Reload and try again.",
  "The invoice outstanding balance changed. Reload and try again.",
  "The invoice must have the same customer and currency as the advance.",
  "Reverse all applications before reversing the advance receipt.",
  "A debit note must retain its original invoice, customer, currency, number and document type.",
  "The original invoice must be active and issued before issuing a debit note.",
  "Void the linked debit notes before voiding this invoice.",
  "Choose an active issued invoice for the debit note.",
  "Debit note numbering requires review.",
  "Enter a description, positive amount and valid tax percentage.",
  "The receipt date cannot be in the future.",
  "Restore the customer before recording an advance.",
  "Enter a valid credit amount.",
  "Select an active issued invoice with an outstanding balance.",
  "This advance has been reversed.",
  "Restore the active invoice before reversing this application.",
  "This record is under a legal hold.",
  "The credit exceeds the original invoice amount after existing credit notes.",
  "This credit exceeds the original invoice amount after existing credit notes.",
  "Select a saved customer before issuing a credit note with surplus.",
  "Restore the customer before creating reusable credit.",
  "Reverse the credit note's applications and refunds before voiding it.",
  "Void newer credit notes with reusable surplus first.",
  "Void the credit note and resolve its customer credit before reversing this payment.",
  "Void the credit note and resolve its customer credit before reversing this application.",
  "Void the originating credit note instead of reversing this credit directly.",
  "The refund date cannot be in the future.",
  "The refund date cannot precede the credit date.",
  "Enter a valid refund amount, date and method.",
  "Transfer and reverse the unapplied credit before reversing this split payment.",
  "This split payment has mixed or archived records and needs manual review.",
  "This split payment has unexpected balances and needs manual review.",
  "The payment changed or needs review. Reload it before importing.",
  "A saved customer is required to import this credit.",
  "Restore the customer before importing credit.",
  "Too many customer credit entries. Narrow the date range.",
  "Review the document tax rate before exporting.",
  "This accounting export only maps the UAE standard rate of 5%. Review the tax mapping before exporting.",
  "This customer credit has been reversed.",
  "The legacy payment changed and needs manual review.",
  "This split payment has unexpected allocations and needs manual review.",
  "This legacy payment needs manual review.",
  "The credit note must use the invoice customer or an explicitly confirmed customer for a one-time invoice.",
  "Too many documents to export. Narrow the date range or filters.",
  "Too many documents to export. Narrow the date range.",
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
  // Document templates (backend/app/document_templates.py): fixed business-rule messages, no template content in them.
  TEMPLATE_STALE_DETAIL,
  "A template with this name already exists",
  "You can keep up to 100 templates. Delete one to add another.",
  "A template with this id already exists",
  "Another template just became the default for this kind; reload and try again",
  "This template is for the other document type",
  TEMPLATE_CATEGORY_DETAIL,
  // Workforce timesheet & payroll period locks / schedule rules.
  "Period locked by approved payroll run",
  "Period locked: locked timesheets cannot be modified",
  "Period locked: locked timesheets cannot be deleted",
  "week_start must be a Monday",
  "week_start must be a Sunday",
]);
// A stale template (409) is worded for people instead of repeating the server's "reload it and try again".
const rewrittenDetails = new Map<string, string>([
  [
    "This Idempotency-Key was already used with a different request",
    "This request may already have been saved. Check the record before changing it or starting again.",
  ],
  [TEMPLATE_STALE_DETAIL, TEMPLATE_CHANGED_MESSAGE],
  [
    TEMPLATE_CATEGORY_DETAIL,
    "This template is for a different letter type. Change its letter type first.",
  ],
]);
// A template that fails the backend's structure check answers 422 with `detail` as a plain list of at most 10 strings
// ("rows[2].columns[0].widthPct must be a number from 5 to 100"; backend/app/template_validation.py). Each entry is a
// property path of the design plus one fixed sentence, so each is matched against this anchored pattern and nothing else is shown.
const TEMPLATE_PROBLEM =
  /^[A-Za-z0-9_$-]{1,60}(?:\.[A-Za-z0-9_$-]{1,60}|\[\d{1,4}\])* (?:is a data: link that is not an image|is an embedded image larger than \d{1,4} KB|must be an http\(s\) link or a relative path|is longer than \d{1,6} characters|must be a number from \d{1,3} to \d{1,3}|must be a list of 1 to \d{1,2} columns|must be one of [A-Za-z0-9_, ]{1,200}|can hold at most \d{1,4} rows \(got \d{1,6}\)|is nested more than \d{1,3} levels deep|must be (?:text|an object|a list|true or false|2)|is (?:not a known block type|required))$/;
// The sign rule of a stock movement. FastAPI reports it as a validation list entry ("Value error, a purchase must ..."),
// so the same anchored pattern is also applied to the `msg` of a 422 list entry (see ApiError.from).
const STOCK_SIGN =
  /^(?:Value error, )?an? (?:opening|purchase|return) must add stock \(a positive quantity\); use an adjustment to take stock out$/;
// A template over the backend's size limit: "schema must be at most 65536 bytes when serialized (got 70000)". Also a 422
// list entry (pydantic prefixes "Value error, "). Only the numbers vary; the part in brackets may be absent.
const TEMPLATE_SIZE =
  /^(?:Value error, )?schema must be at most \d{1,9} bytes(?: when serialized \(got \d{1,9}\))?$/;
// Retail messages that carry one value (a SKU, a reference number, a quantity). Anchored patterns, never free text.
const publicDetailPatterns = [
  /^Document #[1-9]\d{0,18} has unavailable financial data\. Review it before opening this report\.$/,
  /^Quotation #[1-9]\d{0,18} has unavailable pricing data\. Review it before opening this report\.$/,
  /^Internal approval by '(?:owner|admin)' is required before issuing this quotation\.$/,
  /^Document #[1-9]\d{0,18} needs accounting export review\. Use the document CSV and reconcile it before importing\.$/,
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
  TEMPLATE_SIZE,
];
// The only 422 list entries whose `msg` is ever shown: fixed rules whose text carries no user data.
const listedPatterns = [STOCK_SIGN, TEMPLATE_SIZE];
/** The `msg` of a 422 validation-list entry that is one of the fixed rules above, else undefined. Nothing else is read from the list. */
function listedMessage(detail: unknown): string | undefined {
  if (!Array.isArray(detail)) return undefined;
  for (const entry of detail)
    if (
      entry &&
      typeof entry === "object" &&
      typeof (entry as { msg?: unknown }).msg === "string" &&
      listedPatterns.some((pattern) =>
        pattern.test((entry as { msg: string }).msg),
      )
    )
      return (entry as { msg: string }).msg;
  return undefined;
}
/** The entries of a template validation list joined for one alert, or undefined when any entry is not a known sentence. */
function templateProblems(detail: unknown): string | undefined {
  if (!Array.isArray(detail) || detail.length === 0 || detail.length > 10)
    return undefined;
  if (!detail.every((entry) => typeof entry === "string" && TEMPLATE_PROBLEM.test(entry)))
    return undefined;
  return `This template has problems: ${(detail as string[]).join("; ")}.`;
}
export type StructuredPolicyDetail = {
  code:
    | "CAP_EXCEEDED"
    | "WEEK_CAP_EXCEEDED"
    | "OVERRIDE_REASON_REQUIRED"
    | "REST_DAY_RESTRICTED"
    | "POLICY_CHANGED"
    | "BACKFILL_CONFLICTS";
  date?: string;
  row_index?: number | null;
  field?: string;
  attempted_total?: number;
  max_allowed?: number;
  message: string;
};

function parseStructuredPolicyDetail(
  detail: unknown,
  status: number,
): StructuredPolicyDetail | undefined {
  if (!detail || typeof detail !== "object" || Array.isArray(detail))
    return undefined;
  const obj = detail as Record<string, unknown>;
  const code = obj.code;
  if (status === 409) {
    if (code === "POLICY_CHANGED") {
      return {
        code: "POLICY_CHANGED",
        row_index: null,
        message:
          "The working-hours policy changed while this dialog was open. Review the updated schedule before saving again.",
      };
    }
    if (code === "BACKFILL_CONFLICTS") {
      return {
        code: "BACKFILL_CONFLICTS",
        row_index: null,
        message:
          "Ambiguous or overlapping compensation records must be reviewed before initializing policy history.",
      };
    }
    return undefined;
  }
  if (
    code !== "CAP_EXCEEDED" &&
    code !== "WEEK_CAP_EXCEEDED" &&
    code !== "OVERRIDE_REASON_REQUIRED" &&
    code !== "REST_DAY_RESTRICTED"
  )
    return undefined;
  const date =
    typeof obj.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(obj.date)
      ? obj.date
      : undefined;
  const row_index =
    typeof obj.row_index === "number" &&
    Number.isInteger(obj.row_index) &&
    obj.row_index >= 0
      ? obj.row_index
      : null;
  const attempted_total =
    typeof obj.attempted_total === "number" &&
    Number.isFinite(obj.attempted_total)
      ? obj.attempted_total
      : undefined;
  const max_allowed =
    typeof obj.max_allowed === "number" && Number.isFinite(obj.max_allowed)
      ? obj.max_allowed
      : undefined;
  const field =
    typeof obj.field === "string" &&
    /^[a-zA-Z0-9_.[\]]{1,64}$/.test(obj.field)
      ? obj.field
      : undefined;
  const at = date ? ` on ${date}` : "";
  const message =
    code === "REST_DAY_RESTRICTED"
      ? `Rest-day logging is turned off by workspace policy${at}.`
      : code === "OVERRIDE_REASON_REQUIRED"
        ? `Exceeds configured limit${max_allowed != null ? ` (${max_allowed}h)` : ""}${at}. Provide an override reason to save.`
        : code === "WEEK_CAP_EXCEEDED"
          ? `Weekly total${attempted_total != null ? ` of ${attempted_total}h` : ""} exceeds maximum allowed limit${max_allowed != null ? ` of ${max_allowed}h` : ""}.`
          : `Daily total${attempted_total != null ? ` of ${attempted_total}h` : ""}${at} exceeds maximum allowed limit${max_allowed != null ? ` of ${max_allowed}h` : ""}.`;
  return {
    code,
    date,
    row_index,
    field,
    attempted_total,
    max_allowed,
    message,
  };
}

export class ApiError extends Error {
  readonly status: number;
  readonly fieldErrors: Readonly<Record<string, string>>;
  readonly structuredDetail?: StructuredPolicyDetail;
  readonly requestId?: string;
  readonly retryAfterSeconds?: number;
  constructor(
    status: number,
    message?: string,
    fields: Record<string, string> = {},
    options?: ErrorOptions,
    requestId?: string,
    structuredDetail?: StructuredPolicyDetail,
    retryAfterSeconds?: number,
  ) {
    super(
      message ?? messages[status] ?? "The request failed. Please try again.",
      options,
    );
    this.name = "ApiError";
    this.status = status;
    this.fieldErrors = Object.freeze(fields);
    this.structuredDetail = structuredDetail;
    this.requestId = requestId;
    this.retryAfterSeconds = retryAfterSeconds;
  }
  static from(
    status: number,
    data: unknown,
    requestId?: string,
    retryAfterSeconds?: number,
  ): ApiError {
    const detail =
      data && typeof data === "object" && "detail" in data
        ? data.detail
        : undefined;
    const fields: Record<string, string> = {};
    if (status === 422 || status === 409) {
      const policyDetail = parseStructuredPolicyDetail(detail, status);
      if (policyDetail) {
        return new ApiError(
          status,
          policyDetail.message,
          fields,
          undefined,
          requestId,
          policyDetail,
        );
      }
    }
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
    const problems = status === 422 ? templateProblems(detail) : undefined;
    if (problems !== undefined)
      return new ApiError(status, problems, fields, undefined, requestId);
    const text = typeof detail === "string" ? detail : listedMessage(detail);
    return new ApiError(
      status,
      text !== undefined &&
        (publicDetails.has(text) ||
          publicDetailPatterns.some((pattern) => pattern.test(text)))
        ? (rewrittenDetails.get(text) ?? text.replace(/^Value error, /, ""))
        : undefined,
      fields,
      undefined,
      requestId,
      undefined,
      retryAfterSeconds,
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
