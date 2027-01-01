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
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
