import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useSearchParams } from "react-router-dom";
import { KeyRound, Shield, UserPlus, UserX, Users } from "lucide-react";
import {
  Button,
  ConfirmDialog,
  DataTable,
  DateText,
  FilterField,
  InlineAlert,
  ListHeader,
  RowActions,
  Select,
  StatusBadge,
  readTableState,
  statusLabel,
  tableTextColumn,
  tableTokenColumn,
  writeTableState,
  type FilterChip,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { teamApi } from "../../api/team";
import { safeMessage } from "../../api/errors";
import { useResourceAction } from "../../api/resource-hooks";
import { assignableRoleSchema, roleSchema, type Member, type Role } from "../../api/contracts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import {
  canManage,
  canManageMember,
  lastOwner,
  supportsCashierRole,
} from "../../auth/permissions";
import { queryKey } from "../../auth/session";
import {
  AddMemberDialog,
  PasswordDialog,
  RoleDialog,
  type RunAction,
} from "./member-dialogs";

const WORKER_LOGIN =
  "A worker login is managed from the employee record, not by role.";
type Editing = { kind: "role" | "password" | "remove"; member: Member };
const ROLE_PARAM = "role";
const NOT_ALLOWED =
  "You can only manage members whose role is lower than yours.";
const LAST_OWNER = "An organization must keep at least one owner.";

function roleFilterFrom(search: URLSearchParams): Role | null {
  const parsed = roleSchema.safeParse(search.get(ROLE_PARAM));
  return parsed.success ? parsed.data : null;
}

export default function TeamPage() {
  const { store } = useAuth();
  const { context, role, modules } = useWorkspace();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [add, setAdd] = useState(false);
  const [search, setSearch] = useSearchParams();
  const key = queryKey(context, "members");
  const manager = canManage(role);
  const roleFilter = roleFilterFrom(search);
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => teamApi.list(store.api, context, signal),
    retry: false,
  });
  // Success feedback goes through the action's notice (rendered as a toast by the shell);
  // failures are re-thrown so the dialog that started the action can show the server message.
  const failure = useRef<unknown>(null);
  const action = useResourceAction((error) => {
    failure.current = error;
  });
  const run: RunAction = async (work, message) => {
    failure.current = null;
    const ok = await action.run(work, ["members", "employees"], message);
    if (!ok && failure.current) throw failure.current;
    return ok;
  };
  async function remove() {
    if (!editing) return;
    const member = editing.member;
    await run(async () => {
      await teamApi.remove(store.api, context, member.user_id);
      await store.refreshOrgs();
    }, "Member removed.");
  }
  function setRoleFilter(next: Role | null) {
    const params = new URLSearchParams(search);
    if (next) params.set(ROLE_PARAM, next);
    else params.delete(ROLE_PARAM);
    params.set("table.page", "0");
    setSearch(params, { replace: true });
  }
  const members = (query.data ?? []).filter(
    (member) => !roleFilter || member.role === roleFilter,
  );
  const chips: FilterChip[] = roleFilter
    ? [
        {
          id: ROLE_PARAM,
          label: `Role: ${statusLabel("team_role", roleFilter)}`,
          onRemove: () => setRoleFilter(null),
        },
      ]
    : [];
  const columns: ColumnDef<Member>[] = [
    tableTextColumn({ accessorKey: "display_name", header: "Name", enableHiding: false }),
    tableTokenColumn({
      accessorKey: "username",
      header: "Username",
      cell: ({ getValue }) => String(getValue() ?? "—"),
    }),
    tableTextColumn({
      accessorKey: "email",
      header: "Email",
      cell: ({ getValue }) => String(getValue() ?? "Not provided"),
    }),
    tableTokenColumn({
      accessorKey: "role",
      header: "Role",
      cell: ({ getValue }) => (
        <StatusBadge
          domain="team_role"
          value={String(getValue() ?? "member")}
        />
      ),
    }),
    tableTokenColumn({
      accessorKey: "joined_at",
      header: "Joined",
      cell: ({ getValue }) => {
        const value = getValue();
        return (
          <DateText
            value={typeof value === "string" ? value : null}
            missing="—"
          />
        );
      },
    }),
  ];
  if (manager)
    columns.push(
      tableTokenColumn(
        {
          id: "actions",
          header: "Actions",
          enableSorting: false,
          cell: ({ row }) => {
            const member = row.original;
            const allowed = canManageMember(role, member);
            const protectedOwner = lastOwner(member, query.data ?? []);
            const roleReason = !allowed
              ? NOT_ALLOWED
              : protectedOwner
                ? LAST_OWNER
                : member.role === "employee"
                  ? WORKER_LOGIN
                  : undefined;
            return (
              <RowActions
                subject={member.display_name}
                items={[
                  {
                    label: "Change role",
                    icon: <Shield />,
                    disabled: roleReason !== undefined,
                    disabledReason: roleReason,
                    onSelect: () => setEditing({ kind: "role", member }),
                  },
                  {
                    label: "Reset password",
                    icon: <KeyRound />,
                    disabled: !allowed,
                    disabledReason: allowed ? undefined : NOT_ALLOWED,
                    onSelect: () => setEditing({ kind: "password", member }),
                  },
                  {
                    label: "Remove member",
                    icon: <UserX />,
                    destructive: true,
                    disabled: roleReason !== undefined,
                    disabledReason: roleReason,
                    onSelect: () => setEditing({ kind: "remove", member }),
                  },
                ]}
              />
            );
          },
        },
        "actions",
      ),
    );
  return (
    <ListPage
      operational
      title="Team & Accounts"
      description="Organization logins and roles. HR employee records are separate."
      filters={
        <ListHeader
          icon={<Users />}
          objectLabel="Team"
          title="Members"
          primaryAction={
            manager ? (
              <Button onClick={() => setAdd(true)}>
                <UserPlus aria-hidden="true" />
                Add member
              </Button>
            ) : undefined
          }
          chips={chips}
          onClearChips={() => setRoleFilter(null)}
        />
      }
    >
      {!manager && (
        <InlineAlert tone="info">
          You can view who has access to this organization. Only owners and
          admins can add members, change roles, reset passwords or remove
          people.
        </InlineAlert>
      )}
      {!supportsCashierRole(modules) &&
        (query.data ?? []).some((m) => m.role === "cashier") && (
          <InlineAlert tone="warning">
            One or more members hold the cashier role, but counter workflows
            (Sales, Customer Accounts, or Goods Ledger) are disabled in this
            workspace. Move them to a valid role or re-enable a counter module.
          </InlineAlert>
        )}
      <DataTable
        operational={{ userId: context.userId, orgId: context.orgId, tableId: "team.members" }}
        mode="client"
        label="Team members"
        data={members}
        columns={columns}
        getRowId={(row) => String(row.user_id)}
        state={readTableState(search)}
        onStateChange={(state) =>
          setSearch(writeTableState(search, state), { replace: true })
        }
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
        isFiltered={roleFilter !== null}
        onResetFilters={() => setRoleFilter(null)}
        resultCount
        itemLabel={["member", "members"]}
        filters={
          <FilterField label="Role">
            <Select
              value={roleFilter ?? "all"}
              onChange={(event) => {
                const parsed = assignableRoleSchema.safeParse(event.target.value);
                setRoleFilter(parsed.success ? parsed.data : null);
              }}
            >
              <option value="all">All roles</option>
              {assignableRoleSchema.options.map((option) => (
                <option key={option} value={option}>
                  {statusLabel("team_role", option)}
                </option>
              ))}
            </Select>
          </FilterField>
        }
      />
      {add && <AddMemberDialog close={() => setAdd(false)} run={run} />}
      {editing?.kind === "role" && (
        <RoleDialog
          member={editing.member}
          close={() => setEditing(null)}
          run={run}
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
