import { MoneyText } from "../../design-system";
import type { SalesByRow } from "../../api/reports";
import { formatCalendarDate } from "../../domain/dates";
import { formatMoney } from "../../domain/money";
import { barRects } from "../sales/public";
import "./reports.css";

/*
 * Lazy-loaded (React.lazy in sales-by-panel.tsx) so chart code never enters the main bundle (AGENTS.md rule 16). Plain SVG
 * with design tokens, in the style of the Sales chart: no chart dependency, no animation. The same figures are in the table
 * under the chart, so the drawing is decorative for assistive technology (its summary line says the best row).
 */
const WIDTH = 600;
const HEIGHT = 160;
const dayLabel = (date: string) => formatCalendarDate(date, "month-day");

/** One bar per day of the range (the by-day grouping). */
function DayBars({ rows, currency }: { rows: readonly SalesByRow[]; currency: string }) {
  const bars = barRects(rows.map((row) => ({ total_minor: row.revenue_minor })), WIDTH, HEIGHT);
  return (
    <>
      <svg
        className="sales-chart-plot"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
      >
        <line x1="0" x2={WIDTH} y1={HEIGHT} y2={HEIGHT} className="sales-chart-axis" />
        {rows.map((row, index) => {
          const bar = bars[index]!;
          return (
            <g key={row.key}>
              <rect x={bar.x} y={bar.y} width={bar.width} height={bar.height} className="sales-chart-bar" />
              <rect x={bar.x} y={0} width={bar.width} height={HEIGHT} className="sales-chart-hit">
                <title>{`${dayLabel(row.key)}: ${row.count} ${row.count === 1 ? "sale" : "sales"}, ${formatMoney(row.revenue_minor, currency)}`}</title>
              </rect>
            </g>
          );
        })}
      </svg>
      <div className="sales-chart-axis-labels" aria-hidden="true">
        <span>{dayLabel(rows[0]!.key)}</span>
        <span>{dayLabel(rows[rows.length - 1]!.key)}</span>
      </div>
    </>
  );
}

/** A bar per row, longest first (items, customers, categories, payment methods). */
function RowBars({ rows, currency }: { rows: readonly SalesByRow[]; currency: string }) {
  const peak = Math.max(1, ...rows.map((row) => row.revenue_minor));
  return (
    <ul className="reports-bars" aria-hidden="true">
      {rows.slice(0, 10).map((row) => (
        <li key={row.key || "none"} className="reports-bar-row">
          <span className="reports-bar-label" title={row.label}>{row.label}</span>
          <span className="reports-bar-value">
            <MoneyText minor={row.revenue_minor} currency={currency} />
          </span>
          <svg className="reports-bar-plot" viewBox="0 0 100 4" preserveAspectRatio="none" focusable="false">
            <rect x="0" y="0" width="100" height="4" className="reports-bar-track" />
            <rect x="0" y="0" width={Math.max(row.revenue_minor > 0 ? 1 : 0, (row.revenue_minor / peak) * 100)} height="4" className="reports-bar-fill" />
          </svg>
        </li>
      ))}
    </ul>
  );
}

export default function ReportsChart({
  rows,
  currency,
  by,
  label,
}: {
  rows: readonly SalesByRow[];
  currency: string;
  by: "day" | "other";
  /** Names the figure, e.g. "Sales by item". */
  label: string;
}) {
  if (rows.length === 0 || rows.every((row) => row.revenue_minor === 0))
    return <p className="text-secondary">No sales in this period yet.</p>;
  const best = rows.reduce((top, row) => (row.revenue_minor > top.revenue_minor ? row : top));
  return (
    <figure className="sales-chart" aria-label={label}>
      <figcaption className="sales-chart-legend">
        Biggest: {by === "day" ? dayLabel(best.key) : best.label} ·{" "}
        <MoneyText currency={currency} minor={best.revenue_minor} />
      </figcaption>
      {by === "day" ? (
        <DayBars rows={rows} currency={currency} />
      ) : (
        <RowBars rows={rows} currency={currency} />
      )}
    </figure>
  );
}
