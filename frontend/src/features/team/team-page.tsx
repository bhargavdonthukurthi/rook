import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useSearchParams } from "react-router-dom";
import {
  InlineAlert,
  Button,
  ConfirmDialog,
  DataTable,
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
    { accessorKey: "role", header: "Role" },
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
          <div className="page-actions">
            <Button
              variant="ghost"
              size="sm"
              disabled={!allowed || protectedOwner}
              title={
                protectedOwner
                  ? "An organization must keep at least one owner"
                  : undefined
              }
              onClick={() => {
                setError("");
                setEditing({ kind: "role", member });
              }}
            >
              Change role
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={!allowed}
              onClick={() => {
                setError("");
                setEditing({ kind: "password", member });
              }}
            >
              Reset password
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={!allowed || protectedOwner}
              title={
                protectedOwner
                  ? "An organization must keep at least one owner"
                  : undefined
              }
              onClick={() => {
                setError("");
                setEditing({ kind: "remove", member });
              }}
            >
              Remove member
            </Button>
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
          <Button onClick={() => setAdd(true)}>Add member</Button>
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
