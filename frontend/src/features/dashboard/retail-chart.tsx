import type { ColumnDef } from "@tanstack/react-table";
import { DataTable, DateText, MoneyText } from "../../design-system";
import { formatMoney } from "../../domain/money";
import type { Trend } from "./retail-model";
import { chartPaths, hasTrendActivity, peakSalesDay, trendTotals } from "./retail-model";
import "./retail.css";

/*
 * Lazy-loaded (React.lazy in retail-dashboard.tsx) so chart code never enters the main bundle (AGENTS.md rule 16).
 * Plain SVG with design tokens, like the invoiced-by-month chart: no chart dependency. The two series differ in
 * stroke style as well as colour (solid vs dashed) so they never rely on colour alone, and the same figures are in a
 * visually hidden data table for assistive technology.
 */
const WIDTH = 600;
const HEIGHT = 160;
const dayName = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const dayLabel = (date: string) =>
  dayName.format(new Date(`${date}T00:00:00Z`));

function columnsFor(currency: string): ColumnDef<Trend[number]>[] {
  return [
    {
      accessorKey: "date",
      header: "Date",
      enableSorting: false,
      cell: ({ row }) => <DateText value={row.original.date} />,
    },
    {
      accessorKey: "sales_minor",
      header: "Sales",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => (
        <MoneyText currency={currency} minor={row.original.sales_minor} />
      ),
    },
    {
      accessorKey: "received_minor",
      header: "Money received",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => (
        <MoneyText currency={currency} minor={row.original.received_minor} />
      ),
    },
  ];
}

export default function RetailChart({
  trend,
  currency,
  label,
}: {
  trend: Trend;
  currency: string;
  /** Names the figure, e.g. "Sales and money in, last 30 days". */
  label: string;
}) {
  if (trend.length === 0 || !hasTrendActivity(trend))
    return (
      <p className="retail-chart-empty text-secondary">
        No sales or payments in this period yet.
      </p>
    );
  const paths = chartPaths(trend, WIDTH, HEIGHT);
  const totals = trendTotals(trend);
  const peak = peakSalesDay(trend);
  return (
    <figure className="retail-chart">
      <figcaption className="retail-chart-legend">
        <span className="retail-chart-key">
          <svg className="retail-chart-swatch" viewBox="0 0 24 8" aria-hidden="true">
            <line
              x1="0"
              x2="24"
              y1="4"
              y2="4"
              className="retail-chart-line retail-chart-sales"
            />
          </svg>
          Sales <MoneyText currency={currency} minor={totals.sales} />
        </span>
        <span className="retail-chart-key">
          <svg className="retail-chart-swatch" viewBox="0 0 24 8" aria-hidden="true">
            <line
              x1="0"
              x2="24"
              y1="4"
              y2="4"
              className="retail-chart-line retail-chart-received"
            />
          </svg>
          Money received{" "}
          <MoneyText currency={currency} minor={totals.received} />
        </span>
        {peak && (
          <span className="retail-chart-peak">
            Best day: {dayLabel(peak.date)} ·{" "}
            <MoneyText currency={currency} minor={peak.sales_minor} />
          </span>
        )}
      </figcaption>
      <svg
        className="retail-chart-plot"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
      >
        <line
          x1="0"
          x2={WIDTH}
          y1={HEIGHT - 4}
          y2={HEIGHT - 4}
          className="retail-chart-axis"
        />
        <path d={paths.salesArea} className="retail-chart-area" />
        <path d={paths.sales} className="retail-chart-line retail-chart-sales" />
        <path
          d={paths.received}
          className="retail-chart-line retail-chart-received"
        />
        {trend.map((day, index) => {
          const slot = paths.slot(index);
          return (
            <rect
              key={day.date}
              x={slot.left}
              y={0}
              width={slot.width}
              height={HEIGHT}
              className="retail-chart-hit"
            >
              <title>
                {`${dayLabel(day.date)}: sales ${formatMoney(day.sales_minor, currency)}, received ${formatMoney(day.received_minor, currency)}`}
              </title>
            </rect>
          );
        })}
      </svg>
      <div className="retail-chart-axis-labels" aria-hidden="true">
        <span>{dayLabel(trend[0]!.date)}</span>
        <span>{dayLabel(trend[trend.length - 1]!.date)}</span>
      </div>
      {/* Text alternative: the same figures as a real table, hidden visually only. */}
      <div className="sr-only">
        <DataTable
          mode="client"
          variant="embedded"
          label={label}
          data={trend}
          columns={columnsFor(currency)}
          getRowId={(day) => day.date}
          pageSize={Math.max(trend.length, 1)}
        />
      </div>
    </figure>
  );
}
