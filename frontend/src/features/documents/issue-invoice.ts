import { requireCompanySnapshot } from "./issue-document-checks";
import { documentsApi } from "../../api/documents";
import type { ApiClient, RequestContext } from "../../api/client";
import type { Organization } from "../../api/contracts";
import { toDraft } from "./model";

/** Create the customer-facing PDF before issuing an invoice from its status controls. */
export async function issueInvoiceWithPdf(
  api: ApiClient,
  context: RequestContext,
  organization: Organization,
  current: (context: RequestContext) => boolean,
  invoiceId: number,
) {
  const existing = await documentsApi.get(api, context, invoiceId);
  if (existing.kind !== "invoice") throw new Error("This document is not an invoice.");
  if (["approved", "overdue", "partially_paid", "paid", "paid_retention"].includes(existing.status)) return existing;
  if (!["draft", "open", "pending_approval"].includes(existing.status)) {
    throw new Error("This invoice cannot be issued from its current status.");
  }

  requireCompanySnapshot(existing);

  const prepared = await documentsApi.prepareReference(api, context, invoiceId);
  if (prepared.kind !== "invoice") throw new Error("This document is not an invoice.");
  const row = { ...prepared, kind: "invoice" as const };
  const { createDocumentIssuePdf } = await import("./pdf");
  const pdf = await createDocumentIssuePdf(
    { ...organization, bank_details: row.bank_details }, { ...toDraft(row, organization.currency), status: "approved" }, context, current, undefined, row,
  );
  await documentsApi.uploadPdf(api, context, invoiceId, pdf, row.reference, row.updated_at ?? row.created_at, row.content_revision);
  return documentsApi.status(api, context, invoiceId, "approved");
}
