import type { ColumnDef } from "@tanstack/react-table";
import {
  CurrencyAmount,
  DataTable,
  DateText,
  MoneyText,
  tableAmountColumn,
  tableTokenColumn,
} from "../../design-system";
import type { SalesSummary } from "../../api/sales";
import { formatMoney } from "../../domain/money";
import { barRects } from "./model";
import "./sales.css";

/*
 * Lazy-loaded (React.lazy in sales-insights.tsx) so chart code never enters the main bundle (AGENTS.md rule 16).
 * Plain SVG with design tokens, in the style of the dashboard's retail chart: no chart dependency. The bars carry no
 * animation (so reduced-motion needs no override), each has a tooltip, and the same figures are in a visually hidden
 * data table for assistive technology.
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

type Day = SalesSummary["by_day"][number];

function columnsFor(currency: string): ColumnDef<Day>[] {
  return [
    tableTokenColumn({
      accessorKey: "date",
      header: "Date",
      enableSorting: false,
      cell: ({ row }) => <DateText value={row.original.date} />,
    }),
    tableAmountColumn({
      accessorKey: "count",
      header: "Sales",
      enableSorting: false,
    }),
    tableAmountColumn({
      accessorKey: "total_minor",
      header: "Total",
      enableSorting: false,
      cell: ({ row }) => (
        <CurrencyAmount currency={currency} minor={row.original.total_minor} />
      ),
    }),
  ];
}

export default function SalesChart({
  days,
  currency,
  label,
}: {
  days: readonly Day[];
  currency: string;
  /** Names the figure, e.g. "Sales by day, this month". */
  label: string;
}) {
  if (days.length === 0 || days.every((day) => day.total_minor === 0))
    return (
      <p className="sales-chart-empty text-secondary">
        No sales in this period yet.
      </p>
    );
  const bars = barRects(days, WIDTH, HEIGHT);
  const best = days.reduce((top, day) =>
    day.total_minor > top.total_minor ? day : top,
  );
  return (
    <figure className="sales-chart">
      <figcaption className="sales-chart-legend">
        <span>
          Best day: {dayLabel(best.date)} ·{" "}
          <MoneyText currency={currency} minor={best.total_minor} />
        </span>
      </figcaption>
      <svg
        className="sales-chart-plot"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
      >
        <line
          x1="0"
          x2={WIDTH}
          y1={HEIGHT}
          y2={HEIGHT}
          className="sales-chart-axis"
        />
        {days.map((day, index) => {
          const bar = bars[index]!;
          return (
            <g key={day.date}>
              <rect
                x={bar.x}
                y={bar.y}
                width={bar.width}
                height={bar.height}
                className="sales-chart-bar"
              />
              <rect
                x={bar.x}
                y={0}
                width={bar.width}
                height={HEIGHT}
                className="sales-chart-hit"
              >
                <title>
                  {`${dayLabel(day.date)}: ${day.count} ${day.count === 1 ? "sale" : "sales"}, ${formatMoney(day.total_minor, currency)}`}
                </title>
              </rect>
            </g>
          );
        })}
      </svg>
      <div className="sales-chart-axis-labels" aria-hidden="true">
        <span>{dayLabel(days[0]!.date)}</span>
        <span>{dayLabel(days[days.length - 1]!.date)}</span>
      </div>
      {/* Text alternative: the same figures as a real table, hidden visually only. */}
      <div className="sr-only">
        <DataTable
          mode="client"
          variant="embedded"
          label={label}
          data={[...days]}
          columns={columnsFor(currency)}
          getRowId={(day) => day.date}
          pageSize={Math.max(days.length, 1)}
        />
      </div>
    </figure>
  );
}
