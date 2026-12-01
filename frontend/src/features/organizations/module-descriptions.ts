/**
 * One plain-language sentence per module, shown under the module checkboxes when an organization is created and on
 * Settings > Modules. What a module needs is not written here: it is shown from `moduleRequires` (module-rules.ts),
 * so the two cannot disagree.
 */
export const moduleDescriptions: Readonly<Record<string, string>> = {
  dashboard: "Your numbers at a glance: sales, money owed and what needs attention.",
  projects: "Contracts, milestones, site progress and what each project earns.",
  clients: "Your customers: contact details, billing addresses and credit terms.",
  quotes: "Price estimates and proposals you send to customers.",
  invoices: "Tax invoices you send, with payment schedules and retention.",
  payments: "Record money received, match it to invoices and issue receipts.",
  price_book: "Your items and prices. Needed for stock.",
  customer_accounts:
    "Credit sales, payments and a statement for each customer.",
  sales: "All your sales in one place with totals.",
  inventory: "Stock on hand; only for items where you turn on Track stock.",
  goods_ledger: "Goods you keep for customers and hand back later.",
  suppliers: "Your suppliers, their bills and what you owe them.",
  employees: "Your staff list, contracts and what you owe them.",
  timesheets: "Daily hours worked, split by project, and their approval.",
  payroll: "Monthly salaries, deductions and pay slips.",
  letters: "Formal letters, letters of intent and memos.",
  payment_applications:
    "Progressive contractor valuations, work-done claims, and retention schedules.",
  doc_stamper: "Add your stamp and signature to PDF files.",
  team: "Who can sign in, what each person can do, and invitations.",
};

/** The description for `id`, or a neutral sentence for a module this list does not know yet. */
export function moduleDescription(id: string): string {
  return moduleDescriptions[id] ?? "An organization feature module.";
}
