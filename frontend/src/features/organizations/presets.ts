import { z } from "zod";
import { currencyExponents } from "../../domain/money";
import { isValidTimeZone } from "../../domain/timezones";
export const moduleLabels = {
  dashboard: "Dashboard",
  projects: "Projects",
  clients: "Clients",
  quotes: "Quotes",
  invoices: "Invoices",
  payments: "Payments Received",
  price_book: "Price book",
  customer_accounts: "Customer accounts",
  sales: "Sales",
  inventory: "Inventory",
  goods_ledger: "Goods held",
  suppliers: "Suppliers",
  employees: "Employees",
  timesheets: "Timesheets",
  payroll: "Payroll",
  letters: "Letters",
  payment_applications: "Payment Applications",
  doc_stamper: "Doc Stamper",
  team: "Team & Accounts",
} as const;
export type ModuleId = keyof typeof moduleLabels;
export const presets = {
  subcontractor: {
    label: "Subcontracting & Construction",
    modules: [
      "dashboard",
      "projects",
      "clients",
      "quotes",
      "invoices",
      "payments",
      "payment_applications",
      "doc_stamper",
      "team",
    ],
    dueDays: 30,
    terms: "Net 30 Days. 5% Retention withheld until practical completion.",
    retention: 5,
    currency: "INR",
  },
  agency: {
    label: "Digital Agency & IT Consulting",
    modules: [
      "dashboard",
      "projects",
      "clients",
      "quotes",
      "invoices",
      "payments",
      "team",
      "employees",
    ],
    dueDays: 15,
    terms: "50% Advance on project kickoff, 50% upon final delivery.",
    retention: 0,
    currency: "USD",
  },
  professional: {
    label: "Professional Services",
    modules: [
      "dashboard",
      "clients",
      "quotes",
      "invoices",
      "payments",
      "letters",
      "doc_stamper",
      "team",
    ],
    dueDays: 14,
    terms: "Payment due within 14 days of invoice date.",
    retention: 0,
    currency: "USD",
  },
  retail: {
    label: "Direct Sales & Quick Retail",
    modules: [
      "dashboard",
      "clients",
      "invoices",
      "payments",
      "team",
      "price_book",
      "customer_accounts",
      "sales",
      "suppliers",
    ],
    dueDays: 0,
    terms: "Due upon receipt.",
    retention: 0,
    currency: "INR",
  },
  custom: {
    label: "Custom Setup",
    modules: Object.keys(moduleLabels),
    dueDays: 15,
    terms: "",
    retention: 0,
    currency: "INR",
  },
} as const;
/** Modules every organization keeps; the create form shows them checked and disabled. */
export const lockedModules: readonly string[] = ["dashboard", "team"];
/** Every currency the money domain can format; the business-type preset only picks the default. */
export const currencyCodes = Object.keys(currencyExponents);
export const orgFormSchema = z.object({
  name: z.string().trim().min(1, "Enter your company name.").max(255),
  country: z.string().trim(),
  business_type: z.enum([
    "subcontractor",
    "agency",
    "professional",
    "retail",
    "custom",
  ]),
  // One boolean per module id (RHFCheckbox is boolean-valued); converted to enabled_modules on submit.
  modules: z.record(z.string(), z.boolean()),
  tagline: z.string().trim(),
  industry: z.string().trim(),
  phone: z.string().trim(),
  email: z.string().trim(),
  tax_id: z.string().trim(),
  currency: z
    .string()
    .refine((code) => currencyCodes.includes(code), "Choose a currency."),
  // IANA name; the form preselects the browser's zone. It decides what "today" is for daily totals and overdue days.
  timezone: z
    .string()
    .refine(
      isValidTimeZone,
      "Choose a timezone from the list, such as Asia/Kolkata.",
    ),
});
export type OrgForm = z.infer<typeof orgFormSchema>;
/** Module checkbox state for a preset's module list. */
export function moduleSelection(
  enabled: readonly string[],
): Record<string, boolean> {
  return Object.fromEntries(
    Object.keys(moduleLabels).map((id) => [id, enabled.includes(id)]),
  );
}
/** Enabled module ids in registry order, always including the locked modules. */
export function enabledModules(selection: Record<string, boolean>): string[] {
  return Object.keys(moduleLabels).filter(
    (id) => selection[id] || lockedModules.includes(id),
  );
}
