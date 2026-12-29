import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button, Combobox, ConfirmDialog, CurrencyAmount, DateText, Dialog, FormField, InlineAlert, Input, Select, Textarea } from "../../design-system";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { canEditNonRetail, canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { useClientSearch } from "../../api/record-search";
import { customerCreditsApi, type CustomerCredit } from "../../api/customer-credits";
import { useWriteKey } from "../../api/idempotency";
import { safeMessage } from "../../api/errors";
import { exponentForCurrency, normalizeCurrency } from "../../domain/money";
import { orgCalendarDate } from "../../domain/dates";
import { effectiveCurrency, paymentMethods } from "./model";
import { useAllocationInvoices, useInvalidateDocuments } from "./hooks";

function amountMinor(raw: string, currency: string): number | null {
  const value = raw.trim();
  if (value.length > 32 || !/^\d+(\.\d+)?$/.test(value)) return null;
  const [whole = "0", fraction = ""] = value.split(".");
  const exponent = exponentForCurrency(currency);
  if (fraction.length > exponent) return null;
  const n = BigInt(whole + fraction.padEnd(exponent, "0"));
  return n > 0n && n <= 10_000_000_000_000n ? Number(n) : null;
}

export function CustomerCreditsDialog({ close, defaultClientId }: { close: () => void; defaultClientId?: number }) {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const initialScope = useRef({ orgId: context.orgId, userId: context.userId, defaultClientId });
  useEffect(() => { if (context.orgId !== initialScope.current.orgId || context.userId !== initialScope.current.userId || defaultClientId !== initialScope.current.defaultClientId) close(); }, [context.orgId, context.userId, defaultClientId, close]);
  const cache = useQueryClient();
  const [client, setClient] = useState(defaultClientId ? String(defaultClientId) : "");
  const [page, setPage] = useState(0);
  const clients = useClientSearch(true, Number(client) || undefined);
  const [currency, setCurrency] = useState(organization.currency);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(orgCalendarDate(organization.timezone).date);
  const [method, setMethod] = useState(paymentMethods[0] ?? "Bank Transfer");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [reverse, setReverse] = useState<CustomerCredit | null>(null);
  const submitting = useRef(false);
  const write = useWriteKey(`customer-credit-receipt:${context.userId}:${context.orgId}:${client}`);
  const listKey = queryKey(context, "customer-credits", Number(client));
  const credits = useQuery({ queryKey: queryKey(context, "customer-credits", Number(client), page), queryFn: ({ signal }) => customerCreditsApi.list(store.api, context, Number(client), page * 50, signal), enabled: Number(client) > 0, retry: false });
  const refresh = () => { void Promise.all([cache.invalidateQueries({ queryKey: listKey }), cache.invalidateQueries({ queryKey: queryKey(context, "customer-credit-summary") }), cache.invalidateQueries({ queryKey: queryKey(context, "customer-credit-cash-entries") }), cache.invalidateQueries({ queryKey: queryKey(context, "payments") }), cache.invalidateQueries({ queryKey: queryKey(context, "dashboard") })]).catch(() => undefined); };
  async function exportHistory() {
    if (!client || busy) return;
    setBusy(true); setError("");
    try {
      const blob = await customerCreditsApi.export(store.api, context, Number(client));
      if (!store.isCurrent(context)) return;
      const url = URL.createObjectURL(blob); const link = document.createElement("a");
      link.href = url; link.download = "customer-advances.csv"; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) { if (store.isCurrent(context)) setError(safeMessage(err)); }
    finally { if (store.isCurrent(context)) setBusy(false); }
  }
  async function create(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || !Number(client)) return;
    const cur = normalizeCurrency(currency);
    const minor = cur ? amountMinor(amount, cur) : null;
    if (!cur || !minor) { setError("Enter a valid currency and amount using the currency's decimal places."); return; }
    submitting.current = true; setBusy(true); setError("");
    try {
      const result = await write.once(() => customerCreditsApi.create(store.api, context, write.key(), { client_id: Number(client), currency: cur, amount_minor: minor, received_date: date, method, notes }));
      if (!result || !store.isCurrent(context)) return;
      write.renew(); setUncertain(false); setAmount(""); setNotes(""); setPage(0); refresh();
    } catch (err) { if (store.isCurrent(context)) { setError(safeMessage(err)); setUncertain(true); refresh(); } }
    finally { submitting.current = false; if (store.isCurrent(context)) setBusy(false); }
  }
  return <>
    <Dialog open title="Customer credit and advances" description="Record a new receipt, or use credit from an issued credit note, against invoices for the same customer and currency. Applications are not additional cash receipts." onOpenChange={(open) => { if (!open && !busy) close(); }}>
      <div className="space-y-4">
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        {uncertain && <InlineAlert tone="warning">Check the advance list before starting another receipt. You can retry the same details safely. <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => { write.renew(); setUncertain(false); setError(""); }}>I checked; start another receipt</Button></InlineAlert>}
        <FormField label="Customer" required><Combobox aria-label="Customer" value={client || null} onValueChange={(value) => { setClient(value ?? ""); setPage(0); setSelected(null); setError(""); setUncertain(false); }} options={clients.data.map((item) => ({ value: String(item.id), label: item.name }))} onQueryChange={clients.setQuery} filterOptions={false} loading={clients.isPending || clients.isFetching} emptyText={clients.isError ? "Customers could not be loaded." : "No matching customers"} placeholder="Search customers" disabled={busy} /></FormField>
        {clients.isError && <InlineAlert tone="error">Could not load customers. <Button type="button" variant="secondary" size="sm" onClick={() => void clients.refetch()}>Retry</Button></InlineAlert>}
        {client && <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void exportHistory()}>Export advance history</Button>}
        {client && canEditNonRetail(role) && <form className="space-y-3 border border-border p-3" onSubmit={(event) => void create(event)}>
          <h3 className="font-semibold">Record an advance received</h3>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <FormField label="Currency" required><Input value={currency} maxLength={3} onChange={(event) => setCurrency(event.target.value.toUpperCase())} disabled={busy} /></FormField>
            <FormField label="Amount received" required><Input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} disabled={busy} /></FormField>
            <FormField label="Received date" required><Input type="date" value={date} onChange={(event) => setDate(event.target.value)} disabled={busy} /></FormField>
            <FormField label="Method" required><Select value={method} onChange={(event) => setMethod(event.target.value)} disabled={busy}>{paymentMethods.map((item) => <option key={item}>{item}</option>)}</Select></FormField>
          </div>
          <FormField label="Notes"><Textarea rows={2} maxLength={2000} value={notes} onChange={(event) => setNotes(event.target.value)} disabled={busy} /></FormField>
          <Button type="submit" pending={busy} disabled={busy}>Record advance</Button>
        </form>}
        {client && (credits.isPending ? <p>Loading customer credit…</p> : credits.isError ? <InlineAlert tone="error">{safeMessage(credits.error)} <Button type="button" variant="secondary" size="sm" onClick={() => void credits.refetch()}>Retry</Button></InlineAlert> : credits.data.data.length === 0 ? <p>No customer credit for this customer.</p> : <ul className="space-y-2">{credits.data.data.map((row) => <li className="flex flex-wrap items-center justify-between gap-3 border border-border p-3" key={row.id}><div><strong><CurrencyAmount currency={row.currency} minor={row.amount_minor} /></strong> · {row.source_kind === "credit_note" ? "Credit note" : row.source_kind === "legacy" ? "Transferred legacy payment" : "Advance received"} <DateText value={row.received_date} /> · {row.method}{row.source_document_id && <> · <Link className="underline" to={`/org/${context.orgId}/credit-notes/${row.source_document_id}`}>View credit note</Link></>}<div className="text-sm text-muted-foreground">{row.reversed_at ? "Reversed" : <>Available <CurrencyAmount currency={row.currency} minor={row.available_minor} /></>}</div></div><div className="flex flex-wrap gap-2"><Button type="button" variant="secondary" size="sm" onClick={() => setSelected(row.id)}>Use or refund</Button>{canManage(role) && row.source_kind !== "credit_note" && !row.reversed_at && row.available_minor === row.amount_minor && <Button type="button" variant="ghost" size="sm" onClick={() => setReverse(row)}>{row.source_kind === "legacy" ? "Reverse transfer" : "Reverse receipt"}</Button>}</div></li>)}</ul>)}
        {credits.data && <div className="flex gap-2"><Button type="button" variant="secondary" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button><Button type="button" variant="secondary" size="sm" disabled={!credits.data.has_more} onClick={() => setPage(page + 1)}>Next</Button></div>}
      </div>
    </Dialog>
    {selected && credits.data?.data.find((row) => row.id === selected) && <CreditApplicationsDialog receipt={credits.data.data.find((row) => row.id === selected)!} close={() => { setSelected(null); refresh(); }} />}
    {reverse && <ConfirmDialog open title={reverse.source_kind === "legacy" ? "Reverse the transfer?" : "Reverse advance receipt?"} description={reverse.source_kind === "legacy" ? "The credit becomes unavailable and the original payment returns to unapplied status. No money is transferred." : "Use this only to correct an incorrectly recorded receipt. This does not send a refund. The receipt remains in history."} confirmLabel={reverse.source_kind === "legacy" ? "Reverse transfer" : "Reverse receipt"} destructive onOpenChange={(open) => { if (!open) setReverse(null); }} onConfirm={async () => { await customerCreditsApi.reverseReceipt(store.api, context, reverse.id); setReverse(null); refresh(); }} />}
  </>;
}

function CreditApplicationsDialog({ receipt, close }: { receipt: CustomerCredit; close: () => void }) {
  const { store } = useAuth(); const { context, organization, role } = useWorkspace();
  const cache = useQueryClient(); const invalidate = useInvalidateDocuments();
  const [invoice, setInvoice] = useState(""); const [search, setSearch] = useState(""); const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [uncertain, setUncertain] = useState(false); const [reverseId, setReverseId] = useState<number | null>(null); const sending = useRef(false);
  const [page, setPage] = useState(0);
  const write = useWriteKey(`customer-credit-application:${context.userId}:${context.orgId}:${receipt.id}`);
  const historyKey = queryKey(context, "customer-credit-applications", receipt.id);
  const history = useQuery({ queryKey: queryKey(context, "customer-credit-applications", receipt.id, page), queryFn: ({ signal }) => customerCreditsApi.applications(store.api, context, receipt.id, page * 50, signal), retry: false });
  const invoices = useAllocationInvoices(receipt.client_id, search, !receipt.reversed_at);
  const rows = invoices.termPending ? [] : (invoices.data?.pages.flatMap((page) => page.data) ?? []).filter((row) => effectiveCurrency(row, organization.currency) === receipt.currency);
  const refresh = () => { void Promise.all([cache.invalidateQueries({ queryKey: historyKey }), cache.invalidateQueries({ queryKey: queryKey(context, "customer-credits", receipt.client_id) }), cache.invalidateQueries({ queryKey: queryKey(context, "invoice-credit-applications") }), invalidate(context)]).catch(() => undefined); };
  async function apply(event: FormEvent) {
    event.preventDefault(); if (sending.current) return;
    const minor = amountMinor(amount, receipt.currency);
    if (!minor || !Number(invoice)) { setError("Choose an invoice and enter a valid amount."); return; }
    sending.current = true; setBusy(true); setError("");
    try {
      const result = await write.once(() => customerCreditsApi.apply(store.api, context, receipt.id, write.key(), { invoice_id: Number(invoice), amount_minor: minor }));
      if (!result || !store.isCurrent(context)) return;
      write.renew(); setUncertain(false); setAmount(""); setInvoice(""); refresh(); close();
    } catch (err) { if (store.isCurrent(context)) { setError(safeMessage(err)); setUncertain(true); refresh(); } }
    finally { sending.current = false; if (store.isCurrent(context)) setBusy(false); }
  }
  return <>
    <Dialog open title="Customer credit" description="Apply available credit to an issued invoice in the same currency, or record a refund." onOpenChange={(open) => { if (!open && !busy) close(); }}>
      <div className="space-y-4">{error && <InlineAlert tone="error">{error}</InlineAlert>}
        {uncertain && <InlineAlert tone="warning">Check application history before starting a new application. Retry unchanged safely. <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => { write.renew(); setUncertain(false); setError(""); }}>I checked; start another</Button></InlineAlert>}
        <p>Available: <CurrencyAmount currency={receipt.currency} minor={receipt.available_minor} /></p>
        {canEditNonRetail(role) && !receipt.reversed_at && receipt.available_minor > 0 && <form className="space-y-3" onSubmit={(event) => void apply(event)}>
          <FormField label="Invoice" required><Combobox aria-label="Invoice" value={invoice || null} onValueChange={(value) => setInvoice(value ?? "")} options={rows.map((row) => ({ value: String(row.id), label: row.reference || `Invoice ${row.id}` }))} onQueryChange={setSearch} filterOptions={false} loading={invoices.isPending || invoices.isFetching} emptyText={invoices.isError ? "Invoices could not be loaded." : "No matching invoices"} placeholder="Search outstanding invoices" disabled={busy} /></FormField>
          {invoices.isError && <Button type="button" variant="secondary" size="sm" onClick={() => void invoices.refetch()}>Retry invoices</Button>}
          {invoices.hasNextPage && <Button type="button" variant="secondary" size="sm" disabled={invoices.isFetchingNextPage} onClick={() => void invoices.fetchNextPage()}>Load more invoices</Button>}
          <FormField label={`Amount (${receipt.currency})`} required><Input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} disabled={busy} /></FormField>
          <Button type="submit" pending={busy} disabled={busy}>Apply credit</Button>
        </form>}
        <h3 className="font-semibold">Application history</h3>
        {history.isPending ? <p>Loading history…</p> : history.isError ? <InlineAlert tone="error">{safeMessage(history.error)} <Button type="button" variant="secondary" size="sm" onClick={() => void history.refetch()}>Retry</Button></InlineAlert> : history.data.data.length === 0 ? <p>No applications yet.</p> : <ul className="space-y-2">{history.data.data.map((row) => <li className="flex flex-wrap items-center justify-between gap-2 border border-border p-3" key={row.id}><div><Link className="underline" to={`/org/${context.orgId}/invoices/${row.invoice_id}`}>{row.reference || `Invoice ${row.invoice_id}`}</Link> · <CurrencyAmount currency={receipt.currency} minor={row.amount_minor} /> · <DateText value={row.created_at} />{row.reversed_at && " · Reversed"}</div>{canManage(role) && !row.reversed_at && <Button type="button" variant="ghost" size="sm" onClick={() => setReverseId(row.id)}>Reverse application</Button>}</li>)}</ul>}
        {history.data && <div className="flex gap-2"><Button type="button" variant="secondary" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button><Button type="button" variant="secondary" size="sm" disabled={!history.data.has_more} onClick={() => setPage(page + 1)}>Next</Button></div>}
        <CreditRefunds receipt={receipt} onChanged={() => { refresh(); close(); }} />
      </div>
    </Dialog>
    {reverseId && <ConfirmDialog open title="Reverse this application?" description="The amount returns to the available advance and the invoice balance will increase. This does not refund money." confirmLabel="Reverse application" destructive onOpenChange={(open) => { if (!open) setReverseId(null); }} onConfirm={async () => { await customerCreditsApi.reverseApplication(store.api, context, receipt.id, reverseId); setReverseId(null); refresh(); close(); }} />}
  </>;
}

function CreditRefunds({ receipt, onChanged }: { receipt: CustomerCredit; onChanged: () => void }) {
  const { store } = useAuth(); const { context, organization, role } = useWorkspace(); const cache = useQueryClient();
  const [page, setPage] = useState(0); const [amount, setAmount] = useState(""); const [date, setDate] = useState(orgCalendarDate(organization.timezone).date);
  const [method, setMethod] = useState(paymentMethods[0] ?? "Bank Transfer"); const [notes, setNotes] = useState(""); const [confirm, setConfirm] = useState(false); const [reverseId, setReverseId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [uncertain, setUncertain] = useState(false); const inFlight = useRef(false);
  const write = useWriteKey(`customer-credit-refund:${context.userId}:${context.orgId}:${receipt.id}`);
  const history = useQuery({ queryKey: queryKey(context, "customer-credit-refunds", receipt.id, page), queryFn: ({ signal }) => customerCreditsApi.refunds(store.api, context, receipt.id, page * 50, signal), retry: false });
  const refresh = () => { void Promise.all([cache.invalidateQueries({ queryKey: queryKey(context, "customer-credit-refunds", receipt.id) }), cache.invalidateQueries({ queryKey: queryKey(context, "customer-credit-summary") }), cache.invalidateQueries({ queryKey: queryKey(context, "customer-credit-cash-entries") }), cache.invalidateQueries({ queryKey: queryKey(context, "dashboard") })]).catch(() => undefined); };
  async function record() {
    if (inFlight.current) return;
    const value = amountMinor(amount, receipt.currency);
    if (!value || value > receipt.available_minor) throw new Error("Enter a valid refund amount within the available credit.");
    inFlight.current = true; setBusy(true); setError("");
    try {
      const result = await write.once(() => customerCreditsApi.refund(store.api, context, receipt.id, write.key(), { amount_minor: value, refund_date: date, method, notes }));
      if (!result || !store.isCurrent(context)) return;
      write.renew(); setConfirm(false); setUncertain(false); refresh(); onChanged();
    } catch (err) { if (store.isCurrent(context)) { setError(safeMessage(err)); setUncertain(true); refresh(); } throw new Error(safeMessage(err)); }
    finally { inFlight.current = false; if (store.isCurrent(context)) setBusy(false); }
  }
  return <section className="space-y-3 border-t border-border pt-4">
    <h3 className="font-semibold">Refunds</h3>
    <p className="text-sm text-muted-foreground">Record a refund already sent outside Rook. Recording it does not transfer money.</p>
    {error && <InlineAlert tone="error">{error}</InlineAlert>}
    {uncertain && <InlineAlert tone="warning">Check refund history before starting another refund. You can retry unchanged safely. <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => { write.renew(); setUncertain(false); setError(""); }}>I checked; start another</Button></InlineAlert>}
    {canManage(role) && !receipt.reversed_at && receipt.available_minor > 0 && <div className="space-y-3">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2"><FormField label={`Refund amount (${receipt.currency})`}><Input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} disabled={busy} /></FormField><FormField label="Refund date"><Input type="date" value={date} onChange={(event) => setDate(event.target.value)} disabled={busy} /></FormField><FormField label="Method"><Select value={method} onChange={(event) => setMethod(event.target.value)} disabled={busy}>{paymentMethods.map((item) => <option key={item}>{item}</option>)}</Select></FormField><FormField label="Notes"><Input maxLength={2000} value={notes} onChange={(event) => setNotes(event.target.value)} disabled={busy} /></FormField></div>
      <Button type="button" variant="secondary" disabled={busy || !amountMinor(amount, receipt.currency)} onClick={() => setConfirm(true)}>Record refund</Button>
    </div>}
    {history.isPending ? <p>Loading refunds…</p> : history.isError ? <InlineAlert tone="error">{safeMessage(history.error)} <Button type="button" variant="secondary" size="sm" onClick={() => void history.refetch()}>Retry</Button></InlineAlert> : history.data.data.length === 0 ? <p>No refunds recorded.</p> : <ul className="space-y-2">{history.data.data.map((row) => <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 border border-border p-3"><span><CurrencyAmount currency={receipt.currency} minor={row.amount_minor} /> · <DateText value={row.refund_date} /> · {row.method}{row.reversed_at && " · Reversed"}</span>{canManage(role) && !row.reversed_at && <Button type="button" variant="ghost" size="sm" onClick={() => setReverseId(row.id)}>Reverse record</Button>}</li>)}</ul>}
    {history.data && <div className="flex gap-2"><Button type="button" variant="secondary" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button><Button type="button" variant="secondary" size="sm" disabled={!history.data.has_more} onClick={() => setPage(page + 1)}>Next</Button></div>}
    {confirm && <ConfirmDialog open title="Record this refund?" description="Confirm this money was already sent to the customer. Rook records the refund but does not transfer money." confirmLabel="Record refund" destructive onOpenChange={(open) => { if (!open && !busy) setConfirm(false); }} onConfirm={record} />}
    {reverseId && <ConfirmDialog open title="Reverse the refund record?" description="Use this only to correct an incorrect record. Credit will become available again; no money will be transferred." confirmLabel="Reverse record" destructive onOpenChange={(open) => { if (!open) setReverseId(null); }} onConfirm={async () => { await customerCreditsApi.reverseRefund(store.api, context, receipt.id, reverseId); setReverseId(null); refresh(); onChanged(); }} />}
  </section>;
}
