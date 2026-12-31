import { isRatesOnly } from "../../domain/quote-pricing";
import {
  formatQuoteRevision,
  formatQuoteRevisionLong,
} from "../../domain/quote-revision";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowRight, GitCompare, ShieldCheck } from "lucide-react";
import {
  Badge,
  Button,
  DateText,
  LoadingState,
  DetailPanel,
  EmptyState,
  FormField,
  InlineAlert,
  MoneyText,
  Select,
  StatusBadge,
  statusLabel,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { queryKey } from "../../auth/session";
import { documentsApi } from "../../api/documents";
import { safeMessage } from "../../api/errors";

function diffTone(change: string): "success" | "danger" | "warning" | "neutral" {
  switch (change) {
    case "added":
      return "success";
    case "removed":
      return "danger";
    case "modified":
      return "warning";
    default:
      return "neutral";
  }
}

export function QuoteRevisionsPanel({
  quoteId,
  currency,
}: {
  quoteId: number;
  currency: string;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const orgId = context.orgId;

  const revQuery = useQuery({
    queryKey: queryKey(context, "quote-revisions", quoteId),
    queryFn: ({ signal }) =>
      documentsApi.listRevisions(store.api, context, quoteId, signal),
    enabled: orgId !== null,
  });

  const revisions = useMemo(
    () => revQuery.data?.revisions ?? [],
    [revQuery.data?.revisions],
  );
  const responses = revQuery.data?.responses ?? [];
  const transitions = revQuery.data?.transitions ?? [];
  const internalApprovals = revQuery.data?.internal_approvals ?? [];
  const revNumbers = useMemo(
    () =>
      [...revisions]
        .map((r) => r.revision_number)
        .sort((a, b) => a - b),
    [revisions],
  );

  const [fromRev, setFromRev] = useState<number | null>(null);
  const [toRev, setToRev] = useState<number | null>(null);

  const effectiveFrom =
    fromRev ?? (revNumbers.length >= 2 ? revNumbers[revNumbers.length - 2]! : revNumbers[0] ?? 1);
  const effectiveTo =
    toRev ?? (revNumbers.length >= 1 ? revNumbers[revNumbers.length - 1]! : 1);

  const canCompare = revNumbers.length >= 2 && effectiveFrom !== effectiveTo;

  const compareQuery = useQuery({
    queryKey: queryKey(
      context,
      "quote-revisions-compare",
      quoteId,
      effectiveFrom,
      effectiveTo,
    ),
    queryFn: ({ signal }) =>
      documentsApi.compareRevisions(
        store.api,
        context,
        quoteId,
        effectiveFrom,
        effectiveTo,
        signal,
      ),
    enabled: orgId !== null && canCompare,
  });

  if (revQuery.isPending) {
    return <DetailPanel title="Revisions & negotiation history"><LoadingState label="Loading revisions" /></DetailPanel>;
  }

  if (revQuery.isError) {
    return (
      <DetailPanel title="Revisions & Negotiation History">
        <InlineAlert tone="error">{safeMessage(revQuery.error)}</InlineAlert>
      </DetailPanel>
    );
  }

  return (
    <div className="space-y-4">
      <DetailPanel title="Revision History">
        <p className="text-xs text-muted-foreground mb-3">
          Issued versions and working drafts in this quotation family.
        </p>
        {revisions.length === 0 ? (
          <EmptyState
            title="No revisions yet"
            description="Issued revisions and drafts for this quotation will appear here."
          />
        ) : (
          <div className="divide-y divide-border">
            {revisions.map((rev) => {
              const isCurrent = rev.id === quoteId;
              return (
                <div
                  key={rev.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={isCurrent ? "info" : "neutral"}>
                      {formatQuoteRevision(rev.revision_number)}
                    </Badge>
                    <StatusBadge domain="quote" value={rev.status} />
                    {isCurrent && <Badge tone="success">Viewing</Badge>}
                    <span className="text-xs text-muted-foreground">
                      {rev.issued_at ? (
                        <>
                          Issued <DateText value={rev.issued_at} kind="timestamp" />
                        </>
                      ) : (
                        <>
                          Created <DateText value={rev.created_at} kind="timestamp" />
                        </>
                      )}
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-medium tabular-nums">
                      {(rev.quote_pricing_valid === false || rev.quote_pricing_valid === 0) ? "Pricing unavailable" : isRatesOnly("quote", rev.meta_json) ? "Rates only" : rev.total_minor == null ? "Amount unavailable" : <MoneyText minor={rev.total_minor} currency={rev.currency || currency} />}
                    </span>
                    {!isCurrent && orgId !== null && (
                      <Link
                        to={`/org/${orgId}/quotes/${rev.id}`}
                        className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                      >
                        Open
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </Link>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </DetailPanel>

      {revNumbers.length >= 2 && (
        <DetailPanel title="Side-by-Side Revision Comparison">
          <p className="text-xs text-muted-foreground mb-3">
            Compare pricing and line-item changes between two revisions.
          </p>
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <FormField label="Baseline revision">
                <Select
                  value={String(effectiveFrom)}
                  onChange={(e) => setFromRev(Number(e.target.value))}
                >
                  {revNumbers.map((n) => (
                    <option key={n} value={String(n)}>
                      {formatQuoteRevisionLong(n)}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField label="Target revision">
                <Select
                  value={String(effectiveTo)}
                  onChange={(e) => setToRev(Number(e.target.value))}
                >
                  {revNumbers.map((n) => (
                    <option key={n} value={String(n)}>
                      {formatQuoteRevisionLong(n)}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>

            {!canCompare && (
              <InlineAlert tone="info">
                Select two different revision numbers to view line-item and total deltas.
              </InlineAlert>
            )}

            {canCompare && compareQuery.isPending && <LoadingState label="Comparing revisions" />}
            {canCompare && compareQuery.isError && <InlineAlert tone="error" action={<Button type="button" variant="secondary" size="sm" onClick={() => void compareQuery.refetch()}>Retry</Button>}>{safeMessage(compareQuery.error)}</InlineAlert>}
            {canCompare && compareQuery.data && (
              <div className="space-y-3">
                {!compareQuery.data.currency && <InlineAlert tone="info">{compareQuery.data.financial_delta_reason === "rates_only" ? "A rates-only quotation has no fixed total to compare. Review the line changes below." : compareQuery.data.financial_delta_reason === "missing_financials" ? "Some saved financial amounts are unavailable, so a reliable difference cannot be calculated." : "These revisions use different or unspecified currencies. Their amounts cannot be compared without an exchange rate."}</InlineAlert>}
                {compareQuery.data.currency && compareQuery.data.subtotal_delta_minor !== null && compareQuery.data.tax_delta_minor !== null && compareQuery.data.total_delta_minor !== null && <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 border border-border p-3 text-xs">
                  <div>
                    <div className="text-muted-foreground">Subtotal delta</div>
                    <div className="font-semibold tabular-nums">
                      <MoneyText
                        minor={compareQuery.data.subtotal_delta_minor}
                        currency={compareQuery.data.currency}
                      />
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">Tax delta</div>
                    <div className="font-semibold tabular-nums">
                      <MoneyText
                        minor={compareQuery.data.tax_delta_minor}
                        currency={compareQuery.data.currency}
                      />
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">Total delta</div>
                    <div className="font-semibold tabular-nums">
                      <MoneyText
                        minor={compareQuery.data.total_delta_minor}
                        currency={compareQuery.data.currency}
                      />
                    </div>
                  </div>
                </div>}

                <div className="divide-y divide-border border border-border">
                  {compareQuery.data.items.map((item) => {
                    const section = item.to ?? item.from;
                    const isTable = Array.isArray(section?.rows) || Array.isArray(section?.columns);
                    const desc = String(
                      section?.description ?? section?.title ?? section?.label ??
                        `${isTable ? "Section" : "Line"} ${item.index + 1}`,
                    );
                    return (
                      <div
                        key={item.index}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                      >
                        <div className="flex items-center gap-2">
                          <GitCompare className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                          <span className="font-medium text-foreground">{desc}</span>
                        </div>
                        <Badge tone={diffTone(item.change)}>{item.change}</Badge>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </DetailPanel>
      )}

      <DetailPanel title="Customer Decision History">
        <p className="text-xs text-muted-foreground mb-3">
          Audit trail of every customer acceptance, decline, and change request across rounds.
        </p>
        {responses.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No customer decisions recorded yet for this quotation.
          </p>
        ) : (
          <div className="divide-y divide-border">
            {responses.map((resp, idx) => (
              <div
                key={resp.id ?? idx}
                className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge
                      domain="quote"
                      value={resp.decision === "accepted" ? "approved" : resp.decision}
                    />
                    <Badge tone="neutral">
                      {formatQuoteRevision(resp.revision_number)} · Round {resp.approval_round}
                    </Badge>
                    {resp.otp_verified ? (
                      <Badge tone="success">
                        <ShieldCheck className="h-3 w-3 mr-1" aria-hidden="true" />
                        OTP verified
                      </Badge>
                    ) : (
                      <Badge tone="neutral">
                        {resp.decision_source === "portal"
                          ? "Customer portal"
                          : `Manual (${resp.decision_source.replaceAll("_", " ")})`}
                      </Badge>
                    )}
                    {resp.receipt_number && (
                      <span className="text-xs font-mono text-muted-foreground">
                        {resp.receipt_number}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {resp.responder_name}
                    {resp.responder_email ? ` (${resp.responder_email})` : ""}
                    {resp.recorded_by_name ? ` · Recorded by ${resp.recorded_by_name}` : ""}
                  </div>
                  {resp.reason && (
                    <p className="text-xs text-foreground">{resp.reason}</p>
                  )}
                </div>
                <span className="text-xs text-muted-foreground">
                  <DateText value={resp.responded_at} kind="timestamp" />
                </span>
              </div>
            ))}
          </div>
        )}
      </DetailPanel>

      {internalApprovals.length > 0 && (
        <DetailPanel title="Internal Approval History">
          <div className="divide-y divide-border">
            {internalApprovals.map((ap) => (
              <div
                key={ap.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <Badge tone={ap.decision === "approved" ? "success" : "danger"}>
                      {ap.decision === "approved" ? "Approved" : "Rejected"}
                    </Badge>
                    <Badge tone="neutral">{formatQuoteRevision(ap.revision_number)}</Badge>
                    {ap.invalidated_at && <Badge tone="warning">Superseded by edit</Badge>}
                    <span className="text-xs text-muted-foreground">
                      {ap.approver_name ?? `User #${ap.approver_user_id}`} ({ap.required_role})
                    </span>
                  </div>
                  {ap.note && <p className="text-xs text-foreground">{ap.note}</p>}
                </div>
                <span className="text-xs text-muted-foreground">
                  <DateText value={ap.created_at} kind="timestamp" />
                </span>
              </div>
            ))}
          </div>
        </DetailPanel>
      )}

      <DetailPanel title="Status Transition History">
        <p className="text-xs text-muted-foreground mb-3">
          Immutable log of lifecycle, commercial pipeline, and customer-driven status transitions.
        </p>
        {transitions.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No status transitions recorded yet.
          </p>
        ) : (
          <div className="divide-y divide-border">
            {transitions.map((tr) => (
              <div
                key={tr.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="neutral">{tr.transition_kind.replaceAll("_", " ")}</Badge>
                  <span className="font-medium text-foreground">
                    {statusLabel("quote", tr.from_status)} <ArrowRight className="inline h-3 w-3 mx-0.5" aria-hidden="true" /> {statusLabel("quote", tr.to_status)}
                  </span>
                  {tr.actor_name && (
                    <span className="text-muted-foreground">by {tr.actor_name}</span>
                  )}
                  {tr.reason && (
                    <span className="text-muted-foreground">— {tr.reason}</span>
                  )}
                </div>
                <span className="text-muted-foreground">
                  <DateText value={tr.created_at} kind="timestamp" />
                </span>
              </div>
            ))}
          </div>
        )}
      </DetailPanel>
    </div>
  );
}
