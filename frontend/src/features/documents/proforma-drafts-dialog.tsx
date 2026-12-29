import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, ConfirmDialog, CurrencyAmount, DateText, Dialog, InlineAlert } from "../../design-system";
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
  const [confirm, setConfirm] = useState<{ row: ProformaDraft; action: "archive" | "restore" | "delete" | "issue" } | null>(null);
  const write = useWriteKey(`proforma-draft:${context.userId}:${context.orgId}:${invoice.id}`);
  const listKey = queryKey(context, "proforma-drafts", invoice.id, archived);
  const list = useQuery({ queryKey: listKey, queryFn: ({ signal }) => proformasApi.list(store.api, context, invoice.id, archived, signal), retry: false });
  const canCreate = canEdit && invoice.kind === "invoice" && !invoice.archived_at && preIssue(invoice.status);
  const refresh = () => { void cache.invalidateQueries({ queryKey: queryKey(context, "proforma-drafts", invoice.id) }).catch(() => undefined); };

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
      if (saved.source_invoice_id !== invoice.id) throw new Error("This proforma belongs to a different invoice.");
      const blob = saved.issued_at
        ? await proformasApi.pdf(store.api, context, saved.id)
        : await createProformaPreviewPdf(organization, toDraft(saved.snapshot_json, organization.currency), context, (captured) => store.isCurrent(captured), undefined, saved.snapshot_json);
      if (store.isCurrent(context)) onPreview(blob, saved.reference, Boolean(saved.issued_at));
    } catch (err) { if (store.isCurrent(context)) setError(safeMessage(err)); }
    finally { inFlight.current = false; if (store.isCurrent(context)) setBusy(false); }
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
      } else if (confirm.action === "delete") await proformasApi.remove(store.api, context, confirm.row.id);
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
        <p className="text-sm text-muted-foreground">To change a saved draft, edit the invoice and save a new proforma snapshot. Sending and conversion are not yet available.</p>
        {list.isPending ? <p>Loading proformas…</p> : list.isError ? <InlineAlert tone="error">{safeMessage(list.error)} <Button type="button" variant="secondary" size="sm" onClick={() => void list.refetch()}>Retry</Button></InlineAlert> : list.data.data.length === 0 ? <p>No {archived ? "archived " : ""}proformas.</p> : <ul className="space-y-2">
          {list.data.data.map((row) => <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 border border-border p-3">
            <div><strong>{row.reference}</strong> <Badge tone={row.issued_at ? "success" : "neutral"}>{row.issued_at ? "Issued" : "Draft"}</Badge><div className="text-sm text-muted-foreground">Created <DateText value={row.created_at} />{row.issued_at && <> · Issued <DateText value={row.issued_at} /></>} · <CurrencyAmount minor={row.total_minor} currency={row.currency} /></div></div>
            <div className="flex flex-wrap gap-2"><Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void preview(row)}>{row.issued_at ? "View issued PDF" : "Preview PDF"}</Button>
              {canManage && !archived && !row.issued_at && <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setConfirm({ row, action: "issue" })}>Issue</Button>}
              {canManage && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm({ row, action: archived ? "restore" : "archive" })}>{archived ? "Restore" : "Archive"}</Button>}
              {canManage && archived && !row.issued_at && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm({ row, action: "delete" })}>Delete</Button>}
              {archived && row.issued_at && <span className="text-sm text-muted-foreground">Issued proformas are retained.</span>}
            </div>
          </li>)}
        </ul>}
        {list.data && list.data.data.length === 100 && <p className="text-sm text-muted-foreground">Showing the most recent 100 proformas.</p>}
      </div>
    </Dialog>
    {confirm && <ConfirmDialog open title={`${confirm.action === "issue" ? "Issue" : confirm.action === "delete" ? "Permanently delete" : confirm.action === "restore" ? "Restore" : "Archive"} ${confirm.row.reference}?`} description={confirm.action === "issue" ? "This freezes the proforma PDF. It does not issue an invoice or create a receivable. The issued record cannot be permanently deleted." : confirm.action === "delete" ? "This permanently deletes the archived proforma draft. The invoice is not changed." : "The invoice and its financial balances are not changed."} confirmLabel={confirm.action === "issue" ? "Issue proforma" : confirm.action === "delete" ? "Delete permanently" : confirm.action === "restore" ? "Restore" : "Archive"} destructive={confirm.action === "delete"} onOpenChange={(open) => { if (!open && !busy) setConfirm(null); }} onConfirm={confirmAction} />}
  </>;
}
