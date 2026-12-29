import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { Button, Checkbox, CurrencyAmount, DateText, Dialog, FormField, InlineAlert, Input, StatusBadge } from "../../design-system";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { debitNotesApi } from "../../api/debit-notes";
import { useWriteKey } from "../../api/idempotency";
import { safeMessage } from "../../api/errors";
import { exponentForCurrency } from "../../domain/money";
import { effectiveCurrency, type AnyDocumentRow } from "./model";

function minor(raw: string, currency: string): number | null {
  if (raw.trim().length > 32 || !/^\d+(\.\d+)?$/.test(raw.trim())) return null;
  const [whole = "0", fraction = ""] = raw.trim().split(".");
  const exponent = exponentForCurrency(currency);
  if (fraction.length > exponent) return null;
  const value = BigInt(whole + fraction.padEnd(exponent, "0"));
  return value > 0n && value <= 10_000_000_000_000n ? Number(value) : null;
}
export function DebitNotesDialog({ invoice, canEdit, close }: { invoice: AnyDocumentRow; canEdit: boolean; close: () => void }) {
  const { store } = useAuth(); const { context, organization } = useWorkspace(); const navigate = useNavigate(); const cache = useQueryClient();
  const initialScope = useRef({ orgId: context.orgId, userId: context.userId, invoiceId: invoice.id });
  useEffect(() => { if (context.orgId !== initialScope.current.orgId || context.userId !== initialScope.current.userId || invoice.id !== initialScope.current.invoiceId) close(); }, [context.orgId, context.userId, invoice.id, close]);
  const currency = effectiveCurrency(invoice, organization.currency);
  const [description, setDescription] = useState(""); const [amount, setAmount] = useState(""); const [tax, setTax] = useState(String(invoice.tax_percent)); const [inclusive, setInclusive] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [uncertain, setUncertain] = useState(false); const inFlight = useRef(false);
  const [page, setPage] = useState(0);
  const write = useWriteKey(`debit-note:${context.userId}:${context.orgId}:${invoice.id}`);
  const list = useQuery({ queryKey: queryKey(context, "debit-notes", invoice.id, page), queryFn: ({ signal }) => debitNotesApi.list(store.api, context, invoice.id, page * 50, signal), retry: false });
  const canCreate = canEdit && !invoice.archived_at && ["approved", "overdue", "partially_paid", "paid", "paid_retention"].includes(invoice.status) && !invoice.debit_note_source_id;
  async function create(event: FormEvent) {
    event.preventDefault(); if (inFlight.current || !canCreate) return;
    const amountMinor = minor(amount, currency); const percent = Number(tax);
    if (!amountMinor || !/^\d+(\.\d{1,3})?$/.test(tax.trim()) || percent > 100 || !description.trim()) { setError("Enter a description, positive amount and tax percentage between 0 and 100."); return; }
    inFlight.current = true; setBusy(true); setError("");
    try {
      const result = await write.once(() => debitNotesApi.create(store.api, context, invoice.id, write.key(), { description: description.trim(), amount_minor: amountMinor, tax_percent: percent, prices_include_tax: inclusive }));
      if (!result || !store.isCurrent(context)) return;
      write.renew(); void cache.invalidateQueries({ queryKey: queryKey(context, "documents") }).catch(() => undefined); close(); navigate(`/org/${context.orgId}/invoices/${result.id}/edit`);
    } catch (err) { if (store.isCurrent(context)) { setError(safeMessage(err)); setUncertain(true); void list.refetch(); } }
    finally { inFlight.current = false; if (store.isCurrent(context)) setBusy(false); }
  }
  return <Dialog open title="Debit notes" description="A debit note is a separate additional charge linked to this invoice. Review its tax and issue it as a separate document." onOpenChange={(open) => { if (!open && !busy) close(); }}>
    <div className="space-y-4">
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
      {uncertain && <InlineAlert tone="warning">Check the list before starting another note. You can retry the same details safely. <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => { write.renew(); setUncertain(false); setError(""); }}>I checked; start another</Button></InlineAlert>}
      {canCreate && <form className="space-y-3 border border-border p-3" onSubmit={(event) => void create(event)}>
        <FormField label="Reason for additional charge" required><Input maxLength={1000} value={description} onChange={(event) => setDescription(event.target.value)} disabled={busy} /></FormField>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2"><FormField label={`Amount (${currency})`} required><Input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} disabled={busy} /></FormField><FormField label="Tax (%)" required><Input inputMode="decimal" value={tax} onChange={(event) => setTax(event.target.value)} disabled={busy} /></FormField></div>
        <Checkbox checked={inclusive} onCheckedChange={(value) => setInclusive(value === true)} label="Amount includes tax" disabled={busy} />
        <Button type="submit" pending={busy} disabled={busy}>Create debit note draft</Button>
      </form>}
      {list.isPending ? <p>Loading debit notes…</p> : list.isError ? <InlineAlert tone="error">{safeMessage(list.error)} <Button type="button" variant="secondary" size="sm" onClick={() => void list.refetch()}>Retry</Button></InlineAlert> : list.data.data.length === 0 ? <p>No debit notes for this invoice.</p> : <ul className="space-y-2">{list.data.data.map((note) => <li className="flex flex-wrap items-center justify-between gap-2 border border-border p-3" key={note.id}><div><Link className="underline" to={`/org/${context.orgId}/invoices/${note.id}`}>{note.reference || `Debit note ${note.id}`}</Link> <StatusBadge domain="invoice" value={note.status} />{note.archived_at && " · Archived"}<div className="text-sm text-muted-foreground"><CurrencyAmount currency={note.currency} minor={note.total_minor} />{note.issue_date && <> · <DateText value={note.issue_date} /></>}</div></div></li>)}</ul>}
      {list.data && <div className="flex gap-2"><Button type="button" variant="secondary" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button><Button type="button" variant="secondary" size="sm" disabled={!list.data.has_more} onClick={() => setPage(page + 1)}>Next</Button></div>}
    </div>
  </Dialog>;
}
