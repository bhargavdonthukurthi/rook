/**
 * Shared customer-facing quotation revision formatter.
 *
 * Stored `documents.revision_number` starts at 1 for the original quotation:
 *   stored 1 -> "Original" (or omitted beside references)
 *   stored 2 -> "Rev 1"
 *   stored 3 -> "Rev 2"
 *
 * Always pass raw stored values into these helpers; never subtract twice.
 */
function normalizeStoredRevision(stored: number | null | undefined): number {
  return typeof stored === "number" && Number.isFinite(stored)
    ? Math.trunc(stored)
    : 1;
}

export function formatQuoteRevision(stored: number | null | undefined): string {
  const n = normalizeStoredRevision(stored);
  return n <= 1 ? "Original" : `Rev ${n - 1}`;
}

export function formatQuoteRevisionLong(
  stored: number | null | undefined,
): string {
  const n = normalizeStoredRevision(stored);
  return n <= 1 ? "Original" : `Revision ${n - 1}`;
}

export function formatQuoteRevisionBadge(
  stored: number | null | undefined,
): string | null {
  const n = normalizeStoredRevision(stored);
  return n <= 1 ? null : `Rev ${n - 1}`;
}

export function quoteRevisionFilenameSuffix(
  stored: number | null | undefined,
): string {
  const n = normalizeStoredRevision(stored);
  return n <= 1 ? "" : `-rev${n - 1}`;
}
