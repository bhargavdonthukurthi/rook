import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { adminFetch } from "../../api/admin-client";
import { formatShortDate } from "../../lib/format";

export function HealthPage() {
  const qc = useQueryClient();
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

  const failedEmailsQuery = useQuery({
    queryKey: ["admin", "ops", "failed-emails"],
    queryFn: () =>
      adminFetch<{
        data: {
          id: number;
          org_id: number;
          kind: string;
          recipient: string;
          title: string;
          created_at: string;
        }[];
      }>("/ops/failed-emails"),
  });

  const retryEmail = useMutation({
    mutationFn: (id: number) =>
      adminFetch(`/ops/failed-emails/${id}/retry`, { method: "POST" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin", "ops", "failed-emails"] });
      void qc.invalidateQueries({ queryKey: ["admin", "health"] });
    },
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

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <h2 className="mb-3 text-sm font-semibold">Failed Emails Queue</h2>
        {(failedEmailsQuery.data?.data ?? []).length === 0 ? (
          <p className="text-sm text-[var(--text-secondary)]">
            No failed notification emails.
          </p>
        ) : (
          <div className="divide-y divide-[var(--border)] text-xs">
            {(failedEmailsQuery.data?.data ?? []).map((e) => (
              <div key={e.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <div className="font-medium">
                    {e.title} ({e.kind})
                  </div>
                  <div className="text-[var(--text-secondary)]">
                    Org #{e.org_id} · {e.recipient} · {formatShortDate(e.created_at)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => retryEmail.mutate(e.id)}
                  className="font-medium text-[var(--primary)] hover:underline"
                >
                  Retry
                </button>
              </div>
            ))}
          </div>
        )}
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
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [adminEmail, setAdminEmail] = useState("");
  const [adminRole, setAdminRole] = useState("support_admin");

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

  const adminsQuery = useQuery({
    queryKey: ["admin", "admins"],
    queryFn: () =>
      adminFetch<{
        admins: {
          id: number;
          email: string;
          display_name: string;
          role: string;
          status: string;
          mfa_enabled: boolean;
        }[];
      }>("/admins"),
    retry: false,
  });

  const revoke = useMutation({
    mutationFn: (id: number) =>
      adminFetch(`/security/sessions/${id}/revoke`, { method: "POST" }),
    onSuccess: () =>
      void qc.invalidateQueries({ queryKey: ["admin", "security"] }),
  });

  const genCodes = useMutation({
    mutationFn: () =>
      adminFetch<{ recovery_codes: string[] }>("/auth/recovery-codes", {
        method: "POST",
      }),
    onSuccess: (res) => setRecoveryCodes(res.recovery_codes),
  });

  const saveAdmin = useMutation({
    mutationFn: (e: FormEvent) => {
      e.preventDefault();
      return adminFetch("/admins", {
        method: "POST",
        body: { email: adminEmail, role: adminRole, status: "active" },
      });
    },
    onSuccess: () => {
      setAdminEmail("");
      void qc.invalidateQueries({ queryKey: ["admin", "admins"] });
    },
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Platform Security
          </h1>
          <p className="text-sm text-[var(--text-secondary)]">
            Mandatory TOTP MFA is active for all administrator sessions.
          </p>
        </div>
        <button
          type="button"
          onClick={() => genCodes.mutate()}
          className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--surface-subtle)]"
        >
          Generate MFA Recovery Codes
        </button>
      </div>

      {recoveryCodes && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs dark:border-amber-800 dark:bg-amber-950/30">
          <div className="font-semibold mb-1">
            Save these single-use recovery codes now (shown once):
          </div>
          <div className="grid grid-cols-2 gap-1.5 font-mono sm:grid-cols-4">
            {recoveryCodes.map((c) => (
              <div key={c} className="rounded bg-white/70 px-2 py-1 dark:bg-black/30">
                {c}
              </div>
            ))}
          </div>
        </div>
      )}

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

      {adminsQuery.data && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
          <h2 className="text-sm font-semibold">Platform Administrators</h2>
          <form onSubmit={(e) => saveAdmin.mutate(e)} className="flex flex-wrap gap-2 text-xs">
            <input
              type="email"
              required
              placeholder="Existing user email"
              value={adminEmail}
              onChange={(e) => setAdminEmail(e.target.value)}
              className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5"
            />
            <select
              value={adminRole}
              onChange={(e) => setAdminRole(e.target.value)}
              className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5"
            >
              <option value="platform_owner">platform_owner</option>
              <option value="platform_admin">platform_admin</option>
              <option value="finance_admin">finance_admin</option>
              <option value="support_admin">support_admin</option>
              <option value="auditor">auditor</option>
            </select>
            <button
              type="submit"
              className="rounded-lg bg-[var(--primary)] px-3 py-1.5 font-medium text-white"
            >
              Assign Role
            </button>
          </form>
          <div className="divide-y divide-[var(--border)] text-xs">
            {adminsQuery.data.admins.map((a) => (
              <div key={a.id} className="flex items-center justify-between py-2">
                <span>
                  {a.email} ({a.display_name})
                </span>
                <span className="font-mono text-[var(--text-secondary)]">
                  {a.role} · {a.status} · MFA {a.mfa_enabled ? "On" : "Pending"}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function LegalDocsPage() {
  const qc = useQueryClient();
  const [documentType, setDocumentType] = useState("terms_of_service");
  const [version, setVersion] = useState("2027.1");
  const [title, setTitle] = useState("");
  const [contentRef, setContentRef] = useState("");
  const [contentHash, setContentHash] = useState("");

  const { data } = useQuery({
    queryKey: ["admin", "legal-documents"],
    queryFn: () =>
      adminFetch<{
        documents: {
          id: number;
          document_type: string;
          version: string;
          title: string | null;
          effective_at: string | null;
        }[];
      }>("/legal-documents"),
  });

  const publish = useMutation({
    mutationFn: (e: FormEvent) => {
      e.preventDefault();
      return adminFetch("/legal-documents", {
        method: "POST",
        body: {
          document_type: documentType,
          version,
          title,
          content_reference: contentRef,
          content_hash: contentHash,
          status: "published",
        },
      });
    },
    onSuccess: () => {
      setTitle("");
      setContentRef("");
      setContentHash("");
      void qc.invalidateQueries({ queryKey: ["admin", "legal-documents"] });
    },
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">
          Legal Documents
        </h1>
        <p className="text-sm text-[var(--text-secondary)]">
          Publish immutable Terms of Service, Privacy Policy, and DPA versions.
        </p>
      </div>

      <form
        onSubmit={(e) => publish.mutate(e)}
        className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-xs"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <select
            value={documentType}
            onChange={(e) => setDocumentType(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
          >
            <option value="terms_of_service">Terms of Service</option>
            <option value="privacy_policy">Privacy Policy</option>
            <option value="dpa">DPA</option>
          </select>
          <input
            type="text"
            required
            placeholder="Version (e.g. 2027.1)"
            value={version}
            onChange={(e) => setVersion(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
          />
          <input
            type="text"
            required
            placeholder="Document Title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
          />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <input
            type="url"
            required
            placeholder="Content URL (https://...)"
            value={contentRef}
            onChange={(e) => setContentRef(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
          />
          <input
            type="text"
            required
            placeholder="Content SHA-256 Hash"
            value={contentHash}
            onChange={(e) => setContentHash(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono"
          />
        </div>
        <button
          type="submit"
          className="rounded-lg bg-[var(--primary)] px-4 py-2 font-medium text-white"
        >
          Publish Legal Document
        </button>
      </form>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] divide-y divide-[var(--border)] text-xs">
        {(data?.documents ?? []).map((d) => (
          <div key={d.id} className="flex items-center justify-between px-4 py-3">
            <div>
              <div className="font-medium">{d.title ?? d.document_type}</div>
              <div className="text-[var(--text-secondary)]">
                {d.document_type} · v{d.version}
              </div>
            </div>
            <span className="text-[var(--text-secondary)]">
              {formatShortDate(d.effective_at)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
