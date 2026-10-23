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
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "../../design-system";
import { MoreHorizontal, Trash2, Plus } from "lucide-react";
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
          <div className="flex items-center justify-end gap-1">
            {role !== "viewer" && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => setEditing(row.original)}
              >
                Edit
              </Button>
            )}
            {canManage(role) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 w-7 p-0 text-text-secondary hover:text-text-primary"
                    aria-label={`Actions for ${row.original.name}`}
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => setDeleting(row.original)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete project
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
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
      description="Track active contracts, scope deliverables, milestones, and site expenses."
      actions={
        role !== "viewer" && (
          <Button onClick={() => setEditing("new")} className="gap-2">
            <Plus className="h-4 w-4" />
            Create project
          </Button>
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
