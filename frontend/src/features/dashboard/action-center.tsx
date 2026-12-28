import { Link } from "react-router-dom";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  FolderKanban,
  ReceiptText,
  Sparkles,
  Wallet,
} from "lucide-react";
import {
  Badge,
  DateText,
  DetailPanel,
  InlineAlert,
  MoneyText,
  RelatedList,
  StatusBadge,
  buttonVariants,
} from "../../design-system";
import type { Role } from "../../api/contracts";
import type { Dashboard } from "../../api/dashboard";
import {
  missingModuleDependencies,
  moduleVisible,
} from "../../app/module-registry";
import { canManage, canReadBackOffice } from "../../auth/permissions";
import { formatNumber } from "../../domain/number-format";

function formatQueueCount(count: number, capped?: boolean): string {
  return capped ? `${formatNumber(count)}+` : formatNumber(count);
}

type AttentionItem = {
  key: string;
  label: string;
  count: number;
  why: string;
  amounts: readonly { currency: string; total_minor: number }[];
  actionLabel: string;
  to: string;
  tone: "danger" | "warning" | "info";
};

function activityRoute(
  base: string,
  entityType: string,
  entityId: number,
  eventType: string,
  modules: readonly string[],
  documentKind?: string | null,
): string | null {
  if (!entityId) return null;
  if ((entityType === "credit_note" || entityType === "credit_notes") && modules.includes("invoices"))
    return `${base}/credit-notes/${entityId}`;
  if (entityType === "invoice" && modules.includes("invoices"))
    return `${base}/invoices/${entityId}`;
  if (entityType === "quote" && modules.includes("quotes"))
    return `${base}/quotes/${entityId}`;
  if (entityType === "document" || entityType === "documents") {
    if (documentKind === "quote" && modules.includes("quotes"))
      return `${base}/quotes/${entityId}`;
    if (documentKind === "credit_note" && modules.includes("invoices"))
      return `${base}/credit-notes/${entityId}`;
    if (documentKind === "invoice" && modules.includes("invoices"))
      return `${base}/invoices/${entityId}`;
    if (!documentKind && eventType.includes("quote") && modules.includes("quotes"))
      return `${base}/quotes/${entityId}`;
    return null;
  }
  if ((entityType === "payment_application" || entityType === "payment_applications") && modules.includes("payment_applications"))
    return `${base}/payment-applications/${entityId}`;
  if (entityType === "payment" && modules.includes("payments"))
    return `${base}/payments`;
  if ((entityType === "stock_movement" || entityType === "stock_movements") && modules.includes("inventory"))
    return `${base}/inventory`;
  if ((entityType === "account_entry" || entityType === "account_entries") && modules.includes("customer_accounts"))
    return `${base}/customer_accounts`;
  if ((entityType === "purchase_entry" || entityType === "purchase_entries") && modules.includes("suppliers"))
    return `${base}/suppliers`;
  if ((entityType === "contract" || entityType === "contracts" || entityType === "contract_change_order" || entityType === "contract_change_orders") && modules.includes("projects"))
    return `${base}/projects`;
  if (entityType === "letter" || entityType === "letters") {
    if (modules.includes("letters")) return `${base}/letters`;
  }
  if (
    (entityType === "project" ||
      entityType === "milestone" ||
      entityType === "expense") &&
    modules.includes("projects")
  )
    return entityType === "project"
      ? `${base}/projects/${entityId}`
      : `${base}/projects`;
  if (entityType === "client" && modules.includes("clients"))
    return `${base}/clients/${entityId}`;
  if (entityType === "timesheet" && modules.includes("timesheets"))
    return `${base}/timesheets`;
  if (entityType === "employee" && modules.includes("employees"))
    return `${base}/employees/${entityId}`;
  if (eventType.startsWith("org."))
    return `${base}/settings/profile`;
  return null;
}

export function NeedsAttentionQueue({
  data,
  maturedCount,
  maturedByCurrency,
  modules,
  base,
  userRole,
}: {
  data: Dashboard;
  maturedCount: number;
  maturedByCurrency: ReadonlyArray<{ currency: string; total_minor: number }>;
  modules: readonly string[];
  base: string;
  userRole: Role;
}) {
  if (!canReadBackOffice(userRole)) return null;
  const na = data.needs_attention;
  if (!na && maturedCount === 0) return null;

  const items: AttentionItem[] = [];
  if (modules.includes("invoices") && (na?.overdue_invoices.count ?? 0) > 0) {
    items.push({
      key: "overdue",
      label: `${formatQueueCount(na!.overdue_invoices.count, na!.overdue_invoices.capped)} overdue`,
      count: na!.overdue_invoices.count,
      why: "Invoices past their due date still awaiting collection.",
      amounts: na!.overdue_invoices.by_currency,
      actionLabel: "Review overdue invoices",
      to: `${base}/invoices?status=overdue`,
      tone: "danger",
    });
  }
  if (
    modules.includes("invoices") &&
    (na?.pending_approval_invoices.count ?? 0) > 0
  ) {
    items.push({
      key: "pending_invoices",
      label: `${formatQueueCount(na!.pending_approval_invoices.count, na!.pending_approval_invoices.capped)} awaiting approval`,
      count: na!.pending_approval_invoices.count,
      why: "Invoices waiting for manager approval before customer issue.",
      amounts: na!.pending_approval_invoices.by_currency,
      actionLabel: "Review pending invoices",
      to: `${base}/invoices?status=pending_approval`,
      tone: "warning",
    });
  }
  if (modules.includes("invoices") && maturedCount > 0) {
    items.push({
      key: "matured_retention",
      label: `${formatNumber(maturedCount)} matured ${maturedCount === 1 ? "retention" : "retentions"}`,
      count: maturedCount,
      why: "Held retention whose release date has arrived.",
      amounts: maturedByCurrency,
      actionLabel: "Review retention release",
      to: `${base}/invoices`,
      tone: "warning",
    });
  }
  if (modules.includes("quotes") && (na?.expiring_quotes_7d.count ?? 0) > 0) {
    const q = na!.expiring_quotes_7d;
    items.push({
      key: "expiring_quotes",
      label: `${formatQueueCount(q.count, q.capped)} expiring ${!q.capped && q.count === 1 ? "quote" : "quotes"}`,
      count: q.count,
      why: "Open quotes reaching their validity deadline within 7 days.",
      amounts: q.by_currency,
      actionLabel: "Follow up on quotes",
      to: `${base}/quotes?status=open`,
      tone: "info",
    });
  }
  if (
    modules.includes("projects") &&
    (na?.upcoming_milestones_7d.count ?? 0) > 0
  ) {
    const m = na!.upcoming_milestones_7d;
    items.push({
      key: "upcoming_milestones",
      label: `${formatQueueCount(m.count, m.capped)} upcoming ${!m.capped && m.count === 1 ? "milestone" : "milestones"}`,
      count: m.count,
      why: "Project milestones targeting completion within the next 7 days.",
      amounts: [],
      actionLabel: "Open projects",
      to: `${base}/projects`,
      tone: "info",
    });
  }
  if (
    moduleVisible("timesheets", modules, userRole) &&
    canManage(userRole) &&
    (na?.pending_timesheets.count ?? 0) > 0
  ) {
    const t = na!.pending_timesheets;
    items.push({
      key: "pending_timesheets",
      label: `${formatQueueCount(t.count, t.capped)} submitted ${!t.capped && t.count === 1 ? "timesheet" : "timesheets"}`,
      count: t.count,
      why: "Worker hours waiting for approval before billing or payroll.",
      amounts: [],
      actionLabel: "Approve timesheets",
      to: `${base}/timesheets`,
      tone: "info",
    });
  }

  return (
    <section aria-label="Needs attention" className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <AlertTriangle
            className="h-4 w-4 text-muted-foreground"
            aria-hidden="true"
          />
          <h2 className="text-base font-semibold text-foreground">
            Needs attention
          </h2>
        </div>
        <span className="text-xs text-muted-foreground">
          {items.length > 0
            ? `${items.length} action ${items.length === 1 ? "item" : "items"}`
            : "All clear"}
        </span>
      </div>
      {items.length === 0 ? (
        <InlineAlert tone="success">
          All caught up — no overdue invoices, pending approvals, or expiring
          items right now.
        </InlineAlert>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {items.map((item) => (
            <div
              key={item.key}
              className="border border-border bg-card p-4 flex flex-col justify-between gap-3"
            >
              <div className="grid gap-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Badge tone={item.tone}>{item.label}</Badge>
                  {item.amounts.length > 0 && (
                    <span className="text-sm font-semibold tabular-nums text-foreground">
                      {item.amounts.map((amt, i) => (
                        <span key={amt.currency}>
                          {i > 0 && " · "}
                          <MoneyText
                            currency={amt.currency}
                            minor={amt.total_minor}
                          />
                        </span>
                      ))}
                    </span>
                  )}
                </div>
                <p className="text-sm text-muted-foreground">{item.why}</p>
              </div>
              <div>
                <Link
                  className={buttonVariants({ variant: "secondary", size: "sm" })}
                  to={item.to}
                >
                  {item.actionLabel}
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function TodayNextSevenDaysPanel({
  data,
  modules,
  base,
}: {
  data: Dashboard;
  modules: readonly string[];
  base: string;
}) {
  const items = data.upcoming_7d.filter((item) => {
    if (item.item_type === "invoice_due") return modules.includes("invoices");
    if (item.item_type === "quote_expiring") return modules.includes("quotes");
    return modules.includes("projects");
  });

  if (
    !modules.includes("invoices") &&
    !modules.includes("quotes") &&
    !modules.includes("projects")
  ) {
    return null;
  }

  return (
    <RelatedList
      title="Today & next 7 days"
      count={items.length}
      state={items.length === 0 ? "empty" : "ready"}
      emptyText="No invoices, quotes, or milestones due in the next 7 days."
    >
      <div className="grid gap-2">
        {items.map((item) => {
          const href =
            item.item_type === "invoice_due"
              ? `${base}/invoices/${item.id}`
              : item.item_type === "quote_expiring"
                ? `${base}/quotes/${item.id}`
                : `${base}/projects/${item.id}`;
          const kindLabel =
            item.item_type === "invoice_due"
              ? "Invoice due"
              : item.item_type === "quote_expiring"
                ? "Quote expiring"
                : "Milestone target";
          return (
            <div
              key={`${item.item_type}:${item.id}:${item.milestone_id ?? 0}`}
              className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 last:border-b-0 last:pb-0"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <CalendarClock
                    className="h-3.5 w-3.5 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Link className="font-medium text-sm" to={href}>
                    {item.reference || item.title || `#${item.id}`}
                  </Link>
                  <Badge tone="neutral">{kindLabel}</Badge>
                </div>
                {item.title && item.reference && (
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {item.title}
                  </p>
                )}
              </div>
              <div className="text-right tabular-nums">
                {item.amount_minor > 0 && (
                  <p className="text-sm font-medium">
                    <MoneyText
                      currency={item.currency}
                      minor={item.amount_minor}
                    />
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  Due <DateText value={item.due_date} />
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </RelatedList>
  );
}

export function CashCollectionPanel({
  data,
  orgCurrency,
  invoicesEnabled,
}: {
  data: Dashboard;
  orgCurrency: string;
  invoicesEnabled: boolean;
}) {
  if (!invoicesEnabled || !data.cash_summary) return null;
  const cs = data.cash_summary;
  const currencies = [
    ...new Set([
      orgCurrency,
      ...cs.collected_month_by_currency.map((c) => c.currency),
      ...cs.overdue_by_currency.map((c) => c.currency),
      ...cs.due_soon_7d_by_currency.map((c) => c.currency),
    ]),
  ].sort();

  const findAmt = (
    list: readonly { currency: string; total_minor: number }[],
    currency: string,
  ) => list.find((c) => c.currency === currency)?.total_minor ?? 0;

  return (
    <DetailPanel title="Cash collection summary">
      <div className="grid gap-3">
        <p className="dashboard-period-note">
          Receipts posted this calendar month alongside overdue and 7-day
          receivables. Separate currencies are shown individually.
        </p>
        {currencies.map((cur) => (
          <div
            key={cur}
            className="grid grid-cols-2 sm:grid-cols-4 gap-3 border-b border-border pb-3 last:border-b-0 last:pb-0"
          >
            <div>
              <p className="text-xs text-muted-foreground">
                Collected this month
              </p>
              <p className="text-sm font-semibold tabular-nums">
                <MoneyText
                  currency={cur}
                  minor={findAmt(cs.collected_month_by_currency, cur)}
                />
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Overdue today</p>
              <p className="text-sm font-semibold tabular-nums">
                <MoneyText
                  currency={cur}
                  minor={findAmt(cs.overdue_by_currency, cur)}
                />
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Due within 7 days</p>
              <p className="text-sm font-semibold tabular-nums">
                <MoneyText
                  currency={cur}
                  minor={findAmt(cs.due_soon_7d_by_currency, cur)}
                />
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">
                Expected receipts (overdue + 7d)
              </p>
              <p className="text-sm font-semibold tabular-nums">
                <MoneyText
                  currency={cur}
                  minor={findAmt(cs.expected_receipts_by_currency, cur)}
                />
              </p>
            </div>
          </div>
        ))}
      </div>
    </DetailPanel>
  );
}

export function ActiveProjectsSummaryPanel({
  data,
  modules,
  base,
}: {
  data: Dashboard;
  modules: readonly string[];
  base: string;
}) {
  if (!modules.includes("projects")) return null;
  const items = data.active_projects_summary;
  return (
    <RelatedList
      title="Active projects & next milestones"
      count={items.length}
      state={items.length === 0 ? "empty" : "ready"}
      emptyText="No active projects yet. Create a project to track milestones and billing."
      viewAllTo={`${base}/projects`}
      viewAllLabel="View all projects"
    >
      <div className="grid gap-3">
        {items.map((p) => (
          <div
            key={p.id}
            className="flex flex-wrap items-start justify-between gap-2 border-b border-border pb-2 last:border-b-0 last:pb-0"
          >
            <div className="min-w-0 grid gap-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <FolderKanban
                  className="h-3.5 w-3.5 text-muted-foreground"
                  aria-hidden="true"
                />
                <Link className="font-medium text-sm" to={`${base}/projects/${p.id}`}>
                  {p.name}
                </Link>
                <StatusBadge domain="project" value={p.status} />
              </div>
              <p className="text-xs text-muted-foreground">
                {p.next_milestone_title ? (
                  <>
                    Next milestone: <strong>{p.next_milestone_title}</strong>
                    {p.next_milestone_due ? (
                      <>
                        {" "}
                        · Due <DateText value={p.next_milestone_due} />
                      </>
                    ) : null}
                  </>
                ) : (
                  "No upcoming milestones — open project to plan stages"
                )}
              </p>
            </div>
            <div className="text-right text-xs tabular-nums text-muted-foreground">
              <p className="text-sm font-medium text-foreground">
                <MoneyText
                  currency={p.currency}
                  minor={p.contract_value_minor}
                />
              </p>
              {p.end_date ? (
                <p>
                  Target <DateText value={p.end_date} />
                </p>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </RelatedList>
  );
}

export function WorkspaceActivityFeedPanel({
  data,
  modules,
  base,
}: {
  data: Dashboard;
  modules: readonly string[];
  base: string;
}) {
  const feed = data.recent_activity_feed.filter((item) => {
    if (item.entity_type === "invoice" || item.entity_type === "credit_note" || item.entity_type === "credit_notes")
      return modules.includes("invoices");
    if (item.entity_type === "quote") return modules.includes("quotes");
    if (item.entity_type === "document" || item.entity_type === "documents")
      return modules.includes("invoices") || modules.includes("quotes");
    if (item.entity_type === "payment_application" || item.entity_type === "payment_applications")
      return modules.includes("payment_applications");
    if (item.entity_type === "payment") return modules.includes("payments");
    if (item.entity_type === "stock_movement" || item.entity_type === "stock_movements")
      return modules.includes("inventory");
    if (item.entity_type === "account_entry" || item.entity_type === "account_entries")
      return modules.includes("customer_accounts");
    if (item.entity_type === "purchase_entry" || item.entity_type === "purchase_entries")
      return modules.includes("suppliers");
    if (item.entity_type === "letter" || item.entity_type === "letters")
      return modules.includes("letters");
    if (
      item.entity_type === "project" ||
      item.entity_type === "milestone" ||
      item.entity_type === "expense" ||
      item.entity_type === "contract" ||
      item.entity_type === "contracts" ||
      item.entity_type === "contract_change_order" ||
      item.entity_type === "contract_change_orders"
    )
      return modules.includes("projects");
    if (item.entity_type === "client") return modules.includes("clients");
    if (item.entity_type === "timesheet") return modules.includes("timesheets");
    if (item.entity_type === "employee") return modules.includes("employees");
    return true;
  });

  if (feed.length === 0) return null;

  return (
    <RelatedList title="Recent workspace events" count={feed.length} state="ready">
      <div className="grid gap-2">
        {feed.map((evt) => {
          const to = activityRoute(
            base,
            evt.entity_type,
            evt.entity_id,
            evt.event_type,
            modules,
            evt.document_kind,
          );
          return (
            <div
              key={evt.id}
              className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 last:border-b-0 last:pb-0 text-sm"
            >
              <div className="min-w-0">
                <p className="font-medium text-foreground">
                  {to ? <Link to={to}>{evt.summary}</Link> : evt.summary}
                </p>
                <p className="text-xs text-muted-foreground">
                  {evt.actor_name} · <DateText value={evt.created_at} />
                </p>
              </div>
              {to && (
                <Link
                  className={buttonVariants({ variant: "ghost", size: "sm" })}
                  to={to}
                >
                  Open
                </Link>
              )}
            </div>
          );
        })}
      </div>
    </RelatedList>
  );
}

export function ModuleSetupPrompts({
  data,
  modules,
  base,
  userRole,
}: {
  data: Dashboard;
  modules: readonly string[];
  base: string;
  userRole: Role;
}) {
  if (!canReadBackOffice(userRole)) return null;

  const prompts: Array<{
    key: string;
    title: string;
    description: string;
    actionLabel: string;
    to: string;
    blockedReason?: string;
    icon: typeof Sparkles;
  }> = [];

  const checkSetup = (
    moduleId: string,
    count: number,
    title: string,
    description: string,
    actionLabel: string,
    to: string,
    icon: typeof Sparkles,
  ) => {
    if (!modules.includes(moduleId)) return;
    const missing = missingModuleDependencies(moduleId, modules);
    if (missing.length > 0) {
      prompts.push({
        key: `${moduleId}:dep`,
        title: `${title} needs setup dependency`,
        description: `Turn on ${missing.join(" and ")} in Workspace Settings > Modules to unlock ${title.toLowerCase()}.`,
        actionLabel: "Open module settings",
        to: `${base}/settings/modules`,
        blockedReason: `Requires ${missing.join(", ")}`,
        icon,
      });
      return;
    }
    if (count === 0) {
      prompts.push({
        key: moduleId,
        title,
        description,
        actionLabel,
        to,
        icon,
      });
    }
  };

  checkSetup(
    "clients",
    data.stats.clients,
    "Clients",
    "Add your first customer profile for quotes, invoices, and statements.",
    "Add your first client",
    `${base}/clients`,
    Sparkles,
  );
  checkSetup(
    "projects",
    data.stats.projects,
    "Projects",
    "Create your first project to track budgets, milestones, and costs.",
    "Create your first project",
    `${base}/projects?new=1`,
    FolderKanban,
  );
  checkSetup(
    "quotes",
    data.stats.quotes,
    "Quotes",
    "Send your first formal quote or rate schedule to a customer.",
    "Create your first quote",
    `${base}/quotes/new`,
    ReceiptText,
  );
  checkSetup(
    "invoices",
    data.stats.invoices,
    "Invoices",
    "Issue an invoice to track receivables, payments, and due dates.",
    "Create your first invoice",
    `${base}/invoices/new`,
    Wallet,
  );
  checkSetup(
    "employees",
    data.stats.employees,
    "Employees",
    "Add team workers to enable time tracking, cost burn, and payroll.",
    "Add your first employee",
    `${base}/employees`,
    CheckCircle2,
  );
  checkSetup(
    "timesheets",
    data.stats.timesheets,
    "Timesheets",
    "Log weekly hours against projects so labor costs and billable work stay current.",
    "Open timesheets",
    `${base}/timesheets`,
    Clock,
  );

  if (prompts.length === 0) return null;

  return (
    <DetailPanel title="Finish setting up enabled modules">
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        {prompts.map((p) => {
          const Icon = p.icon;
          return (
            <div
              key={p.key}
              className="border border-border bg-card p-3 flex flex-col justify-between gap-2"
            >
              <div className="grid gap-1">
                <div className="flex items-center gap-2">
                  <Icon
                    className="h-4 w-4 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <span className="text-sm font-semibold text-foreground">
                    {p.title}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">{p.description}</p>
              </div>
              <div>
                <Link
                  className={buttonVariants({
                    variant: p.blockedReason ? "secondary" : "primary",
                    size: "sm",
                  })}
                  to={p.to}
                >
                  {p.actionLabel}
                </Link>
              </div>
            </div>
          );
        })}
      </div>
    </DetailPanel>
  );
}
