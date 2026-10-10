import {
  useParams,
  useLocation,
  useSearchParams,
  Link,
} from "react-router-dom";
import { FormPage } from "../../layouts";
import { LoadingState, ErrorState } from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useTaxes } from "../../api/resource-hooks";
import { useDocument } from "./hooks";
import { newDocument, toDraft, duplicateDocument } from "./model";
import { DocumentEditor } from "./document-editor";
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
    if (typeof organization.default_pdf_template === "string")
      initial.pdfLayout = organization.default_pdf_template;
  }
  return (
    <>
      <Link
        to={`/org/${context.orgId}/${kind === "quote" ? "quotes" : "invoices"}`}
      >
        Documents
      </Link>
      <DocumentEditor
        key={`${context.generation}:${context.orgId}:${id ?? "new"}:${duplicate}`}
        initial={initial}
        current={duplicate ? undefined : query.data}
        taxes={taxes.data ?? []}
        initialClientId={Number(search.get("clientId")) || undefined}
      />
    </>
  );
}
