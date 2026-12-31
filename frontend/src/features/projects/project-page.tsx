import { ContractsPanel } from "../billing/public";
import { ProjectFinancials } from "../billing/public";
import { useState, useMemo } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { FolderKanban, Trash2 } from "lucide-react";
import {
  Badge,
  Breadcrumbs,
  Button,
  buttonVariants,
  ConfirmDialog,
  CurrencyAmount,
  DataTable,
  DateText,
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
  RelatedList,
  RowActions,
  Select,
  StatusBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  useTabParam,
} from "../../design-system";
import { DetailPage, RecordPage } from "../../layouts";
import { useResourceAction } from "../../api/resource-hooks";
import { clientsApi } from "../../api/clients";
import { paymentApplicationsApi } from "../../api/payment-applications";
import { projectsApi, type ProjectDocument } from "../../api/projects";
import type { Milestone, Expense } from "../../api/resource-schemas";
import type { PaymentApplicationRecord } from "../../domain/payment-application";
import { safeMessage } from "../../api/errors";
import { useAuth } from "../../auth/provider";
import { canEditNonRetail, canManage, canSeeCost } from "../../auth/permissions";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { normalizeCurrency } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";
import { formatProjectScope } from "./schemas";
import { savedMinor } from "../clients/public";
import { clientDisplayName } from "../clients/public";
import { ProjectDialog } from "./project-dialog";
import { ProjectBudgetPanel } from "./budget-panel";
import { ProjectCrewPanel } from "./team-panel";
import { MilestoneDialog, ExpenseDialog } from "./child-dialogs";
import { milestonePayload } from "./schemas";
import "./projects.css";
type Removal = {
  kind: "milestone" | "expense" | "project";
  id: number;
  name: string;
};
const PROJECT_TABS = [
  "details",
  "crew",
  "budget",
  "milestones",
  "expenses",
  "contracts",
  "progress",
  "documents",
  "financials",
] as const;
const DOC_TYPE_LABELS: Record<string, string> = {
  LPO: "LPO",
  LOA: "LOA",
  SIGNED_CONTRACT: "Signed contract",
  SIGNED_TIMESHEET: "Signed timesheet",
  OTHER: "Other",
};
type ProjectTab = (typeof PROJECT_TABS)[number];
const isProjectTab = (value: string): value is ProjectTab =>
  (PROJECT_TABS as readonly string[]).includes(value);
export default function ProjectPage() {
  const { projectId } = useParams();
  const id = Number(projectId);
  const { store } = useAuth();
  const { context, role, organization, modules } = useWorkspace();
  const action = useResourceAction();
  const navigate = useNavigate();
  const { pending, run } = action;
  const valid = Number.isSafeInteger(id) && id > 0;
  const [tab, setTab] = useTabParam(PROJECT_TABS, "details");
  const project = useQuery({
    queryKey: queryKey(context, "project", id),
    queryFn: ({ signal }) => projectsApi.get(store.api, context, id, signal),
    enabled: valid,
    retry: false,
  });
  const milestones = useQuery({
    queryKey: queryKey(context, "milestones", id),
    queryFn: ({ signal }) =>
      projectsApi.milestones(store.api, context, id, signal),
    enabled: valid,
    retry: false,
  });
  const expenses = useQuery({
    queryKey: queryKey(context, "expenses", id),
    queryFn: ({ signal }) =>
      projectsApi.expenses(store.api, context, id, signal),
    enabled: valid,
    retry: false,
  });
  const showPaymentApps = modules.includes("payment_applications");
  const paymentApps = useQuery({
    queryKey: queryKey(context, "payment-applications", "project", id),
    queryFn: ({ signal }) =>
      paymentApplicationsApi.list(store.api, context, { project_id: id }, signal),
    enabled: valid && showPaymentApps,
    retry: false,
  });
  const clientId = project.data?.client_id;
  const clients = useQuery({
    queryKey: queryKey(context, "clients", "detail", clientId),
    queryFn: ({ signal }) => clientsApi.search(store.api, context, { id: clientId ?? undefined, include_archived: true, limit: 1 }, signal),
    enabled: modules.includes("clients") && !!clientId,
    retry: false,
  });
  const projectDocs = useQuery({
    queryKey: queryKey(context, "project-documents", id),
    queryFn: ({ signal }) =>
      projectsApi.documents(store.api, context, id, signal),
    enabled: valid && tab === "documents",
    retry: false,
  });
  const [edit, setEdit] = useState(false);
  const [authorizeOpen, setAuthorizeOpen] = useState(false);
  const [authMethod, setAuthMethod] = useState<"CONTRACT_SIGNED" | "LPO" | "LOA">("LPO");
  const [authRef, setAuthRef] = useState("");
  const [authNotes, setAuthNotes] = useState("");
  const [authFile, setAuthFile] = useState<File | null>(null);
  const [docOpen, setDocOpen] = useState(false);
  const [docType, setDocType] = useState<"LPO" | "LOA" | "SIGNED_CONTRACT" | "SIGNED_TIMESHEET" | "OTHER">("LPO");
  const [docTitle, setDocTitle] = useState("");
  const [docRef, setDocRef] = useState("");
  const [docNotes, setDocNotes] = useState("");
  const [docFile, setDocFile] = useState<File | null>(null);
  const [milestone, setMilestone] = useState<Milestone | "new" | null>(null);
  const [expense, setExpense] = useState<Expense | "new" | null>(null);
  const [approving, setApproving] = useState<Milestone | null>(null);
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [lifecycle, setLifecycle] = useState<"archive" | "restore" | null>(null);
  const currency = normalizeCurrency(organization.currency);
  const editable = canEditNonRetail(role) && !project.data?.archived_at;
  const invoicesEnabled = modules.includes("invoices");
  const milestoneColumns = useMemo<ColumnDef<Milestone>[]>(
    () => [
      tableTextColumn({ accessorKey: "title", header: "Milestone" }),
      tableAmountColumn({
        accessorKey: "billing_percentage",
        header: "Billing %",
        cell: ({ row }) => `${formatNumber(row.original.billing_percentage)}%`,
      }),
      tableAmountColumn({
        accessorKey: "amount",
        header: "Amount",
        cell: ({ row }) => (
          <CurrencyAmount
            currency={currency!}
            minor={savedMinor(
              row.original.amount_minor,
              row.original.amount,
              currency!,
            )}
          />
        ),
      }),
      tableTextColumn({
        id: "owner",
        header: "Owner",
        accessorFn: (m) =>
          typeof m.meta_json.owner_name === "string"
            ? m.meta_json.owner_name
            : "",
        cell: ({ row }) =>
          typeof row.original.meta_json.owner_name === "string" &&
          row.original.meta_json.owner_name.trim()
            ? row.original.meta_json.owner_name.trim()
            : "Unassigned",
      }),
      tableTokenColumn({
        id: "due_date",
        header: "Due date",
        accessorFn: (m) =>
          typeof m.meta_json.due_date === "string" ? m.meta_json.due_date : "",
        cell: ({ row }) => (
          <DateText
            value={
              typeof row.original.meta_json.due_date === "string"
                ? row.original.meta_json.due_date
                : ""
            }
          />
        ),
      }),
      tableTokenColumn({
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => (
          <StatusBadge domain="milestone" value={row.original.status} />
        ),
      }),
      tableTokenColumn(
        {
          id: "actions",
          header: "Actions",
          enableSorting: false,
          cell: ({ row }) => {
            const m = row.original;
            return (
              <RowActions
                subject={m.title}
                primary={
                  editable
                    ? {
                        label: "Edit",
                        disabled: pending,
                        onSelect: () => setMilestone(m),
                      }
                    : undefined
                }
                items={[
                  ...(editable && m.status === "Pending"
                    ? [
                        {
                          label: "Approve",
                          disabled: pending,
                          onSelect: () => setApproving(m),
                        },
                      ]
                    : []),
                  ...(editable && invoicesEnabled && m.status === "Approved"
                    ? [
                        {
                          label: "Invoice",
                          href: `/org/${context.orgId}/invoices/linked/milestone/${m.id}?projectId=${id}`,
                        },
                      ]
                    : []),
                  ...(m.invoice_id && invoicesEnabled
                    ? [
                        {
                          label: "Open invoice",
                          href: `/org/${context.orgId}/invoices/${m.invoice_id}`,
                        },
                      ]
                    : []),
                  ...(canManage(role)
                    ? [
                        {
                          label: "Archive",
                          icon: <Trash2 />,
                          destructive: true,
                          onSelect: () =>
                            setRemoval({
                              kind: "milestone",
                              id: m.id,
                              name: m.title,
                            }),
                        },
                      ]
                    : []),
                ]}
              />
            );
          },
        },
        "actions",
      ),
    ],
    [editable, pending, currency, role, context.orgId, id, invoicesEnabled],
  );
  const expenseColumns = useMemo<ColumnDef<Expense>[]>(
    () => [
      tableTokenColumn({ accessorKey: "type", header: "Category" }),
      tableTextColumn({ accessorKey: "description", header: "Description" }),
      tableTokenColumn({
        accessorKey: "date_logged",
        header: "Date",
        cell: ({ row }) => <DateText value={row.original.date_logged} />,
      }),
      tableAmountColumn({
        accessorKey: "amount",
        header: "Amount",
        cell: ({ row }) => (
          <CurrencyAmount
            currency={currency!}
            minor={savedMinor(
              row.original.amount_minor,
              row.original.amount,
              currency!,
            )}
          />
        ),
      }),
      tableTokenColumn(
        {
          id: "actions",
          header: "Actions",
          enableSorting: false,
          cell: ({ row }) => (
            <RowActions
              subject={row.original.description}
              primary={
                editable
                  ? { label: "Edit", onSelect: () => setExpense(row.original) }
                  : undefined
              }
              items={
                canManage(role)
                  ? [
                      {
                        label: "Archive",
                        icon: <Trash2 />,
                        destructive: true,
                        onSelect: () =>
                          setRemoval({
                            kind: "expense",
                            id: row.original.id,
                            name: row.original.description,
                          }),
                      },
                    ]
                  : []
              }
            />
          ),
        },
        "actions",
      ),
    ],
    [editable, role, currency],
  );
  const projectsPath = `/org/${context.orgId}/projects`;
  if (!currency)
    return (
      <InlineAlert tone="error">
        Organization currency is not recognized. Review saved preferences before
        displaying amounts.
      </InlineAlert>
    );
  if (!valid || project.isError)
    return (
      <DetailPage
        title="Project unavailable"
        breadcrumbs={
          <Breadcrumbs
            bare
            items={[
              { label: "Projects", href: projectsPath },
              { label: "Project unavailable" },
            ]}
          />
        }
      >
        <ErrorState
          description={
            valid ? safeMessage(project.error) : "Invalid project ID."
          }
          onRetry={valid ? () => void project.refetch() : undefined}
        />
      </DetailPage>
    );
  if (!project.data || (modules.includes("clients") && !!clientId && clients.isPending))
    return (
      <DetailPage title="Project">
        <LoadingState label="Loading project" />
      </DetailPage>
    );
  const p = project.data;
  const client = p.client_id
    ? clients.data?.data[0]
    : undefined;
  const clientLabel = client
    ? clientDisplayName(client)
    : `Client #${p.client_id}`;
  const clientValue = p.client_id ? (
    <Link to={`/org/${context.orgId}/clients/${p.client_id}`}>
      {clientLabel}
    </Link>
  ) : (
    "Internal workspace"
  );
  const contractValue = (
    <MoneyText
      currency={currency}
      minor={savedMinor(p.contract_value_minor, p.contract_value, currency)}
    />
  );
  const priority = typeof p.meta_json.priority === "string" ? p.meta_json.priority : "";
  const poNumber = p.lpo_reference || (p.meta_json.po_number ? String(p.meta_json.po_number) : "");
  const isPendingContract = p.status === "Pending contract";
  const allMilestones = milestones.data ?? [];
  const nextMilestone = allMilestones.find(
    (m) => m.status !== "Invoiced" && m.status !== "Paid",
  );
  const nextOwner =
    nextMilestone &&
    typeof nextMilestone.meta_json.owner_name === "string" &&
    nextMilestone.meta_json.owner_name.trim()
      ? nextMilestone.meta_json.owner_name.trim()
      : "Unassigned";
  const nextDue =
    nextMilestone &&
    typeof nextMilestone.meta_json.due_date === "string" &&
    nextMilestone.meta_json.due_date.trim()
      ? nextMilestone.meta_json.due_date.trim()
      : p.end_date || "";
  const hasAnyInvoiced = allMilestones.some((m) => m.status === "Invoiced" || Boolean(m.invoice_id));
  const ns = p.next_step ?? null;
  const activeStage = ns
    ? ns.stage
    : isPendingContract
      ? 0
      : allMilestones.length === 0
        ? 1
        : !hasAnyInvoiced
          ? 2
          : 3;
  const targetMilestone =
    ns?.target_id != null
      ? allMilestones.find((m) => m.id === ns.target_id)
      : nextMilestone;
  const activeTab =
    (!canSeeCost(role) && tab === "budget") ||
    (!modules.includes("employees") && tab === "crew")
      ? "details"
      : tab;
  const canNavigateToTab = (target: string): target is ProjectTab =>
    isProjectTab(target) &&
    !(target === "budget" && !canSeeCost(role)) &&
    !(target === "crew" && !modules.includes("employees"));
  const nextStepAction = (() => {
    if (ns) {
      if (ns.action_kind === "authorize") {
        return editable ? (
          <Button size="sm" onClick={() => setAuthorizeOpen(true)}>
            {ns.action_label}
          </Button>
        ) : undefined;
      }
      if (ns.action_kind === "approve_milestone") {
        if (editable && targetMilestone) {
          return (
            <Button size="sm" onClick={() => setApproving(targetMilestone)}>
              {ns.action_label}
            </Button>
          );
        }
        return (
          <Button size="sm" onClick={() => setTab("milestones")}>
            Open Milestones
          </Button>
        );
      }
      if (ns.action_kind === "invoice_milestone") {
        if (editable && invoicesEnabled && ns.target_id) {
          return (
            <Link
              className={buttonVariants({ variant: "primary", size: "sm" })}
              to={`/org/${context.orgId}/invoices/linked/milestone/${ns.target_id}?projectId=${id}`}
            >
              {ns.action_label}
            </Link>
          );
        }
        return (
          <Button size="sm" onClick={() => setTab("milestones")}>
            Open Milestones
          </Button>
        );
      }
      if (ns.action_kind === "timesheets") {
        if (modules.includes("employees")) {
          return (
            <Link
              className={buttonVariants({ variant: "primary", size: "sm" })}
              to={`/org/${context.orgId}/workforce/timesheets?projectId=${id}`}
            >
              {ns.action_label}
            </Link>
          );
        }
        return (
          <Button size="sm" onClick={() => setTab("contracts")}>
            Open Contracts
          </Button>
        );
      }
      if (canNavigateToTab(ns.target_tab)) {
        const dest = ns.target_tab;
        return (
          <Button size="sm" onClick={() => setTab(dest)}>
            {ns.action_label}
          </Button>
        );
      }
      return undefined;
    }
    if (!editable) return undefined;
    if (isPendingContract) {
      return (
        <Button size="sm" onClick={() => setAuthorizeOpen(true)}>
          Authorize with Contract / LPO / LOA
        </Button>
      );
    }
    if (nextMilestone) {
      if (nextMilestone.status === "Approved" && invoicesEnabled) {
        return (
          <Link
            className={buttonVariants({ variant: "primary", size: "sm" })}
            to={`/org/${context.orgId}/invoices/linked/milestone/${nextMilestone.id}?projectId=${id}`}
          >
            Prepare invoice for milestone
          </Link>
        );
      }
      return (
        <Button size="sm" onClick={() => setApproving(nextMilestone)}>
          Approve next milestone
        </Button>
      );
    }
    return (
      <Button size="sm" onClick={() => setTab("contracts")}>
        Open Contracts &amp; claims
      </Button>
    );
  })();
  return (
    <Tabs
      value={activeTab}
      onValueChange={(value) => {
        if (isProjectTab(value)) setTab(value);
      }}
    >
      <RecordPage
        breadcrumbs={
          <Breadcrumbs
            bare
            items={[
              { label: "Projects", href: projectsPath },
              { label: p.name },
            ]}
          />
        }
        highlights={
          <HighlightsPanel
            icon={<FolderKanban />}
            objectLabel="Project"
            title={p.name}
            status={p.archived_at ? <Badge>Archived</Badge> : <StatusBadge domain="project" value={p.status} />}
            actions={
              editable ? (
                <Button size="sm" onClick={() => setEdit(true)}>Edit</Button>
              ) : undefined
            }
            overflow={
              canManage(role) ? (
                <RowActions
                  subject={p.name}
                  items={p.archived_at ? [
                    { label: "Restore project", onSelect: () => setLifecycle("restore") },
                    {
                      label: "Delete project",
                      icon: <Trash2 />,
                      destructive: true,
                      onSelect: () =>
                        setRemoval({ kind: "project", id, name: p.name }),
                    },
                  ] : [{ label: "Archive project", onSelect: () => setLifecycle("archive") }]}
                />
              ) : undefined
            }
            fields={[
              { label: "Client", value: clientValue },
              { label: "Contract value", kind: "financial" as const, value: contractValue },
              { label: "Start date", value: p.start_date ? <DateText value={p.start_date} /> : undefined, omitWhenEmpty: true },
              {
                label: "Target end date", omitWhenEmpty: true,
                value: p.end_date ? <DateText value={p.end_date} /> : undefined,
              },
              ...(priority ? [{ label: "Priority", value: priority }] : []),
              ...(poNumber ? [{ label: "Client PO", value: poNumber }] : []),
            ]}
          />
        }
        tabs={
          <TabsList label="Project sections">
            <TabsTrigger value="details">Details</TabsTrigger>
            {modules.includes("employees") && (
              <TabsTrigger value="crew">Crew</TabsTrigger>
            )}
            {canSeeCost(role) && (
              <TabsTrigger value="budget">Budget</TabsTrigger>
            )}
            <TabsTrigger value="milestones" count={milestones.data?.length}>
              Milestones
            </TabsTrigger>
            <TabsTrigger value="expenses" count={expenses.data?.length}>
              Expenses
            </TabsTrigger>
            <TabsTrigger value="contracts">Contracts</TabsTrigger>
            {showPaymentApps && (
              <TabsTrigger value="progress" count={paymentApps.data?.length}>
                Work progress
              </TabsTrigger>
            )}
            <TabsTrigger
              value="documents"
              count={projectDocs.data?.length ?? p.documents_count ?? undefined}
            >
              Project files
            </TabsTrigger>
            <TabsTrigger value="financials">Financials</TabsTrigger>
          </TabsList>
        }
      >
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
        <TabsContent value="details" className="project-tab-panel">
          <DetailPanel title="Next step" actions={nextStepAction}>
            <div className="grid gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {[
                  "1. Contract / LPO",
                  "2. Progress / timesheets",
                  "3. Prepare invoice",
                  "4. Payment & retention",
                ].map((stepLabel, idx) => (
                  <Badge
                    key={stepLabel}
                    tone={idx === activeStage ? "info" : idx < activeStage ? "success" : "neutral"}
                  >
                    {stepLabel}
                  </Badge>
                ))}
              </div>
              {ns ? (
                ns.key === "pending_contract" ? (
                  <InlineAlert tone="warning">{ns.description}</InlineAlert>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <div className="grid gap-1">
                      <strong className="text-foreground">{ns.title}</strong>
                      <p className="text-muted-foreground">{ns.description}</p>
                    </div>
                    {ns.amount_minor != null && ns.amount_minor > 0 && (
                      <div className="text-xs text-muted-foreground">
                        {"Amount: "}
                        <strong className="text-foreground">
                          <MoneyText
                            currency={p.currency || "AED"}
                            minor={ns.amount_minor}
                          />
                        </strong>
                      </div>
                    )}
                  </div>
                )
              ) : isPendingContract ? (
                <InlineAlert tone="warning">
                  Your client issues and signs the contract externally. Upload the signed contract, LPO, or LOA in Project files and record its reference to activate the project for Payment Applications and invoicing.
                </InlineAlert>
              ) : nextMilestone ? (
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <div>
                    <span className="text-muted-foreground">Next milestone: </span>
                    <strong>{nextMilestone.title}</strong>
                    {" · "}
                    <StatusBadge domain="milestone" value={nextMilestone.status} />
                  </div>
                  <div className="text-xs text-muted-foreground">
                    Owner: <strong className="text-foreground">{nextOwner}</strong>
                    {" · Due: "}
                    {nextDue ? <DateText value={nextDue} /> : "Not set"}
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <p className="text-muted-foreground">
                    {allMilestones.length === 0
                      ? "Add billing milestones, manage Contract SOV in Contracts, or track work progress in Payment Applications to prepare claims and invoices."
                      : "All milestones are invoiced — review Invoices & Retention in Financials."}
                  </p>
                  {showPaymentApps && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setTab("progress")}
                    >
                      Open Work progress
                    </Button>
                  )}
                </div>
              )}
            </div>
          </DetailPanel>
          <DetailPanel title="Project details">
            <DetailGrid
              aria-label="Project details"
              items={[
                {
                  label: "Scope & deliverables",
                  value:
                    (p.scope_text ?? "").trim() ? (
                      <span className="whitespace-pre-line">{p.scope_text}</span>
                    ) : (
                      formatProjectScope(p.tagline)
                    ),
                },
                ...(p.source_quote_id
                  ? [
                      {
                        label: "Source quote",
                        value: (
                          <Link to={`/org/${context.orgId}/quotes/${p.source_quote_id}`}>
                            {p.source_quote_reference || `Quote #${p.source_quote_id}`}
                          </Link>
                        ),
                      },
                    ]
                  : []),
                {
                  label: "Site address",
                  value:
                    typeof p.meta_json.site_address === "string" &&
                    p.meta_json.site_address.trim() ? (
                      <span className="whitespace-pre-line">
                        {p.meta_json.site_address.trim()}
                      </span>
                    ) : undefined,
                },
              ]}
            />
          </DetailPanel>
        </TabsContent>
        {modules.includes("employees") && (
          <TabsContent value="crew" className="project-tab-panel">
            <ProjectCrewPanel projectId={id} />
          </TabsContent>
        )}
        <TabsContent value="milestones" className="project-tab-panel">
          <RelatedList
            title="Milestones"
            count={milestones.data?.length}
            flush
            onNew={editable ? () => setMilestone("new") : undefined}
            newLabel="Add milestone"
          >
            <DataTable
              mode="client"
              variant="embedded"
              pageSize={10}
              label="Milestones"
              itemLabel={["milestone", "milestones"]}
              data={milestones.data ?? []}
              columns={milestoneColumns}
              getRowId={(r) => String(r.id)}
              loading={milestones.isPending}
              error={
                milestones.isError ? safeMessage(milestones.error) : undefined
              }
              onRetry={() => void milestones.refetch()}
              emptyTitle="No milestones yet"
              emptyDescription="Add milestones to schedule billing stages, assign owners, and track contract progress."
              emptyAction={
                editable ? (
                  <Button size="sm" onClick={() => setMilestone("new")}>
                    Add first milestone
                  </Button>
                ) : undefined
              }
            />
          </RelatedList>
        </TabsContent>
        <TabsContent value="expenses" className="project-tab-panel">
          <RelatedList
            title="Expenses"
            count={expenses.data?.length}
            flush
            onNew={editable ? () => setExpense("new") : undefined}
            newLabel="Log expense"
          >
            <DataTable
              mode="client"
              variant="embedded"
              pageSize={10}
              label="Expenses"
              itemLabel={["expense", "expenses"]}
              data={expenses.data ?? []}
              columns={expenseColumns}
              getRowId={(r) => String(r.id)}
              loading={expenses.isPending}
              error={expenses.isError ? safeMessage(expenses.error) : undefined}
              onRetry={() => void expenses.refetch()}
              emptyTitle="No expenses yet"
              emptyDescription="Log labour, materials, or site costs to calculate accurate project margins."
              emptyAction={
                editable ? (
                  <Button size="sm" onClick={() => setExpense("new")}>
                    Log first expense
                  </Button>
                ) : undefined
              }
            />
          </RelatedList>
        </TabsContent>
        <TabsContent value="contracts" className="project-tab-panel">
          <ContractsPanel projectId={id} />
        </TabsContent>
        {showPaymentApps && (
          <TabsContent value="progress" className="project-tab-panel">
            <RelatedList
              title="Work progress & Payment Applications"
              count={paymentApps.data?.length}
              state={
                paymentApps.isPending
                  ? "loading"
                  : paymentApps.isError
                    ? "error"
                    : (paymentApps.data ?? []).length === 0
                      ? "empty"
                      : "ready"
              }
              emptyText={
                isPendingContract
                  ? "Activate the project by recording a signed client contract, LPO, or LOA in Contracts / Project files before creating Payment Applications."
                  : "No payment applications yet. Create a Payment Application to record work progress and submit progressive claims."
              }
              errorText={
                paymentApps.isError ? safeMessage(paymentApps.error) : undefined
              }
              onRetry={() => void paymentApps.refetch()}
              onNew={
                editable && !isPendingContract
                  ? () =>
                      navigate(
                        `/org/${context.orgId}/payment-applications/new?projectId=${id}`,
                      )
                  : undefined
              }
              newLabel="New Payment Application"
              flush
            >
              <DataTable<PaymentApplicationRecord>
                mode="client"
                variant="embedded"
                pageSize={10}
                label="Project payment applications"
                itemLabel={["payment application", "payment applications"]}
                data={paymentApps.data ?? []}
                columns={[
                  tableTokenColumn(
                    {
                      accessorKey: "reference",
                      header: "Reference",
                      cell: ({ row }) => (
                        <Link
                          to={`/org/${context.orgId}/payment-applications/${row.original.id}`}
                        >
                          {row.original.reference}
                        </Link>
                      ),
                    },
                    "reference",
                  ),
                  tableTokenColumn({
                    accessorKey: "application_number",
                    header: "App #",
                    cell: ({ row }) =>
                      `#${String(row.original.application_number).padStart(2, "0")}`,
                  }),
                  tableTokenColumn({
                    accessorKey: "issue_date",
                    header: "Date",
                    cell: ({ row }) => <DateText value={row.original.issue_date} />,
                  }),
                  tableTokenColumn({
                    accessorKey: "status",
                    header: "Status",
                    cell: ({ row }) => (
                      <StatusBadge
                        domain="payment_application"
                        value={row.original.status}
                      />
                    ),
                  }),
                  tableAmountColumn({
                    accessorKey: "total_amount_minor",
                    header: "Claim amount",
                    cell: ({ row }) => (
                      <CurrencyAmount
                        currency={row.original.currency || currency}
                        minor={row.original.total_amount_minor}
                      />
                    ),
                  }),
                ]}
                getRowId={(r) => String(r.id)}
              />
            </RelatedList>
          </TabsContent>
        )}
        {canSeeCost(role) && (
          <TabsContent value="budget" className="project-tab-panel">
            <ProjectBudgetPanel projectId={id} />
          </TabsContent>
        )}
        <TabsContent value="documents" className="project-tab-panel">
          <RelatedList
            title="Project documents"
            count={projectDocs.data?.length ?? p.documents_count ?? undefined}
            flush
            onNew={editable ? () => setDocOpen(true) : undefined}
            newLabel="Add document"
          >
            <DataTable<ProjectDocument>
              mode="client"
              variant="embedded"
              pageSize={10}
              label="Project documents"
              itemLabel={["document", "documents"]}
              data={projectDocs.data ?? []}
              columns={[
                tableTokenColumn({
                  accessorKey: "doc_type",
                  header: "Type",
                  cell: ({ row }) =>
                    DOC_TYPE_LABELS[row.original.doc_type] ?? row.original.doc_type,
                }),
                tableTextColumn({ accessorKey: "title", header: "Title" }),
                tableTextColumn({ accessorKey: "reference", header: "Reference" }),
                tableTokenColumn({
                  accessorKey: "created_at",
                  header: "Uploaded",
                  cell: ({ row }) => <DateText value={row.original.created_at} />,
                }),
                tableTokenColumn(
                  {
                    id: "actions",
                    header: "Actions",
                    enableSorting: false,
                    cell: ({ row }) => (
                      <RowActions
                        subject={row.original.title}
                        primary={
                          row.original.attachment_id
                            ? {
                                label: "Download file",
                                onSelect: () => {
                                  const attId = row.original.attachment_id;
                                  if (!attId) return;
                                  void projectsApi
                                    .attachmentContent(store.api, context, attId)
                                    .then((blob) => {
                                      const url = URL.createObjectURL(blob);
                                      const anchor = document.createElement("a");
                                      anchor.href = url;
                                      anchor.download =
                                        row.original.attachment_filename ||
                                        `${row.original.title}.pdf`;
                                      anchor.click();
                                      URL.revokeObjectURL(url);
                                    });
                                },
                              }
                            : undefined
                        }
                        items={
                          canManage(role)
                            ? [
                                {
                                  label: "Archive",
                                  icon: <Trash2 />,
                                  destructive: true,
                                  onSelect: () => {
                                    void run(
                                      () =>
                                        projectsApi.deleteDocument(
                                          store.api,
                                          context,
                                          id,
                                          row.original.id,
                                        ),
                                      ["project-documents", "project"],
                                      "Document archived.",
                                    );
                                  },
                                },
                              ]
                            : []
                        }
                      />
                    ),
                  },
                  "actions",
                ),
              ]}
              getRowId={(r) => String(r.id)}
              loading={projectDocs.isPending}
              error={projectDocs.isError ? safeMessage(projectDocs.error) : undefined}
              onRetry={() => void projectDocs.refetch()}
              emptyTitle="No project documents yet"
              emptyDescription="Upload LPOs, LOAs, signed contracts, or client-signed timesheets."
            />
          </RelatedList>
        </TabsContent>
        <TabsContent value="financials" className="project-tab-panel">
          <ProjectFinancials projectId={id} />
        </TabsContent>
      </RecordPage>
      {edit && <ProjectDialog current={p} close={() => setEdit(false)} />}
      {milestone && (
        <MilestoneDialog
          project={p}
          current={milestone === "new" ? undefined : milestone}
          close={() => setMilestone(null)}
        />
      )}
      {expense && (
        <ExpenseDialog
          project={p}
          current={expense === "new" ? undefined : expense}
          close={() => setExpense(null)}
        />
      )}
      {approving && (
        <ConfirmDialog
          open
          destructive={false}
          title="Approve milestone"
          description={`Approve ${approving.title}? Approved milestones can be invoiced.`}
          confirmLabel="Approve"
          onOpenChange={(open) => {
            if (!open) setApproving(null);
          }}
          onConfirm={async () => {
            let failure = "";
            const ok = await run(
              async () => {
                try {
                  await projectsApi.saveMilestone(
                    store.api,
                    context,
                    id,
                    milestonePayload(
                      {
                        title: approving.title,
                        billing_percentage: String(
                          approving.billing_percentage,
                        ),
                        status: "Approved",
                      },
                      p.contract_value,
                      approving,
                    ),
                    approving.id,
                  );
                } catch (error) {
                  failure = safeMessage(error);
                  throw error;
                }
              },
              ["milestones"],
              "Milestone approved.",
            );
            if (!ok)
              throw new Error(failure || "Milestone could not be approved.");
            setApproving(null);
          }}
        />
      )}
      {lifecycle && (
        <ConfirmDialog open title={`${lifecycle === "archive" ? "Archive" : "Restore"} project`}
          description={lifecycle === "archive" ? `Archive ${p.name}? Its history remains available.` : `Restore ${p.name}?`}
          confirmLabel={lifecycle === "archive" ? "Confirm archive" : "Confirm restore"}
          onOpenChange={(open) => { if (!open) setLifecycle(null); }}
          onConfirm={async () => {
            const ok = await action.run(() => projectsApi[lifecycle](store.api, context, id), ["projects", "project"], "Project updated.");
            if (!ok) throw new Error("The project could not be updated.");
            await project.refetch();
            setLifecycle(null);
          }} />
      )}
      {removal && (
        <ConfirmDialog
          open
          title={`${removal.kind === "project" ? "Delete" : "Archive"} ${removal.kind}`}
          description={removal.kind === "project" ? `Permanently delete ${removal.name}?` : `Archive ${removal.name}? Its history remains available.`}
          confirmLabel={removal.kind === "project" ? "Confirm deletion" : "Confirm archive"}
          onOpenChange={(open) => {
            if (!open) setRemoval(null);
          }}
          onConfirm={async () => {
            let failure = "";
            const ok = await action.run(
              async () => {
                try {
                  if (removal.kind === "project")
                    await projectsApi.remove(store.api, context, id);
                  else if (removal.kind === "milestone")
                    await projectsApi.archiveRecord(store.api, context, "milestones", removal.id);
                  else
                    await projectsApi.archiveRecord(store.api, context, "expenses", removal.id);
                } catch (error) {
                  failure = safeMessage(error);
                  throw error;
                }
              },
              [
                removal.kind === "project"
                  ? "projects"
                  : removal.kind === "milestone"
                    ? "milestones"
                    : "expenses",
              ],
              removal.kind === "project" ? "Deleted." : "Archived.",
            );
            if (!ok) throw new Error(failure || "Action failed");
            if (removal.kind === "project") void navigate(projectsPath);
            setRemoval(null);
          }}
        />
      )}
      {authorizeOpen && (
        <Dialog
          open
          title="Authorize project & activate contract"
          description="Contracts are issued by your client externally. Record the signed contract, LPO, or LOA reference here (and upload the signed file in Project files) to activate the project for Payment Applications and billing."
          onOpenChange={(open) => {
            if (!open && !pending) setAuthorizeOpen(false);
          }}
        >
          <div className="grid gap-4">
            <FormField label="Authorization method" required>
              <Select
                value={authMethod}
                disabled={pending}
                onChange={(e) =>
                  setAuthMethod(e.target.value as "CONTRACT_SIGNED" | "LPO" | "LOA")
                }
              >
                <option value="LPO">LPO (Local Purchase Order)</option>
                <option value="LOA">LOA (Letter of Acceptance)</option>
                <option value="CONTRACT_SIGNED">Signed Contract</option>
              </Select>
            </FormField>
            <FormField
              label="Reference number"
              required={authMethod === "LPO" || authMethod === "LOA"}
            >
              <Input
                value={authRef}
                disabled={pending}
                onChange={(e) => setAuthRef(e.target.value)}
              />
            </FormField>
            <FormField label="Notes">
              <Input
                value={authNotes}
                disabled={pending}
                onChange={(e) => setAuthNotes(e.target.value)}
              />
            </FormField>
            <FormField label="Supporting attachment (optional, max 5 MB)">
              <Input
                type="file"
                disabled={pending}
                onChange={(e) => setAuthFile(e.target.files?.[0] ?? null)}
              />
            </FormField>
            <div className="page-actions">
              <Button
                variant="secondary"
                disabled={pending}
                onClick={() => setAuthorizeOpen(false)}
              >
                Cancel
              </Button>
              <Button
                pending={pending}
                onClick={() => {
                  void run(
                    async () => {
                      let attachmentId: number | null = null;
                      if (authFile) {
                        const uploaded = await projectsApi.uploadAttachment(
                          store.api,
                          context,
                          id,
                          authFile,
                        );
                        attachmentId = uploaded.id;
                      }
                      await projectsApi.authorize(store.api, context, id, {
                        method: authMethod,
                        reference: authRef.trim(),
                        attachment_id: attachmentId,
                        notes: authNotes.trim(),
                      });
                      setAuthorizeOpen(false);
                      setAuthRef("");
                      setAuthNotes("");
                      setAuthFile(null);
                    },
                    ["project", "projects", "contracts", "project-documents"],
                    "Project authorized.",
                  );
                }}
              >
                Authorize &amp; activate
              </Button>
            </div>
          </div>
        </Dialog>
      )}
      {docOpen && (
        <Dialog
          open
          title="Add project document"
          description="Attach LPOs, LOAs, signed contracts, or other client records."
          onOpenChange={(open) => {
            if (!open && !pending) setDocOpen(false);
          }}
        >
          <div className="grid gap-4">
            <FormField label="Document type" required>
              <Select
                value={docType}
                disabled={pending}
                onChange={(e) =>
                  setDocType(
                    e.target.value as
                      | "LPO"
                      | "LOA"
                      | "SIGNED_CONTRACT"
                      | "SIGNED_TIMESHEET"
                      | "OTHER",
                  )
                }
              >
                <option value="LPO">LPO</option>
                <option value="LOA">LOA</option>
                <option value="SIGNED_CONTRACT">Signed Contract</option>
                <option value="SIGNED_TIMESHEET">Signed Timesheet</option>
                <option value="OTHER">Other</option>
              </Select>
            </FormField>
            <FormField label="Title" required>
              <Input
                value={docTitle}
                disabled={pending}
                onChange={(e) => setDocTitle(e.target.value)}
              />
            </FormField>
            <FormField label="Reference">
              <Input
                value={docRef}
                disabled={pending}
                onChange={(e) => setDocRef(e.target.value)}
              />
            </FormField>
            <FormField label="Notes">
              <Input
                value={docNotes}
                disabled={pending}
                onChange={(e) => setDocNotes(e.target.value)}
              />
            </FormField>
            <FormField label="File attachment (optional, max 5 MB)">
              <Input
                type="file"
                disabled={pending}
                onChange={(e) => setDocFile(e.target.files?.[0] ?? null)}
              />
            </FormField>
            <div className="page-actions">
              <Button
                variant="secondary"
                disabled={pending}
                onClick={() => setDocOpen(false)}
              >
                Cancel
              </Button>
              <Button
                pending={pending}
                onClick={() => {
                  void run(
                    async () => {
                      let attachmentId: number | null = null;
                      if (docFile) {
                        const uploaded = await projectsApi.uploadAttachment(
                          store.api,
                          context,
                          id,
                          docFile,
                        );
                        attachmentId = uploaded.id;
                      }
                      await projectsApi.createDocument(store.api, context, id, {
                        doc_type: docType,
                        title: docTitle.trim(),
                        reference: docRef.trim(),
                        attachment_id: attachmentId,
                        notes: docNotes.trim(),
                      });
                      setDocOpen(false);
                      setDocTitle("");
                      setDocRef("");
                      setDocNotes("");
                      setDocFile(null);
                    },
                    ["project-documents", "project"],
                    "Project document saved.",
                  );
                }}
              >
                Save document
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </Tabs>
  );
}
