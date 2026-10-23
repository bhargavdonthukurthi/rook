import { useState, useMemo } from "react";
import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Button,
  DataTable,
  ConfirmDialog,
  InlineAlert,
  StatusBadge,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "../../design-system";
import { MoreHorizontal, Receipt, Trash2, Plus } from "lucide-react";
import { ListPage } from "../../layouts";
import { useClients, useResourceAction } from "../../api/resource-hooks";
import { clientsApi } from "../../api/clients";
import type { Client } from "../../api/resource-schemas";
import { safeMessage } from "../../api/errors";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { ClientDialog } from "./client-dialog";
import { clientDisplayName } from "./schemas";
export default function ClientsPage() {
  const { store } = useAuth();
  const { context, role, modules } = useWorkspace();
  const query = useClients();
  const action = useResourceAction();
  const [editing, setEditing] = useState<Client | "new" | null>(null);
  const [deleting, setDeleting] = useState<Client | null>(null);
  const base = `/org/${context.orgId}`;
  const columns = useMemo<ColumnDef<Client>[]>(
    () => [
      {
        id: "name",
        accessorFn: clientDisplayName,
        header: "Client",
        cell: ({ row }) => (
          <Link to={`${base}/clients/${row.original.id}`}>
            {clientDisplayName(row.original)}
          </Link>
        ),
      },
      { accessorKey: "contact_name", header: "Contact" },
      { accessorKey: "email", header: "Email" },
      { accessorKey: "phone", header: "Phone" },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => (
          <StatusBadge domain="client" value={row.original.status} />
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
                {role !== "viewer" && modules.includes("invoices") && (
                  <DropdownMenuItem asChild>
                    <Link
                      to={`${base}/invoices/new?clientId=${row.original.id}`}
                      className="flex items-center gap-2"
                    >
                      <Receipt className="h-3.5 w-3.5" />
                      New invoice
                    </Link>
                  </DropdownMenuItem>
                )}
                {canManage(role) && (
                  <>
                    {modules.includes("invoices") && <DropdownMenuSeparator />}
                    <DropdownMenuItem
                      variant="destructive"
                      onClick={() => setDeleting(row.original)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete client
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ),
      },
    ],
    [base, role, modules],
  );
  return (
    <ListPage
      title="Clients"
      description="Manage client profiles, contact information, billing terms, and linked projects."
      actions={
        role !== "viewer" && (
          <Button onClick={() => setEditing("new")} className="gap-2">
            <Plus className="h-4 w-4" />
            Add client
          </Button>
        )
      }
    >
      <DataTable
        mode="client"
        label="Clients"
        data={query.data ?? []}
        columns={columns}
        getRowId={(r) => String(r.id)}
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {editing && (
        <ClientDialog
          current={editing === "new" ? undefined : editing}
          close={() => setEditing(null)}
        />
      )}{" "}
      {deleting && (
        <ConfirmDialog
          open
          title="Delete client"
          description={`Delete ${deleting.name}? Linked records may prevent deletion.`}
          confirmLabel="Confirm deletion"
          onConfirm={async () => {
            if (
              !(await action.run(
                () => clientsApi.remove(store.api, context, deleting.id),
                ["clients"],
                "Client deleted.",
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
