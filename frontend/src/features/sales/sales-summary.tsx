import { Clock, Landmark, Percent, ReceiptText, Wallet } from "lucide-react";
import {
  Button,
  ButtonGroup,
  DateField,
  ErrorState,
  FilterField,
  InlineAlert,
  MoneyText,
  SummaryStrip,
  SummaryTile,
} from "../../design-system";
import type { SalesSummary } from "../../api/sales";
import { formatMoney } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";
import {
  hasMargin,
  presetRanges,
  rangeIsReversed,
  rangeLabels,
  rangeNoun,
  sharePercent,
  type RangeKey,
  type RangeSelection,
} from "./model";
import "./sales.css";

const plural = (count: number, one: string, many: string) =>
  `${formatNumber(count)} ${count === 1 ? one : many}`;

/** Today / 7 days / This month / Last month plus a custom From and To; every change is written to the URL by the page. */
export function SalesRangeBar({
  selection,
  onPreset,
  onCustom,
}: {
  selection: RangeSelection;
  onPreset: (key: RangeKey) => void;
  onCustom: (change: { from?: string; to?: string }) => void;
}) {
  const custom = selection.key === "custom";
  return (
    <div className="sales-range">
      <ButtonGroup label="Date range">
        {presetRanges.map((key) => (
          <Button
            key={key}
            variant="secondary"
            size="sm"
            aria-pressed={selection.key === key}
            onClick={() => onPreset(key)}
          >
            {rangeLabels[key]}
          </Button>
        ))}
      </ButtonGroup>
      <div className="sales-range-custom">
        <FilterField label="From">
          <DateField
            value={selection.from}
            max={selection.to || undefined}
            onValueChange={(from) => onCustom({ from })}
          />
        </FilterField>
        <FilterField label="To">
          <DateField
            value={selection.to}
            min={selection.from || undefined}
            onValueChange={(to) => onCustom({ to })}
          />
        </FilterField>
        {custom && rangeIsReversed(selection) && (
          <p role="alert" className="sales-range-error">
            The end date is before the start date.
          </p>
        )}
      </div>
    </div>
  );
}

/** Paid and on credit as one bar; the figures are in the tile text and in this bar's own text alternative. */
function ShareBar({ paid, total }: { paid: number; total: number }) {
  const percent = sharePercent(paid, total);
  return (
    <span
      className="sales-share"
      role="img"
      aria-label={`${percent}% paid, ${100 - percent}% on credit`}
    >
      <span className="sales-share-paid" style={{ width: `${percent}%` }} />
    </span>
  );
}

/**
 * Whether the page shows tax: the organization charges sales tax, or the range has some (it was charged before tax was
 * switched off). An organization without tax sees the page exactly as it was.
 */
export function showsTax(
  summary: SalesSummary | undefined,
  taxEnabled: boolean,
): boolean {
  return taxEnabled || (summary?.tax_total_minor ?? 0) > 0;
}

/** The headline figures for the chosen range. Margin is left out while no sold line has a known cost. */
export function SalesTiles({
  summary,
  currency,
  range,
  pending,
  taxEnabled = false,
}: {
  summary?: SalesSummary;
  currency: string;
  range: RangeKey;
  pending: boolean;
  /** The organization charges sales tax: a "Tax collected" tile is shown. */
  taxEnabled?: boolean;
}) {
  const margin =
    summary !== undefined && hasMargin(summary) ? summary.margin : null;
  const noun = rangeNoun(range);
  const money = (minor: number) => formatMoney(minor, currency);
  return (
    <SummaryStrip label="Sales totals">
      <SummaryTile
        label={`Sales ${noun}`}
        icon={ReceiptText}
        tone="info"
        pending={pending}
        value={
          <MoneyText minor={summary?.sales_total_minor ?? 0} currency={currency} />
        }
        scope={
          summary
            ? `${plural(summary.sales_count, "sale", "sales")} · Average ${money(summary.average_sale_minor)}`
            : ""
        }
      />
      <SummaryTile
        label="Today"
        icon={Clock}
        tone="neutral"
        pending={pending}
        value={
          <MoneyText
            minor={summary?.today.sales_total_minor ?? 0}
            currency={currency}
          />
        }
        scope={
          summary ? plural(summary.today.sales_count, "sale", "sales") : ""
        }
      />
      <SummaryTile
        label="Paid vs on credit"
        icon={Wallet}
        tone="success"
        pending={pending}
        value={
          summary ? (
            <>
              <MoneyText minor={summary.paid_minor} currency={currency} />
              <ShareBar
                paid={summary.paid_minor}
                total={summary.sales_total_minor}
              />
            </>
          ) : null
        }
        scope={summary ? `On credit: ${money(summary.credit_minor)}` : ""}
      />
      {margin !== null && (
        <SummaryTile
          label="Margin (estimate)"
          icon={Percent}
          tone="warning"
          pending={pending}
          value={
            <MoneyText
              minor={margin.margin_minor}
              currency={currency}
            />
          }
          scope={`Based on ${formatNumber(margin.coverage_percent, { maximumFractionDigits: 1 })}% of sales with a known cost`}
        />
      )}
      {showsTax(summary, taxEnabled) && (
        <SummaryTile
          label="Tax collected"
          icon={Landmark}
          tone="neutral"
          pending={pending}
          value={
            <MoneyText
              minor={summary?.tax_total_minor ?? 0}
              currency={currency}
            />
          }
          scope={
            summary
              ? plural(summary.by_tax_rate?.length ?? 0, "rate", "rates")
              : ""
          }
        />
      )}
    </SummaryStrip>
  );
}

/** KPI strip with its notes; one retry panel when the summary request fails. */
export function SalesKpis({
  summary,
  currency,
  range,
  pending,
  failed,
  onRetry,
  taxEnabled = false,
}: {
  summary?: SalesSummary;
  currency: string;
  range: RangeKey;
  pending: boolean;
  failed?: string;
  onRetry: () => void;
  /** The organization charges sales tax. */
  taxEnabled?: boolean;
}) {
  if (failed)
    return (
      <ErrorState
        title="Sales totals are unavailable"
        description={failed}
        onRetry={onRetry}
      />
    );
  const margin = summary !== undefined && hasMargin(summary);
  const notes: string[] = [];
  if (summary && summary.other_currency_count > 0)
    notes.push(
      `${plural(summary.other_currency_count, "sale", "sales")} in another currency ${summary.other_currency_count === 1 ? "is" : "are"} not included in these figures.`,
    );
  if (summary && summary.voided_count > 0)
    notes.push(
      `${plural(summary.voided_count, "voided sale", "voided sales")} ${summary.voided_count === 1 ? "is" : "are"} not counted.`,
    );
  return (
    // The strip is one grid: three tiles plus margin and tax when they are shown (the stylesheet reads data-tiles).
    <div
      className="sales-kpis"
      data-tiles={String(
        3 + (margin ? 1 : 0) + (showsTax(summary, taxEnabled) ? 1 : 0),
      )}
      aria-busy={pending || undefined}
    >
      <SalesTiles
        summary={summary}
        currency={currency}
        range={range}
        pending={pending && !summary}
        taxEnabled={taxEnabled}
      />
      {notes.length > 0 && (
        <InlineAlert tone="info">{notes.join(" ")}</InlineAlert>
      )}
      {margin && (
        <p className="sales-note">
          Margin is an estimate: it uses each item&apos;s current cost price, not
          the cost when it was sold, and leaves out lines without a known cost.
        </p>
      )}
    </div>
  );
}
