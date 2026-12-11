import { isRatesOnly } from "../../domain/quote-pricing";
import { useState, useRef, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Button,
  Dialog,
  FormField,
  Input,
  InlineAlert,
  ConfirmDialog,
  buttonVariants,
} from "../../design-system";
import { ArrowRight, FolderPlus } from "lucide-react";
import { useAuth } from "../../auth/provider";
import { useWorkspaceCapabilities } from "../../app/capabilities";
import { useWorkspace } from "../../app/workspace-context";
import { canManage } from "../../auth/permissions";
import { billingApi } from "../../api/billing";
import { documentsApi } from "../../api/documents";
import { safeMessage } from "../../api/errors";
import { useInvalidateDocuments } from "../documents/public";
import {
  documentPayload,
  effectiveCurrency,
  type DocumentRow,
} from "../documents/public";
import { quoteInvoiceDraft, retentionEligible } from "./model";
export function DocumentBillingActions({
  row,
  presentation,
}: {
  row: DocumentRow;
  presentation?: "detail";
}) {
  const { role, context, organization } = useWorkspace();
  const capabilities = useWorkspaceCapabilities();
  const [now] = useState(() => Date.now());
  if (row.kind === "invoice") {
    return role !== "viewer" &&
      capabilities.progressiveInvoices &&
      retentionEligible(row, now) ? (
      <Link
        className={
          presentation === "detail"
            ? buttonVariants({ variant: "secondary" })
            : undefined
        }
        to={`/org/${context.orgId}/invoices/linked/retention/${row.id}`}
      >
        {presentation === "detail" && <ArrowRight aria-hidden="true" />}
        Claim retention release
      </Link>
    ) : null;
  }
  return (
    <QuoteActions
      key={JSON.stringify([context, row.id])}
      row={row}
      invoiceEnabled={capabilities.invoices && role !== "viewer"}
      projectEnabled={capabilities.projects && role !== "viewer"}
      orgCurrency={organization.currency}
      presentation={presentation}
    />
  );
}
function QuoteActions({
  row,
  invoiceEnabled,
  projectEnabled,
  orgCurrency,
  presentation,
}: {
  row: DocumentRow;
  invoiceEnabled: boolean;
  projectEnabled: boolean;
  orgCurrency: string;
  presentation?: "detail";
}) {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const navigate = useNavigate();
  const invalidate = useInvalidateDocuments();
  const [open, setOpen] = useState(false),
    [project, setProject] = useState(false),
    [reference, setReference] = useState(""),
    [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [uncertain, setUncertain] = useState(false),
    [saved, setSaved] = useState<DocumentRow | null>(null);
  const busy = useRef(false),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const approved = row.status === "approved";
  const ratesOnly = isRatesOnly(row.kind, row.meta_json);
  const active = () => alive.current && store.isCurrent(context);
  const approveSaved = async (invoice: DocumentRow) => {
    await documentsApi.status(store.api, context, row.id, "approved");
    await invalidate(context);
    if (active()) void navigate(`/org/${context.orgId}/invoices/${invoice.id}`);
  };
  async function convert() {
    if (
      busy.current ||
      uncertain ||
      saved ||
      !canManage(role) ||
      !approved ||
      ratesOnly
    )
      return;
    busy.current = true;
    setPending(true);
    setError("");
    let created: DocumentRow | null = null;
    try {
      const result = await billingApi.convertQuote(
        store.api,
        context,
        row.id,
        documentPayload(quoteInvoiceDraft(row, orgCurrency, reference)),
      );
      if (!active()) return;
      created = result.invoice;
      setSaved(created);
      await invalidate(context);
      await approveSaved(created);
    } catch (e) {
      if (active()) {
        setError(safeMessage(e));
        if (!created) setUncertain(true);
      }
    } finally {
      busy.current = false;
      if (active()) setPending(false);
    }
  }
  return (
    <>
      {!approved && (invoiceEnabled || projectEnabled) && (
        <InlineAlert tone="info">
          Approve this quote before creating an invoice or project.
        </InlineAlert>
      )}
      {ratesOnly && (
        <InlineAlert tone="info">
          Rates-only quote: automatic project creation is disabled because no
          fixed contract budget exists. Review measured quantities to convert to
          an invoice, or create a project manually with a budget.
        </InlineAlert>
      )}
      {invoiceEnabled && (
        <Button
          disabled={!approved}
          onClick={() => {
            if (!approved) return;
            setOpen(true);
            setError("");
          }}
        >
          {presentation === "detail" && <ArrowRight aria-hidden="true" />}
          Convert to invoice
        </Button>
      )}
      {projectEnabled && (
        <Button
          variant={presentation === "detail" ? "secondary" : undefined}
          disabled={!approved || ratesOnly}
          onClick={() => {
            if (approved && !ratesOnly) setProject(true);
          }}
        >
          {presentation === "detail" && <FolderPlus aria-hidden="true" />}
          Create project from quote
        </Button>
      )}
      {projectEnabled && approved && ratesOnly && (() => {
        const search = new URLSearchParams({ new: "1" });
        if (row.client_id) search.set("clientId", String(row.client_id));
        if (row.recipient) search.set("clientName", row.recipient);
        const suggestedName =
          (row.project || "").trim() ||
          (row.reference ? `${row.reference} Project` : "");
        if (suggestedName) search.set("name", suggestedName);
        search.set(
          "tagline",
          `Scope from Quote ${row.reference || row.id}${row.recipient ? ` · ${row.recipient}` : ""}`,
        );
        if (row.client_address) search.set("siteAddress", row.client_address);
        return (
          <Link
            className={buttonVariants({
              variant: presentation === "detail" ? "secondary" : "ghost",
            })}
            to={`/org/${context.orgId}/projects?${search.toString()}`}
          >
            {presentation === "detail" && <FolderPlus aria-hidden="true" />}
            Create manual project
          </Link>
        );
      })()}
      {open && (
        <Dialog
          open
          title="Convert quote to invoice"
          description={
            ratesOnly
              ? "Review actual billable quantities and amounts. Reference quantities are copied for editing; confirm them before saving."
              : "Create a new invoice deliberately. Repeated conversions create separate records."
          }
          onOpenChange={(value) => {
            if (!value && !pending) setOpen(false);
          }}
        >
          {saved ? (
            <>
              <InlineAlert tone="warning">
                Invoice {saved.reference} is saved (#{saved.id}); the explicit
                quote status update did not finish. Retry only the status step.
              </InlineAlert>
              <Button
                pending={pending}
                onClick={() => {
                  if (busy.current) return;
                  busy.current = true;
                  setPending(true);
                  void approveSaved(saved)
                    .catch((e) => {
                      if (active()) setError(safeMessage(e));
                    })
                    .finally(() => {
                      busy.current = false;
                      if (active()) setPending(false);
                    });
                }}
              >
                Retry quote status only
              </Button>
              <Link to={`/org/${context.orgId}/invoices/${saved.id}`}>
                Open saved invoice
              </Link>
            </>
          ) : (
            <>
              <FormField
                label="Invoice reference"
                hint="Leave blank for server numbering."
              >
                <Input
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  disabled={pending}
                />
              </FormField>
              <div className="page-actions">
                <Button
                  variant="secondary"
                  disabled={pending || !approved}
                  onClick={() =>
                    approved &&
                    void navigate(
                      `/org/${context.orgId}/invoices/linked/quote/${row.id}?${new URLSearchParams({ reference })}`,
                    )
                  }
                >
                  Review &amp; Edit
                </Button>
                {canManage(role) && !ratesOnly && (
                  <Button
                    pending={pending}
                    disabled={uncertain || !approved}
                    onClick={() => void convert()}
                  >
                    Convert Now
                  </Button>
                )}
              </div>
              {uncertain && (
                <InlineAlert tone="warning">
                  The outcome may be uncertain. Refresh the invoice list and
                  source quote to reconcile records before another deliberate
                  conversion.
                </InlineAlert>
              )}
            </>
          )}
          {error && <InlineAlert tone="error">{error}</InlineAlert>}
        </Dialog>
      )}
      {project && (
        <ConfirmDialog
          open
          title="Create project from quote"
          description={`Create a new project using the source quote total (${effectiveCurrency(row, orgCurrency)}), stored under the organization's ${orgCurrency} project currency. The backend performs no FX conversion. Repeating this action creates another project.`}
          confirmLabel="Create project"
          destructive={false}
          onOpenChange={(value) => {
            if (!value && !pending) setProject(false);
          }}
          onConfirm={async () => {
            if (!approved || ratesOnly)
              throw Error(
                "Use an approved priced quote with an agreed budget before creating a project.",
              );
            if (busy.current || uncertain)
              throw Error(
                "Reconcile the previous outcome before creating another project.",
              );
            busy.current = true;
            setPending(true);
            try {
              const result = await billingApi.quoteProject(
                store.api,
                context,
                row.id,
              );
              await invalidate(context);
              if (active())
                void navigate(
                  `/org/${context.orgId}/projects/${result.project.id}`,
                );
            } catch (e) {
              if (active()) {
                setUncertain(true);
                setError(safeMessage(e));
              }
              throw e;
            } finally {
              busy.current = false;
              if (active()) setPending(false);
            }
          }}
        />
      )}
      {!open && error && <InlineAlert tone="error">{error}</InlineAlert>}
      {!open && uncertain && (
        <InlineAlert tone="warning">
          Refresh and reconcile the source project link before another
          deliberate conversion.
        </InlineAlert>
      )}
    </>
  );
}
