import { Link, Navigate, useParams } from "react-router-dom";
import { ListPage } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { AgingPanel } from "./aging-panel";
import { DayClosePanel } from "./day-close-panel";
import { readView, reportViews, viewPath, viewsFor, type ReportView } from "./model";
import { ReportsTabs } from "./reports-tabs";
import { ProfitPanel } from "./profit-panel";
import { SalesByPanel } from "./sales-by-panel";
import { StockPanel } from "./stock-panel";
import { TaxPanel } from "./tax-panel";
import "./reports.css";

const descriptions: Record<ReportView, string> = {
  aging: "Who owes you money, and how late it is.",
  "sales-by": "What sold, to whom and when, for any period.",
  profit: "Net sales, cost of goods sold, gross profit and margin by item.",
  stock: "What the stock on your shelves is worth at cost.",
  tax: "Tax charged on sales, less tax given back on returns.",
  "day-close": "Count the till, compare it with the books and close the day.",
};

/**
 * Reports: one page with the report views as links (`/sales/reports/{view}`). A cashier sees only today's totals (Day close);
 * everyone else reads the reports, and the stock value needs the Inventory module. A view the role may not open sends the
 * user to the first one it may.
 */
export default function ReportsPage() {
  const { view: segment } = useParams();
  const { context, role, modules } = useWorkspace();
  const views = viewsFor(role, modules);
  const known = reportViews.some((view) => view === segment);
  const view = readView(segment);
  const first = views[0] ?? "day-close";
  if ((segment !== undefined && !known) || !views.includes(view))
    return <Navigate to={viewPath(context.orgId, first)} replace />;
  return (
    <ListPage
      title={role === "cashier" ? "Day close" : "Retail reports"}
      breadcrumbs={role === "cashier" ? undefined : <Link to={`/org/${context.orgId}/reports`}>Reports</Link>}
      description={descriptions[view]}
      metrics={views.length > 1 ? <ReportsTabs active={view} views={views} /> : undefined}
    >
      {view === "aging" && <AgingPanel />}
      {view === "sales-by" && <SalesByPanel />}
      {view === "profit" && <ProfitPanel />}
      {view === "stock" && <StockPanel />}
      {view === "tax" && <TaxPanel />}
      {view === "day-close" && <DayClosePanel />}
    </ListPage>
  );
}
