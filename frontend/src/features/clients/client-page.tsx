import { DateText } from "../../design-system";
import { renderDocumentPdf } from "../../api/render-document-pdf";
import { useState, useEffect, useRef } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Button,
  DataTable,
  InlineAlert,
  MoneyText,
  LoadingState,
  ErrorState,
  Dialog,
  StatusBadge,
} from "../../design-system";
import { DetailPage, FormSection } from "../../layouts";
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
            <Button onClick={() => setEdit(true)}>Edit client</Button>
          )}
          {role !== "viewer" && modules.includes("invoices") && (
            <Link to={`${base}/invoices/new?clientId=${id}`}>New invoice</Link>
          )}
        </>
      }
    >
      <FormSection title="Profile">
        <p>Legal name: {client.name}</p>
        <p>
          {client.contact_name} · {client.email} · {client.phone}
        </p>
        <p>{client.address}</p>
        <p>
          {client.industry} · {client.website}
        </p>
        <p>{client.notes}</p>
        <StatusBadge domain="client" value={client.status} />
      </FormSection>
      <FormSection title="Projects">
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
          <InlineAlert tone="info">Projects module is disabled.</InlineAlert>
        )}
      </FormSection>
      <FormSection title="Quotes">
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
              <InlineAlert tone="error">{quoteError}</InlineAlert>
            ) : (
              quotes.isSuccess &&
              [...quoteGroups].map(([currency, total]) => (
                <p key={currency}>
                  Quoted ({currency}):{" "}
                  <MoneyText currency={currency} minor={total} />
                </p>
              ))
            )}
          </>
        ) : (
          <InlineAlert tone="info">Quotes module is disabled.</InlineAlert>
        )}
      </FormSection>
      <FormSection title="Statement of account">
        {!modules.includes("invoices") ? (
          <InlineAlert tone="info">
            Invoices module is disabled. Financial history is unavailable.
          </InlineAlert>
        ) : (
          <>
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
              <InlineAlert tone="warning">
                Statement totals require the projects and invoices modules and
                successful history reads.
              </InlineAlert>
            )}
            {moneyError && <InlineAlert tone="error">{moneyError}</InlineAlert>}
            {(model?.currencyConflict ||
              (quotes.data ?? []).some(
                (d) =>
                  !!(d.currency || d.currency_code) &&
                  typeof d.meta_json.currency === "string" &&
                  !!d.meta_json.currency.trim() &&
                  normalizeCurrency(d.meta_json.currency) !==
                    normalizeCurrency(d.currency || d.currency_code),
              )) && (
              <InlineAlert tone="warning">
                {statementCurrencyWarning}
              </InlineAlert>
            )}
            {model?.groups.map((g) => (
              <section
                className="detail-panel"
                aria-label={`${g.currency} summary`}
                key={g.currency}
              >
                <h3>{g.currency}</h3>
                {(
                  [
                    "contract",
                    "billed",
                    "held",
                    "released",
                    "outstanding",
                  ] as const
                ).map((key) => (
                  <p key={key}>
                    {
                      {
                        contract: "Total Contracted",
                        billed: "Total Gross Billed",
                        held: "Retention Held",
                        released: "Retention Released",
                        outstanding: "Net Outstanding",
                      }[key]
                    }
                    : <MoneyText currency={g.currency} minor={g[key]} />
                  </p>
                ))}
              </section>
            ))}
            <Button
              disabled={!model || action.pending}
              pending={action.pending}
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
              View Statement of Account PDF
            </Button>
          </>
        )}
      </FormSection>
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
