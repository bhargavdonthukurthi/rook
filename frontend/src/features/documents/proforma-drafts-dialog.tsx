import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Badge, Button, Checkbox, ConfirmDialog, CurrencyAmount, DateText, Dialog, FormField, InlineAlert, Input, Textarea } from "../../design-system";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { safeMessage } from "../../api/errors";
import { useWriteKey } from "../../api/idempotency";
import { proformasApi, type ProformaDraft } from "../../api/proformas";
import { organizationsApi } from "../../api/organizations";
import { createProformaIssuePdf, createProformaPreviewPdf } from "./pdf";
import { preIssue, toDraft, type AnyDocumentRow } from "./model";

export function ProformaDraftsDialog({ invoice, canEdit, canManage, close, onPreview }: {
  invoice: AnyDocumentRow;
  canEdit: boolean;
  canManage: boolean;
  close: () => void;
  onPreview: (blob: Blob, reference: string, issued: boolean) => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const cache = useQueryClient();
  const [archived, setArchived] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [confirm, setConfirm] = useState<{ row: ProformaDraft; action: "archive" | "restore" | "delete" | "issue" | "convert" } | null>(null);
  const [shareFile, setShareFile] = useState<File | null>(null);
  const [emailRow, setEmailRow] = useState<{ row: ProformaDraft; email: string } | null>(null);
  useEffect(() => { setShareFile(null); }, [context.orgId, context.userId]);
  const write = useWriteKey(`proforma-draft:${context.userId}:${context.orgId}:${invoice.id}`);
  const listKey = queryKey(context, "proforma-drafts", invoice.id, archived);
  const list = useQuery({ queryKey: listKey, queryFn: ({ signal }) => proformasApi.list(store.api, context, invoice.id, archived, signal), retry: false });
  const canCreate = canEdit && invoice.kind === "invoice" && !invoice.debit_note_source_id && !invoice.archived_at && preIssue(invoice.status);
  const refresh = () => { void cache.invalidateQueries({ queryKey: queryKey(context, "proforma-drafts") }).catch(() => undefined); };

  async function create() {
    if (inFlight.current || !canCreate) return;
    inFlight.current = true;
    setBusy(true); setError("");
    try {
      const result = await write.once(() => proformasApi.create(store.api, context, invoice.id, invoice.content_revision, write.key()));
      if (!result || !store.isCurrent(context)) return;
      write.renew(); setUncertain(false); setArchived(false); refresh();
    } catch (err) {
      if (store.isCurrent(context)) { setError(safeMessage(err)); setUncertain(true); }
    } finally { inFlight.current = false; if (store.isCurrent(context)) setBusy(false); }
  }
  async function preview(row: ProformaDraft) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError("");
    try {
      const saved = await proformasApi.get(store.api, context, row.id);
      if (saved.source_invoice_id !== invoice.id && saved.converted_invoice_id !== invoice.id) throw new Error("This proforma belongs to a different invoice.");
      const blob = saved.issued_at
        ? await proformasApi.pdf(store.api, context, saved.id)
        : await createProformaPreviewPdf(organization, toDraft(saved.snapshot_json, organization.currency), context, (captured) => store.isCurrent(captured), undefined, saved.snapshot_json);
      if (store.isCurrent(context)) onPreview(blob, saved.reference, Boolean(saved.issued_at));
    } catch (err) { if (store.isCurrent(context)) setError(safeMessage(err)); }
    finally { inFlight.current = false; if (store.isCurrent(context)) setBusy(false); }
  }
  async function prepareShare(row: ProformaDraft) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError(""); setShareFile(null);
    try {
      const pdf = await proformasApi.pdf(store.api, context, row.id);
      if (!store.isCurrent(context)) return;
      const filename = `${row.reference.replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf`;
      setShareFile(new File([pdf], filename, { type: "application/pdf" }));
    } catch (err) { if (store.isCurrent(context)) setError(safeMessage(err)); }
    finally { inFlight.current = false; if (store.isCurrent(context)) setBusy(false); }
  }
  async function openEmail(row: ProformaDraft) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError("");
    try {
      const saved = await proformasApi.get(store.api, context, row.id);
      if (store.isCurrent(context)) setEmailRow({ row, email: saved.snapshot_json.client_email ?? "" });
    } catch (err) { if (store.isCurrent(context)) setError(safeMessage(err)); }
    finally { inFlight.current = false; if (store.isCurrent(context)) setBusy(false); }
  }
  function downloadPrepared() {
    if (!shareFile) return;
    const url = URL.createObjectURL(shareFile);
    const link = document.createElement("a");
    link.href = url; link.download = shareFile.name; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function sharePrepared() {
    if (!shareFile || !navigator.share) return;
    try { await navigator.share({ files: [shareFile], title: shareFile.name }); }
    catch (err) { if (!(err instanceof DOMException && err.name === "AbortError")) setError(safeMessage(err)); }
  }
  async function confirmAction() {
    if (!confirm || inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError("");
    try {
      if (confirm.action === "issue") {
        const current = await proformasApi.get(store.api, context, confirm.row.id);
        if (!current.issued_at) {
          const latestOrganization = await organizationsApi.get(store.api, context);
          if (!store.isCurrent(context)) return;
          const pdf = await createProformaIssuePdf(latestOrganization, toDraft(current.snapshot_json, latestOrganization.currency), context, (captured) => store.isCurrent(captured), undefined, current.snapshot_json);
          await proformasApi.issue(store.api, context, current.id, current.reference, pdf);
        }
      } else if (confirm.action === "convert") {
        await proformasApi.convert(store.api, context, confirm.row.id);
        void cache.invalidateQueries({ queryKey: queryKey(context, "documents") }).catch(() => undefined);
      }
      else if (confirm.action === "delete") await proformasApi.remove(store.api, context, confirm.row.id);
      else await proformasApi.archive(store.api, context, confirm.row.id, confirm.action === "archive");
      if (!store.isCurrent(context)) return;
      setConfirm(null); refresh();
    } catch (err) {
      if (store.isCurrent(context)) {
        setError(confirm.action === "issue" ? `${safeMessage(err)} Check the proforma status before retrying.` : safeMessage(err));
        refresh();
      }
    }
    finally { inFlight.current = false; if (store.isCurrent(context)) setBusy(false); }
  }

  return <>
    <Dialog open title="Proformas" description="Proformas do not issue an invoice or create a receivable. Issuing a proforma freezes its PDF with the current organization branding." onOpenChange={(open) => { if (!open && !busy) close(); }}>
      <div className="space-y-4">
        {error && <InlineAlert tone="error">{error} <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => { void cache.invalidateQueries({ queryKey: queryKey(context, "document", invoice.id) }); }}>Reload invoice</Button></InlineAlert>}
        {uncertain && <InlineAlert tone="warning">If the result is uncertain, retry unchanged or check the list before starting another draft. <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => { write.renew(); setUncertain(false); setError(""); }}>I checked; start a new draft</Button></InlineAlert>}
        <div className="flex flex-wrap gap-2">
          {canCreate && <Button type="button" pending={busy} onClick={() => void create()}>Save current invoice as proforma draft</Button>}
          <Button type="button" variant="secondary" disabled={busy} onClick={() => setArchived(!archived)}>{archived ? "Show active" : "Show archived"}</Button>
        </div>
        <p className="text-sm text-muted-foreground">To change a saved draft, edit the invoice and save a new proforma snapshot. An issued proforma can be converted to an invoice draft.</p>
        {shareFile && <div className="flex flex-wrap items-center gap-2 border border-border p-3"><span className="text-sm">Ready: {shareFile.name}</span><Button type="button" variant="secondary" size="sm" onClick={downloadPrepared}>Download PDF</Button>{typeof navigator.canShare === "function" && navigator.canShare({ files: [shareFile] }) && <Button type="button" variant="secondary" size="sm" onClick={() => void sharePrepared()}>Share PDF</Button>}<Button type="button" variant="ghost" size="sm" onClick={() => setShareFile(null)}>Close</Button><span className="text-sm text-muted-foreground">Share using an app on your device, or download and attach the PDF yourself.</span></div>}
        {list.isPending ? <p>Loading proformas…</p> : list.isError ? <InlineAlert tone="error">{safeMessage(list.error)} <Button type="button" variant="secondary" size="sm" onClick={() => void list.refetch()}>Retry</Button></InlineAlert> : list.data.data.length === 0 ? <p>No {archived ? "archived " : ""}proformas.</p> : <ul className="space-y-2">
          {list.data.data.map((row) => <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 border border-border p-3">
            <div><strong>{row.reference}</strong> <Badge tone={row.issued_at ? "success" : "neutral"}>{row.issued_at ? "Issued" : "Draft"}</Badge><div className="text-sm text-muted-foreground">Created <DateText value={row.created_at} />{row.issued_at && <> · Issued <DateText value={row.issued_at} /></>} · <CurrencyAmount minor={row.total_minor} currency={row.currency} /></div>{row.email_status && <div className="text-sm text-muted-foreground">Email: {row.email_status === "sent" ? "accepted by provider" : row.email_status === "pending" ? "in progress or interrupted" : "needs review"}{row.email_attempted_at && <> · <DateText value={row.email_attempted_at} /></>}</div>}</div>
            <div className="flex flex-wrap gap-2"><Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void preview(row)}>{row.issued_at ? "View issued PDF" : "Preview PDF"}</Button>
              {canManage && !archived && !row.issued_at && <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setConfirm({ row, action: "issue" })}>Issue</Button>}
              {row.issued_at && <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void prepareShare(row)}>Share or download</Button>}
              {canEdit && row.issued_at && !archived && <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void openEmail(row)}>Email PDF</Button>}
              {row.converted_invoice_id && row.converted_invoice_id !== invoice.id && <Link className="text-sm underline" to={`/org/${context.orgId}/invoices/${row.converted_invoice_id}`}>View linked invoice</Link>}
              {row.source_invoice_id !== invoice.id && <Link className="text-sm underline" to={`/org/${context.orgId}/invoices/${row.source_invoice_id}`}>View original invoice</Link>}
              {!row.converted_invoice_id && canEdit && row.issued_at && !archived && <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setConfirm({ row, action: "convert" })}>Create invoice draft</Button>}
              {canManage && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm({ row, action: archived ? "restore" : "archive" })}>{archived ? "Restore" : "Archive"}</Button>}
              {canManage && archived && !row.issued_at && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm({ row, action: "delete" })}>Delete</Button>}
              {archived && row.issued_at && <span className="text-sm text-muted-foreground">Issued proformas are retained.</span>}
            </div>
          </li>)}
        </ul>}
        {list.data && list.data.data.length === 100 && <p className="text-sm text-muted-foreground">Showing the most recent 100 proformas.</p>}
      </div>
    </Dialog>
    {confirm && <ConfirmDialog open title={`${confirm.action === "issue" ? "Issue" : confirm.action === "convert" ? "Create invoice from" : confirm.action === "delete" ? "Permanently delete" : confirm.action === "restore" ? "Restore" : "Archive"} ${confirm.row.reference}?`} description={confirm.action === "issue" ? "This freezes the proforma PDF. It does not issue an invoice or create a receivable. The issued record cannot be permanently deleted." : confirm.action === "convert" ? "If the original invoice is unchanged, it will be linked. Otherwise, a separate draft will be created from the saved proforma; the original invoice remains. Check both to avoid billing twice. Review dates and issue the invoice separately." : confirm.action === "delete" ? "This permanently deletes the archived proforma draft. The invoice is not changed." : "The invoice and its financial balances are not changed."} confirmLabel={confirm.action === "issue" ? "Issue proforma" : confirm.action === "convert" ? "Continue" : confirm.action === "delete" ? "Delete permanently" : confirm.action === "restore" ? "Restore" : "Archive"} destructive={confirm.action === "delete"} onOpenChange={(open) => { if (!open && !busy) setConfirm(null); }} onConfirm={confirmAction} />}
    {emailRow && <ProformaEmailDialog row={emailRow.row} defaultEmail={emailRow.email} close={() => { setEmailRow(null); refresh(); }} />}
  </>;
}

function ProformaEmailDialog({ row, defaultEmail, close }: { row: ProformaDraft; defaultEmail: string; close: () => void }) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const write = useWriteKey(`proforma-email:${context.userId}:${context.orgId}:${row.id}`);
  const [recipient, setRecipient] = useState(defaultEmail);
  const [subject, setSubject] = useState(`Proforma ${row.reference} from ${organization.name}`);
  const [message, setMessage] = useState(`Please find proforma ${row.reference} attached.`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(row.email_status === "pending" || row.email_status === "uncertain");
  const [acknowledged, setAcknowledged] = useState(false);
  const [sent, setSent] = useState(false);
  const sending = useRef(false);
  const history = useQuery({ queryKey: queryKey(context, "proforma-email-history", row.id), queryFn: ({ signal }) => proformasApi.emailHistory(store.api, context, row.id, signal), retry: false });

  async function send(event: FormEvent) {
    event.preventDefault();
    if (sending.current || (uncertain && !acknowledged) || history.isPending || history.isError) return;
    sending.current = true; setBusy(true); setError("");
    try {
      const result = await write.once(() => proformasApi.sendEmail(store.api, context, row.id, write.key(), {
        recipient_email: recipient.trim(), subject: subject.trim(), message: message.trim(), acknowledge_uncertain: uncertain && acknowledged,
      }));
      if (!result || !store.isCurrent(context)) return;
      write.renew(); setSent(true); setUncertain(false); void history.refetch();
    } catch (err) {
      if (store.isCurrent(context)) {
        setError(safeMessage(err)); setUncertain(true); setAcknowledged(false); void history.refetch();
      }
    } finally { sending.current = false; if (store.isCurrent(context)) setBusy(false); }
  }

  return <Dialog open title={`Email ${row.reference}`} description="The retained issued PDF will be attached. Sending uses your organization’s email settings." onOpenChange={(open) => { if (!open && !busy) close(); }}>
    <form className="space-y-4" onSubmit={(event) => void send(event)}>
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
      {sent && <InlineAlert tone="success">Email sent to the provider. Delivery to the recipient is not guaranteed.</InlineAlert>}
      {uncertain && <InlineAlert tone="warning">A previous attempt may have been sent. Check the activity below and your email provider before trying again. In-progress attempts block another send for at least five minutes.</InlineAlert>}
      <div className="space-y-2"><strong className="text-sm">Recent email activity</strong>
        {history.isPending ? <p className="text-sm">Loading activity…</p> : history.isError ? <InlineAlert tone="error">Could not load email activity. <Button type="button" variant="secondary" size="sm" onClick={() => void history.refetch()}>Retry</Button></InlineAlert> : history.data.data.length === 0 ? <p className="text-sm text-muted-foreground">No recorded deliveries. An interrupted attempt may still have reached the provider.</p> : <ul className="space-y-1">{history.data.data.map((delivery) => <li className="text-sm" key={delivery.id}>{delivery.recipient_email} · {delivery.status} · <DateText value={delivery.created_at} /></li>)}</ul>}
      </div>
      <FormField label="Recipient email" required><Input type="email" maxLength={320} value={recipient} onChange={(event) => setRecipient(event.target.value)} disabled={busy || sent} /></FormField>
      <FormField label="Subject" required><Input maxLength={200} value={subject} onChange={(event) => setSubject(event.target.value)} disabled={busy || sent} /></FormField>
      <FormField label="Message"><Textarea rows={4} maxLength={20000} value={message} onChange={(event) => setMessage(event.target.value)} disabled={busy || sent} /></FormField>
      {uncertain && <Checkbox checked={acknowledged} disabled={busy} onCheckedChange={(value) => { const checked = value === true; setAcknowledged(checked); if (checked) write.renew(); }} label="I checked the previous attempt and want to start a new email" />}
      <div className="flex justify-end gap-2"><Button type="button" variant="secondary" disabled={busy} onClick={close}>{sent ? "Close" : "Cancel"}</Button>{!sent && <Button type="submit" pending={busy} disabled={busy || history.isPending || history.isError || (uncertain && !acknowledged)}>Send email</Button>}</div>
    </form>
  </Dialog>;
}
