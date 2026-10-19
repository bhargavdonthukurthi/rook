import { DocumentBillingActions } from "../billing/document-actions";
import { DocumentTableView } from "./table-view";
import { documentPdfSpec } from "./pdf";
import { extraFields } from "./model";
import { useState } from "react";
import { Link, useParams, useLocation } from "react-router-dom";
import {
  Button,
  MoneyText,
  DateText,
  StatusBadge,
  LoadingState,
  ErrorState,
  DetailPanel,
  InlineAlert,
  FormField,
  Select,
  ConfirmDialog,
  Dialog,
} from "../../design-system";
import { DetailPage } from "../../layouts";
import { useDocument, useTransitions, useInvalidateDocuments } from "./hooks";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { useResourceAction } from "../../api/resource-hooks";
import { documentsApi } from "../../api/documents";
import { safeMessage } from "../../api/errors";
import {
  effectiveCurrency,
  currencyConflict,
  savedMinor,
  toDraft,
} from "./model";
import { PaymentDialog } from "./payment-dialog";
import { PaymentsTable } from "./payments-table";
import { createDocumentPdf } from "./pdf";
import { useEffect, useRef } from "react";
export default function DocumentPage() {
  const { documentId } = useParams();
  const location = useLocation();
  const kind = location.pathname.includes("/quotes") ? "quote" : "invoice";
  const { context } = useWorkspace();
  return (
    <DocumentDetail
      key={JSON.stringify([
        context.sessionKey,
        context.userId,
        context.generation,
        context.orgId,
        kind,
        documentId,
      ])}
      id={Number(documentId)}
      kind={kind}
    />
  );
}
/** Owns dialogs, preview URLs and cancellation for one immutable record identity. */
function DocumentDetail({
  id,
  kind,
}: {
  id: number;
  kind: "invoice" | "quote";
}) {
  const valid = Number.isSafeInteger(id) && id > 0;
  const query = useDocument(valid ? id : null);
  const transitions = useTransitions(valid ? id : null);
  const { context, organization, role, modules } = useWorkspace();
  const { store } = useAuth();
  const action = useResourceAction();
  const invalidate = useInvalidateDocuments();
  const [payment, setPayment] = useState(false);
  const [target, setTarget] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const urlRef = useRef<string | null>(null);
  const abort = useRef(new AbortController());
  useEffect(() => {
    const owner = new AbortController();
    abort.current = owner;
    return () => {
      owner.abort();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    };
  }, []);
  if (!valid) return <ErrorState description="Invalid document identifier." />;
  if (query.isPending)
    return (
      <DetailPage title="Opening document">
        <LoadingState />
      </DetailPage>
    );
  if (query.isError)
    return (
      <ErrorState
        description={safeMessage(query.error)}
        onRetry={() => void query.refetch()}
      />
    );
  const row = query.data;
  if (row.kind !== kind)
    return (
      <ErrorState description="Document kind does not match this route." />
    );
  const currency = effectiveCurrency(row, organization.currency),
    base = `/org/${context.orgId}/${kind === "quote" ? "quotes" : "invoices"}`;
  return (
    <DetailPage
      title={row.reference}
      actions={
        <>
          <DocumentBillingActions row={row} />
          {role !== "viewer" && (
            <>
              <Link to={`${base}/${id}/edit`}>Edit {kind}</Link>
              <Link to={`${base}/${id}/edit?duplicate=1`}>
                Duplicate as draft
              </Link>
            </>
          )}
          <Button
            pending={action.pending}
            onClick={() =>
              void action.run(
                async () => {
                  const owner = abort.current;
                  const blob = row.storage_key
                    ? await documentsApi.downloadPdf(
                        store.api,
                        context,
                        id,
                        owner.signal,
                      )
                    : await createDocumentPdf(
                        organization,
                        toDraft(row, organization.currency),
                        context,
                        (c) => store.isCurrent(c),
                        owner.signal,
                        row,
                      );
                  if (!store.isCurrent(context) || owner.signal.aborted) return;
                  if (urlRef.current) URL.revokeObjectURL(urlRef.current);
                  const url = URL.createObjectURL(blob);
                  urlRef.current = url;
                  setPreview(url);
                },
                [],
                "PDF opened.",
              )
            }
          >
            View PDF
          </Button>
          {role !== "viewer" &&
            kind === "invoice" &&
            modules.includes("payments") &&
            transitions.data?.can_record_payment && (
              <Button onClick={() => setPayment(true)}>Record payment</Button>
            )}
        </>
      }
      summary={
        <>
          <StatusBadge domain={kind} value={row.status} />
          <div className="metric-grid">
            <p>
              Total:{" "}
              <MoneyText
                currency={currency}
                minor={savedMinor(row.total_minor, row.total, currency)}
              />
            </p>
            {kind === "invoice" && (
              <>
                <p>
                  Balance due:{" "}
                  <MoneyText
                    currency={currency}
                    minor={savedMinor(
                      row.balance_due_minor,
                      row.balance_due,
                      currency,
                    )}
                  />
                </p>
                <p>
                  Retention:{" "}
                  <MoneyText
                    currency={currency}
                    minor={savedMinor(
                      row.retention_amount_minor,
                      row.retention_amount,
                      currency,
                    )}
                  />
                </p>
              </>
            )}
          </div>
        </>
      }
    >
      {currencyConflict(row) && (
        <InlineAlert tone="warning">
          Stored document currency is used. Metadata contains a different
          currency; no conversion has been made.
        </InlineAlert>
      )}
      <DetailPanel title="Document details">
        <p>{row.recipient}</p>
        <p>{row.client_email}</p>
        <p>{row.client_address}</p>
        <p>
          Issue date: <DateText value={row.issue_date} />
        </p>
        <p>
          Due / validity: <DateText value={row.due_date} />
        </p>
        <p>{row.project}</p>
        <p>{row.notes}</p>
        <p>{row.payment_terms}</p>
      </DetailPanel>
      <DetailPanel title="Line items">
        {documentPdfSpec(organization, toDraft(row, organization.currency), row)
          .blocks.filter((b) => b.type === "table")
          .map((block, i) => (
            <DocumentTableView
              key={i}
              table={block.table}
              currency={currency}
            />
          ))}
      </DetailPanel>
      <DetailPanel title="Additional document fields">
        {extraFields(row.meta_json).map((v, i) => (
          <p key={i}>
            {v.label}: {v.value}
          </p>
        ))}
        <p>{row.bank_details}</p>
        <p>
          Retention release: <DateText value={row.retention_release_date} />
        </p>
        <p>Retention status: {row.retention_status}</p>
      </DetailPanel>
      {transitions.isError && (
        <ErrorState
          description="Allowed statuses could not be loaded."
          onRetry={() => void transitions.refetch()}
        />
      )}{" "}
      {canManage(role) && transitions.data && (
        <FormField label="Document status">
          <Select
            value={row.status}
            disabled={action.pending}
            onChange={(e) => {
              if (e.target.value !== row.status) setTarget(e.target.value);
            }}
          >
            {[
              row.status,
              ...transitions.data.allowed.filter((v) => v !== row.status),
            ].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
        </FormField>
      )}
      {kind === "invoice" &&
        (modules.includes("payments") ? (
          <DetailPanel title="Payment history">
            <PaymentsTable invoiceId={id} currency={currency} />
          </DetailPanel>
        ) : (
          <p>Payments module is disabled.</p>
        ))}
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {action.notice && <InlineAlert tone="info">{action.notice}</InlineAlert>}
      {payment && (
        <PaymentDialog invoice={row} close={() => setPayment(false)} />
      )}
      <ConfirmDialog
        open={!!target}
        title={target === "void" ? "Void invoice" : "Change document status"}
        description={`Move ${row.reference} to ${target.replaceAll("_", " ")}? The server verifies this transition.`}
        destructive={target === "void"}
        confirmLabel="Confirm status change"
        onOpenChange={(v) => {
          if (!v) setTarget("");
        }}
        onConfirm={async () => {
          if (
            !(await action.run(
              async () => {
                await documentsApi.status(store.api, context, id, target);
                await invalidate(context);
              },
              [],
              "Status updated.",
            ))
          )
            throw Error("Status failed");
          setTarget("");
        }}
      />
      <Dialog
        open={!!preview}
        title="Saved PDF"
        description="Document PDF from the current workspace."
        onOpenChange={(v) => {
          if (!v) {
            setPreview(null);
            if (urlRef.current) URL.revokeObjectURL(urlRef.current);
            urlRef.current = null;
          }
        }}
      >
        {preview && (
          <>
            <a href={preview} download={`${row.reference}.pdf`}>
              Download document PDF
            </a>
            <iframe
              title="Document PDF"
              className="document-preview"
              src={preview}
            />
          </>
        )}
      </Dialog>
    </DetailPage>
  );
}
