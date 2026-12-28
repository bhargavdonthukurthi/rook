import { useState, useCallback, useRef, useEffect } from "react";
import {
  useLocation,
  useParams,
  useSearchParams,
  useNavigate,
  Link,
} from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Button,
  ErrorState,
  LoadingState,
  InlineAlert,
  StatusBadge,
} from "../../design-system";
import { DetailPage } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { canEditNonRetail } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { queryKey } from "../../auth/session";
import { useTaxes } from "../../api/resource-hooks";
import { clientsApi } from "../../api/clients";
import { projectsApi } from "../../api/projects";
import { safeMessage } from "../../api/errors";
import { orgCalendarDate } from "../../domain/dates";
import type { DocumentDraft } from "../../domain/document";
import { useDocument, useInvalidateDocuments } from "../documents/public";
import { DocumentEditor } from "../documents/public";
import { type DocumentRow } from "../documents/public";
import {
  quoteInvoiceDraft,
  invoiceEditorDraft,
  milestoneInvoiceDraft,
  retentionDraft,
  milestoneEligible,
  retentionEligible,
  LinkedInvoiceWorkflow,
} from "./model";
export default function LinkedInvoicePage() {
  const { sourceId } = useParams();
  const location = useLocation();
  const [search] = useSearchParams();
  const { context, role } = useWorkspace();
  const workflow = location.pathname.includes("/linked/quote/")
    ? "quote"
    : location.pathname.includes("/linked/milestone/")
      ? "milestone"
      : "retention";
  const id = Number(sourceId),
    projectId = Number(search.get("projectId"));
  if (!canEditNonRetail(role))
    return <ErrorState description="Editing access is required." />;
  if (
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    (workflow === "milestone" &&
      (!Number.isSafeInteger(projectId) || projectId <= 0))
  )
    return <ErrorState description="Invalid source identifier." />;
  return (
    <LinkedSource
      key={JSON.stringify([context, workflow, id, projectId])}
      id={id}
      projectId={projectId}
      workflow={workflow}
      reference={search.get("reference") ?? ""}
    />
  );
}
function LinkedSource({
  id,
  projectId,
  workflow,
  reference,
}: {
  id: number;
  projectId: number;
  workflow: "quote" | "milestone" | "retention";
  reference: string;
}) {
  const { store } = useAuth();
  const { context, organization, modules } = useWorkspace();
  const source = useDocument(workflow === "milestone" ? null : id);
  const taxes = useTaxes();
  const project = useQuery({
    queryKey: queryKey(context, "project", projectId),
    queryFn: ({ signal }) =>
      projectsApi.get(store.api, context, projectId, signal),
    enabled: workflow === "milestone",
    retry: false,
  });
  const clientId = project.data?.client_id;
  const clients = useQuery({
    queryKey: queryKey(context, "clients", "detail", clientId),
    queryFn: ({ signal }) => clientsApi.search(store.api, context, { id: clientId ?? undefined, include_archived: true, limit: 1 }, signal),
    enabled: workflow === "milestone" && modules.includes("clients") && !!clientId,
    retry: false,
  });
  const milestones = useQuery({
    queryKey: queryKey(context, "milestones", projectId),
    queryFn: ({ signal }) =>
      projectsApi.milestones(store.api, context, projectId, signal),
    enabled: workflow === "milestone",
    retry: false,
  });
  const relevant =
    workflow === "milestone"
      ? [
          project,
          milestones,
          taxes,
          ...(modules.includes("clients") && clientId ? [clients] : []),
        ]
      : [source, taxes];
  // Freeze initialization for this keyed source lifetime. A refresh cannot replace
  // the live editor/controller or re-run entry predicates against a committed claim.
  const [initialized, initialize] = useState<{
    initial: DocumentDraft;
    taxes: Parameters<typeof DocumentEditor>[0]["taxes"];
    link: (saved: DocumentRow) => Promise<unknown>;
  } | null>(null);
  const [enteredAt] = useState(() => Date.now());
  const failed = relevant.find((q) => q.isError);
  if (!initialized) {
    // Cached data is not an eligibility check for a fresh/stale URL entry.
    if (relevant.some((q) => q.isPending || q.isFetching))
      return (
        <DetailPage title="Opening billing editor">
          <LoadingState />
        </DetailPage>
      );
    if (failed)
      return (
        <ErrorState
          description={safeMessage(failed.error)}
          onRetry={() => relevant.forEach((q) => void q.refetch())}
        />
      );
    let initial: DocumentDraft;
    let link: (saved: DocumentRow) => Promise<unknown>;
    if (workflow === "milestone") {
      const m = milestones.data?.find((m) => m.id === id),
        p = project.data;
      if (!m || !p) return <ErrorState description="Milestone unavailable." />;
      if (!milestoneEligible(m))
        return (
          <DetailPage title="Milestone billing unavailable">
            <InlineAlert tone="info">
              Milestone is not Approved. Its current status is {m.status}.
            </InlineAlert>
            <StatusBadge domain="milestone" value={m.status} />
            {m.invoice_id && (
              <Link to={`/org/${context.orgId}/invoices/${m.invoice_id}`}>
                Open existing invoice
              </Link>
            )}
            <Link to={`/org/${context.orgId}/projects/${p.id}`}>
              Open source project
            </Link>
          </DetailPage>
        );
      initial = milestoneInvoiceDraft(
        organization,
        p,
        m,
        clients.data?.data[0],
        orgCalendarDate(organization.timezone).date,
      );
      link = (saved) =>
        projectsApi.saveMilestone(
          store.api,
          context,
          p.id,
          {
            title: m.title,
            billing_percentage: m.billing_percentage,
            amount: m.amount,
            status: "Invoiced",
            invoice_id: saved.id,
            meta_json: m.meta_json,
          },
          m.id,
        );
    } else {
      const row = source.data;
      if (!row || row.kind !== (workflow === "quote" ? "quote" : "invoice"))
        return (
          <ErrorState description="Source kind does not match this workflow." />
        );
      if (workflow === "quote") {
        if (row.status !== "approved")
          return (
            <DetailPage title="Quote billing unavailable">
              <InlineAlert tone="info">
                Approve this quote before creating an invoice.
              </InlineAlert>
              <StatusBadge domain="quote" value={row.status} />
              <Link to={`/org/${context.orgId}/quotes/${row.id}`}>
                Open source quote
              </Link>
            </DetailPage>
          );
        initial = quoteInvoiceDraft(row, organization.currency, reference, orgCalendarDate(organization.timezone).date);
        // The invoice carries its source quotation in its saved metadata.
        link = async () => undefined;
      } else {
        if (row.retention_release_invoice_id) return (
          <DetailPage title="Retention invoice already exists">
            <InlineAlert tone="info">The retained balance is already reserved by an invoice.</InlineAlert>
            <Link to={`/org/${context.orgId}/invoices/${row.retention_release_invoice_id}`}>Open retention invoice</Link>
          </DetailPage>
        );
        if (row.retention_remaining_minor === 0 || !retentionEligible(row, enteredAt))
          return (
            <DetailPage title="Retention billing unavailable">
              <InlineAlert tone="info">
                Retention is not eligible for release. The source must be paid,
                have positive retention, be held and have matured.
              </InlineAlert>
              <StatusBadge domain="invoice" value={row.status} />
              <StatusBadge domain="retention" value={row.retention_status} />
              <Link to={`/org/${context.orgId}/invoices/${row.id}`}>
                Open source invoice
              </Link>
            </DetailPage>
          );
        initial = retentionDraft(row, organization.currency, orgCalendarDate(organization.timezone).date);
        // Saving reserves the source atomically; issuance marks retention released.
        link = async () => undefined;
      }
    }

    initialize({
      initial: invoiceEditorDraft(initial),
      taxes: taxes.data ?? [],
      link,
    });
    return (
      <DetailPage title="Opening billing editor">
        <LoadingState />
      </DetailPage>
    );
  }
  return (
    <>
      {failed && (
        <InlineAlert tone="warning">
          Background source refresh failed: {safeMessage(failed.error)} The
          initialized invoice and saved receipt are retained.
          <Button
            pending={relevant.some((q) => q.isFetching)}
            onClick={() => relevant.forEach((q) => void q.refetch())}
          >
            Retry source refresh
          </Button>
        </InlineAlert>
      )}
      <LinkedEditor
        initial={initialized.initial}
        taxes={initialized.taxes}
        link={initialized.link}
        workflow={workflow}
        sourceKey={`${workflow}:${id}`}
      />
    </>
  );
}

function LinkedEditor({
  initial,
  taxes,
  link,
  workflow,
  sourceKey,
}: {
  sourceKey: string;
  initial: DocumentDraft;
  taxes: Parameters<typeof DocumentEditor>[0]["taxes"];
  link: (saved: DocumentRow) => Promise<unknown>;
  workflow: string;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const navigate = useNavigate();
  const invalidate = useInvalidateDocuments();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const [controller] = useState(
    () => new LinkedInvoiceWorkflow(link, () => store.isCurrent(context)),
  );
  const [state, setState] = useState(controller.state);
  const [, setRevision] = useState(0);
  const adopt = useCallback(
    (row: DocumentRow) => {
      controller.adopt(row);
      setRevision((n) => n + 1);
    },
    [controller],
  );
  const finish = async () => {
    const task = controller.finish();
    setState(controller.state);
    await task;
    if (!alive.current || !store.isCurrent(context)) return;
    setState(controller.state);
    void invalidate(context).catch(() => undefined);
    if (
      controller.state === "complete" &&
      controller.saved &&
      alive.current &&
      store.isCurrent(context)
    )
      void navigate(`/org/${context.orgId}/invoices/${controller.saved.id}`);
  };
  if (state === "complete")
    return (
      <DetailPage title="Invoice linked">
        <InlineAlert tone="info">
          Invoice {controller.saved?.reference} is saved (#
          {controller.saved?.id}). Source link is complete. Opening the saved
          invoice.
        </InlineAlert>
        <Link to={`/org/${context.orgId}/invoices/${controller.saved?.id}`}>
          Open saved invoice
        </Link>
      </DetailPage>
    );
  if (state === "link-failed" || state === "pending")
    return (
      <DetailPage title="Complete invoice linkage">
        <InlineAlert tone="warning">
          Invoice {controller.saved?.reference} is saved (#
          {controller.saved?.id}).{" "}
          {state === "pending"
            ? "Completing the source link/status step."
            : `The ${workflow} link/status step did not finish. Retry only that step; do not recreate the invoice.`}
        </InlineAlert>
        {Boolean(controller.error) && (
          <InlineAlert tone="error">
            {safeMessage(controller.error)}
          </InlineAlert>
        )}
        <Button pending={state === "pending"} onClick={() => void finish()}>
          Retry link only
        </Button>
        <Link to={`/org/${context.orgId}/invoices/${controller.saved?.id}`}>
          Open saved invoice
        </Link>
      </DetailPage>
    );
  return (
    <>
      <InlineAlert tone="info">
        {workflow === "quote" ? "Save and edit this invoice as needed. Its source quotation is saved with it." : workflow === "retention" ? "Saving reserves the retained balance. Retention is marked released when the invoice is issued; void the draft to cancel the reservation." : "Save and edit this invoice as needed. Finish links the latest saved invoice to the source. A saved invoice remains committed if linkage fails."}
      </InlineAlert>
      {controller.saved && (
        <InlineAlert tone="info">
          Latest saved invoice: {controller.saved.reference} (#
          {controller.saved.id}). Further saves update this invoice; Finish
          links this identity.
        </InlineAlert>
      )}
      <DocumentEditor
        initial={invoiceEditorDraft(initial)}
        draftSourceKey={sourceKey}
        taxes={taxes}
        onSaved={adopt}
        finishAction={{
          label: workflow === "milestone" ? "Finish & link invoice" : "Finish invoice",
          pending: false,
          onFinish: () => void finish(),
        }}
      />
    </>
  );
}
