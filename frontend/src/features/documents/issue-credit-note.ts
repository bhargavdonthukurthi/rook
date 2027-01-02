import { requireCompanySnapshot } from "./issue-document-checks";
import { documentsApi } from "../../api/documents";
import type { ApiClient, RequestContext } from "../../api/client";
import type { Organization } from "../../api/contracts";
import { toDraft, type DocumentRow } from "./model";

/** Save the exact customer-facing PDF before applying the credit to an invoice. */
export async function issueCreditNoteWithPdf(
  api: ApiClient,
  context: RequestContext,
  organization: Organization,
  current: (context: RequestContext) => boolean,
  creditId: number,
) {
  const existing = await documentsApi.getAny(api, context, creditId);
  if (existing.kind !== "credit_note") throw new Error("This document is not a credit note.");
  if (existing.status === "approved") return existing;
  if (!["draft", "open", "pending_approval"].includes(existing.status)) throw new Error("This credit note cannot be issued from its current status.");
  requireCompanySnapshot(existing);

  const prepared = await documentsApi.prepareReference(api, context, creditId);
  if (prepared.kind !== "credit_note") throw new Error("This document is not a credit note.");
  const row: DocumentRow = { ...prepared, kind: "invoice" };
  const draft = toDraft(row, organization.currency);
  draft.status = "approved";
  draft.metaJson = { ...draft.metaJson, document_title: "CREDIT NOTE", document_type: "credit_note" };
  const { createDocumentIssuePdf } = await import("./pdf");
  const pdf = await createDocumentIssuePdf(organization, draft, context, current, undefined, row);
  await documentsApi.uploadPdf(api, context, creditId, pdf, row.reference, row.updated_at ?? row.created_at, row.content_revision);
  return documentsApi.statusAny(api, context, creditId, "approved");
}
