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
]);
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
      typeof detail === "string" && publicDetails.has(detail)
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
