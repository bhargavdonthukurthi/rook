import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useSearchParams } from "react-router-dom";
import {
  MoreVertical,
  Shield,
  KeyRound,
  UserX,
  UserPlus,
} from "lucide-react";
import {
  InlineAlert,
  Button,
  ConfirmDialog,
  DataTable,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  readTableState,
  writeTableState,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { teamApi } from "../../api/team";
import { isAbort, safeMessage } from "../../api/errors";
import type { Member } from "../../api/contracts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { canManage, canManageMember, lastOwner } from "../../auth/permissions";
import { queryKey } from "../../auth/session";
import { AddMemberDialog, PasswordDialog, RoleDialog } from "./member-dialogs";
type Editing = { kind: "role" | "password" | "remove"; member: Member };
export default function TeamPage() {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const client = useQueryClient();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [add, setAdd] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useSearchParams();
  const key = queryKey(context, "members");
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => teamApi.list(store.api, context, signal),
    retry: false,
  });
  async function saved() {
    await client.invalidateQueries({ queryKey: key, exact: true });
    setNotice("Team updated.");
  }
  async function remove() {
    if (!editing) return;
    try {
      await teamApi.remove(store.api, context, editing.member.user_id);
      await store.refreshOrgs();
      if (store.isCurrent(context)) await saved();
      setEditing(null);
    } catch (error) {
      if (!isAbort(error)) setError(safeMessage(error));
      throw error;
    }
  }
  const columns: ColumnDef<Member>[] = [
    { accessorKey: "display_name", header: "Name" },
    {
      accessorKey: "username",
      header: "Username",
      cell: ({ getValue }) => String(getValue() ?? "—"),
    },
    {
      accessorKey: "email",
      header: "Email",
      cell: ({ getValue }) => String(getValue() ?? "Not provided"),
    },
    {
      accessorKey: "role",
      header: "Role",
      cell: ({ getValue }) => (
        <span className="capitalize px-2 py-0.5 rounded text-xs font-medium bg-surface-subtle border border-border/60">
          {String(getValue() ?? "member")}
        </span>
      ),
    },
    {
      accessorKey: "joined_at",
      header: "Joined",
      cell: ({ getValue }) => {
        const value = getValue();
        return typeof value === "string"
          ? new Date(value).toLocaleDateString()
          : "—";
      },
    },
  ];
  if (canManage(role))
    columns.push({
      id: "actions",
      header: "Actions",
      enableSorting: false,
      cell: ({ row }) => {
        const member = row.original;
        const allowed = canManageMember(role, member);
        const protectedOwner = lastOwner(member, query.data ?? []);
        return (
          <div className="flex items-center justify-end">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 w-8 p-0 text-text-secondary hover:text-text-primary"
                  title="Member actions"
                >
                  <MoreVertical className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  disabled={!allowed || protectedOwner}
                  onClick={() => {
                    if (!allowed || protectedOwner) return;
                    setError("");
                    setEditing({ kind: "role", member });
                  }}
                >
                  <Shield className="h-3.5 w-3.5 mr-2 text-text-secondary" />
                  Change role
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!allowed}
                  onClick={() => {
                    setError("");
                    setEditing({ kind: "password", member });
                  }}
                >
                  <KeyRound className="h-3.5 w-3.5 mr-2 text-text-secondary" />
                  Reset password
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  disabled={!allowed || protectedOwner}
                  onClick={() => {
                    if (!allowed || protectedOwner) return;
                    setError("");
                    setEditing({ kind: "remove", member });
                  }}
                >
                  <UserX className="h-3.5 w-3.5 mr-2" />
                  Remove member
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        );
      },
    });
  return (
    <ListPage
      title="Team & Accounts"
      description="Organization logins and roles. HR employee records are separate."
      actions={
        canManage(role) ? (
          <Button onClick={() => setAdd(true)} className="gap-2">
            <UserPlus className="h-4 w-4" />
            Add member
          </Button>
        ) : undefined
      }
    >
      <DataTable
        mode="client"
        label="Team members"
        data={query.data ?? []}
        columns={columns}
        getRowId={(row) => String(row.user_id)}
        state={readTableState(search)}
        onStateChange={(state) =>
          setSearch(writeTableState(search, state), { replace: true })
        }
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      {notice && <InlineAlert tone="success">{notice}</InlineAlert>}
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
      {add && <AddMemberDialog close={() => setAdd(false)} saved={saved} />}
      {editing?.kind === "role" && (
        <RoleDialog
          member={editing.member}
          close={() => setEditing(null)}
          saved={saved}
        />
      )}
      {editing?.kind === "password" && (
        <PasswordDialog
          member={editing.member}
          close={() => setEditing(null)}
        />
      )}
      {editing?.kind === "remove" && (
        <ConfirmDialog
          open
          title="Remove member"
          description={`Remove ${editing.member.display_name} from this organization?${editing.member.user_id === context.userId ? " You will lose access to this workspace." : ""} Their other memberships remain available.`}
          confirmLabel="Confirm removal"
          onConfirm={remove}
          onOpenChange={(open) => {
            if (!open) setEditing(null);
          }}
        />
      )}
    </ListPage>
  );
}
