import { DateText } from "../../design-system";
import { renderDocumentPdf } from "../../api/render-document-pdf";
import { useState, useEffect, useRef } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Mail,
  Phone,
  MapPin,
  Globe,
  FileDown,
  Plus,
} from "lucide-react";
import {
  Button,
  buttonVariants,
  DataTable,
  InlineAlert,
  MoneyText,
  LoadingState,
  ErrorState,
  Dialog,
  StatusBadge,
} from "../../design-system";
import { DetailPage } from "../../layouts";
import { cn } from "../../design-system/utils";
import {
  useClients,
  useProjects,
  useResourceAction,
} from "../../api/resource-hooks";
import { clientsApi } from "../../api/clients";
import type { ClientDocument, Project } from "../../api/resource-schemas";
import { safeMessage } from "../../api/errors";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { normalizeCurrency, sumMinor } from "../../domain/money";
import { clientDisplayName } from "./schemas";
import { ClientDialog } from "./client-dialog";
import {
  buildStatement,
  statementPdfSpec,
  statementCurrencyWarning,
  transactionCurrency,
  savedMinor,
} from "./statement";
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
  const [edit, setEdit] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const abort = useRef(new AbortController());
  const urlRef = useRef<string | null>(null);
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
  const documentColumns: ColumnDef<ClientDocument>[] = [
    {
      accessorKey: "reference",
      header: "Reference",
      cell: ({ row }) => (
        <Link
          to={`${base}/${row.original.kind === "quote" ? "quotes" : "invoices"}/${row.original.id}`}
        >
          {row.original.reference}
        </Link>
      ),
    },
    {
      accessorKey: "issue_date",
      header: "Date",
      cell: ({ row }) => <DateText value={row.original.issue_date} />,
    },
    { accessorKey: "project", header: "Project" },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge domain={row.original.kind} value={row.original.status} />
      ),
    },
    {
      accessorKey: "total",
      header: "Gross amount",
      meta: { align: "right" },
      cell: ({ row }) => {
        try {
          const currency = transactionCurrency(
            row.original,
            organization.currency,
          );
          return (
            <MoneyText
              currency={currency}
              minor={savedMinor(
                row.original.total_minor,
                row.original.total,
                currency,
              )}
            />
          );
        } catch {
          return <span>Review saved currency</span>;
        }
      },
    },
  ];
  const projectColumns: ColumnDef<Project>[] = [
    {
      accessorKey: "name",
      header: "Project",
      cell: ({ row }) => (
        <Link to={`${base}/projects/${row.original.id}`}>
          {row.original.name}
        </Link>
      ),
    },
    { accessorKey: "tagline", header: "Scope" },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge domain="project" value={row.original.status} />
      ),
    },
  ];
  const quoteGroups = new Map<string, number>();
  let quoteError = "";
  try {
    for (const d of quotes.data ?? []) {
      const currency = transactionCurrency(d, organization.currency);
      quoteGroups.set(
        currency,
        sumMinor([
          quoteGroups.get(currency) ?? 0,
          savedMinor(d.total_minor, d.total, currency),
        ]),
      );
    }
  } catch (e) {
    quoteError =
      e instanceof Error ? e.message : "Saved currency cannot be displayed.";
  }
  if (clients.isPending)
    return (
      <DetailPage title="Client">
        <LoadingState label="Loading client" />
      </DetailPage>
    );
  if (clients.isError || !client)
    return (
      <DetailPage title="Client unavailable">
        <ErrorState
          description={
            clients.isError ? safeMessage(clients.error) : "Client not found."
          }
          onRetry={() => void clients.refetch()}
        />
      </DetailPage>
    );
  return (
    <DetailPage
      title={clientDisplayName(client)}
      breadcrumbs={<Link to={`${base}/clients`}>Clients</Link>}
      actions={
        <>
          {role !== "viewer" && (
            <Button variant="secondary" onClick={() => setEdit(true)}>
              Edit client
            </Button>
          )}
          {role !== "viewer" && modules.includes("invoices") && (
            <Link
              to={`${base}/invoices/new?clientId=${id}`}
              className={cn(buttonVariants(), "gap-2")}
            >
              <Plus className="h-4 w-4" />
              New invoice
            </Link>
          )}
        </>
      }
    >
      <div className="space-y-6 w-full">
        {/* Client Profile Card */}
        <div className="p-6 rounded-2xl bg-surface border border-border shadow-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-border/80">
            <div>
              <div className="flex items-center gap-3">
                <StatusBadge domain="client" value={client.status} />
                <span className="text-xs font-semibold text-text-primary">
                  Legal Name: {client.name}
                </span>
                {client.industry && (
                  <span className="text-xs px-2 py-0.5 rounded bg-surface-subtle border border-border/70 text-text-secondary">
                    {client.industry}
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-4 text-xs text-text-secondary">
              {client.email && (
                <a
                  href={`mailto:${client.email}`}
                  className="flex items-center gap-1.5 hover:text-primary transition-colors"
                >
                  <Mail className="h-3.5 w-3.5 text-text-tertiary" />
                  {client.email}
                </a>
              )}
              {client.phone && (
                <span className="flex items-center gap-1.5">
                  <Phone className="h-3.5 w-3.5 text-text-tertiary" />
                  {client.phone}
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-6 pt-5">
            <div>
              <span className="text-xs font-medium text-text-tertiary uppercase tracking-wider block mb-1">
                Primary Contact
              </span>
              <p className="text-sm font-semibold text-text-primary">
                {client.contact_name || "—"}
              </p>
            </div>

            <div>
              <span className="text-xs font-medium text-text-tertiary uppercase tracking-wider block mb-1">
                Billing Address
              </span>
              <p className="text-xs text-text-secondary leading-relaxed flex items-start gap-1.5 mt-0.5">
                <MapPin className="h-3.5 w-3.5 text-text-tertiary shrink-0 mt-0.5" />
                <span>{client.address || "No address on file"}</span>
              </p>
            </div>

            <div>
              <span className="text-xs font-medium text-text-tertiary uppercase tracking-wider block mb-1">
                Website & Notes
              </span>
              {client.website ? (
                <a
                  href={client.website.startsWith("http") ? client.website : `https://${client.website}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-primary hover:underline flex items-center gap-1"
                >
                  <Globe className="h-3 w-3" />
                  {client.website}
                </a>
              ) : (
                <span className="text-xs text-text-tertiary">No website</span>
              )}
              {client.notes && (
                <p className="text-xs text-text-tertiary italic mt-1 line-clamp-1">
                  {client.notes}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Projects Section */}
        <div className="rounded-2xl bg-surface border border-border shadow-xs overflow-hidden">
          <div className="p-5 border-b border-border">
            <h3 className="text-base font-semibold text-text-primary">
              Client Projects
            </h3>
            <p className="text-xs text-text-secondary">
              Active and completed contracts assigned to this client.
            </p>
          </div>
          {modules.includes("projects") ? (
            <DataTable
              mode="client"
              label="Client projects"
              data={projects.data ?? []}
              columns={projectColumns}
              getRowId={(r) => String(r.id)}
              loading={projects.isPending}
              error={projects.isError ? safeMessage(projects.error) : undefined}
              onRetry={() => void projects.refetch()}
            />
          ) : (
            <div className="p-5">
              <InlineAlert tone="info">Projects module is disabled.</InlineAlert>
            </div>
          )}
        </div>

        {/* Quotes Section */}
        <div className="rounded-2xl bg-surface border border-border shadow-xs overflow-hidden">
          <div className="p-5 border-b border-border">
            <h3 className="text-base font-semibold text-text-primary">
              Proposals & Cost Estimates
            </h3>
            <p className="text-xs text-text-secondary">
              Historical quotes submitted to this client.
            </p>
          </div>
          {modules.includes("quotes") ? (
            <>
              <DataTable
                mode="client"
                label="Client quotes"
                data={quotes.data ?? []}
                columns={documentColumns}
                getRowId={(r) => String(r.id)}
                loading={quotes.isPending}
                error={quotes.isError ? safeMessage(quotes.error) : undefined}
                onRetry={() => void quotes.refetch()}
              />
              {quoteError ? (
                <div className="p-4 border-t border-border">
                  <InlineAlert tone="error">{quoteError}</InlineAlert>
                </div>
              ) : (
                quotes.isSuccess && (
                  <div className="p-4 bg-surface-subtle/50 border-t border-border flex flex-wrap gap-4 text-xs">
                    {[...quoteGroups].map(([currency, total]) => (
                      <span key={currency} className="text-text-secondary font-medium">
                        Total Quoted ({currency}):{" "}
                        <strong className="text-text-primary tabular-nums">
                          <MoneyText currency={currency} minor={total} />
                        </strong>
                      </span>
                    ))}
                  </div>
                )
              )}
            </>
          ) : (
            <div className="p-5">
              <InlineAlert tone="info">Quotes module is disabled.</InlineAlert>
            </div>
          )}
        </div>

        {/* Statement of Account Section */}
        <div className="rounded-2xl bg-surface border border-border shadow-xs overflow-hidden">
          <div className="p-5 border-b border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-text-primary">
                Statement of Account
              </h3>
              <p className="text-xs text-text-secondary">
                Consolidated financial ledger, billed invoices, and retention tracking.
              </p>
            </div>

            <Button
              disabled={!model || action.pending}
              pending={action.pending}
              className="gap-2 shrink-0"
              onClick={() =>
                void action.run(async () => {
                  if (!model) return;
                  const owner = abort.current;
                  const current = () =>
                    store.isCurrent(context) && !owner.signal.aborted;
                  const bytes = await renderDocumentPdf(
                    statementPdfSpec(
                      organization,
                      client,
                      model,
                      new Date().toLocaleDateString("en-CA"),
                    ),
                    current,
                    owner.signal,
                  );
                  if (!current()) return;
                  if (urlRef.current) URL.revokeObjectURL(urlRef.current);
                  const url = URL.createObjectURL(bytes);
                  urlRef.current = url;
                  setPreview(url);
                })
              }
            >
              <FileDown className="h-4 w-4" />
              View Statement of Account PDF
            </Button>
          </div>

          {!modules.includes("invoices") ? (
            <div className="p-5">
              <InlineAlert tone="info">
                Invoices module is disabled. Financial history is unavailable.
              </InlineAlert>
            </div>
          ) : (
            <div>
              <DataTable
                mode="client"
                label="Client invoices"
                data={invoices.data ?? []}
                columns={documentColumns}
                getRowId={(r) => String(r.id)}
                loading={invoices.isPending}
                error={invoices.isError ? safeMessage(invoices.error) : undefined}
                onRetry={() => void invoices.refetch()}
              />

              {!ready && (
                <div className="p-4 border-t border-border">
                  <InlineAlert tone="warning">
                    Statement totals require the projects and invoices modules and
                    successful history reads.
                  </InlineAlert>
                </div>
              )}
              {moneyError && (
                <div className="p-4 border-t border-border">
                  <InlineAlert tone="error">{moneyError}</InlineAlert>
                </div>
              )}
              {(model?.currencyConflict ||
                (quotes.data ?? []).some(
                  (d) =>
                    !!(d.currency || d.currency_code) &&
                    typeof d.meta_json.currency === "string" &&
                    !!d.meta_json.currency.trim() &&
                    normalizeCurrency(d.meta_json.currency) !==
                      normalizeCurrency(d.currency || d.currency_code),
                )) && (
                <div className="p-4 border-t border-border">
                  <InlineAlert tone="warning">
                    {statementCurrencyWarning}
                  </InlineAlert>
                </div>
              )}

              {/* Currency Breakdown Cards */}
              {model?.groups.map((g) => (
                <div
                  key={g.currency}
                  role="region"
                  aria-label={`${g.currency} summary`}
                  className="p-5 bg-surface-subtle/40 border-t border-border space-y-3"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold px-2 py-0.5 rounded bg-primary/10 text-primary">
                      {g.currency} Currency Ledger
                    </span>
                    <span className="text-xs text-text-tertiary">
                      Separated transaction summary (no cross-currency mixing)
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                    {(
                      [
                        ["contract", "Contracted"],
                        ["billed", "Gross Billed"],
                        ["held", "Retention Held"],
                        ["released", "Retention Released"],
                        ["outstanding", "Net Outstanding"],
                      ] as const
                    ).map(([key, label]) => (
                      <div
                        key={key}
                        className="p-3 rounded-xl bg-surface border border-border/80 shadow-xs"
                      >
                        <span className="text-xs font-medium text-text-tertiary uppercase tracking-wider block mb-0.5">
                          {label}
                        </span>
                        <div className="text-sm font-bold tabular-nums text-text-primary">
                          <MoneyText currency={g.currency} minor={g[key]} />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {edit && (
        <ClientDialog current={client} close={() => setEdit(false)} />
      )}{" "}
      {preview && (
        <Dialog
          open
          title="Statement of Account"
          description="Amounts are grouped by currency. No exchange rates or combined total."
          onOpenChange={(open) => {
            if (!open) clearPreview();
          }}
          footer={
            <a href={preview} download={`statement-${client.id}.pdf`}>
              Download PDF
            </a>
          }
        >
          <iframe
            title="Statement of Account PDF"
            src={preview}
            className="document-preview"
          />
        </Dialog>
      )}
    </DetailPage>
  );
}
