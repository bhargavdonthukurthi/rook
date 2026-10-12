import { PortfolioProfitability } from "../billing/project-financials";
import { DateText } from "../../design-system";
import { useState, useMemo } from "react";
import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Button,
  DataTable,
  ConfirmDialog,
  InlineAlert,
  StatusBadge,
  MoneyText,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { useProjects, useResourceAction } from "../../api/resource-hooks";
import { projectsApi } from "../../api/projects";
import type { Project } from "../../api/resource-schemas";
import { safeMessage } from "../../api/errors";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { normalizeCurrency } from "../../domain/money";
import { savedMinor } from "../clients/statement";
import { ProjectDialog } from "./project-dialog";
export default function ProjectsPage() {
  const { store } = useAuth();
  const { context, role, organization } = useWorkspace();
  const query = useProjects();
  const action = useResourceAction();
  const [editing, setEditing] = useState<Project | "new" | null>(null);
  const [deleting, setDeleting] = useState<Project | null>(null);
  const currency = normalizeCurrency(organization.currency);
  const columns = useMemo<ColumnDef<Project>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Project",
        cell: ({ row }) => (
          <Link to={`/org/${context.orgId}/projects/${row.original.id}`}>
            {row.original.name}
          </Link>
        ),
      },
      { accessorKey: "tagline", header: "Scope" },
      {
        accessorKey: "start_date",
        header: "Start date",
        cell: ({ row }) => <DateText value={row.original.start_date} />,
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => (
          <StatusBadge domain="project" value={row.original.status} />
        ),
      },
      {
        accessorKey: "contract_value",
        header: "Contract value",
        meta: { align: "right" },
        cell: ({ row }) => (
          <MoneyText
            currency={currency!}
            minor={savedMinor(
              row.original.contract_value_minor,
              row.original.contract_value,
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
            {role !== "viewer" && (
              <Button variant="ghost" onClick={() => setEditing(row.original)}>
                Edit project
              </Button>
            )}
            {canManage(role) && (
              <Button variant="ghost" onClick={() => setDeleting(row.original)}>
                Delete project
              </Button>
            )}
          </div>
        ),
      },
    ],
    [currency, context.orgId, role],
  );
  if (!currency)
    return (
      <InlineAlert tone="error">
        Organization currency is not recognized. Review saved preferences before
        displaying amounts.
      </InlineAlert>
    );
  return (
    <ListPage
      title="Projects"
      actions={
        role !== "viewer" && (
          <Button onClick={() => setEditing("new")}>Create project</Button>
        )
      }
    >
      <DataTable
        mode="client"
        label="Projects"
        data={query.data ?? []}
        columns={columns}
        getRowId={(r) => String(r.id)}
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      <PortfolioProfitability />
      {editing && (
        <ProjectDialog
          current={editing === "new" ? undefined : editing}
          close={() => setEditing(null)}
        />
      )}{" "}
      {deleting && (
        <ConfirmDialog
          open
          title="Delete project"
          description={`Delete ${deleting.name}? Linked documents may prevent deletion.`}
          confirmLabel="Confirm deletion"
          onConfirm={async () => {
            if (
              !(await action.run(
                () => projectsApi.remove(store.api, context, deleting.id),
                ["projects"],
                "Project deleted.",
              ))
            )
              throw Error("delete failed");
            setDeleting(null);
          }}
          onOpenChange={(open) => {
            if (!open) setDeleting(null);
          }}
        />
      )}
    </ListPage>
  );
}
