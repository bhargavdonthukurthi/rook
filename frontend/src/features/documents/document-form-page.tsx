import {
  useParams,
  useLocation,
  useSearchParams,
} from "react-router-dom";
import { FormPage } from "../../layouts";
import { LoadingState, ErrorState } from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useTaxes } from "../../api/resource-hooks";
import { useDocumentTemplates } from "../../api/document-templates";
import { useDocument } from "./hooks";
import { newDocument, toDraft, duplicateDocument } from "./model";
import { DocumentEditor } from "./document-editor";
import {
  LAYOUT_SNAPSHOT_KEY,
  layoutSnapshot,
} from "./templates/document-design";
import {
  TEMPLATE_REF_KEY,
  resolveInitialTemplate,
} from "./templates/template-model";
import { safeMessage } from "../../api/errors";
export default function DocumentFormPage() {
  const { documentId } = useParams();
  const location = useLocation();
  const [search] = useSearchParams();
  const { context, organization } = useWorkspace();
  const kind = location.pathname.includes("/quotes") ? "quote" : "invoice";
  const id = documentId && documentId !== "new" ? Number(documentId) : null;
  const valid = id === null || (Number.isSafeInteger(id) && id > 0);
  const query = useDocument(valid ? id : null);
  const taxes = useTaxes();
  // A new document starts from the organization's default template, so wait for the list. A list that fails to load
  // is not a reason to block the document: it then starts from the built-in design.
  const templates = useDocumentTemplates();
  if (!valid) return <ErrorState description="Invalid document identifier." />;
  if ((id !== null && query.isPending) || taxes.isPending || (id === null && templates.loading))
    return (
      <FormPage
        title="Opening document"
        onSubmit={(e) => e.preventDefault()}
        saveActions={null}
      >
        <LoadingState />
      </FormPage>
    );
  if (query.isError || taxes.isError)
    return (
      <ErrorState
        description={safeMessage(query.error ?? taxes.error)}
        onRetry={() => {
          void query.refetch();
          void taxes.refetch();
        }}
      />
    );
  if (query.data && query.data.kind !== kind)
    return (
      <ErrorState description="Document kind does not match this route." />
    );
  let initial = query.data
    ? toDraft(query.data, organization.currency)
    : newDocument(organization, kind);
  const duplicate = search.get("duplicate") === "1";
  if (duplicate) initial = duplicateDocument(initial);
  else if (!query.data) {
    initial.taxPercent = taxes.data?.find((t) => t.is_default)?.percent ?? 0;
    // A new document starts from a canvas design, copied (not linked): the organization's default template when it set
    // one, otherwise the built-in default design of the kind in its brand colour.
    const start = resolveInitialTemplate(organization, kind, templates.library);
    const snapshot = layoutSnapshot(start.layoutSchemaV2);
    initial.metaJson = {
      ...initial.metaJson,
      template_customization: start.config,
      ...(start.templateRef ? { [TEMPLATE_REF_KEY]: start.templateRef } : {}),
      ...(snapshot ? { [LAYOUT_SNAPSHOT_KEY]: snapshot } : {}),
    };
    initial.hideTableHeaders = start.config.hideTableHeaders;
    initial.showSubtotal = start.config.showSubtotal;
    if (start.pdfLayout) initial.pdfLayout = start.pdfLayout;
  }
  return (
    <DocumentEditor
      key={`${context.generation}:${context.orgId}:${id ?? "new"}:${duplicate}`}
      initial={initial}
      current={duplicate ? undefined : query.data}
      taxes={taxes.data ?? []}
      initialClientId={Number(search.get("clientId")) || undefined}
    />
  );
}
