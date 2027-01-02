import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { adminFetch } from "../../api/admin-client";
import { ConfirmModal } from "../../lib/confirm-modal";
import { formatMinor, formatShortDate } from "../../lib/format";

type InvoiceRow = {
  id: number;
  org_id: number;
  org_name: string;
  invoice_number: string;
  currency: string;
  total_minor: number;
  amount_paid_minor: number;
  balance_due_minor: number;
  status: string;
  due_date: string;
};

type PaymentRow = {
  id: number;
  org_id: number;
  org_name: string;
  currency: string;
  amount_minor: number;
  unallocated_minor: number;
  payment_method: string;
  external_reference: string;
  status: string;
  received_at: string;
};

type WebhookRow = {
  id: number;
  provider: string;
  provider_event_id: string;
  event_type: string;
  status: string;
  error_message: string | null;
  received_at: string;
  processed_at: string | null;
};

export default function BillingPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"invoices" | "payments" | "webhooks">("invoices");
  const [orgId, setOrgId] = useState("1");
  const [currency, setCurrency] = useState("INR");
  const [amountMajor, setAmountMajor] = useState("3999");
  const [method, setMethod] = useState("bank_transfer");
  const [extRef, setExtRef] = useState("");
  const [invoiceIdToAlloc, setInvoiceIdToAlloc] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [invOffset, setInvOffset] = useState(0);
  const [payOffset, setPayOffset] = useState(0);
  const [allocTarget, setAllocTarget] = useState<PaymentRow | null>(null);
  const [allocInvId, setAllocInvId] = useState("");
  const [allocMajor, setAllocMajor] = useState("");
  const [refundTarget, setRefundTarget] = useState<PaymentRow | null>(null);
  const [refundMajor, setRefundMajor] = useState("");
  const PAGE_SIZE = 25;

  const orgsQuery = useQuery({
    queryKey: ["admin", "orgs", "picker"],
    queryFn: () =>
      adminFetch<{ data: { id: number; name: string }[] }>(
        "/organizations?limit=200",
      ),
  });

  const invoicesQuery = useQuery({
    queryKey: ["admin", "billing", "invoices", invOffset],
    queryFn: () =>
      adminFetch<{ data: InvoiceRow[]; total: number }>(
        `/billing/invoices?limit=${PAGE_SIZE}&offset=${invOffset}`,
      ),
  });

  const paymentsQuery = useQuery({
    queryKey: ["admin", "billing", "payments", payOffset],
    queryFn: () =>
      adminFetch<{ data: PaymentRow[]; total: number }>(
        `/billing/payments?limit=${PAGE_SIZE}&offset=${payOffset}`,
      ),
  });

  const webhooksQuery = useQuery({
    queryKey: ["admin", "billing", "webhooks"],
    queryFn: () => adminFetch<{ data: WebhookRow[] }>("/billing/webhooks?limit=50"),
    enabled: tab === "webhooks",
  });

  const retryWebhook = useMutation({
    mutationFn: (id: number) =>
      adminFetch(`/billing/webhooks/${id}/retry`, { method: "POST" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin", "billing"] });
    },
  });

  const allocatePayment = useMutation({
    mutationFn: (e: FormEvent) => {
      e.preventDefault();
      if (!allocTarget) return Promise.resolve();
      return adminFetch(`/billing/payments/${allocTarget.id}/allocate`, {
        method: "POST",
        body: {
          invoice_id: Number(allocInvId),
          amount_minor: Math.round((Number(allocMajor) || 0) * 100),
        },
      });
    },
    onSuccess: () => {
      setAllocTarget(null);
      setAllocInvId("");
      setAllocMajor("");
      void qc.invalidateQueries({ queryKey: ["admin", "billing"] });
    },
  });

  const refundPayment = useMutation({
    mutationFn: (vars: { paymentId: number; amountMinor: number; reason: string }) =>
      adminFetch(`/billing/payments/${vars.paymentId}/refund`, {
        method: "POST",
        body: {
          amount_minor: vars.amountMinor,
          reason: vars.reason,
        },
      }),
    onSuccess: () => {
      setRefundTarget(null);
      setRefundMajor("");
      void qc.invalidateQueries({ queryKey: ["admin", "billing"] });
    },
  });

  const createInvoice = useMutation({
    mutationFn: (e: FormEvent) => {
      e.preventDefault();
      return adminFetch("/billing/invoices", {
        method: "POST",
        body: {
          org_id: Number(orgId),
          currency,
          subtotal_minor: Math.round((Number(amountMajor) || 0) * 100),
          due_days: 14,
        },
      });
    },
    onSuccess: () => {
      setShowForm(false);
      void qc.invalidateQueries({ queryKey: ["admin", "billing"] });
    },
  });

  const recordPayment = useMutation({
    mutationFn: (e: FormEvent) => {
      e.preventDefault();
      const minor = Math.round((Number(amountMajor) || 0) * 100);
      const allocInv = Number(invoiceIdToAlloc);
      return adminFetch("/billing/payments", {
        method: "POST",
        body: {
          org_id: Number(orgId),
          currency,
          amount_minor: minor,
          payment_method: method,
          external_reference: extRef,
          idempotency_key: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          allocations: allocInv > 0 ? [{ invoice_id: allocInv, amount_minor: minor }] : [],
        },
      });
    },
    onSuccess: () => {
      setShowForm(false);
      setExtRef("");
      void qc.invalidateQueries({ queryKey: ["admin", "billing"] });
    },
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Invoices &amp; Payments
          </h1>
          <p className="text-sm text-[var(--text-secondary)]">
            Manual subscription invoicing, bank transfers, cash, and
            reconciliation (INR &amp; AED).
          </p>
        </div>
        {tab !== "webhooks" && (
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3 py-2 text-sm font-medium text-white"
          >
            <Plus className="h-4 w-4" />
            {tab === "invoices" ? "New Invoice" : "Record Payment"}
          </button>
        )}
      </div>

      <div className="flex gap-2 border-b border-[var(--border)]">
        <button
          type="button"
          onClick={() => setTab("invoices")}
          className={`border-b-2 px-3 py-2 text-sm font-medium ${
            tab === "invoices"
              ? "border-[var(--primary)] text-[var(--primary)]"
              : "border-transparent text-[var(--text-secondary)]"
          }`}
        >
          Subscription Invoices
        </button>
        <button
          type="button"
          onClick={() => setTab("payments")}
          className={`border-b-2 px-3 py-2 text-sm font-medium ${
            tab === "payments"
              ? "border-[var(--primary)] text-[var(--primary)]"
              : "border-transparent text-[var(--text-secondary)]"
          }`}
        >
          Payments &amp; Credits
        </button>
        <button
          type="button"
          onClick={() => {
            setTab("webhooks");
            setShowForm(false);
          }}
          className={`border-b-2 px-3 py-2 text-sm font-medium ${
            tab === "webhooks"
              ? "border-[var(--primary)] text-[var(--primary)]"
              : "border-transparent text-[var(--text-secondary)]"
          }`}
        >
          Webhook Events
        </button>
      </div>

      {showForm && tab !== "webhooks" && (
        <form
          onSubmit={(e) =>
            tab === "invoices"
              ? createInvoice.mutate(e)
              : recordPayment.mutate(e)
          }
          className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:grid-cols-6"
        >
          <select
            value={orgId}
            onChange={(e) => setOrgId(e.target.value)}
            required
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
          >
            {(orgsQuery.data?.data ?? []).length === 0 ? (
              <option value={orgId}>Org #{orgId}</option>
            ) : (
              (orgsQuery.data?.data ?? []).map((o) => (
                <option key={o.id} value={String(o.id)}>
                  {o.name} (#{o.id})
                </option>
              ))
            )}
          </select>
          <select
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
          >
            <option value="INR">INR</option>
            <option value="AED">AED</option>
          </select>
          <input
            type="number"
            step="0.01"
            placeholder="Amount"
            value={amountMajor}
            onChange={(e) => setAmountMajor(e.target.value)}
            required
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
          />
          {tab === "payments" && (
            <>
              <select
                value={method}
                onChange={(e) => setMethod(e.target.value)}
                className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
              >
                <option value="bank_transfer">Bank Transfer</option>
                <option value="cash">Cash</option>
                <option value="external_ref">External Ref</option>
              </select>
              <input
                type="text"
                placeholder="Reference / UTR"
                value={extRef}
                onChange={(e) => setExtRef(e.target.value)}
                className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
              />
              <input
                type="number"
                placeholder="Invoice ID (optional)"
                value={invoiceIdToAlloc}
                onChange={(e) => setInvoiceIdToAlloc(e.target.value)}
                className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
              />
            </>
          )}
          <button
            type="submit"
            className="rounded-lg bg-[var(--primary)] px-4 py-2 text-sm font-medium text-white"
          >
            Save
          </button>
        </form>
      )}

      {tab === "invoices" ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-[var(--border)] text-xs text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-3 font-medium">Invoice</th>
                <th className="px-4 py-3 font-medium">Organization</th>
                <th className="px-4 py-3 font-medium">Total</th>
                <th className="px-4 py-3 font-medium">Balance Due</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Due Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {(invoicesQuery.data?.data ?? []).map((inv) => (
                <tr key={inv.id}>
                  <td className="px-4 py-3 font-mono text-xs">
                    #{inv.id} · {inv.invoice_number}
                  </td>
                  <td className="px-4 py-3">{inv.org_name}</td>
                  <td className="px-4 py-3 font-medium">
                    {formatMinor(inv.total_minor, inv.currency)}
                  </td>
                  <td className="px-4 py-3">
                    {formatMinor(inv.balance_due_minor, inv.currency)}
                  </td>
                  <td className="px-4 py-3 text-xs">{inv.status}</td>
                  <td className="px-4 py-3 text-xs text-[var(--text-secondary)]">
                    {inv.due_date}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex items-center justify-between border-t border-[var(--border)] px-4 py-2.5 text-xs text-[var(--text-secondary)]">
            <span>
              Showing {invOffset + 1}–{invOffset + (invoicesQuery.data?.data.length ?? 0)} of{" "}
              {invoicesQuery.data?.total ?? 0}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={invOffset === 0}
                onClick={() => setInvOffset((o) => Math.max(0, o - PAGE_SIZE))}
                className="rounded border border-[var(--border)] px-2.5 py-1 disabled:opacity-40"
              >
                Prev
              </button>
              <button
                type="button"
                disabled={invOffset + PAGE_SIZE >= (invoicesQuery.data?.total ?? 0)}
                onClick={() => setInvOffset((o) => o + PAGE_SIZE)}
                className="rounded border border-[var(--border)] px-2.5 py-1 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {allocTarget && (
            <form
              onSubmit={(e) => allocatePayment.mutate(e)}
              className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-xs"
            >
              <span className="font-medium">
                Allocate Payment #{allocTarget.id} ({allocTarget.org_name} ·{" "}
                {formatMinor(allocTarget.unallocated_minor, allocTarget.currency)} available):
              </span>
              <input
                type="number"
                required
                placeholder="Invoice ID"
                value={allocInvId}
                onChange={(e) => setAllocInvId(e.target.value)}
                className="w-28 rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1"
              />
              <input
                type="number"
                step="0.01"
                required
                placeholder="Amount"
                value={allocMajor}
                onChange={(e) => setAllocMajor(e.target.value)}
                className="w-28 rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1"
              />
              <button
                type="submit"
                className="rounded bg-[var(--primary)] px-3 py-1 font-medium text-white"
              >
                Apply
              </button>
              <button
                type="button"
                onClick={() => setAllocTarget(null)}
                className="rounded border border-[var(--border)] px-2.5 py-1"
              >
                Cancel
              </button>
            </form>
          )}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[var(--border)] text-xs text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-3 font-medium">Organization</th>
                  <th className="px-4 py-3 font-medium">Amount</th>
                  <th className="px-4 py-3 font-medium">Unallocated</th>
                  <th className="px-4 py-3 font-medium">Method / Ref</th>
                  <th className="px-4 py-3 font-medium">Received</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {(paymentsQuery.data?.data ?? []).map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-3">{p.org_name}</td>
                    <td className="px-4 py-3 font-medium">
                      {formatMinor(p.amount_minor, p.currency)}
                    </td>
                    <td className="px-4 py-3">
                      {formatMinor(p.unallocated_minor, p.currency)}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {p.payment_method}
                      {p.external_reference ? ` · ${p.external_reference}` : ""}
                    </td>
                    <td className="px-4 py-3 text-xs text-[var(--text-secondary)]">
                      {formatShortDate(p.received_at)}
                    </td>
                    <td className="px-4 py-3 text-right text-xs space-x-2">
                      {p.unallocated_minor > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setAllocTarget(p);
                            setAllocMajor(String(p.unallocated_minor / 100));
                          }}
                          className="font-medium text-[var(--primary)] hover:underline"
                        >
                          Allocate
                        </button>
                      )}
                      {p.status !== "refunded" && (
                        <button
                          type="button"
                          onClick={() => {
                            setRefundTarget(p);
                            setRefundMajor(String(p.amount_minor / 100));
                          }}
                          className="font-medium text-red-600 hover:underline"
                        >
                          Refund
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex items-center justify-between border-t border-[var(--border)] px-4 py-2.5 text-xs text-[var(--text-secondary)]">
              <span>
                Showing {payOffset + 1}–{payOffset + (paymentsQuery.data?.data.length ?? 0)} of{" "}
                {paymentsQuery.data?.total ?? 0}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={payOffset === 0}
                  onClick={() => setPayOffset((o) => Math.max(0, o - PAGE_SIZE))}
                  className="rounded border border-[var(--border)] px-2.5 py-1 disabled:opacity-40"
                >
                  Prev
                </button>
                <button
                  type="button"
                  disabled={payOffset + PAGE_SIZE >= (paymentsQuery.data?.total ?? 0)}
                  onClick={() => setPayOffset((o) => o + PAGE_SIZE)}
                  className="rounded border border-[var(--border)] px-2.5 py-1 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === "webhooks" && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-[var(--border)] text-xs text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-3 font-medium">Provider / Event</th>
                <th className="px-4 py-3 font-medium">Event ID</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Error</th>
                <th className="px-4 py-3 font-medium">Received</th>
                <th className="px-4 py-3 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {(webhooksQuery.data?.data ?? []).length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-6 text-center text-xs text-[var(--text-secondary)]"
                  >
                    No billing webhook events recorded yet.
                  </td>
                </tr>
              ) : (
                (webhooksQuery.data?.data ?? []).map((wh) => (
                  <tr key={wh.id}>
                    <td className="px-4 py-3 text-xs">
                      <span className="font-medium uppercase">{wh.provider}</span> ·{" "}
                      <span className="font-mono">{wh.event_type}</span>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-[var(--text-secondary)]">
                      {wh.provider_event_id}
                    </td>
                    <td className="px-4 py-3 text-xs">{wh.status}</td>
                    <td className="px-4 py-3 text-xs text-red-600">
                      {wh.error_message ?? "—"}
                    </td>
                    <td className="px-4 py-3 text-xs text-[var(--text-secondary)]">
                      {formatShortDate(wh.received_at)}
                    </td>
                    <td className="px-4 py-3 text-right text-xs">
                      {wh.status === "failed" ? (
                        <button
                          type="button"
                          onClick={() => retryWebhook.mutate(wh.id)}
                          className="font-medium text-[var(--primary)] hover:underline"
                        >
                          Retry
                        </button>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmModal
        open={Boolean(refundTarget)}
        title={`Refund Payment #${refundTarget?.id ?? ""}`}
        description={`Issue a refund for ${refundTarget?.org_name ?? ""} (${refundTarget?.currency ?? ""}).`}
        confirmLabel="Issue Refund"
        requireReason
        busy={refundPayment.isPending}
        onClose={() => setRefundTarget(null)}
        onConfirm={(reason) => {
          if (!refundTarget) return;
          return refundPayment.mutateAsync({
            paymentId: refundTarget.id,
            amountMinor: Math.round((Number(refundMajor) || 0) * 100),
            reason,
          });
        }}
      >
        <div>
          <label className="block text-xs font-medium text-[var(--text-secondary)]">
            Refund Amount ({refundTarget?.currency})
          </label>
          <input
            type="number"
            step="0.01"
            value={refundMajor}
            onChange={(e) => setRefundMajor(e.target.value)}
            className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs"
          />
        </div>
      </ConfirmModal>
    </div>
  );
}
