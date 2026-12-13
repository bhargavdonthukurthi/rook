import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Building2, FileDown, Link2, Mail, Plus, Split } from "lucide-react";
import { communicationsApi } from "../../api/communications";
import { SharePortalDialog } from "../documents/public";
import { AllocatePaymentDialog } from "../documents/public";
import {
  Badge,
  Breadcrumbs,
  Button,
  ConfirmDialog,
  buttonVariants,
  DetailGrid,
  DetailPanel,
  Dialog,
  ErrorState,
  FormField,
  HighlightsPanel,
  InlineAlert,
  Input,
  LoadingState,
  MoneyText,
  Select,
  StatusBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useTabParam,
  type HighlightField,
} from "../../design-system";
import { DetailPage, RecordPage } from "../../layouts";
import { renderDocumentPdf } from "../../api/render-document-pdf";
import { withOrgBranding } from "../../api/org-pdf-branding";
import {
  useClients,
  useProjects,
  useResourceAction,
} from "../../api/resource-hooks";
import { clientsApi } from "../../api/clients";
import { safeMessage } from "../../api/errors";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { useDocumentStyle } from "../documents/public";
import { canEditRecords, canManage } from "../../auth/permissions";
import { localCalendarDate } from "../../domain/dates";
import { formatMoney } from "../../domain/money";
import { clientDisplayName, websiteHref } from "./schemas";
import { ClientDialog } from "./client-dialog";
import { ClientDocumentDesigns } from "./client-document-designs";
import { ClientRelatedTab } from "./client-related-tab";
import { ClientStatementTab } from "./client-statement-tab";
import { ClientGoodsTab } from "../goods-ledger/public";
import { buildStatement, statementPdfSpec } from "./statement";
const CLIENT_TABS = [
  "details",
  "related",
  "statement",
  "goods",
  "account",
] as const;
type ClientTab = (typeof CLIENT_TABS)[number];
const statementUnavailable =
  "Statement totals require the projects and invoices modules and successful history reads.";
export default function ClientPage() {
  const { clientId } = useParams();
  const { context } = useWorkspace();
  return (
    <ClientDetail
      key={JSON.stringify([
        context.sessionKey,
        context.userId,
        context.generation,
        context.orgId,
        clientId,
      ])}
      id={Number(clientId)}
    />
  );
}
/** One client identity owns local dialogs, render cancellation and every preview URL. */
function ClientDetail({ id }: { id: number }) {
  const { store } = useAuth();
  const { context, role, organization, modules } = useWorkspace();
  const clients = useClients(true, true);
  const action = useResourceAction();
  const navigate = useNavigate();
  const documentStyle = useDocumentStyle();
  const [tab, setTab] = useTabParam(CLIENT_TABS, "details");
  const [edit, setEdit] = useState(false);
  const [lifecycle, setLifecycle] = useState<"archive" | "restore" | "delete" | null>(null);
  const [followUpOpen, setFollowUpOpen] = useState(false);
  const [statementEmailOpen, setStatementEmailOpen] = useState(false);
  const [statementPortalOpen, setStatementPortalOpen] = useState(false);
  const [allocateOpen, setAllocateOpen] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const abort = useRef(new AbortController());
  const urlRef = useRef<string | null>(null);
  const reasonId = useId();
  function clearPreview() {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    setPreview(null);
  }
  useEffect(() => {
    const owner = new AbortController();
    abort.current = owner;
    return () => {
      owner.abort();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    };
  }, []);
  const projects = useProjects(modules.includes("projects"), id, true);
  const invoices = useQuery({
    queryKey: queryKey(context, "client-invoices", id),
    queryFn: ({ signal }) =>
      clientsApi.documents(store.api, context, id, "invoice", signal),
    enabled: modules.includes("invoices"),
    retry: false,
  });
  const quotes = useQuery({
    queryKey: queryKey(context, "client-quotes", id),
    queryFn: ({ signal }) =>
      clientsApi.documents(store.api, context, id, "quote", signal),
    enabled: modules.includes("quotes"),
    retry: false,
  });
  const client = clients.data?.find((c) => c.id === id);
  const base = `/org/${context.orgId}`;
  const canEdit = canEditRecords(role) && !client?.archived_at;
  const ready =
    modules.includes("projects") &&
    projects.isSuccess &&
    modules.includes("invoices") &&
    invoices.isSuccess;
  let model: ReturnType<typeof buildStatement> | undefined,
    moneyError = "";
  try {
    if (ready)
      model = buildStatement(
        organization.currency,
        projects.data ?? [],
        invoices.data ?? [],
      );
  } catch (e) {
    moneyError =
      e instanceof Error ? e.message : "Saved currency cannot be displayed.";
  }
  const crumbs = (current: string) => (
    <Breadcrumbs
      bare
      items={[
        { label: "Clients", href: `${base}/clients` },
        { label: current },
      ]}
    />
  );
  if (clients.isPending)
    return (
      <DetailPage title="Client" breadcrumbs={crumbs("Client")}>
        <LoadingState label="Loading client" />
      </DetailPage>
    );
  if (clients.isError || !client)
    return (
      <DetailPage title="Client unavailable" breadcrumbs={crumbs("Client")}>
        <ErrorState
          title={clients.isError ? "Could not load client" : "Client not found"}
          description={
            clients.isError
              ? safeMessage(clients.error)
              : "This client does not exist or is no longer available in this organization."
          }
          onRetry={() => void clients.refetch()}
          action={
            <Link
              to={`${base}/clients`}
              className={buttonVariants({ variant: "secondary" })}
            >
              Back to Clients
            </Link>
          }
        />
      </DetailPage>
    );
  const name = clientDisplayName(client);
  const metaText = (key: string) => {
    const value = client.meta_json[key];
    return typeof value === "string" ? value.trim() : "";
  };
  const href = websiteHref(client.website);
  const billingPending =
    (modules.includes("projects") && projects.isPending) ||
    (modules.includes("invoices") && invoices.isPending);
  // Per currency only; different currencies are never summed.
  const ledgerHighlight = (
    key: "billed" | "outstanding",
    none: string,
  ): ReactNode => {
    if (model)
      return model.groups.length === 0 ? (
        none
      ) : (
        <span className="grid gap-1">
          {model.groups.map((g) => {
            const formatted = formatMoney(g[key], g.currency);
            const hasCodePrefix = formatted
              .toUpperCase()
              .startsWith(g.currency.toUpperCase());
            return (
              <span key={g.currency}>
                {!hasCodePrefix && (
                  <>
                    <span className="text-secondary">{g.currency}</span>{" "}
                  </>
                )}
                <MoneyText currency={g.currency} minor={g[key]} />
              </span>
            );
          })}
        </span>
      );
    return billingPending && !moneyError ? "Loading…" : "Unavailable";
  };
  const showInvoiceStatement = modules.includes("invoices");
  const fields: HighlightField[] = [
    { label: "Contact", value: client.contact_name },
    {
      label: "Email",
      value: client.email ? (
        <a href={`mailto:${client.email}`}>{client.email}</a>
      ) : undefined,
    },
    { label: "Phone", value: client.phone },
    { label: "Industry", value: client.industry },
    ...(showInvoiceStatement
      ? [
          {
            label: "Total billed",
            value: ledgerHighlight("billed", "Nothing billed yet"),
          },
          {
            label: "Outstanding",
            value: ledgerHighlight("outstanding", "Nothing outstanding"),
          },
        ]
      : []),
  ];
  async function viewStatement() {
    if (!model || !client) return;
    const owner = abort.current;
    const current = () => store.isCurrent(context) && !owner.signal.aborted;
    // The statement carries the organization's brand colour and logo like its invoices do, and the header look, footer
    // line and letterhead of its default invoice template.
    const spec = await withOrgBranding(
      statementPdfSpec(
        organization,
        client,
        model,
        localCalendarDate(new Date()),
      ),
      organization,
      context,
      () => current(),
      owner.signal,
      documentStyle,
    );
    const bytes = await renderDocumentPdf(spec, current, owner.signal);
    if (!current()) return;
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    const url = URL.createObjectURL(bytes);
    urlRef.current = url;
    setPreview(url);
  }
  return (
    // Radix Tabs needs one root around the tab list (page header slot) and the panels (body).
    <Tabs
      value={tab}
      onValueChange={(next) => setTab(next as ClientTab)}
      style={{ display: "contents" }}
    >
      <RecordPage
        breadcrumbs={crumbs(name)}
        highlights={
          <HighlightsPanel
            icon={<Building2 />}
            objectLabel="Client"
            title={name}
            status={<StatusBadge domain="client" value={client.status} />}
            fields={fields}
            actions={
              <>
                {canEdit && modules.includes("invoices") && (
                  <Link
                    to={`${base}/invoices/new?clientId=${id}`}
                    className={buttonVariants()}
                  >
                    <Plus aria-hidden="true" />
                    New invoice
                  </Link>
                )}
                {canEdit && modules.includes("sales") && (
                  <Link
                    to={`${base}/sales/new?clientId=${id}`}
                    className={buttonVariants()}
                  >
                    <Plus aria-hidden="true" />
                    New sale
                  </Link>
                )}
                {modules.includes("customer_accounts") && (
                  <Link
                    to={`${base}/customer_accounts/${id}`}
                    className={buttonVariants({ variant: "secondary" })}
                  >
                    Open account
                  </Link>
                )}
                {canEdit && (
                  <Button variant="secondary" onClick={() => setEdit(true)}>
                    Edit client
                  </Button>
                )}
                {canManage(role) && client.meta_json.walk_in !== true && <>
                  <Button variant="secondary" onClick={() => setLifecycle(client.archived_at ? "restore" : "archive")}>{client.archived_at ? "Restore client" : "Archive client"}</Button>
                  {client.archived_at && <Button variant="destructive" onClick={() => setLifecycle("delete")}>Delete client</Button>}
                </>}
                {showInvoiceStatement && (
                  <>
                    <Button
                      variant="secondary"
                      disabled={!model || action.pending}
                      pending={action.pending}
                      aria-describedby={!model ? reasonId : undefined}
                      title={!model ? statementUnavailable : undefined}
                      onClick={() => void action.run(viewStatement, [], "")}
                    >
                      <FileDown aria-hidden="true" />
                      View Statement of Account PDF
                    </Button>
                    {canEdit && (
                      <Button
                        variant="secondary"
                        onClick={() => setStatementEmailOpen(true)}
                      >
                        <Mail aria-hidden="true" />
                        Email statement
                      </Button>
                    )}
                    {canEdit && (
                      <Button
                        variant="secondary"
                        onClick={() => setStatementPortalOpen(true)}
                      >
                        <Link2 aria-hidden="true" />
                        Portal link
                      </Button>
                    )}
                    {canEdit && modules.includes("payments") && (
                      <Button
                        variant="secondary"
                        onClick={() => setAllocateOpen(true)}
                      >
                        <Split aria-hidden="true" />
                        Allocate payment
                      </Button>
                    )}
                    {!model && (
                      <span id={reasonId} className="sr-only">
                        {statementUnavailable}
                      </span>
                    )}
                  </>
                )}
              </>
            }
          />
        }
        tabs={
          <TabsList label="Client sections">
            <TabsTrigger value="details">Details</TabsTrigger>
            <TabsTrigger value="related">Related</TabsTrigger>
            {showInvoiceStatement && (
              <TabsTrigger value="statement">Statement</TabsTrigger>
            )}
            {modules.includes("goods_ledger") && (
              <TabsTrigger value="goods">Goods</TabsTrigger>
            )}
            {modules.includes("customer_accounts") && (
              <TabsTrigger value="account">Account</TabsTrigger>
            )}
          </TabsList>
        }
      >
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
        <TabsContent value="details" className="page-content">
          <DetailPanel title="Client details">
            <DetailGrid
              items={[
                { label: "Legal name", value: client.name },
                { label: "Display name", value: metaText("display_name") },
                { label: "Salutation", value: metaText("salutation") },
                { label: "Industry", value: client.industry },
                { label: "Tax number", value: client.tax_id },
                {
                  label: "Notes",
                  value: client.notes ? (
                    <span className="whitespace-pre-line">{client.notes}</span>
                  ) : undefined,
                },
              ]}
            />
          </DetailPanel>
          <DetailPanel title="Contact">
            <DetailGrid
              items={[
                { label: "Primary contact", value: client.contact_name },
                {
                  label: "Email",
                  value: client.email ? (
                    <a href={`mailto:${client.email}`}>{client.email}</a>
                  ) : undefined,
                },
                { label: "Phone", value: client.phone },
                {
                  label: "Website",
                  value: href ? (
                    <a href={href} target="_blank" rel="noreferrer">
                      {client.website}
                    </a>
                  ) : (
                    client.website
                  ),
                },
                {
                  label: "Billing address",
                  value: client.address ? (
                    <span className="whitespace-pre-line">
                      {client.address}
                    </span>
                  ) : undefined,
                },
              ]}
            />
          </DetailPanel>
          <ClientDocumentDesigns clientId={id} modules={modules} />
          {showInvoiceStatement && (
            <ClientCollectionPanel
              client={client}
              invoices={invoices.data ?? []}
              canEdit={canEdit}
              onEditFollowUp={() => setFollowUpOpen(true)}
            />
          )}
        </TabsContent>
        <TabsContent value="related" className="page-content">
          <ClientRelatedTab
            base={base}
            modules={modules}
            organizationCurrency={organization.currency}
            projects={projects}
            quotes={quotes}
            invoices={invoices}
          />
        </TabsContent>
        <TabsContent value="statement" className="page-content">
          <ClientStatementTab
            invoicesEnabled={modules.includes("invoices")}
            ready={ready}
            model={model}
            moneyError={moneyError}
            quotes={quotes.data ?? []}
          />
        </TabsContent>
        <TabsContent value="goods" className="page-content">
          {modules.includes("goods_ledger") ? (
            <ClientGoodsTab clientId={id} />
          ) : (
            <InlineAlert tone="info">Goods held module is disabled.</InlineAlert>
          )}
        </TabsContent>
        <TabsContent value="account" className="page-content">
          {modules.includes("customer_accounts") ? (
            <DetailPanel title="Customer account">
              <p className="text-secondary">
                Credit sales, payments, returns and the running balance for this
                customer.
              </p>
              <Link
                to={`${base}/customer_accounts/${id}`}
                className={buttonVariants({ variant: "secondary" })}
              >
                Open account statement
              </Link>
            </DetailPanel>
          ) : (
            <InlineAlert tone="info">
              Customer accounts module is disabled.
            </InlineAlert>
          )}
        </TabsContent>
      </RecordPage>
      {lifecycle && <ConfirmDialog open title={`${lifecycle === "archive" ? "Archive" : lifecycle === "restore" ? "Restore" : "Delete"} client`} description={lifecycle === "delete" ? `Permanently delete ${name}? Clients with linked records cannot be deleted.` : `${lifecycle === "archive" ? "Archive" : "Restore"} ${name}? Existing records remain available.`} confirmLabel={lifecycle === "delete" ? "Confirm deletion" : lifecycle === "archive" ? "Confirm archive" : "Confirm restore"} onOpenChange={(open) => { if (!open) setLifecycle(null); }} onConfirm={async () => { const ok = await action.run(() => lifecycle === "delete" ? clientsApi.remove(store.api, context, id) : clientsApi[lifecycle](store.api, context, id), ["clients"], "Client updated."); if (!ok) throw new Error("Client could not be updated."); if (lifecycle === "delete") navigate(`${base}/clients`); setLifecycle(null); }} />}
      {edit && <ClientDialog current={client} close={() => setEdit(false)} />}
      {followUpOpen && (
        <ClientCollectionFollowUpDialog
          client={client}
          close={() => setFollowUpOpen(false)}
        />
      )}
      {statementEmailOpen && (
        <ClientStatementEmailDialog
          clientId={id}
          clientName={name}
          defaultEmail={client.email}
          close={() => setStatementEmailOpen(false)}
        />
      )}
      <SharePortalDialog
        open={statementPortalOpen}
        onOpenChange={setStatementPortalOpen}
        entityType="statement"
        entityId={id}
        title={name}
      />
      {modules.includes("payments") && (
        <AllocatePaymentDialog
          open={allocateOpen}
          onOpenChange={setAllocateOpen}
          defaultClientId={id}
        />
      )}
      {preview && (
        <Dialog
          open
          title="Statement of Account"
          description="Amounts are grouped by currency. No exchange rates or combined total."
          size="lg"
          onOpenChange={(open) => {
            if (!open) clearPreview();
          }}
          footer={
            <a
              href={preview}
              download={`statement-${client.id}.pdf`}
              className={buttonVariants({ variant: "secondary" })}
            >
              Download PDF
            </a>
          }
        >
          <object
            data={preview}
            type="application/pdf"
            className="document-preview"
          >
            <iframe
              title="Statement of Account PDF"
              src={preview}
              className="document-preview"
            />
          </object>
        </Dialog>
      )}
    </Tabs>
  );
}

const COLLECTION_STATUS_LABELS: Record<
  string,
  { label: string; tone: "neutral" | "success" | "warning" | "danger" }
> = {
  current: { label: "Current", tone: "success" },
  follow_up_needed: { label: "Follow-up needed", tone: "warning" },
  disputed: { label: "Disputed", tone: "danger" },
  on_hold: { label: "On hold", tone: "neutral" },
};

function ClientCollectionPanel({
  client,
  invoices,
  canEdit,
  onEditFollowUp,
}: {
  client: import("../../api/resource-schemas").Client;
  invoices: readonly import("../../api/resource-schemas").ClientDocument[];
  canEdit: boolean;
  onEditFollowUp: () => void;
}) {
  const overdueInvoices = invoices.filter(
    (d) =>
      d.kind === "invoice" &&
      (d.status === "overdue" ||
        (d.status === "partially_paid" &&
          Number(d.balance_due_minor ?? d.balance_due ?? 0) > 0)),
  );
  const rawStatus =
    typeof client.meta_json.collection_status === "string" &&
    client.meta_json.collection_status.trim()
      ? client.meta_json.collection_status.trim()
      : overdueInvoices.length > 0
        ? "follow_up_needed"
        : "current";
  const statusInfo = COLLECTION_STATUS_LABELS[rawStatus] ?? {
    label: rawStatus,
    tone: "neutral" as const,
  };
  const nextFollowUp =
    typeof client.meta_json.next_follow_up_date === "string"
      ? client.meta_json.next_follow_up_date.trim()
      : "";
  const note =
    typeof client.meta_json.collection_note === "string"
      ? client.meta_json.collection_note.trim()
      : "";

  return (
    <DetailPanel
      title="Collection status & follow-up"
      actions={
        canEdit ? (
          <Button variant="secondary" size="sm" onClick={onEditFollowUp}>
            Update follow-up
          </Button>
        ) : undefined
      }
    >
      <DetailGrid
        items={[
          {
            label: "Collection status",
            value: <Badge tone={statusInfo.tone}>{statusInfo.label}</Badge>,
          },
          {
            label: "Overdue invoices",
            value:
              overdueInvoices.length > 0
                ? `${overdueInvoices.length} ${overdueInvoices.length === 1 ? "invoice" : "invoices"} past due`
                : "None overdue",
          },
          {
            label: "Next follow-up date",
            value: nextFollowUp || "Not scheduled",
          },
          ...(note ? [{ label: "Collection note", value: note }] : []),
        ]}
      />
    </DetailPanel>
  );
}

function ClientCollectionFollowUpDialog({
  client,
  close,
}: {
  client: import("../../api/resource-schemas").Client;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const action = useResourceAction();
  const [collectionStatus, setCollectionStatus] = useState(
    typeof client.meta_json.collection_status === "string"
      ? client.meta_json.collection_status
      : "current",
  );
  const [nextDate, setNextDate] = useState(
    typeof client.meta_json.next_follow_up_date === "string"
      ? client.meta_json.next_follow_up_date
      : "",
  );
  const [note, setNote] = useState(
    typeof client.meta_json.collection_note === "string"
      ? client.meta_json.collection_note
      : "",
  );

  async function saveFollowUp(event: FormEvent) {
    event.preventDefault();
    const ok = await action.run(
      () =>
        clientsApi.save(
          store.api,
          context,
          {
            name: client.name,
            contact_name: client.contact_name,
            email: client.email,
            phone: client.phone,
            address: client.address,
            industry: client.industry,
            website: client.website,
            tax_id: client.tax_id,
            notes: client.notes,
            status: client.status,
            meta_json: {
              ...client.meta_json,
              collection_status: collectionStatus,
              next_follow_up_date: nextDate.trim(),
              collection_note: note.trim(),
            },
          },
          client.id,
        ),
      ["clients"],
      "Collection follow-up updated.",
    );
    if (ok) close();
  }

  return (
    <Dialog
      open
      title="Update collection follow-up"
      description={`Track receivable follow-up for ${client.name}.`}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      footer={
        <>
          <Button
            variant="ghost"
            disabled={action.pending}
            onClick={close}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form="client-followup-form"
            pending={action.pending}
          >
            Save follow-up
          </Button>
        </>
      }
    >
      <form
        id="client-followup-form"
        className="grid gap-4"
        onSubmit={(e) => void saveFollowUp(e)}
      >
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
        <FormField label="Collection status">
          <Select
            id="collection-status-select"
            value={collectionStatus}
            onChange={(e) => setCollectionStatus(e.target.value)}
          >
            <option value="current">Current</option>
            <option value="follow_up_needed">Follow-up needed</option>
            <option value="disputed">Disputed</option>
            <option value="on_hold">On hold</option>
          </Select>
        </FormField>
        <FormField label="Next follow-up date">
          <Input
            id="collection-next-date"
            type="date"
            value={nextDate}
            onChange={(e) => setNextDate(e.target.value)}
          />
        </FormField>
        <FormField label="Collection note">
          <Input
            id="collection-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="E.g. Spoke with AP; promised settlement Friday"
          />
        </FormField>
      </form>
    </Dialog>
  );
}

function ClientStatementEmailDialog({
  clientId,
  clientName,
  defaultEmail,
  close,
}: {
  clientId: number;
  clientName: string;
  defaultEmail: string;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const [email, setEmail] = useState(defaultEmail);
  const [subject, setSubject] = useState(`Account Statement — ${organization.name}`);
  const [message, setMessage] = useState(
    `Dear ${clientName},\n\nPlease find your updated account statement link from ${organization.name}.`,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentUrl, setSentUrl] = useState<string | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!email.trim()) {
      setError("Enter a recipient email address.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await communicationsApi.sendStatementEmail(store.api, context, clientId, {
        recipient_email: email.trim(),
        subject: subject.trim(),
        message: message.trim(),
        include_portal_link: true,
      });
      setSentUrl(typeof res.portal_url === "string" ? res.portal_url : "");
    } catch (err) {
      setError(safeMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      title={`Email Statement to ${clientName}`}
      description="Email a tokenized account statement link to this client."
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <form className="space-y-4" onSubmit={(e) => void onSubmit(e)}>
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        {sentUrl !== null && (
          <InlineAlert tone="success">
            Statement email dispatched cleanly.
          </InlineAlert>
        )}
        <FormField label="Recipient email" required>
          <Input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={busy}
          />
        </FormField>
        <FormField label="Subject">
          <Input value={subject} onChange={(e) => setSubject(e.target.value)} disabled={busy} />
        </FormField>
        <FormField label="Message">
          <Input value={message} onChange={(e) => setMessage(e.target.value)} disabled={busy} />
        </FormField>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={close} disabled={busy}>
            {sentUrl !== null ? "Close" : "Cancel"}
          </Button>
          {sentUrl === null && (
            <Button type="submit" pending={busy}>
              Send Statement
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}
