import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Circle, CircleCheck } from "lucide-react";
import {
  Badge,
  buttonVariants,
  DetailGrid,
  DetailPanel,
  ErrorState,
  MoneyText,
  SkeletonCard,
} from "../../design-system";
import { useStockSummary } from "../../api/stock";
import { useGoodsSummary } from "../../api/goods";
import { useItems } from "../../api/items";
import { clientsApi } from "../../api/clients";
import { dashboardApi } from "../../api/dashboard";
import { safeMessage } from "../../api/errors";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { formatNumber } from "../../domain/number-format";
import { plural, setupProgress } from "./retail-model";
import "./retail.css";

/** Small cards of the retail dashboard. Each one owns its request, so one failing call never blanks the page. */

function OpenLink({ to, label }: { to: string; label: string }) {
  return (
    <Link
      className={buttonVariants({ variant: "secondary", size: "sm" })}
      to={to}
    >
      {label}
    </Link>
  );
}

const count = (value: number, one: string, other: string) =>
  `${formatNumber(value)} ${plural(value, one, other)}`;

export function StockCard({
  base,
  currency,
}: {
  base: string;
  currency: string;
}) {
  const query = useStockSummary();
  return (
    <DetailPanel
      title="Low stock"
      actions={<OpenLink to={`${base}/inventory`} label="Open inventory" />}
    >
      {query.isPending ? (
        <SkeletonCard lines={3} label="Loading stock summary" />
      ) : query.isError ? (
        <ErrorState
          description={safeMessage(query.error)}
          onRetry={() => void query.refetch()}
        />
      ) : query.data.tracked_items === 0 ? (
        <p className="text-secondary">
          No items are tracked for stock yet. Turn on stock tracking for an item
          in the price book.
        </p>
      ) : (
        <DetailGrid
          aria-label="Stock summary"
          columns={1}
          items={[
            {
              label: "Running low",
              value: (
                <span className="retail-fact">
                  {count(query.data.low_stock_count, "item", "items")}
                  {query.data.low_stock_count > 0 && (
                    <Badge tone="warning">Reorder soon</Badge>
                  )}
                </span>
              ),
            },
            {
              label: "Below zero",
              value: (
                <span className="retail-fact">
                  {count(query.data.negative_count, "item", "items")}
                  {query.data.negative_count > 0 && (
                    <Badge tone="danger">Check the counts</Badge>
                  )}
                </span>
              ),
            },
            // Null for a cashier or viewer (cost is hidden from them): the row is left out, not shown as zero.
            ...(query.data.stock_value_minor === null
              ? []
              : [
                  {
                    label: "Stock value",
                    value: (
                      <MoneyText
                        minor={query.data.stock_value_minor}
                        currency={currency}
                      />
                    ),
                  },
                ]),
          ]}
        />
      )}
    </DetailPanel>
  );
}

export function GoodsCard({ base }: { base: string }) {
  const query = useGoodsSummary();
  return (
    <DetailPanel
      title="Goods held"
      actions={<OpenLink to={`${base}/goods_ledger`} label="Open goods held" />}
    >
      {query.isPending ? (
        <SkeletonCard lines={3} label="Loading goods held" />
      ) : query.isError ? (
        <ErrorState
          description={safeMessage(query.error)}
          onRetry={() => void query.refetch()}
        />
      ) : query.data.total_open_holdings === 0 ? (
        <p className="text-secondary">
          Nothing is being held for customers right now.
        </p>
      ) : (
        <DetailGrid
          aria-label="Goods held summary"
          columns={1}
          items={[
            {
              label: "Open holdings",
              value: formatNumber(query.data.total_open_holdings),
            },
            {
              label: "Customers waiting",
              value: formatNumber(query.data.data.length),
            },
          ]}
        />
      )}
    </DetailPanel>
  );
}

/** Compact invoices summary for a retail shop that also invoices; shown only when invoices exist. */
export function InvoicesCard({ base }: { base: string }) {
  const { context } = useWorkspace();
  const { store } = useAuth();
  // Same key and request as the command center, so the two screens share one cached response.
  const query = useQuery({
    queryKey: queryKey(context, "dashboard"),
    queryFn: ({ signal }) => dashboardApi.get(store.api, context, signal),
    retry: false,
  });
  if (query.isPending)
    return (
      <DetailPanel title="Invoices">
        <SkeletonCard lines={3} label="Loading invoices summary" />
      </DetailPanel>
    );
  if (query.isError)
    return (
      <DetailPanel title="Invoices">
        <ErrorState
          description={safeMessage(query.error)}
          onRetry={() => void query.refetch()}
        />
      </DetailPanel>
    );
  const data = query.data;
  if (data.stats.invoices === 0) return null;
  // Currencies are never combined: one pair of rows per currency.
  return (
    <DetailPanel
      title="Invoices"
      actions={<OpenLink to={`${base}/invoices`} label="View invoices" />}
    >
      <DetailGrid
        aria-label="Invoices summary"
        columns={1}
        items={[
          { label: "Invoices", value: formatNumber(data.stats.invoices) },
          ...data.by_currency.flatMap((group) => [
            {
              label: `Invoiced ${group.currency}`,
              value: (
                <MoneyText
                  minor={group.total_invoiced_minor}
                  currency={group.currency}
                />
              ),
            },
            {
              label: `Outstanding ${group.currency}`,
              value: (
                <MoneyText
                  minor={group.total_outstanding_minor}
                  currency={group.currency}
                />
              ),
            },
          ]),
        ]}
      />
    </DetailPanel>
  );
}

type Step = {
  id: string;
  title: string;
  hint: string;
  action: string;
  to: string;
  done: boolean;
};

/**
 * Checklist for a shop that has not started yet. Customers come from the clients list, items from the price book
 * total and sales from the overview's recent entries. It stays hidden while those are loading or failed (it is a
 * nicety, never a blocker) and disappears once every applicable step is done.
 */
export function GettingStarted({
  base,
  entries,
  priceBook,
  clients,
}: {
  base: string;
  /** Number of entries in the overview's recent list. */
  entries: number;
  priceBook: boolean;
  clients: boolean;
}) {
  // Only a count is needed for setup; exclude the system walk-in customer on the server.
  const needClients = clients && entries === 0;
  const { store } = useAuth();
  const { context } = useWorkspace();
  const clientList = useQuery({
    queryKey: queryKey(context, "clients", "setup-count"),
    queryFn: ({ signal }) => clientsApi.search(store.api, context, { limit: 1, exclude_walk_in: true }, signal),
    enabled: needClients,
    retry: false,
  });
  const items = useItems({ limit: 1, offset: 0 }, priceBook);
  if (needClients && !clientList.isSuccess) return null;
  if (priceBook && !items.isSuccess) return null;
  const progress = setupProgress({
    customers: clientList.data?.total ?? null,
    items: items.data?.total ?? null,
    entries,
    itemsApplicable: priceBook,
    customersApplicable: clients,
  });
  if (progress.complete) return null;
  const steps: Step[] = [
    ...(clients
      ? [
          {
            id: "customers",
            title: "Add your customers",
            hint: "Add the people who buy from you, so you can see what each one owes.",
            action: "Add customers",
            to: `${base}/clients`,
            done: progress.customers,
          },
        ]
      : []),
    ...(priceBook
      ? [
          {
            id: "items",
            title: "Add your items",
            hint: "Put your products and prices in the price book, or import them from a spreadsheet.",
            action: "Add or import items",
            to: `${base}/price_book`,
            done: progress.items,
          },
        ]
      : []),
    {
      id: "sale",
      title: "Record your first sale",
      hint: "Pick a customer, add what they bought and note anything they paid now.",
      action: "Record a sale",
      to: `${base}/customer_accounts`,
      done: progress.sale,
    },
  ];
  const finished = steps.filter((step) => step.done).length;
  return (
    <DetailPanel title="Get your business ready">
      <p className="text-secondary">
        {finished} of {steps.length} steps done. This takes a few minutes, and
        after it every sale lands on the right customer's account.
      </p>
      <ol className="retail-steps">
        {steps.map((step) => (
          <li key={step.id} className="retail-step" data-done={step.done}>
            <span className="retail-step-mark">
              {step.done ? (
                <CircleCheck aria-hidden="true" />
              ) : (
                <Circle aria-hidden="true" />
              )}
            </span>
            <div className="retail-step-text">
              <p className="retail-step-title">
                {step.title}
                {step.done && <Badge tone="success">Done</Badge>}
              </p>
              <p className="text-secondary">{step.hint}</p>
            </div>
            {!step.done && (
              <Link
                className={buttonVariants({ variant: "secondary", size: "sm" })}
                to={step.to}
              >
                {step.action}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </DetailPanel>
  );
}
