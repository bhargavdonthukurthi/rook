import type { ColumnDef } from "@tanstack/react-table";
import { DataTable, MoneyText } from "../../design-system";
import { formatMoney } from "../../domain/money";
import type { MonthlyPoint, MonthlySeries } from "./model";
import "./dashboard.css";

/*
 * Lazy-loaded (React.lazy in dashboard-page.tsx) so chart code never enters the main bundle
 * (AGENTS.md rule 16). Plain CSS bars with design tokens, no chart dependency. The bars are
 * decorative: the same numbers are in a visually hidden data table for assistive technology.
 */
const monthName = new Intl.DateTimeFormat(undefined, {
  month: "short",
  year: "2-digit",
  timeZone: "UTC",
});
const monthLabel = (month: string) =>
  monthName.format(new Date(`${month}-01T00:00:00Z`));

function columnsFor(currency: string): ColumnDef<MonthlyPoint>[] {
  return [
    {
      accessorKey: "month",
      header: "Month",
      enableSorting: false,
      cell: ({ row }) => monthLabel(row.original.month),
    },
    {
      accessorKey: "minor",
      header: "Invoiced",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => (
        <MoneyText currency={currency} minor={row.original.minor} />
      ),
    },
  ];
}

function CurrencyChart({ series }: { series: MonthlySeries }) {
  const { currency, points } = series;
  const peak = points.reduce((best, p) => (p.minor > best.minor ? p : best));
  const max = Math.max(peak.minor, 0);
  return (
    <figure className="invoiced-chart-figure">
      <figcaption className="invoiced-chart-caption">
        <h3>{currency}</h3>
        <span>
          Highest: {monthLabel(peak.month)} ·{" "}
          <MoneyText currency={currency} minor={peak.minor} />
        </span>
      </figcaption>
      <div
        className="invoiced-chart-plot"
        aria-hidden="true"
        style={{
          gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))`,
        }}
      >
        {points.map((point) => (
          <div className="invoiced-chart-column" key={point.month}>
            <div
              className="invoiced-chart-track"
              title={`${monthLabel(point.month)}: ${formatMoney(point.minor, currency)}`}
            >
              <div
                className="invoiced-chart-bar"
                style={{
                  height:
                    max > 0 && point.minor > 0
                      ? `${Math.max((point.minor / max) * 100, 2)}%`
                      : "0%",
                }}
              />
            </div>
            <span className="invoiced-chart-label">
              {monthLabel(point.month)}
            </span>
          </div>
        ))}
      </div>
      {/* Text alternative: the same figures as a real table, hidden visually only. */}
      <div className="sr-only">
        <DataTable
          mode="client"
          variant="embedded"
          label={`Invoiced by month in ${currency}`}
          data={points}
          columns={columnsFor(currency)}
          getRowId={(point) => point.month}
        />
      </div>
    </figure>
  );
}

export default function InvoicedChart({ series }: { series: MonthlySeries[] }) {
  return (
    <div className="invoiced-chart">
      {series.map((s) => (
        <CurrencyChart key={s.currency} series={s} />
      ))}
    </div>
  );
}
