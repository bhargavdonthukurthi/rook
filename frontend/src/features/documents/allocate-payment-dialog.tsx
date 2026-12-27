import { useMemo, useRef, useState, type FormEvent } from "react";
import {
  Button,
  Combobox,
  DateText,
  Dialog,
  FormField,
  InlineAlert,
  Input,
  MoneyText,
  Select,
  StatusBadge,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { useClientSearch } from "../../api/record-search";
import { paymentsApi } from "../../api/documents";
import { useWriteKey } from "../../api/idempotency";
import { safeMessage } from "../../api/errors";
import { useDocuments, useInvalidateDocuments } from "./hooks";
import {
  calendarToday,
  effectiveCurrency,
  paymentMethods,
  savedMinor,
  type DocumentRow,
} from "./model";
import { decimalMoney, exponentForCurrency, toMinor } from "../../domain/money";

export function AllocatePaymentDialog({
  open,
  onOpenChange,
  defaultClientId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultClientId?: number;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const invalidate = useInvalidateDocuments();
  const write = useWriteKey(`invoice-allocation:${context.userId}:${context.orgId}`);
  const invoicesQuery = useDocuments("invoice", open);

  const [selectedClientId, setSelectedClientId] = useState<string>("");
  const [selectedCurrency, setSelectedCurrency] = useState<string>("");
  const inFlight = useRef(false);
  const clientId = defaultClientId ? String(defaultClientId) : selectedClientId;
  const clientsQuery = useClientSearch(open, Number(clientId) || undefined);
  const [totalAmount, setTotalAmount] = useState("");
  const [paymentDate, setPaymentDate] = useState(calendarToday());
  const [method, setMethod] = useState<string>(paymentMethods[0] ?? "Bank Transfer");
  const [notes, setNotes] = useState("");
  const [allocMap, setAllocMap] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const customerInvoices = useMemo<DocumentRow[]>(() => {
    const cid = Number(clientId);
    if (!Number.isFinite(cid) || cid <= 0) return [];
    return (invoicesQuery.data ?? [])
      .filter(
        (d) =>
          d.client_id === cid &&
          ["approved", "overdue", "partially_paid", "paid_retention"].includes(d.status) &&
          savedMinor(d.balance_due_minor, d.balance_due, effectiveCurrency(d, organization.currency)) > 0,
      )
      .sort((a, b) => (a.due_date || a.issue_date).localeCompare(b.due_date || b.issue_date));
  }, [clientId, invoicesQuery.data, organization.currency]);

  const currencies = [...new Set(customerInvoices.map((invoice) =>
    effectiveCurrency(invoice, organization.currency),
  ))];
  const currency = currencies.includes(selectedCurrency)
    ? selectedCurrency
    : currencies[0] ?? organization.currency;
  const openInvoices = useMemo(
    () => customerInvoices.filter(
      (invoice) => effectiveCurrency(invoice, organization.currency) === currency,
    ),
    [customerInvoices, currency, organization.currency],
  );
  const exp = exponentForCurrency(currency);

  const totalMinor = useMemo(() => {
    const n = Number(totalAmount);
    return Number.isFinite(n) && n > 0 ? toMinor(n, exp) : 0;
  }, [totalAmount, exp]);

  const allocatedMinor = useMemo(() => {
    let sum = 0;
    for (const inv of openInvoices) {
      const n = Number(allocMap[inv.id] ?? 0);
      if (Number.isFinite(n) && n > 0) sum += toMinor(n, exp);
    }
    return sum;
  }, [allocMap, openInvoices, exp]);

  function autoDistribute() {
    let remaining = totalMinor;
    const next: Record<number, string> = {};
    for (const inv of openInvoices) {
      if (remaining <= 0) break;
      const due = savedMinor(inv.balance_due_minor, inv.balance_due, currency);
      const take = Math.min(due, remaining);
      if (take > 0) {
        next[inv.id] = decimalMoney(take, exp);
        remaining -= take;
      }
    }
    setAllocMap(next);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    setError(null);
    const cid = Number(clientId);
    if (!Number.isFinite(cid) || cid <= 0) {
      setError("Select a client.");
      return;
    }
    if (totalMinor <= 0) {
      setError("Enter the total amount received.");
      return;
    }
    const allocations = openInvoices
      .map((inv) => ({
        invoice_id: inv.id,
        amount: Number(allocMap[inv.id] ?? 0),
      }))
      .filter((a) => Number.isFinite(a.amount) && a.amount > 0);
    if (allocations.length === 0) {
      setError("Allocate amounts to at least one invoice.");
      return;
    }
    if (allocatedMinor > totalMinor) {
      setError("Allocated total cannot exceed total payment received.");
      return;
    }
    if (allocatedMinor !== totalMinor) {
      setError("Allocate the entire payment. Reusable customer advances are not yet available.");
      return;
    }

    inFlight.current = true;
    setBusy(true);
    try {
      await paymentsApi.allocate(store.api, context, {
        client_id: cid,
        total_amount: Number(totalAmount),
        payment_date: paymentDate,
        method,
        notes: notes.trim(),
        allocations,
      }, write.key());
      write.renew();
      // A refresh failure after a committed payment must not appear as a failed write.
      void invalidate(context).catch(() => undefined);
      if (!store.isCurrent(context)) return;
      setAllocMap({});
      setTotalAmount("");
      setNotes("");
      onOpenChange(false);
    } catch (err) {
      setError(safeMessage(err));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!busy) onOpenChange(next); }}
      title="Allocate Payment Across Invoices"
      description="Split one customer payment across open invoices. Allocate the full amount. If the request fails, retry unchanged or check payment history before starting again."
    >
      <form className="space-y-4" onSubmit={(e) => void onSubmit(e)}>
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        {error && <InlineAlert tone="warning">Check payment history before starting another allocation. If this payment was already recorded, close this dialog. <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => { write.renew(); setError(null); }}>I checked history; start a new allocation</Button></InlineAlert>}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField label="Client" required>
            <Combobox
              aria-label="Client"
              value={clientId || null}
              onValueChange={(value) => { setSelectedClientId(value ?? ""); setSelectedCurrency(""); setAllocMap({}); }}
              options={clientsQuery.data.map((client) => ({ value: String(client.id), label: client.name }))}
              onQueryChange={clientsQuery.setQuery}
              filterOptions={false}
              loading={clientsQuery.isFetching}
              emptyText={clientsQuery.isError ? "Clients could not be loaded." : "No matching clients"}
              placeholder="Search clients"
              disabled={busy || Boolean(defaultClientId)}
            />
          </FormField>
          {currencies.length > 1 && (
            <FormField label="Currency">
              <Select value={currency} onChange={(e) => { setSelectedCurrency(e.target.value); setAllocMap({}); setTotalAmount(""); }} disabled={busy}>
                {currencies.map((value) => <option key={value} value={value}>{value}</option>)}
              </Select>
            </FormField>
          )}
          <FormField label={`Total received (${currency})`} required>
            <Input
              inputMode="decimal"
              value={totalAmount}
              onChange={(e) => setTotalAmount(e.target.value)}
              placeholder="0.00"
              disabled={busy}
            />
          </FormField>
          <FormField label="Payment date" required>
            <Input
              type="date"
              value={paymentDate}
              onChange={(e) => setPaymentDate(e.target.value)}
              disabled={busy}
            />
          </FormField>
          <FormField label="Payment method">
            <Select value={method} onChange={(e) => setMethod(e.target.value)} disabled={busy}>
              {paymentMethods.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </Select>
          </FormField>
        </div>

        <FormField label="Reference / notes">
          <Input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Bank transfer reference..."
            disabled={busy}
          />
        </FormField>

        <div className="space-y-2 border-t border-border pt-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">Open Invoices</p>
            {openInvoices.length > 0 && totalMinor > 0 && (
              <Button type="button" variant="secondary" size="sm" onClick={autoDistribute} disabled={busy}>
                Auto-allocate oldest first
              </Button>
            )}
          </div>
          {openInvoices.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {clientId ? "No open invoices found for this client." : "Select a client to view open invoices."}
            </p>
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {openInvoices.map((inv) => {
                const due = savedMinor(inv.balance_due_minor, inv.balance_due, currency);
                return (
                  <div
                    key={inv.id}
                    className="flex flex-wrap items-center justify-between gap-3 border border-border p-2.5 text-sm"
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-medium">{inv.reference}</span>
                        <StatusBadge domain="invoice" value={inv.status} />
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Due {inv.due_date ? <DateText value={inv.due_date} /> : "—"} · Balance:{" "}
                        <MoneyText minor={due} currency={currency} />
                      </p>
                    </div>
                    <div className="w-32">
                      <Input
                        aria-label={`Allocate to ${inv.reference}`}
                        inputMode="decimal"
                        value={allocMap[inv.id] ?? ""}
                        onChange={(e) =>
                          setAllocMap((prev) => ({ ...prev, [inv.id]: e.target.value }))
                        }
                        placeholder={decimalMoney(due, exp)}
                        disabled={busy}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-3 text-sm">
          <div className="flex gap-4">
            <span>
              Allocated: <MoneyText minor={allocatedMinor} currency={currency} />
            </span>
            <span className="text-muted-foreground">
              Unapplied:{" "}
              <MoneyText minor={Math.max(0, totalMinor - allocatedMinor)} currency={currency} />
            </span>
          </div>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button type="submit" pending={busy}>
              Save Allocation
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
