import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { AlertTriangle, Building2, CalendarClock, Users } from "lucide-react";
import { adminFetch } from "../../api/admin-client";
import { formatMinor, formatShortDate } from "../../lib/format";

type DashboardResponse = {
  revenue_by_currency: { currency: string; mrr_minor: number; arr_minor: number }[];
  counts: {
    total_organizations: number;
    suspended_organizations: number;
    paying_organizations: number;
    trial_organizations: number;
    complimentary_organizations: number;
    active_users: number;
    active_sessions: number;
    new_orgs_30d: number;
    churned_subs_30d: number;
  };
  outstanding_by_currency: {
    currency: string;
    invoice_count: number;
    outstanding_minor: number;
  }[];
  upcoming_renewals: {
    subscription_id: number;
    org_id: number;
    org_name: string;
    plan_code: string;
    currency: string;
    amount_minor: number;
    current_period_end: string;
  }[];
  recent_activity: {
    id: number;
    action: string;
    entity_type: string | null;
    entity_id: number | null;
    org_id: number | null;
    created_at: string;
  }[];
  alerts: {
    severity: string;
    title: string;
    detail: string;
    link: string;
  }[];
};

type TrendsResponse = {
  days: number;
  revenue_series: { day: string; currency: string; amount_minor: number }[];
  org_series: { day: string; new_orgs: number }[];
};

export default function DashboardPage() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin", "dashboard"],
    queryFn: () => adminFetch<DashboardResponse>("/dashboard"),
  });
  const { data: trends } = useQuery({
    queryKey: ["admin", "dashboard", "trends"],
    queryFn: () => adminFetch<TrendsResponse>("/dashboard/trends?days=30"),
  });

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-48 animate-pulse rounded bg-[var(--surface-subtle)]" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-24 animate-pulse rounded-xl border border-[var(--border)] bg-[var(--surface)]"
            />
          ))}
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
        Failed to load dashboard metrics.
      </div>
    );
  }

  const inrRev = data.revenue_by_currency.find((r) => r.currency === "INR") ?? {
    currency: "INR",
    mrr_minor: 0,
    arr_minor: 0,
  };
  const aedRev = data.revenue_by_currency.find((r) => r.currency === "AED") ?? {
    currency: "AED",
    mrr_minor: 0,
    arr_minor: 0,
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">
          Platform Overview
        </h1>
        <p className="text-sm text-[var(--text-secondary)]">
          Live SaaS revenue (separated by currency), tenant health, and recent
          administrative activity.
        </p>
      </div>

      {/* Alerts */}
      {data.alerts.length > 0 && (
        <div className="space-y-2">
          {data.alerts.map((a, idx) => (
            <Link
              key={idx}
              to={a.link}
              className="flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 hover:bg-amber-100/70 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200"
            >
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <div>
                  <span className="font-medium">{a.title}: </span>
                  <span>{a.detail}</span>
                </div>
              </div>
              <span className="text-xs font-medium underline">Review</span>
            </Link>
          ))}
        </div>
      )}

      {/* Primary KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-xs font-medium text-[var(--text-secondary)]">
            INR Monthly / Annual (MRR / ARR)
          </div>
          <div className="mt-1.5 text-xl font-semibold">
            {formatMinor(inrRev.mrr_minor, "INR")}
          </div>
          <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
            ARR: {formatMinor(inrRev.arr_minor, "INR")}
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="text-xs font-medium text-[var(--text-secondary)]">
            AED Monthly / Annual (MRR / ARR)
          </div>
          <div className="mt-1.5 text-xl font-semibold">
            {formatMinor(aedRev.mrr_minor, "AED")}
          </div>
          <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
            ARR: {formatMinor(aedRev.arr_minor, "AED")}
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="flex items-center justify-between text-xs font-medium text-[var(--text-secondary)]">
            <span>Organizations</span>
            <Building2 className="h-4 w-4" />
          </div>
          <div className="mt-1.5 text-xl font-semibold">
            {data.counts.total_organizations}
          </div>
          <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
            {data.counts.paying_organizations} paying ·{" "}
            {data.counts.trial_organizations} trial ·{" "}
            {data.counts.complimentary_organizations} comp
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="flex items-center justify-between text-xs font-medium text-[var(--text-secondary)]">
            <span>Active Users &amp; Sessions</span>
            <Users className="h-4 w-4" />
          </div>
          <div className="mt-1.5 text-xl font-semibold">
            {data.counts.active_users}
          </div>
          <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
            {data.counts.active_sessions} active sessions ·{" "}
            {data.counts.new_orgs_30d} new orgs (30d)
          </div>
        </div>
      </div>

      {/* Outstanding & Renewals */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Outstanding Payments</h2>
            <Link
              to="/billing"
              className="text-xs font-medium text-[var(--primary)] hover:underline"
            >
              Open Billing
            </Link>
          </div>
          {data.outstanding_by_currency.length === 0 ? (
            <p className="text-sm text-[var(--text-secondary)]">
              No unpaid subscription invoices.
            </p>
          ) : (
            <div className="space-y-2">
              {data.outstanding_by_currency.map((o) => (
                <div
                  key={o.currency}
                  className="flex items-center justify-between rounded-lg border border-[var(--border)] px-3 py-2 text-sm"
                >
                  <span>
                    {o.currency} ({o.invoice_count} invoice
                    {o.invoice_count === 1 ? "" : "s"})
                  </span>
                  <span className="font-semibold">
                    {formatMinor(o.outstanding_minor, o.currency)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-1.5 text-sm font-semibold">
              <CalendarClock className="h-4 w-4 text-[var(--text-secondary)]" />
              Upcoming Renewals (14d)
            </h2>
          </div>
          {data.upcoming_renewals.length === 0 ? (
            <p className="text-sm text-[var(--text-secondary)]">
              No renewals or trial expirations in the next 14 days.
            </p>
          ) : (
            <div className="divide-y divide-[var(--border)] text-sm">
              {data.upcoming_renewals.map((r) => (
                <div
                  key={r.subscription_id}
                  className="flex items-center justify-between py-2"
                >
                  <div>
                    <div className="font-medium">{r.org_name}</div>
                    <div className="text-xs text-[var(--text-secondary)]">
                      {r.plan_code} · ends {formatShortDate(r.current_period_end)}
                    </div>
                  </div>
                  <div className="font-medium">
                    {formatMinor(r.amount_minor, r.currency)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Recent Admin Activity */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold">Recent Admin Activity</h2>
          <Link
            to="/audit"
            className="text-xs font-medium text-[var(--primary)] hover:underline"
          >
            View full audit log
          </Link>
        </div>
        {data.recent_activity.length === 0 ? (
          <p className="text-sm text-[var(--text-secondary)]">
            No administrative actions recorded yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border)] text-[var(--text-secondary)]">
                <tr>
                  <th className="py-2 pr-4 font-medium">Action</th>
                  <th className="py-2 pr-4 font-medium">Target</th>
                  <th className="py-2 font-medium">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {data.recent_activity.map((ev) => (
                  <tr key={ev.id}>
                    <td className="py-2 pr-4 font-mono">{ev.action}</td>
                    <td className="py-2 pr-4 text-[var(--text-secondary)]">
                      {ev.entity_type ?? "—"} #{ev.entity_id ?? "—"}
                    </td>
                    <td className="py-2 text-[var(--text-secondary)]">
                      {formatShortDate(ev.created_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Revenue & Org Acquisition Trends (30d) */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <h2 className="text-sm font-semibold mb-1">
            30-Day Recorded Payments (By Currency)
          </h2>
          <p className="text-xs text-[var(--text-secondary)] mb-3">
            Authoritative payments grouped by day and currency (INR &amp; AED kept separate).
          </p>
          {!trends || trends.revenue_series.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)] py-6 text-center">
              No recorded payments in the last 30 days.
            </p>
          ) : (
            <div className="space-y-2 max-h-56 overflow-y-auto">
              {trends.revenue_series.map((pt) => {
                const sameCurMax = Math.max(
                  ...trends.revenue_series
                    .filter((x) => x.currency === pt.currency)
                    .map((x) => x.amount_minor),
                  1,
                );
                const pct = Math.max(6, Math.round((pt.amount_minor / sameCurMax) * 100));
                return (
                  <div key={`${pt.day}-${pt.currency}`} className="text-xs">
                    <div className="flex justify-between mb-0.5">
                      <span className="font-mono text-[var(--text-secondary)]">
                        {pt.day} ({pt.currency})
                      </span>
                      <span className="font-medium">
                        {formatMinor(pt.amount_minor, pt.currency)}
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-[var(--surface-subtle)] overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          pt.currency === "INR" ? "bg-indigo-600" : "bg-emerald-600"
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <h2 className="text-sm font-semibold mb-1">
            30-Day Organization Signups
          </h2>
          <p className="text-xs text-[var(--text-secondary)] mb-3">
            Daily new tenant organizations created over the last 30 days.
          </p>
          {!trends || trends.org_series.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)] py-6 text-center">
              No new organizations in the last 30 days.
            </p>
          ) : (
            <div className="space-y-2 max-h-56 overflow-y-auto">
              {trends.org_series.map((pt) => {
                const maxOrgs = Math.max(
                  ...trends.org_series.map((x) => x.new_orgs),
                  1,
                );
                const pct = Math.max(8, Math.round((pt.new_orgs / maxOrgs) * 100));
                return (
                  <div key={pt.day} className="text-xs">
                    <div className="flex justify-between mb-0.5">
                      <span className="font-mono text-[var(--text-secondary)]">{pt.day}</span>
                      <span className="font-medium">{pt.new_orgs} org(s)</span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-[var(--surface-subtle)] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[var(--primary)]"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
