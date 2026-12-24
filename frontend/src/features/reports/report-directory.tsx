import { useState } from "react";
import { Link } from "react-router-dom";
import { useWorkspace } from "../../app/workspace-context";
import { moduleVisible } from "../../app/module-registry";
import { useWorkspaceCapabilities } from "../../app/capabilities";
import { EmptyState, SearchBar, Button } from "../../design-system";
import { ListPage } from "../../layouts";
import { documentReportRoutes } from "./public";

type Destination = readonly [module: string, label: string, path: string];
const sections: ReadonlyArray<readonly [string, readonly Destination[]]> = [
  ["Business performance", [
    ["dashboard", "Business overview", "dashboard?section=report"],
    ["projects", "Project financials", "projects?section=report"],
  ]],
  ["Commercial", [
    ["quotes", "Quotation pipeline", documentReportRoutes.quote],
  ]],
  ["Financial", [
    ["invoices", "Invoices", documentReportRoutes.invoice],
    ["invoices", "Credit notes", documentReportRoutes.credit_note],
    ["payments", "Payments received", "payments?section=report"],
    ["payment_applications", "Payment applications", "payment-applications?section=report"],
    ["suppliers", "Accounts payable", "suppliers?section=report"],
    ["customer_accounts", "Customer balances", "customer_accounts?section=report"],
  ]],
  ["Workforce", [
    ["employees", "Workforce", "employees?section=report"],
    ["timesheets", "Weekly hours and overtime", "timesheets?section=report&view=weekly"],
    ["timesheets", "Monthly workforce totals", "timesheets?section=report&view=monthly"],
    ["payroll", "Payroll", "payroll?section=report"],
  ]],
  ["Retail and inventory", [
    ["sales", "Sales overview", "sales?section=report"],
    ["sales", "Aging, sales, tax and day close", "sales/reports"],
    ["inventory", "Stock summary", "inventory?section=report"],
    ["goods_ledger", "Goods held", "goods_ledger?section=report"],
    ["price_book", "Items", "price_book?section=report"],
    ["price_book", "Price lists", "price_book/price-lists?section=report"],
  ]],
];

export default function ReportDirectory() {
  const { context, modules, role } = useWorkspace();
  const capabilities = useWorkspaceCapabilities();
  const [search, setSearch] = useState("");
  const needle = search.trim().toLocaleLowerCase();
  const available = sections.map(([title, entries]) => ({
    title,
    entries: entries.filter(([module]) =>
      moduleVisible(module, modules, role) &&
      (module !== "payments" || capabilities.invoicePayments || capabilities.counterAccounts),
    ),
  })).filter(({ entries }) => entries.length > 0);
  if (role !== "cashier" && role !== "employee") {
    available.push({
      title: "Data exports",
      entries: [["dashboard", "Export data", "reports/export"]],
    });
  }
  const filtered = available.map((section) => ({
    ...section,
    entries: section.entries.filter(([, label]) => !needle || `${section.title} ${label}`.toLocaleLowerCase().includes(needle)),
  })).filter((section) => section.entries.length > 0);
  return (
    <ListPage title="Reports" description="Choose a report from your enabled modules.">
      <SearchBar label="Find a report" value={search} onValueChange={setSearch} />
      {filtered.length ? filtered.map(({ title, entries }) => (
        <section key={title} aria-label={title} className="space-y-2 border-b pb-4">
          <h2>{title}</h2>
          <ul className="divide-y">
            {entries.map(([, label, path]) => (
              <li key={path}><Link className="flex items-center justify-between gap-3 min-h-12 py-3" to={`/org/${context.orgId}/${path}`}><span>{label}</span><span aria-hidden="true">→</span></Link></li>
            ))}
          </ul>
        </section>
      )) : available.length ? <EmptyState filtered title="No matching reports" description="Try another report name or business area." action={<Button variant="secondary" onClick={() => setSearch("")}>Clear search</Button>} /> : <EmptyState title="No reports available" description="No reporting modules are enabled for this workspace." />}
    </ListPage>
  );
}
