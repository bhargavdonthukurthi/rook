import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { documentsApi } from "../../api/documents";
import { safeMessage } from "../../api/errors";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import {
  EmptyState, ErrorState, InlineAlert, LoadingState, MoneyText, StatCard,
} from "../../design-system";
import { DashboardPage } from "../../layouts";
import type { documentReportRoutes } from "./public";

type Kind = keyof typeof documentReportRoutes;
const labels = { quote: "Quotes", invoice: "Invoices", credit_note: "Credit notes" } as const;
const lists = { quote: "quotes", invoice: "invoices", credit_note: "credit-notes" } as const;
const quoteValues = [
  ["total", "Total quoted", "Latest active priced revisions, including drafts"],
  ["approved", "Accepted quotes", "Accepted or paid"],
  ["pending", "Other quotes", "All other statuses"],
] as const;
const creditValues = [
  ["total", "Total credit notes", "Active, excluding voids"],
  ["approved", "Issued credits", "Approved credit notes"],
  ["pending", "Draft credits", "Not yet approved"],
] as const;
const receivables = [
  ["outstanding", "Outstanding", "Open balance"],
  ["overdue", "Overdue", "Past due date"],
  ["dueToday", "Due today", "Maturing today"],
  ["due30", "Due within 30 days", "Tomorrow through day 30"],
] as const;

function QuoteNegotiation() {
  const { context } = useWorkspace();
  const { store } = useAuth();
  const query = useQuery({
    queryKey: queryKey(context, "quote-analytics"),
    queryFn: ({ signal }) => documentsApi.quoteAnalytics(store.api, context, signal),
    enabled: context.orgId !== null,
  });
  if (query.isPending) return <LoadingState label="Loading quotation negotiation analytics" />;
  if (query.isError) return <ErrorState title="Could not load quotation negotiation analytics" description={safeMessage(query.error)} onRetry={() => void query.refetch()} />;
  const a = query.data;
  return (
    <section aria-label="Quotation negotiation analytics" className="metric-grid">
      <StatCard label="Win rate" scope="Accepted vs declined" value={`${a.win_rate_percent}%`} />
      <StatCard label="Converted to invoice" scope="Distinct quotation families linked by active, non-void invoices" value={a.converted_count} />
      <StatCard label="Avg revisions" scope="Latest active quote revisions" value={a.avg_revisions} />
      <StatCard label="Avg approval rounds" scope="Per quotation with a customer response" value={a.avg_approval_rounds} />
      <StatCard label="Under negotiation" scope="Latest active quotes under negotiation" value={a.under_negotiation_count} />
      <StatCard label="Overdue follow-ups" scope="Active quotes with a past follow-up" value={a.overdue_follow_ups_count} />
    </section>
  );
}

function DocumentReport({ kind }: { kind: Kind }) {
  const { context } = useWorkspace();
  const { store } = useAuth();
  const query = useQuery({
    queryKey: queryKey(context, "documents", kind, "financial-summary"),
    queryFn: ({ signal }) => documentsApi.financialSummary(store.api, context, kind, signal),
    enabled: context.orgId !== null,
    retry: false,
  });
  const groups = query.data?.groups ?? [];
  const values = kind === "quote" ? quoteValues : kind === "credit_note" ? creditValues : receivables;
  return (
    <DashboardPage
      title={kind === "quote" ? "Commercial reports" : `Financial reports: ${labels[kind]}`}
      breadcrumbs={<Link to={`/org/${context.orgId}/reports`}>Reports</Link>}
      description="All dates for this organization. Values use active records and the latest quotation revision, grouped by currency. Listing filters do not apply."
      actions={<Link to={`/org/${context.orgId}/${lists[kind]}`}>View {labels[kind].toLowerCase()}</Link>}
    >
      {query.isError ? (
        <ErrorState title="Could not load document values" description={safeMessage(query.error)} onRetry={() => void query.refetch()} />
      ) : query.isPending ? (
        <LoadingState label="Loading document values" />
      ) : (
        <>
          {query.data.has_currency_conflict && <InlineAlert tone="warning">Stored document currency is used. Metadata contains a different currency; no conversion has been made.</InlineAlert>}
          {groups.length === 0 && <EmptyState title="No document values to report" description={kind === "quote" ? "Priced quotes will appear here. Rates-only quotes do not contribute monetary values." : `${labels[kind]} will appear here when available.`} />}
          {groups.map((group) => (
            <section key={group.currency} aria-label={`${group.currency} summary`}>
              <h2>{group.currency}</h2>
              <div className="metric-grid">
                {values.map(([key, label, scope]) => (
                  <StatCard key={key} label={label} scope={scope} value={<MoneyText currency={group.currency} minor={group[key]} />} />
                ))}
                {kind === "invoice" && <StatCard label="Avg. days (issue to update)" scope="Paid invoices proxy: issue date to last update" value={group.paidCount ? `${Math.round(group.paidDays / group.paidCount)} days` : "No paid history"} />}
              </div>
            </section>
          ))}
        </>
      )}
      {kind === "quote" && <QuoteNegotiation />}
    </DashboardPage>
  );
}

export const CommercialReport = () => <DocumentReport kind="quote" />;
export const InvoiceReport = () => <DocumentReport kind="invoice" />;
export const CreditNoteReport = () => <DocumentReport kind="credit_note" />;
