import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CreditCard, ExternalLink, RefreshCw } from "lucide-react";
import { SettingsSection } from "../../layouts";
import {
  Badge,
  Button,
  CurrencyAmount,
  DateText,
  EmptyState,
  InlineAlert,
  Skeleton,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { subscriptionBillingApi } from "../../api/subscription-billing";
import { safeMessage } from "../../api/errors";

function quotaNumber(
  entitlements: Record<string, unknown>,
  key: string,
): number | null {
  const val = entitlements[key];
  return typeof val === "number" && val > 0 ? val : null;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1_073_741_824) {
    return `${(bytes / 1_073_741_824).toFixed(1)} GB`;
  }
  if (bytes >= 1_048_576) {
    return `${(bytes / 1_048_576).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  return `${bytes} B`;
}

function UsageMeter({
  label,
  used,
  limit,
  displayUsed,
  displayLimit,
}: {
  label: string;
  used: number;
  limit: number | null;
  displayUsed?: string;
  displayLimit?: string;
}) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const over = limit !== null && used >= limit;

  return (
    <div className="rounded-lg border border-border bg-card p-4 space-y-2">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="font-medium text-foreground">{label}</span>
        <span className="text-xs text-muted-foreground">
          {displayUsed ?? used} / {limit !== null ? (displayLimit ?? limit) : "Unlimited"}
        </span>
      </div>
      {limit !== null && (
        <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={`h-full rounded-full ${over ? "bg-destructive" : "bg-primary"}`}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
    </div>
  );
}

export function SubscriptionBillingSection() {
  const { context } = useWorkspace();
  const { store } = useAuth();
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [busyInvoiceId, setBusyInvoiceId] = useState<number | null>(null);

  const billingQuery = useQuery({
    queryKey: queryKey(context, "settings", "subscription-billing"),
    queryFn: ({ signal }) => subscriptionBillingApi.get(store.api, context, signal),
  });

  const checkoutMutation = useMutation({
    mutationFn: (vars: {
      invoiceId: number;
      provider: "stripe" | "razorpay";
    }) => {
      setCheckoutError(null);
      setBusyInvoiceId(vars.invoiceId);
      return subscriptionBillingApi.createCheckout(store.api, context, {
        invoice_id: vars.invoiceId,
        provider: vars.provider,
        return_url: window.location.href,
      });
    },
    onSuccess: (res) => {
      setBusyInvoiceId(null);
      if (res.session.checkout_url) {
        window.location.assign(res.session.checkout_url);
      }
    },
    onError: (err) => {
      setBusyInvoiceId(null);
      setCheckoutError(safeMessage(err));
    },
  });

  if (billingQuery.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-28 w-full rounded-lg" />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Skeleton className="h-20 w-full rounded-lg" />
          <Skeleton className="h-20 w-full rounded-lg" />
        </div>
      </div>
    );
  }

  if (billingQuery.isError || !billingQuery.data) {
    return (
      <InlineAlert tone="error">
        {safeMessage(billingQuery.error) || "Unable to load billing details."}
      </InlineAlert>
    );
  }

  const { entitlements, invoices } = billingQuery.data;
  const sub = entitlements.subscription;
  const maxUsers = quotaNumber(entitlements.entitlements, "max_users");
  const maxEmployees = quotaNumber(entitlements.entitlements, "max_employees");
  const maxDocs = quotaNumber(
    entitlements.entitlements,
    "max_documents_per_month",
  );
  const maxStorageBytes =
    quotaNumber(entitlements.entitlements, "max_storage_bytes") ??
    (quotaNumber(entitlements.entitlements, "max_storage_mb")
      ? (quotaNumber(entitlements.entitlements, "max_storage_mb") as number) *
        1_048_576
      : null);

  return (
    <div className="settings-section-stack">
      <SettingsSection
        title="Current Plan & Access"
        description="Your organization's active subscription, renewal status, and platform access."
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void billingQuery.refetch()}
            disabled={billingQuery.isFetching}
          >
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            Refresh
          </Button>
        }
      >
        {!entitlements.access_allowed && (
          <InlineAlert tone="error">
            {entitlements.restriction_reason ??
              "Workspace access is currently restricted."}
          </InlineAlert>
        )}

        <div className="rounded-lg border border-border bg-card p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-semibold text-foreground">
                  {sub ? sub.plan_name : "No Active Plan"}
                </h3>
                {sub && (
                  <Badge
                    tone={
                      sub.status === "active" ||
                      sub.status === "complimentary" ||
                      sub.status === "lifetime"
                        ? "success"
                        : sub.status === "trialing"
                          ? "info"
                          : "warning"
                    }
                  >
                    {sub.status.replaceAll("_", " ")}
                  </Badge>
                )}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {sub
                  ? `${sub.plan_code} · v${sub.version_number} · ${sub.billing_interval}`
                  : "Contact your platform administrator to assign a subscription plan."}
              </p>
            </div>
            {sub && (
              <div className="text-right">
                <div className="text-lg font-semibold text-foreground">
                  <CurrencyAmount
                    minor={sub.effective_price_minor}
                    currency={sub.currency}
                  />
                </div>
                <div className="text-xs text-muted-foreground">
                  {sub.billing_interval === "annual" ? "per year" : "per month"}
                </div>
              </div>
            )}
          </div>

          {sub && (sub.trial_ends_at || sub.current_period_end || sub.grace_ends_at) && (
            <div className="flex flex-wrap gap-4 border-t border-border pt-3 text-xs text-muted-foreground">
              {sub.trial_ends_at && (
                <span>
                  Trial ends: <DateText value={sub.trial_ends_at} />
                </span>
              )}
              {sub.current_period_end && (
                <span>
                  Current period ends: <DateText value={sub.current_period_end} />
                </span>
              )}
              {sub.grace_ends_at && (
                <span>
                  Grace period ends: <DateText value={sub.grace_ends_at} />
                </span>
              )}
              {sub.cancel_at_period_end && (
                <Badge tone="warning">Scheduled to cancel at period end</Badge>
              )}
            </div>
          )}
        </div>
      </SettingsSection>

      <SettingsSection
        title="Plan Usage & Quotas"
        description="Live usage compared against your subscription plan and any active entitlement overrides."
      >
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <UsageMeter
            label="Organization Members"
            used={entitlements.usage.active_users}
            limit={maxUsers}
          />
          <UsageMeter
            label="Active Employees"
            used={entitlements.usage.employees}
            limit={maxEmployees}
          />
          <UsageMeter
            label="Documents This Month"
            used={entitlements.usage.documents_this_month}
            limit={maxDocs}
          />
          <UsageMeter
            label="Attachment Storage"
            used={entitlements.usage.storage_bytes}
            limit={maxStorageBytes}
            displayUsed={formatBytes(entitlements.usage.storage_bytes)}
            displayLimit={
              maxStorageBytes !== null ? formatBytes(maxStorageBytes) : undefined
            }
          />
        </div>
      </SettingsSection>

      <SettingsSection
        title="Subscription Invoices"
        description="Review your platform invoices and settle outstanding balances via Stripe or Razorpay."
      >
        {checkoutError && (
          <InlineAlert tone="error">{checkoutError}</InlineAlert>
        )}

        {invoices.length === 0 ? (
          <EmptyState
            title="No subscription invoices yet"
            description="Invoices issued for your workspace will appear here."
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border text-xs text-muted-foreground">
                <tr>
                  <th className="px-4 py-3 font-medium">Invoice</th>
                  <th className="px-4 py-3 font-medium">Total</th>
                  <th className="px-4 py-3 font-medium">Balance Due</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Due Date</th>
                  <th className="px-4 py-3 font-medium text-right">Payment</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {invoices.map((inv) => {
                  const balance = Math.max(0, inv.total_minor - inv.amount_paid_minor);
                  const payable =
                    balance > 0 && inv.status !== "paid" && inv.status !== "void";
                  const isBusy = busyInvoiceId === inv.id;

                  return (
                    <tr key={inv.id}>
                      <td className="px-4 py-3 font-mono text-xs">
                        {inv.invoice_number}
                      </td>
                      <td className="px-4 py-3 font-medium">
                        <CurrencyAmount
                          minor={inv.total_minor}
                          currency={inv.currency}
                        />
                      </td>
                      <td className="px-4 py-3">
                        <CurrencyAmount minor={balance} currency={inv.currency} />
                      </td>
                      <td className="px-4 py-3">
                        <Badge
                          tone={
                            inv.status === "paid"
                              ? "success"
                              : inv.status === "overdue"
                                ? "danger"
                                : "warning"
                          }
                        >
                          {inv.status.replaceAll("_", " ")}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-xs text-muted-foreground">
                        {inv.due_at ? <DateText value={inv.due_at} /> : "—"}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {payable ? (
                          <div className="inline-flex flex-wrap justify-end gap-2">
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={isBusy}
                              onClick={() =>
                                checkoutMutation.mutate({
                                  invoiceId: inv.id,
                                  provider: "razorpay",
                                })
                              }
                            >
                              <CreditCard className="mr-1.5 h-3.5 w-3.5" />
                              Razorpay
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={isBusy}
                              onClick={() =>
                                checkoutMutation.mutate({
                                  invoiceId: inv.id,
                                  provider: "stripe",
                                })
                              }
                            >
                              <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                              Stripe
                            </Button>
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            {inv.status === "paid" ? "Settled" : "—"}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </SettingsSection>
    </div>
  );
}
