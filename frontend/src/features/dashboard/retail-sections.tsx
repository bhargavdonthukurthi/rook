import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Circle, CircleCheck } from "lucide-react";
import {
  Badge,
  Button,
  buttonVariants,
  DateText,
  DetailGrid,
  DetailPanel,
  ErrorState,
  InlineAlert,
  MoneyText,
} from "../../design-system";
import { stockApi, type StockSummary } from "../../api/stock";
import { goodsApi, type GoodsSummary } from "../../api/goods";
import { useItems } from "../../api/items";
import { clientsApi } from "../../api/clients";
import { dashboardApi, type Dashboard } from "../../api/dashboard";
import { useReportGeneration } from "../../api/use-report-generation";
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
  const { context } = useWorkspace();
  const { store } = useAuth();
  const report = useReportGeneration<StockSummary, { kind: "retail_stock" }>({
    context,
    reportId: "retail-stock-summary",
    isCurrent: (captured) => store.isCurrent(captured),
    fetchReport: (_scope, signal) => stockApi.summary(store.api, context, signal),
  });
  const data = report.result?.data;
  return (
    <DetailPanel
      title="Low stock"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            pending={report.generating}
            onClick={() => void report.generate({ kind: "retail_stock" })}
          >
            {data ? "Refresh" : "Generate"}
          </Button>
          {report.generating && (
            <Button type="button" size="sm" variant="secondary" onClick={report.cancel}>
              Cancel
            </Button>
          )}
          <OpenLink to={`${base}/inventory`} label="Open inventory" />
        </div>
      }
    >
      <div className="space-y-2">
        {report.error && (
          <ErrorState
            description={
              data ? `${report.error} Showing previous results.` : report.error
            }
            onRetry={() => void report.generate({ kind: "retail_stock" })}
          />
        )}
        {report.dataStale && data && (
          <InlineAlert tone="warning">
            Local inventory or sales data changed since generation. Click Refresh to update.
          </InlineAlert>
        )}
        {data ? (
          <>
            <p className="text-xs text-muted-foreground">
              Generated <DateText value={report.result!.generatedAt} kind="timestamp" />
            </p>
            {data.tracked_items === 0 ? (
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
                        {count(data.low_stock_count, "item", "items")}
                        {data.low_stock_count > 0 && (
                          <Badge tone="warning">Reorder soon</Badge>
                        )}
                      </span>
                    ),
                  },
                  {
                    label: "Below zero",
                    value: (
                      <span className="retail-fact">
                        {count(data.negative_count, "item", "items")}
                        {data.negative_count > 0 && (
                          <Badge tone="danger">Check the counts</Badge>
                        )}
                      </span>
                    ),
                  },
                  ...(data.stock_value_minor === null
                    ? []
                    : [
                        {
                          label: "Stock value",
                          value: (
                            <MoneyText
                              minor={data.stock_value_minor}
                              currency={currency}
                            />
                          ),
                        },
                      ]),
                ]}
              />
            )}
          </>
        ) : (
          !report.generating &&
          !report.error && (
            <p className="text-sm text-secondary">
              Click Generate to load the current stock summary.
            </p>
          )
        )}
      </div>
    </DetailPanel>
  );
}

export function GoodsCard({ base }: { base: string }) {
  const { context } = useWorkspace();
  const { store } = useAuth();
  const report = useReportGeneration<GoodsSummary, { kind: "retail_goods" }>({
    context,
    reportId: "retail-goods-summary",
    isCurrent: (captured) => store.isCurrent(captured),
    fetchReport: (_scope, signal) => goodsApi.summary(store.api, context, signal),
  });
  const data = report.result?.data;
  return (
    <DetailPanel
      title="Goods held"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            pending={report.generating}
            onClick={() => void report.generate({ kind: "retail_goods" })}
          >
            {data ? "Refresh" : "Generate"}
          </Button>
          {report.generating && (
            <Button type="button" size="sm" variant="secondary" onClick={report.cancel}>
              Cancel
            </Button>
          )}
          <OpenLink to={`${base}/goods_ledger`} label="Open goods held" />
        </div>
      }
    >
      <div className="space-y-2">
        {report.error && (
          <ErrorState
            description={
              data ? `${report.error} Showing previous results.` : report.error
            }
            onRetry={() => void report.generate({ kind: "retail_goods" })}
          />
        )}
        {report.dataStale && data && (
          <InlineAlert tone="warning">
            Local goods or sales data changed since generation. Click Refresh to update.
          </InlineAlert>
        )}
        {data ? (
          <>
            <p className="text-xs text-muted-foreground">
              Generated <DateText value={report.result!.generatedAt} kind="timestamp" />
            </p>
            {data.total_open_holdings === 0 ? (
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
                    value: formatNumber(data.total_open_holdings),
                  },
                  {
                    label: "Customers waiting",
                    value: formatNumber(data.data.length),
                  },
                ]}
              />
            )}
          </>
        ) : (
          !report.generating &&
          !report.error && (
            <p className="text-sm text-secondary">
              Click Generate to load the current goods-held summary.
            </p>
          )
        )}
      </div>
    </DetailPanel>
  );
}

/** Compact invoices summary for a retail shop that also invoices; manual generation via scope=report. */
export function InvoicesCard({ base }: { base: string }) {
  const { context } = useWorkspace();
  const { store } = useAuth();
  const report = useReportGeneration<Dashboard, { kind: "retail_invoices" }>({
    context,
    reportId: "retail-invoices-summary",
    isCurrent: (captured) => store.isCurrent(captured),
    fetchReport: (_scope, signal) =>
      dashboardApi.getReport(store.api, context, signal),
  });
  const data = report.result?.data;
  return (
    <DetailPanel
      title="Invoices"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            pending={report.generating}
            onClick={() => void report.generate({ kind: "retail_invoices" })}
          >
            {data ? "Refresh" : "Generate"}
          </Button>
          {report.generating && (
            <Button type="button" size="sm" variant="secondary" onClick={report.cancel}>
              Cancel
            </Button>
          )}
          <OpenLink to={`${base}/invoices`} label="View invoices" />
        </div>
      }
    >
      <div className="space-y-2">
        {report.error && (
          <ErrorState
            description={
              data ? `${report.error} Showing previous results.` : report.error
            }
            onRetry={() => void report.generate({ kind: "retail_invoices" })}
          />
        )}
        {report.dataStale && data && (
          <InlineAlert tone="warning">
            Local invoice or payment data changed since generation. Click Refresh to update.
          </InlineAlert>
        )}
        {data ? (
          <>
            <p className="text-xs text-muted-foreground">
              Generated <DateText value={report.result!.generatedAt} kind="timestamp" />
            </p>
            {data.stats.invoices === 0 ? (
              <p className="text-secondary">No invoices recorded yet.</p>
            ) : (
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
            )}
          </>
        ) : (
          !report.generating &&
          !report.error && (
            <p className="text-sm text-secondary">
              Click Generate to load the invoice summary.
            </p>
          )
        )}
      </div>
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
  // Only a count is needed for setup; skip both probes once the shop already has entries.
  const needClients = clients && entries === 0;
  const needItems = priceBook && entries === 0;
  const { store } = useAuth();
  const { context } = useWorkspace();
  const clientList = useQuery({
    queryKey: queryKey(context, "clients", "setup-count"),
    queryFn: ({ signal }) => clientsApi.search(store.api, context, { limit: 1, exclude_walk_in: true }, signal),
    enabled: needClients,
    retry: false,
  });
  const items = useItems({ limit: 1, offset: 0 }, needItems);
  if (needClients && !clientList.isSuccess) return null;
  if (needItems && !items.isSuccess) return null;
  const progress = setupProgress({
    customers: clientList.data?.total ?? null,
    items: items.data?.total ?? null,
    entries,
    itemsApplicable: needItems,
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
