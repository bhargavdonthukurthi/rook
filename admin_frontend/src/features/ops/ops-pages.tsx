import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { adminFetch } from "../../api/admin-client";
import { formatShortDate } from "../../lib/format";

export function HealthPage() {
  const { data, isLoading } = useQuery({
    queryKey: ["admin", "health"],
    queryFn: () =>
      adminFetch<{
        api: {
          status: string;
          db_latency_ms: number;
          audit_persist_failures: number;
        };
        database: {
          orgs: number;
          users: number;
          documents: number;
          storage_bytes: number;
        };
        backups: { id: number; status: string; created_at: string }[];
        worker_leases: {
          lease_key: string;
          holder_id: string;
          expires_at: string;
        }[];
        failed_emails: number;
      }>("/health"),
  });

  if (isLoading || !data) {
    return (
      <div className="h-40 animate-pulse rounded-xl border border-[var(--border)] bg-[var(--surface)]" />
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">
          Platform Health
        </h1>
        <p className="text-sm text-[var(--text-secondary)]">
          Live Rust API readiness, Turso latency, backups, worker leases, and
          email failures.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-xs text-[var(--text-secondary)]">API Status</div>
          <div className="mt-1 text-lg font-semibold uppercase">
            {data.api.status}
          </div>
          <div className="text-xs text-[var(--text-secondary)]">
            Turso ping: {data.api.db_latency_ms} ms
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-xs text-[var(--text-secondary)]">
            Database Records
          </div>
          <div className="mt-1 text-lg font-semibold">
            {data.database.documents} docs
          </div>
          <div className="text-xs text-[var(--text-secondary)]">
            {data.database.orgs} orgs · {data.database.users} users
          </div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-xs text-[var(--text-secondary)]">
            Failed Emails
          </div>
          <div className="mt-1 text-lg font-semibold">{data.failed_emails}</div>
        </div>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-xs text-[var(--text-secondary)]">
            Audit Persist Failures
          </div>
          <div className="mt-1 text-lg font-semibold">
            {data.api.audit_persist_failures}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <h2 className="mb-3 text-sm font-semibold">Recent Backups</h2>
          {data.backups.length === 0 ? (
            <p className="text-sm text-[var(--text-secondary)]">
              No backup runs recorded.
            </p>
          ) : (
            <div className="space-y-2 text-xs">
              {data.backups.map((b) => (
                <div
                  key={b.id}
                  className="flex items-center justify-between border-b border-[var(--border)] pb-1.5"
                >
                  <span>
                    Backup #{b.id} · {b.status}
                  </span>
                  <span className="text-[var(--text-secondary)]">
                    {formatShortDate(b.created_at)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <h2 className="mb-3 text-sm font-semibold">Worker Leases</h2>
          {data.worker_leases.length === 0 ? (
            <p className="text-sm text-[var(--text-secondary)]">
              No active worker leases.
            </p>
          ) : (
            <div className="space-y-2 text-xs">
              {data.worker_leases.map((w) => (
                <div
                  key={w.lease_key}
                  className="flex items-center justify-between border-b border-[var(--border)] pb-1.5"
                >
                  <span className="font-mono">{w.lease_key}</span>
                  <span className="text-[var(--text-secondary)]">
                    {w.holder_id}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function AuditPage() {
  const { data, isLoading } = useQuery({
    queryKey: ["admin", "audit-events"],
    queryFn: () =>
      adminFetch<{
        data: {
          id: number;
          action: string;
          actor_type: string | null;
          actor_id: number | null;
          org_id: number | null;
          ip_address: string | null;
          created_at: string;
        }[];
      }>("/audit-events?limit=50"),
  });

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Audit Log</h1>
        <p className="text-sm text-[var(--text-secondary)]">
          Immutable administrative and security event trail.
        </p>
      </div>
      {isLoading ? (
        <div className="h-40 animate-pulse rounded-xl border border-[var(--border)] bg-[var(--surface)]" />
      ) : (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border)] text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-3 font-medium">Action</th>
                <th className="px-4 py-3 font-medium">Actor</th>
                <th className="px-4 py-3 font-medium">Org</th>
                <th className="px-4 py-3 font-medium">IP</th>
                <th className="px-4 py-3 font-medium">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {(data?.data ?? []).map((ev) => (
                <tr key={ev.id}>
                  <td className="px-4 py-2.5 font-mono">{ev.action}</td>
                  <td className="px-4 py-2.5">
                    {ev.actor_type ?? "user"} #{ev.actor_id ?? "—"}
                  </td>
                  <td className="px-4 py-2.5">{ev.org_id ?? "—"}</td>
                  <td className="px-4 py-2.5">{ev.ip_address ?? "—"}</td>
                  <td className="px-4 py-2.5 text-[var(--text-secondary)]">
                    {formatShortDate(ev.created_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function SecurityPage() {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ["admin", "security"],
    queryFn: () =>
      adminFetch<{
        sessions: {
          id: number;
          is_current: boolean;
          mfa_verified: boolean;
          ip_address: string | null;
          created_at: string;
          revoked_at: string | null;
        }[];
      }>("/security"),
  });

  const revoke = useMutation({
    mutationFn: (id: number) =>
      adminFetch(`/security/sessions/${id}/revoke`, { method: "POST" }),
    onSuccess: () =>
      void qc.invalidateQueries({ queryKey: ["admin", "security"] }),
  });

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">
          Platform Security
        </h1>
        <p className="text-sm text-[var(--text-secondary)]">
          Mandatory TOTP MFA is active for all administrator sessions.
        </p>
      </div>
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-[var(--border)] text-xs text-[var(--text-secondary)]">
            <tr>
              <th className="px-4 py-3 font-medium">Session</th>
              <th className="px-4 py-3 font-medium">MFA</th>
              <th className="px-4 py-3 font-medium">IP</th>
              <th className="px-4 py-3 font-medium">Created</th>
              <th className="px-4 py-3 font-medium">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {(data?.sessions ?? []).map((s) => (
              <tr key={s.id}>
                <td className="px-4 py-3 text-xs">
                  #{s.id} {s.is_current ? "(Current)" : ""}
                </td>
                <td className="px-4 py-3 text-xs">
                  {s.mfa_verified ? "Verified" : "Pending"}
                </td>
                <td className="px-4 py-3 text-xs">{s.ip_address ?? "—"}</td>
                <td className="px-4 py-3 text-xs text-[var(--text-secondary)]">
                  {formatShortDate(s.created_at)}
                </td>
                <td className="px-4 py-3 text-xs">
                  {s.revoked_at ? (
                    <span className="text-[var(--text-secondary)]">
                      Revoked
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => revoke.mutate(s.id)}
                      className="text-red-600 hover:underline"
                    >
                      Revoke
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
