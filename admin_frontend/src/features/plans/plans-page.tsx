import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { adminFetch } from "../../api/admin-client";
import { formatMinor } from "../../lib/format";

type PlanVersion = {
  id: number;
  version_number: number;
  currency: string;
  billing_interval: string;
  price_minor: number;
  trial_days: number;
  grace_days: number;
  is_published: boolean;
  entitlements: Record<string, unknown>;
};

type Plan = {
  id: number;
  code: string;
  name: string;
  description: string;
  is_active: boolean;
  versions: PlanVersion[];
};

export default function PlansPage() {
  const qc = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("INR");
  const [interval, setInterval] = useState("monthly");
  const [priceMajor, setPriceMajor] = useState("1499");

  const [publishingPlanId, setPublishingPlanId] = useState<number | null>(null);
  const [verCurrency, setVerCurrency] = useState("INR");
  const [verInterval, setVerInterval] = useState("monthly");
  const [verPriceMajor, setVerPriceMajor] = useState("1999");
  const [verMaxUsers, setVerMaxUsers] = useState("10");
  const [verMaxEmployees, setVerMaxEmployees] = useState("25");
  const [verMaxDocs, setVerMaxDocs] = useState("500");

  const { data, isLoading } = useQuery({
    queryKey: ["admin", "plans"],
    queryFn: () => adminFetch<{ plans: Plan[] }>("/plans"),
  });

  const createPlan = useMutation({
    mutationFn: (e: FormEvent) => {
      e.preventDefault();
      const minor = Math.round((Number(priceMajor) || 0) * 100);
      return adminFetch("/plans", {
        method: "POST",
        body: {
          code,
          name,
          currency,
          billing_interval: interval,
          price_minor: minor,
        },
      });
    },
    onSuccess: () => {
      setShowCreate(false);
      setCode("");
      setName("");
      void qc.invalidateQueries({ queryKey: ["admin", "plans"] });
    },
  });

  const publishVersion = useMutation({
    mutationFn: (e: FormEvent) => {
      e.preventDefault();
      if (!publishingPlanId) return Promise.resolve();
      const minor = Math.round((Number(verPriceMajor) || 0) * 100);
      return adminFetch(`/plans/${publishingPlanId}/versions`, {
        method: "POST",
        body: {
          currency: verCurrency,
          billing_interval: verInterval,
          price_minor: minor,
          entitlements: {
            max_users: Number(verMaxUsers) || 0,
            max_employees: Number(verMaxEmployees) || 0,
            max_documents_per_month: Number(verMaxDocs) || 0,
          },
        },
      });
    },
    onSuccess: () => {
      setPublishingPlanId(null);
      void qc.invalidateQueries({ queryKey: ["admin", "plans"] });
    },
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Plans &amp; Entitlements
          </h1>
          <p className="text-sm text-[var(--text-secondary)]">
            Versioned INR &amp; AED subscription plans with deterministic
            limits.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3 py-2 text-sm font-medium text-white"
        >
          <Plus className="h-4 w-4" />
          New plan
        </button>
      </div>

      {showCreate && (
        <form
          onSubmit={(e) => createPlan.mutate(e)}
          className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:grid-cols-5"
        >
          <input
            type="text"
            placeholder="Code (e.g. pro_inr)"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            required
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
          />
          <input
            type="text"
            placeholder="Display name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
          />
          <select
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
          >
            <option value="INR">INR</option>
            <option value="AED">AED</option>
          </select>
          <select
            value={interval}
            onChange={(e) => setInterval(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
          >
            <option value="monthly">Monthly</option>
            <option value="annual">Annual</option>
            <option value="custom">Custom</option>
          </select>
          <div className="flex gap-2">
            <input
              type="number"
              min="0"
              step="0.01"
              value={priceMajor}
              onChange={(e) => setPriceMajor(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
            />
            <button
              type="submit"
              className="rounded-lg bg-[var(--primary)] px-4 py-2 text-sm font-medium text-white"
            >
              Save
            </button>
          </div>
        </form>
      )}

      {isLoading ? (
        <div className="h-40 animate-pulse rounded-xl border border-[var(--border)] bg-[var(--surface)]" />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {(data?.plans ?? []).map((plan) => {
            const latest = plan.versions[0];
            const isPublishing = publishingPlanId === plan.id;
            return (
              <div
                key={plan.id}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3"
              >
                <div className="flex items-start justify-between">
                  <div>
                    <div className="text-base font-semibold">{plan.name}</div>
                    <div className="text-xs text-[var(--text-secondary)]">
                      {plan.code} · {plan.description}
                    </div>
                  </div>
                  {latest && (
                    <div className="text-right">
                      <div className="text-sm font-semibold">
                        {formatMinor(latest.price_minor, latest.currency)}
                      </div>
                      <div className="text-[11px] text-[var(--text-secondary)]">
                        v{latest.version_number} · {latest.billing_interval}
                      </div>
                    </div>
                  )}
                </div>

                {latest && (
                  <div className="grid grid-cols-2 gap-1.5 border-t border-[var(--border)] pt-2.5 text-xs">
                    {Object.entries(latest.entitlements).map(([k, v]) => (
                      <div
                        key={k}
                        className="flex items-center justify-between rounded bg-[var(--surface-subtle)] px-2 py-1"
                      >
                        <span className="text-[var(--text-secondary)]">{k}</span>
                        <span className="font-mono font-medium">
                          {String(v)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex items-center justify-between border-t border-[var(--border)] pt-2">
                  <span className="text-[11px] text-[var(--text-secondary)]">
                    {plan.versions.length} version(s)
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (isPublishing) {
                        setPublishingPlanId(null);
                      } else {
                        setPublishingPlanId(plan.id);
                        if (latest) {
                          setVerCurrency(latest.currency);
                          setVerInterval(latest.billing_interval);
                          setVerPriceMajor(String(latest.price_minor / 100));
                        }
                      }
                    }}
                    className="text-xs font-medium text-[var(--primary)] hover:underline"
                  >
                    {isPublishing ? "Cancel" : "Publish new version"}
                  </button>
                </div>

                {isPublishing && (
                  <form
                    onSubmit={(e) => publishVersion.mutate(e)}
                    className="grid grid-cols-2 gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3 text-xs"
                  >
                    <select
                      value={verCurrency}
                      onChange={(e) => setVerCurrency(e.target.value)}
                      className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5"
                    >
                      <option value="INR">INR</option>
                      <option value="AED">AED</option>
                    </select>
                    <select
                      value={verInterval}
                      onChange={(e) => setVerInterval(e.target.value)}
                      className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5"
                    >
                      <option value="monthly">Monthly</option>
                      <option value="annual">Annual</option>
                      <option value="custom">Custom</option>
                    </select>
                    <input
                      type="number"
                      step="0.01"
                      placeholder="Price"
                      value={verPriceMajor}
                      onChange={(e) => setVerPriceMajor(e.target.value)}
                      className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5"
                    />
                    <input
                      type="number"
                      placeholder="Max users"
                      value={verMaxUsers}
                      onChange={(e) => setVerMaxUsers(e.target.value)}
                      className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5"
                    />
                    <input
                      type="number"
                      placeholder="Max employees"
                      value={verMaxEmployees}
                      onChange={(e) => setVerMaxEmployees(e.target.value)}
                      className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5"
                    />
                    <input
                      type="number"
                      placeholder="Max docs/mo"
                      value={verMaxDocs}
                      onChange={(e) => setVerMaxDocs(e.target.value)}
                      className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5"
                    />
                    <button
                      type="submit"
                      className="col-span-2 rounded bg-[var(--primary)] py-1.5 font-medium text-white"
                    >
                      Publish Version
                    </button>
                  </form>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
