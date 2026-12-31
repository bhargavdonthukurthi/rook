import { useState } from "react";
import {
  useParams,
  useLocation,
  useSearchParams,
} from "react-router-dom";
import { FormPage } from "../../layouts";
import { LoadingState, ErrorState } from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useTaxes } from "../../api/resource-hooks";
import {
  useClientTemplateDefaults,
  useDocumentTemplates,
} from "../../api/document-templates";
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
  startFromTemplate,
} from "./templates/template-model";
import { clientDefaultItem } from "./templates/use-client-default-design";
import { safeMessage } from "../../api/errors";
import { orgCalendarDate } from "../../domain/dates";
export default function DocumentFormPage() {
  const { documentId } = useParams();
  const location = useLocation();
  const [search] = useSearchParams();
  const { context, organization, modules, role } = useWorkspace();
  const kind = location.pathname.includes("/quotes") ? "quote" : "invoice";
  const id = documentId && documentId !== "new" ? Number(documentId) : null;
  const valid = id === null || (Number.isSafeInteger(id) && id > 0);
  const query = useDocument(valid ? id : null);
  const taxes = useTaxes();
  // A new document starts from the organization's default template, so wait for the list. A list that fails to load
  // is not a reason to block the document: it then starts from the built-in design.
  const templates = useDocumentTemplates();
  // A new document opened for a customer (`?clientId=`) starts from that customer's default template when it has one.
  const duplicateRequested = search.get("duplicate") === "1";
  const startClientId = Number(search.get("clientId")) || null;
  const clientDefaults = useClientTemplateDefaults(
    startClientId,
    id === null && !duplicateRequested,
  );
  // Only the FIRST answer is waited for: a later refetch (an errored query starts over when the form asks again) must never
  // swap the open form for the loading state.
  const [clientWaitOver, setClientWaitOver] = useState(false);
  if (!clientDefaults.isLoading && !clientWaitOver) setClientWaitOver(true);
  if (!valid) return <ErrorState description="Invalid document identifier." />;
  if (
    (id !== null && query.isPending) ||
    taxes.isPending ||
    (id === null && templates.loading) ||
    // Waits for the customer's defaults, but a request that fails never blocks the document.
    (id === null &&
      !duplicateRequested &&
      clientDefaults.isLoading &&
      !clientWaitOver)
  )
    return (
      <FormPage
        title="Opening document"
        onSubmit={(e) => e.preventDefault()}
        saveActions={null}
      >
        <LoadingState />
      </FormPage>
    );
  if ((id !== null && query.isError && !query.data) || (taxes.isError && !taxes.data))
    return (
      <ErrorState
        description={safeMessage((id !== null && !query.data ? query.error : undefined) ?? taxes.error)}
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
  if (query.data?.kind === "quote" && (query.data.quote_pricing_valid === false || query.data.quote_pricing_valid === 0))
    return <ErrorState title="Quotation needs review" description="Its saved pricing mode cannot be read. Ask an administrator to review the original data before editing or duplicating it." />;
  let startedFromClient = false;
  let initial = query.data
    ? toDraft(query.data, organization.currency)
    : newDocument(organization, kind, orgCalendarDate(organization.timezone).date);
  const duplicate = search.get("duplicate") === "1";
  if (duplicate) initial = duplicateDocument(initial, orgCalendarDate(organization.timezone).date);
  else if (!query.data) {
    initial.taxPercent = taxes.data?.find((t) => t.is_default)?.percent ?? 0;
    // A new document starts from a canvas design, copied (not linked): the organization's default template when it set
    // one, otherwise the built-in default design of the kind in its brand colour.
    // Precedence: the customer's default template, then the organization's, then the built-in design.
    const capabilityContext = { modules, organization, role };
    const clientItem = clientDefaultItem(
      templates.library,
      kind,
      clientDefaults.data?.[kind],
      capabilityContext,
    );
    const start = clientItem
      ? startFromTemplate(organization, clientItem)
      : resolveInitialTemplate(
          organization,
          kind,
          templates.library,
          null,
          capabilityContext,
        );
    startedFromClient = !!clientItem;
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
      initialNotice={duplicate && query.data?.kind === "invoice" && query.data.meta_json.retention_release_for_invoice_id
        ? "This is an independent invoice, not a retention claim. The original invoice keeps its reservation; review the items to avoid billing twice."
        : duplicate && query.data?.kind === "invoice" && (query.data.meta_json.source_quote_id || query.data.meta_json.source_rates_quote_id)
          ? "This copy is a new draft and is not linked to the original quotation. The original invoice keeps its quotation link."
          : undefined}
      taxes={taxes.data ?? []}
      refreshWarning={query.isRefetchError || taxes.isRefetchError
        ? "The document or tax settings could not be refreshed. Your edits remain here; check the latest information before saving."
        : undefined}
      onRetryRefresh={() => {
        if (query.isRefetchError) void query.refetch();
        if (taxes.isRefetchError) void taxes.refetch();
      }}
      initialClientId={Number(search.get("clientId")) || undefined}
      clientDefaultDesign={
        id === null && !duplicate ? { startedFromClient } : undefined
      }
    />
  );
}
