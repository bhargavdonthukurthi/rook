import { ContractsPanel } from "../billing/contracts-panel";
import { ProjectFinancials } from "../billing/project-financials";
import { DateText } from "../../design-system";
import { useState, useMemo } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Button,
  DataTable,
  ConfirmDialog,
  InlineAlert,
  StatusBadge,
  MoneyText,
  LoadingState,
  ErrorState,
} from "../../design-system";
import { DetailPage, FormSection } from "../../layouts";
import { useResourceAction } from "../../api/resource-hooks";
import { projectsApi } from "../../api/projects";
import type { Milestone, Expense } from "../../api/resource-schemas";
import { safeMessage } from "../../api/errors";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { normalizeCurrency } from "../../domain/money";
import { savedMinor } from "../clients/statement";
import { ProjectDialog } from "./project-dialog";
import { MilestoneDialog, ExpenseDialog } from "./child-dialogs";
import { milestonePayload } from "./schemas";
type Removal = {
  kind: "milestone" | "expense" | "project";
  id: number;
  name: string;
};
export default function ProjectPage() {
  const { projectId } = useParams();
  const id = Number(projectId);
  const { store } = useAuth();
  const { context, role, organization, modules } = useWorkspace();
  const action = useResourceAction();
  const navigate = useNavigate();
  const { pending, run } = action;
  const valid = Number.isSafeInteger(id) && id > 0;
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
  const [edit, setEdit] = useState(false);
  const [milestone, setMilestone] = useState<Milestone | "new" | null>(null);
  const [expense, setExpense] = useState<Expense | "new" | null>(null);
  const [removal, setRemoval] = useState<Removal | null>(null);
  const currency = normalizeCurrency(organization.currency);
  const editable = role !== "viewer";
  const milestoneColumns = useMemo<ColumnDef<Milestone>[]>(
    () => [
      { accessorKey: "title", header: "Milestone" },
      {
        accessorKey: "billing_percentage",
        header: "Billing %",
        meta: { align: "right" },
      },
      {
        accessorKey: "amount",
        header: "Amount",
        meta: { align: "right" },
        cell: ({ row }) => (
          <MoneyText
            currency={currency!}
            minor={savedMinor(
              row.original.amount_minor,
              row.original.amount,
              currency!,
            )}
          />
        ),
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => (
          <StatusBadge domain="milestone" value={row.original.status} />
        ),
      },
      {
        id: "actions",
        header: "Actions",
        enableSorting: false,
        cell: ({ row }) => (
          <div className="page-actions">
            {editable && (
              <Button
                variant="ghost"
                disabled={pending}
                onClick={() => setMilestone(row.original)}
              >
                Edit milestone
              </Button>
            )}
            {editable && row.original.status === "Pending" && (
              <Button
                variant="ghost"
                disabled={pending}
                onClick={() =>
                  void run(
                    () =>
                      projectsApi.saveMilestone(
                        store.api,
                        context,
                        id,
                        milestonePayload(
                          {
                            title: row.original.title,
                            billing_percentage: String(
                              row.original.billing_percentage,
                            ),
                            status: "Approved",
                          },
                          project.data!.contract_value,
                          row.original,
                        ),
                        row.original.id,
                      ),
                    ["milestones"],
                  )
                }
              >
                Approve milestone
              </Button>
            )}
            {editable &&
              modules.includes("invoices") &&
              row.original.status === "Approved" && (
                <Link
                  to={`/org/${context.orgId}/invoices/linked/milestone/${row.original.id}?projectId=${id}`}
                >
                  Invoice milestone
                </Link>
              )}
            {row.original.invoice_id && modules.includes("invoices") && (
              <Link
                to={`/org/${context.orgId}/invoices/${row.original.invoice_id}`}
              >
                Open milestone invoice
              </Link>
            )}
            {canManage(role) && (
              <Button
                variant="ghost"
                onClick={() =>
                  setRemoval({
                    kind: "milestone",
                    id: row.original.id,
                    name: row.original.title,
                  })
                }
              >
                Delete milestone
              </Button>
            )}
          </div>
        ),
      },
    ],
    [
      editable,
      pending,
      run,
      currency,
      role,
      store,
      context,
      id,
      project.data,
      modules,
    ],
  );
  const expenseColumns = useMemo<ColumnDef<Expense>[]>(
    () => [
      { accessorKey: "type", header: "Category" },
      { accessorKey: "description", header: "Description" },
      {
        accessorKey: "date_logged",
        header: "Date",
        cell: ({ row }) => <DateText value={row.original.date_logged} />,
      },
      {
        accessorKey: "amount",
        header: "Amount",
        meta: { align: "right" },
        cell: ({ row }) => (
          <MoneyText
            currency={currency!}
            minor={savedMinor(
              row.original.amount_minor,
              row.original.amount,
              currency!,
            )}
          />
        ),
      },
      {
        id: "actions",
        header: "Actions",
        enableSorting: false,
        cell: ({ row }) => (
          <div className="page-actions">
            {editable && (
              <Button variant="ghost" onClick={() => setExpense(row.original)}>
                Edit expense
              </Button>
            )}
            {canManage(role) && (
              <Button
                variant="ghost"
                onClick={() =>
                  setRemoval({
                    kind: "expense",
                    id: row.original.id,
                    name: row.original.description,
                  })
                }
              >
                Delete expense
              </Button>
            )}
          </div>
        ),
      },
    ],
    [editable, role, currency],
  );
  if (!currency)
    return (
      <InlineAlert tone="error">
        Organization currency is not recognized. Review saved preferences before
        displaying amounts.
      </InlineAlert>
    );
  if (!valid || project.isError)
    return (
      <DetailPage title="Project unavailable">
        <ErrorState
          description={
            valid ? safeMessage(project.error) : "Invalid project ID."
          }
          onRetry={valid ? () => void project.refetch() : undefined}
        />
      </DetailPage>
    );
  if (!project.data)
    return (
      <DetailPage title="Project">
        <LoadingState label="Loading project" />
      </DetailPage>
    );
  const p = project.data;
  return (
    <DetailPage
      title={p.name}
      description={p.tagline}
      breadcrumbs={<Link to={`/org/${context.orgId}/projects`}>Projects</Link>}
      actions={
        <>
          {editable && (
            <Button onClick={() => setEdit(true)}>Edit project</Button>
          )}
          {canManage(role) && (
            <Button
              variant="destructive"
              onClick={() => setRemoval({ kind: "project", id, name: p.name })}
            >
              Delete project
            </Button>
          )}
        </>
      }
    >
      <FormSection title="Overview">
        <StatusBadge domain="project" value={p.status} />
        <p>
          Contract value:{" "}
          <MoneyText
            currency={currency!}
            minor={savedMinor(
              p.contract_value_minor,
              p.contract_value,
              currency!,
            )}
          />
        </p>
        <p>
          Priority: {String(p.meta_json.priority ?? "Medium")} · PO:{" "}
          {String(p.meta_json.po_number ?? "—")}
        </p>
        <p>
          Start: <DateText value={p.start_date} /> · Target:{" "}
          <DateText value={p.end_date} />
        </p>
        {p.client_id && (
          <Link to={`/org/${context.orgId}/clients/${p.client_id}`}>
            Client profile
          </Link>
        )}
      </FormSection>
      <FormSection title="Milestones">
        {editable && (
          <Button onClick={() => setMilestone("new")}>Add milestone</Button>
        )}
        <DataTable
          mode="client"
          label="Milestones"
          data={milestones.data ?? []}
          columns={milestoneColumns}
          getRowId={(r) => String(r.id)}
          loading={milestones.isPending}
          error={milestones.isError ? safeMessage(milestones.error) : undefined}
          onRetry={() => void milestones.refetch()}
        />
      </FormSection>
      <FormSection title="Expenses">
        {editable && (
          <Button onClick={() => setExpense("new")}>Log expense</Button>
        )}
        <DataTable
          mode="client"
          label="Expenses"
          data={expenses.data ?? []}
          columns={expenseColumns}
          getRowId={(r) => String(r.id)}
          loading={expenses.isPending}
          error={expenses.isError ? safeMessage(expenses.error) : undefined}
          onRetry={() => void expenses.refetch()}
        />
      </FormSection>
      <ContractsPanel projectId={id} />
      <ProjectFinancials projectId={id} />
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {edit && <ProjectDialog current={p} close={() => setEdit(false)} />}{" "}
      {milestone && (
        <MilestoneDialog
          project={p}
          current={milestone === "new" ? undefined : milestone}
          close={() => setMilestone(null)}
        />
      )}{" "}
      {expense && (
        <ExpenseDialog
          project={p}
          current={expense === "new" ? undefined : expense}
          close={() => setExpense(null)}
        />
      )}{" "}
      {removal && (
        <ConfirmDialog
          open
          title={`Delete ${removal.kind}`}
          description={`Delete ${removal.name}?`}
          confirmLabel="Confirm deletion"
          onOpenChange={(open) => {
            if (!open) setRemoval(null);
          }}
          onConfirm={async () => {
            const ok = await action.run(
              () =>
                removal.kind === "project"
                  ? projectsApi.remove(store.api, context, id)
                  : removal.kind === "milestone"
                    ? projectsApi.removeMilestone(
                        store.api,
                        context,
                        id,
                        removal.id,
                      )
                    : projectsApi.removeExpense(
                        store.api,
                        context,
                        id,
                        removal.id,
                      ),
              [
                removal.kind === "project"
                  ? "projects"
                  : removal.kind === "milestone"
                    ? "milestones"
                    : "expenses",
              ],
              "Deleted.",
            );
            if (!ok) throw Error("Delete failed");
            if (removal.kind === "project")
              void navigate(`/org/${context.orgId}/projects`);
            setRemoval(null);
          }}
        />
      )}
    </DetailPage>
  );
}
