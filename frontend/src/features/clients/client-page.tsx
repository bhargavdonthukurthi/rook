import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Building2, FileDown, Plus } from "lucide-react";
import {
  Breadcrumbs,
  Button,
  buttonVariants,
  DetailGrid,
  DetailPanel,
  Dialog,
  ErrorState,
  HighlightsPanel,
  InlineAlert,
  LoadingState,
  MoneyText,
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
import { useDocumentStyle } from "../documents/document-style";
import { canEditRecords } from "../../auth/permissions";
import { localCalendarDate } from "../../domain/dates";
import { clientDisplayName, websiteHref } from "./schemas";
import { ClientDialog } from "./client-dialog";
import { ClientDocumentDesigns } from "./client-document-designs";
import { ClientRelatedTab } from "./client-related-tab";
import { ClientStatementTab } from "./client-statement-tab";
import { ClientGoodsTab } from "../goods-ledger/client-goods-tab";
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
  const clients = useClients();
  const action = useResourceAction();
  const documentStyle = useDocumentStyle();
  const [tab, setTab] = useTabParam(CLIENT_TABS, "details");
  const [edit, setEdit] = useState(false);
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
  const projects = useProjects(modules.includes("projects"), id);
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
  const canEdit = canEditRecords(role);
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
          {model.groups.map((g) => (
            <span key={g.currency}>
              <span className="text-secondary">{g.currency}</span>{" "}
              <MoneyText currency={g.currency} minor={g[key]} />
            </span>
          ))}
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
      {edit && <ClientDialog current={client} close={() => setEdit(false)} />}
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
