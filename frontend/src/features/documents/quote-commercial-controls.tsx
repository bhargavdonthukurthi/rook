import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Calendar, CheckSquare, XCircle } from "lucide-react";
import {
  Badge,
  Button,
  ConfirmDialog,
  DetailPanel,
  Dialog,
  FormField,
  InlineAlert,
  Input,
  Select,
  Textarea,
  useToast,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { queryKey, queryScopeKey } from "../../auth/session";
import { documentsApi } from "../../api/documents";
import { useWriteKey } from "../../api/idempotency";
import { teamApi } from "../../api/team";
import { ApiError, safeMessage } from "../../api/errors";
import { orgCalendarDate } from "../../domain/dates";
import type { AnyDocumentRow } from "./model";

const COMMERCIAL_STAGES = [
  { value: "new", label: "New" },
  { value: "under_negotiation", label: "Under negotiation" },
  { value: "on_hold", label: "On hold" },
  { value: "won", label: "Won" },
  { value: "closed_lost", label: "Closed lost" },
] as const;

export function deriveCommercialStage(row: AnyDocumentRow): string {
  if (row.commercial_stage) return row.commercial_stage;
  switch (row.status) {
    case "approved":
      return "won";
    case "rejected":
    case "withdrawn":
      return "closed_lost";
    case "changes_requested":
      return "under_negotiation";
    default:
      return "new";
  }
}

export function isFollowUpOverdue(row: AnyDocumentRow, timeZone?: string | null): boolean {
  if (!row.next_follow_up_at) return false;
  if (!["open", "pending_approval", "changes_requested"].includes(row.status)) {
    return false;
  }
  const today = orgCalendarDate(timeZone).date;
  return row.next_follow_up_at.slice(0, 10) < today;
}

export function commercialSnapshot(row: AnyDocumentRow) {
  return {
    status: row.status,
    commercial_stage: row.commercial_stage ?? null,
    assigned_user_id: row.assigned_user_id ?? null,
    next_follow_up_at: row.next_follow_up_at ?? null,
    follow_up_revision: row.follow_up_revision,
    internal_notes: row.internal_notes ?? null,
  };
}

function commercialValues(row: AnyDocumentRow): [string, string, string, string] {
  return [deriveCommercialStage(row), row.assigned_user_id ? String(row.assigned_user_id) : "", row.next_follow_up_at?.slice(0, 10) ?? "", row.internal_notes ?? ""];
}

export function QuoteCommercialPanel({
  quote,
  canEdit,
  onDirtyChange,
}: {
  quote: AnyDocumentRow;
  canEdit: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const { notify } = useToast();
  const queryClient = useQueryClient();

  const [stage, setStage] = useState(deriveCommercialStage(quote));
  const [assignedUserId, setAssignedUserId] = useState<string>(
    quote.assigned_user_id ? String(quote.assigned_user_id) : "",
  );
  const [nextFollowUp, setNextFollowUp] = useState(
    quote.next_follow_up_at ? quote.next_follow_up_at.slice(0, 10) : "",
  );
  const [notes, setNotes] = useState(quote.internal_notes ?? "");
  const signature = JSON.stringify([stage, assignedUserId, nextFollowUp, notes]);
  const [savedSignature, setSavedSignature] = useState(signature);
  const [snapshot, setSnapshot] = useState(() => commercialSnapshot(quote));
  const [conflict, setConflict] = useState(false);
  const [confirmReload, setConfirmReload] = useState(false);
  const dirty = canEdit && signature !== savedSignature;
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const membersQuery = useQuery({
    queryKey: queryKey(context, "members"),
    queryFn: ({ signal }) => teamApi.list(store.api, context, signal),
    enabled: context.orgId !== null,
  });

  function adoptCommercial(row: AnyDocumentRow) {
    const [newStage, newOwner, newFollowUp, newNotes] = commercialValues(row);
    setStage(newStage);
    setAssignedUserId(newOwner);
    setNextFollowUp(newFollowUp);
    setNotes(newNotes);
    setSavedSignature(JSON.stringify([newStage, newOwner, newFollowUp, newNotes]));
    setSnapshot(commercialSnapshot(row));
    setConflict(false);
    setError("");
  }

  async function reloadCommercial() {
    if (saving || !store.isCurrent(context)) return;
    setSaving(true);
    try {
      const latest = await documentsApi.get(store.api, context, quote.id);
      if (!store.isCurrent(context)) return;
      adoptCommercial(latest);
      queryClient.setQueryData(queryKey(context, "document", quote.id), latest);
    } catch (err) {
      if (store.isCurrent(context)) setError(safeMessage(err));
      throw new Error(safeMessage(err));
    } finally {
      if (store.isCurrent(context)) setSaving(false);
    }
  }

  const overdue = isFollowUpOverdue({ ...quote, next_follow_up_at: nextFollowUp }, organization.timezone);

  function setFollowUpAfter(days: number) {
    const today = orgCalendarDate(organization.timezone).date;
    const date = new Date(`${today}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    setNextFollowUp(date.toISOString().slice(0, 10));
  }

  async function saveCommercial() {
    if (saving || !canEdit || !store.isCurrent(context)) return;
    setSaving(true);
    setError("");
    try {
      const [savedStage, savedOwner, savedFollowUp, savedNotes] = JSON.parse(savedSignature) as [string, string, string, string];
      const updated = await documentsApi.updateCommercial(store.api, context, quote.id, {
        expected: snapshot,
        ...(stage !== savedStage ? { commercial_stage: stage as "new" | "under_negotiation" | "on_hold" | "won" | "closed_lost" } : {}),
        ...(assignedUserId !== savedOwner ? { assigned_user_id: assignedUserId ? Number(assignedUserId) : undefined, clear_assigned_user: !assignedUserId } : {}),
        ...(nextFollowUp !== savedFollowUp ? { next_follow_up_at: nextFollowUp } : {}),
        ...(notes !== savedNotes ? { internal_notes: notes } : {}),
      });
      if (!store.isCurrent(context)) return;
      adoptCommercial(updated);
      queryClient.setQueryData(queryKey(context, "document", quote.id), updated);
      void queryClient.invalidateQueries({ queryKey: queryScopeKey(context) }).catch(() => undefined);
      notify({ tone: "success", title: "Commercial details updated." });
    } catch (err) {
      if (!store.isCurrent(context)) return;
      if (err instanceof ApiError && (err.status === 409 || err.status === 422)) {
        void queryClient.invalidateQueries({ queryKey: queryScopeKey(context) }).catch(() => undefined);
        setConflict(err.status === 409);
        setError(err.status === 409 ? `${safeMessage(err)} Your unsaved edits are still here.` : safeMessage(err));
      } else {
        setError(safeMessage(err));
      }
    } finally {
      if (store.isCurrent(context)) setSaving(false);
    }
  }

  return (
    <DetailPanel title="Commercial Pipeline & Ownership">
      <div className="space-y-4">
        {overdue && (
          <InlineAlert tone="warning">
            <AlertTriangle className="h-4 w-4 inline mr-1.5" aria-hidden="true" />
            Follow-up overdue (scheduled for {nextFollowUp.slice(0, 10)}).
          </InlineAlert>
        )}
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        {conflict && <Button type="button" variant="secondary" size="sm" pending={saving} onClick={() => setConfirmReload(true)}>Reload commercial details</Button>}
        <ConfirmDialog
          open={confirmReload}
          title="Replace commercial edits?"
          description="Reloading replaces your unsaved commercial details with the latest saved values. Cancel if you want to review or copy your edits first."
          confirmLabel="Replace edits and reload"
          onOpenChange={setConfirmReload}
          onConfirm={reloadCommercial}
        />
        {membersQuery.isError && <InlineAlert tone="warning">Team owners could not be loaded. The current assignment is retained.</InlineAlert>}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <FormField label="Commercial stage">
            <Select
              value={stage}
              onChange={(e) => setStage(e.target.value)}
              disabled={!canEdit || saving}
            >
              {COMMERCIAL_STAGES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="Assigned owner">
            <Select
              value={assignedUserId || "unassigned"}
              onChange={(e) =>
                setAssignedUserId(e.target.value === "unassigned" ? "" : e.target.value)
              }
              disabled={!canEdit || saving}
            >
              <option value="unassigned">Unassigned</option>
              {assignedUserId && !membersQuery.data?.some((member) => String(member.user_id) === assignedUserId) && <option value={assignedUserId}>Assigned team member</option>}
              {(membersQuery.data ?? []).map((m) => (
                <option key={m.user_id} value={String(m.user_id)}>
                  {m.display_name || m.email || `User #${m.user_id}`}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField
            id="quote-next-follow-up"
            label="Next follow-up date"
            labelAction={overdue ? <Badge tone="warning">Overdue</Badge> : undefined}
          >
            <Input
              type="date"
              aria-label="Next follow-up date"
              value={nextFollowUp}
              onChange={(e) => setNextFollowUp(e.target.value)}
              disabled={!canEdit || saving}
            />
            {canEdit && <div className="flex flex-wrap gap-1 mt-2">
              <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => setFollowUpAfter(0)}>Today</Button>
              <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => setFollowUpAfter(1)}>Tomorrow</Button>
              <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => setFollowUpAfter(7)}>In 7 days</Button>
              {nextFollowUp && <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => setNextFollowUp("")}>Clear</Button>}
            </div>}
          </FormField>
        </div>
        <FormField label="Internal negotiation notes">
          <Textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Private commercial context, pricing concessions, or competitor notes..."
            disabled={!canEdit || saving}
          />
        </FormField>
        {canEdit && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground flex items-center gap-1.5">
              <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
              Track the next follow-up for this quotation.
            </span>
            <Button
              type="button"
              variant="secondary"
              pending={saving}
              disabled={!dirty || conflict}
              onClick={() => void saveCommercial()}
            >
              Save commercial details
            </Button>
          </div>
        )}
      </div>
    </DetailPanel>
  );
}

export function ManualDecisionDialog({
  open,
  onOpenChange,
  quoteId,
  reference,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  quoteId: number;
  reference: string;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const { notify } = useToast();
  const queryClient = useQueryClient();

  const [decision, setDecision] = useState<
    "accepted" | "rejected" | "changes_requested"
  >("accepted");
  const [source, setSource] = useState<
    "whatsapp" | "email" | "phone" | "signed_document" | "purchase_order" | "in_person"
  >("email");
  const [responderName, setResponderName] = useState("");
  const [responderEmail, setResponderEmail] = useState("");
  const [reason, setReason] = useState("");
  const [evidenceId, setEvidenceId] = useState("");
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState("");
  const decisionWrite = useWriteKey(`manual-quote-decision:${context.userId}:${context.orgId}:${quoteId}`);

  async function submit() {
    if (busy || !store.isCurrent(context)) return;
    if (!responderName.trim()) {
      setError("Customer contact name is required.");
      return;
    }
    const parsedEvidence = evidenceId.trim() ? Number(evidenceId.trim()) : undefined;
    if (parsedEvidence !== undefined && (!Number.isSafeInteger(parsedEvidence) || parsedEvidence <= 0)) {
      setError("Enter a valid evidence attachment ID.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await decisionWrite.once(() => documentsApi.recordManualDecision(store.api, context, quoteId, {
        decision,
        decision_source: source,
        responder_name: responderName.trim(),
        responder_email: responderEmail.trim() || undefined,
        reason: reason.trim() || undefined,
        evidence_attachment_id: parsedEvidence,
      }, decisionWrite.key()));
      if (!result || !store.isCurrent(context)) return;
      decisionWrite.renew();
      setUncertain(false);
      void queryClient.invalidateQueries({ queryKey: queryScopeKey(context) }).catch(() => undefined);
      notify({
        tone: "success",
        title: "Manual customer decision recorded.",
      });
      onOpenChange(false);
    } catch (err) {
      if (!store.isCurrent(context)) return;
      if (err instanceof ApiError && (err.status === 409 || err.status === 422)) {
        void queryClient.invalidateQueries({ queryKey: queryScopeKey(context) }).catch(() => undefined);
        const needsReview = err.status === 409 || err.message === "This request may already have been saved. Check the record before changing it or starting again.";
        if (needsReview) setUncertain(true);
        setError(needsReview ? `${safeMessage(err)} Review the quotation history before starting a different decision.` : safeMessage(err));
      } else if (!(err instanceof ApiError) || err.status === 0 || err.status >= 500) {
        setUncertain(true);
        setError(`${safeMessage(err)} You can retry the same decision safely. Check the quotation history before starting a different one.`);
      } else {
        setError(safeMessage(err));
      }
    } finally {
      if (store.isCurrent(context)) setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Record manual customer decision"
      description={`Log an offline decision for ${reference || "this quotation"}. This is attributed to your user account and does not claim customer portal OTP verification.`}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button pending={busy} onClick={() => void submit()}>
            <CheckSquare aria-hidden="true" />
            {uncertain ? "Retry same decision" : "Record decision"}
          </Button>
        </>
      }
    >
      <div className="space-y-3 py-2">
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        {uncertain && <Button type="button" variant="secondary" size="sm" onClick={() => { decisionWrite.renew(); setUncertain(false); setError(""); }}>I checked the history; start a different decision</Button>}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <FormField label="Decision" required>
            <Select
              value={decision}
              onChange={(e) =>
                setDecision(
                  e.target.value as "accepted" | "rejected" | "changes_requested",
                )
              }
              disabled={busy || uncertain}
            >
              <option value="accepted">Customer approved</option>
              <option value="changes_requested">Changes requested</option>
              <option value="rejected">Customer declined</option>
            </Select>
          </FormField>
          <FormField label="Decision source" required>
            <Select
              value={source}
              onChange={(e) =>
                setSource(
                  e.target.value as
                    | "whatsapp"
                    | "email"
                    | "phone"
                    | "signed_document"
                    | "purchase_order"
                    | "in_person",
                )
              }
              disabled={busy || uncertain}
            >
              <option value="email">Email</option>
              <option value="whatsapp">WhatsApp</option>
              <option value="phone">Phone call</option>
              <option value="signed_document">Signed document</option>
              <option value="purchase_order">Purchase order</option>
              <option value="in_person">In person</option>
            </Select>
          </FormField>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <FormField label="Customer contact name" required>
            <Input
              value={responderName}
              onChange={(e) => setResponderName(e.target.value)}
              placeholder="Tariq Al Mansoor"
              disabled={busy || uncertain}
            />
          </FormField>
          <FormField label="Customer email (optional)">
            <Input
              type="email"
              value={responderEmail}
              onChange={(e) => setResponderEmail(e.target.value)}
              placeholder="buyer@company.com"
              disabled={busy || uncertain}
            />
          </FormField>
        </div>
        <FormField label="Notes / PO # / Summary">
          <Textarea
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Accepted via signed PO #PO-4012 on WhatsApp"
            disabled={busy || uncertain}
          />
        </FormField>
        <FormField label="Evidence attachment ID (optional)">
          <Input
            value={evidenceId}
            onChange={(e) => setEvidenceId(e.target.value)}
            placeholder="Attachment ID"
            disabled={busy || uncertain}
          />
        </FormField>
      </div>
    </Dialog>
  );
}

export function WithdrawQuoteDialog({
  open,
  onOpenChange,
  quoteId,
  reference,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  quoteId: number;
  reference: string;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const { notify } = useToast();
  const queryClient = useQueryClient();

  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    setBusy(true);
    setError("");
    try {
      await documentsApi.withdrawQuote(
        store.api,
        context,
        quoteId,
        reason.trim() || undefined,
      );
      await queryClient.invalidateQueries({ queryKey: queryScopeKey(context) });
      notify({ tone: "success", title: "Quotation withdrawn." });
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 409 || err.status === 422)) {
        await queryClient.invalidateQueries({ queryKey: queryScopeKey(context) });
        setError(`${safeMessage(err)} This quote has been refreshed with the latest status.`);
      } else {
        setError(safeMessage(err));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Withdraw quotation ${reference}`}
      description="Withdrawing marks this quotation closed-lost and immediately disables customer portal access for it without exposing older revisions."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="destructive" pending={busy} onClick={() => void submit()}>
            <XCircle aria-hidden="true" />
            Withdraw quotation
          </Button>
        </>
      }
    >
      <div className="space-y-3 py-2">
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        <FormField label="Withdrawal reason">
          <Textarea
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Scope cancelled by customer"
            disabled={busy}
          />
        </FormField>
      </div>
    </Dialog>
  );
}
