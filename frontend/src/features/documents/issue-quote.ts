import { requireCompanySnapshot } from "./issue-document-checks";
import { documentsApi } from "../../api/documents";
import type { ApiClient, RequestContext } from "../../api/client";
import type { Organization } from "../../api/contracts";
import { toDraft } from "./model";

/** Prepare the customer-facing file before issuing a quotation from its detail or pipeline. */
export async function issueQuoteWithPdf(
  api: ApiClient,
  context: RequestContext,
  organization: Organization,
  current: (context: RequestContext) => boolean,
  quoteId: number,
) {
  const existing = await documentsApi.get(api, context, quoteId);
  if (existing.kind !== "quote") throw new Error("This document is not a quotation.");
  if (existing.issued_at) return documentsApi.issueQuote(api, context, quoteId);

  requireCompanySnapshot(existing);

  const prepared = await documentsApi.prepareReference(api, context, quoteId);
  if (prepared.kind !== "quote") throw new Error("This document is not a quotation.");
  const row = { ...prepared, kind: "quote" as const };
  const { createDocumentIssuePdf } = await import("./pdf");
  const pdf = await createDocumentIssuePdf(
    organization, { ...toDraft(row, organization.currency), status: "open" }, context, current, undefined, row,
  );
  await documentsApi.uploadPdf(api, context, quoteId, pdf, row.reference, row.updated_at ?? row.created_at, row.content_revision);
  return documentsApi.issueQuote(api, context, quoteId);
}
