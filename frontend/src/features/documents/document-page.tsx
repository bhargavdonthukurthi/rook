import { isRatesOnly } from "../../domain/quote-pricing";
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
import { Copy, FileText, Pencil, Plus } from "lucide-react";
import { buttonVariants } from "../../design-system";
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
  const ratesOnly = isRatesOnly(row.kind, row.meta_json);
  const customFields = extraFields(row.meta_json);
  return (
    <div className="document-record">
      <DetailPage
        title={row.reference}
        breadcrumbs={
          <>
            <Link to={base}>{kind === "quote" ? "Quotes" : "Invoices"}</Link>
            <span aria-hidden="true"> / </span>
            <span>{kind === "quote" ? "Quote" : "Invoice"} details</span>
          </>
        }
        actions={
          <>
            {role !== "viewer" && (
              <>
                <Link
                  className={buttonVariants({ variant: "secondary" })}
                  to={`${base}/${id}/edit`}
                >
                  <Pencil aria-hidden="true" />
                  Edit {kind}
                </Link>
                <Link
                  className={buttonVariants({ variant: "ghost" })}
                  to={`${base}/${id}/edit?duplicate=1`}
                >
                  <Copy aria-hidden="true" />
                  Duplicate as draft
                </Link>
              </>
            )}
            <Button
              variant="secondary"
              pending={action.pending}
              onClick={() =>
                void action.run(
                  async () => {
                    const owner = abort.current;
                    const blob =
                      row.storage_key && !ratesOnly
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
                    if (!store.isCurrent(context) || owner.signal.aborted)
                      return;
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
              <FileText aria-hidden="true" />
              View PDF
            </Button>
          </>
        }
        summary={
          <section className="document-summary" aria-label="Document summary">
            <div className="document-summary-main">
              <div className="document-summary-heading">
                <span>
                  {ratesOnly
                    ? "Schedule of rates"
                    : `${kind === "quote" ? "Quote" : "Invoice"} total`}
                </span>
                <StatusBadge domain={kind} value={row.status} />
              </div>
              <p className="document-total">
                {ratesOnly ? (
                  "Rates only"
                ) : (
                  <>
                    <span className="sr-only">Total: </span>
                    <MoneyText
                      currency={currency}
                      minor={savedMinor(row.total_minor, row.total, currency)}
                    />
                  </>
                )}
              </p>
              {ratesOnly && (
                <p>
                  Final value depends on measured quantities. Unit rates are in{" "}
                  {currency}; quantities shown are for reference.
                </p>
              )}
            </div>
            {kind === "invoice" && (
              <dl className="document-financials">
                <div>
                  <dt>Balance due:</dt>
                  <dd>
                    <MoneyText
                      currency={currency}
                      minor={savedMinor(
                        row.balance_due_minor,
                        row.balance_due,
                        currency,
                      )}
                    />
                  </dd>
                </div>
                <div>
                  <dt>Retention:</dt>
                  <dd>
                    <MoneyText
                      currency={currency}
                      minor={savedMinor(
                        row.retention_amount_minor,
                        row.retention_amount,
                        currency,
                      )}
                    />
                  </dd>
                </div>
              </dl>
            )}
            <div className="document-workflow-actions">
              <DocumentBillingActions row={row} presentation="detail" />
              {role !== "viewer" &&
                kind === "invoice" &&
                modules.includes("payments") &&
                transitions.data?.can_record_payment && (
                  <Button onClick={() => setPayment(true)}>
                    <Plus aria-hidden="true" />
                    Record payment
                  </Button>
                )}
            </div>
          </section>
        }
      >
        {currencyConflict(row) && (
          <InlineAlert tone="warning">
            Stored document currency is used. Metadata contains a different
            currency; no conversion has been made.
          </InlineAlert>
        )}
        <DetailPanel title="Document details">
          <div className="document-information">
            {(row.recipient || row.client_email || row.client_address) && (
              <dl className="document-facts">
                {row.recipient && (
                  <div>
                    <dt>Client</dt>
                    <dd className="document-client-name">{row.recipient}</dd>
                  </div>
                )}
                {row.client_email && (
                  <div>
                    <dt>Email</dt>
                    <dd>{row.client_email}</dd>
                  </div>
                )}
                {row.client_address && (
                  <div>
                    <dt>Address</dt>
                    <dd>{row.client_address}</dd>
                  </div>
                )}
              </dl>
            )}
            <dl className="document-facts">
              <div>
                <dt>Issue date:</dt>
                <dd>
                  <DateText value={row.issue_date} />
                </dd>
              </div>
              {row.due_date && (
                <div>
                  <dt>Due / validity:</dt>
                  <dd>
                    <DateText value={row.due_date} />
                  </dd>
                </div>
              )}
              {row.project && (
                <div>
                  <dt>Project</dt>
                  <dd>{row.project}</dd>
                </div>
              )}
            </dl>
          </div>
          {(row.notes || row.payment_terms) && (
            <div className="document-narrative">
              {row.notes && (
                <div>
                  <h3>Notes</h3>
                  <p>{row.notes}</p>
                </div>
              )}
              {row.payment_terms && (
                <div>
                  <h3>Payment terms</h3>
                  <p>{row.payment_terms}</p>
                </div>
              )}
            </div>
          )}
        </DetailPanel>
        <DetailPanel title="Line items">
          {documentPdfSpec(
            organization,
            toDraft(row, organization.currency),
            row,
          )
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
          <dl className="document-facts document-additional-facts">
            {customFields.map((v, i) => (
              <div key={i}>
                <dt>{v.label}:</dt>
                <dd>{v.value}</dd>
              </div>
            ))}
            {row.bank_details && (
              <div>
                <dt>Bank details</dt>
                <dd>{row.bank_details}</dd>
              </div>
            )}
            {row.retention_release_date && (
              <div>
                <dt>Retention release:</dt>
                <dd>
                  <DateText value={row.retention_release_date} />
                </dd>
              </div>
            )}
            {row.retention_status && (
              <div>
                <dt>Retention status:</dt>
                <dd>{row.retention_status}</dd>
              </div>
            )}
          </dl>
        </DetailPanel>
        {transitions.isError && (
          <ErrorState
            description="Allowed statuses could not be loaded."
            onRetry={() => void transitions.refetch()}
          />
        )}{" "}
        {canManage(role) && transitions.data && (
          <div className="document-status-control">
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
          </div>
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
        {action.notice && (
          <InlineAlert tone="info">{action.notice}</InlineAlert>
        )}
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
    </div>
  );
}
