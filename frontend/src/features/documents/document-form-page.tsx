import {
  useParams,
  useLocation,
  useSearchParams,
} from "react-router-dom";
import { FormPage } from "../../layouts";
import { LoadingState, ErrorState } from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useTaxes } from "../../api/resource-hooks";
import { useDocument } from "./hooks";
import { newDocument, toDraft, duplicateDocument } from "./model";
import { DocumentEditor } from "./document-editor";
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
  if (!valid) return <ErrorState description="Invalid document identifier." />;
  if ((id !== null && query.isPending) || taxes.isPending)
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
    // An organization with a default template starts the document from it (copied, not linked). Without one the
    // document starts exactly as before: no stored design, the organization's default page layout.
    const start = resolveInitialTemplate(organization, kind);
    if (start.source === "library") {
      initial.metaJson = {
        ...initial.metaJson,
        template_customization: start.config,
        ...(start.templateRef ? { [TEMPLATE_REF_KEY]: start.templateRef } : {}),
      };
      initial.hideTableHeaders = start.config.hideTableHeaders;
      initial.showSubtotal = start.config.showSubtotal;
      if (start.pdfLayout) initial.pdfLayout = start.pdfLayout;
    } else if (typeof organization.default_pdf_template === "string")
      initial.pdfLayout = organization.default_pdf_template;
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
