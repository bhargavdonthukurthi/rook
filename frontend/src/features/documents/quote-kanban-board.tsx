import { isRatesOnly } from "../../domain/quote-pricing";
import { formatQuoteRevisionBadge } from "../../domain/quote-revision";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, Send } from "lucide-react";
import {
  Badge,
  Button,
  DateText,
  InlineAlert,
  MoneyText,
  StatusBadge,
  useToast,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { queryScopeKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { documentsApi } from "../../api/documents";
import { ApiError, safeMessage } from "../../api/errors";
import { effectiveCurrency, type AnyDocumentRow } from "./model";
import { commercialSnapshot, deriveCommercialStage, isFollowUpOverdue } from "./quote-commercial-controls";
import { issueQuoteWithPdf } from "./issue-quote";

type KanbanColumnId =
  | "draft"
  | "pending_approval"
  | "issued"
  | "under_negotiation"
  | "changes_requested"
  | "on_hold"
  | "won"
  | "closed_lost"
  | "withdrawn";

const COLUMNS: { id: KanbanColumnId; title: string }[] = [
  { id: "draft", title: "Draft" },
  { id: "pending_approval", title: "Awaiting approval" },
  { id: "issued", title: "Issued" },
  { id: "under_negotiation", title: "Under negotiation" },
  { id: "changes_requested", title: "Changes requested" },
  { id: "on_hold", title: "On hold" },
  { id: "won", title: "Accepted / Won" },
  { id: "closed_lost", title: "Declined / Lost" },
  { id: "withdrawn", title: "Withdrawn" },
];

function columnForQuote(row: AnyDocumentRow): KanbanColumnId {
  if (row.status === "withdrawn") return "withdrawn";
  if (row.status === "approved") return "won";
  if (row.status === "rejected" || row.status === "expired") return "closed_lost";
  if (row.status === "draft") return "draft";
  if (row.status === "pending_approval" && !row.issued_at) return "pending_approval";
  if (row.status === "changes_requested") return "changes_requested";
  const stage = deriveCommercialStage(row);
  if (stage === "on_hold") return "on_hold";
  if (stage === "under_negotiation") return "under_negotiation";
  if (stage === "won") return "won";
  if (stage === "closed_lost") {
    return "closed_lost";
  }
  return "issued";
}

export function QuoteKanbanBoard({
  rows,
  orgId,
  canManage,
  canEdit,
}: {
  rows: AnyDocumentRow[];
  orgId: number;
  canManage: boolean;
  canEdit: boolean;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const { notify } = useToast();
  const queryClient = useQueryClient();
  const [busyId, setBusyId] = useState<number | null>(null);
  const inFlight = useRef(false);
  const [error, setError] = useState("");

  const activeRows = rows.filter((r) => r.status !== "superseded");

  async function runAction(id: number, fn: () => Promise<unknown>, msg: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusyId(id);
    setError("");
    try {
      await fn();
      if (store.isCurrent(context)) {
        void queryClient.invalidateQueries({ queryKey: queryScopeKey(context) }).catch(() => undefined);
        notify({ tone: "success", title: msg });
      }
    } catch (err) {
      if (store.isCurrent(context)) {
        if (err instanceof ApiError && err.status === 409) {
          void queryClient.invalidateQueries({ queryKey: queryScopeKey(context) }).catch(() => undefined);
          setError(`${safeMessage(err)} Review the latest quotation before trying again.`);
        } else setError(safeMessage(err));
      }
    } finally {
      inFlight.current = false;
      if (store.isCurrent(context)) setBusyId(null);
    }
  }

  return (
    <div className="space-y-3" data-testid="quote-kanban-board">
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
        {COLUMNS.map((col) => {
          const cards = activeRows.filter((r) => columnForQuote(r) === col.id);
          return (
            <section
              key={col.id}
              aria-label={`${col.title} column`}
              className="border border-border bg-surface-subtle p-3 space-y-2.5 min-h-40"
            >
              <header className="flex items-center justify-between gap-2 border-b border-border pb-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-foreground">
                  {col.title}
                </h3>
                <Badge tone="neutral">{cards.length} loaded</Badge>
              </header>
              {cards.length === 0 ? (
                <p className="text-xs text-muted-foreground py-3">No loaded quotations</p>
              ) : (
                <div className="space-y-2">
                  {cards.map((row) => {
                    const overdue = isFollowUpOverdue(row, organization.timezone);
                    const pending = busyId === row.id;
                    const pricingUnknown = row.quote_pricing_valid === false || row.quote_pricing_valid === 0;
                    const actionable = !row.archived_at && row.is_latest_revision && !pricingUnknown;
                    return (
                      <article
                        key={row.id}
                        className="border border-border bg-card p-2.5 space-y-2 text-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <Link
                            to={`/org/${orgId}/quotes/${row.id}`}
                            className="font-semibold text-foreground hover:underline"
                          >
                            {row.reference || `Draft #${row.id}`}
                          </Link>
                          <span className="inline-flex flex-wrap gap-1">
                            {formatQuoteRevisionBadge(row.revision_number) && (
                              <Badge tone="neutral">
                                {formatQuoteRevisionBadge(row.revision_number)}
                              </Badge>
                            )}
                            {row.archived_at && <Badge tone="neutral">Archived</Badge>}
                            {pricingUnknown && <Badge tone="warning">Pricing needs review</Badge>}
                          </span>
                        </div>
                        <p className="text-muted-foreground truncate">
                          {row.recipient || "No client"}
                        </p>
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium tabular-nums text-foreground">
                            {pricingUnknown ? "Pricing unavailable" : isRatesOnly("quote", row.meta_json) ? "Rates only" : typeof row.total_minor === "number" && Number.isSafeInteger(row.total_minor) ? <MoneyText
                              currency={effectiveCurrency(row, organization.currency)}
                              minor={row.total_minor}
                            /> : "Amount unavailable"}
                          </span>
                          <StatusBadge domain="quote" value={row.status} />
                        </div>
                        {row.next_follow_up_at && (
                          <div className="flex items-center gap-1.5 text-muted-foreground">
                            {overdue && (
                              <AlertTriangle
                                className="h-3.5 w-3.5 text-muted-foreground shrink-0"
                                aria-hidden="true"
                              />
                            )}
                            <span>
                              Follow-up:{" "}
                              <DateText value={row.next_follow_up_at} kind="date" />
                            </span>
                            {overdue && <Badge tone="warning">Overdue</Badge>}
                          </div>
                        )}
                        <div className="flex flex-wrap gap-1.5 pt-1 border-t border-border">
                          {canManage && actionable && row.status === "draft" && (
                            <Button
                              size="sm"
                              variant="secondary"
                              pending={pending}
                              disabled={busyId !== null && !pending}
                              onClick={() =>
                                void runAction(
                                  row.id,
                                  () =>
                                    issueQuoteWithPdf(
                                      store.api,
                                      context,
                                      organization,
                                      (captured) => store.isCurrent(captured),
                                      row.id,
                                    ),
                                  "Quotation issued.",
                                )
                              }
                            >
                              <Send aria-hidden="true" />
                              Issue
                            </Button>
                          )}
                          {canEdit && actionable && row.status === "open" && Boolean(row.issued_at) &&
                            col.id !== "under_negotiation" && (
                              <Button
                                size="sm"
                                variant="ghost"
                                pending={pending}
                                disabled={busyId !== null && !pending}
                                onClick={() =>
                                  void runAction(
                                    row.id,
                                    () =>
                                      documentsApi.updateCommercial(
                                        store.api,
                                        context,
                                        row.id,
                                        { commercial_stage: "under_negotiation", expected: commercialSnapshot(row) },
                                      ),
                                    "Moved to Under negotiation.",
                                  )
                                }
                              >
                                Negotiate
                              </Button>
                            )}
                          {canEdit && actionable && row.status === "open" && Boolean(row.issued_at) &&
                            col.id !== "on_hold" && (
                              <Button
                                size="sm"
                                variant="ghost"
                                pending={pending}
                                disabled={busyId !== null && !pending}
                                onClick={() =>
                                  void runAction(
                                    row.id,
                                    () =>
                                      documentsApi.updateCommercial(
                                        store.api,
                                        context,
                                        row.id,
                                        { commercial_stage: "on_hold", expected: commercialSnapshot(row) },
                                      ),
                                    "Placed On hold.",
                                  )
                                }
                              >
                                Hold
                              </Button>
                            )}
                          <Link
                            to={`/org/${orgId}/quotes/${row.id}`}
                            className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline ml-auto"
                          >
                            {canManage && actionable && row.status === "pending_approval" && !row.issued_at ? "Review approval" : "Open"} <ArrowRight className="h-3 w-3" aria-hidden="true" />
                          </Link>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
