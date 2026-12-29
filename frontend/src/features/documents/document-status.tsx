import { useRef } from "react";
import {
  ConfirmDialog,
  statusLabel,
  type PathStep,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { documentsApi } from "../../api/documents";
import { useResourceAction } from "../../api/resource-hooks";
import { safeMessage } from "../../api/errors";
import { useInvalidateDocuments } from "./hooks";
import { issueInvoiceWithPdf } from "./issue-invoice";
import { issueCreditNoteWithPdf } from "./issue-credit-note";
import type { AnyDocumentRow } from "./model";

type Kind = "invoice" | "quote" | "credit_note";

/**
 * Presentation order of the lifecycle `Path` (design-standard 5). It only decides how steps are drawn:
 * which moves are allowed always comes from the server transitions endpoint.
 */
const PATH_STEPS: Record<Kind, readonly string[]> = {
  invoice: ["draft", "pending_approval", "approved", "partially_paid", "paid"],
  quote: ["draft", "open", "approved"],
  credit_note: ["draft", "pending_approval", "approved"],
};
/** Statuses that sit between two path steps; shown as an extra step only while the document is in them. */
const PATH_INSERT_AFTER: Record<Kind, Readonly<Record<string, string>>> = {
  invoice: { open: "draft", overdue: "approved", paid_retention: "partially_paid" },
  quote: { pending_approval: "draft", changes_requested: "open" },
  credit_note: { open: "draft" },
};
/** Reached only through recorded payments (backend rule), never by a manual transition. */
const PAYMENT_DRIVEN = new Set(["partially_paid", "paid", "paid_retention"]);

/**
 * Steps and current step for the record `Path`, or `null` for terminal statuses that are not on the
 * path (void, rejected) and for unknown values. Upcoming manual steps the server does not offer are
 * flagged `disabled`; nothing is flagged until the transitions have loaded.
 */
export function documentPath(
  kind: Kind,
  status: string,
  allowed?: readonly string[],
  internalApprovalRequired = false,
): { steps: PathStep[]; currentId: string } | null {
  const ids = [...PATH_STEPS[kind]];
  if (kind === "quote" && internalApprovalRequired) ids.splice(1, 0, "pending_approval");
  if (!ids.includes(status)) {
    const after = PATH_INSERT_AFTER[kind][status];
    if (!after) return null;
    ids.splice(ids.indexOf(after) + 1, 0, status);
  }
  const current = ids.indexOf(status);
  return {
    currentId: status,
    steps: ids.map((id, index) => ({
      id,
      label: statusLabel(kind === "credit_note" ? "invoice" : kind, id),
      disabled:
        allowed !== undefined &&
        index > current &&
        !PAYMENT_DRIVEN.has(id) &&
        !(kind === "quote" && (id === "open" || id === "approved")) &&
        !allowed.includes(id),
    })),
  };
}

export type TransitionAction = {
  /** Target status sent to the server. */
  target: string;
  label: string;
  destructive: boolean;
};

const ACTION_LABELS: Record<Kind, Readonly<Record<string, string>>> = {
  invoice: {
    approved: "Issue invoice",
    void: "Void invoice",
    overdue: "Mark overdue",
    pending_approval: "Submit for approval",
    open: "Mark open",
    draft: "Return to draft",
  },
  quote: {
    approved: "Record acceptance",
    rejected: "Decline quote",
    changes_requested: "Mark changes requested",
    expired: "Mark expired",
    pending_approval: "Submit for approval",
    open: "Issue quote",
    draft: "Return to draft",
  },
  credit_note: {
    approved: "Issue credit note",
    void: "Void credit note",
    pending_approval: "Submit for approval",
    open: "Mark open",
    draft: "Return to draft",
  },
};

function actionLabel(kind: Kind, status: string, target: string) {
  // The server allows overdue -> approved to clear the overdue flag; it is not an issue step.
  if (kind === "invoice" && status === "overdue" && target === "approved")
    return "Clear overdue status";
  const badgeKind = kind === "credit_note" ? "invoice" : kind;
  return (
    ACTION_LABELS[kind][target] ?? `Move to ${statusLabel(badgeKind, target)}`
  );
}

/**
 * Header actions from the server's allowed targets, in the server's order. The primary action is the
 * first allowed move that advances along the lifecycle path; everything else goes to the overflow menu.
 */
export function transitionActions(
  kind: Kind,
  status: string,
  allowed: readonly string[],
  debitNote = false,
): { primary: TransitionAction | undefined; others: TransitionAction[] } {
  const actions = allowed
    .filter((target) => target !== status && !(kind === "quote" && ["approved", "rejected", "changes_requested"].includes(target)))
    .map<TransitionAction>((target) => ({
      target,
      label: debitNote && target === "approved" && status !== "overdue" ? "Issue debit note" : debitNote && target === "void" ? "Void debit note" : actionLabel(kind, status, target),
      destructive: target === "void",
    }));
  const path = documentPath(kind, status)?.steps.map((step) => step.id) ?? [];
  const current = path.indexOf(status);
  const primary = actions.find(
    (action) =>
      !action.destructive &&
      current >= 0 &&
      path.indexOf(action.target) > current,
  );
  return { primary, others: actions.filter((action) => action !== primary) };
}

/**
 * Confirmation for one status move. The server verifies the transition; a failure keeps the dialog
 * open with the server's message.
 */
export function StatusTransitionDialog({
  row,
  target,
  onClose,
}: {
  row: AnyDocumentRow;
  /** Target status, or "" when closed. */
  target: string;
  onClose: () => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const failure = useRef("");
  const action = useResourceAction((error) => {
    failure.current = safeMessage(error);
  });
  const invalidate = useInvalidateDocuments();
  const kind: Kind = row.kind;
  const label = statusLabel(kind === "credit_note" ? "invoice" : kind, target);
  const actionName = row.debit_note_source_id && target === "approved" && row.status !== "overdue" ? "Issue debit note" : row.debit_note_source_id && target === "void" ? "Void debit note" : actionLabel(kind, row.status, target);
  const description = target === "void"
    ? kind === "credit_note"
      ? `Void ${row.reference || "this credit note"}? Its credit will be removed from the original invoice.`
      : `Void ${row.reference || "this invoice"}? This cannot be undone.`
    : target === "approved" && kind === "credit_note"
      ? `Issue ${row.reference || "this credit note"}? A PDF will be saved and the credit applied to the invoice.`
      : target === "approved" && kind === "invoice" && ["draft", "open", "pending_approval"].includes(row.status)
        ? `Issue ${row.reference || (row.debit_note_source_id ? "this debit note" : "this invoice")}? A PDF will be saved and the document will be locked for editing.`
        : `Move ${row.reference || "this draft"} to ${label}?`;
  return (
    <ConfirmDialog
      open={!!target}
      title={actionName}
      description={description}
      destructive={target === "void"}
      confirmLabel={actionName}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onConfirm={async () => {
        failure.current = "";
        const saved = await action.run(
          async () => {
            if (row.kind === "invoice" && target === "approved" && ["draft", "open", "pending_approval"].includes(row.status)) {
              await issueInvoiceWithPdf(store.api, context, organization, (captured) => store.isCurrent(captured), row.id);
            } else if (row.kind === "credit_note" && target === "approved") {
              await issueCreditNoteWithPdf(store.api, context, organization, (captured) => store.isCurrent(captured), row.id);
            } else if (row.kind === "credit_note") {
              await documentsApi.statusAny(store.api, context, row.id, target);
            } else {
              await documentsApi.status(store.api, context, row.id, target);
            }
            void invalidate(context).catch(() => undefined);
          },
          [],
          "Status updated.",
        );
        // ConfirmDialog keeps itself open and shows this message.
        if (!saved)
          throw new Error(
            failure.current || "The status could not be changed.",
          );
        onClose();
      }}
    />
  );
}
