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
  ErrorState,
  HighlightsPanel,
  InlineAlert,
  LoadingState,
  MoneyText,
  RelatedList,
  RowActions,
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
import { projectsApi } from "../../api/projects";
import type { Milestone, Expense } from "../../api/resource-schemas";
import { safeMessage } from "../../api/errors";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { normalizeCurrency } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";
import { formatProjectScope } from "./schemas";
import { savedMinor } from "../clients/public";
import { clientDisplayName } from "../clients/public";
import { ProjectDialog } from "./project-dialog";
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
  "milestones",
  "expenses",
  "contracts",
  "financials",
] as const;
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
  const clientId = project.data?.client_id;
  const clients = useQuery({
    queryKey: queryKey(context, "clients", "detail", clientId),
    queryFn: ({ signal }) => clientsApi.search(store.api, context, { id: clientId ?? undefined, include_archived: true, limit: 1 }, signal),
    enabled: modules.includes("clients") && !!clientId,
    retry: false,
  });
  const [edit, setEdit] = useState(false);
  const [milestone, setMilestone] = useState<Milestone | "new" | null>(null);
  const [expense, setExpense] = useState<Expense | "new" | null>(null);
  const [approving, setApproving] = useState<Milestone | null>(null);
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [lifecycle, setLifecycle] = useState<"archive" | "restore" | null>(null);
  const currency = normalizeCurrency(organization.currency);
  const editable = role !== "viewer" && !project.data?.archived_at;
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
  const priority = String(p.meta_json.priority ?? "Medium");
  const poNumber = p.meta_json.po_number ? String(p.meta_json.po_number) : "";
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
  const activeStage =
    allMilestones.length === 0
      ? 0
      : !hasAnyInvoiced
        ? 1
        : 2;
  return (
    <Tabs
      value={tab}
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
                <Button onClick={() => setEdit(true)}>Edit project</Button>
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
              { label: "Contract value", value: contractValue },
              { label: "Start date", value: <DateText value={p.start_date} /> },
              {
                label: "Target end date",
                value: <DateText value={p.end_date} />,
              },
              { label: "Priority", value: priority },
              { label: "Client PO", value: poNumber },
            ]}
          />
        }
        tabs={
          <TabsList label="Project sections">
            <TabsTrigger value="details">Details</TabsTrigger>
            <TabsTrigger value="milestones" count={milestones.data?.length}>
              Milestones
            </TabsTrigger>
            <TabsTrigger value="expenses" count={expenses.data?.length}>
              Expenses
            </TabsTrigger>
            <TabsTrigger value="contracts">Contracts</TabsTrigger>
            <TabsTrigger value="financials">Financials</TabsTrigger>
          </TabsList>
        }
      >
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
        <TabsContent value="details" className="project-tab-panel">
          <DetailPanel
            title="Next step & billing path"
            actions={
              editable ? (
                nextMilestone ? (
                  nextMilestone.status === "Approved" && invoicesEnabled ? (
                    <Link
                      className={buttonVariants({ variant: "primary", size: "sm" })}
                      to={`/org/${context.orgId}/invoices/linked/milestone/${nextMilestone.id}?projectId=${id}`}
                    >
                      Prepare invoice for milestone
                    </Link>
                  ) : (
                    <Button size="sm" onClick={() => setApproving(nextMilestone)}>
                      Approve next milestone
                    </Button>
                  )
                ) : (
                  <Button size="sm" onClick={() => setTab("contracts")}>
                    Open Contracts &amp; claims
                  </Button>
                )
              ) : undefined
            }
          >
            <div className="grid gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {[
                  "1. Record progress / milestones",
                  "2. Prepare claim or invoice",
                  "3. Track payment",
                  "4. Release retention",
                ].map((stepLabel, idx) => (
                  <Badge
                    key={stepLabel}
                    tone={idx === activeStage ? "info" : idx < activeStage ? "success" : "neutral"}
                  >
                    {stepLabel}
                  </Badge>
                ))}
              </div>
              {nextMilestone ? (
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
                <p className="text-sm text-muted-foreground">
                  {allMilestones.length === 0
                    ? "No milestones added yet — add billing stages or manage SOV progress in Contracts to prepare invoices."
                    : "All milestones are invoiced — review Invoices & Retention in Financials."}
                </p>
              )}
            </div>
          </DetailPanel>
          <DetailPanel title="Project details">
            <DetailGrid
              aria-label="Project details"
              items={[
                {
                  label: "Scope & deliverables",
                  value: formatProjectScope(p.tagline),
                },
                { label: "Client", value: clientValue },
                {
                  label: "Status",
                  value: <StatusBadge domain="project" value={p.status} />,
                },
                { label: "Priority", value: priority },
                { label: "Client PO / contract reference", value: poNumber },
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
                { label: "Contract value", value: contractValue },
                {
                  label: "Start date",
                  value: <DateText value={p.start_date} />,
                },
                {
                  label: "Target end date",
                  value: <DateText value={p.end_date} />,
                },
              ]}
            />
          </DetailPanel>
        </TabsContent>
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
    </Tabs>
  );
}
