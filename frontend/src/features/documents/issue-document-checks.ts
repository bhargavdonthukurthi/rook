import { ApiError } from "../../api/errors";
import type { AnyDocumentRow } from "./model";

/** Match the issue API before assigning a reference, rendering, or uploading a PDF. */
export function requireCompanySnapshot(row: AnyDocumentRow): void {
  const snapshot = row.company_snapshot_json;
  if (!snapshot || snapshot.snapshot_version !== 1 || snapshot.id !== row.org_id ||
      typeof snapshot.name !== "string" || !snapshot.name.trim()) {
    throw new ApiError(422, "Open and save this draft again to capture company details before issuing.");
  }
}
