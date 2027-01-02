import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Search } from "lucide-react";
import { adminFetch } from "../../api/admin-client";
import { ConfirmModal } from "../../lib/confirm-modal";
import { formatShortDate } from "../../lib/format";

type OrgRow = {
  id: number;
  slug: string;
  name: string;
  business_type: string | null;
  plan_id: string | null;
  status: string;
  suspended_reason: string | null;
  member_count: number;
  subscription_status: string | null;
  created_at: string;
};

type OrgDetail = {
  organization: OrgRow;
  entitlements: {
    access_allowed: boolean;
    restriction_reason: string | null;
    entitlements: Record<string, unknown>;
    enabled_modules: string[];
    usage: {
      active_users: number;
      employees: number;
      documents_this_month: number;
      storage_bytes: number;
    };
  };
  members: {
    user_id: number;
    email: string | null;
    display_name: string | null;
    role: string;
    user_status: string;
  }[];
};

export default function OrganizationsPage() {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);
  const PAGE_SIZE = 25;
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState("");
  const [newOwnerEmail, setNewOwnerEmail] = useState("");
  const [newPlanCode, setNewPlanCode] = useState("trial");
  const [reason, setReason] = useState("");
  const [trialDays, setTrialDays] = useState("14");
  const [suspendOpen, setSuspendOpen] = useState(false);
  const [subPlanVerId, setSubPlanVerId] = useState("1");
  const [subStatus, setSubStatus] = useState("active");
  const [subCancelAtEnd, setSubCancelAtEnd] = useState(false);
  const [ovKey, setOvKey] = useState("max_users");
  const [ovVal, setOvVal] = useState("25");
  const [modId, setModId] = useState("invoices");
  const [modEnabled, setModEnabled] = useState(true);

  const listQuery = useQuery({
    queryKey: ["admin", "orgs", q, offset],
    queryFn: () =>
      adminFetch<{ data: OrgRow[]; total: number }>(
        `/organizations?q=${encodeURIComponent(q)}&limit=${PAGE_SIZE}&offset=${offset}`,
      ),
  });

  const detailQuery = useQuery({
    queryKey: ["admin", "org", selectedId],
    enabled: selectedId !== null,
    queryFn: () => adminFetch<OrgDetail>(`/organizations/${selectedId}`),
  });

  const plansQuery = useQuery({
    queryKey: ["admin", "plans"],
    queryFn: () =>
      adminFetch<{
        plans: {
          id: number;
          code: string;
          name: string;
          versions: {
            id: number;
            version_number: number;
            currency: string;
            billing_interval: string;
          }[];
        }[];
      }>("/plans"),
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["admin", "orgs"] });
    if (selectedId !== null) {
      void qc.invalidateQueries({ queryKey: ["admin", "org", selectedId] });
    }
  };

  const createMutation = useMutation({
    mutationFn: (e: FormEvent) => {
      e.preventDefault();
      return adminFetch("/organizations", {
        method: "POST",
        body: {
          name: newName,
          owner_email: newOwnerEmail || undefined,
          plan_code: newPlanCode,
        },
      });
    },
    onSuccess: () => {
      setShowCreate(false);
      setNewName("");
      setNewOwnerEmail("");
      refresh();
    },
  });

  const actionMutation = useMutation({
    mutationFn: ({ path, body }: { path: string; body: unknown }) =>
      adminFetch(path, { method: "POST", body }),
    onSuccess: () => {
      setReason("");
      refresh();
    },
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Organizations
          </h1>
          <p className="text-sm text-[var(--text-secondary)]">
            Manage tenants, trials, complimentary access, and platform
            suspensions.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3 py-2 text-sm font-medium text-white hover:bg-[var(--primary-hover)]"
        >
          <Plus className="h-4 w-4" />
          New organization
        </button>
      </div>

      {showCreate && (
        <form
          onSubmit={(e) => createMutation.mutate(e)}
          className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:grid-cols-4"
        >
          <input
            type="text"
            placeholder="Organization name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            required
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
          />
          <input
            type="email"
            placeholder="Owner email (optional)"
            value={newOwnerEmail}
            onChange={(e) => setNewOwnerEmail(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
          />
          <select
            value={newPlanCode}
            onChange={(e) => setNewPlanCode(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
          >
            <option value="trial">Free Trial</option>
            <option value="starter">Starter (INR)</option>
            <option value="growth">Growth (INR)</option>
            <option value="enterprise">Enterprise (INR)</option>
            <option value="complimentary">Complimentary</option>
          </select>
          <button
            type="submit"
            disabled={createMutation.isPending}
            className="rounded-lg bg-[var(--primary)] px-4 py-2 text-sm font-medium text-white"
          >
            {createMutation.isPending ? "Creating..." : "Create"}
          </button>
        </form>
      )}

      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]" />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search name or slug..."
          className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] py-2 pl-9 pr-3 text-sm"
        />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-[var(--border)] text-xs text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-3 font-medium">Organization</th>
                <th className="px-4 py-3 font-medium">Plan</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Members</th>
                <th className="px-4 py-3 font-medium">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {(listQuery.data?.data ?? []).map((org) => (
                <tr
                  key={org.id}
                  onClick={() => setSelectedId(org.id)}
                  className={`cursor-pointer hover:bg-[var(--surface-subtle)] ${
                    selectedId === org.id ? "bg-[var(--surface-subtle)]" : ""
                  }`}
                >
                  <td className="px-4 py-3">
                    <div className="font-medium">{org.name}</div>
                    <div className="text-xs text-[var(--text-secondary)]">
                      {org.slug}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs">
                    {org.plan_id ?? "trial"}
                    {org.subscription_status
                      ? ` (${org.subscription_status})`
                      : ""}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        org.status === "active"
                          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                          : "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300"
                      }`}
                    >
                      {org.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs">{org.member_count}</td>
                  <td className="px-4 py-3 text-xs text-[var(--text-secondary)]">
                    {formatShortDate(org.created_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex items-center justify-between border-t border-[var(--border)] px-4 py-2.5 text-xs text-[var(--text-secondary)]">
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
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          {!detailQuery.data ? (
            <p className="text-sm text-[var(--text-secondary)]">
              Select an organization to inspect entitlements, usage, members,
              and controls.
            </p>
          ) : (
            <div className="space-y-4">
              <div>
                <h2 className="text-base font-semibold">
                  {detailQuery.data.organization.name}
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  ID #{detailQuery.data.organization.id} · Access{" "}
                  {detailQuery.data.entitlements.access_allowed
                    ? "Allowed"
                    : "Restricted"}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2 rounded-lg border border-[var(--border)] p-3 text-xs">
                <div>
                  Users: {detailQuery.data.entitlements.usage.active_users}
                </div>
                <div>
                  Employees: {detailQuery.data.entitlements.usage.employees}
                </div>
                <div>
                  Docs (mo):{" "}
                  {detailQuery.data.entitlements.usage.documents_this_month}
                </div>
                <div>
                  Modules:{" "}
                  {detailQuery.data.entitlements.enabled_modules.length}
                </div>
              </div>

              <div className="space-y-2 border-t border-[var(--border)] pt-3">
                <input
                  type="text"
                  placeholder="Reason (required for restore/grant)"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs"
                />
                <div className="flex flex-wrap gap-2">
                  {detailQuery.data.organization.status === "active" ? (
                    <button
                      type="button"
                      onClick={() => setSuspendOpen(true)}
                      className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white"
                    >
                      Suspend Org
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={reason.trim().length < 3}
                      onClick={() =>
                        actionMutation.mutate({
                          path: `/organizations/${selectedId}/restore`,
                          body: { reason },
                        })
                      }
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
                    >
                      Restore Org
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={reason.trim().length < 3}
                    onClick={() =>
                      actionMutation.mutate({
                        path: `/organizations/${selectedId}/grant-access`,
                        body: { mode: "complimentary", reason },
                      })
                    }
                    className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--surface-subtle)] disabled:opacity-40"
                  >
                    Grant Complimentary
                  </button>
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={trialDays}
                    onChange={(e) => setTrialDays(e.target.value)}
                    className="w-20 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      actionMutation.mutate({
                        path: `/organizations/${selectedId}/extend-trial`,
                        body: { days: Number(trialDays) || 14, reason },
                      })
                    }
                    className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--surface-subtle)]"
                  >
                    Extend Trial (days)
                  </button>
                </div>
              </div>

              {/* Subscription Update */}
              <div className="space-y-2 border-t border-[var(--border)] pt-3 text-xs">
                <div className="font-semibold">Update Subscription</div>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={subPlanVerId}
                    onChange={(e) => setSubPlanVerId(e.target.value)}
                    className="rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1"
                  >
                    {(plansQuery.data?.plans ?? []).flatMap((plan) =>
                      plan.versions.map((v) => (
                        <option key={v.id} value={String(v.id)}>
                          {plan.name} v{v.version_number} ({v.currency}/
                          {v.billing_interval})
                        </option>
                      )),
                    )}
                  </select>
                  <select
                    value={subStatus}
                    onChange={(e) => setSubStatus(e.target.value)}
                    className="rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1"
                  >
                    <option value="active">active</option>
                    <option value="trialing">trialing</option>
                    <option value="grace_period">grace_period</option>
                    <option value="complimentary">complimentary</option>
                    <option value="lifetime">lifetime</option>
                    <option value="cancelled">cancelled</option>
                  </select>
                </div>
                <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={subCancelAtEnd}
                    onChange={(e) => setSubCancelAtEnd(e.target.checked)}
                  />
                  Cancel at period end
                </label>
                <button
                  type="button"
                  onClick={() =>
                    actionMutation.mutate({
                      path: `/organizations/${selectedId}/subscription`,
                      body: {
                        plan_version_id: Number(subPlanVerId) || 1,
                        status: subStatus,
                        cancel_at_period_end: subCancelAtEnd,
                        reason: reason || "Admin subscription update",
                      },
                    })
                  }
                  className="w-full rounded-lg border border-[var(--border)] py-1.5 font-medium hover:bg-[var(--surface-subtle)]"
                >
                  Apply Subscription
                </button>
              </div>

              {/* Entitlement Override & Module Toggle */}
              <div className="space-y-2 border-t border-[var(--border)] pt-3 text-xs">
                <div className="font-semibold">Entitlement Override</div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={ovKey}
                    onChange={(e) => setOvKey(e.target.value)}
                    placeholder="Key (e.g. max_users)"
                    className="w-1/2 rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1"
                  />
                  <input
                    type="text"
                    value={ovVal}
                    onChange={(e) => setOvVal(e.target.value)}
                    placeholder="Value"
                    className="w-1/4 rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const num = Number(ovVal);
                      const parsedVal = Number.isNaN(num)
                        ? ovVal === "true"
                          ? true
                          : ovVal === "false"
                            ? false
                            : ovVal
                        : num;
                      actionMutation.mutate({
                        path: `/organizations/${selectedId}/overrides`,
                        body: {
                          entitlement_key: ovKey,
                          value: parsedVal,
                          reason: reason || "Admin override",
                        },
                      });
                    }}
                    className="w-1/4 rounded bg-[var(--primary)] px-2 py-1 font-medium text-white"
                  >
                    Set
                  </button>
                </div>

                <div className="font-semibold pt-1">Module Toggle</div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={modId}
                    onChange={(e) => setModId(e.target.value)}
                    placeholder="Module ID"
                    className="w-1/2 rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1"
                  />
                  <select
                    value={modEnabled ? "1" : "0"}
                    onChange={(e) => setModEnabled(e.target.value === "1")}
                    className="w-1/4 rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1"
                  >
                    <option value="1">Enable</option>
                    <option value="0">Disable</option>
                  </select>
                  <button
                    type="button"
                    onClick={() =>
                      void adminFetch(
                        `/organizations/${selectedId}/modules/${encodeURIComponent(modId)}`,
                        {
                          method: "PUT",
                          body: {
                            enabled: modEnabled,
                            reason: reason || "Admin module toggle",
                          },
                        },
                      ).then(() => refresh())
                    }
                    className="w-1/4 rounded border border-[var(--border)] px-2 py-1 font-medium hover:bg-[var(--surface-subtle)]"
                  >
                    Save
                  </button>
                </div>
              </div>

              <div className="border-t border-[var(--border)] pt-3">
                <div className="mb-1.5 text-xs font-semibold">
                  Members ({detailQuery.data.members.length})
                </div>
                <div className="space-y-1 text-xs">
                  {detailQuery.data.members.map((m) => (
                    <div
                      key={m.user_id}
                      className="flex items-center justify-between"
                    >
                      <span className="truncate">
                        {m.email ?? `User #${m.user_id}`}
                      </span>
                      <span className="text-[var(--text-secondary)]">
                        {m.role}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <ConfirmModal
        open={suspendOpen}
        title={`Suspend ${detailQuery.data?.organization.name ?? "Organization"}`}
        description="This blocks all organization API access immediately without deleting business records."
        confirmLabel="Suspend Organization"
        requireReason
        busy={actionMutation.isPending}
        onClose={() => setSuspendOpen(false)}
        onConfirm={async (r) => {
          await actionMutation.mutateAsync({
            path: `/organizations/${selectedId}/suspend`,
            body: { reason: r },
          });
          setSuspendOpen(false);
        }}
      />
    </div>
  );
}
