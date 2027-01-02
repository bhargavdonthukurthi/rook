import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { adminFetch } from "../../api/admin-client";
import { ConfirmModal } from "../../lib/confirm-modal";
import { formatShortDate } from "../../lib/format";

type UserRow = {
  id: number;
  username: string;
  email: string | null;
  display_name: string | null;
  status: string;
  org_count: number;
  active_sessions: number;
  last_login_at: string | null;
};

type UserDetail = {
  user: UserRow;
  memberships: {
    org_id: number;
    org_name: string;
    role: string;
    org_status: string;
  }[];
  sessions: {
    session_id: string;
    ip_address: string | null;
    created_at: string;
    revoked_at: string | null;
  }[];
};

export default function UsersPage() {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);
  const PAGE_SIZE = 25;
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [confirmAction, setConfirmAction] = useState<
    | { kind: "suspend" }
    | { kind: "revoke_all" }
    | { kind: "revoke_membership"; orgId: number; orgName: string }
    | null
  >(null);

  const listQuery = useQuery({
    queryKey: ["admin", "users", q, offset],
    queryFn: () =>
      adminFetch<{ data: UserRow[]; total: number }>(
        `/users?q=${encodeURIComponent(q)}&limit=${PAGE_SIZE}&offset=${offset}`,
      ),
  });

  const detailQuery = useQuery({
    queryKey: ["admin", "user", selectedId],
    enabled: selectedId !== null,
    queryFn: () => adminFetch<UserDetail>(`/users/${selectedId}`),
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["admin", "users"] });
    if (selectedId !== null) {
      void qc.invalidateQueries({ queryKey: ["admin", "user", selectedId] });
    }
  };

  const mutate = useMutation({
    mutationFn: ({
      path,
      method = "POST",
      body,
    }: {
      path: string;
      method?: string;
      body?: unknown;
    }) => adminFetch(path, { method, body }),
    onSuccess: () => {
      setReason("");
      refresh();
    },
  });

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">
          Users &amp; Sessions
        </h1>
        <p className="text-sm text-[var(--text-secondary)]">
          Inspect user accounts, revoke org memberships independently, and force
          session logout.
        </p>
      </div>

      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]" />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search email, username, or name..."
          className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] py-2 pl-9 pr-3 text-sm"
        />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-[var(--border)] text-xs text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-3 font-medium">User</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Orgs</th>
                <th className="px-4 py-3 font-medium">Active Sessions</th>
                <th className="px-4 py-3 font-medium">Last Login</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {(listQuery.data?.data ?? []).map((u) => (
                <tr
                  key={u.id}
                  onClick={() => setSelectedId(u.id)}
                  className={`cursor-pointer hover:bg-[var(--surface-subtle)] ${
                    selectedId === u.id ? "bg-[var(--surface-subtle)]" : ""
                  }`}
                >
                  <td className="px-4 py-3">
                    <div className="font-medium">
                      {u.display_name || u.username}
                    </div>
                    <div className="text-xs text-[var(--text-secondary)]">
                      {u.email ?? u.username}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        u.status === "active"
                          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                          : "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300"
                      }`}
                    >
                      {u.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs">{u.org_count}</td>
                  <td className="px-4 py-3 text-xs">{u.active_sessions}</td>
                  <td className="px-4 py-3 text-xs text-[var(--text-secondary)]">
                    {formatShortDate(u.last_login_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          {!detailQuery.data ? (
            <p className="text-sm text-[var(--text-secondary)]">
              Select a user to manage memberships, active sessions, and access.
            </p>
          ) : (
            <div className="space-y-4">
              <div>
                <h2 className="text-base font-semibold">
                  {detailQuery.data.user.display_name ||
                    detailQuery.data.user.username}
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  {detailQuery.data.user.email}
                </p>
              </div>

              <div className="space-y-2 border-t border-[var(--border)] pt-3">
                <input
                  type="text"
                  placeholder="Reason (required for suspend/restore)"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs"
                />
                <div className="flex flex-wrap gap-2">
                  {detailQuery.data.user.status === "active" ? (
                    <button
                      type="button"
                      onClick={() => setConfirmAction({ kind: "suspend" })}
                      className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white"
                    >
                      Suspend User
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={reason.trim().length < 3}
                      onClick={() =>
                        mutate.mutate({
                          path: `/users/${selectedId}/restore`,
                          body: { reason },
                        })
                      }
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
                    >
                      Restore User
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setConfirmAction({ kind: "revoke_all" })}
                    className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--surface-subtle)]"
                  >
                    Force Logout All
                  </button>
                </div>
              </div>

              <div className="border-t border-[var(--border)] pt-3">
                <div className="mb-2 text-xs font-semibold">
                  Org Memberships ({detailQuery.data.memberships.length})
                </div>
                <div className="space-y-1.5 text-xs">
                  {detailQuery.data.memberships.map((m) => (
                    <div
                      key={m.org_id}
                      className="flex items-center justify-between rounded border border-[var(--border)] px-2.5 py-1.5"
                    >
                      <span>
                        {m.org_name} ({m.role})
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmAction({
                            kind: "revoke_membership",
                            orgId: m.org_id,
                            orgName: m.org_name,
                          })
                        }
                        className="text-red-600 hover:underline"
                      >
                        Revoke
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="border-t border-[var(--border)] pt-3">
                <div className="mb-2 text-xs font-semibold">
                  Recent Sessions ({detailQuery.data.sessions.length})
                </div>
                <div className="space-y-1.5 text-xs">
                  {detailQuery.data.sessions.slice(0, 6).map((s) => (
                    <div
                      key={s.session_id}
                      className="flex items-center justify-between rounded border border-[var(--border)] px-2.5 py-1.5"
                    >
                      <span className="truncate">
                        {s.ip_address ?? "Unknown IP"} ·{" "}
                        {s.revoked_at ? "Revoked" : "Active"}
                      </span>
                      {!s.revoked_at && (
                        <button
                          type="button"
                          onClick={() =>
                            mutate.mutate({
                              path: `/users/${selectedId}/sessions/${s.session_id}/revoke`,
                            })
                          }
                          className="text-red-600 hover:underline"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-xs text-[var(--text-secondary)]">
        <span>
          Showing {offset + 1}–{offset + (listQuery.data?.data.length ?? 0)} of{" "}
          {listQuery.data?.total ?? 0}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={offset === 0}
            onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
            className="rounded border border-[var(--border)] px-2.5 py-1 disabled:opacity-40"
          >
            Prev
          </button>
          <button
            type="button"
            disabled={offset + PAGE_SIZE >= (listQuery.data?.total ?? 0)}
            onClick={() => setOffset((o) => o + PAGE_SIZE)}
            className="rounded border border-[var(--border)] px-2.5 py-1 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      </div>

      <ConfirmModal
        open={confirmAction !== null}
        title={
          confirmAction?.kind === "suspend"
            ? "Suspend User Account"
            : confirmAction?.kind === "revoke_all"
              ? "Force Logout All Devices"
              : `Revoke Membership (${confirmAction?.orgName ?? ""})`
        }
        description={
          confirmAction?.kind === "suspend"
            ? "Immediately blocks this user across all organizations and invalidates active JWTs."
            : confirmAction?.kind === "revoke_all"
              ? "Revokes all active sessions for this user across every device."
              : "Removes this user from the selected organization without affecting other organizations."
        }
        confirmLabel="Confirm"
        requireReason={confirmAction?.kind === "suspend"}
        busy={mutate.isPending}
        onClose={() => setConfirmAction(null)}
        onConfirm={async (r) => {
          if (!confirmAction || selectedId === null) return;
          if (confirmAction.kind === "suspend") {
            await mutate.mutateAsync({
              path: `/users/${selectedId}/suspend`,
              body: { reason: r },
            });
          } else if (confirmAction.kind === "revoke_all") {
            await mutate.mutateAsync({
              path: `/users/${selectedId}/sessions/revoke-all`,
            });
          } else {
            await mutate.mutateAsync({
              path: `/users/${selectedId}/memberships/${confirmAction.orgId}`,
              method: "DELETE",
            });
          }
          setConfirmAction(null);
        }}
      />
    </div>
  );
}
