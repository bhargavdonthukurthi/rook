import type { ApiClient, RequestContext } from "../../api/client";
import { ApiError } from "../../api/errors";
import { documentsApi } from "../../api/documents";
import { effectiveCurrency, type AnyDocumentRow } from "./model";
import { isRatesOnly } from "../../domain/quote-pricing";

/** Keep the explicit internal-review step in both existing dispatch UIs. The server
 * remains authoritative for role, tenant, revision and issuance eligibility. */
export async function prepareQuoteForDispatch(
  api: ApiClient,
  context: RequestContext,
  row: AnyDocumentRow,
  organizationCurrency: string,
): Promise<AnyDocumentRow> {
  if (row.kind === "quote" && (row.quote_pricing_valid === false || row.quote_pricing_valid === 0)) {
    throw new ApiError(422, "Review the saved quotation pricing mode before sharing.");
  }
  if (row.kind !== "quote" || row.issued_at) return row;
  if (row.archived_at || !row.is_latest_revision || !["draft", "open", "pending_approval", "changes_requested"].includes(row.status)) {
    throw new ApiError(409, "This quotation revision is not available to send or share.");
  }
  const policy = await documentsApi.getApprovalPolicy(api, context);
  if (policy.enabled && row.total_minor == null) {
    throw new ApiError(422, "Review the saved quotation total before issuing.");
  }
  const required = policy.enabled && (
    isRatesOnly(row.kind, row.meta_json) ||
    effectiveCurrency(row, organizationCurrency).trim().toUpperCase() !== organizationCurrency.trim().toUpperCase() ||
    (row.total_minor != null && row.total_minor >= policy.threshold_minor)
  );
  if (required) {
    const history = await documentsApi.listRevisions(api, context, row.id);
    const latestDecision = history.internal_approvals.find((entry) =>
      entry.document_id === row.id && entry.revision_number === row.revision_number && !entry.invalidated_at,
    );
    const approved = latestDecision?.decision === "approved";
    if (!approved) throw new ApiError(422, "Submit this quotation for internal approval before sending or sharing.");
  }
  return documentsApi.issueQuote(api, context, row.id, row.due_date?.trim() || undefined);
}
