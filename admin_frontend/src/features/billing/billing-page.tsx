import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { adminFetch } from "../../api/admin-client";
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

export default function BillingPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"invoices" | "payments">("invoices");
  const [orgId, setOrgId] = useState("1");
  const [currency, setCurrency] = useState("INR");
  const [amountMajor, setAmountMajor] = useState("3999");
  const [method, setMethod] = useState("bank_transfer");
  const [extRef, setExtRef] = useState("");
  const [invoiceIdToAlloc, setInvoiceIdToAlloc] = useState("");
  const [showForm, setShowForm] = useState(false);

  const invoicesQuery = useQuery({
    queryKey: ["admin", "billing", "invoices"],
    queryFn: () => adminFetch<{ data: InvoiceRow[] }>("/billing/invoices?limit=50"),
  });

  const paymentsQuery = useQuery({
    queryKey: ["admin", "billing", "payments"],
    queryFn: () => adminFetch<{ data: PaymentRow[] }>("/billing/payments?limit=50"),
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
        <button
          type="button"
          onClick={() => setShowForm((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3 py-2 text-sm font-medium text-white"
        >
          <Plus className="h-4 w-4" />
          {tab === "invoices" ? "New Invoice" : "Record Payment"}
        </button>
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
      </div>

      {showForm && (
        <form
          onSubmit={(e) =>
            tab === "invoices"
              ? createInvoice.mutate(e)
              : recordPayment.mutate(e)
          }
          className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:grid-cols-6"
        >
          <input
            type="number"
            placeholder="Org ID"
            value={orgId}
            onChange={(e) => setOrgId(e.target.value)}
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
        </div>
      ) : (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-[var(--border)] text-xs text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-3 font-medium">Organization</th>
                <th className="px-4 py-3 font-medium">Amount</th>
                <th className="px-4 py-3 font-medium">Unallocated</th>
                <th className="px-4 py-3 font-medium">Method / Ref</th>
                <th className="px-4 py-3 font-medium">Received</th>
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
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
